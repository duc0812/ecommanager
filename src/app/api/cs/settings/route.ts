import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireApiAccess, requireSuperadmin } from '@/lib/api-auth'
import { getCsSecrets, getCsSettings, saveCsSecrets, saveCsSettings, toCsSettingsView, type CsSettings } from '@/lib/cs/settings'
import { maskedForSuperadminOnly } from '@/lib/secret-view'
import { getNineRouterStatus, nineRouterFallbackUntil } from '@/lib/cs/llm'
import { nineRouterUrl } from '@/lib/llm/nine-router'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const auth = await requireApiAccess(req)
  if ('error' in auth) return auth.error
  const [settings, secrets, lastRun, nineRouterStatus] = await Promise.all([getCsSettings(), getCsSecrets(), prisma.appSetting.findUnique({ where: { key: 'last_cs_run_result' } }), getNineRouterStatus()])
  const view = maskedForSuperadminOnly(auth.user, toCsSettingsView(settings, secrets), ['freshdeskApiKeyMasked', 'anthropicApiKeyMasked', 'kieApiKeyMasked', 'judgemeApiTokenMasked', 'nineRouterApiKeyMasked'])
  const nineRouter = { url: nineRouterUrl(), ...nineRouterStatus, fallbackUntil: nineRouterFallbackUntil()?.toISOString() ?? null }
  return NextResponse.json({ settings: view, lastRun: lastRun ? JSON.parse(lastRun.value) : null, nineRouter })
}

const PATCH_KEYS: (keyof CsSettings)[] = ['freshdeskDomain', 'llmProvider', 'model', 'pollEnabled', 'killSwitch', 'autoReplyEnabled', 'autoReplyCategories', 'autoReplyDailyCap', 'notifyLevels', 'productionDays', 'shippingDays', 'reviewEnabled', 'weeklyReport', 'reviewModel', 'llmDailyCallCap', 'afterHoursAutoReply', 'afterHoursCategories', 'businessHoursStart', 'businessHoursEnd', 'weekendIsAfterHours', 'workSaturdayAnchor', 'outboundEmailConfigId', 'autoVerifyShopApp', 'shopAppVerifyFrom', 'reviewOutreachEnabled', 'judgemeShopDomain', 'nineRouterEnabled', 'nineRouterModel', 'directApiEnabled']

export async function POST(req: NextRequest) {
  const auth = await requireSuperadmin(req)
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => ({}))
  const patch: Partial<CsSettings> = {}
  for (const k of PATCH_KEYS) if (body[k] !== undefined) (patch as any)[k] = body[k]
  const settings = await saveCsSettings(patch)
  await saveCsSecrets({ freshdeskApiKey: body.freshdeskApiKey, anthropicApiKey: body.anthropicApiKey, kieApiKey: body.kieApiKey, judgemeApiToken: body.judgemeApiToken, nineRouterApiKey: body.nineRouterApiKey })
  return NextResponse.json({ settings: toCsSettingsView(settings, await getCsSecrets()) })
}
