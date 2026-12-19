import { AnalysisSchema, type Analysis } from '@/lib/cs/analysis-schema'
import type { Llm, StructuredInput } from '@/lib/llm/types'

// Callers build a fresh Llm for every cycle or request, so the cooldown lives
// here, keyed by name, instead of inside one instance.
const downUntil = new Map<string, number>()

export function resetFallbackState() {
  downUntil.clear()
}

export function fallbackUntil(key: string, now = Date.now()): number | null {
  const t = downUntil.get(key)
  return t && t > now ? t : null
}

type Options = {
  key: string
  cooldownMs?: number
  now?: () => number
  onPrimaryOk?: () => void | Promise<void>
  onPrimaryError?: (err: unknown) => void | Promise<void>
}

export function withFallback(primary: Llm, fallback: Llm | null, opts: Options): Llm {
  const cooldownMs = opts.cooldownMs ?? 10 * 60_000
  const llm: Llm = {
    async complete<T>(input: StructuredInput<T>) {
      const now = opts.now?.() ?? Date.now()
      if (!fallback || now >= (downUntil.get(opts.key) ?? 0)) {
        try {
          const res = await primary.complete(input)
          downUntil.delete(opts.key)
          await Promise.resolve(opts.onPrimaryOk?.()).catch(() => {})
          return res
        } catch (err) {
          await Promise.resolve(opts.onPrimaryError?.(err)).catch(() => {})
          if (!fallback) throw err
          downUntil.set(opts.key, now + cooldownMs)
          console.warn(`[llm] ${opts.key} failed, using the fallback for ${Math.round(cooldownMs / 60_000)} min: ${(err as Error)?.message ?? err}`)
        }
      }
      return fallback!.complete(input)
    },
    analyze: input => llm.complete<Analysis>({ ...input, schema: AnalysisSchema, schemaName: 'cs_analysis' }),
  }
  return llm
}
