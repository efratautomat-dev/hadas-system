import { useState } from 'react'
import { FileText, Truck, List, X } from 'lucide-react'
import { SupplierInfoStrip } from '../shared/SupplierInfoStrip'
import { useInvoices } from '../../hooks/useInvoices'
import { useDeliveryNotes } from '../../hooks/useDeliveryNotes'
import { useReturns } from '../../hooks/useReturns'
import { useEmployees } from '../../hooks/useEmployees'
import { useSuppliers } from '../../hooks/useSuppliers'
import { useOrders } from '../../hooks/useOrders'
import { SearchableSelect } from '../SearchableSelect'
import { PdfPreviewModal } from '../PdfPreviewModal'
import { useFlash } from '../ui/Flash'
import { supabase } from '../../lib/supabase'
import {
  FormModal as ReturnFormModal,
  emptyForm,
  type FormState,
} from '../Returns'
import { isoToDisplay } from '../../lib/dates'
import OrderForm from '../pipeline/OrderForm'
import GoodsIntake from '../pipeline/GoodsIntake'
import { DateField } from '../ui/form'
import { newestFirst } from '../../lib/recency'
import { RecentDocuments } from '../shared/RecentDocuments'
import SupplierTabs from '../shared/SupplierTabs'
import { InvoiceDetail } from '../Invoices'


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
  /** The open tab, the open row and the open invoice are the dashboard's —
   *  they live in its history state, so Back closes what is open (05.11 §40). */
  tab: string
  onTab: (t: string) => void
  openKey?: string | null
  orderView?: 'open' | 'arrived'
  invoiceId?: string | null
  onOpenInvoice: (invoiceId: string) => void
  onCloseInvoice: () => void
  /** Open the full pipeline panel for one delivery. Same panel the manager gets. */
  onOpenPipeline?: (deliveryNoteId: string) => void
  /** Who is capturing — stamped on the row for audit, as the camera path does. */
  userEmail?: string
  /** 👍 "הסחורה הגיעה" on a supplier order (the dashboard owns arrival). */
  onArriveOrder?: (orderId: string) => void | Promise<unknown>
}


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
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 20px', borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}>
          <Icon className="w-4 h-4 text-gray-400" />
          <h2 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>{title}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" style={{ background: 'none', border: 'none', cursor: 'pointer', marginInlineStart: 'auto' }} title="סגירה">
            <X className="w-5 h-5" />
          </button>
        </div>
        {rows.map(({ label, value }, i) => (
          <div key={label} style={{ direction: 'ltr', display: 'flex', alignItems: 'center', gap: '12px', padding: '13px 20px', minHeight: '50px', borderTop: i > 0 ? '1px solid var(--ds-border)' : undefined }}>
            <span style={{ flex: 1, minWidth: 0, textAlign: 'left', direction: 'rtl', fontSize: '14px', color: 'var(--ds-text)', fontWeight: 500 }}>{value || '—'}</span>
            <span style={{ width: '110px', textAlign: 'right', direction: 'rtl', fontSize: '13px', color: 'var(--ds-muted)' }}>{label}</span>
          </div>
        ))}
        {note?.trim() && (
          <div style={{ padding: '13px 20px', borderTop: '1px solid var(--ds-border)' }}>
            <p className="text-right text-gray-400" style={{ fontSize: '13px', marginBottom: '4px' }}>הערות</p>
            <p className="text-right" style={{ fontSize: '14px', color: 'var(--ds-text)', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{note}</p>
          </div>
        )}
        {items?.trim() && (
          <div style={{ padding: '13px 20px', borderTop: '1px solid var(--ds-border)' }}>
            <p className="text-right text-gray-400 flex items-center gap-1.5 justify-end" style={{ fontSize: '13px', marginBottom: '6px' }}>
              פירוט פריטים <List className="w-3.5 h-3.5" />
            </p>
            {items.split('\n').filter((l) => l.trim()).map((line, i) => (
              <div key={i} className="text-right" style={{ padding: '6px 0', borderTop: i > 0 ? '1px solid var(--ds-row-line)' : undefined, fontSize: '14px', color: 'var(--ds-text)' }}>{line.trim()}</div>
            ))}
          </div>
        )}
      </div>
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
  const labelStyle: React.CSSProperties = { display: 'block', fontSize: '13px', color: 'var(--ds-text-2)', marginBottom: '5px', fontWeight: 500 }
  const inputStyle: React.CSSProperties = { width: '100%', border: '1px solid var(--ds-border)', borderRadius: '10px', padding: '10px 12px', fontSize: '14px', direction: 'rtl', outline: 'none', background: 'white' }
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center"
      style={{ background: 'rgba(0,0,0,0.45)', overflowY: 'auto', padding: '32px 12px' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '520px', direction: 'rtl' }}>
        <div className="flex items-center gap-2 border-b" style={{ padding: '14px 20px', borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}>
          <Truck className="w-4 h-4 text-gray-400" />
          <h2 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>קליטת סחורה ידנית</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" style={{ background: 'none', border: 'none', cursor: 'pointer', marginInlineStart: 'auto' }} title="סגירה">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div className="text-right" style={{ fontSize: '14px', color: 'var(--ds-text)' }}>
            <span style={{ color: 'var(--ds-muted)', fontSize: '13px' }}>ספק: </span>{supplierName}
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
        <div className="flex items-center justify-end gap-2 border-t" style={{ padding: '14px 20px', borderColor: 'var(--ds-border)' }}>
          <button onClick={onClose} style={{ padding: '10px 18px', borderRadius: '10px', border: '1.5px solid var(--ds-border)', background: 'white', color: 'var(--ds-text-2)', fontSize: '14px', fontWeight: 500, cursor: 'pointer' }}>ביטול</button>
          <button
            onClick={onSave}
            disabled={!valid}
            style={{ padding: '10px 20px', borderRadius: '10px', border: 'none', background: valid ? 'var(--brand-primary)' : 'var(--ds-tint-open-2)', color: 'white', fontSize: '14px', fontWeight: 700, cursor: valid ? 'pointer' : 'not-allowed' }}
          >
            שמירה
          </button>
        </div>
      </div>
    </div>
  )
}

export default function EmployeeSupplierView({ supplier, tab, onTab, openKey, orderView, invoiceId, onOpenInvoice, onCloseInvoice, onOpenPipeline, userEmail, onArriveOrder }: Props) {
  const { data: allInvoices, loading: invLoading, saveNotes: saveInvoiceNotes, saveLineItems: saveInvoiceLineItems } = useInvoices()
  const { data: allDeliveries, loading: dnLoading, create: createDeliveryNote } = useDeliveryNotes()
  const { data: allReturns, loading: retLoading, create: createReturn } = useReturns()
  const { data: employees }        = useEmployees()
  const { data: suppliers }        = useSuppliers()
  const {
    data: allOrders, openForSupplier, create: createOrder,
    setCustomerStatus, cancel: cancelOrder, uncancel: uncancelOrder, update: updateOrder, unarrive,
    loading: ordLoading,
  } = useOrders()


  const selectedInvoice = invoiceId ? allInvoices.find(i => i.id === invoiceId) ?? null : null
  const [showReturnForm, setShowReturnForm] = useState(false)
  // A return save in flight, and why the last one failed — shown in the form,
  // which now stays open until the server has answered.
  const [returnSaving, setReturnSaving] = useState(false)
  const [returnErr, setReturnErr] = useState<string | null>(null)
  // "Saved" after a form that closes itself — see ui/Flash.
  const [flash, showFlash] = useFlash()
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
    // The form used to close BEFORE the save, with the error "surfaced by the
    // hook" — which nothing on this screen renders. A refused return vanished
    // with the form. Now: save, then close; a failure keeps the form and says why.
    setReturnSaving(true)
    setReturnErr(null)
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
      setShowReturnForm(false)
      showFlash('החזרה נשמרה')
    } catch (e) {
      setReturnErr(`החזרה לא נשמרה — ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setReturnSaving(false)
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
      onSaved={() => showFlash('הסחורה נקלטה')}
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
      // Closes itself on success, like the same form on the home screen does.
      onCreate={async d => { await createOrder(d); setNewOrder(false); showFlash('ההזמנה נשמרה') }}
    />
  )

  // The manager's own invoice screen, in its employee mode (owner, 05.11 §23):
  // the same layout and document pane, read-only details, no amounts, no save /
  // delete. Notes and the item list stay — the two things she may write.
  if (selectedInvoice) {
    return <InvoiceDetail
        key={selectedInvoice.id}
        employee
        invoice={selectedInvoice}
        onBack={onCloseInvoice}
        onSave={() => {}}
        onSaveNotes={saveInvoiceNotes}
        onSaveLineItems={saveInvoiceLineItems}
      />
  }

  return (
    <div className="space-y-5">
      {flash}
      {/* Supplier name */}
      <div className="text-right">
        <h1 style={{ fontSize: 'var(--ds-fs-page)', fontWeight: 700, color: 'var(--ds-text)', lineHeight: 1.25 }}>{supplier.name}</h1>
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
          onOpenInvoice(d.id)
        }}
      />

      {/* Contact details — the manager's own strip (the owner, 03.11: same system). */}
      <SupplierInfoStrip supplier={supplier} />

      <SupplierTabs
        supplier={supplier}
        loading={invLoading || dnLoading || retLoading || ordLoading}
        tab={tab}
        onTab={t => { onTab(t); setIntake(false); setNewOrder(false) }}
        initialOpenKey={openKey}
        initialOrderView={orderView}
        invoices={invoices}
        deliveries={deliveries}
        orders={allOrders.filter(o => o.supplierId === supplier.id)}
        returns={returns}
        onOpenInvoice={inv => onOpenInvoice(inv.id)}
        onOpenDelivery={onOpenPipeline}
        onArriveOrder={onArriveOrder}
        onUnarriveOrder={unarrive}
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
      </SupplierTabs>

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
          saving={returnSaving}
          saveError={returnErr}
          onClose={() => { setShowReturnForm(false); setReturnErr(null) }}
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
