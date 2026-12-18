import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Queue from '@/app/design-studio/components/Queue'
import type { TaskRow } from '@/app/design-studio/components/types'

const task = (over: Partial<TaskRow> = {}): TaskRow => ({
  id: 't1', taskKey: 'LIT1_1', status: 'DOING', readiness: 'MANUAL', assigneeId: null, assigneeName: null,
  kpi: 1, dueAt: null, slaHours: 24, rejectReasons: [], rejectNote: null,
  orderId: 'o1', orderNumber: '#LIT1', placedAt: '2026-12-18T00:00:00.000Z', shopifyLineId: 'l1', linePosition: 1,
  sku: null, productTitle: 'Tee', variantTitle: null, previewUrl: null, imageUrl: null,
  supplierName: null, customized: false, storeName: 'Litzzy', dropship: false,
  unmapped: false, hasPrint: true, productKey: 'p1', mapping: 'READY', mappingHint: null, agent: null,
  driveFolderUrl: null, ...over,
})

const render = (t: TaskRow) => renderToStaticMarkup(React.createElement(Queue, {
  tasks: [t], groups: [{ key: 'g', title: 'Đang làm', tone: 'idle', rows: [t] }], sel: null, onSelect: () => {},
  q: '', onQ: () => {}, loading: false, error: '', retrying: false, emptyText: '', onClearFilters: null,
}))

describe('queue card Drive link', () => {
  it('links the task Drive folder in a new tab, outside the row button', () => {
    const html = render(task({ driveFolderUrl: 'https://drive.google.com/drive/folders/F1' }))
    expect(html).toContain('href="https://drive.google.com/drive/folders/F1"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('Mở thư mục Drive của LIT1_1 để tải file design')
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*<a /)
    expect(html).toContain('role="button"')
  })

  it('shows no Drive link while the task has no folder', () => {
    expect(render(task())).not.toContain('drive.google.com')
    expect(render(task())).not.toContain('Mở thư mục Drive')
  })
})
