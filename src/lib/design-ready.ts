import { productLinesOnly } from '@/lib/order-lines'

type ReadyCheckLine = { sku: string | null; productTitle: string; shopifyProductType: string | null; resolvedSupplierId: string | null; designDriveLink: string | null; dropship?: boolean | null }

/** Whether a stored designReady still holds once lines change supplier: a Trello card, or a design link on every product
 *  line (with or without a SKU). A flag stored while a line was unmapped has neither, and must not skip the design step after the mapping. */
export function designReadyHolds(order: { designReady: boolean; trelloCardId: string | null; lines: ReadyCheckLine[] }): boolean {
  if (!order.designReady) return false
  if (order.trelloCardId) return true
  return productLinesOnly(order.lines).filter(l => !l.dropship).every(l => l.resolvedSupplierId && l.designDriveLink)
}

export type DesignLineState = {
  index: number
  sku: string | null
  isNonProduct: boolean
  requiresDesign: boolean
  resolvedSupplierId: string | null
  existingDesignLink: string | null
  customized: boolean
}

/**
 * A line has a design once Design Studio approved one for it, and no other way: the SKU-keyed Design Library that filled links
 * was removed on 12/14/2026 after it sent LIT7072_1 (Sly) to the factory with the Huf files of another order.
 */
export function orderDesignState(lines: DesignLineState[]): { ready: boolean; missing: DesignLineState[] } {
  const missing = lines.filter(l => !l.isNonProduct && l.requiresDesign && !l.existingDesignLink)
  // A product line with no supplier yet has no design either: calling the order ready let a later mapping skip the
  // design step entirely (LIT5089 went to the factory with no print file).
  const unmapped = lines.some(l => !l.isNonProduct && !l.resolvedSupplierId && !l.existingDesignLink)
  return { ready: missing.length === 0 && !unmapped, missing }
}
