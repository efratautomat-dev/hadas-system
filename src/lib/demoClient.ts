// ─── STUBBED SUPABASE CLIENT (demo mode only) ────────────────────────────────
// A drop-in replacement for the real supabase-js client that serves the
// fictitious demo dataset entirely from memory. It implements just enough of the
// query-builder, auth and storage surface that this app touches, so every hook
// and component keeps working with ZERO network calls to Supabase.
//
// Reads return seed rows; writes are accepted and resolved as no-ops. Auth
// reports the fictitious "דנה לוי" user so the full UI renders with no login; the
// ROLE that user carries comes from demoGate (manager by default, employee when the
// visitor picks it at the demo door).

import { demoTables, demoUser } from '../data/demoData'
import { getDemoRole } from './demoGate'
import { demoHandledRows } from './demoWrites'
import { hydrateDemoTables, persistDemoTables } from './demoPersist'
import {
  deleteSettings,
  fileToDataUrl,
  hydrateAppSettings,
  putUpload,
  resolveUpload,
  upsertSetting,
} from './demoSettings'

// Replay this session's settings writes (a logo the visitor uploaded) before any
// hook reads the table.
hydrateAppSettings()
// …and this tab's earlier writes, so a role switch (which reloads) keeps what was
// done on the other side. See demoPersist.ts.
hydrateDemoTables()

type Row = Record<string, unknown>

// A thenable query builder: every filter/order method returns the builder so
// chains like .select().eq().order() work, and awaiting it resolves to the
// Supabase-shaped { data, error }. single()/maybeSingle() resolve to one row.
function query(rows: Row[], table = '') {
  // `.eq()` FILTERS, it does not just return the builder.
  //
  // Every other stub here is a no-op because the hooks that use them filter in
  // the client after the read. supplier_notes is the first query that relies on
  // the DATABASE to narrow rows — and with eq() ignored it showed one supplier's
  // notes under every supplier. A filter that silently matches everything is
  // worse than one that throws.
  let filtered = rows
  const eqFilter = (col: string, val: unknown) => {
    filtered = filtered.filter(r => {
      const v = (r as Record<string, unknown>)[col]
      // Loose compare: demo ids are strings, some callers pass numbers.
      return v === val || String(v ?? '') === String(val ?? '')
    })
    return builder
  }
  // `delete()` only marks intent — supabase-js applies it when the chain is
  // awaited, after the .eq() filters have narrowed the rows. Doing it any earlier
  // would delete the whole table on the first call.
  let pendingDelete = false
  // An alert's status IS a real write in the demo (28.11.2026): opening an alert
  // makes it נקראה and "סמן כטופל" hides it, and both must survive the next
  // reload of the feed — otherwise the bell count she is testing jumps back.
  // Applied when awaited, after .eq() has narrowed the rows, like delete().
  let pendingUpdate: Row | null = null

  const thenable = () => {
    if (pendingDelete) {
      pendingDelete = false
      if (table === 'app_settings') deleteSettings(filtered)
    }
    if (pendingUpdate) {
      const patch = pendingUpdate
      pendingUpdate = null
      // `read` never downgrades a handled alert (the hook's .neq, a no-op here).
      for (const r of filtered) {
        if (patch.status === 'read' && r.status === 'resolved') continue
        Object.assign(r, patch)
      }
      persistDemoTables()
    }
    return Promise.resolve({ data: filtered, error: null })
  }
  const builder: Record<string, unknown> = {
    select: () => builder,
    order: () => builder,
    eq: (col: string, val: unknown) => eqFilter(col, val),
    neq: () => builder,
    is: () => builder,
    in: () => builder,
    gt: () => builder,
    gte: () => builder,
    lt: () => builder,
    lte: () => builder,
    like: () => builder,
    ilike: () => builder,
    or: () => builder,
    not: () => builder,
    contains: () => builder,
    range: () => builder,
    limit: () => builder,
    single: () => Promise.resolve({ data: filtered[0] ?? null, error: null }),
    maybeSingle: () => Promise.resolve({ data: filtered[0] ?? null, error: null }),
    insert: () => Promise.resolve({ data: filtered[0] ?? null, error: null }),
    update: (patch: Row) => { if (table === 'alerts') pendingUpdate = patch; return builder },
    // app_settings is the one table whose writes are real in demo mode — the logo
    // upload lands here, and a demo that claims to have saved a logo it discarded
    // is worse than one without the button. See src/lib/demoSettings.ts.
    upsert: (payload: Row | Row[]) => {
      if (table !== 'app_settings') return Promise.resolve({ data: null, error: null })
      const rows = Array.isArray(payload) ? payload : [payload]
      const written = rows.map((r) => upsertSetting(r))
      return Promise.resolve({ data: written, error: null })
    },
    delete: () => { pendingDelete = true; return builder },
    then: (onF: unknown, onR: unknown) =>
      thenable().then(onF as never, onR as never),
    catch: (onR: unknown) => thenable().catch(onR as never),
    finally: (onF: unknown) => thenable().finally(onF as never),
  }
  return builder
}

export function createDemoClient() {
  return {
    // Alias role-aware masking views (invoices_v / suppliers_v / delivery_notes_v)
    // back to their base demo dataset — demo mode has no roles/RLS to enforce.
    //
    // `allowed_users` is the one table that is built per-call rather than served
    // from the static seed: useAuth.fetchRole() reads it to decide manager vs
    // employee, and in the standalone demo that answer is whatever role the visitor
    // picked at the door. Serving it live is what makes the role switcher work
    // without a single change to useAuth, ProtectedRoute or any screen.
    from: (table: string) =>
      table === 'allowed_users'
        ? query([{ email: demoUser.email, role: getDemoRole() }], table)
        // The "טופל" marks live in demoWrites, not in the seed — served live so a
        // reader that reloads after the click sees the click.
        : table === 'note_handled'
        ? query(demoHandledRows(), table)
        : query(demoTables[table] ?? demoTables[table.replace(/_v$/, '')] ?? [], table),

    auth: {
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        // Mimic supabase-js: replay INITIAL_SESSION asynchronously with the
        // injected demo manager so useAuth resolves straight into the app.
        setTimeout(() => cb('INITIAL_SESSION', { user: demoUser }), 0)
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
      getSession: () =>
        Promise.resolve({ data: { session: { user: demoUser } }, error: null }),
      getUser: () =>
        Promise.resolve({ data: { user: demoUser }, error: null }),
      signInWithOtp: () => Promise.resolve({ data: {}, error: null }),
      signOut: () => Promise.resolve({ error: null }),
    },

    storage: {
      from: () => ({
        // Return the path as-is — demo documents are real bundled URLs, so the
        // preview iframe can load them directly without signing anything. A file
        // the visitor uploaded in this session resolves to its data: URL instead.
        createSignedUrl: (path: string) =>
          Promise.resolve({ data: { signedUrl: resolveUpload(path) }, error: null }),
        getPublicUrl: (path: string) => ({ data: { publicUrl: resolveUpload(path) } }),
        // Keeps the bytes, so an uploaded logo actually appears on screen instead
        // of the app reporting a success it did not have.
        upload: async (path: string, file: Blob) => {
          try {
            putUpload(path, await fileToDataUrl(file))
          } catch {
            return { data: null, error: { message: 'שגיאה בקריאת הקובץ' } }
          }
          return { data: { path }, error: null }
        },
        download: () => Promise.resolve({ data: null, error: null }),
        remove: () => Promise.resolve({ data: null, error: null }),
      }),
    },
  }
}
