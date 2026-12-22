import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/db'
import { pushedShipmentRows } from '@/lib/fulfillment/auto-fulfill'

const PROJECT = 'proj_pmany'
const SUP = 'sup_pmany'
const OTHER_SUP = 'sup_pmany_other'
const COUNT = 1310
let storeId = ''
const orderId = (i: number) => `gid://test/Order/pmany-${i}`

async function cleanup() {
  await prisma.order.deleteMany({ where: { projectId: PROJECT } })
  await prisma.shopifyStore.deleteMany({ where: { shop: 'pmany.myshopify.com' } })
  await prisma.supplier.deleteMany({ where: { id: { in: [SUP, OTHER_SUP] } } })
  await prisma.project.deleteMany({ where: { id: PROJECT } })
}

beforeAll(async () => {
  await cleanup()
  await prisma.project.create({ data: { id: PROJECT, name: 'Pushed many', startDate: new Date('2026-01-01') } })
  const store = await prisma.shopifyStore.create({ data: { projectId: PROJECT, shop: 'pmany.myshopify.com' } })
  storeId = store.id
  await prisma.supplier.createMany({ data: [{ id: SUP, name: 'Pmany', code: 'pmany' }, { id: OTHER_SUP, name: 'Pmany other', code: 'pmany_other' }] })
  const all = Array.from({ length: COUNT }, (_, i) => i)
  for (let at = 0; at < COUNT; at += 200) {
    const part = all.slice(at, at + 200)
    await prisma.order.createMany({ data: part.map(i => ({
      id: orderId(i), projectId: PROJECT, storeId, shopifyOrderNumber: `#PMANY${i}`, financialStatus: 'PAID', currency: 'USD',
      grossAmount: 1, expectedPayout: 1, totalFees: 0, refundedAmount: 0, placedAt: new Date('2026-10-20'), pipelineStatus: 'EXPORTED',
    })) })
    await prisma.shipment.createMany({ data: part.map(i => ({
      orderId: orderId(i), projectId: PROJECT, lineKey: `PMANY${i}_1`, supplierId: i === 7 ? OTHER_SUP : SUP, trackingNumber: `TRK${i}`,
    })) })
    await prisma.supplierOrderPush.createMany({ data: part.map(i => ({
      orderId: orderId(i), supplierId: SUP, externalOrderId: `PMANY${i}`, status: i === 8 ? 'CANCELLED' : 'CREATED', requestJson: '{}',
    })) })
  }
}, 60_000)

afterAll(cleanup, 60_000)

describe('pushedShipmentRows', () => {
  it('reads a store with more pushes than one query can bind, each push once', async () => {
    const rows = await pushedShipmentRows(storeId)
    expect(rows.size).toBe(COUNT - 2)
    expect(Array.from(rows.values()).every(r => r.length === 1)).toBe(true)
    expect(rows.get('PMANY0')).toEqual([{ lineKey: 'PMANY0_1', tracking: 'TRK0' }])
    expect(rows.get(`PMANY${COUNT - 1}`)).toEqual([{ lineKey: `PMANY${COUNT - 1}_1`, tracking: `TRK${COUNT - 1}` }])
    expect(rows.has('PMANY7')).toBe(false)
    expect(rows.has('PMANY8')).toBe(false)
  })
})
