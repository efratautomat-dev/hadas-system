import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { supabase } from '../lib/supabase'
import { DEMO_MODE } from '../lib/demo'
import { readAll } from '../lib/readAll'
import { api } from '../lib/api'
import { mockDeliveryNotes, type DeliveryNote, type InvoiceCandidate, type PipelineStage } from '../data/mockData'
import { isoToDisplay } from '../lib/dates'
import { subscribe } from '../lib/dataBus'
import type { ArrivalCandidate } from './useOrders'


export function useDeliveryNotes() {
  const [data, setData]       = useState<DeliveryNote[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      // Every row (readAll): a plain select stops at 1000 without a word.
      const { data: rows, error: err } = await readAll(() => supabase.from('delivery_notes_v').select('*').order('id'))
      // An empty table is a real answer, and a failed read is an ERROR — neither
      // is a reason to show sample data. Until 29.11.2026 this branch put the
      // FICTITIOUS demo rows on the production screen whenever the read came
      // back empty or failed. Sample data exists only in demo mode now; outside
      // it, a failure keeps what was last loaded and says so (`error`).
      if (!err && rows) {
        reportRead('delivery_notes', null)
        setData(rows.map(r => {
          // The door the row came through — ONE derivation, which `source` below
          // is read off. They were derived separately and disagreed on exactly
          // the case the comment on `source` describes: an older camera row with
          // no `intake_source` and a `capture-…` message id was `photo` here and
          // "arrived by email" there.
          const intakeSource = r.intake_source
            ?? (String(r.gmail_message_id ?? '').startsWith('capture-')
              ? 'photo'
              : r.gmail_message_id ? 'email' : 'manual')
          return {
          ...r,
          supplierId:      r.supplier_id ?? '',
          supplierName:    r.supplier_name ?? '',
          // DB `date` column (ISO format) → isoDate frontend field
          isoDate:         r.date         ?? '',
          // derive display date from the ISO date
          date:            isoToDisplay(r.date ?? ''),
          // DB `invoice_id` column → linkedInvoiceId frontend field
          linkedInvoiceId: r.invoice_id   ?? undefined,
          storageUrl:      r.storage_url  ?? undefined,
          pairedNoteId:    r.paired_note_id ?? null,
          receiptSettledAt: r.receipt_settled_at ?? null,
          notes:           r.notes ?? '',
          // WHEN THE ROW ENTERED THE SYSTEM, kept apart from the document's own
          // date. The goods list sorts on this: an order opened just now for an
          // invoice dated last month is the newest thing that happened, and
          // sorting by the document date buried it mid-list.
          createdAt:       r.created_at ?? '',
          receivedAt:      r.received_at ?? '',
          isDuplicate:     r.is_duplicate ?? false,
          duplicateOf:     r.duplicate_of ?? null,
          amount:          Number(r.amount ?? 0),
          driveFileLink:   r.drive_file_link ?? '',
          // Two-view split: what the SUPPLIER sent vs what was recorded here. Read
          // off the door the row came through, and only guessed from the message
          // id when no door was recorded — the camera path issues itself a
          // `capture-…` id, so guessing filed every photographed delivery under
          // "arrived by email".
          source:          intakeSource === 'email' ? 'email' : 'manual',
          lineItems:       r.line_items ?? '',
          noteNumber:      r.note_number ?? '',
          employeeId:      r.employee_id ?? '',
          // The pipeline state. Falls back to `awaiting_invoice` — the same default the
          // DB column carries — so a row written before the migration still reads as a
          // delivery waiting for its invoice rather than as an undefined state.
          stage:           (r.stage as PipelineStage) ?? 'awaiting_invoice',
          intakeSource,
          // notes field doesn't exist in DB; omit it
          }
        }) as DeliveryNote[])
        setError(null)
      } else {
        console.warn('[useDeliveryNotes] read failed:', err)
        reportRead('delivery_notes', err?.message ?? 'read failed')
        if (DEMO_MODE) setData(mockDeliveryNotes)
        else setError(`לא ניתן לטעון את הנתונים — ${err?.message ?? 'שגיאה לא ידועה'}`)
      }
    } catch (e) {
      console.warn('[useDeliveryNotes] read threw:', e)
      reportRead('delivery_notes', e instanceof Error ? e.message : String(e))
      if (DEMO_MODE) setData(mockDeliveryNotes)
      else setError(`לא ניתן לטעון את הנתונים — ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])


  useEffect(() => subscribe(['delivery_notes'], load), [load])

  // Manual goods receipt — PERSISTS to the DB (fixes the old local-state-only bug).
  // No delivery-note number / amount required; source is derived as 'manual' because
  // no gmail_message_id is set.
  /**
   * Record goods that arrived at the door.
   *
   * Returns `needsChoice` when this supplier already has a delivery waiting —
   * because his note or his invoice usually reaches the mailbox before the goods
   * reach the counter. The caller must ASK; answering with `adopt` joins that
   * chain, `forceNew` starts a separate one.
   */
  const create = async (body: {
    supplierId: string; supplierName: string; isoDate: string; lineItems: string
    noteNumber?: string; employeeId?: string
    /**
     * What the delivery is worth. `amount` is WITH VAT — the typed column is per
     * unit and pre-VAT, the same way the supplier's own note is printed — and the
     * other two say how it was reached. `null`/absent = not known.
     */
    amount?: number | null
    amountBeforeVat?: number | null
    vatAmount?: number | null
    /** The filed photo of that sheet — the document the reading came from. */
    storageUrl?: string | null
    /**
     * Which door this came through — `manual` typed, `sheet` read off a
     * photographed page. Sent, not defaulted: the endpoint's default is 'manual',
     * so a sheet that stays silent files itself as a typed receipt and its reading
     * loses the one fact that says a photograph should exist for it.
     */
    intakeSource?: 'manual' | 'sheet' | 'photo'
    adopt?: string; forceNew?: boolean
  }): Promise<{ needsChoice?: boolean; candidates?: ArrivalCandidate[]; id?: string }> => {
    try {
      const res = await api.post('/delivery-notes', {
        supplier_id:   body.supplierId,
        supplier_name: body.supplierName,
        date:          body.isoDate,
        line_items:    body.lineItems,
        note_number:   body.noteNumber || null,
        employee_id:   body.employeeId || null,
        // null, not 0. "Not known" and "cost nothing" are different claims, and
        // the ledger never reads this figure either way.
        amount:            body.amount ?? null,
        amount_before_vat: body.amountBeforeVat ?? null,
        vat_amount:        body.vatAmount ?? null,
        storage_url:   body.storageUrl ?? null,
        intake_source: body.intakeSource ?? 'manual',
        delivery_note_id: body.adopt,
        force_new:        body.forceNew,
      }) as { needsChoice?: boolean; candidates?: ArrivalCandidate[]; id?: string }
      // Nothing was written when the server asks — return the question unanswered
      // rather than reloading and reporting success.
      if (res?.needsChoice) return res
      await load()
      return { id: res?.id }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useDeliveryNotes] create error:', msg)
      setError(`שגיאה בשמירה - הנתונים לא נשמרו: ${msg}`)
      throw err
    }
  }

  // PIECE 2 — manual↔arrived match correction: copy the arrived note's document +
  // number onto the manual row (driveFileLink/noteNumber set = matched), or clear
  // them (unmatch). This is the read/write side of the §5 matching rule.
  const setMatch = async (manualId: string, driveFileLink: string | null, noteNumber: string) => {
    try {
      await api.put(`/delivery-notes/${manualId}`, { driveFileLink, noteNumber })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useDeliveryNotes] setMatch error:', msg)
      setError(`שגיאה בעדכון ההתאמה: ${msg}`)
      throw err
    }
  }

  /**
   * Take the chain apart WITHOUT deleting anything in it (owner's decision).
   * The documents stay; only the links between them go.
   */
  /**
   * Move a delivery to a different supplier. A route of its own, open to employees:
   * she is the one holding the goods and reading the header, and the action carries
   * no figure. The name follows the id server-side so the two cannot drift.
   */
  const reassignSupplier = async (id: string, supplierId: string) => {
    try {
      await api.put(`/delivery-notes/${id}/supplier`, { supplier_id: supplierId })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בשינוי הספק: ${msg}`)
      throw err
    }
  }

  /**
   * A remark about this delivery. Narrow on purpose — the same shape the invoice
   * note uses, so an employee may write one without the route that also writes
   * amounts being opened to her.
   */
  const saveNotes = async (id: string, notes: string) => {
    try {
      await api.put(`/delivery-notes/${id}/notes`, { notes })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בשמירת ההערה: ${msg}`)
      throw err
    }
  }

  /**
   * Correct the item list. Narrow route, open to employees — the reading is a
   * machine's and the goods are in front of her.
   */
  const saveLineItems = async (id: string, lineItems: string) => {
    try {
      await api.put(`/delivery-notes/${id}/line-items`, { lineItems })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בשמירת הפריטים: ${msg}`)
      throw err
    }
  }

  /**
   * "הסחורה הגיעה עם החשבונית" — the attached invoice IS the record of what came.
   *
   * Most deliveries in the shop arrive with the supplier's invoice in the box,
   * and typing a grid that describes a document already on the row is copying it
   * out by hand. A person says it in one click; the system never infers it, and
   * the approval that follows stays a separate, deliberate act.
   */
  const goodsWithInvoice = async (id: string) => {
    try {
      await api.put(`/delivery-notes/${id}/goods-with-invoice`, {})
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בסימון הסחורה: ${msg}`)
      throw err
    }
  }

  /**
   * Answer "is the note that just arrived the same delivery you recorded?".
   * `absorb` keeps the supplier's document and removes the hand-typed row;
   * `keep` records that a person looked and said they are different shipments.
   */
  const resolvePair = async (manualId: string, arrivedId: string, action: 'absorb' | 'keep') => {
    try {
      await api.put(`/delivery-notes/${manualId}/pair`, { arrived_id: arrivedId, action })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בטיפול בכפילות: ${msg}`)
      throw err
    }
  }

  const dismantle = async (id: string) => {
    try {
      await api.delete(`/delivery-notes/${id}/dismantle`)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בפירוק הפייפליין: ${msg}`)
      throw err
    }
  }

  // A receipt instead of an invoice (its button left the page 28.11; the call stays). Named payments only —
  // guessing which payment a receipt covers is not on offer.
  const settleByReceipt = async (id: string, paymentIds: string[]) => {
    try {
      await api.post(`/delivery-notes/${id}/receipt`, { paymentIds })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בסגירת התעודה בקבלה: ${msg}`)
      throw err
    }
  }

  const undoReceipt = async (id: string) => {
    try {
      await api.delete(`/delivery-notes/${id}/receipt`)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בביטול הסגירה בקבלה: ${msg}`)
      throw err
    }
  }

  const update = async (id: string, body: Partial<DeliveryNote> & { invoiceId?: string }) => {
    console.log('[useDeliveryNotes] update payload:', { id, ...body })
    try {
      const res = await api.put(`/delivery-notes/${id}`, body)
      console.log('[useDeliveryNotes] update response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useDeliveryNotes] update error:', msg)
      setError(`שגיאה בשמירה - הנתונים לא נשמרו: ${msg}`)
      throw err
    }
  }

  const link = async (id: string, invoiceId: string) => {
    console.log('[useDeliveryNotes] link:', { id, invoiceId })
    try {
      const res = await api.put(`/delivery-notes/${id}/link`, { invoice_id: invoiceId })
      console.log('[useDeliveryNotes] link response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useDeliveryNotes] link error:', msg)
      setError(`שגיאה בשיוך חשבונית: ${msg}`)
      throw err
    }
  }

  // Suggested invoices for a note — supplier + date proximity + amount, ranked by the
  // API. ADVISORY: this returns a list to show, and attaching is still a separate,
  // explicit `link` call made by a person (§6.f). Nothing here writes.
  const candidates = async (id: string): Promise<InvoiceCandidate[]> => {
    try {
      const res = await api.get(`/delivery-notes/${id}/candidates`)
      return (res as { candidates?: InvoiceCandidate[] }).candidates ?? []
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useDeliveryNotes] candidates error:', msg)
      setError(`שגיאה בטעינת התאמות אפשריות: ${msg}`)
      return []
    }
  }

  /**
   * Detach ONE invoice from a delivery, or all of them when none is named.
   * A row may carry several — a supplier who bills one delivery in parts — so
   * removing "the" invoice was never a complete instruction.
   */
  const unlink = async (id: string, invoiceId?: string) => {
    try {
      await api.put(`/delivery-notes/${id}/unlink`, invoiceId ? { invoice_id: invoiceId } : {})
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useDeliveryNotes] unlink error:', msg)
      setError(`שגיאה בביטול שיוך: ${msg}`)
      throw err
    }
  }

  const remove = async (id: string) => {
    console.log('[useDeliveryNotes] delete id:', id)
    try {
      const res = await api.delete(`/delivery-notes/${id}`)
      console.log('[useDeliveryNotes] delete response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useDeliveryNotes] delete error:', msg)
      setError(`שגיאה במחיקה: ${msg}`)
      throw err
    }
  }

  return { data, loading, error, create, setMatch, update, link, unlink, remove, candidates, dismantle, reassignSupplier, resolvePair, settleByReceipt, undoReceipt, goodsWithInvoice, saveNotes, saveLineItems, reload: load }
}
