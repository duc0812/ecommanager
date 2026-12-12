import { prisma } from '@/lib/db'
import { supplierParentKey } from '@/lib/product-mapping'
import { applyProductionOverride, productionOverride, variantOptions, type ProductionOverride, type ProductionSource } from '@/lib/production-override'
import { isLineExported, isOrderClosed, legacyMarks } from '@/lib/line-export'
import { sizeLabel } from '@/lib/sheet-channel'
import { sheetErrorStatus, sheetHoldsLine } from '@/lib/repos/sheet-push'

export class ProductionEditError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

type Db = Pick<typeof prisma, 'supplierSheetWrite' | 'supplierOrderPush' | 'shipment'>
type LockOrder = Omit<Parameters<typeof isLineExported>[0], 'lines'> & Parameters<typeof isOrderClosed>[0] & { id: string; supplierHandoffAt: Date | null }
type LockLine = Parameters<typeof isLineExported>[1] & { id: string; shopifyLineId: string }

/**
 * What holds a line at its supplier. `sheetOnly`: nothing but rows the tool wrote to that supplier's sheet. Owner 12/12/2026
 * (#LIT7731_2): such a line can change size once the sheet no longer holds it (the factory was out of 6XL and the row was taken
 * out); the caller reads the sheet before it believes that.
 */
async function supplierHold(db: Db, taskKey: string, order: LockOrder, line: LockLine, supplierId: string | null) {
  const [writes, livePush, parcel] = await Promise.all([
    // A re-sync renames the line's id, so its rows are looked up by line key too.
    db.supplierSheetWrite.findMany({ where: { orderId: order.id, OR: [{ orderLineId: line.id }, { lineKey: taskKey }], status: { in: ['WRITING', 'WRITTEN', 'DECLINED'] } } }),
    db.supplierOrderPush.findFirst({ where: { orderId: order.id, status: { in: ['CREATED', 'SENDING'] } }, select: { id: true } }),
    db.shipment.findFirst({
      where: { orderId: order.id, OR: [{ lineKey: taskKey }, { shopifyLineId: line.shopifyLineId }], AND: [{ OR: [{ trackingNumber: { not: null } }, { status: { notIn: ['PENDING', 'UNKNOWN'] } }] }] },
      select: { trackingNumber: true },
    }),
  ])
  const rows = writes.filter(w => w.status !== 'DECLINED')
  const exported = isLineExported({ ...order, lines: [line] }, line)
  // A hand-off older than the release of the line's last row speaks for its sent siblings only.
  const handedOff = !!order.supplierHandoffAt && !writes.some(w => w.status === 'DECLINED' && w.updatedAt >= order.supplierHandoffAt!)
  const held = exported || handedOff || !!livePush || rows.length > 0
  const sheetOnly = rows.length > 0 && !livePush && !parcel && !!supplierId
    && rows.every(w => w.status === 'WRITTEN' && w.supplierId === supplierId)
    && (!line.exportedToSupplierId || line.exportedToSupplierId === supplierId)
  return { held, sheetOnly, rows, parcel }
}

const rowKey = (rows: { id: string }[]) => rows.map(r => r.id).sort().join()

/** The rows a size change may leave behind, or null when the line is free. Throws when the line is still at its supplier. */
async function releasedRows(taskKey: string, order: LockOrder, line: LockLine, supplierId: string) {
  const hold = await supplierHold(prisma, taskKey, order, line, supplierId)
  if (!hold.held) return null
  if (hold.rows.length > 0 && hold.parcel) throw new ProductionEditError(`Dòng đã có kiện hàng${hold.parcel.trackingNumber ? ` ${hold.parcel.trackingNumber}` : ''}, không đổi thông tin sản xuất được`, 409)
  if (!hold.sheetOnly) throw new ProductionEditError(LOCKED, 409)
  const tabs = Array.from(new Set(hold.rows.map(r => r.tabName))).join(', ')
  let inSheet: boolean
  try {
    inSheet = await sheetHoldsLine(supplierId, taskKey, hold.rows)
  } catch (e) {
    const known = sheetErrorStatus(e)
    if (!known) throw e
    throw new ProductionEditError(`Chưa kiểm tra được sheet của xưởng nên chưa đổi: ${known.message}`, 409)
  }
  if (inSheet) throw new ProductionEditError(`Dòng còn nằm trong sheet của xưởng (tab ${tabs}). Báo xưởng và xóa dòng đó khỏi sheet, rồi lưu lại.`, 409)
  return hold.rows
}

const LOCKED = 'Dòng đã đóng, duyệt hoặc chuyển xưởng. Mở lại xử lý trước khi sửa thông tin sản xuất.'
const isShut = (status: string) => ['DONE', 'CANCELLED'].includes(status)

async function context(taskKey: string) {
  const task = await prisma.designTask.findUnique({ where: { taskKey }, include: { order: true } })
  if (!task) throw new ProductionEditError('Không tìm thấy task', 404)
  const line = await prisma.orderLine.findFirst({ where: { orderId: task.orderId, shopifyLineId: task.shopifyLineId } })
  if (!line) throw new ProductionEditError('Dòng hàng đang đồng bộ, vui lòng thử lại', 409)
  const current = line.resolvedSupplierId && line.resolvedSupplierSku
    ? await prisma.supplierProduct.findUnique({ where: { supplierId_sku: { supplierId: line.resolvedSupplierId, sku: line.resolvedSupplierSku } }, include: { supplier: true } }) : null
  return { task, line, current }
}

export async function productionEditView(taskKey: string) {
  const { task, line, current } = await context(taskKey)
  const hold = await supplierHold(prisma, taskKey, task.order, line, current?.supplierId ?? null)
  const options = current ? await prisma.supplierProduct.findMany({
    where: { supplierId: current.supplierId, baseSku: current.baseSku, productName: current.productName, productType: current.productType, variant2Value: current.variant2Value },
    select: { id: true, sku: true, variant1Value: true, variant2Value: true, printTemplateId: true }, orderBy: { sku: 'asc' },
  }) : []
  return {
    revision: line.productionOverrideJson, currentProductId: current?.id ?? null,
    variantTitle: line.variantTitle, variantOptions: variantOptions(line.variantOptions),
    override: productionOverride(line.productionOverrideJson),
    editable: !isShut(task.status) && !isOrderClosed(task.order) && (!hold.held || hold.sheetOnly),
    options: options.map(p => ({ id: p.id, sku: p.sku, size: sizeLabel(p.variant1Value, line.variantTitle), color: p.variant2Value, templateId: p.printTemplateId })),
  }
}

export async function editLineProduction(taskKey: string, input: { supplierProductId: unknown; customName?: unknown; reason: unknown; revision: unknown }, actor: { id: string; name: string }) {
  if (typeof input.supplierProductId !== 'string' || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 1500) throw new ProductionEditError('Chọn mã hàng xưởng và ghi lý do chỉnh sửa')
  if (input.customName !== undefined && input.customName !== null && (typeof input.customName !== 'string' || input.customName.length > 200)) throw new ProductionEditError('Tên custom phải là chữ, tối đa 200 ký tự')
  if (input.revision !== null && typeof input.revision !== 'string') throw new ProductionEditError('Thiếu phiên bản dữ liệu, tải lại task trước khi sửa', 409)
  const { task, line, current } = await context(taskKey)
  if (!current || !current.supplier.isActive) throw new ProductionEditError('Dòng hàng chưa có mã xưởng hợp lệ', 409)
  const selected = await prisma.supplierProduct.findUnique({ where: { id: input.supplierProductId }, include: { supplier: true } })
  if (!selected || !selected.supplier.isActive || supplierParentKey(selected) !== supplierParentKey(current) || selected.variant2Value !== current.variant2Value) throw new ProductionEditError('Chỉ chọn size cùng sản phẩm, màu và xưởng của dòng này')
  const size = sizeLabel(selected.variant1Value, null)
  if (!size || !/^(?:[2-9]?XL|XXL|XXXL|XS|S|M|L|[2-9]XS|ONE SIZE|\d.*)$/i.test(size)) throw new ProductionEditError('Mã xưởng này chưa có size rõ ràng')
  if (line.productionOverrideJson !== input.revision) throw new ProductionEditError('Thông tin đã được người khác sửa, tải lại task', 409)
  if (isShut(task.status) || isOrderClosed(task.order)) throw new ProductionEditError(LOCKED, 409)
  const released = await releasedRows(taskKey, task.order, line, current.supplierId)
  const previous = productionOverride(line.productionOverrideJson)
  const opts = variantOptions(previous?.source.variantOptions ?? line.variantOptions)
  const sizeKey = Object.keys(opts).find(k => /^(size|kích cỡ|kich co)$/i.test(k)) ?? 'Size'
  opts[sizeKey] = size
  const now = new Date()
  const shipping = selected.shippingByRegion ? JSON.parse(selected.shippingByRegion) : {}
  const rate = shipping[task.order.shippingZone ?? 'ROW']
  const source: ProductionSource = previous?.source ?? {
    variantTitle: line.variantTitle, variantOptions: line.variantOptions, resolvedSupplierSku: line.resolvedSupplierSku,
    customAttributesJson: line.customAttributesJson, customallFieldsJson: line.customallFieldsJson,
  }
  const customName = input.customName === undefined || input.customName === null ? previous?.customName ?? null : String(input.customName).trim()
  const sourceOptions = variantOptions(source.variantOptions)
  const originalSize = Object.entries(sourceOptions).find(([k]) => /^(size|kích cỡ|kich co)$/i.test(k))?.[1] ?? sizeLabel(current.variant1Value, null)
  const parts = (source.variantTitle ?? '').split('/').map(p => p.trim())
  const title = parts.includes(originalSize) ? parts.map(p => p === originalSize ? size : p).join(' / ') : Object.values(opts).join(' / ')
  const value: ProductionOverride = {
    version: 1, supplierProductId: selected.id, supplierId: selected.supplierId, supplierSku: selected.sku,
    variantTitle: title, variantOptions: opts, customName,
    baseCost: selected.baseCost, shipFirst: rate?.first ?? selected.supplier.firstItemShipFee,
    shipAdditional: rate?.additional ?? selected.supplier.additionalItemShipFee, importTax: rate?.importTax ?? 0,
    source, history: [...(previous?.history ?? []), { at: now.toISOString(), byId: actor.id, byName: actor.name, reason: input.reason.trim(), from: `${line.variantTitle ?? ''} · ${line.resolvedSupplierSku ?? ''}`, to: `${title} · ${selected.sku}${customName !== null ? ` · Custom Name: ${customName || 'No'}` : ''}` }],
  }
  const effective = applyProductionOverride(line, value)
  await prisma.$transaction(async tx => {
    const fresh = await tx.orderLine.findFirst({ where: { id: line.id }, include: { order: true } })
    const freshTask = await tx.designTask.findUniqueOrThrow({ where: { id: task.id } })
    if (!fresh || fresh.productionOverrideJson !== input.revision) throw new ProductionEditError('Dữ liệu đã đổi, tải lại task', 409)
    const render = await tx.artworkJob.findFirst({ where: { orderId: task.orderId, shopifyLineId: task.shopifyLineId, kind: 'RENDER_LINE', status: { in: ['QUEUED', 'PENDING', 'RUNNING'] } }, select: { id: true } })
    if (render) throw new ProductionEditError('Đang render artwork, đợi hoàn tất trước khi chỉnh thông tin sản xuất', 409)
    const hold = await supplierHold(tx, taskKey, fresh.order, fresh, current.supplierId)
    if (isShut(freshTask.status) || isOrderClosed(fresh.order) || (released ? !hold.sheetOnly || rowKey(hold.rows) !== rowKey(released) : hold.held)) throw new ProductionEditError(LOCKED, 409)
    if (released) {
      // An order exported before lines were tracked first gets the marks its old export implies for its other lines.
      const siblings = await tx.orderLine.findMany({ where: { orderId: task.orderId } })
      for (const m of legacyMarks({ ...fresh.order, lines: siblings }).filter(x => x.line.id !== line.id)) {
        await tx.orderLine.updateMany({ where: { id: m.line.id, exportedAt: null }, data: { exportedAt: fresh.order.exportedAt, exportedToSupplierId: m.supplierId } })
      }
      await tx.supplierSheetWrite.updateMany({ where: { id: { in: released.map(r => r.id) } }, data: { status: 'DECLINED' } })
    }
    const siblingSent = released ? await tx.orderLine.count({ where: { orderId: task.orderId, id: { not: line.id }, exportedAt: { not: null } } }) : 0
    const changed = await tx.orderLine.updateMany({ where: { id: line.id, productionOverrideJson: input.revision as string | null }, data: {
      variantTitle: effective.variantTitle, variantOptions: effective.variantOptions, resolvedSupplierId: selected.supplierId, resolvedSupplierSku: selected.sku,
      resolvedBaseCost: effective.resolvedBaseCost, resolvedShipFirst: effective.resolvedShipFirst, resolvedShipAdditional: effective.resolvedShipAdditional, resolvedImportTax: effective.resolvedImportTax,
      costSnapshotAt: now, customAttributesJson: effective.customAttributesJson, customallFieldsJson: effective.customallFieldsJson,
      ...(line.resolvedSupplierSku !== selected.sku ? { manualBaseCost: null } : {}),
      ...(customName !== null ? { customized: !!customName } : {}), productionOverrideJson: JSON.stringify(value),
      designDriveLink: null,
      ...(released ? { exportedAt: null, exportedToSupplierId: null } : {}),
    } })
    if (changed.count !== 1) throw new ProductionEditError('Dữ liệu đã đổi, tải lại task', 409)
    await tx.order.update({ where: { id: task.orderId }, data: { designReady: false, pipelineStatus: fresh.order.pipelineStatus === 'DESIGN_REJECTED' ? 'DESIGN_REJECTED' : 'PENDING_DESIGN', ...(customName ? { orderType: 'CUSTOM' } : {}),
      ...(released && !siblingSent ? { exportedAt: null, exportedToSupplierId: null, supplierHandoffAt: null, supplierHandoffMode: null, supplierHandoffById: null } : {}) } })
    const last = value.history[value.history.length - 1]
    await tx.designTaskEvent.create({ data: { taskId: task.id, type: 'NOTE', actorId: actor.id, message: `Chỉnh thông tin sản xuất: ${last.from} → ${last.to}. Lý do: ${last.reason}` } })
    if (released) await tx.designTaskEvent.create({ data: { taskId: task.id, type: 'SYSTEM', actorId: actor.id, message: `Dòng không còn trong sheet xưởng (${released.map(r => `${r.tabName}${r.rowRange ? `, ghi ở ${r.rowRange}` : ''}`).join('; ')}): gỡ dấu đã gửi, duyệt lại xong sẽ ghi sheet như dòng mới.` } })
  })
  return productionEditView(taskKey)
}
