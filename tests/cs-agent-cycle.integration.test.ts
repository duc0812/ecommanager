import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/db'
import type { FdConversation, FdTicket, FreshdeskClient } from '@/lib/cs/freshdesk'
import { FreshdeskBudgetExceeded } from '@/lib/cs/freshdesk'
import type { Analysis } from '@/lib/cs/analysis-schema'
import type { Llm } from '@/lib/llm/anthropic'
import { runAgentCycle } from '@/lib/cs/agent'
import { analyzeTicket } from '@/lib/cs/analyze'
import { dailyDigest, replySource, resendAlerts, sendStaffReply } from '@/lib/cs/actions'
import { saveCsSettings } from '@/lib/cs/settings'
import ticketsPage from './fixtures/cs/tickets-page.json'
import conversations119 from './fixtures/cs/conversations-119.json'

const tickets = ticketsPage as unknown as FdTicket[]
const conv119 = conversations119 as unknown as FdConversation[]
const PROJECT = 'cs-cycle-project'
const SHOP = 'cs-cycle.myshopify.com'
const ORDERS = ['cs-cycle-4525', 'cs-cycle-3910']

type Call = { kind: string; id: number; payload?: any }
function fakeFd(): FreshdeskClient & { calls: Call[] } {
  const calls: Call[] = []
  let replyId = 900
  let noteId = 800
  const fd: any = {
    calls,
    requests: 0,
    async listTickets(_s: string, page = 1) { fd.requests++; return page === 1 ? tickets : [] },
    async getConversations(id: number) { fd.requests++; return id === 119 ? conv119 : [] },
    async reply(id: number, body: string) { fd.requests++; calls.push({ kind: 'reply', id, payload: body }); return { id: replyId++ } },
    async note(id: number, body: string) { fd.requests++; calls.push({ kind: 'note', id, payload: body }); return { id: noteId++ } },
    async update(id: number, patch: any) { fd.requests++; calls.push({ kind: 'update', id, payload: patch }) },
  }
  return fd
}

const base: Analysis = {
  category: 'ORDER_STATUS', urgency: 'NORMAL', sentiment: 'CALM', orderNumber: null, summary: 'Khách hỏi đơn đến đâu', facts: [], proposal: 'Gửi tracking',
  citedCaseIds: [], draftReply: 'Hi, your order is on its way.\n\nLitzzy Support', needsHuman: false, needsHumanReason: '', autoReplyEligible: true, autoReplyReason: 'first wismo', humanRequested: false, tasks: [], customAnswers: [],
}
let askHuman = false
function fakeLlm(): Llm & { calls: number; rootCauseCalls: number } {
  const llm = {
    calls: 0,
    rootCauseCalls: 0,
    async complete(i: any): Promise<any> {
      if (i.schemaName === 'root_cause') { llm.rootCauseCalls += 1; return { output: { stage: 'FACTORY', issueType: 'WRONG_TEXT', confidence: 'HIGH', evidence: 'e', affectedLineIds: [] }, tokensIn: 1, tokensOut: 1 } }
      throw new Error('complete not used here')
    },
    async analyze({ user }: { user: string }) {
      llm.calls++
      const output: Analysis = askHuman && user.includes('Ticket #119')
        ? { ...base, category: 'ADDRESS_CHANGE', urgency: 'HIGH', sentiment: 'ANGRY', orderNumber: '#LIT4525', summary: 'Khách muốn gặp người thật', proposal: 'Nhân viên trả lời trực tiếp', draftReply: 'Hi Paul,\n\nA member of our support team will personally reply within 24 hours.\n\nWarm regards,\nLitzzy Support', needsHuman: true, needsHumanReason: 'asked for a person', autoReplyEligible: true, autoReplyReason: 'handoff', humanRequested: true }
        : user.includes('Ticket #119') && user.includes('# Mode: AFTER_HOURS')
        ? { ...base, category: 'ADDRESS_CHANGE', urgency: 'HIGH', sentiment: 'ANGRY', orderNumber: '#LIT4525', summary: 'Khách báo gửi sai địa chỉ', facts: ['Địa chỉ mới: 12 Test St'], proposal: 'Áp địa chỉ mới trước khi xuất xưởng', draftReply: 'Hi Paul,\n\nThis is entirely on us. We have noted 12 Test St and the team applies it before production.\n\nWarm regards,\nLitzzy Support', needsHuman: true, needsHumanReason: 'staff applies the address', autoReplyEligible: true, autoReplyReason: 'after hours' }
        : user.includes('Ticket #119')
        ? { ...base, category: 'ADDRESS_CHANGE', urgency: 'HIGH', sentiment: 'ANGRY', orderNumber: '#LIT4525', summary: 'Khách báo gửi sai địa chỉ', facts: ['Địa chỉ mới: 12 Test St'], proposal: 'Liên hệ carrier đổi địa chỉ', draftReply: null, needsHuman: true, needsHumanReason: 'address', autoReplyEligible: false }
        : user.includes('Ticket #195')
          ? { ...base, orderNumber: '#LIT3910' }
          : { ...base, orderNumber: '#LIT5037', needsHuman: true, autoReplyEligible: false, draftReply: null }
      return { output, tokensIn: 10, tokensOut: 5 }
    },
  }
  return llm
}

function collector() {
  const texts: string[] = []
  return { texts, notifier: async (t: string) => { texts.push(t) } }
}

async function clean() {
  await prisma.appSetting.deleteMany({ where: { key: { startsWith: 'cs.llmCalls.' } } })
  await prisma.csTicket.deleteMany({})
  await prisma.csAgentRun.deleteMany({})
  await prisma.csCase.deleteMany({})
  await prisma.appSetting.deleteMany({ where: { key: { in: ['cs.settings', 'last_cs_run_result'] } } })
}

beforeAll(async () => {
  await prisma.project.upsert({ where: { id: PROJECT }, create: { id: PROJECT, name: 'CS cycle', startDate: new Date('2026-06-01') }, update: {} })
  const storeId = (await prisma.shopifyStore.upsert({ where: { shop: SHOP }, create: { shop: SHOP, projectId: PROJECT }, update: {} })).id
  const order = (id: string, number: string, email: string) => ({ id, projectId: PROJECT, storeId, shopifyOrderNumber: number, customerEmail: email, financialStatus: 'PAID', currency: 'USD', grossAmount: 10, expectedPayout: 9, placedAt: new Date('2026-10-10T00:00:00Z') })
  await prisma.order.upsert({ where: { id: ORDERS[0] }, update: {}, create: { ...order(ORDERS[0], '#LIT4525', 'paul.test@example.com'), pipelineStatus: 'EXPORTED', supplierHandoffAt: new Date('2026-10-12T00:00:00Z'),
    shipments: { create: [{ projectId: PROJECT, lineKey: '4525_1', trackingNumber: 'SWX664', status: 'IN_TRANSIT' }] } } })
  await prisma.order.upsert({ where: { id: ORDERS[1] }, update: {}, create: { ...order(ORDERS[1], '#LIT3910', 'dave.test@example.com'), pipelineStatus: 'EXPORTED',
    shipments: { create: [{ projectId: PROJECT, lineKey: '3910_1', trackingNumber: 'SWX391', status: 'IN_TRANSIT' }] } } })
})
beforeEach(clean)
afterAll(async () => { await clean(); await prisma.order.deleteMany({ where: { id: { in: ORDERS } } }) })

const deps = () => ({ fd: fakeFd(), llm: fakeLlm(), appUrl: 'http://app.test', now: new Date('2026-10-23T15:00:00Z') })

describe('runAgentCycle', () => {
  it('full cycle: syncs, analyses changed tickets, writes back and notifies HIGH only', async () => {
    const d = deps()
    const { texts, notifier } = collector()
    const run = await runAgentCycle({ ...d, notifier })
    expect(run.error).toBeNull()
    expect(run.ticketsSeen).toBe(3)
    expect(run.analysed).toBe(3)
    expect(run.autoReplied).toBe(0)
    const update119 = d.fd.calls.find(c => c.kind === 'update' && c.id === 119)!
    expect(update119.payload.priority).toBe(3)
    expect(update119.payload.tags).toContain('em-address-change')
    expect(update119.payload.tags).toContain('em-high')
    expect(update119.payload.tags).toContain('shadow-email-ai-agent')
    const update195 = d.fd.calls.find(c => c.kind === 'update' && c.id === 195)!
    expect(update195.payload.custom_fields).toEqual({ cf_order_id: '#LIT3910' })
    expect(d.fd.calls.filter(c => c.kind === 'note')).toHaveLength(3)
    expect(d.fd.calls.find(c => c.kind === 'note' && c.id === 119)!.payload).toContain('http://app.test/cs/')
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('#LIT4525')
    expect(texts[0]).toContain('HIGH')
    expect(d.fd.calls.filter(c => c.kind === 'reply')).toHaveLength(0)
    const t119 = await prisma.csTicket.findUnique({ where: { fdTicketId: 119 } })
    expect(t119!.needsHuman).toBe(true)
    expect(t119!.lastNoteHash).not.toBeNull()
  })

  it('auto-replies ticket 195 when settings allow and the gate passes', async () => {
    await saveCsSettings({ autoReplyEnabled: true })
    const d = deps()
    const run = await runAgentCycle({ ...d, notifier: collector().notifier })
    const replies = d.fd.calls.filter(c => c.kind === 'reply')
    expect(replies).toHaveLength(1)
    expect(replies[0].id).toBe(195)
    expect(replies[0].payload).toContain('<p>Hi, your order is on its way.</p>')
    const t = await prisma.csTicket.findUnique({ where: { fdTicketId: 195 }, include: { messages: true } })
    expect(t!.autoReplied).toBe(true)
    expect(t!.needsHuman).toBe(false)
    const agentMsg = t!.messages.find(m => m.author === 'AGENT')!
    expect(agentMsg.fdConversationId).toBe('900')
    const statusUpdate = d.fd.calls.find(c => c.kind === 'update' && c.id === 195 && c.payload.status === 6)
    expect(statusUpdate).toBeDefined()
    expect(statusUpdate!.payload.tags).toContain('em-auto-replied')
    expect(run.autoReplied).toBe(1)
  })

  it('after hours: replies to the waiting address-change ticket, leaves it Pending for staff and alerts Telegram', async () => {
    await saveCsSettings({ afterHoursAutoReply: true, afterHoursCategories: ['ADDRESS_CHANGE'] })
    const d = deps()
    const c = collector()
    const run = await runAgentCycle({ ...d, notifier: c.notifier })
    const replies = d.fd.calls.filter(c => c.kind === 'reply')
    expect(replies.map(r => r.id)).toEqual([119])
    expect(replies[0].payload).toContain('noted 12 Test St')
    const t = await prisma.csTicket.findUnique({ where: { fdTicketId: 119 }, include: { messages: true, analyses: { orderBy: { runAt: 'desc' }, take: 1 } } })
    expect(t!.autoReplied).toBe(true)
    expect(t!.lastAgentAt).toEqual(new Date('2026-10-23T15:00:00Z'))
    expect(t!.needsHuman).toBe(true)
    expect(t!.fdStatus).toBe(3)
    expect(JSON.parse(t!.analyses[0].gateJson).mode).toBe('AFTER_HOURS')
    const statusUpdate = d.fd.calls.find(c => c.kind === 'update' && c.id === 119 && c.payload.status === 3)
    expect(statusUpdate!.payload.tags).toEqual(expect.arrayContaining(['em-auto-replied', 'em-after-hours']))
    expect(c.texts.some(x => x.includes('ngoài giờ') && x.includes('#119'))).toBe(true)
    expect(run.autoReplied).toBe(1)
    const d2 = { ...deps(), now: new Date('2026-10-23T15:10:00Z') }
    await runAgentCycle({ ...d2, notifier: collector().notifier })
    expect(d2.fd.calls.filter(c => c.kind === 'reply')).toHaveLength(0)
  })

  it('after hours: a customer who asks for a person gets one handoff email, the ticket turns human-only, Telegram is told, and the agent stops', async () => {
    askHuman = true
    try {
      await saveCsSettings({ afterHoursAutoReply: true, afterHoursCategories: ['ADDRESS_CHANGE'] })
      const d = deps()
      const c = collector()
      await runAgentCycle({ ...d, notifier: c.notifier })
      const replies = d.fd.calls.filter(x => x.kind === 'reply')
      expect(replies.map(r => r.id)).toEqual([119])
      expect(replies[0].payload).toContain('personally reply as soon as possible')
      expect(replies[0].payload).toContain('For a faster reply, visit <a href="https://litzzy.com">https://litzzy.com</a> and use the chat button to message us.')
      const tagUpdates = d.fd.calls.filter(x => x.kind === 'update' && x.id === 119 && x.payload.tags)
      expect(tagUpdates.at(-1)!.payload.tags).toEqual(expect.arrayContaining(['em-human-only', 'em-auto-replied', 'em-after-hours']))
      expect(c.texts.some(t => t.includes('người thật') && t.includes('#119'))).toBe(true)
      const t = await prisma.csTicket.findUniqueOrThrow({ where: { fdTicketId: 119 } })
      expect(JSON.parse(t.fdTags)).toContain('em-human-only')
      const again = await analyzeTicket(t.id, { llm: fakeLlm(), now: new Date('2026-10-23T15:30:00Z'), force: true })
      expect(JSON.parse(again.gateJson).reasons.join(' ')).toContain('person')
    } finally {
      askHuman = false
    }
  })

  it('after hours: a ticket analysed in business mode and still waiting is re-analysed and answered once night falls', async () => {
    const day = { ...deps(), now: new Date('2026-10-23T03:00:00Z') }
    await runAgentCycle({ ...day, notifier: collector().notifier })
    expect(day.fd.calls.filter(c => c.kind === 'reply')).toHaveLength(0)
    await saveCsSettings({ afterHoursAutoReply: true, afterHoursCategories: ['ADDRESS_CHANGE'] })
    const night = { ...deps(), now: new Date('2026-10-23T15:00:00Z') }
    await runAgentCycle({ ...night, notifier: collector().notifier })
    expect(night.fd.calls.filter(c => c.kind === 'reply').map(r => r.id)).toEqual([119])
  })

  it('after hours: finds a waiting ticket beyond full pages of answered or already checked tickets', async () => {
    const day = { ...deps(), now: new Date('2026-10-23T03:00:00Z') }
    await runAgentCycle({ ...day, notifier: collector().notifier })
    const analysis = await prisma.csAnalysis.findFirstOrThrow({ where: { ticket: { fdTicketId: 119 } } })
    const { id: _id, ticketId: _ticketId, ...saved } = analysis
    const old = new Date('2026-10-01T00:00:00Z')
    for (let start = 0; start < 1200; start += 100) {
      await prisma.csTicket.createMany({ data: Array.from({ length: 100 }, (_, offset) => ({
        id: `night-backlog-${start + offset}`, fdTicketId: 100_000 + start + offset,
        subject: 'Previously handled', fdStatus: 2, fdPriority: 1,
        fdCreatedAt: old, fdUpdatedAt: old, lastCustomerAt: old,
        lastAnalysisAt: day.now, lastNoteHash: 'already-written',
        lastReplyAt: start + offset < 210 ? null : day.now,
      })) })
    }
    for (let start = 0; start < 210; start += 70) {
      await prisma.csAnalysis.createMany({ data: Array.from({ length: 70 }, (_, offset) => ({
        ...saved, ticketId: `night-backlog-${start + offset}`, gateJson: '{"mode":"AFTER_HOURS"}',
      })) })
    }
    await saveCsSettings({ afterHoursAutoReply: true, afterHoursCategories: ['ADDRESS_CHANGE'] })
    const night = { ...deps(), now: new Date('2026-10-23T15:00:00Z') }
    const run = await runAgentCycle({ ...night, notifier: collector().notifier })
    expect(run.error).toBeNull()
    expect(night.llm.calls).toBe(3)
    expect(night.fd.calls.filter(c => c.kind === 'reply').map(r => r.id)).toEqual([119])
    expect(night.fd.calls.some(c => c.id >= 100_000)).toBe(false)
  })

  it('during business hours the after-hours switch changes nothing', async () => {
    await saveCsSettings({ afterHoursAutoReply: true, afterHoursCategories: ['ADDRESS_CHANGE', 'ORDER_STATUS'] })
    const d = { ...deps(), now: new Date('2026-10-23T03:00:00Z') }
    await runAgentCycle({ ...d, notifier: collector().notifier })
    expect(d.fd.calls.filter(c => c.kind === 'reply')).toHaveLength(0)
  })

  it('does not auto-reply when autoReplyEnabled is false', async () => {
    const d = deps()
    await runAgentCycle({ ...d, notifier: collector().notifier })
    expect(d.fd.calls.filter(c => c.kind === 'reply')).toHaveLength(0)
    expect((await prisma.csTicket.findUnique({ where: { fdTicketId: 195 } }))!.needsHuman).toBe(true)
  })

  it('re-run with no changes posts no second note and no second telegram', async () => {
    const d = deps()
    const { texts, notifier } = collector()
    await runAgentCycle({ ...d, notifier })
    const notesBefore = d.fd.calls.filter(c => c.kind === 'note').length
    const run2 = await runAgentCycle({ ...d, notifier })
    expect(run2.analysed).toBe(0)
    expect(d.fd.calls.filter(c => c.kind === 'note').length).toBe(notesBefore)
    expect(texts).toHaveLength(1)
    expect(d.llm.calls).toBe(3)
  })

  it('runs without an llm: tickets sync, nothing is analysed, run has no error', async () => {
    const d = deps()
    const run = await runAgentCycle({ ...d, llm: null, notifier: collector().notifier })
    expect(run.error).toBeNull()
    expect(run.ticketsSeen).toBe(3)
    expect(run.analysed).toBe(0)
    expect(await prisma.csTicket.count()).toBe(3)
    expect(await prisma.csAnalysis.count()).toBe(0)
    const last = await prisma.appSetting.findUnique({ where: { key: 'last_cs_run_result' } })
    expect(JSON.parse(last!.value).ticketsSeen).toBe(3)
  })

  it('manual re-analysis never auto-replies and posts no second note or alert', async () => {
    await saveCsSettings({ autoReplyEnabled: true })
    const d = deps()
    const { texts, notifier } = collector()
    await runAgentCycle({ ...d, notifier })
    const t195 = await prisma.csTicket.findUnique({ where: { fdTicketId: 195 } })
    const t119 = await prisma.csTicket.findUnique({ where: { fdTicketId: 119 } })
    await prisma.csTicket.update({ where: { id: t195!.id }, data: { autoReplied: false, needsHuman: true } })
    const replies = d.fd.calls.filter(c => c.kind === 'reply').length
    const notes = d.fd.calls.filter(c => c.kind === 'note').length
    await runAgentCycle({ ...d, notifier }, { ticketIds: [t195!.id, t119!.id], force: true, autoReply: false })
    expect(d.llm.calls).toBe(5)
    expect(d.fd.calls.filter(c => c.kind === 'reply').length).toBe(replies)
    expect(d.fd.calls.filter(c => c.kind === 'note').length).toBe(notes)
    expect(texts).toHaveLength(1)
    expect(await prisma.csAnalysis.count({ where: { ticketId: t119!.id } })).toBe(2)
  })

  it('a failing notifier does not lose the ticket or skip the Freshdesk write-back', async () => {
    const d = deps()
    const run = await runAgentCycle({ ...d, notifier: async () => { throw new Error('telegram down') } })
    expect(run.error).toContain('telegram down')
    const t119 = await prisma.csTicket.findUnique({ where: { fdTicketId: 119 } })
    expect(t119!.needsHuman).toBe(true)
    expect(d.fd.calls.some(c => c.kind === 'update' && c.id === 119)).toBe(true)
    expect(d.fd.calls.some(c => c.kind === 'note' && c.id === 119)).toBe(true)
  })

  it('retries tickets that were never analysed', async () => {
    const d = deps()
    await runAgentCycle({ ...d, llm: null, notifier: collector().notifier })
    const run = await runAgentCycle({ ...d, notifier: collector().notifier })
    expect(run.analysed).toBe(3)
  })

  it('selects retry tickets without exceeding SQLite parameters when the open inbox is large', async () => {
    const d = deps()
    const now = d.now
    for (let start = 0; start < 1200; start += 100) {
      await prisma.csTicket.createMany({ data: Array.from({ length: 100 }, (_, offset) => ({
        id: `large-inbox-${start + offset}`, fdTicketId: 100_000 + start + offset,
        subject: 'Waiting for analysis', fdStatus: 2, fdPriority: 1,
        fdCreatedAt: now, fdUpdatedAt: now, lastCustomerAt: new Date(now.getTime() - (1200 - start - offset) * 1000),
      })) })
    }
    await prisma.csTicket.createMany({ data: [
      { id: 'large-inbox-closed', fdTicketId: 200_000, fdStatus: 5, resolvedInTool: false },
      { id: 'large-inbox-resolved', fdTicketId: 200_001, fdStatus: 4, resolvedInTool: false },
      { id: 'large-inbox-done', fdTicketId: 200_002, fdStatus: 2, resolvedInTool: true },
    ].map(t => ({ ...t, subject: 'Already done', fdPriority: 1, fdCreatedAt: now, fdUpdatedAt: now, lastCustomerAt: new Date('2026-10-01') })) })
    const run = await runAgentCycle({ ...d, notifier: collector().notifier })
    expect(run.error).toBeNull()
    expect(run.ticketsSeen).toBe(3)
    expect(run.analysed).toBe(13)
    expect(d.llm.calls).toBe(13)
    const retried = await prisma.csAnalysis.findMany({ where: { ticket: { fdTicketId: { gte: 100_000 } } }, select: { ticketId: true } })
    expect(retried.map(a => a.ticketId).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `large-inbox-${i}`))
    expect(d.fd.calls.some(c => c.kind === 'reply')).toBe(false)
  })

  it('pushes cf_order_id only for a matched order', async () => {
    const d = deps()
    await runAgentCycle({ ...d, notifier: collector().notifier })
    const update194 = d.fd.calls.find(c => c.kind === 'update' && c.id === 194)!
    expect(update194.payload.custom_fields).toBeUndefined()
    const update195 = d.fd.calls.find(c => c.kind === 'update' && c.id === 195)!
    expect(update195.payload.custom_fields).toEqual({ cf_order_id: '#LIT3910' })
  })

  it('finishes the write-back and alert of a ticket whose first cycle ran out of Freshdesk budget', async () => {
    const d = deps()
    const { texts, notifier } = collector()
    const realNote = d.fd.note.bind(d.fd)
    let cut = true
    d.fd.note = async (id: number, body: string) => {
      if (cut && id === 119) { cut = false; throw new FreshdeskBudgetExceeded(25) }
      return realNote(id, body)
    }
    const run1 = await runAgentCycle({ ...d, notifier })
    expect(run1.error).toContain('budget')
    expect(d.fd.calls.some(c => c.kind === 'note' && c.id === 119)).toBe(false)
    expect(d.llm.calls).toBe(1)
    const run2 = await runAgentCycle({ ...d, notifier })
    expect(d.llm.calls).toBe(3)
    expect(d.fd.calls.some(c => c.kind === 'note' && c.id === 119)).toBe(true)
    expect(texts.filter(t => t.includes('#LIT4525'))).toHaveLength(1)
    expect(run2.error).toBeNull()
  })

  it('never analyses closed or resolved tickets', async () => {
    const d = deps()
    const closed = tickets.map(t => (t.id === 194 ? { ...t, status: 5 } : t))
    d.fd.listTickets = async (_s: string, page = 1) => (page === 1 ? closed : []) as any
    const run = await runAgentCycle({ ...d, notifier: collector().notifier })
    expect(run.analysed).toBe(2)
    expect(d.llm.calls).toBe(2)
    expect((await prisma.csTicket.findUnique({ where: { fdTicketId: 194 }, include: { analyses: true } }))!.analyses).toHaveLength(0)
  })

  it('keeps going when one ticket analysis throws and records the error', async () => {
    const d = deps()
    const llm: Llm = { complete: d.llm.complete, async analyze(i) { if (i.user.includes('Ticket #194')) throw new Error('boom'); return d.llm.analyze(i) } }
    const run = await runAgentCycle({ ...d, llm, notifier: collector().notifier })
    expect(run.analysed).toBe(2)
    expect(run.error).toContain('boom')
  })
})

describe('llm cap in the cycle', () => {
  it('stops triage at the cap, reports it as partial and leaves tickets unanalysed', async () => {
    await saveCsSettings({ llmDailyCallCap: 1 })
    const d = deps()
    const run = await runAgentCycle({ ...d, notifier: collector().notifier })
    expect(run.analysed).toBe(1)
    expect(run.error).toBeNull()
    expect(run.partial).toContain('trần')
    expect(await prisma.csTicket.count({ where: { lastAnalysisAt: null, fdStatus: { notIn: [4, 5] } } })).toBe(2)
    await saveCsSettings({ llmDailyCallCap: 500 })
  })
})

describe('root cause in the cycle', () => {
  it('investigates at most 5 problem tickets per run', async () => {
    const d = deps()
    await runAgentCycle({ ...d, notifier: collector().notifier })
    const storeId = (await prisma.shopifyStore.findUnique({ where: { shop: SHOP } }))!.id
    for (let i = 0; i < 6; i++) {
      const t = await prisma.csTicket.create({ data: { fdTicketId: 7000 + i, subject: `p${i}`, fdStatus: 2, fdPriority: 1, category: 'WRONG_ITEM', orderId: ORDERS[0], orderNumber: '#LIT4525', orderMatch: 'EXACT', fdCreatedAt: new Date(), fdUpdatedAt: new Date(), lastCustomerAt: new Date(Date.now() - i * 1000), lastAnalysisAt: new Date(), lastNoteHash: 'x' } })
      await prisma.csAnalysis.create({ data: { ticketId: t.id, model: 'm', inputHash: 'h', outputJson: '{}', category: 'WRONG_ITEM', urgency: 'HIGH', sentiment: 'CALM', summary: 's', proposal: 'p', needsHuman: true } })
    }
    void storeId
    const before = d.llm.rootCauseCalls
    await runAgentCycle({ ...d, notifier: collector().notifier })
    expect(d.llm.rootCauseCalls - before).toBe(5)
    expect(await prisma.csAnalysis.count({ where: { rootCauseStage: 'FACTORY' } })).toBeGreaterThanOrEqual(5)
  })
})

describe('reply source', () => {
  it('replySource tells unchanged, edited and own replies apart', () => {
    expect(replySource('Hi\n\nthere ', 'Hi there')).toBe('DRAFT_UNCHANGED')
    expect(replySource('Hi there!', 'Hi there')).toBe('DRAFT_EDITED')
    expect(replySource('x', null)).toBe('OWN')
  })
  it('sendStaffReply stores the source', async () => {
    const d = deps()
    await runAgentCycle({ ...d, notifier: collector().notifier })
    const ticket = await prisma.csTicket.findUnique({ where: { fdTicketId: 195 } })
    const msg = await sendStaffReply(d.fd, ticket!, 'Hi, your order is on its way.\n\nLitzzy Support', { private: false, source: 'DRAFT_UNCHANGED' })
    expect(msg.source).toBe('DRAFT_UNCHANGED')
    expect(msg.author).toBe('STAFF')
    const own = await sendStaffReply(d.fd, ticket!, 'Custom text', { private: false })
    expect(own.source).toBe('OWN')
  })

  it('a staff reply sent from the tool counts as reading the ticket', async () => {
    const d = deps()
    await runAgentCycle({ ...d, notifier: collector().notifier })
    const ticket = await prisma.csTicket.findUnique({ where: { fdTicketId: 195 } })
    await sendStaffReply(d.fd, ticket!, 'Hi, your order is on its way.', { private: false, reader: { id: 'u1', name: 'Huyền' } }, new Date('2026-10-23T16:00:00Z'))
    const after = await prisma.csTicket.findUniqueOrThrow({ where: { fdTicketId: 195 } })
    expect(after.staffReadByName).toBe('Huyền')
    expect(after.staffReadAt).toEqual(new Date('2026-10-23T16:00:00Z'))
  })
})

describe('dailyDigest', () => {
  it('counts open needs-human tickets by urgency', async () => {
    const mk = (fdId: number, urgency: string) => prisma.csTicket.create({ data: { fdTicketId: fdId, subject: 's', fdStatus: 2, fdPriority: 1, urgency, needsHuman: true, fdCreatedAt: new Date(), fdUpdatedAt: new Date() } })
    await mk(1, 'URGENT'); await mk(2, 'URGENT'); await mk(3, 'NORMAL')
    await prisma.csTicket.create({ data: { fdTicketId: 4, subject: 'closed', fdStatus: 5, fdPriority: 1, urgency: 'URGENT', needsHuman: true, fdCreatedAt: new Date(), fdUpdatedAt: new Date() } })
    const { texts, notifier } = collector()
    expect(await dailyDigest(notifier, 'http://app.test')).toBe(true)
    expect(texts[0]).toContain('URGENT: 2')
    expect(texts[0]).toContain('NORMAL: 1')
    expect(texts[0]).not.toContain('URGENT: 3')
  })
  it('sends nothing when the queue is empty', async () => {
    const { texts, notifier } = collector()
    expect(await dailyDigest(notifier, 'http://app.test')).toBe(false)
    expect(texts).toHaveLength(0)
  })
})

describe('resendAlerts', () => {
  it('re-sends one alert per open needs-human ticket at a notify level, urgent first', async () => {
    const mk = async (fdId: number, urgency: string, patch: Record<string, unknown> = {}) => {
      const t = await prisma.csTicket.create({ data: { fdTicketId: fdId, subject: `s${fdId}`, fdStatus: 2, fdPriority: 1, urgency, needsHuman: true, orderNumber: `#LIT${fdId}`, fdCreatedAt: new Date(), fdUpdatedAt: new Date(), ...patch } })
      await prisma.csAnalysis.create({ data: { ticketId: t.id, model: 'm', inputHash: 'h', outputJson: '{}', category: 'ORDER_STATUS', urgency, sentiment: 'CALM', summary: `sum${fdId}`, proposal: 'p', needsHuman: true } })
      return t
    }
    await mk(11, 'HIGH'); await mk(12, 'URGENT'); await mk(13, 'NORMAL'); await mk(14, 'URGENT', { fdStatus: 5 }); await mk(15, 'HIGH', { needsHuman: false })
    const { texts, notifier } = collector()
    const r = await resendAlerts(notifier, 'http://app.test', { notifyLevels: ['URGENT', 'HIGH'] }, 0)
    expect(r.sent).toBe(2)
    expect(texts[0]).toContain('#LIT12')
    expect(texts[1]).toContain('#LIT11')
    expect(texts.join(' ')).not.toContain('#LIT13')
  })
})
