import { useEffect, useState, type CSSProperties } from 'react'
import { Check, Copy, KeyRound, Plus, ShieldOff } from 'lucide-react'
import { API_SCOPES } from '../../lib/apiCatalog'
import { api } from '../../lib/api'
import { DEMO_MODE } from '../../lib/demo'
import { copyText } from '../../lib/clipboard'
import { todayIso } from '../../lib/clock'
import { isoToDisplay } from '../../lib/dates'

// ── Integration keys ─────────────────────────────────────────────────────────
//
// One key per connected system, named after it, with only the areas it needs.
// That answers the three reasons the shared x-hadas-key was retired (spec/10
// §"JWT only"): every action is attributable to a named caller, one caller can
// be cut off without touching the others, and no key holds more than its job.
//
// A key is shown ONCE, when it is made; the system keeps only its fingerprint.
// A revoked key stays listed as "בוטל" — nothing is deleted.
//
// Production: the keys live on the server (hadas-api/v1.ts), and only the areas
// the server serves today can be chosen. Demo: sessionStorage, every area.

type Access = 'read' | 'write'
interface ApiKey {
  id: string
  name: string
  prefix: string
  scopes: Record<string, Access[]>
  createdAt: string
  revokedAt: string | null
}

interface ServerKey { id: string; name: string; prefix: string; scopes: string[]; created_at: string; revoked_at: string | null }
const fromServer = (k: ServerKey): ApiKey => {
  const scopes: Record<string, Access[]> = {}
  for (const s of k.scopes) { const [area, a] = s.split(':'); (scopes[area] ??= []).push(a as Access) }
  return { id: k.id, name: k.name, prefix: k.prefix, scopes, createdAt: k.created_at, revokedAt: k.revoked_at }
}
const fetchKeys = async () => ((await api.get('/api-keys')) as ServerKey[]).map(fromServer)
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

const STORE = 'hadas.demo.apiKeys'
const load = (): ApiKey[] => {
  try { const v = JSON.parse(sessionStorage.getItem(STORE) ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
}
const save = (keys: ApiKey[]) => { try { sessionStorage.setItem(STORE, JSON.stringify(keys)) } catch { /* storage blocked */ } }

function newSecret(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return 'hk_live_' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

const btn: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: '0 16px',
  fontSize: '14px', fontWeight: 700, borderRadius: '10px', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
}
const primary: CSSProperties = { ...btn, background: 'var(--brand-primary)', color: 'white', border: 'none' }
const secondary: CSSProperties = { ...btn, background: 'white', color: 'var(--ds-text)', border: '1px solid var(--ds-border)' }

export default function ApiKeys() {
  const [keys, setKeys] = useState<ApiKey[]>(() => (DEMO_MODE ? load() : []))
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<Record<string, Access[]>>({})
  const [shown, setShown] = useState<{ name: string; secret: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    if (!DEMO_MODE) fetchKeys().then(setKeys, e => setErr(errText(e)))
  }, [])

  const commit = (next: ApiKey[]) => { setKeys(next); save(next) }

  const toggle = (scope: string, a: Access) => setScopes(prev => {
    const cur = new Set(prev[scope] ?? [])
    if (cur.has(a)) cur.delete(a); else cur.add(a)
    // Writing without reading is allowed but rarely meant: a system that adds an
    // order usually needs to find the supplier first. Left to her, said in the hint.
    return { ...prev, [scope]: [...cur] }
  })

  const create = async () => {
    const n = name.trim()
    if (!n) { setErr('צריך לתת למפתח שם — לפי המערכת שתשתמש בו'); return }
    const clean = Object.fromEntries(Object.entries(scopes).filter(([, v]) => v.length > 0))
    if (Object.keys(clean).length === 0) { setErr('צריך לבחור לפחות תחום אחד'); return }
    let secret = newSecret()
    if (DEMO_MODE) {
      commit([{ id: `key_${Date.now()}`, name: n, prefix: secret.slice(0, 12), scopes: clean, createdAt: todayIso(), revokedAt: null }, ...keys])
    } else {
      setBusy(true)
      try {
        const r = await api.post('/api-keys', { name: n, scopes: Object.entries(clean).flatMap(([s, v]) => v.map(a => `${s}:${a}`)) }) as { key: ServerKey; secret: string }
        secret = r.secret
        setKeys(prev => [fromServer(r.key), ...prev])
      } catch (e) { setErr(errText(e)); return } finally { setBusy(false) }
    }
    setShown({ name: n, secret })
    setCreating(false); setName(''); setScopes({}); setErr(''); setCopied(false)
  }

  const revoke = async (id: string) => {
    if (DEMO_MODE) commit(keys.map(k => (k.id === id ? { ...k, revokedAt: todayIso() } : k)))
    else {
      setBusy(true); setErr('')
      try { await api.put(`/api-keys/${id}/revoke`, {}); setKeys(await fetchKeys()) }
      catch (e) { setErr(errText(e)); return } finally { setBusy(false) }
    }
    setConfirmRevoke(null)
  }

  const summary = (k: ApiKey) => API_SCOPES
    .filter(s => k.scopes[s.id]?.length)
    .map(s => `${s.label} (${k.scopes[s.id].includes('write') ? (k.scopes[s.id].includes('read') ? 'קריאה + הוספה ועדכון' : 'הוספה ועדכון') : 'קריאה'})`)
    .join(' · ')

  return (
    <div className="bg-white rounded-2xl border" style={{ borderColor: 'var(--ds-border)' }}>
      <div className="flex flex-wrap items-center gap-3 px-5 py-4 border-b" style={{ borderColor: 'var(--ds-border)' }}>
        <KeyRound className="w-5 h-5" style={{ color: 'var(--brand-primary)' }} />
        <span className="font-bold text-gray-700" style={{ fontSize: '14.5px' }}>
          {keys.filter(k => !k.revokedAt).length ? `${keys.filter(k => !k.revokedAt).length} מפתחות פעילים` : 'אין מפתחות פעילים'}
        </span>
        {!creating && (
          <button type="button" style={{ ...primary, marginInlineStart: 'auto' }}
            onClick={() => { setErr(''); setCreating(true) }}>
            <Plus className="w-4 h-4" /> מפתח חדש
          </button>
        )}
      </div>

      <div style={{ padding: '16px 20px' }} className="space-y-4">
        <p className="text-gray-600" style={{ fontSize: '14px', lineHeight: 1.7, margin: 0 }}>
          לכל מערכת שמתחברת — מפתח משלה, עם שם ועם הרשאות רק למה שהיא צריכה. כל פעולה שנעשית עם מפתח נרשמת ב"לוגי מערכת" עם שם המפתח.
          מפתח שלא צריך יותר — מבטלים, והמערכת שהשתמשה בו מפסיקה לעבוד מיד.
        </p>

        {shown && (
          <div className="rounded-xl" style={{ border: '2px solid var(--ds-st-done-dot)', background: 'var(--ds-tint-done)', padding: '14px 16px' }}>
            <p className="font-bold" style={{ color: 'var(--ds-st-done)', fontSize: '14.5px', margin: '0 0 4px' }}>המפתח "{shown.name}" נוצר</p>
            <p style={{ color: 'var(--ds-st-done)', fontSize: '13.5px', margin: '0 0 10px' }}>
              זו הפעם היחידה שהמפתח מוצג במלואו. העתיקו אותו עכשיו ומסרו אותו רק למי שמחבר את המערכת.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code dir="ltr" className="rounded-lg" style={{ background: 'white', border: '1px solid var(--ds-tint-done-line)', padding: '10px 12px', fontSize: '13px', wordBreak: 'break-all', flex: '1 1 260px' }}>
                {shown.secret}
              </code>
              <button type="button" style={secondary} onClick={async () => setCopied(await copyText(shown.secret))}>
                {copied ? <><Check className="w-4 h-4" /> הועתק</> : <><Copy className="w-4 h-4" /> העתקה</>}
              </button>
              <button type="button" style={secondary} onClick={() => setShown(null)}>שמרתי, אפשר לסגור</button>
            </div>
          </div>
        )}

        {creating && (
          <div className="rounded-xl space-y-3" style={{ border: '1px solid var(--ds-border)', background: 'var(--ds-th-bg)', padding: '14px 16px' }}>
            <label className="block">
              <span className="block font-bold text-gray-700" style={{ fontSize: '13px', marginBottom: '4px' }}>שם המפתח</span>
              <input
                value={name} onChange={e => setName(e.target.value)} placeholder='למשל "קופה" או "אתר הזמנות"'
                className="w-full rounded-xl"
                style={{ height: '44px', padding: '0 12px', border: '1px solid var(--ds-border)', fontSize: '14px', fontFamily: 'inherit', maxWidth: '360px' }}
              />
            </label>
            <div>
              <span className="block font-bold text-gray-700" style={{ fontSize: '13px', marginBottom: '6px' }}>מה המפתח רשאי לעשות</span>
              <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--ds-border)', background: 'white', maxWidth: '480px' }}>
                {API_SCOPES.filter(s => DEMO_MODE || s.live).map((s, i) => (
                  <div key={s.id} className="flex items-center gap-2" style={{ padding: '4px 12px', borderTop: i ? '1px solid var(--ds-row-line)' : 'none' }}>
                    <span className="text-gray-800 font-semibold" style={{ fontSize: '14px', flex: 1 }}>{s.label}</span>
                    {(['read', 'write'] as const).filter(a => DEMO_MODE || a === s.live).map(a => {
                      const on = scopes[s.id]?.includes(a) ?? false
                      return (
                        <button key={a} type="button" aria-pressed={on} onClick={() => toggle(s.id, a)}
                          className="inline-flex items-center gap-1.5 rounded-lg"
                          style={{ minHeight: '40px', padding: '0 10px', fontSize: '13px', fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
                            border: `1px solid ${on ? 'var(--brand-primary)' : 'var(--ds-border)'}`, background: on ? 'var(--brand-active-bg)' : 'white', color: on ? 'var(--brand-primary)' : 'var(--ds-text-2)' }}>
                          {on && <Check className="w-3.5 h-3.5" />}{a === 'read' ? 'קריאה' : 'הוספה ועדכון'}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
              <p className="text-gray-500" style={{ fontSize: '12.5px', margin: '6px 0 0' }}>
                מחיקה לא מופיעה כאן כי היא לא אפשרית לאף מפתח. מערכת שמוסיפה הזמנות צריכה בדרך כלל גם "קריאה" של ספקים, כדי למצוא את הספק.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" style={primary} disabled={busy} onClick={create}>יצירת המפתח</button>
              <button type="button" style={secondary} onClick={() => { setCreating(false); setErr('') }}>ביטול</button>
            </div>
          </div>
        )}

        {err && <p style={{ color: 'var(--ds-st-error)', fontSize: '13.5px', margin: 0 }}>{err}</p>}

        {keys.length === 0 && !creating && !err && (
          <p className="text-center text-gray-400" style={{ fontSize: '14px', padding: '12px 0', margin: 0 }}>עדיין אין מפתחות. מפתח נוצר כשמחברים מערכת ראשונה.</p>
        )}

        {keys.map(k => (
          <div key={k.id} className="rounded-xl flex flex-wrap items-center gap-x-4 gap-y-2"
            style={{ border: '1px solid var(--ds-border)', padding: '10px 14px', opacity: k.revokedAt ? 0.6 : 1 }}>
            <div style={{ flex: '1 1 240px', minWidth: 0 }}>
              <p className="font-bold text-gray-800" style={{ fontSize: '14.5px', margin: 0 }}>
                {k.name}
                {k.revokedAt && <span className="rounded-md" style={{ fontSize: '11px', padding: '2px 6px', background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)', marginInlineStart: '8px' }}>בוטל {isoToDisplay(k.revokedAt)}</span>}
              </p>
              <p className="text-gray-500" style={{ fontSize: '12.5px', margin: '2px 0 0' }}>
                <code dir="ltr">{k.prefix}…</code> · נוצר {isoToDisplay(k.createdAt)}
              </p>
              <p className="text-gray-600" style={{ fontSize: '12.5px', margin: '2px 0 0' }}>{summary(k)}</p>
            </div>
            {!k.revokedAt && (confirmRevoke === k.id ? (
              <div className="flex flex-wrap items-center gap-2">
                <span style={{ fontSize: '13px', color: 'var(--ds-st-error)' }}>המערכת "{k.name}" תפסיק לעבוד מיד.</span>
                <button type="button" style={{ ...btn, background: 'var(--ds-st-error)', color: 'white', border: 'none' }} disabled={busy} onClick={() => revoke(k.id)}>כן, לבטל</button>
                <button type="button" style={secondary} onClick={() => setConfirmRevoke(null)}>לא</button>
              </div>
            ) : (
              <button type="button" style={secondary} onClick={() => setConfirmRevoke(k.id)}>
                <ShieldOff className="w-4 h-4" /> ביטול המפתח
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
