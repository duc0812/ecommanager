import { DEFAULT_ROLE_PERMISSIONS, FeaturePermission, UserRole, isUserRole } from '@/lib/roles'

type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type ApiAccess = 'PUBLIC' | 'ANY' | 'SUPERADMIN' | 'ADMIN' | FeaturePermission[] | { adminOr: FeaturePermission[] }
type ApiRule = { prefix: string; suffix?: string; exact?: boolean; methods?: ApiMethod[]; access: ApiAccess }

const READ: ApiMethod[] = ['GET']
const WRITE: ApiMethod[] = ['POST', 'PUT', 'PATCH', 'DELETE']
const FULFILLMENT_READERS: FeaturePermission[] = [
  'fulfillment_dashboard', 'fulfillment_orders', 'fulfillment_export', 'fulfillment_suppliers',
  'fulfillment_mapping', 'fulfillment_tracking', 'need_to_fix',
]

export const API_ACCESS_RULES: ApiRule[] = [
  { prefix: '/api/auth/login', access: 'PUBLIC' },
  { prefix: '/api/auth/logout', access: 'ANY' },
  { prefix: '/api/auth/me', access: 'ANY' },
  { prefix: '/api/auth/shopify/callback', access: 'PUBLIC' },
  { prefix: '/api/auth/shopify-config', access: 'SUPERADMIN' },
  { prefix: '/api/auth/google/callback', access: 'PUBLIC' },
  { prefix: '/api/auth/google', access: 'SUPERADMIN' },
  { prefix: '/api/setup/google-sheets', access: 'SUPERADMIN' },
  { prefix: '/api/setup/google-drive/push-local', access: 'ADMIN' },
  { prefix: '/api/setup/google-drive', access: 'SUPERADMIN' },
  { prefix: '/api/auth/shopify', access: 'SUPERADMIN' },
  { prefix: '/api/auth/status', methods: READ, access: ['shopify', 'setup_store'] },
  { prefix: '/api/auth/status', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/auto-sync', access: ['projects'] },
  { prefix: '/api/finance/other-bills', access: ['other_bills'] },
  { prefix: '/api/finance/fulfillment', access: ['fulfillment_dashboard'] },
  { prefix: '/api/clone-worker/', access: 'PUBLIC' },
  { prefix: '/api/fulfillment/clone/settings', access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/clone', access: ['fulfillment_clone'] },
  { prefix: '/api/fulfillment/auto-fulfill/config', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/auto-fulfill', access: ['fulfillment_dashboard', 'fulfillment_tracking'] },
  { prefix: '/api/fulfillment/crawler', access: ['fulfillment_crawler'] },
  { prefix: '/api/public/artwork/', access: 'PUBLIC' },
  { prefix: '/api/public/pgprints/tracking', exact: true, methods: ['POST'], access: 'PUBLIC' },
  { prefix: '/api/public/shineon/shipment', exact: true, methods: ['POST'], access: 'PUBLIC' },
  { prefix: '/api/public/lark/events', exact: true, methods: ['POST'], access: 'PUBLIC' },
  { prefix: '/api/fulfillment/pgprints/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/pgprints/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/pgprints/settings', methods: READ, access: ['fulfillment_suppliers', 'fulfillment_orders', 'fulfillment_export'] },
  { prefix: '/api/fulfillment/pgprints/catalog', methods: READ, access: ['fulfillment_suppliers'] },
  { prefix: '/api/fulfillment/pgprints/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/pgprints/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/pgprints', methods: READ, access: ['fulfillment_orders', 'fulfillment_export'] },
  { prefix: '/api/fulfillment/pgprints', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/merchize/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/merchize/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/merchize', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/bondre/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/bondre/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/bondre/settings', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/bondre/sku-map', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/bondre/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/bondre/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/bondre', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/vnepacket/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/vnepacket/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/vnepacket/settings', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/vnepacket/sync', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/printway/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/printway/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/printway/settings', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/printway/sku-map', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/printway/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/printway/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/printway', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/catkissfish/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/catkissfish/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/catkissfish/settings', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/catkissfish/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/catkissfish/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/catkissfish', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/orders/', suffix: '/recover-phone', methods: ['POST'], access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/toaddit/settings/test', exact: true, methods: ['POST'], access: 'ADMIN' },
  { prefix: '/api/fulfillment/toaddit/settings', exact: true, methods: ['PUT'], access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/toaddit/settings', exact: true, methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/toaddit/catalog', exact: true, methods: ['GET', 'POST'], access: 'ADMIN' },
  { prefix: '/api/fulfillment/toaddit/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/toaddit/orders/', suffix: '/push', methods: ['POST'], access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/toaddit/orders/', suffix: '/update-files', methods: ['POST'], access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/toaddit/orders/', suffix: '/refresh', methods: ['POST'], access: 'ADMIN' },
  { prefix: '/api/fulfillment/toaddit/orders/', suffix: '/cancel', methods: ['POST'], access: 'ADMIN' },
  { prefix: '/api/fulfillment/printposs/settings/test', exact: true, methods: ['POST'], access: 'ADMIN' },
  { prefix: '/api/fulfillment/printposs/settings', exact: true, methods: ['PUT'], access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/printposs/settings', exact: true, methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/printposs/catalog', exact: true, methods: ['POST'], access: 'ADMIN' },
  { prefix: '/api/fulfillment/printposs/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/printposs/orders/', suffix: '/push', methods: ['POST'], access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/printposs/orders/', suffix: '/refresh', methods: ['POST'], access: 'ADMIN' },
  { prefix: '/api/fulfillment/lenful/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/lenful/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/lenful/settings', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/lenful/sku-map', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/lenful/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/lenful/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/lenful', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/pressify/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/pressify/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/pressify/settings', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/pressify/sku-map', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/pressify/sku-map', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/pressify/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/pressify/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/pressify', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/shineon/settings/test', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/shineon/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/shineon/settings', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/shineon/sku-map', methods: READ, access: 'ADMIN' },
  { prefix: '/api/fulfillment/shineon/orders/', suffix: '/preview', methods: READ, access: { adminOr: ['fulfillment_orders', 'fulfillment_export'] } },
  { prefix: '/api/fulfillment/shineon/orders/', suffix: '/push', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/shineon/orders/', suffix: '/release', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/fulfillment/shineon', methods: WRITE, access: 'ADMIN' },
  { prefix: '/api/fulfillment/design-', access: ['fulfillment_orders'] },
  { prefix: '/api/design-agent/runner/', access: 'PUBLIC' },
  { prefix: '/api/design-agent/backfill', access: 'SUPERADMIN' },
  { prefix: '/api/design-agent/settings/lark', access: 'SUPERADMIN' },
  { prefix: '/api/design-agent/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/design-agent/settings', methods: READ, access: ['design_tasks'] },
  { prefix: '/api/design-agent/jobs/', access: ['design_tasks'] },
  { prefix: '/api/design-studio/worker/', access: 'PUBLIC' },
  { prefix: '/api/design-studio/tasks/restore-unsent', access: 'SUPERADMIN' },
  { prefix: '/api/design-studio/tasks/', suffix: '/move-supplier', access: 'SUPERADMIN' },
  { prefix: '/api/design-studio/tasks/', suffix: '/bondre-design', methods: ['POST'], access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/design-studio/supplier-refusal', access: 'SUPERADMIN' },
  { prefix: '/api/design-studio/tasks/', suffix: '/production', access: 'ADMIN' },
  { prefix: '/api/design-studio/handoff/sheet', access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/design-studio/outsource/manage', access: { adminOr: ['design_outsource_manage'] } },
  { prefix: '/api/design-studio/outsource', access: { adminOr: ['design_outsource', 'design_outsource_manage'] } },
  { prefix: '/api/design-studio/orders/', suffix: '/handoff', methods: WRITE, access: { adminOr: ['fulfillment_export'] } },
  { prefix: '/api/design-studio', access: ['design_tasks', 'fulfillment_orders'] },
  { prefix: '/api/fulfillment/export', access: ['fulfillment_export'] },
  { prefix: '/api/fulfillment/mapping', access: ['fulfillment_mapping'] },
  { prefix: '/api/fulfillment/normalize', access: ['fulfillment_orders'] },
  { prefix: '/api/fulfillment/orders', access: ['fulfillment_orders', 'need_to_fix', 'fulfillment_suppliers'] },
  { prefix: '/api/fulfillment/pl-summary', access: ['fulfillment_orders'] },
  { prefix: '/api/fulfillment/status-counts', access: ['fulfillment_orders'] },
  { prefix: '/api/fulfillment/tracking/parcelpanel-config', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/fulfillment/tracking', access: ['fulfillment_tracking'] },
  { prefix: '/api/fulfillment/supplier-performance', access: ['fulfillment_tracking'] },
  { prefix: '/api/fulfillment/suppliers', methods: READ, access: [...FULFILLMENT_READERS, 'design_tasks'] },
  { prefix: '/api/fulfillment/suppliers', methods: WRITE, access: ['fulfillment_suppliers'] },
  { prefix: '/api/fulfillment/task-fix', access: ['need_to_fix'] },
  { prefix: '/api/marketing', access: ['marketing_niche'] },
  { prefix: '/api/meta/accounts', methods: READ, access: ['meta_billing', 'setup_meta', 'marketing_niche'] },
  { prefix: '/api/meta/accounts', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/meta/db-billing', access: ['meta_billing'] },
  { prefix: '/api/meta/import', access: ['meta_billing'] },
  { prefix: '/api/meta/exchange-rates', methods: READ, access: ['meta_billing', 'setup_meta', 'projects'] },
  { prefix: '/api/meta/exchange-rates', methods: WRITE, access: ['setup_meta'] },
  { prefix: '/api/meta/reserve', methods: READ, access: ['meta_billing', 'overview'] },
  { prefix: '/api/meta/reserve', methods: WRITE, access: ['meta_billing'] },
  { prefix: '/api/meta/sync-campaign-insights', access: ['marketing_niche', 'setup_meta'] },
  { prefix: '/api/meta/sync', access: ['meta_billing', 'setup_meta', 'overview'] },
  { prefix: '/api/meta/verify-spend', access: ['setup_meta', 'meta_billing'] },
  { prefix: '/api/overview', access: ['overview'] },
  { prefix: '/api/projects/assign', access: ['setup_hr'] },
  { prefix: '/api/projects/seller-commission', access: 'SUPERADMIN' },
  { prefix: '/api/projects/analytics', access: ['projects'] },
  { prefix: '/api/projects/profit-chart', access: ['projects'] },
  { prefix: '/api/projects/snapshot', access: ['projects'] },
  { prefix: '/api/projects', exact: true, methods: READ, access: 'ANY' },
  { prefix: '/api/projects', exact: true, methods: WRITE, access: ['setup_projects'] },
  { prefix: '/api/projects/', access: ['projects'] },
  { prefix: '/api/shopify/orders/sync', access: ['shopify', 'fulfillment_orders', 'overview'] },
  { prefix: '/api/shopify', access: ['shopify'] },
  { prefix: '/api/sync/daily', methods: READ, access: ['meta_billing', 'shopify', 'overview'] },
  { prefix: '/api/sync/daily', methods: WRITE, access: ['meta_billing', 'shopify'] },
  { prefix: '/api/spy/config', methods: READ, access: ['setup_store', 'tools_spy_idea'] },
  { prefix: '/api/spy/config', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/spy/cron', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/spy/presumptions', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/spy', access: ['tools_spy_idea'] },
  { prefix: '/api/staff', methods: READ, access: ['setup_hr', 'projects'] },
  { prefix: '/api/staff', methods: WRITE, access: ['setup_hr'] },
  { prefix: '/api/stores/', suffix: '/settings', access: 'SUPERADMIN' },
  { prefix: '/api/stores/connect', access: 'SUPERADMIN' },
  { prefix: '/api/stores/', methods: ['PATCH'], access: 'SUPERADMIN' },
  { prefix: '/api/stores', exact: true, methods: READ, access: 'ANY' },
  { prefix: '/api/suppliers', methods: READ, access: FULFILLMENT_READERS },
  { prefix: '/api/suppliers', methods: WRITE, access: ['fulfillment_suppliers'] },
  { prefix: '/api/tools/resources/reveal', access: 'SUPERADMIN' },
  { prefix: '/api/tools/resources', methods: READ, access: ['tools_resources'] },
  { prefix: '/api/tools/resources', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/cs/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/cs/notify', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/cs/review', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/cs', access: ['cs'] },
  { prefix: '/api/tools/telegram', methods: READ, access: ['tools_resources'] },
  { prefix: '/api/tools/telegram', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/tools/spy-idea', access: ['tools_spy_idea'] },
  { prefix: '/api/tools/creative/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/tools/creative', access: ['tools_creative'] },
  { prefix: '/api/tools/scale/targets', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/tools/scale/settings', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/tools/scale/views', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/tools/scale', access: ['tools_scale'] },
  { prefix: '/api/trello/config', methods: READ, access: ['setup_store'] },
  { prefix: '/api/trello/config', methods: WRITE, access: 'SUPERADMIN' },
  { prefix: '/api/trello', access: ['fulfillment_orders', 'overview'] },
  { prefix: '/api/users', access: 'SUPERADMIN' },
]

// A seller reaches only these routes. Each carries no store data, or filters it to the stores the seller is given.
// /api/auth/status is left out on purpose: it names every store and its last error.
// These open that one path and nothing below it, so a later /api/stores/<id>/settings stays closed to a seller until it is listed.
// /api/suppliers is the shared supplier list the order pages filter by (read-only, see SELLER_READ_ONLY_PREFIXES); its sub-routes stay closed.
export const SELLER_API_PATHS: string[] = [
  '/api/auth/me',
  '/api/auth/logout',
  '/api/stores',
  '/api/suppliers',
  '/api/shopify/orders/sync',
  '/api/fulfillment/normalize',
]

export const SELLER_API_PREFIXES: string[] = [
  '/api/spy',
  '/api/tools/spy-idea',
  '/api/tools/creative',
  '/api/tools/scale',
  '/api/design-agent/jobs',
  '/api/fulfillment/crawler',
  '/api/fulfillment/clone/jobs',
  '/api/overview',
  '/api/projects',
  '/api/shopify/db-payouts',
  '/api/shopify/payouts',
  '/api/meta/db-billing',
  '/api/meta/accounts',
  '/api/meta/reserve',
  '/api/meta/exchange-rates',
  '/api/finance/other-bills',
  '/api/marketing/niche-performance',
  '/api/marketing/niches',
  '/api/sync/daily',
  '/api/staff',
  '/api/auto-sync',
  '/api/fulfillment/orders',
  '/api/fulfillment/pl-summary',
  '/api/fulfillment/status-counts',
  '/api/fulfillment/task-fix',
  '/api/design-studio/tasks',
  '/api/design-studio/lines',
  '/api/design-studio/orders',
  '/api/design-studio/file',
  '/api/design-studio/artwork',
]

function underPrefix(pathname: string, prefix: string) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export function sellerMayReach(pathname: string) {
  return SELLER_API_PATHS.some(path => pathname === path)
    || SELLER_API_PREFIXES.some(prefix => underPrefix(pathname, prefix))
}

// Billing, the project figures and the supplier list are read-only for a seller: no sync, no import, no bill written or deleted, no month close, no supplier changed.
// Under these prefixes a seller may use GET and HEAD only, whatever the rule table says (a feature it holds, or a route added below later).
export const SELLER_READ_ONLY_PREFIXES: string[] = [
  '/api/meta/sync',
  '/api/meta/import',
  '/api/meta/db-billing',
  '/api/meta/reserve',
  '/api/meta/accounts',
  '/api/meta/exchange-rates',
  '/api/finance/other-bills',
  '/api/sync/daily',
  '/api/shopify/sync',
  '/api/shopify/payouts',
  '/api/shopify/db-payouts',
  '/api/projects',
  '/api/suppliers',
]

function sellerMayWrite(pathname: string, method: string) {
  const verb = method.toUpperCase()
  return verb === 'GET' || verb === 'HEAD' || !SELLER_READ_ONLY_PREFIXES.some(prefix => underPrefix(pathname, prefix))
}

function matchRule(rule: ApiRule, pathname: string, method: string) {
  const pathOk = rule.exact ? pathname === rule.prefix : pathname === rule.prefix || pathname.startsWith(rule.prefix)
  if (!pathOk) return false
  if (rule.suffix && !pathname.endsWith(rule.suffix)) return false
  return !rule.methods || rule.methods.includes(method.toUpperCase() as ApiMethod)
}

export function apiAccessFor(pathname: string, method: string): ApiAccess | null {
  return API_ACCESS_RULES.find(rule => matchRule(rule, pathname, method))?.access ?? null
}

export type ApiDecision = 'ok' | 'unauthenticated' | 'forbidden'

export function canCallApi(
  role: UserRole | null,
  permissions: FeaturePermission[],
  pathname: string,
  method: string,
): ApiDecision {
  if (role === 'OUTSOURCE') {
    const sessionPath = ['/api/auth/me', '/api/auth/logout'].includes(pathname)
    const outsourcePath = pathname.startsWith('/api/design-studio/outsource') && (pathname === '/api/design-studio/outsource' || pathname.startsWith('/api/design-studio/outsource/')) && !pathname.startsWith('/api/design-studio/outsource/manage')
    return sessionPath || (outsourcePath && permissions.includes('design_outsource')) ? 'ok' : 'forbidden'
  }
  const access = apiAccessFor(pathname, method)
  if (access === 'PUBLIC') return 'ok'
  if (!role) return 'unauthenticated'
  if (!isUserRole(role)) return 'forbidden'
  if (role === 'SUPERADMIN') return 'ok'
  if (role === 'SELLER' && (!sellerMayReach(pathname) || !sellerMayWrite(pathname, method))) return 'forbidden'
  if (access === null || access === 'SUPERADMIN') return 'forbidden'
  if (access === 'ANY') return 'ok'
  if (access === 'ADMIN') return role === 'ADMIN' ? 'ok' : 'forbidden'
  const granted = permissions ?? DEFAULT_ROLE_PERMISSIONS[role] ?? []
  if (!Array.isArray(access)) return role === 'ADMIN' || access.adminOr.some(feature => granted.includes(feature)) ? 'ok' : 'forbidden'
  return access.some(feature => granted.includes(feature)) ? 'ok' : 'forbidden'
}
