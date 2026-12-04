import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { POST } from '@/app/api/fulfillment/auto-fulfill/run/route'

const deps = vi.hoisted(() => ({ pg: vi.fn(), apiSuppliers: vi.fn(), run: vi.fn(), admin: vi.fn(), sheets: [] as any[] }))
vi.mock('@/lib/api-auth', () => ({ requireSuperadmin: deps.admin }))
vi.mock('@/lib/store-connections', () => ({ listConnectedStores: async () => [{ id: 'test-store' }] }))
vi.mock('@/lib/store-jobs', () => ({ failedResults: () => [], storeRunSummary: () => [] }))
vi.mock('@/lib/fulfillment/auto-fulfill-sheets', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/fulfillment/auto-fulfill-sheets')>(), getSheets: async () => deps.sheets, getMinAgeDays: async () => 7,
}))
vi.mock('@/lib/repos/pgprints-push', () => ({ syncPgprintsTracking: deps.pg }))
vi.mock('@/lib/repos/supplier-tracking-sync', () => ({ syncApiSupplierTracking: deps.apiSuppliers }))
vi.mock('@/lib/fulfillment/auto-fulfill-stores', () => ({ runAutoFulfillAllStores: deps.run }))
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); deps.sheets = [] })

describe('Auto Fulfill while a supplier read is waiting for Retry-After', () => {
  it('accepts all enabled sources with a strict line allowlist and includes only stored API tracking in that scope', async () => {
    deps.admin.mockResolvedValue({ user: { role: 'SUPERADMIN' } })
    deps.sheets = [{ id: 'm', name: 'Mangoshao', enabled: true, url: 'https://docs.google.com/spreadsheets/d/mango/edit' },
      { id: 'off', name: 'Printway', enabled: false, url: 'https://docs.google.com/spreadsheets/d/off/edit' }]
    deps.run.mockResolvedValue({ results: [], summary: { rows: [], fulfilled: 1 } })
    const response = await POST(new NextRequest('http://localhost/api/fulfillment/auto-fulfill/run?apply=1', {
      method: 'POST', body: JSON.stringify({ batch: { sheetId: 'all', lineKeys: ['LIT100_2'] } }),
    }))
    expect(await response.text()).toContain('"type":"done"')
    expect(deps.run).toHaveBeenCalledWith(expect.objectContaining({ sheets: [deps.sheets[0]], lineKeys: ['LIT100_2'], includePushed: true, apply: true }))
    expect(deps.pg).not.toHaveBeenCalled()
    expect(deps.apiSuppliers).not.toHaveBeenCalled()
  })

  it('applies a bounded Jomall line list without running other supplier syncs or sheets', async () => {
    deps.admin.mockResolvedValue({ user: { role: 'SUPERADMIN' } })
    deps.sheets = [{ id: 'j', name: 'Jomall', enabled: true, source: 'jomall-orders', url: 'https://docs.google.com/spreadsheets/d/orders/edit' },
      { id: 'm', name: 'Mangoshao', enabled: true, url: 'https://docs.google.com/spreadsheets/d/mango/edit' }]
    deps.run.mockResolvedValue({ results: [], summary: { rows: [], fulfilled: 1 } })
    const response = await POST(new NextRequest('http://localhost/api/fulfillment/auto-fulfill/run?apply=1', {
      method: 'POST', body: JSON.stringify({ batch: { sheetId: 'j', lineKeys: ['LIT100_2'] } }),
    }))
    expect(await response.text()).toContain('"type":"done"')
    expect(deps.run).toHaveBeenCalledWith(expect.objectContaining({ sheets: [deps.sheets[0]], lineKeys: ['LIT100_2'], minAgeDays: 7, apply: true }))
    expect(deps.pg).not.toHaveBeenCalled()
    expect(deps.apiSuppliers).not.toHaveBeenCalled()
  })

  it.each([{ lineKeys: ['LIT100'] }, { lineKeys: Array.from({ length: 21 }, (_, i) => `LIT100_${i + 1}`) }])('rejects a whole-order or oversized batch', async ({ lineKeys }) => {
    const response = await POST(new NextRequest('http://localhost/api/fulfillment/auto-fulfill/run?apply=1', {
      method: 'POST', body: JSON.stringify({ batch: { sheetId: 'j', lineKeys } }),
    }))
    expect(response.status).toBe(400)
    expect(deps.run).not.toHaveBeenCalled()
  })

  it('keeps the response alive until the work ends and releases its timer', async () => {
    vi.useFakeTimers()
    let release!: (value: unknown) => void
    deps.pg.mockImplementation(() => new Promise(resolve => { release = resolve }))
    deps.run.mockResolvedValue({ results: [], summary: { rows: [], fulfilled: 0 } })
    deps.apiSuppliers.mockResolvedValue([])
    const response = await POST(new NextRequest('http://localhost/api/fulfillment/auto-fulfill/run?apply=1', { method: 'POST' }))
    const reader = response.body!.getReader()
    const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value)
    expect(decode((await reader.read()).value)).toContain('"type":"stage"')
    const waiting = reader.read()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(decode((await waiting).value)).toContain('"type":"heartbeat"')
    release({ pushes: 0, found: 0, shipments: 0 })
    let body = ''
    for (;;) { const part = await reader.read(); if (part.done) break; body += decode(part.value) }
    expect(body).toContain('"type":"done"')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('previews a proposed Jomall source without saving config or running supplier sync writes', async () => {
    deps.admin.mockResolvedValue({ user: { role: 'SUPERADMIN' } })
    deps.run.mockResolvedValue({ results: [], summary: { rows: [], fulfilled: 0 } })
    const sheets = [{ id: 'j', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/orders/edit', enabled: true, source: 'jomall-orders' }]
    const response = await POST(new NextRequest('http://localhost/api/fulfillment/auto-fulfill/run?apply=0', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sheets, minAgeDays: 7 }),
    }))
    expect(await response.text()).toContain('"type":"done"')
    expect(deps.run).toHaveBeenCalledWith(expect.objectContaining({ sheets, minAgeDays: 7, apply: false }))
    expect(deps.pg).not.toHaveBeenCalled()
    expect(deps.apiSuppliers).not.toHaveBeenCalled()
  })

  it('requires the config owner permission before previewing a different source with the shared Google connection', async () => {
    deps.admin.mockResolvedValue({ error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) })
    const response = await POST(new NextRequest('http://localhost/api/fulfillment/auto-fulfill/run?apply=0', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sheets: [{ name: 'Jomall', url: 'different-sheet', source: 'jomall-orders' }] }),
    }))
    expect(response.status).toBe(403)
    expect(deps.run).not.toHaveBeenCalled()
    expect(deps.pg).not.toHaveBeenCalled()
  })

  it('Apply ignores a request-body source override and continues to use saved config', async () => {
    deps.pg.mockResolvedValue({ pushes: 0, found: 0, shipments: 0 })
    deps.apiSuppliers.mockResolvedValue([])
    deps.run.mockResolvedValue({ results: [], summary: { rows: [], fulfilled: 0 } })
    const response = await POST(new NextRequest('http://localhost/api/fulfillment/auto-fulfill/run?apply=1', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sheets: [{ name: 'Jomall', url: 'override', enabled: true }], minAgeDays: 0 }),
    }))
    await response.text()
    expect(deps.run).toHaveBeenCalledWith(expect.objectContaining({ sheets: [], minAgeDays: 7, apply: true }))
  })
})
