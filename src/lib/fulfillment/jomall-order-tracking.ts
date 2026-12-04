import type { SheetRow } from './parse-sheet'

const headerName = (value: string) => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const cancelled = (value: string) => /cancel/i.test(value)
const validLastmile = (value: string) => /^[a-z0-9][a-z0-9-]{4,}$/i.test(value)
  && !/^(?:JMWL|pending|waiting|cancel|none|null)/i.test(value)

export function parseJomallOrderTracking(cells: string[][]): SheetRow[] {
  const headers = (cells[0] ?? []).map(headerName)
  const orderCol = headers.indexOf('order number')
  const lastmileCol = headers.indexOf('lastmile tracking number')
  const trackingCol = headers.indexOf('tracking')
  if (orderCol < 0 || lastmileCol < 0) throw new Error('Sheet Jomall thiếu cột Order Number hoặc Lastmile tracking number')
  if (headers.filter(h => h === 'order number').length !== 1 || headers.filter(h => h === 'lastmile tracking number').length !== 1) {
    throw new Error('Sheet Jomall có cột mã dòng hoặc lastmile bị trùng')
  }
  const rows: SheetRow[] = []
  const seen = new Set<string>()
  for (let i = 1; i < cells.length; i++) {
    const row = cells[i]
    const orderToken = String(row[orderCol] ?? '').trim().replace(/^#/, '').toUpperCase()
    const tracking = String(row[lastmileCol] ?? '').trim()
    if (!orderToken || !validLastmile(tracking) || cancelled(String(row[trackingCol] ?? ''))) continue
    const key = `${orderToken} ${tracking}`
    if (seen.has(key)) continue
    seen.add(key)
    // Older tabs contain bare order numbers and redo suffixes. Show those as held plans instead of guessing a line.
    rows.push({ orderToken, tracking, strictLineKey: true })
  }
  return rows
}

export async function readJomallOrderTracking(
  spreadsheetId: string,
  reader: { listTabs: (id: string) => Promise<string[]>; readRange: (id: string, tab: string, range: string) => Promise<string[][]> },
): Promise<SheetRow[]> {
  const tabs = (await reader.listTabs(spreadsheetId)).filter(t => /^ORDER (?:0?[1-9]|1[0-2])-\d{4}$/.test(t))
  if (!tabs.length) throw new Error('Sheet Jomall không có tab ORDER tháng-năm')
  const rows: SheetRow[] = []
  for (const tab of tabs) {
    try {
      rows.push(...parseJomallOrderTracking(await reader.readRange(spreadsheetId, tab, 'A:AZ')))
    } catch (e) {
      throw new Error(`Không đọc được Jomall ${tab}: ${e instanceof Error ? e.message : 'lỗi'}`)
    }
  }
  return rows
}
