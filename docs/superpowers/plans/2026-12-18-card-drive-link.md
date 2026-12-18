# Link Drive trên card Design Studio — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Card Duyệt sản xuất và card hàng task có link mở thư mục Drive chứa file design của dòng.

**Architecture:** Một hàm thuần chọn link cho HubCard (`hubDriveLink` trong `src/lib/handoff-hub.ts`, client-safe). `listTasks` thêm `driveFolderUrl` vào `TaskRow`. Hai component hiển thị link; hàng task đổi `<button>` thành `div role="button"` để chứa được `<a>`.

**Tech Stack:** Next.js (client components), Prisma/SQLite, vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-card-drive-link-design.md`

## Global Constraints
- Không đổi schema / DB; không đụng `isOwnDesignLink` hay luật gửi xưởng.
- Link nhận: `http(s)://…` hoặc bắt đầu bằng `/api/design-studio/file/`; khác thì null.
- Link mở tab mới: `target="_blank" rel="noreferrer"`, bấm link không mở/chọn task (`stopPropagation`).
- Chữ hiển thị: `Drive` (có link), `Chưa có Drive` (không link); title link: `Mở thư mục Drive của <lineKey/taskKey> để tải file design`.
- `src/lib/handoff-hub.ts` chạy ở client: không import prisma / `@/lib/design-studio` / `@/lib/design-links`.

## Review Focus
- `designDriveLink` ghép nhiều link bằng ` | `: chỉ lấy phần đầu hợp lệ → test trong Task 1.
- `designDriveLink` trỏ file app (`/api/design-studio/file/<id>`) khi file còn trên server → test trong Task 1.
- Giá trị lạ (`javascript:…`) trong `driveFolderUrl` → null (Task 1 và Task 2).
- Bàn phím: hàng task vẫn chọn được bằng Enter / Space sau khi đổi sang `div role="button"` → kiểm trên trình duyệt (Task 3).
- Bấm link trên card không mở task / không đổi task đang chọn → kiểm trên trình duyệt (Task 3).

---

### Task 1: `hubDriveLink`

**Files:**
- Modify: `src/lib/handoff-hub.ts`
- Test: `src/lib/handoff-hub.test.ts`

**Interfaces:**
- Produces: `export function hubDriveLink(l: Pick<HandoffLine, 'driveFolderUrl'> & { line: Pick<HandoffLine['line'], 'designDriveLink'> }): string | null`

- [ ] **Step 1: Failing tests** (`describe('hubDriveLink')`)
  - folder `https://drive.google.com/drive/folders/F1` + designDriveLink `https://drive.google.com/file/d/X/view` → folder.
  - no folder, designDriveLink `https://drive.google.com/file/d/A/view | https://drive.google.com/file/d/B/view` → `…/A/view`.
  - no folder, designDriveLink `/api/design-studio/file/abc` → `/api/design-studio/file/abc`.
  - folder `javascript:alert(1)`, designDriveLink null → null; both null → null.
- [ ] **Step 2:** `npx vitest run src/lib/handoff-hub.test.ts` → FAIL (not exported).
- [ ] **Step 3:** Implement: folder if valid, else first valid part of `designDriveLink.split('|').map(trim)`.
- [ ] **Step 4:** Same command → PASS.

### Task 2: `TaskRow.driveFolderUrl`

**Files:**
- Modify: `src/lib/design-tasks.ts` (type `TaskRow` ~l.506, `listTasks` row ~l.1300)
- Modify: `src/app/design-studio/components/types.ts` (`TaskRow`)
- Test: `tests/design-tasks-sync.integration.test.ts` (after "a task row says whether a print file is on it")

**Interfaces:**
- Produces: `TaskRow.driveFolderUrl: string | null` (server and client type).

- [ ] **Step 1: Failing test** `'a task row carries its Drive folder link'`: row `driveFolderUrl` null; after `designTask.updateMany({ driveFolderUrl: 'https://drive.google.com/drive/folders/F1' })` → that URL; after `'javascript:alert(1)'` → null.
- [ ] **Step 2:** `npx vitest run tests/design-tasks-sync.integration.test.ts -t "Drive folder"` → FAIL.
- [ ] **Step 3:** Add field to both types; in `listTasks` set `driveFolderUrl: safeHttpUrl(task.driveFolderUrl)`; fix any other `TaskRow` literal `tsc` reports (e.g. `outsource/page.tsx`, test fixtures) with `driveFolderUrl: null`.
- [ ] **Step 4:** Same command → PASS; `npx tsc --noEmit` → 0 errors.

### Task 3: UI on the two cards

**Files:**
- Modify: `src/app/design-studio/components/HubCard.tsx` (footer price/date span)
- Modify: `src/app/design-studio/components/Queue.tsx` (`QueueRow`)

**Interfaces:**
- Consumes: `hubDriveLink` (Task 1), `TaskRow.driveFolderUrl` (Task 2).

- [ ] **Step 1:** HubCard: after date / `+N dòng`, `<a>` with `Icon folder_open` + `Drive` (classes `text-secondary hover:underline`), href `hubDriveLink(first)`; null → `<span>` "Chưa có Drive" muted. Footer already stops propagation.
- [ ] **Step 2:** QueueRow: outer `<button>` → `<div role="button" tabIndex={0}>` (same classes, `cursor-pointer`), `onKeyDown` Enter/Space → `onSelect`; when `t.driveFolderUrl`, icon-only `<a>` (`folder_open`, `aria-label`/`title` per constraints) before the avatar, `onClick`/`onKeyDown` stopPropagation.
- [ ] **Step 3:** `npx tsc --noEmit`, `npm run lint` on changed files, `npx vitest run src/lib/handoff-hub.test.ts tests/design-tasks-sync.integration.test.ts`.
- [ ] **Step 4:** Dev server (`npm run dev -- --port 3010` in the worktree on a copy of the DB, never prod): open `/design-studio`, check a task with a folder shows the icon, click opens Drive without changing the selected task, Enter on a row selects it; Duyệt sản xuất card shows `Drive` / `Chưa có Drive`.
- [ ] **Step 5:** `npm run build` → success. Commit only after the owner says so.
