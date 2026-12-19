import { describe, it, expect, beforeEach } from 'vitest'
import { z } from 'zod'
import { nineRouterLlm, nineRouterUrl } from '@/lib/llm/nine-router'
import { resetFallbackState, withFallback } from '@/lib/llm/fallback'
import { LlmError, type Llm, type StructuredInput } from '@/lib/llm/types'

const analysis = { category: 'ORDER_STATUS', urgency: 'NORMAL', sentiment: 'CALM', orderNumber: '#LIT1', summary: 's', facts: [], proposal: 'p', citedCaseIds: [], draftReply: null, needsHuman: true, needsHumanReason: 'r', autoReplyEligible: false, autoReplyReason: 'a', humanRequested: false, tasks: [], customAnswers: [] }
const responseObject = {
  id: 'resp_1', object: 'response', status: 'completed', model: 'gpt-6.1-sol',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(analysis) }] }],
  usage: { input_tokens: 40, output_tokens: 9 },
}

function capture(body: unknown, status = 200) {
  const calls: { url: string; init: RequestInit; body: any }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body as string) })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe('nineRouterLlm', () => {
  it('posts a strict json_schema Responses request with its own model', async () => {
    const c = capture(responseObject)
    const llm = nineRouterLlm({ baseUrl: 'http://127.0.0.1:20128', apiKey: 'nr-key', model: 'cx/gpt-6.1-sol', fetch: c.fetchImpl })
    const res = await llm.analyze({ system: 'SYSTEM', user: 'USER', model: 'gpt-6.1-sol' })
    expect(res.output.category).toBe('ORDER_STATUS')
    expect(res.tokensIn).toBe(40)
    expect(c.calls[0].url).toBe('http://127.0.0.1:20128/v1/responses')
    expect(c.calls[0].body.model).toBe('cx/gpt-6.1-sol')
    expect(c.calls[0].body.instructions).toBe('SYSTEM')
    expect(c.calls[0].body.input).toBe('USER')
    expect(c.calls[0].body.text.format).toMatchObject({ type: 'json_schema', strict: true })
    expect((c.calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer nr-key')
  })

  it('sends no Authorization header when 9router has no key', async () => {
    const c = capture(responseObject)
    await nineRouterLlm({ baseUrl: 'http://127.0.0.1:20128', apiKey: null, model: 'cx/gpt-6.1-sol', fetch: c.fetchImpl }).analyze({ system: 's', user: 'u', model: 'x' })
    expect((c.calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined()
  })

  it('turns a 9router error body into an LlmError naming 9router', async () => {
    const c = capture({ error: { message: '[codex/gpt-6.1-sol] [429]: The usage limit has been reached (reset after 30m)' } }, 503)
    const err = await nineRouterLlm({ baseUrl: 'http://127.0.0.1:20128', apiKey: null, model: 'cx/gpt-6.1-sol', fetch: c.fetchImpl }).analyze({ system: 's', user: 'u', model: 'x' }).catch(e => e)
    expect(err).toBeInstanceOf(LlmError)
    expect(err.message).toContain('9router')
    expect(err.message).toContain('usage limit')
  })

  it('reads its address from NINEROUTER_URL, else the local default', () => {
    const before = process.env.NINEROUTER_URL
    process.env.NINEROUTER_URL = 'http://127.0.0.1:30128/'
    expect(nineRouterUrl()).toBe('http://127.0.0.1:30128')
    delete process.env.NINEROUTER_URL
    expect(nineRouterUrl()).toBe('http://127.0.0.1:20128')
    if (before !== undefined) process.env.NINEROUTER_URL = before
  })
})

type Call = { name: string; model: string }
function fakeLlm(name: string, calls: Call[], fail: () => boolean): Llm {
  const llm: Llm = {
    async complete<T>(input: StructuredInput<T>) {
      calls.push({ name, model: input.model })
      if (fail()) throw new LlmError(`${name} down`)
      return { output: { from: name } as T, tokensIn: 1, tokensOut: 1 }
    },
    analyze: () => { throw new Error('unused') },
  }
  return llm
}
const input = { system: 's', user: 'u', model: 'gpt-6.1-sol', schema: z.any(), schemaName: 't' }

describe('withFallback', () => {
  beforeEach(() => resetFallbackState())

  it('uses the primary while it answers', async () => {
    const calls: Call[] = []
    const llm = withFallback(fakeLlm('9router', calls, () => false), fakeLlm('kie', calls, () => false), { key: 't1' })
    const res = await llm.complete(input)
    expect(res.output).toEqual({ from: '9router' })
    expect(calls.map(c => c.name)).toEqual(['9router'])
  })

  it('falls back with the caller model when the primary fails, and reports the error', async () => {
    const calls: Call[] = []
    const errors: string[] = []
    const llm = withFallback(fakeLlm('9router', calls, () => true), fakeLlm('kie', calls, () => false), { key: 't2', onPrimaryError: err => { errors.push((err as Error).message) } })
    const res = await llm.complete(input)
    expect(res.output).toEqual({ from: 'kie' })
    expect(calls).toEqual([{ name: '9router', model: 'gpt-6.1-sol' }, { name: 'kie', model: 'gpt-6.1-sol' }])
    expect(errors).toEqual(['9router down'])
  })

  it('skips the primary during the cooldown and tries it again afterwards, across instances', async () => {
    let t = 1_000_000
    const calls: Call[] = []
    const make = () => withFallback(fakeLlm('9router', calls, () => t < 1_000_000 + 60_000), fakeLlm('kie', calls, () => false), { key: 't3', cooldownMs: 600_000, now: () => t })
    await make().complete(input)
    t += 300_000
    await make().complete(input)
    t += 400_000
    const res = await make().complete(input)
    expect(calls.map(c => c.name)).toEqual(['9router', 'kie', 'kie', '9router'])
    expect(res.output).toEqual({ from: '9router' })
  })

  it('without a fallback the primary error surfaces and no cooldown is kept', async () => {
    const calls: Call[] = []
    let down = true
    const llm = withFallback(fakeLlm('9router', calls, () => down), null, { key: 't4' })
    await expect(llm.complete(input)).rejects.toThrow('9router down')
    down = false
    await expect(llm.complete(input)).resolves.toMatchObject({ output: { from: '9router' } })
  })

  it('analyze goes through the same fallback path', async () => {
    const calls: Call[] = []
    const kie: Llm = { ...fakeLlm('kie', calls, () => false), complete: async <T,>(i: StructuredInput<T>) => { calls.push({ name: 'kie', model: i.model }); return { output: i.schema.parse(analysis) as T, tokensIn: 1, tokensOut: 1 } } }
    const llm = withFallback(fakeLlm('9router', calls, () => true), kie, { key: 't5' })
    const res = await llm.analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' })
    expect(res.output.category).toBe('ORDER_STATUS')
    expect(calls.map(c => c.name)).toEqual(['9router', 'kie'])
  })
})
