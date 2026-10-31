import { enteredAt } from './recency'
import { daysBetween, todayIso } from './clock'

// ── "מה קרה אחרון אצל הספק" — one definition of a supplier's last activity ──
//
// The owner (31.10): the supplier list is ordered by what happened last, not by
// name — the supplier she is about to look for is almost always the one where
// something just moved. "Something" is: a document entered the system (an
// invoice, a credit note, a delivery note), a payment was recorded, or someone
// wrote a note. Newest first; a supplier with nothing at all sinks to the bottom.
//
// Plain arrays in, a Map out — no hooks, no fetching — so the employee home and
// the manager's supplier list compute it the same way from whatever they have
// already loaded. Callers who must not see payments (employees) simply omit them.
//
// Every timestamp is ISO-ish, so a string compare is chronological — the same
// reasoning as `newestFirst` in ./recency, whose precedence (`enteredAt`) is
// reused here for documents: newest means when the row ENTERED the system.

export interface SupplierActivity {
  /** ISO timestamp (or YYYY-MM-DD) of the latest event. */
  at: string
  /** What happened, in a few words — e.g. "חשבונית 1234 נכנסה". */
  label: string
}

type Dated = { createdAt?: string | null; created_at?: string | null }

export interface ActivityInputs {
  /** Invoices and credit notes (`useInvoices().data`). Amounts are not read for
   *  money — only the sign, as a fallback to `invoice_type`, to tell a credit. */
  invoices: (Dated & {
    supplierId?: string | null
    emailReceivedAt?: string | null
    invoiceDate?: string | null
    invoiceNumber?: string | null
    invoice_type?: string | null
    amount?: number | null
    isDuplicate?: boolean
  })[]
  /** Delivery notes (`useDeliveryNotes().data`). An order's placeholder row that
   *  is still waiting for goods is not a document yet and is skipped. */
  deliveryNotes: (Dated & {
    supplierId?: string | null
    receivedAt?: string | null
    isoDate?: string | null
    noteNumber?: string | null
    intakeSource?: string | null
    stage?: string | null
    isDuplicate?: boolean
  })[]
  /** Optional — leave out where payments are not visible (employees). */
  payments?: (Dated & { supplierId?: string | null; supplier_id?: string | null; date?: string | null })[]
  /** `record_notes` rows (`useRecordNotes().notes`). */
  recordNotes: { supplierId: string | null; createdAt: string; recordType?: string }[]
  /** `supplier_notes` rows — the notes written on the supplier itself. */
  supplierNotes: { supplierId?: string | null; supplier_id?: string | null; createdAt?: string | null; created_at?: string | null }[]
}

const NOTE_ON: Record<string, string> = {
  invoice: 'הערה על חשבונית',
  delivery_note: 'הערה על תעודת משלוח',
  payment: 'הערה על תשלום',
  return: 'הערה על חזרה',
  order: 'הערה על הזמנה',
  statement: 'הערה על כרטסת',
}

/**
 * The latest activity per supplier.
 *
 * @returns Map<supplierId, { at, label }> — only suppliers with at least one
 *          dated event appear. Sort with `byLastActivity`.
 */
export function lastActivityBySupplier(input: ActivityInputs): Map<string, SupplierActivity> {
  const out = new Map<string, SupplierActivity>()
  const offer = (supplierId: string | null | undefined, at: string | null | undefined, label: string) => {
    if (!supplierId || !at) return
    const cur = out.get(supplierId)
    if (!cur || at > cur.at) out.set(supplierId, { at, label })
  }

  for (const i of input.invoices) {
    if (i.isDuplicate) continue
    const credit = i.invoice_type === 'זיכוי' || (typeof i.amount === 'number' && i.amount < 0)
    const num = (i.invoiceNumber ?? '').trim()
    offer(i.supplierId, enteredAt(i), credit
      ? `זיכוי${num ? ` ${num}` : ''} נכנס`
      : `חשבונית${num ? ` ${num}` : ''} נכנסה`)
  }

  for (const n of input.deliveryNotes) {
    if (n.isDuplicate) continue
    if (n.intakeSource === 'invoice') continue
    if (n.intakeSource === 'order' && (n.stage ?? 'awaiting_goods') === 'awaiting_goods') continue
    const num = (n.noteNumber ?? '').trim()
    offer(n.supplierId, enteredAt(n), `תעודת משלוח${num ? ` ${num}` : ''} נקלטה`)
  }

  for (const p of input.payments ?? []) {
    offer(p.supplierId ?? p.supplier_id, p.createdAt || p.created_at || p.date, 'נרשם תשלום')
  }

  for (const r of input.recordNotes) {
    offer(r.supplierId, r.createdAt, NOTE_ON[r.recordType ?? ''] ?? 'נכתבה הערה')
  }

  for (const s of input.supplierNotes) {
    offer(s.supplierId ?? s.supplier_id, s.createdAt || s.created_at, 'הערה על הספק')
  }

  return out
}

/** Comparator over supplier ids: latest activity first, none last, then by name. */
export function byLastActivity(
  activity: Map<string, SupplierActivity>,
): (a: { id: string; name: string }, b: { id: string; name: string }) => number {
  return (a, b) => {
    const x = activity.get(a.id)?.at ?? ''
    const y = activity.get(b.id)?.at ?? ''
    if (x !== y) {
      if (!x) return 1
      if (!y) return -1
      return x < y ? 1 : -1
    }
    return a.name.localeCompare(b.name, 'he')
  }
}

/** "היום" / "אתמול" / "לפני 3 ימים" / DD.MM.YY — the "when" half of the line. */
export function activityWhen(at: string): string {
  const days = daysBetween(at, todayIso())
  if (days === null) return ''
  if (days <= 0) return 'היום'
  if (days === 1) return 'אתמול'
  if (days < 7) return `לפני ${days} ימים`
  const s = at.slice(0, 10)
  return `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(2, 4)}`
}
