import { prisma } from '@/lib/db'
import { DROPSHIP_TASK_MESSAGE, dueForNewTask, syncDesignTasksCounted } from '@/lib/design-tasks'
import { isOrderClosed } from '@/lib/line-export'
import { matchesProfileCombo, parseProfileOverrides, type ProductProfileOverride } from '@/lib/product-mapping'

/** Shopify product ids the store sells as dropship (bought ready-made: no print file, only a supplier mapping). */
export async function dropshipProductIds(storeId: string): Promise<Set<string>> {
  const rows = await prisma.productProfile.findMany({ where: { storeId, dropship: true }, select: { shopifyProductId: true } })
  return new Set(rows.map(r => r.shopifyProductId))
}

/** A product is dropship as a whole, or only in the variants its dropship overrides map (Long Robe bought at NAZA, Classic Robe printed). */
export type DropshipRule = { product: boolean; overrides: ProductProfileOverride[] }

export async function dropshipRules(storeId: string): Promise<Map<string, DropshipRule>> {
  const rows = await prisma.productProfile.findMany({
    where: { storeId, OR: [{ dropship: true }, { overrides: { contains: '"dropship":true' } }] },
    select: { shopifyProductId: true, dropship: true, overrides: true },
  })
  return new Map(rows.map(r => [r.shopifyProductId, { product: r.dropship, overrides: parseProfileOverrides(r.overrides) }]))
}

/** The override that maps the line decides, as in the resolver: the first whose combo matches. */
export function isDropshipLine(rule: DropshipRule | null | undefined, variantOptions: Record<string, string>, shipTo?: string | null): boolean {
  if (!rule) return false
  if (rule.product) return true
  return rule.overrides.find(o => matchesProfileCombo(o.combo, variantOptions, shipTo))?.dropship === true
}

function optionsOf(json: string | null | undefined): Record<string, string> {
  if (!json) return {}
  try {
    const parsed = JSON.parse(json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export const DROPSHIP_PUSH_REFUSAL = 'Dropship — gửi bằng CSV hoặc Bondre'
export const DROPSHIP_OFF_MESSAGE = 'Bỏ dropship — mở lại task design'

const OPEN_TASK = { notIn: ['DONE', 'CANCELLED'] }

/**
 * Sets every line of the product to what its profile now says (the product flag, or the dropship override that maps the
 * line). A line turned on gets its open design task cancelled (closed orders too, so a robe fulfilled outside the tool stops
 * showing as "shipped without a file"); a line turned off gets back, on open orders only, the task that the flag had cancelled.
 */
export async function applyDropship(storeId: string, shopifyProductId: string): Promise<{ lines: number; tasks: number }> {
  const profile = await prisma.productProfile.findUnique({ where: { storeId_shopifyProductId: { storeId, shopifyProductId } }, select: { dropship: true, overrides: true } })
  const rule: DropshipRule | null = profile ? { product: profile.dropship, overrides: parseProfileOverrides(profile.overrides) } : null
  const lines = await prisma.orderLine.findMany({
    where: { shopifyProductId, order: { storeId } },
    select: {
      id: true, orderId: true, shopifyLineId: true, exportedAt: true, dropship: true, variantOptions: true,
      order: { select: { pipelineStatus: true, financialStatus: true, fulfillmentStatus: true, shippingCountry: true } },
    },
  })
  const turnOn = lines.filter(l => !l.dropship && isDropshipLine(rule, optionsOf(l.variantOptions), l.order.shippingCountry))
  const turnOff = lines.filter(l => l.dropship && !isDropshipLine(rule, optionsOf(l.variantOptions), l.order.shippingCountry))
  if (turnOn.length) await prisma.orderLine.updateMany({ where: { id: { in: turnOn.map(l => l.id) } }, data: { dropship: true } })
  if (turnOff.length) await prisma.orderLine.updateMany({ where: { id: { in: turnOff.map(l => l.id) } }, data: { dropship: false } })
  const keyOf = (l: { orderId: string; shopifyLineId: string }) => `${l.orderId}\u0000${l.shopifyLineId}`
  let tasks = 0

  if (turnOn.length) {
    const onIds = new Set(turnOn.map(keyOf))
    const orderIds = Array.from(new Set(turnOn.map(l => l.orderId)))
    const open = await prisma.designTask.findMany({ where: { orderId: { in: orderIds }, status: OPEN_TASK }, select: { orderId: true, shopifyLineId: true } })
    const touched = Array.from(new Set(open.filter(t => onIds.has(keyOf(t))).map(t => t.orderId)))
    tasks += (await syncDesignTasksCounted(touched)).tasksTouched
  }

  // A line already sent was bought as it is: it gets no design task back.
  const unsent = turnOff.filter(l => !l.exportedAt && !isOrderClosed(l.order))
  if (unsent.length) {
    const unsentIds = new Set(unsent.map(keyOf))
    const cancelled = await prisma.designTask.findMany({
      where: { orderId: { in: Array.from(new Set(unsent.map(l => l.orderId))) }, status: 'CANCELLED', events: { some: { message: DROPSHIP_TASK_MESSAGE } } },
      select: { id: true, orderId: true, shopifyLineId: true, slaHours: true },
    })
    const reopen = cancelled.filter(t => unsentIds.has(keyOf(t)))
    for (const t of reopen) {
      await prisma.designTask.update({ where: { id: t.id }, data: { status: 'NEW', dueAt: dueForNewTask(new Date(), t.slaHours), events: { create: { type: 'SYSTEM', message: DROPSHIP_OFF_MESSAGE } } } })
    }
    tasks += reopen.length
  }
  return { lines: turnOn.length + turnOff.length, tasks }
}

export type DropshipRow = {
  lineId: string; orderId: string; orderNumber: string; storeId: string; store: string; placedAt: string
  productTitle: string; variantTitle: string | null; qty: number; sku: string | null; imageUrl: string | null
  shopifyVariantId: string | null; shopifyProductId: string | null
  supplier: { id: string; name: string } | null; supplierSku: string | null
}

/** Dropship lines not sent yet, on open orders: the unmapped ones first, then those waiting to be sent. */
export async function listDropshipLines(opts: { q?: string } = {}): Promise<{ unmapped: DropshipRow[]; mapped: DropshipRow[] }> {
  const q = opts.q?.trim()
  const lines = await prisma.orderLine.findMany({
    where: {
      dropship: true, exportedAt: null,
      ...(q ? { OR: [{ productTitle: { contains: q } }, { sku: { contains: q } }, { order: { shopifyOrderNumber: { contains: q } } }] } : {}),
    },
    select: {
      id: true, orderId: true, productTitle: true, variantTitle: true, qty: true, sku: true, imageUrl: true, shopifyVariantId: true, shopifyProductId: true,
      resolvedSupplierId: true, resolvedSupplierSku: true,
      order: { select: { storeId: true, shopifyOrderNumber: true, placedAt: true, pipelineStatus: true, financialStatus: true, fulfillmentStatus: true, store: { select: { shop: true, project: { select: { name: true } } } } } },
    },
    orderBy: { order: { placedAt: 'asc' } },
    take: 500,
  })
  const open = lines.filter(l => !isOrderClosed(l.order))
  const supplierIds = Array.from(new Set(open.map(l => l.resolvedSupplierId).filter((x): x is string => !!x)))
  const suppliers = supplierIds.length ? await prisma.supplier.findMany({ where: { id: { in: supplierIds } }, select: { id: true, name: true } }) : []
  const nameById = new Map(suppliers.map(s => [s.id, s.name]))
  const rows: DropshipRow[] = open.map(l => ({
    lineId: l.id, orderId: l.orderId, orderNumber: l.order.shopifyOrderNumber, storeId: l.order.storeId, store: l.order.store?.project?.name ?? l.order.store?.shop.replace(/\.myshopify\.com$/, '') ?? '',
    placedAt: l.order.placedAt.toISOString(), productTitle: l.productTitle, variantTitle: l.variantTitle, qty: l.qty, sku: l.sku,
    imageUrl: l.imageUrl, shopifyVariantId: l.shopifyVariantId, shopifyProductId: l.shopifyProductId,
    supplier: l.resolvedSupplierId ? { id: l.resolvedSupplierId, name: nameById.get(l.resolvedSupplierId) ?? '—' } : null,
    supplierSku: l.resolvedSupplierSku,
  }))
  return { unmapped: rows.filter(r => !r.supplier), mapped: rows.filter(r => !!r.supplier) }
}
