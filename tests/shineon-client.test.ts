import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  ShineonError, createOrder, engravingLinesOf, findSku, skuOf, skuSpecOf, getOrder, isCancelledLabel, isOnHoldLabel, isShineonSupplier, listSkus, mayCarryTracking, orderOf,
  remoteStatusOf, shippingMethodOf, trackingByLine,
} from '@/lib/shineon'
import { isShipmentWebhookKey, sentLineRefs, shipmentWebhookKey, storeLineItemIdOf } from '@/lib/repos/shineon-push'

const reply = (status: number, json: unknown) => vi.fn(async () => new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } }))

afterEach(() => { vi.unstubAllGlobals() })

describe('ShineOn client helpers', () => {
  it('knows the supplier by code or API type, whatever the case', () => {
    expect(isShineonSupplier({ code: 'shineon' })).toBe(true)
    expect(isShineonSupplier({ code: 'ShineOn' })).toBe(true)
    expect(isShineonSupplier({ code: 'other', apiType: 'SHINEON' })).toBe(true)
    expect(isShineonSupplier({ code: 'lenful' })).toBe(false)
  })

  it('names the status in Vietnamese and marks a test order', () => {
    expect(remoteStatusOf({ status: 'on_hold', test: false })).toBe('Tạm giữ')
    expect(remoteStatusOf({ status: 'awaiting_payment', test: true })).toBe('Chờ thanh toán · Đơn test')
    expect(remoteStatusOf({ status: 'newstate', test: false })).toBe('newstate')
    expect(isOnHoldLabel('Tạm giữ · Đơn test')).toBe(true)
    expect(isCancelledLabel('Đã huỷ')).toBe(true)
    expect(isCancelledLabel('Đang sản xuất')).toBe(false)
  })

  it('reads tracking only once the order is in production or shipped', () => {
    expect(mayCarryTracking({ status: 'on_hold', cancelledAt: null })).toBe(false)
    expect(mayCarryTracking({ status: 'in_production', cancelledAt: null })).toBe(true)
    expect(mayCarryTracking({ status: 'shipped', cancelledAt: '2026-12-18T00:00:00Z' })).toBe(false)
  })

  it('takes a shipping slug, lower-cased, and nothing else', () => {
    expect(shippingMethodOf(' Standard-US ')).toBe('standard-us')
    expect(shippingMethodOf('international')).toBe('international')
    expect(shippingMethodOf('fast ship')).toBeNull()
    expect(shippingMethodOf('')).toBeNull()
  })

  it('reads money given as a string or a number', () => {
    const o = orderOf({ id: 5594999, name: 'SHINE-5594999', status: 'in_production', total_price: '21.91', total_shipping: 6.91, test: false, line_items: [], fulfillments: [] })
    expect(o).toMatchObject({ id: '5594999', name: 'SHINE-5594999', total: 21.91, shipping: 6.91, test: false })
  })

  it('reads the order as the live API answers it (12/18/2026, SHINE-5596347)', () => {
    const o = orderOf({
      id: 5586347, name: 'SHINE-5596347', status: 'in_production', store_order_id: 'LIT9354', source_id: 'LIT9354', url: 'https://app.shineon.com/orders/5596347',
      subtotal_price: 16.5, total_shipping: '0.00', total_price: 23.41, total_tax: '0.00', test: false, cancelled_at: null,
      line_items: [
        { id: 8100359, store_line_item_id: 'LIT9354_1', sku: 'SO-9126706', quantity: 1, price: 13.5, properties: { 'Engraving Line 1': 'Hold tight' } },
        { id: 8100360, title: 'Engraving', quantity: 1, price: 3 },
      ],
      fulfillments: [{ id: 5515176, carrier_code: 'dhl_global_mail', tracking_number: 'GM123', tracking_url: null, line_items: [{ id: 'LIT9354_1', quantity: 1 }] }],
    })!
    expect(o).toMatchObject({ id: '5586347', url: 'https://app.shineon.com/orders/5596347', total: 23.41, shipping: 6.91 })
    expect(o.fulfillments).toEqual([{ number: 'GM123', company: 'DHL eCommerce', lineIds: ['LIT9354_1'] }])
    expect(o.lines[1]).toMatchObject({ storeLineItemId: null, sku: null })
  })

  it('names the order line our reference was sent under, with the re-send suffix', () => {
    expect(storeLineItemIdOf('LIT9001_1', 'LIT9001', 'LIT9001')).toBe('LIT9001_1')
    expect(storeLineItemIdOf('LIT9001_2', 'LIT9001', 'LIT9001-R2')).toBe('LIT9001_2-R2')
  })

  it('maps our lines to the references they were sent under', () => {
    const push = {
      prevExportJson: JSON.stringify({ lineIds: ['a', 'b'], shopifyLineIds: ['s1', 's2'] }),
      requestJson: JSON.stringify({ order: { line_items: [{ store_line_item_id: 'X_1' }, { store_line_item_id: 'X_2' }] } }),
    }
    expect(Array.from(sentLineRefs(push).entries())).toEqual([['s1', 'X_1'], ['s2', 'X_2']])
  })
})

describe('engraving and SKU spec', () => {
  it('reads the engraving lines in order and drops empty ones and other attributes', () => {
    const attrs = JSON.stringify([
      { key: 'Engraving Line 2', value: ' in times of need. ' }, { key: '+ Gift note', value: 'hi' }, { key: 'Engraving Line 1', value: 'Hold tight' },
      { key: 'engraving line 3', value: '' }, { key: '_product_url', value: 'https://x' },
    ])
    expect(engravingLinesOf(attrs)).toEqual([{ key: 'Engraving Line 1', value: 'Hold tight' }, { key: 'Engraving Line 2', value: 'in times of need.' }])
    expect(engravingLinesOf(null)).toEqual([])
    expect(engravingLinesOf('not json')).toEqual([])
  })

  it('reads the engraving count and artwork size of a SKU', () => {
    const s = skuOf({ sku: 'SO-1', product_id: 99, base_cost: '16.50', properties: { engravings: '2' }, artwork: { upload_min_width: '1000', upload_min_height: '1800', optimized_width: 1400, optimized_height: 2500, mask_src_url: 'https://cdn/x.png' } })!
    expect(s).toMatchObject({ productId: '99', engravings: 2, artwork: { minWidth: 1000, minHeight: 1800, width: 1400, height: 2500, maskUrl: 'https://cdn/x.png' } })
    expect(skuSpecOf(s)).toBe('khắc 2 dòng · file ≥ 1000×1800 (chuẩn 1400×2500)')
    expect(skuSpecOf(skuOf({ sku: 'SO-2' })!)).toBeNull()
    expect(skuSpecOf(skuOf({ sku: 'SO-3', properties: { engravings: '0' } })!)).toBe('không khắc')
  })
})

describe('trackingByLine', () => {
  const t = (number: string, company = 'USPS', lineIds: string[] = []) => ({ number, company, lineIds })

  it('gives each line the parcel that names it', () => {
    const r = trackingByLine({ lines: [], fulfillments: [t('P1', 'DHL eCommerce', ['A_1']), t('P2', 'USPS', ['A_2'])] })
    expect(r.byLine.get('A_1')).toEqual({ number: 'P1', company: 'DHL eCommerce' })
    expect(r.byLine.get('A_2')).toEqual({ number: 'P2', company: 'USPS' })
    expect(r.single).toBeNull()
  })

  it('places no number on a line two parcels name with different numbers', () => {
    const r = trackingByLine({ lines: [], fulfillments: [t('P1', 'USPS', ['A_1']), t('P2', 'USPS', ['A_1'])] })
    expect(r.byLine.has('A_1')).toBe(false)
  })

  it('gives each line its own number when ShineOn lists one per line item', () => {
    const r = trackingByLine({ lines: [{ id: '1', storeLineItemId: 'A_1', sku: 'SO-1', quantity: 1, tracking: { number: 'N1', company: 'USPS' } }, { id: '2', storeLineItemId: 'A_2', sku: 'SO-2', quantity: 1, tracking: { number: 'N2', company: 'USPS' } }], fulfillments: [] })
    expect(r.byLine.get('A_2')).toEqual({ number: 'N2', company: 'USPS' })
    expect(r.single).toBeNull()
    expect(r.numbers).toEqual(['N1', 'N2'])
  })

  it('takes one order-level number for every line', () => {
    const r = trackingByLine({ lines: [], fulfillments: [t('ONLY', 'DHL')] })
    expect(r.single).toEqual(t('ONLY', 'DHL'))
  })

  it('places no line when the order has two numbers and no per-line ones', () => {
    const r = trackingByLine({ lines: [], fulfillments: [t('N1'), t('N2')] })
    expect(r.single).toBeNull()
    expect(r.byLine.size).toBe(0)
  })
})

describe('ShineOn requests', () => {
  it('sends the token as a Bearer header and reads the created order', async () => {
    const fetchMock = reply(200, { order: { id: 77, name: 'SHINE-77', status: 'on_hold', total_price: 18.5, line_items: [], fulfillments: [] } })
    vi.stubGlobal('fetch', fetchMock)
    const r = await createOrder('tok_123', '{"order":{}}')
    expect(r.order).toMatchObject({ id: '77', name: 'SHINE-77', status: 'on_hold' })
    const [url, init] = (fetchMock.mock.calls as any[])[0]
    expect(String(url)).toBe('https://api.shineon.com/v1/orders')
    expect(init.headers.Authorization).toBe('Bearer tok_123')
  })

  it('reads a 406 "already exists" as a duplicate, not a refusal', async () => {
    vi.stubGlobal('fetch', reply(406, { error: 'Order already exists.' }))
    expect(await createOrder('tok', '{}')).toMatchObject({ order: null, duplicate: true })
  })

  it('throws other refusals with ShineOn\'s own words, and a 5xx as an unknown outcome', async () => {
    vi.stubGlobal('fetch', reply(406, { error: 'Print URL is missing.' }))
    await expect(createOrder('tok', '{}')).rejects.toMatchObject({ status: 406, message: 'Print URL is missing.', unknownOutcome: false })
    vi.stubGlobal('fetch', reply(503, { error: 'Down' }))
    await expect(createOrder('tok', '{}')).rejects.toMatchObject({ unknownOutcome: true })
  })

  it('says a refused token is the token', async () => {
    vi.stubGlobal('fetch', reply(401, { error: 'Unauthenticated.' }))
    const e = await getOrder('tok', '1').catch(x => x)
    expect(e).toBeInstanceOf(ShineonError)
    expect(e.message).toContain('API token')
  })

  it('gives null for an order ShineOn does not have', async () => {
    vi.stubGlobal('fetch', reply(404, { error: 'Not Found.' }))
    expect(await getOrder('tok', '1')).toBeNull()
  })

  it('finds a SKU in the full list when the by-id path does not know the code', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input)
      if (url.includes('/v1/skus/')) return new Response(JSON.stringify({ error: 'Not Found.' }), { status: 404 })
      return new Response(JSON.stringify({ skus: [{ sku: 'SO-17393696', title: 'Viking Dad', base_cost: '15.00' }] }), { status: 200 })
    }))
    expect(await findSku('tok', 'SO-17393696')).toMatchObject({ sku: 'SO-17393696', baseCost: 15 })
    expect(await findSku('tok', 'SO-1')).toBeNull()
  })

  it('reads every page of a paged SKU list', async () => {
    const fetchMock = vi.fn(async (input: any) => {
      const page = new URL(String(input)).searchParams.get('page') ?? '1'
      return new Response(JSON.stringify({ skus: [{ sku: `SO-${page}` }], meta: { last_page: 2 } }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    expect((await listSkus('tok')).map(s => s.sku)).toEqual(['SO-1', 'SO-2'])
  })
})

describe('shipment notification key', () => {
  it('is fixed by the server secret and checked in constant time', () => {
    const before = process.env.AUTH_SECRET
    process.env.AUTH_SECRET = 'test-secret-that-is-long-enough-32chars'
    const key = shipmentWebhookKey()
    expect(key).toMatch(/^[0-9a-f]{32}$/)
    expect(isShipmentWebhookKey(key)).toBe(true)
    expect(isShipmentWebhookKey('nope')).toBe(false)
    expect(isShipmentWebhookKey(null)).toBe(false)
    if (before === undefined) delete process.env.AUTH_SECRET
    else process.env.AUTH_SECRET = before
  })
})
