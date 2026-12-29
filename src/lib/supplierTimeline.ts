// ── The supplier's ENRICHED ledger — everything the system knows, one list ────
//
// The owner (31.10.2026): the כרטסת tab stays the ledger, and grows. Its money
// rows are exactly what `buildLedger` produces — opening, invoices, credit notes,
// payments, resets, with the balance the engine computed. This module does NOT
// recompute a single figure; it wraps those rows and adds the things that never
// move a balance but are part of the supplier's story:
//
//   delivery notes (real deliveries only — an order's placeholder row or an
//   invoice's shell is not goods), returns, supplier and customer orders,
//   the supplier's own statements, and general notes written on the supplier.
//
// Each row carries three dates, because the owner asked two questions of it:
//   executedAt     — when it HAPPENED (invoice date, payment_date, delivery date)
//   enteredAt      — when the system learned about it
//   lastActivityAt — enteredAt or the newest note on it, whichever is later.
//                    Only a new document, a payment or a note bumps a row; a
//                    match or a status change does not, on purpose — the list
//                    is "what came in", not "what was touched".
//
// Pure: rows in, rows out. No hooks, no I/O. The screen supplies what it read.

import type { LedgerRow } from './supplierLedger'
import type { Invoice, DeliveryNote } from '../data/mockData'
import type { Payment } from '../hooks/usePayments'
import type { ReturnEntry } from '../hooks/useReturns'
import { RETURN_STATE_LABEL } from './matching'
import type { Order } from '../hooks/useOrders'
import type { VendorStatement } from '../hooks/useStatements'
import type { RecordNote, RecordType } from '../hooks/useRecordNotes'
import type { NoteOpenIntent } from './noteSources'
import { paidState, type InvoicePaymentLink, type DnLink } from './matching'
import { isoToDisplay } from './dates'

type Row = Record<string, unknown>

// ── Filters (chips) ──────────────────────────────────────────────────────────

export type TimelineFilter = 'invoices' | 'deliveries' | 'payments' | 'returns' | 'orders' | 'statements' | 'notes'

export const TIMELINE_FILTERS: { key: TimelineFilter; label: string }[] = [
  { key: 'invoices',   label: 'חשבוניות וזיכויים' },
  { key: 'deliveries', label: 'תעודות משלוח' },
  { key: 'payments',   label: 'תשלומים' },
  { key: 'returns',    label: 'חזרות' },
  { key: 'orders',     label: 'הזמנות' },
  { key: 'statements', label: 'כרטסות ספק' },
  { key: 'notes',      label: 'הערות כלליות' },
]

export type TimelineKind =
  | 'opening' | 'reset' | 'invoice' | 'credit' | 'payment'
  | 'delivery' | 'return' | 'order' | 'customer_order' | 'statement' | 'note'

export const KIND_LABEL: Record<TimelineKind, string> = {
  opening:        'יתרת פתיחה',
  reset:          'איפוס כרטסת',
  invoice:        'חשבונית',
  credit:         'זיכוי',
  payment:        'תשלום',
  delivery:       'תעודת משלוח',
  return:         'חזרה',
  order:          'הזמנה מהספק',
  customer_order: 'הזמנת לקוחה',
  statement:      'כרטסת ספק',
  note:           'הערה כללית',
}

/** Which chip a kind answers to. Opening and reset rows are part of the money
 *  story, so they show whenever invoices or payments are shown. */
const KIND_FILTER: Record<TimelineKind, TimelineFilter[]> = {
  opening:        ['invoices', 'payments'],
  reset:          ['invoices', 'payments'],
  invoice:        ['invoices'],
  credit:         ['invoices'],
  payment:        ['payments'],
  delivery:       ['deliveries'],
  return:         ['returns'],
  order:          ['orders'],
  customer_order: ['orders'],
  statement:      ['statements'],
  note:           ['notes'],
}

/** Where clicking "פתיחת המסמך" goes. Mapped onto the screen's own callbacks. */
export type TimelineOpen =
  | { kind: 'ledger'; type: LedgerRow['type']; id: string }
  | { kind: 'delivery'; id: string }
  | { kind: 'statement'; id: string }
  | { kind: 'intent'; intent: NoteOpenIntent }

export interface TimelineMoney {
  debit: number
  credit: number
  /** Running balance from the engine — the whole ledger's, never re-derived. */
  balance: number
  movement: number
  excluded: boolean
  undated: boolean
  pendingApproval: boolean
  awaitingLedgerApproval: boolean
  settledByReceipt: boolean
}

export interface TimelineRow {
  /** Stable key, and the key of its ✓ mark. Money rows keep the ledger row's own
   *  id (an invoice / payment id), which is what the statement screen already
   *  ticks; other rows are `<kind>:<id>`. */
  key: string
  kind: TimelineKind
  typeLabel: string
  /** The record's own id (an invoice id, a delivery id…). */
  recordId: string
  title: string
  /** ISO `YYYY-MM-DD`, or '' when the record carries no date. */
  executedAt: string
  /** ISO timestamp (or date) when it entered the system; '' when unknown. */
  enteredAt: string
  lastActivityAt: string
  /** "מהמייל" / "צולמה ע״י …" / "הוקלדה" … — '' when nothing says. */
  source: string
  /** Short facts about its links: "שולמה ע״י PAY-12", "קושרה לתעודה 7702". */
  extra: string[]
  money: TimelineMoney | null
  /** A figure for a row that does not move the balance (a delivery's total). */
  infoAmount: number | null
  /** Position in the ledger's chronological order; -1 for non-money rows. */
  ledgerSeq: number
  /** Key/value lines for the expanded row. */
  details: [string, string][]
  /** The thread this row's notes live on; null for rows that have none. */
  thread: { recordType: RecordType; recordId: string; legacy: string } | null
  /** The text of a general note, shown in full when the row opens. */
  body: string
  open: TimelineOpen | null
  /** A reset row — kept so the screen can draw it as a line and undo it. */
  isReset: boolean
  resetReason: string
}

// ── Inputs ───────────────────────────────────────────────────────────────────

export interface SupplierGeneralNote {
  id: string
  body: string
  authorEmail: string | null
  createdAt: string
}

/** What the `returns` hook does not map, read beside it. */
export interface ReturnExtra { creditInvoiceId: string | null; createdAt: string | null }

export interface TimelineInput {
  supplierId: string
  openingBalance: number
  openingBalanceDate?: string
  /** `buildLedger(...).rows`, untouched. */
  ledgerRows: LedgerRow[]
  invoices: Invoice[]
  payments: Payment[]
  deliveries: DeliveryNote[]
  returns: ReturnEntry[]
  returnExtras?: Map<string, ReturnExtra>
  orders: Order[]
  statements: VendorStatement[]
  generalNotes: SupplierGeneralNote[]
  recordNotes: RecordNote[]
  invoicePayments: InvoicePaymentLink[]
  deliveryLinks: { deliveryNoteId: string; invoiceId: string }[]
  startDate: string | null
}

// ── Small helpers ────────────────────────────────────────────────────────────

const str = (v: unknown) => (v == null ? '' : String(v))
const raw = (o: object) => o as unknown as Row
const ils = (n: number) => '₪' + n.toLocaleString('he-IL', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
const later = (a: string, b: string) => (a > b ? a : b)

/** An invoice as the matching rules read it (snake_case, the DB's own names). */
export function invoiceAsRow(i: Invoice): Row {
  const r = raw(i)
  return {
    id: i.id,
    supplier_id: i.supplierId,
    total_amount: i.amount,
    invoice_date: i.invoiceDate,
    received_at: r.received_at ?? null,
    created_at: r.created_at ?? i.createdAt ?? null,
    is_duplicate: i.isDuplicate,
    has_error: i.hasError,
  }
}

/** A payment as the matching rules read it. */
export function paymentAsRow(p: Payment): Row {
  const r = raw(p)
  return {
    id: p.id,
    supplier_id: p.supplier_id,
    amount: p.amount,
    payment_date: p.date,
    // The job falls back to the value date when there is no payment date; the
    // screen must see the same row it does.
    value_date: p.valueDate ?? null,
    created_at: p.createdAt ?? null,
    status: p.status,
    cancelled_at: r.cancelled_at ?? null,
  }
}

/** A delivery note as the matching rules read it. */
export function deliveryAsRow(n: DeliveryNote): Row {
  return {
    id: n.id,
    supplier_id: n.supplierId,
    intake_source: n.intakeSource ?? null,
    is_duplicate: n.isDuplicate ?? false,
    date: n.isoDate,
    invoice_id: n.linkedInvoiceId ?? null,
    receipt_settled_at: n.receiptSettledAt ?? null,
    amount: n.amount,
  }
}

export function deliveryLinksAsDn(links: { deliveryNoteId: string; invoiceId: string }[]): DnLink[] {
  return links.map(l => ({ delivery_note_id: l.deliveryNoteId, invoice_id: l.invoiceId }))
}

/** Photographed / uploaded in the app rather than pulled from the mailbox. Ingest
 *  gives such a row a synthetic message id ("capture-…") and puts the PERSON's
 *  name in sender_name AND email_sender — so neither column says "email". */
export function isCapturedInvoice(i: Invoice): boolean {
  return (i.gmailMessageId ?? '').startsWith('capture-')
}

/** Who/what brought an invoice in. */
function invoiceSource(i: Invoice): string {
  const r = raw(i)
  if (isCapturedInvoice(i)) return i.senderName ? `צולמה ע״י ${i.senderName}` : 'צולמה'
  const by = str(r.created_by || r.captured_by).trim()
  const src = str(r.intake_source)
  if (src === 'photo') return by ? `צולמה ע״י ${by}` : 'צולמה'
  if (src === 'manual') return by ? `הוקלדה ע״י ${by}` : 'הוקלדה'
  if (i.senderEmail || r.gmail_message_id || src === 'email') return 'מהמייל'
  return by ? `הוקלדה ע״י ${by}` : ''
}

const DN_SOURCE: Record<string, string> = {
  email: 'מהמייל', photo: 'צולמה', sheet: 'דף בכתב יד', manual: 'הוקלדה',
  // Goods recorded on a row an order / an invoice opened in advance.
  order: 'נקלטה על הזמנה', invoice: 'נקלטה על חשבונית',
}

function deliverySource(n: DeliveryNote): string {
  const r = raw(n)
  const by = str(r.created_by || r.captured_by).trim()
  const base = DN_SOURCE[n.intakeSource ?? ''] ?? (n.source === 'email' ? 'מהמייל' : '')
  if (!base) return by ? `ע״י ${by}` : ''
  return by && base !== 'מהמייל' ? `${base} ע״י ${by}` : base
}

function returnSource(r: ReturnEntry): string {
  if (r.createdBy === 'מהמייל' || r.source === 'email') return 'מהמייל'
  return r.createdBy ? `נרשמה ע״י ${r.createdBy}` : ''
}

// ── The builder ──────────────────────────────────────────────────────────────

export function buildSupplierTimeline(input: TimelineInput): TimelineRow[] {
  const {
    supplierId, ledgerRows, invoices, payments, deliveries, returns, orders,
    statements, generalNotes, recordNotes, invoicePayments, deliveryLinks, startDate,
  } = input
  const returnExtras = input.returnExtras ?? new Map<string, ReturnExtra>()

  // Newest note per record → lastActivityAt.
  const lastNoteOn = new Map<string, string>()
  for (const n of recordNotes) {
    const k = `${n.recordType}:${n.recordId}`
    lastNoteOn.set(k, later(lastNoteOn.get(k) ?? '', n.createdAt))
  }
  const activity = (recordType: RecordType | null, id: string, entered: string) =>
    recordType ? later(entered, lastNoteOn.get(`${recordType}:${id}`) ?? '') : entered

  const invById = new Map(invoices.map(i => [i.id, i]))
  const payById = new Map(payments.map(p => [p.id, p]))
  const dnById = new Map(deliveries.map(n => [n.id, n]))
  const invNo = (id: string) => invById.get(id)?.invoiceNumber || id
  const dnNo = (id: string) => dnById.get(id)?.noteNumber || id

  // Delivery ↔ invoice, both directions, from the link table plus the legacy column.
  const dnForInv = new Map<string, Set<string>>()
  const invForDn = new Map<string, Set<string>>()
  const addLink = (dn: string, inv: string) => {
    if (!dn || !inv) return
    if (!dnForInv.has(inv)) dnForInv.set(inv, new Set())
    if (!invForDn.has(dn)) invForDn.set(dn, new Set())
    dnForInv.get(inv)!.add(dn)
    invForDn.get(dn)!.add(inv)
  }
  for (const l of deliveryLinks) addLink(l.deliveryNoteId, l.invoiceId)
  for (const n of deliveries) if (n.linkedInvoiceId) addLink(n.id, n.linkedInvoiceId)

  // Credit note ↔ return.
  const returnForCredit = new Map<string, ReturnEntry>()
  for (const r of returns) {
    const c = returnExtras.get(r.id)?.creditInvoiceId
    if (c) returnForCredit.set(c, r)
  }

  const out: TimelineRow[] = []

  // ── Opening ────────────────────────────────────────────────────────────────
  if (input.openingBalance !== 0) {
    const iso = (input.openingBalanceDate ?? '').slice(0, 10)
    out.push({
      key: 'opening', kind: 'opening', typeLabel: KIND_LABEL.opening, recordId: '',
      title: 'יתרת פתיחה', executedAt: iso, enteredAt: '', lastActivityAt: '',
      source: '', extra: [],
      money: { debit: 0, credit: 0, balance: input.openingBalance, movement: 0, excluded: false, undated: false,
        pendingApproval: false, awaitingLedgerApproval: false, settledByReceipt: false },
      infoAmount: null, ledgerSeq: -1, details: iso ? [['תאריך', isoToDisplay(iso)]] : [],
      thread: null, body: '', open: null, isReset: false, resetReason: '',
    })
  }

  // ── Money rows — exactly the engine's, in its order ────────────────────────
  ledgerRows.forEach((r, seq) => {
    const money: TimelineMoney = {
      debit: r.debit, credit: r.credit, balance: r.balance, movement: r.movement,
      excluded: r.excluded, undated: r.undated, pendingApproval: r.pendingApproval,
      awaitingLedgerApproval: r.awaitingLedgerApproval, settledByReceipt: r.settledByReceipt,
    }
    const base = {
      key: r.id, recordId: r.id, title: r.description, executedAt: r.isoDate,
      money, infoAmount: null, ledgerSeq: seq, body: '', isReset: r.isReset, resetReason: r.resetReason,
    }

    if (r.isReset) {
      out.push({
        ...base, kind: 'reset', typeLabel: KIND_LABEL.reset, enteredAt: r.isoDate, lastActivityAt: r.isoDate,
        source: '', extra: r.resetReason ? [r.resetReason] : [], details: [['סיבה', r.resetReason || '—']],
        thread: null, open: null,
      })
      return
    }

    if (r.type === 'תשלום') {
      const p = payById.get(r.id)
      const entered = p?.createdAt || r.isoDate
      const paid = invoicePayments.filter(l => l.payment_id === r.id).map(l => invNo(l.invoice_id))
      const extra = paid.length ? [`שילם את ${paid.map(n => `חשבונית ${n}`).join(', ')}`] : []
      if (money.settledByReceipt) extra.push('נסגר בקבלה')
      const details: [string, string][] = [
        ['מזהה', r.id],
        ['תאריך ביצוע', r.isoDate ? isoToDisplay(r.isoDate) : 'ללא תאריך'],
      ]
      if (p) {
        if (p.type) details.push(['אמצעי', p.type])
        if (p.valueDate) details.push(['תאריך ערך', isoToDisplay(p.valueDate)])
        if (p.ref) details.push(['אסמכתא', p.ref])
        details.push(['סכום', ils(p.amount)])
      }
      out.push({
        ...base, kind: 'payment', typeLabel: KIND_LABEL.payment, enteredAt: entered,
        lastActivityAt: activity('payment', r.id, entered),
        source: 'הוקלד', extra, details,
        thread: { recordType: 'payment', recordId: r.id, legacy: p?.notes ?? '' },
        open: { kind: 'ledger', type: r.type, id: r.id },
      })
      return
    }

    // Invoice or credit note.
    const inv = invById.get(r.id)
    const isCredit = r.type === 'זיכוי'
    const entered = inv ? (str(raw(inv).created_at) || str(raw(inv).received_at) || inv.createdAt || inv.emailReceivedAt || r.isoDate) : r.isoDate
    const extra: string[] = []
    if (inv && !isCredit) {
      const st = paidState(invoiceAsRow(inv), invoicePayments, startDate)
      // Paid / before-tracking are facts the owner kept (05.11 §12–13); "not yet
      // paid" was a status line and went with the others (§32).
      if (st.kind === 'paid') extra.push(['שולם', st.paidDate && isoToDisplay(st.paidDate), st.paymentIds.length && `ע״י ${st.paymentIds.join(', ')}`].filter(Boolean).join(' '))
      else if (st.kind === 'pre_tracking') extra.push('לפני תחילת המעקב')
    }
    const dns = [...(dnForInv.get(r.id) ?? [])]
    if (dns.length) extra.push(`קושרה ${dns.length > 1 ? 'לתעודות' : 'לתעודה'} ${dns.map(dnNo).join(', ')}`)
    const ret = returnForCredit.get(r.id)
    if (ret) extra.push(`נצמד לחזרה ${ret.id}`)
    const details: [string, string][] = []
    if (inv) {
      details.push(['מספר', inv.invoiceNumber || '—'])
      details.push(['תאריך', r.isoDate ? isoToDisplay(r.isoDate) : 'ללא תאריך'])
      details.push(['לפני מע״מ', ils(inv.amountBeforeVat)])
      details.push(['מע״מ', ils(inv.vat)])
      details.push(['סה״כ', ils(inv.amount)])
      if (inv.category) details.push(['קטגוריה', inv.category])
    } else {
      details.push(['מזהה', r.id])
    }
    out.push({
      ...base, kind: isCredit ? 'credit' : 'invoice', typeLabel: isCredit ? KIND_LABEL.credit : KIND_LABEL.invoice,
      enteredAt: entered, lastActivityAt: activity('invoice', r.id, entered),
      source: inv ? invoiceSource(inv) : '', extra, details,
      thread: { recordType: 'invoice', recordId: r.id, legacy: inv?.notes ?? '' },
      open: { kind: 'ledger', type: r.type, id: r.id },
    })
  })

  // ── Deliveries — goods only ────────────────────────────────────────────────
  for (const n of deliveries) {
    if (n.supplierId !== supplierId) continue
    // A placeholder (an order or an invoice waiting for goods) is not goods yet.
    // Filtered by STAGE, not by source: goods typed in against an existing order
    // keep the row's original `intake_source`, and filtering on it dropped real,
    // received goods from the ledger (owner, 05.11 §34 — the ledger is the
    // source of truth, manual intake included).
    if (n.stage === 'awaiting_goods' || n.isDuplicate) continue
    const entered = n.createdAt || n.receivedAt || n.isoDate || ''
    const invs = [...(invForDn.get(n.id) ?? [])]
    const extra: string[] = []
    if (invs.length) extra.push(`קושרה ${invs.length > 1 ? 'לחשבוניות' : 'לחשבונית'} ${invs.map(invNo).join(', ')}`)
    const details: [string, string][] = [
      ['מספר תעודה', n.noteNumber || '—'],
      ['תאריך', n.isoDate ? isoToDisplay(n.isoDate) : 'ללא תאריך'],
    ]
    if (n.amount) details.push(['סכום', ils(n.amount)])
    if (n.lineItems) details.push(['פריטים', n.lineItems.length > 160 ? n.lineItems.slice(0, 160) + '…' : n.lineItems])
    out.push({
      key: `delivery:${n.id}`, kind: 'delivery', typeLabel: KIND_LABEL.delivery, recordId: n.id,
      title: `תעודת משלוח${n.noteNumber ? ` ${n.noteNumber}` : ''}`,
      executedAt: (n.isoDate ?? '').slice(0, 10), enteredAt: entered,
      lastActivityAt: activity('delivery_note', n.id, entered),
      source: deliverySource(n), extra, money: null, infoAmount: n.amount || null, ledgerSeq: -1,
      details, thread: { recordType: 'delivery_note', recordId: n.id, legacy: n.notes ?? '' },
      body: '', open: { kind: 'delivery', id: n.id }, isReset: false, resetReason: '',
    })
  }

  // ── Returns ────────────────────────────────────────────────────────────────
  for (const r of returns) {
    if (r.supplierId !== supplierId) continue
    const ex = returnExtras.get(r.id)
    const entered = ex?.createdAt || r.dateIso || ''
    const extra: string[] = []
    // The state in the same three words as every screen (`r.state`, returnState).
    if (ex?.creditInvoiceId) extra.push(`זוכתה בזיכוי ${invNo(ex.creditInvoiceId)}`)
    else if (r.supplierCreditNoteNumber) extra.push(`זוכתה · זיכוי ספק ${r.supplierCreditNoteNumber}`)
    else extra.push(RETURN_STATE_LABEL[r.state])
    const details: [string, string][] = [
      ['תאריך', r.dateIso ? isoToDisplay(r.dateIso) : 'ללא תאריך'],
      ['סיבה', r.reason || '—'],
    ]
    if (r.amount) details.push(['סכום', ils(r.amount)])
    out.push({
      key: `return:${r.id}`, kind: 'return', typeLabel: KIND_LABEL.return, recordId: r.id,
      title: `חזרה${r.reason ? ` · ${r.reason}` : ''}`,
      executedAt: (r.dateIso ?? '').slice(0, 10), enteredAt: entered,
      lastActivityAt: activity('return', r.id, entered),
      source: returnSource(r), extra, money: null, infoAmount: r.amount || null, ledgerSeq: -1,
      details, thread: { recordType: 'return', recordId: r.id, legacy: r.detail ?? '' },
      body: '', open: { kind: 'intent', intent: { page: 'returns', returnsEditId: r.id } },
      isReset: false, resetReason: '',
    })
  }

  // ── Orders: to the supplier, and customers' ────────────────────────────────
  for (const o of orders) {
    if (o.supplierId !== supplierId) continue
    const customer = !!o.customerName
    const kind: TimelineKind = customer ? 'customer_order' : 'order'
    const entered = o.isoDate
    const extra: string[] = []
    if (o.cancelledAt) extra.push(`בוטלה${o.cancelReason ? ` · ${o.cancelReason}` : ''}`)
    // The exact day the goods came (owner, 28.11) — on the "מצב" line itself.
    else if (o.status === 'order_arrived') extra.push(o.arrivedAt ? `הגיעה ${isoToDisplay(o.arrivedAt.slice(0, 10))}` : 'הגיעה')
    else extra.push('ממתינה לסחורה')
    if (o.deliveryNoteId && dnById.get(o.deliveryNoteId)?.noteNumber) extra.push(`תעודה ${dnNo(o.deliveryNoteId)}`)
    const details: [string, string][] = [
      ['תאריך', o.isoDate ? isoToDisplay(o.isoDate) : 'ללא תאריך'],
      // ST-01 (30.11): the state on its own line when the row is opened, not
      // only folded into the summary — "מצב: הגיעה DD/MM/YYYY".
      ['מצב', extra[0]],
      ['תיאור', o.description || '—'],
    ]
    if (customer) details.push(['לקוחה', [o.customerName, o.customerPhone].filter(Boolean).join(' · ')])
    if (o.expectedDate) details.push(['צפי הגעה', o.expectedDate])
    out.push({
      key: `order:${o.id}`, kind, typeLabel: KIND_LABEL[kind], recordId: o.id,
      title: customer ? `${o.customerName} · ${o.description}` : o.description || 'הזמנה',
      executedAt: (o.isoDate ?? '').slice(0, 10), enteredAt: entered,
      // The arrival (or the cancellation) IS activity on the order: without it a
      // just-arrived order kept its order date and sat deep in "פעילות אחרונה",
      // where she could not find it (ST-01, 30.11).
      lastActivityAt: later(activity('order', o.id, entered), later(o.arrivedAt ?? '', o.cancelledAt ?? '')),
      source: customer ? 'הזמנת לקוחה' : '', extra, money: null, infoAmount: null, ledgerSeq: -1,
      details, thread: { recordType: 'order', recordId: o.id, legacy: '' },
      body: '',
      open: o.deliveryNoteId
        ? { kind: 'delivery', id: o.deliveryNoteId }
        : { kind: 'intent', intent: { page: 'deliveries' } },
      isReset: false, resetReason: '',
    })
  }

  // ── The supplier's statements ──────────────────────────────────────────────
  for (const s of statements) {
    if (s.supplier_id !== supplierId) continue
    const entered = s.uploaded_at || ''
    const details: [string, string][] = [
      ['תקופה', s.month || '—'],
      ['יתרת הספק', s.vendor_balance == null ? '—' : ils(s.vendor_balance)],
    ]
    out.push({
      key: `statement:${s.id}`, kind: 'statement', typeLabel: KIND_LABEL.statement, recordId: s.id,
      title: `כרטסת ספק${s.month ? ` · ${s.month}` : ''}`,
      executedAt: entered.slice(0, 10), enteredAt: entered,
      lastActivityAt: activity('statement', s.id, entered),
      source: s.email_sender ? 'מהמייל' : 'הועלתה',
      extra: s.vendor_balance == null ? [] : [`יתרת הספק ${ils(s.vendor_balance)}`],
      money: null, infoAmount: null, ledgerSeq: -1, details,
      thread: { recordType: 'statement', recordId: s.id, legacy: s.resolution_notes ?? '' },
      body: '', open: { kind: 'statement', id: s.id }, isReset: false, resetReason: '',
    })
  }

  // ── General notes on the supplier ──────────────────────────────────────────
  for (const n of generalNotes) {
    const entered = n.createdAt || ''
    out.push({
      key: `note:${n.id}`, kind: 'note', typeLabel: KIND_LABEL.note, recordId: n.id,
      title: n.body.length > 90 ? n.body.slice(0, 90) + '…' : n.body,
      executedAt: entered.slice(0, 10), enteredAt: entered, lastActivityAt: entered,
      source: n.authorEmail ?? '', extra: [], money: null, infoAmount: null, ledgerSeq: -1,
      details: [], thread: null, body: n.body, open: null, isReset: false, resetReason: '',
    })
  }

  return out
}

// ── Filtering and ordering ───────────────────────────────────────────────────

/** Empty selection = everything. */
export function matchesFilters(row: TimelineRow, selected: ReadonlySet<TimelineFilter>): boolean {
  if (selected.size === 0) return true
  return KIND_FILTER[row.kind].some(f => selected.has(f))
}

/**
 * The date range, the ledger's own rule: a DISPLAY filter on the execution
 * date. The opening line shows only without a from-date; an undated row cannot
 * be placed in a range, so a range never hides it.
 */
export function inRange(row: TimelineRow, from: string, to: string): boolean {
  if (row.kind === 'opening') return !from
  if (!row.executedAt) return true
  return (!from || row.executedAt >= from) && (!to || row.executedAt <= to)
}

export type TimelineSort = 'activity' | 'execution'

/**
 * Newest first, in both orders.
 *
 * `execution` keeps the money rows in exactly the engine's order (so each
 * running balance stands under the row it belongs to) and merges the other rows
 * in by their date. `activity` orders by the last thing that happened on a row.
 * The opening line is always last.
 */
export function sortTimeline(rows: TimelineRow[], sort: TimelineSort): TimelineRow[] {
  const opening = rows.filter(r => r.kind === 'opening')
  const rest = rows.filter(r => r.kind !== 'opening')
  if (sort === 'activity') {
    const sorted = [...rest].sort((a, b) => {
      const x = a.lastActivityAt || a.executedAt
      const y = b.lastActivityAt || b.executedAt
      if (x !== y) {
        if (!x) return 1
        if (!y) return -1
        return x < y ? 1 : -1
      }
      return b.ledgerSeq - a.ledgerSeq
    })
    return [...sorted, ...opening]
  }
  const money = rest.filter(r => r.money).sort((a, b) => b.ledgerSeq - a.ledgerSeq)
  const other = rest.filter(r => !r.money).sort((a, b) => {
    const x = a.executedAt || '9999'
    const y = b.executedAt || '9999'
    if (x !== y) return x < y ? 1 : -1
    return b.enteredAt.localeCompare(a.enteredAt)
  })
  // An undated money row sits where the engine put it; for the merge it reads
  // as "newest", the same place an undated other row goes.
  const merged: TimelineRow[] = []
  let i = 0, j = 0
  while (i < money.length || j < other.length) {
    if (j >= other.length) { merged.push(money[i++]); continue }
    if (i >= money.length) { merged.push(other[j++]); continue }
    const m = money[i].executedAt || '9999'
    const o = other[j].executedAt || '9999'
    if (m >= o) merged.push(money[i++])
    else merged.push(other[j++])
  }
  return [...merged, ...opening]
}
