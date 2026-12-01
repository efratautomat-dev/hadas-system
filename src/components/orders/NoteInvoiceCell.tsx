import { useState } from 'react'
import { Lock, Unlock } from 'lucide-react'
import { Button } from '../ui/Button'
import { STATUS } from '../../theme/status'
import type { DeliveryNote } from '../../data/mockData'
import type { NoteMatching } from './useNoteMatching'

const fmt = (n: number) => '₪' + Math.abs(n).toLocaleString('he-IL')

/**
 * The invoice a delivery note points at, under the matching rule (31.10.2026):
 * linked ("סגורה", tagged "קושר אוטומטית" when the rule made it), a unique
 * candidate the next run will link, several candidates with a button each, or
 * open. The old score-based suggestion only orders the manual picker now. Used
 * on the delivery-notes page and in the note's popup, so both say the same thing
 * about the same pair. (The whole orders area is demo-only.)
 */
export default function NoteInvoiceCell({ note, m, onOpenInvoice, compact = false }: {
  note: DeliveryNote
  m: NoteMatching
  onOpenInvoice?: (invoiceId: string) => void
  compact?: boolean
}) {
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  // "ביטול קישור" asks first — the same rule as on the delivery page (29.11):
  // a link is meant to be final, and this was one tap away on every card.
  const [askUnlink, setAskUnlink] = useState(false)
  // The picker still uses the old ranking (with its reasons) to order the list.
  const locked = m.lockedInvoice(note.id)

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } finally { setBusy(false) }
  }

  const st = m.matchState(note)
  const T = { minHeight: 44 } as const
  const invLink = (inv: { id: string; invoiceNumber?: string }) => (
    <button type="button" className="font-bold underline text-sm" style={{ color: 'var(--brand-primary)', minHeight: 32 }}
      onClick={() => onOpenInvoice?.(inv.id)}>
      חשבונית {inv.invoiceNumber || '—'}
    </button>
  )

  return (
    <div className="flex flex-col gap-1.5" onClick={e => e.stopPropagation()}>
      {/* The matching rule's view (31.10.2026): a link is made automatically only
          when exactly one invoice fits; anything else waits for her. */}
      {st.kind === 'linked' ? (
        <>
          <div className="flex items-center gap-2 flex-wrap">
            {/* Closed is final (owner, 28.11) — no approval step; a wrong pair is
                undone with "ביטול קישור" below. */}
            <span className="text-xs font-bold rounded-md px-1.5 py-0.5 inline-flex items-center gap-1"
              style={{ background: STATUS.green.bg, color: STATUS.green.fg }}>
              <Lock size={11} />סגורה
            </span>
            {st.invoice ? invLink(st.invoice) : <span className="text-sm font-bold">חשבונית</span>}
            {st.auto && (
              <span className="text-xs font-bold rounded-md px-1.5 py-0.5" style={{ background: STATUS.blue.bg, color: STATUS.blue.fg }}>קושר אוטומטית</span>
            )}
          </div>
          {st.invoice && <span className="text-xs text-gray-500">{fmt(Number(st.invoice.amount) || 0)} · {st.invoice.date}</span>}
        </>
      ) : st.kind === 'unique' ? (
        <>
          <div className="flex items-center gap-2 flex-wrap">
            {invLink(st.invoice)}
            <span className="text-xs font-bold rounded-md px-1.5 py-0.5" style={{ background: STATUS.blue.bg, color: STATUS.blue.fg }}>מועמדת יחידה</span>
          </div>
          <span className="text-xs text-gray-500">אותו ספק ואותו סכום, ואין אחרת — תקושר אוטומטית בהרצת ההתאמות הבאה</span>
        </>
      ) : st.kind === 'ambiguous' ? (
        <>
          <span className="text-sm font-bold" style={{ color: STATUS.orange.fg }}>
            {st.candidates.length > 1 ? `${st.candidates.length} חשבוניות מתאימות — צריך לבחור` : 'עוד תעודה באותו סכום — צריך לבחור'}
          </span>
        </>
      ) : st.kind === 'untracked' ? (
        <span className="text-sm" style={{ color: 'var(--ds-muted)' }}>לפני תחילת המעקב</span>
      ) : (
        <span className="text-sm" style={{ color: 'var(--ds-muted)' }}>פתוחה · עוד אין חשבונית{compact ? '' : ' — עוד לא הגיעה?'}</span>
      )}

      <div className="flex gap-1.5 flex-wrap">
        {st.kind === 'ambiguous' && st.candidates.map(c => (
          <Button key={c.id} size="sm" style={T} disabled={busy} onClick={() => void run(() => m.lock(note.id, c.id))}>
            שייך ל-{c.invoiceNumber || c.date}
          </Button>
        ))}
        {st.kind === 'unique' && (
          <Button size="sm" style={T} disabled={busy} onClick={() => void run(() => m.lock(note.id, st.invoice.id))}>קשר עכשיו</Button>
        )}
        {st.kind === 'linked' && !askUnlink && (
          <Button size="sm" variant="outline" style={T} disabled={busy} onClick={() => setAskUnlink(true)}>
            <Unlock size={13} className="inline ml-1" />ביטול קישור
          </Button>
        )}
        {st.kind === 'linked' && askUnlink && (
          <>
            <span className="text-sm self-center" style={{ color: 'var(--ds-text-2)' }}>לבטל את הקישור?</span>
            <Button size="sm" variant="outline" style={{ ...T, borderColor: 'var(--ds-st-error)', color: 'var(--ds-st-error)' }} disabled={busy}
              onClick={() => void run(async () => { await m.unlock(note.id); setAskUnlink(false) })}>כן, לבטל</Button>
            <Button size="sm" variant="outline" style={T} disabled={busy} onClick={() => setAskUnlink(false)}>לא</Button>
          </>
        )}
        <Button size="sm" variant="outline" style={T} disabled={busy} onClick={() => setPicking(true)}>
          {st.kind === 'linked' ? 'החלף חשבונית' : 'בחר חשבונית'}
        </Button>
      </div>

      {picking && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: 'rgba(17,24,39,.45)' }}
          onClick={() => setPicking(false)}>
          <div className="bg-white rounded-2xl w-full p-5 flex flex-col gap-3" dir="rtl" style={{ maxWidth: 560, maxHeight: '85vh', overflowY: 'auto' }}
            onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-extrabold">בחירת חשבונית — {note.supplierName}</h2>
            <p className="text-sm text-gray-500">
              לתעודה {note.noteNumber || note.date}. כל החשבוניות של הספק, המתאימה ביותר למעלה; מקושרות לתעודה אחרת מסומנות.
            </p>
            {m.ranked(note).length === 0 && <p className="text-sm text-gray-400">אין לספק הזה חשבוניות במערכת.</p>}
            {m.ranked(note).map(s => {
              const other = s.takenBy ? m.noteById.get(s.takenBy) : null
              return (
                <div key={s.invoice.id} className="flex items-center justify-between gap-3 rounded-xl border p-3" style={{ borderColor: 'var(--ds-border)' }}>
                  <div className="text-sm">
                    <b>{s.invoice.invoiceNumber || '—'}</b> · {s.invoice.date} · {fmt(Number(s.invoice.amount) || 0)}
                    <div className="text-xs text-gray-500">{s.reasons.join(' · ')}</div>
                    {s.takenBy && (
                      <div className="text-xs font-bold" style={{ color: STATUS.orange.fg }}>
                        מקושרת לתעודה {other?.noteNumber || other?.date || 'אחרת'}
                      </div>
                    )}
                  </div>
                  <Button size="sm" variant="outline" disabled={busy || locked?.id === s.invoice.id}
                    onClick={() => void run(async () => {
                      if (locked) await m.unlock(note.id)
                      await m.lock(note.id, s.invoice.id)
                      setPicking(false)
                    })}>
                    {locked?.id === s.invoice.id ? 'נבחרה' : 'בחירה'}
                  </Button>
                </div>
              )
            })}
            <div className="flex justify-start"><Button variant="ghost" onClick={() => setPicking(false)}>ביטול</Button></div>
          </div>
        </div>
      )}
    </div>
  )
}
