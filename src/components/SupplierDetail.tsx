import { useState, useEffect, useMemo } from 'react'
import { ledgerRowProps, type OpenLedgerRow } from '../lib/ledgerOpen'
import { SupplierInfoStrip } from './shared/SupplierInfoStrip'
import { FileText, CreditCard, Pencil, BookOpen, Trash2, AlertCircle, AlertTriangle, Power, GitMerge, Truck, RotateCcw, Plus, PackageCheck } from 'lucide-react'
import { useInvoices } from '../hooks/useInvoices'
import { computedAmountNotes } from '../lib/computedAmount'
import { useDeliveryLinks } from '../hooks/useDeliveryLinks'
import { useOrders } from '../hooks/useOrders'
import OrderForm from './pipeline/OrderForm'
import GoodsIntake from './pipeline/GoodsIntake'
import { PipelineStrip } from './pipeline/PipelineStrip'
import type { PipelineStage } from '../data/mockData'
import { usePayments } from '../hooks/usePayments'
import { useDeliveryNotes } from '../hooks/useDeliveryNotes'
import { useReturns } from '../hooks/useReturns'
import { useStatements } from '../hooks/useStatements'
import { sumNonCancelledPayments } from '../lib/supplierBalance'
import { buildLedger, isExcludedFromBalance } from '../lib/supplierLedger'
import { useLedgerResets } from '../hooks/useLedgerResets'
import { LedgerResetControl } from './LedgerResetControl'
import { ActionsMenu } from './ui/ActionsMenu'
import { newestFirst } from '../lib/recency'
import { useNotesTarget } from '../lib/notesTargetContext'
import { useAlerts } from '../hooks/useAlerts'
import { invoiceStatusKey } from '../lib/invoiceStatus'
import { StatusBadge } from './StatusBadge'
import SectionHeader from './SectionHeader'
import { Button } from './ui/Button'
import { useAppLogo } from '../hooks/useAppLogo'
import type { NoteOpenIntent } from '../lib/noteSources'
import EnrichedLedger from './ledger/EnrichedLedger'
import { StatementStatusChip, StatementCheckPanel } from './ledger/StatementCheck'

function useIsTablet() {
  const [v, setV] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 768 && window.innerWidth <= 1024
  )
  useEffect(() => {
    const h = () => setV(window.innerWidth >= 768 && window.innerWidth <= 1024)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  return v
}

function useIsMobile() {
  const [v, setV] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640)
  useEffect(() => {
    const h = () => setV(window.innerWidth < 640)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  return v
}

export interface Supplier {
  id: string
  name: string
  category: string
  contact: string
  phone: string
  status: string
  paymentTerms: string
  lastOrderDate: string
  balance: number
  hp?: string
  email?: string
  openingBalance?: number
  openingBalanceDate?: string
  notes?: string
  // "בהסדר תשלום": display-only — balance shows 0 and invoices get an informational
  // "בהסדר" tag. Accounting status is unchanged; never mutates rows; reversible.
  paymentArrangement?: boolean
  /** "החזר חלקי" — new invoices are filed under the month's החזר חלקי folder. */
  partialReturn?: boolean
}

interface Props {
  supplier: Supplier
  onBack: () => void
  onEdit: () => void
  onDelete: () => void
  onMerge?: () => void
  onViewPayments?: () => void
  onOpenInvoice?: (invoiceId: string) => void
  onToggleActive?: (nextActive: boolean) => void
  /**
   * Open one delivery's goods page.
   *
   * The strip was drawn here and led nowhere, which is worse than not drawing it:
   * a picture of a chain you cannot follow tells you there IS somewhere to go and
   * then refuses. Absent = the rows stay inert rather than pretending.
   */
  onOpenDelivery?: (deliveryNoteId: string) => void
  /** A ledger or payment row opens the invoice / payment it came from. */
  onOpenRow?: OpenLedgerRow
  /** A statement row opens that statement on the reconciliation screen. */
  onOpenStatement?: (statementId: string) => void
  /**
   * Any other record — a return, an order — by its navigation intent. Used by
   * the demo's enriched ledger; absent = those rows show no link.
   */
  onNavigate?: (intent: NoteOpenIntent) => void
}

// invoiceStatusStyle removed: it keyed on the STORED vocabulary (ממתין/שולם/בטיפול),
// which the derived status never produces. Rendering now goes through StatusBadge.

// Returns carry a MIXED vocabulary — the UI writes אושר/בטיפול/נדחה while ingest
// closes a matched return with הסתיים (see docs/07-OPEN-ISSUES). Both are live,
// so every value is listed and anything unknown falls through to gray.
const returnStatusStyle: Record<string, { background: string; color: string }> = {
  'אושר':   { background: '#DCFCE7', color: '#166534' },
  'הסתיים': { background: '#DCFCE7', color: '#166534' },
  'נסגר':   { background: '#DCFCE7', color: '#166534' },
  'בטיפול': { background: '#FEF9C3', color: '#A16207' },
  'נדחה':   { background: '#FEE2E2', color: '#DC2626' },
}

const statementStatusStyle: Record<string, { background: string; color: string }> = {
  matched:       { background: '#DCFCE7', color: '#166534' },
  mismatch:      { background: '#FEE2E2', color: '#DC2626' },
  pending:       { background: '#DBEAFE', color: '#1E40AF' },
  investigating: { background: '#FEF9C3', color: '#A16207' },
  needs_review:  { background: '#FEF9C3', color: '#A16207' },
}

const STATEMENT_STATUS_HE: Record<string, string> = {
  matched: 'תואם', mismatch: 'אי-התאמה', pending: 'חדש',
  investigating: 'בבדיקה', needs_review: 'בבדיקה',
}

function formatILS(n: number | null | undefined) {
  return '₪' + (n ?? 0).toLocaleString('he-IL')
}

// ── Section cards ───────────────────────────────────────────────────────────

type TabKey = 'ledger' | 'invoices' | 'notes' | 'returns' | 'payments' | 'statements'

// One tab in the section bar. These used to be six summary CARDS ("קוביות") in
// a grid above the panel; the owner asked for the orders screen's shape instead
// (21.10): one row of tabs, the open section's table under it. The figure rides
// along as a small count — the headline money already sits in the strip above.
function TabCard({
  label, value, selected, onClick, alerts = 0,
}: {
  label: string
  /** A count, shown small beside the label. */
  value: string
  selected: boolean
  onClick: () => void
  /** Rows needing attention; surfaced as a red badge on the tab. */
  alerts?: number
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 whitespace-nowrap"
      style={{
        background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
        padding: '11px 14px', minHeight: '44px', marginBottom: '-2px',
        fontSize: '14.5px', fontWeight: selected ? 800 : 600,
        color: selected ? 'var(--brand-primary)' : '#4B5563',
        borderBottom: `3px solid ${selected ? 'var(--brand-primary)' : 'transparent'}`,
      }}
    >
      {label}
      {value !== '' && <span style={{ fontSize: '12px', color: '#9CA3AF', fontWeight: 600 }}>{value}</span>}
      {alerts > 0 && (
        <span
          className="rounded-full font-bold inline-flex items-center justify-center"
          title={`${alerts} דורשות טיפול`}
          style={{ minWidth: '20px', height: '20px', padding: '0 6px', background: '#FEE2E2', color: '#DC2626', fontSize: '11px' }}
        >
          {alerts}
        </span>
      )}
    </button>
  )
}

// The white shell every section panel sits in — matches the employee view.
function Panel({ title, Icon, action, children }: {
  title: string
  Icon: typeof FileText
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: '#E2E4E9' }}>
      <SectionHeader
        className="px-5 py-4 border-b"
        style={{ borderColor: '#E2E4E9' }}
        title={<><h2 className="font-bold text-gray-800">{title}</h2><Icon className="w-4 h-4 text-gray-400" /></>}
        action={action}
      />
      {children}
    </div>
  )
}

function EmptyPanel({ text }: { text: string }) {
  return <p className="text-center text-gray-400 py-10" style={{ fontSize: '15px' }}>{text}</p>
}

// parseDate removed — ordering now happens in lib/supplierLedger, on the ISO date
// rather than on the day-first display string this used to re-parse.

function fmtDate(d: string): string {
  if (!d) return ''
  if (d.includes('/')) return d
  const [y, m, day] = d.split('-')
  return `${day}/${m}/${y}`
}

export default function SupplierDetail({ supplier, onBack, onEdit, onDelete, onMerge, onViewPayments, onOpenInvoice, onToggleActive, onOpenDelivery, onOpenRow, onOpenStatement, onNavigate }: Props) {
  const isTablet = useIsTablet()
  const isMobile = useIsMobile()
  const [modal, setModal] = useState<null | 'blocked' | 'confirm'>(null)
  // Which section is open. The manager sees the same card-per-section layout the
  // employees already get, plus כרטסת and התאמת כרטסת. Cards sit on top and the
  // chosen section renders full width beneath them — these tables are wide
  // (תאריך·סוג·אסמכתא·חובה·זכות·יתרה) and a half-screen pane would force
  // horizontal scrolling, especially on tablet.
  const { data: allOrders, openForSupplier, create: createOrder } = useOrders()
  const [newOrder, setNewOrder] = useState(false)
  const [intake, setIntake] = useState(false)
  const [tab, setTab] = useState<TabKey>('ledger')
  const { logoUrl } = useAppLogo()
  const [resetOpen, setResetOpen] = useState(false)
  const { data: allInvoices } = useInvoices()
  const { data: allPayments } = usePayments()
  const { data: allNotes, create: createDeliveryNote } = useDeliveryNotes()
  const { data: deliveryLinks } = useDeliveryLinks()
  // Computed once per card, from the rows already in hand.
  const computedRows = computedAmountNotes(
    allNotes.filter(n => n.supplierId === supplier.id),
  )
  const { data: allReturns } = useReturns()
  const { data: allStatements } = useStatements()
  // Invoice status is DERIVED, never read from the stored column (CLAUDE.md:
  // "the stored status column is considered unreliable and ignored for display").
  // This screen used to print inv.status raw, which is why a status changed on the
  // invoices screen still showed the OLD value here.
  const { data: alerts } = useAlerts()

  // Everything links to this supplier by SUPPLIER_ID, not by name
  // (spec/06-RULES.md §2b). Cancelled payments are excluded from the balance.
  // ⚠️ These four lists were not sorted AT ALL — they showed whatever order the
  // database returned, which for deliveries is physical row order and for
  // payments was oldest-first (the hook orders by value_date ascending for the
  // future-payments view). The owner asked whether the supplier card had been
  // checked too; it had not, and it was the worse of the two cases.
  const invoices = allInvoices.filter((inv) => inv.supplierId === supplier.id).sort(newestFirst)
  const payments = allPayments.filter((pay) => pay.supplier_id === supplier.id && pay.status !== 'cancelled').sort(newestFirst)
  const notes      = allNotes.filter((n) => n.supplierId === supplier.id).sort(newestFirst)
  // Matched by id only — every order is created through the picker, so it always
  // carries one, and matching on name too would attach a namesake's order here.
  const orders     = openForSupplier(supplier.id)
  // What each delivery row's order says, and who is waiting for it. Both were
  // only in the separate panel that is now gone.
  const orderMeta = new Map(orders.filter(o => o.deliveryNoteId)
    .map(o => [o.deliveryNoteId as string, { description: o.description }]))
  const customersByNote = new Map<string, string[]>()
  for (const o of orders) {
    if (!o.deliveryNoteId || !o.customerName) continue
    customersByNote.set(o.deliveryNoteId, [...(customersByNote.get(o.deliveryNoteId) ?? []), o.customerName])
  }
  const returns    = allReturns.filter((r) => r.supplierId === supplier.id).sort(newestFirst)
  const statements = allStatements.filter((s) => s.supplier_id === supplier.id).sort(newestFirst)
  // Statements needing attention drive the warning badge on the card.
  const statementAlerts = statements.filter((s) => s.status === 'mismatch' || s.status === 'needs_review').length

  // Tell the notes panel who this screen is about.
  useNotesTarget(supplier.id, supplier.name)

  const openingBalance = Number(supplier.openingBalance ?? 0)
  // "בהסדר תשלום": display-only — this supplier is excluded from balance tracking.
  // Balance/pending read 0; invoices keep their status and get a "בהסדר" tag. No data touched.
  const paymentArrangement = supplier.paymentArrangement ?? false

  // ONE balance for this screen, from the ledger engine — headline, ledger card
  // and statement panel all read it. Computing the headline separately is exactly
  // how the list card and this page drifted apart: the helper counts EVERY invoice,
  // while the list (and now the ledger) leave flagged duplicate/errored rows out.
  // Declared zero points. Passed into the engine rather than applied here: the
  // ledger screen and the suppliers list read the same hook and the same engine,
  // which is the only reason all three can agree about a reset supplier.
  const { asEngineInput: resets, create: createReset, remove: removeReset } = useLedgerResets()
  // Which invoices are actually in a goods chain. The "טרם אושרה לכרטסת" mark is
  // about a PAIR waiting for a person, so an invoice with no delivery attached
  // must not carry it — otherwise every invoice ingested since the pipeline
  // shipped raises a banner nobody can act on.
  const pipelineInvoiceIds = useMemo(
    () => new Set(deliveryLinks.map(l => l.invoiceId)),
    [deliveryLinks],
  )
  const ledgerResult = buildLedger(supplier.id, invoices, payments, openingBalance,
    { paymentArrangement, resets, pipelineInvoiceIds })
  const currentBalance = ledgerResult.closingBalance

  // Σ invoices for the KPI card excludes flagged rows for the same reason — a
  // suspected duplicate should not inflate the headline total either.
  const totalInvoiced = invoices.reduce((s, i) => s + (isExcludedFromBalance(i) ? 0 : i.amount), 0)
  // "שולם" = money actually paid out = Σ non-cancelled payments (NOT an invoice flag,
  // which never carries 'שולם'). "ממתין לתשלום" = outstanding still owed = the balance.
  const paidAmount    = sumNonCancelledPayments(payments)
  const pendingAmount = paymentArrangement ? 0 : Math.max(0, currentBalance)


  const todayStr = new Date().toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' })

  // The ledger's banners — shared by the classic table and the demo's enriched
  // one, so the two can never disagree about what is still undecided.
  const ledgerBanners = (
    <>
      {paymentArrangement && (
        <div className="text-right" style={{ padding: '10px 20px', background: '#DBEAFE', color: '#1E40AF', fontSize: '13px', fontWeight: 600 }}>
          ספק בהסדר תשלום — היתרה מסולקת (0) ומוחרגת ממעקב. התנועות מוצגות למידע בלבד; לא בוצע שינוי בנתונים.
        </div>
      )}
      {/* Invoices over the approval threshold. They ARE in the balance above —
          the owner chose counting-and-marking over a second "approved only"
          figure. This line is the marking half: it says how much of the
          balance is still undecided, so the number is never read as settled. */}
      {ledgerResult.pendingApprovalCount > 0 && (
        <div className="text-right" style={{ padding: '10px 20px', background: '#FFEDD5', color: '#9A3412', fontSize: '13px', fontWeight: 600 }}>
          קיימות תנועות שממתינות לאישור — {ledgerResult.pendingApprovalCount} חשבוניות בסך {formatILS(ledgerResult.pendingApprovalTotal)}.
          הן נספרות ביתרה למעלה. ההכרעה נמצאת במסך ההתראות.
        </div>
      )}
      {/* The goods pipeline's own gate (§6.e) — a DIFFERENT question from the
          threshold line above, resolved on a different screen, so it gets its own
          line and its own words rather than a second "ממתינה לאישור" the reader
          would have to disambiguate. Same counting rule: the movements are in the
          balance and this is the mark, never a second figure. */}
      {ledgerResult.awaitingLedgerCount > 0 && (
        <div className="text-right" style={{ padding: '10px 20px', background: '#EDE9FE', color: '#5B21B6', fontSize: '13px', fontWeight: 600 }}>
          קיימות תנועות שטרם אושרו לכרטסת — {ledgerResult.awaitingLedgerCount} חשבוניות בסך {formatILS(ledgerResult.awaitingLedgerTotal)}.
          הן נספרות ביתרה למעלה. האישור נעשה במסך מעקב הזמנות וסחורה.
        </div>
      )}
    </>
  )

  const fs = (big: string, small: string) => (isTablet ? big : small)

  const handleDeleteClick = () => {
    setModal(invoices.length > 0 ? 'blocked' : 'confirm')
  }

  const handleConfirmDelete = () => {
    onDelete()
  }

  return (
    <div className="space-y-5">

      {/* ── Header ── */}
      <div className={isMobile ? 'flex flex-col gap-3' : 'flex items-center justify-between gap-4'}>
        {/* RIGHT (first in RTL): action buttons */}
        <div className={isMobile ? 'flex items-center gap-2 overflow-x-auto pb-1' : 'flex items-center gap-2 flex-shrink-0'}>
          {/* ── עריכה · ⋮ · חזרה ───────────────────────────────────────────
              Seven controls in three places became one menu and one button. Two
              of the old header buttons are simply GONE rather than moved:

              · "כרטסת ספק" — the owner's own observation, and she is right: the
                ledger is the first panel this screen opens on, with its own
                "פתח כרטסת ←". A button at the top was a third route to a place
                already on screen.
              · the active/inactive switch — its STATE is the pill beside the
                name, two centimetres away. Only the act of switching moved into
                the menu; showing the state twice was the redundancy, not the
                switch. */}
          <Button variant="primary" onClick={onEdit}>
            <Pencil className="w-4 h-4" />
            עריכה
          </Button>
          <ActionsMenu
            items={[
              {
                key: 'reset', label: 'איפוס כרטסת', Icon: RotateCcw,
                onSelect: () => setResetOpen(true),
              },
              ...(onMerge ? [{
                key: 'merge', label: 'מזג עם ספק אחר', Icon: GitMerge,
                onSelect: onMerge,
              }] : []),
              ...(onToggleActive ? [{
                key: 'active',
                label: supplier.status === 'פעיל' ? 'השבת ספק' : 'הפעל ספק מחדש',
                Icon: Power,
                onSelect: () => onToggleActive(supplier.status !== 'פעיל'),
              }] : []),
              {
                key: 'delete', label: 'מחק ספק', Icon: Trash2,
                danger: true, onSelect: handleDeleteClick,
              },
            ]}
          />
          <button
            onClick={onBack}
            className="rounded-xl font-semibold transition-all"
            style={{ minHeight: '44px', padding: '0 18px', background: '#F3F4F6', color: '#6B7280', fontSize: fs('16px', '14px') }}
            onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = '#E5E7EB')}
            onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = '#F3F4F6')}
          >
            חזרה לרשימה
          </button>
        </div>

        {/* LEFT (last in RTL): name + status. Demo: wraps, since the statement
            chip made the row too wide for a portrait tablet. */}
        <div className="flex items-center gap-3 min-w-0 flex-wrap">
          <span
            className="rounded-lg font-bold flex-shrink-0"
            style={{
              fontSize: '13px', padding: '5px 12px',
              background: supplier.status === 'פעיל' ? '#DCFCE7' : '#F3F4F6',
              color:      supplier.status === 'פעיל' ? '#16A34A' : '#6B7280',
            }}
          >
            {supplier.status}
          </span>
          {paymentArrangement && (
            <span
              className="rounded-lg font-bold flex-shrink-0"
              style={{ fontSize: '13px', padding: '5px 12px', background: '#DBEAFE', color: '#1E40AF' }}
              title="ספק בהסדר תשלום — מוחרג ממעקב יתרה, חשבוניות מוצגות כמשולמות"
            >
              בהסדר תשלום
            </span>
          )}
          {supplier.partialReturn && (
            <span
              className="rounded-lg font-bold flex-shrink-0"
              style={{ fontSize: '13px', padding: '5px 12px', background: '#FBF3F5', color: 'var(--brand-primary)' }}
              title="החזר חלקי — חשבוניות חדשות מתויקות בתיקיית החזר חלקי של החודש"
            >
              החזר חלקי
            </span>
          )}
          {/* ── לפני שמעבירים תשלום ────────────────────────────────────────
              A flag, not a figure: this supplier has deliveries whose total the
              SYSTEM produced — a grid typed at the counter, or a note that
              arrived with priced lines and no total of its own. The owner asked
              for it because the one thing such a number never says out loud is
              whether it is before VAT or after, and that question has to be
              settled before money moves, not after. */}
          {/* Demo: her manual statement check, one tap from the statements tab. */}
          <StatementStatusChip
            supplierId={supplier.id}
            invoices={invoices}
            payments={payments}
            onClick={() => setTab('statements')}
          />
          {computedRows.length > 0 && (
            <span
              className="rounded-lg font-bold flex-shrink-0 inline-flex items-center gap-1.5"
              style={{ fontSize: '13px', padding: '5px 12px', background: '#FFFBEB', color: '#92400E', border: '1px solid #FDE68A' }}
              title={`${computedRows.length} תעודות שהסכום בהן חושב על ידי המערכת ולא נקרא ממסמך — כדאי לאמת מול הספק לפני תשלום`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              סכום מחושב · {computedRows.length}
            </span>
          )}
          <div className="text-right min-w-0">
            <h1 className="font-black text-gray-800 truncate" style={{ fontSize: fs('26px', '22px') }}>
              {supplier.name}
            </h1>
            <p className="text-gray-500 mt-0.5 truncate" style={{ fontSize: fs('15px', '13px') }}>
              {supplier.contact} · {supplier.phone}
            </p>
          </div>
        </div>
      </div>

      {/* The reset panel, when the menu asks for it. Under the header rather
          than back down beside the ledger: it was opened from up here, and a
          panel that appears somewhere the reader is not looking has not
          appeared. */}
      {resetOpen && (
        <div className="flex justify-end">
          <LedgerResetControl
            open
            onDismiss={() => setResetOpen(false)}
            onConfirm={reason => createReset(supplier.id, reason)}
          />
        </div>
      )}

      {/* ── Details + money, in TWO compact strips ────────────────────────
          This used to be ~700px of chrome before the section cards: a
          six-row contact card, four identity cards (with קטגוריה duplicated
          between them) and four large money cards. The six section cards —
          the thing this screen exists for — started below the fold.
          Borrowed from the employee view: say it once, say it tightly. */}
      <SupplierInfoStrip supplier={supplier} />

      {/* Money — one strip, not four big cards. The current balance keeps the
          emphasis; the opening balance rides along instead of on its own line. */}
      <div
        className="bg-white rounded-2xl shadow-sm border grid grid-cols-2 lg:grid-cols-4"
        style={{ borderColor: '#E2E4E9', overflow: 'hidden' }}
      >
        {[
          { label: 'סה"כ חשבוניות', value: formatILS(totalInvoiced),  sub: '',                                                     color: '#1F2937' },
          { label: 'שולם',          value: formatILS(paidAmount),      sub: '',                                                     color: '#166534' },
          { label: 'ממתין לתשלום', value: formatILS(pendingAmount),    sub: '',                                                     color: '#A16207' },
          { label: 'יתרה עדכנית',  value: formatILS(currentBalance),  sub: `נכון ל־${todayStr} · פתיחה ${formatILS(openingBalance)}`, color: 'var(--brand-primary)' },
        ].map(({ label, value, sub, color }, i) => (
          <div
            key={label}
            className="text-center"
            style={{ padding: '12px 10px', borderInlineStart: i > 0 ? '1px solid #F1F2F4' : undefined }}
          >
            <p className="font-black" style={{ color, fontSize: fs('20px', '18px') }}>{value}</p>
            <p className="text-gray-500 mt-0.5" style={{ fontSize: '12px' }}>{label}</p>
            {sub && <p className="text-gray-400 mt-0.5" style={{ fontSize: '10px' }}>{sub}</p>}
          </div>
        ))}
      </div>

      {/* ── Section cards — click one to open it in the panel below ── */}
      <div
        role="tablist"
        aria-label="אזורי הספק"
        className="flex flex-wrap"
        style={{ borderBottom: '2px solid #E2E4E9', gap: '2px' }}
      >
        <TabCard label="כרטסת" value="" selected={tab === 'ledger'} onClick={() => setTab('ledger')} />
        <TabCard label="חשבוניות" value={String(invoices.length)} selected={tab === 'invoices'} onClick={() => setTab('invoices')} />
        <TabCard label="הזמנות וסחורה" value={String(orders.length + notes.length)} selected={tab === 'notes'} onClick={() => setTab('notes')} />
        <TabCard label="חזרות" value={String(returns.length)} selected={tab === 'returns'} onClick={() => setTab('returns')} />
        <TabCard label="תשלומים" value={String(payments.length)} selected={tab === 'payments'} onClick={() => setTab('payments')} />
        <TabCard
          label="התאמת כרטסת" value={String(statements.length)} alerts={statementAlerts}
          selected={tab === 'statements'} onClick={() => setTab('statements')}
        />
      </div>

      {/* ── כרטסת (ledger) ── */}
      {/* The enriched ledger (owner's design, 31.10; production since 05.11). */}
      {tab === 'ledger' && (
        <EnrichedLedger
          supplier={supplier}
          openingBalance={openingBalance}
          ledgerRows={ledgerResult.rows}
          closingBalance={currentBalance}
          invoices={invoices}
          payments={payments}
          deliveries={notes}
          returns={returns}
          orders={allOrders.filter(o => o.supplierId === supplier.id)}
          statements={statements}
          deliveryLinks={deliveryLinks}
          banners={ledgerBanners}
          logoUrl={logoUrl}
          onRemoveReset={removeReset}
          onOpenRow={onOpenRow}
          onOpenDelivery={onOpenDelivery}
          onOpenStatement={onOpenStatement}
          onNavigate={onNavigate}
        />
      )}

      {/* ── Invoices ── */}
      {tab === 'invoices' && (
      <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: '#E2E4E9' }}>
        <SectionHeader
          className="px-5 py-4 border-b"
          style={{ borderColor: '#E2E4E9' }}
          title={<><h2 className="font-bold text-gray-800">חשבוניות</h2><FileText className="w-4 h-4 text-gray-400" /></>}
        />
        {invoices.length === 0 ? (
          <p className="text-center text-gray-400 py-8" style={{ fontSize: '15px' }}>אין חשבוניות עבור ספק זה</p>
        ) : (
          <div>
            <div
              className="grid border-b font-semibold text-gray-400 uppercase tracking-wider"
              style={{ gridTemplateColumns: '1fr 80px 120px', borderColor: '#E2E4E9', fontSize: '11px', padding: '10px 16px' }}
            >
              <span className="text-right">תאריך · מספר</span>
              <span className="text-center">סטטוס</span>
              <span className="text-left">סכום</span>
            </div>
            {invoices.map((inv) => {
              const statusKey = invoiceStatusKey(inv, alerts)
              const clickable = !!onOpenInvoice
              return (
                <div
                  key={inv.id}
                  className="grid items-center"
                  style={{
                    gridTemplateColumns: '1fr 80px 120px',
                    borderBottom: '1px solid #E2E4E9',
                    minHeight: '56px',
                    padding: '12px 16px',
                    cursor: clickable ? 'pointer' : 'default',
                    transition: 'background 0.12s',
                  }}
                  onClick={clickable ? () => onOpenInvoice!(inv.id) : undefined}
                  onMouseEnter={clickable ? (e) => ((e.currentTarget as HTMLElement).style.background = '#FDF5F6') : undefined}
                  onMouseLeave={clickable ? (e) => ((e.currentTarget as HTMLElement).style.background = 'transparent') : undefined}
                >
                  <p className="text-right text-gray-400" style={{ fontSize: '12px' }}>{inv.id} · {inv.date}</p>
                  <div className="flex justify-center items-center gap-1.5 flex-wrap">
                    <StatusBadge status={statusKey} style={{ fontSize: '12px', padding: '4px 10px', fontWeight: 700 }} />
                    {paymentArrangement && (
                      <span
                        className="rounded-lg font-bold"
                        title="ספק בהסדר תשלום (מידע בלבד — אינו משנה את סטטוס החשבונית)"
                        style={{ fontSize: '11px', padding: '3px 8px', background: '#DBEAFE', color: '#1E40AF' }}
                      >
                        בהסדר
                      </span>
                    )}
                  </div>
                  <span className="text-left font-black text-gray-800" style={{ fontSize: fs('15px', '14px') }}>
                    {formatILS(inv.amount)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>
      )}

      {/* ── הזמנות וסחורה ─────────────────────────────────────────────────────
          Orders live here too, above the goods and with the same name the area
          carries everywhere else. The supplier card was the one screen still
          calling this "תעודות משלוח" and still unable to show — or open — an
          order, which made it the last place the two roles disagreed. */}

      {tab === 'notes' && (
        <Panel
          title="הזמנות וסחורה"
          Icon={Truck}
          action={
            <div className="flex items-center gap-2">
            <button
              onClick={() => setIntake(true)}
              className="flex items-center gap-1.5 font-bold"
              style={{ minHeight: '36px', padding: '0 14px', background: 'var(--brand-primary)', color: 'white', border: 'none', fontSize: '13px', cursor: 'pointer' }}
            >
              <PackageCheck className="w-4 h-4" />
              קליטת סחורה
            </button>
            <button
              onClick={() => setNewOrder(true)}
              className="flex items-center gap-1.5 font-bold"
              style={{ minHeight: '36px', padding: '0 14px', background: 'white', color: 'var(--brand-primary)', border: '1px solid var(--brand-primary)', fontSize: '13px', cursor: 'pointer' }}
            >
              <Plus className="w-4 h-4" />
              הזמנה חדשה
            </button>
            </div>
          }
        >
          {notes.length === 0 ? (
            <EmptyPanel text="אין סחורה עבור ספק זה" />
          ) : (
            <div>
              <div
                className="grid border-b font-semibold text-gray-400 uppercase tracking-wider"
                style={{ gridTemplateColumns: '1fr 110px 120px', borderColor: '#E2E4E9', fontSize: '11px', padding: '10px 16px' }}
              >
                <span className="text-right">מצב · תעודה</span>
                <span className="text-center">שלב</span>
                <span className="text-left">סכום</span>
              </div>
              {notes.map((n) => (
                <div
                  key={n.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenDelivery?.(n.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onOpenDelivery?.(n.id) }}
                  className="grid items-center"
                  style={{
                    gridTemplateColumns: '1fr 110px 120px', borderBottom: '1px solid #E2E4E9',
                    minHeight: '56px', padding: '12px 16px',
                    cursor: onOpenDelivery ? 'pointer' : undefined,
                  }}
                >
                  {/* The pipeline, in the manager's supplier card too. It had the
                      old source pill and nothing about the chain — so the one
                      screen she opens per supplier was the one that could not say
                      where that supplier's goods stood. */}
                  <div className="flex items-center gap-3" style={{ minWidth: 0 }}>
                    <PipelineStrip
                      stage={(n.stage as PipelineStage) ?? 'awaiting_invoice'}
                      hasInvoice={!!n.linkedInvoiceId}
                      compact
                      showLabels={false}
                    />
                    <div style={{ minWidth: 0 }}>
                      <p className="text-right text-gray-600" style={{ fontSize: '13px', margin: 0 }}>
                        {orderMeta.get(n.id)?.description || n.noteNumber || n.id}
                        <span className="text-gray-400"> · {n.date}</span>
                      </p>
                      {customersByNote.get(n.id)?.length ? (
                        <p style={{ fontSize: '11.5px', color: 'var(--brand-primary)', fontWeight: 700, margin: '2px 0 0' }}>
                          {customersByNote.get(n.id)!.length === 1
                            ? `עבור ${customersByNote.get(n.id)![0]}`
                            : `${customersByNote.get(n.id)!.length} לקוחות מחכות`}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <span className="text-center">
                    <StatusBadge status={(n.stage as string) ?? 'awaiting_invoice'} />
                  </span>
                  <span className="text-left font-black text-gray-800" style={{ fontSize: fs('15px', '14px') }}>
                    {n.amount ? formatILS(n.amount) : '—'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {/* ── חזרות ── NEW for the manager */}
      {tab === 'returns' && (
        <Panel title="חזרות" Icon={RotateCcw} action={<span className="text-sm text-gray-400">{returns.length} רשומות</span>}>
          {returns.length === 0 ? (
            <EmptyPanel text="אין חזרות עבור ספק זה" />
          ) : (
            <div>
              <div
                className="grid border-b font-semibold text-gray-400 uppercase tracking-wider"
                style={{ gridTemplateColumns: '1fr 100px 120px', borderColor: '#E2E4E9', fontSize: '11px', padding: '10px 16px' }}
              >
                <span className="text-right">תאריך · סיבה</span>
                <span className="text-center">סטטוס</span>
                <span className="text-left">סכום</span>
              </div>
              {returns.map((r) => (
                <div
                  key={r.id}
                  className="grid items-center"
                  style={{ gridTemplateColumns: '1fr 100px 120px', borderBottom: '1px solid #E2E4E9', minHeight: '56px', padding: '12px 16px' }}
                >
                  <div className="text-right">
                    <p className="text-gray-600 font-medium" style={{ fontSize: '13px' }}>{r.reason || '—'}</p>
                    <p className="text-gray-400" style={{ fontSize: '12px' }}>{r.date}</p>
                  </div>
                  {/* StatusBadge's gray fallback rule (06-RULES §1): returns carry a
                      mixed vocabulary (אושר/בטיפול/נדחה from the UI, הסתיים from
                      ingest), so an unknown value must render gray, never crash. */}
                  <span className="text-center">
                    <span
                      className="rounded-lg font-bold"
                      style={{ fontSize: '12px', padding: '4px 10px', ...(returnStatusStyle[r.status] ?? { background: '#F3F4F6', color: '#6B7280' }) }}
                    >
                      {r.status || '—'}
                    </span>
                  </span>
                  <span className="text-left font-black text-gray-800" style={{ fontSize: fs('15px', '14px') }}>
                    {r.amount ? formatILS(r.amount) : '—'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {/* ── Payments ── */}
      {tab === 'payments' && (
      <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: '#E2E4E9' }}>
        <SectionHeader
          className="px-5 py-4 border-b"
          style={{ borderColor: '#E2E4E9', cursor: onViewPayments ? 'pointer' : 'default' }}
          onClick={onViewPayments}
          hoverBg={onViewPayments ? '#FAFAFC' : undefined}
          title={<><h2 className="font-bold text-gray-800">תשלומים</h2><CreditCard className="w-4 h-4 text-gray-400" /></>}
          action={onViewPayments ? <span className="text-sm font-semibold" style={{ color: 'var(--brand-primary)' }}>פתח דף תשלומים ←</span> : undefined}
        />
        {payments.length === 0 ? (
          <p className="text-center text-gray-400 py-8" style={{ fontSize: '15px' }}>אין תשלומים עבור ספק זה</p>
        ) : (
          <div>
            <div
              className="grid border-b font-semibold text-gray-400 uppercase tracking-wider"
              style={{ gridTemplateColumns: '1fr 80px 120px', borderColor: '#E2E4E9', fontSize: '11px', padding: '10px 16px' }}
            >
              <span className="text-right">שיטה · פירעון</span>
              <span className="text-center">מזהה</span>
              <span className="text-left">סכום</span>
            </div>
            {payments.map((pay) => (
              <div
                key={pay.id}
                className="grid items-center"
                {...ledgerRowProps({ type: 'תשלום', id: pay.id }, onOpenRow, { gridTemplateColumns: '1fr 80px 120px', borderBottom: '1px solid #E2E4E9', minHeight: '56px', padding: '12px 16px' })}
              >
                <div className="text-right">
                  <p className="text-gray-600 font-medium" style={{ fontSize: '13px' }}>{pay.type}</p>
                  <p className="text-gray-400" style={{ fontSize: '12px' }}>פירעון: {fmtDate(pay.date)}</p>
                </div>
                <p className="text-center text-gray-400" dir="ltr" style={{ fontSize: '12px' }}>{pay.id.slice(0, 8)}</p>
                <span className="text-left font-black text-gray-800" style={{ fontSize: fs('15px', '14px') }}>
                  {formatILS(pay.amount)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      )}

      {/* ── התאמת כרטסת ── NEW for the manager. Every incoming statement is
          auto-matched against the ledger; a mismatch raises an alert
          (01-PRD §7), so the diff column is the point of this panel. */}
      {tab === 'statements' && (
        <Panel title="התאמת כרטסת" Icon={BookOpen} action={<span className="text-sm text-gray-400">{statements.length} רשומות</span>}>
          {/* Demo: her own check — the buttons, the last mark, what is new since. */}
          <StatementCheckPanel
            supplierId={supplier.id}
            invoices={invoices}
            payments={payments}
            onOpenInvoice={onOpenRow ? id => onOpenRow({ type: 'חשבונית', id }) : onOpenInvoice}
            onOpenPayment={onOpenRow ? id => onOpenRow({ type: 'תשלום', id }) : undefined}
          />
          {statements.length === 0 ? (
            <EmptyPanel text="אין דפי חשבון עבור ספק זה" />
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <div
                className="grid border-b font-semibold text-gray-400 uppercase tracking-wider"
                style={{ gridTemplateColumns: '100px 1fr 1fr 1fr 110px', borderColor: '#E2E4E9', fontSize: '11px', minWidth: '560px', padding: '10px 16px' }}
              >
                <span className="text-right">חודש</span>
                <span className="text-center">היתרה שלנו</span>
                <span className="text-center">יתרת הספק</span>
                <span className="text-center">הפרש</span>
                <span className="text-center">סטטוס</span>
              </div>
              {statements.map((s) => {
                const st = statementStatusStyle[s.status] ?? { background: '#F3F4F6', color: '#6B7280' }
                // Our side of the comparison is the ledger AS IT IS NOW.
                const liveBalance = ledgerResult.closingBalance
                const liveDiff = s.vendor_balance == null ? 0 : liveBalance - s.vendor_balance
                // The verdict follows the LIVE diff — a row must never read "תואם"
                // next to a gap. Workflow states (pending/investigating) are the
                // manager's and are left as they are.
                const liveStatus = (s.status === 'matched' || s.status === 'mismatch')
                  ? (s.vendor_balance != null && Math.abs(liveDiff) > 0.005 ? 'mismatch' : 'matched')
                  : s.status
                return (
                  <div
                    key={s.id}
                    className="grid items-center"
                    onClick={onOpenStatement ? () => onOpenStatement(s.id) : undefined}
                    title={onOpenStatement ? 'פתיחת הכרטסת וההתאמה' : undefined}
                    style={{ gridTemplateColumns: '100px 1fr 1fr 1fr 110px', minWidth: '560px', borderBottom: '1px solid #E2E4E9', minHeight: '56px', padding: '12px 16px', cursor: onOpenStatement ? 'pointer' : undefined }}
                  >
                    <span className="text-right text-gray-600 font-medium" style={{ fontSize: '13px' }}>{s.month}</span>
                    {/* LIVE balance, not the stored our_balance column — the stored
                        value was written when the statement arrived and never
                        refreshed, so it drifted from the ledger shown above it. */}
                    <span className="text-center text-gray-700" style={{ fontSize: fs('14px', '13px') }}>{formatILS(liveBalance)}</span>
                    <span className="text-center text-gray-700" style={{ fontSize: fs('14px', '13px') }}>
                      {s.vendor_balance == null ? '—' : formatILS(s.vendor_balance)}
                    </span>
                    <span
                      className="text-center font-black"
                      style={{ fontSize: fs('15px', '14px'), color: Math.abs(liveDiff) > 0.005 ? '#DC2626' : '#166534' }}
                    >
                      {formatILS(liveDiff)}
                    </span>
                    <span className="text-center">
                      <span className="rounded-lg font-bold" style={{ fontSize: '12px', padding: '4px 10px', ...(statementStatusStyle[liveStatus] ?? st) }}>
                        {STATEMENT_STATUS_HE[liveStatus] ?? liveStatus}
                      </span>
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </Panel>
      )}

      {/* The delete and merge buttons used to live down here, past every panel —
          the two most consequential actions on the screen, reachable only by
          scrolling to the end of it. They are in the menu now. */}

      {/* ── Modal ── */}
      {modal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.45)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setModal(null) }}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full text-right"
            style={{ maxWidth: '400px' }}
          >
            {modal === 'blocked' ? (
              /* ─ חסום: יש חשבוניות ─ */
              <div className="p-6 flex flex-col items-end gap-4">
                <div
                  className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0"
                  style={{ background: '#FFF1F2' }}
                >
                  <AlertCircle className="w-6 h-6" style={{ color: '#BE123C' }} />
                </div>
                <div>
                  <h3 className="font-black text-gray-800 mb-1" style={{ fontSize: '18px' }}>
                    לא ניתן למחוק ספק
                  </h3>
                  <p className="text-gray-500 leading-relaxed" style={{ fontSize: '14px' }}>
                    קיימות <strong className="text-gray-700">{invoices.length}</strong> חשבוניות
                    משויכות לספק זה. יש למחוק תחילה את החשבוניות.
                  </p>
                </div>
                <Button variant="ghost" onClick={() => setModal(null)} className="w-full">
                  הבנתי
                </Button>
              </div>
            ) : (
              /* ─ אישור מחיקה ─ */
              <div className="p-6 flex flex-col items-end gap-4">
                <div
                  className="w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0"
                  style={{ background: '#FEF9C3' }}
                >
                  <AlertTriangle className="w-6 h-6" style={{ color: '#A16207' }} />
                </div>
                <div>
                  <h3 className="font-black text-gray-800 mb-1" style={{ fontSize: '18px' }}>
                    מחיקת ספק
                  </h3>
                  <p className="text-gray-500 leading-relaxed" style={{ fontSize: '14px' }}>
                    האם אתה בטוח שברצונך למחוק את הספק{' '}
                    <strong className="text-gray-700">"{supplier.name}"</strong>?
                    פעולה זו אינה ניתנת לביטול.
                  </p>
                </div>
                <div className="flex gap-2 w-full">
                  <Button variant="danger" onClick={handleConfirmDelete} className="flex-1">
                    <Trash2 className="w-4 h-4" />
                    מחק
                  </Button>
                  <Button variant="ghost" onClick={() => setModal(null)} className="flex-1">
                    ביטול
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}


      {intake && (
        <GoodsIntake
          suppliers={[]}
          lockedSupplier={{ id: supplier.id, name: supplier.name }}
          onOpenDelivery={onOpenDelivery}
          onClose={() => setIntake(false)}
          // RETURNS the result. Dropping it swallowed the server's
          // "there is already a delivery waiting" question, and the dialog then
          // closed as though it had saved — the goods were never written.
          onCreate={d => createDeliveryNote(d)}
        />
      )}

      {newOrder && (
        <OrderForm
          suppliers={[]}
          lockedSupplier={{ id: supplier.id, name: supplier.name }}
          openOrders={orders
            .filter(o => o.status !== 'order_arrived' && !o.cancelledAt)
            .map(o => ({
              id: o.id, supplierId: o.supplierId, description: o.description,
              date: o.date, expectedDate: o.expectedDate, customerName: o.customerName,
              customerStatus: o.customerStatus,
            }))}
          onClose={() => setNewOrder(false)}
          onCreate={async d => { await createOrder(d) }}
        />
      )}
    </div>
  )
}
