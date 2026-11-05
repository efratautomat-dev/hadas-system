import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { subscribe, notify } from '../lib/dataBus'
import { api } from '../lib/api'
import { dnApproval, type DnApproval } from '../lib/matching'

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
  createdAt?: string | null
  /** Null = closed but waiting for her approval (05.11 §35). */
  approvedAt?: string | null
  approvedBy?: string | null
}

// ⚠️ `matched_by`, `approved_at`, `approved_by` arrive with the 05.11 migration. Selecting a column the live
// table does not have fails the whole read and every link on every screen goes
// blank — so this ships ONLY together with that migration (db push first).
const COLUMNS = 'delivery_note_id, invoice_id, matched_by, created_at, approved_at, approved_by'

export function useDeliveryLinks() {
  const [data, setData] = useState<DeliveryLink[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    const { data: rows } = await supabase
      .from('delivery_note_invoices')
      .select(COLUMNS)
    setData(((rows ?? []) as unknown as Record<string, unknown>[]).map(r => ({
      deliveryNoteId: String(r.delivery_note_id),
      invoiceId:      String(r.invoice_id),
      matchedBy:      r.matched_by == null ? null : String(r.matched_by),
      createdAt:      r.created_at == null ? null : String(r.created_at),
      approvedAt:     r.approved_at == null ? null : String(r.approved_at),
      approvedBy:     r.approved_by == null ? null : String(r.approved_by),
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
  const deliveriesFor = useCallback(
    (invoiceId: string) => data.filter(l => l.invoiceId === invoiceId).map(l => l.deliveryNoteId),
    [data])

  /**
   * open / closed_pending / closed_approved. A note linked only through the old
   * `invoice_id` column (no link rows) was linked by a person before approvals
   * existed — it counts as approved.
   */
  const approvalOf = useCallback(
    (noteId: string, legacyInvoiceId?: string | null): DnApproval => {
      const mine = data.filter(l => l.deliveryNoteId === noteId)
      if (!mine.length) return legacyInvoiceId ? 'closed_approved' : 'open'
      return dnApproval(mine)
    }, [data])

  /** Manager: approve every link of one note ("אשר התאמה"). */
  const approve = useCallback(async (noteId: string) => {
    await api.put(`/delivery-notes/${noteId}/approve`, {})
    await load()
    notify(['delivery_notes'])
  }, [load])
  const unapprove = useCallback(async (noteId: string) => {
    await api.put(`/delivery-notes/${noteId}/unapprove`, {})
    await load()
    notify(['delivery_notes'])
  }, [load])

  return { data, loading, invoicesFor, deliveriesFor, linkFor, approvalOf, approve, unapprove, reload: load }
}
