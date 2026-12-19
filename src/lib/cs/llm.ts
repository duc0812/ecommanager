import { prisma } from '@/lib/db'
import { llmFor, pickLlmKey } from '@/lib/llm/anthropic'
import { fallbackUntil, withFallback } from '@/lib/llm/fallback'
import { nineRouterLlm, nineRouterUrl } from '@/lib/llm/nine-router'
import type { Llm } from '@/lib/llm/types'
import type { CsSecrets, CsSettings } from '@/lib/cs/settings'

export const CS_NINE_ROUTER_KEY = 'cs-9router'
const STATUS_KEY = 'cs.nineRouterStatus'

export type NineRouterStatus = { lastOkAt: string | null; lastErrorAt: string | null; lastError: string | null }

export async function getNineRouterStatus(): Promise<NineRouterStatus> {
  const row = await prisma.appSetting.findUnique({ where: { key: STATUS_KEY } })
  const empty = { lastOkAt: null, lastErrorAt: null, lastError: null }
  if (!row) return empty
  try { return { ...empty, ...JSON.parse(row.value) } } catch { return empty }
}

async function saveStatus(patch: Partial<NineRouterStatus>) {
  const value = JSON.stringify({ ...(await getNineRouterStatus()), ...patch })
  await prisma.appSetting.upsert({ where: { key: STATUS_KEY }, create: { key: STATUS_KEY, value }, update: { value } })
}

function describe(err: unknown): string {
  const e = err as { message?: string; cause?: { code?: string } }
  if (e?.cause?.code) return `${e.cause.code} (máy 9router tắt hoặc đường hầm đứt)`
  return (e?.message ?? String(err)).slice(0, 300)
}

/** Direct provider from Cài đặt CS; with 9router on, 9router answers first and the direct provider takes over when it fails. With the direct API off, the direct provider is never called. */
export function buildCsLlm(settings: CsSettings, secrets: CsSecrets, extra: { fetch?: typeof fetch } = {}): Llm | null {
  const key = settings.directApiEnabled ? pickLlmKey(settings.llmProvider, secrets) : null
  const direct = key ? llmFor(settings.llmProvider, settings.model, key, extra) : null
  if (!settings.nineRouterEnabled) return direct
  const primary = nineRouterLlm({ baseUrl: nineRouterUrl(), apiKey: secrets.nineRouterApiKey, model: settings.nineRouterModel, fetch: extra.fetch })
  return withFallback(primary, direct, {
    key: CS_NINE_ROUTER_KEY,
    onPrimaryOk: () => saveStatus({ lastOkAt: new Date().toISOString() }),
    onPrimaryError: err => saveStatus({ lastErrorAt: new Date().toISOString(), lastError: describe(err) }),
  })
}

export function nineRouterFallbackUntil(): Date | null {
  const t = fallbackUntil(CS_NINE_ROUTER_KEY)
  return t ? new Date(t) : null
}
