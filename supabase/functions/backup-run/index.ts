// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  backup-run                                                               ║
// ║  The weekly snapshot of the whole database into Google Drive.              ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// The system had no backup at all. Everything the business knows — suppliers,
// invoices, payments, balances, statements, notes — lived in one copy, in one
// Supabase project. This function is the second copy.
//
// WHAT IT WRITES, per run, into <root>/גיבויים/<year>/<Hebrew month>/גיבוי <date>/
//   <table>.json × 18   the restorable artifact: every column, full fidelity
//   גיבוי <date>.xlsx    the readable one: a sheet per table (see _shared/xlsx-write.ts)
//   _manifest.json      row census, exclusions with reasons, restore order, gaps
//
// FIVE RULES THIS FUNCTION IS BUILT AROUND
//
//  1. A SHORT BACKUP IS WORSE THAN NO BACKUP. PostgREST caps a response at 1000
//     rows; a naive read of `invoices` would return a tenth of it and look
//     perfectly successful. Every table is paged, and the pages are proved
//     against an exact count by DISTINCT KEY — not by array length, because a row
//     inserted mid-paging shifts the window and duplicates one row while dropping
//     another, leaving the length right and the data wrong. A mismatch fails the
//     whole run and uploads nothing.
//
//  2. NOTHING REACHES DRIVE UNTIL EVERY TABLE IS READ. A read failure must cost
//     zero Drive writes, so there is no half-folder to mistake for a backup.
//
//  3. `_manifest.json` IS UPLOADED LAST, and is therefore the completeness mark:
//     a folder without one is a run that died mid-upload, visible to the eye
//     without consulting anything.
//
//  4. THE DATABASE ROW IS THE RECORD, NOT THE HTTP REPLY. pg_net reports a
//     timeout long before a full dump finishes and nobody is awake at 04:00 on a
//     Monday. `backup_runs` is what the Settings panel and the next run read.
//
//  5. FAILURE SAYS WHERE IT STOPPED. `error_stage` carries 'read:invoices' or
//     'upload' or 'quarter-copy'. "The backup failed" is not something anyone can
//     act on; "it stopped reading invoices at 4,120 of 4,213" is.
//
// AUTH: `x-hadas-key` ONLY — deliberately no JWT path. Both callers are machines:
// pg_cron, and hadas-api proxying the owner's button after doing its own
// manager-role check. A JWT path here would be a fourth copy of role resolution
// guarding a payload that contains every figure invoices_v exists to hide.

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  driveRootId,
  driveEnsureFolder,
  driveFindFolder,
  driveGetFolderLink,
  driveListChildren,
  driveUploadFile,
  driveCopyFile,
  driveTrashFile,
  isDriveFolder,
} from "../_shared/drive-filing.ts";
import { getGoogleAccessToken } from "../_shared/google-auth.ts";
import { jobOk, jobFailed } from "../_shared/job-health.ts";
import {
  readTable,
  IncompleteReadError,
  type TableReader,
  type TableResult,
} from "../_shared/backup-read.ts";
import {
  BACKUP_TABLES,
  BACKUP_EXCLUDED,
  BACKUP_GAPS,
  RESTORE_ORDER,
  validateBackupTables,
} from "../_shared/backup-tables.ts";
import {
  BACKUP_ROOT_FOLDER,
  QUARTERS_FOLDER,
  backupFolderName,
  backupFolderNameWithSuffix,
  backupFolderPlan,
  isBackupFolderName,
  israelDateParts,
  previousQuarter,
  quarterFolderName,
  quarterStartDate,
  type Quarter,
} from "../_shared/backup-layout.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hadas-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function validateKey(key: string | null): boolean {
  const expected = Deno.env.get("HADAS_API_KEY");
  return !!expected && key === expected;
}

/** PostgREST's own ceiling. Overridable per request so the paging loop can be
 *  exercised against a small dev dataset — the only realistic way to test it. */
const DEFAULT_PAGE_SIZE = 1000;

// ── Files that live only in Storage (owner, 29.11.2026) ─────────────────────
// Everything ingested from email is also in Drive. What is NOT: a photo taken on
// the tablet (filed to Storage only), and the branding bucket (logo, the Bizbox
// template). Until now none of it was in any backup — BACKUP_GAPS said so.
//
// Copied INCREMENTALLY into <root>/גיבויים/<STORAGE_FILES_FOLDER>/, one file once:
// `storage_backup_files` records each path copied, so a daily run only moves what
// is new. Capped per run, because the first run meets the whole history at once
// and an edge function has a wall clock; what is left is reported and picked up
// tomorrow. A Storage path is immutable here (deterministic keys) — except in the
// branding bucket, where the logo is overwritten in place, so there the object's
// own updated_at decides whether it is copied again.
const STORAGE_FILES_FOLDER   = "קבצים מהאחסון";
const STORAGE_FILES_PER_RUN  = 40;
const STORAGE_DOC_TABLES     = ["invoices", "delivery_notes", "returns", "vendor_statements"];

// ── Retention (owner, 29.11.2026) ───────────────────────────────────────────
// Daily backups would otherwise pile up forever. Kept: the KEEP_RECENT most
// recent runs, whatever their age, plus the FIRST successful run of every month.
// Everything else goes to the Drive bin (recoverable there for 30 days), at most
// PRUNE_PER_RUN folders a night. Counted in runs, not days, on purpose: if the
// schedule stops for six weeks, the last 30 backups are still all there.
// Runs only after tonight's backup succeeded — a failing night never prunes.
const KEEP_RECENT   = 30;
const PRUNE_PER_RUN = 20;
/** A lease older than this belonged to a run that died; it is swept, not honoured. */
const LEASE_STALE_MINUTES = 30;
/** Format version of the manifest. Bump when its shape changes. */
const MANIFEST_VERSION = 1;

// ─── Logging ────────────────────────────────────────────────────────────────
// Same shape as invoices-ingest's logger. system_logs is the screen the owner
// actually reads (לוגי מערכת), not the Deno function log.

type Level = "debug" | "info" | "warn" | "error";
type Logger = (level: Level, message: string, context?: Record<string, unknown>) => Promise<void>;

function makeLogger(supabase: SupabaseClient, runId: () => string | null): Logger {
  return async (level, message, context) => {
    const id = runId();
    console.log(`[${level}] ${message}`, context ? JSON.stringify(context) : "");
    try {
      const { error } = await supabase.from("system_logs").insert({
        source:     "backup-run",
        level,
        message,
        context:    context ?? null,
        // Correlates every line of one run, the way message_id does for an email.
        message_id: id,
      });
      if (error) console.error(`[logger] system_logs insert failed: ${error.message}`);
    } catch (e) {
      console.error("[logger] system_logs insert threw:", e instanceof Error ? e.message : String(e));
    }
  };
}

// ─── Alerts ─────────────────────────────────────────────────────────────────
// Shaped like invoices-ingest's insertAlertOnce but keyed differently: that one
// dedups on payload->>gmailMessageId, which is load-bearing for twenty call
// sites and means nothing here. Generalising it to serve both would put a backup
// feature's diff inside the ingest alert path.

async function raiseAlertOnce(
  supabase: SupabaseClient,
  log:      Logger,
  alert:    { type: string; title: string; message: string; severity: string; payload: Record<string, unknown> },
  dedupKey: string,
): Promise<void> {
  try {
    const { data: existing } = await supabase
      .from("alerts")
      .select("id")
      .eq("type", alert.type)
      .filter(`payload->>${dedupKey}`, "eq", String(alert.payload[dedupKey] ?? ""))
      .limit(1);
    if (existing && existing.length > 0) {
      await log("info", `alert suppressed (already exists): ${alert.type}`, { existingId: existing[0].id });
      return;
    }
    const { error } = await supabase.from("alerts").insert({ ...alert, status: "unread" });
    if (error) await log("error", `alert insert failed (${alert.type}): ${error.message}`);
  } catch (e) {
    // An alert that cannot be raised must never be the reason a backup is
    // reported as failed — the run row already carries the truth.
    await log("error", `alert raise threw (${alert.type}): ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ─── The reader behind the completeness guard ───────────────────────────────
// The guard itself — paging, and proving the pages against an exact count by
// DISTINCT KEY — lives in ../_shared/backup-read.ts, where it can be driven by a
// table that misbehaves on purpose (`npm run check:backup`). This is only the
// Supabase wiring for it.

function supabaseReader(supabase: SupabaseClient): TableReader {
  return {
    async count(table) {
      const { count, error } = await supabase.from(table).select("*", { count: "exact", head: true });
      if (error) throw new Error(`count failed: ${error.message}`);
      return count ?? 0;
    },
    async page(table, orderBy, from, to) {
      let q = supabase.from(table).select("*");
      // Order by EVERY key column: one column is not a total order on a composite
      // key, and .range() over a partial order is not a snapshot.
      for (const col of orderBy) q = q.order(col, { ascending: true });
      const { data, error } = await q.range(from, to);
      if (error) throw new Error(`read at offset ${from} failed: ${error.message}`);
      return (data ?? []) as Record<string, unknown>[];
    },
  };
}

// ─── Serialising ────────────────────────────────────────────────────────────

const enc = new TextEncoder();

function jsonFile(result: TableResult, generatedAt: string): Uint8Array {
  return enc.encode(JSON.stringify({
    table:       result.spec.table,
    label:       result.spec.label,
    generatedAt,
    rowCount:    result.rows.length,
    expected:    result.expected,
    orderBy:     result.spec.orderBy,
    rows:        result.rows,
  }, null, 2));
}

/**
 * Union of every key present across the rows, in first-seen order.
 *
 * `select('*')` returns the columns as they are, so a column added to the schema
 * later appears here with no change to this function — which is why the column
 * list is derived and never hard-coded.
 */
function columnsOf(rows: Record<string, unknown>[]): string[] {
  const seen: string[] = [];
  const have = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!have.has(key)) { have.add(key); seen.push(key) }
    }
  }
  return seen;
}

/** A cell as the spreadsheet should hold it. Objects and arrays (jsonb columns)
 *  become compact JSON text — readable, and never the string "[object Object]". */
function cellValue(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") return v;
  try { return JSON.stringify(v) } catch { return String(v) }
}

// ─── The backup ─────────────────────────────────────────────────────────────

interface RunRow { id: string }

interface BackupBody {
  mode?:          "weekly" | "year-end-cleanup";
  force?:         boolean;
  triggeredBy?:   "cron" | "manual";
  actorEmail?:    string;
  /** Plan + counts only. Writes NO Drive files and NO run row — a dry run that
   *  showed up in the history as a successful backup would be the exact lie this
   *  feature exists to remove. */
  dryRun?:        boolean;
  pageSize?:      number;
  debugMaxPages?: number;
  /** TEST ONLY: pretend the run happens at this instant, to exercise the quarter
   *  and month boundaries without waiting three months for one. */
  now?:           string;
  /** year-end-cleanup only. */
  year?:          number;
  confirm?:       boolean;
}

async function runWeeklyBackup(
  supabase: SupabaseClient,
  body:     BackupBody,
): Promise<Response> {
  let runId: string | null = null;
  const log = makeLogger(supabase, () => runId);

  const now      = body.now ? new Date(body.now) : new Date();
  if (Number.isNaN(now.getTime())) return json({ error: `bad \`now\`: ${body.now}` }, 400);
  const plan     = backupFolderPlan(now);
  const pageSize = Math.max(1, Math.min(1000, body.pageSize ?? DEFAULT_PAGE_SIZE));
  const started  = Date.now();

  // A list that contradicts itself (duplicate sheet name, a table missing from
  // the restore order) would produce an unopenable workbook or an unrestorable
  // set. Cheap to check, and it checks the thing a reviewer cannot see.
  const listProblems = validateBackupTables();
  if (listProblems.length) {
    await log("error", "BACKUP_TABLES is inconsistent — refusing to run", { problems: listProblems });
    return json({ ok: false, error: "backup table list is inconsistent", problems: listProblems }, 500);
  }

  // ── 0 · sweep a dead lease ────────────────────────────────────────────────
  const staleBefore = new Date(Date.now() - LEASE_STALE_MINUTES * 60_000).toISOString();
  const { data: swept } = await supabase
    .from("backup_runs")
    .update({
      status:      "failed",
      finished_at: new Date().toISOString(),
      error:       `lease expired — no completion within ${LEASE_STALE_MINUTES} minutes`,
      error_stage: "lease",
    })
    .eq("kind", "backup")
    .eq("status", "running")
    .lt("started_at", staleBefore)
    .select("id");
  if (swept?.length) {
    await log("warn", `swept ${swept.length} dead backup lease(s)`, { ids: (swept as RunRow[]).map(r => r.id) });
    // A run killed by the wall clock never reached its own failure handler, so
    // it raised nothing. It does now, here, where it is found.
    await raiseAlertOnce(supabase, log, {
      type:     "backup_failed",
      title:    "הגיבוי היומי נכשל",
      message:  `ריצת גיבוי קודמת נקטעה באמצע ולא הסתיימה (ככל הנראה חרגה מזמן הריצה). הריצה הנוכחית ממשיכה כרגיל.`,
      severity: "high",
      payload:  { stage: "lease", sweptIds: (swept as RunRow[]).map(r => r.id) },
    }, "stage");
  }

  // ── 1 · already done today? ───────────────────────────────────────────────
  if (!body.force) {
    const { data: doneToday, error: doneErr } = await supabase
      .from("backup_runs")
      .select("id, drive_folder_link")
      .eq("kind", "backup")
      .eq("status", "ok")
      .eq("run_date", plan.date)
      .limit(1);
    // Unreadable: run anyway (a second backup is harmless) — but say why.
    if (doneErr) await log("warn", `could not check for today's backup — running anyway: ${doneErr.message}`);
    if (doneToday?.length) {
      await log("info", `a successful backup for ${plan.date} already exists — skipping`, {
        runId: doneToday[0].id,
      });
      return json({
        ok: true, skipped: "already-backed-up-today",
        runId: doneToday[0].id, date: plan.date,
        folder: { link: doneToday[0].drive_folder_link },
      });
    }
  }

  // ── 2 · read everything BEFORE touching Drive ─────────────────────────────
  // Deliberately before claiming the lease on a dry run, and before any upload
  // in a real one: a read failure costs nothing and leaves nothing behind.
  const generatedAt = new Date().toISOString();
  const collected: TableResult[] = [];
  const warnings: string[] = [];

  if (!body.dryRun) {
    const { data: claimed, error: claimErr } = await supabase
      .from("backup_runs")
      .insert({
        kind:         "backup",
        status:       "running",
        run_date:     plan.date,
        triggered_by: body.triggeredBy ?? "cron",
        actor_email:  body.actorEmail ?? null,
      })
      .select("id")
      .single();
    // The unique partial index on (kind) WHERE status='running' is the lease:
    // a concurrent run loses here, at the database, not after a check it passed.
    if (claimErr || !claimed) {
      await log("warn", `could not claim the backup lease: ${claimErr?.message ?? "no row"}`);
      return json({ ok: false, error: "a backup is already running", detail: claimErr?.message }, 409);
    }
    runId = (claimed as RunRow).id;
    await log("info", `backup started for ${plan.date}`, {
      triggeredBy: body.triggeredBy ?? "cron", pageSize, tables: BACKUP_TABLES.length,
    });
  }

  const failRun = async (stage: string, err: unknown): Promise<Response> => {
    const message = err instanceof Error ? err.message : String(err);
    // An incomplete read knows the two numbers that make the failure actionable.
    // "The backup failed" sends nobody anywhere; "it collected 4,120 of 4,213
    // rows of invoices" names the table and the size of the hole.
    const counts = err instanceof IncompleteReadError
      ? { table: err.table, expected: err.expected, collected: err.collected }
      : {};
    await log("error", `backup failed at ${stage}: ${message}`, { stage, ...counts });
    // job_health: the backup raises its own backup_failed below, so no job_failing
    // here — but a Google refusal gets the shared google_auth_failed alert.
    await jobFailed(supabase, "backup-run", message, { raiseFailing: false });
    if (runId) {
      await supabase.from("backup_runs").update({
        status:      "failed",
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - started,
        error:       message,
        error_stage: stage,
        summary:     { warnings, ...counts },
      }).eq("id", runId);

      await raiseAlertOnce(supabase, log, {
        type:     "backup_failed",
        title:    "הגיבוי היומי נכשל",
        message:  `הגיבוי של ${plan.date} נעצר בשלב ${stage}. ${message}`,
        severity: "high",
        payload:  { runId, runDate: plan.date, stage, error: message, ...counts },
      }, "runDate");
    }
    return json({ ok: false, runId, date: plan.date, stage, error: message, ...counts }, 500);
  };

  const reader = supabaseReader(supabase);

  for (const spec of BACKUP_TABLES) {
    try {
      const result = await readTable(
        reader, spec, { pageSize, debugMaxPages: body.debugMaxPages }, log,
      );
      collected.push(result);
      warnings.push(...result.warnings);
      await log("debug", `read ${spec.table}: ${result.rows.length} row(s) in ${result.pages} page(s)`);
    } catch (e) {
      return failRun(`read:${spec.table}`, e);
    }
  }

  const totalRows = collected.reduce((n, r) => n + r.rows.length, 0);

  // ── 3 · the table nobody classified ───────────────────────────────────────
  // A table added later would otherwise be absent from every backup until the
  // day somebody needed it. The run still succeeds — it just says so.
  let unlisted: string[] = [];
  try {
    const { data: inventory, error } = await supabase.rpc("backup_table_inventory");
    if (error) throw new Error(error.message);
    const known = new Set([...BACKUP_TABLES.map(t => t.table), ...BACKUP_EXCLUDED.map(t => t.table)]);
    unlisted = ((inventory ?? []) as string[]).filter(t => !known.has(t));
    for (const table of unlisted) {
      warnings.push(`טבלה ${table} אינה ברשימת הגיבוי ואינה ברשימת ההחרגות`);
      await raiseAlertOnce(supabase, log, {
        type:     "backup_table_unlisted",
        title:    "טבלה חדשה אינה מגובה",
        message:  `הטבלה ${table} קיימת במסד ואינה מופיעה לא ברשימת הגיבוי ולא ברשימת ההחרגות, ולכן אינה נשמרת.`,
        severity: "medium",
        payload:  { table, runId },
      }, "table");
    }
  } catch (e) {
    // Never fatal: not knowing whether a table is missing is a reason to warn,
    // not a reason to throw away a complete backup.
    warnings.push(`לא ניתן לבדוק את רשימת הטבלאות: ${e instanceof Error ? e.message : String(e)}`);
    await log("warn", `table inventory check failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ── 4 · build the files ───────────────────────────────────────────────────
  interface Artifact { name: string; mime: string; bytes: Uint8Array }
  const artifacts: Artifact[] = [];
  // Assigned on both branches below (xlsx, or the CSV fallback).
  let readableFormat: "xlsx" | "csv" | "none";

  for (const result of collected) {
    artifacts.push({
      name:  `${result.spec.table}.json`,
      mime:  "application/json",
      bytes: jsonFile(result, generatedAt),
    });
  }

  try {
    const { writeXlsx } = await import("../_shared/xlsx-write.ts");
    const workbook = await writeXlsx(collected.map(r => {
      const columns = columnsOf(r.rows);
      return {
        name:   r.spec.sheet,
        // A table with no rows still gets a sheet, and its key columns as the
        // header: "backed up, and empty" is information. A missing sheet looks
        // like a missing table.
        header: columns.length ? columns : r.spec.orderBy,
        rows:   r.rows.map(row => columns.map(c => cellValue(row[c]))),
      };
    }));
    artifacts.push({
      name:  `${backupFolderName(plan.date)}.xlsx`,
      mime:  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      bytes: workbook,
    });
    readableFormat = "xlsx";
  } catch (e) {
    // The JSON is what a restore reads; the workbook is what a person opens. A
    // failure here is worth a loud warning and not worth discarding a correct
    // backup, so the CSVs go up instead and the row records which happened.
    const message = e instanceof Error ? e.message : String(e);
    warnings.push(`חוברת ה-Excel נכשלה (${message}) — נשמרו קובצי CSV במקומה`);
    await log("warn", `workbook failed, falling back to CSV: ${message}`);
    for (const result of collected) {
      const columns = columnsOf(result.rows);
      const head = columns.length ? columns : result.spec.orderBy;
      const lines = [head.map(csvCell).join(",")];
      for (const row of result.rows) lines.push(columns.map(c => csvCell(cellValue(row[c]))).join(","));
      artifacts.push({
        name:  `${result.spec.table}.csv`,
        mime:  "text/csv; charset=utf-8",
        // A BOM, or Excel opens Hebrew as mojibake.
        bytes: enc.encode("\uFEFF" + lines.join("\r\n")),
      });
    }
    readableFormat = "csv";
  }

  // ── 5 · Drive ─────────────────────────────────────────────────────────────
  // Assigned inside the try; its catch returns (failRun), so they are set below.
  let folderId: string;
  let folderLink: string;
  let token: string;
  try {
    token = await getGoogleAccessToken();

    const backupsRoot = await driveEnsureFolder(token, driveRootId(), BACKUP_ROOT_FOLDER);
    const yearFolder  = await driveEnsureFolder(token, backupsRoot, plan.year);
    const monthFolder = await driveEnsureFolder(token, yearFolder, plan.monthName);

    // Drive permits two folders with the same name, so a forced second run on one
    // day must take a NEW name rather than add files to a folder that already
    // holds a complete set. Otherwise nobody could tell which set was whole.
    let attempt = 1;
    while (await driveFindFolder(token, monthFolder, backupFolderNameWithSuffix(plan.date, attempt))) {
      attempt++;
      if (attempt > 50) throw new Error(`more than 50 backup folders already exist for ${plan.date}`);
    }
    const folderName = backupFolderNameWithSuffix(plan.date, attempt);
    folderId   = await driveEnsureFolder(token, monthFolder, folderName);
    folderLink = await driveGetFolderLink(token, folderId);
    if (attempt > 1) await log("info", `today already had a backup folder — this run is "${folderName}"`);

    // The manifest goes LAST, on purpose: it is the completeness mark. A folder
    // without one is a run that died mid-upload, and that is visible at a glance.
    for (const artifact of artifacts) {
      await driveUploadFile(token, folderId, artifact.name, artifact.mime, artifact.bytes);
    }

    const manifest = {
      manifestVersion: MANIFEST_VERSION,
      runId,
      runDate:         plan.date,
      generatedAt,
      folder:          folderName,
      readableFormat,
      totalRows,
      tables: collected.map(r => ({
        table:    r.spec.table,
        label:    r.spec.label,
        rows:     r.rows.length,
        expected: r.expected,
        pages:    r.pages,
        orderBy:  r.spec.orderBy,
        columns:  columnsOf(r.rows),
      })),
      excluded:     BACKUP_EXCLUDED,
      restoreOrder: RESTORE_ORDER,
      notBackedUp:  BACKUP_GAPS,
      warnings,
    };
    await driveUploadFile(
      token, folderId, "_manifest.json", "application/json",
      enc.encode(JSON.stringify(manifest, null, 2)),
    );
  } catch (e) {
    return failRun("upload", e);
  }

  const bytes = artifacts.reduce((n, a) => n + a.bytes.length, 0);

  // ── 5b · files that exist only in Storage ─────────────────────────────────
  // Never fatal: the database backup above is complete and up. A file that did
  // not copy today is copied tomorrow; the run says how many are waiting.
  let storageFiles: StorageCopyResult | null = null;
  try {
    storageFiles = await backupStorageOnlyFiles(supabase, log, token);
    if (storageFiles.failed.length) {
      warnings.push(`${storageFiles.failed.length} קבצים מהאחסון לא הועתקו — ינוסו שוב בריצה הבאה`);
    }
    if (storageFiles.pending > 0) {
      warnings.push(`${storageFiles.pending} קבצים מהאחסון ממתינים להעתקה — יועתקו בריצות הבאות`);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    warnings.push(`גיבוי הקבצים מהאחסון נכשל (${message}) — ינוסה שוב בריצה הבאה`);
    await log("warn", `storage files backup failed: ${message}`);
  }

  // ── 6 · the quarterly anchor ──────────────────────────────────────────────
  // Never fatal. The backup itself is already up; a failure here leaves the
  // anchor folder absent, which means next week's run tries again. Self-healing
  // beats failing a good backup over a copy.
  let quarterAnchor: string | null = null;
  let quarterLink: string | null = null;
  try {
    const promoted = await promoteQuarterAnchor(supabase, log, token, plan.quarter);
    if (promoted) { quarterAnchor = promoted.name; quarterLink = promoted.link }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    warnings.push(`העוגן הרבעוני לא נוצר (${message}) — ינוסה שוב בשבוע הבא`);
    await log("warn", `quarter anchor failed: ${message}`);
  }

  // ── 6b · retention ────────────────────────────────────────────────────────
  // After the new backup is safely up; never fatal.
  let pruned = 0;
  try {
    pruned = await pruneOldBackups(supabase, log, token, runId);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    warnings.push(`ניקוי גיבויים ישנים נכשל (${message}) — ינוסה שוב בריצה הבאה`);
    await log("warn", `backup retention failed: ${message}`);
  }

  // ── 7 · close the row ─────────────────────────────────────────────────────
  const summary = {
    tables: collected.map(r => ({
      table: r.spec.table, label: r.spec.label, rows: r.rows.length, expected: r.expected,
    })),
    warnings,
    unlisted,
    excluded:    BACKUP_EXCLUDED.map(e => e.table),
    notBackedUp: BACKUP_GAPS.map(g => g.what),
    storageFiles: storageFiles
      ? { copied: storageFiles.copied, pending: storageFiles.pending, failed: storageFiles.failed.length }
      : null,
    pruned,
  };
  const { error: okErr } = await supabase.from("backup_runs").update({
    status:              "ok",
    finished_at:         new Date().toISOString(),
    duration_ms:         Date.now() - started,
    drive_folder_id:     folderId,
    drive_folder_link:   folderLink,
    quarter_anchor:      quarterAnchor,
    quarter_folder_link: quarterLink,
    total_rows:          totalRows,
    file_count:          artifacts.length + 1,   // + _manifest.json
    bytes,
    readable_format:     readableFormat,
    summary,
  }).eq("id", runId!);
  // Unchecked, a good backup stayed `running` and was swept tomorrow as "lease
  // expired" — a success recorded as a failure.
  if (okErr) await log("error", `backup finished but its row could not be closed: ${okErr.message}`);
  await jobOk(supabase, "backup-run");

  await log("info", `backup ok: ${totalRows} rows, ${artifacts.length + 1} files, ${bytes} bytes`, {
    durationMs: Date.now() - started, readableFormat, quarterAnchor,
  });

  return json({
    ok: true, runId, date: plan.date, status: "ok",
    folder:         { id: folderId, link: folderLink, name: backupFolderName(plan.date) },
    tables:         summary.tables,
    totalRows,
    fileCount:      artifacts.length + 1,
    bytes,
    readableFormat,
    quarterAnchor:  quarterAnchor ? { quarter: quarterAnchor, link: quarterLink } : null,
    warnings,
    durationMs:     Date.now() - started,
  });
}

function csvCell(v: string | number | boolean | null): string {
  if (v === null) return "";
  const s = String(v);
  // A leading = + - @ is a formula to Excel, and a backup is the last place to
  // hand a spreadsheet something executable.
  const guarded = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/**
 * On the first run of a new quarter, copy the LAST successful backup of the
 * quarter that just closed into <year of that quarter>/רבעונים/רבעון N YYYY.
 *
 * Answered from Drive plus history rather than from a flag, which makes it
 * idempotent and self-healing: if the folder is already there, nothing happens;
 * if a previous attempt died halfway, the missing files are copied next time.
 *
 * Returns null when there is nothing to do.
 */
async function promoteQuarterAnchor(
  supabase: SupabaseClient,
  log:      Logger,
  token:    string,
  current:  Quarter,
): Promise<{ name: string; link: string } | null> {
  const closed = previousQuarter(current);
  const name   = quarterFolderName(closed);

  const backupsRoot = await driveEnsureFolder(token, driveRootId(), BACKUP_ROOT_FOLDER);
  // The year of the CLOSED quarter, not of the run: the January run anchors Q4 of
  // the previous year, and the anchor belongs under that year so a year can be
  // pruned as one unit.
  const yearFolder  = await driveEnsureFolder(token, backupsRoot, String(closed.year));
  const quartersDir = await driveEnsureFolder(token, yearFolder, QUARTERS_FOLDER);

  const existing = await driveFindFolder(token, quartersDir, name);

  const { data: source } = await supabase
    .from("backup_runs")
    .select("id, run_date, drive_folder_id")
    .eq("kind", "backup")
    .eq("status", "ok")
    .gte("run_date", quarterStartDate(closed))
    .lt("run_date", quarterStartDate(current))
    .not("drive_folder_id", "is", null)
    .order("run_date", { ascending: false })
    .limit(1);

  if (!source?.length) {
    if (!existing) await log("info", `no successful backup inside ${name} — no anchor to make`);
    return null;
  }

  const anchorDir = existing ?? await driveEnsureFolder(token, quartersDir, name);
  const link      = await driveGetFolderLink(token, anchorDir);

  const [want, have] = await Promise.all([
    driveListChildren(token, String(source[0].drive_folder_id)),
    driveListChildren(token, anchorDir),
  ]);
  const haveNames = new Set(have.map(f => f.name));
  const missing   = want.filter(f => !isDriveFolder(f) && !haveNames.has(f.name));

  if (!missing.length) {
    // Already complete. Only report an anchor on the run that actually made one,
    // so the panel's quarter line means "this run did that" and not "that exists".
    return existing ? null : { name, link };
  }

  for (const file of missing) {
    await driveCopyFile(token, file.id, anchorDir, file.name);
  }
  await log("info", `quarter anchor ${name}: copied ${missing.length} file(s) from ${source[0].run_date}`, {
    sourceRunId: source[0].id, quarter: name,
  });
  return { name, link };
}

// ─── Year-end cleanup ───────────────────────────────────────────────────────

async function runYearEndCleanup(
  supabase: SupabaseClient,
  body:     BackupBody,
): Promise<Response> {
  let runId: string | null = null;
  const log = makeLogger(supabase, () => runId);

  const now     = body.now ? new Date(body.now) : new Date();
  const today   = israelDateParts(now);
  const year    = Number(body.year);
  const started = Date.now();

  if (!Number.isInteger(year)) return json({ error: "`year` must be an integer" }, 400);
  // Refused on both sides of the wire — hadas-api checks it too. A destructive
  // route gets its guard twice, because one of the two might be the one bypassed.
  if (year >= today.year) {
    return json({ error: `refusing to prune ${year}: only a year that has ended can be pruned` }, 400);
  }
  if (body.confirm !== true) {
    return json({ error: "`confirm: true` is required — this moves folders to the Drive bin" }, 400);
  }

  const { data: claimed, error: claimErr } = await supabase
    .from("backup_runs")
    .insert({
      kind: "cleanup", status: "running", run_date: today.date,
      triggered_by: body.triggeredBy ?? "manual", actor_email: body.actorEmail ?? null,
    })
    .select("id")
    .single();
  if (claimErr || !claimed) {
    return json({ ok: false, error: "a cleanup is already running", detail: claimErr?.message }, 409);
  }
  runId = (claimed as RunRow).id;

  try {
    const token       = await getGoogleAccessToken();
    const backupsRoot = await driveEnsureFolder(token, driveRootId(), BACKUP_ROOT_FOLDER);
    const yearFolder  = await driveFindFolder(token, backupsRoot, String(year));
    if (!yearFolder) throw new Error(`there is no backup folder for ${year}`);

    const children = await driveListChildren(token, yearFolder);
    // Month folders only. רבעונים is kept — that is the whole point of the prune —
    // and anything that is not a folder, or not one of ours, is left untouched:
    // this function deletes what it put there and nothing else.
    const doomed = children.filter(c =>
      isDriveFolder(c) && c.name !== QUARTERS_FOLDER && !isBackupFolderName(c.name));
    const skipped = children.filter(c => !doomed.includes(c)).map(c => c.name);

    for (const folder of doomed) await driveTrashFile(token, folder.id);

    const summary = { year, trashed: doomed.map(d => d.name), kept: skipped };
    await supabase.from("backup_runs").update({
      status: "ok", finished_at: new Date().toISOString(),
      duration_ms: Date.now() - started, summary,
    }).eq("id", runId);

    await log("info", `year-end cleanup of ${year}: ${doomed.length} month folder(s) to the bin`, summary);
    return json({ ok: true, runId, year, trashed: doomed.map(d => d.name), kept: skipped });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await supabase.from("backup_runs").update({
      status: "failed", finished_at: new Date().toISOString(),
      duration_ms: Date.now() - started, error: message, error_stage: "cleanup",
    }).eq("id", runId);
    await log("error", `year-end cleanup of ${year} failed: ${message}`);
    return json({ ok: false, runId, year, error: message }, 500);
  }
}

// ─── Router ─────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS, status: 204 });
  if (req.method !== "POST")    return json({ error: "POST only" }, 405);

  if (!validateKey(req.headers.get("x-hadas-key"))) {
    return json({ error: "Unauthorized" }, 401);
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("HADAS_SERVICE_KEY") ?? "",
  );

  let body: BackupBody = {};
  try {
    const text = await req.text();
    if (text.trim()) body = JSON.parse(text) as BackupBody;
  } catch (e) {
    return json({ error: `bad JSON body: ${e instanceof Error ? e.message : String(e)}` }, 400);
  }

  try {
    // The cron tick sends `{}`, so the destructive mode is structurally
    // unreachable from it: cleanup has to be asked for by name.
    return body.mode === "year-end-cleanup"
      ? await runYearEndCleanup(supabase, body)
      : await runWeeklyBackup(supabase, body);
  } catch (e) {
    // Last resort. A throw that escaped the per-stage handling must still answer
    // in the shape every caller parses.
    console.error("[backup-run] unhandled:", e);
    // It used to stop at console.error: no backup_runs row, no alert, nothing she
    // could see. Now the shared health record and one alert.
    const msg = e instanceof Error ? e.message : String(e)
    await jobFailed(supabase, "backup-run", msg, { threshold: 1 });
    return json({ ok: false, error: e instanceof Error ? e.message : String(e), stage: "unhandled" }, 500);
  }
});

// ─── Storage-only files → Drive ─────────────────────────────────────────────
// See STORAGE_FILES_FOLDER at the top for the why.

interface StorageCopyResult { copied: number; pending: number; failed: string[] }
interface StorageCandidate { bucket: string; path: string; version: string }

async function backupStorageOnlyFiles(
  supabase: SupabaseClient, log: Logger, token: string,
): Promise<StorageCopyResult> {
  // 1. What should be there: document rows with a Storage copy and NO Drive copy,
  //    plus every object in the branding bucket.
  const candidates: StorageCandidate[] = [];
  for (const table of STORAGE_DOC_TABLES) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from(table)
        .select("storage_url, drive_file_link")
        .not("storage_url", "is", null)
        .order("storage_url").range(from, from + 999);
      if (error) { await log("warn", `storage files: ${table} unreadable — skipped: ${error.message}`); break }
      for (const r of (data ?? []) as Array<{ storage_url: string | null; drive_file_link: string | null }>) {
        if (r.storage_url && !String(r.drive_file_link ?? "").trim()) {
          candidates.push({ bucket: "documents", path: r.storage_url, version: "" });
        }
      }
      if (!data || data.length < 1000) break;
    }
  }
  const { data: branding, error: brandErr } = await supabase.storage.from("branding").list("", { limit: 1000 });
  if (brandErr) await log("warn", `storage files: branding bucket unreadable — skipped: ${brandErr.message}`);
  for (const o of branding ?? []) {
    if (!o.id) continue; // a folder placeholder, not a file
    candidates.push({ bucket: "branding", path: o.name, version: String(o.updated_at ?? "") });
  }

  // 2. What is already copied.
  const done = new Map<string, string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("storage_backup_files")
      .select("bucket, path, source_version").order("bucket").order("path").range(from, from + 999);
    if (error) throw new Error(`storage_backup_files unreadable: ${error.message}`);
    for (const r of (data ?? []) as Array<{ bucket: string; path: string; source_version: string | null }>) {
      done.set(`${r.bucket}/${r.path}`, r.source_version ?? "");
    }
    if (!data || data.length < 1000) break;
  }
  const todo = candidates.filter((c) => {
    const have = done.get(`${c.bucket}/${c.path}`);
    return have === undefined || (c.version !== "" && have !== c.version);
  });
  if (todo.length === 0) return { copied: 0, pending: 0, failed: [] };

  // 3. Copy, up to the per-run cap.
  const backupsRoot = await driveEnsureFolder(token, driveRootId(), BACKUP_ROOT_FOLDER);
  const filesRoot   = await driveEnsureFolder(token, backupsRoot, STORAGE_FILES_FOLDER);
  const bucketDirs  = new Map<string, string>();
  const failed: string[] = [];
  let copied = 0;
  for (const c of todo.slice(0, STORAGE_FILES_PER_RUN)) {
    try {
      let dir = bucketDirs.get(c.bucket);
      if (!dir) { dir = await driveEnsureFolder(token, filesRoot, c.bucket); bucketDirs.set(c.bucket, dir) }
      const { data: blob, error } = await supabase.storage.from(c.bucket).download(c.path);
      if (error || !blob) throw new Error(error?.message ?? "empty download");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      // The path, flattened: Drive names may hold "/", but a name that LOOKS
      // like a path is easier to find by searching for the Storage key.
      const name = c.path.replace(/\//g, " - ");
      const up = await driveUploadFile(token, dir, name, blob.type || "application/octet-stream", bytes);
      const { error: recErr } = await supabase.from("storage_backup_files").upsert({
        bucket: c.bucket, path: c.path, source_version: c.version || null,
        drive_file_id: up.id, bytes: bytes.length, backed_up_at: new Date().toISOString(),
      }, { onConflict: "bucket,path" });
      if (recErr) throw new Error(`copied but not recorded: ${recErr.message}`);
      copied++;
    } catch (e) {
      failed.push(`${c.bucket}/${c.path}`);
      await log("warn", `storage file not copied: ${c.bucket}/${c.path} — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const pending = Math.max(0, todo.length - STORAGE_FILES_PER_RUN);
  await log("info", `storage files: ${copied} copied, ${failed.length} failed, ${pending} waiting`);
  return { copied, pending, failed };
}

// ─── Retention: 30 recent + one per month ───────────────────────────────────
// See KEEP_RECENT at the top. Works from backup_runs (each run records its Drive
// folder), never from a Drive listing: it deletes only folders this function
// made and recorded, and marks each row so a folder is never trashed twice.

async function pruneOldBackups(
  supabase: SupabaseClient, log: Logger, token: string, currentRunId: string | null,
): Promise<number> {
  const runs: Array<{ id: string; run_date: string; status: string; drive_folder_id: string; started_at: string }> = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("backup_runs")
      .select("id, run_date, status, drive_folder_id, started_at")
      .eq("kind", "backup")
      .not("drive_folder_id", "is", null)
      .is("pruned_at", null)
      .order("started_at", { ascending: false })
      .range(from, from + 999);
    if (error) throw new Error(`backup_runs unreadable: ${error.message}`);
    runs.push(...((data ?? []) as typeof runs));
    if (!data || data.length < 1000) break;
  }

  const keep = new Set<string>();
  // The most recent successful runs, newest first.
  for (const r of runs.filter((r) => r.status === "ok").slice(0, KEEP_RECENT)) keep.add(r.id);
  // The first successful run of each month (runs is newest-first, so the last
  // one seen for a month is its earliest).
  const firstOfMonth = new Map<string, string>();
  for (const r of runs) if (r.status === "ok") firstOfMonth.set(String(r.run_date).slice(0, 7), r.id);
  for (const id of firstOfMonth.values()) keep.add(id);
  if (currentRunId) keep.add(currentRunId);
  // Anything still running is not ours to touch.
  const doomed = runs.filter((r) => !keep.has(r.id) && r.status !== "running");
  // A failed run's half-folder is only removed once it is older than the newest
  // KEEP_RECENT successes — i.e. by the same rule, never sooner.

  let trashed = 0;
  for (const r of doomed.slice(0, PRUNE_PER_RUN)) {
    try {
      await driveTrashFile(token, r.drive_folder_id);
    } catch (e) {
      // Already gone by hand is the same outcome as trashed by us.
      const msg = e instanceof Error ? e.message : String(e);
      if (!/404|not ?found/i.test(msg)) {
        await log("warn", `retention: could not trash ${r.run_date}: ${msg}`);
        continue;
      }
    }
    const { error } = await supabase.from("backup_runs")
      .update({ pruned_at: new Date().toISOString() }).eq("id", r.id);
    if (error) await log("warn", `retention: trashed ${r.run_date} but could not mark it: ${error.message}`);
    trashed++;
  }
  if (trashed || doomed.length) {
    await log("info", `retention: ${trashed} old backup folder(s) to the Drive bin, ${Math.max(0, doomed.length - trashed)} left for later`,
      { kept: keep.size });
  }
  return trashed;
}
