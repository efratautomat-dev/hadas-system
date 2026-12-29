import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { jobOk, jobFailed } from "../_shared/job-health.ts";

// ─── CORS ──────────────────────────────────────────────────────────────────────

const CORS = {
  "Access-Control-Allow-Origin": "*",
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

// ─── Auth ──────────────────────────────────────────────────────────────────────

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
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) return false;
    const { data } = await supabase
      .from("allowed_users")
      .select("email")
      .eq("email", user.email)
      .maybeSingle();
    return !!data;
  }

  return false;
}

// ─── Retry cap ─────────────────────────────────────────────────────────────────
//
// An email that fails used to be left unlabelled "to retry next run" with no
// count, so it was retried forever. In production one empty Gmail DRAFT of the
// payment template failed to parse every five minutes ~70,000 times. Now: count
// attempts in `ingest_failures` (the table invoices-ingest already uses for the
// same purpose), and on the MAX_PAYMENT_ATTEMPTS-th failure park the email behind
// FAILED_LABEL_NAME, raise one alert, and stop. Removing the label re-queues it.
//
// The counter key is prefixed: both functions read the same mailbox, and an
// unprefixed id could share a row with an invoices-ingest counter.
const MAX_PAYMENT_ATTEMPTS = 3;
const PROCESSED_LABEL_NAME = "תשלומים שנקלטו";
const FAILED_LABEL_NAME    = "תשלומים שנכשלו";
const failureKey = (msgId: string) => `payments:${msgId}`;

// ─── Logger (writes to system_logs + console) ──────────────────────────────────

type LogLevel = "debug" | "info" | "warn" | "error";

function makeLogger(supabase: SupabaseClient) {
  return async function log(
    level: LogLevel,
    message: string,
    context?: Record<string, unknown>,
    messageId?: string,
  ) {
    const line = `[${level}] ${messageId ? `(${messageId}) ` : ""}${message}`;
    let contextStr: string;
    try { contextStr = context ? JSON.stringify(context) : ""; }
    catch { contextStr = "[unserializable context]"; }
    console.log(line, contextStr);
    // `debug` goes to the function's own log (Supabase dashboard) and NEVER to
    // system_logs. On a five-minute cron the debug lines were five of the ~8 rows
    // every run wrote, and with one email stuck in a retry loop that grew the
    // table to 203 MB of a 500 MB free-tier database (production, 29.11.2026).
    if (level === "debug") return;
    try {
      // supabase-js v2 returns { data, error } — a DB error does NOT throw,
      // so the error must be inspected explicitly or the write fails silently.
      const { error } = await supabase.from("system_logs").insert({
        source:     "payments-ingest",
        level,
        message,
        context:    context ?? null,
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

// ─── Gmail OAuth ───────────────────────────────────────────────────────────────

async function getGmailAccessToken(): Promise<string> {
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
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Gmail token exchange failed: ${resp.status} ${text}`);
  }
  const data = await resp.json() as { access_token?: string; error?: string };
  if (!data.access_token) {
    throw new Error(`No access_token in response: ${data.error ?? "unknown"}`);
  }
  return data.access_token;
}

// ─── Gmail API helpers ─────────────────────────────────────────────────────────

interface GmailPart {
  mimeType: string;
  body: { data?: string };
  parts?: GmailPart[];
}

interface GmailMessage {
  id: string;
  threadId?: string;
  internalDate: string; // ms-since-epoch as string
  payload: GmailPart & {
    headers: Array<{ name: string; value: string }>;
  };
}

async function listMessageIds(token: string, query: string): Promise<string[]> {
  // `-in:drafts` on EVERY list: a draft is not mail that arrived. messages.list
  // returns drafts like any other message, and an empty draft of the payment
  // template was exactly the email that looped 70,000 times (29.11.2026).
  // `-in:scheduled`: "send later" mail has not been sent yet either.
  const url =
    `https://gmail.googleapis.com/gmail/v1/users/me/messages` +
    `?q=${encodeURIComponent(`${query} -in:drafts -in:scheduled`)}&maxResults=25`;
  console.log("[listMessages] query:", query);
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`listMessages failed: ${resp.status} ${txt}`);
  }
  const data = await resp.json() as { messages?: Array<{ id: string }>; resultSizeEstimate?: number };
  console.log("[listMessages] resultSizeEstimate:", data.resultSizeEstimate, "count:", (data.messages ?? []).length);
  return (data.messages ?? []).map((m) => m.id);
}

async function getMessage(token: string, id: string): Promise<GmailMessage> {
  const url =
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) throw new Error(`getMessage ${id} failed: ${resp.status}`);
  return resp.json() as Promise<GmailMessage>;
}

async function getLabelId(
  token: string,
  labelName: string,
): Promise<string | null> {
  const resp = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/labels",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!resp.ok) return null;
  const data = await resp.json() as {
    labels?: Array<{ id: string; name: string }>;
  };
  return data.labels?.find((l) => l.name === labelName)?.id ?? null;
}

/** The label's id, creating the label when it does not exist yet. Null on failure. */
async function ensureLabelId(token: string, labelName: string): Promise<string | null> {
  const existing = await getLabelId(token, labelName);
  if (existing) return existing;
  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/labels", {
    method:  "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body:    JSON.stringify({
      name: labelName, labelListVisibility: "labelShow", messageListVisibility: "show",
    }),
  });
  if (!resp.ok) return null;
  return ((await resp.json()) as { id?: string }).id ?? null;
}

/** The mailbox address, for the alert's link. Same lookup invoices-ingest uses. */
async function getMailbox(token: string): Promise<string | null> {
  try {
    const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (resp.ok) {
      const addr = ((await resp.json()) as { emailAddress?: string }).emailAddress;
      if (addr) return addr;
    }
  } catch { /* fall back below */ }
  return Deno.env.get("GMAIL_USER_EMAIL") || null;
}

// Copy of invoices-ingest's buildGmailLink — see the reasons there: the THREAD id
// (always resolves), and the address in `?authuser=`, never in the path (404).
function buildGmailLink(apiMsgId: string, mailbox: string | null, threadId: string | undefined): string {
  const id = threadId || apiMsgId;
  if (!mailbox) return `https://mail.google.com/mail/u/0/#all/${id}`;
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox)}#all/${id}`;
}

async function modifyLabels(
  token: string,
  messageId: string,
  addLabelIds: string[],
  removeLabelIds: string[],
): Promise<void> {
  // The answer is READ (29.11.2026). A label that did not land used to pass in
  // silence: the email stayed in the query and was read again every five
  // minutes, while the log said it was labelled.
  const resp = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/modify`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ addLabelIds, removeLabelIds }),
    },
  );
  if (!resp.ok) throw new Error(`gmail modify(${messageId}) failed: ${resp.status} ${await resp.text()}`);
}

// ─── Email body extraction ──────────────────────────────────────────────────────

function decodeBase64Url(s: string): string {
  const base64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function extractBody(message: GmailMessage): string {
  const flat: GmailPart[] = [];
  function walk(p: GmailPart) {
    flat.push(p);
    p.parts?.forEach(walk);
  }
  walk(message.payload as GmailPart);

  const plain = flat.find(
    (p) => p.mimeType === "text/plain" && p.body?.data,
  );
  if (plain?.body.data) return decodeBase64Url(plain.body.data);

  const html = flat.find(
    (p) => p.mimeType === "text/html" && p.body?.data,
  );
  if (html?.body.data) return decodeBase64Url(html.body.data);

  if (message.payload.body?.data) {
    return decodeBase64Url(message.payload.body.data);
  }
  return "";
}

// ─── Email parser ──────────────────────────────────────────────────────────────

const BIZBOX_TYPES = [
  "צ'ק",
  "עמלה",
  "סליקה",
  "מזומן",
  "כרטיס אשראי",
  "הרשאה לחיוב חשבון",
  "העברה בנקאית",
  "הלוואה",
  "אחר",
] as const;

const LEGACY_TYPE_MAP: Record<string, string> = {
  transfer: "העברה בנקאית",
  check:    "צ'ק",
  cash:     "מזומן",
  credit:   "כרטיס אשראי",
  שיק:      "צ'ק",
  העברה:    "העברה בנקאית",
  אשראי:    "כרטיס אשראי",
};

// Collapse apostrophe variants (' ’ ‘ ʼ ׳ ` ´) to a single form so "צ'ק" matches
// regardless of which apostrophe the customer's keyboard/template produced.
function normalizeApostrophes(s: string): string {
  return s.replace(/['’‘ʼ׳`´]/g, "'");
}

function normalizeBizboxType(raw: string): string {
  const t  = raw.trim();
  const tn = normalizeApostrophes(t);
  // Match against the canonical list, comparing apostrophe-insensitively, and
  // return the canonical BIZBOX spelling (so the stored value is consistent).
  const canonical = BIZBOX_TYPES.find((b) => normalizeApostrophes(b) === tn);
  if (canonical) return canonical;
  return LEGACY_TYPE_MAP[t] ?? LEGACY_TYPE_MAP[tn] ?? "אחר";
}

function parseIsoDate(raw: string): string {
  const d = raw.trim();
  // DD/MM/YYYY or D/M/YYYY
  const dm = d.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dm) {
    return `${dm[3]}-${dm[2].padStart(2, "0")}-${dm[1].padStart(2, "0")}`;
  }
  // YYYY-MM-DD passthrough
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  return d;
}

// All field labels the template uses (incl. tolerated variants). Used both as
// search keywords and — critically — as boundaries: when a value spills onto the
// following line(s), collection stops at the next label so one field never
// swallows the next.
const ALL_LABELS = [
  "ספק",
  "סכום", "סך",
  "סוג תשלום", "סוג",
  "תאריך תשלום", "תאריך ערך",
  "אסמכתא",
  "הערות", "הערה",
];

// Strip emoji/pictographs (📌💰💳📅📆🔖📝🪷 …), markdown asterisks, and nbsp BEFORE
// matching, so labels/values glued to decorations are still found.
function stripDecorations(s: string): string {
  return s
    // The ZWJ (U+200D) inside the class is DELIBERATE: emoji arrive as joined
    // sequences and the joiner must be stripped with them, or the leftover
    // joiner glues a label to its value. eslint flags combined characters in a
    // class because it can split a grapheme - here splitting is exactly the point.
    // eslint-disable-next-line no-misleading-character-class
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}]/gu, "")
    .replace(/\*/g, "")
    // NBSP (U+00A0) -> ordinary space. The "irregular whitespace" is the thing
    // being MATCHED, not a typo: Hebrew Gmail/Outlook bodies are full of them,
    // and a label followed by NBSP would never match a plain-space label.
    // eslint-disable-next-line no-irregular-whitespace
    .replace(/ /g, " ");
}

function startsWithKnownLabel(line: string): boolean {
  return ALL_LABELS.some((lbl) => line.startsWith(lbl));
}

// A line where a spilled value must STOP: another field label, a quote marker,
// a separator rule, or a forward/reply header (so forwarded headers and the
// quoted empty template below never leak into a value).
function isStopLine(line: string): boolean {
  if (!line) return true;
  if (startsWithKnownLabel(line)) return true;
  if (/^>/.test(line)) return true;
  if (/^-{3,}\s*$/.test(line)) return true;
  if (/forwarded message|הודעה שהועברה/i.test(line)) return true;
  if (/^(from|sent|to|subject|cc|bcc|date|מאת|נשלח|אל|נושא|תאריך|בתאריך)\s*:/i.test(line)) return true;
  return false;
}

// Find a field value, tolerating: value after a colon, value stuck directly to
// the label with no separator ("סכום5675"), or the label alone with the value on
// the following line(s). Returns the first NON-EMPTY value — so on a forwarded
// email the filled top template wins over a duplicated empty one below. Empty
// labels are skipped (not returned), so an all-blank template yields null.
function extractField(lines: string[], keywords: string[]): string | null {
  // Keyword priority dominates line order: a more-specific keyword (e.g. "סכום")
  // is searched across ALL lines before falling back to a variant (e.g. "סך").
  for (const kw of keywords) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const idx = line.indexOf(kw);
      if (idx === -1) continue;

      // a. value glued / colon-separated on the same line
      const after = line
        .slice(idx + kw.length)
        .replace(/^[\s:：=\-–—]+/, "")
        .trim();
      if (after) return after;

      // b. label alone → collect following line(s) up to the next boundary
      const collected: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (isStopLine(lines[j])) break;
        collected.push(lines[j]);
      }
      const joined = collected.join(" ").trim();
      if (joined) return joined;
      // label present but empty here — keep scanning further occurrences
    }
  }
  return null;
}

// Extract the first number after a label, ignoring ₪ and thousands separators.
function parseAmount(raw: string): number | null {
  const m = raw.match(/-?\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0].replace(/,/g, ""));
  return isNaN(n) ? null : n;
}

interface ParsedPayment {
  supplier:    string;
  amount:      number;
  paymentType: string;
  paymentDate: string;
  valueDate:   string | null;
  reference:   string;
  notes:       string;
}

function parseEmailBody(raw: string): ParsedPayment | null {
  // 1. Normalise HTML → plain text (block tags become line breaks so label/value
  //    pairs split across <p>/<div>/table cells don't get glued together).
  let text = raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

  // 2. Strip emoji + markdown decorations BEFORE matching.
  text = stripDecorations(text);

  // 3. Trim to non-empty lines.
  let lines = text.split("\n").map((l) => l.trim()).filter(Boolean);

  // 4. Forwarded emails: the customer fills a fresh template at the TOP and the
  //    original (usually empty) template is quoted below a forward separator.
  //    Keep only the topmost template so the empty copy can't shadow it.
  const cutIdx = lines.findIndex((l) =>
    /forwarded message|הודעה שהועברה/i.test(l) || /^-{5,}\s*$/.test(l)
  );
  if (cutIdx > 0) lines = lines.slice(0, cutIdx);

  const supplier   = extractField(lines, ["ספק"]);
  const amountRaw  = extractField(lines, ["סכום", "סך"]);
  const typeRaw    = extractField(lines, ["סוג תשלום", "סוג"]);
  const payDateRaw = extractField(lines, ["תאריך תשלום"]);
  const valDateRaw = extractField(lines, ["תאריך ערך"]);
  const refRaw     = extractField(lines, ["אסמכתא"]);
  const notesRaw   = extractField(lines, ["הערות", "הערה"]);

  // Required fields — an empty template (e.g. an unfilled draft) fails here.
  if (!supplier || !amountRaw || !typeRaw || !payDateRaw) return null;

  const amount = parseAmount(amountRaw);
  if (amount === null) return null;

  return {
    supplier:    supplier.trim(),
    amount,
    paymentType: normalizeBizboxType(typeRaw),
    paymentDate: parseIsoDate(payDateRaw),
    valueDate:   valDateRaw ? parseIsoDate(valDateRaw) : null,
    reference:   refRaw?.trim() ?? "",
    notes:       notesRaw?.trim() ?? "",
  };
}

// ─── Fuzzy supplier matching ───────────────────────────────────────────────────

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[֑-ׇ]/g, "")              // Hebrew vowel diacritics
    .replace(/['"״׳`‘’“”]/g, "") // quote variants
    .replace(/[^א-תa-z0-9\s]/g, "")    // keep Hebrew, Latin alpha, digits, space
    .replace(/\s+/g, " ")
    .trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  let curr = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] =
        a[i - 1] === b[j - 1]
          ? prev[j - 1]
          : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

function similarityScore(typed: string, stored: string): number {
  const na = normalizeForMatch(typed);
  const nb = normalizeForMatch(stored);
  if (!na && !nb) return 1;
  if (!na || !nb) return 0;

  const maxLen = Math.max(na.length, nb.length);
  const editScore = 1 - levenshtein(na, nb) / maxLen;

  const tokA  = new Set(na.split(" "));
  const tokB  = new Set(nb.split(" "));
  const inter = [...tokA].filter((t) => tokB.has(t)).length;
  const union = new Set([...tokA, ...tokB]).size;
  const tokenScore = union > 0 ? inter / union : 0;

  // Containment bonus: typed name is a prefix/suffix of stored name
  const longEnough    = na.length >= 3 && nb.length >= 3;
  const containScore  = longEnough && (na.includes(nb) || nb.includes(na)) ? 0.9 : 0;

  return Math.max(editScore, tokenScore, containScore);
}

interface SupplierRow { id: string; name: string }

function findBestSupplier(
  typed: string,
  suppliers: SupplierRow[],
  threshold = 0.8,
): SupplierRow | null {
  let best: { row: SupplierRow; score: number } | null = null;
  for (const s of suppliers) {
    const score = similarityScore(typed, s.name);
    if (!best || score > best.score) best = { row: s, score };
  }
  return best && best.score >= threshold ? best.row : null;
}

// ─── Main ingest ───────────────────────────────────────────────────────────────

interface IngestResult {
  processed: number;
  alerts:    number;
  skipped:   number;
  errors:    string[];
  ts:        string;
}

interface FailureMeta {
  subject:  string;
  from:     string;
  emailFmt: string;
  threadId?: string;
}

/**
 * One email failed. Count it; under the cap leave it for the next run, at the cap
 * park it behind FAILED_LABEL_NAME (out of the query), raise ONE alert and stop.
 * Returns true when parked. Never throws — a failure to record a failure must not
 * become a second, unrecorded one.
 */
async function recordFailureAndMaybePark(
  supabase: SupabaseClient,
  log:      Logger,
  token:    string,
  msgId:    string,
  meta:     FailureMeta | null,
  errorMsg: string,
  detail?:  Record<string, unknown>,
): Promise<boolean> {
  try {
    const key = failureKey(msgId);
    const { data: row } = await supabase
      .from("ingest_failures").select("attempts").eq("gmail_message_id", key).maybeSingle();
    const attempts = (row?.attempts ?? 0) + 1;
    const { error: upErr } = await supabase.from("ingest_failures").upsert(
      { gmail_message_id: key, attempts, last_error: errorMsg.slice(0, 500),
        last_attempt_at: new Date().toISOString() },
      { onConflict: "gmail_message_id" },
    );
    // A counter that cannot be written never reaches the cap — the exact loop
    // this function exists to stop. So: say so, and park NOW rather than retry
    // forever on an attempt count nobody is keeping.
    const parkNow = !!upErr;
    if (upErr) {
      await log("error", `failure counter not written — parking now: ${upErr.message}`, undefined, msgId);
    }

    if (attempts < MAX_PAYMENT_ATTEMPTS && !parkNow) {
      await log("warn", `${errorMsg} (attempt ${attempts}/${MAX_PAYMENT_ATTEMPTS}) — will retry next run`,
        undefined, msgId);
      return false;
    }

    const failedLabelId = await ensureLabelId(token, FAILED_LABEL_NAME);
    let labelled = false;
    if (failedLabelId) {
      try { await modifyLabels(token, msgId, [failedLabelId], ["UNREAD"]); labelled = true }
      catch (e) { await log("error", `could not park behind "${FAILED_LABEL_NAME}": ${e instanceof Error ? e.message : String(e)}`, undefined, msgId) }
    }

    const messageLink = buildGmailLink(msgId, await getMailbox(token), meta?.threadId);
    // One alert per email: a re-queued email that fails again must not stack a
    // second card on top of the first.
    const { data: existing } = await supabase
      .from("alerts").select("id")
      .eq("type", "payment_ingest_failed")
      .filter("payload->>gmailMessageId", "eq", msgId)
      .limit(1);
    if (!existing?.length) {
      const subject = meta?.subject ?? "(לא ידוע)";
      const { error: alertErr } = await supabase.from("alerts").insert({
        type:    "payment_ingest_failed",
        title:   "קליטת תשלום ממייל נכשלה — טיפול ידני",
        message: `המייל "${subject}"${meta?.emailFmt ? ` מתאריך ${meta.emailFmt}` : ""} נכשל ` +
                 (errorMsg.startsWith("SAVED:")
                   ? `${attempts} פעמים בתיוג בג'ימייל בלבד — התשלום כבר נשמר במערכת. אין צורך להזין אותו ידנית. `
                   : `${attempts} פעמים ולא יעובד שוב אוטומטית. אם זה תשלום אמיתי — להזין ידנית. `) +
                 `לניסיון חוזר: להסיר מהמייל את התווית "${FAILED_LABEL_NAME}".`,
        payload: {
          gmailMessageId: msgId, subject, from: meta?.from ?? "", emailDate: meta?.emailFmt ?? "",
          messageLink, attempts, lastError: errorMsg.slice(0, 300),
        },
        status:  "unread",
      });
      if (alertErr) {
        await log("error", "payment_ingest_failed alert insert failed",
          { code: alertErr.code, message: alertErr.message }, msgId);
      }
    }
    // The detail (e.g. the body preview) is written ONCE, here, not on every try.
    await log("error",
      `${errorMsg} — failed ${attempts}×, parked behind "${FAILED_LABEL_NAME}", will not retry`,
      { ...(detail ?? {}), labelled }, msgId);
    return true;
  } catch (e) {
    console.error("[recordFailure] threw:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** Success: the email is in (or already was). Its failure counter, if any, goes. */
async function clearFailure(supabase: SupabaseClient, msgId: string): Promise<void> {
  const { error } = await supabase.from("ingest_failures").delete().eq("gmail_message_id", failureKey(msgId));
  // A stale counter would park this email early if it ever came back.
  if (error) console.error(`[clearFailure] ${msgId}: ${error.message}`);
}

async function ingestPayments(
  supabase: SupabaseClient,
  log: Logger,
): Promise<IngestResult> {
  const result: IngestResult = {
    processed: 0,
    alerts:    0,
    skipped:   0,
    errors:    [],
    ts:        new Date().toISOString(),
  };

  const token = await getGmailAccessToken();
  await log("debug", "gmail token OK");

  const processedLabelId = await getLabelId(token, PROCESSED_LABEL_NAME);
  await log("debug", "resolved processed label", { processedLabelId });
  if (!processedLabelId) {
    // Not fatal — source_message_id still blocks a second payment row — but
    // nothing will be labelled this run, so every email stays in the queue and is
    // re-read on every tick. It used to pass in silence (a `debug` line).
    await log("error",
      'processed label "תשלומים שנקלטו" not found (or the label list failed) — emails will NOT be labelled this run');
    result.errors.push('processed label "תשלומים שנקלטו" unresolved — nothing labelled');
  }

  // Fetch payment emails not yet tagged as processed.
  // NOTE: `label:unread` was removed deliberately — a self-sent email is marked
  // read immediately (and filed under Sent), so requiring unread silently
  // excluded the very payment emails we need. Idempotency is enforced via the
  // `-label:"תשלומים שנקלטו"` filter plus the `source_message_id` dedupe below.
  // Parked emails (FAILED_LABEL_NAME) are excluded; drafts are excluded inside
  // listMessageIds.
  // The address payment orders are sent TO — the client's own, from the
  // environment (30.11.2026). It was written into the code, so every copy of
  // the system read ONE client's mailbox. Unset = this client has no payments
  // inbox, and the run does nothing at all.
  const inbox = (Deno.env.get("PAYMENTS_INBOX_ADDRESS") ?? "").trim();
  if (!inbox) {
    // Not a healthy run that found nothing (review 01.12, small 3): without the
    // address it reads NOTHING, and `jobOk` would have recorded success for ever.
    // Thrown, so job_health raises "job failing" if the schedule is ever on
    // while the address is missing. The schedule is off by the owner's decision.
    throw new Error("PAYMENTS_INBOX_ADDRESS is not set — payments-ingest cannot read any mailbox");
  }
  const query =
    `to:${inbox} -label:"${PROCESSED_LABEL_NAME}" -label:"${FAILED_LABEL_NAME}"`;
  const messageIds = await listMessageIds(token, query);

  // A run that found nothing writes NOTHING to system_logs. Every five minutes,
  // forever, "found 0" + "done" was two rows a run of no information.
  if (messageIds.length === 0) {
    await log("debug", "no messages to process — done");
    return result;
  }
  await log("info", `found ${messageIds.length} messages`, { messageIds });

  // Every supplier, paged; a failed read STOPS the run instead of matching
  // against an empty list (which created a duplicate card per payment).
  const suppliers: SupplierRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("suppliers").select("id, name").order("id").range(from, from + 999);
    if (error) throw new Error(`suppliers read failed — run stopped: ${error.message}`);
    suppliers.push(...((data ?? []) as SupplierRow[]));
    if (!data || data.length < 1000) break;
  }
  await log("debug", `loaded ${suppliers.length} suppliers for matching`);

  for (const msgId of messageIds) {
    // Filled once the message is fetched, so a failure after that point can name
    // the email in its alert.
    let meta: FailureMeta | null = null;
    try {
      await log("debug", "processing message", undefined, msgId);

      // Idempotency: skip if already ingested. Use limit(1) + length, NOT
      // maybeSingle() — maybeSingle returns an ERROR (not data) when >1 row
      // matches, which, if its error is ignored, makes the check think the
      // message is new and re-insert forever once any duplicate exists.
      const { data: dupRows, error: dupErr } = await supabase
        .from("payments")
        .select("id")
        .eq("source_message_id", msgId)
        .limit(1);

      if (dupErr) {
        // Can't confirm the message isn't already in — skip rather than risk a
        // duplicate; the next run retries once the DB is reachable.
        await log("error", "dedup check failed — skipping to avoid duplicate",
          { code: dupErr.code, message: dupErr.message }, msgId);
        result.errors.push(`Dedup check failed for ${msgId}: ${dupErr.message}`);
        continue;
      }

      if (dupRows && dupRows.length > 0) {
        await log("info", `skip — already in payments table (id=${dupRows[0].id})`, undefined, msgId);
        if (processedLabelId) {
          // The payment IS saved; only the label is missing. A label that keeps
          // failing used to end in "אם זה תשלום אמיתי — להזין ידנית" — an
          // instruction to type in a duplicate (review 01.12, small 2).
          try {
            await modifyLabels(token, msgId, [processedLabelId], ["UNREAD"]);
          } catch (e) {
            // The message was not read on this path — read its headers now, so
            // the alert names the email instead of "(לא ידוע)" (second review, ק14).
            try {
              const m = await getMessage(token, msgId);
              const h = (n: string) => m.payload.headers.find(x => x.name.toLowerCase() === n)?.value ?? "";
              meta = { subject: h("subject") || "(no subject)", from: h("from"), threadId: m.threadId,
                       emailFmt: new Date(parseInt(m.internalDate, 10)).toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit", year: "numeric" }) };
            } catch { /* the alert still goes out, with what is known */ }
            const parked = await recordFailureAndMaybePark(supabase, log, token, msgId, meta,
              `SAVED:${dupRows[0].id} — label failed: ${e instanceof Error ? e.message : String(e)}`);
            if (parked) result.alerts++;
            continue;
          }
        }
        await clearFailure(supabase, msgId);
        result.skipped++;
        continue;
      }

      const message  = await getMessage(token, msgId);

      // Log subject and labels for this message
      const header = (n: string) =>
        message.payload.headers.find(h => h.name.toLowerCase() === n)?.value ?? "";
      const subject = header("subject") || "(no subject)";
      const labelIds = (message as unknown as { labelIds?: string[] }).labelIds ?? [];
      await log("debug", "fetched message", { subject, labelIds }, msgId);

      const body     = extractBody(message);
      const emailTs  = new Date(parseInt(message.internalDate, 10)).toISOString();
      const emailFmt = new Date(parseInt(message.internalDate, 10))
        .toLocaleDateString("he-IL", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
        });

      meta = { subject, from: header("from"), emailFmt, threadId: message.threadId };

      const parsed = parseEmailBody(body);
      if (!parsed) {
        const parked = await recordFailureAndMaybePark(supabase, log, token, msgId, meta,
          "parse failed", { bodyPreview: body.slice(0, 500) });
        if (parked) result.alerts++;
        result.errors.push(`Parse failed for message ${msgId}`);
        continue;
      }
      await log("info", "parsed fields", { parsed }, msgId);

      const matched = findBestSupplier(parsed.supplier, suppliers);
      // Log top scores for every supplier to see why matching fails
      const scores = suppliers.map(s => ({ name: s.name, score: similarityScore(parsed.supplier, s.name) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
      await log(
        matched ? "info" : "warn",
        matched ? `supplier matched: ${matched.name}` : `supplier NOT found for "${parsed.supplier}"`,
        { typed: parsed.supplier, matched: matched?.name ?? null, topScores: scores },
        msgId,
      );

      // Resolve the supplier: fuzzy match → exact-name dedupe → auto-create.
      // Mirrors invoices-ingest, which auto-creates a supplier rather than
      // blocking. Payment emails carry no ח.פ, so we create with NAME ONLY
      // (same as invoices' non-invoice path); the ח.פ / contact details are
      // filled in later via the "ספק חדש" alert raised below.
      let supplierId = matched?.id ?? null;
      let createdNewSupplier = false;

      if (!supplierId) {
        const typedName = parsed.supplier.trim();

        // Exact-name pre-check (case-insensitive) so we link to an existing
        // supplier the fuzzy matcher just missed instead of creating a
        // duplicate. ilike with the wildcards escaped == case-insensitive equals.
        const escaped = typedName.replace(/([\\%_])/g, "\\$1");
        const { data: exactRows, error: exactErr } = await supabase
          .from("suppliers")
          .select("id, name")
          .ilike("name", escaped)
          .limit(1);
        // Unreadable is not "no such supplier" — that would open a duplicate card.
        if (exactErr) throw new Error(`supplier name check failed: ${exactErr.message}`);
        const exact = exactRows?.[0] ?? null;

        if (exact) {
          supplierId = exact.id;
          suppliers.push({ id: exact.id, name: exact.name });
          await log("info", `supplier found by exact name (fuzzy missed): ${exact.name}`, undefined, msgId);
        } else {
          const { data: created, error: supErr } = await supabase
            .from("suppliers")
            // needs_details: the supplier_incomplete alert below is resolved by
            // hadas-api only when the card is saved with needs_details=false.
            .insert({ name: typedName, needs_details: true })
            .select("id, name")
            .single();

          if (supErr) {
            // Unique-name race: another run created it first — read it back.
            if (supErr.code === "23505") {
              const { data: raceRows } = await supabase
                .from("suppliers")
                .select("id, name")
                .ilike("name", escaped)
                .limit(1);
              const raced = raceRows?.[0] ?? null;
              if (raced) {
                supplierId = raced.id;
                suppliers.push({ id: raced.id, name: raced.name });
                await log("info", `supplier created by concurrent run — linking to ${raced.id}`, undefined, msgId);
              }
            }
            if (!supplierId) {
              const parked = await recordFailureAndMaybePark(supabase, log, token, msgId, meta,
                "supplier auto-create failed",
                { code: supErr.code, message: supErr.message, details: supErr.details, typedName });
              if (parked) result.alerts++;
              result.errors.push(`Supplier create failed for ${msgId}: ${supErr.message}`);
              continue;
            }
          } else {
            supplierId         = created!.id as string;
            createdNewSupplier = true;
            suppliers.push({ id: supplierId, name: created!.name as string });
            await log("info", `created new supplier ${supplierId} (name only)`, { name: typedName }, msgId);
          }
        }
      }

      // Insert the payment linked to the matched / found / newly-created supplier.
      const { error: insErr } = await supabase.from("payments").insert({
        supplier_id:       supplierId,
        amount:            parsed.amount,
        payment_type:      parsed.paymentType,
        payment_date:      parsed.paymentDate,
        value_date:        parsed.valueDate,
        reference:         parsed.reference,
        notes:             parsed.notes,
        // No payment status but "בוטל" (28.11.2026): a payment order is paid.
        status:            "paid",
        source:            "email",
        email_received_at: emailTs,
        source_message_id: msgId,
      });

      if (insErr) {
        if (insErr.code === "23505") {
          await log("info", "skip — unique constraint (already inserted by concurrent run)", undefined, msgId);
          await clearFailure(supabase, msgId);
          result.skipped++;
        } else {
          const parked = await recordFailureAndMaybePark(supabase, log, token, msgId, meta,
            "payment insert failed",
            { code: insErr.code, message: insErr.message, details: insErr.details });
          if (parked) result.alerts++;
          result.errors.push(
            `DB insert failed for ${msgId}: ${insErr.message}`,
          );
        }
        continue;
      }

      // For a brand-new supplier, raise a "complete details" alert so the missing
      // ח.פ / contact info can be filled in later. Non-fatal: the payment is
      // already inserted, so a failed alert must NOT block labeling or retry the
      // whole message (which the source_message_id unique index would skip anyway).
      if (createdNewSupplier) {
        const { error: alertErr } = await supabase.from("alerts").insert({
          type:    "supplier_incomplete",
          title:   "ספק חדש - השלימי פרטים",
          message: `המייל מתאריך ${emailFmt} יצר ספק חדש '${parsed.supplier}' מתוך תשלום. השלימי ח.פ ופרטי קשר.`,
          payload: {
            supplierId,
            typedSupplierName: parsed.supplier,
            gmailMessageId:    msgId,
            emailDate:         emailFmt,
            amount:            parsed.amount,
            paymentType:       parsed.paymentType,
            paymentDate:       parsed.paymentDate,
            valueDate:         parsed.valueDate,
            reference:         parsed.reference,
            notes:             parsed.notes,
            emailReceivedAt:   emailTs,
          },
          status: "unread",
        });
        if (alertErr) {
          await log("error", "supplier_incomplete alert insert failed (payment already inserted)",
            { code: alertErr.code, message: alertErr.message, details: alertErr.details }, msgId);
        } else {
          await log("info", "raised supplier_incomplete alert for new supplier", { supplierId }, msgId);
          result.alerts++;
        }
      }

      await log("info", "inserted payment — applying label",
        { supplierId, amount: parsed.amount, createdNewSupplier }, msgId);
      if (processedLabelId) {
        await modifyLabels(token, msgId, [processedLabelId], ["UNREAD"]);
      }
      await clearFailure(supabase, msgId);
      result.processed++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const parked = await recordFailureAndMaybePark(supabase, log, token, msgId, meta,
        `unhandled error processing message: ${msg}`);
      if (parked) result.alerts++;
      result.errors.push(`Error processing ${msgId}: ${msg}`);
    }
  }

  await log("info", "ingest run complete",
    { processed: result.processed, alerts: result.alerts, skipped: result.skipped, errors: result.errors.length });
  return result;
}

// ─── Entry point ───────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey  =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("HADAS_SERVICE_KEY") ??
    "";
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
  const log = makeLogger(supabase);

  if (!(await isAuthorized(req, supabase))) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const result = await ingestPayments(supabase, log);
    await jobOk(supabase, "payments-ingest");
    return json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Record top-level failures in system_logs too — the per-message catch only
    // covers individual messages, not setup (token, label, supplier load).
    await log("error", `ingest run aborted: ${msg}`);
    // …and in job_health (alert after six in a row; Google-auth at once).
    await jobFailed(supabase, "payments-ingest", msg, { threshold: 6 });
    return json({ error: msg }, 500);
  }
});
