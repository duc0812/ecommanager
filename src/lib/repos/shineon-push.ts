import { createHash, createHmac, timingSafeEqual } from 'crypto'
import { prisma } from '@/lib/db'
import { DROPSHIP_PUSH_REFUSAL } from '@/lib/dropship'
import { logHandoffEvent, markPushExported, nextExternalOrderId, planPushLines } from '@/lib/repos/push-export'
import { countryCodeOf, resolveStateCode } from '@/lib/shipping-address'
import { isNonProductLine } from '@/lib/order-lines'
import { isLineApproved } from '@/lib/public-artwork'
import { PushError, hashPayload } from '@/lib/repos/pgprints-push'
import {
  ACTIVE_STATUSES, CLOSED_PIPELINE, UNKNOWN_RESULT_GRACE_MS, activeKeyFor, checkOrderForPush, closeCancelledPush, collectLineFiles,
  isActive, isUniqueViolation, latestPush, loadOrderForPush, reservePush, toPushViews, upsertLineTracking, viewOf, type PushRow,
} from '@/lib/repos/supplier-push-core'
import {
  SHINEON_HOLD_LABEL, ShineonError, cancelOrder, createOrder, engravingLinesOf, findOrderByExternalId, findSku, getOrder, isCancelled, isCancelledLabel, isOnHold,
  isShineonSupplier, listSkus, mayCarryTracking, readyOrder, remoteStatusOf, shippingMethodOf, skuSpecOf, trackingByLine, whoami,
  type ShineonLineItem, type ShineonOrder, type ShineonOrderPayload, type ShineonSku,
} from '@/lib/shineon'
import { getShineonSettings, hasShineonKey } from '@/lib/shineon-settings'
import { productsWithSuggestions } from '@/lib/repos/suppliers'
import { applyRealSupplierCostSafely } from '@/lib/repos/supplier-real-cost'
import { parseShipCountries, type PreviewIssue, type PreviewLine, type PushPreview, type PushView } from '@/lib/pgprints-shared'

const NAME = 'ShineOn'
const DUPLICATE_MESSAGE = 'Đơn này đã có một lần gửi ShineOn đang hiệu lực — không gửi trùng'
const NO_KEY_MESSAGE = 'Chưa lưu API token ShineOn ở Setup › Fulfill'
const TRACKING_WINDOW_DAYS = 90
// A shipment notification only asks for a refresh; one that lands right after another is skipped.
const NOTIFY_MIN_GAP_MS = 30_000
// ShineOn refuses an address without these; the US, Canada and Australia also need a state code.
const STATE_REQUIRED = ['US', 'CA', 'AU']
const WEBHOOK_PATH = '/api/public/shineon/shipment'

export async function findShineonSupplier(): Promise<{ id: string; name: string; code: string } | null> {
  const all = await prisma.supplier.findMany({ select: { id: true, name: true, code: true, apiType: true, isActive: true } })
  const hits = all.filter(isShineonSupplier)
  const pick = hits.find(s => s.isActive) ?? hits[0]
  return pick ? { id: pick.id, name: pick.name, code: pick.code } : null
}

async function keyOrThrow(): Promise<string> {
  const settings = await getShineonSettings()
  if (!settings.apiKey) throw new PushError(NO_KEY_MESSAGE, 400, 'NO_CREDENTIALS')
  return settings.apiKey
}

/** The key in the shipment notification URL, so only ShineOn (which got it with the order) can ask for a refresh. */
export function shipmentWebhookKey(): string | null {
  const secret = process.env.AUTH_SECRET
  return secret ? createHmac('sha256', secret).update('shineon-shipment-notification').digest('hex').slice(0, 32) : null
}

export function isShipmentWebhookKey(given: string | null | undefined): boolean {
  const expected = shipmentWebhookKey()
  if (!expected || !given) return false
  const a = createHash('sha256').update(given, 'utf8').digest()
  const b = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(a, b)
}

type ProductRow = { sku: string; apiSku: string | null; apiShipClass: string | null; apiShipCountries: string | null; requiresDesign: boolean }

/** The ShineOn SKU ("SO-…") of a tool SKU. ShineOn matches it exactly, so there is no fallback to the tool SKU. */
export const shineonSkuOf = (p: { apiSku?: string | null } | undefined) => p?.apiSku?.trim() || null

/** Our line reference in ShineOn: the line key, with the send's "-R2" when the order goes again under a new number. */
export function storeLineItemIdOf(refId: string, orderNo: string, externalOrderId: string): string {
  const suffix = externalOrderId.startsWith(orderNo) ? externalOrderId.slice(orderNo.length) : `-${externalOrderId}`
  return `${refId}${suffix}`
}

export type ShineonEstimate = { goods: number | null; wallet: number | null; note: string }

export type BuiltShineonPush = { preview: PushPreview & { estimate: ShineonEstimate | null }; rawBody: string | null; externalOrderId: string; supplierId: string | null }

export async function buildShineonPush(orderId: string): Promise<BuiltShineonPush | null> {
  const order = await loadOrderForPush(orderId)
  if (!order) return null

  const settings = await getShineonSettings()
  const hasKey = hasShineonKey(settings)
  const supplier = await findShineonSupplier()
  const issues: PreviewIssue[] = []
  const error = (code: string, message: string, refId?: string) => { issues.push({ level: 'error', code, message, refId }) }
  const warning = (code: string, message: string, refId?: string) => { issues.push({ level: 'warning', code, message, refId }) }

  const orderNo = order.shopifyOrderNumber.replace(/^#/, '')
  const pushes: PushRow[] = supplier
    ? await prisma.supplierOrderPush.findMany({ where: { orderId, supplierId: supplier.id }, orderBy: { createdAt: 'desc' } })
    : []
  const own = order.lines.filter(l => !isNonProductLine(l) && !!supplier && l.resolvedSupplierId === supplier.id)
  const plan = planPushLines(order, own.filter(l => !l.dropship), pushes)
  const active = plan.later ? null : pushes.find(p => isActive(p.status)) ?? null
  const externalOrderId = await nextExternalOrderId(orderNo, { orderId, supplierId: supplier?.id ?? null, later: plan.later })
  const pushLines = plan.lines

  if (!hasKey) error('NO_CREDENTIALS', NO_KEY_MESSAGE)
  const { baseUrl, keyOf } = await checkOrderForPush(order, supplier, { name: NAME, active, externalOrderId, lines: pushLines, held: plan.held }, { error, warning })
  for (const l of own) if (l.dropship && !l.exportedAt) warning('DROPSHIP', `${keyOf(l)}: ${DROPSHIP_PUSH_REFUSAL} — dòng này không gửi qua API`, keyOf(l))
  const webhookKey = shipmentWebhookKey()
  if (!webhookKey) error('WEBHOOK_KEY', 'Server chưa có AUTH_SECRET — không dựng được link ShineOn báo giao hàng')

  const supplierSkus = Array.from(new Set(pushLines.map(l => l.resolvedSupplierSku).filter((x): x is string => !!x)))
  const products: ProductRow[] = supplier && supplierSkus.length
    ? await prisma.supplierProduct.findMany({
        where: { supplierId: supplier.id, sku: { in: supplierSkus } },
        select: { sku: true, apiSku: true, apiShipClass: true, apiShipCountries: true, requiresDesign: true },
      })
    : []
  const productBySku = new Map(products.map(p => [p.sku, p]))

  // Prices are ShineOn's own, so a send is priced from what the account's SKU list says today.
  const catalog = new Map<string, ShineonSku>()
  if (hasKey && !active) {
    let all: Promise<ShineonSku[]> | null = null
    const allSkus = () => (all ??= listSkus(settings.apiKey!))
    for (const sku of Array.from(new Set(products.map(shineonSkuOf).filter((s): s is string => !!s)))) {
      try {
        const hit = await findSku(settings.apiKey!, sku, allSkus)
        if (hit) catalog.set(sku, hit)
        else error('SO_SKU', `ShineOn không có SKU "${sku}" trong tài khoản — sửa SKU ShineOn ở Setup › Fulfill › ShineOn › Ghép SKU`)
      } catch (e: any) {
        error('SO_SKU', `Không đọc được SKU "${sku}" từ ShineOn: ${e?.message ?? e}`)
      }
    }
  }

  const countryCode = countryCodeOf(order.shippingCountry)
  const lines: PreviewLine[] = []
  const lineItems: ShineonLineItem[] = []
  const methods = new Set<string | null>()
  let goods: number | null = 0

  for (const l of pushLines) {
    const refId = keyOf(l)
    const task = order.designTasks.find(t => t.shopifyLineId === l.shopifyLineId) ?? null
    const approved = isLineApproved(l, task)
    if (!approved) error('NOT_APPROVED', `${refId}: thiết kế chưa được duyệt (task phải ở trạng thái Xong)`, refId)

    const product = l.resolvedSupplierSku ? productBySku.get(l.resolvedSupplierSku) : undefined
    const soSku = shineonSkuOf(product)
    if (!soSku) error('NO_API_SKU', `${refId}: SKU xưởng ${l.resolvedSupplierSku ?? '—'} chưa ghép SKU ShineOn — vào Setup › Fulfill › ShineOn › Ghép SKU`, refId)
    const hit = soSku ? catalog.get(soSku) ?? null : null

    const ownMethod = product?.apiShipClass?.trim() || null
    const wantedMethod = ownMethod ?? settings.shippingMethod
    const method = shippingMethodOf(wantedMethod)
    if (wantedMethod && method === null) error('SHIP_METHOD', `${refId}: cách ship ShineOn "${wantedMethod}" không hợp lệ — dùng mã như standard-us, international`, refId)
    methods.add(method)

    const shipCountries = parseShipCountries(product?.apiShipCountries)
    if (shipCountries.length > 0 && (!countryCode || !shipCountries.includes(countryCode))) {
      error('SHIP_COUNTRY', `${refId}: SKU ${l.resolvedSupplierSku ?? '—'} chỉ giao tới: ${shipCountries.join(', ')} — đơn này giao ${countryCode ?? order.shippingCountry ?? 'không rõ'}`, refId)
    }

    // A SKU made in ShineOn with its design already on it (requiresDesign off) needs no file; one that prints per order does.
    const artOnSku = product?.requiresDesign === false
    const lineReport = { error: (code: string, message: string, ref?: string) => { if (!(artOnSku && code === 'NO_ARTWORK')) error(code, message, ref) }, warning }
    const found = await collectLineFiles(l, order.artworks, { refId, approved, baseUrl, supplierName: NAME, singlePrint: true }, lineReport)
    const printUrl = found.prints.find(p => !!p.publicUrl)?.publicUrl ?? null
    if (artOnSku && printUrl) warning('ART_ON_SKU', `${refId}: SKU ShineOn đã có sẵn hình nhưng dòng có file in — vẫn gửi file in (print_url) kèm đơn`, refId)
    const art = hit?.artwork ?? null
    const printFile = found.files.find(f => !!f.publicUrl && !!f.widthPx && !!f.heightPx) ?? null
    if (art?.minWidth && art?.minHeight && printFile && (printFile.widthPx! < art.minWidth || printFile.heightPx! < art.minHeight)) {
      warning('SO_ARTWORK_SMALL', `${refId}: file in ${printFile.widthPx}×${printFile.heightPx}px nhỏ hơn mức ShineOn nhận cho SKU ${soSku} (tối thiểu ${art.minWidth}×${art.minHeight}${art.width && art.height ? `, chuẩn ${art.width}×${art.height}` : ''})`, refId)
    }

    // The shopper's engraving goes as text; ShineOn engraves it (the back of a dog tag), so it is never part of the print file.
    const engraving = engravingLinesOf(l.customAttributesJson)
    const allowed = hit?.engravings ?? null
    if (allowed === 0 && engraving.length > 0) {
      error('ENGRAVING_NOT_SUPPORTED', `${refId}: khách nhập chữ khắc nhưng SKU ShineOn ${soSku} không khắc — ghép SKU có khắc`, refId)
    } else if (allowed !== null && engraving.length > allowed) {
      error('ENGRAVING_TOO_MANY', `${refId}: khách nhập ${engraving.length} dòng khắc, SKU ShineOn ${soSku} chỉ khắc ${allowed} dòng`, refId)
    } else if (allowed !== null && allowed > 0 && engraving.length === 0) {
      warning('ENGRAVING_EMPTY', `${refId}: SKU ShineOn ${soSku} khắc ${allowed} dòng nhưng dòng không có chữ khắc — mặt sau để trống`, refId)
    }
    if (engraving.length > 0 && allowed !== 0) warning('ENGRAVING_TEXT', `${refId}: ShineOn khắc ${engraving.map(e => `"${e.value}"`).join(' / ')} — kiểm tra đúng chữ khách nhập`, refId)
    const properties: Record<string, string> = { ...(printUrl ? { print_url: printUrl } : {}), ...Object.fromEntries(engraving.map(e => [e.key, e.value])) }
    if (l.qty <= 0) error('BAD_QUANTITY', `${refId}: số lượng phải lớn hơn 0`, refId)
    const note = l.designNote?.trim() || null
    if (note) warning('DESIGN_NOTE', `${refId}: có ghi chú sản xuất — ghi chú nội bộ không gửi sang ShineOn, báo xưởng riêng nếu cần`, refId)

    lineItems.push({
      store_line_item_id: storeLineItemIdOf(refId, orderNo, externalOrderId), sku: soSku ?? '', quantity: l.qty,
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    })
    goods = goods === null || !hit || hit.baseCost === null ? null : goods + hit.baseCost * l.qty

    lines.push({
      refId, lineId: l.id, shopifyLineId: l.shopifyLineId, linePosition: l.linePosition, productTitle: l.productTitle, variantTitle: l.variantTitle, quantity: l.qty,
      supplierSku: l.resolvedSupplierSku, apiSku: soSku, shipClass: method, shipClassSource: ownMethod ? 'product' : 'default',
      shipCountries, templateName: found.templateName, mockupUrl: found.mockupUrl, designNote: note, files: found.files,
    })
  }
  if (methods.size > 1) error('SHIP_METHOD_MIXED', `Các dòng của đơn này khác cách ship (${Array.from(methods).map(m => m ?? 'mặc định').join(', ')}) — một đơn ShineOn chỉ đi một cách`)

  const stateCode = resolveStateCode({ countryCode, stateCode: order.shippingStateCode, state: order.shippingState })
  const name = (order.shippingName ?? order.customerName ?? '').trim()
  const address1 = order.shippingAddress1?.trim() ?? ''
  const address2 = order.shippingAddress2?.trim() || null
  const city = order.shippingCity?.trim() ?? ''
  const zip = order.shippingZip?.trim() ?? ''
  const phone = order.shippingPhone?.trim() || null
  if (!name) error('ADDRESS_NAME', 'Thiếu tên người nhận')
  if (!address1) error('ADDRESS_LINE', 'Thiếu địa chỉ giao hàng (dòng 1)')
  if (!city) error('ADDRESS_CITY', 'Thiếu thành phố giao hàng')
  if (!zip) error('ADDRESS_ZIP', 'Thiếu mã bưu chính (zip) — ShineOn bắt buộc')
  if (!countryCode) error('ADDRESS_COUNTRY', `Không xác định được mã quốc gia từ "${order.shippingCountry ?? ''}"`)
  if (countryCode && STATE_REQUIRED.includes(countryCode) && !stateCode) error('ADDRESS_STATE', `Thiếu mã bang/tỉnh 2 chữ cho đơn ${countryCode} (bang: "${order.shippingState ?? ''}")`)
  if (!phone) warning('ADDRESS_PHONE', 'Thiếu số điện thoại người nhận')

  let payload: ShineonOrderPayload | null = null
  if (supplier && baseUrl && webhookKey && pushLines.length > 0) {
    const method = Array.from(methods)[0] ?? null
    payload = {
      order: {
        source_id: externalOrderId,
        store_order_id: externalOrderId,
        shipment_notification_url: `${baseUrl}${WEBHOOK_PATH}?key=${webhookKey}`,
        ...(method ? { shipping_method: method } : {}),
        ready: settings.readyOnCreate ? 1 : 0,
        line_items: lineItems,
        shipping_address: {
          name, address1, ...(address2 ? { address2 } : {}), city, ...(stateCode ? { province_code: stateCode } : {}),
          zip, country_code: countryCode ?? '', ...(phone ? { phone } : {}),
        },
      },
    }
  }
  const rawBody = payload ? JSON.stringify(payload) : null
  const views = await toPushViews(pushes)
  const hasErrors = issues.some(i => i.level === 'error')
  const estimate: ShineonEstimate | null = hasKey && !active && pushLines.length > 0 ? {
    goods,
    wallet: null,
    note: settings.readyOnCreate
      ? 'Giá phôi theo base_cost của SKU ShineOn, chưa gồm phí ship và thuế. Đơn vào "Chờ thanh toán": ShineOn lập hoá đơn rồi mới sản xuất.'
      : 'Giá phôi theo base_cost của SKU ShineOn, chưa gồm phí ship và thuế. Đơn vào ShineOn ở trạng thái "Tạm giữ": chưa lập hoá đơn, chưa sản xuất, tới khi bấm "Cho sản xuất".',
  } : null
  return {
    rawBody,
    externalOrderId,
    supplierId: supplier?.id ?? null,
    preview: {
      order: {
        id: order.id, shopifyOrderNumber: order.shopifyOrderNumber, pipelineStatus: order.pipelineStatus,
        storeName: order.store.project?.name ?? order.store.shop,
      },
      supplier,
      pushEnabled: hasKey,
      hasCredentials: hasKey,
      canPush: !!payload && !hasErrors && hasKey,
      payload,
      payloadHash: rawBody ? hashPayload(rawBody) : null,
      lines,
      issues,
      balance: null,
      estimate,
      activePush: views.find(v => isActive(v.status)) ?? null,
      laterSend: plan.later,
      history: views,
    },
  }
}

function landedData(remote: ShineonOrder) {
  return { supplierOrderCode: remote.name ?? remote.id, supplierInternalId: remote.id, remoteStatus: remoteStatusOf(remote), totalCost: remote.total, shippingFee: remote.shipping }
}

export async function pushShineonOrder(orderId: string, input: { payloadHash: string; userId: string | null }): Promise<{ push: PushView; exported: boolean }> {
  const apiKey = await keyOrThrow()
  const built = await buildShineonPush(orderId)
  if (!built) throw new PushError('Không tìm thấy đơn', 404, 'NOT_FOUND')
  if (built.preview.activePush && !built.preview.laterSend) throw new PushError(DUPLICATE_MESSAGE, 409, 'DUPLICATE')
  const errors = built.preview.issues.filter(i => i.level === 'error')
  if (errors.length > 0 || !built.rawBody || !built.preview.payloadHash || !built.supplierId) {
    throw new PushError(errors[0]?.message ?? 'Đơn chưa đủ điều kiện gửi ShineOn', 422, 'NOT_ELIGIBLE', errors)
  }
  if (built.preview.payloadHash !== input.payloadHash) {
    throw new PushError('Nội dung đơn đã thay đổi sau khi xem trước — mở lại bản xem trước rồi xác nhận', 409, 'PAYLOAD_CHANGED')
  }
  const supplierId = built.supplierId

  const reserved = await reservePush({
    orderId, supplierId, externalOrderId: built.externalOrderId, lines: built.preview.lines.map(l => ({ id: l.lineId, shopifyLineId: l.shopifyLineId })), requestJson: built.rawBody, userId: input.userId,
  }, DUPLICATE_MESSAGE)

  const holdUnknown = async (text: string) => {
    await prisma.supplierOrderPush.update({ where: { id: reserved.id }, data: { error: text } })
    throw new PushError(text, 504, 'UNKNOWN_RESULT')
  }

  let result
  try {
    result = await createOrder(apiKey, built.rawBody)
  } catch (e: any) {
    const message = e?.message ?? String(e)
    // No clear answer is not a refusal: the order may exist on their side, so the push stays live and blocks a blind re-send.
    if (e instanceof ShineonError && e.unknownOutcome) return holdUnknown(`${message}. Chưa rõ ShineOn đã nhận đơn hay chưa — bấm "Cập nhật trạng thái" để kiểm tra trước khi gửi lại`)
    // A refused order creates nothing on ShineOn, so the same number can go again.
    await prisma.supplierOrderPush.update({
      where: { id: reserved.id },
      data: { status: 'FAILED', activeKey: null, error: message, responseJson: e instanceof ShineonError && e.body != null ? JSON.stringify(e.body).slice(0, 20_000) : null },
    })
    throw new PushError(`ShineOn từ chối đơn: ${message} — chưa có đơn nào được tạo`, 502, 'CREATE_FAILED')
  }
  if (!result.order) {
    if (!result.duplicate) return holdUnknown('ShineOn nhận yêu cầu nhưng không trả về mã đơn — bấm "Cập nhật trạng thái" để kiểm tra trước khi gửi lại')
    // ShineOn already holds this number: link that order instead of leaving the send in doubt.
    const existing = await findOrderByExternalId(apiKey, built.externalOrderId, { since: reserved.pushedAt }).catch(() => null)
    if (!existing) return holdUnknown(`ShineOn báo đã có đơn mã ${built.externalOrderId} nhưng chưa tìm thấy — bấm "Cập nhật trạng thái" sau ít phút`)
    result = { ...result, order: existing }
  }

  const remote = result.order!
  await prisma.supplierOrderPush.update({
    where: { id: reserved.id },
    data: { status: 'CREATED', error: null, ...landedData(remote), responseJson: JSON.stringify({ duplicate: result.duplicate, order: remote }).slice(0, 200_000) },
  })
  const exported = await markPushExported({ id: reserved.id, orderId, supplierId, pushedAt: reserved.pushedAt, pushedById: input.userId })
  await applyRealSupplierCostSafely(orderId, supplierId, isCancelledLabel)
  if (exported) await logHandoffEvent(orderId, `Chuyển supplier qua API (ShineOn) — mã ${remote.name ?? remote.id}${result.duplicate ? ' (ShineOn đã có đơn này)' : ''}`, input.userId)
  return { push: await viewOf(reserved.id), exported }
}

async function remoteOf(apiKey: string, push: PushRow): Promise<ShineonOrder | null> {
  if (push.supplierInternalId) return getOrder(apiKey, push.supplierInternalId)
  return findOrderByExternalId(apiKey, push.externalOrderId, { since: push.pushedAt })
}

async function livePushOrThrow(orderId: string): Promise<PushRow> {
  const supplier = await findShineonSupplier()
  const push = supplier ? await latestPush(orderId, supplier.id, ['SENDING', 'CREATED']) : null
  if (!push) throw new PushError('Đơn không có lần gửi ShineOn nào đang hiệu lực', 404, 'NOT_FOUND')
  if (push.status === 'SENDING') throw new PushError('Chưa rõ kết quả lần gửi này — bấm "Cập nhật trạng thái" trước', 409, 'UNKNOWN_RESULT')
  return push
}

const syncedData = (remote: ShineonOrder) => ({ remoteStatus: remoteStatusOf(remote), totalCost: remote.total, shippingFee: remote.shipping, lastSyncedAt: new Date() })

/** Moves an order the tool sent "on hold" to "awaiting payment": ShineOn invoices it and makes it once paid. */
export async function releaseShineonPush(orderId: string, userId: string | null): Promise<{ push: PushView }> {
  const push = await livePushOrThrow(orderId)
  const apiKey = await keyOrThrow()
  try {
    const remote = await remoteOf(apiKey, push)
    if (!remote) throw new PushError(`ShineOn không có đơn ${push.externalOrderId} — kiểm tra trên ShineOn`, 404, 'NOT_FOUND')
    if (!isOnHold(remote)) {
      await prisma.supplierOrderPush.update({ where: { id: push.id }, data: syncedData(remote) })
      throw new PushError(`Đơn đang "${remoteStatusOf(remote)}" bên ShineOn, không phải Tạm giữ — không cần cho sản xuất`, 409, 'NOT_ON_HOLD')
    }
    const after = (await readyOrder(apiKey, remote.id)) ?? (await getOrder(apiKey, remote.id))
    if (after) await prisma.supplierOrderPush.update({ where: { id: push.id }, data: { ...syncedData(after), error: null } })
    await logHandoffEvent(orderId, `Cho sản xuất đơn ShineOn ${remote.name ?? remote.id} (hết Tạm giữ)`, userId)
  } catch (e: any) {
    if (e instanceof PushError) throw e
    throw new PushError(`ShineOn không nhận lệnh cho sản xuất: ${e?.message ?? e}`, e instanceof ShineonError && e.unknownOutcome ? 504 : 502, 'RELEASE_FAILED')
  }
  return { push: await viewOf(push.id) }
}

export async function cancelShineonPush(orderId: string): Promise<{ push: PushView; exportReverted: boolean }> {
  const push = await livePushOrThrow(orderId)
  const apiKey = await keyOrThrow()
  try {
    const remote = await remoteOf(apiKey, push)
    if (!remote) throw new PushError(`ShineOn không có đơn ${push.externalOrderId} — không có gì để huỷ, kiểm tra trên ShineOn`, 404, 'NOT_FOUND')
    if (!isCancelled(remote)) {
      const r = await cancelOrder(apiKey, remote.id)
      const after = r.order ?? (await getOrder(apiKey, remote.id))
      if (r.refused || !after || !isCancelled(after)) {
        if (after) await prisma.supplierOrderPush.update({ where: { id: push.id }, data: syncedData(after) })
        throw new PushError(`ShineOn không huỷ được đơn: ${r.message ?? 'đơn đã vào sản xuất'} — đơn vẫn tính là đã gửi`, 409, 'CANCEL_PARTIAL')
      }
    }
  } catch (e: any) {
    if (e instanceof PushError) throw e
    throw new PushError(`ShineOn không huỷ được đơn: ${e?.message ?? e}`, e instanceof ShineonError && e.unknownOutcome ? 504 : 502, 'CANCEL_FAILED')
  }
  const exportReverted = await closeCancelledPush(push, 'Huỷ đơn bên ShineOn — đơn trở lại chờ chuyển xưởng')
  return { push: await viewOf(push.id), exportReverted }
}

function parsed(json: string | null): any {
  try { return json ? JSON.parse(json) : null } catch { return null }
}

/** Our Shopify line id → the store_line_item_id it was sent under. The push stores its lines in the order it sent them. */
export function sentLineRefs(push: Pick<PushRow, 'prevExportJson' | 'requestJson'>): Map<string, string> {
  const lineIds: string[] = parsed(push.prevExportJson)?.shopifyLineIds ?? []
  const sent: { store_line_item_id?: string }[] = parsed(push.requestJson)?.order?.line_items ?? []
  const out = new Map<string, string>()
  if (lineIds.length !== sent.length) return out
  lineIds.forEach((id, i) => { const ref = sent[i]?.store_line_item_id; if (ref) out.set(id, ref) })
  return out
}

/** Writes each line's tracking on its Shipment. Returns the note for numbers that could not be placed. */
async function applyTracking(push: PushRow, remote: ShineonOrder): Promise<{ shipments: number; note: string | null }> {
  const { byLine, single, numbers } = trackingByLine(remote)
  if (numbers.length === 0) return { shipments: 0, note: null }
  const refOf = sentLineRefs(push)
  let unplaced = 0
  const shipments = await upsertLineTracking(push, line => {
    const ref = refOf.get(line.shopifyLineId)
    const t = (ref ? byLine.get(ref) : undefined) ?? single
    if (!t) unplaced++
    return t ? { number: t.number, company: t.company } : null
  })
  const note = unplaced > 0 ? `ShineOn trả ${numbers.length} mã tracking (${numbers.join(', ')}) mà không ghép được với ${unplaced} dòng — nhập tay đúng dòng` : null
  return { shipments, note }
}

/** One push against ShineOn: the order found lands it and brings its status, cost and tracking; none found after the grace time means the send failed. */
async function refreshOne(apiKey: string, push: PushRow): Promise<{ found: boolean; shipments: number }> {
  const now = Date.now()
  const lastSyncedAt = new Date(now)
  const remote = await remoteOf(apiKey, push)
  if (!remote) {
    const stale = push.status === 'SENDING' && now - push.pushedAt.getTime() > UNKNOWN_RESULT_GRACE_MS
    await prisma.supplierOrderPush.update({
      where: { id: push.id },
      data: stale
        ? { status: 'FAILED', activeKey: null, lastSyncedAt, error: 'ShineOn không có đơn này — lần gửi không thành công, có thể gửi lại' }
        : { lastSyncedAt },
    })
    return { found: false, shipments: 0 }
  }

  const closed = isCancelled(remote)
  const unsettled = push.status === 'SENDING' || push.status === 'FAILED'
  const landed = unsettled && !closed
  const live = push.status === 'CREATED' || landed
  const label = remoteStatusOf(remote)
  try {
    await prisma.supplierOrderPush.update({
      where: { id: push.id },
      data: {
        lastSyncedAt, remoteStatus: label ?? push.remoteStatus, supplierOrderCode: remote.name ?? push.supplierOrderCode ?? remote.id,
        supplierInternalId: remote.id, totalCost: remote.total ?? push.totalCost, shippingFee: remote.shipping ?? push.shippingFee,
        ...(landed ? { status: 'CREATED', activeKey: push.activeKey ?? activeKeyFor(push.orderId, push.supplierId) } : {}),
        ...(push.status === 'SENDING' && closed ? { status: 'FAILED', activeKey: null, error: `ShineOn đã huỷ đơn này (${label}) — có thể gửi lại` } : {}),
        ...(live ? { error: closed ? `Đơn đang "${label}" bên ShineOn — kiểm tra rồi bấm Huỷ để đưa đơn về chờ gửi` : null } : {}),
      },
    })
  } catch (e: any) {
    if (isUniqueViolation(e)) throw new PushError(DUPLICATE_MESSAGE, 409, 'DUPLICATE')
    throw e
  }
  if (landed) await markPushExported(push)
  if (live) await applyRealSupplierCostSafely(push.orderId, push.supplierId, isCancelledLabel)
  if (!live || closed || !mayCarryTracking(remote)) return { found: true, shipments: 0 }
  const tracking = await applyTracking(push, remote)
  if (tracking.note) await prisma.supplierOrderPush.update({ where: { id: push.id }, data: { error: tracking.note } })
  return { found: true, shipments: tracking.shipments }
}

export async function refreshShineonPush(orderId: string): Promise<{ push: PushView; found: boolean; shipments: number }> {
  const supplier = await findShineonSupplier()
  const push = supplier
    ? (await latestPush(orderId, supplier.id, ['SENDING', 'CREATED'])) ?? (await latestPush(orderId, supplier.id, ['CANCELLED', 'FAILED']))
    : null
  if (!push) throw new PushError('Đơn chưa từng gửi ShineOn', 404, 'NOT_FOUND')
  const apiKey = await keyOrThrow()
  try {
    const { found, shipments } = await refreshOne(apiKey, push)
    return { push: await viewOf(push.id), found, shipments }
  } catch (e: any) {
    if (e instanceof PushError) throw e
    throw new PushError(`Không lấy được trạng thái từ ShineOn: ${e?.message ?? e}`, e instanceof ShineonError && e.unknownOutcome ? 504 : 502, 'REFRESH_FAILED')
  }
}

/** Status and tracking of every open ShineOn push. Tracking lands on Shipment rows; Auto Fulfill turns those into Shopify fulfillments. */
export async function syncShineonTracking(): Promise<{ pushes: number; found: number; shipments: number; skipped?: string }> {
  const supplier = await findShineonSupplier()
  if (!supplier) return { pushes: 0, found: 0, shipments: 0, skipped: 'no ShineOn supplier' }
  const settings = await getShineonSettings()
  if (!settings.apiKey) return { pushes: 0, found: 0, shipments: 0, skipped: 'no ShineOn key' }
  const since = new Date(Date.now() - TRACKING_WINDOW_DAYS * 24 * 3600 * 1000)
  const pushes = await prisma.supplierOrderPush.findMany({
    where: { supplierId: supplier.id, status: { in: ACTIVE_STATUSES }, pushedAt: { gte: since }, order: { pipelineStatus: { notIn: ['FULFILLED', ...CLOSED_PIPELINE] } } },
  })
  let found = 0
  let shipments = 0
  for (const push of pushes) {
    try {
      const r = await refreshOne(settings.apiKey, push)
      if (r.found) found++
      shipments += r.shipments
    } catch (e: any) {
      console.error('[shineon] tracking sync failed for push', push.id, e?.message ?? e)
    }
  }
  return { pushes: pushes.length, found, shipments }
}

/**
 * ShineOn's shipment notification. Its body is not trusted: it only names the order, which is then read back from ShineOn
 * with our token, exactly as a refresh does.
 */
export async function handleShipmentNotification(body: any): Promise<{ ignored?: string; found?: boolean; shipments?: number }> {
  const o = body?.order
  const ids = [o?.store_order_id, o?.source_id].filter((v): v is string | number => typeof v === 'string' || typeof v === 'number').map(v => String(v).trim()).filter(Boolean)
  if (ids.length === 0) return { ignored: 'no order number' }
  const supplier = await findShineonSupplier()
  if (!supplier) return { ignored: 'no ShineOn supplier' }
  const settings = await getShineonSettings()
  if (!settings.apiKey) return { ignored: 'no ShineOn key' }
  const push = await prisma.supplierOrderPush.findFirst({ where: { supplierId: supplier.id, externalOrderId: { in: ids } }, orderBy: { createdAt: 'desc' } })
  if (!push) return { ignored: 'unknown order' }
  if (push.lastSyncedAt && Date.now() - push.lastSyncedAt.getTime() < NOTIFY_MIN_GAP_MS) return { ignored: 'just synced' }
  return refreshOne(settings.apiKey, push)
}

export type ShineonSetupInfo = { skus: { sku: string; shineonSku: string | null; requiresDesign: boolean }[]; onHoldOrders: number; webhookUrl: string | null }

/** What the settings card shows beside the key: the ShineOn SKU each tool SKU sends, and the orders still on hold there. */
export async function shineonSetupInfo(): Promise<ShineonSetupInfo> {
  const supplier = await findShineonSupplier()
  const base = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '') || null
  const webhookUrl = base ? `${base}${WEBHOOK_PATH}` : null
  if (!supplier) return { skus: [], onHoldOrders: 0, webhookUrl }
  const [products, onHoldOrders] = await Promise.all([
    prisma.supplierProduct.findMany({ where: { supplierId: supplier.id }, select: { sku: true, apiSku: true, requiresDesign: true }, orderBy: { sku: 'asc' } }),
    prisma.supplierOrderPush.count({ where: { supplierId: supplier.id, status: 'CREATED', remoteStatus: { startsWith: SHINEON_HOLD_LABEL } } }),
  ])
  return { skus: products.map(p => ({ sku: p.sku, shineonSku: shineonSkuOf(p), requiresDesign: p.requiresDesign })), onHoldOrders, webhookUrl }
}

export type ShineonConnectionCheck = {
  account: string | null
  problems: string[]
  skus: { shineonSku: string; title: string | null; baseCost: number | null; error: string | null }[]
}

/** Reads who the token belongs to and the ShineOn SKUs the tool sends. Creates nothing. */
export async function checkShineonConnection(): Promise<ShineonConnectionCheck> {
  const apiKey = await keyOrThrow()
  // whoami proves the token; a refusal there ends the check.
  const account = await whoami(apiKey)
  const problems: string[] = []
  const { skus } = await shineonSetupInfo()
  const out: ShineonConnectionCheck['skus'] = []
  let all: Promise<ShineonSku[]> | null = null
  const allSkus = () => (all ??= listSkus(apiKey))
  for (const shineonSku of Array.from(new Set(skus.map(s => s.shineonSku).filter((s): s is string => !!s)))) {
    try {
      const hit = await findSku(apiKey, shineonSku, allSkus)
      out.push(hit
        ? { shineonSku, title: [hit.productTitle ?? hit.title, hit.variantTitle, skuSpecOf(hit)].filter(Boolean).join(' · ') || null, baseCost: hit.baseCost, error: null }
        : { shineonSku, title: null, baseCost: null, error: 'ShineOn không có SKU này trong tài khoản' })
    } catch (e: any) {
      out.push({ shineonSku, title: null, baseCost: null, error: e?.message ?? String(e) })
    }
  }
  if (skus.length > 0 && out.length === 0) problems.push('chưa ghép SKU ShineOn nào — bấm Ghép SKU')
  return { account, problems, skus: out }
}

const MAX_CANDIDATES = 400

/** The account's ShineOn SKUs, narrowed by `q` (code or title) when given, with a first guess for each tool SKU to confirm. */
export async function shineonSkuCandidates(q?: string | null) {
  const supplier = await findShineonSupplier()
  if (!supplier) throw new PushError('Chưa có xưởng mã "shineon" trong danh sách xưởng', 404, 'NO_SUPPLIER')
  const apiKey = await keyOrThrow()
  const needle = q?.trim().toLowerCase() ?? ''
  const all = await listSkus(apiKey)
  const hits = (needle ? all.filter(s => [s.sku, s.title, s.productTitle, s.variantTitle].some(v => v?.toLowerCase().includes(needle))) : all).slice(0, MAX_CANDIDATES)
  const supplierSkus = hits.map(s => ({
    skuName: s.sku, skuCode: null,
    productName: [s.productTitle ?? s.title, s.variantTitle, skuSpecOf(s), s.baseCost !== null ? `$${s.baseCost.toFixed(2)}` : null].filter(Boolean).join(' · ') || null,
  }))
  return { queries: needle ? [q!.trim()] : [], total: all.length, supplierSkus, products: await productsWithSuggestions(supplier.id, supplierSkus) }
}
