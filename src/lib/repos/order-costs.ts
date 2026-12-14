import { prisma } from '@/lib/db'
import { productionOverride } from '@/lib/production-override'
import { FROZEN_PIPELINE_STATUSES, isLineLocked, lockedSupplierProductId, supplierSkuKey } from '@/lib/order-line-lock'
import { autoDetectStatus, isValidPipelineStatus, type PipelineStatus } from '@/lib/pipeline-status'
import { profileKey, resolveByProductBase, supplierParentKey, swapToSizeSibling } from '@/lib/product-mapping'
import { loadProductBasesForResolver, loadLegacyTypesForResolver, loadProductProfilesForResolver, loadTypeAliasesForResolver, loadVariantManualMappingsForResolver } from '@/lib/repos/mapping'
import { hasUnresolvedProductLine, isNonProductLine, needsDesign, productLinesOnly } from '@/lib/order-lines'
import { designReadyHolds } from '@/lib/design-ready'

// A line counts as mapped here once it has a supplier and the cost refresh has priced it.
const isSupplierAndCostResolved = (l: { resolvedSupplierId: string | null; resolvedBaseCost: number | null }) => !!l.resolvedSupplierId && l.resolvedBaseCost != null

function parseVariantOptions(value: string | null): Record<string, string> {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )
  } catch {
    return {}
  }
}

type SupplierProductWithSupplier = Awaited<ReturnType<typeof prisma.supplierProduct.findMany<{
  include: { supplier: true }
}>>>[number]

export type ResolvableLine = {
  productionOverrideJson?: string | null
  shopifyVariantId: string | null; shopifyProductType: string | null; variantOptions: string | null; shopifyProductId: string | null
  order: { storeId: string; shippingCountry: string | null }
}

/** The supplier product today's mapping picks for a line: product base / manual mapping / product profile, then the size sibling. */
export async function loadLineResolver(): Promise<(line: ResolvableLine) => SupplierProductWithSupplier | null> {
  return (await loadResolver()).resolveLine
}

async function loadResolver() {
  const [productBases, manualMappings, productProfiles, supplierProducts, typeAliases, legacyTypes] = await Promise.all([
    loadProductBasesForResolver(),
    loadVariantManualMappingsForResolver(),
    loadProductProfilesForResolver(),
    prisma.supplierProduct.findMany({ include: { supplier: true } }),
    loadTypeAliasesForResolver(),
    loadLegacyTypesForResolver(),
  ])
  const activeSupplierProducts = supplierProducts.filter(p => p.supplier.isActive)
  const rawSupplierProductById = new Map(activeSupplierProducts.map(p => [p.id, p]))
  const supplierProductsByParent = new Map<string, SupplierProductWithSupplier[]>()
  for (const p of activeSupplierProducts) {
    const key = supplierParentKey(p)
    supplierProductsByParent.set(key, [...(supplierProductsByParent.get(key) ?? []), p])
  }
  const resolveLine = (line: ResolvableLine): SupplierProductWithSupplier | null => {
    const edit = productionOverride(line.productionOverrideJson)
    if (edit) return rawSupplierProductById.get(edit.supplierProductId) ?? null
    const selectedOptions = parseVariantOptions(line.variantOptions)
    const result = resolveByProductBase(
      line.shopifyVariantId,
      line.shopifyProductType ?? null,
      selectedOptions,
      productBases,
      manualMappings,
      line.shopifyProductId ? productProfiles.get(profileKey(line.order.storeId, line.shopifyProductId)) ?? null : null,
      line.order.shippingCountry,
      typeAliases,
      line.shopifyProductId ? legacyTypes.get(profileKey(line.order.storeId, line.shopifyProductId)) ?? null : null,
    )
    const supplierProductId = swapToSizeSibling(
      result.supplierProductId,
      selectedOptions,
      result.resolvedVia,
      rawSupplierProductById,
      supplierProductsByParent,
    )
    return supplierProductId ? rawSupplierProductById.get(supplierProductId) ?? null : null
  }
  return { resolveLine, rawSupplierProductById, idBySku: new Map(activeSupplierProducts.map(p => [supplierSkuKey(p.supplierId, p.sku), p.id])) }
}

export async function recalculateMissingOrderLineCosts(filter: {
  dateFrom?: Date
  dateTo?: Date
  refreshExisting?: boolean
  orderIds?: string[]
  storeIds?: string[]
  shopifyProductId?: string
  preserveUnchangedSnapshot?: boolean
} = {}) {
  const placedAt = filter.dateFrom || filter.dateTo
    ? {
        ...(filter.dateFrom ? { gte: filter.dateFrom } : {}),
        ...(filter.dateTo ? { lte: filter.dateTo } : {}),
      }
    : undefined
  const orderScope = {
    ...(placedAt ? { placedAt } : {}),
    ...(filter.orderIds ? { id: { in: filter.orderIds } } : {}),
    ...(filter.storeIds ? { storeId: { in: filter.storeIds } } : {}),
  }
  const [{ resolveLine, rawSupplierProductById, idBySku }, lines] = await Promise.all([
    loadResolver(),
    prisma.orderLine.findMany({
      where: {
        ...(!filter.refreshExisting ? { resolvedBaseCost: null } : {}),
        ...(filter.shopifyProductId ? { shopifyProductId: filter.shopifyProductId } : {}),
        order: Object.keys(orderScope).length > 0 ? orderScope : undefined,
      },
      include: {
        order: { select: { id: true, shippingZone: true, storeId: true, shippingCountry: true, pipelineStatus: true } },
      },
    }),
  ])

  const now = new Date()
  let updatedLines = 0
  let unresolvedLines = 0
  const touchedOrderIds = new Set<string>()
  const changedOrderIds = new Set<string>()

  for (const line of lines) {
    if (isNonProductLine(line)) continue
    const sent = line.resolvedSupplierId != null && !productionOverride(line.productionOverrideJson) && isLineLocked(line, FROZEN_PIPELINE_STATUSES.includes(line.order.pipelineStatus))
    const supplierProduct = sent ? rawSupplierProductById.get(lockedSupplierProductId(line, idBySku) ?? '') ?? null : resolveLine(line)
    if (!supplierProduct && sent) continue
    if (!supplierProduct) {
      if (filter.refreshExisting && !(filter.preserveUnchangedSnapshot && !line.resolvedSupplierId)) {
        const changed = await prisma.orderLine.updateMany({
          where: { id: line.id, productionOverrideJson: line.productionOverrideJson },
          data: {
            resolvedSupplierId: null,
            resolvedSupplierSku: null,
            resolvedBaseCost: null,
            resolvedShipFirst: null,
            resolvedShipAdditional: null,
            resolvedImportTax: null,
            costSnapshotAt: null,
          },
        })
        if (!changed.count) continue
        touchedOrderIds.add(line.orderId)
        changedOrderIds.add(line.orderId)
      }
      unresolvedLines++
      continue
    }

    // Same supplier and SKU keep the price the order was costed at, as the order sync does.
    if (
      filter.preserveUnchangedSnapshot &&
      line.resolvedSupplierId === supplierProduct.supplierId &&
      line.resolvedSupplierSku === supplierProduct.sku &&
      line.resolvedBaseCost != null
    ) continue

    const zone = line.order.shippingZone ?? 'ROW'
    const shippingByRegion = supplierProduct.shippingByRegion
      ? JSON.parse(supplierProduct.shippingByRegion) as Record<string, { first?: number; additional?: number; importTax?: number }>
      : {}
    const zoneRate = shippingByRegion[zone]

    const changed = await prisma.orderLine.updateMany({
      where: { id: line.id, productionOverrideJson: line.productionOverrideJson },
      data: {
        resolvedSupplierId: supplierProduct.supplierId,
        resolvedSupplierSku: supplierProduct.sku,
        resolvedBaseCost: supplierProduct.baseCost,
        resolvedShipFirst: zoneRate?.first ?? supplierProduct.supplier.firstItemShipFee,
        resolvedShipAdditional: zoneRate?.additional ?? supplierProduct.supplier.additionalItemShipFee,
        resolvedImportTax: zoneRate?.importTax ?? 0,
        costSnapshotAt: now,
      },
    })
    if (!changed.count) continue
    touchedOrderIds.add(line.orderId)
    changedOrderIds.add(line.orderId)
    updatedLines++
  }

  const mappedPendingOrders = await prisma.order.findMany({
    where: {
      pipelineStatus: { in: ['PENDING_MAPPING', 'PENDING_DESIGN', 'PENDING', 'WARNING', 'READY_TO_PRODUCTION'] },
      ...orderScope,
    },
    select: {
      id: true,
      lines: {
        select: {
          sku: true,
          productTitle: true,
          shopifyProductType: true,
          resolvedSupplierId: true,
          resolvedBaseCost: true,
        },
      },
    },
  })
  for (const order of mappedPendingOrders) {
    if (productLinesOnly(order.lines).length > 0 && !hasUnresolvedProductLine(order.lines, isSupplierAndCostResolved)) {
      touchedOrderIds.add(order.id)
    }
  }

  for (const orderId of Array.from(touchedOrderIds)) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        financialStatus: true,
        fulfillmentStatus: true,
        pipelineStatus: true,
        orderType: true,
        designReady: true,
        trelloCardId: true,
        lines: {
          select: {
            sku: true,
            productTitle: true,
            shopifyProductType: true,
            resolvedSupplierId: true,
            resolvedBaseCost: true,
            qty: true,
            designDriveLink: true,
            dropship: true,
          },
        },
      },
    })
    if (!order) continue

    const linesForOrder = order.lines.filter(l => l.resolvedSupplierId)
    const qtyBySupplier = new Map<string, number>()
    for (const line of linesForOrder) {
      if (!line.resolvedSupplierId) continue
      qtyBySupplier.set(line.resolvedSupplierId, (qtyBySupplier.get(line.resolvedSupplierId) ?? 0) + line.qty)
    }
    const defaultSupplierId = Array.from(qtyBySupplier.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    const hasDesignLine = order.lines.some(needsDesign)
    const hasPendingMapping = hasUnresolvedProductLine(order.lines, isSupplierAndCostResolved)
    const currentStatus = isValidPipelineStatus(order.pipelineStatus)
      ? order.pipelineStatus as PipelineStatus
      : null
    const designReady = designReadyHolds(order)
    const pipelineStatus = autoDetectStatus({
      financialStatus: order.financialStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      hasUnmappedSku: hasPendingMapping,
      hasPendingMapping,
      hasCustomDesignLine: order.orderType === 'CUSTOM',
      hasDesignLine,
      hasDesignReady: designReady,
      currentStatus,
    })

    await prisma.order.update({
      where: { id: orderId },
      data: { defaultSupplierId, pipelineStatus, designReady },
    })
  }

  return {
    scannedLines: lines.length,
    updatedLines,
    unresolvedLines,
    updatedOrders: touchedOrderIds.size,
    changedOrders: changedOrderIds.size,
  }
}
