import { prisma } from '@/lib/db'
import { getStoreConnection } from '@/lib/store-connections'
import { resolveOrderPhone, type ShopifyPhoneContact } from '@/lib/order-phone'

export async function recoverOrderPhone(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, storeId: true, shippingPhone: true } })
  if (!order) return { status: 'not_found' as const }
  if (order.shippingPhone?.trim()) return { status: 'present' as const }
  const { shop, token } = await getStoreConnection(order.storeId)
  const response = await fetch(`https://${shop}/admin/api/2024-10/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({
      query: `query RecoverOrderPhone($id: ID!) { order(id: $id) {
        id phone shippingAddress { name countryCodeV2 phone } billingAddress { name countryCodeV2 phone }
        customer { phone defaultAddress { name countryCodeV2 } }
      } }`,
      variables: { id: order.id },
    }),
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error('Không đọc được liên hệ Shopify. Thử lại sau.')
  const data = await response.json() as { errors?: unknown; data?: { order?: (ShopifyPhoneContact & { id: string }) | null } }
  if (data.errors || data.data?.order?.id !== order.id) throw new Error('Shopify chưa trả về liên hệ của đơn. Kiểm tra kết nối store và thử lại.')
  const found = resolveOrderPhone(data.data.order)
  if (!found) return { status: 'missing' as const }
  const updated = await prisma.order.updateMany({
    where: { id: order.id, storeId: order.storeId, shippingPhone: order.shippingPhone },
    data: { shippingPhone: found.phone },
  })
  return updated.count ? { status: 'recovered' as const, source: found.source } : { status: 'changed' as const }
}
