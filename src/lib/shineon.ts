import { assertSafeExternalUrl } from '@/lib/safe-url'

const BASE_URL = 'https://api.shineon.com'
const HOST = 'api.shineon.com'
const DEFAULT_TIMEOUT_MS = 30_000
const CREATE_TIMEOUT_MS = 60_000
const ORDER_PAGE_LIMIT = 250
const MAX_SKU_PAGES = 20

export const SHINEON_SUPPLIER_KEY = 'shineon'

export function isShineonSupplier(s: { code?: string | null; apiType?: string | null } | null | undefined): boolean {
  if (!s) return false
  return (s.code ?? '').trim().toLowerCase() === SHINEON_SUPPLIER_KEY || (s.apiType ?? '').trim().toLowerCase() === SHINEON_SUPPLIER_KEY
}

export class ShineonError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown = null,
    // No clear answer came back (timeout, network, 5xx, unreadable body): the request may still have been processed.
    readonly unknownOutcome = false,
  ) {
    super(message)
    this.name = 'ShineonError'
  }
}

export type ShineonAddress = {
  name: string; address1: string; address2?: string; city: string; province_code?: string
  zip: string; country_code: string; phone?: string
}
/** `properties` carries `print_url` and the engraving text as ShineOn names it ("Engraving Line 1", "Engraving Line 2"…). */
export type ShineonLineItem = { store_line_item_id: string; sku: string; quantity: number; properties?: Record<string, string> }
export type ShineonOrderPayload = {
  order: {
    source_id: string; store_order_id: string; shipment_notification_url: string; shipping_method?: string
    /** 0 = on_hold (nothing is invoiced until it is made ready), 1 = awaiting_payment. */
    ready: 0 | 1
    line_items: ShineonLineItem[]; shipping_address: ShineonAddress
  }
}

export type ShineonTracking = { number: string; company: string | null }
/** A parcel; `lineIds` are the store_line_item_id of the lines it carries (ShineOn names them in `fulfillments[].line_items[].id`). */
export type ShineonFulfillment = ShineonTracking & { lineIds: string[] }
export type ShineonLine = { id: string | null; storeLineItemId: string | null; sku: string | null; quantity: number | null; tracking: ShineonTracking | null }
export type ShineonOrder = {
  /** The API's own id (5586347), not the number the dashboard shows (SHINE-5596347, /orders/5596347). */
  id: string; name: string | null; sourceId: string | null; storeOrderId: string | null; status: string | null; onHoldReason: string | null
  /**
   * `total_price`: goods, engraving and shipping. ShineOn's sales tax is added on its invoice only: `total_tax` reads "0.00" on every
   * order (checked 12/18/2026 on 10 orders, paid and shipped ones too) and the public API has no invoice route.
   */
  total: number | null; shipping: number | null; test: boolean; cancelledAt: string | null; createdAt: string | null; url: string | null
  lines: ShineonLine[]; fulfillments: ShineonFulfillment[]
}
export type ShineonArtwork = { minWidth: number | null; minHeight: number | null; width: number | null; height: number | null; maskUrl: string | null }
export type ShineonSku = {
  sku: string; title: string | null; productTitle: string | null; variantTitle: string | null; baseCost: number | null; productId: string | null
  /** How many engraving lines the SKU takes; 0 = none, null = ShineOn did not say. */
  engravings: number | null
  artwork: ShineonArtwork | null
}

const STATUS_LABELS: Record<string, string> = {
  on_hold: 'Tạm giữ', awaiting_payment: 'Chờ thanh toán', in_production: 'Đang sản xuất', shipped: 'Đã gửi hàng', cancelled: 'Đã huỷ',
}

export const SHINEON_HOLD_LABEL = STATUS_LABELS.on_hold

/** "Tạm giữ", with "· Đơn test" for an order ShineOn marks as a test. */
export function remoteStatusOf(o: Pick<ShineonOrder, 'status' | 'test'>): string | null {
  const status = o.status ? STATUS_LABELS[o.status] ?? o.status : null
  return [status, o.test ? 'Đơn test' : null].filter(Boolean).join(' · ') || null
}

export const isCancelled = (o: Pick<ShineonOrder, 'status' | 'cancelledAt'>) => o.status === 'cancelled' || !!o.cancelledAt
export const isOnHold = (o: Pick<ShineonOrder, 'status'>) => o.status === 'on_hold'

/** The same, read back from the label remoteStatusOf stored on a push. */
export const isCancelledLabel = (label: string | null | undefined) => !!label && label.split(' · ')[0] === STATUS_LABELS.cancelled
export const isOnHoldLabel = (label: string | null | undefined) => !!label && label.split(' · ')[0] === SHINEON_HOLD_LABEL

/** A number is read once the order is made: a cancelled order's must never reach the shopper. */
export const mayCarryTracking = (o: Pick<ShineonOrder, 'status' | 'cancelledAt'>) => !isCancelled(o) && (o.status === 'in_production' || o.status === 'shipped')

function str(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

function num(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

const list = (v: unknown): any[] => (Array.isArray(v) ? v : [])

const CARRIERS: Record<string, string> = { dhl_global_mail: 'DHL eCommerce', dhl: 'DHL', usps: 'USPS', ups: 'UPS', fedex: 'FedEx', ups_mail_innovations: 'UPS Mail Innovations' }

function trackingOf(o: any): ShineonTracking | null {
  const number = str(o?.tracking_number)
  const code = str(o?.carrier_code)
  return number ? { number, company: str(o?.tracking_company) ?? (code ? CARRIERS[code.toLowerCase()] ?? code : null) } : null
}

/** `total_shipping` reads "0.00" on most orders while `total_price` holds the shipping: it is the total less the goods then. */
function shippingOf(o: any): number | null {
  const own = num(o?.total_shipping)
  if (own) return own
  const total = num(o?.total_price)
  const goods = num(o?.subtotal_price)
  return total !== null && goods !== null && total >= goods ? Math.round((total - goods) * 100) / 100 : own
}

export function orderOf(o: any): ShineonOrder | null {
  const id = str(o?.id)
  if (!id) return null
  return {
    id, name: str(o?.name), sourceId: str(o?.source_id), storeOrderId: str(o?.store_order_id), status: str(o?.status), onHoldReason: str(o?.on_hold_reason),
    total: num(o?.total_price), shipping: shippingOf(o), test: o?.test === true || o?.test === 1 || o?.test === '1',
    cancelledAt: str(o?.cancelled_at), createdAt: str(o?.created_at), url: str(o?.url),
    lines: list(o?.line_items).map(l => ({ id: str(l?.id), storeLineItemId: str(l?.store_line_item_id), sku: str(l?.sku), quantity: num(l?.quantity), tracking: trackingOf(l) })),
    fulfillments: list(o?.fulfillments).flatMap(f => {
      const t = trackingOf(f)
      return t ? [{ ...t, lineIds: list(f?.line_items).map(li => str(li?.id)).filter((x): x is string => !!x) }] : []
    }),
  }
}

function artworkOf(a: any): ShineonArtwork | null {
  if (!a || typeof a !== 'object') return null
  const art = { minWidth: num(a.upload_min_width), minHeight: num(a.upload_min_height), width: num(a.optimized_width), height: num(a.optimized_height), maskUrl: str(a.mask_src_url) }
  return Object.values(art).some(v => v !== null) ? art : null
}

export function skuOf(s: any): ShineonSku | null {
  const sku = str(s?.sku)
  if (!sku) return null
  return {
    sku, title: str(s?.title), productTitle: str(s?.product_title), variantTitle: str(s?.variant_title), baseCost: num(s?.base_cost), productId: str(s?.product_id),
    engravings: num(s?.properties?.engravings), artwork: artworkOf(s?.artwork),
  }
}

/** "khắc 2 dòng · file ≥ 1000×1800 (chuẩn 1400×2500)": what a SKU takes, for the SKU list and the connection check. */
export function skuSpecOf(s: Pick<ShineonSku, 'engravings' | 'artwork'>): string | null {
  const a = s.artwork
  const min = a?.minWidth && a?.minHeight ? `file ≥ ${a.minWidth}×${a.minHeight}` : null
  const best = a?.width && a?.height ? `chuẩn ${a.width}×${a.height}` : null
  const file = min && best ? `${min} (${best})` : min ?? best
  const engrave = s.engravings === null ? null : s.engravings > 0 ? `khắc ${s.engravings} dòng` : 'không khắc'
  return [engrave, file].filter(Boolean).join(' · ') || null
}

const ENGRAVING_KEY = /^\s*engraving\s*line\s*(\d+)\s*$/i

/** The engraving text the shopper typed, from the line's Shopify attributes, as ShineOn's "Engraving Line N" in order. Empty lines are left out. */
export function engravingLinesOf(customAttributesJson: string | null | undefined): Array<{ key: string; value: string }> {
  let attrs: unknown
  try { attrs = customAttributesJson ? JSON.parse(customAttributesJson) : [] } catch { return [] }
  const out: Array<{ n: number; value: string }> = []
  for (const a of list(attrs)) {
    const m = typeof a?.key === 'string' ? a.key.match(ENGRAVING_KEY) : null
    const value = typeof a?.value === 'string' ? a.value.trim() : ''
    if (m && value) out.push({ n: Number(m[1]), value })
  }
  return out.sort((a, b) => a.n - b.n).map(e => ({ key: `Engraving Line ${e.n}`, value: e.value }))
}

async function exchange(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; text: string; json: any; headers: Headers | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let status = 0
  let text = ''
  let headers: Headers | null = null
  try {
    const res = await fetch(assertSafeExternalUrl(url, { allowedHosts: [HOST] }), { ...init, signal: controller.signal, cache: 'no-store', redirect: 'error' })
    status = res.status
    headers = res.headers
    text = await res.text()
  } catch (e: any) {
    const timedOut = e?.name === 'AbortError' || controller.signal.aborted
    throw new ShineonError(
      timedOut ? `ShineOn không phản hồi sau ${Math.round(timeoutMs / 1000)}s` : `Không kết nối được ShineOn: ${e?.message ?? e}`,
      0, null, true,
    )
  } finally {
    clearTimeout(timer)
  }
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { status, text, json, headers }
}

/** Every refusal is { error: "..." }; a 422 may also list field errors as { errors: { field: [messages] } }. */
function refusalMessage(status: number, json: any, text: string, headers: Headers | null): string {
  const said = str(json?.error) ?? str(json?.message)
  const fields = json?.errors && typeof json.errors === 'object' && !Array.isArray(json.errors)
    ? Object.entries(json.errors).map(([k, v]) => `${k}: ${list(v).map(String).join(', ') || String(v)}`)
    : list(json?.errors).map(String)
  if (status === 401) return `ShineOn không nhận API token (${said ?? 'HTTP 401'}) — lấy token mới ở app.shineon.com › API Configuration`
  if (status === 429) return `ShineOn đang giới hạn số lần gọi — thử lại sau ${headers?.get('retry-after') ?? '60'} giây`
  if (fields.length > 0) return `${said ? `${said}: ` : ''}${fields.join('; ')}`
  if (said) return said
  return text.trim() && !text.trim().startsWith('<') ? text.trim().slice(0, 500) : `ShineOn trả về HTTP ${status}`
}

type RequestOptions = { query?: Record<string, string>; body?: string; timeoutMs?: number }

async function request(method: 'GET' | 'POST', path: string, apiKey: string, opts: RequestOptions = {}): Promise<any> {
  const q = opts.query ? `?${new URLSearchParams(opts.query)}` : ''
  const { status, text, json, headers } = await exchange(`${BASE_URL}${path}${q}`, {
    method,
    headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}`, ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body,
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const detail = json ?? text.slice(0, 2000)
  if (status >= 500) throw new ShineonError(refusalMessage(status, json, text, headers), status, detail, true)
  if (status < 200 || status >= 300) throw new ShineonError(refusalMessage(status, json, text, headers), status, detail)
  if (!json || typeof json !== 'object') throw new ShineonError('ShineOn trả về dữ liệu không đọc được', status, detail, true)
  return json
}

/** Who the token belongs to, as ShineOn names it; proves the token without touching an order. */
export async function whoami(apiKey: string): Promise<string | null> {
  const json = await request('GET', '/v1/whoami', apiKey)
  const who = json?.user ?? json?.data ?? json
  return str(who?.name) ?? str(who?.email) ?? str(who?.store_name) ?? str(who?.id)
}

/** Every SKU the account can order. The list may come in pages (Laravel `meta.last_page`); a single list has no meta. */
export async function listSkus(apiKey: string): Promise<ShineonSku[]> {
  const out: ShineonSku[] = []
  for (let page = 1; page <= MAX_SKU_PAGES; page++) {
    const json = await request('GET', '/v1/skus', apiKey, page > 1 ? { query: { page: String(page) } } : {})
    out.push(...list(json?.skus ?? json?.data).map(skuOf).filter((s): s is ShineonSku => !!s))
    const last = num(json?.meta?.last_page)
    if (last === null || page >= last) break
  }
  return out
}

/** One SKU by its code ("SO-17393696"), or null when ShineOn has none. */
export async function getSku(apiKey: string, code: string): Promise<ShineonSku | null> {
  try {
    const json = await request('GET', `/v1/skus/${encodeURIComponent(code)}`, apiKey)
    const sku = skuOf(json?.sku ?? json)
    return sku && sku.sku === code ? sku : null
  } catch (e) {
    if (e instanceof ShineonError && (e.status === 404 || e.status === 422)) return null
    throw e
  }
}

/** A SKU read by its code, else found in the full list (the by-id path may want ShineOn's own number). */
export async function findSku(apiKey: string, code: string, all?: () => Promise<ShineonSku[]>): Promise<ShineonSku | null> {
  const direct = await getSku(apiKey, code)
  if (direct) return direct
  const skus = all ? await all() : await listSkus(apiKey)
  return skus.find(s => s.sku === code) ?? null
}

export type CreateResult = { order: ShineonOrder | null; duplicate: boolean; message: string | null }

/** Sends the exact reviewed body. A 406 "already exists" means ShineOn holds this number already: no second order is made. */
export async function createOrder(apiKey: string, rawBody: string): Promise<CreateResult> {
  try {
    const json = await request('POST', '/v1/orders', apiKey, { body: rawBody, timeoutMs: CREATE_TIMEOUT_MS })
    return { order: orderOf(json?.order), duplicate: false, message: null }
  } catch (e) {
    if (e instanceof ShineonError && e.status === 406 && /exist/i.test(e.message)) return { order: null, duplicate: true, message: e.message }
    throw e
  }
}

export async function getOrder(apiKey: string, id: string): Promise<ShineonOrder | null> {
  try {
    return orderOf((await request('GET', `/v1/orders/${encodeURIComponent(id)}`, apiKey))?.order)
  } catch (e) {
    if (e instanceof ShineonError && e.status === 404) return null
    throw e
  }
}

const isOurs = (o: ShineonOrder, externalOrderId: string) => o.sourceId === externalOrderId || o.storeOrderId === externalOrderId

/**
 * The order under our number, a live one before a cancelled one: asked by `source_ids` first, then read from the orders made
 * since the day before the push, newest pages first.
 */
export async function findOrderByExternalId(apiKey: string, externalOrderId: string, ctx: { since: Date; maxPages?: number }): Promise<ShineonOrder | null> {
  const pick = (hits: ShineonOrder[]) => hits.find(o => !isCancelled(o)) ?? hits[0] ?? null
  const bySource = list((await request('GET', '/v1/orders', apiKey, { query: { source_ids: externalOrderId } }))?.orders)
    .map(orderOf).filter((o): o is ShineonOrder => !!o && isOurs(o, externalOrderId))
  if (bySource.length > 0) return pick(bySource)
  const hits: ShineonOrder[] = []
  const from = new Date(ctx.since.getTime() - 24 * 3600_000).toISOString().replace(/\.\d{3}Z$/, '+00:00')
  for (let page = 1; page <= (ctx.maxPages ?? 4); page++) {
    const rows = list((await request('GET', '/v1/orders', apiKey, { query: { created_at_min: from, limit: String(ORDER_PAGE_LIMIT), page: String(page) } }))?.orders)
    for (const r of rows) {
      const o = orderOf(r)
      if (o && isOurs(o, externalOrderId)) hits.push(o)
    }
    if (rows.length < ORDER_PAGE_LIMIT) break
  }
  return pick(hits)
}

/** on_hold → awaiting_payment: ShineOn invoices the order and makes it once paid. */
export async function readyOrder(apiKey: string, id: string): Promise<ShineonOrder | null> {
  return orderOf((await request('POST', `/v1/orders/${encodeURIComponent(id)}/ready`, apiKey, { body: '{}' }))?.order)
}

/** Cancels an order still on hold or awaiting payment; ShineOn answers 406 once it is in production. */
export async function cancelOrder(apiKey: string, id: string): Promise<{ order: ShineonOrder | null; refused: boolean; message: string | null }> {
  try {
    const json = await request('POST', `/v1/orders/${encodeURIComponent(id)}/cancel`, apiKey, { body: '{}' })
    return { order: orderOf(json?.order), refused: false, message: null }
  } catch (e) {
    if (e instanceof ShineonError && e.status === 406) return { order: null, refused: true, message: e.message }
    throw e
  }
}

/**
 * The tracking of each of our lines: the parcel that names the line (fulfillments[].line_items[].id = our store_line_item_id),
 * else a line item's own number, else the order's one number when every parcel shares it. A line two parcels name with two
 * numbers, or several order-level numbers, fit no line: a wrong tracking is worse than none.
 */
export function trackingByLine(o: Pick<ShineonOrder, 'lines' | 'fulfillments'>): { byLine: Map<string, ShineonTracking>; single: ShineonTracking | null; numbers: string[] } {
  const byLine = new Map<string, ShineonTracking>()
  const named = new Map<string, Set<string>>()
  for (const f of o.fulfillments) for (const id of f.lineIds) named.set(id, (named.get(id) ?? new Set<string>()).add(f.number))
  for (const l of o.lines) if (l.storeLineItemId && l.tracking && !named.has(l.storeLineItemId)) byLine.set(l.storeLineItemId, l.tracking)
  named.forEach((numbers, id) => {
    const f = o.fulfillments.find(x => x.lineIds.includes(id))!
    if (numbers.size === 1) byLine.set(id, { number: f.number, company: f.company })
  })
  const all: ShineonTracking[] = [...o.fulfillments, ...o.lines.map(l => l.tracking).filter((t): t is ShineonTracking => !!t)]
  const numbers = Array.from(new Set(all.map(t => t.number)))
  return { byLine, single: numbers.length === 1 ? all[0] : null, numbers }
}

/** A shipping method slug ShineOn takes ("standard-us", "international", "expedited-us"…). */
export function shippingMethodOf(value: string | null | undefined): string | null {
  const v = (value ?? '').trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{1,39}$/.test(v) ? v : null
}
