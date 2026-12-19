import { pingResponses, responsesLlm } from '@/lib/llm/kie-responses'
import type { Llm } from '@/lib/llm/types'

// 9router runs on the office PC; the VPS reaches it through an SSH reverse
// tunnel bound to its own loopback, so the address comes from the server env
// and is never editable from the UI.
export const NINE_ROUTER_DEFAULT_URL = 'http://127.0.0.1:20128'
const TIMEOUT_MS = 120_000

export function nineRouterUrl(): string {
  return (process.env.NINEROUTER_URL?.trim() || NINE_ROUTER_DEFAULT_URL).replace(/\/+$/, '')
}

type Opts = { baseUrl: string; apiKey: string | null; model: string; fetch?: typeof fetch; timeoutMs?: number }

export function nineRouterLlm(o: Opts): Llm {
  return responsesLlm({ url: `${o.baseUrl}/v1/responses`, apiKey: o.apiKey, label: '9router', model: o.model, timeoutMs: o.timeoutMs ?? TIMEOUT_MS, fetch: o.fetch })
}

export function pingNineRouter(o: Opts) {
  return pingResponses({ url: `${o.baseUrl}/v1/responses`, apiKey: o.apiKey, label: '9router', model: o.model, timeoutMs: o.timeoutMs ?? 60_000, fetch: o.fetch })
}
