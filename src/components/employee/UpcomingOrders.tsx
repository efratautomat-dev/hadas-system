import ApiOrderTag from '../orders/ApiOrderTag'
import { useState } from 'react'
import { Truck, ThumbsUp, ChevronLeft } from 'lucide-react'
import { upcomingOrders, type Order } from '../../hooks/useOrders'

// ── הזמנות מספקים קרובות — the employee's home (DEMO ONLY, 03.11.2026) ─────────
//
// The owner, after the 31.10 round took the orders board off the home screen:
// bring back the list of supplier orders on their way. An order that arrived
// gets a 👍 and leaves the list — the same act as "הסחורה הגיעה" inside the
// supplier, which moves it to "הזמנות שהגיעו" there.
//
// Customer orders that ride on a supplier order are not rows of their own; the
// order they ride on names them ("עבור …"). Soonest expected first, orders with
// no expected date after them, newest ordered first among those.

const ACCENT = 'var(--brand-primary)'
const HAIR = 'var(--ds-border)'
const FIRST = 6

/** DD/MM/YYYY → YYYY-MM-DD, '' when absent. */
const isoOf = (d: string) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d || '')
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}

export default function UpcomingOrders({ orders, onLike, onOpenSupplier, loading = false }: {
  /** First read still out — "no orders on the way" would be a false statement. */
  loading?: boolean
  /** Every order (any state); filtered here. */
  orders: Order[]
  onLike: (orderId: string) => Promise<void>
  onOpenSupplier: (supplierId: string) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const live = orders.filter(o => !o.cancelledAt)
  const upcoming = upcomingOrders(orders)
    .sort((a, b) => {
      const ea = isoOf(a.expectedDate), eb = isoOf(b.expectedDate)
      if (ea && eb && ea !== eb) return ea.localeCompare(eb)
      if (!!ea !== !!eb) return ea ? -1 : 1
      return (b.isoDate || '').localeCompare(a.isoDate || '')
    })
  const listed = showAll ? upcoming : upcoming.slice(0, FIRST)

  const like = async (id: string) => {
    setBusy(id)
    try { await onLike(id) } finally { setBusy(null) }
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm border overflow-hidden mb-5" style={{ borderColor: HAIR }}>
      <div className="border-b flex items-center justify-between gap-2" style={{ padding: '12px 16px', borderColor: HAIR, background: 'var(--ds-th-bg)' }}>
        <h2 className="font-bold text-gray-800 inline-flex items-center gap-2" style={{ fontSize: '15px', margin: 0 }}>
          <Truck className="w-4 h-4" style={{ color: ACCENT }} />
          הזמנות מספקים קרובות
          <span style={{ fontSize: '13px', color: 'var(--ds-text-2)', fontWeight: 500 }}>· {upcoming.length}</span>
        </h2>
        <span style={{ fontSize: '13px', color: 'var(--ds-muted)' }}>הגיעה? 👍 והיא יורדת מהרשימה</span>
      </div>

      {upcoming.length === 0 && (
        <p className="text-center text-gray-400" style={{ fontSize: '14px', padding: '24px 12px', margin: 0 }}>{loading ? 'טוען…' : 'אין הזמנות בדרך'}</p>
      )}

      {listed.map(o => {
        const riders = [...(o.customerName ? [o] : []), ...live.filter(c => c.carriedBy === o.id)]
        return (
          <div key={o.id} className="flex items-center gap-2" style={{ borderBottom: '1px solid var(--ds-row-line)', paddingInlineEnd: 12 }}>
            <button
              type="button"
              onClick={() => onOpenSupplier(o.supplierId)}
              className="flex items-center gap-3 text-right"
              style={{ flex: 1, minWidth: 0, minHeight: 56, padding: '10px 16px', background: 'white', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
            >
              <span style={{ minWidth: 0, flex: 1 }}>
                <span className="block font-bold text-gray-800" style={{ fontSize: '14px' }}>
                  {o.supplierName}
                  <span style={{ fontWeight: 500, color: 'var(--ds-text-2)' }}> · {o.description || 'הזמנה'}</span>
                  <ApiOrderTag order={o} />
                </span>
                <span className="block" style={{ fontSize: '13px', color: 'var(--ds-text-2)', marginTop: 2 }}>
                  {[
                    o.expectedDate ? `צפי ${o.expectedDate}` : 'בלי צפי',
                    `הוזמן ${o.date}`,
                    riders.length > 0 && `עבור ${riders.map(c => c.customerName).join(', ')}`,
                  ].filter(Boolean).join(' · ')}
                </span>
              </span>
              <ChevronLeft className="w-4 h-4" style={{ color: 'var(--ds-muted)', flex: 'none' }} />
            </button>
            <LikeButton busy={busy === o.id} onClick={() => void like(o.id)} />
          </div>
        )
      })}

      {upcoming.length > FIRST && (
        <button
          type="button"
          onClick={() => setShowAll(!showAll)}
          className="w-full font-bold"
          style={{ minHeight: 44, background: 'white', border: 'none', color: ACCENT, cursor: 'pointer', fontFamily: 'inherit', fontSize: '13.5px' }}
        >{showAll ? 'פחות' : `כל ההזמנות (${upcoming.length})`}</button>
      )}
    </div>
  )
}

/** The 👍 — "the goods of this order arrived". Shared with the supplier's orders tab. */
export function LikeButton({ busy, onClick }: { busy?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title="ההזמנה הגיעה"
      aria-label="ההזמנה הגיעה"
      disabled={busy}
      onClick={e => { e.stopPropagation(); onClick() }}
      onKeyDown={e => e.stopPropagation()}
      className="inline-flex items-center justify-center gap-1.5 rounded-xl font-bold"
      style={{
        minHeight: 44, minWidth: 44, padding: '0 12px', flex: 'none', fontFamily: 'inherit', fontSize: '13px',
        border: '1.5px solid var(--ds-tint-done-2)', background: 'var(--ds-tint-done)', color: 'var(--ds-st-done)',
        cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1,
      }}
    >
      <ThumbsUp className="w-4 h-4" />
      הגיעה
    </button>
  )
}
