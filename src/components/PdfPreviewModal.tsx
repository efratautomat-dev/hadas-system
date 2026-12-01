import { useState } from 'react'
import { isNative, openExternal, externalLinkProps } from '../lib/native'
import PdfCanvas from './PdfCanvas'
import { Eye, X, ExternalLink } from 'lucide-react'

// Convert any Drive URL form (/view, /edit, /open, ?usp=...) into a /preview URL
// suitable for embedding in an iframe. Falls back to the original URL if it
// doesn't look like a Drive file link.
function toDrivePreview(url: string): string {
  if (!url) return ''
  // Match Google Drive file ID in standard formats
  const m = url.match(/\/d\/([^/?#]+)/) || url.match(/[?&]id=([^&]+)/)
  if (m && m[1]) return `https://drive.google.com/file/d/${m[1]}/preview`
  // If it looks like a Drive URL with /view, swap to /preview
  if (url.includes('drive.google.com')) {
    return url.replace(/\/view(\?.*)?$/, '/preview').replace(/\/edit(\?.*)?$/, '/preview')
  }
  return url
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|svg)$/i

// True when the source points at a raw image file (checks the path, ignoring
// any ?token=… query on signed storage URLs). Drive /view links never match,
// so they correctly stay on the iframe path.
function isImageUrl(u?: string): boolean {
  if (!u) return false
  return IMAGE_EXT.test(u.split(/[?#]/)[0])
}

// The document itself — a constrained <img> for image files, an iframe (browser /
// Drive viewer, which handles multi-page PDFs) otherwise. Shared by the modal and
// by the side-by-side pane on the invoice screen so both render identically.
// A Drive link cannot be fetched for its bytes (no CORS, and it wants a Google
// session), so it never goes down the canvas path.
function isDriveUrl(u: string): boolean {
  return /drive\.google\.com|docs\.google\.com/i.test(u || '')
}

// Only an actual PDF goes to the canvas renderer. Not everything that fails the
// image test is a PDF — the demo's documents are HTML, and an <iframe> renders
// those perfectly well even inside the WebView.
function isPdfUrl(u: string): boolean {
  return /\.pdf(\?|#|$)/i.test(u || '')
}

export function DocumentBody({ url, previewSrc }: { url: string; previewSrc?: string }) {
  const [drivePreviewFailed, setDrivePreviewFailed] = useState(false)
  const [failReason, setFailReason] = useState<string | null>(null)
  const previewUrl = previewSrc ?? toDrivePreview(url)
  const isImage = isImageUrl(previewSrc) || isImageUrl(url)
  const [zoomed, setZoomed] = useState(false)

  if (!previewUrl) {
    return (
      <div className="flex items-center justify-center h-full w-full text-gray-400 text-sm">
        לא ניתן להציג תצוגה מקדימה לקישור זה
      </div>
    )
  }
  if (isImage) {
    // The scan sits in its own positioned box rather than relying on
    // `max-height: 100%` against a flex parent. That percentage is resolved
    // differently by the Android WebView than by a desktop browser, and on a
    // tablet it collapsed the scan to nothing — the document was invisible until
    // the owner tapped to zoom, which drops the percentage entirely. An absolutely
    // positioned image resolves against a box that definitely has a size.
    return (
      <div
        style={{
          position: 'relative',
          flex: 1,
          alignSelf: 'stretch',
          width: '100%',
          minHeight: '240px',
          overflow: zoomed ? 'auto' : 'hidden',
        }}
      >
        <img
          src={previewUrl}
          alt="תצוגה מקדימה"
          onClick={() => setZoomed((z) => !z)}
          title={zoomed ? 'הקטן תצוגה' : 'הגדל תצוגה'}
          style={{
            display: 'block',
            padding: '6px',
            boxSizing: 'border-box',
            borderRadius: '12px',
            cursor: zoomed ? 'zoom-out' : 'zoom-in',
            ...(zoomed
              // Click to zoom past the container and scroll around the scan.
              ? { position: 'static', margin: 'auto', maxWidth: 'none', maxHeight: 'none' }
              // Fill the pane the caller gave us — the side panel, or the modal body.
              : {
                  position: 'absolute',
                  inset: 0,
                  margin: 'auto',
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                }),
          }}
        />
      </div>
    )
  }
  // The Android WebView has no PDF renderer, so this iframe is a blank rectangle
  // on the tablet. pdf.js draws the document instead — reviewing an invoice should
  // not mean leaving the app for Chrome and coming back. It needs the file's bytes,
  // which a Drive link will not give us, so that case still opens externally, and
  // any other failure falls back to the same button.
  if (isNative() && !drivePreviewFailed && !isDriveUrl(url) && isPdfUrl(previewUrl)) {
    return (
      <PdfCanvas
        url={previewUrl}
        onFail={(reason) => { setFailReason(reason); setDrivePreviewFailed(true) }}
      />
    )
  }

  // A PDF the WebView cannot draw (a Drive link, or one pdf.js choked on) leaves
  // for Chrome. Anything else — HTML, text — the WebView renders in the iframe
  // below exactly as the browser does.
  if (isNative() && (isDriveUrl(url) || isPdfUrl(previewUrl))) {
    return (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column',
                    alignItems: 'center', justifyContent: 'center', gap: '12px', padding: '20px' }}>
        <p style={{ margin: 0, fontSize: '14px', color: 'var(--ds-text-2)', textAlign: 'center' }}>
          לא ניתן להציג את המסמך כאן
        </p>
        {failReason && (
          <p style={{
            margin: 0, fontSize: '11px', color: 'var(--ds-muted)', textAlign: 'left',
            direction: 'ltr', maxWidth: '320px', wordBreak: 'break-word',
            fontFamily: 'monospace',
          }}>
            {failReason}
          </p>
        )}
        <button
          onClick={() => void openExternal(previewUrl)}
          style={{ padding: '11px 20px', borderRadius: '10px', border: 'none', fontSize: '15px',
                   fontWeight: 700, color: 'white', background: 'var(--brand-primary)' }}
        >
          פתיחת המסמך
        </button>
      </div>
    )
  }

  return (
    <iframe
      src={previewUrl}
      title="PDF preview"
      style={{ width: '100%', height: '100%', border: 'none' }}
      allow="autoplay"
    />
  )
}

interface PdfPreviewModalProps {
  url: string
  // When provided, used directly as the iframe src (already a final URL, e.g. a
  // signed storage URL). When omitted, the src is derived from `url` via
  // toDrivePreview() — the original Drive-link behavior.
  previewSrc?: string
  onClose: () => void
}

export function PdfPreviewModal({ url, previewSrc, onClose }: PdfPreviewModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.6)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl overflow-hidden flex flex-col"
        style={{ width: '100%', maxWidth: '900px', height: '90vh', direction: 'rtl' }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-3 border-b"
          style={{ borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}
        >
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="rounded-lg flex items-center justify-center transition-colors"
              style={{ background: 'var(--ds-tag-bg)', width: '36px', height: '36px', color: 'var(--ds-text-2)' }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-border)')}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-tag-bg)')}
              title="סגור"
            >
              <X className="w-5 h-5" />
            </button>
            <a
              {...externalLinkProps(url)}
              className="flex items-center gap-1.5 rounded-lg font-semibold transition-colors"
              style={{ background: 'var(--brand-active-bg)', color: 'var(--brand-primary)', padding: '8px 14px', fontSize: '13px' }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-tint-error-2)')}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-active-bg)')}
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {previewSrc ? 'פתח בכרטיסייה חדשה' : 'פתח ב-Drive'}
            </a>
          </div>
          <h3 className="font-bold text-gray-800" style={{ fontSize: '15px' }}>תצוגה מקדימה</h3>
        </div>

        {/* Body — shared renderer (image vs iframe) */}
        <div className="flex-1" style={{ background: 'var(--ds-tag-bg)', overflow: 'auto', display: 'flex' }}>
          <DocumentBody url={url} previewSrc={previewSrc} />
        </div>
      </div>
    </div>
  )
}

interface PdfPreviewButtonProps {
  url: string
  title?: string
  size?: number
}

// Eye icon button — clicking opens the PDF preview modal for the given URL.
// Renders nothing when url is empty so callers can drop it in unconditionally.
export function PdfPreviewButton({ url, title = 'תצוגה מקדימה', size = 16 }: PdfPreviewButtonProps) {
  const [open, setOpen] = useState(false)
  if (!url) return null
  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true) }}
        title={title}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '6px',
          borderRadius: '8px',
          border: '1px solid var(--ds-border)',
          background: 'white',
          color: 'var(--brand-primary)',
          cursor: 'pointer',
          flexShrink: 0,
        }}
        onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-active-bg)')}
        onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
      >
        <Eye size={size} />
      </button>
      {open && <PdfPreviewModal url={url} onClose={() => setOpen(false)} />}
    </>
  )
}
