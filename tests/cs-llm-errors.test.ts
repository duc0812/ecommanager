import { describe, it, expect } from 'vitest'
import { claudeLlm, LlmError } from '@/lib/llm/anthropic'
import { kieResponsesLlm } from '@/lib/llm/kie-responses'
import { LlmOutputError } from '@/lib/llm/types'

function fakeFetch(body: unknown, status = 200) {
  return (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
}

describe('claudeLlm error shapes', () => {
  it('turns a Kie envelope error into an LlmError with the provider message', async () => {
    const llm = claudeLlm('kie', 'k', { fetch: fakeFetch({ code: 401, msg: 'The API key is not authorized to use this model.', data: null }) })
    const err = await llm.analyze({ system: 's', user: 'u', model: 'claude-haiku-5-5' }).catch(e => e)
    expect(err).toBeInstanceOf(LlmError)
    expect(err.message).toContain('not authorized')
    expect(err.message).toContain('kie')
  })

  it('parses a normal structured-output message', async () => {
    const analysis = { category: 'ORDER_STATUS', urgency: 'NORMAL', sentiment: 'CALM', orderNumber: '#LIT1', summary: 's', facts: [], proposal: 'p', citedCaseIds: [], draftReply: null, needsHuman: true, needsHumanReason: 'r', autoReplyEligible: false, autoReplyReason: 'a', humanRequested: false, tasks: [], customAnswers: [] }
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify(analysis) }], usage: { input_tokens: 11, output_tokens: 7 } }
    const llm = claudeLlm('anthropic', 'k', { fetch: fakeFetch(message) })
    const res = await llm.analyze({ system: 's', user: 'u', model: 'claude-haiku-5-5' })
    expect(res.output.category).toBe('ORDER_STATUS')
    expect(res.tokensIn).toBe(11)
  })
})

describe('which failures mean the model was paid', () => {
  it('an unparsable Claude answer is an LlmOutputError, a provider refusal is not', async () => {
    const message = { id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: '{"category":"NOPE"}' }], usage: { input_tokens: 1, output_tokens: 1 } }
    const bad = await claudeLlm('anthropic', 'k', { fetch: fakeFetch(message) }).analyze({ system: 's', user: 'u', model: 'claude-haiku-5-5' }).catch(e => e)
    expect(bad).toBeInstanceOf(LlmOutputError)
    const refused = await claudeLlm('kie', 'k', { fetch: fakeFetch({ code: 402, msg: 'Credits insufficient', data: null }) }).analyze({ system: 's', user: 'u', model: 'claude-haiku-5-5' }).catch(e => e)
    expect(refused).toBeInstanceOf(LlmError)
    expect(refused).not.toBeInstanceOf(LlmOutputError)
  })

  it('an unparsable Responses answer is an LlmOutputError, an error body is not', async () => {
    const bad = await kieResponsesLlm('k', { fetch: fakeFetch({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"category":"NOPE"}' }] }], usage: {} }) }).analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' }).catch(e => e)
    expect(bad).toBeInstanceOf(LlmOutputError)
    const credits = await kieResponsesLlm('k', { fetch: fakeFetch({ error: { message: 'Credits insufficient' } }) }).analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' }).catch(e => e)
    expect(credits).toBeInstanceOf(LlmError)
    expect(credits).not.toBeInstanceOf(LlmOutputError)
  })
})
