import { useEffect, useMemo, useState } from 'react'
import { Check, X } from 'lucide-react'
import { suggestPayments } from '../../lib/matching'
import { PRE_TRACKING_BG, paymentLabel, type PaidMarks } from '../../hooks/usePaidMarks'
import { invoiceAsRow, paymentAsRow } from '../../lib/supplierTimeline'
import { todayIso } from '../../lib/clock'
import { fmtILS } from '../../utils/pdf/pdfConfig'
import { STATUS } from '../../theme/status'
import { DateField } from '../ui/form'
import { useBackToClose } from '../../hooks/useBackToClose'
import type { Invoice } from '../../data/mockData'
import type { Payment } from '../../hooks/usePayments'

// ── "שולם" — her mark, with a date (owner, 05.11 §12) ──────────────────────
//
// Her own mark — next to the weekly job, which is back since 17.11 and closes
// only the pairs that are unique on both sides (lib/matching.ts). Any
// invoice can be marked paid with a date. The dialog SUGGESTS the supplier's
// payments — same amount first, then nearest by date — and she picks one, or
// keeps just the date. One hook for the data (call it once per screen, not per
// row), one cell, one dialog: the invoices screen and the supplier card show the
// same thing.

const isoDay = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso)
const chip: React.CSSProperties = { fontSize: '12px', fontWeight: 700, padding: '3px 9px', borderRadius: '7px', whiteSpace: 'nowrap' }
const linkBtn: React.CSSProperties = {
  fontSize: '12px', fontWeight: 700, color: 'var(--brand-primary)', background: 'none', border: 'none',
  cursor: 'pointer', minHeight: 44, padding: '0 6px', fontFamily: 'inherit', whiteSpace: 'nowrap',
}

/**
 * The cell: before tracking / unpaid / paid on <date> (· payment) + undo.
 *
 * "סמני שולם" only with `allowMark` (ST-06, owner 30.11): on every unpaid row of
 * a list it read as noise ("מה זה סמני שולם על כל אחד?"). The lists say
 * "לא סומנו"; the mark is made inside the invoice, and in Settings → התאמות,
 * whose list exists for exactly this.
 */
export function PaidCell({ invoice, marks, compact = false, allowMark = false }: { invoice: Invoice; marks: PaidMarks; compact?: boolean; allowMark?: boolean }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const state = marks.stateOf(invoice)
  if (state.kind === 'credit') return <span style={{ fontSize: '12px', color: 'var(--ds-border)' }}>—</span>
  const mark = allowMark ? (
    <button type="button" style={linkBtn} onClick={e => { e.stopPropagation(); setOpen(true) }}>
      סמני שולם
    </button>
  ) : null
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
      {state.kind === 'pre_tracking' && (
        <>
          <span title="החשבונית מתוארכת לפני תאריך תחילת המעקב — לא נבדקה מול תשלומים"
            style={{ ...chip, background: PRE_TRACKING_BG, color: 'white', boxShadow: '0 0 0 2px var(--ds-cat-violet-line)' }}>
            לפני תחילת המעקב
          </span>
          {mark}
        </>
      )}
      {state.kind === 'unpaid' && (
        <>
          {(!compact || !allowMark) && <span style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>לא סומנה</span>}
          {mark}
        </>
      )}
      {state.kind === 'paid' && (
        <>
          <span style={{ ...chip, background: STATUS.green.bg, color: STATUS.green.fg }}>
            שולם{state.paidDate ? ` ${isoDay(state.paidDate)}` : ''}{state.paymentIds.length ? ` · ${state.paymentIds.map(id => paymentLabel(marks.payments.find(p => String(p.id) === String(id)))).join(', ')}` : ''}
          </span>
          {state.auto && (
            <span title="נסגרה בריצה השבועית: אותו ספק, אותו סכום, תאריך קרוב — ואין מועמד אחר"
              style={{ ...chip, background: 'var(--ds-tint-open)', color: 'var(--ds-st-open)' }}>אוטומטי</span>
          )}
          <button
            type="button"
            disabled={busy}
            title={state.paymentIds.length ? 'ביטול הסימון — החשבונית תחזור ללא סימון, והריצה השבועית לא תשייך שוב את אותו תשלום אליה' : 'ביטול הסימון — החשבונית תחזור ללא סימון'}
            onClick={async e => {
              e.stopPropagation()
              setBusy(true)
              try {
                const mine = marks.links.filter(l => l.invoice_id === invoice.id)
                for (const l of mine) await marks.unlink(invoice.id, l.payment_id)
              } finally { setBusy(false) }
            }}
            style={{ ...linkBtn, color: 'var(--ds-text-2)', fontWeight: 500, textDecoration: 'underline' }}
          >ביטול</button>
        </>
      )}
      {open && <MarkPaidDialog invoice={invoice} marks={marks} onClose={() => setOpen(false)} />}
    </div>
  )
}

export function MarkPaidDialog({ invoice, marks, onClose }: { invoice: Invoice; marks: PaidMarks; onClose: () => void }) {
  const [date, setDate] = useState(todayIso())
  const [pick, setPick] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useBackToClose(true, onClose)
  // Esc closes from anywhere, not only while the backdrop has focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const suggestions = useMemo(
    () => suggestPayments(invoiceAsRow(invoice), marks.payments.map(paymentAsRow), marks.links, date).slice(0, 8),
    [invoice, marks.payments, marks.links, date],
  )
  const picked = suggestions.find(s => String(s.payment.id) === pick)
  const save = async () => {
    setBusy(true); setErr(null)
    try {
      await marks.link(invoice.id, pick, picked ? String(picked.payment.payment_date ?? date).slice(0, 10) : date)
      onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'השמירה נכשלה')
    } finally { setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center" dir="rtl"
      style={{ background: 'rgba(0,0,0,0.45)', overflowY: 'auto', padding: '32px 12px' }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '520px' }}>
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 20px', borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}>
          <h2 className="font-bold text-gray-800" style={{ fontSize: '16px' }}>סימון שולם</h2>
          <span className="text-gray-500" style={{ fontSize: '13px' }}>
            חשבונית {invoice.invoiceNumber || invoice.id} · {invoice.supplier} · {fmtILS(invoice.amount)}
          </span>
          <button type="button" onClick={onClose} title="סגירה"
            style={{ marginInlineStart: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)', minWidth: 44, minHeight: 44 }}>
            <X className="w-5 h-5" />
          </button>
        </div>
        <div style={{ padding: '16px 20px', display: 'grid', gap: '14px' }}>
          <label style={{ display: 'grid', gap: '4px', fontSize: '13px', color: 'var(--ds-text-2)', fontWeight: 600 }}>
            תאריך תשלום
            <DateField value={date} onChange={e => setDate(e.target.value)}
              style={{ height: 44, padding: '0 10px', border: '1px solid var(--ds-border)', borderRadius: 10, fontSize: 15, maxWidth: 200 }} />
          </label>
          <div>
            <div style={{ fontSize: '13px', color: 'var(--ds-text-2)', fontWeight: 600, marginBottom: 6 }}>
              תשלומים של הספק — הצעה, את בוחרת
            </div>
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--ds-border)' }}>
              <PickRow selected={pick === null} onClick={() => setPick(null)}
                title="בלי לקשר לתשלום" sub="רק התאריך שלמעלה" />
              {suggestions.length === 0 && (
                <div style={{ padding: '12px 14px', fontSize: '13px', color: 'var(--ds-muted)', borderTop: '1px solid var(--ds-row-line)' }}>אין תשלומים רשומים לספק הזה</div>
              )}
              {suggestions.map(s => {
                const id = String(s.payment.id)
                // Named by method and the bank's reference, never by row id.
                const full = marks.payments.find(p => String(p.id) === id)
                return (
                  <PickRow key={id} selected={pick === id} onClick={() => setPick(id)}
                    title={`${fmtILS(Number(s.payment.amount))} · ${isoDay(String(s.payment.payment_date ?? s.payment.value_date ?? ''))}`}
                    sub={[full?.type ?? '', full?.ref ?? '', s.takenBy.length ? `משויך גם ל-${s.takenBy.length === 1 ? 'חשבונית אחרת' : `${s.takenBy.length} חשבוניות אחרות`}` : ''].filter(Boolean).join(' · ')}
                    tag={s.sameAmount ? 'אותו סכום' : undefined} />
                )
              })}
            </div>
          </div>
          {err && <p style={{ color: STATUS.red.fg, fontSize: '13px', margin: 0 }}>{err}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t" style={{ padding: '12px 20px', borderColor: 'var(--ds-border)' }}>
          <button type="button" onClick={onClose}
            style={{ minHeight: 44, padding: '0 18px', borderRadius: 10, border: '1.5px solid var(--ds-border)', background: 'white', color: 'var(--ds-text-2)', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>ביטול</button>
          <button type="button" onClick={save} disabled={busy || (!pick && !date)}
            style={{ minHeight: 44, padding: '0 20px', borderRadius: 10, border: 'none', background: 'var(--brand-primary)', color: 'white', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', opacity: busy ? 0.6 : 1 }}>
            {picked ? 'סמני שולם בתשלום הזה' : 'סמני שולם'}
          </button>
        </div>
      </div>
    </div>
  )
}

function PickRow({ selected, onClick, title, sub, tag }: { selected: boolean; onClick: () => void; title: string; sub?: string; tag?: string }) {
  return (
    <button type="button" onClick={onClick} className="w-full flex items-center gap-3 text-right"
      style={{ padding: '10px 14px', minHeight: 52, borderTop: '1px solid var(--ds-row-line)', background: selected ? 'var(--brand-active-bg)' : 'white', border: 'none', borderBottom: '1px solid var(--ds-row-line)', cursor: 'pointer', fontFamily: 'inherit' }}>
      <span style={{ width: 20, height: 20, borderRadius: 10, border: `2px solid ${selected ? 'var(--brand-primary)' : 'var(--ds-border)'}`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
        {selected && <Check className="w-3 h-3" style={{ color: 'var(--brand-primary)' }} />}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: '14px', fontWeight: 700, color: 'var(--ds-text)' }}>{title}</span>
        {sub && <span style={{ display: 'block', fontSize: '12px', color: 'var(--ds-text-2)' }}>{sub}</span>}
      </span>
      {tag && <span style={{ ...chip, background: STATUS.green.bg, color: STATUS.green.fg }}>{tag}</span>}
    </button>
  )
}

// ── From the payment's side: "שייכי לחשבונית" (17.11.2026) ─────────────────
//
// The same link as "סמני שולם", entered from a payment. One payment may pay
// several invoices (a combined cheque), so this is a multi-pick: the supplier's
// invoices, unpaid first, same amount first, then nearest to the payment date.
// Invoices already tied to THIS payment show ticked, with their own undo.
// Nothing is written until "שמירה".
export function LinkPaymentDialog({ payment, invoices, marks, onClose }: {
  payment: Payment; invoices: Invoice[]; marks: PaidMarks; onClose: () => void
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useBackToClose(true, onClose)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const pid = String(payment.id)
  const mine = useMemo(() => new Set(marks.links.filter(l => l.payment_id === pid).map(l => l.invoice_id)), [marks.links, pid])
  const rows = useMemo(() => {
    const at = Date.parse(payment.date)
    return invoices
      .filter(i => i.supplierId === payment.supplier_id && (Number(i.amount) || 0) > 0 && !i.isDuplicate)
      .map(i => {
        const state = marks.stateOf(i)
        return {
          inv: i, state,
          linkedHere: mine.has(i.id),
          same: Math.abs(Math.round((Number(i.amount) || 0) * 100)) === Math.abs(Math.round((Number(payment.amount) || 0) * 100)),
          days: Number.isNaN(at) || !i.invoiceDate ? Infinity : Math.abs(Date.parse(i.invoiceDate.slice(0, 10)) - at) / 86_400_000,
        }
      })
      .sort((a, b) =>
        Number(b.linkedHere) - Number(a.linkedHere) ||
        Number(a.state.kind !== 'unpaid') - Number(b.state.kind !== 'unpaid') ||
        Number(b.same) - Number(a.same) || a.days - b.days)
      .slice(0, 40)
  }, [invoices, payment, marks, mine])
  const linkedSum = rows.filter(r => r.linkedHere).reduce((s, r) => s + (Number(r.inv.amount) || 0), 0)
  const pickSum = rows.filter(r => picked.has(r.inv.id)).reduce((s, r) => s + (Number(r.inv.amount) || 0), 0)
  const total = Math.round((linkedSum + pickSum) * 100) / 100
  const diff = Math.round(((Number(payment.amount) || 0) - total) * 100) / 100
  const toggle = (id: string) => setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const save = async () => {
    setBusy(true); setErr(null)
    try {
      for (const id of picked) await marks.link(id, pid, payment.date.slice(0, 10))
      onClose()
    } catch (e) { setErr(e instanceof Error ? e.message : 'השמירה נכשלה') } finally { setBusy(false) }
  }
  const unlinkHere = async (invId: string) => {
    setBusy(true); setErr(null)
    try { await marks.unlink(invId, pid) } catch (e) { setErr(e instanceof Error ? e.message : 'הביטול נכשל') } finally { setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center" dir="rtl"
      style={{ background: 'rgba(0,0,0,0.45)', overflowY: 'auto', padding: '32px 12px' }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '560px' }} role="dialog" aria-label="שיוך תשלום לחשבוניות">
        <div className="flex items-center gap-2 border-b flex-wrap" style={{ padding: '14px 20px', borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}>
          <h2 className="font-bold text-gray-800" style={{ fontSize: '16px' }}>שיוך תשלום לחשבוניות</h2>
          <span className="text-gray-500" style={{ fontSize: '13px' }}>
            {payment.supplier} · {payment.type} · {isoDay(payment.date)} · {fmtILS(payment.amount)}
          </span>
          <button type="button" onClick={onClose} title="סגירה"
            style={{ marginInlineStart: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)', minWidth: 44, minHeight: 44 }}>
            <X className="w-5 h-5" />
          </button>
        </div>
        <div style={{ padding: '16px 20px', display: 'grid', gap: '12px' }}>
          <div style={{ fontSize: '13px', color: 'var(--ds-text-2)', fontWeight: 600 }}>
            החשבוניות של הספק — אפשר לסמן כמה, אם התשלום כיסה כמה חשבוניות
          </div>
          <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--ds-border)' }}>
            {rows.length === 0 && (
              <div style={{ padding: '12px 14px', fontSize: '13px', color: 'var(--ds-muted)' }}>אין לספק חשבוניות במערכת</div>
            )}
            {rows.map(r => {
              const paidElsewhere = r.state.kind === 'paid' && !r.linkedHere
              const sub = [
                isoDay(r.inv.invoiceDate ?? ''),
                r.linkedHere ? 'משויכת לתשלום הזה' : '',
                paidElsewhere ? 'כבר מסומנת שולם' : '',
                r.state.kind === 'pre_tracking' ? 'לפני תחילת המעקב' : '',
              ].filter(Boolean).join(' · ')
              if (r.linkedHere) return (
                <div key={r.inv.id} className="flex items-center gap-3" style={{ padding: '10px 14px', minHeight: 52, borderBottom: '1px solid var(--ds-row-line)', background: 'var(--ds-tint-done)' }}>
                  <Check className="w-4 h-4" style={{ color: STATUS.green.fg, flex: 'none' }} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: '14px', fontWeight: 700, color: 'var(--ds-text)' }}>חשבונית {r.inv.invoiceNumber || '—'} · {fmtILS(r.inv.amount)}</span>
                    <span style={{ display: 'block', fontSize: '12px', color: 'var(--ds-text-2)' }}>{sub}</span>
                  </span>
                  <button type="button" disabled={busy} onClick={() => void unlinkHere(r.inv.id)}
                    style={{ ...linkBtn, color: 'var(--ds-text-2)', fontWeight: 500, textDecoration: 'underline' }}>ביטול השיוך</button>
                </div>
              )
              const on = picked.has(r.inv.id)
              return (
                <button key={r.inv.id} type="button" onClick={() => toggle(r.inv.id)} aria-pressed={on}
                  disabled={paidElsewhere}
                  title={paidElsewhere ? 'החשבונית כבר מסומנת שולם — כדי לשייך אותה לתשלום הזה, בטלי קודם את הסימון שלה' : undefined}
                  className="w-full flex items-center gap-3 text-right"
                  style={{ padding: '10px 14px', minHeight: 52, background: on ? 'var(--brand-active-bg)' : 'white', border: 'none', borderBottom: '1px solid var(--ds-row-line)', cursor: paidElsewhere ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: paidElsewhere ? 0.5 : 1 }}>
                  <span style={{ width: 20, height: 20, borderRadius: 5, border: `2px solid ${on ? 'var(--brand-primary)' : 'var(--ds-border)'}`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
                    {on && <Check className="w-3 h-3" style={{ color: 'var(--brand-primary)' }} />}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: '14px', fontWeight: 700, color: 'var(--ds-text)' }}>חשבונית {r.inv.invoiceNumber || '—'} · {fmtILS(r.inv.amount)}</span>
                    <span style={{ display: 'block', fontSize: '12px', color: 'var(--ds-text-2)' }}>{sub}</span>
                  </span>
                  {r.same && <span style={{ ...chip, background: STATUS.green.bg, color: STATUS.green.fg }}>אותו סכום</span>}
                </button>
              )
            })}
          </div>
          <div style={{ fontSize: '13px', color: diff === 0 ? STATUS.green.fg : 'var(--ds-st-wait)', fontWeight: 600 }}>
            {total === 0 ? `סכום התשלום ${fmtILS(payment.amount)} — עוד לא נבחרה חשבונית`
              : diff === 0 ? `החשבוניות שנבחרו מסתכמות בדיוק בסכום התשלום`
              : diff > 0 ? `נבחרו ${fmtILS(total)} — נשארו ${fmtILS(diff)} מהתשלום בלי חשבונית`
              : `נבחרו ${fmtILS(total)} — ${fmtILS(-diff)} יותר מסכום התשלום (תשלום חלקי?)`}
          </div>
          {err && <p style={{ color: STATUS.red.fg, fontSize: '13px', margin: 0 }}>{err}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t" style={{ padding: '12px 20px', borderColor: 'var(--ds-border)' }}>
          <button type="button" onClick={onClose}
            style={{ minHeight: 44, padding: '0 18px', borderRadius: 10, border: '1.5px solid var(--ds-border)', background: 'white', color: 'var(--ds-text-2)', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>סגירה</button>
          <button type="button" onClick={() => void save()} disabled={busy || picked.size === 0}
            style={{ minHeight: 44, padding: '0 20px', borderRadius: 10, border: 'none', background: 'var(--brand-primary)', color: 'white', fontWeight: 700, cursor: busy || picked.size === 0 ? 'default' : 'pointer', fontFamily: 'inherit', opacity: busy || picked.size === 0 ? 0.5 : 1 }}>
            {picked.size > 1 ? `שיוך ל-${picked.size} חשבוניות` : 'שיוך'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The payment's own cell: which invoices it paid, and "שייכי" to tie it to more. */
export function PaymentInvoicesCell({ payment, invoices, marks, compact = false }: {
  payment: Payment | undefined; invoices: Invoice[]; marks: PaidMarks; compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  if (!payment || payment.status === 'cancelled') return <span style={{ fontSize: '12px', color: 'var(--ds-border)' }}>—</span>
  const pid = String(payment.id)
  const mine = marks.links.filter(l => l.payment_id === pid)
  const numbers = mine.map(l => invoices.find(i => i.id === l.invoice_id)?.invoiceNumber || '—')
  const auto = mine.length > 0 && mine.every(l => l.matched_by === 'auto')
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
      {mine.length > 0 ? (
        <span title={auto ? 'נסגר בריצה השבועית' : undefined}
          style={{ ...chip, background: STATUS.green.bg, color: STATUS.green.fg }}>
          {mine.length === 1 ? `חשבונית ${numbers[0]}` : `${mine.length} חשבוניות`}{auto ? ' · אוטומטי' : ''}
        </span>
      ) : (!compact && <span style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>לא שויך</span>)}
      <button type="button" style={linkBtn} onClick={() => setOpen(true)}>
        {mine.length ? 'עריכה' : 'שייכי לחשבונית'}
      </button>
      {open && <LinkPaymentDialog payment={payment} invoices={invoices} marks={marks} onClose={() => setOpen(false)} />}
    </div>
  )
}
