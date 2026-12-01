// ─── WHERE NOTES LIVE ────────────────────────────────────────────────────────
//
// The supplier notes panel shows two kinds of rows:
//
//   1. notes WRITTEN in the panel      → `supplier_notes`, editable there
//   2. notes written ANYWHERE ELSE     → collected from their own table, read-only
//
// Kind 2 is what this file declares. Long before the panel existed the app was
// already collecting free text about suppliers — a line on the supplier card, a
// sentence on a payment, why something came back, what the gap in a statement
// turned out to be. Each of those lived alone on its own screen, so nobody could
// see a supplier's history in one place.
//
// ADDING A NEW PLACE THAT WRITES NOTES = ADDING ONE ENTRY BELOW. Nothing else.
// The panel derives its filter chips, tag colours, counts and deep links from
// this array, so a new source appears in all of them at once and cannot be half
// wired up. Do NOT special-case a source inside the panel or the hook — if a
// source needs something the shape below can't express, widen the shape.
//
// The rules an entry must honour:
//
//   • READ-ONLY here. A collected note is edited where it was written, never in
//     the panel — two editable copies of one string is two sources of truth.
//   • EMPTY MEANS ABSENT. `body()` returning '' drops the row. Most payments have
//     no note; a feed padded with blanks is a feed nobody reads.
//   • ALWAYS REACHABLE — FOR WHOEVER CAN REACH IT. `open()` must land on the
//     exact record, not its list. The whole point of showing the note is being
//     one click from its context. When the VIEWER cannot open that record (an
//     employee and a payment or a statement — manager-only screens), `open()`
//     returns null and `ref()` names the record by label only: no link, never a
//     dead one, and no figure. Both receive the viewer for exactly this; the
//     panel and the hooks just render what they get.
//
// Readers go through `refFor` / `openFor` below, never `src.ref` / `src.open`
// directly: those two add the one rule no entry may forget — an employee is
// never shown a figure, whatever an entry returns.

import { supabase } from './supabase'
import type { ViewerRole } from './viewerRole'

/** A navigation intent, shaped like Layout's NavEntry: a page plus the one field
 *  that screen reads to open a specific record. Kept loose on purpose so a new
 *  source can name a new field without this file importing Layout. */
export interface NoteOpenIntent {
  page: string
  [field: string]: string | undefined
}

/** What the footer of a collected note shows, and where it points. */
export interface DerivedNoteRef {
  /** Human label for the record — "תשלום PAY-0412". */
  label: string
  /** Optional figure shown beside it, already formatted. Never shown to an
   *  employee (`refFor` drops it). */
  figure?: string
  /** Wording of the link — "פתיחת התשלום". Absent when the viewer gets no link
   *  (`open` returned null). */
  action?: string
}

export type SourceRow = Record<string, unknown>

export interface NoteSource {
  /** Stable key. Used as the filter-chip value and half the React key. */
  key: string
  /** Chip / tag text. */
  label: string
  /** Tag colours. Functional, not brand: a tag says WHERE a note came from, and
   *  that reading has to survive a reskin. */
  style: { bg: string; fg: string }

  /** Table to read, and the column holding the supplier id. */
  table: string
  supplierColumn: string
  /** Explicit column list — never `*`, so a schema change can't silently widen
   *  what the panel pulls. */
  columns: string

  /** The note text. Return '' to skip the row entirely. */
  body: (row: SourceRow) => string
  /**
   * The COLUMN `body` reads — and the only reason it exists separately.
   *
   * The suppliers screen asks a different question from the panel: not "what is
   * written about this supplier" but "is anything written at all", for every
   * supplier at once. Answering it through `body()` would mean pulling every
   * invoice, every payment and every delivery in the business to look at one
   * field. With the column named, the same question is one tiny query per
   * source — ids of rows whose note is not empty.
   *
   * ⚠️ MUST be the column `body` reads. They are two views of one fact, and a
   * source where they disagree shows a marker for a note nobody can find, or
   * hides one that is there.
   */
  noteColumn: string
  /** ISO date for ordering, or null when the record carries none. */
  date: (row: SourceRow) => string | null
  /** Both take the viewer. `open` returns null when THIS viewer cannot open the
   *  record — the footer then names it by label only. */
  ref:  (row: SourceRow, viewer: ViewerRole) => DerivedNoteRef
  open: (row: SourceRow, viewer: ViewerRole) => NoteOpenIntent | null
  /**
   * Optional second read, for a source whose own row cannot say where its record
   * lives. Given the rows just read, returns them with whatever `ref`/`open`
   * need added. A note THREAD (`record_notes`) points at a record by type + id,
   * and an order's id alone does not say whether it is the supplier's order or a
   * customer's — two different tabs on the card. Every reader of the registry
   * runs it, so `open()` can stay synchronous and land on the exact record.
   */
  enrich?: (rows: SourceRow[]) => Promise<SourceRow[]>
}

/** Run a source's `enrich` if it has one. A failed enrichment keeps the rows —
 *  a note with a vaguer link beats a note that is not shown. */
export async function enrichRows(src: NoteSource, rows: SourceRow[]): Promise<SourceRow[]> {
  if (!src.enrich || rows.length === 0) return rows
  try { return await src.enrich(rows) } catch (e) {
    console.warn(`[note-sources] "${src.key}" enrich failed:`, e)
    return rows
  }
}

/**
 * The footer for one collected note, as THIS viewer may see it. An employee never
 * gets a figure (the owner's rule: amounts stay hidden from employees) and never
 * gets the wording of a link she was not given.
 */
export function refFor(src: NoteSource, row: SourceRow, viewer: ViewerRole): DerivedNoteRef {
  const ref = src.ref(row, viewer)
  const linked = src.open(row, viewer) !== null
  return {
    label: ref.label,
    ...(viewer === 'manager' && ref.figure ? { figure: ref.figure } : {}),
    ...(linked && ref.action ? { action: ref.action } : {}),
  }
}

/** Where a collected note links to for THIS viewer — null means label only. */
export function openFor(src: NoteSource, row: SourceRow, viewer: ViewerRole): NoteOpenIntent | null {
  return src.open(row, viewer)
}

/** Records whose screens are the manager's alone. An employee may read and write
 *  a THREAD on them (owner, 25.11), but is never handed a link into them. */
const MANAGER_ONLY_RECORDS = new Set(['payment', 'statement'])

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim())
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : null
}

/** ₪ with thousands separators and no agorot — the panel is a summary, and the
 *  exact figure is one click away on the record itself. */
function shekels(v: unknown): string | undefined {
  const n = num(v)
  if (n === null) return undefined
  return '₪ ' + Math.round(Math.abs(n)).toLocaleString('he-IL') + (n < 0 ? '-' : '')
}

/** What a thread's record is called, in the footer and its link. */
const RECORD_KIND: Record<string, string> = {
  invoice: 'חשבונית', delivery_note: 'תעודה', payment: 'תשלום', return: 'חזרה', order: 'הזמנה', statement: 'כרטסת',
}

export const NOTE_SOURCES: NoteSource[] = [
  {
    key:   'card',
    noteColumn: 'notes',
    label: 'כרטיס ספק',
    style: { bg: 'var(--ds-tag-bg)', fg: 'var(--ds-text-2)' },
    // suppliers_v, NOT suppliers. `20260708000000_employee_financial_column_mask`
    // REVOKEs select on the base tables from anon/authenticated and grants only
    // the role-aware views; a client reading `suppliers` gets a permission error.
    // It failed silently — loadDerived skips a failing source — so the card note
    // simply never appeared in production, while the demo (whose stub client has
    // no permissions and aliases _v to the base table) showed it fine.
    table: 'suppliers_v',
    // The supplier's OWN id — this source is the supplier row itself.
    supplierColumn: 'id',
    columns: 'id, notes',
    body: r => str(r.notes),
    // A card note has no date. It sorts last and renders as "ללא תאריך" rather
    // than borrowing created_at, which would date the CARD, not the note.
    date: () => null,
    ref:  () => ({ label: 'שדה ״הערות״ בכרטיס הספק', action: 'פתיחת הכרטיס' }),
    open: r => ({ page: 'suppliers', supplierViewId: str(r.id) }),
  },
  {
    key:   'payments',
    noteColumn: 'notes',
    label: 'תשלומים',
    style: { bg: 'var(--ds-tint-open-2)', fg: 'var(--ds-st-open)' },
    table: 'payments',
    supplierColumn: 'supplier_id',
    columns: 'id, supplier_id, notes, amount, payment_date',
    body: r => str(r.notes),
    date: r => str(r.payment_date) || null,
    ref:  r => ({ label: `תשלום ${str(r.id)}`, figure: shekels(r.amount), action: 'פתיחת התשלום' }),
    open: (r, viewer) => viewer === 'manager' ? { page: 'payments', paymentOpenId: str(r.id) } : null,
  },
  {
    key:   'returns',
    noteColumn: 'detail',
    label: 'חזרות',
    style: { bg: 'var(--ds-cat-rose-bg)', fg: 'var(--ds-st-error)' },
    table: 'returns_v',   // the masked view — base-table SELECT is revoked (20261201010000)
    supplierColumn: 'supplier_id',
    columns: 'id, supplier_id, reason, detail, amount, date',
    // `detail` is the note; `reason` is closer to a category and is filled on
    // EVERY return, so keying on it would file every return ever made as a note.
    // The reason still shows — in the label, where it belongs.
    body: r => str(r.detail),
    date: r => str(r.date) || null,
    ref:  r => ({
      label:  `חזרה ${str(r.id)}${str(r.reason) ? ` · ${str(r.reason)}` : ''}`,
      figure: shekels(r.amount),
      action: 'פתיחת החזרה',
    }),
    open: r => ({ page: 'returns', returnsEditId: str(r.id) }),
  },
  {
    key:   'invoices',
    noteColumn: 'notes',
    label: 'חשבוניות',
    style: { bg: 'var(--ds-cat-indigo-bg)', fg: 'var(--ds-cat-indigo)' },
    // invoices_v for the same reason as suppliers_v above.
    table: 'invoices_v',
    supplierColumn: 'supplier_id',
    columns: 'id, supplier_id, notes, total_amount, invoice_date, invoice_number',
    body: r => str(r.notes),
    date: r => str(r.invoice_date) || null,
    ref:  r => ({
      label:  `חשבונית ${str(r.invoice_number) || str(r.id)}`,
      figure: shekels(r.total_amount),
      action: 'פתיחת החשבונית',
    }),
    open: r => ({ page: 'invoices', invoiceSelectedId: str(r.id) }),
  },
  {
    key:   'statements',
    noteColumn: 'resolution_notes',
    label: 'כרטסות',
    style: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
    table: 'vendor_statements',
    supplierColumn: 'supplier_id',
    columns: 'id, supplier_id, resolution_notes, diff, month, resolved_at, uploaded_at',
    body: r => str(r.resolution_notes),
    // When the note was written is when the statement was RESOLVED. Falling back
    // to uploaded_at keeps a note dated rather than sinking it to the bottom.
    date: r => str(r.resolved_at) || str(r.uploaded_at) || null,
    ref:  r => ({
      label:  `כרטסת ${str(r.id)}${str(r.month) ? ` · ${str(r.month)}` : ''}`,
      figure: num(r.diff) ? `פער ${shekels(r.diff)}` : undefined,
      action: 'פתיחת הכרטסת',
    }),
    open: (r, viewer) => viewer === 'manager' ? { page: 'reconciliation', statementViewId: str(r.id) } : null,
  },
  {
    key:   'deliveries',
    noteColumn: 'notes',
    label: 'סחורה',
    style: { bg: 'var(--ds-tint-done-2)', fg: 'var(--ds-st-done)' },
    // delivery_notes_v, NOT delivery_notes — the base table's SELECT is revoked
    // from anon/authenticated, and a source pointed at it fails SILENTLY.
    table: 'delivery_notes_v',
    supplierColumn: 'supplier_id',
    columns: 'id, supplier_id, notes, note_number, date, stage',
    body: r => str(r.notes),
    date: r => str(r.date) || null,
    ref:  r => ({
      label:  `סחורה ${str(r.note_number) || str(r.id)}`,
      action: 'פתיחת הסחורה',
    }),
    open: r => ({ page: 'delivery-notes', deliverySelectedId: str(r.id) }),
  },
  {
    // A note THREAD on one record (05.11 §6) — the employee's line on an order,
    // the owner's answer under it. Each row is one person's words, so each is its
    // own entry here, carrying who wrote it.
    key:   'thread',
    noteColumn: 'body',
    label: 'שרשור',
    style: { bg: 'var(--ds-cat-violet-bg)', fg: 'var(--ds-cat-violet)' },
    table: 'record_notes',
    supplierColumn: 'supplier_id',
    columns: 'id, supplier_id, record_type, record_id, body, author_name, author_email, created_at',
    body: r => str(r.body),
    date: r => str(r.created_at) || null,
    // A thread under a payment or a statement is open to an employee too (owner,
    // 25.11) — the words are hers to read and answer. The record is not: she is
    // shown "תשלום PAY-0412 · נועה כהן", with no link (her app has no payments screen) and
    // no figure (no thread footer carries one, and `refFor` would drop it).
    ref:  (r, viewer) => {
      const who = str(r.author_name) || str(r.author_email)
      const kind = RECORD_KIND[str(r.record_type)] ?? 'רשומה'
      // A payment or statement is named by its id — as the payments and
      // statements sources above name it ("תשלום PAY-0412"). It is the one
      // name an employee can be given: she cannot read those tables, so nothing
      // richer could be looked up for her, and an id carries no figure.
      const num = str(r._number) || (MANAGER_ONLY_RECORDS.has(str(r.record_type)) ? str(r.record_id) : '')
      const label = `${kind}${num ? ` ${num}` : ''}${who ? ` · ${who}` : ''}`
      if (viewer !== 'manager' && MANAGER_ONLY_RECORDS.has(str(r.record_type))) return { label }
      return { label, action: `פתיחת ה${kind}` }
    },
    open: (r, viewer) => {
      const id = str(r.record_id)
      if (viewer !== 'manager' && MANAGER_ONLY_RECORDS.has(str(r.record_type))) return null
      switch (str(r.record_type)) {
        case 'invoice':       return { page: 'invoices', invoiceSelectedId: id }
        case 'delivery_note': return { page: 'delivery-notes', deliverySelectedId: id }
        case 'payment':       return { page: 'payments', paymentOpenId: id }
        case 'return':        return { page: 'returns', returnsEditId: id }
        case 'statement':     return { page: 'reconciliation', statementViewId: id }
        // An order lives on the supplier card — the supplier's orders or the
        // customers' tab, which `enrich` below has read off the order itself.
        default: return {
          page: 'suppliers', supplierViewId: str(r.supplier_id),
          supplierTab: r._customer ? 'customerOrders' : 'supplierOrders',
          supplierOpenKey: `ord:${id}`,
        }
      }
    },
    enrich: async rows => {
      const orderIds = [...new Set(rows.filter(r => str(r.record_type) === 'order').map(r => str(r.record_id)))]
      if (orderIds.length === 0) return rows
      const { data, error } = await supabase.from('orders').select('id, customer_name').in('id', orderIds)
      if (error) throw error
      const customer = new Map(((data ?? []) as SourceRow[]).map(o => [str(o.id), !!str(o.customer_name)]))
      return rows.map(r => str(r.record_type) === 'order' ? { ...r, _customer: customer.get(str(r.record_id)) ?? false } : r)
    },
  },
]

// The entry above is what `20260914010000` earned: until it, `delivery_notes`
// had no notes column at all — only `line_items`, which is the document's own
// contents and not a remark someone made. The goods page is where a person
// stands in front of the pallet and sees the crushed box, so it is the last
// place that should have had nowhere to write it down.
//
// ⚠️ No FIGURE is read here. `delivery_notes_v` masks amounts for an employee,
// and this source asks for none — the note, the number, the date and the stage.

export const SOURCE_BY_KEY: Record<string, NoteSource> =
  Object.fromEntries(NOTE_SOURCES.map(s => [s.key, s]))
