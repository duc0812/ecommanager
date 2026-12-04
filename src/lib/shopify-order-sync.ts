import { prisma } from '@/lib/db'
import { productionFields, productionOverride } from '@/lib/production-override'
import { fetchOrdersPage, fetchShopInfo } from '@/lib/shopify-orders'
import { computeOrderPL, type SupplierInput } from '@/lib/pl-calculator'
import { upsertOrderWithLines } from '@/lib/repos/orders'
import { autoDetectStatus, isValidPipelineStatus, type PipelineStatus } from '@/lib/pipeline-status'
import { resolveZone, type SupplierZoneOverrides } from '@/lib/regions'
import { getStoreConnection } from '@/lib/store-connections'
import { profileKey, resolveByProductBase, supplierParentKey, swapToSizeSibling } from '@/lib/product-mapping'
import { loadProductBasesForResolver, loadLegacyTypesForResolver, loadProductProfilesForResolver, loadTypeAliasesForResolver, loadVariantManualMappingsForResolver } from '@/lib/repos/mapping'
import { buildTrelloCardContent, customerDesignLink, isLineCustomized, lineFamily, reduceOrderType } from '@/lib/order-classify'
import { hasUnresolvedProductLine, isNonProductLine } from '@/lib/order-lines'
import { createTrelloCard, addAttachmentToCard, getTrelloConfig, shouldCreateCard } from '@/lib/trello'
import { getTrelloMode } from '@/lib/design-settings'
import { extractPreviewCdnUrl } from '@/lib/order-line-assets'
import { resolveOrderDesignByParent, type DesignLineInputV2 } from '@/lib/design-library'
import { loadReadyDesignEntries, upsertTaskEntry, loadMasterArtworkBySku } from '@/lib/repos/design-library'
import { matchDesignEntry, type DesignEntry } from '@/lib/design-parent'
import { syncDesignTasks } from '@/lib/design-tasks'
import { dropshipRules, isDropshipLine } from '@/lib/dropship'
import { fillCustomallFields } from '@/lib/customall-fields'

type ResolvedSupplierProduct = SupplierInput & {
  sku: string
  requiresDesign: boolean
}

function safeParseShipping(json: string | null): SupplierInput['shippingByRegion'] {
  if (!json) return undefined
  try {
    const parsed = JSON.parse(json)
    if (typeof parsed === 'object' && parsed !== null) return parsed
  } catch {}
  return undefined
}


function orderNumberValue(orderName: string | null | undefined) {
  const raw = orderName?.match(/\d+/)?.[0]
  return raw ? Number(raw) : null
}

function lineDesignType(d: { sku: string | null; resolvedSupplierId: string | null }, entries: DesignEntry[]): string {
  const m = matchDesignEntry(d.sku, d.resolvedSupplierId, entries)
  return m?.designType ?? 'NON_CUSTOM'
}

export type StoreOrderSyncResult = {
  totalSynced: number
  withUnmappedSku: number
  errors: string[]
  projectId: string
  projectName: string
  fromOrderName: string | null
  skippedBeforeFromOrder: number
}

// status is what the order-sync route answers when this is the only store it ran.
export class StoreOrderSyncError extends Error {
  status: number
  result?: StoreOrderSyncResult

  constructor(message: string, status: number, result?: StoreOrderSyncResult) {
    super(message)
    this.name = 'StoreOrderSyncError'
    this.status = status
    this.result = result
  }
}

export async function syncStoreOrders(storeId: string, opts: { fromOrderName?: string | null } = {}): Promise<StoreOrderSyncResult> {
  const fromOrderName = opts.fromOrderName?.trim() || null
  const fromOrderNumber = orderNumberValue(fromOrderName)

  const { shop, token: accessToken } = await getStoreConnection(storeId)

  const store = await prisma.shopifyStore.findUnique({
    where: { id: storeId },
    include: { project: true },
  })
  if (!store) throw new StoreOrderSyncError('Store not found in DB. Connect via /setup first.', 404)
  if (!store.projectId || !store.project) {
    throw new StoreOrderSyncError('Store not linked to a project. Go to /setup/projects and assign this store to a project.', 400)
  }
  if (store.project.archivedAt) throw new StoreOrderSyncError('Project is archived; un-archive before syncing.', 400)
  if (!store.orderPrefix) {
    throw new StoreOrderSyncError('Store chưa có tiền tố mã đơn (ví dụ REMI) nên chưa sync đơn được. Đặt prefix trong Shopify Admin → Settings → General → Order ID, tạo một đơn, rồi bấm "Kết nối lại" ở Setup để đọc tiền tố.', 400)
  }

  // Always re-scan a short rolling window. Shopify order updates can arrive
  // after the first import, and using only the last sync timestamp can miss
  // newly created orders around timezone/payment-status boundaries.
  const rollingLookbackDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
  const fromOrder = fromOrderName
    ? await prisma.order.findFirst({
        where: { shopifyOrderNumber: fromOrderName, storeId: store.id },
        select: { placedAt: true },
      })
    : null
  const sinceDate = fromOrderName
    ? (fromOrder?.placedAt ?? new Date(Date.now() - 120 * 24 * 60 * 60 * 1000))
    : store.syncSinceDate
      ? new Date(Math.min(store.syncSinceDate.getTime(), rollingLookbackDate.getTime()))
      : new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)
  const sinceIso = sinceDate.toISOString().split('T')[0]
  const sinceField: 'created_at' | 'updated_at' = fromOrderName || !store.syncSinceDate ? 'created_at' : 'updated_at'
  const shopInfo = await fetchShopInfo(shop, accessToken).catch(() => ({
    ianaTimezone: store.ianaTimezone ?? null,
    timezoneAbbreviation: null,
  }))
  const shopTimezone = shopInfo.ianaTimezone ?? store.ianaTimezone ?? null

  const productBases = await loadProductBasesForResolver()
  const typeAliases = await loadTypeAliasesForResolver()
  const legacyTypes = await loadLegacyTypesForResolver(store.id)
  const manualMappings = await loadVariantManualMappingsForResolver()
  const productProfiles = await loadProductProfilesForResolver(store.id)
  const dropship = await dropshipRules(store.id)
  const supplierProducts = await prisma.supplierProduct.findMany({
    include: { supplier: true },
  })
  const supplierProductById = new Map<string, ResolvedSupplierProduct>(
    supplierProducts.filter(p => p.supplier.isActive).map(p => [p.id, {
      supplierId: p.supplierId,
      sku: p.sku,
      baseCost: p.baseCost,
      firstItemShipFee: p.supplier.firstItemShipFee,
      additionalItemShipFee: p.supplier.additionalItemShipFee,
      requiresDesign: p.requiresDesign,
      shippingByRegion: safeParseShipping(p.shippingByRegion),
    }]),
  )
  const rawSupplierProductById = new Map(supplierProducts.map(p => [p.id, p]))
  const supplierNameById = new Map(supplierProducts.map(p => [p.supplierId, p.supplier.name]))
  const supplierProductsByParent = new Map<string, typeof supplierProducts>()
  for (const p of supplierProducts.filter(p => p.supplier.isActive)) {
    const key = supplierParentKey(p)
    const existing = supplierProductsByParent.get(key) ?? []
    existing.push(p)
    supplierProductsByParent.set(key, existing)
  }

  const resolveSupplierProductIdForLine = (
    supplierProductId: string | null,
    selectedOptions: Record<string, string>,
    resolvedVia: ReturnType<typeof resolveByProductBase>['resolvedVia'],
  ) => swapToSizeSibling(supplierProductId, selectedOptions, resolvedVia, rawSupplierProductById, supplierProductsByParent)

  const allOverrides = await prisma.supplierZoneOverride.findMany()
  const overridesBySupplier: Record<string, SupplierZoneOverrides> = {}
  for (const o of allOverrides) {
    if (!overridesBySupplier[o.supplierId]) overridesBySupplier[o.supplierId] = {}
    try {
      const codes = JSON.parse(o.countryCodes)
      if (Array.isArray(codes)) overridesBySupplier[o.supplierId][o.zoneCode] = codes
    } catch {}
  }

  // Cards are created only while Trello and Design Studio run side by side; READ_ONLY and OFF create none.
  // Trello only ever held Litzzy's design cards, so another store's orders never get one.
  const trelloConfig = store.orderPrefix === 'LIT' && (await getTrelloMode()) === 'BOTH' ? await getTrelloConfig() : null
  const designEntries = await loadReadyDesignEntries()
  const masterArtworkBySku = await loadMasterArtworkBySku()

  let cursor: string | null = null
  let totalSynced = 0
  let withUnmappedSku = 0
  let skippedBeforeFromOrder = 0
  const errors: string[] = []
  let fetchFailed = false

  do {
    let page
    try {
      page = await fetchOrdersPage(shop, accessToken, cursor, sinceIso, undefined, sinceField)
    } catch (e: any) {
      errors.push(`Shopify fetch failed: ${e.message}`)
      fetchFailed = true
      break
    }

    for (const o of page.orders) {
      const currentOrderNumber = orderNumberValue(o.name)
      if (fromOrderNumber != null && (currentOrderNumber == null || currentOrderNumber < fromOrderNumber)) {
        skippedBeforeFromOrder++
        continue
      }

      const totalFees = o.transactions
        .filter(t => t.kind !== 'REFUND' && t.status === 'SUCCESS')
        .reduce((sum, t) => sum + t.fees, 0)
      const grossExcludingMarketplaceTax = o.grossAmount - o.taxMarketplaceCollected
      const storedLines = await prisma.orderLine.findMany({
        where: { orderId: o.id },
        select: { shopifyLineId: true, designDriveLink: true, shopifyProductType: true, productionOverrideJson: true },
      })
      // A line whose product was deleted in Shopify comes back with no product type. The type last stored still says what the
      // line is, so a fee line stays a fee line (and the tasks keep their keys); a new non-null type still replaces it.
      const storedType = new Map(storedLines.map(l => [l.shopifyLineId, l.shopifyProductType]))
      const production = new Map(storedLines.map(l => [l.shopifyLineId, productionOverride(l.productionOverrideJson)]))
      for (const l of o.lines) {
        const edit = production.get(l.id)
        if (!edit) continue
        l.variantTitle = edit.variantTitle
        l.selectedOptions = edit.variantOptions
        l.customAttributes = JSON.parse(productionFields(JSON.stringify(l.customAttributes), edit.customName)!)
      }
      for (const l of o.lines) if (l.productType == null) l.productType = storedType.get(l.id) ?? null
      const resolvedLines = o.lines.map(l => ({
        line: l,
        pbResolve: (() => {
          const edit = production.get(l.id)
          if (edit) return { supplierProductId: supplierProductById.has(edit.supplierProductId) ? edit.supplierProductId : null, resolvedVia: 'variant_manual' as const }
          if (isNonProductLine({ sku: l.sku, productTitle: l.title, shopifyProductType: l.productType })) {
            return { supplierProductId: null, resolvedVia: 'unresolved' as const }
          }
          const result = resolveByProductBase(
            l.variantId,
            l.productType,
            l.selectedOptions,
            productBases,
            manualMappings,
            l.productId ? productProfiles.get(profileKey(store.id, l.productId)) ?? null : null,
            o.shippingCountry,
            typeAliases,
            l.productId ? legacyTypes.get(profileKey(store.id, l.productId)) ?? null : null,
          )
          return {
            ...result,
            supplierProductId: resolveSupplierProductIdForLine(
              result.supplierProductId,
              l.selectedOptions,
              result.resolvedVia,
            ),
          }
        })(),
      }))

      const productLines = resolvedLines.filter(r => !isNonProductLine({
        sku: r.line.sku,
        productTitle: r.line.title,
        shopifyProductType: r.line.productType,
      }))
      const allProductLinesMapped = productLines.length > 0 &&
        productLines.every(r => !!r.pbResolve.supplierProductId)

      // Determine shipping zone via Product Mapping result only.
      let supplierIdForZone: string | undefined
      for (const r of resolvedLines) {
        const supplier = r.pbResolve.supplierProductId ? supplierProductById.get(r.pbResolve.supplierProductId) : null
        if (supplier) { supplierIdForZone = supplier.supplierId; break }
      }
      const overrides = supplierIdForZone ? overridesBySupplier[supplierIdForZone] : undefined
      const shippingZone = resolveZone(o.shippingCountry, overrides)

      const pl = computeOrderPL(
        {
          grossAmount: grossExcludingMarketplaceTax,
          totalFees,
          refundedAmount: o.refundedAmount,
          shippingZone,
          lines: resolvedLines.map(({ line, pbResolve }) => ({
            sku: line.sku,
            qty: line.quantity,
            unitPrice: line.unitPrice,
            isNonProductLine: isNonProductLine({
              sku: line.sku,
              productTitle: line.title,
              shopifyProductType: line.productType,
            }),
            resolvedSupplier: pbResolve.supplierProductId
              ? supplierProductById.get(pbResolve.supplierProductId) ?? null
              : null,
          })),
        },
        {},
      )
      if (pl.hasUnmappedSku) withUnmappedSku++
      const hasPendingMapping = hasUnresolvedProductLine(o.lines.map((l, idx) => ({
        sku: l.sku, productTitle: l.title, shopifyProductType: l.productType, resolvedSupplierId: pl.perLineCost[idx]?.resolvedSupplierId ?? null,
      })))

      // Read existing order to preserve manual status
      const existing = await prisma.order.findUnique({ where: { id: o.id }, select: { pipelineStatus: true, designReady: true, trelloCardId: true } })
      const existingLineLinks = new Map(storedLines.map(l => [l.shopifyLineId, l.designDriveLink]))
      const currentStatus = existing && isValidPipelineStatus(existing.pipelineStatus)
        ? existing.pipelineStatus as PipelineStatus
        : null

      const designInputs: DesignLineInputV2[] = resolvedLines.map((r, idx) => {
        const sp = r.pbResolve.supplierProductId ? supplierProductById.get(r.pbResolve.supplierProductId) : null
        return {
          index: idx,
          sku: r.line.sku,
          isNonProduct: isNonProductLine({ sku: r.line.sku, productTitle: r.line.title, shopifyProductType: r.line.productType }),
          requiresDesign: !!sp?.supplierId && !(r.line.productId && isDropshipLine(dropship.get(r.line.productId), r.line.selectedOptions, o.shippingCountry)),
          resolvedSupplierId: sp?.supplierId ?? null,
          supplierSku: sp?.sku ?? null,
          existingDesignLink: existingLineLinks.get(r.line.id) ?? null,
          customized: isLineCustomized({ customAttributes: r.line.customAttributes, previewCdnUrl: extractPreviewCdnUrl(r.line.customAttributes) }),
        }
      })
      const hasDesignLine = designInputs.some(d => !d.isNonProduct && d.requiresDesign)
      const designResolution = resolveOrderDesignByParent(designInputs, designEntries)
      const libraryDesignLinkByIndex = new Map(designResolution.lineLinks.map(l => [l.index, l.designLink]))

      // Re-evaluate order type every sync from per-line families (not sticky)
      const orderType = reduceOrderType(
        designInputs
          .filter(d => !d.isNonProduct && d.requiresDesign)
          .map(d => lineFamily({ customized: d.customized, designType: lineDesignType(d, designEntries) })),
      )
      const effectiveDesignReady = designResolution.orderDesignReady || (existing?.designReady === true && existing?.trelloCardId != null)

      const detected = autoDetectStatus({
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        cancelled: !!o.cancelledAt,
        hasUnmappedSku: hasPendingMapping,
        hasPendingMapping,
        hasCustomDesignLine: hasDesignLine,
        hasDesignLine,
        hasDesignReady: effectiveDesignReady,
        currentStatus,
      })

      await upsertOrderWithLines({
        id: o.id,
        projectId: store.projectId,
        storeId: store.id,
        shopifyOrderNumber: o.name,
        customerEmail: o.customerEmail,
        customerName: o.customerName,
        salesChannel: o.salesChannel ?? null,
        shippingCountry: o.shippingCountry,
        shippingState: o.shippingState,
        shippingStateCode: o.shippingStateCode,
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        currency: o.currency,
        grossAmount: grossExcludingMarketplaceTax,
        subtotalAmount: o.subtotal,
        shippingAmount: o.shipping,
        taxAmount: o.tax,
        expectedPayout: pl.expectedPayout,
        totalFees,
        refundedAmount: o.refundedAmount,
        defaultSupplierId: pl.hasUnmappedSku ? null : pl.defaultSupplierId,
        placedAt: new Date(o.createdAt),
        shopTimezone,
        pipelineStatus: detected,
        designReady: effectiveDesignReady,
        shippingZone,
        shippingName: o.shippingName,
        shippingAddress1: o.shippingAddress1,
        shippingAddress2: o.shippingAddress2,
        shippingCity: o.shippingCity,
        shippingZip: o.shippingZip,
        shippingPhone: o.shippingPhone,
        lines: o.lines.map((l, idx) => {
          const resolved = pl.perLineCost[idx]
          if (!resolved) throw new Error(`perLineCost[${idx}] missing for order ${o.id}`)
          return {
            shopifyLineId: l.id,
            sku: l.sku,
            variantTitle: l.variantTitle,
            productTitle: l.title,
            qty: l.quantity,
            linePosition: idx + 1,
            unitPrice: l.unitPrice,
            resolvedSupplierId: resolved.resolvedSupplierId,
            resolvedBaseCost: resolved.resolvedBaseCost,
            // Snapshot the order-level shipping breakdown on each line for reporting flexibility
            resolvedShipFirst: pl.resolvedShipFirst,
            resolvedShipAdditional: pl.resolvedShipAdditional,
            resolvedImportTax: pl.resolvedImportTaxPerUnit,
            previewCdnUrl: extractPreviewCdnUrl(l.customAttributes),
            shopifyVariantId: l.variantId,
            shopifyProductType: l.productType,
            variantOptions: Object.keys(l.selectedOptions).length > 0 ? JSON.stringify(l.selectedOptions) : null,
            resolvedSupplierSku: resolved.resolvedSupplierId
              ? (resolvedLines[idx]?.pbResolve.supplierProductId
                ? supplierProductById.get(resolvedLines[idx].pbResolve.supplierProductId!)?.sku ?? null
                : null)
              : null,
            designDriveLink: libraryDesignLinkByIndex.get(idx) ?? null,
            customized: designInputs[idx]?.customized ?? false,
            imageUrl: l.imageUrl ?? null,
            imageIsVariant: l.imageUrl ? !!l.imageIsVariant : null,
            shopifyProductId: l.productId ?? null,
            dropship: !!l.productId && isDropshipLine(dropship.get(l.productId), l.selectedOptions, o.shippingCountry),
            customAttributesJson: (l.customAttributes.length > 0 || l.productUrl)
              ? JSON.stringify(l.productUrl ? [...l.customAttributes, { key: '_product_url', value: l.productUrl }] : l.customAttributes)
              : null,
          }
        }),
      })

      try {
        const customall = await fillCustomallFields([o.id], { throttle: true })
        if (customall.failed > 0) errors.push(`Customall text ${o.name}: ${customall.errors[0]}`)
      } catch (e: any) { errors.push(`Customall text ${o.name}: ${e.message}`) }

      // Persist re-evaluated order type on every sync (non-sticky)
      const existingOrder = await prisma.order.findUnique({
        where: { id: o.id },
        select: { trelloCardId: true },
      })
      await prisma.order.update({ where: { id: o.id }, data: { orderType } })

      // Auto-create task rows for missing non-custom designs
      for (const m of designResolution.missing) {
        const li = designInputs[m.index]
        if (!li || li.customized || !m.sku || !m.supplierId) continue
        await upsertTaskEntry({
          sku: m.sku, supplierId: m.supplierId,
          trelloCardId: existingOrder?.trelloCardId ?? null,
        })
      }

      if (!allProductLinesMapped && existingOrder?.trelloCardId) {
        await prisma.order.update({
          where: { id: o.id },
          data: {
            trelloCardId: null,
            trelloCardUrl: null,
            designReady: false,
            designDriveLink: null,
          },
        })
      }

      // Create Trello card if needed
      if (
        trelloConfig &&
        allProductLinesMapped &&
        existingOrder?.trelloCardId == null &&
        shouldCreateCard(o.name, trelloConfig.syncFromOrderName)
      ) {
        // A design card is needed whenever any design line is unresolved.
        // (CUSTOM/customized lines always land in `missing`; NON_CUSTOM/DUAL/MIXED
        // only when a parent design is missing.)
        const needsCard = designResolution.missing.length > 0

        if (needsCard) {
          try {
            const cardLines = o.lines.map((l, idx) => {
              const spId = resolvedLines[idx]?.pbResolve.supplierProductId ?? null
              const sp = spId ? supplierProductById.get(spId) : null
              const raw = spId ? rawSupplierProductById.get(spId) : null
              return {
                sku: l.sku,
                productTitle: l.title,
                shopifyProductType: l.productType,
                customAttributes: l.customAttributes,
                productTags: l.productTags,
                productUrl: l.productUrl ?? null,
                variantId: l.variantId,
                variantTitle: l.variantTitle,
                qty: l.quantity,
                supplierName: sp ? supplierNameById.get(sp.supplierId) ?? null : null,
                designTemplateUrl: raw?.designTemplateUrl ?? null,
              }
            })
            const { name: cardName, desc } = buildTrelloCardContent(o.name, cardLines, orderType === 'CUSTOM' ? 'CUSTOM' : 'NON_CUSTOM', masterArtworkBySku)
            const card = await createTrelloCard(trelloConfig, cardName, desc)
            await prisma.order.update({
              where: { id: o.id },
              data: { trelloCardId: card.id, trelloCardUrl: card.url },
            })

            // Attach preview images for customized orders so designers see mockups directly on the card
            if (orderType === 'CUSTOM' || orderType === 'MIXED') {
              const productCardLines = cardLines.filter(l => l.sku)
              for (let idx = 0; idx < productCardLines.length; idx += 1) {
                const l = productCardLines[idx]
                const preview = extractPreviewCdnUrl(l.customAttributes)
                if (preview) {
                  await addAttachmentToCard(trelloConfig, card.id, preview, `🖼 Preview – ${l.sku ?? 'N/A'}`)
                    .catch(e => errors.push(`Trello attach preview failed for ${o.name}: ${e.message}`))
                }
                const designLink = customerDesignLink(l)
                if (designLink) {
                  await addAttachmentToCard(trelloConfig, card.id, designLink, `🎨 Customer design – ${l.sku ?? 'N/A'}`)
                    .catch(e => errors.push(`Trello attach design link failed for ${o.name}: ${e.message}`))
                }
              }
            }

            // Link every missing, non-customized design line to this card (all order types).
            for (const m of designResolution.missing) {
              const li = designInputs[m.index]
              if (!li || li.customized || !m.sku || !m.supplierId) continue
              await prisma.skuSupplierDesign.upsert({
                where: { sku_supplierId: { sku: m.sku, supplierId: m.supplierId } },
                create: {
                  sku: m.sku, supplierId: m.supplierId,
                  trelloCardId: card.id, source: 'TRELLO', ready: false,
                  matchMode: 'VARIANT', designType: 'NON_CUSTOM',
                },
                update: { trelloCardId: card.id },
              })
            }
          } catch (e: any) {
            errors.push(`Trello card creation failed for ${o.name}: ${e.message}`)
          }
        }
      }

      try { await syncDesignTasks(o.id) } catch (e: any) { errors.push(`design tasks ${o.name}: ${e.message}`) }

      totalSynced++
    }
    cursor = page.hasNextPage ? page.endCursor : null
  } while (cursor)

  await prisma.shopifyStore.update({
    where: { id: store.id },
    data: {
      lastSyncAt: new Date(),
      ...(fetchFailed ? {} : { syncSinceDate: new Date() }),
      ...(shopTimezone ? { ianaTimezone: shopTimezone } : {}),
    },
  })

  const result: StoreOrderSyncResult = {
    totalSynced,
    withUnmappedSku,
    errors,
    projectId: store.projectId,
    projectName: store.project.name,
    fromOrderName,
    skippedBeforeFromOrder,
  }
  if (fetchFailed || (errors.length > 0 && totalSynced === 0)) throw new StoreOrderSyncError(errors[0], 502, result)
  return result
}
