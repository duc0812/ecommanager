import { printCutCheck } from '@/lib/print-cut'
import { loadTemplateContext, pickTemplate } from '@/lib/print-template-resolve'
import { prisma } from '@/lib/db'
import { acceptsApprovedArtwork } from '@/lib/supplier-artwork-policy'
import type { OrderForCsv } from '@/lib/csv-template'
import { DESIGN_AREA_SOURCE_PREFIX, MOCKUP_LINK_SOURCE } from '@/lib/csv-template'
import { lineKeysOf } from '@/lib/order-lines'
import { resolveStateCode } from '@/lib/shipping-address'
import { effectiveBaseCost } from '@/lib/order-profit'
import { isOwnDesignLink, joinDesignLinks } from '@/lib/design-links'
import { resolveExportDesignLinks, type ExportLinkProblem } from '@/lib/export-design-links'
import type { listOrdersWithLines } from '@/lib/repos/orders'

const LINE_DESIGN_SOURCES = ['line.designDriveLink', 'line.designLinks']
const ORDER_DESIGN_SOURCE = 'order.designDriveLink'

type ExportOrder = Awaited<ReturnType<typeof listOrdersWithLines>>[number]

/**
 * Lines not sent yet whose stored link is not their own: they are stopped here whatever put the link there. A line that
 * already went out keeps its stored link, so an old export can be written again.
 */
async function foreignLinkProblems(candidates: { order: ExportOrder; line: ExportOrder['lines'][number] }[]): Promise<ExportLinkProblem[]> {
  const open = candidates.filter(c => !c.line.dropship && !c.line.exportedAt && !c.order.exportedAt)
  const problems: ExportLinkProblem[] = []
  for (let i = 0; i < open.length; i += 400) {
    const part = open.slice(i, i + 400)
    const orderIds = Array.from(new Set(part.map(c => c.order.id)))
    const [files, tasks] = await Promise.all([
      prisma.designArtwork.findMany({ where: { orderId: { in: orderIds } }, select: { id: true, orderId: true, shopifyLineId: true, driveWebViewLink: true, publicToken: true } }),
      prisma.designTask.findMany({ where: { orderId: { in: orderIds } }, select: { orderId: true, shopifyLineId: true, driveFolderUrl: true } }),
    ])
    for (const { order, line } of part) {
      const mine = <T extends { orderId: string; shopifyLineId: string }>(r: T) => r.orderId === order.id && r.shopifyLineId === line.shopifyLineId
      if (isOwnDesignLink(line.designDriveLink, files.filter(mine), tasks.find(mine)?.driveFolderUrl)) continue
      const key = lineKeysOf(order.shopifyOrderNumber, order.lines).get(line.shopifyLineId) ?? line.productTitle
      problems.push({ orderNumber: order.shopifyOrderNumber, reason: `dòng ${key}: link design không phải file của chính dòng này — duyệt lại trong Design Studio` })
    }
  }
  return problems
}

/** The rows of a supplier's export: what the CSV file prints and what the sheet channel writes. Links are resolved only for the columns asked for. */
export async function buildOrdersForCsv({ orders, supplierId, columns, perOrder, linesOf }: {
  orders: ExportOrder[]; supplierId: string; columns: { source: string }[]; perOrder: boolean; linesOf: (o: ExportOrder) => ExportOrder['lines']
}): Promise<{ problems: ExportLinkProblem[]; ordersForCsv: OrderForCsv[] }> {
  const candidates = orders.flatMap(order => linesOf(order).map(line => ({ order, line })))
  const profiles = candidates.length ? await prisma.productProfile.findMany({ where: {
    storeId: { in: Array.from(new Set(orders.map(o => o.storeId))) },
    shopifyProductId: { in: Array.from(new Set(candidates.map(c => c.line.shopifyProductId).filter((p): p is string => !!p))) },
  }, select: { storeId: true, shopifyProductId: true, printTemplateId: true } }) : []
  const profileByKey = new Map(profiles.map(p => [`${p.storeId}~${p.shopifyProductId}`, p]))
  const supplier = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { code: true } })
  const templates = await loadTemplateContext(candidates.map(c => c.line), profiles.map(p => p.printTemplateId))
  const pairs = candidates.map(c => ({ ...c, template: pickTemplate(c.line, profileByKey.get(`${c.order.storeId}~${c.line.shopifyProductId}`) ?? null, templates) }))
    .filter(c => !acceptsApprovedArtwork(supplier) && c.template?.areas.some(a => a.sizing))
  if (pairs.length) {
    const files = await prisma.designArtwork.findMany({ where: { orderId: { in: Array.from(new Set(pairs.map(c => c.order.id))) }, removedAt: null } })
    const pairProblems: ExportLinkProblem[] = []
    for (const { order, line, template } of pairs) {
      const check = printCutCheck(template, files.filter(f => f.orderId === order.id && f.shopifyLineId === line.shopifyLineId))
      if (check && !check.ok) pairProblems.push({ orderNumber: order.shopifyOrderNumber, reason: check.message })
    }
    if (pairProblems.length) return { problems: pairProblems, ordersForCsv: [] }
  }
  const supplierSkus = Array.from(new Set(
    orders.flatMap(o => o.lines.map(l => l.resolvedSupplierSku).filter((sku): sku is string => Boolean(sku))),
  ))
  const supplierProducts = supplierSkus.length > 0
    ? await prisma.supplierProduct.findMany({
      where: { supplierId: supplierId, sku: { in: supplierSkus } },
      select: {
        sku: true,
        baseSku: true,
        productType: true,
        productName: true,
        variant1Name: true,
        variant1Value: true,
        variant2Name: true,
        variant2Value: true,
        apiSku: true,
      },
    })
    : []
  const supplierProductBySku = new Map(supplierProducts.map(p => [p.sku, p]))
  const wantsOrderLink = columns.some(c => c.source === ORDER_DESIGN_SOURCE)
  const wantsJoinedLinks = !perOrder && columns.some(c => LINE_DESIGN_SOURCES.includes(c.source))
  const wantsAreaLinks = !perOrder && columns.some(c => c.source.startsWith(DESIGN_AREA_SOURCE_PREFIX))
  const wantsMockupLinks = !perOrder && columns.some(c => c.source === MOCKUP_LINK_SOURCE)
  const wantsLineLinks = wantsJoinedLinks || wantsAreaLinks
  if (wantsOrderLink || wantsLineLinks) {
    const foreign = await foreignLinkProblems(candidates)
    if (foreign.length > 0) return { problems: foreign, ordersForCsv: [] }
  }
  // Links are resolved only for the columns the template prints, so a template without a design column never fails on one.
  const designLinks = await resolveExportDesignLinks(
    wantsOrderLink || wantsLineLinks || wantsMockupLinks
      ? orders.flatMap(o => {
        const lines = linesOf(o)
        if (lines.length === 0) return []
        return [{
          id: o.id, storeId: o.storeId, shopifyOrderNumber: o.shopifyOrderNumber,
          designDriveLink: null, lines,
        }]
      })
      : [],
    { design: wantsJoinedLinks || wantsOrderLink, areas: wantsAreaLinks, mockup: wantsMockupLinks },
  )
  if (designLinks.problems.length > 0) return { problems: designLinks.problems, ordersForCsv: [] }

  const ordersForCsv: OrderForCsv[] = orders
    .map(o => {
      const lineKeys = lineKeysOf(o.shopifyOrderNumber, o.lines)
      const exportableLines = linesOf(o)
      const linkOf = (l: ExportOrder['lines'][number]) => designLinks.byLineId.get(l.id)?.joined ?? designLinks.translate(l.designDriveLink)
      const orderLinks = exportableLines.map(linkOf).filter((url): url is string => !!url)
      return {
        shopifyOrderNumber: o.shopifyOrderNumber,
        customerName: o.customerName,
        customerEmail: o.customerEmail,
        shippingCountry: o.shippingCountry,
        shippingState: o.shippingState,
        shippingStateCode: resolveStateCode({ countryCode: o.shippingCountry, stateCode: o.shippingStateCode, state: o.shippingState }),
        shippingName: o.shippingName,
        shippingAddress1: o.shippingAddress1,
        shippingAddress2: o.shippingAddress2,
        shippingCity: o.shippingCity,
        shippingZip: o.shippingZip,
        shippingPhone: o.shippingPhone,
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        designDriveLink: orderLinks.length > 0 ? joinDesignLinks(orderLinks.map(url => ({ url }))) : null,
        trelloCardUrl: o.trelloCardUrl,
        placedAt: o.placedAt,
        lines: exportableLines.map(l => {
          const supplierProduct = l.resolvedSupplierSku ? supplierProductBySku.get(l.resolvedSupplierSku) : null
          const studio = designLinks.byLineId.get(l.id)
          const designDriveLink = linkOf(l)
          return {
            lineKey: lineKeys.get(l.shopifyLineId) ?? '',
            designNote: l.designNote,
            sku: l.sku,
            supplierSku: l.resolvedSupplierSku,
            supplierBaseSku: supplierProduct?.baseSku ?? null,
            supplierApiSku: supplierProduct?.apiSku ?? null,
            qty: l.qty,
            productTitle: l.productTitle,
            variantTitle: l.variantTitle,
            unitPrice: l.unitPrice,
            supplierProductType: supplierProduct?.productType ?? null,
            supplierProductName: supplierProduct?.productName ?? null,
            supplierVariant1Name: supplierProduct?.variant1Name ?? null,
            supplierVariant1Value: supplierProduct?.variant1Value ?? null,
            supplierVariant2Name: supplierProduct?.variant2Name ?? null,
            supplierVariant2Value: supplierProduct?.variant2Value ?? null,
            previewCdnUrl: l.previewCdnUrl,
            designDriveLink,
            designLinks: designDriveLink,
            designAreaLinks: studio?.byArea ?? null,
            mockupLink: designLinks.mockupByLineId.get(l.id) ?? l.previewCdnUrl ?? l.imageUrl ?? null,
            crogsPrice: effectiveBaseCost(l),
            crogsTotal: effectiveBaseCost(l) == null ? null : effectiveBaseCost(l)! * l.qty,
          }
        }),
      }
    })
    .filter(o => o.lines.length > 0)
  return { problems: [], ordersForCsv }
}
