import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-auth'
import { ShineonError } from '@/lib/shineon'
import { getShineonSettings } from '@/lib/shineon-settings'
import { checkShineonConnection } from '@/lib/repos/shineon-push'
import { safeErrorText } from '@/lib/store-jobs'

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ('error' in auth) return auth.error
  const settings = await getShineonSettings()
  if (!settings.apiKey) return NextResponse.json({ error: 'Chưa lưu API token ShineOn' }, { status: 400 })
  try {
    return NextResponse.json({ ok: true, ...(await checkShineonConnection()) })
  } catch (e) {
    const upstream = e instanceof ShineonError ? e.status : 0
    const reason = safeErrorText(e, [settings.apiKey])
    return NextResponse.json({ error: `Kết nối ShineOn thất bại: ${reason}`, upstreamStatus: upstream }, { status: upstream === 0 ? 504 : 502 })
  }
}
