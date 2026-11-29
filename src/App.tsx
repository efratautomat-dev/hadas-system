import { useEffect, useState } from 'react'
import { useAuth } from './hooks/useAuth'
import Login from './components/Login'
import Layout from './components/Layout'
import ProtectedRoute from './components/ProtectedRoute'
import EmployeeDashboard from './components/employee/EmployeeDashboard'
import DemoGate from './components/DemoGate'
import DemoRoleSwitcher from './components/DemoRoleSwitcher'
import { NotesTargetProvider } from './lib/notesTarget'
import { ViewerRoleContext } from './lib/viewerRole'
import { DEMO_STANDALONE } from './lib/demo'
import { isUnlocked } from './lib/demoGate'
import { useAutoRefresh } from './lib/autoRefresh'

// A spinner that never stops is as useless as a blank page — and on a tablet the
// two look identical. Sign-in needs one call to Supabase before anything can be
// drawn, so when that call hangs the whole system is a white rectangle with a
// wheel on it, and nobody can tell whether it is loading, broken or offline.
//
// This happened for real: the app rendered the spinner forever on a tablet whose
// browser opened the very same site without trouble. Chrome and an app are two
// different network clients — a device-management filter can allow one and block
// the other — and there was no way to see that from the screen.
//
// So after eight seconds the screen says what it is waiting for, and checks
// whether the data server answers at all.
const STALL_MS = 8000

function LoadingScreen() {
  const [stalled, setStalled] = useState(false)
  const [reach, setReach] = useState<'checking' | 'ok' | 'blocked'>('checking')

  useEffect(() => {
    const timer = setTimeout(() => setStalled(true), STALL_MS)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!stalled) return
    // /auth/v1/health needs no key and no session: it answers whether this client
    // can reach the data server at all, which is the one fact worth knowing here.
    // Resolved through a promise even when the URL is missing, so the state is
    // never set synchronously inside the effect.
    const base = import.meta.env.VITE_SUPABASE_URL
    const probe: Promise<boolean> = base
      ? fetch(`${base}/auth/v1/health`, { cache: 'no-store' }).then((r) => r.ok)
      : Promise.resolve(false)
    probe.then((ok) => setReach(ok ? 'ok' : 'blocked')).catch(() => setReach('blocked'))
  }, [stalled])

  const engine = typeof navigator !== 'undefined'
    ? (navigator.userAgent.match(/Chrome\/([0-9.]+)/)?.[1] ?? 'unknown')
    : 'unknown'

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '18px',
        padding: '24px',
        backgroundColor: 'var(--ds-tag-bg)',
        direction: 'rtl',
        textAlign: 'center',
      }}
    >
      <div
        style={{
          width: '40px',
          height: '40px',
          borderRadius: '50%',
          border: '3px solid var(--ds-border)',
          borderTopColor: 'var(--brand-primary-dark)',
          animation: 'spin 0.8s linear infinite',
        }}
      />

      {stalled && (
        <div style={{ maxWidth: '380px', fontFamily: 'system-ui, Arial, sans-serif' }}>
          <p style={{ fontSize: '15px', fontWeight: 700, color: 'var(--ds-text)', margin: '0 0 6px' }}>
            {reach === 'blocked' ? 'אין גישה לשרת הנתונים' : 'הטעינה נמשכת יותר מהרגיל'}
          </p>
          <p style={{ fontSize: '13px', color: 'var(--ds-text-2)', margin: 0, lineHeight: 1.7 }}>
            {reach === 'blocked'
              ? 'המכשיר לא מצליח להגיע לשרת של המערכת. אם יש סינון אינטרנט על המכשיר, ייתכן שהוא חוסם את האפליקציה.'
              : 'בודקים חיבור לשרת…'}
          </p>
          <p style={{ fontSize: '11px', color: 'var(--ds-muted)', margin: '14px 0 0', direction: 'ltr' }}>
            engine: Chrome {engine} · server: {reach}
          </p>
        </div>
      )}

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}

// The role lookup got no answer (network / DB). That is NOT "not allowed", so
// the session is kept and she is offered a retry instead of being signed out.
function AuthErrorScreen({ message, onRetry, onSignOut }: { message: string; onRetry: () => void; onSignOut: () => void }) {
  return (
    <div
      style={{
        minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', gap: '14px', padding: '24px', backgroundColor: 'var(--ds-tag-bg)',
        direction: 'rtl', textAlign: 'center', fontFamily: 'system-ui, Arial, sans-serif',
      }}
    >
      <p style={{ fontSize: '15px', fontWeight: 700, color: 'var(--ds-text)', margin: 0 }}>
        לא הצלחנו לבדוק את הרשאת המשתמש
      </p>
      <p style={{ fontSize: '13px', color: 'var(--ds-text-2)', margin: 0, lineHeight: 1.7, maxWidth: '380px' }}>
        ייתכן שיש בעיית חיבור לשרת. לא נותקת מהמערכת — אפשר לנסות שוב.
      </p>
      <p style={{ fontSize: '11px', color: 'var(--ds-muted)', margin: 0, direction: 'ltr' }}>{message}</p>
      <div style={{ display: 'flex', gap: '10px' }}>
        <button
          onClick={onRetry}
          style={{ background: 'var(--brand-primary)', color: 'white', border: 'none', borderRadius: '10px', padding: '8px 18px', fontSize: '14px', fontWeight: 700, cursor: 'pointer' }}
        >נסי שוב</button>
        <button
          onClick={onSignOut}
          style={{ background: 'white', color: 'var(--ds-text)', border: '1px solid var(--ds-border)', borderRadius: '10px', padding: '8px 18px', fontSize: '14px', cursor: 'pointer' }}
        >התנתקות</button>
      </div>
    </div>
  )
}

export default function App() {
  // useAuth is called unconditionally, ABOVE the demo gate, so the hook order never
  // changes between the gated and the open render. In the standalone demo build it
  // resolves against the stubbed client — no network either way.
  const { user, role, isLoading, unauthorizedError, roleError, retry, signOut } = useAuth()

  // Every open screen re-reads itself once a minute, and the moment the tab comes
  // back to the front. Called HERE, above every branch, so the hook order never
  // changes and so exactly one timer exists for the whole app.
  useAutoRefresh()

  // The public demo build (incontrol.ctrlplusf.com) opens on a password door.
  // Unlocking reloads rather than re-rendering: the visitor's chosen role is read
  // once per session by useAuth, so it has to be in place before the app mounts.
  if (DEMO_STANDALONE && !isUnlocked()) {
    return <DemoGate onUnlock={() => window.location.reload()} />
  }

  if (isLoading) return <LoadingScreen />
  if (roleError) return <AuthErrorScreen message={roleError} onRetry={retry} onSignOut={() => void signOut()} />
  if (!user) return <Login unauthorizedError={unauthorizedError} />

  // Employees get a dedicated, restricted dashboard. Everyone else (managers) keeps
  // the full app. RLS enforces the same boundary at the DB level (defense in depth).
  if (role === 'employee') {
    return (
      <>
        <ViewerRoleContext.Provider value="employee">
          <EmployeeDashboard userEmail={user.email ?? ''} onLogout={signOut} />
        </ViewerRoleContext.Provider>
        {DEMO_STANDALONE && <DemoRoleSwitcher />}
      </>
    )
  }

  return (
    <ProtectedRoute
      requiredRole="manager"
      user={user}
      role={role}
      userEmail={user.email ?? ''}
      onSignOut={signOut}
    >
      {/* The notes target lives ABOVE Layout: Layout itself has to read which
          supplier is in focus, because that decides whether the page is shifted
          to make room for the notes panel. */}
      <ViewerRoleContext.Provider value="manager">
        <NotesTargetProvider>
          <Layout userEmail={user.email ?? ''} onLogout={signOut} />
        </NotesTargetProvider>
      </ViewerRoleContext.Provider>
      {DEMO_STANDALONE && <DemoRoleSwitcher />}
    </ProtectedRoute>
  )
}
