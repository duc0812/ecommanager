import { resolveOrderPhone } from '@/lib/order-phone'

export type ShopifyOrdersPage = {
  orders: ShopifyOrder[]
  hasNextPage: boolean
  endCursor: string | null
}

export type ShopifyTransaction = {
  id: string
  kind: string
  status: string
  amount: number
  fees: number
  processedAt: string
}

export type ShopifyOrderLine = {
  id: string
  sku: string | null
  title: string
  variantTitle: string | null
  quantity: number
  unitPrice: number
  productTags: string[]
  productType: string | null
  customAttributes: Array<{ key: string; value: string }>
  variantId: string | null          // NEW
  selectedOptions: Record<string, string>  // NEW: {"Style":"Tshirt","Size":"S"}
  productUrl?: string | null        // storefront page; null when the product is not published
  imageUrl?: string | null          // variant image, falling back to the product's featured image
  imageIsVariant?: boolean          // imageUrl is the variant's own image (a variant mockup), not the product's
  productId?: string | null         // product GID
}

export type ShopifyOrder = {
  id: string
  name: string
  createdAt: string
  processedAt: string | null
  cancelledAt: string | null
  financialStatus: string
  fulfillmentStatus: string | null
  currency: string
  grossAmount: number
  subtotal: number
  shipping: number
  tax: number
  taxMarketplaceCollected: number
  customerEmail: string | null
  customerName: string | null
  shippingCountry: string | null
  shippingState: string | null
  shippingStateCode: string | null
  shippingName: string | null
  shippingAddress1: string | null
  shippingAddress2: string | null
  shippingCity: string | null
  shippingZip: string | null
  shippingPhone: string | null
  lines: ShopifyOrderLine[]
  transactions: ShopifyTransaction[]
  refundedAmount: number
  salesChannel?: string | null  // Shopify app that took the order: 'Online Store', 'Shop' (Shop app), 'Facebook & Instagram'…
}

export type ShopifyShopInfo = {
  ianaTimezone: string | null
  timezoneAbbreviation: string | null
}

const QUERY = `
query SyncOrders($cursor: String, $query: String) {
  orders(first: 50, after: $cursor, query: $query, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt processedAt cancelledAt
      sourceName app { name }
      displayFinancialStatus displayFulfillmentStatus
      currencyCode
      currentTotalPriceSet { shopMoney { amount } }
      currentSubtotalPriceSet { shopMoney { amount } }
      currentTotalTaxSet { shopMoney { amount } }
      currentShippingPriceSet { shopMoney { amount } }
      phone
      customer { email displayName phone defaultAddress { name countryCodeV2 } }
      billingAddress { name countryCodeV2 phone }
      shippingAddress {
        name
        address1
        address2
        city
        zip
        phone
        country
        countryCodeV2
        province
        provinceCode
      }
      taxLines { source priceSet { shopMoney { amount } } }
      lineItems(first: 50) {
        nodes {
          id sku title variantTitle quantity
          originalUnitPriceSet { shopMoney { amount } }
          customAttributes { key value }
          image { url }
          product { id tags productType onlineStoreUrl featuredImage { url } }
          variant {
            id
            image { url }
            selectedOptions { name value }
          }
        }
      }
      transactions(first: 20) {
        id kind status processedAt
        amountSet { shopMoney { amount } }
        fees { amount { amount } }
      }
      refunds(first: 10) {
        totalRefundedSet { shopMoney { amount } }
      }
    }
  }
}`

const SHOP_QUERY = `
query ShopInfo {
  shop {
    ianaTimezone
    timezoneAbbreviation
  }
}`

function num(v: { shopMoney: { amount: string } } | null | undefined): number {
  if (!v) return 0
  return parseFloat(v.shopMoney.amount) || 0
}

export async function fetchOrdersPage(
  shop: string,
  accessToken: string,
  cursor: string | null,
  sinceIso: string,
  apiVersion = '2024-10',
  sinceField: 'created_at' | 'updated_at' = 'created_at',
): Promise<ShopifyOrdersPage> {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
    },
    body: JSON.stringify({
      query: QUERY,
      variables: { cursor, query: `${sinceField}:>=${sinceIso}` },
    }),
  })
  if (!res.ok) throw new Error(`Shopify GraphQL ${res.status}: ${await res.text()}`)
  const json = await res.json()
  if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`)

  const conn = json.data.orders
  const orders: ShopifyOrder[] = conn.nodes.map((n: any) => {
    const transactions: ShopifyTransaction[] = (n.transactions || []).map((tx: any) => ({
      id: tx.id,
      kind: tx.kind,
      status: tx.status,
      amount: num(tx.amountSet),
      fees: (tx.fees || []).reduce((sum: number, f: any) => sum + parseFloat(f.amount?.amount || '0'), 0),
      processedAt: tx.processedAt,
    }))
    const refundedAmount = (n.refunds || []).reduce(
      (sum: number, r: any) => sum + num(r.totalRefundedSet), 0
    )
    const taxMarketplaceCollected = (n.taxLines || [])
      .filter((t: any) => t.source === 'marketplace')
      .reduce((sum: number, t: any) => sum + num(t.priceSet), 0)
    return {
      id: n.id,
      name: n.name,
      createdAt: n.createdAt,
      processedAt: n.processedAt,
      cancelledAt: n.cancelledAt ?? null,
      financialStatus: n.displayFinancialStatus,
      fulfillmentStatus: n.displayFulfillmentStatus,
      currency: n.currencyCode,
      grossAmount: num(n.currentTotalPriceSet) + refundedAmount,
      subtotal: num(n.currentSubtotalPriceSet),
      shipping: num(n.currentShippingPriceSet),
      tax: num(n.currentTotalTaxSet),
      taxMarketplaceCollected,
      customerEmail: n.customer?.email ?? null,
      customerName: n.customer?.displayName ?? null,
      salesChannel: n.app?.name ?? n.sourceName ?? null,
      shippingCountry: n.shippingAddress?.countryCodeV2 ?? n.shippingAddress?.country ?? null,
      shippingState: n.shippingAddress?.province ?? null,
      shippingStateCode: n.shippingAddress?.provinceCode ?? null,
      shippingName: n.shippingAddress?.name ?? null,
      shippingAddress1: n.shippingAddress?.address1 ?? null,
      shippingAddress2: n.shippingAddress?.address2 ?? null,
      shippingCity: n.shippingAddress?.city ?? null,
      shippingZip: n.shippingAddress?.zip ?? null,
      shippingPhone: resolveOrderPhone(n)?.phone ?? null,
      lines: (n.lineItems?.nodes || []).map((l: any) => ({
        id: l.id,
        sku: l.sku || null,
        title: l.title,
        variantTitle: l.variantTitle,
        quantity: l.quantity,
        unitPrice: num(l.originalUnitPriceSet),
        productTags: l.product?.tags ?? [],
        productType: l.product?.productType ?? null,
        customAttributes: l.customAttributes ?? [],
        variantId: l.variant?.id ?? null,
        productUrl: l.product?.onlineStoreUrl ?? null,
        ...lineImage(l),
        productId: l.product?.id ?? null,
        selectedOptions: Object.fromEntries(
          (l.variant?.selectedOptions ?? []).map((o: { name: string; value: string }) => [o.name, o.value])
        ),
      })),
      transactions,
      refundedAmount,
    }
  })
  return {
    orders,
    hasNextPage: conn.pageInfo.hasNextPage,
    endCursor: conn.pageInfo.endCursor,
  }
}

// ─── Fulfillment tracking (for Tracking Management) ─────────────────────────
// Lightweight query kept separate from the heavy order sync so it does not bloat
// every order-sync page. Only pulls what the tracking page needs.

export type ShopifyFulfillment = {
  id: string
  status: string | null             // SUCCESS / CANCELLED / ERROR / FAILURE
  displayStatus: string | null      // Shopify's own status (SUCCESS/IN_TRANSIT/DELIVERED/…)
  deliveredAt: string | null
  trackingNumber: string | null
  carrier: string | null            // tracking company, e.g. "YunExpress"
  trackingUrl: string | null
  lineItemIds: string[]             // Shopify LineItem GIDs covered by this fulfillment (== OrderLine.shopifyLineId)
}

export type ShopifyOrderFulfillments = {
  id: string       // order GID
  name: string     // "#1023"
  fulfillmentStatus: string | null   // order-level displayFulfillmentStatus (FULFILLED/UNFULFILLED/PARTIALLY_FULFILLED/…)
  fulfillments: ShopifyFulfillment[]
}

export type ShopifyFulfillmentsPage = {
  orders: ShopifyOrderFulfillments[]
  hasNextPage: boolean
  endCursor: string | null
}

const FULFILLMENTS_QUERY = `
query SyncFulfillments($cursor: String, $query: String) {
  orders(first: 50, after: $cursor, query: $query, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name
      displayFulfillmentStatus
      fulfillments(first: 20) {
        id
        status
        displayStatus
        deliveredAt
        trackingInfo(first: 10) { number company url }
        fulfillmentLineItems(first: 100) {
          nodes { lineItem { id } }
        }
      }
    }
  }
}`

// Write a SKU onto a product variant (SKU lives on the variant's inventory item).
// Requires the write_products scope. Returns void on success, throws on error.
export async function updateVariantSku(
  shop: string,
  accessToken: string,
  variantId: string,
  sku: string,
  apiVersion = '2024-10',
): Promise<void> {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const gql = async (query: string, variables: any) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
      body: JSON.stringify({ query, variables }),
    })
    if (!res.ok) throw new Error(`Shopify ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const json = await res.json()
    if (json.errors) throw new Error(json.errors.map((e: any) => e.message).join('; '))
    return json.data
  }
  const pv = await gql(`query($id: ID!) { productVariant(id: $id) { product { id } } }`, { id: variantId })
  const productId = pv?.productVariant?.product?.id
  if (!productId) throw new Error('Không tìm thấy variant/product trên Shopify')
  const data = await gql(
    `mutation($pid: ID!, $vid: ID!, $sku: String!) {
      productVariantsBulkUpdate(productId: $pid, variants: [{ id: $vid, inventoryItem: { sku: $sku } }]) {
        userErrors { field message }
      }
    }`,
    { pid: productId, vid: variantId, sku },
  )
  const errs = data?.productVariantsBulkUpdate?.userErrors ?? []
  if (errs.length > 0) throw new Error(errs.map((e: any) => e.message).join('; '))
}

// Fetch the CURRENT sku of product variants (by GID). Order line items snapshot
// the sku at order-creation time, so a sku added later only shows on the variant —
// this reads it from the variant so a missing-sku order can be backfilled.
export async function fetchVariantSkus(
  shop: string,
  accessToken: string,
  variantIds: string[],
  apiVersion = '2024-10',
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  const ids = Array.from(new Set(variantIds.filter(Boolean)))
  if (ids.length === 0) return out
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  for (let i = 0; i < ids.length; i += 250) {
    const batch = ids.slice(i, i + 250)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
      body: JSON.stringify({
        query: `query VariantSkus($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id sku } } }`,
        variables: { ids: batch },
      }),
    })
    if (!res.ok) throw new Error(`Shopify GraphQL ${res.status}: ${await res.text()}`)
    const json = await res.json()
    if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`)
    for (const n of json.data?.nodes || []) {
      if (n && n.id) out.set(n.id, n.sku && n.sku.trim() ? n.sku.trim() : null)
    }
  }
  return out
}

export async function fetchOrderFulfillmentsPage(
  shop: string,
  accessToken: string,
  cursor: string | null,
  sinceIso: string,
  apiVersion = '2024-10',
): Promise<ShopifyFulfillmentsPage> {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
    },
    body: JSON.stringify({
      query: FULFILLMENTS_QUERY,
      variables: { cursor, query: `created_at:>=${sinceIso}` },
    }),
  })
  if (!res.ok) throw new Error(`Shopify GraphQL ${res.status}: ${await res.text()}`)
  const json = await res.json()
  if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`)

  const conn = json.data.orders
  const orders: ShopifyOrderFulfillments[] = conn.nodes.map((n: any) => ({
    id: n.id,
    name: n.name,
    fulfillmentStatus: n.displayFulfillmentStatus ?? null,
    fulfillments: (n.fulfillments || []).map((f: any) => {
      const track = (f.trackingInfo || [])[0] ?? null
      return {
        id: f.id,
        status: f.status ?? null,
        displayStatus: f.displayStatus ?? null,
        deliveredAt: f.deliveredAt ?? null,
        trackingNumber: track?.number ?? null,
        carrier: track?.company ?? null,
        trackingUrl: track?.url ?? null,
        lineItemIds: (f.fulfillmentLineItems?.nodes || [])
          .map((li: any) => li.lineItem?.id)
          .filter(Boolean) as string[],
      }
    }),
  }))
  return {
    orders,
    hasNextPage: conn.pageInfo.hasNextPage,
    endCursor: conn.pageInfo.endCursor,
  }
}

// ─── Fulfillment tracking WRITE-back (push last-mile number to Shopify) ──────

export type OrderFulfillmentRef = {
  orderId: string
  orderName: string
  fulfillments: Array<{ id: string; status: string; trackingNumbers: string[] }>
}

export async function fetchOrderFulfillmentsByName(
  shop: string,
  accessToken: string,
  orderName: string,     // e.g. "#LIT2929"
  apiVersion = '2024-10',
): Promise<OrderFulfillmentRef[]> {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const query = `
    query($q: String!) {
      orders(first: 5, query: $q) {
        nodes {
          id name
          fulfillments(first: 20) { id status trackingInfo { number } }
        }
      }
    }`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
    body: JSON.stringify({ query, variables: { q: `name:${orderName}` } }),
  })
  if (!res.ok) throw new Error(`Shopify GraphQL ${res.status}: ${await res.text()}`)
  const json = await res.json()
  if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`)
  return (json.data?.orders?.nodes ?? []).map((o: any) => ({
    orderId: o.id,
    orderName: o.name,
    fulfillments: (o.fulfillments ?? []).map((f: any) => ({
      id: f.id,
      status: f.status,
      trackingNumbers: (f.trackingInfo ?? []).map((t: any) => t.number).filter(Boolean),
    })),
  }))
}

export type TrackingUpdateResult = { ok: boolean; error?: string; trackingInfo?: Array<{ company: string | null; number: string | null; url: string | null }> }

export async function updateFulfillmentTracking(
  shop: string,
  accessToken: string,
  fulfillmentId: string,
  input: { company?: string; number: string; url?: string },
  notifyCustomer = false,
  apiVersion = '2024-10',
): Promise<TrackingUpdateResult> {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const mutation = `
    mutation($fulfillmentId: ID!, $trackingInfoInput: FulfillmentTrackingInput!, $notifyCustomer: Boolean) {
      fulfillmentTrackingInfoUpdate(fulfillmentId: $fulfillmentId, trackingInfoInput: $trackingInfoInput, notifyCustomer: $notifyCustomer) {
        fulfillment { id trackingInfo { company number url } }
        userErrors { field message }
      }
    }`
  const trackingInfoInput: Record<string, string> = { number: input.number }
  if (input.company) trackingInfoInput.company = input.company
  if (input.url) trackingInfoInput.url = input.url

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
    body: JSON.stringify({ query: mutation, variables: { fulfillmentId, trackingInfoInput, notifyCustomer } }),
  })
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` }
  const json = await res.json()
  if (json.errors) return { ok: false, error: `GraphQL: ${JSON.stringify(json.errors).slice(0, 300)}` }
  const payload = json.data?.fulfillmentTrackingInfoUpdate
  const userErrors = payload?.userErrors ?? []
  if (userErrors.length > 0) return { ok: false, error: userErrors.map((e: any) => e.message).join('; ') }
  return { ok: true, trackingInfo: payload?.fulfillment?.trackingInfo ?? [] }
}

// Line-item properties are not persisted on OrderLine, so anything that needs the raw
// customer input for orders already in the DB (e.g. backfilling Trello card descriptions)
// has to read them back from Shopify. Keyed by order name ("#LIT3548").
export type ShopifyOrderLineProps = {
  sku: string | null
  title: string
  variantTitle: string | null
  quantity: number
  productType: string | null
  customAttributes: Array<{ key: string; value: string }>
  productUrl: string | null
  variantId: string | null
  imageUrl: string | null
  imageIsVariant?: boolean
  productId?: string | null
}

/** The line's picture: the variant's own image (a variant mockup) when it has one, else the product's featured image. */
export function lineImage(l: any): { imageUrl: string | null; imageIsVariant: boolean } {
  const variant = l.variant?.image?.url ?? null
  return { imageUrl: variant ?? l.image?.url ?? l.product?.featuredImage?.url ?? null, imageIsVariant: !!variant }
}

const LINE_PROPS_QUERY = `
query OrderLineProps($query: String) {
  orders(first: 50, query: $query) {
    nodes {
      name
      lineItems(first: 50) {
        nodes {
          sku title variantTitle quantity
          customAttributes { key value }
          image { url }
          product { id productType onlineStoreUrl featuredImage { url } }
          variant { id image { url } }
        }
      }
    }
  }
}`

export async function fetchOrderLinePropsByNames(
  shop: string,
  accessToken: string,
  orderNames: string[],
  apiVersion = '2024-10',
): Promise<Map<string, ShopifyOrderLineProps[]>> {
  const out = new Map<string, ShopifyOrderLineProps[]>()
  const names = Array.from(new Set(orderNames.filter(Boolean)))
  if (names.length === 0) return out
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`

  // `orders(first: 50)` caps a page, so batch the name filter to stay under it.
  for (let i = 0; i < names.length; i += 25) {
    const batch = names.slice(i, i + 25)
    const query = batch.map(n => `name:${n.replace(/^#/, '')}`).join(' OR ')
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
      body: JSON.stringify({ query: LINE_PROPS_QUERY, variables: { query } }),
    })
    if (!res.ok) throw new Error(`Shopify GraphQL ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const json = await res.json()
    if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors).slice(0, 300)}`)
    for (const n of json.data?.orders?.nodes ?? []) {
      out.set(n.name, (n.lineItems?.nodes ?? []).map((l: any) => ({
        sku: l.sku || null,
        title: l.title,
        variantTitle: l.variantTitle ?? null,
        quantity: l.quantity,
        productType: l.product?.productType ?? null,
        customAttributes: l.customAttributes ?? [],
        productUrl: l.product?.onlineStoreUrl ?? null,
        variantId: l.variant?.id ?? null,
        ...lineImage(l),
        productId: l.product?.id ?? null,
      })))
    }
  }
  return out
}

export async function fetchShopInfo(
  shop: string,
  accessToken: string,
  apiVersion = '2024-10',
): Promise<ShopifyShopInfo> {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
    },
    body: JSON.stringify({ query: SHOP_QUERY }),
  })
  if (!res.ok) throw new Error(`Shopify GraphQL ${res.status}: ${await res.text()}`)
  const json = await res.json()
  if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`)
  return {
    ianaTimezone: json.data?.shop?.ianaTimezone ?? null,
    timezoneAbbreviation: json.data?.shop?.timezoneAbbreviation ?? null,
  }
}

export type ShopifyOrderFO = {
  orderId: string
  name: string
  createdAt: string
  displayFulfillmentStatus: string | null
  fulfillmentOrders: Array<{ id: string; status: string; lineItems: Array<{ id: string; remainingQuantity: number; shopifyLineId: string; sku: string | null }> }>
}

export function mapFulfillmentOrdersResponse(nodes: any[]): Map<string, ShopifyOrderFO> {
  const out = new Map<string, ShopifyOrderFO>()
  for (const o of nodes ?? []) {
    const key = String(o.name ?? '').replace(/^#/, '')
    out.set(key, {
      orderId: o.id,
      name: o.name,
      createdAt: o.createdAt,
      displayFulfillmentStatus: o.displayFulfillmentStatus ?? null,
      fulfillmentOrders: (o.fulfillmentOrders?.nodes ?? []).map((fo: any) => ({
        id: fo.id,
        status: fo.status,
        lineItems: (fo.lineItems?.nodes ?? []).map((li: any) => ({
          id: li.id,
          remainingQuantity: li.remainingQuantity ?? 0,
          shopifyLineId: li.lineItem?.id ?? '',
          sku: li.lineItem?.sku ?? null,
        })),
      })),
    })
  }
  return out
}

export async function fetchOrderFulfillmentOrdersByNames(
  shop: string, accessToken: string, names: string[], apiVersion = '2024-10',
  onBatch?: (done: number, total: number) => void,
): Promise<Map<string, ShopifyOrderFO>> {
  const out = new Map<string, ShopifyOrderFO>()
  const uniq = Array.from(new Set(names.map(n => n.replace(/^#/, '')).filter(Boolean)))
  if (uniq.length === 0) return out
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const query = `
    query($q: String) {
      orders(first: 50, query: $q) {
        nodes {
          id name createdAt displayFulfillmentStatus
          fulfillmentOrders(first: 10) {
            nodes {
              id status
              lineItems(first: 50) { nodes { id remainingQuantity lineItem { id sku } } }
            }
          }
        }
      }
    }`
  for (let i = 0; i < uniq.length; i += 25) {
    const batch = uniq.slice(i, i + 25)
    const q = batch.map(n => `name:${n}`).join(' OR ')
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
      body: JSON.stringify({ query, variables: { q } }),
    })
    if (!res.ok) throw new Error(`Shopify GraphQL ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const json = await res.json()
    if (json.errors) throw new Error(`GraphQL errors: ${JSON.stringify(json.errors).slice(0, 300)}`)
    mapFulfillmentOrdersResponse(json.data?.orders?.nodes ?? []).forEach((v, k) => out.set(k, v))
    onBatch?.(Math.min(i + 25, uniq.length), uniq.length)
    await new Promise(r => setTimeout(r, 300))
  }
  return out
}

export async function createFulfillment(
  shop: string,
  accessToken: string,
  // trackingInfo is omitted for non-product add-on lines (Shipping protection / Tip /
  // Custom Text): nothing physical ships, so they get no tracking number.
  input: { fulfillmentOrderId: string; lineItems: Array<{ id: string; quantity: number }>; trackingInfo?: { company?: string; number: string; url?: string }; notifyCustomer: boolean },
  apiVersion = '2024-10',
): Promise<{ ok: boolean; fulfillmentId?: string; error?: string }> {
  const url = `https://${shop}/admin/api/${apiVersion}/graphql.json`
  const mutation = `
    mutation($fulfillment: FulfillmentV2Input!) {
      fulfillmentCreateV2(fulfillment: $fulfillment) {
        fulfillment { id status }
        userErrors { field message }
      }
    }`
  const fulfillment = {
    lineItemsByFulfillmentOrder: [{
      fulfillmentOrderId: input.fulfillmentOrderId,
      fulfillmentOrderLineItems: input.lineItems.map(li => ({ id: li.id, quantity: li.quantity })),
    }],
    ...(input.trackingInfo ? { trackingInfo: input.trackingInfo } : {}),
    notifyCustomer: input.notifyCustomer,
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
    body: JSON.stringify({ query: mutation, variables: { fulfillment } }),
  })
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` }
  const json = await res.json()
  if (json.errors) return { ok: false, error: `GraphQL: ${JSON.stringify(json.errors).slice(0, 300)}` }
  const payload = json.data?.fulfillmentCreateV2
  const userErrors = payload?.userErrors ?? []
  if (userErrors.length > 0) return { ok: false, error: userErrors.map((e: any) => e.message).join('; ') }
  return { ok: true, fulfillmentId: payload?.fulfillment?.id }
}
