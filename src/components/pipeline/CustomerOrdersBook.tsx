import ApiOrderTag from '../orders/ApiOrderTag'
import { useEffect, useRef, useState } from 'react'
import { RecordNotesThread } from '../shared/RecordNotesThread'
import { DateField } from '../ui/form'
import { Phone, User, Check, Ban, Pencil, ChevronDown } from 'lucide-react'
import { StatusBadge } from '../StatusBadge'
import { dsStatusClass, type DsStatus } from '../../theme/tokens'
import { hasArrived, type Order } from '../../hooks/useOrders'
import { CUSTOMER_STATUS_FLOW, CUSTOMER_STATUS_LABEL, type CustomerStatus } from '../../lib/customerStatus'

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

// The five customer stages on the four v2 status colours (design 29.11). Same
// word as before; the colour keeps its meaning — amber = something to do or to
// wait for, blue = in motion, green = done.
//   ⚠️ v1 had a fifth colour (orange, "הגיעה לחנות"); v2 has four. "הגיעה" goes
//   to amber: the shop now has to tell the customer, which is something to do.
const V2_CUSTOMER_STATUS: Record<CustomerStatus, DsStatus> = {
  customer_waiting:   'wait',
  customer_ordered:   'open',
  customer_arrived:   'wait',
  customer_notified:  'open',
  customer_delivered: 'done',
}

export interface CustomerOrdersBookProps {
  orders: Order[]
  /** Inside a design-v2 surface (הזמנות וסחורה): no box of its own, statuses as
   *  dot + word. Elsewhere the notebook keeps its current look until migrated. */
  embedded?: boolean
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
   * (31.10) — edit the words on an order (description, customer,
   * phone, expected date). Absent = no edit form.
   */
  onUpdate?: (orderId: string, body: { description: string; customerName: string; customerPhone: string; expectedDate: string }) => Promise<void>
  /** Inside a supplier's card the supplier name on every line is noise. */
  hideSupplier?: boolean
  /** Open on this order — its bucket chosen, its line open (home "לקוחות שמחכות", search). */
  focusId?: string | null
}

// The 31.10 notebook: three buckets, inline edit, a note thread per entry.
export default function CustomerOrdersBook(props: CustomerOrdersBookProps) {
  return <BucketBook {...props} />
}

// ── The 31.10 notebook ───────────────────────────────────────────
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

function BucketBook({ orders, onOpen, onSetStatus, onCancel, onUncancel, onUpdate, hideSupplier, focusId, embedded = false }: CustomerOrdersBookProps) {
  const all = orders
    .filter(o => !!o.customerName)
    .sort((a, b) => (b.isoDate || '').localeCompare(a.isoDate || ''))
  const bucketOf = (o: Order): Bucket =>
    o.cancelledAt ? 'cancelled' : o.customerStatus === 'customer_delivered' ? 'delivered' : 'active'
  const [bucket, setBucket] = useState<Bucket>('active')
  const [openId, setOpenId] = useState<string | null>(null)
  // Land on the asked-for order once it is loaded — the orders usually arrive
  // after the first render, so this is adjusted during render, not on mount.
  const [focusDone, setFocusDone] = useState<string | null>(null)
  const focused = focusId && focusId !== focusDone ? all.find(o => o.id === focusId) : undefined
  if (focused) {
    setFocusDone(focused.id)
    setBucket(bucketOf(focused))
    setOpenId(focused.id)
  }
  const shown = all.filter(o => bucketOf(o) === bucket)

  const chips: [Bucket, string][] = [['active', 'פעילות'], ['delivered', 'נמסרו'], ['cancelled', 'לא רלוונטיות']]

  return (
    <div className={embedded ? '' : 'bg-white border rounded-2xl overflow-hidden'} style={embedded ? undefined : { borderColor: 'var(--ds-border)' }} dir="rtl">
      <div className="flex gap-2 flex-wrap" style={{ padding: embedded ? '14px 20px' : '10px 14px', borderBottom: `1px solid ${embedded ? 'var(--ds-row-line)' : 'var(--ds-border)'}` }}>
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
                border: `1px solid ${on ? (embedded ? 'var(--ds-action)' : 'var(--brand-primary)') : (embedded ? 'var(--ds-border)' : 'var(--ds-border)')}`,
                background: on ? (embedded ? 'var(--ds-action)' : 'var(--brand-primary)') : 'white',
                color: on ? 'white' : (embedded ? 'var(--ds-text-2)' : 'var(--ds-text-2)'),
              }}
            >{label} · {n}</button>
          )
        })}
      </div>

      {shown.length === 0 && (
        <div className="text-center" style={{ padding: '34px 16px', fontSize: '14px', color: 'var(--ds-muted)' }}>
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
          embedded={embedded}
        />
      ))}
    </div>
  )
}

function BucketRow({ order: o, open, onToggle, hideSupplier, onOpen, onSetStatus, onCancel, onUncancel, onUpdate, embedded = false }: {
  embedded?: boolean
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
  // Whatever opens inline is brought to where she is looking (CU-05, 28.11):
  // the reason box and the edit form used to open below the fold, and she had
  // to go looking for them every time.
  const cancelRef = useRef<HTMLDivElement | null>(null)
  const editRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { if (cancelling) cancelRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, [cancelling])
  useEffect(() => { if (editing) editRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, [editing])
  const bodyRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { if (open) bodyRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [open])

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
    border: primary ? 'none' : '1px solid var(--ds-border)',
    background: primary ? 'var(--brand-primary)' : 'white',
    color: primary ? 'white' : 'var(--brand-primary)',
  })
  const input: React.CSSProperties = {
    width: '100%', minHeight: BTN_H, border: '1px solid var(--ds-border)', borderRadius: '10px',
    padding: '0 12px', fontSize: '14px', fontFamily: 'inherit', background: 'white',
  }

  return (
    <div style={{ borderBottom: `1px solid ${embedded ? 'var(--ds-row-line)' : 'var(--ds-row-line)'}`, background: open ? (embedded ? 'var(--ds-th-bg)' : 'var(--ds-th-bg)') : 'white' }}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } }}
        className="flex items-start justify-between gap-3 flex-wrap"
        style={{ padding: embedded ? '16px 20px' : '12px 16px', cursor: 'pointer', minHeight: 56, opacity: done && !open ? 0.75 : 1 }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <p className="flex items-center gap-2 font-bold text-gray-800 flex-wrap" style={{ fontSize: '14.5px', margin: 0 }}>
            <User className="w-3.5 h-3.5" style={{ color: 'var(--brand-primary)', flex: 'none' }} />
            {o.customerName}
            {o.customerPhone && (
              // Tap to call — on the tablet and the phone that is the whole point of
              // the number. It stays plain, readable text for a desk without a dialler.
              <a href={`tel:${o.customerPhone.replace(/[^\d+]/g, '')}`}
                onClick={e => e.stopPropagation()}
                onKeyDown={e => e.stopPropagation()}
                className="inline-flex items-center gap-1"
                style={{ fontSize: '12.5px', color: 'var(--brand-primary)', fontWeight: 600, textDecoration: 'underline', minHeight: 32 }}>
                <Phone className="w-3 h-3" />
                <span dir="ltr">{o.customerPhone}</span>
              </a>
            )}
          </p>
          <p style={{
            fontSize: '13.5px', color: o.cancelledAt ? 'var(--ds-muted)' : 'var(--ds-text-2)', margin: '3px 0 0',
            textDecoration: o.cancelledAt ? 'line-through' : undefined,
          }}>{o.description || '—'}<ApiOrderTag order={o} /></p>
          <p style={{ fontSize: '12px', color: 'var(--ds-muted)', margin: '2px 0 0' }}>
            {[!hideSupplier && o.supplierName, `הוזמן ${o.date}`, o.expectedDate && `צפי ${o.expectedDate}`].filter(Boolean).join(' · ')}
          </p>
          {o.cancelledAt && (
            <p style={{ fontSize: '12px', color: 'var(--ds-st-wait)', margin: '3px 0 0', fontWeight: 600 }}>
              לא רלוונטית · {o.cancelReason || 'ללא סיבה'}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2" style={{ flex: 'none' }}>
          {!o.cancelledAt && (embedded
            ? <span className={dsStatusClass(V2_CUSTOMER_STATUS[o.customerStatus ?? 'customer_waiting'])}>
                {CUSTOMER_STATUS_LABEL[o.customerStatus ?? 'customer_waiting']}
              </span>
            : <StatusBadge status={o.customerStatus ?? 'customer_waiting'} />)}
          <ChevronDown className="w-4 h-4" style={{ color: 'var(--ds-muted)', transform: open ? 'rotate(180deg)' : undefined }} />
        </div>
      </div>

      {open && (
        <div ref={bodyRef} style={{ padding: '4px 16px 16px', display: 'grid', gap: '12px' }}>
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
              <button type="button" disabled={busy} style={{ ...btn(), color: 'var(--ds-text-2)' }}
                onClick={() => { setCancelling(true); setReason('') }}>
                <Ban className="w-4 h-4 inline ml-1" />לא רלוונטית
              </button>
            )}
            {/* Only once goods came — before that the row is the order's own empty
                shell, and the button opened a "delivery note" with nothing in it. */}
            {o.deliveryNoteId && hasArrived(o) && onOpen && (
              <button type="button" style={btn()} onClick={() => onOpen(o.deliveryNoteId!)}>לתעודת המשלוח ←</button>
            )}
          </div>

          {/* The finer step stays changeable — the badge is the five-step line. */}
          {!o.cancelledAt && onSetStatus && (
            <div className="flex items-center gap-2 flex-wrap">
              <span style={{ fontSize: '12.5px', color: 'var(--ds-text-2)' }}>שלב:</span>
              <CustomerStatusControl order={o} onSet={onSetStatus} />
            </div>
          )}

          {cancelling && (
            <div ref={cancelRef} className="flex items-center gap-2 flex-wrap">
              <input value={reason} onChange={e => setReason(e.target.value)} autoFocus
                placeholder="למה? למשל: אזל אצל הספק" style={{ ...input, flex: '1 1 200px', width: 'auto' }} />
              <button type="button" disabled={busy || !reason.trim()} style={{ ...btn(true), opacity: reason.trim() ? 1 : 0.5 }}
                onClick={() => void run(async () => { await onCancel!(o.id, reason.trim()); setCancelling(false) })}>סימון</button>
              <button type="button" style={{ ...btn(), color: 'var(--ds-text-2)' }} onClick={() => setCancelling(false)}>ביטול</button>
            </div>
          )}

          {editing && onUpdate && (
            <div ref={editRef} className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <label className="text-xs font-bold" style={{ color: 'var(--ds-text-2)' }}>שם הלקוחה
                <input value={form.customerName} onChange={e => setForm({ ...form, customerName: e.target.value })} style={{ ...input, marginTop: 4 }} />
              </label>
              <label className="text-xs font-bold" style={{ color: 'var(--ds-text-2)' }}>טלפון
                <input value={form.customerPhone} dir="ltr" inputMode="tel" onChange={e => setForm({ ...form, customerPhone: e.target.value })} style={{ ...input, marginTop: 4, textAlign: 'right' }} />
              </label>
              <label className="text-xs font-bold" style={{ color: 'var(--ds-text-2)', gridColumn: '1 / -1' }}>מה הוזמן
                <input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} style={{ ...input, marginTop: 4 }} />
              </label>
              <label className="text-xs font-bold" style={{ color: 'var(--ds-text-2)' }}>צפי הגעה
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
                <button type="button" style={{ ...btn(), color: 'var(--ds-text-2)' }} onClick={() => setEditing(false)}>ביטול</button>
              </div>
            </div>
          )}

          {err && <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--ds-st-error)' }}>{err}</p>}

          <div>
            <div className="text-xs font-bold" style={{ color: 'var(--ds-text-2)', marginBottom: 6 }}>הערות</div>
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
              border: `1px solid ${on ? 'var(--brand-primary)' : 'var(--ds-border)'}`,
              background: 'white', color: on ? 'var(--brand-primary)' : 'var(--ds-text-2)',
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
        <p style={{ margin: 0, fontSize: '11.5px', color: 'var(--ds-st-error)', lineHeight: 1.5 }}>{err}</p>
      )}
      <button
        onClick={() => setOpen(false)}
        style={{ background: 'transparent', border: 'none', color: 'var(--ds-muted)', fontSize: '11.5px', cursor: 'pointer', padding: '2px 0' }}
      >סגירה</button>
    </div>
  )
}
