import { prisma } from '@/lib/db'
import { esc, type Notifier } from '@/lib/cs/actions'

const ALERT_AFTER = 5
const RUNS_PER_DAY = 720
// Running out of Freshdesk calls only defers work to the next cycle.
const BUDGET = 'Freshdesk request budget'

const when = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Ho_Chi_Minh', month: '2-digit', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d)

// A run cut off by a restart has no finishedAt and says nothing about the agent's health.
async function streakEndingBefore(before: Date | null): Promise<{ count: number; since: Date | null }> {
  const finished = { finishedAt: { not: null } }
  const lastOk = await prisma.csAgentRun.findFirst({ where: { ...finished, error: null, ...(before && { startedAt: { lt: before } }) }, orderBy: { startedAt: 'desc' }, select: { startedAt: true } })
  const failed = { ...finished, error: { not: null }, NOT: { error: { contains: BUDGET } }, startedAt: { ...(lastOk && { gt: lastOk.startedAt }), ...(before && { lt: before }) } }
  const [count, first] = await Promise.all([
    prisma.csAgentRun.count({ where: failed }),
    prisma.csAgentRun.findFirst({ where: failed, orderBy: { startedAt: 'asc' }, select: { startedAt: true } }),
  ])
  return { count, since: first?.startedAt ?? null }
}

export async function alertOnFailures(notifier: Notifier, appUrl: string): Promise<void> {
  try {
    const last = await prisma.csAgentRun.findFirst({ where: { finishedAt: { not: null } }, orderBy: { startedAt: 'desc' } })
    if (!last) return
    const link = appUrl ? `\n<a href="${appUrl.replace(/\/$/, '')}/cs/settings">Mở cài đặt CS</a>` : ''
    if (last.error?.includes(BUDGET)) return
    if (last.error) {
      const { count, since } = await streakEndingBefore(null)
      if (count !== ALERT_AFTER && count % RUNS_PER_DAY !== 0) return
      await notifier(`🚨 <b>Agent CS đang lỗi ${count} lượt liên tiếp</b>\nTừ ${when(since ?? last.startedAt)} (giờ VN). Ticket mới có thể chưa được phân tích và chưa báo về đây.\nLỗi: ${esc(last.error.trim().replace(/\s+/g, ' ').slice(0, 400))}${link}`)
      return
    }
    const { count, since } = await streakEndingBefore(last.startedAt)
    if (count < ALERT_AFTER || !since) return
    await notifier(`✅ <b>Agent CS đã chạy lại</b> sau ${count} lượt lỗi, từ ${when(since)} (giờ VN).${link}`)
  } catch (err: any) {
    console.warn('[cs] health alert failed:', err?.message ?? err)
  }
}
