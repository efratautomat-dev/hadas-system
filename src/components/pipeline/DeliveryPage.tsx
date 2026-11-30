import { useEffect, useMemo, useState } from 'react'
import { signedDocUrl } from '../../lib/docUrl'
import {
  ChevronRight, ChevronDown, Link2, Unlink, UserCog, Scissors, FileText,
  Truck, Eye, ExternalLink, PackageCheck, StickyNote, Pencil,
} from 'lucide-react'
import { WorkMode, WorkModeButton } from '../shared/WorkMode'
import GoodsIntake from './GoodsIntake'
import { useIsWide } from '../../hooks/useIsWide'
import { completeAmounts, vatRateFor, vatPercentFor } from '../../lib/vat'
import { intakeLong, noDocumentReason, documentExpected } from '../../lib/intakeSource'
import { CopyButton } from '../ui/CopyButton'
import LineItemsEditor from './LineItemsEditor'
import { newLine, linesToText as linesToStored, type Line } from '../../lib/lineItems'
import { parseLines, parsedTotal, stripPrices, type ParsedLine } from '../../lib/lineItemsFormat'
import { useHidePrices } from '../../lib/viewerRole'
import { PdfPreviewButton, PdfPreviewModal, DocumentBody } from '../PdfPreviewModal'
import { supabase } from '../../lib/supabase'
import type { OrderLink } from '../../lib/pipelineSteps'
import type { DeliveryNote, Invoice, InvoiceCandidate, PipelineStage } from '../../data/mockData'
import type { Order } from '../../hooks/useOrders'
import type { CustomerStatus } from '../../lib/customerStatus'
import { CustomerStatusControl } from './CustomerOrdersBook'

// ── One delivery, as a PAGE ──────────────────────────────────────────────────
//
// This was a modal. The owner asked for full screens, and she is right for a
// reason beyond taste: the work here is COMPARING two documents, and a dialog
// floating over a list gives the documents a third of the room while the list
// underneath competes for attention. The invoice screen settled this argument
// already — document on one side, everything else on the other — so this follows
// it rather than inventing a third arrangement.
//
// Actions live in a rail down the side, not in a row at the bottom: the bottom of
// a two-pane page is somewhere you have to scroll to, and the decision is the
// point of the screen.
//
// Buttons are quiet by default. Exactly ONE action per state is filled with brand
// colour — the one the screen exists for. A colour that appears five times has
// stopped saying "this one".

function fmtILS(n: number | null | undefined) {
  return n == null ? '—' : '₪' + n.toLocaleString('he-IL')
}

const BTN_BASE: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: '7px', width: '100%',
  padding: '9px 13px', fontSize: '13px', fontWeight: 600, cursor: 'pointer',
  border: '1px solid var(--ds-border)', background: 'white', color: 'var(--ds-text-2)',
  fontFamily: 'inherit', textAlign: 'right', justifyContent: 'flex-start',
}
const BTN_PRIMARY: React.CSSProperties = {
  ...BTN_BASE, background: 'var(--brand-primary)', borderColor: 'var(--brand-primary)',
  color: 'white', fontWeight: 700,
}
const BTN_QUIET: React.CSSProperties = {
  ...BTN_BASE, border: 'none', background: 'transparent', color: 'var(--ds-muted)', fontWeight: 500,
}

// ── The note's table, as a table ─────────────────────────────────────────────
//
// "יש בכל תעודה טבלה מסודרת של פריט מחיר עלות וכמות למה זה לא עולה?" — it did not
// come up because the extractor was told to flatten it. Now that the three columns
// survive, showing them as a paragraph would waste them a second time.
//
// The total is computed, not read: it is the only figure here nobody printed, and
// it appears ONLY when every line carries a price. A partial sum looks like the
// delivery's value and is not — and nobody re-checks a number already sitting there.
function LineItemsTable({ lines, isoDate }: { lines: ParsedLine[]; isoDate?: string | null }) {
  // An employee sees what arrived and how many — never a price (05.11).
  const hidePrices = useHidePrices()
  const total = hidePrices ? null : parsedTotal(lines)
  // The price column on a supplier's note is printed BEFORE VAT, and so is the
  // one an employee types. Showing their sum alone as "סה‏ה‏כ" leaves the
  // reader to guess whether the delivery is worth that or 18% more — which is
  // exactly the guess the owner asked to stop making before she pays.
  const withVat = total == null ? null : completeAmounts({ net: total }, { rate: vatRateFor(isoDate), edited: 'net' })
  const anyFigures = lines.some(l => l.quantity || l.price)
  // The column appears only when something is in it — most deliveries have none,
  // and an always-present empty column is a column nobody reads.
  const anySku = lines.some(l => (l.sku ?? '').trim())
  return (
    <div style={{ marginTop: '11px', overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
        <thead>
          <tr style={{ color: 'var(--ds-muted)', fontSize: '13px', fontWeight: 700 }}>
            <th style={{ textAlign: 'start', padding: '0 0 5px' }}>פריט</th>
            {anySku && <th style={{ textAlign: 'start', padding: '0 0 5px', width: '84px' }}>דגם / מק״ט</th>}
            {anyFigures && <th style={{ textAlign: 'start', padding: '0 0 5px', width: '58px' }}>כמות</th>}
            {anyFigures && !hidePrices && <th style={{ textAlign: 'start', padding: '0 0 5px', width: '74px' }}>מחיר ליחידה</th>}
            {anyFigures && !hidePrices && <th style={{ textAlign: 'start', padding: '0 0 5px', width: '74px' }}>סה"כ</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => {
            const row = l.price ? (Number(l.price) || 0) * (Number(l.quantity) || 1) : null
            return (
              <tr key={i} style={{ borderTop: '1px solid var(--ds-border)' }}>
                <td style={{ padding: '5px 0', color: 'var(--ds-text-2)' }}>{l.item || '—'}</td>
                {anySku && <td style={{ padding: '5px 0', color: 'var(--ds-text-2)' }}>{l.sku || '—'}</td>}
                {anyFigures && <td style={{ padding: '5px 0', color: 'var(--ds-text-2)', fontVariantNumeric: 'tabular-nums' }}>{l.quantity || '—'}</td>}
                {anyFigures && !hidePrices && <td style={{ padding: '5px 0', color: 'var(--ds-text-2)', fontVariantNumeric: 'tabular-nums' }}>{l.price ? fmtILS(Number(l.price)) : '—'}</td>}
                {anyFigures && !hidePrices && <td style={{ padding: '5px 0', color: 'var(--ds-text-2)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{row == null ? '—' : fmtILS(row)}</td>}
              </tr>
            )
          })}
        </tbody>
        {withVat != null && (
          <tfoot>
            <tr style={{ borderTop: '1.5px solid var(--ds-border)' }}>
              <td colSpan={anySku ? 4 : 3} style={{ padding: '6px 0', color: 'var(--ds-muted)', fontSize: '13px', fontWeight: 700 }}>
                סה"כ לפי הפריטים · לפני מע"מ
              </td>
              <td style={{ padding: '6px 0', fontWeight: 700, color: 'var(--ds-text-2)', fontVariantNumeric: 'tabular-nums' }}>
                {fmtILS(withVat.net)}
              </td>
            </tr>
            <tr>
              <td colSpan={anySku ? 4 : 3} style={{ padding: '2px 0', color: 'var(--ds-muted)', fontSize: '13px', fontWeight: 700 }}>
                מע"מ {vatPercentFor(isoDate)}%
              </td>
              <td style={{ padding: '2px 0', color: 'var(--ds-text-2)', fontVariantNumeric: 'tabular-nums' }}>
                {fmtILS(withVat.vat)}
              </td>
            </tr>
            <tr>
              <td colSpan={anySku ? 4 : 3} style={{ padding: '2px 0 6px', color: 'var(--ds-text-2)', fontSize: '13px', fontWeight: 800 }}>
                סה"כ כולל מע"מ
              </td>
              <td style={{ padding: '2px 0 6px', fontWeight: 800, color: 'var(--brand-primary)', fontVariantNumeric: 'tabular-nums' }}>
                {fmtILS(withVat.gross)}
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

export default function DeliveryPage({
  note, stage, linked, invoices, isWide,
  onBack, onLoadCandidates, onLink, onUnlink,
  onChangeSupplier, onDismantle, onOpenInvoice, customerOrders = [],
  onSetCustomerStatus, pendingPair, onResolvePair,
  onRecordGoods, onGoodsWithInvoice, onSaveNotes, onSaveLineItems, onOpenInvoiceDetail,
  capturedBy, onReload,
}: {
  note: DeliveryNote
  stage: PipelineStage
  /** No longer drawn (the pipeline strip went with the pipeline, 05.11). */
  order?: OrderLink
  /**
   * EVERY invoice attached to this delivery, not one.
   *
   * The owner's rule: one order is one row, and several invoices belong ON that
   * row — a supplier who bills a delivery in parts does not make it two
   * deliveries. The link table has always allowed it; the screen read a single
   * column, so a second invoice was stored and invisible.
   */
  linked: Invoice[]
  /** Every invoice, for naming a candidate without a second fetch. */
  invoices: Invoice[]
  isWide: boolean
  onBack: () => void
  onLoadCandidates: (noteId: string) => Promise<InvoiceCandidate[]>
  onLink: (noteId: string, invoiceId: string) => Promise<void>
  /** Detach ONE invoice — a row may carry several. */
  onUnlink: (noteId: string, invoiceId?: string) => Promise<void>
  onChangeSupplier?: () => void
  /** Manager only. Absent = the control is not rendered at all. */
  onDismantle?: () => Promise<void>
  onOpenInvoice?: (invoiceId: string) => void
  /**
   * Record what arrived INTO this row, from this page.
   *
   * The owner's rule: every part that arrives opens a pipeline, and the work
   * continues FROM the row. A chain opened by an invoice knew its supplier and
   * knew it was waiting for goods, and the only way to feed it was to leave the
   * page, open קליטת סחורה, choose the supplier again, and then answer a
   * duplicate question about the row you were just standing on. The answer to
   * that question is on the screen, so it should not be asked.
   *
   * Same component the intake door uses, saving with `adopt` — so a delivery
   * recorded here and one recorded there are the same record, not two shapes of
   * one thing.
   */
  onRecordGoods?: (draft: {
    supplierId: string; supplierName: string
    isoDate: string; lineItems: string; noteNumber?: string
    amount?: number | null; storageUrl?: string | null
    employeeId?: string; adopt?: string; forceNew?: boolean
  }) => Promise<{ needsChoice?: boolean } | void>
  /**
   * A remark about this delivery. Absent = the block is not rendered.
   *
   * The goods page is where someone stands in front of the pallet, and until now
   * it was the one screen in the system with nowhere to write down what she saw.
   */
  onSaveNotes?: (notes: string) => Promise<void>
  /**
   * Correct the item list. Absent = the table stays read-only.
   *
   * "לפעמים הפענוח טועה וזה לא ברור מה הכוונה" — the reading is a machine's and
   * the goods are in front of whoever is looking at this page.
   */
  onSaveLineItems?: (lineItems: string) => Promise<void>
  /**
   * Open the invoice's OWN screen over this one — figures, category, notes — and
   * come straight back. Absent = the button is not rendered.
   */
  onOpenInvoiceDetail?: (invoiceId: string) => void
  /** Who is looking at this — passed to the handwritten reader for its log. */
  capturedBy?: string
  /**
   * "הסחורה הגיעה עם החשבונית" — the invoice on this row IS the record of what
   * arrived, so nothing needs typing. Offered only where it is true: a row still
   * waiting for goods that already carries an invoice.
   */
  onGoodsWithInvoice?: () => Promise<void>
  /** Re-read the row after the camera wrote straight into it (that path does not
   *  go through `onRecordGoods`, so nothing else would know it changed). */
  onReload?: () => Promise<void> | void
  /**
   * Customer orders riding on this delivery.
   *
   * Someone is waiting for these by name. Without them on this screen the person
   * approving a delivery cannot see that a customer has been promised something
   * in it — and the call telling her it arrived is the whole point of having
   * written her down.
   */
  customerOrders?: Order[]
  /**
   * Move a waiting customer's line from HERE.
   *
   * She marks "נמסרה הודעה" the moment she puts the phone down, and that moment
   * is while she is looking at the delivery it arrived in. Sending her to another
   * screen to record it is how it stops being recorded.
   */
  onSetCustomerStatus?: (orderId: string, next: CustomerStatus) => Promise<void>
  /**
   * The supplier's own note, arrived after this delivery was typed by hand — and
   * the answer to whether they are the same shipment. Absent = nothing to ask.
   */
  pendingPair?: DeliveryNote | null
  onResolvePair?: (arrivedId: string, action: 'absorb' | 'keep') => Promise<void>
}) {
  const hidePrices = useHidePrices()
  const [candidates, setCandidates] = useState<InvoiceCandidate[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'dismantle' | 'goodsWithInvoice' | null>(null)
  const isPhone = !useIsWide(640)
  // A failed action said nothing: act() had a finally and no catch, so a link,
  // unlink, "arrived with the invoice" or pair answer that the server refused
  // became an unhandled rejection and the page simply stayed as it was.
  const [actErr, setActErr] = useState<string | null>(null)
  // "ביטול קישור" was one tap on small grey text, on a page where a link is
  // meant to be final. It now asks first — keyed by invoice, since a note can
  // carry several.
  const [unlinkAsk, setUnlinkAsk] = useState<string | null>(null)
  const [docView, setDocView] = useState<{ url: string; previewSrc?: string } | null>(null)
  // Shut until asked for. The block is the widest thing on the page and most
  // visits to a row are to READ it — what arrived, what it was billed against —
  // not to add to it. An open form at the top pushes the row's own facts down
  // the screen on every visit to serve the one visit that came to write.
  const [intakeOpen, setIntakeOpen] = useState(false)
  const [editingLines, setEditingLines] = useState(false)
  const [lineDraft, setLineDraft] = useState<Line[]>([])
  const [noteDraft, setNoteDraft] = useState(note.notes ?? '')
  const [noteState, setNoteState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  // Opening a DIFFERENT delivery must not carry the previous one's draft across —
  // a remark about the wrong pallet is worse than no remark.
  //
  // Adjusted DURING RENDER rather than in an effect: this is the React-documented
  // way to reset state when a prop changes, it costs no second paint, and it does
  // not add another `set-state-in-effect` to a baseline that already carries
  // fourteen of them.
  const [draftFor, setDraftFor] = useState(note.id)
  if (draftFor !== note.id) {
    setDraftFor(note.id)
    setNoteDraft(note.notes ?? '')
    setNoteState('idle')
    setEditingLines(false)
  }
  const [pane, setPane] = useState<'note' | 'invoice'>('note')
  const [workMode, setWorkMode] = useState(false)
  // A supplier who bills one delivery in parts is ordinary, so attaching another
  // invoice stays possible — behind a click, because it is not the common case and
  // an always-open candidate list reads as "this is unfinished".
  const [showMore, setShowMore] = useState(false)

  // A delivery still wants an invoice while it has none. With one or more
  // attached the list stays reachable — a second invoice on the same goods is
  // ordinary — but it is no longer what the screen is asking for.
  const invoice = linked[0]
  const needsInvoice = stage === 'awaiting_invoice' || stage === 'awaiting_goods'

  useEffect(() => {
    if (!needsInvoice) return
    let alive = true
    onLoadCandidates(note.id).then(c => { if (alive) setCandidates(c) })
    return () => { alive = false }
  }, [note.id, needsInvoice, onLoadCandidates])

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setActErr(null)
    try { await fn() }
    catch (e) {
      console.error('[delivery] action failed:', e)
      setActErr(`הפעולה לא נשמרה — ${e instanceof Error ? e.message : String(e)}. אפשר לנסות שוב.`)
    }
    finally { setBusy(false); setConfirm(null); setUnlinkAsk(null) }
  }

  // A Storage path is not a URL — ingested notes carry only a path, signed here on
  // demand. Drive links open directly.
  const openStored = async (path: string) => {
    const data = await signedDocUrl(path, 3600)
    if (data?.signedUrl) setDocView({ url: path, previewSrc: data.signedUrl })
  }

  // The note's own table. `parseLines` is forgiving by design: a row written
  // before the extractor asked for the columns comes back as an item with no
  // figures, which is exactly what it is — the panel degrades to the list it used
  // to be instead of going blank.
  const parsedLines = useMemo(() => parseLines(hidePrices ? stripPrices(note.lineItems ?? '') : note.lineItems), [note.lineItems, hidePrices])

  const noteDoc    = note.driveFileLink || note.storageUrl || ''
  const invoiceDoc = invoice?.driveFileLink || ''
  const shown      = pane === 'note' ? noteDoc : invoiceDoc

  // ── The pane SHOWS the document ────────────────────────────────────────────
  //
  // It used to hold a line of grey text telling the reader to press "הגדל", which
  // made half the screen an advertisement for a button. The invoice screen renders
  // the document inline and has done since it was built; this pane exists to be
  // the same surface for a delivery, so it resolves on mount rather than on click.
  //
  // Precedence copied from the invoice pane deliberately: a signed URL from the
  // private bucket first (it works without Drive permissions), Drive only for
  // legacy rows that predate Storage. `direct` marks a URL that is already
  // embeddable so DocumentBody skips the Drive-preview transform.
  //
  // One hour, not two minutes: the pane stays mounted for as long as she is
  // reading, and a short URL expires into a blank frame mid-comparison.
  const [docSrc, setDocSrc]     = useState<{ url: string; direct: boolean } | null>(null)
  const [docState, setDocState] = useState<'loading' | 'ready' | 'none'>('loading')

  const paneStoragePath = pane === 'note'
    ? (note.driveFileLink ? '' : (note.storageUrl ?? ''))
    : (invoice?.storage_url ?? '')
  const paneDriveLink = pane === 'note' ? (note.driveFileLink ?? '') : invoiceDoc

  useEffect(() => {
    let cancelled = false
    const settle = (src: { url: string; direct: boolean } | null) => {
      if (cancelled) return
      setDocSrc(src)
      setDocState(src ? 'ready' : 'none')
    }
    ;(async () => {
      // Inside the async body, not the effect's: switching panes must clear the
      // previous document (otherwise the note's scan sits under the חשבונית tab
      // for a beat and reads as the wrong file), but a synchronous setState in an
      // effect body is a cascading render.
      setDocState('loading')
      const path = paneStoragePath.trim()
      if (path) {
        if (/^https?:\/\//i.test(path)) return settle({ url: path, direct: true })
        const { data, error } = await supabase.storage.from('documents').createSignedUrl(path, 3600)
        if (!error && data?.signedUrl) return settle({ url: data.signedUrl, direct: true })
        console.error('[delivery] pane createSignedUrl failed:', error)
      }
      const drive = paneDriveLink.trim()
      if (drive) return settle({ url: drive, direct: false })
      settle(null)
    })()
    return () => { cancelled = true }
  }, [paneStoragePath, paneDriveLink])


  // The document pane's content — a function so "מצב עבודה" (demo) can show the
  // very same pane over the whole screen without a second copy of its markup.
  const docPaneInner = (inOverlay: boolean) => (
    <>
      <div className="flex items-center justify-between" style={{ padding: '8px 12px', background: 'var(--ds-th-bg)', borderBottom: '1px solid var(--ds-border)', flexShrink: 0 }}>
        <div className="flex gap-1">
          {([['note', 'תעודה'], ['invoice', 'חשבונית']] as const).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setPane(k)}
              disabled={k === 'invoice' && !invoice}
              style={{
                padding: '5px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                border: '1px solid ' + (pane === k ? 'var(--brand-primary)' : 'var(--ds-border)'),
                background: pane === k ? 'var(--brand-primary)' : 'white',
                color: pane === k ? 'white' : (k === 'invoice' && !invoice) ? 'var(--ds-border)' : 'var(--ds-text-2)',
                fontFamily: 'inherit',
              }}
            >{label}</button>
          ))}
        </div>
        {/* ── The whole invoice, from here ─────────────────────────────
            The owner: "בעמוד הסחורה אנחנו רוצים שיהיה הכל — כפתור הצג פרטים
            שפותח את מסך החשבונית המלא, וניתן לרשום הערות, לסגור ולהיות שוב
            במסך הסחורה." The document pane shows the SCAN; everything the
            system knows about the invoice — its figures, its category, its
            notes — lived on another screen, and going there meant losing
            your place here. */}
        {pane === 'invoice' && invoice && onOpenInvoiceDetail && (
          <button
            onClick={() => onOpenInvoiceDetail(invoice.id)}
            className="inline-flex items-center gap-1.5"
            style={{ padding: '5px 10px', border: '1px solid var(--brand-primary)', background: 'white', color: 'var(--brand-primary)', fontSize: '13px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', marginInlineStart: 'auto', marginInlineEnd: '6px' }}
          ><FileText size={13} />הצג פרטים</button>
        )}
        {/* ST-02 (30.11): "ביטול קישור" where the two documents are being
            compared — the moment she sees they don't belong together. Same
            two-step confirmation as in "על מה חויבנו". */}
        {pane === 'invoice' && invoice && linked.some(l => l.id === invoice.id) && (unlinkAsk === invoice.id ? (
          <span className="inline-flex items-center gap-1.5" style={{ marginInlineEnd: '6px', fontSize: '13px' }}>
            <span style={{ color: 'var(--ds-text-2)' }}>לבטל את הקישור?</span>
            <button disabled={busy} onClick={() => act(() => onUnlink(note.id, invoice.id))}
              style={{ padding: '5px 10px', border: '1px solid var(--ds-st-error)', background: 'white', color: 'var(--ds-st-error)', fontSize: '13px', fontWeight: 700, cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit' }}>כן, לבטל</button>
            <button onClick={() => setUnlinkAsk(null)}
              style={{ padding: '5px 8px', border: 'none', background: 'transparent', color: 'var(--ds-text-2)', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}>לא</button>
          </span>
        ) : (
          <button disabled={busy} onClick={() => setUnlinkAsk(invoice.id)}
            className="inline-flex items-center gap-1.5"
            style={{ padding: '5px 10px', border: '1px solid var(--ds-border)', background: 'white', color: 'var(--ds-text-2)', fontSize: '13px', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit', marginInlineEnd: '6px' }}
          ><Unlink size={13} />ביטול קישור</button>
        ))}
        {shown && (
          <button
            onClick={() => (pane === 'note' && !note.driveFileLink && note.storageUrl)
              ? openStored(note.storageUrl)
              : setDocView({ url: shown })}
            className="inline-flex items-center gap-1.5"
            style={{ padding: '5px 10px', border: '1px solid var(--ds-border)', background: 'white', color: 'var(--brand-primary)', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}
          ><Eye size={13} />הגדל</button>
        )}
        {/* "מצב עבודה" — the same pane over the whole screen. */}
        {!inOverlay && (
          <span style={{ marginInlineStart: '6px' }}><WorkModeButton onClick={() => setWorkMode(true)} /></span>
        )}
      </div>
      <div style={{ flex: 1, overflow: 'auto', display: 'flex', minHeight: 0 }}>
        {docState === 'loading' ? (
          <div style={{ margin: 'auto', fontSize: '13px', color: 'var(--ds-muted)' }}>טוען מסמך…</div>
        ) : docState === 'none' ? (
          <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--ds-muted)', padding: '20px' }}>
            <FileText size={34} style={{ margin: '0 auto 10px', display: 'block', opacity: 0.5 }} />
            <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '4px' }}>
              {pane === 'invoice' ? 'אין חשבונית מוצמדת' : 'אין מסמך מצורף'}
            </div>
            <div style={{ fontSize: '13px', maxWidth: '260px', margin: '0 auto' }}>
              {pane === 'invoice'
                ? 'לתעודה הזו עוד לא הוצמדה חשבונית'
                : noDocumentReason(note.intakeSource)}
            </div>
            {/* A missing file on a row that was MADE from a document is a
                loss, not a state, and it is said in the colour of one. */}
            {pane === 'note' && documentExpected(note.intakeSource) && (
              <div style={{ fontSize: '13px', color: 'var(--ds-st-wait)', fontWeight: 700, marginTop: '6px' }}>
                הפענוח נשמר בלי המסמך שממנו נקרא
              </div>
            )}
          </div>
        ) : (
          <DocumentBody
            url={docSrc!.url}
            previewSrc={docSrc!.direct ? docSrc!.url : undefined}
          />
        )}
      </div>
    </>
  )

  return (
    <div className="space-y-4 touch-targets">
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5"
        style={{ background: 'transparent', border: 'none', color: 'var(--ds-text-2)', fontSize: '13.5px', cursor: 'pointer', padding: 0 }}
      ><ChevronRight className="w-4 h-4" />חזרה</button>

      <div className="flex items-center gap-3 flex-wrap">
        <Truck className="w-5 h-5" style={{ color: 'var(--brand-primary)' }} />
        <h1 className="font-bold text-gray-800" style={{ fontSize: '19px', margin: 0 }}>
          {note.supplierName}{note.noteNumber ? ` · תעודה ${note.noteNumber}` : ''}
        </h1>
        {/* No stage label (owner, 05.11: status labels only on customer orders). */}
        {/* Which door this row came through, beside its name. The owner asked for
            it after meeting a delivery whose items were on screen and whose
            document was not: with four intakes writing one word, nothing on the
            page said whether that was a typed receipt (no document ever existed)
            or a reading whose photograph had been lost. */}
        <span
          style={{
            padding: '4px 10px', fontSize: '13px', background: 'var(--ds-tag-bg)',
            border: '1px solid var(--ds-border)', color: 'var(--ds-text-2)', fontWeight: 600,
          }}
        >{intakeLong(note.intakeSource)}</span>
      </div>

      <div
        style={{
          display: 'flex', gap: '16px', alignItems: 'flex-start',
          flexDirection: isWide ? 'row' : 'column',
        }}
      >
        {/* ── Document pane. Same shape as the invoice screen: the working
              surface gets half the width and stays put while the other side
              scrolls. Two documents share it through a switch, because the job
              is comparing them and side-by-side thirds are unreadable. */}
        <div style={{
          background: 'var(--ds-tag-bg)', border: '1px solid var(--ds-border)', overflow: 'hidden',
          display: 'flex', flexDirection: 'column',
          ...(isWide
            ? { flex: '1 1 50%', position: 'sticky' as const, top: '8px', height: 'calc(100vh - 150px)' }
            : { width: '100%', height: '55vh' }),
        }}>
          {workMode
            ? <div style={{ margin: 'auto', fontSize: '13px', color: 'var(--ds-muted)' }}>המסמך פתוח במצב עבודה</div>
            : docPaneInner(false)}
        </div>

        {/* ── Details + actions ──────────────────────────────────────────── */}
        <div style={{ flex: isWide ? '1 1 50%' : undefined, width: isWide ? undefined : '100%', display: 'grid', gap: '14px' }}>
          {/* On a phone the 180px action column left the details ~160px. There it
              is ONE column, the actions FIRST (order −1 below): the decision is what
              the page is for, and it must not be a scroll away. */}
          <div style={{ display: 'grid', gridTemplateColumns: isPhone ? 'minmax(0,1fr)' : 'minmax(0,1fr) 180px', gap: '14px' }}>
            <div style={{ display: 'grid', gap: '14px', minWidth: 0 }}>
              {/* ── The goods are what this row is missing ──────────────────
                  Only while it is actually waiting for them, and only when the
                  caller offers the write. `onArrived` is NOT the same thing: that
                  one belongs to an ORDER and moves the order's own state. This is
                  for any row waiting on goods — most often one an invoice opened,
                  where nothing else on the page could feed it. */}
              {stage === 'awaiting_goods' && onRecordGoods && (
                intakeOpen ? (
                  <div>
                    <GoodsIntake
                      inline
                      adoptNoteId={note.id}
                      suppliers={[]}
                      lockedSupplier={{ id: note.supplierId, name: note.supplierName }}
                      capturedBy={capturedBy}
                      onCreate={onRecordGoods}
                      onClose={() => { setIntakeOpen(false); void onReload?.() }}
                    />
                    <button
                      onClick={() => setIntakeOpen(false)}
                      className="inline-flex items-center gap-1"
                      style={{
                        background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)',
                        fontSize: '13px', fontWeight: 600, fontFamily: 'inherit', padding: '6px 2px 0',
                      }}
                    ><ChevronDown className="w-3.5 h-3.5" style={{ transform: 'rotate(180deg)' }} />סגירה</button>
                  </div>
                ) : (
                  // The closed state is still an INVITATION, not a bare arrow: a
                  // row waiting for goods is waiting for exactly this, and the
                  // line has to say so or the triangle is a control nobody opens.
                  <button
                    onClick={() => setIntakeOpen(true)}
                    className="bg-white border flex items-center gap-2 w-full text-right"
                    style={{
                      borderColor: 'var(--ds-border)', padding: '11px 14px', cursor: 'pointer',
                      font: 'inherit', color: 'var(--ds-text)',
                    }}
                  >
                    <ChevronDown className="w-4 h-4" style={{ color: 'var(--brand-primary)', flex: 'none' }} />
                    <PackageCheck className="w-4 h-4" style={{ color: 'var(--brand-primary)', flex: 'none' }} />
                    <span style={{ fontSize: '13.5px', fontWeight: 700 }}>הסחורה הגיעה?</span>
                    <span style={{ fontSize: '13px', color: 'var(--ds-muted)' }}>
                      {linked.length > 0
                        ? 'רק אם צריך — החשבונית המוצמדת מספיקה כתיעוד'
                        : 'הקלדה · דף בכתב יד · צילום התעודה'}
                    </span>
                  </button>
                )
              )}

              <section className="bg-white border" style={{ borderColor: 'var(--ds-border)', padding: '14px 16px' }}>
                <h4 className="font-bold" style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: '0 0 9px' }}>מה הגיע</h4>
                <Row k="תעודה" v={note.noteNumber || '—'} />
                <Row k="תאריך" v={note.date || '—'} />
                {!hidePrices && <Row k="סכום" v={fmtILS(note.amount || null)} />}
                {editingLines ? (
                  <div style={{ marginTop: '10px' }}>
                    <LineItemsEditor lines={lineDraft} onChange={setLineDraft} isoDate={note.isoDate} />
                    <div className="flex items-center gap-2" style={{ marginTop: '7px' }}>
                      <button
                        disabled={busy}
                        onClick={() => act(async () => {
                          await onSaveLineItems!(linesToStored(lineDraft))
                          setEditingLines(false)
                        })}
                        className="font-bold text-white"
                        style={{ background: 'var(--brand-primary)', border: 'none', padding: '6px 14px', fontSize: '13px', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit' }}
                      >שמירת הפריטים</button>
                      <button
                        onClick={() => setEditingLines(false)}
                        style={{ background: 'none', border: 'none', color: 'var(--ds-muted)', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}
                      >ביטול</button>
                    </div>
                  </div>
                ) : (
                  <>
                    {parsedLines.length > 0 && <LineItemsTable lines={parsedLines} isoDate={note.isoDate} />}
                    {/* Offered whether or not there are lines: an empty reading is
                        the case that needs correcting most. */}
                    {onSaveLineItems && (
                      <button
                        onClick={() => {
                          setLineDraft(parsedLines.length
                            ? parsedLines.map(l => ({ ...newLine(), item: l.item, sku: l.sku, quantity: l.quantity, price: l.price }))
                            : [newLine(), newLine()])
                          setEditingLines(true)
                        }}
                        className="inline-flex items-center gap-1"
                        style={{
                          background: 'none', border: 'none', padding: 0, marginTop: '8px',
                          color: 'var(--brand-primary)', fontSize: '13px', fontWeight: 700,
                          cursor: 'pointer', fontFamily: 'inherit',
                        }}
                      ><Pencil className="w-3.5 h-3.5" />{parsedLines.length ? 'תיקון הפריטים' : 'רישום הפריטים'}</button>
                    )}
                  </>
                )}
              </section>

              {onSaveNotes && (
                <section className="bg-white border" style={{ borderColor: 'var(--ds-border)', padding: '14px 16px' }}>
                  <div className="flex items-center gap-2" style={{ marginBottom: '7px' }}>
                    <StickyNote size={14} style={{ color: 'var(--brand-primary)' }} />
                    <h4 className="font-bold" style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: 0 }}>הערות למשלוח</h4>
                    <CopyButton text={noteDraft} title="העתקת ההערה" size={13} />
                    <span style={{ marginInlineStart: 'auto', fontSize: '13px', color: 'var(--ds-muted)' }}>
                      מופיעה גם בהערות הספק
                    </span>
                  </div>
                  <textarea
                    value={noteDraft}
                    onChange={e => { setNoteDraft(e.target.value); setNoteState('idle') }}
                    placeholder="מה היה חסר, מה הגיע פגום, מה אמר הנהג…"
                    style={{
                      width: '100%', minHeight: '54px', resize: 'vertical', fontFamily: 'inherit',
                      fontSize: '13px', lineHeight: 1.55, color: 'var(--ds-text)',
                      background: 'var(--ds-th-bg)', border: '1px solid var(--ds-border)', padding: '7px 9px',
                    }}
                  />
                  <div className="flex items-center gap-2" style={{ marginTop: '7px' }}>
                    <button
                      disabled={noteState === 'saving' || noteDraft === (note.notes ?? '')}
                      onClick={async () => {
                        setNoteState('saving')
                        try { await onSaveNotes(noteDraft); setNoteState('saved') }
                        catch { setNoteState('error') }
                      }}
                      className="font-bold"
                      style={{
                        background: noteDraft === (note.notes ?? '') ? 'var(--ds-border)' : 'var(--brand-primary)',
                        color: 'white', border: 'none', padding: '6px 14px', fontSize: '13px',
                        cursor: noteDraft === (note.notes ?? '') ? 'default' : 'pointer', fontFamily: 'inherit',
                      }}
                    >שמירת הערה</button>
                    <span style={{ fontSize: '13px', color: noteState === 'error' ? 'var(--ds-st-error)' : 'var(--ds-muted)' }}>
                      {noteState === 'saving' ? 'שומר…'
                        : noteState === 'saved' ? 'ההערה נשמרה'
                        : noteState === 'error' ? 'ההערה לא נשמרה — נסי שוב'
                        : ''}
                    </span>
                  </div>
                </section>
              )}

              <section className="bg-white border" style={{ borderColor: 'var(--ds-border)', padding: '14px 16px' }}>
                <h4 className="font-bold" style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: '0 0 9px' }}>על מה חויבנו</h4>
                {linked.length > 0 ? (
                  linked.map((inv, i) => (
                    <div key={inv.id} style={{ paddingTop: i > 0 ? '10px' : 0, marginTop: i > 0 ? '10px' : 0, borderTop: i > 0 ? '1px solid var(--ds-row-line)' : undefined }}>
                      <Row k="חשבונית" v={inv.invoiceNumber || inv.id} />
                      <Row k="תאריך" v={inv.date || '—'} />
                      {/* The employee gets no amount row at all — the same rule as the
                          supplier card: omit the column, don't show an empty one. */}
                      {!hidePrices && <Row k="סכום" v={fmtILS(inv.amount ?? null)} />}
                      <div className="flex items-center gap-2" style={{ marginTop: '6px' }}>
                        {inv.driveFileLink ? (
                          <PdfPreviewButton url={inv.driveFileLink} title="צפייה בחשבונית" />
                        ) : null}
                        {onOpenInvoice && (
                          <button
                            onClick={() => onOpenInvoice(inv.id)}
                            className="inline-flex items-center gap-1.5 font-semibold"
                            style={{ background: 'transparent', border: 'none', color: 'var(--brand-primary)', fontSize: '13px', cursor: 'pointer', padding: 0 }}
                          ><ExternalLink className="w-3.5 h-3.5" />פתיחה</button>
                        )}
                        {unlinkAsk !== inv.id && (
                          <button
                            disabled={busy}
                            onClick={() => setUnlinkAsk(inv.id)}
                            className="inline-flex items-center gap-1.5"
                            style={{ background: 'transparent', border: 'none', color: 'var(--ds-muted)', fontSize: '13px', cursor: busy ? 'wait' : 'pointer', padding: 0 }}
                          ><Unlink className="w-3.5 h-3.5" />ביטול קישור</button>
                        )}
                      </div>
                      {unlinkAsk === inv.id && (
                        <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: '8px' }}>
                          <span style={{ fontSize: '13px', color: 'var(--ds-text-2)' }}>לבטל את הקישור לחשבונית הזו?</span>
                          <button
                            disabled={busy}
                            onClick={() => act(() => onUnlink(note.id, inv.id))}
                            style={{ ...BTN_BASE, borderColor: 'var(--ds-st-error)', color: 'var(--ds-st-error)', fontWeight: 700 }}
                          >כן, לבטל</button>
                          <button onClick={() => setUnlinkAsk(null)} style={BTN_QUIET}>לא</button>
                        </div>
                      )}
                    </div>
                  ))
                ) : (
                  <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: 0 }}>עדיין לא הוצמדה חשבונית.</p>
                )}
              </section>

              {/* ── The supplier's note turned up ─────────────────────────────
                  Same block as the customer one below, on purpose: both are
                  "someone else's fact about this delivery", and a person reading
                  the page should recognise the shape before reading the words.
                  Answered here, where the goods and the document are both on
                  screen — the only place the question can honestly be settled. */}
              {pendingPair && onResolvePair && (
                <section
                  className="border"
                  style={{ borderColor: 'var(--ds-tint-wait-line)', background: 'var(--ds-tint-wait)', padding: '14px 16px' }}
                >
                  <h4 className="font-bold" style={{ fontSize: '13px', color: 'var(--ds-st-wait)', margin: '0 0 6px' }}>
                    הגיעה תעודת משלוח מהספק
                  </h4>
                  <p style={{ fontSize: '13px', color: 'var(--ds-text-2)', margin: '0 0 4px' }}>
                    {pendingPair.noteNumber ? `תעודה ${pendingPair.noteNumber}` : 'תעודה ללא מספר'}
                    {pendingPair.date ? ` · ${pendingPair.date}` : ''}
                  </p>
                  <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: '0 0 10px' }}>
                    האם זו אותה סחורה שנקלטה כאן ידנית?
                  </p>
                  <div className="flex items-center gap-2 flex-wrap">
                    {(pendingPair.driveFileLink || pendingPair.storageUrl) && (
                      <button
                        onClick={() => (pendingPair.driveFileLink
                          ? setDocView({ url: pendingPair.driveFileLink })
                          : openStored(pendingPair.storageUrl!))}
                        className="inline-flex items-center gap-1.5"
                        style={{ padding: '6px 11px', border: '1px solid var(--ds-border)', background: 'white', color: 'var(--brand-primary)', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' }}
                      ><Eye size={13} />צפייה בתעודה</button>
                    )}
                    <button
                      disabled={busy}
                      onClick={() => act(async () => { await onResolvePair(pendingPair.id, 'absorb'); onBack() })}
                      className="font-semibold text-white"
                      style={{ background: 'var(--brand-primary)', border: 'none', padding: '6px 13px', fontSize: '13px', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit' }}
                    >כן — התעודה מחליפה</button>
                    <button
                      disabled={busy}
                      onClick={() => act(() => onResolvePair(pendingPair.id, 'keep'))}
                      style={{ background: 'white', border: '1px solid var(--ds-border)', color: 'var(--ds-th-text)', padding: '6px 13px', fontSize: '13px', fontWeight: 600, cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit' }}
                    >לא — משלוח אחר</button>
                  </div>
                  {/* Said plainly, because "מחליפה" beside a document reads like
                      deletion and the answer is not obvious from the button. */}
                  <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: '8px 0 0' }}>
                    "מחליפה" משאירה את התעודה של הספק ואת המסמך שלה, ומוחקת את השורה הידנית.
                  </p>
                </section>
              )}

              {customerOrders.length > 0 && (
                <section
                  className="border"
                  style={{ borderColor: 'var(--ds-tint-error-2)', background: 'var(--brand-active-bg)', padding: '14px 16px' }}
                >
                  <h4 className="font-bold" style={{ fontSize: '13px', color: 'var(--brand-primary)', margin: '0 0 9px' }}>
                    {customerOrders.length === 1 ? 'לקוחה מחכה למשלוח הזה' : `${customerOrders.length} לקוחות מחכות למשלוח הזה`}
                  </h4>
                  {customerOrders.map(o => (
                    <div
                      key={o.id}
                      className="flex items-start justify-between gap-3 flex-wrap"
                      style={{ padding: '6px 0', borderTop: '1px solid var(--ds-tint-error-2)' }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <p className="font-bold text-gray-800" style={{ fontSize: '13.5px', margin: 0 }}>
                          {o.customerName}
                          {o.customerPhone && (
                            <span dir="ltr" style={{ fontWeight: 400, color: 'var(--ds-text-2)', fontSize: '13px' }}>
                              {` · ${o.customerPhone}`}
                            </span>
                          )}
                        </p>
                        <p style={{ fontSize: '13px', color: 'var(--ds-text-2)', margin: '2px 0 0' }}>{o.description || '—'}</p>
                      </div>
                      <div style={{ flex: 'none' }}>
                        <CustomerStatusControl order={o} onSet={onSetCustomerStatus} />
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {(needsInvoice || showMore) && (
                <section className="bg-white border" style={{ borderColor: 'var(--ds-border)', padding: '14px 16px' }}>
                  <h4 className="font-bold text-gray-700" style={{ fontSize: '13px', margin: '0 0 3px' }}>
                    {linked.length > 0 ? 'הצמדת חשבונית נוספת' : 'חשבוניות אפשריות'}
                  </h4>
                  <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: '0 0 10px' }}>
                    לפי ספק, קרבת תאריך וסכום. ההצמדה רק בלחיצה שלך.
                  </p>
                  {candidates === null ? (
                    <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: 0 }}>טוען…</p>
                  ) : candidates.length === 0 ? (
                    <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: 0 }}>לא נמצאה חשבונית מתאימה בחודש וחצי האחרונים.</p>
                  ) : (
                    <div className="grid gap-2">
                      {candidates.map(c => {
                        const inv = invoices.find(i => i.id === c.invoice_id)
                        // Already on this row — offering it again invites a
                        // duplicate link that resolves to nothing.
                        if (linked.some(l => l.id === c.invoice_id)) return null
                        return (
                          <div key={c.invoice_id} className="flex items-center justify-between gap-2 border flex-wrap" style={{ borderColor: 'var(--ds-border)', padding: '10px 12px' }}>
                            <div style={{ fontSize: '13px', minWidth: 0 }}>
                              <span className="font-semibold">{inv?.invoiceNumber || c.invoice_number || c.invoice_id}</span>
                              <span style={{ color: 'var(--ds-muted)' }}>
                                {' · '}{inv?.date || c.invoice_date || '—'}
                                {c.day_gap != null && ` · הפרש ${c.day_gap} ימים`}
                              </span>
                              {c.amount_match && <span style={{ color: 'var(--ds-st-done)', fontWeight: 700 }}>{' · סכום זהה'}</span>}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {inv?.driveFileLink && (
                                <button
                                  onClick={() => setDocView({ url: inv.driveFileLink! })}
                                  title="צפייה בחשבונית"
                                  style={{ padding: '5px 8px', border: '1px solid var(--ds-border)', background: 'white', color: 'var(--brand-primary)', cursor: 'pointer' }}
                                ><Eye size={13} /></button>
                              )}
                              <button
                                disabled={busy}
                                onClick={() => act(() => onLink(note.id, c.invoice_id))}
                                className="inline-flex items-center gap-1.5"
                                style={{ padding: '6px 11px', fontSize: '13px', fontWeight: 700, border: '1px solid var(--brand-primary)', background: 'white', color: 'var(--brand-primary)', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit' }}
                              ><Link2 className="w-3.5 h-3.5" />הצמדה</button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
              )}
            </div>

            {/* ── The action rail ──────────────────────────────────────────
                Down the side and sticky, because the decision is what the page
                is for and it should never be somewhere you scroll to find. */}
            {/* Sticky below the app's own sticky header (60px + a gap) — at 8px it
                slid underneath it. Not sticky on a phone, where it sits on top. */}
            <aside style={{
              display: 'grid', gap: '7px', alignContent: 'start',
              ...(isPhone ? { order: -1 } : { position: 'sticky' as const, top: '72px' }),
            }}>
              <span style={{ fontSize: '13px', fontWeight: 800, color: 'var(--ds-muted)', letterSpacing: '.05em' }}>פעולות</span>
              {actErr && (
                <p role="alert" style={{ fontSize: '13px', color: 'var(--ds-st-error)', margin: 0 }}>{actErr}</p>
              )}

              {/* The shortcut the owner asked for, and the reason it is a BUTTON
                  and not a rule: the system cannot know whether the goods came
                  with the invoice or are still on the way. A person can, and one
                  click is cheaper than typing out a document already attached
                  here. */}
              {stage === 'awaiting_goods' && linked.length > 0 && onGoodsWithInvoice && (
                confirm === 'goodsWithInvoice' ? (
                  <>
                    <p style={{ fontSize: '13px', color: 'var(--ds-text-2)', margin: 0 }}>
                      החשבונית תיחשב כתיעוד של מה שהגיע.
                    </p>
                    <button
                      disabled={busy}
                      onClick={() => act(async () => { await onGoodsWithInvoice(); setConfirm(null) })}
                      style={BTN_PRIMARY}
                    ><PackageCheck className="w-4 h-4" />כן, הגיעה עם החשבונית</button>
                    <button onClick={() => setConfirm(null)} style={BTN_QUIET}>ביטול</button>
                  </>
                ) : (
                  <button onClick={() => setConfirm('goodsWithInvoice')} style={BTN_PRIMARY}>
                    <PackageCheck className="w-4 h-4" />הסחורה הגיעה עם החשבונית
                  </button>
                )
              )}

              {linked.length > 0 && !showMore && (
                <button onClick={() => setShowMore(true)} style={BTN_BASE}>
                  <Link2 className="w-4 h-4" />הצמדת חשבונית נוספת
                </button>
              )}
              {onChangeSupplier && (
                <button onClick={onChangeSupplier} style={BTN_BASE}>
                  <UserCog className="w-4 h-4" />שינוי ספק
                </button>
              )}

              {stage === 'in_ledger' && (
                <p className="inline-flex items-center gap-1.5" style={{ fontSize: '13px', color: 'var(--ds-st-done)', margin: '4px 0 0' }}>
                  <FileText className="w-3.5 h-3.5" />נכנס לכרטסת. נספר פעם אחת.
                </p>
              )}

              {onDismantle && (
                confirm === 'dismantle' ? (
                  <>
                    <p style={{ fontSize: '13px', color: 'var(--ds-text-2)', margin: '8px 0 0' }}>
                      הקשרים יפורקו. <b>המסמכים יישארו</b> ואפשר יהיה לשייך מחדש.
                    </p>
                    <button
                      disabled={busy}
                      onClick={() => act(async () => { await onDismantle(); onBack() })}
                      style={{ ...BTN_BASE, borderColor: 'var(--ds-st-error)', color: 'var(--ds-st-error)', fontWeight: 700 }}
                    >כן, פרקי</button>
                    <button onClick={() => setConfirm(null)} style={BTN_QUIET}>ביטול</button>
                  </>
                ) : (
                  <button onClick={() => setConfirm('dismantle')} style={{ ...BTN_QUIET, marginTop: '8px' }}>
                    <Scissors className="w-3.5 h-3.5" />פירוק הפייפליין
                  </button>
                )
              )}
            </aside>
          </div>
        </div>
      </div>

      {docView && (
        <PdfPreviewModal url={docView.url} previewSrc={docView.previewSrc} onClose={() => setDocView(null)} />
      )}
      <WorkMode open={workMode} onClose={() => setWorkMode(false)} title={`תעודה ${note.noteNumber || note.id}`}>
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--ds-tag-bg)' }}>
          {docPaneInner(true)}
        </div>
      </WorkMode>
    </div>
  )
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-3" style={{ padding: '4px 0', fontSize: '13.5px' }}>
      <span style={{ color: 'var(--ds-text-2)' }}>{k}</span>
      <span className="font-semibold" style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</span>
    </div>
  )
}
