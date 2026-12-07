import { useEffect, useRef, useState } from 'react'
import { Ban, ChevronDown, Eye, Pencil, Plus, Search, Undo2, Users } from 'lucide-react'
import CustomerOrdersBook from '../pipeline/CustomerOrdersBook'
import { RecordNotesThread } from './RecordNotesThread'
import { useDeliveryLinks } from '../../hooks/useDeliveryLinks'
import { useDnSeen } from '../../lib/dnSeen'
import { NewDot } from '../ui/NewDot'
import { intakeShort } from '../../lib/intakeSource'
import { stripPrices } from '../../lib/lineItemsFormat'
import { newestFirst, enteredAt } from '../../lib/recency'
import { STATUS } from '../../theme/status'
import { fmtILS } from '../../utils/pdf/pdfConfig'
import type { Invoice, DeliveryNote } from '../../data/mockData'
import { isWaitingCustomerOrder, isOnTheWay, hasArrived, type Order, type CustomerStatus } from '../../hooks/useOrders'
import { LikeButton } from '../employee/UpcomingOrders'
import type { ReturnEntry } from '../../hooks/useReturns'
import { RETURN_STATE_LABEL, type ReturnState } from '../../lib/matching'

// ── The supplier card's record tabs — ONE component for both roles ───────────
//
// The owner (31.10 design; 03.11 and 05.11 "it is the same system"): the
// employee's supplier card and Hadas's are the same card. These five tabs are
// rendered by BOTH — `SupplierDetail` (manager, `showAmounts`) and
// `EmployeeSupplierView` (employee). The manager's card adds its own tabs
// (כרטסת, תשלומים, התאמת כרטסת) to the same bar through `before`/`after`; their
// content stays in SupplierDetail.
//
// Amounts: only with `showAmounts`. An employee reads the `_v` views, which NULL
// every figure anyway — but the column is left OUT rather than shown empty, so an
// empty cell never reads as ₪0.
//
// No status labels (owner, 05.11 — customer orders are the one exception, and
// they live in CustomerOrdersBook). A row opens in place with its note thread.
// Newest first everywhere. Touch targets ≥ 44px.
//
// The customer-orders tab IS the notebook (`CustomerOrdersBook`), filtered to
// this supplier — one source of truth for buckets, editing and notes.

export type RecordTab = 'invoices' | 'deliveries' | 'supplierOrders' | 'customerOrders' | 'returns'
/** A tab the parent adds to the same bar (the manager's ledger, payments…). */
export interface ExtraTab { key: string; label: string; count?: number; alerts?: number }

const MIN = 44
const HAIR = 'var(--ds-border)'
const RETURN_STATE_TONE: Record<ReturnState, { background: string; color: string }> = {
  awaiting: { background: STATUS.blue.bg, color: STATUS.blue.fg },
  credited: { background: STATUS.green.bg, color: STATUS.green.fg },
  rejected: { background: STATUS.gray.bg, color: STATUS.gray.fg },
}

/** An amount for the row's sub-line — or nothing at all without `showAmounts`. */
function amt(show: boolean, n: number | null | undefined): string | false {
  return show && typeof n === 'number' && n !== 0 && fmtILS(n)
}

const RECORD_TABS: RecordTab[] = ['invoices', 'deliveries', 'supplierOrders', 'customerOrders', 'returns']
function isRecordTab(t: string): t is RecordTab { return (RECORD_TABS as string[]).includes(t) }

/** "2026-06-14…" → "14/06/2026" — the exact day the goods came (owner, 28.11). */
function dayIso(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso
}
/** DD/MM/YYYY → YYYY-MM-DD ('' when absent). */
function displayToIso(d: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || '')
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}

/** A credit note — by its sub-type, by the view's sign flag (the only signal an
 *  employee has, her amount being masked), or by sign where the amount is visible. */
function isCredit(inv: Invoice): boolean {
  return inv.invoice_type === 'זיכוי' || inv.is_credit === true || (typeof inv.amount === 'number' && inv.amount < 0)
}

export interface SupplierTabsProps {
  /** Manager: figures on every row. Employee: none, not even an empty column. */
  showAmounts?: boolean
  /** Parent-owned tabs, drawn on the same bar before / after the five. */
  before?: ExtraTab[]
  after?: ExtraTab[]
  /** Open this row on mount (e.g. `ord:<id>` after a 👍). */
  initialOpenKey?: string | null
  /** Supplier-orders sub-view on mount. */
  initialOrderView?: 'open' | 'arrived'
  /** A new supplier order (restock). Absent = no button. */
  onNewOrder?: () => void
  /** Extra actions on an invoice row (the manager's "שולם"). */
  invoiceExtra?: (inv: Invoice) => React.ReactNode
  supplier: { id: string; name: string }
  invoices: Invoice[]
  deliveries: DeliveryNote[]
  /** Every order of this supplier (any state). */
  orders: Order[]
  returns: ReturnEntry[]
  onOpenInvoice: (inv: Invoice) => void
  onOpenDelivery?: (deliveryNoteId: string) => void
  onArriveOrder?: (orderId: string) => void | Promise<unknown>
  /** "ביטול הגעה" — both roles, no confirmation (owner, 28.11). */
  onUnarriveOrder?: (orderId: string) => Promise<void>
  onOpenDoc: (driveLink?: string, storagePath?: string) => void
  onIntake: () => void
  onNewCustomerOrder: () => void
  onAddReturn: () => void
  onSetCustomerStatus: (orderId: string, next: CustomerStatus) => Promise<void>
  /** A customer order passes its reason; a supplier order passes none (28.11). */
  onCancelOrder: (orderId: string, reason?: string) => Promise<void>
  onUncancelOrder: (orderId: string) => Promise<void>
  onUpdateOrder: (orderId: string, body: { description: string; customerName: string; customerPhone: string; expectedDate: string }) => Promise<void>
  /** Inline forms (intake / customer order) rendered above the tab's list. */
  children?: React.ReactNode
  tab: RecordTab | string
  onTab: (t: RecordTab | string) => void
  /** The parent's data is still on its first read — empty lists say "טוען…". */
  loading?: boolean
}

function TabButton({ label, count, alerts, selected, onClick }: { label: string; count?: number; alerts?: number; selected: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 whitespace-nowrap"
      style={{
        background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
        padding: '11px 14px', minHeight: MIN, marginBottom: '-1px',
        fontSize: '14.5px', fontWeight: selected ? 700 : 500,
        color: selected ? 'var(--ds-action)' : 'var(--ds-text-2)',
        borderBottom: `2px solid ${selected ? 'var(--ds-action)' : 'transparent'}`,
      }}
    >
      {label}
      {count != null && (
        // v2 counter pill: action + white on the selected tab, quiet grey otherwise.
        <span className="ds-pill" style={{ fontSize: '12px', fontWeight: 600, minWidth: 22, padding: '1px 7px', textAlign: 'center',
          background: selected ? 'var(--ds-action)' : 'var(--ds-count-bg)', color: selected ? '#fff' : 'var(--ds-text-2)' }}>{count}</span>
      )}
      {!!alerts && (
        <span className="rounded-full" style={{ background: STATUS.red.bg, color: STATUS.red.fg, fontSize: '13px', fontWeight: 800, padding: '1px 7px' }}>{alerts}</span>
      )}
    </button>
  )
}

function ActionButton({ onClick, children, primary = false, disabled = false }: {
  onClick: () => void; children: React.ReactNode; primary?: boolean
  /** While a save is in flight: the button is inert AND looks it, so a second tap
   *  neither fires again nor leaves the person wondering whether the first did. */
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center gap-1.5 font-bold"
      style={{
        minHeight: MIN, padding: '0 16px', fontSize: '14px', fontFamily: 'inherit', cursor: disabled ? 'wait' : 'pointer', borderRadius: '10px',
        opacity: disabled ? 0.6 : 1,
        border: primary ? 'none' : '1px solid var(--brand-primary)',
        background: primary ? 'var(--brand-primary)' : 'white',
        color: primary ? 'white' : 'var(--brand-primary)',
      }}
    >{children}</button>
  )
}

/** One row of a tab: a summary line that opens in place. */
function Row({ title, sub, badge, open, onToggle, children }: {
  title: React.ReactNode
  sub?: React.ReactNode
  badge?: React.ReactNode
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div style={{ borderBottom: `1px solid ${HAIR}`, background: open ? 'var(--ds-th-bg)' : 'white' }}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } }}
        className="flex items-center justify-between gap-3"
        style={{ padding: '10px 16px', minHeight: 56, cursor: 'pointer' }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="font-bold text-gray-800" style={{ fontSize: '14px' }}>{title}</div>
          {sub && <div style={{ fontSize: '13px', color: 'var(--ds-text-2)', marginTop: 2 }}>{sub}</div>}
        </div>
        <div className="flex items-center gap-2" style={{ flex: 'none' }}>
          {badge}
          <ChevronDown className="w-4 h-4" style={{ color: 'var(--ds-muted)', transform: open ? 'rotate(180deg)' : undefined }} />
        </div>
      </div>
      {open && <div style={{ padding: '4px 16px 16px', display: 'grid', gap: '12px' }}>{children}</div>}
    </div>
  )
}

function Notes(props: React.ComponentProps<typeof RecordNotesThread>) {
  return (
    <div>
      <div className="text-[13px] font-bold" style={{ color: 'var(--ds-text-2)', marginBottom: 6 }}>הערות</div>
      <RecordNotesThread {...props} />
    </div>
  )
}

function Empty({ text, loading = false }: { text: string; loading?: boolean }) {
  // While the first read is still out, "no invoices" is a false statement — the
  // list is empty only because it has not arrived. Say that instead.
  return <p className="text-center text-gray-400" style={{ fontSize: '15px', padding: '36px 12px', margin: 0 }}>{loading ? 'טוען…' : text}</p>
}

function Chips<K extends string>({ value, onChange, items }: { value: K; onChange: (k: K) => void; items: [K, string, number][] }) {
  return (
    <div className="flex gap-2 flex-wrap" style={{ padding: '10px 14px', borderBottom: `1px solid ${HAIR}` }}>
      {items.map(([k, label, n]) => {
        const on = value === k
        return (
          <button
            key={k}
            type="button"
            onClick={() => onChange(k)}
            className="rounded-full font-bold"
            style={{
              minHeight: MIN, padding: '0 16px', fontSize: '13.5px', cursor: 'pointer', fontFamily: 'inherit',
              border: `1px solid ${on ? 'var(--brand-primary)' : 'var(--ds-border)'}`,
              background: on ? 'var(--brand-primary)' : 'white',
              color: on ? 'white' : 'var(--ds-text-2)',
            }}
          >{label} · {n}</button>
        )
      })}
    </div>
  )
}

export default function SupplierTabs(p: SupplierTabsProps) {
  const { supplier, tab, onTab } = p
  const show = !!p.showAmounts
  const { data: links, loading: linksLoading, invoicesFor, deliveriesFor } = useDeliveryLinks()
  const seen = useDnSeen(links, !linksLoading)
  const [openKey, setOpenKey] = useState<string | null>(p.initialOpenKey ?? null)
  const [q, setQ] = useState('')
  const [orderView, setOrderView] = useState<'open' | 'arrived'>(p.initialOrderView ?? 'open')
  // Which order's 👍 is saving. Home's list (UpcomingOrders) always tracked this;
  // here it did not, so a double tap marked the same order arrived twice.
  const [arriving, setArriving] = useState<string | null>(null)
  const arrive = (id: string) => {
    if (arriving || !p.onArriveOrder) return
    setArriving(id)
    void Promise.resolve(p.onArriveOrder(id)).finally(() => setArriving(null))
  }
  // A later 👍 on the same card re-targets the row without remounting it —
  // adjusted during render when the target changes (React's documented
  // alternative to an effect that only copies a prop into state).
  const target = `${p.initialOpenKey ?? ''}|${p.initialOrderView ?? ''}`
  const [seenTarget, setSeenTarget] = useState(target)
  if (target !== seenTarget) {
    setSeenTarget(target)
    if (p.initialOpenKey) setOpenKey(p.initialOpenKey)
    if (p.initialOrderView) setOrderView(p.initialOrderView)
  }
  const toggle = (k: string) => setOpenKey(openKey === k ? null : k)

  const invoices = p.invoices.filter(i => !isCredit(i)).sort(newestFirst)
  // A credit note already matched to a return shows ON that return, not twice.
  const matchedCredits = new Set(p.returns.map(r => r.creditInvoiceId).filter(Boolean) as string[])
  const credits = p.invoices.filter(i => isCredit(i) && !matchedCredits.has(i.id))
  // Newest first — and "new" includes a note linked just now (owner, 28.11):
  // no approvals, so the link itself is what she should notice. No archive.
  const linkedAt = (id: string) => links.filter(l => l.deliveryNoteId === id).map(l => l.createdAt ?? '').sort().pop() ?? ''
  const recency = (n: DeliveryNote) => {
    const e = enteredAt(n)
    const l = linkedAt(n.id)
    return l > e ? l : e
  }
  const deliveries = p.deliveries
    .filter(n => n.stage !== 'awaiting_goods' && !n.isDuplicate)
    .sort((a, b) => recency(b).localeCompare(recency(a)))
  const noteById = new Map(p.deliveries.map(n => [n.id, n]))
  const invById = new Map(p.invoices.map(i => [i.id, i]))
  const live = p.orders.filter(o => !o.cancelledAt)
  const supplierOrders = live.filter(o => !o.carriedBy)
  const openOrders = supplierOrders.filter(isOnTheWay)
    .sort((a, b) => (b.isoDate || '').localeCompare(a.isoDate || ''))
  const arrivedOrders = supplierOrders.filter(hasArrived)
    .sort((a, b) => (b.arrivedAt || b.isoDate || '').localeCompare(a.arrivedAt || a.isoDate || ''))
  const customerOrders = p.orders.filter(o => !!o.customerName)
  const waitingCustomers = customerOrders.filter(isWaitingCustomerOrder).length
  const orderOfNote = (noteId: string) =>
    p.orders.find(o => o.deliveryNoteId === noteId && !o.customerName) ?? p.orders.find(o => o.deliveryNoteId === noteId)

  // Returns and credit notes, one list, newest first.
  type RC = { kind: 'return'; r: ReturnEntry; at: string } | { kind: 'credit'; inv: Invoice; at: string }
  const returnsAndCredits: RC[] = [
    ...p.returns.map(r => ({ kind: 'return' as const, r, at: enteredAt(r as unknown as { createdAt?: string; dateIso?: string }) })),
    ...credits.map(inv => ({ kind: 'credit' as const, inv, at: enteredAt(inv) })),
  ].sort((a, b) => (b.at || '').localeCompare(a.at || ''))

  const qq = q.trim().toLowerCase()
  const shownInvoices = qq
    ? invoices.filter(i => `${i.invoiceNumber ?? ''} ${i.id}`.toLowerCase().includes(qq))
    : invoices

  const tabs: [RecordTab, string, number][] = [
    ['invoices', 'חשבוניות', invoices.length],
    ['deliveries', 'תעודות משלוח', deliveries.length],
    ['supplierOrders', 'הזמנות מספקים', openOrders.length],
    ['customerOrders', 'הזמנות לקוחות', waitingCustomers],
    ['returns', 'זיכויים וחזרות', returnsAndCredits.length],
  ]

  const action = tab === 'deliveries'
    ? <ActionButton primary onClick={p.onIntake}><Plus className="w-4 h-4" />קליטת סחורה</ActionButton>
    : tab === 'supplierOrders' && p.onNewOrder
      ? <ActionButton onClick={p.onNewOrder}><Plus className="w-4 h-4" />הזמנה חדשה מהספק</ActionButton>
    : tab === 'customerOrders'
      ? <ActionButton onClick={p.onNewCustomerOrder}><Plus className="w-4 h-4" />הזמנה ללקוחה</ActionButton>
      : tab === 'returns'
        ? <ActionButton primary onClick={p.onAddReturn}><Plus className="w-4 h-4" />הוסף חזרה</ActionButton>
        : null

  return (
    <div className="space-y-3" dir="rtl">
      <div role="tablist" aria-label="אזורי הספק" className="flex flex-wrap" style={{ borderBottom: '2px solid var(--ds-border)', gap: '2px' }}>
        {(p.before ?? []).map(t => (
          <TabButton key={t.key} label={t.label} count={t.count} alerts={t.alerts} selected={tab === t.key} onClick={() => { onTab(t.key); setOpenKey(null) }} />
        ))}
        {tabs.map(([k, label, n]) => (
          <TabButton key={k} label={label} count={n} selected={tab === k} onClick={() => { onTab(k); setOpenKey(null) }} />
        ))}
        {(p.after ?? []).map(t => (
          <TabButton key={t.key} label={t.label} count={t.count} alerts={t.alerts} selected={tab === t.key} onClick={() => { onTab(t.key); setOpenKey(null) }} />
        ))}
      </div>

      {/* The owner (03.11): a small banner so she knows to look in before she
          goes hunting — by supplier only, not tied to a particular order. */}
      {waitingCustomers > 0 && tab !== 'customerOrders' && (
        <button
          type="button"
          onClick={() => { onTab('customerOrders'); setOpenKey(null) }}
          className="w-full flex items-center gap-2 rounded-xl text-right font-bold"
          style={{
            minHeight: MIN, padding: '8px 14px', fontFamily: 'inherit', fontSize: '13.5px', cursor: 'pointer',
            background: STATUS.orange.bg, color: STATUS.orange.fg, border: '1px solid var(--ds-tint-wait-line)',
          }}
        >
          <Users className="w-4 h-4" style={{ flex: 'none' }} />
          <span style={{ flex: 1 }}>שימי לב: {waitingCustomers === 1 ? 'הזמנת לקוחה ממתינה' : `${waitingCustomers} הזמנות לקוחות ממתינות`}</span>
          <span style={{ fontWeight: 500 }}>לצפייה ←</span>
        </button>
      )}

      {action && <div className="flex justify-end">{action}</div>}
      {isRecordTab(tab) && p.children}

      {tab === 'invoices' && (
        <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: HAIR }}>
          <div style={{ padding: '10px 14px', borderBottom: `1px solid ${HAIR}` }}>
            <div className="flex items-center gap-2 rounded-xl border px-3" style={{ borderColor: HAIR, minHeight: MIN }}>
              <Search className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <input
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder="חיפוש לפי מספר חשבונית"
                style={{ border: 'none', outline: 'none', width: '100%', fontSize: '14px', background: 'transparent', direction: 'rtl', minHeight: 40 }}
              />
            </div>
          </div>
          {shownInvoices.length === 0 && <Empty loading={p.loading} text="אין חשבוניות עבור ספק זה" />}
          {shownInvoices.map(inv => {
            const k = `inv:${inv.id}`
            const notes = deliveriesFor(inv.id).map(id => noteById.get(id)).filter(Boolean) as DeliveryNote[]
            return (
              <Row
                key={k}
                open={openKey === k}
                onToggle={() => toggle(k)}
                title={`חשבונית ${inv.invoiceNumber || inv.id}`}
                sub={[inv.date, amt(show, inv.amount), notes.length > 0 && `תעודת משלוח ${notes.map(n => n.noteNumber || n.date).join(', ')}`].filter(Boolean).join(' · ')}
                badge={p.invoiceExtra?.(inv)}
              >
                <div className="flex gap-2 flex-wrap">
                  <ActionButton primary onClick={() => p.onOpenInvoice(inv)}><Eye className="w-4 h-4" />פתיחת החשבונית</ActionButton>
                  {notes.map(n => (
                    <ActionButton key={n.id} onClick={() => p.onOpenDelivery?.(n.id)}>תעודת משלוח {n.noteNumber || n.date} ←</ActionButton>
                  ))}
                </div>
                <Notes supplierId={supplier.id} recordType="invoice" recordId={inv.id} legacy={inv.notes} />
              </Row>
            )
          })}
        </div>
      )}

      {tab === 'deliveries' && (
        <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: HAIR }}>
          {deliveries.length === 0 && <Empty loading={p.loading} text="אין תעודות משלוח עבור ספק זה" />}
          {deliveries.map(n => {
            const k = `dn:${n.id}`
            const o = orderOfNote(n.id)
            const linked = invoicesFor(n.id).map(id => invById.get(id)).filter(Boolean) as Invoice[]
            const lines = (show ? (n.lineItems ?? '') : stripPrices(n.lineItems)).split('\n').map(l => l.trim()).filter(Boolean)
            const hasDoc = !!(n.driveFileLink || n.storageUrl)
            return (
              <Row
                key={k}
                open={openKey === k}
                onToggle={() => { toggle(k); seen.markSeen(n.id) }}
                title={<>{seen.isNew(n.id) && <NewDot />}{n.noteNumber ? `תעודה ${n.noteNumber}` : 'תעודה ללא מספר'}</>}
                sub={[
                  n.date, amt(show, n.amount), intakeShort(n.intakeSource),
                  o ? `הזמנה: ${o.description || o.date}` : 'בלי הזמנה',
                  linked.length > 0 ? `חשבונית ${linked.map(i => i.invoiceNumber || '—').join(', ')}` : null,
                  // Open or closed — a link is final (owner, 28.11).
                  linked.length > 0 || n.linkedInvoiceId ? 'סגורה' : 'פתוחה',
                ].filter(Boolean).join(' · ')}
              >
                <div className="rounded-xl p-3 text-sm" style={{ background: 'var(--ds-th-bg)', border: `1px solid ${HAIR}` }}>
                  {lines.length > 0
                    ? <ul className="list-disc pr-5 space-y-0.5" style={{ margin: 0 }}>{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
                    : <span className="text-gray-400">לא נרשמו פריטים</span>}
                </div>
                <div className="flex gap-2 flex-wrap">
                  <ActionButton primary onClick={() => p.onOpenDelivery?.(n.id)}>פתיחת תעודת המשלוח</ActionButton>
                  {hasDoc && <ActionButton onClick={() => p.onOpenDoc(n.driveFileLink, n.storageUrl)}><Eye className="w-4 h-4" />המסמך המקורי</ActionButton>}
                  {linked.map(i => (
                    <ActionButton key={i.id} onClick={() => p.onOpenInvoice(i)}>חשבונית {i.invoiceNumber || '—'} ←</ActionButton>
                  ))}
                </div>
                <Notes supplierId={supplier.id} recordType="delivery_note" recordId={n.id} legacy={n.notes} />
              </Row>
            )
          })}
        </div>
      )}

      {tab === 'supplierOrders' && (
        <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: HAIR }}>
          <Chips value={orderView} onChange={v => { setOrderView(v); setOpenKey(null) }}
            items={[['open', 'בדרך', openOrders.length], ['arrived', 'הזמנות שהגיעו', arrivedOrders.length]]} />
          {(orderView === 'open' ? openOrders : arrivedOrders).length === 0 && (
            <Empty loading={p.loading} text={orderView === 'open' ? 'אין הזמנות פתוחות לספק זה' : 'עוד לא הגיעו הזמנות'} />
          )}
          {(orderView === 'open' ? openOrders : arrivedOrders).map(o => {
            const k = `ord:${o.id}`
            const riders = [...(o.customerName ? [o] : []), ...live.filter(c => c.carriedBy === o.id)]
            const note = o.deliveryNoteId ? noteById.get(o.deliveryNoteId) : undefined
            const hasGoods = !!note && note.stage !== 'awaiting_goods'
            return (
              <Row
                key={k}
                open={openKey === k}
                onToggle={() => toggle(k)}
                title={o.description || 'הזמנה'}
                sub={[
                  `הוזמן ${o.date}`, !hasArrived(o) && o.expectedDate && `צפי ${o.expectedDate}`,
                  hasArrived(o) && o.arrivedAt && `תאריך הגעה ${dayIso(o.arrivedAt)}`,
                  riders.length > 0 && `עבור ${riders.map(c => c.customerName).join(', ')}`,
                  o.apiKeyName && `נוצרה ע״י ${o.apiKeyName}`,
                ].filter(Boolean).join(' · ')}
                badge={isOnTheWay(o) && p.onArriveOrder
                  ? <LikeButton busy={arriving === o.id} onClick={() => arrive(o.id)} />
                  : o.arrivedAt ? <span className="font-bold" style={{ fontSize: '13px', color: 'var(--ds-st-done)' }}>הגיעה {dayIso(o.arrivedAt)}</span> : undefined}
              >
                <SupplierOrderBody
                  order={o}
                  supplierId={supplier.id}
                  arrived={hasArrived(o)}
                  hasGoods={hasGoods}
                  riders={riders.length}
                  focus={p.initialOpenKey === k}
                  onOpenDelivery={note && p.onOpenDelivery ? () => p.onOpenDelivery!(note.id) : undefined}
                  onCustomers={() => onTab('customerOrders')}
                  onUnarrive={p.onUnarriveOrder ? async () => { await p.onUnarriveOrder!(o.id); setOrderView('open'); setOpenKey(k) } : undefined}
                  onCancel={() => p.onCancelOrder(o.id)}
                  onUpdate={body => p.onUpdateOrder(o.id, body)}
                />
              </Row>
            )
          })}
        </div>
      )}

      {tab === 'customerOrders' && (
        <CustomerOrdersBook
          orders={customerOrders}
          hideSupplier
          focusId={openKey?.startsWith('ord:') ? openKey.slice(4) : null}
          onOpen={p.onOpenDelivery}
          onSetStatus={p.onSetCustomerStatus}
          onCancel={p.onCancelOrder}
          onUncancel={p.onUncancelOrder}
          onUpdate={p.onUpdateOrder}
        />
      )}

      {tab === 'returns' && (
        <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: HAIR }}>
          {returnsAndCredits.length === 0 && <Empty loading={p.loading} text="אין זיכויים או חזרות עבור ספק זה" />}
          {returnsAndCredits.map(item => {
            if (item.kind === 'credit') {
              const inv = item.inv
              const k = `cr:${inv.id}`
              return (
                <Row
                  key={k}
                  open={openKey === k}
                  onToggle={() => toggle(k)}
                  title={`זיכוי ${inv.invoiceNumber || inv.id}`}
                  sub={[inv.date, amt(show, inv.amount)].filter(Boolean).join(' · ')}
                >
                  <div className="flex gap-2 flex-wrap">
                    <ActionButton primary onClick={() => p.onOpenInvoice(inv)}><Eye className="w-4 h-4" />פתיחת הזיכוי</ActionButton>
                  </div>
                  <Notes supplierId={supplier.id} recordType="invoice" recordId={inv.id} legacy={inv.notes} />
                </Row>
              )
            }
            const r = item.r
            const k = `ret:${r.id}`
            return (
              <Row
                key={k}
                open={openKey === k}
                onToggle={() => toggle(k)}
                title={r.reason || 'החזרה'}
                sub={[`חזרה · ${r.date}`, amt(show, r.amount), r.creditInvoiceId && invById.get(r.creditInvoiceId) && `זיכוי ${invById.get(r.creditInvoiceId)!.invoiceNumber || ''}`].filter(Boolean).join(' · ')}
                // The return's state, in the words every screen uses (returnState).
                badge={<span className="rounded-lg font-bold" style={{ ...RETURN_STATE_TONE[r.state], fontSize: '13px', padding: '4px 8px' }}>{RETURN_STATE_LABEL[r.state]}</span>}
              >
                {r.detail?.trim() && (
                  <div className="rounded-xl p-3 text-sm whitespace-pre-wrap" style={{ background: 'var(--ds-th-bg)', border: `1px solid ${HAIR}` }}>{r.detail}</div>
                )}
                {(r.driveFileLink || (r.creditInvoiceId && invById.get(r.creditInvoiceId))) && (
                  <div className="flex gap-2 flex-wrap">
                    {r.driveFileLink && <ActionButton onClick={() => p.onOpenDoc(r.driveFileLink)}><Eye className="w-4 h-4" />מסמך הזיכוי</ActionButton>}
                    {r.creditInvoiceId && invById.get(r.creditInvoiceId) && (
                      <ActionButton onClick={() => p.onOpenInvoice(invById.get(r.creditInvoiceId!)!)}>זיכוי {invById.get(r.creditInvoiceId)!.invoiceNumber || ''} ←</ActionButton>
                    )}
                  </div>
                )}
                <Notes supplierId={supplier.id} recordType="return" recordId={r.id} />
              </Row>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ── A supplier order, opened in place: edit · cancel · "ביטול הגעה" · notes ──
//
// The owner (28.11): an order can be edited (what was ordered, expected date)
// and cancelled — cancel is a plain "בטוח?" popup, no reason. After 👍 the row
// offers "ביטול הגעה" to everyone, with no question, and it can be marked
// arrived again. On an arrived order the note box comes FIRST and says what it
// is for ("מה חסר / הערה"): she could not find where to write what was missing
// (IN-02).
function SupplierOrderBody({ order: o, supplierId, arrived, hasGoods, riders, focus, onOpenDelivery, onCustomers, onUnarrive, onCancel, onUpdate }: {
  order: Order
  supplierId: string
  arrived: boolean
  hasGoods: boolean
  riders: number
  /** Opened by a 👍 just now — bring the note box into view. */
  focus: boolean
  onOpenDelivery?: () => void
  onCustomers: () => void
  onUnarrive?: () => Promise<void>
  onCancel: () => Promise<void>
  onUpdate: (body: { description: string; customerName: string; customerPhone: string; expectedDate: string }) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [desc, setDesc] = useState(o.description)
  const [expected, setExpected] = useState(displayToIso(o.expectedDate))
  const noteRef = useRef<HTMLDivElement | null>(null)
  const formRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (focus && arrived) noteRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focus, arrived])
  useEffect(() => {
    if (editing) formRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [editing])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null)
    try { await fn() } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const input: React.CSSProperties = {
    width: '100%', minHeight: MIN, border: '1px solid var(--ds-border)', borderRadius: '10px',
    padding: '8px 12px', fontSize: '14px', fontFamily: 'inherit', background: 'white', marginTop: 4,
  }

  const note = (
    <div ref={noteRef} className="rounded-xl" style={arrived
      ? { border: '2px solid var(--brand-primary)', background: 'var(--brand-active-bg)', padding: '10px 12px' }
      : undefined}>
      <div className="font-bold" style={{ color: arrived ? 'var(--brand-primary)' : 'var(--ds-text-2)', marginBottom: 6, fontSize: arrived ? '14px' : '12px' }}>
        {arrived ? 'מה חסר / הערה' : 'הערות'}
      </div>
      <RecordNotesThread supplierId={supplierId} recordType="order" recordId={o.id}
        addLabel={arrived ? 'מה חסר, מה הגיע פגום, כל הערה על ההזמנה' : undefined} />
    </div>
  )

  return (
    <>
      {arrived && note}
      <div className="flex gap-2 flex-wrap">
        {hasGoods && onOpenDelivery && <ActionButton onClick={onOpenDelivery}>תעודת משלוח ←</ActionButton>}
        {riders > 0 && <ActionButton onClick={onCustomers}>להזמנות הלקוחות ←</ActionButton>}
        {arrived && onUnarrive && (
          <ActionButton disabled={busy} onClick={() => { if (!busy) void run(onUnarrive) }}><Undo2 className="w-4 h-4" />{busy ? 'מבטלת…' : 'ביטול הגעה'}</ActionButton>
        )}
        {!editing && (
          <ActionButton onClick={() => { setDesc(o.description); setExpected(displayToIso(o.expectedDate)); setEditing(true) }}>
            <Pencil className="w-4 h-4" />עריכה
          </ActionButton>
        )}
        {!arrived && (
          <ActionButton onClick={() => setConfirmCancel(true)}><Ban className="w-4 h-4" />ביטול הזמנה</ActionButton>
        )}
      </div>
      {editing && (
        <div ref={formRef} className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <label className="text-[13px] font-bold" style={{ color: 'var(--ds-text-2)', gridColumn: '1 / -1' }}>מה הוזמן
            <textarea rows={2} value={desc} onChange={e => setDesc(e.target.value)} style={{ ...input, resize: 'vertical' }} />
          </label>
          <label className="text-[13px] font-bold" style={{ color: 'var(--ds-text-2)' }}>צפי הגעה
            <input type="date" value={expected} onChange={e => setExpected(e.target.value)} style={input} />
          </label>
          <div className="flex items-end gap-2">
            <ActionButton primary disabled={busy} onClick={() => { if (!busy) void run(async () => {
              await onUpdate({ description: desc.trim(), customerName: o.customerName ?? '', customerPhone: o.customerPhone ?? '', expectedDate: expected })
              setEditing(false)
            }) }}>{busy ? 'שומרת…' : 'שמירה'}</ActionButton>
            <ActionButton onClick={() => setEditing(false)}>ביטול</ActionButton>
          </div>
        </div>
      )}
      {err && <p style={{ margin: 0, fontSize: '13px', color: 'var(--ds-st-error)' }}>{err}</p>}
      {!arrived && note}
      {confirmCancel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.45)' }}
          onClick={e => { if (e.target === e.currentTarget) setConfirmCancel(false) }}>
          <div role="dialog" aria-modal="true" className="bg-white rounded-2xl shadow-2xl w-full text-right p-5 grid gap-4" style={{ maxWidth: 380 }} dir="rtl">
            <p className="font-bold text-gray-800" style={{ fontSize: '16px', margin: 0 }}>בטוח לבטל את ההזמנה?</p>
            <p style={{ fontSize: '13.5px', color: 'var(--ds-text-2)', margin: 0 }}>{o.description || 'הזמנה'} · הוזמן {o.date}</p>
            <div className="flex gap-2">
              <ActionButton primary disabled={busy} onClick={() => { if (!busy) void run(async () => { await onCancel(); setConfirmCancel(false) }) }}>{busy ? 'מבטלת…' : 'כן, לבטל'}</ActionButton>
              <ActionButton onClick={() => setConfirmCancel(false)}>לא</ActionButton>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
