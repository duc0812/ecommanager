import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db'
import { AUTH_COOKIE, signToken } from '@/lib/auth'
import { setCsvLocked } from '@/lib/csv-lock'
import { handoffOrderCsv, handoffStateFor } from '@/lib/supplier-handoff'
import { pushedShipmentRows } from '@/lib/fulfillment/auto-fulfill'
import { findShineonSupplier, shipmentWebhookKey, syncShineonTracking } from '@/lib/repos/shineon-push'
import { syncApiSupplierTracking } from '@/lib/repos/supplier-tracking-sync'
import { SHINEON_KEYS, getShineonSettings } from '@/lib/shineon-settings'
import { GET as getPreview } from '@/app/api/fulfillment/shineon/orders/[orderId]/preview/route'
import { POST as postPush } from '@/app/api/fulfillment/shineon/orders/[orderId]/push/route'
import { POST as postCancel } from '@/app/api/fulfillment/shineon/orders/[orderId]/cancel/route'
import { POST as postRefresh } from '@/app/api/fulfillment/shineon/orders/[orderId]/refresh/route'
import { POST as postRelease } from '@/app/api/fulfillment/shineon/orders/[orderId]/release/route'
import { GET as getSettingsRoute, PUT as putSettingsRoute } from '@/app/api/fulfillment/shineon/settings/route'
import { POST as postSettingsTest } from '@/app/api/fulfillment/shineon/settings/test/route'
import { GET as getSkuMap } from '@/app/api/fulfillment/shineon/sku-map/route'
import { POST as postShipment } from '@/app/api/public/shineon/shipment/route'

const SHOP = 'sostore.myshopify.com'
const PROJECT = 'proj_so'
const SUP = 'sup_so'
const SKU = '4377-STANDARD-BOX'
const SO_SKU = 'SO-17393696'
const ORIGIN = 'https://api.shineon.com'
const APP_URL = 'https://tool.shop-example.com'
const KEY = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.test-token-value'

let storeId = ''
let adminToken = ''
let superToken = ''
let seq = 0

type Call = { path: string; query: URLSearchParams; method: string; headers: Record<string, string>; body: any }
type Reply = { status: number; json: unknown } | 'network-error'
type RemoteLine = { id: number; store_line_item_id: string; sku: string; quantity: number; tracking_number?: string | null; tracking_company?: string | null }
type RemoteOrder = {
  id: number; name: string; source_id: string; store_order_id: string; status: string; test: boolean; total_price: string; subtotal_price?: number; total_shipping: string
  cancelled_at: string | null; line_items: RemoteLine[]; fulfillments: { tracking_number: string; tracking_company?: string; carrier_code?: string; line_items?: { id: string; quantity: number }[] }[]
}
let calls: Call[] = []
let handler: (call: Call) => Reply
let remote: RemoteOrder[] = []
let nextId = 1
let skus: { sku: string; title: string; product_title?: string; variant_title?: string; base_cost: string; properties?: Record<string, string>; artwork?: Record<string, string> }[] = []

const err = (status: number, error: string): Reply => ({ status, json: { error } })

function defaultHandler(call: Call): Reply {
  if (call.headers.Authorization !== `Bearer ${KEY}`) return err(401, 'Unauthenticated.')
  const p = call.path
  if (p === '/v1/whoami') return { status: 200, json: { user: { name: 'Luong Store', email: 'owner@example.com' } } }
  if (p === '/v1/skus') return { status: 200, json: { skus } }
  const sku = p.match(/^\/v1\/skus\/(.+)$/)
  if (sku) return err(404, 'Not Found.')
  if (p === '/v1/orders' && call.method === 'POST') {
    const o = call.body.order
    if (remote.some(r => r.source_id === o.source_id)) return err(406, 'Order already exists.')
    const n = 5600000 + nextId++
    const r: RemoteOrder = {
      id: n, name: `SHINE-${n}`, source_id: o.source_id, store_order_id: o.store_order_id, status: o.ready === 0 ? 'on_hold' : 'awaiting_payment', test: false,
      total_price: '22.81', subtotal_price: 15.9, total_shipping: '0.00', cancelled_at: null,
      line_items: o.line_items.map((li: any, i: number) => ({ id: n * 10 + i, store_line_item_id: li.store_line_item_id, sku: li.sku, quantity: li.quantity })),
      fulfillments: [],
    }
    remote.push(r)
    return { status: 200, json: { order: r } }
  }
  if (p === '/v1/orders' && call.method === 'GET') {
    const ids = call.query.get('source_ids')?.split(',') ?? null
    return { status: 200, json: { orders: remote.filter(o => !ids || ids.includes(o.source_id)).slice().reverse() } }
  }
  const one = p.match(/^\/v1\/orders\/(\d+)(\/[a-z]+)?$/)
  if (one) {
    const o = remote.find(r => String(r.id) === one[1])
    if (!o) return err(404, 'Not Found.')
    if (!one[2]) return { status: 200, json: { order: o } }
    if (one[2] === '/ready') {
      if (o.status !== 'on_hold' && o.status !== 'awaiting_payment') return err(406, 'Order cannot be updated.')
      o.status = 'awaiting_payment'
      return { status: 200, json: { order: o } }
    }
    if (one[2] === '/cancel') {
      if (o.status !== 'on_hold' && o.status !== 'awaiting_payment') return err(406, 'Order is in production and cannot be cancelled.')
      o.status = 'cancelled'
      o.cancelled_at = '2026-12-18T10:00:00Z'
      return { status: 202, json: { order: o } }
    }
  }
  return err(404, `unexpected path in test: ${call.method} ${p}`)
}

const callsTo = (method: string, suffix: string | RegExp) => calls.filter(c => c.method === method && (typeof suffix === 'string' ? c.path.endsWith(suffix) : suffix.test(c.path)))
const creates = () => calls.filter(c => c.method === 'POST' && c.path === '/v1/orders')

async function req(url: string, token: string | null, init?: ConstructorParameters<typeof NextRequest>[1]) {
  const r = new NextRequest(url, init)
  if (token) r.cookies.set(AUTH_COOKIE, token)
  return r
}

const send = (method: string, body: unknown) => ({ method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
const base = (orderId: string) => `http://x/api/fulfillment/shineon/orders/${encodeURIComponent(orderId)}`
const SETTINGS = 'http://x/api/fulfillment/shineon/settings'
const preview = async (orderId: string) => getPreview(await req(`${base(orderId)}/preview`, adminToken), { params: { orderId } })
const previewJson = async (orderId: string) => (await preview(orderId)).json()
const push = async (orderId: string, payloadHash: string) =>
  postPush(await req(`${base(orderId)}/push`, adminToken, send('POST', { confirm: true, payloadHash })), { params: { orderId } })
const pushFresh = async (orderId: string) => push(orderId, (await previewJson(orderId)).payloadHash)
const cancel = async (orderId: string) => postCancel(await req(`${base(orderId)}/cancel`, adminToken, send('POST', { confirm: true })), { params: { orderId } })
const refresh = async (orderId: string) => postRefresh(await req(`${base(orderId)}/refresh`, adminToken, send('POST', {})), { params: { orderId } })
const release = async (orderId: string, body: unknown = { confirm: true }) => postRelease(await req(`${base(orderId)}/release`, adminToken, send('POST', body)), { params: { orderId } })
const notify = async (body: unknown, key: string | null = shipmentWebhookKey()) =>
  postShipment(await req(`http://x/api/public/shineon/shipment${key ? `?key=${key}` : ''}`, null, send('POST', body)))
const codes = (issues: { code: string }[]) => issues.map(i => i.code)
const pushRow = (orderId: string) => prisma.supplierOrderPush.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: 'desc' } })

async function makeOrder(opts: { approved?: boolean; country?: string; lines?: number; zip?: string | null; art?: boolean; engraving?: string[] } = {}) {
  seq++
  const id = `gid://test/Order/so-${seq}`
  const number = `#SO${1000 + seq}`
  const country = opts.country ?? 'US'
  const count = opts.lines ?? 1
  const lineIds = Array.from({ length: count }, (_, i) => `sol-${seq}-${i + 1}`)
  await prisma.order.create({
    data: {
      id, projectId: PROJECT, storeId, shopifyOrderNumber: number, financialStatus: 'PAID', currency: 'USD',
      grossAmount: 29.95, expectedPayout: 28, totalFees: 1.95, refundedAmount: 0, placedAt: new Date('2026-12-17T19:28:06Z'),
      pipelineStatus: 'READY_TO_PRODUCTION', orderType: 'CUSTOM', designReady: opts.approved !== false,
      customerEmail: 'jo@example.com', customerName: 'Jo Doe', shippingName: 'Jo Doe', shippingAddress1: '25162 Mound Rd', shippingAddress2: 'Unit 2',
      shippingCity: country === 'US' ? 'Warren' : 'London', shippingZip: opts.zip === null ? null : opts.zip ?? (country === 'US' ? '48091' : 'SW1A 1AA'),
      shippingPhone: '+1 734 754 1630', shippingCountry: country, shippingState: country === 'US' ? 'Michigan' : null,
      lines: { create: lineIds.map((lineId, i) => ({
        shopifyLineId: lineId, productTitle: `Love Knot Necklace ${i + 1}`, variantTitle: 'Standard Box', qty: 1, linePosition: i + 1, unitPrice: 29.95,
        resolvedSupplierId: SUP, resolvedSupplierSku: SKU, customized: true, imageUrl: 'https://cdn.shopify.com/s/files/necklace.jpg',
        designDriveLink: opts.approved === false ? null : '/api/design-studio/file/placeholder', designNote: i === 0 ? 'internal CS note' : null,
        customAttributesJson: opts.engraving ? JSON.stringify([...opts.engraving.map((value, n) => ({ key: `Engraving Line ${n + 1}`, value })), { key: '+ Gift note', value: '' }]) : null,
      })) },
      designTasks: { create: lineIds.map((lineId, i) => ({ shopifyLineId: lineId, taskKey: `SO${1000 + seq}_${i + 1}`, status: opts.approved === false ? 'REVIEW' : 'DONE' })) },
    },
  })
  if (opts.art !== false) {
    for (const lineId of lineIds) {
      await prisma.designArtwork.create({
        data: {
          orderId: id, shopifyLineId: lineId, printArea: 'Card', version: 1, fileName: 'card.png', storagePath: `design/so-${seq}/${lineId}-card.png`,
          size: 1000, mimeType: 'image/png', widthPx: 1800, heightPx: 2400,
        },
      })
    }
  }
  return { id, number: number.replace('#', ''), lineIds }
}

const setting = (key: string, value: string) => prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
const saveKey = () => setting(SHINEON_KEYS.apiKey, KEY)
const clearSettings = () => prisma.appSetting.deleteMany({ where: { key: { in: Object.values(SHINEON_KEYS) } } })
const setProduct = (data: { apiSku?: string | null; apiShipClass?: string | null; requiresDesign?: boolean }) =>
  prisma.supplierProduct.updateMany({ where: { supplierId: SUP, sku: SKU }, data })

beforeAll(async () => {
  process.env.AUTH_SECRET = 'test-secret-that-is-long-enough-32chars'
  await setCsvLocked(false)
  await prisma.project.upsert({ where: { id: PROJECT }, create: { id: PROJECT, name: 'SO', startDate: new Date('2026-06-01') }, update: {} })
  storeId = (await prisma.shopifyStore.upsert({ where: { shop: SHOP }, create: { shop: SHOP, projectId: PROJECT }, update: {} })).id
  await prisma.supplier.upsert({ where: { code: 'shineon' }, create: { id: SUP, name: 'ShineOn', code: 'shineon' }, update: {} })
  const template = await prisma.printTemplate.create({
    data: { supplierId: SUP, supplierSku: SKU, name: 'Love Knot card', widthPx: 1800, heightPx: 2400, areas: JSON.stringify([{ name: 'Card', x: 0, y: 0, w: 1800, h: 2400 }]) },
  })
  await prisma.supplierProduct.create({
    data: { supplierId: SUP, sku: SKU, apiSku: SO_SKU, productName: 'Love Knot Necklace · Standard Box', variant1Name: 'Box', variant1Value: 'Standard Box', baseCost: 15, requiresDesign: true, printTemplateId: template.id },
  })
  const adminId = (await prisma.appUser.upsert({ where: { email: 'admin@so.test' }, create: { name: 'Admin', email: 'admin@so.test', role: 'ADMIN', permissions: JSON.stringify([]), passwordHash: 'x' }, update: {} })).id
  adminToken = await signToken({ userId: adminId, email: 'admin@so.test', name: 'Admin', role: 'ADMIN', permissions: [], tv: 0 })
  const superId = (await prisma.appUser.upsert({ where: { email: 'super@so.test' }, create: { name: 'Super', email: 'super@so.test', role: 'SUPERADMIN', permissions: JSON.stringify([]), passwordHash: 'x' }, update: {} })).id
  superToken = await signToken({ userId: superId, email: 'super@so.test', name: 'Super', role: 'SUPERADMIN', permissions: [], tv: 0 })
})

afterAll(async () => {
  await clearSettings()
  await prisma.order.deleteMany({ where: { projectId: PROJECT } })
  await prisma.supplierProduct.deleteMany({ where: { supplierId: SUP } })
  await prisma.printTemplate.deleteMany({ where: { supplierId: SUP } })
  await prisma.supplier.deleteMany({ where: { id: SUP } })
  await prisma.appUser.deleteMany({ where: { email: { in: ['admin@so.test', 'super@so.test'] } } })
  delete process.env.NEXT_PUBLIC_APP_URL
})

beforeEach(async () => {
  process.env.NEXT_PUBLIC_APP_URL = APP_URL
  await clearSettings()
  await saveKey()
  await setProduct({ apiSku: SO_SKU, apiShipClass: null, requiresDesign: true })
  calls = []
  remote = []
  nextId = 1
  skus = [
    { sku: SO_SKU, title: 'Viking Dad To Daughter Gift', product_title: 'Love Knot Necklace', variant_title: 'Standard Box', base_cost: '15.00' },
    { sku: 'SO-20021', title: 'Alluring Beauty Necklace', base_cost: '14.50' },
    { sku: 'SO-9126706', title: 'Dog Tag Necklace - Engraving', variant_title: 'Military Chain (Silver) / Yes', base_cost: '16.50', properties: { engravings: '2' }, artwork: { upload_min_width: '2000', upload_min_height: '3000', optimized_width: '2400', optimized_height: '4300' } },
    { sku: 'SO-9126699', title: 'Dog Tag Necklace - Engraving', variant_title: 'Military Chain (Silver) / No', base_cost: '13.50', properties: { engravings: '0' } },
  ]
  handler = defaultHandler
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.origin !== ORIGIN) throw new Error(`test blocked a call to ${url.origin}`)
    const raw = init?.body
    const call: Call = { path: url.pathname, query: url.searchParams, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: raw ? JSON.parse(String(raw)) : null }
    calls.push(call)
    const reply = handler(call)
    if (reply === 'network-error') throw new TypeError('fetch failed')
    return new Response(JSON.stringify(reply.json), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  }))
})

afterEach(() => { vi.unstubAllGlobals() })

describe('ShineOn supplier', () => {
  it('is the supplier coded "shineon"', async () => {
    expect(await findShineonSupplier()).toMatchObject({ id: SUP, code: 'shineon' })
  })
})

describe('ShineOn preview', () => {
  it('builds an on-hold order with the SO SKU, the approved card file, our line keys and the address', async () => {
    const o = await makeOrder()
    const p = await previewJson(o.id)
    expect(p.canPush).toBe(true)
    const order = p.payload.order
    expect(order).toMatchObject({
      source_id: o.number, store_order_id: o.number, ready: 0,
      shipping_address: { name: 'Jo Doe', address1: '25162 Mound Rd', address2: 'Unit 2', city: 'Warren', province_code: 'MI', zip: '48091', country_code: 'US', phone: '+1 734 754 1630' },
    })
    expect(order.shipping_method).toBeUndefined()
    expect(order.shipment_notification_url).toBe(`${APP_URL}/api/public/shineon/shipment?key=${shipmentWebhookKey()}`)
    const [item] = order.line_items
    expect(item).toMatchObject({ store_line_item_id: `${o.number}_1`, sku: SO_SKU, quantity: 1 })
    expect(item.properties.print_url).toMatch(/^https:\/\/tool\.shop-example\.com\/api\/public\/artwork\//)
    expect(p.estimate).toMatchObject({ goods: 15 })
    expect(p.estimate.note).toContain('Tạm giữ')
    expect(p.lines[0]).toMatchObject({ supplierSku: SKU, apiSku: SO_SKU, shipClass: null })
    expect(JSON.stringify(p.payload)).not.toContain('jo@example.com')
    expect(creates()).toHaveLength(0)
  })

  it('keeps the internal note out of the order and says so', async () => {
    const o = await makeOrder()
    const p = await previewJson(o.id)
    expect(codes(p.issues)).toContain('DESIGN_NOTE')
    expect(JSON.stringify(p.payload)).not.toContain('internal CS note')
  })

  it('sends ready=1 when Setup says to skip the hold, and the shipping method saved there; a SKU method wins', async () => {
    await setting(SHINEON_KEYS.readyOnCreate, '1')
    await setting(SHINEON_KEYS.shippingMethod, 'standard-us')
    const o = await makeOrder()
    expect((await previewJson(o.id)).payload.order).toMatchObject({ ready: 1, shipping_method: 'standard-us' })
    await setProduct({ apiShipClass: 'expedited-us' })
    const p = await previewJson(o.id)
    expect(p.payload.order.shipping_method).toBe('expedited-us')
    expect(p.lines[0]).toMatchObject({ shipClass: 'expedited-us', shipClassSource: 'product' })
  })

  it('refuses a shipping method that is not a slug', async () => {
    await setProduct({ apiShipClass: 'fast ship' })
    const o = await makeOrder()
    expect(codes((await previewJson(o.id)).issues)).toContain('SHIP_METHOD')
  })

  it('without a token says so and calls nothing', async () => {
    await clearSettings()
    const o = await makeOrder()
    const p = await previewJson(o.id)
    expect(p.canPush).toBe(false)
    expect(codes(p.issues)).toContain('NO_CREDENTIALS')
    expect(calls).toHaveLength(0)
  })

  it('blocks a tool SKU with no ShineOn SKU, with no fallback to the tool SKU', async () => {
    await setProduct({ apiSku: null })
    const o = await makeOrder()
    const p = await previewJson(o.id)
    expect(codes(p.issues)).toContain('NO_API_SKU')
    expect(p.canPush).toBe(false)
  })

  it('blocks a ShineOn SKU the account does not have', async () => {
    await setProduct({ apiSku: 'SO-404' })
    const o = await makeOrder()
    expect((await previewJson(o.id)).issues.find((i: any) => i.code === 'SO_SKU').message).toContain('SO-404')
  })

  it('needs the card file of a SKU that prints per order', async () => {
    const o = await makeOrder({ art: false })
    const p = await previewJson(o.id)
    expect(codes(p.issues)).toContain('NO_ARTWORK')
    expect(p.canPush).toBe(false)
  })

  it('sends a SKU that already carries its design without a file', async () => {
    await setProduct({ requiresDesign: false })
    const o = await makeOrder({ art: false })
    const p = await previewJson(o.id)
    expect(p.canPush).toBe(true)
    expect(p.payload.order.line_items[0].properties).toBeUndefined()
  })

  it('blocks a design not approved yet and gives out no file link', async () => {
    const o = await makeOrder({ approved: false })
    const p = await previewJson(o.id)
    expect(codes(p.issues)).toContain('NOT_APPROVED')
    expect(JSON.stringify(p.payload)).not.toContain('/api/public/artwork/')
  })

  it('needs a zip, which ShineOn requires', async () => {
    const o = await makeOrder({ zip: null })
    expect(codes((await previewJson(o.id)).issues)).toContain('ADDRESS_ZIP')
  })
})

describe('ShineOn engraving', () => {
  it('sends the engraving lines as ShineOn names them, beside the print file, and shows them before the send', async () => {
    await setProduct({ apiSku: 'SO-9126706' })
    const o = await makeOrder({ engraving: ['Hold tight', 'in times of need.'] })
    const p = await previewJson(o.id)
    const props = p.payload.order.line_items[0].properties
    expect(props).toMatchObject({ 'Engraving Line 1': 'Hold tight', 'Engraving Line 2': 'in times of need.' })
    expect(props.print_url).toMatch(/\/api\/public\/artwork\//)
    expect(Object.keys(props)).not.toContain('+ Gift note')
    expect(p.issues.find((i: any) => i.code === 'ENGRAVING_TEXT').message).toContain('"Hold tight" / "in times of need."')
    expect(p.issues.find((i: any) => i.code === 'SO_ARTWORK_SMALL').message).toContain('1800×2400px nhỏ hơn mức ShineOn nhận cho SKU SO-9126706 (tối thiểu 2000×3000, chuẩn 2400×4300)')
    expect(p.canPush).toBe(true)
  })

  it('refuses engraving text on a SKU that does not engrave', async () => {
    await setProduct({ apiSku: 'SO-9126699' })
    const o = await makeOrder({ engraving: ['Hold tight'] })
    const p = await previewJson(o.id)
    expect(codes(p.issues)).toContain('ENGRAVING_NOT_SUPPORTED')
    expect(p.canPush).toBe(false)
  })

  it('refuses more engraving lines than the SKU takes, and warns when an engraving SKU has none', async () => {
    await setProduct({ apiSku: 'SO-9126706' })
    const many = await makeOrder({ engraving: ['a', 'b', 'c'] })
    expect(codes((await previewJson(many.id)).issues)).toContain('ENGRAVING_TOO_MANY')
    const none = await makeOrder()
    expect(codes((await previewJson(none.id)).issues)).toContain('ENGRAVING_EMPTY')
  })

  it('lists what each SKU takes when mapping', async () => {
    const body = await (await getSkuMap(await req('http://x/api/fulfillment/shineon/sku-map?q=dog%20tag', adminToken))).json()
    expect(body.supplierSkus.find((s: any) => s.skuName === 'SO-9126706').productName).toContain('khắc 2 dòng · file ≥ 2000×3000 (chuẩn 2400×4300)')
    expect(body.supplierSkus.find((s: any) => s.skuName === 'SO-9126699').productName).toContain('không khắc')
  })
})

describe('ShineOn push', () => {
  it('creates the order on hold, keeps its name, id, total and status, and marks the line exported', async () => {
    const o = await makeOrder()
    const res = await pushFresh(o.id)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ exported: true, push: { status: 'CREATED', supplierOrderCode: 'SHINE-5600001', totalCost: 22.81, shippingFee: 6.91, remoteStatus: 'Tạm giữ' } })
    expect((await pushRow(o.id)).supplierInternalId).toBe('5600001')
    expect(creates()).toHaveLength(1)
    expect(creates()[0].headers.Authorization).toBe(`Bearer ${KEY}`)
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { lines: true } })
    expect(order.pipelineStatus).toBe('EXPORTED')
    expect(order.lines[0].exportedToSupplierId).toBe(SUP)
  })

  it('sends exactly the reviewed body and never makes it ready on its own', async () => {
    const o = await makeOrder()
    const p = await previewJson(o.id)
    await push(o.id, p.payloadHash)
    expect(creates()[0].body).toEqual(p.payload)
    expect(callsTo('POST', /\/ready$/)).toHaveLength(0)
  })

  it('never sends the same order twice', async () => {
    const o = await makeOrder()
    const hash = (await previewJson(o.id)).payloadHash
    await push(o.id, hash)
    const again = await push(o.id, hash)
    expect(again.status).toBe(409)
    expect(creates()).toHaveLength(1)
  })

  it('refuses when the order changed after the preview', async () => {
    const o = await makeOrder()
    const res = await push(o.id, 'stale-hash')
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('PAYLOAD_CHANGED')
    expect(creates()).toHaveLength(0)
  })

  it('links the order ShineOn already holds under this number instead of making a second one', async () => {
    const o = await makeOrder()
    remote.push({
      id: 5599999, name: 'SHINE-5599999', source_id: o.number, store_order_id: o.number, status: 'in_production', test: false, total_price: '30.00', total_shipping: '6.91',
      cancelled_at: null, line_items: [], fulfillments: [],
    })
    const body = await (await pushFresh(o.id)).json()
    expect(body.push).toMatchObject({ status: 'CREATED', supplierOrderCode: 'SHINE-5599999', remoteStatus: 'Đang sản xuất', totalCost: 30 })
    expect(remote).toHaveLength(1)
  })

  it('records a refusal in ShineOn\'s words, leaves the order open, and retries under the same number', async () => {
    const o = await makeOrder()
    handler = c => c.method === 'POST' && c.path === '/v1/orders' ? err(406, 'Address is malformed.') : defaultHandler(c)
    const res = await pushFresh(o.id)
    expect(res.status).toBe(502)
    expect((await res.json()).error).toContain('Address is malformed.')
    expect(await pushRow(o.id)).toMatchObject({ status: 'FAILED', activeKey: null })
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).pipelineStatus).toBe('READY_TO_PRODUCTION')
    handler = defaultHandler
    const p = await previewJson(o.id)
    expect(p.payload.order.source_id).toBe(o.number)
    expect((await push(o.id, p.payloadHash)).status).toBe(200)
  })

  it('on no answer holds the send, and a refresh finds the order that did land', async () => {
    const o = await makeOrder()
    handler = c => {
      if (c.method === 'POST' && c.path === '/v1/orders') { defaultHandler(c); return 'network-error' }
      return defaultHandler(c)
    }
    const res = await pushFresh(o.id)
    expect(res.status).toBe(504)
    expect(await pushRow(o.id)).toMatchObject({ status: 'SENDING' })
    handler = defaultHandler
    const body = await (await refresh(o.id)).json()
    expect(body).toMatchObject({ found: true, push: { status: 'CREATED', supplierOrderCode: 'SHINE-5600001' } })
    expect(callsTo('GET', '/v1/orders')[0].query.get('source_ids')).toBe(o.number)
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).pipelineStatus).toBe('EXPORTED')
  })

  it('frees the order once ShineOn still has nothing after the grace time', async () => {
    const o = await makeOrder()
    handler = c => {
      if (c.method === 'POST' && c.path === '/v1/orders') return 'network-error'
      if (c.method === 'GET' && c.path === '/v1/orders') return { status: 200, json: { orders: [] } }
      return defaultHandler(c)
    }
    await pushFresh(o.id)
    await prisma.supplierOrderPush.updateMany({ where: { orderId: o.id }, data: { pushedAt: new Date(Date.now() - 10 * 60_000) } })
    const body = await (await refresh(o.id)).json()
    expect(body).toMatchObject({ found: false, push: { status: 'FAILED' } })
  })

  it('treats a 5xx as no answer, not as a refusal', async () => {
    const o = await makeOrder()
    handler = c => c.method === 'POST' && c.path === '/v1/orders' ? err(502, 'Bad gateway') : defaultHandler(c)
    expect((await pushFresh(o.id)).status).toBe(504)
    expect((await pushRow(o.id)).status).toBe('SENDING')
  })
})

describe('ShineOn release', () => {
  it('takes the order off hold once confirmed, and logs who did it', async () => {
    const o = await makeOrder()
    await pushFresh(o.id)
    expect((await release(o.id, {})).status).toBe(400)
    const res = await release(o.id)
    expect(res.status).toBe(200)
    expect((await res.json()).push).toMatchObject({ remoteStatus: 'Chờ thanh toán' })
    expect(callsTo('POST', /\/ready$/)[0].path).toBe('/v1/orders/5600001/ready')
  })

  it('refuses an order that is not on hold any more, and sends nothing', async () => {
    const o = await makeOrder()
    await pushFresh(o.id)
    remote[0].status = 'in_production'
    const res = await release(o.id)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('NOT_ON_HOLD')
    expect(callsTo('POST', /\/ready$/)).toHaveLength(0)
    expect((await pushRow(o.id)).remoteStatus).toBe('Đang sản xuất')
  })
})

describe('ShineOn tracking', () => {
  async function sent(lines = 1) {
    const o = await makeOrder({ lines })
    await pushFresh(o.id)
    return { ...o, remote: remote[remote.length - 1] }
  }
  const shipments = (orderId: string) => prisma.shipment.findMany({ where: { orderId }, orderBy: { lineKey: 'asc' } })

  it('reads no tracking while the order is on hold, and counts it on the settings card', async () => {
    const o = await sent()
    o.remote.fulfillments = [{ tracking_number: 'EARLY', tracking_company: 'USPS' }]
    const body = await (await refresh(o.id)).json()
    expect(body).toMatchObject({ found: true, shipments: 0, push: { remoteStatus: 'Tạm giữ' } })
    expect(await shipments(o.id)).toHaveLength(0)
    expect((await (await getSettingsRoute(await req(SETTINGS, adminToken))).json()).onHoldOrders).toBeGreaterThanOrEqual(1)
  })

  it('writes the one order number on the line, where Auto Fulfilled takes it from', async () => {
    const o = await sent()
    o.remote.status = 'shipped'
    o.remote.fulfillments = [{ tracking_number: '9400111', tracking_company: 'USPS' }]
    expect(await (await refresh(o.id)).json()).toMatchObject({ shipments: 1, push: { remoteStatus: 'Đã gửi hàng' } })
    expect(await shipments(o.id)).toEqual([expect.objectContaining({ lineKey: `${o.number}_1`, trackingNumber: '9400111', carrier: 'USPS', supplierId: SUP })])
    const rows = await pushedShipmentRows(storeId)
    expect(rows.get(o.number)).toEqual([{ lineKey: `${o.number}_1`, tracking: '9400111' }])
  })

  it('gives each line the number of its own line item', async () => {
    const o = await sent(2)
    o.remote.status = 'shipped'
    o.remote.line_items[0].tracking_number = 'A-1'
    o.remote.line_items[0].tracking_company = 'UPS'
    o.remote.line_items[1].tracking_number = 'B-2'
    o.remote.line_items[1].tracking_company = 'USPS'
    expect((await (await refresh(o.id)).json()).shipments).toBe(2)
    expect((await shipments(o.id)).map(s => [s.lineKey, s.trackingNumber, s.carrier])).toEqual([[`${o.number}_1`, 'A-1', 'UPS'], [`${o.number}_2`, 'B-2', 'USPS']])
  })

  it('gives each line the parcel that names it, with the carrier read from its code', async () => {
    const o = await sent(2)
    o.remote.status = 'shipped'
    o.remote.fulfillments = [
      { tracking_number: 'GM-2', carrier_code: 'dhl_global_mail', line_items: [{ id: `${o.number}_2`, quantity: 1 }] },
      { tracking_number: 'US-1', carrier_code: 'usps', line_items: [{ id: `${o.number}_1`, quantity: 1 }] },
    ]
    expect((await (await refresh(o.id)).json()).shipments).toBe(2)
    expect((await shipments(o.id)).map(s => [s.lineKey, s.trackingNumber, s.carrier])).toEqual([[`${o.number}_1`, 'US-1', 'USPS'], [`${o.number}_2`, 'GM-2', 'DHL eCommerce']])
  })

  it('places no line when two order-level numbers cannot be told apart, and says so', async () => {
    const o = await sent(2)
    o.remote.status = 'shipped'
    o.remote.fulfillments = [{ tracking_number: 'N1', tracking_company: 'USPS' }, { tracking_number: 'N2', tracking_company: 'USPS' }]
    const body = await (await refresh(o.id)).json()
    expect(body.shipments).toBe(0)
    expect(body.push.error).toContain('nhập tay')
  })

  it('reports an order cancelled on ShineOn and writes no tracking', async () => {
    const o = await sent()
    o.remote.status = 'cancelled'
    o.remote.fulfillments = [{ tracking_number: 'X', tracking_company: 'USPS' }]
    const body = await (await refresh(o.id)).json()
    expect(body.push).toMatchObject({ status: 'CREATED', remoteStatus: 'Đã huỷ' })
    expect(body.push.error).toContain('bấm Huỷ')
    expect(await shipments(o.id)).toHaveLength(0)
  })

  it('syncs every open push, and one failure does not stop the next', async () => {
    const a = await sent()
    const b = await sent()
    a.remote.status = 'shipped'
    b.remote.status = 'shipped'
    b.remote.fulfillments = [{ tracking_number: 'B-TRACK', tracking_company: 'USPS' }]
    handler = c => c.path === `/v1/orders/${a.remote.id}` ? 'network-error' : defaultHandler(c)
    expect(await syncShineonTracking()).toMatchObject({ found: 1, shipments: 1 })
    expect((await shipments(b.id))[0].trackingNumber).toBe('B-TRACK')
  })

  it('is part of the supplier tracking run, and skips quietly without a token', async () => {
    await clearSettings()
    const all = await syncApiSupplierTracking()
    expect(all.find(r => r.name === 'ShineOn')).toMatchObject({ skipped: 'no ShineOn key' })
    expect(calls).toHaveLength(0)
  })

  it('a shipment notification with the right key refreshes that order from ShineOn, not from its body', async () => {
    const o = await sent()
    o.remote.status = 'shipped'
    o.remote.fulfillments = [{ tracking_number: 'REAL-1', tracking_company: 'USPS' }]
    await prisma.supplierOrderPush.updateMany({ where: { orderId: o.id }, data: { lastSyncedAt: new Date(Date.now() - 5 * 60_000) } })
    const fake = { order: { store_order_id: o.number, line_items: [{ store_line_item_id: `${o.number}_1`, tracking_number: 'FAKE', tracking_company: 'X' }] } }
    expect((await notify(fake, 'wrong-key')).status).toBe(401)
    const res = await notify(fake)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, found: true, shipments: 1 })
    expect((await shipments(o.id))[0].trackingNumber).toBe('REAL-1')
  })

  it('a notification for an order the tool never sent is ignored', async () => {
    expect(await (await notify({ order: { store_order_id: 'NOPE-1' } })).json()).toMatchObject({ ok: true, ignored: 'unknown order' })
    expect(calls).toHaveLength(0)
  })
})

describe('ShineOn cancel', () => {
  it('cancels an order on hold and puts the order back in the queue', async () => {
    const o = await makeOrder()
    await pushFresh(o.id)
    const body = await (await cancel(o.id)).json()
    expect(body).toMatchObject({ exportReverted: true, push: { status: 'CANCELLED' } })
    expect(callsTo('POST', /\/cancel$/)[0].path).toBe('/v1/orders/5600001/cancel')
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id }, include: { lines: true } })
    expect(order.pipelineStatus).toBe('READY_TO_PRODUCTION')
    expect(order.lines[0].exportedAt).toBeNull()
  })

  it('keeps the push when the order is already in production', async () => {
    const o = await makeOrder()
    await pushFresh(o.id)
    remote[0].status = 'in_production'
    const res = await cancel(o.id)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain('cannot be cancelled')
    expect((await pushRow(o.id)).status).toBe('CREATED')
  })

  it('closes the push without another call when ShineOn already cancelled it', async () => {
    const o = await makeOrder()
    await pushFresh(o.id)
    remote[0].status = 'cancelled'
    expect((await cancel(o.id)).status).toBe(200)
    expect(callsTo('POST', /\/cancel$/)).toHaveLength(0)
  })

  it('sends the order again under a new number, and new line references, after a cancel', async () => {
    const o = await makeOrder()
    await pushFresh(o.id)
    await cancel(o.id)
    const p = await previewJson(o.id)
    expect(p.payload.order.source_id).toBe(`${o.number}-R2`)
    expect(p.payload.order.line_items[0].store_line_item_id).toBe(`${o.number}_1-R2`)
    expect(p.canPush).toBe(true)
  })
})

describe('ShineOn settings', () => {
  const put = async (token: string, body: unknown) => putSettingsRoute(await req(SETTINGS, token, send('PUT', body)))
  const get = async () => (await getSettingsRoute(await req(SETTINGS, adminToken))).json()
  const check = async () => postSettingsTest(await req(`${SETTINGS}/test`, adminToken, send('POST', {})))

  it('shows the token only masked, with the shipment hook address', async () => {
    const view = await get()
    expect(view).toMatchObject({ hasApiKey: true, shippingMethod: null, readyOnCreate: false, webhookUrl: `${APP_URL}/api/public/shineon/shipment` })
    expect(view.skus).toEqual([{ sku: SKU, shineonSku: SO_SKU, requiresDesign: true }])
    expect(JSON.stringify(view)).not.toContain(KEY)
  })

  it('only a superadmin saves', async () => {
    expect((await put(adminToken, { apiKey: 'other' })).status).toBe(403)
    expect((await getShineonSettings()).apiKey).toBe(KEY)
  })

  it('keeps the stored token when the field is left blank, and checks the method and the hold switch', async () => {
    expect((await put(superToken, { apiKey: '', shippingMethod: 'Standard-US', readyOnCreate: true })).status).toBe(200)
    expect(await getShineonSettings()).toMatchObject({ apiKey: KEY, shippingMethod: 'standard-us', readyOnCreate: true })
    expect((await put(superToken, { shippingMethod: 'fast ship' })).status).toBe(400)
    expect((await put(superToken, { readyOnCreate: 'yes' })).status).toBe(400)
    expect((await put(superToken, { shippingMethod: '', readyOnCreate: false })).status).toBe(200)
    expect(await getShineonSettings()).toMatchObject({ apiKey: KEY, shippingMethod: null, readyOnCreate: false })
    expect((await put(superToken, { apiKey: null })).status).toBe(200)
    expect((await getShineonSettings()).apiKey).toBeNull()
  })

  it('tests the token: who it belongs to and the SKUs the tool sends, and creates nothing', async () => {
    const res = await check()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true, account: 'Luong Store', problems: [],
      skus: [{ shineonSku: SO_SKU, title: 'Love Knot Necklace · Standard Box', baseCost: 15, error: null }],
    })
    expect(creates()).toHaveLength(0)
  })

  it('reports a wrong token without repeating it', async () => {
    await setting(SHINEON_KEYS.apiKey, 'wrong-token-value-000000')
    const res = await check()
    expect(res.status).toBe(502)
    const text = JSON.stringify(await res.json())
    expect(text).toContain('Unauthenticated.')
    expect(text).not.toContain('wrong-token-value-000000')
  })

  it('lists the account SKUs, filtered, with a guess for each tool SKU', async () => {
    await setProduct({ apiSku: null })
    const res = await getSkuMap(await req('http://x/api/fulfillment/shineon/sku-map?q=viking', adminToken))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.total).toBe(4)
    expect(body.supplierSkus.map((s: any) => s.skuName)).toEqual([SO_SKU])
    expect(body.products).toEqual([expect.objectContaining({ sku: SKU, apiSku: null })])
    expect(creates()).toHaveLength(0)
  })
})

describe('ShineOn in the supplier handoff', () => {
  it('stays on CSV until the token is saved, then goes by API only', async () => {
    const o = await makeOrder()
    await clearSettings()
    expect(await handoffStateFor(o.id)).toMatchObject({ mode: 'CSV', apiOpenKind: null })
    await saveKey()
    expect(await handoffStateFor(o.id)).toMatchObject({ mode: 'API', apiKind: 'shineon', apiName: 'ShineOn', apiOpenKind: 'shineon' })
    await expect(handoffOrderCsv(o.id, null)).rejects.toMatchObject({ code: 'SHINEON_API_ONLY' })
  })
})

describe('what ShineOn really charged becomes the cost of the lines', () => {
  const lineCosts = async (orderId: string) =>
    (await prisma.orderLine.findMany({ where: { orderId }, orderBy: { linePosition: 'asc' } })).map(l => l.manualBaseCost)

  it('the send writes the order total (goods, shipping, tax) on the line', async () => {
    const o = await makeOrder()
    expect((await pushFresh(o.id)).status).toBe(200)
    expect(await lineCosts(o.id)).toEqual([22.81])
  })

  it('an order ShineOn cancelled charges nothing new', async () => {
    const o = await makeOrder()
    await pushFresh(o.id)
    await prisma.orderLine.updateMany({ where: { orderId: o.id }, data: { manualBaseCost: null } })
    const r = remote[remote.length - 1]
    r.status = 'cancelled'
    r.total_price = '99.99'
    await refresh(o.id)
    expect(await lineCosts(o.id)).toEqual([null])
  })
})
