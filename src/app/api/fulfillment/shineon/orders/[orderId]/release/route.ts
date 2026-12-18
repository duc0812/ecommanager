import { NextRequest, NextResponse } from 'next/server'
import { forbidden } from '@/lib/api-auth'
import { requireOrderScope } from '@/lib/order-scope'
import { canHandoffToSupplier } from '@/lib/roles'
import { releaseShineonPush } from '@/lib/repos/shineon-push'
import { pushErrorResponse } from '@/lib/pgprints-http'

/** Takes a ShineOn order off hold: ShineOn then invoices it and makes it. Same right as sending the order. */
export async function POST(req: NextRequest, { params }: { params: { orderId: string } }) {
  const scope = await requireOrderScope(req, params.orderId)
  if ('error' in scope) return scope.error
  const { user } = scope
  if (!canHandoffToSupplier(user.role, user.permissions)) return forbidden('Chỉ Admin hoặc người có quyền CSV Export được cho đơn ShineOn sản xuất.')
  const body = await req.json().catch(() => null)
  if (!body || body.confirm !== true) return NextResponse.json({ error: 'Cần xác nhận cho sản xuất (confirm: true)', code: 'NOT_CONFIRMED' }, { status: 400 })
  try {
    return NextResponse.json(await releaseShineonPush(params.orderId, user.id))
  } catch (e) {
    return pushErrorResponse(e)
  }
}
