import { useState, useEffect, useCallback, useMemo } from 'react'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import { subscribe } from '../lib/dataBus'

// ── Which invoices belong to which delivery ──────────────────────────────────
//
// `delivery_note_invoices` is the many-to-many, and until now NOTHING on the
// frontend read it. Screens read `delivery_notes.invoice_id`, a single column kept
// for backward compatibility — so attaching a second invoice wrote both rows to
// the link table, overwrote that column, and the second invoice vanished from the
// screen while remaining perfectly linked in the database.
//
// Both directions of the relationship are real and the owner named both:
//
//   several invoices on ONE delivery — the supplier billed it in parts
//   one invoice across SEVERAL deliveries — he combined a week, or a delivery was
//     split because only part of it arrived
//
// The second direction always worked, because each delivery carries its own
// `invoice_id`. The first was invisible.

export interface DeliveryLink {
  deliveryNoteId: string
  invoiceId: string
  /** 'auto' when the matching rule made the link (exactly one candidate on both
   *  sides). DEMO ONLY for now — production's table has no such column yet, so
   *  it is not selected there and stays null. */
  matchedBy?: string | null
  /** When the link was made — a newly linked note rises to the top of the lists
   *  and carries a dot until she has seen it (owner, 28.11). */
  createdAt?: string | null
}

// ⚠️ `matched_by` arrives with the 05.11 migration (20261125030000). Selecting a
// column the live table does not have fails the whole read and every link on
// every screen goes blank — so this ships ONLY together with that migration.
// No approval columns (owner, 28.11: a link is final).
const COLUMNS = 'delivery_note_id, invoice_id, matched_by, created_at'

export function useDeliveryLinks() {
  const [data, setData] = useState<DeliveryLink[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    // Every row (readAll) — past row 1000 a linked note would read as unlinked.
    // And the error is read: a failed read used to look exactly like "no links".
    const { data: rows, error } = await readAll(() => supabase
      .from('delivery_note_invoices')
      .select(COLUMNS)
      .order('delivery_note_id').order('invoice_id'))
    if (error) {
      console.warn('[useDeliveryLinks] read failed — keeping the last links:', error.message)
      reportRead('delivery_links', error.message)
      setLoading(false)
      return
    }
    reportRead('delivery_links', null)
    setData(((rows ?? []) as unknown as Record<string, unknown>[]).map(r => ({
      deliveryNoteId: String(r.delivery_note_id),
      invoiceId:      String(r.invoice_id),
      matchedBy:      r.matched_by == null ? null : String(r.matched_by),
      createdAt:      r.created_at == null ? null : String(r.created_at),
    })))
    setLoading(false)
  }, [])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['delivery_notes', 'invoices'], load), [load])

  /** The link row itself — how it was made and when. */
  const linkFor = useCallback(
    (noteId: string, invoiceId: string) =>
      data.find(l => l.deliveryNoteId === noteId && l.invoiceId === invoiceId) ?? null,
    [data])

  /** Invoice ids attached to one delivery. */
  const invoicesFor = useCallback(
    (noteId: string) => data.filter(l => l.deliveryNoteId === noteId).map(l => l.invoiceId),
    [data])

  /** Delivery ids one invoice covers — the consolidated case. */
  // Indexed once per load: the invoice list asks this twice per row, and a scan
  // of every link per question made each render O(rows × links).
  const byInvoice = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const l of data) {
      const list = m.get(l.invoiceId)
      if (list) list.push(l.deliveryNoteId)
      else m.set(l.invoiceId, [l.deliveryNoteId])
    }
    return m
  }, [data])
  const deliveriesFor = useCallback(
    (invoiceId: string) => byInvoice.get(invoiceId) ?? [],
    [byInvoice])

  return { data, loading, invoicesFor, deliveriesFor, linkFor, reload: load }
}
