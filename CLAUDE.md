# Ecom Manager — AI Agent Instructions

This file tells AI coding agents (Claude Code, Codex, etc.) how to work on this project correctly.

**Read these files first before making any changes:**
1. `SPEC.md` — architecture, DB schema, design tokens, API conventions
2. `PLAN.md` — what's done, what's next, known issues
3. `NOTES.md` — current state, active data, critical implementation quirks
4. `docs/superpowers/specs/` — active feature specs (in-progress designs). **Phase 13 Fulfillment & POD module is built** (PLAN.md, Phase 13.x DONE) — its design is `docs/superpowers/specs/2026-05-19-fulfillment-pod-design.md`; read it before touching any fulfillment/supplier/order code. Customer Service agent (Freshdesk + Claude): `docs/superpowers/specs/2026-10-23-customer-service-agent-design.md` — read before touching `src/lib/cs/*` or `/cs` pages. **Reopened tasks / ship lại (11/20/2026):** a task a person reopened is never auto-cancelled and a fulfilled order's line reopens as its ship-lại — NOTES.md "Reopened tasks are never auto-cancelled"; never reopen a task with SQL, use the line reopen route. Several shipments per line: spec `docs/superpowers/specs/2026-11-20-reship-tracking-design.md` (awaiting the owner). **Ship lại qua xưởng khác (since 11/28/2026, #LIT5958_1):** a line whose parcel left but never arrived moves to another supplier only through `POST /api/design-studio/tasks/<key>/move-supplier {supplierProductId, reason, reship: true}` (SUPERADMIN) followed by the line's `/reopen` with reason "Ship lại — hàng lỗi / thất lạc" — never SQL, never a product-profile override for one order; rules in NOTES.md "Move one unsent line". The new supplier's tracking still has to be added to the Shopify fulfillment by hand (spec §6 not built).
5. **NAZA = sheet channel (since 12/04/2026):** NAZA orders go out through Duyệt sản xuất › NAZA › "Ghi sheet" into its sheet (tab `ORDER`) and come back through Auto Fulfill source `NAZA`; nobody types NAZA rows by hand. Products bought ready-made in only some variants use the per-override `dropship` flag in the product profile (Grump robe: Long Robe dropship at NAZA, Classic Robe printed at Mango). NOTES.md "NAZA: sheet channel, tracking from its sheet, dropship per variant".
6. **Design Library removed (since 12/14/2026):** a line goes to a supplier only with files approved in its own Design Studio task (`isOwnDesignLink`). Never match a print or mockup by SKU and never read `SkuSupplierDesign` / `SkuDesign`. NOTES.md "Design Library removed".

---

## Absolute Rules

### Database / Prisma
- **Tests never touch `dev.db`.** `vitest` sets `DATABASE_URL=file:./test.db` and `tests/global-setup.ts` recreates it from migrations on every run. Integration tests must create their own fixtures.
- **NEVER add `url` to the `datasource db {}` block** in `prisma/schema.prisma` — this breaks Prisma v7. URL lives only in `prisma.config.ts`.
- **After ANY schema change**, run ALL of these in order:
  ```bash
  cd "C:/Users/TM PC/Desktop/Ecom manager/ecommanager-claude-ecommerce-cashflow-tool-XsLzh"
  npx prisma migrate dev --name <describe_change>
  npx prisma generate
  ```
  Then bump `SCHEMA_VERSION` in `src/lib/db.ts` (e.g. `'v4'` → `'v5'`), then restart the dev server.
- **Never import from `@/generated/prisma`** directly — always `@/generated/prisma/client`
- **Prisma singleton** is in `src/lib/db.ts` — use `import { prisma } from '@/lib/db'` everywhere

### Code Style
- All pages are `'use client'` React components (no RSC pages yet)
- Use Tailwind utility classes only — design tokens defined in `tailwind.config.ts`
- Use `material-symbols-outlined` for all icons: `<span className="material-symbols-outlined">icon_name</span>`
- No comments in code unless explaining a non-obvious constraint
- TypeScript: `any` is allowed (`@typescript-eslint/no-explicit-any` is disabled)

### UI / Design
- Follow the design token naming in `tailwind.config.ts` — e.g. `bg-primary`, `text-secondary`, `bg-surface-container-lowest`
- Card pattern: `bg-surface-container-lowest rounded-xl shadow-card border border-outline-variant/20`
- Section header pattern: `flex items-center gap-sm px-lg py-md border-b border-outline-variant/20`
- Buttons: primary action = `bg-secondary text-on-secondary px-lg py-sm rounded-lg text-label-md`
- Sidebar uses `Sidebar` component from `src/components/Sidebar.tsx` — import and render in every page

### Adding New Pages
Every new page must:
1. Have `'use client'` at top
2. Import and render `<Sidebar />`
3. Wrap content in `<div className="flex min-h-screen bg-surface"><Sidebar /><main className="ml-[280px] flex-1 p-xl">...</main></div>`
4. Be added to the nav structure in `src/components/Sidebar.tsx`

### Adding New API Routes
- Route file: `src/app/api/<feature>/<action>/route.ts`
- **Every `/api/*` path is denied by default for non-SUPERADMIN users.** Add a rule to `API_ACCESS_RULES` in `src/lib/api-access.ts` (feature permission list, `'ANY'`, or `'SUPERADMIN'`); the middleware enforces it. Routes that change secrets/tokens or delete data must ALSO call `requireSuperadmin(req)` from `src/lib/api-auth.ts` (DB-backed check).
- Never read Shopify/Meta/Trello/Apify tokens from cookies, headers or the request body — they live in the DB (`token-store.ts`, `AppSetting`) and GET routes return masked values only.
- Any URL the server fetches on behalf of a user must go through `assertSafeExternalUrl` (`src/lib/safe-url.ts`).
- Export named functions: `GET`, `POST`, `DELETE`, `PATCH`
- Always return `NextResponse.json(data)` or `NextResponse.json({ error: string }, { status: number })`
- Import prisma: `import { prisma } from '@/lib/db'`

### Multi-store rules
The tool runs several Shopify stores (Litzzy is the first store, Reminiso the second). Design: `docs/superpowers/specs/2026-11-05-multi-store-design.md`.
- Get a Shopify connection with `getStoreConnection(storeId)` (`src/lib/store-connections.ts`), never from `AppSetting shopify.connection.*`.
- Every `/api/*` route that reads orders or finance figures goes through `src/lib/store-scope.ts` (directly, or through `src/lib/order-scope.ts`, which builds on it), so a seller only sees the stores given to them.
- Credential readers for PGprints, Merchize and ParcelPanel (`getPgprintsSettings`, `merchizeCredentials`, `getParcelPanelApiKey`) take the ORDER's `storeId`. The no-argument form means the shared account (the first store's PGprints and ParcelPanel keys, the server's Merchize account); never call it for another store's order.
- Order names route to stores by prefix through `src/lib/order-prefix.ts`: the letters immediately followed by the digits (`#REMI1010` is REMI; `#REMI-1010` and `#1001` have no prefix). Sheet rows, Auto Fulfilled and the sheet push all rely on it.
- Line keys (`lineKeysOf`, `src/lib/order-lines.ts`) number product lines only; add-ons get no key. Design tasks AND shipments follow them.
- The print library is shared across stores on purpose: same SKU = same print file. Do not add store scoping to it.
- Secrets never reach a response: settings views return masked values or `has…` flags (`src/lib/secret-view.ts`).

---

## Development Workflow

```bash
# Start dev server (port 3002)
cd "C:/Users/TM PC/Desktop/Ecom manager/ecommanager-claude-ecommerce-cashflow-tool-XsLzh"
npm run dev -- --port 3002

# Schema change workflow
npx prisma migrate dev --name add_new_field
npx prisma generate
# Then bump SCHEMA_VERSION in src/lib/db.ts and restart server
```

---

## Current Priority: Phase 7 — Overview Dashboard

Build the Overview page at `src/app/page.tsx`.

### What to build
The page currently shows a placeholder. Replace it with:

**1. Create `GET /api/overview` route** at `src/app/api/overview/route.ts`:
```typescript
// Returns:
{
  shopify: {
    totalRevenue: number,    // sum of paid Payout.amount
    payoutCount: number,
    recentPayouts: Payout[]  // last 5, ordered by date desc
  },
  meta: {
    totalSpend: number,      // sum of SETTLED MetaBilling.amount
    billingCount: number,
    recentBillings: MetaBilling[]  // last 5
  },
  projects: {
    count: number,
    list: Array<{
      id, name, startDate,
      staffCount: number,
      monthlyCost: number   // sum of staff.monthlyCost for assigned staff
    }>
  },
  staff: {
    count: number,
    totalMonthlyCost: number
  },
  netCashflow: number   // totalRevenue - totalSpend
}
```

**2. Update `src/app/page.tsx`** to fetch from `/api/overview` and display:
- Top row: 4 stat cards (Total Revenue, Total Ad Spend, Net Cashflow, Active Projects)
- Middle: 2-column grid — Recent Payouts table + Recent Meta Billings table
- Bottom: Projects summary cards (one card per project with revenue/spend/net)

### Design reference
Look at how `/shopify/page.tsx` and `/projects/page.tsx` are structured — follow the same patterns.

---

## After Phase 7: Phase 8 — P&L per Project

Add to the Project Management Dashboard (`/projects/page.tsx` and `/api/projects/analytics`):
- Fetch Meta billing for the project's linked ad account in the same date range
- Staff cost = sum of `assignment.staff.monthlyCost` × (months between startDate and now/endDate)
- Show: Revenue (Shopify), Ad Spend (Meta), Staff Cost, **Net Profit**
- Formula: `Net = Revenue - AdSpend - StaffCost`
