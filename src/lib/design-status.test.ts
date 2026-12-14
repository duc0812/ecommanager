import { describe, it, expect } from 'vitest'
import { lineDesignStatus } from './design-status'

const base = { isNonProduct: false, previewCdnUrl: null, designDriveLink: null }

describe('lineDesignStatus', () => {
  it('customized line with design link → DONE', () => {
    expect(lineDesignStatus({ ...base, previewCdnUrl: 'http://p', designDriveLink: 'http://d' })).toBe('DONE')
  })

  it('customized line without design link → PENDING', () => {
    expect(lineDesignStatus({ ...base, previewCdnUrl: 'http://p' })).toBe('PENDING')
  })

  it('dropship line → DROPSHIP, even with a preview', () => {
    expect(lineDesignStatus({ ...base, dropship: true, previewCdnUrl: 'http://p' })).toBe('DROPSHIP')
    expect(lineDesignStatus({ ...base, dropship: true, designDriveLink: 'http://d' })).toBe('DROPSHIP')
  })

  it('nothing → NONE', () => {
    expect(lineDesignStatus(base)).toBe('NONE')
  })

  it('non-product (digital add-on) line → NONE regardless', () => {
    expect(lineDesignStatus({ ...base, isNonProduct: true, previewCdnUrl: 'http://p' })).toBe('NONE')
  })
})

describe('lineDesignStatus link presence', () => {
  it('DONE when the line has a designDriveLink even without preview', () => {
    expect(lineDesignStatus({ isNonProduct: false, previewCdnUrl: null, designDriveLink: 'L' })).toBe('DONE')
  })
})
