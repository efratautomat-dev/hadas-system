import { DEMO_MODE } from './demo'
import { publishWarnings, warningsOf } from './serverWarnings'
import { applyDemoWrite, demoCapture } from './demoWrites'
import { persistDemoTables } from './demoPersist'
import { supabase } from './supabase'
import { notify, resourcesFor } from './dataBus'
import { sharedFetch } from './sharedFetch'

const BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/hadas-api`

async function call(method: string, path: string, body?: unknown): Promise<unknown> {
  // Demo mode: never hit the network. Accept the write and echo a synthetic id
  // so optimistic UI flows (e.g. supplier create) keep working on fake data.
  if (DEMO_MODE) {
    // The demo APPLIES what the screens write, to its in-memory tables — notes,
    // the pipeline gestures, and (06.11) the records themselves: a supplier, an
    // invoice edit, a payment, a return. A demo that answers "נשמר" and shows
    // nothing teaches that the system loses what you type, and the shop writes
    // its procedures against this demo. The tables persist per tab, so a role
    // switch keeps them, and "איפוס הדמו" restores the seeded story
    // (src/lib/demoPersist.ts).
    const applied = applyDemoWrite(method, path, body)
    if (applied) {
      // Demo writes mutate in-memory tables, so every other screen holding a copy
      // must be told — the same wire the real path uses, for the same reason.
      if (method !== 'GET') { persistDemoTables(); notify(resourcesFor(path)) }
      return applied
    }
    console.warn(`[DEMO MODE] stubbed ${method} ${path} — no network call`)
    return { id: `demo-${Date.now()}` }
  }
  // hadas-api authenticates the frontend via the logged-in user's Supabase JWT.
  // Pull a fresh access token from the current session on every request.
  const { data: { session } } = await supabase.auth.getSession()
  const token = session?.access_token
  if (!token) throw new Error('לא מחוברת — יש להתחבר מחדש כדי לבצע את הפעולה')
  // GETs share one request with identical GETs (sharedFetch); writes clear it.
  const res = await sharedFetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  // hadas-api reports failures as { error: string }; fall back to the status when
  // the body is empty or shaped differently.
  if (!res.ok) throw new Error((data as { error?: string })?.error ?? `HTTP ${res.status}`)
  // Announce the write. Every hook reading a touched resource reloads, so a change
  // made on one screen is true on all of them — the difference between a system
  // with one source of truth and several screens that each remember something.
  if (method !== 'GET') notify(resourcesFor(path))
  // "Saved, but…" — every route's partial-success words reach the screen.
  publishWarnings(warningsOf(data))
  return data
}

export const api = {
  get:    (path: string)                => call('GET',    path),
  post:   (path: string, body: unknown) => call('POST',   path, body),
  put:    (path: string, body: unknown) => call('PUT',    path, body),
  delete: (path: string)                => call('DELETE', path),
}

// ─── Camera capture ─────────────────────────────────────────────────────────
// Sends a photographed document to the invoices-ingest function's camera branch,
// which runs the SAME extraction + Drive/Storage upload + DB insert that
// email-ingested images go through. Type chosen by the user, image as base64.

export type CaptureDocType = 'invoice' | 'delivery_note' | 'return_doc' | 'statement'

export interface CaptureResult {
  ok:        boolean
  /**
   * `exists` is the camera's own answer, and it is a SUCCESS: this delivery note
   * is already on file (it arrived by email), so nothing was written and the
   * fields below name the row to open instead. Only the photo path can return
   * it — the mailbox keeps both rows and marks them, because two emails carrying
   * one number can genuinely be two deliveries and nobody is standing there to say.
   */
  outcome:   'created' | 'alerted' | 'skipped' | 'exists' | 'attached' | 'error'
  docType:   CaptureDocType
  /** Set when the paper was not what she picked: chosen as an invoice, filed as a
   *  delivery note because that is what its heading says. */
  filedAs?:  'delivery_note'
  captureId: string
  deliveryNoteId?: string
  noteNumber?:     string
  /** `exists` on an INVOICE: the row already on file, so the reply can open it. */
  invoiceId?:      string
  invoiceNumber?:  string
  supplierName?:   string
  /** `exists` on an invoice: the row on file's date and total. The total is
   *  omitted by the server when the caller is an employee. */
  invoiceDate?:    string
  amount?:         number | null
  /** `attached` only: another row of this supplier already carries this number. */
  duplicateOf?:    string
  /** `attached` only: the document names a different supplier than the row. */
  supplierMismatch?: string
  error?:    string
  errors?:   string[]
  /** Short code for this upload — the log search finds its whole trail by it. */
  code?:     string
  /** The raw technical message, for the "פרטים" toggle — never the headline. */
  details?:  string
}

/** A failed capture that still knows its code, so the screen can show it. */
export class CaptureError extends Error {
  code?: string
  details?: string
  constructor(message: string, code?: string, details?: string) {
    super(message)
    this.code = code
    this.details = details
  }
}

const INGEST_BASE = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/invoices-ingest`

export async function captureDocument(input: {
  docType:     CaptureDocType
  imageBase64: string   // raw base64 or a full data: URL
  mimeType:    string
  filename?:   string
  capturedBy?: string
  /**
   * Attach to an existing delivery row instead of opening one.
   *
   * The sequence the shop actually runs on: the invoice arrives by email and is
   * ingested on its own, and the supplier's delivery note arrives on the pallet.
   * Photographing it into the waiting row is the whole point — filing it as a
   * new row would split one delivery across two.
   */
  deliveryNoteId?: string
  /**
   * The supplier card the capture was started from. DEMO ONLY: the real camera
   * branch reads the supplier off the document and never receives this (it is
   * stripped before sending); the demo has no reader, so it files the row on
   * the card the photo was taken from.
   */
  supplierId?: string
}): Promise<CaptureResult> {
  if (DEMO_MODE) {
    const res = demoCapture(input) as unknown as CaptureResult
    persistDemoTables()
    notify(['invoices', 'delivery_notes', 'returns', 'statements'])
    return res
  }
  const { supplierId: _demoOnly, ...wire } = input
  void _demoOnly
  // invoices-ingest now accepts the logged-in user's Supabase JWT (same as call()).
  const { data: { session } } = await supabase.auth.getSession()
  const token = session?.access_token
  if (!token) throw new Error('לא מחוברת — יש להתחבר מחדש כדי לבצע את הפעולה')
  const res = await fetch(INGEST_BASE, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body:    JSON.stringify({ source: 'camera', ...wire }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const d = data as { error?: string; code?: string; details?: string }
    throw new CaptureError(d.error ?? `השרת לא ענה (HTTP ${res.status}).`, d.code, d.details)
  }
  // Capture writes rows (invoice / delivery note / return / statement, maybe a
  // supplier, maybe an alert) without going through call(), so it has to announce
  // them itself — otherwise every other screen shows the capture only on reload.
  notify(resourcesFor('/ingest'))
  return data as CaptureResult
}


/** One handwritten line as the reader returned it. */
export interface HandwrittenLine {
  item: string
  /** דגם / מק״ט as written in the sheet's fourth column. '' when absent — which
   *  is most lines, and the column is optional on the printed form too. */
  sku?: string
  quantity: string
  /**
   * Cost price as written, or '' when the sheet carries none.
   *
   * Recording it is safe because a delivery's amount never reaches the ledger —
   * buildLedger reads invoices and payments only. What it buys is the comparison
   * at approval: goods against bill, which is that screen's whole job.
   */
  price: string
  /** The model's own doubt about THIS line. Marked, never dropped. */
  uncertain: boolean
}

/**
 * Read a handwritten goods sheet. Returns what it read and files NOTHING.
 *
 * Handwriting is the one input where the machine is least certain and the person
 * standing there is most certain, so the model proposes and she confirms. The
 * delivery is then created through the ordinary `POST /delivery-notes`, which is
 * why a sheet-captured delivery needs no special case anywhere downstream.
 */
export async function readHandwrittenSheet(input: {
  imageBase64: string
  mimeType: string
  capturedBy?: string
}): Promise<{ lines: HandwrittenLine[]; storageUrl: string | null }> {
  if (DEMO_MODE) {
    // A fixed answer, and honestly labelled: the demo has no model behind it, and
    // pretending to read the photo would teach that the reading is trustworthy
    // without ever having tested it.
    console.warn('[DEMO MODE] stubbed readHandwrittenSheet — no network call')
    return {
      lines: [
        { item: 'חלב 3% ארגז', sku: 'MK-3010', quantity: '2', price: '128.5', uncertain: false },
        { item: 'קוטג׳ ארגז',  quantity: '1', price: '96',    uncertain: false },
        { item: 'ביצים מגש',   quantity: '4', price: '',      uncertain: true  },
      ],
      storageUrl: null,
    }
  }
  const { data: { session } } = await supabase.auth.getSession()
  const token = session?.access_token
  if (!token) throw new Error('לא מחוברת — יש להתחבר מחדש כדי לבצע את הפעולה')
  const res = await fetch(INGEST_BASE, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body:    JSON.stringify({ source: 'handwritten', ...input }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as { error?: string })?.error ?? `HTTP ${res.status}`)
  const out = data as { lines?: HandwrittenLine[]; storageUrl?: string | null }
  return { lines: out.lines ?? [], storageUrl: out.storageUrl ?? null }
}
