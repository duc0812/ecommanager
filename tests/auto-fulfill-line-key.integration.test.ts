import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchSheetCsv: vi.fn(),
  fetchFulfillmentOrders: vi.fn(),
  createFulfillment: vi.fn(),
  listTabs: vi.fn(),
  readRange: vi.fn(),
}))
vi.mock('@/lib/google-sheets', () => ({ listTabs: mocks.listTabs, readRange: mocks.readRange }))
vi.mock('@/lib/fulfillment/parse-sheet', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/fulfillment/parse-sheet')>()),
  fetchSheetCsv: mocks.fetchSheetCsv,
}))
vi.mock('@/lib/shopify-orders', () => ({
  fetchOrderFulfillmentOrdersByNames: mocks.fetchFulfillmentOrders,
  createFulfillment: mocks.createFulfillment,
}))

import { prisma } from '@/lib/db'
import { runAutoFulfill, type AutoFulfillSummary } from '@/lib/fulfillment/auto-fulfill'
import type { FulfillmentOrderRef } from '@/lib/fulfillment/build-fulfill-plan'

const SHOP = 'lky.myshopify.com'
const PROJECT = 'proj_lky'
const MANGO = 'sup_lky_mango'
const JOMALL = 'sup_lky_jomall'
const PG = 'sup_lky_pg'
const MERCHIZE = 'sup_lky_merchize'
const NOW = new Date('2026-11-06T00:00:00Z')
const PLACED = new Date('2026-10-20T00:00:00Z')
const EXPORTED_AT = new Date('2026-10-22T00:00:00Z')
let storeId = ''

// The two read-back sheets as the suppliers fill them: Mangoshao keeps the bare order number and the line key in Order Vendor,
// Jomall writes the line key in Order Number.
const SHEETS = [
  { id: 'm', name: 'Mangoshao', url: 'https://docs.google.com/spreadsheets/d/lkyMango/edit', enabled: true },
  { id: 'j', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/lkyJomall/edit', enabled: true },
]
const HEAD = 'Date,Order Number,Order Vendor,SKU,Tracking\n'
let mangoRows: string[] = []
let jomallRows: string[] = []

type LineSpec = { supplierId?: string; addOn?: boolean; shipment?: boolean }
const lineId = (name: string, n: number) => `gid://test/LineItem/lky-${name}-${n}`
const orderId = (name: string) => `gid://test/Order/lky-${name}`

// What Shopify answers: every line of the order open, the add-ons on a fulfillment order of their own.
let served = new Map<string, FulfillmentOrderRef[]>()

async function makeOrder(name: string, specs: LineSpec[]) {
  await prisma.order.create({ data: {
    id: orderId(name), projectId: PROJECT, storeId, shopifyOrderNumber: `#${name}`, financialStatus: 'PAID', currency: 'USD',
    grossAmount: 1, expectedPayout: 1, totalFees: 0, refundedAmount: 0, placedAt: PLACED, fulfillmentStatus: 'UNFULFILLED', pipelineStatus: 'EXPORTED',
  } })
  let key = 0
  const products: FulfillmentOrderRef['lineItems'] = []
  const addOns: FulfillmentOrderRef['lineItems'] = []
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i]
    const id = lineId(name, i + 1)
    const supplierId = s.addOn ? null : (s.supplierId ?? MANGO)
    await prisma.orderLine.create({ data: {
      orderId: orderId(name), shopifyLineId: id, sku: s.addOn ? null : `SKU-${i + 1}`, productTitle: s.addOn ? 'Shipping Protection' : 'Hoodie',
      qty: 1, unitPrice: 10, linePosition: i, resolvedSupplierId: supplierId, designDriveLink: 'https://drive.example/file',
      exportedAt: s.addOn ? null : EXPORTED_AT, exportedToSupplierId: supplierId,
    } })
    if (s.addOn) {
      addOns.push({ id: `FOL-${name}-${i + 1}`, remainingQuantity: 1, shopifyLineId: id, sku: null })
      continue
    }
    key++
    if (s.shipment) await prisma.shipment.create({ data: { orderId: orderId(name), projectId: PROJECT, lineKey: `${name}_${key}`, shopifyLineId: id, supplierId } })
    products.push({ id: `FOL-${name}-${i + 1}`, remainingQuantity: 1, shopifyLineId: id, sku: `SKU-${i + 1}` })
  }
  served.set(name, [
    { id: `FO-${name}`, status: 'OPEN', lineItems: products },
    ...(addOns.length ? [{ id: `FO-${name}-addon`, status: 'OPEN', lineItems: addOns }] : []),
  ])
}

const run = (apply = true) => runAutoFulfill({ shop: SHOP, accessToken: 'token-lky', storeId, sheets: SHEETS, minAgeDays: 5, apply, now: NOW })
const rowOf = (s: AutoFulfillSummary, name: string) => s.rows.find(r => r.baseOrder === name)!
const calls = () => mocks.createFulfillment.mock.calls.map(c => [c[2].fulfillmentOrderId, c[2].lineItems.map((l: any) => l.id), c[2].trackingInfo?.number ?? null])
const shipmentsOf = (name: string) => prisma.shipment.findMany({ where: { orderId: orderId(name) }, orderBy: { lineKey: 'asc' }, select: { lineKey: true, trackingNumber: true, status: true, shopifyFulfillmentId: true } })
const orderState = (name: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId(name) }, select: { fulfillmentStatus: true, pipelineStatus: true } })

async function cleanup() {
  const stores = await prisma.shopifyStore.findMany({ where: { shop: SHOP }, select: { id: true } })
  await prisma.order.deleteMany({ where: { storeId: { in: stores.map(s => s.id) } } })
  await prisma.shopifyStore.deleteMany({ where: { shop: SHOP } })
  await prisma.supplier.deleteMany({ where: { id: { in: [MANGO, JOMALL, PG, MERCHIZE] } } })
  await prisma.project.deleteMany({ where: { id: PROJECT } })
}

beforeAll(async () => {
  await cleanup()
  await prisma.project.create({ data: { id: PROJECT, name: 'LKY', startDate: new Date('2026-05-01') } })
  storeId = (await prisma.shopifyStore.create({ data: { shop: SHOP, orderPrefix: 'LKY', connectedAt: new Date('2026-09-01') } })).id
  await prisma.supplier.create({ data: { id: MANGO, name: 'Mangoshao', code: 'LKYMANGO' } })
  await prisma.supplier.create({ data: { id: JOMALL, name: 'Jomall', code: 'LKYJOMALL' } })
  await prisma.supplier.create({ data: { id: PG, name: 'Pgprints', code: 'LKYPG' } })
  await prisma.supplier.create({ data: { id: MERCHIZE, name: 'merchize', code: 'LKYMERCHIZE' } })
})

beforeEach(async () => {
  vi.clearAllMocks()
  await prisma.order.deleteMany({ where: { storeId } })
  served = new Map()
  mangoRows = []
  jomallRows = []
  mocks.fetchSheetCsv.mockImplementation(async (url: string) => HEAD + (url.includes('lkyMango') ? mangoRows : jomallRows).map(r => `${r}\n`).join(''))
  mocks.fetchFulfillmentOrders.mockImplementation(async (_shop: string, _token: string, names: string[]) => new Map(names.filter(n => served.has(n)).map(n => [n, {
    displayFulfillmentStatus: 'UNFULFILLED', createdAt: PLACED.toISOString(), fulfillmentOrders: served.get(n),
  }])))
  mocks.createFulfillment.mockResolvedValue({ ok: true, fulfillmentId: 'gid://shopify/Fulfillment/lky' })
})

afterAll(async () => { await cleanup() })

describe('Auto Fulfilled fulfils the line a sheet row names, never the whole order', () => {
  it('does not pre-settle a 2-day Merchize order as too recent under the 5-day global gate', async () => {
    await makeOrder('LKY908', [{ supplierId: MANGO, shipment: true }, { supplierId: MERCHIZE, shipment: true }])
    await prisma.order.update({ where: { id: orderId('LKY908') }, data: { placedAt: new Date(NOW.getTime() - 2 * 86400000) } })
    mangoRows = ['11/4/2026,#LKY908,LKY908_1,SKU-1,MANGO-TRACK']
    jomallRows = ['11/4/2026,#LKY908_2,LKY908,SKU-2,MERCHIZE-TRACK']
    const result = await runAutoFulfill({ shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 5, now: NOW, apply: true,
      sheets: [SHEETS[0], { ...SHEETS[1], name: 'Merchize', minAgeDays: 2 }] })
    expect(rowOf(result, 'LKY908')).toMatchObject({ status: 'will_fulfill', fulfilledLines: 1 })
    expect(calls()).toEqual([['FO-LKY908', ['FOL-LKY908-2'], 'MERCHIZE-TRACK']])
    expect((await shipmentsOf('LKY908'))[0].shopifyFulfillmentId).toBeNull()
    expect(await orderState('LKY908')).toEqual({ fulfillmentStatus: 'UNFULFILLED', pipelineStatus: 'EXPORTED' })
  })

  it('applies the 2-day supplier override to cached API tracking as well as sheet tracking', async () => {
    await makeOrder('LKY909', [{ supplierId: MERCHIZE, shipment: true }])
    await prisma.order.update({ where: { id: orderId('LKY909') }, data: { placedAt: new Date(NOW.getTime() - 86400000) } })
    await prisma.shipment.updateMany({ where: { orderId: orderId('LKY909') }, data: { trackingNumber: 'MERCHIZE-API-TRACK' } })
    await prisma.supplierOrderPush.create({ data: { orderId: orderId('LKY909'), supplierId: MERCHIZE, externalOrderId: 'lky909', status: 'CREATED', requestJson: '{}', exportMarked: true } })
    const sheets = [{ ...SHEETS[1], name: 'Merchize', minAgeDays: 2 }]
    const early = await runAutoFulfill({ shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 5, now: NOW, apply: true, sheets })
    expect(rowOf(early, 'LKY909').status).toBe('too_recent')
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
    await prisma.order.update({ where: { id: orderId('LKY909') }, data: { placedAt: new Date(NOW.getTime() - 2 * 86400000) } })
    const due = await runAutoFulfill({ shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 5, now: NOW, apply: true, sheets })
    expect(rowOf(due, 'LKY909').status).toBe('will_fulfill')
    expect(calls()).toEqual([['FO-LKY909', ['FOL-LKY909-1'], 'MERCHIZE-API-TRACK']])
  })

  it('an all-source batch includes only the specified API-tracked product line and leaves its ready sibling untouched', async () => {
    await makeOrder('LKY907', [{ supplierId: PG, shipment: true }, { supplierId: PG, shipment: true }])
    for (const n of [1, 2]) await prisma.shipment.updateMany({ where: { orderId: orderId('LKY907'), lineKey: `LKY907_${n}` }, data: { trackingNumber: `PG-READY-907-${n}` } })
    await prisma.supplierOrderPush.create({ data: { orderId: orderId('LKY907'), supplierId: PG, externalOrderId: 'lky907', status: 'CREATED', requestJson: '{}', exportMarked: true } })
    const result = await runAutoFulfill({ shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 5, apply: true, now: NOW,
      sheets: [], lineKeys: ['LKY907_2'], includePushed: true })
    expect(rowOf(result, 'LKY907')).toMatchObject({ status: 'will_fulfill', fulfilledLines: 1 })
    expect(calls()).toEqual([['FO-LKY907', ['FOL-LKY907-2'], 'PG-READY-907-2']])
    expect((await shipmentsOf('LKY907'))[0]).toMatchObject({ lineKey: 'LKY907_1', shopifyFulfillmentId: null })
    expect(await orderState('LKY907')).toEqual({ fulfillmentStatus: 'UNFULFILLED', pipelineStatus: 'EXPORTED' })
  })

  it('a line-scoped batch leaves another lastmile-ready line and an unrelated API push untouched', async () => {
    await makeOrder('LKY905', [{ supplierId: JOMALL, shipment: true }, { supplierId: JOMALL, shipment: true }, { supplierId: JOMALL, shipment: true }])
    await makeOrder('LKY906', [{ supplierId: PG, shipment: true }])
    await prisma.shipment.updateMany({ where: { orderId: orderId('LKY906') }, data: { trackingNumber: 'PG-READY-906' } })
    await prisma.supplierOrderPush.create({ data: { orderId: orderId('LKY906'), supplierId: PG, externalOrderId: 'lky906', status: 'CREATED', requestJson: '{}', exportMarked: true } })
    mocks.listTabs.mockResolvedValue(['ORDER 11-2026'])
    mocks.readRange.mockResolvedValue([
      ['Order Number', 'Lastmile tracking number'], ['LKY905_2', 'LZ123456789US'], ['LKY905_3', 'LZ987654321US'],
    ])
    const result = await runAutoFulfill({
      shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 7, apply: true, now: NOW, lineKeys: ['LKY905_2'],
      sheets: [{ id: 'j-orders', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/jomallOrders/edit', enabled: true, source: 'jomall-orders' }],
    })
    expect(result.ordersChecked).toBe(1)
    expect(calls()).toEqual([['FO-LKY905', ['FOL-LKY905-2'], 'LZ123456789US']])
    expect((await shipmentsOf('LKY905'))[2]).toMatchObject({ lineKey: 'LKY905_3', trackingNumber: null, shopifyFulfillmentId: null })
    expect((await shipmentsOf('LKY906'))[0]).toMatchObject({ trackingNumber: 'PG-READY-906', shopifyFulfillmentId: null })
    expect(await orderState('LKY905')).toEqual({ fulfillmentStatus: 'UNFULFILLED', pipelineStatus: 'EXPORTED' })
  })

  it('the strict source refuses a stale Shipment key even when both lines belong to Jomall', async () => {
    await makeOrder('LKY904', [{ supplierId: JOMALL, shipment: true }, { supplierId: JOMALL, shipment: true }])
    await prisma.shipment.updateMany({ where: { orderId: orderId('LKY904'), lineKey: 'LKY904_2' }, data: { shopifyLineId: lineId('LKY904', 1) } })
    mocks.listTabs.mockResolvedValue(['ORDER 11-2026'])
    mocks.readRange.mockResolvedValue([['Order Number', 'Lastmile tracking number'], ['LKY904_2', 'LZ123456789US']])
    const result = await runAutoFulfill({
      shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 7, apply: true, now: NOW,
      sheets: [{ id: 'j-orders', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/jomallOrders/edit', enabled: true, source: 'jomall-orders' }],
    })
    expect(rowOf(result, 'LKY904')).toMatchObject({ status: 'needs_manual', fulfilledLines: 0 })
    expect(rowOf(result, 'LKY904').message).toContain('không khớp')
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
  })

  it('the strict Jomall source holds a bare order number even on a single-product order', async () => {
    await makeOrder('LKY903', [{ supplierId: JOMALL, shipment: true }])
    mocks.listTabs.mockResolvedValue(['ORDER 11-2026'])
    mocks.readRange.mockResolvedValue([['Order Number', 'Lastmile tracking number'], ['LKY903', 'LZ123456789US']])
    const result = await runAutoFulfill({
      shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 7, apply: true, now: NOW,
      sheets: [{ id: 'j-orders', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/jomallOrders/edit', enabled: true, source: 'jomall-orders' }],
    })
    expect(rowOf(result, 'LKY903')).toMatchObject({ status: 'needs_manual', fulfilledLines: 0 })
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
    expect((await shipmentsOf('LKY903'))[0].trackingNumber).toBeNull()
  })

  it('the Jomall order source previews without writes and applies only the exact listed line', async () => {
    await makeOrder('LKY901', [{ supplierId: MANGO, shipment: true }, { supplierId: JOMALL, shipment: true }, { supplierId: JOMALL, shipment: true }])
    mocks.listTabs.mockResolvedValue(['ORDER 11-2026', 'ORDER 12-2026', 'Tracking Check'])
    mocks.readRange.mockImplementation(async (_id: string, tab: string) => [
      ['Order Number', 'Order Vendor', 'Tracking', 'Lastmile tracking number'],
      ...(tab === 'ORDER 11-2026' ? [['LKY901_2', 'LKY901', 'JMWL123456', 'LZ123456789US']] : []),
    ])
    const runOrders = (apply: boolean) => runAutoFulfill({
      shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 7, apply, now: NOW,
      sheets: [{ id: 'j-orders', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/jomallOrders/edit', enabled: true, source: 'jomall-orders' }],
    })
    const before = await shipmentsOf('LKY901')
    expect(rowOf(await runOrders(false), 'LKY901')).toMatchObject({ status: 'will_fulfill', fulfilledLines: 1, fulfillments: [{ lineKeys: ['LKY901_2'], tracking: 'LZ123456789US', lineCount: 1 }] })
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
    expect(await shipmentsOf('LKY901')).toEqual(before)
    expect(mocks.fetchSheetCsv).not.toHaveBeenCalled()
    expect(rowOf(await runOrders(true), 'LKY901')).toMatchObject({ status: 'will_fulfill', fulfilledLines: 1 })
    expect(calls()).toEqual([['FO-LKY901', ['FOL-LKY901-2'], 'LZ123456789US']])
    expect(await shipmentsOf('LKY901')).toEqual([
      expect.objectContaining({ lineKey: 'LKY901_1', trackingNumber: null, shopifyFulfillmentId: null }),
      expect.objectContaining({ lineKey: 'LKY901_2', trackingNumber: 'LZ123456789US', shopifyFulfillmentId: 'gid://shopify/Fulfillment/lky' }),
      expect.objectContaining({ lineKey: 'LKY901_3', trackingNumber: null, shopifyFulfillmentId: null }),
    ])
    expect(await orderState('LKY901')).toEqual({ fulfillmentStatus: 'UNFULFILLED', pipelineStatus: 'EXPORTED' })
  })

  it('a failed monthly tab yields an error and never applies an earlier tab or falls back to the old sheet', async () => {
    await makeOrder('LKY902', [{ supplierId: JOMALL, shipment: true }])
    mocks.listTabs.mockResolvedValue(['ORDER 11-2026', 'ORDER 12-2026'])
    mocks.readRange.mockResolvedValueOnce([
      ['Order Number', 'Lastmile tracking number'], ['LKY902_1', 'LZ123456789US'],
    ]).mockRejectedValueOnce(new Error('timeout'))
    const result = await runAutoFulfill({
      shop: SHOP, accessToken: 'token-lky', storeId, minAgeDays: 7, apply: true, now: NOW,
      sheets: [{ id: 'j-orders', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/jomallOrders/edit', enabled: true, source: 'jomall-orders' }],
    })
    expect(result.errored).toBe(1)
    expect(result.rows[0].message).toContain('ORDER 12-2026')
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
    expect(mocks.fetchSheetCsv).not.toHaveBeenCalled()
    expect((await shipmentsOf('LKY902'))[0].trackingNumber).toBeNull()
  })

  it('a Mangoshao row (bare order number, line key in Order Vendor) fulfils only that line of a three-line order', async () => {
    await makeOrder('LKY1', [{}, {}, {}])
    mangoRows = ['11/4/2026,#LKY1,LKY1_2,SKU-2,MT1']
    const s = await run()
    expect(rowOf(s, 'LKY1')).toMatchObject({ status: 'will_fulfill', fulfilledLines: 1, trackings: ['MT1'] })
    expect(calls()).toEqual([['FO-LKY1', ['FOL-LKY1-2'], 'MT1']])
    expect(await orderState('LKY1')).toEqual({ fulfillmentStatus: 'UNFULFILLED', pipelineStatus: 'EXPORTED' })
  })

  it('a bare order number on an order with one product line and an add-on fulfils that line and closes the add-on as before', async () => {
    await makeOrder('LKY2', [{ addOn: true }, {}])
    mangoRows = ['11/4/2026,#LKY2,,SKU-2,MT2']
    const s = await run()
    expect(rowOf(s, 'LKY2')).toMatchObject({ status: 'will_fulfill', fulfilledLines: 2 })
    expect(calls()).toEqual([['FO-LKY2', ['FOL-LKY2-2'], 'MT2'], ['FO-LKY2-addon', ['FOL-LKY2-1'], null]])
    expect(mocks.createFulfillment.mock.calls.map(c => c[2].notifyCustomer)).toEqual([true, false])
    expect(await orderState('LKY2')).toEqual({ fulfillmentStatus: 'FULFILLED', pipelineStatus: 'FULFILLED' })
  })

  it('a bare order number on a two-line order fulfils nothing, though both lines went to that supplier with their files', async () => {
    await makeOrder('LKY3', [{}, {}])
    mangoRows = ['11/4/2026,#LKY3,,SKU-1,MT3']
    const s = await run()
    const row = rowOf(s, 'LKY3')
    expect(row).toMatchObject({ status: 'needs_manual', fulfilledLines: 0, trackings: [] })
    expect(row.message).toContain('mã dòng')
    expect(row.message).toContain('LKY3_1, LKY3_2')
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
    expect(await orderState('LKY3')).toEqual({ fulfillmentStatus: 'UNFULFILLED', pipelineStatus: 'EXPORTED' })
  })

  it("a row in Jomall's sheet for a line sent to Mangoshao is held naming both; once the line went to Jomall it is fulfilled as before", async () => {
    await makeOrder('LKY4', [{ shipment: true }, { shipment: true }])
    jomallRows = ['11/4/2026,#LKY4_2,LKY4,SKU-2,JT4']
    const held = rowOf(await run(), 'LKY4')
    expect(held).toMatchObject({ status: 'needs_manual', fulfilledLines: 0 })
    expect(held.message).toContain('LKY4_2')
    expect(held.message).toContain('Mangoshao')
    expect(held.message).toContain('Jomall')
    expect(mocks.createFulfillment).not.toHaveBeenCalled()

    await prisma.orderLine.updateMany({ where: { shopifyLineId: lineId('LKY4', 2) }, data: { resolvedSupplierId: JOMALL, exportedToSupplierId: JOMALL } })
    expect(rowOf(await run(), 'LKY4')).toMatchObject({ status: 'will_fulfill', fulfilledLines: 1 })
    expect(calls()).toEqual([['FO-LKY4', ['FOL-LKY4-2'], 'JT4']])
    expect(await shipmentsOf('LKY4')).toEqual([
      { lineKey: 'LKY4_1', trackingNumber: null, status: 'PENDING', shopifyFulfillmentId: null },
      { lineKey: 'LKY4_2', trackingNumber: 'JT4', status: 'FULFILLED', shopifyFulfillmentId: 'gid://shopify/Fulfillment/lky' },
    ])
  })

  it('an API push tracking row whose key is the bare order number never fulfils the whole order', async () => {
    for (const [name, lines] of [['LKY5', 1], ['LKY6', 2]] as const) {
      await makeOrder(name, Array.from({ length: lines }, () => ({ supplierId: PG })))
      await prisma.shipment.create({ data: { orderId: orderId(name), projectId: PROJECT, lineKey: name, shopifyLineId: lineId(name, 1), supplierId: PG, trackingNumber: `PG-${name}` } })
      await prisma.supplierOrderPush.create({ data: { orderId: orderId(name), supplierId: PG, externalOrderId: `lky-${name}`, status: 'CREATED', requestJson: '{}', exportMarked: true } })
    }
    const s = await run()
    expect(rowOf(s, 'LKY5')).toMatchObject({ status: 'needs_manual', fulfilledLines: 0 })
    expect(rowOf(s, 'LKY6')).toMatchObject({ status: 'needs_manual', fulfilledLines: 0 })
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
  })

  it('Preview (apply false) gives the same verdicts as the run and writes nothing', async () => {
    await makeOrder('LKY7', [{}, {}, {}])
    await makeOrder('LKY8', [{}, {}])
    await makeOrder('LKY9', [{ shipment: true }])
    await makeOrder('LKY10', [{}])
    mangoRows = ['11/4/2026,#LKY7,LKY7_3,SKU-3,MT7', '11/4/2026,#LKY8,,SKU-1,MT8', '11/4/2026,#LKY10,,SKU-1,MT10']
    jomallRows = ['11/4/2026,#LKY9_1,LKY9,SKU-1,JT9']
    const names = ['LKY7', 'LKY8', 'LKY9', 'LKY10']
    const state = async () => Promise.all(names.map(async n => [await shipmentsOf(n), await orderState(n)]))
    const before = await state()

    const preview = await run(false)
    expect(mocks.createFulfillment).not.toHaveBeenCalled()
    expect(await state()).toEqual(before)
    const verdicts = (s: AutoFulfillSummary) => names.map(n => [n, rowOf(s, n).status, rowOf(s, n).message ?? null])
    expect(verdicts(preview)).toEqual([
      ['LKY7', 'will_fulfill', null],
      ['LKY8', 'needs_manual', expect.stringContaining('mã dòng')],
      ['LKY9', 'needs_manual', expect.stringContaining('Mangoshao')],
      ['LKY10', 'will_fulfill', null],
    ])

    const applied = await run(true)
    expect(verdicts(applied)).toEqual(verdicts(preview))
    expect(calls()).toEqual([['FO-LKY7', ['FOL-LKY7-3'], 'MT7'], ['FO-LKY10', ['FOL-LKY10-1'], 'MT10']])
  })
})
