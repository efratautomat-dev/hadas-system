import type { Alert } from '../data/mockData'

/**
 * The open duplicate alerts a settled pair answers — one rule for every place a
 * pair can be settled (the invoices screen, the supplier card; DOC-04, 30.11).
 *
 * By invoice id only (invoiceId, existingInvoiceId, duplicateInvoiceId,
 * relatedId), or by supplier + number. NOT by Gmail message id: one email can
 * carry two invoices, each with its own duplicate alert, and settling one pair
 * must not close the other undecided.
 */
export function duplicateAlertsFor(
  alerts: Alert[],
  pair: { ids: string[]; invoiceNumber: string; supplierId: string },
): string[] {
  const out: string[] = []
  for (const a of alerts) {
    const t = a.type as string
    if (t !== 'duplicate_invoice' && t !== 'invoice_duplicate') continue
    if (a.status === 'resolved') continue
    const p = (a.payload ?? {}) as Record<string, unknown>
    const ids = [p.invoiceId, p.existingInvoiceId, p.duplicateInvoiceId, a.relatedId]
    const matchesId   = pair.ids.some(id => !!id && ids.includes(id))
    const matchesPair = !!pair.invoiceNumber && p.invoiceNumber === pair.invoiceNumber && p.supplierId === pair.supplierId
    if (matchesId || matchesPair) out.push(a.id)
  }
  return out
}
