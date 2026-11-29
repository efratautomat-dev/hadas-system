#!/usr/bin/env node
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  restore-backup.mjs — put a Drive backup folder back into a Supabase DB    ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// Input: ONE backup folder from Drive (גיבויים/<date>), downloaded and unzipped
// to a local directory. It must hold `_manifest.json` — the manifest is uploaded
// LAST by backup-run, so a folder without one is a run that died mid-upload and
// is refused here.
//
// Target: the project named by TARGET_SUPABASE_URL + TARGET_SERVICE_ROLE_KEY.
// Nothing is read from .env — the target is always typed on purpose.
//
//   node scripts/restore-backup.mjs <folder>                       # DRY RUN (default): checks only, writes nothing
//   node scripts/restore-backup.mjs <folder> --apply --confirm=<project-ref>
//   node scripts/restore-backup.mjs <folder> --apply --confirm=<project-ref> --wipe
//   … --skip-missing-columns   leave out backup columns the target no longer has
//                              (e.g. a column a newer migration dropped). Each one
//                              is named in the output; nothing is skipped silently.
//
// Guards, in order — each one stops the run before the first write:
//   1. the manifest exists and every <table>.json holds the row count it promises
//   2. --confirm must equal the project ref in TARGET_SUPABASE_URL (you type the
//      name of the database you are about to overwrite)
//   3. RESTORE_FORBIDDEN_REFS (comma list, e.g. the production ref) — refused outright
//   4. every column in the backup exists in the target (a schema gap fails here,
//      not halfway through the inserts)
//   5. a target table that already has rows is refused unless --wipe
//
// What it does NOT restore (see BACKUP_GAPS in the manifest): auth.users (logins),
// Storage files, Drive documents. Rows that point at a file keep their link; the
// file opens only where that file exists.
//
// Writes go through PostgREST with the service-role key: inserts in the manifest's
// restoreOrder (FK-safe), 500 rows a request. A column that references ITS OWN
// table (orders.carried_by) is inserted NULL and set in a second pass, because a
// row may point at one that comes later.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const args = process.argv.slice(2)
const folder = args.find(a => !a.startsWith('--'))
const APPLY = args.includes('--apply')
const WIPE = args.includes('--wipe')
const SKIP_MISSING = args.includes('--skip-missing-columns')
const CONFIRM = (args.find(a => a.startsWith('--confirm=')) ?? '').slice('--confirm='.length)
const CHUNK = 500

function die(msg) { console.error(`\n✗ ${msg}\n`); process.exit(1) }

if (!folder) die('usage: node scripts/restore-backup.mjs <backup-folder> [--apply --confirm=<project-ref> [--wipe]]')

const URL_ = (process.env.TARGET_SUPABASE_URL ?? '').replace(/\/+$/, '')
const KEY = process.env.TARGET_SERVICE_ROLE_KEY ?? ''
if (!URL_ || !KEY) die('TARGET_SUPABASE_URL and TARGET_SERVICE_ROLE_KEY must be set (on purpose — nothing is taken from .env)')
// A local PostgREST (http://localhost:<port>) is accepted as ref "local" — that is
// how this script itself is tested, against a throwaway container.
const ref = (URL_.match(/^https:\/\/([a-z0-9]+)\.supabase\.co$/) ?? [])[1]
  ?? (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(URL_) ? 'local' : undefined)
if (!ref) die(`TARGET_SUPABASE_URL does not look like https://<ref>.supabase.co: ${URL_}`)
const forbidden = (process.env.RESTORE_FORBIDDEN_REFS ?? '').split(',').map(s => s.trim()).filter(Boolean)
if (forbidden.includes(ref)) die(`target ${ref} is in RESTORE_FORBIDDEN_REFS — refused`)

const H = { apikey: KEY, Authorization: `Bearer ${KEY}` }
// Supabase serves PostgREST under /rest/v1; a bare local PostgREST at the root.
const REST = ref === 'local' ? URL_ : `${URL_}/rest/v1`

async function rest(path, init = {}) {
  const res = await fetch(`${REST}/${path}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } })
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path.split('?')[0]} → ${res.status} ${(await res.text()).slice(0, 300)}`)
  return res
}

// ── 1. The backup itself ────────────────────────────────────────────────────
let manifest
try { manifest = JSON.parse(await readFile(join(folder, '_manifest.json'), 'utf8')) }
catch { die(`no readable _manifest.json in ${folder} — an incomplete backup (or the wrong folder)`) }

const order = manifest.restoreOrder ?? []
const census = new Map((manifest.tables ?? []).map(t => [t.table, t]))
if (!order.length) die('manifest has no restoreOrder')
for (const t of census.keys()) if (!order.includes(t)) die(`table ${t} is in the backup but not in restoreOrder`)

const data = new Map()
for (const table of order) {
  if (!census.has(table)) { console.log(`  · ${table}: not in this backup — skipped`); continue }
  let file
  try { file = JSON.parse(await readFile(join(folder, `${table}.json`), 'utf8')) }
  catch { die(`${table}.json missing or unreadable`) }
  const rows = file.rows ?? []
  if (rows.length !== file.rowCount || rows.length !== census.get(table).rows)
    die(`${table}: file holds ${rows.length} rows, its header says ${file.rowCount}, the manifest says ${census.get(table).rows}`)
  data.set(table, rows)
}
console.log(`\nבגיבוי: ${manifest.runDate} · ${manifest.totalRows} שורות · ${data.size} טבלאות`)
if (manifest.warnings?.length) console.log(`  אזהרות מזמן הגיבוי: ${manifest.warnings.join(' | ')}`)

// ── 2. The target's schema (PostgREST OpenAPI) ─────────────────────────────
const spec = await (await rest('', { headers: { Accept: 'application/openapi+json' } })).json()
const defs = spec.definitions ?? {}
const selfRefs = new Map()     // table → columns that reference the same table
const problems = []
for (const [table, rows] of data) {
  const def = defs[table]
  if (!def) { problems.push(`${table}: no such table in the target`); continue }
  const cols = new Set(Object.keys(def.properties ?? {}))
  const backupCols = new Set(rows.flatMap(r => Object.keys(r)))
  const missing = [...backupCols].filter(c => !cols.has(c))
  if (missing.length) {
    if (SKIP_MISSING) {
      console.log(`  ⚠ ${table}: עמודות שבגיבוי ואין ביעד — לא ישוחזרו: ${missing.join(', ')}`)
      data.set(table, rows.map(r => { const c = { ...r }; for (const m of missing) delete c[m]; return c }))
    } else problems.push(`${table}: columns in the backup but not in the target: ${missing.join(', ')}`)
  }
  const self = Object.entries(def.properties ?? {})
    .filter(([, p]) => (p.description ?? '').includes(`<fk table='${table}'`)).map(([c]) => c)
  if (self.length) selfRefs.set(table, self)
}
if (problems.length) die(`the target's schema does not match the backup — run the missing migrations on it first (or, for columns a newer migration dropped, --skip-missing-columns):\n  ${problems.join('\n  ')}`)

// ── 3. What is already there ───────────────────────────────────────────────
async function countOf(table) {
  const res = await rest(`${table}?select=*&limit=1`, { method: 'HEAD', headers: { Prefer: 'count=exact' } })
  return Number((res.headers.get('content-range') ?? '*/0').split('/')[1] ?? 0)
}
console.log(`\nיעד: ${ref}`)
const before = new Map()
for (const table of data.keys()) {
  before.set(table, await countOf(table))
  console.log(`  ${table.padEnd(26)} בגיבוי ${String(data.get(table).length).padStart(6)} · ביעד עכשיו ${String(before.get(table)).padStart(6)}${selfRefs.has(table) ? `  (הפניה עצמית: ${selfRefs.get(table).join(', ')})` : ''}`)
}
const occupied = [...before].filter(([, n]) => n > 0).map(([t]) => t)

if (!APPLY) {
  console.log(`\n✓ בדיקה בלבד — לא נכתב כלום.${occupied.length ? `\n  לטבלאות האלה יש כבר שורות ביעד, ושחזור יצטרך --wipe: ${occupied.join(', ')}` : ''}`)
  console.log(`  לשחזור: אותה פקודה עם --apply --confirm=${ref}${occupied.length ? ' --wipe' : ''}\n`)
  process.exit(0)
}
if (CONFIRM !== ref) die(`--confirm=${CONFIRM || '(empty)'} does not match the target ${ref}. Type the ref of the database you mean to overwrite.`)
if (occupied.length && !WIPE) die(`these target tables already have rows: ${occupied.join(', ')}. Add --wipe to replace them (everything in them is deleted).`)

// ── 4. Wipe (reverse order, so children go before parents) ─────────────────
if (WIPE) {
  for (const table of [...data.keys()].reverse()) {
    if (!before.get(table)) continue
    const anyCol = Object.keys(defs[table].properties)[0]
    // A filter is required by PostgREST for DELETE; "<col> is null OR not null" is every row.
    await rest(`${table}?or=(${anyCol}.is.null,${anyCol}.not.is.null)`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } })
    console.log(`  נמחק: ${table}`)
  }
}

// ── 5. Insert, then the self-references ─────────────────────────────────────
for (const [table, rows] of data) {
  const self = selfRefs.get(table) ?? []
  const pk = Object.entries(defs[table].properties).find(([, p]) => (p.description ?? '').includes('<pk/>'))?.[0]
  if (self.length && !pk) die(`${table} has a self-reference but no primary key visible — cannot do the second pass`)
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK).map(r => {
      if (!self.length) return r
      const c = { ...r }; for (const col of self) c[col] = null; return c
    })
    await rest(table, { method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(chunk) })
  }
  let patched = 0
  for (const r of rows) {
    const set = Object.fromEntries(self.filter(c => r[c] != null).map(c => [c, r[c]]))
    if (!Object.keys(set).length) continue
    await rest(`${table}?${pk}=eq.${encodeURIComponent(r[pk])}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(set) })
    patched++
  }
  console.log(`  ✓ ${table}: ${rows.length}${patched ? ` (+${patched} הפניות עצמיות)` : ''}`)
}

// ── 6. Count again ─────────────────────────────────────────────────────────
let bad = 0
for (const [table, rows] of data) {
  const n = await countOf(table)
  if (n !== rows.length) { bad++; console.log(`  ✗ ${table}: בגיבוי ${rows.length}, ביעד ${n}`) }
}
if (bad) die(`${bad} tables do not match the backup after the restore`)
console.log(`\n✓ השחזור הושלם: כל ${data.size} הטבלאות זהות בספירה לגיבוי.\n`)
