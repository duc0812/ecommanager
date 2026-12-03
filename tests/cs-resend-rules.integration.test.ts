import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/db'
import { remindOverdue, mayAutoReplyNow } from '@/lib/cs/overdue'
import { customerReplyTiming } from '@/lib/cs/reply-timing'
import { prepareOpenResends, prepareResendForComplaint, reviewResend } from '@/lib/cs/resend-orders'

const start = new Date('2026-11-27T04:00:00Z')
const later = (h: number) => new Date(+start + h * 3600_000)
const id = 'resend-rules-ticket'
const source = 'resend-rules-original'
const actor = { id: 'staff-1', name: 'CS' }
const selection = [{ id: 'product', qty: 1 }]

async function clean() {
  await prisma.csTask.deleteMany({ where: { ticketId: id } })
  await prisma.csResendOrder.deleteMany({ where: { sourceOrderId: source } })
  await prisma.csTicket.deleteMany({ where: { id } })
}
beforeAll(async () => {
  const project = await prisma.project.create({ data: { name: 'Resend rules', startDate: start } })
  const store = await prisma.shopifyStore.create({ data: { shop: 'resend-rules.myshopify.com', projectId: project.id } })
  await prisma.order.create({ data: { id: source, storeId: store.id, projectId: project.id, shopifyOrderNumber: '#LIT9088', currency: 'USD', placedAt: start, financialStatus: 'PAID', grossAmount: 20, expectedPayout: 18,
    shippingAddress1: '10 Example St', shippingCity: 'Austin', shippingCountry: 'US', shippingName: 'Test Customer',
    lines: { create: [{ shopifyLineId: 'product', productTitle: 'Mug', qty: 2, unitPrice: 10, customAttributesJson: '[{"key":"Name","value":"Sam"}]' }, { shopifyLineId: 'addon', productTitle: 'Shipping protection', qty: 1, unitPrice: 1 }] } } })
})
beforeEach(async () => {
  await clean()
  await prisma.csTicket.create({ data: { id, fdTicketId: 80211, subject: 'Broken mug', category: 'DAMAGED_OR_DEFECTIVE', orderMatch: 'EXACT', orderId: source, fdStatus: 2, fdPriority: 2, fdCreatedAt: start, fdUpdatedAt: start, lastCustomerAt: start,
    messages: { create: { author: 'CUSTOMER', createdAt: start, bodyText: 'Broken' } } } })
})
afterAll(async () => { await clean(); await prisma.order.delete({ where: { id: source } }) })
const draft = () => prisma.csResendOrder.findUniqueOrThrow({ where: { sourceOrderId: source } })
const access = { data: { currentAppInstallation: { accessScopes: [{ handle: 'write_orders' }] } } }

it('rewords legacy response promises and preserves production facts', () => {
  expect(customerReplyTiming("We will get back to you within the next 24 hours.")).toBe("We will get back to you as soon as possible.")
  expect(customerReplyTiming("Production started within 24 hours.")).toBe("Production started within 24 hours.")
})

it('reminds internally once at 24h, including after a bot acknowledgement, and resets after a public staff reply', async () => {
  const notify = vi.fn().mockResolvedValue({ ok: true })
  await prisma.csMessage.createMany({ data: [
    { ticketId: id, author: 'AGENT', bodyText: 'Checking', createdAt: later(1) },
    { ticketId: id, author: 'STAFF', private: true, bodyText: 'Internal', createdAt: later(3) },
    { ticketId: id, author: 'CUSTOMER', bodyText: 'Any news?', createdAt: later(23) },
  ] })
  await prisma.csTicket.update({ where: { id }, data: { fdStatus: 3, lastCustomerAt: later(23), lastReplyAt: later(1) } })
  expect(await mayAutoReplyNow(id, later(23.99))).toBe(true)
  await remindOverdue(notify, 'https://example.test', later(23.99))
  expect(notify).not.toHaveBeenCalled()
  expect(await mayAutoReplyNow(id, later(24))).toBe(false)
  await remindOverdue(notify, 'https://example.test', later(24))
  await remindOverdue(notify, 'https://example.test', later(25))
  expect(notify).toHaveBeenCalledTimes(1)
  await prisma.csMessage.createMany({ data: [
    { ticketId: id, author: 'STAFF', bodyText: 'Replied', createdAt: later(26) },
    { ticketId: id, author: 'CUSTOMER', bodyText: 'Next question', createdAt: later(28) },
  ] })
  await remindOverdue(notify, '', later(51))
  expect(notify).toHaveBeenCalledTimes(1)
  await remindOverdue(notify, '', later(52))
  expect(notify).toHaveBeenCalledTimes(2)
})

it('groups a backlog in one Telegram notice and records every ticket separately', async () => {
  const second = await prisma.csTicket.create({ data: { fdTicketId: 80212, subject: 'Waiting', fdStatus: 2, fdPriority: 1, fdCreatedAt: start, fdUpdatedAt: start, lastCustomerAt: start,
    messages: { create: { author: 'CUSTOMER', createdAt: start, bodyText: 'Hello' } } } })
  try {
    const notify = vi.fn().mockResolvedValue({ ok: true })
    await remindOverdue(notify, 'https://example.test', later(25))
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toContain('#80211')
    expect(notify.mock.calls[0][0]).toContain('#80212')
    await remindOverdue(notify, 'https://example.test', later(26))
    expect(notify).toHaveBeenCalledTimes(1)
  } finally { await prisma.csTicket.delete({ where: { id: second.id } }) }
})

it('names the order, customer, subject, category, waiting time and summary of each overdue ticket, escaped', async () => {
  await prisma.csTicket.update({ where: { id }, data: { subject: 'Broken <mug> & lid', orderNumber: '#LIT9088', requesterName: 'Sam Lee', urgency: 'HIGH' } })
  await prisma.csAnalysis.create({ data: { ticketId: id, model: 'm', inputHash: 'h', outputJson: '{}', category: 'DAMAGED_OR_DEFECTIVE', urgency: 'HIGH', sentiment: 'NEGATIVE', summary: 'Khách báo cốc vỡ.', proposal: 'p', needsHuman: true, citedCaseIds: '[]', gateJson: '{}' } })
  const notify = vi.fn().mockResolvedValue({ ok: true })
  await remindOverdue(notify, 'https://example.test', later(50))
  const text = notify.mock.calls[0][0]
  for (const part of ['#80211', '#LIT9088', 'Sam Lee', 'Broken &lt;mug&gt; &amp; lid', 'Khách báo cốc vỡ.', 'Chờ 2 ngày 2 giờ', 'https://example.test/cs/' + id]) expect(text).toContain(part)
  expect(text).not.toContain('<mug>')
})

it('shows the customer message when a ticket has no analysis yet', async () => {
  await prisma.csMessage.updateMany({ where: { ticketId: id }, data: { bodyText: 'My mug   arrived broken' } })
  await prisma.csTicket.update({ where: { id }, data: { category: null } })
  const notify = vi.fn().mockResolvedValue({ ok: true })
  await remindOverdue(notify, '', later(25))
  expect(notify.mock.calls[0][0]).toContain('My mug arrived broken')
  expect(notify.mock.calls[0][0]).toContain('chưa phân tích')
})

it('keeps each overdue notice under the Telegram length limit', async () => {
  const long = 'x'.repeat(5000)
  const ids = Array.from({ length: 25 }, (_, i) => `overdue-long-${i}`)
  for (let i = 0; i < ids.length; i++) await prisma.csTicket.create({ data: { id: ids[i], fdTicketId: 90000 + i, subject: long, requesterName: long, fdStatus: 2, fdPriority: 1, fdCreatedAt: start, fdUpdatedAt: start, lastCustomerAt: start, messages: { create: { author: 'CUSTOMER', createdAt: start, bodyText: '&'.repeat(3000) } } } })
  try {
    const notify = vi.fn().mockResolvedValue({ ok: true })
    await remindOverdue(notify, 'https://example.test', later(25))
    const texts = notify.mock.calls.map(c => c[0] as string)
    expect(texts.length).toBeGreaterThan(1)
    for (const t of texts) expect(t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').length).toBeLessThanOrEqual(4096)
    expect(texts.join(' ').match(/#900[0-9]{2}/g)).toHaveLength(25)
  } finally { await prisma.csTicket.deleteMany({ where: { id: { in: ids } } }) }
})

it('retries a failed Telegram delivery and skips resolved tickets', async () => {
  const notify = vi.fn().mockResolvedValueOnce({ skipped: true }).mockResolvedValue({ ok: true })
  await expect(remindOverdue(notify, '', later(25))).rejects.toThrow('Telegram')
  await remindOverdue(notify, '', later(26))
  expect(notify).toHaveBeenCalledTimes(2)
  await prisma.csTicket.update({ where: { id }, data: { fdStatus: 4, overdueNotifiedFor: null } })
  await remindOverdue(notify, '', later(27))
  expect(notify).toHaveBeenCalledTimes(2)
})

it('prepares one held order per original across analyses, old tickets and repeat reports', async () => {
  await prepareResendForComplaint(id, source, 'ORDER_STATUS')
  expect(await prisma.csResendOrder.count({ where: { sourceOrderId: source } })).toBe(0)
  await prepareOpenResends()
  await prepareResendForComplaint('second-ticket', source, 'WRONG_ITEM')
  const d = await draft()
  expect(d.status).toBe('PENDING')
  expect(JSON.parse(d.snapshotJson).items.map((i: { id: string }) => i.id)).toEqual(['product'])
  await reviewResend(d, 'reject', [], actor)
  await prepareOpenResends()
  expect((await draft()).status).toBe('REJECTED')
})

it('creates exactly one free Shopify order for approved quantities only, and reconciles an unknown result', async () => {
  await prepareOpenResends()
  const d = await draft()
  const call = vi.fn().mockResolvedValueOnce(access).mockResolvedValueOnce({ reason: 'timeout' })
  await expect(reviewResend(d, 'approve', [{ id: 'addon', qty: 1 }], actor, call)).rejects.toThrow()
  expect(call).not.toHaveBeenCalled()
  await expect(reviewResend(d, 'approve', selection, actor, call)).rejects.toThrow('đối chiếu')
  expect(call.mock.calls[1][2].order.lineItems).toEqual([expect.objectContaining({ quantity: 1, priceSet: { shopMoney: { amount: '0.00', currencyCode: 'USD' } }, properties: [{ name: 'Name', value: 'Sam' }] })])
  const submitted = await draft()
  await expect(reviewResend(submitted, 'approve', selection, actor, call)).rejects.toThrow()
  expect(call).toHaveBeenCalledTimes(2)
  call.mockResolvedValueOnce({ data: { orders: { nodes: [{ id: 'new', name: '#LIT9090', tags: ['cs-resend-' + d.id] }] } } })
  await reviewResend(submitted, 'check', [], actor, call)
  expect((await draft()).shopifyNumber).toBe('#LIT9090')
})

it('hands an approved resend to Fulfillment once when the store has no write_orders grant', async () => {
  await prepareOpenResends()
  const d = await draft()
  const call = vi.fn().mockResolvedValue({ data: { currentAppInstallation: { accessScopes: [] } } })
  await reviewResend(d, 'approve', selection, actor, call)
  await expect(reviewResend(d, 'approve', selection, actor, call)).rejects.toThrow('được xử lý')
  const tasks = await prisma.csTask.findMany({ where: { ticketId: id } })
  expect(tasks).toHaveLength(1)
  expect(tasks[0]).toMatchObject({ type: 'RESEND', dept: 'FULFILLMENT', detail: expect.stringContaining('1 × Mug') })
  expect(tasks[0].detail).toContain('Sam')
  expect((await draft()).status).toBe('APPROVED_MANUAL')
  expect(call.mock.calls.every(c => !c[1].includes('mutation'))).toBe(true)
})
