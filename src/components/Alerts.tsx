import { useState, useLayoutEffect, useRef } from 'react'
import { signedDocUrl } from '../lib/docUrl'
import { useShowMore } from '../hooks/useShowMore'
import { listSurface } from './ui/tableStyles'
import {
  Truck, Copy, Scale, Check, Eye, Trash2, Bell, UserPlus,
  HelpCircle, FileX, Paperclip, Unlink, AlertTriangle, Clock,
  FileWarning, Receipt, AlertCircle, Tag, Mail, X, ShieldCheck, AlertOctagon, Coins, Package,
  DatabaseBackup, TableProperties,
} from 'lucide-react'
import type { Alert, AlertStatus } from '../data/mockData'
import { openStoredFile } from '../lib/storage'
import { openEmail, emailOpenNote, externalLinkProps, type EmailOpen } from '../lib/native'
import { DocumentBody } from './PdfPreviewModal'
import { supabase } from '../lib/supabase'
import { ReclassifyModal } from './ReclassifyModal'
import { api } from '../lib/api'
import { StatusBadge as SharedStatusBadge } from './StatusBadge'
import { SummaryCards } from './ui/SummaryCards'
import { FilterTabs } from './ui/FilterTabs'

// Color is keyed to the alert TYPE, grouped into four severity-like buckets.
// (severity is "info" on every live row, so it can't drive color.) The bucket is
// the SINGLE SOURCE OF TRUTH: it drives both the badge palette AND the top-of-page
// type filter, so the per-bucket type lists are never written twice.
type Bucket = 'urgent' | 'action' | 'check' | 'info'

type AlertTypeConf = {
  label: string
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>
  bg: string
  color: string
  bucket?: Bucket
}

const BUCKET_PALETTE: Record<Bucket, { bg: string; color: string }> = {
  urgent: { bg: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' }, // red    — broken, needs manual handling
  action: { bg: 'var(--ds-tint-wait)', color: 'var(--ds-st-wait)' }, // orange — a human action is required
  check:  { bg: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' }, // yellow — worth a look / verify
  info:   { bg: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' }, // gray   — informational
}

// Filter-chip labels per bucket (the leading dot mirrors the badge palette).
const BUCKET_LABEL: Record<Bucket, string> = {
  urgent: '🔴 דחוף',
  action: '🟠 פעולה',
  check:  '🟡 לבדוק',
  info:   '⚪ מידע',
}

// Order of the type-filter chips (left→right after "הכל").
const TYPE_BUCKETS: Bucket[] = ['urgent', 'action', 'check', 'info']

// Build a config entry whose palette is DERIVED from its bucket, so a type's
// color and its filter membership can never drift apart.
const b = (label: string, Icon: AlertTypeConf['Icon'], bucket: Bucket): AlertTypeConf =>
  ({ label, Icon, bucket, ...BUCKET_PALETTE[bucket] })

// Single source of truth for badge label / icon / colors per alert type.
// Keys cover every type the backend emits (grep `alerts.insert({type:` in
// supabase/functions) plus the legacy mock-data types. Exported so the
// Dashboard's "Recent Alerts" card uses the same config.
const ALERT_TYPE_CONFIG: Record<string, AlertTypeConf> = {
  // ── Urgent (red): broken ingest / duplicates ──
  invoice_ingest_failed:       b('פענוח נכשל — טיפול ידני', FileWarning,   'urgent'),
  invoice_duplicate:           b('כפילות',                  Copy,          'urgent'),
  duplicate_invoice:           b('כפילות',                  Copy,          'urgent'), // legacy alias
  // The delivery-note twin, and urgent for a reason of its own: a duplicate note
  // is not a bad figure, it is a second row that opens its OWN pipeline and waits
  // for an invoice that will never come — reading for weeks as a real delivery
  // whose invoice is merely late. Dedup used to key on the Gmail message id, so
  // the same note arriving in two emails looked new to every check we had.
  delivery_note_duplicate:     b('תעודת משלוח כפולה',      Copy,          'urgent'),
  return_amount_mismatch:      b('פער בהחזר',               AlertCircle,   'urgent'),
  // Raised for real by the statement reconciliation on ingest — no longer a
  // mock-only type, so it gets a bucket and appears in the type filter.
  // The כרטסת twin of invoice_ingest_failed: extraction returned nothing usable,
  // so the row was saved with no supplier and no balance and is inert until a
  // human reads the document and fills both in. Broken ingest → urgent, not a
  // routine state.
  statement_extract_failed:    b('פענוח כרטסת נכשל — טיפול ידני', FileWarning, 'urgent'),
  // Parked after MAX_INGEST_ATTEMPTS — the per-document-type siblings of
  // invoice_ingest_failed. Until now that ONE type served every document, so a
  // תעודת משלוח whose extraction kept failing was announced to the owner as a failed
  // INVOICE — the same defect spec/09-IDEAS.md §10 records for כרטסת. The email is
  // parked behind the "פענוח נכשל" Gmail label and re-queues when the label is removed.
  //
  // NOT the same as statement_extract_failed above: there the row WAS saved and sits
  // inert awaiting a human; here nothing was saved and the email is out of the queue.
  delivery_note_ingest_failed: b('פענוח תעודת משלוח נכשל — טיפול ידני', Truck,    'urgent'),
  statement_ingest_failed:     b('פענוח כרטסת נכשל — טיפול ידני',       Scale,    'urgent'),
  return_ingest_failed:        b('פענוח זיכוי/חזרה נכשל — טיפול ידני',  Receipt,  'urgent'),
  // payments-ingest's twin: a payment email failed MAX_PAYMENT_ATTEMPTS times and
  // is parked behind the "תשלומים שנכשלו" label. Nothing was saved; the email is
  // the only place the payment is.
  payment_ingest_failed:       b('קליטת תשלום נכשלה — טיפול ידני',      Coins,    'urgent'),

  // ── Action (orange): a human action is required ──
  supplier_incomplete:         b('ספק – חסר פרטים',         UserPlus,      'action'),
  supplier_details_review:     b('ספק – לבדיקת פרטים',      UserPlus,      'action'),
  unmatched_credit_note:       b('זיכוי ללא חזרה',          Receipt,       'action'),
  // A credit note that fits TWO OR MORE open returns of its supplier (same
  // amount). Nothing was attached or opened; she picks one in a popup here.
  ambiguous_credit_note:       b('זיכוי מתאים לכמה חזרות',  Receipt,       'action'),
  statement_save_failed:       b('שמירת כרטסת נכשלה',       Scale,         'action'),
  // The approval gate. ACTION, not urgent: nothing is broken and nothing was
  // lost — the invoice is filed and counted. What is outstanding is a decision.
  invoice_approval_required:   b('חשבונית גדולה — נדרש אישור', ShieldCheck, 'action'),
  // The date gate (29.11.2026): a date over a year old or over a week ahead.
  // Held exactly like the approval gate — filed, counted, marked — and decided
  // in the same popup.
  invoice_date_suspect:        b('תאריך חשוד — נדרש אישור',  Clock,       'action'),
  // Filed with a zero total or no supplier: a row that looks finished and is not.
  invoice_incomplete:          b('חשבונית חסרה — לבדיקה',     AlertTriangle, 'action'),
  // A delivery note filed with the arrival day because its own date was missing
  // or implausible. Delivery notes have no approval gate, so it is only said.
  delivery_note_date_suspect:  b('תאריך בתעודת משלוח — לבדיקה', Clock,     'check'),
  // A figure the extractor read off the document could not be a price, so it was
  // dropped and the document filed without it. ACTION rather than urgent for the
  // same reason as the gate: nothing was lost, a number is missing. The invoice
  // one comes FIRST in the pair because an invoice without its amount moves no
  // balance — the supplier is owed money the ledger does not show.
  invoice_amount_unreadable:      b('סכום לא נקרא בחשבונית', Coins, 'action'),
  delivery_note_amount_unreadable: b('סכום לא נקרא בתעודה',  Coins, 'action'),
  // ⚠️ NO LONGER RAISED (13.10.2026) — kept so the rows already in the table
  // still read as themselves instead of falling back to a raw type name.
  //
  // It fired when an employee took a customer's order at a supplier who already
  // had one open, and it was right about the moment that matters and wrong about
  // who was standing in it: by the time the manager read the notification the
  // shipment had often gone ("לבטל התראה על הזמנה מלקוחה, זה מציק"). The
  // question now appears inside `OrderForm`, the moment she picks that supplier
  // for a new order — where answering it still changes something.
  customer_order_joins_shipment:  b('הזמנת לקוחה — אפשר לצרף למשלוח', Package, 'action'),

  // ── Check (yellow): worth a look / verify ──
  // The weekly backup. URGENT, and in the "broken pipeline" family rather than
  // the "check this" one: nothing is wrong with the data, the safety net is not
  // there. A type missing from this map renders as a grey English string inside a
  // Hebrew screen, which is why registering here is not optional.
  backup_failed:               b('הגיבוי היומי נכשל',      DatabaseBackup,  'urgent'),
  // Raised by the db-size-watch cron (supabase/SCHEDULE-LOG-RETENTION.sql) over
  // 400 MB of the free tier's 500. Urgent: at the limit the database stops
  // taking writes, and every ingest fails at once.
  db_size_warning:             b('המסד מתקרב למגבלת האחסון', DatabaseBackup,  'urgent'),
  // Operations health (29.11.2026, _shared/job-health.ts + job-health-watch):
  // a job that keeps failing, one that stopped, and Google refusing the token.
  job_failing:                 b('משימה אוטומטית נכשלת',     AlertOctagon,    'urgent'),
  job_stale:                   b('משימה אוטומטית הפסיקה',    AlertOctagon,    'urgent'),
  google_auth_failed:          b('החיבור לגוגל נותק',        AlertOctagon,    'urgent'),
  // Filed with no copy of the document anywhere (Drive and Storage both failed).
  document_file_missing:       b('מסמך בלי קובץ',            FileX,           'action'),
  invoice_low_confidence:      b('וודאות נמוכה',            AlertTriangle, 'check'),
  document_misclassified:      b('מסמך לא חשבונית',         FileX,         'check'),
  backup_table_unlisted:       b('טבלה חדשה אינה מגובה',    TableProperties, 'check'),
  invoice_no_attachment:       b('ללא קובץ',                Paperclip,     'check'),
  invoice_no_valid_attachment: b('ללא קובץ תקין',           FileX,         'check'),
  invoice_link_failed:         b('הורדה נכשלה',             Unlink,        'check'),
  // Same "no usable document" case as the three above, but for the non-invoice
  // types. They exist because subject classification now runs BEFORE the
  // no-file guard — previously a כרטסת whose file could not be fetched was
  // reported as a failed INVOICE and never reached vendor_statements at all
  // (spec/09-IDEAS.md §10). The specific reason (filtered / link_failed /
  // no_attachment) rides in the message and payload, not in the type.
  statement_no_file:           b('כרטסת ללא קובץ',          Scale,         'check'),
  delivery_note_no_file:       b('תעודת משלוח ללא קובץ',    Truck,         'check'),
  return_no_file:              b('זיכוי/חזרה ללא קובץ',     Receipt,       'check'),

  // ── Info (gray): informational ──
  invoice_old_date:            b('תאריך מוקדם',             Clock,         'info'),
  receipt_skipped:             b('קבלה — לא נקלטה',         Receipt,       'info'),

  // ── Legacy / mock-only types (kept so demo + mock data still render; no
  //     bucket → intentionally absent from the bucket type filter) ──
  delivery_note:               { label: 'תעודת משלוח',     Icon: Truck,         bg: 'var(--ds-tint-open-2)', color: 'var(--ds-st-open)' },
  invoice_unclassified:        { label: 'לא סווג',         Icon: HelpCircle,    bg: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' },
  extraction_failed:           { label: 'פענוח נכשל',      Icon: FileWarning,   bg: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' },
}

// Resolve config for any alert type. Unknown types get a neutral gray badge
// showing the raw type string — visible enough to flag that the mapping needs
// updating, without blowing up the UI or masquerading as a duplicate.
export function getAlertTypeConf(type: string): AlertTypeConf {
  return ALERT_TYPE_CONFIG[type] ?? {
    label: type || 'לא ידוע',
    Icon: Tag,
    bg: 'var(--ds-tag-bg)',
    color: 'var(--ds-text-2)',
  }
}

const STATUS_CONFIG: Record<AlertStatus, {
  label: string
  bg: string
  color: string
  indicator: string
}> = {
  new:      { label: 'חדש',  bg: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)', indicator: 'var(--ds-st-error-dot)' },
  read:     { label: 'נקראה', bg: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)', indicator: 'var(--ds-border)' },
  resolved: { label: 'טופל', bg: 'var(--ds-tint-done-2)', color: 'var(--ds-st-done)', indicator: 'var(--ds-st-done-dot)' },
}

// An alert has exactly three states (owner, 28.11.2026):
//   חדש    — nobody has opened it yet. The ONLY state the bell counts.
//   נקראה  — set automatically the moment it is opened/clicked. There is no
//            "סמן כנקרא" button any more: opening it IS reading it.
//   טופל   — set by hand ("סמן כטופל"). A handled alert leaves the list, the
//            counters and every other screen — useAlerts drops it at the source.
// Stored values are unchanged (`new`/`unread`, `read`, `resolved`); only the
// words moved. `read` used to be shown as `בטיפול`, which said someone was
// working on it when all that had happened was a click.
const ALERT_STATUS_INTERNAL: Record<AlertStatus, string> = {
  new:      'new',
  read:     'alert_read',
  resolved: 'done',
}

// Status-filter chip labels. No `טופל` chip: handled alerts are hidden.
const STATUS_LABELS: Partial<Record<AlertStatus, string>> = {
  new:      'חדש',
  read:     'נקראה',
}

interface AlertCardProps {
  alert: Alert
  onMarkRead: (id: string) => void
  onMarkResolved: (id: string) => void
  onDelete: (id: string) => void
  onClick?: () => void
}

function AlertCard({ alert, onMarkRead, onMarkResolved, onDelete, onClick }: AlertCardProps) {
  // Per-type config; unknown types fall back to a neutral badge showing the raw type
  // (never the duplicate label) so misclassification can't masquerade as a duplicate.
  const typeConf   = getAlertTypeConf(alert.type)
  const statusConf = STATUS_CONFIG[alert.status] ?? STATUS_CONFIG.new
  const TypeIcon   = typeConf.Icon
  // When the alert carries a link to the original Gmail thread, expose a direct
  // "פתח מייל מקורי" action (used by link-failed / missing-attachment / etc.).
  const messageLink = (alert.payload as Record<string, unknown> | undefined)?.messageLink as string | undefined
  const isResolved = alert.status === 'resolved'
  const clickable  = !!onClick
  // Set when nothing on the device could open the link. One of the shop's tablets
  // has no browser at all, and there this button did nothing at all — no app
  // answered, no error, no sign it had been pressed.
  const [mailResult, setMailResult] = useState<EmailOpen | null>(null)
  const subject = (alert.payload as Record<string, unknown> | undefined)?.subject as string | undefined

  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={onClick}
      onKeyDown={clickable ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick?.()
        }
      } : undefined}
      className={`bg-white rounded-2xl shadow-sm border overflow-hidden transition-all ${clickable ? 'hover:shadow-md' : ''}`}
      style={{
        borderColor: 'var(--ds-border)',
        borderRight: `4px solid ${statusConf.indicator}`,
        opacity: isResolved ? 0.72 : 1,
        cursor: clickable ? 'pointer' : 'default',
      }}
    >
      <div className="p-4" style={{ direction: 'rtl' }}>
        {/* Header — 6-column grid keeps the supplier in a dedicated slot
            (160px). Position is consistent across cards; empty supplier leaves
            the column blank without shifting the other columns. */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'auto auto minmax(0, 1fr) 160px auto auto',
            alignItems: 'center',
            columnGap: '10px',
            marginBottom: '10px',
          }}
        >
          {/* Col 1 (rightmost in RTL): type icon */}
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{ background: typeConf.bg }}
          >
            <TypeIcon className="w-4 h-4" style={{ color: typeConf.color }} />
          </div>
          {/* Col 2: type label */}
          <span
            className="px-2.5 py-1 rounded-lg text-xs font-bold whitespace-nowrap"
            style={{ background: typeConf.bg, color: typeConf.color }}
          >
            {typeConf.label}
          </span>
          {/* Col 3: spacer (1fr) — pushes the next columns left */}
          <div />
          {/* Col 4: supplier — dedicated 160px slot, right-aligned, stays empty when missing */}
          <span className="text-sm font-semibold text-gray-700 text-right truncate">
            {alert.supplier ?? ''}
          </span>
          {/* Col 5: date */}
          <span className="text-xs text-gray-400 whitespace-nowrap">{alert.date}</span>
          {/* Col 6 (leftmost in RTL): status */}
          <SharedStatusBadge status={ALERT_STATUS_INTERNAL[alert.status] ?? alert.status} />
        </div>

        {/* Description */}
        <p className="text-sm text-gray-600 leading-relaxed text-right mb-3">
          {alert.description}
        </p>

        {/* Actions — stop click bubbling so action buttons don't trigger row navigation.
            The email button shows whenever a messageLink exists (even for resolved
            alerts); mark/resolve/delete only while the alert is still active. */}
        {(!isResolved || messageLink) && (
          <div className="flex items-center gap-2 flex-wrap" onClick={(e) => e.stopPropagation()}>
            {messageLink && (
              <button
                onClick={async () => {
                  // Opening the source email is opening the alert: it is read now.
                  if (alert.status === 'new') onMarkRead(alert.id)
                  const how = await openEmail(messageLink, subject)
                  if (how !== 'opened') {
                    setMailResult(how)
                    setTimeout(() => setMailResult(null), 9000)
                  }
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80"
                style={{ background: 'var(--ds-tint-open)', color: 'var(--ds-st-open)' }}
              >
                <Mail className="w-3 h-3" />
                פתח מייל מקורי
              </button>
            )}
            {mailResult && (
              <span style={{ fontSize: '11.5px', color: 'var(--ds-text-2)', lineHeight: 1.5 }}>
                {emailOpenNote(mailResult)}
              </span>
            )}
            {!isResolved && (
              <button
                onClick={() => onMarkResolved(alert.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80"
                style={{ background: 'var(--ds-tint-done-2)', color: 'var(--ds-st-done)' }}
              >
                <Check className="w-3 h-3" />
                סמן כטופל
              </button>
            )}
            {!isResolved && (
              <button
                onClick={() => onDelete(alert.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-opacity hover:opacity-80"
                style={{ background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' }}
              >
                <Trash2 className="w-3 h-3" />
                מחק
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

type TypeFilter   = 'all' | Bucket
type StatusFilter = 'all' | AlertStatus

interface AlertsProps {
  alerts: Alert[]
  onMarkRead: (id: string) => void
  onMarkResolved: (id: string) => void
  onDelete: (id: string) => void
  onCreateSupplierFromAlert?: (alert: Alert) => void
  onOpenInvoice?:                  (invoiceId: string)    => void
  onOpenInvoiceDuplicate?:         (invoiceId: string)    => void
  onOpenInvoiceByGmailMessageId?:  (gmailMessageId: string, onNotFound?: () => void) => void
  onOpenSupplier?:                 (supplierId: string)   => void
  onOpenSupplierByName?:           (supplierName: string) => void
  onOpenReturn?:                   (returnId: string)     => void
  onOpenStatement?:                (statementId: string)  => void
  onOpenDeliveryNote?:             (deliveryNoteId: string) => void
  onPageChange?:                   (page: string)         => void
  /** Open the approval popup for this alert on arrival (from home, or from an
   *  approval alert clicked anywhere), and what to do once it closes. */
  initialApprovalAlertId?:         string | null
  onApprovalDone?:                 () => void
  // Scroll restoration: parent remembers the list position across navigation.
  // onScrollSave is called right before we navigate away (alert click);
  // savedScrollY is reapplied when this page re-mounts.
  savedScrollY?:                   number
  onScrollSave?:                   (y: number)            => void
}

// Route a clicked alert to the most useful single-entity destination for its type.
// Backend writes a wider set of type strings (invoice_duplicate, invoice_low_confidence,
// unmatched_credit_note, return_amount_mismatch …) than the frontend union — match on
// the raw string and fall through to a page-level destination only when an ID isn't available.
// Exported so the Dashboard's "Recent Alerts" card shares the exact same routing.
export function resolveAlertDestination(
  alert: Alert,
  handlers: {
    onOpenInvoice?:                 (id: string)   => void
    onOpenInvoiceDuplicate?:        (id: string)   => void
    onOpenInvoiceByGmailMessageId?: (msgId: string, onNotFound?: () => void) => void
    onOpenSupplier?:               (id: string)   => void
    onOpenSupplierByName?:          (name: string) => void
    onOpenReturn?:                  (id: string)   => void
    onOpenStatement?:               (id: string)   => void
    onOpenDeliveryNote?:            (id: string)   => void
    onPageChange?:                  (page: string) => void
    onCreateSupplierFromAlert?:     (alert: Alert) => void
    /** The approval popup for this alert (Layout: alerts page, popup open). */
    onOpenApproval?:                (alertId: string) => void
  },
): void {
  const t = alert.type as string
  const p = (alert.payload ?? {}) as Record<string, unknown>
  const invoiceId      = (p.existingInvoiceId as string | undefined) ?? (p.invoiceId as string | undefined) ?? alert.relatedId
  const gmailMessageId = p.gmailMessageId as string | undefined
  const messageLink    = p.messageLink    as string | undefined
  const supplierId     = p.supplierId     as string | undefined
  const returnId       = p.returnId       as string | undefined
  const statementId    = p.statementId    as string | undefined
  const storagePath    = p.storagePath    as string | undefined
  // The delivery a note-alert is about. `deliveryNoteId` is the row that just
  // arrived (the one there is a decision to make about); `existingDeliveryNoteId`
  // is the row it repeats, and is the fallback for an alert raised before the id
  // was captured.
  const deliveryNoteId = (p.deliveryNoteId as string | undefined)
                      ?? (p.existingDeliveryNoteId as string | undefined)

  // Duplicate invoice → open the side-by-side review popup, not the detail view
  if (t === 'duplicate_invoice' || t === 'invoice_duplicate') {
    if (invoiceId && handlers.onOpenInvoiceDuplicate) { handlers.onOpenInvoiceDuplicate(invoiceId); return }
    handlers.onPageChange?.('invoices-duplicates')
    return
  }

  // Misclassified document (07-ALERTS #8) → re-classify in an in-page popup that shows
  // the document image + a type picker (handled by the Alerts onClick). This path is
  // only reached from the Dashboard card, so send the user to the alerts queue.
  if (t === 'document_misclassified') {
    handlers.onPageChange?.('alerts')
    return
  }

  // The approval gate is decided in a popup on the alerts screen — approving or
  // rejecting needs the document and the figures side by side, and rejection
  // DELETES the invoice, so it must not be one stray click away in a list.
  if (t === 'invoice_approval_required' || t === 'invoice_date_suspect') {
    if (handlers.onOpenApproval) { handlers.onOpenApproval(alert.id); return }
    handlers.onPageChange?.('alerts')
    return
  }

  // A credit note that fits several open returns: the pick happens in a popup on
  // the alerts screen (CreditPickModal), with the candidates side by side.
  if (t === 'ambiguous_credit_note') {
    handlers.onPageChange?.('alerts')
    return
  }

  // Same fallback as the card's button: on a device with nothing that opens mail,
  // the link is copied rather than lost. The alerts screen stays put so the person
  // can see which alert they were on.
  const openSourceEmail = () => {
    if (!messageLink) { handlers.onPageChange?.('alerts'); return }
    void openEmail(messageLink, p.subject as string | undefined).then((how) => {
      // window.alert: `alert` is the name of the alert row in this file.
      if (how !== 'opened') window.alert(emailOpenNote(how))
    })
  }

  // Open the INVOICE detail so the owner can compare the source document against the
  // parsed data. Prefer a payload invoiceId, then resolve by gmail_message_id (the
  // invoice row can be written after the alert). When no row was ever saved — a
  // failed link download or a failed extraction — the email is the only place the
  // document is, so it opens THAT. It used to fall back to the invoices list, which
  // dropped her on a screen unrelated to the alert she clicked (owner, 29.10.2026).
  //   • invoice_low_confidence → verify AI extraction         (07-ALERTS #7)
  //   • invoice_ingest_failed  → manual handling / re-queue   (07-ALERTS #1)
  //   • invoice_link_failed    → file IS in Drive; assign a supplier + complete details
  //   • invoice_old_date       → confirm the date             (07-ALERTS #11)
  if (
    t === 'invoice_low_confidence' || t === 'invoice_ingest_failed' ||
    t === 'invoice_link_failed'    || t === 'invoice_old_date'      ||
    t === 'needs_review'           || t === 'invoice_unclassified'  ||
    t === 'extraction_failed'      || t === 'invoice_amount_unreadable' ||
    t === 'invoice_incomplete'
  ) {
    if (invoiceId       && handlers.onOpenInvoice)                { handlers.onOpenInvoice(invoiceId);                 return }
    if (gmailMessageId  && handlers.onOpenInvoiceByGmailMessageId){ handlers.onOpenInvoiceByGmailMessageId(gmailMessageId, openSourceEmail); return }
    openSourceEmail()
    return
  }

  // Genuinely no file/invoice yet (missing or invalid attachment) → open the source
  // email so the user can attach a valid file manually (07-ALERTS #9, #10).
  // The three non-invoice variants are the same situation for a כרטסת / delivery
  // note / credit note: nothing was saved anywhere, so the email IS the only
  // place to act. There is no row to open.
  // The parked-extraction variants land here for the same reason: extraction failed
  // MAX_INGEST_ATTEMPTS times, nothing was written to any table, and the email is out
  // of the ingest queue behind the "פענוח נכשל" label. There is no row to open — the
  // email is where the document is and where the label is removed to re-queue it.
  if (
    t === 'invoice_no_attachment'  || t === 'invoice_no_valid_attachment' ||
    t === 'statement_no_file'      || t === 'delivery_note_no_file'       ||
    t === 'return_no_file'         || t === 'delivery_note_ingest_failed' ||
    t === 'statement_ingest_failed'|| t === 'return_ingest_failed' ||
    t === 'receipt_skipped'        || t === 'payment_ingest_failed' ||
    t === 'document_file_missing'
  ) {
    openSourceEmail()
    return
  }

  // ── Delivery-note alerts → open THAT delivery ────────────────────────────
  //
  // Until now there was no route here at all: the resolver knew how to open an
  // invoice, a supplier, a return and a statement, and a delivery-note alert fell
  // through to the bottom and did nothing. The owner found it the way anyone
  // would — she clicked one and nothing happened.
  //
  // The screen it opens is the same one the goods list opens, so the document,
  // the amounts and "פירוק" are all where they already are. Falling back to the
  // list rather than to the alerts page: the alert names a supplier and a note
  // number, so even without an id she is one glance from the row.
  if (t === 'delivery_note_duplicate' || t === 'delivery_note_amount_unreadable' ||
      t === 'delivery_note_date_suspect') {
    if (deliveryNoteId && handlers.onOpenDeliveryNote) { handlers.onOpenDeliveryNote(deliveryNoteId); return }
    handlers.onPageChange?.('deliveries')
    return
  }

  // Supplier needs attention (missing details / pending review) → open that
  // supplier's page so the details can be completed/verified.
  if (t === 'supplier_incomplete' || t === 'supplier_details_review') {
    if (supplierId && handlers.onOpenSupplier) { handlers.onOpenSupplier(supplierId); return }
    // No supplier id: ingest failed to create the card (the alert is raised with
    // the name it read). Open the new-supplier form prefilled with that name —
    // the form's own duplicate check catches a supplier that does exist under it.
    const typedName = (p.typedSupplierName as string | undefined)?.trim()
    if (t === 'supplier_incomplete' && typedName && handlers.onCreateSupplierFromAlert) {
      handlers.onCreateSupplierFromAlert(alert)
      return
    }
    handlers.onPageChange?.('suppliers')
    return
  }

  // Unmatched credit note (זיכוי ללא חזרה, 07-ALERTS #5) → open the RETURN for manual
  // review / matching, NOT the supplier page.
  if (t === 'unmatched_credit_note') {
    if (returnId && handlers.onOpenReturn) { handlers.onOpenReturn(returnId); return }
    handlers.onPageChange?.('returns')
    return
  }

  // Return amount mismatch → open THAT return to reconcile the amount.
  if (t === 'return_amount_mismatch') {
    if (returnId && handlers.onOpenReturn) { handlers.onOpenReturn(returnId); return }
    handlers.onPageChange?.('returns')
    return
  }

  // Statement save failed / mismatch / failed extraction → open the SPECIFIC
  // statement's detail (by statementId) rather than the reconciliation list.
  // Falls back to the stored file, then the reconciliation screen, if no id is
  // available.
  //
  // statement_extract_failed deliberately does NOT follow the `*_no_file` route
  // (open the source email). Those types have nothing saved anywhere, so the
  // email is the only place to act; here the row and the FILE both exist — only
  // the reading of it failed. The statement detail is the one screen that shows
  // the arrived document next to the two controls that repair it (assign
  // supplier, enter the vendor balance), so it is where the human finishes the
  // job. The card's own "פתח מייל מקורי" button still covers the email whenever
  // payload.messageLink is present.
  if (
    t === 'statement_save_failed' ||
    t === 'statement_extract_failed'
  ) {
    if (statementId && handlers.onOpenStatement) { handlers.onOpenStatement(statementId); return }
    if (storagePath) { openStoredFile(storagePath); return }
    handlers.onPageChange?.('reconciliation')
    return
  }

  if (t === 'delivery_note')      { handlers.onPageChange?.('deliveries');     return }
  // The weekly backup lives in Settings (its "גיבוי" tab); there is no row to open.
  if (t === 'backup_failed' || t === 'backup_table_unlisted') { handlers.onPageChange?.('settings'); return }
  // Unknown type — leave the user on the alerts page (no-op).
}

export default function Alerts({
  alerts, onMarkRead, onMarkResolved, onDelete, onCreateSupplierFromAlert,
  onOpenInvoice, onOpenInvoiceDuplicate, onOpenInvoiceByGmailMessageId,
  onOpenSupplier, onOpenSupplierByName, onOpenReturn, onOpenStatement, onOpenDeliveryNote, onPageChange,
  savedScrollY, onScrollSave, initialApprovalAlertId = null, onApprovalDone,
}: AlertsProps) {
  const [typeFilter,   setTypeFilter]   = useState<TypeFilter>('all')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const pager = useShowMore(`${typeFilter}|${statusFilter}`)
  // document_misclassified opens an in-page re-classify popup (not a page nav).
  const [reclassifyAlert, setReclassifyAlert] = useState<Alert | null>(null)
  const [approvalAlertRaw, setApprovalAlert]  = useState<Alert | null>(null)
  // Arriving with an approval to decide: the popup is open straight away, and
  // closing it (or deciding) goes back to where she came from.
  const [arrivalDone, setArrivalDone] = useState(false)
  const arrivalAlert = !arrivalDone && initialApprovalAlertId
    ? alerts.find(a => a.id === initialApprovalAlertId && a.status !== 'resolved') ?? null
    : null
  const approvalAlert = approvalAlertRaw ?? arrivalAlert
  const closeApproval = () => {
    setApprovalAlert(null)
    if (arrivalAlert && !approvalAlertRaw) { setArrivalDone(true); onApprovalDone?.() }
  }
  const [creditPickAlert, setCreditPickAlert] = useState<Alert | null>(null)
  // Alerts whose decision / re-filing is in flight. A ref, not state: it must
  // stop a second click in the SAME tick, before any re-render. Without it the
  // popup closed before the call and the document could be filed twice.
  const inFlight = useRef(new Set<string>())

  // Restore the remembered scroll position after the list has rendered. Using
  // useLayoutEffect (pre-paint) avoids a visible jump from 0 to the saved spot.
  useLayoutEffect(() => {
    if (savedScrollY) window.scrollTo(0, savedScrollY)
    // Restore only on mount; deps intentionally omitted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Handled (טופל) alerts never reach this screen — useAlerts drops them — but
  // the guard stays so an optimistic mark cannot flash a handled row.
  const active    = alerts.filter(a => a.status !== 'resolved')
  const newCount  = active.filter(a => a.status === 'new').length
  const readCount = active.filter(a => a.status === 'read').length

  const filtered = active.filter(a => {
    if (typeFilter !== 'all' && getAlertTypeConf(a.type).bucket !== typeFilter) return false
    if (statusFilter !== 'all' && a.status !== statusFilter) return false
    return true
  })
  // "הצג עוד 100": the counters above still count every alert.
  const pageRows = pager.apply(filtered)

  // Denominator for the "showing X of Y" line — the count in the current status scope.
  const visibleTotal = active.filter(a => statusFilter === 'all' || a.status === statusFilter).length

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div>
        <p className="text-gray-500 text-sm mt-0.5">
          מעקב אחר חריגים והתראות הדורשים טיפול
        </p>
      </div>

      {/* Summary stat cards */}
      <SummaryCards items={[
        { label: 'חדש',   value: newCount,  Icon: Bell, tone: 'blue' },
        { label: 'נקראה', value: readCount, Icon: Eye,  tone: 'neutral' },
      ]} />

      {/* Filters — two rows of tabs rather than two rows of chips inside a card.
          The card was doing nothing but holding them together, and the rule under
          each row groups it better than a border around both. */}
      {/* v2 (29.11.2026): the two tab rows and the list in ONE white surface; the
          alert cards become its rows (.ds-flatten) — same order, same words. */}
      <div style={listSurface} className="ds-flatten">
      <div className="space-y-1" style={{ padding: '4px 20px 0' }}>
        <FilterTabs
          tabs={[
            { key: 'all' as const, label: 'הכל' },
            ...TYPE_BUCKETS.map(t => ({ key: t, label: BUCKET_LABEL[t] })),
          ]}
          value={typeFilter}
          onChange={setTypeFilter}
        />
        <FilterTabs
          tabs={[
            { key: 'all' as const, label: 'הכל' },
            ...(Object.keys(STATUS_LABELS) as AlertStatus[]).map(s => ({ key: s, label: STATUS_LABELS[s] ?? s })),
          ]}
          value={statusFilter}
          onChange={setStatusFilter}
        />
      </div>

      {/* Alert list */}
      {filtered.length === 0 ? (
        <div
          className="flex flex-col items-center justify-center"
          style={{ minHeight: '220px' }}
        >
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center mb-4"
            style={{ background: 'var(--ds-tag-bg)' }}
          >
            <Bell className="w-6 h-6 text-gray-300" />
          </div>
          <p className="font-bold text-gray-500 text-sm">אין התראות תואמות לסינון הנבחר</p>
          <p className="text-xs text-gray-400 mt-1">שנה את הסינון כדי לראות התראות נוספות</p>
        </div>
      ) : (
        <div>
          <p className="text-xs text-gray-400 text-right font-medium" style={{ padding: '12px 20px 8px', margin: 0 }}>
            מציג {filtered.length} מתוך {visibleTotal} התראות
          </p>
          {pageRows.visible.map(alert => (
            <AlertCard
              key={alert.id}
              alert={alert}
              onMarkRead={onMarkRead}
              onMarkResolved={onMarkResolved}
              onDelete={onDelete}
              onClick={() => {
                // Opening an alert auto-marks it read (persisted as status='read').
                if (alert.status === 'new') onMarkRead(alert.id)
                // Misclassified documents open an in-page re-classify popup instead
                // of navigating away (spec 07-ALERTS #8).
                if ((alert.type as string) === 'document_misclassified') { setReclassifyAlert(alert); return }
                // Same reasoning: the approval decision happens here, over the
                // document, not after navigating away from it.
                if ((alert.type as string) === 'invoice_approval_required' ||
                    (alert.type as string) === 'invoice_date_suspect') { setApprovalAlert(alert); return }
                if ((alert.type as string) === 'ambiguous_credit_note') { setCreditPickAlert(alert); return }
                // Remember where we are so we can return here after the alert
                // is handled (e.g. resolving a duplicate in the popup).
                onScrollSave?.(window.scrollY)
                resolveAlertDestination(alert, {
                  onOpenInvoice,
                  onOpenInvoiceDuplicate,
                  onOpenInvoiceByGmailMessageId,
                  onOpenSupplier,
                  onOpenSupplierByName,
                  onOpenReturn,
                  onOpenDeliveryNote,
                  onOpenStatement,
                  onPageChange,
                  onCreateSupplierFromAlert,
                })
              }}
            />
          ))}
          {pageRows.more}
        </div>
      )}
      </div>

      {approvalAlert && (
        <ApprovalModal
          alert={approvalAlert}
          onClose={closeApproval}
          onDecide={async (decision) => {
            const a  = approvalAlert
            if (inFlight.current.has(a.id)) return
            inFlight.current.add(a.id)
            try {
              const id = await approvalInvoiceId(a)
              if (!id) {
                console.error('[approval] no invoice could be identified for this alert — resolving alert only')
                closeApproval()
                onMarkResolved(a.id)
                return
              }
              try {
                if (decision === 'approve') {
                  await api.put(`/invoices/${id}/approve`, {})
                } else {
                  // Rejection deletes the invoice AND its Drive copy, its Storage
                  // copy and its sibling alerts — hadas-api's deleteInvoice owns
                  // all of it. The Drive file goes to the TRASH, not to nothing,
                  // which is the only reason a mistake here is survivable.
                  await api.delete(`/invoices/${id}`)
                }
              } catch (e) {
                // Do NOT resolve the alert on a failure: leaving it in the queue is
                // how the owner finds out the decision did not take.
                console.error('[approval] decision failed — alert left open:', e)
                closeApproval()
                window.alert('הפעולה נכשלה. ההתראה נשארה פתוחה — אפשר לנסות שוב.')
                return
              }
              closeApproval()
              onMarkResolved(a.id)
            } finally {
              inFlight.current.delete(a.id)
            }
          }}
        />
      )}

      {creditPickAlert && (
        <CreditPickModal
          alert={creditPickAlert}
          onClose={() => setCreditPickAlert(null)}
          onOpenInvoice={onOpenInvoice ? (id) => { setCreditPickAlert(null); onOpenInvoice(id) } : undefined}
          onPick={async (returnId) => {
            const a = creditPickAlert
            const invoiceId = String((a.payload as Record<string, unknown> | undefined)?.invoiceId ?? '')
            if (!invoiceId || inFlight.current.has(a.id)) return false
            inFlight.current.add(a.id)
            try {
              // hadas-api attaches the credit (status RETURN_CREDITED_STATUS) and
              // resolves the alert server-side too; resolving here updates the list.
              await api.put(`/returns/${returnId}/credit`, { invoiceId })
            } catch (e) {
              console.error('[credit pick] attach failed — alert left open:', e)
              window.alert(`השיוך לא נשמר — ההתראה נשארה פתוחה.\n${e instanceof Error ? e.message : ''}`)
              return false
            } finally {
              inFlight.current.delete(a.id)
            }
            setCreditPickAlert(null)
            onMarkResolved(a.id)
            return true
          }}
        />
      )}

      {reclassifyAlert && (
        <ReclassifyModal
          doc={(() => {
            const p = (reclassifyAlert.payload ?? {}) as Record<string, unknown>
            // Ingest writes `storageUrl` (a Storage PATH, same key ApprovalModal
            // reads); `storagePath` is the older name the dev seed used.
            return {
              documentUrl: p.documentUrl as string | undefined,
              storagePath: (p.storageUrl ?? p.storagePath) as string | undefined,
              messageLink: p.messageLink as string | undefined,
              subject:     p.subject as string | undefined,
            }
          })()}
          onClose={() => setReclassifyAlert(null)}
          onConfirm={async (docType) => {
            const a = reclassifyAlert
            const p = (a.payload ?? {}) as Record<string, unknown>
            // The popup stays open until the move lands; a second confirm while
            // the first is in flight is ignored rather than filed again.
            if (inFlight.current.has(a.id)) return
            inFlight.current.add(a.id)
            // Re-file the document into the correct table via hadas-api. If that
            // fails the alert STAYS OPEN: it used to be resolved anyway, and since
            // the alert is the only place an unclassified document lives, a failed
            // move made the document disappear from the system.
            const extracted = (p.extracted ?? {}) as Record<string, unknown>
            try {
              await api.post('/documents/reclassify', {
                alertId: a.id,
                docType,
                typedSupplierName: p.typedSupplierName ?? extracted.vendor_name,
                documentUrl:       p.documentUrl,
                storageUrl:        p.storageUrl ?? p.storagePath,
                messageLink:       p.messageLink,
                gmailMessageId:    p.gmailMessageId,
              })
            } catch (e) {
              console.warn('[reclassify] failed; alert left open:', e)
              window.alert(`הסיווג לא נשמר — ההתראה נשארה פתוחה.\n${e instanceof Error ? e.message : ''}`)
              return
            } finally {
              inFlight.current.delete(a.id)
            }
            setReclassifyAlert(null)
            onMarkResolved(a.id)
          }}
        />
      )}
    </div>
  )
}

/**
 * The invoice an approval alert is about. Ingest writes `invoiceId`; an older
 * alert without it is matched the way lib/invoiceStatus.ts matches alerts to
 * invoices — the other id keys, then the Gmail message id. The message id is
 * used only when it names exactly ONE invoice (narrowed by number when the
 * payload has one): an email can carry several, and rejection deletes.
 * null = cannot tell which invoice; resolving the alert is then all there is.
 */
async function approvalInvoiceId(a: Alert): Promise<string | null> {
  const p = (a.payload ?? {}) as Record<string, unknown>
  const direct = (p.invoiceId ?? p.existingInvoiceId ?? p.duplicateInvoiceId ?? a.relatedId) as string | undefined
  if (direct) return direct
  const gm = p.gmailMessageId as string | undefined
  if (!gm) return null
  const { data, error } = await supabase.from('invoices_v').select('id, invoice_number').eq('gmail_message_id', gm)
  if (error || !data) return null
  const num = (p.invoiceNumber as string | undefined) ?? ''
  const rows = num ? data.filter(r => r.invoice_number === num) : data
  return rows.length === 1 ? String(rows[0].id) : null
}

// ── Approval popup (invoice_approval_required) ──────────────────────────────
// An invoice whose PRE-VAT amount passed the threshold in Settings. It is
// already filed and already counted in the supplier's balance — what is missing
// is the owner's decision.
//
// The document and the figures sit side by side because the decision needs both:
// the amounts as extracted, and the page they were read off. Rejection is behind
// a SECOND confirmation and is spelled out in full, because it deletes the
// invoice, the Drive copy and the Storage copy — invoices this size are usually
// mistakes, but "usually" is not a reason to make destruction one click.
function ApprovalModal({
  alert, onClose, onDecide,
}: {
  alert: Alert
  onClose: () => void
  onDecide: (decision: 'approve' | 'reject') => void
}) {
  const p = (alert.payload ?? {}) as Record<string, unknown>
  // One popup, two gates: the same figures, document and approve / reject; only
  // the question at the top differs.
  const isDateGate  = (alert.type as string) === 'invoice_date_suspect'
  const driveLink   = p.driveFileLink as string | undefined
  const storagePath = p.storageUrl    as string | undefined
  const mailLink    = p.messageLink   as string | undefined
  const [docUrl, setDocUrl]       = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy]           = useState(false)

  useLayoutEffect(() => {
    if (!storagePath) return
    let alive = true
    signedDocUrl(storagePath, 120).then((data) => {
      if (alive && data?.signedUrl) setDocUrl(data.signedUrl)
    })
    return () => { alive = false }
  // storagePath is stable for the lifetime of this modal
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const ils = (v: unknown): string => {
    const n = Number(v ?? NaN)
    if (!Number.isFinite(n)) return '—'
    return '\u20AA' + Math.round(Math.abs(n)).toLocaleString('he-IL') + (n < 0 ? '-' : '')
  }

  const rows: [string, string][] = [
    ['ספק',            String(p.supplierName ?? '') || '—'],
    ['מספר חשבונית',   String(p.invoiceNumber ?? '') || '—'],
    ['תאריך',          String(p.invoiceDate ?? '') || '—'],
    ['סכום לפני מע״מ', ils(p.amountBeforeVat)],
    ['מע״מ',           ils(p.vatAmount)],
    ['סה״כ',           ils(p.totalAmount)],
    ['קטגוריה',        String(p.category ?? '') || '—'],
  ]

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        dir="rtl"
        style={{ background: 'white', borderRadius: '20px', width: '100%', maxWidth: '720px', maxHeight: '92vh', overflowY: 'auto' }}
      >
        {/* Header */}
        <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--ds-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)', padding: '4px' }}>
            <X className="w-5 h-5" />
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ fontSize: '17px', fontWeight: 600, color: 'var(--ds-text)', margin: 0 }}>
              {isDateGate ? 'תאריך חשוד — נדרש אישור' : 'חשבונית גדולה — נדרש אישור'}
            </h2>
            <ShieldCheck className="w-5 h-5" style={{ color: 'var(--ds-st-wait)' }} />
          </div>
        </div>

        <div style={{ padding: '16px 22px 0' }}>
          <p style={{ fontSize: '13px', color: 'var(--ds-text-2)', margin: '0 0 12px', lineHeight: 1.6 }}>
            {isDateGate
              ? alert.description
              : <>הסכום לפני מע״מ עבר את סף האישור{p.threshold != null ? ` (${ils(p.threshold)})` : ''}.
                  {' '}החשבונית כבר נשמרה ונספרת ביתרת הספק — נותרה ההכרעה.</>}
          </p>
        </div>

        {/* Figures + document, side by side */}
        <div style={{ padding: '0 22px', display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13.5px' }}>
              <tbody>
                {rows.map(([k, v]) => (
                  <tr key={k}>
                    <td style={{ padding: '7px 0', color: 'var(--ds-text-2)', whiteSpace: 'nowrap' }}>{k}</td>
                    <td style={{ padding: '7px 0', fontWeight: 600, color: 'var(--ds-text)', textAlign: 'left', fontVariantNumeric: 'tabular-nums' }}>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {(driveLink || mailLink) && (
              <div style={{ display: 'flex', gap: '10px', marginTop: '8px', flexWrap: 'wrap' }}>
                {driveLink && (
                  <a {...externalLinkProps(driveLink)} style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--brand-primary)' }}>
                    פתיחה ב-Drive ↗
                  </a>
                )}
                {mailLink && (
                  <a href={mailLink} onClick={(e) => { e.preventDefault(); void openEmail(mailLink, p.subject as string | undefined).then((how) => { if (how !== 'opened') window.alert(emailOpenNote(how)) }) }} style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--brand-primary)' }}>
                    פתיחת המייל ↗
                  </a>
                )}
              </div>
            )}
          </div>

          <div style={{ flex: '1 1 280px', minWidth: 0 }}>
            {docUrl ? (
              <div style={{ height: '300px', border: '1px solid var(--ds-border)', borderRadius: '12px', background: 'var(--ds-th-bg)', overflow: 'hidden' }}>
                <DocumentBody url={docUrl} previewSrc={docUrl} />
              </div>
            ) : (
              <div style={{ height: '300px', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--ds-border)', borderRadius: '12px', background: 'var(--ds-th-bg)', color: 'var(--ds-muted)', fontSize: '13px', textAlign: 'center', padding: '12px' }}>
                {storagePath ? 'טוען את המסמך…' : 'אין תצוגת מסמך — אפשר לפתוח ב-Drive'}
              </div>
            )}
          </div>
        </div>

        {/* Decision */}
        <div style={{ padding: '18px 22px 22px' }}>
          {!confirming ? (
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <button
                onClick={() => { setBusy(true); onDecide('approve') }}
                disabled={busy}
                style={{
                  flex: '1 1 200px', height: '46px', borderRadius: '12px', border: 'none', fontWeight: 700,
                  fontSize: '15px', fontFamily: 'inherit', cursor: busy ? 'wait' : 'pointer',
                  background: 'var(--brand-primary)', color: 'white', opacity: busy ? 0.6 : 1,
                }}
              >אישור החשבונית</button>
              <button
                onClick={() => setConfirming(true)}
                disabled={busy}
                style={{
                  flex: '1 1 200px', height: '46px', borderRadius: '12px', fontWeight: 700,
                  fontSize: '15px', fontFamily: 'inherit', cursor: 'pointer',
                  background: 'white', color: 'var(--ds-st-error)', border: '1.5px solid var(--ds-tint-error-line)',
                }}
              >דחייה ומחיקה</button>
            </div>
          ) : (
            <div style={{ border: '1.5px solid var(--ds-tint-error-line)', background: 'var(--ds-tint-error)', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '10px' }}>
                <AlertOctagon className="w-5 h-5" style={{ color: 'var(--ds-st-error)', flexShrink: 0, marginTop: '1px' }} />
                <div>
                  <p style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--ds-st-error)' }}>למחוק את החשבונית?</p>
                  <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--ds-st-error)', lineHeight: 1.6 }}>
                    השורה תימחק מהמערכת, היתרה של {String(p.supplierName ?? 'הספק')} תרד ב-{ils(p.totalAmount)},
                    והקובץ יעבור ל<b>אשפת ה-Drive</b> (משם אפשר לשחזר). גם התראות אחרות מאותו מייל ייסגרו.
                  </p>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  onClick={() => { setBusy(true); onDecide('reject') }}
                  disabled={busy}
                  style={{
                    flex: '1 1 180px', height: '44px', borderRadius: '12px', border: 'none', fontWeight: 700,
                    fontSize: '14.5px', fontFamily: 'inherit', cursor: busy ? 'wait' : 'pointer',
                    background: 'var(--ds-st-error)', color: 'white', opacity: busy ? 0.6 : 1,
                  }}
                >כן, למחוק</button>
                <button
                  onClick={() => setConfirming(false)}
                  disabled={busy}
                  style={{
                    flex: '1 1 120px', height: '44px', borderRadius: '12px', fontWeight: 700,
                    fontSize: '14.5px', fontFamily: 'inherit', cursor: 'pointer',
                    background: 'white', color: 'var(--ds-text-2)', border: '1.5px solid var(--ds-border)',
                  }}
                >ביטול</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Pick a return for a credit note (ambiguous_credit_note) ─────────────────
// The credit note fits two or more open returns of its supplier, all of the same
// amount — the rule never picks between them (owner, 25.11.2026), so nothing was
// attached and no return was opened. The candidates come from the alert payload
// (`ambiguousCreditAlert` in lib/matching.ts writes it); picking one calls
// PUT /returns/:id/credit. Alerts are manager-only (RLS), so the amounts here are
// never in front of an employee.
type CreditCandidate = { id: string; date: string; amount: number; reason: string; status: string; createdBy: string }

function CreditPickModal({
  alert, onClose, onPick, onOpenInvoice,
}: {
  alert: Alert
  onClose: () => void
  onPick: (returnId: string) => Promise<boolean>
  onOpenInvoice?: (invoiceId: string) => void
}) {
  const p = (alert.payload ?? {}) as Record<string, unknown>
  const candidates = (Array.isArray(p.candidates) ? p.candidates : []) as CreditCandidate[]
  const [busy, setBusy] = useState<string | null>(null)
  const ils = (v: unknown): string => {
    const n = Number(v ?? NaN)
    if (!Number.isFinite(n)) return '—'
    return '\u20AA' + Math.abs(n).toLocaleString('he-IL', { maximumFractionDigits: 2 })
  }
  const dmy = (iso: unknown): string => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''))
    return m ? `${m[3]}/${m[2]}/${m[1].slice(2)}` : '—'
  }
  const invoiceId = String(p.invoiceId ?? '')

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        dir="rtl"
        data-testid="credit-pick-modal"
        style={{ background: 'white', borderRadius: '20px', width: '100%', maxWidth: '560px', maxHeight: '92vh', overflowY: 'auto' }}
      >
        <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--ds-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-muted)', padding: '4px' }}>
            <X className="w-5 h-5" />
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 style={{ fontSize: '17px', fontWeight: 600, color: 'var(--ds-text)', margin: 0 }}>לאיזו חזרה שייך הזיכוי?</h2>
            <Receipt className="w-5 h-5" style={{ color: 'var(--ds-st-wait)' }} />
          </div>
        </div>

        <div style={{ padding: '16px 22px 4px' }}>
          <p style={{ fontSize: '13.5px', color: 'var(--ds-text)', margin: 0, lineHeight: 1.7 }}>
            זיכוי {String(p.invoiceNumber ?? '') || 'ללא מספר'} מ-{String(p.supplierName ?? '') || 'הספק'} מתאריך {dmy(p.invoiceDate)} בסך <b>{ils(p.amount)}</b> מתאים
            ל-{candidates.length} חזרות פתוחות באותו סכום. המערכת לא בוחרת ביניהן — בחרי את החזרה שהזיכוי סוגר.
          </p>
          {invoiceId && onOpenInvoice && (
            <button
              onClick={() => onOpenInvoice(invoiceId)}
              style={{ marginTop: '6px', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '12.5px', fontWeight: 700, color: 'var(--brand-primary)', fontFamily: 'inherit' }}
            >פתיחת חשבונית הזיכוי ↗</button>
          )}
        </div>

        <div style={{ padding: '10px 22px 22px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {candidates.length === 0 && (
            <p style={{ fontSize: '13px', color: 'var(--ds-muted)', margin: 0 }}>אין פרטי חזרות בהתראה — אפשר לשייך מתוך מסך החזרות.</p>
          )}
          {candidates.map(c => (
            <div key={c.id} style={{ border: '1px solid var(--ds-border)', borderRadius: '14px', padding: '12px 14px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--ds-text)' }}>{c.reason || 'חזרה'}</div>
                <div style={{ fontSize: '12.5px', color: 'var(--ds-text-2)', marginTop: '2px' }}>
                  {dmy(c.date)} · {ils(c.amount)}{c.createdBy ? ` · ${c.createdBy}` : ''}
                </div>
              </div>
              <button
                disabled={busy !== null}
                onClick={async () => {
                  setBusy(c.id)
                  const ok = await onPick(c.id)
                  if (!ok) setBusy(null)
                }}
                style={{
                  flex: '0 0 auto', height: '40px', padding: '0 16px', borderRadius: '12px', border: 'none', fontWeight: 700,
                  fontSize: '14px', fontFamily: 'inherit', cursor: busy ? 'wait' : 'pointer',
                  background: 'var(--brand-primary)', color: 'white', opacity: busy && busy !== c.id ? 0.5 : 1,
                }}
              >{busy === c.id ? 'משייך…' : 'שיוך לחזרה זו'}</button>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
