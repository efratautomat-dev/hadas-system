// ─── "Saved — but…" ──────────────────────────────────────────────────────────
//
// hadas-api answers a write that succeeded only in part with `warning` /
// `warnings[]` (the order was saved but its tracking row was not linked; the
// invoice was deleted but its Drive file was not trashed…). Until 29.11.2026
// nearly every hook dropped those words on the floor. api.ts now hands every
// one it sees to this module, and <ServerWarnings/> (Layout and the employee
// dashboard) shows them — one place, every route, no hook has to remember.

type Listener = (w: string[]) => void
const listeners = new Set<Listener>()

export function publishWarnings(list: string[]): void {
  const clean = list.map(s => String(s ?? '').trim()).filter(Boolean)
  if (clean.length === 0) return
  for (const l of listeners) l(clean)
}

export function subscribeWarnings(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** Pull `warning` / `warnings` out of any API reply. */
export function warningsOf(reply: unknown): string[] {
  if (!reply || typeof reply !== 'object') return []
  const r = reply as { warning?: unknown; warnings?: unknown }
  const out: string[] = []
  if (typeof r.warning === 'string') out.push(r.warning)
  if (Array.isArray(r.warnings)) out.push(...r.warnings.filter((w): w is string => typeof w === 'string'))
  return out
}
