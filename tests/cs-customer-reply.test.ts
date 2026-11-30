import { describe, expect, it } from 'vitest'
import { CHAT_INVITE, formatAgentReply, textToHtml } from '@/lib/cs/customer-reply'

describe('customer chat invitation', () => {
  it('updates a saved draft and puts one invitation before its signature', () => {
    const original = "Hi Sam,\r\n\r\nWe'll reply within 24 hours.\r\n\r\nWarm regards,\r\nLitzzy Support"
    const reply = formatAgentReply(original)
    expect(reply).toContain(`We'll reply as soon as possible.\n\n${CHAT_INVITE}\n\nWarm regards,`)
    expect(formatAgentReply(reply)).toBe(reply)
  })

  it('adds the invitation to an unsigned reply and leaves an empty draft empty', () => {
    expect(formatAgentReply('We have your order.')).toBe(`We have your order.\n\n${CHAT_INVITE}`)
    expect(formatAgentReply('   ')).toBe('')
  })

  it('links only the storefront in the invitation and escapes the rest of the email', () => {
    const html = textToHtml(formatAgentReply('Hi <Sam>,'))
    expect(html).toContain('&lt;Sam&gt;')
    expect(html.match(/<a href=/g)).toHaveLength(1)
    expect(html).toContain('<a href="https://litzzy.com">https://litzzy.com</a>')
  })
})
