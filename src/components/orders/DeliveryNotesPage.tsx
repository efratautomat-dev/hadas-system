import { useEffect, useMemo, useState } from 'react'
import { useOrders } from '../../hooks/useOrders'
import { intakeShort } from '../../lib/intakeSource'
import NoteInvoiceCell from './NoteInvoiceCell'
import ManagerDeliveryPage from './ManagerDeliveryPage'
import { useNoteMatching } from './useNoteMatching'
import { useNarrow } from '../useNarrow'
import { daysBetween, todayIso } from '../../lib/clock'
import { useBackToClose } from '../../hooks/useBackToClose'
import { useDnSeen } from '../../lib/dnSeen'
import { NewDot } from '../ui/NewDot'

// ── תעודות משלוח — its own page, like invoices (DEMO ONLY, 26.10.2026) ──────
//
// The owner's 18.10 model: no chain, no stages. Each delivery note shows the
// invoice it points at — locked, or suggested with the reasons — and the same
// pair shows from the invoice's side ("תעודת משלוח קשורה" on the invoices page).

// 28.11: no approvals — a note is open (no invoice) or closed (linked, final).
// Every note stays on the list; the one linked most recently is on top, with a
// dot until she opens it. "צריך לבחור" stays: several invoices fit and the
// system will not choose for her.
type Filter = 'all' | 'open' | 'ambiguous'
const HAIRLINE = 'var(--ds-border)'

export default function DeliveryNotesPage({ initialNoteId = null, onOpenInvoice, onCloseInitial, initialFilter = 'all', userEmail }: {
  initialNoteId?: string | null
  userEmail?: string
  /** Opened from a home tile: start on what the tile counted. */
  initialFilter?: Filter
  onOpenInvoice?: (invoiceId: string) => void
  /** The note this page was opened FOR (search, invoice, home, supplier card…):
   *  closing it returns to wherever she came from, not to this list. */
  onCloseInitial?: () => void
}) {
  const m = useNoteMatching()
  const { data: orders } = useOrders()
  const [filter, setFilter] = useState<Filter>(initialFilter)
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(initialNoteId)
  // The note she came here for is a history entry of its own (Layout's nav), so
  // Back already leaves it; one opened from this list gets an entry from the hook.
  const fromNav = openId != null && openId === initialNoteId && !!onCloseInitial
  useBackToClose(!!openId && !fromNav, () => setOpenId(null))
  const closeNote = () => { if (fromNav) onCloseInitial?.(); else setOpenId(null) }
  const narrow = useNarrow()

  // A row exists once goods came in or a note was filed — an order's own
  // placeholder (still waiting for goods) is not a delivery note yet.
  const { recency } = m
  const all = useMemo(() => m.notes
    .filter(n => n.stage !== 'awaiting_goods' && !n.isDuplicate)
    .sort((a, b) => recency(b).localeCompare(recency(a))), [m.notes, recency])
  const seen = useDnSeen(m.links, !m.linksLoading)
  const { markSeen } = seen
  useEffect(() => { if (openId) markSeen(openId) }, [openId, markSeen])
  const stateOf = (n: typeof all[number]) => m.matchState(n)
  const isOpenKind = (k: string) => k === 'open' || k === 'unique' || k === 'ambiguous'
  const shown = all
    .filter(n => {
      const k = stateOf(n).kind
      return filter === 'all' ? true
        : filter === 'open' ? isOpenKind(k)
        : k === 'ambiguous'
    })
    .filter(n => !q.trim() || `${n.supplierName} ${n.noteNumber ?? ''}`.includes(q.trim()))
  const orderOf = (noteId: string) => orders.find(o => o.deliveryNoteId === noteId)

  // ── The counters: total · open ──
  const today = todayIso()
  const openNotes = all.filter(n => isOpenKind(stateOf(n).kind))
  const oldest = openNotes.reduce<string>((o, n) => (!o || (n.isoDate && n.isoDate < o) ? n.isoDate || o : o), '')
  const oldestAge = oldest ? daysBetween(oldest, today) : null
  const ambiguousCount = all.filter(n => stateOf(n).kind === 'ambiguous').length

  const fresh = all.filter(n => seen.isNew(n.id)).length
  const chips: [Filter, string, number][] = [
    ['all', 'הכול', all.length],
    ['open', 'פתוחות', openNotes.length],
    ...(ambiguousCount ? [['ambiguous', 'צריך לבחור', ambiguousCount] as [Filter, string, number]] : []),
  ]
  const tiles: { key: Filter; label: string; value: string; sub: string; tone: string }[] = [
    { key: 'all', label: 'סה״כ תעודות', value: String(all.length),
      sub: fresh ? `${fresh} קושרו לאחרונה — מסומנות בנקודה` : 'החדשות למעלה', tone: '#374151' },
    { key: 'open', label: 'פתוחות, עוד אין חשבונית', value: String(openNotes.length),
      sub: oldestAge != null ? `הוותיקה מחכה ${oldestAge} ימים` : 'אין פתוחות', tone: '#C2410C' },
  ]

  // One note open = its PAGE, not a dialog over the list (IN-10, 28.11): the
  // document on one side, what was read from it on the other — the employee's
  // page, with the manager's figures and actions.
  const openNote = openId ? m.noteById.get(openId) : undefined
  if (openNote) {
    return (
      <div style={{ direction: 'rtl' }}>
        <ManagerDeliveryPage key={openNote.id} note={openNote} m={m} onBack={closeNote}
          onOpenInvoice={onOpenInvoice} capturedBy={userEmail} />
      </div>
    )
  }

  return (
    <div className="space-y-4" style={{ direction: 'rtl' }}>
      {!m.startDate && (
        <div className="rounded-xl px-3 py-2 text-sm" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' }}>
          לא נקבע תאריך תחילת מעקב התאמות (בהגדרות) — עד שייקבע, שום תעודה לא מקושרת אוטומטית.
        </div>
      )}
      <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        {tiles.map(t => (
          <button key={t.key} type="button" onClick={() => setFilter(filter === t.key ? 'all' : t.key)}
            className="bg-white rounded-2xl border p-4 text-right"
            style={{ borderColor: filter === t.key ? t.tone : HAIRLINE, boxShadow: filter === t.key ? `inset 0 0 0 1px ${t.tone}` : undefined, minHeight: 44 }}>
            <div className="text-sm font-semibold text-gray-600">{t.label}</div>
            <div className="text-2xl font-extrabold mt-1" style={{ color: t.tone }}>{t.value}</div>
            <div className="text-xs text-gray-500 mt-0.5">{t.sub}</div>
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2 flex-wrap justify-between">
        <div className="flex gap-1.5 flex-wrap">
          {chips.map(([k, l, n]) => (
            <button key={k} type="button" onClick={() => setFilter(k)} className="text-sm rounded-full px-3 py-1.5"
              style={filter === k
                ? { background: 'var(--brand-primary)', color: 'white', border: '1px solid var(--brand-primary)', minHeight: 44 }
                : { background: 'white', color: 'var(--ds-text)', border: '1px solid var(--ds-border)', minHeight: 44 }}>
              {l} · {n}
            </button>
          ))}
        </div>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="חיפוש לפי ספק או מספר תעודה..."
          className="rounded-xl border px-3 py-2 text-sm bg-white flex-1" style={{ borderColor: 'var(--ds-border)', minWidth: 200, maxWidth: 320 }} />
      </div>

      {narrow ? (
        <div className="space-y-2.5">
          {shown.map(n => {
            const o = orderOf(n.id)
            return (
              <div key={n.id} className="bg-white rounded-2xl border p-4 cursor-pointer" style={{ borderColor: HAIRLINE }}
                onClick={() => setOpenId(n.id)}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold">{seen.isNew(n.id) && <NewDot />}{n.supplierName}</div>
                    <div className="text-xs text-gray-500 mt-0.5">{n.date} · {intakeShort(n.intakeSource)}</div>
                  </div>
                  <span className="font-bold underline text-sm whitespace-nowrap" style={{ color: 'var(--brand-primary)' }}>
                    {n.noteNumber ? `תעודה ${n.noteNumber}` : 'ללא מספר'}
                  </span>
                </div>
                <div className="text-sm mt-2">
                  <span className="text-gray-500">הזמנה: </span>
                  {o ? (o.description || o.date) : <span className="text-gray-400">בלי הזמנה</span>}
                </div>
                {n.notes && <div className="text-sm text-gray-600 mt-1">{n.notes}</div>}
                <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--ds-row-line)' }}>
                  <NoteInvoiceCell note={n} m={m} onOpenInvoice={onOpenInvoice} compact />
                </div>
              </div>
            )
          })}
          {shown.length === 0 && <div className="bg-white rounded-2xl border px-3 py-8 text-center text-gray-400" style={{ borderColor: HAIRLINE }}>אין תעודות בסינון הזה</div>}
        </div>
      ) : (
      <div className="bg-white rounded-2xl border overflow-x-auto" style={{ borderColor: HAIRLINE }}>
        <table className="w-full text-sm" style={{ borderCollapse: 'collapse', minWidth: 900 }}>
          <thead>
            <tr className="text-xs text-gray-500 text-right">
              {['ספק', 'תעודה', 'תאריך', 'איך נקלט', 'הזמנה', 'חשבונית קשורה', 'הערות'].map(h =>
                <th key={h} className="font-semibold px-3 py-2.5 whitespace-nowrap" style={{ borderBottom: `1px solid ${HAIRLINE}` }}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {shown.map(n => {
              const o = orderOf(n.id)
              return (
                <tr key={n.id} className="cursor-pointer hover:bg-gray-50 align-top" onClick={() => setOpenId(n.id)}>
                  <td className="px-3 py-3 font-bold" style={{ borderBottom: '1px solid var(--ds-row-line)' }}>{seen.isNew(n.id) && <NewDot />}{n.supplierName}</td>
                  <td className="px-3 py-3" style={{ borderBottom: '1px solid var(--ds-row-line)' }}>
                    <span className="font-bold underline" style={{ color: 'var(--brand-primary)' }}>{n.noteNumber || 'ללא מספר'}</span>
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap" style={{ borderBottom: '1px solid var(--ds-row-line)' }}>{n.date}</td>
                  <td className="px-3 py-3 whitespace-nowrap" style={{ borderBottom: '1px solid var(--ds-row-line)' }}>{intakeShort(n.intakeSource)}</td>
                  <td className="px-3 py-3" style={{ borderBottom: '1px solid var(--ds-row-line)' }}>{o ? (o.description || o.date) : <span className="text-gray-400">בלי הזמנה</span>}</td>
                  <td className="px-3 py-3" style={{ borderBottom: '1px solid var(--ds-row-line)', minWidth: 260 }}>
                    <NoteInvoiceCell note={n} m={m} onOpenInvoice={onOpenInvoice} compact />
                  </td>
                  <td className="px-3 py-3 text-gray-600" style={{ borderBottom: '1px solid var(--ds-row-line)', maxWidth: 220 }}>{n.notes || '—'}</td>
                </tr>
              )
            })}
            {shown.length === 0 && (
              <tr><td colSpan={7} className="px-3 py-8 text-center text-gray-400">אין תעודות בסינון הזה</td></tr>
            )}
          </tbody>
        </table>
      </div>
      )}

    </div>
  )
}
