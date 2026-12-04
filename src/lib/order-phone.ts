type Address = { name?: string | null; countryCodeV2?: string | null; phone?: string | null }
export type ShopifyPhoneContact = {
  phone?: string | null
  shippingAddress?: Address | null
  billingAddress?: Address | null
  customer?: { phone?: string | null; defaultAddress?: Address | null } | null
}

export type PhoneSource = 'shipping' | 'order' | 'billing' | 'customer'

export function usablePhone(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const phone = value.trim(), digits = phone.replace(/\D/g, '')
  return /^[+\d\s().-]+$/.test(phone) && digits.length >= 7 && digits.length <= 15 && !/^(\d)\1+$/.test(digits) ? phone : null
}

function sameRecipient(a: Address | null | undefined, b: Address | null | undefined): boolean {
  const name = (v: string | null | undefined) => (v ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  return !!a?.name?.trim() && !!a.countryCodeV2 && name(a.name) === name(b?.name) && a.countryCodeV2 === b?.countryCodeV2
}

export function resolveOrderPhone(contact: ShopifyPhoneContact): { phone: string; source: PhoneSource } | null {
  const candidates: Array<[PhoneSource, unknown]> = [
    ['shipping', contact.shippingAddress?.phone],
    ['order', contact.phone],
    ['billing', sameRecipient(contact.shippingAddress, contact.billingAddress) ? contact.billingAddress?.phone : null],
    ['customer', sameRecipient(contact.shippingAddress, contact.customer?.defaultAddress) ? contact.customer?.phone : null],
  ]
  for (const [source, value] of candidates) {
    const phone = usablePhone(value)
    if (phone) return { phone, source }
  }
  return null
}
