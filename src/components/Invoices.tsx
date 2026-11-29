import { useState, useEffect, useMemo } from 'react'
import { useShowMore } from '../hooks/useShowMore'
import { FileText, Search, ChevronRight, ChevronDown, ExternalLink, Eye, Save, AlertTriangle, X, Trash2, Wallet, CheckCircle, Copy, RotateCcw, FolderOpen, StickyNote, Pencil } from 'lucide-react'
import { type Invoice, type PipelineStage } from '../data/mockData'
import { useInvoices } from '../hooks/useInvoices'
import { useDeliveryNotes } from '../hooks/useDeliveryNotes'
import { useDeliveryLinks } from '../hooks/useDeliveryLinks'
import { useSuppliers } from '../hooks/useSuppliers'
import { useCategories } from '../hooks/useCategories'
import { PdfPreviewButton, PdfPreviewModal, DocumentBody } from './PdfPreviewModal'
import { SearchableSelect } from './SearchableSelect'
import { FilterTabs } from './ui/FilterTabs'
import { Button } from './ui/Button'
import { CopyButton } from './ui/CopyButton'
import { supabase } from '../lib/supabase'
import { externalLinkProps } from '../lib/native'
import { tableHeadRow, tableHeadCell, tableRow, TABLE_HOVER, tableInSurface, listSurface, listSurfaceHead } from './ui/tableStyles'
import { SummaryCards } from './ui/SummaryCards'
import { STATUS } from '../theme/status'
import { isCreditInvoice, applyCreditSign, convertInvoice } from '../lib/creditNote'
import { tierAllows } from '../lib/tiers'
import { useNotesTarget } from '../lib/notesTargetContext'
import LineItemsEditor from './pipeline/LineItemsEditor'
import { newLine, linesToText as linesToStored, type Line } from '../lib/lineItems'
import { parseLines, stripPrices } from '../lib/lineItemsFormat'
import { vatRateFor, vatPercentFor, completeAmounts, type EditedAmount } from '../lib/vat'
import { useDateField } from './ui/form'
import { newestFirst } from '../lib/recency'
import { WorkMode, WorkModeButton } from './shared/WorkMode'
import { RecordNotesThread } from './shared/RecordNotesThread'
import { paymentRow } from '../hooks/usePayments'
import { unmatchedPayments, type PaidState, type PaymentDecision } from '../lib/matching'
import { PaidCell } from './shared/PaidMark'
import { usePaidMarks, PRE_TRACKING_BG, type PaidMarks } from '../hooks/usePaidMarks'
import { invoiceRow } from '../lib/dnSuggest'
import { LIVE_FEATURES } from '../lib/features'
import NotActiveYet from './ui/NotActiveYet'

// ── Constants ──────────────────────────────────────────────────────────────

const CATEGORIES = [
  'ספקים ביגוד', 'ספקים כיסויי ראש', 'ספקים בגדי ים', 'ספקים שונות',
  'הוצאות ניהול', 'הוצאות משרד', 'תשלומי מס הכנסה', 'משכורות', 'שונות',
]

const QUALITIES = ['גבוהה', 'בינונית', 'נמוכה']

// The three amount fields, mapped to the role each plays in the VAT split. Any
// field NOT listed here is an ordinary field and triggers no recalculation.
const AMOUNT_FIELDS = {
  amountBeforeVat: 'net',
  vat:             'vat',
  amount:          'gross',
} as const satisfies Record<string, EditedAmount>

// ── No derived status ────────────────────────────────────────────────────────
// The old trio (הועבר לרו״ח → בבדיקה → ממתין) was dropped by the owner on
// 28.11.2026, together with the "הועבר לרו״ח" checkbox. What an invoice shows is
// its marks: paid (PaidMark), awaiting approval, duplicate, error, arrangement,
// reviewed.

// Reviewed-confirmation marker for low-confidence invoices. Written to the stored
// `status` column (which the UI otherwise ignores) so a manager's "נבדק" confirmation
// persists without a schema change. isLowConfidence() clears the red list border
// once this is set. Reused via the existing PUT /invoices/:id/status endpoint.
const STATUS_REVIEWED    = 'נבדק'


// Low parse-confidence flag → full red row border in the LIST (dates may be
// wrong; catch the eye for review). Ingest stores English 'low' in ai_confidence;
// mock/demo rows carry the Hebrew 'נמוכה' — match both so the flag shows in the
// live app AND demo mode. Once a manager confirms review (stored status =
// STATUS_REVIEWED), the flag clears so the border leaves the list — only
// confirmed-reviewed low-confidence invoices lose it.
function isLowConfidence(inv: Invoice): boolean {
  if ((inv.status ?? '') === STATUS_REVIEWED) return false
  const q = (inv.decodeQuality ?? '').trim().toLowerCase()
  return q === 'low' || q === 'נמוכה'
}

// Amounts are derived to the agora, so agorot are shown when there are any —
// but a whole-shekel total is not padded with a pointless "‎.00".
function formatILS(n: number | null | undefined) {
  const v = n ?? 0
  return '₪' + v.toLocaleString('he-IL', {
    minimumFractionDigits: Number.isInteger(v) ? 0 : 2,
    maximumFractionDigits: 2,
  })
}

// ── Field primitives ────────────────────────────────────────────────────────

const BASE: React.CSSProperties = {
  border: '1.5px solid var(--ds-border)',
  borderRadius: '10px',
  // Tightened from 9/13 + 15px. The detail screen stacks ~20 of these in one
  // column; every pixel of field padding is paid twenty times over in scrolling.
  padding: '7px 11px',
  fontSize: '14px',
  textAlign: 'right',
  direction: 'rtl',
  background: 'white',
  width: '100%',
  fontFamily: 'inherit',
  outline: 'none',
  boxSizing: 'border-box',
}

function useFocus() {
  const [on, set] = useState(false)
  return { on, onFocus: () => set(true), onBlur: () => set(false) }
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

// Wide enough to show the document and the form side by side without either
// becoming unusable. Below this the invoice screen stacks them instead.
function useIsWide() {
  const [v, setV] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1100)
  useEffect(() => {
    const h = () => setV(window.innerWidth >= 1100)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  return v
}

function useIsTablet() {
  const [v, setV] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 640 && window.innerWidth <= 1024)
  useEffect(() => {
    const h = () => setV(window.innerWidth >= 640 && window.innerWidth <= 1024)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  return v
}

function Lbl({ t }: { t: string }) {
  return (
    <span style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--ds-text-2)', display: 'block', marginBottom: '3px', textAlign: 'right' }}>
      {t}
    </span>
  )
}

function TInput({
  label, value, onChange, type = 'text', readOnly = false, step,
}: {
  label: string; value: string; onChange?: (v: string) => void; type?: string; readOnly?: boolean
  step?: string
}) {
  const f = useFocus()
  // Empty date fields show OUR day-first DD/MM/YYYY instead of the browser's
  // localised placeholder (Hebrew Chrome renders the month as מ"מ). See useDateField.
  const d = useDateField(value)
  const isDate = type === 'date'
  return (
    <div>
      <Lbl t={label} />
      <input
        {...(isDate ? d : {})}
        type={isDate ? d.type : type}
        step={step}
        value={value}
        onChange={e => onChange?.(e.target.value)}
        readOnly={readOnly}
        onFocus={() => { if (isDate) d.onFocus(); f.onFocus() }}
        onBlur={() => { if (isDate) d.onBlur(); f.onBlur() }}
        style={{ ...BASE, borderColor: f.on && !readOnly ? 'var(--brand-primary)' : 'var(--ds-border)', background: readOnly ? 'var(--ds-bg)' : 'white' }}
      />
    </div>
  )
}

function TSelect({
  label, value, onChange, options,
}: {
  label: string; value: string; onChange: (v: string) => void
  options: string[] | { value: string; label: string }[]
}) {
  const f = useFocus()
  // `options` is a union of two ARRAY types, which .map() cannot narrow on its
  // own — widen to an array of the union ELEMENT instead, which needs no `any`.
  const opts = (options as readonly (string | { value: string; label: string })[])
    .map(o => (typeof o === 'string' ? { value: o, label: o } : o))
  return (
    <div>
      <Lbl t={label} />
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        onFocus={f.onFocus}
        onBlur={f.onBlur}
        style={{ ...BASE, borderColor: f.on ? 'var(--brand-primary)' : 'var(--ds-border)', cursor: 'pointer' }}
      >
        <option value="">-- בחר --</option>
        {opts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )
}

function TCheckbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '9px', cursor: 'pointer', padding: '5px 0', userSelect: 'none' }}
      onClick={() => onChange(!checked)}
    >
      <span style={{ fontSize: '14px', color: 'var(--ds-text)' }}>{label}</span>
      <div style={{
        width: '22px', height: '22px', borderRadius: '6px', flexShrink: 0,
        border: checked ? '2px solid var(--brand-primary)' : '2px solid var(--ds-btn2-border)',
        background: checked ? 'var(--brand-primary)' : 'white',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        transition: 'all 0.15s',
      }}>
        {checked && (
          <svg width="12" height="9" viewBox="0 0 12 9" fill="none">
            <path d="M1 4L4.5 7.5L11 1" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>
    </div>
  )
}

function TTextarea({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const f = useFocus()
  return (
    <div>
      <Lbl t={label} />
      <textarea
        value={value}
        onChange={e => onChange(e.target.value)}
        onFocus={f.onFocus}
        onBlur={f.onBlur}
        rows={3}
        style={{ ...BASE, borderColor: f.on ? 'var(--brand-primary)' : 'var(--ds-border)', resize: 'vertical', lineHeight: 1.55 }}
      />
    </div>
  )
}

function TLink({ label, value, onChange, showPreview = false }: { label: string; value: string; onChange: (v: string) => void; showPreview?: boolean }) {
  const f = useFocus()
  return (
    <div>
      <Lbl t={label} />
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <input
          type="url"
          value={value}
          onChange={e => onChange(e.target.value)}
          onFocus={f.onFocus}
          onBlur={f.onBlur}
          placeholder="https://..."
          dir="ltr"
          style={{ ...BASE, flex: 1, textAlign: 'left', borderColor: f.on ? 'var(--brand-primary)' : 'var(--ds-border)' }}
        />
        {value && showPreview && <PdfPreviewButton url={value} />}
        {value && (
          <a
            {...externalLinkProps(value)}
            style={{
              padding: '9px 11px', borderRadius: '10px', border: '1.5px solid var(--ds-border)',
              color: 'var(--brand-primary)', display: 'flex', alignItems: 'center', flexShrink: 0, textDecoration: 'none',
            }}
          >
            <ExternalLink size={16} />
          </a>
        )}
      </div>
    </div>
  )
}

// ── Group ───────────────────────────────────────────────────────────────────

/**
 * A collapsible section of the invoice form.
 *
 * Collapsible because the screen holds three groups and the third — where the
 * document came from and how it was classified — is read far less often than it
 * is scrolled past. `defaultOpen` decides the first visit; after that the choice
 * is REMEMBERED per group, so someone who does live in the metadata never has to
 * reopen it. Same localStorage pattern as the nav rail in Layout.tsx.
 *
 * Nothing is hidden that was not already there: collapsing is a display state,
 * and every field inside is still saved by the one `שמור` button above.
 */
function Group({ id, title, defaultOpen = true, children }: {
  id: string; title: string; defaultOpen?: boolean; children: React.ReactNode
}) {
  const key = `hadas.invoiceGroup.${id}`
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key)
      return v === null ? defaultOpen : v === '1'
    } catch { return defaultOpen }
  })
  useEffect(() => {
    try { localStorage.setItem(key, open ? '1' : '0') } catch { /* private mode */ }
  }, [key, open])

  return (
    <div style={{ background: 'white', borderRadius: '14px', border: '1px solid var(--ds-border)', overflow: 'hidden' }}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        style={{
          width: '100%', padding: '9px 14px', borderBottom: open ? '1px solid var(--ds-border)' : 'none',
          background: 'var(--ds-th-bg)', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
          display: 'flex', alignItems: 'center', gap: '7px', textAlign: 'right',
        }}
      >
        <ChevronDown
          size={15}
          style={{ color: 'var(--brand-primary)', flexShrink: 0, transition: 'transform 0.18s', transform: open ? 'none' : 'rotate(90deg)' }}
        />
        <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--brand-primary)' }}>{title}</h3>
      </button>
      {open && (
        <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {children}
        </div>
      )}
    </div>
  )
}

function Row2({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px' }}>
      {children}
    </div>
  )
}

// ── Invoice Detail ──────────────────────────────────────────────────────────

// Return the invoice with all THREE amounts filled in — net, VAT and total are
// never left partially blank. `edited` names the field the user just typed (that
// one is authoritative); omit it to fill holes only, leaving whatever the
// document supplied untouched. The rate comes from the invoice's own date, and
// the row's existing credit/charge sign is re-stamped, so completing amounts can
// never flip a credit note into a charge. See ../lib/vat.ts.
function withAmounts(inv: Invoice, edited: EditedAmount | null = null): Invoice {
  // A credit note is negative in ALL three fields, but a partially-read one may
  // have the minus on a field other than the total — so any negative marks it.
  const credit = isCreditInvoice(inv)
    || (Number(inv.amountBeforeVat) || 0) < 0
    || (Number(inv.vat) || 0) < 0

  const { net, vat, gross } = completeAmounts(
    { net: inv.amountBeforeVat, vat: inv.vat, gross: inv.amount },
    { rate: vatRateFor(inv.invoiceDate), edited },
  )
  const next = { ...inv, amountBeforeVat: net, vat, amount: gross }
  return { ...next, ...applyCreditSign(next, credit) }
}

/** What "שמור" hands the parent: the id plus ONLY the fields she changed. */
export type InvoiceChanges = Partial<Invoice> & { id: string }

/**
 * The fields of `form` that differ from the row as it was when the screen opened.
 *
 * Whole-form saves wrote back every field — including the raw snake_case row
 * riding along in the spread — so a flag or status changed elsewhere since the
 * screen opened (is_duplicate cleared from the duplicate popup, has_error, the
 * accountant transfer) was silently put back. Diffing against the snapshot taken
 * at open time sends exactly what she touched, and nothing the server owns.
 */
function changedFields(original: Invoice, form: Invoice): InvoiceChanges {
  const out: Record<string, unknown> = { id: original.id }
  const before = original as unknown as Record<string, unknown>
  const after  = form as unknown as Record<string, unknown>
  for (const k of Object.keys(after)) {
    if (k === 'id') continue
    if (after[k] !== before[k]) out[k] = after[k]
  }
  return out as InvoiceChanges
}

// Keyed on the invoice id, so moving from one invoice to another (a note-source
// link, a ledger row) always starts from a fresh screen. Without the key the form
// kept the FIRST invoice's fields, and saving its note wrote A's text onto B.
export function InvoiceDetail(props: Parameters<typeof InvoiceDetailScreen>[0]) {
  return <InvoiceDetailScreen key={props.invoice.id} {...props} />
}

function InvoiceDetailScreen({
  invoice, onBack, onSave, onSaveNotes, onOpenSupplier, onDelete,
  needsReviewConfirm = false, onMarkReviewed,
  pipelineStage, onOpenPipeline, onOpenPipelineView, onSaveLineItems, employee = false,
}: {
  /**
   * The SAME screen for an employee (owner, 05.11 §23: one system). Read-only
   * details, no amounts at all (not even empty boxes), no save / credit / delete,
   * no source group. What she can do stays: the document, the item list and the
   * notes — exactly the routes `employeeMayAccess` already allows.
   */
  employee?: boolean
  invoice: Invoice; onBack: () => void
  /** Persist the changes. A rejection keeps the screen open with the edits and
   *  an error; the parent closes the screen once the write has landed. */
  onSave: (changes: InvoiceChanges) => void | Promise<void>
  /** Save ONLY the note, without leaving the screen. `onSave` navigates away —
   *  correct for "שמור", wrong for jotting a line and carrying on reading. */
  onSaveNotes?: (id: string, notes: string) => Promise<void>
  onOpenSupplier?: (supplierId: string) => void
  // Manager-only: EmployeeSupplierView omits this prop, hiding the button.
  onDelete?: (id: string) => void
  // Low-confidence review confirmation: shown only when the invoice still carries
  // the low-confidence flag. Clicking persists the reviewed marker (parent) so the
  // red border leaves the list.
  needsReviewConfirm?: boolean
  onMarkReviewed?: () => void | Promise<void>
  /**
   * The pipeline this invoice belongs to, if any, and how to open one.
   *
   * The invoice was the only one of the three parts that could not start a chain,
   * so an invoice arriving before its goods simply sat here with nothing to do.
   * In the first months that is most of them.
   */
  pipelineStage?: PipelineStage | null
  onOpenPipeline?: () => Promise<void>
  onOpenPipelineView?: () => void
  /**
   * Correct the extracted item list. Absent = the block is read-only.
   *
   * "לפעמים הפענוח טועה וזה לא ברור מה הכוונה" — and until now the invoice's
   * items were not shown on any screen at all, so a wrong reading could not even
   * be SEEN, let alone fixed.
   */
  onSaveLineItems?: (id: string, lineItems: string) => Promise<void>
}) {
  const { data: suppliersData } = useSuppliers()
  // Opened rows are completed to all three amounts. The extractor returns 0 for
  // whatever it could not read off the document, so invoices routinely arrive
  // with only a total. completeAmounts fills ONLY the holes here — anything the
  // document did print is left exactly as it was read.
  const [form, setForm] = useState<Invoice>(() => withAmounts(invoice))
  // The row as it was when the screen opened — what "שמור" diffs against. Not the
  // live prop: a background reload must not make someone else's change look like hers.
  const [original] = useState<Invoice>(invoice)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [noteState, setNoteState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  // Sending the note to the supplier: simulated in the demo, the shared
  // "not active yet" popup in production (src/lib/features.ts).
  const [noteSent, setNoteSent] = useState<string | null>(null)
  const [notActive, setNotActive] = useState<string | null>(null)
  const sendNote = (via: 'mail' | 'whatsapp') => {
    const label = via === 'mail' ? 'שליחה במייל' : 'שליחה בוואטסאפ'
    if (!LIVE_FEATURES.noteSend) { setNotActive(label); return }
    setNoteSent(via === 'mail' ? 'ההערה נשלחה לספק במייל (הדמיה)' : 'ההערה נשלחה לספק בוואטסאפ (הדמיה)')
  }
  const [lineDraftOpen, setLineDraftOpen] = useState(false)
  const [lineDraft, setLineDraft] = useState<Line[]>([])

  // The note saves on its own, staying put. Failure is REPORTED rather than
  // swallowed: the text is still in the box, and a silent failure would let the
  // owner walk away believing it was written down.
  const saveNote = async () => {
    if (!onSaveNotes) return
    setNoteState('saving')
    try {
      await onSaveNotes(invoice.id, form.notes ?? '')
      setNoteState('saved')
    } catch {
      setNoteState('error')
    }
  }
  // Credit-note conversion: confirmation gate, because flipping the sign moves
  // the supplier's balance by twice the invoice total.
  const [confirmCredit, setConfirmCredit] = useState(false)

  const isCredit = isCreditInvoice(form)

  // Flip charge ⇄ credit note. Sign + invoice_type are written together by
  // convertInvoice, so the row can never be negative while typed as a charge.
  // Saved immediately (not left pending in the form) so the balance and the
  // ledger reflect the correction right away.
  const convertToCredit = (credit: boolean) => {
    const next = convertInvoice(form, credit)
    setForm(next)
    setConfirmCredit(false)
    void save(next)
  }

  // Save what changed, and stay open — edits intact, error shown — if it fails.
  // Nothing changed = nothing to write; just leave.
  const save = async (current: Invoice) => {
    if (saving) return
    const changes = changedFields(original, current)
    if (Object.keys(changes).length === 1) { onBack(); return }
    setSaving(true)
    setSaveError(null)
    try {
      await onSave(changes)
    } catch (e) {
      setSaveError(`השמירה נכשלה — השינויים לא נשמרו. ${e instanceof Error ? e.message : ''}`)
    } finally {
      setSaving(false)
    }
  }

  // Mark this low-confidence invoice as human-reviewed. Update local form.status
  // too so a later "שמור" doesn't write back the stale status and un-review it.
  const markReviewed = async () => {
    setReviewing(true)
    setForm(f => ({ ...f, status: STATUS_REVIEWED }))
    try { await onMarkReviewed?.() } finally { setReviewing(false) }
  }

  // Document preview: resolve a viewable URL on demand. Prefer a signed URL from
  // the private "documents" bucket (works without Drive permissions); fall back
  // to the Drive link for legacy rows that have no storage_url. `direct` marks a
  // ready-to-embed URL so the modal skips the Drive-preview transform.
  const [docPreview, setDocPreview] = useState<{ url: string; direct: boolean } | null>(null)

  // ── Side-by-side document pane ──────────────────────────────────────────────
  // The pane shows the document immediately, so resolve a viewable URL on mount
  // instead of on click. Same precedence as openDocument() (signed storage URL →
  // Drive link), but with a 1-hour signed URL: the pane stays mounted for as long
  // as the invoice is open, and a 120s URL would expire mid-review.
  // Keyed on the ORIGINAL invoice (not `form`) so editing fields doesn't re-fetch.
  const [docSrc, setDocSrc] = useState<{ url: string; direct: boolean } | null>(null)
  const [docState, setDocState] = useState<'loading' | 'ready' | 'none'>('loading')

  useEffect(() => {
    let cancelled = false
    const settle = (src: { url: string; direct: boolean } | null) => {
      if (cancelled) return
      setDocSrc(src)
      setDocState(src ? 'ready' : 'none')
    }
    ;(async () => {
      const path = (invoice.storage_url ?? '').trim()
      if (path) {
        if (/^https?:\/\//i.test(path)) return settle({ url: path, direct: true })
        const { data, error } = await supabase.storage.from('documents').createSignedUrl(path, 3600)
        if (!error && data?.signedUrl) return settle({ url: data.signedUrl, direct: true })
        console.error('[invoices] pane createSignedUrl failed:', error)
      }
      const drive = (invoice.driveFileLink ?? '').trim()
      if (drive) return settle({ url: drive, direct: false })
      settle(null)
    })()
    return () => { cancelled = true }
  }, [invoice.storage_url, invoice.driveFileLink])

  const isWide = useIsWide()

  // Category options from the managed pool (Settings → categories), with fallback
  // to the built-in list and the current value always selectable.
  const { data: cats } = useCategories()
  const managedCats = cats.map(c => c.name)
  const baseCats = managedCats.length ? managedCats : CATEGORIES
  const catOptions = form.category && !baseCats.includes(form.category) ? [form.category, ...baseCats] : baseCats

  // Editing ANY of the three amounts rewrites the other two, so the form is never
  // left with a blank among them — whichever number the document happens to print
  // is enough to fill the row. The rate comes from the invoice's OWN date (VAT
  // rose 17% → 18% on 1.1.2025), and the row's EXISTING sign is re-stamped from
  // `prev`: the sign is owned solely by the "סמן כזיכוי" action below, so typing a
  // minus into a field is a no-op and can never flip a credit note into a charge.
  // applyCreditSign is idempotent, so running it on every keystroke is safe.
  // Every caller is a field control: the text/number/date/select/link inputs hand
  // back a string, the checkboxes a boolean. Nothing else reaches this.
  const set = (field: keyof Invoice) => (value: string | boolean) => {
    setForm(prev => {
      const next = { ...prev, [field]: value }

      const edited = AMOUNT_FIELDS[field as keyof typeof AMOUNT_FIELDS]
      if (!edited) return next

      const { net, vat, gross } = completeAmounts(
        { net: next.amountBeforeVat, vat: next.vat, gross: next.amount },
        { rate: vatRateFor(next.invoiceDate), edited },
      )
      const filled = { ...next, amountBeforeVat: net, vat, amount: gross }
      return { ...filled, ...applyCreditSign(filled, isCreditInvoice(prev)) }
    })
  }

  const handleSupplier = (supplierId: string) => {
    const sup = suppliersData.find(s => s.id === supplierId)
    setForm(prev => ({ ...prev, supplierId, supplier: sup?.name ?? prev.supplier }))
  }

  const total = (Number(form.amountBeforeVat) || 0) + (Number(form.vat) || 0)

  // Two-pane document view: the scan on the RIGHT, every field on the LEFT.
  // `dir="rtl"` already lays flex children right-to-left, so the document simply
  // comes first in source order. Below 1100px the two stack instead.
  // "מצב עבודה" (demo): the same document and the same fields over the whole
  // screen, document on the right. Both panes are functions of `inWork` so the
  // overlay shows the very same controls rather than a second copy of the form.
  const [workOpen, setWorkOpen] = useState(false)
  const renderDocPane = (inWork: boolean) => (
    <div style={{
      background: 'var(--ds-tag-bg)', border: '1.5px solid var(--ds-border)', borderRadius: '14px',
      overflow: 'hidden', display: 'flex', flexDirection: 'column',
      ...(inWork
        ? { flex: '1 1 50%', height: '100%', minWidth: 0 }
        : isWide
        // A true HALF of the screen for the scan, and taller: the owner reads the
        // document while typing, so this pane is the working surface.
        ? { flex: '1 1 50%', position: 'sticky' as const, top: '8px', height: 'calc(100vh - 96px)' }
        : { width: '100%', height: '60vh', marginBottom: '14px' }),
    }}>
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '8px 12px', background: 'var(--ds-th-bg)', borderBottom: '1px solid var(--ds-border)', flexShrink: 0,
      }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--ds-text-2)' }}>מסמך מקור</span>
          {!inWork && <WorkModeButton onClick={() => setWorkOpen(true)} />}
        </span>
        {docSrc && (
          <div style={{ display: 'flex', gap: '6px' }}>
            {/* Not inside "מצב עבודה": the preview modal sits below the overlay,
                and the overlay already IS the large view. */}
            {!inWork && <button
              type="button"
              onClick={() => setDocPreview(docSrc)}
              title="הגדל למסך מלא"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px',
                borderRadius: '8px', border: '1px solid var(--ds-border)', background: 'white',
                color: 'var(--brand-primary)', cursor: 'pointer', fontSize: '12px', fontFamily: 'inherit',
              }}
            >
              <Eye size={13} />
              הגדל
            </button>}
            {/* The month folder used to be an editable URL field down in the
                form. It is a place to GO, not a value to type, so it lives here
                beside the other two ways out of this pane. */}
            {form.monthFolderLink && (
              <a
                {...externalLinkProps(form.monthFolderLink)}
                title="תיקיית החודש בדרייב"
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px',
                  borderRadius: '8px', border: '1px solid var(--ds-border)', background: 'white',
                  color: 'var(--brand-primary)', fontSize: '12px', textDecoration: 'none',
                }}
              >
                <FolderOpen size={13} />
                תיקיית החודש
              </a>
            )}
            <a
              {...externalLinkProps(docSrc.url)}
              title="פתח בכרטיסייה חדשה"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '5px 10px',
                borderRadius: '8px', border: '1px solid var(--ds-border)', background: 'white',
                color: 'var(--brand-primary)', fontSize: '12px', textDecoration: 'none',
              }}
            >
              <ExternalLink size={13} />
            </a>
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflow: 'auto', display: 'flex', minHeight: 0 }}>
        {docState === 'loading' ? (
          <div style={{ margin: 'auto', fontSize: '13px', color: 'var(--ds-muted)' }}>טוען מסמך…</div>
        ) : docState === 'none' ? (
          <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--ds-muted)', padding: '20px' }}>
            <FileText size={34} style={{ margin: '0 auto 10px', display: 'block', opacity: 0.5 }} />
            <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '4px' }}>אין מסמך מצורף</div>
            <div style={{ fontSize: '12px' }}>לחשבונית הזו לא נשמר קובץ מקור</div>
          </div>
        ) : (
          <DocumentBody
            url={docSrc!.url}
            previewSrc={docSrc!.direct ? docSrc!.url : undefined}
          />
        )}
      </div>
    </div>
  )

  const renderFields = (inWork: boolean) => (
      <div style={{
        display: 'flex', flexDirection: 'column', gap: '14px',
        ...(inWork
          ? { flex: '1 1 50%', minWidth: 0, height: '100%', overflowY: 'auto' as const }
          : isWide ? { flex: '1 1 50%', minWidth: 0 } : { width: '100%' }),
      }}>

        {/* 1 – פרטי חשבונית */}
        {employee && (
          <Group id="details" title="פרטי חשבונית">
            {([
              ['מספר חשבונית של הספק', form.invoiceNumber || form.id],
              ['תאריך חשבונית', form.invoiceDate ? form.invoiceDate.split('-').reverse().join('/') : ''],
              ['ספק', form.supplier],
              ['קטגוריה', form.category],
            ] as const).map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3" style={{ minHeight: 40, borderBottom: '1px solid var(--ds-row-line)' }}>
                <span style={{ fontSize: '13px', color: 'var(--ds-muted)' }}>{label}</span>
                <span style={{ fontSize: '14px', color: 'var(--ds-text)', fontWeight: 500 }}>{value || '—'}</span>
              </div>
            ))}
          </Group>
        )}
        {!employee && (<>
        <Group id="details" title="פרטי חשבונית">
          <Row2>
            {/* The supplier's OWN invoice number — the one printed on the document.
                The system id (INV-YYYY-NNN) is NOT a field: it is already in the
                header beside this number, and it was read-only here anyway. */}
            <TInput label="מספר חשבונית של הספק" value={form.invoiceNumber ?? ''} onChange={set('invoiceNumber')} />
            <TInput label="תאריך חשבונית" value={form.invoiceDate} onChange={set('invoiceDate')} type="date" />
          </Row2>

          {/* Supplier assignment — the one control that moves an invoice from one
              supplier to another, which is how a misread vendor gets corrected.
              Full width, and named for what it DOES: "קישור לספק" read like a
              navigation link. handleSupplier writes supplierId AND the name
              together, so the two can never drift; the name beside it is
              therefore display-only. Editing that name by hand used to be
              possible and was the one way to produce an invoice that shows one
              supplier in the list and belongs to another in the ledger. */}
          <div>
            <PipelineRow
              stage={pipelineStage}
              onOpen={onOpenPipeline}
              onView={onOpenPipelineView}
            />
            <Lbl t="שיוך לספק" />
            <SearchableSelect
              value={form.supplierId}
              onChange={handleSupplier}
              placeholder="-- בחר --"
              options={suppliersData.map(s => ({
                value: s.id,
                label: s.name,
                keywords: (s as { hp?: string }).hp,
              }))}
            />
            <p style={{ margin: '3px 2px 0', fontSize: '11.5px', color: 'var(--ds-muted)' }}>
              חיפוש לפי שם או ח.פ. · שינוי כאן מעביר את החשבונית לכרטסת של הספק הנבחר
            </p>
          </div>

          <Row2>
            <TSelect label="קטגוריה" value={form.category} onChange={set('category')} options={catOptions} />
            {/* The checkbox has no label line above it, so on its own it floats to
                the top of the row while the select sits under its label. Pin it to
                the bottom so the two read as one line. */}
            <div style={{ display: 'flex', alignItems: 'flex-end' }}>
              <div style={{ width: '100%' }}>
                <TCheckbox label="האם החזר חלקי" checked={form.isPartialReturn} onChange={set('isPartialReturn')} />
                {/* It used to be dropped by the API and never saved. It saves now, and
                    the server re-files the Drive copy — say so before she presses save. */}
                {form.isPartialReturn !== (invoice.isPartialReturn ?? false) && (
                  <p style={{ margin: '6px 0 0', fontSize: '12px', color: 'var(--ds-st-done)', lineHeight: 1.5 }}>
                    {form.isPartialReturn
                      ? 'בשמירה הקובץ יעבור בדרייב לתיקיית "החזר חלקי" של החודש'
                      : 'בשמירה הקובץ יחזור בדרייב לתיקיית החודש'}
                  </p>
                )}
              </div>
            </div>
          </Row2>
          <TTextarea label="פירוט שורות" value={form.lineDetails} onChange={set('lineDetails')} />
        </Group>

        {/* 2 – סכומים */}
        <Group id="amounts" title="סכומים">
          <Row2>
            <TInput label='סכום לפני מע"מ (₪)' value={String(form.amountBeforeVat || '')} onChange={set('amountBeforeVat')} type="number" step="0.01" />
            <TInput label='מע"מ (₪)' value={String(form.vat || '')} onChange={set('vat')} type="number" step="0.01" />
          </Row2>
          {/* The total is EDITABLE and works in both directions: type the gross that
              appears on the document and net + VAT are derived from it; type either
              of those and the gross recomputes. Deliberately NOT tightened with the
              rest of the form — it is the figure the whole screen is about. */}
          <div style={{
            background: 'var(--ds-th-bg)', border: '1.5px solid var(--ds-tint-error-2)', borderRadius: '12px',
            padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px',
          }}>
            <input
              type="number"
              step="0.01"
              value={String(form.amount || '')}
              onChange={e => set('amount')(e.target.value)}
              style={{
                fontSize: '24px', fontWeight: 600, color: 'var(--brand-primary)',
                background: 'white', border: '1.5px solid var(--ds-tint-error-2)', borderRadius: '10px',
                padding: '6px 12px', width: '190px', fontFamily: 'inherit', direction: 'ltr',
                textAlign: 'right',
              }}
            />
            <span style={{ fontSize: '14px', color: 'var(--ds-muted)', textAlign: 'left' }}>
              סכום כולל<br />
              <span style={{ fontSize: '12px' }}>
                ניתן לעריכה — המערכת תחשב לפי מע״מ {vatPercentFor(form.invoiceDate)}%
              </span>
            </span>
          </div>
          {/* Amounts are derived to the agora, so anything above half an agora is a
              real inconsistency in the document — not a rounding artefact. */}
          {Math.abs(total - (Number(form.amount) || 0)) > 0.005 && (
            <p style={{ margin: '6px 2px 0', fontSize: '12px', color: 'var(--ds-st-error)' }}>
              שים לב: סכום לפני מע״מ + מע״מ = {formatILS(total)}, ולא {formatILS(Number(form.amount) || 0)}
            </p>
          )}
        </Group>

        {/* 3 – מקור וסטטוס.
            Four small groups folded into one: who sent it, which email it came
            from, and how the ingest classified it are all the same question —
            where did this row come from — and none of it is read on a normal
            visit. Closed by default for that reason; the choice is remembered.

            Gone from here, and why:
            • "צפייה במסמך" — the document pane's "הגדל" opens the same modal.
            • "קישור לקובץ בדרייב" — the pane already opens it in a new tab, and
              nobody hand-edits a Drive URL that ingest wrote.
            • "קישור לתיקיית החודש" — now a button in the pane header.
            • "מזהה מייל" / "תאריך העלאה" — no DB column at all; useInvoices
              fills them with a constant '', so they were empty boxes on every
              invoice, always. */}
        <Group id="source" title="מקור" defaultOpen={false}>
          <Row2>
            <TInput label="שם השולח" value={form.senderName} onChange={set('senderName')} />
            <TInput label="כתובת מייל שולח" value={form.senderEmail} onChange={set('senderEmail')} type="email" />
          </Row2>
          <TInput label="נושא המייל" value={form.emailSubject ?? ''} readOnly />
          <Row2>
            <TInput label="תאריך ושעת קבלת מייל" value={form.emailReceivedAt} onChange={set('emailReceivedAt')} type="datetime-local" />
            {/* No status label (owner, 05.11: status labels only on customer orders). */}
            <div />
          </Row2>
          <Row2>
            <TSelect label="איכות פענוח" value={form.decodeQuality} onChange={set('decodeQuality')} options={QUALITIES} />
            <div />
          </Row2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '4px' }}>
            <TCheckbox label="כפילות" checked={form.isDuplicate} onChange={set('isDuplicate')} />
            <TCheckbox label="שגיאה" checked={form.hasError} onChange={set('hasError')} />
          </div>
          <TLink label="קישור למייל המקורי" value={form.originalEmailLink} onChange={set('originalEmailLink')} />
          {form.hasError && (
            <TLink label="קישור לשגיאה ב-N8N" value={form.n8nErrorLink} onChange={set('n8nErrorLink')} />
          )}
        </Group>

        </>)}

        {/* ── פריטים ────────────────────────────────────────────────────────
            Read off the document by the extractor and, until now, shown nowhere.
            The goods screen has displayed the delivery's table for a while; the
            invoice's own list was stored and invisible, which is the worst of
            both — nobody could check it and nobody could fix it. */}
        {(lineDraftOpen || (form.lineDetails ?? '').trim()) && (
          <div style={{ background: 'white', borderRadius: '14px', border: '1px solid var(--ds-border)', padding: '14px' }}>
            <div className="flex items-center gap-2" style={{ marginBottom: '7px' }}>
              <FileText size={15} style={{ color: 'var(--brand-primary)' }} />
              <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--brand-primary)' }}>פריטים בחשבונית</h3>
              {!lineDraftOpen && onSaveLineItems && (
                <button
                  type="button"
                  onClick={() => {
                    setLineDraft(parseLines((employee ? stripPrices(form.lineDetails ?? '') : form.lineDetails) ?? '').map(l => ({
                      ...newLine(), item: l.item, sku: l.sku, quantity: l.quantity, price: l.price,
                    })))
                    setLineDraftOpen(true)
                  }}
                  className="inline-flex items-center gap-1"
                  style={{ background: 'none', border: 'none', padding: 0, color: 'var(--brand-primary)', fontSize: '12px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
                ><Pencil className="w-3.5 h-3.5" />תיקון</button>
              )}
            </div>
            {lineDraftOpen ? (
              <>
                <LineItemsEditor lines={lineDraft} onChange={setLineDraft} isoDate={form.invoiceDate} />
                <div className="flex items-center gap-2" style={{ marginTop: '8px' }}>
                  <button
                    type="button"
                    onClick={async () => {
                      const text = linesToStored(lineDraft)
                      setForm(f => ({ ...f, lineDetails: text }))
                      setLineDraftOpen(false)
                      await onSaveLineItems?.(form.id, text)
                    }}
                    className="rounded-xl font-bold"
                    style={{ background: 'var(--brand-primary)', color: 'white', border: 'none', padding: '7px 14px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}
                  >שמירת הפריטים</button>
                  <button
                    type="button"
                    onClick={() => setLineDraftOpen(false)}
                    className="rounded-xl"
                    style={{ background: 'white', color: 'var(--ds-text-2)', border: '1px solid var(--ds-border)', padding: '7px 14px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}
                  >ביטול</button>
                </div>
              </>
            ) : (
              <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.6, whiteSpace: 'pre-wrap', color: 'var(--ds-text-2)' }}>
                {/* The item text carries the unit price inline — an employee reads it without. */}
                {employee ? stripPrices(form.lineDetails) : form.lineDetails}
              </p>
            )}
          </div>
        )}

        {/* 4 – הערות.
            At the BOTTOM, not the top, and that is the send buttons' doing: the
            owner asked for "exactly what statement reconciliation has", and a
            send-by-mail button does not belong beside the invoice number. Same
            block as StatementReconciliation's — textarea, save, two send buttons
            that are not wired yet, and a status line that says so. */}
        <div style={{ background: 'white', borderRadius: '14px', border: '1px solid var(--ds-border)', padding: '14px' }}>
          <div className="flex items-center gap-2" style={{ marginBottom: '7px' }}>
            <StickyNote size={15} style={{ color: 'var(--brand-primary)' }} />
            <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--brand-primary)' }}>הערות לחשבונית</h3>
            {/* Until the two send buttons below are wired, this is how the text
                gets out of the system: copy, and paste into the mail. */}
            <CopyButton text={form.notes ?? ''} title="העתקת ההערה" />
            <span style={{ marginInlineStart: 'auto', fontSize: '11.5px', color: 'var(--ds-muted)' }}>
              מופיעה גם בהערות הספק
            </span>
          </div>
          <textarea
            value={form.notes ?? ''}
            onChange={e => { setForm(f => ({ ...f, notes: e.target.value })); setNoteState('idle') }}
            placeholder="מה שצריך לזכור על החשבונית הזו…"
            style={{ ...BASE, minHeight: '58px', resize: 'vertical', lineHeight: 1.55, fontFamily: 'inherit' }}
          />
          <div className="flex flex-wrap items-center gap-2" style={{ marginTop: '8px' }}>
            <button
              type="button"
              onClick={saveNote}
              disabled={noteState === 'saving'}
              className="rounded-xl font-bold"
              style={{ background: 'var(--brand-primary)', color: 'white', border: 'none', padding: '7px 14px', fontSize: '13px', cursor: 'pointer', opacity: noteState === 'saving' ? 0.6 : 1, fontFamily: 'inherit' }}
            >שמירת הערה</button>
            {!employee && <>
            <button
              type="button"
              onClick={() => sendNote('mail')}
              disabled={!(form.notes ?? '').trim()}
              className="rounded-xl font-bold"
              style={{ background: 'white', color: 'var(--brand-primary)', border: '1px solid var(--brand-primary)', padding: '7px 14px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit', opacity: (form.notes ?? '').trim() ? 1 : 0.45 }}
            >שליחה במייל</button>
            <button
              type="button"
              onClick={() => sendNote('whatsapp')}
              disabled={!(form.notes ?? '').trim()}
              className="rounded-xl font-bold"
              style={{ background: 'white', color: 'var(--brand-primary)', border: '1px solid var(--brand-primary)', padding: '7px 14px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit', opacity: (form.notes ?? '').trim() ? 1 : 0.45 }}
            >שליחה בוואטסאפ</button>
            </>}
            <span style={{ marginInlineStart: 'auto', fontSize: '11.5px', color: noteState === 'error' ? 'var(--ds-st-error)' : 'var(--ds-muted)' }}>
              {noteState === 'saving' ? 'שומר…'
                : noteState === 'saved' ? 'ההערה נשמרה'
                : noteState === 'error' ? 'ההערה לא נשמרה — נסי שוב'
                : noteSent ?? ''}
            </span>
          </div>
          <NotActiveYet open={!!notActive} feature={notActive ?? undefined} onClose={() => setNotActive(null)} />
          {/* The record's note thread (demo): the conversation about THIS
              invoice, the field above shown first as its opening entry. */}
          <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--ds-border)' }}>
            <RecordNotesThread supplierId={invoice.supplierId || null} recordType="invoice" recordId={invoice.id} legacy={invoice.notes} />
          </div>
        </div>
      </div>
  )

  // Near-full width on a wide screen: the old 1480px cap left a broad empty
  // margin on either side while the document pane stayed small.
  return (
    <div dir="rtl" style={{ maxWidth: isWide ? '100%' : '800px', margin: '0 auto' }}>

      {saveError && (
        <div role="alert" style={{
          background: STATUS.red.bg, border: `1.5px solid ${STATUS.red.fg}`, borderRadius: '12px',
          padding: '10px 16px', marginBottom: '16px', fontSize: '14px', color: STATUS.red.fg,
        }}>
          {saveError}
        </div>
      )}

      {/* Low-confidence review banner — prominent, at the very top. Clears the
          red list border once the manager confirms the invoice was checked. */}
      {needsReviewConfirm && !employee && (
        <div
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
            background: STATUS.red.bg, border: `1.5px solid ${STATUS.red.fg}`, borderRadius: '12px',
            padding: '12px 16px', marginBottom: '16px',
          }}
        >
          <span style={{ fontSize: '14px', fontWeight: 600, color: STATUS.red.fg }}>
            חשבונית זו סומנה בוודאות פענוח נמוכה — ייתכן שהתאריך או הסכום שגויים. בדקי ואשרי.
          </span>
          <Button variant="primary" onClick={markReviewed} disabled={reviewing} style={{ flexShrink: 0 }}>
            <CheckCircle size={16} />
            {reviewing ? 'שומר…' : 'אישור — נבדק'}
          </Button>
        </div>
      )}

      {/* Top bar — three groups that sit together rather than three groups pushed
          into three corners. `space-between` on a wide desktop reads as deliberate
          spacing; on a tablet it is an empty middle with controls stranded at the
          edges, which is exactly how it looked on the shop's screen. Below the
          desktop width the row wraps into tidy lines instead. */}
      <div style={{
        display: 'flex',
        justifyContent: isWide ? 'space-between' : 'flex-start',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '10px',
        marginBottom: '20px',
      }}>
        <div style={{ display: employee ? 'none' : 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <Button variant="primary" onClick={() => save(form)} disabled={saving}>
            <Save size={16} />
            שמור
          </Button>
          <Button
            variant="ghost"
            onClick={() => setConfirmCredit(true)}
            title={isCredit
              ? 'החזרת המסמך לחשבונית חיוב — הסכומים יחזרו לחיוביים'
              : 'המסמך הוא למעשה זיכוי — הסכומים יהפכו לשליליים ויקזזו את יתרת הספק'}
          >
            <RotateCcw size={16} />
            {isCredit ? 'סמן כחשבונית חיוב' : 'סמן כזיכוי'}
          </Button>
          {onDelete && (
            <Button variant="danger" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={16} />
              מחק
            </Button>
          )}
        </div>

        <div style={{ textAlign: isWide ? 'center' : 'right', flex: isWide ? 1 : undefined }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: '10px',
            justifyContent: isWide ? 'center' : 'flex-start',
          }}>
            {/* Headline is the SUPPLIER's invoice number — that's what the owner
                matches against the paper document. The system id stays visible
                next to it, in a lighter weight, for support/lookup. */}
            <h2 style={{ margin: 0, fontSize: '19px', fontWeight: 600, color: 'var(--ds-text)' }}>
              {form.invoiceNumber || form.id}
            </h2>
            {form.invoiceNumber && (
              <span style={{ fontSize: '13px', color: 'var(--ds-muted)' }} title="מספר במערכת">
                {form.id}
              </span>
            )}
          </div>
          {form.supplier && form.supplierId && onOpenSupplier ? (
            <button
              type="button"
              onClick={() => onOpenSupplier(form.supplierId)}
              style={{
                margin: '3px 0 0', padding: 0, fontSize: '13px', color: 'var(--brand-primary)',
                background: 'transparent', border: 'none', cursor: 'pointer',
                textDecoration: 'underline', fontFamily: 'inherit',
              }}
              title="פתח כרטיס ספק"
            >
              {form.supplier}
            </button>
          ) : (
            <p style={{ margin: '3px 0 0', fontSize: '13px', color: 'var(--ds-muted)' }}>{form.supplier}</p>
          )}
        </div>

        <button
          onClick={onBack}
          style={{
            background: 'white', border: '1.5px solid var(--ds-border)', borderRadius: '12px',
            padding: '10px 16px', fontSize: '14px', color: 'var(--ds-text-2)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: '6px',
          }}
        >
          <ChevronRight size={16} />
          חזרה
        </button>
      </div>

      {/* Two panes: document (right, first in RTL source order) + fields (left). */}
      <div style={{
        display: 'flex', gap: '20px', alignItems: 'flex-start',
        flexDirection: isWide ? 'row' : 'column',
      }}>

        {!workOpen && renderDocPane(false)}
        {!workOpen && renderFields(false)}
      </div>

      <WorkMode open={workOpen} onClose={() => setWorkOpen(false)} title={`${form.supplier || ''} · חשבונית ${form.invoiceNumber || form.id}`}>
        <div dir="rtl" style={{ display: 'flex', gap: '14px', padding: '12px', height: '100%', boxSizing: 'border-box' }}>
          {renderDocPane(true)}
          {renderFields(true)}
        </div>
      </WorkMode>


      {/* Delete confirmation — Drive file is removed too, hence the explicit warning.
          Deletes by the ORIGINAL invoice.id, never form.id — belt-and-braces now
          that the id field is read-only. */}
      {confirmDelete && onDelete && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
          onClick={() => setConfirmDelete(false)}
        >
          <div
            style={{ background: 'white', borderRadius: '20px', width: '100%', maxWidth: '420px', padding: '32px', textAlign: 'center' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ fontSize: '44px', marginBottom: '12px' }}>🗑️</div>
            <h3 style={{ margin: '0 0 10px', fontSize: '18px', fontWeight: 700, color: 'var(--ds-text)' }}>
              מחיקת חשבונית
            </h3>
            <p style={{ margin: '0 0 24px', fontSize: '14px', color: 'var(--ds-text-2)', lineHeight: 1.6 }}>
              בטוחה שתרצי למחוק את החשבונית?{' '}
              <span style={{ color: 'var(--ds-st-error)', fontWeight: 600 }}>
                הפעולה תמחק גם את הקובץ מהדרייב ולא ניתנת לביטול.
              </span>
            </p>
            <div style={{ display: 'flex', gap: '8px' }}>
              <Button variant="danger" className="flex-1" onClick={() => onDelete(invoice.id)}>
                כן, מחק
              </Button>
              <Button variant="ghost" className="flex-1" onClick={() => setConfirmDelete(false)}>
                חזרה
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Credit-note conversion confirmation. Shows the concrete before → after
          total and the direction the supplier balance will move, because the
          balance shifts by twice the invoice amount. Reversible via the same
          button, so no destructive-action wording. */}
      {confirmCredit && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
          onClick={() => setConfirmCredit(false)}
        >
          <div
            style={{ background: 'white', borderRadius: '20px', width: '100%', maxWidth: '440px', padding: '32px', textAlign: 'center' }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ fontSize: '44px', marginBottom: '12px' }}>🔁</div>
            <h3 style={{ margin: '0 0 10px', fontSize: '18px', fontWeight: 700, color: 'var(--ds-text)' }}>
              {isCredit ? 'החזרה לחשבונית חיוב' : 'סימון כחשבונית זיכוי'}
            </h3>
            <p style={{ margin: '0 0 18px', fontSize: '14px', color: 'var(--ds-text-2)', lineHeight: 1.6 }}>
              {isCredit
                ? 'המסמך יחזור להיות חשבונית חיוב רגילה, והסכומים יחזרו להיות חיוביים.'
                : 'המסמך יסומן כזיכוי. הסכומים יהפכו לשליליים, כך שהזיכוי יקזז את יתרת הספק במקום להגדיל אותה.'}
            </p>

            <div style={{
              background: 'var(--ds-th-bg)', border: '1.5px solid var(--ds-tint-error-2)', borderRadius: '12px',
              padding: '14px 18px', marginBottom: '18px',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px',
            }}>
              <span style={{ fontSize: '18px', fontWeight: 600, color: 'var(--ds-muted)', textDecoration: 'line-through' }}>
                {formatILS(total)}
              </span>
              <ChevronRight size={18} color="var(--ds-muted)" />
              <span style={{ fontSize: '22px', fontWeight: 700, color: 'var(--brand-primary)' }}>
                {formatILS(isCredit ? Math.abs(total) : -Math.abs(total))}
              </span>
            </div>

            <p style={{ margin: '0 0 24px', fontSize: '13px', color: 'var(--ds-text-2)' }}>
              יתרת הספק {form.supplier ? `"${form.supplier}" ` : ''}
              {isCredit ? 'תגדל' : 'תקטן'} ב־{formatILS(Math.abs(total) * 2)}.
            </p>

            <div style={{ display: 'flex', gap: '8px' }}>
              <Button variant="primary" className="flex-1" onClick={() => convertToCredit(!isCredit)}>
                {isCredit ? 'כן, החזר לחיוב' : 'כן, סמן כזיכוי'}
              </Button>
              <Button variant="ghost" className="flex-1" onClick={() => setConfirmCredit(false)}>
                ביטול
              </Button>
            </div>
          </div>
        </div>
      )}

      {docPreview && (
        <PdfPreviewModal
          url={docPreview.url}
          previewSrc={docPreview.direct ? docPreview.url : undefined}
          onClose={() => setDocPreview(null)}
        />
      )}
    </div>
  )
}

// ── Invoice List ────────────────────────────────────────────────────────────

/** The way into "השוואת חשבוניות כפולות" from a row. It used to be a bare
 *  warning triangle, and the owner could not find it (28.11 DOC-04: "לא מוצאת
 *  כפתור השוואת כפילויות"). A word on it, and room to tap. */
function DupCompareButton({ onClick }: { onClick: (e: React.MouseEvent) => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="קיימת חשבונית נוספת עם אותו מספר לספק זה — פתיחת ההשוואה"
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0,
        background: 'var(--ds-tint-wait)', border: '1px solid var(--ds-tint-wait-line)', color: 'var(--ds-st-wait)', borderRadius: '8px',
        padding: '2px 8px', minHeight: 28, fontSize: '12px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
      }}
    >
      <AlertTriangle className="w-3.5 h-3.5" />
      השוואה
    </button>
  )
}

type Filter = 'all' | 'כפילויות'

interface DupModal { invoice: Invoice; pair: Invoice }

interface InvoicesProps {
  initialFilter?: Filter
  /** Opened from a home tile: start on what the tile counted. */
  initialPayFilter?: 'unpaid' | 'unmatched' | 'pre' | null
  controlledSelectedId?: string | null
  // Auto-open the duplicate-review modal for this invoice on mount.
  // Used by duplicate_invoice alerts so the user lands on the popup, not on the detail view.
  initialDuplicateInvoiceId?: string | null
  onOpenInvoice?: (id: string) => void
  onCloseInvoice?: () => void
  onOpenSupplier?: (supplierId: string) => void
  /** Land on the goods row this invoice belongs to — the other end of "פתיחת
   *  הפייפליין". Absent (basic tier has no goods screen) = the badge alone. */
  onOpenDelivery?: (deliveryNoteId: string) => void
  // Fired after a duplicate pair is resolved (deleted / marked primary / approved)
  // so the parent can clean up the alert(s) that referenced the pair and, when
  // the modal was opened from a duplicate alert, navigate back to where we came from.
  onDuplicateResolved?: (info: DuplicateResolution) => void
  // Fired when the duplicate modal is closed WITHOUT resolving (X / cancel /
  // backdrop) but only when it was deep-linked from an alert — so the parent can
  // return to the alerts page instead of stranding the user on the invoices list.
  onDuplicateDismissed?: () => void
}

// Identifying info for a resolved duplicate pair — enough for the parent to match
// any alert(s) that point at it (by invoice id, or by supplier + invoice number).
export interface DuplicateResolution {
  invoiceNumber: string
  supplierId: string
  ids: string[]
  /** Both rows of the pair, for alertRefersToInvoice (ids AND Gmail message id). */
  invoices: Invoice[]
  fromAlert: boolean
}

// ── Payment ↔ invoice matching on the list (DEMO, 31.10.2026) ──────────────
// Production renders the screen exactly as before and never reads
// `invoice_payments` (the table exists only in the demo so far).
type MatchingData = PaidMarks

export default function Invoices(props: InvoicesProps) {
  return <InvoicesWithMatching {...props} />
}

function InvoicesWithMatching(props: InvoicesProps) {
  const matching = usePaidMarks()
  return <InvoicesScreen {...props} matching={matching} />
}

const isoDay = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso)
const PRE_TRACKING_STRIPE = 'repeating-linear-gradient(135deg, var(--ds-cat-violet-bg) 0 10px, var(--ds-surface) 10px 20px)'

function InvoicesScreen({
  initialFilter = 'all', initialPayFilter = null, controlledSelectedId, initialDuplicateInvoiceId,
  onOpenInvoice, onCloseInvoice, onOpenSupplier, onOpenDelivery,
  onDuplicateResolved, onDuplicateDismissed, matching,
}: InvoicesProps & { matching?: MatchingData }) {
  const { data: serverInvoices, loading, error, update: updateInvoice, updateStatus, remove: removeInvoice, openPipeline, saveLineItems } = useInvoices()
  // Read-only: which pipeline (if any) this invoice already belongs to.
  // `reload` matters: opening a pipeline writes a delivery row, and without
  // re-reading here the button appeared to do nothing — this screen holds its own
  // copy of the list, separate from the goods screen's.
  const { data: pipelineNotes, reload: reloadNotes } = useDeliveryNotes()
  const { deliveriesFor, reload: reloadLinks } = useDeliveryLinks()
  // ── The notes panel follows the supplier you are looking at ───────────────
  // The owner: "אם אני בחשבונית של הדפסות רימון אני אוכל לפתוח מהצד את ההערות
  // של הדפסות רימון." Declared here rather than threaded through Layout: only
  // this screen knows which invoice is open, and the panel is mounted once.
  // `null` while the LIST is showing — a note has to belong to someone, and a
  // list is about everyone.
  // Suppliers flagged "בהסדר תשלום" → their invoices get an informational tag (display-only).
  const { data: suppliersData } = useSuppliers()
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [internalSelected, setInternalSelected] = useState<Invoice | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>(initialFilter)
  const [dupModal, setDupModal] = useState<DupModal | null>(null)
  // Which side of the duplicate pair the user chose to delete (null = no pending delete).
  const [deleteTarget, setDeleteTarget] = useState<'invoice' | 'pair' | null>(null)
  // Source-document preview shown INSIDE the duplicate popup (in-app modal, not a new tab).
  const [dupDocPreview, setDupDocPreview] = useState<{ url: string; previewSrc?: string } | null>(null)
  // A pair decision in flight (blocks a second click) and its failure. The modal
  // stays open until the write lands: closing first and swallowing the error is
  // how a failed decision used to vanish with the alerts already marked resolved.
  const [dupBusy, setDupBusy] = useState(false)
  const [dupError, setDupError] = useState<string | null>(null)

  useEffect(() => {
    setInvoices(serverInvoices)
  }, [serverInvoices])

  const isMobile = useIsMobile()
  const isTablet = useIsTablet()
  // The filter strip and the search box share a row only when both still fit.
  const isWideList = !isMobile && !isTablet

  const selected     = controlledSelectedId !== undefined
    ? (invoices.find(inv => inv.id === controlledSelectedId) ?? null)
    : internalSelected
  // Declared unconditionally (a hook cannot live behind the `if (selected)`
  // below), and `null` while the list is showing.
  useNotesTarget(selected?.supplierId ?? null, selected?.supplier ?? '')
  const openInvoice  = (inv: Invoice) => onOpenInvoice  ? onOpenInvoice(inv.id)  : setInternalSelected(inv)
  const closeInvoice = ()             => onCloseInvoice ? onCloseInvoice()        : setInternalSelected(null)

  // Supplier ids flagged "בהסדר תשלום". Purely informational — drives a small tag
  // next to the invoice status; it does NOT change the accounting status or filters.
  const arrangementSupplierIds = useMemo(
    () => new Set(
      suppliersData
        .filter(s => (s as { paymentArrangement?: boolean }).paymentArrangement)
        .map(s => s.id),
    ),
    [suppliersData],
  )
  const isArrangement = (inv: Invoice) => arrangementSupplierIds.has(inv.supplierId)

  // ── Matching (demo) ──────────────────────────────────────────────────────
  const startDate = matching?.startDate ?? null
  const payStateOf = useMemo(() => {
    const m = new Map<string, PaidState>()
    if (!matching) return m
    for (const inv of invoices) m.set(inv.id, matching.stateOf(inv))
    return m
  }, [invoices, matching])
  const decisions = useMemo<PaymentDecision[]>(
    () => matching
      ? unmatchedPayments(matching.payments.map(paymentRow), invoices.map(invoiceRow), matching.links, matching.startDate)
      : [],
    [invoices, matching])
  const [payFilter, setPayFilter] = useState<'unpaid' | 'unmatched' | 'pre' | null>(initialPayFilter)
  const [pickFor, setPickFor] = useState<PaymentDecision | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [linkBusy, setLinkBusy] = useState(false)
  const [linkErr, setLinkErr] = useState<string | null>(null)
  const decisionSuppliers = new Set(decisions.map(d => String(d.payment.supplier_id ?? '')))
  const isUnpaid = (inv: Invoice) => payStateOf.get(inv.id)?.kind === 'unpaid' && !inv.isDuplicate
  const matchesPayFilter = (inv: Invoice) =>
    !payFilter ? true
      : payFilter === 'unpaid' ? isUnpaid(inv)
      : payFilter === 'pre' ? payStateOf.get(inv.id)?.kind === 'pre_tracking'
      : isUnpaid(inv) && decisionSuppliers.has(inv.supplierId)
  const linkMany = async (paymentId: string, invoiceIds: string[]) => {
    if (!matching) return
    setLinkBusy(true)
    setLinkErr(null)
    try {
      for (const id of invoiceIds) await matching.link(id, paymentId)
      setPickFor(null)
      setPicked(new Set())
    } catch (e) {
      setLinkErr(e instanceof Error ? e.message : 'השיוך נכשל')
    } finally {
      setLinkBusy(false)
    }
  }

  // ── duplicate helpers ────────────────────────────────────────────────────
  // A blank number is not a number: two numberless invoices of one supplier are
  // not a pair, they are two invoices nobody could read the number of.
  //
  // Looked up through an index built once per invoice list. It used to be an
  // `invoices.find` for every flagged invoice on every render — quadratic in the
  // size of the table, and this screen renders on every search keystroke.
  const byNumber = useMemo(() => {
    const m = new Map<string, Invoice[]>()
    for (const i of invoices) {
      if (!i.invoiceNumber) continue
      const k = `${i.supplierId}|${i.invoiceNumber}`
      const list = m.get(k)
      if (list) list.push(i)
      else m.set(k, [i])
    }
    return m
  }, [invoices])
  const getDupPair = (inv: Invoice): Invoice | undefined =>
    inv.invoiceNumber
      ? byNumber.get(`${inv.supplierId}|${inv.invoiceNumber}`)?.find(i => i.id !== inv.id)
      : undefined

  // Ingest flags only the one that arrived SECOND. The duplicates view has to show
  // the pair, so the earlier one is pulled in alongside it — a duplicate with one
  // side missing is not something anyone can decide about.
  const dupIds = new Set<string>()
  for (const inv of invoices) {
    if (inv.duplicateFlag !== 'כפילות אפשרית') continue
    const pair = getDupPair(inv)
    if (!pair) continue
    dupIds.add(inv.id)
    dupIds.add(pair.id)
  }
  const dupCount = invoices.filter(i => i.duplicateFlag === 'כפילות אפשרית' && dupIds.has(i.id)).length

  // Auto-open the dup modal when arriving from a duplicate-invoice alert.
  // Runs once the invoice list has loaded (so getDupPair can find the pair).
  useEffect(() => {
    if (!initialDuplicateInvoiceId) return
    if (invoices.length === 0) return
    if (dupModal) return  // already open — don't reopen if user closed and the prop hasn't changed
    const inv = invoices.find(i => i.id === initialDuplicateInvoiceId)
    if (!inv) return
    const pair = getDupPair(inv)
    if (!pair) return
    setDupModal({ invoice: inv, pair })
    setDeleteTarget(null)
    setDupError(null)
  // getDupPair closes over invoices, so listing invoices is enough
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDuplicateInvoiceId, invoices])

  const openDupModal = (inv: Invoice, e: React.MouseEvent) => {
    e.stopPropagation()
    const pair = getDupPair(inv)
    if (!pair) return
    setDupModal({ invoice: inv, pair })
    setDeleteTarget(null)
    setDupError(null)
  }

  // Open the ACTUAL source document (PDF/image) for one invoice of the pair in the
  // app's in-page preview modal (NOT a new browser tab). Prefer a signed Storage
  // URL (private "documents" bucket), else the Drive file. Raw scan, not the parsed page.
  const openInvoiceSource = async (inv: Invoice) => {
    const path = (inv.storage_url ?? '').trim()
    if (path && !/^https?:\/\//i.test(path)) {
      const { data, error } = await supabase.storage.from('documents').createSignedUrl(path, 120)
      if (!error && data?.signedUrl) { setDupDocPreview({ url: data.signedUrl, previewSrc: data.signedUrl }); return }
    }
    const url = path && /^https?:\/\//i.test(path) ? path : (inv.driveFileLink ?? '').trim()
    if (url) { setDupDocPreview({ url }); return }
    alert('לא ניתן לפתוח את הקובץ כעת')
  }

  // Close the modal without resolving (X / cancel / backdrop). When we got here
  // from a duplicate alert, also return to the alerts page — same as resolving —
  // instead of leaving the user stranded on the invoices list. When the modal
  // was opened by the user browsing invoices, just close it and stay put.
  const closeDupModal = () => {
    if (dupBusy) return
    setDupModal(null)
    setDupError(null)
    setDeleteTarget(null)
    if (initialDuplicateInvoiceId) onDuplicateDismissed?.()
  }

  // Describe the pair currently shown in the modal so the parent can find and
  // remove any alert(s) that reference it once it's resolved.
  const resolutionInfo = (saved: DupModal): DuplicateResolution => ({
    invoiceNumber: saved.invoice.invoiceNumber || saved.pair.invoiceNumber || '',
    supplierId:    saved.invoice.supplierId || saved.pair.supplierId || '',
    ids:           [saved.invoice.id, saved.pair.id],
    invoices:      [saved.invoice, saved.pair],
    // We only auto-navigate back when the modal was deep-linked from an alert.
    fromAlert:     !!initialDuplicateInvoiceId,
  })

  // Delete the invoice the user chose to discard. resolutionInfo carries BOTH ids
  // so the parent resolves every alert pointing at the pair.
  //
  // Row deletion path:
  //   1. hadas-api DELETE /invoices/:id — the production path (Drive-aware; Drive
  //      is now skipped gracefully when unconfigured).
  //   2. Fallback: if that fails (e.g. hadas-api not deployed in dev), delete the
  //      row directly via the Supabase client. This requires the manager
  //      invoices-DELETE RLS policy (migration *_invoices_manager_delete_rls.sql);
  //      without it the row can't be removed from the browser.
  // The paired alerts are resolved ONLY once the row is actually gone — resolving
  // them after a failed delete left a live duplicate with no alert pointing at it.
  const handleDeleteDuplicate = async () => {
    if (!dupModal || !deleteTarget || dupBusy) return
    const saved  = dupModal
    const victim = deleteTarget === 'pair' ? saved.pair : saved.invoice
    setDupBusy(true)
    setDupError(null)
    let deleted = false
    let reason  = ''
    try {
      await removeInvoice(victim.id)
      deleted = true
    } catch (e) {
      console.warn('[dup delete] hadas-api delete unavailable, trying direct delete:', e)
      reason = e instanceof Error ? e.message : String(e)
      // `.select()` so a delete that RLS silently filtered to zero rows counts as
      // a failure — supabase-js reports that as success with an empty list.
      const { data, error } = await supabase.from('invoices').delete().eq('id', victim.id).select('id')
      if (error) {
        console.warn('[dup delete] direct delete failed (needs invoices-delete RLS policy):', error.message)
        reason = error.message
      } else if (data && data.length > 0) {
        deleted = true
      }
    }
    setDupBusy(false)
    if (!deleted) {
      setDupError(`המחיקה נכשלה — שתי החשבוניות נשארו במקומן.${reason ? ` (${reason})` : ''}`)
      return
    }
    setInvoices(prev => prev.filter(i => i.id !== victim.id))
    setDupModal(null)
    setDeleteTarget(null)
    setDupDocPreview(null)
    // Resolve BOTH paired alerts — the alerts-domain outcome the super-rule requires.
    onDuplicateResolved?.(resolutionInfo(saved))
  }

  const handleApproveAll = async () => {
    if (!dupModal || dupBusy) return
    const saved = dupModal
    setDupBusy(true)
    setDupError(null)
    // isDuplicate, not duplicateFlag: duplicateFlag is derived on read and the API
    // has no column for it, so this used to send an empty update, get a 400, and
    // leave both rows flagged with the alerts still open.
    try {
      await Promise.all([
        // Both rows carry duplicate_ok IN THE SAME UPDATE that clears the flag:
        // two unflagged rows with one number is exactly what the database's
        // one-number-per-supplier index refuses (migration 20261129000000).
        updateInvoice(saved.invoice.id, { isDuplicate: false, duplicateOk: true }),
        updateInvoice(saved.pair.id,    { isDuplicate: false, duplicateOk: true }),
      ])
    } catch (e) {
      // Shown in the modal, which stays open; the alerts stay open with it.
      setDupError(`האישור נכשל — הכפילות לא סומנה כתקינה. (${e instanceof Error ? e.message : String(e)})`)
      return
    } finally {
      setDupBusy(false)
    }
    setDupModal(null)
    onDuplicateResolved?.(resolutionInfo(saved))
  }

  // "הצג עוד 100" — before the early return below, as every hook must be.
  const pager = useShowMore(`${search}|${filter}|${payFilter ?? ''}`)

  if (selected) {
    // BOTH sides of the link are read: the mirror column `invoice_id` and the
    // many-to-many table that is the actual truth. Reading only the mirror is what
    // made a freshly opened pipeline look like nothing had happened.
    const linkedNoteIds = deliveriesFor(selected.id)
    const pipelineNote = pipelineNotes.find(n =>
      n.linkedInvoiceId === selected.id || linkedNoteIds.includes(n.id))
    return (
      <InvoiceDetail
        invoice={selected}
        needsReviewConfirm={isLowConfidence(selected)}
        onMarkReviewed={async () => {
          try {
            await updateStatus(selected.id, STATUS_REVIEWED)
          } catch {
            // hook sets error state
          }
        }}
        onBack={closeInvoice}
        onOpenSupplier={onOpenSupplier}
        pipelineStage={pipelineNote?.stage ?? null}
        // Guarded, not merely absent: a link into a screen the viewer's tier does
        // not include advertises a feature that cannot be opened.
        onOpenPipelineView={
          pipelineNote && onOpenDelivery && tierAllows('deliveries')
            ? () => onOpenDelivery(pipelineNote.id)
            : undefined
        }
        onOpenPipeline={async () => {
          await openPipeline(selected.id)
          await Promise.all([reloadNotes(), reloadLinks()])
        }}
        onDelete={async (id) => {
          closeInvoice()
          try {
            await removeInvoice(id)
          } catch {
            // hook sets error state
          }
        }}
        // Close only once the write has landed. A rejection propagates to the
        // detail screen, which stays open with the edits and says it did not save.
        onSave={async (changes) => {
          await updateInvoice(changes.id, changes)
          closeInvoice()
        }}
        // Notes save in place — no closeInvoice(), and the error is rethrown so
        // the note box can show that it did not save.
        onSaveNotes={async (id, notes) => { await updateInvoice(id, { notes }) }}
        onSaveLineItems={saveLineItems}
      />
    )
  }

  const filtered = invoices
    .filter(inv => {
      const q = search.toLowerCase()
      const matchSearch = (inv.supplier || '').toLowerCase().includes(q) || (inv.id || '').toLowerCase().includes(q) ||
        (inv.invoiceNumber || '').toLowerCase().includes(q)
      const matchFilter = filter === 'all' ? true : dupIds.has(inv.id)
      return matchSearch && matchFilter && matchesPayFilter(inv)
    })
    // Newest INGESTED first: order by created_at (ingestion time), falling back
    // to email-received time then invoice date. All are ISO strings (full ISO
    // timestamp / YYYY-MM-DD), so a string compare sorts chronologically;
    // reverse it for descending (newest at the top). Note: this is row ORDER
    // only — the displayed date column still shows invoiceDate.
    .sort(newestFirst)
    // In the duplicates view the two halves of a pair sit next to each other.
    .sort((a, b) => filter !== 'כפילויות' ? 0
      : `${a.supplierId}|${a.invoiceNumber}`.localeCompare(`${b.supplierId}|${b.invoiceNumber}`))

  const pageRows = pager.apply(filtered)

  // Mirrors the Returns table: multiple flexible columns so extra width is
  // shared between them, never absorbed by a single column. That kills the
  // "supplier on the right, everything else clumped on the left" gap.
  // Amount and status keep fixed widths so numbers and badges stay tight.
  // The demo shows the delivery note each invoice points at (the 21.10
  // prototype's two-way link; 26.10.2026, demo only).
  const showNoteCol = !isMobile && !isTablet
  // The payment-status column (demo). On a phone the chip rides under the
  // supplier's name instead of taking a column of its own.
  const showPayCol = !!matching && !isMobile
  const PAY_W = '190px'
  const COL = isMobile
    ? '1fr 110px 90px'
    : isTablet
      ? `1.5fr 1fr 110px 100px${showPayCol ? ` ${PAY_W}` : ''}`
      : showNoteCol ? `1.5fr 1fr 1fr 130px 120px 100px${showPayCol ? ` ${PAY_W}` : ''}` : '1.5fr 1fr 1fr 120px 100px'
  const MIN_W = isMobile ? '360px'
    : isTablet ? (showPayCol ? '810px' : '620px')
    : showNoteCol ? (showPayCol ? '1140px' : '950px') : '820px'

  const unpaidList = invoices.filter(isUnpaid)
  const unpaidTotal = unpaidList.reduce((a, i) => a + (Number(i.amount) || 0), 0)
  const preCount = invoices.filter(i => payStateOf.get(i.id)?.kind === 'pre_tracking').length
  const supplierName = (id: unknown) => suppliersData.find(sp => sp.id === String(id ?? ''))?.name ?? ''


  // Exclude possible-duplicate invoices from the headline total so a flagged
  // duplicate can't double-count the amount. Credit notes (negative) still net in.
  const total = invoices
    .filter(i => !i.isDuplicate)
    .reduce((s, i) => s + (Number(i.amount) || 0), 0)

  if (loading && invoices.length === 0) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2" style={{ borderColor: 'var(--brand-primary)' }} />
      </div>
    )
  }

  return (
    <div className="space-y-5" dir="rtl">
      {error && (
        <div className="rounded-xl p-3 text-sm text-right" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' }}>
          לא ניתן לטעון נתונים מהשרת — מוצגים נתוני ברירת מחדל
        </div>
      )}

      {/* Header — same shape as Returns: text block, right-aligned */}
      <div className="text-right">
        <p className="text-gray-500 mt-0.5" style={{ fontSize: '14px' }}>
          {invoices.length} חשבוניות במערכת
        </p>
      </div>

      {matching && !startDate && (
        <div className="rounded-xl p-3 text-sm text-right" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' }}>
          לא נקבע תאריך תחילת מעקב (בהגדרות). אפשר לסמן ״שולם״ על כל חשבונית גם בלעדיו.
        </div>
      )}
      {matching && startDate && (
        <>
          <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
            {([
              { key: 'unpaid' as const, label: `לא סומנו כשולמו (מאז ${isoDay(startDate)})`, value: String(unpaidList.length), sub: formatILS(unpaidTotal), tone: STATUS.orange.fg },
              { key: 'unmatched' as const, label: 'תשלומים שעוד לא סומנו', value: String(decisions.length), sub: decisions.length ? 'הצעות לסימון — למטה' : 'כל התשלומים סומנו', tone: 'var(--ds-st-wait)' },
              { key: 'pre' as const, label: 'לפני תחילת המעקב', value: String(preCount), sub: 'לא נבדקו מול תשלומים', tone: PRE_TRACKING_BG },
            ]).map(t => (
              <button
                key={t.key}
                type="button"
                onClick={() => setPayFilter(payFilter === t.key ? null : t.key)}
                className="bg-white rounded-2xl border p-4 text-right"
                style={{ borderColor: payFilter === t.key ? t.tone : 'var(--ds-border)', boxShadow: payFilter === t.key ? `inset 0 0 0 1px ${t.tone}` : undefined, minHeight: 44, cursor: 'pointer' }}
              >
                <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--ds-text-2)' }}>{t.label}</div>
                <div style={{ fontSize: '24px', fontWeight: 800, color: t.tone, marginTop: '2px' }}>{t.value}</div>
                <div style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>{t.sub}</div>
              </button>
            ))}
          </div>
          {payFilter && (
            <div className="text-sm" style={{ color: 'var(--ds-text-2)' }}>
              {payFilter === 'unmatched' ? 'מוצגות חשבוניות פתוחות של ספקים שיש להם תשלום שלא הותאם.' : 'הרשימה מסוננת לפי האריח שנבחר.'}{' '}
              <button type="button" onClick={() => setPayFilter(null)} style={{ color: 'var(--brand-primary)', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', minHeight: 44, fontFamily: 'inherit' }}>הצג הכול</button>
            </div>
          )}

          {decisions.length > 0 && (
            <div className="bg-white rounded-2xl border" style={{ borderColor: 'var(--ds-tint-wait-line)', padding: '14px 16px' }}>
              <div className="flex items-center gap-2" style={{ marginBottom: '8px' }}>
                <AlertTriangle className="w-5 h-5" style={{ color: 'var(--ds-st-wait-dot)' }} />
                <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: 'var(--ds-st-wait)' }}>תשלומים לסימון</h3>
                <span style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>
                  {decisions.length} תשלומים מאז {isoDay(startDate)} שעוד לא סומנו על חשבונית. המערכת לא משייכת לבד — רק מציעה
                </span>
              </div>
              <div className="flex flex-col" style={{ gap: '8px' }}>
                {decisions.map(d => {
                  const p = d.payment
                  const pid = String(p.id)
                  return (
                    <div key={pid} className="flex items-center flex-wrap rounded-xl" style={{ gap: '8px', padding: '8px 10px', background: 'var(--ds-tint-wait)' }}>
                      <div style={{ fontSize: '13.5px', flex: '1 1 260px', minWidth: 0 }}>
                        <b>{supplierName(p.supplier_id)}</b> · תשלום · <b>{formatILS(Number(p.amount) || 0)}</b> · {isoDay(String(p.payment_date ?? ''))}
                        {p.payment_type ? <span style={{ color: 'var(--ds-text-2)' }}> · {String(p.payment_type)}</span> : null}
                        <div style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>
                          {d.candidates.length >= 2
                            ? `${d.candidates.length} חשבוניות פתוחות באותו סכום — לאיזו שייך?`
                            : d.candidates.length === 1
                              ? 'חשבונית אחת באותו סכום — אפשר לסמן בלחיצה'
                              : 'אין חשבונית באותו סכום — אולי תשלום על כמה חשבוניות, או תשלום חלקי'}
                        </div>
                      </div>
                      {d.candidates.map(c => (
                        <Button key={String(c.id)} size="sm" style={{ minHeight: 44 }} disabled={linkBusy}
                          onClick={() => void linkMany(pid, [String(c.id)])}>
                          שייך ל-{String(c.invoice_number || c.id)}
                        </Button>
                      ))}
                      {/* Always offered (owner, 28.11 MON-02: "אין אופציה של בחירה
                          מרובה"): one payment can close several invoices, even when
                          two of them happen to carry its exact amount. */}
                      <Button size="sm" variant="outline" style={{ minHeight: 44 }} disabled={linkBusy}
                        onClick={() => { setPicked(new Set()); setLinkErr(null); setPickFor(d) }}>
                        {d.candidates.length ? 'בחירה מרובה…' : 'בחירת חשבוניות…'}
                      </Button>
                    </div>
                  )
                })}
              </div>
              {linkErr && !pickFor && <p style={{ margin: '8px 0 0', fontSize: '12.5px', color: 'var(--ds-st-error)' }}>{linkErr}</p>}
            </div>
          )}
        </>
      )}

      {/* Stats */}
      <SummaryCards items={[
        { label: 'סה"כ סכום',        value: formatILS(total),                       Icon: Wallet,      tone: 'brand' },
        { label: 'חשבוניות',          value: String(invoices.length),                Icon: FileText,    tone: 'neutral' },
        { label: 'כפילויות',          value: String(dupCount),                       Icon: Copy,        tone: 'orange' },
      ]} />

      {/* v2: the tabs, the search, the notices about the list and the list itself
          sit in ONE white surface (29.11.2026). Same order, same words. */}
      <div style={listSurface}>
      <div style={listSurfaceHead}>
      {/* Filters + Search — side by side only where both actually fit. Below that
          they shared a row, the tab strip broke apart and the search box shrank to
          a slot nobody could read. A tablet is squarely in "below that". */}
      <div
        style={{
          display: 'flex',
          gap: '10px',
          alignItems: isWideList ? 'flex-start' : 'stretch',
          flexDirection: isWideList ? 'row' : 'column',
        }}
      >
        <FilterTabs
          tabs={(['all', 'כפילויות'] as Filter[])
            .map(f => ({
              key: f,
              label: f === 'all' ? 'הכל' : f,
              count: f === 'כפילויות' ? dupCount : 0,
            }))}
          value={filter}
          onChange={setFilter}
          style={{ flex: isWideList ? 1 : undefined, minWidth: 0 }}
        />
        <div
          className="flex items-center gap-2 flex-1 bg-white rounded-xl border px-4"
          style={{ borderColor: 'var(--ds-border)', minHeight: '44px' }}
        >
          <Search className="w-4 h-4 text-gray-400 flex-shrink-0" />
          <input
            type="text"
            placeholder="חיפוש לפי ספק או מספר חשבונית..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="flex-1 bg-transparent outline-none text-gray-700 text-right"
            style={{ fontSize: '15px' }}
          />
        </div>
      </div>

      {/* Duplicate warning banner — RTL: icon + warning text pinned to the
          RIGHT (first in document order), action button on the LEFT. */}
      {dupCount > 0 && filter !== 'כפילויות' && (
        <div
          className="rounded-2xl p-4 border flex items-center justify-between cursor-pointer"
          style={{ background: 'var(--ds-tint-wait)', borderColor: 'var(--ds-tint-wait-line)' }}
          onClick={() => setFilter('כפילויות')}
        >
          {/* RIGHT (first in RTL): icon + warning text */}
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
              style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait-dot)' }}>
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="text-right">
              <p className="font-bold text-sm" style={{ color: 'var(--ds-st-wait)' }}>
                נמצאו {dupCount} חשבוניות עם מספר כפול אפשרי
              </p>
              <p className="text-xs text-gray-500 mt-0.5">יש לבדוק ולאשר או למחוק לפני סגירת חודש</p>
            </div>
          </div>
          {/* LEFT (last in RTL): action button */}
          <button
            className="px-4 py-2 rounded-xl text-sm font-bold text-white flex-shrink-0"
            style={{ background: 'var(--ds-st-wait-dot)' }}
          >
            לבדיקה ←
          </button>
        </div>
      )}

      {filter === 'כפילויות' && dupCount > 0 && (
        <p className="text-sm" style={{ margin: 0, color: 'var(--ds-st-wait)' }}>
          לחיצה על שורה (או על "השוואה") פותחת את שתי החשבוניות זו מול זו — שם מוחקים אחת או מאשרים ששתיהן תקינות.
        </p>
      )}

      </div>
      {/* List — same shape as the Returns table */}
      <div style={tableInSurface}>
        {filtered.length === 0 ? (
          <div className="py-16 text-center text-gray-400">
            <FileText className="w-10 h-10 mx-auto mb-3 opacity-30" />
            <p style={{ fontSize: '16px' }}>לא נמצאו חשבוניות</p>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            {/* Column headers */}
            <div
              style={{ ...tableHeadRow, display: 'grid', gridTemplateColumns: COL, minWidth: MIN_W }}
            >
              <span style={tableHeadCell}>ספק</span>
              {!isMobile && <span style={tableHeadCell}>מסמך · תאריך</span>}
              {!isMobile && !isTablet && <span style={tableHeadCell}>קטגוריה</span>}
              {showNoteCol && <span style={tableHeadCell}>תעודת משלוח</span>}
              <span style={tableHeadCell}>סכום</span>
              <span className="text-center" style={tableHeadCell}>&nbsp;</span>
              {showPayCol && <span style={tableHeadCell}>תשלום</span>}
            </div>

            {/* Data rows — the first SHOW_STEP, then "הצג עוד" */}
            {pageRows.visible.map((inv, index) => {
              const lowConf   = isLowConfidence(inv)
              const flags = [
                inv.isDuplicate      && { label: 'כפילות',       bg: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' },
                inv.hasError         && { label: 'שגיאה',         bg: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' },
              ].filter(Boolean) as { label: string; bg: string; color: string }[]
              const payState = payStateOf.get(inv.id)
              const pre = payState?.kind === 'pre_tracking'
              const rowBg = pre ? PRE_TRACKING_STRIPE : 'transparent'

              return (
                <div
                  key={inv.id}
                  className="grid items-center transition-colors cursor-pointer"
                  style={{
                    ...tableRow(index === 0),
                    display: 'grid',
                    gridTemplateColumns: COL,
                    minWidth: MIN_W,
                    // Low parse-confidence → full fixed-red border to flag for review.
                    ...(lowConf ? { border: `2px solid ${STATUS.red.fg}`, borderRadius: 8 } : {}),
                    // Before the matching start date (demo): lightly striped, so the
                    // row cannot be mistaken for one the system has checked.
                    ...(pre ? { background: rowBg } : {}),
                  }}
                  // In the duplicates view a row's job is the comparison, so a
                  // click opens it (28.11 DOC-04); elsewhere it opens the invoice.
                  onClick={e => (filter === 'כפילויות' && dupIds.has(inv.id) ? openDupModal(inv, e) : openInvoice(inv))}
                  onMouseEnter={e => ((e.currentTarget as HTMLElement).style.background = TABLE_HOVER)}
                  onMouseLeave={e => ((e.currentTarget as HTMLElement).style.background = rowBg)}
                >
                  {/* Col 1: ספק. Eye icon FIRST in document order = rightmost
                      in RTL, so the preview button stays at the right edge of
                      the cell. Supplier name to its left, truncates if long. */}
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {inv.driveFileLink && <PdfPreviewButton url={inv.driveFileLink} title="תצוגה מקדימה של הקובץ" />}
                      <span
                        style={{
                          fontSize: '14px',
                          fontWeight: 700,
                          color: 'var(--ds-text)',
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {inv.supplier}
                      </span>
                      {/* ── A note is on this invoice ─────────────────────────
                          Notes were readable only by opening the row or by going
                          to the supplier's notes panel — so a remark an employee
                          left after taking the delivery ("380 מטר במקום 400")
                          waited to be stumbled on. The list is where the manager
                          decides what to open, so it is where the existence of a
                          note has to be visible.
                          The ICON only: the text belongs in its own context, and a
                          preview here would be a second copy to keep in step. */}
                      {inv.notes?.trim() && (
                        <span
                          title="יש הערה על החשבונית"
                          style={{ display: 'flex', flexShrink: 0, color: 'var(--brand-primary)' }}
                        >
                          <StickyNote size={14} />
                        </span>
                      )}
                      {dupIds.has(inv.id) && isMobile && <DupCompareButton onClick={e => openDupModal(inv, e)} />}
                    </div>
                    {matching && isMobile && (
                      <div style={{ marginTop: '4px' }}>
                        <PaidCell invoice={inv} marks={matching} />
                      </div>
                    )}
                    {flags.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '4px' }}>
                        {flags.map(fl => (
                          <span key={fl.label} style={{ fontSize: '10px', fontWeight: 600, padding: '1px 6px', borderRadius: '5px', background: fl.bg, color: fl.color }}>
                            {fl.label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Col 2: מסמך + תאריך (desktop only) — invoice number first
                      in document order so it pins to the right edge of the cell
                      whether or not the duplicate-flag button is rendered. */}
                  {!isMobile && (
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '13px', color: 'var(--ds-text)' }}>{inv.invoiceNumber || inv.id}</span>
                        {dupIds.has(inv.id) && <DupCompareButton onClick={e => openDupModal(inv, e)} />}
                      </div>
                      <span style={{ fontSize: '12px', color: 'var(--ds-muted)', display: 'block', marginTop: '2px' }}>{inv.date}</span>
                    </div>
                  )}

                  {/* Col 3: קטגוריה (desktop only) */}
                  {!isMobile && !isTablet && (
                    <span style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>{inv.category || ''}</span>
                  )}

                  {showNoteCol && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                      {deliveriesFor(inv.id).length === 0
                        ? <span style={{ fontSize: '12px', color: 'var(--ds-muted)' }}>—</span>
                        : deliveriesFor(inv.id).map(nid => {
                            const n = pipelineNotes.find(x => x.id === nid)
                            return (
                              <button key={nid} type="button"
                                onClick={e => { e.stopPropagation(); onOpenDelivery?.(nid) }}
                                style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--brand-primary)', textDecoration: 'underline', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                                תעודה {n?.noteNumber || n?.date || ''}
                              </button>
                            )
                          })}
                    </div>
                  )}

                  {/* Col 4: סכום */}
                  <span style={{ fontSize: '14px', fontWeight: 800, color: 'var(--ds-text)', whiteSpace: 'nowrap' }}>
                    {formatILS(inv.amount)}
                  </span>

                  {/* Col 5: tags only. No status label (owner, 05.11); a flagged
                      supplier keeps its informational "בהסדר" tag. */}
                  <div className="flex justify-center items-center gap-1.5 flex-wrap">
                    {isArrangement(inv) && (
                      <span
                        title="ספק בהסדר תשלום (מידע בלבד — אינו משנה את סטטוס החשבונית)"
                        style={{ fontSize: '11px', fontWeight: 700, padding: '3px 8px', borderRadius: '6px', background: STATUS.blue.bg, color: STATUS.blue.fg, whiteSpace: 'nowrap' }}
                      >
                        בהסדר
                      </span>
                    )}
                  </div>
                  {showPayCol && matching && (
                    <PaidCell invoice={inv} marks={matching} />
                  )}
                </div>
              )
            })}
            {pageRows.more}
          </div>
        )}
      </div>
      </div>

      {/* "בחירת חשבוניות…" — one payment across one or more open invoices of its
          supplier (demo). Several picks = several rows in invoice_payments. */}
      {pickFor && matching && (() => {
        const p = pickFor.payment
        const pid = String(p.id)
        const open = invoices
          .filter(i => i.supplierId === String(p.supplier_id ?? '') && isUnpaid(i))
          .sort((a, b) => (a.invoiceDate || '').localeCompare(b.invoiceDate || ''))
        const sum = open.filter(i => picked.has(i.id)).reduce((a, i) => a + (Number(i.amount) || 0), 0)
        const payAmt = Number(p.amount) || 0
        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}
            onClick={() => setPickFor(null)}>
            <div dir="rtl" style={{ background: 'white', borderRadius: '18px', width: '100%', maxWidth: '560px', maxHeight: '88vh', overflowY: 'auto', padding: '20px' }}
              onClick={e => e.stopPropagation()}>
              <h3 style={{ margin: '0 0 4px', fontSize: '17px', fontWeight: 800 }}>שיוך תשלום — {supplierName(p.supplier_id)}</h3>
              <p style={{ margin: '0 0 12px', fontSize: '13px', color: 'var(--ds-text-2)' }}>
                {formatILS(payAmt)} · {isoDay(String(p.payment_date ?? ''))}. סמני את החשבוניות שהתשלום הזה משלם — אחת או כמה.
              </p>
              {open.length === 0 && <p style={{ fontSize: '13px', color: 'var(--ds-muted)' }}>אין לספק הזה חשבוניות פתוחות מאז תחילת המעקב.</p>}
              <div className="flex flex-col" style={{ gap: '6px' }}>
                {open.map(i => (
                  <label key={i.id} className="flex items-center rounded-xl border" style={{ gap: '10px', padding: '8px 12px', minHeight: 44, borderColor: picked.has(i.id) ? 'var(--brand-primary)' : 'var(--ds-border)', cursor: 'pointer' }}>
                    <input type="checkbox" checked={picked.has(i.id)} style={{ width: 20, height: 20 }}
                      onChange={() => setPicked(prev => { const n = new Set(prev); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n })} />
                    <span style={{ fontSize: '13.5px', flex: 1 }}><b>{i.invoiceNumber || i.id}</b> · {i.date}</span>
                    <b style={{ fontSize: '13.5px' }}>{formatILS(i.amount)}</b>
                  </label>
                ))}
              </div>
              <p style={{ margin: '12px 0 0', fontSize: '13px', fontWeight: 700, color: Math.abs(sum - payAmt) < 0.005 ? 'var(--ds-st-done)' : 'var(--ds-st-wait)' }}>
                נבחרו {formatILS(sum)} מתוך תשלום של {formatILS(payAmt)}
                {picked.size > 0 && Math.abs(sum - payAmt) >= 0.005 && ' — הסכומים לא שווים (תשלום חלקי או עודף)'}
              </p>
              {linkErr && <p style={{ margin: '6px 0 0', fontSize: '12.5px', color: 'var(--ds-st-error)' }}>{linkErr}</p>}
              <div className="flex" style={{ gap: '8px', marginTop: '14px' }}>
                <Button variant="primary" disabled={linkBusy || picked.size === 0} onClick={() => void linkMany(pid, [...picked])}>
                  {linkBusy ? 'משייכת…' : `שיוך ${picked.size || ''} חשבוניות`}
                </Button>
                <Button variant="ghost" onClick={() => setPickFor(null)}>ביטול</Button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Duplicate comparison modal — drops below the doc preview (z-50) when it opens */}
      {dupModal && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: dupDocPreview ? 40 : 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
          onClick={closeDupModal}
        >
          <div
            style={{ background: 'white', borderRadius: '20px', width: '100%', maxWidth: '540px', maxHeight: '90vh', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}
          >
            {/* Modal header */}
            <div style={{ padding: '20px 24px', borderBottom: '1px solid var(--ds-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <button
                onClick={closeDupModal}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)', padding: '4px', borderRadius: '8px' }}
              >
                <X className="w-5 h-5" />
              </button>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <h2 style={{ fontSize: '17px', fontWeight: 600, color: 'var(--ds-text)', margin: 0 }}>השוואת חשבוניות כפולות</h2>
                <AlertTriangle className="w-5 h-5" style={{ color: 'var(--ds-st-wait-dot)' }} />
              </div>
            </div>

            {/* Column sub-headers — each side gets an eye (open the real source
                document) and a trash (choose this one to delete). */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px', padding: '14px 24px 8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--ds-text-2)', textAlign: 'right' }}>שדה</span>
              {([
                // Titled by which one arrived when — not by which row was clicked,
                // which said "this invoice" about whichever side the alert opened.
                { title: dupModal.invoice.duplicateFlag ? 'הגיעה שנייה — סומנה ככפולה' : 'הגיעה ראשונה', inv: dupModal.invoice, color: 'var(--brand-primary)', key: 'invoice' as const },
                { title: dupModal.pair.duplicateFlag    ? 'הגיעה שנייה — סומנה ככפולה' : 'הגיעה ראשונה', inv: dupModal.pair,    color: 'var(--ds-muted)', key: 'pair'    as const },
              ]).map(({ title, inv, color, key }) => (
                <div key={key} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontSize: '11px', fontWeight: 700, color, textAlign: 'center' }}>{title}</span>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      onClick={() => openInvoiceSource(inv)}
                      title="פתח את מסמך המקור"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '30px', height: '30px', borderRadius: '8px', background: 'var(--ds-tag-bg)', color: 'var(--ds-text)', border: 'none', cursor: 'pointer' }}
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setDeleteTarget(key)}
                      title="בחר למחיקה"
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '30px', height: '30px', borderRadius: '8px', background: 'var(--ds-tint-error)', color: 'var(--ds-st-error)', border: '1px solid var(--ds-tint-error-line)', cursor: 'pointer' }}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Comparison rows */}
            <div style={{ padding: '0 24px 16px' }}>
              {([
                { label: 'ספק',              a: dupModal.invoice.supplier,      b: dupModal.pair.supplier },
                { label: 'מס׳ חשבונית ספק', a: dupModal.invoice.invoiceNumber, b: dupModal.pair.invoiceNumber },
                { label: 'מס׳ פנימי',        a: dupModal.invoice.id,            b: dupModal.pair.id },
                { label: 'תאריך',             a: dupModal.invoice.date,          b: dupModal.pair.date },
                { label: 'סכום',              a: formatILS(dupModal.invoice.amount), b: formatILS(dupModal.pair.amount) },
                { label: 'שולח',              a: dupModal.invoice.senderName,    b: dupModal.pair.senderName },
                { label: 'תאריך העלאה',       a: dupModal.invoice.uploadDate,    b: dupModal.pair.uploadDate },
              ] as { label: string; a: string; b: string }[]).map(({ label, a, b }) => {
                const diff = a !== b
                return (
                  <div
                    key={label}
                    style={{
                      display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px',
                      padding: '9px 10px', borderRadius: '8px', marginBottom: '3px',
                      background: diff ? 'var(--ds-tint-wait)' : 'var(--ds-th-bg)',
                    }}
                  >
                    <span style={{ fontSize: '12px', color: 'var(--ds-text-2)', textAlign: 'right' }}>{label}</span>
                    <span style={{ fontSize: '13px', fontWeight: 700, color: diff ? 'var(--ds-st-wait-dot)' : 'var(--ds-text)', textAlign: 'center' }}>{a || '—'}</span>
                    <span style={{ fontSize: '13px', fontWeight: 600, color: diff ? 'var(--ds-muted)' : 'var(--ds-text)', textAlign: 'center' }}>{b || '—'}</span>
                  </div>
                )
              })}
            </div>

            {dupError && (
              <p role="alert" style={{ margin: '0 24px 12px', padding: '10px 12px', borderRadius: '10px', background: 'var(--ds-tint-error)', border: '1px solid var(--ds-tint-error-line)', color: 'var(--ds-st-error)', fontSize: '13px', textAlign: 'right' }}>
                {dupError}
              </p>
            )}

            {/* Delete confirmation — names WHICH side is being deleted */}
            {deleteTarget && (
              <div style={{ margin: '0 24px 16px', padding: '16px', borderRadius: '12px', background: 'var(--ds-tint-error)', border: '1px solid var(--ds-tint-error-line)' }}>
                <p style={{ fontSize: '14px', fontWeight: 600, color: 'var(--ds-st-error)', textAlign: 'right', margin: '0 0 12px' }}>
                  למחוק את {deleteTarget === 'invoice' ? 'החשבונית הזו' : 'הכפילות האפשרית'}? פעולה זו בלתי הפיכה ותמחק גם את הקובץ מ-Drive.
                </p>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <Button variant="danger" size="sm" className="flex-1" onClick={handleDeleteDuplicate} disabled={dupBusy}>
                    כן, מחק
                  </Button>
                  <Button variant="ghost" size="sm" className="flex-1" onClick={() => setDeleteTarget(null)} disabled={dupBusy}>
                    ביטול
                  </Button>
                </div>
              </div>
            )}

            {/* Keep-both action — deleting is done per-side via the trash icons above */}
            {!deleteTarget && (
              <div style={{ padding: '0 24px 24px' }}>
                <p style={{ fontSize: '12px', color: 'var(--ds-muted)', textAlign: 'right', margin: '0 0 10px' }}>
                  השווה בעזרת 👁, ובחר איזו חשבונית למחוק — או השאר את שתיהן.
                </p>
                <Button variant="primary" className="w-full" onClick={handleApproveAll} disabled={dupBusy}>
                  התעלם – שתיהן תקינות
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Source-document preview inside the duplicate popup (in-app modal) */}
      {dupDocPreview && (
        <PdfPreviewModal
          url={dupDocPreview.url}
          previewSrc={dupDocPreview.previewSrc}
          onClose={() => setDupDocPreview(null)}
        />
      )}
    </div>
  )
}


// ── Where this invoice stands in the goods chain ─────────────────────────────
//
// Three parts document one purchase: the order, the delivery that says it came,
// and the invoice that says what to pay. Each can start the chain. The invoice was
// the one that could not — so an invoice that arrived before its goods had no
// pipeline and, from this screen, no action at all.
//
// The button says "ממתינה לסחורה" rather than "פתיחת פייפליין" because that is
// what the person is asserting: the goods have not turned up yet. The mechanism is
// ours to name; the state is hers.
function PipelineRow({ stage, onOpen, onView }: {
  stage?: PipelineStage | null
  onOpen?: () => Promise<void>
  onView?: () => void
}) {
  const [busy, setBusy] = useState(false)
  if (!onOpen && !stage) return null

  return (
    <div style={{ gridColumn: '1 / -1', margin: '0 0 14px' }}>
      <Lbl t="סחורה" />
      {stage ? (
        <div className="flex items-center gap-2 flex-wrap">
          {/* No stage label (05.11) — only the fact that a chain exists. */}
          <span style={{ fontSize: '13px', color: 'var(--ds-text)' }}>מקושרת לסחורה.</span>
          {onView && (
            <button
              onClick={onView}
              style={{ background: 'transparent', border: 'none', color: 'var(--brand-primary)', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer', padding: 0 }}
            >פתיחת הפייפליין</button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2 flex-wrap">
          <span style={{ fontSize: '13px', color: 'var(--ds-text-2)' }}>
            לא מקושרת לסחורה.
          </span>
          <button
            disabled={busy}
            onClick={async () => { setBusy(true); try { await onOpen?.() } finally { setBusy(false) } }}
            className="font-semibold"
            style={{
              background: 'white', color: 'var(--brand-primary)',
              border: '1px solid var(--brand-primary)', padding: '6px 12px',
              fontSize: '12.5px', cursor: busy ? 'wait' : 'pointer',
            }}
          >{busy ? 'פותח…' : 'ממתינה לסחורה'}</button>
        </div>
      )}
    </div>
  )
}
