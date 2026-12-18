import { prisma } from '@/lib/db'
import { productLinesOnly } from '@/lib/order-lines'
import { carriedShopifyLineIds } from '@/lib/repos/push-export'

const round4 = (n: number) => Math.round(n * 10_000) / 10_000

type WeightedLine = { shopifyLineId: string; qty: number; resolvedBaseCost: number | null }

/**
 * Splits one supplier order's charge over the lines it carried, weighted by each line's catalog cost × qty (1 per piece
 * when a line has no catalog price). The last line takes the rounding remainder, so the shares add up to the charge.
 */
export function splitCharge(total: number, lines: WeightedLine[]): Map<string, number> {
  const weights = lines.map(l => (l.resolvedBaseCost && l.resolvedBaseCost > 0 ? l.resolvedBaseCost : 1) * Math.max(1, l.qty))
  const sum = weights.reduce((s, w) => s + w, 0)
  const shares = new Map<string, number>()
  let given = 0
  lines.forEach((line, i) => {
    const share = i === lines.length - 1 ? round4(total - given) : round4((total * weights[i]) / sum)
    given += share
    shares.set(line.shopifyLineId, (shares.get(line.shopifyLineId) ?? 0) + share)
  })
  return shares
}

/**
 * Writes what the supplier really charged (its order total: goods, shipping, surcharges, import tax, discounts) onto the
 * lines it carried, as their manual base cost, which order-profit counts as the whole cost of the line. Every live push of
 * the order to this supplier counts, so a line sent twice (a later send, a re-send) carries both charges. A push without a
 * charge yet, or one the supplier cancelled, adds nothing; lines left without a charge keep their cost. Returns how many
 * lines changed.
 */
export async function applyRealSupplierCost(orderId: string, supplierId: string, isRemoteCancelled: (remoteStatus: string | null) => boolean): Promise<number> {
  const pushes = await prisma.supplierOrderPush.findMany({
    where: { orderId, supplierId, status: 'CREATED' },
    select: { orderId: true, supplierId: true, totalCost: true, remoteStatus: true, prevExportJson: true, requestJson: true },
    orderBy: { pushedAt: 'asc' },
  })
  const charged = pushes.filter(p => p.totalCost != null && p.totalCost > 0 && !isRemoteCancelled(p.remoteStatus))
  if (charged.length === 0) return 0

  const lines = productLinesOnly(await prisma.orderLine.findMany({
    where: { orderId },
    select: {
      id: true, shopifyLineId: true, qty: true, sku: true, productTitle: true, shopifyProductType: true,
      resolvedSupplierId: true, resolvedBaseCost: true, manualBaseCost: true, exportedToSupplierId: true,
    },
    orderBy: { linePosition: 'asc' },
  }))
  const own = lines.filter(l => l.resolvedSupplierId === supplierId)

  const spent = new Map<string, number>()
  for (const push of charged) {
    const carried = await carriedShopifyLineIds(push, lines)
    const targets = own.filter(l => !carried || carried.includes(l.shopifyLineId))
    if (targets.length === 0) continue
    splitCharge(push.totalCost!, targets).forEach((share, lineId) => spent.set(lineId, (spent.get(lineId) ?? 0) + share))
  }

  let changed = 0
  for (const line of own) {
    const total = spent.get(line.shopifyLineId)
    if (total == null) continue
    const unit = round4(total / Math.max(1, line.qty))
    if (line.manualBaseCost === unit) continue
    await prisma.orderLine.update({ where: { id: line.id }, data: { manualBaseCost: unit } })
    changed++
  }
  return changed
}

/** applyRealSupplierCost for a supplier sync: a failure is logged and never stops the status and tracking pull. */
export async function applyRealSupplierCostSafely(orderId: string, supplierId: string, isRemoteCancelled: (remoteStatus: string | null) => boolean): Promise<void> {
  try {
    await applyRealSupplierCost(orderId, supplierId, isRemoteCancelled)
  } catch (e: any) {
    console.error('[supplier-cost] could not write the real charge for order', orderId, e?.message ?? e)
  }
}
