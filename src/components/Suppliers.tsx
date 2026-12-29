import { useState, useEffect, useRef, useMemo } from 'react'
import type { OpenLedgerRow } from '../lib/ledgerOpen'
import { Users, UserCheck, Wallet, Plus, Search, Pencil, ChevronLeft, ChevronRight, X, LayoutGrid, Table2, AlertTriangle, GitMerge, ArrowRightLeft, StickyNote } from 'lucide-react'
import { useDeliveryNotes } from '../hooks/useDeliveryNotes'
import { supplierAttention, ATTENTION_COLOR } from '../lib/supplierAttention'
import { pendingPairCount } from '../lib/deliveryPairs'
import { useSuppliers, type MergePreview, type MergeResult } from '../hooks/useSuppliers'
import { useCategories } from '../hooks/useCategories'
import { useSuppliersWithNotes } from '../hooks/useSuppliersWithNotes'
import { STATUS } from '../theme/status'
import SupplierDetail, { type Supplier } from './SupplierDetail'
import { Button } from './ui/Button'
import { SummaryCards } from './ui/SummaryCards'
// Same primitives as the categories form in Settings — shared, not copied.
import { SectionCard, Field, FieldRow, TextInput, Select, Textarea } from './ui/form'
import { FilterTabs } from './ui/FilterTabs'
import PartialReturnBulk from './PartialReturnBulk'
import type { NoteOpenIntent } from '../lib/noteSources'
import { SupplierListActivity, ActivityLine, type ListActivity } from './ledger/SupplierListActivity'

// Active/inactive uses the FIXED functional tokens (green = active, gray = inactive),
// never the brand palette — so the state reads the same after any reskin.
const activePill = (active: boolean) => active ? STATUS.green : STATUS.gray

// "current balance as of today" — the balance figure is the computed live balance;
// this stamps it with today's date so the number is unambiguous.
function todayHe(): string {
  return new Date().toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' })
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

const CATEGORIES = [
  'ספקים ביגוד',
  'ספקים כיסויי ראש',
  'ספקים בגדי ים',
  'ספקים שונות',
  'הוצאות ניהול',
  'הוצאות משרד',
  'תשלומי מס הכנסה',
  'משכורות',
  'שונות',
]

const categoryColors: Record<string, { bg: string; color: string }> = {
  'ספקים ביגוד':       { bg: 'var(--ds-tint-open)', color: 'var(--ds-st-open)' },
  'ספקים כיסויי ראש':  { bg: 'var(--ds-cat-violet-bg)', color: 'var(--ds-cat-violet)' },
  'ספקים בגדי ים':     { bg: 'var(--ds-cat-teal-bg)', color: 'var(--ds-cat-teal)' },
  'ספקים שונות':       { bg: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' },
  'הוצאות ניהול':      { bg: 'var(--ds-cat-orange-bg)', color: 'var(--ds-st-wait)' },
  'הוצאות משרד':       { bg: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' },
  'תשלומי מס הכנסה':   { bg: 'var(--ds-cat-rose-bg)', color: 'var(--ds-cat-rose)' },
  'משכורות':           { bg: 'var(--ds-tint-done)', color: 'var(--ds-st-done)' },
  'שונות':             { bg: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' },
  // legacy mock categories
  'מוצרי חלב':         { bg: 'var(--ds-tint-open)', color: 'var(--ds-st-open)' },
  'משקאות':            { bg: 'var(--ds-tint-done)', color: 'var(--ds-st-done)' },
  'מזון יבש':          { bg: 'var(--ds-cat-orange-bg)', color: 'var(--ds-st-wait)' },
  'ממתקים':            { bg: 'var(--ds-cat-violet-bg)', color: 'var(--ds-cat-violet)' },
  'שתייה חמה':         { bg: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' },
  'מאפים':             { bg: 'var(--ds-cat-rose-bg)', color: 'var(--ds-cat-rose)' },
}

function formatILS(n: number | null | undefined) {
  return '₪' + (n ?? 0).toLocaleString('he-IL')
}

// ── Shared bits (used by both card and table views) ─────────────────────────
// Only "לא פעיל" is ever shown (owner, 28.11.2026): "פעיל" on every row was noise.
function StatusPill({ status }: { status: string }) {
  if (!status || status === 'פעיל') return null
  const sw = activePill(false)
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap"
      style={{ fontSize: '12px', padding: '4px 11px', background: sw.bg, color: sw.fg }}
    >
      <span style={{ width: '6px', height: '6px', borderRadius: '999px', background: sw.fg }} />
      {status}
    </span>
  )
}

// "בהסדר תשלום" pill — shown on the supplier card + table row for a flagged supplier.
// Uses the fixed functional blue (settled/arrangement), never the brand palette.
function ArrangementPill() {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap"
      style={{ fontSize: '12px', padding: '4px 11px', background: STATUS.blue.bg, color: STATUS.blue.fg }}
      title="ספק בהסדר תשלום — מוחרג ממעקב יתרה, חשבוניות מוצגות כמשולמות"
    >
      בהסדר תשלום
    </span>
  )
}

function PartialPill() {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap"
      style={{ fontSize: '12px', padding: '4px 11px', background: 'var(--ds-tint-error)', color: 'var(--brand-primary)' }}
      title="החזר חלקי — חשבוניות חדשות מתויקות בתיקיית החזר חלקי"
    >
      החזר חלקי
    </span>
  )
}

function CategoryChip({ category }: { category: string }) {
  const c = categoryColors[category] ?? { bg: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' }
  return (
    <span
      className="inline-block rounded-full font-medium truncate align-middle"
      style={{ fontSize: '12px', padding: '4px 11px', background: c.bg, color: c.color, maxWidth: '100%' }}
      title={category}
    >
      {category || '—'}
    </span>
  )
}

// ─── Form types ─────────────────────────────────────────────────────────────

type EditFormState = {
  name: string
  hp: string
  category: string
  contact: string
  email: string
  phone: string
  openingBalance: string
  openingBalanceDate: string
  paymentArrangement: boolean
  /** "החזר חלקי" — new invoices of this supplier are filed under the month's החזר חלקי folder. */
  partialReturn: boolean
  notes: string
  /** Extra spellings this supplier is known by, one per line. Fed to the same
   *  0.85 fuzzy matcher as `name`, so an unrecognised heading on a statement or
   *  invoice matches the existing card instead of falling through to orphan. */
  altNames: string
}

const emptyForm: EditFormState = {
  name: '', hp: '', category: CATEGORIES[0],
  contact: '', email: '', phone: '',
  openingBalance: '', openingBalanceDate: '',
  paymentArrangement: false,
  partialReturn: false,
  notes: '',
  altNames: '',
}

// The supplier form — a CENTERED COLUMN, built from the same SectionCard /
// Field / TextInput primitives as the categories screen in Settings (they now
// live in ui/form.tsx and are shared, not copied). It used to render inside a
// grid cell in card view, which squeezed ten fields into a third of the screen.
//
// The caller renders it on its OWN page (see SupplierFormPage) so the column is
// genuinely centred rather than wedged between supplier cards.
// The same amber dashed frame the supplier card puts on a missing detail
// (SupplierInfoStrip), carried into the form that fills it — so the field she
// came to complete is the one that stands out. Goes away as she types.
function MissingFrame({ value, children }: { value: string; children: React.ReactNode }) {
  if (value.trim()) return <>{children}</>
  return (
    <div style={{ border: `1.5px dashed ${STATUS.orange.fg}`, borderRadius: '14px', padding: '3px' }}>
      {children}
      <p style={{ color: STATUS.orange.fg, fontSize: '11.5px', fontWeight: 700, margin: '3px 6px 1px' }}>חסר</p>
    </div>
  )
}

function SupplierFormCard({
  title, form, onChange, onSave, onCancel,
}: {
  title: string
  form: EditFormState
  onChange: (f: EditFormState) => void
  onSave: () => void
  onCancel: () => void
}) {
  const canSave = form.name.trim().length > 0

  // Category options come from the managed pool (Settings → categories); fall back
  // to the built-in list if the pool is empty/unavailable, and always keep the
  // current value selectable.
  const { data: cats } = useCategories()
  const managed = cats.map(c => c.name)
  const base = managed.length ? managed : CATEGORIES
  const catOptions = base.includes(form.category) ? base : [form.category, ...base]

  const upd = <K extends keyof EditFormState>(key: K) => (v: EditFormState[K]) =>
    onChange({ ...form, [key]: v })

  return (
    <div className="space-y-5" style={{ direction: 'rtl' }}>

      {/* Page title. No close button here — SupplierFormPage already carries the
          single "back to the list" affordance, and two of them read as clutter. */}
      <h2 style={{ fontSize: 'var(--ds-fs-page)', fontWeight: 700, color: 'var(--ds-text)', lineHeight: 1.25 }}>{title}</h2>

      <SectionCard title="פרטי זיהוי">
        <div className="space-y-4">
          <Field label="שם ספק" required>
            <TextInput value={form.name} onChange={upd('name')} placeholder="שם הספק" />
          </Field>
          <Field label="שמות נוספים">
            <Textarea
              value={form.altNames}
              onChange={upd('altNames')}
              placeholder={'שם אחד בכל שורה\nלמשל: איך שהספק כותב את עצמו על הכרטסת'}
              rows={3}
            />
            <p className="text-gray-400 mt-1" style={{ fontSize: '11.5px' }}>
              איות נוסף שהספק מופיע בו על מסמכים. המערכת משתמשת בזה כדי לזהות
              חשבוניות וכרטסות שהשם עליהן שונה מהשם כאן.
            </p>
          </Field>
          <FieldRow>
            <Field label="ח.פ / ע.מ">
              <MissingFrame value={form.hp}><TextInput value={form.hp} onChange={upd('hp')} placeholder="000000000" dir="ltr" /></MissingFrame>
            </Field>
            <Field label="קטגוריה">
              <MissingFrame value={form.category}><Select value={form.category} onChange={upd('category')} options={catOptions} /></MissingFrame>
            </Field>
          </FieldRow>
        </div>
      </SectionCard>

      <SectionCard title="פרטי קשר">
        <div className="space-y-4">
          <Field label="שם איש קשר">
            <MissingFrame value={form.contact}><TextInput value={form.contact} onChange={upd('contact')} placeholder="שם מלא" /></MissingFrame>
          </Field>
          <FieldRow>
            <Field label="מייל">
              <MissingFrame value={form.email}><TextInput type="email" value={form.email} onChange={upd('email')} placeholder="name@company.co.il" dir="ltr" /></MissingFrame>
            </Field>
            <Field label="טלפון">
              <MissingFrame value={form.phone}><TextInput value={form.phone} onChange={upd('phone')} placeholder="0X-XXXXXXX" dir="ltr" /></MissingFrame>
            </Field>
          </FieldRow>
        </div>
      </SectionCard>

      <SectionCard title="כספי">
        <div className="space-y-4">
          <FieldRow>
            <Field label="יתרת פתיחה">
              <TextInput type="number" step="0.01" value={form.openingBalance} onChange={upd('openingBalance')} placeholder="0" dir="ltr" />
            </Field>
            <Field label="תאריך יתרת פתיחה">
              <TextInput type="date" value={form.openingBalanceDate} onChange={upd('openingBalanceDate')} dir="ltr" />
            </Field>
          </FieldRow>
          {/* "בהסדר תשלום": excludes the supplier from balance tracking (balance → 0,
              invoices shown as paid). Display-only — no invoice/payment data is changed. */}
          <label
            className="flex items-start gap-2.5 cursor-pointer text-right rounded-xl p-3.5"
            style={{ fontSize: '14px', color: 'var(--ds-text)', background: 'var(--ds-th-bg)' }}
          >
            <input
              type="checkbox"
              checked={form.paymentArrangement}
              onChange={(e) => upd('paymentArrangement')(e.target.checked)}
              style={{ width: '18px', height: '18px', accentColor: 'var(--brand-primary)', cursor: 'pointer', marginTop: '2px', flexShrink: 0 }}
            />
            <span>
              ספק בהסדר תשלום
              <span className="block text-gray-400 mt-0.5" style={{ fontSize: '12px' }}>
                מוחרג ממעקב יתרה — היתרה תוצג 0 והחשבוניות כמשולמות
              </span>
            </span>
          </label>
          {/* "החזר חלקי": a filing rule, not a balance rule — new invoices go to the
              month's החזר חלקי Drive folder. Switching it on offers to move the
              existing ones too (PartialReturnBulk). */}
          <label
            className="flex items-start gap-2.5 cursor-pointer text-right rounded-xl p-3.5"
            style={{ fontSize: '14px', color: 'var(--ds-text)', background: 'var(--ds-th-bg)' }}
          >
            <input
              type="checkbox"
              checked={form.partialReturn}
              onChange={(e) => upd('partialReturn')(e.target.checked)}
              style={{ width: '18px', height: '18px', accentColor: 'var(--brand-primary)', cursor: 'pointer', marginTop: '2px', flexShrink: 0 }}
            />
            <span>
              החזר חלקי
              <span className="block text-gray-400 mt-0.5" style={{ fontSize: '12px' }}>
                כל חשבונית חדשה של הספק תתויק בדרייב בתיקיית "החזר חלקי" של החודש
              </span>
            </span>
          </label>
        </div>
      </SectionCard>

      <SectionCard title="כללי">
        <Field label="הערות">
          <Textarea value={form.notes} onChange={upd('notes')} placeholder="הערות נוספות..." rows={4} />
        </Field>
      </SectionCard>

      {/* Save / Cancel */}
      <div className="flex gap-3 pb-2">
        <Button type="button" variant="primary" onClick={onSave} disabled={!canSave} className="flex-1">
          שמור
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} className="flex-1">
          ביטול
        </Button>
      </div>
    </div>
  )
}

// A CLEAN PAGE for the form — it replaces the supplier list entirely rather than
// floating over it. An earlier version dimmed the list behind a scrim; the list
// showing through was noise, and the scrim read as a heavy modal for what is a
// full editing task. Nothing behind, nothing dimmed: just the form, centred.
function SupplierFormPage({ children, onCancel }: { children: React.ReactNode; onCancel: () => void }) {
  // Esc leaves the page, matching every other dismissible surface in the app.
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onCancel])

  return (
    <div style={{ direction: 'rtl' }}>
      <button
        onClick={onCancel}
        className="flex items-center gap-1.5 font-semibold transition-colors mb-5"
        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-text-2)', fontSize: '14px', padding: 0 }}
        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--brand-primary)')}
        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--ds-th-text)')}
      >
        <ChevronRight className="w-4 h-4" />
        חזרה לרשימת הספקים
      </button>
      <div className="mx-auto" style={{ maxWidth: '660px' }}>
        {children}
      </div>
    </div>
  )
}

// ─── Main component ──────────────────────────────────────────────────────────

type StatusFilter = 'all' | 'פעיל' | 'לא פעיל'

/** Textarea (one name per line) → the `text[]` column. Blank lines dropped. */
function splitAltNames(v: string): string[] {
  return v.split('\n').map(x => x.trim()).filter(Boolean)
}

// Every text column can be NULL in the DB whatever `Supplier` claims, and the form
// calls .trim() on them while rendering — one null here is a crashed screen.
function supplierToForm(sup: Supplier): EditFormState {
  return {
    name: sup.name ?? '',
    hp: sup.hp ?? '',
    // As stored. Falling back to CATEGORIES[0] made any save silently overwrite a
    // category added in Settings with the first one on the built-in list.
    category: sup.category ?? '',
    contact: sup.contact ?? '',
    email: sup.email ?? '',
    phone: sup.phone ?? '',
    openingBalance: sup.openingBalance !== undefined ? String(sup.openingBalance) : '',
    openingBalanceDate: sup.openingBalanceDate ?? '',
    paymentArrangement: sup.paymentArrangement ?? false,
    partialReturn: sup.partialReturn ?? false,
    notes: sup.notes ?? '',
    altNames: (Array.isArray((sup as { alt_names?: string[] }).alt_names)
      ? (sup as { alt_names?: string[] }).alt_names!
      : []).join('\n'),
  }
}

interface AlertPrefill {
  alertId:      string
  supplierName: string
  payload:      Record<string, unknown>
}

interface SuppliersProps {
  onViewPayments?: (supplierName: string) => void
  controlledViewId?: string | null
  // When set, the supplier whose name matches is opened in detail view.
  // Used by unmatched_credit_note alerts whose payload only carries the supplier's name.
  // Falls back to the list view if no matching supplier exists.
  controlledViewName?: string | null
  onOpenDetail?: (id: string) => void
  onCloseDetail?: () => void
  onOpenInvoice?: (invoiceId: string) => void
  onOpenDelivery?: (deliveryNoteId: string) => void
  onOpenRow?: OpenLedgerRow
  onOpenStatement?: (statementId: string) => void
  /** A return or an order, opened from the supplier card's enriched ledger (demo). */
  onNavigate?: (intent: NoteOpenIntent) => void
  prefillForAlert?: AlertPrefill | null
  onAlertSupplierCreated?: (supplierId: string, alertId: string, payload: Record<string, unknown>) => Promise<void>
  onCancelAlertPrefill?: () => void
  /** The card's tab / open row, kept in the nav entry so Back returns to them. */
  detailTab?: string
  detailOpenKey?: string | null
  detailOrderView?: 'open' | 'arrived'
  onDetailTab?: (tab: string) => void
}

export default function Suppliers({
  detailTab, detailOpenKey, detailOrderView, onDetailTab,
  onViewPayments,
  controlledViewId,
  controlledViewName,
  onOpenDetail,
  onCloseDetail,
  onOpenInvoice,
  onOpenDelivery,
  onOpenRow,
  onOpenStatement,
  onNavigate,
  prefillForAlert,
  onAlertSupplierCreated,
  onCancelAlertPrefill,
}: SuppliersProps) {
  const isTablet = useIsTablet()
  const { data: serverSuppliers, loading, error, invoiceCounts, create: createSupplier, update: updateSupplier, remove: removeSupplier, merge: mergeSuppliers } = useSuppliers()
  // Which cards carry something written about them — one query for the screen.
  const notedSuppliers = useSuppliersWithNotes()
  // The attention dot on every card, computed from ONE read of the delivery
  // notes. Each card used to call useDeliveryNotes() itself: with S suppliers
  // that was S full reads of the same table on mount, and S more on every
  // auto-refresh tick.
  const { data: deliveryNotes } = useDeliveryNotes()
  const attentionBySupplier = useMemo(() => {
    const bySupplier = new Map<string, typeof deliveryNotes>()
    for (const n of deliveryNotes) {
      if (!n.supplierId) continue
      const list = bySupplier.get(n.supplierId)
      if (list) list.push(n)
      else bySupplier.set(n.supplierId, [n])
    }
    const out = new Map<string, Attention>()
    for (const [id, mine] of bySupplier) {
      out.set(id, supplierAttention(mine.map(n => n.stage), pendingPairCount(mine)))
    }
    return out
  }, [deliveryNotes])

  const [suppliers, setSuppliers]         = useState<Supplier[]>([])
  const [internalViewId, setInternalViewId] = useState<string | null>(null)
  // Resolve viewId from explicit ID first, then from name lookup, then from internal state.
  const nameMatchId = controlledViewName
    ? (suppliers.find(s => s.name === controlledViewName)?.id ?? null)
    : null
  const viewId    = controlledViewId !== undefined ? controlledViewId
                  : nameMatchId !== null            ? nameMatchId
                  : internalViewId
  const openDetail  = (id: string) => onOpenDetail  ? onOpenDetail(id)  : setInternalViewId(id)
  const closeDetail = ()           => onCloseDetail ? onCloseDetail()    : setInternalViewId(null)
  const [editingId,  setEditingId]     = useState<string | null>(null)
  // "החזר חלקי" was just switched on → which supplier's existing invoices to offer.
  const [bulkFor, setBulkFor] = useState<{ id: string; name: string } | null>(null)
  const [editForm,   setEditForm]      = useState<EditFormState | null>(null)
  const [showAdd,    setShowAdd]       = useState(false)
  const [addForm,    setAddForm]       = useState<EditFormState>({ ...emptyForm })
  // Possible-duplicate prompt: set when a manual add matched an existing supplier.
  // Holds the matched supplier + the form data (so "create anyway" can resubmit).
  const [dupPrompt,  setDupPrompt]     = useState<{ existing: { id: string; name: string; hp: string | null }; form: EditFormState } | null>(null)
  // Supplier the manager launched "מזג" from (fixed as one side of the merge). null = closed.
  const [mergeFromId, setMergeFromId]  = useState<string | null>(null)
  const [search,     setSearch]        = useState('')
  // Default to active-only: inactive suppliers are hidden until the user picks
  // the "לא פעילים" filter (deactivation replaces hard delete — spec/01-PRD.md §2).
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('פעיל')
  // Card vs table view — cards for overview, table for dense scanning. Remembered
  // per session (sessionStorage), so it resets on a new session but persists across
  // navigation within one.
  const [view, setView] = useState<'cards' | 'table'>(
    () => (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('suppliersView') === 'table') ? 'table' : 'cards',
  )
  const setViewPersist = (v: 'cards' | 'table') => {
    setView(v)
    try { sessionStorage.setItem('suppliersView', v) } catch { /* ignore */ }
  }

  useEffect(() => {
    setSuppliers([...serverSuppliers] as Supplier[])
  }, [serverSuppliers])

  // Auto-open Add form when arriving from an alert with a prefilled supplier name
  useEffect(() => {
    if (prefillForAlert?.supplierName) {
      setAddForm({ ...emptyForm, name: prefillForAlert.supplierName })
      setShowAdd(true)
    }
  }, [prefillForAlert])

  // ── Helpers ───────────────────────────────────────────────────────────────
  const startEdit = (sup: Supplier) => {
    setEditingId(sup.id)
    setEditForm(supplierToForm(sup))
  }

  const saveEdit = async () => {
    if (!editForm || !editingId) return
    const balance = editForm.openingBalance ? Number(editForm.openingBalance) : 0
    const body = {
      name: editForm.name, hp: editForm.hp, category: editForm.category,
      contact: editForm.contact, email: editForm.email, phone: editForm.phone,
      openingBalance: balance, openingBalanceDate: editForm.openingBalanceDate,
      paymentArrangement: editForm.paymentArrangement,
      partialReturn: editForm.partialReturn,
      notes: editForm.notes,
      alt_names: splitAltNames(editForm.altNames),
      // Saving the form IS completing the details: the server clears the flag and
      // resolves the "new supplier — complete details" alert. Nothing sent it before,
      // so that alert could only ever be dismissed by hand.
      needsDetails: false,
    }
    const savedId = editingId
    // Switched ON just now → offer to move the invoices already filed (21.10).
    const before = suppliers.find(s => s.id === savedId)
    const turnedOn = editForm.partialReturn && !before?.partialReturn
    setEditingId(null)
    setEditForm(null)
    try {
      await updateSupplier(savedId, body)
      if (turnedOn) setBulkFor({ id: savedId, name: editForm.name })
    } catch {
      // hook sets error state
    }
  }

  // Core create. On a dedup hit (not forced) it does NOT close the form — it raises
  // the duplicate prompt so the user chooses "use existing" or "create anyway".
  const doCreate = async (form: EditFormState, force: boolean) => {
    const balance = form.openingBalance ? Number(form.openingBalance) : 0
    const body = {
      name: form.name, hp: form.hp, category: form.category,
      contact: form.contact, email: form.email, phone: form.phone,
      openingBalance: balance, openingBalanceDate: form.openingBalanceDate,
      paymentArrangement: form.paymentArrangement,
      partialReturn: form.partialReturn,
      notes: form.notes,
      alt_names: splitAltNames(form.altNames),
    }
    const pendingAlert = prefillForAlert   // capture before UI resets
    try {
      const res = await createSupplier(body, { force })
      if (res.duplicate && res.existing && !force) {
        setDupPrompt({ existing: res.existing, form: { ...form } })  // ask the user
        return
      }
      // Actually created (fresh, or "create anyway").
      setShowAdd(false)
      setAddForm({ ...emptyForm })
      setDupPrompt(null)
      if (pendingAlert && res.id && onAlertSupplierCreated) {
        await onAlertSupplierCreated(res.id, pendingAlert.alertId, pendingAlert.payload)
      }
    } catch {
      // hook sets error state
    }
  }

  const saveAdd = () => { if (addForm.name.trim()) void doCreate(addForm, false) }

  // ── Add / edit form — its OWN page ────────────────────────────────────────
  // Returns before the list is built, exactly like the detail view below, so the
  // form gets a clean screen instead of floating over a dimmed list. The list's
  // search, filters and view mode are plain state and survive untouched, so
  // cancelling lands back where the user left off.
  // The duplicate prompt is a genuine modal and takes precedence over the page.
  if ((showAdd || (editingId && editForm)) && !dupPrompt) {
    const cancel = showAdd
      ? () => { setShowAdd(false); if (prefillForAlert) onCancelAlertPrefill?.() }
      : () => { setEditingId(null); setEditForm(null) }
    return (
      <SupplierFormPage onCancel={cancel}>
        {showAdd ? (
          <SupplierFormCard
            title="ספק חדש"
            form={addForm}
            onChange={setAddForm}
            onSave={saveAdd}
            onCancel={cancel}
          />
        ) : (
          <SupplierFormCard
            title={`עריכת ${suppliers.find((s) => s.id === editingId)?.name ?? 'ספק'}`}
            form={editForm!}
            onChange={(f) => setEditForm(f)}
            onSave={saveEdit}
            onCancel={cancel}
          />
        )}
      </SupplierFormPage>
    )
  }

  // "צור בכל זאת" — force a new supplier despite the match.
  const createAnyway = () => { if (dupPrompt) void doCreate(dupPrompt.form, true) }

  // "השתמש בקיים" — link to the matched supplier instead of creating. If the user
  // typed a ח.פ the existing supplier lacks, back-fill it (Gap #5 on confirm).
  const useExisting = async () => {
    if (!dupPrompt) return
    const { existing, form } = dupPrompt
    const pendingAlert = prefillForAlert
    setDupPrompt(null)
    setShowAdd(false)
    setAddForm({ ...emptyForm })
    try {
      const typedHp  = (form.hp || '').replace(/\D/g, '')
      const existHp  = (existing.hp || '').replace(/\D/g, '')
      if (typedHp && !existHp) await updateSupplier(existing.id, { hp: form.hp })
      if (pendingAlert && onAlertSupplierCreated) {
        await onAlertSupplierCreated(existing.id, pendingAlert.alertId, pendingAlert.payload)
      }
    } catch {
      // hook sets error state
    }
    openDetail(existing.id)
  }

  // ── Detail view ───────────────────────────────────────────────────────────
  const bulkModal = bulkFor && (
    <PartialReturnBulk supplierId={bulkFor.id} supplierName={bulkFor.name} onClose={() => setBulkFor(null)} />
  )

  if (viewId) {
    const sup = suppliers.find((s) => s.id === viewId)
    if (!sup) return null
    return (
      <>
        {bulkModal}
        <SupplierDetail
          supplier={sup}
          onBack={closeDetail}
          // NOT closeDetail() first: that is goBack(), which pops to whatever opened
          // the card (Alerts, an invoice, the notes panel) and unmounts this screen
          // with the edit state in it. The form page below renders while viewId is
          // still set, so saving or cancelling lands back on this card.
          onEdit={() => {
            setEditingId(sup.id)
            setEditForm(supplierToForm(sup))
          }}
          onDelete={async () => {
            closeDetail()
            try {
              await removeSupplier(sup.id)
            } catch {
              // hook sets error state
            }
          }}
          onMerge={() => setMergeFromId(sup.id)}
          onViewPayments={onViewPayments ? () => onViewPayments(sup.name) : undefined}
          onOpenInvoice={onOpenInvoice}
          onOpenDelivery={onOpenDelivery}
          onOpenRow={onOpenRow}
          onOpenStatement={onOpenStatement}
          initialTab={detailTab}
          initialOpenKey={detailOpenKey}
          initialOrderView={detailOrderView}
          onTabChange={onDetailTab}
          onNavigate={onNavigate}
          onToggleActive={async (nextActive: boolean) => {
            try {
              await updateSupplier(sup.id, { active: nextActive })
            } catch {
              // hook sets error state
            }
          }}
        />
        {mergeFromId && (
          <MergeSuppliersModal
            fromId={mergeFromId}
            suppliers={suppliers}
            invoiceCounts={invoiceCounts}
            merge={mergeSuppliers}
            onClose={() => setMergeFromId(null)}
            onDone={() => { setMergeFromId(null); closeDetail() }}
          />
        )}
      </>
    )
  }

  // ── Derived state ──────────────────────────────────────────────────────────
  const filtered = suppliers.filter((s) => {
    const q = search.trim().toLowerCase()
    // hp (ח.פ) match: compare both raw and digits-only, so "51-423-789" is found
    // by typing "514423789" and vice-versa.
    const qDigits  = q.replace(/\D/g, '')
    const hpDigits = (s.hp || '').replace(/\D/g, '')
    const matchSearch =
      !q ||
      (s.name || '').toLowerCase().includes(q) ||
      (s.contact || '').toLowerCase().includes(q) ||
      (s.category || '').toLowerCase().includes(q) ||
      (s.hp || '').toLowerCase().includes(q) ||
      ((s as { alt_names?: string[] }).alt_names ?? []).some((n) => n.toLowerCase().includes(q)) ||
      (qDigits.length > 0 && hpDigits.includes(qDigits))
    const matchStatus = statusFilter === 'all' || s.status === statusFilter
    return matchSearch && matchStatus
  })

  const activeCount  = suppliers.filter((s) => s.status === 'פעיל').length
  const totalBalance = suppliers.reduce((sum, s) => sum + (Number(s.balance) || 0), 0)
  const today = todayHe()

  // The list itself, cards or table. A function so the demo can hand it the
  // supplier activity (ordering + "what happened · when") and production can
  // render it with none — the markup exists once.
  const renderList = (act: ListActivity | null) => {
    const ordered = act ? [...filtered].sort(act.compare) : filtered
    return (
      <>
          {/* List — empty state, else the chosen view. The add/edit form is no longer
              part of either view: it opens as a centred column OVER the list (see the
              overlay at the end of this component), so both views stay intact. */}
          {filtered.length === 0 ? (
            <div className="py-16 text-center text-gray-400">
              <Users className="w-10 h-10 mx-auto mb-3 opacity-30" />
              <p style={{ fontSize: '16px' }}>לא נמצאו ספקים</p>
            </div>
          ) : view === 'cards' ? (

            /* ─────────── CARD VIEW ─────────── */
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {ordered.map((sup) => {
                const contactLine = [sup.contact, sup.phone].filter(Boolean).join(' · ') || '—'
                return (
                  <div
                    key={sup.id}
                    onClick={() => openDetail(sup.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter') openDetail(sup.id) }}
                    className="bg-white flex flex-col transition-all"
                    style={{ border: '1px solid var(--ds-border)', borderRadius: '16px', boxShadow: '0 1px 2px rgba(16,17,21,.04), 0 4px 16px rgba(16,17,21,.05)', position: 'relative', overflow: 'hidden', cursor: 'pointer' }}
                    onMouseEnter={(e) => { const el = e.currentTarget as HTMLElement; el.style.boxShadow = '0 2px 6px rgba(16,17,21,.06), 0 12px 28px rgba(16,17,21,.10)'; el.style.borderColor = 'var(--ds-border)' }}
                    onMouseLeave={(e) => { const el = e.currentTarget as HTMLElement; el.style.boxShadow = '0 1px 2px rgba(16,17,21,.04), 0 4px 16px rgba(16,17,21,.05)'; el.style.borderColor = 'var(--ds-border)' }}
                  >
                    {/* Accent strip on the RTL right edge — subtle BRAND accent (not status) */}
                    <span aria-hidden style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: '4px', background: 'var(--brand-primary)' }} />

                    <div className="flex-1 flex flex-col gap-4" style={{ padding: '20px 22px 20px 20px' }}>
                      {/* status + category */}
                      <div className="flex items-center justify-between gap-2" style={{ minHeight: '28px' }}>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {/* Same dot the employee's picker carries, same rule file.
                              The manager was the one person who could NOT see at a
                              glance which suppliers had work waiting — she had to open
                              the goods screen and read it the other way round. */}
                          <AttentionDot attention={attentionBySupplier.get(sup.id)} />
                          <StatusPill status={sup.status} />
                          {sup.paymentArrangement && <ArrangementPill />}
                          {sup.partialReturn && <PartialPill />}
                        </div>
                        <span className="min-w-0" style={{ maxWidth: '58%' }}><CategoryChip category={sup.category} /></span>
                      </div>
                      {/* name + contact */}
                      <div className="text-right" style={{ minHeight: isTablet ? '52px' : '46px' }}>
                        <h3 className="truncate flex items-center gap-1.5" style={{ color: 'var(--ds-text)', fontSize: isTablet ? '20px' : '18px', fontWeight: 700, letterSpacing: '-0.01em' }}>
                          <span className="truncate">{sup.name}</span>
                          {/* Something is written about this supplier. The ICON only —
                              the text belongs in the panel, and a preview here would
                              be a second copy to keep in step. */}
                          {(notedSuppliers.has(sup.id) || (sup.notes ?? '').trim()) && (
                            <span title="יש הערות על הספק" style={{ display: 'flex', flexShrink: 0, color: 'var(--brand-primary)' }}>
                              <StickyNote size={15} />
                            </span>
                          )}
                        </h3>
                        <p className="text-gray-400 mt-1 truncate" style={{ fontSize: isTablet ? '14px' : '13px' }}>{contactLine}</p>
                        {act && <ActivityLine act={act} supplierId={sup.id} />}
                      </div>
                      {/* current balance, stamped with today's date */}
                      <div style={{ background: 'var(--ds-bg)', borderRadius: '14px', padding: '14px 16px' }}>
                        <div className="flex items-center justify-between">
                          <span style={{ fontSize: '11px', color: 'var(--ds-muted)' }}>נכון ל־{today}</span>
                          <span style={{ fontSize: '12px', color: 'var(--ds-muted)', fontWeight: 500 }}>יתרה עדכנית</span>
                        </div>
                        <p className="text-right mt-1" style={{ fontSize: isTablet ? '26px' : '23px', fontWeight: 700, color: 'var(--ds-text)', letterSpacing: '-0.02em' }}>
                          {formatILS(Number(sup.balance) || 0)}
                        </p>
                      </div>
                    </div>
                    {/* actions — lighter now that the whole card is clickable */}
                    <div className="flex gap-2 mt-auto" style={{ padding: '0 22px 20px 20px' }}>
                      <button
                        onClick={(e) => { e.stopPropagation(); openDetail(sup.id) }}
                        className="flex-1 flex items-center justify-center gap-1.5 rounded-xl font-semibold transition-all"
                        style={{ minHeight: '38px', fontSize: '13px', background: 'var(--brand-active-bg)', color: 'var(--brand-primary)' }}
                        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-tint-error-2)')}
                        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-active-bg)')}
                      >
                        פרטים
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); startEdit(sup) }}
                        className="flex items-center justify-center rounded-xl transition-all"
                        title="עריכה"
                        style={{ minHeight: '38px', width: '44px', background: 'white', border: '1px solid var(--ds-border)', color: 'var(--brand-primary)' }}
                        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-bg)')}
                        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>

          ) : (

            /* ─────────── TABLE VIEW ─────────── */
            <div className="space-y-4">
              <div className="bg-white overflow-x-auto" style={{ border: '1px solid var(--ds-border)', borderRadius: '16px', boxShadow: '0 1px 2px rgba(16,17,21,.04), 0 4px 16px rgba(16,17,21,.05)' }}>
                <div style={{ minWidth: '640px' }}>
                  {/* header */}
                  <div style={{ display: 'grid', gridTemplateColumns: '2fr 1.3fr 1.1fr 1fr 92px', gap: '12px', padding: '13px 20px', borderBottom: '1px solid var(--ds-border)', background: 'var(--ds-th-bg)' }}>
                    {['ספק', 'קטגוריה', `יתרה · ${today}`, 'סטטוס', ''].map((h, i) => (
                      <span key={i} className="text-right" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--ds-muted)', letterSpacing: '0.01em' }}>{h}</span>
                    ))}
                  </div>
                  {/* rows */}
                  {filtered.length === 0 ? (
                    <p className="text-center text-gray-400" style={{ padding: '40px', fontSize: '15px' }}>לא נמצאו ספקים</p>
                  ) : ordered.map((sup, idx) => {
                    const contactLine = [sup.contact, sup.phone].filter(Boolean).join(' · ')
                    return (
                      <div
                        key={sup.id}
                        onClick={() => openDetail(sup.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => { if (e.key === 'Enter') openDetail(sup.id) }}
                        className="items-center transition-colors"
                        style={{ display: 'grid', gridTemplateColumns: '2fr 1.3fr 1.1fr 1fr 92px', gap: '12px', padding: '12px 20px', borderTop: idx === 0 ? 'none' : '1px solid var(--ds-row-line)', cursor: 'pointer' }}
                        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-th-bg)')}
                        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'transparent')}
                      >
                        <div className="min-w-0 text-right">
                          <p className="truncate flex items-center gap-1.5" style={{ fontSize: '15px', fontWeight: 600, color: 'var(--ds-text)' }}>
                            <span className="truncate">{sup.name}</span>
                            {(notedSuppliers.has(sup.id) || (sup.notes ?? '').trim()) && (
                              <span title="יש הערות על הספק" style={{ display: 'flex', flexShrink: 0, color: 'var(--brand-primary)' }}>
                                <StickyNote size={13} />
                              </span>
                            )}
                          </p>
                          {contactLine && <p className="truncate text-gray-400" style={{ fontSize: '12px', marginTop: '2px' }}>{contactLine}</p>}
                          {act && <ActivityLine act={act} supplierId={sup.id} compact />}
                        </div>
                        <div className="min-w-0 text-right"><CategoryChip category={sup.category} /></div>
                        <div className="text-right" style={{ fontSize: '15px', fontWeight: 600, color: 'var(--ds-text)' }}>{formatILS(Number(sup.balance) || 0)}</div>
                        <div className="text-right flex flex-col items-end gap-1">
                          <StatusPill status={sup.status} />
                          {sup.paymentArrangement && <ArrangementPill />}
                          {sup.partialReturn && <PartialPill />}
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={(e) => { e.stopPropagation(); openDetail(sup.id) }}
                            title="פרטים"
                            className="flex items-center justify-center rounded-lg transition-colors"
                            style={{ width: '34px', height: '34px', background: 'var(--brand-active-bg)', color: 'var(--brand-primary)' }}
                            onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-tint-error-2)')}
                            onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-active-bg)')}
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <button
                            onClick={(e) => { e.stopPropagation(); startEdit(sup) }}
                            title="עריכה"
                            className="flex items-center justify-center rounded-lg transition-colors"
                            style={{ width: '34px', height: '34px', background: 'white', border: '1px solid var(--ds-border)', color: 'var(--brand-primary)' }}
                            onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-bg)')}
                            onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          )}
      </>
    )
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  if (loading && suppliers.length === 0) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2" style={{ borderColor: 'var(--brand-primary)' }} />
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {bulkModal}
      {error && (
        <div className="rounded-xl p-3 text-sm text-right" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' }}>
          {error}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="text-right">
          <p className="text-gray-500 mt-0.5" style={{ fontSize: isTablet ? '16px' : '14px' }}>
            {suppliers.length} ספקים במערכת
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() => { setShowAdd(true); setAddForm({ ...emptyForm }) }}
          className="flex-shrink-0"
        >
          <Plus className="w-4 h-4 flex-shrink-0" />
          הוסף ספק
        </Button>
      </div>

      {/* Stats */}
      <SummaryCards items={[
        { label: 'סה"כ ספקים',   value: String(suppliers.length), Icon: Users,     tone: 'brand' },
        { label: 'ספקים פעילים', value: String(activeCount),       Icon: UserCheck, tone: 'green' },
        { label: 'יתרה כוללת',   value: formatILS(totalBalance),   Icon: Wallet,    tone: 'blue' },
      ]} />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <FilterTabs
          tabs={(['all', 'פעיל', 'לא פעיל'] as StatusFilter[]).map(f => ({
            key: f,
            label: f === 'all' ? 'הכל' : f === 'פעיל' ? 'פעילים' : 'לא פעילים',
          }))}
          value={statusFilter}
          onChange={setStatusFilter}
          style={{ flex: 1, minWidth: '220px' }}
        />
        <div
          className="flex items-center gap-2 flex-1 bg-white rounded-xl border px-4"
          style={{ borderColor: 'var(--ds-border)', minHeight: '44px' }}
        >
          <Search className="w-4 h-4 text-gray-400 flex-shrink-0" />
          <input
            type="text"
            placeholder="חיפוש לפי שם, ח.פ, קטגוריה, איש קשר..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 bg-transparent outline-none text-gray-700 text-right"
            style={{ fontSize: '16px' }}
          />
        </div>

        {/* View toggle: cards ⇄ table (remembered per session) */}
        <div className="flex items-center gap-1 bg-white rounded-xl border p-1 flex-shrink-0" style={{ borderColor: 'var(--ds-border)' }}>
          {([
            { key: 'cards', Icon: LayoutGrid, label: 'תצוגת כרטיסים' },
            { key: 'table', Icon: Table2,     label: 'תצוגת טבלה' },
          ] as const).map(({ key, Icon, label }) => {
            const on = view === key
            return (
              <button
                key={key}
                onClick={() => setViewPersist(key)}
                title={label}
                aria-label={label}
                className="flex items-center justify-center rounded-lg transition-all"
                style={{
                  width: isTablet ? '44px' : '38px',
                  height: isTablet ? '40px' : '34px',
                  background: on ? 'var(--brand-primary)' : 'transparent',
                  color: on ? 'white' : 'var(--ds-muted)',
                }}
              >
                <Icon className="w-4 h-4" />
              </button>
            )
          })}
        </div>
      </div>

      {/* Demo: ordered by what happened last, with a line saying what and when
          (owner, 31.10). Production renders the list exactly as before. */}
      <SupplierListActivity>{act => renderList(act)}</SupplierListActivity>

      {/* Possible-duplicate prompt on manual add — never silently drop the create. */}
      {dupPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.45)' }}
          onClick={(e) => { if (e.target === e.currentTarget) setDupPrompt(null) }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '460px', direction: 'rtl' }}>
            <div className="flex items-center gap-2 border-b" style={{ padding: '16px 20px', borderColor: 'var(--ds-border)' }}>
              <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: 'var(--ds-tint-wait-2)' }}>
                <AlertTriangle className="w-5 h-5" style={{ color: 'var(--ds-st-wait)' }} />
              </div>
              <h3 className="font-bold text-gray-800" style={{ fontSize: '16px' }}>ספק דומה כבר קיים</h3>
              <button
                onClick={() => setDupPrompt(null)}
                className="text-gray-400 hover:text-gray-600"
                style={{ background: 'none', border: 'none', cursor: 'pointer', marginInlineStart: 'auto' }}
                title="סגירה"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div style={{ padding: '18px 20px' }}>
              <p className="text-gray-600 text-right" style={{ fontSize: '14px' }}>נמצא ספק קיים עם שם או ח.פ דומה:</p>
              <div className="rounded-xl text-right mt-3" style={{ background: 'var(--ds-th-bg)', border: '1px solid var(--ds-border)', padding: '12px 14px' }}>
                <p className="font-bold text-gray-800" style={{ fontSize: '15px' }}>{dupPrompt.existing.name}</p>
                <p className="text-gray-500 mt-0.5" style={{ fontSize: '13px' }}>
                  ח.פ: {dupPrompt.existing.hp?.trim() ? dupPrompt.existing.hp : 'לא הוזן'}
                </p>
              </div>
              <p className="text-gray-500 text-right mt-3" style={{ fontSize: '13px' }}>
                אפשר להשתמש בספק הקיים, או ליצור ספק חדש בכל זאת אם זה ספק אחר.
              </p>
            </div>
            <div className="flex gap-2 border-t" style={{ padding: '14px 20px', borderColor: 'var(--ds-border)' }}>
              <Button variant="primary" className="flex-1" onClick={useExisting}>השתמש בספק הקיים</Button>
              <Button variant="outline" className="flex-1" onClick={createAnyway}>צור ספק חדש בכל זאת</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Merge Suppliers modal ────────────────────────────────────────────────────
// Launched from a supplier's detail card (that supplier = `fromId`, fixed as ONE
// side). The manager picks the OTHER card, then the two are shown as KEPT (green)
// vs REMOVED (red) — default keep = whichever has more invoices, swappable. A
// dry-run preview shows exactly how many rows move before the (irreversible) merge.
const MERGE_COUNT_LABELS: [string, string][] = [
  ['invoices',          'חשבוניות'],
  ['payments',          'תשלומים'],
  ['returns',           'החזרות'],
  ['delivery_notes',    'הזמנות וסחורה'],
  ['vendor_statements', 'דפי ספק'],
]

function MergeSuppliersModal({
  fromId, suppliers, invoiceCounts, merge, onClose, onDone,
}: {
  fromId: string
  suppliers: Supplier[]
  invoiceCounts: Record<string, number>
  merge: {
    (fromId: string, intoId: string, opts: { dryRun: true }): Promise<MergePreview>
    (fromId: string, intoId: string, opts?: { dryRun?: false }): Promise<MergeResult>
  }
  onClose: () => void
  onDone: () => void
}) {
  const start = suppliers.find((s) => s.id === fromId)
  const [otherId, setOtherId] = useState<string | null>(null)
  const [keepId,  setKeepId]  = useState<string | null>(null)
  const [search,  setSearch]  = useState('')
  const [preview, setPreview] = useState<MergePreview | null>(null)
  const [busy,    setBusy]    = useState(false)
  const [err,     setErr]     = useState<string | null>(null)
  const [ackConflict, setAckConflict] = useState(false)

  const invCount = (id: string | null | undefined) => (id ? invoiceCounts[id] ?? 0 : 0)

  // Pick the other card → default KEEP = the one with more invoices (tie → the card
  // the manager started from). Resets any downstream preview/ack.
  // Every change of pair or direction bumps this; a dry-run that answers for an
  // older pair is then dropped instead of arming "מזג" for the new one — the
  // merge is irreversible.
  const previewReq = useRef(0)
  const chooseOther = (id: string) => {
    if (busy) return
    previewReq.current++
    setOtherId(id)
    setKeepId(invCount(fromId) >= invCount(id) ? fromId : id)
    setPreview(null); setErr(null); setAckConflict(false)
  }
  const swap = () => {
    if (!otherId || busy) return
    previewReq.current++
    setKeepId((k) => (k === fromId ? otherId : fromId))
    setPreview(null); setAckConflict(false)
  }

  const keep     = keepId  ? suppliers.find((s) => s.id === keepId)  : null
  const removeId = keepId ? (keepId === fromId ? otherId : fromId) : null
  const removed  = removeId ? suppliers.find((s) => s.id === removeId) : null

  const candidates = suppliers
    .filter((s) => s.id !== fromId)
    .filter((s) => {
      const q = search.trim().toLowerCase()
      return !q || s.name.toLowerCase().includes(q) || (s.hp ?? '').toLowerCase().includes(q)
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'he'))

  const loadPreview = async () => {
    if (!removeId || !keepId) return
    const req = ++previewReq.current
    setBusy(true); setErr(null)
    try {
      const res = await merge(removeId, keepId, { dryRun: true }) as MergePreview
      if (req === previewReq.current) setPreview(res)
    } catch (e) {
      if (req === previewReq.current) setErr(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }
  const doMerge = async () => {
    if (!removeId || !keepId) return
    setBusy(true); setErr(null)
    try {
      await merge(removeId, keepId)
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)   // leave the modal open so the error is visible
    }
  }

  if (!start) return null
  // The preview must describe THIS pair in THIS direction — never a stale one.
  const previewMatches = !!preview && preview.from?.id === removeId && preview.into?.id === keepId
  const canConfirm = !!preview && previewMatches && !busy && (!preview.hpConflict || ackConflict)
  const movedPairs = preview ? MERGE_COUNT_LABELS.filter(([k]) => (preview.counts[k] ?? 0) > 0) : []

  // A KEPT / REMOVED summary card.
  const partyBox = (kind: 'keep' | 'remove', sup: Supplier | null | undefined) => {
    const on = kind === 'keep'
    return (
      <div className="rounded-xl text-right" style={{
        padding: '12px 14px',
        border: `1.5px solid ${on ? 'var(--ds-st-done-dot)' : 'var(--ds-st-error-dot)'}`,
        background: on ? 'var(--ds-tint-done)' : 'var(--ds-tint-error)',
      }}>
        <span className="inline-block rounded-md font-bold mb-1.5" style={{
          fontSize: '11px', padding: '2px 8px',
          background: on ? 'var(--ds-st-done-dot)' : 'var(--ds-st-error-dot)', color: 'white',
        }}>{on ? 'נשמר' : 'יימחק'}</span>
        <p className="font-bold text-gray-800" style={{ fontSize: '14px' }}>{sup?.name ?? '—'}</p>
        <p className="text-gray-500 mt-0.5" style={{ fontSize: '12px' }}>
          {invCount(sup?.id)} חשבוניות · ח.פ {sup?.hp?.trim() ? sup.hp : '—'}
        </p>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}
    >
      <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '480px', direction: 'rtl' }}>
        {/* Header */}
        <div className="flex items-center gap-2 border-b" style={{ padding: '16px 20px', borderColor: 'var(--ds-border)' }}>
          <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: 'var(--ds-cat-indigo-bg)' }}>
            <GitMerge className="w-5 h-5" style={{ color: 'var(--ds-cat-indigo)' }} />
          </div>
          <h3 className="font-bold text-gray-800" style={{ fontSize: '16px' }}>מיזוג ספקים</h3>
          <button
            onClick={() => { if (!busy) onClose() }}
            className="text-gray-400 hover:text-gray-600"
            style={{ background: 'none', border: 'none', cursor: 'pointer', marginInlineStart: 'auto' }}
            title="סגירה"
          ><X className="w-5 h-5" /></button>
        </div>

        <div style={{ padding: '18px 20px' }}>
          {!preview ? (
            !otherId ? (
              /* Step 1 — pick the other card */
              <>
                <p className="text-gray-600 text-right mb-2" style={{ fontSize: '14px' }}>
                  בחרי את הספק למיזוג עם <span className="font-bold">"{start.name}"</span>:
                </p>
                <div className="flex items-center gap-2 bg-white rounded-xl border px-3 mb-2" style={{ borderColor: 'var(--ds-border)', minHeight: '40px' }}>
                  <Search className="w-4 h-4 text-gray-400 flex-shrink-0" />
                  <input
                    type="text" value={search} onChange={(e) => setSearch(e.target.value)}
                    placeholder="חיפוש לפי שם או ח.פ..."
                    className="flex-1 bg-transparent outline-none text-gray-700 text-right"
                    style={{ fontSize: '15px' }}
                  />
                </div>
                <div className="rounded-xl border" style={{ borderColor: 'var(--ds-border)', maxHeight: '240px', overflowY: 'auto' }}>
                  {candidates.length === 0 ? (
                    <p className="text-gray-400 text-center" style={{ padding: '20px', fontSize: '14px' }}>לא נמצאו ספקים</p>
                  ) : candidates.map((s) => (
                    <button
                      key={s.id} onClick={() => chooseOther(s.id)}
                      className="w-full flex items-center justify-between text-right hover:bg-gray-50 border-b last:border-b-0"
                      style={{ padding: '10px 14px', borderColor: 'var(--ds-row-line)', background: 'none', cursor: 'pointer' }}
                    >
                      <span className="font-medium text-gray-800" style={{ fontSize: '14px' }}>{s.name}</span>
                      <span className="text-gray-400" style={{ fontSize: '12px' }}>
                        {invCount(s.id)} חשבוניות · ח.פ {s.hp?.trim() ? s.hp : '—'}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              /* Step 2 — confirm direction (keep vs remove) */
              <>
                <div className="grid grid-cols-2 gap-3">
                  {partyBox('keep', keep)}
                  {partyBox('remove', removed)}
                </div>
                <div className="flex justify-center mt-3">
                  <Button variant="outline" size="sm" onClick={swap} disabled={busy}>
                    <ArrowRightLeft className="w-4 h-4" />
                    החלף כיוון
                  </Button>
                </div>
                <p className="text-gray-500 text-right mt-3" style={{ fontSize: '13px' }}>
                  כל החשבוניות, התשלומים, ההחזרות והמסמכים של הכרטיס <span className="font-bold" style={{ color: 'var(--ds-st-error)' }}>שיימחק</span> יועברו לכרטיס <span className="font-bold" style={{ color: 'var(--ds-st-done)' }}>שנשמר</span>. הפעולה אינה הפיכה.
                </p>
                <button
                  onClick={() => { if (busy) return; previewReq.current++; setOtherId(null); setKeepId(null); setSearch('') }}
                  disabled={busy}
                  className="text-gray-400 hover:text-gray-600 mt-2"
                  style={{ background: 'none', border: 'none', cursor: busy ? 'wait' : 'pointer', fontSize: '13px' }}
                >בחר ספק אחר</button>
              </>
            )
          ) : (
            /* Step 3 — preview counts + confirm */
            <>
              <p className="text-gray-600 text-right" style={{ fontSize: '14px' }}>
                מיזוג <span className="font-bold" style={{ color: 'var(--ds-st-error)' }}>"{removed?.name}"</span> אל תוך <span className="font-bold" style={{ color: 'var(--ds-st-done)' }}>"{keep?.name}"</span>.
              </p>
              <div className="rounded-xl text-right mt-3" style={{ background: 'var(--ds-th-bg)', border: '1px solid var(--ds-border)', padding: '12px 14px' }}>
                {movedPairs.length === 0 ? (
                  <p className="text-gray-600" style={{ fontSize: '13px' }}>אין רשומות להעברה — הכרטיס יימחק בלבד.</p>
                ) : (
                  <>
                    <p className="text-gray-700 font-medium" style={{ fontSize: '13px' }}>יועברו לכרטיס שנשמר:</p>
                    <ul className="mt-1.5 space-y-0.5">
                      {movedPairs.map(([k, label]) => (
                        <li key={k} className="text-gray-600" style={{ fontSize: '13px' }}>
                          • {preview.counts[k]} {label}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <p className="text-gray-500 mt-2" style={{ fontSize: '12px' }}>
                  השם "{removed?.name}" יתווסף לשמות החלופיים של הכרטיס שנשמר{preview.hpCarryOver ? ', וה-ח.פ יועבר אליו' : ''}.
                </p>
              </div>
              {preview.hpConflict && (
                <label className="flex items-start gap-2 rounded-xl mt-3 cursor-pointer" style={{ background: 'var(--ds-tint-error)', border: '1px solid var(--ds-tint-error-line)', padding: '10px 12px' }}>
                  <input type="checkbox" checked={ackConflict} onChange={(e) => setAckConflict(e.target.checked)} className="mt-0.5" />
                  <span className="text-right" style={{ fontSize: '13px', color: 'var(--ds-st-error)' }}>
                    <AlertTriangle className="w-4 h-4 inline-block ml-1" style={{ verticalAlign: '-2px' }} />
                    לשני הכרטיסים ח.פ שונה — ייתכן שאלה ספקים שונים. אני מאשרת שמדובר באותו ספק.
                  </span>
                </label>
              )}
            </>
          )}

          {err && (
            <div className="rounded-xl text-right mt-3" style={{ background: 'var(--ds-tint-error)', color: 'var(--ds-st-error)', padding: '10px 12px', fontSize: '13px' }}>
              {err}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex gap-2 border-t" style={{ padding: '14px 20px', borderColor: 'var(--ds-border)' }}>
          {!preview ? (
            <>
              <Button
                variant="primary" className="flex-1"
                onClick={loadPreview}
                disabled={!otherId || busy}
              >{busy ? 'טוען...' : 'המשך'}</Button>
              <Button variant="ghost" className="flex-1" onClick={onClose} disabled={busy}>ביטול</Button>
            </>
          ) : (
            <>
              <Button
                variant="danger" className="flex-1"
                onClick={doMerge}
                disabled={!canConfirm}
              >{busy ? 'ממזג...' : 'מזג ספקים'}</Button>
              <Button variant="ghost" className="flex-1" onClick={() => setPreview(null)} disabled={busy}>חזרה</Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}


// ── The attention dot, on a supplier card ────────────────────────────────────
// Reads the SAME rule as the employee's picker (src/lib/supplierAttention.ts) so
// the two can never disagree about which supplier needs someone. Stages only —
// how many and at which step, never how much.
type Attention = ReturnType<typeof supplierAttention>

function AttentionDot({ attention: a }: { attention: Attention | undefined }) {
  if (!a || a.level === 'green') return null
  return (
    <span
      className="inline-flex items-center gap-1.5"
      title={a.label}
      style={{ fontSize: '11.5px', color: ATTENTION_COLOR[a.level], fontWeight: 700 }}
    >
      <i aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: ATTENTION_COLOR[a.level], display: 'inline-block' }} />
      {a.label}
    </span>
  )
}
