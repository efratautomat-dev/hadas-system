import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { isoToDisplay } from '../lib/dates'
import type { CustomerStatus } from '../lib/customerStatus'
import { subscribe } from '../lib/dataBus'

export type { CustomerStatus }

// ── Orders (spec ch. 7) ──────────────────────────────────────────────────────
// The board that replaces the WhatsApp group: a supplier, free text, a date.
//
// 🔑 D22 — AN ORDER IS NOT A SOURCE OF TRUTH. It is an indication that something
// was asked for. Quantity and money are settled by the delivery note against the
// invoice, never from here, and nothing in this hook may ever reach the ledger.
// It exists to catch goods early and to answer a waiting customer.

export type OrderStatus = 'order_waiting' | 'order_arrived'


/** A delivery already waiting for an invoice, offered instead of opening a new row. */
export interface ArrivalCandidate {
  id: string
  note_number: string | null
  date: string | null
  supplier_name: string | null
  /** Which door the candidate came through — a supplier's own note and a row an
   *  order opened are answered differently, and the question is unanswerable
   *  without knowing which one you are looking at. */
  intake_source?: string | null
  /** `awaiting_goods` = the row an ORDER opened and goods have not reached yet. */
  stage?: string | null
  /** When the row is an order's own: what was ordered (text only — never a figure). */
  order_description?: string | null
}

/** Is this candidate an order still waiting for goods, rather than a supplier's note? */
export const isOrderCandidate = (c: ArrivalCandidate) =>
  c.intake_source === 'order' || c.stage === 'awaiting_goods'

export interface Order {
  id: string
  supplierId: string
  supplierName: string
  description: string
  /** YYYY-MM-DD */
  isoDate: string
  /** DD/MM/YYYY */
  date: string
  status: OrderStatus
  arrivedAt: string | null
  /** Set once "הגיע" opened or linked a delivery row; that row is in the pipeline. */
  deliveryNoteId: string | null
  customerName: string | null
  customerPhone: string | null
  customerStatus: CustomerStatus | null
  /** DD/MM/YYYY, or '' when unknown — the common case. */
  expectedDate: string
  /**
   * The line through the notebook entry. `null` = live.
   *
   * Cancelled orders leave every board and every count, and survive in one
   * place: the notebook's "לא רלוונטיות" filter, struck through, with the reason
   * beside them. Nothing is deleted — "did we ever order that for her?" is the
   * question a notebook exists to answer.
   */
  cancelledAt: string | null
  cancelReason: string | null
  /** The order this customer order rides on. Demo only so far — no live column. */
  carriedBy?: string | null
  /** When the row was written (ISO). Orders the demo seed predates carry none. */
  createdAt?: string | null
  /** The integration key that opened it; null when a person did. */
  apiKeyName?: string | null
}

/**
 * A customer order still waiting for its customer — not delivered to her, not
 * crossed out. The owner (03.11): a supplier with any of these is flagged in the
 * employee's supplier list and on the supplier's page. By supplier only — no
 * attempt to tie it to a particular supplier order.
 */
export const isWaitingCustomerOrder = (o: Order) =>
  !!o.customerName && !o.cancelledAt && o.customerStatus !== 'customer_delivered'

/** Supplier orders still on their way — the employee's "upcoming" list and its count. */
export const upcomingOrders = (orders: Order[]) => orders.filter(isOnTheWay)

/** Goods for this row are here. (No partial arrival — owner, 28.11: an order
 *  arrived or it did not; what was missing is written on the order's note.) */
export const hasArrived = (o: Order) => o.status === 'order_arrived'

/**
 * Still coming from the supplier — the ONE rule behind "בדרך", the employee's
 * upcoming list and the orders screen (05.11). Not here: a customer's request
 * nobody has ordered from the supplier yet (it waits in the customers book, and a
 * 👍 beside it claimed goods were on the way).
 */
export const isOnTheWay = (o: Order) =>
  !o.cancelledAt && !o.carriedBy && !hasArrived(o)
  && !(o.customerName && (o.customerStatus ?? 'customer_waiting') === 'customer_waiting')

export function useOrders() {
  const [data, setData]       = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      // `orders` carries no money columns, so unlike invoices/suppliers/delivery
      // notes there is no masking view to read through — the base table is the
      // whole story and employees are meant to see it.
      const { data: rows, error: err } = await readAll(() => supabase
        .from('orders').select('*').order('date', { ascending: false }).order('id'))
      if (err) {
        // Keep the last good orders — an empty list would read as "no orders".
        setError(err.message)
        reportRead('orders', err.message)
      } else {
        setData((rows ?? []).map(r => ({
          id:             String(r.id),
          supplierId:     r.supplier_id   ?? '',
          supplierName:   r.supplier_name ?? '',
          description:    r.description   ?? '',
          isoDate:        r.date          ?? '',
          date:           isoToDisplay(r.date ?? ''),
          status:         (r.status as OrderStatus) ?? 'order_waiting',
          arrivedAt:      r.arrived_at      ?? null,
          deliveryNoteId: r.delivery_note_id ?? null,
          customerName:   r.customer_name  ?? null,
          customerPhone:  r.customer_phone ?? null,
          customerStatus: (r.customer_status as CustomerStatus) ?? null,
          expectedDate:   isoToDisplay(r.expected_date ?? ''),
          cancelledAt:    r.cancelled_at  ?? null,
          cancelReason:   r.cancel_reason ?? null,
          carriedBy:      r.carried_by    ?? null,
          createdAt:      r.created_at    ?? null,
          apiKeyName:     r.intake_source === 'api' ? r.api_key_name ?? 'API' : null,
        })))
        setError(null)
        reportRead('orders', null)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  // Same load-on-mount idiom as the twelve sibling hooks. The rule fires on all of
  // them and those instances are part of the repo's documented eslint baseline;
  // silenced HERE rather than written differently, because one hook that fetches
  // its data in a shape nothing else uses is the worse outcome. Whoever changes
  // the pattern should change it for all of them at once.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load() }, [load])

  useEffect(() => subscribe(['orders'], load), [load])

  const create = async (body: {
    supplierId: string; supplierName: string; description: string
    /** YYYY-MM-DD. Optional — the owner usually does not know (§7.7). */
    expectedDate?: string
    customerName?: string
    customerPhone?: string
    /**
     * Customer orders this one is carrying (`OrderForm`). The server marks each
     * `customer_ordered` — "הוזמנה מהספק" — because by sending this order that
     * is what happened to them.
     */
    joinedOrderIds?: string[]
  }) => {
    try {
      const res = await api.post('/orders', {
        supplier_id: body.supplierId, supplier_name: body.supplierName,
        description: body.description,
        // Empty strings are sent as null, not as ''. A blank customer name stored
        // as '' is a customer the screens then try to display.
        expected_date:  body.expectedDate  || null,
        customer_name:  body.customerName  || null,
        customer_phone: body.customerPhone || null,
        joined_order_ids: body.joinedOrderIds ?? [],
      })
      await load()
      return (res as { id?: string }).id
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בפתיחת ההזמנה: ${msg}`)
      throw err
    }
  }

  /** A delivery already waiting for an invoice, offered instead of opening a new one. */
  /**
   * One click: mark arrived and feed the pipeline (§7.e).
   *
   * Returns `needsChoice` when the supplier already has deliveries waiting for an
   * invoice — the usual case, because the note arrives by email before the goods.
   * The caller must then ASK; answering with `adopt` attaches that row, `forceNew`
   * opens a fresh one. Deciding here would silently merge two deliveries that
   * happen to share a supplier and a week.
   */
  const setCustomerStatus = async (id: string, next: CustomerStatus) => {
    try {
      await api.put(`/orders/${id}/customer-status`, { customer_status: next })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בעדכון סטטוס הלקוחה: ${msg}`)
      throw err
    }
  }

  const markArrived = async (
    id: string,
    choice?: { adopt?: string; forceNew?: boolean },
  ): Promise<{ needsChoice?: boolean; candidates?: ArrivalCandidate[]; deliveryNoteId?: string }> => {
    try {
      const res = await api.put(`/orders/${id}/arrived`, {
        delivery_note_id: choice?.adopt,
        force_new:        choice?.forceNew,
      }) as { needsChoice?: boolean; candidates?: ArrivalCandidate[]; deliveryNoteId?: string; delivery_note_id?: string }
      if (res?.needsChoice) return res
      await load()
      // The id is returned so the screen can OPEN the chain that was just created
      // instead of letting the order vanish off a list. Arrival is the moment the
      // goods become work, and the work is on the other screen.
      return { deliveryNoteId: res?.deliveryNoteId ?? res?.delivery_note_id }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בסימון ההגעה: ${msg}`)
      throw err
    }
  }

  /**
   * "ביטול הגעה" (owner, 28.11) — a 👍 pressed by mistake. Both roles, no
   * question asked; the order is "בדרך" again and can be marked arrived again.
   */
  const unarrive = async (id: string) => {
    try {
      await api.put(`/orders/${id}/unarrive`, {})
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בביטול ההגעה: ${msg}`)
      throw err
    }
  }

  /**
   * "אזל אצל הספק" — cross the entry out. A customer order says why (the server
   * requires it); a supplier order is cancelled with a plain "בטוח?" and no
   * reason (owner, 28.11), so `reason` may be ''.
   */
  const cancel = async (id: string, reason = '') => {
    try {
      await api.put(`/orders/${id}/cancel`, { reason })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בביטול ההזמנה: ${msg}`)
      throw err
    }
  }

  /** The supplier called back. Un-crossing is ordinary, so it is one click. */
  const uncancel = async (id: string) => {
    try {
      await api.put(`/orders/${id}/uncancel`, {})
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בהחזרת ההזמנה: ${msg}`)
      throw err
    }
  }

  /**
   * Edit the words on a customer order — never its stage, supplier or money.
   * `expectedDate` is YYYY-MM-DD, or '' to clear it.
   *
   * ⚠️ DEMO ONLY so far: the demo answers `PUT /orders/:id` (demoWrites); the live
   * hadas-api has no such route yet, so nothing outside DEMO_MODE calls this.
   */
  const update = async (id: string, body: {
    description: string; customerName: string; customerPhone: string; expectedDate: string
  }) => {
    try {
      await api.put(`/orders/${id}`, body)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בעדכון ההזמנה: ${msg}`)
      throw err
    }
  }

  /**
   * Open orders for one supplier, NEAREST DATE FIRST (§7.7) — the shape the
   * employee's "is there an order waiting for this?" question needs. Sorted here
   * rather than at each call site so the two screens that ask it cannot disagree.
   */
  const openForSupplier = useCallback((supplierId: string): Order[] =>
    data
      .filter(o => o.supplierId === supplierId && o.status !== 'order_arrived' && !o.cancelledAt)
      .sort((a, b) => (b.isoDate || '').localeCompare(a.isoDate || '')),
    [data])

  return { data, loading, error, create, markArrived, openForSupplier, setCustomerStatus, unarrive, cancel, uncancel, update, reload: load }
}
