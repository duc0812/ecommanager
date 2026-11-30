# Toaddit ROS fulfillment

Source: [ToAddit ROS API Authorization](https://docs.google.com/document/d/16eKTX0RY-OG7LqGnVBSoopKuQFWewpQa1EiDupEbzEg/edit?tab=t.0), reviewed 2026-11-25. ROS is a separate API from the earlier Xiaoyaoji/OpenAPI integration.

## Setup

1. Use a ROS account and obtain its ROS API key. The observed Delta Team menu has only Log out; no key-generation UI was visible. This connector does not create credentials, contact the supplier or reuse browser session tokens. A logged-in ROS browser session alone is not an OpenAPI credential.
2. A Super Admin saves **API key Toaddit ROS** under Setup › Fulfill. The account is shared across stores. Blank input preserves the stored key; explicit removal clears it. Pasting a Bearer-prefixed key is accepted. GET returns flags only. Old AppKey/AppSecret settings remain stored but are never sent to ROS.
3. Test connection: reads the account's catalog, creates no order. Sync published products, code/color and size prices. Existing print-template links, shipping rates and production metadata are preserved. Missing-price variants are not imported with an invented cost.
4. In **Ghép sản phẩm và size**, match the tool SKU to the exact ROS product code and size. The mapping stores an opaque `ros:[productCode,size]` value in existing `SupplierProduct.apiSku`, without a schema migration. The UI shows readable product/size labels. Old numeric saved-design IDs deliberately do not match. The default internal catalog SKU is `productCode-size`; ambiguous collisions fail before import.
5. Map the Shopify variant to that supplier product. Resolve its exact official print template. In Duyệt sản xuất, select a different product/size for this send if necessary; this does not change shared mappings.
6. The line must have approved artwork, exactly one complete print sheet, a matching template and a stored order-specific PNG/JPEG mockup. Listing photos alone are not accepted as mockups. Multiple print files are blocked because ROS documents a singular designLink; do not drop panels or silently concatenate URLs. All four prepared Toaddit blanks currently use one complete-sheet Print slot.
7. Review product, size, address, print, mockup and personalization, then confirm the actual send (one Gửi button, same as other suppliers; the separate "Tôi đã đối chiếu…" checkbox was removed on 11/28/2026 at the owner's request). The send is refused if the preview changed since it was built (payloadHash). Ship methods1/2/3 are supported; confirm the exact service with the account when needed. No price override or payment call is sent. The estimate excludes shipping/tax; the ROS site handles review/billing/payment with the supplier.

## Wire contract

Fixed origin `https://ros-openapi.toaddit.com`; JSON POST with `Authorization: Bearer <key>`. Only the ROS host is allowed and redirects are refused. Requests are paced conservatively per account, have a45s timeout and16MiB response limit. Failures never automatically replay mutations.

- Catalog: `/api/v1/prototype/prototypeList`; published status1, `productCodeList[].productCode`, `sizeList[].sizeName/price`. Pagination max200 items/page and bounded iteration; incomplete/bad pages fail.
- Create: `/api/v1/order/createOrder`; `orderCode`, `deliveryShippingType`, `items:[{sku,productCode,size,quantity,designLink,urlMockup}]`, `logistics:{consignee,address1,address2?,city,province,countryCode,postcode,phone}`.
- Lookup: `/api/v1/order/orderList` by exact orderCode; compares id and itemList SKU/code/size/quantity. Its published example does not echo address or artwork URLs; the original submitted payload and approved file IDs remain in the snapshot.
- Cancel: `/api/v1/order/cancel`, `{id}`. The scalar returned ID and a subsequent orderList status80 must both match before undoing local export marks.

Success requires HTTP2xx AND code0 AND success1. Create/cancel return a scalar ID, not the old payment/order object. ROS does not document an AppSecret exchange, sandbox base, payment endpoint or create-error catalogue. Business errors, malformed success IDs, timeouts, 408/5xx and mismatched readback retain the send lock; explicit authentication rejection is the only remotely verified definite create refusal currently eligible for retry.

Orders use the exact ROS product code and size stored on their supplier SKU. The preview and send read the catalog when a line needs a new mapping or a different per-order selection. The operator can also open the catalog to change a mapped product. A mapped line uses its stored base cost for the estimate. Create/cancel requests are never automatically retried.

The order lookup accepts ROS's empty result (`data: null` with total 0 on page 1) after a successful response. Missing or inconsistent results still block creation. After create, export still requires a matching order returned by ROS.

## Updating print files after a send

ROS documents `POST /api/v1/order/updateOrderItem` with `{ id: <ROS order id>, itemList: [{ id: <ROS item id>, sku?, productCode?, size?, quantity?, designLink?, urlMockup? }] }`. The doc marks everything except the IDs optional, but on 11/30/2026 live ROS answered `System error` for items sent with only the ID and the two links, and accepted the same call once `sku`, `productCode`, `size` and `quantity` were sent too (the values ROS already holds for the item). The connector always sends all four. In the send dialog, an active CREATED push shows **Cập nhật file in sang Toaddit** (route `POST /api/fulfillment/toaddit/orders/<orderId>/update-files`, same permission as the send):

1. `dryRun: true` reads orderList, checks the order/item readback against the snapshot, and lists each sent line whose current approved print (one full sheet) or order mockup link differs from what ROS holds. Lines not approved again are skipped and keep their old ROS files. A line can only be re-pointed while its ROS order is 14 (Need processing) or 18 (Awaiting review); later statuses go through the supplier by hand.
2. `confirm: true` + `changeHash` re-checks everything and sends only the changed items. ROS item IDs come from orderList, matched by sku/productCode/size/quantity; two sent items with the same key are refused (edit on ROS directly).
3. On success the push snapshot's items take the new links and gain a `fileUpdates` log (before/after per item), and a HANDOFF event is written. A business-code refusal is reported as refused; a transport failure is reported as unclear and stored on the push. Re-pointing links is idempotent, so pressing it again is safe. orderList does not echo artwork URLs, so the update cannot be read back.

An order sent in several parts (LIT6449: the original send plus `-R2` and `-R3`) has one live ROS order per send. The route plans every CREATED push of the order, not just the newest one; any SENDING push stops it (unclear result). Each change names its ROS order code, and the preview lists every ROS order with its status (`orders`). A send whose ROS order is locked (not 14/18) while another send is editable is listed under skipped ("giữ file cũ"); when every send with changes is locked, the route answers REMOTE_LOCKED as before. The confirm re-points the sends oldest first, one `updateOrderItem` per ROS order. A failure stops the rest: sends already done are recorded and named in the error, so pressing again resends only what is left. Before this (11/30/2026) the route read the newest push only, and LIT6449_2 was re-pointed by a one-off script on the VPS (`tmp/toaddit-upd-1130/`).

## Duplicate protection and reconciliation

Order codes include a stable store/order fingerprint to avoid cross-store number collisions. A DB reservation wins before the create. Concurrent confirms cannot create twice. Approved lines can be sent beside lines already sent; a cancelled send uses a fresh -R suffix. The snapshot records protocol ros-v1, account hash, item payload and carried Shopify line IDs, never the API key.

A successful create ID is stored before readback. Exports are marked only after ROS lookup matches that ID, orderCode, SKU/code/size/quantity. Uncertain results stay SENDING and cannot resend. Refresh reads exact orderCode and item totals; an absent order does not mean the create failed. Legacy OpenAPI snapshots and changed ROS keys stop before calling ROS. No runtime SQLite/env file is modified by shell scripts.

## Status and tracking

ROS status14 = needs processing;18 = awaiting review;42 = production;70 = shipped;80 = cancelled. Unknown statuses remain visible, not guessed as paid/fulfilled. ROS orderList supplies expressWaybillCode and logisticTrackingUrl, without a documented carrier. A single syntactically valid waybill on a shipped order, after exact item-content reconciliation, updates only the lines carried by that send; carrier remains unknown. Multi-code/ambiguous tracking requires manual parcel entry. No separate old trackInfo endpoint or virtual-waybill fields are inferred.

A successful upload to the artwork queue/Drive is separate from supplier handoff. This connector sends only after the production confirmation. It never starts design work, approves artwork, changes the local review queue or bills the account itself.

## Verification and limits

Tests mock only transport and use test.db rebuilt from migrations. Coverage includes required fields, approved links/mockup, exact-size mapping, secret settings/RBAC, old-key isolation, stale previews, concurrency, unknown create results, scalar IDs/readback mismatch, cancellation, shipping3, catalog preservation and tracking scope. Neighbouring API-supplier handoff tests are run too.

An unauthenticated catalog request to the ROS origin returned HTTP200/code1001000/success0 requiring Bearer API_KEY. The logged-in ROS website confirmed FZH56/ONESIZE (its page ID2952 differs from public Toaddit blank ID2500). Authenticated API behavior remains unverified until the owner supplies a ROS key. No real ROS order, payment or cancellation is performed during development checks.
