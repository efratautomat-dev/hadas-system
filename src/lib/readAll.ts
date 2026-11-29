import { DEMO_MODE } from './demo'

// ─── Every row, not the first 1000 ───────────────────────────────────────────
//
// PostgREST answers at most 1000 rows to a request, and says nothing when it
// stops. A hook that read `invoices_v` with a plain select got 1000 rows the day
// the table held 1001 — a list, a total and a balance short by one invoice, and
// no error anywhere. The backend learnt this long ago (hadas-api fetchAll,
// backup-read); the screens had not.
//
// `build` must return a FRESH query each call (a builder is spent by awaiting
// it), already ordered. The order must be TOTAL — end it with a unique column
// such as `id` — or a row can land on two pages and another on none.

const PAGE = 1000

interface PageResult<T> { data: T[] | null; error: { message: string } | null }

export async function readAll<T = Record<string, unknown>>(
  build: () => { range: (from: number, to: number) => PromiseLike<PageResult<T>> } & PromiseLike<PageResult<T>>,
): Promise<PageResult<T>> {
  // The demo client holds a few dozen rows and has no .range().
  if (DEMO_MODE) return await build()
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1)
    if (error) return { data: null, error }
    out.push(...(data ?? []))
    if (!data || data.length < PAGE) return { data: out, error: null }
  }
}
