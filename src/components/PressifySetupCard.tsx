'use client'
import { useEffect, useState, type ComponentProps } from 'react'
import { SupplierSkuMapTable } from '@/components/SupplierSkuMap'

type Settings = {
  canEdit: boolean; supplierId: string | null
  stores: { id: string; name: string; shop: string; hasApiKey: boolean; apiKeyMasked?: string }[]
}
type Mapping = {
  supplierSkus: ComponentProps<typeof SupplierSkuMapTable>['skus']
  products: ComponentProps<typeof SupplierSkuMapTable>['rows']
}
const base = '/api/fulfillment/pressify/'
const field = 'w-full mt-xs px-sm py-sm rounded-lg border border-outline-variant/50 text-body-sm bg-surface-container-lowest'
const button = 'rounded-lg px-md py-sm text-label-md font-semibold disabled:opacity-40'
const outline = `${button} border border-outline-variant/40 text-secondary hover:bg-secondary/5`

async function request(path: string, method = 'GET', body?: unknown) {
  const res = await fetch(base + path, {
    method, cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw new Error(data?.error || 'Không đọc được phản hồi của máy chủ')
  return data
}

export default function PressifySetupCard() {
  const [view, setView] = useState<Settings | null>(null)
  const [storeId, setStore] = useState('')
  const [apiKey, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [map, setMap] = useState<Mapping | null>(null)
  const [query, setQuery] = useState('')
  const [variant, setVariant] = useState('')
  const [price, setPrice] = useState('')

  useEffect(() => {
    request('settings').then((data: Settings) => {
      setView(data)
      if (data.stores.length === 1) setStore(data.stores[0].id)
      if (window.location.hash === '#pressify') requestAnimationFrame(() => document.getElementById('pressify')?.scrollIntoView())
    }).catch(() => {})
  }, [])

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setResult('')
    try { await action() } catch (e: any) { setError(e.message || 'Không kết nối được máy chủ') }
    finally { setBusy(false) }
  }

  if (!view) return null
  const store = view.stores.find(s => s.id === storeId)
  const connected = store?.hasApiKey
  const matches = map?.supplierSkus.filter(s => `${s.skuName} ${s.productName}`.toLowerCase().includes(query.trim().toLowerCase())) ?? []
  const selected = matches.find(s => s.skuName === variant)
  const load = async () => setMap(await request('sku-map'))
  const save = async (key: string | null) => {
    setView(await request('settings', 'PUT', { storeId, apiKey: key }))
    setKey('')
    setResult(key ? `Đã kiểm tra kết nối và lưu khóa cho ${store?.name}.` : `Đã gỡ khóa của ${store?.name}.`)
  }

  return (
    <section id="pressify" className="bg-surface-container-lowest rounded-xl shadow-card border border-outline-variant/20 mb-lg">
      <div className="flex items-center gap-sm px-lg py-md border-b border-outline-variant/20">
        <span className="material-symbols-outlined text-on-surface-variant">local_shipping</span>
        <h2 className="text-title-md">Pressify</h2>
        {connected && <span className="ml-auto text-label-sm text-secondary">Đã lưu khóa {store.apiKeyMasked}</span>}
      </div>
      <div className="p-lg space-y-md text-body-sm">
        <p>Lấy Store API key ở Pressify › Dashboard › Stores. Mỗi store Shopify dùng khóa đã lưu riêng cho store đó.
          Kiểm tra kết nối chỉ đọc danh sách đơn. Gửi đơn thật tại Duyệt sản xuất.</p>
        <div className="grid gap-md md:grid-cols-2 max-w-4xl">
          <label>Store Shopify
            <select className={field} disabled={busy} value={storeId} onChange={e => { setStore(e.target.value); setKey(''); setError(''); setResult('') }}>
              <option value="">Chọn store</option>
              {view.stores.map(s => <option value={s.id} key={s.id}>{s.name} · {s.shop}{s.hasApiKey ? ' ✓' : ''}</option>)}
            </select>
          </label>
          {view.canEdit && <label>Store API key
            <input type="password" className={field} autoComplete="new-password" placeholder={connected ? 'Nhập khóa mới khi cần thay' : 'Dán khóa của store Pressify'}
              disabled={!store || busy} value={apiKey} onChange={e => setKey(e.target.value)} />
          </label>}
        </div>
        <div className="flex flex-wrap gap-sm">
          {view.canEdit && <button type="button" className={`${button} bg-secondary text-on-secondary`} disabled={busy || !store || !apiKey.trim()} onClick={() => run(() => save(apiKey))}>Kiểm tra và lưu</button>}
          <button type="button" className={outline} disabled={busy || !connected || !!apiKey} onClick={() => run(async () => {
            await request('settings/test', 'POST', { storeId }); setResult(`Kết nối Pressify thành công cho ${store?.name}.`)
          })}>Kiểm tra khóa đã lưu</button>
          <button type="button" disabled={busy || !view.supplierId} className={outline} onClick={() => run(load)}>{map ? 'Tải lại catalog' : 'Catalog và ghép SKU'}</button>
          {view.canEdit && connected && <button type="button" disabled={busy} className={`${button} text-error`} onClick={() => {
            if (window.confirm(`Gỡ khóa Pressify của ${store.name}? Gửi đơn và đồng bộ tracking của store này sẽ dừng.`)) void run(() => save(null))
          }}>Gỡ khóa</button>}
        </div>
        {!view.supplierId && <p className="text-error">Cần thêm xưởng có mã pressify trong <a className="underline" href="/fulfillment/suppliers">danh sách nhà cung cấp</a>.</p>}
        {busy && <p role="status">Đang kiểm tra…</p>}
        {error ? <p role="alert" className="text-error">{error}</p> : result && <p role="status" className="text-secondary">{result}</p>}
        {map && <>
          <div className="border-t border-outline-variant/20 pt-md space-y-sm">
            <h3 className="font-semibold">Catalog Pressify · {map.supplierSkus.length} biến thể</h3>
            <p className="text-on-surface-variant">SKU dùng chung cho các store. Mã PF- theo variant_id dùng cho biến thể thiếu SKU. Nhập giá phôi theo hạng tài khoản. Khi Pressify đã thu tiền, chi phí thực sẽ được cập nhật theo đơn.</p>
            <div className="grid gap-sm md:grid-cols-3">
              <label>Tìm sản phẩm, màu, size hoặc mã
                <input type="search" value={query} className={field} onChange={e => { setQuery(e.target.value); setVariant(''); setPrice('') }} />
              </label>
              <label className="md:col-span-2 min-w-0">Biến thể ({matches.length})
                <select className={field} value={variant} onChange={e => { setVariant(e.target.value); setPrice('') }}>
                  <option value="">Chọn biến thể Pressify</option>
                  {matches.map(s => <option key={s.skuName} value={s.skuName}>{s.skuName} · {s.productName}</option>)}
                </select>
              </label>
            </div>
            {selected && view.canEdit && <div className="flex flex-wrap gap-sm items-end">
              <label>Giá phôi (USD)<input type="number" min="0.01" step="0.01" className={field} value={price} onChange={e => setPrice(e.target.value)} /></label>
              <button type="button" className={outline} disabled={busy || !(Number(price) > 0)} onClick={() => run(async () => {
                await request('sku-map', 'POST', { variantId: Number(variant), sku: selected.skuCode, baseCost: Number(price) })
                setResult(`Đã thêm ${selected.skuCode} và ghép variant_id ${variant}.`)
                setPrice(''); setVariant(''); await load()
              })}>Thêm SKU {selected.skuCode}</button>
            </div>}
          </div>
          {!!map.products.length && <SupplierSkuMapTable name="Pressify" rows={map.products} skus={map.supplierSkus}
            shipOptions={[{ value: '', label: 'Standard (mặc định)' }, { value: 'standard', label: 'Standard' }, { value: 'priority', label: 'Priority' }]}
            shipHint="Dùng variant_id dạng số. Kiểm tra cả màu và size trước khi lưu."
            onError={setError} onRows={products => { setMap({ ...map, products }); setError(''); setResult('Đã cập nhật SKU.') }} />}
        </>}
      </div>
    </section>
  )
}
