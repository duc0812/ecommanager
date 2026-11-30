import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { requireOrderInScope } from '@/lib/store-scope'
import { reviewResend } from '@/lib/cs/resend-orders'

const Input = z.object({
  action: z.enum(['approve', 'reject', 'check']),
  selection: z.array(z.object({ id: z.string(), qty: z.number().int().positive() })).default([]),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const draft = await prisma.csResendOrder.findUnique({ where: { id: params.id } })
  if (!draft) return NextResponse.json({ error: 'Không tìm thấy đơn resend' }, { status: 404 })
  const auth = await requireOrderInScope(req, draft.sourceOrderId)
  if ('error' in auth) return auth.error
  const input = Input.safeParse(await req.json().catch(() => null))
  if (!input.success) return NextResponse.json({ error: 'Dữ liệu duyệt không hợp lệ' }, { status: 400 })
  try {
    await reviewResend(draft, input.data.action, input.data.selection, auth.user)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Chưa duyệt được đơn resend' }, { status: 409 })
  }
}
