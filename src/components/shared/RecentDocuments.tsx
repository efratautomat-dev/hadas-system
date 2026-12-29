import { isCapturedInvoice } from '../../lib/supplierTimeline'
import { useMemo } from 'react'
import { useInvoices } from '../../hooks/useInvoices'
import { useDeliveryNotes } from '../../hooks/useDeliveryNotes'
import { todayIso, daysBetween } from '../../lib/clock'

// ── "מסמכים אחרונים שהגיעו" ──────────────────────────────────────────────────
//
// The owner's rule (31.10): the three newest documents, and none older than a
// week. Every kind except supplier statements. For the manager it is general;
// for an employee it lives inside a supplier — pass `supplierId`.
//
// `hideAmounts` for employees. The amounts are already empty for her (the `_v`
// views mask them); hiding the column too keeps an empty cell from reading as
// "₪0".

export type RecentDoc = {
  kind: 'invoice' | 'credit' | 'delivery'
  id: string
  supplierId: string
  supplier: string
  number: string
  enteredAt: string
  source: string
  amount: number | null
}

const formatILS = (n: number) =>
  `₪${n.toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const MAX = 3
const WINDOW_DAYS = 7

const KIND_LABEL: Record<RecentDoc['kind'], string> = { invoice: 'חשבונית', credit: 'זיכוי', delivery: 'תעודת משלוח' }
const KIND_STYLE: Record<RecentDoc['kind'], { color: string; background: string }> = {
  invoice:  { color: 'var(--ds-st-open)', background: 'var(--ds-tint-open)' },
  credit:   { color: 'var(--brand-primary-dark)', background: 'var(--ds-tint-error)' },
  delivery: { color: 'var(--ds-st-wait)', background: 'var(--ds-tint-wait)' },
}

const SOURCE: Record<string, string> = { email: 'מהמייל', photo: 'צולמה', manual: 'הוקלדה', sheet: 'דף בכתב יד' }

function useRecentDocuments(supplierId?: string | null): RecentDoc[] {
  const { data: invoices } = useInvoices()
  const { data: notes } = useDeliveryNotes()
  return useMemo(() => {
    const today = todayIso()
    const docs: RecentDoc[] = []
    for (const i of invoices) {
      if (i.isDuplicate) continue
      docs.push({
        // Not by sign alone: an employee's amount is masked (see Invoice.is_credit).
        kind: (i.amount < 0 || i.invoice_type === 'זיכוי' || i.is_credit === true) ? 'credit' : 'invoice',
        id: i.id, supplierId: i.supplierId, supplier: i.supplier,
        number: i.invoiceNumber,
        enteredAt: i.createdAt || i.emailReceivedAt || '',
        source: isCapturedInvoice(i) ? 'צולמה' : i.senderEmail ? 'מהמייל' : '',
        amount: i.amount,
      })
    }
    for (const n of notes) {
      const src = (n as { intakeSource?: string }).intakeSource ?? ''
      if (src === 'order' || src === 'invoice' || n.isDuplicate) continue
      docs.push({
        kind: 'delivery',
        id: n.id, supplierId: n.supplierId, supplier: n.supplierName,
        number: (n as { noteNumber?: string }).noteNumber ?? '',
        enteredAt: n.createdAt || n.receivedAt || n.isoDate || '',
        source: SOURCE[src] ?? (n.source === 'email' ? 'מהמייל' : ''),
        amount: n.amount ?? null,
      })
    }
    return docs
      .filter(d => !supplierId || d.supplierId === supplierId)
      .filter(d => {
        const age = daysBetween(d.enteredAt, today)
        return age !== null && age >= 0 && age <= WINDOW_DAYS
      })
      .sort((a, b) => b.enteredAt.localeCompare(a.enteredAt))
      .slice(0, MAX)
  }, [invoices, notes, supplierId])
}

export function RecentDocuments({ supplierId, hideAmounts, onOpen, title = 'מסמכים אחרונים שהגיעו' }: {
  supplierId?: string | null
  hideAmounts: boolean
  onOpen: (doc: RecentDoc) => void
  title?: string
}) {
  const docs = useRecentDocuments(supplierId)
  return (
    <section className="rounded-2xl border bg-white p-4" style={{ borderColor: 'var(--ds-border)' }} dir="rtl">
      <div className="flex items-baseline justify-between gap-2 flex-wrap mb-3">
        <h2 className="text-base font-extrabold m-0">{title}</h2>
        <span className="text-xs" style={{ color: 'var(--ds-text-2)' }}>3 אחרונים · עד שבוע אחורה</span>
      </div>
      {docs.length === 0 ? (
        <div className="text-sm" style={{ color: 'var(--ds-text-2)' }}>לא הגיעו מסמכים בשבוע האחרון</div>
      ) : (
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          {docs.map(d => (
            <button
              key={`${d.kind}:${d.id}`}
              type="button"
              onClick={() => onOpen(d)}
              className="text-right rounded-xl border p-3 flex flex-col gap-1 hover:bg-gray-50"
              style={{ borderColor: 'var(--ds-border)', minHeight: 44 }}
            >
              <span className="text-xs font-bold rounded px-2 py-0.5 self-start" style={KIND_STYLE[d.kind]}>{KIND_LABEL[d.kind]}</span>
              {!supplierId && <span className="font-bold">{d.supplier}</span>}
              <span className="text-sm" style={{ color: 'var(--ds-text-2)' }}>
                {[d.number && `מס׳ ${d.number}`, d.enteredAt.slice(0, 10).split('-').reverse().join('.'), d.source].filter(Boolean).join(' · ')}
              </span>
              {!hideAmounts && d.amount != null && <span className="text-sm font-bold">{formatILS(d.amount)}</span>}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
