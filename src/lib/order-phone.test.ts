import { describe, expect, it } from 'vitest'
import { resolveOrderPhone, usablePhone } from './order-phone'

const recipient = { name: 'Taylor Lee', countryCodeV2: 'US' }

describe('order contact phone recovery', () => {
  it('prefers the shipping number, then the contact on this order', () => {
    expect(resolveOrderPhone({ shippingAddress: { ...recipient, phone: ' +1 (202) 555-0123 ' }, phone: '+12025550124' }))
      .toEqual({ phone: '+1 (202) 555-0123', source: 'shipping' })
    expect(resolveOrderPhone({ shippingAddress: { ...recipient, phone: ' ' }, phone: '+12025550124' }))
      .toEqual({ phone: '+12025550124', source: 'order' })
  })

  it('recovers a billing contact for the same recipient, including a different billing address', () => {
    expect(resolveOrderPhone({ shippingAddress: recipient, billingAddress: { ...recipient, name: ' TAYLOR   LEE ', phone: '+12025550125' } }))
      .toEqual({ phone: '+12025550125', source: 'billing' })
  })

  it('does not use billing or customer phone belonging to another recipient or country', () => {
    expect(resolveOrderPhone({ shippingAddress: recipient, billingAddress: { name: 'Someone Else', countryCodeV2: 'US', phone: '+12025550125' },
      customer: { phone: '+12025550126', defaultAddress: { ...recipient, countryCodeV2: 'CA' } } })).toBeNull()
    expect(resolveOrderPhone({ billingAddress: { ...recipient, phone: '+12025550125' } })).toBeNull()
  })

  it('uses the customer phone only when their default address identifies the recipient', () => {
    expect(resolveOrderPhone({ shippingAddress: recipient, customer: { phone: '+12025550126', defaultAddress: recipient } }))
      .toEqual({ phone: '+12025550126', source: 'customer' })
  })

  it('leaves missing contacts unresolved and rejects placeholders or malformed values', () => {
    for (const value of [null, '', ' ', '0000000000', '123', 'call me 2025550123', '1234567890123456']) expect(usablePhone(value)).toBeNull()
    expect(resolveOrderPhone({ shippingAddress: recipient })).toBeNull()
  })
})
