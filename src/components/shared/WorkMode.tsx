import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Maximize2 } from 'lucide-react'
import { useBackToClose } from '../../hooks/useBackToClose'

// ── "מצב עבודה": the same content, the whole screen ──────────────────────────
//
// A fixed overlay rather than the Fullscreen API: the tablet's WebView is
// whatever its owner last updated, and an API it lacks would be a button that
// does nothing. The overlay works everywhere. Esc closes, as everywhere else.

export function WorkModeButton({ onClick, label = 'מצב עבודה' }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1.5 rounded-lg px-3 text-sm font-bold text-white"
      style={{ background: 'var(--ds-text)', minHeight: 40 }}
    >
      <Maximize2 className="w-4 h-4" aria-hidden="true" />
      {label}
    </button>
  )
}

export function WorkMode({ open, onClose, title, children }: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
}) {
  // Back (the browser's, or the tablet's button) leaves work mode, not the screen.
  useBackToClose(open, onClose)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div className="fixed inset-0 z-[100] flex flex-col" style={{ background: 'var(--ds-text)' }} dir="rtl" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-center gap-3 px-5 py-2.5 text-white flex-wrap" style={{ background: 'var(--ds-text)' }}>
        <span className="font-extrabold">מצב עבודה</span>
        <span className="text-sm" style={{ color: 'var(--ds-border)' }}>{title}</span>
        <span className="flex-1" />
        <span className="text-xs rounded px-2 py-0.5 border" style={{ color: 'var(--ds-border)', borderColor: 'var(--ds-tag-text)' }}>Esc לסגירה</span>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border px-3 text-sm"
          style={{ borderColor: 'var(--ds-tag-text)', minHeight: 40 }}
        >
          יציאה ממצב עבודה
        </button>
      </div>
      <div className="flex-1 overflow-auto bg-white">{children}</div>
    </div>,
    document.body,
  )
}
