import { useState, useEffect, useCallback, useRef } from 'react'
import { publishWarnings } from '../lib/serverWarnings'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { subscribe } from '../lib/dataBus'
import { NOTE_SOURCES, enrichRows, refFor, openFor, type NoteOpenIntent, type DerivedNoteRef, type SourceRow } from '../lib/noteSources'
import { useViewerRole } from '../lib/viewerRole'

/** Which screen a note was written on. DERIVED there, never picked by hand. */
export type NoteTag = 'suppliers' | 'payments' | 'statements'

export interface SupplierNote {
  id: string
  supplierId: string
  body: string
  tag: NoteTag
  /** The verified email of whoever wrote it, stamped by the server. */
  authorEmail: string | null
  createdAt: string
  updatedAt: string
}

export const NOTE_TAG_LABEL: Record<NoteTag, string> = {
  suppliers:  'ספק',
  payments:   'תשלומים',
  statements: 'כרטסות',
}

export const NOTE_TAG_STYLE: Record<NoteTag, { bg: string; fg: string }> = {
  suppliers:  { bg: 'var(--brand-active-bg)', fg: 'var(--brand-primary)' },
  payments:   { bg: 'var(--ds-tint-open-2)', fg: 'var(--ds-st-open)' },
  statements: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
}

/**
 * One row in the panel, whichever kind it is.
 *
 * The panel renders a single ordered feed, so both kinds have to be the same
 * shape by the time they reach it. `editable` is the whole difference: a note
 * written in the panel can be changed there, a collected one is edited where it
 * was written and only LINKED to from here.
 */
export interface FeedNote {
  key:       string
  /** 'manual' for a panel note, otherwise the NoteSource key. */
  sourceKey: string
  label:     string
  style:     { bg: string; fg: string }
  body:      string
  /** ISO timestamp, or '' when the record carries no date. */
  date:      string
  editable:  boolean
  /** Present on panel notes — what update()/remove() act on. */
  noteId?:   string
  authorEmail?: string | null
  /** Present on collected notes. */
  ref?:      DerivedNoteRef
  open?:     NoteOpenIntent
  /**
   * A person marked this note dealt with, so the panel folds it.
   *
   * Kept apart from the note itself — the answer lives in `note_handled`, keyed
   * by (source, record). A collected note stays read-only where it was written,
   * and a handled one is still there, one click from being opened again.
   */
  handled:   boolean
  /** What `setHandled` acts on: the row the note came from. */
  recordId:  string
}

/** Newest first. Undated rows sink to the bottom rather than to the top: an
 *  undated note is not "the oldest", it is unplaced, and sorting it into the
 *  distant past would bury real history under it. */
function byDateDesc(a: FeedNote, b: FeedNote): number {
  if (!a.date && !b.date) return 0
  if (!a.date) return 1
  if (!b.date) return -1
  return b.date.localeCompare(a.date)
}

/**
 * The per-supplier note log — a small CRM against a supplier card.
 *
 * Reads go through the anon client (RLS-enforced, manager-only), writes through
 * hadas-api like every other write in the app. Pass `null` when no supplier is in
 * focus: the hook then holds no rows and issues no query, which is what the
 * payments screen needs before a row is opened.
 *
 * Alongside the written notes it collects every OTHER note the system already
 * holds about this supplier, declared in ../lib/noteSources. Those are read-only
 * and carry a link back to the record they came from.
 */
export function useSupplierNotes(supplierId: string | null) {
  const [own, setOwn]         = useState<SupplierNote[]>([])
  // Decides, per collected note, whether its footer may link into the record
  // (an employee gets a payment/statement thread by label only — noteSources).
  const viewer = useViewerRole()
  const [derived, setDerived] = useState<FeedNote[]>([])
  const [handled, setHandledSet] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState<string | null>(null)
  // The supplier the panel is showing NOW. Each of the three reads below checks
  // it after its await: switching A → B quickly let A's slower answer land
  // after B's and put A's notes under B's name.
  const currentId = useRef(supplierId)
  useEffect(() => { currentId.current = supplierId }, [supplierId])
  const stale = (id: string | null) => currentId.current !== id

  const load = useCallback(async () => {
    if (!supplierId) { setOwn([]); setDerived([]); setError(null); return }
    setLoading(true)
    try {
      const { data: rows, error: err } = await supabase
        .from('supplier_notes')
        .select('*')
        .eq('supplier_id', supplierId)
        .order('created_at', { ascending: false })   // newest first
      if (stale(supplierId)) return
      if (err) throw err
      reportRead('supplier_notes', null)
      setOwn((rows ?? []).map(r => ({
        id:          String(r.id),
        supplierId:  r.supplier_id ?? '',
        body:        r.body ?? '',
        tag:         (r.tag ?? 'suppliers') as NoteTag,
        authorEmail: r.author_email ?? null,
        createdAt:   r.created_at ?? '',
        updatedAt:   r.updated_at ?? '',
      })))
      setError(null)
    } catch (e) {
      if (stale(supplierId)) return
      setError(e instanceof Error ? e.message : String(e))
      reportRead('supplier_notes', e instanceof Error ? e.message : String(e))
      setOwn([])
    } finally {
      if (!stale(supplierId)) setLoading(false)
    }
  }, [supplierId])

  /**
   * Collect the notes that live elsewhere.
   *
   * One query per source, in parallel, driven entirely by the registry — this
   * function names no table and no column, so a new source needs no change here.
   * A source that FAILS is skipped rather than failing the panel: a missing
   * table or a tightened policy on one screen should cost that screen's notes,
   * not everything the owner came to read.
   */
  const loadDerived = useCallback(async () => {
    if (!supplierId) { setDerived([]); return }
    const perSource = await Promise.all(NOTE_SOURCES.map(async (src) => {
      try {
        // Every row of this supplier (readAll): a note on row 1001 is still a note.
        const { data, error: err } = await readAll(() => supabase
          .from(src.table)
          .select(src.columns)
          .eq(src.supplierColumn, supplierId)
          .order('id'))
        if (err) throw err
        const out: FeedNote[] = []
        for (const raw of await enrichRows(src, (data ?? []) as unknown as SourceRow[])) {
          const body = src.body(raw)
          if (!body) continue                       // empty means absent
          out.push({
            key:       `${src.key}:${String(raw.id ?? out.length)}`,
            sourceKey: src.key,
            label:     src.label,
            style:     src.style,
            body,
            date:      src.date(raw) ?? '',
            editable:  false,
            ref:       refFor(src, raw, viewer),
            // null → the viewer cannot open this record: label only, no link.
            open:      openFor(src, raw, viewer) ?? undefined,
            handled:   false,            // filled below, from one query
            recordId:  String(raw.id ?? ''),
          })
        }
        return out
      } catch (e) {
        console.warn(`[supplier-notes] source "${src.key}" skipped:`, e)
        return [] as FeedNote[]
      }
    }))
    if (stale(supplierId)) return
    setDerived(perSource.flat())
  }, [supplierId, viewer])

  /**
   * Which of this supplier's notes someone has already dealt with.
   *
   * One query for the whole supplier rather than one per note, and a failure is
   * swallowed: not knowing that a note was handled costs a fold, while failing
   * the panel over it costs the notes themselves.
   */
  const loadHandled = useCallback(async () => {
    if (!supplierId) { setHandledSet(new Set()); return }
    try {
      const { data, error: err } = await supabase
        .from('note_handled')
        .select('source_key, record_id')
        .eq('supplier_id', supplierId)
      if (stale(supplierId)) return
      if (err) throw err
      setHandledSet(new Set((data ?? []).map(r => `${r.source_key}:${r.record_id}`)))
    } catch (e) {
      if (stale(supplierId)) return
      console.warn('[supplier-notes] handled marks unavailable:', e)
      setHandledSet(new Set())
    }
  }, [supplierId])

  /** Fold a note away, or bring it back. Optimistic — a toggle that waits for a
   *  round trip before it moves reads as a broken toggle. */
  const setHandled = async (sourceKey: string, recordId: string, next: boolean) => {
    const key = `${sourceKey}:${recordId}`
    setHandledSet(prev => {
      const copy = new Set(prev)
      if (next) copy.add(key); else copy.delete(key)
      return copy
    })
    try {
      await api.put('/note-handled', { sourceKey, recordId, supplierId, handled: next })
    } catch (e) {
      console.error('[supplier-notes] handled toggle failed:', e)
      publishWarnings(['הסימון "טופל" לא נשמר — ההערה חזרה למצבה הקודם. נסי שוב.'])
      await loadHandled()   // put the screen back to what the server actually holds
    }
  }

  // Both halves of the feed refresh together — a supplier change has to move
  // them as one, or the panel briefly shows one supplier's written notes beside
  // another's collected ones.
  useEffect(() => { void load(); void loadDerived(); void loadHandled() }, [load, loadDerived, loadHandled])
  // A thread note written on another screen (an order row, an invoice) belongs in
  // this feed the moment it is saved, not on the next visit to the card.
  useEffect(
    () => subscribe(['record_notes', 'invoices', 'payments', 'returns', 'statements', 'delivery_notes', 'suppliers'], loadDerived),
    [loadDerived],
  )

  const ownAsFeed: FeedNote[] = own.map(n => ({
    key:         `manual:${n.id}`,
    sourceKey:   'manual',
    label:       NOTE_TAG_LABEL[n.tag] ?? n.tag,
    style:       NOTE_TAG_STYLE[n.tag] ?? NOTE_TAG_STYLE.suppliers,
    body:        n.body,
    date:        n.createdAt,
    editable:    true,
    noteId:      n.id,
    authorEmail: n.authorEmail,
    handled:     false,
    recordId:    n.id,
  }))

  // Handled is stamped HERE, on both halves at once, so the two kinds of note
  // cannot disagree about what the mark means.
  const feed = [...ownAsFeed, ...derived]
    .map(n => ({ ...n, handled: handled.has(`${n.sourceKey}:${n.recordId}`) }))
    .sort(byDateDesc)

  /** The tag comes from the CALLER (the screen), never from the user. */
  const create = async (body: string, tag: NoteTag) => {
    if (!supplierId || !body.trim()) return
    await api.post('/supplier-notes', { supplierId, body: body.trim(), tag })
    await load()
  }

  /** Text only. The tag and the author record where and by whom it was written —
   *  rewriting either on an edit would falsify the record. */
  const update = async (id: string, body: string) => {
    if (!body.trim()) return
    await api.put(`/supplier-notes/${id}`, { body: body.trim() })
    await load()
  }

  const remove = async (id: string) => {
    await api.delete(`/supplier-notes/${id}`)
    setOwn(prev => prev.filter(n => n.id !== id))
  }

  return {
    /** Panel notes only — kept for callers that count what THIS supplier's log holds. */
    data: own,
    /** Everything the panel shows, ordered newest first. */
    feed,
    loading, error, create, update, remove, setHandled,
    reload: async () => { await Promise.all([load(), loadDerived(), loadHandled()]) },
  }
}
