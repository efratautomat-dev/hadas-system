import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { supabase } from '../lib/supabase'
import { MATCHING_START_KEY } from '../lib/matching'

// ── The day matching starts counting ─────────────────────────────────────────
//
// Before it, invoices read "paid before tracking began" and deliveries never
// count as open — eight months of history would otherwise arrive as eight
// months of work. Null = not set, and then nothing is matched at all: a start
// date nobody chose is a decision nobody made.
export function useMatchingStart() {
  const [startDate, setStartDate] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('app_settings').select('value').eq('key', MATCHING_START_KEY).maybeSingle()
    // Unreadable is not "no start date": keep what was shown, and say so.
    if (error) { reportRead('matching', error.message); return }
    const v = String((data as { value?: string } | null)?.value ?? '').trim()
    setStartDate(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
  }, [])

  useEffect(() => { load() }, [load])

  const save = async (iso: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error('תאריך לא תקין')
    const { error } = await supabase.from('app_settings').upsert(
      { key: MATCHING_START_KEY, value: iso, updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    )
    if (error) throw error
    setStartDate(iso)
  }

  return { startDate, save, reload: load }
}
