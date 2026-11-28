// ── Matching: payment ↔ invoice, delivery note ↔ invoice, credit note ↔ return ──
//
// The owner's rules (31.10.2026), in one place so the demo, the screens and —
// later — the server job all decide the same way:
//
// * Everything counts only from `matching_start_date` (app_settings). An invoice
//   dated before it is "paid before tracking began": shown loudly, never treated
//   as the truth, never asking for work.
// * Payments: she can mark any document "שולם" with a date, and the system
//   SUGGESTS the supplier's payments that fit (same amount first, then nearest
//   by date) — or she links a payment to its invoices from the payment's side.
//   ON TOP of that, the WEEKLY JOB is back (owner, 17.11.2026 — reverses 05.11
//   §12): it closes an invoice with a payment on its own, but only when the pair
//   is unique on BOTH sides — same supplier, same amount to the agora, the
//   payment within PAY_WINDOW of the invoice date, no second payment and no
//   second invoice that would fit as well. Everything it did not close is listed
//   in Settings → התאמות, each with the reason (`explainPayment` & co. below,
//   built on the SAME candidate function, so the reason and the job never
//   disagree). A link she undoes is remembered as rejected and never redone.
// * Delivery note ↔ invoice and credit ↔ return still link automatically, and
//   only when unambiguous: exactly one candidate, same supplier, same amount to
//   the agora. Two candidates, a partial or a combined one — nothing is linked.
// * A payment is dated by its EXECUTION date (`payment_date`), never by when the
//   money leaves the bank (`value_date`). A post-dated cheque pays the invoice the
//   day it is written.
// * A credit note is a negative invoice AND a returns row. Returns are
//   documentation only; they never touch a balance or VAT.
//
// Pure functions, no I/O. The caller supplies rows and writes the results.
//
// ⚠️ TWINNED: `supabase/functions/_shared/matching.ts` is a byte copy of this
// file below its header (the edge functions — the weekly job and ingest — run
// these same rules on Deno). `scripts/check-twins.mjs` fails `npm run lint` and
// `npm run build` on one character of drift. Change both, or neither.

type Row = Record<string, unknown>

// Local, deliberately: `round2` also lives in vat.ts, but this file may not
// import anything — its Deno twin cannot reach `src/`, and an import path that
// differs between the two copies would break the byte comparison. One line, the
// same as vat.ts's; the twin guard keeps the two copies of THIS file honest.
const round2 = (n: number): number => Math.round(n * 100) / 100

export const MATCHING_START_KEY = 'matching_start_date'

/** How long after a delivery an invoice may still be its match (and before). */
export const DN_WINDOW_DAYS = 45

const str = (v: unknown) => (v == null ? '' : String(v))
const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const day = (v: unknown) => str(v).slice(0, 10)
// Equal to the agora, and not zero once rounded (0.004 vs 0.003 is not "the same").
const sameMoney = (a: unknown, b: unknown) =>
  round2(Math.abs(num(a))) === round2(Math.abs(num(b))) && round2(Math.abs(num(a))) !== 0
/** A real calendar day, YYYY-MM-DD — anything else never enters a date comparison. */
// Round-trips, so 2026-02-30 (which Date.parse quietly rolls to 2.3) is refused.
const isIsoDay = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const t = Date.parse(v)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v
}

function daysApart(a: string, b: string): number {
  const ta = Date.parse(a.slice(0, 10))
  const tb = Date.parse(b.slice(0, 10))
  if (Number.isNaN(ta) || Number.isNaN(tb)) return Infinity
  return Math.abs(ta - tb) / 86_400_000
}

const isCredit = (inv: Row) => num(inv.total_amount) < 0
const isLiveInvoice = (inv: Row) => !inv.is_duplicate && !inv.has_error
const CANCELLED = new Set(['cancelled', 'canceled', 'מבוטל', 'בוטל'])
const isLivePayment = (p: Row) => !p.cancelled_at && !CANCELLED.has(str(p.status).trim().toLowerCase())

// ─── Payment ↔ invoice ───────────────────────────────────────────────────────

export type InvoicePaymentLink = {
  invoice_id: string
  /** The payment she picked — or null: marked paid with a date only. */
  payment_id: string | null
  /** When it was paid: the picked payment's execution date, or the date she typed. */
  paid_date: string
  /** 'manual' — she chose it; 'auto' — the weekly job closed it (17.11). */
  matched_by: 'auto' | 'manual'
  matched_at: string
}

export type PaidState =
  | { kind: 'pre_tracking' }
  | { kind: 'paid'; paymentIds: string[]; paidDate: string; auto: boolean }
  | { kind: 'unpaid' }
  | { kind: 'credit' }

/** Where an invoice stands, payment-wise. */
export function paidState(inv: Row, links: InvoicePaymentLink[], startDate: string | null): PaidState {
  if (isCredit(inv)) return { kind: 'credit' }
  const mine = links.filter(l => l.invoice_id === str(inv.id))
  // Her own mark wins over "before tracking": she can still record that an old
  // invoice was paid, and when.
  if (mine.length) return {
    kind: 'paid',
    paymentIds: mine.map(l => l.payment_id).filter((x): x is string => !!x),
    paidDate: mine.map(l => day(l.paid_date)).filter(Boolean).sort().pop() ?? '',
    auto: mine.every(l => l.matched_by === 'auto'),
  }
  if (startDate && day(inv.invoice_date) && day(inv.invoice_date) < startDate) return { kind: 'pre_tracking' }
  return { kind: 'unpaid' }
}

export type PaymentSuggestion = { payment: Row; sameAmount: boolean; days: number; takenBy: string[] }

/**
 * The supplier's payments, best guess first, for "סמני שולם" (05.11 §12):
 * same amount to the agora first, then nearest to `around` (the date she is
 * typing, else the invoice date). A SUGGESTION — nothing is written until she
 * picks. Payments already tied to other invoices are listed, marked `takenBy`:
 * one cheque can pay two invoices, so they are not hidden, only said.
 */
export function suggestPayments(inv: Row, payments: Row[], links: InvoicePaymentLink[], around?: string): PaymentSuggestion[] {
  const when = day(around) || day(inv.invoice_date)
  return payments
    .filter(p => isLivePayment(p) && str(p.supplier_id) === str(inv.supplier_id))
    .map(p => ({
      payment: p,
      sameAmount: sameMoney(inv.total_amount, p.amount),
      days: when ? daysApart(day(p.payment_date) || day(p.value_date), when) : Infinity,
      takenBy: links.filter(l => l.payment_id === str(p.id) && l.invoice_id !== str(inv.id)).map(l => l.invoice_id),
    }))
    .sort((a, b) => Number(b.sameAmount) - Number(a.sameAmount) || a.days - b.days)
}

export type PaymentDecision = {
  payment: Row
  /** Open invoices of the same supplier with the same amount. 0 = combined or partial. */
  candidates: Row[]
}

/**
 * The UNAMBIGUOUS pairs only — used today just to seed the demo with the picks
 * she would have made. Never run against live data: payments are not linked
 * automatically since 05.11 (§12).
 */
export function matchPayments(opts: {
  payments: Row[]
  invoices: Row[]
  links: InvoicePaymentLink[]
  startDate: string
  paymentsFrom: string
  now: string
}): { add: InvoicePaymentLink[]; decisions: PaymentDecision[] } {
  const { payments, invoices, links, startDate, paymentsFrom, now } = opts
  const linkedInv = new Set(links.map(l => l.invoice_id))
  const linkedPay = new Set(links.map(l => l.payment_id))
  const add: InvoicePaymentLink[] = []
  const decisions: PaymentDecision[] = []

  const sorted = [...payments].sort((a, b) => day(a.payment_date).localeCompare(day(b.payment_date)))
  for (const p of sorted) {
    if (!isLivePayment(p) || linkedPay.has(str(p.id))) continue
    if (day(p.payment_date) < paymentsFrom || day(p.payment_date) < startDate) continue
    const candidates = invoices.filter(inv =>
      isLiveInvoice(inv) && !isCredit(inv) &&
      str(inv.supplier_id) === str(p.supplier_id) &&
      day(inv.invoice_date) >= startDate &&
      !linkedInv.has(str(inv.id)) &&
      sameMoney(inv.total_amount, p.amount))
    if (candidates.length === 1) {
      const l: InvoicePaymentLink = { invoice_id: str(candidates[0].id), payment_id: str(p.id), paid_date: day(p.payment_date), matched_by: 'manual', matched_at: now }
      add.push(l)
      linkedInv.add(l.invoice_id)
      linkedPay.add(l.payment_id)
    } else {
      decisions.push({ payment: p, candidates })
    }
  }
  return { add, decisions }
}

/** Payments since the start date that no link covers — the "needs you" list. */
export function unmatchedPayments(payments: Row[], invoices: Row[], links: InvoicePaymentLink[], startDate: string | null): PaymentDecision[] {
  if (!startDate) return []
  const linkedInv = new Set(links.map(l => l.invoice_id))
  const linkedPay = new Set(links.map(l => l.payment_id))
  return payments
    .filter(p => isLivePayment(p) && !linkedPay.has(str(p.id)) && day(p.payment_date) >= startDate)
    .map(p => ({
      payment: p,
      candidates: invoices.filter(inv =>
        isLiveInvoice(inv) && !isCredit(inv) &&
        str(inv.supplier_id) === str(p.supplier_id) &&
        day(inv.invoice_date) >= startDate &&
        !linkedInv.has(str(inv.id)) &&
        sameMoney(inv.total_amount, p.amount)),
    }))
}

// ─── Delivery note ↔ invoice ─────────────────────────────────────────────────

export type DnLink = {
  delivery_note_id: string; invoice_id: string; created_at?: string; matched_by?: string | null
  /** Null = closed but still waiting for her approval (05.11 §35). */
  approved_at?: string | null; approved_by?: string | null
}

// ── Delivery-note states (owner, 05.11 §35+37) ──────────────────────────────
//   open             — no invoice linked
//   closed_pending   — linked, and some link is not approved yet
//   closed_approved  — linked, every link approved; hidden from the lists
//                      (kept in the database, shown under "ארכיון")
// The mode decides what a NEW automatic link starts as: 'pending' (default,
// "התאמה ממתינה לאישור") or 'auto' ("התאמה אוטומטית מוחלטת" — approved at
// link time, so it closes and hides at once). A person's own lock is a decision
// already, so it is approved in both modes.
export const DN_MATCH_MODE_KEY = 'dn_match_mode'
export const DN_HIDE_PENDING_KEY = 'dn_hide_pending'
export type DnMatchMode = 'pending' | 'auto'
export type DnApproval = 'open' | 'closed_pending' | 'closed_approved'

export const DN_APPROVAL_LABEL: Record<DnApproval, string> = {
  open: 'פתוחה',
  closed_pending: 'סגורה · ממתינה לאישור',
  closed_approved: 'סגורה · מאושרת',
}

/** The note's state from its own link rows (empty = open). */
export function dnApproval(noteLinks: { approved_at?: string | null; approvedAt?: string | null }[]): DnApproval {
  if (!noteLinks.length) return 'open'
  return noteLinks.every(l => (l.approved_at ?? l.approvedAt)) ? 'closed_approved' : 'closed_pending'
}

/** Whether a note leaves the lists (and waits under "ארכיון"). */
export function dnHidden(state: DnApproval, hidePending: boolean): boolean {
  return state === 'closed_approved' || (hidePending && state === 'closed_pending')
}

/** A delivery note that carries goods (not an order placeholder or an invoice shell). */
export function isRealDelivery(dn: Row): boolean {
  const src = str(dn.intake_source)
  if (src === 'order' || src === 'invoice') return false
  if (dn.is_duplicate) return false
  return true
}

/** Open = a real delivery, from the start date, with no invoice yet. */
export function isOpenDelivery(dn: Row, links: DnLink[], startDate: string | null): boolean {
  if (!isRealDelivery(dn)) return false
  if (startDate && day(dn.date) < startDate) return false
  if (dn.invoice_id) return false
  if (dn.receipt_settled_at) return false
  return !links.some(l => l.delivery_note_id === str(dn.id))
}

/** Invoices already taken by a delivery — through a link row OR the note's own column. */
function dnTakenInvoices(notes: Row[], links: DnLink[]): Set<string> {
  const s = new Set(links.map(l => l.invoice_id))
  for (const n of notes) if (str(n.invoice_id)) s.add(str(n.invoice_id))
  return s
}

/** Auto-link deliveries to invoices where exactly one candidate exists on BOTH sides. */
export function matchDeliveries(opts: {
  notes: Row[]
  invoices: Row[]
  links: DnLink[]
  startDate: string
  now: string
}): { add: DnLink[]; ambiguous: { note: Row; candidates: Row[] }[] } {
  const { notes, invoices, links, startDate, now } = opts
  const linkedInv = dnTakenInvoices(notes, links)
  const add: DnLink[] = []
  const ambiguous: { note: Row; candidates: Row[] }[] = []
  const open = notes.filter(n => !!str(n.id) && isOpenDelivery(n, links, startDate) && round2(num(n.amount)) > 0)
  const candidatesFor = (n: Row) => invoices.filter(inv =>
    !!str(inv.id) && isIsoDay(day(inv.invoice_date)) &&
    isLiveInvoice(inv) && !isCredit(inv) &&
    str(inv.supplier_id) === str(n.supplier_id) &&
    day(inv.invoice_date) >= startDate &&
    !linkedInv.has(str(inv.id)) &&
    daysApart(day(inv.invoice_date), day(n.date)) <= DN_WINDOW_DAYS &&
    sameMoney(inv.total_amount, n.amount))
  for (const n of open) {
    const cands = candidatesFor(n)
    // Unique on the other side too: two open notes with the same amount and one
    // invoice is just as ambiguous as the reverse.
    const rivals = cands.length === 1
      ? open.filter(o => o !== n && str(o.supplier_id) === str(n.supplier_id) && sameMoney(o.amount, n.amount))
      : []
    if (cands.length === 1 && rivals.length === 0) {
      add.push({ delivery_note_id: str(n.id), invoice_id: str(cands[0].id), created_at: now, matched_by: 'auto' })
      linkedInv.add(str(cands[0].id))
    } else if (cands.length > 1 || rivals.length > 0) {
      ambiguous.push({ note: n, candidates: cands })
    }
  }
  return { add, ambiguous }
}

// ─── Payment ↔ invoice — the weekly job (owner, 17.11.2026) ─────────────────
//
// The rule, in one sentence: a payment closes an invoice on its own only when
// NOTHING ELSE could be the answer — same supplier, same amount to the agora,
// the payment dated within the window around the invoice, exactly one invoice
// for the payment AND exactly one payment for the invoice, and she has not
// undone that very pair before. Anything less is left open, with its reason.
//
// Both-sides uniqueness is what makes the job safe to run every week: a linked
// pair had no rival, so taking it out of the pool changes no other decision —
// the run is order-free and a second run adds nothing (agents test this).

/** app_settings: 'off' stops the weekly job; anything else (or nothing) = on. */
export const PAY_AUTO_KEY = 'payment_auto_match'
/** app_settings: JSON of the last run — { at, payments, deliveries, credits }. */
export const MATCHING_LAST_RUN_KEY = 'matching_last_run'
/** The invoice may be up to this many days BEFORE the payment… */
export const PAY_WINDOW_BEFORE_DAYS = 120
/** …or up to this many days after it (paid on delivery, the invoice came later). */
export const PAY_WINDOW_AFTER_DAYS = 14

/** A payment↔invoice pair she unlinked (hers or the job's) — never made again by the job. */
export type PaymentReject = { invoice_id: string; payment_id: string }

export type MatchingRun = { at: string; payments: number; deliveries: number; credits: number }

export function parseLastRun(v: unknown): MatchingRun | null {
  try {
    const o = typeof v === 'string' ? JSON.parse(v) : v
    if (!o || typeof o !== 'object' || !str((o as Row).at)) return null
    const r = o as Row
    return { at: str(r.at), payments: num(r.payments), deliveries: num(r.deliveries), credits: num(r.credits) }
  } catch { return null }
}

const payDay = (p: Row) => day(p.payment_date) || day(p.value_date)

/** Payment date minus invoice date, in days (positive = paid after the invoice). */
function payLag(inv: Row, p: Row): number {
  const a = Date.parse(payDay(p)), b = Date.parse(day(inv.invoice_date))
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN
  return Math.round((a - b) / 86_400_000)
}
function inPayWindow(inv: Row, p: Row): boolean {
  const lag = payLag(inv, p)
  return Number.isFinite(lag) && lag <= PAY_WINDOW_BEFORE_DAYS && lag >= -PAY_WINDOW_AFTER_DAYS
}

type PayPool = {
  /** Invoices still waiting for a payment: live, positive, from the start date, no mark of any kind. */
  openInvoices: Row[]
  /** Payments not tied to any invoice yet: live, positive, with a supplier, from the start date. */
  openPayments: Row[]
  rejected: (invId: string, payId: string) => boolean
  /** Every live invoice of the business, paid or not, before the start date too — for the recurring test. */
  allInvoices: Row[]
}

function payPool(opts: { payments: Row[]; invoices: Row[]; links: InvoicePaymentLink[]; rejects: PaymentReject[]; startDate: string }): PayPool {
  const { payments, invoices, links, rejects, startDate } = opts
  const paidInv = new Set(links.map(l => l.invoice_id))
  const linkedPay = new Set(links.map(l => l.payment_id).filter((x): x is string => !!x))
  const rej = new Set(rejects.map(r => `${r.invoice_id}|${r.payment_id}`))
  // A row without an id cannot be linked or told apart; a repeated id is one row.
  const uniq = (rows: Row[]) => { const seen = new Set<string>(); return rows.filter(r => { const id = str(r.id); if (!id || seen.has(id)) return false; seen.add(id); return true }) }
  return {
    openInvoices: uniq(invoices).filter(inv =>
      isLiveInvoice(inv) && !isCredit(inv) && round2(num(inv.total_amount)) > 0 && !!str(inv.supplier_id) &&
      isIsoDay(day(inv.invoice_date)) && day(inv.invoice_date) >= startDate && !paidInv.has(str(inv.id))),
    openPayments: uniq(payments).filter(p =>
      isLivePayment(p) && round2(num(p.amount)) > 0 && !!str(p.supplier_id) &&
      isIsoDay(payDay(p)) && payDay(p) >= startDate && !linkedPay.has(str(p.id))),
    rejected: (i, p) => rej.has(`${i}|${p}`),
    allInvoices: uniq(invoices).filter(inv => isLiveInvoice(inv) && !isCredit(inv) && isIsoDay(day(inv.invoice_date))),
  }
}

/** Same supplier + same amount, not a pair she undid. (No date test yet.) */
const sameAmountInvoices = (pool: PayPool, p: Row) => pool.openInvoices.filter(inv =>
  str(inv.supplier_id) === str(p.supplier_id) && sameMoney(inv.total_amount, p.amount) && !pool.rejected(str(inv.id), str(p.id)))
const sameAmountPayments = (pool: PayPool, inv: Row) => pool.openPayments.filter(p =>
  str(inv.supplier_id) === str(p.supplier_id) && sameMoney(inv.total_amount, p.amount) && !pool.rejected(str(inv.id), str(p.id)))

/** How far back (and forward) a same-amount invoice makes a supplier "recurring". */
export const RECURRING_LOOKBACK_DAYS = 400

/**
 * Other invoices of the same supplier for the same amount within a year or so —
 * paid ones and ones from before the start date included. Rent, leasing and
 * subscriptions bill the same figure every month: with January open and
 * February's invoice not in yet, February's payment would look "unique" for
 * January. Closing it would keep the balance right and the link wrong, so the
 * job leaves such suppliers to her (agent stress test, 17.11).
 */
function recurringTwins(pool: PayPool, inv: Row): Row[] {
  return pool.allInvoices.filter(o =>
    str(o.id) !== str(inv.id) && str(o.supplier_id) === str(inv.supplier_id) &&
    sameMoney(o.total_amount, inv.total_amount) &&
    daysApart(day(o.invoice_date), day(inv.invoice_date)) <= RECURRING_LOOKBACK_DAYS)
}

/** The one invoice this payment closes — or null. The ONLY place the rule lives. */
function uniqueInvoiceFor(pool: PayPool, p: Row): Row | null {
  const inWin = sameAmountInvoices(pool, p).filter(inv => inPayWindow(inv, p))
  if (inWin.length !== 1) return null
  const inv = inWin[0]
  const rivals = sameAmountPayments(pool, inv).filter(q => str(q.id) !== str(p.id) && inPayWindow(inv, q))
  if (rivals.length) return null
  return recurringTwins(pool, inv).length ? null : inv
}

/** The weekly run: every pair that is unique on both sides. Pure — the caller writes. */
export function autoMatchPayments(opts: {
  payments: Row[]; invoices: Row[]; links: InvoicePaymentLink[]; rejects: PaymentReject[]; startDate: string | null; now: string
}): { add: InvoicePaymentLink[] } {
  if (!opts.startDate) return { add: [] }
  const pool = payPool({ ...opts, startDate: opts.startDate })
  const add: InvoicePaymentLink[] = []
  for (const p of pool.openPayments) {
    const inv = uniqueInvoiceFor(pool, p)
    if (inv) add.push({ invoice_id: str(inv.id), payment_id: str(p.id), paid_date: payDay(p), matched_by: 'auto', matched_at: opts.now })
  }
  return { add }
}

// ─── Why it stayed open — for Settings → התאמות ─────────────────────────────

export type OpenReasonKind =
  | 'will_close'   // unique — the next run closes it
  | 'no_supplier'  // a payment with no supplier card
  | 'no_amount'    // nothing of the same amount on the other side
  | 'combined'     // looks like one payment for several invoices (or the reverse)
  | 'partial'      // looks like an invoice paid in parts
  | 'far'          // same amount exists, but its date is outside the window
  | 'several'      // more than one candidate on the other side
  | 'rival'        // its one candidate is also wanted by another document
  | 'rejected'     // she undid exactly this pair before
  | 'zero'         // a delivery note with no amount
  | 'recurring'    // the supplier bills this same amount repeatedly — the job won't guess the month
  | 'bad_date'     // the document's date is missing or unreadable

export type OpenReason = {
  kind: OpenReasonKind
  /** One Hebrew sentence, for her. */
  text: string
  /** The documents the reason talks about (candidates, rivals, a likely combination). */
  related: Row[]
}

const ils = (n: unknown) => `₪${round2(Math.abs(num(n))).toLocaleString('he-IL', { maximumFractionDigits: 2 })}`

/** Up to `max` rows (from at most 30) whose amounts add up to `target`, to the agora. */
function subsetSum(target: number, rows: Row[], amountOf: (r: Row) => number, max = 3): Row[] | null {
  const t = round2(Math.abs(target))
  const pool = rows.slice(0, 30)
  const n = pool.length
  for (let size = 2; size <= max; size++) {
    const idx: number[] = []
    const walk = (start: number, sum: number): Row[] | null => {
      if (idx.length === size) return round2(sum) === t ? idx.map(i => pool[i]) : null
      for (let i = start; i < n; i++) {
        idx.push(i)
        const hit = walk(i + 1, sum + Math.abs(amountOf(pool[i])))
        idx.pop()
        if (hit) return hit
      }
      return null
    }
    const hit = walk(0, 0)
    if (hit) return hit
  }
  return null
}

type ExplainOpts = {
  payments: Row[]; invoices: Row[]; links: InvoicePaymentLink[]; rejects: PaymentReject[]; startDate: string; autoOn: boolean
}
const willClose = (autoOn: boolean, related: Row[]): OpenReason => ({
  kind: 'will_close',
  text: autoOn ? 'התאמה אחת ברורה — תיסגר בריצה הבאה' : 'התאמה אחת ברורה — הסגירה האוטומטית כבויה, אפשר לשייך ידנית',
  related,
})

const recurring = (related: Row[]): OpenReason => ({
  kind: 'recurring',
  text: 'הספק מחייב את אותו סכום שוב ושוב (שכירות, ליסינג, מנוי) — המערכת לא מנחשת לאיזה חודש התשלום שייך. שייכי ידנית',
  related,
})
const badDate = (what: string): OpenReason => ({ kind: 'bad_date', text: `ל${what} אין תאריך תקין — אי אפשר להתאים לפי תאריך`, related: [] })

/** Why an open payment is not tied to an invoice. */
export function explainPayment(p: Row, o: ExplainOpts): OpenReason {
  if (!str(p.supplier_id)) return { kind: 'no_supplier', text: 'התשלום לא משויך לספק', related: [] }
  if (!isIsoDay(payDay(p))) return badDate('תשלום')
  const pool = payPool(o)
  const sup = pool.openInvoices.filter(i => str(i.supplier_id) === str(p.supplier_id))
  const same = sameAmountInvoices(pool, p)
  if (!same.length) {
    const undone = sup.filter(i => sameMoney(i.total_amount, p.amount) && pool.rejected(str(i.id), str(p.id)))
    if (undone.length) return { kind: 'rejected', text: 'ביטלת בעבר את השיוך לחשבונית הזו — המערכת לא תשייך שוב לבד', related: undone }
    const combo = subsetSum(num(p.amount), sup, r => num(r.total_amount))
    if (combo) return { kind: 'combined', text: `נראה שהתשלום מכסה ${combo.length} חשבוניות יחד — שייכי ידנית`, related: combo }
    const bigger = sup.filter(i => num(i.total_amount) > num(p.amount))
    if (bigger.length) return { kind: 'partial', text: `אין חשבונית פתוחה של ${ils(p.amount)}. ייתכן שזה תשלום חלקי של חשבונית גדולה יותר`, related: bigger.slice(0, 3) }
    return { kind: 'no_amount', text: sup.length ? `אין חשבונית פתוחה של הספק בסכום ${ils(p.amount)}` : 'אין לספק חשבוניות פתוחות', related: [] }
  }
  const inWin = same.filter(i => inPayWindow(i, p))
  if (!inWin.length) {
    const near = [...same].sort((a, b) => Math.abs(payLag(a, p)) - Math.abs(payLag(b, p)))[0]
    const lag = payLag(near, p)
    return { kind: 'far', text: lag > 0
      ? `יש חשבונית באותו סכום, אבל ${lag} ימים לפני התשלום — מעבר ל-${PAY_WINDOW_BEFORE_DAYS} ימים`
      : `יש חשבונית באותו סכום, אבל ${-lag} ימים אחרי התשלום — מעבר ל-${PAY_WINDOW_AFTER_DAYS} ימים`, related: [near] }
  }
  if (inWin.length > 1) return { kind: 'several', text: `${inWin.length} חשבוניות פתוחות באותו סכום — המערכת לא בוחרת לבד`, related: inWin }
  const inv = inWin[0]
  const rivals = sameAmountPayments(pool, inv).filter(q => str(q.id) !== str(p.id) && inPayWindow(inv, q))
  if (rivals.length) return { kind: 'rival', text: `עוד ${rivals.length === 1 ? 'תשלום אחד' : `${rivals.length} תשלומים`} באותו סכום מתאים לאותה חשבונית — צריך לבחור`, related: [inv, ...rivals] }
  const twins = recurringTwins(pool, inv)
  if (twins.length) return recurring([inv, ...twins])
  return willClose(o.autoOn, [inv])
}

/** Why an open invoice (from the start date, no "שולם" of any kind) has no payment. */
export function explainInvoice(inv: Row, o: ExplainOpts): OpenReason {
  if (!isIsoDay(day(inv.invoice_date))) return badDate('חשבונית')
  const pool = payPool(o)
  const sup = pool.openPayments.filter(p => str(p.supplier_id) === str(inv.supplier_id))
  const same = sameAmountPayments(pool, inv)
  if (!same.length) {
    const undone = sup.filter(p => sameMoney(inv.total_amount, p.amount) && pool.rejected(str(inv.id), str(p.id)))
    if (undone.length) return { kind: 'rejected', text: 'ביטלת בעבר את השיוך לתשלום הזה — המערכת לא תשייך שוב לבד', related: undone }
    const split = subsetSum(num(inv.total_amount), sup, r => num(r.amount))
    if (split) return { kind: 'partial', text: `נראה שהחשבונית שולמה ב-${split.length} תשלומים — שייכי ידנית`, related: split }
    const bigger = sup.filter(p => num(p.amount) > num(inv.total_amount))
    if (bigger.length) return { kind: 'combined', text: `אין תשלום של ${ils(inv.total_amount)}. ייתכן שהיא חלק מתשלום מרוכז גדול יותר`, related: bigger.slice(0, 3) }
    return { kind: 'no_amount', text: sup.length ? `אין תשלום פתוח של הספק בסכום ${ils(inv.total_amount)}` : 'לא נרשם תשלום פתוח לספק הזה', related: [] }
  }
  const inWin = same.filter(p => inPayWindow(inv, p))
  if (!inWin.length) {
    const near = [...same].sort((a, b) => Math.abs(payLag(inv, a)) - Math.abs(payLag(inv, b)))[0]
    const lag = payLag(inv, near)
    return { kind: 'far', text: lag > 0
      ? `יש תשלום באותו סכום, אבל ${lag} ימים אחרי החשבונית — מעבר ל-${PAY_WINDOW_BEFORE_DAYS} ימים`
      : `יש תשלום באותו סכום, אבל ${-lag} ימים לפני החשבונית — מעבר ל-${PAY_WINDOW_AFTER_DAYS} ימים`, related: [near] }
  }
  if (inWin.length > 1) return { kind: 'several', text: `${inWin.length} תשלומים פתוחים באותו סכום — המערכת לא בוחרת לבד`, related: inWin }
  const p = inWin[0]
  const rivals = sameAmountInvoices(pool, p).filter(i => str(i.id) !== str(inv.id) && inPayWindow(i, p))
  if (rivals.length) return { kind: 'rival', text: `התשלום מתאים גם ל${rivals.length === 1 ? 'חשבונית נוספת' : `-${rivals.length} חשבוניות נוספות`} באותו סכום — צריך לבחור`, related: [p, ...rivals] }
  const twins = recurringTwins(pool, inv)
  if (twins.length) return recurring([p, ...twins])
  return willClose(o.autoOn, [p])
}

/** Open payments and unpaid invoices, each with its reason — one pass for the Settings list. */
export function openPaymentWork(o: { payments: Row[]; invoices: Row[]; links: InvoicePaymentLink[]; rejects: PaymentReject[]; startDate: string | null; autoOn: boolean }) {
  if (!o.startDate) return { payments: [], invoices: [] }
  const opts = { ...o, startDate: o.startDate }
  const pool = payPool(opts)
  return {
    payments: pool.openPayments.map(p => ({ row: p, reason: explainPayment(p, opts) })),
    invoices: pool.openInvoices.map(inv => ({ row: inv, reason: explainInvoice(inv, opts) })),
  }
}

/** Why an open delivery note has no invoice. Mirrors `matchDeliveries` exactly. */
export function explainDelivery(n: Row, o: { notes: Row[]; invoices: Row[]; links: DnLink[]; startDate: string }): OpenReason {
  if (round2(num(n.amount)) <= 0) return { kind: 'zero', text: 'לתעודה אין סכום חיובי — אי אפשר להתאים לפי סכום', related: [] }
  const linkedInv = dnTakenInvoices(o.notes, o.links)
  const open = o.notes.filter(x => !!str(x.id) && isOpenDelivery(x, o.links, o.startDate) && round2(num(x.amount)) > 0)
  const supInv = o.invoices.filter(inv =>
    !!str(inv.id) && isIsoDay(day(inv.invoice_date)) &&
    isLiveInvoice(inv) && !isCredit(inv) && str(inv.supplier_id) === str(n.supplier_id) && day(inv.invoice_date) >= o.startDate)
  const same = supInv.filter(inv => sameMoney(inv.total_amount, n.amount))
  const free = same.filter(inv => !linkedInv.has(str(inv.id)))
  if (!free.length) {
    if (same.length) return { kind: 'rival', text: 'החשבונית באותו סכום כבר מקושרת לתעודה אחרת', related: same }
    const freeInv = supInv.filter(inv => !linkedInv.has(str(inv.id)))
    const combo = freeInv.find(inv => {
      const others = open.filter(x => str(x.id) !== str(n.id) && str(x.supplier_id) === str(n.supplier_id))
      return subsetSum(num(inv.total_amount) - num(n.amount), others, r => num(r.amount), 2) != null ||
        others.some(x => sameMoney(num(inv.total_amount) - num(n.amount), x.amount))
    })
    if (combo) return { kind: 'combined', text: 'נראה שחשבונית אחת מרכזת כמה תעודות — קשרי ידנית', related: [combo] }
    return { kind: 'no_amount', text: `עוד לא הגיעה חשבונית של הספק בסכום ${ils(n.amount)}`, related: [] }
  }
  const inWin = free.filter(inv => daysApart(day(inv.invoice_date), day(n.date)) <= DN_WINDOW_DAYS)
  if (!inWin.length) return { kind: 'far', text: `יש חשבונית באותו סכום, אבל רחוקה יותר מ-${DN_WINDOW_DAYS} ימים מהתעודה`, related: free.slice(0, 3) }
  if (inWin.length > 1) return { kind: 'several', text: `${inWin.length} חשבוניות באותו סכום — צריך לבחור`, related: inWin }
  const rivals = open.filter(x => str(x.id) !== str(n.id) && str(x.supplier_id) === str(n.supplier_id) && sameMoney(x.amount, n.amount))
  if (rivals.length) return { kind: 'rival', text: `עוד ${rivals.length === 1 ? 'תעודה אחת פתוחה' : `${rivals.length} תעודות פתוחות`} באותו סכום — צריך לבחור`, related: rivals }
  return { kind: 'will_close', text: 'חשבונית אחת מתאימה — תקושר בריצה הבאה', related: inWin }
}

// ─── Credit note → return ────────────────────────────────────────────────────

/**
 * A return has exactly THREE states (owner, 28.11.2026), and every screen — the
 * returns list, the supplier card, the ledger, the server — reads them from here:
 *
 *   · `credited` זוכתה — a credit note is on it: `credit_invoice_id` (the credit
 *     recorded as a negative invoice), or a credit-note number written onto the
 *     return by the ingest that predates the link;
 *   · `rejected` נדחתה — she marked it rejected by hand (stored status
 *     `RETURN_REJECTED_STATUS`, or the old `נדחה` until the data migration runs);
 *   · `awaiting` ממתינה לזיכוי — anything else.
 *
 * The CREDIT LINK decides, not the stored status: a return that says `אושר` /
 * `הסתיים` with no credit on it is still waiting. Credited wins over rejected —
 * a supplier who credited a rejected return has credited it.
 *
 * Stored `returns.status` (from migration 20261128100000): one of the three
 * words below. It is written for search and export only; nothing decides on it
 * except `rejected`, which no link can express.
 */
export type ReturnState = 'awaiting' | 'credited' | 'rejected'

export const RETURN_STATE_LABEL: Record<ReturnState, string> = {
  awaiting: 'ממתינה לזיכוי',
  credited: 'זוכתה',
  rejected: 'נדחתה',
}

/** The status written when a credit note closes a return (ingest, the weekly run, her hand, the demo). */
export const RETURN_CREDITED_STATUS = RETURN_STATE_LABEL.credited
/** The status a new return is created with, and what "ביטול דחייה" writes back. */
export const RETURN_AWAITING_STATUS = RETURN_STATE_LABEL.awaiting
/** The status "נדחתה" writes. The old `נדחה` is read as the same until migrated. */
export const RETURN_REJECTED_STATUS = RETURN_STATE_LABEL.rejected
const RETURN_REJECTED_LEGACY = new Set([RETURN_REJECTED_STATUS, 'נדחה'])

export function returnState(r: Row): ReturnState {
  if (r.credit_invoice_id || str(r.supplier_credit_note_number).trim()) return 'credited'
  if (RETURN_REJECTED_LEGACY.has(str(r.status).trim())) return 'rejected'
  return 'awaiting'
}

/** A return still waiting for its credit note: no credit on it and not rejected. */
export function isOpenReturn(r: Row): boolean {
  return returnState(r) === 'awaiting'
}

/**
 * Where a credit note lands in the returns record (owner, 25.11.2026):
 *   · exactly ONE open return of the same supplier and amount → `attachTo` it;
 *   · NONE → `create` a closed return of its own ("נפתח מחשבונית זיכוי");
 *   · TWO OR MORE → `ambiguous`: nothing is created and none of them is touched.
 *     She picks, from the alert (`ambiguousCreditAlert`).
 */
export type CreditPlacement = { attachTo: Row } | { create: true } | { ambiguous: Row[] }

export function returnForCredit(credit: Row, returns: Row[]): CreditPlacement {
  const open = returns.filter(r =>
    str(r.supplier_id) === str(credit.supplier_id) && isOpenReturn(r) &&
    sameMoney(r.amount, credit.total_amount))
  if (open.length === 1) return { attachTo: open[0] }
  if (open.length === 0) return { create: true }
  return { ambiguous: open }
}

/** The alert raised for `{ ambiguous }`. Manager-only, like every alert. */
export const AMBIGUOUS_CREDIT_ALERT = 'ambiguous_credit_note'

export type AmbiguousCreditCandidate = {
  id: string; date: string; amount: number; reason: string; status: string; createdBy: string
}

/**
 * The one shape of that alert — ingest, the weekly run and the demo all write
 * it from here, so the screen reads one payload. `invoiceId` is the dedup key:
 * one alert per credit note, ever.
 */
export function ambiguousCreditAlert(credit: Row, candidates: Row[], supplierName: string): {
  type: string; title: string; message: string; payload: Row
} {
  const amount = round2(Math.abs(num(credit.total_amount)))
  const number = str(credit.invoice_number)
  const list: AmbiguousCreditCandidate[] = candidates.map(r => ({
    id: str(r.id), date: day(r.date), amount: round2(Math.abs(num(r.amount))),
    reason: str(r.reason), status: str(r.status), createdBy: str(r.created_by),
  }))
  return {
    type: AMBIGUOUS_CREDIT_ALERT,
    title: 'זיכוי מתאים לכמה חזרות',
    message: `זיכוי${number ? ` ${number}` : ''}${supplierName ? ` מ-${supplierName}` : ''} בסך ${ils(amount)} מתאים ל-${list.length} חזרות פתוחות באותו סכום — יש לבחור לאיזו חזרה לשייך.`,
    payload: {
      invoiceId: str(credit.id),
      supplierId: str(credit.supplier_id),
      supplierName,
      typedSupplierName: supplierName,
      invoiceNumber: number,
      invoiceDate: day(credit.invoice_date),
      amount,
      candidateReturnIds: list.map(c => c.id),
      candidates: list,
    },
  }
}

// ─── Statement check (manual "תואם") ─────────────────────────────────────────

export type StatementCheck = {
  supplier_id: string
  status: 'match' | 'mismatch'
  checked_at: string
  checked_by: string
}

export type StatementState =
  | { kind: 'never' }
  | { kind: 'match'; check: StatementCheck }
  | { kind: 'mismatch'; check: StatementCheck }
  | { kind: 'stale'; check: StatementCheck; newRows: Row[] }

/** Movement timestamp: when the row entered the system. */
const enteredAt = (r: Row) => str(r.received_at ?? r.created_at ?? r.invoice_date ?? r.payment_date)

/**
 * Her mark holds until a new invoice or payment enters for that supplier after
 * it — then it reads "not matched, N new movements". The system never decides a
 * match from the amounts.
 */
export function statementState(supplierId: string, checks: StatementCheck[], invoices: Row[], payments: Row[]): StatementState {
  const check = checks
    .filter(c => c.supplier_id === supplierId)
    .sort((a, b) => b.checked_at.localeCompare(a.checked_at))[0]
  if (!check) return { kind: 'never' }
  const newRows = [
    ...invoices.filter(i => str(i.supplier_id) === supplierId && isLiveInvoice(i)),
    ...payments.filter(p => str(p.supplier_id) === supplierId && isLivePayment(p)),
  ].filter(r => enteredAt(r) > check.checked_at)
  if (newRows.length) return { kind: 'stale', check, newRows }
  return check.status === 'match' ? { kind: 'match', check } : { kind: 'mismatch', check }
}
