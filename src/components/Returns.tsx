import { useState, useEffect } from 'react'
import { Plus, Pencil, X, CheckCircle2, RotateCcw, Download, Mail, Link2, Clock } from 'lucide-react'
import { useSuppliers } from '../hooks/useSuppliers'
import { useInvoices } from '../hooks/useInvoices'
import { useReturns } from '../hooks/useReturns'
import { useEmployees } from '../hooks/useEmployees'
import type { Employee } from '../hooks/useEmployees'
import { printReturnPDF } from '../utils/pdf'
import type { ReturnPDFData } from '../utils/pdf'
import { PdfPreviewButton, PdfPreviewModal } from './PdfPreviewModal'
import { SearchableSelect } from './SearchableSelect'
import SectionHeader from './SectionHeader'
import { Button } from './ui/Button'
import { SummaryCards } from './ui/SummaryCards'
import { tableHeadRow, tableHeadCell, tableRow, TABLE_HOVER, tableInSurface, listSurface } from './ui/tableStyles'
import { isoToDisplay } from '../lib/dates'
import { useNotesTarget } from '../lib/notesTargetContext'
import { DateField } from './ui/form'
import { useHidePrices } from '../lib/viewerRole'
import { RETURN_STATE_LABEL, RETURN_AWAITING_STATUS, type ReturnState } from '../lib/matching'
import type { ReturnStatus } from '../hooks/useReturns'
export type { ReturnStatus } from '../hooks/useReturns'

interface ReturnEntry {
  id: string
  date: string
  dateIso: string
  supplierId: string
  supplier: string
  amount: number
  reason: string
  detail: string
  originalInvoiceId: string | null
  status: ReturnStatus
  state: ReturnState
  employeeId: string | null
  createdBy: string
  driveFileLink?: string
  supplierCreditNoteNumber?: string | null
  supplierCreditNoteDate?: string | null
  supplierCreditNoteAmount?: number | null
  source?: string | null
  gmailMessageId?: string | null
  messageLink?: string | null
  creditInvoiceId?: string | null
  matchedBy?: string | null
  openedByCredit?: boolean
}

// How a closed return got its credit note (matching, 31.10.2026 — demo).
function closedHow(r: ReturnEntry): string | null {
  if (r.state !== 'credited') return null
  if (r.openedByCredit) return 'נפתחה מהזיכוי'
  if (r.matchedBy === 'auto') return 'נצמדה אוטומטית'
  if (r.matchedBy === 'manual') return 'צורפה ידנית'
  return null
}

export interface FormState {
  supplierId: string
  dateIso: string
  amountStr: string
  reason: string
  detail: string
  originalInvoiceId: string
  employeeId: string
  status: ReturnStatus
}

// A return's state is `r.state` — ממתינה לזיכוי / זוכתה / נדחתה, from
// `returnState` in lib/matching.ts, the one derivation every screen and the
// server share (owner, 28.11.2026). The stored `status` column decides nothing.

// TWO VIEWS split by SOURCE (spec/01-PRD.md §6). Prefer the explicit `source` column;
// when it's missing/null, derive from the email-ingest markers (arrived credit notes
// carry a gmail id / message link). Anything else is treated as a manual entry.
function returnSource(r: ReturnEntry): 'manual' | 'email' {
  if (r.source === 'email' || r.source === 'manual') return r.source
  return (r.gmailMessageId || r.messageLink) ? 'email' : 'manual'
}

// The linked credit-note document URL for a matched (closed) return, if any.
function creditNoteDocUrl(r: ReturnEntry): string | null {
  return r.driveFileLink || null
}

// RETURN ↔ CREDIT-NOTE MATCHING (spec/06-RULES.md §2a): a credit note matches a
// manual return with the SAME supplier and the SAME amount. This is the read-side
// of the rule — it finds the manual return a given arrived credit note belongs to.
// ⚠️ The actual auto-match WRITE (flip status → closed + link the two docs) runs in
// the ingest/hadas-api backend on credit-note arrival — verify after backend deploy.
function matchReturnForCreditNote(cn: ReturnEntry, all: ReturnEntry[]): ReturnEntry | null {
  const cnAmount = cn.supplierCreditNoteAmount ?? cn.amount
  if (!cnAmount) return null
  return all.find(r =>
    returnSource(r) === 'manual' &&
    r.supplierId === cn.supplierId &&
    Math.abs(r.amount) === Math.abs(cnAmount),
  ) ?? null
}

function fmtILS(n: number | null | undefined) {
  return '₪' + (n ?? 0).toLocaleString('he-IL')
}


export function emptyForm(): FormState {
  return {
    supplierId: '',
    dateIso: new Date().toISOString().slice(0, 10),
    amountStr: '',
    reason: '',
    detail: '',
    originalInvoiceId: '',
    employeeId: '',
    status: RETURN_AWAITING_STATUS,
  }
}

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

const inputBase: React.CSSProperties = {
  width: '100%',
  padding: '10px 14px',
  borderRadius: '12px',
  border: '2px solid var(--ds-border)',
  fontSize: '14px',
  color: 'var(--ds-text)',
  background: 'white',
  outline: 'none',
  direction: 'rtl',
}

const labelBase: React.CSSProperties = {
  display: 'block',
  fontSize: '13px',
  fontWeight: 600,
  color: 'var(--ds-text)',
  marginBottom: '6px',
  textAlign: 'right',
}

interface FormModalProps {
  form: FormState
  setForm: (f: FormState) => void
  isEdit: boolean
  onSave: () => void
  onClose: () => void
  suppliers: { id: string; name: string; status: string; balance: number }[]
  invoices: { id: string; supplierId: string; invoiceNumber?: string; amount?: number; date?: string }[]
  employees: Employee[]
  /** The save is in flight — the button is held. */
  saving?: boolean
  /** Why the last save failed; the form stays open with what was typed. */
  saveError?: string | null
  /** The edited return's state — with `onToggleReject`, offers "נדחתה" / "ביטול דחייה". */
  state?: ReturnState
  onToggleReject?: () => void
}

export function FormModal({ form, setForm, isEdit, onSave, onClose, suppliers, invoices, employees, saving = false, saveError = null, state, onToggleReject }: FormModalProps) {
  const hidePrices = useHidePrices()
  const supplierInvoices = invoices.filter(inv => inv.supplierId === form.supplierId)
  const selectedSupplier = suppliers.find(s => s.id === form.supplierId)
  // Tracking-only: no amount input; the matching credit note sets the amount later.
  const canSave = !!form.supplierId && !!form.reason.trim() && !!form.dateIso

  const focus = (e: React.FocusEvent<HTMLElement>) => ((e.target as HTMLElement & { style: CSSStyleDeclaration }).style.borderColor = 'var(--ds-cat-violet)')
  const blur  = (e: React.FocusEvent<HTMLElement>) => ((e.target as HTMLElement & { style: CSSStyleDeclaration }).style.borderColor = 'var(--ds-border)')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full"
        style={{ maxWidth: '560px', maxHeight: '90vh', direction: 'rtl', overflowY: 'auto' }}
      >
        {/* Header */}
        <div className="px-6 py-4 flex items-center justify-between border-b" style={{ borderColor: 'var(--ds-border)' }}>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors">
            <X className="w-5 h-5" />
          </button>
          <h2 className="text-lg font-bold text-gray-800">
            {isEdit ? 'עריכת חזרה' : 'הוסף חזרה חדשה'}
          </h2>
        </div>

        <div className="px-6 py-5 space-y-4">
          {/* Supplier */}
          <div>
            <label style={labelBase}>ספק *</label>
            <SearchableSelect
              value={form.supplierId}
              onChange={(v) => setForm({ ...form, supplierId: v, originalInvoiceId: '' })}
              placeholder="— בחר ספק —"
              options={suppliers.filter(s => s.status === 'פעיל').map(s => ({
                value: s.id,
                label: s.name,
                keywords: (s as { hp?: string }).hp,
              }))}
            />
            {selectedSupplier && !hidePrices && (
              <p className="text-right mt-1" style={{ fontSize: '12px', color: 'var(--ds-muted)' }}>
                יתרה נוכחית: {fmtILS(selectedSupplier.balance)}
              </p>
            )}
          </div>

          {/* Date only — returns are tracking-only (no amount at creation) */}
          <div>
            <label style={labelBase}>תאריך *</label>
            <DateField
              value={form.dateIso}
              onChange={(e) => setForm({ ...form, dateIso: e.target.value })}
              dir="ltr"
              style={inputBase}
              onFocus={focus as React.FocusEventHandler<HTMLInputElement>}
              onBlur={blur as React.FocusEventHandler<HTMLInputElement>}
            />
          </div>

          {/* Original invoice */}
          <div>
            <label style={labelBase}>חשבונית מקורית (אופציונלי)</label>
            <select
              value={form.originalInvoiceId}
              onChange={(e) => setForm({ ...form, originalInvoiceId: e.target.value })}
              style={inputBase}
              onFocus={focus as React.FocusEventHandler<HTMLSelectElement>}
              onBlur={blur as React.FocusEventHandler<HTMLSelectElement>}
            >
              <option value="">— ללא חשבונית מקורית —</option>
              {supplierInvoices.map(inv => (
                <option key={inv.id} value={inv.id}>
                  {/* By the number on the paper, never the row id. The amount only
                      for the owner — the same form serves the employee (05.11). */}
                  {inv.invoiceNumber ? `חשבונית ${inv.invoiceNumber}` : 'חשבונית ללא מספר'}{!hidePrices && inv.amount ? ` · ${fmtILS(inv.amount)}` : ''}{inv.date ? ` · ${inv.date}` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Reason */}
          <div>
            <label style={labelBase}>סיבה *</label>
            <textarea
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              placeholder="תאר את סיבת החזרה..."
              rows={2}
              style={{ ...inputBase, resize: 'vertical', minHeight: '60px' }}
              onFocus={focus as React.FocusEventHandler<HTMLTextAreaElement>}
              onBlur={blur as React.FocusEventHandler<HTMLTextAreaElement>}
            />
          </div>

          {/* Detail */}
          <div>
            <label style={labelBase}>פירוט</label>
            <textarea
              value={form.detail}
              onChange={(e) => setForm({ ...form, detail: e.target.value })}
              placeholder="פרטים נוספים: מצב הסחורה, כמות, הערות..."
              rows={2}
              style={{ ...inputBase, resize: 'vertical', minHeight: '60px' }}
              onFocus={focus as React.FocusEventHandler<HTMLTextAreaElement>}
              onBlur={blur as React.FocusEventHandler<HTMLTextAreaElement>}
            />
          </div>

          {/* Created by (no status field — a return is חדש until a credit note closes it) */}
          <div>
            <label style={labelBase}>נוצר על ידי</label>
            <select
              value={form.employeeId}
              onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
              style={inputBase}
              onFocus={focus as React.FocusEventHandler<HTMLSelectElement>}
              onBlur={blur as React.FocusEventHandler<HTMLSelectElement>}
            >
              <option value="">— בחר עובד —</option>
              {employees.filter(e => e.active).map(e => (
                <option key={e.id} value={e.id}>{e.name}</option>
              ))}
            </select>
          </div>

          {/* Tracking-only notice */}
          <div
            className="flex items-center gap-2 px-4 py-3 rounded-xl text-sm font-medium"
            style={{ background: 'var(--ds-cat-violet-bg)', color: 'var(--ds-cat-violet)', border: '1px solid var(--ds-cat-violet-line)' }}
          >
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            החזרה היא רישום מעקב בלבד — הסכום ייקבע כשתגיע חשבונית זיכוי תואמת.
          </div>
        </div>

        {saveError && (
          <div className="mx-6 mb-2 rounded-xl p-3 text-sm text-right" role="alert" style={{ background: 'var(--ds-tint-error)', color: 'var(--ds-st-error)', border: '1px solid var(--ds-tint-error-line)' }}>
            {saveError}
          </div>
        )}

        {/* Footer */}
        <div className="px-6 py-4 border-t flex items-center justify-between" style={{ borderColor: 'var(--ds-border)' }}>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={onClose}>
              ביטול
            </Button>
            {/* A credited return cannot be rejected — the credit is the fact. */}
            {isEdit && onToggleReject && state && state !== 'credited' && (
              <Button variant="outline" onClick={onToggleReject} disabled={saving}>
                {state === 'rejected' ? 'ביטול דחייה' : 'הספק דחה את החזרה'}
              </Button>
            )}
          </div>
          <Button variant="primary" onClick={onSave} disabled={!canSave || saving}>
            {isEdit ? 'שמור שינויים' : 'הוסף חזרה'}
          </Button>
        </div>
      </div>
    </div>
  )
}

interface ReturnsProps {
  // When set (e.g. via a return_amount_mismatch alert), the matching return's
  // edit modal is opened directly so the user lands on the single-entity view.
  initialEditId?: string
}

export default function Returns({ initialEditId }: ReturnsProps = {}) {
  const isTablet = useIsTablet()
  const { data: serverReturns, loading, error, create: createReturn, update: updateReturn, setRejected, attachCredit } = useReturns()
  const { data: suppliersData } = useSuppliers()
  const { data: invoicesData } = useInvoices()
  const { data: employees } = useEmployees()
  const [returns, setReturns] = useState<ReturnEntry[]>([])
  const [view, setView] = useState<'manual' | 'arrived'>('manual')
  // Credit-note document shown in the in-app preview modal (from the link button).
  const [creditDoc, setCreditDoc] = useState<string | null>(null)
  const [filterSupplier, setFilterSupplier] = useState('all')
  const [filterMonth, setFilterMonth] = useState('')
  const [filterStatus, setFilterStatus] = useState<'all' | ReturnState>('all')
  const [filterEmployee, setFilterEmployee] = useState('all')
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [editId, setEditId] = useState<string | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm())
  // The notes panel follows the return being written: the supplier on the form
  // is the one this screen is about, and `null` the rest of the time.
  useNotesTarget(showForm ? (form.supplierId || null) : null, suppliersData.find(sp => sp.id === form.supplierId)?.name ?? '')
  const [justSaved, setJustSaved] = useState<ReturnPDFData | null>(null)
  const [autoOpenedEditId, setAutoOpenedEditId] = useState<string | null>(null)
  // "צירוף ידני": the open return she is attaching a credit note to (demo).
  const [attachFor, setAttachFor] = useState<ReturnEntry | null>(null)
  const [attachBusy, setAttachBusy] = useState(false)
  const [attachErr, setAttachErr] = useState<string | null>(null)

  useEffect(() => {
    setReturns(serverReturns as ReturnEntry[])
  }, [serverReturns])

  // TWO VIEWS: (a) arrived credit notes (source=email), (b) manual entries (source=manual).
  const manualReturns  = returns.filter(r => returnSource(r) === 'manual')
  const arrivedReturns = [...returns.filter(r => returnSource(r) === 'email')]
    .sort((a, b) => (b.dateIso || '').localeCompare(a.dateIso || ''))

  const filtered = manualReturns
    .filter(r => {
      if (filterSupplier !== 'all' && r.supplierId !== filterSupplier) return false
      if (filterMonth && !r.dateIso.startsWith(filterMonth)) return false
      if (filterStatus !== 'all' && r.state !== filterStatus) return false
      if (filterEmployee !== 'all' && r.employeeId !== filterEmployee) return false
      return true
    })
    .sort((a, b) => (b.dateIso || '').localeCompare(a.dateIso || ''))

  const countOf = (st: ReturnState) => manualReturns.filter(r => r.state === st).length
  const countClosed   = countOf('credited')
  const countOpen     = countOf('awaiting')
  const countRejected = countOf('rejected')

  function openAdd() {
    setSaveError(null)
    setEditId(null)
    setForm(emptyForm())
    setShowForm(true)
  }

  function openEdit(id: string) {
    const r = returns.find(ret => ret.id === id)
    if (!r) return
    setSaveError(null)
    setEditId(id)
    setForm({
      supplierId: r.supplierId,
      dateIso: r.dateIso,
      amountStr: String(r.amount),
      reason: r.reason,
      detail: r.detail,
      originalInvoiceId: r.originalInvoiceId ?? '',
      employeeId: r.employeeId ?? '',
      status: r.status,
    })
    setShowForm(true)
  }

  // Auto-open the edit modal when arriving from a return_amount_mismatch alert.
  // Guards against reopening if the user closes the modal but the prop hasn't changed.
  useEffect(() => {
    if (!initialEditId) return
    if (returns.length === 0) return
    if (autoOpenedEditId === initialEditId) return
    if (!returns.find(r => r.id === initialEditId)) return
    openEdit(initialEditId)
    setAutoOpenedEditId(initialEditId)
  // openEdit closes over `returns` state; listing it is sufficient
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEditId, returns])

  async function handleSave() {
    // Tracking-only: amount is not required at creation (0 until a credit note sets it).
    const amount = Number(form.amountStr) || 0
    if (!form.supplierId || !form.reason.trim() || !form.dateIso) return

    const sup = suppliersData.find(s => s.id === form.supplierId)
    const supplierName = sup?.name ?? ''
    const emp = employees.find(e => e.id === form.employeeId)
    const createdByName = emp?.name ?? ''

    if (saving) return
    setSaving(true)
    setSaveError(null)
    // The form closes only once the write succeeded — closing first lost what
    // was typed whenever the server refused.
    const done = () => { setShowForm(false); setEditId(null) }
    const failed = (err: unknown) =>
      setSaveError(`החזרה לא נשמרה: ${err instanceof Error ? err.message : String(err)}`)

    if (editId) {
      const body = {
        supplierId: form.supplierId,
        supplier: supplierName,
        date: isoToDisplay(form.dateIso),
        dateIso: form.dateIso,
        amount,
        reason: form.reason,
        detail: form.detail,
        originalInvoiceId: form.originalInvoiceId || null,
        status: form.status,
        employeeId: form.employeeId || null,
        createdBy: createdByName,
      }
      try {
        await updateReturn(editId, body)
        done()
      } catch (err) {
        failed(err)
      } finally {
        setSaving(false)
      }
    } else {
      const entry = {
        date: isoToDisplay(form.dateIso),
        dateIso: form.dateIso,
        supplierId: form.supplierId,
        supplier: supplierName,
        amount,
        reason: form.reason,
        detail: form.detail,
        originalInvoiceId: form.originalInvoiceId || null,
        status: form.status,
        employeeId: form.employeeId || null,
        createdBy: createdByName,
      }
      const pdfSnapshot: ReturnPDFData = {
        id: '—',
        date: isoToDisplay(form.dateIso),
        dateIso: form.dateIso,
        status: RETURN_STATE_LABEL.awaiting,
        amount,
        reason: form.reason,
        detail: form.detail,
        originalInvoiceId: form.originalInvoiceId || null,
        createdBy: createdByName,
        supplierName,
        supplierHp: (sup as Record<string, string> | undefined)?.hp,
        supplierContact: sup?.contact,
        supplierPhone: sup?.phone,
      }
      try {
        await createReturn(entry)
        done()
        setJustSaved(pdfSnapshot)
        setTimeout(() => setJustSaved(null), 9000)
      } catch (err) {
        failed(err)
      } finally {
        setSaving(false)
      }
    }
  }

  const hasFilter = filterSupplier !== 'all' || filterMonth !== '' || filterStatus !== 'all' || filterEmployee !== 'all'

  // "How it closed" instead of a status badge (05.11: no status labels outside
  // customer orders), and a credit-note cell that says the credit is ALSO a
  // negative invoice.
  const COL = isTablet
    ? '95px 1fr 100px 1.5fr 190px 105px 130px'
    : '95px 1fr 110px 1.6fr 210px 110px 130px 110px 88px'
  const MIN_W = isTablet ? '800px' : '1150px'

  // Credit notes are negative invoices; the ones of a supplier no return holds yet.
  const takenCredits = new Set(returns.map(r => r.creditInvoiceId).filter(Boolean) as string[])
  const creditsFor = (supplierId: string) => invoicesData.filter(i =>
    i.supplierId === supplierId && (Number(i.amount) || 0) < 0 && !i.isDuplicate && !takenCredits.has(i.id))
  async function doAttach(invoiceId: string) {
    if (!attachFor) return
    setAttachBusy(true)
    setAttachErr(null)
    try {
      await attachCredit(attachFor.id, invoiceId)
      setAttachFor(null)
    } catch (e) {
      setAttachErr(e instanceof Error ? e.message : 'הצירוף נכשל')
    } finally {
      setAttachBusy(false)
    }
  }

  if (loading && returns.length === 0) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2" style={{ borderColor: 'var(--ds-action)' }} />
      </div>
    )
  }

  return (
    <div className="space-y-6" dir="rtl">
      {error && (
        <div className="rounded-xl p-3 text-sm text-right" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' }}>
          לא ניתן לטעון נתונים מהשרת — מוצגים נתוני ברירת מחדל
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="text-right">
          <p className="text-sm mt-0.5 font-semibold" style={{ color: 'var(--ds-text)' }}>
            האזור הזה לתיעוד בלבד — לא נכנס ליתרה ולא למע״מ. הזיכוי נספר פעם אחת, כחשבונית במינוס.
          </p>
        </div>
        <Button variant="primary" onClick={openAdd}>
          <Plus className="w-4 h-4" />
          הוסף חזרה
        </Button>
      </div>

      {/* Stats (manual entries) */}
      <SummaryCards items={[
        { label: 'סה"כ חזרות', value: manualReturns.length, Icon: RotateCcw, tone: 'brand' },
        { label: RETURN_STATE_LABEL.awaiting, value: countOpen, Icon: Clock, tone: 'blue' },
        { label: RETURN_STATE_LABEL.credited, value: countClosed, Icon: CheckCircle2, tone: 'green' },
        { label: RETURN_STATE_LABEL.rejected, value: countRejected, Icon: X, tone: 'neutral' },
      ]} />

      {/* v2 (29.11.2026): the view tabs and everything under them in ONE white
          surface. The tabs are the v2 underline tabs (same two, same labels); the
          filter card inside loses its own frame (.ds-flatten). */}
      <div style={listSurface} className="ds-flatten">
      {/* View tabs — (b) manual entries · (a) arrived credit notes */}
      <div className="flex items-end gap-1" style={{ padding: '4px 20px 0', borderBottom: '1px solid var(--ds-border)' }}>
        {([
          { key: 'manual' as const,  label: `יצירה ידנית · ${manualReturns.length}` },
          { key: 'arrived' as const, label: `מסמכים שהגיעו · ${arrivedReturns.length}` },
        ]).map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setView(key)}
            className="transition-all"
            style={{
              minHeight: '44px', padding: '0 14px', fontSize: '14px', border: 'none',
              fontWeight: view === key ? 700 : 500, background: 'transparent', cursor: 'pointer', fontFamily: 'inherit',
              color:      view === key ? 'var(--ds-action)' : 'var(--ds-text-2)',
              borderBottom: `2px solid ${view === key ? 'var(--ds-action)' : 'transparent'}`,
              marginBottom: '-1px',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Post-create download banner */}
      {justSaved && (
        <div
          className="flex items-center justify-between rounded-2xl px-5 py-3"
          style={{ background: 'var(--ds-tint-done)', border: '1px solid var(--ds-tint-done-line)' }}
        >
          <button onClick={() => setJustSaved(null)} style={{ color: 'var(--ds-text-2)', background: 'none', border: 'none', cursor: 'pointer', display: 'flex' }}>
            <X className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-3">
            <button
              onClick={() => printReturnPDF(justSaved)}
              className="flex items-center gap-1.5 rounded-xl font-bold text-white transition-all"
              style={{ padding: '6px 14px', background: 'var(--brand-primary)', fontSize: '13px', border: 'none', cursor: 'pointer' }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-primary-dark)')}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-primary)')}
            >
              <Download className="w-3.5 h-3.5" />
              הורד מסמך
            </button>
            <span className="font-semibold" style={{ fontSize: '14px', color: 'var(--ds-st-done)' }}>חזרה נוצרה בהצלחה</span>
            <CheckCircle2 className="w-5 h-5" style={{ color: 'var(--ds-st-done)' }} />
          </div>
        </div>
      )}

      {view === 'manual' && (
      <>
      <div className="flex gap-1.5 flex-wrap" style={{ padding: '14px 20px 0' }}>
          {([['all', 'הכול'], ['awaiting', RETURN_STATE_LABEL.awaiting], ['credited', RETURN_STATE_LABEL.credited], ['rejected', RETURN_STATE_LABEL.rejected]] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setFilterStatus(k)}
              className="text-sm rounded-full px-4"
              style={filterStatus === k
                ? { background: 'var(--ds-action)', color: 'white', border: '1px solid var(--ds-action)', minHeight: 44 }
                : { background: 'white', color: 'var(--ds-text)', border: '1px solid var(--ds-border)', minHeight: 44 }}>
              {l} · {k === 'all' ? manualReturns.length : countOf(k)}
            </button>
          ))}
      </div>
      {/* Filters */}
      <div className="bg-white rounded-2xl shadow-sm border p-4" style={{ borderColor: 'var(--ds-border)' }}>
        {/* auto-FIT, not auto-fill: fill keeps empty tracks at the end of the row,
            which on a tablet left the fourth filter alone on a second line beside a
            gap. fit collapses the empties and the four share the width. */}
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
          <div>
            <p className="text-right mb-1.5 text-xs font-semibold text-gray-500">ספק</p>
            <SearchableSelect
              value={filterSupplier}
              onChange={setFilterSupplier}
              placeholder="כל הספקים"
              allowClear
              clearValue="all"
              options={suppliersData.map(s => ({
                value: s.id,
                label: s.name,
                keywords: (s as { hp?: string }).hp,
              }))}
              style={{ height: '40px', fontSize: '14px' }}
            />
          </div>

          <div>
            <p className="text-right mb-1.5 text-xs font-semibold text-gray-500">חודש</p>
            <input
              type="month"
              value={filterMonth}
              onChange={(e) => setFilterMonth(e.target.value)}
              style={{ width: '100%', height: '40px', padding: '0 12px', borderRadius: '10px', border: '1px solid var(--ds-border)', fontSize: '14px', background: 'white', direction: 'ltr', cursor: 'pointer', outline: 'none' }}
            />
          </div>


          <div>
            <p className="text-right mb-1.5 text-xs font-semibold text-gray-500">עובד</p>
            <select
              value={filterEmployee}
              onChange={(e) => setFilterEmployee(e.target.value)}
              style={{ width: '100%', height: '40px', padding: '0 12px', borderRadius: '10px', border: '1px solid var(--ds-border)', fontSize: '14px', background: 'white', direction: 'rtl', color: 'var(--ds-text)', cursor: 'pointer', outline: 'none' }}
            >
              <option value="all">כל העובדים</option>
              {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </div>

          {hasFilter && (
            <div className="flex items-end">
              <button
                onClick={() => { setFilterSupplier('all'); setFilterMonth(''); setFilterStatus('all'); setFilterEmployee('all') }}
                className="flex items-center gap-1.5 px-3 rounded-xl text-sm font-semibold border transition-colors"
                style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text-2)', height: '40px' }}
                onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-th-bg)')}
                onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
              >
                <X className="w-3.5 h-3.5" />
                נקה
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      <div style={tableInSurface}>
        <SectionHeader
          className="px-5 py-4 border-b"
          style={{ borderColor: 'var(--ds-border)' }}
          action={<span className="text-sm text-gray-400">{filtered.length} רשומות</span>}
          title={<h2 className="font-bold text-gray-800">רשימת חזרות</h2>}
        />

        <div style={{ overflowX: 'auto' }}>
          <div
            className="grid"
            style={{ ...tableHeadRow, display: 'grid', gridTemplateColumns: COL, minWidth: MIN_W }}
          >
            <span style={tableHeadCell}>תאריך</span>
            <span style={tableHeadCell}>ספק</span>
            <span style={tableHeadCell}>סכום</span>
            <span style={tableHeadCell}>סיבה</span>
            <span style={tableHeadCell}>תעודת זיכוי מספק</span>
            <span style={tableHeadCell}>סכום זיכוי</span>
            <span style={tableHeadCell}>מצב</span>
            {!isTablet && <span style={tableHeadCell}>נוצר ע"י</span>}
            {!isTablet && <span className="text-center" style={tableHeadCell}>פעולות</span>}
          </div>

          {filtered.length === 0 ? (
            <div className="py-16 text-center">
              <RotateCcw className="w-10 h-10 mx-auto mb-3" style={{ color: 'var(--ds-border)' }} />
              <p className="text-gray-400 text-sm">לא נמצאו חזרות</p>
            </div>
          ) : (
            filtered.map((r, index) => (
              <div
                key={r.id}
                className="grid items-center transition-colors cursor-pointer"
                style={{ ...tableRow(index === 0), display: 'grid', gridTemplateColumns: COL, minWidth: MIN_W }}
                onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = TABLE_HOVER)}
                onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'transparent')}
                onClick={() => openEdit(r.id)}
              >
                <span className="text-sm text-gray-500">{r.date}</span>
                <span className="text-sm font-semibold text-gray-800">{r.supplier}</span>
                <span className="text-sm font-bold" style={{ color: 'var(--ds-cat-violet)' }}>{fmtILS(r.amount)}</span>
                <span className="text-sm text-gray-600 truncate" title={r.reason} style={{ paddingLeft: '8px' }}>{r.reason}</span>
                {r.state === 'credited' && r.supplierCreditNoteNumber ? (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); const u = creditNoteDocUrl(r); if (u) setCreditDoc(u) }}
                    className="inline-flex items-center gap-1 text-xs font-semibold rounded-lg text-right"
                    style={{ color: 'var(--ds-st-done)', background: 'var(--ds-tint-done)', border: '1px solid var(--ds-tint-done-line)', padding: '4px 8px', minHeight: 32 }}
                    title="חשבונית הזיכוי — רשומה גם ברשימת החשבוניות, בסכום שלילי"
                  >
                    <Link2 className="w-3.5 h-3.5 flex-shrink-0" />
                    {r.supplierCreditNoteNumber} · נרשם גם כחשבונית <bdi dir="ltr" style={{ whiteSpace: 'nowrap' }}>-{fmtILS(Math.abs(r.supplierCreditNoteAmount ?? r.amount))}</bdi>
                  </button>
                ) : r.state === 'awaiting' ? (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setAttachErr(null); setAttachFor(r) }}
                    className="inline-flex items-center gap-1 text-xs font-bold rounded-lg"
                    style={{ color: 'var(--brand-primary)', background: 'white', border: '1px solid var(--ds-border)', padding: '0 10px', minHeight: 44 }}
                  >
                    <Link2 className="w-3.5 h-3.5 flex-shrink-0" />
                    צירוף ידני
                  </button>
                ) : r.state === 'credited' && creditNoteDocUrl(r) ? (
                  <button
                    onClick={(e) => { e.stopPropagation(); setCreditDoc(creditNoteDocUrl(r)) }}
                    className="inline-flex items-center gap-1 text-xs font-semibold rounded-lg"
                    style={{ color: 'var(--ds-st-done)', background: 'var(--ds-tint-done)', border: '1px solid var(--ds-tint-done-line)', padding: '4px 8px' }}
                    title={r.supplierCreditNoteNumber ? `חשבונית זיכוי ${r.supplierCreditNoteNumber}` : 'חשבונית זיכוי מקושרת'}
                  >
                    <Link2 className="w-3.5 h-3.5 flex-shrink-0" />
                    קישור לחשבונית זיכוי
                  </button>
                ) : r.supplierCreditNoteNumber ? (
                  <span
                    className="inline-flex items-center gap-1 text-xs font-mono font-semibold"
                    style={{ color: 'var(--ds-st-done)' }}
                    title={r.supplierCreditNoteDate ? `הונפק ${isoToDisplay(r.supplierCreditNoteDate)}` : undefined}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                    {r.supplierCreditNoteNumber}
                  </span>
                ) : (
                  <span className="text-xs font-medium" style={{ color: 'var(--ds-muted)' }}>—</span>
                )}
                <span className="text-sm font-bold" style={{ color: r.supplierCreditNoteAmount != null ? 'var(--ds-st-done)' : 'var(--ds-border)' }}>
                  {r.supplierCreditNoteAmount != null ? fmtILS(r.supplierCreditNoteAmount) : '—'}
                </span>
                <span className="text-xs font-semibold flex flex-col" style={{ color: r.state === 'credited' ? 'var(--ds-st-done)' : r.state === 'rejected' ? 'var(--ds-text-2)' : 'var(--ds-st-open)' }}>
                  <span>{RETURN_STATE_LABEL[r.state]}</span>
                  {closedHow(r) && <span className="font-medium" style={{ color: 'var(--ds-text-2)' }}>{closedHow(r)}</span>}
                </span>
                {!isTablet && <span className="text-sm text-gray-500">{r.createdBy}</span>}
                {!isTablet && (
                  <div
                    className="flex items-center justify-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {r.driveFileLink && <PdfPreviewButton url={r.driveFileLink} title="תצוגה מקדימה של זיכוי הספק" />}
                    <button
                      onClick={() => openEdit(r.id)}
                      className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors"
                      style={{ background: 'var(--ds-active-bg)', color: 'var(--ds-muted)' }}
                      title="עריכה"
                      onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-action)')}
                      onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-muted)')}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => {
                        const sup = suppliersData.find(s => s.id === r.supplierId)
                        printReturnPDF({
                          id: r.id,
                          date: r.date,
                          dateIso: r.dateIso,
                          status: RETURN_STATE_LABEL[r.state],
                          amount: r.amount,
                          reason: r.reason,
                          detail: r.detail,
                          originalInvoiceId: r.originalInvoiceId,
                          createdBy: r.createdBy,
                          supplierName: r.supplier,
                          supplierHp: (sup as Record<string, string> | undefined)?.hp,
                          supplierContact: sup?.contact,
                          supplierPhone: sup?.phone,
                        })
                      }}
                      className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors"
                      style={{ background: 'var(--brand-active-bg)', color: 'var(--ds-muted)' }}
                      title="הורד מסמך"
                      onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--brand-primary)')}
                      onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-muted)')}
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
      </>
      )}

      {/* Arrived documents view — credit notes received by email (source=email) */}
      {view === 'arrived' && (
        <div>
          <SectionHeader
            className="px-5 py-4 border-b"
            style={{ borderColor: 'var(--ds-border)' }}
            action={<span className="text-sm text-gray-400">{arrivedReturns.length} מסמכים</span>}
            title={<h2 className="font-bold text-gray-800">מסמכים שהגיעו במייל</h2>}
          />
          <div style={{ overflowX: 'auto' }}>
            <div
              className="grid"
              style={{ ...tableHeadRow, display: 'grid', gridTemplateColumns: '110px 1fr 130px 120px 150px 90px', minWidth: '720px' }}
            >
              <span style={tableHeadCell}>תאריך</span>
              <span style={tableHeadCell}>ספק</span>
              <span style={tableHeadCell}>מס׳ זיכוי</span>
              <span style={tableHeadCell}>סכום</span>
              <span style={tableHeadCell}>התאמה להחזרה</span>
              <span className="text-center" style={tableHeadCell}>מסמך</span>
            </div>

            {arrivedReturns.length === 0 ? (
              <div className="py-16 text-center">
                <Mail className="w-10 h-10 mx-auto mb-3" style={{ color: 'var(--ds-border)' }} />
                <p className="text-gray-400 text-sm">לא התקבלו מסמכי זיכוי במייל</p>
              </div>
            ) : (
              arrivedReturns.map((r, index) => {
                const matchedReturn = matchReturnForCreditNote(r, returns)
                return (
                <div
                  key={r.id}
                  className="grid items-center transition-colors"
                  style={{ ...tableRow(index === 0), display: 'grid', gridTemplateColumns: '110px 1fr 130px 120px 150px 90px', minWidth: '720px' }}
                  onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = TABLE_HOVER)}
                  onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'transparent')}
                >
                  <span className="text-sm text-gray-500">{r.date}</span>
                  <span className="text-sm font-semibold text-gray-800">{r.supplier}</span>
                  <span className="text-xs font-mono font-semibold" style={{ color: 'var(--ds-st-done)' }}>
                    {r.supplierCreditNoteNumber || '—'}
                  </span>
                  <span className="text-sm font-bold" style={{ color: 'var(--ds-cat-violet)' }}>
                    {r.supplierCreditNoteAmount != null ? fmtILS(r.supplierCreditNoteAmount) : (r.amount ? fmtILS(r.amount) : '—')}
                  </span>
                  {/* Read-side of the matching rule; the auto-link WRITE is backend (see helper). */}
                  {matchedReturn ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ds-st-done)' }}>
                      <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                      תואם · {matchedReturn.supplier}
                    </span>
                  ) : (
                    <span className="text-xs font-medium" style={{ color: 'var(--ds-muted)' }}>ללא החזרה תואמת</span>
                  )}
                  <div className="flex items-center justify-center">
                    {r.driveFileLink
                      ? <PdfPreviewButton url={r.driveFileLink} title="תצוגה מקדימה של חשבונית הזיכוי" />
                      : <span className="text-xs text-gray-300">—</span>}
                  </div>
                </div>
                )
              })
            )}
          </div>
        </div>
      )}
      </div>

      {showForm && (
        <FormModal
          form={form}
          setForm={setForm}
          isEdit={editId !== null}
          onSave={handleSave}
          onClose={() => { setShowForm(false); setEditId(null); setSaveError(null) }}
          suppliers={suppliersData}
          invoices={invoicesData}
          employees={employees}
          saving={saving}
          saveError={saveError}
          state={editId ? returns.find(r => r.id === editId)?.state : undefined}
          onToggleReject={editId ? async () => {
            const r = returns.find(x => x.id === editId)
            if (!r || saving) return
            setSaving(true)
            setSaveError(null)
            try {
              await setRejected(r.id, r.state !== 'rejected')
              setShowForm(false); setEditId(null)
            } catch (err) {
              setSaveError(`הסטטוס לא נשמר: ${err instanceof Error ? err.message : String(err)}`)
            } finally {
              setSaving(false)
            }
          } : undefined}
        />
      )}

      {/* "צירוף ידני" — pick one of this supplier's credit notes (demo). */}
      {attachFor && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: 'rgba(17,24,39,.45)' }}
          onClick={() => setAttachFor(null)}>
          <div className="bg-white rounded-2xl w-full p-5 flex flex-col gap-3" dir="rtl" style={{ maxWidth: 520, maxHeight: '85vh', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-extrabold">צירוף זיכוי — {attachFor.supplier}</h2>
            <p className="text-sm text-gray-500">
              החזרה מ-{attachFor.date} על {fmtILS(attachFor.amount)}. חשבוניות הזיכוי של הספק שעוד לא צורפו להחזרה:
            </p>
            {creditsFor(attachFor.supplierId).length === 0 && (
              <p className="text-sm text-gray-400">אין לספק הזה חשבוניות זיכוי פנויות. כשתגיע אחת, היא תיצמד לבד אם הסכום זהה.</p>
            )}
            {creditsFor(attachFor.supplierId).map(c => (
              <div key={c.id} className="flex items-center justify-between gap-3 rounded-xl border p-3" style={{ borderColor: 'var(--ds-border)' }}>
                <div className="text-sm">
                  <b>{c.invoiceNumber || c.id}</b> · {c.date} · <bdi dir="ltr">-{fmtILS(Math.abs(Number(c.amount) || 0))}</bdi>
                  {Math.abs(Number(c.amount) || 0) !== Math.abs(attachFor.amount) && (
                    <div className="text-xs" style={{ color: 'var(--ds-st-wait)' }}>סכום שונה מההחזרה</div>
                  )}
                </div>
                <Button size="sm" style={{ minHeight: 44 }} disabled={attachBusy} onClick={() => void doAttach(c.id)}>צירוף</Button>
              </div>
            ))}
            {attachErr && <p className="text-sm" style={{ color: 'var(--ds-st-error)' }}>{attachErr}</p>}
            <div className="flex justify-start"><Button variant="ghost" style={{ minHeight: 44 }} onClick={() => setAttachFor(null)}>ביטול</Button></div>
          </div>
        </div>
      )}

      {/* Linked credit-note document — opened in the app's in-page preview modal */}
      {creditDoc && (
        <PdfPreviewModal url={creditDoc} onClose={() => setCreditDoc(null)} />
      )}
    </div>
  )
}
