import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'

/**
 * A short "it worked" line after a save.
 *
 * Several forms simply closed on success — a typed goods intake, a new return, a
 * customer order — so the only sign anything happened was that the form was
 * gone, which is also what a crash or a mis-tap looks like. This is the missing
 * half: the screen that owned the form says, for a few seconds, what was saved.
 *
 * `role="status"` so a screen reader announces it without moving focus.
 */
export function useFlash(ms = 4000): [React.ReactNode, (text: string) => void] {
  const [text, setText] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const show = useCallback((t: string) => {
    setText(t)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setText(null), ms)
  }, [ms])

  const node = text ? (
    <div
      role="status"
      className="inline-flex items-center gap-2 font-bold"
      style={{
        background: 'var(--ds-tint-done-2)', color: 'var(--ds-st-done)', border: '1px solid var(--ds-tint-done-line)',
        borderRadius: '10px', padding: '10px 14px', fontSize: '14px',
      }}
    >
      <CheckCircle2 className="w-4 h-4" aria-hidden />{text}
    </div>
  ) : null

  return [node, show]
}
