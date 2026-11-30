import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, Search, CheckCircle2, XCircle, Copy, Check, X, ChevronDown, Mail, Camera, PenLine, Clock, Braces } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { copyText } from '../lib/clipboard'

// ── מסך הלוגים — הגרסה הקריאה ────────────────────────────────────────────────
//
// DEMO ONLY for now (switched in Layout.renderPage, the same way renderHome
// swaps the home screen). The production screen stays SystemLogs.
//
// The point of this screen: every line answers, in her words, WHAT happened
// (the action), to WHICH kind of document, HOW it came in, WHEN, and whether it
// PASSED. A failed line carries the error and one button that puts everything a
// developer needs on the clipboard — so she pastes it, instead of describing it.
//
// It reads the same `system_logs` rows the old screen reads. The friendly fields
// live in `context` (action / doc_type / intake / ok / error / supplier); a row
// without them still renders, from `message` and `level`.

type Intake = 'email' | 'camera' | 'manual' | 'api' | 'system'

interface RawLog {
  id: number
  timestamp: string
  source: string
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
  context: Record<string, unknown> | null
  message_id: string | null
}

interface Entry {
  id: number
  when: Date
  action: string
  docType: string
  intake: Intake
  supplier: string
  ok: boolean
  error: string
  raw: RawLog
}

const INTAKE: Record<Intake, { label: string; Icon: React.ComponentType<{ style?: React.CSSProperties }> }> = {
  email:  { label: 'מייל',        Icon: Mail },
  camera: { label: 'צילום במצלמה', Icon: Camera },
  manual: { label: 'הקלדה ידנית', Icon: PenLine },
  // NEW-03 (30.11): an API call was filed under "אוטומטי" with a clock — read
  // as "not logged as API at all".
  api:    { label: 'API',         Icon: Braces },
  system: { label: 'אוטומטי',     Icon: Clock },
}

/** How many log rows the screen reads — the newest ones. */
const ACTIVITY_LOG_LIMIT = 500

const str = (v: unknown) => (typeof v === 'string' ? v : '')

function toEntry(r: RawLog): Entry {
  const c = r.context ?? {}
  const intake = str(c.intake) as Intake
  return {
    id: r.id,
    when: new Date(r.timestamp),
    action: str(c.action) || r.message,
    docType: str(c.doc_type) || '—',
    intake: intake in INTAKE ? intake : r.source === 'api' ? 'api' : 'system',
    supplier: str(c.supplier),
    ok: typeof c.ok === 'boolean' ? c.ok : r.level !== 'error',
    error: str(c.error) || (r.level === 'error' ? r.message : ''),
    raw: r,
  }
}

const fmtTime = (d: Date) => d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })
const fmtDay  = (d: Date) => d.toLocaleDateString('he-IL', { weekday: 'long', day: '2-digit', month: '2-digit', year: '2-digit' })

// What lands on the clipboard: everything needed to find the failure, in one
// block that reads sensibly when pasted into a chat.
function errorReport(e: Entry): string {
  const lines = [
    `שגיאה במערכת — ${e.when.toLocaleString('he-IL')}`,
    `פעולה: ${e.action}`,
    `סוג מסמך: ${e.docType}`,
    `מקור כניסה: ${INTAKE[e.intake].label}`,
    e.supplier ? `ספק: ${e.supplier}` : '',
    `שגיאה: ${e.error}`,
    '',
    `source: ${e.raw.source}`,
    e.raw.message_id ? `message_id: ${e.raw.message_id}` : '',
    `log id: ${e.raw.id}`,
    e.raw.context ? `context: ${JSON.stringify(e.raw.context)}` : '',
  ]
  return lines.filter((l, i) => l !== '' || i === 6).join('\n')
}

function CopyErrorButton({ entry }: { entry: Entry }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const run = async (ev: React.MouseEvent) => {
    ev.stopPropagation()
    const ok = await copyText(errorReport(entry))
    setState(ok ? 'done' : 'failed')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), 2000)
  }

  const Icon = state === 'done' ? Check : state === 'failed' ? X : Copy
  const label = state === 'done' ? 'הועתק' : state === 'failed' ? 'לא הועתק' : 'העתקת השגיאה'
  return (
    <button
      type="button"
      onClick={run}
      className="inline-flex items-center gap-1.5 rounded-lg"
      style={{
        padding: '6px 12px', fontSize: '13px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
        border: '1px solid ' + (state === 'done' ? 'var(--ds-tint-done-line)' : 'var(--ds-tint-error-line)'),
        background: state === 'done' ? 'var(--ds-tint-done)' : 'var(--ds-tint-error)',
        color: state === 'done' ? 'var(--ds-st-done)' : 'var(--ds-st-error)',
      }}
    >
      <Icon style={{ width: 14, height: 14 }} />
      {label}
    </button>
  )
}

type Filter = 'all' | 'failed' | 'ok'

export default function ActivityLog() {
  const [rows, setRows]       = useState<RawLog[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)
  const [filter, setFilter]   = useState<Filter>('all')
  const [docType, setDocType] = useState('')
  const [search, setSearch]   = useState('')
  const [open, setOpen]       = useState<number | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    // Newest first and capped, IN THE QUERY. With no order and no limit,
    // PostgREST returned whichever 1000 rows Postgres reached first, so once the
    // table passed 1000 rows the newest — the ones anybody opens this screen
    // for — were the ones missing. Sorting afterwards could not bring them back.
    const { data, error: err } = await supabase
      .from('system_logs').select('*')
      .order('timestamp', { ascending: false })
      .limit(ACTIVITY_LOG_LIMIT)
    if (err) setError(err.message)
    setRows((data ?? []) as RawLog[])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const entries = useMemo(
    () => rows.map(toEntry).sort((a, b) => b.when.getTime() - a.when.getTime()),
    [rows],
  )
  const docTypes = useMemo(() => [...new Set(entries.map(e => e.docType).filter(t => t !== '—'))].sort(), [entries])

  const failedCount = entries.filter(e => !e.ok).length
  const okCount = entries.length - failedCount

  const shown = entries.filter(e => {
    if (filter === 'failed' && e.ok) return false
    if (filter === 'ok' && !e.ok) return false
    if (docType && e.docType !== docType) return false
    const q = search.trim()
    if (q && ![e.action, e.supplier, e.error, e.docType].some(s => s.includes(q))) return false
    return true
  })

  // Group by day, newest first — she reads it as "what happened today".
  const days: { key: string; label: string; items: Entry[] }[] = []
  for (const e of shown) {
    const key = e.when.toDateString()
    let g = days.find(d => d.key === key)
    if (!g) { g = { key, label: fmtDay(e.when), items: [] }; days.push(g) }
    g.items.push(e)
  }

  const chip = (id: Filter, label: string, count: number, tint: string) => (
    <button
      type="button"
      onClick={() => setFilter(id)}
      className="inline-flex items-center gap-2 rounded-full"
      style={{
        padding: '7px 14px', fontSize: '14px', fontWeight: 700, cursor: 'pointer',
        border: '1px solid ' + (filter === id ? tint : 'var(--ds-border)'),
        background: filter === id ? tint : 'white',
        color: filter === id ? 'white' : 'var(--ds-text)',
      }}
    >
      {label}
      <span style={{ fontSize: '12px', opacity: 0.85 }}>{count}</span>
    </button>
  )

  return (
    <div className="space-y-5" dir="rtl">
      {/* Summary */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
        <div className="bg-white rounded-2xl border p-4" style={{ borderColor: 'var(--ds-border)' }}>
          <div style={{ fontSize: '13px', color: 'var(--ds-text-2)' }}>פעולות שנרשמו</div>
          <div style={{ fontSize: '28px', fontWeight: 800, color: 'var(--ds-text)' }}>{entries.length}</div>
        </div>
        <div className="bg-white rounded-2xl border p-4" style={{ borderColor: 'var(--ds-border)' }}>
          <div style={{ fontSize: '13px', color: 'var(--ds-text-2)' }}>עברו בהצלחה</div>
          <div style={{ fontSize: '28px', fontWeight: 800, color: 'var(--ds-st-done)' }}>{okCount}</div>
        </div>
        <div className="rounded-2xl border p-4" style={{ borderColor: failedCount ? 'var(--ds-tint-error-line)' : 'var(--ds-border)', background: failedCount ? 'var(--ds-tint-error)' : 'white' }}>
          <div style={{ fontSize: '13px', color: 'var(--ds-text-2)' }}>נכשלו</div>
          <div style={{ fontSize: '28px', fontWeight: 800, color: failedCount ? 'var(--ds-st-error)' : 'var(--ds-text)' }}>{failedCount}</div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {chip('all', 'הכול', entries.length, 'var(--ds-tag-text)')}
        {chip('failed', 'נכשלו', failedCount, 'var(--ds-st-error)')}
        {chip('ok', 'עברו', okCount, 'var(--ds-st-done)')}
        <select
          value={docType}
          onChange={e => setDocType(e.target.value)}
          className="rounded-lg border text-sm"
          style={{ borderColor: 'var(--ds-border)', padding: '7px 10px', background: 'white' }}
          aria-label="סוג מסמך"
        >
          <option value="">כל סוגי המסמכים</option>
          {docTypes.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <div className="flex items-center gap-2 rounded-lg border bg-white" style={{ borderColor: 'var(--ds-border)', padding: '7px 10px', flex: '1 1 200px', minWidth: 0 }}>
          <Search style={{ width: 16, height: 16, color: 'var(--ds-muted)', flexShrink: 0 }} />
          <input
            id="activity-log-search"
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="חיפוש לפי ספק, פעולה או שגיאה"
            className="bg-transparent outline-none text-sm"
            style={{ flex: 1, minWidth: 0 }}
          />
        </div>
        <button
          type="button"
          onClick={() => load()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg text-sm font-semibold"
          style={{ padding: '8px 14px', background: 'var(--brand-primary)', color: 'white', border: 'none', cursor: loading ? 'wait' : 'pointer' }}
        >
          <RefreshCw style={{ width: 16, height: 16 }} className={loading ? 'animate-spin' : ''} />
          רענון
        </button>
      </div>

      {error && (
        <div className="rounded-xl p-3 text-sm" style={{ background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' }}>
          הלוגים לא נטענו: {error}
        </div>
      )}

      {/* List */}
      {loading && entries.length === 0 ? (
        <div className="py-16 text-center text-gray-400">טוען...</div>
      ) : days.length === 0 ? (
        <div className="py-16 text-center text-gray-400">אין פעולות שמתאימות לסינון</div>
      ) : days.map(day => (
        <section key={day.key} className="space-y-2">
          <h3 style={{ fontSize: '14px', fontWeight: 700, color: 'var(--ds-text-2)' }}>{day.label}</h3>
          <div className="bg-white rounded-2xl border overflow-hidden" style={{ borderColor: 'var(--ds-border)' }}>
            {day.items.map((e, i) => {
              const In = INTAKE[e.intake]
              const isOpen = open === e.id
              return (
                <div key={e.id} style={{ borderTop: i ? '1px solid var(--ds-row-line)' : 'none', borderInlineStart: '4px solid ' + (e.ok ? 'var(--ds-st-done-dot)' : 'var(--ds-st-error-dot)') }}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setOpen(isOpen ? null : e.id)}
                    onKeyDown={ev => { if (ev.key === 'Enter') setOpen(isOpen ? null : e.id) }}
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 cursor-pointer"
                    style={{ padding: '12px 16px' }}
                  >
                    <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--ds-text-2)', fontVariantNumeric: 'tabular-nums', width: '44px' }}>{fmtTime(e.when)}</span>
                    {e.ok
                      ? <CheckCircle2 style={{ width: 20, height: 20, color: 'var(--ds-st-done-dot)', flexShrink: 0 }} aria-label="עבר" />
                      : <XCircle style={{ width: 20, height: 20, color: 'var(--ds-st-error)', flexShrink: 0 }} aria-label="נכשל" />}
                    <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                      <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--ds-text)' }}>{e.action}</div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1" style={{ fontSize: '13px', color: 'var(--ds-text-2)', marginTop: '2px' }}>
                        <span style={{ background: 'var(--ds-tag-bg)', padding: '1px 8px', borderRadius: '6px', color: 'var(--ds-text)' }}>{e.docType}</span>
                        <span className="inline-flex items-center gap-1"><In.Icon style={{ width: 13, height: 13 }} />{In.label}</span>
                        {e.supplier && <span>{e.supplier}</span>}
                      </div>
                      {!e.ok && (
                        <div style={{ fontSize: '13.5px', color: 'var(--ds-st-error)', marginTop: '6px' }}>{e.error}</div>
                      )}
                    </div>
                    <span style={{ fontSize: '13px', fontWeight: 700, color: e.ok ? 'var(--ds-st-done)' : 'var(--ds-st-error)' }}>{e.ok ? 'עבר' : 'נכשל'}</span>
                    {!e.ok && <CopyErrorButton entry={e} />}
                    <ChevronDown style={{ width: 16, height: 16, color: 'var(--ds-muted)', transform: isOpen ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }} />
                  </div>
                  {isOpen && (
                    <div style={{ padding: '0 16px 14px' }}>
                      <div style={{ fontSize: '12px', color: 'var(--ds-text-2)', marginBottom: '6px' }}>פרטים טכניים</div>
                      <pre style={{ margin: 0, padding: '12px', background: 'var(--ds-text)', color: 'var(--ds-tint-done-2)', borderRadius: '8px', fontSize: '12px', direction: 'ltr', textAlign: 'left', overflow: 'auto', maxHeight: '300px' }}>
                        {JSON.stringify({ source: e.raw.source, level: e.raw.level, message: e.raw.message, message_id: e.raw.message_id, context: e.raw.context }, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}
