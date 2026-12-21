'use client'
import { useCallback, useEffect, useState } from 'react'
import type { SupplierFixList, SupplierFixRow } from './types'
import { LINE_FIX_REASONS, FIX_NOT_IN_FOLDER_MESSAGE, SUPPLIER_LINK_KINDS, SUPPLIER_LINK_LABELS, supplierLinkMessage } from '@/lib/line-fix'
import { StoreLabel } from '@/components/StoreFilter'
import { copyText, postJson, requestJson, taskUrl } from './model'
import { ErrorBanner, ExtLink, Icon, Pill, STATUS_META, btn, card, chip, fmtDate, fmtDateTime, iconBtn } from './ui'

const ALL = 'ALL'
const NO_REASON = 'none'
type Kind = 'waiting' | 'told' | 'fixing'
const NO_HELD_LINK = '(chưa ghi nhận link nào xưởng đang giữ)'

function LinkWithCopy({ href, label, strong, taskKey, onCopy }: { href: string; label: string; strong?: boolean; taskKey: string; onCopy: (link: string) => void }) {
  return (
    <span className="flex items-center gap-xs min-w-0 max-w-full">
      <span className={`truncate ${strong ? 'font-semibold' : ''}`}><ExtLink href={href}>{label}</ExtLink></span>
      <button type="button" className={iconBtn} aria-label={`Chép ${label.toLowerCase()} ${taskKey}`} title="Chép link" onClick={() => onCopy(href)}>
        <Icon name="content_copy" className="text-[16px]" />
      </button>
    </span>
  )
}

/**
 * What staff do for a row. SAME_FOLDER: the folder the supplier holds, to point it at. NEW_LINK: the task folder to send, and
 * the link the supplier holds struck through so it can be told which one to drop. Neither is offered until the folder holds
 * the fix; a row already told shows the link that was told.
 */
function SupplierAction({ r, told, onCopy }: { r: SupplierFixRow; told: boolean; onCopy: (link: string) => void }) {
  if (r.bondre) return (
    <>
      <Pill tone={r.bondre.verified ? 'ok' : 'warn'}>{r.bondre.verified ? 'Đã xác nhận trên Bondre' : told ? 'Đã báo thủ công' : 'Chưa xác nhận trên Bondre'}</Pill>
      <span className="break-words">{r.bondre.po} · {r.bondre.verified ? 'PRINT và mockup đã khớp' : told ? 'Cần xưởng xác nhận thay file' : r.bondre.message}</span>
      {!told && (r.bondre.printLink
        ? <>
          <LinkWithCopy href={r.bondre.printLink} label="File PRINT đã duyệt" taskKey={r.taskKey} onCopy={onCopy} />
          <button type="button" className="text-secondary hover:underline" onClick={() => onCopy(
            `Please replace the print file for ${r.orderNumber} (${r.bondre!.po}), line ${r.taskKey}, with this approved file: ${r.bondre!.printLink} Please confirm before printing. Keep the existing order and quantity.`
          )}>Chép lời nhắn cho xưởng</button>
        </>
        : r.readyLink && <LinkWithCopy href={r.readyLink} label="Folder để báo xưởng" taskKey={r.taskKey} onCopy={onCopy} />)}
    </>
  )
  if (!r.linkKind) {
    return <span className="text-on-surface-variant break-all">Xưởng đang giữ: {r.supplierLink ?? NO_HELD_LINK}</span>
  }
  const isNew = r.linkKind === 'NEW_LINK'
  const link = told ? r.toldLink : r.readyLink
  return (
    <div className="flex flex-col items-start gap-xs min-w-0 max-w-full">
      <Pill tone={isNew ? 'warn' : 'ok'} icon={isNew ? 'link' : 'folder_open'}>{SUPPLIER_LINK_LABELS[r.linkKind]}</Pill>
      <span className={isNew ? 'font-semibold text-on-surface' : 'text-on-surface'}>{supplierLinkMessage(r.linkKind, r.supplierName ?? 'xưởng')}</span>
      {link
        ? <LinkWithCopy href={link} label={isNew ? 'Link mới' : 'Folder xưởng đang giữ'} strong={isNew} taskKey={r.taskKey} onCopy={onCopy} />
        : <span className="text-on-surface-variant">{told ? '—' : FIX_NOT_IN_FOLDER_MESSAGE}</span>}
      {isNew && (r.supplierLink
        ? <span className="text-on-surface-variant break-all" title="Link xưởng đang giữ — báo xưởng bỏ link này">Link cũ (bỏ): <span className="line-through">{r.supplierLink}</span></span>
        : <span className="text-on-surface-variant">{NO_HELD_LINK}</span>)}
    </div>
  )
}

function Rows({ kind, rows, showStore, busyKey, onOpenTask, onTold, onCopy, onBondre, canHandoff }: {
  onBondre: (row: SupplierFixRow) => void; canHandoff: boolean
  kind: Kind; rows: SupplierFixRow[]; showStore: boolean; busyKey: string | null
  onOpenTask: (key: string) => void; onTold: (key: string) => void; onCopy: (link: string) => void
}) {
  return (
    <div className="rounded-lg border border-outline-variant/20 overflow-x-auto">
      <table className="w-full table-fixed text-body-sm min-w-[1040px]">
        <thead className="bg-surface-container">
          <tr className="text-left">
            <th className="w-[13%] px-sm py-sm">Dòng</th>
            <th className="w-[10%] px-sm py-sm">Xưởng</th>
            <th className="w-[12%] px-sm py-sm">Lý do</th>
            <th className="w-[17%] px-sm py-sm">Cần sửa ở đâu</th>
            <th className="w-[11%] px-sm py-sm">Mở lại</th>
            <th className="w-[11%] px-sm py-sm">{kind === 'fixing' ? 'Trạng thái task' : 'Duyệt bản sửa'}</th>
            <th className="w-[26%] px-sm py-sm">{kind === 'fixing' ? 'Link xưởng đang giữ' : 'Báo xưởng'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.taskKey} className="border-t border-outline-variant/20 align-top hover:bg-surface-container-low/60">
              <td className="px-sm py-sm">
                <button type="button" onClick={() => onOpenTask(r.taskKey)} className="font-mono font-semibold text-secondary hover:underline">{r.taskKey}</button>
                <div className="text-label-sm text-on-surface-variant truncate" title={r.productTitle}>{r.productTitle}</div>
                {showStore && <StoreLabel name={r.storeName} />}
              </td>
              <td className="px-sm py-sm text-label-sm truncate">{r.supplierName ?? '—'}</td>
              <td className="px-sm py-sm text-label-sm">{r.reason ?? '—'}</td>
              <td className="px-sm py-sm text-label-sm break-words">{r.note ?? '—'}</td>
              <td className="px-sm py-sm text-label-sm">{r.reopenedBy ?? '—'}<div className="text-on-surface-variant">{fmtDate(r.reopenedAt)}</div></td>
              <td className="px-sm py-sm text-label-sm">
                {kind === 'fixing'
                  ? <Pill tone={STATUS_META[r.taskStatus].tone}>{STATUS_META[r.taskStatus].label}</Pill>
                  : r.approvedAt ? fmtDateTime(r.approvedAt) : '—'}
              </td>
              <td className="px-sm py-sm text-label-sm">
                <div className="flex flex-col items-start gap-xs min-w-0">
                  <SupplierAction r={r} told={kind === 'told'} onCopy={onCopy} />
                  {kind === 'waiting' && r.bondre && canHandoff && (
                    <button type="button" className={`${btn} text-secondary`} disabled={!!busyKey} onClick={() => onBondre(r)}>
                      <Icon name="sync" className="text-[16px]" />{busyKey === r.taskKey ? 'Đang kiểm tra…' : 'Cập nhật Bondre'}
                    </button>
                  )}
                  {kind === 'waiting' && (
                    <button type="button" className={btn} disabled={busyKey === r.taskKey || !r.readyLink}
                      title={r.readyLink ? undefined : FIX_NOT_IN_FOLDER_MESSAGE} onClick={() => onTold(r.taskKey)}>
                      <Icon name="done" className="text-[16px]" />{r.bondre ? 'Đã báo xưởng thủ công' : 'Đã báo xưởng'}
                    </button>
                  )}
                  {kind === 'told' && <span className="text-on-surface-variant">Đã báo: {r.toldBy ?? '—'}{r.toldAt ? ` · ${fmtDateTime(r.toldAt)}` : ''}</span>}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * "Đã update design / Cần báo xưởng": a design fixed after its line went to the supplier by a link (sheet, CSV) is not sent
 * again, so staff tell the supplier to look again, or send it the new link, and mark it here. Hidden while there is nothing to show.
 */
export default function SupplierFixSection({ version, showStore, onOpenTask, canHandoff }: { version: number; showStore: boolean; onOpenTask: (key: string) => void; canHandoff: boolean }) {
  const [data, setData] = useState<SupplierFixList | null>(null)
  const [reason, setReason] = useState(ALL)
  const [supplier, setSupplier] = useState(ALL)
  const [linkKind, setLinkKind] = useState(ALL)
  const [showTold, setShowTold] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [info, setInfo] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const qs = new URLSearchParams()
    if (reason !== ALL) qs.set('reason', reason)
    if (supplier !== ALL) qs.set('supplier', supplier)
    if (linkKind !== ALL) qs.set('kind', linkKind)
    const query = qs.toString()
    const r = await requestJson<SupplierFixList>(`/api/design-studio/tasks/supplier-recheck${query ? `?${query}` : ''}`)
    if (!r.ok) { setError(r.error); return }
    setError('')
    setData(r.data)
  }, [reason, supplier, linkKind])

  useEffect(() => { load() }, [load, version])

  async function markTold(key: string) {
    setBusyKey(key)
    const r = await postJson<{ changed: boolean }>(taskUrl(key, '/supplier-told'), {})
    setBusyKey(null)
    if (!r.ok) { setInfo(''); setError(r.error); return }
    setError('')
    setInfo(r.data.changed ? `Đã ghi: đã báo xưởng cho ${key}` : `${key} đã được báo trước đó`)
    void load()
  }

  async function updateBondre(row: SupplierFixRow) {
    if (!row.bondre || !window.confirm(`Cập nhật PRINT và mockup đã duyệt của ${row.taskKey} trên đơn Bondre ${row.bondre.po}? Đơn và số lượng được giữ nguyên.`)) return
    setBusyKey(row.taskKey)
    setInfo('')
    const r = await postJson<{ notice: string }>(taskUrl(row.taskKey, '/bondre-design'), { confirm: true, version: row.bondre.version })
    await load()
    setBusyKey(null)
    if (r.ok) setInfo(r.data.notice)
    else setError(r.error)
  }

  async function copyLink(link: string) {
    setInfo(await copyText(link) ? (link.startsWith('Please ') ? 'Đã chép lời nhắn cho xưởng' : 'Đã chép link') : 'Không chép được')
  }

  const filtered = reason !== ALL || supplier !== ALL || linkKind !== ALL
  if (!data || (!filtered && data.waitingTotal === 0 && data.told.length === 0 && data.fixing.length === 0)) {
    return error ? <ErrorBanner msg={error} onClose={() => setError('')} /> : null
  }
  const rowProps = { showStore, busyKey, onOpenTask, onTold: markTold, onCopy: copyLink, canHandoff, onBondre: updateBondre }
  return (
    <section aria-label="Đã update design / Cần báo xưởng" className={`${card} flex flex-col`}>
      <div className="flex items-center gap-sm flex-wrap px-md py-sm border-b border-outline-variant/20">
        <Icon name="campaign" className="text-amber-800 text-[20px]" />
        <h3 className="text-body-md font-semibold text-on-surface">Đã update design / Cần báo xưởng</h3>
        <span aria-label={`${data.waitingTotal} dòng chờ báo xưởng`}
          className={`inline-flex items-center h-5 px-[7px] rounded-full text-[11px] font-semibold ${data.waitingTotal ? 'bg-amber-100 text-amber-900' : 'bg-surface-container text-on-surface-variant'}`}>
          {data.waitingTotal}
        </span>
        <span className="text-label-sm text-on-surface-variant">Với Bondre, cập nhật trực tiếp trên đơn cũ nếu xưởng còn cho sửa. Nếu đơn bị khóa, báo xưởng thay file. Với sheet và CSV, gửi link mới hoặc nhờ xưởng xem lại folder.</span>
        <button type="button" className={`${btn} ml-auto`} onClick={load}><Icon name="refresh" className="text-[16px]" />Tải lại</button>
      </div>
      <div className="px-md py-sm flex flex-col gap-sm">
        <div className="flex items-center gap-xs flex-wrap" role="group" aria-label="Lọc theo lý do">
          <span className="text-label-sm text-on-surface-variant">Lý do:</span>
          {[ALL, ...LINE_FIX_REASONS, NO_REASON].map(k => (
            <button key={k} type="button" aria-pressed={reason === k} className={chip(reason === k)} onClick={() => setReason(k)}>
              {k === ALL ? 'Tất cả' : k === NO_REASON ? '—' : k}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-xs flex-wrap" role="group" aria-label="Lọc theo việc cần báo">
          <span className="text-label-sm text-on-surface-variant">Báo xưởng:</span>
          {[ALL, ...SUPPLIER_LINK_KINDS].map(k => (
            <button key={k} type="button" aria-pressed={linkKind === k} className={chip(linkKind === k)} onClick={() => setLinkKind(k)}>
              {k === ALL ? 'Tất cả' : SUPPLIER_LINK_LABELS[k as keyof typeof SUPPLIER_LINK_LABELS]}
            </button>
          ))}
        </div>
        {data.suppliers.length > 1 && (
          <div className="flex items-center gap-xs flex-wrap" role="group" aria-label="Lọc theo xưởng">
            <span className="text-label-sm text-on-surface-variant">Xưởng:</span>
            {[{ id: ALL, name: 'Tất cả' }, ...data.suppliers].map(s => (
              <button key={s.id} type="button" aria-pressed={supplier === s.id} className={chip(supplier === s.id)} onClick={() => setSupplier(s.id)}>{s.name}</button>
            ))}
          </div>
        )}
        {info && <span role="status" className="text-label-sm text-on-surface-variant">{info}</span>}
        <ErrorBanner msg={error} onClose={() => setError('')} />

        <h4 className="text-label-md font-semibold text-on-surface">Chờ báo xưởng ({data.waiting.length})</h4>
        {data.waiting.length > 0
          ? <Rows kind="waiting" rows={data.waiting} {...rowProps} />
          : <span className="text-body-sm text-on-surface-variant">Không còn dòng nào chờ báo xưởng.</span>}

        <button type="button" aria-expanded={showTold} className="self-start inline-flex items-center gap-xs text-label-sm font-semibold text-secondary" onClick={() => setShowTold(!showTold)}>
          <Icon name={showTold ? 'expand_less' : 'expand_more'} className="text-[18px]" />Đã báo ({data.told.length}) · giữ 14 ngày
        </button>
        {showTold && (data.told.length > 0
          ? <Rows kind="told" rows={data.told} {...rowProps} />
          : <span className="text-body-sm text-on-surface-variant">Chưa có dòng nào được báo trong 14 ngày qua.</span>)}

        <h4 className="text-label-md font-semibold text-on-surface">Đang sửa ({data.fixing.length})</h4>
        {data.fixing.length > 0
          ? <Rows kind="fixing" rows={data.fixing} {...rowProps} />
          : <span className="text-body-sm text-on-surface-variant">Không có dòng đã gửi xưởng nào đang sửa.</span>}
      </div>
    </section>
  )
}
