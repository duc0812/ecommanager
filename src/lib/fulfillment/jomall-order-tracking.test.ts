import { describe, it, expect, vi } from 'vitest'
import { parseJomallOrderTracking, readJomallOrderTracking } from './jomall-order-tracking'
import { buildFulfillmentPlan, groupByOrder, mergeSheetGroups } from './build-fulfill-plan'

const HEADER = ['Order Number', 'Order Vendor', 'Tracking', 'Lastmile tracking number', 'Notes']

describe('Jomall order sheet lastmile', () => {
  it('reads by header despite moved columns and quoted/multiline customer notes, never takes JM or Order Vendor', () => {
    expect(parseJomallOrderTracking([
      ['Notes', ' Tracking ', ' LASTMILE   tracking number ', 'Order Vendor', 'Order Number'],
      ['a,b\n"customer note"', 'JMWL111111', 'LZ123456789US', 'LIT100', '#lit100_2'],
      ['', 'JMWL222222', '', 'LIT101', 'LIT101_1'],
    ])).toEqual([{ orderToken: 'LIT100_2', tracking: 'LZ123456789US', strictLineKey: true }])
  })

  it('does not treat cancellation markers, errors, placeholders or a JM code as lastmile', () => {
    expect(parseJomallOrderTracking([HEADER,
      ['LIT1_1', 'LIT1', 'cancel（颜色有差异）', 'LZ123456789US'],
      ...['cancel', '#REF!', 'N/A', 'pending', 'JMWL123456', '-', ''].map(v => ['LIT2_1', 'LIT2', 'JMWL123456', v]),
    ])).toEqual([])
  })

  it.each(['LIT100', 'LIT100_2R', 'LIT100_US'])('refuses %s rather than guessing which line shipped', key => {
    const rows = parseJomallOrderTracking([HEADER, [key, 'LIT100_2', 'JMWL123456', 'LZ123456789US']])
    expect(plan(rows).status).toBe('needs_manual')
    expect(plan(rows).fulfillments).toEqual([])
  })

  it('requires the lastmile header and never falls back to the first Tracking column', () => {
    expect(() => parseJomallOrderTracking([['Order Number', 'Tracking'], ['LIT100_1', 'JMWL123456']])).toThrow('Lastmile')
    expect(() => parseJomallOrderTracking([['Order Number', 'Lastmile tracking number', 'Lastmile tracking number']])).toThrow('trùng')
  })

  it('deduplicates identical rows but preserves conflicting tracking for the planner to hold', () => {
    const rows = parseJomallOrderTracking([HEADER,
      ['LIT100_2', 'LIT100', 'JMWL1', 'LZ123456789US'],
      ['LIT100_2', 'LIT100', 'JMWL1', 'LZ123456789US'],
      ['LIT100_2', 'LIT100', 'JMWL1', 'LZ987654321US'],
    ])
    expect(rows).toHaveLength(2)
    expect(plan(rows).status).toBe('needs_manual')
    expect(plan(rows).fulfillments).toEqual([])
  })

  it('fulfills only _2 of a three-line mixed-supplier order, leaving _1 and _3 open', () => {
    const p = plan(parseJomallOrderTracking([HEADER, ['LIT100_2', 'LIT100', 'JMWL123456', 'LZ123456789US']]))
    expect(p.status).toBe('will_fulfill')
    expect(p.fulfillments).toEqual([{
      fulfillmentOrderId: 'fo', lineItems: [{ id: 'fo-line-2', quantity: 1 }], tracking: 'LZ123456789US', shipmentIds: ['shipment-2'],
    }])
    expect(p.openLineCount).toBe(3)
  })

  it('holds a row with no exact shipment mapping or exported to another supplier', () => {
    const rows = parseJomallOrderTracking([HEADER, ['LIT100_1', 'LIT100', 'JMWL123456', 'LZ123456789US']])
    expect(plan(rows).status).toBe('needs_manual')
    const unmatched = parseJomallOrderTracking([HEADER, ['LIT100_4', 'LIT100', 'JMWL123456', 'LZ123456789US']])
    expect(plan(unmatched).status).toBe('needs_manual')
  })

  it('retains the minimum age gate', () => {
    const rows = parseJomallOrderTracking([HEADER, ['LIT100_2', 'LIT100', 'JMWL123456', 'LZ123456789US']])
    expect(plan(rows, new Date('2026-11-03')).status).toBe('too_recent')
  })
})

function plan(rows: ReturnType<typeof parseJomallOrderTracking>, now = new Date('2026-12-02')) {
  const grouped = new Map()
  mergeSheetGroups(grouped, groupByOrder(rows), 'Jomall')
  return buildFulfillmentPlan({
    baseOrder: 'LIT100', rows: grouped.get('LIT100')?.rows ?? [],
    shipments: [1, 2, 3].map(n => ({ id: `shipment-${n}`, lineKey: `LIT100_${n}`, shopifyLineId: `line-${n}` })),
    productLines: [1, 2, 3].map(n => ({ shopifyLineId: `line-${n}`, lineKey: `LIT100_${n}`, sent: true, supplier: n === 2 ? 'Jomall' : 'Mangoshao' })),
    fulfillmentOrders: [{ id: 'fo', status: 'OPEN', lineItems: [1, 2, 3].map(n => ({ id: `fo-line-${n}`, shopifyLineId: `line-${n}`, remainingQuantity: 1, sku: `sku-${n}` })) }],
    displayFulfillmentStatus: 'UNFULFILLED', placedAt: new Date('2026-11-01'), now, minAgeDays: 7,
  })
}

describe('reading all monthly Jomall tabs', () => {
  it('includes older months with unfinished lines and ignores Tracking Check, Draft and templates', async () => {
    const reader = {
      listTabs: vi.fn().mockResolvedValue(['ORDER 6-2026', 'ORDER 11-2026', 'ORDER 12-2026', 'ORDER 13-2026', 'Tracking Check', 'Temp', 'Draft']),
      readRange: vi.fn().mockResolvedValue([HEADER, ['LIT100_2', 'LIT100', 'JMWL123456', 'LZ123456789US']]),
    }
    expect(await readJomallOrderTracking('sheet', reader)).toHaveLength(3)
    expect(reader.readRange.mock.calls.map(c => c[1])).toEqual(['ORDER 6-2026', 'ORDER 11-2026', 'ORDER 12-2026'])
  })

  it('fails the source when any monthly tab fails, rather than applying a partial read', async () => {
    const reader = {
      listTabs: vi.fn().mockResolvedValue(['ORDER 11-2026', 'ORDER 12-2026']),
      readRange: vi.fn().mockResolvedValueOnce([HEADER, ['LIT100_2', 'LIT100', 'JMWL123456', 'LZ123456789US']]).mockRejectedValueOnce(new Error('timeout')),
    }
    await expect(readJomallOrderTracking('sheet', reader)).rejects.toThrow('ORDER 12-2026')
  })
})
