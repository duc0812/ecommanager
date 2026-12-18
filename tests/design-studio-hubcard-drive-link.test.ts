import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import HubCard from '@/app/design-studio/components/HubCard'
import type { HandoffCard, HandoffLine } from '@/lib/handoff-shared'

const line = (driveFolderUrl: string | null, designDriveLink: string | null, over: { key?: string; dropship?: boolean } = {}): HandoffLine => ({
  send: { sku: 'S', size: '', color: '', customName: '' },
  lineKey: over.key ?? 'LIT1_1', taskKey: over.key ?? 'LIT1_1', baseCost: 10, productType: null, exportedTo: null, wrongSizeAreas: [], mappingNow: null, waiting: null,
  slots: [], apiSku: null, driveFolderUrl,
  line: {
    id: over.key ?? 'l1', qty: 1, productTitle: 'Tee', variantTitle: null, customized: false, dropship: over.dropship ?? false, supplierProduct: null,
    supplier: { id: 'jm', name: 'Jomall', code: 'jm' }, previewUrl: 'https://cdn.example/p.png', imageUrl: null, artworks: [], designDriveLink,
  },
} as unknown as HandoffLine)

const render = (l: HandoffLine, more: HandoffLine[] = []) => renderToStaticMarkup(React.createElement(HubCard, {
  c: {
    order: { id: 'o1', orderNumber: '#LIT1', placedAt: '2026-12-18T00:00:00.000Z', storeName: 'Litzzy', pipelineStatus: 'READY_TO_PRODUCTION', customerName: null, country: 'US', countryCode: 'US', countryName: null, shipTo: null },
    suppliers: [], lines: [l, ...more], state: { pending: true, readyLineIds: ['l1'], sentLineIds: [], pushBeside: false, blocked: null, mode: 'MANUAL', apiName: null },
    exportNote: null, sent: null, dueAt: null,
  } as unknown as HandoffCard,
  tabId: 'jm', sheet: true, me: null, onOpenTask: () => {}, onSheet: () => {}, onChanged: () => {}, onError: () => {},
}))

describe('Duyệt sản xuất card Drive link', () => {
  it('opens the line Drive folder in a new tab', () => {
    const html = render(line('https://drive.google.com/drive/folders/F1', 'https://drive.google.com/file/d/X/view'))
    expect(html).toContain('href="https://drive.google.com/drive/folders/F1"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('Mở thư mục Drive của LIT1_1 để tải file design')
  })

  it('falls back to the saved design link', () => {
    expect(render(line(null, '/api/design-studio/file/abc'))).toContain('href="/api/design-studio/file/abc"')
  })

  it('says there is no Drive link yet', () => {
    const html = render(line(null, null))
    expect(html).toContain('Chưa có Drive')
    expect(html).not.toContain('Mở thư mục Drive')
  })

  it('keeps price, date and the other lines in a tooltip when the footer is too narrow to show them', () => {
    const html = render(line('https://drive.google.com/drive/folders/F1', null), [line(null, null, { key: 'LIT1_2' })])
    expect(html).toMatch(/title="\$20\.00 · \d\d\/\d\d · \+1 dòng"/)
  })

  it('a dropship line, which needs no design, does not say Drive is missing', () => {
    expect(render(line(null, null, { dropship: true }))).not.toContain('Chưa có Drive')
  })
})
