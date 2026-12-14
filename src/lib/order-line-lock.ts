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

/** The live options are what was bought minus one or more: the product dropped an option, or the variant itself is gone. */
function optionsDropped(live: Record<string, string>, bought: Record<string, string>): boolean {
  const kept = Object.entries(live).filter(([name, value]) => !(name === 'Title' && value === 'Default Title'))
  return kept.length < Object.keys(bought).length && kept.every(([name, value]) => bought[name] === value)
}

/**
 * Shopify answers `variant: null` for a line whose variant was deleted, and today's option list for one whose product was
 * edited. What was bought stays when the variant or an option is gone. A renamed value reaches an unsent line only, so
 * its mapping can follow; a locked line never changes.
 */
export function keepPurchasedVariant<L extends IncomingLine>(line: L, stored: StoredLine | undefined, locked: boolean): void {
  if (!stored) return
  const bought = variantOptions(stored.variantOptions)
  const sameVariant = !line.variantId || line.variantId === stored.shopifyVariantId
  if (!locked && !(sameVariant && optionsDropped(line.selectedOptions, bought))) return
  if (Object.keys(bought).length > 0) line.selectedOptions = bought
  if (!line.variantId) line.variantId = stored.shopifyVariantId
}

/** The supplier product a locked line was sent as; null when it has none or the product left the catalogue. */
export function lockedSupplierProductId(stored: StoredLine, idBySku: Map<string, string>): string | null {
  if (!stored.resolvedSupplierId || !stored.resolvedSupplierSku) return null
  return idBySku.get(supplierSkuKey(stored.resolvedSupplierId, stored.resolvedSupplierSku)) ?? null
}
