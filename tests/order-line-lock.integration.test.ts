import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { prisma } from '@/lib/db'
import { saveStoreCredential } from '@/lib/store-connections'
import { syncStoreOrders } from '@/lib/shopify-order-sync'
import { recalculateMissingOrderLineCosts } from '@/lib/repos/order-costs'
import { reevaluateProduct } from '@/lib/repos/product-profiles'

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'reminiso-order.json'), 'utf8'))
const SHOP = 'linelock.myshopify.com'
const PROJECT = 'proj_linelock'
const OLD = 'sup_linelock_old'
const NEW = 'sup_linelock_new'
const PRODUCT = 'gid://shopify/Product/linelock'
const VARIANT = 'gid://shopify/ProductVariant/linelock-overseas-30'
const ORDER = 'gid://shopify/Order/linelock-1'
const LINE = 'gid://shopify/LineItem/linelock-1'
const BOUGHT = { 'Produced In And Shipped From': 'Overseas', Size: '30oz' }

let storeId = ''
let served: any[] = []
const realFetch = global.fetch

function order(variant: { id: string; selectedOptions: { name: string; value: string }[] } | null) {
  const node = structuredClone(fixture.data.orders.nodes.find((n: any) => n.name === '#REMI9004'))
  node.id = ORDER
  node.name = '#LOCK1'
  node.lineItems.nodes = [node.lineItems.nodes[0]]
  Object.assign(node.lineItems.nodes[0], { id: LINE, sku: 'LOCK-OVERSEAS, 30OZ', title: 'Tumbler', variantTitle: 'Overseas / 30oz' })
  node.lineItems.nodes[0].product.id = PRODUCT
  node.lineItems.nodes[0].variant = variant && { image: null, ...variant }
  return node
}
const options = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }))
const live = () => order({ id: VARIANT, selectedOptions: options(BOUGHT) })
const deleted = () => order(null)
const sync = (node: any) => { served = [node]; return syncStoreOrders(storeId) }
const line = () => prisma.orderLine.findFirstOrThrow({ where: { orderId: ORDER } })
const route30 = (supplierProductId: string) => prisma.productProfile.upsert({
  where: { storeId_shopifyProductId: { storeId, shopifyProductId: PRODUCT } },
  create: { storeId, shopifyProductId: PRODUCT, title: 'Tumbler', overrides: JSON.stringify([{ combo: { Size: '30oz' }, supplierProductId }]) },
  update: { overrides: JSON.stringify([{ combo: { Size: '30oz' }, supplierProductId }]) },
})

beforeAll(async () => {
  global.fetch = vi.fn(async (_url: any, init?: RequestInit) => {
    const query = String(JSON.parse(String(init?.body ?? '{}')).query ?? '')
    const data = query.includes('ShopInfo')
      ? { shop: { ianaTimezone: 'America/Chicago', timezoneAbbreviation: 'CST' } }
      : { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: served } }
    return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  await prisma.project.create({ data: { id: PROJECT, name: 'Line lock', startDate: new Date('2026-05-01') } })
  storeId = (await prisma.shopifyStore.create({ data: { shop: SHOP, projectId: PROJECT, orderPrefix: 'LOCK', syncSinceDate: new Date('2026-05-01'), connectedAt: new Date('2026-09-01') } })).id
  await saveStoreCredential(storeId, { authMode: 'TOKEN', accessToken: 'token-linelock' })
  await prisma.supplier.create({ data: { id: OLD, name: 'Old factory', code: 'LOCKOLD', firstItemShipFee: 3, additionalItemShipFee: 1 } })
  await prisma.supplier.create({ data: { id: NEW, name: 'New factory', code: 'LOCKNEW', firstItemShipFee: 0, additionalItemShipFee: 0 } })
  await prisma.supplierProduct.create({ data: { id: 'sp_lock_old', supplierId: OLD, sku: 'C450-30OZ', baseCost: 25.72 } })
  await prisma.supplierProduct.create({ data: { id: 'sp_lock_new', supplierId: NEW, sku: 'CNCUP30', baseCost: 14.5 } })
})

beforeEach(async () => {
  await prisma.order.deleteMany({ where: { storeId } })
  await route30('sp_lock_old')
  await sync(live())
  expect(await line()).toMatchObject({ resolvedSupplierId: OLD, resolvedSupplierSku: 'C450-30OZ', resolvedBaseCost: 25.72 })
})

afterAll(async () => {
  global.fetch = realFetch
  await prisma.order.deleteMany({ where: { storeId } })
  await prisma.productProfile.deleteMany({ where: { storeId } })
  await prisma.supplierProduct.deleteMany({ where: { supplierId: { in: [OLD, NEW] } } })
  await prisma.supplier.deleteMany({ where: { id: { in: [OLD, NEW] } } })
  await prisma.shopifyStore.deleteMany({ where: { id: storeId } })
  await prisma.project.deleteMany({ where: { id: PROJECT } })
})

describe('an order line already stored keeps what was bought', () => {
  it('keeps options, variant id, supplier and cost when the variant was deleted in Shopify', async () => {
    await sync(deleted())
    const l = await line()
    expect(JSON.parse(l.variantOptions!)).toEqual(BOUGHT)
    expect(l).toMatchObject({ shopifyVariantId: VARIANT, variantTitle: 'Overseas / 30oz', resolvedSupplierId: OLD, resolvedSupplierSku: 'C450-30OZ', resolvedBaseCost: 25.72 })
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ORDER } })).pipelineStatus).not.toBe('PENDING_MAPPING')
  })

  it('an unsent line of a deleted variant still follows a new mapping', async () => {
    await route30('sp_lock_new')
    await sync(deleted())
    expect(await line()).toMatchObject({ resolvedSupplierId: NEW, resolvedSupplierSku: 'CNCUP30', resolvedBaseCost: 14.5 })
  })

  it('a line sent to a factory keeps that factory, SKU, cost and options after the product is remapped and its options change', async () => {
    await prisma.orderLine.updateMany({ where: { orderId: ORDER }, data: { exportedAt: new Date(), exportedToSupplierId: OLD } })
    await route30('sp_lock_new')
    await sync(order({ id: VARIANT, selectedOptions: options({ Size: '30oz' }) }))
    const l = await line()
    expect(l).toMatchObject({ resolvedSupplierId: OLD, resolvedSupplierSku: 'C450-30OZ', resolvedBaseCost: 25.72 })
    expect(JSON.parse(l.variantOptions!)).toEqual(BOUGHT)
    expect(l.exportedToSupplierId).toBe(OLD)
  })

  it.each(['EXPORTED', 'FULFILLED'])('an order in %s without a line mark is locked the same way', async pipelineStatus => {
    await prisma.order.update({ where: { id: ORDER }, data: { pipelineStatus } })
    await route30('sp_lock_new')
    await sync(deleted())
    expect(await line()).toMatchObject({ resolvedSupplierId: OLD, resolvedSupplierSku: 'C450-30OZ', resolvedBaseCost: 25.72 })
  })

  it('a sent line that never had a supplier can still get one', async () => {
    await prisma.orderLine.updateMany({ where: { orderId: ORDER }, data: { resolvedSupplierId: null, resolvedSupplierSku: null, resolvedBaseCost: null, exportedAt: new Date() } })
    await route30('sp_lock_new')
    await sync(live())
    expect(await line()).toMatchObject({ resolvedSupplierId: NEW, resolvedSupplierSku: 'CNCUP30' })
  })

  it('an unsent line keeps an option the product no longer has, and still follows a new mapping', async () => {
    await route30('sp_lock_new')
    await sync(order({ id: VARIANT, selectedOptions: options({ Size: '30oz' }) }))
    const l = await line()
    expect(l).toMatchObject({ resolvedSupplierId: NEW, resolvedSupplierSku: 'CNCUP30', resolvedBaseCost: 14.5 })
    expect(JSON.parse(l.variantOptions!)).toEqual(BOUGHT)
  })

  it('an unsent line keeps its options when the product is left with a single default variant', async () => {
    await sync(order({ id: VARIANT, selectedOptions: options({ Title: 'Default Title' }) }))
    expect(JSON.parse((await line()).variantOptions!)).toEqual(BOUGHT)
  })

  it('an unsent line follows a renamed option value', async () => {
    const renamed = { 'Produced In And Shipped From': 'Overseas', Size: '30oz with handle' }
    await sync(order({ id: VARIANT, selectedOptions: options(renamed) }))
    expect(JSON.parse((await line()).variantOptions!)).toEqual(renamed)
  })
})

describe('saving a new mapping', () => {
  it('moves an unsent line', async () => {
    await route30('sp_lock_new')
    await reevaluateProduct(storeId, PRODUCT)
    expect(await line()).toMatchObject({ resolvedSupplierId: NEW, resolvedSupplierSku: 'CNCUP30', resolvedBaseCost: 14.5 })
  })

  it('leaves a line already sent alone while its order is still open', async () => {
    await prisma.orderLine.updateMany({ where: { orderId: ORDER }, data: { exportedAt: new Date(), exportedToSupplierId: OLD } })
    await route30('sp_lock_new')
    await reevaluateProduct(storeId, PRODUCT)
    expect(await line()).toMatchObject({ resolvedSupplierId: OLD, resolvedSupplierSku: 'C450-30OZ', resolvedBaseCost: 25.72 })
  })

  it.each(['EXPORTED', 'FULFILLED'])('a cost refresh of an order in %s stays on the supplier product it was sent as', async pipelineStatus => {
    await prisma.order.update({ where: { id: ORDER }, data: { pipelineStatus } })
    await route30('sp_lock_new')
    await recalculateMissingOrderLineCosts({ orderIds: [ORDER], refreshExisting: true })
    expect(await line()).toMatchObject({ resolvedSupplierId: OLD, resolvedSupplierSku: 'C450-30OZ', resolvedBaseCost: 25.72 })
  })

  it('a sent line whose supplier product left the catalogue keeps what is stored', async () => {
    await prisma.orderLine.updateMany({ where: { orderId: ORDER }, data: { exportedAt: new Date(), resolvedSupplierSku: 'GONE', resolvedBaseCost: 9 } })
    await route30('sp_lock_new')
    await recalculateMissingOrderLineCosts({ orderIds: [ORDER], refreshExisting: true })
    expect(await line()).toMatchObject({ resolvedSupplierId: OLD, resolvedSupplierSku: 'GONE', resolvedBaseCost: 9 })
  })
})
