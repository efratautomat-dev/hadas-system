import { useCallback, useEffect, useSyncExternalStore } from 'react'

// ── "חדש" on a newly linked delivery note (owner, 28.11) ─────────────────────
//
// The approvals are gone: a link — hers or the matching rule's — is final. What
// she asked for instead is that a note linked since she last looked is not
// missed: it rises to the top of the lists and carries a small dot, in the
// ledger too, until she has opened it.
//
// Kept per browser (localStorage), on purpose: "have I seen this" is a fact
// about the person at this screen, not about the record, and it needs no table.
// The seen mark is the note's LINK SIGNATURE (its invoice ids), so a note that
// is unlinked and linked to another invoice is new again.
//
// The first time a browser meets this, everything already linked counts as
// seen — otherwise every link ever made would wear a dot on day one.

const KEY = 'hadas.dnSeen'
type Store = { seeded: boolean; seen: Record<string, string> }

let store: Store = load()
const listeners = new Set<() => void>()

function load(): Store {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const v = JSON.parse(raw) as Partial<Store>
      return { seeded: !!v.seeded, seen: v.seen ?? {} }
    }
  } catch { /* private mode / blocked storage — nothing remembered */ }
  return { seeded: false, seen: {} }
}
function save(next: Store) {
  store = next
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* see load() */ }
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const snapshot = () => store

type LinkRow = { deliveryNoteId: string; invoiceId: string }

/** "inv_1|inv_7" — what this note is linked to right now ('' = nothing). */
function signatures(links: LinkRow[]): Map<string, string> {
  const by = new Map<string, string[]>()
  for (const l of links) {
    const a = by.get(l.deliveryNoteId) ?? []
    a.push(l.invoiceId)
    by.set(l.deliveryNoteId, a)
  }
  return new Map([...by].map(([k, v]) => [k, [...v].sort().join('|')]))
}

/**
 * `isNew(noteId)` — linked, and not since opened here. `markSeen(noteId)` —
 * called when she opens the note (its page, or its ledger row).
 * `loaded` = the link table has been read (seeding waits for it).
 */
export function useDnSeen(links: LinkRow[], loaded: boolean) {
  const s = useSyncExternalStore(subscribe, snapshot, snapshot)
  const sigs = signatures(links)
  const sigKey = [...sigs].map(([k, v]) => `${k}:${v}`).join(',')

  useEffect(() => {
    if (!loaded || store.seeded) return
    save({ seeded: true, seen: Object.fromEntries(signatures(links)) })
    // sigKey stands for `links`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, sigKey])

  const isNew = useCallback((noteId: string) => {
    if (!s.seeded) return false
    const sig = sigs.get(noteId)
    return !!sig && s.seen[noteId] !== sig
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, sigKey])

  const markSeen = useCallback((noteId: string) => {
    const sig = signatures(links).get(noteId)
    if (!sig || store.seen[noteId] === sig) return
    save({ ...store, seen: { ...store.seen, [noteId]: sig } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sigKey])

  return { isNew, markSeen }
}
