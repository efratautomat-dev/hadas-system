import { useMemo } from 'react'
import { useInvoicePayments } from './useInvoicePayments'
import { useMatchingStart } from './useMatchingStart'
import { usePayments, type Payment } from './usePayments'
import { paidState, type InvoicePaymentLink, type PaidState } from '../lib/matching'
import { invoiceAsRow } from '../lib/supplierTimeline'
import type { Invoice } from '../data/mockData'

// The data behind "שולם" (05.11 §12) — see components/shared/PaidMark.tsx.
// Call once per screen and hand it to every PaidCell, never once per row.

export const PRE_TRACKING_BG = 'var(--ds-cat-violet)'

/** A payment as a person names it — method, date, amount — never its row id
 *  (`pay_p1` means nothing to anyone; 06.11). Falls back to the reference the
 *  bank printed, then to a plain "תשלום" when the payment is not loaded. */
export function paymentLabel(p: Payment | undefined): string {
  if (!p) return 'תשלום'
  const d = /^\d{4}-\d{2}-\d{2}/.test(p.date) ? `${p.date.slice(8, 10)}/${p.date.slice(5, 7)}` : p.date
  const amt = Number.isFinite(p.amount) ? `₪${Math.abs(p.amount).toLocaleString('he-IL')}` : ''
  return [p.type, d, amt].filter(Boolean).join(' ')
}

export interface PaidMarks {
  stateOf: (inv: Invoice) => PaidState
  links: InvoicePaymentLink[]
  payments: Payment[]
  startDate: string | null
  link: (invoiceId: string, paymentId: string | null, paidDate?: string) => Promise<unknown>
  unlink: (invoiceId: string, paymentId: string | null) => Promise<unknown>
}

export function usePaidMarks(): PaidMarks {
  const { links, link, unlink } = useInvoicePayments()
  const { startDate } = useMatchingStart()
  const { data: payments } = usePayments()
  return useMemo(() => ({
    stateOf: (inv: Invoice) => paidState(invoiceAsRow(inv), links, startDate),
    links, payments, startDate, link, unlink,
    // link/unlink are plain wrappers over api; they never change meaning.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [links, payments, startDate])
}

