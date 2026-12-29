import { supabase } from './supabase'

/** What an alert knows about its invoice when it does not carry the row's id. */
export interface InvoiceHint { invoiceNumber?: string; total?: number }

export function invoiceHint(payload: Record<string, unknown>): InvoiceHint {
  const x = (payload.extracted ?? {}) as Record<string, unknown>
  const total = Number(x.total_amount ?? payload.totalAmount ?? NaN)
  return {
    invoiceNumber: String(x.invoice_number ?? payload.invoiceNumber ?? '').trim() || undefined,
    total: Number.isFinite(total) ? total : undefined,
  }
}

type Row = { id: string; invoice_number: string | null; total_amount: number | string | null }

const sameTotal = (r: Row, t: number | undefined) =>
  t !== undefined && Math.abs(Number(r.total_amount ?? 0) - t) < 0.01

/** One email can carry several invoices: the one with the alert's number, then the
 *  one with its total, and only then the first. */
export function pickInvoice(rows: Row[], hint: InvoiceHint): string | null {
  const byNumber = hint.invoiceNumber
    ? rows.filter(r => (r.invoice_number ?? '').trim() === hint.invoiceNumber) : []
  const pool = byNumber.length > 0 ? byNumber : rows
  return (pool.find(r => sameTotal(r, hint.total)) ?? pool[0])?.id ?? null
}

/**
 * The invoice an alert is about, from its email id. A photo of an invoice already
 * on file wrote no row of its own, so with nothing under the message id it looks
 * for that row: same number AND same total, and only when exactly one fits — a
 * number alone repeats across suppliers.
 */
export async function findAlertInvoice(msgId: string, hint: InvoiceHint = {}): Promise<string | null> {
  const cols = 'id, invoice_number, total_amount'
  const { data, error } = await supabase.from('invoices_v').select(cols)
    .eq('gmail_message_id', msgId).order('created_at').limit(50)
  if (error) console.error('[alert→invoice] supabase error:', error)
  const own = pickInvoice((data ?? []) as Row[], hint)
  if (own || error || !hint.invoiceNumber || hint.total === undefined) return own
  const { data: others, error: err2 } = await supabase.from('invoices_v').select(cols)
    .eq('invoice_number', hint.invoiceNumber).limit(50)
  if (err2) console.error('[alert→invoice] supabase error:', err2)
  const fit = ((others ?? []) as Row[]).filter(r => sameTotal(r, hint.total))
  return fit.length === 1 ? fit[0].id : null
}

const text = (v: unknown) => String(v ?? '').trim()

/** The delivery note an alert is about: by id, else by the email it came in —
 *  the one carrying the alert's number, or the only one there is. */
export async function findAlertNote(p: Record<string, unknown>): Promise<string | null> {
  const ids = [p.deliveryNoteId, p.existingDeliveryNoteId].map(text).filter(Boolean)
  for (const id of ids) {
    const { data } = await supabase.from('delivery_notes_v').select('id').eq('id', id).limit(1)
    if (data?.[0]) return String(data[0].id)
  }
  const msgId = text(p.gmailMessageId)
  if (!msgId) return null
  const { data, error } = await supabase.from('delivery_notes_v').select('id, note_number')
    .eq('gmail_message_id', msgId).limit(50)
  if (error) console.error('[alert→note] supabase error:', error)
  const rows = (data ?? []) as { id: string; note_number: string | null }[]
  const num = text(p.noteNumber)
  const hit = num ? rows.find(r => text(r.note_number) === num) : undefined
  return hit?.id ?? (rows.length === 1 ? rows[0].id : null)
}

/** The statement an alert is about: by id, else by the stored file both name. */
export async function findAlertStatement(p: Record<string, unknown>): Promise<string | null> {
  const id = text(p.statementId), path = text(p.storagePath)
  if (!id && !path) return null
  const q = supabase.from('vendor_statements').select('id')
  const { data, error } = await (id ? q.eq('id', id) : q.eq('storage_url', path)).limit(1)
  if (error) console.error('[alert→statement] supabase error:', error)
  return data?.[0] ? String(data[0].id) : null
}

/** Whether the supplier card still exists — a merge removes one, and its page is
 *  blank. A failed check answers yes: the card itself will say what is wrong. */
export async function supplierExists(id: string): Promise<boolean> {
  const { data, error } = await supabase.from('suppliers_v').select('id').eq('id', id).limit(1)
  return !!error || (data ?? []).length > 0
}
