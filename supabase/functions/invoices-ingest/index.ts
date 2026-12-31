// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  invoices-ingest                                                         ║
// ║  Pulls unread invoice emails from Gmail, classifies them with Anthropic, ║
// ║  uploads the attachment to Drive, and writes a row into Postgres.        ║
// ║                                                                          ║
// ║  Production: listens on Gmail label "מסמכים מספקים", marks processed     ║
// ║  emails with "טופל_ממתין במערכת". 14-day rolling lookback window.        ║
// ╚══════════════════════════════════════════════════════════════════════════╝
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { AsyncLocalStorage } from "node:async_hooks";
import { SOURCE_LABEL_NAME, PROCESSED_LABEL_NAME, FAILED_LABEL_NAME } from "../_shared/ingest-labels.ts";
import { resolveInvoiceFolder, driveGetFolderLink, driveUploadFile, driveTrashFile } from "../_shared/drive-filing.ts";
import { jobOk, jobFailed, isGoogleAuthError } from "../_shared/job-health.ts";
import { judgeDocDate, filingDay, driveDay, suspicionText, type JudgedDate } from "../_shared/doc-date.ts";
import { vatRateFor, completeAmounts, round2 } from "../_shared/vat.ts";
// The supplier ledger engine — byte-locked twin of src/lib/ledgerEngine.ts (see
// scripts/check-twins.mjs). Reconciling a statement on arrival MUST use the same
// engine the screen uses, or the server and the screen disagree — which is the
// exact failure spec/06-RULES.md §9 exists to prevent.
import { buildLedger, statementDiff, type ResetLike } from "../_shared/ledgerEngine.ts";
// The line-item text format, byte-locked twin of src/lib/lineItemsFormat.ts.
// This function WRITES the format; the screens parse it back into a table.
import { linesToText, parseLines, type ParsedLine } from "../_shared/lineItemsFormat.ts";
// The matching rules — byte-locked twin of src/lib/matching.ts. The link made on
// arrival here, the weekly run in hadas-api and the demo all decide with the SAME
// functions, so a pair the screen calls "will close" is the pair that closes.
import {
  matchDeliveries, returnForCredit, ambiguousCreditAlert, AMBIGUOUS_CREDIT_ALERT, RETURN_CREDITED_STATUS, MATCHING_START_KEY, DN_WINDOW_DAYS,
  type DnLink,
} from "../_shared/matching.ts";

// ─── Config ────────────────────────────────────────────────────────────────

const CAPTURE_LABEL_SOURCE      = "צילום ידני";       // stamped on rows captured via the in-app camera (not Gmail)
const MAX_INGEST_ATTEMPTS       = 2;                   // cap before we stop retrying & alert
// Recovery mode (POST {source:"requeue"}). The normal tick deliberately looks back
// only 14 days, so an email parked behind the FAILED label is unreachable forever
// once it ages out — removing the label by hand does nothing. These bound the
// deliberate catch-up sweep instead of widening the routine query.
const REQUEUE_LOOKBACK_DAYS     = 120;                 // owner's figure, not 365
const REQUEUE_MAX_MESSAGES      = 50;                  // one batch; call again for the next
// "דורש בדיקה ידנית" was removed 2026-08-19: ingest no longer labels the mailbox
// for review. An alert already carries the item, and a second queue in Gmail
// that nothing clears is worse than none. Existing labels stay in the mailbox
// and can be deleted by hand — nothing reads them.
const PARTIAL_REFUND_LABEL_NAME = "החזר חלקי";         // owner applies manually — never created by code

// Log category for the statement path. Tags every line the כרטסת flow writes —
// both as a `[…]` prefix on the message and as context.docType — so the owner can
// tell which ingest run a line belongs to on the לוגי מערכת screen.
const STATEMENT_LOG_TAG         = "כרטסת";

// Drive filing config (root id, subfolder names) + the folder-resolution rules
// now live in ../_shared/drive-filing.ts — the single source shared with hadas-api.

const ANTHROPIC_MODEL_CLASSIFIER = "claude-haiku-4-5-20251001";
const ANTHROPIC_MODEL_EXTRACTOR  = "claude-sonnet-4-6";
// Document extraction with many line_items (esp. Hebrew, which tokenizes
// heavily) can exceed a small cap and truncate mid-string → unparseable JSON.
// 8192 is well within claude-sonnet-4-6's 64K output ceiling and stays under the
// ~16K non-streaming limit (this fn uses plain fetch, not streaming). It's a
// ceiling, not a cost floor — normal docs stop far earlier, so typical spend is
// unchanged.
const EXTRACTION_MAX_TOKENS     = 8192;
const ANTHROPIC_API             = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION         = "2023-06-01";

// HEBREW_MONTHS moved to ../_shared/drive-filing.ts (used only by folder resolution).

// ── Body-link invoice fetching (mirrors the existing N8N HTTP node) ──────────
const MAX_LINKS_PER_EMAIL   = 5;     // cap so a link-spam email can't DOS the run
const LINK_FETCH_TIMEOUT_MS = 20000; // per-link fetch timeout
const MAX_REDIRECTS         = 5;     // match N8N's maxRedirects:5 — fail fast on tracker loops
// ── Landing pages ────────────────────────────────────────────────────────────
// "The link leads to another link, and only the second one downloads." ONE hop,
// because that is the case; anything deeper is a crawler, and a crawler inside an
// ingest run is a timeout waiting to happen.
const MAX_LINK_DEPTH             = 1;
const MAX_LINKS_PER_LANDING_PAGE = 3;
const MAX_LANDING_PAGE_BYTES     = 512 * 1024;  // a landing page is text, not a document
const LINK_FETCH_HEADERS = {
  "Accept":     "*/*",
  "User-Agent": "Mozilla/5.0",
};

// ─── CORS / JSON ───────────────────────────────────────────────────────────

const CORS = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-hadas-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// ─── Auth ──────────────────────────────────────────────────────────────────

function validateKey(key: string | null): boolean {
  const expected = Deno.env.get("HADAS_API_KEY");
  return !!expected && key === expected;
}

// Two valid auth paths (mirrors hadas-api):
//   1. x-hadas-key header           — cron / machine-to-machine calls
//   2. Authorization: Bearer <jwt>  — logged-in browser users in allowed_users
async function isAuthorized(req: Request, supabase: SupabaseClient): Promise<boolean> {
  const hadasKey = req.headers.get("x-hadas-key");
  if (hadasKey) return validateKey(hadasKey);

  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7);
    // Hard 5s cap on the auth round-trip so a stalled getUser can never hang the
    // request indefinitely — on timeout/error we fail closed (unauthorized).
    let timer: number | undefined;
    try {
      const { data: { user }, error } = await Promise.race([
        supabase.auth.getUser(token),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("getUser timeout")), 5000);
        }),
      ]);
      if (error || !user) return false;
      const { data } = await supabase
        .from("allowed_users")
        .select("email")
        .eq("email", user.email)
        .maybeSingle();
      return !!data;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return false;
}

// ─── Logger (writes to system_logs + console) ──────────────────────────────

type LogLevel = "debug" | "info" | "warn" | "error";

// `docType` is an OPTIONAL category tag (e.g. STATEMENT_LOG_TAG). When present it
// lands in BOTH places the owner looks: prefixed onto the message (`[כרטסת] …`)
// and as `context.docType` in the jsonb column, which is filterable. Omitting it
// leaves every existing call site byte-for-byte unchanged.
function makeLogger(supabase: SupabaseClient, docType?: string) {
  return async function log(
    level: LogLevel,
    message: string,
    context?: Record<string, unknown>,
    messageId?: string,
  ) {
    const tagged  = docType ? `[${docType}] ${message}` : message;
    const ctx     = docType ? { ...(context ?? {}), docType } : context;
    const line = `[${level}] ${messageId ? `(${messageId}) ` : ""}${tagged}`;
    let contextStr: string;
    try { contextStr = ctx ? JSON.stringify(ctx) : ""; }
    catch { contextStr = "[unserializable context]"; }
    console.log(line, contextStr);
    try {
      // supabase-js v2 returns { data, error } — a DB error does NOT throw,
      // so the error must be inspected explicitly or the write fails silently.
      const { error } = await supabase.from("system_logs").insert({
        source:     "invoices-ingest",
        level,
        message:    tagged,
        context:    ctx ?? null,
        message_id: messageId ?? null,
      });
      if (error) {
        console.error(`[logger] system_logs insert failed: ${error.message}` +
          (error.code ? ` (code ${error.code})` : ""));
      }
    } catch (e) {
      console.error("[logger] system_logs insert threw:", e instanceof Error ? e.message : String(e));
    }
  };
}

type Logger = ReturnType<typeof makeLogger>;

// ─── Gmail OAuth + helpers ─────────────────────────────────────────────────

async function getGoogleAccessToken(): Promise<string> {
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id:     Deno.env.get("GMAIL_CLIENT_ID")!,
      client_secret: Deno.env.get("GMAIL_CLIENT_SECRET")!,
      refresh_token: Deno.env.get("GMAIL_REFRESH_TOKEN")!,
      grant_type:    "refresh_token",
    }),
  });
  if (!resp.ok) throw new Error(`Google token exchange failed: ${resp.status} ${await resp.text()}`);
  const data = await resp.json() as { access_token?: string; error?: string };
  if (!data.access_token) throw new Error(`No access_token: ${data.error ?? "unknown"}`);
  return data.access_token;
}

/**
 * Which mailbox are we actually reading? Asked of Gmail with the same credentials
 * the ingest already authenticates with, so it cannot be wrong or forgotten.
 *
 * This used to come from GMAIL_USER_EMAIL alone. That is config someone has to set
 * correctly on every environment, and when it is unset the guard below silently
 * does nothing — which is precisely what happened in production: a statement the
 * owner scanned and mailed to herself matched HER OWN supplier card by sender
 * address, moving a balance that belongs to nobody. The account we are logged into
 * is a fact the API already knows; asking it removes the failure mode instead of
 * documenting it. GMAIL_USER_EMAIL stays as the fallback for a failed lookup.
 *
 * Cached per invocation — one call per ingest run, not per document.
 */
let cachedIngestMailbox: string | null | undefined;
async function getIngestMailbox(token: string, log: Logger, msgId: string): Promise<string | null> {
  if (cachedIngestMailbox !== undefined) return cachedIngestMailbox;
  try {
    const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (resp.ok) {
      const data = await resp.json() as { emailAddress?: string };
      const addr = extractEmailAddress(data.emailAddress ?? "");
      if (addr) {
        cachedIngestMailbox = addr;
        return addr;
      }
    }
    await log("warn", `Gmail profile lookup did not return an address (${resp.status}) — falling back to GMAIL_USER_EMAIL`, undefined, msgId);
  } catch (e) {
    await log("warn", `Gmail profile lookup failed (${e instanceof Error ? e.message : e}) — falling back to GMAIL_USER_EMAIL`, undefined, msgId);
  }
  cachedIngestMailbox = extractEmailAddress(Deno.env.get("GMAIL_USER_EMAIL") ?? "") || null;
  return cachedIngestMailbox;
}

/**
 * The link "פתח מייל מקורי" opens — straight onto the email, no search page.
 * It used to be `u/0/#all/<message id>`, which failed two ways:
 *  - `u/0` means "whichever Google account is first in this browser", not the
 *    mailbox we ingest — so a browser signed into another account first opened
 *    the wrong inbox. Now the mailbox is named by ADDRESS.
 *  - Gmail's web UI opens a CONVERSATION by its thread id; a message id only
 *    works when it is the first message of the thread, so replies and forwards
 *    landed nowhere. Now it is the thread id, which always resolves.
 *
 * ⚠️ The address goes in `?authuser=`, NEVER in the path. The first version wrote
 * `u/<encodeURIComponent(address)>/` and Gmail answers that `%40` with a 404 —
 * every link written from 19.10 onwards was dead. In a query string `%40` is
 * decoded as it should be. `openEmail` (src/lib/native.ts) rewrites the links
 * already stored in that shape.
 */
function buildGmailLink(apiMsgId: string, mailbox: string | null, threadId: string | undefined): string {
  const id = threadId || apiMsgId;
  if (!mailbox) return `https://mail.google.com/mail/u/0/#all/${id}`;
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox)}#all/${id}`;
}

interface GmailPart {
  mimeType: string;
  filename?: string;
  body: { data?: string; attachmentId?: string; size?: number };
  parts?: GmailPart[];
  headers?: Array<{ name: string; value: string }>;
}

interface GmailMessage {
  id: string;
  threadId: string;
  internalDate: string;
  labelIds?: string[];
  payload: GmailPart & { headers: Array<{ name: string; value: string }> };
}

async function gmailListLabels(
  token: string,
): Promise<Array<{ id: string; name: string }>> {
  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/labels", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) throw new Error(`labels.list failed: ${resp.status}`);
  const data = await resp.json() as { labels?: Array<{ id: string; name: string }> };
  return data.labels ?? [];
}

async function gmailEnsureLabel(token: string, name: string): Promise<string> {
  const labels = await gmailListLabels(token);
  const found  = labels.find((l) => l.name === name);
  if (found) return found.id;

  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/labels", {
    method:  "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body:    JSON.stringify({
      name,
      labelListVisibility:   "labelShow",
      messageListVisibility: "show",
    }),
  });
  if (!resp.ok) throw new Error(`labels.create(${name}) failed: ${resp.status} ${await resp.text()}`);
  const data = await resp.json() as { id: string };
  return data.id;
}

async function gmailListMessages(
  token: string,
  query: string,
  labelIds: string[] = [],
  maxResults = 25,
): Promise<string[]> {
  // labelIds matches by ID (immune to label nesting / spaces / rename); q carries
  // only the exclusions + date window. Name-based `label:"…"` in q is unreliable
  // for nested labels — that's what made label:"החזר חלקי" return 0.
  // `-in:drafts` on EVERY list, here and nowhere else so no caller can forget it:
  // a draft is not mail that arrived, and messages.list returns drafts like any
  // other message. An empty draft in the payments mailbox looped ~70,000 times in
  // payments-ingest before this (29.11.2026).
  // `-in:scheduled` for the same reason: "send later" mail has not been sent yet,
  // may still be edited or cancelled, and the API lists it like any other message.
  // Once it really goes out it leaves that folder and is read normally.
  const params = new URLSearchParams({ q: `${query} -in:drafts -in:scheduled`, maxResults: String(maxResults) });
  for (const id of labelIds) params.append("labelIds", id);
  const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`;
  const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!resp.ok) throw new Error(`messages.list failed: ${resp.status} ${await resp.text()}`);
  const data = await resp.json() as { messages?: Array<{ id: string }> };
  return (data.messages ?? []).map((m) => m.id);
}

async function gmailGetMessage(token: string, id: string): Promise<GmailMessage> {
  const resp = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!resp.ok) throw upstreamError(`messages.get(${id}) failed`, resp.status);
  return resp.json() as Promise<GmailMessage>;
}

async function gmailGetAttachment(
  token: string,
  messageId: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const resp = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${attachmentId}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!resp.ok) throw upstreamError("attachments.get failed", resp.status);
  const data = await resp.json() as { data: string };
  return base64UrlToBytes(data.data);
}

async function gmailModifyLabels(
  token: string,
  messageId: string,
  addLabelIds: string[],
  removeLabelIds: string[],
): Promise<void> {
  // The answer is READ (29.11.2026): a label that did not land was a silent
  // success — markProcessed then deleted the email's failure row, and an email
  // still in the source label, with no retry record, was never finished.
  const resp = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/modify`,
    {
      method:  "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body:    JSON.stringify({ addLabelIds, removeLabelIds }),
    },
  );
  if (!resp.ok) throw upstreamError(`gmail modify(${messageId}) failed`, resp.status, await resp.text());
}

async function gmailSendAlertEmail(
  token: string,
  to: string,
  subject: string,
  bodyText: string,
): Promise<void> {
  const raw =
    `To: ${to}\r\n` +
    `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(subject)))}?=\r\n` +
    `Content-Type: text/plain; charset=UTF-8\r\n` +
    `\r\n` +
    bodyText;
  const encoded = btoa(unescape(encodeURIComponent(raw)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method:  "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body:    JSON.stringify({ raw: encoded }),
  });
  // The in-app alert exists either way; the email copy failing must still be said.
  if (!resp.ok) throw new Error(`alert email not sent: ${resp.status} ${await resp.text()}`);
}

// ─── Drive filename helpers ────────────────────────────────────────────────

// Replaces filesystem-unsafe characters and trims; falls back to placeholder if empty.
function sanitizeForFilename(s: string): string {
  return (s ?? "").replace(/[/\\:*?"<>|]/g, "-").replace(/\s+/g, " ").trim();
}

// Picks an extension from the original filename, then falls back to MIME.
function pickExtension(origFilename: string, mimeType: string): string {
  const m = origFilename.match(/\.([a-z0-9]+)$/i);
  if (m) return m[1].toLowerCase();
  const mt = (mimeType ?? "").toLowerCase();
  if (mt === "application/pdf") return "pdf";
  if (mt === "image/png")        return "png";
  return "jpg";
}

function buildInvoiceFilename(
  supplierName:  string,
  invoiceNumber: string,
  invoiceDate:   string,
  origFilename:  string,
  mimeType:      string,
): string {
  const safe = sanitizeForFilename(supplierName) || "ספק לא ידוע";
  const ext  = pickExtension(origFilename, mimeType);
  const num  = (invoiceNumber ?? "").trim();
  const id   = num || (invoiceDate || new Date().toISOString().slice(0, 10));
  return `${safe} - ${id}.${ext}`;
}

// ── Drive filenames for the pipelines that do NOT file to Drive yet ─────────
// `driveUploadFile` has exactly ONE call site today — the invoice path. Delivery
// notes, returns and statements are stored and inserted, but never uploaded to
// Drive, so these three builders are staged and unreachable. They are kept
// deliberately: they encode the agreed naming ("<ספק> - תעודת משלוח <מס'>"), and
// deleting them would throw that away. Wire them up when those pipelines gain
// their Drive upload — until then the linter is told they are unused on purpose.
/* eslint-disable @typescript-eslint/no-unused-vars */
function buildDeliveryNoteFilename(
  supplierName: string,
  noteNumber:   string,
  date:         string,
  origFilename: string,
  mimeType:     string,
): string {
  const safe = sanitizeForFilename(supplierName) || "ספק לא ידוע";
  const ext  = pickExtension(origFilename, mimeType);
  const id   = (noteNumber ?? "").trim() || (date || new Date().toISOString().slice(0, 10));
  return `${safe} - תעודת משלוח ${id}.${ext}`;
}

function buildReturnFilename(
  supplierName:     string,
  creditNoteNumber: string,
  date:             string,
  origFilename:     string,
  mimeType:         string,
): string {
  const safe = sanitizeForFilename(supplierName) || "ספק לא ידוע";
  const ext  = pickExtension(origFilename, mimeType);
  const id   = (creditNoteNumber ?? "").trim() || (date || new Date().toISOString().slice(0, 10));
  return `${safe} - זיכוי ${id}.${ext}`;
}

function buildStatementFilename(origFilename: string, mimeType: string): string {
  // Statements have no structured extractor — sanitize the email attachment name.
  const ext  = pickExtension(origFilename, mimeType);
  const base = sanitizeForFilename(origFilename.replace(/\.[a-z0-9]+$/i, "")) || "כרטסת";
  return `${base}.${ext}`;
}
/* eslint-enable @typescript-eslint/no-unused-vars */

// ASCII-safe key for Supabase Storage. The Storage API rejects keys containing
// non-ASCII characters (Hebrew, spaces, etc.), so display names go to Drive
// (which accepts Hebrew) while Storage keys are built from IDs we control plus
// the Gmail message ID for per-email uniqueness. Any stray non-ASCII chars in
// supplier IDs or document numbers are stripped defensively.
function buildStorageKey(
  prefix:     string,
  supplierId: string | null | undefined,
  docNumber:  string | null | undefined,
  msgId:      string,
  ext:        string,
): string {
  const sup = (supplierId ?? "").replace(/[^a-zA-Z0-9._-]/g, "");
  const num = (docNumber  ?? "").replace(/[^a-zA-Z0-9._-]/g, "");
  const parts = [prefix];
  if (sup) parts.push(sup);
  if (num) parts.push(num);
  parts.push(msgId);
  return parts.join("-") + "." + ext;
}

/**
 * A short, stable tag for one file's CONTENT — the per-file discriminator for a
 * document that has no number of its own.
 *
 * Not the Gmail attachmentId: Gmail does not promise the same id on a second
 * fetch of the message, so a key built from it made a retried email look new and
 * filed its numberless documents twice. Not the file's position either: two
 * numberless notes in one email must not share a key. The bytes are the same on
 * every fetch and differ between two real documents.
 */
async function fileFingerprint(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ─── Drive helpers ─────────────────────────────────────────────────────────
// driveFindFolder / driveCreateFolder / driveEnsureFolder moved to
// ../_shared/drive-filing.ts (used only by folder resolution, now shared).

// driveUploadFile + UploadedFile moved to ../_shared/drive-filing.ts (imported at
// top). The weekly backup writes files to Drive too, and a second hand-rolled
// multipart encoder is exactly the duplication scripts/check-twins.mjs exists for.

// driveGetFolderLink moved to ../_shared/drive-filing.ts (imported at top).

// ─── Supabase Storage helper ───────────────────────────────────────────────

type StorageDocType = "invoices" | "delivery-notes" | "returns" | "statements";
const STORAGE_BUCKET = "documents";

// Uploads bytes to the (private) "documents" bucket at {type}/{YYYY}/{MM}/{filename}
// and returns the storage PATH — not a URL. The bucket is private, so callers
// generate a short-lived signed URL at view time via:
//   supabase.storage.from("documents").createSignedUrl(path, expiresInSeconds)
// upsert:true so a re-run on the same email overwrites rather than fails —
// dedup is enforced at the DB level upstream.
async function uploadToStorage(
  supabase: SupabaseClient,
  docType:  StorageDocType,
  date:     Date,
  filename: string,
  mimeType: string,
  bytes:    Uint8Array,
): Promise<string> {
  const yyyy = String(date.getUTCFullYear());
  const mm   = String(date.getUTCMonth() + 1).padStart(2, "0");
  const path = `${docType}/${yyyy}/${mm}/${filename}`;
  const { error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(path, new Blob([bytes], { type: mimeType }), {
      contentType: mimeType,
      upsert:      true,
    });
  if (error) throw new Error(`storage upload failed (${path}): ${error.message}`);
  return path;
}

// ─── Base64 / body helpers ─────────────────────────────────────────────────

function base64UrlToBytes(s: string): Uint8Array {
  const base64 = s.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - s.length % 4) % 4);
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function decodeBase64UrlToText(s: string): string {
  return new TextDecoder("utf-8").decode(base64UrlToBytes(s));
}

function flattenParts(part: GmailPart): GmailPart[] {
  const out: GmailPart[] = [part];
  part.parts?.forEach((p) => out.push(...flattenParts(p)));
  return out;
}

function extractBodyText(message: GmailMessage): string {
  const flat = flattenParts(message.payload as GmailPart);
  const plain = flat.find((p) => p.mimeType === "text/plain" && p.body?.data);
  if (plain?.body.data) return decodeBase64UrlToText(plain.body.data);
  const html = flat.find((p) => p.mimeType === "text/html" && p.body?.data);
  if (html?.body.data) {
    return decodeBase64UrlToText(html.body.data)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ");
  }
  if (message.payload.body?.data) return decodeBase64UrlToText(message.payload.body.data);
  return "";
}

function extractHeader(message: GmailMessage, name: string): string {
  return message.payload.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

// Find attachments that are usable as the invoice itself (PDF / image).
interface CandidateAttachment {
  attachmentId: string;
  filename:     string;
  mimeType:     string;
  size:         number;
  isInline:     boolean;
}

const EXT_PDF_RE   = /\.pdf$/i;
const EXT_IMAGE_RE = /\.(jpe?g|png)$/i;

function findAttachments(message: GmailMessage): CandidateAttachment[] {
  const flat = flattenParts(message.payload as GmailPart);
  const out: CandidateAttachment[] = [];
  for (const p of flat) {
    if (!p.body?.attachmentId || !p.filename) continue;
    const mt   = (p.mimeType || "").toLowerCase();
    const name = p.filename;
    // Detect type by MIME first, then fall back to the filename EXTENSION (N8N's
    // approach). Many senders attach PDFs as application/octet-stream,
    // application/x-pdf or binary/octet-stream — the old MIME-only check dropped
    // those silently (the "אס ג'י ברטים" credit note hit this). PDF takes
    // precedence; we normalize mimeType so Stage 1 routes it correctly.
    const isPdf   = mt === "application/pdf" || EXT_PDF_RE.test(name);
    const isImage = mt.startsWith("image/")  || EXT_IMAGE_RE.test(name);
    if (isPdf || isImage) {
      const disp     = p.headers?.find((h) => h.name.toLowerCase() === "content-disposition")?.value ?? "";
      const isInline = disp.toLowerCase().startsWith("inline");
      let mimeType: string;
      if (isPdf) {
        mimeType = "application/pdf";
      } else if (mt.startsWith("image/")) {
        mimeType = p.mimeType;                                  // already a real image/* MIME
      } else {
        const ext = name.match(EXT_IMAGE_RE)?.[1].toLowerCase(); // image by extension on a generic MIME
        mimeType  = ext === "png" ? "image/png" : "image/jpeg";
      }
      out.push({
        attachmentId: p.body.attachmentId,
        filename:     name,
        mimeType,
        size:         p.body.size ?? 0,
        isInline,
      });
    }
  }
  return out;
}

// ─── Stage 1 — sort by FILE FORMAT (ports the N8N file-sort node) ───────────

const LOGO_FILENAME_RE    = /logo|signature|image00[1-9]|banner|footer|header/i;
const LOGO_SIZE_THRESHOLD = 50_000; // bytes — logo gate (matches the N8N flow); also the link-path image floor

// A document the pipeline will actually process. `attachmentId` is the stable
// Gmail id (null for link-derived docs) — used as the per-file dedup discriminator
// so multiple numberless invoices in one email never collide.
interface UsableFile {
  attachmentId: string | null;
  filename:     string;
  mimeType:     string;
  bytes:        Uint8Array;
  format:       "pdf" | "image";
  size:         number;
}
interface DroppedFile { filename: string; mimeType: string; size: number; reason: string; tooHeavy?: boolean }

// A file is held in memory several times over while it is decoded and sent on, and
// the function dies — no error, no log — when it runs out. One marketing mail did
// that on every run and blocked every email behind it (31.12.2026). Gmail states
// the size up front, so a file that heavy is never downloaded. A scan is 1–5MB.
const MAX_EMAIL_FILE_BYTES  = 12 * 1024 * 1024;
const MAX_EMAIL_TOTAL_BYTES = 16 * 1024 * 1024;

// Stage 1: PDFs pass unconditionally (a PDF ad is filtered later by the
// invoice-path quickInvoiceCheck). Images pass only when they're NOT a
// logo/signature by FILENAME and are larger than the 50KB size floor — this is
// the logo gate, by name+size, replacing the old AI content classifier. Bytes
// are downloaded only for files that survive the gate. Runs per-file, so the
// multi-file rule (drop logos/ads, keep real docs) falls out naturally.
async function sortAttachmentsByFormat(
  token:       string,
  msgId:       string,
  attachments: CandidateAttachment[],
): Promise<{ files: UsableFile[]; dropped: DroppedFile[] }> {
  const files:   UsableFile[]  = [];
  const dropped: DroppedFile[] = [];
  let total = 0;
  const tooHeavy = (a: CandidateAttachment): boolean => {
    if (a.size <= MAX_EMAIL_FILE_BYTES && total + a.size <= MAX_EMAIL_TOTAL_BYTES) { total += a.size; return false; }
    dropped.push({ filename: a.filename, mimeType: a.mimeType, size: a.size, tooHeavy: true,
      reason: `too heavy to read (${(a.size / 1024 / 1024).toFixed(1)} MB)` });
    return true;
  };
  for (const a of attachments) {
    const mt = a.mimeType.toLowerCase();
    if (mt === "application/pdf") {
      if (tooHeavy(a)) continue;
      const bytes = await gmailGetAttachment(token, msgId, a.attachmentId);
      files.push({ attachmentId: a.attachmentId, filename: a.filename, mimeType: a.mimeType, bytes, format: "pdf", size: a.size });
      continue;
    }
    // image/*
    if (LOGO_FILENAME_RE.test(a.filename)) {
      dropped.push({ filename: a.filename, mimeType: a.mimeType, size: a.size, reason: "filename matches logo/signature pattern" });
    } else if (mt === "image/gif" || /\.gif$/i.test(a.filename)) {
      dropped.push({ filename: a.filename, mimeType: a.mimeType, size: a.size, reason: ".gif is not a document format" });
    } else if (a.size < LOGO_SIZE_THRESHOLD) {
      dropped.push({ filename: a.filename, mimeType: a.mimeType, size: a.size, reason: `image too small (${a.size} B < ${LOGO_SIZE_THRESHOLD} B) — likely a logo` });
    } else if (!tooHeavy(a)) {
      const bytes = await gmailGetAttachment(token, msgId, a.attachmentId);
      files.push({ attachmentId: a.attachmentId, filename: a.filename, mimeType: a.mimeType, bytes, format: "image", size: a.size });
    }
  }
  return { files, dropped };
}

// ─── Body-link invoice fetching ────────────────────────────────────────────

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/gi,    "&")
    .replace(/&lt;/gi,     "<")
    .replace(/&gt;/gi,     ">")
    .replace(/&quot;/gi,   '"')
    .replace(/&#0?39;/g,   "'")
    .replace(/&#x2[fF];/g, "/");
}

function extractRawHtml(message: GmailMessage): string {
  const flat = flattenParts(message.payload as GmailPart);
  const html = flat.find((p) => p.mimeType === "text/html" && p.body?.data);
  return html?.body.data ? decodeBase64UrlToText(html.body.data) : "";
}

// Full N8N keyword set (superset of N8N's list) so portal-style "view/download"
// links are caught — e.g. כובעי זיוה's "להורדת המסמך" ("הורד" already matches it).
// ⚠️ The list decides which links are even TRIED, and a document type missing
// from it is a document the link path never looks for. It began as an invoice
// list — so a mail whose only wording was "תעודת משלוח" or "כרטסת" produced no
// candidate at all and was reported as a mail with no attachment, which reads
// like a fetch failure and is not one. The link path is shared by every document
// type (it runs before the type routing), so the vocabulary has to be too.
//
// A wrong guess here is cheap in one direction and not the other: an extra
// candidate costs one download that the magic-byte and 50KB gates throw away,
// while a missing word costs the document. `.pdf` links are still preferred
// first, so an added keyword cannot outrank the real file.
const DOWNLOAD_WORDS = [
  "לצפייה", "צפייה", "לחץ כאן", "הורד", "להורדה", "להורדת",
  "view", "download", "invoice", "חשבונית", "מסמך",
  // Delivery notes, statements and credit notes arrive behind links too.
  "תעודה", "תעודת", "כרטסת", "זיכוי", "statement", "delivery",
];

// True for URLs that point directly at a PDF file.
const isPdfUrl = (url: string): boolean => /\.pdf(?:[?#]|$)/i.test(url);

function extractAnchors(html: string): Array<{ href: string; text: string }> {
  const out: Array<{ href: string; text: string }> = [];
  const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const href = decodeHtmlEntities(m[1].trim());
    const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (/^https?:\/\//i.test(href)) out.push({ href, text });
  }
  return out;
}

function rawUrls(text: string): string[] {
  return (text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []).map((u) => u.replace(/[).,;]+$/, ""));
}

// Collects candidate invoice-file URLs from the body, mirroring the N8N
// "Extract – Link from HTML" node EXACTLY:
//   1. decode tracking URLs on every anchor href FIRST (icount wraps the real
//      link in track.icount.co.il/CL0/<encoded>);
//   2. keep a link ONLY if its anchor text OR decoded URL contains a keyword;
//   3. prefer .pdf links (pdfLinks[0]), then the remaining keyword links;
//   4. if no keyword link at all, fall back to scanning the body for any .pdf.
// This is the fix for icount emails: the old approach enqueued EVERY tracking
// link (logo/header/social) in document order and the real download link got
// evicted past the candidate cap. Keyword-filtering the set first makes the real
// link win regardless of how many decorative tracking links precede it.
function extractInvoiceLinks(plainText: string, html: string): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (raw: string) => {
    if (!/^https?:\/\//i.test(raw) || seen.has(raw)) return;
    seen.add(raw);
    ordered.push(raw);
  };
  const hasKeyword = (s: string) => {
    const low = s.toLowerCase();
    return DOWNLOAD_WORDS.some((w) => low.includes(w.toLowerCase()));
  };

  // 1. Decode tracking on every anchor href up front.
  const links = extractAnchors(html).map((a) => ({
    url:  decodeHtmlEntities(unwrapTrackingUrl(a.href)),
    text: a.text,
  }));

  // 2. Keep only links whose anchor text OR decoded URL contains a keyword.
  const keywordLinks = links.filter((l) => hasKeyword(l.text) || hasKeyword(l.url));

  // 3. Prefer .pdf among the keyword links, then the remaining keyword links.
  for (const l of keywordLinks) if (isPdfUrl(l.url)) push(l.url);
  for (const l of keywordLinks) push(l.url);

  // 4. No keyword link → scan the whole body (anchors + raw URLs) for any .pdf.
  if (ordered.length === 0) {
    const all = [
      ...links.map((l) => l.url),
      ...rawUrls(html).map((u) => unwrapTrackingUrl(u)),
      ...rawUrls(plainText).map((u) => unwrapTrackingUrl(u)),
    ];
    for (const u of all) if (isPdfUrl(u)) push(u);
  }

  return ordered;
}

// icount does NOT send a direct PDF link — the real document URL is wrapped in a
// click-tracking URL of the form track.icount.co.il/CL0/<ENCODED_REAL_URL>/<...>.
// Following the tracker's own redirect lands on a landing/login page, not the PDF,
// so we must lift the encoded segment out and decodeURIComponent it to recover the
// real document URL (mirrors the working N8N flow). Some trackers double-encode,
// so we decode up to twice and keep the first http(s) URL we recover.
function unwrapTrackingUrl(url: string): string {
  const m = url.match(/track\.icount\.co\.il\/CL0\/([^/?#]+)/i);
  if (!m) return url;
  let seg = m[1];
  for (let i = 0; i < 2; i++) {
    try {
      const decoded = decodeURIComponent(seg);
      if (/^https?:\/\//i.test(decoded)) return decoded;
      if (decoded === seg) break; // no further change — stop decoding
      seg = decoded;
    } catch { break; }
  }
  return url;
}

// Rewrites share links into their direct-download form where possible.
function normalizeDownloadUrl(url: string): string {
  const drive = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([\w-]+)/i);
  if (drive) return `https://drive.google.com/uc?export=download&id=${drive[1]}`;
  if (/dropbox\.com\//i.test(url)) {
    if (/[?&]dl=0\b/i.test(url)) return url.replace(/([?&])dl=0\b/i, "$1dl=1");
    if (/[?&]dl=1\b/i.test(url)) return url;
    return url + (url.includes("?") ? "&" : "?") + "dl=1";
  }
  return url;
}

// Identifies a file by its magic bytes — authoritative over Content-Type.
function sniffFileType(bytes: Uint8Array): "pdf" | "image" | "other" {
  if (bytes.length >= 4 &&
      bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf";   // %PDF
  if (bytes.length >= 3 &&
      bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return "image";                       // JPEG
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
      bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) return "image";   // PNG
  return "other";
}

// Returns the specific image MIME type from the bytes' magic numbers, or null if
// the bytes aren't a recognized image. Authoritative over any declared/header MIME
// — servers (icount included) sometimes label PNG bytes as image/jpeg, which makes
// the Anthropic vision call 400. Note: Anthropic vision accepts png/jpeg/gif/webp.
function sniffImageMediaType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return "image/png";  // PNG
  if (bytes.length >= 3 &&
      bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return "image/jpeg";                       // JPEG
  if (bytes.length >= 6 &&
      bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";                        // GIF
  if (bytes.length >= 12 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp"; // WEBP
  return null;
}

function filenameFromUrl(url: string, kind: "pdf" | "image"): string {
  try {
    const base = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    if (/\.(pdf|jpe?g|png)$/i.test(base)) return decodeURIComponent(base);
  } catch { /* fall through to default */ }
  return kind === "pdf" ? "invoice.pdf" : "invoice.jpg";
}

async function fetchLinkBinary(url: string): Promise<Response> {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LINK_FETCH_TIMEOUT_MS);
  try {
    // Follow redirects manually with a hard cap of MAX_REDIRECTS (mirrors N8N's
    // maxRedirects:5). Deno's default "follow" allows ~20, so a tracker redirect
    // loop wastes the whole per-link timeout before failing; capping at 5 fails
    // fast so the next candidate is tried promptly.
    let current = url;
    for (let hop = 0; ; hop++) {
      const resp = await fetch(current, {
        method:   "GET",
        headers:  LINK_FETCH_HEADERS,
        redirect: "manual",
        signal:   ctrl.signal,
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        await resp.body?.cancel();           // release the connection
        if (!loc) return resp;               // 3xx without Location — let caller treat as non-OK
        if (hop >= MAX_REDIRECTS) throw new Error(`too many redirects (>${MAX_REDIRECTS})`);
        current = new URL(loc, current).toString(); // resolve relative redirects
        continue;
      }
      return resp;
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The real download link, out of a LANDING PAGE.
 *
 * The owner's case, and it is common: "יש קישורים של מסמכים שמגיעים במייל
 * ומובילים לעוד קישור, ורק הקישור השני מוריד." The first URL answers with HTML —
 * a page that says "לצפייה בחשבונית לחץ כאן" — and until now that page was
 * sniffed as "not a PDF/image" and discarded unread, with the real link inside it.
 *
 * No new heuristic: `extractInvoiceLinks` is the function that already reads a
 * document link out of HTML for the EMAIL BODY, tuned on real suppliers' mail
 * (icount unwrapping, DOWNLOAD_WORDS, .pdf preference). A landing page is the
 * same problem one hop later, so it gets the same reader.
 *
 * Two shapes it adds, because a landing page sometimes redirects instead of
 * linking: `<meta http-equiv="refresh" content="0;url=…">` and a bare
 * `window.location = "…"`. Both are cheap and neither needs a parser.
 *
 * Returns URLs resolved against the page's own address, so a relative
 * `/download?id=…` works.
 */
function extractLinksFromLandingPage(html: string, pageUrl: string): string[] {
  const abs = (u: string): string | null => {
    try { return new URL(u, pageUrl).toString(); } catch { return null; }
  };
  const out: string[] = [];
  const push = (u: string | null) => {
    if (!u || !/^https?:\/\//i.test(u) || out.includes(u)) return;
    out.push(u);
  };

  // Anchors — through the same reader the email body uses.
  for (const u of extractInvoiceLinks("", html)) push(abs(u));

  // <meta http-equiv="refresh" content="0; url=...">
  const meta = html.match(
    /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["'][^"']*url\s*=\s*([^"';]+)/i,
  );
  if (meta) push(abs(decodeHtmlEntities(meta[1].trim())));

  // window.location = "..." / location.href = '...' / location.replace("...")
  const js = html.matchAll(
    /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.replace\(\s*["']([^"']+)["']/gi,
  );
  for (const m of js) push(abs(decodeHtmlEntities((m[1] ?? m[2] ?? "").trim())));

  // ── Last resort: the page's own links, unfiltered by keyword ─────────────
  //
  // `extractInvoiceLinks` demands a keyword or a `.pdf`, and that is right for an
  // EMAIL — a body carries dozens of decorative links and the keyword is what
  // makes the real one win. A landing page is the opposite: it holds two or three
  // links and the one we want may be labelled nothing more than "כאן".
  //
  // Safe to guess here because the gates downstream are cheap and absolute: a
  // wrong link simply fails the magic-byte sniff and the next one is tried. What
  // is excluded is only what cannot be a document — mail, phone, scripts,
  // in-page anchors and the social buttons every such page carries.
  if (out.length === 0) {
    const NOT_A_DOCUMENT = /(?:^mailto:|^tel:|^javascript:|^#|facebook\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|whatsapp\.com|wa\.me|youtube\.com|accessibility|privacy|terms)/i;
    for (const a of extractAnchors(html)) {
      const href = decodeHtmlEntities(unwrapTrackingUrl(a.href));
      if (NOT_A_DOCUMENT.test(href)) continue;
      push(abs(href));
    }
  }

  return out;
}

interface ResolvedDoc { mimeType: string; filename: string; bytes: Uint8Array }

// Tries each candidate link in order; returns the first that yields a PDF/image.
// Never throws — every failure is logged and collected for the caller's alert.
async function resolveDocFromLinks(
  candidates: string[],
  log:        Logger,
  msgId:      string,
  /**
   * How many landing pages deep we already are. 0 = the links in the email.
   *
   * ⚠️ ONE hop only (`MAX_LINK_DEPTH`). "The link leads to another link" is the
   * case; a crawler is not. Depth is also what stops a page that links to
   * itself from spending the whole ingest run.
   */
  depth = 0,
  /** URLs already attempted anywhere in this resolution — loop protection. */
  seen: Set<string> = new Set(),
): Promise<{ doc: ResolvedDoc | null; failures: Array<{ url: string; reason: string }> }> {
  const failures: Array<{ url: string; reason: string }> = [];

  if (candidates.length > MAX_LINKS_PER_EMAIL) {
    await log("warn", `email has ${candidates.length} candidate links — capping at ${MAX_LINKS_PER_EMAIL}`,
      { total: candidates.length }, msgId);
  }

  for (const rawUrl of candidates.slice(0, MAX_LINKS_PER_EMAIL)) {
    // Unwrap icount click-tracker first, then rewrite share links to direct-download form.
    const url = normalizeDownloadUrl(unwrapTrackingUrl(rawUrl));
    if (seen.has(url)) continue;
    seen.add(url);
    try {
      const resp = await fetchLinkBinary(url);
      if (!resp.ok) {
        failures.push({ url, reason: `HTTP ${resp.status}` });
        await log("warn", `link fetch failed — HTTP ${resp.status}`, { url, rawUrl }, msgId);
        continue;
      }
      const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
      const bytes = new Uint8Array(await resp.arrayBuffer());
      const kind  = sniffFileType(bytes);
      if (kind === "other") {
        // ── A landing page, not a dead end ─────────────────────────────────
        //
        // This is where the owner's case used to die: the link answers with HTML
        // containing the real download link, and the page was discarded unread.
        // Now it is read — once — through the same extractor the email body uses.
        const looksHtml = contentType.includes("html") || contentType.includes("xml")
          || /^\s*<(?:!doctype|html|head|meta|body)/i.test(
            new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 200)));
        if (looksHtml && depth < MAX_LINK_DEPTH && bytes.length <= MAX_LANDING_PAGE_BYTES) {
          const html = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
          const inner = extractLinksFromLandingPage(html, url)
            .filter(u => !seen.has(normalizeDownloadUrl(unwrapTrackingUrl(u))))
            .slice(0, MAX_LINKS_PER_LANDING_PAGE);
          await log("info",
            `link is a landing page — following ${inner.length} link(s) inside it`,
            { url, depth, found: inner }, msgId);
          if (inner.length > 0) {
            const nested = await resolveDocFromLinks(inner, log, msgId, depth + 1, seen);
            failures.push(...nested.failures);
            if (nested.doc) return { doc: nested.doc, failures };
          } else {
            failures.push({ url, reason: "landing page with no download link inside" });
          }
          continue;
        }
        const reason = `not a PDF/image (content-type: ${contentType || "unknown"})`;
        failures.push({ url, reason });
        await log("info", `link skipped — ${reason}`, { url, bytes: bytes.length, depth }, msgId);
        continue;
      }
      // Logo/size filter — the attachment path drops tiny images as logos, but the
      // link path had no such gate, so a ~20KB decorative logo could win over the
      // real invoice link. Skip small images and keep trying the next candidate.
      if (kind === "image" && bytes.length < LOGO_SIZE_THRESHOLD) {
        const reason = `image too small (${bytes.length} B < ${LOGO_SIZE_THRESHOLD} B) — likely a logo`;
        failures.push({ url, reason });
        await log("info", `link skipped — ${reason}`, { url }, msgId);
        continue;
      }
      const mimeType =
        kind === "pdf" ? "application/pdf"
        : sniffImageMediaType(bytes)
          ?? (contentType.startsWith("image/") ? contentType : "image/jpeg");
      await log("info", `link yielded a ${kind} (${bytes.length} bytes)`, { url, contentType }, msgId);
      return { doc: { mimeType, filename: filenameFromUrl(url, kind), bytes }, failures };
    } catch (e) {
      const reason = e instanceof Error
        ? (e.name === "AbortError" ? `timeout after ${LINK_FETCH_TIMEOUT_MS}ms` : e.message)
        : String(e);
      failures.push({ url, reason });
      await log("warn", `link fetch error — ${reason}`, { url, rawUrl }, msgId);
    }
  }
  return { doc: null, failures };
}

// ─── Doc-type routing by subject ───────────────────────────────────────────

// "skip" was retired with the old subject+text classifier (classifyWithAI). Stage 2
// always resolves to a concrete type (subject → classifyDocTypeByContent, which
// defaults to "invoice"), so "unknown" is only ever transient before that step.
type DocType = "invoice" | "delivery_note" | "statement" | "return_doc" | "receipt" | "unknown";

function classifyBySubject(subject: string): DocType {
  const s = (subject ?? "").trim();
  if (s.includes("כרטסת"))                                         return "statement";
  // זיכוי/חזרה/החזר checked before invoice so "חשבונית זיכוי" routes to return.
  if (s.includes("זיכוי") || s.includes("חזרה") || s.includes("החזר")) return "return_doc";
  // הזמנה (order) is routed as a delivery note in this system, per N8N convention.
  if (s.includes("משלוח") || s.includes("הזמנה"))                   return "delivery_note";
  if (s.includes("חשבונית"))                                       return "invoice";
  // A RECEIPT is proof of payment, not a tax document — it must never become an
  // invoice row (owner's rule, 2026-08-05). Checked AFTER "חשבונית" on purpose:
  // "חשבונית מס קבלה" is a combined document and IS a valid tax invoice, so the
  // "חשבונית" branch above must claim it first. Only a bare קבלה lands here.
  if (s.includes("קבלה"))                                          return "receipt";
  // The customer self-sends hand-received documents titled generically "מסמך"
  // (and can't reliably label them). With no specific keyword above, force
  // content-based detection rather than guessing. Specific keywords win first,
  // so "מסמך חשבונית" still routes by "חשבונית".
  if (s.includes("מסמך"))                                          return "unknown";
  return "unknown";
}

// ── "the document type is known but the FILE isn't there" alerts ────────────
// ONE type per non-invoice document type — not one per (type × reason). The
// reason (filtered attachment / link failed / nothing attached) rides in the
// Hebrew message and in the payload's `reason` key, so the owner still sees WHY
// without the alert taxonomy exploding into nine near-identical entries.
//
// invoice / unknown are absent on purpose: they keep the three long-standing
// invoice_* types, which the frontend and existing rows already know.
const NO_FILE_ALERT: Partial<Record<DocType, { type: string; title: string; docLabel: string }>> = {
  statement:     { type: "statement_no_file",     title: "כרטסת ללא קובץ",         docLabel: "כרטסת" },
  delivery_note: { type: "delivery_note_no_file", title: "תעודת משלוח ללא קובץ",   docLabel: "תעודת משלוח" },
  return_doc:    { type: "return_no_file",        title: "זיכוי/חזרה ללא קובץ",     docLabel: "תעודת זיכוי/חזרה" },
};

// ── "we know what the document is, but extraction kept failing" ──────────────
// Same shape and the same reasoning as NO_FILE_ALERT above: one type per document
// type, the reason rides in the payload. This exists because the parked-failure
// alert used to be hard-coded to the INVOICE wording, so a תעודת משלוח that failed
// extraction was reported to the owner as a failed invoice — the same defect
// spec/09-IDEAS.md §10 records for כרטסת, where a statement whose file could not be
// fetched surfaced as a failed invoice and never reached vendor_statements.
//
// invoice / unknown are deliberately absent: they keep `invoice_ingest_failed`,
// which existing alert rows and the frontend already know.
const FAILED_ALERT: Partial<Record<DocType, { type: string; title: string }>> = {
  statement:     { type: "statement_ingest_failed",     title: "פענוח כרטסת נכשל — דורש טיפול ידני" },
  delivery_note: { type: "delivery_note_ingest_failed", title: "פענוח תעודת משלוח נכשל — דורש טיפול ידני" },
  return_doc:    { type: "return_ingest_failed",        title: "פענוח תעודת זיכוי/חזרה נכשל — דורש טיפול ידני" },
};

// ─── Anthropic helpers ─────────────────────────────────────────────────────

interface AnthropicTextBlock { type: "text"; text: string }
interface AnthropicImageBlock {
  type:   "image";
  source: { type: "base64"; media_type: string; data: string };
}
interface AnthropicDocumentBlock {
  type:   "document";
  source: { type: "base64"; media_type: "application/pdf"; data: string };
}
type AnthropicContentBlock = AnthropicTextBlock | AnthropicImageBlock | AnthropicDocumentBlock;

interface AnthropicMessage { role: "user"; content: AnthropicContentBlock[] }

// Optional observability hook. `console.warn` alone is invisible to the owner —
// she reads `system_logs` (the לוגי מערכת screen), not the Deno function logs — so
// a caller that has a logger passes it here and a truncated response becomes a
// `warn` row she can actually see. Callers with no logger in scope omit it and
// keep today's console-only behaviour.
interface AnthropicCallOptions {
  log?:      Logger;
  msgId?:    string;
  /** Extra context merged into the truncation log row (e.g. { stage: "retry" }). */
  logContext?: Record<string, unknown>;
}


// ── An outage, told apart by its STATUS CODE (review 01.12, finding 1) ─────────
// Outages (429 / 5xx / Anthropic's 529 "overloaded") must not count toward an
// email's retry cap: ten minutes of "overloaded" would otherwise park every email
// in the window. This used to be decided by searching the error TEXT for those
// numbers — and an extraction error carries the model's raw answer, so an invoice
// whose total was 500 never counted, never parked, re-ran Sonnet every five
// minutes and fell out of the 14-day search unseen. Now only the call itself,
// which knows its HTTP status, can say "outage" — never the words in a message.
const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504, 529]);
/** Set when an upstream call of the CURRENT email answered with an outage status. */
let transientThisEmail = false;
// A camera capture or a handwritten sheet runs in its own scope (second review,
// ק2): it can overlap the mailbox run in the same worker, and its outage must
// not mark — or clear — the flag of the email the mailbox run is on. Mailbox
// runs cannot overlap each other (ingest_lock).
const ownScope = new AsyncLocalStorage<{ transient: boolean }>();
/**
 * A PostgREST `match` (Postgres ~) pattern for an invoice number compared the
 * way the unique index compares it — btrim — and EXACTLY, on the server
 * (second review, 01.12, ח1). A containment `like` with a row cap could miss
 * the exact row behind 50 longer numbers that contain it ("12" in 112, 120…).
 */
function trimmedNumberPattern(num: string): string {
  return `^\\s*${num.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`;
}

function upstreamError(what: string, status: number, body = ""): Error {
  if (TRANSIENT_STATUS.has(status)) {
    const sc = ownScope.getStore();
    if (sc) sc.transient = true; else transientThisEmail = true;
  }
  return Object.assign(new Error(`${what}: ${status}${body ? ` ${body}` : ""}`), { status });
}

async function anthropicMessage(
  model: string,
  messages: AnthropicMessage[],
  maxTokens = EXTRACTION_MAX_TOKENS,
  opts: AnthropicCallOptions = {},
): Promise<string> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");

  const resp = await fetch(ANTHROPIC_API, {
    method:  "POST",
    headers: {
      "x-api-key":         apiKey,
      "anthropic-version": ANTHROPIC_VERSION,
      "Content-Type":      "application/json",
    },
    body: JSON.stringify({ model, max_tokens: maxTokens, messages }),
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw upstreamError("Anthropic API", resp.status, txt);
  }
  const data = await resp.json() as {
    content?:     Array<{ type: string; text?: string }>;
    stop_reason?: string;
    usage?:       { output_tokens?: number };
  };
  // Truncation guard: stop_reason "max_tokens" means the JSON was cut off
  // mid-string and every downstream JSON.parse fails. Surface it in the function
  // logs so it reads as truncation, not a generic parse error.
  if (data.stop_reason === "max_tokens") {
    const detail = `(model=${model}, output_tokens=${data.usage?.output_tokens ?? "?"})`;
    console.warn(`[anthropicMessage] response TRUNCATED at max_tokens=${maxTokens} ${detail}`);
    // Never let an observability write break an extraction that might still parse.
    if (opts.log) {
      try {
        await opts.log("warn",
          `תשובת ה-AI נקטעה — הגיעה לתקרת max_tokens=${maxTokens} ${detail}`,
          {
            ...(opts.logContext ?? {}),
            stopReason:   "max_tokens",
            maxTokens,
            model,
            outputTokens: data.usage?.output_tokens ?? null,
          },
          opts.msgId,
        );
      } catch { /* logging must never mask the API result */ }
    }
  }
  return data.content?.filter((c) => c.type === "text").map((c) => c.text ?? "").join("") ?? "";
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function buildDocumentBlock(mimeType: string, bytes: Uint8Array): AnthropicContentBlock {
  const data = bytesToBase64(bytes);
  if (mimeType === "application/pdf") {
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  }
  // Derive the image media_type from the actual bytes — a declared/header MIME of
  // image/jpeg on PNG bytes makes the Anthropic call 400. Fall back to the declared
  // type only when the bytes aren't a recognized image.
  const mt = sniffImageMediaType(bytes) ?? (mimeType.startsWith("image/") ? mimeType : "image/jpeg");
  return { type: "image", source: { type: "base64", media_type: mt, data } };
}

// ─── JSON repair helpers ───────────────────────────────────────────────────

// Tries to parse raw AI output as JSON, applying progressive repairs before giving up.
// Returns null if all attempts fail — never throws.
function parseJsonRobust(raw: string): unknown | null {
  // 1. Try markdown fence extraction (```json ... ```)
  const fence = raw.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (fence) {
    try { return JSON.parse(fence[1].trim()); } catch { /* fall through */ }
  }
  // 2. Find outermost { }
  const s = raw.indexOf("{"), e = raw.lastIndexOf("}");
  if (s === -1 || e === -1) return null;
  const slice = raw.slice(s, e + 1);
  // 3. As-is
  try { return JSON.parse(slice); } catch { /* continue */ }
  // 4. Repair: smart/curly quotes → straight, gershayim inside Hebrew runs,
  //    trailing commas before } or ]
  const repaired = slice
    .replace(/[“”„‟‘’ʼ]/g, '"')
    // A stray ASCII " flanked by Hebrew letters is a gershayim *inside a word*
    // (בס״ד, בע״מ, ש״ח) the model emitted as a plain quote — not a JSON string
    // delimiter. Convert to U+05F4 (״) so it stops terminating the string early.
    // A structural quote is never Hebrew-on-both-sides (always borders : , { } [ ]
    // or whitespace), so this can't corrupt valid JSON. The lookahead leaves the
    // right-hand letter free so runs of consecutive gershayim are all fixed.
    .replace(/([א-ת])"(?=[א-ת])/g, "$1״")
    .replace(/,(\s*[}\]])/g, "$1");
  try { return JSON.parse(repaired); } catch { return null; }
}

// ─── Stage 2 — document-type routing (subject first, AI content as fallback) ─

// Stage-2 fallback router — used ONLY when classifyBySubject is inconclusive.
// Looks at the document content and returns a TYPE for routing. It NEVER drops a
// document: an unrecognized/empty answer (or an API error) defaults to "invoice",
// the fully-handled path whose extractor has its own not_invoice safety net.
async function classifyDocTypeByContent(
  doc: { mimeType: string; bytes: Uint8Array },
): Promise<Exclude<DocType, "unknown">> {
  let raw: string;
  try {
    raw = (await anthropicMessage(
      ANTHROPIC_MODEL_CLASSIFIER,
      [{
        role: "user",
        content: [
          buildDocumentBlock(doc.mimeType, doc.bytes),
          { type: "text", text:
`סווג את סוג המסמך לפי תוכנו בלבד. ענה במילה אחת בלבד מתוך: חשבונית / כרטסת / משלוח / זיכוי / קבלה

- כרטסת: דוח מצטבר עם ריבוי תנועות/שורות (תאריך, חובה, זכות), יתרת פתיחה ויתרת סגירה, או הכותרות "כרטסת", "ריכוז תנועות", "דוח יתרות", "הנהלת חשבונות". זהו ריכוז של כמה עסקאות לאורך תקופה — לא חשבונית בודדת, גם אם מופיעים בו סכומים רבים. אם יש יותר מעסקה אחת ויתרה מצטברת → כרטסת (ולא חשבונית).
- חשבונית: מסמך עם הכותרת "חשבונית מס" או "חשבונית מקור" ומספר חשבונית יחיד. גם "חשבונית מס ריכוז" / "חשבונית מרכזת" היא חשבונית — חשבונית אחת שמרכזת כמה תעודות משלוח, עם מספר חשבונית אחד וסכום לתשלום, גם כשיש בה שורות רבות עם תאריכים. כותרת שמתחילה ב"חשבונית" → חשבונית, לא כרטסת.
- קבלה: אישור על תשלום שהתקבל בלבד — הכותרת "קבלה" ללא המילה "חשבונית", לרוב עם אסמכתא/מספר שיק/פרטי אמצעי תשלום ובלי פירוט פריטים שנמכרו. שים לב: מסמך שכותרתו "חשבונית מס קבלה" (או "חשבונית מס / קבלה") הוא חשבונית לכל דבר — ענה "חשבונית". רק מסמך שהוא קבלה בלבד → "קבלה".
- משלוח: תעודת משלוח / הזמנה.
- זיכוי: תעודת זיכוי / חשבונית זיכוי / החזר.` },
        ],
      }],
      16,
    )).trim();
  } catch {
    return "invoice";
  }
  if (raw.includes("כרטסת"))                       return "statement";
  if (raw.includes("זיכוי") || raw.includes("החזר")) return "return_doc";
  if (raw.includes("משלוח") || raw.includes("הזמנה")) return "delivery_note";
  // Bare קבלה only — "חשבונית מס קבלה" contains "חשבונית" and was already caught
  // by the invoice default below via the model answering "חשבונית".
  if (raw.includes("קבלה") && !raw.includes("חשבונית")) return "receipt";
  return "invoice"; // default safe path
}

// Invoice-path ONLY: separates a real invoice/receipt from an ad/flyer/newsletter/
// catalog (N8N's "Analyze document2" yes/no). Lenient by construction — only an
// explicit "לא" (ad/marketing) drops the file; empty/ambiguous/error → keep, so a
// legitimate invoice is never discarded here (the extractor's not_invoice hatch is
// the final net). NEVER applied to statements/delivery-notes/returns.
async function quickInvoiceCheck(doc: { mimeType: string; bytes: Uint8Array }): Promise<boolean> {
  let raw: string;
  try {
    raw = (await anthropicMessage(
      ANTHROPIC_MODEL_CLASSIFIER,
      [{
        role: "user",
        content: [
          buildDocumentBlock(doc.mimeType, doc.bytes),
          { type: "text", text:
`האם זהו מסמך עסקי (חשבונית / תעודה), או חומר פרסומי (פרסומת / דף שיווקי / ניוזלטר / קטלוג)?
ענה במילה אחת בלבד: "כן" אם מסמך עסקי, "לא" אם חומר פרסומי. אם אינך בטוח — ענה "כן".` },
        ],
      }],
      16,
    )).trim();
  } catch {
    return true; // never drop on error
  }
  // Only an explicit negative drops the file.
  if (raw.startsWith("לא") || raw.toLowerCase().startsWith("no")) return false;
  return true;
}

// ─── Invoice extractor (Sonnet) ────────────────────────────────────────────

interface ExtractedInvoice {
  vendor_name:        string;
  hp:                 string;   // supplier tax id (ח.פ / ע.מ), digits only, "" if absent
  invoice_number:     string;
  invoice_date:       string;   // YYYY-MM-DD
  total_amount:       number;
  amount_before_vat:  number;
  vat_amount:         number;
  currency:           string;
  category:           string;
  line_items:         string[];
  confidence:         "high" | "medium" | "low";
  missing_fields:     string[];
  /** The heading printed on the document, verbatim. "" when none was read. */
  document_title:     string;
}

/**
 * Is this "invoice" really a תעודת משלוח? Decided from the PRINTED HEADING, on
 * every road into handleInvoiceFile — because each of them can be wrong about the
 * type: the subject says "חשבונית", the content router defaults to it on an API
 * error, and at the camera a person simply picks the wrong button (ST FASHION
 * 99900800006, 3.11.2026 — a delivery note that sat in the supplier's balance).
 *
 * "חשבונית" anywhere in the heading wins: "חשבונית מס / תעודת משלוח" is a tax
 * invoice. An unread heading changes nothing. A NEGATIVE amount is left alone:
 * the delivery path has no notion of goods going back.
 */
function isPureDeliveryNote(x: ExtractedInvoice): boolean {
  const title = x.document_title.replace(/\s+/g, " ");
  return /תעוד(?:ת|ות) ה?משלוח/.test(title)
      && !title.includes("חשבונית")
      && x.total_amount >= 0;
}

async function extractInvoice(
  doc:               { mimeType: string; bytes: Uint8Array },
  categories:        string[],
  supplierHint:      { name: string; category: string } | null,
): Promise<ExtractedInvoice> {
  const hintLine = supplierHint
    ? `רמז: ספק זה (${supplierHint.name}) קוטלג בעבר כ-"${supplierHint.category}" - השתמש בזה אם זה תואם לתוכן.`
    : "";

  const prompt = `אתה מנתח חשבוניות מומחה לחשבוניות ישראליות. חלץ את הפרטים הבאים מהחשבונית וחזור ב-JSON בלבד, ללא הסברים, ללא backticks.

מבנה החזרה:
{"vendor_name":"","hp":"","invoice_number":"","invoice_date":"","total_amount":0,"amount_before_vat":0,"vat_amount":0,"currency":"ILS","category":"","line_items":[],"confidence":"high","missing_fields":[],"document_title":""}

כללי תאריכים (חשוב מאוד):
- פורמט הפלט הסופי: YYYY-MM-DD.
- תאריכים בחשבוניות ישראליות נכתבים תמיד DD/MM/YY או DD/MM/YYYY (יום, חודש, שנה — לא הפורמט האמריקאי).
  • "03/05/26"   → 2026-05-03 (ולא 2003-05-26)
  • "15.04.2026" → 2026-04-15
  • "18/05/2026" → 2026-05-18
  • "01/05/26"   → 2026-05-01 (ולא 2001-05-26)
- אם הפענוח מוביל לשנה לפני 2023, זה כמעט בוודאות שגיאת קריאה — סמן confidence=low והוסף "invoice_date" ל-missing_fields במקום לקבל תאריך ישן בלתי סביר.
- כאשר התמונה לא ברורה והשנה דו-משמעית בין מאות (למשל 1903 מול 2026), העדף את השנה הנוכחית (2026) על פני שנים ישנות יותר.

כללים נוספים:
- סכומים כמספרים בלבד ללא סימני מטבע
- confidence: high/medium/low לפי רמת הוודאות שלך
- missing_fields: רשימת שדות שלא מצאת
- line_items: רשימת פריטים כטקסט פשוט
- hp: מספר העוסק המנפיק את החשבונית — ח.פ / ע.מ / עוסק מורשה (בדרך כלל 9 ספרות). החזר ספרות בלבד, ללא מקפים או רווחים. אם אינו מופיע במסמך — השאר "".
- אם שם עסק מכיל גרשיים (כמו בע"מ), השתמש בגרשיים עבריים: בע״מ
- אם המסמך הוא חשבונית זיכוי (Credit Note / זיכוי / סכום שלילי) — החזר את הסכומים כשליליים

זיהוי "לא חשבונית" (קריטי):
- חשבונית אמיתית מכילה את הכותרת "חשבונית מס" או "חשבונית מקור", או מספר חשבונית בתחילית "חשבונית".
- מסמך הזמנה ("הזמנה" / "ההזמנה תקפה עד" / "מסמך מחושב") הוא לא חשבונית, גם אם מופיעים בו מחירים וסכומים.
- document_title: הכותרת המודפסת של המסמך, מילה במילה, כולל כל סוגי המסמך שמופיעים בה (למשל "חשבונית מס", "תעודת משלוח", "חשבונית מס / תעודת משלוח"). רק הכותרת של המסמך הזה — לא אזכור של מסמך אחר בגוף הטקסט (למשל "לפי תעודת משלוח 123"). אם אין כותרת קריאה — "".
- תעודת משלוח שאין בכותרת שלה המילה "חשבונית" היא לא חשבונית, גם אם מופיעים בה מחירים, מע״מ וסכום כולל.
- אם המסמך לא חשבונית בפועל — החזר confidence=low, הוסף "not_invoice" ל-missing_fields, ואל תמציא נתונים. השאר vendor_name ו-line_items ככל הניתן, אבל אל תפענח invoice_number או invoice_date.

קטגוריות זמינות (חופשי לבחור מתוכן, או להציע חדשה אם אף אחת לא מתאימה):
${categories.join(", ")}

${hintLine}`;

  const raw = await anthropicMessage(
    ANTHROPIC_MODEL_EXTRACTOR,
    [{
      role:    "user",
      content: [
        buildDocumentBlock(doc.mimeType, doc.bytes),
        { type: "text", text: prompt },
      ],
    }],
    EXTRACTION_MAX_TOKENS,
  );

  let parsed = parseJsonRobust(raw);
  if (parsed === null) {
    const retryRaw = await anthropicMessage(
      ANTHROPIC_MODEL_EXTRACTOR,
      [{
        role: "user",
        content: [
          buildDocumentBlock(doc.mimeType, doc.bytes),
          { type: "text", text: "ענה ב-JSON בלבד ללא markdown וללא הסבר:\n" +
            '{"vendor_name":"","hp":"","invoice_number":"","invoice_date":"","total_amount":0,"amount_before_vat":0,"vat_amount":0,"currency":"ILS","category":"","line_items":[],"confidence":"high","missing_fields":[],"document_title":""}\n' +
            'document_title = הכותרת המודפסת של המסמך, מילה במילה.' },
        ],
      }],
      EXTRACTION_MAX_TOKENS,
    );
    parsed = parseJsonRobust(retryRaw);
    if (parsed === null) {
      const looksTruncated = !retryRaw.trimEnd().endsWith("}");
      throw new Error(
        `extractInvoice failed after retry${looksTruncated ? " — response appears TRUNCATED (raise max_tokens)" : ""}. ` +
        `Raw: ${raw.slice(0, 500)}`);
    }
  }
  const p = parsed as Record<string, unknown>;
  const invoice_date = String(p.invoice_date ?? "");

  // The extractor returns 0 for any amount it could not read, and plenty of
  // supplier documents print only a total. Complete the three here so the row
  // reaches the database whole — holes only, never overwriting a figure that WAS
  // read off the document. The rate comes from the invoice's own date.
  // The sign is re-applied below: completion works on magnitudes, and a credit
  // note keeps its minus (the extractor is told to return negatives, and
  // handleInvoiceFile force-negates a known credit note anyway).
  const negative = Number(p.total_amount ?? 0) < 0
                || Number(p.amount_before_vat ?? 0) < 0
                || Number(p.vat_amount ?? 0) < 0;
  const s = negative ? -1 : 1;
  const filled = completeAmounts(
    { net: p.amount_before_vat, vat: p.vat_amount, gross: p.total_amount },
    vatRateFor(invoice_date),
  );

  return {
    vendor_name:       String(p.vendor_name ?? ""),
    hp:                String(p.hp ?? ""),
    // Trimmed (review 01.12, finding 6): the unique index compares btrim(number),
    // so a stray space must not make two rows look different to every check here.
    invoice_number:    String(p.invoice_number ?? "").trim(),
    invoice_date,
    total_amount:      s * filled.gross,
    amount_before_vat: s * filled.net,
    vat_amount:        s * filled.vat,
    currency:          String(p.currency ?? "ILS"),
    category:          String(p.category ?? ""),
    line_items:        Array.isArray(p.line_items) ? p.line_items.map(String) : [],
    confidence:        (p.confidence === "high" || p.confidence === "medium" || p.confidence === "low")
                         ? p.confidence : "low",
    missing_fields:    Array.isArray(p.missing_fields) ? p.missing_fields.map(String) : [],
    document_title:    String(p.document_title ?? "").trim(),
  };
}

// NOTE: the old AI content classifier (classifyAttachmentDoc / selectBestAttachment /
// dominantDocType) was removed. It gated documents by is_invoice and dropped
// anything it didn't recognize — which discarded statements ("other") and link
// images. Routing now uses Stage 1 (format/logo gate) + Stage 2 (subject →
// classifyDocTypeByContent), and the invoice path filters ads per-file via
// quickInvoiceCheck. See sortAttachmentsByFormat and the main ingest loop.

// ─── Fuzzy supplier matching (mirrored from payments-ingest) ───────────────

function normalizeForMatch(s: string): string {
  return s.toLowerCase()
    .replace(/[֑-ׇ]/g, "")
    .replace(/['"״׳`‘’“”]/g, "")
    .replace(/[^א-תa-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  let curr = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] = a[i - 1] === b[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

function similarityScore(a: string, b: string): number {
  const na = normalizeForMatch(a);
  const nb = normalizeForMatch(b);
  if (!na && !nb) return 1;
  if (!na || !nb) return 0;
  const maxLen = Math.max(na.length, nb.length);
  const editScore = 1 - levenshtein(na, nb) / maxLen;
  const tokA  = new Set(na.split(" "));
  const tokB  = new Set(nb.split(" "));
  const inter = [...tokA].filter((t) => tokB.has(t)).length;
  const union = new Set([...tokA, ...tokB]).size;
  const tokenScore = union > 0 ? inter / union : 0;
  const longEnough = na.length >= 3 && nb.length >= 3;
  const containScore = longEnough && (na.includes(nb) || nb.includes(na)) ? 0.9 : 0;
  return Math.max(editScore, tokenScore, containScore);
}

// Read on its own, and tolerantly: if this function is deployed before the
// migration that adds the column, the select fails — and that must cost the
// supplier setting, never the invoice.
async function supplierIsPartialReturn(supabase: SupabaseClient, supplierId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("suppliers").select("partial_return").eq("id", supplierId).maybeSingle();
  if (error) return false;
  return !!(data as { partial_return?: boolean | null } | null)?.partial_return;
}

interface SupplierRow {
  id: string; name: string; category: string | null; hp: string | null;
  alt_names?: string[] | null;
  // Contact address on the supplier card. Statements frequently carry neither ח.פ
  // nor a usable company name, and then the SENDING address is the only signal we
  // have — see resolveStatementSupplier.
  email?: string | null;
}

// A `From` header is usually `Display Name <addr@host>`, sometimes a bare address.
// Returns the lower-cased address only, or "" when there isn't one.
function extractEmailAddress(from: string | null | undefined): string {
  const s = (from ?? "").trim();
  if (!s) return "";
  const angled = s.match(/<([^>]+)>/);
  const candidate = (angled ? angled[1] : s).trim().replace(/^["']|["']$/g, "");
  return /^[^\s@]+@[^\s@]+$/.test(candidate) ? candidate.toLowerCase() : "";
}

// Escape the LIKE metacharacters so an address containing `_` (very common:
// `first_last@host`) is matched literally instead of as a single-char wildcard.
function escapeLike(s: string): string {
  return s.replace(/([\\%_])/g, "\\$1");
}

function findBestSupplier(typed: string, suppliers: SupplierRow[], threshold = 0.85): SupplierRow | null {
  let best: { row: SupplierRow; score: number } | null = null;
  for (const s of suppliers) {
    // Score against the canonical name AND every recorded alt_names spelling — the
    // best of them wins. This is what lets a known variant (e.g. a car-rental vendor
    // with no ח.פ to anchor on) match an existing card instead of forking a new one;
    // without it alt_names is write-only dead data.
    const names = [s.name, ...(Array.isArray(s.alt_names) ? s.alt_names : [])];
    let score = 0;
    for (const n of names) {
      const sc = similarityScore(typed, n);
      if (sc > score) score = sc;
    }
    if (!best || score > best.score) best = { row: s, score };
  }
  return best && best.score >= threshold ? best.row : null;
}

// Tax-id normalizer — digits only, so "51-423-789 / 0" and "514237890" compare equal.
function normalizeHp(s: string | null | undefined): string {
  return (s ?? "").replace(/\D/g, "");
}

// Best-effort: append a newly-seen vendor spelling to a supplier's alt_names so
// future invoices match by name too. NEVER throws — a missing column or any DB
// error is logged and swallowed so invoice ingest is never interrupted.
async function appendAltName(
  supabase: SupabaseClient, supplierId: string, newName: string, log: Logger, msgId: string,
): Promise<void> {
  const name = (newName ?? "").trim();
  if (!name) return;
  try {
    const { data, error } = await supabase
      .from("suppliers").select("alt_names").eq("id", supplierId).maybeSingle();
    if (error) {
      await log("warn", `alt_names read skipped: ${error.message}`, { supplierId }, msgId);
      return;
    }
    const existing: string[] = Array.isArray(data?.alt_names) ? data!.alt_names : [];
    if (existing.includes(name)) return;
    const { error: upErr } = await supabase
      .from("suppliers").update({ alt_names: [...existing, name] }).eq("id", supplierId);
    if (upErr) {
      await log("warn", `alt_names update skipped: ${upErr.message}`, { supplierId }, msgId);
    } else {
      await log("info", `alt_names: recorded "${name}" on supplier ${supplierId}`, undefined, msgId);
    }
  } catch (e) {
    await log("warn", `alt_names append threw: ${e instanceof Error ? e.message : e}`, { supplierId }, msgId);
  }
}

// ─── Drive path resolution ─────────────────────────────────────────────────
// FolderTarget / OVERFLOW_SUBFOLDER / resolveInvoiceFolder (year / Hebrew month /
// 15th-of-month overflow rules) now live in ../_shared/drive-filing.ts — the
// single source of truth, shared with hadas-api's date-correction re-filing.
// resolveInvoiceFolder is imported at the top of this file.

// ─── Alert idempotency (A4) ──────────────────────────────────────────────────

// A concurrent manual run + cron tick both reach an alert insert before either
// applies the processed label, producing two alerts for one email. Insert only
// when no same-type alert already exists for this Gmail message. Returns true if
// a NEW alert row was written (callers gate counters / manager emails on that).
// `status:"unread"` is always set here so call sites don't repeat it.
// ─── A number that cannot be stored is not a price ──────────────────────────
//
// The amount columns are numeric(10,2) on production — up to 99,999,999.99. The
// largest delivery note this business has ever filed is ₪34,354, so a figure that
// does not fit was never a price: it is a barcode, an item code, an hp or a phone
// number the extractor picked off a table. Report-style PDFs are full of them.
//
// Postgres answers such an insert with 22003 and rejects the WHOLE row, and the
// caller then leaves the email unlabeled — so ONE bad cell kept an entire document
// out of the system. That is the wrong trade, and it is the same trade the ₪20K
// gate already refuses to make: file the document, mark what is wrong, never hide
// it (docs/04-BUSINESS-LOGIC.md, spec/06-RULES.md).
//
// The bound is the column's own limit, on purpose. No business threshold is
// invented here that nobody chose — cf. the approval gate, where an empty setting
// means OFF rather than a default figure.
const NUMERIC_10_2_MAX = 99_999_999.99;

function storableAmount(n: unknown): number | null {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return null;
  return Math.abs(v) > NUMERIC_10_2_MAX ? null : v;
}

/**
 * Replaces every unstorable figure with null and names the fields it dropped.
 * An empty `dropped` means the row is unchanged and nothing needs saying.
 */
function storableAmounts<K extends string>(
  fields: Record<K, unknown>,
): { values: Record<K, number | null>; dropped: K[] } {
  const values = {} as Record<K, number | null>;
  const dropped: K[] = [];
  for (const key of Object.keys(fields) as K[]) {
    const raw = fields[key];
    const safe = storableAmount(raw);
    values[key] = safe;
    if (safe === null && raw !== null && raw !== undefined) dropped.push(key);
  }
  return { values, dropped };
}

async function insertAlertOnce(
  supabase: SupabaseClient,
  log:      Logger,
  msgId:    string,
  alert:    { type: string; title: string; message: string; payload: Record<string, unknown> },
  // Extra payload keys that further narrow the "already exists" check. Default
  // dedup is (type, gmailMessageId) = one alert of a type per email; pass e.g.
  // ["supplierId"] so multiple invoices in ONE email each get their own alert.
  dedupKeys: string[] = [],
  // true = a RESOLVED alert does not block a new one (the rule hadas-api's own
  // helpers follow). For alerts that report an EVENT that can recur on the same
  // email — a parked failure after the owner requeued it — where suppressing the
  // second one would park the email silently. Off by default: the per-document
  // alerts (low confidence, duplicate, supplier review…) describe the document
  // itself, and re-raising one she already resolved, because a retry re-read the
  // same file, would be noise.
  activeOnly = false,
): Promise<boolean> {
  let query = supabase
    .from("alerts")
    .select("id")
    .eq("type", alert.type)
    .filter("payload->>gmailMessageId", "eq", msgId);
  for (const key of dedupKeys) {
    query = query.filter(`payload->>${key}`, "eq", String(alert.payload[key] ?? ""));
  }
  if (activeOnly) query = query.neq("status", "resolved");
  const { data: existing, error: existErr } = await query.limit(1);
  // Unreadable is treated as "exists": a missed alert this run is retried next
  // run; a duplicate alert every five minutes is noise she has to clear.
  if (existErr) {
    await log("warn", `alert check failed — not raising ${alert.type} this run: ${existErr.message}`, undefined, msgId);
    return false;
  }
  if (existing && existing.length > 0) {
    await log("info", `alert suppressed (already exists): ${alert.type}`, { existingId: existing[0].id }, msgId);
    return false;
  }
  const { error } = await supabase.from("alerts").insert({ ...alert, status: "unread" });
  if (error) {
    await log("error", `alert insert failed (${alert.type}): ${error.message}`, { code: error.code }, msgId);
    return false;
  }
  return true;
}

// Cost guard. Increments this email's failure counter. Below the cap it returns
// false → caller leaves the email unlabeled so the next tick retries (transient
// API/network errors recover on their own). At the cap it PARKS the email — adds
// the FAILED label (which the cron query excludes) + raises a visible alert — and
// returns true.
//
// Nothing is silently dropped, but removing the FAILED label by hand is NOT a full
// re-queue: this counter is never reset, so the email comes back at attempts=MAX and
// the next failure parks it again on the FIRST try. It also only works inside the
// routine 14-day window. The supported recovery is POST {source:"requeue"}, which
// clears the counter and sweeps REQUEUE_LOOKBACK_DAYS back.
/**
 * One email finished successfully: label it processed AND clear its failure row.
 *
 * `ingest_failures` used to record only failure, never resolution. A row was
 * deleted by exactly one path — the requeue sweep — so an email that failed on
 * Monday and succeeded on Tuesday kept its row forever, indistinguishable from a
 * live problem. Production carried eleven such rows, of which every one was an
 * incident already closed; they cost real time to rule out twice.
 *
 * Clearing it here makes success mean what it says. The delete is deliberately
 * unchecked: the document is in, the label is set, and failing to tidy a counter
 * must never turn a completed ingest into a reported failure.
 */
async function markProcessed(
  supabase: SupabaseClient,
  token: string,
  msgId: string,
  processedLabelId: string,
  sourceLabelId: string,
): Promise<void> {
  try {
    await gmailModifyLabels(token, msgId, [processedLabelId], [sourceLabelId, "UNREAD"]);
  } catch (e) {
    // Marked, so the parking alert can tell "saved, only the label failed" from
    // a document that was never saved (second review, ח2).
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { labelFailure: true });
  }
  const { error: clrErr } = await supabase.from("ingest_failures").delete().eq("gmail_message_id", msgId);
  // Left in place, a stale row reads as a live problem (see the comment above).
  if (clrErr) console.error(`[markProcessed] failure row not cleared for ${msgId}: ${clrErr.message}`);
}

async function recordFailureAndMaybePark(
  supabase: SupabaseClient,
  log:      Logger,
  token:    string,
  msgId:    string,
  failedLabelId: string,
  meta:     { subject: string; from: string; messageLink: string },
  errorMsg: string,
  // What the classifier decided this email was. It selects the alert the owner
  // sees: a delivery note that failed extraction must not be reported as a failed
  // invoice (see FAILED_ALERT). `unknown` keeps the invoice wording, which is the
  // honest default when nothing identified the document.
  docType:  DocType = "unknown",
  emailArrivedAt = "",
  // True ONLY when what failed was marking the email processed (markProcessed).
  // A partly-saved email ("N files errored", "a document write failed") is NOT
  // this: a row from the same email does not mean the failed document is safe.
  labelOnly = false,
): Promise<boolean> {
  // An OUTAGE is not this document's fault (29.11.2026). With a cap of 2 and a
  // five-minute tick, ten minutes of Anthropic "overloaded" / 429 / 5xx parked
  // every email in the window — one alert and one manual requeue each. Those
  // answers do not count toward the cap; the next tick simply tries again.
  // (A timeout still counts: a document can be the reason a call times out.)
  // …but not for ever: a document the API answers 5xx about for a whole day is
  // not an outage any more — count it, so it parks and raises its alert before
  // it ages out of the 14-day search with nobody told.
  // Measured from this email's FIRST failure (ingest_failures.first_failed_at),
  // not from its arrival — an old email re-queued during an outage would
  // otherwise be parked at once (second review, ק1). The row is written on the
  // first outage so the clock exists; attempts stay as they are.
  void emailArrivedAt;
  if (transientThisEmail) {
    const { data: fr, error: frErr } = await supabase.from("ingest_failures")
      .select("first_failed_at").eq("gmail_message_id", msgId).maybeSingle();
    let firstAt = fr?.first_failed_at ? new Date(fr.first_failed_at).getTime() : NaN;
    if (!frErr && !fr) {
      await supabase.from("ingest_failures").insert({
        gmail_message_id: msgId, attempts: 0, last_error: errorMsg.slice(0, 500),
        last_attempt_at: new Date().toISOString(),
      });
      firstAt = Date.now();
    }
    if (Number.isFinite(firstAt) && Date.now() - firstAt < 24 * 3600 * 1000) {
      await log("warn", "upstream outage (HTTP status) — not counted toward the retry cap", { error: errorMsg.slice(0, 300) }, msgId);
      return false;
    }
  }
  const { data: row } = await supabase
    .from("ingest_failures")
    .select("attempts")
    .eq("gmail_message_id", msgId)
    .maybeSingle();
  const attempts = (row?.attempts ?? 0) + 1;
  const { error: upErr } = await supabase.from("ingest_failures").upsert(
    {
      gmail_message_id: msgId,
      attempts,
      last_error:       errorMsg.slice(0, 500),
      last_attempt_at:  new Date().toISOString(),
    },
    { onConflict: "gmail_message_id" },
  );
  // A counter that cannot be written never reaches the cap — retry forever.
  // Say so and park now instead.
  if (upErr) {
    await log("error", `failure counter not written — parking now: ${upErr.message}`, undefined, msgId);
  }

  if (attempts < MAX_INGEST_ATTEMPTS && !upErr) {
    await log("warn",
      `ingest failed (attempt ${attempts}/${MAX_INGEST_ATTEMPTS}) — leaving unlabeled for retry`,
      { error: errorMsg }, msgId);
    return false;
  }

  // Cap reached → park out of the query and surface it. A park that fails is
  // logged and the alert still goes out: the email is the one thing she must see.
  try { await gmailModifyLabels(token, msgId, [failedLabelId], ["UNREAD"]) }
  catch (e) { await log("error", `could not park behind "${FAILED_LABEL_NAME}": ${e instanceof Error ? e.message : String(e)}`, undefined, msgId) }
  const failedAlert = FAILED_ALERT[docType] ??
    { type: "invoice_ingest_failed", title: "פענוח חשבונית נכשל — דורש טיפול ידני" };
  // Saved, and only the Gmail label kept failing (review 01.12, small 2)? Then
  // "דורש טיפול ידני" invites her to type in a document that IS on file — a
  // duplicate by instruction. Look before saying it.
  // (Statements carry no gmail_message_id — their Storage key ends in it.)
  const savedRows = !labelOnly ? [] : await Promise.all([
    supabase.from("invoices").select("id", { count: "exact", head: true }).eq("gmail_message_id", msgId),
    supabase.from("delivery_notes").select("id", { count: "exact", head: true }).eq("gmail_message_id", msgId),
    supabase.from("vendor_statements").select("id", { count: "exact", head: true }).like("storage_url", `%-${msgId}.%`),
  ]);
  const alreadySaved = savedRows.reduce((n: number, r: { count: number | null }) => n + (r.count ?? 0), 0);
  await insertAlertOnce(supabase, log, msgId, {
    type:    failedAlert.type,
    title:   alreadySaved > 0 ? "המסמך נשמר — רק התיוג בג'ימייל נכשל" : failedAlert.title,
    message: alreadySaved > 0
      ? `המייל "${meta.subject}" נשמר במערכת (${alreadySaved} ${alreadySaved === 1 ? "רשומה" : "רשומות"}), אבל התיוג שלו בג'ימייל נכשל ${attempts} פעמים. ` +
        `אין צורך להזין אותו ידנית — רק לוודא שהוא במערכת ולסמן את ההתראה כטופלה.`
      : `המייל "${meta.subject}" נכשל בפענוח ${attempts} פעמים ולא יעובד שוב אוטומטית. ` +
        `להסרת החסימה ולניסיון חוזר — הסר/י את התווית "${FAILED_LABEL_NAME}" מהמייל.`,
    payload: {
      gmailMessageId: msgId, subject: meta.subject, from: meta.from,
      messageLink: meta.messageLink, attempts, lastError: errorMsg.slice(0, 300),
      docType,
    },
  }, [], true);
  await log("error",
    `ingest failed ${attempts}× — parked behind "${FAILED_LABEL_NAME}", will not retry`,
    { error: errorMsg }, msgId);
  return true;
}

// ─── Parked emails must be visible ─────────────────────────────────────────
//
// Owner, 29.11.2026: an email parked behind "פענוח נכשל" must have an alert on
// screen until someone deals with it. Parking and alerting happen together in
// recordFailureAndMaybePark — but an alert insert can fail, and emails parked
// before an alert type existed have none. This sweep closes that gap: every
// parked email with NO alert of the failed family, in any state, gets one.
//
// "In any state" is deliberate: an alert she marked handled is her decision, and
// re-raising it every five minutes would overrule it. Removing the label is the
// other way out, and takes the email out of this list by itself.
const PARKED_ALERT_TYPES = [
  "invoice_ingest_failed", "extraction_failed", "delivery_note_ingest_failed",
  "statement_ingest_failed", "return_ingest_failed",
];

async function sweepParkedWithoutAlert(
  supabase: SupabaseClient, log: Logger, token: string, failedLabelId: string,
): Promise<void> {
  try {
    const parked = await gmailListMessages(token, "newer_than:180d", [failedLabelId], 100);
    if (parked.length === 0) return;
    const { data: rows, error } = await supabase
      .from("alerts").select("payload")
      .in("type", PARKED_ALERT_TYPES)
      .in("payload->>gmailMessageId", parked);
    if (error) {
      await log("warn", `parked sweep: alerts unreadable — skipped: ${error.message}`, {});
      return;
    }
    const covered = new Set((rows ?? []).map((r: { payload: unknown }) => String((r.payload as Record<string, unknown>)?.gmailMessageId ?? "")));
    for (const id of parked.filter((x) => !covered.has(x))) {
      const msg = await gmailGetMessage(token, id);
      const subject = extractHeader(msg, "Subject") || "(no subject)";
      const from    = extractHeader(msg, "From");
      const { data: fail } = await supabase
        .from("ingest_failures").select("attempts, last_error").eq("gmail_message_id", id).maybeSingle();
      const messageLink = buildGmailLink(id, await getIngestMailbox(token, log, id), msg.threadId);
      await insertAlertOnce(supabase, log, id, {
        type:    "invoice_ingest_failed",
        title:   "מייל חונה תחת \"פענוח נכשל\" — דורש טיפול ידני",
        message: `המייל "${subject}" חונה תחת התווית "${FAILED_LABEL_NAME}" ולא יעובד שוב אוטומטית, ` +
                 `ועד עכשיו לא הייתה עליו התראה. אפשר להזין ידנית, או להסיר את התווית לניסיון חוזר.`,
        payload: {
          gmailMessageId: id, subject, from, messageLink,
          attempts: fail?.attempts ?? null, lastError: fail?.last_error ?? null, raisedBy: "parked-sweep",
        },
      });
      await log("warn", "parked email had no alert — raised one", { subject }, id);
    }
  } catch (e) {
    // The sweep is a safety net; it must never fail the run it rides on.
    await log("warn", `parked sweep failed: ${e instanceof Error ? e.message : String(e)}`, {});
  }
}

// ─── Main ingest ───────────────────────────────────────────────────────────

interface IngestResult {
  processed:  number;
  alerts:     number;
  skipped:    number;
  errors:     string[];
  ts:         string;
  /** Recovery mode only: how many parked emails this run put back in the queue. */
  requeued?:  number;
}

interface IngestOptions {
  /**
   * Recovery run: process the emails PARKED behind the failed label instead of the
   * normal queue, ignoring the 14-day window. Their `ingest_failures` counters are
   * cleared and the label removed first, so each one gets a full retry budget again
   * rather than the single attempt a leftover counter would allow.
   */
  requeueFailed?:       boolean;
  /** How far back the recovery sweep looks. Defaults to REQUEUE_LOOKBACK_DAYS. */
  requeueLookbackDays?: number;
  /**
   * Widen the ROUTINE queue's lookback for one run. Defaults to 14 days.
   *
   * There is a gap between the two recovery paths, and production fell into it:
   * an email that fails is left UNLABELED for the next tick to retry, but the
   * requeue sweep finds emails by the FAILED label — which that email does not
   * carry yet. Once it ages past 14 days it is invisible to the routine tick and
   * invisible to the sweep, while its `ingest_failures` row still says it failed.
   *
   * Safe to widen: the query already excludes anything carrying the processed
   * label, so a wide sweep sees only what genuinely never got in.
   */
  lookbackDays?:        number;
}

// Context shared by every invoice file in one email (the email-level facts plus
// the loaded suppliers/categories the helper mutates in place).
/** `20000` → `₪20,000`. Alert text only — every stored figure stays numeric. */
function fmtIls(n: number): string {
  return "\u20AA" + Math.round(Math.abs(n)).toLocaleString("he-IL") + (n < 0 ? "-" : "");
}

/**
 * The pre-VAT amount above which an invoice waits for the owner's decision.
 *
 * Read from app_settings so the owner can move it in Settings without a deploy.
 * `null` = NO GATE. An unset, blank or unparseable value must never fall back to
 * a number nobody chose: guessing a threshold would silently hold up invoices
 * the owner never asked to stop, and a gate that appears on its own is worse
 * than no gate.
 *
 * Loaded ONCE per run and carried on the ctx — a per-invoice read would hit the
 * DB once per file for a value that cannot change mid-run.
 */
async function loadApprovalThreshold(supabase: SupabaseClient, log: Logger): Promise<number | null> {
  const { data, error } = await supabase
    .from("app_settings")
    .select("value")
    .eq("key", "invoice_approval_threshold")
    .maybeSingle();
  if (error) {
    await log("warn", `approval threshold unreadable — gate OFF: ${error.message}`, {});
    return null;
  }
  const raw = (data?.value ?? "").trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    await log("warn", "approval threshold is not a positive number — gate OFF", { raw });
    return null;
  }
  return n;
}

// ─── Emails that never enter the system ─────────────────────────────────────
//
// Two owner rules (29.11.2026), checked before anything is downloaded:
//
//   1. Donation receipts. A קבלה על תרומה is not a supplier document. Recognised
//      by the subject ("מסמך תרומה") or by the attachment name the donations
//      system gives its files (Asakim_…). Neither is ingested, and neither may
//      open a supplier card — which is exactly what one did in production.
//   2. Excluded senders, a list she keeps in Settings (app_settings
//      `ingest_excluded_senders`, one entry per line: a full address, or
//      "@domain" for every address at a domain).
//
// Both are labelled processed and LOGGED, with no alert: she chose these, and an
// alert for every newsletter she has already excluded would be a queue made of
// her own decision.
const DONATION_SUBJECT_MARK  = "מסמך תרומה";
const DONATION_FILE_PREFIX   = "asakim_";
const EXCLUDED_SENDERS_KEY   = "ingest_excluded_senders";

function isDonationReceipt(subject: string, filenames: string[]): boolean {
  if (subject.includes(DONATION_SUBJECT_MARK)) return true;
  return filenames.some((f) => f.trim().toLowerCase().startsWith(DONATION_FILE_PREFIX));
}

/** The excluded-senders list, lower-cased. Empty on a missing or unreadable setting. */
async function loadExcludedSenders(supabase: SupabaseClient, log: Logger): Promise<string[]> {
  const { data, error } = await supabase
    .from("app_settings").select("value").eq("key", EXCLUDED_SENDERS_KEY).maybeSingle();
  if (error) {
    await log("warn", `excluded senders unreadable — none excluded: ${error.message}`, {});
    return [];
  }
  return String(data?.value ?? "")
    .split(/[\n,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
}

/**
 * Every supplier, for matching. Paged (PostgREST stops at 1000 rows), and a
 * failed read THROWS: an empty list used to stand in for an unreadable one, and
 * then every document of the run matched nobody — a duplicate supplier card each,
 * and a queue of "supplier incomplete" alerts. Aborting is the honest answer;
 * nothing is labelled, so the next tick retries.
 */
async function loadAllSuppliers(supabase: SupabaseClient): Promise<SupplierRow[]> {
  const out: SupplierRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("suppliers")
      .select("id, name, category, hp, alt_names, email").order("id").range(from, from + 999);
    if (error) throw new Error(`suppliers read failed — run stopped before matching anything: ${error.message}`);
    out.push(...((data ?? []) as SupplierRow[]));
    if (!data || data.length < 1000) return out;
  }
}

/** "YYYY-MM-DD…" → the date; anything else → null. */
function isoDateOrNull(raw: string | null | undefined): string | null {
  const v = String(raw ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

function isExcludedSender(fromHeader: string, excluded: string[]): boolean {
  const addr = extractEmailAddress(fromHeader);
  if (!addr || excluded.length === 0) return false;
  return excluded.some((e) => e.startsWith("@") ? addr.endsWith(e) : addr === e);
}

interface InvoiceFileCtx {
  token:                string;
  msgId:                string;
  subject:              string;
  from:                 string;
  emailTs:              string;
  messageLink:          string;
  labelIds:             string[];
  partialRefundLabelId: string | null;
  managerEmail:         string;
  /** Pre-VAT approval threshold, or null when the gate is off. See loadApprovalThreshold. */
  approvalThreshold:    number | null;
  suppliers:            SupplierRow[];
  categoryNames:        string[];
  // True when this file is a credit note (חשבונית מס זיכוי) routed through the
  // invoice pipeline as a negative invoice rather than via the returns flow.
  isCreditNote:         boolean;
  // Stamped into invoices.gmail_label_source so a row's origin is visible in the
  // DB/UI. Defaults to the Gmail source label; the camera-capture path overrides
  // it with CAPTURE_LABEL_SOURCE. Optional so the email call site stays unchanged.
  labelSource?:         string;
  /**
   * Photographed by someone standing in front of the document, not pulled from a
   * mailbox. Changes exactly one behaviour — an invoice whose number this
   * supplier already has is reported back instead of being filed a second time.
   * Same flag, same single purpose, as on the non-invoice path.
   */
  captureMode?:         boolean;
  /** A document lost to the id overflow, being filed now (see restoreLostDocuments).
   *  If it was entered by hand in the meantime it is left alone, not duplicated. */
  restored?:            boolean;
}

// "delivery_note": the paper is a תעודת משלוח, not an invoice. NOTHING was written —
// the caller files it through handleNonInvoice instead (see isPureDeliveryNote).
type InvoiceFileOutcome = "created" | "skipped" | "alerted" | "error" | "delivery_note";

/**
 * The camera's own answer: this invoice is already on file.
 *
 * Only the capture path can return it, and the difference from the mailbox is
 * the person. Two emails carrying one invoice number can genuinely be two
 * documents and nobody is standing there to judge, so that path keeps both rows
 * and marks them. Here she IS standing there, with the paper in her hand, asking
 * the system a question — so the honest answer is "we have it", with the row to
 * open, and nothing is filed.
 */
interface InvoiceAlreadyOnFile {
  existing: {
    invoiceId: string; invoiceNumber: string; supplierName: string;
    invoiceDate?: string;
    /** Stripped before the reply when the caller is an employee (callerIsEmployee). */
    amount?: number | null;
  };
}

// Runs the full invoice pipeline for ONE file: extract → supplier → category →
// Drive + Storage upload → dedup → insert → category usage. Returns the outcome;
// the caller owns the Gmail label transition (applied once per email) and tallies.
// Multiple files from one email each call this independently, producing one
// invoice record per real invoice.
async function handleInvoiceFile(
  supabase: SupabaseClient,
  log:      Logger,
  file:     UsableFile,
  ctx:      InvoiceFileCtx,
  result:   IngestResult,
): Promise<InvoiceFileOutcome | InvoiceAlreadyOnFile> {
  const { token, msgId, subject, from, emailTs, messageLink, managerEmail, suppliers, categoryNames } = ctx;

  const extracted = await extractInvoice(file, categoryNames, null);
  await log("info", "extracted", { extracted, filename: file.filename }, msgId);

  // Before anything is written — no supplier card, no file, no alert — and before
  // the not_invoice hatch, which would park the delivery in the alerts instead.
  if (!ctx.isCreditNote && isPureDeliveryNote(extracted)) {
    await log("info", "routed as an invoice, but the heading says delivery note — filing it as one",
      { title: extracted.document_title, filename: file.filename, number: extracted.invoice_number }, msgId);
    return "delivery_note";
  }

  // Credit note: same pipeline, but the amounts are negative so the row nets
  // against the supplier balance and shows as a minus line in the invoice list.
  // Force the sign deterministically rather than trusting the extractor.
  if (ctx.isCreditNote) {
    extracted.total_amount      = -Math.abs(extracted.total_amount);
    extracted.amount_before_vat = -Math.abs(extracted.amount_before_vat);
    extracted.vat_amount        = -Math.abs(extracted.vat_amount);
    await log("info", "credit note — amounts negated", {
      total: extracted.total_amount, vendor: extracted.vendor_name,
    }, msgId);
  }

  // not_invoice escape hatch — the extractor refused to fabricate fields for a
  // non-invoice (order/receipt). Alert, skip the insert. (Belt-and-suspenders
  // alongside quickInvoiceCheck, which already drops obvious ads upstream.)
  if (extracted.missing_fields?.includes("not_invoice")) {
    await log("info", "extractor flagged as not_invoice, skipping ingest",
      { vendor: extracted.vendor_name, filename: file.filename }, msgId);
    // The file is stored BEFORE the alert, because the alert is now the only place
    // this document lives. It used to be raised with no file at all: the
    // reclassify popup had nothing to show, and reclassifying it created an
    // invoice/statement row with no document — and a photographed one was simply
    // gone. A failed upload still raises the alert; it just carries no file.
    let storageUrl = "";
    try {
      const key = buildStorageKey(
        "unclassified", null, file.attachmentId ?? "link", msgId, pickExtension(file.filename, file.mimeType),
      );
      storageUrl = await uploadToStorage(supabase, "invoices", new Date(), key, file.mimeType, file.bytes);
    } catch (e) {
      await log("error", `Storage upload failed (not_invoice): ${e instanceof Error ? e.message : e}`, undefined, msgId);
    }
    await insertAlertOnce(supabase, log, msgId, {
      type:    "document_misclassified",
      title:   "מסמך לא-חשבונית הגיע לתיבת החשבוניות",
      message: `המסמך מ-${extracted.vendor_name || "ספק לא ידוע"} זוהה כלא-חשבונית (כנראה הזמנה או קבלה). נא לבדוק במייל המקורי.`,
      payload: {
        gmailMessageId: msgId, subject, from, messageLink, extracted,
        storageUrl: storageUrl || undefined, mimeType: file.mimeType, filename: file.filename,
      },
    });
    return "alerted";
  }

  if (extracted.confidence === "low") {
    await log("warn", "low confidence extraction — flagging for manual review", { extracted }, msgId);
    // The alert itself is raised AFTER the insert, once the row has an id.
  }

  // Find or create supplier — precedence: ח.פ (hp) exact match → name fuzzy → create new.
  const extractedHp = normalizeHp(extracted.hp);

  // 1. hp dedupe — a tax-id match is authoritative; never create a second supplier
  //    for a vendor we already know by ח.פ, even when the name is spelled differently
  //    (Hebrew vs English, punctuation). Name-only path can't catch those.
  let matched: SupplierRow | null = extractedHp
    ? (suppliers.find(s => normalizeHp(s.hp) === extractedHp) ?? null)
    : null;

  if (matched) {
    const nameAgrees = similarityScore(extracted.vendor_name, matched.name) >= 0.85;
    if (extracted.vendor_name && !nameAgrees) {
      // Same ח.פ, different name → record the new spelling (best-effort) and raise
      // a "check supplier data" alert. dedupKeys=["supplierId"] so two hp-mismatched
      // invoices in ONE email each get their own alert (not suppressed).
      await log("info", `hp dedupe: matched supplier ${matched.id} by ח.פ, name differs`,
        { extractedName: extracted.vendor_name, existingName: matched.name, hp: extractedHp }, msgId);
      await appendAltName(supabase, matched.id, extracted.vendor_name, log, msgId);
      await insertAlertOnce(supabase, log, msgId, {
        type:    "supplier_details_review",
        title:   "בדוק האם נתוני הספק תואמים",
        message: `חשבונית עם ח.פ ${extractedHp} שויכה לספק "${matched.name}", אך השם בחשבונית הוא "${extracted.vendor_name}". יש לוודא שמדובר באותו ספק.`,
        payload: { gmailMessageId: msgId, subject, messageLink, supplierId: matched.id, hp: extractedHp, existingName: matched.name, extractedName: extracted.vendor_name },
      }, ["supplierId"]);
    } else {
      await log("info", `hp dedupe: matched supplier ${matched.id} by ח.פ (name agrees)`, { hp: extractedHp }, msgId);
    }
  } else {
    // 2. NAME-FALLBACK (secondary) — used ONLY when hp is absent/unmatched. ח.פ (step 1
    //    above) is the primary key; name-fuzzy stays as the documented secondary fallback.
    matched = findBestSupplier(extracted.vendor_name, suppliers);
  }

  let supplierId: string | null = matched?.id ?? null;
  const supplierDefaultCat: string | null = (matched?.category ?? "").trim() || null;
  let isNewSupplier = false;
  if (!supplierId && extracted.vendor_name) {
    // 3. New supplier — store the extracted ח.פ (if any) so the NEXT invoice from
    //    this vendor dedupes by hp. Contact/phone still unknown → supplier_incomplete.
    const seedCategory = (extracted.category ?? "").trim() || null;
    const { data: created, error: supErr } = await supabase
      .from("suppliers")
      .insert({ name: extracted.vendor_name, category: seedCategory, hp: extractedHp || null, needs_details: true })
      .select("id, category")
      .single();
    if (supErr) {
      await log("error", `supplier insert failed: ${supErr.message}`, undefined, msgId);
    } else {
      supplierId    = created!.id as string;
      isNewSupplier = true;
      suppliers.push({ id: supplierId, name: extracted.vendor_name, category: created!.category ?? null, hp: extractedHp || null });
      await log("info", `created new supplier ${supplierId} (category: ${seedCategory ?? "(none)"})`,
        { name: extracted.vendor_name, hp: extractedHp || null }, msgId);
      // New supplier created silently from the invoice — prompt the owner to fill
      // in ח.פ / contact details. Same type + payload shape as payments-ingest so
      // the frontend handles both identically.
      await insertAlertOnce(supabase, log, msgId, {
        type:    "supplier_incomplete",
        title:   "ספק חדש - השלימי פרטים",
        message: `נוצר ספק חדש '${extracted.vendor_name}' מתוך חשבונית. השלימי ח.פ ופרטי קשר.`,
        payload: { supplierId, typedSupplierName: extracted.vendor_name, gmailMessageId: msgId },
      });
    }
  }

  // Category precedence: supplier default → AI.
  let finalCategory = extracted.category;
  if (supplierDefaultCat) {
    finalCategory = supplierDefaultCat;
    await log("info", `category from supplier default: ${finalCategory}`, undefined, msgId);
  } else if (isNewSupplier) {
    await log("info", `category from AI (new supplier, seeded as default): ${finalCategory}`, undefined, msgId);
  } else {
    await log("info", `category from AI (no supplier default): ${finalCategory}`, undefined, msgId);
  }

  // Duplicate invoice-number alert (non-terminal — still insert with is_duplicate)
  let isDuplicate = false;
  if (supplierId && extracted.invoice_number) {
    // A row from THIS email is not a duplicate of it — it is this same file filed
    // by an earlier attempt, and the dedup guard below skips it. Without the
    // exclusion a retry of a partly-failed email raised `invoice_duplicate`
    // against its own invoice. NULL-safe: rows with no message id still count.
    //
    // Two rules (review 01.12, findings 2 and 6):
    //  · THE SIGN. A credit note legitimately reuses an invoice's number (the
    //    unique index exempts negatives for exactly that reason). Matching across
    //    signs answered a photographed credit note "already on file" and filed
    //    nothing — the credit existed nowhere.
    //  · THE SPACES. Numbers compare TRIMMED, as the index does: "12345 " on file
    //    and "12345" in the email are one number. Fetched by containment, then
    //    filtered exactly here, because PostgREST cannot btrim a column.
    const wantNum = extracted.invoice_number.trim();
    const isCreditDoc = ctx.isCreditNote || Number(extracted.total_amount) < 0;
    const { data: dupCand, error: dupInvErr } = await supabase
      .from("invoices").select("id, invoice_date, total_amount, supplier_name, invoice_number")
      .eq("supplier_id", supplierId)
      .filter("invoice_number", "match", trimmedNumberPattern(wantNum))
      .or(`gmail_message_id.is.null,gmail_message_id.neq.${msgId}`)
      .limit(50);
    if (dupInvErr) throw new Error(`duplicate-number check failed: ${dupInvErr.message}`);
    const dupInv = (dupCand ?? []).filter((r: { invoice_number?: string | null; total_amount?: number | null }) =>
      String(r.invoice_number ?? "").trim() === wantNum
      && (Number(r.total_amount ?? 0) < 0) === isCreditDoc);
    if (dupInv.length > 0 && ctx.restored) {
      await log("info", "restore: already on file — not filed again",
        { existingId: dupInv[0].id, invoiceNumber: extracted.invoice_number }, msgId);
      return "skipped";
    }
    if (dupInv.length > 0) {
      // ── She is holding the paper and asking ──────────────────────────────
      //
      // The camera path answers "we already have it" and files NOTHING: no row,
      // no Drive copy, no Storage upload, no alert. The mailbox keeps its own
      // behaviour below — two emails with one number can be two real documents,
      // and there nobody is present to decide.
      if (ctx.captureMode) {
        await log("info", "capture: invoice already on file — not filed again",
          { existingId: dupInv[0].id, invoiceNumber: extracted.invoice_number }, msgId);
        return {
          existing: {
      // `supplierDisplayName` is declared further down — reading it here was a
      // ReferenceError (TDZ) on every camera capture of an invoice already on file.
            invoiceId:     String(dupInv[0].id),
            invoiceNumber: extracted.invoice_number ?? "",
            // The row on file, not the photo: this is what she will see on opening it.
            supplierName:  String(dupInv[0].supplier_name ?? "") || matched?.name || extracted.vendor_name || "",
            invoiceDate:   String(dupInv[0].invoice_date ?? ""),
            amount:        dupInv[0].total_amount != null ? Number(dupInv[0].total_amount) : null,
          },
        };
      }
      isDuplicate = true;
      await log("warn", "duplicate invoice number for supplier", { existingId: dupInv[0].id }, msgId);
      await insertAlertOnce(supabase, log, msgId, {
        type:    "invoice_duplicate",
        title:   "חשבונית כפולה",
        message: `קיימת כבר חשבונית עם מספר ${extracted.invoice_number} לספק זה.`,
        payload: { gmailMessageId: msgId, subject, messageLink, supplierId, invoiceNumber: extracted.invoice_number, existingInvoiceId: dupInv[0].id },
      });
    }
  }

  // The same for a restored document with NO number: the paper may have been
  // photographed several times while every attempt was being refused.
  if (ctx.restored && supplierId && !extracted.invoice_number) {
    let q = supabase.from("invoices").select("id")
      .eq("supplier_id", supplierId).eq("total_amount", extracted.total_amount);
    q = extracted.invoice_date ? q.eq("invoice_date", extracted.invoice_date) : q.is("invoice_date", null);
    const { data: same, error: sameErr } = await q.limit(1);
    if (sameErr) throw new Error(`restore duplicate check failed: ${sameErr.message}`);
    if (same?.[0]) {
      await log("info", "restore: same supplier, date and total already on file — not filed again", { existingId: same[0].id }, msgId);
      return "skipped";
    }
  }

  // החזר חלקי: the Gmail label (the owner applies it by hand) OR the supplier's
  // own setting (suppliers.partial_return, "החזר חלקי" on the supplier card).
  const partialReturn =
    (ctx.partialRefundLabelId !== null && ctx.labelIds.includes(ctx.partialRefundLabelId)) ||
    (supplierId ? await supplierIsPartialReturn(supabase, supplierId) : false);

  // Per-file dedup discriminator: invoice_number when present, else a hash of
  // the file's bytes (see fileFingerprint — the Gmail attachmentId it replaces is
  // not stable across fetches). Goes into the Storage key so two numberless
  // invoices in the same email produce two distinct storage paths, and a retry of
  // the same file produces the same one.
  const contentTag = await fileFingerprint(file.bytes);
  const fileTag = extracted.invoice_number || contentTag;

  // Supabase Storage (in-app preview). NB: the Drive upload is deferred until
  // AFTER the dedup guard below. Storage is upsert-idempotent (deterministic key)
  // so it's safe to run here; Drive create is NOT idempotent, so uploading it
  // before the guard was what let a reprocessed/retried email leave a second
  // (orphan) Drive file while the DB stayed correctly deduped.
  const supplierDisplayName = matched?.name ?? extracted.vendor_name;

  // Is the date believable? (../_shared/doc-date.ts). A MISSING invoice date is
  // not held here — the ledger already carries an undated row as `undated` and
  // says so; what is held is a date that is there and implausible.
  const judged: JudgedDate = judgeDocDate(extracted.invoice_date, { capture: ctx.captureMode });
  if (judged.yearAdjusted) extracted.invoice_date = judged.date ?? extracted.invoice_date;
  const dateHeld = judged.suspect === "old" || judged.suspect === "future";
  // Storage prefix and Drive folder come from a date that cannot open a folder
  // for a year that is over (see filingDay / resolveInvoiceFolder).
  const invoiceDateObj = new Date(filingDay(judged, emailTs));

  let storagePath = "";
  try {
    const storageKey = buildStorageKey(
      "invoice", supplierId, fileTag, msgId, pickExtension(file.filename, file.mimeType),
    );
    storagePath = await uploadToStorage(supabase, "invoices", invoiceDateObj, storageKey, file.mimeType, file.bytes);
    await log("info", "uploaded to Storage", { storagePath }, msgId);
  } catch (e) {
    await log("error", `Storage upload failed: ${e instanceof Error ? e.message : e}`, undefined, msgId);
    result.errors.push(`Storage upload failed for ${msgId}`);
  }

  // Suspicious date: logged here, held below (awaiting_approval) and alerted
  // once the row has an id. Replaces the old "over 3 months" info alert, which
  // only said so and let the row count as if nothing were wrong.
  if (dateHeld) {
    await log("warn", "invoice date suspect — held for review",
      { invoiceDate: judged.original, stored: judged.date, suspect: judged.suspect, yearAdjusted: judged.yearAdjusted }, msgId);
  }

  // Dedup guard then insert.
  // Numbered:    gmail_message_id + invoice_number + supplier_id.
  // Numberless:  gmail_message_id + the file's content tag inside storage_url
  //              (unique per file via fileTag) — supports multiple numberless
  //              invoices from one email. Matched on the tag, not the whole path,
  //              so a retry whose extraction read a different date or supplier
  //              (both part of the path) still finds the row it filed before.
  let existingInv: { id: string } | null = null;
  if (supplierId && extracted.invoice_number) {
    const { data, error: dedupErr } = await supabase.from("invoices").select("id")
      .eq("gmail_message_id", msgId)
      .filter("invoice_number", "match", trimmedNumberPattern(extracted.invoice_number))
      .eq("supplier_id", supplierId)
      .limit(1);
    // A failed dedup read is NOT "no duplicate": it filed a second row and a
    // second Drive copy. Throw — the email is retried, nothing is filed twice.
    if (dedupErr) throw new Error(`dedup check failed: ${dedupErr.message}`);
    existingInv = data?.[0] ?? null;
  } else if (!extracted.invoice_number) {
    const { data, error: dedupErr } = await supabase.from("invoices").select("id")
      .eq("gmail_message_id", msgId)
      .like("storage_url", `%-${contentTag}-${msgId}.%`)
      .limit(1);
    // A failed dedup read is NOT "no duplicate": it filed a second row and a
    // second Drive copy. Throw — the email is retried, nothing is filed twice.
    if (dedupErr) throw new Error(`dedup check failed: ${dedupErr.message}`);
    existingInv = data?.[0] ?? null;
    // The tag lives in storage_url — so a row whose Storage upload FAILED has
    // none, and neither do rows filed before the tag (they carry the old
    // attachment-id key). Without a second look a retry, or a requeue of an old
    // email, filed the same document again (review 01.12, small 4). The second
    // look: this email, no number, the same total on the same date.
    if (!existingInv) {
      let q = supabase.from("invoices").select("id")
        .eq("gmail_message_id", msgId)
        .or("invoice_number.is.null,invoice_number.eq.")
        .eq("total_amount", extracted.total_amount);
      q = extracted.invoice_date ? q.eq("invoice_date", extracted.invoice_date) : q.is("invoice_date", null);
      const { data: same, error: sameErr } = await q.limit(1);
      if (sameErr) throw new Error(`dedup check failed: ${sameErr.message}`);
      existingInv = same?.[0] ?? null;
    }
  } else if (storagePath) {
    const { data, error: dedupErr } = await supabase.from("invoices").select("id")
      .eq("gmail_message_id", msgId)
      .eq("storage_url", storagePath)
      .limit(1);
    // A failed dedup read is NOT "no duplicate": it filed a second row and a
    // second Drive copy. Throw — the email is retried, nothing is filed twice.
    if (dedupErr) throw new Error(`dedup check failed: ${dedupErr.message}`);
    existingInv = data?.[0] ?? null;
  }
  if (existingInv) {
    await log("info",
      `skipped duplicate invoice: ${extracted.invoice_number || "(no number)"} for message ${msgId}`,
      { existingId: existingInv.id }, msgId);
    return "skipped";
  }

  // Not a duplicate → NOW upload to Drive. Deferring the upload past the dedup
  // guard means a reprocessed/retried email (which returns "skipped" above) never
  // creates a second Drive file. driveUploadFile is NOT idempotent — Drive permits
  // duplicate filenames and mints a fresh id every call — so this MUST stay below
  // the guard. A Drive failure here is non-fatal (empty link, still inserts) — the
  // same behaviour as before.
  let driveFileLink = "", monthFolderLink = "", driveFileId = "";
  const invoiceFilename = buildInvoiceFilename(
    supplierDisplayName, extracted.invoice_number, extracted.invoice_date, file.filename, file.mimeType,
  );
  try {
    const target = await resolveInvoiceFolder(token, driveDay(judged, emailTs), partialReturn);
    const uploaded = await driveUploadFile(token, target.fileFolderId, invoiceFilename, file.mimeType, file.bytes);
    driveFileLink   = uploaded.webViewLink;
    driveFileId     = uploaded.id;
    monthFolderLink = await driveGetFolderLink(token, target.monthFolderId);
    await log("info", "uploaded to Drive", { fileId: uploaded.id }, msgId);
  } catch (e) {
    await log("error", `Drive upload failed: ${e instanceof Error ? e.message : e}`, undefined, msgId);
    result.errors.push(`Drive upload failed for ${msgId}`);
  }


  // ── approval gate ───────────────────────────────────────────────────────────
  // Math.abs is deliberate. completeAmounts works on MAGNITUDES and credit notes
  // are negated afterwards (see the isCreditNote block above), so without abs a
  // −₪30,000 credit note slips under a ₪20,000 threshold and never stops.
  //
  // PRE-VAT, the owner's rule: the threshold is about the size of the purchase,
  // not about what the tax adds on top of it.
  //
  // The invoice is still inserted normally. The gate marks it and asks; it does
  // not hold the document hostage — a filed invoice that the owner cannot see is
  // worse than one she has yet to rule on.
  // Same 22003 guard as the delivery-note path, and it matters more here: losing
  // an invoice loses money owed. A figure that cannot be stored is dropped, the
  // invoice is filed as needs_review with the reason on the row, and an alert
  // carries it to the owner. The gate below then measures the SANITISED figure —
  // reading a threshold off a number Postgres refused would be meaningless.
  const money = storableAmounts({
    total_amount:      extracted.total_amount,
    amount_before_vat: extracted.amount_before_vat,
    vat_amount:        extracted.vat_amount,
  });
  const amountUnreadable = money.dropped.length > 0;

  const preVat = Math.abs(Number(money.values.amount_before_vat ?? 0)) || 0;
  const overThreshold = ctx.approvalThreshold !== null && preVat > ctx.approvalThreshold;
  const insertRow: Record<string, unknown> = {
    supplier_id:        supplierId,
    // Use the matched supplier's official name (from supplier details), not the
    // AI-read vendor text / logo, so balance nets correctly (it's keyed by
    // supplier_name). Falls back to extracted.vendor_name for brand-new suppliers.
    supplier_name:      supplierDisplayName,
    invoice_number:     extracted.invoice_number,
    invoice_date:       extracted.invoice_date || null,
    ...money.values,
    category:           finalCategory,
    line_items:         extracted.line_items.join("\n"),
    ai_confidence:      extracted.confidence,
    status:             (extracted.confidence === "low" || amountUnreadable)
                          ? "needs_review" : "ממתין",
    is_duplicate:       isDuplicate,
    has_error:          amountUnreadable,
    error_reason:       amountUnreadable
                          ? `סכום לא קריא: ${money.dropped.join(", ")}` : null,
    // Held for the owner: over the approval threshold, OR a date nobody should
    // trust. Both count and mark (ledger `pendingApproval`), neither hides.
    awaiting_approval:  overThreshold || dateHeld,
    partial_return:     partialReturn,
    drive_file_link:    driveFileLink,
    storage_url:        storagePath || null,
    month_folder_link:  monthFolderLink,
    drive_folder_link:  monthFolderLink,
    message_link:       messageLink,
    gmail_message_id:   msgId,
    email_subject:      subject,
    gmail_label_source: ctx.labelSource ?? SOURCE_LABEL_NAME,
    received_at:        emailTs,
    sender_name:        from,
    email_sender:       from,
  };

  // `.select("id")` so the approval alert can name the row it is about. The
  // alert is useless without it: approving or rejecting means acting on THIS
  // invoice, and every other alert that resolves to an invoice has to go looking
  // for it by gmail_message_id afterwards.
  const { data: insertedRows, error: insErr } = await supabase
    .from("invoices").insert(insertRow).select("id");
  let dupInsertedId: string | null = null;
  if (insErr) {
    // Two different unique indexes can refuse the row (review 01.12, finding 6):
    //  · invoices_msg_invnum_supplier_uidx — THIS email's own row, written by a
    //    concurrent run of it. Skipping is right: the row exists.
    //  · invoices_supplier_number_unique — ANOTHER document with this supplier's
    //    number got there first (the camera and the mailbox at the same moment,
    //    or a number the check above missed). Skipping lost a real document with
    //    the email marked processed and its file orphaned in Drive. It is filed
    //    as a duplicate instead, with the alert, like every other duplicate.
    if (insErr.code === "23505" && /invoices_supplier_number_unique/.test(insErr.message ?? "")) {
      await log("warn", "number taken by another document — filing as a duplicate", { code: insErr.code }, msgId);
      const { data: dupRows, error: dupErr } = await supabase
        .from("invoices").insert({ ...insertRow, is_duplicate: true }).select("id");
      if (dupErr) {
        await log("error", `duplicate insert failed: ${dupErr.message}`, { code: dupErr.code }, msgId);
        result.errors.push(`Invoice insert failed for ${msgId}: ${dupErr.message}`);
        return "error";
      }
      const { data: keeper } = await supabase.from("invoices").select("id")
        .eq("supplier_id", supplierId!).neq("id", dupRows?.[0]?.id ?? "")
        .filter("invoice_number", "match", trimmedNumberPattern(String(extracted.invoice_number)))
        .eq("is_duplicate", false).gte("total_amount", 0).order("created_at").limit(1);
      await insertAlertOnce(supabase, log, msgId, {
        type:    "invoice_duplicate",
        title:   "חשבונית כפולה",
        message: `חשבונית ${extracted.invoice_number} כבר קיימת לספק הזה. נשמרה ומסומנת ככפולה — יש להשוות ולהחליט.`,
        payload: { invoiceId: dupRows?.[0]?.id ?? null, existingInvoiceId: keeper?.[0]?.id ?? null,
                   supplierId, invoiceNumber: extracted.invoice_number, gmailMessageId: msgId, messageLink },
      });
      // NOT returned here (second review, ק4): the row goes on through the
      // alerts below like any other — over the approval threshold, a suspect
      // date, an unreadable amount, a missing file. A duplicate held for
      // approval that nobody is asked about is the gate quietly skipped.
      dupInsertedId = dupRows?.[0]?.id ?? null;
      isDuplicate = true;
    } else {
      // Nothing was filed from this upload, whatever the reason — its Drive copy
      // goes to the bin (ק5), best-effort.
      if (driveFileId) {
        try { await driveTrashFile(token, driveFileId) }
        catch (e) { await log("warn", `orphan Drive copy not trashed: ${e instanceof Error ? e.message : e}`, { fileId: driveFileId }, msgId) }
      }
      // ONLY this index means "the row exists" (31.12.2026). Every other 23505
      // used to be read that way too — and when the id counter passed 999 and
      // lpad(…,3) cut 1000 down to 100, the primary key refused the row and the
      // document was reported as "already on file" while it was filed nowhere.
      // Any other refusal is a failure: it is retried, then parked with an alert.
      if (insErr.code === "23505" && /invoices_msg_invnum_supplier_uidx/.test(insErr.message ?? "")) {
        await log("info", "same-email row already filed by a concurrent run — skipping", { code: insErr.code }, msgId);
        return "skipped";
      }
      await log("error", `invoice insert failed: ${insErr.message}`, { code: insErr.code }, msgId);
      result.errors.push(`Invoice insert failed for ${msgId}: ${insErr.message}`);
      return "error";
    }
  }
  const insertedId: string | null = dupInsertedId ?? insertedRows?.[0]?.id ?? null;

  // Low confidence. Raised here and not where it is detected, so it can NAME the
  // invoice: before the insert it carried only the email's id, and a click opened
  // whichever invoice of that email came first — or nothing, when the photo turned
  // out to be already on file and no row was ever written (owner, 29.12.2026).
  if (extracted.confidence === "low") {
    const raised = await insertAlertOnce(supabase, log, msgId, {
      type:    "invoice_low_confidence",
      title:   "חשבונית בוודאות נמוכה",
      message: `החשבונית מ-${supplierDisplayName || "ספק לא ידוע"} נשמרה בסטטוס 'נדרש בירור' — נא לבדוק.`,
      payload: {
        gmailMessageId: msgId, invoiceId: insertedId, supplierId,
        invoiceNumber: extracted.invoice_number ?? "",
        storageUrl: storagePath || null, driveFileLink,
        subject, from, messageLink, extracted,
      },
    }, ["invoiceId"]);
    if (raised && managerEmail) {
      // The in-app alert is the record; the email is a courtesy copy. A failure
      // is logged and never fails the invoice.
      try {
        await gmailSendAlertEmail(token, managerEmail,
          "חשבונית — נדרשת בדיקה ידנית",
          `נושא: ${subject}\nספק (מזוהה): ${extracted.vendor_name}\nשדות חסרים: ${extracted.missing_fields.join(", ")}\nקישור למייל: ${messageLink}`);
      } catch (e) {
        await log("warn", `alert email copy not sent: ${e instanceof Error ? e.message : String(e)}`, undefined, msgId);
      }
    }
  }

  // ── the approval alert ──────────────────────────────────────────────────────
  // Everything needed to decide travels IN THE PAYLOAD — supplier, number, date,
  // both amounts, the threshold that stopped it, and the links to the document
  // and the source email. Same shape as invoice_low_confidence, and for the same
  // reason: an alert that forces the owner to go and look things up before she
  // can answer it is an alert she will leave sitting.
  //
  // dedupKeys ["invoiceId"] — one email can carry several invoices, and each big
  // one deserves its own decision. Without it the second invoice in an email
  // would be silently suppressed as "an alert of this type already exists".
  // An invoice filed without its figure moves no balance, so it cannot be left to
  // be noticed on a list. dedupKeys ["invoiceId"] for the same reason as below:
  // one email can carry several invoices.
  if (amountUnreadable) {
    await log("warn", "invoice amount was not storable — filed for review without it",
      { invoiceId: insertedId, dropped: money.dropped }, msgId);
    await insertAlertOnce(supabase, log, msgId, {
      type:    "invoice_amount_unreadable",
      title:   "סכום לא נקרא בחשבונית — דורש השלמה",
      message: `חשבונית ${extracted.invoice_number || ""} מ-${supplierDisplayName || extracted.vendor_name || "ספק לא ידוע"} נקלטה, אך הסכום שנקרא ממנה אינו סכום אפשרי והושאר ריק. עד להשלמה היא אינה משפיעה על יתרת הספק.`,
      payload: {
        gmailMessageId: msgId,
        invoiceId:      insertedId,
        supplierId,
        supplierName:   supplierDisplayName || extracted.vendor_name || "",
        invoiceNumber:  extracted.invoice_number ?? "",
        fields:         money.dropped,
        driveFileLink,
        storageUrl:     storagePath || null,
        subject,
        from,
        messageLink,
      },
    }, ["invoiceId"]);
    result.alerts++;
  }

  if (overThreshold) {
    await log("warn", "invoice over approval threshold — awaiting owner decision", {
      invoiceId: insertedId, preVat, threshold: ctx.approvalThreshold,
    }, msgId);
    await insertAlertOnce(supabase, log, msgId, {
      type:    "invoice_approval_required",
      title:   "חשבונית גדולה — נדרש אישור",
      message: `חשבונית ${extracted.invoice_number || ""} מ-${supplierDisplayName || extracted.vendor_name || "ספק לא ידוע"} על ${fmtIls(preVat)} לפני מע"מ עברה את סף האישור (${fmtIls(ctx.approvalThreshold ?? 0)}). נא לאשר או לדחות.`,
      payload: {
        gmailMessageId:  msgId,
        invoiceId:       insertedId,
        supplierId,
        supplierName:    supplierDisplayName || extracted.vendor_name || "",
        invoiceNumber:   extracted.invoice_number ?? "",
        invoiceDate:     extracted.invoice_date ?? "",
        amountBeforeVat: extracted.amount_before_vat,
        vatAmount:       extracted.vat_amount,
        totalAmount:     extracted.total_amount,
        threshold:       ctx.approvalThreshold,
        isCreditNote:    ctx.isCreditNote,
        category:        finalCategory,
        lineItems:       extracted.line_items.join("\n"),
        driveFileLink,
        storageUrl:      storagePath || null,
        subject,
        from,
        messageLink,
      },
    }, ["invoiceId"]);
    result.alerts++;
  }

  // The date gate. Same payload as the approval gate above, so the same
  // approve / reject dialog serves it; a separate type, because the question
  // is different — "is this the date?" rather than "is this much expected?".
  if (dateHeld) {
    await insertAlertOnce(supabase, log, msgId, {
      type:    "invoice_date_suspect",
      title:   "תאריך חשוד בחשבונית — נדרש אישור",
      message: `חשבונית ${extracted.invoice_number || ""} מ-${supplierDisplayName || extracted.vendor_name || "ספק לא ידוע"}: ${suspicionText(judged)} ` +
               `החשבונית נשמרה ונספרת ביתרה, ומסומנת כממתינה עד אישור.`,
      payload: {
        gmailMessageId:  msgId,
        invoiceId:       insertedId,
        supplierId,
        supplierName:    supplierDisplayName || extracted.vendor_name || "",
        invoiceNumber:   extracted.invoice_number ?? "",
        invoiceDate:     extracted.invoice_date ?? "",
        originalDate:    judged.original,
        dateSuspect:     judged.suspect,
        yearAdjusted:    judged.yearAdjusted,
        amountBeforeVat: extracted.amount_before_vat,
        vatAmount:       extracted.vat_amount,
        totalAmount:     extracted.total_amount,
        isCreditNote:    ctx.isCreditNote,
        category:        finalCategory,
        lineItems:       extracted.line_items.join("\n"),
        driveFileLink,
        storageUrl:      storagePath || null,
        subject,
        from,
        messageLink,
      },
    }, ["invoiceId"]);
    result.alerts++;
  }

  // A zero total, or no supplier at all, used to be filed in silence: a row
  // that moves no balance, or one that belongs to nobody, looks exactly like a
  // finished invoice on every list. (An UNREADABLE amount has its own alert
  // above; this is a figure that was read and is 0.)
  // Filed with NO copy of the document anywhere — Drive and Storage both
  // failed (each is logged where it happened). The row looks complete and its
  // "view document" opens nothing; the email is the only copy left.
  if (!driveFileLink && !storagePath) {
    await insertAlertOnce(supabase, log, msgId, {
      type:    "document_file_missing",
      title:   "מסמך נשמר בלי קובץ — לבדיקה",
      message: `חשבונית ${extracted.invoice_number || ""} מ-${supplierDisplayName || extracted.vendor_name || "ספק לא ידוע"} נקלטה, ` +
               `אבל הקובץ לא נשמר לא בדרייב ולא באחסון. המייל המקורי הוא העותק היחיד — כדאי לשמור אותו.`,
      payload: { gmailMessageId: msgId, invoiceId: insertedId, subject, from, messageLink },
    }, ["invoiceId"]);
    result.alerts++;
  }

  const zeroTotal = !amountUnreadable && money.values.total_amount != null &&
    Number(money.values.total_amount) === 0;
  if (!supplierId || zeroTotal) {
    const what = !supplierId && zeroTotal ? "בלי ספק ובסכום 0"
      : !supplierId ? "בלי ספק" : "בסכום 0";
    await log("warn", `invoice filed ${!supplierId ? "without a supplier" : "with a zero total"} — alerting`,
      { invoiceId: insertedId }, msgId);
    await insertAlertOnce(supabase, log, msgId, {
      type:    "invoice_incomplete",
      title:   `חשבונית ${what} — לבדיקה`,
      message: `חשבונית ${extracted.invoice_number || ""} מ-${extracted.vendor_name || "שולח לא מזוהה"} נקלטה ${what}. ` +
               `נא לפתוח ולהשלים${!supplierId ? " ספק" : ""}${zeroTotal ? (!supplierId ? " וסכום" : " סכום") : ""}, או למחוק אם אינה חשבונית.`,
      payload: {
        gmailMessageId: msgId, invoiceId: insertedId, supplierId,
        invoiceNumber: extracted.invoice_number ?? "", noSupplier: !supplierId, zeroTotal,
        subject, from, messageLink,
      },
    }, ["invoiceId"]);
    result.alerts++;
  }

  // Update supplier_categories + categories usage (tracks the FINAL category)
  if (supplierId && finalCategory) {
    const { data: existingSc } = await supabase
      .from("supplier_categories")
      .select("id, usage_count")
      .eq("supplier_id", supplierId)
      .eq("category", finalCategory)
      .maybeSingle();
    // Bookkeeping, not the invoice: a failure is logged (it decides the next
    // invoice's default category) and never fails the document.
    const scRes = existingSc
      ? await supabase.from("supplier_categories")
          .update({ usage_count: (existingSc.usage_count ?? 0) + 1, last_used_at: new Date().toISOString() })
          .eq("id", existingSc.id)
      : await supabase.from("supplier_categories")
          .insert({ supplier_id: supplierId, category: finalCategory, usage_count: 1 });
    if (scRes.error) await log("warn", `supplier category usage not recorded: ${scRes.error.message}`, { supplierId, finalCategory }, msgId);

    if (!categoryNames.includes(finalCategory)) {
      const { error: cErr } = await supabase.from("categories").insert({ name: finalCategory, usage_count: 1 });
      if (cErr) await log("warn", `new category not recorded: ${cErr.message}`, { finalCategory }, msgId);
      categoryNames.push(finalCategory);
    } else {
      const { data: cat } = await supabase.from("categories").select("usage_count").eq("name", finalCategory).single();
      if (cat) {
        const { error: cErr } = await supabase.from("categories").update({ usage_count: (cat.usage_count ?? 0) + 1 }).eq("name", finalCategory);
        if (cErr) await log("warn", `category usage not recorded: ${cErr.message}`, { finalCategory }, msgId);
      }
    }
  }

  // The third leg of the chain, opened by the invoice itself — see
  // `openPipelineForInvoice` below. Never for a credit note (nothing arrived) and
  // never for a duplicate (the original already carries the chain).
  //
  // FIRST the automatic match (`autoLinkDelivery`): when exactly one delivery of
  // this supplier fits this invoice, the invoice belongs to IT, and opening a
  // shell beside it would put two rows on the screen for one shipment. Only an
  // invoice that matched nothing goes on to open a pipeline of its own.
  if (insertedId && supplierId && !isDuplicate && !ctx.isCreditNote) {
    const linkedNote = await autoLinkDelivery(supabase, log, msgId, supplierId, {
      invoiceId: String(insertedId), date: extracted.invoice_date ?? null,
    });
    if (!linkedNote) {
      await openPipelineForInvoice(supabase, log, msgId, {
        invoiceId:     String(insertedId),
        supplierId,
        supplierName:  supplierDisplayName || extracted.vendor_name || "",
        invoiceDate:   extracted.invoice_date ?? null,
      });
    }
  }

  // A credit note is a negative invoice AND a returns row (owner, 31.10). The
  // invoice moves the balance; the returns row is documentation — the open
  // return it answers, closed, or a new closed one that says where it came from.
  // Never for a duplicate: the original already found (or opened) its return.
  if (insertedId && supplierId && !isDuplicate && ctx.isCreditNote) {
    await autoLinkCreditToReturn(supabase, log, msgId, {
      invoiceId:     String(insertedId),
      supplierId,
      invoiceNumber: extracted.invoice_number ?? "",
      invoiceDate:   extracted.invoice_date ?? null,
      totalAmount:   Number(money.values.total_amount ?? 0),
      storagePath:   storagePath || null,
      from,
      supplierName:  supplierDisplayName || extracted.vendor_name || "",
    });
  }

  await log("info", "invoice ingested",
    { supplierId, isNewSupplier, isDuplicate, category: finalCategory, filename: file.filename }, msgId);
  return "created";
}

/**
 * An invoice that arrived before its goods opens a pipeline of its own.
 *
 * The model the owner settled on: order, delivery and invoice are three parts of
 * one chain and EACH can start it. Two of the three did. The invoice leg existed
 * only as a BUTTON on the invoice card — so an invoice that reached the mailbox
 * before its delivery note sat outside the chain until somebody happened to open
 * it and press. "החשבוניות לא פותחות פייפליין", and they did not.
 *
 * Two guards, and both are the owner's decision (08.09.2026):
 *
 *   goods suppliers only — a row opened for the accountant's fee or the rent is a
 *     delivery that will never arrive, and a goods screen filling with invoices
 *     that have no goods behind them is a screen she stops reading. "Sends goods"
 *     is asked of the history, not guessed: a delivery note or an order on file.
 *
 *   nothing already waiting — if a delivery of his is waiting for an invoice, this
 *     invoice probably belongs to IT, and that is a match a person confirms (§6.f).
 *     The delivery page already offers it as a candidate. Opening a shell beside
 *     it would put two rows on the screen for one shipment, which is the exact
 *     duplication the whole arrival flow exists to prevent.
 *
 * Silent when it declines: the invoice is filed either way, and the button on the
 * card still opens a chain by hand for the case the history could not predict.
 */
async function openPipelineForInvoice(
  supabase: SupabaseClient,
  log: Logger,
  msgId: string,
  inv: { invoiceId: string; supplierId: string; supplierName: string; invoiceDate: string | null },
): Promise<void> {
  try {
    // Does this supplier send goods at all? One delivery note or one order on
    // file is enough — both mean somebody has handled physical goods from him.
    const [noteRes, orderRes] = await Promise.all([
      supabase.from("delivery_notes").select("id", { count: "exact", head: true })
        .eq("supplier_id", inv.supplierId),
      supabase.from("orders").select("id", { count: "exact", head: true })
        .eq("supplier_id", inv.supplierId),
    ]);
    if ((noteRes.count ?? 0) === 0 && (orderRes.count ?? 0) === 0) {
      await log("info", "invoice pipeline not opened — supplier has no goods history",
        { invoiceId: inv.invoiceId, supplierId: inv.supplierId }, msgId);
      return;
    }

    // Is one of his deliveries already waiting for an invoice? Then this invoice
    // is a CANDIDATE for it, not the start of something new.
    const { data: waiting } = await supabase.from("delivery_notes")
      .select("id").eq("supplier_id", inv.supplierId)
      .eq("stage", "awaiting_invoice").limit(1);
    if (waiting && waiting.length > 0) {
      await log("info", "invoice pipeline not opened — a delivery is already waiting for one",
        { invoiceId: inv.invoiceId, deliveryNoteId: waiting[0].id }, msgId);
      return;
    }

    const { data: note, error } = await supabase.from("delivery_notes").insert({
      supplier_id:   inv.supplierId,
      supplier_name: inv.supplierName || null,
      note_number:   "",
      date:          inv.invoiceDate || new Date().toISOString().slice(0, 10),
      amount:        0,
      status:        "linked",
      // The invoice is in and the goods are not — the mirror image of the usual
      // start. `note_number` stays empty and the door is named, so a row that
      // never carried goods is never read as a delivery that happened.
      stage:         "awaiting_goods",
      intake_source: "invoice",
      // The legacy single-link column, written alongside the link table because
      // screens still read it — the invoice card among them.
      invoice_id:    inv.invoiceId,
    }).select("id").single();
    if (error || !note) {
      await log("warn", `invoice pipeline insert failed: ${error?.message ?? "no row"}`,
        { invoiceId: inv.invoiceId }, msgId);
      return;
    }
    const { error: linkErr } = await supabase.from("delivery_note_invoices")
      .insert({ delivery_note_id: note.id, invoice_id: inv.invoiceId });
    if (linkErr) {
      await log("warn", `invoice pipeline link failed: ${linkErr.message}`,
        { invoiceId: inv.invoiceId, deliveryNoteId: note.id }, msgId);
      return;
    }
    await log("info", "invoice opened a pipeline",
      { invoiceId: inv.invoiceId, deliveryNoteId: note.id }, msgId);
  } catch (e) {
    // Never fails the ingest. The invoice is filed and the chain can be opened by
    // hand from its card — losing the document over a bookkeeping row would be
    // the larger loss by far.
    await log("warn", `invoice pipeline step failed: ${e instanceof Error ? e.message : String(e)}`,
      { invoiceId: inv.invoiceId }, msgId);
  }
}

// ═══ Automatic matching on arrival ═══════════════════════════════════════════
//
// The owner's rules (31.10 / 05.11.2026), decided by `_shared/matching.ts` — the
// byte twin of the file the demo and the screens use — and only WRITTEN here:
//
//   · nothing links before `matching_start_date`, and with no start date nothing
//     links at all — a start date nobody chose is a decision nobody made;
//   · a delivery note and an invoice link only when each is the other's ONLY
//     candidate (same supplier, same amount to the agora, within DN_WINDOW_DAYS,
//     neither side already taken). Two candidates, a partial, a combination —
//     nothing is linked, and Settings → התאמות says why;
//   · a link is final, automatic or not (owner, 28.11 — no approval step);
//   · a credit note lands on the one open return of the same amount, opens a
//     closed one of its own when there is none, and raises an
//     `ambiguous_credit_note` alert — touching nothing — when there are two or
//     more (`returnForCredit`, owner 25.11.2026).
//
// Every helper here is best-effort and never fails the ingest: the document is
// already filed, and the weekly run (hadas-api `POST /matching/run`) applies the
// same rules again. Losing a document over a link would be the larger loss.

type MatchingSettings = { startDate: string | null };

/**
 * `matching_start_date`, read per document — the owner moves it in Settings and
 * a run must not act on a value she already changed. An
 * unreadable setting means NO start date, i.e. nothing links: guessing one would
 * link history nobody asked to have linked.
 */
async function loadMatchingSettings(
  supabase: SupabaseClient, log: Logger, msgId: string,
): Promise<MatchingSettings> {
  const { data, error } = await supabase.from("app_settings")
    .select("key, value").in("key", [MATCHING_START_KEY]);
  if (error) {
    await log("warn", `matching settings unreadable — no automatic linking: ${error.message}`, {}, msgId);
    return { startDate: null };
  }
  const rows = (data ?? []) as Array<{ key: string; value: unknown }>;
  const get = (k: string) => String(rows.find(r => r.key === k)?.value ?? "").trim();
  const start = get(MATCHING_START_KEY);
  return {
    // Same test as the screen's useMatchingStart: a YYYY-MM-DD or nothing.
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : null,
  };
}

/** `2026-11-01` ± n days, as YYYY-MM-DD (UTC, so no DST edge moves the day). */
function shiftIsoDay(iso: string, days: number): string {
  const t = Date.parse(iso.slice(0, 10));
  return new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

/** The legacy `status` mirror for a stage — the same table as hadas-api's legacyStatusFor. */
function legacyNoteStatusFor(stage: string, linkCount: number): string {
  switch (stage) {
    case "in_ledger":         return "archived";
    case "awaiting_invoice":  return "unlinked";
    default:                  return linkCount > 0 ? "linked" : "pending";
  }
}

/**
 * Re-derive a delivery note's stage after a link was added — a deliberate MIRROR
 * of hadas-api's `recomputeNoteStage` (this function cannot import from there),
 * without its `goodsArrived` branch: nothing at ingest witnesses goods arriving.
 *
 *   still awaiting_goods                  → stays awaiting_goods
 *   has invoices                          → in_ledger  (a link is final — owner, 28.11)
 *   no invoices, settled by a receipt     → in_ledger
 *   no invoices                           → awaiting_invoice
 *
 * Writes stage + the `status` and `invoice_id` mirrors together, so the three
 * never disagree. Returns the error text, or null.
 */
async function recomputeNoteStageAtIngest(supabase: SupabaseClient, noteId: string): Promise<string | null> {
  const { data: note, error: readErr } = await supabase.from("delivery_notes")
    .select("id, stage, invoice_id, receipt_settled_at").eq("id", noteId).maybeSingle();
  if (readErr) return readErr.message;
  if (!note) return `delivery note ${noteId} not found`;
  const { data: linkRows, error: linkErr } = await supabase.from("delivery_note_invoices")
    .select("invoice_id").eq("delivery_note_id", noteId);
  if (linkErr) return linkErr.message;
  const links = ((linkRows ?? []) as Array<{ invoice_id: string }>).map(r => String(r.invoice_id));

  let stage: string;
  if (note.stage === "awaiting_goods") {
    stage = "awaiting_goods";
  } else if (links.length > 0) {
    stage = "in_ledger";
  } else {
    stage = note.receipt_settled_at ? "in_ledger" : "awaiting_invoice";
  }
  const current = note.invoice_id ? String(note.invoice_id) : null;
  const mirror  = current && links.includes(current) ? current : (links[0] ?? null);
  const { error } = await supabase.from("delivery_notes")
    .update({ stage, status: legacyNoteStatusFor(stage, links.length), invoice_id: mirror })
    .eq("id", noteId);
  return error ? error.message : null;
}

/**
 * Link a just-filed invoice to its delivery note — or a just-filed delivery note
 * to its invoice — when `matchDeliveries` finds exactly one pair for it.
 * Returns the id of the document on the other side, or null when nothing linked.
 *
 * The pool is the supplier's own documents: every rule in the match is
 * per-supplier, so nothing outside it can change the answer. Invoices are read
 * within 2×DN_WINDOW_DAYS of the new document — the only ones that can be a
 * candidate of a note that can be a candidate of it — and open notes are read
 * whole from the start date, because a rival note of the same amount makes the
 * pair ambiguous wherever its date falls.
 */
async function autoLinkDelivery(
  supabase: SupabaseClient,
  log: Logger,
  msgId: string,
  supplierId: string,
  doc: { invoiceId: string; date: string | null } | { noteId: string; date: string | null },
): Promise<string | null> {
  const isInvoice = "invoiceId" in doc;
  const selfId = isInvoice ? doc.invoiceId : doc.noteId;
  const ctx = isInvoice ? { invoiceId: selfId } : { deliveryNoteId: selfId };
  try {
    const settings = await loadMatchingSettings(supabase, log, msgId);
    if (!settings.startDate) {
      await log("info", "auto-match skipped — no matching_start_date set", ctx, msgId);
      return null;
    }
    const d = String(doc.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < settings.startDate) {
      await log("info", "auto-match skipped — dated before matching_start_date (or undated)",
        { ...ctx, date: d || null, startDate: settings.startDate }, msgId);
      return null;
    }

    const lo = shiftIsoDay(d, -2 * DN_WINDOW_DAYS);
    const fromDay = lo > settings.startDate ? lo : settings.startDate;
    const { data: invRows, error: invErr } = await supabase.from("invoices")
      .select("id, supplier_id, invoice_date, total_amount, is_duplicate, has_error")
      .eq("supplier_id", supplierId)
      .gte("invoice_date", fromDay)
      .lte("invoice_date", shiftIsoDay(d, 2 * DN_WINDOW_DAYS));
    if (invErr) throw new Error(`invoices read failed: ${invErr.message}`);
    const invoices = (invRows ?? []) as Array<Record<string, unknown>>;
    const invIds = invoices.map(i => String(i.id));

    const noteCols = "id, supplier_id, date, amount, invoice_id, intake_source, is_duplicate, receipt_settled_at";
    // Open candidates: from the start date, no invoice on the row (the rest of
    // "open" — no link row, not settled, a real delivery — is matching.ts's call).
    const { data: openRows, error: openErr } = await supabase.from("delivery_notes")
      .select(noteCols).eq("supplier_id", supplierId)
      .gte("date", settings.startDate).is("invoice_id", null);
    if (openErr) throw new Error(`delivery notes read failed: ${openErr.message}`);
    // Notes that hold one of these invoices through the legacy column — they make
    // that invoice taken even when no link row says so.
    const { data: holdRows, error: holdErr } = invIds.length
      ? await supabase.from("delivery_notes").select(noteCols).in("invoice_id", invIds)
      : { data: [], error: null };
    if (holdErr) throw new Error(`delivery notes read failed: ${holdErr.message}`);
    const notesById = new Map<string, Record<string, unknown>>();
    for (const n of [...(openRows ?? []), ...(holdRows ?? [])] as Array<Record<string, unknown>>) {
      notesById.set(String(n.id), n);
    }
    const notes = [...notesById.values()];
    const noteIds = notes.map(n => String(n.id));

    // Link rows touching either side — a note with one is not open, an invoice
    // with one is taken (an invoice-opened pipeline shell included).
    const linkMap = new Map<string, DnLink>();
    for (const [col, ids] of [["invoice_id", invIds], ["delivery_note_id", noteIds]] as const) {
      if (!ids.length) continue;
      const { data, error } = await supabase.from("delivery_note_invoices")
        .select("delivery_note_id, invoice_id").in(col, ids);
      if (error) throw new Error(`delivery_note_invoices read failed: ${error.message}`);
      for (const l of (data ?? []) as Array<{ delivery_note_id: string; invoice_id: string }>) {
        linkMap.set(`${l.delivery_note_id}|${l.invoice_id}`,
          { delivery_note_id: String(l.delivery_note_id), invoice_id: String(l.invoice_id) });
      }
    }

    const now = new Date().toISOString();
    const { add, ambiguous } = matchDeliveries({
      notes, invoices, links: [...linkMap.values()], startDate: settings.startDate, now,
    });
    const mine = add.find(l => isInvoice ? l.invoice_id === selfId : l.delivery_note_id === selfId);
    if (!mine) {
      const amb = ambiguous.filter(a => isInvoice
        ? a.candidates.some(c => String(c.id) === selfId)
        : String(a.note.id) === selfId);
      if (amb.length) {
        await log("info", "auto-match: more than one candidate — left for a person", {
          ...ctx,
          notes:      amb.map(a => String(a.note.id)),
          candidates: [...new Set(amb.flatMap(a => a.candidates.map(c => String(c.id))))],
        }, msgId);
      } else {
        await log("info", "auto-match: no matching " + (isInvoice ? "delivery note" : "invoice"), ctx, msgId);
      }
      return null;
    }

    // A link is final (owner, 28.11) — no approval step.
    const { error: insErr } = await supabase.from("delivery_note_invoices").insert({
      delivery_note_id: mine.delivery_note_id,
      invoice_id:       mine.invoice_id,
      matched_by:       "auto",
    });
    if (insErr) {
      // 23505: the pair exists already (a concurrent run made it) — that is the
      // outcome we wanted, so re-derive the stage and report it as linked.
      if (insErr.code !== "23505") throw new Error(`link insert failed: ${insErr.message}`);
    }
    const stageErr = await recomputeNoteStageAtIngest(supabase, mine.delivery_note_id);
    if (stageErr) {
      await log("warn", `auto-match linked, but the note's stage was not re-derived: ${stageErr}`,
        { deliveryNoteId: mine.delivery_note_id, invoiceId: mine.invoice_id }, msgId);
    }
    await log("info", "auto-matched delivery note ↔ invoice", {
      deliveryNoteId: mine.delivery_note_id,
      invoiceId:      mine.invoice_id,
      from:           isInvoice ? "invoice" : "delivery_note",
    }, msgId);
    return isInvoice ? mine.delivery_note_id : mine.invoice_id;
  } catch (e) {
    await log("warn", `auto-match step failed: ${e instanceof Error ? e.message : String(e)}`, ctx, msgId);
    return null;
  }
}

/**
 * A credit note filed as a negative invoice finds its return (owner, 31.10: "a
 * credit note is a negative invoice AND a returns row").
 *
 * Emailed AND photographed credit notes both arrive here (25.11.2026 — the
 * camera's own "close the latest open return" branch is gone). A credit already
 * spent is never spent twice, the closing status is `RETURN_CREDITED_STATUS`, and
 * the choice is made by `returnForCredit`: exactly one open return of the same
 * amount → attach; none → a new closed one; two or more → an
 * `ambiguous_credit_note` alert carrying the candidates, and nothing written to
 * `returns`. A return the OLD camera path closed with this credit note's number
 * is adopted (its invoice filled in), never answered with a second return.
 */
async function autoLinkCreditToReturn(
  supabase: SupabaseClient,
  log: Logger,
  msgId: string,
  c: {
    invoiceId: string; supplierId: string; invoiceNumber: string; invoiceDate: string | null;
    totalAmount: number; storagePath: string | null; from: string; supplierName: string;
  },
): Promise<void> {
  const ctx = { invoiceId: c.invoiceId, supplierId: c.supplierId };
  try {
    const settings = await loadMatchingSettings(supabase, log, msgId);
    if (!settings.startDate) {
      await log("info", "credit note not matched to a return — no matching_start_date set", ctx, msgId);
      return;
    }
    const d = String(c.invoiceDate ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < settings.startDate) {
      await log("info", "credit note not matched to a return — dated before matching_start_date (or undated)",
        { ...ctx, date: d || null, startDate: settings.startDate }, msgId);
      return;
    }
    const amount = round2(Math.abs(c.totalAmount));
    if (!(amount > 0)) {
      await log("info", "credit note not matched to a return — no readable amount", ctx, msgId);
      return;
    }

    // Already answered: a return carries this very credit invoice.
    const { data: done, error: doneErr } = await supabase.from("returns")
      .select("id").eq("credit_invoice_id", c.invoiceId).limit(1);
    if (doneErr) throw new Error(`returns lookup failed: ${doneErr.message}`);
    if (done && done.length > 0) {
      await log("info", `credit note already on return ${done[0].id} — not matched again`, ctx, msgId);
      return;
    }

    const number = c.invoiceNumber.trim();
    const creditFields = {
      credit_invoice_id:           c.invoiceId,
      matched_by:                  "auto",
      supplier_credit_note_number: number || null,
      supplier_credit_note_date:   d,
      supplier_credit_note_amount: amount,
      email_sender:                c.from || null,
      status:                      RETURN_CREDITED_STATUS,
    };

    // The same paper, already applied by the camera path (by its number): adopt
    // that return — fill in the invoice — instead of opening a second one.
    if (number) {
      const { data: byNum, error: numErr } = await supabase.from("returns")
        .select("id, credit_invoice_id").eq("supplier_id", c.supplierId)
        .eq("supplier_credit_note_number", number).limit(1);
      if (numErr) throw new Error(`returns lookup failed: ${numErr.message}`);
      const hit = byNum?.[0];
      if (hit) {
        if (!hit.credit_invoice_id) {
          const { error } = await supabase.from("returns")
            .update({ credit_invoice_id: c.invoiceId, status: RETURN_CREDITED_STATUS }).eq("id", hit.id).is("credit_invoice_id", null);
          if (error) throw new Error(`return update failed: ${error.message}`);
          await log("info", `credit note joined return ${hit.id}, already closed by the same credit-note number`,
            { ...ctx, returnId: hit.id, creditNoteNumber: number }, msgId);
        } else {
          await log("info", `credit-note number already applied to return ${hit.id} — not matched again`,
            { ...ctx, returnId: hit.id, creditNoteNumber: number }, msgId);
        }
        return;
      }
    }

    // Which returns are still open is `isOpenReturn`'s call (inside
    // returnForCredit) — the same test the weekly run and the demo apply.
    const { data: openRows, error: openErr } = await supabase.from("returns")
      .select("id, supplier_id, amount, status, date, reason, created_by, credit_invoice_id, supplier_credit_note_number")
      .eq("supplier_id", c.supplierId).is("credit_invoice_id", null);
    if (openErr) throw new Error(`returns search failed: ${openErr.message}`);

    const credit = {
      id: c.invoiceId, supplier_id: c.supplierId, total_amount: -amount,
      invoice_number: number, invoice_date: d,
    };
    const where = returnForCredit(credit, (openRows ?? []) as Array<Record<string, unknown>>);

    if ("ambiguous" in where) {
      // Two or more open returns fit: no return is touched and none is opened.
      // She picks, from the alert. One alert per credit note, ever — keyed on
      // the invoice id, not on the email, so the weekly run sees it too.
      const { data: had, error: hadErr } = await supabase.from("alerts").select("id")
        .eq("type", AMBIGUOUS_CREDIT_ALERT).filter("payload->>invoiceId", "eq", c.invoiceId).limit(1);
      if (hadErr) throw new Error(`alerts lookup failed: ${hadErr.message}`);
      if (had && had.length > 0) {
        await log("info", "credit note fits several open returns — alert already raised", ctx, msgId);
        return;
      }
      const alert = ambiguousCreditAlert(credit, where.ambiguous, c.supplierName);
      const { error: alErr } = await supabase.from("alerts").insert({
        ...alert,
        payload: { ...alert.payload, gmailMessageId: msgId, storageUrl: c.storagePath, senderEmail: c.from || null },
        status: "unread",
      });
      if (alErr) throw new Error(`alert insert failed: ${alErr.message}`);
      await log("info", `credit note fits ${where.ambiguous.length} open returns — left for her to pick`,
        { ...ctx, candidates: where.ambiguous.map(r => r.id), amount }, msgId);
      return;
    }
    if ("attachTo" in where) {
      const returnId = String(where.attachTo.id);
      // `.is(credit_invoice_id, null)`: a concurrent run that got there first wins,
      // and this one does not overwrite it.
      const { data: upd, error } = await supabase.from("returns")
        .update(creditFields).eq("id", returnId).is("credit_invoice_id", null).select("id");
      if (error) throw new Error(`return update failed: ${error.message}`);
      if (!upd || upd.length === 0) {
        await log("info", `return ${returnId} was answered by another credit meanwhile — left as is`, ctx, msgId);
        return;
      }
      await log("info", `credit note auto-matched to return ${returnId} and closed it`,
        { ...ctx, returnId, amount }, msgId);
      return;
    }

    // No open return of this amount at all: the credit opens its own, already
    // closed, row.
    const { data: created, error: insErr } = await supabase.from("returns").insert({
      supplier_id:      c.supplierId,
      date:             d,
      amount,
      reason:           "נפתח מחשבונית זיכוי",
      opened_by_credit: true,
      created_by:       "מהמייל",
      gmail_message_id: msgId,
      storage_url:      c.storagePath,
      ...creditFields,
    }).select("id").single();
    if (insErr) throw new Error(`return insert failed: ${insErr.message}`);
    await log("info", `credit note opened closed return ${created?.id ?? "?"} — no open return of this amount`,
      { ...ctx, returnId: created?.id ?? null, amount }, msgId);
  } catch (e) {
    await log("warn", `credit-note → return step failed: ${e instanceof Error ? e.message : String(e)}`, ctx, msgId);
  }
}

// ─── Documents lost to the id overflow (31.12.2026) ────────────────────────
//
// Until 31.12.2026 the invoice id was cut to three digits, so from the 1000th
// invoice on nearly every insert hit an existing id, was logged as a "concurrent
// insert race" and dropped: emails labelled processed, photos answered "already
// on file". That log line is the list of what was lost (kept 30 days), and
// nothing writes it any more, so the list is finite. The routine tick works
// through it, RESTORE_BATCH at a time:
//   · an email goes back into the ordinary queue (labels + a failure row, which
//     is what makes the loop read it in full even if a sibling file was filed),
//     so retries, parking and alerts are the ordinary ones;
//   · a photo is read again from its copy in Storage.
// "restore: finished" takes a document off the list.
const LOST_LOG     = "concurrent insert race (same email) — skipping";
const RESTORE_DONE = "restore: finished";
const RESTORE_TRY  = "restore: starting";
const RESTORE_BATCH = 3;

async function logRows(supabase: SupabaseClient, message: string): Promise<string[]> {
  const out: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("system_logs").select("message_id")
      .eq("source", "invoices-ingest").eq("message", message)
      .order("id").range(from, from + 999);
    if (error) throw new Error(`lost-document list unreadable: ${error.message}`);
    for (const r of data ?? []) if (r.message_id) out.push(String(r.message_id));
    if (!data || data.length < 1000) return out;
  }
}

async function loadLostDocuments(supabase: SupabaseClient, log: Logger): Promise<{ all: Set<string>; batch: string[]; tries: Map<string, number> }> {
  const tries = new Map<string, number>();
  try {
    const all = new Set(await logRows(supabase, LOST_LOG));
    if (all.size === 0) return { all, batch: [], tries };
    const done = new Set(await logRows(supabase, RESTORE_DONE));
    for (const id of await logRows(supabase, RESTORE_TRY)) tries.set(id, (tries.get(id) ?? 0) + 1);
    return { all, batch: [...all].filter((id) => !done.has(id)).slice(0, RESTORE_BATCH), tries };
  } catch (e) {
    // The ordinary queue must not wait for this list.
    await log("warn", `restore: skipped this run: ${e instanceof Error ? e.message : e}`, {});
    return { all: new Set(), batch: [], tries };
  }
}

/** Gave up on one lost document: say so on screen, once, and take it off the list. */
async function restoreGiveUp(supabase: SupabaseClient, log: Logger, msgId: string, why: string, storageUrl = ""): Promise<void> {
  const camera = msgId.startsWith("capture-");
  await insertAlertOnce(supabase, log, msgId, {
    type:    "invoice_ingest_failed",
    title:   "מסמך שלא נשמר — יש להעלות אותו שוב",
    message: camera
      ? "מסמך שצולם לא נשמר בגלל תקלה במספור, והשחזור האוטומטי שלו לא הצליח. יש לצלם אותו שוב."
      : "מסמך שהגיע במייל לא נשמר בגלל תקלה במספור, והשחזור האוטומטי שלו לא הצליח. יש לפתוח את המייל ולהעלות את המסמך ידנית.",
    payload: {
      gmailMessageId: msgId, lastError: why.slice(0, 300), storageUrl: storageUrl || undefined,
      messageLink: camera ? "" : `https://mail.google.com/mail/u/0/#all/${msgId}`,
    },
  });
  await log("error", RESTORE_DONE, { ok: false, why }, msgId);
}

/** Lost EMAIL → back into the ordinary queue. True when this run should read it. */
async function requeueLostEmail(
  supabase: SupabaseClient, log: Logger, token: string, msgId: string,
  sourceLabelId: string, processedLabelId: string,
): Promise<boolean> {
  try {
    const { error } = await supabase.from("ingest_failures").upsert({
      gmail_message_id: msgId, attempts: 0, last_error: "restore: lost to the invoice id overflow",
      last_attempt_at: new Date().toISOString(),
    }, { onConflict: "gmail_message_id" });
    if (error) throw new Error(error.message);
    await gmailModifyLabels(token, msgId, [sourceLabelId], [processedLabelId]);
    await log("info", RESTORE_DONE, { ok: true, how: "email back in the queue" }, msgId);
    return true;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const st = (e as { status?: unknown })?.status;
    // Deleted from the mailbox: no later run will find it either.
    if (st === 404 || st === 400) {
      await supabase.from("ingest_failures").delete().eq("gmail_message_id", msgId);
      await restoreGiveUp(supabase, log, msgId, why);
    } else await log("warn", `restore: email not requeued, next run tries again: ${why}`, {}, msgId);
    return false;
  }
}

/** Lost PHOTO → read again from Storage and filed under its original capture id. */
async function restoreLostCapture(
  supabase: SupabaseClient, log: Logger, msgId: string, attempt: number,
  base: Pick<InvoiceFileCtx, "token" | "managerEmail" | "approvalThreshold" | "suppliers" | "categoryNames">,
  result: IngestResult,
): Promise<void> {
  let storagePath = "";
  // Three runs already died on it without reaching the catch below.
  if (attempt > 3) { await restoreGiveUp(supabase, log, msgId, "the run stopped while reading it"); return; }
  try {
    // Written BEFORE the work, so a run that is killed half-way still counts.
    await log("info", RESTORE_TRY, { attempt }, msgId);
    const { data: rows, error } = await supabase.from("system_logs")
      .select("message, context, timestamp").eq("message_id", msgId)
      .in("message", ["capture received", "uploaded to Storage"]).order("id");
    if (error) throw new Error(error.message);
    const got = (rows ?? []) as { message: string; context: Record<string, unknown> | null; timestamp: string }[];
    const received = got.find((r) => r.message === "capture received");
    storagePath = String(got.find((r) => r.message === "uploaded to Storage")?.context?.storagePath ?? "");
    if (!received || !storagePath) throw new Error("no stored copy of the photo");
    const { data: blob, error: dlErr } = await supabase.storage.from(STORAGE_BUCKET).download(storagePath);
    if (dlErr || !blob) throw new Error(`stored photo not readable: ${dlErr?.message ?? "empty"}`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const isPdf = sniffFileType(bytes) === "pdf";
    const mimeType = isPdf ? "application/pdf" : (sniffImageMediaType(bytes) ?? "image/jpeg");
    const isCreditNote = received.context?.docType === "return_doc";
    const from = String(received.context?.from ?? "") || "צילום מהאפליקציה";
    const subject = `צילום ידני — ${CAPTURE_TYPE_LABEL[isCreditNote ? "return_doc" : "invoice"]}`;
    const emailTs = new Date(received.timestamp).toISOString();
    const filename = String(received.context?.filename ?? "") || `capture.${isPdf ? "pdf" : "jpg"}`;
    const outcome = await handleInvoiceFile(supabase, log, {
      attachmentId: msgId, filename, mimeType, bytes, format: isPdf ? "pdf" : "image", size: bytes.length,
    }, {
      ...base, msgId, subject, from, emailTs, messageLink: "", labelIds: [], partialRefundLabelId: null,
      isCreditNote, labelSource: CAPTURE_LABEL_SOURCE, captureMode: true, restored: true,
    }, result);
    let ok = outcome === "created" || outcome === "alerted" || outcome === "skipped";
    if (outcome === "delivery_note") {
      const dn = await handleNonInvoice(supabase, log, msgId, base.suppliers, {
        docType: "delivery_note", subject, from, emailTs, messageLink: "",
        doc: { mimeType, filename, bytes }, captureMode: true,
      });
      ok = dn === true || (typeof dn === "object" && !!dn);
    }
    if (!ok) throw new Error(result.errors.at(-1) ?? "not saved");
    if (outcome === "created") result.processed++;
    await log("info", RESTORE_DONE, { ok: true, outcome }, msgId);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (attempt >= 3) await restoreGiveUp(supabase, log, msgId, why, storagePath);
    else await log("warn", `restore: photo not filed, next run tries again: ${why}`, { attempt }, msgId);
  }
}

// ─── An email that kills the run (31.12.2026) ──────────────────────────────
//
// Out of memory or out of time, the platform stops the function on the spot: no
// catch runs, no failure is counted, and the next run starts with the same email
// and dies again — while everything behind it waits. So each email is logged on
// the way in and on the way out (the `finally`), and one that went in twice and
// never came out is parked like any other failure, with an alert.
const EMAIL_IN     = "email: start";
const EMAIL_OUT    = "email: end";
const EMAIL_PARKED = "email: stopped the run — parked";
const EMAIL_RESET  = "email: put back in the queue by request";
const MAX_CRASHES  = 2;

/** "go" = process it · "park" = it killed the run twice · "parked" = already parked. */
async function crashGuard(supabase: SupabaseClient, msgId: string): Promise<"go" | "park" | "parked"> {
  const { data, error } = await supabase.from("system_logs").select("message")
    .eq("source", "invoices-ingest").eq("message_id", msgId)
    .in("message", [EMAIL_IN, EMAIL_OUT, EMAIL_PARKED, EMAIL_RESET])
    .order("id", { ascending: false }).limit(200);
  if (error) return "go";
  let open = 0;
  for (const r of (data ?? []) as { message: string }[]) {
    if (r.message === EMAIL_RESET) break;
    if (r.message === EMAIL_PARKED) return "parked";
    open += r.message === EMAIL_IN ? 1 : -1;
  }
  return open >= MAX_CRASHES ? "park" : "go";
}

async function ingestInvoices(
  supabase: SupabaseClient,
  opts: IngestOptions = {},
): Promise<IngestResult> {
  const result: IngestResult = {
    processed: 0,
    alerts:    0,
    skipped:   0,
    errors:    [],
    ts:        new Date().toISOString(),
  };
  const log = makeLogger(supabase);

  // ── Single-flight lease ──────────────────────────────────────────────────
  // Claim the ingest_lock row atomically; a second concurrent run finds a fresh
  // lease (locked_at within the TTL) and exits, closing the race where two runs
  // both process an email before either marks it processed. The 10-minute TTL
  // lets a crashed run self-heal. Released in the finally below.
  const runId = crypto.randomUUID();
  const LEASE_TTL_MS = 10 * 60 * 1000;
  const { data: leased, error: leaseErr } = await supabase
    .from("ingest_lock")
    .update({ holder: runId, locked_at: new Date().toISOString() })
    .eq("id", 1)
    .lt("locked_at", new Date(Date.now() - LEASE_TTL_MS).toISOString())
    .select("id");
  if (leaseErr) {
    // Fail CLOSED. This used to proceed without single-flight, but an error here
    // says nothing about whether another run is mid-email — and two runs on one
    // email file it twice (a second Drive copy at the least). Skipping one tick
    // costs a few minutes; the next tick retries. The lock migration
    // (20260719000000) has long been applied, so this is a transient DB error.
    await log("error", `ingest_lock unavailable — skipping this run`, { error: leaseErr.message });
    result.errors.push(`ingest_lock unavailable: ${leaseErr.message}`);
    return result;
  } else if (!leased || leased.length === 0) {
    await log("info", "another ingest run holds the lease — exiting");
    return result;
  }

  try {
  const token = await getGoogleAccessToken();
  await log("info", "google token acquired");

  // Resolve labels (creating destinations as needed; source must already exist)
  const labels = await gmailListLabels(token);
  // Gmail returns nested labels as full paths ("Parent/Child"); resolve by the
  // exact name OR any nested leaf, trimmed — so a manually-nested label (the
  // reason label:"החזר חלקי" matched 0) still resolves to its ID.
  const findLabelId = (name: string): string | null =>
    labels.find((l) => l.name.trim() === name || l.name.trim().endsWith("/" + name))?.id ?? null;

  const sourceLabelId = findLabelId(SOURCE_LABEL_NAME);
  if (!sourceLabelId) {
    await log("error", `source label "${SOURCE_LABEL_NAME}" not found in Gmail — create it manually first`);
    result.errors.push(`source label "${SOURCE_LABEL_NAME}" missing`);
    return result;
  }
  const destProcessed   = await gmailEnsureLabel(token, PROCESSED_LABEL_NAME);
  const destFailed      = await gmailEnsureLabel(token, FAILED_LABEL_NAME);
  // Partial-refund label is applied manually by the business owner — look up only, never created.
  const partialRefundLabelId = findLabelId(PARTIAL_REFUND_LABEL_NAME);
  if (!partialRefundLabelId) {
    // Not fatal, but surface the ACTUAL Gmail label names so a nesting/typo/niqqud
    // mismatch is visible in the logs instead of silently fetching nothing.
    await log("warn", `partial-refund label "${PARTIAL_REFUND_LABEL_NAME}" did not resolve to an id`,
      { candidates: labels.map((l) => l.name).filter((n) => n.includes("חלקי") || n.includes("החזר")) });
  }

  // Gmail query: source label, not yet processed, last 14 days only.
  // The 14-day rolling lookback is a safety measure — without it, a freshly
  // deployed instance would chew through every historical email under the
  // source label. Intentionally no is:unread — owner may open emails before
  // the cron runs.
  // Two independent sources, each matched by label ID (not by name in q, which is
  // fragile for nested/spaced labels). OR-ed via union:
  //   • supplier-docs label — 14-day window, skip already-failed
  //   • manually-applied partial-return label — wider 90-day window, never
  //     failed-skipped, so it no longer depends on the supplier label being
  //     co-applied. Exclusions stay name-based (those labels are code-created,
  //     always top-level, so name search is reliable for them).
  let messageIds: string[];
  // Listed by the ordinary queue, which skips the FAILED label: a parked email
  // found here had that label taken off by hand, i.e. she asked for a retry.
  const inQueue = new Set<string>();
  const lost = await loadLostDocuments(supabase, log);
  const lostPhotos = opts.requeueFailed ? [] : lost.batch.filter((id) => id.startsWith("capture-"));

  if (opts.requeueFailed) {
    // ── Recovery sweep ──────────────────────────────────────────────────────
    // Emails carrying BOTH the source label and the FAILED label (Gmail ANDs the
    // labelIds), over a deliberately wider window. This exists because the routine
    // 14-day lookback makes a parked email permanently unreachable once it ages
    // out — the code used to tell the owner that removing the label re-queues it,
    // which is only true inside those 14 days.
    const days = opts.requeueLookbackDays ?? REQUEUE_LOOKBACK_DAYS;
    messageIds = await gmailListMessages(
      token,
      `-label:"${PROCESSED_LABEL_NAME}" newer_than:${days}d`,
      [sourceLabelId, destFailed],
      REQUEUE_MAX_MESSAGES,
    );
    await log("info", `requeue: found ${messageIds.length} parked message(s)`,
      { lookbackDays: days, cap: REQUEUE_MAX_MESSAGES });

    if (messageIds.length > 0) {
      // Clear the counters BEFORE processing. `ingest_failures` is never reset
      // anywhere else, so a parked email sits at attempts=MAX and the very next
      // failure parks it again immediately — one attempt, not a retry budget.
      const { error: clearErr } = await supabase
        .from("ingest_failures").delete().in("gmail_message_id", messageIds);
      if (clearErr) {
        await log("warn", `requeue: could not clear failure counters — retries will be limited`,
          { error: clearErr.message });
      }
      // Drop the FAILED label so a run that succeeds ends with ONE label (טופל),
      // and so the routine tick can see the email again if this run is interrupted.
      for (const id of messageIds) {
        await gmailModifyLabels(token, id, [], [destFailed]);
        await log("info", EMAIL_RESET, undefined, id);
      }
    }
    result.requeued = messageIds.length;
  } else {
    const lookback = opts.lookbackDays ?? 14;
    const srcIds  = await gmailListMessages(
      token,
      `-label:"${PROCESSED_LABEL_NAME}" -label:"${FAILED_LABEL_NAME}" newer_than:${lookback}d`,
      [sourceLabelId],
    );
    const partIds = partialRefundLabelId
      ? await gmailListMessages(token, `-label:"${PROCESSED_LABEL_NAME}" newer_than:90d`, [partialRefundLabelId])
      : [];
    for (const id of srcIds) inQueue.add(id);
    const back: string[] = [];
    for (const id of lost.batch.filter((x) => !x.startsWith("capture-"))) {
      if (await requeueLostEmail(supabase, log, token, id, sourceLabelId, destProcessed)) back.push(id);
    }
    messageIds = [...new Set([...srcIds, ...partIds, ...back])];
    await log("info", `found ${messageIds.length} candidate messages`,
      { source: srcIds.length, partialReturn: partIds.length, lookbackDays: lookback });
  }

  if (messageIds.length === 0 && lostPhotos.length === 0) return result;

  // Load suppliers + categories once
  // Every supplier, paged, and a failed read STOPS the run (loadAllSuppliers).
  const supplierRows = await loadAllSuppliers(supabase);
  const suppliers: SupplierRow[] = supplierRows ?? [];
  const { data: catRows } = await supabase.from("categories").select("name");
  const categoryNames: string[] = (catRows ?? []).map((r: { name: string }) => r.name);

  const managerEmail = Deno.env.get("GMAIL_USER_EMAIL") ?? "";
  const approvalThreshold = await loadApprovalThreshold(supabase, log);
  const excludedSenders   = await loadExcludedSenders(supabase, log);
  await log("info", "invoice approval gate", {
    threshold: approvalThreshold, active: approvalThreshold !== null,
  });

  // Before the mail: placed after it, a run that died on an email never got here.
  for (const id of lostPhotos) {
    await restoreLostCapture(supabase, log, id, (lost.tries.get(id) ?? 0) + 1,
      { token, managerEmail, approvalThreshold, suppliers, categoryNames }, result);
  }

  for (const msgId of messageIds) {
    transientThisEmail = false;
    // Hoisted so the per-message catch below can reference them when a failure
    // (e.g. extractInvoice throwing) unwinds out of the try. `docType` is hoisted
    // for the same reason and one more: the parked-failure alert is chosen by it,
    // and an extraction that throws unwinds past the point where it was decided.
    let subject     = "(no subject)";
    let from        = "";
    let messageLink = `https://mail.google.com/mail/u/0/#all/${msgId}`;
    let docType: DocType = "unknown";
    // When the email arrived — so an "outage" that has lasted a day stops being
    // one (see recordFailureAndMaybePark). Empty until the message is read.
    let emailArrivedAt = "";
    const guard = await crashGuard(supabase, msgId);
    // Only the partial-return label still lists a parked email; it stays parked.
    if (guard === "parked") {
      if (!inQueue.has(msgId)) continue;
      await log("info", EMAIL_RESET, undefined, msgId);
    }
    if (guard === "park") {
      await insertAlertOnce(supabase, log, msgId, {
        type:    "invoice_ingest_failed",
        title:   "מייל שעצר את הקליטה — דורש טיפול ידני",
        message: "מייל אחד עצר את קליטת המסמכים פעמיים (כנראה קבצים כבדים), ולכן הועבר הצידה והשאר ממשיכים כרגיל. " +
                 "יש לפתוח אותו, ואם יש בו מסמך של ספק — להעלות אותו ידנית.",
        payload: { gmailMessageId: msgId, messageLink, lastError: "stopped the run twice" },
      }, [], true);
      try { await gmailModifyLabels(token, msgId, [destFailed], []) }
      catch (e) { await log("error", `could not park behind "${FAILED_LABEL_NAME}": ${e instanceof Error ? e.message : String(e)}`, undefined, msgId) }
      await log("error", EMAIL_PARKED, undefined, msgId);
      result.alerts++;
      continue;
    }
    await log("info", EMAIL_IN, undefined, msgId);
    try {
      // Idempotency fast-path: if this email already produced any invoice row,
      // skip it. limit(1) (not maybeSingle) because one email can now legitimately
      // hold multiple invoice rows; the processed-label Gmail filter is the real
      // idempotency guard, this is just a cheap re-run short-circuit.
      //
      // NOT when the email has a live `ingest_failures` row. That row means a
      // previous run filed SOME of its files and failed on others, and left the
      // email unlabeled precisely so this run would retry the rest. Short-
      // circuiting on "any row exists" labelled it processed and deleted the
      // failure record, so the failed file was never retried and nothing said so.
      // Such an email goes through the full path instead; the files already filed
      // are skipped there by the per-file dedup guard in handleInvoiceFile.
      const { data: dupRows, error: dupRowsErr } = await supabase
        .from("invoices")
        .select("id")
        .eq("gmail_message_id", msgId)
        .limit(1);
      if (dupRowsErr) throw new Error(`already-ingested check failed: ${dupRowsErr.message}`);
      const dup = dupRows?.[0] ?? null;
      let pendingRetry = false;
      if (dup) {
        const { data: failRows, error: failErr } = await supabase
          .from("ingest_failures")
          .select("gmail_message_id")
          .eq("gmail_message_id", msgId)
          .limit(1);
        // A failed read cannot rule a retry out — take the full path, which is
        // dedup-guarded, rather than label an email that may be half-filed.
        pendingRetry = !!failErr || (failRows?.length ?? 0) > 0;
        if (pendingRetry) {
          await log("info", "partly ingested with a recorded failure — reprocessing for retry",
            { invoiceId: dup.id, failureReadError: failErr?.message }, msgId);
        }
      }
      if (dup && !pendingRetry) {
        await log("info", "already ingested, applying processed label", { invoiceId: dup.id }, msgId);
        await markProcessed(supabase, token, msgId, destProcessed, sourceLabelId);
        result.skipped++;
        continue;
      }

      const message    = await gmailGetMessage(token, msgId);
      subject     = extractHeader(message, "Subject") || "(no subject)";
      from        = extractHeader(message, "From");
      const bodyText   = extractBodyText(message);
      const rawHtml    = extractRawHtml(message);
      const emailTs    = new Date(parseInt(message.internalDate, 10)).toISOString();
      emailArrivedAt = emailTs;
      messageLink = buildGmailLink(
        msgId, await getIngestMailbox(token, log, msgId), message.threadId,
      );

      await log("info", "processing", { subject, from, labelIds: message.labelIds ?? [] }, msgId);

      // ── Stage 2a: document TYPE from the SUBJECT — computed HERE, before the
      // "no usable document" guard below (spec/09-IDEAS.md §10).
      //
      // It used to run after that guard, and the guard's alert types/messages are
      // hard-coded to invoice_*. So a כרטסת email whose file could not be fetched
      // was reported as a failed INVOICE and never reached vendor_statements at
      // all. classifyBySubject depends on nothing but the subject string, so it
      // belongs up here; the AI CONTENT fallback stays below, where a file exists.
      docType = classifyBySubject(subject);

      // ── Never ingested: donation receipts and senders she excluded ──
      // (see isDonationReceipt). Before the receipt check, before any download,
      // and before any supplier lookup — a donation must not open a card.
      {
        const names = findAttachments(message).map((a) => a.filename ?? "");
        const why = isDonationReceipt(subject, names) ? "donation receipt"
          : isExcludedSender(from, excludedSenders) ? "excluded sender"
          : null;
        if (why) {
          await log("info", `${why} — deliberately NOT ingested`, { subject, from, files: names }, msgId);
          // Visible beyond the log's 30 days (review 01.12, small 5): one quiet
          // "info" alert per email, as for a receipt. A rule that skips the wrong
          // file — any name starting "Asakim_" — shows up on screen, not nowhere.
          await insertAlertOnce(supabase, log, msgId, {
            type:    "ingest_skipped",
            title:   why === "donation receipt" ? "קבלת תרומה — לא נקלטה" : "שולח מוחרג — לא נקלט",
            message: `המייל "${subject}" מ-${from} לא נקלט בכוונה (${why === "donation receipt" ? "זוהה כקבלת תרומה" : "השולח ברשימת המוחרגים"}). אם זו טעות — לפתוח את המייל ולקלוט ידנית.`,
            payload: { gmailMessageId: msgId, subject, from, messageLink, files: names, reason: why },
          });
          await markProcessed(supabase, token, msgId, destProcessed, sourceLabelId);
          result.skipped++;
          continue;
        }
      }

      // ── RECEIPTS DO NOT ENTER THE SYSTEM (owner's rule, 2026-08-05) ──
      // A קבלה is proof that a payment was made; it carries no tax obligation and
      // duplicates an invoice that already exists (or will). Letting one in creates
      // a phantom invoice row and inflates what a supplier is owed.
      //
      // NOTE the asymmetry with every other rejection in this loop: a receipt is NOT
      // an anomaly and raises NO alert. Suppliers send receipts routinely, so
      // alerting would manufacture a queue out of ordinary correspondence. It is
      // logged instead — visible in לוגי מערכת, countable, and silent.
      //
      // A "חשבונית מס קבלה" is a COMBINED document and a valid tax invoice; both
      // classifiers claim it for "חשבונית" first, so it never reaches here.
      //
      // Checked TWICE — once on the subject (below, before any attachment is even
      // downloaded) and once after the content router — because a receipt with a
      // generic subject is only recognised from the file itself. Without the early
      // check, a receipt with no fetchable file would trip the no-file guard and
      // raise an invoice_no_attachment alert: exactly the noise this avoids.
      const skipIfReceipt = async (): Promise<boolean> => {
        if (docType !== "receipt") return false;
        await log("info", "receipt — deliberately NOT ingested (receipts are not invoices)",
          { subject, from }, msgId);
        // Not ingested, but SAID: this was the only path that labelled an email
        // processed and left nothing anywhere — no row, no alert — so a document
        // misread as a receipt simply vanished (הכל-בו בלומנטל, 18.10.2026).
        await insertAlertOnce(supabase, log, msgId, {
          type:    "receipt_skipped",
          title:   "קבלה — לא נקלטה",
          message: `המייל "${subject}" זוהה כקבלה ולכן לא נקלט כחשבונית. אם זו בעצם חשבונית — פתחי את המייל והעלי אותה ידנית.`,
          payload: { gmailMessageId: msgId, subject, from, messageLink },
        });
        await markProcessed(supabase, token, msgId, destProcessed, sourceLabelId);
        result.skipped++;
        return true;
      };
      if (await skipIfReceipt()) continue;

      // A manually-applied "החזר חלקי" label means: this is an ordinary invoice
      // for special (partial-return subfolder) filing — never let a "החזר"/"זיכוי"
      // keyword in the subject/content reroute it off the invoice path. Applied
      // here (rather than after Stage 2b) so the guard below also sees the invoice
      // verdict this label forces; a labelled email with an inconclusive subject
      // now skips the content router entirely, which the override would have
      // overruled anyway.
      const isPartialReturn =
        partialRefundLabelId !== null && (message.labelIds ?? []).includes(partialRefundLabelId);
      if (isPartialReturn) docType = "invoice";

      // ── Stage 1: sort by FILE FORMAT (logo/size gate; PDFs unconditional) ──
      const rawAtt = findAttachments(message);
      const { files: attFiles, dropped } = await sortAttachmentsByFormat(token, msgId, rawAtt);
      for (const d of dropped) {
        await log("info", `attachment dropped (Stage 1): ${d.reason}`,
          { filename: d.filename, mimeType: d.mimeType, size: d.size }, msgId);
      }

      let usableFiles: UsableFile[] = attFiles;

      // Files too heavy to open: said on screen, whether or not the email also
      // holds files that are read normally below.
      const heavy = dropped.filter((d) => d.tooHeavy);
      if (heavy.length > 0) {
        await insertAlertOnce(supabase, log, msgId, {
          type:    "invoice_no_valid_attachment",
          title:   "קובץ כבד מדי — לא נקרא",
          message: `במייל "${subject}" ${heavy.length === 1 ? "יש קובץ כבד מדי" : `יש ${heavy.length} קבצים כבדים מדי`} לקריאה אוטומטית ` +
                   `(${heavy.map((d) => d.filename).slice(0, 3).join(", ")}). אם זה מסמך של ספק — יש לפתוח את המייל ולהעלות אותו ידנית.`,
          payload: { gmailMessageId: msgId, subject, from, messageLink, docType, reason: "too_heavy", droppedFiles: dropped },
        });
        if (usableFiles.length === 0) {
          await markProcessed(supabase, token, msgId, destProcessed, sourceLabelId);
          result.alerts++;
          continue;
        }
      }

      // Link path — only when no usable attachment survived Stage 1.
      let attemptedLinks = false;
      let linkFailures: Array<{ url: string; reason: string }> = [];
      if (usableFiles.length === 0) {
        const candidateLinks = extractInvoiceLinks(bodyText, rawHtml);
        if (candidateLinks.length > 0) {
          attemptedLinks = true;
          await log("info", `no usable attachment — scanning ${candidateLinks.length} body link(s)`,
            { candidateLinks }, msgId);
          const linkResult = await resolveDocFromLinks(candidateLinks, log, msgId);
          linkFailures = linkResult.failures;
          if (linkResult.doc) {
            const linked = linkResult.doc;
            usableFiles = [{
              attachmentId: null,
              filename:     linked.filename,
              mimeType:     linked.mimeType,
              bytes:        linked.bytes,
              format:       linked.mimeType === "application/pdf" ? "pdf" : "image",
              size:         linked.bytes.length,
            }];
            await log("info", "document obtained from a body link", { filename: linked.filename }, msgId);
          }
        }
      }

      // No document at all → alert + mark processed. The alert is now chosen by the
      // SUBJECT-classified docType, so a כרטסת/תעודת משלוח/זיכוי that lost its file
      // is reported as such instead of as a failed invoice. `unknown` (no keyword in
      // the subject) keeps the invoice wording — with no file there is nothing left
      // to classify by, and invoices are the overwhelming majority.
      if (usableFiles.length === 0) {
        const hadFiltered = rawAtt.length > 0; // had attachments, all dropped by Stage 1
        // WHY there is no file — the one thing the owner needs in order to act.
        const reason = hadFiltered ? "filtered" : attemptedLinks ? "link_failed" : "no_attachment";
        const reasonText = hadFiltered
          ? `נמצאו ${rawAtt.length} קבצים אך כולם סוננו (לוגו/קובץ קטן מ-50KB)`
          : attemptedLinks
          ? "הורדת הקובץ מהקישורים במייל נכשלה"
          : "לא נמצא קובץ PDF/תמונה ולא קישור להורדה";

        const noFile = NO_FILE_ALERT[docType];   // null for invoice/unknown
        const alertType  = noFile ? noFile.type : hadFiltered ? "invoice_no_valid_attachment"
                                                : attemptedLinks ? "invoice_link_failed"
                                                : "invoice_no_attachment";
        const alertTitle = noFile ? noFile.title : hadFiltered ? "מייל ללא קובץ חשבונית מזוהה"
                                                : attemptedLinks ? "הורדת חשבונית מקישור נכשלה"
                                                : "מייל ללא קובץ מצורף";
        const alertMessage = noFile
          ? `המייל "${subject}" זוהה לפי הנושא כ${noFile.docLabel}, אך ${reasonText}. יש לבדוק ידנית.`
          : hadFiltered
          ? `במייל "${subject}" נמצאו ${rawAtt.length} קבצים אך כולם סוננו (לוגו/קובץ קטן מ-50KB)`
          : attemptedLinks
          ? `לא ניתן היה להוריד מסמך מהקישורים במייל "${subject}". יש לבדוק ידנית.`
          : `במייל "${subject}" לא נמצא קובץ PDF/תמונה או קישור להורדה. יש לבדוק ידנית.`;

        await log("warn", `no usable document — ${alertType} (docType: ${docType}, reason: ${reason})`,
          { rawAtt: rawAtt.length, dropped, linkFailures }, msgId);
        await insertAlertOnce(supabase, log, msgId, {
          type:    alertType,
          title:   alertTitle,
          message: alertMessage,
          payload: {
            gmailMessageId: msgId, subject, from, messageLink,
            docType, reason, linkFailures, droppedFiles: dropped,
          },
        });
        await markProcessed(supabase, token, msgId, destProcessed, sourceLabelId);
        result.alerts++;
        continue;
      }

      // ── Stage 2b: document TYPE, AI content router — ONLY when the subject was
      // inconclusive. This one needs the file, so it stays here, below the guard.
      if (docType === "unknown") {
        docType = await classifyDocTypeByContent(usableFiles[0]);
        await log("info", `subject inconclusive — content router → ${docType}`, undefined, msgId);
        if (await skipIfReceipt()) continue;
      } else {
        await log("info", `docType from subject → ${docType}`, undefined, msgId);
      }

      // Credit notes (זיכוי) are ingested as NEGATIVE invoices via the invoice
      // pipeline — NOT as returns rows — so the balance moves exactly once.
      const isCreditNote = docType === "return_doc";

      // ── Routing by type ──
      // statement / delivery_note: route by subject, each file its own record.
      // These are NEVER subjected to quickInvoiceCheck (that ad-gate is
      // invoice-only — it's what previously discarded statements). Credit notes
      // fall through to the invoice path below.
      if (docType !== "invoice" && docType !== "return_doc") {
        let allSaved = true;
        for (const f of usableFiles) {
          const ok = await handleNonInvoice(supabase, log, msgId, suppliers, {
            docType,
            subject,
            from,
            token,
            emailTs,
            messageLink,
            doc: { mimeType: f.mimeType, filename: f.filename, bytes: f.bytes },
          });
          if (!ok) allSaved = false;
        }
        // Only label after the DB write(s) succeeded. A failed write leaves the
        // email unlabeled so the next run retries (already-saved siblings are
        // dedup-guarded). Without this, a failed insert was silently lost.
        if (!allSaved) {
          await log("warn", "a document write failed — leaving email unlabeled for retry", { docType }, msgId);
          await recordFailureAndMaybePark(
            supabase, log, token, msgId, destFailed,
            { subject, from, messageLink }, "a document write failed", docType, emailArrivedAt);
          continue;
        }
        await markProcessed(supabase, token, msgId, destProcessed, sourceLabelId);
        result.processed++;
        continue;
      }

      // Invoice path — per-file ad check; each YES becomes a SEPARATE invoice
      // record. Multi-invoice emails are fully supported; ads/flyers are dropped.
      const invoiceCtx: InvoiceFileCtx = {
        token, msgId, subject, from, emailTs, messageLink,
        labelIds: message.labelIds ?? [],
        partialRefundLabelId,
        managerEmail,
        approvalThreshold,
        suppliers,
        categoryNames,
        isCreditNote,
        restored: lost.all.has(msgId),
      };
      let created = 0, alerted = 0, skipped = 0, ads = 0, errored = 0;
      for (const f of usableFiles) {
        if (!isCreditNote && !(await quickInvoiceCheck(f))) {
          ads++;
          await log("info", "file dropped — quickInvoiceCheck says ad/marketing", { filename: f.filename }, msgId);
          continue;
        }
        const outcome = await handleInvoiceFile(supabase, log, f, invoiceCtx, result);
        // The "already on file" object is reachable only with `captureMode`, which
        // this path never sets — narrowed explicitly rather than left to fall into
        // the error tally by accident.
        let o = typeof outcome === "string" ? outcome : "error";
        if (o === "delivery_note") {
          const ok = await handleNonInvoice(supabase, log, msgId, suppliers, {
            docType: "delivery_note", subject, from, token, emailTs, messageLink,
            doc: { mimeType: f.mimeType, filename: f.filename, bytes: f.bytes },
          });
          o = ok ? "created" : "error";
        }
        if      (o === "created") created++;
        else if (o === "alerted") alerted++;
        else if (o === "skipped") skipped++;
        else                      errored++;
      }

      // Every file was an ad → surface it so the email isn't lost silently.
      if (created === 0 && alerted === 0 && skipped === 0 && errored === 0 && ads > 0) {
        await insertAlertOnce(supabase, log, msgId, {
          type:    "invoice_no_valid_attachment",
          title:   "מייל ללא קובץ חשבונית מזוהה",
          message: `כל ${ads} הקבצים במייל "${subject}" זוהו כפרסומת/חומר שיווקי ולא כחשבונית.`,
          payload: { gmailMessageId: msgId, subject, from, messageLink, ads },
        });
        alerted++;
      }

      result.processed += created;
      result.alerts    += alerted;
      if (created === 0 && alerted === 0 && skipped > 0) result.skipped++;

      // ANY failed DB write → do NOT label; leave the email for the next run to
      // retry. Already-created invoices are dedup-guarded (gmail_message_id +
      // invoice_number/storage_url), so the retry only re-attempts the failed
      // file(s). Without this, a partial failure silently lost the failed invoice.
      if (errored > 0) {
        await log("warn", `${errored} invoice file(s) errored — leaving email unlabeled for retry`,
          { created, alerted, skipped, ads, errored }, msgId);
        await recordFailureAndMaybePark(
          supabase, log, token, msgId, destFailed,
          { subject, from, messageLink }, `${errored} invoice file(s) errored`, docType, emailArrivedAt);
        continue;
      }

      // Every processed email gets exactly ONE label: טופל. A flagged document used
      // to ALSO get "דורש בדיקה ידנית", which made the mailbox a second, partial
      // queue competing with the alerts screen — the same item in two places, one
      // of which nothing ever cleared. The SYSTEM is where review happens; the
      // mailbox only records that ingest ran.
      await markProcessed(supabase, token, msgId, destProcessed, sourceLabelId);
      await log("info", "email invoice processing complete",
        { created, alerted, skipped, ads, errored }, msgId);

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // A Drive call (shared module) carries its status on the error itself.
      const st = (err as { status?: unknown })?.status;
      if (typeof st === "number" && TRANSIENT_STATUS.has(st)) transientThisEmail = true;
      const labelOnly = !!(err as { labelFailure?: unknown })?.labelFailure;
      await log("error", `unhandled exception: ${msg}`, undefined, msgId);
      result.errors.push(`Error processing ${msgId}: ${msg}`);
      await recordFailureAndMaybePark(
        supabase, log, token, msgId, destFailed,
        { subject, from, messageLink }, msg, docType, emailArrivedAt, labelOnly);
    } finally {
      await log("info", EMAIL_OUT, undefined, msgId);
    }
  }

  if (!opts.requeueFailed) {
    await sweepParkedWithoutAlert(supabase, log, token, destFailed);
  }

  return result;
  } finally {
    // Release only our own lease (reset to epoch) so the next run starts at once.
    const { error: relErr } = await supabase.from("ingest_lock")
      .update({ locked_at: new Date(0).toISOString() })
      .eq("id", 1).eq("holder", runId);
    // Not fatal (the lease expires by itself), but the next run waits for it.
    if (relErr) await log("warn", `ingest lock not released — next run waits for the lease to expire: ${relErr.message}`, {});
  }
}

// ─── Non-invoice extractors ────────────────────────────────────────────────

interface ExtractedDeliveryNote {
  vendor_name:       string;
  /** Supplier's business number (ח.פ) — the PRIMARY supplier join key (§2b). */
  hp:                string;
  note_number:       string;
  date:              string; // YYYY-MM-DD
  amount:            number;
  amount_before_vat: number;
  vat_amount:        number;
  /**
   * The note's own table, one entry per printed row.
   *
   * Structured rather than `string[]`, because the three columns are the whole
   * content of a delivery note and joining them into a sentence here is what
   * threw them away. Serialised into `delivery_notes.line_items` through
   * `linesToText`, which the screens parse back into a table.
   */
  line_items:        ParsedLine[];
}

async function extractDeliveryNote(
  doc: { mimeType: string; bytes: Uint8Array },
  // The one-time re-analysis passes { retry: false }: the owner asked for a
  // single attempt per document, and a retry inside the call would quietly make
  // it two model calls on exactly the documents least likely to ever parse.
  opts?: { retry?: boolean },
): Promise<ExtractedDeliveryNote> {
  // ── The table IS the delivery note ─────────────────────────────────────────
  //
  // This prompt used to ask for `"line_items":[]` with no word about what a line
  // item is, and the invoice prompt beside it still says "רשימת פריטים כטקסט
  // פשוט" — an instruction to FLATTEN. So the model returned bare product names
  // and every quantity and price on the page was thrown away, on the one document
  // type whose entire content is a priced table.
  //
  // Now it is asked for the three columns by name. `unit_price` is spelled out as
  // per-unit in the rules because that single word decides whether a total comes
  // out right or multiplied by the quantity — and a wrong total that looks
  // plausible is the kind nobody catches (the same trap `Line.price` documents on
  // the UI side).
  //
  // Empty string, never a guess: a quantity the note does not print is not 1.
  const prompt =
    "אתה מנתח תעודות משלוח. חלץ את הפרטים מהמסמך וחזור ב-JSON בלבד, ללא הסברים.\n" +
    '{"vendor_name":"","hp":"","note_number":"","date":"","amount":0,"amount_before_vat":0,"vat_amount":0,' +
    '"line_items":[{"item":"","quantity":"","unit_price":""}]}\n' +
    "כללים: תאריך YYYY-MM-DD, סכומים ללא סימני מטבע, hp = מספר ח.פ/עוסק של הספק (ספרות בלבד, ריק אם אינו מופיע).\n" +
    "line_items: לכל שורה בטבלת הפריטים שבמסמך — שורה אחת במערך.\n" +
    "- item = שם הפריט כפי שהוא כתוב\n" +
    "- quantity = הכמות בלבד, מספר. אם אין כמות בשורה — מחרוזת ריקה, לא 1\n" +
    "- unit_price = מחיר ליחידה בלבד. אם מופיע רק סכום כולל לשורה, חלק אותו בכמות. אם אין מחיר — מחרוזת ריקה\n" +
    "אל תמציא ערכים. שורה שאינה פריט (כותרת, סיכום, הערה) לא נכללת.";
  // EXTRACTION_MAX_TOKENS, not a tight cap: `line_items` is an UNBOUNDED array and a
  // delivery note is precisely the document that lists every item. At 1024 the reply
  // was cut mid-array, the JSON never closed, parseJsonRobust returned null, the retry
  // ran under the SAME cap and was cut at the same place, and the note was parked as a
  // failed *invoice* after MAX_INGEST_ATTEMPTS. extractInvoice has always used the full
  // budget for the same reason; extractStatement stays small because its
  // schema is fixed-size.
  const raw = await anthropicMessage(
    ANTHROPIC_MODEL_EXTRACTOR,
    [{ role: "user", content: [buildDocumentBlock(doc.mimeType, doc.bytes), { type: "text", text: prompt }] }],
    EXTRACTION_MAX_TOKENS,
  );
  let parsed = parseJsonRobust(raw);
  if (parsed === null && opts?.retry === false) {
    throw new Error(`extractDeliveryNote failed (single-attempt mode). Raw: ${raw.slice(0, 300)}`);
  }
  if (parsed === null) {
    const retryRaw = await anthropicMessage(
      ANTHROPIC_MODEL_EXTRACTOR,
      [{ role: "user", content: [
        buildDocumentBlock(doc.mimeType, doc.bytes),
        { type: "text", text: "ענה ב-JSON בלבד ללא markdown וללא הסבר:\n" +
          '{"vendor_name":"","hp":"","note_number":"","date":"","amount":0,"amount_before_vat":0,"vat_amount":0,' +
          '"line_items":[{"item":"","quantity":"","unit_price":""}]}' },
      ] }],
      EXTRACTION_MAX_TOKENS,
    );
    parsed = parseJsonRobust(retryRaw);
    if (parsed === null) {
      // Same truncation hint extractInvoice carries — an unclosed reply is the one
      // failure whose cause is legible from the raw text.
      const looksTruncated = !retryRaw.trimEnd().endsWith("}");
      throw new Error(
        `extractDeliveryNote failed after retry${looksTruncated ? " — response appears TRUNCATED (raise max_tokens)" : ""}. ` +
        `Raw: ${raw.slice(0, 500)}`);
    }
  }
  const p = parsed as Record<string, unknown>;
  const date = String(p.date ?? "");

  // Same three-amount completion as extractInvoice — a delivery note that prints
  // only a total still lands with net and VAT filled. Holes only.
  const filled = completeAmounts(
    { net: p.amount_before_vat, vat: p.vat_amount, gross: p.amount },
    vatRateFor(date),
  );

  return {
    vendor_name:       String(p.vendor_name ?? ""),
    hp:                String(p.hp ?? ""),
    note_number:       String(p.note_number ?? ""),
    date,
    amount:            filled.gross,
    amount_before_vat: filled.net,
    vat_amount:        filled.vat,
    // Objects now; plain strings still accepted, because a model that ignores the
    // schema must not cost us the document. A bare string becomes an item with no
    // figures — exactly what every row written before today already looks like.
    line_items:        readLineItems(p.line_items),
  };
}

/** Whatever the extractor returned, as lines. Never throws, never drops one. */
function readLineItems(raw: unknown): ParsedLine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry): ParsedLine => {
      if (entry && typeof entry === "object") {
        const o = entry as Record<string, unknown>;
        return {
          item:     String(o.item ?? o.name ?? o.description ?? "").trim(),
          // A quantity the note did not print is NOT 1. `String(0)` would be a
          // figure nobody wrote, so falsy-but-real 0 is kept and null/undefined
          // becomes empty.
          quantity: o.quantity == null ? "" : String(o.quantity).trim(),
          price:    o.unit_price == null ? "" : String(o.unit_price).trim(),
        };
      }
      return { item: String(entry ?? "").trim(), quantity: "", price: "" };
    })
    .filter(l => l.item || l.quantity || l.price);
}

interface ExtractedStatement {
  vendor_name:     string;
  /** The RECIPIENT named on the statement — always us. Extracted purely so the
   *  matcher can refuse a vendor_name that is really the recipient; never stored. */
  customer_name:   string;
  hp:              string;
  /** The supplier's FINAL balance due at the foot of the statement, or null when
   *  the document has no unambiguous closing figure. NEVER a guess. */
  closing_balance: number | null;
  /** The statement's OWN period as `YYYY-MM`, or "" when it isn't stated. */
  period:          string;
}

const STATEMENT_JSON_SHAPE = '{"vendor_name":"","customer_name":"","hp":"","closing_balance":null,"period":""}';
// 512 was not enough and made this feature fail 100% of the time: the statement
// prompt is the only all-Hebrew, rule-heavy prompt in the file, and Hebrew runs
// roughly one token per 1–2 characters, so the answer was cut off mid-JSON,
// parseJsonRobust found no closing `}` and extractStatement threw on EVERY run.
// max_tokens is a CEILING, not a reservation — billing is on tokens actually
// produced, and this reply is a handful of fields — so raising it costs nothing.
const STATEMENT_MAX_TOKENS       = 2048;
// The retry gets a BIGGER budget than the first attempt. Re-asking an identical
// question of an identical document under an identical ceiling is not a retry —
// it fails the same way, which is exactly what used to happen here.
const STATEMENT_RETRY_MAX_TOKENS = 3072;
// Sonnet 4.6 REJECTS an assistant prefill (HTTP 400), so the "prefill a `{`"
// trick is unavailable on this model — see the note above extractStatement.
// The supported substitute is an explicit no-preamble instruction, which is what
// STATEMENT_JSON_ONLY carries.
const STATEMENT_JSON_ONLY =
  "החזר JSON תקין בלבד. אל תוסיף טקסט, הסבר, כותרת או סימוני markdown לפני ה-JSON או אחריו. " +
  "התו הראשון בתשובה חייב להיות { והתו האחרון }.";

// Statements (כרטסת / supplier ledgers) are deliberately extracted NARROW: the
// vendor identity (name + ח.פ), the statement's own period, and ONE amount — the
// closing balance. That single number is what the whole reconciliation compares
// against; the line detail is reviewed by eye against the attached document, so
// there is nothing to gain (and accuracy to lose) from extracting it.
//
// `closing_balance` is null-or-nothing on purpose: a guessed balance would produce
// a confident, wrong verdict, which is worse than no verdict at all.
//
// ⚠️ EXACTLY ONE ATTEMPT PLUS ONE RETRY, then throw. No loop, no third call. The
// caller swallows the throw and still saves the row (see handleNonInvoice), so an
// extra attempt here would only multiply cost on documents that are unreadable
// anyway. Raising the token budgets did NOT add an attempt.
//
// ⚠️ No assistant prefill. Forcing JSON by prefilling an assistant turn with `{`
// is the classic trick, but ANTHROPIC_MODEL_EXTRACTOR is claude-sonnet-4-6, and a
// last-assistant-turn prefill is rejected with HTTP 400 on that model family —
// adding one would turn "fails sometimes" into "400s every time". The supported
// replacement is a no-preamble instruction (STATEMENT_JSON_ONLY).
async function extractStatement(
  doc: { mimeType: string; bytes: Uint8Array },
  log?: Logger,
  msgId?: string,
): Promise<ExtractedStatement> {
  const prompt =
    "אתה מנתח כרטסות ספק (דפי חשבון / כרטסת הנהלת חשבונות). חלץ את הפרטים וחזור ב-JSON בלבד, ללא הסברים.\n" +
    STATEMENT_JSON_SHAPE + "\n" +
    STATEMENT_JSON_ONLY + "\n" +
    "כללים:\n" +
    // A כרטסת carries TWO company names: the supplier who ISSUED it and the
    // customer it is ADDRESSED TO — which is always us. "שייכת" was ambiguous
    // enough that the extractor returned the recipient, and the statement then
    // matched our own supplier card and moved a balance belonging to nobody.
    "vendor_name = שם החברה שהנפיקה את הכרטסת — הספק, כלומר הצד שאנחנו חייבים לו כסף.\n" +
    "  שים לב: בכרטסת מופיעים תמיד שני שמות — המנפיק (הספק) והנמען (הלקוח, כלומר אנחנו).\n" +
    "  vendor_name הוא תמיד המנפיק, לעולם לא הנמען. הנמען מופיע בדרך כלל אחרי \"לכבוד\" / \"עבור\" /\n" +
    "  \"כרטסת לקוח\" — אותו יש להתעלם ממנו לחלוטין.\n" +
    "  אם אינך מצליח להבחין בוודאות מי המנפיק ומי הנמען — החזר מחרוזת ריקה. אל תנחש.\n" +
    "customer_name = שם הנמען (הלקוח) כפי שמופיע במסמך, או מחרוזת ריקה. שדה זה נועד\n" +
    "  לאימות בלבד — הוא מאפשר לוודא ש-vendor_name אינו הנמען.\n" +
    "hp = מספר ח.פ / ע.מ של הספק, ספרות בלבד. אם אינו מופיע במסמך — מחרוזת ריקה.\n" +
    "closing_balance = יתרת הסגירה של הספק בתחתית הכרטסת (היתרה לתשלום / יתרה סופית), " +
    "מספר בלבד ללא סימני מטבע ובלי מפרידי אלפים. יתרת זכות = מספר שלילי. " +
    "אם אין במסמך יתרת סגירה חד-משמעית — החזר null. אין לנחש, אין לסכם ואין לחשב יתרה בעצמך.\n" +
    "period = החודש/התקופה של הכרטסת עצמה בפורמט YYYY-MM. אם התקופה אינה מצוינת — מחרוזת ריקה.";
  // ATTEMPT 1 of 2.
  const raw = await anthropicMessage(
    ANTHROPIC_MODEL_EXTRACTOR,
    [{ role: "user", content: [buildDocumentBlock(doc.mimeType, doc.bytes), { type: "text", text: prompt }] }],
    STATEMENT_MAX_TOKENS,
    { log, msgId, logContext: { stage: "statement-extract" } },
  );
  let parsed = parseJsonRobust(raw);
  if (parsed === null) {
    // ATTEMPT 2 of 2 — a leaner prompt AND a larger ceiling, so the second call
    // differs from the first in the two ways that can actually change the outcome.
    const retryRaw = await anthropicMessage(
      ANTHROPIC_MODEL_EXTRACTOR,
      [{ role: "user", content: [
        buildDocumentBlock(doc.mimeType, doc.bytes),
        { type: "text", text: STATEMENT_JSON_ONLY + "\n" + STATEMENT_JSON_SHAPE },
      ] }],
      STATEMENT_RETRY_MAX_TOKENS,
      { log, msgId, logContext: { stage: "statement-extract-retry" } },
    );
    parsed = parseJsonRobust(retryRaw);
    if (parsed === null) {
      // No third attempt — by design. The caller records the failure loudly.
      const looksTruncated = !retryRaw.trimEnd().endsWith("}");
      throw new Error(
        `extractStatement failed after retry${looksTruncated ? " — response appears TRUNCATED" : ""}. ` +
        `Raw: ${raw.slice(0, 500)}`);
    }
  }
  const p = parsed as Record<string, unknown>;
  return {
    vendor_name:     String(p.vendor_name ?? ""),
    customer_name:   String(p.customer_name ?? ""),
    hp:              normalizeHp(p.hp == null ? "" : String(p.hp)),
    // Rounded to the agora like every other amount here (round₂). NOT run through
    // completeAmounts(): a statement is not an invoice and carries no VAT split.
    closing_balance: parseClosingBalance(p.closing_balance),
    period:          normalizeStatementPeriod(p.period),
  };
}

// null unless the model returned a real, finite number. A string is tolerated
// (models quote amounts) but only after stripping currency/thousands noise; an
// empty/unparsable value stays null so the caller can tell "no balance" from 0.
function parseClosingBalance(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? round2(v) : null;
  if (typeof v !== "string") return null;
  // Accounting notations that carry the SIGN, handled before the sign character is
  // stripped: "(1,234.50)" and a trailing "1234.50-" are both NEGATIVE. Losing
  // either would flip a credit balance into a debit — a silent, confident error.
  const parenNegative = /^\s*\(.*\)\s*$/.test(v);
  const trailingMinus = /-\s*$/.test(v);
  let cleaned = v.replace(/[₪,\s]/g, "").replace(/[^\d.\-+]/g, "").replace(/[-+]/g, "");
  if (!/\d/.test(cleaned)) return null;
  if (parenNegative || trailingMinus || /^\s*-/.test(v)) cleaned = "-" + cleaned;
  const n = Number(cleaned);
  return Number.isFinite(n) ? round2(n) : null;
}

// The statement's own period → "YYYY-MM". Israeli dates are DAY-first, so a
// three-part D/M/YYYY is read day-first (never US month-first); a two-part
// M/YYYY is month + year. Anything else → "" and the caller falls back.
function normalizeStatementPeriod(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "";
  const pad = (x: string) => x.padStart(2, "0");
  let m = s.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/);      // YYYY-MM[-DD]
  if (m) return `${m[1]}-${pad(m[2])}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);             // DD/MM/YYYY (day-first)
  if (m) return `${m[3]}-${pad(m[2])}`;
  m = s.match(/^(\d{1,2})[-/.](\d{4})$/);                           // MM/YYYY
  if (m) return `${m[2]}-${pad(m[1])}`;
  return "";
}

// ─── Statement supplier identification ─────────────────────────────────────
//
// Mirrors the `match_method` vocabulary pinned by migration 20260802000000 and
// widened by 20260818000000 to add `subject`
// (`hp | name | subject | email | invoice_email | manual | none`). `manual` is the
// UI's value only — ingest never writes it.
type StatementMatchMethod = "hp" | "name" | "subject" | "email" | "invoice_email" | "none";

// One-shot guard so a missing GMAIL_USER_EMAIL is reported once per function
// instance instead of once per statement.
let ingestMailboxWarned = false;

/**
 * Ordered identification chain for an incoming כרטסת, recording WHICH rule fired.
 *
 *   1. ח.פ off the document       → suppliers.hp exact            → "hp"
 *   2. vendor name off the document → findBestSupplier (0.85 fuzzy) → "name"
 *   3. the EMAIL SUBJECT          → findBestSupplier (0.85 fuzzy) → "subject"
 *   4. sending address            → suppliers.email exact         → "email"
 *   5. sending address            → the most recent invoice that arrived from the
 *                                   SAME address → that invoice's supplier_id → "invoice_email"
 *   6. nothing                    → null + "none" (an orphan the manager assigns)
 *
 * ⚠️ The DOCUMENT outranks the SENDER, and that ordering is load-bearing. The two
 * address steps were briefly promoted above the name on the reasoning that "exact
 * evidence beats a guess" — but an exact match on the sender proves who SENT the
 * file, not whose statement it is. The owner routinely scans כרטסות herself and
 * mails them to her own address, so the sender is systematically wrong.
 *
 * Steps 4–5 still matter as a fallback: a statement is a printout of the
 * supplier's OWN bookkeeping and often carries neither ח.פ nor a company name we
 * can match (the heading is frequently OUR card in THEIR books).
 *
 * ⚠️ Both address steps are SKIPPED ENTIRELY when the sender is the ingest mailbox
 * itself (`GMAIL_USER_EMAIL`). Mail the owner sends to herself carries no evidence
 * about the supplier, and `invoices.email_sender` additionally holds her address on
 * every camera-captured invoice (the capture path stores `capturedBy` there) — so
 * without the skip, a self-mailed statement matches whichever supplier she
 * photographed most recently.
 *
 * ⚠️ This function NEVER creates a supplier — unlike `resolveSupplier` (invoices /
 * delivery notes / credit notes), which auto-creates + raises `supplier_incomplete`.
 * On a statement that rule inverts: the extracted name is unreliable in exactly the
 * cases where matching fails, so auto-creating would mint an empty card named after
 * a mis-read heading — and worse, that junk card then becomes a fuzzy-match target
 * for real INVOICES, silently splitting a live supplier's balance in two. An orphan
 * statement is visible, one dropdown from being fixed, and moves nothing. A junk
 * supplier is invisible and moves the ledger. So: orphan.
 */
async function resolveStatementSupplier(
  supabase:  SupabaseClient,
  log:       Logger,
  msgId:     string,
  suppliers: SupplierRow[],
  args: {
    hp: string; vendorName: string; subject: string; senderAddress: string
    /** The RECIPIENT named on the document — us. Never a valid supplier answer. */
    customerName?: string
    /** The mailbox we are reading, resolved from Gmail itself. See getIngestMailbox. */
    ingestMailbox: string | null
  },
): Promise<{ supplierId: string | null; method: StatementMatchMethod }> {
  // 1. ח.פ — authoritative across every name-spelling difference.
  const normHp = normalizeHp(args.hp);
  if (normHp) {
    const byHp = suppliers.find((s) => normalizeHp(s.hp) === normHp) ?? null;
    if (byHp) {
      await log("info", `statement supplier matched by ח.פ → ${byHp.id}`, { hp: normHp }, msgId);
      return { supplierId: byHp.id, method: "hp" };
    }
  }

  // 2. Vendor name off the DOCUMENT — the existing 0.85 fuzzy path (also scores
  //    alt_names). The document is about the supplier; the envelope is not.
  // A כרטסת names BOTH parties. If the extractor handed back the recipient (us)
  // as the vendor, matching it would land the statement on our own supplier card
  // and move a balance that belongs to nobody — which is exactly what happened in
  // production. The prompt now distinguishes the two; this refuses the answer even
  // when it does not. Same 0.85 matcher, so "הדס" and "חנות הדס" both fail here.
  const vendorIsActuallyTheCustomer =
    !!args.customerName && !!args.vendorName &&
    !!findBestSupplier(args.vendorName, [{ id: "__customer__", name: args.customerName } as SupplierRow]);
  if (vendorIsActuallyTheCustomer) {
    await log("warn",
      "the extracted vendor_name is the statement's RECIPIENT, not its issuer — ignoring it",
      { vendorName: args.vendorName, customerName: args.customerName }, msgId);
  }

  if (args.vendorName && !vendorIsActuallyTheCustomer) {
    const byName = findBestSupplier(args.vendorName, suppliers);
    if (byName) {
      await log("info", `statement supplier matched by name → ${byName.id}`,
        { vendorName: args.vendorName, matchedName: byName.name }, msgId);
      return { supplierId: byName.id, method: "name" };
    }
  }

  // 3. The EMAIL SUBJECT, through the SAME 0.85 fuzzy matcher (never a second
  //    implementation of matching). No format is imposed: it is enough that the
  //    supplier's name appears somewhere in the subject — "כרטסת יוני - שטראוס",
  //    "שטראוס כרטסת", "FW: כרטסת שטראוס" all match. This is the step that saves
  //    the statements the owner scans and mails to herself, where the document
  //    heading is unreadable and the sender is her own address.
  if (args.subject) {
    const bySubject = findBestSupplier(args.subject, suppliers);
    if (bySubject) {
      await log("info", `statement supplier matched by the email subject → ${bySubject.id}`,
        { subject: args.subject, matchedName: bySubject.name }, msgId);
      return { supplierId: bySubject.id, method: "subject" };
    }
  }

  // ── Address-based steps (4–5) ───────────────────────────────────────────────
  // Config-driven, never a hardcoded address: this codebase is being prepared for
  // other clients, each with their own ingest mailbox.
  const ingestMailbox = args.ingestMailbox;
  if (!ingestMailbox && !ingestMailboxWarned) {
    ingestMailboxWarned = true;
    await log("warn",
      "the ingest mailbox could not be determined (Gmail profile lookup failed AND " +
      "GMAIL_USER_EMAIL is unset) — self-mailed statements may match the wrong supplier",
      undefined, msgId);
  }
  const addr           = args.senderAddress;
  const senderIsUs     = !!ingestMailbox && addr === ingestMailbox;
  const addrIsEvidence = !!addr && !senderIsUs;
  if (senderIsUs) {
    await log("info",
      "statement arrived from the ingest mailbox itself — skipping both sender-address steps",
      { addr }, msgId);
  }

  if (addrIsEvidence) {
    // 4. The address on the supplier card — an EXACT match, compared
    //    case-insensitively and tolerating a `Display Name <addr>` value on either
    //    side.
    const byEmail = suppliers.find((s) => {
      const raw = (s.email ?? "").trim().toLowerCase();
      return !!raw && (raw === addr || extractEmailAddress(s.email) === addr);
    }) ?? null;
    if (byEmail) {
      await log("info", `statement supplier matched by supplier email → ${byEmail.id}`, { addr }, msgId);
      return { supplierId: byEmail.id, method: "email" };
    }

    // 5. The address we have already seen send INVOICES. `invoices.email_sender`
    //    stores the whole `From` header, which is either the bare address or
    //    `Display Name <addr@host>` — so match those two shapes and nothing else.
    //    A bare `%addr%` would also hit `xa@b.com`, and because `.limit()` applies
    //    BEFORE the exact re-check below, 25 such near-misses would have hidden a
    //    real match entirely. Anchoring on the angle bracket makes that impossible.
    //
    //    ⚠️ The corpus is POISONED and must be filtered: the camera-capture path
    //    writes `from = body.capturedBy`, so every photographed invoice carries an
    //    EMPLOYEE's or the OWNER's address in `email_sender` rather than a
    //    supplier's. Those rows are excluded by `gmail_label_source`
    //    (CAPTURE_LABEL_SOURCE), NULL-safely — older/imported rows have no label
    //    source and must survive the filter — and the ingest mailbox is excluded
    //    again in JS as a belt-and-braces re-check.
    const esc     = escapeLike(addr);
    const escCap  = escapeLike(CAPTURE_LABEL_SOURCE);
    const { data: rows, error } = await supabase
      .from("invoices")
      .select("supplier_id, email_sender, received_at, gmail_label_source")
      .not("supplier_id", "is", null)
      .or(`email_sender.ilike.%<${esc}>%,email_sender.ilike.${esc}`)
      .or(`gmail_label_source.is.null,gmail_label_source.neq.${escCap}`)
      .order("received_at", { ascending: false, nullsFirst: false })
      .limit(25);
    if (error) {
      await log("warn", `statement sender→invoice lookup failed: ${error.message}`, { addr }, msgId);
    } else {
      const hit = (rows ?? []).find((r: { email_sender: string | null; gmail_label_source: string | null }) => {
        if (r.gmail_label_source === CAPTURE_LABEL_SOURCE) return false;   // camera capture — not a supplier's address
        const from = extractEmailAddress(r.email_sender);
        if (ingestMailbox && from === ingestMailbox) return false;         // our own mailbox — proves nothing
        return from === addr;
      });
      if (hit?.supplier_id) {
        await log("info", `statement supplier matched by a previous invoice from ${addr} → ${hit.supplier_id}`,
          { addr }, msgId);
        return { supplierId: hit.supplier_id as string, method: "invoice_email" };
      }
    }
  }

  await log("info", "statement supplier NOT identified — filing as an orphan",
    {
      hp: normHp || null, vendorName: args.vendorName || null,
      subject: args.subject || null, senderAddress: addr || null,
      senderIsIngestMailbox: senderIsUs,
    }, msgId);
  return { supplierId: null, method: "none" };
}

// ─── Statement reconciliation on arrival ───────────────────────────────────

interface StatementLedgerResult {
  ourBalance:         number;
  paymentArrangement: boolean;
}

/**
 * OUR balance for a supplier, computed by the SHARED ledger engine — the identical
 * `buildLedger` the statements screen, the supplier page and the supplier list all
 * call (spec/06-RULES.md §9). The DB rows are re-shaped here into exactly the field
 * names `useInvoices` / `usePayments` hand it; feeding it anything else would make
 * the twin worthless and put the server back in disagreement with the screen.
 *
 * Returns null when a read failed — the caller then leaves the statement at
 * `needs_review` rather than filing a verdict it could not compute.
 */
/**
 * Every row of one supplier from `table`, paged by id. PostgREST answers at most
 * 1000 rows: a supplier past that had its statement compared against a balance
 * built from part of its history — a false mismatch, or a false "תואם", with no
 * tolerance band to hide it (29.11.2026).
 */
async function pagedForSupplier(
  supabase: SupabaseClient, table: string, columns: string, supplierId: string,
): Promise<{ data: Record<string, unknown>[] | null; error: { message: string } | null }> {
  const out: Record<string, unknown>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(table).select(columns)
      .eq("supplier_id", supplierId).order("id").range(from, from + 999);
    if (error) return { data: null, error };
    out.push(...((data ?? []) as unknown as Record<string, unknown>[]));
    if (!data || data.length < 1000) return { data: out, error: null };
  }
}

async function computeStatementLedger(
  supabase:   SupabaseClient,
  log:        Logger,
  msgId:      string,
  supplierId: string,
): Promise<StatementLedgerResult | null> {
  // All three reads are independent — the supplier row is only consumed once the
  // ledger is built, so awaiting it on its own just serialised a round-trip inside
  // the per-email loop.
  const [
    { data: sup, error: supErr },
    { data: invRows, error: invErr },
    { data: payRows, error: payErr },
    { data: resetRows, error: resetErr },
  ] = await Promise.all([
    supabase.from("suppliers")
      .select("opening_balance, payment_arrangement")
      .eq("id", supplierId)
      .maybeSingle(),
    pagedForSupplier(supabase, "invoices", "id, supplier_id, total_amount, invoice_date, invoice_number, is_duplicate, has_error", supplierId),
    pagedForSupplier(supabase, "payments", "id, supplier_id, amount, payment_date, payment_type, status, receipt_settled_at", supplierId),
    // The statement is compared against OUR balance, which means the balance the
    // screens actually show. Omitting the resets here would reconcile against a
    // figure nobody sees any more and raise a mismatch for every zeroed ledger.
    supabase.from("ledger_resets")
      .select("id, supplier_id, reset_on, reason")
      .eq("supplier_id", supplierId),
  ]);
  if (supErr) {
    await log("warn", `statement reconcile: supplier read failed: ${supErr.message}`, { supplierId }, msgId);
    return null;
  }
  if (invErr || payErr || resetErr) {
    await log("warn",
      `statement reconcile: ledger read failed: ${invErr?.message ?? payErr?.message ?? resetErr?.message}`,
      { supplierId }, msgId);
    return null;
  }

  // ── The mapping, field for field, as the frontend hooks do it ──
  // useInvoices:  supplier_id→supplierId, invoice_date→invoiceDate (ISO, sliced to
  //               10), invoice_number→invoiceNumber, is_duplicate→isDuplicate,
  //               has_error→hasError; total_amount rides along under its own name.
  // usePayments:  supplier_id, amount, payment_date→date, payment_type→type, status
  //               (null → "pending", as the hook's `?? 'pending'` does).
  const invoices = (invRows ?? []).map((r: Record<string, unknown>) => ({
    id:            String(r.id),
    supplierId:    (r.supplier_id as string | null) ?? "",
    total_amount:  Number(r.total_amount ?? 0),
    invoiceDate:   String(r.invoice_date ?? "").slice(0, 10),
    invoiceNumber: (r.invoice_number as string | null) ?? "",
    isDuplicate:   (r.is_duplicate as boolean | null) ?? false,
    hasError:      (r.has_error as boolean | null) ?? false,
  }));
  const payments = (payRows ?? []).map((r: Record<string, unknown>) => ({
    id:          String(r.id),
    supplier_id: (r.supplier_id as string | null) ?? "",
    amount:      Number(r.amount ?? 0),
    date:        (r.payment_date as string | null) ?? "",
    type:        (r.payment_type as string | null) ?? "",
    status:      String(r.status ?? "pending"),
    receipt_settled_at: (r.receipt_settled_at as string | null) ?? null,
  }));

  // NOTE: `paymentArrangement` is deliberately NOT passed to buildLedger here — see
  // the caller. What is stored is the TRUE ledger figure; the flag decides whether a
  // VERDICT may be drawn from it.
  const ledger = buildLedger(supplierId, invoices, payments, sup?.opening_balance ?? 0, {
    resets: (resetRows ?? []) as ResetLike[],
  });
  return {
    ourBalance:         round2(ledger.closingBalance),
    paymentArrangement: !!sup?.payment_arrangement,
  };
}

// ─── The one-time re-analysis of historical delivery notes ─────────────────
//
// "אני גם רוצה להריץ את כל התעודות משלוח הקיימות לפענוח כמובן עם הגבלת נסיון אחד
//  מה שיצליח יצליח."
//
// Every note filed before the pipeline existed is in the table with its document
// attached and nothing read out of it. Now that the prompt asks for the priced
// table there is something worth going back for.
//
// FOUR RULES, and each one is the answer to a way this could go wrong:
//
// 1. HOLES ONLY. A figure already on the row was read by a human or by an earlier
//    run; a model looking at a two-year-old scan is not better evidence than that.
//    The one exception is `line_items`, replaced only when the new reading
//    actually carries figures — which is the entire reason for the run.
//
// 2. THE SUPPLIER IS NEVER TOUCHED. Re-resolving it could move a note to another
//    supplier's card and with it a balance, silently, in a batch job nobody is
//    watching. If the link is wrong, that is a decision for a person.
//
// 3. ONE ATTEMPT, STAMPED EITHER WAY. `reparsed_at` is written even when the
//    extraction throws, so a corrupt document costs one model call and never
//    comes back. Without that the run converges on its own failures.
//
// 4. NO ALERTS, NO DUPLICATE CHECK. These rows are already filed; running the
//    duplicate rule over history would flag pairs the owner has long since sorted
//    out, and a hundred alerts about the past is a feed nobody reads again.
//
// UPDATE-only: this endpoint cannot create a row, and cannot delete one.
async function reparseDeliveryNotes(
  supabase: SupabaseClient,
  log: Logger,
  limit: number,
): Promise<Record<string, unknown>> {
  // Newest first: the recent past is what the owner is actually working with,
  // and if the run is stopped halfway the useful half is the half that ran.
  const { data: rows, error } = await supabase
    .from("delivery_notes")
    .select("id, storage_url, note_number, date, amount, amount_before_vat, vat_amount, line_items")
    .is("reparsed_at", null)
    .not("storage_url", "is", null)
    .order("received_at", { ascending: false })
    .limit(limit);
  if (error) return { ok: false, error: error.message };

  const queue = rows ?? [];
  let read = 0, filled = 0, failed = 0;

  for (const row of queue) {
    const id = String(row.id);
    const path = String(row.storage_url ?? "");
    const stamp = new Date().toISOString();
    try {
      const { data: blob, error: dlErr } = await supabase.storage
        .from(STORAGE_BUCKET).download(path);
      if (dlErr || !blob) throw new Error(`download failed: ${dlErr?.message ?? "no body"}`);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const mimeType = blob.type && blob.type !== "application/octet-stream"
        ? blob.type
        : mimeFromPath(path);

      const extracted = await extractDeliveryNote({ mimeType, bytes }, { retry: false });
      read++;

      // Holes only. `??=` is not enough here because the columns hold 0 and ''
      // rather than null for "never read", so each field states its own test.
      const patch: Record<string, unknown> = { reparsed_at: stamp };
      //
      // The priced table replaces a figureless list (what the old prompt wrote),
      // but never a list that already carries quantities or prices: the old
      // extractor produced none, so those came either from a person (typed on
      // the screen) or from an extraction that already read the table — and the
      // row has no other mark that says it was edited. Either way, holes only.
      const hasFigures = extracted.line_items.some(l => l.quantity || l.price);
      const rowHasFigures = parseLines(String(row.line_items ?? "")).some(l => l.quantity || l.price);
      if (hasFigures && !rowHasFigures) patch.line_items = linesToText(extracted.line_items);
      else if (!String(row.line_items ?? "").trim() && extracted.line_items.length)
        patch.line_items = linesToText(extracted.line_items);

      if (!String(row.note_number ?? "").trim() && extracted.note_number)
        patch.note_number = extracted.note_number;
      if (!row.date && extracted.date) patch.date = extracted.date;

      // The same overflow guard the live path uses: a barcode read as a total
      // must not take the whole update down with a 22003.
      const money = storableAmounts({
        amount:            extracted.amount,
        amount_before_vat: extracted.amount_before_vat,
        vat_amount:        extracted.vat_amount,
      });
      if (!Number(row.amount) && money.values.amount != null)
        patch.amount = money.values.amount;
      if (!Number(row.amount_before_vat) && money.values.amount_before_vat != null)
        patch.amount_before_vat = money.values.amount_before_vat;
      if (!Number(row.vat_amount) && money.values.vat_amount != null)
        patch.vat_amount = money.values.vat_amount;

      // Checked BEFORE counting it as filled: an unwritten patch was reported
      // as "filled" and the row kept its holes.
      const { error: patchErr } = await supabase.from("delivery_notes").update(patch).eq("id", id);
      if (patchErr) throw new Error(`patch not written: ${patchErr.message}`);
      // More than the stamp = something was actually learned.
      if (Object.keys(patch).length > 1) filled++;
    } catch (e) {
      failed++;
      await log("warn", `reparse failed for delivery_note ${id}: ${e instanceof Error ? e.message : e}`,
        { deliveryNoteId: id, storagePath: path });
      // The stamp goes on ANYWAY. This is rule 3, and it is the whole difference
      // between "one attempt" and "one attempt per run, forever".
      const { error: stampErr } = await supabase.from("delivery_notes").update({ reparsed_at: stamp }).eq("id", id);
      if (stampErr) await log("warn", `reparse stamp not written — row will be tried again: ${stampErr.message}`, { deliveryNoteId: id });
    }
  }

  const { count: remaining } = await supabase
    .from("delivery_notes")
    .select("id", { count: "exact", head: true })
    .is("reparsed_at", null)
    .not("storage_url", "is", null);

  await log("info", `reparse batch done: ${read} read, ${filled} updated, ${failed} failed, ${remaining ?? "?"} left`);
  return { ok: true, attempted: queue.length, read, filled, failed, remaining: remaining ?? null };
}

/** Content type from the stored path, for the rows whose blob does not say. */
function mimeFromPath(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  return "image/jpeg";
}

// ─── Non-invoice doc handlers ──────────────────────────────────────────────

async function handleNonInvoice(
  supabase:  SupabaseClient,
  log:       Logger,
  msgId:     string,
  suppliers: SupplierRow[],
  ctx: {
    // A credit note (return_doc) never comes here: emailed or photographed, it is
    // filed as a negative invoice by handleInvoiceFile and then finds its return
    // in autoLinkCreditToReturn (25.11.2026).
    docType:     Exclude<DocType, "invoice" | "unknown" | "return_doc">;
    subject:     string;
    from:        string;
    emailTs:     string;
    messageLink: string;
    doc:         { mimeType: string; filename: string; bytes: Uint8Array };
    /** Gmail access token — absent on the camera-capture path, which has no
     *  mailbox to ask about (the sender there is the person holding the phone). */
    token?:      string;
    /**
     * The document was PHOTOGRAPHED by someone standing in front of the goods,
     * not pulled from a mailbox. Changes exactly one behaviour: a delivery note
     * whose number this supplier already has is reported back instead of being
     * filed a second time. See the check itself for why the two paths differ.
     */
    captureMode?: boolean;
    /**
     * ATTACH this photograph to a delivery row that already exists, instead of
     * opening one.
     *
     * The owner's shape for the whole pipeline: "לכל שורה תהיה הזמנה, תיעוד של מה
     * הגיע, וחשבונית — לא משנה הסדר". The commonest real sequence is the invoice
     * by email first and the supplier's note arriving physically with the goods,
     * so an employee standing at the counter photographs the note INTO the row
     * that is already waiting for it. Filing it as a new row instead would split
     * one delivery in two and leave both halves incomplete.
     *
     * Set only from the delivery page, where a person picked the row.
     */
    attachToNoteId?: string;
  },
): Promise<boolean | {
  existing?: { deliveryNoteId: string; noteNumber: string; supplierName: string };
  attached?: {
    deliveryNoteId: string;
    noteNumber:     string;
    supplierName:   string;
    /** Another row of this supplier already carries this number. Attached anyway
     *  — a person chose this row — and said out loud rather than guessed at. */
    duplicateOf?:   string;
    /** The document names a DIFFERENT supplier than the row it was attached to.
     *  The row is not moved: she picked it. But she is told. */
    supplierMismatch?: string;
  };
}> {
  // Returns true when the document was fully handled (DB row written, or
  // deliberately escalated to the user via an alert) — the caller may then label
  // the email processed. Returns false ONLY when a DB write (insert/update/read)
  // errored, so the caller leaves the email unlabeled for the next run to retry.
  // Non-invoice docs are NOT uploaded to Drive — they are viewable via the
  // Gmail message link stored on the row.

  // Supplier link key (spec/06-RULES.md §2b): business number (ח.פ) is the PRIMARY
  // join key; fuzzy NAME is only a secondary fallback when hp is missing/unmatched.
  //
  // Used by the delivery-note path ONLY. Statements deliberately do
  // NOT come here — they use resolveStatementSupplier, which widens the chain to the
  // sending address and, critically, never CREATES a supplier. See that function for
  // why auto-creation is right for a delivery note and wrong for a כרטסת.
  const resolveSupplier = async (vendorName: string, hp = ""): Promise<string | null> => {
    const normHp = normalizeHp(hp);
    // 1. PRIMARY — ח.פ exact match (authoritative across name-spelling differences).
    let matched: SupplierRow | null = normHp
      ? (suppliers.find(s => normalizeHp(s.hp) === normHp) ?? null)
      : null;
    // 2. NAME-FALLBACK (secondary) — used ONLY when hp gave no match.
    if (!matched && vendorName) matched = findBestSupplier(vendorName, suppliers);
    if (matched) return matched.id;
    if (!vendorName) return null;
    const { data: created, error: supErr } = await supabase
      .from("suppliers").insert({ name: vendorName, hp: normHp || null, needs_details: true }).select("id").single();
    if (supErr) {
      await log("error", `supplier insert failed: ${supErr.message}`, undefined, msgId);
      return null;
    }
    const id = created!.id as string;
    suppliers.push({ id, name: vendorName, category: null, hp: normHp || null });
    await log("info", `created new supplier ${id}`, { name: vendorName, hp: normHp || null }, msgId);
    // New supplier created silently from the document — prompt the owner to fill
    // in ח.פ / contact details. Same type + payload shape as payments-ingest.
    await insertAlertOnce(supabase, log, msgId, {
      type:    "supplier_incomplete",
      title:   "ספק חדש - השלימי פרטים",
      message: `נוצר ספק חדש '${vendorName}' מתוך מסמך. השלימי ח.פ ופרטי קשר.`,
      payload: { supplierId: id, typedSupplierName: vendorName, gmailMessageId: msgId },
    });
    return id;
  };

  if (ctx.docType === "delivery_note") {
    // A thrown extraction error (transient API 429/500/timeout, or a parse
    // failure after retry) propagates to the caller's per-message handler, which
    // leaves the email UNLABELED so the next cron run retries — instead of
    // alerting + labeling and losing the document. (No clean "not a delivery
    // note" verdict exists here; the doc was already routed by subject/content.)
    const extracted = await extractDeliveryNote(ctx.doc);

    // ── A dateless "delivery note" from the mailbox: is it one at all? ──
    // Until 29.11 a note with no date could not be saved (NOT NULL), and that
    // failure was quietly doing a second job: marketing mail the classifier had
    // routed here — "חדש בג'מסלי!!! NBR105" with NBR105.pdf, a product sheet —
    // died at the insert instead of becoming a delivery. Now that a dateless note
    // IS saved (with the arrival day and an alert), that job is done on purpose:
    // the same ad check the invoice path has always run (quickInvoiceCheck),
    // here only for a note with no date, and BEFORE resolveSupplier, which can
    // open a supplier card. Never on a photo — a person chose to file that.
    // An explicit "this is marketing" drops it; an unsure answer keeps it.
    if (!ctx.captureMode && !isoDateOrNull(extracted.date) && !(await quickInvoiceCheck(ctx.doc))) {
      await log("info", "dateless delivery_note dropped — ad/marketing check said not a business document",
        { filename: ctx.doc.filename, vendor: extracted.vendor_name, noteNumber: extracted.note_number }, msgId);
      await insertAlertOnce(supabase, log, msgId, {
        type:    "invoice_no_valid_attachment",
        title:   "מייל ללא מסמך מזוהה",
        message: `הקובץ ${ctx.doc.filename} במייל "${ctx.subject}" זוהה כחומר שיווקי ולא נשמר כתעודת משלוח. ` +
                 `אם זו בכל זאת תעודה — אפשר להעלות אותה ידנית.`,
        payload: { gmailMessageId: msgId, subject: ctx.subject, from: ctx.from, messageLink: ctx.messageLink,
                   filename: ctx.doc.filename, droppedAs: "marketing" },
      });
      return true;
    }

    // ח.פ FIRST, name as the fallback — `resolveSupplier` has always supported that
    // order (spec/06-RULES.md §2b); what was missing was the number itself, because
    // the delivery-note prompt never asked for it, so every note linked by NAME alone.
    // Name matching is fragile across spelling and whitespace, and a wrong link here
    // attaches goods to the wrong supplier's balance.
    const supplierId = await resolveSupplier(extracted.vendor_name, extracted.hp);

    // Dedup: primary = gmail_message_id + note_number + supplier_id
    //        fallback = gmail_message_id + the file's content tag (no note_number)
    //
    // The fallback used to be gmail_message_id + supplier_id, which treated two
    // numberless notes from one supplier in ONE email as the same note and
    // silently dropped the second. The content tag (also in the Storage key, so
    // the two no longer overwrite each other's file) tells them apart and is the
    // same on a retry of the same file.
    const contentTag = await fileFingerprint(ctx.doc.bytes);
    let existingDN: { id: string } | null = null;
    if (supplierId && extracted.note_number) {
      const { data, error: dedupErr } = await supabase.from("delivery_notes").select("id")
        .eq("gmail_message_id", msgId).eq("note_number", extracted.note_number)
        .eq("supplier_id", supplierId).limit(1);
      // A failed dedup read is NOT "no duplicate": it filed a second row and a
      // second Drive copy. Throw — the email is retried, nothing is filed twice.
      if (dedupErr) throw new Error(`dedup check failed: ${dedupErr.message}`);
      existingDN = data?.[0] ?? null;
    } else if (!extracted.note_number) {
      const { data, error: dedupErr } = await supabase.from("delivery_notes").select("id")
        .eq("gmail_message_id", msgId)
        .like("storage_url", `%-${contentTag}-${msgId}.%`).limit(1);
      // A failed dedup read is NOT "no duplicate": it filed a second row and a
      // second Drive copy. Throw — the email is retried, nothing is filed twice.
      if (dedupErr) throw new Error(`dedup check failed: ${dedupErr.message}`);
      existingDN = data?.[0] ?? null;
      // No Storage key (upload failed, or a row from before the tag): same email,
      // no number, the same item list (review 01.12, small 4).
      const items = linesToText(extracted.line_items);
      if (!existingDN && items) {
        // The list is compared HERE, not in the query (second review, ח9): a long
        // Hebrew item list, percent-encoded into the URL, can pass the gateway's
        // limit — the check would fail, the email retry, and park a good note.
        // One email holds a handful of notes; reading them all is cheap.
        const { data: same, error: sameErr } = await supabase.from("delivery_notes").select("id, line_items")
          .eq("gmail_message_id", msgId).or("note_number.is.null,note_number.eq.");
        if (sameErr) throw new Error(`dedup check failed: ${sameErr.message}`);
        const hit = (same ?? []).find((r: { line_items: unknown }) =>
          (typeof r.line_items === "string" ? r.line_items : JSON.stringify(r.line_items ?? "")) === items
          || r.line_items === items);
        existingDN = hit ? { id: String((hit as { id: unknown }).id) } : null;
      }
    }
    if (existingDN) {
      await log("info",
        `skipped duplicate delivery_note: ${extracted.note_number || "(no number)"} for message ${msgId}`,
        { existingId: existingDN.id, filename: ctx.doc.filename }, msgId);
      return true; // already saved
    }

    // ── The SAME note, from a DIFFERENT email ────────────────────────────────
    //
    // Everything above this point keys on `gmail_message_id`, so it only ever
    // caught one message being processed twice. A supplier who resends the note,
    // a note that arrives once directly and once forwarded, the legacy N8N flow
    // running alongside this one during cutover — each produces a second message,
    // a new id, and a second row that looked new to every check we had.
    //
    // Two rows for one delivery is worse here than elsewhere, because each one
    // opens its OWN pipeline: one gets the invoice and closes, the other waits
    // forever for a document that is never coming and is indistinguishable from a
    // real delivery whose invoice is genuinely late.
    //
    // Invoices have had this check since the beginning — same shape, same alert,
    // same keep-and-mark. This is that rule reaching the table it missed.
    //
    // KEEP AND MARK, never skip. Which of the two rows is the real delivery is a
    // judgement about physical goods, and two deliveries from one supplier in a
    // week are ordinary. Dropping the second silently would lose a document,
    // which is the one outcome the owner has ruled out. She sees both and the
    // pipeline's "פירוק" removes whichever is wrong.
    let dnDuplicateOf: string | null = null;
    if (supplierId && extracted.note_number) {
      const { data: dupDN } = await supabase
        .from("delivery_notes").select("id")
        .eq("supplier_id", supplierId)
        .eq("note_number", extracted.note_number)
        .limit(1);
      if (dupDN && dupDN.length > 0) {
        dnDuplicateOf = String(dupDN[0].id);
        await log("warn", "duplicate delivery-note number for supplier",
          { existingId: dnDuplicateOf, noteNumber: extracted.note_number }, msgId);
        // The ALERT is raised after the insert, below — it has to name the row
        // that just arrived, because that is the one she decides about.
      }
    }

    // ── The employee is holding the note, and we already have it ─────────────
    //
    // "אם הסחורה מגיעה עם תעודת משלוח והעובדת מצלמת את התעודה והתעודה כבר קיימת
    //  אצל הספק הזה כי הגיע מהמייל — שזה לא יקלוט פעם שניה."
    //
    // The camera is a DIFFERENT situation from the mailbox and it earns a
    // different answer. Two emails carrying one note number can genuinely be two
    // deliveries, so that path keeps both rows and marks them for a person to
    // judge later. Here the person is ALREADY judging: she is standing in front
    // of the goods with the paper in her hand, asking the system a question and
    // waiting for the reply. The honest answer is "we have it" — not a second row
    // for someone to clean up afterwards.
    //
    // Nothing is filed: no row, no Storage upload, no alert. She is pointed at the
    // delivery that already exists, which is where the work actually is.
    if (ctx.captureMode && dnDuplicateOf !== null && !ctx.attachToNoteId) {
      await log("info", "capture: delivery note already on file — not filed again",
        { existingId: dnDuplicateOf, noteNumber: extracted.note_number }, msgId);
      return {
        existing: {
          deliveryNoteId: dnDuplicateOf,
          noteNumber:     extracted.note_number,
          supplierName:   extracted.vendor_name,
        },
      };
    }

    // The date, judged (../_shared/doc-date.ts). `date` is NOT NULL on this table,
    // and the insert below wrote `extracted.date || null`: a note with no readable
    // date was rejected whole — "null value in column date", eight times in
    // production on 5–7.10.2026, each a delivery that never reached the system.
    // Now: the arrival day stands in, and the alert below says so. A delivery note
    // has no approval gate (owner, 28.11), so a suspect date is alerted, not held.
    const dnJudged = judgeDocDate(extracted.date, { capture: ctx.captureMode });
    const dnDate   = dnJudged.date ?? filingDay(dnJudged, ctx.emailTs);
    const dateForPath = new Date(filingDay(dnJudged, ctx.emailTs));

    let storagePath = "";
    try {
      const storageKey = buildStorageKey(
        "delivery-note",
        supplierId,
        extracted.note_number || contentTag,
        msgId,
        pickExtension(ctx.doc.filename, ctx.doc.mimeType),
      );
      storagePath = await uploadToStorage(
        supabase, "delivery-notes", dateForPath,
        storageKey, ctx.doc.mimeType, ctx.doc.bytes,
      );
      await log("info", "delivery_note uploaded to Storage", { storagePath }, msgId);
    } catch (e) {
      await log("error", `Storage upload failed: ${e instanceof Error ? e.message : e}`,
        { filename: ctx.doc.filename }, msgId);
    }

    // A report-style delivery note put a barcode where the total belongs and
    // Postgres rejected the row (22003), which kept the whole email out. The
    // figure is dropped, the note is filed, and the alert below says which.
    const money = storableAmounts({
      amount:            extracted.amount,
      amount_before_vat: extracted.amount_before_vat,
      vat_amount:        extracted.vat_amount,
    });

    // ── Into a row a person chose ────────────────────────────────────────────
    //
    // Everything above ran exactly as it does for a new note — the extraction,
    // the supplier resolve, the duplicate look-up, the Storage upload — because
    // the document is the same document. Only the destination differs: this one
    // fills a row that is already in the chain instead of starting a second one.
    if (ctx.attachToNoteId) {
      const attachId = String(ctx.attachToNoteId);
      const { data: target, error: tErr } = await supabase.from("delivery_notes")
        .select("id, supplier_id, supplier_name, stage, intake_source, note_number, " +
                "date, amount, amount_before_vat, vat_amount, line_items, storage_url")
        .eq("id", attachId).maybeSingle();
      if (tErr || !target) {
        await log("error", `attach target missing: ${tErr?.message ?? attachId}`, {}, msgId);
        return false;
      }

      // Same rule the counter follows: a row that already holds a DOCUMENT keeps
      // what its document said and only gets its holes filled. A shell opened by
      // an order or an invoice holds placeholders — an empty number, a zero — and
      // the supplier's own note outranks every one of them.
      const targetHasDoc = ["email", "photo", "sheet"].includes(String(target.intake_source ?? ""))
        || !!target.storage_url;
      const canFill = (cur: unknown) =>
        !targetHasDoc || cur === null || cur === undefined || cur === "" || cur === 0;

      const patch: Record<string, unknown> = {};
      if (extracted.note_number && canFill(target.note_number)) patch.note_number = extracted.note_number;
      if (extracted.date        && canFill(target.date))        patch.date        = extracted.date;
      const lines = linesToText(extracted.line_items);
      if (lines && canFill(target.line_items)) patch.line_items = lines;
      for (const [k, v] of Object.entries(money.values)) {
        if (v !== null && v !== undefined && canFill((target as Record<string, unknown>)[k])) patch[k] = v;
      }
      // The document itself never displaces one already on the row.
      if (storagePath && !target.storage_url) patch.storage_url = storagePath;
      // The row now HOLDS a photographed document, so it says so — which is what
      // makes a later "no document" on it read as a loss instead of a fact.
      if (!targetHasDoc) patch.intake_source = "photo";

      // Waiting for goods is over the moment their note is on the row. Where it
      // goes next depends on what it already carries, read and not assumed.
      if (target.stage === "awaiting_goods") {
        const { data: links } = await supabase.from("delivery_note_invoices")
          .select("invoice_id").eq("delivery_note_id", attachId).limit(1);
        patch.stage = (links && links.length > 0) ? "in_ledger" : "awaiting_invoice";
      }

      const { error: updErr } = await supabase.from("delivery_notes")
        .update(patch).eq("id", attachId);
      if (updErr) {
        await log("error", `attach update failed: ${updErr.message}`, { attachId }, msgId);
        return false;
      }
      await log("info", "delivery note photographed into an existing row",
        { attachId, noteNumber: extracted.note_number, fields: Object.keys(patch) }, msgId);

      return {
        attached: {
          deliveryNoteId: attachId,
          noteNumber:     extracted.note_number ?? "",
          supplierName:   String(target.supplier_name ?? ""),
          // Both said, never silently swallowed: she is entitled to know that the
          // paper in her hand disagrees with the row she attached it to.
          duplicateOf:      dnDuplicateOf && dnDuplicateOf !== attachId ? dnDuplicateOf : undefined,
          supplierMismatch: supplierId && target.supplier_id && supplierId !== String(target.supplier_id)
            ? (extracted.vendor_name || "ספק אחר")
            : undefined,
        },
      };
    }

    // `.select("id")` is not decoration: an alert about a delivery has to be able
    // to OPEN that delivery, and until now the id was never captured, so every
    // delivery-note alert landed in the feed with nothing to click through to.
    const { data: insertedDN, error } = await supabase.from("delivery_notes").insert({
      supplier_id:       supplierId,
      supplier_name:     extracted.vendor_name,
      note_number:       extracted.note_number,
      date:              dnDate,
      ...money.values,
      line_items:        linesToText(extracted.line_items),
      is_duplicate:      dnDuplicateOf !== null,
      duplicate_of:      dnDuplicateOf,
      status:            "pending_match",
      invoice_id:        null,
      source_email:      ctx.from,
      received_at:       ctx.emailTs,
      drive_file_link:   null,
      storage_url:       storagePath || null,
      gmail_message_id:  msgId,
      email_subject:     ctx.subject,
      message_link:      ctx.messageLink,
      // Name the door. This column was never written here, so every ingested
      // delivery carried NULL and the screen guessed from the message id — which
      // is a synthetic `capture-…` on the camera path, so a document photographed
      // at the counter has been reading as "הגיע במייל" ever since capture
      // shipped. The two are not interchangeable: one is the supplier's own
      // filing, the other is a photograph an employee took and can retake.
      intake_source:     ctx.captureMode ? "photo" : "email",
    }).select("id").single();
    if (error) {
      await log("error", `delivery_note insert failed: ${error.message}`,
        { code: error.code, filename: ctx.doc.filename }, msgId);
      return false; // DB write failed — leave email for retry
    }
    // The duplicate alert, now that the new row has an id. It points at the NEW
    // note rather than at the one it repeats: the older row is already linked to
    // whatever it was linked to, and the arrival is what needs a decision.
    if (dnDuplicateOf !== null) {
      await insertAlertOnce(supabase, log, msgId, {
        type:    "delivery_note_duplicate",
        title:   "תעודת משלוח כפולה",
        message: `קיימת כבר תעודה מספר ${extracted.note_number} לספק זה. שתי השורות מוצגות — יש להשאיר את הנכונה ולפרק את השנייה.`,
        payload: {
          gmailMessageId: msgId, subject: ctx.subject, messageLink: ctx.messageLink,
          supplierId, noteNumber: extracted.note_number,
          deliveryNoteId:         insertedDN?.id ? String(insertedDN.id) : undefined,
          existingDeliveryNoteId: dnDuplicateOf,
        },
      }, ["noteNumber"]);
    }
    if (money.dropped.length > 0) {
      await log("warn", "delivery_note amount was not storable — filed without it",
        { dropped: money.dropped, filename: ctx.doc.filename }, msgId);
      await insertAlertOnce(supabase, log, msgId, {
        type:    "delivery_note_amount_unreadable",
        title:   "סכום לא נקרא בתעודת משלוח — דורש בדיקה",
        message: `התעודה נקלטה, אך הסכום שנקרא ממנה אינו סכום אפשרי והושאר ריק. ` +
                 `ספק: ${extracted.vendor_name || "—"}. קובץ: ${ctx.doc.filename}.`,
        payload: {
          gmailMessageId: msgId,
          supplierId,
          deliveryNoteId: insertedDN?.id ? String(insertedDN.id) : undefined,
          noteNumber: extracted.note_number,
          fields:     money.dropped,
          filename:   ctx.doc.filename,
          subject:    ctx.subject,
          messageLink: ctx.messageLink,
        },
      }, ["noteNumber"]);
    }
    if (dnJudged.suspect) {
      await log("warn", "delivery_note date missing or suspect — filed, alerting",
        { read: dnJudged.original, stored: dnDate, suspect: dnJudged.suspect }, msgId);
      await insertAlertOnce(supabase, log, msgId, {
        type:    "delivery_note_date_suspect",
        title:   dnJudged.suspect === "missing" ? "תעודת משלוח בלי תאריך — לבדיקה" : "תאריך חשוד בתעודת משלוח — לבדיקה",
        message: `${suspicionText(dnJudged)} ` +
                 (dnJudged.yearAdjusted ? "" : `התעודה נשמרה עם התאריך ${dnDate}${dnJudged.suspect === "missing" ? " (יום ההגעה)" : ""}. `) +
                 `ספק: ${extracted.vendor_name || "—"}. מספר: ${extracted.note_number || "—"}.`,
        payload: {
          gmailMessageId: msgId, supplierId,
          deliveryNoteId: insertedDN?.id ? String(insertedDN.id) : undefined,
          noteNumber: extracted.note_number, originalDate: dnJudged.original, storedDate: dnDate,
          dateSuspect: dnJudged.suspect, messageLink: ctx.messageLink,
        },
      }, ["noteNumber"]);
    }
    // No stored copy at all (delivery notes are not filed to Drive): the row's
    // "view document" opens nothing, and the email is the only copy.
    if (!storagePath) {
      await insertAlertOnce(supabase, log, msgId, {
        type:    "document_file_missing",
        title:   "מסמך נשמר בלי קובץ — לבדיקה",
        message: `תעודת משלוח ${extracted.note_number || ""} מ-${extracted.vendor_name || "ספק לא ידוע"} נקלטה, ` +
                 `אבל הקובץ לא נשמר באחסון. המייל המקורי הוא העותק היחיד.`,
        payload: { gmailMessageId: msgId, deliveryNoteId: insertedDN?.id ? String(insertedDN.id) : undefined, messageLink: ctx.messageLink },
      }, ["deliveryNoteId"]);
    }
    await log("info", "delivery_note ingested",
      { supplierId, noteNumber: extracted.note_number, filename: ctx.doc.filename }, msgId);

    // The reverse of the invoice side: a delivery whose ONE invoice is already on
    // file links to it now (same rules, `autoLinkDelivery`). Never for a
    // duplicate — the row it repeats already holds whatever it holds.
    if (insertedDN?.id && supplierId && dnDuplicateOf === null) {
      await autoLinkDelivery(supabase, log, msgId, supplierId, {
        noteId: String(insertedDN.id), date: dnDate,
      });
    }
    return true;

  } else {
    // statement — uploaded to Storage only; no Drive upload (Storage-only is by
    // design for non-invoice docs; the file is viewable via a signed URL in the UI).
    //
    // Every line this branch writes is tagged `[כרטסת]` + context.docType, so the
    // owner can tell on the לוגי מערכת screen which run a line belongs to.
    const slog = makeLogger(supabase, STATEMENT_LOG_TAG);

    // Same-email dedup. A statement row has no gmail_message_id column, but its
    // Storage key carries the message id and the file's content tag, so the path
    // identifies (this email, this file). Without this, a retry of an email whose
    // OTHER file failed filed the statement again — and a mismatching one raised a
    // second alert, keyed on the new row's id. Checked before the
    // extraction, so a retry spends no model call on a file already filed.
    const contentTag = await fileFingerprint(ctx.doc.bytes);
    const { data: sameFile, error: sameErr } = await supabase
      .from("vendor_statements").select("id")
      .like("storage_url", `%-${contentTag}-${msgId}.%`).limit(1);
    if (sameErr) {
      await slog("error", `statement dedup check failed: ${sameErr.message}`, { code: sameErr.code }, msgId);
      return false; // cannot rule out a duplicate — leave the email for retry
    }
    if (sameFile && sameFile.length > 0) {
      await slog("info", "statement already filed from this email — skipped",
        { existingId: sameFile[0].id, filename: ctx.doc.filename }, msgId);
      return true;
    }

    // Extraction failure must NEVER block the save — the statement file is valuable
    // on its own and the user can set the supplier during review — so the error is
    // swallowed and identification carries on WITHOUT the document's own fields
    // (the subject and the sender may still identify the supplier).
    //
    // It must, however, be LOUD: a failure here means `vendor_balance` is unknown,
    // and an unknown balance that is silently filed as 0 shows the owner a fake gap
    // the size of the whole ledger. So the row is saved with vendor_balance = NULL,
    // status `needs_review`, and a `statement_extract_failed` alert.
    const senderAddress = extractEmailAddress(ctx.from);
    let extracted: ExtractedStatement | null = null;
    let extractError: string | null = null;
    try {
      extracted = await extractStatement(ctx.doc, slog, msgId);
      await slog("info", "statement extracted", {
        vendor: extracted.vendor_name, hp: extracted.hp || null,
        closingBalance: extracted.closing_balance, period: extracted.period || null,
      }, msgId);
    } catch (e) {
      extractError = e instanceof Error ? e.message : String(e);
      await slog("error",
        `פענוח הכרטסת נכשל — היתרה לפי הספק אינה ידועה: ${extractError}`,
        { filename: ctx.doc.filename, subject: ctx.subject }, msgId);
    }

    const { supplierId, method: matchMethod } = await resolveStatementSupplier(
      supabase, slog, msgId, suppliers, {
        hp:            extracted?.hp ?? "",
        vendorName:    extracted?.vendor_name ?? "",
        customerName:  extracted?.customer_name ?? "",
          subject:       ctx.subject ?? "",
        senderAddress,
        ingestMailbox: ctx.token ? await getIngestMailbox(ctx.token, slog, msgId) : null,
      },
    );

    let storagePath = "";
    try {
      const storageKey = buildStorageKey(
        "statement", supplierId, contentTag, msgId,
        pickExtension(ctx.doc.filename, ctx.doc.mimeType),
      );
      storagePath = await uploadToStorage(
        supabase, "statements", new Date(ctx.emailTs),
        storageKey, ctx.doc.mimeType, ctx.doc.bytes,
      );
      await slog("info", "statement uploaded to Storage", { storagePath }, msgId);
    } catch (e) {
      await slog("error", `Storage upload failed: ${e instanceof Error ? e.message : e}`,
        { filename: ctx.doc.filename }, msgId);
    }

    // vendor_statements schema has no email_subject / message_link /
    // gmail_message_id / received_at columns — only supplier_id, status,
    // storage_url, drive_file_link, email_sender, match_method, and `month`
    // (NOT NULL, no default).
    //
    // `month` is a text column rendered as-is in the UI. It now takes the
    // statement's OWN period when the document states one, and only falls back to
    // the email-received month when it doesn't — a כרטסת for June routinely arrives
    // in July, and the old fallback filed every one of them under the wrong month.
    const statementMonth = extracted?.period || ctx.emailTs.slice(0, 7);
    // `vendor_balance` is NULLABLE as of migration 20260818000000, and an unknown
    // closing balance is written as NULL — never coerced to 0. The screen renders
    // `—` for null (comparableRow in StatementReconciliation.tsx) instead of
    // inventing a ₪0 vendor balance and a gap the size of the whole ledger.
    const vendorBalance = extracted?.closing_balance ?? null;

    // ── Record our figure beside theirs (01-PRD §7) ──────────────────────────
    // NO verdict and NO alert (owner, 28.11.2026): the statement is checked by
    // hand. What is kept is the closing balance and the period read off the
    // document, plus our ledger figure on the filing day as a record. Every
    // statement is filed `needs_review` — shown as "חדש" until she checks it.
    let ourBalance: number | null = null;
    let diff:       number | null = null;
    const status = "needs_review";
    let paymentArrangement = false;
    if (supplierId && vendorBalance !== null) {
      const ledger = await computeStatementLedger(supabase, slog, msgId, supplierId);
      if (ledger) {
        ourBalance         = ledger.ourBalance;
        diff               = statementDiff(ourBalance, vendorBalance);
        paymentArrangement = ledger.paymentArrangement;
      }
    }

    const { data: inserted, error } = await supabase.from("vendor_statements").insert({
      supplier_id:     supplierId,
      status,
      storage_url:     storagePath || null,
      drive_file_link: null,
      month:           statementMonth,
      // NULL, never 0, when the balance is unknown — see the comment on vendorBalance.
      vendor_balance:  vendorBalance,
      // A RECORD OF THE FILING DATE ONLY. spec/06-RULES.md §9: this column is never
      // read back for display — every screen recomputes the balance live from the
      // same engine — so writing it here can never put a stale figure on screen.
      our_balance:     ourBalance ?? 0,
      diff:            diff ?? 0,
      email_sender:    ctx.from || null,
      match_method:    matchMethod,
    }).select("id").single();
    if (error || !inserted) {
      // Only log/alert FAILURE on a real error — never log "recorded" for a row
      // that didn't persist.
      await slog("error", `vendor_statements insert failed: ${error?.message}`, { code: error?.code }, msgId);
      await insertAlertOnce(supabase, slog, msgId, {
        type:    "statement_save_failed",
        title:   "שמירת כרטסת נכשלה",
        message: `לא ניתן היה לשמור כרטסת מהמייל "${ctx.subject}". יש לבדוק ידנית.`,
        payload: { gmailMessageId: msgId, subject: ctx.subject, messageLink: ctx.messageLink, filename: ctx.doc.filename, error: error?.message, storagePath: storagePath || null },
      });
      return false; // DB write failed — leave email for retry
    }

    const statementId = String(inserted.id);

    // The row saved, but WITHOUT the one number the whole reconciliation turns on.
    // Raised only after a successful insert (a failed insert has its own alert and
    // requeues the email). A click opens the STATEMENT: its page shows the document
    // next to the field where the balance is typed.
    if (extractError) {
      await insertAlertOnce(supabase, slog, msgId, {
        type:    "statement_extract_failed",
        title:   "פענוח כרטסת נכשל — היתרה לא נקראה",
        message: `לא הצלחנו לקרוא את יתרת הסגירה מהכרטסת שהגיעה במייל "${ctx.subject}". ` +
                 `הכרטסת נשמרה ללא יתרה לפי הספק ואינה מושווית — יש לפתוח את המסמך ולהזין את היתרה ידנית.`,
        payload: {
          gmailMessageId: msgId,
          subject:        ctx.subject,
          statementId,                          // routing key — opens the statement itself
          senderEmail:    ctx.from || null,
          messageLink:    ctx.messageLink,
          filename:       ctx.doc.filename,
          storagePath:    storagePath || null,
          month:          statementMonth,
          matchMethod,
          error:          extractError.slice(0, 300),
        },
      });
    }

    await slog("info", "statement recorded", {
      statementId, storagePath, month: statementMonth, supplierId, matchMethod,
      vendorBalance, ourBalance, diff, status, paymentArrangement,
      extractFailed: !!extractError,
    }, msgId);
    return true;
  }
}

// ─── Handwritten goods sheet ────────────────────────────────────────────────
//
// The owner's decision (spec/STATUS.md): NOT free text — a fixed two-column form
// the employees fill by hand, item and quantity, and nothing else.
//
// What this does NOT extract, and why it matters:
//
//   supplier — the photo is taken from inside a supplier's card, so the caller
//              already knows. Reading it off the page would be a second, worse
//              answer competing with a certain one.
//   date     — stamped at capture.
//   amounts  — the sheet carries no prices. The figure comes from the invoice,
//              once, as it always has.
//
// That removes both of the things that actually break ingest — the supplier
// matching chain and amount extraction — from this path entirely. What is left is
// reading a table, which is the part a model is good at.
//
// Low confidence is REPORTED, never dropped. A line the model is unsure of comes
// back marked so a person can fix it; guessing silently would put invented goods
// into a delivery, and a missing line someone can see beats a wrong line nobody
// can.

interface HandwrittenLine {
  item:     string;
  /** דגם / מק״ט, as written in the sheet's optional fourth column. '' when the
   *  line carries none, which is most of them. */
  sku:      string;
  quantity: string;
  /**
   * Cost price, as written — empty when the sheet carries none.
   *
   * Safe to record because `delivery_notes.amount` never reaches the ledger:
   * buildLedger reads invoices and payments only. What a price on the note buys
   * is the COMPARISON at approval — goods against bill — which is the whole job
   * that screen exists for.
   */
  price:    string;
  /** The model's own doubt about THIS line, surfaced for review. */
  uncertain: boolean;
}

async function extractHandwrittenSheet(
  doc: { mimeType: string; bytes: Uint8Array },
): Promise<HandwrittenLine[]> {
  const shape = '{"lines":[{"item":"","sku":"","quantity":"","price":"","uncertain":false}]}';
  // Written for the PRINTED template, but deliberately tolerant of what actually
  // reaches a counter: a table drawn by hand on a blank page, or a note that just
  // lists what came in. The form gives the best reading, but a scrap of paper must
  // not lose a delivery — that is the same rule as "never park a document nobody
  // can see". Anything ambiguous comes back marked rather than dropped.
  const prompt =
    "בתמונה רשימת סחורה שנכתבה בכתב יד. היא יכולה להיות טופס מודפס שמולא, " +
    "טבלה שסורטטה ביד על דף חלק, או פתק חופשי שרשומים בו פריטים.\n" +
    "חלץ את הפריטים והכמויות שנכתבו ביד וחזור ב-JSON בלבד:\n" + shape + "\n" +
    "כללים:\n" +
    "• שורות ריקות — לדלג עליהן לגמרי.\n" +
    "• אל תמציא פריטים שאינם כתובים, ואל תשלים רשימה.\n" +
    "• quantity כמחרוזת בדיוק כפי שנכתבה (גם '2 ארגזים' או '1.5').\n" +
    "• sku = דגם או מק\"ט, אם נכתב בעמודה שלו או ליד הפריט. בדיוק כפי שנכתב, " +
    "כולל אותיות ומקפים. אין? sku ריק — זו עמודה לא חובה ורוב השורות בלעדיה, " +
    "ולא להמציא מספר ולא לקחת את הכמות או את המחיר במקומו.\n" +
    "• price = מחיר ליחידה בלבד, אם נכתב. מספרים בלבד, בלי ₪ ובלי פסיקים.\n" +
    "• אם על הדף יש גם עמודת סה\"כ — להתעלם ממנה ולקחת את מחיר היחידה. " +
    "המערכת מחשבת את הסה\"כ בעצמה, וסה\"כ שנקרא בטעות כמחיר יחידה מכפיל כל שורה.\n" +
    "• אין מחיר? price ריק — לא להשלים ולא לחשב.\n" +
    "• אין כמות ליד הפריט? quantity ריק — לא להשלים ולא לנחש 1.\n" +
    "• פתק חופשי: כל פריט בשורה נפרדת, גם אם נכתבו כמה בשורה אחת " +
    "(למשל '2 חלב, 1 קוטג׳' → שתי שורות).\n" +
    "• uncertain=true לכל שורה שהכתב בה אינו ברור — עדיף לסמן מאשר לנחש.\n" +
    "• להתעלם מכותרות, מלוגו ומכל טקסט מודפס — רק כתב היד.";

  const raw = await anthropicMessage(
    ANTHROPIC_MODEL_EXTRACTOR,
    [{ role: "user", content: [buildDocumentBlock(doc.mimeType, doc.bytes), { type: "text", text: prompt }] }],
    EXTRACTION_MAX_TOKENS,
  );
  let parsed = parseJsonRobust(raw);
  if (parsed === null) {
    const retry = await anthropicMessage(
      ANTHROPIC_MODEL_EXTRACTOR,
      [{ role: "user", content: [
        buildDocumentBlock(doc.mimeType, doc.bytes),
        { type: "text", text: "ענה ב-JSON בלבד ללא markdown וללא הסבר:\n" + shape },
      ] }],
      EXTRACTION_MAX_TOKENS,
    );
    parsed = parseJsonRobust(retry);
    if (parsed === null) {
      throw new Error(`extractHandwrittenSheet failed after retry. Raw: ${raw.slice(0, 400)}`);
    }
  }
  const rows = (parsed as { lines?: unknown[] }).lines ?? [];
  return rows
    .map(r => {
      const o = r as Record<string, unknown>;
      return {
        item:      String(o.item ?? "").trim(),
        sku:       String(o.sku ?? "").trim(),
        quantity:  String(o.quantity ?? "").trim(),
        price:     String(o.price ?? "").trim(),
        uncertain: o.uncertain === true,
      };
    })
    // An empty item is a blank row the model reported anyway; there is nothing to
    // review and nothing to correct, so it is noise rather than a finding.
    .filter(l => l.item.length > 0);
}

// ─── Camera capture (shares the email IMAGE pipeline) ───────────────────────
//
// A document photographed in the app reaches the SAME per-document logic as an
// email image: handleInvoiceFile / handleNonInvoice. The only difference is the
// image arrives as base64 over HTTP instead of from Gmail, and the user picks the
// doc type explicitly — so we skip Gmail fetch, the Stage-1 logo/size gate, the
// Stage-2 type classifier, and the invoice-only ad gate (quickInvoiceCheck). The
// AI extraction, Drive upload, Storage upload, dedup, DB insert and alerts all run
// unchanged because they ARE the same functions.

type CaptureDocType = "invoice" | "delivery_note" | "return_doc" | "statement";

interface CaptureRequest {
  source:      "camera";
  docType:     CaptureDocType;
  filename?:   string;
  mimeType?:   string;
  imageBase64: string;     // raw base64 or a full data: URL
  capturedBy?: string;     // employee/manager email, for audit + the `from` field
  /** Attach to THIS delivery row instead of opening one. Sent only from the
   *  delivery page, where a person is looking at the row she means. */
  deliveryNoteId?: string;
}

const MAX_CAPTURE_BYTES = 15 * 1024 * 1024; // 15MB guard — phone photos are ~1-5MB

// Standard (non-url-safe) base64 → bytes; tolerates a leading data: URL prefix.
function captureBase64ToBytes(b64: string): Uint8Array {
  const comma = b64.indexOf(",");
  const raw   = b64.startsWith("data:") && comma !== -1 ? b64.slice(comma + 1) : b64;
  const bin   = atob(raw.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const CAPTURE_TYPE_LABEL: Record<CaptureDocType, string> = {
  invoice:       "חשבונית",
  delivery_note: "תעודת משלוח",
  return_doc:    "חזרה/זיכוי",
  statement:     "כרטסת",
};

// The short code she can read out to the developer. It is the first block of the
// captureId, which every log line of this upload already carries as message_id —
// so the לוגי מערכת search box finds the whole trail by typing these 8 characters.
function captureCode(captureId: string): string {
  return captureId.replace(/^capture-/, "").slice(0, 8).toUpperCase();
}

// One sentence she can act on, chosen by what actually failed. The raw message
// still goes back as `details` (and into system_logs) for the developer.
function captureErrorText(msg: string, docType: CaptureDocType): string {
  if (/TRUNCATED|max_tokens/i.test(msg)) {
    return docType === "statement"
      ? "המסמך ארוך מדי לפענוח. נסי לשלוח עמוד אחד בכל פעם."
      : "המסמך ארוך מדי לפענוח כמסמך בודד — אם זו כרטסת, בחרי \"כרטסת\" ונסי שוב.";
  }
  if (/Anthropic API (429|5\d\d)|overloaded/i.test(msg)) return "שירות הפענוח עמוס כרגע. נסי שוב בעוד דקה.";
  if (/Anthropic API 4\d\d/i.test(msg)) return "לא ניתן היה לקרוא את הקובץ — ייתכן שהוא גדול מדי או פגום.";
  if (/token exchange|drive upload|storage upload/i.test(msg)) return "הקובץ פוענח, אבל שמירתו נכשלה. נסי שוב.";
  return "הקליטה נכשלה.";
}

/**
 * Read a handwritten goods sheet and RETURN what it read. Saves nothing.
 *
 * Deliberately not an ingest: handwriting is the one input where the machine is
 * least certain and the person standing there is most certain. So the model
 * proposes, the screen shows the lines beside the photo, and the employee confirms
 * — the same "suggest, never attach" rule the invoice matching follows (§6.f).
 *
 * The delivery row is then created through the ordinary POST /delivery-notes, so
 * a sheet-captured delivery is the same record as a typed one and needs no special
 * case anywhere downstream.
 */
async function handleHandwrittenSheet(
  supabase: SupabaseClient, body: CaptureRequest,
): Promise<Response> {
  const log = makeLogger(supabase);
  if (!body.imageBase64 || typeof body.imageBase64 !== "string") {
    return json({ error: "imageBase64 is required" }, 400);
  }
  let bytes: Uint8Array;
  try { bytes = captureBase64ToBytes(body.imageBase64); }
  catch { return json({ error: "imageBase64 is not valid base64" }, 400); }
  if (bytes.length === 0)                 return json({ error: "image is empty" }, 400);
  if (bytes.length > MAX_CAPTURE_BYTES)   return json({ error: "image is too large" }, 413);

  const mimeType = body.mimeType && body.mimeType.startsWith("image/")
    ? body.mimeType : "image/jpeg";

  try {
    const lines = await extractHandwrittenSheet({ mimeType, bytes });

    // ── Keep the page ────────────────────────────────────────────────────────
    //
    // The photo was read and thrown away. Every other intake path keeps its
    // source — email ingest uploads to Storage, camera capture goes through
    // handleNonInvoice which uploads — and this one, the LEAST certain of them,
    // kept nothing. If the reading was wrong there was nothing to check it
    // against; in a disagreement with a supplier there was no document at all.
    //
    // Uploaded before the answer is returned, and its path handed back so the
    // delivery the screen then creates can carry it. A failure here does not
    // fail the read: the lines are already extracted, and losing the reading
    // because the filing failed would be the larger loss.
    let storagePath: string | null = null;
    try {
      const ext = mimeType.includes("png") ? "png" : "jpg";
      storagePath = await uploadToStorage(
        supabase, "delivery-notes", new Date(),
        `handwritten-${Date.now()}.${ext}`, mimeType, bytes,
      );
    } catch (e) {
      await log("warn", `handwritten sheet stored read but file upload failed: ${
        e instanceof Error ? e.message : String(e)}`, { capturedBy: body.capturedBy ?? null });
    }

    await log("info", "handwritten sheet read", {
      lines: lines.length,
      uncertain: lines.filter(l => l.uncertain).length,
      stored: !!storagePath,
      capturedBy: body.capturedBy ?? null,
    });
    return json({ success: true, lines, storageUrl: storagePath });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log("error", `handwritten sheet failed: ${msg}`, { capturedBy: body.capturedBy ?? null });
    // No alert and no parked row: nothing was filed, the employee is standing
    // there, and the honest answer is "try again" rather than a task for later.
    return json({ error: "לא הצלחתי לקרוא את הדף. נסי לצלם שוב, ישר ובאור טוב." }, 422);
  }
}

/**
 * Is the caller an employee? Only to decide whether an amount may go back in a
 * capture reply: employees never see invoice figures (invoices_v masks them),
 * and this function runs on the service key, past the mask. Fails CLOSED —
 * anything unreadable counts as an employee.
 */
async function callerIsEmployee(req: Request, supabase: SupabaseClient): Promise<boolean> {
  if (req.headers.get("x-hadas-key")) return false;
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return true;
  try {
    const { data: { user } } = await supabase.auth.getUser(auth.slice(7));
    if (!user?.email) return true;
    const { data } = await supabase.from("allowed_users").select("role").eq("email", user.email).maybeSingle();
    return !data || data.role === "employee";
  } catch {
    return true;
  }
}

async function handleCapture(supabase: SupabaseClient, body: CaptureRequest, employee = true): Promise<Response> {
  const log = makeLogger(supabase);

  // ── Validate ──
  const docType = body.docType;
  if (docType !== "invoice" && docType !== "delivery_note" && docType !== "return_doc" && docType !== "statement") {
    return json({ error: `invalid docType: ${String(docType)}` }, 400);
  }
  if (!body.imageBase64 || typeof body.imageBase64 !== "string") {
    return json({ error: "imageBase64 is required" }, 400);
  }
  let bytes: Uint8Array;
  try {
    bytes = captureBase64ToBytes(body.imageBase64);
  } catch {
    return json({ error: "imageBase64 is not valid base64" }, 400);
  }
  if (bytes.length === 0)               return json({ error: "image is empty" }, 400);
  if (bytes.length > MAX_CAPTURE_BYTES) return json({ error: "image too large (max 15MB)" }, 400);

  // Authoritative type from the bytes' magic numbers (same rule the email path
  // uses) — a wrong declared type would 400 the Anthropic call. PDFs must be sent
  // as a document block, not an image block: resolve them to application/pdf here
  // so buildDocumentBlock takes the document branch.
  const isPdf = sniffFileType(bytes) === "pdf";
  const mimeType = isPdf
    ? "application/pdf"
    : (sniffImageMediaType(bytes) ?? (body.mimeType?.startsWith("image/") ? body.mimeType : "image/jpeg"));
  if (mimeType !== "application/pdf" && !mimeType.startsWith("image/")) {
    return json({ error: "capture must be an image (jpeg/png) or a PDF" }, 400);
  }
  const filename = body.filename
    || `capture.${isPdf ? "pdf" : mimeType === "image/png" ? "png" : "jpg"}`;

  // ── Synthesize the Gmail-shaped context the shared functions expect ──
  const captureId   = "capture-" + crypto.randomUUID(); // plays the role of msgId
  const nowIso      = new Date().toISOString();
  const from        = body.capturedBy || "צילום מהאפליקציה";
  const subject     = `צילום ידני — ${CAPTURE_TYPE_LABEL[docType]}`;
  const managerEmail = Deno.env.get("GMAIL_USER_EMAIL") ?? "";
  const approvalThreshold = await loadApprovalThreshold(supabase, log);

  await log("info", "capture received", { docType, filename, bytes: bytes.length, from }, captureId);

  // Google token (for Drive — generic OAuth, not Gmail-specific) + reference data.
  // A refused token used to escape as a generic 500, and the person holding the
  // paper read "קליטה נכשלה" with no idea that nothing she could do would help.
  let token: string;
  try {
    token = await getGoogleAccessToken();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log("error", `capture: Google token refused: ${msg}`, { docType }, captureId);
    if (isGoogleAuthError(msg)) await jobFailed(supabase, "invoices-ingest", msg, { raiseFailing: false });
    return json({
      ok: false, outcome: "error", docType, captureId, code: captureCode(captureId),
      error: isGoogleAuthError(msg)
        ? "החיבור לחשבון הגוגל של המערכת נותק, ולכן אי אפשר לשמור את הצילום עכשיו. המנהלת קיבלה התראה — נסי שוב אחרי שהחיבור יחודש."
        : "השירות של גוגל לא זמין כרגע. נסי שוב בעוד כמה דקות.",
      details: msg,
    }, 503);
  }
  // Every supplier, paged, and a failed read STOPS the run (loadAllSuppliers).
  const supplierRows = await loadAllSuppliers(supabase);
  const suppliers: SupplierRow[] = supplierRows ?? [];
  const { data: catRows } = await supabase.from("categories").select("name");
  const categoryNames: string[] = (catRows ?? []).map((r: { name: string }) => r.name);

  const result: IngestResult = { processed: 0, alerts: 0, skipped: 0, errors: [], ts: nowIso };
  const doc = { mimeType, filename, bytes };
  // Set when she picked "חשבונית" and the paper is a תעודת משלוח: it is filed as
  // what it is, and every reply below says so.
  let filedAs: "delivery_note" | undefined;

  try {
    // A photographed credit note (חזרה/זיכוי) is filed EXACTLY like an emailed
    // one (25.11.2026): a negative invoice through handleInvoiceFile — amounts
    // forced negative, dedup by number (the camera answers "exists"), Drive +
    // Storage — and then autoLinkCreditToReturn decides its return by the same
    // three outcomes. It used to close the latest open return with no amount
    // check; that branch is gone.
    if (docType === "invoice" || docType === "return_doc") {
      const isCreditNote = docType === "return_doc";
      const file: UsableFile = {
        attachmentId: captureId, filename, mimeType, bytes, format: isPdf ? "pdf" : "image", size: bytes.length,
      };
      const ctx: InvoiceFileCtx = {
        token, msgId: captureId, subject, from, emailTs: nowIso,
        messageLink: "", labelIds: [], partialRefundLabelId: null,
        managerEmail, approvalThreshold, suppliers, categoryNames, isCreditNote,
        labelSource: CAPTURE_LABEL_SOURCE,
        captureMode: true,
      };
      let outcome = await handleInvoiceFile(supabase, log, file, ctx, result);
      // A photo has a fresh id, so no earlier run can have filed it: "skipped"
      // here means it was NOT saved, and she must not be told that it was.
      if (outcome === "skipped") outcome = "error";
      // Already on file: nothing was written, and the reply names the invoice she
      // should be looking at. `ok: true` on purpose — from where she is standing
      // this is a success, not a failure to file. Same contract the delivery path
      // returns for the same situation.
      if (typeof outcome === "object" && outcome.existing) {
        return json({
          ok: true, outcome: "exists", docType, captureId, ...outcome.existing,
          amount: employee ? undefined : outcome.existing.amount,
        });
      }
      if (outcome === "delivery_note") filedAs = "delivery_note";
      else {
      await log("info", "capture invoice complete", { outcome, isCreditNote }, captureId);
      return json({
        ok:       outcome !== "error",
        outcome,                       // created | alerted | skipped | error
        docType,
        captureId,
        code:     captureCode(captureId),
        errors:   result.errors,
        ...(outcome === "error" ? { error: "הקליטה נכשלה.", details: result.errors.join(" · ") } : {}),
      });
      }
    }

    // delivery_note / statement — same handler the email path uses.
    const attachToNoteId = typeof body.deliveryNoteId === "string" && body.deliveryNoteId
      ? body.deliveryNoteId : undefined;
    const ok = await handleNonInvoice(supabase, log, captureId, suppliers, {
      // Past the branch above, an invoice/return_doc is here only as `filedAs`.
      docType: filedAs ?? (docType as "delivery_note" | "statement"),
      subject, from, emailTs: nowIso, messageLink: "", doc,
      captureMode: true, attachToNoteId,
    });
    // Already on file: nothing was written, and the reply names the row she
    // should be looking at instead. `ok: true` on purpose — from where she is
    // standing this is a success, not a failure to file.
    if (typeof ok === "object" && ok.existing) {
      return json({
        ok: true, outcome: "exists", docType, filedAs, captureId, ...ok.existing,
      });
    }
    // Filed INTO the row she was standing on. Same success, different sentence —
    // and it carries the two things she needs to be told rather than discover:
    // that another row already had this number, or that the paper names a
    // different supplier than the row it just joined.
    if (typeof ok === "object" && ok.attached) {
      return json({
        ok: true, outcome: "attached", docType, filedAs, captureId, ...ok.attached,
      });
    }
    await log("info", "capture non-invoice complete", { docType, filedAs, ok }, captureId);
    return json({
      ok: ok === true, outcome: ok === true ? "created" : "error", docType, filedAs, captureId,
      code: captureCode(captureId),
      ...(ok === true ? {} : { error: "הקליטה נכשלה." }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await log("error", `capture failed: ${msg}`, { docType }, captureId);
    return json({
      ok: false, outcome: "error", docType, captureId,
      code: captureCode(captureId),
      error: captureErrorText(msg, docType),
      details: msg,
    }, 500);
  }
}

// ─── Entry ─────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("HADAS_SERVICE_KEY") ?? "";
  const supabase    = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  // Drain the request body BEFORE auth. The camera path uploads a multi-MB
  // base64 image; running the JWT auth round-trips (getUser/allowed_users)
  // before the body is read stalls the upload and hangs the request. Read
  // first, THEN authorize — auth still runs and still rejects before any
  // document is processed or written (handleCapture is downstream of the check).
  let body: unknown = null;
  if (req.method === "POST") {
    try { body = await req.json(); } catch { body = null; }
  }

  if (!(await isAuthorized(req, supabase))) return json({ error: "Unauthorized" }, 401);

  // Camera-capture path: a POST with { source: "camera", ... }. Anything else
  // (the cron tick / manual trigger) falls through to the Gmail pull below.
  if (body && typeof body === "object" && (body as { source?: string }).source === "camera") {
    try {
      const isEmp = await callerIsEmployee(req, supabase);
      return await ownScope.run({ transient: false }, () => handleCapture(supabase, body as CaptureRequest, isEmp));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try { await makeLogger(supabase)("error", `capture handler aborted: ${msg}`); } catch { /* self-guards */ }
      return json({ ok: false, error: msg }, 500);
    }
  }

  // Handwritten goods sheet: a POST with { source: "handwritten" }. Reads and
  // RETURNS; nothing is filed. The employee confirms what it read and the row is
  // then created through the ordinary delivery-note route.
  if (body && typeof body === "object" && (body as { source?: string }).source === "handwritten") {
    try {
      return await ownScope.run({ transient: false }, () => handleHandwrittenSheet(supabase, body as CaptureRequest));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try { await makeLogger(supabase)("error", `handwritten handler aborted: ${msg}`); } catch { /* self-guards */ }
      return json({ ok: false, error: msg }, 500);
    }
  }

  // Recovery path: a POST with { source: "requeue" }. Re-runs the emails parked
  // behind the "פענוח נכשל" label over a wider window than the routine tick uses.
  // Bounded to REQUEUE_MAX_MESSAGES per call and idempotent — anything that
  // succeeds gets the processed label and drops out, so calling again continues
  // with the next batch.
  const source = body && typeof body === "object"
    ? (body as { source?: string }).source : undefined;
  const days   = Number((body as { days?: number } | null)?.days) || undefined;

  // Everything below — a sync, requeue, sweep, reparse — is the manager's or
  // the cron's (review 01.12, small 8). An employee's door into this function is
  // the camera and the handwritten sheet above; `reparse` rewrites the amounts of
  // existing delivery notes, and none of these is hers to start.
  if (await callerIsEmployee(req, supabase)) {
    return json({ error: "Forbidden — this action is the manager's" }, 403);
  }

  try {
    const result = source === "requeue"
      ? await ingestInvoices(supabase, {
          requeueFailed:       true,
          requeueLookbackDays: days,
        })
      // POST { source: "sweep", days: N } — the ROUTINE queue over a wider
      // window. For emails that failed, lost nothing but their place in the
      // 14-day window, and never earned the FAILED label the requeue looks for.
      : source === "sweep"
      ? await ingestInvoices(supabase, { lookbackDays: days ?? 120 })
      // POST { source: "reparse", limit: N } — the one-time re-analysis of
      // delivery notes ALREADY IN THE DATABASE. It reads no email at all. Capped
      // at 20 per call because each row is a model call against a scan and the
      // function has a wall clock; `remaining` in the reply says whether to run
      // it again.
      : source === "reparse"
      ? await reparseDeliveryNotes(
          supabase, makeLogger(supabase),
          Math.min(20, Math.max(1, Number((body as { limit?: number } | null)?.limit) || 8)),
        )
      : await ingestInvoices(supabase);
    // The run came back: the job is healthy (streak reset, its open
    // job_failing / google_auth_failed alerts resolved). See _shared/job-health.ts.
    if (source !== "reparse") await jobOk(supabase, "invoices-ingest");
    return json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Record top-level failures in system_logs too — the per-message catch only
    // covers errors inside the loop, not setup failures (Gmail token, etc.).
    try {
      await makeLogger(supabase)("error", `ingest run aborted: ${msg}`);
    } catch { /* logger self-guards; nothing more we can do */ }
    // …and in job_health: six aborts in a row (half an hour) raise ONE alert;
    // Google refusing the token raises one at once.
    await jobFailed(supabase, "invoices-ingest", msg, { threshold: 6 });
    return json({ error: msg }, 500);
  }
});
