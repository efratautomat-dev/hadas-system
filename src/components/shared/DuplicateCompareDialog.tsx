import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { Invoice } from '../../data/mockData'
import { signedDocUrl } from '../../lib/docUrl'
import { DocDecisionDialog, ConfirmBox, type DialogDoc } from './DocDecisionDialog'
import { decisionBtn } from './decisionButtons'

/**
 * "⚠ השוואה" for a pair of invoices with one number — from the invoices screen
 * AND from the supplier card (DOC-04, 30.11: "אי אפשר לטפל בכפילויות מתוך
 * הספק"). One component, so the two places cannot drift into two behaviours.
 *
 * Built on DocDecisionDialog, the same frame as the large-invoice approval:
 * the scans on the right (a switch between the two), the comparison on the
 * left, and the decision in the bottom row — "שתיהן תקינות" first, deleting one
 * second, which asks WHICH and then confirms.
 *
 * The callers own the writes (their hooks keep their lists in step); this owns
 * only the conversation.
 */
const ils = (n: number | null | undefined) => {
  const v = n ?? 0
  return '₪' + v.toLocaleString('he-IL', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })
}

async function docFor(inv: Invoice): Promise<{ url: string | null; previewSrc?: string }> {
  const path = (inv.storage_url ?? '').trim()
  if (path && !/^https?:\/\//i.test(path)) {
    const s = await signedDocUrl(path, 600)
    if (s) return { url: s.signedUrl, previewSrc: s.signedUrl }
  }
  const url = path && /^https?:\/\//i.test(path) ? path : (inv.driveFileLink ?? '').trim()
  return { url: url || null }
}

export function DuplicateCompareDialog({ invoice, pair, onClose, onDelete, onKeepBoth, onResolved, zIndex }: {
  invoice: Invoice
  pair: Invoice
  onClose: () => void
  /** Delete one invoice. Throws on failure — the message is shown here. */
  onDelete: (id: string) => Promise<void>
  /** Mark both as fine. Throws on failure. */
  onKeepBoth: (a: Invoice, b: Invoice) => Promise<void>
  /** After a successful answer (the caller closes alerts, navigates). */
  onResolved: (deletedId: string | null) => void
  zIndex?: number
}) {
  // Which arrived first decides the labels — never which row was clicked.
  const [first, second] = invoice.duplicateFlag && !pair.duplicateFlag ? [pair, invoice] : [invoice, pair]
  const [urls, setUrls] = useState<Record<string, { url: string | null; previewSrc?: string } | 'loading'>>({ [first.id]: 'loading', [second.id]: 'loading' })
  const [step, setStep] = useState<'decide' | 'pick' | { target: Invoice }>('decide')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    for (const inv of [first, second]) {
      void docFor(inv).then(d => { if (alive) setUrls(u => ({ ...u, [inv.id]: d })) })
    }
    return () => { alive = false }
    // the pair is fixed for this dialog's lifetime
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const label = (inv: Invoice) => (inv === first ? 'הגיעה ראשונה' : 'הגיעה שנייה')
  const docs: DialogDoc[] = [first, second].map(inv => {
    const u = urls[inv.id]
    return {
      key: inv.id, label: `${label(inv)} · ${inv.date || '—'}`,
      url: u && u !== 'loading' ? u.url : null,
      previewSrc: u && u !== 'loading' ? u.previewSrc : undefined,
      loading: u === 'loading', emptyText: 'אין קובץ שמור לחשבונית הזו',
    }
  })

  const rows: { label: string; a: string; b: string }[] = [
    { label: 'ספק',              a: first.supplier,      b: second.supplier },
    { label: 'מס׳ חשבונית',      a: first.invoiceNumber, b: second.invoiceNumber },
    { label: 'תאריך',             a: first.date,          b: second.date },
    { label: 'סכום',              a: ils(first.amount),   b: ils(second.amount) },
    { label: 'שולח',              a: first.senderName,    b: second.senderName },
    { label: 'מס׳ פנימי',         a: first.id,            b: second.id },
  ]

  const details = (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: '0.8fr 1fr 1fr', gap: '6px', padding: '0 10px 8px', fontSize: '11.5px', fontWeight: 700, color: 'var(--ds-text-2)' }}>
        <span />
        <span style={{ textAlign: 'center' }}>הגיעה ראשונה</span>
        <span style={{ textAlign: 'center' }}>הגיעה שנייה</span>
      </div>
      {rows.map(({ label: l, a, b }) => {
        const diff = a !== b
        return (
          <div key={l} style={{ display: 'grid', gridTemplateColumns: '0.8fr 1fr 1fr', gap: '6px', padding: '9px 10px', borderRadius: '8px', marginBottom: '3px', background: diff ? 'var(--ds-tint-wait)' : 'var(--ds-th-bg)' }}>
            <span style={{ fontSize: '12px', color: 'var(--ds-text-2)' }}>{l}</span>
            <span style={{ fontSize: '13px', fontWeight: 700, textAlign: 'center', color: 'var(--ds-text)', overflowWrap: 'anywhere' }}>{a || '—'}</span>
            <span style={{ fontSize: '13px', fontWeight: 700, textAlign: 'center', color: 'var(--ds-text)', overflowWrap: 'anywhere' }}>{b || '—'}</span>
          </div>
        )
      })}
      <p style={{ fontSize: '12px', color: 'var(--ds-muted)', margin: '10px 0 0' }}>שורה צבועה = הערך שונה בין השתיים.</p>
    </div>
  )

  const keepBoth = async () => {
    setBusy(true); setError(null)
    try { await onKeepBoth(first, second) } catch (e) {
      setError(`האישור נכשל — הכפילות לא סומנה כתקינה. (${e instanceof Error ? e.message : String(e)})`)
      setBusy(false); return
    }
    setBusy(false); onResolved(null)
  }
  const del = async (target: Invoice) => {
    setBusy(true); setError(null)
    try { await onDelete(target.id) } catch (e) {
      setError(`המחיקה נכשלה — שתי החשבוניות נשארו במקומן. (${e instanceof Error ? e.message : String(e)})`)
      setBusy(false); return
    }
    setBusy(false); onResolved(target.id)
  }

  const actions = (
    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
      <button type="button" onClick={keepBoth} disabled={busy} style={decisionBtn.keep(busy)}>שתיהן תקינות</button>
      <button type="button" onClick={() => setStep('pick')} disabled={busy} style={decisionBtn.destroy()}>מחיקת אחת מהן…</button>
    </div>
  )

  const confirm = step === 'decide' ? null : step === 'pick' ? (
    <ConfirmBox title="איזו חשבונית למחוק?" body="ההשוואה נשארת פתוחה מעל — אפשר להחליף בין המסמכים לפני שבוחרים.">
      {[first, second].map(inv => (
        <button key={inv.id} type="button" onClick={() => setStep({ target: inv })} style={decisionBtn.destroy()}>
          את ש{label(inv)} ({inv.date || '—'})
        </button>
      ))}
      <button type="button" onClick={() => setStep('decide')} style={decisionBtn.confirmNo()}>ביטול</button>
    </ConfirmBox>
  ) : (
    <ConfirmBox
      title={`למחוק את החשבונית ש${label(step.target)}?`}
      body={<>השורה תימחק מהמערכת והקובץ יעבור ל<b>אשפת ה-Drive</b> (משם אפשר לשחזר). המחיקה נרשמת ביומן המחיקות.</>}
    >
      <button type="button" onClick={() => del(step.target)} disabled={busy} style={decisionBtn.confirmYes(busy)}>כן, למחוק</button>
      <button type="button" onClick={() => setStep('decide')} disabled={busy} style={decisionBtn.confirmNo()}>ביטול</button>
    </ConfirmBox>
  )

  return (
    <DocDecisionDialog
      title="השוואת חשבוניות כפולות"
      icon={<AlertTriangle className="w-5 h-5" style={{ color: 'var(--ds-st-wait-dot)' }} />}
      lead={<>לשתי החשבוניות אותו ספק ואותו מספר. בדקי את המסמכים מימין, והחליטי: <b>שתיהן תקינות</b>, או <b>מחיקת אחת מהן</b>.</>}
      docs={docs}
      details={details}
      actions={actions}
      confirm={confirm}
      error={error}
      busy={busy}
      onClose={onClose}
      zIndex={zIndex}
    />
  )
}
