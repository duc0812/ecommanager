'use client'
import { useCallback, useEffect, useState } from 'react'
import { useCurrentUser } from '@/components/RoleGate'
import { SupplierSkuMapTable } from '@/components/SupplierSkuMap'

type View = {
  hasApiKey: boolean; apiKeyMasked: string | null; shippingMethod: string | null; readyOnCreate: boolean
  skus: { sku: string; shineonSku: string | null; requiresDesign: boolean }[]; onHoldOrders: number; webhookUrl: string | null
}
type Check = { account: string | null; problems: string[]; skus: { shineonSku: string; title: string | null; baseCost: number | null; error: string | null }[] }
type Banner = { ok: boolean; text: string }

const URL = '/api/fulfillment/shineon/settings'
const button = 'inline-flex items-center gap-xs rounded-lg px-md py-xs text-body-sm font-semibold disabled:opacity-40'
const outline = `${button} border border-outline-variant/40 text-on-surface`
const field = 'mt-xs w-full border rounded-lg px-sm py-xs text-body-sm text-on-surface'
const usd = (n: number | null) => n == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)

async function send(url: string, method: 'POST' | 'PUT', body?: unknown): Promise<{ ok: boolean; error: string; data: any }> {
  try {
    const res = await fetch(url, {
      method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    const data = await res.json().catch(() => ({}))
    return { ok: res.ok, error: data.error ?? `Lỗi HTTP ${res.status}`, data }
  } catch {
    return { ok: false, error: 'Mất kết nối tới máy chủ', data: null }
  }
}

/** The ShineOn API token the tool sends orders with. Saving it moves ShineOn lines from CSV to the API. */
export default function ShineonSetupCard() {
  const { user, loading } = useCurrentUser()
  const isSuper = user?.role === 'SUPERADMIN'
  const [view, setView] = useState<View | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [method, setMethod] = useState('')
  const [readyOnCreate, setReadyOnCreate] = useState(false)
  const [check, setCheck] = useState<Check | null>(null)
  const [banner, setBanner] = useState<Banner | null>(null)
  const [busy, setBusy] = useState('')
  const [rows, setRows] = useState<any[] | null>(null)
  const [skus, setSkus] = useState<any[]>([])
  const [query, setQuery] = useState('')

  const show = useCallback((data: View) => {
    setView(data)
    setMethod(data.shippingMethod ?? '')
    setReadyOnCreate(data.readyOnCreate)
  }, [])

  const load = useCallback(async () => {
    const res = await fetch(URL).catch(() => null)
    if (!res?.ok) { setBanner({ ok: false, text: 'Không đọc được cài đặt ShineOn' }); return }
    show(await res.json())
  }, [show])

  useEffect(() => { if (isSuper) void load() }, [isSuper, load])

  async function save() {
    setBusy('save')
    setBanner(null)
    const r = await send(URL, 'PUT', { apiKey, shippingMethod: method, readyOnCreate })
    setBusy('')
    if (!r.ok) { setBanner({ ok: false, text: r.error }); return }
    show(r.data)
    setApiKey('')
    setBanner({ ok: true, text: 'Đã lưu. Bấm "Kiểm tra kết nối" để thử token, rồi "Ghép SKU".' })
  }

  async function test() {
    setBusy('test')
    setBanner(null)
    setCheck(null)
    const r = await send(`${URL}/test`, 'POST')
    setBusy('')
    if (!r.ok) { setBanner({ ok: false, text: r.error }); return }
    const c = r.data as Check
    setCheck(c)
    const bad = c.skus.filter(s => s.error)
    const notes = [...c.problems, ...bad.map(s => `${s.shineonSku}: ${s.error}`)]
    setBanner(notes.length > 0
      ? { ok: false, text: `Token đúng${c.account ? ` (${c.account})` : ''}, nhưng: ${notes.join('; ')}` }
      : { ok: true, text: `Kết nối được ShineOn${c.account ? ` (${c.account})` : ''}. Không có đơn nào được tạo.` })
    void load()
  }

  async function loadSkus() {
    setBusy('skus')
    setBanner(null)
    const q = query.trim()
    const res = await fetch(`/api/fulfillment/shineon/sku-map${q ? `?q=${encodeURIComponent(q)}` : ''}`).catch(() => null)
    const data = await res?.json().catch(() => null)
    setBusy('')
    if (!res?.ok) { setBanner({ ok: false, text: data?.error ?? 'Không đọc được SKU ShineOn' }); return }
    setSkus(data.supplierSkus)
    setRows(data.products)
    if (data.supplierSkus.length === 0) {
      setBanner({ ok: false, text: q ? `Không có SKU ShineOn nào khớp "${q}" (tài khoản có ${data.total} SKU)` : 'Tài khoản ShineOn chưa có SKU nào — tạo sản phẩm trên ShineOn trước' })
    }
  }

  async function remove() {
    if (!window.confirm('Gỡ API token ShineOn? Dòng ShineOn sẽ trở lại đường CSV.')) return
    setBusy('remove')
    setBanner(null)
    const r = await send(URL, 'PUT', { apiKey: null })
    setBusy('')
    if (!r.ok) { setBanner({ ok: false, text: r.error }); return }
    show(r.data)
    setCheck(null)
    setRows(null)
    setBanner({ ok: true, text: 'Đã gỡ API token ShineOn.' })
  }

  if (loading || !isSuper) return null
  const connected = !!view?.hasApiKey

  return (
    <div className="bg-surface-container-lowest rounded-xl shadow-card border border-outline-variant/20 mb-lg">
      <div className="flex items-center gap-sm px-lg py-md border-b border-outline-variant/20">
        <span className="material-symbols-outlined text-on-surface-variant">diamond</span>
        <h2 className="text-title-md">ShineOn (đẩy đơn qua API)</h2>
        {connected && <span className="ml-auto bg-on-tertiary-container/15 text-on-tertiary-container px-sm py-xs rounded-full text-label-sm">✓ Đã lưu token</span>}
      </div>
      <div className="p-lg space-y-md">
        {banner && (
          <div role="status" className={`rounded-lg px-md py-sm text-body-sm border ${banner.ok ? 'bg-secondary/5 border-secondary/30 text-secondary' : 'bg-error-container/40 border-error/30 text-error'}`}>
            {banner.text}
          </div>
        )}
        {!!view?.onHoldOrders && (
          <div role="status" className="rounded-lg px-md py-sm text-body-sm border bg-error-container/40 border-error/30 text-error">
            {view.onHoldOrders} đơn đang &quot;Tạm giữ&quot; trên ShineOn: chưa lập hoá đơn, chưa sản xuất. Mở đơn ở Duyệt sản xuất và bấm &quot;Cho sản xuất&quot;.
          </div>
        )}
        <p className="text-label-sm text-on-surface-variant">
          Lấy token ở app.shineon.com › API Configuration (chỉ dán ở đây, không gửi cho ai). Lưu xong, dòng ShineOn ở Duyệt sản xuất đi qua API thay vì CSV.
          Mỗi dòng gửi SKU ShineOn (SO-…) đã ghép bên dưới, kèm link file in đã duyệt nếu dòng có file. ShineOn báo giao hàng về tool, và tracking cũng được đọc mỗi đêm.
        </p>
        <div className="grid gap-sm md:grid-cols-3 max-w-3xl">
          <label className="text-label-sm text-on-surface-variant md:col-span-3">API token
            <input type="password" autoComplete="new-password" value={apiKey} onChange={e => setApiKey(e.target.value)}
              placeholder={view?.apiKeyMasked ? `Đã lưu ${view.apiKeyMasked}, để trống nếu không đổi` : 'eyJ0eXAiOiJKV1Qi…'} className={field} />
          </label>
          <label className="text-label-sm text-on-surface-variant">Cách ship
            <input value={method} onChange={e => setMethod(e.target.value)} placeholder="Để trống = ShineOn mặc định" className={field} />
          </label>
          <label className="text-label-sm text-on-surface-variant md:col-span-2 flex items-start gap-sm pt-md">
            <input type="checkbox" checked={readyOnCreate} onChange={e => setReadyOnCreate(e.target.checked)} className="mt-[3px]" />
            <span>Gửi xong cho sản xuất luôn (bỏ bước Tạm giữ). Mặc định tắt: đơn vào ShineOn ở trạng thái Tạm giữ, kiểm tra trên ShineOn rồi bấm &quot;Cho sản xuất&quot; trong tool.</span>
          </label>
        </div>
        <p className="text-label-sm text-on-surface-variant">Cách ship để trống thì ShineOn tự chọn (standard-us cho đơn Mỹ, international cho nước khác). Cột Ship của từng SKU ở Ghép SKU ghi đè ô này.</p>
        <div className="flex flex-wrap items-center gap-sm">
          <button type="button" className={`${button} bg-secondary text-on-secondary`} disabled={!!busy || (!connected && !apiKey.trim())} onClick={save}>{busy === 'save' ? 'Đang lưu…' : 'Lưu'}</button>
          <button type="button" className={outline} disabled={!!busy || !connected} onClick={test}>{busy === 'test' ? 'Đang kiểm tra…' : 'Kiểm tra kết nối'}</button>
          <button type="button" className={outline} disabled={!!busy || !connected} onClick={loadSkus}>{busy === 'skus' ? 'Đang tải…' : 'Ghép SKU'}</button>
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Lọc SKU / tên (tuỳ chọn)" aria-label="Lọc SKU ShineOn"
            className="border rounded-lg px-sm py-xs text-body-sm text-on-surface w-[220px]" />
          {connected && <button type="button" className={`${outline} ml-auto text-error`} disabled={!!busy} onClick={remove}>Gỡ token</button>}
        </div>
        {!rows && !!view?.skus.length && (
          <ul className="text-label-sm text-on-surface-variant space-y-xs">
            {view.skus.map(s => (
              <li key={s.sku}>
                <span className="font-mono">{s.sku}</span> → {s.shineonSku ? <span className="font-mono">{s.shineonSku}</span> : <span className="text-error">chưa ghép SKU ShineOn</span>}
                {!s.requiresDesign && <span> · hình có sẵn trên SKU, không cần file in</span>}
              </li>
            ))}
          </ul>
        )}
        {check && check.skus.filter(s => !s.error).map(s => (
          <p key={s.shineonSku} className="text-label-sm text-on-surface-variant">
            <span className="font-mono">{s.shineonSku}</span>: <b>{s.title ?? '—'}</b>, giá phôi {usd(s.baseCost)}.
          </p>
        ))}
        {rows && (
          <SupplierSkuMapTable name="ShineOn" rows={rows} skus={skus} shipHint="Ship để trống là cách ship ở trên."
            onRows={setRows} onError={text => setBanner({ ok: false, text })} />
        )}
        {view?.webhookUrl && <p className="text-label-sm text-on-surface-variant">ShineOn báo giao hàng về <span className="font-mono">{view.webhookUrl}</span> (link gửi kèm mỗi đơn, có khoá riêng).</p>}
      </div>
    </div>
  )
}
