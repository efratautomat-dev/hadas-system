import { useEffect } from 'react'
import { Clock, X } from 'lucide-react'

// ── "עדיין לא פעיל" ─────────────────────────────────────────────────────────
// The one popup for every feature production shows but does not run yet
// (src/lib/features.ts). One wording everywhere, so the answer to "why didn't
// it send?" is always the same and always says what was kept.
export default function NotActiveYet({ open, onClose, feature, body }: {
  open: boolean
  onClose: () => void
  /** What she pressed, e.g. "שליחה בוואטסאפ". Shown as the subtitle. */
  feature?: string
  /** Overrides the default line when there is something more specific to say. */
  body?: string
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  return (
    <div
      className="fixed inset-0 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.45)', zIndex: 60, padding: '16px' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="not-active-yet-title"
        className="bg-white rounded-2xl shadow-2xl"
        style={{ width: 'min(420px, 100%)', direction: 'rtl' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-5 py-3 border-b" style={{ borderColor: 'var(--ds-border)' }}>
          <Clock className="w-5 h-5" style={{ color: 'var(--brand-primary)' }} />
          <h3 id="not-active-yet-title" className="font-bold text-gray-800" style={{ fontSize: '16px', margin: 0 }}>עדיין לא פעיל</h3>
          <button
            type="button" onClick={onClose} aria-label="סגירה"
            className="flex items-center justify-center text-gray-400"
            style={{ marginInlineStart: 'auto', width: 44, height: 44, background: 'none', border: 'none', cursor: 'pointer' }}
          ><X className="w-5 h-5" /></button>
        </div>
        <div style={{ padding: '16px 20px', fontSize: '14px', lineHeight: 1.65, color: 'var(--ds-text)' }}>
          {feature && <p style={{ margin: '0 0 6px', fontWeight: 700 }}>{feature}</p>}
          <p style={{ margin: 0 }}>{body ?? 'האפשרות הזו תופעל בקרוב. מה שהזנת נשמר, ולא יאבד כשהיא תופעל.'}</p>
        </div>
        <div className="flex justify-end px-5 py-3 border-t" style={{ borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)', borderRadius: '0 0 16px 16px' }}>
          <button
            type="button" onClick={onClose}
            className="rounded-xl font-bold"
            style={{ minHeight: 44, padding: '0 20px', background: 'var(--brand-primary)', color: 'white', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: '14px' }}
          >הבנתי</button>
        </div>
      </div>
    </div>
  )
}
