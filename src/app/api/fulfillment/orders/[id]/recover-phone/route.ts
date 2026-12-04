import { NextRequest, NextResponse } from 'next/server'
import { requireApiAccess } from '@/lib/api-auth'
import { requireOrderScope } from '@/lib/order-scope'
import { recoverOrderPhone } from '@/lib/repos/order-phone'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireApiAccess(req)
  if ('error' in auth) return auth.error
  const scope = await requireOrderScope(req, params.id)
  if ('error' in scope) return scope.error
  try {
    const result = await recoverOrderPhone(params.id)
    return NextResponse.json(result, { status: result.status === 'not_found' ? 404 : 200 })
  } catch {
    return NextResponse.json({ error: 'Chưa đọc được SĐT từ Shopify. Kiểm tra kết nối store rồi thử lại.' }, { status: 502 })
  }
}
