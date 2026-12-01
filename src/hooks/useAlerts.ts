import { useState, useEffect, useCallback } from 'react'
import { publishWarnings } from '../lib/serverWarnings'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import type { Alert, AlertType, AlertStatus } from '../data/mockData'
import { mockAlerts } from '../data/mockData'
import { tierAllowsAlert } from '../lib/tiers'
import { loadDisabledAlertTypes } from '../lib/alertPrefs'
import { subscribe, notify } from '../lib/dataBus'
import { DEMO_MODE } from '../lib/demo'

function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('he-IL', {
      day: '2-digit', month: '2-digit', year: 'numeric',
    })
  } catch {
    return iso
  }
}

export function useAlerts() {
  const [data, setData]       = useState<Alert[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const [{ data: rows, error }, disabled] = await Promise.all([
        // Handled alerts are filtered IN THE QUERY, not after it. They stay in the
        // table forever, and PostgREST answers at most 1000 rows — so filtering in
        // JS meant that once the table passed 1000, the oldest OPEN alerts fell
        // off the screen, the counters and the badge. (`live` below still runs:
        // the demo client treats .neq as a no-op.)
        readAll(() => supabase.from('alerts').select('*').neq('status', 'resolved').order('created_at', { ascending: false }).order('id')),
        loadDisabledAlertTypes(),
      ])
      // Tier AND her own switches (Settings → התראות) — one predicate, applied
      // here and only here. A type she turned off is gone from the feed, the
      // screen, every counter and the badge at once; a type with no switch
      // stays visible (alertPrefs.ts).
      const shown = (type: string) => tierAllowsAlert(type) && !disabled.has(type)
      // Handled (טופל) alerts are hidden everywhere (owner, 28.11.2026): the
      // screen, its counters, the bell, the dashboard feed. Dropped here, at the
      // one source, for the same reason the tier filter is.
      const live = (status: unknown) => status !== 'resolved'

      // No open alerts is a real answer, not a reason to show sample data. With
      // handled alerts filtered in the query, an empty result is the normal state
      // of a tidy inbox — and the old `rows.length > 0` test would have put the
      // FICTITIOUS mockAlerts on the production screen exactly then.
      if (!error && rows) {
        reportRead('alerts', null)
        setData(
          // Tier filter lives HERE, at the single source every consumer reads —
          // the dashboard feed, the alerts screen, its status counters and the
          // sidebar badge. Filtering at each call site would let one of them
          // drift and quietly surface a feature the viewer's tier excludes.
          rows.filter((r) => shown(r.type as string) && live(r.status)).map((r) => {
            const payload = (r.payload ?? r.details) as Record<string, unknown> | null
            return {
              id:          String(r.id),
              // No default of 'duplicate_invoice': a typeless row is not a duplicate,
              // and saying so would put a red כפילות badge on something nobody
              // classified. An empty type falls through to the gray raw-label badge.
              type:        (r.type as AlertType) ?? '',
              date:        r.created_at ? fmtDate(r.created_at as string) : '',
              description: String(r.message ?? ''),
              status:      ((r.status === 'unread' ? 'new' : r.status) ?? (r.resolved ? 'resolved' : 'new')) as AlertStatus,
              supplier:    payload?.typedSupplierName as string | undefined,
              relatedId:   undefined,
              payload:     payload ?? undefined,
            } satisfies Alert
          }),
        )
      } else {
        // A failed read keeps whatever was last loaded. Sample data only in demo.
        console.warn('[useAlerts] alerts read failed:', error)
        reportRead('alerts', error?.message ?? 'read failed')
        if (DEMO_MODE) setData(mockAlerts.filter((a) => shown(a.type) && live(a.status)))
      }
    } catch (e) {
      console.warn('[useAlerts] alerts read threw:', e)
      reportRead('alerts', e instanceof Error ? e.message : String(e))
      if (DEMO_MODE) setData(mockAlerts.filter((a) => a.status !== 'resolved'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])


  useEffect(() => subscribe(['alerts'], load), [load])

  // supabase-js RETURNS its error, it does not throw it — so each write below
  // checks it. On failure the optimistic change is rolled back by reloading the
  // truth; on success every other copy of this hook (SupplierDetail, …) is told,
  // the same wire api.call() uses. Demo writes are no-ops in the stub, so a
  // reload there would only undo the optimistic change — the demo stays local.
  const settle = async (error: unknown, what: string): Promise<boolean> => {
    if (error) {
      console.warn(`[useAlerts] ${what} failed — rolling back:`, error)
      publishWarnings(['השינוי בהתראה לא נשמר — היא חזרה למצבה הקודם. נסי שוב.'])
      await load()
      return false
    }
    if (!DEMO_MODE) notify(['alerts'])
    return true
  }

  const markRead = async (id: string) => {
    // Optimistic update first. A resolved alert is never downgraded to "read" —
    // opening it is not the same as reopening it.
    setData((prev) => prev.map((a) => a.id === id && a.status !== 'resolved' ? { ...a, status: 'read' as AlertStatus } : a))
    const { error } = await supabase.from('alerts').update({ status: 'read' }).eq('id', id).neq('status', 'resolved')
    return settle(error, 'markRead')
  }

  const markResolved = async (id: string) => {
    // Handled = gone from every list at once (see load).
    setData((prev) => prev.filter((a) => a.id !== id))
    // status and resolved_at move together. No `resolved` boolean: the live table
    // dropped that early-migration column (docs/02-DATA-MODEL.md, alerts drift
    // note), and writing an unknown column fails the whole update.
    const { error } = await supabase.from('alerts')
      .update({ status: 'resolved', resolved_at: new Date().toISOString() })
      .eq('id', id)
    return settle(error, 'markResolved')
  }

  const remove = async (id: string) => {
    setData((prev) => prev.filter((a) => a.id !== id))
    const { error } = await supabase.from('alerts').delete().eq('id', id)
    return settle(error, 'remove')
  }

  return { data, loading, markRead, markResolved, remove, reload: load }
}
