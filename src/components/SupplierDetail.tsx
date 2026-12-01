import { useState, useEffect, useMemo } from 'react'
import { signedDocUrl } from '../lib/docUrl'
import { ledgerRowProps, type OpenLedgerRow } from '../lib/ledgerOpen'
import { SupplierInfoStrip } from './shared/SupplierInfoStrip'
import SupplierTabs, { type RecordTab } from './shared/SupplierTabs'
import { RecentDocuments } from './shared/RecentDocuments'
import { PaidCell } from './shared/PaidMark'
import { usePaidMarks } from '../hooks/usePaidMarks'
import { FormModal as ReturnFormModal, emptyForm as emptyReturnForm, type FormState as ReturnFormState } from './Returns'
import { PdfPreviewModal } from './PdfPreviewModal'
import { isoToDisplay } from '../lib/dates'
import { useEmployees } from '../hooks/useEmployees'
import { useSuppliers } from '../hooks/useSuppliers'
import { FileText, CreditCard, Pencil, BookOpen, Trash2, AlertCircle, AlertTriangle, Power, GitMerge, RotateCcw } from 'lucide-react'
import { useInvoices } from '../hooks/useInvoices'
import { useAlerts } from '../hooks/useAlerts'
import type { Invoice } from '../data/mockData'
import { DuplicateCompareDialog } from './shared/DuplicateCompareDialog'
import { duplicateAlertsFor } from '../lib/duplicateAlerts'
import { computedAmountNotes } from '../lib/computedAmount'
import { useDeliveryLinks } from '../hooks/useDeliveryLinks'
import { useOrders } from '../hooks/useOrders'
import OrderForm from './pipeline/OrderForm'
import GoodsIntake from './pipeline/GoodsIntake'
import ArrivalChoice from './pipeline/ArrivalChoice'
import { ArrivalError } from './pipeline/ArrivalError'
import { useArrival } from '../hooks/useArrival'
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
  /** Open on this tab / with this row expanded (the home 👍, a search result). */
  initialTab?: string
  initialOpenKey?: string | null
  initialOrderView?: 'open' | 'arrived'
  /** Every tab change, so the nav entry can remember it (Back returns here). */
  onTabChange?: (tab: string) => void
}

// invoiceStatusStyle removed: it keyed on the STORED vocabulary (ממתין/שולם/בטיפול),
// which the derived status never produces. Rendering now goes through StatusBadge.

function formatILS(n: number | null | undefined) {
  return '₪' + (n ?? 0).toLocaleString('he-IL')
}

// ── Section cards ───────────────────────────────────────────────────────────

type TabKey = RecordTab | 'ledger' | 'payments' | 'statements' | string

// One tab in the section bar. These used to be six summary CARDS ("קוביות") in
// a grid above the panel; the owner asked for the orders screen's shape instead
// (21.10): one row of tabs, the open section's table under it. The figure rides
// along as a small count — the headline money already sits in the strip above.
// The white shell every section panel sits in — matches the employee view.
function Panel({ title, Icon, action, children }: {
  title: string
  Icon: typeof FileText
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: 'var(--ds-border)' }}>
      <SectionHeader
        className="px-5 py-4 border-b"
        style={{ borderColor: 'var(--ds-border)' }}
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

export default function SupplierDetail({ supplier, onBack, onEdit, onDelete, onMerge, onViewPayments, onOpenInvoice, onToggleActive, onOpenDelivery, onOpenRow, onOpenStatement, onNavigate, initialTab, initialOpenKey, initialOrderView, onTabChange }: Props) {
  const isTablet = useIsTablet()
  const isMobile = useIsMobile()
  const [modal, setModal] = useState<null | 'blocked' | 'confirm'>(null)
  // Which section is open. The manager sees the same card-per-section layout the
  // employees already get, plus כרטסת and התאמת כרטסת. Cards sit on top and the
  // chosen section renders full width beneath them — these tables are wide
  // (תאריך·סוג·אסמכתא·חובה·זכות·יתרה) and a half-screen pane would force
  // horizontal scrolling, especially on tablet.
  const {
    data: allOrders, openForSupplier, create: createOrder, markArrived,
    setCustomerStatus, cancel: cancelOrder, uncancel: uncancelOrder, update: updateOrder, unarrive,
  } = useOrders()
  const [newOrder, setNewOrder] = useState(false)
  const [newCustomerOrder, setNewCustomerOrder] = useState(false)
  const [intake, setIntake] = useState(false)
  const [tab, setTab] = useState<TabKey>(initialTab ?? 'ledger')
  // A row to open on arrival — the 👍 lands on the order it marked (owner, 05.11 §20).
  const [focus, setFocus] = useState<{ key: string; view: 'open' | 'arrived' } | null>(
    initialOpenKey ? { key: initialOpenKey, view: initialOrderView ?? 'open' } : null,
  )
  useEffect(() => { onTabChange?.(tab) }, [tab, onTabChange])
  // Same hook as the employee: a supplier with a row already waiting asks
  // "which delivery was it?" before marking — this card used to skip the question
  // and the 👍 silently did nothing there.
  const arrival = useArrival(markArrived, orderId => {
    setTab('supplierOrders')
    setFocus({ key: `ord:${orderId}`, view: 'arrived' })
  })
  // "שולם" on each invoice row — the same cell as the invoices screen (§12).
  const paidMarks = usePaidMarks()
  const [returnOpen, setReturnOpen] = useState(false)
  const [returnForm, setReturnForm] = useState<ReturnFormState>(emptyReturnForm())
  const [docView, setDocView] = useState<{ url: string; previewSrc?: string } | null>(null)
  // Drive links go straight to the preview; a Storage path is signed first.
  async function openDoc(driveLink?: string, storagePath?: string) {
    if (driveLink) { setDocView({ url: driveLink }); return }
    if (storagePath) {
      const data = await signedDocUrl(storagePath, 3600)
      if (data?.signedUrl) setDocView({ url: storagePath, previewSrc: data.signedUrl })
    }
  }
  const { logoUrl } = useAppLogo()
  const [resetOpen, setResetOpen] = useState(false)
  const { data: allInvoices, loading: invLoading, update: updateInvoice, remove: removeInvoice } = useInvoices()
  const { data: alertRows, markResolved } = useAlerts()
  // DOC-04 (30.11): a duplicate is settled from the supplier card too, in the
  // same window as on the invoices screen.
  const [dupPair, setDupPair] = useState<{ invoice: Invoice; pair: Invoice } | null>(null)
  const { data: allPayments } = usePayments()
  const { data: allNotes, loading: dnLoading, create: createDeliveryNote } = useDeliveryNotes()
  const { data: deliveryLinks } = useDeliveryLinks()
  // Computed once per card, from the rows already in hand.
  const computedRows = computedAmountNotes(
    allNotes.filter(n => n.supplierId === supplier.id),
  )
  const { data: allReturns, loading: retLoading, create: createReturn } = useReturns()
  const { data: employees } = useEmployees()
  const { data: allSuppliers } = useSuppliers()
  const { data: allStatements } = useStatements()

  // Everything links to this supplier by SUPPLIER_ID, not by name
  // (spec/06-RULES.md §2b). Cancelled payments are excluded from the balance.
  // ⚠️ These four lists were not sorted AT ALL — they showed whatever order the
  // database returned, which for deliveries is physical row order and for
  // payments was oldest-first (the hook orders by value_date ascending for the
  // future-payments view). The owner asked whether the supplier card had been
  // checked too; it had not, and it was the worse of the two cases.
  //
  // Memoized (29.11.2026): this screen re-renders on every keystroke and every
  // refresh tick, and each render filtered and sorted the WHOLE invoice, payment,
  // note, return and statement tables, then rebuilt the ledger from them. Now
  // that happens only when one of those tables actually changes.
  const sid = supplier.id
  const invoices = useMemo(() => allInvoices.filter((inv) => inv.supplierId === sid).sort(newestFirst), [allInvoices, sid])
  // The other invoice with the same number — for a row flagged as a duplicate.
  const pairOf = (inv: Invoice): Invoice | undefined =>
    inv.invoiceNumber?.trim() ? invoices.find(o => o.id !== inv.id && o.invoiceNumber?.trim() === inv.invoiceNumber.trim()) : undefined
  const payments = useMemo(() => allPayments.filter((pay) => pay.supplier_id === sid && pay.status !== 'cancelled').sort(newestFirst), [allPayments, sid])
  const notes      = useMemo(() => allNotes.filter((n) => n.supplierId === sid).sort(newestFirst), [allNotes, sid])
  // Matched by id only — every order is created through the picker, so it always
  // carries one, and matching on name too would attach a namesake's order here.
  const orders     = openForSupplier(supplier.id)
  const returns    = useMemo(() => allReturns.filter((r) => r.supplierId === sid).sort(newestFirst), [allReturns, sid])
  const statements = useMemo(() => allStatements.filter((s) => s.supplier_id === sid).sort(newestFirst), [allStatements, sid])
  // No automatic verdict drives a badge here any more (28.11.2026): the check is manual.
  const statementAlerts = 0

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
  const ledgerResult = useMemo(
    () => buildLedger(sid, invoices, payments, openingBalance, { paymentArrangement, resets }),
    [sid, invoices, payments, openingBalance, paymentArrangement, resets],
  )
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
        <div className="text-right" style={{ padding: '10px 20px', background: 'var(--ds-tint-open-2)', color: 'var(--ds-st-open)', fontSize: '13px', fontWeight: 600 }}>
          ספק בהסדר תשלום — היתרה מסולקת (0) ומוחרגת ממעקב. התנועות מוצגות למידע בלבד; לא בוצע שינוי בנתונים.
        </div>
      )}
      {/* Invoices over the approval threshold. They ARE in the balance above —
          the owner chose counting-and-marking over a second "approved only"
          figure. This line is the marking half: it says how much of the
          balance is still undecided, so the number is never read as settled. */}
      {ledgerResult.pendingApprovalCount > 0 && (
        <div className="text-right" style={{ padding: '10px 20px', background: 'var(--ds-tint-wait)', color: 'var(--ds-cat-orange)', fontSize: '13px', fontWeight: 600 }}>
          קיימות תנועות שממתינות לאישור — {ledgerResult.pendingApprovalCount} חשבוניות בסך {formatILS(ledgerResult.pendingApprovalTotal)}.
          הן נספרות ביתרה למעלה. ההכרעה נמצאת במסך ההתראות.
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
            style={{ minHeight: '44px', padding: '0 18px', background: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)', fontSize: fs('16px', '14px') }}
            onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-border)')}
            onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-tag-bg)')}
          >
            חזרה לרשימה
          </button>
        </div>

        {/* LEFT (last in RTL): name + status. Demo: wraps, since the statement
            chip made the row too wide for a portrait tablet. */}
        <div className="flex items-center gap-3 min-w-0 flex-wrap">
          {/* No "פעיל" tag (05.11 §32 — status labels go). An INACTIVE supplier
              still says so: that is a warning about the card, not a status. */}
          {supplier.status && supplier.status !== 'פעיל' && (
            <span
              className="rounded-lg font-bold flex-shrink-0"
              style={{ fontSize: '13px', padding: '5px 12px', background: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' }}
            >
              {supplier.status}
            </span>
          )}
          {paymentArrangement && (
            <span
              className="rounded-lg font-bold flex-shrink-0"
              style={{ fontSize: '13px', padding: '5px 12px', background: 'var(--ds-tint-open-2)', color: 'var(--ds-st-open)' }}
              title="ספק בהסדר תשלום — מוחרג ממעקב יתרה, חשבוניות מוצגות כמשולמות"
            >
              בהסדר תשלום
            </span>
          )}
          {supplier.partialReturn && (
            <span
              className="rounded-lg font-bold flex-shrink-0"
              style={{ fontSize: '13px', padding: '5px 12px', background: 'var(--ds-tint-error)', color: 'var(--brand-primary)' }}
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
              style={{ fontSize: '13px', padding: '5px 12px', background: 'var(--ds-tint-wait)', color: 'var(--ds-st-wait)', border: '1px solid var(--ds-tint-wait-line)' }}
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
      <SupplierInfoStrip supplier={supplier} onFill={onEdit} />

      {/* This supplier's newest documents — inside the card on Hadas's side too
          (owner, 05.11 §11), the same block the employee's card shows. */}
      <RecentDocuments
        supplierId={supplier.id}
        title="מסמכים אחרונים"
        hideAmounts={false}
        onOpen={d => { if (d.kind === 'delivery') onOpenDelivery?.(d.id); else onOpenInvoice?.(d.id) }}
      />

      {/* Money — one strip, not four big cards. The current balance keeps the
          emphasis; the opening balance rides along instead of on its own line. */}
      <div
        className="bg-white rounded-2xl shadow-sm border grid grid-cols-2 lg:grid-cols-4"
        style={{ borderColor: 'var(--ds-border)', overflow: 'hidden' }}
      >
        {[
          { label: 'סה"כ חשבוניות', value: formatILS(totalInvoiced),  sub: '',                                                     color: 'var(--ds-text)' },
          { label: 'שולם',          value: formatILS(paidAmount),      sub: '',                                                     color: 'var(--ds-st-done)' },
          { label: 'ממתין לתשלום', value: formatILS(pendingAmount),    sub: '',                                                     color: 'var(--ds-st-wait)' },
          { label: 'יתרה עדכנית',  value: formatILS(currentBalance),  sub: `נכון ל־${todayStr} · פתיחה ${formatILS(openingBalance)}`, color: 'var(--brand-primary)' },
        ].map(({ label, value, sub, color }, i) => (
          <div
            key={label}
            className="text-center"
            style={{ padding: '12px 10px', borderInlineStart: i > 0 ? '1px solid var(--ds-row-line)' : undefined }}
          >
            <p className="font-black" style={{ color, fontSize: fs('20px', '18px') }}>{value}</p>
            <p className="text-gray-500 mt-0.5" style={{ fontSize: '12px' }}>{label}</p>
            {sub && <p className="text-gray-400 mt-0.5" style={{ fontSize: '10px' }}>{sub}</p>}
          </div>
        ))}
      </div>

      {/* ── One tab bar, the employee's five plus the manager's own three ──
          The record tabs are the SAME component the employee's card renders
          (shared/SupplierTabs) — the owner, 05.11: one system, every role. */}
      <SupplierTabs
        supplier={supplier}
        loading={invLoading || dnLoading || retLoading}
        showAmounts
        before={[{ key: 'ledger', label: 'כרטסת' }]}
        after={[
          { key: 'payments', label: 'תשלומים', count: payments.length },
          { key: 'statements', label: 'התאמת כרטסת', count: statements.length, alerts: statementAlerts },
        ]}
        tab={tab}
        onTab={t => setTab(t)}
        initialOpenKey={focus?.key ?? null}
        initialOrderView={focus?.view}
        invoices={invoices}
        deliveries={notes}
        orders={allOrders.filter(o => o.supplierId === supplier.id)}
        returns={returns}
        onOpenInvoice={inv => onOpenInvoice?.(inv.id)}
        invoiceExtra={inv => {
          const pair = inv.duplicateFlag === 'כפילות אפשרית' ? pairOf(inv) : undefined
          return (<>
            {pair && (
              <button type="button" title="השוואה עם החשבונית בעלת אותו מספר"
                onClick={e => { e.stopPropagation(); setDupPair({ invoice: inv, pair }) }}
                className="inline-flex items-center gap-1"
                style={{ minHeight: 36, padding: '0 10px', fontSize: '12px', fontWeight: 700, borderRadius: '8px', cursor: 'pointer', fontFamily: 'inherit', background: 'var(--ds-tint-wait)', color: 'var(--ds-st-wait)', border: '1px solid var(--ds-tint-wait-line, var(--ds-border))' }}>
                <AlertTriangle className="w-3.5 h-3.5" /> השוואה
              </button>
            )}
            <PaidCell invoice={inv} marks={paidMarks} compact />
          </>)
        }}
        onOpenDelivery={onOpenDelivery}
        onArriveOrder={id => arrival.arrive(id)}
        onUnarriveOrder={unarrive}
        onOpenDoc={(link, path) => { void openDoc(link, path) }}
        onIntake={() => setIntake(true)}
        onNewOrder={() => setNewOrder(true)}
        onNewCustomerOrder={() => setNewCustomerOrder(true)}
        onAddReturn={() => { setReturnForm({ ...emptyReturnForm(), supplierId: supplier.id }); setReturnOpen(true) }}
        onSetCustomerStatus={setCustomerStatus}
        onCancelOrder={cancelOrder}
        onUncancelOrder={uncancelOrder}
        onUpdateOrder={updateOrder}
      />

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

      {/* ── הזמנות וסחורה ─────────────────────────────────────────────────────
          Orders live here too, above the goods and with the same name the area
          carries everywhere else. The supplier card was the one screen still
          calling this "תעודות משלוח" and still unable to show — or open — an
          order, which made it the last place the two roles disagreed. */}


      {/* ── חזרות ── NEW for the manager */}

      {/* ── Payments ── */}
      {tab === 'payments' && (
      <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: 'var(--ds-border)' }}>
        <SectionHeader
          className="px-5 py-4 border-b"
          style={{ borderColor: 'var(--ds-border)', cursor: onViewPayments ? 'pointer' : 'default' }}
          onClick={onViewPayments}
          hoverBg={onViewPayments ? 'var(--ds-th-bg)' : undefined}
          title={<><h2 className="font-bold text-gray-800">תשלומים</h2><CreditCard className="w-4 h-4 text-gray-400" /></>}
          action={onViewPayments ? <span className="text-sm font-semibold" style={{ color: 'var(--brand-primary)' }}>פתח דף תשלומים ←</span> : undefined}
        />
        {payments.length === 0 ? (
          <p className="text-center text-gray-400 py-8" style={{ fontSize: '15px' }}>אין תשלומים עבור ספק זה</p>
        ) : (
          <div>
            <div
              className="grid border-b font-semibold text-gray-400 uppercase tracking-wider"
              style={{ gridTemplateColumns: '1fr 80px 120px', borderColor: 'var(--ds-border)', fontSize: '11px', padding: '10px 16px' }}
            >
              <span className="text-right">שיטה · פירעון</span>
              <span className="text-center">מזהה</span>
              <span className="text-left">סכום</span>
            </div>
            {payments.map((pay) => (
              <div
                key={pay.id}
                className="grid items-center"
                {...ledgerRowProps({ type: 'תשלום', id: pay.id }, onOpenRow, { gridTemplateColumns: '1fr 80px 120px', borderBottom: '1px solid var(--ds-border)', minHeight: '56px', padding: '12px 16px' })}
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
                style={{ gridTemplateColumns: '100px 1fr 1fr 1fr', borderColor: 'var(--ds-border)', fontSize: '11px', minWidth: '460px', padding: '10px 16px' }}
              >
                <span className="text-right">חודש</span>
                <span className="text-center">היתרה שלנו</span>
                <span className="text-center">יתרת הספק</span>
                <span className="text-center">הפרש</span>
              </div>
              {statements.map((s) => {
                // Our side of the comparison is the ledger AS IT IS NOW. No status
                // column (05.11 §32) — her own check is the panel above.
                const liveBalance = ledgerResult.closingBalance
                const liveDiff = s.vendor_balance == null ? 0 : liveBalance - s.vendor_balance
                return (
                  <div
                    key={s.id}
                    className="grid items-center"
                    onClick={onOpenStatement ? () => onOpenStatement(s.id) : undefined}
                    title={onOpenStatement ? 'פתיחת הכרטסת וההתאמה' : undefined}
                    style={{ gridTemplateColumns: '100px 1fr 1fr 1fr', minWidth: '460px', borderBottom: '1px solid var(--ds-border)', minHeight: '56px', padding: '12px 16px', cursor: onOpenStatement ? 'pointer' : undefined }}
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
                      // A number, not a verdict (28.11.2026: the check is manual) — no red/green.
                      style={{ fontSize: fs('15px', '14px'), color: 'var(--ds-text)' }}
                    >
                      {formatILS(liveDiff)}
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
                  style={{ background: 'var(--ds-cat-rose-bg)' }}
                >
                  <AlertCircle className="w-6 h-6" style={{ color: 'var(--ds-cat-rose)' }} />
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
                  style={{ background: 'var(--ds-tint-wait-2)' }}
                >
                  <AlertTriangle className="w-6 h-6" style={{ color: 'var(--ds-st-wait)' }} />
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


      {!arrival.pending && <ArrivalError message={arrival.error} onClose={arrival.clearError} />}
      {arrival.pending && (
        <ArrivalChoice
          supplierName={supplier.name}
          candidates={arrival.pending.candidates}
          error={arrival.error}
          onClose={arrival.dismiss}
          onPick={arrival.pick}
          onNew={arrival.fresh}
        />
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

      {newCustomerOrder && (
        <OrderForm
          suppliers={[]}
          lockedSupplier={{ id: supplier.id, name: supplier.name }}
          customerOnly
          openOrders={orders
            .filter(o => o.status !== 'order_arrived' && !o.cancelledAt)
            .map(o => ({
              id: o.id, supplierId: o.supplierId, description: o.description,
              date: o.date, expectedDate: o.expectedDate, customerName: o.customerName,
              customerStatus: o.customerStatus,
            }))}
          onClose={() => setNewCustomerOrder(false)}
          onCreate={async d => { await createOrder(d) }}
        />
      )}

      {returnOpen && (
        <ReturnFormModal
          form={returnForm}
          setForm={setReturnForm}
          isEdit={false}
          onSave={async () => {
            if (!returnForm.reason.trim() || !returnForm.dateIso) return
            const emp = employees.find(e => e.id === returnForm.employeeId)
            setReturnOpen(false)
            try {
              await createReturn({
                date: isoToDisplay(returnForm.dateIso),
                dateIso: returnForm.dateIso,
                supplierId: supplier.id,
                supplier: supplier.name,
                amount: Number(returnForm.amountStr) || 0,
                reason: returnForm.reason,
                detail: returnForm.detail,
                originalInvoiceId: returnForm.originalInvoiceId || null,
                status: returnForm.status,
                employeeId: returnForm.employeeId || null,
                createdBy: emp?.name ?? '',
              } as Parameters<typeof createReturn>[0])
            } catch { /* the hook surfaces it */ }
          }}
          onClose={() => setReturnOpen(false)}
          suppliers={allSuppliers}
          invoices={allInvoices}
          employees={employees}
        />
      )}

      {docView && (
        <PdfPreviewModal url={docView.url} previewSrc={docView.previewSrc} onClose={() => setDocView(null)} />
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
      {dupPair && (
        <DuplicateCompareDialog
          key={`${dupPair.invoice.id}|${dupPair.pair.id}`}
          invoice={dupPair.invoice}
          pair={dupPair.pair}
          onClose={() => setDupPair(null)}
          onDelete={async (id) => { await removeInvoice(id) }}
          onKeepBoth={async (a, b) => {
            await Promise.all([
              updateInvoice(a.id, { isDuplicate: false, duplicateOk: true }),
              updateInvoice(b.id, { isDuplicate: false, duplicateOk: true }),
            ])
          }}
          onResolved={() => {
            const { invoice, pair } = dupPair
            for (const id of duplicateAlertsFor(alertRows, { ids: [invoice.id, pair.id], invoiceNumber: invoice.invoiceNumber || pair.invoiceNumber || '', supplierId: sid })) void markResolved(id)
            setDupPair(null)
          }}
        />
      )}
    </div>
  )
}
