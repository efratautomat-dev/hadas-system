// ─── One request per question ────────────────────────────────────────────────
//
// Every hook reads its own table, and there is no provider tree: the home screen
// mounted ~25 reads, several of them the SAME read (invoices from three hooks,
// payments from four, suppliers' names from five), and the periodic refresh
// re-ran all of them at once. Measured on the supplier card: invoices fetched 3
// times, payments ~4, per load and per tick.
//
// This sits under the Supabase client (its `global.fetch`) and under api.ts's
// GETs, so it catches every one of them without touching a hook:
//
//   • identical GETs IN FLIGHT share one network request;
//   • a finished GET answers identical GETs for SHARE_MS more — long enough to
//     cover a screen mounting, or a refresh tick fanning out to every hook,
//     and far shorter than anything a person could act within;
//   • ANY write (a non-GET through the client) and every dataBus notify()
//     empties it, so a read after a save is never served from before the save.
//
// "Identical" = same method, URL, and the headers that change the answer
// (Authorization — another user is another answer; Accept / Range / Prefer —
// a single row, a page, or a count is a different answer to the same URL).
//
// Each caller gets its OWN Response built from the shared bytes: a Response body
// can be read once, and one hook consuming it must not leave the next an empty
// stream.

const SHARE_MS = 3000

interface Entry { at: number; settled: boolean; p: Promise<{ status: number; statusText: string; headers: [string, string][]; body: ArrayBuffer }> }
const cache = new Map<string, Entry>()

/** Forget everything. Called on every write and every dataBus notify. */
export function clearReadCache(): void {
  cache.clear()
}

function keyOf(method: string, url: string, headers: Headers): string {
  const h = (n: string) => headers.get(n) ?? ''
  return [method, url, h('authorization'), h('apikey'), h('accept'), h('range'), h('prefer'), h('accept-profile')].join('\u0001')
}

export async function sharedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    // A write: whatever was read before it may be what it just changed.
    clearReadCache()
    return fetch(input, init)
  }
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  const key = keyOf(method, url, headers)

  const now = Date.now()
  let entry = cache.get(key)
  if (entry && entry.settled && now - entry.at > SHARE_MS) {
    cache.delete(key)
    entry = undefined
  }
  if (!entry) {
    const p = fetch(input, init).then(async (res) => ({
      status: res.status,
      statusText: res.statusText,
      headers: [...res.headers.entries()],
      body: await res.arrayBuffer(),
    }))
    const created: Entry = { at: now, settled: false, p }
    cache.set(key, created)
    p.then(
      (r) => {
        created.settled = true
        created.at = Date.now()
        // A failure is not an answer worth sharing: the next caller asks again.
        if (r.status >= 400 && cache.get(key) === created) cache.delete(key)
      },
      () => { if (cache.get(key) === created) cache.delete(key) },
    )
    entry = created
  }
  const r = await entry.p
  // 204 / 304 must not carry a body, or the Response constructor throws.
  const bodyless = r.status === 204 || r.status === 304 || method === 'HEAD'
  return new Response(bodyless ? null : r.body.slice(0), { status: r.status, statusText: r.statusText, headers: r.headers })
}
