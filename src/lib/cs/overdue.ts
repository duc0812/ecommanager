import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/db'
import type { Notifier } from '@/lib/cs/actions'

const DAY = 24 * 3600_000
const LEASE = 5 * 60_000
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

export async function remindOverdue(notifier: Notifier, appUrl: string, now: Date): Promise<void> {
  const open = { fdStatus: { notIn: [4, 5] }, resolvedInTool: false }
  const tickets = await prisma.csTicket.findMany({
    where: { ...open, OR: [{ category: null }, { category: { not: 'SPAM' } }], messages: { some: { author: 'CUSTOMER', private: false, createdAt: { lte: new Date(now.getTime() - DAY) } } } },
    select: { ...overdueSelect, overdueNotifiedFor: true },
  })
  let failed = 0
  for (const t of tickets) {
    const waiting = overdueCustomer(t.messages, handledThrough(t), now)
    if (!waiting || t.overdueNotifiedFor === waiting.id) continue
    const claim = await prisma.csTicket.updateMany({
      where: { id: t.id, ...open, lastReplyAt: t.lastReplyAt, overdueNotifiedFor: t.overdueNotifiedFor, OR: [{ overdueClaimedAt: null }, { overdueClaimedAt: { lt: new Date(now.getTime() - LEASE) } }] },
      data: { overdueClaimedAt: now },
    })
    if (!claim.count) continue
    const where = { id: t.id, overdueClaimedAt: now }
    try {
      const url = appUrl.replace(/\/$/, '') + '/cs/' + t.id
      const link = appUrl ? `\n<a href="${url}">Mở ticket để trả lời khách</a>` : ''
      const result = await notifier(`⏰ Ticket #${t.fdTicketId} đã chờ nhân sự trả lời 24 giờ.${link}`)
      if (result && typeof result === 'object' && (('skipped' in result && result.skipped) || ('error' in result && result.error))) throw new Error('Telegram')
      await prisma.csTicket.updateMany({ where, data: { overdueNotifiedFor: waiting.id, overdueClaimedAt: null } })
    } catch {
      failed++
      await prisma.csTicket.updateMany({ where, data: { overdueClaimedAt: null } })
    }
  }
  if (failed) throw new Error(`Telegram chưa gửi được ${failed} thông báo quá hạn`)
}
