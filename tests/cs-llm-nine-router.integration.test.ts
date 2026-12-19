import { describe, it, expect, afterAll, beforeEach } from 'vitest'
import { prisma } from '@/lib/db'
import { DEFAULT_CS_SETTINGS, getCsSecrets, getCsSettings, saveCsSecrets, saveCsSettings, toCsSettingsView, type CsSecrets } from '@/lib/cs/settings'
import { buildCsLlm, getNineRouterStatus, nineRouterFallbackUntil } from '@/lib/cs/llm'
import { resetFallbackState } from '@/lib/llm/fallback'

const KEYS = ['cs.settings', 'cs.nineRouterApiKey', 'cs.nineRouterStatus']
async function clean() { await prisma.appSetting.deleteMany({ where: { key: { in: KEYS } } }); resetFallbackState() }
beforeEach(clean)
afterAll(clean)

const analysis = { category: 'ORDER_STATUS', urgency: 'NORMAL', sentiment: 'CALM', orderNumber: '#LIT1', summary: 's', facts: [], proposal: 'p', citedCaseIds: [], draftReply: null, needsHuman: true, needsHumanReason: 'r', autoReplyEligible: false, autoReplyReason: 'a', humanRequested: false, tasks: [], customAnswers: [] }
const ok = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(analysis) }] }], usage: { input_tokens: 3, output_tokens: 2 } }
const secrets: CsSecrets = { freshdeskApiKey: 'fd', anthropicApiKey: null, kieApiKey: 'kie-key', judgemeApiToken: null, nineRouterApiKey: null }

function router(nineRouterUp: boolean) {
  const urls: string[] = []
  const fetchImpl = (async (url: string) => {
    urls.push(String(url))
    if (String(url).startsWith('http://127.0.0.1:20128') && !nineRouterUp) {
      return new Response(JSON.stringify({ error: { message: '[codex/gpt-6.1-sol] [429]: The usage limit has been reached' } }), { status: 503 })
    }
    return new Response(JSON.stringify(ok), { status: 200 })
  }) as unknown as typeof fetch
  return { urls, fetchImpl }
}

describe('cs 9router settings', () => {
  it('is off by default and keeps its model and masked key', async () => {
    expect(DEFAULT_CS_SETTINGS.nineRouterEnabled).toBe(false)
    expect(DEFAULT_CS_SETTINGS.directApiEnabled).toBe(true)
    await saveCsSettings({ nineRouterEnabled: true, nineRouterModel: '  cx/gpt-6-astra[1m] ' })
    await saveCsSecrets({ nineRouterApiKey: 'nr-0123456789abcdef' })
    const s = await getCsSettings()
    expect(s.nineRouterEnabled).toBe(true)
    expect(s.nineRouterModel).toBe('cx/gpt-6-astra[1m]')
    expect(s.directApiEnabled).toBe(true)
    await saveCsSettings({ directApiEnabled: false })
    expect((await getCsSettings()).directApiEnabled).toBe(false)
    const view = toCsSettingsView(s, await getCsSecrets())
    expect(view.hasNineRouterApiKey).toBe(true)
    expect(JSON.stringify(view)).not.toContain('nr-0123456789abcdef')
  })
})

describe('buildCsLlm', () => {
  it('uses only the direct provider while 9router is off', async () => {
    const r = router(true)
    const llm = buildCsLlm({ ...DEFAULT_CS_SETTINGS, llmProvider: 'kie', model: 'gpt-6.1-sol' }, secrets, { fetch: r.fetchImpl })
    await llm!.analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' })
    expect(r.urls).toEqual(['https://api.kie.ai/openai/v1/responses'])
  })

  it('asks 9router first and records that it answered', async () => {
    const r = router(true)
    const llm = buildCsLlm({ ...DEFAULT_CS_SETTINGS, llmProvider: 'kie', model: 'gpt-6.1-sol', nineRouterEnabled: true }, secrets, { fetch: r.fetchImpl })
    const res = await llm!.analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' })
    expect(res.output.category).toBe('ORDER_STATUS')
    expect(r.urls).toEqual(['http://127.0.0.1:20128/v1/responses'])
    expect((await getNineRouterStatus()).lastOkAt).not.toBeNull()
  })

  it('falls back to the direct provider when 9router fails, records the error and waits before retrying 9router', async () => {
    const r = router(false)
    const settings = { ...DEFAULT_CS_SETTINGS, llmProvider: 'kie' as const, model: 'gpt-6.1-sol', nineRouterEnabled: true }
    const res = await buildCsLlm(settings, secrets, { fetch: r.fetchImpl })!.analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' })
    expect(res.output.category).toBe('ORDER_STATUS')
    expect(r.urls).toEqual(['http://127.0.0.1:20128/v1/responses', 'https://api.kie.ai/openai/v1/responses'])
    const status = await getNineRouterStatus()
    expect(status.lastError).toContain('usage limit')
    expect(nineRouterFallbackUntil()).not.toBeNull()
    await buildCsLlm(settings, secrets, { fetch: r.fetchImpl })!.analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' })
    expect(r.urls.slice(2)).toEqual(['https://api.kie.ai/openai/v1/responses'])
  })

  it('never calls the direct provider while the direct API is off, even when 9router fails', async () => {
    const r = router(false)
    const settings = { ...DEFAULT_CS_SETTINGS, llmProvider: 'kie' as const, model: 'gpt-6.1-sol', nineRouterEnabled: true, directApiEnabled: false }
    await expect(buildCsLlm(settings, secrets, { fetch: r.fetchImpl })!.analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' })).rejects.toThrow(/usage limit/)
    expect(nineRouterFallbackUntil()).toBeNull()
    await expect(buildCsLlm(settings, secrets, { fetch: r.fetchImpl })!.analyze({ system: 's', user: 'u', model: 'gpt-6.1-sol' })).rejects.toThrow(/usage limit/)
    expect(r.urls).toEqual(['http://127.0.0.1:20128/v1/responses', 'http://127.0.0.1:20128/v1/responses'])
  })

  it('has no model at all while both the direct API and 9router are off', () => {
    expect(buildCsLlm({ ...DEFAULT_CS_SETTINGS, llmProvider: 'kie', directApiEnabled: false }, secrets)).toBeNull()
  })

  it('runs on 9router alone when the direct provider has no key', async () => {
    const r = router(true)
    const llm = buildCsLlm({ ...DEFAULT_CS_SETTINGS, llmProvider: 'anthropic', nineRouterEnabled: true }, secrets, { fetch: r.fetchImpl })
    expect(llm).not.toBeNull()
    await llm!.analyze({ system: 's', user: 'u', model: 'claude-opus-5-5' })
    expect(r.urls).toEqual(['http://127.0.0.1:20128/v1/responses'])
  })
})
