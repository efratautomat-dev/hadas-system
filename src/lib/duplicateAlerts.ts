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

/**
 * Invoices a duplicate decision is still WAITING on: the ids an open (not
 * resolved) duplicate alert points at (owner, 01.12.2026).
 *
 * `is_duplicate` alone is not "waiting": the old system marked a duplicate and
 * excluded it from the balance — that WAS the answer — and 28 such rows came
 * over with no alert. Counted as open work they filled the banner and the home
 * screen with decisions already taken. A pair is open while its alert is;
 * marking the alert handled, or answering in the comparison window, closes it.
 */
export function pendingDuplicateIds(alerts: Alert[]): Set<string> {
  const out = new Set<string>()
  for (const a of alerts) {
    const t = a.type as string
    if (t !== 'duplicate_invoice' && t !== 'invoice_duplicate') continue
    if (a.status === 'resolved') continue
    const p = (a.payload ?? {}) as Record<string, unknown>
    for (const v of [p.invoiceId, p.existingInvoiceId, p.duplicateInvoiceId, a.relatedId]) {
      if (v) out.add(String(v))
    }
  }
  return out
}
