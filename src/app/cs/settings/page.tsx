'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Sidebar from '@/components/Sidebar'
import { RoleGate } from '@/components/RoleGate'
import { CATEGORY_LABELS } from '@/lib/cs/labels'
import { CS_CATEGORIES, CS_URGENCIES } from '@/lib/cs/triage'
import { URGENCY_LABELS } from '@/lib/cs/labels'
import { fmtDate } from '@/components/cs/UrgencyChip'
import { secretStatusLabel } from '@/lib/secret-view'

type View = {
  freshdeskDomain: string; llmProvider: 'anthropic' | 'kie'; model: string; pollEnabled: boolean; killSwitch: boolean; autoReplyEnabled: boolean; autoReplyCategories: string[]; autoReplyDailyCap: number
  notifyLevels: string[]; productionDays: number; shippingDays: number; syncUpdatedSince: string | null
  reviewEnabled: boolean; weeklyReport: boolean; reviewModel: string | null; llmDailyCallCap: number
  afterHoursAutoReply: boolean; afterHoursCategories: string[]; businessHoursStart: number; businessHoursEnd: number; weekendIsAfterHours: boolean; workSaturdayAnchor: string | null; autoVerifyShopApp: boolean; shopAppVerifyFrom: string | null; reviewOutreachEnabled: boolean; judgemeShopDomain: string
  nineRouterEnabled: boolean; nineRouterModel: string; hasNineRouterApiKey: boolean; nineRouterApiKeyMasked?: string | null; directApiEnabled: boolean
  hasFreshdeskApiKey: boolean; freshdeskApiKeyMasked?: string | null; hasAnthropicApiKey: boolean; anthropicApiKeyMasked?: string | null; hasKieApiKey: boolean; kieApiKeyMasked?: string | null; hasJudgemeApiToken: boolean; judgemeApiTokenMasked?: string | null
}
type NineRouterInfo = { url: string; lastOkAt: string | null; lastErrorAt: string | null; lastError: string | null; fallbackUntil: string | null } | null
type LastRun = { ranAt: string; ticketsSeen: number; analysed: number; autoReplied: number; fdRequests: number; error: string | null } | null

export default function CsSettingsPage() {
  const [view, setView] = useState<View | null>(null)
  const [lastRun, setLastRun] = useState<LastRun>(null)
  const [nineRouter, setNineRouter] = useState<NineRouterInfo>(null)
  const [form, setForm] = useState<Partial<View>>({})
  const [secrets, setSecrets] = useState({ freshdeskApiKey: '', anthropicApiKey: '', kieApiKey: '', judgemeApiToken: '', nineRouterApiKey: '' })
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [backfill, setBackfill] = useState<{ last: any; remaining: number; running?: boolean } | null>(null)

  const load = useCallback(async () => {
    const data = await fetch('/api/cs/settings').then(r => r.json()).catch(() => ({}))
    if (data.settings) { setView(data.settings); setForm(data.settings) }
    setLastRun(data.lastRun ?? null)
    setNineRouter(data.nineRouter ?? null)
    fetch('/api/cs/review/backfill').then(r => r.json()).then(setBackfill).catch(() => {})
  }, [])
  useEffect(() => { load() }, [load])

  async function save() {
    setBusy('save')
    setMessage(null)
    const body = { ...form, ...(secrets.freshdeskApiKey ? { freshdeskApiKey: secrets.freshdeskApiKey } : {}), ...(secrets.anthropicApiKey ? { anthropicApiKey: secrets.anthropicApiKey } : {}), ...(secrets.kieApiKey ? { kieApiKey: secrets.kieApiKey } : {}), ...(secrets.judgemeApiToken ? { judgemeApiToken: secrets.judgemeApiToken } : {}), ...(secrets.nineRouterApiKey ? { nineRouterApiKey: secrets.nineRouterApiKey } : {}) }
    const res = await fetch('/api/cs/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { setMessage(data.error ?? 'Lưu thất bại (cần quyền Super Admin)'); return }
    setSecrets({ freshdeskApiKey: '', anthropicApiKey: '', kieApiKey: '', judgemeApiToken: '', nineRouterApiKey: '' })
    setMessage('Đã lưu.')
    load()
  }

  async function test() {
    setBusy('test')
    setMessage(null)
    const res = await fetch('/api/cs/settings/test', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { setMessage(data.error ?? 'Không test được'); return }
    setMessage(`Freshdesk: ${data.freshdesk.ok ? `OK (${data.freshdesk.tickets} ticket trong 1h)` : data.freshdesk.error} · Model: ${data.llm.ok ? 'OK' : data.llm.error}${data.nineRouter ? ` · 9router: ${data.nineRouter.ok ? 'OK' : data.nineRouter.error}` : ''} · Judge.me: ${data.judgeme?.ok ? 'OK' : data.judgeme?.error ?? '—'}`)
  }

  async function resend() {
    setBusy('resend')
    setMessage(null)
    const res = await fetch('/api/cs/notify/resend', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    setMessage(res.ok ? `Đã gửi ${data.sent} thông báo${data.failed ? `, lỗi ${data.failed}` : ''}.` : (data.error ?? 'Không gửi được'))
  }

  async function runBackfill() {
    setBusy('backfill')
    setMessage(null)
    const res = await fetch('/api/cs/review/backfill', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { setMessage(data.error ?? 'Không chạy được'); return }
    setMessage(data.started ? `Backfill đang chạy nền (${data.remaining} ticket, 20 ticket/lô, tự chạy tới khi xong hoặc chạm trần ngày).` : 'Không còn ticket nào cần chấm.')
    setBackfill(b => (b ? { ...b, running: data.started } : b))
  }

  useEffect(() => {
    if (!backfill?.running) return
    const id = setInterval(async () => {
      try {
        const b = await (await fetch('/api/cs/review/backfill')).json()
        setBackfill(b)
        if (!b.running) setMessage(`Backfill xong: còn ${b.remaining} ticket${b.last?.capReached ? ' (chạm trần ngày — mai chạy tiếp)' : ''}${b.last?.failed?.length ? ` · ${b.last.failed.length} ticket model không chấm được` : ''}.`)
      } catch {}
    }, 5000)
    return () => clearInterval(id)
  }, [backfill?.running])

  const toggleIn = (key: 'autoReplyCategories' | 'notifyLevels' | 'afterHoursCategories', value: string) => {
    const list = (form[key] ?? []) as string[]
    setForm({ ...form, [key]: list.includes(value) ? list.filter(x => x !== value) : [...list, value] })
  }

  const input = (label: string, key: keyof View, type: 'text' | 'number' = 'text') => (
    <label className="block">
      <span className="text-label-sm text-on-surface-variant">{label}</span>
      <input type={type} value={(form[key] as any) ?? ''} onChange={e => setForm({ ...form, [key]: type === 'number' ? Number(e.target.value) : e.target.value })} className="mt-xs w-full rounded-lg border border-outline-variant/40 bg-surface px-md py-sm text-body-sm" />
    </label>
  )
  const check = (label: string, key: keyof View, danger = false) => (
    <label className={`flex items-center gap-sm text-body-sm ${danger ? 'text-error' : ''}`}>
      <input type="checkbox" checked={!!form[key]} onChange={e => setForm({ ...form, [key]: e.target.checked })} /> {label}
    </label>
  )
  const card = (title: string, children: React.ReactNode) => (
    <section className="rounded-xl border border-outline-variant/20 bg-surface-container-lowest shadow-card">
      <div className="border-b border-outline-variant/20 px-lg py-md"><h3 className="text-headline-sm text-primary">{title}</h3></div>
      <div className="space-y-md p-lg">{children}</div>
    </section>
  )

  return (
    <RoleGate>
    <div className="flex min-h-screen bg-surface">
      <Sidebar />
      <main className="ml-0 lg:ml-[280px] mt-14 lg:mt-0 flex-1 p-xl">
        <header className="mb-lg flex flex-wrap items-end justify-between gap-md">
          <div>
            <p className="text-label-sm uppercase tracking-wider text-on-surface-variant">Customer Service</p>
            <h2 className="text-display-md font-bold text-primary">Cài đặt CS</h2>
            <p className="mt-xs text-body-md text-on-surface-variant">Khoá API, phạm vi agent được tự trả lời, thông báo.</p>
          </div>
          <div className="flex gap-sm">
            <button onClick={test} disabled={busy !== null} className="rounded-lg border border-outline-variant/40 px-lg py-sm text-label-md text-primary disabled:opacity-50">{busy === 'test' ? 'Đang test…' : 'Test kết nối'}</button>
            <button onClick={save} disabled={busy !== null || !view} className="rounded-lg bg-secondary px-lg py-sm text-label-md text-on-secondary disabled:opacity-50">{busy === 'save' ? 'Đang lưu…' : 'Lưu'}</button>
          </div>
        </header>
        {message && <p className="mb-md rounded-lg bg-surface-container px-md py-sm text-body-sm text-on-surface-variant">{message}</p>}

        {view && (
          <div className="grid grid-cols-1 gap-lg xl:grid-cols-2">
            {card('Freshdesk', <>
              {input('Domain (phần trước .freshdesk.com)', 'freshdeskDomain')}
              <label className="block">
                <span className="text-label-sm text-on-surface-variant">API key · {secretStatusLabel(view.hasFreshdeskApiKey, view.freshdeskApiKeyMasked)}</span>
                <input type="password" value={secrets.freshdeskApiKey} onChange={e => setSecrets({ ...secrets, freshdeskApiKey: e.target.value })} placeholder="Dán key mới để thay" className="mt-xs w-full rounded-lg border border-outline-variant/40 bg-surface px-md py-sm text-body-sm" />
              </label>
              <p className="text-label-sm text-on-surface-variant">Mốc đồng bộ: {view.syncUpdatedSince ? fmtDate(view.syncUpdatedSince, true) : 'chưa chạy (lần đầu lấy 7 ngày)'}</p>
            </>)}

            {card('Model phân tích', <>
              {check('Gọi API trực tiếp (Kie / Anthropic ở khung này)', 'directApiEnabled')}
              {!form.directApiEnabled && (
                <p className="rounded-lg bg-error-container px-md py-sm text-label-sm text-on-error-container">
                  {form.nineRouterEnabled
                    ? 'API trực tiếp đang tắt: CS chỉ gọi model qua 9router. 9router lỗi thì ticket chờ vòng sau, không gọi Kie / Anthropic.'
                    : 'API trực tiếp và 9router đều đang tắt: CS chỉ đồng bộ ticket, không phân tích, không tự trả lời.'}
                </p>
              )}
              <div className="flex gap-lg text-body-sm">
                <label className="flex items-center gap-sm"><input type="radio" name="llmProvider" checked={form.llmProvider === 'kie'} onChange={() => setForm({ ...form, llmProvider: 'kie' })} /> Kie.ai (api.kie.ai/claude)</label>
                <label className="flex items-center gap-sm"><input type="radio" name="llmProvider" checked={form.llmProvider === 'anthropic'} onChange={() => setForm({ ...form, llmProvider: 'anthropic' })} /> Anthropic trực tiếp</label>
              </div>
              <label className="block">
                <span className="text-label-sm text-on-surface-variant">Kie API key · {secretStatusLabel(view.hasKieApiKey, view.kieApiKeyMasked)}</span>
                <input type="password" value={secrets.kieApiKey} onChange={e => setSecrets({ ...secrets, kieApiKey: e.target.value })} placeholder="Dán key mới để thay" className="mt-xs w-full rounded-lg border border-outline-variant/40 bg-surface px-md py-sm text-body-sm" />
                <span className="text-label-sm text-on-surface-variant">Key phải được bật quyền model chat (Claude) tại kie.ai/api-key — bấm &quot;Test kết nối&quot; để kiểm tra.</span>
              </label>
              <label className="block">
                <span className="text-label-sm text-on-surface-variant">Anthropic API key · {secretStatusLabel(view.hasAnthropicApiKey, view.anthropicApiKeyMasked)}</span>
                <input type="password" value={secrets.anthropicApiKey} onChange={e => setSecrets({ ...secrets, anthropicApiKey: e.target.value })} placeholder="sk-ant-…" className="mt-xs w-full rounded-lg border border-outline-variant/40 bg-surface px-md py-sm text-body-sm" />
              </label>
              {input('Model (slug trên Kie: gpt-6.1-sol, gpt-6-luna, claude-opus-5-5…; Anthropic trực tiếp chỉ nhận claude-*)', 'model')}
            </>)}

            {card('9router (máy văn phòng)', <>
              {check('Gọi model qua 9router trước; 9router lỗi thì tự dùng model ở khung "Model phân tích" (khi API trực tiếp đang bật)', 'nineRouterEnabled')}
              {input('Model trên 9router (vd. cx/gpt-6.1-sol) — dùng cho cả phân tích, điều tra, chấm trả lời', 'nineRouterModel')}
              <label className="block">
                <span className="text-label-sm text-on-surface-variant">Key 9router (để trống nếu 9router không bật key) · {secretStatusLabel(view.hasNineRouterApiKey, view.nineRouterApiKeyMasked)}</span>
                <input type="password" value={secrets.nineRouterApiKey} onChange={e => setSecrets({ ...secrets, nineRouterApiKey: e.target.value })} placeholder="Dán key mới để thay" className="mt-xs w-full rounded-lg border border-outline-variant/40 bg-surface px-md py-sm text-body-sm" />
              </label>
              {nineRouter && (
                <div className="space-y-xs text-label-sm text-on-surface-variant">
                  <p>Địa chỉ: {nineRouter.url} (đường hầm SSH từ máy văn phòng; máy tắt hoặc 9router tắt thì CS dùng model dự phòng)</p>
                  <p>Trả lời được lần cuối: {nineRouter.lastOkAt ? fmtDate(nineRouter.lastOkAt, true) : 'chưa có'}</p>
                  {nineRouter.lastError && <p className="text-error">Lỗi gần nhất ({nineRouter.lastErrorAt ? fmtDate(nineRouter.lastErrorAt, true) : '—'}): {nineRouter.lastError}</p>}
                  {nineRouter.fallbackUntil && <p className="text-error">Đang dùng model dự phòng tới {fmtDate(nineRouter.fallbackUntil, true)}, sau đó thử lại 9router.</p>}
                </div>
              )}
            </>)}

            {card('Agent', <>
              {check('Tự đồng bộ Freshdesk mỗi 2 phút', 'pollEnabled')}
              {check('KILL SWITCH — chặn mọi thư agent tự gửi', 'killSwitch', true)}
              {check('Cho phép agent tự trả lời khách', 'autoReplyEnabled')}
              <div>
                <p className="text-label-sm text-on-surface-variant">Loại ticket agent được tự trả lời (loại ngoài &quot;Hỏi đơn hàng&quot; cần có case đang dùng trong thư viện)</p>
                <div className="mt-xs grid grid-cols-2 gap-xs">
                  {CS_CATEGORIES.filter(c => c !== 'SPAM').map(c => (
                    <label key={c} className="flex items-center gap-sm text-body-sm"><input type="checkbox" checked={(form.autoReplyCategories ?? []).includes(c)} onChange={() => toggleIn('autoReplyCategories', c)} /> {CATEGORY_LABELS[c]}</label>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-md">
                {input('Tối đa thư tự gửi / ngày', 'autoReplyDailyCap', 'number')}
                {input('Ngày sản xuất', 'productionDays', 'number')}
                {input('Ngày vận chuyển', 'shippingDays', 'number')}
              </div>
            </>)}

            {card('Trực ngoài giờ', <>
              {check('Agent tự trả lời khách ngoài giờ hành chính (giờ Việt Nam)', 'afterHoursAutoReply')}
              <div className="grid grid-cols-3 gap-md">
                {input('Giờ bắt đầu làm việc (0–23)', 'businessHoursStart', 'number')}
                {input('Giờ kết thúc làm việc (0–23)', 'businessHoursEnd', 'number')}
              </div>
              {check('Thứ 7 & Chủ nhật tính là ngoài giờ', 'weekendIsAfterHours')}
              {check('Tự gửi email xác minh custom cho đơn Shop App (mỗi khách một email, mỗi dòng hỏi một lần)', 'autoVerifyShopApp')}
              <label className="block text-body-sm">
                <span className="text-label-sm text-on-surface-variant">Chỉ xác minh đơn Shop App đặt từ ngày (giờ VN; để trống = mọi đơn chưa gửi xưởng)</span>
                <input type="date" value={form.shopAppVerifyFrom ?? ''} onChange={e => setForm({ ...form, shopAppVerifyFrom: e.target.value || null })} className="mt-xs block rounded-lg border border-outline-variant/40 bg-surface px-md py-xs" />
              </label>
              <label className="block text-body-sm">
                <span className="text-label-sm text-on-surface-variant">Thứ 7 đi làm cách tuần: chọn một thứ 7 đi làm (để trống = thứ 7 nào cũng nghỉ). Thứ 7 đi làm tính như ngày thường.</span>
                <input type="date" value={form.workSaturdayAnchor ?? ''} onChange={e => setForm({ ...form, workSaturdayAnchor: e.target.value || null })} className="mt-xs block rounded-lg border border-outline-variant/40 bg-surface px-md py-xs" />
              </label>
              <div>
                <p className="text-label-sm text-on-surface-variant">Loại ticket agent được tự trả lời ngoài giờ. Thư đưa lựa chọn cho khách, không ưu tiên hoàn tiền; ticket cần nhân sự làm tiếp sẽ về Pending và báo Telegram để sáng hôm sau xác nhận. Không bao giờ tự gửi khi khách doạ dispute, không tìm thấy đơn, đang có chỉ đạo admin, hoặc đã tự trả lời 2 lần trên ticket. Sau 24 giờ chờ nhân sự phản hồi, bot nhắc nội bộ qua Telegram và dừng tự gửi thư cho lượt chờ đó.</p>
                <div className="mt-xs grid grid-cols-2 gap-xs">
                  {CS_CATEGORIES.filter(c => c !== 'SPAM').map(c => (
                    <label key={c} className="flex items-center gap-sm text-body-sm"><input type="checkbox" checked={(form.afterHoursCategories ?? []).includes(c)} onChange={() => toggleIn('afterHoursCategories', c)} /> {CATEGORY_LABELS[c]}</label>
                  ))}
                </div>
              </div>
            </>)}

            {card('Review 1★ (Judge.me)', <>
              <label className="block">
                <span className="text-label-sm text-on-surface-variant">Judge.me private API token · {secretStatusLabel(view.hasJudgemeApiToken, view.judgemeApiTokenMasked)}</span>
                <input type="password" value={secrets.judgemeApiToken} onChange={e => setSecrets({ ...secrets, judgemeApiToken: e.target.value })} placeholder="Dán token mới để thay" className="mt-xs w-full rounded-lg border border-outline-variant/40 bg-surface px-md py-sm text-body-sm" />
                <span className="text-label-sm text-on-surface-variant">Lấy trong Judge.me → Settings → Integrations → Developers (private token). Lưu xong bấm &quot;Test kết nối&quot;.</span>
              </label>
              {input('Shop domain trên Judge.me', 'judgemeShopDomain')}
              {check('Tự liên hệ review 1★ (agent tự gửi email hỏi khách gặp vấn đề gì; tắt = chỉ soạn nháp lên board)', 'reviewOutreachEnabled')}
            </>)}

            {card('Đánh giá & điều tra', <>
              {check('Agent chấm điểm từng thư trả lời (review)', 'reviewEnabled')}
              {check('Tự viết bản đánh giá tuần (thứ Hai 08:00)', 'weeklyReport')}
              <div className="grid grid-cols-2 gap-md">
                {input('Model cho review/điều tra (trống = dùng model chính)', 'reviewModel')}
                {input('Trần số lần gọi model / ngày', 'llmDailyCallCap', 'number')}
              </div>
              <div className="rounded-lg bg-surface-container-low p-md text-body-sm">
                <p>Backfill lịch sử: {backfill ? `${backfill.remaining} ticket chưa chấm` : '…'}{backfill?.running ? ' · đang chạy nền…' : ''}{backfill?.last ? ` · lô cuối ${fmtDate(backfill.last.ranAt, true)}: chấm ${backfill.last.processed}` : ''}</p>
                <button onClick={runBackfill} disabled={busy !== null || !!backfill?.running || (backfill?.remaining ?? 0) === 0} className="mt-sm rounded-lg border border-outline-variant/40 px-lg py-sm text-label-md text-primary disabled:opacity-50">{backfill?.running ? 'Đang chấm nền…' : 'Chạy backfill (chạy nền tới khi xong)'}</button>
              </div>
            </>)}

            {card('Thông báo', <>
              <p className="text-label-sm text-on-surface-variant">Bắn Telegram khi ticket ở mức (bot cấu hình ở <Link href="/tools/resources" className="text-secondary">Tools → Resources</Link>)</p>
              <div className="flex flex-wrap gap-md">
                {CS_URGENCIES.map(u => (
                  <label key={u} className="flex items-center gap-sm text-body-sm"><input type="checkbox" checked={(form.notifyLevels ?? []).includes(u)} onChange={() => toggleIn('notifyLevels', u)} /> {URGENCY_LABELS[u]}</label>
                ))}
              </div>
              <p className="text-label-sm text-on-surface-variant">Digest 09:00 mỗi sáng: số ticket chờ xử lý theo mức.</p>
              <button onClick={resend} disabled={busy !== null} className="rounded-lg border border-outline-variant/40 px-lg py-sm text-label-md text-primary disabled:opacity-50">{busy === 'resend' ? 'Đang gửi…' : 'Bắn lại thông báo cho ticket đang chờ'}</button>
            </>)}

            {card('Lần chạy gần nhất', lastRun ? (
              <ul className="text-body-sm">
                <li>Lúc: {fmtDate(lastRun.ranAt, true)}</li>
                <li>Ticket đã xem: {lastRun.ticketsSeen} · phân tích: {lastRun.analysed} · agent trả lời: {lastRun.autoReplied} · request Freshdesk: {lastRun.fdRequests}</li>
                {lastRun.error && <li className="text-error">Lỗi: {lastRun.error}</li>}
              </ul>
            ) : <p className="text-body-sm text-on-surface-variant">Chưa chạy lần nào.</p>)}
          </div>
        )}
      </main>
    </div>
    </RoleGate>
  )
}
