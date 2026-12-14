import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/db'
import { syncDesignTasks, transitionTask } from '@/lib/design-tasks'
import { orderDesignState } from '@/lib/design-ready'
import { isOwnDesignLink } from '@/lib/design-links'
import { buildOrdersForCsv } from '@/lib/export-orders'
import { listOrdersWithLines } from '@/lib/repos/orders'
import { readyLines } from '@/lib/line-export'
import { planPushLines } from '@/lib/repos/push-export'

const PROJECT = 'proj_own_files'
const SUP = 'sup_own_files'
const SKU = 'OWF1710260259-ADULT'
const HUF = 'https://drive.google.com/drive/folders/huf-folder'
const OWN = 'https://drive.google.com/drive/folders/own-folder'
const leader = { id: 'own-files-leader', name: 'Lead', role: 'ADMIN' }
let storeId = ''
let seq = 0

async function slyLine(opts: { files: boolean; status?: string | null; link?: string | null; folder?: string | null; sent?: boolean; fromLibrary?: boolean }) {
  seq += 1
  const id = `gid://test/Order/own-files-${seq}`
  const link = opts.link === undefined ? HUF : opts.link
  await prisma.order.create({ data: {
    id, projectId: PROJECT, storeId, shopifyOrderNumber: `#OWF${seq}`, financialStatus: 'PAID', currency: 'USD',
    grossAmount: 1, expectedPayout: 1, totalFees: 0, refundedAmount: 0, placedAt: new Date('2026-11-17'), pipelineStatus: 'READY_TO_PRODUCTION',
    designReady: true, designDriveLink: link,
    lines: { create: [{ shopifyLineId: 'l1', sku: SKU, productTitle: 'Varsity', qty: 1, linePosition: 1, unitPrice: 1, resolvedSupplierId: SUP,
      variantOptions: '{"House":"Sly","Size":"L"}', designDriveLink: link, customAttributesJson: '[]',
      ...(opts.sent ? { exportedAt: new Date('2026-11-20'), exportedToSupplierId: SUP } : {}) }] },
  } })
  const art = opts.files ? await prisma.designArtwork.create({ data: {
    orderId: id, shopifyLineId: 'l1', printArea: 'Artwork', version: 1, fileName: 'sly.png', size: 1, mimeType: 'image/png', storagePath: `x/own-${seq}.png`, storage: 'LOCAL',
  } }) : null
  const key = `OWF${seq}_1`
  if (opts.status !== null) {
    await prisma.designTask.create({ data: { orderId: id, shopifyLineId: 'l1', taskKey: key, status: opts.status ?? 'REVIEW', fromLibrary: opts.fromLibrary ?? true, kpi: 0, driveFolderUrl: opts.folder ?? null } })
  }
  return { id, key, own: art ? `/api/design-studio/file/${art.id}` : null }
}
const line = (orderId: string) => prisma.orderLine.findFirstOrThrow({ where: { orderId } })
const orderOf = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } })
const task = (taskKey: string) => prisma.designTask.findUniqueOrThrow({ where: { taskKey }, include: { events: true } })
const gateOrder = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true, designTasks: true, supplierPushes: true } })
const exportRows = async (id: string) => {
  const orders = (await listOrdersWithLines({ storeId } as any)).filter(o => o.id === id)
  return buildOrdersForCsv({ orders, supplierId: SUP, columns: [{ source: 'line.designDriveLink' }, { source: 'order.designDriveLink' }], perOrder: false, linesOf: o => o.lines })
}

beforeAll(async () => {
  await prisma.project.upsert({ where: { id: PROJECT }, create: { id: PROJECT, name: 'Own files', startDate: new Date('2026-06-01') }, update: {} })
  storeId = (await prisma.shopifyStore.upsert({ where: { shop: 'own-files.myshopify.com' }, create: { shop: 'own-files.myshopify.com', projectId: PROJECT }, update: {} })).id
  await prisma.supplier.upsert({ where: { code: 'OWNFILES' }, create: { id: SUP, name: 'Own Files Supplier', code: 'OWNFILES' }, update: {} })
  await prisma.skuSupplierDesign.create({ data: { sku: SKU, supplierId: SUP, ready: true, designLink: HUF, source: 'STUDIO' } })
})
afterAll(async () => {
  await prisma.order.deleteMany({ where: { storeId } })
  await prisma.skuSupplierDesign.deleteMany({ where: { supplierId: SUP } })
  await prisma.supplier.deleteMany({ where: { id: SUP } })
})

describe('a supplier only ever gets the files approved for the line (LIT7072_1: a Sly jacket went out with the Huf folder of its SKU)', () => {
  it('a line without an approved design is missing one, whatever its SKU had before', () => {
    const state = { index: 0, sku: SKU, isNonProduct: false, requiresDesign: true, resolvedSupplierId: SUP, customized: false }
    expect(orderDesignState([{ ...state, existingDesignLink: null }])).toMatchObject({ ready: false, missing: [{ sku: SKU }] })
    expect(orderDesignState([{ ...state, existingDesignLink: OWN }])).toMatchObject({ ready: true, missing: [] })
    expect(orderDesignState([{ ...state, requiresDesign: false, resolvedSupplierId: null, existingDesignLink: null }]).ready).toBe(false)
  })

  it('knows its own links from those of another order', () => {
    const files = [{ id: 'a1', driveWebViewLink: 'https://drive.google.com/file/d/F1/view', publicToken: 'tok' }]
    expect(isOwnDesignLink(`${OWN}?usp=sharing`, files, OWN)).toBe(true)
    expect(isOwnDesignLink('/api/design-studio/file/a1', files)).toBe(true)
    expect(isOwnDesignLink('https://x.example/api/public/artwork/tok/a.png', files)).toBe(true)
    expect(isOwnDesignLink('https://drive.google.com/file/d/F1/view', files)).toBe(true)
    expect(isOwnDesignLink('/api/design-studio/file/a2', files)).toBe(false)
    expect(isOwnDesignLink(HUF, files, OWN)).toBe(false)
    expect(isOwnDesignLink(`https://drive.google.com/file/d/F1/view | ${HUF}`, files, OWN)).toBe(false)
    expect(isOwnDesignLink(HUF, [], null)).toBe(false)
    expect(isOwnDesignLink(null, files, OWN)).toBe(false)
  })

  it('approving replaces a link of another order by the approved files', async () => {
    const t = await slyLine({ files: true, fromLibrary: false })
    expect((await transitionTask(t.key, leader, { to: 'DONE' })).task.status).toBe('DONE')
    expect((await line(t.id)).designDriveLink).toBe(t.own)
    expect((await orderOf(t.id)).designDriveLink).toBe(t.own)
    expect((await task(t.key)).events.some(e => e.message.includes('giữ link hiện tại'))).toBe(false)
  })

  it('a line with a link and no file cannot be approved', async () => {
    const t = await slyLine({ files: false, fromLibrary: false })
    await expect(transitionTask(t.key, leader, { to: 'DONE' })).rejects.toThrow('No artwork uploaded')
  })

  it('the sync takes the link of another order off a line not sent yet, and the order waits for its design', async () => {
    const waiting = await slyLine({ files: false, status: 'NEW' })
    const review = await slyLine({ files: true, status: 'REVIEW' })
    const bare = await slyLine({ files: false, status: null })
    for (const t of [waiting, review, bare]) {
      expect((await syncDesignTasks(t.id)).foreignLinks).toBe(1)
      expect((await line(t.id)).designDriveLink).toBeNull()
      expect(await orderOf(t.id)).toMatchObject({ designReady: false, designDriveLink: null, pipelineStatus: 'PENDING_DESIGN' })
      expect((await syncDesignTasks(t.id)).foreignLinks).toBe(0)
    }
    expect(await task(waiting.key)).toMatchObject({ status: 'NEW', fromLibrary: false })
    expect((await task(waiting.key)).dueAt).not.toBeNull()
    expect((await task(waiting.key)).events.some(e => e.message.includes(HUF))).toBe(true)
    expect(await task(review.key)).toMatchObject({ status: 'REVIEW' })
    expect(await task(bare.key)).toMatchObject({ status: 'NEW', fromLibrary: false })
  })

  it('an approved line gets the link of its approved files; with none it is not approved', async () => {
    const t = await slyLine({ files: true, status: 'DONE' })
    await syncDesignTasks(t.id)
    expect((await line(t.id)).designDriveLink).toBe(t.own)
    expect(await task(t.key)).toMatchObject({ status: 'DONE' })
    const empty = await slyLine({ files: false, status: 'DONE' })
    await syncDesignTasks(empty.id)
    expect((await line(empty.id)).designDriveLink).toBeNull()
    expect(await task(empty.key)).toMatchObject({ status: 'NEW' })
  })

  it('its own link and the link of a line already sent stay', async () => {
    const own = await slyLine({ files: true, status: 'DONE', link: OWN, folder: OWN })
    expect((await syncDesignTasks(own.id)).foreignLinks).toBe(0)
    expect((await line(own.id)).designDriveLink).toBe(OWN)
    const sent = await slyLine({ files: true, status: 'DONE', sent: true })
    expect((await syncDesignTasks(sent.id)).foreignLinks).toBe(0)
    expect((await line(sent.id)).designDriveLink).toBe(HUF)
  })

  it('a line leaves only with a DONE task: a link, or the order marked ready, is not an approval', async () => {
    const bare = await slyLine({ files: true, status: null })
    const review = await slyLine({ files: true, status: 'REVIEW' })
    for (const t of [bare, review]) {
      const o = await gateOrder(t.id)
      expect(readyLines(o as any)).toEqual([])
      expect(planPushLines(o as any, o.lines, []).held).toEqual([])
      expect(planPushLines({ ...o, designTasks: o.designTasks } as any, o.lines, []).lines.every(l => o.designTasks.some(x => x.shopifyLineId === l.shopifyLineId && x.status === 'DONE'))).toBe(false)
    }
    const done = await slyLine({ files: true, status: 'DONE', link: OWN, folder: OWN })
    expect(readyLines(await gateOrder(done.id) as any)).toHaveLength(1)
  })

  it('the export and the supplier sheet refuse a link of another order, and print the own folder', async () => {
    const bad = await slyLine({ files: true, status: 'DONE' })
    const refused = await exportRows(bad.id)
    expect(refused.ordersForCsv).toEqual([])
    expect(refused.problems[0].reason).toContain('không phải file của chính dòng')
    const good = await slyLine({ files: true, status: 'DONE', link: OWN, folder: OWN })
    const rows = await exportRows(good.id)
    expect(rows.problems).toEqual([])
    expect(rows.ordersForCsv[0]).toMatchObject({ designDriveLink: OWN, lines: [{ designDriveLink: OWN }] })
  })

  it('a line without a link never prints the link of another line of its order', async () => {
    const t = await slyLine({ files: true, status: 'DONE', link: OWN, folder: OWN })
    await prisma.orderLine.create({ data: { orderId: t.id, shopifyLineId: 'l2', sku: SKU, productTitle: 'Varsity', qty: 1, linePosition: 2, unitPrice: 1, resolvedSupplierId: SUP } })
    expect((await exportRows(t.id)).problems).toHaveLength(1)
  })
})
