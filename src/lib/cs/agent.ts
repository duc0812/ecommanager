import { prisma } from '@/lib/db'
import type { CsAgentRun } from '@/generated/prisma/client'
import { FreshdeskBudgetExceeded, FreshdeskClient } from '@/lib/cs/freshdesk'
import { llmFor, pickLlmKey, type Llm } from '@/lib/llm/anthropic'
import { syncTickets } from '@/lib/cs/sync'
import { analyzeTicket } from '@/lib/cs/analyze'
import { afterHoursText, analysisHash, autoReply, humanHandoffText, humanRequestedOf, notify, writeBack, type Notifier } from '@/lib/cs/actions'
import { prepareOpenResends } from '@/lib/cs/resend-orders'
import { mayAutoReplyNow, remindOverdue } from '@/lib/cs/overdue'
import { HUMAN_ONLY_TAG } from '@/lib/cs/policy'
import { ticketTags } from '@/lib/cs/triage'
import { effectiveMode } from '@/lib/cs/hours'
import { getCsSecrets, getCsSettings } from '@/lib/cs/settings'
import { investigateTicket, pendingInvestigations } from '@/lib/cs/root-cause'
import { openCustomVerifications, sendShopAppVerifications } from '@/lib/cs/custom-verify'
import { LlmCapReached } from '@/lib/llm/cap'
import { LlmError } from '@/lib/llm/types'
import { pendingReviews, reviewTicket } from '@/lib/cs/review'
import { sendTelegramMessage } from '@/lib/telegram'

export type CycleDeps = { fd: FreshdeskClient; llm: Llm | null; notifier: Notifier; appUrl: string; now?: Date }

const LAST_RUN_KEY = 'last_cs_run_result'
const RETRY_PER_CYCLE = 10
const INVESTIGATIONS_PER_CYCLE = 5
const REVIEWS_PER_CYCLE = 5
const WAITING_PER_CYCLE = 10
const TARGET_PAGE_SIZE = 200
const OPEN_TICKETS = { fdStatus: { notIn: [4, 5] }, resolvedInTool: false }

export async function defaultDeps(): Promise<CycleDeps | null> {
  const [settings, secrets] = await Promise.all([getCsSettings(), getCsSecrets()])
  if (!secrets.freshdeskApiKey) return null
  return {
    fd: new FreshdeskClient({ domain: settings.freshdeskDomain, apiKey: secrets.freshdeskApiKey }),
    llm: (() => { const key = pickLlmKey(settings.llmProvider, secrets); return key ? llmFor(settings.llmProvider, settings.model, key) : null })(),
    notifier: text => sendTelegramMessage(text),
    appUrl: process.env.NEXT_PUBLIC_APP_URL ?? '',
  }
}

// Keep both relation loads and exclusions below SQLite's parameter limit, even
// when the inbox or the set of tickets changed by sync grows beyond one page.
async function takeTargets<T extends { id: string }>(page: (cursor?: string) => Promise<T[]>, exclude: Set<string>, take: number, accept: (row: T) => boolean = () => true): Promise<string[]> {
  const ids: string[] = []
  let cursor: string | undefined
  while (ids.length < take) {
    const rows = await page(cursor)
    for (const row of rows) {
      if (!exclude.has(row.id) && accept(row)) ids.push(row.id)
      if (ids.length === take) return ids
    }
    if (rows.length < TARGET_PAGE_SIZE) break
    cursor = rows[rows.length - 1].id
  }
  return ids
}

async function waitingForAfterHours(exclude: Set<string>, take: number): Promise<string[]> {
  const modeOf = (gateJson?: string) => { try { return JSON.parse(gateJson || '{}').mode } catch { return undefined } }
  return takeTargets(cursor => prisma.csTicket.findMany({
    where: { ...OPEN_TICKETS, lastCustomerAt: { not: null }, lastAnalysisAt: { not: null } },
    select: { id: true, lastCustomerAt: true, lastReplyAt: true, analyses: { orderBy: { runAt: 'desc' }, take: 1, select: { gateJson: true } } },
    orderBy: [{ lastCustomerAt: 'asc' }, { id: 'asc' }],
    take: TARGET_PAGE_SIZE,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  }), exclude, take, r => (!r.lastReplyAt || r.lastReplyAt.getTime() < r.lastCustomerAt!.getTime()) && modeOf(r.analyses[0]?.gateJson) !== 'AFTER_HOURS')
}

export async function runAgentCycle(deps: CycleDeps, opts: { ticketIds?: string[]; force?: boolean; autoReply?: boolean } = {}): Promise<CsAgentRun> {
  const now = deps.now ?? new Date()
  const run = await prisma.csAgentRun.create({ data: {} })
  const errors: string[] = []
  let partialNote: string | null = null
  let analysed = 0
  let autoReplied = 0
  let ticketsSeen = 0

  try {
    const settings = await getCsSettings()
    const mode = effectiveMode(now, settings)
    const sync = await syncTickets(deps.fd)
    ticketsSeen = sync.seen
    if (sync.error) errors.push(`sync: ${sync.error}`)

    if (!opts.ticketIds && !sync.partial && !sync.error) {
      try { await prepareOpenResends() }
      catch (err: any) { errors.push('resend: ' + err.message) }
      try { await remindOverdue(deps.notifier, deps.appUrl, now) }
      catch (err: any) { errors.push(err.message) }
    }
    if (sync.partial) partialNote = 'còn ticket chưa lấy hết, lượt sau tiếp tục'
    const open = (await prisma.csTicket.findMany({ where: OPEN_TICKETS, select: { id: true } })).map(t => t.id)
    let targets: string[]
    if (opts.ticketIds) targets = opts.ticketIds
    else if (opts.force) targets = open
    else {
      const openIds = new Set(open)
      const changed = sync.changed.filter(id => openIds.has(id))
      const pendingWriteBack = await takeTargets(cursor => prisma.csTicket.findMany({
        where: { ...OPEN_TICKETS, lastAnalysisAt: { not: null }, lastNoteHash: null },
        orderBy: [{ lastAnalysisAt: 'asc' }, { id: 'asc' }], select: { id: true }, take: TARGET_PAGE_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }), new Set(changed), RETRY_PER_CYCLE)
      const retry = await takeTargets(cursor => prisma.csTicket.findMany({
        where: { ...OPEN_TICKETS, lastAnalysisAt: null },
        orderBy: [{ lastCustomerAt: 'asc' }, { id: 'asc' }], select: { id: true }, take: TARGET_PAGE_SIZE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }), new Set([...changed, ...pendingWriteBack]), RETRY_PER_CYCLE)
      const waiting = mode === 'AFTER_HOURS' ? await waitingForAfterHours(new Set([...changed, ...pendingWriteBack, ...retry]), WAITING_PER_CYCLE) : []
      targets = [...changed, ...pendingWriteBack, ...retry, ...waiting]
    }

    if (deps.llm) {
      for (const id of targets) {
        try {
          const before = await prisma.csTicket.findUniqueOrThrow({ where: { id } })
          const analysis = await analyzeTicket(id, { llm: deps.llm, now, force: opts.force })
          const fresh = analysis.runAt.getTime() >= run.startedAt.getTime()
          const ticket = await prisma.csTicket.findUniqueOrThrow({ where: { id } })
          const writeBackPending = ticket.lastNoteHash !== analysisHash(analysis, ticket.orderNumber)
          if (!fresh && !writeBackPending && !opts.ticketIds) continue
          analysed += fresh ? 1 : 0
          const shouldNotify = settings.notifyLevels.includes(analysis.urgency) && writeBackPending
          await writeBack(deps.fd, ticket, analysis, settings, deps.appUrl)
          if (shouldNotify) {
            try { await notify(deps.notifier, { ...ticket, lastNoteHash: null }, analysis, settings, deps.appUrl) }
            catch (err: any) { errors.push(`notify ${id}: ${err?.message ?? String(err)}`) }
          }
          const handedToPerson = humanRequestedOf(analysis) && !ticketTags(ticket.fdTags).includes(HUMAN_ONLY_TAG)
          if (handedToPerson) {
            try { await deps.notifier(humanHandoffText(analysis, ticket, deps.appUrl)) }
            catch (err: any) { errors.push(`notify ${id}: ${err?.message ?? String(err)}`) }
          }
          const gate = JSON.parse(analysis.gateJson || '{}')
          const afterHours = gate.mode === 'AFTER_HOURS'
          const sendable = afterHours ? analysis.autoReplyEligible : (!analysis.needsHuman && !before.autoReplied)
          if (opts.autoReply !== false && fresh && gate.allowed && analysis.draftReply && sendable && await mayAutoReplyNow(id, deps.now ?? new Date())) {
            await autoReply(deps.fd, ticket, analysis, now, { afterHours })
            autoReplied += 1
            if (afterHours && analysis.needsHuman && !handedToPerson) {
              try { await deps.notifier(afterHoursText(analysis, ticket, deps.appUrl)) }
              catch (err: any) { errors.push(`notify ${id}: ${err?.message ?? String(err)}`) }
            }
          }
        } catch (err: any) {
          if (err instanceof FreshdeskBudgetExceeded) { errors.push(err.message); break }
          if (err instanceof LlmCapReached) { partialNote = `đã chạm trần ${settings.llmDailyCallCap} lần gọi model hôm nay`; console.warn('[cs] llm daily cap reached'); break }
          errors.push(`ticket ${id}: ${err?.message ?? String(err)}`)
        }
      }
    }
    if (deps.llm && !opts.ticketIds && !partialNote) {
      for (const id of await pendingInvestigations(INVESTIGATIONS_PER_CYCLE)) {
        try {
          await investigateTicket(id, { llm: deps.llm!, now })
        } catch (err: any) {
          if (err instanceof LlmCapReached) { partialNote = `đã chạm trần ${settings.llmDailyCallCap} lần gọi model hôm nay`; console.warn('[cs] llm daily cap reached'); break }
          errors.push(`root cause ${id}: ${err?.message ?? String(err)}`)
          if (err instanceof LlmError) await prisma.csAnalysis.updateMany({ where: { ticketId: id, rootCauseAt: null }, data: { rootCauseAt: now, rootCauseStage: 'UNKNOWN', rootCauseConfidence: 'LOW', issueType: 'OTHER', rootCauseEvidence: `Lỗi model: ${err.message.slice(0, 200)}` } })
        }
      }
      if (settings.reviewEnabled && !partialNote) {
        for (const id of await pendingReviews(REVIEWS_PER_CYCLE, now)) {
          try {
            await reviewTicket(id, { llm: deps.llm, now })
          } catch (err: any) {
            if (err instanceof LlmCapReached) { partialNote = `đã chạm trần ${settings.llmDailyCallCap} lần gọi model hôm nay`; console.warn('[cs] llm daily cap reached'); break }
            errors.push(`review ${id}: ${err?.message ?? String(err)}`)
            if (err instanceof LlmError) await prisma.csTicket.update({ where: { id }, data: { reviewedAt: now } })
          }
        }
      }
    }
  } catch (err: any) {
    errors.push(err?.message ?? String(err))
  }
  if (!opts.ticketIds) {
    try {
      await openCustomVerifications(now)
      await sendShopAppVerifications({ fd: deps.fd, emailConfigId: (await getCsSettings()).outboundEmailConfigId }, now)
    } catch (err: any) { errors.push(`custom verify: ${err?.message ?? String(err)}`) }
  }

  const finished = await prisma.csAgentRun.update({
    where: { id: run.id },
    data: { finishedAt: new Date(), ticketsSeen, analysed, autoReplied, fdRequests: deps.fd.requests, error: errors.length ? errors.join(' | ') : null, partial: partialNote },
  })
  const value = JSON.stringify({ ranAt: finished.finishedAt, ticketsSeen, analysed, autoReplied, fdRequests: finished.fdRequests, error: finished.error, partial: finished.partial })
  await prisma.appSetting.upsert({ where: { key: LAST_RUN_KEY }, create: { key: LAST_RUN_KEY, value }, update: { value } })
  return finished
}
