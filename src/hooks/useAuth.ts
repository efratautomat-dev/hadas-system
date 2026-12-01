import { useState, useEffect, useRef } from 'react'
import { supabase } from '../lib/supabase'
import type { User } from '@supabase/supabase-js'

export type Role = 'manager' | 'employee'

export interface AuthState {
  user: User | null
  role: Role | null
  isLoading: boolean
  unauthorizedError: boolean
  /** The role lookup itself FAILED (network / DB) — not the same as "not
   *  allowed". The session is kept; the screen offers `retry`. */
  roleError: string | null
  retry: () => void
  signOut: () => Promise<void>
}

/**
 * `{ role: null }` means the lookup ANSWERED and the email is not in
 * `allowed_users`. `{ error }` means there was no answer — a network blip or a
 * DB error — and says nothing about whether she is allowed. The two used to be
 * the same `null`, so a dropped request signed an authorised user out.
 */
type RoleLookup = { role: Role | null } | { error: string }

async function fetchRole(user: User): Promise<RoleLookup> {
  try {
    const { data, error } = await supabase
      .from('allowed_users')
      .select('role')
      .eq('email', user.email)
      .maybeSingle()

    if (error) {
      console.error('[useAuth] fetchRole DB error:', error.message, error.code)
      return { error: error.message }
    }

    console.log('[useAuth] fetchRole result for', user.email, '→', data?.role ?? 'NOT FOUND')
    return { role: (data?.role as Role) ?? null }
  } catch (err) {
    console.error('[useAuth] fetchRole exception:', err)
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

export function useAuth(): AuthState {
  const [user, setUser]                           = useState<User | null>(null)
  const [role, setRole]                           = useState<Role | null>(null)
  const [isLoading, setIsLoading]                 = useState(true)
  const [unauthorizedError, setUnauthorizedError] = useState(false)
  const [roleError, setRoleError]                 = useState<string | null>(null)
  // Set by the effect below — re-runs the role lookup for the current session.
  const retryRef = useRef<() => void>(() => {})
  // The user whose role was last resolved. A later lookup for the SAME user that
  // fails (a re-emitted SIGNED_IN on tab refocus during a network blip) keeps her
  // where she is instead of unmounting the app mid-edit.
  const resolvedRef = useRef<{ id: string; role: Role } | null>(null)

  useEffect(() => {
    let mounted = true
    // INITIAL_SESSION, SIGNED_IN and the getSession fallback can each start a
    // processUser, and their lookups can land in any order. The last one STARTED
    // wins; an older result arriving late is ignored.
    let latest = 0
    // Tracks whether INITIAL_SESSION has already resolved auth state so the
    // getSession() fallback below doesn't double-process.
    let initialSessionHandled = false

    console.log('[useAuth] mount — url hash present:', !!window.location.hash)

    async function processUser(u: User | null) {
      console.log('[useAuth] processUser →', u?.email ?? 'null')
      const seq = ++latest

      if (!u) {
        resolvedRef.current = null
        if (mounted) {
          setUser(null)
          setRole(null)
          setRoleError(null)
          setIsLoading(false)
        }
        return
      }

      const lookup = await fetchRole(u)
      if (!mounted || seq !== latest) return

      if ('error' in lookup) {
        // No answer is not a "no". Keep the session and let her retry — signing
        // out here logged authorised users out on every network blip.
        if (resolvedRef.current?.id === u.id) {
          console.warn('[useAuth] role re-check failed, keeping the signed-in state:', lookup.error)
          setIsLoading(false)
          return
        }
        console.warn('[useAuth] role lookup failed, keeping the session:', lookup.error)
        setUser(null)
        setRole(null)
        setRoleError(lookup.error)
        setIsLoading(false)
        return
      }

      const r = lookup.role
      if (!r) {
        // Email not in allowed_users — show error and sign out.
        // signOut is deferred so it runs outside the auth-lock if we got here
        // via onAuthStateChange.
        console.warn('[useAuth] Unauthorized email, signing out:', u.email)
        resolvedRef.current = null
        if (mounted) {
          setUser(null)
          setRole(null)
          setUnauthorizedError(true)
          setRoleError(null)
          setIsLoading(false)
        }
        supabase.auth.signOut()
        return
      }

      if (mounted) {
        resolvedRef.current = { id: u.id, role: r }
        setUser(u)
        setRole(r)
        setUnauthorizedError(false)
        setRoleError(null)
        setIsLoading(false)
      }
    }

    retryRef.current = () => {
      if (!mounted) return
      setRoleError(null)
      setIsLoading(true)
      supabase.auth.getSession()
        .then(({ data: { session } }) => {
          if (mounted) processUser(session?.user ?? null)
        })
        .catch((err) => {
          if (!mounted) return
          setRoleError(err instanceof Error ? err.message : String(err))
          setIsLoading(false)
        })
    }

    // ── Auth state listener (MUST register before getSession) ─────────────────
    // In Supabase v2, onAuthStateChange replays INITIAL_SESSION immediately on
    // subscribe. INITIAL_SESSION fires only after detectSessionInUrl has finished
    // processing any magic-link hash, making it the authoritative first-session
    // signal. Registering after getSession() creates a race where getSession()
    // can resolve to null before the hash exchange completes, causing the Login
    // screen to flash (or stick) before the SIGNED_IN event arrives.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const hashPreview = window.location.hash.slice(0, 60) || '(none)'
      console.log('[useAuth] onAuthStateChange event:', event,
        '| user:', session?.user?.email ?? 'null',
        '| hash:', hashPreview)

      if (event === 'INITIAL_SESSION') {
        // This is the definitive first-session answer — fires after hash processing.
        initialSessionHandled = true
        // setTimeout(0) defers the async DB work (fetchRole) outside the
        // Supabase auth-change lock; calling supabase.from() inside the callback
        // directly causes the query to silently fail (lock held by the SDK).
        setTimeout(() => { if (mounted) processUser(session?.user ?? null) }, 0)

      } else if (event === 'SIGNED_IN') {
        console.log('[useAuth] SIGNED_IN — processing user')
        setTimeout(() => { if (mounted) processUser(session?.user ?? null) }, 0)

      } else if (event === 'SIGNED_OUT') {
        console.log('[useAuth] SIGNED_OUT')
        // Invalidate any lookup still in flight — it belongs to the old session.
        latest++
        if (mounted) { setUser(null); setRole(null); setRoleError(null); setIsLoading(false) }

      } else if (event === 'TOKEN_REFRESHED') {
        console.log('[useAuth] TOKEN_REFRESHED — session still valid')

      } else if (event === 'PASSWORD_RECOVERY') {
        console.log('[useAuth] PASSWORD_RECOVERY event')

      } else {
        console.log('[useAuth] unhandled event:', event)
      }
    })

    // ── Diagnostic + safety-net ────────────────────────────────────────────────
    // getSession() reads the in-memory / localStorage session. It is NOT
    // authoritative for the magic-link case because detectSessionInUrl processes
    // the hash asynchronously — getSession() can return null before the exchange
    // completes. We call it here for logging and as a fallback if INITIAL_SESSION
    // somehow never fires (should not happen in v2.x).
    supabase.auth.getSession().then(({ data: { session }, error }) => {
      if (error) console.error('[useAuth] getSession error:', error.message)
      console.log('[useAuth] getSession →', session?.user?.email ?? 'no session',
        '| initialSessionHandled:', initialSessionHandled)

      if (mounted && !initialSessionHandled) {
        console.warn('[useAuth] INITIAL_SESSION never fired — using getSession as fallback')
        processUser(session?.user ?? null)
      }
    })

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
  }, [])

  const signOut = () => supabase.auth.signOut().then(() => undefined)

  const retry = () => retryRef.current()

  return { user, role, isLoading, unauthorizedError, roleError, retry, signOut }
}
