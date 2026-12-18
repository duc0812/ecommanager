import { describe, it, expect } from 'vitest'
import { parcelFeePerPiece } from './parcel-fee-cost'

describe('parcelFeePerPiece', () => {
  it('spreads a parcel fee evenly over the pieces in it', () => {
    const shares = parcelFeePerPiece([{ id: 'HPW1', fee: 15, shopifyLineIds: ['a', 'b'] }], [{ shopifyLineId: 'a', qty: 2 }, { shopifyLineId: 'b', qty: 1 }, { shopifyLineId: 'c', qty: 1 }])
    expect(Array.from(shares)).toEqual([['a', 5], ['b', 5]])
  })

  it('adds the shares of every parcel that carries the line', () => {
    const shares = parcelFeePerPiece(
      [{ id: 'HPW1', fee: 10, shopifyLineIds: ['a'] }, { id: 'HPW2', fee: 12, shopifyLineIds: ['a', 'b'] }],
      [{ shopifyLineId: 'a', qty: 1 }, { shopifyLineId: 'b', qty: 1 }],
    )
    expect(shares.get('a')).toBe(16)
    expect(shares.get('b')).toBe(6)
  })

  it('counts a parcel found under two references once', () => {
    const shares = parcelFeePerPiece(
      [{ id: 'HPW1', fee: 12, shopifyLineIds: ['a'] }, { id: 'HPW1', fee: 12, shopifyLineIds: ['b'] }],
      [{ shopifyLineId: 'a', qty: 1 }, { shopifyLineId: 'b', qty: 1 }],
    )
    expect(Array.from(shares)).toEqual([['a', 6], ['b', 6]])
  })

  it('gives nothing for a parcel with no fee or no known line', () => {
    expect(parcelFeePerPiece([{ id: 'HPW1', fee: 0, shopifyLineIds: ['a'] }, { id: 'HPW2', fee: 9, shopifyLineIds: ['z'] }], [{ shopifyLineId: 'a', qty: 1 }]).size).toBe(0)
  })
})
