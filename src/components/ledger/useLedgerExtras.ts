import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../../lib/readHealth'
import { supabase } from '../../lib/supabase'
import { subscribe } from '../../lib/dataBus'
import type { ReturnExtra, SupplierGeneralNote } from '../../lib/supplierTimeline'

// ── What the enriched ledger needs that no screen hook maps ──────────────────
//
// Two small reads for one supplier: the return↔credit-note link and the row's
// creation time (`useReturns` maps neither), and the general notes written on
// the supplier (`supplier_notes`) — read directly rather than through
// `useSupplierNotes`, which also collects every other source and would query six
// tables to supply one list.
//
// Runs in production too (the enriched ledger left the demo gate on 05.11 —
// SupplierDetail). A failed read is REPORTED (DataHealthBanner), not only
// logged: otherwise the return↔credit-note links and the general notes simply
// vanish from the ledger (review 01.12, small 10).
export function useLedgerExtras(supplierId: string) {
  const [returnExtras, setReturnExtras] = useState<Map<string, ReturnExtra>>(new Map())
  const [generalNotes, setGeneralNotes] = useState<SupplierGeneralNote[]>([])

  const load = useCallback(async () => {
    const [ret, notes] = await Promise.all([
      supabase.from('returns_v').select('*').eq('supplier_id', supplierId),
      supabase.from('supplier_notes').select('*').eq('supplier_id', supplierId),
    ])
    reportRead('returns', ret.error?.message)
    if (!ret.error) {
      const m = new Map<string, ReturnExtra>()
      for (const r of (ret.data ?? []) as Record<string, unknown>[]) {
        m.set(String(r.id), {
          creditInvoiceId: r.credit_invoice_id ? String(r.credit_invoice_id) : null,
          createdAt: r.created_at ? String(r.created_at) : null,
        })
      }
      setReturnExtras(m)
    }
    reportRead('supplier_notes', notes.error?.message)
    if (!notes.error) {
      setGeneralNotes(((notes.data ?? []) as Record<string, unknown>[]).map(r => ({
        id: String(r.id),
        body: String(r.body ?? ''),
        authorEmail: r.author_email ? String(r.author_email) : null,
        createdAt: String(r.created_at ?? ''),
      })).filter(n => n.body.trim()))
    }
  }, [supplierId])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['returns', 'supplier_notes'], load), [load])

  return { returnExtras, generalNotes }
}
