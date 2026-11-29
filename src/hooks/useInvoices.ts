import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { supabase } from '../lib/supabase'
import { DEMO_MODE } from '../lib/demo'
import { readAll } from '../lib/readAll'
import { api } from '../lib/api'
import { mockInvoices, type Invoice } from '../data/mockData'
import { isoToDisplay } from '../lib/dates'
import { subscribe } from '../lib/dataBus'


export function useInvoices() {
  const [data, setData]       = useState<Invoice[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      // Every row (readAll): a plain select stops at 1000 without a word.
      const { data: rows, error: err } = await readAll(() => supabase
        .from('invoices_v')   // role-aware view: cost columns NULL for employees (DB-enforced)
        .select('*')
        .order('invoice_date', { ascending: false, nullsFirst: false })
        .order('received_at', { ascending: false, nullsFirst: false })
        .order('id'))
      // An empty table is a real answer, and a failed read is an ERROR — neither
      // is a reason to show sample data. Until 29.11.2026 this branch put the
      // FICTITIOUS demo rows on the production screen whenever the read came
      // back empty or failed. Sample data exists only in demo mode now; outside
      // it, a failure keeps what was last loaded and says so (`error`).
      if (!err && rows) {
        reportRead('invoices', null)
        setData(rows.map(r => ({
          // Spread raw DB row first so any extra N8N fields are preserved
          ...r,
          // ── renamed columns: DB name → frontend name ──────────────────────
          supplierId:        r.supplier_id        ?? '',
          supplier:          r.supplier_name      ?? '',
          invoiceNumber:     r.invoice_number     ?? '',
          invoiceDate:       (r.invoice_date       ?? '').slice(0, 10),
          date:              isoToDisplay(r.invoice_date ?? ''),
          amountBeforeVat:   Number(r.amount_before_vat ?? 0),
          vat:               Number(r.vat_amount         ?? 0),
          amount:            Number(r.total_amount       ?? 0),
          lineDetails:       r.line_items         ?? '',
          senderName:        r.sender_name        ?? '',
          senderEmail:       r.email_sender       ?? '',
          driveFileLink:     r.drive_file_link    ?? '',
          storage_url:       r.storage_url        ?? null,
          monthFolderLink:   r.drive_folder_link  ?? '',
          originalEmailLink: r.message_link       ?? '',
          emailReceivedAt:   (r.received_at        ?? '').slice(0, 16),
          createdAt:         r.created_at         ?? '',
          n8nErrorLink:      r.execution_log_url  ?? '',
          decodeQuality:     r.ai_confidence      ?? '',
          isDuplicate:       r.is_duplicate       ?? false,
          hasError:          r.has_error          ?? false,
          awaitingApproval:  r.awaiting_approval  ?? false,
          // The pipeline's own gate — a TIMESTAMP, not a flag, so absence is the
          // pending state. Mapped explicitly even though `...r` already carries the
          // snake_case column, so the field the ledger reads is typed and greppable.
          ledgerApprovedAt:  r.ledger_approved_at ?? null,
          notes:             r.notes              ?? '',
          status:            r.status             ?? '',
          category:          r.category           ?? '',
          // duplicateFlag derived from is_duplicate (no DB column)
          duplicateFlag:     r.is_duplicate ? ('כפילות אפשרית' as const) : null,
          duplicateNote:     '',
          isPartialReturn:   r.partial_return ?? false,
          emailSubject:      r.email_subject ?? '',
          gmailMessageId:    r.gmail_message_id ?? '',
          // Fields with no DB column — safe defaults
          emailId:           '',
          uploadDate:        '',
        })) as Invoice[])
        setError(null)
      } else {
        console.warn('[useInvoices] read failed:', err)
        reportRead('invoices', err?.message ?? 'read failed')
        if (DEMO_MODE) setData(mockInvoices)
        else setError(`לא ניתן לטעון את הנתונים — ${err?.message ?? 'שגיאה לא ידועה'}`)
      }
    } catch (e) {
      console.warn('[useInvoices] read threw:', e)
      reportRead('invoices', e instanceof Error ? e.message : String(e))
      if (DEMO_MODE) setData(mockInvoices)
      else setError(`לא ניתן לטעון את הנתונים — ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])


  useEffect(() => subscribe(['invoices'], load), [load])

  const create = async (body: Partial<Invoice>) => {
    console.log('[useInvoices] create payload:', body)
    try {
      const res = await api.post('/invoices', body)
      console.log('[useInvoices] create response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useInvoices] create error:', msg)
      setError(`שגיאה בשמירה - הנתונים לא נשמרו: ${msg}`)
      throw err
    }
  }

  const update = async (id: string, body: Partial<Invoice>) => {
    console.log('[useInvoices] update payload:', { id, ...body })
    try {
      const res = await api.put(`/invoices/${id}`, body)
      console.log('[useInvoices] update response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useInvoices] update error:', msg)
      setError(`שגיאה בשמירה - הנתונים לא נשמרו: ${msg}`)
      throw err
    }
  }

  const updateStatus = async (id: string, status: string) => {
    console.log('[useInvoices] updateStatus:', { id, status })
    try {
      const res = await api.put(`/invoices/${id}/status`, { status })
      console.log('[useInvoices] updateStatus response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useInvoices] updateStatus error:', msg)
      setError(`שגיאה בעדכון סטטוס: ${msg}`)
      throw err
    }
  }

  // ─── The goods pipeline's gate into the ledger (§6.e) ──────────────────────
  // NOT the ₪20K threshold gate — that one is cleared from the alerts screen via
  // `PUT /invoices/:id/approve`. This one lets a goods↔invoice PAIR into the ledger,
  // and approving once moves every delivery note attached to the invoice, which is
  // what makes a consolidated invoice one decision instead of five (§6.7).
  // Returns how many notes moved so the caller can say so.
  /**
   * Open a pipeline for an invoice that arrived before its goods (§6.6).
   * Idempotent: an invoice already in a chain reports that and opens nothing.
   */
  /**
   * Save an invoice note through the narrow route, so an employee may leave one
   * without gaining the general update permission that also writes amounts.
   */
  const saveNotes = async (id: string, notes: string) => {
    try {
      await api.put(`/invoices/${id}/notes`, { notes })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בשמירת ההערה: ${msg}`)
      throw err
    }
  }

  /** Correct a misread item list. Same narrow route the delivery uses. */
  const saveLineItems = async (id: string, lineItems: string) => {
    try {
      await api.put(`/invoices/${id}/line-items`, { lineItems })
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בשמירת הפריטים: ${msg}`)
      throw err
    }
  }

  const openPipeline = async (id: string): Promise<string | null> => {
    try {
      const res = await api.put(`/invoices/${id}/open-pipeline`, {}) as
        { deliveryNoteId?: string; alreadyLinked?: boolean }
      await load()
      return res.deliveryNoteId ?? null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(`שגיאה בפתיחת פייפליין: ${msg}`)
      throw err
    }
  }

  const remove = async (id: string) => {
    console.log('[useInvoices] delete id:', id)
    try {
      const res = await api.delete(`/invoices/${id}`)
      console.log('[useInvoices] delete response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useInvoices] delete error:', msg)
      setError(`שגיאה במחיקה: ${msg}`)
      throw err
    }
  }

  return { data, loading, error, create, update, updateStatus, remove, openPipeline, saveNotes, saveLineItems }
}
