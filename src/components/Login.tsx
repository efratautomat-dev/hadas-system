import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { brand } from '../brand.config'

interface Props {
  unauthorizedError?: boolean
}

export default function Login({ unauthorizedError = false }: Props) {
  const [email, setEmail]       = useState('')
  const [password, setPassword] = useState('')
  const [sent, setSent]         = useState(false)
  const [code, setCode]         = useState('')
  const [busy, setBusy]         = useState<'otp' | 'password' | 'code' | null>(null)
  const [error, setError]       = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim()) return

    // Enter belongs to whichever path the person is actually using. With a
    // password typed, that is signing in — not mailing a code they did not ask
    // for, and spending one of the day's few allowed mails doing it.
    if (password) return handlePasswordLogin()

    setBusy('otp')
    setError(null)

    // window.location.origin works for both prod (https://hadas-system.vercel.app)
    // and local dev (http://localhost:5173) without hardcoding.
    const { error: otpError } = await supabase.auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: { emailRedirectTo: window.location.origin },
    })

    setBusy(null)

    if (otpError) {
      setError('שגיאה בשליחת הקישור. אנא נסי שוב.')
      return
    }

    setSent(true)
  }

  // The emailed LINK cannot come back into the Android app: it opens in Chrome,
  // where the app's session does not live. Supabase sends a 6-digit code in the
  // same email (the template carries {{ .Token }}), and verifying it produces the
  // very same session JWT the link would have. Shown in the browser too — one
  // login screen is worth more than a platform branch, and it rescues anyone whose
  // link opened in the wrong browser profile.
  const handleCodeLogin = async () => {
    const token = code.replace(/\D/g, '')
    if (token.length < 6) return

    setBusy('code')
    setError(null)

    const { error: codeError } = await supabase.auth.verifyOtp({
      email: email.trim().toLowerCase(),
      token,
      type: 'email',
    })

    setBusy(null)

    if (codeError) {
      setError('הקוד שגוי או פג תוקף. אפשר לשלוח קוד חדש.')
      return
    }
    // success: onAuthStateChange picks up the session, exactly as after a link.
  }

  // DEV/testing: email + password sign-in (Supabase user created in the dev project).
  // On success the session is set and the app's auth listener proceeds exactly as
  // after a magic-link login (role is still resolved from allowed_users).
  const handlePasswordLogin = async () => {
    if (!email.trim() || !password) return

    setBusy('password')
    setError(null)

    const { error: pwError } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    })

    setBusy(null)

    if (pwError) {
      setError('אימייל או סיסמה שגויים.')
      return
    }
    // success: onAuthStateChange picks up the session — no navigation needed here.
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'var(--ds-tag-bg)',
        direction: 'rtl',
      }}
    >
      <div
        style={{
          background: 'white',
          borderRadius: '24px',
          boxShadow: '0 4px 24px rgba(0,0,0,0.08)',
          width: '100%',
          maxWidth: '400px',
          padding: '40px 32px',
        }}
      >
        {/* Logo */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '32px' }}>
          <div
            style={{
              width: '56px',
              height: '56px',
              borderRadius: '16px',
              background: 'linear-gradient(135deg, var(--brand-primary-dark), var(--ds-action))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: '14px',
              boxShadow: '0 4px 12px rgba(140,23,51,0.25)',
            }}
          >
            <img src={brand.logoPath} alt={brand.appName} style={{ width: '40px', height: '40px', objectFit: 'contain' }} />
          </div>
          <h1 style={{ fontSize: '24px', fontWeight: 900, color: 'var(--ds-text)', margin: 0 }}>{brand.appName}</h1>
          <p style={{ fontSize: '13px', color: 'var(--ds-muted)', marginTop: '4px', marginBottom: 0 }}>מערכת ניהול ספקים</p>
        </div>

        {/* Unauthorized error banner */}
        {unauthorizedError && !sent && (
          <div
            style={{
              background: 'var(--ds-active-bg)',
              color: 'var(--ds-action)',
              borderRadius: '12px',
              padding: '12px 16px',
              fontSize: '14px',
              textAlign: 'center',
              marginBottom: '16px',
              lineHeight: 1.5,
            }}
          >
            המייל לא מורשה לגשת למערכת. פנו למנהלת.
          </div>
        )}

        {sent ? (
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '44px', marginBottom: '16px' }}>📩</div>
            <h2 style={{ fontSize: '18px', fontWeight: 700, color: 'var(--ds-text)', marginBottom: '10px' }}>
              נשלח למייל!
            </h2>
            <p style={{ color: 'var(--ds-text-2)', fontSize: '14px', lineHeight: 1.7, margin: 0 }}>
              במייל יש קוד בן 6 ספרות.<br />הקלידי אותו כאן — הקישור שבמייל פותח דפדפן ולא את האפליקציה.
            </p>

            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleCodeLogin() }}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              aria-label="קוד מהמייל"
              style={{
                marginTop: '16px', width: '100%', padding: '13px', borderRadius: '12px',
                border: '1.5px solid var(--ds-border)', fontSize: '22px', fontWeight: 700,
                textAlign: 'center', letterSpacing: '0.3em', direction: 'ltr',
                fontFamily: 'inherit',
              }}
            />

            {error && (
              <p style={{ color: 'var(--ds-action)', fontSize: '13px', marginTop: '10px', marginBottom: 0 }}>{error}</p>
            )}

            <button
              onClick={() => void handleCodeLogin()}
              disabled={busy === 'code' || code.replace(/\D/g, '').length < 6}
              style={{
                marginTop: '12px', width: '100%', padding: '13px', borderRadius: '12px',
                border: 'none', background: 'var(--brand-primary)', color: 'white',
                fontSize: '15px', fontWeight: 700, fontFamily: 'inherit',
                opacity: busy === 'code' || code.replace(/\D/g, '').length < 6 ? 0.5 : 1,
              }}
            >
              {busy === 'code' ? 'בודק…' : 'כניסה'}
            </button>
            <button
              onClick={() => { setSent(false); setEmail(''); setCode(''); setError(null) }}
              style={{
                marginTop: '24px',
                background: 'none',
                border: 'none',
                color: 'var(--brand-primary-dark)',
                fontSize: '13px',
                textDecoration: 'underline',
                cursor: 'pointer',
              }}
            >
              שליחה מחדש
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <label
              htmlFor="email"
              style={{ display: 'block', fontSize: '14px', fontWeight: 500, color: 'var(--ds-text)', marginBottom: '6px' }}
            >
              כתובת מייל
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="your@email.com"
              required
              style={{
                width: '100%',
                borderRadius: '12px',
                border: '1.5px solid var(--ds-border)',
                padding: '10px 14px',
                fontSize: '14px',
                outline: 'none',
                boxSizing: 'border-box',
                transition: 'border-color 0.15s',
              }}
              onFocus={e => (e.currentTarget.style.borderColor = 'var(--brand-primary-dark)')}
              onBlur={e => (e.currentTarget.style.borderColor = 'var(--ds-border)')}
            />

            {/* The password is the PRIMARY way in, not a developer shortcut. The
                shop's tablets are signed in once at setup and keep the session, and
                the emailed code is the fallback for a device that was signed out —
                which also makes logging in independent of the mail quota. */}
            <label
              htmlFor="password"
              style={{ display: 'block', fontSize: '14px', fontWeight: 500, color: 'var(--ds-text)', margin: '16px 0 6px' }}
            >
              סיסמה
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete="current-password"
              style={{
                width: '100%',
                borderRadius: '12px',
                border: '1.5px solid var(--ds-border)',
                padding: '10px 14px',
                fontSize: '14px',
                outline: 'none',
                boxSizing: 'border-box',
                transition: 'border-color 0.15s',
              }}
              onFocus={e => (e.currentTarget.style.borderColor = 'var(--brand-primary-dark)')}
              onBlur={e => (e.currentTarget.style.borderColor = 'var(--ds-border)')}
            />

            {error && (
              <p style={{ color: 'var(--ds-action)', fontSize: '13px', marginTop: '8px', marginBottom: 0 }}>{error}</p>
            )}

            <button
              type="button"
              onClick={handlePasswordLogin}
              disabled={busy !== null || !email.trim() || !password}
              style={{
                width: '100%',
                marginTop: '16px',
                padding: '13px',
                borderRadius: '12px',
                border: 'none',
                background:
                  busy !== null || !email.trim() || !password
                    ? 'var(--ds-border)'
                    : 'linear-gradient(135deg, var(--brand-primary-dark), var(--ds-action))',
                color: 'white',
                fontSize: '15px',
                fontWeight: 700,
                minHeight: '48px',
                cursor: busy !== null || !email.trim() || !password ? 'not-allowed' : 'pointer',
              }}
            >
              {busy === 'password' ? 'מתחבר...' : 'כניסה'}
            </button>

            {/* divider */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '16px 0' }}>
              <div style={{ flex: 1, height: '1px', background: 'var(--ds-border)' }} />
              <span style={{ fontSize: '12px', color: 'var(--ds-muted)' }}>או</span>
              <div style={{ flex: 1, height: '1px', background: 'var(--ds-border)' }} />
            </div>

            <button
              type="submit"
              disabled={busy !== null || !email.trim()}
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: '12px',
                background: 'white',
                border: `1.5px solid ${busy !== null || !email.trim() ? 'var(--ds-border)' : 'var(--brand-primary-dark)'}`,
                color: busy !== null || !email.trim() ? 'var(--ds-muted)' : 'var(--brand-primary-dark)',
                fontSize: '14px',
                fontWeight: 700,
                minHeight: '44px',
                cursor: busy !== null || !email.trim() ? 'not-allowed' : 'pointer',
              }}
            >
              {busy === 'otp' ? 'שולח...' : 'שכחתי סיסמה — שלחו לי קוד למייל'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
