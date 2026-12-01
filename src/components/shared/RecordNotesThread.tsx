import { useState } from 'react'
import { useRecordNotes, noteKey, type RecordType, type RecordNote } from '../../hooks/useRecordNotes'
import { RECORD_NOTE_MAX } from '../../lib/demoWrites'

// ── The notes on one record, NEWEST FIRST, with a box for one more on top ─────
//
// Newest first (owner, NOTE-02, 28.11.2026: "ההערה לא מופיעה למעלה"): the box is
// at the top and the note just written appears right under it, the same order
// as the supplier's notes panel and the notes board.
//
// `legacy` is the record's own `notes` column — what was written before threads
// existed. It is the OLDEST entry, so it comes last, and is never copied, so
// there is still exactly one place each string lives.
//
// `notes` may be passed in by a caller that already read a whole supplier's
// threads (the ledger opens many rows; one read beats one per row). Without it
// the component reads its own record.

function fmt(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function RecordNotesThread(props: {
  supplierId: string | null
  recordType: RecordType
  recordId: string
  legacy?: string | null
  notes?: RecordNote[]
  canAdd?: boolean
  /** The add box's label — "הערה נוספת" unless the caller says what it is for. */
  addLabel?: string
}) {
  const { supplierId, recordType, recordId, legacy, canAdd = true, addLabel } = props
  const own = useRecordNotes(props.notes ? { recordId: '__none__' } : { recordType, recordId })
  const thread = [...(props.notes ?? own.byRecord.get(noteKey(recordType, recordId)) ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function submit() {
    const body = draft.trim()
    if (!body) return
    setBusy(true)
    setErr(null)
    try {
      await own.add({ supplierId, recordType, recordId, body })
      setDraft('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'השמירה נכשלה')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2" dir="rtl">
      {canAdd && (
        <div className="flex flex-col gap-2">
          <label className="text-[13px] font-bold" style={{ color: 'var(--ds-text-2)' }}>
            {addLabel ?? 'הערה נוספת'}
            <textarea
              value={draft}
              maxLength={RECORD_NOTE_MAX}
              onChange={e => setDraft(e.target.value)}
              rows={2}
              className="block w-full mt-1 rounded-lg border px-3 py-2 text-sm font-normal"
              style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text)' }}
            />
          </label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={submit}
              disabled={busy || !draft.trim()}
              className="rounded-lg px-4 text-sm font-bold text-white disabled:opacity-50"
              style={{ background: 'var(--brand-primary)', minHeight: 40 }}
            >
              {busy ? 'שומרת…' : 'הוספה'}
            </button>
            {err && <span className="text-[13px]" style={{ color: 'var(--ds-st-error)' }}>{err}</span>}
          </div>
        </div>
      )}
      {thread.map(n => (
        <div key={n.id} className="rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--ds-bg)' }}>
          <div className="text-[13px]" style={{ color: 'var(--ds-text-2)' }}>{n.authorName} · {fmt(n.createdAt)}</div>
          <div className="whitespace-pre-wrap">{n.body}</div>
        </div>
      ))}
      {legacy?.trim() && (
        <div className="rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--ds-bg)' }}>
          <div className="text-[13px]" style={{ color: 'var(--ds-text-2)' }}>הערה על הרשומה</div>
          <div className="whitespace-pre-wrap">{legacy}</div>
        </div>
      )}
      {!legacy?.trim() && thread.length === 0 && (
        <div className="text-sm" style={{ color: 'var(--ds-text-2)' }}>אין עדיין הערות</div>
      )}
    </div>
  )
}
