import { deleteSettings, getSettings, saveSetting } from '@/lib/token-store'
import { maskApiKey } from '@/lib/tracking/parcelpanel-config'

export const SHINEON_KEYS = {
  apiKey: 'shineon.apiKey',
  shippingMethod: 'shineon.shippingMethod',
  readyOnCreate: 'shineon.readyOnCreate',
} as const

export type ShineonSettings = {
  apiKey: string | null
  /** ShineOn shipping method slug; none = ShineOn's default (standard-us for the US, international elsewhere). */
  shippingMethod: string | null
  /** Off (the default): a new order lands "on_hold" and is made ready from the tool. On: it goes straight to "awaiting_payment". */
  readyOnCreate: boolean
}

export type ShineonSettingsView = { hasApiKey: boolean; apiKeyMasked: string | null; shippingMethod: string | null; readyOnCreate: boolean }

export type ShineonSettingsPatch = { apiKey?: string | null; shippingMethod?: string | null; readyOnCreate?: boolean }

export async function getShineonSettings(): Promise<ShineonSettings> {
  const raw = await getSettings(Object.values(SHINEON_KEYS))
  const clean = (key: string) => raw[key]?.trim() || null
  return { apiKey: clean(SHINEON_KEYS.apiKey), shippingMethod: clean(SHINEON_KEYS.shippingMethod), readyOnCreate: clean(SHINEON_KEYS.readyOnCreate) === '1' }
}

export const hasShineonKey = (s: ShineonSettings) => !!s.apiKey

/** The key never leaves the server. */
export function toShineonSettingsView(s: ShineonSettings): ShineonSettingsView {
  return { hasApiKey: !!s.apiKey, apiKeyMasked: maskApiKey(s.apiKey), shippingMethod: s.shippingMethod, readyOnCreate: s.readyOnCreate }
}

async function setOrClear(key: string, value: string | null) {
  const v = value?.trim()
  if (v) await saveSetting(key, v)
  else await deleteSettings([key])
}

/** `undefined` leaves a field untouched. */
export async function saveShineonSettings(patch: ShineonSettingsPatch): Promise<ShineonSettings> {
  if (patch.apiKey !== undefined) await setOrClear(SHINEON_KEYS.apiKey, patch.apiKey)
  if (patch.shippingMethod !== undefined) await setOrClear(SHINEON_KEYS.shippingMethod, patch.shippingMethod)
  if (patch.readyOnCreate !== undefined) await setOrClear(SHINEON_KEYS.readyOnCreate, patch.readyOnCreate ? '1' : null)
  return getShineonSettings()
}
