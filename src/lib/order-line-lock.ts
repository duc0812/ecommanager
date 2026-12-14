import { variantOptions } from '@/lib/production-override'

export type StoredLine = {
  variantOptions: string | null; shopifyVariantId: string | null
  resolvedSupplierId: string | null; resolvedSupplierSku: string | null; exportedAt: Date | null
}
type IncomingLine = { variantId: string | null; selectedOptions: Record<string, string> }

export const FROZEN_PIPELINE_STATUSES = ['EXPORTED', 'FULFILLED', 'CANCELLED', 'REFUNDED']

export const supplierSkuKey = (supplierId: string, sku: string) => `${supplierId}|${sku}`

/** Sent to a factory, or in an order that is exported or closed: what was bought and who makes it no longer change. */
export function isLineLocked(stored: StoredLine | undefined, orderFrozen: boolean): stored is StoredLine {
  return !!stored && (orderFrozen || stored.exportedAt != null)
}

/**
 * Shopify answers `variant: null` for a line whose variant was deleted, and the new option list for a line whose product
 * changed its options. The first case always keeps what was stored at purchase; the second only on a locked line, so an
 * unsent line can still follow a renamed option.
 */
export function keepPurchasedVariant<L extends IncomingLine>(line: L, stored: StoredLine | undefined, locked: boolean): void {
  if (!stored) return
  const deleted = !line.variantId && Object.keys(line.selectedOptions).length === 0
  if (!deleted && !locked) return
  const bought = variantOptions(stored.variantOptions)
  if (Object.keys(bought).length > 0) line.selectedOptions = bought
  if (!line.variantId) line.variantId = stored.shopifyVariantId
}

/** The supplier product a locked line was sent as; null when it has none or the product left the catalogue. */
export function lockedSupplierProductId(stored: StoredLine, idBySku: Map<string, string>): string | null {
  if (!stored.resolvedSupplierId || !stored.resolvedSupplierSku) return null
  return idBySku.get(supplierSkuKey(stored.resolvedSupplierId, stored.resolvedSupplierSku)) ?? null
}
