import { useState, useEffect, useCallback } from 'react'
import { reportRead } from '../lib/readHealth'
import { readAll } from '../lib/readAll'
import { supabase } from '../lib/supabase'
import { api } from '../lib/api'
import { subscribe } from '../lib/dataBus'

// ── A thread of notes on one record ──────────────────────────────────────────
//
// Each note carries who wrote it and when; nobody edits anyone else's words, so
// a thread only grows. The record's own `notes` column (written before threads
// existed) is shown by the caller as the first entry — it is not copied here,
// because two copies of one string is two sources of truth.
//
// Read for a whole supplier at once (the ledger opens many rows) or for one
// record. Writes go through hadas-api, which takes the author from the verified
// JWT — never from this body.

export type RecordType = 'invoice' | 'delivery_note' | 'payment' | 'return' | 'order' | 'statement'

export type RecordNote = {
  id: string
  supplierId: string | null
  recordType: RecordType
  recordId: string
  body: string
  authorEmail: string
  authorName: string
  createdAt: string
}

function toNote(r: Record<string, unknown>): RecordNote {
  return {
    id: String(r.id),
    supplierId: r.supplier_id ? String(r.supplier_id) : null,
    recordType: String(r.record_type) as RecordType,
    recordId: String(r.record_id),
    body: String(r.body ?? ''),
    authorEmail: String(r.author_email ?? ''),
    authorName: String(r.author_name ?? r.author_email ?? ''),
    createdAt: String(r.created_at ?? ''),
  }
}

/** Key for grouping: one record's thread. */
export const noteKey = (type: string, id: string) => `${type}:${id}`

export function useRecordNotes(filter: { supplierId?: string | null; recordType?: RecordType; recordId?: string } = {}) {
  const { supplierId, recordType, recordId } = filter
  const [notes, setNotes] = useState<RecordNote[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    // Built fresh per page (readAll): a thread read with no filter is every note.
    const build = () => {
      let q = supabase.from('record_notes').select('*')
      if (supplierId) q = q.eq('supplier_id', supplierId)
      if (recordType) q = q.eq('record_type', recordType)
      if (recordId) q = q.eq('record_id', recordId)
      return q.order('created_at', { ascending: true }).order('id')
    }
    const { data, error: err } = await readAll(build)
    if (err) { console.warn('[useRecordNotes] read failed:', err.message); reportRead('record_notes', err.message); return }
    reportRead('record_notes', null)
    setNotes(((data ?? []) as Record<string, unknown>[]).map(toNote)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
  }, [supplierId, recordType, recordId])

  useEffect(() => { load() }, [load])
  useEffect(() => subscribe(['record_notes'], load), [load])

  /** Threads keyed by `noteKey(type, id)`, oldest first. */
  const byRecord = new Map<string, RecordNote[]>()
  for (const n of notes) {
    const k = noteKey(n.recordType, n.recordId)
    if (!byRecord.has(k)) byRecord.set(k, [])
    byRecord.get(k)!.push(n)
  }

  const add = async (input: { supplierId: string | null; recordType: RecordType; recordId: string; body: string }) => {
    setError(null)
    try {
      await api.post('/record-notes', input)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      throw e
    }
  }

  return { notes, byRecord, add, error, reload: load }
}
