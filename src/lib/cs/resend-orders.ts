import { prisma } from '@/lib/db'
import { openTask } from '@/lib/cs/tasks'
import { productLinesOnly } from '@/lib/order-lines'
import { parseOrderAttributes, personalizationOf } from '@/lib/cs/order-context'
import { shopifyAdminGraphql } from '@/lib/clone/shopify-admin'
import type { CsResendOrder } from '@/generated/prisma/client'

type Item = { id: string; title: string; variant: string | null; sku: string | null; variantId: string | null; qty: number; personalization: string | null; properties: { name: string; value: string }[] }
type Snapshot = {
  storeId: string; currency: string; email: string | null
  address: { firstName: string; lastName: string; address1: string | null; address2: string | null; city: string | null; province: string | null; country: string | null; zip: string | null; phone: string | null }
  items: Item[]
}
export type ResendSelection = { id: string; qty: number }

const FAULT_CATEGORIES = ['DAMAGED_OR_DEFECTIVE', 'WRONG_ITEM', 'MISSING_ITEM']

export async function prepareResendForComplaint(ticketId: string, orderId: string, category: string, tasks: { type: string }[] = []) {
  if (!FAULT_CATEGORIES.includes(category) && !tasks.some(t => t.type === 'SUPPLIER_ERROR')) return
  if (await prisma.csResendOrder.findUnique({ where: { sourceOrderId: orderId }, select: { id: true } })) return
  const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: { orderBy: { linePosition: 'asc' } } } })
  if (!/^#?LIT\d+$/i.test(o.shopifyOrderNumber)) return
  const names = (o.shippingName || o.customerName || '').trim().split(/\s+/)
  const items = productLinesOnly(o.lines).map(l => {
    const attrs = parseOrderAttributes(l.customAttributesJson)
    const names = new Set(attrs.map(a => a.key.toLowerCase()))
    const customall = parseOrderAttributes(l.customallFieldsJson).filter(a => !names.has(a.key.toLowerCase()))
    return {
      id: l.shopifyLineId, title: l.productTitle, variant: l.variantTitle, sku: l.sku, qty: l.qty, variantId: l.shopifyVariantId,
      personalization: personalizationOf(l), properties: [...attrs, ...customall].filter(a => a.key !== '_product_url').map(a => ({ name: a.key, value: a.value })),
    }
  })
  const snapshot: Snapshot = {
    storeId: o.storeId, currency: o.currency, email: o.customerEmail, items,
    address: { lastName: names.pop() || '', firstName: names.join(' '), address1: o.shippingAddress1, address2: o.shippingAddress2,
      city: o.shippingCity, province: o.shippingState ?? o.shippingStateCode, country: o.shippingCountry, zip: o.shippingZip, phone: o.shippingPhone },
  }
  // The source order is unique even if several tickets report the same fault.
  return prisma.csResendOrder.upsert({ where: { sourceOrderId: orderId }, update: {}, create: {
    sourceOrderId: orderId, sourceNumber: o.shopifyOrderNumber, ticketId, snapshotJson: JSON.stringify(snapshot),
  } })
}

// Existing open complaints may already have a cached analysis and no new inbound mail.
export async function prepareOpenResends() {
  const pending = await prisma.$queryRaw<{ id: string; orderId: string; category: string }[]>`
    SELECT t.id, t.orderId, t.category FROM CsTicket t
    JOIN "Order" o ON o.id = t.orderId
    WHERE t.resolvedInTool = 0 AND t.fdStatus NOT IN (4, 5)
      AND t.orderMatch IN ('EXACT', 'BY_EMAIL') AND t.lastCustomerAt IS NOT NULL
      AND o.shopifyOrderNumber GLOB '#LIT[0-9]*'
      AND t.category IN ('DAMAGED_OR_DEFECTIVE', 'WRONG_ITEM', 'MISSING_ITEM')
      AND NOT EXISTS (SELECT 1 FROM CsResendOrder r WHERE r.sourceOrderId = t.orderId)
    ORDER BY t.lastCustomerAt DESC LIMIT 25`
  for (const t of pending) await prepareResendForComplaint(t.id, t.orderId, t.category)
}

export async function resendForOrder(sourceOrderId: string) {
  const draft = await prisma.csResendOrder.findUnique({ where: { sourceOrderId } })
  if (!draft) return null
  const { items, address } = JSON.parse(draft.snapshotJson) as Snapshot
  return { id: draft.id, status: draft.status, sourceNumber: draft.sourceNumber, shopifyNumber: draft.shopifyNumber,
    shipTo: [address.firstName, address.lastName, address.address1, address.address2, address.city, address.province, address.zip, address.country].filter(Boolean).join(' '),
    items: items.map(({ id, title, variant, qty, personalization }) => ({ id, title, variant, qty, personalization })),
  }
}

const CREATE = `mutation Resend($order: OrderCreateOrderInput!) {
  orderCreate(order: $order, options: {sendReceipt: false, sendFulfillmentReceipt: false}) { order { id name } userErrors { message } }
}`
const CHECK = `query ResendAccess { currentAppInstallation { accessScopes { handle } } }`
const FIND = `query FindResend($query: String!) { orders(first: 2, query: $query) { nodes { id name tags } } }`
const UNKNOWN = 'Chưa xác nhận được kết quả từ Shopify. Bấm đối chiếu để tìm đơn đã tạo.'

async function recordOrder(id: string, order: { id: string; name: string }) {
  await prisma.csResendOrder.update({ where: { id }, data: { status: 'APPROVED', shopifyId: order.id, shopifyNumber: order.name } })
}

export async function reviewResend(draft: CsResendOrder, action: 'approve' | 'reject' | 'check', selection: ResendSelection[], user: { id: string; name: string }, call = shopifyAdminGraphql) {
  if (['APPROVED', 'APPROVED_MANUAL', 'REJECTED'].includes(draft.status)) return
  const s = JSON.parse(draft.snapshotJson) as Snapshot
  const tag = 'cs-resend-' + draft.id
  if (action === 'check') {
    if (draft.status !== 'SUBMITTING') throw new Error('Đơn chưa được gửi sang Shopify')
    const res = await call(s.storeId, FIND, { query: 'tag:' + tag })
    if ('reason' in res) throw new Error(res.reason)
    const matches = (res.data as { orders: { nodes: { id: string; name: string; tags: string[] }[] } }).orders.nodes.filter(o => o.tags.includes(tag))
    if (matches.length !== 1) throw new Error(UNKNOWN)
    await recordOrder(draft.id, matches[0])
    return
  }
  if (draft.status !== 'PENDING') throw new Error(UNKNOWN)
  const where = { id: draft.id, status: 'PENDING' }
  const audit = { reviewedById: user.id, reviewedAt: new Date() }
  if (action === 'reject') {
    if (!(await prisma.csResendOrder.updateMany({ where, data: { status: 'REJECTED', ...audit } })).count) throw new Error('Đơn đã được xử lý')
    return
  }
  if (!selection.length || new Set(selection.map(l => l.id)).size !== selection.length) throw new Error('Chọn sản phẩm cần gửi lại')
  const lineItems = selection.map(l => {
    const item = s.items.find(i => i.id === l.id)
    if (!item || !Number.isInteger(l.qty) || l.qty < 1 || l.qty > item.qty) throw new Error('Sản phẩm hoặc số lượng không hợp lệ')
    return { title: item.title, variantId: item.variantId, variantTitle: item.variant, sku: item.sku, quantity: l.qty, requiresShipping: true,
      priceSet: { shopMoney: { amount: '0.00', currencyCode: s.currency } }, properties: item.properties }
  })
  if (!s.address.address1 || !s.address.city || !s.address.country) throw new Error('Đơn gốc thiếu địa chỉ giao hàng')
  const access = await call(s.storeId, CHECK, {})
  if ('reason' in access) throw new Error(access.reason)
  if (!(access.data as { currentAppInstallation: { accessScopes: { handle: string }[] } }).currentAppInstallation.accessScopes.some(x => x.handle === 'write_orders')) {
    const now = audit.reviewedAt
    await prisma.$transaction(async tx => {
      const claimed = await tx.csResendOrder.updateMany({ where, data: { ...audit, status: 'APPROVED_MANUAL', selectedJson: JSON.stringify(selection) } })
      if (!claimed.count) throw new Error('Đơn đã được xử lý')
      const lines = selection.map(l => {
        const item = s.items.find(i => i.id === l.id)!
        return [l.qty + ' × ' + item.title, item.variant, item.sku, item.personalization].filter(Boolean).join(' · ')
      })
      const address = [s.address.firstName, s.address.lastName, s.address.address1, s.address.address2, s.address.city, s.address.province, s.address.zip, s.address.country, s.address.phone].filter(Boolean).join(' ')
      const detail = [`Đơn resend ${draft.id} của ${draft.sourceNumber} đã được ${user.name} duyệt.`, ...lines, 'Gửi đến: ' + address,
        'Tạo đơn gửi lại miễn phí theo các dòng đã duyệt, gửi qua luồng fulfillment và ghi mã đơn mới tại đây.'].join('\n')
      await openTask({ ticketId: draft.ticketId, orderNumber: draft.sourceNumber, type: 'RESEND', detail, source: 'STAFF', actor: user }, now, tx)
    })
    return
  }
  // Only one reviewer may submit. After an ambiguous network result, look up the
  // stable tag instead of repeating an order-creating mutation.
  if (!(await prisma.csResendOrder.updateMany({ where, data: { ...audit, status: 'SUBMITTING', selectedJson: JSON.stringify(selection) } })).count) throw new Error('Đơn đang được xử lý')
  const res = await call(s.storeId, CREATE, { order: {
    currency: s.currency, email: s.email, financialStatus: 'PAID', tags: [tag, 'CS-RESEND'], note: 'Resend ' + draft.sourceNumber,
    shippingAddress: s.address, lineItems,
  } })
  if ('reason' in res) throw new Error(UNKNOWN)
  const created = (res.data as { orderCreate: { order: { id: string; name: string } | null; userErrors: { message: string }[] } }).orderCreate
  if (created.order) return recordOrder(draft.id, created.order)
  if (created.userErrors.length) {
    await prisma.csResendOrder.updateMany({ where: { id: draft.id, status: 'SUBMITTING' }, data: { status: 'PENDING' } })
    throw new Error(created.userErrors.map(e => e.message).join('. '))
  }
  throw new Error(UNKNOWN)
}
