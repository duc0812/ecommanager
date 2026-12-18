import { prisma } from '@/lib/db'
import { isNonProductLine } from '@/lib/order-lines'
import { getSettings } from '@/lib/token-store'

/**
 * AppSetting: JSON list of supplier SKUs whose catalog price already covers the parcel fee, so the fee is never added on top.
 * Owner 12/18/2026: Gỗ 3D wall clocks and hanging racks keep half the sale price, HPW included, until Gỗ 3D quotes them.
 */
export const FEE_INCLUDED_SKUS_KEY = 'vnepacket.feeIncludedSkus'

/** One parcel HPW charged for, and the order lines that went in it. */
export type Parcel = { id: string; fee: number; shopifyLineIds: string[] }

type PieceLine = { shopifyLineId: string; qty: number }

const round4 = (n: number) => Math.round(n * 10000) / 10000

/**
 * The fee per piece each line carries: a parcel's fee is spread evenly over the pieces in it, and a line in two parcels
 * carries a share of both. A parcel listed twice (found under two references) is one parcel.
 */
export function parcelFeePerPiece(parcels: Parcel[], lines: PieceLine[]): Map<string, number> {
  const merged = new Map<string, Parcel>()
  for (const p of parcels) {
    const seen = merged.get(p.id)
    merged.set(p.id, seen ? { ...seen, shopifyLineIds: Array.from(new Set([...seen.shopifyLineIds, ...p.shopifyLineIds])) } : p)
  }
  const out = new Map<string, number>()
  for (const p of Array.from(merged.values())) {
    const carried = lines.filter(l => p.shopifyLineIds.includes(l.shopifyLineId))
    const pieces = carried.reduce((s, l) => s + l.qty, 0)
    if (pieces <= 0 || !(p.fee > 0)) continue
    for (const l of carried) out.set(l.shopifyLineId, (out.get(l.shopifyLineId) ?? 0) + p.fee / pieces)
  }
  return out
}

export async function feeIncludedSkus(): Promise<Set<string>> {
  const raw = (await getSettings([FEE_INCLUDED_SKUS_KEY]))[FEE_INCLUDED_SKUS_KEY]
  try {
    const list = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : [])
  } catch {
    console.warn(`[parcel-fee] AppSetting ${FEE_INCLUDED_SKUS_KEY} is not a JSON list — no SKU is treated as fee-included`)
    return new Set()
  }
}

/**
 * A line that went out in parcels HPW charged for costs its catalog price plus its share of those parcels' fees, written
 * as `manualBaseCost` (the all-in cost of the line: order-profit adds no shipping on top). The catalog price is the line's
 * `resolvedBaseCost`, so a rerun gives the same cost. Left as they are: lines whose SKU price already covers the fee
 * (their pieces still take their share), and lines with no catalog price, which stay counted as unknown. Returns the lines changed.
 */
export async function applyParcelFeeCost(orderId: string, parcels: Parcel[]): Promise<number> {
  if (parcels.length === 0) return 0
  const lines = await prisma.orderLine.findMany({
    where: { orderId },
    select: { id: true, shopifyLineId: true, qty: true, productTitle: true, sku: true, shopifyProductType: true, resolvedSupplierSku: true, resolvedBaseCost: true, manualBaseCost: true },
  })
  const products = lines.filter(l => !isNonProductLine(l))
  const perPiece = parcelFeePerPiece(parcels, products)
  if (perPiece.size === 0) return 0
  const included = await feeIncludedSkus()
  let changed = 0
  for (const line of products) {
    const fee = perPiece.get(line.shopifyLineId)
    if (fee == null) continue
    if (line.resolvedSupplierSku && included.has(line.resolvedSupplierSku)) continue
    if (line.resolvedBaseCost == null || line.resolvedBaseCost <= 0) continue
    const cost = round4(line.resolvedBaseCost + fee)
    if (line.manualBaseCost != null && Math.abs(line.manualBaseCost - cost) < 1e-6) continue
    await prisma.orderLine.update({ where: { id: line.id }, data: { manualBaseCost: cost } })
    changed++
  }
  return changed
}

/** Same, for the tracking sync: a failed cost write is logged and never stops the parcel's tracking from landing. */
export async function applyParcelFeeCostSafely(orderId: string, parcels: Parcel[]): Promise<number> {
  try {
    return await applyParcelFeeCost(orderId, parcels)
  } catch (e: any) {
    console.error(`[parcel-fee] could not write the HPW fee for order ${orderId}: ${e?.message ?? e}`)
    return 0
  }
}
