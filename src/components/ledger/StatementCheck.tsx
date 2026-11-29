import { useMemo, useState } from 'react'
import { CheckCircle2, XCircle } from 'lucide-react'
import { useStatementChecks } from '../../hooks/useStatementChecks'
import { statementState } from '../../lib/matching'
import { statementChipView } from './statementChip'
import { invoiceAsRow, paymentAsRow } from '../../lib/supplierTimeline'
import { isoToDisplay } from '../../lib/dates'
import type { Invoice } from '../../data/mockData'
import type { Payment } from '../../hooks/usePayments'

// ── Her manual statement check, on the supplier card (demo) ──────────────────
//
// The owner (31.10): the system never decides that a statement matches. She
// checks it and says so; the mark holds until a new invoice or payment enters
// for that supplier, and then it reads "לא תואם · N תנועות חדשות" — the list of
// exactly what she has not looked at yet. The automatic balance comparison
// stays on the tab, as information only.

function useSupplierStatementState(supplierId: string, invoices: Invoice[], payments: Payment[]) {
  const { checks, mark } = useStatementChecks()
  const state = useMemo(() => statementState(
    supplierId,
    checks,
    invoices.filter(i => i.supplierId === supplierId).map(invoiceAsRow),
    payments.filter(p => p.supplier_id === supplierId).map(paymentAsRow),
  ), [supplierId, checks, invoices, payments])
  return { state, mark }
}

/** The header chip. Clicking it goes to the statements tab. */
export function StatementStatusChip({ supplierId, invoices, payments, onClick }: {
  supplierId: string
  invoices: Invoice[]
  payments: Payment[]
  onClick: () => void
}) {
  const { state } = useSupplierStatementState(supplierId, invoices, payments)
  const view = statementChipView(state)
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-lg font-bold flex-shrink-0 inline-flex items-center gap-1.5"
      style={{ fontSize: '13px', padding: '5px 12px', minHeight: '32px', cursor: 'pointer', fontFamily: 'inherit', ...view.style }}
      title="מצב בדיקת הכרטסת — לחיצה פותחת את לשונית התאמת כרטסת"
    >
      כרטסת: {view.label}
    </button>
  )
}

const fmtStamp = (iso: string) => {
  if (!iso) return ''
  const d = isoToDisplay(iso.slice(0, 10))
  const t = iso.length > 11 ? iso.slice(11, 16) : ''
  return t ? `${d} ${t}` : d
}

/** The top of the statements tab: her two buttons, her last mark, what is new since. */
export function StatementCheckPanel({ supplierId, invoices, payments, onOpenInvoice, onOpenPayment }: {
  supplierId: string
  invoices: Invoice[]
  payments: Payment[]
  onOpenInvoice?: (id: string) => void
  onOpenPayment?: (id: string) => void
}) {
  const { state, mark } = useSupplierStatementState(supplierId, invoices, payments)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const view = statementChipView(state)

  const doMark = async (status: 'match' | 'mismatch') => {
    setBusy(true)
    setErr(null)
    try { await mark(supplierId, status) }
    catch (e) { setErr(e instanceof Error ? e.message : 'השמירה נכשלה') }
    finally { setBusy(false) }
  }

  const invById = new Map(invoices.map(i => [i.id, i]))
  const payById = new Map(payments.map(p => [p.id, p]))
  const newRows = state.kind === 'stale' ? state.newRows : []

  return (
    <div className="px-5 py-4 border-b space-y-3" style={{ borderColor: 'var(--ds-border)' }} dir="rtl">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-lg font-bold" style={{ fontSize: '13px', padding: '5px 12px', ...view.style }}>{view.label}</span>
        {state.kind !== 'never' && (
          <span className="text-gray-500" style={{ fontSize: '12.5px' }}>
            נבדק לאחרונה {fmtStamp(state.check.checked_at)}{state.check.checked_by ? ` · ${state.check.checked_by}` : ''}
          </span>
        )}
        <span className="flex-1" />
        <button
          type="button" disabled={busy} onClick={() => doMark('match')}
          className="inline-flex items-center gap-1.5 rounded-xl font-bold disabled:opacity-50"
          style={{ minHeight: '44px', padding: '0 16px', background: 'var(--ds-st-done)', color: 'white', fontSize: '14px' }}
        >
          <CheckCircle2 className="w-4 h-4" /> בדקתי · תואם
        </button>
        <button
          type="button" disabled={busy} onClick={() => doMark('mismatch')}
          className="inline-flex items-center gap-1.5 rounded-xl font-bold disabled:opacity-50"
          style={{ minHeight: '44px', padding: '0 16px', background: 'white', color: 'var(--ds-cat-orange)', border: '1px solid var(--ds-cat-orange-line)', fontSize: '14px' }}
        >
          <XCircle className="w-4 h-4" /> בדקתי · לא תואם
        </button>
      </div>
      {err && <p style={{ fontSize: '12.5px', color: 'var(--ds-st-error)' }}>{err}</p>}
      {newRows.length > 0 && (
        <div className="rounded-xl" style={{ border: '1px solid var(--ds-cat-orange-line)', background: 'var(--ds-cat-orange-bg)' }}>
          <p className="px-3 py-2 font-bold" style={{ fontSize: '13px', color: 'var(--ds-cat-orange)' }}>
            תנועות שנכנסו מאז הבדיקה האחרונה
          </p>
          {newRows.map(r => {
            const id = String(r.id)
            const inv = invById.get(id)
            const pay = inv ? undefined : payById.get(id)
            const label = inv
              ? `${inv.amount < 0 ? 'זיכוי' : 'חשבונית'} ${inv.invoiceNumber || inv.id}`
              : `תשלום ${id}`
            const date = inv?.invoiceDate || pay?.date || ''
            const amount = inv?.amount ?? pay?.amount ?? 0
            const open = inv ? onOpenInvoice : onOpenPayment
            return (
              <button
                key={id}
                type="button"
                onClick={open ? () => open(id) : undefined}
                className="w-full flex items-center gap-3 px-3 text-right"
                style={{ minHeight: '44px', borderTop: '1px solid var(--ds-tint-wait)', cursor: open ? 'pointer' : 'default', fontSize: '13.5px' }}
              >
                <span className="font-bold text-gray-700">{label}</span>
                <span className="text-gray-400">{date ? isoToDisplay(date.slice(0, 10)) : ''}</span>
                <span className="mr-auto font-bold text-gray-800">₪{amount.toLocaleString('he-IL')}</span>
              </button>
            )
          })}
        </div>
      )}
      <p className="text-gray-400" style={{ fontSize: '12px' }}>
        ההשוואה האוטומטית של היתרות למטה היא למידע בלבד — ההכרעה אם הכרטסת תואמת היא שלך.
      </p>
    </div>
  )
}
