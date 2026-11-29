import { useState, useRef, useEffect, useCallback } from 'react'
import { checkForUpdate, isBrandedBuild, isNative, openExternal, resetStoreCode, type AppUpdate } from '../lib/native'
import { User, Settings2, Bell, Download, Upload, Camera, Users, Plus, Pencil, Trash2, RefreshCw, Tag, GitMerge, X, FileSpreadsheet, CheckCircle2, AlertTriangle, FileCheck2 } from 'lucide-react'
import { useEmployees } from '../hooks/useEmployees'
import type { Employee } from '../hooks/useEmployees'
import { useCategories } from '../hooks/useCategories'
import { supabase } from '../lib/supabase'
import { tierAllowsIntegrations } from '../lib/tiers'
import { printGoodsSheet } from '../utils/pdf/goodsSheetPdf'
import { useAppLogo } from '../hooks/useAppLogo'
import { Button } from '../components/ui/Button'
import BackupPanel from '../components/BackupPanel'
// Shared with the supplier form so the two screens stay visually identical.
import { SectionCard, FieldLabel, TextInput } from '../components/ui/form'
import MatchingCenter from '../components/settings/MatchingCenter'
import type { NoteOpenIntent } from '../lib/noteSources'
import { inspectTemplateFile, TEMPLATE_BUCKET, TEMPLATE_PATH, BUNDLED_TEMPLATE_URL, loadBizboxTemplate } from '../lib/bizboxTemplate'
import AlertSettingsPanel from '../components/AlertSettingsPanel'
import VatControlPanel from '../components/VatControlPanel'
import { LIVE_FEATURES } from '../lib/features'
import NotActiveYet from '../components/ui/NotActiveYet'
import { todayIso } from '../lib/clock'
import { useMatchingStart } from '../hooks/useMatchingStart'
import { useInvoices } from '../hooks/useInvoices'
import { api } from '../lib/api'

function useIsTablet() {
  const [v] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 768 && window.innerWidth <= 1024
  )
  return v
}

type Tab = 'profile' | 'preferences' | 'matching' | 'notifications' | 'backup' | 'employees' | 'categories' | 'bizbox' | 'vat'

interface ProfileState {
  businessName: string
  contactName: string
  phone: string
  email: string
  companyNumber: string
  address: string
  logoUrl: string | null
}

interface PreferencesState {
  dateFormat: string
  primaryColor: string
}

const TABS: { id: Tab; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'profile',       label: 'פרופיל',       Icon: User },
  { id: 'preferences',   label: 'העדפות',        Icon: Settings2 },
  // The weekly job, its switch, and what stayed open and why (17.11).
  { id: 'matching',      label: 'התאמות',         Icon: GitMerge },
  { id: 'notifications', label: 'התראות',        Icon: Bell },
  { id: 'backup',        label: 'גיבוי',          Icon: Download },
  { id: 'employees',     label: 'עובדים',         Icon: Users },
  { id: 'categories',    label: 'קטגוריות',       Icon: Tag },
  { id: 'bizbox',        label: 'ייצוא לביזיבוקס', Icon: FileSpreadsheet },
  // Full in the demo; production shows it inactive (src/lib/features.ts, 05.11).
  { id: 'vat',           label: 'בקרת תשומות',   Icon: FileCheck2 },
]

// Day-first only: an Israeli date is never month-first (CLAUDE.md), so the option is not offered.
const DATE_FORMATS = ['DD/MM/YYYY', 'YYYY-MM-DD', 'DD.MM.YYYY']
const COLOR_PRESETS = ['var(--ds-action)', 'var(--brand-primary-dark)', 'var(--ds-st-wait-dot)', 'var(--ds-st-done-dot)', 'var(--ds-st-open-dot)', 'var(--ds-cat-violet)', 'var(--ds-cat-pink)', 'var(--ds-cat-teal)']

function SaveToast({ visible }: { visible: boolean }) {
  return (
    <div
      className="fixed bottom-6 left-1/2 transition-all duration-300"
      style={{
        transform: `translateX(-50%) translateY(${visible ? '0' : '20px'})`,
        opacity: visible ? 1 : 0,
        pointerEvents: 'none',
        zIndex: 9999,
      }}
    >
      <div
        className="flex items-center gap-2 px-5 py-3 rounded-2xl text-white font-bold shadow-lg"
        style={{ background: 'var(--ds-st-done-dot)', fontSize: '15px' }}
      >
        נשמר ✓
      </div>
    </div>
  )
}

// Non-persisting settings (profile / preferences prefs / backup
// export) show this "not available yet" state instead of controls that silently
// fail to save. The original panels are kept in the file behind `SHOW_LEGACY`
// (never rendered) so no handler/state is deleted — flip to true to restore them.
const SHOW_LEGACY = false

function NotAvailable() {
  return (
    <div
      className="bg-white rounded-2xl shadow-sm border flex flex-col items-center justify-center text-center"
      style={{ borderColor: 'var(--ds-border)', padding: '48px 24px', direction: 'rtl' }}
    >
      <div className="rounded-2xl flex items-center justify-center mb-4" style={{ width: '56px', height: '56px', background: 'var(--brand-active-bg)' }}>
        <Settings2 className="w-7 h-7" style={{ color: 'var(--brand-primary)' }} />
      </div>
      <p className="font-semibold text-gray-700" style={{ fontSize: '16px' }}>אפשרות זו אינה זמינה כרגע</p>
      <p className="text-gray-400 mt-1" style={{ fontSize: '14px' }}>התכונה תתווסף בהמשך</p>
    </div>
  )
}

// SectionCard / FieldLabel / TextInput moved to ../components/ui/form so the
// supplier form uses the SAME components, not a look-alike copy.

// Pull a human message off anything thrown. Supabase rejects with a PostgrestError
// — a plain object carrying `message`, NOT an Error instance — so an
// `instanceof Error` check alone silently drops the real reason.
function errMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const m = (err as { message?: unknown }).message
    if (typeof m === 'string' && m) return m
  }
  return fallback
}


// ── Bizibox export template (Settings → ייצוא לביזיבוקס) ─────────────────────
// Bizibox revises its import template, and a stale template stops importing rows
// — checks landed while bank transfers were silently dropped, and the very same
// rows pasted into a freshly downloaded template imported fine. The export now
// FILLS the real template, so the template itself must be replaceable without a
// deploy. Uploaded here → Storage → picked up by the next export.
function BizboxTemplateManager() {
  const [busy, setBusy]   = useState(false)
  const [msg, setMsg]     = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [info, setInfo]   = useState<{ headers: string[]; source: 'uploaded' | 'bundled' } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const flash = (type: 'ok' | 'err', text: string) => { setMsg({ type, text }); setTimeout(() => setMsg(null), 6000) }

  // useCallback so the mount effect can list it as a dependency honestly instead
  // of silencing the lint rule — `flash` is stable enough (it only sets state).
  const refresh = useCallback(async () => {
    try {
      const t = await loadBizboxTemplate()
      setInfo({ headers: t.headers, source: t.source })
    } catch (e) {
      setInfo(null)
      setMsg({ type: 'err', text: errMessage(e, 'לא ניתן לקרוא את הטמפליט') })
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    if (!/\.xlsx$/i.test(file.name)) { flash('err', 'יש להעלות קובץ xlsx שהורד מביזיבוקס'); return }

    setBusy(true)
    try {
      // Validate BEFORE replacing: an unreadable template would break the export
      // at the worst possible moment — the day the payments have to go out.
      const { headers, sheetName } = await inspectTemplateFile(file)

      const { error } = await supabase.storage
        .from(TEMPLATE_BUCKET)
        .upload(TEMPLATE_PATH, file, { upsert: true, contentType: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      if (error) throw error

      await refresh()
      flash('ok', `הטמפליט עודכן — גיליון "${sheetName}", ${headers.length} עמודות`)
    } catch (err) {
      flash('err', errMessage(err, 'העלאת הטמפליט נכשלה'))
    } finally {
      setBusy(false)
    }
  }

  async function handleReset() {
    setBusy(true)
    try {
      const { error } = await supabase.storage.from(TEMPLATE_BUCKET).remove([TEMPLATE_PATH])
      if (error) throw error
      await refresh()
      flash('ok', 'חזרנו לטמפליט המובנה')
    } catch (err) {
      flash('err', errMessage(err, 'האיפוס נכשל'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5 mx-auto" style={{ maxWidth: '640px', direction: 'rtl' }}>
      {msg && (
        <div className="px-4 py-2.5 rounded-xl text-sm font-semibold" style={{ background: msg.type === 'ok' ? 'var(--ds-tint-done-2)' : 'var(--ds-tint-error-2)', color: msg.type === 'ok' ? 'var(--ds-st-done)' : 'var(--ds-st-error)' }}>
          {msg.text}
        </div>
      )}

      <SectionCard title="טמפליט הייצוא">
        <p className="text-sm text-gray-500 leading-relaxed mb-4">
          הייצוא לביזיבוקס <strong className="text-gray-700">ממלא את קובץ הטמפליט של ביזיבוקס</strong> במקום לבנות
          קובץ דומה. כשביזיבוקס מעדכנים את הטמפליט — הורידי אצלם את החדש והעלי אותו כאן,
          והייצוא הבא כבר ישתמש בו. אין צורך בשינוי בקוד.
        </p>

        <div className="rounded-xl p-4 mb-4" style={{ background: 'var(--ds-th-bg)' }}>
          <div className="flex items-center gap-2 mb-2">
            {info?.source === 'uploaded'
              ? <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--ds-st-done)' }} />
              : <AlertTriangle className="w-4 h-4" style={{ color: 'var(--ds-st-wait)' }} />}
            <span className="text-sm font-semibold text-gray-700">
              {info?.source === 'uploaded' ? 'בשימוש: הטמפליט שהעלית' : 'בשימוש: הטמפליט המובנה'}
            </span>
          </div>
          {info?.headers?.length
            ? (
              <p className="text-xs text-gray-500">
                עמודות שזוהו: {info.headers.join(' · ')}
              </p>
            )
            : <p className="text-xs text-gray-400">טוען…</p>}
        </div>

        <div className="flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept=".xlsx" onChange={handleUpload} style={{ display: 'none' }} />
          <Button variant="primary" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Upload className="w-4 h-4" />
            העלאת טמפליט חדש
          </Button>
          <a
            href={BUNDLED_TEMPLATE_URL}
            download
            onClick={(e) => {
              // `download` is ignored inside the app's WebView; Chrome handles it.
              if (!isNative()) return
              e.preventDefault()
              void openExternal(new URL(BUNDLED_TEMPLATE_URL, window.location.origin).href)
            }}
            className="inline-flex items-center gap-1.5 rounded-xl font-semibold"
            style={{ border: '1px solid var(--ds-border)', padding: '10px 16px', fontSize: '14px', color: 'var(--ds-text-2)', background: 'white' }}
          >
            <Download className="w-4 h-4" />
            הורדת הטמפליט הנוכחי
          </a>
          {info?.source === 'uploaded' && (
            <Button variant="ghost" onClick={handleReset} disabled={busy}>
              <RefreshCw className="w-4 h-4" />
              חזרה למובנה
            </Button>
          )}
        </div>
      </SectionCard>
    </div>
  )
}

function Toggle({ value, onChange, label, sub }: { value: boolean; onChange: (v: boolean) => void; label: string; sub?: string }) {
  return (
    <div className="flex items-center justify-between py-4 border-b last:border-b-0" style={{ borderColor: 'var(--ds-row-line)' }}>
      <button
        onClick={() => onChange(!value)}
        className="relative flex-shrink-0 rounded-full transition-all duration-200"
        style={{
          width: '48px',
          height: '26px',
          background: value ? 'var(--ds-action)' : 'var(--ds-border)',
        }}
      >
        <span
          className="absolute top-1 rounded-full bg-white shadow transition-all duration-200"
          style={{
            width: '18px',
            height: '18px',
            right: value ? '4px' : 'calc(100% - 22px)',
          }}
        />
      </button>
      <div className="text-right flex-1 mr-4">
        <p className="text-sm font-semibold text-gray-800">{label}</p>
        {sub && <p className="text-xs text-gray-400 mt-0.5">{sub}</p>}
      </div>
    </div>
  )
}

// ── Category management (Settings → categories, MANAGER-only screen) ──────────
// Add / rename / delete / merge. Rename & merge re-point every tagged record via
// hadas-api; delete of an in-use category prompts for reassignment (never orphans).
function CategoriesManager() {
  const { data: categories, loading, error, create, rename, remove, merge } = useCategories()
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [mergeFrom, setMergeFrom] = useState('')
  const [mergeInto, setMergeInto] = useState('')
  const [reassign, setReassign] = useState<{ id: string; name: string } | null>(null)
  const [reassignTo, setReassignTo] = useState('')

  const A = 'var(--brand-primary)'
  const flash = (type: 'ok' | 'err', text: string) => { setMsg({ type, text }); setTimeout(() => setMsg(null), 3500) }
  const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

  async function run(fn: () => Promise<void>, ok: string) {
    setBusy(true)
    try { await fn(); flash('ok', ok) } catch (e) { flash('err', errText(e)); throw e } finally { setBusy(false) }
  }

  async function handleAdd() {
    const n = newName.trim(); if (!n) return
    try { await run(() => create(n), 'הקטגוריה נוספה'); setNewName('') } catch { /* flashed */ }
  }
  async function handleRename(id: string) {
    const n = editName.trim(); if (!n) return
    try { await run(() => rename(id, n), 'השם עודכן'); setEditingId(null) } catch { /* flashed */ }
  }
  async function handleDelete(cat: { id: string; name: string; usage_count: number }) {
    if (cat.usage_count > 0) { setReassign({ id: cat.id, name: cat.name }); setReassignTo(''); return }
    try { await run(() => remove(cat.id), 'הקטגוריה נמחקה') }
    catch (e) { if (/in use/i.test(errText(e))) { setReassign({ id: cat.id, name: cat.name }); setReassignTo('') } }
  }
  async function confirmReassign() {
    if (!reassign || !reassignTo) return
    try { await run(() => remove(reassign.id, reassignTo), 'הרשומות שויכו מחדש והקטגוריה נמחקה'); setReassign(null) } catch { /* flashed */ }
  }
  async function handleMerge() {
    if (!mergeFrom || !mergeInto || mergeFrom === mergeInto) return
    try { await run(() => merge(mergeFrom, mergeInto), 'הקטגוריות מוזגו'); setMergeFrom(''); setMergeInto('') } catch { /* flashed */ }
  }

  const selectStyle: React.CSSProperties = { padding: '10px 14px', borderRadius: '12px', border: '1px solid var(--ds-border)', background: 'white', fontSize: '14px', color: 'var(--ds-text)', outline: 'none', cursor: 'pointer' }

  return (
    <div className="space-y-5 mx-auto" style={{ maxWidth: '640px', direction: 'rtl' }}>
      {msg && (
        <div className="px-4 py-2.5 rounded-xl text-sm font-semibold" style={{ background: msg.type === 'ok' ? 'var(--ds-tint-done-2)' : 'var(--ds-tint-error-2)', color: msg.type === 'ok' ? 'var(--ds-st-done)' : 'var(--ds-st-error)' }}>
          {msg.text}
        </div>
      )}

      {/* Add */}
      <SectionCard title="הוספת קטגוריה">
        <div className="flex items-end gap-3">
          <div className="flex-1"><FieldLabel>שם קטגוריה</FieldLabel><TextInput value={newName} onChange={setNewName} placeholder="לדוגמה: ספקים ביגוד" /></div>
          <Button variant="primary" onClick={handleAdd} disabled={busy || !newName.trim()}>
            <Plus className="w-4 h-4" /> הוסף
          </Button>
        </div>
      </SectionCard>

      {/* Merge */}
      <SectionCard title="מיזוג קטגוריות">
        <p className="text-xs text-gray-400 mb-3">מיזוג ישייך מחדש את כל הרשומות מהקטגוריה הראשונה לשנייה, וימחק את הראשונה.</p>
        <div className="flex flex-wrap items-center gap-3">
          <select value={mergeFrom} onChange={e => setMergeFrom(e.target.value)} style={selectStyle}>
            <option value="">מזג מ…</option>
            {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <span className="text-gray-400">←</span>
          <select value={mergeInto} onChange={e => setMergeInto(e.target.value)} style={selectStyle}>
            <option value="">אל…</option>
            {categories.filter(c => c.id !== mergeFrom).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <Button variant="primary" onClick={handleMerge} disabled={busy || !mergeFrom || !mergeInto}>
            <GitMerge className="w-4 h-4" /> מזג
          </Button>
        </div>
      </SectionCard>

      {/* List */}
      <SectionCard title={`קטגוריות${categories.length ? ` (${categories.length})` : ''}`}>
        {loading ? (
          <div className="py-10 text-center"><div className="animate-spin rounded-full h-6 w-6 border-b-2 mx-auto" style={{ borderColor: A }} /></div>
        ) : error ? (
          <p className="py-8 text-center text-sm" style={{ color: 'var(--ds-st-error)' }}>שגיאה בטעינת קטגוריות: {error}</p>
        ) : categories.length === 0 ? (
          <div className="py-10 text-center"><Tag className="w-10 h-10 mx-auto mb-2 text-gray-200" /><p className="text-gray-400 text-sm">אין קטגוריות — הוסף קטגוריה ראשונה</p></div>
        ) : (
          <div className="space-y-2">
            {categories.map(cat => (
              <div key={cat.id} className="flex items-center justify-between p-3.5 rounded-xl border" style={{ borderColor: 'var(--ds-border)' }}>
                {editingId === cat.id ? (
                  <div className="flex items-center gap-2 flex-1">
                    <div className="flex-1"><TextInput value={editName} onChange={setEditName} /></div>
                    <Button variant="primary" size="sm" onClick={() => handleRename(cat.id)} disabled={busy}>שמור</Button>
                    <Button variant="outline" size="sm" onClick={() => setEditingId(null)}>ביטול</Button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-2 text-right">
                      <span className="text-sm font-semibold text-gray-800">{cat.name}</span>
                      <span className="text-xs px-2 py-0.5 rounded-full font-bold" style={{ background: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' }} title="שימושים">{cat.usage_count}</span>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button onClick={() => { setEditingId(cat.id); setEditName(cat.name) }} className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' }} title="שנה שם"><Pencil className="w-3.5 h-3.5" /></button>
                      <button onClick={() => handleDelete(cat)} className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' }} title="מחק"><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* Reassign-on-delete modal */}
      {reassign && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.45)' }} onClick={e => { if (e.target === e.currentTarget) setReassign(null) }}>
          <div className="bg-white rounded-2xl shadow-2xl w-full p-6" style={{ maxWidth: '440px', direction: 'rtl' }}>
            <div className="flex items-center justify-between mb-2">
              <button onClick={() => setReassign(null)} className="text-gray-400"><X className="w-5 h-5" /></button>
              <h3 className="font-bold text-gray-800">מחיקת "{reassign.name}"</h3>
            </div>
            <p className="text-sm text-gray-500 mb-4 text-right">לקטגוריה זו יש רשומות משויכות. בחרי קטגוריה שאליה ישויכו הרשומות לפני המחיקה (לא ניתן להשאיר רשומות ללא קטגוריה).</p>
            <select value={reassignTo} onChange={e => setReassignTo(e.target.value)} style={{ ...selectStyle, width: '100%' }}>
              <option value="">שייך רשומות אל…</option>
              {categories.filter(c => c.id !== reassign.id).map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
            </select>
            <div className="flex justify-end gap-3 mt-5">
              <Button variant="outline" onClick={() => setReassign(null)}>ביטול</Button>
              <Button variant="danger" onClick={confirmReassign} disabled={busy || !reassignTo}>שייך ומחק</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── תאריך תחילת מעקב התאמות (DEMO, 31.10.2026) ──────────────────────────────
// The day the matching rules start counting. Before it: invoices read "לפני
// תחילת המעקב", deliveries are never "open", nothing is linked and nothing asks
// for work. No date = nothing is matched at all.
function MatchingStartPanel() {
  const { startDate, save } = useMatchingStart()
  const { data: invoices } = useInvoices()
  const [draft, setDraft] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [err, setErr] = useState('')
  const value = draft ?? startDate ?? ''
  const before = value
    ? invoices.filter(i => (Number(i.amount) || 0) > 0 && i.invoiceDate && i.invoiceDate.slice(0, 10) < value).length
    : 0

  async function onSave() {
    setState('saving'); setErr('')
    try { await save(value); setDraft(null); setState('saved') }
    catch (e) { setErr(errMessage(e, 'השמירה נכשלה')); setState('error') }
  }
  return (
    <SectionCard title="תאריך תחילת מעקב התאמות">
      <p className="text-sm text-gray-500 mb-3" style={{ lineHeight: 1.6 }}>
        מהתאריך הזה המערכת מתאימה תשלומים לחשבוניות, תעודות משלוח לחשבוניות וזיכויים להחזרות
        (הכללים והריצה השבועית — למטה).
        חשבונית מתאריך מוקדם יותר מסומנת <b>"לפני תחילת המעקב"</b> — לא נחשבת "לא שולמה" ולא מבקשת טיפול,
        ותעודת משלוח מוקדמת יותר לא נספרת כפתוחה.
      </p>
      <div className="flex items-end gap-3 flex-wrap">
        <div>
          <FieldLabel>תאריך תחילה</FieldLabel>
          <input
            type="date"
            value={value}
            onChange={e => { setDraft(e.target.value); setState('idle') }}
            className="rounded-xl border px-3 text-sm"
            style={{ borderColor: 'var(--ds-border)', minHeight: 44, direction: 'ltr' }}
          />
        </div>
        <Button variant="primary" style={{ minHeight: 44 }} disabled={!value || state === 'saving' || value === startDate} onClick={() => void onSave()}>
          {state === 'saving' ? 'שומרת…' : 'שמירה'}
        </Button>
      </div>
      <p className="text-sm mt-3" style={{ color: 'var(--ds-text)' }}>
        {value
          ? <>{before} חשבוניות במערכת מתוארכות לפני התאריך הזה — יסומנו "לפני תחילת המעקב".</>
          : 'עוד לא נקבע תאריך.'}
      </p>
      {state === 'saved' && <p className="text-sm mt-1" style={{ color: 'var(--ds-st-done)' }}>התאריך נשמר</p>}
      {state === 'error' && <p className="text-sm mt-1" style={{ color: 'var(--ds-st-error)' }}>{err}</p>}
    </SectionCard>
  )
}

// ── משימה חודשית — שליחה לרו״ח (05.11.2026) ─────────────────────────────────
// A day of the month and the accountant's address. The settings are real in both
// places (app_settings); RUNNING is demo-only for now — production answers "הפעל"
// with the shared popup (src/lib/features.ts). The demo simulates the send.
const MONTHLY_DAY_KEY    = 'monthly_accountant_day'
const MONTHLY_EMAIL_KEY  = 'monthly_accountant_email'
const MONTHLY_ACTIVE_KEY = 'monthly_accountant_active'
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The next run on `day` (1–28), counted from `today` (ISO), as DD/MM/YYYY. */
function nextRunOn(day: number, today: string): string {
  const [y, m, d] = today.split('-').map(Number)
  let yy = y, mm = m
  if (d > day) { mm += 1; if (mm > 12) { mm = 1; yy += 1 } }
  return `${String(day).padStart(2, '0')}/${String(mm).padStart(2, '0')}/${yy}`
}

function MonthlyAccountantPanel() {
  const [day, setDay]       = useState('')
  const [email, setEmail]   = useState('')
  const [active, setActive] = useState(false)
  const [saved, setSaved]   = useState<{ day: string; email: string }>({ day: '', email: '' })
  const [busy, setBusy]     = useState(false)
  const [msg, setMsg]       = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [notActive, setNotActive] = useState(false)
  const [loadErr, setLoadErr] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const { data, error } = await supabase.from('app_settings').select('key, value')
        .in('key', [MONTHLY_DAY_KEY, MONTHLY_EMAIL_KEY, MONTHLY_ACTIVE_KEY])
      if (!alive) return
      // Unreadable is not empty: saving blanks over her real choice. Lock it.
      if (error) { setLoadErr(error.message); return }
      const get = (k: string) => String((data ?? []).find((r: { key: string }) => r.key === k)?.value ?? '').trim()
      setDay(get(MONTHLY_DAY_KEY)); setEmail(get(MONTHLY_EMAIL_KEY))
      setSaved({ day: get(MONTHLY_DAY_KEY), email: get(MONTHLY_EMAIL_KEY) })
      setActive(get(MONTHLY_ACTIVE_KEY) === 'true')
    })()
    return () => { alive = false }
  }, [])

  const valid = !!day && EMAIL_RE.test(email.trim())
  const dirty = day !== saved.day || email.trim() !== saved.email

  async function put(rows: { key: string; value: string }[]) {
    const now = new Date().toISOString()
    const { error } = await supabase.from('app_settings').upsert(rows.map(r => ({ ...r, updated_at: now })), { onConflict: 'key' })
    if (error) throw error
  }

  async function onSave() {
    if (loadErr) { setMsg({ type: 'err', text: `לא ניתן לקרוא את ההגדרות השמורות (${loadErr}) — השמירה נעולה. רענני את הדף.` }); return }
    if (!valid) { setMsg({ type: 'err', text: 'יש לבחור יום ולהזין כתובת מייל תקינה' }); return }
    setBusy(true); setMsg(null)
    try {
      await put([{ key: MONTHLY_DAY_KEY, value: day }, { key: MONTHLY_EMAIL_KEY, value: email.trim() }])
      setSaved({ day, email: email.trim() })
      setMsg({ type: 'ok', text: 'ההגדרות נשמרו' })
    } catch (e) { setMsg({ type: 'err', text: errMessage(e, 'השמירה נכשלה') }) }
    finally { setBusy(false) }
  }

  async function onActivate(on: boolean) {
    if (!valid) { setMsg({ type: 'err', text: 'יש לבחור יום ולהזין כתובת מייל תקינה' }); return }
    setBusy(true); setMsg(null)
    try {
      // The settings are kept either way — "הפעל" in production must not lose them.
      await put([{ key: MONTHLY_DAY_KEY, value: day }, { key: MONTHLY_EMAIL_KEY, value: email.trim() }])
      setSaved({ day, email: email.trim() })
      if (!LIVE_FEATURES.monthlyAccountantTask) { setNotActive(true); return }
      await put([{ key: MONTHLY_ACTIVE_KEY, value: on ? 'true' : 'false' }])
      setActive(on)
    } catch (e) { setMsg({ type: 'err', text: errMessage(e, 'השמירה נכשלה') }) }
    finally { setBusy(false) }
  }

  // Demo only (production never reaches "פעיל"): the run is recorded in the
  // activity log, so "הרץ עכשיו" leaves the same trace a scheduled run would.
  async function onRunNow() {
    setBusy(true); setMsg(null)
    try {
      await api.post('/monthly-accountant/run', { email: email.trim() })
      setMsg({ type: 'ok', text: `נשלח ל-${email.trim()} (הדמיה) · נרשם ביומן הפעילות` })
    } catch (e) { setMsg({ type: 'err', text: errMessage(e, 'ההרצה נכשלה') }) }
    finally { setBusy(false) }
  }

  return (
    <SectionCard title="משימה חודשית — שליחה לרו״ח">
      <p className="text-sm text-gray-500 mb-3" style={{ lineHeight: 1.6 }}>
        פעם בחודש, ביום שתבחרי, המערכת שולחת לרו״ח את מסמכי החודש.
      </p>
      <div className="flex items-end gap-3 flex-wrap">
        <div>
          <FieldLabel>יום בחודש</FieldLabel>
          <select
            value={day}
            onChange={e => { setDay(e.target.value); setMsg(null) }}
            className="rounded-xl border px-3 text-sm bg-white"
            style={{ borderColor: 'var(--ds-border)', minHeight: 44, minWidth: 110 }}
          >
            <option value="">בחירה…</option>
            {Array.from({ length: 28 }, (_, i) => String(i + 1)).map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        <div style={{ minWidth: 230, flex: '1 1 230px', maxWidth: 360 }}>
          <FieldLabel>המייל של רו״ח</FieldLabel>
          <TextInput value={email} onChange={v => { setEmail(v); setMsg(null) }} placeholder="accountant@example.com" type="email" dir="ltr" />
        </div>
        <Button variant="outline" style={{ minHeight: 44 }} disabled={busy || !dirty} onClick={() => void onSave()}>שמירה</Button>
        {active
          ? <Button variant="outline" style={{ minHeight: 44 }} disabled={busy} onClick={() => void onActivate(false)}>השהיה</Button>
          : <Button variant="primary" style={{ minHeight: 44 }} disabled={busy} onClick={() => void onActivate(true)}>הפעל</Button>}
      </div>
      {active && valid && (
        <div className="flex items-center gap-3 flex-wrap mt-3">
          <span className="text-sm font-semibold" style={{ color: 'var(--ds-st-done)' }}>
            פעיל · הריצה הבאה: {nextRunOn(Number(day), todayIso())}
          </span>
          <Button variant="outline" style={{ minHeight: 44 }} onClick={() => void onRunNow()}>
            הרץ עכשיו (הדמיה)
          </Button>
        </div>
      )}
      {msg && <p className="text-sm mt-2" style={{ color: msg.type === 'ok' ? 'var(--ds-st-done)' : 'var(--ds-st-error)' }}>{msg.text}</p>}
      <NotActiveYet
        open={notActive}
        feature="משימה חודשית — שליחה לרו״ח"
        body="השליחה החודשית תופעל בקרוב. היום והמייל שבחרת נשמרו."
        onClose={() => setNotActive(false)}
      />
    </SectionCard>
  )
}

// ── בקרת תשומות in production: shown, not run (05.11.2026) ─────────────────
function VatControlInactive() {
  const [open, setOpen] = useState(false)
  return (
    <SectionCard title="בקרת תשומות">
      <p className="text-sm text-gray-500 mb-3" style={{ lineHeight: 1.6 }}>
        העלאת קובץ התשומות של רו״ח והשוואה מול מסמכי החודש: מה חסר, מה מיותר, ואיפה הסכום שונה —
        עם קובץ פירוט להורדה.
      </p>
      <Button variant="primary" style={{ minHeight: 44 }} onClick={() => setOpen(true)}>הפעל</Button>
      <NotActiveYet open={open} feature="בקרת תשומות" onClose={() => setOpen(false)} />
    </SectionCard>
  )
}

export default function Settings({ onNavigate, initialTab, onTabChange, matchingTab, onMatchingTab }: {
  onNavigate?: (intent: NoteOpenIntent) => void
  /** From the history entry, so Back lands on the tab she left (17.11). */
  initialTab?: string
  onTabChange?: (tab: string) => void
  matchingTab?: string
  onMatchingTab?: (tab: string) => void
} = {}) {
  const isTablet = useIsTablet()
  const [activeTab, setActiveTabState] = useState<Tab>(() => (TABS.some(t => t.id === initialTab) ? initialTab as Tab : 'profile'))
  const setActiveTab = (t: Tab) => { setActiveTabState(t); onTabChange?.(t) }
  const [toastVisible, setToastVisible] = useState(false)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [profile, setProfile] = useState<ProfileState>({
    businessName: 'הדס ניהול ספקים',
    contactName: 'הדס כהן',
    phone: '052-0000000',
    email: 'hadas@example.com',
    companyNumber: '515000000',
    address: 'רחוב הרצל 1, תל אביב',
    logoUrl: null,
  })

  const [prefs, setPrefs] = useState<PreferencesState>({
    dateFormat: 'DD/MM/YYYY',
    primaryColor: 'var(--ds-action)',
  })

  // ── Employees state ──────────────────────────────────────────────────────────
  const { data: employees, loading: empLoading, create: createEmp, update: updateEmp, remove: removeEmp } = useEmployees()
  const [showEmpForm, setShowEmpForm] = useState(false)
  const [editingEmpId, setEditingEmpId] = useState<string | null>(null)
  const [empForm, setEmpForm] = useState({ name: '', role: '', phone: '', active: true })
  const [deletingEmpId, setDeletingEmpId] = useState<string | null>(null)

  const sysLogoInputRef = useRef<HTMLInputElement>(null)
  const { logoUrl: sysLogoUrl, refresh: refreshLogo } = useAppLogo()
  const [logoUploading, setLogoUploading] = useState(false)
  const [logoMsg, setLogoMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  function showLogoMsg(type: 'success' | 'error', text: string) {
    setLogoMsg({ type, text })
    setTimeout(() => setLogoMsg(null), 3000)
  }

  async function handleSystemLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    console.log('[logo] file selected:', file.name, file.type, file.size)

    if (!['image/png', 'image/jpeg', 'image/svg+xml'].includes(file.type)) {
      showLogoMsg('error', 'יש להעלות קובץ PNG, JPG או SVG בלבד')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      showLogoMsg('error', 'הקובץ גדול מ-2MB')
      return
    }

    setLogoUploading(true)
    try {
      const ext = file.name.split('.').pop() ?? 'png'
      const storagePath = `logo.${ext}`
      console.log('[logo] uploading to branding/', storagePath)

      const { error: uploadErr } = await supabase.storage
        .from('branding')
        .upload(storagePath, file, { upsert: true, contentType: file.type })
      if (uploadErr) {
        console.error('[logo] storage upload error:', uploadErr)
        throw uploadErr
      }
      console.log('[logo] storage upload OK')

      const { data: { publicUrl } } = supabase.storage.from('branding').getPublicUrl(storagePath)
      console.log('[logo] public URL:', publicUrl)

      const { error: dbErr } = await supabase
        .from('app_settings')
        .upsert(
          { key: 'app_logo_url', value: publicUrl, updated_at: new Date().toISOString() },
          { onConflict: 'key' }
        )
      if (dbErr) {
        console.error('[logo] app_settings upsert error:', dbErr)
        throw dbErr
      }
      console.log('[logo] app_settings upserted OK')

      refreshLogo()
      showLogoMsg('success', 'הלוגו עודכן בהצלחה ✓')
    } catch (err) {
      console.error('[logo] upload failed:', err)
      const msg = errMessage(err, 'שגיאה בהעלאה — נסי שוב')
      showLogoMsg('error', msg)
    } finally {
      setLogoUploading(false)
    }
  }

  async function handleResetSystemLogo() {
    setLogoUploading(true)
    try {
      console.log('[logo] resetting to default')
      const { error } = await supabase.from('app_settings').delete().eq('key', 'app_logo_url')
      if (error) {
        console.error('[logo] reset error:', error)
        throw error
      }
      console.log('[logo] reset OK')
      refreshLogo()
      showLogoMsg('success', 'הלוגו אופס לברירת המחדל ✓')
    } catch (err) {
      console.error('[logo] reset failed:', err)
      const msg = errMessage(err, 'שגיאה — נסי שוב')
      showLogoMsg('error', msg)
    } finally {
      setLogoUploading(false)
    }
  }

  function showToast() {
    setToastVisible(true)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToastVisible(false), 2200)
  }

  function updateProfile(key: keyof ProfileState, value: string | null) {
    setProfile(p => ({ ...p, [key]: value }))
    showToast()
  }

  function updatePref(key: keyof PreferencesState, value: string) {
    setPrefs(p => ({ ...p, [key]: value }))
    showToast()
  }

  function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => {
      updateProfile('logoUrl', ev.target?.result as string)
    }
    reader.readAsDataURL(file)
  }

  const [appUpdate, setAppUpdate] = useState<AppUpdate | null>(null)
  const [branded, setBranded] = useState(false)
  useEffect(() => { void checkForUpdate().then(setAppUpdate) }, [])
  useEffect(() => { void isBrandedBuild().then(setBranded) }, [])



  // ── Employee handlers ────────────────────────────────────────────────────────

  function openEmpAdd() {
    setEditingEmpId(null)
    setEmpForm({ name: '', role: '', phone: '', active: true })
    setShowEmpForm(true)
    setDeletingEmpId(null)
  }

  function openEmpEdit(emp: Employee) {
    setEditingEmpId(emp.id)
    setEmpForm({ name: emp.name, role: emp.role, phone: emp.phone, active: emp.active })
    setShowEmpForm(true)
    setDeletingEmpId(null)
  }

  async function saveEmp() {
    if (!empForm.name.trim()) return
    try {
      if (editingEmpId) {
        await updateEmp(editingEmpId, empForm)
      } else {
        await createEmp(empForm)
      }
      setShowEmpForm(false)
      setEditingEmpId(null)
      showToast()
    } catch {
      // hook sets error state
    }
  }

  async function confirmDeleteEmp(id: string) {
    try {
      await removeEmp(id)
      setDeletingEmpId(null)
      showToast()
    } catch {
      // hook sets error state
    }
  }

  // ── Invoice approval threshold ───────────────────────────────────────────────
  // The pre-VAT amount above which an incoming invoice waits for the owner's
  // decision instead of being filed silently. Stored in app_settings (same
  // key/value table as the logo) so it can be changed without a deploy — ingest
  // reads it at the start of every run.
  //
  // EMPTY = NO GATE, and the UI says so in as many words. That has to be a
  // deliberate, visible choice: a blank field that quietly meant "₪20,000" would
  // stop invoices nobody asked to stop.
  const [threshold, setThreshold]           = useState('')
  const [thresholdSaved, setThresholdSaved] = useState('')
  const [thresholdBusy, setThresholdBusy]   = useState(false)
  const [thresholdMsg, setThresholdMsg]     = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [thresholdLoadErr, thresholdLoadErrSet] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const { data, error } = await supabase
        .from('app_settings').select('value').eq('key', 'invoice_approval_threshold').maybeSingle()
      if (!alive) return
      // Unreadable is NOT empty: an empty field here means "off", and saving it
      // would switch off what she set. So: say so, and keep Save disabled.
      if (error) { thresholdLoadErrSet(error.message); return }
      const v = (data?.value ?? '').trim()
      setThreshold(v)
      setThresholdSaved(v)
    })()
    return () => { alive = false }
  }, [])

  async function handleSaveThreshold() {
    const raw = threshold.trim()
    // Only a positive number or a deliberate blank. "20,000" and "20000 ש\"ח"
    // are rejected rather than coerced: a threshold that silently became 20 is
    // the kind of mistake nobody notices until every invoice is held.
    if (raw && (!/^\d+(\.\d+)?$/.test(raw) || Number(raw) <= 0)) {
      setThresholdMsg({ type: 'error', text: 'יש להזין מספר חיובי בלבד, בלי פסיקים ובלי ₪' })
      return
    }
    setThresholdBusy(true)
    try {
      const { error } = await supabase.from('app_settings').upsert(
        { key: 'invoice_approval_threshold', value: raw, updated_at: new Date().toISOString() },
        { onConflict: 'key' },
      )
      if (error) throw error
      setThresholdSaved(raw)
      setThresholdMsg({ type: 'success', text: raw ? 'הסף נשמר ✓' : 'השער כובה — כל החשבוניות ייכנסו כרגיל ✓' })
    } catch (err) {
      setThresholdMsg({ type: 'error', text: errMessage(err, 'השמירה נכשלה — נסי שוב') })
    } finally {
      setThresholdBusy(false)
    }
  }

  // ── Excluded senders ─────────────────────────────────────────────────────────
  // Mail from these addresses is never ingested (invoices-ingest,
  // loadExcludedSenders): labelled processed and logged, nothing filed, no
  // supplier opened. One entry per line — a full address, or "@domain".
  const [excluded, setExcluded]           = useState('')
  const [excludedSaved, setExcludedSaved] = useState('')
  const [excludedBusy, setExcludedBusy]   = useState(false)
  const [excludedMsg, setExcludedMsg]     = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [excludedLoadErr, excludedLoadErrSet] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const { data, error } = await supabase
        .from('app_settings').select('value').eq('key', 'ingest_excluded_senders').maybeSingle()
      if (!alive) return
      // Unreadable is NOT empty: an empty field here means "off", and saving it
      // would switch off what she set. So: say so, and keep Save disabled.
      if (error) { excludedLoadErrSet(error.message); return }
      const v = String(data?.value ?? '')
      setExcluded(v)
      setExcludedSaved(v)
    })()
    return () => { alive = false }
  }, [])

  async function handleSaveExcluded() {
    const lines = excluded.split(/[\n,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean)
    // An entry that is neither an address nor "@domain" would match nothing and
    // say nothing — refused here, where she can see which one.
    const bad = lines.find(x => !/^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(x))
    if (bad) {
      setExcludedMsg({ type: 'error', text: `"${bad}" אינה כתובת מייל או ‎@דומיין` })
      return
    }
    const value = [...new Set(lines)].join('\n')
    setExcludedBusy(true)
    try {
      const { error } = await supabase.from('app_settings').upsert(
        { key: 'ingest_excluded_senders', value, updated_at: new Date().toISOString() },
        { onConflict: 'key' },
      )
      if (error) throw error
      setExcluded(value)
      setExcludedSaved(value)
      setExcludedMsg({ type: 'success', text: lines.length ? `נשמר ✓ — ${lines.length} שולחים מוחרגים` : 'הרשימה רוקנה ✓' })
    } catch (err) {
      setExcludedMsg({ type: 'error', text: errMessage(err, 'השמירה נכשלה — נסי שוב') })
    } finally {
      setExcludedBusy(false)
    }
  }

  // ── Tab content ──────────────────────────────────────────────────────────────

  const tabContent: Record<Tab, React.ReactNode> = {
    profile: (
      <div className="space-y-5">
        <NotAvailable />
        {SHOW_LEGACY && (<>
        <SectionCard title="לוגו עסקי">
          <div className="flex items-center gap-5" style={{ flexDirection: 'row-reverse' }}>
            <div
              className="w-20 h-20 rounded-2xl flex items-center justify-center flex-shrink-0 overflow-hidden border-2"
              style={{ borderColor: 'var(--ds-border)', background: 'var(--ds-th-bg)' }}
            >
              {profile.logoUrl ? (
                <img src={profile.logoUrl} alt="לוגו" className="w-full h-full object-cover" />
              ) : (
                <Camera className="w-8 h-8 text-gray-300" />
              )}
            </div>
            <div>
              <label
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold border transition-all cursor-pointer"
                style={{ borderColor: 'var(--ds-action)', color: 'var(--ds-action)' }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--ds-cat-rose-bg)' }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent' }}
              >
                <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
                <Upload className="w-4 h-4" />
                העלה לוגו
              </label>
              <p className="text-xs text-gray-400 mt-2">PNG, JPG עד 2MB</p>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="פרטי העסק">
          <div className="grid grid-cols-1 gap-4" style={{ gridTemplateColumns: isTablet ? '1fr' : '1fr 1fr' }}>
            <div>
              <FieldLabel>שם העסק</FieldLabel>
              <TextInput value={profile.businessName} onChange={v => updateProfile('businessName', v)} placeholder="שם העסק" />
            </div>
            <div>
              <FieldLabel>מספר חברה (ח.פ)</FieldLabel>
              <TextInput value={profile.companyNumber} onChange={v => updateProfile('companyNumber', v)} placeholder="515000000" />
            </div>
            <div>
              <FieldLabel>איש קשר</FieldLabel>
              <TextInput value={profile.contactName} onChange={v => updateProfile('contactName', v)} placeholder="שם מלא" />
            </div>
            <div>
              <FieldLabel>טלפון</FieldLabel>
              <TextInput value={profile.phone} onChange={v => updateProfile('phone', v)} placeholder="052-0000000" type="tel" />
            </div>
            <div>
              <FieldLabel>אימייל</FieldLabel>
              <TextInput value={profile.email} onChange={v => updateProfile('email', v)} placeholder="email@example.com" type="email" />
            </div>
            <div>
              <FieldLabel>כתובת</FieldLabel>
              <TextInput value={profile.address} onChange={v => updateProfile('address', v)} placeholder="רחוב, עיר" />
            </div>
          </div>
        </SectionCard>
        </>)}
      </div>
    ),

    preferences: (
      <div className="space-y-5">
        <MonthlyAccountantPanel />
        <SectionCard title="סף אישור לחשבונית גדולה">
          <p className="text-sm text-gray-500 mb-3">
            חשבונית שסכומה <b>לפני מע״מ</b> עובר את הסף לא תאושר אוטומטית: היא נכנסת
            למערכת ונספרת ביתרת הספק, מסומנת ככזו שממתינה, ונפתחת התראה עם כל הפרטים —
            לאישור או לדחייה.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div style={{ minWidth: '190px' }}>
              <FieldLabel>סף בשקלים, לפני מע״מ</FieldLabel>
              <TextInput
                value={threshold}
                onChange={v => { setThreshold(v); setThresholdMsg(null) }}
                placeholder="20000"
                dir="ltr"
              />
            </div>
            <Button onClick={handleSaveThreshold} disabled={!!thresholdLoadErr || thresholdBusy || threshold.trim() === thresholdSaved}>
              {thresholdBusy ? 'שומר…' : 'שמירה'}
            </Button>
          </div>
          <p className="text-xs text-gray-400 mt-2">
            {thresholdSaved
              ? `כרגע פעיל: כל חשבונית מעל ₪${Number(thresholdSaved).toLocaleString('he-IL')} לפני מע״מ תמתין לאישור.`
              : 'כרגע כבוי — שדה ריק פירושו שאין שער, וכל החשבוניות נכנסות כרגיל.'}
          </p>
          {thresholdLoadErr && (
            <p className="text-xs mt-2 font-semibold" style={{ color: 'var(--ds-st-error)' }}>
              לא ניתן לקרוא את הסף השמור ({thresholdLoadErr}). השמירה נעולה כדי לא לדרוס אותו — רענני את הדף.
            </p>
          )}
          {thresholdMsg && (
            <p className="text-xs mt-2 font-semibold" style={{ color: thresholdMsg.type === 'error' ? 'var(--ds-st-error)' : 'var(--ds-st-done)' }}>
              {thresholdMsg.text}
            </p>
          )}
        </SectionCard>

        <SectionCard title="שולחים מוחרגים">
          <p className="text-sm text-gray-500 mb-3">
            מיילים מהשולחים האלה <b>לא נקלטים</b>: לא נפתח ספק ולא נשמר מסמך. המייל מסומן
            כטופל ונרשם ביומן. כתובת אחת בכל שורה, או <span dir="ltr">@domain.co.il</span> לכל הכתובות של דומיין.
            קבלות תרומה (״מסמך תרומה״ בנושא, או קובץ שמתחיל ב-<span dir="ltr">Asakim_</span>) מדולגות תמיד.
          </p>
          <textarea
            value={excluded}
            onChange={e => { setExcluded(e.target.value); setExcludedMsg(null) }}
            rows={4}
            dir="ltr"
            placeholder={'newsletter@example.com\n@donations.org.il'}
            className="w-full rounded-xl border p-3 text-sm"
            style={{ borderColor: 'var(--ds-border)', fontFamily: 'inherit', textAlign: 'left' }}
          />
          <div className="flex items-center gap-3 mt-2">
            <Button onClick={handleSaveExcluded} disabled={!!excludedLoadErr || excludedBusy || excluded === excludedSaved}>
              {excludedBusy ? 'שומר…' : 'שמירה'}
            </Button>
            {excludedLoadErr && (
              <p className="text-xs font-semibold" style={{ margin: 0, color: 'var(--ds-st-error)' }}>
                לא ניתן לקרוא את הרשימה השמורה ({excludedLoadErr}). השמירה נעולה — רענני את הדף.
              </p>
            )}
            {excludedMsg && (
              <p className="text-xs font-semibold" style={{ margin: 0, color: excludedMsg.type === 'error' ? 'var(--ds-st-error)' : 'var(--ds-st-done)' }}>
                {excludedMsg.text}
              </p>
            )}
          </div>
        </SectionCard>

        {/* ── The blank form, printable from one place ────────────────────
            "אין מדפסת בחנות" — so the form is printed here, once, and the stack
            lives beside the pallet. It carries a supplier LINE rather than a
            supplier name, because a blank form cannot know whose goods it will
            hold; the note under it says the line is for convenience only and
            that the supplier is decided by the card the photo is taken from.
            The alternative — printing per supplier from each card — is a stack
            per supplier, which is not a thing anyone maintains. */}
        <SectionCard title="טופס קליטת סחורה להדפסה">
          <p className="text-sm text-gray-500 mb-3">
            טופס ריק למילוי ביד ליד המשטח: פריט, כמות, ומחיר ליחידה <b>לפני מע״מ</b>.
            העובדת ממלאת, מצלמת <b>מתוך כרטיס הספק</b>, והמערכת קוראת את השורות
            ומוסיפה מע״מ לבד. שורת "ספק" בראש הדף היא לנוחות בלבד —
            <b> הספק נקבע לפי הכרטיס שממנו צולם</b>, לא לפי מה שנכתב עליו.
          </p>
          <Button onClick={() => printGoodsSheet()}>הדפסת הטופס</Button>
        </SectionCard>

        <SectionCard title="לוגו המערכת">
          <div className="flex items-start gap-5" style={{ flexDirection: 'row-reverse' }}>
            <div
              className="w-24 h-24 rounded-2xl flex items-center justify-center flex-shrink-0 overflow-hidden border"
              style={{ borderColor: 'var(--ds-border)', background: 'var(--ds-bg)' }}
            >
              <img
                src={sysLogoUrl}
                alt="לוגו המערכת"
                className="w-full h-full object-contain p-1"
                onError={e => { (e.target as HTMLImageElement).src = '/favicon.png' }}
              />
            </div>
            <div className="flex-1">
              <p className="text-sm text-gray-500 mb-3">לוגו זה מוצג בסרגל הצד, בדוחות ובמסמכי PDF</p>
              <input
                ref={sysLogoInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.svg"
                className="hidden"
                onChange={handleSystemLogoUpload}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => sysLogoInputRef.current?.click()}
                  disabled={logoUploading}
                >
                  {logoUploading ? (
                    <div className="w-4 h-4 rounded-full border-2 animate-spin" style={{ borderColor: 'var(--brand-primary)', borderTopColor: 'transparent' }} />
                  ) : (
                    <Upload className="w-4 h-4" />
                  )}
                  העלאת לוגו חדש
                </Button>
                <Button
                  variant="ghost"
                  onClick={handleResetSystemLogo}
                  disabled={logoUploading}
                >
                  <RefreshCw className="w-4 h-4" />
                  איפוס ללוגו ברירת מחדל
                </Button>
              </div>
              <p className="text-xs text-gray-400 mt-2">PNG, JPG, SVG עד 2MB</p>
              {logoMsg && (
                <p className="text-xs mt-2 font-semibold" style={{ color: logoMsg.type === 'error' ? 'var(--ds-st-error)' : 'var(--ds-st-done)' }}>
                  {logoMsg.text}
                </p>
              )}
            </div>
          </div>
        </SectionCard>

        {isNative() && (
          <SectionCard title="גרסת האפליקציה">
            {appUpdate ? (
              <>
                <p className="text-sm text-gray-500 mb-3" style={{ lineHeight: 1.7 }}>
                  מותקן: <b>{appUpdate.current}</b>
                  {appUpdate.outdated ? <> · זמין: <b>{appUpdate.latest}</b></> : ' · זו הגרסה העדכנית'}
                  <br />
                  עדכוני המערכת עצמה מגיעים לבד — זה נוגע רק לאפליקציה.
                </p>
                {appUpdate.outdated && (
                  <>
                    {appUpdate.notes && (
                      <p className="text-sm mb-3" style={{ color: 'var(--ds-text)' }}>{appUpdate.notes}</p>
                    )}
                    <Button variant="primary" onClick={() => void openExternal(appUpdate.url)}>
                      הורדת העדכון
                    </Button>
                    <p className="text-xs text-gray-400 mt-2">
                      ההורדה נפתחת בדפדפן, ואז לוחצים על הקובץ ומתקינים מעל הקיים.
                      הנתונים והחנות המחוברת נשמרים.
                    </p>
                  </>
                )}
              </>
            ) : (
              <p className="text-sm text-gray-400">לא ניתן לבדוק גרסה כרגע.</p>
            )}
          </SectionCard>
        )}

        {isNative() && !branded && (
          <SectionCard title="החנות המחוברת">
            <p className="text-sm text-gray-500 mb-3" style={{ lineHeight: 1.7 }}>
              האפליקציה מחוברת למערכת אחת, לפי הקוד שהוזן בהתקנה. איפוס מחזיר את
              מסך הקוד — אין צורך להתקין מחדש.
            </p>
            <Button variant="outline" onClick={() => void resetStoreCode()}>
              החלפת חנות
            </Button>
          </SectionCard>
        )}

        <NotAvailable />
        {SHOW_LEGACY && (<>
        <SectionCard title="שפה ומטבע">
          <div className="grid grid-cols-1 gap-4" style={{ gridTemplateColumns: isTablet ? '1fr' : '1fr 1fr' }}>
            <div>
              <FieldLabel>שפת ממשק</FieldLabel>
              <TextInput value="עברית" disabled />
              <p className="text-xs text-gray-400 mt-1.5">רק עברית נתמכת כרגע</p>
            </div>
            <div>
              <FieldLabel>מטבע</FieldLabel>
              <TextInput value="שקל חדש (₪)" disabled />
              <p className="text-xs text-gray-400 mt-1.5">רק ₪ נתמך כרגע</p>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="פורמט תאריך">
          <FieldLabel>בחר פורמט</FieldLabel>
          <div className="flex flex-wrap gap-2">
            {DATE_FORMATS.map(fmt => (
              <button
                key={fmt}
                onClick={() => updatePref('dateFormat', fmt)}
                className="px-4 py-2 rounded-xl text-sm font-semibold border transition-all"
                style={{
                  borderColor: prefs.dateFormat === fmt ? 'var(--ds-action)' : 'var(--ds-border)',
                  background: prefs.dateFormat === fmt ? 'var(--ds-active-bg)' : 'white',
                  color: prefs.dateFormat === fmt ? 'var(--ds-action)' : 'var(--ds-text-2)',
                }}
              >
                {fmt}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-400 mt-3">
            דוגמה: {new Date().toLocaleDateString('he-IL')} → {
              prefs.dateFormat === 'DD/MM/YYYY' ? new Date().toLocaleDateString('he-IL') :
              prefs.dateFormat === 'MM/DD/YYYY' ? `${(new Date().getMonth()+1).toString().padStart(2,'0')}/${new Date().getDate().toString().padStart(2,'0')}/${new Date().getFullYear()}` :
              prefs.dateFormat === 'YYYY-MM-DD' ? new Date().toISOString().slice(0,10) :
              `${new Date().getDate().toString().padStart(2,'0')}.${(new Date().getMonth()+1).toString().padStart(2,'0')}.${new Date().getFullYear()}`
            }
          </p>
        </SectionCard>

        <SectionCard title="צבע ראשי">
          <FieldLabel>בחר צבע</FieldLabel>
          <div className="flex flex-wrap gap-3 mt-1">
            {COLOR_PRESETS.map(color => (
              <button
                key={color}
                onClick={() => updatePref('primaryColor', color)}
                className="w-10 h-10 rounded-xl transition-all"
                style={{
                  background: color,
                  outline: prefs.primaryColor === color ? `3px solid ${color}` : 'none',
                  outlineOffset: '2px',
                  boxShadow: prefs.primaryColor === color ? '0 0 0 1px white inset' : 'none',
                }}
                title={color}
              />
            ))}
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={prefs.primaryColor}
                onChange={e => updatePref('primaryColor', e.target.value)}
                className="w-10 h-10 rounded-xl border cursor-pointer"
                style={{ borderColor: 'var(--ds-border)', padding: '2px' }}
                title="צבע מותאם אישית"
              />
              <span className="text-xs text-gray-400">מותאם אישית</span>
            </div>
          </div>
          <div className="mt-4 flex items-center gap-3">
            <span className="text-sm text-gray-500">תצוגה מקדימה:</span>
            <div
              className="px-4 py-2 rounded-xl text-white text-sm font-bold"
              style={{ background: prefs.primaryColor }}
            >
              כפתור לדוגמה
            </div>
            <div
              className="px-3 py-2 rounded-xl text-sm font-bold border"
              style={{ borderColor: prefs.primaryColor, color: prefs.primaryColor }}
            >
              גבול לדוגמה
            </div>
          </div>
        </SectionCard>
        </>)}
      </div>
    ),

    // Every alert type with an on/off switch (approved mockup, 19.10). Replaces
    // the four placeholder toggles that saved nothing.
    notifications: <AlertSettingsPanel />,

    // The placeholder "ייצא הכל ל-Excel" used to live here, behind SHOW_LEGACY.
    // It is gone with the panel that replaced it: it produced a workbook holding
    // one header row and NO data under a button labelled "export everything", and
    // keeping that behind a flag next to a real backup means one future flip
    // resurrects a convincing, empty one. (It was correctly wired for the tablet
    // via saveOrShareFile — that was not the problem with it.)
    backup: <BackupPanel />,
    vat: LIVE_FEATURES.vatControl ? <VatControlPanel /> : <VatControlInactive />,

    employees: (
      <div className="space-y-5">
        {/* Add / Edit form */}
        {showEmpForm && (
          <SectionCard title={editingEmpId ? 'עריכת עובד' : 'הוספת עובד חדש'}>
            <div className="grid grid-cols-1 gap-4" style={{ gridTemplateColumns: isTablet ? '1fr' : '1fr 1fr' }}>
              <div>
                <FieldLabel>שם מלא *</FieldLabel>
                <TextInput
                  value={empForm.name}
                  onChange={v => setEmpForm(f => ({ ...f, name: v }))}
                  placeholder="שם מלא"
                />
              </div>
              <div>
                <FieldLabel>תפקיד</FieldLabel>
                <TextInput
                  value={empForm.role}
                  onChange={v => setEmpForm(f => ({ ...f, role: v }))}
                  placeholder="רכזת, מנהלת חשבונות..."
                />
              </div>
              <div>
                <FieldLabel>טלפון</FieldLabel>
                <TextInput
                  value={empForm.phone}
                  onChange={v => setEmpForm(f => ({ ...f, phone: v }))}
                  placeholder="050-0000000"
                  type="tel"
                />
              </div>
              <div>
                <Toggle
                  value={empForm.active}
                  onChange={v => setEmpForm(f => ({ ...f, active: v }))}
                  label="עובד/ת פעיל/ה"
                />
              </div>
            </div>
            <div
              className="flex justify-end gap-3 mt-5 pt-4 border-t"
              style={{ borderColor: 'var(--ds-row-line)' }}
            >
              <Button
                variant="outline"
                onClick={() => { setShowEmpForm(false); setEditingEmpId(null) }}
              >
                ביטול
              </Button>
              <Button
                variant="primary"
                onClick={saveEmp}
                disabled={!empForm.name.trim()}
              >
                {editingEmpId ? 'שמור שינויים' : 'הוסף עובד'}
              </Button>
            </div>
          </SectionCard>
        )}

        {/* Employee list */}
        <SectionCard>
          <div className="flex items-center justify-between mb-5">
            <Button variant="primary" onClick={openEmpAdd}>
              <Plus className="w-4 h-4" />
              הוסף עובד
            </Button>
            <h3 className="font-bold text-gray-700 text-base">
              רשימת עובדים {employees.length > 0 && `(${employees.length})`}
            </h3>
          </div>

          {empLoading ? (
            <div className="py-10 text-center">
              <div
                className="animate-spin rounded-full h-6 w-6 border-b-2 mx-auto"
                style={{ borderColor: 'var(--ds-action)' }}
              />
            </div>
          ) : employees.length === 0 ? (
            <div className="py-10 text-center">
              <Users className="w-10 h-10 mx-auto mb-2 text-gray-200" />
              <p className="text-gray-400 text-sm">אין עובדים — הוסף עובד ראשון</p>
            </div>
          ) : (
            <div className="space-y-2">
              {employees.map(emp => (
                <div
                  key={emp.id}
                  className="flex items-center justify-between p-3.5 rounded-xl border transition-colors"
                  style={{
                    borderColor: deletingEmpId === emp.id ? 'var(--ds-tint-error-line)' : 'var(--ds-border)',
                    background: deletingEmpId === emp.id ? 'var(--ds-tint-error)' : 'white',
                  }}
                >
                  {/* Info (right side in RTL) */}
                  <div className="text-right flex-1 min-w-0 mr-3">
                    <div className="flex items-center justify-end gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-gray-800">{emp.name}</span>
                      {emp.role && <span className="text-sm text-gray-400">· {emp.role}</span>}
                      {emp.phone && (
                        <span className="text-xs text-gray-400" dir="ltr">{emp.phone}</span>
                      )}
                      <span
                        className="text-xs px-2 py-0.5 rounded-full font-bold"
                        style={{
                          background: emp.active ? 'var(--ds-tint-done-2)' : 'var(--ds-tag-bg)',
                          color: emp.active ? 'var(--ds-st-done)' : 'var(--ds-muted)',
                        }}
                      >
                        {emp.active ? 'פעיל' : 'לא פעיל'}
                      </span>
                    </div>
                  </div>

                  {/* Actions (left side in RTL) */}
                  <div className="flex items-center gap-2 flex-shrink-0">
                    {deletingEmpId === emp.id ? (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setDeletingEmpId(null)}
                        >
                          ביטול
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => confirmDeleteEmp(emp.id)}
                        >
                          מחק
                        </Button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => openEmpEdit(emp)}
                          className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors"
                          style={{ background: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)' }}
                          title="עריכה"
                          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--ds-border)' }}
                          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'var(--ds-tag-bg)' }}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setDeletingEmpId(emp.id)}
                          className="w-8 h-8 rounded-lg flex items-center justify-center transition-colors"
                          style={{ background: 'var(--ds-tint-error-2)', color: 'var(--ds-st-error)' }}
                          title="מחק"
                          onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--ds-tint-error-line)' }}
                          onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'var(--ds-tint-error-2)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>
    ),

    matching: (
      <div className="space-y-5">
        <MatchingStartPanel />
        <MatchingCenter onNavigate={onNavigate} initialTab={matchingTab} onTabChange={onMatchingTab} />
      </div>
    ),

    categories: <CategoriesManager />,
    bizbox:     <BizboxTemplateManager />,
  }

  return (
    <div className="space-y-6" style={{ direction: 'rtl' }}>
      <div>
        <p className="text-gray-500 text-sm mt-0.5">ניהול פרופיל, העדפות והתראות המערכת</p>
      </div>

      {/* Tab bar */}
      <div
        className="flex bg-white rounded-2xl shadow-sm border overflow-hidden"
        style={{ borderColor: 'var(--ds-border)' }}
      >
        {/* Bizibox export is one of the integrations the top tier sells, so the
            tab follows the same catalogue as the rest of the app. */}
        {TABS.filter(({ id }) => (id !== 'bizbox' || tierAllowsIntegrations()) ).map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            className="flex-1 flex flex-col items-center gap-1.5 py-4 transition-all relative"
            style={{
              background: activeTab === id ? 'var(--ds-active-bg)' : 'white',
              color: activeTab === id ? 'var(--ds-action)' : 'var(--ds-muted)',
              borderBottom: activeTab === id ? '2px solid var(--ds-action)' : '2px solid transparent',
            }}
          >
            <Icon className="w-5 h-5" />
            <span className="text-xs font-bold">{label}</span>
          </button>
        ))}
      </div>

      {/* Tab content */}
      {tabContent[activeTab]}

      <SaveToast visible={toastVisible} />
    </div>
  )
}
