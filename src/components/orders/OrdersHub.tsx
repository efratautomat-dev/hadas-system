import { useMemo, useState } from 'react'
import { Plus, PackageCheck } from 'lucide-react'
import { Button } from '../ui/Button'
import { useOrders } from '../../hooks/useOrders'
import { useSuppliers } from '../../hooks/useSuppliers'
import { useEmployees } from '../../hooks/useEmployees'
import { intakeShort } from '../../lib/intakeSource'
import { CUSTOMER_STATUS_LABEL } from '../../lib/customerStatus'
import OrderForm from '../pipeline/OrderForm'
import GoodsIntake from '../pipeline/GoodsIntake'
import ArrivalChoice from '../pipeline/ArrivalChoice'
import ApiOrderTag from './ApiOrderTag'
import CustomerOrdersBook from '../pipeline/CustomerOrdersBook'
import { useNoteMatching } from './useNoteMatching'
import { useNarrow } from '../useNarrow'
import { isOnTheWay, type ArrivalCandidate, type Order } from '../../hooks/useOrders'

// ── הזמנות וסחורה — one screen, three tabs (DEMO ONLY, 26.10.2026) ──────────
//
// Built to the 21.10 prototype (https://claude.ai/artifact/NvX2eAwkGZ75Mojx8utKGN):
// tables, no pipeline strip. Every order row carries "קליטת סחורה" and
// "תעודת משלוח", and the customer orders riding on it. A customer order joined
// to a supplier order is no longer its own row here (the 25.10 gap) — it rides
// on the carrying order as a chip, and arrives with it.

type Tab = 'future' | 'intake' | 'customers'

export default function OrdersHub({ userEmail, onOpenNote }: {
  userEmail?: string
  /** A delivery note opens as its own PAGE (IN-10, 28.11) — never a dialog here. */
  onOpenNote: (noteId: string) => void
}) {
  const m = useNoteMatching()
  const { data: orders, create: createOrder, markArrived, setCustomerStatus, cancel, uncancel, update: updateOrder } = useOrders()
  const { data: suppliers } = useSuppliers()
  const { data: employees } = useEmployees()
  const [tab, setTab] = useState<Tab>('future')
  const narrow = useNarrow()
  const setOpenNote = onOpenNote
  const [newOrder, setNewOrder] = useState(false)
  const [intake, setIntake] = useState<null | { supplier?: { id: string; name: string }; adopt?: string; orderId?: string }>(null)
  const [arrival, setArrival] = useState<{ order: Order; candidates: ArrivalCandidate[] } | null>(null)

  const supplierOpts = suppliers.map(s => ({ id: s.id, name: s.name, hp: (s as { hp?: string }).hp }))
  const live = useMemo(() => orders.filter(o => !o.cancelledAt), [orders])
  const future = useMemo(() => live
    .filter(isOnTheWay)
    .sort((a, b) => (b.isoDate || '').localeCompare(a.isoDate || '')), [live])
  const riders = (o: Order) => live.filter(c => c.carriedBy === o.id)
  const received = useMemo(() => m.notes
    .filter(n => n.stage !== 'awaiting_goods' && !n.isDuplicate)
    .sort((a, b) => (b.isoDate || '').localeCompare(a.isoDate || '')), [m.notes])
  const empName = (id?: string) => employees.find(e => e.id === id)?.name ?? '—'
  const orderOfNote = (id: string) => orders.find(o => o.deliveryNoteId === id && !o.carriedBy)
  const customerCount = live.filter(o => o.customerName && o.customerStatus !== 'customer_delivered').length

  // "קליטת סחורה" on an order: the goods arrive INTO the row the order opened,
  // then the intake doors (photo / typing / handwritten sheet) record what came.
  // The order is marked arrived only when something was SAVED (05.11): closing
  // the form used to leave it "arrived" with nothing recorded. An order without
  // its own row (older data) still takes the old path, which has to open one.
  const startIntake = (o: Order) => {
    const own = o.deliveryNoteId ? m.noteById.get(o.deliveryNoteId) : undefined
    if (own && own.stage === 'awaiting_goods') {
      setIntake({ supplier: { id: o.supplierId, name: o.supplierName }, adopt: own.id, orderId: o.id })
    } else void arrive(o)
  }
  const arrive = async (o: Order, choice?: { adopt?: string; forceNew?: boolean }) => {
    const res = await markArrived(o.id, choice)
    if (res.needsChoice) { setArrival({ order: o, candidates: res.candidates ?? [] }); return }
    setArrival(null)
    await m.notesApi.reload()
    setIntake({ supplier: { id: o.supplierId, name: o.supplierName }, adopt: res.deliveryNoteId ?? undefined })
  }

  const tabs: [Tab, string, number][] = [
    ['future', 'הזמנות עתידיות', future.length],
    ['intake', 'קליטת סחורה', received.length],
    ['customers', 'מחברת לקוחות', customerCount],
  ]
  // Design v2 (29.11.2026): the first screen migrated to the tokens in
  // src/index.css (`--ds-*`, `.ds-v2 …`). Tabs and the table sit in ONE white
  // surface with the soft shadow instead of two boxes; every colour is a token.
  // Nothing moved and no word changed — the tabs and the two buttons are still
  // one row above the list, the columns are the same columns.
  const card: React.CSSProperties = { border: '1px solid var(--ds-border)', borderRadius: 16, padding: 16, background: 'var(--ds-surface)' }

  return (
    <div className="ds-v2 space-y-4" style={{ direction: 'rtl' }}>
      <div className="ds-surface">
      <div className="ds-surface-head">
        <nav aria-label="לשוניות" className="flex gap-1 flex-wrap">
          {tabs.map(([k, l, n]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`ds-tab${tab === k ? ' is-active' : ''}`}>
              {l} <span className="ds-count">{n}</span>
            </button>
          ))}
        </nav>
        <div className="flex gap-2 flex-wrap" style={{ paddingBottom: 10 }}>
          <Button variant="outline" onClick={() => setIntake({})}><PackageCheck className="w-4 h-4 inline ml-1" />קליטת סחורה בלי הזמנה</Button>
          <Button onClick={() => setNewOrder(true)}><Plus className="w-4 h-4 inline ml-1" />הזמנה חדשה</Button>
        </div>
      </div>

      {tab === 'future' && narrow && (
        <div className="ds-surface-body space-y-2.5">
          {future.map(o => {
            const note = o.deliveryNoteId ? m.noteById.get(o.deliveryNoteId) : undefined
            const hasGoods = !!note && note.stage !== 'awaiting_goods'
            const chips = [...(o.customerName ? [o] : []), ...riders(o)]
            return (
              <div key={o.id} className="ds-card" style={card}>
                <div className="flex items-start justify-between gap-2">
                  <div className="font-bold" style={{ fontSize: 15 }}>{o.supplierName}</div>
                </div>
                <div className="mt-1.5" style={{ fontSize: 15 }}>{o.description || '—'}<ApiOrderTag order={o} /></div>
                <div className="ds-text-2 mt-1" style={{ fontSize: 13 }}>הוזמן {o.date}{o.expectedDate ? ` · צפי ${o.expectedDate}` : ''}</div>
                {chips.length > 0 && (
                  <div className="flex gap-1 flex-wrap mt-2">
                    {chips.map(c => (
                      <button key={c.id} type="button" onClick={() => setTab('customers')} className="ds-tag">
                        {c.customerName}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex gap-2 flex-wrap mt-3">
                  {!hasGoods && <Button onClick={() => startIntake(o)}>קליטת סחורה</Button>}
                  <Button variant="outline" disabled={!hasGoods}
                    title={hasGoods ? '' : 'הסחורה עוד לא הגיעה'}
                    onClick={() => note && setOpenNote(note.id)}>תעודת משלוח</Button>
                </div>
              </div>
            )
          })}
          {future.length === 0 && <div className="ds-muted text-center" style={{ padding: '32px 12px', fontSize: 15 }}>אין הזמנות פתוחות</div>}
        </div>
      )}

      {tab === 'future' && !narrow && (
        <div className="overflow-x-auto">
          <table className="ds-table" style={{ minWidth: 940 }}>
            <thead><tr>
              {['ספק', 'הזמנה', 'הוזמן', 'צפי', 'הזמנות לקוחות', 'פעולות'].map(h => <th key={h}>{h}</th>)}
            </tr></thead>
            <tbody>
              {future.map(o => {
                const note = o.deliveryNoteId ? m.noteById.get(o.deliveryNoteId) : undefined
                const hasGoods = !!note && note.stage !== 'awaiting_goods'
                const chips = [...(o.customerName ? [o] : []), ...riders(o)]
                return (
                  <tr key={o.id}>
                    <td className="font-bold">{o.supplierName}</td>
                    <td style={{ maxWidth: 240 }}>{o.description || '—'}<ApiOrderTag order={o} /></td>
                    <td className="whitespace-nowrap ds-text-2">{o.date}</td>
                    <td className="whitespace-nowrap ds-text-2">{o.expectedDate || '—'}</td>
                    <td>
                      <div className="flex gap-1 flex-wrap">
                        {chips.length === 0 && <span className="ds-muted">—</span>}
                        {chips.map(c => (
                          <button key={c.id} type="button" onClick={() => setTab('customers')} className="ds-tag"
                            title={c.customerStatus ? CUSTOMER_STATUS_LABEL[c.customerStatus] : ''}>
                            {c.customerName}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="flex gap-1.5 flex-wrap">
                        {!hasGoods && <Button size="sm" onClick={() => startIntake(o)}>קליטת סחורה</Button>}
                        <Button size="sm" variant="outline" disabled={!hasGoods}
                          title={hasGoods ? '' : 'הסחורה עוד לא הגיעה'}
                          onClick={() => note && setOpenNote(note.id)}>תעודת משלוח</Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
              {future.length === 0 && <tr><td colSpan={6} className="ds-muted text-center" style={{ padding: '32px 12px' }}>אין הזמנות פתוחות</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'intake' && narrow && (
        <div className="ds-surface-body space-y-2.5">
          {received.map(n => {
            const o = orderOfNote(n.id)
            return (
              <div key={n.id} className="ds-card cursor-pointer" style={card} onClick={() => setOpenNote(n.id)}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold" style={{ fontSize: 15 }}>{n.supplierName}</div>
                    <div className="ds-text-2 mt-0.5" style={{ fontSize: 13 }}>{n.date} · {intakeShort(n.intakeSource)} · {empName(n.employeeId)}</div>
                  </div>
                  <span className="ds-link whitespace-nowrap" style={{ fontSize: 14 }}>תעודה {n.noteNumber || ''}</span>
                </div>
                <div className="mt-2" style={{ fontSize: 15 }}>
                  <span className="ds-text-2">הזמנה: </span>
                  {o ? (o.description || o.date) : <span className="ds-muted">בלי הזמנה</span>}<ApiOrderTag order={o} />
                </div>
                {n.notes && <div className="ds-text-2 mt-1" style={{ fontSize: 14 }}>{n.notes}</div>}
              </div>
            )
          })}
          {received.length === 0 && <div className="ds-muted text-center" style={{ padding: '32px 12px', fontSize: 15 }}>עוד לא נקלטה סחורה</div>}
        </div>
      )}

      {tab === 'intake' && !narrow && (
        <div className="overflow-x-auto">
          <table className="ds-table" style={{ minWidth: 820 }}>
            <thead><tr>
              {['תאריך', 'ספק', 'איך נקלט', 'מי קלט', 'הזמנה', 'תעודה', 'הערות'].map(h => <th key={h}>{h}</th>)}
            </tr></thead>
            <tbody>
              {received.map(n => {
                const o = orderOfNote(n.id)
                return (
                  <tr key={n.id} className="is-link" onClick={() => setOpenNote(n.id)}>
                    <td className="whitespace-nowrap ds-text-2">{n.date}</td>
                    <td className="font-bold">{n.supplierName}</td>
                    <td className="whitespace-nowrap">{intakeShort(n.intakeSource)}</td>
                    <td>{empName(n.employeeId)}</td>
                    <td>{o ? (o.description || o.date) : <span className="ds-muted">בלי הזמנה</span>}<ApiOrderTag order={o} /></td>
                    <td><span className="ds-link">תעודה {n.noteNumber || ''}</span></td>
                    <td className="ds-text-2" style={{ maxWidth: 220 }}>{n.notes || '—'}</td>
                  </tr>
                )
              })}
              {received.length === 0 && <tr><td colSpan={7} className="ds-muted text-center" style={{ padding: '32px 12px' }}>עוד לא נקלטה סחורה</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'customers' && (
        <CustomerOrdersBook embedded orders={orders} onOpen={setOpenNote} onSetStatus={setCustomerStatus} onCancel={cancel} onUncancel={uncancel} onUpdate={updateOrder} />
      )}
      </div>

      {newOrder && (
        <OrderForm
          suppliers={supplierOpts}
          onClose={() => setNewOrder(false)}
          openOrders={live.filter(o => o.status !== 'order_arrived').map(o => ({
            id: o.id, supplierId: o.supplierId, description: o.description, date: o.date,
            expectedDate: o.expectedDate, customerName: o.customerName, customerStatus: o.customerStatus,
          }))}
          onCreate={async d => { await createOrder(d) }}
        />
      )}

      {intake && (
        <GoodsIntake
          suppliers={supplierOpts}
          lockedSupplier={intake.supplier}
          adoptNoteId={intake.adopt}
          capturedBy={userEmail}
          onClose={() => setIntake(null)}
          onSaved={intake.orderId && intake.adopt ? async () => {
            const ord = orders.find(o => o.id === intake.orderId)
            if (ord && ord.status !== 'order_arrived') await markArrived(ord.id, { adopt: intake.adopt })
          } : undefined}
          onOpenDelivery={id => { setIntake(null); onOpenNote(id) }}
          onCreate={async d => {
            const res = await m.notesApi.create(d)
            if (res?.needsChoice) return res
            await m.notesApi.reload()
            return res
          }}
        />
      )}

      {arrival && (
        <ArrivalChoice
          supplierName={arrival.order.supplierName}
          candidates={arrival.candidates}
          onClose={() => setArrival(null)}
          onPick={async id => { await arrive(arrival.order, { adopt: id }) }}
          onNew={async () => { await arrive(arrival.order, { forceNew: true }) }}
        />
      )}
    </div>
  )
}
