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

// ── "שולם" — her mark, with a date (owner, 05.11 §12) ──────────────────────
//
// Replaces the weekly payment job: nothing is linked behind her back. Any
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

/** The cell: before tracking / unpaid + "סמני שולם" / paid on <date> (· payment) + undo. */
export function PaidCell({ invoice, marks, compact = false }: { invoice: Invoice; marks: PaidMarks; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const state = marks.stateOf(invoice)
  if (state.kind === 'credit') return <span style={{ fontSize: '12px', color: '#D1D5DB' }}>—</span>
  const mark = (
    <button type="button" style={linkBtn} onClick={e => { e.stopPropagation(); setOpen(true) }}>
      סמני שולם
    </button>
  )
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
      {state.kind === 'pre_tracking' && (
        <>
          <span title="החשבונית מתוארכת לפני תאריך תחילת המעקב — לא נבדקה מול תשלומים"
            style={{ ...chip, background: PRE_TRACKING_BG, color: 'white', boxShadow: '0 0 0 2px #DDD6FE' }}>
            לפני תחילת המעקב
          </span>
          {mark}
        </>
      )}
      {state.kind === 'unpaid' && (
        <>
          {!compact && <span style={{ fontSize: '12px', color: '#6B7280' }}>לא סומנה</span>}
          {mark}
        </>
      )}
      {state.kind === 'paid' && (
        <>
          <span style={{ ...chip, background: STATUS.green.bg, color: STATUS.green.fg }}>
            שולם{state.paidDate ? ` ${isoDay(state.paidDate)}` : ''}{state.paymentIds.length ? ` · ${state.paymentIds.map(id => paymentLabel(marks.payments.find(p => String(p.id) === String(id)))).join(', ')}` : ''}
          </span>
          <button
            type="button"
            disabled={busy}
            title="ביטול הסימון — החשבונית תחזור ללא סימון"
            onClick={async e => {
              e.stopPropagation()
              setBusy(true)
              try {
                const mine = marks.links.filter(l => l.invoice_id === invoice.id)
                for (const l of mine) await marks.unlink(invoice.id, l.payment_id)
              } finally { setBusy(false) }
            }}
            style={{ ...linkBtn, color: '#6B7280', fontWeight: 500, textDecoration: 'underline' }}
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
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 20px', borderColor: '#EEEEF2', background: '#FAFAFC' }}>
          <h2 className="font-bold text-gray-800" style={{ fontSize: '16px' }}>סימון שולם</h2>
          <span className="text-gray-500" style={{ fontSize: '13px' }}>
            חשבונית {invoice.invoiceNumber || invoice.id} · {invoice.supplier} · {fmtILS(invoice.amount)}
          </span>
          <button type="button" onClick={onClose} title="סגירה"
            style={{ marginInlineStart: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: '#9CA3AF', minWidth: 44, minHeight: 44 }}>
            <X className="w-5 h-5" />
          </button>
        </div>
        <div style={{ padding: '16px 20px', display: 'grid', gap: '14px' }}>
          <label style={{ display: 'grid', gap: '4px', fontSize: '13px', color: '#6B7280', fontWeight: 600 }}>
            תאריך תשלום
            <DateField value={date} onChange={e => setDate(e.target.value)}
              style={{ height: 44, padding: '0 10px', border: '1px solid #DEDFE5', borderRadius: 10, fontSize: 15, maxWidth: 200 }} />
          </label>
          <div>
            <div style={{ fontSize: '13px', color: '#6B7280', fontWeight: 600, marginBottom: 6 }}>
              תשלומים של הספק — הצעה, את בוחרת
            </div>
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: '#EEEEF2' }}>
              <PickRow selected={pick === null} onClick={() => setPick(null)}
                title="בלי לקשר לתשלום" sub="רק התאריך שלמעלה" />
              {suggestions.length === 0 && (
                <div style={{ padding: '12px 14px', fontSize: '13px', color: '#9CA3AF', borderTop: '1px solid #F1F2F4' }}>אין תשלומים רשומים לספק הזה</div>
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
        <div className="flex items-center justify-end gap-2 border-t" style={{ padding: '12px 20px', borderColor: '#EEEEF2' }}>
          <button type="button" onClick={onClose}
            style={{ minHeight: 44, padding: '0 18px', borderRadius: 10, border: '1.5px solid #DEDFE5', background: 'white', color: '#6B7280', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>ביטול</button>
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
      style={{ padding: '10px 14px', minHeight: 52, borderTop: '1px solid #F1F2F4', background: selected ? 'var(--brand-active-bg)' : 'white', border: 'none', borderBottom: '1px solid #F1F2F4', cursor: 'pointer', fontFamily: 'inherit' }}>
      <span style={{ width: 20, height: 20, borderRadius: 10, border: `2px solid ${selected ? 'var(--brand-primary)' : '#D1D5DB'}`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
        {selected && <Check className="w-3 h-3" style={{ color: 'var(--brand-primary)' }} />}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: '14px', fontWeight: 700, color: '#1F2937' }}>{title}</span>
        {sub && <span style={{ display: 'block', fontSize: '12px', color: '#6B7280' }}>{sub}</span>}
      </span>
      {tag && <span style={{ ...chip, background: STATUS.green.bg, color: STATUS.green.fg }}>{tag}</span>}
    </button>
  )
}
