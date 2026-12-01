import { useState, useEffect, useCallback, useMemo, type ReactNode } from 'react'
import { readAll } from '../../lib/readAll'
import { supabase } from '../../lib/supabase'
import { subscribe } from '../../lib/dataBus'
import { useInvoices } from '../../hooks/useInvoices'
import { useDeliveryNotes } from '../../hooks/useDeliveryNotes'
import { usePayments } from '../../hooks/usePayments'
import { useRecordNotes } from '../../hooks/useRecordNotes'
import { useStatementChecks } from '../../hooks/useStatementChecks'
import { lastActivityBySupplier, byLastActivity, activityWhen, type SupplierActivity } from '../../lib/supplierActivity'
import { statementState, type StatementState } from '../../lib/matching'
import { invoiceAsRow, paymentAsRow } from '../../lib/supplierTimeline'
import { statementChipView } from './statementChip'

// ── The manager's supplier list, ordered by what happened last (DEMO) ────────
//
// A render-prop wrapper so the list screen keeps its markup in one place and
// production — which renders the list WITHOUT this wrapper — issues none of
// these reads. The rule itself lives in `lib/supplierActivity`; the statement
// mark in `lib/matching`.

export interface ListActivity {
  compare: (a: { id: string; name: string }, b: { id: string; name: string }) => number
  activity: Map<string, SupplierActivity>
  statement: (supplierId: string) => StatementState
}

/** `supplier_notes` for every supplier — only the two fields the rule reads. */
function useAllSupplierNotes() {
  const [rows, setRows] = useState<{ supplierId: string; createdAt: string }[]>([])
  const load = useCallback(async () => {
    const { data, error } = await readAll(() => supabase.from('supplier_notes').select('supplier_id, created_at').order('id'))
    if (error) { console.warn('[SupplierListActivity] supplier_notes read failed:', error.message); return }
    setRows(((data ?? []) as Record<string, unknown>[]).map(r => ({
      supplierId: String(r.supplier_id ?? ''), createdAt: String(r.created_at ?? ''),
    })))
  }, [])
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['supplier_notes'], load), [load])
  return rows
}

export function SupplierListActivity({ children }: { children: (act: ListActivity) => ReactNode }) {
  const { data: invoices } = useInvoices()
  const { data: deliveryNotes } = useDeliveryNotes()
  const { data: payments } = usePayments()
  const { notes: recordNotes } = useRecordNotes()
  const supplierNotes = useAllSupplierNotes()
  const { checks } = useStatementChecks()

  const act = useMemo<ListActivity>(() => {
    const activity = lastActivityBySupplier({
      invoices, deliveryNotes,
      payments: payments.filter(p => p.status !== 'cancelled'),
      recordNotes, supplierNotes,
    })
    const invRows = invoices.map(invoiceAsRow)
    const payRows = payments.map(paymentAsRow)
    const cache = new Map<string, StatementState>()
    return {
      activity,
      compare: byLastActivity(activity),
      statement: (id: string) => {
        if (!cache.has(id)) cache.set(id, statementState(id, checks, invRows, payRows))
        return cache.get(id)!
      },
    }
  }, [invoices, deliveryNotes, payments, recordNotes, supplierNotes, checks])

  return <>{children(act)}</>
}

/** "what happened · when", and the statement mark, under a supplier's name. */
export function ActivityLine({ act, supplierId, compact = false }: { act: ListActivity; supplierId: string; compact?: boolean }) {
  const a = act.activity.get(supplierId)
  const st = act.statement(supplierId)
  const chip = statementChipView(st)
  return (
    <div className="flex items-center gap-1.5 flex-wrap" style={{ marginTop: compact ? '2px' : '6px' }}>
      {a ? (
        <span className="truncate" style={{ fontSize: compact ? '11.5px' : '12.5px', color: 'var(--ds-text-2)' }}>
          {a.label} · {activityWhen(a.at)}
        </span>
      ) : (
        <span style={{ fontSize: compact ? '11.5px' : '12.5px', color: 'var(--ds-muted)' }}>אין פעילות</span>
      )}
      {st.kind !== 'never' && (
        <span className="rounded-md font-bold" title="מצב בדיקת הכרטסת"
          style={{ fontSize: '11px', padding: '1px 7px', whiteSpace: 'nowrap', ...chip.style }}>
          כרטסת: {chip.label}
        </span>
      )}
    </div>
  )
}
