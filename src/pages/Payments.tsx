import { useState, useEffect, useRef, useMemo } from 'react'
import { useShowMore } from '../hooks/useShowMore'
import { saveOrShareFile } from '../lib/native'
import { Plus, Search, Pencil, X, RotateCcw, CreditCard, LayoutList, Table2, Download, Trash2, Wallet, CalendarDays, Clock, AlertTriangle } from 'lucide-react'
import { SearchableSelect } from '../components/SearchableSelect'
import { SummaryCards } from '../components/ui/SummaryCards'
import { FilterTabs } from '../components/ui/FilterTabs'
import { useSuppliers } from '../hooks/useSuppliers'
import { usePayments as usePaymentsData, type TwinPayment } from '../hooks/usePayments'
import { tableHeadRow, tableHeadCell, tableRow, tableInSurface, listSurface } from '../components/ui/tableStyles'
import { Button } from '../components/ui/Button'
import { loadBizboxTemplate } from '../lib/bizboxTemplate'
import { writeRowsIntoTemplate } from '../lib/bizboxWrite'
import { useNotesTarget } from '../lib/notesTargetContext'
import { DateField } from '../components/ui/form'
import { PaymentInvoicesCell } from '../components/shared/PaidMark'
import { usePaidMarks } from '../hooks/usePaidMarks'
import { useInvoices } from '../hooks/useInvoices'

// ─── types ───────────────────────────────────────────────────────────────────

type PaymentType = string
// A payment has no status but "בוטל" (owner, 28.11.2026): paid = the payment
// order was given, even before the value date. 'pending' survives only in old
// stored rows and is read exactly like 'paid'.
type PaymentStatus = 'paid' | 'pending' | 'cancelled'

interface Payment {
  id: string
  /** FK to the supplier card. usePayments already maps it; this local type simply
   *  never declared it. Notes attach by id, never by the display name. */
  supplier_id: string
  supplier: string
  amount: number
  type: PaymentType
  date: string        // YYYY-MM-DD
  ref: string
  valueDate: string | null
  notes: string
  status: PaymentStatus
  bizboxExportedAt: string | null
  createdAt: string | null
}

interface FormState {
  supplier: string
  amount: string
  type: string
  date: string
  ref: string
  valueDate: string
  notes: string
}

interface EditForm {
  supplier: string
  amount: string
  type: string
  date: string
  ref: string
  valueDate: string
  notes: string
}

interface Toast {
  id: number
  msg: string
  type: 'success' | 'warning' | 'error'
}

interface BizboxIssue {
  payment: Payment
  missing: string[]
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function todayStr() {
  return new Date().toISOString().slice(0, 10)
}

function daysFromToday(dateStr: string): number {
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  const target = new Date(dateStr)
  target.setHours(0, 0, 0, 0)
  return Math.round((target.getTime() - now.getTime()) / 86_400_000)
}

function fmtILS(n: number | null | undefined) {
  return '₪' + (n ?? 0).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtDate(d: string | null) {
  if (!d) return '—'
  const [y, m, dd] = d.split('-')
  return `${dd}/${m}/${y}`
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

function useIsMobile() {
  const [v, setV] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640)
  useEffect(() => {
    const h = () => setV(window.innerWidth < 640)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  return v
}

// ─── constants ────────────────────────────────────────────────────────────────

const BIZBOX_TYPES = [
  "צ'ק",
  'עמלה',
  'סליקה',
  'מזומן',
  'כרטיס אשראי',
  'הרשאה לחיוב חשבון',
  'העברה בנקאית',
  'הלוואה',
  'אחר',
] as const

const LEGACY_TYPE_MAP: Record<string, string> = {
  transfer: 'העברה בנקאית',
  check:    "צ'ק",
  cash:     'מזומן',
  credit:   'כרטיס אשראי',
  'העברה':  'העברה בנקאית',
  'אשראי':  'כרטיס אשראי',
}

function normalizeBizboxType(type: string): string {
  if ((BIZBOX_TYPES as readonly string[]).includes(type)) return type
  return LEGACY_TYPE_MAP[type] ?? 'אחר'
}

// Bizibox stores imported text in a legacy Hebrew code page with no gershayim,
// geresh or typographic quotes, and turns each one into "?" — so "בע״מ" arrived
// as "בע?מ". The xlsx itself is UTF-8 and fine; it is the import that narrows
// it. Fold those characters to their plain ASCII look-alikes before writing.
function bizboxSafeText(s: string): string {
  return s
    .replace(/[\u05F4\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
    .replace(/[\u05F3\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u2010-\u2015\u05BE]/g, '-')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .replace(/\u2026/g, '...')
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
}

const TYPE_EMOJI: Record<string, string> = {
  "צ'ק":                    '📄',
  'עמלה':                   '💸',
  'סליקה':                  '🔄',
  'מזומן':                  '💵',
  'כרטיס אשראי':            '💳',
  'הרשאה לחיוב חשבון':      '📋',
  'העברה בנקאית':           '🏦',
  'הלוואה':                 '💰',
  'אחר':                    '📌',
}

const TYPE_COLORS: Record<string, { bg: string; color: string; accent: string }> = {
  "צ'ק":                    { bg: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)', accent: 'var(--ds-st-wait-dot)' },
  'עמלה':                   { bg: 'var(--ds-cat-pink-bg)', color: 'var(--ds-cat-pink)', accent: 'var(--ds-cat-pink)' },
  'סליקה':                  { bg: 'var(--ds-cat-indigo-bg)', color: 'var(--ds-cat-indigo)', accent: 'var(--ds-cat-indigo)' },
  'מזומן':                  { bg: 'var(--ds-tint-done)', color: 'var(--ds-st-done)', accent: 'var(--ds-st-done-dot)' },
  'כרטיס אשראי':            { bg: 'var(--ds-cat-violet-bg)', color: 'var(--ds-cat-violet)', accent: 'var(--ds-cat-violet)' },
  'הרשאה לחיוב חשבון':      { bg: 'var(--ds-cat-orange-bg)', color: 'var(--ds-st-wait)', accent: 'var(--ds-st-wait-dot)' },
  'העברה בנקאית':           { bg: 'var(--ds-tint-open)', color: 'var(--ds-st-open)', accent: 'var(--ds-st-open)' },
  'הלוואה':                 { bg: 'var(--ds-cat-rose-bg)', color: 'var(--ds-cat-rose)', accent: 'var(--ds-cat-rose)' },
  'אחר':                    { bg: 'var(--ds-th-bg)', color: 'var(--ds-text)', accent: 'var(--ds-th-text)' },
}

const EMPTY_FORM: FormState = {
  supplier: '',
  amount: '',
  type: '',
  date: todayStr(),
  ref: '',
  valueDate: '',
  notes: '',
}

// ─── sub-components ───────────────────────────────────────────────────────────

const UNKNOWN_TYPE = { bg: 'var(--ds-th-bg)', color: 'var(--ds-text)', accent: 'var(--ds-th-text)' }

function TypeBadge({ type }: { type: string }) {
  const c = TYPE_COLORS[type] ?? { bg: 'var(--ds-th-bg)', color: 'var(--ds-text)', accent: 'var(--ds-th-text)' }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-lg font-bold"
      style={{ background: c.bg, color: c.color, fontSize: '12px', padding: '3px 9px' }}
    >
      {TYPE_EMOJI[type] ?? '📌'} {type}
    </span>
  )
}

// Informational only — does NOT change status. Shown when a payment has already
// been exported to BizBox (bizbox_exported_at is set).
function BizboxBadge() {
  return (
    <span
      className="inline-flex items-center rounded-lg font-semibold"
      style={{ background: 'var(--ds-tint-open)', color: 'var(--ds-st-open)', fontSize: '11px', padding: '3px 8px', whiteSpace: 'nowrap' }}
      title="התשלום כבר יוצא לביזבוקס"
    >
      ✓ עבר לביזבוקס
    </span>
  )
}

// ─── SupplierSelect ───────────────────────────────────────────────────────────

function SupplierSelect({
  value,
  onChange,
  suppliers,
  onAddNew,
  fieldStyle,
  labelStyle,
  required = false,
}: {
  value: string
  onChange: (v: string) => void
  suppliers: string[]
  onAddNew: (name: string) => void
  fieldStyle: React.CSSProperties
  labelStyle: React.CSSProperties
  required?: boolean
}) {
  return (
    <div>
      <label style={labelStyle}>
        ספק{required && <span style={{ color: 'var(--ds-st-error)' }}> *</span>}
      </label>
      <SearchableSelect
        value={value}
        onChange={onChange}
        placeholder="— בחר ספק —"
        options={suppliers.map(s => ({ value: s, label: s }))}
        onAddNew={name => { onAddNew(name); onChange(name) }}
        addNewLabel={q => `הוסף ספק חדש "${q}"`}
        style={fieldStyle}
      />
    </div>
  )
}

// ─── component ────────────────────────────────────────────────────────────────

interface PaymentsProps {
  initialSupplier?: string
  /** Open this payment's row on arrival — how a collected note in the supplier
   *  notes panel gets back to the payment it was written on. */
  initialPaymentId?: string
  /** Closing the payment that was opened on arrival goes back to where she came
   *  from (the supplier's ledger), not to the payments list (28.11 MON-05). */
  onCloseInitial?: () => void
}

export default function Payments({ initialSupplier, initialPaymentId, onCloseInitial }: PaymentsProps = {}) {
  const isTablet = useIsTablet()
  const isMobile = useIsMobile()
  const { data: serverSuppliers, loading: suppliersLoading } = useSuppliers()
  const { data: serverPayments, loading: paymentsLoading, create: createPayment, update: updatePaymentApi, cancel: cancelPaymentApi, remove: deletePaymentApi, markBizboxExported } = usePaymentsData()
  const toastIdRef = useRef(0)
  // Which invoices each payment paid — and "שייכי לחשבונית" from here (17.11).
  const paidMarks = usePaidMarks()
  const { data: allInvoices } = useInvoices()
  const linkCell = (id: string, compact = false) => (
    <PaymentInvoicesCell payment={paidMarks.payments.find(x => String(x.id) === String(id))}
      invoices={allInvoices} marks={paidMarks} compact={compact} />
  )

  const [payments, setPayments] = useState<Payment[]>([])
  const [activeTab, setActiveTab] = useState<'all' | 'future'>('all')
  const [showForm, setShowForm] = useState(true)

  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  // The duplicate-payment question, with the payload that raised it.
  const [twin, setTwin] = useState<
    { payload: Parameters<typeof createPayment>[0]; existing: TwinPayment | null } | null
  >(null)

  const [fltSupplier, setFltSupplier] = useState(initialSupplier ?? '')
  const [fltType, setFltType] = useState('')
  const [fltMonth, setFltMonth] = useState('')
  const [fltStatus, setFltStatus] = useState('')

  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table')
  const [allSuppliers, setAllSuppliers] = useState<string[]>([])

  useEffect(() => {
    setPayments(serverPayments as Payment[])
  }, [serverPayments])

  useEffect(() => {
    setAllSuppliers(serverSuppliers.map(s => s.name))
  }, [serverSuppliers])

  function handleAddSupplier(name: string) {
    setAllSuppliers(prev => prev.includes(name) ? prev : [...prev, name])
  }

  // ── BizBox export state ───────────────────────────────────────────────────
  const [showBizbox, setShowBizbox] = useState(false)
  const [showBizboxValidation, setShowBizboxValidation] = useState(false)
  const [bizboxIssues, setBizboxIssues] = useState<BizboxIssue[]>([])
  const [highlightedBadIds, setHighlightedBadIds] = useState<Set<string>>(new Set())
  // אופציונלי: סינון לפי תאריך הוספת התשלום (created_at) בתוך השורות שטרם יוצאו
  const [bizboxUseRange, setBizboxUseRange] = useState(false)
  const [bizboxFrom, setBizboxFrom] = useState('')
  const [bizboxTo, setBizboxTo] = useState('')

  // כל תשלום מיוצא פעם אחת בלבד: רק שורות שטרם נשלחו לביזבוקס ולא בוטלו (זו ברירת
  // המחדל בלחיצה על "הורד" — כל מה שהצטבר מאז הייצוא האחרון). הסינון לפי טווח תאריכים
  // (אופציונלי) מצמצם בתוך הקבוצה הזו לפי תאריך מתן ההוראה (payment_date) — אותו שדה
  // שהטבלה מציגה כ"תאריך מתן הוראה", כך שהטווח שהמשתמשת רואה תואם למה שמיוצא בפועל.
  // ההכללה לעולם אינה לפי value_date — צ'ק דחוי שהוזן היום ייכלל בייצוא של היום.
  const bizboxRows = payments.filter(p => {
    if (p.status === 'cancelled' || p.bizboxExportedAt) return false
    if (bizboxUseRange && bizboxFrom && bizboxTo) {
      const orderDate = p.date || ''   // payment_date — the "order date" the table shows
      if (!orderDate || orderDate < bizboxFrom || orderDate > bizboxTo) return false
    }
    return true
  })

  function openBizbox() {
    setBizboxUseRange(false)
    setBizboxFrom('')
    setBizboxTo('')
    setShowBizbox(true)
  }

  function getMissingFields(p: Payment): string[] {
    const missing: string[] = []
    if (!p.type)              missing.push('סוג_תשלום')
    if (!p.date)              missing.push('תאריך')
    // אסמכתא היא אופציונלית לייצוא לביזיבוקס — העברות בנקאיות ותשלומים אחרים
    // מיוצאים ללא אסמכתא. עמודת האסמכתא נכתבת ריקה במקרה כזה (ראה doExportBizbox).
    if (!p.amount || p.amount <= 0) missing.push('סכום')
    if (!p.supplier?.trim())  missing.push('תיאור')
    return missing
  }

  function exportBizbox() {
    const rows = bizboxRows

    const issues: BizboxIssue[] = rows
      .map(p => ({ payment: p, missing: getMissingFields(p) }))
      .filter(x => x.missing.length > 0)

    if (issues.length > 0) {
      setBizboxIssues(issues)
      setShowBizboxValidation(true)
      return
    }

    doExportBizbox(rows)
  }

  async function doExportBizbox(rows: Payment[]) {
    if (rows.length === 0) return
    const fileName = `bizbox_${todayStr()}.xlsx`
    try {
      // Fill Bizibox's OWN template instead of building a look-alike workbook.
      // A from-scratch file carried none of the template's metadata and Bizibox
      // rejected rows from it — the same rows pasted into a fresh Bizibox
      // template imported fine. Prefers an uploaded template (Settings) over the
      // bundled copy, so a Bizibox revision needs no deploy. See lib/bizboxTemplate.
      const { bytes, headerRow, headers, source } = await loadBizboxTemplate()
      const F = String.fromCharCode;
      const HMON = [
        F(1497,1504,1493,1488,1512),
        F(1508,1489,1512,1493,1488,1512),
        F(1502,1512,1509),
        F(1488,1508,1512,1497,1500),
        F(1502,1488,1497),
        F(1497,1493,1504,1497),
        F(1497,1493,1500,1497),
        F(1488,1493,1490,1493,1505,1496),
        F(1505,1508,1496,1502,1489,1512),
        F(1488,1493,1511,1496,1493,1489,1512),
        F(1504,1493,1489,1502,1489,1512),
        F(1491,1510,1502,1489,1512)
      ];
      const payMonth = (d: string | null) => { if (!d) return ""; const m = parseInt(d.split("-")[1], 10); return HMON[m-1] || ""; };

      // Write BY HEADER NAME, in whatever order the template declares. If Bizibox
      // reorders or renames a column in a future template, the upload alone fixes
      // the export — positional writing would silently put values in wrong columns.
      const COLUMN_BUILDERS: Record<string, (p: Payment) => string | number> = {
        'סוג_פעולה': p => ((Number(p.amount) || 0) < 0 ? 'הכנסה' : 'הוצאה'),
        'סוג_תשלום': p => normalizeBizboxType(p.type),
        'תאריך':     p => fmtDate(p.valueDate || p.date),
        'אסמכתא':    p => p.ref ?? '',
        'סכום':      p => Math.abs(Number(p.amount) || 0),
        'תיאור':     p => [p.supplier ?? '', payMonth(p.date), p.notes ?? ''].filter(Boolean).join(' '),
      }
      const unknown = headers.filter(h => h && !(h in COLUMN_BUILDERS))
      if (unknown.length) {
        // A column we have no value for is left EMPTY rather than guessed at, and
        // the manager is told — an unnoticed new required column is exactly how a
        // silent import failure starts.
        console.warn('[bizbox] template has columns the export does not fill:', unknown)
      }

      // Bizibox accepts ONLY the literal strings "הוצאה" / "הכנסה" in the
      // סוג_פעולה column. Other values (e.g. "חיוב"/"זיכוי"/"חובה"/"זכות")
      // trigger "שורה מספר X חזר פירוט הוצאה הכנסה" on import.
      //
      // Bizibox has separate חובה/זכות columns internally and the action chooses
      // which column receives the amount — so the סכום column must always be a
      // POSITIVE magnitude. Refunds are detected via a negative p.amount, flipped
      // to income, and written as |amount|.
      const cellRows = rows.map(p =>
        headers.map(h => {
          const v = COLUMN_BUILDERS[h] ? COLUMN_BUILDERS[h](p) : ''
          return typeof v === 'string' ? bizboxSafeText(v) : v
        })
      )

      // Rows are injected into the template's own bytes — see lib/bizboxWrite for
      // why the workbook is never re-serialised.
      const blob = await writeRowsIntoTemplate(bytes, cellRows, headerRow + 1)
      console.log(`[bizbox] wrote ${rows.length} rows into the ${source} template`,
        { headers, firstDataRow: headerRow + 1 })

      // חותמים קודם ב-DB; רק אם הצליח — מורידים את הקובץ.
      // (הסדר ההפוך היה מסכן כפילויות בביזבוקס אם החתימה נכשלת אחרי ההורדה)
      await markBizboxExported(rows.map(p => p.id))

      // Browser: the same download as always. Tablet: the WebView ignores a
      // blob download, so the file is written and offered through Android's
      // share sheet — which is how it reaches Drive, Gmail or a PC from here.
      await saveOrShareFile(fileName, blob)
      setShowBizbox(false)
      setShowBizboxValidation(false)
      showToast(`✅ ${fileName} הורד (${rows.length} תשלומים)`)
    } catch (err: unknown) {
      console.error('Bizibox export failed:', err)
      showToast(`❌ שגיאה בייצוא: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const [editId, setEditId] = useState<string | null>(null)

  // This screen has no "selected supplier" — only a free-text name filter — so a
  // note written here belongs to the supplier of the OPEN payment row. With no
  // row open the panel hides itself rather than guess.
  const openPayment = editId ? payments.find(p => p.id === editId) : undefined
  useNotesTarget(openPayment?.supplier_id, openPayment?.supplier)
  const [editForm, setEditForm] = useState<EditForm | null>(null)
  // The edit is in flight — the dialog stays open until the server answers.
  const [editSaving, setEditSaving] = useState(false)

  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const [toasts, setToasts] = useState<Toast[]>([])

  // ── derived ──────────────────────────────────────────────────────────────

  // Memoized (29.11.2026): every keystroke in the filters and every refresh tick
  // re-filtered and re-sorted the whole payments table, four times over.
  const filtered = useMemo(() => payments
    .filter((p) => {
      if (fltSupplier && !p.supplier.toLowerCase().includes(fltSupplier.toLowerCase())) return false
      if (fltType && p.type !== fltType) return false
      if (fltMonth && !p.date.startsWith(fltMonth)) return false
      if (fltStatus === 'cancelled' && p.status !== 'cancelled') return false
      if (fltStatus === 'active' && p.status === 'cancelled') return false
      return true
    })
    // Sort by the order/creation date (payment_date), NEWEST on top; blanks last.
    // Future value_date rows are NOT excluded — they appear ordered by when the
    // payment instruction was given.
    .sort((a, b) => {
      const da = a.date || '', db = b.date || ''
      if (!da && !db) return 0
      if (!da) return 1
      if (!db) return -1
      return db.localeCompare(da)
    }), [payments, fltSupplier, fltType, fltMonth, fltStatus])

  // "הצג עוד 100": rendering is paged; totals and counts above still see every row.
  const pager = useShowMore(`${fltSupplier}|${fltType}|${fltMonth}|${fltStatus}`)
  const pageRows = pager.apply(filtered)

  const { futurePayments, futureTotal, activeTotal, monthOptions } = useMemo(() => {
    const future = payments
      .filter((p) => p.status !== 'cancelled' && p.valueDate && daysFromToday(p.valueDate) > 0)
      .sort((a, b) => new Date(a.valueDate!).getTime() - new Date(b.valueDate!).getTime())
    return {
      futurePayments: future,
      futureTotal: future.reduce((s, p) => s + (Number(p.amount) || 0), 0),
      activeTotal: payments
        .filter((p) => p.status !== 'cancelled')
        .reduce((s, p) => s + (Number(p.amount) || 0), 0),
      monthOptions: [...new Set(payments.map((p) => (p.date || '').slice(0, 7)).filter(Boolean))].sort().reverse(),
    }
  }, [payments])

  // Value date now applies to every payment method: the field is always shown,
  // and on save a blank value date defaults to the payment date (see submit),
  // so both date columns are always populated — identical unless post-dated.

  // ── handlers ─────────────────────────────────────────────────────────────

  function showToast(msg: string, type: Toast['type'] = 'success') {
    const id = ++toastIdRef.current
    setToasts((prev) => [...prev, { id, msg, type }])
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3000)
  }

  async function handleAddSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!form.type) return
    // Blank value date defaults to the payment date, so every payment carries
    // both dates. A future value date is still a paid payment (28.11.2026).
    const valueDate = form.valueDate || form.date
    const status: PaymentStatus = 'paid'
    const payload = {
      supplier_id: '',
      supplier: form.supplier.trim(),
      amount: parseFloat(form.amount),
      type: form.type,
      date: form.date,
      ref: form.ref.trim(),
      valueDate,
      notes: form.notes.trim(),
      status,
    }
    try {
      const res = await createPayment(payload)
      // The server found an identical payment and wrote nothing. Hold the payload
      // so answering "כן, זה תשלום נוסף" resumes the same save rather than making
      // her retype it.
      if (res?.needsChoice) {
        setTwin({ payload, existing: res.duplicate ?? null })
        return
      }
      setForm({ ...EMPTY_FORM, date: todayStr() })
      showToast('✅ תשלום נוסף בהצלחה')
    } catch {
      // hook sets error state
    }
  }

  /** Answer the duplicate question: save anyway, with the same payload. */
  async function confirmTwin() {
    if (!twin) return
    const { payload } = twin
    setTwin(null)
    try {
      await createPayment({ ...payload, force: true })
      setForm({ ...EMPTY_FORM, date: todayStr() })
      showToast('✅ תשלום נוסף בהצלחה')
    } catch {
      // hook sets error state
    }
  }

  function openEdit(id: string) {
    const p = payments.find((x) => x.id === id)
    if (!p) return
    setEditId(id)
    setEditForm({
      supplier: p.supplier,
      amount: String(p.amount),
      type: p.type,
      date: p.date,
      ref: p.ref,
      valueDate: p.valueDate ?? '',
      notes: p.notes,
    })
  }

  function closeEdit() {
    setEditId(null)
    setEditForm(null)
  }
  /** Close the open payment; the one she arrived with returns to where she was. */
  function leaveEdit() {
    const wasInitial = !!initialPaymentId && editId === initialPaymentId
    closeEdit()
    if (wasInitial) onCloseInitial?.()
  }

  // Arriving with a payment to open. The rows load asynchronously, so this waits
  // for the one asked for and opens it once: without the ref, closing the row
  // while still on this screen would immediately reopen it.
  const autoOpenedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!initialPaymentId || autoOpenedRef.current === initialPaymentId) return
    if (!payments.some((p) => p.id === initialPaymentId)) return
    autoOpenedRef.current = initialPaymentId
    // Opening a row IS setting state, and it has to happen once the rows land —
    // there is no render-time value to derive it from. Guarded by the ref above,
    // so it runs exactly once and cannot cascade.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    openEdit(initialPaymentId)
    // openEdit is a stable function declaration in this component; listing it
    // would re-run the effect on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPaymentId, payments])

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault()
    if (!editId || !editForm) return
    if (editSaving) return
    const savedId = editId
    const savedForm = editForm
    setEditSaving(true)
    try {
      await updatePaymentApi(savedId, {
        supplier: savedForm.supplier.trim(), amount: parseFloat(savedForm.amount),
        type: savedForm.type, date: savedForm.date, ref: savedForm.ref.trim(),
        valueDate: savedForm.valueDate || savedForm.date,
        notes: savedForm.notes.trim(),
      })
      // Closed only once it is saved — closing first threw away what she typed
      // whenever the write failed.
      leaveEdit()
      showToast('💾 תשלום עודכן בהצלחה')
    } catch (err) {
      showToast(`❌ התשלום לא עודכן: ${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setEditSaving(false)
    }
  }

  async function doCancel() {
    if (!confirmId) return
    const savedConfirmId = confirmId
    setConfirmId(null)
    try {
      await cancelPaymentApi(savedConfirmId)
      showToast('🚫 תשלום בוטל', 'warning')
    } catch {
      // hook sets error state
    }
  }

  async function doDelete() {
    if (!confirmDeleteId) return
    const savedId = confirmDeleteId
    setConfirmDeleteId(null)
    try {
      await deletePaymentApi(savedId)
      showToast('🗑️ התשלום נמחק', 'warning')
    } catch {
      // hook sets error state
    }
  }

  // Restoring is a WRITE. It used to change only the local list and announce
  // success — the next refresh brought the cancelled row straight back.
  async function handleRestore(id: string) {
    const p = payments.find((x) => x.id === id)
    if (!p) return
    try {
      await updatePaymentApi(id, { status: 'paid' })
      showToast('↩️ תשלום שוחזר')
    } catch (err) {
      showToast(`❌ התשלום לא שוחזר: ${err instanceof Error ? err.message : String(err)}`, 'error')
    }
  }

  // ── shared style helpers ─────────────────────────────────────────────────

  const inputStyle: React.CSSProperties = {
    border: '1.5px solid var(--ds-border)',
    borderRadius: '10px',
    padding: isTablet ? '11px 14px' : '9px 12px',
    fontSize: isTablet ? '16px' : '14px',
    background: 'white',
    color: 'var(--ds-text)',
    width: '100%',
    direction: 'rtl',
    outline: 'none',
    minHeight: isTablet ? '48px' : '40px',
    fontFamily: 'inherit',
  }

  const labelStyle: React.CSSProperties = {
    fontSize: '12px',
    fontWeight: 600,
    color: 'var(--ds-text-2)',
    marginBottom: '5px',
    display: 'block',
  }

  // ── days-chip helper ──────────────────────────────────────────────────────

  function DaysChip({ days }: { days: number }) {
    const label =
      days === 0 ? 'היום' : days === 1 ? 'מחר' : `${days} ימים`
    // Neutral at every distance (owner, 05.11 §33: no red payment marks). The
    // count of days is the information; the colour was an alarm nobody asked for.
    const style: React.CSSProperties = { background: 'var(--ds-tag-bg)', color: 'var(--ds-text)' }
    return (
      <span
        className="rounded-xl font-bold whitespace-nowrap text-center"
        style={{ ...style, fontSize: '13px', padding: '5px 12px' }}
      >
        {label}
      </span>
    )
  }

  // ── render: payment card row ──────────────────────────────────────────────

  function PaymentRow({ p }: { p: Payment }) {
    // An unknown type (or צ׳ק spelled with a geresh) must not take the screen down.
    const tc = TYPE_COLORS[p.type] ?? TYPE_COLORS[p.type?.replace('׳', "'")] ?? UNKNOWN_TYPE
    const isCancelled = p.status === 'cancelled'
    const isFutureValue = p.valueDate && daysFromToday(p.valueDate) > 0
    const isBad = highlightedBadIds.has(p.id)

    return (
      <div
        className="bg-white rounded-2xl shadow-sm border transition-all cursor-pointer"
        style={{
          borderColor: isBad ? 'var(--ds-st-error-dot)' : 'var(--ds-border)',
          borderRight: `4px solid ${isBad ? 'var(--ds-st-error-dot)' : tc.accent}`,
          background: isBad ? 'var(--ds-tint-error)' : 'white',
          opacity: isCancelled ? 0.55 : 1,
        }}
        onClick={() => openEdit(p.id)}
        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.boxShadow = '0 4px 14px rgba(16,17,21,.08)')}
        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.boxShadow = '')}
      >
        <div className="p-4" style={{ direction: 'rtl' }}>
          {/* Row 1 — icon · supplier + date/ref · amount */}
          <div className="flex items-center gap-3">
            <div
              className="rounded-xl flex items-center justify-center flex-shrink-0"
              style={{ background: tc.bg, width: '44px', height: '44px', fontSize: '20px' }}
            >
              {TYPE_EMOJI[p.type]}
            </div>
            <div className="flex-1 min-w-0 text-right">
              <p className="font-bold text-gray-800 truncate" style={{ fontSize: '15px' }}>{p.supplier}</p>
              <p className="text-gray-400 truncate" style={{ fontSize: '12px', marginTop: '2px' }}>
                {fmtDate(p.date)}{p.ref ? ` · 🔖 ${p.ref}` : ''}
              </p>
            </div>
            <p className="font-black text-gray-900 flex-shrink-0" style={{ fontSize: '18px' }}>
              {fmtILS(p.amount)}
            </p>
          </div>

          {/* Row 2 — badges */}
          <div className="flex items-center gap-2 flex-wrap justify-end" style={{ marginTop: '12px' }}>
            {isFutureValue && (
              <span className="rounded-lg font-medium" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)', fontSize: '11px', padding: '3px 9px' }}>
                📅 ערך {fmtDate(p.valueDate)}
              </span>
            )}
            {p.bizboxExportedAt && <BizboxBadge />}
            <TypeBadge type={p.type} />
            {p.notes && (
              <span className="text-gray-400 truncate" style={{ fontSize: '12px', maxWidth: '200px' }}>{p.notes}</span>
            )}
          </div>

          <div style={{ marginTop: '8px' }}>{linkCell(p.id)}</div>

          {/* Actions — pill buttons (stop bubbling so they don't open edit) */}
          <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: '12px' }} onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => openEdit(p.id)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80"
              style={{ background: 'var(--brand-active-bg)', color: 'var(--brand-primary)' }}
            >
              <Pencil className="w-3 h-3" />
              עריכה
            </button>
            {isCancelled ? (
              <button
                onClick={() => handleRestore(p.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80"
                style={{ background: 'var(--ds-tint-done-2)', color: 'var(--ds-st-done)' }}
              >
                <RotateCcw className="w-3 h-3" />
                שחזור
              </button>
            ) : (
              <button
                onClick={() => setConfirmId(p.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80"
                style={{ background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' }}
              >
                <X className="w-3 h-3" />
                ביטול
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  // ── render: future card ────────────────────────────────────────────────────

  function FutureRow({ p }: { p: Payment }) {
    const days = daysFromToday(p.valueDate!)
    const tc = TYPE_COLORS[p.type] ?? TYPE_COLORS[p.type?.replace('׳', "'")] ?? UNKNOWN_TYPE
    // The type's own accent, not an urgency colour (05.11 §33).
    const borderColor = tc.accent

    return (
      <div
        className="bg-white rounded-2xl shadow-sm border transition-all cursor-pointer"
        style={{ borderColor: 'var(--ds-border)', borderRight: `4px solid ${borderColor}` }}
        onClick={() => openEdit(p.id)}
        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.boxShadow = '0 4px 14px rgba(16,17,21,.08)')}
        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.boxShadow = '')}
      >
        <div className="p-4" style={{ direction: 'rtl' }}>
          {/* Row 1 — icon · supplier + payment date/ref · amount */}
          <div className="flex items-center gap-3">
            <div
              className="rounded-xl flex items-center justify-center flex-shrink-0"
              style={{ background: tc.bg, width: '44px', height: '44px', fontSize: '20px' }}
            >
              {TYPE_EMOJI[p.type]}
            </div>
            <div className="flex-1 min-w-0 text-right">
              <p className="font-bold text-gray-800 truncate" style={{ fontSize: '15px' }}>{p.supplier}</p>
              <p className="text-gray-400 truncate" style={{ fontSize: '12px', marginTop: '2px' }}>
                תשלום {fmtDate(p.date)}{p.ref ? ` · 🔖 ${p.ref}` : ''}
              </p>
            </div>
            <p className="font-black text-gray-900 flex-shrink-0" style={{ fontSize: '18px' }}>
              {fmtILS(p.amount)}
            </p>
          </div>

          {/* Row 2 — value-date chip · type · days-until chip */}
          <div className="flex items-center gap-2 flex-wrap justify-start" style={{ marginTop: '12px' }}>
            <span className="rounded-lg font-medium" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)', fontSize: '11px', padding: '3px 9px' }}>
              📅 ערך {fmtDate(p.valueDate)}
            </span>
            <TypeBadge type={p.type} />
            <DaysChip days={days} />
          </div>
        </div>
      </div>
    )
  }

  // ── future groups ─────────────────────────────────────────────────────────

  const urgentList = futurePayments.filter((p) => daysFromToday(p.valueDate!) <= 7)
  const soonList = futurePayments.filter((p) => {
    const d = daysFromToday(p.valueDate!)
    return d > 7 && d <= 30
  })
  const laterList = futurePayments.filter((p) => daysFromToday(p.valueDate!) > 30)

  // ─────────────────────────────────────────────────────────────────────────
  // JSX
  // ─────────────────────────────────────────────────────────────────────────

  if ((paymentsLoading || suppliersLoading) && payments.length === 0) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2" style={{ borderColor: 'var(--ds-action)' }} />
      </div>
    )
  }

  return (
    <div className="space-y-5" style={{ direction: 'rtl' }}>

      {/* ── Page header ─────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-4">
        <div className="text-right">
          <h1 className="font-black text-gray-800" style={{ fontSize: isTablet ? '24px' : '22px' }}>
            תשלומים
          </h1>
          <p className="text-gray-400 mt-0.5" style={{ fontSize: isTablet ? '15px' : '13px' }}>
            {payments.length} תשלומים במערכת
          </p>
        </div>
        <Button onClick={openBizbox} variant="primary" className="flex-shrink-0">
          <Download size={15} />
          ייצא לביזיבוקס
        </Button>
      </div>

      {/* ── Summary tiles (shared SummaryCards — the app-wide reference) ──── */}
      <SummaryCards
        items={[
          { label: 'סה"כ פעיל',       value: fmtILS(activeTotal),           Icon: Wallet,       tone: 'blue' },
          { label: 'עתידי',           value: fmtILS(futureTotal),           Icon: CalendarDays, tone: 'yellow' },
          { label: 'תשלומים עתידיים', value: String(futurePayments.length), Icon: Clock,        tone: 'brand' },
        ]}
      />

      {/* ── Tabs ──────────────────────────────────────────────────────────── */}
      {/* The segmented pill control is gone: it was the last place in the system
          still using a raised white chip on a grey tray, which reads as a button
          you press rather than a view you are in. FilterTabs is the same row the
          goods, invoice, supplier and alert screens use — text with a rule under
          it that thickens on the one in use. */}
      {/* v2 (29.11.2026): the tabs and everything under them — the add form, the
          filters, the list — are ONE white surface. The cards inside it keep
          their order and words and lose their own frames (.ds-flatten). */}
      <div style={listSurface} className="ds-flatten">
      <div style={{ padding: '4px 20px 0' }}>
      <FilterTabs
        tabs={[
          { key: 'all',    label: 'כל התשלומים' },
          { key: 'future', label: 'תשלומים עתידיים', count: futurePayments.length },
        ]}
        value={activeTab}
        onChange={setActiveTab}
      />
      </div>

      {/* ── TAB: ALL ─────────────────────────────────────────────────────── */}
      {activeTab === 'all' && (
        <>
          {/* Add form card */}
          <div
            className="bg-white rounded-2xl shadow-sm border overflow-hidden"
            style={{ borderColor: 'var(--ds-border)' }}
          >
            <div
              className="flex items-center justify-between px-5 py-3 border-b"
              style={{ borderColor: 'var(--ds-active-bg)', background: 'var(--ds-th-bg)', direction: 'rtl' }}
            >
              {/* RIGHT (RTL start): title cluster */}
              <div className="flex items-center gap-2 font-bold text-gray-700">
                הוספת תשלום חדש
                <Plus className="w-4 h-4" style={{ color: 'var(--brand-primary-dark)' }} />
              </div>
              {/* LEFT (RTL end): show/hide toggle */}
              <button
                className="text-sm font-medium rounded-lg px-3 py-1.5 transition-colors"
                style={{ color: 'var(--brand-primary-dark)', background: 'var(--ds-active-bg)' }}
                onClick={() => setShowForm((v) => !v)}
              >
                {showForm ? 'הסתר' : 'הצג'}
              </button>
            </div>

            {showForm && (
              <form onSubmit={handleAddSubmit} className="p-5">
                <div
                  className="grid gap-4"
                  style={{
                    gridTemplateColumns: isTablet
                      ? 'repeat(2, 1fr)'
                      : 'repeat(3, 1fr)',
                  }}
                >
                  {/* Supplier */}
                  <SupplierSelect
                    value={form.supplier}
                    onChange={v => setForm(f => ({ ...f, supplier: v }))}
                    suppliers={allSuppliers}
                    onAddNew={handleAddSupplier}
                    fieldStyle={inputStyle}
                    labelStyle={labelStyle}
                    required
                  />

                  {/* Amount */}
                  <div>
                    <label style={labelStyle}>
                      סכום (₪) <span style={{ color: 'var(--ds-st-error)' }}>*</span>
                    </label>
                    <input
                      style={inputStyle}
                      type="number"
                      placeholder="0.00"
                      min="0.01"
                      step="0.01"
                      value={form.amount}
                      onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                      required
                      onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                      onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                    />
                  </div>

                  {/* Type */}
                  <div>
                    <label style={labelStyle}>
                      סוג תשלום <span style={{ color: 'var(--ds-st-error)' }}>*</span>
                    </label>
                    <select
                      style={inputStyle}
                      value={form.type}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          type: e.target.value as PaymentType | '',
                        }))
                      }
                      required
                      onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                      onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                    >
                      <option value="">— בחר סוג —</option>
                      {BIZBOX_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>

                  {/* Date */}
                  <div>
                    <label style={labelStyle}>
                      תאריך תשלום <span style={{ color: 'var(--ds-st-error)' }}>*</span>
                    </label>
                    <DateField
                      style={inputStyle}
                      value={form.date}
                      onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
                      required
                      onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                      onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                    />
                  </div>

                  {/* Ref */}
                  <div>
                    <label style={labelStyle}>אסמכתא / מס' מסמך</label>
                    <input
                      style={inputStyle}
                      type="text"
                      placeholder="מס' צ'ק / אסמכתא..."
                      value={form.ref}
                      onChange={(e) => setForm((f) => ({ ...f, ref: e.target.value }))}
                      onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                      onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                    />
                  </div>

                  {/* Value date — shown for every type; optional. Blank defaults to
                      the payment date on save; enter a future date for post-dated. */}
                  <div>
                    <label style={labelStyle}>תאריך ערך</label>
                    <DateField
                      style={inputStyle}
                      value={form.valueDate}
                      onChange={(e) => setForm((f) => ({ ...f, valueDate: e.target.value }))}
                      onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                      onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                    />
                  </div>

                  {/* Notes */}
                  <div style={{ gridColumn: '1 / -1' }}>
                    <label style={labelStyle}>הערות</label>
                    <input
                      style={inputStyle}
                      type="text"
                      placeholder="הערות נוספות..."
                      value={form.notes}
                      onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                      onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                      onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                    />
                  </div>
                </div>

                <div className="flex gap-3 mt-5">
                  <Button type="submit" variant="primary" className="flex items-center gap-2">
                    <Plus className="w-4 h-4" />
                    שמור תשלום
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setForm({ ...EMPTY_FORM, date: todayStr() })}
                  >
                    נקה
                  </Button>
                </div>
              </form>
            )}
          </div>

          {/* Filters card */}
          <div
            className="bg-white rounded-2xl shadow-sm border"
            style={{ borderColor: 'var(--ds-border)' }}
          >
            <div
              className="flex items-center justify-end px-5 py-3 border-b gap-2 font-bold text-gray-700"
              style={{ borderColor: 'var(--ds-active-bg)', background: 'var(--ds-th-bg)' }}
            >
              סינון
              <Search className="w-4 h-4 text-gray-400" />
            </div>
            <div
              className="p-4 flex gap-3 flex-wrap"
              style={{ alignItems: 'flex-end' }}
            >
              {/* Supplier search */}
              <div className="flex flex-col gap-1" style={{ flex: '1 1 150px' }}>
                <label style={labelStyle}>ספק</label>
                <div
                  className="flex items-center gap-2 bg-white rounded-xl border px-3"
                  style={{
                    borderColor: 'var(--ds-border)',
                    minHeight: isTablet ? '44px' : '38px',
                  }}
                >
                  <Search className="w-4 h-4 text-gray-300 flex-shrink-0" />
                  <input
                    type="text"
                    placeholder="חיפוש..."
                    value={fltSupplier}
                    onChange={(e) => setFltSupplier(e.target.value)}
                    className="flex-1 bg-transparent outline-none text-right text-gray-700"
                    style={{ fontSize: isTablet ? '15px' : '14px' }}
                  />
                </div>
              </div>

              {/* Type */}
              <div className="flex flex-col gap-1" style={{ flex: '1 1 120px' }}>
                <label style={labelStyle}>סוג</label>
                <select
                  style={{ ...inputStyle, minHeight: isTablet ? '44px' : '38px' }}
                  value={fltType}
                  onChange={(e) => setFltType(e.target.value)}
                  onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                  onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                >
                  <option value="">הכל</option>
                  {BIZBOX_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>

              {/* Month */}
              <div className="flex flex-col gap-1" style={{ flex: '1 1 140px' }}>
                <label style={labelStyle}>חודש</label>
                <select
                  style={{ ...inputStyle, minHeight: isTablet ? '44px' : '38px' }}
                  value={fltMonth}
                  onChange={(e) => setFltMonth(e.target.value)}
                  onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                  onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                >
                  <option value="">כל החודשים</option>
                  {monthOptions.map((m) => {
                    const [y, mo] = m.split('-')
                    const label = new Date(
                      parseInt(y),
                      parseInt(mo) - 1
                    ).toLocaleDateString('he-IL', { year: 'numeric', month: 'long' })
                    return (
                      <option key={m} value={m}>
                        {label}
                      </option>
                    )
                  })}
                </select>
              </div>

              {/* Status */}
              <div className="flex flex-col gap-1" style={{ flex: '1 1 120px' }}>
                <label style={labelStyle}>הצגה</label>
                <select
                  style={{ ...inputStyle, minHeight: isTablet ? '44px' : '38px' }}
                  value={fltStatus}
                  onChange={(e) => setFltStatus(e.target.value)}
                  onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                  onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                >
                  <option value="">הכל</option>
                  <option value="active">בלי מבוטלים</option>
                  <option value="cancelled">בוטל</option>
                </select>
              </div>

              {(fltSupplier || fltType || fltMonth || fltStatus) && (
                <button
                  className="rounded-xl font-medium transition-all flex-shrink-0"
                  style={{
                    border: '1.5px solid var(--ds-border)',
                    background: 'white',
                    color: 'var(--ds-text-2)',
                    padding: '0 14px',
                    minHeight: isTablet ? '44px' : '38px',
                    fontSize: '13px',
                    alignSelf: 'flex-end',
                  }}
                  onClick={() => {
                    setFltSupplier('')
                    setFltType('')
                    setFltMonth('')
                    setFltStatus('')
                  }}
                  onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-th-bg)')}
                  onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
                >
                  נקה סינון
                </button>
              )}
            </div>
          </div>

          {/* View toggle + count */}
          <div className="flex items-center justify-between" style={{ padding: '12px 20px' }}>
            <div
              style={{
                display: 'flex', gap: '3px', background: 'var(--ds-tag-bg)',
                borderRadius: '10px', padding: '3px',
              }}
            >
              <button
                onClick={() => setViewMode('table')}
                style={{
                  display: 'flex', alignItems: 'center', gap: '5px',
                  padding: '7px 13px', borderRadius: '8px', fontSize: '13px',
                  fontWeight: 600, border: 'none', cursor: 'pointer',
                  background: viewMode === 'table' ? 'white' : 'transparent',
                  color: viewMode === 'table' ? 'var(--brand-primary-dark)' : 'var(--ds-text-2)',
                  boxShadow: viewMode === 'table' ? '0 1px 3px rgba(0,0,0,.08)' : 'none',
                }}
              >
                <Table2 className="w-4 h-4" />
                טבלה
              </button>
              <button
                onClick={() => setViewMode('cards')}
                style={{
                  display: 'flex', alignItems: 'center', gap: '5px',
                  padding: '7px 13px', borderRadius: '8px', fontSize: '13px',
                  fontWeight: 600, border: 'none', cursor: 'pointer',
                  background: viewMode === 'cards' ? 'white' : 'transparent',
                  color: viewMode === 'cards' ? 'var(--brand-primary-dark)' : 'var(--ds-text-2)',
                  boxShadow: viewMode === 'cards' ? '0 1px 3px rgba(0,0,0,.08)' : 'none',
                }}
              >
                <LayoutList className="w-4 h-4" />
                כרטיסיות
              </button>
            </div>
            <span style={{ fontSize: '13px', color: 'var(--ds-muted)' }}>
              {filtered.length} תשלומים
              {filtered.length !== payments.length && ` מתוך ${payments.length}`}
            </span>
          </div>

          {/* Payment list */}
          {filtered.length === 0 ? (
            <div
              className="bg-white rounded-2xl shadow-sm border flex flex-col items-center justify-center py-16"
              style={{ borderColor: 'var(--ds-border)' }}
            >
              <CreditCard className="w-12 h-12 mb-3" style={{ color: 'var(--ds-border)' }} />
              <p className="text-gray-400" style={{ fontSize: '16px' }}>
                לא נמצאו תשלומים
              </p>
            </div>
          ) : viewMode === 'table' ? (() => {
              const pCOL = isMobile
                ? '110px 110px 1fr 100px 80px 150px 80px 80px'
                : '120px 120px 1fr 110px 80px 100px 170px 80px 80px'
              const pMIN = isMobile ? '770px' : '1010px'
              const activeTotal = filtered.filter(p => p.status !== 'cancelled').reduce((s, p) => s + (Number(p.amount) || 0), 0)
              const activeCount = filtered.filter(p => p.status !== 'cancelled').length
              return (
                <div className="overflow-hidden" style={tableInSurface}>
                  <div style={{ overflowX: 'auto' }}>
                    {/* Column headers */}
                    <div
                      className="grid font-bold text-gray-500 border-b"
                      style={{
                        ...tableHeadRow,
                        display: 'grid',
                        gridTemplateColumns: pCOL, minWidth: pMIN,
                      }}
                    >
                      <span style={tableHeadCell}>תאריך מתן הוראה</span>
                      <span style={tableHeadCell}>תאריך ערך</span>
                      <span style={tableHeadCell}>ספק</span>
                      <span style={tableHeadCell}>סכום</span>
                      <span style={tableHeadCell}>סוג</span>
                      {!isMobile && <span style={tableHeadCell}>אסמכתא</span>}
                      <span style={tableHeadCell}>חשבונית</span>
                      <span style={tableHeadCell}>ייצוא</span>
                      <span className="text-center" style={tableHeadCell}>פעולות</span>
                    </div>

                    {/* Data rows — the first SHOW_STEP, then "הצג עוד" */}
                    {pageRows.visible.map((p, index) => {
                      const isCancelled = p.status === 'cancelled'
                      const isBad = highlightedBadIds.has(p.id)
                      const valueDays = p.valueDate ? daysFromToday(p.valueDate) : null
                      // Neutral (05.11 §33) — the chip below still says how soon.
                      const valueDateColor = 'var(--ds-text)'
                      return (
                        <div
                          key={p.id}
                          className="grid items-center"
                          style={{
                            ...tableRow(index === 0),
                            display: 'grid',
                            gridTemplateColumns: pCOL,
                            minWidth: pMIN,
                            alignItems: 'center',
                            minHeight: '56px',
                            cursor: 'pointer',
                            transition: 'background 0.1s',
                            opacity: isCancelled ? 0.6 : 1,
                            ...(isBad ? {
                              borderTop: index === 0 ? undefined : '1px solid var(--ds-tint-error-line)',
                              background: 'var(--ds-tint-error)',
                              outline: '2px solid var(--ds-st-error-dot)',
                              outlineOffset: '-2px',
                            } : {}),
                          }}
                          onMouseEnter={e => ((e.currentTarget as HTMLElement).style.background = isBad ? 'var(--ds-tint-error-2)' : 'var(--ds-th-bg)')}
                          onMouseLeave={e => ((e.currentTarget as HTMLElement).style.background = isBad ? 'var(--ds-tint-error)' : 'transparent')}
                          onClick={() => openEdit(p.id)}
                        >
                          {/* Order/creation date (payment_date) — the table is sorted by this. */}
                          <span style={{ whiteSpace: 'nowrap', fontSize: isTablet ? '14px' : '13px', color: 'var(--ds-text)' }}>
                            {p.date ? fmtDate(p.date) : <span style={{ color: 'var(--ds-border)' }}>—</span>}
                          </span>
                          {/* Value date (when money leaves the account). Falls back to the
                              payment date so the column is always populated; the urgency
                              chip only fires for a real future value date. */}
                          <span style={{ whiteSpace: 'nowrap' }}>
                            {(p.valueDate || p.date) ? (
                              <span style={{ color: valueDateColor, fontWeight: 400, fontSize: isTablet ? '14px' : '13px' }}>
                                {fmtDate(p.valueDate || p.date)}
                                {valueDays !== null && valueDays > 0 && valueDays <= 7 && (
                                  <span style={{ marginRight: '6px', fontSize: '11px', background: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)', padding: '1px 6px', borderRadius: '5px', fontWeight: 700 }}>
                                    {valueDays === 1 ? 'מחר' : `${valueDays}י׳`}
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span style={{ color: 'var(--ds-border)' }}>—</span>
                            )}
                          </span>
                          <span style={{ fontSize: isTablet ? '14px' : '13px', fontWeight: 700, color: 'var(--ds-text)' }}>{p.supplier}</span>
                          <span style={{ fontSize: isTablet ? '14px' : '13px', fontWeight: 800, color: 'var(--ds-text)', whiteSpace: 'nowrap' }}>
                            {fmtILS(p.amount)}
                          </span>
                          <span><TypeBadge type={p.type} /></span>
                          {!isMobile && (
                            <span style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>
                              {p.ref || <span style={{ color: 'var(--ds-border)' }}>—</span>}
                            </span>
                          )}
                          {linkCell(p.id, true)}
                          <span style={{ display: 'inline-flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' }}>
                            {p.bizboxExportedAt && <BizboxBadge />}
                          </span>
                          <div
                            style={{ display: 'flex', gap: '6px', justifyContent: 'center', alignItems: 'center' }}
                            onClick={e => e.stopPropagation()}
                          >
                            <button
                              style={{ background: 'var(--ds-active-bg)', border: 'none', borderRadius: '8px', width: '32px', height: '32px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ds-muted)' }}
                              onClick={() => openEdit(p.id)}
                              title="עריכה"
                              onMouseEnter={e => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-action)')}
                              onMouseLeave={e => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-muted)')}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            {isCancelled ? (
                              <button
                                style={{ background: 'var(--ds-tint-done)', border: 'none', borderRadius: '8px', width: '32px', height: '32px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ds-muted)' }}
                                onClick={() => handleRestore(p.id)}
                                title="שחזור"
                                onMouseEnter={e => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-st-done-dot)')}
                                onMouseLeave={e => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-muted)')}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                style={{ background: 'var(--ds-tint-error)', border: 'none', borderRadius: '8px', width: '32px', height: '32px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ds-muted)' }}
                                onClick={() => setConfirmId(p.id)}
                                title="ביטול"
                                onMouseEnter={e => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-st-error-dot)')}
                                onMouseLeave={e => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-muted)')}
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                    {pageRows.more}

                    {/* Summary row */}
                    <div
                      className="grid items-center"
                      style={{
                        gridTemplateColumns: pCOL, minWidth: pMIN,
                        borderTop: '2px solid var(--ds-border)', background: 'var(--ds-th-bg)',
                        padding: isTablet ? '13px 16px' : '11px 16px',
                        textAlign: 'right',
                      }}
                    >
                      <span style={{ gridColumn: 'span 2', fontWeight: 700, color: 'var(--ds-text-2)', fontSize: isTablet ? '14px' : '13px' }}>
                        סה"כ ({activeCount} פעילים)
                      </span>
                      <span style={{ fontWeight: 900, fontSize: isTablet ? '16px' : '14px', color: 'var(--brand-primary-dark)' }}>
                        {fmtILS(activeTotal)}
                      </span>
                      <span style={{ gridColumn: isMobile ? 'span 3' : 'span 4' }} />
                    </div>
                  </div>
                </div>
              )
            })() : (
            <div className="space-y-2.5" style={{ padding: '0 20px 16px' }}>
              {pageRows.visible.map((p) => (
                <PaymentRow key={p.id} p={p} />
              ))}
              {pageRows.more}
            </div>
          )}
        </>
      )}

      {/* ── TAB: FUTURE ──────────────────────────────────────────────────── */}
      {activeTab === 'future' && (
        <div
          className="bg-white rounded-2xl shadow-sm border overflow-hidden"
          style={{ borderColor: 'var(--ds-border)' }}
        >
          {/* One header style across the system: a bold title on white with a
              single hairline under it. The grey band and the emoji made this one
              card louder than the screens it sits beside, for no information. */}
          <div
            className="px-5 py-4 border-b flex items-baseline gap-3"
            style={{ borderColor: 'var(--ds-border)' }}
          >
            <span className="font-bold text-gray-800" style={{ fontSize: isTablet ? '16px' : '15px' }}>
              תשלומים עתידיים
            </span>
            <span style={{ fontSize: '12.5px', color: 'var(--ds-muted)' }}>
              לפי תאריך ערך · הקרוב ביותר למעלה
            </span>
          </div>

          <div className="p-5 space-y-6">
            {futurePayments.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16">
                <span className="text-5xl mb-3">🎉</span>
                <p className="text-gray-400" style={{ fontSize: '16px' }}>
                  אין תשלומים עתידיים ממתינים
                </p>
              </div>
            ) : (
              <>
                {urgentList.length > 0 && (
                  <div>
                    <div
                      className="flex items-center justify-start gap-2 mb-3 pb-2 border-b font-bold uppercase tracking-wide"
                      style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text-2)', fontSize: '12px' }}
                    >
                      {/* No red, no "דחוף" — payment dates are grouped, not alarmed (05.11 §33). */}
                      תוך 7 ימים ({urgentList.length})
                    </div>
                    <div className="space-y-2.5">
                      {urgentList.map((p) => (
                        <FutureRow key={p.id} p={p} />
                      ))}
                    </div>
                  </div>
                )}

                {soonList.length > 0 && (
                  <div>
                    <div
                      className="flex items-center justify-start gap-2 mb-3 pb-2 border-b font-bold uppercase tracking-wide"
                      style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text-2)', fontSize: '12px' }}
                    >
                      8–30 ימים ({soonList.length})
                    </div>
                    <div className="space-y-2.5">
                      {soonList.map((p) => (
                        <FutureRow key={p.id} p={p} />
                      ))}
                    </div>
                  </div>
                )}

                {laterList.length > 0 && (
                  <div>
                    <div
                      className="flex items-center justify-start gap-2 mb-3 pb-2 border-b font-bold uppercase tracking-wide"
                      style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text-2)', fontSize: '12px' }}
                    >
                      מעל 30 יום ({laterList.length})
                    </div>
                    <div className="space-y-2.5">
                      {laterList.map((p) => (
                        <FutureRow key={p.id} p={p} />
                      ))}
                    </div>
                  </div>
                )}

                {/* Total — label on the RIGHT (RTL start), amount on the LEFT */}
                <div
                  className="flex items-center justify-between rounded-xl px-5 py-4 mt-2"
                  style={{ background: 'var(--ds-th-bg)', border: '1.5px solid var(--ds-border)', direction: 'rtl' }}
                >
                  <p className="font-semibold text-gray-500" style={{ fontSize: isTablet ? '15px' : '14px' }}>
                    סה"כ תשלומים עתידיים
                  </p>
                  <p className="font-black text-gray-900" style={{ fontSize: isTablet ? '22px' : '20px' }}>
                    {fmtILS(futureTotal)}
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      </div>

      {/* ── Edit Modal ───────────────────────────────────────────────────── */}
      {editId !== null && editForm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(3px)' }}
          onClick={leaveEdit}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full overflow-hidden"
            style={{ maxWidth: '560px', maxHeight: '92vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal header */}
            <div
              className="flex items-center justify-between px-5 py-4 border-b sticky top-0 bg-white z-10"
              style={{ borderColor: 'var(--ds-border)' }}
            >
              <button
                className="rounded-xl flex items-center justify-center text-gray-400 transition-colors"
                style={{ background: 'var(--ds-tag-bg)', width: '40px', height: '40px' }}
                onClick={leaveEdit}
                onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-text)')}
                onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.color = '')}
              >
                <X className="w-5 h-5" />
              </button>
              <h3 className="font-bold text-gray-800" style={{ fontSize: isTablet ? '18px' : '16px' }}>
                ✏️ עריכת תשלום
              </h3>
            </div>

            {/* Modal body */}
            <form onSubmit={saveEdit} className="p-5">
              <div
                className="grid gap-4"
                style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}
              >
                <SupplierSelect
                  value={editForm.supplier}
                  onChange={v => setEditForm(f => f && { ...f, supplier: v })}
                  suppliers={allSuppliers}
                  onAddNew={handleAddSupplier}
                  fieldStyle={inputStyle}
                  labelStyle={labelStyle}
                />
                <div>
                  <label style={labelStyle}>סכום (₪)</label>
                  <input
                    style={inputStyle}
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={editForm.amount}
                    onChange={(e) => setEditForm((f) => f && { ...f, amount: e.target.value })}
                    required
                    onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                    onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                  />
                </div>
                <div>
                  <label style={labelStyle}>סוג תשלום</label>
                  <select
                    style={inputStyle}
                    value={editForm.type}
                    onChange={(e) =>
                      setEditForm((f) =>
                        f && { ...f, type: e.target.value as PaymentType }
                      )
                    }
                    onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                    onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                  >
                    {BIZBOX_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>תאריך תשלום</label>
                  <DateField
                    style={inputStyle}
                    value={editForm.date}
                    onChange={(e) => setEditForm((f) => f && { ...f, date: e.target.value })}
                    required
                    onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                    onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                  />
                </div>
                <div>
                  <label style={labelStyle}>אסמכתא</label>
                  <input
                    style={inputStyle}
                    type="text"
                    value={editForm.ref}
                    onChange={(e) => setEditForm((f) => f && { ...f, ref: e.target.value })}
                    onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                    onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                  />
                </div>
                <div>
                  <label style={labelStyle}>תאריך ערך</label>
                  <DateField
                    style={inputStyle}
                    value={editForm.valueDate}
                    onChange={(e) => setEditForm((f) => f && { ...f, valueDate: e.target.value })}
                    onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                    onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                  />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={labelStyle}>הערות</label>
                  <input
                    style={inputStyle}
                    type="text"
                    value={editForm.notes}
                    onChange={(e) => setEditForm((f) => f && { ...f, notes: e.target.value })}
                    onFocus={(e) => (e.target.style.borderColor = 'var(--brand-primary-dark)')}
                    onBlur={(e) => (e.target.style.borderColor = 'var(--ds-border)')}
                  />
                </div>
              </div>

              <div
                className="flex gap-3 mt-5 pt-4 border-t"
                style={{ borderColor: 'var(--ds-border)' }}
              >
                <Button type="submit" variant="primary" disabled={editSaving}>
                  💾 שמור שינויים
                </Button>
                <Button type="button" variant="outline" onClick={leaveEdit}>
                  ביטול
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  className="flex items-center gap-2 mr-auto"
                  onClick={() => { const id = editId; closeEdit(); if (id) setConfirmDeleteId(id) }}
                >
                  <Trash2 className="w-4 h-4" />
                  מחק תשלום
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── BizBox Validation Modal ──────────────────────────────────────── */}
      {showBizboxValidation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(3px)' }}
          onClick={() => setShowBizboxValidation(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl overflow-hidden"
            style={{ width: '100%', maxWidth: '540px', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ background: 'var(--ds-tint-error)', borderBottom: '1px solid var(--ds-tint-error-line)', padding: '16px 20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', direction: 'rtl' }}>
                <button
                  onClick={() => setShowBizboxValidation(false)}
                  style={{
                    background: 'rgba(0,0,0,0.06)', border: 'none', borderRadius: '8px',
                    width: '32px', height: '32px', cursor: 'pointer', color: 'var(--ds-text-2)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}
                >
                  <X size={16} />
                </button>
                <div style={{ textAlign: 'right' }}>
                  <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: 'var(--ds-st-error)' }}>
                    נמצאו {bizboxIssues.length} תשלומים עם נתונים חסרים
                  </h3>
                  <p style={{ margin: '3px 0 0', fontSize: '13px', color: 'var(--ds-st-error)' }}>
                    יש לתקן לפני ייצוא, או לייצא רק שורות תקינות
                  </p>
                </div>
                <span style={{ fontSize: '28px' }}>⚠️</span>
              </div>
            </div>

            {/* Issues list */}
            <div style={{ overflowY: 'auto', flex: 1, padding: '4px 0', direction: 'rtl' }}>
              {bizboxIssues.map((issue, i) => (
                <div
                  key={issue.payment.id}
                  style={{
                    padding: '12px 20px',
                    borderBottom: i < bizboxIssues.length - 1 ? '1px solid var(--ds-tint-error-2)' : undefined,
                    display: 'flex', alignItems: 'flex-start', gap: '12px',
                  }}
                >
                  <div
                    style={{
                      width: '28px', height: '28px', borderRadius: '50%', flexShrink: 0,
                      background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)', fontSize: '12px', fontWeight: 800,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}
                  >
                    {i + 1}
                  </div>
                  <div style={{ flex: 1, textAlign: 'right' }}>
                    <p style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--ds-text)' }}>
                      תשלום לספק {issue.payment.supplier || <em style={{ color: 'var(--ds-muted)' }}>ללא שם</em>}
                      {' '}
                      <span style={{ fontWeight: 400, color: 'var(--ds-text-2)' }}>
                        מתאריך {fmtDate(issue.payment.date)}
                      </span>
                    </p>
                    <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--ds-st-error)' }}>
                      חסר:{' '}
                      {issue.missing.map((f, j) => (
                        <span key={f}>
                          <span
                            style={{
                              background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)',
                              padding: '1px 7px', borderRadius: '5px', fontWeight: 700, fontSize: '12px',
                            }}
                          >
                            {f}
                          </span>
                          {j < issue.missing.length - 1 && ' '}
                        </span>
                      ))}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {/* Actions */}
            <div
              style={{
                padding: '14px 20px', borderTop: '1px solid var(--ds-active-bg)',
                display: 'flex', gap: '10px', direction: 'rtl', flexWrap: 'wrap',
              }}
            >
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => {
                  setHighlightedBadIds(new Set(bizboxIssues.map(x => x.payment.id)))
                  setShowBizboxValidation(false)
                  setShowBizbox(false)
                }}
              >
                <Pencil size={14} />
                ערוך לפני ייצוא
              </Button>
              <Button
                variant="primary"
                className="flex-1"
                onClick={() => {
                  const validRows = bizboxRows.filter(p => getMissingFields(p).length === 0)
                  doExportBizbox(validRows)
                }}
              >
                <Download size={14} />
                ייצא בכל זאת ({bizboxRows.filter(p => getMissingFields(p).length === 0).length} שורות תקינות)
              </Button>
              <Button variant="ghost" onClick={() => setShowBizboxValidation(false)}>
                ביטול
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── BizBox Export Modal ──────────────────────────────────────────── */}
      {showBizbox && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(3px)' }}
          onClick={() => setShowBizbox(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl overflow-hidden"
            style={{ width: '100%', maxWidth: '420px' }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div
              style={{
                background: 'linear-gradient(135deg, var(--ds-st-open), var(--ds-st-open-dot))',
                padding: '18px 20px',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              }}
            >
              <button
                onClick={() => setShowBizbox(false)}
                style={{
                  background: 'rgba(255,255,255,0.2)', border: 'none', borderRadius: '8px',
                  width: '32px', height: '32px', cursor: 'pointer', color: 'white',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}
              >
                <X size={16} />
              </button>
              <div style={{ textAlign: 'right' }}>
                <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: 'white' }}>
                  ייצוא לביזיבוקס
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'rgba(255,255,255,0.75)' }}>
                  קובץ xlsx מוכן לייבוא
                </p>
              </div>
            </div>

            {/* Body */}
            <div style={{ padding: '22px 20px', direction: 'rtl' }}>
              {/* Optional date-range filter (by creation date) */}
              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', justifyContent: 'flex-end' }}>
                  <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--ds-text)' }}>🔎 סינון לפי טווח תאריכים</span>
                  <input
                    type="checkbox"
                    checked={bizboxUseRange}
                    onChange={e => setBizboxUseRange(e.target.checked)}
                    style={{ width: '16px', height: '16px', accentColor: 'var(--ds-st-open)', cursor: 'pointer' }}
                  />
                </label>
                {bizboxUseRange && (
                  <>
                    <p style={{ fontSize: '11px', color: 'var(--ds-muted)', textAlign: 'right', margin: '6px 0 8px' }}>
                      לפי תאריך הוספת התשלום למערכת
                    </p>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                      <div>
                        <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--ds-text-2)', display: 'block', marginBottom: '4px' }}>מתאריך</label>
                        <DateField value={bizboxFrom} onChange={e => setBizboxFrom(e.target.value)}
                          style={{ ...inputStyle, borderRadius: '10px', minHeight: '40px', fontSize: '14px' }} />
                      </div>
                      <div>
                        <label style={{ fontSize: '11px', fontWeight: 700, color: 'var(--ds-text-2)', display: 'block', marginBottom: '4px' }}>עד תאריך</label>
                        <DateField value={bizboxTo} onChange={e => setBizboxTo(e.target.value)}
                          style={{ ...inputStyle, borderRadius: '10px', minHeight: '40px', fontSize: '14px' }} />
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Preview count — כל מה שטרם יוצא לביזבוקס */}
              {(() => {
                const count = bizboxRows.length
                const total = bizboxRows.reduce((s, p) => s + (Number(p.amount) || 0), 0)
                return (
                  <div style={{
                    background: count > 0 ? 'var(--ds-tint-open)' : 'var(--ds-th-bg)',
                    borderRadius: '10px', padding: '12px 14px',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    marginBottom: '16px',
                  }}>
                    <span style={{ fontSize: '15px', fontWeight: 800, color: count > 0 ? 'var(--ds-st-open)' : 'var(--ds-muted)' }}>
                      {count > 0 ? fmtILS(total) : '—'}
                    </span>
                    <span style={{ fontSize: '13px', color: count > 0 ? 'var(--ds-st-open)' : 'var(--ds-muted)' }}>
                      {count > 0 ? `${count} תשלומים מוכנים לייצוא` : 'אין תשלומים חדשים לייצוא'}
                    </span>
                  </div>
                )
              })()}

              {/* Columns preview */}
              <div style={{
                border: '1px solid var(--ds-border)', borderRadius: '10px', overflow: 'hidden',
                marginBottom: '20px', fontSize: '12px',
              }}>
                <div style={{
                  background: 'var(--ds-th-bg)', padding: '8px 12px', fontWeight: 700,
                  color: 'var(--ds-text-2)', borderBottom: '1px solid var(--ds-border)', textAlign: 'right',
                }}>
                  עמודות בקובץ
                </div>
                <div style={{
                  display: 'flex', gap: '6px', padding: '8px 12px', flexWrap: 'wrap',
                  justifyContent: 'flex-end',
                }}>
                  {['סוג_פעולה', 'סוג_תשלום', 'תאריך', 'אסמכתא', 'סכום', 'תיאור'].map(col => (
                    <span
                      key={col}
                      style={{
                        background: 'var(--ds-tint-open)', color: 'var(--ds-st-open)', padding: '2px 8px',
                        borderRadius: '5px', fontWeight: 600, fontSize: '11px',
                      }}
                    >
                      {col}
                    </span>
                  ))}
                </div>
              </div>

              {/* Action buttons */}
              <div style={{ display: 'flex', gap: '10px' }}>
                <Button
                  onClick={exportBizbox}
                  disabled={bizboxRows.length === 0}
                  variant="primary"
                  className="flex-1 flex items-center justify-center gap-2"
                >
                  <Download size={16} />
                  הורד קובץ xlsx
                </Button>
                <Button onClick={() => setShowBizbox(false)} variant="outline">
                  ביטול
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Confirm Cancel Dialog ─────────────────────────────────────────── */}
      {confirmId !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(3px)' }}
          onClick={() => setConfirmId(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl p-8 text-center"
            style={{ maxWidth: '380px', width: '100%' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-5xl mb-4">⚠️</div>
            <h3 className="font-bold text-gray-800 mb-2" style={{ fontSize: '18px' }}>
              ביטול תשלום
            </h3>
            <p className="text-gray-500 mb-6" style={{ fontSize: '14px' }}>
              האם לבטל את התשלום לספק{' '}
              <strong>{payments.find((p) => p.id === confirmId)?.supplier}</strong>?
            </p>
            <div className="flex gap-3 justify-center">
              <Button variant="danger" onClick={doCancel}>
                אישור ביטול
              </Button>
              <Button variant="outline" onClick={() => setConfirmId(null)}>
                חזרה
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Confirm Delete Dialog ─────────────────────────────────────────── */}
      {confirmDeleteId !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(3px)' }}
          onClick={() => setConfirmDeleteId(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl p-8 text-center"
            style={{ maxWidth: '380px', width: '100%' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-5xl mb-4">🗑️</div>
            <h3 className="font-bold text-gray-800 mb-2" style={{ fontSize: '18px' }}>
              מחיקת תשלום
            </h3>
            <p className="text-gray-500 mb-6" style={{ fontSize: '14px' }}>
              בטוחה שתרצי למחוק את התשלום לספק{' '}
              <strong>{payments.find((p) => p.id === confirmDeleteId)?.supplier}</strong>?
              <br />
              <span style={{ color: 'var(--ds-st-error)', fontWeight: 600 }}>פעולה זו בלתי הפיכה.</span>
            </p>
            <div className="flex gap-3 justify-center">
              <Button variant="danger" onClick={doDelete}>
                כן, מחק
              </Button>
              <Button
                variant="outline"
                onClick={() => setConfirmDeleteId(null)}
              >
                חזרה
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── "קיים תשלום זהה" ──────────────────────────────────────────────
          Asked, not blocked. Two identical payments are a real thing — two
          cheques handed over for one clearing date — so the screen names the one
          it found and lets a person decide. Nothing was written when this opens,
          so "ביטול" leaves the form exactly as she typed it. */}
      {twin && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center"
          style={{ background: 'rgba(0,0,0,0.5)', overflowY: 'auto', padding: '48px 12px' }}
          onClick={(e) => { if (e.target === e.currentTarget) setTwin(null) }}
        >
          <div className="bg-white shadow-2xl w-full" style={{ maxWidth: '480px', direction: 'rtl' }}>
            <div className="flex items-center gap-2 px-5 py-3 border-b" style={{ borderColor: 'var(--ds-border)' }}>
              <AlertTriangle className="w-4 h-4" style={{ color: 'var(--ds-st-wait-dot)' }} />
              <span className="font-bold text-gray-800" style={{ fontSize: '15px' }}>
                קיים תשלום זהה במערכת
              </span>
            </div>
            <div className="px-5 py-4">
              <p style={{ fontSize: '13.5px', color: 'var(--ds-text-2)', margin: '0 0 12px' }}>
                לספק הזה כבר רשום תשלום באותו סכום ולאותו <b>תאריך ערך</b> — התאריך
                שבו הכסף יורד בפועל.
              </p>
              {twin.existing && (
                <div style={{ background: 'var(--ds-th-bg)', border: '1px solid var(--ds-border)', padding: '11px 13px', fontSize: '13px' }}>
                  <div className="flex items-center justify-between" style={{ marginBottom: '4px' }}>
                    <span style={{ color: 'var(--ds-text-2)' }}>סכום</span>
                    <b style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtILS(Number(twin.existing.amount) || 0)}</b>
                  </div>
                  <div className="flex items-center justify-between" style={{ marginBottom: '4px' }}>
                    <span style={{ color: 'var(--ds-text-2)' }}>תאריך ערך</span>
                    <b>{fmtDate(twin.existing.valueDate || '')}</b>
                  </div>
                  <div className="flex items-center justify-between" style={{ marginBottom: '4px' }}>
                    <span style={{ color: 'var(--ds-text-2)' }}>נרשם ב</span>
                    <span>{fmtDate(twin.existing.date || '')}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span style={{ color: 'var(--ds-text-2)' }}>סוג ואסמכתא</span>
                    <span>{twin.existing.type || '—'}{twin.existing.ref ? ` · ${twin.existing.ref}` : ''}</span>
                  </div>
                </div>
              )}
              <p style={{ fontSize: '12.5px', color: 'var(--ds-muted)', margin: '12px 0 0' }}>
                אם זה תשלום נוסף באמת — אישור יישמור אותו. אם זו טעות, ביטול משאיר
                את הטופס כמו שהוא.
              </p>
            </div>
            <div className="px-5 pb-5 flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => void confirmTwin()}
                className="font-semibold text-white"
                style={{ background: 'var(--brand-primary)', border: 'none', padding: '9px 16px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}
              >כן, זה תשלום נוסף</button>
              <button
                type="button"
                onClick={() => setTwin(null)}
                style={{ background: 'white', border: '1px solid var(--ds-border)', color: 'var(--ds-th-text)', padding: '9px 16px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}
              >ביטול</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Toasts ───────────────────────────────────────────────────────── */}
      <div
        className="fixed bottom-6 left-1/2 z-50 flex flex-col gap-2 items-center pointer-events-none"
        style={{ transform: 'translateX(-50%)' }}
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className="flex items-center gap-2 rounded-xl px-5 py-3 font-medium text-white shadow-lg"
            style={{
              background:
                t.type === 'success'
                  ? 'var(--ds-st-done-dot)'
                  : t.type === 'warning'
                  ? 'var(--ds-st-wait-dot)'
                  : 'var(--ds-st-error-dot)',
              fontSize: '14px',
              animation: 'fadeInUp 0.25s ease',
            }}
          >
            {t.msg}
          </div>
        ))}
      </div>

      <style>{`
        @keyframes fadeInUp {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  )
}
