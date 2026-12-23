import { NextRequest, NextResponse } from 'next/server'
import { forbidden } from '@/lib/api-auth'
import { requireOrderScope } from '@/lib/order-scope'
import { canHandoffToSupplier } from '@/lib/roles'
import { pushPressifyOrder } from '@/lib/repos/pressify-push'
import { pushErrorResponse } from '@/lib/pgprints-http'

export async function POST(req: NextRequest, { params }: { params: { orderId: string } }) {
  const scope = await requireOrderScope(req, params.orderId)
  if ('error' in scope) return scope.error
  const { user } = scope
  if (!canHandoffToSupplier(user.role, user.permissions)) return forbidden('Chỉ Admin hoặc người có quyền CSV Export được gửi đơn sang xưởng.')
  const body = await req.json().catch(() => null)
  if (!body || body.confirm !== true) return NextResponse.json({ error: 'Cần xác nhận gửi đơn (confirm: true)', code: 'NOT_CONFIRMED' }, { status: 400 })
  if (typeof body.payloadHash !== 'string' || !body.payloadHash) {
    return NextResponse.json({ error: 'Thiếu payloadHash của bản xem trước', code: 'NO_HASH' }, { status: 400 })
  }
  try {
    return NextResponse.json(await pushPressifyOrder(params.orderId, { payloadHash: body.payloadHash, userId: user.id }))
  } catch (e) {
    return pushErrorResponse(e)
  }
}
