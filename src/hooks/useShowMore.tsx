import { useState } from 'react'

/** How many rows a long list renders at first, and per "הצג עוד". */
export const SHOW_STEP = 100

/**
 * "הצג עוד 100" for a long list.
 *
 * Every row of every list was rendered at once — thousands of rows of invoices,
 * payments or alerts on a tablet is seconds of layout on every keystroke and
 * every refresh. The DATA is still complete (filters, counts and totals still
 * see every row); only the rendering is paged.
 *
 * `resetKey` is anything that changes what the list MEANS (a filter, a search):
 * when it changes the list starts again from the first page, because "row 300
 * of the old filter" means nothing in the new one. Implemented as state derived
 * during render (React's documented pattern), not an effect.
 */
export function useShowMore(resetKey: string) {
  const [limit, setLimit] = useState(SHOW_STEP)
  const [key, setKey] = useState(resetKey)
  if (key !== resetKey) {
    setKey(resetKey)
    setLimit(SHOW_STEP)
  }
  /** Plain function, not a hook: safe to call after an early return. */
  const apply = <T,>(rows: T[]) => {
    const visible = rows.length > limit ? rows.slice(0, limit) : rows
    const rest = rows.length - visible.length
    const more = rest > 0 ? (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '14px 0' }}>
        <button
          type="button"
          onClick={() => setLimit(l => l + SHOW_STEP)}
          className="font-bold"
          style={{
            minHeight: 44, padding: '0 22px', borderRadius: 12, cursor: 'pointer', fontFamily: 'inherit',
            border: '1px solid var(--brand-primary)', background: 'white', color: 'var(--brand-primary)', fontSize: '14.5px',
          }}
        >
          הצג עוד {Math.min(SHOW_STEP, rest)} · נותרו {rest}
        </button>
      </div>
    ) : null
    return { visible, more }
  }
  return { apply }
}
