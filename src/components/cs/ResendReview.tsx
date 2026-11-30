'use client'
import { useState } from 'react'
import type { resendForOrder } from '@/lib/cs/resend-orders'

export type ResendView = NonNullable<Awaited<ReturnType<typeof resendForOrder>>>
type Action = 'approve' | 'reject' | 'check'

export function ResendReview({ draft, refresh }: { draft: ResendView; refresh: () => Promise<void> }) {
  const [qty, setQty] = useState<Record<string, number>>(() => draft.items.length === 1 ? { [draft.items[0].id]: 1 } : {})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = draft.status === 'PENDING'
  const selection = draft.items.map(i => ({ id: i.id, qty: qty[i.id] ?? 0 })).filter(l => l.qty > 0)
  async function act(action: Action) {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/cs/resend-orders/' + draft.id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, selection }) })
      const result = await res.json()
      if (!res.ok) setError(result.error ?? 'Không xử lý được đơn resend')
      await refresh()
    } catch { setError('Mất kết nối. Tải lại ticket để kiểm tra trạng thái đơn.') }
    finally { setBusy(false) }
  }
  return <section className="mb-md space-y-sm rounded-xl border border-outline-variant/30 bg-surface-container-lowest p-lg shadow-card">
    <h3 className="text-headline-sm text-primary">Đơn resend · {draft.sourceNumber}</h3>
    {pending ? <>
      <p className="text-body-sm">Chờ duyệt · Chọn số lượng gửi lại cho từng sản phẩm. Để 0 cho món khách đã nhận đúng.</p>
      <p className="text-body-sm">Gửi đến {draft.shipTo}</p>
      {draft.items.map(i => <label key={i.id} className="flex items-center justify-between gap-md text-body-sm">
        <span>{i.title} {i.variant} {i.personalization && <small className="block">{i.personalization}</small>}</span>
        <input className="w-16 rounded border px-sm py-xs" type="number" min={0} max={i.qty} step={1} value={qty[i.id] ?? 0}
          onChange={e => setQty({ ...qty, [i.id]: Number(e.target.value) })} />
      </label>)}
      <div className="flex gap-md">
        <button disabled={busy || !selection.length} onClick={() => act('approve')} className="rounded-lg bg-secondary px-lg py-sm text-on-secondary disabled:opacity-50">Duyệt gửi đơn resend</button>
        <button disabled={busy} onClick={() => act('reject')} className="text-secondary">Từ chối</button>
      </div>
    </> : draft.status === 'SUBMITTING' ? <button disabled={busy} onClick={() => act('check')} className="text-secondary">Đối chiếu đơn đã gửi sang Shopify</button>
      : <p className="text-body-sm">{draft.status === 'REJECTED' ? 'Nhân sự đã từ chối gửi lại.' : draft.status === 'APPROVED_MANUAL' ? 'Đã duyệt · Fulfillment nhận đơn trong bảng Việc CS để đặt gửi lại.' : 'Đã duyệt · Đơn Shopify ' + draft.shopifyNumber}</p>}
    {error && <p role="alert" className="text-body-sm text-error">{error}</p>}
  </section>
}
