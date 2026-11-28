import { useCallback, useMemo } from 'react'
import { useDeliveryNotes } from '../../hooks/useDeliveryNotes'
import { useInvoices } from '../../hooks/useInvoices'
import { useDeliveryLinks } from '../../hooks/useDeliveryLinks'
import { useMatchingStart } from '../../hooks/useMatchingStart'
import { rankInvoices, bestSuggestion, invoiceRow, noteRow, type Suggestion } from '../../lib/dnSuggest'
import { isOpenDelivery, matchDeliveries, type DnLink } from '../../lib/matching'
import { todayIso } from '../../lib/clock'
import type { DeliveryNote, Invoice } from '../../data/mockData'

/** Where a note stands under the matching rule (31.10.2026). */
export type NoteMatchState =
  /** Closed — a link is final (owner, 28.11); undone with "ביטול קישור". */
  | { kind: 'linked'; invoice: Invoice | null; invoiceId: string; auto: boolean }
  /** Exactly one candidate on both sides — the rule links it on its next run. */
  | { kind: 'unique'; invoice: Invoice }
  /** Two or more candidates (or two notes for one invoice) — her choice. */
  | { kind: 'ambiguous'; candidates: Invoice[] }
  /** Open, nothing fits yet. */
  | { kind: 'open' }
  /** Before the start date, an order/invoice placeholder, or settled by receipt. */
  | { kind: 'untracked' }

/**
 * The note ↔ invoice state the new screens share (DEMO ONLY, 26.10.2026):
 * which invoice a note is LOCKED to (the existing link table), which one the
 * system SUGGESTS when none is, and the two writes that change it.
 */
export function useNoteMatching() {
  const notesApi = useDeliveryNotes()
  const { data: invoices } = useInvoices()
  const { data: links, loading: linksLoading, invoicesFor, deliveriesFor, linkFor, reload: reloadLinks } = useDeliveryLinks()
  const { startDate } = useMatchingStart()

  const invById = useMemo(() => new Map(invoices.map(i => [i.id, i])), [invoices])
  const noteById = useMemo(() => new Map(notesApi.data.map(n => [n.id, n])), [notesApi.data])

  const lockedNoteFor = useCallback(
    (invoiceId: string) => links.find(l => l.invoiceId === invoiceId)?.deliveryNoteId ?? null,
    [links])

  const lockedInvoice = useCallback((noteId: string): Invoice | null => {
    const id = invoicesFor(noteId)[0]
    return id ? invById.get(id) ?? null : null
  }, [invoicesFor, invById])

  const ranked = useCallback(
    (note: DeliveryNote): Suggestion[] => rankInvoices(note, invoices, lockedNoteFor),
    [invoices, lockedNoteFor])

  const suggestion = useCallback(
    (note: DeliveryNote): Suggestion | null => (lockedInvoice(note.id) ? null : bestSuggestion(ranked(note))),
    [lockedInvoice, ranked])

  // ── The rule's view (demo): open / unique / ambiguous / linked ────────────
  const dnLinks = useMemo<DnLink[]>(() => links.map(l => ({
    delivery_note_id: l.deliveryNoteId, invoice_id: l.invoiceId,
    created_at: l.createdAt ?? undefined, matched_by: l.matchedBy ?? null,
  })), [links])

  const ruleRun = useMemo(() => {
    if (!startDate) return { unique: new Map<string, string>(), ambiguous: new Map<string, string[]>() }
    const res = matchDeliveries({
      notes: notesApi.data.map(noteRow),
      invoices: invoices.map(invoiceRow),
      links: dnLinks,
      startDate,
      now: todayIso(),
    })
    return {
      unique: new Map(res.add.map(a => [a.delivery_note_id, a.invoice_id])),
      ambiguous: new Map(res.ambiguous.map(a => [String(a.note.id), a.candidates.map(c => String(c.id))])),
    }
  }, [notesApi.data, invoices, dnLinks, startDate])

  const matchState = useCallback((note: DeliveryNote): NoteMatchState => {
    const invId = invoicesFor(note.id)[0] ?? note.linkedInvoiceId
    if (invId) {
      return {
        kind: 'linked', invoiceId: invId, invoice: invById.get(invId) ?? null,
        auto: linkFor(note.id, invId)?.matchedBy === 'auto',
      }
    }
    if (!isOpenDelivery(noteRow(note), dnLinks, startDate)) return { kind: 'untracked' }
    const u = ruleRun.unique.get(note.id)
    const ui = u ? invById.get(u) : undefined
    if (ui) return { kind: 'unique', invoice: ui }
    const amb = ruleRun.ambiguous.get(note.id)
    if (amb) return { kind: 'ambiguous', candidates: amb.map(id => invById.get(id)).filter((i): i is Invoice => !!i) }
    return { kind: 'open' }
  }, [invoicesFor, invById, linkFor, dnLinks, startDate, ruleRun])

  /**
   * When this note last CHANGED in a way she should notice: its newest link, or
   * when it entered the system. The lists sort on it, so a note linked just now
   * rises to the top even when its document is weeks old (owner, 28.11).
   */
  const recency = useCallback((note: DeliveryNote): string => {
    const linked = links.filter(l => l.deliveryNoteId === note.id).map(l => l.createdAt ?? '').sort().pop() ?? ''
    const entered = note.createdAt || note.receivedAt || note.isoDate || ''
    return linked > entered ? linked : entered
  }, [links])

  const lock = async (noteId: string, invoiceId: string) => {
    await notesApi.link(noteId, invoiceId)
    await reloadLinks()
  }
  const unlock = async (noteId: string) => {
    await notesApi.unlink(noteId)
    await reloadLinks()
  }

  return {
    notes: notesApi.data, notesApi, invoices, invById, noteById,
    lockedInvoice, suggestion, ranked, lock, unlock, deliveriesFor, lockedNoteFor,
    startDate, dnLinks, matchState, linkFor, recency, links, linksLoading,
  }
}

export type NoteMatching = ReturnType<typeof useNoteMatching>
