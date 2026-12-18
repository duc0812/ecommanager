import { describe, expect, it } from 'vitest'
import { splitCharge } from '@/lib/repos/supplier-real-cost'

describe('splitCharge', () => {
  it('gives a single line the whole charge', () => {
    expect(Array.from(splitCharge(27.29, [{ shopifyLineId: 'a', qty: 2, resolvedBaseCost: 9 }]))).toEqual([['a', 27.29]])
  })

  it('splits by catalog cost × qty and the shares add up to the charge', () => {
    const shares = splitCharge(40, [
      { shopifyLineId: 'a', qty: 1, resolvedBaseCost: 10 },
      { shopifyLineId: 'b', qty: 3, resolvedBaseCost: 10 },
    ])
    expect(shares.get('a')).toBe(10)
    expect(shares.get('b')).toBe(30)
  })

  it('a line with no catalog price weighs one per piece, and rounding never loses a cent', () => {
    const shares = splitCharge(10, [
      { shopifyLineId: 'a', qty: 1, resolvedBaseCost: null },
      { shopifyLineId: 'b', qty: 1, resolvedBaseCost: 0 },
      { shopifyLineId: 'c', qty: 1, resolvedBaseCost: null },
    ])
    expect(shares.get('a')).toBe(3.3333)
    expect(Array.from(shares.values()).reduce((s, v) => s + v, 0)).toBeCloseTo(10, 6)
  })
})
