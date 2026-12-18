# Ecom Manager — Processing Notes

## Current Phase: Phase 6 Complete → Phase 13 Brainstorming (Fulfillment & POD)

Last updated: 2026-05-19

---

## 🔥 Active Work — Phase 13 Fulfillment & POD (BRAINSTORMING)

**Spec location:** [docs/superpowers/specs/2026-05-19-fulfillment-pod-design.md](docs/superpowers/specs/2026-05-19-fulfillment-pod-design.md) (all 9 sections drafted)

**Plan 1 location:** [docs/superpowers/plans/2026-05-19-fulfillment-pod-phase1-foundation-sync.md](docs/superpowers/plans/2026-05-19-fulfillment-pod-phase1-foundation-sync.md) — DONE. Phase 13.1+13.2 shipped.

**Plan 2 location:** [docs/superpowers/plans/2026-05-19-fulfillment-pod-phase2-supplier-csv-export.md](docs/superpowers/plans/2026-05-19-fulfillment-pod-phase2-supplier-csv-export.md) — DONE. Phase 13.3+13.4+13.5 shipped (Supplier UI, Product mapping, CSV templates, Export).

**Plan 3 location:** [docs/superpowers/plans/2026-05-19-fulfillment-pod-phase3-pipeline-statuses-pl.md](docs/superpowers/plans/2026-05-19-fulfillment-pod-phase3-pipeline-statuses-pl.md) — DONE. Phase 13.6+13.7 shipped (11-state pipeline + auto-detect + Project P&L).

**Plan 4 location:** [docs/superpowers/plans/2026-05-19-fulfillment-pod-phase4-zone-shipping-import.md](docs/superpowers/plans/2026-05-19-fulfillment-pod-phase4-zone-shipping-import.md) — DONE. Zone-aware shipping (US/EU/GB/CA/ROW) + real supplier sheet import + variant modal.

**Plan 4+ (Codex-added on top of Plan 4):**
- Auto-mapping lib (`src/lib/auto-mapping.ts`) — heuristic SKU matching (design 2D/3D detection, token matching), snapshots into `OrderLine.resolvedSupplierSku`
- Product Crawler (`/fulfillment/crawler` UI + `/api/fulfillment/crawler` API) — crawl public Shopify products for design SKU prep
- Unified `/fulfillment/*` route group (Dashboard, Crawler, Orders, Export, Suppliers, Products, Cost Register) — replaces scattered `/orders`, `/setup/suppliers` etc. with one Fulfillment section. Old paths kept as re-exports.
- `xlsx` dependency added for spreadsheet import
- Extra Shopify scope `read_customers` added

**Multi-tenancy architecture (decided 2026-05-19 round 2):**
- 1 Shopify store = 1 Project (`ShopifyStore.projectId UNIQUE`)
- Suppliers + SupplierProduct + CsvTemplate + Staff = SHARED (global, no projectId)
- Order, OrderLine = project-scoped (`projectId` required)
- Soft delete via `Project.archivedAt` (no hard delete)
- Repository pattern: routes go through `src/lib/repos/<domain>.ts`, never `prisma` directly. Cross-domain JOIN only in `repos/reports.ts`.
- Single SQLite DB (not multi-DB file) — chosen because cross-domain reports (P&L per project = orders + ad spend + staff cost) need JOIN.

**Git:** Initialized 2026-05-19, baseline commit `b8ce2d9`.

**Where we are:** ✅ Plan 1 + 2 + 3 + 4 COMPLETE — full Fulfillment & POD module shipped with zone-aware shipping, auto-mapping heuristics, and product crawler. 57 tests pass.

**What works now (full E2E):**
- Multi-tenant Shopify order sync (1 store = 1 project) with paginated, fees-aware, idempotent GraphQL
- 11-state pipeline taxonomy with auto-detect: REFUNDED/CANCELLED from Shopify, PENDING_DESIGN if unmapped SKU OR `requiresDesign` flag, else PENDING. Manual statuses preserved across re-sync.
- Supplier CRUD + SKU mapping + cost history + custom-design flag (`requiresDesign`)
- CSV template builder with live preview + Export Center (date range, supplier, template, preview, download, mark exported)
- Tab-based `/orders` UI (Printful-style): All + 11 status tabs with counts, search, More Filters panel, status dropdown per row, bulk action bar
- Combined Project P&L: Fulfillment Profit − Meta Ad Spend − Staff Cost = Net Profit per project, visible on `/projects`
- [REMOVED 12/14/2026] Design Library (`/fulfillment/design-library`): SKU × Supplier design tracking with per-supplier design requirement gate, Trello card fallback/populate, CSV import

### Design Library (2026-08-28) — REMOVED 12/14/2026, history only
- New Prisma model `SkuSupplierDesign` (per SKU × Supplier): `designLink`, `ready`, `source` (MANUAL|TRELLO), `trelloCardId`; unique constraint `(sku, supplierId)`
- `SkuDesign` repurposed as master artwork per SKU
- Order sync gate per supplier: line needs design only if resolved `SupplierProduct.requiresDesign=true`; order is design-ready ("đẩy thẳng") when all design-required lines have ready `SkuSupplierDesign` for their supplier
- `OrderLine.designDriveLink` filled from library on sync
- Fallback: missing (SKU×Supplier) still creates Trello card (describing supplier + template + master artwork); on Trello DONE + Drive link, `POST /api/trello/sync` sets library entry `ready=true` for reuse
- New page `/fulfillment/design-library` with Sidebar nav "Design Library"
- API: `GET/POST /api/fulfillment/design-library`, `DELETE /[id]`, `POST /import` (CSV `sku,supplierCode,designLink`)

**Plans status:**
- [Plan 1](docs/superpowers/plans/2026-05-19-fulfillment-pod-phase1-foundation-sync.md) — DONE
- [Plan 2](docs/superpowers/plans/2026-05-19-fulfillment-pod-phase2-supplier-csv-export.md) — DONE
- [Plan 3](docs/superpowers/plans/2026-05-19-fulfillment-pod-phase3-pipeline-statuses-pl.md) — DONE

**Deferred to future plans:**
- Printful API auto-sync of cost + fulfillment status
- Printify API auto-sync
- Webhook-based realtime (currently polling + manual Sync Now)
- Email digest / daily report
- Pipeline Kanban view (chose tab-based list instead — simpler, scales better)
- Bulk product mapping import from Printful catalog

**Key decisions locked-in (full detail in spec Section 2):**
- Polling Shopify Orders API (not webhook) + Sync Now button
- Variant/SKU-level cost mapping, hybrid cost source (API for Printful/Printify, manual/CSV for others)
- Expected payout per order = `transaction.amount − fees` from Shopify GraphQL (the "$X will be added to your payout" number)
- Cost per order = `Σ(SKU baseCost × qty) + supplierShip(first+additional)`
- CSV template export per supplier (not auto-push), VN timezone default + US-time date range filter

---

---

## What Was Just Built (Phase 6 — Meta Ads)

### New Files Created
- `src/app/finance/meta/page.tsx` — Meta Billing dashboard (auto-load from DB, SETTLED filter, account tabs, stats)
- `src/app/setup/meta/page.tsx` — Add/manage Meta ad accounts, assign to projects, trigger sync
- `src/app/api/meta/accounts/route.ts` — CRUD + PATCH (project assignment) for MetaAdAccount
- `src/app/api/meta/sync/route.ts` — Fetches `/{accountId}/transactions` from Meta Graph API v19.0, upserts to MetaBilling
- `src/app/api/meta/db-billing/route.ts` — Reads SETTLED billing from DB with stats aggregation

### Schema Changes Applied
- Added `MetaAdAccount` model
- Added `MetaBilling` model
- Added `Project.metaAccounts MetaAdAccount[]` relation
- Migration: `20260512060839_add_meta_billing`

### Other Changes in This Session
- `ShopifyStore.currentBalance Float?` + `currentBalanceCurrency String?` added
- Migration: `20260512060123_add_balance_to_store`
- `sync/route.ts`: now fetches balance in parallel with payouts, saves to store record
- `db-payouts/route.ts`: returns stored balance in response
- Finance page: shows "Last synced: X" and auto-loads from DB on mount
- Sidebar restructured: Finance became a group (Shopify + Meta Billing sub-items)
- `src/lib/db.ts`: added `SCHEMA_VERSION` guard to force singleton reset after migrations

---

## Active Data in DB (as of last test)

| Table | Records | Notes |
|-------|---------|-------|
| ShopifyStore | 1 | caramiaus-store.myshopify.com |
| Payout | 66 | 2022-11-15 → 2026-05-13 |
| BankAccount | 1 | CITIBANK NA ****0611, US, Verified |
| PayoutTransaction | unknown | |
| Project | 1+ | "LZ" confirmed; "POD" created in testing |
| Staff | 1+ | Nghĩa (Seller, ~$200-500/month) |
| StaffAssignment | 1 | Nghĩa → LZ project |
| MetaAdAccount | 0 | Not yet connected |
| MetaBilling | 0 | Not yet synced |

---

## Critical Implementation Details

### Prisma v7 Quirks
- **No `url` in schema.prisma datasource block** — breaks build if added
- **Must use LibSQL adapter**: `new PrismaLibSql({ url: 'file:/absolute/path.db' })`
- **Correct import**: `from '@/generated/prisma/client'` (not `@/generated/prisma`)
- **Correct class name**: `PrismaLibSql` (not `PrismaLibSQL`)
- **After schema change workflow**:
  1. Edit `prisma/schema.prisma`
  2. `cd "project-dir" && npx prisma migrate dev --name <description>`
  3. `npx prisma generate` (must be run from project root)
  4. Bump `SCHEMA_VERSION` in `src/lib/db.ts` (v1 → v2 → v3 etc.)
  5. Restart preview server (stop + start)

### DB Path
- Database is at `{project-root}/dev.db`
- In code: `DATABASE_URL` is resolved to an absolute URL; fallback is `path.resolve(process.cwd(), 'dev.db')`
- In `.env`: `DATABASE_URL="file:./dev.db"`
- **Never use** `prisma/dev.db` — that path is wrong

### Shopify Payout Date Format
- Stored as `String` "YYYY-MM-DD" — NOT DateTime
- Enables simple string comparison for filtering: `date >= '2024-01-01'`
- Analytics API uses this for assignment-based filtering

### Non-product / Digital Order Lines
- Canonical classifier: `isNonProductLine()` / `productLinesOnly()` in `src/lib/order-lines.ts` — dùng helper này, KHÔNG copy logic inline
- Sku-less lines "Tip" / "Shipping protection" = non-product (như cũ)
- **"Custom Text"** (digital add-on, có SKU dạng `LIT2570_1`, variant "Add Text") = digital, KHÔNG cần supplier mapping, KHÔNG cần design file riêng, KHÔNG chặn Trello card / READY_TO_PRODUCTION
- Trello card vẫn hiển thị Custom Text trong mục "Add-ons (digital)" để designer thấy; "Drive attachment name: {order}_{n}" chỉ đánh số trên line vật lý
- Thêm sản phẩm digital mới → thêm title vào `DIGITAL_PRODUCT_TITLES` trong `order-lines.ts`

### Meta Insights Sync (DailyAdSpend)
- `src/lib/sync-meta-insights.ts` — PHẢI follow `paging.next` (Insights API mặc định trả 25 dòng/trang; sync 30 ngày sẽ mất các ngày gần nhất nếu không paginate)
- Graph API version: `v22.0` (v19.0 đã hết hạn ~02/2026 — gọi sẽ fail)
- Nightly cron 1:00am America/Denver chạy `syncMetaInsights(2)` để chốt số ngày hôm trước

### Meta Billing Filter
- Only `status = 'SETTLED'` records are returned by `db-billing` API
- All statuses are stored in DB; filtering happens at query time
- `billingDate` = `created_time.split('T')[0]` from Meta API

### Auto-label Logic (implemented in analytics)
- "Which staff is responsible for a payout?" is determined at query time:
  - Find staff assignments for the project where `assignment.startDate <= payout.date`
  - If `staffId` filter passed → use that assignment's date range
  - No permanent label stored on payout records (calculated dynamically)

---

## Upcoming Work (Phase 7)

The Overview page (`/`) currently shows a placeholder. Next step is to build it with:

```
Aggregate Stats (across all projects):
- Total Shopify Revenue (sum of paid payouts)
- Total Meta Spend (sum of SETTLED billings)
- Net Cashflow (Revenue - Spend)
- Active Projects count
- Staff count + total monthly cost

Recent Activity:
- Last 5-10 payouts
- Last 5-10 Meta billing transactions

Projects Summary:
- Card per project with: revenue, ad spend, net profit
- Link to project dashboard
```

**Suggested API for Overview**: `GET /api/overview` that returns all aggregate stats in one call.

---

## Niche Performance (Marketing) — 2026-09-06
- Page `/marketing/niche-performance`, permission `marketing_niche` (SUPERADMIN + ADMIN by default).
- Campaign spend comes from `MetaCampaignDailySpend` (Meta insights `level=campaign`), synced by `syncMetaCampaignInsights()` right after the account-level sync in `runAutoSync` and the 01:00 America/Denver cron. Manual: `POST /api/meta/sync-campaign-insights?days=30`.
- Niche = `Niche` table (name + JSON keywords). Campaign → niche by keyword on `campaignName` (override table `MetaCampaignNicheOverride` wins); order line → niche by keyword on `productTitle`, computed at query time (no column on OrderLine).
- Spend converted to USD with the dated rate schedule; no 3% FX fee added. Revenue = line price × qty minus pro-rata order refund; excludes non-product lines and REFUNDED/CANCELLED pipeline statuses.
- Aggregation logic is pure: `src/lib/marketing/niche-performance.ts` (tested).
- Revenue basis differs from the Projects dashboard: niche revenue = line price × qty − pro-rata refund (product lines only), while Projects uses `order.grossAmount`, so the two pages will not tie exactly.

---

## Meta Billing Reserve (dự phòng nạp thẻ) — 2026-09-30

Panel "Dự phòng thanh toán Meta" trên `/finance/meta` trả lời: **cần có bao nhiêu tiền trên thẻ trong N ngày tới**.

**Graph API v22.0 KHÔNG trả ngưỡng billing.** Edge `adspaymentcycles` và mọi field `billing_threshold` / `threshold_amount` / `next_bill_date` đều lỗi 400 (đã probe trên act_31911697621754869). Ưu tiên: **nhập tay (`thresholdSource = MANUAL`) trước, suy đoán sau**.

Suy đoán = **charge lớn nhất trong 21 ngày**, KHÔNG phải cụm lặp nhiều nhất. Lý do đo được trên prod 2026-09-30: (1) sau một charge ngưỡng, Meta thu tiếp các charge lẻ nhỏ hơn — Remi03 ngày 29/09 có 29.32 / 29.32 / 19.55 / 11.17 sau charge ngưỡng 94.45 ngày 28/09, nên "cụm lặp mới nhất" chọn 29.32 (sai); (2) ngưỡng leo thang nhanh — Remi10 đi 224 → 402.38 → 656.41 → 901.72 trong một tuần, charge mới nhất thường chỉ xuất hiện 1 lần nên quy tắc "tối thiểu 2 lần" bỏ qua nó. Một charge không thể lớn hơn ngưỡng, nên max là ước lượng lệch về phía an toàn (thiếu tiền thẻ = tắt ads). `occurrences` giờ chỉ là mức tin cậy: bao nhiêu charge nằm trong 1% của max.

Field lấy được từ API: `balance`, `account_status`, `funding_source_details`, và `campaigns/adsets` với `budget_remaining,daily_budget,lifetime_budget,stop_time`.

**`budget_remaining` CÓ trừ số đã chi trong ngày** (đã kiểm chứng 2026-09-30: campaign daily=1500 remaining=1373 khi insights `date_preset=today` báo spend=1.27 → 1500−127=1373, khớp trên cả 28 campaign của Remi10+Remi08). Vì vậy `đã chi hôm nay = daily_budget − budget_remaining`, không cần gọi insights. Một account đang UNSETTLED thì không chi gì nên `remaining == daily` — đừng kết luận từ account đó rằng field không giảm.

Công thức panel: `dự kiến cuối ngày = balance + (ngân sách − đã chi hôm nay)`; vượt `ngưỡng` → Meta charge, thẻ phải có sẵn số tiền bằng ngưỡng.

**Số tiền cần trên thẻ** = ngưỡng, NHƯNG = toàn bộ balance khi account đã vượt ngưỡng hoặc `account_status ∈ {2,3,9}` (UNSETTLED / DISABLED / GRACE) — Meta sẽ thu cả cục nợ, không phải một ngưỡng. Gom theo **thẻ** (`fundingCardLast4`) vì 1 thẻ chạy nhiều account (7619 = Remi04 + Remi05 + Remi08) và một thẻ có thể bị charge cả USD lẫn VND.

Files: `src/lib/meta-reserve.ts` (pure + test), `meta-reserve-service.ts` (DB), `meta-reserve-sync.ts` (Meta API), `src/app/api/meta/reserve/route.ts` (GET/POST refresh/PATCH ngưỡng, `requireSuperadmin` cho PATCH), `src/components/MetaReservePanel.tsx`. Card parser dùng chung tách ra `src/lib/meta-card.ts`.

**Ngưỡng chỉ đúng khi billing history đã sync.** Verify bằng snapshot prod, không bằng `dev.db` (dev.db thường cũ hàng tuần → suy ra ngưỡng sai: Remi10 ra $224.92 thay vì $656.41, Remi03 ra $7.82 thay vì $93.23). Kéo snapshot: SSH `root@178.105.170.0` → `python3 -c` với `sqlite3` stdlib chạy `VACUUM INTO '/tmp/prod-snap.db'` (VPS **không** có sqlite3 CLI, node v20 nên **không** có `node:sqlite`; python3 3.14 có sẵn) → `scp` về `db-backups/` (đã gitignore, file chứa access token) → `DATABASE_URL="file:./db-backups/<snap>.db" npx prisma migrate deploy` rồi chạy verify script.

**`MetaAdAccount.excludedFromCashflow`** (2026-09-30): account Meta không thu được tiền nữa (Remi04, Remi05 — `account_status = 3`) bị loại khỏi **cả** tổng dự phòng **và** `pendingInvoiceCharge` ("Pending Meta" trên `/projects`, `sumPendingInvoiceChargeUsd` ở `repos/cashflow.ts`). Vẫn hiện trong bảng với badge "Bỏ qua" (mờ) và bật/tắt bằng icon 👁 trên hàng. Chi phí quảng cáo **đã chi** của chúng vẫn tính vào P&L như cũ — chỉ phần nợ chưa charge bị loại. Remi02 chưa được thêm vào tool.

Chưa làm: cron/alert Telegram, cộng phí FX 3% vào số cần nạp, lưu lịch sử ngưỡng.

## Snapshot tháng: chốt 15:00 VN ngày 1, sửa tay được — 2026-10-01

Chốt tháng **không còn cron riêng**; nó là bước thứ 4 của daily sync 15:00 Asia/Ho_Chi_Minh (`monthToCloseOn` trong `daily-sync.ts`), chỉ chạy vào ngày 1 và khoá tháng vừa kết thúc — nhờ vậy snapshot ghi dữ liệu vừa sync xong mấy phút trước thay vì dữ liệu hôm qua.

Dashboard: thẻ "Vị thế tiền" đã bỏ (chủ không cần), thay bằng **Profit Dự kiến** = hiệu hai lần chốt gần nhất (`expectedProfit` của dòng mới nhất).

`CashflowSnapshot.expectedCashflowManual` = **số sửa tay**, thắng số tự tính (`effectiveExpectedCashflow`), và backfill **không** chạm vào nó — chỉ ghi lại `expectedCashflow`. Cần vì các tháng đóng trước khi tool ghi số dư thì tính ra thấp, mà Shopify không có API lịch sử số dư để dựng lại. Sửa qua `PATCH /api/projects/[id]/snapshots` (`{ periodMonth, expectedCashflowManual }`, `requireSuperadmin`; để trống = quay về số tự tính), hoặc bấm thẳng vào số trong danh sách "Profit theo tháng" khi đang ở chế độ **Dự kiến**. Dòng nào sửa tay có icon bút chì.

Danh sách tháng hiện cả **ngày chốt** (`snapshotCloseDateKey`: ngày 1 tháng sau) vì chủ gọi snapshot theo ngày chốt — "snapshot 1/9" là dòng `2026-08`.

**Đã set tay:** `2026-08` = 6300 (yêu cầu 2026-10-01).

## Tách "dòng tiền của kỳ" khỏi "vị thế tiền hiện tại" — 2026-10-01

`shopifyBalance`, `inTransitPayout`, `pendingInvoiceCharge` chỉ miêu tả **lúc này** — Shopify và Meta đều không có API lịch sử cho chúng. Trước đây cả ba bị cộng thẳng vào dòng tiền của kỳ đang xem, nên xem tháng 10 (0 order, 0 payout) vẫn ra "Projected Cashflow 5,575.69", và xem tháng 9 thì hai thẻ `Projected Cashflow` / `Cashflow Dự kiến` **trùng số** vì `pendingPayout` luôn bị kẹp về 0 (doanh thu order ≈ payout nhận trong tháng, trừ thêm ~6.5k ảnh chụp là âm).

`src/lib/cashflow-stock.ts` quyết định nguồn số: kỳ chạy tới hôm nay → `LIVE`; kỳ đã đóng → `CashflowSnapshot` có `asOfDate === endStr` → `SNAPSHOT`; không có → `NONE` (UI hiện "—", không hiện số bừa). `Vị thế tiền = balance + in-transit − nợ Meta`, **không** cộng `actualCashflow` nữa.

**Thẻ "Cashflow Dự kiến" giữ lại** (`src/lib/cashflow-expected.ts`) — nó là số chuỗi snapshot theo tháng dùng, nên không được bỏ:

```
expectedCashflow = actualCashflow (kỳ) + shopifyBalance + inTransitPayout − pendingInvoiceCharge
```

`pendingPayout` (`max(0, orderRevenue − payout − inTransit − balance)`) **đã bỏ hẳn, cột cũng bị drop** (migration `20261001070000`): nó ước lượng "order chưa vào balance", mà balance + in-transit **chính là** tiền đang về, nên cộng thêm là đếm hai lần. Doanh thu order cố tình không phải input của hàm này. Số dư không biết thì tính bằng 0 (tháng đã đóng chưa có snapshot) thay vì vay số dư hôm nay.

Đo bằng API 2026-10-01: `balance.json` = 1,386.53 **khớp tuyệt đối** tổng balance transaction có `payout_status=pending`, còn tx của payout in_transit mang `payout_status=in_transit` → **balance KHÔNG bao gồm in-transit**, tiền rời balance ngay khi Shopify tạo payout. Nên `balance + in-transit` không double count.

Cột snapshot `shopifyBalance` / `inTransitPayout` / `pendingInvoiceCharge` / `projectedCashflow` giờ **nullable**; `expectedCashflow` được ghi lại (nullable) để chuỗi snapshot tháng dùng; `pendingPayout` bị drop hẳn. `snapshotProjectMonth` chỉ ghi stock khi `asOfDate` cách hôm nay ≤ `SNAPSHOT_STOCK_GRACE_DAYS` (2) — cron chốt tháng chạy 00:00 ngày 1 nên vẫn ghi được, còn backfill tháng cũ thì ghi null. Migration `20261001020000` null hoá các dòng ghi muộn hơn 2 ngày: trên prod đúng 7 dòng (02→08/2026) đều mang balance 4,606.28 của ngày 13/09.

## Daily sync 15:00 giờ VN — 2026-09-30

`src/lib/daily-sync.ts` + `daily-sync-scheduler.ts`: cron `0 15 * * *` timezone `Asia/Ho_Chi_Minh`, đăng ký trong `instrumentation.ts`, chạy **tuần tự** trong `runExclusive('daily-sync')`:

1. `syncShopifyPayouts()` — payouts + balance + bank accounts
2. Meta billing — `startMetaBillingSync(null)` rồi **chờ** job xong (poll 5s, tối đa 15 phút)
3. `refreshReserveData()` — balance/budget/card cho panel dự phòng

Thứ tự bắt buộc: dự phòng đọc ngưỡng từ lịch sử billing, và cả hai đều gọi Meta API (rate limit) nên không được chạy song song. Một bước lỗi **không** chặn bước sau; kết quả ghi vào `AppSetting.last_daily_sync_result`, xem/chạy tay qua `GET|POST /api/sync/daily` và khối "Sync tự động" trên `/finance/meta`.

**Trước đó không có cron nào cho Meta billing lẫn Shopify** (kiểm 2026-09-30: `git log -S "0 12 * * *"` trống, VPS không có crontab/systemd timer). Cron `0 1 * * *` America/Denver chỉ chạy Meta **insights** (DailyAdSpend), không phải billing.

`syncShopifyPayouts` được tách khỏi `/api/shopify/sync` ra `src/lib/shopify-payouts-sync.ts` (route thành wrapper mỏng; `tests/shopify-payout-sync.test.ts` vẫn import `POST` nên nó là lưới an toàn của lần tách này).

### Nợ kỹ thuật đã biết: `runAutoSync` sync order bằng HTTP self-call
`src/lib/auto-sync.ts` gọi `fetch(APP_URL + '/api/shopify/orders/sync')` kèm cookie của request → từ cron không có cookie thì middleware trả 401, và `last_auto_sync_result` ngày 2026-09-30 ghi `orders: { error: "fetch failed" }`. **Shopify orders hiện chỉ sync khi bấm tay.** Sửa đúng = tách 521 dòng POST của `src/app/api/shopify/orders/sync/route.ts` ra lib rồi cho scheduler gọi in-process như mọi scheduler khác (chủ động chưa làm 2026-09-30, ngoài phạm vi yêu cầu).

## Dev Server Info

- **Port**: 3002
- **Launch config**: `C:\Users\TM PC\Desktop\Ecom manager\.claude\launch.json`
- **Command**: `npm --prefix ecommanager-claude-ecommerce-cashflow-tool-XsLzh run dev -- --port 3002`
- **Preview server ID**: changes on each restart (use `preview_list` to get current ID)

---

## Files NOT to Touch

| File/Dir | Reason |
|----------|--------|
| `src/generated/prisma/` | Auto-generated, overwritten by `prisma generate` |
| `prisma/migrations/` | Auto-managed by `prisma migrate dev` |
| `dev.db` | Runtime database, not source code |
| `.next/` | Build cache |


## 2026-09-10 — Security hardening + data-correctness pass (full code review)

**Security model (server-side now):**
- `src/middleware.ts` verifies the JWT and enforces `API_ACCESS_RULES` (`src/lib/api-access.ts`) for every `/api/*` request and `canAccess` for pages (rewrite to `/no-access`). Unknown API paths are denied for non-SUPERADMIN.
- `src/lib/api-auth.ts` → `getAuthUser` / `requireSuperadmin` re-read role/status/`tokenVersion` from `AppUser`; used by users, config/token routes, Meta accounts, Shopify connect/disconnect.
- Sessions: 24h JWT with `tv` (tokenVersion) claim, refreshed on every `/api/auth/me`; password/role/status changes bump `tokenVersion` → old sessions die. Cookie `lax`, `secure` when `NEXT_PUBLIC_APP_URL` is https. Login rate limit 10 fails / 15 min per IP and per email. Min password 10.
- Shopify credentials only from DB: cookie fallback and `x-shopify-*` header overrides removed; manual-token mode on `/shopify` removed; `/api/shopify/debug` and legacy `/api/shopify/sync-orders` deleted. OAuth validates `*.myshopify.com`, binds callback to the `state` (10-min TTL), constant-time HMAC, HTML-escaped pages.
- Trello GET returns masked key/token. Crawler + Google Sheet fetches go through `assertSafeExternalUrl` (SSRF guard). Security headers in `next.config.mjs`.
- Client: `UserProvider` (root layout) fetches `/api/auth/me` once; `RoleGate`/`Sidebar` fail closed; no secrets in `localStorage`.

**Data fixes:**
- Refund double-count: `grossAmount` = Shopify `currentTotalPriceSet` + refunds (pre-refund total); `expectedPayout = gross - fees - refunded`. `scripts/fix-refund-double-count.mjs --apply` repaired existing rows (run on prod too).
- `PARTIALLY_REFUNDED` no longer terminal; `cancelledAt` → CANCELLED; unpaid (PENDING/AUTHORIZED/EXPIRED) → new `AWAITING_PAYMENT` status (re-evaluated on sync, excluded from revenue).
- Order sync: rolling window uses `updated_at`; `syncSinceDate` only advances when Shopify fetch fully succeeded (502 otherwise); `fulfillmentStatus` passed to `autoDetectStatus`.
- Meta billing dedup: count-parity per amount/±1-day window (threshold charges with equal amounts are distinct); PENDING import rows upgraded to PAID by the scrape. Paid statuses centralised in `PAID_META_STATUSES` (`meta-fee.ts`); `combinedProjectPL` no longer filters on the never-written `SETTLED`.
- Tracking sync aborts on partial Shopify read (never resets tracking), skips orders missing from the response, and does not overwrite ParcelPanel shipment status.
- Design-library POST leaves `designLink`/`note`/`source` untouched when absent (Ready toggle no longer wipes links). Export only moves READY_TO_PRODUCTION/EXPORTED to EXPORTED. Manual mapping leaves cost fields to `recalculateMissingOrderLineCosts` and re-derives status via `autoDetectStatus`. Last-mile push requires an exact order-name match.

**Infra / OOM:**
- `db.ts` pins one Prisma client on `globalThis` in every env and applies `PRAGMA journal_mode=WAL` + `busy_timeout=5000`.
- `src/lib/job-lock.ts` (`initOnce`, `runExclusive`) — every scheduler is registered once per process and never overlaps itself; spy scheduler state lives on `globalThis` so `reloadSpyScheduler` really stops old tasks.
- Spy: list endpoints `omit rawPayload` and use per-ad summary columns (`firstCollationCount`, `everActive`, `observationCount`, maintained by `ingestAds`; backfill via `scripts/backfill-spy-ad-summary.mjs`); observations older than 120 days pruned; `scan-ads` runs targets sequentially under a lock, quota = 1 per target; domain scans create page targets `active: false`; Apify calls have timeouts, dataset is paged, timed-out runs are aborted; media cache writes atomically, caps 8 MB, allow-lists fbcdn hosts, remembers failed URLs, caches only the ads a scan ingested.
- Indexes added: Order(storeId,placedAt / shopifyOrderNumber / trelloCardId), OrderLine(orderId / orderId,shopifyLineId), Payout(storeId,status,date), MetaBilling(adAccountId,status,billingDate), PayoutTransaction(payoutId), StaffAssignment(projectId), SpyAd(lastSeenAt).
- Tests run against `test.db` (recreated from migrations in `tests/global-setup.ts`); the characterization test is opt-in via `RUN_CHARACTERIZATION=1`. Leaked fixtures (`proj_test`, `proj_mbc`, test stores/supplier) were removed from dev.db.

## Design Studio (2026-10-09, local only)

- `/design-studio` lists PENDING_DESIGN + DESIGN_REJECTED orders; `/design-studio/[orderId]` is the per-order workspace.
- Line-item properties are now persisted on `OrderLine.customAttributesJson` at sync (with `_product_url` appended). Orders synced before this have `null` there — the "Nạp lại từ Shopify" button fills them via `fetchOrderLinePropsByNames` (60-day window, single-store token).
- Uploaded artwork lives under `storage/design/<order>/<line>/<area>/v<n>-<name>` (`DESIGN_STORAGE_DIR` overrides the root), tracked in `DesignArtwork`, served only via `/api/design-studio/file/<id>`.
- "Đánh dấu xong" writes `OrderLine.designDriveLink` = the app file URL and recomputes `Order.designReady` + `pipelineStatus` with `autoDetectStatus`. The supplier CSV therefore carries an app URL until Drive storage replaces local storage.
- Next phase: the auto-design agent (see the spec's "Next phase").

## Design Tasks v2 (2026-10-10, local)

Spec `docs/superpowers/specs/2026-10-10-design-tasks-v2-design.md`, plan `docs/superpowers/plans/2026-10-10-design-tasks-v2.md`. `/design-studio` is now the "Design Tasks" page (queue on the left, image-first workspace on the right); `/design-studio/[orderId]` only redirects to the order's first task.

**Bố cục luồng → nhóm ưu tiên (11/21/2026).** Spec `docs/superpowers/specs/2026-11-21-design-tasks-stream-priority-layout-design.md` (adjustments in its section 8), plan `docs/superpowers/plans/2026-11-21-design-tasks-stream-priority-layout.md`. The Design Tasks page shows a `StreamStepper` of seven streams and, inside each stream, priority groups (`PriorityRow` chips). Pure model `src/app/design-studio/components/streams.ts`: `STREAMS` = MAP (Mapping), TPL (Template), FILE (Files in), REVIEW (Duyệt mẫu), HANDOFF (Duyệt sản xuất), SENT (Đã chuyển xưởng), DROPSHIP (Dropship). `streamOf(task)`: DONE and CANCELLED have no active stream (dropship tasks are always CANCELLED). For open tasks, `mapping === 'UNMAPPED'` → MAP; `mapping === 'NO_TEMPLATE'` and status NEW/ASSIGNED → TPL (a started task without a template stays in FILE/REVIEW with a "Thiếu template" pill); REVIEW → REVIEW; else FILE. `urgencyOf` (`SOON_HOURS = 4`) agrees with `timeLeft` in `components/model.ts`. Groups per stream live in `TASK_GROUPS` / `HANDOFF_GROUPS` (ids `FI_URGENT`, `FI_FIX_URGENT`, `FI_SOON`, `FI_FIX`, `FI_ASK`, `FI_OK`, `FI_DONE`, `MP_*`, `TP_*`, `RV_*`, `HO_*`); `streamCounts`, `groupCounts` and `flagNotes` feed the stepper, chips and the workspace `Flags`. Tests: `tests/design-streams.test.ts`, `tests/design-streams-api.integration.test.ts`.

**Duyệt sản xuất urgency = the order's design due (owner decision 11/21/2026).** `HandoffCard.dueAt` is the earliest `dueAt` among the order's non-cancelled design tasks (null when none); there is no separate clock for the send-to-supplier step and no new setting. `pendingHandoffStats({storeIds, now})` (`src/lib/supplier-handoff.ts`; `countPendingHandoff` / `countOverdueHandoff` are thin wrappers over it) backs `handoffCount` and `handoffOverdue` in one query, which `GET /api/design-studio/tasks` returns side by side (same store scope: every store the caller has, not the `?storeId` filter). The stepper shows `handoffCount` and the "N gấp" pill from `handoffOverdue`; the hub chips count the cards loaded for the selected supplier tab, grouped against the moment that load happened (`loadedAt`), so chips and section headers never disagree.

**Counting rule.** A stream's "N gấp" pill on the stepper is the number of its tasks sitting in a red group (`streamCounts` reads `groupOf(...).tone === 'bad'`), so for Files in it always equals "Files in gấp" + "Files in cần sửa gấp"; an overdue task that is waiting on the customer is not gấp. In Files in, both the rows and count for "Tất cả" cover open work. Select "Lịch sử" → "Xong hôm nay" (`FI_DONE`) to see completed tasks. `secondaryFiltersOf(stream)` is the one list of which readiness / artwork chips a stream offers (Mapping and Template offer none; a filter not offered counts as all).

**Page behaviour.** URL `?stream=&group=&task=` (FILE is the default and is omitted). `?task=<key>` opens the task at once (the detail loads in parallel with the list), then routes it to its stream and pins it when it is not listed (DONE / CANCELLED show "Task này đã duyệt / đã huỷ, không nằm trong hàng đợi."). An in-app link with only `?stream=` / `?group=` while the page is mounted switches the page accordingly. The page's own `router.replace` writes are tracked in a `written` ref and the last query string it acted on in `seen`, so its own writes are never re-read as arrivals and nothing is written back before a new URL has been applied. The hub's and the sent list's search boxes never reload the task list (`listQ` is empty off the task streams). Search is global across the four task streams (a pick switches to the task's stream and opens the full workspace; a pick of a Duyệt mẫu task already listed there only selects it in the review workspace, `pickReview`); stepper and chip counts come from the last unsearched list (`baseTasks`). Duyệt mẫu keeps the one-task review workspace (`ReviewToolbar` + `ReviewWorkspace`); quick-approve is limited to the listed review keys (`only`). "Mở task để sửa file" (⋯ menu; the primary button for a non-leader) opens the full workspace with "← Màn duyệt" back. "Của tôi" is client-side (the page no longer sends `mine=1`; the tasks and review routes still accept it) and secondary chip counts follow it; "Cần làm artwork" is Files in only; the AUTO / Cần chỉnh / Làm tay chips are hidden on Mapping and Template (no task there is mapped, so they would always read 0) and an active one resets to all on entering those streams. The store picker is drawn on the four task streams only, but its pick keeps narrowing the task list (and so the stepper counts) on every stream; the hub lists are not scoped by it; sellers (read-only) see only the four task streams. Đã chuyển xưởng and Dropship keep `SentGrid` / `DropshipGrid` under a title-only priority row.

**Task model.** One `DesignTask` per product line that has a supplier (non-product lines and unmapped lines get none). Key = order number without `#` + `_` + line position, e.g. `LIT4545_1` (`taskKeyFor`). Fields: status, readiness (`AUTO` / `LOW` = has `_print_files` / `MANUAL`), assignee, KPI points (from `kpiByType` on the product type), `slaHours` (24 custom / 48 non-custom), `dueAt` (placedAt + SLA at creation, reset on assign with "Hạn giờ"), reject reasons/note, `prevStatus` (for ASK_CUSTOMER), supplier snapshot. Every change writes a `DesignTaskEvent`.

**Lifecycle** (`canTransition` in `src/lib/design-tasks.ts`, mirrored in `src/app/design-studio/components/model.ts`):

| From → To | Who | Notes |
|---|---|---|
| NEW / DOING / REJECTED → ASSIGNED | Leader | assignee, KPI, due hours, note |
| ASSIGNED → NEW | assignee | "Từ chối" — clears the assignee |
| NEW / ASSIGNED / REJECTED / DONE → DOING | owner or unassigned | "Nhận việc" sets assignee = self when empty; DONE → DOING reopens and clears the line's design link |
| DOING / REJECTED → REVIEW | owner | "Gửi duyệt" — the server refuses `Chưa có artwork cho: <slots>` unless every required slot has an artwork (not checked on ASK_CUSTOMER → continue) |
| REVIEW → REJECTED | Leader, or any `design_tasks` holder while `designerCanApprove` is on (default) | ≥1 reason from `rejectReasons` |
| REVIEW → DONE | Leader, or any `design_tasks` holder while `designerCanApprove` is on (default) | "Duyệt design" — goes through `updateLine(done:true)` — except when the line already has a non-studio `designDriveLink` (Trello / Library) and the task was not reopened by the factory: then the task is marked DONE with SYSTEM "Design đã có từ ngoài studio — giữ link hiện tại" and the link/order are left alone |
| NEW / ASSIGNED / DOING → DONE | nobody | everything passes REVIEW; an auto render reaches REVIEW through `submitAutoRenderForReview` |
| any open → ASK_CUSTOMER | owner | saves `prevStatus`; "Tiếp tục" (`continue: true`) restores it |
| open / ASK_CUSTOMER → CANCELLED | Leader | |

Leader = SUPERADMIN or ADMIN (`isLeader`); everyone else is a Designer.

**Ownership.** A non-leader cannot move a task assigned to someone else to DOING, NEW, REVIEW or ASK_CUSTOMER — the server answers 400 `Task đang thuộc về <name>`, and the header/checklist hide those buttons. Leaders are exempt (they reassign with ASSIGNED).

**Slots (required files).** `requiredSlotsFor(line, template)`: the `PrintTemplate` area names when the line's supplier/SKU has a template, else `printAreasForLine` (the `_print_files` areas, or `Artwork`). `loadTask` returns them as `detail.slots`; the upload slots, checklist item 5, "Gửi duyệt"/DONE gating and the canvas all use that list, and `transitionTask(DONE)` passes the same list to `updateLine(done:true, requiredAreas)`, which refuses with `No artwork uploaded for: <missing>`. `designDriveLink` = the newest artwork of the first required slot.

**How tasks are created and closed.** `syncDesignTasks(orderId)` runs:
- at the end of every order in `POST /api/shopify/orders/sync`;
- after every order touched by `POST /api/trello/sync`, `PATCH /api/fulfillment/orders/[id]/status` and `POST /api/fulfillment/orders/bulk-status` (via `syncDesignTasksForOrders`, only for orders that have a task or sit in PENDING_DESIGN / DESIGN_REJECTED; errors come back as `designTaskErrors`, never fail the write);
- on demand via `POST /api/design-studio/tasks/sync` (body `{orderId}`, or `{}` for every PENDING_DESIGN / DESIGN_REJECTED order plus every order with a task not DONE/CANCELLED; the "Đồng bộ task" button; per-order errors in `errors`).

It is idempotent: existing tasks keep status/assignee; a cancelled/refunded order cancels open tasks; a line already at its supplier with no studio file marks its task DONE; a line not sent yet whose link is not its own loses that link (12/14/2026).
**Factory rejection.** When the order is DESIGN_REJECTED, a DONE task goes to REJECTED with reason `Xưởng trả file` (SYSTEM "Xưởng trả file — mở lại task", counted as `reopened`); a line with a link but no task gets a new task in that state. While the reason `Xưởng trả file` is on the task, sync never auto-completes it from the old link, and studio approval rewrites the link through `updateLine` (a leader's later REJECTED keeps that reason; studio DONE clears the reasons).

**Permission / settings / templates.**
- Feature permission `design_tasks` (ADMIN + SUPPORT by default); `/api/design-studio` accepts `design_tasks`, `fulfillment_design_library` or `fulfillment_orders`.
- **Rollout (prod, after deploy):** `node scripts/backfill-design-tasks-permission.mjs` (dry run) then `--apply` with `DATABASE_URL` pointing at the prod DB. Default role permissions only apply to new users, so without it every existing ADMIN/SUPPORT is bounced from `/design-studio` to `/no-access`. It appends `design_tasks` to every user holding `fulfillment_design_library` (dev.db 2026-10-09: 3 of 4 users). `tokenVersion` is not bumped, so nobody is logged out and no re-login is needed: page access is checked by the middleware against the permissions inside the JWT cookie, and the Sidebar/`RoleGate` read `user.permissions` from `GET /api/auth/me`, which reads the DB and re-signs the cookie with the fresh list. So a user gets the page after loading any app page once after the backfill (any page except `/login` and `/no-access`, where `UserProvider` skips the call). Opening `/design-studio` directly with the old cookie still lands on `/no-access` until that happens.
- Settings live in `AppSetting` key `design.settings` (`src/lib/design-settings.ts`: SLA hours, `kpiByType`, `rejectReasons`), read via `GET /api/design-studio/settings`, saved via `PUT` (SUPERADMIN only).
- `PrintTemplate` (per supplier, optional `supplierSku`; exact SKU → longest prefix → supplier default). `scripts/seed-print-template-merchize.mjs` seeds the Merchize BAJE jersey template (6 areas). **The BAJE area coordinates are illustrative until the real PSD is measured** — replace `AREAS` then.
- Uploads record `widthPx/heightPx` for PNG/JPG (null for PSD/PDF/ZIP) for the "Yêu cầu xưởng ↔ file" table.

**Pinned by tests** (Review Focus of the plan):
1. Re-sync never duplicates or resets tasks — `syncDesignTasks` is idempotent and keeps status/assignee (`tests/design-tasks-sync.integration.test.ts`).
2. DONE goes through `updateLine(done:true)` so the order leaves PENDING_DESIGN exactly as v1 (`tests/design-tasks-transition.integration.test.ts`).
3. A Designer cannot approve a non-AUTO task or assign; a Leader can (`canTransition` matrix in `tests/design-tasks.test.ts`, route test in `tests/design-tasks-routes.integration.test.ts`).
4. ASK_CUSTOMER → continue restores the previous status, not NEW (`tests/design-tasks-transition.integration.test.ts`).
5. A PNG/JPG upload records `widthPx/heightPx`; PSD/PDF records null and does not fail — the probe is pinned in `tests/image-size.test.ts` (PNG, JPEG SOF0/SOF2, null for other bytes, never throws); the upload route writing the columns has no integration test of its own.
Also pinned since the fix wave: template-area slots gate DONE and the ownership rule (`tests/design-tasks-transition.integration.test.ts`, 400 at the route in `tests/design-tasks-routes.integration.test.ts`); `timeLeft` / `allSlotsFilled` (`tests/design-tasks-model.test.ts`). Fix wave 2: factory reopen + no auto-complete + status-PATCH cancel (`tests/design-tasks-sync.integration.test.ts`); REVIEW needs artwork, external-link DONE keeps the link, factory-reopened DONE rewrites it, continue → DOING logs "Tiếp tục làm" (`tests/design-tasks-transition.integration.test.ts`); sync-all visits READY orders with open tasks and `mine=1` (`tests/design-tasks-routes.integration.test.ts`).

Not done yet: no browser click-through of the page; `readinessFor` never yields `AUTO`, so "Duyệt nhanh" stays unused until something sets AUTO.

## Design approve + supplier handoff (2026-10-12, branch `feat/design-approve-handoff`)

Approving a design and handing it to the supplier are two steps.

- **Approve.** Setting `designerCanApprove` (in `design.settings`, default true, toggle on Design Studio → Settings). `canTransition(from, to, actor, canApprove)` stays pure; `transitionTask` computes the capability with `canApproveDesign` (`src/lib/roles.ts`). The approve event is `Duyệt design` / `Duyệt design (designer)` with the approver as actor. `me` in the task routes carries `canApprove` and `canHandoff`.
- **Handoff state** on `Order`: `supplierHandoffAt`, `supplierHandoffMode` (`API` | `CSV`), `supplierHandoffById`. "Chờ chuyển xưởng" = `READY_TO_PRODUCTION` + `designReady` + no open design task + `supplierHandoffAt` null + not fulfilled/refunded (`pendingHandoffWhere` in `src/lib/supplier-handoff.ts`).
- **UI.** Stepper entry "Duyệt sản xuất" on Design Tasks (count `handoffCount` + "N gấp" from `handoffOverdue`) → `HandoffGrid` (one card per order, hub grouped per supplier tab by priority, due pills from `HandoffCard.dueAt`). `HandoffButton` is shared with the task header (shown once the task is DONE).
- **API mode** (every product line is PGprints, credentials set, every line has `apiSku`): the button opens `PgprintsPushModal`. `markPushExported` (`src/lib/repos/push-export.ts`) marks the order Exported and sets the handoff to API in one `updateMany`; `prevExportJson` keeps the previous export + handoff state and a cancel restores it.
- **CSV mode** (everything else): `POST /api/design-studio/orders/[id]/handoff {mode:'CSV'}` only writes the three fields — the order stays `READY_TO_PRODUCTION` for `/fulfillment/export`. `DELETE` on the same route = "Hoàn tác", refused once the order is EXPORTED/FULFILLED. Reopening a line (designReady → false) drops a saved handoff, and re-approving after a factory rejection (`DESIGN_REJECTED`) drops it in either mode, so the new design is handed over again. The export page shows a "Design đã chuyển" badge and has a "Chỉ đơn design đã chuyển" filter (`handoffOnly`); a handoff is never required to export.
- **Permission** for handoff: ADMIN/SUPERADMIN or `fulfillment_export` (`canHandoffToSupplier`), checked in the route (DB-backed) and by `API_ACCESS_RULES` (`{ adminOr: [...] }` + `suffix`). The PGprints **push** route uses the same rule — default SUPPORT holds `fulfillment_export`, so SUPPORT can now send real PGprints orders; cancel/refresh stay admin-only, `pgprints.pushEnabled` still gates everyone.
- **Reconcile.** An order pushed outside the app has a `CREATED` push with `exportMarked = false`. When it becomes fully approved, `recomputeOrderDesign` calls `reconcilePushedOrder` → marked Exported + API handoff, no PGprints call. Review and handoff cards show "Đã gửi PGprints <code>" while a push is live. For orders already `READY_TO_PRODUCTION`: `node scripts/reconcile-pushed-orders.mjs` (dry run) then `--apply`, with `DATABASE_URL` pointing at the target DB.
- **Destination guard.** `SupplierProduct.apiShipCountries` (comma-separated ISO codes, empty = anywhere), edited in the "Giao tới" column on the PGprints supplier page. The preview/push returns error `SHIP_COUNTRY` when the order ships elsewhere. Set `US` on `UT2-One_size`; the worldwide 20oz tumbler is `STU`.
- **File format per API SKU.** `SupplierProduct.apiFileFormat` (`PNG` default / `JPEG`), the "File in" select on the PGprints supplier page; the catalogue lookup fills it from the file note ("JPEG, 300 DPI, CMYK" → JPEG) when a variant is picked. The preview's `FILE_TYPE` check compares the print file against that format (PNG↔JPEG mismatch = warning, anything else = error) instead of always demanding PNG — `STU` (China 20oz) wants JPEG CMYK 3366×1819, `UT2` (US) PNG RGB 3270×1860. Set `JPEG` on `STU-20OZ` after deploy.
- **Rollout (prod):** `npx prisma migrate deploy` (migration `20261012090000_design_handoff`), then the reconcile script. Every existing `READY_TO_PRODUCTION` + design-ready order shows up under "Chuyển xưởng" the first time.

## Lark group notice when a sent line gets a new design (2026-11-20, branch `feat/lark-fix-notice`)

Owner 11/20/2026: the "Đã update design / Cần báo xưởng" list stays the mechanism; the group DESIGN TEAM now hears of each new row. `transitionTask` → DONE on a line reopened after it went to its supplier (`fixDelivery` not null) ends with `notifyGroup(supplierFixNoticeText(key, supplierName, kind))` (`src/lib/design-agent/notify.ts`), after the approval is written and never part of it (a Lark failure is only logged). Text, one line: `Đơn <key> đã gửi xưởng <xưởng> được update design mới, check design và báo xưởng nhé.` for a line sent by link (sheet, CSV, hand mark — the row then waits under "Chờ báo xưởng"); `…, check design rồi gửi lại xưởng trên tool nhé.` for a line sent by an API push (the line is back at hand-off). Nothing for a line never sent, an order-level factory return (`DESIGN_REJECTED`), or a fulfilled order (cannot be reopened). Needs `lark.enabled` and the bot's chat id, like every other group line. Tests: `tests/design-studio-line-reopen.integration.test.ts` ("the Lark group hears…"), `tests/lark-notify.integration.test.ts`.

**The owner's own notice (same day):** `@bot noti LIT6262_1 LIT6270_2` (also `notify`, `báo noti`) in the group answers with the same line for each sent code, moves nothing on the tool and reads no AI (`src/lib/lark/notice.ts`, parsed in `decide` before the intent call). A line not sent: "dòng chưa gửi xưởng, không báo."; an unknown code: "không tìm thấy dòng này trên tool."; an order with several lines is asked back. Owner 11/20/2026: he asks for a design update on a sent line before anyone touches its status, and the group has to hear it then. Tests: `tests/lark-process.integration.test.ts` ("noti <mã>").

## Reopened tasks are never auto-cancelled; a shipped line reopens as its ship-lại (2026-11-20, PR 13 + c751845, on prod since 11/20/2026 14:00 UTC)

Owner 11/20/2026 (LIT5121_1: one Mango parcel closed the whole order on 10/25, the sync cancelled the never-made hoodie line's task, and cancelled it again two minutes after a reopen on 11/04; LIT5641_1 the same on 11/19 23:15 UTC after "Mở lại để sửa"). No schema change.

- **Who may cancel a task.** The 15-minute sync (`syncDesignTasks`) still cancels an open task when its order is FULFILLED (tool or Shopify) and the line has a file, when the order is CANCELLED / REFUNDED, or when the line is marked dropship — **except a task a person reopened** (`reopenedByPerson` in `src/lib/design-tasks.ts`: a REJECT `Mở lại để sửa (đã gửi xưởng) — …`, a STATUS `Mở lại để sửa` or `Mở lại task đã huỷ`, by a user other than the Design Agent, with no automatic cancel after it). Such a task is left as it is and gets one SYSTEM line (`REOPEN_KEPT_SHIPPED` / `REOPEN_KEPT_CLOSED` / `REOPEN_KEPT_DROPSHIP`, written once after the reopen). Only a leader's "Huỷ task" closes it.
- **Reopening on a fulfilled order is allowed** (`reopenSentLine` no longer answers 409 "Đơn đã giao"): the parcel left, so the line counts as sent whatever its export marks say (`isSentLineOfOpenOrder` is true on a shipped order, false on a cancelled / refunded one). The reopen writes the usual REJECT + held-link events and then SYSTEM `RESHIP_NOTE` ("Đơn đã giao — mở lại để ship lại dòng này; sync không tự huỷ task"). New reason in `LINE_FIX_REASONS`: `Ship lại — hàng lỗi / thất lạc`.
- **A cancelled task opens again**, leaders only: through the same "Mở lại để sửa" form on a sent / shipped line (route or the DONE→DOING control; `reopenTaskOfLine` updates from CANCELLED and adds SYSTEM `CANCELLED_REOPEN_NOTE`), or, on a line not sent, through `canTransition('CANCELLED','DOING','LEADER')` → STATUS `Mở lại task đã huỷ` + the same note ("Mở lại task" button in `TaskHeader`). A designer gets 403 on the route / 400 on the transition. The Agent still may not reopen a line of a fulfilled order (`isOrderOpen` unchanged).
- **Approval of a ship-lại** (`fixDelivery` on a shipped order): always kind LINK with `reship: true` — nothing is re-pushed over the old push; the "Cần báo xưởng" row is kept for a fulfilled order only when its cycle carries `RESHIP_NOTE` (`isReshipCycle`), and the Lark line reads `Đơn <key> đã giao cho khách, có design mới để ship lại — check design rồi gửi xưởng <xưởng> làm lại nhé.`
- **Local review queue:** `commitDelivery` and `deliveryTaskState.orderOpen` accept files for a task kept by a person's reopen (`taskKeptByPerson`), so the queue no longer answers 409 "Đơn đã giao hoặc đã đóng" on such a line.
- **A line no supplier got is never cancelled by a fulfilled order** (owner 11/20/2026, second rule): `lineWentToSupplier` = own export mark, legacy order export (`isLineExported`) or a WRITTEN `SupplierSheetWrite` row. Such a task keeps its status and gets one SYSTEM `UNSENT_KEPT` line ("Đơn đã fulfilled trên Shopify nhưng dòng chưa gửi xưởng nào — giữ task"); the older "chưa có file → REJECTED" flag still runs first. Lines sent by hand outside the tool (Bondre by hand, Trello-era) carry no mark, so their tasks are kept too.
- **Restoring tasks cancelled before the rule:** `GET /api/design-studio/tasks/restore-unsent` (SUPERADMIN) lists every CANCELLED task whose last cancel is the sync's "Đơn đã fulfilled — task tự huỷ" on an open order and whose line no supplier got; `POST {apply:true, taskKeys?:[…]}` puts them back to the status replayed from their events (`statusBeforeCancel` in `src/lib/design-task-restore.ts`, NEW when nothing says otherwise) with SYSTEM `Chủ shop 11/20/2026: mở lại task bị huỷ — dòng chưa gửi xưởng nào (trả về <status>)`. Run on prod 11/20/2026 14:04 UTC (owner chose all 36, backup `/root/db-backups/restore-unsent-before-20261120-140451.db`): 36 restored — 8 to NEW (LIT3865_2, LIT3896_1, LIT4238_1, LIT4802_1, LIT4809_1, LIT4809_2, LIT4886_1, LIT5519_2) and 28 REMI10xx Bondre advent tasks to REJECTED (their "chưa có file" flag). Only LIT5519_2 was really never made; the other 35 lines were delivered outside the tool (Bondre placed by hand, Trello-era / Merchize / Mango) so the tool has no "sent" mark for them — close those by hand or let them sit. 40 other sync-cancelled tasks on open orders stayed CANCELLED because their line was exported / on a sheet / dropship. Caller script (mints a 15-min SUPERADMIN cookie, `check` / `apply [taskKeys…]`): `/home/podmanager/tmp/restore-unsent-1120/run.mjs`.
- **Not done yet — spec awaiting the owner (rewritten 11/21/2026):** the real case is a line **no supplier ever got** on an order Shopify already fulfilled by a sibling parcel (LIT5121_1: no export, no sheet row, no push, yet it carries the Mango tracking of line 2; 42 such lines since 10/01/2026). Proposal: `readyLines` per line on fulfilled orders + a hub group "Đơn đã fulfilled còn dòng chưa gửi", `Shipment.sentAfterFulfilledAt` so the Shopify sync stops copying the borrowed tracking back, Auto Fulfilled branch `late_tracking` that adds the new number to the old fulfillment (`fulfillmentTrackingInfoUpdate`, numbers [old, new]); same `LIT5121_1` code, no sheet changes. A genuine second shipment (`_R<n>`, `Shipment.attempt`) is parked in §6 of `docs/superpowers/specs/2026-11-20-reship-tracking-design.md`.
- **Shopify "fulfilled" closes only a one-item order (owner 11/22/2026, #LIT5519_2):** "Trạng thái đơn shopify đã fulfilled chỉ áp dụng được với đơn 1 item thôi". `isLateSendOrder` (`src/lib/line-export.ts`): order not cancelled/refunded, Shopify or pipeline FULFILLED, more than one product line (fee/add-on lines do not count). For such an order `readyLines` returns the supplier lines with no export mark (legacy order-level export still counts), no parcel of their own (a Shipment tracking number shared only by lines of the same supplier = sent outside the tool, e.g. LIT4199 on the Jomall sheet; a number shared with another supplier's line is borrowed and does not count), not dropship, whose design is DONE and that no unmarked live push of their supplier carries; an earlier CSV save of the order does not hold them. `pendingHandoffWhere` has a second branch for these orders, the CSV export no longer skips them, and the card's `apiNote` starts with `LATE_SEND_NOTE` ("Đơn đã fulfilled trên Shopify bởi kiện của dòng khác — dòng này chưa có dấu gửi xưởng nào: kiểm tra xưởng chưa làm rồi mới gửi"), because lines sent outside the tool (Bondre by hand, Trello era) carry no mark either. One-line fulfilled orders stay closed. Not done here (still the 11/20 spec): the borrowed tracking on the line's Shipment and getting the new tracking onto Shopify. Tests: `tests/line-export-late-send.test.ts`, `tests/supplier-handoff.integration.test.ts`.
- **Move one unsent line to another supplier (owner 11/21/2026, #LIT5707_1):** `POST /api/design-studio/tasks/<key>/move-supplier {supplierProductId, reason}` (SUPERADMIN only, rule in `API_ACCESS_RULES` + `requireSuperadmin`), `src/lib/repos/line-move-supplier.ts`. For a line the tool marks as sent that no supplier received (a CSV download whose row never reached the sheet): refused when the line has a WRITING/WRITTEN `SupplierSheetWrite`, sits in a SENDING/CREATED push (by its stored line ids; an old push without ids counts for every line of its supplier), has a tracking number of its own (a number shared with a sibling line on a line with no export mark is borrowed from the parcel that closed the order and does not block, #LIT5519_2 11/22/2026; the borrowed number stays on the Shipment), a render is running, the task is CANCELLED or the order is cancelled/refunded. Otherwise, in one transaction: the line's export mark goes (legacy marks of the other lines are written first, like `clearLineExportOps`), the line resolves to the chosen supplier product through a cross-supplier production override (`productionOverrideJson`, kept by the order sync; variant, options and custom name unchanged; cost from the new product), its `Shipment` points at the new supplier, an EXPORTED order goes back to READY_TO_PRODUCTION (the other lines keep their marks), and the task gets SYSTEM `Chuyển xưởng dòng chưa xưởng nào nhận: <xưởng cũ SKU> → <xưởng mới SKU>, gỡ dấu đã xuất <UTC>. Lý do: …`. The task keeps its status; replace the print with the new supplier's file through the local review queue. A Merchize order that already has a live push sends the moved line as a later send `<order>-R2`. No UI button yet. Test: `tests/line-move-supplier.integration.test.ts`.
- **Ship lại qua xưởng khác (owner 11/28/2026, #LIT5958_1):** the same route with `reship: true` (SUPERADMIN) moves a line whose parcel left but never arrived (Mango → Yanwen UL671452455YP stuck at INFO_RECEIVED since 11/04) to another supplier's product. Allowed only when the order is FULFILLED (pipeline or Shopify) or the line has a tracking number of its own; otherwise 409 "dùng chuyển xưởng thường". It skips the sheet-row guard and the own-tracking guard, and lets a landed (CREATED) push of the old send stand as history; a SENDING push still blocks (unknown outcome). Writes are the plain move's (resolve to the new product via the production override, clear the line's export mark, costs from the new product) except the `Shipment` keeps the old supplier and tracking, the order status is untouched (FULFILLED stays), and the event reads `Ship lại qua xưởng khác: <cũ> → <mới>, gỡ dấu đã xuất <UTC>, kiện cũ <số> giữ nguyên. Lý do: …`. The new supplier's send then carries the line (`planPushLines` sees it unsent; `checkOrderForPush` only warns PIPELINE_STATUS on a FULFILLED order). Not yet done (spec 2026-11-20 §6): the new tracking does not reach the line's Shipment or the Shopify fulfillment by itself — `upsertLineTracking` skips a row that already has a `shopifyFulfillmentId` + number and `syncLenfulTracking` skips FULFILLED orders — so staff read it on the push row and add it to Shopify by hand. Reopen the task for the new file with `POST /api/design-studio/lines/<lineId>/reopen {reason: "Ship lại — hàng lỗi / thất lạc", note}` (DONE → REJECTED), then a `replace` push with `statuses: ["REJECTED"]`. Going back to the old supplier (LIT5958_1 → Mango again 04:28 UTC the same day, Mango agreed to remake) is the same `reship: true` call to the old product, since the WRITTEN sheet row blocks a plain move; the export mark stays cleared (nothing in the tool sets it back), the Shipment is untouched, and the task goes REJECTED → REVIEW through the transition route for the owner to approve (approval runs `fixDelivery` → "Link cũ vẫn đúng" + the Lark line). A line with its own parcel is not offered in "Duyệt sản xuất" again, so the remake runs on the old sheet row and folder.
- **Đổi size một dòng đã ghi sheet, khi sheet không còn dòng đó (owner 12/12/2026, #LIT7731_2: Mango hết 6XL, khách nhận 5XL):** `PATCH /api/design-studio/tasks/<key>/production` (the "Chỉnh thông tin sản xuất" form, ADMIN) used to refuse every line with a `SupplierSheetWrite`. It now accepts one whose only tie to the supplier is rows the tool wrote (all WRITTEN, same supplier and spreadsheet; no live push, no parcel or tracking of its own, order not closed) once the task is reopened: the server reads the supplier's sheet at that moment (`sheetHoldsLine` in `src/lib/repos/sheet-push.ts`: this month and two back, plus the tabs recorded on the rows) and goes on only if the line key is not there. Still in the sheet → 409 "Dòng còn nằm trong sheet của xưởng…": tell the supplier, take the row out, save again. Sheet unreadable, channel off or recorded tab gone → 409, never read as "not there". On success, in the transaction of the size change: the rows become `DECLINED`, the line's export mark goes (legacy marks of its siblings are written first), the order's hand-off marks go only when no sibling was sent, and the task gets SYSTEM `Dòng không còn trong sheet xưởng (…)`. A hand-off older than that release no longer locks the line, so a wrong pick can be corrected. Then: new files, approve, "Ghi sheet" writes it as a new row. Order of work: reopen (`Khách yêu cầu sửa`), move REJECTED → DOING at once (cancels the Design Agent's queued fix job), PATCH, `replace` push with `statuses: ["DOING"]`. Tests: `tests/sheet-push.integration.test.ts` ("a size change on a line the sheet no longer holds").
- Tests: `tests/design-tasks-sync.integration.test.ts` ("a task a person reopened is never cancelled"), `tests/design-studio-line-reopen.integration.test.ts` ("a shipped order: …"), `tests/design-tasks.test.ts`, `tests/delivery-commit-push.integration.test.ts`.

## Trello cutover (2026-10-13, branch `feat/trello-cutover`)

What Design Studio needed before it can replace Trello. No schema change. Where this section disagrees with the older Design Studio sections above, this section is the current behaviour.

- **Supplier CSV links** (`src/lib/export-design-links.ts`, `src/lib/design-links.ts`). `OrderLine.designDriveLink` is stored as before (app path `/api/design-studio/file/<id>` for a LOCAL artwork, the Drive link for a Drive one). The export translates: a line whose stored link is a Studio link gets the newest artwork of every required slot (`requiredSlotsFor`) — Drive link, or `publicArtworkUrl` for a LOCAL file — joined with `" | "`. Sources: `line.designDriveLink` and `line.designLinks` (same joined value), `line.designArea:<areaName>` (one area, case-insensitive), `order.designDriveLink` (app path translated). Trello / library / manual links are exported as stored, also when the line happens to have Studio files. The export answers **400** (`orders`, `problems` in the body, nothing marked exported) when a LOCAL link is needed and `NEXT_PUBLIC_APP_URL` is unusable, when the line is not approved (task not DONE — the public route would 404), or when the linked file was removed. Links are resolved only for the design columns the template has. Template editor: "Link design — mọi vùng in" and "Link design — một vùng in" (area names suggested from the supplier's print templates).
- **Task sync** (`runDesignTaskSync` in `src/lib/design-task-sync.ts`). Scope: every `PENDING_DESIGN` / `DESIGN_REJECTED` order + every order with an open task + the newest 100. Nothing is pruned (`pruneUntouchedTasksOutside` is gone). `FULFILLED` orders (pipeline or Shopify fulfillment status) get no task and their open tasks are cancelled ("Đơn đã fulfilled — task tự huỷ"), like cancelled / refunded ones — never a task a person reopened (section "Reopened tasks are never auto-cancelled", 2026-11-20). Shopify refresh of missing line props: batches of 25, at most 100 orders a run, newest first; a scheduled run re-asks about an order only after 6 hours (in-process memo), the button ignores the memo. Summary keys: `orders`, `scope`, `created/cancelled/completed/reopened`, `refresh {needing, attempted, deferred, refreshed, notFound, otherStore, error}`, `errors`.
- **Automatic intake.** `initDesignTaskSyncScheduler` (`src/lib/design-task-sync-scheduler.ts`, registered in `src/instrumentation.ts` after the `DISABLE_SCHEDULERS` return) runs the sync every 15 minutes. Job lock `design-task-sync` (`runExclusive`) is shared with the "Đồng bộ task" button — the button answers 409 while a run is active. Last result: `AppSetting` `last_design_task_sync_result`; `GET /api/design-studio/tasks` returns it as `lastSync` ("Đồng bộ lần cuối" next to the button), also `GET /api/design-studio/tasks/sync`.
- **`trelloMode`** in `design.settings` (Design Studio → Settings → Trello, SUPERADMIN saves): `BOTH` (default) / `READ_ONLY` (order sync creates no card, existing cards are still read) / `OFF` (no card created; `POST /api/trello/sync` returns `{skipped: true, message}`, the card backfill and `design-diagnose` answer 400). The library "task row" (`upsertTaskEntry`) is still written in every mode.
- **Trello never overwrites Studio work.** `studioOwnedLines(orderId)` = lines with a non-removed `DesignArtwork`, or whose task is DOING / REVIEW / REJECTED / DONE and has a STATUS or REJECT event by a person. `POST /api/trello/sync` skips those lines (`studioLinesKept` in the response); a system-only move (factory reopen, done outside) does not protect a line. `syncDesignTasks` auto-completes a task from an outside link only while it is NEW / ASSIGNED and the line has no Studio file.
- **Checklist.** A mapped line without a template: "Template in" and "Artwork gốc" are `na`, the next step is the print file. The "Thêm template" link is shown to leaders only.
- **Task info.** THÔNG TIN shows "Thẻ Trello" (when the order has `trelloCardUrl`) and "Add-on của đơn" (`addOnSummaries` in `src/lib/order-classify.ts`, the same function the Trello card description uses). "Ghi chú CS" is editable: `PATCH /api/design-studio/tasks/[key] {designNote}` — `design_tasks` holders and admins (`canEditDesignNote`), logged as a NOTE event. It is `OrderLine.designNote`, the same text the PGprints push shows as the production note and the Mango/Jomall/Gỗ 3D sheet channels write to their "design note" column. Since 11/28/2026 it is a full-width strip under "Khách nhập" (clamped to 3 lines, "Xem hết" expands) with the hint "CS ghi cho designer · đi kèm dòng đơn sang xưởng". **Agent sessions must not write processing logs there** (an audit on 11/28 found 55 lines with 300–990-character agent logs set through the PATCH as Super Admin since 11/08 — template ids, NAS paths, QA verdicts — which would reach the factory sheet); that goes to `POST /api/design-studio/tasks/[key]/events` (Trao đổi & lịch sử). The CS note is only what the customer or CS wants the designer/factory to know.
- **Design library reuse** (`src/lib/studio-library.ts`). Studio DONE on a non-customized line (stored `customized` flag false and `isLineCustomized` false on its attributes) writes `SkuSupplierDesign` for SKU × supplier: `ready`, `source = 'STUDIO'`, link = Drive link or public URL, several areas joined with `" | "`. An existing row that matches (exact VARIANT or PARENT prefix) is updated, keeping `matchMode` / `designType` / `trelloCardId`. An unusable `NEXT_PUBLIC_APP_URL` skips the write and logs a SYSTEM event on the task; the approval stands. Not handled: reopening or a factory rejection does not un-ready the library row, and a public URL in the library stops working while its source task is not DONE.
- **Review bypass closed.** `PATCH /api/design-studio/lines/[lineId]` refuses `done` (400). It only edits the note, with the same permission as the task route.
- **Rollout.** Deploy, then keep `trelloMode = BOTH` until the in-flight cards are finished, switch to `READ_ONLY`, then `OFF`. The first sync after deploy creates tasks for every old `PENDING_DESIGN` / `DESIGN_REJECTED` order and cancels open tasks on fulfilled orders. `NEXT_PUBLIC_APP_URL` must be the public https domain on the server, or exports with LOCAL artwork fail and the library is not filled.

## Product profiles (2026-10-10)

- One `ProductProfile` per Shopify product (`storeId` + `shopifyProductId`): default supplier product, option overrides (`[{combo, supplierProductId}]`), print template, master artwork URL, layer map (`[{field, layer, font?, maxChars?, fit}]`). Edited at `/design-studio/products` (admins write, others read).
- `OrderLine.shopifyProductId` comes from the order sync; older lines get it when "Đồng bộ task" runs (it refetches lines missing custom attributes, image or product id from Shopify — 60-day token window).
- Supplier precedence: variant manual mapping > profile override > profile default > ProductBase rules. The size-sibling swap applies to profile defaults, not to overrides.
- Design precedence: profile template (only when its supplier prints the line, or the line has no supplier yet) > supplier-SKU template match; profile master > SkuDesign. Master artwork is link-only; upload is not built yet.
- Saving a profile re-resolves only lines of that product in orders not EXPORTED/FULFILLED/CANCELLED/REFUNDED, keeps the cost snapshot when supplier+SKU are unchanged, skips the cost step when supplier/overrides did not change, then re-syncs tasks.
- Status: NONE / NO_TEMPLATE / NO_MASTER / NO_LAYERS / READY. Observed fields (last 90 days, newest 200 lines) exclude non-printed keys (`Size`, "Yes or No" toggles — `src/lib/layer-fields.ts`).

## Design artwork on Google Drive (2026-10-10, upload and connection reworked 2026-10-13)

Where the 2026-10-13 section below disagrees with this one, the section below is the current behaviour.

- The designer uploads to the tool; the tool saves the file, pushes it to Drive in 8 MB resumable chunks, shares it "anyone with the link", records `driveFileId`/`driveWebViewLink`, then deletes the local copy. Folder: `Design Studio/<Store>/<YYYY-MM UTC>/<Order>/<TaskKey>/v<N>-<file>`.
- Drive not connected → the file stays on the server ("Server" badge). "Đẩy lên Drive" on a file retries by hand. A successful push also replaces the app URL on an already-approved line/order.
- Previews: images/PDF streamed from Drive through `/api/design-studio/file/<id>`; PSD/ZIP redirect to the Drive page. On approval the line's `designDriveLink` is the Drive link (what the supplier CSV exports).
- Connect once on `/setup` → "Google Drive (lưu artwork)" (SUPERADMIN):
  1. Google Cloud Console → new project → enable **Google Drive API**.
  2. OAuth consent screen: External, add scope `.../auth/drive.file` (plus `openid`, `email`), **Publish app** (In production) — `drive.file` is non-sensitive, so no verification and no 7-day token expiry.
  3. Credentials → OAuth client ID → Web application; redirect URIs `http://localhost:3002/api/auth/google/callback` and `https://pod.thecrafthousellc.com/api/auth/google/callback`.
  4. Paste Client ID/Secret on the Setup card, Save, then "Kết nối Google Drive" with the Google account that should own the files.
- `drive.file` limitation: the app only sees files it created — files dropped into Drive by hand are invisible to it; upload through the tool.
- Changing the Client ID clears the connection (reconnect).

## Drive connection by credential file, streamed upload, push queue (2026-10-13, branch `feat/trello-cutover`)

No schema change. New `AppSetting` keys: `google.drive.quota` (JSON `{limit, usage, checkedAt}`, `limit` null = unlimited), `google.drive.testFileId`, `last_drive_push_result`.

- **Connect with an existing credential** (`src/lib/google-drive-connect.ts`, `POST /api/setup/google-drive/connect-token`, SUPERADMIN). Body `{tokenJson}` (text of `google_drive_token.json`, the Google "authorized user" format) or `{clientId, clientSecret, refreshToken}`; an OAuth client file (`{installed|web: {...}}`) works with a separate `refreshToken`. Limit 16 KB. Before anything is stored the server exchanges the refresh token at Google's token endpoint (the file's `token_uri` is ignored), requires scope `drive.file` or `drive`, reads `about` (account + quota) and finds or creates the root folder "Design Studio". Errors are Vietnamese (`invalid_grant`, `invalid_client`, `unauthorized_client`, missing scope, what Drive answered). A desktop ("installed") client only works this way; the Google sign-in button needs a Web client. Both write the same settings, the last one wins.
- **`drive.file` and switching keys.** The app only sees files created by the same OAuth client. After connecting with a different client or account, artworks pushed earlier still open by their Drive link, but the in-tool preview of those files (streamed through the API) can fail; the connect response carries a `warning` when that applies.
- **Test file.** `POST /api/setup/google-drive/test` uploads a 1×1 PNG to the root folder, shares it anyone-reader and returns `{fileId, name, link}`; `DELETE` removes it (the id is kept in `google.drive.testFileId`, so the route can never delete an artwork). A failure returns `error` (wrapped) + `googleMessage` (verbatim).
- **Upload.** `PUT /api/design-studio/tasks/[key]/artwork?printArea=&fileName=` with the raw file as body. Streamed to `storage/tmp` with a running 200 MB cap, then hard-linked into the usual `design/<order>/<line>/<area>/v<N>-<file>` path (never in memory). The line is found by task key (`orderId` + `shopifyLineId`): `OrderLine.id` changes on every order sync, which is why uploads on a long-open task used to answer "Line not found". The path is excluded from the middleware matcher (Next 14.2 buffers the body for middleware); the route calls `requireApiAccess`. Types: png, jpg/jpeg, pdf, psd, zip, tif/tiff — by extension; a name with any other extension is refused whatever mime the browser sent. TIFF is treated like PSD/ZIP (no thumbnail, Drive page on click).
- The old multipart route `POST /api/design-studio/lines/[lineId]/artwork` still exists and still pushes inside the request; nothing in the UI calls it. It cannot recover from a stale line id (a deleted row id carries no order or line).
- **Background push.** The upload answers as soon as the file is stored (`storage: LOCAL`, "Server" badge). `enqueueDrivePush` (`src/lib/drive-push-queue.ts`) then pushes it; the task page re-reads the task a few times (4 s … 2 min) so the badge turns "Drive". AUTO renders use the same call. All queued pushes run on one in-process chain, so one 8 MB chunk is in memory at a time.
- **Queue.** `pushPendingArtworksToDrive({limit, force})`: non-removed `DesignArtwork` with `storage = LOCAL`, oldest first, one at a time. `pushArtworkToDrive` keeps its per-artwork in-process lock, so the queue, the per-upload push and the "Đẩy lên Drive" button never push the same file twice. A file whose push failed is skipped by scheduled runs for 30 min, doubling up to 6 h (in-process memo; `force` ignores it). A file missing on disk is counted as `missing` and skipped. Five failures in a row end the run (`too_many_failures`). A revoked token sets `google.drive.needsReconnect` and stops everything until reconnected.
- **After a push** the Drive link replaces: the app URL on the approved line and order; the public URL (`/api/public/artwork/<token>/…`) inside `SkuSupplierDesign.designLink` written by `studio-library.ts`; the same public URL on lines/orders that took their design from that library row.
- **Scheduler.** `initDrivePushScheduler` (`src/lib/drive-push-scheduler.ts`, registered after the `DISABLE_SCHEDULERS` return), cron `4-59/10 * * * *`, 20 files a run, only while connected and not `needsReconnect`. Lock `drive-push` (`runExclusive`), result in `last_drive_push_result`, quota snapshot refreshed in the same job.
- **Bulk push.** `POST /api/setup/google-drive/push-local` (ADMIN+, 202) starts a full forced run in the background, or queues one behind the run in flight; `GET` returns `{pending, running, queued, pushed, failed, missing, lastError, stopped, trigger, startedAt, finishedAt, uploadError}`.
- **Health banner.** `GET /api/design-studio/drive-health` → `{state, pending, quota, quotaWarning, canConnect, canPush}` from the database only (no Google call). The Design Tasks header shows: not connected (neutral, Setup link for SUPERADMIN), needs reconnect (error), quota above 90 % (warning), N files waiting (with "Đẩy ngay" for admins).
- **Not handled.** Background push failures are only visible through the banner count and the Setup card ("Lỗi gần nhất"); the designer gets no per-file warning. Locks and the back-off memo are per process (one PM2 instance). `pending` counts LOCAL rows, including ones whose file is missing on disk. `LibraryFile` (PSD/font) pushes are unchanged and not part of the queue.
- **Rollout.** nginx must allow 200 MB bodies on the new path (`client_max_body_size`) and should not buffer them to memory. After deploy: Setup → Google Drive → "Chọn file google_drive_token.json" → "Tạo file thử" and open the link in a private window → "Đẩy tất cả file còn trên server lên Drive".

## One task = one Drive folder (2026-10-14, branch `feat/task-folder`)

Where this section disagrees with the Design Studio / Drive sections above, this section is the current behaviour. Migration `20261013215236_task_folder` (three `ADD COLUMN` groups + the unique index swap, no table rebuild): `DesignArtwork.kind` (`PRINT` | `MOCKUP`, default `PRINT`), `DesignArtwork.drivePlace`, `DesignArtworkUpload.kind`, `DesignTask.driveFolderId` / `driveFolderUrl`; unique key is now `[orderId, shopifyLineId, kind, printArea, version]`. `SCHEMA_VERSION` `v67`.

- **Files of a task** (`src/lib/task-files.ts`, pure, shared by server and UI). A file is identified by `(kind, printArea)`; `printArea` is the "part". Any number of parts per task. The current file of a part = its newest non-removed version; older versions stay as history.
- **Upload** `PUT /api/design-studio/tasks/[key]/artwork?fileName=&kind=PRINT|MOCKUP[&printArea=]`. With `printArea` the file goes to that part as given (a template area, or "Thay file" on an existing part). Without it the part is the file name without extension (trimmed, max 60, `Artwork` when empty), matched case-insensitively to a template area first, then to a part the task already has. So `front.png` + `back.png` + `sleeve.png` are three files, a second `front.png` is v2 of `front` — and so is `front.psd` (same name, other extension). Mockups: PNG/JPG only; they live on disk under `…/<line>/_mockup/<part>/`.
- **Required files.** `requiredSlotsFor(template)` = the template's areas, `[]` without a template. A template task needs a print file for every area; a task without a template needs at least one print file (`printFilesReady`). `_print_files` areas of a no-template line are no longer required slots. Mockups never count. Messages: `Chưa có artwork cho: <areas>` / `Chưa có file in nào — upload ít nhất một file in`.
- **Rename** `PATCH /api/design-studio/tasks/[key]/parts {kind?, from, to}`: every version of the part (removed ones too) takes the new label; 409 when another part has that name (case-insensitive) or the task is DONE. The UI offers rename on extra parts and mockups, not on template areas.
- **Folder** (`src/lib/task-folder.ts`). `ensureTaskFolder`: path `Design Studio/<Store>/<YYYY-MM>/<Order>/<TaskKey>`, created at the first push of the task, shared anyone-reader once, then id + url are stored on `DesignTask` and reused (a later store rename does not move it). Files are no longer shared one by one (they inherit); a line without a task keeps the old behaviour (`v<N>-<file>`, file shared). Names in the folder: `<part>.<ext>`, mockups `MOCKUP_<part>.<ext>` (`driveFileName`; `\ / : * ? " < > |` become `_`). AUTO renders go to the same folder as `<area>.png`.
- **`drivePlace`**: `TASK` (in the folder under its current name), `OLD` (in `_old`), `STUCK` (Drive answered 404/403 — the app cannot move it), `null` (unknown: pushed before this change, renamed, or a move that failed). `tidyTaskFolder(orderId, shopifyLineId)` makes Drive match the task: current files → folder, superseded and removed files → `_old` as `v<N>_<name>` (created lazily), one run at a time per task. It runs before and after every push, after a delete and after a rename (`enqueueFolderTidy`). A superseded version still on the server is pushed straight into `_old`. Deleting the newest version brings the one before it back into the folder.
- **Reorganise** ("Sắp xếp lại thư mục"): `reorganiseTaskFolders` inside `pushPendingArtworksToDrive` visits tasks that have a Drive file with `drivePlace = null` — 20 tasks on a scheduled run, everything on the bulk button (which also retries `STUCK`). 404/403 → `STUCK` + one SYSTEM event on the task ("… — file giữ nguyên chỗ cũ"); other errors leave `null` for the next run. Summary/status gained `organized` and `stuck` (Setup card).
- **Design link.** `folderHoldsPrintFiles`: every current print file is `DRIVE` + `TASK` and no superseded/removed Drive file is outside `_old`. `updateLine(done:true)` stores the folder URL when that holds, else the single-file link of the first print file (template order, then by name) as before. `promoteFolderLink` (end of every tidy) turns app paths, Drive file links and public URLs of the task's files into the folder URL on the line, the order, `SkuSupplierDesign` and lines/orders that reused that row. `saveStudioDesignToLibrary` writes the folder URL when it holds. `isStudioLink` and the DONE "external link" check know the folder URL.
- **Export.** Stored link = task folder → `line.designDriveLink` / `line.designLinks` export it as is. Otherwise one link per print part, joined: template areas in template order, then the other parts by name (extra parts are now included). `line.designArea:<part>` = that part's own file. `line.mockupLink` = newest uploaded mockup (Drive link, or public URL — approved lines only, else 400), else `previewCdnUrl`, else `imageUrl`. Links are resolved per column kind (`ExportLinkNeeds`).
- **PGprints.** `fileUrls`: one public URL per print part in the same order; an extra part on a template line is a warning `EXTRA_FILE`; no print file at all is `NO_ARTWORK`. `mockupImages`: uploaded mockups (public URLs, newest first), else the preview/product image.
- **UI.** "File của task" card (was "Artwork theo panel"): folder link, print files, mockups, multi-file drop zones, per-file progress (`useArtworkUpload.uploadFiles`, sequential). The canvas takes several files at once; the "Mockup xưởng" pane has its own upload + drop zone and shows uploaded mockups first. Checklist: "File in" (no template: ≥ 1 print file), "Mockup xưởng" done with a mockup file or a preview/product image, optional — never "the next step".
- **Not handled.** No browser click-through yet. An upload on a DONE task is not refused (the old version leaves the folder at once). The folder is not renamed when the task key or store name changes. Locks are per process. A mockup still on the server does not hold the folder link back.
- **Rollout.** `npx prisma migrate deploy`, restart. The first scheduled runs move already-pushed files into place (they sit in the same folder path under `v<N>-…` names) and share each task folder; "Đẩy tất cả file lên Drive & sắp xếp lại thư mục" does it in one go.

## Export per line and per supplier (2026-10-14, branch `feat/line-export`)

Migration `20261014104355_line_export` (two `ADD COLUMN` + one index, no rebuild): `OrderLine.exportedAt`, `OrderLine.exportedToSupplierId` (plain column + index, like `resolvedSupplierId`). `SCHEMA_VERSION` `v68`. Order sync carries both by `shopifyLineId`.

- **Rules** (`src/lib/line-export.ts`, pure). Lines a supplier must receive = production lines (`isNonProductLine` false) with a resolved supplier. `markOrdersExported(orderIds, supplierId, at, handoff?, {lineIds?})` marks that supplier's unsent lines (the CSV route passes the lines that were in the file). The order turns `EXPORTED` (+ `exportedAt` / `exportedToSupplierId` = that supplier, + handoff when given) only when every such line is sent; until then it stays `READY_TO_PRODUCTION` and the order-level export fields are untouched — `Order.exportedAt` now means "fully sent at", no screen reads it otherwise.
- **Legacy.** An order with `exportedAt` and no line mark, not in `READY_TO_PRODUCTION` / `PENDING_DESIGN` / `DESIGN_REJECTED` / `PENDING_MAPPING`: lines of `exportedToSupplierId` count as sent; in an `EXPORTED` order the other suppliers' lines count as sent too (status quo). The first new mark on such an order writes those legacy marks first. `scripts/backfill-line-export.mjs` writes the same marks.
- **Export page.** Selection is by line supplier (`lineSupplierId`), no longer `defaultSupplierId`, so mixed orders reach every supplier. Sent lines are left out ("Bỏ qua N dòng đã xuất…") unless "Xuất lại cả dòng đã xuất" (`reExport`); re-sent lines keep their first export time. Preview per order: the supplier's lines (included / đã xuất / xuất lại), "Đã xuất 1/2 xưởng", "Đơn có 2 xưởng: Mangoshao (dòng 2) · Jomall (dòng 3)" (dòng = `linePosition`). Download answers `X-Export-Lines-Marked`, `X-Export-Orders-Completed`, `X-Export-Orders-Partial`.
- **Orders list.** A partly sent Ready order shows "Đã xuất 1/2 xưởng" (indigo) in the status select + one chip per supplier; the Ready tab shows "N đã xuất 1 phần" (`partiallyExported` in `/api/fulfillment/status-counts`; `EXPORTED` still counts only fully sent orders). Order detail has a "Xuất xưởng" column.
- **Hand-set status.** → `EXPORTED` marks every unsent line for its own supplier; `EXPORTED` → `READY_TO_PRODUCTION` clears every line mark (reopen for all suppliers). Re-approval after `DESIGN_REJECTED` clears every line mark (all tasks were reopened).
- **PGprints.** Push marks its lines at `pushedAt` (`prevExportJson.linesMarked`); the mixed-supplier block stays. Cancel unmarks lines with that supplier + `pushedAt`, except when the order was re-marked Exported since. Handoff "Hoàn tác" never touched exports and still does not. `reconcile-pushed-orders.mjs` marks the lines too.
- **Chuyển xưởng.** A partly sent order stays listed (it is still Ready); the card shows "Đã xuất 1/2 xưởng — còn chờ: Jomall" and "Đã xuất <xưởng>" on sent lines.
- **Not handled.** Profile re-resolve and order sync may re-map a sent line; it stays sent (to `exportedToSupplierId`). A hand-set reopen reopens every supplier — use `--reopen` for one order's other suppliers.
- **Rollout.** `npx prisma migrate deploy`, restart, then `DATABASE_URL=file:<db> node scripts/backfill-line-export.mjs` (dry run, read the "Cần kiểm tra" list), `--apply`, then for orders whose other-supplier lines were really never sent: `node scripts/backfill-line-export.mjs --apply --reopen LIT4628,LIT4528,…` and export those suppliers.

## An unmapped sibling holds no approved line (2026-11-18, branch `fix/handoff-key-line-pending-mapping`)

Owner 11/17/2026 (#LIT6467_3 at Jomall, DONE, invisible because LIT6467_2 had no supplier). Rule of 11/05: a finished line goes to its supplier without waiting for its siblings.
- `SEND_STATUSES` (`src/lib/line-export.ts`, used by `readyLines` and `pendingHandoffWhere`) = `READY_TO_PRODUCTION`, `PENDING_DESIGN`, `PENDING_MAPPING`. A `PENDING_MAPPING` order shows its mapped approved lines in their supplier's tab (count + card) and its unmapped lines in "Chưa map xưởng". `DESIGN_REJECTED` orders still wait whole.
- `markOrdersExported` with `lineIds` also marks lines of a `PENDING_MAPPING` order, and never sets `EXPORTED` while a product line has no supplier (`hasUnresolvedProductLine`): the order stays `PENDING_MAPPING` until the last line is mapped and sent.
- `isNonProductLine`: a custom item titled `Custom Name: <name>` with no SKU and no product type (added by an order edit, #LIT6451) is a fee line. This shifts LIT6451's key: the Jomall line `LIT6451_5` becomes `LIT6451_2` (the next sync moves its task, the Drive folder keeps the old name).
- **API pushes too (12/18/2026, deployed to prod 12/17 22:00 UTC):** `checkOrderForPush` (`supplier-push-core.ts`: Bondre, CatKissFish, ToAddit, Lenful, Printway, Printposs) reported an unmapped product line as error `UNMAPPED_LINE`, so the hub listed the order in the supplier tab (`pushBeside`, `csvRemainder`) while the preview and the bulk send ("Bị chặn") refused it: REMI1383, REMI1695, REMI1743, REMI1795 at Bondre. It is now a warning; the unmapped line is not sent and keeps the order out of Exported. `merchize-push.ts` and `pgprints-push.ts` have their own copy of the check and still block.
- **Upload before mapping = part named after the file.** A print uploaded while the line has no template takes its file name as the part (`Toll-Farms-Neon-Sign-50cm`), so once the line is mapped the push finds nothing in the template's `Print` / `Cut` slots (`NO_ARTWORK`, `PRINT_CUT_MISMATCH`). Fix by reopening the task and uploading the same file into the slots (the old part goes to `_old` by itself); a DONE task refuses a rename. Bondre neon (`YKLNHDGGP-*`) is sent as the whole Print + Cut sheet in BOTH slots, as Tùng uploads them.

## Customall typed text in Design Studio (2026-10-16, branch `feat/line-export`)

Customall-app orders (vendor `customall`) carry no readable text, only `_customallcustomid` + an 800×800 mockup in `_customall_print_file`; designers read names off the picture (#LIT4156: "IANETTA" read as L). Migration `20261016143942_order_line_customall_fields` adds `OrderLine.customallFieldsJson` (`null` = not read yet, `[]` = nothing typed); `SCHEMA_VERSION` `v69`. New deps `lz-string`, `jsonpack` (deploy needs `npm install`).

- **Source** (`src/lib/customall-fields.ts`). `order-info/<hex({customization_id})>` on apis-v2.customall.io gives `{artworkId: {template, layerId: value}}`; the field names come from the product's campaign (`hash/<shop>/<pid>` → `<shop>/<pid>/<hash>`, lz-string + jsonpack). Text layers → value, Option layers → option label, picture layers left out, values trimmed, a layer missing from today's campaign shows as `Layer <id>`.
- **When it is read.** Order sync (after `upsertOrderWithLines`), the 15-minute design-task sync (open tasks + 100 newest orders), opening a task / order workspace — each only for lines still `null`, at most once per 6 h per customization id when Customall fails (it answers 500 for an unknown id). "Nạp lại từ Shopify" reads every Customall line of the order again. The value survives re-sync like `designNote`.
- **Shown** as normal personalization rows (task table, review, handoff) with a "Customall" pill; a line not read yet says so instead of "Khách không nhập gì" and the checklist asks for a reload.

## Customer Service agent (2026-10-23, branch `feat/cs-agent`)

Spec: `docs/superpowers/specs/2026-10-23-customer-service-agent-design.md`. Freshdesk (`litzzy.freshdesk.com`, Litzzy only) → `CsTicket`/`CsMessage` → Claude analysis (`CsAnalysis`) → Freshdesk write-back, Telegram, optional auto-reply. Pages `/cs`, `/cs/[id]`, `/cs/cases`, `/cs/settings`; permission `cs` (ADMIN + SUPPORT by default; existing users need it added in Setup → Users).

- **Settings** live in AppSetting `cs.settings` (JSON, `src/lib/cs/settings.ts`) + secrets `cs.freshdeskApiKey` / `cs.anthropicApiKey` / `cs.kieApiKey` (env fallbacks `FRESHDESK_API_KEY`, `ANTHROPIC_API_KEY`, `KIE_API_KEY`). `llmProvider` picks the provider: `kie` (default) or `anthropic`. `llmFor(provider, model, key)` routes by model id: `claude-*` → Anthropic Messages protocol (`https://api.kie.ai/claude` on Kie, bearer token; `claudeLlm`), anything else on Kie → OpenAI Responses protocol `POST https://api.kie.ai/openai/v1/responses` with `text.format` json_schema strict (`src/lib/llm/kie-responses.ts`; non-stream JSON, SSE also parsed). Model names are normalised (`GPT 6.1 Sol` → `gpt-6.1-sol`). 2026-10-24 on prod: the owner's Kie key runs `gpt-6.1-sol` fine; Claude on Kie answers 401 (opus) / internal error (sonnet). No key for the selected provider = sync only, no analysis, nothing written to Freshdesk. 2026-10-24: the owner's Kie key answered 401 "not authorized to use this model" for every chat model (images work) — chat access must be enabled on the key at kie.ai/api-key; structured output (`output_config.format`) through Kie is still unverified, "Test kết nối" in Cài đặt CS is the check.
- **Loop** (`src/lib/cs/scheduler.ts`): every 2 min `runAgentCycle` = `syncTickets` (cursor `syncUpdatedSince`, first run 7 days back) → for each ticket with new customer text: `analyzeTicket` → Telegram (`notifyLevels`) → Freshdesk priority/tags (`em-*`)/`cf_order_id`/private note (only when summary+proposal+urgency changed, hash in `lastNoteHash`) → `autoReply` only when the policy gate (`src/lib/cs/policy.ts`) allows. Daily digest 09:00. Manual: "Đồng bộ ngay" (`POST /api/cs/sync`), "Phân tích lại" per ticket.
- **Freshdesk budget**: the plan allows ~40 req/min, the client stops at 25 per cycle (`FreshdeskBudgetExceeded` → `CsAgentRun.partial`, cursor advances to the last fully processed ticket, the rest come next cycle). Conversations are fetched before the ticket row is marked updated, so a failure never leaves a ticket without its thread. Freddy shadow agents `158024416092/3` are skipped; the human agent is `158024049112`.
- **Urgency** = max(model, rules in `src/lib/cs/triage.ts`): address change / cancel before factory handoff → URGENT; defects, wrong/missing items, refund asks, dispute threats → HIGH; +1 level after 24 h unanswered. Factory state comes from the local `Order` (`supplierHandoffAt`, `pipelineStatus`, `SupplierOrderPush`, `Shipment`).
- **Auto-reply gate**: enabled + category allowed (default `ORDER_STATUS` only) + customer's first message + no reply yet + order matched (EXACT or single BY_EMAIL) + sentiment not ANGRY/DISPUTE_THREAT + no refund/address/cancel wording + tracking or within production+shipping window + daily cap + (non-baseline category needs an active `CsCase`). Kill switch in settings. Replies go out from the support agent, status → 6, tag `em-auto-replied`.
- **Case library** (`CsCase`): the prompt lists active cases with ids; the model cites `citedCaseIds`. "Lưu thành case mẫu" after a staff reply creates an inactive `PROMOTED` draft to edit in `/cs/cases`.
- **Rollout**: deploy with poll on, auto-reply off; review a week of summaries; then enable `ORDER_STATUS` auto-reply; fill the library before widening. Tests: `tests/cs-*.test.ts` (fixtures in `tests/fixtures/cs`, anonymised copies of real tickets 119/194/195).
- **Deployed 2026-10-24** (main `4448672`). Prod gotcha: `prisma migrate deploy` on the VPS fails with "database is locked" while pm2 runs the app — `pm2 stop podmanager` → migrate → `pm2 start podmanager --update-env`. Existing users got `cs` via `scripts/backfill-cs-permission.mjs --apply` (3 users). Keys live in the VPS `.env` (FRESHDESK_API_KEY/FRESHDESK_DOMAIN/KIE_API_KEY). Analysis stays idle until the Kie key is allowed to use chat models.

- **Large inbox outage (11/29–12/04/2026, fixed 68487ca):** the cycle bound every open ticket id into `id in/notIn`, so past ~999 open tickets each run died on SQLite's parameter limit after sync: no analysis, no detailed Telegram alert, no reading of verification replies (3,500+ failed runs). Targets are now paged by the open filter (`takeTargets` in `agent.ts`); never pass an open-ticket id list into a query. `remindOverdue` (24 h) lists 10 tickets per message with order, customer, subject, category, wait and summary. `src/lib/cs/health.ts` `alertOnFailures` sends Telegram at 5 failed runs in a row, then daily, and once on recovery.

## 1★ review outreach (2026-11-08, branch `feat/cs-reviews`, deployed `18edcd8`)

Spec: `docs/superpowers/specs/2026-11-08-cs-one-star-review-flow-design.md`. Every 3 h (`'15 */3 * * *'`, `runReviewCycle` in `src/lib/cs/scheduler.ts`, needs the Judge.me token + Freshdesk key): `syncReviews` (Judge.me rating=1 into `CsReview`) → `processReviews` → `followUpRatings` (logs a rating change on the task).

- **Token**: settings card "Review 1★ (Judge.me)" (`cs.judgemeApiToken`, env `JUDGEME_API_TOKEN` fallback), shop domain `caramiaus-store.myshopify.com`, switch `reviewOutreachEnabled` (default OFF; kill switch also stops sends).
- **Match** (`matchReview`): exact reviewer email on an order placed before the review, then product gid or SKU parent code from the title; Shipping protection → the real product of the latest order.
- **Park, never email** (status PARKED + `REVIEW_RECOVERY` task on `/cs/tasks`): no confident order, a Freshdesk or local ticket from that email in the last 90 days, a refunded order, a reviewer name that fits no name on the order ("Anonymous" passes). The owner decides those.
- **Draft** (`review-recovery-prompt.ts`): case table (NOT_RECEIVED, NOT_AS_PICTURED, WRONG_ITEM, PERSONALIZATION, QUALITY, OTHER) × order state; one question, no remedy. `guardDraft` blocks subject/body that names stars/rating, asks to change/remove the review, offers refund/replacement/discount…, or never says we saw their review → BLOCKED (CS writes by hand).
- **Send** only with the switch on, and only after re-checking: task still open, review still 1★ and visible, no new ticket/refund. Outbound email tag `em-review-1star`; replies on that ticket get a prompt line forbidding any mention of the score. 3 failures on one review → ERROR (others keep going).

## CS insights & staff performance (2026-10-24, branch `feat/cs-insights`)

Spec: `docs/superpowers/specs/2026-10-24-cs-insights-performance-design.md`. Two more LLM passes ride on the 2-min cycle, after triage, each ≤5 tickets per cycle and all under the daily cap `cs.settings.llmDailyCallCap` (500; counter in AppSetting `cs.llmCalls.<VN date>`, `src/lib/llm/cap.ts`). `Llm.complete()` (`src/lib/llm/types.ts`) is the one structured call every pass uses.

- **Root cause** (`src/lib/cs/root-cause.ts`): problem categories only, needs a matched order; input = thread + `buildOrderTimeline()` (`src/lib/cs/timeline.ts`: design → hand-off (`supplierHandoffAt` ?? live push ?? `exportedAt`) → first scan → last scan, gaps with budgets design 2 d / handoff 2 d / production `productionDays` / transit `shippingDays` / stalled 7 d). Orders without a DesignTask are `legacy` (no LATE_DESIGN/LATE_HANDOFF possible). Result on `CsAnalysis.rootCause*` + `issueType`; staff override on `CsTicket.rootCauseStageOverride/Note/ById` (PATCH `/api/cs/tickets/[id]/root-cause`). ORDER_STATUS tickets whose timeline is not late are stamped `rootCauseAt` with no stage so they stop occupying a slot.
- **Reply review** (`src/lib/cs/review.ts`): due when the ticket is closed, quiet 48 h, or has a reply newer than `reviewedAt`; grades every STAFF (source ≠ DRAFT_UNCHANGED) and AGENT public reply into `CsReplyReview` (rubric in `review-prompt.ts`, `TOO_SLOW` added by code at >24 h) and tags every customer message's `sentiment`. `CsMessage.source` is set by the reply route (`replySource()`: unchanged draft / edited / own) and is `AGENT` for auto-replies.
- **Metrics** (`src/lib/cs/performance.ts`): first/next response (Freshdesk `stats.first_responded_at` when present), replies per ticket, premature closes (`reopenCount`: `stats.reopened_at` advancing or a customer message after `closedAt`), sentiment before/after each reply; staff vs agent (agent = AGENT + unchanged drafts). Week = Monday Asia/Ho_Chi_Minh.
- **Write-up** (`src/lib/cs/report.ts`): `generateReport()` on demand (`POST /api/cs/performance/report`) and Monday 08:00 for last week (`cs.settings.weeklyReport`), Telegram 5-line summary.
- **Backfill** (`src/lib/cs/backfill.ts`, button in Cài đặt CS, superadmin): runs **in the background** (`runBackfillUntilDone`, 20 tickets per batch until remaining = 0 or the daily cap; the page polls `GET /api/cs/review/backfill` for `running`/`remaining`) because one batch takes minutes and nginx cuts a synchronous request at 60 s. Candidates = closed tickets with a public reply that are not reviewed OR have no analysis, oldest first; closed tickets without an analysis get one combined call (triage + root cause + review) and **never** a Freshdesk write-back or alert.
- Pages `/cs/insights` (stage/issue/week/product/supplier + CSV via `format=csv`) and `/cs/performance`; sidebar "Thống kê lỗi", "Đánh giá CS". Charts are plain SVG/CSS (`src/components/cs/Bars.tsx`).
- Sync now requests `include=requester,description,stats` (same request count).
- **Order lines carry the personalisation text** (2026-10-25): `personalizationOf(line)` in `order-context.ts` joins the visible checkout properties (`customAttributesJson` keys not starting with `_`), `customallFieldsJson` fields and `designNote` into `Custom Name: Maree; Custom Number: 35` (values with stray spaces are JSON-quoted so staff see them; falls back to the cm1 `_design` payload texts). The prompt shows it as `[personalised: …]` and tells the model to quote it exactly, never guess.
- **After-hours mode** (`src/lib/cs/hours.ts`, settings `afterHoursAutoReply` / `businessHoursStart` 8 / `businessHoursEnd` 17 / `weekendIsAfterHours` / `afterHoursCategories`, all in Cài đặt CS → "Trực ngoài giờ", switch OFF by default): outside 08:00–17:00 Asia/Ho_Chi_Minh (and weekends) the agent answers waiting customers itself. `effectiveMode(now, settings)` picks the gate branch in `policy.ts` and the "# Mode: AFTER_HOURS" block in the prompt (the system prompt's "## After-hours mode" rules: carrier contact when there is no tracking, address noted + staff applies, 24-hour confirmation). After-hours gate: category in the list, a customer message waiting, order found (except PRODUCT_QUESTION), not DISPUTE_THREAT, no open directive, ≤2 agent replies per ticket per 24h, daily cap; the model's `autoReplyEligible` is the last word. A reply that still needs staff (`needsHuman`) sets Freshdesk status 3 Pending, keeps the ticket in the needs-human queue, tags `em-after-hours` and sends the 🌙 Telegram alert (`afterHoursText`). The mode is part of the input hash, and each night cycle re-analyses up to 10 waiting tickets whose last analysis was made in business mode (`waitingForAfterHours`). Business hours are unchanged.
- **Agent offer limits (11/03/2026, owner):** in every mode the agent may not offer or list a resend, remake, replacement, refund, partial refund, credit or discount unless an admin directive or a library case whose conditions the order data confirm names that offer. Otherwise the email says "I'm checking with my supervisor" and promises an answer within 24 hours, and the recommendation goes in `proposal` with `needsHuman`. A parcel in transit gets the "Late or stalled parcels" reply: customs named only as a possibility, plus asking whether the customer can wait. Replaces the after-hours "options before refund" rule.
- **Two agent replies per ticket, then a person (11/06/2026, owner, from #LIT5025):** the gate allows at most 2 agent emails per ticket over its whole life (`AGENT_TICKET_CAP`, replacing the 2-per-24h after-hours cap). When the customer asks for a real person or calls out the AI, the model sets `humanRequested`; the agent sends one short handoff (a member of the team replies personally within 24 hours), the ticket gets the Freshdesk tag `em-human-only` and the 👤 Telegram alert, and the gate never lets the agent answer that ticket again. `tagsFor` now keeps `em-auto-replied`, `em-after-hours` and `em-human-only` (it used to drop `em-after-hours` on the next write-back).
- **CS Task board + read check (11/07/2026, owner):** `/cs/tasks` is a board (Mới / Đang xử lý / Chờ phản hồi / Xong 7 ngày) of jobs a ticket needs from someone else. Models `CsTask` (type, dept FULFILLMENT/DESIGN/CS, priority 1 third-party · 2 money · 3 other, status, detail, amount, dueAt +24h) and `CsTaskEvent` (thread: CREATED, STATUS from→to + note, COMMENT, AGENT, DEPT, AMOUNT); migration `20261107120000_cs_tasks_and_read`, SCHEMA_VERSION v88. The model returns `tasks: [{type, detail, amount}]` and `applyAgentTasks` keeps one open task per ticket+type (a repeat is ignored, a changed detail is logged). Types: SIZE_CHANGE, ADDRESS_CHANGE, PERSONALIZATION_CHANGE, CANCEL_ORDER, RESEND, CARRIER_CHECK, SUPPLIER_ERROR (prio 1; SUPPLIER_ERROR = our order data/print file were right but the factory made it wrong, notify and claim from the supplier, added 11/07 from #LIT5462), REFUND, DISCOUNT_CODE (prio 2), OTHER. A REFUND cannot go DONE without the agreed amount (#LIT4283: CS agreed a refund and nobody knew how much). Read check: `CsTicket.staffReadAt/ById/ByName` + `lastAgentAt`; `needsRead` = open ticket whose last customer message or agent email is newer than the last read; button "Tôi đã đọc ticket này" at the bottom of the conversation, tab "Chưa đọc" on /cs, a staff reply sent from the tool counts as a read. Access rides on the `cs` permission.
- **Work Saturdays (11/07/2026, owner):** CS works every other Saturday. Setting `workSaturdayAnchor` (any working Saturday, YYYY-MM-DD; Cài đặt CS → Trực ngoài giờ) makes that Saturday and every 14th day from it a normal work day (business hours 08–19 on prod); other Saturdays and every Sunday stay after-hours. Prod anchor 2026-11-07.
- **Xác minh custom (11/08/2026, owner):** `src/lib/cs/custom-verify.ts`. Every agent cycle (also without a model) `openCustomVerifications` scans orders placed in the last 21 days, not exported, whose design task is NEW/ASSIGNED/DOING/REJECTED/REVIEW, and opens a VERIFY_CUSTOM board task (prio 1, CS, `CsTask.designTaskKey`, migration `20261108090000_cs_task_design_key`, SCHEMA_VERSION v89) when `customGap` finds NAME_MISSING (a /custom name/ switch = Yes but no typed name/text/personalisation field). CUSTOM_MISSING (an empty line while ≥3 of the last 10 lines of the same SKU parent are personalised, the Shop app case) is only used to word the email: a dry run on prod 11/08 found ~45 false hits (optional names leave lines empty too), so Shop app orders wait for the order sync to store the sales channel. The design task goes to ASK_CUSTOMER (prevStatus kept, ASK event) unless it is already in REVIEW. Design tasks a designer put on Hỏi khách also get a VERIFY_CUSTOM task carrying the question. In the board drawer CS presses "Soạn email xác minh" (GET/POST `/api/cs/tasks/[id]/verify-email`, Freshdesk outbound with setting `outboundEmailConfigId` 158000294295, tag em-verify-custom) and the task moves to WAITING. Closing it as Xong needs the customer's answer: it is appended to OrderLine.designNote ("Ghi chú CS" in Design Studio) and the design task returns to its previous status.
- **Shop App auto-verify (11/08/2026, owner: "Đơn shop app từ giờ tự động xác minh custom"):** the order sync stores `Order.salesChannel` (Shopify `app.name`, else `sourceName`; Shop app = 'Shop' / '3890849'; migration `20261108120000_order_sales_channel`, SCHEMA_VERSION v90). `shopAppGap`: a Shop app line with no personalisation of a product that is personalisable (a recent sibling line carries personalisation, or the title says Personalized/Custom) asks for the sibling fields (names optional, free). Shop app gaps also hold a design task in REVIEW. `sendShopAppVerifications` (each agent cycle, setting `autoVerifyShopApp`, off under the kill switch) emails each customer once for all their NEW Shop app VERIFY_CUSTOM lines (tags em-verify-custom + em-shop-app) and moves them to WAITING; a line whose order already has an open non-verify ticket is left to CS with a note. Web orders (NAME_MISSING) are never emailed by themselves. Setting `shopAppVerifyFrom` (Vietnam day; prod 2026-11-08, owner: only orders from today so customers whose order is already in production are not asked) limits both the Shop app task and the email to orders placed from that day. Replies: the model fills `customAnswers` [{orderNumber, answer exactly as typed, clear}]; `applyCustomAnswers` closes the only open VERIFY_CUSTOM of that order (designNote + design released) when clear, otherwise notes it once for CS. The Shopify order itself is never changed.
- **Admin directives** (`CsDirective`, `src/lib/cs/directives.ts`): an ADMIN/SUPERADMIN writes how a ticket is to be handled on the ticket page (`POST /api/cs/tickets/[id]/directives`); it is mirrored as a Freshdesk private note "Chỉ đạo admin (name)", included in the triage prompt as "# Admin directives" (overrides the case library, needsHuman stays true, no auto-reply), its id is part of the analysis input hash, and the ticket is re-analysed immediately so the draft follows it. Staff mark it "Đã xử lý" (`PATCH /api/cs/directives/[id]`); resolved directives drop out of the prompt.
- Tests: `tests/cs-timeline*`, `cs-root-cause*`, `cs-performance*`, `cs-review*`, `cs-backfill*`, `cs-report*`, `cs-insights*`, `cs-llm-complete`, `cs-llm-cap`.

## Scale sản phẩm tool — per-view flow (2026-11-06, replaces the single-blank flow described below)

- **Why:** one-shot generation on a two-view blank let the model decide which artwork went on which view (two back views of the cloak came out with different designs) and left bare lining where the blank showed it. Owner asked for: generate each view on its own, then join.
- **Views** (`ScaleTargetView`, migration `20261106180000_scale_views`): a target has ordered views, each with `side` (`front`|`back`), its own blank (`storage/scale/views/<viewId>/blank.ext`), description and unprinted parts. A target is ready when it is on and every view is complete. `ScaleTarget.blankFile/blankDescription/unprintedParts/candidate*` are legacy columns, no longer read; "Tạo phôi từ ảnh" was removed.
- **Job** (`src/lib/scale/jobs.ts`, `ScaleJob.viewsJson`): design read once (texts now carry `side`), then one Kie task per view with `buildViewPrompt` (front view = front art + front/sleeve texts only, back view likewise, "printed edge to edge" sentence). A later view of the same side as an earlier one waits (`waiting`) and is generated from the finished first view with `buildMatchPrompt`, so both show the same design. Parts are saved as `part-<n>.ext`, then `composeViews` (`compose.ts`, sharp) joins them side by side on a white square → `out.jpg`. One failed view fails the job (`<label>: <message>`). Refresh is serialised per job in-process so a waiting view is not started twice.
- **Shape:** views are generated at `scale.settings.viewAspect` (default `2:3`); blanks are portrait too. Cost = 10 credits per view with GPT Image 2.5.
- **Never exposed:** prompt, design JSON, per-view task ids and result URLs (`scaleJobView`); the job card shows only `x/y góc` progress. Owner 11/06: "tôi không lộ prompt".
- **Blanks on prod (11/06):** 14 targets × 2 views (`sv_<sku>_<n>`), made with Kie from the approved blanks; the cloak has two back views (arms spread, hood up) after the viking site photos. Sources and payload: `reports/scale-blanks/_views_final/` (untracked).

## Scale sản phẩm tool (2026-11-06, branch `feat/scale-product-tool`)

- **What it does:** `/tools/scale` moves the printed design of an uploaded product image onto another product. Two reference images go to Kie in this order: IMAGE 1 = source, IMAGE 2 = the target's plain-grey blank on white. The output follows the blank's composition; only the fabric print comes from the source.
- **Prompt = three parts** (`src/lib/scale/prompt.ts`): fixed frame (wording from the hand-made run in `D:\LZ POD ECOM\ads\mockups\star-wars-fleece-zip-hoodie\convert.py`), the target's `blankDescription` + `unprintedParts` (stored per `ScaleTarget`), and a design description written per job by a vision model (`DesignSchema`: sourceGarment, base, front, back|null, sleeves, otherParts, texts[]). No back view in the source → "continues the same base pattern", never an invented back.
- **Two keys** (`src/lib/scale/settings.ts` `loadScaleDeps`): the vision step uses the CS agent's Kie key and model (read live from CS settings unless `scale.settings.visionModel` is set) through `https://api.kie.ai/openai/v1/responses` with `input_image` data URLs (`src/lib/scale/vision.ts`; probed 11/06: works with `gpt-6.1-sol`, ~7 s, 0.19 credits). The image step uses the Creative key (`getCreativeSecrets`). A refused model reads "Key Kie (Creative|CS) chưa được cấp quyền model <slug>".
- **Models** in AppSetting `scale.settings`: image `gpt-image-2-5-flare-image-to-image`, fallback `seedream/4.5-edit` with `allowFallback` **off** (the fallback only runs from the explicit "Thử model dự phòng" action and reuses the stored design description), resolution `2K`. Task input is built from the live Kie schema (`imageInput` in `targets.ts`): any enum containing `1:1` gets `1:1`.
- **Jobs** (`src/lib/scale/jobs.ts`, table `ScaleJob`): POST returns at once with status `describing`; the pipeline runs in-process un-awaited (vision → prompt → upload `scale-<jobId>-src.*` and `scale-<jobId>-blank.*` → createTask → `running`); the page polls `GET /api/tools/scale/jobs/[id]` every 3 s. A job stuck in `describing` for 5 min (process restart) fails with "Bị gián đoạn, bấm Tạo lại"; `running` follows the Creative rules (30-min give-up, poll errors keep it running, result downloaded to disk). Staff views carry no prompt/design; superadmin sees the prompt on the card.
- **Targets** (`src/lib/scale/targets.ts`, table `ScaleTarget`, 14 rows seeded inactive by migration `20261106120000_scale_tool`): selectable only when active + blank + description. Blank = upload, or "Tạo phôi từ ảnh" (one Kie call with `MAKE_BLANK_PROMPT`, candidate kept beside the target until accepted). "Gợi ý mô tả" drafts the description from the blank and saves nothing.
- **Files:** `storage/scale/targets/<id>/{blank,candidate}.ext`, `storage/scale/jobs/<id>/{src,out}.ext`, served by `/api/tools/scale/file/[kind]/[id]/[name]` (whitelist). Blanks are data: they are not in git and must be uploaded on prod after deploy.
- **Access:** rules in `API_ACCESS_RULES`; `jobs` and `targets` routes are outside the middleware matcher (image bodies) and call `requireApiAccess` themselves; target/settings writes also need superadmin. Delete a job = its creator or superadmin.
- **Rollout (owner's go-ahead):** deploy with `migrate deploy` (pm2 stopped), nginx `client_max_body_size` for `/api/tools/scale/`, tick `tools_scale` per user, upload the FEHOVN blank (`D:\LZ POD ECOM\ads\mockups\fleece-zip-hoodie-blank\fleece-zip-hoodie-blank_grey_v2_white.png`) and make the other 13.
- **Local test accounts** for this worktree's private `dev.db` are in its `.env.local` (`LOCAL_TEST_*`); they do not exist on prod.

## Creative tool (2026-10-24, branch `feat/creative-tool`)

Spec: `docs/superpowers/specs/2026-10-24-creative-tool-design.md`. Page `/tools/creative` (permission `tools_creative`, Admin default, sellers per user).

- **Keys** (`src/lib/creative/settings.ts`): Kie = AppSetting `creative.kieApiKey` (pasted on the page) → `cs.kieApiKey` → env `KIE_API_KEY`, the view reports which one is in use (`kieSource`); Replicate = AppSetting `creative.replicateApiToken` → env `REPLICATE_API_TOKEN`. Both are entered on the page's superadmin card; a blank input never wipes a saved key, `clearKieApiKey` drops the Creative-only Kie key. Kie authorises **per model per key** at kie.ai/api-key: a 401 "not authorized to use this model" on createTask means the key, not the code (validation errors come back first, so an empty-input probe does not prove access).
- **Models** (`GET /api/tools/creative/models`): Kie catalog `GET /api/v1/models` filtered to `Text to Image` / `Image to Image` / `Image Editing`, cached 10 min per key (`refresh=1` bypasses), `china` flag from vendor/slug markers in `src/lib/creative/kie.ts`. Replicate = `REPLICATE_MODELS` in `src/lib/creative/replicate.ts` + any `owner/name`.
- **Form from schema** (`src/lib/creative/schema-map.ts`): `formFromInputSchema(input, root)` → prompt field, first `*image*`/`input_url*` string-or-array field, every string enum as an option; `buildInput()` fills required enums with `default ?? enum[0]`, sends the first url only to single-image fields, throws `NO_IMAGE_FIELD` → 400 "Model này không nhận ảnh tham chiếu". Replicate schemas use `allOf: [{$ref}]` for enums; the mapper flattens them.
- **Jobs** (`src/lib/creative/jobs.ts`, table `CreativeJob`): ref images saved to `storage/creative/<jobId>/ref-N.ext` then uploaded (Kie `kieai.redpandaai.co/api/file-base64-upload`, Replicate `POST /v1/files`); `GET /api/tools/creative/jobs/[id]` does one provider poll per call and on success downloads `resultUrls` to `out-N.ext` (Kie links die after 14 d). No cron: the page polls every 3 s per active job. Files served by `/api/tools/creative/file/[jobId]/[name]` (name whitelist `(ref|out)-N.(png|jpg|jpeg|webp)`).
- Limits: 4 images, 10 MB each, PNG/JPG/WEBP. The browser shrinks every image to ≤2048 px (JPEG q0.88 unless a small PNG) before sending; `/api/tools/creative/jobs` is excluded from the middleware matcher (Next 14 buffers bodies for middleware) and calls `requireApiAccess` itself; nginx needs `client_max_body_size 64m` on `/api/tools/creative/`. A poll error keeps the job `running` with the message in `error`; a result-download error stores `resultUrls` and the next refresh retries; a job older than 30 min without a result is failed. Replicate predictions go through `POST /v1/predictions {version}` so community models work.
- Tests: `tests/creative-schema-map`, `creative-kie`, `creative-replicate`, `creative-jobs.integration` (fake providers, temp `DESIGN_STORAGE_DIR`).

## NAZA: sheet channel, tracking from its sheet, dropship per variant (12/04/2026)

Owner 12/04/2026: "Setup giúp tôi để gửi đơn và đồng bộ tracking của supplier Naza". Before this, staff typed NAZA rows into the sheet by hand and the tool knew none of them: 13 orders NAZA had shipped (several Delivered since 11/17) were still unfulfilled on Shopify.

- **Supplier:** NAZA, code `n`, id `cmw2x121r02emdzxa8mqo244u`. Ready-made goods (heated/long Grump robe, pixel curtain lights, Grumpy Bum tissue holder, Litzzy "Spot It! Junior Animals" card game, Reminiso Fairy mug) plus custom P-Nust crossbody bags (those carry a design).
- **Sheet:** `DeltaEcom x NAZA order`, `1o1cmNPKmHCJ840w9yvZv5ZWDXVWbOVaavKpFytxjZ98`, one tab `ORDER` (gid `1863968874`); owner of the file phuongtranminh13092002, link = anyone can view, `setads001@gmail.com` can edit (probed 12/04). Columns: A Date (`D/M/YYYY`), B **OrderNo**, C Carrier / D Order Status / E `Tracking ` (NAZA fills), F–M Customer Name, Country, Province (2-letter code), City, Address, Phone number, Email, ZIP, N TaxNumber / O TotalAmount (NAZA; a `TOTAL` row closes each batch), Q Variants, R Product Name, S NOTE, T Quantity, U Weight, W ProductLink, X SKU (NAZA's own code), Y ảnh mockup, Z Design.
- **Sending:** channel `scripts/data/sheet-channel-naza.json` (listed in Setup › Fulfill, switched on 12/04). Duyệt sản xuất › tab NAZA › "Ghi sheet". No day row and no anchor column: rows go under the last filled row, i.e. under the batch's TOTAL row; the tool never writes C–E, N–P, U, V. The duplicate check reads the key column by the header the channel writes `line.lineRef` to (`keyHeaders` in `src/lib/sheet-channel.ts`; it was fixed to "Order Number" before), so a row staff typed as `#REMI1504` marks that order ALREADY instead of writing it twice. New export sources: `order.shippingStateCode` (2-letter US/CA code from the order or its state name) and `line.supplierApiSku` (`SupplierProduct.apiSku`, the supplier's own code: NAZA's `yifu-shengdan0daidian`, `dengnoel-1616256`, `dengnoel-2424256`, `wanou-Grinch` sit on our rows as API SKU; the card game rows are named with NAZA's codes `tiehe-<variant>`). Staff must stop typing NAZA rows by hand.
- **Tracking:** Auto Fulfill source `NAZA` (the name must equal the supplier name: a sheet row fulfils only lines sent to that supplier), same 5-day gate, daily run 03:30. NAZA merges the tracking cell of a multi-line parcel (LIT8025_1/_2): the CSV export gives the number on the first row only, so the second line stays open and is fulfilled by hand with the same number. `cleanTracking` (`src/lib/fulfillment/parse-sheet.ts`) drops a leading `[tag]` from a tracking cell. (The Drive connector shows merged cells as `[merged] …`; that text is not in the sheet.)
- **Dropship per variant:** `ProductProfile.overrides[].dropship = true` marks only the variants that override maps as bought ready-made; the product flag still covers every variant. `isDropshipLine` (`src/lib/dropship.ts`): the product flag, else the first override whose combo matches (Ship to included) decides, as in the resolver. Order sync and `applyDropship` (now recomputes every line of the product from the profile) use it; Design Studio › Sản phẩm › Mapping has a "Dropship" box on each override row. Robe `c87f5fcee542743faa7855918~15444582891805`: Long Robe (Electric Heated) and Long Robe (No Heating) dropship → NAZA, Classic Robe printed at Mango WYSP. (On 12/03 someone switched the whole robe dropship on and off again within 5 hours; this replaces that.)
- **Done on prod 12/04 (deploys 2aa425e, ee9d750; DB backup `/root/db-backups/naza-setup-before-20261204-122502.db`):** NAZA rows `tiehe-Animals|Dobble HP|San francisco|Holidays|Halloween|Animal Basic` $11.94 and `FAIRY-MUG-JAR-SUNWHISPER` $15.65 (all-in prices from the sheet; NAZA's code for the mug is unknown); API SKU set on 6 older NAZA rows; card game (Litzzy 7652422942877) and Fairy mug (Reminiso 15450109215005) profiles dropship → NAZA (13 + 1 lines, tasks cancelled); robe overrides as above (open Long Robe lines REMI1151/1159/1307/1605/1620 → READY). Channel switched on; one send limited to the 20 orders staff had typed in marked 21 lines ALREADY and wrote nothing. NAZA added to Auto Fulfill. An Auto Fulfill batch fulfilled LIT5579_8 and LIT8025_1 (batch mode takes only rows written with a line key); the 14 orders typed as bare numbers (LIT6482, 7375, 7675, 7677, 8183, 8262, 8267, 8322, REMI1126, 1151, 1159, 1200, 1204, 1307) showed will_fulfill in the preview and are left to the daily 03:30 run. Still open: LIT8025_2 (merged tracking cell, fulfil by hand with WNBAA0538631348YQ), LIT8366 (5-day gate), LIT7353 / REMI1504 / REMI1605 (no tracking yet), and 4 lines never sent to NAZA waiting in Duyệt sản xuất › NAZA: REMI1150 (2 Mean One robes, ready since 11/05), REMI1620, LIT6927, LIT7335. Scripts and receipts: `D:\Ecom manager\ecom-api\naza_setup_20261204.py`, `naza_sheet_20261204.py`, `naza-*-receipt-20261204*.json`.

## Lenful API push (deployed 11/20/2026, main a91f59b; waits for the owner's key)
- Why: Lenful has no sheet channel and the CSV export has been locked since 11/05 (`supplier.csvExportOpen` unset), so Lenful lines could not be sent at all. Owner chose the API on 11/20/2026.
- Docs: `https://seller-v8.lenful.com/api-docs` is a Nuxt SPA; the contract is the OpenAPI file `https://seller-v8.lenful.com/openapi/seller-api.yaml` (v1.0.0, "Beta · rolling out", no sandbox: every call acts on the real account and wallet). Base `https://seller-v8.lenful.com/api/public/v1`, header `Authorization: Bearer lf_live_…`. Keys come from the account owner at Lenful Settings › API keys, shown once, with scopes: the tool needs `orders:read`, `orders:write`, `orders:cancel`, `products:read`, `stores:read`, `tracking:read`, `wallet:read`. Limits per seller: 300 reads / 20 writes a minute.
- Live answers seen 11/20 without a key: a 401 is the framework's own `{error:true, statusCode:401, statusMessage:"Server Error", message:"Missing API key"|"Invalid API key"}`, not the documented `{success, message, data}` envelope. Nothing was called with a real key yet, so every 2xx shape is from the docs only.
- Saving the key is the switch, as for Bondre/CatKissFish: Setup › Fulfill › Lenful (`LenfulSetupCard`, superadmin), AppSetting `lenful.apiKey`, optional `lenful.storeId` (from GET /stores; none = default store) and `lenful.shippingMethodCode` (a number from Lenful Orders › Import; none = Lenful default; SKU `apiShipClass` overrides). Without a key the lines stay on CSV. GET returns the key masked.
- Supplier: code match is case-insensitive and the active one wins. Prod has `lenful` (active, all 43 lines) and `Lenful` (inactive, 4 `TSHIRT2D-*` SKUs, no lines): the push picks `lenful`.
- Lenful SKU = `SupplierProduct.apiSku`, no fallback (none of the 14 prod SKUs has one yet; `LFCG343B-CLASSIC-BOX` etc. are the tool's own names). Setup › Lenful › Ghép SKU searches the catalog (`POST /products/list {q}` by each tool SKU, its prefix and product name, or a typed keyword) and lists variant SKUs with list price for `SupplierSkuMapTable`.
- `src/lib/lenful.ts` (client), `lenful-settings.ts`, `repos/lenful-push.ts`, routes `/api/fulfillment/lenful/{settings,settings/test,sku-map,orders/[id]/{preview,push,cancel,refresh}}`.
- Preview (read-only): finds each Lenful SKU in the catalog (product type, `print_positions`, variant `list_price`) and reads the wallet. Print parts map to positions by code/label (one position + one file = that position), the primary position first; Lenful charges every position after the first as an extra area. Mockup is required with files. A SKU Lenful lists as dropship is refused (it takes no files). The preview window shows "Tiền ước tính": catalog price × qty (shipping and extra areas not included) and the wallet balance.
- Push: `POST /orders` with the exact reviewed body. Lenful charges the wallet at once; a short wallet still creates the order `unpaid` and charges on top-up (counted in red on the Setup card). The tool never calls `/pay`. `external_order_id` = order number (`-R2` after a cancel) is Lenful's idempotency key per store: a 409 returns the existing order, which the tool links. 400/401/403/422/429 = nothing created → FAILED, same number reused. Timeout/5xx/unreadable = SENDING; Refresh reads `GET /orders?created_from=<VN day before the push>` and matches `external_order_id` (no filter for it exists); after 2 minutes with nothing found = FAILED. Stored: `supplierOrderCode` = Lenful code (LF-…), `supplierInternalId` = uuid, `totalCost` = `revenue_total`/100.
- Cancel: `POST /orders/{id}/cancel {reason}` refunds pending items to the wallet; items in production stay, and then the push stays CREATED with the message.
- Tracking: `GET /orders/{id}/trackings`, read when the order is past `pending` and not `cancel`; each item's `is_current` number goes on the line sent at the same position (or the item with the only matching SKU); one number for the whole order fits every line. Runs in `syncApiSupplierTracking` (nightly 03:30 +07 before Auto Fulfilled, and on Preview/Apply of `/fulfillment/auto-fulfill`).
- Not sent: product title, the internal CS note (`designNote`, warning `DESIGN_NOTE`), shopper email, `clone_design`, `label_url`.
- Tests: `tests/lenful-client.test.ts`, `tests/lenful-push.integration.test.ts` (fake Lenful, `test.db`).
- Still to do when the key is saved: Kiểm tra kết nối, Ghép SKU for the watch/cap/tee SKUs, confirm the watch's print position, and the owner approves the first real order (order number + estimated cost) before it is sent.

## CatKissFish API push (2026-11-18, deployed, key saved by the owner)
- Docs: `https://s.apifox.cn/bbffe897-e932-4ac6-9e47-30c7e0cf0633/llms.txt` (each page is a `.md` with OpenAPI). Live answers seen 11/18 differ from the docs: the token call returns `{code:200, msg:"ok", data:{client_token, expires_in, client_id}}` while every other call returns `code:0`; a bad token is `code:6007`; an unknown style is a bare `{"code":1000}`. The scarf's `products/detail` has color `white`, size `Unisize`, price 1315 and no `dimensions`. The design area is missing from `products/detail` but present in `products/auto/design/list`: the scarf has one, `fieldName` `1`. There is no API listing carriers: `shippingFeesMap` is null. USPS `90JFKFC` was refused for a US scarf (REMI1155: "The selected logistics ID does not support all required logistics channels", no order created). Setup can now send no `shippingId` ("CatKissFish tự chọn", stored `AUTO`); whether CKF accepts that is not known yet. First real order REMI1155 (11/18, id `2026111815361861484029`) went out with no `shippingId` and landed state 1 Unpaid. The create answers `data: ["<id>"]`; `order/list` returns our number in `shopOrderId` and the id in `id`; `order/detail` has **no `id` field** (the id is in `pyShopOrderId`). Amounts are cents: amount 1371 + logisticsPrice 1110 = payAmount 2481 ($24.81). An order with no tracking yet answers a bare `{"code":0}`. Not seen yet: a tracking number.
- Saving the key is the switch, as for Bondre: Setup › Fulfill › CatKissFish (`CatkissfishSetupCard`, superadmin), AppSetting `catkissfish.clientId` / `clientSecret`. Without it the lines stay on CSV, so deploying alone changes nothing. With it they go by API only (`KEYED_API_SUPPLIERS`). GET returns the id masked, never the secret or token. "Kiểm tra kết nối" asks for a fresh token and reads the styles; it creates nothing.
- `src/lib/catkissfish.ts` (client), `catkissfish-settings.ts` (token kept in `catkissfish.accessToken` until 10 minutes before expiry; a new one after a 401, code 10000 or a message about the token), `repos/catkissfish-push.ts`, routes `/api/fulfillment/catkissfish/{settings,settings/test,orders/[id]/{preview,push,cancel,refresh}}`. Sending uses the shared push window and `supplier-push-core`.
- **Style code:** `styleCodeOf`. Prod's scarf SKU has `apiSku` = the tool SKU, which counts as unset, so `CKF-KNIT-SCARF-35X193` falls back to `Scarf & Silk Scarf1-14` in code. A real `apiSku` wins.
- **Color and size come from the supplier SKU** (`white` / `Unisize`), matched to CatKissFish's spelling from `products/detail`. The Shopify variant on these lines is a design name (Coral Pink), never a blank.
- **Design areas:** none in `products/detail` = print on demand, one file with no `printableDesignArea`; one area takes the one file; otherwise by name. A print file off the template size is an error here (`SIZE_MISMATCH`), not the usual warning.
- **Carrier:** SKU `apiShipClass`, else Setup: US default USPS `90JFKFC`, outside the US no default, so those orders (2 CA/GB scarf lines on 11/18) stay blocked until one is picked.
- **No double order:** the create answers `data: {}` and the docs promise no duplicate check. So after reserving the push the tool looks up `platformOrderId`: found live = linked, no create; lookup failed = nothing sent, push FAILED. No clear answer to the create (timeout, 5xx, unreadable) leaves it SENDING; refresh decides, and after 2 minutes with nothing found it is FAILED.
- **Payment:** the tool never pays; there is no pay call in the client. Orders may stay "Chưa thanh toán" and are counted in red on the Setup card. Order amounts are not stored (`totalCost` stays null); P/L uses the SKU's cost: base 13.15 + `shippingByRegion.US` 11.66 = 24.81, which matches REMI1155's real total. CA and GB have no rate yet, so those lines count $0 shipping until a real figure is known.
- **Tracking:** `syncCatkissfishTracking` runs in `syncApiSupplierTracking` (nightly 03:30 before Auto Fulfilled, and on every Preview/Apply of `/fulfillment/auto-fulfill`). Live shape seen 11/20/2026: `order/query/order/tracking/number?id=` answers `data:[{logisticName:"燕文物流", logisticKey:"190012", logisticNumber:"UL729554915YP"}]` (Yanwen), and a bare `{code:0}` while there is none. CatKissFish gives the number while the order is still state 3 "Đang sản xuất" (20 of 22 in-production orders had one the day after payment), so `mayCarryTracking` reads it on every paid, open order (not state 1 unpaid, 6/9 closed, 8 refund requested); the earlier rule (state 4/5 only) would have written nothing until they flipped the state. `carrierNameOf` turns the Chinese carrier name into the Latin one (燕文 → Yanwen, 云途 → YunExpress, 递四方 → 4PX …) for `Shipment.carrier`. One number goes on every line the push carried; two pushes of one order (REMI1202 + REMI1202-R2) got the same number and merge into one fulfilment. Several numbers on one push are not shared out (push `error` says so). An order cancelled on their side is reported, and the Huỷ button then reopens it here.
- Sent: recipient name, address, phone, line key as `customSku` + `customerSku` (schema and sample disagree), files, mockup; email only outside the US. Not sent: product title, the internal CS note.
- **File links:** CatKissFish keeps our `/api/public/artwork/<token>/<name>` links (no copy on their OSS seen on REMI1155), and those stream the untouched original from Drive. CKF staff opened them 11/18 during app restarts and Drive read failures and got 502/404, then reported "The image link cannot be opened". The route now retries Drive twice and answers 503 + `Retry-After` instead of 404 for a passing failure; the 404s after a restart came from Next's on-disk fetch cache (`.next/cache/fetch-cache`, revalidate one year), which held a 6-day-old answer of Google's token endpoint plus about 2,500 Drive answers: a new process got that expired token and Drive said 401. Every Google call now passes `cache: 'no-store'`.
- Tests: `tests/catkissfish-client.test.ts`, `tests/catkissfish-push.integration.test.ts` (fake fetch, `test.db`).
- Order sessions: finished scarf lines go to the review queue as usual; sending stays the owner's "Sản xuất - API" button (skill `processing-litzzy-orders` §4).

## Printway API push (2026-11-05, branch `feat/printway-api`)
- Docs: `https://documenter.getpostman.com/view/25190860/2s9Y5WyPUk` (API v3). They show no sample answer for any endpoint, so the answer fields in `src/lib/printway.ts` come from the request samples and the webhook payload, and are unverified until a real token is used.
- Token (730 days) from Printway: Store › Connect APIs. Saved by the superadmin in `PrintwaySetupCard` (Setup › Fulfill) as AppSetting `printway.token`; GET routes never return it. Saving it is the switch from CSV to API; "Gỡ token" switches back. `PRINTWAY_API_URL` can point the tool at the test environment `https://uat.printway.work/api/v3`.
- `src/lib/repos/printway-push.ts`: preview → `POST /order/calculate-price` (creates nothing) → reserve → `POST /order/create-new-order` → mark exported → `POST /order/paid`. Owner 11/05/2026: one click creates and pays.
- Payment is never retried on no answer, and a refresh never pays: an order whose create answer was lost, or whose payment failed, stays CREATED with a note to pay on Printway. A 404 on `/order/paid` means the order is not saved yet, so that one is retried up to 4 times.
- `GET /order/detail` and `GET /order/list` show a JSON body on a GET in the docs; `fetch` cannot send that, so the tool sends `order_name` in the query. Check this first with a real token; if it fails, `/order/detail` needs `node:https`.
- `order_id` = order number without `#`, `-R2` after a cancel. `tiktok_order_type` from the docs sample is left out on purpose: a refusal would be loud and harmless, a wrong label would be silent.
- Phones go through `e164Phone` (the docs ask for E.164; 39 of 89 orders over 60 days were not). Dial codes known: US, CA, GB, AU, NZ, IE. Otherwise the phone is dropped with a warning.
- **Address rules Printway enforces (found 11/17/2026 on LIT4214, c509825 + c5a6ba7):** `shipping_address1` must be 5-40 characters. UK shoppers often type the house number alone on line 1 ("55" + "Southwark Park Road"), so `printwayAddressLines` joins a line 1 under 5 characters with line 2 and moves what passes 40 to line 2 at a word break (warning `ADDRESS_MERGED`; error `ADDRESS_LINE` when it still cannot fit). Orders outside the US need an email ("Email address required"), so they carry `shipping_email` = the shopper's email (error `ADDRESS_EMAIL` when missing); US orders still go without one. `calculate-price` does not check either rule — only `create-new-order` refuses.
- A line's only print part is `artwork_front` whatever its name; older files are named after the line (`LIT5789_1`). Check against the product detail that ornaments really take `artwork_front`.
- Added for both API suppliers: `KEYED_API_SUPPLIERS` in `supplier-handoff.ts`, `checkOrderForPush` / `loadOrderForPush` in `supplier-push-core.ts`, `SupplierSkuMapTable`, `productsWithSuggestions`, `syncApiSupplierTracking`. A new supplier adds a line to `KEYED_API_SUPPLIERS` and to `SYNCS`.

## Bondre API push (2026-11-05, branch `feat/bondre-api`)
- Docs: `https://bondre.vip/api/api/public/helpDetails/12/document` (Customer Open API v1.4.0). Its OpenAPI YAML and Markdown links return a 500, so response fields not shown in the page are read defensively and were not checked against a live answer.
- No API key: `POST /auth/token` with the website email and password gives a token of 1 to 90 days. Email and password are saved by the superadmin in `BondreSetupCard` (Setup › Fulfill) as AppSetting `bondre.email` / `bondre.password`; `bondreSession` keeps the token in `bondre.token` and logs in again when it is about to expire or on a 401. GET routes return neither.
- Saving the account is the switch: without one Bondre stays on its CSV route, so deploying alone changes nothing. There is no separate on/off setting.
- `src/lib/bondre.ts` (client) + `src/lib/repos/bondre-push.ts` (preview → `POST /orders/quote` → reserve → `POST /orders` with `autoSync: true`; cancel; refresh; `syncBondreTracking`). `src/lib/repos/supplier-push-core.ts` holds what API suppliers share (reserve, views, cancel revert, Shipment tracking, line files); Merchize moved onto it, PGprints did not.
- `merchantOrderCode` = order number without `#`. A number Bondre has seen stays taken: after a cancel, or after a failed sync (HTTP 422 with `syncStatus=FAILED`, the Preview is deleted so an ALL Sync on their site cannot turn it into an order, `previewId` kept in `supplierInternalId`), the next send is `-R2`. A refusal with no Preview (SKU 404/409) keeps the number.
- No answer, any 5xx, or `syncStatus=UNKNOWN` leaves the push SENDING. Refresh (or the tracking sync) decides: formal order found = CREATED; after 2 minutes with only a Preview or nothing = FAILED.
- `skuName` must match Bondre exactly, so `SupplierProduct.apiSku` has no fallback to the tool SKU: unmatched = `NO_API_SKU`. Setup › Fulfill › Ghép SKU reads `/skus` and suggests a match (`suggestSku`). Ship method = `apiShipClass` (Fast / Express / USPS, empty = Standard).
- Sent: recipient name, phone, address, SKU, quantity, design1-4, mockup1. Not sent: product title, shop domain, shopper email, the internal CS note (`designNote`, warning `DESIGN_NOTE`).
- Bondre prices in RMB, so `totalCost` / `shippingFee` stay null and P/L keeps the price table cost. Orders are created unpaid and the docs show no pay endpoint: payment happens on Bondre.
- Tracking: `syncBondreTracking` runs before every Auto Fulfill run, one order lookup + one detail per open push. `trackingNo` first, then `localTrackingNo`. A split order only gets tracking on lines whose SKU a package names (`packageForLine`).
- Local dev: `next dev <worktree>` started from another folder resolves `file:./dev.db` against the folder it was started from, so use an absolute `DATABASE_URL` in a worktree `.env`.

## Merchize API push (2026-10-27, branch `feat/merchize-push`)
- Credentials live in the server env only: `MERCHIZE_API_URL` (store bo-api, e.g. `https://bo-group-1-2.merchize.com/<store>/bo-api`) + `MERCHIZE_API_TOKEN` (the long-lived "Access API" JWT); optional `MERCHIZE_PRINTING_METHOD=DTG` (default DTF). No DB setting, no settings page.
- `src/lib/merchize.ts` (client) + `src/lib/repos/merchize-push.ts` (preview → reserve → `POST /order/external/orders` → `POST .../push`; cancel; refresh via `order-detail?external_number=`). Routes `/api/fulfillment/merchize/orders/[orderId]/{preview,push,cancel,refresh}`; the Design Studio handoff button opens the shared push modal (`PgprintsPushModal supplier="merchize"`) when every product line resolves to the `merchize` supplier.
- order_id = order number without `#` (`-R2` after a cancel), identifier = store handle (shop domain minus `.myshopify.com`). Item attributes come live from `/product/catalog` (value_code), print parts map to sides by name: Back/Sleeve/Hood, else Front ("Artwork" = front). Merchize answers "not found" as HTTP 200 `{success:false,"Order does not exist"}`.
- Merchize SKUs are one per colour × size: `scripts/import-merchize-catalog.mjs --sku 5000US --colors "..." --template "..." --size 4200x4800 --dpi 300 --areas Front [--apply]` writes `SupplierProduct` rows (sku = apiSku = variant SKU, variant2 = Color, baseCost = dtf_tier1, shippingByRegion from the catalogue) and the print template. `swapToSizeSibling` now swaps colour + size for colour-keyed supplier products, profile/base override pins included.
- Per-product mapping: `node scripts/merchize/run.cjs map-product-colours <storeId> <productGid> <parentSku> Style=Tshirt --colors=... [--apply]` (one override row per colour Merchize sells; colours it lacks keep the old mapping). Gildan 5000US print area = 4200×4800 @300 (14×16 in), read from Merchize's own PSD smart object.
- Quirk seen while testing: re-evaluating an order whose lines have no Shopify SKU moves PENDING_DESIGN → READY_TO_PRODUCTION (`recalculateMissingOrderLineCosts` counts design lines by `l.sku`). Handoff still waits for approved tasks.

## Design Library removed — 2026-12-14

The SKU-keyed Design Library sent LIT7072_1 (Sly) to the factory with the Huf files of LIT6953_1: one SKU covered several options. The shop owner had the whole feature removed; artwork is reused only from the local library (NAS).

- A line goes to a supplier only when its own Design Studio task is DONE and `designDriveLink` is its own: its task folder or a file uploaded to it (`isOwnDesignLink`, `src/lib/design-links.ts`). `isDesignOpen`, `isLineApproved` and the CSV export all enforce it.
- The 15-minute task sync takes another order's link off an unsent line (`dropForeignLink`, `src/lib/design-tasks.ts`). Trello sync only ties a card to its order; its Drive attachments no longer become a design.
- No mockup or print is attached by SKU. Do not bring that back.
- Tables `SkuSupplierDesign` / `SkuDesign` stay as an archive that no code reads; `DesignTask.fromLibrary` stays in the schema and is always written false.
- "Sản phẩm" and the AUTO / Làm tay label are a different feature (what the local library covers) and stay.
- Every deploy must keep these rules. On 12/14/2026 prod also ran uncommitted work of other sessions that is not on main: compare `/home/podmanager` with main before deploying main.
