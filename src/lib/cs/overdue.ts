import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/db'
import { esc, type Notifier } from '@/lib/cs/actions'
import { CATEGORY_LABELS } from '@/lib/cs/labels'
import type { CsCategory } from '@/lib/cs/triage'

const DAY = 24 * 3600_000
const LEASE = 5 * 60_000
const BATCH = 10
const crop = (s: string, max: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t }
const messageFields = { id: true, author: true, private: true, createdAt: true } as const
type Message = { id: string; author: string; private: boolean; createdAt: Date }

// An acknowledgement or a private note does not finish a human handoff. A second
// customer message in the same wait does not postpone the reminder.
export function overdueCustomer(messages: Message[], handledAt: Date | null, now: Date): Message | undefined {
  let answeredAt = handledAt?.getTime() ?? -Infinity
  for (const m of messages) if (!m.private && m.author === 'STAFF') answeredAt = Math.max(answeredAt, m.createdAt.getTime())
  return messages.find(m => !m.private && m.author === 'CUSTOMER' && m.createdAt.getTime() > answeredAt && m.createdAt.getTime() <= now.getTime() - DAY)
}

const overdueSelect = {
  id: true, fdTicketId: true, fdStatus: true, needsHuman: true, autoReplied: true, lastReplyAt: true, lastCustomerAt: true, autoHandledAt: true,
  messages: { where: { private: false, author: { in: ['STAFF', 'CUSTOMER'] } }, select: messageFields, orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.CsTicketSelect

function handledThrough(t: { autoHandledAt: Date | null; fdStatus: number; autoReplied: boolean; needsHuman: boolean; lastReplyAt: Date | null; lastCustomerAt: Date | null }) {
  // Legacy tickets answered in full before autoHandledAt was introduced.
  if (t.fdStatus === 6 && t.autoReplied && !t.needsHuman && t.lastReplyAt && t.lastCustomerAt && t.lastReplyAt >= t.lastCustomerAt) return t.lastReplyAt
  return t.autoHandledAt
}

export async function mayAutoReplyNow(id: string, now: Date): Promise<boolean> {
  const t = await prisma.csTicket.findFirst({ where: { id, fdStatus: { notIn: [4, 5] }, resolvedInTool: false }, select: overdueSelect })
  return !!t && !!t.lastCustomerAt && (!t.lastReplyAt || t.lastReplyAt < t.lastCustomerAt) && !overdueCustomer(t.messages, handledThrough(t), now)
}

function waitedVi(since: Date, now: Date): string {
  const hours = Math.floor((now.getTime() - since.getTime()) / 3600_000)
  const days = Math.floor(hours / 24)
  return days ? `${days} ngày${hours % 24 ? ` ${hours % 24} giờ` : ''}` : `${hours} giờ`
}

async function overdueEntries(batch: { id: string; waitingAt: Date }[], appUrl: string, now: Date): Promise<string[]> {
  const rows = await prisma.csTicket.findMany({
    where: { id: { in: batch.map(t => t.id) } },
    select: {
      id: true, fdTicketId: true, subject: true, orderNumber: true, requesterName: true, requesterEmail: true, category: true, urgency: true, lastCustomerAt: true,
      analyses: { orderBy: { runAt: 'desc' }, take: 1, select: { summary: true, runAt: true } },
      messages: { where: { private: false, author: 'CUSTOMER' }, orderBy: { createdAt: 'desc' }, take: 1, select: { bodyText: true } },
    },
  })
  const byId = new Map(rows.map(r => [r.id, r]))
  return batch.flatMap(b => {
    const t = byId.get(b.id)
    if (!t) return []
    const analysis = t.analyses[0]
    const current = analysis && (!t.lastCustomerAt || analysis.runAt >= t.lastCustomerAt)
    const badge = t.urgency === 'URGENT' ? '🔴' : t.urgency === 'HIGH' ? '🟠' : '⚪'
    const category = t.category ? CATEGORY_LABELS[t.category as CsCategory] ?? t.category : 'chưa phân tích'
    const customer = t.requesterName || t.requesterEmail
    const id = appUrl ? `<a href="${appUrl.replace(/\/$/, '')}/cs/${t.id}">#${t.fdTicketId}</a>` : `#${t.fdTicketId}`
    const detail = current ? analysis.summary : t.messages[0]?.bodyText ?? ''
    return [[
      `${badge} ${id}${t.orderNumber ? ` · <b>${esc(t.orderNumber)}</b>` : ''} · ${esc(category)} · Chờ ${waitedVi(b.waitingAt, now)}`,
      [customer && esc(crop(customer, 40)), esc(crop(t.subject, 70))].filter(Boolean).join(' — '),
      detail && `${current ? '' : 'Khách viết: '}${esc(crop(detail, 200))}`,
    ].filter(Boolean).join('\n')]
  })
}

export async function remindOverdue(notifier: Notifier, appUrl: string, now: Date): Promise<void> {
  const open = { fdStatus: { notIn: [4, 5] }, resolvedInTool: false }
  const tickets = await prisma.csTicket.findMany({
    where: { ...open, OR: [{ category: null }, { category: { not: 'SPAM' } }], messages: { some: { author: 'CUSTOMER', private: false, createdAt: { lte: new Date(now.getTime() - DAY) } } } },
    select: { ...overdueSelect, overdueNotifiedFor: true }, orderBy: { lastCustomerAt: 'desc' },
  })
  const batch: { id: string; waitingId: string; waitingAt: Date }[] = []
  let sent = 0
  async function sendBatch() {
    const ids = batch.map(t => t.id)
    try {
      const entries = await overdueEntries(batch, appUrl, now)
      const result = await notifier(`⏰ <b>${batch.length} ticket đã chờ nhân sự trả lời ít nhất 24 giờ</b>\n\n${entries.join('\n\n')}`)
      if (result && typeof result === 'object' && (('skipped' in result && result.skipped) || ('error' in result && result.error))) throw new Error('Telegram')
      await prisma.$transaction(batch.map(t => prisma.csTicket.updateMany({
        where: { id: t.id, overdueClaimedAt: now }, data: { overdueNotifiedFor: t.waitingId, overdueClaimedAt: null },
      })))
    } catch {
      await prisma.csTicket.updateMany({ where: { id: { in: ids }, overdueClaimedAt: now }, data: { overdueClaimedAt: null } })
      throw new Error('Telegram chưa gửi được thông báo quá hạn')
    }
    sent++
    batch.length = 0
  }
  for (const t of tickets) {
    const waiting = overdueCustomer(t.messages, handledThrough(t), now)
    if (!waiting || t.overdueNotifiedFor === waiting.id) continue
    const claim = await prisma.csTicket.updateMany({
      where: { id: t.id, ...open, lastReplyAt: t.lastReplyAt, overdueNotifiedFor: t.overdueNotifiedFor, OR: [{ overdueClaimedAt: null }, { overdueClaimedAt: { lt: new Date(now.getTime() - LEASE) } }] },
      data: { overdueClaimedAt: now },
    })
    if (!claim.count) continue
    batch.push({ id: t.id, waitingId: waiting.id, waitingAt: waiting.createdAt })
    if (batch.length === BATCH) await sendBatch()
    if (sent === 5) break
  }
  if (batch.length) await sendBatch()
}
