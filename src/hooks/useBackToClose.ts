import { useEffect, useRef } from 'react'

// ── Back closes what is open (05.11 §40) ─────────────────────────────────────
//
// A window over a screen (a delivery note, "שולם", the search, work mode, the
// camera) is a place the user went to, so Back — the browser's, or the tablet's
// hardware button, which native.ts turns into history.back() — must close it
// rather than leave the screen under it.
//
// While `open`, one history entry is added on top: a COPY of the current entry
// (so Layout's navStack and the employee's EmpNav, which both restore from
// history.state on popstate, land exactly where they already are) carrying this
// window's token in `modals`. Back pops it → the token is gone → onClose().
// Closed any other way (X, Esc, "שמירה") → the entry is popped for it, so the
// next Back goes where it would have gone. If something pushed a new entry in
// the meantime (a search result that opened a record), the copy is left below
// it: Back from that record returns to the screen with the window closed.
export function useBackToClose(open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose)
  const openRef = useRef(open)
  const mountedRef = useRef(true)
  const tokenRef = useRef<string | null>(null)
  useEffect(() => { closeRef.current = onClose; openRef.current = open })
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!open) return
    const token = tokenRef.current ?? (tokenRef.current = Math.random().toString(36).slice(2))
    const cur = (history.state ?? {}) as Record<string, unknown>
    const modals = Array.isArray(cur.modals) ? (cur.modals as string[]) : []
    // StrictMode re-runs this effect: the entry is already there, don't stack a second.
    if (!modals.includes(token)) history.pushState({ ...cur, modals: [...modals, token] }, '')

    const onPop = (e: PopStateEvent) => {
      const m = (e.state as { modals?: unknown } | null)?.modals
      if (!Array.isArray(m) || !m.includes(token)) {
        tokenRef.current = null
        closeRef.current()
      }
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      // Decide after the current tick: a StrictMode re-run, or a close that is
      // immediately followed by a navigation, must not be undone by our back().
      setTimeout(() => {
        if (tokenRef.current !== token) return            // Back already closed it
        if (mountedRef.current && openRef.current) return  // still open (effect re-run)
        tokenRef.current = null
        const m = (history.state as { modals?: unknown } | null)?.modals
        if (Array.isArray(m) && m[m.length - 1] === token) history.back()
      }, 0)
    }
  }, [open])
}
