import { useState } from 'react'
import { ChevronDown, Eye, Plus, Search, Users } from 'lucide-react'
import CustomerOrdersBook from '../pipeline/CustomerOrdersBook'
import { RecordNotesThread } from './RecordNotesThread'
import { useDeliveryLinks } from '../../hooks/useDeliveryLinks'
import { useDnSettings } from '../../hooks/useDnSettings'
import { dnHidden, DN_APPROVAL_LABEL } from '../../lib/matching'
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
const HAIR = '#EEEEF2'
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

/** "2026-06-14…" → "14/06". */
function shortIso(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[3]}/${m[2]}` : iso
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
  onArriveOrder?: (orderId: string) => void
  onOpenDoc: (driveLink?: string, storagePath?: string) => void
  onIntake: () => void
  onNewCustomerOrder: () => void
  onAddReturn: () => void
  onSetCustomerStatus: (orderId: string, next: CustomerStatus) => Promise<void>
  onCancelOrder: (orderId: string, reason: string) => Promise<void>
  onUncancelOrder: (orderId: string) => Promise<void>
  onUpdateOrder: (orderId: string, body: { description: string; customerName: string; customerPhone: string; expectedDate: string }) => Promise<void>
  /** Inline forms (intake / customer order) rendered above the tab's list. */
  children?: React.ReactNode
  tab: RecordTab | string
  onTab: (t: RecordTab | string) => void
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
        padding: '11px 14px', minHeight: MIN, marginBottom: '-2px',
        fontSize: '14.5px', fontWeight: selected ? 800 : 600,
        color: selected ? 'var(--brand-primary)' : '#4B5563',
        borderBottom: `3px solid ${selected ? 'var(--brand-primary)' : 'transparent'}`,
      }}
    >
      {label}
      {count != null && <span style={{ fontSize: '12px', color: '#9CA3AF', fontWeight: 600 }}>{count}</span>}
      {!!alerts && (
        <span className="rounded-full" style={{ background: STATUS.red.bg, color: STATUS.red.fg, fontSize: '11px', fontWeight: 800, padding: '1px 7px' }}>{alerts}</span>
      )}
    </button>
  )
}

function ActionButton({ onClick, children, primary = false }: { onClick: () => void; children: React.ReactNode; primary?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 font-bold"
      style={{
        minHeight: MIN, padding: '0 16px', fontSize: '14px', fontFamily: 'inherit', cursor: 'pointer', borderRadius: '10px',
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
    <div style={{ borderBottom: `1px solid ${HAIR}`, background: open ? '#FCFCFD' : 'white' }}>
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
          {sub && <div style={{ fontSize: '12.5px', color: '#6B7280', marginTop: 2 }}>{sub}</div>}
        </div>
        <div className="flex items-center gap-2" style={{ flex: 'none' }}>
          {badge}
          <ChevronDown className="w-4 h-4" style={{ color: '#9CA3AF', transform: open ? 'rotate(180deg)' : undefined }} />
        </div>
      </div>
      {open && <div style={{ padding: '4px 16px 16px', display: 'grid', gap: '12px' }}>{children}</div>}
    </div>
  )
}

function Notes(props: React.ComponentProps<typeof RecordNotesThread>) {
  return (
    <div>
      <div className="text-xs font-bold" style={{ color: '#6B6E73', marginBottom: 6 }}>הערות</div>
      <RecordNotesThread {...props} />
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="text-center text-gray-400" style={{ fontSize: '15px', padding: '36px 12px', margin: 0 }}>{text}</p>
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
              border: `1px solid ${on ? 'var(--brand-primary)' : '#E2E4E9'}`,
              background: on ? 'var(--brand-primary)' : 'white',
              color: on ? 'white' : '#4B5563',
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
  const { invoicesFor, deliveriesFor, approvalOf } = useDeliveryLinks()
  const { hidePending } = useDnSettings()
  // "ארכיון" (owner, 05.11 §38): off by default; on, it shows what the lists
  // hide — delivery notes closed and approved (and the pending ones, when the
  // setting hides those too). Nothing is deleted; it is only out of the way.
  const [archive, setArchive] = useState(false)
  const [openKey, setOpenKey] = useState<string | null>(p.initialOpenKey ?? null)
  const [q, setQ] = useState('')
  const [orderView, setOrderView] = useState<'open' | 'arrived'>(p.initialOrderView ?? 'open')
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
  const allDeliveries = p.deliveries
    .filter(n => n.stage !== 'awaiting_goods' && !n.isDuplicate)
    .sort(newestFirst)
  const approvalOfNote = (n: DeliveryNote) => approvalOf(n.id, n.linkedInvoiceId)
  const archived = allDeliveries.filter(n => dnHidden(approvalOfNote(n), hidePending))
  const listed = allDeliveries.filter(n => !dnHidden(approvalOfNote(n), hidePending))
  const deliveries = archive ? archived : listed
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
    ['deliveries', 'תעודות משלוח', listed.length],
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
      <div role="tablist" aria-label="אזורי הספק" className="flex flex-wrap" style={{ borderBottom: '2px solid #E2E4E9', gap: '2px' }}>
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
            background: STATUS.orange.bg, color: STATUS.orange.fg, border: `1px solid ${STATUS.orange.fg}33`,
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
          {shownInvoices.length === 0 && <Empty text="אין חשבוניות עבור ספק זה" />}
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
          <div className="flex gap-2 flex-wrap items-center" style={{ padding: '10px 14px', borderBottom: `1px solid ${HAIR}` }}>
            <button
              type="button"
              aria-pressed={archive}
              onClick={() => { setArchive(!archive); setOpenKey(null) }}
              className="rounded-full font-bold"
              style={{
                minHeight: MIN, padding: '0 16px', fontSize: '13.5px', cursor: 'pointer', fontFamily: 'inherit',
                border: `1px solid ${archive ? 'var(--brand-primary)' : '#E2E4E9'}`,
                background: archive ? 'var(--brand-primary)' : 'white',
                color: archive ? 'white' : '#4B5563',
              }}
            >ארכיון · {archived.length}</button>
            <span style={{ fontSize: '12.5px', color: '#6B7280' }}>
              {archive ? 'תעודות שנסגרו ואושרו — מוסתרות מהרשימה, לא נמחקו' : 'תעודות שנסגרו ואושרו מוסתרות'}
            </span>
          </div>
          {deliveries.length === 0 && <Empty text={archive ? 'אין תעודות בארכיון' : 'אין תעודות משלוח פתוחות עבור ספק זה'} />}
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
                onToggle={() => toggle(k)}
                title={n.noteNumber ? `תעודה ${n.noteNumber}` : 'תעודה ללא מספר'}
                sub={[
                  n.date, amt(show, n.amount), intakeShort(n.intakeSource),
                  o ? `הזמנה: ${o.description || o.date}` : 'בלי הזמנה',
                  linked.length > 0 ? `חשבונית ${linked.map(i => i.invoiceNumber || '—').join(', ')}` : null,
                  // The matching state the owner asked for (05.11 §35) — not a
                  // status label: it says whether the pair is still hers to approve.
                  DN_APPROVAL_LABEL[approvalOfNote(n)],
                ].filter(Boolean).join(' · ')}
              >
                <div className="rounded-xl p-3 text-sm" style={{ background: '#F9FAFB', border: `1px solid ${HAIR}` }}>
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
            <Empty text={orderView === 'open' ? 'אין הזמנות פתוחות לספק זה' : 'עוד לא הגיעו הזמנות'} />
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
                  `הוזמן ${o.date}`, o.expectedDate && `צפי ${o.expectedDate}`,
                  riders.length > 0 && `עבור ${riders.map(c => c.customerName).join(', ')}`,
                ].filter(Boolean).join(' · ')}
                badge={isOnTheWay(o) && p.onArriveOrder
                  ? <LikeButton onClick={() => p.onArriveOrder!(o.id)} />
                  : o.arrivedAt ? <span style={{ fontSize: '12px', color: '#6B7280' }}>הגיעה {shortIso(o.arrivedAt)}</span> : undefined}
              >
                <div className="flex gap-2 flex-wrap">
                  {hasGoods && <ActionButton onClick={() => p.onOpenDelivery?.(note!.id)}>תעודת משלוח ←</ActionButton>}
                  {riders.length > 0 && <ActionButton onClick={() => onTab('customerOrders')}>להזמנות הלקוחות ←</ActionButton>}
                </div>
                <Notes supplierId={supplier.id} recordType="order" recordId={o.id} />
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
          {returnsAndCredits.length === 0 && <Empty text="אין זיכויים או חזרות עבור ספק זה" />}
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
                badge={<span className="rounded-lg font-bold" style={{ ...RETURN_STATE_TONE[r.state], fontSize: '12px', padding: '4px 8px' }}>{RETURN_STATE_LABEL[r.state]}</span>}
              >
                {r.detail?.trim() && (
                  <div className="rounded-xl p-3 text-sm whitespace-pre-wrap" style={{ background: '#F9FAFB', border: `1px solid ${HAIR}` }}>{r.detail}</div>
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
