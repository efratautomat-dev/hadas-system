import { useState, useEffect, useCallback } from 'react'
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
// Rendered only inside the demo's enriched ledger, so production never issues
// either query.
export function useLedgerExtras(supplierId: string) {
  const [returnExtras, setReturnExtras] = useState<Map<string, ReturnExtra>>(new Map())
  const [generalNotes, setGeneralNotes] = useState<SupplierGeneralNote[]>([])

  const load = useCallback(async () => {
    const [ret, notes] = await Promise.all([
      supabase.from('returns_v').select('*').eq('supplier_id', supplierId),
      supabase.from('supplier_notes').select('*').eq('supplier_id', supplierId),
    ])
    if (ret.error) console.warn('[useLedgerExtras] returns read failed:', ret.error.message)
    else {
      const m = new Map<string, ReturnExtra>()
      for (const r of (ret.data ?? []) as Record<string, unknown>[]) {
        m.set(String(r.id), {
          creditInvoiceId: r.credit_invoice_id ? String(r.credit_invoice_id) : null,
          createdAt: r.created_at ? String(r.created_at) : null,
        })
      }
      setReturnExtras(m)
    }
    if (notes.error) console.warn('[useLedgerExtras] supplier_notes read failed:', notes.error.message)
    else {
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
