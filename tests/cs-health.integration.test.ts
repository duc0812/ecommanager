import { beforeEach, afterAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/db'
import { alertOnFailures } from '@/lib/cs/health'

const base = new Date('2026-12-01T00:00:00Z').getTime()
const ok = () => vi.fn().mockResolvedValue({ ok: true })
let n = 0
async function run(error: string | null, finished = true) {
  const at = new Date(base + n++ * 120_000)
  await prisma.csAgentRun.create({ data: { startedAt: at, finishedAt: finished ? at : null, error } })
}
beforeEach(async () => { n = 0; await prisma.csAgentRun.deleteMany() })
afterAll(async () => { await prisma.csAgentRun.deleteMany() })

it('alerts once at the fifth failed run in a row, with the error escaped and its start time', async () => {
  const notify = ok()
  await run(null)
  for (let i = 0; i < 7; i++) { await run('bad <query> & limit'); await alertOnFailures(notify, 'https://example.test') }
  expect(notify).toHaveBeenCalledTimes(1)
  expect(notify.mock.calls[0][0]).toContain('bad &lt;query&gt; &amp; limit')
  expect(notify.mock.calls[0][0]).toContain('12/01/2026')
})

it('repeats once a day while it stays broken', async () => {
  const notify = ok()
  await prisma.csAgentRun.createMany({ data: Array.from({ length: 719 }, (_, i) => ({ startedAt: new Date(base + i * 120_000), finishedAt: new Date(base + i * 120_000), error: 'down' })) })
  await alertOnFailures(notify, '')
  expect(notify).not.toHaveBeenCalled()
  n = 719
  await run('down')
  await alertOnFailures(notify, '')
  expect(notify).toHaveBeenCalledTimes(1)
})

it('reports recovery once, and only after an outage it alerted on', async () => {
  const notify = ok()
  for (let i = 0; i < 5; i++) await run('down')
  await run(null)
  await alertOnFailures(notify, '')
  await run(null)
  await alertOnFailures(notify, '')
  for (let i = 0; i < 4; i++) await run('blip')
  await run(null)
  await alertOnFailures(notify, '')
  expect(notify).toHaveBeenCalledTimes(1)
  expect(notify.mock.calls[0][0]).toContain('chạy lại')
})

it('a run cut off by a restart neither breaks nor counts in the streak', async () => {
  const notify = ok()
  for (let i = 0; i < 4; i++) await run('down')
  await run(null, false)
  await run('down')
  await alertOnFailures(notify, '')
  expect(notify).toHaveBeenCalledTimes(1)
})

it('never throws when Telegram fails', async () => {
  for (let i = 0; i < 5; i++) await run('down')
  await expect(alertOnFailures(vi.fn().mockRejectedValue(new Error('net')), '')).resolves.toBeUndefined()
})

it('hitting the Freshdesk request budget is waiting, not failing: it neither counts nor ends a streak', async () => {
  const notify = ok()
  for (let i = 0; i < 8; i++) { await run('Freshdesk request budget (25) exhausted for this cycle | custom verify: Freshdesk request budget (25) exhausted for this cycle'); await alertOnFailures(notify, '') }
  expect(notify).not.toHaveBeenCalled()
  for (let i = 0; i < 4; i++) { await run('down'); await alertOnFailures(notify, '') }
  await run('Freshdesk request budget (25) exhausted for this cycle')
  await alertOnFailures(notify, '')
  expect(notify).not.toHaveBeenCalled()
  await run('down')
  await alertOnFailures(notify, '')
  await run('Freshdesk request budget (25) exhausted for this cycle')
  await alertOnFailures(notify, '')
  expect(notify).toHaveBeenCalledTimes(1)
})
