import { useEffect, useMemo, useState } from 'react'
import { readAll } from '../../lib/readAll'
import { Search, ChevronLeft, Users } from 'lucide-react'
import { SearchableSelect } from '../SearchableSelect'
import { supabase } from '../../lib/supabase'
import { useRecordNotes } from '../../hooks/useRecordNotes'
import { supplierAttention, ATTENTION_COLOR } from '../../lib/supplierAttention'
import { pendingPairCount } from '../../lib/deliveryPairs'
import { lastActivityBySupplier, byLastActivity, activityWhen } from '../../lib/supplierActivity'
import type { Invoice, DeliveryNote } from '../../data/mockData'
import { isWaitingCustomerOrder, type Order } from '../../hooks/useOrders'
import { STATUS } from '../../theme/status'

// ── Supplier search, ordered by what happened last (DEMO ONLY, 31.10.2026) ───
//
// The owner: the supplier she is about to open is almost always the one where
// something just moved. So the search list — and the list under it while
// nothing is chosen — is ordered by the latest of: a document entered (invoice,
// credit note, delivery note) or a note written. Payments are not visible to an
// employee and are left out. Each supplier carries "what happened · when".
//
// Rendered only in demo mode, which is why the extra reads (record_notes,
// supplier_notes) live here rather than in the dashboard: production never
// mounts this component, so it never issues them.

const ACCENT = 'var(--brand-primary)'
const ACCENT_BG = 'var(--brand-active-bg)'
const FIRST = 12

export default function EmployeeSupplierPicker({ suppliers, invoices, deliveryNotes, orders, value, onChange, loading = false }: {
  /** First read still out: the list says so instead of rendering nothing. */
  loading?: boolean
  suppliers: { id: string; name: string; hp?: string }[]
  invoices: Invoice[]
  deliveryNotes: DeliveryNote[]
  /** Every order — only to flag suppliers with customer orders waiting. */
  orders: Order[]
  value: string
  onChange: (supplierId: string) => void
}) {
  const { notes: recordNotes } = useRecordNotes()
  // Notes written on the supplier itself. Manager-only under RLS in the live
  // system; a refused read simply contributes nothing.
  const [supplierNotes, setSupplierNotes] = useState<{ supplier_id: string; created_at: string }[]>([])
  useEffect(() => {
    let cancelled = false
    void readAll(() => supabase.from('supplier_notes').select('supplier_id, created_at').order('id')).then(({ data, error }) => {
      if (!cancelled && !error) setSupplierNotes((data ?? []) as { supplier_id: string; created_at: string }[])
    })
    return () => { cancelled = true }
  }, [])
  const [showAll, setShowAll] = useState(false)

  const activity = useMemo(
    () => lastActivityBySupplier({ invoices, deliveryNotes, recordNotes, supplierNotes }),
    [invoices, deliveryNotes, recordNotes, supplierNotes],
  )
  const ordered = useMemo(() => [...suppliers].sort(byLastActivity(activity)), [suppliers, activity])
  const line = (id: string) => {
    const a = activity.get(id)
    return a ? `${a.label} · ${activityWhen(a.at)}` : ''
  }
  const dot = (id: string) => {
    // Derived from STAGES only — how many and at which step, never how much.
    const mine = deliveryNotes.filter(n => n.supplierId === id)
    const a = supplierAttention(mine.map(n => n.stage), pendingPairCount(mine))
    return { color: ATTENTION_COLOR[a.level], title: a.label, level: a.level }
  }

  // The owner (03.11): "לספק זה קיימות הזמנות מלקוחות" — by supplier only.
  const { waiting, newestWaiting } = useMemo(() => {
    const m = new Map<string, number>()
    const newest = new Map<string, string>()
    for (const o of orders) {
      if (!isWaitingCustomerOrder(o)) continue
      m.set(o.supplierId, (m.get(o.supplierId) ?? 0) + 1)
      // When the order was written; the order date for rows that predate the column.
      const at = o.createdAt || o.isoDate || ''
      if (at > (newest.get(o.supplierId) ?? '')) newest.set(o.supplierId, at)
    }
    return { waiting: m, newestWaiting: newest }
  }, [orders])
  // A supplier with customers waiting is never cut off below the fold (CU-01,
  // 28.11): the activity order counts documents, not orders, so a customer
  // order just written left its supplier outside the first six — and the flag
  // she was told to look for was on a row the list did not show.
  // Among those, the supplier of the customer order written LAST comes first
  // (CU-01, 30.11): the document-activity order put another waiting supplier
  // above the order she had just created.
  const waitingFirst = ordered.filter(s => waiting.has(s.id))
    .sort((a, b) => (newestWaiting.get(b.id) ?? '').localeCompare(newestWaiting.get(a.id) ?? ''))
  const listedAll = [...waitingFirst, ...ordered.filter(s => !waiting.has(s.id))]
  const listed = showAll ? listedAll : listedAll.slice(0, Math.max(FIRST, waiting.size))

  return (
    <>
      <div className="bg-white rounded-2xl shadow-sm border p-4 mb-5" style={{ borderColor: 'var(--ds-border)' }}>
        <div className="flex items-center gap-2 mb-3">
          <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: ACCENT_BG }}>
            <Search className="w-4 h-4" style={{ color: ACCENT }} />
          </div>
          <div className="text-right">
            <h1 className="font-bold text-gray-800" style={{ fontSize: '17px' }}>חיפוש ספק</h1>
            <p className="text-gray-400" style={{ fontSize: '13px' }}>מסודר לפי הפעילות האחרונה — מה שזז לאחרונה למעלה</p>
          </div>
        </div>
        <SearchableSelect
          value={value}
          onChange={onChange}
          placeholder="— חיפוש לפי שם ספק או ח.פ —"
          allowClear
          options={ordered.map(s => ({
            value: s.id,
            label: s.name,
            keywords: [s.hp, line(s.id)].filter(Boolean).join(' '),
            dot: dot(s.id),
          }))}
        />
      </div>

      {!value && (
        <div className="bg-white rounded-2xl shadow-sm border overflow-hidden" style={{ borderColor: 'var(--ds-border)' }}>
          <div className="border-b" style={{ padding: '12px 16px', borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}>
            <h2 className="font-bold text-gray-800" style={{ fontSize: '15px', margin: 0 }}>ספקים לפי פעילות אחרונה</h2>
            {/* The dot's meaning, on screen. It lived only in a hover tooltip —
                which a finger on a tablet never produces. */}
            <div className="flex flex-wrap" style={{ gap: '6px 14px', marginTop: '6px', fontSize: '13px', color: 'var(--ds-text-2)' }}>
              {([['red', 'צריך החלטה שלך'], ['amber', 'ממתין לספק'], ['green', 'אין מה לעשות']] as const).map(([lvl, text]) => (
                <span key={lvl} className="inline-flex items-center" style={{ gap: '6px' }}>
                  <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, background: ATTENTION_COLOR[lvl], flex: 'none' }} />
                  {text}
                </span>
              ))}
            </div>
          </div>
          {listed.length === 0 && (
            <p className="text-center text-gray-400" style={{ fontSize: '14px', padding: '24px 12px', margin: 0 }}>
              {loading ? 'טוען…' : 'אין עדיין ספקים'}
            </p>
          )}
          {listed.map(s => {
            const d = dot(s.id)
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onChange(s.id)}
                className="w-full flex items-center gap-3 text-right"
                style={{
                  minHeight: 56, padding: '10px 16px', background: 'white', border: 'none',
                  borderBottom: '1px solid var(--ds-row-line)', cursor: 'pointer', fontFamily: 'inherit',
                }}
              >
                <span title={d.title} style={{ width: 10, height: 10, borderRadius: 999, background: d.color, flex: 'none' }} />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span className="block font-bold text-gray-800" style={{ fontSize: '14.5px' }}>{s.name}</span>
                  {/* What the dot says, in words, when it says anything. */}
                  {d.level !== 'green' && (
                    <span className="block" style={{ fontSize: '13px', color: d.color, fontWeight: 700, marginTop: 2 }}>{d.title}</span>
                  )}
                  {/* The owner (03.11): no "last activity" line — the list's order
                      already says that. The one thing worth a line is customer
                      orders waiting at this supplier. */}
                  {waiting.has(s.id) && (
                    <span className="inline-flex items-center gap-1 font-bold" style={{ fontSize: '13px', color: STATUS.orange.fg, marginTop: 2 }}>
                      <Users className="w-3.5 h-3.5" />
                      קיימות הזמנות לקוחות
                    </span>
                  )}
                </span>
                <ChevronLeft className="w-4 h-4" style={{ color: 'var(--ds-muted)', flex: 'none' }} />
              </button>
            )
          })}
          {ordered.length > FIRST && (
            <button
              type="button"
              onClick={() => setShowAll(!showAll)}
              className="w-full font-bold"
              style={{ minHeight: 48, background: 'white', border: 'none', color: ACCENT, cursor: 'pointer', fontFamily: 'inherit', fontSize: '13.5px' }}
            >{showAll ? 'פחות' : `כל הספקים (${ordered.length})`}</button>
          )}
        </div>
      )}
    </>
  )
}
