import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { subscribe } from '../lib/dataBus'
import type { InvoicePaymentLink } from '../lib/matching'

// ── Which payment paid which invoice ─────────────────────────────────────────
//
// Written by the weekly matching job (`matched_by: 'auto'`, only when exactly
// one invoice fits) or by her choice (`'manual'`). Manager-only by RLS — an
// employee never sees payments.
export function useInvoicePayments() {
  const [links, setLinks] = useState<InvoicePaymentLink[]>([])

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('invoice_payments').select('*')
    if (error) { console.warn('[useInvoicePayments] read failed:', error.message); return }
    setLinks(((data ?? []) as Record<string, unknown>[]).map(r => ({
      invoice_id: String(r.invoice_id),
      payment_id: String(r.payment_id),
      matched_by: r.matched_by === 'manual' ? 'manual' : 'auto',
      matched_at: String(r.matched_at ?? ''),
    })))
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['invoice_payments'], load), [load])

  const link = (invoiceId: string, paymentId: string) => api.post('/invoice-payments', { invoiceId, paymentId })
  const unlink = (invoiceId: string, paymentId: string) =>
    api.delete(`/invoice-payments/${encodeURIComponent(invoiceId)}/${encodeURIComponent(paymentId)}`)

  return { links, link, unlink }
}
