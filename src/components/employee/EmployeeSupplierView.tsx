import { useState, useEffect } from 'react'
import { MessageSquare, FileText, Truck, Eye, ChevronRight, List, X } from 'lucide-react'
import { SupplierInfoStrip } from '../shared/SupplierInfoStrip'
import { useInvoices } from '../../hooks/useInvoices'
import { useDeliveryNotes } from '../../hooks/useDeliveryNotes'
import { useReturns } from '../../hooks/useReturns'
import { useEmployees } from '../../hooks/useEmployees'
import { useSuppliers } from '../../hooks/useSuppliers'
import { useOrders } from '../../hooks/useOrders'
import { useIsWide } from '../../hooks/useIsWide'
import { SearchableSelect } from '../SearchableSelect'
import { DocumentBody, PdfPreviewModal } from '../PdfPreviewModal'
import { supabase } from '../../lib/supabase'
import type { Invoice } from '../../data/mockData'
import {
  FormModal as ReturnFormModal,
  emptyForm,
  type FormState,
} from '../Returns'
import { isoToDisplay } from '../../lib/dates'
import { invoiceStatusKey } from '../../lib/invoiceStatus'
import { StatusBadge } from '../StatusBadge'
import OrderForm from '../pipeline/OrderForm'
import GoodsIntake from '../pipeline/GoodsIntake'
import { DateField } from '../ui/form'
import { newestFirst } from '../../lib/recency'
import { RecentDocuments } from '../shared/RecentDocuments'
import { RecordNotesThread } from '../shared/RecordNotesThread'
import EmployeeSupplierTabs, { type EmployeeTab } from './EmployeeSupplierTabs'

export type EmployeeSection = 'invoices' | 'deliveries' | 'returns'

// Minimal supplier shape we need here. The full row comes from useSuppliers, but
// employees only ever see contact details — never balances, payments or ledger
// (that is exactly why this is NOT the manager-only SupplierDetail component).
interface SupplierLike {
  id: string
  name: string
  contact?: string
  phone?: string
  email?: string
  hp?: string
  category?: string
  paymentTerms?: string
  notes?: string
}

interface Props {
  supplier: SupplierLike
  activeSection: EmployeeSection
  /** Open the full pipeline panel for one delivery. Same panel the manager gets. */
  onOpenPipeline?: (deliveryNoteId: string) => void
  /** Who is capturing — stamped on the row for audit, as the camera path does. */
  userEmail?: string
  /**
   * Tells the dashboard a full-page view is open, so the orders rail can step
   * aside. The board is something you GLANCE at while doing something else; when
   * the something else is reading a document, it is taking width from the only
   * thing on screen that needs it.
   */
  onFullPage?: (open: boolean) => void
  /** DEMO ONLY — "הסחורה הגיעה" on a supplier order (the dashboard owns arrival). */
  onArriveOrder?: (orderId: string) => void
}

// Status colors from the FIXED functional tokens (src/theme/status.ts) — same
// palette as the manager screens: yellow=check, green=done, orange=in_progress, red.
// Invoice status is DERIVED, never the stored column (CLAUDE.md). Employees are
// blocked from `alerts` at the DB (manager-only RLS), so the alert list is always
// empty here and the "בבדיקה" state is invisible to them — an employee sees
// "ממתין" or "הועבר לרו״ח". That is a deliberate consequence of the permission
// model, and still strictly better than printing the unreliable stored value.
const NO_ALERTS: never[] = []

// Read-only details popup for MANUAL records (returns / goods-receipts created
// in-app that have no scanned document). Shows operational info only — supplier,
// number, date, reason + item names — and DELIBERATELY no monetary amounts,
// matching the employee no-financials rule.
export interface MetaModalData {
  title: string
  Icon: typeof FileText
  rows: { label: string; value: string }[]
  note?: string
  items?: string
}
function MetaModal({ title, Icon, rows, note, items, onClose }: MetaModalData & { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center"
      style={{ background: 'rgba(0,0,0,0.45)', overflowY: 'auto', padding: '32px 12px' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '520px', direction: 'rtl' }}>
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 20px', borderColor: '#EEEEF2', background: '#FAFAFC' }}>
          <Icon className="w-4 h-4 text-gray-400" />
          <h2 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>{title}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" style={{ background: 'none', border: 'none', cursor: 'pointer', marginInlineStart: 'auto' }} title="סגירה">
            <X className="w-5 h-5" />
          </button>
        </div>
        {rows.map(({ label, value }, i) => (
          <div key={label} style={{ direction: 'ltr', display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 20px', minHeight: '50px', borderTop: i > 0 ? '1px solid #EEEEF2' : undefined }}>
            <span style={{ flex: 1, minWidth: 0, textAlign: 'left', direction: 'rtl', fontSize: '14px', color: '#1F2937', fontWeight: 500 }}>{value || '—'}</span>
            <span style={{ width: '110px', textAlign: 'right', direction: 'rtl', fontSize: '13px', color: '#9CA3AF' }}>{label}</span>
          </div>
        ))}
        {note?.trim() && (
          <div style={{ padding: '13px 20px', borderTop: '1px solid #EEEEF2' }}>
            <p className="text-right text-gray-400" style={{ fontSize: '13px', marginBottom: '4px' }}>הערות</p>
            <p className="text-right" style={{ fontSize: '14px', color: '#1F2937', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{note}</p>
          </div>
        )}
        {items?.trim() && (
          <div style={{ padding: '13px 20px', borderTop: '1px solid #EEEEF2' }}>
            <p className="text-right text-gray-400 flex items-center gap-1.5 justify-end" style={{ fontSize: '13px', marginBottom: '6px' }}>
              פירוט פריטים <List className="w-3.5 h-3.5" />
            </p>
            {items.split('\n').filter((l) => l.trim()).map((line, i) => (
              <div key={i} className="text-right" style={{ padding: '6px 0', borderTop: i > 0 ? '1px solid #F1F2F4' : undefined, fontSize: '14px', color: '#1F2937' }}>{line.trim()}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── The invoice, as a full page ──────────────────────────────────────────────
//
// Two panes like the manager's screen: the document on one side and the fields on
// the other, because reading a scan in a strip beside a list is not reading it.
//
// The FIELDS are the curated set, not the manager's form — the owner's rule is
// same screen, fewer things, and the amounts are absent by permission rather than
// by layout (the masking view NULLs them long before this renders).
//
// One thing she CAN write: a note. She took the delivery and saw what was short,
// and a remark she cannot leave is knowledge the system loses at the counter. It
// goes through a narrow route that writes the note and nothing else.
function EmployeeInvoiceView({ invoice, onBack, isWide }: {
  invoice: Invoice
  onBack: () => void
  onSaveNotes?: (id: string, notes: string) => Promise<void>
  isWide: boolean
}) {
  const [showDoc, setShowDoc] = useState(false)
  // Same order as the manager's screen, and for the same reason: the copy WE
  // store can be displayed, a Drive link cannot (Google wants a session the app
  // does not have). storage_url is a path, so it has to be signed before it is a
  // URL at all — handing the raw path to an <img> was never going to render.
  const storagePath = (invoice.storage_url ?? '').trim()
  const driveLink = (invoice.driveFileLink ?? '').trim()
  const [docUrl, setDocUrl] = useState('')

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (storagePath) {
        if (/^https?:\/\//i.test(storagePath)) { if (!cancelled) setDocUrl(storagePath); return }
        const { data } = await supabase.storage.from('documents').createSignedUrl(storagePath, 3600)
        if (!cancelled && data?.signedUrl) { setDocUrl(data.signedUrl); return }
      }
      if (!cancelled) setDocUrl(driveLink)
    })()
    return () => { cancelled = true }
  }, [storagePath, driveLink])
  const statusKey = invoiceStatusKey(invoice, NO_ALERTS)
  const rows = [
    { label: 'מספר חשבונית', value: invoice.invoiceNumber || invoice.id },
    { label: 'ספק',          value: invoice.supplier || '' },
    { label: 'תאריך',        value: invoice.date || '' },
    { label: 'קטגוריה',      value: invoice.category || '' },
  ]
  return (
    <div className="space-y-4">
      <button
        onClick={onBack}
        className="flex items-center gap-1.5 font-medium transition-colors"
        style={{ background: 'white', border: '1.5px solid #DEDFE5', borderRadius: '12px', padding: '10px 16px', fontSize: '14px', color: '#6B7280', cursor: 'pointer' }}
        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = '#FAFAFC')}
        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
      >
        <ChevronRight className="w-4 h-4" />
        חזרה
      </button>

      <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-start', flexDirection: isWide ? 'row' : 'column' }}>
      {docUrl && (
        <div style={{
          background: '#F3F4F6', border: '1px solid #DEDFE5', overflow: 'hidden',
          display: 'flex', flexDirection: 'column',
          ...(isWide
            ? { flex: '1 1 50%', position: 'sticky' as const, top: '8px', height: 'calc(100vh - 190px)' }
            : { width: '100%', height: '50vh' }),
        }}>
          <div className="flex items-center justify-between" style={{ padding: '8px 12px', background: '#FAFAFC', borderBottom: '1px solid #E2E4E9' }}>
            <span style={{ fontSize: '13px', fontWeight: 600, color: '#6B7280' }}>מסמך מקור</span>
            <button
              onClick={() => setShowDoc(true)}
              className="inline-flex items-center gap-1.5"
              style={{ padding: '5px 10px', border: '1px solid #DEDFE5', background: 'white', color: 'var(--brand-primary)', fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit' }}
            ><Eye size={13} />הגדל</button>
          </div>
          {/* The document itself, not an instruction to go and find it. The shop's
              tablet is where invoices are actually checked, and a pane that said
              "press enlarge" meant every single check cost an extra tap and a modal.
              "הגדל" stays, for reading the small print full screen. */}
          <div style={{ flex: 1, overflow: 'hidden', display: 'flex', minHeight: 0 }}>
            <DocumentBody url={docUrl} />
          </div>
        </div>
      )}

      <div style={{ flex: isWide && docUrl ? '1 1 50%' : undefined, width: isWide && docUrl ? undefined : '100%', display: 'grid', gap: '16px' }}>
      {/* Non-financial metadata (read-only text, no inputs) */}
      <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: '#EEEEF2' }}>
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 24px', borderColor: '#EEEEF2', background: '#FAFAFC' }}>
          <h2 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>פרטי חשבונית</h2>
          <FileText className="w-4 h-4 text-gray-400" />
          <StatusBadge status={statusKey} style={{ fontSize: '12px', padding: '4px 10px', fontWeight: 700, marginInlineStart: 'auto' }} />
        </div>
        {rows.map(({ label, value }, i) => (
          <div key={label} style={{ direction: 'ltr', display: 'flex', alignItems: 'center', gap: '12px', padding: '14px 24px', minHeight: '52px', borderTop: i > 0 ? '1px solid #EEEEF2' : undefined }}>
            <span style={{ flex: 1, minWidth: 0, textAlign: 'left', direction: 'rtl', fontSize: '14px', color: '#1F2937', fontWeight: 500 }}>{value || '—'}</span>
            <span style={{ width: '110px', textAlign: 'right', direction: 'rtl', fontSize: '13px', color: '#9CA3AF' }}>{label}</span>
          </div>
        ))}
      </div>

      {/* Line items — names + quantities ONLY (operational goods-receipt info).
          No per-item prices or money; lineDetails is free text "name - qty". */}
      {invoice.lineDetails?.trim() && (
        <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: '#EEEEF2' }}>
          <div className="flex items-center gap-2 border-b" style={{ padding: '14px 24px', borderColor: '#EEEEF2', background: '#FAFAFC' }}>
            <h2 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>פירוט פריטים</h2>
            <List className="w-4 h-4 text-gray-400" />
          </div>
          {invoice.lineDetails.split('\n').filter((l) => l.trim()).map((line, i) => (
            <div key={i} className="text-right" style={{ padding: '12px 24px', borderTop: i > 0 ? '1px solid #F1F2F4' : undefined, fontSize: '14px', color: '#1F2937' }}>
              {line.trim()}
            </div>
          ))}
        </div>
      )}

      {/* The note — the one thing she may write here. Placed last, where the
          buttons that act on it are, exactly as the manager's screen puts it. */}
      {/* DEMO (31.10): the note is a thread — who wrote what and when — with the
          record's old single note shown first. */}
      <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: '#EEEEF2' }}>
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 24px', borderColor: '#EEEEF2', background: '#FAFAFC' }}>
          <h2 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>הערות</h2>
          <MessageSquare className="w-4 h-4 text-gray-400" />
        </div>
        <div style={{ padding: '14px 24px' }}>
          <RecordNotesThread supplierId={invoice.supplierId || null} recordType="invoice" recordId={invoice.id} legacy={invoice.notes} />
        </div>
      </div>

      {!docUrl && (
        <p className="text-center text-gray-400" style={{ fontSize: '14px', padding: '8px' }}>אין מסמך מצורף</p>
      )}
      </div>
      </div>

      {showDoc && docUrl && <PdfPreviewModal url={docUrl} onClose={() => setShowDoc(false)} />}
    </div>
  )
}

// Manual goods-receipt form (employee operational write). Supplier is fixed to the
// currently-viewed supplier; the employee records who received it, the date, an
// optional supplier note number, and the item list. NO monetary amount field —
// goods receipts carry none, consistent with the employee no-financials rule.
interface ReceiptFormState { isoDate: string; items: string; noteNumber: string; employeeId: string }

function ReceiptFormModal({ form, setForm, supplierName, employees, onSave, onClose }: {
  form: ReceiptFormState
  setForm: (f: ReceiptFormState) => void
  supplierName: string
  employees: { id: string; name: string }[]
  onSave: () => void
  onClose: () => void
}) {
  const valid = form.items.trim().length > 0
  const labelStyle: React.CSSProperties = { display: 'block', fontSize: '13px', color: '#6B7280', marginBottom: '5px', fontWeight: 500 }
  const inputStyle: React.CSSProperties = { width: '100%', border: '1px solid #DEDFE5', borderRadius: '10px', padding: '10px 12px', fontSize: '14px', direction: 'rtl', outline: 'none', background: 'white' }
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center"
      style={{ background: 'rgba(0,0,0,0.45)', overflowY: 'auto', padding: '32px 12px' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '520px', direction: 'rtl' }}>
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 20px', borderColor: '#EEEEF2', background: '#FAFAFC' }}>
          <Truck className="w-4 h-4 text-gray-400" />
          <h2 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>קליטת סחורה ידנית</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" style={{ background: 'none', border: 'none', cursor: 'pointer', marginInlineStart: 'auto' }} title="סגירה">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div className="text-right" style={{ fontSize: '14px', color: '#1F2937' }}>
            <span style={{ color: '#9CA3AF', fontSize: '13px' }}>ספק: </span>{supplierName}
          </div>
          <div>
            <label style={labelStyle}>מי קלט/ה</label>
            <SearchableSelect
              value={form.employeeId}
              onChange={(v) => setForm({ ...form, employeeId: v })}
              placeholder="— בחירת עובד/ת —"
              allowClear
              options={employees.map((e) => ({ value: e.id, label: e.name }))}
            />
          </div>
          <div>
            <label style={labelStyle}>תאריך</label>
            <DateField value={form.isoDate} onChange={(e) => setForm({ ...form, isoDate: e.target.value })} style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>מספר תעודה (אופציונלי)</label>
            <input value={form.noteNumber} onChange={(e) => setForm({ ...form, noteNumber: e.target.value })} placeholder="ריק אם אין תעודה" style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>פירוט הסחורה שהתקבלה</label>
            <textarea value={form.items} onChange={(e) => setForm({ ...form, items: e.target.value })} placeholder={'שם פריט וכמות בכל שורה'} rows={5} style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.5 }} />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t" style={{ padding: '14px 20px', borderColor: '#EEEEF2' }}>
          <button onClick={onClose} style={{ padding: '10px 18px', borderRadius: '10px', border: '1.5px solid #DEDFE5', background: 'white', color: '#6B7280', fontSize: '14px', fontWeight: 500, cursor: 'pointer' }}>ביטול</button>
          <button
            onClick={onSave}
            disabled={!valid}
            style={{ padding: '10px 20px', borderRadius: '10px', border: 'none', background: valid ? 'var(--brand-primary)' : '#CBD5E1', color: 'white', fontSize: '14px', fontWeight: 700, cursor: valid ? 'pointer' : 'not-allowed' }}
          >
            שמירה
          </button>
        </div>
      </div>
    </div>
  )
}

export default function EmployeeSupplierView({ supplier, onOpenPipeline, userEmail, onFullPage, onArriveOrder }: Props) {
  const { data: allInvoices, saveNotes: saveInvoiceNotes } = useInvoices()
  const { data: allDeliveries, create: createDeliveryNote } = useDeliveryNotes()
  const { data: allReturns, create: createReturn } = useReturns()
  const { data: employees }        = useEmployees()
  const { data: suppliers }        = useSuppliers()
  const {
    data: allOrders, openForSupplier, create: createOrder,
    setCustomerStatus, cancel: cancelOrder, uncancel: uncancelOrder, update: updateOrder,
  } = useOrders()
  // DEMO: which of the five tabs is open. Starts on invoices, like the old cards.
  const [tab, setTab] = useState<EmployeeTab>('invoices')
  const isWide = useIsWide()


  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null)
  // Reported rather than derived by the parent: this component owns the state that
  // decides it, and a second copy upstairs would be one more thing to keep in step.
  useEffect(() => { onFullPage?.(!!selectedInvoice) }, [selectedInvoice, onFullPage])
  const [showReturnForm, setShowReturnForm] = useState(false)
  const [returnForm, setReturnForm] = useState<FormState>(emptyForm())
  const [showReceiptForm, setShowReceiptForm] = useState(false)
  const [newOrder, setNewOrder] = useState(false)
  const [intake, setIntake] = useState(false)
  const [receiptForm, setReceiptForm] = useState<ReceiptFormState>({ isoDate: '', items: '', noteNumber: '', employeeId: '' })
  // Document image/PDF popup (arrived records) and metadata popup (manual records).
  const [docView, setDocView] = useState<{ url: string; previewSrc?: string } | null>(null)
  const [metaModal, setMetaModal] = useState<MetaModalData | null>(null)

  // Open the source document: Drive links go straight to the preview; a Storage
  // path is signed first (short-lived) and passed as previewSrc.
  async function openDoc(driveLink?: string, storagePath?: string) {
    if (driveLink) { setDocView({ url: driveLink }); return }
    if (storagePath) {
      const { data } = await supabase.storage.from('documents').createSignedUrl(storagePath, 3600)
      if (data?.signedUrl) setDocView({ url: storagePath, previewSrc: data.signedUrl })
    }
  }

  // Scope every dataset to this supplier (match by id, fall back to name —
  // ingested rows sometimes carry only one of the two).
  // Sorted, like every other list — this view had none either. The employee is
  // the one standing in front of the goods, so "what came in last" is the
  // question she asks most often here.
  const invoices = allInvoices.filter(
    (inv) => inv.supplierId === supplier.id || inv.supplier === supplier.name,
  ).sort(newestFirst)
  const deliveries = allDeliveries.filter(
    (dn) => dn.supplierId === supplier.id || dn.supplierName === supplier.name,
  ).sort(newestFirst)
  // Orders match by id ONLY — unlike the datasets above there is no name
  // fallback, because every order is created through the supplier picker and so
  // always carries an id. Matching on name too would attach an order to a
  // second supplier that merely shares a name.
  const supplierOrders = openForSupplier(supplier.id)
  const returns = allReturns.filter(
    (r) => (r as { supplierId?: string }).supplierId === supplier.id,
  )


  // ── Reuse the existing returns popup ──
  function openAddReturn() {
    setReturnForm({ ...emptyForm(), supplierId: supplier.id })
    setShowReturnForm(true)
  }

  // Manual receipt now lives behind the shared GoodsIntake door, together with
  // photo capture — one door, two ways in, per the owner's decision. The modal
  // below is what it replaced and is kept only until the walkthrough is re-cut.

  async function handleSaveReceipt() {
    if (!receiptForm.items.trim()) return
    setShowReceiptForm(false)
    try {
      await createDeliveryNote({
        supplierId:   supplier.id,
        supplierName: supplier.name,
        isoDate:      receiptForm.isoDate || new Date().toISOString().slice(0, 10),
        lineItems:    receiptForm.items.trim(),
        noteNumber:   receiptForm.noteNumber.trim() || undefined,
        employeeId:   receiptForm.employeeId || undefined,
      })
    } catch {
      // hook surfaces the error
    }
  }

  async function handleSaveReturn() {
    // Returns are tracking-only — no amount required at creation.
    const amount = Number(returnForm.amountStr) || 0
    if (!returnForm.supplierId || !returnForm.reason.trim() || !returnForm.dateIso) return
    const sup = suppliers.find((s) => s.id === returnForm.supplierId)
    const emp = employees.find((e) => e.id === returnForm.employeeId)
    setShowReturnForm(false)
    try {
      await createReturn({
        date: isoToDisplay(returnForm.dateIso),
        dateIso: returnForm.dateIso,
        supplierId: returnForm.supplierId,
        supplier: sup?.name ?? supplier.name,
        amount,
        reason: returnForm.reason,
        detail: returnForm.detail,
        originalInvoiceId: returnForm.originalInvoiceId || null,
        status: returnForm.status,
        employeeId: returnForm.employeeId || null,
        createdBy: emp?.name ?? '',
      } as Parameters<typeof createReturn>[0])
    } catch {
      // hook surfaces the error
    }
  }


  // The two inline forms, shared by the classic sections and the demo tabs.
  const intakeForm = (
    <GoodsIntake
      inline
      suppliers={[]}
      lockedSupplier={{ id: supplier.id, name: supplier.name }}
      capturedBy={userEmail}
      onClose={() => setIntake(false)}
      // The employee HAS the delivery page — it is the same one the row in the
      // list below opens. A photographed note that turns out to be on file
      // therefore lands on the delivery itself, exactly as it does for the
      // manager, instead of closing back to a list she then has to search.
      onOpenDelivery={id => { setIntake(false); onOpenPipeline?.(id) }}
      // Returned, not swallowed — the duplicate question has to reach the
      // door that asked, or nothing is written and nothing says so.
      onCreate={d => createDeliveryNote(d)}
    />
  )
  const customerOrderForm = (
    <OrderForm
      inline
      suppliers={[]}
      lockedSupplier={{ id: supplier.id, name: supplier.name }}
      customerOnly
      openOrders={supplierOrders.map(o => ({
        id: o.id, supplierId: o.supplierId, description: o.description,
        date: o.date, expectedDate: o.expectedDate, customerName: o.customerName,
        customerStatus: o.customerStatus,
      }))}
      onClose={() => setNewOrder(false)}
      onCreate={async d => { await createOrder(d) }}
    />
  )

  // Employees get a READ-ONLY invoice view: NO financial fields (before-VAT / VAT /
  // total), NO edit or save controls — only non-money metadata plus the original
  // document image/PDF (viewing the scanned source is allowed). When a row is
  // selected it replaces the whole supplier view; its "חזרה" button clears it.
  if (selectedInvoice) {
    return <EmployeeInvoiceView
        invoice={selectedInvoice}
        onBack={() => setSelectedInvoice(null)}
        onSaveNotes={saveInvoiceNotes}
        isWide={isWide}
      />
  }

  return (
    <div className="space-y-5">
      {/* Supplier name */}
      <div className="text-right">
        <h1 className="font-black text-gray-800" style={{ fontSize: '22px' }}>{supplier.name}</h1>
        <p className="text-gray-500 mt-0.5" style={{ fontSize: '13px' }}>
          {[supplier.contact, supplier.phone].filter(Boolean).join(' · ')}
        </p>
      </div>

      {/* DEMO (31.10): this supplier's newest documents, above everything else —
          the owner moved them here from the employee's home. */}
      <RecentDocuments
        supplierId={supplier.id}
        hideAmounts
        title="מסמכים אחרונים"
        onOpen={d => {
          if (d.kind === 'delivery') { onOpenPipeline?.(d.id); return }
          const inv = allInvoices.find(i => i.id === d.id)
          if (inv) setSelectedInvoice(inv)
        }}
      />

      {/* Contact details — the manager's own strip (the owner, 03.11: same system). */}
      <SupplierInfoStrip supplier={supplier} />

      <EmployeeSupplierTabs
        supplier={supplier}
        tab={tab}
        onTab={t => { setTab(t); setIntake(false); setNewOrder(false) }}
        invoices={invoices}
        deliveries={deliveries}
        orders={allOrders.filter(o => o.supplierId === supplier.id)}
        returns={returns}
        onOpenInvoice={inv => setSelectedInvoice(inv)}
        onOpenDelivery={onOpenPipeline}
        onArriveOrder={onArriveOrder}
        onOpenDoc={(link, path) => { void openDoc(link, path) }}
        onIntake={() => { setIntake(true); setNewOrder(false) }}
        onNewCustomerOrder={() => { setNewOrder(true); setIntake(false) }}
        onAddReturn={openAddReturn}
        onSetCustomerStatus={setCustomerStatus}
        onCancelOrder={cancelOrder}
        onUncancelOrder={uncancelOrder}
        onUpdateOrder={updateOrder}
      >
        {intake && tab === 'deliveries' && intakeForm}
        {newOrder && tab === 'customerOrders' && customerOrderForm}
      </EmployeeSupplierTabs>

      {/* ── Invoices ── */}

      {/* The two forms open INSIDE the page — above the list they add to, so the
          result of saving is already on screen when the form closes. */}


      {/* ── הזמנות וסחורה — one list ─────────────────────────────────────────
          NOT two panels. An order opens its pipeline row the moment it is placed,
          so it is already in this list — a separate "הזמנות פתוחות" panel above
          was showing the same records twice, which is the duplication the
          manager's tabs were removed for. */}

      {/* ── Returns ── */}

      {/* Reused returns popup */}
      {showReturnForm && (
        <ReturnFormModal
          form={returnForm}
          setForm={setReturnForm}
          isEdit={false}
          onSave={handleSaveReturn}
          onClose={() => setShowReturnForm(false)}
          suppliers={suppliers}
          invoices={allInvoices}
          employees={employees}
        />
      )}

      {/* Manual goods-receipt creation (employee operational write → POST /delivery-notes) */}
      {showReceiptForm && (
        <ReceiptFormModal
          form={receiptForm}
          setForm={setReceiptForm}
          supplierName={supplier.name}
          employees={employees}
          onSave={handleSaveReceipt}
          onClose={() => setShowReceiptForm(false)}
        />
      )}

      {/* Arrived record → source document image/PDF (a printed amount on the scan
          is acceptable, same rule as invoices). */}
      {docView && (
        <PdfPreviewModal url={docView.url} previewSrc={docView.previewSrc} onClose={() => setDocView(null)} />
      )}

      {/* Manual record → operational details only, no monetary amounts. */}
      {metaModal && <MetaModal {...metaModal} onClose={() => setMetaModal(null)} />}


    </div>
  )
}
