import type { LibraryProductStatus } from '@/lib/artwork-fields'
import type { TaskLibraryState } from '@/lib/artwork-library-types'
import type { RenderJobView } from '@/lib/artwork-render-eligibility'
import type { HandoffCard, HandoffLine, HandoffPush, HandoffState } from '@/lib/handoff-shared'
import type { FileKind } from '@/lib/task-files'

export type { FileKind, HandoffCard, HandoffLine, HandoffPush, HandoffState }

export type TaskStatus = 'NEW' | 'ASSIGNED' | 'DOING' | 'REVIEW' | 'REJECTED' | 'ASK_CUSTOMER' | 'DONE' | 'CANCELLED'
export type AgentJobKind = 'FIX' | 'MAKE' | 'MOCKUP' | 'LIBRARY_APPLY'
export type AgentJobStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'NEEDS_OWNER' | 'FAILED' | 'CANCELLED'
export type AgentAffectedRow = { taskKey: string; orderNumber: string; placedAt: string; taskStatus: string | null; sent: boolean; sameSupplierSku: boolean }
export type AgentTaskView = {
  jobId: string; kind: AgentJobKind; status: AgentJobStatus; stage: string | null; rounds: number
  summary: string | null; error: string | null; requestedBy: string | null
  libraryState: 'ASKED' | 'YES' | 'NO' | 'APPLIED' | null
  affected: AgentAffectedRow[]; fulfilledCount: number
  apply: { status: AgentJobStatus; summary: string | null } | null
}

export type Readiness = 'AUTO' | 'LOW' | 'MANUAL'

export type Me = { id: string; name: string; role: string; isLeader: boolean; canApprove: boolean; canHandoff: boolean; canEditNote?: boolean }

export type TaskRow = {
  outsourceCode?: string | null
  id: string; taskKey: string; status: TaskStatus; readiness: Readiness; assigneeId: string | null; assigneeName: string | null
  kpi: number; dueAt: string | null; slaHours: number; rejectReasons: string[]; rejectNote: string | null
  orderId: string; orderNumber: string; placedAt: string; shopifyLineId: string; linePosition: number
  sku: string | null; productTitle: string; variantTitle: string | null; previewUrl: string | null; imageUrl: string | null
  supplierName: string | null; customized: boolean; storeName: string
  dropship: boolean
  unmapped: boolean; hasPrint: boolean; productKey: string
  mapping: 'READY' | 'UNMAPPED' | 'NO_TEMPLATE'; mappingHint: string | null
  agent: 'QUEUED' | 'RUNNING' | null
  driveFolderUrl: string | null
}

/** A product line already sent to its supplier that never had a design task; a search lists it beside the tasks. */
export type SentLineRow = {
  lineId: string; lineKey: string; orderId: string; orderNumber: string; placedAt: string; pipelineStatus: string; sentAt: string | null
  sku: string | null; productTitle: string; variantTitle: string | null; qty: number
  previewUrl: string | null; imageUrl: string | null; supplierName: string | null; storeName: string
  personalization: { key: string; value: string; source?: 'customall' }[]
  designLinks: string[]
  sourcePrintFiles: { printArea: string; url: string }[]
}

/** `shaped`: the template's guide draws this piece's real outline, so the canvas shows no box around it and names it above. */
export type TemplateArea = { name: string; x: number; y: number; w: number; h: number; shaped?: boolean; sizing?: 'MATCH_PRINT_CUT' }

export type TemplateAreaSet = { label: string; widthPx: number; heightPx: number; areas: TemplateArea[]; filesUntil?: string }

export type TemplateRow = {
  id: string; name: string; widthPx: number; heightPx: number; dpi: number; bleedIn: number; safeIn: number; mirror: boolean
  areas: TemplateArea[]; guideImageUrl: string | null; templateUrl: string | null
  /** Part sets a line may deliver instead of `areas`; `areaSet` names the one this view shows, null = the template's own areas. */
  altSets?: TemplateAreaSet[]; areaSet?: string | null
}

export type TemplateListRow = TemplateRow & { supplierId: string; supplierSku: string | null; supplierName: string; supplierCode: string }

export type ArtworkRow = {
  id: string; kind: FileKind; printArea: string; version: number; fileName: string; size: number
  mimeType: string; uploadedById: string | null; createdAt: string; url: string
  widthPx: number | null; heightPx: number | null
  storage: 'LOCAL' | 'DRIVE'; driveWebViewLink: string | null; driveFileId: string | null
  source: 'MANUAL' | 'AUTO'; previewUrl: string | null
}

export type WorkspaceLine = {
  productionEdit?: import('@/lib/production-override').ProductionOverride | null
  id: string; shopifyLineId: string; linePosition: number; sku: string | null; productTitle: string; variantTitle: string | null
  qty: number; isNonProduct: boolean; customized: boolean
  variantOptions: Record<string, string>
  attributesLoaded: boolean
  personalization: { key: string; value: string; source?: 'customall' }[]
  customallPending: boolean
  customerDesignLink: string | null
  customizedUrl: string | null
  previewUrl: string | null
  imageUrl: string | null
  imageIsVariant: boolean | null
  sourcePrintFiles: { printArea: string; url: string }[]
  supplier: { id: string; name: string; code: string; apiType?: string | null } | null
  supplierSku: string | null
  supplierProduct?: string | null
  templateUrl: string | null
  masterArtworkUrl: string | null
  designStatus: string
  designDriveLink: string | null
  designNote: string | null
  printAreas: string[]
  artworks: ArtworkRow[]
}

export type OrderInfo = {
  id: string; shopifyOrderNumber: string; placedAt: string; pipelineStatus: string; orderType: string
  designReady: boolean; trelloCardUrl: string | null
  shipTo?: { countryCode: string | null; countryName: string | null; place: string | null }
  addOns?: AddOn[]
  store: { shop: string; projectId: string; projectName: string }
}

export type AddOn = { title: string; variantTitle: string | null; qty: number; details: string }

export type TaskEvent = { id: string; type: string; message: string; actorName: string | null; createdAt: string }

export type TrelloMode = 'BOTH' | 'READ_ONLY' | 'OFF'
export type DesignSettings = { slaCustomHours: number; slaNonCustomHours: number; kpiByType: Record<string, number>; rejectReasons: string[]; designerCanApprove: boolean; trelloMode: TrelloMode; agent: { autoFixOnReject: boolean; maxConcurrent: number; leaseMinutes: number } }

export type LayerFit = 'shrink' | 'wrap' | 'none'
export type LayerMapEntry = { field: string; layer: string; font?: string; maxChars?: number; fit: LayerFit }
export type TaskProfile = { key: string; status: LibraryProductStatus; layerMap: LayerMapEntry[] }

export type TaskDetail = {
  task: TaskRow; line: WorkspaceLine; order: OrderInfo; template: TemplateRow | null
  profile: TaskProfile | null; profileRouteKey: string | null
  events: TaskEvent[]; assignable: { id: string; name: string }[]; settings: DesignSettings; prevStatus: TaskStatus | null
  slots: string[]; me: Me; driveConnected: boolean
  driveFolder?: { url: string } | null
  library: TaskLibraryState | null
  autoRender: RenderJobView | null
  teeinblue?: boolean
  /** The line is at its supplier and the order open: "Sửa & gửi lại" asks why and reopens this line only. */
  reopensSentLine?: boolean
  agent: AgentTaskView | null
  handoff?: HandoffState | null
}

/** A row of "Đã update design / Cần báo xưởng" (server: SupplierFixRow in lib/design-tasks). */
export type SupplierFixRow = {
  bondre?: { po: string; version: string; message: string; verified: boolean; printLink: string | null }
  taskKey: string; orderId: string; orderNumber: string; storeName: string; productTitle: string; taskStatus: TaskStatus
  supplierId: string | null; supplierName: string | null
  reason: string | null; note: string | null
  reopenedBy: string | null; reopenedAt: string
  approvedAt: string | null
  toldBy: string | null; toldAt: string | null
  linkKind: 'SAME_FOLDER' | 'NEW_LINK' | null
  supplierLink: string | null
  designLink: string | null
  /** The task folder once it holds the fix: the link to send (NEW_LINK) or the proof the old one is right (SAME_FOLDER). */
  readyLink: string | null
  /** A told row: the link the told event wrote. */
  toldLink: string | null
}

export type SupplierFixList = {
  waiting: SupplierFixRow[]; told: SupplierFixRow[]; fixing: SupplierFixRow[]; waitingTotal: number; suppliers: { id: string; name: string }[]
}

export type ReviewCard = {
  task: TaskRow; line: WorkspaceLine; slots: string[]; push?: HandoffPush | null
  template?: TemplateRow | null; profile?: TaskProfile | null; library?: TaskLibraryState | null; shipTo?: OrderInfo['shipTo'] | null
}

export type TransitionBody = {
  to: TaskStatus; note?: string; reasons?: string[]; assigneeId?: string; kpi?: number; dueHours?: number; continue?: boolean; acceptMissingAreas?: boolean
}
