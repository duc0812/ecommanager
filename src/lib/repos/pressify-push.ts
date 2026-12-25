import { prisma } from '@/lib/db'
import { isOwnDesignLink } from '@/lib/design-links'
import { isNonProductLine } from '@/lib/order-lines'
import { isLineApproved, ensurePublicToken, publicArtworkUrl } from '@/lib/public-artwork'
import { currentFiles } from '@/lib/task-files'
import { countryCodeOf, resolveStateCode } from '@/lib/shipping-address'
import { parseShipCountries, type PreviewIssue, type PreviewLine, type PushPreview } from '@/lib/pgprints-shared'
import { hashPayload, PushError } from '@/lib/repos/pgprints-push'
import { logHandoffEvent, markPushExported, nextExternalOrderId, planPushLines } from '@/lib/repos/push-export'
import { applyRealSupplierCostSafely } from '@/lib/repos/supplier-real-cost'
import {
  ACTIVE_STATUSES, CLOSED_PIPELINE, UNKNOWN_RESULT_GRACE_MS, checkOrderForPush, closeCancelledPush, collectLineFiles,
  isActive, latestPush, loadOrderForPush, reservePush, toPushViews, upsertLineTracking, viewOf, type PushRow,
} from '@/lib/repos/supplier-push-core'
import {
  catalog, printSide, printSizes, createOrder, findOrderId, readOrder, cancelOrder, PressifyError,
  type LineItem, type PrintSize, type Variant,
} from '@/lib/pressify'
import { findPressifySupplier, pressifyKey } from '@/lib/pressify-settings'

const NO_KEY = 'Chưa lưu Store API key của store này ở Setup › Fulfill › Pressify'
const DUPLICATE = 'Đã có lần gửi Pressify đang hiệu lực. Hãy cập nhật trạng thái.'
const sideOf = (area: string, sizes: PrintSize[]) => {
  const sides = Array.from(new Set(sizes.map(s => s.side)))
  return sides.length === 1 && /^(artwork|print)$/i.test(area.trim()) ? sides[0] : printSide(area)
}
const mockupFields: Record<string, 'mockup' | 'mockup_back' | 'mockup_sleeve_left' | 'mockup_sleeve_right'> = {
  front: 'mockup', back: 'mockup_back', sleeve_left: 'mockup_sleeve_left', sleeve_right: 'mockup_sleeve_right',
}

type Built = { preview: PushPreview; rawBody: string | null; externalOrderId: string; supplierId: string | null }

async function prepare(order: NonNullable<Awaited<ReturnType<typeof loadOrderForPush>>>, key: string | null): Promise<Built> {
  const supplier = await findPressifySupplier()
  const orderId = order.id
  const pushes = supplier ? await prisma.supplierOrderPush.findMany({
    where: { orderId, supplierId: supplier.id }, orderBy: { createdAt: 'desc' },
  }) : []
  const own = order.lines.filter(l => !!supplier && supplier.id === l.resolvedSupplierId && !isNonProductLine(l))
  const plan = planPushLines(order, own.filter(l => !l.dropship), pushes)
  const active = plan.later ? null : pushes.find(p => isActive(p.status)) ?? null
  // ref_id is unique across all Pressify sellers, not just within a single store.
  const orderNo = order.shopifyOrderNumber.replace(/^#/, '')
  const ref = `EC-${orderNo}-${hashPayload(order.storeId + '/' + orderId).slice(0, 12)}`
  const externalOrderId = await nextExternalOrderId(ref, { orderId, supplierId: supplier?.id ?? null, later: plan.later })
  const issues: PreviewIssue[] = []
  const error = (code: string, message: string, refId?: string) => { issues.push({ level: 'error', code, message, refId }) }
  const warning = (code: string, message: string, refId?: string) => { issues.push({ level: 'warning', code, message, refId }) }
  const { baseUrl, keyOf } = await checkOrderForPush(order, supplier, {
    name: 'Pressify', active, externalOrderId, lines: plan.lines, held: plan.held,
  }, { error, warning })
  if (!key) error('NO_CREDENTIALS', NO_KEY)
  if (!plan.lines.length) error('NO_LINES', 'Không có dòng in nào của Pressify để gửi')
  if (own.some(l => l.dropship && !l.exportedAt)) warning('DROPSHIP', 'Các dòng dropship không gửi qua Pressify')
  if (order.pipelineStatus === 'FULFILLED' || order.fulfillmentStatus?.toUpperCase() === 'FULFILLED') {
    const parcel = await prisma.shipment.count({ where: { orderId, shopifyLineId: { in: plan.lines.map(l => l.shopifyLineId) }, trackingNumber: { not: null } } })
    if (parcel || order.lines.filter(l => !isNonProductLine(l)).length < 2) error('FULFILLED', 'Đơn đã giao hoặc dòng đã có vận đơn')
  }

  const country = countryCodeOf(order.shippingCountry)
  const state = resolveStateCode({ countryCode: country, stateCode: order.shippingStateCode, state: order.shippingState })
    || order.shippingState?.trim() || ''
  const address = {
    name: order.shippingName?.trim() || order.customerName?.trim() || '',
    street1: order.shippingAddress1?.trim() || '',
    // Pressify reads street2 even when the recipient has no second address line.
    street2: order.shippingAddress2?.trim() ?? '',
    city: order.shippingCity?.trim() || '', state, zip: order.shippingZip?.trim() || '', country: country || '',
    phone: order.shippingPhone?.trim() || undefined,
  }
  for (const field of ['name', 'street1', 'city', 'state', 'zip', 'country'] as const) {
    if (!address[field]) error('ADDRESS', `Thiếu thông tin giao hàng (${field})`)
  }
  if (Object.values(address).some(v => v?.includes('*'))) error('ADDRESS_MASKED', 'Địa chỉ bị che. Cần địa chỉ đầy đủ để Pressify mua nhãn.')
  if (country === 'US' && !/^[A-Z]{2}$/.test(state)) error('ADDRESS_STATE', 'Mã bang Mỹ cần hai chữ cái')
  if (country && country !== 'US') warning('INTERNATIONAL', 'Giao ngoài Mỹ có thể phát sinh phí vận chuyển quốc tế')

  const products = supplier ? await prisma.supplierProduct.findMany({
    where: { supplierId: supplier.id, sku: { in: plan.lines.map(l => l.resolvedSupplierSku ?? '') } },
    select: { sku: true, apiSku: true, apiShipCountries: true, apiShipClass: true, printTemplate: { select: { id: true, supplierId: true, dpi: true } } },
  }) : []
  const variants = new Map<number, { variant: Variant; sizes: PrintSize[] }>()
  const lines: PreviewLine[] = []
  const items: LineItem[] = []
  const methods = new Set<string>()
  for (const l of plan.lines) {
    const refId = keyOf(l)
    const fail = (code: string, message: string) => error(code, `${refId} · ${message}`, refId)
    const task = order.designTasks.find(t => t.shopifyLineId === l.shopifyLineId)
    const files = order.artworks.filter(a => a.shopifyLineId === l.shopifyLineId)
    const approved = isLineApproved(l, task) && isOwnDesignLink(l.designDriveLink, files, task?.driveFolderUrl)
    if (!approved) fail('NOT_APPROVED', 'Cần thiết kế đã duyệt của chính dòng này')
    const product = products.find(p => p.sku === l.resolvedSupplierSku)
    const apiSku = product?.apiSku?.trim() || null
    const id = Number(apiSku)
    if (!apiSku || !/^[1-9]\d*$/.test(apiSku) || !Number.isSafeInteger(id)) {
      fail('NO_API_SKU', 'Ghép variant_id tại Setup › Fulfill › Pressify')
    } else if (!active && !variants.has(id)) {
      try {
        const [variant] = await catalog(id)
        if (!variant) fail('VARIANT', `Pressify không bán variant_id ${id}`)
        else variants.set(id, { variant, sizes: await printSizes(variant) })
      } catch (e) {
        fail('CATALOG', e instanceof PressifyError ? e.message : 'Không xác minh được catalog Pressify')
      }
    }
    const hit = variants.get(id)
    const method = product?.apiShipClass?.trim() || 'standard'
    if (!['standard', 'priority'].includes(method)) fail('SHIP_METHOD', 'Chỉ chọn ship standard hoặc priority')
    methods.add(method)
    const shipCountries = parseShipCountries(product?.apiShipCountries)
    if (shipCountries.length && !shipCountries.includes(country || '')) fail('SHIP_COUNTRY', `SKU này chỉ giao tới ${shipCountries.join(', ')}`)
    if (!Number.isSafeInteger(l.qty) || l.qty < 1) fail('QUANTITY', 'Số lượng không hợp lệ')
    if (l.designNote?.trim()) warning('DESIGN_NOTE', `${refId} có ghi chú nội bộ. Liên hệ xưởng riêng nếu cần.`, refId)

    const found = await collectLineFiles(l, files, { refId, approved, baseUrl, supplierName: 'Pressify' }, { error, warning })
    const local = product?.printTemplate
    const missingSizes = hit?.sizes.length === 0
    if (missingSizes) {
      if (!local || local.id !== found.templateId || local.supplierId !== supplier?.id || local.dpi !== 300) {
        fail('NO_PRESSIFY_SIZE', 'Pressify chưa công bố khổ in. Gán rập Pressify 300 dpi đúng biến thể trực tiếp vào SKU trước khi gửi.')
      } else {
        warning('LOCAL_SIZE', `${refId} · Pressify chưa công bố khổ in. Đối chiếu theo rập đã gán cho SKU “${found.templateName}”.`, refId)
      }
    }
    const item: LineItem = {
      variant_id: id, quantity: l.qty,
      // Pressify reads product_name unconditionally, including for variants without a text SKU.
      product_name: l.productTitle?.trim() || hit?.variant.product_name || hit?.variant.sku || `PF-${id}`,
      print_files: [],
    }
    for (const file of found.files) {
      if (!file.artworkId) continue
      if (file.mimeType !== 'image/png' || !file.publicUrl?.startsWith('https://')) {
        fail('PRINT_PNG', `${file.area} cần file PNG tải trực tiếp bằng HTTPS`)
        continue
      }
      if (!hit) continue
      const side = sideOf(file.area, hit.sizes)
      if (side === 'back' && /\bhat\b/i.test(hit.variant.style)) {
        fail('PRINT_SIDE', 'Pressify không nhận in mặt sau của mũ')
        continue
      }
      // Only use a named area of the assigned template when Pressify explicitly returns an empty list.
      const options = missingSizes && file.expectedWidthPx && file.expectedHeightPx
        ? [{ width: file.expectedWidthPx, height: file.expectedHeightPx }]
        : hit.sizes.filter(s => s.side === side)
      if (missingSizes && (!side || !options.length)) {
        fail('PRINT_SIDE', `Đặt tên mặt in rõ ràng và khai báo khổ cho vùng “${file.area}” trên rập của SKU.`)
        continue
      }
      if (!side || !options.length) {
        fail('PRINT_SIDE', `Không xác định được mặt “${file.area}” cho ${hit.variant.sku}. Chọn ${Array.from(new Set(hit.sizes.map(s => s.side))).join(', ')}.`)
        continue
      }
      if (item.print_files.some(p => p.key === side)) fail('DUPLICATE_SIDE', `Có nhiều file cho mặt ${side}`)
      if (!options.some(s => s.width === file.widthPx && s.height === file.heightPx)) {
        fail('PRINT_SIZE', `${file.area} cần khổ ${options.map(s => `${s.width}×${s.height}`).join(' hoặc ')} px`)
      }
      item.print_files.push({ key: side, url: file.publicUrl })
    }
    const mockups = currentFiles(files, 'MOCKUP').filter(a => ['image/jpeg', 'image/png'].includes(a.mimeType))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    if (!mockups.length) fail('NO_MOCKUP', 'Cần mockup PNG hoặc JPEG đã duyệt trên dòng này')
    if (baseUrl && approved) {
      for (const mock of mockups) {
        const side = printSide(mock.printArea.replace(/^mockup[\s_-]+/i, ''))
        const field = mockupFields[side || 'front'] ?? 'mockup'
        if (!item[field]) item[field] = publicArtworkUrl(baseUrl, await ensurePublicToken(mock.id), mock)
      }
    }
    items.push(item)
    lines.push({
      refId, lineId: l.id, shopifyLineId: l.shopifyLineId, linePosition: l.linePosition, productTitle: l.productTitle,
      variantTitle: l.variantTitle, quantity: l.qty, supplierSku: l.resolvedSupplierSku, apiSku,
      shipClass: method, shipClassSource: product?.apiShipClass ? 'product' : 'default', shipCountries,
      templateName: [hit?.variant.sku, found.templateName].filter(Boolean).join(' · ') || null,
      mockupUrl: found.mockupUrl, designNote: l.designNote, files: found.files,
    })
  }
  if (methods.size > 1) error('MIXED_SHIP', 'Tất cả các dòng Pressify cần cùng cách vận chuyển')
  const payload = items.length && !active ? {
    ref_id: externalOrderId, order_status: 'new_order', shipping_method: Array.from(methods)[0],
    address, line_items: items,
  } : null
  const rawBody = payload ? JSON.stringify(payload) : null
  const history = await toPushViews(pushes)
  let quote: number | null = null
  const pending = pushes.find(p => isActive(p.status))
  if (pending?.responseJson && pending.totalCost === null) {
    try {
      const estimate = JSON.parse(pending.responseJson).estimate
      if (typeof estimate === 'number') quote = estimate
    } catch {}
  }
  return {
    rawBody, externalOrderId, supplierId: supplier?.id ?? null,
    preview: {
      order: { id: orderId, shopifyOrderNumber: order.shopifyOrderNumber, pipelineStatus: order.pipelineStatus, storeName: order.store.project?.name ?? order.store.shop },
      supplier, pushEnabled: !!key, hasCredentials: !!key, canPush: !!rawBody && !issues.some(i => i.level === 'error'),
      ...(quote !== null ? { pressifyEstimate: quote } : {}),
      payload, payloadHash: rawBody && key ? hashPayload(JSON.stringify([key, rawBody])) : null,
      lines, issues, balance: null, activePush: history.find(p => isActive(p.status)) ?? null, laterSend: plan.later, history,
    },
  }
}

export async function buildPressifyPush(orderId: string) {
  const order = await loadOrderForPush(orderId)
  return order ? prepare(order, await pressifyKey(order.storeId)) : null
}

export async function pushPressifyOrder(orderId: string, input: { payloadHash: string; userId: string | null }) {
  const order = await loadOrderForPush(orderId)
  if (!order) throw new PushError('Không tìm thấy đơn', 404, 'NOT_FOUND')
  const key = await pressifyKey(order.storeId)
  if (!key) throw new PushError(NO_KEY, 400, 'NO_CREDENTIALS')
  const { preview, rawBody, supplierId, externalOrderId } = await prepare(order, key)
  if (preview.activePush && !preview.laterSend) throw new PushError(DUPLICATE, 409, 'DUPLICATE')
  if (!preview.canPush || !rawBody || !supplierId) {
    const errors = preview.issues.filter(i => i.level === 'error')
    throw new PushError(errors[0]?.message ?? 'Chưa đủ điều kiện gửi Pressify', 422, 'NOT_ELIGIBLE', errors)
  }
  if (input.payloadHash !== preview.payloadHash) throw new PushError('Đơn hoặc tài khoản đã thay đổi. Xem lại trước khi gửi.', 409, 'PAYLOAD_CHANGED')
  const reserved = await reservePush({
    orderId, supplierId, externalOrderId, requestJson: rawBody, userId: input.userId,
    lines: preview.lines.map(l => ({ id: l.lineId, shopifyLineId: l.shopifyLineId })),
  }, DUPLICATE)
  let result
  try {
    result = await createOrder(key, rawBody)
  } catch (e) {
    const refused = e instanceof PressifyError && !e.uncertain
    const reason = e instanceof PressifyError ? e.message : 'Lỗi kết nối Pressify'
    const error = refused ? reason : `${reason}. Cập nhật trạng thái để đối chiếu trước khi gửi lại.`
    await prisma.supplierOrderPush.updateMany({
      where: { id: reserved.id, status: 'SENDING' }, data: { error, ...(refused ? { status: 'FAILED', activeKey: null } : {}) },
    })
    throw new PushError(error, refused ? 502 : 504, refused ? 'CREATE_FAILED' : 'UNKNOWN_RESULT')
  }
  // price.total is a quote. Only the later paid_cost belongs on the costed lines.
  const created = await prisma.supplierOrderPush.updateMany({
    where: { id: reserved.id, status: 'SENDING' },
    data: { status: 'CREATED', supplierInternalId: result.id, supplierOrderCode: result.id, remoteStatus: 'pending', error: null,
      shippingFee: result.shipping, responseJson: JSON.stringify(result) },
  })
  const exported = !!created.count && await markPushExported({ ...reserved, orderId, supplierId, pushedById: input.userId })
  if (exported) await logHandoffEvent(orderId, `Đã gửi Pressify · ${result.id}`, input.userId)
  return { push: await viewOf(reserved.id), exported }
}

async function latest(orderId: string, includeFailed = false) {
  const supplier = await findPressifySupplier()
  const push = supplier && (await latestPush(orderId, supplier.id, ACTIVE_STATUSES)
    ?? (includeFailed ? await latestPush(orderId, supplier.id, ['FAILED']) : null))
  if (!push) throw new PushError('Không tìm thấy lần gửi Pressify', 404, 'NOT_FOUND')
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { storeId: true } })
  const key = await pressifyKey(order.storeId)
  if (!key) throw new PushError(NO_KEY, 400, 'NO_CREDENTIALS')
  return { key, push }
}

export async function cancelPressifyPush(orderId: string) {
  const { key, push } = await latest(orderId)
  if (!push.supplierInternalId || push.status !== 'CREATED') throw new PushError('Cập nhật trạng thái trước khi huỷ', 409, 'UNKNOWN_RESULT')
  try {
    const remote = await readOrder(key, push.supplierInternalId, push.externalOrderId)
    if (remote.status !== 'cancelled') {
      if (Date.now() - push.pushedAt.getTime() >= 3600000) throw new PushError('Đã quá 60 phút để huỷ đơn Pressify', 409, 'CANCEL_EXPIRED')
      await cancelOrder(key, remote)
    }
  } catch (e) {
    if (e instanceof PressifyError) throw new PushError(e.message, e.uncertain ? 504 : 409, 'CANCEL_FAILED')
    throw e
  }
  const exportReverted = await closeCancelledPush(push, 'Đã huỷ đơn Pressify')
  await prisma.supplierOrderPush.updateMany({ where: { id: push.id, status: 'CANCELLED' }, data: { remoteStatus: 'cancelled', error: null } })
  return { push: await viewOf(push.id), exportReverted }
}

async function refreshOne(key: string, push: PushRow) {
  const lastSyncedAt = new Date()
  const id = push.supplierInternalId || await findOrderId(key, push.externalOrderId, push.pushedAt)
  if (!id) {
    if (push.status === 'SENDING' && Date.now() - push.pushedAt.getTime() > UNKNOWN_RESULT_GRACE_MS) {
      await prisma.supplierOrderPush.updateMany({
        where: { id: push.id, status: 'SENDING', pushedAt: push.pushedAt },
        data: { lastSyncedAt, status: 'FAILED', activeKey: null, error: 'Không thấy đơn trong Pressify. Lần gửi sau sẽ dùng lại cùng mã.' },
      })
    }
    return { found: false, shipments: 0 }
  }
  const recovering = !push.supplierInternalId
  const remote = await readOrder(key, id, push.externalOrderId, recovering ? JSON.parse(push.requestJson).line_items : undefined)
  const cancelled = remote.status === 'cancelled'
  const error = cancelled ? 'Pressify đã huỷ. Bấm Huỷ để đưa đơn về chờ gửi.'
    : remote.status === 'wrongsize' ? 'Pressify báo sai khổ file. Liên hệ xưởng để sửa.' : null
  const updated = await prisma.supplierOrderPush.updateMany({
    where: { id: push.id, status: push.status, pushedAt: push.pushedAt },
    data: {
      status: 'CREATED', supplierInternalId: id, supplierOrderCode: id, remoteStatus: remote.status, lastSyncedAt, error,
      totalCost: remote.paidCost ?? push.totalCost, shippingFee: remote.shipping ?? push.shippingFee,
      ...(push.status === 'FAILED' ? { activeKey: `${push.orderId}::${push.supplierId}` } : {}),
    },
  })
  if (!updated.count) return { found: true, shipments: 0 }
  if (recovering && !cancelled && await markPushExported(push)) await logHandoffEvent(push.orderId, `Đã đối chiếu đơn Pressify · ${id}`, push.pushedById)
  if (remote.paidCost !== null && !cancelled) await applyRealSupplierCostSafely(push.orderId, push.supplierId, status => status === 'cancelled')
  const number = remote.tracking
  const shipments = number && remote.status === 'shipped'
    ? await upsertLineTracking(push, () => ({ number, company: remote.carrier })) : 0
  return { found: true, shipments }
}

export async function refreshPressifyPush(orderId: string) {
  const { key, push } = await latest(orderId, true)
  try {
    const result = await refreshOne(key, push)
    return { push: await viewOf(push.id), ...result }
  } catch (e) {
    if (e instanceof PressifyError) throw new PushError(e.message, e.uncertain ? 504 : 502, 'REFRESH_FAILED')
    throw e
  }
}

export async function syncPressifyTracking() {
  const supplier = await findPressifySupplier()
  if (!supplier) return { pushes: 0, found: 0, shipments: 0, skipped: 'no Pressify supplier' }
  const pushes = await prisma.supplierOrderPush.findMany({
    where: {
      supplierId: supplier.id, status: { in: ACTIVE_STATUSES }, pushedAt: { gte: new Date(Date.now() - 90 * 86400000) },
      order: { pipelineStatus: { notIn: ['FULFILLED', ...CLOSED_PIPELINE] } },
    },
    include: { order: { select: { storeId: true } } }, orderBy: { lastSyncedAt: 'asc' },
  })
  let found = 0, shipments = 0, failed = 0
  const keys = new Map<string, string | null>()
  for (const push of pushes) {
    const storeId = push.order.storeId
    if (!keys.has(storeId)) keys.set(storeId, await pressifyKey(storeId))
    const key = keys.get(storeId)
    if (!key) { failed++; continue }
    try {
      const result = await refreshOne(key, push)
      if (result.found) found++
      shipments += result.shipments
    } catch (e) {
      failed++
      if (e instanceof PressifyError && e.status === 429) break
    }
    // Pressify allows 10 detail requests per second per IP.
    if (pushes.length > 1) await new Promise(resolve => setTimeout(resolve, 115))
  }
  return { pushes: pushes.length, found, shipments, ...(failed ? { error: `Chưa cập nhật được ${failed} lần gửi Pressify` } : {}) }
}
