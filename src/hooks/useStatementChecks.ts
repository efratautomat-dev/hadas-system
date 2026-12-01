import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { subscribe } from '../lib/dataBus'
import type { StatementCheck } from '../lib/matching'

// ── Her manual "תואם" / "לא תואם" per supplier ───────────────────────────────
//
// Every mark is kept (it is the history); the newest one counts. Whether it
// still holds is computed by `statementState` from the movements that entered
// after it — the system never decides a match from the amounts.
export function useStatementChecks() {
  const [checks, setChecks] = useState<StatementCheck[]>([])

  const load = useCallback(async () => {
    const { data, error } = await readAll(() => supabase.from('statement_checks').select('*').order('id'))
    if (error) { console.warn('[useStatementChecks] read failed:', error.message); reportRead('statement_checks', error.message); return }
    reportRead('statement_checks', null)
    setChecks(((data ?? []) as Record<string, unknown>[]).map(r => ({
      supplier_id: String(r.supplier_id),
      status: r.status === 'mismatch' ? 'mismatch' : 'match',
      checked_at: String(r.checked_at ?? ''),
      checked_by: String(r.checked_by ?? ''),
    })))
  }, [])

  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['statement_checks'], load), [load])

  const mark = (supplierId: string, status: 'match' | 'mismatch') =>
    api.put('/statement-checks', { supplierId, status })

  return { checks, mark }
}
