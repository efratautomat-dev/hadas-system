import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { subscribe } from '../lib/dataBus'
import { PAY_AUTO_KEY, MATCHING_LAST_RUN_KEY, parseLastRun, type MatchingRun, type PaymentReject } from '../lib/matching'

// ── The weekly matching job, as Settings → התאמות sees it (17.11.2026) ──────
//
//   payment_auto_match  'off' stops the payment half of the job (default: on)
//   matching_last_run   JSON { at, payments, deliveries, credits } of the last run
//   invoice_payment_rejects  pairs she undid after the job made them (written by
//                            DELETE /invoice-payments, so it moves with invoice_payments)
// Manager-only screen; app_settings is readable by anyone signed in and written
// only by a manager (RLS). The rejects table is manager-only like
// invoice_payments — a read error leaves the list empty and says so in the console.
export function useMatchingJob() {
  const [autoOn, setAutoOn] = useState(true)
  const [lastRun, setLastRun] = useState<MatchingRun | null>(null)
  const [rejects, setRejects] = useState<PaymentReject[]>([])

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('app_settings').select('key, value').in('key', [PAY_AUTO_KEY, MATCHING_LAST_RUN_KEY])
    // Unreadable is not "on, never run": keep what was shown and say so.
    if (error) { reportRead('matching', error.message); return }
    const rows = (data ?? []) as { key: string; value: string | null }[]
    setAutoOn(String(rows.find(r => r.key === PAY_AUTO_KEY)?.value ?? '') !== 'off')
    setLastRun(parseLastRun(rows.find(r => r.key === MATCHING_LAST_RUN_KEY)?.value))
    const rj = await supabase.from('invoice_payment_rejects').select('invoice_id, payment_id')
    // Keep the last list: emptied, every pair she undid would be offered again.
    if (rj.error) { console.warn('[useMatchingJob] rejects read failed:', rj.error.message); reportRead('matching', rj.error.message); return }
    reportRead('matching', null)
    setRejects(((rj.data ?? []) as Record<string, unknown>[]).map(r => ({ invoice_id: String(r.invoice_id), payment_id: String(r.payment_id) })))
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['invoice_payments'], load), [load])

  const saveAutoOn = async (on: boolean) => {
    const { error } = await supabase.from('app_settings').upsert(
      { key: PAY_AUTO_KEY, value: on ? 'on' : 'off', updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    )
    if (error) throw error
    setAutoOn(on)
  }

  /** One run now — the same job the weekly schedule runs. */
  const runNow = async () => {
    const res = await api.post('/matching/run', {}) as (Partial<MatchingRun> & { linked?: number; reason?: string }) | null
    await load()
    return res
  }

  return { autoOn, lastRun, rejects, saveAutoOn, runNow, reload: load }
}
