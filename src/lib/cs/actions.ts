import { customerReplyTiming } from '@/lib/cs/reply-timing'
import { createHash } from 'crypto'
import { prisma } from '@/lib/db'
import type { CsAnalysis, CsMessage, CsTicket } from '@/generated/prisma/client'
import type { FreshdeskClient } from '@/lib/cs/freshdesk'
import type { CsSettings } from '@/lib/cs/settings'
import { tagsFor, ticketTags, urgencyToPriority, type CsCategory, type CsUrgency } from '@/lib/cs/triage'
import { CATEGORY_LABELS, URGENCY_LABELS } from '@/lib/cs/labels'
import { HUMAN_ONLY_TAG } from '@/lib/cs/policy'
import { buildOrderContext, itemSummaryVi, type OrderItem } from '@/lib/cs/order-context'
import { checksOf, withChecks } from '@/lib/cs/factory-check'

export type Notifier = (text: string) => Promise<unknown>
export type MessageSource = 'FRESHDESK' | 'OWN' | 'DRAFT_EDITED' | 'DRAFT_UNCHANGED' | 'AGENT'

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

export function replySource(body: string, draft: string | null): 'OWN' | 'DRAFT_EDITED' | 'DRAFT_UNCHANGED' {
  if (!draft) return 'OWN'
  return squash(body) === squash(draft) ? 'DRAFT_UNCHANGED' : 'DRAFT_EDITED'
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const ticketUrl = (appUrl: string, ticket: Pick<CsTicket, 'id'>) => `${appUrl.replace(/\/$/, '')}/cs/${ticket.id}`

export function analysisHash(a: Pick<CsAnalysis, 'inputHash' | 'urgency' | 'category'>, orderNumber: string | null = null): string {
  return createHash('sha1').update([a.category, a.urgency, orderNumber ?? '', a.inputHash].join('|')).digest('hex')
}

export function textToHtml(text: string): string {
  return text.trim().split(/\n{2,}/).map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')
}

function factsOf(a: Pick<CsAnalysis, 'outputJson'>): string[] {
  try {
    const f = JSON.parse(a.outputJson || '{}').facts
    return Array.isArray(f) ? f.filter((x: unknown): x is string => typeof x === 'string' && x.trim() !== '') : []
  } catch { return [] }
}

const lines = (s: string) => esc(s.trim()).replace(/"/g, '&quot;').replace(/\n+/g, '<br>')

/** Owner 11/12: a red three-line summary (customer, order, where it stands), then the proposal, then the details. */
export function noteHtml(a: CsAnalysis, ticket: CsTicket, appUrl: string, items: OrderItem[] = []): string {
  const cat = CATEGORY_LABELS[a.category as CsCategory] ?? a.category
  const facts = factsOf(a)
  const details = [
    ...(items.length ? [`<b>Từng sản phẩm:</b><br>${items.map(it => lines(itemSummaryVi(it))).join('<br>')}`] : []),
    ...(facts.length ? [`Khách nêu: ${lines(facts.join('; '))}`] : []),
    `<a href="${ticketUrl(appUrl, ticket)}">${ticketUrl(appUrl, ticket)}</a>`,
  ]
  return [
    `<p><b>Ecom Manager</b> · ${esc(URGENCY_LABELS[a.urgency as CsUrgency] ?? a.urgency)} · ${esc(cat)}${ticket.orderNumber ? ` · ${esc(ticket.orderNumber)}` : ''}</p>`,
    `<p><span style="color:#d32f2f">${lines(a.summary)}</span></p>`,
    `<p><b>Đề xuất:</b><br>${lines(a.proposal)}</p>`,
    `<details><summary><b>Chi tiết</b></summary><p>${details.join('<br><br>')}</p></details>`,
  ].join('')
}

export function telegramText(a: CsAnalysis, ticket: CsTicket, appUrl: string): string {
  const badge = a.urgency === 'URGENT' ? '🔴 URGENT' : a.urgency === 'HIGH' ? '🟠 HIGH' : a.urgency
  const cat = CATEGORY_LABELS[a.category as CsCategory] ?? a.category
  return [
    `<b>${badge}</b> · ${esc(cat)}${ticket.orderNumber ? ` · <b>${esc(ticket.orderNumber)}</b>` : ''}`,
    `#${ticket.fdTicketId} ${esc(ticket.subject)}`,
    esc(a.summary),
    `<a href="${ticketUrl(appUrl, ticket)}">Mở trong tool</a>`,
  ].join('\n')
}

export async function notify(notifier: Notifier, ticket: CsTicket, a: CsAnalysis, settings: CsSettings, appUrl: string): Promise<boolean> {
  if (!settings.notifyLevels.includes(a.urgency)) return false
  if (ticket.lastNoteHash === analysisHash(a, ticket.orderNumber)) return false
  await notifier(telegramText(a, ticket, appUrl))
  return true
}

export function humanRequestedOf(a: Pick<CsAnalysis, 'outputJson'>): boolean {
  try { return JSON.parse(a.outputJson || '{}').humanRequested === true } catch { return false }
}

const withHumanOnly = (tags: string[], a: Pick<CsAnalysis, 'outputJson'>) =>
  humanRequestedOf(a) && !tags.includes(HUMAN_ONLY_TAG) ? [...tags, HUMAN_ONLY_TAG] : tags

export async function writeBack(fd: Pick<FreshdeskClient, 'update' | 'note'>, ticket: CsTicket, a: CsAnalysis, settings: CsSettings, appUrl: string): Promise<{ noted: boolean }> {
  const patch: Parameters<FreshdeskClient['update']>[1] = {
    priority: urgencyToPriority(a.urgency as CsUrgency),
    tags: withHumanOnly(tagsFor(a.category as CsCategory, a.urgency as CsUrgency, ticketTags(ticket.fdTags)), a),
  }
  if (ticket.orderNumber && (ticket.orderMatch === 'EXACT' || ticket.orderMatch === 'BY_EMAIL')) patch.custom_fields = { cf_order_id: ticket.orderNumber }
  await fd.update(ticket.fdTicketId, patch)
  await prisma.csTicket.update({ where: { id: ticket.id }, data: { fdPriority: patch.priority, fdTags: JSON.stringify(patch.tags) } })
  const hash = analysisHash(a, ticket.orderNumber)
  if (ticket.lastNoteHash === hash) return { noted: false }
  const ctx = ticket.orderNumber ? await buildOrderContext({ subject: '', texts: [], cfOrderId: ticket.orderNumber, email: null }) : null
  await fd.note(ticket.fdTicketId, noteHtml(a, ticket, appUrl, withChecks(ctx?.order?.items ?? [], checksOf(a.outputJson))))
  await prisma.csTicket.update({ where: { id: ticket.id }, data: { lastNoteHash: hash } })
  void settings
  return { noted: true }
}

async function storeOutgoing(ticket: CsTicket, fdId: number, author: 'AGENT' | 'STAFF', body: string, isPrivate: boolean, now: Date, source: MessageSource): Promise<CsMessage> {
  const msg = await prisma.csMessage.create({
    data: { ticketId: ticket.id, fdConversationId: String(fdId), author, private: isPrivate, bodyText: body, bodyHtml: textToHtml(body), fromEmail: 'support@litzzy.com', createdAt: now, source },
  })
  if (!isPrivate) await prisma.csTicket.update({ where: { id: ticket.id }, data: { lastReplyAt: now } })
  return msg
}

export async function autoReply(fd: Pick<FreshdeskClient, 'reply' | 'update'>, ticket: CsTicket, a: CsAnalysis, now = new Date(), opts: { afterHours?: boolean } = {}): Promise<CsMessage> {
  if (!a.draftReply) throw new Error('autoReply called without a draft')
  const followUp = !!opts.afterHours && a.needsHuman
  const body = customerReplyTiming(a.draftReply)
  const sent = await fd.reply(ticket.fdTicketId, textToHtml(body))
  const existingTags = ticketTags(ticket.fdTags)
  const wanted = opts.afterHours ? ['em-auto-replied', 'em-after-hours'] : ['em-auto-replied']
  const tags = withHumanOnly([...existingTags, ...wanted.filter(t => !existingTags.includes(t))], a)
  const status = followUp ? 3 : 6
  await fd.update(ticket.fdTicketId, { status, tags })
  const msg = await storeOutgoing(ticket, sent.id, 'AGENT', body, false, now, 'AGENT')
  await prisma.csTicket.update({ where: { id: ticket.id }, data: { autoReplied: true, needsHuman: followUp, fdStatus: status, fdTags: JSON.stringify(tags), lastAgentAt: now, ...(!followUp && { autoHandledAt: now }) } })
  return msg
}

export function afterHoursText(a: CsAnalysis, ticket: CsTicket, appUrl: string): string {
  const cat = CATEGORY_LABELS[a.category as CsCategory] ?? a.category
  return [
    `<b>🌙 Agent đã trả lời ngoài giờ</b> · ${esc(cat)}${ticket.orderNumber ? ` · <b>${esc(ticket.orderNumber)}</b>` : ''}`,
    `#${ticket.fdTicketId} ${esc(ticket.subject)}`,
    `Sáng mai nhân sự cần: ${esc(a.proposal)}`,
    `<a href="${ticketUrl(appUrl, ticket)}">Mở trong tool</a>`,
  ].join('\n')
}

export function humanHandoffText(a: CsAnalysis, ticket: CsTicket, appUrl: string): string {
  return [
    `<b>👤 Khách cần người thật trả lời</b>${ticket.orderNumber ? ` · <b>${esc(ticket.orderNumber)}</b>` : ''}`,
    `#${ticket.fdTicketId} ${esc(ticket.subject)}`,
    'Agent đã dừng trả lời ticket này. Nhân viên trả lời khách trong 24h, ký tên người thật.',
    esc(a.summary),
    `<a href="${ticketUrl(appUrl, ticket)}">Mở trong tool</a>`,
  ].join('\n')
}

export async function sendStaffReply(fd: Pick<FreshdeskClient, 'reply' | 'note' | 'update'>, ticket: CsTicket, body: string, opts: { private: boolean; source?: MessageSource; reader?: { id: string; name: string } }, now = new Date()): Promise<CsMessage> {
  const html = textToHtml(body)
  const sent = opts.private ? await fd.note(ticket.fdTicketId, html) : await fd.reply(ticket.fdTicketId, html)
  const read = opts.reader ? { staffReadAt: now, staffReadById: opts.reader.id, staffReadByName: opts.reader.name } : {}
  if (!opts.private) {
    await fd.update(ticket.fdTicketId, { status: 6 })
    await prisma.csTicket.update({ where: { id: ticket.id }, data: { fdStatus: 6, needsHuman: false, ...read } })
  } else if (opts.reader) {
    await prisma.csTicket.update({ where: { id: ticket.id }, data: read })
  }
  return storeOutgoing(ticket, sent.id, 'STAFF', body, opts.private, now, opts.source ?? 'OWN')
}

export async function dailyDigest(notifier: Notifier, appUrl: string): Promise<boolean> {
  const rows = await prisma.csTicket.groupBy({
    by: ['urgency'],
    where: { needsHuman: true, resolvedInTool: false, fdStatus: { notIn: [4, 5] } },
    _count: { _all: true },
  })
  if (!rows.length) return false
  const order: CsUrgency[] = ['URGENT', 'HIGH', 'NORMAL', 'LOW']
  const lines = order
    .map(u => ({ u, n: rows.find(r => r.urgency === u)?._count._all ?? 0 }))
    .filter(x => x.n > 0)
    .map(x => `${x.u}: ${x.n}`)
  const unknown = rows.find(r => !r.urgency)?._count._all ?? 0
  if (unknown) lines.push(`Chưa phân loại: ${unknown}`)
  await notifier([`<b>CS sáng nay</b> — ticket chờ xử lý`, ...lines, `<a href="${appUrl.replace(/\/$/, '')}/cs">Mở danh sách</a>`].join('\n'))
  return true
}

const URGENCY_ORDER: Record<string, number> = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 }

export async function resendAlerts(notifier: Notifier, appUrl: string, settings: Pick<CsSettings, 'notifyLevels'>, delayMs = 300): Promise<{ sent: number; failed: number }> {
  const tickets = await prisma.csTicket.findMany({
    where: { needsHuman: true, resolvedInTool: false, fdStatus: { notIn: [4, 5] }, urgency: { in: settings.notifyLevels } },
    include: { analyses: { orderBy: { runAt: 'desc' }, take: 1 } },
  })
  const rows = tickets
    .filter(t => t.analyses[0])
    .sort((a, b) => (URGENCY_ORDER[a.urgency ?? ''] ?? 9) - (URGENCY_ORDER[b.urgency ?? ''] ?? 9) || (a.lastCustomerAt?.getTime() ?? 0) - (b.lastCustomerAt?.getTime() ?? 0))
  let sent = 0
  let failed = 0
  for (const t of rows) {
    const { analyses, ...ticket } = t
    try {
      await notifier(telegramText(analyses[0], ticket as CsTicket, appUrl))
      sent += 1
    } catch { failed += 1 }
    if (delayMs) await new Promise(r => setTimeout(r, delayMs))
  }
  return { sent, failed }
}
