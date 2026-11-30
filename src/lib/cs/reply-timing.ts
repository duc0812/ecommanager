// Old case examples and saved drafts can still contain the previous response promise.
export function customerReplyTiming(text: string): string {
  const replyDeadline = /(\b(?:repl(?:y|ies|ied)|respond|response|answer|update|confirm|get back|hear(?: back)?|follow up|be in touch|reach out)\b[^.!?\n;]{0,65}?)\s+(?:within|in|over)\s+(?:the\s+)?(?:next\s+)?(?:24|twenty[- ]four)[ -]?(?:hours?|hrs?|h)\b/gi
  return text.replace(replyDeadline, '$1 as soon as possible')
}
