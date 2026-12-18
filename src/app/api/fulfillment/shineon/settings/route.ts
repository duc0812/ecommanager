import { NextRequest, NextResponse } from 'next/server'
import { requireApiAccess, requireSuperadmin } from '@/lib/api-auth'
import { shippingMethodOf } from '@/lib/shineon'
import { getShineonSettings, saveShineonSettings, toShineonSettingsView, type ShineonSettings, type ShineonSettingsPatch } from '@/lib/shineon-settings'
import { shineonSetupInfo } from '@/lib/repos/shineon-push'

const viewOf = async (settings: ShineonSettings) => ({ ...toShineonSettingsView(settings), ...(await shineonSetupInfo()) })

export async function GET(req: NextRequest) {
  const auth = await requireApiAccess(req)
  if ('error' in auth) return auth.error
  return NextResponse.json(await viewOf(await getShineonSettings()))
}

function optionalText(value: unknown, field: string, max: number): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw new Error(`${field} phải là chuỗi`)
  if (value.trim().length > max) throw new Error(`${field} quá dài`)
  return value.trim()
}

export async function PUT(req: NextRequest) {
  const auth = await requireSuperadmin(req)
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Body không hợp lệ' }, { status: 400 })

  const patch: ShineonSettingsPatch = {}
  try {
    // The form never receives the stored token, so a blank field means "keep it"; only an explicit null clears it.
    const apiKey = optionalText(body.apiKey, 'API token', 4000)
    if (apiKey !== '') patch.apiKey = apiKey
    const method = optionalText(body.shippingMethod, 'Cách ship', 40)
    if (method && shippingMethodOf(method) === null) throw new Error('Cách ship phải là mã ShineOn như standard-us, international')
    if (method !== undefined) patch.shippingMethod = method ? shippingMethodOf(method) : null
    if (body.readyOnCreate !== undefined) {
      if (typeof body.readyOnCreate !== 'boolean') throw new Error('readyOnCreate phải là true/false')
      patch.readyOnCreate = body.readyOnCreate
    }
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 400 })
  }
  return NextResponse.json(await viewOf(await saveShineonSettings(patch)))
}
