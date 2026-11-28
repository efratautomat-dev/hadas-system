import { demoTables, demoUser } from '../data/demoData'
import { todayIso, nowIso } from './clock'
import { getDemoRole } from './demoGate'
import { restoreStoredPrices } from './lineItemsFormat'
import { upsertSetting } from './demoSettings'
import { matchDeliveries, autoMatchPayments, returnForCredit, ambiguousCreditAlert, AMBIGUOUS_CREDIT_ALERT, RETURN_CREDITED_STATUS, MATCHING_START_KEY, DN_MATCH_MODE_KEY, PAY_AUTO_KEY, MATCHING_LAST_RUN_KEY, type DnLink, type InvoicePaymentLink, type PaymentReject } from './matching'

/**
 * The few writes demo mode actually APPLIES, against its in-memory tables.
 *
 * Demo writes are no-ops by design: the dataset is curated so the walkthrough
 * always tells the same story, and letting invoices or payments be edited would
 * make it drift. Supplier notes are the exception, because writing one IS the
 * feature — a panel whose central gesture silently does nothing demonstrates the
 * opposite of what it should.
 *
 * In-memory only. A refresh restores the seeded notes, which is the right
 * behaviour for a demo: it always starts from the same place.
 *
 * Returns the created/updated row, or `null` when the call is not one we apply —
 * the caller then falls back to the generic stub.
 */
type Row = Record<string, unknown>

// Taken from the seed's demo user rather than repeated as a literal: a note written
// during the walkthrough must carry the same author as the seeded ones, and two
// copies of one address drift the moment the demo is rebranded.
const DEMO_AUTHOR = demoUser.email
const DEMO_AUTHOR_NAME = String((demoUser.user_metadata as { name?: string }).name ?? '')

/**
 * Who is writing, in the demo: whichever side of the role switcher is showing.
 *
 * The demo signs in ONE fictitious user for both roles, so taking the author from
 * the session wrote every employee note as the manager — and the round-trip the
 * notes exist for ("the employee writes it, the manager reads who wrote it") then
 * showed the manager talking to herself. The employee is the seed's own employee
 * row, the same name her seeded notes already carry.
 */
function demoAuthor(): { email: string; name: string } {
  if (getDemoRole() !== 'employee') return { email: DEMO_AUTHOR, name: DEMO_AUTHOR_NAME }
  const emp = (demoTables.employees ?? []).find(e => e.role === 'עובדת' && e.active !== false)
  return { email: 'noa@demo.co.il', name: String(emp?.name ?? 'עובדת') }
}

export function applyDemoWrite(method: string, path: string, body?: unknown): Row | null {
  const b = (body ?? {}) as Row

  // ── The pipeline gestures ──────────────────────────────────────────────────
  // Opening an order, marking it arrived, attaching an invoice, approving into
  // the ledger. These are APPLIED for the same reason supplier notes are: the
  // gesture IS the feature, and a demo whose central button does nothing
  // demonstrates the opposite of what it should. In memory only — a refresh puts
  // the story back, which is right for a demo.
  const pipeline = applyPipelineWrite(method, path, b)
  if (pipeline) return pipeline

  const matching = applyMatchingWrite(method, path, b)
  if (matching) return matching

  const personal = applyPersonalWrite(method, path, b)
  if (personal) return personal

  const monthly = applyMonthlyRunWrite(method, path, b)
  if (monthly) return monthly
  const record = applyRecordWrite(method, path, b)
  if (record) return record

  const notes = demoTables.supplier_notes
  if (!notes) return null

  if (method === 'POST' && path === '/supplier-notes') {
    const now = nowIso()
    const row: Row = {
      id: `note_${Date.now()}`,
      supplier_id: String(b.supplierId ?? ''),
      body: String(b.body ?? ''),
      tag: String(b.tag ?? 'suppliers'),
      author_email: demoAuthor().email,
      created_at: now,
      updated_at: now,
    }
    notes.unshift(row)          // newest first, same order the real query returns
    return row
  }

  const idMatch = path.match(/^\/supplier-notes\/(.+)$/)
  if (!idMatch) return null
  const id = idMatch[1]

  if (method === 'PUT') {
    const row = notes.find(n => String(n.id) === id)
    if (!row) return null
    row.body = String(b.body ?? row.body)
    row.updated_at = nowIso()
    return row
  }

  if (method === 'DELETE') {
    const i = notes.findIndex(n => String(n.id) === id)
    if (i >= 0) notes.splice(i, 1)
    return { success: true }
  }

  return null
}


// ─────────────────────────────────────────────────────────────────────────────
// The goods pipeline, in demo.
//
// The stage rules here are a deliberate MIRROR of hadas-api's, not a second
// invention: link → in_ledger if the invoice is already approved, else
// awaiting_approval; unlink → back to awaiting_invoice; approve → every note
// attached to that invoice moves at once, which is what makes a consolidated
// invoice one decision instead of five. If those rules ever diverge, the demo
// teaches a pipeline the system does not have.
// ─────────────────────────────────────────────────────────────────────────────


function find(table: string, id: string): Row | undefined {
  return demoTables[table]?.find(r => String(r.id) === id)
}

/**
 * Which notes were marked handled in this demo session.
 *
 * In memory rather than in a table: the demo has no `note_handled`, and the mark
 * is a judgement about work rather than data anyone browses. Lost on reload,
 * which is exactly right for a demo.
 */
export const demoHandled = new Map<string, Row>()

/** The marks as `note_handled` rows, so a reader that reloads (the notes panel,
 *  the home screen's board) sees what was marked rather than losing it on the
 *  first refresh. */
export function demoHandledRows(): Row[] {
  return [...demoHandled.values()]
}

function applyPipelineWrite(method: string, path: string, b: Row): Row | null {
  const orders   = demoTables.orders
  const notes    = demoTables.delivery_notes
  const links    = demoTables.delivery_note_invoices
  const invoices = demoTables.invoices
  if (!orders || !notes || !links || !invoices) return null

  // ── GET /delivery-notes/:id/candidates ───────────────────────────────────
  // The suggestion list. It was the ONE read the pipeline makes through the API
  // rather than through the client, so in demo it fell through to the generic
  // stub and every delivery reported "no matching invoice" — which made the whole
  // attach-and-approve chain untestable.
  //
  // Same rule as the server: same supplier, within MATCH_WINDOW_DAYS, not already
  // linked, nearest date first. Amount equality is a HINT shown to the person; it
  // never attaches anything on its own (§6.f).
  const cand = path.match(/^\/delivery-notes\/([^/]+)\/candidates$/)
  if (method === 'GET' && cand) {
    const note = find('delivery_notes', cand[1])
    if (!note) return { candidates: [] } as unknown as Row
    const noteDate = String(note.date ?? '')
    const taken = new Set(links.map(l => String(l.invoice_id)))
    const MATCH_WINDOW_DAYS = 45
    const dayGap = (a: string, b: string) =>
      (!a || !b) ? null
        : Math.round(Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86_400_000)

    const list = invoices
      .filter(i => i.supplier_id === note.supplier_id && !taken.has(String(i.id)))
      .map(i => ({
        invoice_id:     String(i.id),
        invoice_number: (i.invoice_number as string) ?? '',
        invoice_date:   (i.invoice_date as string) ?? '',
        day_gap:        dayGap(noteDate, String(i.invoice_date ?? '')),
        amount_match:   note.amount != null && Number(i.total_amount) === Number(note.amount),
      }))
      .filter(c => c.day_gap === null || c.day_gap <= MATCH_WINDOW_DAYS)
      .sort((a, b) => (a.day_gap ?? 999) - (b.day_gap ?? 999))

    return { candidates: list } as unknown as Row
  }

  // ── POST /suppliers/:id/ledger-reset · DELETE /ledger-resets/:id ─────────
  //
  // Applied for the same reason the pipeline gestures are: pressing "אפס כרטסת"
  // and watching the balance fall to 0 IS the feature. A demo where that button
  // closes its panel and changes nothing shows the opposite of what it should —
  // and this is the screen the owner puts in front of clients.
  //
  // The undo is applied too, and it is the more persuasive half: the point of the
  // whole design is that the movements are still there and the line can be lifted.
  const resets = demoTables.ledger_resets
  const resetPost = path.match(/^\/suppliers\/([^/]+)\/ledger-reset$/)
  if (method === 'POST' && resetPost && resets) {
    const reason = String(b.reason ?? '').trim()
    // The server refuses a reset with no reason (400). The demo refuses it the
    // same way, so nobody demonstrates a behaviour production does not have.
    if (!reason) return null
    const row: Row = {
      id: `reset_${Date.now()}`,
      supplier_id: resetPost[1],
      reset_on: nowIso().slice(0, 10),
      reason,
      author_email: DEMO_AUTHOR,
      created_at: nowIso(),
    }
    resets.push(row)
    return row
  }
  const resetDel = path.match(/^\/ledger-resets\/([^/]+)$/)
  if (method === 'DELETE' && resetDel && resets) {
    const i = resets.findIndex(r => String(r.id) === resetDel[1])
    if (i >= 0) resets.splice(i, 1)
    return { success: true }
  }

  // ── POST · DELETE /delivery-notes/:id/receipt ────────────────────────────
  //
  // Closing a delivery with a receipt instead of an invoice. Both halves land in
  // memory: the payments stop counting and the delivery leaves awaiting_invoice,
  // which is exactly the movement the demo is meant to show.
  const receipt = path.match(/^\/delivery-notes\/([^/]+)\/receipt$/)
  if (receipt) {
    const payments = demoTables.payments
    if (!payments) return null
    const noteId = receipt[1]
    const note = find('delivery_notes', noteId)
    if (method === 'POST') {
      const ids = (Array.isArray(b.paymentIds) ? b.paymentIds : []).map(String)
      if (ids.length === 0) return null
      const stamp = nowIso()
      for (const p of payments) {
        if (ids.includes(String(p.id))) {
          p.receipt_settled_at = stamp
          p.receipt_delivery_note_id = noteId
        }
      }
      if (note) { note.receipt_settled_at = stamp; note.stage = 'in_ledger' }
      return { success: true, paymentsSettled: ids.length }
    }
    if (method === 'DELETE') {
      for (const p of payments) {
        if (String(p.receipt_delivery_note_id ?? '') === noteId) {
          p.receipt_settled_at = null
          p.receipt_delivery_note_id = null
        }
      }
      if (note) { note.receipt_settled_at = null; note.stage = 'awaiting_invoice' }
      return { success: true }
    }
  }

  // ── POST /orders ─────────────────────────────────────────────────────────
  if (method === 'POST' && path === '/orders') {
    const row: Row = {
      id: `ord_${Date.now()}`,
      supplier_id:    String(b.supplier_id ?? ''),
      supplier_name:  String(b.supplier_name ?? ''),
      description:    String(b.description ?? ''),
      // The demo's own today, so a new order sits in the story's June rather than
      // months after every other row.
      date:           todayIso(),
      expected_date:  b.expected_date ?? null,
      status:         'order_waiting',
      arrived_at:     null,
      arrived_differs: false,
      delivery_note_id: null,
      customer_name:  b.customer_name  ?? null,
      customer_phone: b.customer_phone ?? null,
      // A customer order starts at the beginning of its own line; a restock has
      // no line, because it made no promise.
      customer_status: b.customer_name ? 'customer_waiting' : null,
    }
    // The order opens its pipeline at once — same as the server. Without this the
    // goods list, which is where the owner looks, never learns the order exists.
    const pipe: Row = {
      id: `dn_${Date.now()}`,
      supplier_id: row.supplier_id, supplier_name: row.supplier_name,
      date: row.date, amount: null, amount_before_vat: null, vat_amount: null,
      status: 'pending', stage: 'awaiting_goods', invoice_id: null,
      line_items: row.description, intake_source: 'order',
      drive_file_link: null, storage_url: null, note_number: null,
    }
    notes.unshift(pipe)
    row.delivery_note_id = pipe.id
    orders.unshift(row)

    // Mirrors the server: customer orders the manager ticked in the form are now
    // ordered from the supplier, so they stop saying "ממתינה". This replaced the
    // `customer_order_joins_shipment` alert (13.10.2026) — the question is asked
    // while the order is being written, which is the only time it can be acted on.
    const joined: string[] = Array.isArray(b.joined_order_ids) ? b.joined_order_ids.map(String) : []
    for (const id of joined) {
      const target = orders.find(o => o.id === id && o.supplier_id === row.supplier_id && o.customer_name)
      if (target) {
        target.customer_status = 'customer_ordered'
        // The demo carries the link the live system still lacks (spec/STATUS.md,
        // 25.10): which order this customer's item rides on, so it stops showing
        // as a separate order and arrives WITH the carrying one.
        target.carried_by = row.id
      }
    }
    return row
  }

  // ── PUT /orders/:id/arrived ──────────────────────────────────────────────
  const arrived = path.match(/^\/orders\/([^/]+)\/arrived$/)
  if (method === 'PUT' && arrived) {
    const order = find('orders', arrived[1])
    if (!order) return null
    // Idempotent, as on the server: a second 👍 changes nothing.
    if (order.status === 'order_arrived') return { success: true, alreadyArrived: true } as unknown as Row

    // Mirrors the server: the supplier's note usually arrives by email BEFORE the
    // goods, so look for one already waiting instead of opening a second row for
    // one physical delivery. Offered, never adopted automatically — two deliveries
    // from one supplier in a week are ordinary, and a silent merge loses a
    // shipment, which is worse than a duplicate because nobody can see it.
    const adoptId  = typeof b.delivery_note_id === 'string' ? b.delivery_note_id : null
    const forceNew = b.force_new === true
    if (!adoptId && !forceNew) {
      const claimed = new Set(orders.map(o => String(o.delivery_note_id ?? '')))
      const waiting = notes.filter(n =>
        n.supplier_id === order.supplier_id &&
        n.stage === 'awaiting_invoice' &&
        !claimed.has(String(n.id)))
      if (waiting.length > 0) {
        return {
          success: false, needsChoice: true,
          candidates: waiting.map(n => ({
            id: String(n.id), note_number: n.note_number ?? null,
            date: n.date ?? null, supplier_name: n.supplier_name ?? null,
            intake_source: n.intake_source ?? null,
            ...candidateExtra(n),
          })),
        } as unknown as Row
      }
    }
    const ownRow = order.delivery_note_id ? String(order.delivery_note_id) : null
    // `forceNew` means "not the note you found" — never "not the row this order
    // already opened". Mirrors the server: answering the duplicate question must
    // not itself open a second line.
    if (!adoptId && ownRow) {
      const claimed2 = new Set(orders.map(o => String(o.delivery_note_id ?? '')))
      const others = notes.filter(n =>
        n.supplier_id === order.supplier_id && n.stage === 'awaiting_invoice' &&
        String(n.id) !== ownRow && !claimed2.has(String(n.id)))
      if (others.length === 0 || forceNew) {
        // Nothing to merge with — the goods arrived into the row this order opened.
        const own = find('delivery_notes', ownRow)
        if (own) { own.stage = 'awaiting_invoice'; own.date = nowIso().slice(0, 10) }
        markOrderArrivedRow(order)
        return { success: true, deliveryNoteId: ownRow }
      }
    }
    if (adoptId) {
      const adopted = find('delivery_notes', adoptId)
      if (adopted) {
        // Mirrors the server: the order's own bare row held no goods — it goes,
        // its links and the orders riding on it move to the adopted row. Left
        // behind it kept reading "הזמנה בדרך" for goods already here (IN-03).
        if (ownRow && ownRow !== String(adopted.id)) {
          const own = find('delivery_notes', ownRow)
          if (own && own.intake_source === 'order' && own.stage === 'awaiting_goods' && !own.note_number) {
            for (const l of links) if (String(l.delivery_note_id) === ownRow) l.delivery_note_id = adopted.id
            for (const o of orders) if (String(o.delivery_note_id ?? '') === ownRow) o.delivery_note_id = adopted.id
            const i = notes.findIndex(n => String(n.id) === ownRow)
            if (i >= 0) notes.splice(i, 1)
          }
        }
        markOrderArrivedRow(order)
        order.delivery_note_id = adopted.id
        return { success: true, deliveryNoteId: adopted.id }
      }
    }

    // The delivery the order becomes. An order is the pipeline's ENTRY POINT
    // (D23), so "arrived" does not just recolour a card — it produces the row
    // that then waits for an invoice.
    const note: Row = {
      id: `dn_${Date.now()}`,
      supplier_id:   order.supplier_id,
      supplier_name: order.supplier_name,
      date:          nowIso().slice(0, 10),
      amount: null, amount_before_vat: null, vat_amount: null,
      status: 'pending_match',
      stage:  'awaiting_invoice',
      invoice_id: null,
      line_items: order.description,
      intake_source: 'manual',
      drive_file_link: null, storage_url: null,
      note_number: null,
    }
    notes.unshift(note)

    markOrderArrivedRow(order)
    order.delivery_note_id = note.id
    return { success: true, deliveryNoteId: note.id }
  }

  // ── /ingest/* ────────────────────────────────────────────────────────────
  // The demo has no mailbox, so there is nothing parked and the panel correctly
  // renders nothing. Answered explicitly rather than left to the generic stub,
  // which would have returned a synthetic id and made the panel read an error.
  if (path === '/ingest/parked') return { count: 0, parked: [] } as unknown as Row
  if (path === '/ingest/requeue') return { success: true, parkedBefore: 0, parkedAfter: 0 } as unknown as Row

  // ── PUT /invoices/:id/notes ──────────────────────────────────────────────
  const invNotes = path.match(/^\/invoices\/([^/]+)\/notes$/)
  if (method === 'PUT' && invNotes) {
    const inv = find('invoices', invNotes[1])
    if (!inv) return null
    inv.notes = String(b.notes ?? '')
    return { success: true }
  }

  // ── PUT /invoices/:id/open-pipeline ──────────────────────────────────────
  const openPipe = path.match(/^\/invoices\/([^/]+)\/open-pipeline$/)
  if (method === 'PUT' && openPipe) {
    const invoice = find('invoices', openPipe[1])
    if (!invoice) return null
    const already = links.find(l => String(l.invoice_id) === String(invoice.id))
    if (already) return { success: true, alreadyLinked: true, deliveryNoteId: already.delivery_note_id }
    const note: Row = {
      id: `dn_${Date.now()}`,
      supplier_id: invoice.supplier_id, supplier_name: invoice.supplier_name,
      date: invoice.invoice_date ?? nowIso().slice(0, 10),
      amount: null, amount_before_vat: null, vat_amount: null,
      status: 'linked', stage: 'awaiting_goods', invoice_id: String(invoice.id),
      line_items: null, intake_source: 'invoice',
      drive_file_link: null, storage_url: null, note_number: null,
    }
    notes.unshift(note)
    links.push({ delivery_note_id: note.id, invoice_id: String(invoice.id), created_at: nowIso() })
    return { success: true, deliveryNoteId: note.id }
  }

  // ── PUT /delivery-notes/:id/line-items · /invoices/:id/line-items ────────
  // Same as hadas-api's setLineItems: an employee's list arrives without prices
  // (she is shown it stripped), so the stored prices are put back and any price
  // she typed is dropped. Without this the demo erases the owner's prices on the
  // first quantity fix, which production does not.
  const employeeLines = (edited: string, stored: unknown): string => {
    if (getDemoRole() !== 'employee') return edited
    const text = typeof stored === 'string' ? stored
      : Array.isArray(stored) ? stored.filter(x => typeof x === 'string').join('\n') : ''
    return restoreStoredPrices(edited, text)
  }
  const dnLines = path.match(/^\/delivery-notes\/([^/]+)\/line-items$/)
  if (method === 'PUT' && dnLines) {
    const note = find('delivery_notes', dnLines[1])
    if (!note) return null
    note.line_items = employeeLines(String(b.lineItems ?? ''), note.line_items)
    return { success: true }
  }
  const invLines = path.match(/^\/invoices\/([^/]+)\/line-items$/)
  if (method === 'PUT' && invLines) {
    const inv = find('invoices', invLines[1])
    if (!inv) return null
    inv.line_items = employeeLines(String(b.lineItems ?? ''), inv.line_items)
    return { success: true }
  }

  // ── PUT /delivery-notes/:id/notes ────────────────────────────────────────
  const dnNotes = path.match(/^\/delivery-notes\/([^/]+)\/notes$/)
  if (method === 'PUT' && dnNotes) {
    const note = find('delivery_notes', dnNotes[1])
    if (!note) return null
    note.notes = String(b.notes ?? '')
    return { success: true }
  }

  // ── PUT /note-handled ────────────────────────────────────────────────────
  // The demo keeps the answer in memory the same way the real one keeps it in a
  // table: the note is never touched, only the mark beside it.
  if (method === 'PUT' && path === '/note-handled') {
    // Same refusal as hadas-api's setNoteHandled: an employee marks only notes
    // she can read — every thread line, but not the panel's own notes or the
    // note columns on payments and statements (manager-only tables).
    if (getDemoRole() === 'employee' && ['manual', 'payments', 'statements'].includes(String(b.sourceKey ?? '')))
      return { success: false, error: 'Forbidden — manager role required' } as unknown as Row
    const key = `${String(b.sourceKey ?? '')}:${String(b.recordId ?? '')}`
    if (b.handled === false) demoHandled.delete(key)
    else demoHandled.set(key, {
      source_key: String(b.sourceKey ?? ''),
      record_id: String(b.recordId ?? ''),
      supplier_id: String(b.supplierId ?? ''),
    })
    return { success: true, handled: b.handled !== false }
  }

  // ── PUT /delivery-notes/:id/goods-with-invoice ───────────────────────────
  // The invoice on the row IS the record of what arrived. A person says it; the
  // demo mirrors the server, including the two refusals.
  const goodsWithInv = path.match(/^\/delivery-notes\/([^/]+)\/goods-with-invoice$/)
  if (method === 'PUT' && goodsWithInv) {
    const note = find('delivery_notes', goodsWithInv[1])
    if (!note) return null
    if (note.stage !== 'awaiting_goods') return { success: false } as unknown as Row
    const hasInvoice = links.some(l => String(l.delivery_note_id) === String(note.id)) || !!note.invoice_id
    if (!hasInvoice) return { success: false } as unknown as Row
    note.stage = 'awaiting_approval'
    note.status = 'linked'
    return { success: true, stage: 'awaiting_approval' }
  }

  // ── DELETE /delivery-notes/:id/dismantle ─────────────────────────────────
  // Links go, documents stay. The shell an invoice opened is the one row removed,
  // because a pipeline that never held goods is not a delivery.
  const dismantle = path.match(/^\/delivery-notes\/([^/]+)\/dismantle$/)
  if (method === 'DELETE' && dismantle) {
    const note = find('delivery_notes', dismantle[1])
    if (!note) return null
    for (let i = links.length - 1; i >= 0; i--) {
      if (String(links[i].delivery_note_id) === String(note.id)) links.splice(i, 1)
    }
    for (const o of orders) {
      if (String(o.delivery_note_id) === String(note.id)) {
        o.delivery_note_id = null; o.status = 'order_waiting'; o.arrived_at = null
      }
    }
    const shell = note.intake_source === 'invoice' && !note.note_number
    if (shell) {
      const i = notes.findIndex(n => String(n.id) === String(note.id))
      if (i >= 0) notes.splice(i, 1)
    } else {
      note.invoice_id = null; note.status = 'pending_match'; note.stage = 'awaiting_invoice'
    }
    return { success: true, removedShell: shell }
  }

  // ── POST /delivery-notes ─────────────────────────────────────────────────
  // Mirrors the server: goods at the door join a chain that is already waiting
  // for this supplier rather than opening a second record of one delivery.
  if (method === 'POST' && path === '/delivery-notes') {
    const supplierId = String(b.supplier_id ?? '')
    const adoptId  = typeof b.delivery_note_id === 'string' ? b.delivery_note_id : null
    const forceNew = b.force_new === true

    if (!adoptId && !forceNew) {
      const waiting = notes.filter(n =>
        n.supplier_id === supplierId &&
        (n.stage === 'awaiting_invoice' || n.stage === 'awaiting_goods'))
      if (waiting.length > 0) {
        return {
          success: false, needsChoice: true,
          candidates: waiting.map(n => ({
            id: String(n.id), note_number: n.note_number ?? null,
            date: n.date ?? null, supplier_name: n.supplier_name ?? null,
            intake_source: n.intake_source ?? null,
            ...candidateExtra(n),
          })),
        } as unknown as Row
      }
    }
    if (adoptId) {
      const target = find('delivery_notes', adoptId)
      if (!target) return null
      // Holes only where the target holds a document of its own — mirrors the
      // server. A shell opened by an order or an invoice holds a placeholder, so
      // what actually arrived replaces it.
      const hasDoc = ['email', 'photo', 'sheet'].includes(String(target.intake_source ?? ''))
        || !!target.storage_url
      const canFill = (cur: unknown) =>
        !hasDoc || cur === null || cur === undefined || cur === ''
      if (b.line_items  && canFill(target.line_items))  target.line_items  = b.line_items
      if (b.note_number && canFill(target.note_number)) target.note_number = b.note_number
      if (b.amount !== null && b.amount !== undefined && canFill(target.amount)) target.amount = b.amount
      if (b.amount_before_vat !== null && b.amount_before_vat !== undefined && canFill(target.amount_before_vat))
        target.amount_before_vat = b.amount_before_vat
      if (b.vat_amount !== null && b.vat_amount !== undefined && canFill(target.vat_amount))
        target.vat_amount = b.vat_amount
      // The door stays the door the ROW came through — joining an emailed note at
      // the counter does not make it a typed receipt. Mirrors the server.
      if (!target.intake_source) target.intake_source = b.intake_source ?? 'manual'
      // Goods have now been seen — but a shell an ORDER opened still has no
      // invoice, and sending it to "ממתין לאישור" asks for an approval against a
      // document nobody has. Mirrors the server: the link table decides.
      if (target.stage === 'awaiting_goods') {
        // The goods were recorded INTO an order's row: that order has arrived.
        // Before, it stayed "בדרך" with a 👍 beside goods already in the system.
        for (const o of orders) {
          if (String(o.delivery_note_id ?? '') === String(target.id) && !o.cancelled_at && o.status !== 'order_arrived') {
            markOrderArrivedRow(o)
          }
        }
        const hasInvoice = links.some(l => String(l.delivery_note_id) === String(target.id))
          || !!target.invoice_id
        target.stage = hasInvoice ? 'awaiting_approval' : 'awaiting_invoice'
      }
      return { id: target.id, adopted: true }
    }
    const row: Row = {
      id: `dn_${Date.now()}`,
      supplier_id: supplierId, supplier_name: String(b.supplier_name ?? ''),
      date: b.date ?? nowIso().slice(0, 10),
      amount: b.amount ?? null,
      amount_before_vat: b.amount_before_vat ?? null,
      vat_amount: b.vat_amount ?? null,
      status: 'pending', stage: 'awaiting_invoice', invoice_id: null,
      line_items: b.line_items ?? null, note_number: b.note_number ?? '',
      intake_source: b.intake_source ?? 'manual',
      drive_file_link: null, storage_url: null,
    }
    notes.unshift(row)
    return row
  }

  // ── POST /payments ───────────────────────────────────────────────────────
  // Mirrors the server's twin check so the demo asks the same question. The
  // effective value date is `value_date ?? payment_date`, exactly as there.
  if (method === 'POST' && path === '/payments') {
    const payments = demoTables.payments
    if (!payments) return null
    const force = b.force === true
    const supplierId = String(b.supplier_id ?? '')
    const want = String(b.valueDate ?? b.value_date ?? b.date ?? '')
    const amount = Math.abs(Number(b.amount ?? 0))
    if (!force && supplierId && want) {
      const twin = payments.find(p =>
        String(p.supplier_id ?? '') === supplierId &&
        p.status !== 'cancelled' &&
        String(p.value_date ?? p.payment_date ?? '') === want &&
        Math.abs(Math.abs(Number(p.amount ?? 0)) - amount) < 0.005)
      if (twin) {
        return {
          success: false, needsChoice: true,
          duplicate: {
            id: String(twin.id), amount: twin.amount, date: twin.payment_date,
            valueDate: twin.value_date ?? twin.payment_date,
            type: twin.payment_type, ref: twin.reference,
          },
        } as unknown as Row
      }
    }
    return null   // not a twin → fall through to the generic demo write
  }

  // ── PUT /orders/:id/cancel · /uncancel ───────────────────────────────────
  // A line through the entry, never a deletion — and the reason is required on a
  // customer order exactly as it is on the server.
  const cancelOrd = path.match(/^\/orders\/([^/]+)\/cancel$/)
  if (method === 'PUT' && cancelOrd) {
    const order = find('orders', cancelOrd[1])
    if (!order) return null
    const why = String(b.reason ?? '').trim()
    // Required on a customer order only; a supplier order is cancelled with a
    // plain "בטוח?" (owner, 28.11). Same rule as the server.
    if (!why && order.customer_name) return { success: false } as unknown as Row
    order.cancelled_at = nowIso()
    order.cancel_reason = why || null
    // The empty shell the order opened describes a delivery that will not happen.
    const shellId = order.delivery_note_id ? String(order.delivery_note_id) : null
    if (shellId) {
      const shell = find('delivery_notes', shellId)
      const hasInvoice = links.some(l => String(l.delivery_note_id) === shellId)
      if (shell && shell.intake_source === 'order' && shell.stage === 'awaiting_goods'
          && !shell.note_number && !hasInvoice) {
        const i = notes.findIndex(n => String(n.id) === shellId)
        if (i >= 0) notes.splice(i, 1)
        order.delivery_note_id = null
      }
    }
    return { success: true }
  }
  // ── PUT /orders/:id/unarrive — "ביטול הגעה" (owner, 28.11) ─────────────
  // A 👍 pressed by mistake: back to "בדרך", no question asked, and it can be
  // marked arrived again. Mirrors hadas-api's unarriveOrder.
  const unarriveOrd = path.match(/^\/orders\/([^/]+)\/unarrive$/)
  if (method === 'PUT' && unarriveOrd) {
    const order = find('orders', unarriveOrd[1])
    if (!order) return null
    if (order.status !== 'order_arrived') return { success: true, alreadyWaiting: true } as unknown as Row
    unarriveOrderRow(order)
    for (const o of orders) if (o.carried_by === order.id && o.status === 'order_arrived') unarriveOrderRow(o)
    // The order's own row goes back to waiting for goods — only while it is
    // still the bare row the order opened (no document, no invoice).
    const own = order.delivery_note_id ? find('delivery_notes', String(order.delivery_note_id)) : undefined
    if (own && own.intake_source === 'order' && !own.note_number
        && !links.some(l => String(l.delivery_note_id) === String(own.id))) {
      own.stage = 'awaiting_goods'
    }
    return { success: true }
  }

  const uncancelOrd = path.match(/^\/orders\/([^/]+)\/uncancel$/)
  if (method === 'PUT' && uncancelOrd) {
    const order = find('orders', uncancelOrd[1])
    if (!order) return null
    order.cancelled_at = null
    order.cancel_reason = null
    return { success: true }
  }

  // ── PUT /orders/:id/customer-status ──────────────────────────────────────
  const custStatus = path.match(/^\/orders\/([^/]+)\/customer-status$/)
  if (method === 'PUT' && custStatus) {
    const order = find('orders', custStatus[1])
    if (!order || !order.customer_name) return null
    order.customer_status = String(b.customer_status ?? '')
    return { success: true }
  }

  // ── PUT /delivery-notes/:id/pair ─────────────────────────────────────────
  const pair = path.match(/^\/delivery-notes\/([^/]+)\/pair$/)
  if (method === 'PUT' && pair) {
    const manual  = find('delivery_notes', pair[1])
    const arrived = find('delivery_notes', String(b.arrived_id ?? ''))
    if (!manual || !arrived) return null
    if (b.action === 'keep') {
      manual.paired_note_id = arrived.id
      arrived.paired_note_id = manual.id
      return { success: true, action: 'keep' }
    }
    // The supplier's own document wins; the hand-typed row gives up what only it
    // knew and then goes.
    if (manual.employee_id && !arrived.employee_id) arrived.employee_id = manual.employee_id
    if (manual.line_items && !arrived.line_items)   arrived.line_items  = manual.line_items
    if (manual.amount != null && arrived.amount == null) arrived.amount = manual.amount
    for (const o of orders) if (String(o.delivery_note_id) === String(manual.id)) o.delivery_note_id = arrived.id
    const i = notes.findIndex(n => String(n.id) === String(manual.id))
    if (i >= 0) notes.splice(i, 1)
    return { success: true, action: 'absorb', keptId: arrived.id }
  }

  // ── PUT /delivery-notes/:id/supplier ─────────────────────────────────────
  const reassign = path.match(/^\/delivery-notes\/([^/]+)\/supplier$/)
  if (method === 'PUT' && reassign) {
    const note = find('delivery_notes', reassign[1])
    const sup  = find('suppliers', String(b.supplier_id ?? ''))
    if (!note || !sup) return null
    note.supplier_id = sup.id
    // Name follows the id, as the server does it.
    note.supplier_name = sup.name
    return { success: true }
  }

  // ── PUT /delivery-notes/:id/link ─────────────────────────────────────────
  const link = path.match(/^\/delivery-notes\/([^/]+)\/link$/)
  if (method === 'PUT' && link) {
    const note = find('delivery_notes', link[1])
    const invoiceId = String(b.invoice_id ?? '')
    const invoice = find('invoices', invoiceId)
    if (!note || !invoice) return null
    // Mirrors the server: an invoice dated before the ORDER that opened this
    // chain cannot be for it. The demo refuses too, or it would teach that the
    // link is allowed and the real system would then say otherwise.
    const chainOrder = orders
      .filter(o => String(o.delivery_note_id ?? '') === String(note.id))
      .map(o => String(o.date ?? ''))
      .filter(Boolean)
      .sort()[0]
    const invDate = String(invoice.invoice_date ?? '')
    if (chainOrder && invDate && invDate < chainOrder) {
      return { success: false, error: 'INVOICE_BEFORE_ORDER' } as unknown as Row
    }
    if (!links.some(l => l.delivery_note_id === note.id && l.invoice_id === invoiceId)) {
      // A person chose this pair — approved at once, in both modes (05.11 §35).
      links.push({ delivery_note_id: note.id, invoice_id: invoiceId, created_at: nowIso(), matched_by: 'manual', approved_at: nowIso(), approved_by: demoAuthor().email })
    }
    note.invoice_id = invoiceId
    note.status = 'linked'
    note.stage = invoice.ledger_approved_at ? 'in_ledger' : 'awaiting_approval'
    return { success: true, stage: note.stage }
  }

  // ── PUT /delivery-notes/:id/approve | unapprove (05.11 §35) ──────────────
  // "אשר התאמה": every link row of the note gets her stamp; the note closes as
  // approved and leaves the lists (it stays in the table, under "ארכיון").
  const appr = path.match(/^\/delivery-notes\/([^/]+)\/(approve|unapprove)$/)
  if (method === 'PUT' && appr) {
    const mine = links.filter(l => String(l.delivery_note_id) === appr[1])
    if (!mine.length) return null
    const on = appr[2] === 'approve'
    for (const l of mine) { l.approved_at = on ? nowIso() : null; l.approved_by = on ? demoAuthor().email : null }
    return { success: true, approved: on }
  }

  // ── PUT /delivery-notes/:id/unlink ───────────────────────────────────────
  const unlink = path.match(/^\/delivery-notes\/([^/]+)\/unlink$/)
  if (method === 'PUT' && unlink) {
    const note = find('delivery_notes', unlink[1])
    if (!note) return null
    for (let i = links.length - 1; i >= 0; i--) {
      if (links[i].delivery_note_id === note.id) links.splice(i, 1)
    }
    note.invoice_id = null
    note.status = 'pending_match'
    note.stage = 'awaiting_invoice'
    return { success: true }
  }

  // ── PUT /invoices/:id/ledger-approve ─────────────────────────────────────
  const approve = path.match(/^\/invoices\/([^/]+)\/ledger-(approve|unapprove)$/)
  if (method === 'PUT' && approve) {
    const invoice = find('invoices', approve[1])
    if (!invoice) return null
    const on = approve[2] === 'approve'
    invoice.ledger_approved_at = on ? nowIso() : null
    invoice.ledger_approved_by = on ? demoUser.email : null
    // ONE approval moves every delivery hanging off this invoice — the
    // consolidated-invoice case, and the reason the count is worth returning.
    let moved = 0
    for (const l of links) {
      if (l.invoice_id !== invoice.id) continue
      const n = find('delivery_notes', String(l.delivery_note_id))
      if (!n) continue
      // A row still waiting for GOODS is not moved by an invoice decision —
      // approving does not make a delivery happen. Mirrors the server.
      if (on && n.stage === 'awaiting_goods') continue
      // And a row carrying several invoices only closes when they ALL are:
      // "בכרטסת" while an unapproved bill still hangs on it says the money is
      // settled when part of it is not.
      if (on) {
        const mine = links.filter(x => String(x.delivery_note_id) === String(n.id))
        const allApproved = mine.every(x => {
          if (String(x.invoice_id) === String(invoice.id)) return true
          const other = find('invoices', String(x.invoice_id))
          return !!other?.ledger_approved_at
        })
        if (!allApproved) continue
      }
      n.stage = on ? 'in_ledger' : 'awaiting_approval'
      moved++
    }
    return { success: true, notesMoved: moved }
  }

  // ── PUT /delivery-notes/:id — number, date, remark (the API's update) ────
  const dnEdit = path.match(/^\/delivery-notes\/([^/]+)$/)
  if (method === 'PUT' && dnEdit && b.supplierId === undefined) {
    const note = find('delivery_notes', dnEdit[1])
    if (!note) return null
    if (b.noteNumber !== undefined) note.note_number = b.noteNumber
    if (b.date !== undefined) note.date = b.date
    if (b.notes !== undefined) note.notes = b.notes
    return { success: true }
  }

  // ── PUT /delivery-notes/:id — שינוי ספק ──────────────────────────────────
  const upd = path.match(/^\/delivery-notes\/([^/]+)$/)
  if (method === 'PUT' && upd && b.supplierId !== undefined) {
    const note = find('delivery_notes', upd[1])
    const sup  = find('suppliers', String(b.supplierId))
    if (!note) return null
    note.supplier_id = String(b.supplierId)
    // Name follows the id, exactly as the server does it. Two sources of truth
    // for one supplier is the defect this whole control exists to prevent.
    if (sup?.name) note.supplier_name = sup.name
    return { success: true }
  }

  return null
}


// ─────────────────────────────────────────────────────────────────────────────
// Her own lists: tasks, and "הייתי רוצה שיהיה אחרת".
//
// Applied for the same reason notes are — writing one IS the feature. Neither
// touches a financial record. In memory, like everything else here.
// ─────────────────────────────────────────────────────────────────────────────

function applyPersonalWrite(method: string, path: string, b: Row): Row | null {
  const tasks  = demoTables.tasks
  const wishes = demoTables.wishes
  if (!tasks || !wishes) return null

  if (method === 'POST' && path === '/tasks') {
    const row: Row = {
      id: `task_${Date.now()}`,
      body: String(b.body ?? ''),
      done: false,
      from_label: b.fromLabel ? String(b.fromLabel) : null,
      from_intent: b.fromIntent ?? null,
      from_key: b.fromKey ? String(b.fromKey) : null,
      created_at: nowIso(),
      done_at: null,
      author_email: DEMO_AUTHOR,
    }
    tasks.unshift(row)
    return row
  }
  const t = path.match(/^\/tasks\/([^/]+)$/)
  if (t && method === 'PUT') {
    const row = find('tasks', t[1])
    if (!row) return null
    if (typeof b.done === 'boolean') { row.done = b.done; row.done_at = b.done ? nowIso() : null }
    if (typeof b.body === 'string' && b.body.trim()) row.body = b.body.trim()
    return row
  }
  if (t && method === 'DELETE') {
    const i = tasks.findIndex(r => String(r.id) === t[1])
    if (i >= 0) tasks.splice(i, 1)
    return { success: true }
  }

  if (method === 'POST' && path === '/wishes') {
    const row: Row = {
      id: `wish_${Date.now()}`,
      body: String(b.body ?? ''),
      page: String(b.page ?? ''),
      page_label: String(b.pageLabel ?? ''),
      created_at: nowIso(),
      author_email: DEMO_AUTHOR,
    }
    wishes.unshift(row)
    return row
  }
  return null
}

/**
 * An arrival candidate that is an ORDER's own row says so, and names what was
 * ordered (text only), so the question reads "is it this order?" — not "is it a
 * delivery note waiting for an invoice?". The server must answer the same (step ג).
 */
function candidateExtra(n: Row): Row {
  const owner = (demoTables.orders ?? []).find(o => String(o.delivery_note_id ?? '') === String(n.id) && !o.cancelled_at)
  return {
    stage: n.stage ?? null,
    order_description: owner && (n.intake_source === 'order' || n.stage === 'awaiting_goods') ? String(owner.description ?? '') : null,
  }
}

/** One arrival, one place: status, date, the customer's forward step, and the riders. */
function markOrderArrivedRow(order: Row) {
  order.status = 'order_arrived'
  order.arrived_at = nowIso()
  // The one automatic step, and only forward.
  if (order.customer_name && ['customer_waiting', 'customer_ordered', null, undefined]
      .includes(order.customer_status as string | null)) {
    order.customer_status = 'customer_arrived'
  }
  carryArrival(order)
}

/** A carrying order arrived: the customer orders riding on it arrived too. */
/** Back to "בדרך": status, date, and a customer the system moved to "הגיעה לחנות"
 *  goes back one step — only that automatic step, never what a person set. */
function unarriveOrderRow(order: Row) {
  order.status = 'order_waiting'
  order.arrived_at = null
  if (order.customer_name && order.customer_status === 'customer_arrived') order.customer_status = 'customer_ordered'
}

function carryArrival(order: Row) {
  for (const o of demoTables.orders ?? []) {
    if (o.carried_by === order.id && ['customer_waiting', 'customer_ordered', null, undefined]
        .includes(o.customer_status as string | null)) {
      o.customer_status = 'customer_arrived'
      o.status = 'order_arrived'
      o.arrived_at = order.arrived_at ?? null
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// The 31.10 round: ✓ marks, note threads, editing a customer order, the manual
// "תואם", and the matching links. Each is a gesture whose whole point is that it
// sticks, so each is applied — in memory, like everything else here.
// ─────────────────────────────────────────────────────────────────────────────

// Long enough for a real note, short enough that a paste of a whole e-mail is
// refused rather than stored — the same cap the server applies.
export const RECORD_NOTE_MAX = 2000

function matchingStart(): string | null {
  const row = (demoTables.app_settings ?? []).find(r => r.key === MATCHING_START_KEY)
  const v = row?.value ? String(row.value) : ''
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null
}

/** record_type → demo table, as RECORD_TABLE in hadas-api. */
const DEMO_RECORD_TABLE: Record<string, string> = {
  invoice: 'invoices', delivery_note: 'delivery_notes', payment: 'payments',
  return: 'returns', order: 'orders', statement: 'vendor_statements',
}

function applyMatchingWrite(method: string, path: string, b: Row): Row | null {
  if (method === 'PUT' && path === '/ledger-marks') {
    const marks = demoTables.ledger_marks
    if (!marks) return null
    const supplierId = String(b.supplierId ?? ''), rowId = String(b.rowId ?? '')
    if (!supplierId || !rowId) return null
    const i = marks.findIndex(m => m.supplier_id === supplierId && m.row_id === rowId)
    if (b.marked && i < 0) marks.push({ supplier_id: supplierId, row_id: rowId, marked_at: nowIso(), marked_by: demoAuthor().email })
    if (!b.marked && i >= 0) marks.splice(i, 1)
    return { success: true }
  }

  if (method === 'POST' && path === '/record-notes') {
    const notes = demoTables.record_notes
    if (!notes) return null
    const body = String(b.body ?? '').trim().slice(0, RECORD_NOTE_MAX)
    if (!body || !b.recordType || !b.recordId) return null
    // Same rule as hadas-api's createRecordNote: EVERY record type, for both
    // roles (owner, 25.11 — payments and statements included), and the supplier
    // is read off the record itself, never taken from the body. The answer is
    // the note row only — no column of the record, so no figure, reaches it.
    const table = DEMO_RECORD_TABLE[String(b.recordType)]
    if (!table) return null
    const rec = find(table, String(b.recordId))
    if (!rec) return null
    const row: Row = {
      id: `rn_${Date.now()}`,
      supplier_id: rec.supplier_id ? String(rec.supplier_id) : null,
      record_type: String(b.recordType),
      record_id: String(b.recordId),
      body,
      author_email: demoAuthor().email,
      author_name: demoAuthor().name,
      created_at: nowIso(),
    }
    notes.push(row)
    return row
  }

  // Editing a customer order: the words on it, never its stage or its money.
  const ordEdit = path.match(/^\/orders\/([^/]+)$/)
  if (method === 'PUT' && ordEdit) {
    const o = find('orders', ordEdit[1])
    if (!o) return null
    if (typeof b.description === 'string' && b.description.trim()) o.description = b.description.trim()
    if (typeof b.customerName === 'string') o.customer_name = b.customerName.trim() || o.customer_name
    if (typeof b.customerPhone === 'string') o.customer_phone = b.customerPhone.trim()
    if (typeof b.expectedDate === 'string') o.expected_date = b.expectedDate || null
    o.updated_at = nowIso()
    return o
  }

  if (method === 'PUT' && path === '/statement-checks') {
    const checks = demoTables.statement_checks
    if (!checks) return null
    const status = b.status === 'mismatch' ? 'mismatch' : b.status === 'match' ? 'match' : null
    if (!status || !b.supplierId) return null
    const row: Row = { supplier_id: String(b.supplierId), status, checked_at: nowIso(), checked_by: demoAuthor().email }
    checks.push(row)
    return row
  }

  if (method === 'POST' && path === '/invoice-payments') {
    const links = demoTables.invoice_payments
    if (!links || !b.invoiceId) return null
    const pay = b.paymentId ? find('payments', String(b.paymentId)) : undefined
    if (b.paymentId && !pay) return null
    const paidDate = String(b.paidDate || pay?.payment_date || '').slice(0, 10)
    if (!paidDate) return null
    const row: Row = { invoice_id: String(b.invoiceId), payment_id: pay ? String(pay.id) : null, paid_date: paidDate, matched_by: 'manual', matched_at: nowIso() }
    // One date-only mark per invoice; a payment once per invoice.
    const same = (l: Row) => l.invoice_id === row.invoice_id && (l.payment_id ?? null) === row.payment_id
    const at = links.findIndex(same)
    if (at >= 0) links[at] = row; else links.push(row)
    return row
  }
  const ipDel = path.match(/^\/invoice-payments\/([^/]+)\/([^/]+)$/)
  if (method === 'DELETE' && ipDel) {
    const links = demoTables.invoice_payments
    if (!links) return null
    const payId = ipDel[2] === 'none' ? null : ipDel[2]
    const i = links.findIndex(l => l.invoice_id === ipDel[1] && (l.payment_id ?? null) === payId)
    // Undoing a payment↔invoice pair — hers or the job's — is a decision:
    // remember it, so next week's run does not quietly make it again (17.11).
    if (i >= 0 && payId) {
      const rej = demoTables.invoice_payment_rejects
      if (rej && !rej.some(r => r.invoice_id === ipDel[1] && r.payment_id === payId))
        rej.push({ invoice_id: ipDel[1], payment_id: payId, rejected_at: nowIso(), rejected_by: demoAuthor().email })
    }
    if (i >= 0) links.splice(i, 1)
    return { success: true }
  }

  // Attach a credit note to a return by hand (the ambiguous case). Mirrors
  // hadas-api: a return answered by another credit is refused, and the credit's
  // open ambiguity alert is resolved.
  const retCredit = path.match(/^\/returns\/([^/]+)\/credit$/)
  if (method === 'PUT' && retCredit) {
    const r = find('returns', retCredit[1])
    const credit = b.invoiceId ? find('invoices', String(b.invoiceId)) : undefined
    if (!r || !credit) return null
    // Thrown, not `null`: null reads as "not a demo route" and api.ts would
    // answer success. hadas-api answers 409 here.
    if (r.credit_invoice_id && r.credit_invoice_id !== credit.id) throw new Error('לחזרה כבר משויך זיכוי אחר')
    if ((demoTables.returns ?? []).some(x => x !== r && x.credit_invoice_id === credit.id)) throw new Error('הזיכוי כבר משויך לחזרה אחרת')
    Object.assign(r, {
      credit_invoice_id: credit.id,
      supplier_credit_note_number: credit.invoice_number,
      supplier_credit_note_date: credit.invoice_date,
      supplier_credit_note_amount: Math.abs(Number(credit.total_amount)),
      status: RETURN_CREDITED_STATUS, matched_by: 'manual',
    })
    for (const a of demoTables.alerts ?? []) {
      if (a.type === AMBIGUOUS_CREDIT_ALERT && (a.payload as Row | undefined)?.invoiceId === credit.id && a.status !== 'resolved')
        Object.assign(a, { status: 'resolved', resolved_at: nowIso() })
    }
    return r
  }

  // One run of the matching job, on demand — what the weekly cron and the ingest
  // hooks do in production.
  if (method === 'POST' && path === '/matching/run') {
    const start = matchingStart()
    if (!start) return { linked: 0, reason: 'no_start_date' }
    const now = nowIso()
    const invoices = demoTables.invoices ?? []
    // Payments: the weekly job is back (17.11) — unique pairs only, never a pair
    // she undid, and only while the switch in Settings → התאמות is on.
    const settings = demoTables.app_settings ?? []
    const payAuto = settings.find(r => r.key === PAY_AUTO_KEY)?.value !== 'off'
    const ipl = demoTables.invoice_payments ?? []
    const pay = payAuto
      ? autoMatchPayments({
          payments: demoTables.payments ?? [], invoices, links: ipl as unknown as InvoicePaymentLink[],
          rejects: (demoTables.invoice_payment_rejects ?? []) as unknown as PaymentReject[], startDate: start, now,
        }).add
      : []
    for (const l of pay) ipl.push(l as unknown as Row)
    const dnl = demoTables.delivery_note_invoices ?? []
    const dn = matchDeliveries({ notes: demoTables.delivery_notes ?? [], invoices, links: dnl as unknown as DnLink[], startDate: start, now })
    // "התאמה אוטומטית מוחלטת" approves at link time; the default waits for her.
    const absolute = (demoTables.app_settings ?? []).find(r => r.key === DN_MATCH_MODE_KEY)?.value === 'auto'
    for (const l of dn.add) {
      dnl.push({ ...l, approved_at: absolute ? now : null, approved_by: absolute ? 'אוטומטי' : null } as Row)
      const note = find('delivery_notes', l.delivery_note_id)
      if (note) note.invoice_id = l.invoice_id
    }
    let credits = 0
    const returns = demoTables.returns ?? []
    const alerts = (demoTables.alerts ??= [])
    // Same as hadas-api: an OPEN ambiguity alert skips the credit (her pick is
    // pending); ANY ambiguity alert means it is never raised a second time.
    const ambiguityOf = (id: unknown) => alerts.filter(a => a.type === AMBIGUOUS_CREDIT_ALERT && (a.payload as Row | undefined)?.invoiceId === id)
    for (const c of invoices.filter(i => Number(i.total_amount) < 0 && String(i.invoice_date ?? '') >= start)) {
      if (returns.some(r => r.credit_invoice_id === c.id)) continue
      const raised = ambiguityOf(c.id)
      if (raised.some(a => a.status !== 'resolved')) continue
      const where = returnForCredit(c, returns)
      if ('ambiguous' in where) {
        if (raised.length) continue
        const al = ambiguousCreditAlert(c, where.ambiguous, String(find('suppliers', String(c.supplier_id))?.name ?? ''))
        alerts.unshift({ id: `al_amb_${c.id}`, ...al, status: 'unread', resolved: false, created_at: now })
        continue
      }
      const fields = { credit_invoice_id: c.id, supplier_credit_note_number: c.invoice_number, supplier_credit_note_date: c.invoice_date, supplier_credit_note_amount: Math.abs(Number(c.total_amount)), status: RETURN_CREDITED_STATUS }
      if ('attachTo' in where) Object.assign(where.attachTo, fields, { matched_by: 'auto' })
      else returns.unshift({ id: `ret_${c.id}`, supplier_id: c.supplier_id, date: c.invoice_date, amount: Math.abs(Number(c.total_amount)), reason: 'נפתח מחשבונית זיכוי', opened_by_credit: true, created_by: 'מהמייל', ...fields })
      credits++
    }
    const run = { at: now, payments: pay.length, deliveries: dn.add.length, credits }
    // app_settings is the one demo table whose writes are real (demoSettings).
    upsertSetting({ key: MATCHING_LAST_RUN_KEY, value: JSON.stringify(run), updated_at: now })
    demoTables.system_logs?.unshift({
      id: Date.now(), timestamp: now, source: 'matching', level: 'info', message: 'matching run', message_id: null,
      context: { action: `ריצת התאמות — ${pay.length} תשלומים, ${dn.add.length} תעודות, ${credits} זיכויים נסגרו`, doc_type: '—', intake: 'system', ok: true },
    })
    return { linked: pay.length + dn.add.length + credits, ...run }
  }
  return null
}


// ─────────────────────────────────────────────────────────────────────────────
// "הרץ עכשיו" of the monthly accountant task (05.11 §29). Active only in the
// demo (production shows "עדיין לא פעיל"), so this is the whole of its run: one
// line in the activity log, which is what the plan promised the run leaves
// behind — a button that says "sent" and leaves no trace teaches nothing.
// ─────────────────────────────────────────────────────────────────────────────
function applyMonthlyRunWrite(method: string, path: string, b: Row): Row | null {
  if (method !== 'POST' || path !== '/monthly-accountant/run') return null
  const logs = (demoTables.system_logs ??= [])
  const row: Row = {
    id: Date.now(),
    timestamp: nowIso(),
    source: 'hadas-api', level: 'info', message: 'monthly accountant run', message_id: null,
    context: {
      action: `נשלחו לרו״ח מסמכי החודש (הרצה ידנית, הדמיה) — ${String(b.email ?? '')}`,
      doc_type: '—', intake: 'manual', ok: true,
    },
  }
  logs.unshift(row)
  return row
}
// The records themselves: suppliers, invoices, payments, returns (06.11).
//
// These were left as no-ops to keep the walkthrough's story fixed — and the
// result was a demo that said "נשמר בהצלחה" and showed nothing: a return the
// employee opened never appeared on the card, a payment never reached the list.
// Testing the shop's procedures against it taught that the system loses what
// you type. So they are applied too, mirroring hadas-api's field mapping, and
// the story is protected differently: it lives in sessionStorage per tab and
// "איפוס הדמו" puts it back (see demoPersist.ts).
// ─────────────────────────────────────────────────────────────────────────────

/** hadas-api's invoiceToRow, camelCase half — the frontend's names for the columns. */
const INVOICE_CAMEL: Record<string, string> = {
  supplierId: 'supplier_id', supplier: 'supplier_name', invoiceDate: 'invoice_date',
  invoiceNumber: 'invoice_number', category: 'category', amountBeforeVat: 'amount_before_vat',
  vat: 'vat_amount', amount: 'total_amount', lineDetails: 'line_items', notes: 'notes',
  senderName: 'sender_name', senderEmail: 'email_sender', driveFileLink: 'drive_file_link',
  monthFolderLink: 'drive_folder_link', originalEmailLink: 'message_link',
  emailReceivedAt: 'received_at', decodeQuality: 'ai_confidence', status: 'status',
  isDuplicate: 'is_duplicate', hasError: 'has_error', isPartialReturn: 'partial_return',
}
const INVOICE_SNAKE = new Set(Object.values(INVOICE_CAMEL).concat(['invoice_type', 'external_link', 'transferred_at']))

function invoiceToRow(b: Row): Row {
  const row: Row = {}
  for (const [k, v] of Object.entries(b)) if (INVOICE_SNAKE.has(k) && v !== undefined) row[k] = v
  for (const [fe, col] of Object.entries(INVOICE_CAMEL)) if (b[fe] !== undefined) row[col] = b[fe]
  if (b.sentToAccountant !== undefined) row.transferred_at = b.sentToAccountant ? nowIso() : null
  if (row.supplier_id && !row.supplier_name) row.supplier_name = find('suppliers', String(row.supplier_id))?.name ?? ''
  return row
}

/** hadas-api's paymentToRow. */
function paymentToRow(b: Row): Row {
  const row: Row = {}
  const sid = b.supplier_id ? String(b.supplier_id)
    : b.supplier ? String((demoTables.suppliers ?? []).find(s => s.name === b.supplier)?.id ?? '') : ''
  if (sid) row.supplier_id = sid
  if (b.amount !== undefined) row.amount = b.amount
  if (b.type !== undefined) row.payment_type = b.type
  if (b.date !== undefined) row.payment_date = b.date
  if (b.ref !== undefined) row.reference = b.ref
  if (b.valueDate !== undefined) row.value_date = b.valueDate || null
  if (b.notes !== undefined) row.notes = b.notes
  if (b.status !== undefined) row.status = b.status
  return row
}

/** hadas-api's returnToRow. */
function returnToRow(b: Row): Row {
  const row: Row = {}
  if (b.supplierId !== undefined) row.supplier_id = b.supplierId
  if (b.dateIso !== undefined) row.date = b.dateIso
  if (b.amount !== undefined) row.amount = b.amount
  if (b.reason !== undefined) row.reason = b.reason
  if (b.detail !== undefined) row.detail = b.detail
  if (b.originalInvoiceId !== undefined) row.invoice_id = b.originalInvoiceId
  if (b.status !== undefined) row.status = b.status
  if (b.employeeId !== undefined) row.employee_id = b.employeeId || null
  return row
}

const SUPPLIER_FIELDS: Record<string, string> = {
  name: 'name', hp: 'hp', category: 'category', contact: 'contact', email: 'email', phone: 'phone',
  openingBalance: 'opening_balance', paymentArrangement: 'payment_arrangement',
  partialReturn: 'partial_return', notes: 'notes', active: 'active',
  needsDetails: 'needs_details', needs_details: 'needs_details',
}

const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '')
const squash = (v: unknown) => String(v ?? '').replace(/["'״׳\s.-]/g, '').replace(/בעמ$/, '')

function applyRecordWrite(method: string, path: string, b: Row): Row | null {
  // ── Suppliers ────────────────────────────────────────────────────────────
  if (method === 'POST' && path === '/suppliers') {
    const suppliers = demoTables.suppliers
    const name = String(b.name ?? '').trim()
    if (!suppliers || !name) return null
    if (!b.force) {
      // The server's dedup, simplified: same ח.פ, or the same name once
      // punctuation and "בע״מ" are set aside. Asked, never silent.
      const hp = digits(b.hp)
      const dup = (hp && suppliers.find(s => digits(s.hp) === hp))
        || suppliers.find(s => squash(s.name) === squash(name))
      if (dup) return { duplicate: true, existing: { id: dup.id, name: dup.name, hp: dup.hp } }
    }
    const row: Row = {
      id: `sup_${Date.now()}`, name, hp: b.hp ?? null, category: b.category ?? null,
      contact: b.contact ?? null, email: b.email ?? null, phone: b.phone ?? null,
      opening_balance: b.openingBalance ?? 0, payment_arrangement: b.paymentArrangement ?? false,
      partial_return: !!b.partialReturn, notes: b.notes ?? null,
      alt_names: Array.isArray(b.altNames ?? b.alt_names) ? (b.altNames ?? b.alt_names) : [],
      active: true, created_at: nowIso(),
    }
    suppliers.push(row)
    return { id: row.id }
  }
  const sup = path.match(/^\/suppliers\/([^/]+)$/)
  if (sup && method === 'PUT') {
    const row = find('suppliers', sup[1])
    if (!row) return null
    for (const [k, col] of Object.entries(SUPPLIER_FIELDS)) if (b[k] !== undefined) row[col] = b[k]
    const alt = b.altNames ?? b.alt_names
    if (Array.isArray(alt)) row.alt_names = alt.map(String).map(x => x.trim()).filter(x => x && x !== row.name)
    return { success: true }
  }

  // ── Invoices ─────────────────────────────────────────────────────────────
  if (method === 'POST' && path === '/invoices') {
    const invoices = demoTables.invoices
    if (!invoices) return null
    const row: Row = { id: `inv_${Date.now()}`, received_at: nowIso(), created_at: nowIso(), status: '', is_duplicate: false, has_error: false, ...invoiceToRow(b) }
    invoices.unshift(row)
    return { id: row.id }
  }
  const invApprove = path.match(/^\/invoices\/([^/]+)\/approve$/)
  if (method === 'PUT' && invApprove) {
    const row = find('invoices', invApprove[1])
    if (!row) return null
    row.awaiting_approval = false
    return { success: true }
  }
  const invStatus = path.match(/^\/invoices\/([^/]+)\/status$/)
  if (method === 'PUT' && invStatus) {
    const row = find('invoices', invStatus[1])
    if (!row || !b.status) return null
    row.status = b.status
    return { success: true }
  }
  const inv = path.match(/^\/invoices\/([^/]+)$/)
  if (inv && method === 'PUT') {
    const row = find('invoices', inv[1])
    if (!row) return null
    Object.assign(row, invoiceToRow(b))
    return { success: true }
  }
  if (inv && method === 'DELETE') {
    // The server removes the row, its file and the alerts about it. The demo has
    // no file; the row and everything that points at it go.
    const id = inv[1]
    const drop = (table: string, keep: (r: Row) => boolean) => {
      const t = demoTables[table]
      if (t) { const kept = t.filter(keep); t.length = 0; t.push(...kept) }
    }
    drop('invoices', r => String(r.id) !== id)
    drop('delivery_note_invoices', r => String(r.invoice_id) !== id)
    drop('invoice_payments', r => String(r.invoice_id) !== id)
    drop('alerts', r => {
      const p = (r.payload ?? {}) as Row
      return String(p.invoice_id ?? p.invoiceId ?? '') !== id
    })
    return { success: true }
  }

  // ── Payments ─────────────────────────────────────────────────────────────
  // The twin question is asked earlier (applyPipelineWrite); reaching here means
  // there was no twin, or she answered "רשמי בכל זאת".
  if (method === 'POST' && path === '/payments') {
    const payments = demoTables.payments
    if (!payments || !b.amount || !b.date) return null
    const row: Row = { id: `pay_${Date.now()}`, status: 'pending', bizbox_exported_at: null, created_at: nowIso(), ...paymentToRow(b) }
    payments.push(row)
    return { id: row.id }
  }
  const payCancel = path.match(/^\/payments\/([^/]+)\/cancel$/)
  if (method === 'PUT' && payCancel) {
    const row = find('payments', payCancel[1])
    if (!row) return null
    row.status = 'cancelled'; row.cancelled_at = nowIso()
    return { success: true }
  }
  const pay = path.match(/^\/payments\/([^/]+)$/)
  if (pay && method === 'PUT') {
    const row = find('payments', pay[1])
    if (!row) return null
    Object.assign(row, paymentToRow(b))
    return { success: true }
  }
  if (pay && method === 'DELETE') {
    const t = demoTables.payments
    const i = t ? t.findIndex(r => String(r.id) === pay[1]) : -1
    if (t && i >= 0) t.splice(i, 1)
    return { success: true }
  }

  // ── Returns ──────────────────────────────────────────────────────────────
  if (method === 'POST' && path === '/returns') {
    const returns = demoTables.returns
    if (!returns || !b.supplierId || !b.reason) return null
    const emp = b.employeeId ? find('employees', String(b.employeeId)) : undefined
    const row: Row = {
      id: `ret_${Date.now()}`, status: 'בטיפול', detail: '', invoice_id: null, employee_id: null,
      drive_file_link: '', supplier_credit_note_number: null, supplier_credit_note_date: null,
      supplier_credit_note_amount: null, created_at: nowIso(),
      ...returnToRow(b),
      amount: b.amount ?? 0,
      date: b.dateIso ?? todayIso(),
      created_by: String(emp?.name ?? demoAuthor().name),
    }
    returns.unshift(row)
    return { id: row.id }
  }
  const retStatus = path.match(/^\/returns\/([^/]+)\/status$/)
  if (method === 'PUT' && retStatus) {
    const row = find('returns', retStatus[1])
    if (!row || !b.status) return null
    row.status = b.status
    return { success: true }
  }
  const ret = path.match(/^\/returns\/([^/]+)$/)
  if (ret && method === 'PUT') {
    const row = find('returns', ret[1])
    if (!row) return null
    Object.assign(row, returnToRow(b))
    return { success: true }
  }

  return null
}

// ── Capture, in the demo ─────────────────────────────────────────────────────
//
// The camera's answer used to be a bare "נקלט בהצלחה" with nothing behind it —
// so the one flow the employee runs most often taught her that a photo vanishes.
// The demo has no model to read the photo, so the row it files says so: a
// placeholder number and no figures, exactly what a hand would have to complete.
// The image itself is NOT kept — a photo is megabytes, and the session store
// that carries the demo across a role switch holds a few.

export function demoCapture(input: { docType: string; supplierId?: string; deliveryNoteId?: string; capturedBy?: string }): Row {
  const stamp = nowIso()
  const today = todayIso()
  const n = String(Date.now()).slice(-4)
  const docUrl = String((demoTables.invoices ?? []).find(i => i.storage_url)?.storage_url ?? '')
  const by = demoAuthor().name

  // Into an existing delivery row (the goods page's "צילום תעודת המשלוח").
  if (input.deliveryNoteId) {
    const note = find('delivery_notes', input.deliveryNoteId)
    if (note) {
      if (!note.note_number) note.note_number = `צילום-${n}`
      note.storage_url = note.storage_url || docUrl
      return { ok: true, outcome: 'attached', docType: input.docType, captureId: `demo-${n}`, deliveryNoteId: note.id }
    }
  }

  // Which supplier: the card it was taken from, else the newest invoice's —
  // the demo cannot read a name off the photo.
  const sid = input.supplierId
    || String((demoTables.invoices ?? []).slice().sort((a, b) => String(b.invoice_date ?? '').localeCompare(String(a.invoice_date ?? '')))[0]?.supplier_id ?? '')
  const supplierName = String(find('suppliers', sid)?.name ?? '')

  if (input.docType === 'delivery_note') {
    const row: Row = {
      id: `dn_${Date.now()}`, supplier_id: sid, supplier_name: supplierName, date: today,
      amount: null, status: 'pending', invoice_id: null, drive_file_link: null, storage_url: docUrl,
      note_number: `צילום-${n}`, stage: 'awaiting_invoice', intake_source: 'photo',
      captured_by: by, created_at: stamp, line_items: '',
    }
    demoTables.delivery_notes?.unshift(row)
    return { ok: true, outcome: 'created', docType: 'delivery_note', captureId: `demo-${n}`, deliveryNoteId: row.id, noteNumber: row.note_number, supplierName }
  }
  if (input.docType === 'statement') {
    const row: Row = {
      id: `stmt_${Date.now()}`, supplier_id: sid, month: today.slice(0, 7), our_balance: 0,
      vendor_balance: 0, diff: 0, status: 'pending', uploaded_at: stamp, storage_url: docUrl,
    }
    demoTables.vendor_statements?.unshift(row)
    return { ok: true, outcome: 'created', docType: 'statement', captureId: `demo-${n}`, supplierName }
  }
  // Invoice — and a photographed credit note, which production now files the
  // same way (a negative invoice, 25.11.2026). No amounts: nothing read them, and
  // a figure the demo made up would be read as one the system extracted. With no
  // amount there is nothing to match a return by, exactly as in ingest.
  const isCredit = input.docType === 'return_doc'
  const row: Row = {
    id: `inv_${Date.now()}`, invoice_number: `צילום-${n}`, invoice_date: today, received_at: stamp,
    created_at: stamp, total_amount: 0, amount_before_vat: 0, vat_amount: 0,
    supplier_id: sid, supplier_name: supplierName, category: '', status: '', is_duplicate: false,
    has_error: false, awaiting_approval: false, ledger_approved_at: null, notes: '',
    storage_url: docUrl, drive_file_link: docUrl, sender_name: by, email_sender: '',
    ai_confidence: 'low',
    ...(isCredit ? { invoice_type: 'זיכוי' } : {}),
  }
  demoTables.invoices?.unshift(row)
  return { ok: true, outcome: 'created', docType: isCredit ? 'return_doc' : 'invoice', captureId: `demo-${n}`, invoiceId: row.id, invoiceNumber: row.invoice_number, supplierName }
}
