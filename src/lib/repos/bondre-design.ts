import { prisma } from '@/lib/db'
import { bondreDesignEditor, BondreError, isBondreSupplier, type BondreEditItem, type BondreOrderPayload } from '@/lib/bondre'
import { bondreSession, getBondreSettings } from '@/lib/bondre-settings'
import { isOwnDesignLink } from '@/lib/design-links'
import { exportedSupplierOf, isOrderCancelled, pushFileTokens, pushShopifyLineIds } from '@/lib/line-export'
import { isLineApproved, requirePublicBaseUrl } from '@/lib/public-artwork'
import { collectLineFiles, loadOrderForPush } from '@/lib/repos/supplier-push-core'

export class BondreDesignError extends Error {}
const ambiguous = 'Không xác định được duy nhất một dòng trên đơn Bondre gốc. Kiểm tra mã đơn, SKU và file cũ với xưởng.'
const unconfirmed = 'Chưa xác nhận được file mới trên Bondre. Kiểm tra lại trước khi báo xưởng.'
const editable = ['Created', 'Design Issue', 'Address Issue', 'Hold']
const positive = (n: number) => Number.isSafeInteger(n) && n > 0

/** Only the original line of a formal order can be edited. Shopify can already say FULFILLED when Bondre assigns tracking. */
export async function updateBondreDesign(taskId: string, pushId: string, assertCurrent: () => Promise<void>): Promise<string> {
  const task = await prisma.designTask.findUniqueOrThrow({ where: { id: taskId } })
  const order = await loadOrderForPush(task.orderId)
  const line = order?.lines.find(l => l.shopifyLineId === task.shopifyLineId)
  const push = await prisma.supplierOrderPush.findUnique({ where: { id: pushId }, include: { supplier: { select: { code: true, apiType: true } } } })
  if (!order || !line || line.dropship || isOrderCancelled(order) || order.pipelineStatus === 'DESIGN_REJECTED'
    || !push?.supplierOrderCode || push.status !== 'CREATED' || !isBondreSupplier(push.supplier)
    || push.orderId !== order.id || line.resolvedSupplierId !== push.supplierId || exportedSupplierOf(order, line) !== push.supplierId) {
    throw new BondreDesignError('Dòng không còn thuộc đơn Bondre đã gửi. Kiểm tra lại trạng thái đơn.')
  }
  const files = order.artworks.filter(a => a.shopifyLineId === line.shopifyLineId)
  if (!isLineApproved(line, task) || !isOwnDesignLink(line.designDriveLink, files, task.driveFolderUrl)) {
    throw new BondreDesignError('Chỉ cập nhật file đã duyệt của đúng dòng hàng.')
  }

  const sent: BondreOrderPayload = JSON.parse(push.requestJson)
  const originals = sent.packages?.flatMap(p => p.items) ?? []
  const lineIds = pushShopifyLineIds(push)
  // The original artwork token identifies the line even for two identical SKUs, reordered packages or old Print + Cut orders.
  const history = await prisma.designArtwork.findMany({
    where: { orderId: order.id, shopifyLineId: line.shopifyLineId, kind: 'PRINT', publicToken: { not: null } },
    select: { publicToken: true, printArea: true },
  })
  const parts = new Map(history.map(a => [a.publicToken, a.printArea]))
  const partOf = (url: string) => parts.get(pushFileTokens(url)[0])
  const candidates = originals.filter(it => !!partOf(it.design1))
  const original = candidates[0]
  if (sent.merchantOrderCode !== push.externalOrderId || candidates.length !== 1 || original.quantity !== line.qty
    || (lineIds && lineIds[originals.indexOf(original)] !== line.shopifyLineId)) throw new BondreDesignError(ambiguous)

  const found = await collectLineFiles(line, files, {
    refId: task.taskKey, approved: true, baseUrl: requirePublicBaseUrl(), supplierName: 'Bondre', singlePrint: true,
  }, { error: (_, message) => { throw new BondreDesignError(message) }, warning: () => {} })
  const design1 = found.prints[0]?.publicUrl
  const mockup1 = found.image
  if (!design1 || !mockup1 || design1.length > 1024 || mockup1.length > 1024) throw new BondreDesignError('Thiếu link PRINT hoặc mockup hợp lệ của dòng đã duyệt.')
  const settings = await getBondreSettings()
  const { email, password } = settings
  if (!email || !password) throw new BondreDesignError('Chưa cấu hình tài khoản Bondre.')
  const editor = await bondreDesignEditor(bondreSession(settings), { email, password }, push.supplierOrderCode, push.externalOrderId)
  const orders = await Promise.all(editor.ids.map(editor.read))
  const matches = orders.flatMap(o => o.packages.flatMap(p =>
    (p.orderItems ?? []).filter(i => i.skuName === original.skuName && i.quantity === original.quantity
      && (i.design1 === design1 || i.design1 === original.design1 || !!partOf(i.design1)))
      .map(item => ({ remote: o, pack: p, item }))))
  if (matches.length !== 1) throw new BondreDesignError(ambiguous)
  const { remote, pack, item } = matches[0]
  if ((pack.orderId && pack.orderId !== remote.orderId) || (pack.merchantOrderCode ?? remote.merchantOrderCode) !== push.externalOrderId
    || !positive(item.detailId) || !positive(item.skuId) || !positive(item.productId) || item.itemOrigin === 'PACKAGING') {
    throw new BondreDesignError(ambiguous)
  }
  const po = remote.orderCode
  // Older sends included a separate Cut. Retire only that known old slot on the now single-sheet product.
  const oldCut = item.design2 && item.design2 === original.design2 && /^cut\b/i.test(partOf(item.design2) ?? '')
  const next: BondreEditItem = {
    detailId: item.detailId, skuId: item.skuId, quantity: item.quantity, design1, mockup1,
    design2: oldCut ? null : item.design2 || null, mockup2: item.mockup2 || null, greetingCard: item.greetingCard || null,
  }
  const same = (i: BondreEditItem) => i.detailId === next.detailId && i.skuId === next.skuId && i.quantity === next.quantity
    && i.design1 === next.design1 && i.mockup1 === next.mockup1 && (i.design2 || null) === next.design2
    && (i.mockup2 || null) === next.mockup2 && (i.greetingCard || null) === next.greetingCard
  if (same(item)) return po
  if (remote.approvedTime || !editable.includes(remote.status) || pack.shelved) {
    throw new BondreDesignError(`Bondre đã khóa sửa đơn ${po} (${remote.status}). Báo xưởng thay file hoặc mở lại quyền sửa.`)
  }
  if (item.design3 || item.design4 || item.mockup3 || item.mockup4) {
    throw new BondreDesignError('Đơn có thêm file ngoài phạm vi chỉnh sửa. Báo Bondre thay file thủ công.')
  }

  await assertCurrent()
  try {
    await editor.save(remote.orderId, next)
  } catch (e) {
    // A timeout may be a successful edit. Reconcile by reading, never repeat a PUT blindly.
    if (!(e instanceof BondreError) || (!e.noResponse && e.status < 500)) throw e
  }
  const after = await editor.read(remote.orderId).catch(() => null)
  if (!after || after.orderCode !== po || !after.packages.some(p => p.orderItems?.some(same))) {
    throw new BondreDesignError(unconfirmed)
  }
  return po
}
