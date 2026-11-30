import { customerReplyTiming } from '@/lib/cs/reply-timing'

const STOREFRONT = 'https://litzzy.com'
export const CHAT_INVITE = `For a faster reply, visit ${STOREFRONT} and use the chat button to message us.`

export function formatAgentReply(text: string): string {
  const body = customerReplyTiming(text).trim()
  if (!body || body.includes(CHAT_INVITE)) return body
  const closing = /^(?:(?:warm regards|best regards|kind regards|regards|warmly|sincerely|best|thank you|thanks)[,!]?[ \t]*\r?\n\s*)?(?:the )?litzzy support(?: team)?[.!]?[ \t]*$/im.exec(body)
  if (!closing) return `${body}\n\n${CHAT_INVITE}`
  return [body.slice(0, closing.index).trimEnd(), CHAT_INVITE, body.slice(closing.index)].filter(Boolean).join('\n\n')
}

export function textToHtml(text: string): string {
  const linkedInvite = CHAT_INVITE.replace(STOREFRONT, `<a href="${STOREFRONT}">${STOREFRONT}</a>`)
  return text.trim().split(/\n{2,}/).map(p => {
    const escaped = p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')
    return `<p>${escaped.replace(CHAT_INVITE, linkedInvite)}</p>`
  }).join('')
}
