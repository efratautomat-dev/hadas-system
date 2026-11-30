import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { signedDocUrl } from '../../lib/docUrl'
import { Check, ChevronDown, ChevronLeft, LayoutGrid, List, Printer, RotateCcw, X } from 'lucide-react'
import { useNarrow } from '../useNarrow'
import type { LedgerRow } from '../../lib/supplierLedger'
import type { OpenLedgerRow } from '../../lib/ledgerOpen'
import type { NoteOpenIntent } from '../../lib/noteSources'
import type { Invoice, DeliveryNote } from '../../data/mockData'
import type { Payment } from '../../hooks/usePayments'
import type { ReturnEntry } from '../../hooks/useReturns'
import type { Order } from '../../hooks/useOrders'
import type { VendorStatement } from '../../hooks/useStatements'
import { useDnSeen } from '../../lib/dnSeen'
import { NewDot } from '../ui/NewDot'
import { useInvoicePayments } from '../../hooks/useInvoicePayments'
import { useMatchingStart } from '../../hooks/useMatchingStart'
import { useRecordNotes, noteKey } from '../../hooks/useRecordNotes'
import { useLedgerMarks } from '../../hooks/useLedgerMarks'
import { useLedgerExtras } from './useLedgerExtras'
import { RecordNotesThread } from '../shared/RecordNotesThread'
import { WorkMode, WorkModeButton } from '../shared/WorkMode'
import { DateField } from '../ui/form'
import { DocumentBody } from '../PdfPreviewModal'
import { isoToDisplay } from '../../lib/dates'
import { printSupplierLedger, type SupplierLedgerPrintRow } from '../../utils/pdf/supplierLedgerPdf'
import {
  buildSupplierTimeline, matchesFilters, inRange, sortTimeline,
  TIMELINE_FILTERS, type TimelineFilter, type TimelineSort, type TimelineOpen, type TimelineKind,
} from '../../lib/supplierTimeline'

// ── The enriched ledger — the כרטסת tab of the supplier card (DEMO) ──────────
//
// The owner's design (31.10.2026). The ledger is not replaced: its money rows,
// their order and their balances are `buildLedger`'s, untouched. Around them sit
// the rows that move no balance — goods, returns, orders, the supplier's own
// statements, general notes — so the whole story of a supplier is one list.
//
//   · chips filter it (multi-select; none selected = everything)
//   · two orders: "פעילות אחרונה" (default — what moved last) and
//     "כרטסת עם יתרה" (the classic ledger, running balance on money rows)
//   · ✓ per row = "נבדק ומתאים", the same marks the statement screen ticks
//   · a row opens in place: its details, its note thread, a link to its page
//   · print takes what is filtered, always in execution order with balance
//   · "מצב עבודה" shows the same ledger over the whole screen

const KIND_STYLE: Record<TimelineKind, { bg: string; fg: string }> = {
  opening:        { bg: 'var(--ds-tag-bg)', fg: 'var(--ds-th-text)' },
  reset:          { bg: 'var(--ds-cat-rose-bg)', fg: 'var(--brand-primary)' },
  invoice:        { bg: 'var(--ds-tint-open)', fg: 'var(--ds-st-open)' },
  credit:         { bg: 'var(--ds-tint-error)', fg: 'var(--ds-action)' },
  payment:        { bg: 'var(--ds-tint-done-2)', fg: 'var(--ds-st-done)' },
  delivery:       { bg: 'var(--ds-tint-wait)', fg: 'var(--ds-st-wait)' },
  return:         { bg: 'var(--ds-cat-rose-bg)', fg: 'var(--ds-st-error)' },
  order:          { bg: 'var(--ds-cat-indigo-bg)', fg: 'var(--ds-cat-violet)' },
  customer_order: { bg: 'var(--ds-cat-indigo-bg)', fg: 'var(--ds-cat-violet)' },
  statement:      { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
  note:           { bg: 'var(--ds-tag-bg)', fg: 'var(--ds-text-2)' },
}

type LedgerView = 'table' | 'cards'

// ── Back from a document lands on the SAME ledger (owner, 28.11 MON-05) ─────
// The tab already came back; the order, the chips, the range, the open row and
// the scroll did not — the component remounts. What she was looking at is kept
// here when a row opens its document, and taken (once) when the ledger mounts
// again for that supplier. Module memory, not storage: it is a trip, not a
// preference.
interface LedgerPlace {
  sort: TimelineSort; filters: TimelineFilter[]; from: string; to: string
  expanded: string | null; scrollY: number
}
const placeBySupplier = new Map<string, LedgerPlace>()
const VIEW_KEY = 'hadas.ledgerView'
// A per-viewer convenience: private windows and blocked storage simply fall back.
const readView = (): LedgerView | null => {
  try { const v = localStorage.getItem(VIEW_KEY); return v === 'table' || v === 'cards' ? v : null } catch { return null }
}
const writeView = (v: LedgerView) => { try { localStorage.setItem(VIEW_KEY, v) } catch { /* storage blocked */ } }

const formatILS = (n: number) => '₪' + n.toLocaleString('he-IL')
const dmy = (iso: string) => (iso ? isoToDisplay(iso.slice(0, 10)) : 'ללא תאריך')
const stamp = (iso: string) => {
  if (!iso) return '—'
  const d = iso.slice(0, 10).split('-')
  const t = iso.length > 11 ? iso.slice(11, 16) : ''
  return `${d[2]}.${d[1]}.${d[0]?.slice(2)}${t && t !== '00:00' ? ` ${t}` : ''}`
}

const dateStyle: CSSProperties = {
  height: '44px', width: '150px', padding: '0 10px', fontSize: '14px',
  border: '1px solid var(--ds-border)', borderRadius: '10px', background: 'white',
}
const btnStyle: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: '0 14px',
  fontSize: '13.5px', fontWeight: 700, borderRadius: '10px', background: 'white',
  color: 'var(--ds-text)', border: '1px solid var(--ds-border)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
}

export interface EnrichedLedgerProps {
  supplier: { id: string; name: string; contact?: string; phone?: string; openingBalanceDate?: string }
  openingBalance: number
  /** `buildLedger(...).rows` — the engine's rows, untouched. */
  ledgerRows: LedgerRow[]
  closingBalance: number
  invoices: Invoice[]
  payments: Payment[]
  deliveries: DeliveryNote[]
  returns: ReturnEntry[]
  orders: Order[]
  statements: VendorStatement[]
  deliveryLinks: { deliveryNoteId: string; invoiceId: string }[]
  /** The banners the ledger already shows (arrangement, approvals). */
  banners?: ReactNode
  logoUrl: string
  onRemoveReset: (resetId: string) => void
  onOpenRow?: OpenLedgerRow
  onOpenDelivery?: (id: string) => void
  onOpenStatement?: (id: string) => void
  onNavigate?: (intent: NoteOpenIntent) => void
}

export default function EnrichedLedger(props: EnrichedLedgerProps) {
  const {
    supplier, openingBalance, ledgerRows, closingBalance, invoices, payments, deliveries,
    returns, orders, statements, deliveryLinks, banners, logoUrl, onRemoveReset,
    onOpenRow, onOpenDelivery, onOpenStatement, onNavigate,
  } = props

  const { links: invoicePayments } = useInvoicePayments()
  const { startDate } = useMatchingStart()
  const { notes: recordNotes, byRecord } = useRecordNotes({ supplierId: supplier.id })
  const { marked, toggle, error: marksError } = useLedgerMarks(supplier.id)
  const { returnExtras, generalNotes } = useLedgerExtras(supplier.id)

  const [place] = useState<LedgerPlace | undefined>(() => {
    const p = placeBySupplier.get(supplier.id)
    placeBySupplier.delete(supplier.id)
    return p
  })
  const [filters, setFilters] = useState<Set<TimelineFilter>>(() => new Set(place?.filters ?? []))
  const [sort, setSort] = useState<TimelineSort>(place?.sort ?? 'activity')
  const [from, setFrom] = useState(place?.from ?? '')
  const [to, setTo] = useState(place?.to ?? '')
  const [expanded, setExpanded] = useState<string | null>(place?.expanded ?? null)
  // A delivery note linked since she last opened it carries a dot here too
  // (owner, 28.11). `false`: this screen never seeds the seen-store — the
  // supplier's tabs and the notes page do, once the link table is read.
  const dnSeen = useDnSeen(deliveryLinks, false)
  const toggleRow = (r: { key: string; kind: string; recordId: string }, isOpen: boolean) => {
    if (r.kind === 'delivery') dnSeen.markSeen(r.recordId)
    setExpanded(isOpen ? null : r.key)
  }
  const [workMode, setWorkMode] = useState(false)
  // Work mode exists for comparing: a document opened from it shows BESIDE the
  // ledger, and work mode stays on (owner, 28.11 MON-05).
  const [side, setSide] = useState<(typeof all)[number] | null>(null)
  const closeWorkMode = () => { setWorkMode(false); setSide(null) }
  useEffect(() => {
    if (!place?.scrollY) return
    // After the rows have laid out — twice, since the card's data may land a beat later.
    const y = place.scrollY
    const t1 = window.setTimeout(() => window.scrollTo(0, y), 60)
    const t2 = window.setTimeout(() => window.scrollTo(0, y), 400)
    return () => { window.clearTimeout(t1); window.clearTimeout(t2) }
  }, [place])
  // Table or cards (her request 09.11). The choice is per viewer and remembered;
  // until she picks, a phone gets cards and anything wider the table.
  const narrow = useNarrow(700)
  // Side by side needs width; below it the document sits under the ledger.
  const splitNarrow = useNarrow(900)
  const [view, setViewState] = useState<LedgerView>(() => readView() ?? (narrow ? 'cards' : 'table'))
  const setView = (v: LedgerView) => { setViewState(v); writeView(v) }

  const all = useMemo(() => buildSupplierTimeline({
    supplierId: supplier.id,
    openingBalance,
    openingBalanceDate: supplier.openingBalanceDate,
    ledgerRows, invoices, payments, deliveries, returns, returnExtras, orders, statements,
    generalNotes, recordNotes, invoicePayments, deliveryLinks, startDate,
  }), [supplier.id, supplier.openingBalanceDate, openingBalance, ledgerRows, invoices, payments, deliveries,
    returns, returnExtras, orders, statements, generalNotes, recordNotes, invoicePayments, deliveryLinks, startDate])

  const ranged = !!(from || to)
  const shown = useMemo(
    () => sortTimeline(all.filter(r => matchesFilters(r, filters) && inRange(r, from, to)), sort),
    [all, filters, from, to, sort])

  // ── The balance at the range's end — the ledger's rule, chips aside ───────
  // Every money row keeps the running balance it has in the WHOLE ledger; the
  // balance at the end of a range is the last money row inside it.
  const moneyAll = all.filter(r => r.money && r.kind !== 'opening').sort((a, b) => a.ledgerSeq - b.ledgerSeq)
  const carriedIn = from ? moneyAll.filter(r => r.executedAt && r.executedAt < from) : []
  const inRangeMoney = moneyAll.filter(r => inRange(r, from, to))
  const shownClosing = ranged
    ? (inRangeMoney.length ? inRangeMoney[inRangeMoney.length - 1].money!.balance
      : carriedIn.length ? carriedIn[carriedIn.length - 1].money!.balance : openingBalance)
    : closingBalance
  const shownMoney = shown.filter(r => r.money && r.kind !== 'opening')
  const shownDebit = shownMoney.reduce((s, r) => s + r.money!.debit, 0)
  const shownCredit = shownMoney.reduce((s, r) => s + r.money!.credit, 0)

  const toggleFilter = (k: TimelineFilter) => setFilters(prev => {
    const s = new Set(prev)
    if (s.has(k)) s.delete(k); else s.add(k)
    return s
  })

  const canOpen = (o: TimelineOpen | null): boolean => {
    if (!o) return false
    switch (o.kind) {
      case 'ledger':    return !!onOpenRow
      case 'delivery':  return !!onOpenDelivery
      case 'statement': return !!onOpenStatement
      case 'intent':    return !!onNavigate
    }
  }
  const openTarget = (o: TimelineOpen, r?: (typeof all)[number]) => {
    if (workMode && r && o.kind !== 'intent') { setSide(r); return }
    closeWorkMode()
    placeBySupplier.set(supplier.id, { sort, filters: [...filters], from, to, expanded, scrollY: window.scrollY })
    switch (o.kind) {
      case 'ledger':    return onOpenRow?.({ type: o.type, id: o.id })
      case 'delivery':  return onOpenDelivery?.(o.id)
      case 'statement': return onOpenStatement?.(o.id)
      case 'intent':    return onNavigate?.(o.intent)
    }
  }

  // ── Print: what is filtered, oldest first, with balance ───────────────────
  const print = () => {
    const ordered = [...sortTimeline(all.filter(r => matchesFilters(r, filters) && inRange(r, from, to)), 'execution')].reverse()
    const rows: SupplierLedgerPrintRow[] = [
      ...(carriedIn.length
        ? [{ displayDate: isoToDisplay(from), description: 'יתרה לפני התקופה', type: 'פתיחה', debit: 0, credit: 0,
             runningBalance: carriedIn[carriedIn.length - 1].money!.balance, isReset: false }]
        : []),
      ...ordered.map(r => ({
        displayDate: r.kind === 'opening' ? (r.executedAt ? isoToDisplay(r.executedAt) : '') : dmy(r.executedAt),
        description: [r.title, ...r.extra].filter(Boolean).join(' · '),
        type: r.kind === 'opening' ? 'פתיחה' : r.typeLabel,
        debit: r.money?.debit ?? 0,
        credit: r.money?.credit ?? 0,
        runningBalance: r.money?.balance ?? 0,
        isReset: r.isReset,
        infoOnly: !r.money,
      })),
    ]
    printSupplierLedger({
      supplier: { name: supplier.name, contact: supplier.contact, phone: supplier.phone },
      rows,
      fromDisplay: from ? isoToDisplay(from) : '',
      toDisplay: to ? isoToDisplay(to) : '',
      finalBalance: shownClosing,
      logoUrl,
      scopeNote: filters.size ? TIMELINE_FILTERS.filter(f => filters.has(f.key)).map(f => f.label).join(' · ') : '',
    })
  }

  const showBalance = sort === 'execution'
  const cols = `52px 92px 112px minmax(220px, 1fr) 104px 104px 112px 36px`
  const minWidth = '860px'

  type Row = (typeof shown)[number]

  // ── Pieces shared by the table and the cards ─────────────────────────────
  const markButton = (r: Row) => {
    const isMarked = marked.has(r.key)
    return (
      <button
        type="button"
        onClick={e => { e.stopPropagation(); void toggle(r.key) }}
        aria-pressed={isMarked}
        aria-label={isMarked ? 'נבדק ומתאים — לחיצה מבטלת' : 'סימון: נבדק ומתאים'}
        title={isMarked ? 'נבדק ומתאים' : 'סימון: נבדק ומתאים'}
        className="flex items-center justify-center rounded-lg"
        style={{ width: '44px', height: '44px', border: 'none', background: 'transparent', cursor: 'pointer' }}
      >
        <span className="flex items-center justify-center rounded-md"
          style={{ width: '24px', height: '24px', border: `2px solid ${isMarked ? 'var(--ds-st-done-dot)' : 'var(--ds-border)'}`, background: isMarked ? 'var(--ds-st-done-dot)' : 'white' }}>
          {isMarked && <Check className="w-4 h-4" style={{ color: 'white' }} />}
        </span>
      </button>
    )
  }

  const debitCell = (r: Row): ReactNode => {
    const m = r.money
    if (m) return m.excluded && m.movement > 0 ? <s style={{ color: 'var(--ds-muted)' }}>{formatILS(m.movement)}</s> : m.debit > 0 ? formatILS(m.debit) : '—'
    return r.infoAmount ? <span className="text-gray-400" title="לא נספר ביתרה">{formatILS(r.infoAmount)}</span> : ''
  }
  const creditCell = (r: Row): ReactNode => (r.money ? (r.money.credit > 0 ? formatILS(r.money.credit) : '—') : '')

  const rowTags = (r: Row) => (
    <>
      {r.money?.pendingApproval && <Tag bg="var(--ds-tint-wait)" fg="var(--ds-cat-orange)">ממתינה לאישור</Tag>}
      {r.money?.excluded && <Tag bg="var(--ds-tint-error-2)" fg="var(--ds-st-error)">כפילות/שגיאה — לא נספרת</Tag>}
      {r.money?.settledByReceipt && <Tag bg="var(--ds-tint-done-2)" fg="var(--ds-st-done)">נסגר בקבלה — לא נספר</Tag>}
    </>
  )

  const resetBanner = (r: Row, style: CSSProperties) => (
    <div key={r.key} className="flex items-center gap-3"
      style={{ padding: '9px 16px', borderBottom: '1px solid var(--ds-border)', borderTop: '1px dashed var(--brand-primary)', background: 'var(--ds-th-bg)', ...style }}>
      <RotateCcw size={13} style={{ color: 'var(--brand-primary)', flexShrink: 0 }} />
      <span style={{ fontSize: '12px', color: 'var(--brand-primary)', fontWeight: 700, whiteSpace: 'nowrap' }}>
        {dmy(r.executedAt)} · הכרטסת אופסה
      </span>
      <span style={{ fontSize: '12px', color: 'var(--ds-text-2)', flex: 1, minWidth: 0 }}>{r.resetReason}</span>
      <button type="button" onClick={() => onRemoveReset(r.key.replace(/^reset:/, ''))}
        style={{ background: 'transparent', border: 'none', color: 'var(--ds-text-2)', fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline', minHeight: '44px', padding: '0 6px', flexShrink: 0 }}>
        בטל איפוס
      </button>
    </div>
  )

  // Narrow enough to read without scrolling sideways on a portrait tablet —
  // the row above may scroll, its details should not.
  const details = (r: Row) => (
      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', maxWidth: '560px' }}>
        <div className="space-y-2">
          {r.body && <p className="whitespace-pre-wrap text-gray-700" style={{ fontSize: '14px' }}>{r.body}</p>}
          {r.details.length > 0 && (
            <dl className="grid gap-x-4 gap-y-1" style={{ gridTemplateColumns: 'auto 1fr', fontSize: '13px' }}>
              {r.details.map(([k, v]) => (
                <Fragment key={k}>
                  <dt className="text-gray-400">{k}</dt>
                  <dd className="text-gray-700 m-0">{v}</dd>
                </Fragment>
              ))}
            </dl>
          )}
          <dl className="grid gap-x-4 gap-y-1" style={{ gridTemplateColumns: 'auto 1fr', fontSize: '12.5px' }}>
            {r.enteredAt && <><dt className="text-gray-400">נכנס למערכת</dt><dd className="text-gray-600 m-0">{stamp(r.enteredAt)}</dd></>}
            {r.source && <><dt className="text-gray-400">מקור</dt><dd className="text-gray-600 m-0">{r.source}</dd></>}
            {r.extra.map(x => <Fragment key={x}><dt className="text-gray-400">מצב</dt><dd className="text-gray-600 m-0">{x}</dd></Fragment>)}
          </dl>
          {r.open && canOpen(r.open) && (
            <button type="button" onClick={() => openTarget(r.open!, r)}
              style={{ ...btnStyle, color: 'var(--brand-primary)', borderColor: 'var(--brand-primary)' }}>
              {workMode && r.open.kind !== 'intent' ? 'הצגה לצד הכרטסת ←' : 'פתיחת המסמך ←'}
            </button>
          )}
        </div>
        {r.thread && (
          <div>
            <p className="font-bold text-gray-500 mb-1.5" style={{ fontSize: '12px' }}>הערות</p>
            <RecordNotesThread
              supplierId={supplier.id}
              recordType={r.thread.recordType}
              recordId={r.thread.recordId}
              legacy={r.thread.legacy}
              notes={byRecord.get(noteKey(r.thread.recordType, r.thread.recordId)) ?? []}
            />
          </div>
        )}
      </div>
  )

  const totalsLabel = (
    <>
      {ranged ? (to ? `סה״כ בטווח · יתרה ב־${isoToDisplay(to)}` : 'סה״כ בטווח · יתרה עדכנית') : 'סה״כ · יתרה עדכנית'}
      {filters.size > 0 && <span className="block text-gray-400 font-normal" style={{ fontSize: '11.5px' }}>הסכומים לפי הסינון; היתרה — של כל הכרטסת</span>}
    </>
  )

  const emptyText = ranged || filters.size ? 'אין שורות בסינון הזה' : 'אין תנועות עבור ספק זה'

  // ── Cards: the same rows, the same order, the same ✓ and details ─────────
  const cards = (
    <div style={{ padding: '12px' }}>
      {shown.length === 0 && <p className="text-center text-gray-400 py-8" style={{ fontSize: '14px' }}>{emptyText}</p>}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))' }}>
        {shown.map(r => {
          if (r.isReset) return resetBanner(r, { gridColumn: '1 / -1', borderRadius: '12px', border: '1px dashed var(--brand-primary)' })
          const isOpen = expanded === r.key
          const m = r.money
          const ks = KIND_STYLE[r.kind]
          const debit = debitCell(r)
          const credit = creditCell(r)
          return (
            <div key={r.key} className="rounded-xl border overflow-hidden"
              style={{ borderColor: isOpen ? 'var(--brand-primary)' : 'var(--ds-border)', background: m ? 'white' : 'var(--ds-th-bg)', gridColumn: isOpen ? '1 / -1' : undefined }}>
              <div
                role="button" tabIndex={0} aria-expanded={isOpen}
                onClick={() => toggleRow(r, isOpen)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRow(r, isOpen) } }}
                className="flex gap-2"
                style={{ padding: '10px 12px', cursor: 'pointer', minHeight: '56px' }}
              >
                <div className="flex-1 min-w-0 text-right">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="rounded-md font-bold" style={{ fontSize: '11.5px', padding: '3px 8px', background: ks.bg, color: ks.fg, whiteSpace: 'nowrap' }}>
                      {r.typeLabel}
                    </span>
                    <span className="text-gray-500" style={{ fontSize: '12.5px' }}>{r.kind === 'opening' && !r.executedAt ? '' : dmy(r.executedAt)}</span>
                  </div>
                  <p className="text-gray-800 font-semibold" style={{ fontSize: '14.5px', marginTop: '6px' }}>
                    {r.kind === 'delivery' && dnSeen.isNew(r.recordId) && <NewDot />}{r.title || '—'}{rowTags(r)}
                  </p>
                  {(r.extra.length > 0 || r.source) && (
                    <p className="text-gray-400" style={{ fontSize: '12px', marginTop: '2px' }}>{[...r.extra, r.source].filter(Boolean).join(' · ')}</p>
                  )}
                  <div className="flex flex-wrap gap-x-5 gap-y-1" style={{ marginTop: '8px', fontSize: '13.5px' }}>
                    {debit !== '' && debit !== '—' && <span><span className="text-gray-400" style={{ fontSize: '11.5px' }}>חובה </span><span className="font-semibold" style={{ color: 'var(--ds-st-wait)' }}>{debit}</span></span>}
                    {credit !== '' && credit !== '—' && <span><span className="text-gray-400" style={{ fontSize: '11.5px' }}>זכות </span><span className="font-semibold" style={{ color: 'var(--ds-st-done)' }}>{credit}</span></span>}
                    {/* NEW-01 (owner 30.11): the balance belongs to money rows only —
                        invoices, credit notes, payments. A card without one says
                        why, instead of looking like a balance that failed to show. */}
                    {showBalance && !m && (
                      <span className="text-gray-400" style={{ fontSize: '12px', marginInlineStart: 'auto' }}>לא משנה את היתרה</span>
                    )}
                    {showBalance
                      ? (m && (
                        <span className="rounded-lg" style={{ background: 'var(--brand-active-bg)', padding: '2px 8px', marginInlineStart: 'auto' }}>
                          <span className="text-gray-500" style={{ fontSize: '11.5px' }}>יתרה אחרי השורה </span>
                          <b style={{ color: 'var(--brand-primary)' }}>{formatILS(m.balance)}</b>
                        </span>))
                      : <span className="text-gray-400" style={{ fontSize: '12px' }}>פעילות אחרונה {stamp(r.lastActivityAt)}</span>}
                  </div>
                </div>
                <div className="flex flex-col items-center justify-between" style={{ flexShrink: 0 }}>
                  {r.kind !== 'opening' ? markButton(r) : <span style={{ height: '44px' }} />}
                  <span className="text-gray-400">{isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}</span>
                </div>
              </div>
              {isOpen && (
                <div style={{ padding: '8px 14px 14px', background: 'var(--ds-th-bg)', borderTop: '1px solid var(--ds-active-bg)' }}>
                  {details(r)}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl"
        style={{ marginTop: '12px', padding: '12px 14px', borderTop: '2px solid var(--brand-primary)', background: 'var(--brand-active-bg)' }}>
        <span className="font-bold text-right text-gray-600" style={{ fontSize: '12.5px', flex: '1 1 180px' }}>{totalsLabel}</span>
        <span style={{ fontSize: '13.5px' }}><span className="text-gray-500" style={{ fontSize: '11.5px' }}>חובה </span><span className="font-semibold" style={{ color: 'var(--ds-st-wait)' }}>{shownDebit > 0 ? formatILS(shownDebit) : '—'}</span></span>
        <span style={{ fontSize: '13.5px' }}><span className="text-gray-500" style={{ fontSize: '11.5px' }}>זכות </span><span className="font-semibold" style={{ color: 'var(--ds-st-done)' }}>{shownCredit > 0 ? formatILS(shownCredit) : '—'}</span></span>
        <span><span className="text-gray-500" style={{ fontSize: '11.5px' }}>יתרה </span><span className="font-black" style={{ color: 'var(--brand-primary)', fontSize: '15px' }}>{formatILS(shownClosing)}</span></span>
      </div>
    </div>
  )

  const body = (inOverlay: boolean) => (
    <div className={inOverlay ? '' : 'bg-white rounded-2xl shadow-sm border overflow-hidden'} style={inOverlay ? undefined : { borderColor: 'var(--ds-border)' }} dir="rtl">
      {/* ── Toolbar: range, order, print, work mode ── */}
      <div className="px-5 py-3 border-b flex flex-wrap items-end gap-2" style={{ borderColor: 'var(--ds-border)' }}>
        <h2 className="font-bold text-gray-800" style={{ alignSelf: 'center', marginInlineEnd: '8px' }}>כרטסת</h2>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--ds-text-2)', fontWeight: 700 }}>
          מתאריך
          <DateField value={from} onChange={e => setFrom(e.target.value)} style={dateStyle} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--ds-text-2)', fontWeight: 700 }}>
          עד תאריך
          <DateField value={to} onChange={e => setTo(e.target.value)} style={dateStyle} />
        </label>
        {ranged && <button type="button" onClick={() => { setFrom(''); setTo('') }} style={btnStyle}>כל התקופה</button>}
        {/* NEW-01 (owner 30.11, option ג): the order as underline tabs, like the
            tabs on every other screen; the view as a small pair of icons beside
            them. Two filled switches side by side read as "not clear, not nice". */}
        <div role="tablist" aria-label="סדר השורות" className="inline-flex" style={{ gap: '18px', alignSelf: 'center' }}>
          {([
            ['activity', 'פעילות אחרונה', 'מה שנכנס למערכת או קיבל הערה לאחרונה — למעלה'],
            ['execution', 'כרטסת עם יתרה', 'סדר כרטסת רגיל: לפי תאריך המסמך, עם היתרה המצטברת בכל שורה כספית'],
          ] as const).map(([k, label, tip]) => (
            <button
              key={k} type="button" role="tab" aria-selected={sort === k} onClick={() => setSort(k)} title={tip}
              style={{
                minHeight: '44px', padding: '0 2px', fontSize: '14px', fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
                border: 'none', background: 'none',
                borderBottom: sort === k ? '2.5px solid var(--brand-primary)' : '2.5px solid transparent',
                color: sort === k ? 'var(--brand-primary)' : 'var(--ds-text-2)',
              }}
            >{label}</button>
          ))}
        </div>
        <div role="radiogroup" aria-label="תצוגה" className="inline-flex" style={{ border: '1px solid var(--ds-border)', borderRadius: '11px', padding: '2px', gap: '2px', alignSelf: 'center' }}>
          {([['table', 'טבלה', List], ['cards', 'כרטיסים', LayoutGrid]] as const).map(([k, label, Icon]) => (
            <button
              key={k} type="button" role="radio" aria-checked={view === k} aria-label={label} title={label} onClick={() => setView(k)}
              style={{
                minHeight: '40px', minWidth: '40px', padding: '0 10px', fontFamily: 'inherit', cursor: 'pointer', border: 'none', borderRadius: '9px',
                background: view === k ? 'var(--brand-active-bg)' : 'transparent', color: view === k ? 'var(--brand-primary)' : 'var(--ds-text-2)',
              }}
            ><Icon className="w-4 h-4" /></button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2" style={{ marginInlineStart: 'auto' }}>
          <button type="button" onClick={print} style={{ ...btnStyle, color: 'var(--brand-primary)', borderColor: 'var(--brand-primary)' }}>
            <Printer className="w-4 h-4" /> הדפסת כרטסת
          </button>
          {!inOverlay && <WorkModeButton onClick={() => setWorkMode(true)} />}
          {inOverlay && side && (
            <button type="button" onClick={() => setSide(null)} style={btnStyle}>סגירת המסמך שבצד</button>
          )}
        </div>
      </div>

      {/* What the chosen order means, in words (NEW-01: "את 4 לא הבנתי מה ואיך לעשות"). */}
      <p className="px-5 py-2 border-b text-right" style={{ borderColor: 'var(--ds-border)', fontSize: '12.5px', color: 'var(--ds-text-2)', margin: 0, background: 'var(--ds-th-bg)' }}>
        {sort === 'execution'
          ? <>מסודר לפי <b>תאריך הביצוע</b> (החדש למעלה), ובכל שורה כספית — <b>היתרה אחריה</b>.</>
          : <>מסודר לפי <b>מה שנכנס למערכת או קיבל הערה לאחרונה</b>. ליתרה מצטברת בכל שורה — בחרי &quot;כרטסת עם יתרה&quot;.</>}
      </p>

      {/* ── Chips ── */}
      <div className="px-5 py-2.5 border-b flex flex-wrap gap-2 items-center" style={{ borderColor: 'var(--ds-border)' }}>
        <button
          type="button" onClick={() => setFilters(new Set())} aria-pressed={filters.size === 0}
          className="rounded-full font-bold"
          style={{ minHeight: '40px', padding: '0 14px', fontSize: '13px', border: '1px solid', cursor: 'pointer', fontFamily: 'inherit',
            ...(filters.size === 0 ? { background: 'var(--ds-text)', color: 'white', borderColor: 'var(--ds-text)' } : { background: 'white', color: 'var(--ds-text-2)', borderColor: 'var(--ds-border)' }) }}
        >הכל</button>
        {TIMELINE_FILTERS.map(f => {
          const on = filters.has(f.key)
          const n = all.filter(r => matchesFilters(r, new Set([f.key])) && r.kind !== 'opening' && r.kind !== 'reset').length
          return (
            <button
              key={f.key} type="button" onClick={() => toggleFilter(f.key)} aria-pressed={on}
              className="rounded-full font-bold inline-flex items-center gap-1.5"
              style={{ minHeight: '40px', padding: '0 14px', fontSize: '13px', border: '1px solid', cursor: 'pointer', fontFamily: 'inherit',
                ...(on ? { background: 'var(--brand-primary)', color: 'white', borderColor: 'var(--brand-primary)' } : { background: 'white', color: 'var(--ds-text-2)', borderColor: 'var(--ds-border)' }) }}
            >
              {on && <Check className="w-3.5 h-3.5" />}
              {f.label}
              <span style={{ fontSize: '11.5px', opacity: 0.75 }}>{n}</span>
            </button>
          )
        })}
      </div>

      {banners}
      {marksError && (
        <div className="text-right" style={{ padding: '8px 20px', background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)', fontSize: '13px' }}>
          הסימון לא נשמר: {marksError}
        </div>
      )}

      {view === 'cards' ? cards : (
      /* ── The table — scrolls sideways in its own box on a portrait tablet ── */
      <div style={{ overflowX: 'auto' }}>
        <div
          className="grid border-b font-semibold text-gray-400 tracking-wider items-center"
          style={{ gridTemplateColumns: cols, borderColor: 'var(--ds-border)', fontSize: '11px', minWidth, padding: '8px 12px', columnGap: '8px' }}
        >
          <span className="text-center" title="נבדק ומתאים">✓</span>
          <span className="text-right">תאריך ביצוע</span>
          <span className="text-right">סוג</span>
          <span className="text-right">תיאור</span>
          <span className="text-center">חובה</span>
          <span className="text-center">זכות</span>
          <span className="text-right">{showBalance ? 'יתרה' : 'פעילות אחרונה'}</span>
          <span />
        </div>

        {shown.length === 0 && (
          <p className="text-center text-gray-400 py-8" style={{ fontSize: '14px' }}>
            {emptyText}
          </p>
        )}

        {shown.map(r => {
          if (r.isReset) return resetBanner(r, { minWidth })
          const isOpen = expanded === r.key
          const markable = r.kind !== 'opening'
          const m = r.money
          const ks = KIND_STYLE[r.kind]
          return (
            <Fragment key={r.key}>
              <div
                role="button" tabIndex={0} aria-expanded={isOpen}
                onClick={() => toggleRow(r, isOpen)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleRow(r, isOpen) } }}
                className="grid items-center"
                style={{
                  gridTemplateColumns: cols, minWidth, minHeight: '56px', padding: '6px 12px', columnGap: '8px',
                  borderBottom: isOpen ? 'none' : '1px solid var(--ds-border)', cursor: 'pointer',
                  background: isOpen ? 'var(--ds-th-bg)' : m ? 'white' : 'var(--ds-th-bg)',
                }}
              >
                {/* ✓ — נבדק ומתאים */}
                <span className="flex justify-center">
                  {markable && markButton(r)}
                </span>
                <span className="text-right text-gray-500" style={{ fontSize: '12.5px' }}>
                  {r.kind === 'opening' ? (r.executedAt ? dmy(r.executedAt) : '') : dmy(r.executedAt)}
                </span>
                <span>
                  <span className="rounded-md font-bold" style={{ fontSize: '11.5px', padding: '3px 8px', background: ks.bg, color: ks.fg, whiteSpace: 'nowrap' }}>
                    {r.typeLabel}
                  </span>
                </span>
                <span className="text-right min-w-0" style={{ fontSize: '13.5px' }}>
                  {r.kind === 'delivery' && dnSeen.isNew(r.recordId) && <NewDot />}<span className="text-gray-700">{r.title || '—'}</span>
                  {rowTags(r)}
                  {(r.extra.length > 0 || r.source) && (
                    <span className="block text-gray-400 truncate" style={{ fontSize: '12px', marginTop: '1px' }}>
                      {[...r.extra, r.source].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </span>
                <span className="text-center font-medium" style={{ color: 'var(--ds-st-wait)', fontSize: '13.5px' }}>
                  {debitCell(r)}
                </span>
                <span className="text-center font-medium" style={{ color: 'var(--ds-st-done)', fontSize: '13.5px' }}>
                  {creditCell(r)}
                </span>
                <span className="text-right" style={{ fontSize: showBalance ? '14px' : '12px' }}>
                  {showBalance
                    ? (m ? <b className="text-gray-800">{formatILS(m.balance)}</b> : '')
                    : <span className="text-gray-500">{stamp(r.lastActivityAt)}</span>}
                </span>
                <span className="flex justify-center text-gray-400">
                  {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                </span>
              </div>

              {isOpen && (
                <div style={{ minWidth, padding: '4px 20px 16px', background: 'var(--ds-th-bg)', borderBottom: '1px solid var(--ds-border)' }}>
                  {details(r)}
                </div>
              )}
            </Fragment>
          )
        })}

        {/* ── Totals ── */}
        <div className="grid items-center"
          style={{ gridTemplateColumns: cols, minWidth, padding: '12px', columnGap: '8px', borderTop: '2px solid var(--brand-primary)', background: 'var(--brand-active-bg)' }}>
          <span /><span /><span />
          <span className="font-bold text-right text-gray-600" style={{ fontSize: '12.5px' }}>
            {totalsLabel}
          </span>
          <span className="text-center font-semibold" style={{ color: 'var(--ds-st-wait)', fontSize: '13.5px' }}>{shownDebit > 0 ? formatILS(shownDebit) : '—'}</span>
          <span className="text-center font-semibold" style={{ color: 'var(--ds-st-done)', fontSize: '13.5px' }}>{shownCredit > 0 ? formatILS(shownCredit) : '—'}</span>
          <span className="font-black text-right" style={{ color: 'var(--brand-primary)', fontSize: '15px' }}>{formatILS(shownClosing)}</span>
          <span />
        </div>
      </div>
      )}
    </div>
  )

  return (
    <>
      {workMode
        ? <div className="bg-white rounded-2xl border text-center text-gray-400 py-10" style={{ borderColor: 'var(--ds-border)', fontSize: '14px' }}>הכרטסת פתוחה במצב עבודה</div>
        : body(false)}
      <WorkMode open={workMode} onClose={closeWorkMode} title={`כרטסת · ${supplier.name}`}>
        <div style={{ display: 'flex', flexDirection: splitNarrow ? 'column' : 'row', height: '100%', minHeight: 0 }}>
          <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'auto' }}>{body(true)}</div>
          {side && (
            <SideDocument
              row={side}
              narrow={splitNarrow}
              invoices={invoices} deliveries={deliveries} statements={statements}
              onClose={() => setSide(null)}
              onOpenFull={side.open ? () => { const o = side.open!; setSide(null); openTarget(o) } : undefined}
            />
          )}
        </div>
      </WorkMode>
    </>
  )
}

// ── The document beside the ledger, in work mode ─────────────────────────────
// Invoices, credit notes, delivery notes and statements carry a file; a payment
// has none, so its details are what shows. "פתיחה במסך מלא" leaves work mode for
// the record's own page, the way the button always did outside work mode.
type SideRow = ReturnType<typeof buildSupplierTimeline>[number]
function SideDocument({ row, narrow, invoices, deliveries, statements, onClose, onOpenFull }: {
  row: SideRow; narrow: boolean
  invoices: Invoice[]; deliveries: DeliveryNote[]; statements: VendorStatement[]
  onClose: () => void; onOpenFull?: () => void
}) {
  const o = row.open
  const src = useMemo<{ path: string; drive: string }>(() => {
    if (!o) return { path: '', drive: '' }
    if (o.kind === 'ledger') {
      const inv = invoices.find(i => i.id === o.id)
      return { path: (inv?.storage_url ?? '').trim(), drive: (inv?.driveFileLink ?? '').trim() }
    }
    if (o.kind === 'delivery') {
      const n = deliveries.find(d => d.id === o.id)
      return { path: (n?.storageUrl ?? '').trim(), drive: (n?.driveFileLink ?? '').trim() }
    }
    if (o.kind === 'statement') {
      const st = statements.find(x => x.id === o.id)
      return { path: (st?.storage_url ?? '').trim(), drive: (st?.drive_file_link ?? '').trim() }
    }
    return { path: '', drive: '' }
  }, [o, invoices, deliveries, statements])
  const [url, setUrl] = useState<string | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading')
  useEffect(() => {
    let live = true
    const done = (u: string | null) => { if (live) { setUrl(u); setState(u ? 'ready' : 'none') } }
    ;(async () => {
      if (src.path) {
        if (/^https?:\/\//i.test(src.path)) return done(src.path)
        const data = await signedDocUrl(src.path, 3600)
        if (data?.signedUrl) return done(data.signedUrl)
      }
      done(src.drive || null)
    })()
    return () => { live = false }
  }, [src])
  return (
    <aside dir="rtl" className="flex flex-col bg-white"
      style={narrow
        ? { height: '60vh', borderTop: '2px solid var(--brand-primary)' }
        : { width: 'min(42%, 680px)', borderInlineStart: '2px solid var(--brand-primary)', minHeight: 0 }}>
      <div className="flex items-center gap-2 flex-wrap px-4 py-2.5 border-b" style={{ borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}>
        <span className="rounded-md font-bold" style={{ fontSize: '11.5px', padding: '3px 8px', background: KIND_STYLE[row.kind].bg, color: KIND_STYLE[row.kind].fg }}>{row.typeLabel}</span>
        <b className="text-gray-800 truncate" style={{ fontSize: '14px', minWidth: 0, flex: '1 1 120px' }}>{row.title || '—'}</b>
        {onOpenFull && (
          <button type="button" onClick={onOpenFull} style={{ ...btnStyle, minHeight: '36px', color: 'var(--brand-primary)', borderColor: 'var(--brand-primary)' }}>
            פתיחה במסך מלא ←
          </button>
        )}
        <button type="button" onClick={onClose} title="סגירת המסמך שבצד" aria-label="סגירת המסמך שבצד"
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-text-2)', minWidth: 40, minHeight: 40 }}>
          <X className="w-5 h-5" style={{ margin: '0 auto' }} />
        </button>
      </div>
      {row.details.length > 0 && (
        <dl className="grid gap-x-4 gap-y-1 px-4 py-2 border-b m-0" style={{ gridTemplateColumns: 'auto 1fr', fontSize: '13px', borderColor: 'var(--ds-border)' }}>
          {row.details.map(([k, v]) => (
            <Fragment key={k}>
              <dt className="text-gray-400">{k}</dt>
              <dd className="text-gray-700 m-0">{v}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      <div className="flex-1 flex" style={{ minHeight: 0, background: 'var(--ds-tag-bg)' }}>
        {state === 'ready' && url
          ? <DocumentBody url={url} />
          : <div className="m-auto text-gray-400" style={{ fontSize: '14px', padding: '24px', textAlign: 'center' }}>
              {state === 'loading' ? 'טוען את המסמך…' : 'אין מסמך מצורף לשורה הזו'}
            </div>}
      </div>
    </aside>
  )
}

function Tag({ bg, fg, children }: { bg: string; fg: string; children: ReactNode }) {
  return (
    <span className="rounded-md font-bold" style={{ fontSize: '10.5px', padding: '2px 6px', background: bg, color: fg, marginInlineStart: '6px', whiteSpace: 'nowrap' }}>
      {children}
    </span>
  )
}
