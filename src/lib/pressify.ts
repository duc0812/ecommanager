import axios from 'axios'
import { assertSafeExternalUrl } from '@/lib/safe-url'

export function isPressifySupplier(s: { code?: string | null; apiType?: string | null }) {
  return [s.code, s.apiType].some(v => v?.trim().toLowerCase() === 'pressify')
}

export class PressifyError extends Error {
  constructor(message: string, readonly uncertain = false, readonly status = 0) {
    super(message)
    this.name = 'PressifyError'
  }
}

export type Variant = { variant_id: number; product_id: number; sku: string; product_name: string; style: string; size: string; color: string }
export type PrintSize = { side: string; width: number; height: number }
export type LineItem = {
  variant_id: number; quantity: number; product_name: string
  mockup?: string; mockup_back?: string; mockup_sleeve_left?: string; mockup_sleeve_right?: string
  print_files: { key: string; url: string }[]
}
export type RemoteOrder = {
  id: string; ref: string; status: string; paid: boolean; paidCost: number | null
  shipping: number | null; tracking: string | null; carrier: string | null
}

const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0
const money = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && v.trim())) && Number.isFinite(+v) && +v >= 0 ? +v : null
const clean = (v: unknown) => typeof v === 'string' ? v.trim() : ''

// GET credentials belong in the query, including on the state-changing cancel endpoint.
// Keep them out of the Next fetch cache, redirects, errors, previews and stored request/response JSON.
async function call(path: string, params: Record<string, string | number> = {}, key?: string, order?: string) {
  const url = assertSafeExternalUrl('https://pressify.us/api/' + path)
  let response
  try {
    response = await axios.request({
      url: url.href, method: order ? 'POST' : 'GET', maxRedirects: 0, timeout: order ? 45000 : 15000,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      params: !order && key ? { ...params, api_key: key } : params,
      data: order ? { ...JSON.parse(order), api_key: key } : undefined,
      validateStatus: () => true,
    })
  } catch {
    throw new PressifyError('Không nhận được phản hồi từ Pressify', true)
  }
  const { status, data: body } = response
  if (status === 429) throw new PressifyError('Pressify giới hạn lượt gọi. Vui lòng thử lại sau một phút.', false, status)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PressifyError('Phản hồi Pressify không hợp lệ', true, status)
  if (status < 200 || status >= 300 || body.status === 'error' || body.errors || body.error) {
    if (body.errors?.ref_id && /taken|exist|duplicate/i.test(String(body.errors.ref_id))) {
      throw new PressifyError('Pressify đã có mã đơn này. Cần đối chiếu trạng thái.', true, status)
    }
    const msg = clean(body.msg) || clean(body.message) || clean(body.error)
    const safe = key ? msg.replaceAll(key, '***').replaceAll(encodeURIComponent(key), '***') : msg
    // Pressify documents business rejections as HTTP 500 with an explicit error envelope.
    const refused = [400, 401, 403, 422].includes(status) || (body.status === 'error' && !!body.msg && status <= 500)
    throw new PressifyError(safe.slice(0, 240) || `Pressify HTTP ${status}`, !refused, status)
  }
  return body
}

export async function catalog(variantId?: number): Promise<Variant[]> {
  const body = await call('products', variantId ? { sku: variantId } : {})
  if (!Array.isArray(body.data)) throw new PressifyError('Không đọc được catalog Pressify')
  // Some active variants (including mugs) have no text SKU. Orders always use the numeric variant_id.
  return body.data.flatMap((v: any) => {
    const id = Number(v.variant_id)
    if (!positive(id) || !positive(Number(v.product_id)) || Number(v.active) !== 1 || (variantId && variantId !== id)) return []
    return [{ variant_id: id, product_id: Number(v.product_id), sku: clean(v.sku) || `PF-${id}`, product_name: clean(v.product_name), style: clean(v.style), color: clean(v.color), size: String(v.size ?? '').trim() }]
  })
}

export function printSide(label: string): string | null {
  const name = label.trim().toLowerCase().replace(/[\s_-]+/g, '_').replace(/^print_/, '')
  if (['left', 'left_sleeve', 'sleeve_left'].includes(name)) return 'sleeve_left'
  if (['right', 'right_sleeve', 'sleeve_right'].includes(name)) return 'sleeve_right'
  return ['front', 'back', 'hood', 'cross_shoulder_front', 'cross_shoulder_back', 'collar'].includes(name) ? name : null
}

export async function printSizes(v: Variant): Promise<PrintSize[]> {
  const { data } = await call(`product-templates/${v.product_id}`, { size: v.size })
  if (Array.isArray(data) && !data.length) return []
  const sizes = (Array.isArray(data) ? data : [data]).flatMap(t => {
    if (!t || (t.status && t.status !== 'active') || (t.product_id && Number(t.product_id) !== v.product_id)
      || (t.type === 'each_size' && String(t.size) !== v.size)) return []
    const side = printSide(clean(t.side))
    // Pressify lists a back template for some hats but explicitly rules out a back print on hats.
    if (side === 'back' && /\bhat\b/i.test(v.style)) return []
    const width = Number(t.width), height = Number(t.height)
    // The API lists the T-shirt sleeve (1300x1300) for hoodies and sweatshirts too; Pressify's print sheet asks for a
    // long one and staff return the square file as "wrongsize" (order 3097252, ticket #38839).
    if (side?.startsWith('sleeve_') && width === 1300 && height === 1300 && /hoodie|sweatshirt/i.test(v.style)) {
      return [{ side, width, height: 5100 }, { side, width, height: 5400 }]
    }
    return side && positive(width) && positive(height) ? [{ side, width, height }] : []
  })
  if (!sizes.length) throw new PressifyError(`Chưa xác định được khổ in Pressify cho ${v.sku}`)
  return sizes
}

export async function createOrder(key: string, rawBody: string) {
  const body = await call('order', {}, key, rawBody)
  if (body.status !== 'success' || !positive(Number(body.data)) || !/^\d+$/.test(String(body.data))) {
    throw new PressifyError('Pressify chưa xác nhận mã đơn', true)
  }
  return { id: String(body.data), estimate: money(body.price?.total), shipping: money(body.price?.seller_shipping_fee ?? body.price?.shipping_fee) }
}

async function listOrders(key: string, params: Record<string, string | number>) {
  const body = await call('orders', params, key)
  if (!['ok', 'success'].includes(body.status) || !Array.isArray(body.data)) throw new PressifyError('Không đọc được danh sách đơn Pressify')
  return body
}

export async function testKey(key: string) {
  await listOrders(key, { per_page: 1, page: 1 })
}

// Only a complete, bounded scan can disprove a timed-out submission. A page limit or bad response keeps the reservation.
export async function findOrderId(key: string, ref: string, sent: Date): Promise<string | null> {
  const day = (offset: number) => new Date(sent.getTime() + offset * 86400000).toISOString().slice(0, 10)
  for (let page = 1; page <= 10; page++) {
    const body = await listOrders(key, { date_from: day(-1), date_to: day(1), per_page: 100, page })
    const found = body.data.find((o: any) => o.ref_id === ref)
    if (found && positive(Number(found.id))) return String(found.id)
    if (found || Number(body.meta?.current_page) !== page || !positive(Number(body.meta?.last_page))) break
    if (page === Number(body.meta.last_page)) return null
  }
  throw new PressifyError('Chưa đối chiếu được đầy đủ các đơn Pressify. Kiểm tra lại trước khi gửi.')
}

export async function readOrder(key: string, id: string, ref: string, sent?: LineItem[]): Promise<RemoteOrder> {
  if (!/^[1-9]\d*$/.test(id)) throw new PressifyError('Mã đơn Pressify không hợp lệ')
  const o = await call(`order/${id}`, {}, key)
  if (String(o.id) !== id || o.ref_id !== ref || !clean(o.fulfill_status) || o.fulfill_status === 'test_order') {
    throw new PressifyError('Mã hoặc trạng thái đơn Pressify không khớp. Kiểm tra tài khoản xưởng.')
  }
  if (sent) {
    const signature = (items: LineItem[]) => items.map(i => `${i.variant_id}:${i.quantity}`).sort().join(',')
    if (!Array.isArray(o.items) || !sent.length || signature(sent) !== signature(o.items)) {
      throw new PressifyError('Biến thể hoặc số lượng trên đơn Pressify không khớp lần gửi')
    }
  }
  const paid = o.payment_status === 'paid'
  return {
    id, ref, status: clean(o.fulfill_status), paid, paidCost: paid ? money(o.paid_cost) : null,
    shipping: money(o.shipping_cost), tracking: clean(o.tracking_id) || null, carrier: clean(o.shipping_service) || null,
  }
}

export async function cancelOrder(key: string, order: RemoteOrder) {
  if (order.status !== 'pending' || order.paid) throw new PressifyError('Chỉ huỷ được đơn pending chưa thanh toán trong 60 phút đầu')
  const body = await call(`order/cancel/${order.id}`, {}, key)
  if (body.status !== 'success' || String(body.data) !== order.id) throw new PressifyError('Pressify chưa xác nhận huỷ đơn', true)
}
