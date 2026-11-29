import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { subscribe } from '../lib/dataBus'
import type { InvoicePaymentLink } from '../lib/matching'

// ── Which payment paid which invoice ─────────────────────────────────────────
//
// Written only by her choice (05.11 §12): "שולם" with a date, and either a
// payment she picked from the suggestions or none. Manager-only by RLS — an
// employee never sees payments.
export function useInvoicePayments() {
  const [links, setLinks] = useState<InvoicePaymentLink[]>([])

  const load = useCallback(async () => {
    // Every row: past row 1000, invoices would read as unpaid.
    const { data, error } = await readAll(() => supabase.from('invoice_payments').select('*').order('id'))
    if (error) { console.warn('[useInvoicePayments] read failed:', error.message); reportRead('invoice_payments', error.message); return }
    reportRead('invoice_payments', null)
    setLinks(((data ?? []) as Record<string, unknown>[]).map(r => ({
      invoice_id: String(r.invoice_id),
      payment_id: r.payment_id == null ? null : String(r.payment_id),
      paid_date: String(r.paid_date ?? ''),
      matched_by: r.matched_by === 'manual' ? 'manual' : 'auto',
      matched_at: String(r.matched_at ?? ''),
    })))
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['invoice_payments'], load), [load])

  /** Mark paid: with a payment she picked, or with a date only (`paymentId` null). */
  const link = (invoiceId: string, paymentId: string | null, paidDate?: string) =>
    api.post('/invoice-payments', { invoiceId, paymentId, paidDate })
  /** Undo one mark. `null` = the date-only mark. */
  const unlink = (invoiceId: string, paymentId: string | null) =>
    api.delete(`/invoice-payments/${encodeURIComponent(invoiceId)}/${encodeURIComponent(paymentId ?? 'none')}`)

  return { links, link, unlink }
}
