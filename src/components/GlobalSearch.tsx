import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X, Users, FileText, ClipboardList, CreditCard, BookOpen, Truck, RotateCcw, MessageSquare } from 'lucide-react'
import { useSuppliers } from '../hooks/useSuppliers'
import { useInvoices } from '../hooks/useInvoices'
import { useDeliveryNotes } from '../hooks/useDeliveryNotes'
import { usePayments } from '../hooks/usePayments'
import { useStatements } from '../hooks/useStatements'
import { useOrders } from '../hooks/useOrders'
import { useReturns } from '../hooks/useReturns'
import { useOpenNotes } from '../hooks/useOpenNotes'
import { tierAllows } from '../lib/tiers'
import { useBackToClose } from '../hooks/useBackToClose'
import { RETURN_STATE_LABEL } from '../lib/matching'

// ── חיפוש כללי (05.11, item 39) ──────────────────────────────────────────────
//
// One box for "where is that thing": a supplier by name / ח.פ / another spelling,
// a document by its number, an order by what was ordered or for whom, and — for
// the manager — the open notes by their words. Every result opens the record
// itself, never a list.
//
// The data hooks mount only while the overlay is open, so the header costs
// nothing until someone actually searches.
//
// ⚠️ Employee mode never shows a figure. Her reads come through the `_v` views,
// which already null the money — but a result row is not the place to find out
// whether a field happened to be masked. Amounts are simply not rendered.

export type SearchTarget =
  | { kind: 'supplier'; id: string }
  | { kind: 'invoice'; id: string; supplierId: string }
  | { kind: 'delivery'; id: string; supplierId: string }
  | { kind: 'payment'; id: string }
  | { kind: 'statement'; id: string }
  | { kind: 'order'; id: string; supplierId: string; deliveryNoteId: string | null; isCustomer: boolean }
  | { kind: 'return'; id: string }
  | { kind: 'note'; open: { page: string; [k: string]: string | undefined } }

interface Result {
  key: string
  title: string
  sub: string
  target: SearchTarget
}

interface Group {
  id: string
  label: string
  Icon: typeof Search
  page: string
  items: Result[]
}

const MAX_PER_GROUP = 6

/** Lowercase, no gershayim/quotes. */
function normText(v: unknown): string {
  return String(v ?? '').toLowerCase().replace(/[״"'׳`]/g, '').replace(/\s+/g, ' ').trim()
}
/** For numbers: also drop spaces, dashes, slashes and dots. */
function normNum(v: unknown): string {
  return normText(v).replace(/[\s\-/.]/g, '')
}

// A query is read word by word, and EVERY word must match the record — so
// "רימון 4471" finds that supplier's invoice and not every 4471. A word that
// only names the kind of record ("חשבונית 2491", "תעודה 84120") is not searched
// for; it narrows the results to that kind instead.
const KIND_WORDS: Record<string, string> = {
  'חשבונית': 'invoices', 'חשבוניות': 'invoices', 'חש': 'invoices',
  'תעודה': 'deliveries', 'תעודת': 'deliveries', 'תעודות': 'deliveries', 'משלוח': 'deliveries', 'תמ': 'deliveries',
  'הזמנה': 'orders', 'הזמנת': 'orders', 'הזמנות': 'orders', 'לקוחה': 'orders',
  'תשלום': 'payments', 'תשלומים': 'payments',
  'כרטסת': 'statements', 'כרטסות': 'statements',
  'זיכוי': 'returns', 'חזרה': 'returns', 'זיכויים': 'returns', 'חזרות': 'returns',
  'ספק': 'suppliers', 'ספקים': 'suppliers',
}
const FILLER = new Set(['מס', 'מספר', 'של', 'מ'])

interface Query { words: string[]; kinds: Set<string> }
function parseQuery(raw: string): Query {
  const kinds = new Set<string>()
  const words: string[] = []
  for (const w of normText(raw).split(' ').filter(Boolean)) {
    const bare = w.replace(/[.:,]+$/, '')
    if (KIND_WORDS[bare]) kinds.add(KIND_WORDS[bare])
    else if (!FILLER.has(bare)) words.push(w)
  }
  return { words, kinds }
}

function matches(q: Query, texts: unknown[], nums: unknown[] = []): boolean {
  if (!q.words.length) return false
  const T = texts.map(normText).filter(Boolean)
  const N = nums.map(normNum).filter(Boolean)
  return q.words.every(w => {
    if (T.some(t => t.includes(w))) return true
    const wn = normNum(w)
    return /\d/.test(wn) && N.some(n => n.includes(wn))
  })
}

const fmtILS = (n: number) => `₪${Math.round(Math.abs(n)).toLocaleString('he-IL')}`

export default function GlobalSearch({ mode = 'manager', onClose, onSelect }: {
  mode?: 'manager' | 'employee'
  onClose: () => void
  onSelect: (t: SearchTarget) => void
}) {
  const employee = mode === 'employee'
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const { data: suppliers }  = useSuppliers()
  const { data: invoices }   = useInvoices()
  const { data: deliveries } = useDeliveryNotes()
  const { data: orders }     = useOrders()
  // Manager-only sources. The hooks still mount (hooks cannot be conditional),
  // but their rows are never read in employee mode — and RLS keeps them empty
  // for her in any case.
  const { data: payments }   = usePayments()
  const { data: statements } = useStatements()
  const { data: returns }    = useReturns()
  const { notes }            = useOpenNotes()

  useEffect(() => { inputRef.current?.focus() }, [])
  // Back closes the search, not the screen behind it.
  useBackToClose(true, onClose)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const supName = useMemo(() => {
    const m = new Map<string, string>()
    for (const s of suppliers) m.set(String(s.id), String(s.name ?? ''))
    return m
  }, [suppliers])

  const groups: Group[] = useMemo(() => {
    // One character matches half the database; wait for two.
    if (normText(query).length < 2) return []
    const q = parseQuery(query)
    const out: Group[] = []
    const push = (g: Omit<Group, 'items'>, items: Result[]) => {
      if (!items.length) return
      if (q.kinds.size && !q.kinds.has(g.id)) return
      if (!employee && !tierAllows(g.page)) return
      out.push({ ...g, items: items.slice(0, MAX_PER_GROUP) })
    }

    push({ id: 'suppliers', label: 'ספקים', Icon: Users, page: 'suppliers' },
      suppliers
        .filter(s => matches(q,
          [s.name, ...(((s as { alt_names?: string[] }).alt_names) ?? []), (s as { contact?: string }).contact],
          [(s as { hp?: string }).hp]))
        .map(s => ({
          key: `s:${s.id}`,
          title: String(s.name),
          sub: [(s as { hp?: string }).hp ? `ח.פ ${(s as { hp?: string }).hp}` : '', (s as { category?: string }).category ?? ''].filter(Boolean).join(' · '),
          target: { kind: 'supplier', id: String(s.id) },
        })))

    push({ id: 'invoices', label: 'חשבוניות', Icon: FileText, page: 'invoices' },
      invoices
        .filter(i => matches(q, [i.supplier, supName.get(String(i.supplierId))], [i.invoiceNumber, i.id]))
        .map(i => ({
          key: `i:${i.id}`,
          title: i.invoiceNumber ? `חשבונית ${i.invoiceNumber}` : 'חשבונית ללא מספר',
          sub: [i.supplier, i.date || i.invoiceDate, employee ? '' : (Number.isFinite(i.amount) && i.amount ? fmtILS(i.amount) : '')].filter(Boolean).join(' · '),
          target: { kind: 'invoice', id: i.id, supplierId: i.supplierId },
        })))

    push({ id: 'deliveries', label: 'תעודות משלוח', Icon: ClipboardList, page: 'delivery-notes' },
      deliveries
        .filter(d => matches(q, [d.supplierName, supName.get(String(d.supplierId))], [d.noteNumber, d.id]))
        .map(d => ({
          key: `d:${d.id}`,
          title: d.noteNumber ? `תעודה ${d.noteNumber}` : 'תעודה ללא מספר',
          sub: [d.supplierName, d.date].filter(Boolean).join(' · '),
          target: { kind: 'delivery', id: d.id, supplierId: d.supplierId },
        })))

    push({ id: 'orders', label: 'הזמנות', Icon: Truck, page: 'deliveries' },
      orders
        .filter(o => matches(q, [o.description, o.customerName, o.supplierName], [o.customerPhone]))
        .map(o => ({
          key: `o:${o.id}`,
          title: o.customerName ? `${o.customerName} · ${o.description}` : o.description || 'הזמנה',
          sub: [o.supplierName, o.date].filter(Boolean).join(' · '),
          target: { kind: 'order', id: o.id, supplierId: o.supplierId, deliveryNoteId: o.deliveryNoteId, isCustomer: !!o.customerName },
        })))

    if (!employee) {
      push({ id: 'payments', label: 'תשלומים', Icon: CreditCard, page: 'payments' },
        payments
          .filter(p => matches(q, [p.notes, p.supplier, supName.get(p.supplier_id)], [p.ref, p.id]))
          .map(p => ({
            key: `p:${p.id}`,
            title: `תשלום ${p.ref || p.type || ''}`.trim(),
            sub: [p.supplier || supName.get(p.supplier_id) || '', p.date, fmtILS(p.amount)].filter(Boolean).join(' · '),
            target: { kind: 'payment', id: p.id },
          })))

      push({ id: 'statements', label: 'כרטסות', Icon: BookOpen, page: 'reconciliation' },
        statements
          .filter(s => matches(q, [s.resolution_notes, s.supplier_name, supName.get(s.supplier_id)], [s.id]))
          .map(s => ({
            key: `st:${s.id}`,
            title: `כרטסת ${s.month || ''}`.trim(),
            sub: s.supplier_name || supName.get(s.supplier_id) || '',
            target: { kind: 'statement', id: s.id },
          })))

      push({ id: 'returns', label: 'חזרות וזיכויים', Icon: RotateCcw, page: 'returns' },
        returns
          .filter(r => matches(q, [r.reason, r.detail, r.supplier], [r.supplierCreditNoteNumber, r.id]))
          .map(r => ({
            key: `r:${r.id}`,
            title: r.supplierCreditNoteNumber ? `זיכוי ${r.supplierCreditNoteNumber}` : (r.reason ? `חזרה · ${r.reason}` : 'חזרה'),
            sub: [r.supplier, r.date, RETURN_STATE_LABEL[r.state]].filter(Boolean).join(' · '),
            target: { kind: 'return', id: r.id },
          })))

      push({ id: 'notes', label: 'הערות פתוחות', Icon: MessageSquare, page: 'suppliers' },
        notes
          .filter(n => matches(q, [n.body, n.supplierName]))
          .flatMap(n => n.open && tierAllows(n.open.page) ? [{ ...n, open: n.open }] : [])
          .map(n => ({
            key: `n:${n.key}`,
            title: n.body.length > 80 ? `${n.body.slice(0, 80)}…` : n.body,
            sub: [n.supplierName, n.label].filter(Boolean).join(' · '),
            target: { kind: 'note', open: n.open },
          })))
    }
    return out
  }, [query, employee, suppliers, invoices, deliveries, orders, payments, statements, returns, notes, supName])

  const total = groups.reduce((s, g) => s + g.items.length, 0)
  const pick = (t: SearchTarget) => { onSelect(t); onClose() }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center"
      style={{ background: 'rgba(17,17,26,0.35)', direction: 'rtl' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="חיפוש"
        onClick={e => e.stopPropagation()}
        className="bg-white flex flex-col w-full h-full sm:h-auto sm:rounded-2xl sm:border sm:mt-16"
        style={{ borderColor: 'var(--ds-border)', maxWidth: '640px', maxHeight: '100%', boxShadow: '0 12px 40px rgba(16,17,21,.18)' }}
      >
        <div className="flex items-center gap-2 border-b" style={{ borderColor: 'var(--ds-border)', padding: '8px 12px' }}>
          <Search className="w-5 h-5 flex-shrink-0" style={{ color: 'var(--brand-primary)' }} />
          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                const first = groups[0]?.items[0]
                if (first) pick(first.target)
              }
            }}
            placeholder={employee ? 'ספק, ח.פ, מספר חשבונית או תעודה, לקוחה…' : 'ספק, ח.פ, מספר מסמך, לקוחה, מילה מהערה…'}
            className="flex-1 bg-transparent outline-none"
            style={{ minHeight: '44px', fontSize: '16px', color: 'var(--ds-text)', fontFamily: 'inherit' }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="סגירה"
            className="flex items-center justify-center rounded-xl flex-shrink-0"
            style={{ width: '44px', height: '44px', background: 'none', border: 'none', color: 'var(--ds-text-2)', cursor: 'pointer' }}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto flex-1 sm:flex-none" style={{ maxHeight: 'min(70vh, calc(100vh - 80px))' }}>
          {normText(query).length < 2 ? (
            <p className="text-center text-gray-400" style={{ padding: '28px 16px', fontSize: '14px' }}>
              {employee
                ? 'הקלידי שם ספק, ח.פ, מספר חשבונית או תעודה, או שם לקוחה'
                : 'הקלידי שם ספק, ח.פ, מספר מסמך, שם לקוחה או מילה מתוך הערה'}
            </p>
          ) : total === 0 ? (
            <p className="text-center text-gray-400" style={{ padding: '28px 16px', fontSize: '14px' }}>לא נמצא דבר</p>
          ) : groups.map(g => (
            <div key={g.id} style={{ borderTop: '1px solid var(--ds-row-line)' }}>
              <div className="flex items-center gap-1.5 text-xs font-bold" style={{ padding: '10px 16px 4px', color: 'var(--ds-text-2)' }}>
                <g.Icon className="w-3.5 h-3.5" />
                {g.label}
              </div>
              {g.items.map(r => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => pick(r.target)}
                  className="w-full text-right flex flex-col justify-center"
                  style={{ minHeight: '48px', padding: '6px 16px', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
                  onMouseEnter={e => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-active-bg)')}
                  onMouseLeave={e => ((e.currentTarget as HTMLElement).style.background = 'none')}
                >
                  <span className="text-sm font-semibold truncate w-full" style={{ color: 'var(--ds-text)' }}>{r.title}</span>
                  {r.sub && <span className="text-xs text-gray-400 truncate w-full">{r.sub}</span>}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
