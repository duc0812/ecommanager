import { NextRequest, NextResponse } from 'next/server'
import { requireTaskScope } from '@/lib/order-scope'
import { LineFixError, sendBondreFix } from '@/lib/design-tasks'

export async function POST(req: NextRequest, { params }: { params: { key: string } }) {
  const scope = await requireTaskScope(req, params.key)
  if ('error' in scope) return scope.error
  const body = await req.json().catch(() => null)
  if (body?.confirm !== true || typeof body.version !== 'string') {
    return NextResponse.json({ error: 'Cần xác nhận phiên bản design đã duyệt.' }, { status: 400 })
  }
  try {
    const notice = await sendBondreFix(params.key, scope.user, body.version)
    return NextResponse.json({ verified: true, notice })
  } catch (e) {
    if (e instanceof LineFixError) return NextResponse.json({ error: e.message }, { status: e.status })
    return NextResponse.json({ error: 'Chưa xác nhận được file mới trên Bondre. Tải lại để kiểm tra.' }, { status: 500 })
  }
}
