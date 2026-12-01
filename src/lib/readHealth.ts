// ─── Which reads failed, for the one banner that says so ─────────────────────
//
// A hook whose read failed used to set an `error` most screens never render —
// and the screens went on computing balances, ledgers and counts from whatever
// was (not) there: every invoice "unpaid" when the payments read failed, every
// delivery "unlinked" when the links read failed, an empty alert feed. The
// numbers looked final.
//
// Every data hook now reports here on each load: `reportRead(name, null)` on
// success, `reportRead(name, message)` on failure. <DataHealthBanner/> (Layout and
// the employee dashboard) shows one line naming what is missing while anything
// is, and disappears on the next successful load.

type Listener = () => void
const failures = new Map<string, string>()
const listeners = new Set<Listener>()

/** Hebrew name per data source, for the banner. */
export const READ_LABEL: Record<string, string> = {
  invoices: 'חשבוניות', payments: 'תשלומים', suppliers: 'ספקים', delivery_notes: 'תעודות משלוח',
  orders: 'הזמנות', alerts: 'התראות', ledger_resets: 'איפוסי כרטסת', invoice_payments: 'שיוך תשלומים לחשבוניות',
  delivery_links: 'קישורי תעודה-חשבונית', statement_checks: 'בדיקות כרטסת', returns: 'חזרות', statements: 'כרטסות',
  matching: 'הגדרות ההתאמות', tasks: 'משימות', wishes: 'בקשות', employees: 'עובדים', record_notes: 'שרשורי הערות',
  supplier_notes: 'הערות ספק', ledger_marks: 'סימוני ✓ בכרטסת',
}

export function reportRead(name: string, error: string | null | undefined): void {
  const had = failures.get(name)
  if (error) failures.set(name, error)
  else failures.delete(name)
  if (had !== (error || undefined)) for (const l of listeners) l()
}

export function readFailures(): [string, string][] {
  return [...failures]
}

export function subscribeReadHealth(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
