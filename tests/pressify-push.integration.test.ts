import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import axios from 'axios'
import { NextRequest } from 'next/server'
import { AUTH_COOKIE, signToken } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { setStoreSetting } from '@/lib/store-settings'
import { pressifyKey } from '@/lib/pressify-settings'
import { handoffStateFor } from '@/lib/supplier-handoff'
import { syncPressifyTracking } from '@/lib/repos/pressify-push'
import { GET as settings, PUT as save } from '@/app/api/fulfillment/pressify/settings/route'
import { POST as testConnection } from '@/app/api/fulfillment/pressify/settings/test/route'
import { GET as list, POST as add } from '@/app/api/fulfillment/pressify/sku-map/route'
import { GET as preview } from '@/app/api/fulfillment/pressify/orders/[orderId]/preview/route'
import { POST as send } from '@/app/api/fulfillment/pressify/orders/[orderId]/push/route'
import { POST as cancel } from '@/app/api/fulfillment/pressify/orders/[orderId]/cancel/route'
import { POST as refresh } from '@/app/api/fulfillment/pressify/orders/[orderId]/refresh/route'

const SUP = 'sup_pressify'
const PROJECT = 'pr_pressify'
const KEY = 'fixture-store-only-key-12345'
const SKU = 'pressify-test-tee'
const BASE = 'http://localhost/api/fulfillment/pressify/'
const variant = { id: null, variant_id: 102, product_id: 1, product_name: 'Unisex T-shirt G5000', sku: 'USG5000UL-Black-L', color: 'Black', size: 'L', active: 1 }
let storeId: string, otherStore: string, admin: string, owner: string
let seq = 0
let ref = ''
let remote: any
let mode: 'ok' | 'timeout' | 'rejected' | 'duplicate' | 'cancel-refused' | 'non-json' = 'ok'
let creates: any[]
let missingSku = false
let emptySizes = false
let garment: { product_name: string; style?: string } | null = null
let cancellations = 0

async function user(role: 'ADMIN' | 'SUPERADMIN') {
  const email = `${role}@pressify.test`
  const u = await prisma.appUser.create({ data: { email, name: role, role, permissions: '[]', passwordHash: 'x' } })
  return signToken({ userId: u.id, email, name: role, role, permissions: [], tv: 0 })
}

function req(path: string, token = admin, body?: unknown, method = 'POST') {
  const r = new NextRequest(BASE + path, body ? { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {})
  if (token) r.cookies.set(AUTH_COOKIE, token)
  return r
}
const param = (orderId: string) => ({ params: { orderId } })
const get = async (id: string) => (await preview(req(`orders/${id}/preview`), param(id))).json()
const push = async (id: string, hash?: string, confirm = true) =>
  send(req(`orders/${id}/push`, admin, { confirm, payloadHash: hash ?? (await get(id)).payloadHash }), param(id))
const update = (id: string) => refresh(req(`orders/${id}/refresh`, admin, {}), param(id))
const stop = (id: string) => cancel(req(`orders/${id}/cancel`, admin, { confirm: true }), param(id))
const row = (orderId: string) => prisma.supplierOrderPush.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: 'desc' } })

async function fixture(count = 1, store = storeId) {
  const id = `pressify-order-${++seq}`
  const lines = Array.from({ length: count }, (_, i) => `${id}-line-${i + 1}`)
  await prisma.order.create({ data: {
    id, projectId: PROJECT, storeId: store, shopifyOrderNumber: `#PF${seq}`, financialStatus: 'PAID', currency: 'USD',
    grossAmount: 38, expectedPayout: 36, totalFees: 2, refundedAmount: 0, placedAt: new Date(), pipelineStatus: 'READY_TO_PRODUCTION',
    orderType: 'CUSTOM', designReady: true, customerEmail: 'private@example.org', shippingName: 'Tester Shop', shippingAddress1: '123 Main St',
    shippingCity: 'Austin', shippingCountry: 'US', shippingState: 'Texas', shippingZip: '78701',
    lines: { create: lines.map((shopifyLineId, i) => ({
      shopifyLineId, productTitle: 'Tee', qty: 2, unitPrice: 19, linePosition: i + 1, resolvedSupplierId: SUP, resolvedSupplierSku: SKU,
      designDriveLink: `/api/design-studio/file/${shopifyLineId}-Front`, designNote: 'internal note', imageUrl: 'https://example.org/stock.jpg',
    })) },
    designTasks: { create: lines.map((shopifyLineId, i) => ({ shopifyLineId, taskKey: `PF${seq}_${i + 1}`, status: 'DONE' })) },
    artworks: { create: lines.flatMap(shopifyLineId => ['Front', 'Left Sleeve', 'Mockup'].map(printArea => ({
      id: `${shopifyLineId}-${printArea}`, shopifyLineId, printArea, version: 1, fileName: `${printArea}.png`,
      kind: printArea === 'Mockup' ? 'MOCKUP' : 'PRINT', storagePath: `test/${shopifyLineId}/${printArea}.png`, mimeType: 'image/png',
      widthPx: printArea === 'Front' ? 4500 : 1300, heightPx: printArea === 'Front' ? 5400 : 1300, size: 1000,
    }))) },
  } })
  return id
}

beforeAll(async () => {
  process.env.AUTH_SECRET = 'test-secret-that-is-long-enough-32chars'
  await prisma.project.create({ data: { id: PROJECT, name: 'Test Pressify', startDate: new Date() } })
  storeId = (await prisma.shopifyStore.create({ data: { shop: 'pf-1.myshopify.com', projectId: PROJECT } })).id
  otherStore = (await prisma.shopifyStore.create({ data: { shop: 'pf-2.myshopify.com' } })).id
  admin = await user('ADMIN')
  owner = await user('SUPERADMIN')
  await prisma.supplier.create({ data: { id: SUP, code: 'pressify', name: 'Pressify' } })
  await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: SKU, apiSku: '102', baseCost: 7, requiresDesign: true } })
})

beforeEach(async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://shop.example.org')
  await setStoreSetting(storeId, 'pressify.apiKey', KEY)
  ref = ''
  creates = []
  missingSku = false
  emptySizes = false
  garment = null
  cancellations = 0
  mode = 'ok'
  remote = { id: 2468, payment_status: 'unpaid', fulfill_status: 'pending', items: [{ variant_id: 102, quantity: 2 }] }
  vi.spyOn(axios, 'request').mockImplementation(async (config: any) => {
    const { url, params, data, method } = config
    const path = new URL(url).pathname
    const response = (data: any, status = 200) => ({ data, status }) as any
    if (path === '/api/products') return response({ data: [missingSku ? { ...variant, sku: null, variant_id: 3264, product_name: 'White Mug' } : { ...variant, ...garment }] })
    if (path === '/api/product-templates/1' && emptySizes) return response({ data: [] })
    if (path === '/api/product-templates/1' && params.size === 'L') return response({ data: [
      { side: 'front', width: 4500, height: 5100 }, { side: 'front', width: 4500, height: 5400 },
      { side: 'left', width: 1300, height: 1300 }, { side: 'back', width: 4500, height: 5100 },
    ] })
    if ((method === 'GET' ? params.api_key : data.api_key) !== KEY) return response({ status: 'error', msg: 'Invalid key' }, 400)
    if (path === '/api/order' && method === 'POST') {
      creates.push(data)
      ref = data.ref_id
      if (mode === 'timeout') throw new Error(`timeout ${KEY}`)
      if (mode === 'rejected') return response({ status: 'error', msg: `variant_id is invalid ${KEY}` }, 500)
      if (mode === 'duplicate') return response({ errors: { ref_id: ['The ref id has already been taken.'] } }, 422)
      if (mode === 'non-json') return response('<html>error</html>', 502)
      return response({ data: remote.id, status: 'success', price: { total: 18.5, seller_shipping_fee: '4.50' }, api_key: KEY })
    }
    if (path === '/api/order/2468') return response({ ref_id: ref, ...remote })
    if (path === '/api/orders') return response({ status: 'ok', data: ref ? [{ ref_id: ref, id: 2468 }] : [], meta: { current_page: 1, last_page: 1 } })
    if (path === '/api/order/cancel/2468') {
      cancellations++
      if (mode === 'cancel-refused') return response({ status: 'error', msg: 'Too late' })
      return response({ status: 'success', data: 2468 })
    }
    throw new Error('Unexpected request')
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await prisma.order.deleteMany({ where: { projectId: PROJECT } })
})
afterAll(async () => {
  await setStoreSetting(storeId, 'pressify.apiKey', null)
  await prisma.supplier.deleteMany({ where: { id: SUP } })
  await prisma.shopifyStore.deleteMany({ where: { shop: { in: ['pf-1.myshopify.com', 'pf-2.myshopify.com'] } } })
  await prisma.project.deleteMany({ where: { id: PROJECT } })
  await prisma.appUser.deleteMany({ where: { email: { endsWith: '@pressify.test' } } })
})

describe('Pressify settings and catalog', () => {
  it('tests a store key before saving, masks it and never returns customer orders', async () => {
    const put = (token: string, apiKey: string | null) => save(req('settings', token, { storeId, apiKey }, 'PUT'))
    expect((await put(admin, null)).status).toBe(403)
    expect((await put(owner, 'bad')).status).toBe(502)
    expect(await pressifyKey(storeId)).toBe(KEY)
    expect((await put(owner, null)).status).toBe(200)
    expect(await pressifyKey(storeId)).toBeNull()
    const r = await put(owner, KEY)
    expect(r.status).toBe(200)
    expect(await r.text()).not.toContain(KEY)
    expect(await (await settings(req('settings'))).text()).not.toContain('apiKeyMasked')
    expect(await (await testConnection(req('settings/test', admin, { storeId }))).json()).toEqual({ ok: true })
    expect(creates).toHaveLength(0)
  })

  it('uses variant_id and only creates an explicitly chosen SKU, without overwriting its cost', async () => {
    const r = await (await list(req('sku-map'))).json()
    expect(r.supplierSkus[0]).toMatchObject({ skuName: '102', skuCode: variant.sku })
    const body = { variantId: 102, sku: variant.sku, baseCost: 6 }
    expect((await add(req('sku-map', admin, body))).status).toBe(403)
    expect((await add(req('sku-map', owner, body))).status).toBe(201)
    expect((await add(req('sku-map', owner, { ...body, baseCost: 99 }))).status).toBe(409)
    expect(await prisma.supplierProduct.findFirst({ where: { sku: variant.sku } })).toMatchObject({ apiSku: '102', baseCost: 6, requiresDesign: true })
  })

  it('gives variants without a text SKU a stable tool code and still maps the numeric id', async () => {
    missingSku = true
    const r = await (await list(req('sku-map'))).json()
    expect(r.supplierSkus[0]).toMatchObject({ skuName: '3264', skuCode: 'PF-3264' })
    expect((await add(req('sku-map', owner, { variantId: 3264, sku: 'PF-3264', baseCost: 7.5 }))).status).toBe(201)
    expect(await prisma.supplierProduct.findFirst({ where: { sku: 'PF-3264' } })).toMatchObject({ apiSku: '3264' })
  })

  it('routes only the configured store through the Pressify handoff', async () => {
    const one = await fixture(), two = await fixture(1, otherStore)
    expect(await handoffStateFor(one)).toMatchObject({ mode: 'API', apiKind: 'pressify' })
    expect((await handoffStateFor(two))?.mode).toBe('CSV')
    expect((await get(two)).canPush).toBe(false)
    expect((await push(two, 'x')).status).toBe(400)
    expect(creates).toHaveLength(0)
  })
})

describe('Pressify handoff', () => {
  it.each([
    ['Unisex Hoodie G18500', 'Hoodie'], ['Unisex Crewneck Sweatshirt G18000', 'Sweatshirt'], ['Washed Hoodie LST004', 'Washed Hoodie'],
  ])('asks for the long sleeve print on %s although the API lists 1300x1300', async (product_name, style) => {
    garment = { product_name, style }
    const id = await fixture()
    const sleeve = { orderId: id, printArea: 'Left Sleeve' }
    const short = await get(id)
    expect(short.canPush).toBe(false)
    expect(short.issues.filter((i: any) => i.code === 'PRINT_SIZE').map((i: any) => i.message)).toEqual([
      expect.stringContaining('Left Sleeve cần khổ 1300×5100 hoặc 1300×5400 px'),
    ])
    for (const heightPx of [5100, 5400]) {
      await prisma.designArtwork.updateMany({ where: sleeve, data: { heightPx } })
      expect((await get(id)).canPush).toBe(true)
    }
  })

  it('keeps the square sleeve print on T-shirts', async () => {
    garment = { product_name: 'Unisex T-shirt G5000', style: 'T-shirt' }
    const id = await fixture()
    expect((await get(id)).canPush).toBe(true)
    await prisma.designArtwork.updateMany({ where: { orderId: id, printArea: 'Left Sleeve' }, data: { heightPx: 5100 } })
    expect((await get(id)).issues.map((i: any) => i.code)).toContain('PRINT_SIZE')
  })

  it('includes each shop product_name in the preview, saved request and Pressify order', async () => {
    const id = await fixture(2)
    await prisma.orderLine.updateMany({ where: { orderId: id, linePosition: 1 }, data: { productTitle: '  Red Accent Mug 15oz  ' } })
    await prisma.orderLine.updateMany({ where: { orderId: id, linePosition: 2 }, data: { productTitle: '   ' } })
    const p = await get(id)
    const names = p.lines.map((line: { linePosition: number }) => line.linePosition === 1 ? 'Red Accent Mug 15oz' : variant.product_name)
    expect(names).toHaveLength(2)
    expect(p.payload.line_items.map((item: any) => item.product_name)).toEqual(names)
    expect((await push(id, p.payloadHash)).status).toBe(200)
    expect(creates[0].line_items).toEqual(p.payload.line_items)
    expect(JSON.parse((await row(id)).requestJson).line_items).toEqual(p.payload.line_items)
  })

  it.each([
    [null, ''],
    ['', ''],
    ['   ', ''],
    ['  Apt 4-B  ', 'Apt 4-B'],
  ] as const)('keeps street2 in the preview and request for address line 2 = %j', async (shippingAddress2, street2) => {
    const id = await fixture()
    await prisma.order.update({ where: { id }, data: { shippingAddress2 } })
    const p = await get(id)
    expect(p.payload.address).toMatchObject({ street1: '123 Main St', street2 })
    expect((await push(id, p.payloadHash)).status).toBe(200)
    expect(creates[0].address).toEqual(p.payload.address)
  })

  it('previews the actual body without secrets, enforces confirmation and detects a stale address', async () => {
    const id = await fixture()
    const p = await get(id)
    expect(p.issues.filter((i: any) => i.level === 'error')).toEqual([])
    expect(p.canPush).toBe(true)
    expect(p.payload).toMatchObject({ order_status: 'new_order', shipping_method: 'standard', address: { state: 'TX', country: 'US', zip: '78701' } })
    expect(JSON.stringify(p.payload)).not.toMatch(/api_key|private@|internal note|stock\.jpg/)
    expect(p.payload.line_items[0]).toMatchObject({ variant_id: 102, quantity: 2, mockup: expect.stringContaining('/api/public/artwork/') })
    expect(p.payload.line_items[0].print_files.map((f: any) => f.key).sort()).toEqual(['front', 'sleeve_left'])
    expect((await push(id, p.payloadHash, false)).status).toBe(400)
    await prisma.order.update({ where: { id }, data: { shippingZip: '78702' } })
    expect((await push(id, p.payloadHash)).status).toBe(409)
    expect(creates).toHaveLength(0)
  })

  it.each(['PRINT_SIZE', 'PRINT_PNG', 'NOT_APPROVED', 'NO_MOCKUP', 'ADDRESS_MASKED', 'ORDER_CLOSED'])('blocks %s', async code => {
    const id = await fixture()
    const where = { orderId: id, printArea: 'Front' }
    if (code === 'PRINT_SIZE') await prisma.designArtwork.updateMany({ where, data: { widthPx: 42 } })
    if (code === 'PRINT_PNG') await prisma.designArtwork.updateMany({ where, data: { mimeType: 'image/jpeg' } })
    if (code === 'NOT_APPROVED') await prisma.orderLine.updateMany({ where: { orderId: id }, data: { designDriveLink: '/api/design-studio/file/other' } })
    if (code === 'NO_MOCKUP') await prisma.designArtwork.deleteMany({ where: { orderId: id, kind: 'MOCKUP' } })
    if (code === 'ADDRESS_MASKED') await prisma.order.update({ where: { id }, data: { shippingAddress1: '*****' } })
    if (code === 'ORDER_CLOSED') await prisma.order.update({ where: { id }, data: { pipelineStatus: 'CANCELLED' } })
    const p = await get(id)
    expect(p.canPush).toBe(false)
    expect(p.issues.map((i: any) => i.code)).toContain(code)
    expect((await push(id, p.payloadHash)).status).toBe(422)
    expect(creates).toHaveLength(0)
  })

  it('ships approved lines only, prevents a second submission, and applies only paid cost and shipped tracking', async () => {
    const id = await fixture(2)
    await prisma.designTask.updateMany({ where: { orderId: id, shopifyLineId: { endsWith: '-2' } }, data: { status: 'REVIEW' } })
    const p = await get(id)
    expect((await push(id, p.payloadHash)).status).toBe(200)
    expect(creates).toEqual([{ ...p.payload, api_key: KEY }])
    expect(creates[0].line_items).toHaveLength(1)
    expect((await push(id, p.payloadHash)).status).toBe(409)
    expect(creates).toHaveLength(1)
    const pushed = await row(id)
    expect(JSON.stringify(pushed)).not.toContain(KEY)
    expect(pushed).toMatchObject({ status: 'CREATED', supplierOrderCode: '2468', totalCost: null, shippingFee: 4.5 })
    expect((await get(id)).pressifyEstimate).toBe(18.5)
    remote.tracking_id = '9400123456'
    remote.shipping_service = 'USPS'
    remote.paid_cost = 19
    await update(id)
    expect((await row(id)).totalCost).toBeNull()
    expect(await prisma.shipment.count({ where: { orderId: id } })).toBe(0)
    remote.payment_status = 'paid'
    remote.fulfill_status = 'shipped'
    expect(await syncPressifyTracking()).toMatchObject({ found: 1, shipments: 1 })
    expect((await row(id)).totalCost).toBe(19)
    const lines = await prisma.orderLine.findMany({ where: { orderId: id }, orderBy: { linePosition: 'asc' } })
    expect(lines.map(l => l.manualBaseCost)).toEqual([9.5, null])
    expect(await prisma.shipment.findFirst({ where: { orderId: id } })).toMatchObject({ trackingNumber: '9400123456', carrier: 'USPS', shopifyLineId: lines[0].shopifyLineId })
    expect((await stop(id)).status).toBe(409)
    expect(cancellations).toBe(0)
  })

  it.each(['timeout', 'duplicate', 'non-json'] as const)('keeps %s reserved and reconciles by ref_id', async event => {
    const id = await fixture()
    mode = event
    expect((await push(id)).status).toBe(504)
    expect((await row(id)).status).toBe('SENDING')
    expect((await push(id, 'x')).status).toBe(409)
    remote.ref_id = 'some-other-order'
    expect((await update(id)).status).toBe(502)
    expect((await row(id)).status).toBe('SENDING')
    remote.ref_id = ref
    expect((await update(id)).status).toBe(200)
    expect(await row(id)).toMatchObject({ status: 'CREATED', supplierInternalId: '2468', exportMarked: true })
    expect(creates).toHaveLength(1)
  })

  it('accepts an empty size list only with a pinned Pressify template and exact area dimensions', async () => {
    emptySizes = true
    const id = await fixture()
    expect((await get(id)).canPush).toBe(false)
    const template = await prisma.printTemplate.create({ data: {
      supplierId: SUP, supplierSku: SKU, name: 'Pressify test', widthPx: 4500, heightPx: 5400, dpi: 300,
      areas: JSON.stringify([{ name: 'Front', w: 4500, h: 5400 }, { name: 'Left Sleeve', w: 1300, h: 1300 }]),
    } })
    const where = { supplierId: SUP, sku: SKU }
    try {
      expect((await get(id)).canPush).toBe(false)
      await prisma.supplierProduct.updateMany({ where, data: { printTemplateId: template.id } })
      const p = await get(id)
      expect(p.canPush).toBe(true)
      expect(p.issues.map((i: any) => i.code)).toContain('LOCAL_SIZE')
      await prisma.designArtwork.updateMany({ where: { orderId: id, printArea: 'Left Sleeve' }, data: { widthPx: 1280 } })
      expect((await get(id)).canPush).toBe(false)
    } finally {
      await prisma.supplierProduct.updateMany({ where, data: { printTemplateId: null } })
      await prisma.printTemplate.delete({ where: { id: template.id } })
    }
  })

  it('sends the next cleared line separately and preserves the first shipment', async () => {
    const id = await fixture(2)
    const where = { orderId: id, shopifyLineId: { endsWith: '-2' } }
    await prisma.designTask.updateMany({ where, data: { status: 'REVIEW' } })
    expect((await push(id)).status).toBe(200)
    const first = ref
    await prisma.designTask.updateMany({ where, data: { status: 'DONE' } })
    const later = await get(id)
    expect(later.laterSend).toBe(true)
    expect(later.lines.map((l: any) => l.shopifyLineId)).toEqual([id + '-line-2'])
    expect(later.payload.ref_id).toBe(first + '-R2')
    expect((await push(id)).status).toBe(200)
    expect(creates).toHaveLength(2)
    expect(creates[0].line_items[0].mockup).not.toBe(creates[1].line_items[0].mockup)
  })

  it('guards against swapping accounts between preview and send', async () => {
    const id = await fixture()
    const p = await get(id)
    await setStoreSetting(storeId, 'pressify.apiKey', 'another-test-account')
    expect((await push(id, p.payloadHash)).status).toBe(409)
    expect(creates).toHaveLength(0)
  })

  it('does not cancel outside the first hour', async () => {
    const id = await fixture()
    expect((await push(id)).status).toBe(200)
    await prisma.supplierOrderPush.updateMany({ where: { orderId: id }, data: { pushedAt: new Date(Date.now() - 61 * 60000) } })
    expect((await stop(id)).status).toBe(409)
    expect(cancellations).toBe(0)
  })

  it('redacts business errors and reuses the rejected reference', async () => {
    const id = await fixture()
    mode = 'rejected'
    const r = await push(id)
    expect(r.status).toBe(502)
    expect(await r.text()).not.toContain(KEY)
    expect((await row(id)).status).toBe('FAILED')
    expect(JSON.stringify(await row(id))).not.toContain(KEY)
    mode = 'ok'
    expect((await push(id)).status).toBe(200)
    expect(creates[1].ref_id).toBe(creates[0].ref_id)
  })

  it('keeps a refused HTTP 200 cancellation live, then rolls back on confirmed cancellation', async () => {
    const id = await fixture()
    expect((await push(id)).status).toBe(200)
    mode = 'cancel-refused'
    expect((await stop(id)).status).toBe(409)
    expect((await row(id)).status).toBe('CREATED')
    mode = 'ok'
    expect((await stop(id)).status).toBe(200)
    expect((await row(id)).status).toBe('CANCELLED')
    expect((await get(id)).payload.ref_id).toBe(ref + '-R2')
  })
})
