import { api } from './api'
import { demoTables } from '../data/demoData'
import { nowIso, todayIso } from './clock'
import { persistDemoTables } from './demoPersist'
import { RETURN_AWAITING_STATUS, RETURN_REJECTED_STATUS } from './matching'
import type { ApiEndpoint, ExampleCtx } from './apiCatalog'
import { paidState, type InvoicePaymentLink } from './matching'

// ── "נסו עכשיו" — the documented API, run against the demo's data ──────────
//
// DEMO ONLY (the screen shows the button only under DEMO_MODE). Every call goes
// through the same `api` wrapper the screens use, so a payment added here is in
// Payments, in the ledger and on the home screen a second later — the demo
// shows what an integration would do, not a mock answer.
//
// It is also the plainest statement of the step ג mapping: public camelCase in,
// the existing hadas-api route and body out, and the same validation, 404, 405
// and 409 answers the server will give.

type Row = Record<string, unknown>
export interface PlayResult { status: number; body: unknown }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const s = (v: unknown) => (v === undefined || v === null ? '' : String(v))
const table = (t: string): Row[] => demoTables[t] ?? []
const byId = (t: string, id: string) => table(t).find(r => s(r.id) === id)

export function exampleCtx(): ExampleCtx {
  const sup = table('suppliers').find(r => r.active !== false) ?? table('suppliers')[0]
  const order = table('orders').find(o => !o.cancelled_at && o.status === 'order_waiting' && o.customer_name)
    ?? table('orders').find(o => !o.cancelled_at) ?? table('orders')[0]
  const pay = table('payments').find(p => p.status !== 'cancelled') ?? table('payments')[0]
  return {
    supplierId: s(sup?.id) || 'sup_123',
    supplierName: s(sup?.name) || 'שם הספק',
    orderId: s(order?.id) || 'ord_123',
    paymentId: s(pay?.id) || 'pay_123',
    invoiceId: s(table('invoices')[0]?.id) || 'inv_123',
    deliveryNoteId: s(table('delivery_notes')[0]?.id) || 'dn_123',
    returnId: s(table('returns')[0]?.id) || 'ret_123',
    today: todayIso(),
  }
}

/** Placeholders for production, where the page documents and runs nothing. */
export const PLACEHOLDER_CTX: ExampleCtx = {
  supplierId: 'sup_123', supplierName: 'שם הספק', orderId: 'ord_123', paymentId: 'pay_123',
  invoiceId: 'inv_123', deliveryNoteId: 'dn_123', returnId: 'ret_123', today: '2026-11-09',
}

function bad(field: string, msg: string): PlayResult {
  return { status: 400, body: { error: msg, field } }
}

/** Required fields, dates and numbers — before anything is written. */
function validate(ep: ApiEndpoint, b: Row): PlayResult | null {
  for (const f of ep.fields ?? []) {
    const v = b[f.name]
    if (f.required === true && (v === undefined || v === null || v === '')) return bad(f.name, `השדה ${f.name} חובה`)
    if (v === undefined || v === null || v === '') continue
    if (f.type === 'תאריך' && !DATE_RE.test(s(v))) return bad(f.name, `${f.name}: תאריך בפורמט YYYY-MM-DD`)
    if (f.type === 'מספר' && (typeof v !== 'number' || !isFinite(v))) return bad(f.name, `${f.name}: מספר, בלי מרכאות`)
    if (f.type === 'כן/לא' && typeof v !== 'boolean') return bad(f.name, `${f.name}: true או false`)
  }
  if ((ep.fields ?? []).some(f => f.required === 'supplier') && !b.supplierId && !b.hp && !b.supplierName)
    return bad('supplierId', 'צריך לציין ספק: supplierId, hp או supplierName')
  return null
}

/** id → ח.פ → name; an unknown name is created flagged "חסרים פרטים". */
async function resolveSupplier(b: Row): Promise<{ id: string; name: string } | PlayResult> {
  if (b.supplierId) {
    const r = byId('suppliers', s(b.supplierId))
    return r ? { id: s(r.id), name: s(r.name) } : { status: 404, body: { error: 'ספק לא נמצא', supplierId: b.supplierId } }
  }
  if (b.hp) {
    const r = table('suppliers').find(x => s(x.hp) === s(b.hp))
    if (r) return { id: s(r.id), name: s(r.name) }
    if (!b.supplierName) return { status: 404, body: { error: 'אין ספק עם הח.פ הזה — שלחו גם supplierName כדי ליצור אותו' } }
  }
  const name = s(b.supplierName).trim()
  const hit = table('suppliers').find(x => s(x.name) === name || (Array.isArray(x.alt_names) && x.alt_names.includes(name)))
  if (hit) return { id: s(hit.id), name: s(hit.name) }
  const created = await api.post('/suppliers', { name, hp: b.hp ?? '', needs_details: true, force: true }) as Row
  return { id: s(created.id), name }
}

const isRes = (x: unknown): x is PlayResult => !!x && typeof x === 'object' && 'status' in x

function pick(b: Row, keys: string[]): Row {
  const out: Row = {}
  for (const k of keys) if (b[k] !== undefined) out[k] = b[k]
  return out
}

function log(ep: ApiEndpoint, path: string) {
  const logs = (demoTables.system_logs ??= [])
  logs.unshift({
    id: Date.now(), timestamp: nowIso(), source: 'api', level: 'info',
    message: `API · ${ep.title}`, message_id: null,
    context: { method: ep.method, path, key: 'נסו עכשיו (דמו)' },
  })
  persistDemoTables()
}

// ── Reads: the public shape, from the demo's tables ──────────────────────────
function read(ep: ApiEndpoint, q: URLSearchParams): PlayResult {
  // A filter the route does not know is an error, never a silent full list
  // (owner, 28.11 NEW-02: "ניסיתי לחפש ספק והוא החזיר את כל רשימת הספקים").
  const known = new Set((ep.query ?? []).map(f => f.name))
  const unknown = [...q.keys()].filter(k => !known.has(k))
  if (unknown.length) return { status: 400, body: {
    error: `פרמטר לא מוכר: ${unknown.join(', ')}`, allowed: [...known],
  } }
  // A filter typed INTO a value (NEW-02, 30.11): the box opens as "q=טקסטיל",
  // so replacing the word gives "q=name=חוטי" — a search for the literal text
  // "name=חוטי", which answered an empty list. A value that starts with
  // "<word>=" is a parameter put in the wrong place; say so.
  for (const [k, v] of q) {
    const nested = /^([A-Za-z_]+)=/.exec(v)
    if (nested) return { status: 400, body: {
      error: known.has(nested[1])
        ? `"${k}=${v}" — נראה ששני פרמטרים התחברו. כתבו ${nested[1]}=... במקום ${k}=${nested[1]}=...`
        : `פרמטר לא מוכר: ${nested[1]} (נכתב בתוך ${k}=)`,
      allowed: [...known],
    } }
  }
  const sup = q.get('supplierId')
  const from = q.get('from'); const to = q.get('to')
  const inRange = (d: unknown) => (!from || s(d) >= from) && (!to || s(d).slice(0, 10) <= to)
  switch (ep.id) {
    case 'suppliers.list': {
      const term = (q.get('q') ?? '').trim().toLowerCase()
      if (term.length < 2) return bad('q', 'צריך לשלוח שם ספק ב-q, לפחות שתי אותיות')
      // Same answers as the server (hadas-api/v1.ts): one match, or 409 with the options.
      const hits = table('suppliers')
        .filter(r => r.active !== false && [r.name, ...(Array.isArray(r.alt_names) ? r.alt_names : [])].some(n => s(n).toLowerCase().includes(term)))
        .map(r => ({ id: r.id, name: r.name, hp: r.hp ?? null }))
      if (hits.length === 0) return { status: 404, body: { error: 'לא נמצא ספק בשם הזה' } }
      if (hits.length === 1) return { status: 200, body: hits[0] }
      return { status: 409, body: { error: 'נמצאו כמה ספקים מתאימים. צריך לבחור אחד ולשלוח את ה-id שלו', options: hits.slice(0, 20), total: hits.length } }
    }
    case 'orders.list': {
      const st = q.get('status')
      const state = (o: Row) => (o.cancelled_at ? 'cancelled' : o.status === 'order_waiting' ? 'open' : 'arrived')
      return { status: 200, body: table('orders')
        .filter(o => (!sup || s(o.supplier_id) === sup) && (!st || state(o) === st))
        .map(o => ({ id: o.id, supplierId: o.supplier_id, supplierName: o.supplier_name, description: o.description, date: o.date,
          expectedDate: o.expected_date ?? null, status: state(o), customerName: o.customer_name ?? null,
          customerStatus: o.customer_status ? s(o.customer_status).replace(/^customer_/, '') : null })) }
    }
    case 'payments.list':
      return { status: 200, body: table('payments')
        .filter(p => (!sup || s(p.supplier_id) === sup) && inRange(p.payment_date))
        .map(p => ({ id: p.id, supplierId: p.supplier_id, amount: p.amount, date: p.payment_date, valueDate: p.value_date ?? p.payment_date,
          type: p.payment_type ?? null, reference: p.reference ?? null, notes: p.notes ?? null, cancelled: p.status === 'cancelled' })) }
    case 'invoices.list': {
      // Paid comes from the paid mark (invoice_payments), the same rule as the
      // שולם column — never from transferred_at, which was "הועבר לרו״ח".
      const links = table('invoice_payments') as unknown as InvoicePaymentLink[]
      return { status: 200, body: table('invoices')
        .filter(i => (!sup || s(i.supplier_id) === sup) && inRange(i.invoice_date))
        .map(i => {
          const total = Number(i.total_amount ?? 0)
          return { id: i.id, supplierId: i.supplier_id, invoiceNumber: i.invoice_number, invoiceDate: i.invoice_date,
            amount: Math.abs(total), amountBeforeVat: i.amount_before_vat == null ? null : Math.abs(Number(i.amount_before_vat)),
            vat: i.vat_amount == null ? null : Math.abs(Number(i.vat_amount)), type: total < 0 ? 'credit' : 'invoice', paid: paidState(i, links, null).kind === 'paid' }
        }) }
    }
  }
  return { status: 404, body: { error: 'Not Found' } }
}

const CUSTOMER = ['waiting', 'ordered', 'arrived', 'notified', 'delivered']

export async function runPlayground(ep: ApiEndpoint, id: string, query: string, body: Row): Promise<PlayResult> {
  try {
    if (ep.method === 'DELETE') return { status: 405, body: { error: 'מחיקה אינה אפשרית דרך ה-API' } }
    // Forgiving about the box: a leading "?" is dropped, and a bare word with no
    // "=" is the search itself (q=...) on the one route that has a search.
    const qs = query.replace(/^\?/, '')
    if (ep.method === 'GET') return read(ep, new URLSearchParams(
      qs && !qs.includes('=') && ep.query?.some(f => f.name === 'q') ? `q=${encodeURIComponent(qs)}` : qs))

    const invalid = validate(ep, body)
    if (invalid) return invalid
    const need = (t: string): PlayResult | null => (byId(t, id) ? null : { status: 404, body: { error: 'לא נמצא', id } })
    const path = ep.path.replace('{id}', id)
    let out: unknown

    switch (ep.id) {
      case 'suppliers.create': {
        const dup = table('suppliers').find(r => (body.hp && s(r.hp) === s(body.hp)) || s(r.name) === s(body.name).trim())
        if (dup) return { status: 409, body: { error: 'הספק כבר קיים', existing: { id: dup.id, name: dup.name, hp: dup.hp ?? null } } }
        out = await api.post('/suppliers', { ...pick(body, ['name', 'hp', 'category', 'contact', 'email', 'phone', 'notes']), force: true })
        break
      }
      case 'suppliers.update': {
        const nf = need('suppliers'); if (nf) return nf
        out = await api.put(`/suppliers/${id}`, pick(body, ['name', 'hp', 'category', 'contact', 'email', 'phone', 'notes', 'active']))
        break
      }
      case 'orders.create': {
        const sp = await resolveSupplier(body); if (isRes(sp)) return sp
        const made = await api.post('/orders', {
          supplier_id: sp.id, supplier_name: sp.name, description: body.description,
          expected_date: body.expectedDate ?? null, customer_name: body.customerName ?? null, customer_phone: body.customerPhone ?? null,
          intake_source: 'api', api_key_name: 'נסו עכשיו (דמו)',
        }) as Row
        out = { id: made.id, supplierName: sp.name }
        break
      }
      case 'orders.update': {
        const nf = need('orders'); if (nf) return nf
        const o = byId('orders', id)!
        out = await api.put(`/orders/${id}`, {
          description: body.description ?? o.description, customerName: body.customerName ?? o.customer_name ?? '',
          customerPhone: body.customerPhone ?? o.customer_phone ?? '', expectedDate: body.expectedDate ?? o.expected_date ?? '',
        })
        break
      }
      case 'orders.arrived': {
        const nf = need('orders'); if (nf) return nf
        out = await api.put(`/orders/${id}/arrived`, { force_new: true })
        break
      }
      case 'orders.customerStatus': {
        const nf = need('orders'); if (nf) return nf
        if (!CUSTOMER.includes(s(body.customerStatus))) return bad('customerStatus', `customerStatus: ${CUSTOMER.join(' · ')}`)
        if (!byId('orders', id)!.customer_name) return { status: 409, body: { error: 'זו הזמנת מלאי — אין בה לקוחה' } }
        out = await api.put(`/orders/${id}/customer-status`, { customer_status: `customer_${s(body.customerStatus)}` })
        break
      }
      case 'orders.cancel':
      case 'orders.uncancel': {
        const nf = need('orders'); if (nf) return nf
        out = await api.put(path.replace(/^\/v1/, ''), pick(body, ['reason']))
        break
      }
      case 'payments.create': {
        const sp = await resolveSupplier(body); if (isRes(sp)) return sp
        const res = await api.post('/payments', {
          supplier_id: sp.id, amount: body.amount, date: body.date, valueDate: body.valueDate, type: body.type,
          ref: body.reference, notes: body.notes, force: body.force === true,
        }) as Row
        if (res?.needsChoice) return { status: 409, body: { error: 'כבר קיים תשלום זהה — לשליחה בכל זאת: force: true', duplicate: res.duplicate } }
        out = res
        break
      }
      case 'payments.update': {
        const nf = need('payments'); if (nf) return nf
        out = await api.put(`/payments/${id}`, { ...pick(body, ['amount', 'date', 'valueDate', 'type', 'notes']), ...(body.reference !== undefined ? { ref: body.reference } : {}) })
        break
      }
      case 'payments.cancel': {
        const nf = need('payments'); if (nf) return nf
        out = await api.put(`/payments/${id}/cancel`, {})
        break
      }
      case 'invoices.create': {
        const sp = await resolveSupplier(body); if (isRes(sp)) return sp
        const sign = body.type === 'credit' ? -1 : 1
        const neg = (v: unknown) => (typeof v === 'number' ? sign * Math.abs(v) : undefined)
        out = await api.post('/invoices', {
          supplierId: sp.id, supplier: sp.name, invoiceNumber: body.invoiceNumber, invoiceDate: body.invoiceDate,
          amount: neg(body.amount), amountBeforeVat: neg(body.amountBeforeVat), vat: neg(body.vat),
          category: body.category, notes: body.notes,
        })
        break
      }
      case 'invoices.update': {
        const nf = need('invoices'); if (nf) return nf
        // A credit stays a credit: the sign follows the stored row, never the caller.
        const sign = Number(byId('invoices', id)!.total_amount ?? 0) < 0 ? -1 : 1
        const neg = (v: unknown) => (typeof v === 'number' ? sign * Math.abs(v) : undefined)
        out = await api.put(`/invoices/${id}`, {
          ...pick(body, ['invoiceNumber', 'invoiceDate', 'category', 'notes']),
          amount: neg(body.amount), amountBeforeVat: neg(body.amountBeforeVat), vat: neg(body.vat),
        })
        break
      }
      case 'deliveryNotes.create': {
        const sp = await resolveSupplier(body); if (isRes(sp)) return sp
        out = await api.post('/delivery-notes', {
          supplier_id: sp.id, supplier_name: sp.name, note_number: body.noteNumber ?? '', date: body.date ?? todayIso(),
          amount: body.amount ?? null, line_items: body.items ?? '', intake_source: 'api', force_new: true,
        })
        break
      }
      case 'deliveryNotes.update': {
        const nf = need('delivery_notes'); if (nf) return nf
        out = await api.put(`/delivery-notes/${id}`, pick(body, ['noteNumber', 'date', 'notes']))
        break
      }
      case 'returns.create': {
        if (!byId('suppliers', s(body.supplierId))) return { status: 404, body: { error: 'ספק לא נמצא' } }
        out = await api.post('/returns', {
          supplierId: body.supplierId, reason: body.reason, detail: body.detail ?? '',
          dateIso: body.date ?? todayIso(), ...(body.invoiceId ? { originalInvoiceId: body.invoiceId } : {}),
        })
        break
      }
      case 'returns.update': {
        const nf = need('returns'); if (nf) return nf
        // זוכתה comes only from a credit note; by hand a return is rejected or un-rejected.
        const statuses = [RETURN_REJECTED_STATUS, RETURN_AWAITING_STATUS]
        if (body.status !== undefined && !statuses.includes(s(body.status))) return bad('status', `status: ${statuses.join(' · ')}`)
        if (body.reason !== undefined || body.detail !== undefined) out = await api.put(`/returns/${id}`, pick(body, ['reason', 'detail']))
        if (body.status !== undefined) out = await api.put(`/returns/${id}/status`, { status: body.status })
        break
      }
      case 'notes.create': {
        if (!byId('suppliers', s(body.supplierId))) return { status: 404, body: { error: 'ספק לא נמצא' } }
        out = await api.post('/supplier-notes', { supplierId: body.supplierId, body: body.body })
        break
      }
      default:
        return { status: 404, body: { error: 'Not Found' } }
    }

    log(ep, path)
    const o = (out ?? {}) as Row
    return ep.method === 'POST' ? { status: 201, body: { id: o.id ?? null, ...(o.supplierName ? { supplierName: o.supplierName } : {}) } } : { status: 200, body: { success: true } }
  } catch (e) {
    return { status: 500, body: { error: e instanceof Error ? e.message : String(e) } }
  }
}
