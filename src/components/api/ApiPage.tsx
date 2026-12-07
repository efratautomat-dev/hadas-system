import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Ban, Check, ChevronDown, ChevronLeft, Copy, Pencil, Play, Plus, RotateCcw } from 'lucide-react'
import { API_ERRORS, API_GROUPS, type ApiEndpoint, type ApiField, type ExampleCtx, type HttpMethod } from '../../lib/apiCatalog'
import { exampleCtx, PLACEHOLDER_CTX, runPlayground, type PlayResult } from '../../lib/apiPlayground'
import { DEMO_MODE } from '../../lib/demo'
import { copyText } from '../../lib/clipboard'
import ApiKeys from './ApiKeys'

// ── The API screen (her request 09.11) ──────────────────────────────────────
//
// Documentation for whoever connects another system — a POS, an order site, the
// bookkeeping software — written so that the owner can read it too: every route
// says in plain Hebrew when you would use it and where its result shows up.
// The contents live in src/lib/apiCatalog.ts; this file only lays them out.
//
// In the demo every route has "נסו עכשיו", which runs it against the demo's data
// through the same wire the screens use (src/lib/apiPlayground.ts).

const HEADER = 'X-Api-Key'
const BASE = DEMO_MODE || !import.meta.env.VITE_SUPABASE_URL
  ? 'https://your-system.supabase.co/functions/v1/hadas-api'
  : `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/hadas-api`

const METHOD_STYLE: Record<HttpMethod, { bg: string; fg: string; label: string }> = {
  GET:    { bg: 'var(--ds-tint-open)', fg: 'var(--ds-st-open)', label: 'קריאה' },
  POST:   { bg: 'var(--ds-tint-done-2)', fg: 'var(--ds-st-done)', label: 'הוספה' },
  PUT:    { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)', label: 'עדכון' },
  DELETE: { bg: 'var(--ds-tint-error-2)', fg: 'var(--ds-st-error)', label: 'מחיקה' },
}

const card = 'bg-white rounded-2xl border'
const cardStyle: CSSProperties = { borderColor: 'var(--ds-border)' }
const btn: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '44px', padding: '0 14px',
  fontSize: '13.5px', fontWeight: 700, borderRadius: '10px', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
  background: 'white', color: 'var(--ds-text)', border: '1px solid var(--ds-border)',
}

function MethodBadge({ m }: { m: HttpMethod }) {
  const s = METHOD_STYLE[m]
  return (
    <span className="rounded-md font-bold inline-flex items-center gap-1" style={{ background: s.bg, color: s.fg, fontSize: '11.5px', padding: '3px 8px', whiteSpace: 'nowrap' }}>
      <span dir="ltr" style={{ fontFamily: 'ui-monospace, monospace' }}>{m}</span> · {s.label}
    </span>
  )
}

function Code({ children, label }: { children: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="rounded-xl overflow-hidden" style={{ background: 'var(--ds-text)' }}>
      <div className="flex items-center" style={{ padding: '4px 6px 0 12px', direction: 'rtl' }}>
        {label && <span style={{ color: 'var(--ds-muted)', fontSize: '11.5px', fontWeight: 700 }}>{label}</span>}
        <button type="button" onClick={async () => setCopied(await copyText(children))}
          className="inline-flex items-center gap-1" aria-label="העתקה"
          style={{ marginInlineStart: 'auto', minHeight: '36px', padding: '0 10px', background: 'transparent', border: 'none', color: 'var(--ds-border)', fontSize: '12px', cursor: 'pointer', fontFamily: 'inherit' }}>
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}{copied ? 'הועתק' : 'העתקה'}
        </button>
      </div>
      <pre dir="ltr" style={{ margin: 0, padding: '4px 14px 12px', color: 'var(--ds-tag-bg)', fontSize: '12.5px', lineHeight: 1.6, overflowX: 'auto', textAlign: 'left', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{children}</pre>
    </div>
  )
}

function FieldList({ title, fields }: { title: string; fields: ApiField[] }) {
  const anySupplier = fields.some(f => f.required === 'supplier')
  return (
    <div>
      <p className="font-bold text-gray-700" style={{ fontSize: '13px', margin: '0 0 6px' }}>{title}</p>
      <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--ds-border)' }}>
        {fields.map((f, i) => (
          <div key={f.name} style={{ padding: '8px 12px', borderTop: i ? '1px solid var(--ds-row-line)' : 'none', background: f.required === 'supplier' ? 'var(--ds-th-bg)' : 'white' }}>
            <div className="flex flex-wrap items-center gap-2">
              <code dir="ltr" className="font-bold" style={{ fontSize: '13px', color: 'var(--ds-text)' }}>{f.name}</code>
              <span className="text-gray-400" style={{ fontSize: '12px' }}>{f.type}</span>
              {f.required === true && <span className="rounded-md font-bold" style={{ fontSize: '11px', padding: '1px 6px', background: 'var(--ds-cat-rose-bg)', color: 'var(--brand-primary)' }}>חובה</span>}
              {f.required === 'supplier' && <span className="rounded-md font-bold" style={{ fontSize: '11px', padding: '1px 6px', background: 'var(--ds-cat-indigo-bg)', color: 'var(--ds-cat-violet)' }}>אחד מהשלושה</span>}
            </div>
            <p className="text-gray-600" style={{ fontSize: '13px', margin: '2px 0 0', lineHeight: 1.55 }}>{f.desc}</p>
          </div>
        ))}
      </div>
      {anySupplier && <p className="text-gray-500" style={{ fontSize: '12px', margin: '4px 0 0' }}>הספק: שולחים אחד מ-supplierId / hp / supplierName — הראשון שנמצא קובע.</p>}
    </div>
  )
}

function urlFor(ep: ApiEndpoint, ctx: ExampleCtx, id?: string, query?: string) {
  const path = ep.path.replace('{id}', id ?? ep.exampleId?.(ctx) ?? '{id}')
  return `${BASE}${path}${query ? `?${query}` : ''}`
}

function curlFor(ep: ApiEndpoint, ctx: ExampleCtx) {
  const q = ep.exampleQuery?.(ctx)
  const lines = [`curl -X ${ep.method} "${urlFor(ep, ctx, undefined, q)}" \\`, `  -H "${HEADER}: hk_live_..."`]
  const body = ep.example?.(ctx)
  if (ep.method !== 'GET' && body) {
    lines[1] += ' \\'
    lines.push('  -H "Content-Type: application/json" \\', `  -d '${JSON.stringify(body, null, 2).replace(/\n/g, '\n  ')}'`)
  }
  return lines.join('\n')
}

function Playground({ ep, ctx }: { ep: ApiEndpoint; ctx: ExampleCtx }) {
  const hasId = ep.path.includes('{id}')
  const [id, setId] = useState(ep.exampleId?.(ctx) ?? '')
  const [query, setQuery] = useState(ep.exampleQuery?.(ctx) ?? '')
  const initial = JSON.stringify(ep.example?.(ctx) ?? {}, null, 2)
  const [body, setBody] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<PlayResult | null>(null)

  const send = async () => {
    let parsed: Record<string, unknown> = {}
    if (ep.method !== 'GET') {
      try { parsed = body.trim() ? JSON.parse(body) : {} } catch {
        setRes({ status: 400, body: { error: 'הגוף אינו JSON תקין — בדקו מרכאות ופסיקים' } }); return
      }
    }
    setBusy(true)
    setRes(await runPlayground(ep, id.trim(), query.trim(), parsed))
    setBusy(false)
  }

  const ok = res && res.status < 300
  const input: CSSProperties = { height: '44px', padding: '0 12px', border: '1px solid var(--ds-border)', borderRadius: '10px', fontSize: '13.5px', fontFamily: 'ui-monospace, monospace', width: '100%' }
  return (
    <div className="rounded-xl space-y-3" style={{ border: '1px dashed var(--brand-primary)', background: 'var(--ds-th-bg)', padding: '12px 14px' }}>
      <p className="font-bold" style={{ color: 'var(--brand-primary)', fontSize: '13.5px', margin: 0 }}>
        נסו עכשיו — על נתוני הדמו. מה שנשלח כאן נשמר, ואפשר לראות אותו מיד במסכים.
      </p>
      {hasId && (
        <label className="block">
          <span className="block text-gray-600 font-bold" style={{ fontSize: '12px', marginBottom: '3px' }}>מזהה הרשומה ({'{id}'})</span>
          <input dir="ltr" value={id} onChange={e => setId(e.target.value)} style={input} />
        </label>
      )}
      {ep.method === 'GET' && (
        <label className="block">
          <span className="block text-gray-600 font-bold" style={{ fontSize: '12px', marginBottom: '3px' }}>סינון (אחרי ה-?)</span>
          <input dir="ltr" value={query} onChange={e => setQuery(e.target.value)} style={input} placeholder={ep.query?.[0] ? `${ep.query[0].name}=...` : ''} />
        </label>
      )}
      {ep.method !== 'GET' && (
        <label className="block">
          <span className="block text-gray-600 font-bold" style={{ fontSize: '12px', marginBottom: '3px' }}>גוף הבקשה (JSON) — אפשר לשנות</span>
          <textarea dir="ltr" value={body} onChange={e => setBody(e.target.value)} rows={Math.min(10, Math.max(3, body.split('\n').length))}
            style={{ ...input, height: 'auto', padding: '10px 12px', lineHeight: 1.5, resize: 'vertical' }} />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={send} disabled={busy}
          style={{ ...btn, background: 'var(--brand-primary)', color: 'white', border: 'none', opacity: busy ? 0.6 : 1 }}>
          <Play className="w-4 h-4" /> {busy ? 'שולח…' : 'שליחה'}
        </button>
        <button type="button" style={btn} onClick={() => { setBody(initial); setId(ep.exampleId?.(ctx) ?? ''); setQuery(ep.exampleQuery?.(ctx) ?? ''); setRes(null) }}>
          <RotateCcw className="w-4 h-4" /> חזרה לדוגמה
        </button>
      </div>
      {res && (
        <div className="space-y-2">
          <p className="font-bold" style={{ fontSize: '13.5px', margin: 0, color: ok ? 'var(--ds-st-done)' : 'var(--ds-st-error)' }}>
            <span dir="ltr">{res.status}</span> · {API_ERRORS.find(e => e.code === String(res.status))?.title ?? ''}
            {ok && ep.seeIn && ep.method !== 'GET' && <span className="text-gray-600 font-normal"> — לבדיקה: פתחו את {ep.seeIn}</span>}
          </p>
          <Code label="התשובה">{JSON.stringify(res.body, null, 2)}</Code>
        </div>
      )}
    </div>
  )
}

function EndpointCard({ ep, ctx, open, onToggle }: { ep: ApiEndpoint; ctx: ExampleCtx; open: boolean; onToggle: () => void }) {
  return (
    <div className="rounded-xl border overflow-hidden" style={{ borderColor: open ? 'var(--brand-primary)' : 'var(--ds-border)', background: 'white' }}>
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="w-full flex flex-wrap items-center gap-x-3 gap-y-1 text-right"
        style={{ padding: '10px 14px', minHeight: '56px', background: open ? 'var(--ds-th-bg)' : 'white', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
        <MethodBadge m={ep.method} />
        <span className="font-bold text-gray-800" style={{ fontSize: '14.5px' }}>{ep.title}</span>
        <code dir="ltr" className="text-gray-500" style={{ fontSize: '12.5px', wordBreak: 'break-all' }}>{ep.path}</code>
        {!DEMO_MODE && !ep.live && <span className="ds-tag" style={{ fontSize: '11.5px', cursor: 'inherit' }}>עדיין לא פעיל</span>}
        <span className="text-gray-400" style={{ marginInlineStart: 'auto' }}>{open ? <ChevronDown className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}</span>
      </button>
      {open && (
        <div className="space-y-4" style={{ padding: '4px 16px 16px', borderTop: '1px solid var(--ds-active-bg)' }}>
          <p className="text-gray-700" style={{ fontSize: '14px', lineHeight: 1.7, margin: '10px 0 0' }}>{ep.explain}</p>
          {ep.seeIn && <p className="text-gray-500" style={{ fontSize: '13px', margin: 0 }}>איפה רואים את זה במערכת: <b className="text-gray-700">{ep.seeIn}</b></p>}
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
            <div className="space-y-4 min-w-0">
              {ep.query && <FieldList title="סינון (בכתובת, אחרי ?)" fields={ep.query} />}
              {ep.fields && ep.fields.length > 0 && <FieldList title="שדות בגוף הבקשה" fields={ep.fields} />}
              {!ep.query && !(ep.fields && ep.fields.length) && <p className="text-gray-500" style={{ fontSize: '13px', margin: 0 }}>אין שדות — מספיק המזהה בכתובת.</p>}
            </div>
            <div className="space-y-3 min-w-0">
              <Code label="דוגמה">{curlFor(ep, ctx)}</Code>
              <p className="text-gray-600" style={{ fontSize: '13px', margin: 0 }}>תשובה: <span dir="ltr" style={{ unicodeBidi: 'isolate' }}>{ep.response}</span></p>
            </div>
          </div>
          {DEMO_MODE && <Playground ep={ep} ctx={ctx} />}
        </div>
      )}
    </div>
  )
}

const BLOCKED_DELETE: ApiEndpoint = {
  id: 'blocked.delete', method: 'DELETE', path: '/v1/payments/{id}', title: 'ניסיון מחיקה',
  explain: '', exampleId: c => c.paymentId, response: '405',
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`api-${id}`} className="space-y-3" style={{ scrollMarginTop: '84px' }}>
      <h2 className="font-bold text-gray-800" style={{ fontSize: '18px', margin: 0 }}>{title}</h2>
      {children}
    </section>
  )
}

export default function ApiPage() {
  const ctx = useMemo(() => (DEMO_MODE ? exampleCtx() : PLACEHOLDER_CTX), [])
  const [open, setOpen] = useState<string | null>(null)
  const toggle = (id: string) => setOpen(o => (o === id ? null : id))
  const jump = (id: string) => document.getElementById(`api-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  const index = [
    { id: 'start', label: 'איך מתחברים' },
    { id: 'keys', label: 'מפתחות' },
    ...API_GROUPS.map(g => ({ id: g.id, label: g.title })),
    { id: 'errors', label: 'תשובות ושגיאות' },
    { id: 'rules', label: 'כללים' },
  ]

  return (
    <div className="space-y-6" dir="rtl" style={{ maxWidth: '1100px' }}>
      {/* ── What this is ── */}
      <div className={card} style={{ ...cardStyle, padding: '20px' }}>
        <h1 style={{ fontSize: 'var(--ds-fs-page)', fontWeight: 700, color: 'var(--ds-text)', lineHeight: 1.25, margin: '0 0 8px' }}>API — חיבור מערכות אחרות</h1>
        <p className="text-gray-600" style={{ fontSize: '14.5px', lineHeight: 1.75, margin: 0 }}>
          ה-API הוא הדרך של מערכת אחרת — קופה, אתר הזמנות, תוכנת הנהלת חשבונות — להוסיף ולעדכן נתונים כאן ישירות, בלי שמישהו יקליד אותם.
          הזמנה שנוספת דרך ה-API נראית בדיוק כמו הזמנה שהוקלדה בחנות, ותשלום שנרשם דרכו מעדכן את הכרטסת של הספק מיד.
          העמוד הזה מיועד למי שמחבר את המערכת, אבל כתוב כך שגם אתן תוכלו להבין מה כל חיבור עושה.
        </p>
        <div className="grid gap-3" style={{ marginTop: '16px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))' }}>
          {[
            { Icon: Plus, title: 'הוספה', text: 'ספקים, הזמנות, תשלומים, חשבוניות, תעודות, חזרות והערות.', bg: 'var(--ds-tint-done)', fg: 'var(--ds-st-done)' },
            { Icon: Pencil, title: 'עדכון', text: 'תיקון פרטים, סימון שהזמנה הגיעה, ביטול הזמנה או תשלום.', bg: 'var(--ds-tint-wait)', fg: 'var(--ds-st-wait)' },
            { Icon: Ban, title: 'מחיקה — חסומה', text: 'אי אפשר למחוק שום דבר דרך ה-API. מה שלא רלוונטי מבטלים, והוא נשאר בהיסטוריה.', bg: 'var(--ds-tint-error)', fg: 'var(--ds-st-error)' },
          ].map(t => (
            <div key={t.title} className="rounded-xl" style={{ background: t.bg, padding: '12px 14px' }}>
              <p className="font-bold inline-flex items-center gap-1.5" style={{ color: t.fg, fontSize: '14.5px', margin: '0 0 4px' }}><t.Icon className="w-4 h-4" />{t.title}</p>
              <p style={{ color: 'var(--ds-text)', fontSize: '13px', margin: 0, lineHeight: 1.6 }}>{t.text}</p>
            </div>
          ))}
        </div>
      </div>

      {!DEMO_MODE && (
        <p className={card} style={{ ...cardStyle, padding: '14px 20px', margin: 0, fontSize: '14px', lineHeight: 1.7, color: 'var(--ds-text)' }}>
          <b>פעיל עכשיו:</b> חיפוש ספק והוספת הזמנה. שאר הפעולות מסומנות "עדיין לא פעיל" ומחזירות 404.
        </p>
      )}

      {/* ── Index ── */}
      <nav aria-label="תוכן העמוד" className="flex flex-wrap gap-2">
        {index.map(i => (
          <button key={i.id} type="button" onClick={() => jump(i.id)} className="rounded-full font-bold"
            style={{ minHeight: '40px', padding: '0 14px', fontSize: '13px', border: '1px solid var(--ds-border)', background: 'white', color: 'var(--ds-text-2)', cursor: 'pointer', fontFamily: 'inherit' }}>
            {i.label}
          </button>
        ))}
      </nav>

      <Section id="start" title="איך מתחברים — שלושה צעדים">
        <div className={card} style={{ ...cardStyle, padding: '16px 20px' }}>
          <ol className="space-y-3" style={{ margin: 0, paddingInlineStart: '20px', fontSize: '14px', lineHeight: 1.7, color: 'var(--ds-text)' }}>
            <li><b>יוצרים מפתח</b> בחלק "מפתחות גישה" למטה — מפתח נפרד לכל מערכת, עם הרשאות רק למה שהיא צריכה.</li>
            <li><b>שולחים את המפתח בכל בקשה</b> בכותרת <code dir="ltr">{HEADER}</code>. בלי מפתח, או עם מפתח שבוטל — התשובה 401.</li>
            <li><b>כתובת הבסיס</b> של כל הבקשות{DEMO_MODE ? ' (בדמו — כתובת לדוגמה; הכתובת האמיתית מופיעה כאן במערכת שלכם)' : ''}:</li>
          </ol>
          <div style={{ marginTop: '10px' }}><Code>{BASE}</Code></div>
          <p className="text-gray-500" style={{ fontSize: '13px', margin: '10px 0 0', lineHeight: 1.6 }}>
            הנתונים נשלחים ומתקבלים כ-JSON. תאריכים בפורמט <code dir="ltr">YYYY-MM-DD</code>, סכומים בשקלים כמספר (<code dir="ltr">1250.50</code>).
          </p>
        </div>
      </Section>

      <Section id="keys" title="מפתחות גישה">
        <ApiKeys />
      </Section>

      {API_GROUPS.map(g => (
        <Section key={g.id} id={g.id} title={g.title}>
          <p className="text-gray-600" style={{ fontSize: '14px', lineHeight: 1.7, margin: 0 }}>{g.intro}</p>
          <div className="space-y-2">
            {g.endpoints.map(ep => <EndpointCard key={ep.id} ep={ep} ctx={ctx} open={open === ep.id} onToggle={() => toggle(ep.id)} />)}
          </div>
        </Section>
      ))}

      <Section id="errors" title="תשובות ושגיאות">
        <div className={`${card} overflow-hidden`} style={cardStyle}>
          {API_ERRORS.map((e, i) => (
            <div key={e.code} className="flex gap-3" style={{ padding: '10px 16px', borderTop: i ? '1px solid var(--ds-row-line)' : 'none' }}>
              <code dir="ltr" className="font-bold" style={{ fontSize: '14px', minWidth: '40px', color: Number(e.code) < 300 ? 'var(--ds-st-done)' : Number(e.code) < 500 ? 'var(--ds-st-wait)' : 'var(--ds-st-error)' }}>{e.code}</code>
              <div>
                <p className="font-bold text-gray-800" style={{ fontSize: '14px', margin: 0 }}>{e.title}</p>
                <p className="text-gray-600" style={{ fontSize: '13px', margin: '1px 0 0' }}>{e.when}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="text-gray-500" style={{ fontSize: '13px', margin: 0 }}>שגיאה תמיד חוזרת בצורה <code dir="ltr">{'{ "error": "..." }'}</code>, ובשגיאת שדה גם <code dir="ltr">field</code> — שם השדה הבעייתי.</p>
      </Section>

      <Section id="rules" title="כללים חשובים">
        <div className={card} style={{ ...cardStyle, padding: '16px 20px' }}>
          <ul className="space-y-2" style={{ margin: 0, paddingInlineStart: '20px', fontSize: '14px', lineHeight: 1.7, color: 'var(--ds-text)' }}>
            <li><b>אין מחיקה.</b> כל בקשת DELETE נדחית, לכל מפתח. ספק — משביתים (active: false), הזמנה ותשלום — מבטלים. הכל נשאר בהיסטוריה.</li>
            <li><b>עדכון משנה רק את מה ששולחים.</b> שדה שלא נשלח נשאר כמו שהוא.</li>
            <li><b>סכומים.</b> amount הוא תמיד הסכום כולל מע"מ, בשקלים ואגורות. חשבונית זיכוי נשלחת עם type: "credit" ועם סכום חיובי — המערכת רושמת אותה כזיכוי. אם לא שולחים לפני מע"מ ומע"מ, המערכת מחשבת לפי תאריך החשבונית (18% מ-1.1.2025, 17% לפני).</li>
            <li><b>כפילויות.</b> ספק עם אותו ח.פ או תשלום זהה (אותו ספק, סכום ותאריך ירידה) לא נרשמים פעמיים — מוחזר 409 עם הקיים. אם בקשה נקטעה באמצע, אפשר לשלוח אותה שוב בלי חשש לתשלום כפול.</li>
            <li><b>תאריכים</b> תמיד <code dir="ltr">YYYY-MM-DD</code> (למשל <code dir="ltr">2026-11-09</code>).</li>
            <li><b>שום דבר לא מתחבר לבד.</b> תעודה שנקלטת לא מוצמדת אוטומטית לחשבונית או להזמנה — המערכת מציעה, ואדם בחנות מאשר.</li>
            <li><b>מעקב.</b> כל פעולה נרשמת ב"לוגי מערכת" עם שם המפתח שביצע אותה.</li>
            <li><b>קצב.</b> עד 60 בקשות בדקה לכל מפתח.</li>
          </ul>
          {DEMO_MODE && (
            <div style={{ marginTop: '14px' }}>
              <p className="font-bold text-gray-700" style={{ fontSize: '13.5px', margin: '0 0 6px' }}>נסו בעצמכן: בקשת מחיקה</p>
              <Playground ep={BLOCKED_DELETE} ctx={ctx} />
            </div>
          )}
        </div>
      </Section>
    </div>
  )
}
