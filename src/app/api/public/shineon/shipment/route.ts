import { NextRequest, NextResponse } from 'next/server'
import { handleShipmentNotification, isShipmentWebhookKey } from '@/lib/repos/shineon-push'

export const dynamic = 'force-dynamic'

/** ShineOn's shipment notification (the shipment_notification_url sent with each order). It only triggers a refresh. */
export async function POST(req: NextRequest) {
  if (!isShipmentWebhookKey(req.nextUrl.searchParams.get('key'))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ ok: true, ignored: 'invalid body' })
  try {
    return NextResponse.json({ ok: true, ...(await handleShipmentNotification(body)) })
  } catch (e: any) {
    console.error('[shineon] shipment notification failed', e?.message ?? e)
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
