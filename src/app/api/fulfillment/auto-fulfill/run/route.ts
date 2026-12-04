import { NextRequest, NextResponse } from 'next/server'
import { listConnectedStores } from '@/lib/store-connections'
import { failedResults, storeRunSummary } from '@/lib/store-jobs'
import { getSheets, getMinAgeDays, parseSheetsJson, coerceMinAgeDays } from '@/lib/fulfillment/auto-fulfill-sheets'
import { runAutoFulfillAllStores } from '@/lib/fulfillment/auto-fulfill-stores'
import { syncPgprintsTracking } from '@/lib/repos/pgprints-push'
import { syncApiSupplierTracking } from '@/lib/repos/supplier-tracking-sync'
import { requireSuperadmin } from '@/lib/api-auth'
import { runExclusive } from '@/lib/job-lock'

export async function POST(req: NextRequest) {
  const apply = req.nextUrl.searchParams.get('apply') === '1'
  if ((await listConnectedStores()).length === 0) {
    return NextResponse.json({ error: 'Chưa kết nối Shopify. Vào /setup để kết nối.' }, { status: 401 })
  }
  const [savedSheets, savedMinAgeDays] = await Promise.all([getSheets(), getMinAgeDays()])
  const body = await req.json().catch(() => null)
  const preview = !apply ? body : null
  let sheets = Array.isArray(preview?.sheets) ? parseSheetsJson(JSON.stringify(preview.sheets)) : savedSheets
  const minAgeDays = preview?.minAgeDays != null ? coerceMinAgeDays(preview.minAgeDays) : savedMinAgeDays
  const batch = body?.batch
  let lineKeys: string[] | undefined
  if (batch != null) {
    if (typeof batch.sheetId !== 'string' || !Array.isArray(batch.lineKeys) || batch.lineKeys.length < 1 || batch.lineKeys.length > 20
      || !batch.lineKeys.every((k: unknown) => typeof k === 'string' && /^[A-Z][A-Z0-9]*\d[A-Z0-9]*(?:_\d+)+$/.test(k))) {
      return NextResponse.json({ error: 'Lô tracking cần sheetId và 1–20 linekey chính xác' }, { status: 400 })
    }
    sheets = sheets.filter(s => s.enabled && (batch.sheetId === 'all' || s.id === batch.sheetId))
    if (batch.sheetId !== 'all' && sheets.length !== 1) return NextResponse.json({ error: 'Không có nguồn tracking đang bật cho lô này' }, { status: 400 })
    lineKeys = Array.from(new Set<string>(batch.lineKeys))
  }
  if (batch != null || (!apply && (JSON.stringify(sheets) !== JSON.stringify(savedSheets) || minAgeDays !== savedMinAgeDays))) {
    const auth = await requireSuperadmin(req)
    if ('error' in auth) return auth.error
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: any) => controller.enqueue(encoder.encode(JSON.stringify(o) + '\n'))
      // First bytes go out before any slow work, so the proxy sees a response straight away.
      send({ type: 'stage', stage: apply && !lineKeys ? 'pgprints' : 'sheets', done: 0, total: 1 })
      const heartbeat = setInterval(() => { try { send({ type: 'heartbeat' }) } catch { clearInterval(heartbeat) } }, 15_000)
      try {
        const run = async () => {
          if (apply && !lineKeys) {
            const pg = await syncPgprintsTracking().catch((e: any) => ({ error: e?.message ?? String(e) }))
            send({ type: 'pgprints', ...pg })
            for (const r of await syncApiSupplierTracking()) send({ type: 'supplier-tracking', ...r })
          }
          const { results, summary } = await runAutoFulfillAllStores({
            sheets, minAgeDays, apply, ...(lineKeys ? { lineKeys, includePushed: batch.sheetId === 'all' } : {}),
            onProgress: (shop, done, total) => send({ type: 'progress', shop, done, total }),
            onStage: (shop, stage, done, total) => send({ type: 'stage', ...(shop ? { shop } : {}), stage, done, total }),
          })
          if (!summary) send({ type: 'error', error: failedResults(results)[0]?.error ?? 'failed' })
          else send({ type: 'done', apply, ...summary, stores: storeRunSummary(results) })
        }
        if (lineKeys) {
          const outcome = await runExclusive('auto-fulfill', run)
          if (outcome.skipped) send({ type: 'error', error: 'Auto Fulfill đang chạy; lô chưa được thực hiện' })
        } else await run()
      } catch (e: any) {
        send({ type: 'error', error: e?.message ?? 'failed' })
      } finally { clearInterval(heartbeat); controller.close() }
    },
  })
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' } })
}
