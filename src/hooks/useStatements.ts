import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import { api, captureDocument, type CaptureDocType } from '../lib/api'
import { subscribe } from '../lib/dataBus'

export type VendorStatementStatus = 'matched' | 'mismatch' | 'pending' | 'investigating' | 'needs_review'

/** HOW the statement was matched to its supplier — drives the "identified by …"
 *  line and the manual-override button on the statements screen.
 *  `none` = arrived but unmatched (orphan); null = row predates the column. */
export type StatementMatchMethod = 'hp' | 'name' | 'email' | 'invoice_email' | 'manual' | 'none'

/** What "שינוי סוג מסמך" did — said to her in one sentence. */
export interface ChangeTypeResult {
  /** false = nothing changed, the statement is still on the list. */
  removed:    boolean
  message:    string
  /** Set when the document turned out to be an invoice already on file. */
  invoiceId?: string
  code?:      string
}

// The statement page offers three types; capture names them in English.
const CAPTURE_TYPE: Record<string, CaptureDocType> = {
  'חשבונית':     'invoice',
  'זיכוי':       'return_doc',
  'תעודת משלוח': 'delivery_note',
}

export interface VendorStatement {
  id: string
  supplier_id: string
  supplier_name: string   // derived — not a DB column
  month: string
  our_balance: number
  vendor_balance: number | null
  diff: number
  status: VendorStatementStatus
  uploaded_at: string
  storage_url: string | null     // path in the private "documents" bucket
  drive_file_link: string | null
  email_sender: string | null    // From address of the email it arrived on
  match_method: StatementMatchMethod | null
  /** The manager's reconciliation note, written while comparing the two ledgers. */
  resolution_notes: string | null
}

export function useStatements() {
  const [data, setData]       = useState<VendorStatement[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [
        { data: rows,     error: err },
        { data: suppRows },
      ] = await Promise.all([
        // Newest arrival first. `uploaded_at` is DEFAULT now() and never written
        // by ingest, so it is the moment the row was created. Without an explicit
        // order Postgres hands back heap order, which looked arbitrary to the owner.
        readAll(() => supabase.from('vendor_statements')
          .select('*')
          .order('uploaded_at', { ascending: false })
          .order('id')),
        supabase.from('suppliers_v').select('id, name'),
      ])

      // Successful fetch (even with 0 rows) → show real data. Only a genuine
      // error/exception clears the list and surfaces an error — we never fall
      // back to mock data, which would look real to the user.
      if (!err && rows) {
        const suppMap: Record<string, string> = {}
        for (const s of suppRows ?? []) suppMap[s.id] = s.name

        const mapped = rows.map(r => ({
          ...r,
          id:             String(r.id),
          supplier_id:    r.supplier_id    ?? '',
          supplier_name:  suppMap[r.supplier_id] ?? '',
          month:          r.month          ?? '',
          our_balance:    Number(r.our_balance    ?? 0),
          vendor_balance: r.vendor_balance != null ? Number(r.vendor_balance) : null,
          diff:           Number(r.diff           ?? 0),
          status:         r.status         as VendorStatementStatus ?? 'pending',
          uploaded_at:    r.uploaded_at    ?? '',
          storage_url:     r.storage_url     ?? null,
          drive_file_link: r.drive_file_link ?? null,
          email_sender:    r.email_sender    ?? null,
          match_method:    (r.match_method as StatementMatchMethod) ?? null,
          resolution_notes: r.resolution_notes ?? null,
        })) as VendorStatement[]

        // The `.order()` above is what the real backend honours; this repeats it on
        // the mapped rows so the screen shows the same order on every transport —
        // the demo client's `.order()` is a no-op stub. A row with no `uploaded_at`
        // (predates the column / never set) sorts LAST rather than to the top.
        // Full timestamps, newest first (ST-05, 30.11): two statements from the same
        // day must still come out in arrival order, not by id.
        mapped.sort((a, b) => (b.uploaded_at || '').localeCompare(a.uploaded_at || '') || b.id.localeCompare(a.id))
        setData(mapped)
        setError(null)
        reportRead('statements', null)
      } else {
        // Keep the last good rows: an empty list would read as "none".
        reportRead('statements', err?.message ?? 'read failed')
        setError(err?.message ?? 'שגיאה בטעינת הכרטסות')
      }
    } catch (e) {
      reportRead('statements', e instanceof Error ? e.message : String(e))
      setError(e instanceof Error ? e.message : 'שגיאה בטעינת הכרטסות')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])


  useEffect(() => subscribe(['statements'], load), [load])

  const create = async (body: Omit<VendorStatement, 'id'>) => {
    const { supplier_name: _supplier_name, ...rest } = body
    const payload = rest
    console.log('[useStatements] create payload:', payload)
    try {
      const res = await api.post('/statements', payload)
      console.log('[useStatements] create response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useStatements] create error:', msg)
      setError(`שגיאה בשמירה - הנתונים לא נשמרו: ${msg}`)
      throw err
    }
  }

  const resolve = async (id: string, body: {
    status?: VendorStatementStatus
    ourBalance?: number
    vendorBalance?: number | null
    diff?: number
    /** Assign a statement to a supplier — an orphan, or a correction of a wrong
     *  automatic match. hadas-api gained the `supplier_id` handling for this;
     *  before that a "change supplier" call would have been rejected outright. */
    supplierId?: string
    /** Sending address, if the screen ever corrects it. */
    senderEmail?: string | null
    /** Normally omitted: passing `supplierId` alone makes hadas-api record the
     *  match as `manual`, which is what the "change supplier" override means. */
    matchMethod?: StatementMatchMethod
    /** The "הערות התאמה" note — what explains the gap. Persisted, not per-session. */
    resolutionNotes?: string
  }) => {
    console.log('[useStatements] resolve payload:', { id, ...body })
    try {
      const res = await api.put(`/statements/${id}/resolve`, body)
      console.log('[useStatements] resolve response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[useStatements] resolve error:', msg)
      setError(`שגיאה בעדכון: ${msg}`)
      throw err
    }
  }

  /**
   * Delete a statement and the stored copy of its document.
   *
   * Safe as a HARD delete, unlike a supplier: a statement is a report that
   * nothing references, and the balance it is compared against is computed from
   * invoices and payments — removing one moves no money. The row is removed from
   * local state immediately so the list does not show a ghost until the next load.
   */
  const remove = async (id: string) => {
    await api.delete(`/statements/${id}`)
    setData(prev => prev.filter(s => s.id !== id))
  }

  /**
   * "שינוי סוג מסמך": the document was never a statement.
   *
   * The stored file goes through the CAMERA CAPTURE path with the chosen type —
   * the same AI read as any uploaded invoice (number, date, amounts, supplier),
   * filed to Drive and Storage like one. Only once the document has a home does
   * the statement go (with its own Storage copy; the capture made a new one):
   *  - `created` / `exists` (already on file) / `alerted` (filed into an alert
   *    that holds the document) → the statement is removed;
   *  - `skipped` / an error → the statement STAYS, nothing was lost.
   * A statement with no stored file (Drive only) cannot be read from the
   * browser, so it falls back to the reclassify route: a blank record carrying
   * the same link, for her to fill in.
   */
  const changeType = async (
    stmt: Pick<VendorStatement, 'id' | 'supplier_id' | 'supplier_name' | 'storage_url' | 'drive_file_link'>,
    docType: string,
  ): Promise<ChangeTypeResult> => {
    const path = (stmt.storage_url ?? '').trim()
    if (!path || /^https?:\/\//i.test(path)) {
      const res = await api.post('/documents/reclassify', {
        statementId:   stmt.id,
        docType,
        supplierId:    stmt.supplier_id ?? undefined,
        supplierName:  stmt.supplier_name || undefined,
        storageUrl:    stmt.storage_url ?? undefined,
        driveFileLink: stmt.drive_file_link ?? undefined,
      }) as { table: string | null; id: string | null }
      setData(prev => prev.filter(s => s.id !== stmt.id))
      return { removed: true, invoiceId: res.table === 'invoices' ? res.id ?? undefined : undefined,
        message: 'נוצרה רשומה ריקה עם המסמך (לכרטסת לא היה קובץ שמור לקריאה) — יש להשלים את הפרטים.' }
    }

    const { data: signed, error: signErr } = await supabase.storage.from('documents').createSignedUrl(path, 120)
    if (signErr || !signed?.signedUrl) throw new Error('לא הצלחתי לפתוח את הקובץ השמור של הכרטסת.')
    const blob = await (await fetch(signed.signedUrl)).blob()
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('קריאת הקובץ נכשלה.'))
      reader.readAsDataURL(blob)
    })
    const captureType = CAPTURE_TYPE[docType]
    if (!captureType) throw new Error(`סוג לא נתמך: ${docType}`)
    const res = await captureDocument({
      docType:     captureType,
      imageBase64: dataUrl,
      mimeType:    blob.type || (path.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
      filename:    path.split('/').pop(),
    })

    if (res.outcome === 'skipped' || !res.ok) {
      return { removed: false, code: res.code,
        message: 'המסמך לא נקלט (' + (res.error ?? 'המערכת דילגה עליו') + ') — הכרטסת נשארה במקומה.' }
    }
    // "Already on file" files NOTHING (review 01.12, finding 2). Deleting the
    // statement on that answer removed the only copy whenever the match was wrong
    // — a credit note that shares an invoice's number was exactly that. She
    // decides: the statement stays, and the message names what was found.
    if (res.outcome === 'exists') {
      return { removed: false, invoiceId: res.invoiceId, code: res.code,
        message: `נמצא במערכת מסמך עם אותו מספר${res.invoiceNumber ? ` (${res.invoiceNumber})` : ''} — הכרטסת נשארה במקומה. אם זה אותו מסמך, אפשר למחוק את הכרטסת.` }
    }
    await api.delete(`/statements/${stmt.id}`)
    setData(prev => prev.filter(s => s.id !== stmt.id))
    const label = docType === 'תעודת משלוח' ? 'תעודת משלוח' : docType === 'זיכוי' ? 'זיכוי' : 'חשבונית'
    return {
      removed: true, invoiceId: res.invoiceId, code: res.code,
      message: res.outcome === 'alerted'
          ? `המסמך נקלט עם התראה לבדיקה — הכרטסת הוסרה. ההתראה במסך ההתראות.`
          : `נוצרה ${label} מהמסמך, אחרי קריאה אוטומטית — היא במסך ${label === 'תעודת משלוח' ? 'תעודות המשלוח' : 'החשבוניות'}.`,
    }
  }

  return { data, loading, error, create, resolve, remove, changeType }
}
