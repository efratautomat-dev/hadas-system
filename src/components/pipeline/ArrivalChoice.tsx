import { useState } from 'react'
import { Truck, Plus, X } from 'lucide-react'
import { isOrderCandidate, type ArrivalCandidate } from '../../hooks/useOrders'
import { intakeShort, type IntakeSource } from '../../lib/intakeSource'

// ── "הגיע" met a delivery that is already here ───────────────────────────────
//
// The supplier's note usually arrives by EMAIL before the goods do. Marking the
// order arrived used to open a second row regardless, so one physical delivery
// became two records and the employee had to guess which was real.
//
// So the system offers what it found and a person decides. It cannot decide for
// her: two deliveries from one supplier in one week are ordinary, and merging
// them silently would lose a shipment rather than duplicate one — the worse of
// the two errors, because a duplicate is visible and a merge is not.

export default function ArrivalChoice({
  supplierName, candidates, onPick, onNew, onClose, error = null,
}: {
  supplierName: string
  candidates: ArrivalCandidate[]
  onPick: (id: string) => Promise<void>
  onNew: () => Promise<void>
  onClose: () => void
  /** Why the last attempt failed — the dialog stays open so she can retry. */
  error?: string | null
}) {
  const [busy, setBusy] = useState(false)
  // Say what was actually found. A row an order opened is "the order", not "a
  // delivery note waiting for an invoice" — reading the second when the first is
  // on the screen sent her looking for a document that never existed (05.11).
  const orders = candidates.filter(isOrderCandidate).length
  const kind = orders === candidates.length ? 'order' : orders === 0 ? 'note' : 'mixed'
  const title = kind === 'order' ? 'יש הזמנה פתוחה אצל הספק' : kind === 'note' ? 'כבר יש תעודה ממתינה' : 'כבר יש אצל הספק הזמנה או תעודה פתוחה'
  const lead = kind === 'order'
    ? <>אצל <b>{supplierName}</b> יש הזמנה שמחכה לסחורה.</>
    : kind === 'note'
      ? <>מ<b>{supplierName}</b> כבר הגיעה תעודת משלוח שממתינה לחשבונית.</>
      : <>אצל <b>{supplierName}</b> יש הזמנה שמחכה לסחורה, או תעודה שכבר הגיעה במייל.</>
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } finally { setBusy(false) }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center"
      style={{ background: 'rgba(0,0,0,0.5)', overflowY: 'auto', padding: '40px 12px' }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="bg-white shadow-2xl w-full" style={{ maxWidth: '540px', direction: 'rtl' }}>
        <div className="flex items-center justify-between px-5 py-3 border-b" style={{ borderColor: 'var(--ds-border)' }}>
          <span className="font-bold text-gray-800 inline-flex items-center gap-2" style={{ fontSize: '15px' }}>
            <Truck className="w-4 h-4" style={{ color: 'var(--brand-primary)' }} />
            {title}
          </span>
          <button
            onClick={onClose}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)' }}
            title="סגירה" aria-label="סגירה"
          ><X className="w-5 h-5" /></button>
        </div>

        <div className="px-5 py-4">
          <p style={{ fontSize: '13.5px', color: 'var(--ds-text-2)', margin: '0 0 4px' }}>
            {lead}
          </p>
          <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: '0 0 14px' }}>
            אם זו הסחורה שהגיעה עכשיו — בחרי אותה, ולא תיפתח שורה כפולה.
          </p>

          <div className="grid gap-2">
            {candidates.map(c => (
              <button
                key={c.id}
                disabled={busy}
                onClick={() => run(() => onPick(c.id))}
                className="flex items-center justify-between gap-3 border text-right w-full"
                style={{
                  borderColor: 'var(--ds-border)', background: 'white', padding: '12px 14px',
                  cursor: busy ? 'wait' : 'pointer', font: 'inherit',
                }}
              >
                <span style={{ fontSize: '13.5px' }}>
                  <b>{isOrderCandidate(c) ? `הזמנה${c.order_description ? `: ${c.order_description}` : ''}` : (c.note_number || 'ללא מספר תעודה')}</b>
                  <span style={{ color: 'var(--ds-muted)' }}>{c.date ? ` · ${c.date}` : ''}</span>
                  {/* WHICH row this is. Half these candidates are the supplier's
                      own emailed note and half are a shell an order or an invoice
                      opened, and they are answered differently — a shell has no
                      number, so without this line several candidates read as one
                      indistinguishable "ללא מספר תעודה". */}
                  <span style={{ display: 'block', fontSize: '13px', color: 'var(--ds-muted)', marginTop: '2px' }}>
                    {intakeShort(c.intake_source as IntakeSource | null | undefined)}
                  </span>
                </span>
                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--brand-primary)' }}>
                  זו היא
                </span>
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div role="alert" className="mx-5 mb-3" style={{ background: 'var(--ds-tint-error)', color: 'var(--ds-st-error)', border: '1px solid var(--ds-tint-error-line)', padding: '8px 12px', fontSize: '13px' }}>
            {error}
          </div>
        )}

        <div className="px-5 pb-5 flex items-center gap-2 flex-wrap">
          <button
            disabled={busy}
            onClick={() => run(onNew)}
            className="font-semibold inline-flex items-center gap-1.5"
            style={{
              background: 'white', color: 'var(--brand-primary)',
              border: '1px solid var(--brand-primary)', padding: '9px 16px',
              fontSize: '13px', cursor: busy ? 'wait' : 'pointer',
            }}
          ><Plus className="w-4 h-4" />לא, זו סחורה אחרת</button>
          <button
            onClick={onClose}
            style={{ background: 'transparent', border: '1px solid var(--ds-border)', color: 'var(--ds-th-text)', padding: '9px 16px', fontSize: '13px', cursor: 'pointer' }}
          >ביטול</button>
        </div>
      </div>
    </div>
  )
}
