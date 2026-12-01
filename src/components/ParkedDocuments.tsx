import { useState } from 'react'
import { MailWarning, RefreshCw, ChevronDown, ExternalLink, X } from 'lucide-react'
import { useParkedDocuments } from '../hooks/useParkedDocuments'
import { openEmail, emailOpenNote } from '../lib/native'

// ── "מסמכים שלא נכנסו" ───────────────────────────────────────────────────────
//
// The one failure mode the system could not report on itself. Ingest gives an
// email two tries, then parks it behind a Gmail label so it stops clogging the
// queue — and from that moment it existed only in a table no screen read. Every
// dashboard said healthy while a supplier's invoice sat unread.
//
// Two deliberate choices about how loud this is:
//
//   · it renders NOTHING at zero. A permanent "0 documents lost" panel is noise,
//     and noise is what people stop seeing. It appears when there is something.
//   · at one or more it is red and near the top, because the cost is asymmetric.
//     A false alarm costs a click; a missed invoice costs a supplier relationship
//     and is discovered months later by someone else.

export default function ParkedDocuments() {
  const { data, loading, error, busy, retry, dismiss } = useParkedDocuments()
  const [open, setOpen] = useState(false)
  // One document: its row (and its "לא רלוונטי") is shown without a click.
  const showRows = open || data.length === 1
  // Which row is asking "בטוח?" — closing an email is not undone from here.
  const [asking, setAsking] = useState<string | null>(null)
  const [result, setResult] = useState<string | null>(null)

  if (loading || (data.length === 0 && !error && !result)) return null

  const run = async (mode: 'requeue' | 'sweep') => {
    const res = await retry(mode) as { parkedBefore?: number; parkedAfter?: number }
    const recovered = (res.parkedBefore ?? 0) - (res.parkedAfter ?? 0)
    setResult(
      recovered > 0
        ? `${recovered} מסמכים חזרו לתור ונקלטים כעת.`
        : mode === 'requeue'
          ? 'לא נמצאו מיילים עם תווית "פענוח נכשל". נסי סריקה רחבה.'
          : 'הסריקה הרחבה לא מצאה מסמכים נוספים.',
    )
  }

  return (
    <div
      className="bg-white border"
      style={{ borderColor: 'var(--ds-tint-error-line)', borderInlineStartWidth: '3px', borderInlineStartColor: 'var(--ds-st-error-dot)', marginBottom: '20px' }}
    >
      <div className="flex items-center gap-3 flex-wrap" style={{ padding: '14px 18px' }}>
        <MailWarning className="w-5 h-5" style={{ color: 'var(--ds-st-error)', flex: 'none' }} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h3 className="font-bold text-gray-800" style={{ fontSize: '15px', margin: 0 }}>
            {data.length === 1 ? 'מסמך אחד לא נכנס למערכת' : `${data.length} מסמכים לא נכנסו למערכת`}
          </h3>
          <p style={{ fontSize: '12.5px', color: 'var(--ds-text-2)', margin: '2px 0 0' }}>
            המיילים האלה נכשלו בפענוח ונשמרו בצד. הם עדיין בתיבה — אפשר להחזיר אותם לתור.
          </p>
        </div>
        <button
          disabled={busy}
          onClick={() => run('requeue')}
          className="font-semibold inline-flex items-center gap-1.5 text-white"
          style={{ background: 'var(--ds-st-error-dot)', border: 'none', padding: '8px 15px', fontSize: '13px', cursor: busy ? 'wait' : 'pointer' }}
        ><RefreshCw className="w-4 h-4" />{busy ? 'מנסה…' : 'נסי שוב'}</button>
      </div>

      {result && (
        <p style={{ margin: 0, padding: '0 18px 12px', fontSize: '13px', color: 'var(--ds-st-done)' }}>{result}</p>
      )}
      {error && (
        <p style={{ margin: 0, padding: '0 18px 12px', fontSize: '13px', color: 'var(--ds-st-error)' }}>
          לא ניתן לקרוא את רשימת המסמכים: {error}
        </p>
      )}

      <button
        onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1.5"
        style={{ background: 'transparent', border: 'none', color: 'var(--ds-text-2)', fontSize: '12.5px', cursor: 'pointer', padding: '0 18px 12px' }}
      >
        <ChevronDown className="w-3.5 h-3.5" style={{ transform: open ? 'rotate(180deg)' : undefined }} />
        {open ? 'סגירת הפירוט' : 'מה נכשל, ולמה'}
      </button>

      {showRows && (
        <div style={{ borderTop: '1px solid var(--ds-tint-error-2)' }}>
          {data.map(d => (
            <div key={d.gmailMessageId} style={{ padding: '10px 18px', borderBottom: '1px solid var(--ds-tint-error)', fontSize: '12.5px' }}>
              <div style={{ color: 'var(--ds-text-2)' }}>
                {new Date(d.lastAttemptAt).toLocaleString('he-IL')} · {d.attempts} ניסיונות
              </div>
              <div style={{ color: 'var(--ds-muted)', direction: 'ltr', textAlign: 'left', wordBreak: 'break-word' }}>
                {d.lastError || '—'}
              </div>
              {/* Look first, then decide (owner, 01.12.2026). "לא רלוונטי" closes
                  the email for good: processed in Gmail, off this list, its
                  alerts resolved — so it never returns by itself. */}
              <div className="flex items-center gap-3 flex-wrap" style={{ marginTop: '8px' }}>
                <button type="button"
                  onClick={() => void openEmail(`https://mail.google.com/mail/u/0/#all/${d.gmailMessageId}`).then(how => { if (how !== 'opened') window.alert(emailOpenNote(how)) })}
                  className="inline-flex items-center gap-1.5 font-semibold"
                  style={{ background: 'none', border: 'none', color: 'var(--brand-primary)', fontSize: '12.5px', cursor: 'pointer', padding: 0, minHeight: 36 }}
                ><ExternalLink className="w-3.5 h-3.5" />פתיחת המייל</button>
                {asking === d.gmailMessageId ? (
                  <span className="inline-flex items-center gap-2 flex-wrap">
                    <span style={{ color: 'var(--ds-text-2)' }}>לסמן כלא רלוונטי? המייל יסומן כטופל ולא יחזור לכאן.</span>
                    <button type="button" disabled={busy}
                      onClick={async () => { try { await dismiss(d.gmailMessageId) } finally { setAsking(null) } }}
                      style={{ background: 'white', color: 'var(--ds-st-error)', border: '1px solid var(--ds-st-error-dot)', padding: '5px 11px', fontSize: '12.5px', fontWeight: 700, cursor: busy ? 'wait' : 'pointer', minHeight: 36 }}
                    >כן, לא רלוונטי</button>
                    <button type="button" onClick={() => setAsking(null)}
                      style={{ background: 'none', border: 'none', color: 'var(--ds-text-2)', fontSize: '12.5px', cursor: 'pointer', minHeight: 36 }}
                    >ביטול</button>
                  </span>
                ) : (
                  <button type="button" disabled={busy} onClick={() => setAsking(d.gmailMessageId)}
                    className="inline-flex items-center gap-1.5"
                    style={{ background: 'none', border: 'none', color: 'var(--ds-text-2)', fontSize: '12.5px', cursor: 'pointer', padding: 0, minHeight: 36 }}
                  ><X className="w-3.5 h-3.5" />לא רלוונטי</button>
                )}
              </div>
            </div>
          ))}
          <div style={{ padding: '12px 18px' }}>
            <button
              disabled={busy}
              onClick={() => run('sweep')}
              style={{ background: 'white', color: 'var(--ds-st-error)', border: '1px solid var(--ds-st-error-dot)', padding: '7px 13px', fontSize: '12.5px', fontWeight: 700, cursor: busy ? 'wait' : 'pointer' }}
            >סריקה רחבה — 120 יום</button>
            {/* Two different holes, not one with a bigger number: requeue finds
                emails wearing the FAILED label; sweep finds those left unlabeled
                for a retry that then aged out of the routine 14-day window. */}
            <p style={{ fontSize: '11.5px', color: 'var(--ds-muted)', margin: '6px 0 0' }}>
              למיילים שנכשלו, נשארו ללא תווית, והזדקנו מעבר לחלון השגרתי.
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
