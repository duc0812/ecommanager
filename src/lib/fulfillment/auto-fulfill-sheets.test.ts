import { describe, it, expect } from 'vitest'
import { parseSheetsJson, coerceMinAgeDays, DEFAULT_MIN_AGE_DAYS } from './auto-fulfill-sheets'

describe('parseSheetsJson', () => {
  it('preserves a numeric supplier-specific age override and ignores invalid values', () => {
    const input = [
      { id: 'm', name: 'Merchize', url: 'u', enabled: true, minAgeDays: 2 },
      { id: 'j', name: 'Jomall', url: 'v', enabled: true, minAgeDays: -1 },
    ]
    const parsed = parseSheetsJson(JSON.stringify(input))
    expect(parsed[0].minAgeDays).toBe(2)
    expect(parsed[1].minAgeDays).toBeUndefined()
    expect(parseSheetsJson(JSON.stringify(parsed))).toEqual(parsed)
  })
  it('returns [] for null / invalid JSON', () => {
    expect(parseSheetsJson(null)).toEqual([])
    expect(parseSheetsJson('not json')).toEqual([])
  })
  it('fills defaults for missing fields', () => {
    const out = parseSheetsJson(JSON.stringify([{ id: '1', name: 'Sup A', url: 'u' }]))
    expect(out).toEqual([{ id: '1', name: 'Sup A', url: 'u', enabled: true }])
  })
  it('reads a stored sheet that still has storeBase and does not hand the field back', () => {
    const stored = JSON.stringify([{ id: '1', name: 'Sup A', url: 'u', enabled: false, storeBase: 'https://litzzy.com' }])
    const [sheet] = parseSheetsJson(stored)
    expect(sheet).toEqual({ id: '1', name: 'Sup A', url: 'u', enabled: false })
    expect('storeBase' in sheet).toBe(false)
  })
  it('drops entries without a url', () => {
    expect(parseSheetsJson(JSON.stringify([{ id: '1', name: 'x' }]))).toEqual([])
  })
  it('keeps the explicit Jomall order source on config round trips without changing legacy sheets', () => {
    const rows = [
      { id: 'j', name: 'Jomall', url: 'https://docs.google.com/spreadsheets/d/orders/edit', enabled: true, source: 'jomall-orders' },
      { id: 'm', name: 'Mangoshao', url: 'https://docs.google.com/spreadsheets/d/tracking/edit', enabled: true },
    ]
    expect(parseSheetsJson(JSON.stringify(parseSheetsJson(JSON.stringify(rows))))).toEqual(rows)
  })
})

describe('coerceMinAgeDays', () => {
  it('falls back to the default for non-finite input', () => {
    expect(coerceMinAgeDays('abc')).toBe(DEFAULT_MIN_AGE_DAYS)
    expect(coerceMinAgeDays(DEFAULT_MIN_AGE_DAYS)).toBe(5)
  })
  it('floors and clamps valid numbers to >= 0', () => {
    expect(coerceMinAgeDays(0)).toBe(0)
    expect(coerceMinAgeDays(7)).toBe(7)
    expect(coerceMinAgeDays(-3)).toBe(0)
    expect(coerceMinAgeDays(3.9)).toBe(3)
  })
})
