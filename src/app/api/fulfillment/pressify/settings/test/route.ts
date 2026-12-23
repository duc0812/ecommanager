import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/api-auth'
import { pressifyKey } from '@/lib/pressify-settings'
import { testKey, PressifyError } from '@/lib/pressify'

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => null)
  const key = typeof body?.storeId === 'string' && await pressifyKey(body.storeId)
  if (!key) return NextResponse.json({ error: 'Store này chưa lưu khóa Pressify' }, { status: 400 })
  try {
    await testKey(key)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return NextResponse.json({ error: e instanceof PressifyError ? e.message : 'Không kết nối được Pressify' }, { status: 502 })
  }
}
