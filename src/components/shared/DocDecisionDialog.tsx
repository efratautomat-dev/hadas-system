import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { DocumentBody } from '../PdfPreviewModal'

/**
 * One frame for every "look at the document and decide" window (DOC-04, 30.11).
 *
 * The owner: "מסכי האישורים וההשוואות לא אחידים". The large-invoice approval had
 * the figures on the right and the scan on the left at 720px; the duplicate
 * comparison had no scan at all, a three-column table at 540px, and its delete
 * buttons as trash icons in the table header. Same job — read the paper, then
 * decide — in two shapes.
 *
 * The shape now, for both:
 *   · the DOCUMENT on the right (first in RTL), at least half the width — the
 *     paper is what the decision is about. Two documents share it through a
 *     switch, as on the delivery page, because side-by-side halves of a scan are
 *     unreadable.
 *   · the DETAILS on the left.
 *   · the BUTTONS in one row at the bottom, always in the same place: the
 *     "keep" answer first (filled), the destructive one second (outlined red).
 *     A destructive answer opens `confirm` in place of the row — never a second
 *     popup.
 * Narrow screens stack: document, details, buttons.
 */
export interface DialogDoc {
  key: string
  /** The switch label, e.g. "הגיעה ראשונה". */
  label: string
  /** A signed Storage URL or a Drive link; null while loading or when there is none. */
  url: string | null
  previewSrc?: string
  loading?: boolean
  /** Shown when there is no URL to render. */
  emptyText?: string
}

export function DocDecisionDialog({
  title, icon, lead, docs, details, actions, confirm, error, onClose, busy = false, zIndex = 100,
}: {
  title: string
  icon?: React.ReactNode
  lead?: React.ReactNode
  docs: DialogDoc[]
  details: React.ReactNode
  /** The bottom row while nothing destructive is pending. */
  actions: React.ReactNode
  /** Replaces `actions` while a destructive answer awaits its confirmation. */
  confirm?: React.ReactNode | null
  error?: string | null
  onClose: () => void
  busy?: boolean
  zIndex?: number
}) {
  const [active, setActive] = useState(docs[0]?.key ?? '')
  const [wide, setWide] = useState(() => typeof window === 'undefined' || window.innerWidth >= 760)
  useEffect(() => {
    const on = () => setWide(window.innerWidth >= 760)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const doc = docs.find(d => d.key === active) ?? docs[0]

  return (
    <div
      onClick={() => { if (!busy) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: wide ? '20px' : '8px' }}
    >
      <div
        role="dialog" aria-modal="true" aria-label={title}
        onClick={e => e.stopPropagation()}
        dir="rtl"
        style={{ background: 'white', borderRadius: '20px', width: '100%', maxWidth: '980px', maxHeight: '94vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        {/* Header — the title on the right, close on the left, as before. */}
        <div style={{ padding: '16px 22px', borderBottom: '1px solid var(--ds-border)', display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          {icon}
          <h2 style={{ fontSize: '17px', fontWeight: 700, color: 'var(--ds-text)', margin: 0 }}>{title}</h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="סגירה"
            style={{ marginInlineStart: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)', padding: '6px', minWidth: 40, minHeight: 40 }}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <div style={{ overflowY: 'auto', flex: 1, minHeight: 0 }}>
          {lead && (
            <div style={{ padding: '14px 22px 0', fontSize: '13.5px', color: 'var(--ds-text-2)', lineHeight: 1.6 }}>{lead}</div>
          )}

          <div style={{ padding: '14px 22px', display: 'flex', flexDirection: wide ? 'row' : 'column', gap: '18px', alignItems: 'stretch' }}>
            {/* ── The document (right) ── */}
            <div style={{ flex: wide ? '1 1 52%' : undefined, minWidth: 0, display: 'flex', flexDirection: 'column', border: '1px solid var(--ds-border)', borderRadius: '14px', overflow: 'hidden', background: 'var(--ds-th-bg)' }}>
              {docs.length > 1 && (
                <div role="tablist" className="flex gap-1" style={{ padding: '8px', borderBottom: '1px solid var(--ds-border)', background: 'white' }}>
                  {docs.map(d => (
                    <button key={d.key} type="button" role="tab" aria-selected={d.key === doc?.key} onClick={() => setActive(d.key)}
                      style={{
                        minHeight: 38, padding: '0 12px', fontSize: '13px', fontWeight: 700, borderRadius: '9px', cursor: 'pointer', fontFamily: 'inherit',
                        border: 'none', background: d.key === doc?.key ? 'var(--brand-active-bg)' : 'transparent',
                        color: d.key === doc?.key ? 'var(--brand-primary)' : 'var(--ds-text-2)',
                      }}>{d.label}</button>
                  ))}
                </div>
              )}
              <div style={{ height: wide ? '58vh' : '42vh', display: 'flex' }}>
                {doc?.url ? (
                  <DocumentBody key={doc.key} url={doc.url} previewSrc={doc.previewSrc} />
                ) : (
                  <div style={{ margin: 'auto', color: 'var(--ds-muted)', fontSize: '13px', textAlign: 'center', padding: '12px' }}>
                    {doc?.loading ? 'טוען את המסמך…' : (doc?.emptyText ?? 'אין תצוגת מסמך')}
                  </div>
                )}
              </div>
            </div>

            {/* ── The details (left) ── */}
            <div style={{ flex: wide ? '1 1 48%' : undefined, minWidth: 0 }}>{details}</div>
          </div>
        </div>

        {/* ── The decision — one row, the same place in every such window ── */}
        <div style={{ padding: '14px 22px 18px', borderTop: '1px solid var(--ds-border)', flexShrink: 0, display: 'grid', gap: '10px' }}>
          {error && (
            <p role="alert" style={{ margin: 0, padding: '10px 12px', borderRadius: '10px', background: 'var(--ds-tint-error)', border: '1px solid var(--ds-tint-error-line)', color: 'var(--ds-st-error)', fontSize: '13px' }}>
              {error}
            </p>
          )}
          {confirm ?? actions}
        </div>
      </div>
    </div>
  )
}

/** The red box a destructive answer opens in place of the button row. */
export function ConfirmBox({ title, body, children }: { title: string; body: React.ReactNode; children: React.ReactNode }) {
  return (
    <div style={{ border: '1.5px solid var(--ds-tint-error-line)', background: 'var(--ds-tint-error)', borderRadius: '14px', padding: '14px 16px' }}>
      <p style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--ds-st-error)' }}>{title}</p>
      <div style={{ margin: '4px 0 12px', fontSize: '13px', color: 'var(--ds-st-error)', lineHeight: 1.6 }}>{body}</div>
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>{children}</div>
    </div>
  )
}
