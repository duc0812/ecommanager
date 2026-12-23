import type { WorkspaceLine } from '@/lib/design-studio'
import type { LineHold } from '@/lib/line-export'

export type HandoffMode = 'API' | 'CSV' | 'SHEET'
export type SupplierApiKind = 'pgprints' | 'merchize' | 'bondre' | 'printway' | 'catkissfish' | 'lenful' | 'printposs' | 'toaddit' | 'shineon' | 'pressify'

export const SUPPLIER_API_NAMES: Record<SupplierApiKind, string> = { pgprints: 'PGprints', merchize: 'Merchize', bondre: 'Bondre', printway: 'Printway', catkissfish: 'CatKissFish', lenful: 'Lenful', printposs: 'Printposs', toaddit: 'Toaddit', shineon: 'ShineOn', pressify: 'Pressify' }

export type HandoffPush = { status: string; supplierOrderCode: string | null; externalOrderId: string }

/** A live push as one line sees it: the supplier order that carries this line. */
export type LinePush = HandoffPush & { apiKind: SupplierApiKind | null }

/** Where a line was written on a supplier's order sheet: the tab and the row number. */
export type LineSheetRow = { supplierName: string | null; tab: string; row: number | null }

/** "Đã gửi xưởng Jomall · dòng 574 sheet ORDER 11-2026" for a line written to a supplier's sheet. */
export function sheetRowLabel(r: LineSheetRow): string {
  return `Đã gửi xưởng${r.supplierName ? ` ${r.supplierName}` : ''}${r.row != null ? ` · dòng ${r.row}` : ''} sheet ${r.tab}`
}

export type HandoffState = {
  /** At least one line can go to its supplier now. */
  pending: boolean
  readyLineIds: string[]
  sentLineIds: string[]
  /** A ready API line can go now, with or without a live push of its supplier beside it. */
  pushBeside: boolean
  blocked: string | null
  mode: HandoffMode
  apiName: string | null
  /** Which supplier's push window the order opens; an unsent Merchize line opens Merchize's, then another API supplier's. */
  apiKind?: SupplierApiKind
  /** A Merchize line has not been sent; it can only go by API. */
  merchizeOpen?: boolean
  /** The API supplier with an unsent line and a saved key; those lines go by API, not CSV. */
  apiOpenKind?: SupplierApiKind | null
  /** Supplier id → the API window its unsent lines open now; the hub's tab for that supplier sends with it. */
  apiBySupplier?: Record<string, SupplierApiKind>
  /** The order has lines of an API supplier, and another supplier's unsent lines that still wait for a CSV export. */
  csvRemainder?: boolean
  /** A line of a supplier on the sheet channel has not been sent; it can only go through the hub. */
  sheetOpen?: boolean
  /** CSV is locked for every supplier: a line with no API or sheet has nowhere to go until it opens. */
  csvLocked?: boolean
  apiNote: string | null
  handedOff: { at: string; mode: HandoffMode; byName: string | null } | null
  canUndo: boolean
  push: HandoffPush | null
  /** OrderLine id → the live push that carries that line; a line no live push carries has no entry. */
  pushByLine?: Record<string, LinePush>
  /** OrderLine id → the supplier sheet row the line was written to. */
  sheetRowByLine?: Record<string, LineSheetRow>
}

/**
 * The order's state as one supplier's tab of the hub sends it: that supplier's API window when its lines go by API,
 * otherwise no API at all, so a CSV supplier's tab never opens another supplier's window.
 */
export function stateForSupplier(state: HandoffState, supplierId: string): HandoffState {
  if (!state.apiBySupplier) return state
  const kind = state.apiBySupplier[supplierId]
  if (kind) return { ...state, mode: 'API', apiKind: kind, apiName: SUPPLIER_API_NAMES[kind] }
  return state.mode === 'API' ? { ...state, mode: 'CSV', apiName: null } : state
}

export type HandoffLine = {
  line: WorkspaceLine; slots: string[]; apiSku: string | null; driveFolderUrl: string | null
  /** The order's line key ("LIT123_1"): what the card shows and what the sheet, CSV and supplier refs carry. */
  lineKey: string
  /** The key of this line's own design task, which the card opens; null when the line has no task. */
  taskKey: string | null
  /** The line's base cost for its whole quantity, null while no cost is known. Shipping is not in it. */
  baseCost: number | null
  /** The Shopify product type, shown beside the supplier's product so a wrong mapping is seen at a glance. */
  productType: string | null
  /** What a send writes to the supplier's sheet for this line, shown on the card to be checked first. */
  send: { sku: string | null; size: string; color: string; customName: string }
  /** Supplier this line was already sent to, null while it waits. */
  exportedTo: string | null
  /** Why this line is out of every send and count for now; null when it can go. */
  waiting?: LineHold | null
  /** Print parts whose newest file does not match the template size. */
  wrongSizeAreas: string[]
  /** What today's mapping would pick when it differs from the supplier the line was costed with (an order older than the mapping). */
  mappingNow: { supplierName: string; sku: string } | null
}

/** PGprints holds a new order this long (set on the PGprints account) before it goes to production; it can be cancelled until then. */
export const COOLING_OFF_HOURS = 2

export type SentStage = 'CSV_WAITING' | 'CSV_EXPORTED' | 'SHEET_SENT' | 'API_SENDING' | 'API_COOLING' | 'API_SENT' | 'TRACKING' | 'FULFILLED'

export type HandoffSent = {
  stage: SentStage; via: HandoffMode; at: string | null; byName: string | null
  code: string | null; remoteStatus: string | null; cancelUntil: string | null
  tracking: { number: string; carrier: string | null; url: string | null }[]
}

export const SENT_STAGE_LABELS: Record<SentStage, string> = {
  CSV_WAITING: 'Chờ xuất CSV',
  CSV_EXPORTED: 'Đã xuất CSV',
  SHEET_SENT: 'Đã ghi vào sheet xưởng',
  API_SENDING: 'Đang gửi API — chưa rõ kết quả',
  API_COOLING: 'Đã gửi API — còn huỷ được',
  API_SENT: 'Đã gửi API — xưởng đang xử lý',
  TRACKING: 'Đã có tracking',
  FULFILLED: 'Đã giao (Shopify fulfilled)',
}

export type HandoffCard = {
  order: {
    id: string; orderNumber: string; placedAt: string; storeName: string; pipelineStatus: string
    customerName: string | null; country: string | null; countryCode: string | null; countryName: string | null; shipTo: string | null
  }
  suppliers: { id: string; name: string; code: string }[]
  lines: HandoffLine[]
  state: HandoffState
  /** "Đã xuất 1/2 xưởng — còn chờ: Jomall" while some suppliers already got their lines. */
  exportNote: string | null
  /** Set on the "Đã chuyển xưởng" list only. */
  sent: HandoffSent | null
  /** Earliest design-task due among the order's non-cancelled tasks; null when none has a due. */
  dueAt: string | null
}

/** The "Duyệt sản xuất" tab of orders with a line no supplier is mapped to. */
export const UNMAPPED_TAB = 'none'

export type HubChannel = 'API' | 'CSV' | 'SHEET'

/**
 * One supplier's tab: the orders with an unsent line of that supplier, and what those lines cost.
 * `designCount` is the orders still in design, what is coming next.
 */
export type HubTab = { id: string; name: string; channel: HubChannel | null; orderCount: number; baseCostTotal: number; designCount: number }

export const HANDOFF_LABELS = {
  produceApi: 'Sản xuất - API',
  produceSheet: 'Sản xuất - Sheet',
  api: (name: string | null) => `Chuyển supplier qua API (${name ?? 'API'})`,
  csv: 'Lưu chờ xuất CSV',
  generic: 'Chuyển supplier',
  wait: 'Chờ người phụ trách xuất xưởng',
  savedCsv: 'Đã lưu chờ xuất CSV',
  undo: 'Hoàn tác',
} as const

export function pushChipLabel(push: HandoffPush, kind: SupplierApiKind = 'pgprints'): string {
  const code = push.supplierOrderCode ?? push.externalOrderId
  const name = SUPPLIER_API_NAMES[kind]
  return push.status === 'CREATED' ? `Đã gửi ${name} ${code}` : `Đang gửi ${name} ${code} — chưa rõ kết quả`
}
