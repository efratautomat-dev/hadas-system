import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { supabase } from '../lib/supabase'
import { DEMO_MODE } from '../lib/demo'
import { readAll } from '../lib/readAll'
import { api } from '../lib/api'
import { subscribe } from '../lib/dataBus'

export type PaymentStatus = 'paid' | 'pending' | 'cancelled'

export interface Payment {
  id:         string   // DB generates PAY-XXX
  supplier_id: string
  supplier:   string   // derived display field — not stored in payments table
  amount:     number
  type:       string   // DB: payment_type
  date:       string   // DB: payment_date (YYYY-MM-DD)
  ref:        string   // DB: reference
  valueDate:  string | null  // DB: value_date
  notes:      string
  status:     PaymentStatus
  bizboxExportedAt: string | null  // DB: bizbox_exported_at — stamped once on BizBox export
  createdAt:  string | null  // DB: created_at — row-creation timestamp (timestamptz)
}

const FALLBACK_PAYMENTS: Payment[] = [
  { id: '1', supplier_id: '', supplier: 'תנובה',       amount: 45200, type: 'העברה בנקאית', date: '2026-04-24', ref: 'TRF-2026-001', valueDate: null,         notes: 'תשלום חודשי מוצרי חלב', status: 'paid',    bizboxExportedAt: null, createdAt: null },
  { id: '2', supplier_id: '', supplier: 'תבורי בע"מ',  amount: 12500, type: "צ'ק",          date: '2026-04-29', ref: 'CHK-1042',     valueDate: '2026-05-08', notes: 'משקאות קמעוני',         status: 'pending', bizboxExportedAt: null, createdAt: null },
  { id: '3', supplier_id: '', supplier: 'מקורות מים',  amount: 8300,  type: 'מזומן',         date: '2026-05-01', ref: 'קבלה 0088',   valueDate: null,         notes: '',                       status: 'paid',    bizboxExportedAt: null, createdAt: null },
  { id: '4', supplier_id: '', supplier: 'נסטלה ישראל', amount: 23100, type: 'כרטיס אשראי',   date: '2026-05-02', ref: 'CC-5544',      valueDate: '2026-05-26', notes: 'שתייה חמה ומשלימים',   status: 'pending', bizboxExportedAt: null, createdAt: null },
  { id: '5', supplier_id: '', supplier: 'אסם השקעות',  amount: 6800,  type: 'העברה בנקאית', date: '2026-04-20', ref: 'TRF-2026-005', valueDate: null,         notes: '',                       status: 'paid',    bizboxExportedAt: null, createdAt: null },
]

/** The payment the server found when it asked the question. */
export interface TwinPayment {
  id: string
  amount: number
  /** When it was recorded. */
  date: string
  /** When the money leaves — what the check is actually on. */
  valueDate: string
  type: string
  ref: string
}

export function usePayments() {
  const [data, setData]       = useState<Payment[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [
        { data: rows,     error: err },
        { data: suppRows },
      ] = await Promise.all([
        // Every row (readAll): a plain select stops at 1000 without a word.
        readAll(() => supabase.from('payments').select('*').order('value_date', { ascending: true, nullsFirst: false }).order('id')),
        supabase.from('suppliers_v').select('id, name'),
      ])

      // An empty table is a real answer, and a failed read is an ERROR — neither
      // is a reason to show sample data. Until 29.11.2026 this branch put the
      // FICTITIOUS demo rows on the production screen whenever the read came
      // back empty or failed. Sample data exists only in demo mode now; outside
      // it, a failure keeps what was last loaded and says so (`error`).
      if (!err && rows) {
        reportRead('payments', null)
        // Build id→name lookup for supplier display
        const suppMap: Record<string, string> = {}
        for (const s of suppRows ?? []) suppMap[s.id] = s.name

        setData(rows.map(r => ({
          ...r,
          id:          String(r.id),
          supplier_id: r.supplier_id ?? '',
          supplier:    suppMap[r.supplier_id] ?? '',
          amount:      Number(r.amount ?? 0),
          // renamed columns: DB name → frontend name
          type:        r.payment_type ?? '',
          date:        r.payment_date ?? '',
          ref:         r.reference    ?? '',
          valueDate:   r.value_date   ?? null,
          notes:       r.notes        ?? '',
          status:      r.status       as PaymentStatus ?? 'pending',
          bizboxExportedAt: r.bizbox_exported_at ?? null,
          createdAt:        r.created_at ?? null,
        })) as Payment[])
        setError(null)
      } else {
        console.warn('[usePayments] read failed:', err)
        reportRead('payments', err?.message ?? 'read failed')
        if (DEMO_MODE) setData(FALLBACK_PAYMENTS)
        else setError(`לא ניתן לטעון את הנתונים — ${err?.message ?? 'שגיאה לא ידועה'}`)
      }
    } catch (e) {
      console.warn('[usePayments] read threw:', e)
      reportRead('payments', e instanceof Error ? e.message : String(e))
      if (DEMO_MODE) setData(FALLBACK_PAYMENTS)
      else setError(`לא ניתן לטעון את הנתונים — ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])


  useEffect(() => subscribe(['payments'], load), [load])

  // bizboxExportedAt מוחרג: החותמת נכתבת רק דרך mark-bizbox-exported, לא ביצירה
  /**
   * Record a payment.
   *
   * Returns `needsChoice` when the supplier already has a payment of the same
   * amount for the same VALUE date — the date the money actually leaves. Nothing
   * was written when it does, so the screen must ASK and then repeat the call
   * with `force: true`. Same contract as `useDeliveryNotes.create`, deliberately:
   * two identical payments are possible, so a person decides, and a silent
   * second row is the one outcome ruled out.
   */
  const create = async (
    body: Omit<Payment, 'id' | 'bizboxExportedAt' | 'createdAt'> & { force?: boolean },
  ): Promise<{ needsChoice?: boolean; duplicate?: TwinPayment }> => {
    console.log('[usePayments] create payload:', body)
    try {
      const res = await api.post('/payments', body) as
        { needsChoice?: boolean; duplicate?: TwinPayment }
      console.log('[usePayments] create response:', res)
      // The question came back — nothing was saved, so do NOT reload and do not
      // report success.
      if (res?.needsChoice) return res
      await load()
      return {}
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[usePayments] create error:', msg)
      setError(`שגיאה בשמירה - הנתונים לא נשמרו: ${msg}`)
      throw err
    }
  }

  const update = async (id: string, body: Partial<Payment>) => {
    console.log('[usePayments] update payload:', { id, ...body })
    try {
      const res = await api.put(`/payments/${id}`, body)
      console.log('[usePayments] update response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[usePayments] update error:', msg)
      setError(`שגיאה בשמירה - הנתונים לא נשמרו: ${msg}`)
      throw err
    }
  }

  const cancel = async (id: string) => {
    console.log('[usePayments] cancel id:', id)
    try {
      const res = await api.put(`/payments/${id}/cancel`, {})
      console.log('[usePayments] cancel response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[usePayments] cancel error:', msg)
      setError(`שגיאה בביטול: ${msg}`)
      throw err
    }
  }

  const markBizboxExported = async (ids: string[]) => {
    console.log('[usePayments] markBizboxExported ids:', ids)
    try {
      const res = await api.post('/payments/mark-bizbox-exported', { ids })
      console.log('[usePayments] markBizboxExported response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[usePayments] markBizboxExported error:', msg)
      setError(`שגיאה בסימון ייצוא לביזבוקס: ${msg}`)
      throw err
    }
  }

  // מחיקה קשיחה — שונה מ-cancel (שמסמן סטטוס בלבד); השורה נמחקת מה-DB
  const remove = async (id: string) => {
    console.log('[usePayments] delete id:', id)
    try {
      const res = await api.delete(`/payments/${id}`)
      console.log('[usePayments] delete response:', res)
      await load()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[usePayments] delete error:', msg)
      setError(`שגיאה במחיקה: ${msg}`)
      throw err
    }
  }

  return { data, loading, error, create, update, cancel, remove, markBizboxExported }
}

/**
 * A payment as the row `lib/matching` reads (snake_case, the DB's names). The
 * hook spreads the raw row into each Payment, so any other column the rule
 * looks at (`cancelled_at`) rides along untouched.
 */
export function paymentRow(p: Payment): Record<string, unknown> {
  return {
    ...(p as unknown as Record<string, unknown>),
    id: p.id,
    supplier_id: p.supplier_id,
    amount: p.amount,
    payment_date: p.date,
    status: p.status,
    created_at: p.createdAt,
  }
}
