import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db'
import { postToadditRos } from '@/lib/toaddit-transport'
import { buildToadditPush, cancelToadditPush, previewToadditFileUpdate, pushToadditOrder, refreshToadditPush, syncToadditCatalog, syncToadditTracking, updateToadditFiles } from '@/lib/repos/toaddit-push'
import { getToadditSettings, saveToadditSettings } from '@/lib/toaddit-settings'
import { callToaddit, listToadditProducts, toadditAccount } from '@/lib/toaddit'
import { toadditVariantId } from '@/lib/toaddit-shared'
import { handoffStateFor } from '@/lib/supplier-handoff'
import { AUTH_COOKIE, signToken } from '@/lib/auth'
import { GET as settingsGet, PUT as settingsPut } from '@/app/api/fulfillment/toaddit/settings/route'
import { POST as pushRoute } from '@/app/api/fulfillment/toaddit/orders/[orderId]/push/route'
import { POST as updateFilesRoute } from '@/app/api/fulfillment/toaddit/orders/[orderId]/update-files/route'
vi.mock('@/lib/toaddit-transport', () => ({ postToadditRos: vi.fn() }))
const PROJECT = 'project-toaddit-fixture', SUP = 'supplier-toaddit-fixture', KEY = 'ros-fixture-key'
const VARIANT = toadditVariantId('FZH56', 'ONESIZE'), OTHER = toadditVariantId('FZH9-L', 'ONESIZE')
let storeId = '', adminToken = '', superToken = '', seq = 0, creates = 0
let remote: any[] = [], catalog: any[] = [], calls: Array<{ path: string; body: any; key: string }> = []
let mode: 'ok' | 'timeout' | 'denied' | 'business-error' | 'bad-id' | 'wrong-readback' = 'ok'
let cancelRefused = false, wrongCancelId = false, updateMode: 'ok' | 'refused' | 'timeout' = 'ok', refuseUpdateId: number | null = null
const response = (data: any, page?: any) => ({ status: 200, text: JSON.stringify({ code: 0, success: 1, data, ...(page ? { page } : {}) }) })
async function makeOrder(opts: { foreign?: boolean; approved?: boolean; qty?: number; mockup?: boolean } = {}) {
  const id = `toaddit-order-${++seq}`
  await prisma.order.create({ data: {
    id, storeId, projectId: PROJECT, shopifyOrderNumber: `#TDTEST${1000 + seq}`, financialStatus: 'PAID', currency: 'USD',
    grossAmount: 30, expectedPayout: 28, totalFees: 2, refundedAmount: 0, placedAt: new Date(), pipelineStatus: 'READY_TO_PRODUCTION', designReady: opts.approved !== false,
    customerName: 'Jo Doe', shippingName: 'Jo Doe', shippingPhone: '+13035550100', shippingAddress1: '12 Main St', shippingAddress2: 'Apt 4', shippingCity: 'Denver', shippingState: 'Colorado', shippingZip: '80202', shippingCountry: 'US',
    lines: { create: [{ shopifyLineId: `${id}-line`, sku: 'SELLER-DESIGN-1', productTitle: 'Toaddit Bag', qty: opts.qty ?? 1, unitPrice: 30, linePosition: 1, resolvedSupplierId: SUP, resolvedSupplierSku: 'TD-BASE',
      imageUrl: 'https://cdn.shopify.com/listing-sample-name.png', designDriveLink: '/api/design-studio/file/placeholder' },
      ...(opts.foreign ? [{ shopifyLineId: `${id}-other`, productTitle: 'Other supplier', qty: 1, unitPrice: 10, linePosition: 2, resolvedSupplierId: 'supplier-td-other', resolvedSupplierSku: 'OTHER', imageUrl: null, designDriveLink: null }] : [])] },
    designTasks: { create: { shopifyLineId: `${id}-line`, taskKey: `TDTEST${1000 + seq}_1`, status: opts.approved === false ? 'REVIEW' : 'DONE' } },
  } })
  await prisma.designArtwork.create({ data: { orderId: id, shopifyLineId: `${id}-line`, printArea: 'Print', version: 1, fileName: 'print.png', storagePath: `fixture/${id}.png`, mimeType: 'image/png', size: 100, widthPx: 1000, heightPx: 1000 } })
  if (opts.mockup !== false) await prisma.designArtwork.create({ data: { orderId: id, shopifyLineId: `${id}-line`, kind: 'MOCKUP', printArea: 'Preview', version: 1, fileName: 'correct-custom.png', storagePath: `fixture/${id}-mockup.png`, mimeType: 'image/png', size: 100, widthPx: 800, heightPx: 800 } })
  return id
}
const preview = async (id: string, selection = {}) => (await buildToadditPush(id, selection))!.preview
const send = async (id: string, variantIds = {}) => pushToadditOrder(id, { payloadHash: (await preview(id, variantIds)).payloadHash!, userId: null, variantIds })
const pushRow = (orderId: string) => prisma.supplierOrderPush.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: 'desc' } })
function request(path: string, token: string, body?: unknown, method = 'PUT') {
  const r = new NextRequest(`http://fixture/api/fulfillment/toaddit/${path}`, body === undefined ? undefined : { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
  r.cookies.set(AUTH_COOKIE, token); return r
}
const set = (key: string, value: string) => prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
beforeAll(async () => {
  process.env.AUTH_SECRET = 'toaddit-test-secret-long-enough-for-fixtures'
  await prisma.project.create({ data: { id: PROJECT, name: 'Toaddit fixture', startDate: new Date() } })
  storeId = (await prisma.shopifyStore.create({ data: { shop: 'toaddit-fixture.myshopify.com', projectId: PROJECT } })).id
  await prisma.supplier.createMany({ data: [{ id: SUP, name: 'Toaddit', code: 'toaddit', apiType: 'toaddit' }, { id: 'supplier-td-other', name: 'TD Other', code: 'toaddit-fixture-other' }] })
  await prisma.printTemplate.create({ data: { id: 'ros-print-template', supplierId: SUP, name: 'Official sheet', widthPx: 1000, heightPx: 1000, dpi: 100, areas: '[{"name":"Print","x":0,"y":0,"w":1000,"h":1000}]' } })
  await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: 'TD-BASE', apiSku: VARIANT, baseCost: 11, requiresDesign: true, printTemplateId: 'ros-print-template' } })
  for (const role of ['ADMIN', 'SUPERADMIN'] as const) {
    const user = await prisma.appUser.create({ data: { email: `${role}@toaddit.fixture`, name: role, role, passwordHash: 'x', permissions: '[]' } })
    const token = await signToken({ userId: user.id, email: user.email, name: role, role, permissions: [], tv: 0 })
    if (role === 'ADMIN') adminToken = token; else superToken = token
  }
})
beforeEach(async () => {
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
  await saveToadditSettings({ apiKey: KEY, shippingMethod: '1' })
  await prisma.supplierProduct.update({ where: { supplierId_sku: { supplierId: SUP, sku: 'TD-BASE' } }, data: { apiSku: VARIANT, apiShipClass: null } })
  creates = 0; calls = []; remote = []; mode = 'ok'; cancelRefused = false; wrongCancelId = false; updateMode = 'ok'; refuseUpdateId = null
  catalog = [{ productName: 'Hobo', status: 1, productCodeList: [{ productCode: 'FZH56', colorName: 'White' }], sizeList: [{ sizeName: 'ONESIZE', price: 11 }] },
    { productName: 'Large tote', status: 1, productCodeList: [{ productCode: 'FZH9-L', colorName: 'White' }], sizeList: [{ sizeName: 'ONESIZE', price: 11.5 }] }]
  vi.mocked(postToadditRos).mockImplementation(async (key, path, raw) => {
    const body = JSON.parse(raw); calls.push({ path, body, key })
    if (path === '/api/v1/prototype/prototypeList') return response(catalog, { total: catalog.length, pageIndex: 1, pageSize: 200 })
    if (path === '/api/v1/order/orderList') {
      const hits = remote.filter(o => o.orderCode === body.orderCode)
      return response(!hits.length ? null : mode === 'wrong-readback' ? hits.map(o => ({ ...o, id: '99999' })) : hits, { total: hits.length, pageIndex: 1, pageSize: 200 })
    }
    if (path === '/api/v1/order/createOrder') {
      creates++
      if (mode === 'denied') return { status: 200, text: JSON.stringify({ code: 1001000, success: 0, message: 'Invalid API key' }) }
      const id = String(600 + creates)
      remote.push({ id, orderCode: body.orderCode, status: 14, itemList: body.items.map((i: any, n: number) => ({ id: 100 + n, sku: i.sku, productCode: i.productCode, size: i.size, quantity: i.quantity })), expressWaybillCode: null, logisticTrackingUrl: null })
      if (mode === 'timeout') throw new Error('lost response')
      if (mode === 'business-error') return { status: 200, text: JSON.stringify({ code: 98765, success: 0, message: 'Unspecified business error' }) }
      return response(mode === 'bad-id' ? { orderId: id } : id)
    }
    if (path === '/api/v1/order/cancel') {
      if (cancelRefused) return { status: 200, text: JSON.stringify({ code: 1002000, success: 0, message: 'Cannot cancel' }) }
      expect(typeof body.id).toBe('number')
      const order = remote.find(o => o.id === String(body.id)); order.status = 80
      return response(wrongCancelId ? '99999' : order.id)
    }
    if (path === '/api/v1/order/updateOrderItem') {
      if (updateMode === 'timeout') throw new Error('lost response')
      if (updateMode === 'refused' || body.id === refuseUpdateId) return { status: 200, text: JSON.stringify({ code: 1003000, success: 0, message: 'Order in production' }) }
      expect(typeof body.id).toBe('number')
      // Live ROS 11/30/2026: an item without sku/productCode/size/quantity is refused as "System error", despite the doc marking them optional.
      if (body.itemList.some((i: any) => !i.sku || !i.productCode || !i.size || typeof i.quantity !== 'number')) return { status: 200, text: JSON.stringify({ code: 500, success: 0, message: 'System error' }) }
      return response(body.id)
    }
    throw new Error(`Unexpected ROS path: ${path}`)
  })
})
afterEach(() => vi.mocked(postToadditRos).mockReset())
afterAll(async () => {
  await prisma.order.deleteMany({ where: { projectId: PROJECT } })
  await prisma.supplierProduct.deleteMany({ where: { supplierId: SUP } })
  await prisma.printTemplate.deleteMany({ where: { supplierId: SUP } })
  await prisma.supplierCostHistory.deleteMany({ where: { supplierId: SUP } })
  await prisma.supplier.deleteMany({ where: { id: { in: [SUP, 'supplier-td-other'] } } })
  await prisma.appUser.deleteMany({ where: { email: { endsWith: '@toaddit.fixture' } } })
  await prisma.shopifyStore.delete({ where: { id: storeId } }); await prisma.project.delete({ where: { id: PROJECT } })
  await prisma.appSetting.deleteMany({ where: { key: { startsWith: 'toaddit.' } } })
  delete process.env.NEXT_PUBLIC_APP_URL
})
describe('Toaddit ROS API integration', () => {
  it('retries a temporarily unavailable ROS catalog and keeps the confirmed mapping', async () => {
    const id = await makeOrder()
    const unavailable = { status: 200, text: JSON.stringify({ code: 503, success: 0, message: 'Service starting, please try again later, thank you!: Load balancer does not have available server for client: prototype-service' }) }
    vi.mocked(postToadditRos).mockResolvedValueOnce(unavailable).mockResolvedValueOnce(unavailable)
    const p = (await buildToadditPush(id, {}, true))!.preview
    expect(p.canPush).toBe(true)
    expect(p.toaddit.products[0]).toMatchObject({ productCode: 'FZH56', size: 'ONESIZE' })
    expect(creates).toBe(0)
  })
  it('sends a saved ROS mapping without reading the catalog and accepts the explicit empty order list', async () => {
    const id = await makeOrder()
    const p = await preview(id)
    expect(p.canPush).toBe(true)
    expect(postToadditRos).not.toHaveBeenCalled()
    await pushToadditOrder(id, { payloadHash: p.payloadHash!, userId: null })
    expect(calls.map(c => c.path)).toEqual(['/api/v1/order/orderList', '/api/v1/order/createOrder', '/api/v1/order/orderList'])
    expect(calls[1].body.items[0]).toMatchObject({ productCode: 'FZH56', size: 'ONESIZE' })
    await expect(send(id)).rejects.toMatchObject({ code: 'DUPLICATE' })
  })
  it('rejects a null order list without an explicit empty first page', async () => {
    const id = await makeOrder()
    for (const page of [{ total: 1, pageIndex: 1 }, { pageIndex: 1 }, { total: 0, pageIndex: 2 }]) {
      vi.mocked(postToadditRos).mockResolvedValueOnce(response(null, page))
      await expect(send(id)).rejects.toMatchObject({ code: 'CREATE_FAILED' })
    }
    expect(creates).toBe(0)
  })
  it('blocks a different per-order choice when it cannot be verified in the catalog', async () => {
    const id = await makeOrder()
    vi.mocked(postToadditRos).mockResolvedValue({ status: 503, text: JSON.stringify({ code: 503, success: 0, message: 'prototype-service unavailable' }) })
    const selection = { [`${id}-line`]: OTHER }
    const p = await preview(id, selection)
    expect(p.canPush).toBe(false)
    expect(p.issues.filter(i => i.level === 'error')).toMatchObject([{ code: 'CATALOG', message: expect.stringContaining('Mapping đã lưu được giữ nguyên') }])
    expect(p.issues.some(i => i.code === 'PRODUCT_UNAVAILABLE')).toBe(false)
    expect(p.toaddit.options).toEqual([])
    expect((await prisma.supplierProduct.findUniqueOrThrow({ where: { supplierId_sku: { supplierId: SUP, sku: 'TD-BASE' } } })).apiSku).toBe(VARIANT)
    await expect(pushToadditOrder(id, { payloadHash: p.payloadHash!, userId: null, variantIds: selection })).rejects.toMatchObject({ code: 'NOT_ELIGIBLE' })
    expect(creates).toBe(0)
    expect(await prisma.supplierOrderPush.count({ where: { orderId: id } })).toBe(0)
  }, 15000)
  it('does not retry an invalid catalog credential or describe a missing valid code as legacy', async () => {
    const id = await makeOrder()
    vi.mocked(postToadditRos).mockResolvedValueOnce({ status: 401, text: JSON.stringify({ code: 1001000, success: 0, message: 'Invalid API key' }) })
    const selection = { [`${id}-line`]: OTHER }
    expect((await preview(id, selection)).issues.map(i => i.code)).toEqual(['CATALOG'])
    expect(postToadditRos).toHaveBeenCalledTimes(1)
    catalog = []
    const p = await preview(id, selection)
    expect(p.issues.find(i => i.code === 'PRODUCT_UNAVAILABLE')?.message).toContain('không có trong catalog ROS đang bán')
    expect(p.issues.find(i => i.code === 'PRODUCT_UNAVAILABLE')?.message).not.toContain('API cũ')
  })
  it('keeps ROS key server-only and does not use legacy credentials', async () => {
    await set('toaddit.appKey', 'old-app-key'); await set('toaddit.appSecret', 'old-app-secret')
    await listToadditProducts(await toadditAccount())
    expect(calls.every(c => c.key === KEY)).toBe(true)
    const view = await (await settingsGet(request('settings', superToken))).json()
    expect(view).toEqual({ protocol: 'ros-v1', hasApiKey: true, hasCredentials: true, shippingMethod: '1' })
    expect(JSON.stringify(view)).not.toContain(KEY)
    await saveToadditSettings({ apiKey: null })
    await expect(toadditAccount()).rejects.toThrow('API key')
    expect(await prisma.appSetting.findUnique({ where: { key: 'toaddit.appSecret' } })).toBeTruthy()
  })
  it('builds actual ROS fields and sends approved file + mockup URLs', async () => {
    const id = await makeOrder({ foreign: true })
    const p = await preview(id, { [`${id}-line`]: OTHER })
    expect(p.canPush).toBe(true)
    expect(p.payload).toMatchObject({ items: [{ sku: 'SELLER-DESIGN-1', productCode: 'FZH9-L', size: 'ONESIZE', quantity: 1, designLink: expect.stringContaining('https://app.example.com/'), urlMockup: expect.stringContaining('https://app.example.com/') }], deliveryShippingType: 1, logistics: { address1: '12 Main St', address2: 'Apt 4', province: 'CO' } })
    for (const old of ['specificProductId', 'externalOrderCode', 'isPayment', 'addr1']) expect(JSON.stringify(p.payload)).not.toContain(old)
    await send(id, { [`${id}-line`]: OTHER })
    expect((await prisma.supplierProduct.findUniqueOrThrow({ where: { supplierId_sku: { supplierId: SUP, sku: 'TD-BASE' } } })).apiSku).toBe(VARIANT)
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } })
    expect(order.lines.find(l => l.resolvedSupplierId === SUP)?.exportedAt).toBeTruthy()
    expect(order.lines.find(l => l.resolvedSupplierId !== SUP)?.exportedAt).toBeNull()
    expect(order.pipelineStatus).toBe('READY_TO_PRODUCTION')
    expect((await handoffStateFor(id))?.apiKind).toBe('toaddit')
    await expect(send(id)).rejects.toMatchObject({ code: 'DUPLICATE' })
    expect(creates).toBe(1)
  })
  it('refuses stale catalog/file choices', async () => {
    const id = await makeOrder(), p = await preview(id)
    await prisma.supplierProduct.update({ where: { supplierId_sku: { supplierId: SUP, sku: 'TD-BASE' } }, data: { apiSku: OTHER } })
    await expect(pushToadditOrder(id, { payloadHash: p.payloadHash!, userId: null })).rejects.toMatchObject({ code: 'PAYLOAD_CHANGED' })
    expect(creates).toBe(0)
  })
  it('blocks unapproved art, listing-only mockups, old mappings, retired products, missing phone and multi-sheet links', async () => {
    expect((await preview(await makeOrder({ approved: false }))).canPush).toBe(false)
    expect((await preview(await makeOrder({ mockup: false }))).issues.map(i => i.code)).toContain('NO_MOCKUP')
    const id = await makeOrder()
    await prisma.supplierProduct.update({ where: { supplierId_sku: { supplierId: SUP, sku: 'TD-BASE' } }, data: { apiSku: '2500' } })
    expect((await preview(id)).issues.map(i => i.code)).toContain('PRODUCT_UNAVAILABLE')
    await prisma.supplierProduct.update({ where: { supplierId_sku: { supplierId: SUP, sku: 'TD-BASE' } }, data: { apiSku: VARIANT } })
    catalog[0].status = 2
    expect((await buildToadditPush(id, {}, true))!.preview.canPush).toBe(false); catalog[0].status = 1
    await prisma.order.update({ where: { id }, data: { shippingPhone: null } })
    expect((await preview(id)).issues.map(i => i.code)).toContain('ADDRESS')
    await prisma.designArtwork.create({ data: { orderId: id, shopifyLineId: `${id}-line`, printArea: 'Extra', version: 1, fileName: 'extra.png', storagePath: 'fixture/extra.png', mimeType: 'image/png', size: 10 } })
    expect((await preview(id)).issues.map(i => i.code)).toContain('PRINT_SHEET')
  })
  it('only one concurrent confirm creates an order', async () => {
    const id = await makeOrder(), p = await preview(id)
    const results = await Promise.allSettled([1, 2].map(() => pushToadditOrder(id, { payloadHash: p.payloadHash!, userId: null })))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(creates).toBe(1)
  })
  it.each(['timeout', 'business-error', 'bad-id'] as const)('holds an uncertain create (%s) and reconciles documented orderList fields', async failure => {
    const id = await makeOrder(); mode = failure
    await expect(send(id)).rejects.toMatchObject({ code: 'UNKNOWN_RESULT' })
    expect((await pushRow(id)).status).toBe('SENDING')
    expect((await pushRow(id)).exportMarked).toBe(false)
    await expect(send(id)).rejects.toMatchObject({ code: 'DUPLICATE' })
    const saved = remote; remote = []
    await refreshToadditPush(id); expect((await pushRow(id)).status).toBe('SENDING')
    remote = saved; remote[0].itemList[0].size = 'WRONG'
    await expect(refreshToadditPush(id)).rejects.toMatchObject({ code: 'REMOTE_MISMATCH' })
    remote[0].itemList[0].size = 'ONESIZE'
    expect((await refreshToadditPush(id)).push.status).toBe('CREATED')
    expect(creates).toBe(1)
  })
  it('keeps returned create ID and refuses a different read-back ID', async () => {
    const id = await makeOrder(); mode = 'wrong-readback'
    await expect(send(id)).rejects.toMatchObject({ code: 'UNKNOWN_RESULT' })
    expect((await pushRow(id)).supplierInternalId).toBe('601')
    await expect(refreshToadditPush(id)).rejects.toMatchObject({ code: 'REMOTE_MISMATCH' })
    mode = 'ok'; expect((await refreshToadditPush(id)).push.status).toBe('CREATED')
  })
  it('only retries a definite authentication rejection; supports shipping3 without payment/price overrides', async () => {
    const id = await makeOrder(); mode = 'denied'
    await expect(send(id)).rejects.toMatchObject({ code: 'CREATE_FAILED' })
    expect((await pushRow(id)).status).toBe('FAILED')
    mode = 'ok'; await saveToadditSettings({ shippingMethod: '3' }); await send(id)
    const body = calls.filter(c => c.path.endsWith('/createOrder')).at(-1)!.body
    expect(body.deliveryShippingType).toBe(3)
    expect(body).not.toHaveProperty('isPayment')
    expect(body.items[0]).not.toHaveProperty('totalPrice')
    expect(body.items[0]).not.toHaveProperty('surcharge')
  })
  it('confirms cancellation by scalar ID AND remote status, restores only sent lines and changes resend code', async () => {
    const id = await makeOrder(); await send(id)
    cancelRefused = true; await expect(cancelToadditPush(id)).rejects.toThrow()
    expect((await pushRow(id)).status).toBe('CREATED'); cancelRefused = false
    wrongCancelId = true; await expect(cancelToadditPush(id)).rejects.toThrow()
    expect((await pushRow(id)).status).toBe('CREATED'); wrongCancelId = false
    expect((await cancelToadditPush(id)).push.status).toBe('CANCELLED')
    expect((await prisma.orderLine.findFirstOrThrow({ where: { orderId: id } })).exportedAt).toBeNull()
    expect((await preview(id)).payload).toMatchObject({ orderCode: expect.stringMatching(/-R2$/) })
  })
  it('refuses changed ROS keys and legacy push snapshots before network calls', async () => {
    const id = await makeOrder(); await send(id); calls = []
    await saveToadditSettings({ apiKey: 'different-account' })
    await expect(refreshToadditPush(id)).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
    expect(calls).toHaveLength(0)
    await saveToadditSettings({ apiKey: KEY })
    const push = await pushRow(id); await prisma.supplierOrderPush.update({ where: { id: push.id }, data: { requestJson: '{"request":{"items":[]}}' } })
    await expect(refreshToadditPush(id)).rejects.toMatchObject({ code: 'LEGACY_PUSH' })
    expect(calls).toHaveLength(0)
  })
  it('reads documented waybill, does not invent carrier, rejects multiple tracking numbers', async () => {
    const id = await makeOrder({ foreign: true }); await send(id)
    remote[0].status = 70; remote[0].expressWaybillCode = 'TRACK1,TRACK2'
    expect((await refreshToadditPush(id)).shipments).toBe(0)
    remote[0].expressWaybillCode = 'ROS123456789'
    expect((await refreshToadditPush(id)).shipments).toBe(1)
    expect(await prisma.shipment.findMany({ where: { orderId: id } })).toMatchObject([{ supplierId: SUP, shopifyLineId: `${id}-line`, trackingNumber: 'ROS123456789', carrier: null }])
    expect((await syncToadditTracking()).shipments).toBe(0)
  })
  it('imports published code/size while preserving existing print template and shipping', async () => {
    await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: 'FZH56-ONESIZE', baseCost: 10, shippingByRegion: '{"US":{"first":6,"additional":2}}', printTemplateId: 'ros-print-template' } })
    expect(await syncToadditCatalog()).toMatchObject({ imported: 2 })
    expect(await prisma.supplierProduct.findUniqueOrThrow({ where: { supplierId_sku: { supplierId: SUP, sku: 'FZH56-ONESIZE' } } })).toMatchObject({ apiSku: VARIANT, baseCost: 11, shippingByRegion: '{"US":{"first":6,"additional":2}}', printTemplateId: 'ros-print-template' })
    catalog[0].sizeList[0].price = null
    expect(await syncToadditCatalog()).toMatchObject({ imported: 1, skipped: 1 })
  })
  it('protects settings, preserves blank keys, accepts pasted Bearer and rejects stale settings/push requests', async () => {
    expect((await settingsPut(request('settings', adminToken, { apiKey: 'wrong' }))).status).toBe(403)
    expect((await settingsPut(request('settings', superToken, { apiKey: '' }))).status).toBe(200)
    expect(await getToadditSettings()).toMatchObject({ apiKey: KEY })
    expect((await settingsPut(request('settings', superToken, { apiKey: `Bearer ${KEY}`, shippingMethod: '3' }))).status).toBe(200)
    expect(await getToadditSettings()).toEqual({ apiKey: KEY, shippingMethod: '3' })
    for (const body of [{ appKey: 'old' }, { payOnCreate: true }, { environment: 'sandbox' }, { apiKey: 'x\ny' }, { shippingMethod: '4' }]) expect((await settingsPut(request('settings', superToken, body))).status).toBe(400)
    const id = await makeOrder()
    expect((await pushRoute(request(`orders/${id}/push`, adminToken, { confirm: false, payloadHash: 'a'.repeat(64) }, 'POST'), { params: { orderId: id } })).status).toBe(400)
  })
  it('does not accept HTTP200 with success0 or leak the Bearer value in upstream errors', async () => {
    vi.mocked(postToadditRos).mockResolvedValueOnce({ status: 200, text: JSON.stringify({ code: 123, success: 0, message: `Invalid Bearer ${KEY}` }) })
    await expect(callToaddit(await toadditAccount(), '/prototype/prototypeList', {})).rejects.toThrow('[redacted]')
  })
  it('reads all ROS catalog pages and refuses a mismatched page', async () => {
    const page1 = Array.from({ length: 200 }, (_, i) => ({ productName: `Product ${i}`, status: 1, productCodeList: [{ productCode: `C${i}` }], sizeList: [{ sizeName: 'M', price: 5 }] }))
    vi.mocked(postToadditRos).mockImplementation(async (_key, _path, raw) => {
      const body = JSON.parse(raw), index = body.page.pageIndex
      expect(body.page.pageSize).toBe(200)
      return response(index === 1 ? page1 : [{ ...page1[0], productCodeList: [{ productCode: 'LAST' }] }], { total: 201, pageIndex: index })
    })
    const variants = await listToadditProducts(await toadditAccount())
    expect(variants).toHaveLength(201); expect(variants.at(-1)?.productCode).toBe('LAST')
    vi.mocked(postToadditRos).mockResolvedValueOnce(response(page1, { total: 201, pageIndex: 2 }))
    await expect(listToadditProducts(await toadditAccount())).rejects.toThrow('sai trang')
  })
  it('treats server5xx as an uncertain mutation even if its body claims an auth error', async () => {
    vi.mocked(postToadditRos).mockResolvedValueOnce({ status: 503, text: JSON.stringify({ code: 1001000, success: 0 }) })
    await expect(callToaddit(await toadditAccount(), '/order/createOrder', {}, true)).rejects.toMatchObject({ unknownOutcome: true })
  })
  it('requires a fresh confirmation after the print version changes', async () => {
    const id = await makeOrder(), before = await preview(id)
    await prisma.designArtwork.create({ data: { orderId: id, shopifyLineId: `${id}-line`, printArea: 'Print', version: 2, fileName: 'updated.png', storagePath: 'fixture/updated.png', mimeType: 'image/png', size: 100, widthPx: 1000, heightPx: 1000 } })
    await expect(pushToadditOrder(id, { payloadHash: before.payloadHash!, userId: null })).rejects.toMatchObject({ code: 'PAYLOAD_CHANGED' })
    expect(creates).toBe(0)
  })
  it('re-points a sent order to the newly approved print through updateOrderItem', async () => {
    const id = await makeOrder()
    await send(id)
    const same = await previewToadditFileUpdate(id)
    expect(same).toMatchObject({ changes: [], blockers: [], skipped: [] })
    await prisma.designArtwork.create({ data: { orderId: id, shopifyLineId: `${id}-line`, printArea: 'Print', version: 2, fileName: 'fixed.png', storagePath: `fixture/${id}-v2.png`, mimeType: 'image/png', size: 100, widthPx: 1000, heightPx: 1000 } })
    const plan = await previewToadditFileUpdate(id)
    expect(plan.blockers).toEqual([])
    expect(plan.changes).toHaveLength(1)
    const change = plan.changes[0]
    expect(change.itemId).toBe('100')
    expect(change.after.designLink).not.toBe(change.before.designLink)
    expect(change.after.urlMockup).toBe(change.before.urlMockup)
    const result = await updateToadditFiles(id, { changeHash: plan.changeHash, userId: null })
    expect(result.updated).toEqual([change.refId])
    const update = calls.find(c => c.path === '/api/v1/order/updateOrderItem')!
    const held = remote.find(o => o.id === '601').itemList[0]
    expect(update.body).toEqual({ id: 601, itemList: [{ id: 100, sku: held.sku, productCode: held.productCode, size: held.size, quantity: held.quantity, designLink: change.after.designLink, urlMockup: change.after.urlMockup }] })
    const snapshot = JSON.parse((await pushRow(id)).requestJson)
    expect(snapshot.request.items[0].designLink).toBe(change.after.designLink)
    expect(snapshot.fileUpdates).toHaveLength(1)
    expect((await previewToadditFileUpdate(id)).changes).toEqual([])
    await expect(updateToadditFiles(id, { changeHash: plan.changeHash, userId: null })).rejects.toMatchObject({ code: 'NO_CHANGE' })
    expect(await refreshToadditPush(id)).toMatchObject({ found: true })
  })
  it('refuses file updates once ROS is in production, on a stale preview, an unapproved fix or an unclear reply', async () => {
    const id = await makeOrder()
    await send(id)
    const art = (v: number) => prisma.designArtwork.create({ data: { orderId: id, shopifyLineId: `${id}-line`, printArea: 'Print', version: v, fileName: `v${v}.png`, storagePath: `fixture/${id}-v${v}.png`, mimeType: 'image/png', size: 100, widthPx: 1000, heightPx: 1000 } })
    await art(2)
    const plan = await previewToadditFileUpdate(id)
    remote[0].status = 42
    await expect(previewToadditFileUpdate(id)).rejects.toMatchObject({ code: 'REMOTE_LOCKED' })
    remote[0].status = 18
    await art(3)
    await expect(updateToadditFiles(id, { changeHash: plan.changeHash, userId: null })).rejects.toMatchObject({ code: 'PAYLOAD_CHANGED' })
    await prisma.designTask.updateMany({ where: { orderId: id }, data: { status: 'REVIEW' } })
    const held = await previewToadditFileUpdate(id)
    expect(held.changes).toEqual([])
    expect(held.skipped[0]).toContain('chưa được duyệt')
    await prisma.designTask.updateMany({ where: { orderId: id }, data: { status: 'DONE' } })
    updateMode = 'timeout'
    const fresh = await previewToadditFileUpdate(id)
    await expect(updateToadditFiles(id, { changeHash: fresh.changeHash, userId: null })).rejects.toMatchObject({ code: 'UNKNOWN_RESULT' })
    const row = await pushRow(id)
    expect(row.error).toContain('chưa rõ kết quả')
    expect(JSON.parse(row.requestJson).fileUpdates).toBeUndefined()
    updateMode = 'refused'
    await expect(updateToadditFiles(id, { changeHash: fresh.changeHash, userId: null })).rejects.toMatchObject({ code: 'UPDATE_FAILED' })
    updateMode = 'ok'
    await updateToadditFiles(id, { changeHash: fresh.changeHash, userId: null })
    expect(JSON.parse((await pushRow(id)).requestJson).fileUpdates).toHaveLength(1)
  })
  it('re-points a line held by an older send of a split order and skips a locked send beside an editable one', async () => {
    const id = await makeOrder()
    const line2 = `${id}-line2`
    await prisma.orderLine.create({ data: { orderId: id, shopifyLineId: line2, sku: 'SELLER-DESIGN-2', productTitle: 'Toaddit Bag 2', qty: 1, unitPrice: 30, linePosition: 2,
      resolvedSupplierId: SUP, resolvedSupplierSku: 'TD-BASE', imageUrl: 'https://cdn.shopify.com/listing-2.png', designDriveLink: '/api/design-studio/file/placeholder-2' } })
    const task2 = await prisma.designTask.create({ data: { orderId: id, shopifyLineId: line2, taskKey: `TDTEST${1000 + seq}_2`, status: 'REVIEW' } })
    const art = (line: string, v: number, kind: 'PRINT' | 'MOCKUP' = 'PRINT') => prisma.designArtwork.create({ data: { orderId: id, shopifyLineId: line, kind, printArea: kind === 'PRINT' ? 'Print' : 'Preview', version: v, fileName: `${kind}-v${v}.png`, storagePath: `fixture/${line}-${kind}-v${v}.png`, mimeType: 'image/png', size: 100, widthPx: 1000, heightPx: 1000 } })
    await art(line2, 1); await art(line2, 1, 'MOCKUP')
    await send(id)
    await prisma.designTask.update({ where: { id: task2.id }, data: { status: 'DONE' } })
    await send(id)
    const pushes = await prisma.supplierOrderPush.findMany({ where: { orderId: id, status: 'CREATED' }, orderBy: { createdAt: 'asc' } })
    expect(pushes).toHaveLength(2)
    const [first, second] = pushes
    expect(JSON.parse(first.requestJson).lineIds).toEqual([`${id}-line`])
    await art(`${id}-line`, 2)
    const plan = await previewToadditFileUpdate(id)
    expect(plan.blockers).toEqual([])
    expect(plan.changes.map(c => [c.refId, c.supplierOrderCode])).toEqual([[`TDTEST${1000 + seq}_1`, first.supplierOrderCode]])
    expect(plan.orders.map(o => o.supplierOrderCode).sort()).toEqual([first.supplierOrderCode, second.supplierOrderCode].sort())
    calls = []
    expect((await updateToadditFiles(id, { changeHash: plan.changeHash, userId: null })).updated).toEqual([`TDTEST${1000 + seq}_1`])
    const updates = calls.filter(c => c.path === '/api/v1/order/updateOrderItem')
    expect(updates.map(c => c.body.id)).toEqual([Number(first.supplierInternalId)])
    const firstAfter = JSON.parse((await prisma.supplierOrderPush.findUniqueOrThrow({ where: { id: first.id } })).requestJson)
    expect(firstAfter.request.items[0].designLink).toBe(plan.changes[0].after.designLink)
    expect(JSON.parse((await prisma.supplierOrderPush.findUniqueOrThrow({ where: { id: second.id } })).requestJson).fileUpdates).toBeUndefined()
    expect((await previewToadditFileUpdate(id)).changes).toEqual([])
    await art(`${id}-line`, 3); await art(line2, 2)
    refuseUpdateId = Number(second.supplierInternalId)
    const both = await previewToadditFileUpdate(id)
    expect(both.changes).toHaveLength(2)
    await expect(updateToadditFiles(id, { changeHash: both.changeHash, userId: null })).rejects.toMatchObject({ code: 'UPDATE_FAILED', message: expect.stringContaining(`Đã cập nhật TDTEST${1000 + seq}_1`) })
    refuseUpdateId = null
    expect((await previewToadditFileUpdate(id)).changes.map(c => c.refId)).toEqual([`TDTEST${1000 + seq}_2`])
    remote.find(o => o.id === first.supplierInternalId).status = 42
    await art(`${id}-line`, 4)
    const mixed = await previewToadditFileUpdate(id)
    expect(mixed.changes.map(c => c.refId)).toEqual([`TDTEST${1000 + seq}_2`])
    expect(mixed.skipped.join(' ')).toContain(`TDTEST${1000 + seq}_1`)
    expect(mixed.skipped.join(' ')).toContain('Đang sản xuất')
    remote.find(o => o.id === second.supplierInternalId).status = 42
    await expect(previewToadditFileUpdate(id)).rejects.toMatchObject({ code: 'REMOTE_LOCKED' })
  })
  it('update-files route previews on dryRun and needs the change hash to write', async () => {
    const id = await makeOrder()
    await send(id)
    const dry = await updateFilesRoute(request(`orders/${id}/update-files`, adminToken, { dryRun: true }, 'POST'), { params: { orderId: id } })
    expect(dry.status).toBe(200)
    expect(await dry.json()).toMatchObject({ changes: [], remoteStatus: 'Cần xử lý' })
    const bad = await updateFilesRoute(request(`orders/${id}/update-files`, adminToken, { confirm: true }, 'POST'), { params: { orderId: id } })
    expect(bad.status).toBe(400)
    expect(calls.some(c => c.path === '/api/v1/order/updateOrderItem')).toBe(false)
  })
})
