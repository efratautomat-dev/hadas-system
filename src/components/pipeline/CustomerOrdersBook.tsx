import { useState } from 'react'
import { RecordNotesThread } from '../shared/RecordNotesThread'
import { DateField } from '../ui/form'
import { Phone, User, Check, Ban, Pencil, ChevronDown } from 'lucide-react'
import { StatusBadge } from '../StatusBadge'
import type { Order } from '../../hooks/useOrders'
import { CUSTOMER_STATUS_FLOW, CUSTOMER_STATUS_LABEL, type CustomerStatus } from '../../lib/customerStatus'
import { DEMO_MODE } from '../../lib/demo'

// ── מחברת ההזמנות ────────────────────────────────────────────────────────────
//
// The owner asked for somewhere to see every customer order "like an open
// notebook", and the word is the specification: a notebook is read down the page,
// one entry per line, in the order things happened. It is not a table you sort and
// filter — it is a record you look through to answer "did we ever order that for
// her?".
//
// So this is deliberately NOT the pipeline table:
//   · newest first, grouped by day, the way a page fills up
//   · the CUSTOMER leads each line, not the supplier — she is what you are
//     looking for, and every other screen already leads with the supplier
//   · the phone number is right there, because the reason you looked her up is
//     usually to call her
//
// Arrived orders stay. A notebook you tear pages out of answers nothing about
// last month, and "did it arrive?" is exactly the question that brings someone
// here — so the state is shown rather than used to hide the line.

function dayLabel(iso: string) {
  if (!iso) return '—'
  const d = new Date(iso)
  const today = new Date()
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  const yest = new Date(today); yest.setDate(today.getDate() - 1)
  if (same(d, today)) return 'היום'
  if (same(d, yest))  return 'אתמול'
  return d.toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })
}

export interface CustomerOrdersBookProps {
  orders: Order[]
  /** Jump to the goods chain this order became, when it has one. */
  onOpen?: (deliveryNoteId: string) => void
  /** Move the customer line along. Absent = read-only notebook. */
  onSetStatus?: (orderId: string, next: CustomerStatus) => Promise<void>
  /**
   * Cross an entry out, with the reason she was given. Absent = the control is
   * not rendered — the same convention every other optional action here follows.
   */
  onCancel?: (orderId: string, reason: string) => Promise<void>
  /** The supplier called back. */
  onUncancel?: (orderId: string) => Promise<void>
  /**
   * What happens to `נמסר`.
   *
   * `hide`   — the employee's board. Handed over is finished, and a board she
   *            glances at mid-task should hold only what is still hers to do.
   * `bottom` — the manager's notebook. It keeps everything, because "did we ever
   *            order that for her?" is the question a notebook exists to answer,
   *            and a page you tore out answers nothing. Finished lines simply
   *            stop competing for the top.
   */
  delivered?: 'hide' | 'bottom'
  /**
   * DEMO ONLY (31.10) — edit the words on an order (description, customer,
   * phone, expected date). Absent = no edit form.
   */
  onUpdate?: (orderId: string, body: { description: string; customerName: string; customerPhone: string; expectedDate: string }) => Promise<void>
  /** DEMO ONLY — inside a supplier's card the supplier name on every line is noise. */
  hideSupplier?: boolean
}

// The 31.10 notebook (three buckets, inline edit, a note thread per entry) is
// demo-only; production keeps the classic notebook below, unchanged.
export default function CustomerOrdersBook(props: CustomerOrdersBookProps) {
  return DEMO_MODE ? <BucketBook {...props} /> : <ClassicBook {...props} />
}

function ClassicBook({
  orders, onOpen, onSetStatus, onCancel, onUncancel, delivered = 'bottom',
}: CustomerOrdersBookProps) {
  const all = orders
    .filter(o => !!o.customerName)
    .sort((a, b) => (b.isoDate || '').localeCompare(a.isoDate || ''))

  const isDone = (o: Order) => o.customerStatus === 'customer_delivered'
  /** Ordered from the supplier — or anywhere past it on the line. */
  const ordered = (o: Order) =>
    (o.customerStatus ?? 'customer_waiting') !== 'customer_waiting'
  /** Only the step she just took can be taken back; the rest already happened. */
  const canUntick = (o: Order) => (o.customerStatus ?? 'customer_waiting') === 'customer_ordered'
  // ── Two views of one notebook ───────────────────────────────────────────
  //
  // A crossed-out entry does not disappear — "did we ever order that for her?"
  // is the question a notebook exists to answer, and the answer is often "yes,
  // and the supplier said the model was discontinued". But it stops competing
  // for the eye: live entries by default, crossed-out ones behind a filter.
  const [view, setView] = useState<'live' | 'cancelled'>('live')
  const [cancelId, setCancelId] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const cancelled = all.filter(o => !!o.cancelledAt)
  const live = all.filter(o => !o.cancelledAt)
  const withCustomer = view === 'cancelled' ? cancelled : live.filter(o => !isDone(o))
  const done = view === 'cancelled' ? [] : (delivered === 'bottom' ? live.filter(isDone) : [])

  if (withCustomer.length === 0 && done.length === 0 && cancelled.length === 0) {
    return (
      <div
        className="bg-white border text-center"
        style={{ borderColor: '#EEEEF2', padding: '38px 16px', fontSize: '13.5px', color: '#9CA3AF' }}
      >
        אין הזמנות של לקוחות
      </div>
    )
  }

  // Group by day, in order, so the page reads like one that was written on.
  const days: { key: string; items: Order[] }[] = []
  for (const o of withCustomer) {
    const k = o.isoDate || ''
    const last = days[days.length - 1]
    if (last && last.key === k) last.items.push(o)
    else days.push({ key: k, items: [o] })
  }

  return (
    <div className="bg-white border" style={{ borderColor: '#EEEEF2' }}>
      {/* Offered only once there IS something crossed out. A filter for an empty
          set is a control that teaches nothing. */}
      {cancelled.length > 0 && (
        <div className="flex gap-1.5" style={{ padding: '8px 14px', borderBottom: '1px solid #EEEEF2' }}>
          {([['live', 'פעילות', live.filter(o => !isDone(o)).length], ['cancelled', 'לא רלוונטיות', cancelled.length]] as const)
            .map(([k, label, n]) => (
              <button
                key={k}
                onClick={() => setView(k)}
                className="rounded-full font-bold"
                style={{
                  fontSize: '11.5px', padding: '3px 11px', cursor: 'pointer',
                  border: `1px solid ${view === k ? '#1F2125' : '#E8E6EA'}`,
                  background: view === k ? '#1F2125' : 'white',
                  color: view === k ? 'white' : '#6B6E73', fontFamily: 'inherit',
                }}
              >{label} · {n}</button>
            ))}
        </div>
      )}
      {days.map(({ key, items }) => (
        <div key={key}>
          <div
            style={{
              padding: '8px 18px', background: '#FAFAFC', borderBottom: '1px solid #EEEEF2',
              fontSize: '11.5px', fontWeight: 800, color: '#9CA3AF', letterSpacing: '.03em',
            }}
          >{dayLabel(key)}</div>
          {items.map(o => (
            // The row is NOT a link to the pipeline. A notebook line is about the
            // promise to a person; the goods chain is a different subject, and
            // sending someone there for a click that looked like "read this
            // entry" loses the page she was reading. The chain is reachable, but
            // only from a control that says so.
            <div
              key={o.id}
              className="flex items-start justify-between gap-4 flex-wrap"
              style={{ padding: '13px 18px', borderBottom: '1px solid #F3F4F6' }}
            >
              {/* Read-only notebook (no setter) gets no tick — the same rule the
                  status control beside it already follows. */}
              {onSetStatus && !o.cancelledAt && (
              /* ── One click: "I ordered it" ──────────────────────────────
                  The full status line lives on the right and stays there — five
                  states, each one a real thing that happened. But ONE of them is
                  the owner's own action rather than someone else's: she picked up
                  the phone and ordered it. Making her open a picker to record her
                  own step is a tax on the step she takes most.
                  Once the goods have moved past it the tick locks: unticking then
                  would rewrite something that already happened. */
              <label
                onClick={e => e.stopPropagation()}
                title={
                  ordered(o) && (o.customerStatus ?? 'customer_waiting') !== 'customer_ordered'
                    ? 'ההזמנה כבר התקדמה — הסימון נשמר'
                    : ordered(o) ? 'בטלי את הסימון' : 'סמני שהזמנת מהספק'
                }
                style={{
                  flex: 'none', display: 'flex', alignItems: 'center', gap: '6px',
                  cursor: canUntick(o) || !ordered(o) ? 'pointer' : 'default',
                  paddingTop: '2px',
                }}
              >
                <input
                  type="checkbox"
                  checked={ordered(o)}
                  disabled={ordered(o) && !canUntick(o)}
                  onChange={() => { void onSetStatus(o.id, ordered(o) ? 'customer_waiting' : 'customer_ordered') }}
                  style={{ width: '17px', height: '17px', accentColor: 'var(--brand-primary)', cursor: 'inherit' }}
                />
                <span style={{ fontSize: '11.5px', color: ordered(o) ? 'var(--brand-primary)' : '#9CA3AF', fontWeight: 700 }}>
                  הוזמנה
                </span>
              </label>
              )}

              <div style={{ minWidth: 0, flex: 1 }}>
                <p className="flex items-center gap-2 font-bold text-gray-800" style={{ fontSize: '14px', margin: 0 }}>
                  <User className="w-3.5 h-3.5" style={{ color: 'var(--brand-primary)', flex: 'none' }} />
                  {o.customerName}
                  {o.customerPhone && (
                    <span
                      className="inline-flex items-center gap-1"
                      style={{ fontSize: '12px', color: '#6B6E73', fontWeight: 400 }}
                    >
                      <Phone className="w-3 h-3" style={{ color: '#9CA3AF' }} />
                      <span dir="ltr">{o.customerPhone}</span>
                    </span>
                  )}
                </p>
                <p
                  style={{
                    fontSize: '13.5px', color: o.cancelledAt ? '#9CA3AF' : '#4B5563', margin: '3px 0 0',
                    textDecoration: o.cancelledAt ? 'line-through' : undefined,
                  }}
                >{o.description || '—'}</p>
                {/* The reason, in the words she was given. This line is the whole
                    point of the feature: "אזל אצל הספק" and "הלקוחה התחרטה" send
                    the next person in opposite directions. */}
                {o.cancelledAt && (
                  <p style={{ fontSize: '12px', color: '#92400E', margin: '3px 0 0', fontWeight: 600 }}>
                    לא רלוונטית · {o.cancelReason || 'ללא סיבה'}
                    {onUncancel && (
                      <button
                        onClick={() => { void onUncancel(o.id) }}
                        style={{
                          background: 'none', border: 'none', padding: '0 8px', cursor: 'pointer',
                          color: 'var(--brand-primary)', fontSize: '11.5px', fontWeight: 700, fontFamily: 'inherit',
                        }}
                      >החזרה לפעילות</button>
                    )}
                  </p>
                )}
                {/* Crossing out asks for one sentence and will not proceed without
                    it — the same hard stop the ledger reset uses, for the same
                    reason: the reason IS the record. */}
                {cancelId === o.id ? (
                  <div className="flex items-center gap-1.5 flex-wrap" style={{ marginTop: '6px' }}>
                    <input
                      value={reason}
                      onChange={e => setReason(e.target.value)}
                      autoFocus
                      placeholder="למה? למשל: אזל אצל הספק"
                      style={{
                        flex: '1 1 190px', minWidth: 0, fontFamily: 'inherit', fontSize: '12.5px',
                        padding: '5px 9px', border: '1px solid #E2E4E9', background: '#FAFAFC',
                      }}
                    />
                    <button
                      disabled={busy || !reason.trim()}
                      onClick={async () => {
                        if (!reason.trim() || !onCancel) return
                        setBusy(true)
                        try { await onCancel(o.id, reason.trim()); setCancelId(null); setReason('') }
                        finally { setBusy(false) }
                      }}
                      className="font-bold"
                      style={{
                        background: reason.trim() ? 'var(--brand-primary)' : '#D6D7DD', color: 'white',
                        border: 'none', padding: '5px 11px', fontSize: '12px',
                        cursor: reason.trim() ? 'pointer' : 'not-allowed', fontFamily: 'inherit',
                      }}
                    >{busy ? 'שומר…' : 'סימון'}</button>
                    <button
                      onClick={() => { setCancelId(null); setReason('') }}
                      style={{ background: 'none', border: 'none', color: '#9CA3AF', fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit' }}
                    >ביטול</button>
                  </div>
                ) : (!o.cancelledAt && onCancel && (
                  <button
                    onClick={() => { setCancelId(o.id); setReason('') }}
                    className="inline-flex items-center gap-1"
                    style={{
                      background: 'none', border: 'none', padding: 0, marginTop: '4px',
                      color: '#9CA3AF', fontSize: '11.5px', fontWeight: 600,
                      cursor: 'pointer', fontFamily: 'inherit',
                    }}
                  ><Ban className="w-3 h-3" />לא רלוונטית</button>
                ))}
                <p style={{ fontSize: '12px', color: '#9CA3AF', margin: '2px 0 0' }}>
                  {o.supplierName}
                  {o.expectedDate ? ` · צפי ${o.expectedDate}` : ''}
                </p>
                {o.deliveryNoteId && onOpen && (
                  <button
                    onClick={() => onOpen(o.deliveryNoteId!)}
                    className="inline-flex items-center gap-1"
                    style={{
                      background: 'transparent', border: 'none', padding: 0, marginTop: '4px',
                      color: 'var(--brand-primary)', fontSize: '11.5px', fontWeight: 600,
                      cursor: 'pointer', fontFamily: 'inherit',
                    }}
                  >הסחורה בפייפליין ←</button>
                )}
              </div>
              {/* A crossed-out entry has no next step, so the five-state line
                  comes off it. What it has instead is the reason and a way back. */}
              {!o.cancelledAt && (
                <div onClick={e => e.stopPropagation()} style={{ flex: 'none' }}>
                  <CustomerStatusControl order={o} onSet={onSetStatus} />
                </div>
              )}
            </div>
          ))}
        </div>
      ))}

      {/* Handed over. Kept, and out of the way — the two things a finished line
          needs to be at once. */}
      {done.length > 0 && (
        <>
          <div
            style={{
              padding: '8px 18px', background: '#FAFAFC', borderTop: '1px solid #E2E4E9',
              borderBottom: '1px solid #EEEEF2', fontSize: '11.5px', fontWeight: 800,
              color: '#9CA3AF', letterSpacing: '.03em',
            }}
          >נמסר · {done.length}</div>
          {done.map(o => (
            <div
              key={o.id}
              className="flex items-start justify-between gap-4 flex-wrap"
              style={{ padding: '11px 18px', borderBottom: '1px solid #F3F4F6', opacity: 0.62 }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <p className="font-semibold text-gray-700" style={{ fontSize: '13.5px', margin: 0 }}>
                  {o.customerName}
                </p>
                <p style={{ fontSize: '12.5px', color: '#6B6E73', margin: '2px 0 0' }}>
                  {o.description || '—'}
                  <span style={{ color: '#9CA3AF' }}>{` · ${o.supplierName} · ${o.date}`}</span>
                </p>
              </div>
              <div style={{ flex: 'none' }}>
                <CustomerStatusControl order={o} onSet={onSetStatus} />
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  )
}


// ── The 31.10 notebook (DEMO ONLY) ───────────────────────────────────────────
//
// The owner's three buckets, as chips with counts:
//   פעילות        — still in motion; the sub-stage (ממתינה / הוזמנה מהספק /
//                   הגיעה לחנות / נמסרה הודעה) stays visible as the badge
//   נמסרו         — customer_status === 'customer_delivered'
//   לא רלוונטיות  — crossed out (`cancelledAt`), with "החזרה לפעילות"
// Newest first. A line opens in place: the edit form and the note thread.

type Bucket = 'active' | 'delivered' | 'cancelled'
const BTN_H = 44

function toIso(display: string): string {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(display || '')
  return m ? `${m[3]}-${m[2]}-${m[1]}` : ''
}

function BucketBook({ orders, onOpen, onSetStatus, onCancel, onUncancel, onUpdate, hideSupplier }: CustomerOrdersBookProps) {
  const all = orders
    .filter(o => !!o.customerName)
    .sort((a, b) => (b.isoDate || '').localeCompare(a.isoDate || ''))
  const bucketOf = (o: Order): Bucket =>
    o.cancelledAt ? 'cancelled' : o.customerStatus === 'customer_delivered' ? 'delivered' : 'active'
  const [bucket, setBucket] = useState<Bucket>('active')
  const [openId, setOpenId] = useState<string | null>(null)
  const shown = all.filter(o => bucketOf(o) === bucket)

  const chips: [Bucket, string][] = [['active', 'פעילות'], ['delivered', 'נמסרו'], ['cancelled', 'לא רלוונטיות']]

  return (
    <div className="bg-white border rounded-2xl overflow-hidden" style={{ borderColor: '#EEEEF2' }} dir="rtl">
      <div className="flex gap-2 flex-wrap" style={{ padding: '10px 14px', borderBottom: '1px solid #EEEEF2' }}>
        {chips.map(([k, label]) => {
          const n = all.filter(o => bucketOf(o) === k).length
          const on = bucket === k
          return (
            <button
              key={k}
              type="button"
              onClick={() => { setBucket(k); setOpenId(null) }}
              className="rounded-full font-bold"
              style={{
                minHeight: BTN_H, padding: '0 16px', fontSize: '13.5px', cursor: 'pointer', fontFamily: 'inherit',
                border: `1px solid ${on ? 'var(--brand-primary)' : '#E2E4E9'}`,
                background: on ? 'var(--brand-primary)' : 'white',
                color: on ? 'white' : '#4B5563',
              }}
            >{label} · {n}</button>
          )
        })}
      </div>

      {shown.length === 0 && (
        <div className="text-center" style={{ padding: '34px 16px', fontSize: '14px', color: '#9CA3AF' }}>
          {bucket === 'active' ? 'אין הזמנות לקוחות פעילות' : bucket === 'delivered' ? 'עוד לא נמסרו הזמנות' : 'אין הזמנות שסומנו לא רלוונטיות'}
        </div>
      )}

      {shown.map(o => (
        <BucketRow
          key={o.id}
          order={o}
          open={openId === o.id}
          onToggle={() => setOpenId(openId === o.id ? null : o.id)}
          hideSupplier={hideSupplier}
          onOpen={onOpen}
          onSetStatus={onSetStatus}
          onCancel={onCancel}
          onUncancel={onUncancel}
          onUpdate={onUpdate}
        />
      ))}
    </div>
  )
}

function BucketRow({ order: o, open, onToggle, hideSupplier, onOpen, onSetStatus, onCancel, onUncancel, onUpdate }: {
  order: Order
  open: boolean
  onToggle: () => void
  hideSupplier?: boolean
} & Pick<CustomerOrdersBookProps, 'onOpen' | 'onSetStatus' | 'onCancel' | 'onUncancel' | 'onUpdate'>) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ description: '', customerName: '', customerPhone: '', expectedDate: '' })
  const done = o.customerStatus === 'customer_delivered'

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null)
    try { await fn() } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const startEdit = () => {
    setForm({
      description: o.description ?? '', customerName: o.customerName ?? '',
      customerPhone: o.customerPhone ?? '', expectedDate: toIso(o.expectedDate),
    })
    setEditing(true)
  }

  const btn = (primary = false): React.CSSProperties => ({
    minHeight: BTN_H, padding: '0 14px', fontSize: '13.5px', fontWeight: 700, fontFamily: 'inherit',
    cursor: busy ? 'wait' : 'pointer', borderRadius: '10px',
    border: primary ? 'none' : '1px solid #DEDFE5',
    background: primary ? 'var(--brand-primary)' : 'white',
    color: primary ? 'white' : 'var(--brand-primary)',
  })
  const input: React.CSSProperties = {
    width: '100%', minHeight: BTN_H, border: '1px solid #DEDFE5', borderRadius: '10px',
    padding: '0 12px', fontSize: '14px', fontFamily: 'inherit', background: 'white',
  }

  return (
    <div style={{ borderBottom: '1px solid #F1F2F4', background: open ? '#FCFCFD' : 'white' }}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } }}
        className="flex items-start justify-between gap-3 flex-wrap"
        style={{ padding: '12px 16px', cursor: 'pointer', minHeight: 56, opacity: done && !open ? 0.75 : 1 }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <p className="flex items-center gap-2 font-bold text-gray-800 flex-wrap" style={{ fontSize: '14.5px', margin: 0 }}>
            <User className="w-3.5 h-3.5" style={{ color: 'var(--brand-primary)', flex: 'none' }} />
            {o.customerName}
            {o.customerPhone && (
              <span className="inline-flex items-center gap-1" style={{ fontSize: '12.5px', color: '#6B6E73', fontWeight: 400 }}>
                <Phone className="w-3 h-3" style={{ color: '#9CA3AF' }} />
                <span dir="ltr">{o.customerPhone}</span>
              </span>
            )}
          </p>
          <p style={{
            fontSize: '13.5px', color: o.cancelledAt ? '#9CA3AF' : '#4B5563', margin: '3px 0 0',
            textDecoration: o.cancelledAt ? 'line-through' : undefined,
          }}>{o.description || '—'}</p>
          <p style={{ fontSize: '12px', color: '#9CA3AF', margin: '2px 0 0' }}>
            {[!hideSupplier && o.supplierName, `הוזמן ${o.date}`, o.expectedDate && `צפי ${o.expectedDate}`].filter(Boolean).join(' · ')}
          </p>
          {o.cancelledAt && (
            <p style={{ fontSize: '12px', color: '#92400E', margin: '3px 0 0', fontWeight: 600 }}>
              לא רלוונטית · {o.cancelReason || 'ללא סיבה'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2" style={{ flex: 'none' }}>
          {!o.cancelledAt && <StatusBadge status={o.customerStatus ?? 'customer_waiting'} />}
          <ChevronDown className="w-4 h-4" style={{ color: '#9CA3AF', transform: open ? 'rotate(180deg)' : undefined }} />
        </div>
      </div>

      {open && (
        <div style={{ padding: '4px 16px 16px', display: 'grid', gap: '12px' }}>
          {/* ── Actions for this bucket ── */}
          <div className="flex gap-2 flex-wrap">
            {!o.cancelledAt && !done && onSetStatus && (
              <button type="button" disabled={busy} style={btn(true)}
                onClick={() => void run(() => onSetStatus(o.id, 'customer_delivered'))}>
                <Check className="w-4 h-4 inline ml-1" />נמסר ללקוחה
              </button>
            )}
            {o.cancelledAt && onUncancel && (
              <button type="button" disabled={busy} style={btn(true)}
                onClick={() => void run(() => onUncancel(o.id))}>החזרה לפעילות</button>
            )}
            {onUpdate && !editing && (
              <button type="button" disabled={busy} style={btn()} onClick={startEdit}>
                <Pencil className="w-4 h-4 inline ml-1" />עריכה
              </button>
            )}
            {!o.cancelledAt && !done && onCancel && !cancelling && (
              <button type="button" disabled={busy} style={{ ...btn(), color: '#6B7280' }}
                onClick={() => { setCancelling(true); setReason('') }}>
                <Ban className="w-4 h-4 inline ml-1" />לא רלוונטית
              </button>
            )}
            {o.deliveryNoteId && onOpen && (
              <button type="button" style={btn()} onClick={() => onOpen(o.deliveryNoteId!)}>לתעודת המשלוח ←</button>
            )}
          </div>

          {/* The finer step stays changeable — the badge is the five-step line. */}
          {!o.cancelledAt && onSetStatus && (
            <div className="flex items-center gap-2 flex-wrap">
              <span style={{ fontSize: '12.5px', color: '#6B7280' }}>שלב:</span>
              <CustomerStatusControl order={o} onSet={onSetStatus} />
            </div>
          )}

          {cancelling && (
            <div className="flex items-center gap-2 flex-wrap">
              <input value={reason} onChange={e => setReason(e.target.value)} autoFocus
                placeholder="למה? למשל: אזל אצל הספק" style={{ ...input, flex: '1 1 200px', width: 'auto' }} />
              <button type="button" disabled={busy || !reason.trim()} style={{ ...btn(true), opacity: reason.trim() ? 1 : 0.5 }}
                onClick={() => void run(async () => { await onCancel!(o.id, reason.trim()); setCancelling(false) })}>סימון</button>
              <button type="button" style={{ ...btn(), color: '#6B7280' }} onClick={() => setCancelling(false)}>ביטול</button>
            </div>
          )}

          {editing && onUpdate && (
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <label className="text-xs font-bold" style={{ color: '#6B6E73' }}>שם הלקוחה
                <input value={form.customerName} onChange={e => setForm({ ...form, customerName: e.target.value })} style={{ ...input, marginTop: 4 }} />
              </label>
              <label className="text-xs font-bold" style={{ color: '#6B6E73' }}>טלפון
                <input value={form.customerPhone} dir="ltr" inputMode="tel" onChange={e => setForm({ ...form, customerPhone: e.target.value })} style={{ ...input, marginTop: 4, textAlign: 'right' }} />
              </label>
              <label className="text-xs font-bold" style={{ color: '#6B6E73', gridColumn: '1 / -1' }}>מה הוזמן
                <input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} style={{ ...input, marginTop: 4 }} />
              </label>
              <label className="text-xs font-bold" style={{ color: '#6B6E73' }}>צפי הגעה
                <DateField value={form.expectedDate} onChange={e => setForm({ ...form, expectedDate: e.target.value })} style={{ ...input, marginTop: 4 }} />
              </label>
              <div className="flex items-end gap-2">
                <button type="button" disabled={busy || !form.description.trim() || !form.customerName.trim()}
                  style={{ ...btn(true), opacity: form.description.trim() && form.customerName.trim() ? 1 : 0.5 }}
                  onClick={() => void run(async () => {
                    await onUpdate(o.id, {
                      description: form.description.trim(), customerName: form.customerName.trim(),
                      customerPhone: form.customerPhone.trim(), expectedDate: form.expectedDate,
                    })
                    setEditing(false)
                  })}>{busy ? 'שומרת…' : 'שמירה'}</button>
                <button type="button" style={{ ...btn(), color: '#6B7280' }} onClick={() => setEditing(false)}>ביטול</button>
              </div>
            </div>
          )}

          {err && <p style={{ margin: 0, fontSize: '12.5px', color: '#DC2626' }}>{err}</p>}

          <div>
            <div className="text-xs font-bold" style={{ color: '#6B6E73', marginBottom: 6 }}>הערות</div>
            <RecordNotesThread supplierId={o.supplierId || null} recordType="order" recordId={o.id} />
          </div>
        </div>
      )}
    </div>
  )
}

// ── Moving the customer line ─────────────────────────────────────────────────
// A click opens the five steps, in order, with the current one marked. Not a
// dropdown: there are five, they are a sequence, and seeing the whole line is how
// you know what has and has not been done for her.
//
// `הגיעה לחנות` is offered like the rest — the system sets it when the goods land,
// but nothing stops a person from correcting it. What the system knows is where
// the goods are; what it does not know is what was said to her.
export function CustomerStatusControl({ order, onSet }: {
  order: Order
  onSet?: (orderId: string, next: CustomerStatus) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  // A write that fails must say so HERE. The hook catches and stores the message,
  // which nothing rendered — so a rejected status change looked exactly like a
  // click that did nothing, and there was no way to tell them apart.
  const [err, setErr] = useState<string | null>(null)
  const current = order.customerStatus ?? 'customer_waiting'

  if (!onSet) return <StatusBadge status={current} />

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}
        title="שינוי סטטוס"
      ><StatusBadge status={current} /></button>
    )
  }

  return (
    <div className="grid gap-1" style={{ minWidth: '170px' }}>
      {CUSTOMER_STATUS_FLOW.map(k => {
        const on = k === current
        return (
          <button
            key={k}
            disabled={busy}
            onClick={async () => {
              if (on) { setOpen(false); return }
              setBusy(true)
              setErr(null)
              try {
                await onSet(order.id, k)
                setOpen(false)
              } catch (e) {
                setErr(e instanceof Error ? e.message : String(e))
              } finally { setBusy(false) }
            }}
            className="inline-flex items-center gap-2"
            style={{
              padding: '6px 10px', fontSize: '12.5px', fontFamily: 'inherit',
              border: `1px solid ${on ? 'var(--brand-primary)' : '#E2E4E9'}`,
              background: 'white', color: on ? 'var(--brand-primary)' : '#4B5563',
              fontWeight: on ? 700 : 500, cursor: busy ? 'wait' : 'pointer',
              justifyContent: 'flex-start',
            }}
          >
            {on ? <Check className="w-3.5 h-3.5" /> : <span style={{ width: 14 }} />}
            {CUSTOMER_STATUS_LABEL[k]}
          </button>
        )
      })}
      {err && (
        <p style={{ margin: 0, fontSize: '11.5px', color: '#DC2626', lineHeight: 1.5 }}>{err}</p>
      )}
      <button
        onClick={() => setOpen(false)}
        style={{ background: 'transparent', border: 'none', color: '#9CA3AF', fontSize: '11.5px', cursor: 'pointer', padding: '2px 0' }}
      >סגירה</button>
    </div>
  )
}
