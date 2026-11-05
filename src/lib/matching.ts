// ── Matching: payment ↔ invoice, delivery note ↔ invoice, credit note ↔ return ──
//
// The owner's rules (31.10.2026), in one place so the demo, the screens and —
// later — the server job all decide the same way:
//
// * Everything counts only from `matching_start_date` (app_settings). An invoice
//   dated before it is "paid before tracking began": shown loudly, never treated
//   as the truth, never asking for work.
// * A link is made automatically ONLY when it is unambiguous: exactly one
//   candidate, same supplier, same amount to the agora. Two candidates, a partial
//   or a combined payment — nothing is linked; the row waits for her decision.
// * A payment is dated by its EXECUTION date (`payment_date`), never by when the
//   money leaves the bank (`value_date`). A post-dated cheque pays the invoice the
//   day it is written.
// * A credit note is a negative invoice AND a returns row. Returns are
//   documentation only; they never touch a balance or VAT.
//
// Pure functions, no I/O. The caller supplies rows and writes the results.

import { round2 } from './vat'

type Row = Record<string, unknown>

export const MATCHING_START_KEY = 'matching_start_date'

/** How long after a delivery an invoice may still be its match (and before). */
export const DN_WINDOW_DAYS = 45

const str = (v: unknown) => (v == null ? '' : String(v))
const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const day = (v: unknown) => str(v).slice(0, 10)
const sameMoney = (a: unknown, b: unknown) =>
  Math.abs(round2(Math.abs(num(a)))) === Math.abs(round2(Math.abs(num(b)))) && num(a) !== 0

function daysApart(a: string, b: string): number {
  const ta = Date.parse(a.slice(0, 10))
  const tb = Date.parse(b.slice(0, 10))
  if (Number.isNaN(ta) || Number.isNaN(tb)) return Infinity
  return Math.abs(ta - tb) / 86_400_000
}

const isCredit = (inv: Row) => num(inv.total_amount) < 0
const isLiveInvoice = (inv: Row) => !inv.is_duplicate && !inv.has_error
const isLivePayment = (p: Row) => !p.cancelled_at && str(p.status) !== 'cancelled' && str(p.status) !== 'מבוטל'

// ─── Payment ↔ invoice ───────────────────────────────────────────────────────

export type InvoicePaymentLink = {
  invoice_id: string
  payment_id: string
  /** 'auto' — the unambiguous rule linked it; 'manual' — she chose it. */
  matched_by: 'auto' | 'manual'
  matched_at: string
}

export type PaidState =
  | { kind: 'pre_tracking' }
  | { kind: 'paid'; paymentIds: string[]; auto: boolean }
  | { kind: 'unpaid' }
  | { kind: 'credit' }

/** Where an invoice stands, payment-wise. */
export function paidState(inv: Row, links: InvoicePaymentLink[], startDate: string | null): PaidState {
  if (isCredit(inv)) return { kind: 'credit' }
  if (startDate && day(inv.invoice_date) && day(inv.invoice_date) < startDate) return { kind: 'pre_tracking' }
  const mine = links.filter(l => l.invoice_id === str(inv.id))
  if (mine.length) return { kind: 'paid', paymentIds: mine.map(l => l.payment_id), auto: mine.every(l => l.matched_by === 'auto') }
  return { kind: 'unpaid' }
}

export type PaymentDecision = {
  payment: Row
  /** Open invoices of the same supplier with the same amount. 0 = combined or partial. */
  candidates: Row[]
}

/**
 * One pass of the weekly job. `paymentsFrom` is the window's first day — the
 * server passes today−7; the demo passes the start date, as if every weekly run
 * since then had happened.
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
      const l: InvoicePaymentLink = { invoice_id: str(candidates[0].id), payment_id: str(p.id), matched_by: 'auto', matched_at: now }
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

/** Auto-link deliveries to invoices where exactly one candidate exists on BOTH sides. */
export function matchDeliveries(opts: {
  notes: Row[]
  invoices: Row[]
  links: DnLink[]
  startDate: string
  now: string
}): { add: DnLink[]; ambiguous: { note: Row; candidates: Row[] }[] } {
  const { notes, invoices, links, startDate, now } = opts
  const linkedInv = new Set(links.map(l => l.invoice_id))
  const add: DnLink[] = []
  const ambiguous: { note: Row; candidates: Row[] }[] = []
  const open = notes.filter(n => isOpenDelivery(n, links, startDate) && num(n.amount) !== 0)
  const candidatesFor = (n: Row) => invoices.filter(inv =>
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

// ─── Credit note → return ────────────────────────────────────────────────────

/**
 * Where a credit note lands in the returns record: an open return of the same
 * supplier with the same amount — exactly one — or a new closed one.
 */
export function returnForCredit(credit: Row, returns: Row[]): { attachTo: Row } | { create: true } {
  const open = returns.filter(r =>
    str(r.supplier_id) === str(credit.supplier_id) &&
    !r.credit_invoice_id && !r.supplier_credit_note_number &&
    sameMoney(r.amount, credit.total_amount))
  return open.length === 1 ? { attachTo: open[0] } : { create: true }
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
