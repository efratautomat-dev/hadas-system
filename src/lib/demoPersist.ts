// ─── The demo's data, kept across a reload (demo mode only) ──────────────────
//
// The demo's tables live in memory, and the role switcher reloads the page —
// so everything done as the employee vanished the moment the manager looked.
// The one journey the notes, the 👍 and the customer orders exist for ("she
// writes it on the floor, the owner reads it in the office") could not be shown
// at all.
//
// So every applied write snapshots the tables into sessionStorage, and the next
// load replays them over the seed. Per TAB, like the password gate: a new visitor
// in a new tab still starts from the seeded story, and "איפוס הדמו" brings it
// back in this one.
//
// Safe by construction:
//   • every storage access is wrapped — privacy mode or a full quota costs the
//     persistence, never the demo;
//   • a snapshot taken against a DIFFERENT seed (a new deploy changed the story)
//     is discarded rather than merged, because half-old rows are worse than none;
//   • app_settings is not here — it already has its own store (demoSettings.ts),
//     and allowed_users is served live from the role switcher.

import { demoTables } from '../data/demoData'
import { forgetDnSeen } from './dnSeen'
import { demoHandled } from './demoWrites'

type Row = Record<string, unknown>

const KEY = 'hadas-demo-db-v1'
const SETTINGS_KEYS = ['hadas-demo-app-settings', 'hadas-demo-uploads']
const SKIP = new Set(['app_settings', 'allowed_users'])

interface Snapshot { fp: string; tables: Record<string, Row[]>; handled: [string, Row][] }

/** A cheap fingerprint of the seed — enough to tell "same story" from "new deploy". */
function fingerprint(): string {
  let h = 5381
  for (const name of Object.keys(demoTables).sort()) {
    if (SKIP.has(name)) continue
    const text = name + JSON.stringify(demoTables[name])
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  }
  return String(h >>> 0)
}

// Taken once, at module load, BEFORE any replay — this is the seed's own print.
const SEED_FP = fingerprint()

/** Replay this tab's earlier writes over the seed. Call before any hook reads. */
export function hydrateDemoTables(): void {
  let snap: Snapshot | null
  try {
    const raw = sessionStorage.getItem(KEY)
    snap = raw ? (JSON.parse(raw) as Snapshot) : null
  } catch { snap = null }
  if (!snap || snap.fp !== SEED_FP || typeof snap.tables !== 'object') return
  for (const [name, rows] of Object.entries(snap.tables)) {
    const live = demoTables[name]
    if (!live || !Array.isArray(rows) || SKIP.has(name)) continue
    // In place: the arrays are shared by reference across the demo modules.
    live.length = 0
    live.push(...rows)
  }
  demoHandled.clear()
  for (const [k, v] of snap.handled ?? []) demoHandled.set(k, v)
}

/** Snapshot the tables after a write. Silent on failure — memory still holds it. */
export function persistDemoTables(): void {
  try {
    const tables: Record<string, Row[]> = {}
    for (const [name, rows] of Object.entries(demoTables)) if (!SKIP.has(name)) tables[name] = rows
    const snap: Snapshot = { fp: SEED_FP, tables, handled: [...demoHandled.entries()] }
    sessionStorage.setItem(KEY, JSON.stringify(snap))
  } catch {
    /* quota or privacy mode — this tab keeps working from memory */
  }
}

/** Back to the seeded story: drop this tab's writes (and settings) and reload. */
export function resetDemo(): void {
  try {
    sessionStorage.removeItem(KEY)
    for (const k of SETTINGS_KEYS) sessionStorage.removeItem(k)
  } catch { /* nothing stored, nothing to clear */ }
  forgetDnSeen()
  window.location.reload()
}

/** Whether this tab has written anything since the seed — the reset is offered only then. */
export function demoHasChanges(): boolean {
  try { return !!sessionStorage.getItem(KEY) } catch { return false }
}
