import { useRef, useState } from 'react'
import { Camera, FileText, Truck, RotateCcw, Upload, X, CheckCircle2, Loader2, Scale } from 'lucide-react'
import { captureDocument, CaptureError, type CaptureDocType, type CaptureResult } from '../lib/api'
import { ErrorNotice } from './ui/ErrorNotice'
import { isNative, takePhoto } from '../lib/native'

/** "2026-11-20" → "20/11/2026" (Israeli, day first). Anything else as it came. */
const isoToDisplayDate = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso
}

interface Props {
  capturedBy?: string
  /**
   * Open a delivery that already exists. Offered when a photographed note turns
   * out to be one the mailbox already delivered — the reply then has somewhere to
   * send her, instead of telling her it is on file and leaving her to find it.
   * Absent = the message still appears; only the button does not.
   */
  onOpenDelivery?: (deliveryNoteId: string) => void
  /**
   * Open an INVOICE that turned out to be on file already. Same idea as
   * `onOpenDelivery`: the reply has somewhere to send her instead of telling her
   * it exists and leaving her to find it.
   */
  onOpenInvoice?: (invoiceId: string) => void
  /**
   * Photograph INTO this delivery row rather than filing a new one.
   *
   * Set from the delivery page. The type picker disappears with it: the row is
   * waiting for the supplier's note and nothing else, and offering "חשבונית" or
   * "זיכוי" there would file a document against a row that cannot hold it.
   */
  attachToNoteId?: string
  /** Called after a successful attach, so the page can reload and close this. */
  onAttached?: () => void
  /** The supplier card this was opened from. Used by the DEMO only, which has no
   *  reader to take the supplier off the photo (see captureDocument). */
  supplierId?: string
  /** The employee's screen: no alerts screen to point her to. */
  employee?: boolean
}

// UI offers four choices; חזרה and זיכוי both run the return_doc pathway (identical
// to the email pipeline, which matches a supplier credit-note against an open return).
interface TypeOption {
  key:     string
  label:   string
  docType: CaptureDocType
  Icon:    typeof FileText
}

const TYPE_OPTIONS: TypeOption[] = [
  { key: 'invoice',   label: 'חשבונית',      docType: 'invoice',       Icon: FileText },
  { key: 'delivery',  label: 'תעודת משלוח',  docType: 'delivery_note', Icon: Truck },
  { key: 'return',    label: 'חזרה',         docType: 'return_doc',    Icon: RotateCcw },
  { key: 'credit',    label: 'זיכוי',        docType: 'return_doc',    Icon: RotateCcw },
  // A statement had no door here, so one uploaded by hand went in as "חשבונית"
  // and failed half-way through being read as one.
  { key: 'statement', label: 'כרטסת',        docType: 'statement',     Icon: Scale },
]

const ACCENT = 'var(--brand-primary)'
const ACCENT_BG = 'var(--brand-active-bg)'

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('קריאת הקובץ נכשלה'))
    reader.readAsDataURL(file)
  })
}

export default function CaptureDocument({
  capturedBy, onOpenDelivery, onOpenInvoice, attachToNoteId, onAttached, supplierId, employee = false,
}: Props) {
  // Attaching has exactly one meaning, so the type is not a question.
  const [selected, setSelected] = useState<TypeOption | null>(
    attachToNoteId ? TYPE_OPTIONS.find(o => o.key === 'delivery') ?? null : null,
  )
  const [file, setFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [result, setResult] = useState<CaptureResult | null>(null)
  const [error, setError] = useState<{ message: string; code?: string; details?: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const reset = () => {
    setFile(null)
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    setPreviewUrl(null)
    setResult(null)
    setError(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  // The selection is frozen while an upload is in flight: changing the type or
  // the file mid-upload reset the screen, and the old upload's answer then
  // landed under the new selection as if it belonged to it.
  const onPickType = (opt: TypeOption) => {
    if (uploading) return
    setSelected(opt)
    reset()
  }

  const accept = (f: File) => {
    if (uploading) return
    const isImage = f.type.startsWith('image/')
    const isPdf   = f.type === 'application/pdf'
    if (!isImage && !isPdf) {
      setError({ message: 'יש לצלם או לבחור קובץ תמונה או PDF בלבד' })
      return
    }
    setError(null)
    setResult(null)
    setFile(f)
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    setPreviewUrl(URL.createObjectURL(f))
  }

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (f) accept(f)
  }

  // In the app the file input opens a document picker, never the camera — the
  // accepted types include PDF, so Android picks the chooser that covers both.
  // Photographing an invoice is the main job at the counter, so it gets its own
  // button and the native camera.
  const onTakePhoto = async () => {
    try {
      const f = await takePhoto()
      if (f) accept(f)
    } catch (e) {
      setError({ message: e instanceof Error && /denied|permission/i.test(e.message)
        ? 'אין הרשאת מצלמה. אפשר לאשר בהגדרות המכשיר.'
        : 'הצילום נכשל. אפשר לנסות שוב או לבחור קובץ.' })
    }
  }

  const onUpload = async () => {
    if (!selected || !file) return
    setUploading(true)
    setError(null)
    setResult(null)
    try {
      const dataUrl = await readAsDataUrl(file)
      const res = await captureDocument({
        docType:     selected.docType,
        imageBase64: dataUrl,
        mimeType:    file.type,
        filename:    file.name,
        capturedBy,
        deliveryNoteId: attachToNoteId,
        supplierId: supplierId || undefined,
      })
      setResult(res)
      if (res.ok) {
        // Clear the image so the next capture starts fresh, but keep the type picked.
        setFile(null)
        if (previewUrl) URL.revokeObjectURL(previewUrl)
        setPreviewUrl(null)
        if (inputRef.current) inputRef.current.value = ''
      }
    } catch (e) {
      setError(e instanceof CaptureError
        ? { message: e.message, code: e.code, details: e.details }
        : { message: 'ההעלאה נכשלה — בדקי את החיבור ונסי שוב.', details: e instanceof Error ? e.message : undefined })
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="touch-targets" style={{ maxWidth: '560px', margin: '0 auto', direction: 'rtl' }}>
      {/* Heading */}
      <div className="flex items-center gap-3 mb-6">
        <div className="w-11 h-11 rounded-2xl flex items-center justify-center" style={{ background: ACCENT_BG }}>
          <Camera className="w-6 h-6" style={{ color: ACCENT }} />
        </div>
        <div>
          <h1 className="text-xl font-semibold" style={{ color: 'var(--ds-text)' }}>
            {attachToNoteId ? 'צילום תעודת המשלוח' : 'צילום מסמך'}
          </h1>
          <p className="text-sm" style={{ color: 'var(--ds-muted)' }}>
            {attachToNoteId
              ? 'התעודה תיצמד לשורה הזו — לא תיפתח שורה חדשה'
              : 'בחרי סוג מסמך, צלמי והעלי למערכת'}
          </p>
        </div>
      </div>

      {/* Step 1 — type picker. Not offered when attaching: the row is waiting for
          the supplier's delivery note, and it is the only thing that fits. */}
      {!attachToNoteId && (
      <div className="mb-6">
        <p className="text-sm font-medium mb-3" style={{ color: 'var(--ds-text-2)' }}>1. סוג המסמך</p>
        <div className="grid grid-cols-2 gap-3">
          {TYPE_OPTIONS.map((opt) => {
            const active = selected?.key === opt.key
            return (
              <button
                key={opt.key}
                onClick={() => onPickType(opt)}
                disabled={uploading}
                className="flex items-center gap-3 rounded-2xl border transition-all"
                style={{
                  opacity: uploading && !active ? 0.5 : 1,
                  padding: '14px 16px',
                  borderColor: active ? ACCENT : 'var(--ds-border)',
                  background: active ? ACCENT_BG : 'var(--ds-surface)',
                  color: active ? ACCENT : 'var(--ds-text)',
                  cursor: uploading ? 'not-allowed' : 'pointer',
                  fontWeight: active ? 600 : 500,
                }}
              >
                <opt.Icon className="w-5 h-5 flex-shrink-0" />
                <span style={{ fontSize: '15px' }}>{opt.label}</span>
              </button>
            )
          })}
        </div>
      </div>
      )}

      {/* Step 2 — capture / preview */}
      {selected && (
        <div className="mb-6">
          <p className="text-sm font-medium mb-3" style={{ color: 'var(--ds-text-2)' }}>2. צילום המסמך</p>

          <input
            ref={inputRef}
            type="file"
            accept="image/*,application/pdf"
            onChange={onFileChange}
            style={{ display: 'none' }}
          />

          {!previewUrl ? (
            <div className="flex flex-col gap-3">
              <button
                onClick={() => (isNative() ? void onTakePhoto() : inputRef.current?.click())}
                className="w-full flex flex-col items-center justify-center rounded-2xl border-2 border-dashed transition-all"
                style={{ borderColor: 'var(--ds-tint-error-2)', background: 'var(--ds-surface)', padding: '40px 20px', color: ACCENT, cursor: 'pointer' }}
              >
                <Camera className="w-9 h-9 mb-2" />
                <span style={{ fontSize: '15px', fontWeight: 600 }}>
                  {isNative() ? 'צילום המסמך' : 'צלמי או בחרי קובץ'}
                </span>
                <span style={{ fontSize: '13px', color: 'var(--ds-muted)', marginTop: '4px' }}>
                  {isNative() ? 'המצלמה נפתחת ישירות' : 'תמונה או קובץ PDF'}
                </span>
              </button>

              {isNative() && (
                <button
                  onClick={() => inputRef.current?.click()}
                  className="w-full flex items-center justify-center gap-2 rounded-2xl border"
                  style={{ borderColor: 'var(--ds-border)', background: 'var(--ds-surface)', padding: '14px', color: 'var(--ds-text-2)', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}
                >
                  <FileText className="w-4 h-4" />
                  בחירת קובץ מהמכשיר (גם PDF)
                </button>
              )}
            </div>
          ) : (
            <div className="relative rounded-2xl overflow-hidden border" style={{ borderColor: 'var(--ds-border)' }}>
              {file?.type === 'application/pdf' ? (
                <div className="flex flex-col items-center justify-center gap-2" style={{ padding: '48px 20px', background: 'var(--ds-th-bg)', minHeight: '220px' }}>
                  <FileText className="w-12 h-12" style={{ color: ACCENT }} />
                  <span style={{ fontSize: '14px', color: 'var(--ds-text)', fontWeight: 600, wordBreak: 'break-all', textAlign: 'center' }}>{file.name}</span>
                  <span style={{ fontSize: '13px', color: 'var(--ds-muted)' }}>קובץ PDF מוכן להעלאה</span>
                </div>
              ) : (
                <img src={previewUrl} alt="תצוגה מקדימה" style={{ width: '100%', display: 'block', maxHeight: '420px', objectFit: 'contain', background: 'var(--ds-text)' }} />
              )}
              <button
                onClick={reset}
                disabled={uploading}
                className="absolute flex items-center justify-center rounded-full"
                style={{ top: '10px', left: '10px', width: '34px', height: '34px', background: 'rgba(0,0,0,0.6)', color: 'white', border: 'none', cursor: uploading ? 'not-allowed' : 'pointer', opacity: uploading ? 0.5 : 1 }}
                title="הסרה" aria-label="הסרה"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Step 3 — upload */}
      {selected && previewUrl && (
        <button
          onClick={onUpload}
          disabled={uploading}
          className="w-full flex items-center justify-center gap-2 rounded-2xl transition-all"
          style={{
            padding: '15px',
            background: uploading ? 'var(--ds-btn2-border)' : ACCENT,
            color: 'white',
            border: 'none',
            fontSize: '16px',
            fontWeight: 600,
            cursor: uploading ? 'default' : 'pointer',
          }}
        >
          {uploading
            ? <><Loader2 className="w-5 h-5 animate-spin" /> מעלה ומעבד…</>
            : <><Upload className="w-5 h-5" /> העלה למערכת</>}
        </button>
      )}

      {/* Error */}
      {error && <ErrorNotice message={error.message} code={error.code} details={error.details} />}

      {/* Result */}
      {result && result.ok && (
        <div className="flex items-start gap-3 rounded-2xl mt-4" style={{ background: 'var(--ds-tint-done)', padding: '16px' }}>
          <CheckCircle2 className="w-6 h-6 flex-shrink-0" style={{ color: 'var(--ds-st-done-dot)' }} />
          <div>
            <p style={{ color: 'var(--ds-st-done)', fontSize: '15px', fontWeight: 600 }}>
              {result.outcome === 'attached'
                ? 'התעודה נצמדה לשורה'
                // The answer she photographed the same invoice thirteen times
                // waiting for (a bug swallowed it until 25.11). Said plainly,
                // with the row on file named, so she does not try again.
                : result.outcome === 'exists' && result.invoiceId
                ? 'החשבונית כבר במערכת ✓'
                : result.outcome === 'exists' || result.outcome === 'skipped'
                ? 'המסמך כבר קיים במערכת'
                : 'המסמך נקלט בהצלחה'}
            </p>
            <p style={{ color: 'var(--ds-st-done)', fontSize: '13px', marginTop: '2px' }}>
              {result.outcome === 'attached'
                ? `${result.noteNumber ? `תעודה ${result.noteNumber} · ` : ''}הפריטים והמסמך נכנסו לשורה הקיימת.`
                : result.outcome === 'exists' && result.invoiceId
                ? [
                    result.supplierName,
                    result.invoiceNumber ? `חשבונית ${result.invoiceNumber}` : '',
                    result.invoiceDate ? isoToDisplayDate(result.invoiceDate) : '',
                    result.amount != null ? `₪${result.amount.toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '',
                  ].filter(Boolean).join(' · ') + ' — אין צורך לצלם שוב.'
                : result.outcome === 'exists'
                ? `תעודה ${result.noteNumber || ''} כבר נקלטה מהמייל — לא נוצרה שורה שנייה.`.replace('  ', ' ')
                : result.outcome === 'alerted'
                ? (employee
                  // She has no alerts screen; the manager is the one who gets it.
                  ? 'נשמר, אך נדרשת בדיקה ידנית — המנהלת קיבלה התראה.'
                  : 'נשמר, אך נדרשת בדיקה ידנית — בדקי בהתראות.')
                : 'הופעל אותו תהליך חילוץ והעלאה כמו במסמכים שמגיעים במייל.'}
            </p>
            {result.filedAs === 'delivery_note' && (
              <p style={{ color: 'var(--ds-st-wait)', fontSize: '13px', marginTop: '6px', fontWeight: 700 }}>
                שימי לב: בחרת "חשבונית", אבל זו תעודת משלוח{result.outcome === 'created' ? ' — ולכן היא נשמרה בתעודות המשלוח' : ''}.
              </p>
            )}
            {/* Two things she is TOLD rather than left to discover. Neither stops
                the attach — she picked the row, and that decision stands. */}
            {result.outcome === 'attached' && result.supplierMismatch && (
              <p style={{ color: 'var(--ds-st-wait)', fontSize: '13px', marginTop: '6px', fontWeight: 700 }}>
                שימי לב: על התעודה מופיע <b>{result.supplierMismatch}</b>, ולא הספק של השורה.
              </p>
            )}
            {result.outcome === 'attached' && result.duplicateOf && (
              <p style={{ color: 'var(--ds-st-wait)', fontSize: '13px', marginTop: '4px', fontWeight: 700 }}>
                שימי לב: כבר קיימת שורה אחרת עם מספר התעודה הזה אצל הספק.
              </p>
            )}
            <div className="flex gap-2 mt-3 flex-wrap">
              {/* The way ONWARD comes first and carries the colour: when the note
                  is already on file, the next thing she wants is the delivery
                  itself, not another photograph. */}
              {result.outcome === 'exists' && result.invoiceId && onOpenInvoice && (
                <button
                  onClick={() => onOpenInvoice(result.invoiceId!)}
                  className="rounded-xl"
                  style={{ background: ACCENT, color: 'var(--ds-surface)', border: `1px solid ${ACCENT}`, padding: '8px 16px', fontSize: '14px', fontWeight: 700, cursor: 'pointer' }}
                >
                  קחי אותי לחשבונית
                </button>
              )}
              {result.outcome === 'exists' && result.deliveryNoteId && onOpenDelivery && (
                <button
                  onClick={() => onOpenDelivery(result.deliveryNoteId!)}
                  className="rounded-xl"
                  style={{ background: ACCENT, color: 'var(--ds-surface)', border: `1px solid ${ACCENT}`, padding: '8px 16px', fontSize: '14px', fontWeight: 700, cursor: 'pointer' }}
                >
                  פתחי את דף הסחורה
                </button>
              )}
              {result.outcome === 'attached' && onAttached ? (
                <button
                  onClick={onAttached}
                  className="rounded-xl"
                  style={{ background: ACCENT, color: 'var(--ds-surface)', border: `1px solid ${ACCENT}`, padding: '8px 16px', fontSize: '14px', fontWeight: 700, cursor: 'pointer' }}
                >
                  חזרה לשורה
                </button>
              ) : (
                <button
                  onClick={() => setResult(null)}
                  className="rounded-xl"
                  style={{ background: 'var(--ds-surface)', color: ACCENT, border: `1px solid ${ACCENT}`, padding: '8px 16px', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }}
                >
                  צילום מסמך נוסף
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {result && !result.ok && (
        <ErrorNotice
          message={result.error ?? 'העיבוד נכשל. נסי שוב או בדקי את החיבור.'}
          code={result.code}
          details={result.details ?? result.errors?.join(' · ')}
        />
      )}
    </div>
  )
}
