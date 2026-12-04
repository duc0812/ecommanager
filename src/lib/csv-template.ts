export type CsvColumn = {
  header: string
  source: string
}

export type CsvTemplate = {
  rowMode: 'PER_LINE' | 'PER_ORDER'
  columns: CsvColumn[]
}

export type OrderLineForCsv = {
  lineKey?: string | null
  sku: string | null
  supplierSku: string | null
  supplierBaseSku?: string | null
  /** The supplier's own code for the item (SupplierProduct.apiSku): NAZA's "yifu-shengdan0daidian" where our SKU is a label. */
  supplierApiSku?: string | null
  qty: number
  productTitle: string
  variantTitle: string | null
  unitPrice?: number | null
  supplierProductType?: string | null
  supplierProductName?: string | null
  supplierVariant1Name?: string | null
  supplierVariant1Value?: string | null
  supplierVariant2Name?: string | null
  supplierVariant2Value?: string | null
  previewCdnUrl?: string | null
  designDriveLink?: string | null
  designLinks?: string | null
  designAreaLinks?: Record<string, string> | null
  mockupLink?: string | null
  crogsPrice?: number | null
  crogsTotal?: number | null
  designNote?: string | null
  /** Sheet channel: "#LIT123_1", so Auto Fulfill closes only this line. */
  lineRef?: string | null
  customName?: string | null
  sizeLabel?: string | null
}

export const DESIGN_AREA_SOURCE_PREFIX = 'line.designArea:'
/** The mockup the factory should follow: the newest mockup file uploaded in Design Studio, else the customer preview, else the product image. */
export const MOCKUP_LINK_SOURCE = 'line.mockupLink'

export function designAreaSource(areaName: string): string {
  return `${DESIGN_AREA_SOURCE_PREFIX}${areaName}`
}

function designAreaLink(links: Record<string, string> | null | undefined, areaName: string): string {
  if (!links) return ''
  const wanted = areaName.trim()
  if (!wanted) return ''
  if (links[wanted] != null) return links[wanted]
  const key = Object.keys(links).find(k => k.trim().toLowerCase() === wanted.toLowerCase())
  return key ? links[key] : ''
}

export type OrderForCsv = {
  shopifyOrderNumber: string
  customerName: string | null
  customerEmail: string | null
  shippingCountry: string | null
  shippingState: string | null
  /** 2-letter code (WI, ON) for US/CA, from the order or its state name; null elsewhere. */
  shippingStateCode?: string | null
  shippingName?: string | null
  shippingAddress1?: string | null
  shippingAddress2?: string | null
  shippingCity?: string | null
  shippingZip?: string | null
  shippingPhone?: string | null
  financialStatus?: string | null
  fulfillmentStatus?: string | null
  designDriveLink?: string | null
  trelloCardUrl?: string | null
  placedAt: Date
  lines: OrderLineForCsv[]
  /** Sheet channel: the day the order is sent, and the order number without the #. */
  sentDate?: string
  orderCode?: string
}

function resolveSource(source: string, ctx: { order: OrderForCsv; line: OrderLineForCsv | null }): string {
  // "line.sku|line.supplierSku": the first source that gives a value.
  if (source.includes('|') && !source.startsWith('literal:')) {
    for (const part of source.split('|')) {
      const value = resolveSource(part.trim(), ctx)
      if (value.trim()) return value
    }
    return ''
  }
  if (source.startsWith('literal:')) return source.slice('literal:'.length)
  if (source === 'order.placedDate') return ctx.order.placedAt.toISOString().slice(0, 10)
  if (source === 'order.shippingAddressFull') {
    return [ctx.order.shippingAddress1, ctx.order.shippingAddress2].filter(Boolean).join(', ')
  }
  if (source.startsWith(DESIGN_AREA_SOURCE_PREFIX)) {
    return ctx.line ? designAreaLink(ctx.line.designAreaLinks, source.slice(DESIGN_AREA_SOURCE_PREFIX.length)) : ''
  }
  if (source === 'line.designSku' && ctx.line) return ctx.line.sku ?? ''
  if (source === 'line.itemName' && ctx.line) {
    return [ctx.line.productTitle, ctx.line.variantTitle].filter(Boolean).join(' - ')
  }
  const parts = source.split('.')
  const root = parts[0]
  if (root === 'order') {
    const key = parts[1] as keyof OrderForCsv
    const val = ctx.order[key]
    if (val instanceof Date) return val.toISOString()
    return val == null ? '' : String(val)
  }
  if (root === 'line' && ctx.line) {
    const key = parts[1] as keyof OrderLineForCsv
    const val = ctx.line[key]
    return val == null || typeof val === 'object' ? '' : String(val)
  }
  return ''
}

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

/** One line's values for these columns, in their order. */
export function renderRow(columns: { source: string }[], order: OrderForCsv, line: OrderLineForCsv): string[] {
  return columns.map(c => resolveSource(c.source, { order, line }))
}

export function renderCsv(template: CsvTemplate, orders: OrderForCsv[]): string {
  const rows: string[][] = []
  rows.push(template.columns.map(c => c.header))
  for (const order of orders) {
    if (template.rowMode === 'PER_ORDER') {
      rows.push(template.columns.map(c => resolveSource(c.source, { order, line: null })))
    } else {
      for (const line of order.lines) {
        rows.push(template.columns.map(c => resolveSource(c.source, { order, line })))
      }
    }
  }
  return rows.map(r => r.map(csvEscape).join(',')).join('\n')
}
