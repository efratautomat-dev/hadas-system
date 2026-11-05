import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { DN_MATCH_MODE_KEY, DN_HIDE_PENDING_KEY, type DnMatchMode } from '../lib/matching'

// ── How delivery-note matches close (owner, 05.11 §35+37) ────────────────────
//
// Two switches in app_settings, both read by every screen that lists delivery
// notes (the notes page, the supplier card of both roles):
//   dn_match_mode   'pending' (default) — an automatic match waits for her ✓
//                   'auto'              — it closes approved, and hides, at once
//   dn_hide_pending 'true' — also hide the matches still waiting for approval
// Anyone signed in may READ app_settings; only a manager writes it (RLS).
export function useDnSettings() {
  const [mode, setMode] = useState<DnMatchMode>('pending')
  const [hidePending, setHidePending] = useState(false)

  const load = useCallback(async () => {
    const { data } = await supabase.from('app_settings').select('key, value')
      .in('key', [DN_MATCH_MODE_KEY, DN_HIDE_PENDING_KEY])
    const rows = (data ?? []) as { key: string; value: string | null }[]
    const get = (k: string) => String(rows.find(r => r.key === k)?.value ?? '')
    setMode(get(DN_MATCH_MODE_KEY) === 'auto' ? 'auto' : 'pending')
    setHidePending(get(DN_HIDE_PENDING_KEY) === 'true')
  }, [])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load() }, [load])

  const put = async (key: string, value: string) => {
    const { error } = await supabase.from('app_settings').upsert(
      { key, value, updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    )
    if (error) throw error
  }
  const saveMode = async (m: DnMatchMode) => { await put(DN_MATCH_MODE_KEY, m); setMode(m) }
  const saveHidePending = async (v: boolean) => { await put(DN_HIDE_PENDING_KEY, v ? 'true' : 'false'); setHidePending(v) }

  return { mode, hidePending, saveMode, saveHidePending, reload: load }
}
