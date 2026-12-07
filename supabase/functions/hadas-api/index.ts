import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { resolveInvoiceFolder, driveMoveFile, driveGetFolderLink, driveTrashFile } from "../_shared/drive-filing.ts";
import { SOURCE_LABEL_NAME, PROCESSED_LABEL_NAME, FAILED_LABEL_NAME } from "../_shared/ingest-labels.ts";
import { jobOk, jobFailed, isGoogleAuthError } from "../_shared/job-health.ts";
import { getGoogleAccessToken, googleConfigured } from "../_shared/google-auth.ts";
import { round2 } from "../_shared/vat.ts";
import { handleApiKeys, handleV1, type ViaApi } from "./v1.ts";
// The supplier ledger engine — byte-locked twin of src/lib/ledgerEngine.ts (see
// scripts/check-twins.mjs). Reconciling a statement here MUST use the same engine
// the screen and invoices-ingest use, or this function becomes a FOURTH copy of the
// balance rule — the exact failure spec/06-RULES.md §9 exists to prevent.
import { buildLedger, statementDiff, type ResetLike } from "../_shared/ledgerEngine.ts";
// The line-item text format, byte-locked twin of src/lib/lineItemsFormat.ts — used to
// put the stored prices back when an employee saves an item list she was shown
// without them (20261106000000_employee_line_items_mask).
import { linesToText, restoreStoredPrices, stripPrices } from "../_shared/lineItemsFormat.ts";
// The matching rules — Deno twin of src/lib/matching.ts (scripts/check-twins.mjs).
// POST /matching/run must decide exactly as the screens that explain its results,
// or Settings → התאמות would list a reason the job does not act on.
import {
  autoMatchPayments, matchDeliveries, returnForCredit, ambiguousCreditAlert, AMBIGUOUS_CREDIT_ALERT, RETURN_CREDITED_STATUS,
  RETURN_AWAITING_STATUS, RETURN_REJECTED_STATUS, returnState,
  MATCHING_START_KEY, PAY_AUTO_KEY, MATCHING_LAST_RUN_KEY,
  type DnLink, type InvoicePaymentLink, type PaymentReject,
} from "../_shared/matching.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-hadas-key",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
};

/**
 * A write whose failure must not pass in silence (29.11.2026). supabase-js
 * RETURNS a DB error, it does not throw — and a dozen follow-up writes in this
 * file (re-links, resets, alert closes, cleanups) were simply awaited and
 * forgotten, so a failed one left the data half-changed while the request
 * reported success. This writes the failure to system_logs — the owner's
 * "לוגי מערכת", not just the function console — and returns false so the
 * caller can add it to the reply's `warnings`.
 */
async function checkWrite(
  supabase: SupabaseClient,
  res: { error: { message: string; code?: string } | null },
  what: string,
  context: Record<string, unknown> = {},
): Promise<boolean> {
  if (!res.error) return true;
  console.error(`[hadas-api] ${what} failed: ${res.error.message}`);
  try {
    await supabase.from("system_logs").insert({
      source: "hadas-api", level: "error", message: `${what} failed: ${res.error.message}`,
      context: { ...context, action: what, ok: false, code: res.error.code ?? null },
    });
  } catch { /* the console line above is the last resort */ }
  return false;
}

/** The same, for a failure that is an exception (Drive, Gmail, Storage). */
async function logFailure(supabase: SupabaseClient, what: string, err: unknown, context: Record<string, unknown> = {}): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  await checkWrite(supabase, { error: { message } }, what, context);
  // A Drive/Gmail action from a screen that failed because Google refused the
  // token: the same single google_auth_failed alert the scheduled jobs raise.
  if (isGoogleAuthError(message)) await jobFailed(supabase, "hadas-api", message, { raiseFailing: false });
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function validateKey(key: string | null): boolean {
  const expectedKey = Deno.env.get("HADAS_API_KEY");
  return !!expectedKey && key === expectedKey;
}

// ─── Google Drive ─────────────────────────────────────────────────────────────
// Same OAuth identity as invoices-ingest (project-wide secrets). That identity
// uploaded the invoice files to Drive, so it is authorized to trash them.

// getGoogleAccessToken moved to ../_shared/google-auth.ts (imported at top).

// Extracts the Drive file id from a stored webViewLink / open?id= / uc?id= URL.
function driveFileIdFromLink(link: string | null): string | null {
  if (!link) return null;
  const m = link.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([\w-]+)/i);
  return m ? m[1] : null;
}

// driveTrashFile moved to ../_shared/drive-filing.ts (imported at top) — the
// weekly backup trashes folders through the very same helper.

// ─── Suppliers ────────────────────────────────────────────────────────────────
// Whitelist: id, name, hp, category, contact, email, phone, opening_balance, payment_arrangement, partial_return, notes, alt_names, linked_invoices
// Excluded (no DB column): opening_balance_date, status, paymentTerms, lastOrderDate, balance

async function createSupplier(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  const { name, hp, category, contact, email, phone, openingBalance, paymentArrangement, partialReturn, notes, force } = body;
  const altNames = cleanAltNames(body.alt_names ?? body.altNames);
  if (!name) return json({ error: "name is required" }, 400);

  // Gap #4 — dedup, surfaced to the UI (never silent). Unless `force` ("create anyway"),
  // check for an existing supplier by ח.פ then by fuzzy name. On a match, return it
  // (with name + hp) as { duplicate:true } WITHOUT creating or mutating — the UI asks the
  // user to "use existing" or "create anyway". (hp back-fill on confirm is the UI's job.)
  if (!force) {
    const normHp = normalizeHp(hp);
    const { data: existingRows } = await supabase.from("suppliers").select("id, name, hp, alt_names");
    const suppliers = (existingRows ?? []) as SupplierMatchRow[];
    let dup: SupplierMatchRow | null =
      normHp ? (suppliers.find(s => normalizeHp(s.hp) === normHp) ?? null) : null;
    if (!dup) dup = findBestSupplierRow(name as string, suppliers);
    if (dup) {
      return json({ duplicate: true, existing: { id: dup.id, name: dup.name, hp: dup.hp } }, 200);
    }
  }

  const { data, error } = await supabase.from("suppliers")
    .insert({
      name,
      hp:              hp       ?? null,
      category:        category ?? null,
      contact:         contact  ?? null,
      email:           email    ?? null,
      phone:           phone    ?? null,
      opening_balance: openingBalance ?? 0,
      payment_arrangement: paymentArrangement ?? false,
      // Only when set: a supplier created before the column's migration ran
      // would otherwise fail on a column that does not exist yet.
      ...(partialReturn ? { partial_return: true } : {}),
      notes:           notes    ?? null,
      alt_names:       altNames ?? [],
    })
    .select("id")
    .single();

  if (error || !data) return json({ error: error?.message }, 500);
  return json({ id: data.id }, 201);
}

async function updateSupplier(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const ALLOWED: Record<string, string> = {
    name:           "name",
    hp:             "hp",
    category:       "category",
    contact:        "contact",
    email:          "email",
    phone:          "phone",
    openingBalance: "opening_balance",
    paymentArrangement: "payment_arrangement",   // "בהסדר תשלום" flag — display-only balance exclusion (never mutates invoices/payments)
    partialReturn:  "partial_return",   // "החזר חלקי" — ingest files this supplier's new invoices under the month's החזר חלקי folder
    notes:          "notes",
    active:         "active",   // active/inactive toggle (deactivation replaces hard delete)
    needsDetails:   "needs_details",   // PART 3C: completing details clears the flag
    needs_details:  "needs_details",
  };
  const updates: Record<string, unknown> = {};
  for (const [key, col] of Object.entries(ALLOWED)) {
    if (body[key] !== undefined) updates[col] = body[key];
  }
  // alt_names was sent by the form since 19.08 and silently dropped here — the
  // whitelist comment above listed it, this map never did. Cleaned, not copied:
  // ingest matches every entry, so a blank or a repeat of the name is noise.
  const altNames = cleanAltNames(body.alt_names ?? body.altNames);
  if (altNames !== undefined) updates.alt_names = altNames;
  if (Object.keys(updates).length === 0) return json({ error: "No fields to update" }, 400);

  const { error } = await supabase.from("suppliers").update(updates).eq("id", id);
  if (error) return json({ error: error.message }, 500);

  // PART 3C: completing details (needs_details=false) resolves the supplier_incomplete
  // alert(s) for this supplier — same "resolved → hidden" super-rule as other alerts.
  const warnings: string[] = [];
  if (body.needs_details === false || body.needsDetails === false) {
    const ok = await checkWrite(supabase, await supabase.from("alerts")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("type", "supplier_incomplete")
      .eq("payload->>supplierId", id)
      .neq("status", "resolved"), "resolve supplier_incomplete alert", { supplierId: id });
    if (!ok) warnings.push("הפרטים נשמרו, אבל ההתראה 'ספק חדש — השלימי פרטים' לא נסגרה. אפשר לסמן אותה כטופלה ידנית.");
  }
  return json({ success: true, warnings });
}

// undefined = "not sent, leave the column alone"; [] = "cleared".
function cleanAltNames(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,\n]/) : [];
  const out: string[] = [];
  for (const v of list) {
    const t = String(v ?? "").trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

async function deleteSupplier(supabase: SupabaseClient, id: string): Promise<Response> {
  // A supplier is FK-referenced (RESTRICT) by five tables. Deleting one that still
  // has ANY dependent row throws a raw Postgres FK error that the UI surfaces as a
  // generic "can't load data" — so check them ALL up front and name what blocks it.
  const DEPENDENTS: { table: string; label: string }[] = [
    { table: "invoices",          label: "חשבוניות" },
    { table: "payments",          label: "תשלומים" },
    { table: "returns",           label: "החזרות" },
    { table: "delivery_notes",    label: "תעודות משלוח" },
    { table: "vendor_statements", label: "דפי ספק" },
  ];
  const blocking: string[] = [];
  for (const dep of DEPENDENTS) {
    const { count, error: cntErr } = await supabase.from(dep.table)
      .select("*", { count: "exact", head: true })
      .eq("supplier_id", id);
    // An unreadable count is not zero: a null used to pass the guard, and only
    // the foreign key stood between the delete and the records.
    if (cntErr) return json({ error: `לא ניתן לבדוק אם לספק יש ${dep.label} — הספק לא נמחק. (${cntErr.message})` }, 500);
    if (count && count > 0) blocking.push(dep.label);
  }
  if (blocking.length > 0) {
    return json({
      error: `לספק יש ${blocking.join(", ")} - יש להעביר או למחוק אותם קודם`,
      code:  "HAS_DEPENDENTS",
      blocking,
    }, 409);
  }

  const { error } = await supabase.from("suppliers").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// Merge two suppliers into one. `fromId` is REMOVED (deleted), `intoId` is KEPT.
// The actual mutation is the atomic merge_suppliers() Postgres function (one
// transaction, all-or-nothing) — this handler only validates, computes the preview
// counts, and (unless dryRun) invokes the RPC. Manager-only via the global role gate
// (POST /suppliers/merge is not in employeeMayAccess). See migration
// 20260720000000_merge_suppliers_rpc.sql.
async function mergeSuppliers(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  const fromId = body.fromId as string;
  const intoId = body.intoId as string;
  const dryRun = body.dryRun === true;
  if (!fromId || !intoId || fromId === intoId)
    return json({ error: "fromId and intoId (distinct) are required" }, 400);

  const { data: from } = await supabase.from("suppliers").select("id, name, hp, opening_balance, payment_arrangement").eq("id", fromId).maybeSingle();
  const { data: into } = await supabase.from("suppliers").select("id, name, hp").eq("id", intoId).maybeSingle();
  if (!from || !into) return json({ error: "Supplier not found", code: "NOT_FOUND" }, 404);

  // Preview: how many rows would move (same head-count pattern as deleteSupplier).
  const TABLES = ["invoices", "payments", "returns", "delivery_notes", "vendor_statements", "supplier_categories"] as const;
  const counts: Record<string, number> = {};
  for (const t of TABLES) {
    const { count } = await supabase.from(t).select("*", { count: "exact", head: true }).eq("supplier_id", fromId);
    counts[t] = count ?? 0;
  }
  const normHp = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
  const fromHp = normHp(from.hp), intoHp = normHp(into.hp);
  const hpCarryOver = !intoHp && !!fromHp;                          // kept card inherits removed card's ח.פ
  const hpConflict  = !!fromHp && !!intoHp && fromHp !== intoHp;    // different ח.פ → likely NOT the same vendor

  // What the merge would refuse, or would change in the kept card's balance —
  // shown BEFORE she confirms (second review, 01.12, ח4).
  const { count: resetCount } = await supabase.from("ledger_resets").select("id", { count: "exact", head: true }).eq("supplier_id", fromId);
  const blockers: string[] = [];
  if (Number(from.opening_balance ?? 0) !== 0) blockers.push(`יתרת פתיחה ${from.opening_balance}`);
  if (from.payment_arrangement) blockers.push("בהסדר תשלום");
  if ((resetCount ?? 0) > 0) blockers.push("איפוס כרטסת");
  // Same invoice numbers on both cards (the owner's rule: same amount → duplicate;
  // a different amount → an alert, both keep counting).
  const fromInv = await fetchAll(supabase, "invoices", "id, invoice_number, total_amount, is_duplicate, duplicate_ok", ["id"], q => q.eq("supplier_id", fromId));
  const intoInv = await fetchAll(supabase, "invoices", "id, invoice_number, total_amount, is_duplicate", ["id"], q => q.eq("supplier_id", intoId));
  const intoNums = new Map<string, unknown[]>();
  for (const k of intoInv) {
    if (k.is_duplicate || Number(k.total_amount ?? 0) < 0) continue;
    const n = String(k.invoice_number ?? "").trim(); if (!n) continue;
    intoNums.set(n, [...(intoNums.get(n) ?? []), k.total_amount]);
  }
  let sameNumberSameAmount = 0, sameNumberOtherAmount = 0;
  for (const f of fromInv) {
    // Same filter as merge_suppliers() itself (third review, ק-ד): a moved row
    // already marked duplicate_ok is not counted.
    if (f.is_duplicate || f.duplicate_ok || Number(f.total_amount ?? 0) < 0) continue;
    const amts = intoNums.get(String(f.invoice_number ?? "").trim()); if (!amts) continue;
    if (f.total_amount != null && amts.some(a => Number(a) === Number(f.total_amount))) sameNumberSameAmount++;
    else sameNumberOtherAmount++;
  }

  if (dryRun) {
    return json({
      preview: true,
      from: { id: from.id, name: from.name, hp: from.hp },
      into: { id: into.id, name: into.name, hp: into.hp },
      counts, hpCarryOver, hpConflict,
      blockers, sameNumberSameAmount, sameNumberOtherAmount,
      warnings: blockers.length
        ? [`אי אפשר למזג: לכרטיס "${from.name}" יש ${blockers.join(", ")}. יש לטפל בזה בכרטיס עצמו לפני המיזוג.`]
        : (sameNumberSameAmount + sameNumberOtherAmount > 0
          ? [`במיזוג: ${sameNumberSameAmount} חשבוניות עם מספר וסכום זהים יסומנו ככפולות, ${sameNumberOtherAmount} עם מספר זהה וסכום שונה יקבלו התראה.`]
          : undefined),
    });
  }

  const { data, error } = await supabase.rpc("merge_suppliers", { p_from: fromId, p_into: intoId });
  if (error) {
    // The function's own refusals carry their reason in words (MERGE_BLOCKED).
    const m = /MERGE_BLOCKED:\s*(.*)$/s.exec(error.message ?? "");
    if (m) return json({ error: m[1].trim(), code: "MERGE_BLOCKED" }, 409);
    return json({ error: error.message }, 500);
  }
  // Clashing numbers are flagged, not refused (20261201000000) — say so on screen.
  const dups = Number((data as Record<string, unknown> | null)?.duplicates_flagged ?? 0);
  const diff = Number((data as Record<string, unknown> | null)?.same_number_other_amount ?? 0);
  const warnings: string[] = [];
  if (dups > 0) warnings.push(`במיזוג ${dups === 1 ? "חשבונית אחת" : `${dups} חשבוניות`} עם מספר וסכום שכבר קיימים בכרטיס סומנו ככפולות. ההשוואה בהתראות.`);
  if (diff > 0) warnings.push(`במיזוג ${diff === 1 ? "חשבונית אחת" : `${diff} חשבוניות`} עם מספר שכבר קיים בכרטיס אבל בסכום שונה — שתיהן נספרות, ונפתחה התראה להשוואה.`);
  return json({ success: true, into: { id: into.id, name: into.name }, moved: data, warnings: warnings.length ? warnings : undefined });
}

// ─── Invoices ─────────────────────────────────────────────────────────────────
// Accepts camelCase from the frontend AND snake_case from N8N/direct calls.
// Fields removed: date (display string), emailId, uploadDate,
//                 duplicateFlag, duplicateNote (no DB columns for these).
// isPartialReturn WAS on that list — wrongly: `partial_return` is a real column
// (ingest writes it), so the invoice form's "החזר חלקי" box never saved.

function invoiceToRow(body: Record<string, unknown>): Record<string, unknown> {
  const row: Record<string, unknown> = {};

  // snake_case passthrough (N8N / direct API). Runs FIRST so the camelCase
  // mapping below can override it: a frontend edit ships BOTH representations —
  // the camelCase field the form mutates, plus the original snake_case key that
  // rides along from the row's ...r spread (see useInvoices load). The edited
  // frontend value must win, otherwise the update reverts to the stale value.
  const SNAKE = [
    "supplier_id", "supplier_name", "invoice_date", "invoice_number",
    "amount_before_vat", "vat_amount", "total_amount", "line_items",
    "sender_name", "email_sender", "drive_file_link", "drive_folder_link",
    "message_link", "received_at", "execution_log_url", "ai_confidence",
    "is_duplicate", "has_error", "status", "category",
    "invoice_type", "external_link", "error_reason", "html_content",
    "ai_missing_fields", "notes", "partial_return",
  ];
  for (const col of SNAKE) {
    if (body[col] !== undefined) row[col] = body[col];
  }

  // camelCase → DB snake_case (frontend). Runs SECOND and wins over SNAKE.
  const CAMEL: Record<string, string> = {
    supplierId:        "supplier_id",
    supplier:          "supplier_name",
    invoiceDate:       "invoice_date",
    invoiceNumber:     "invoice_number",
    category:          "category",
    amountBeforeVat:   "amount_before_vat",
    vat:               "vat_amount",
    amount:            "total_amount",
    lineDetails:       "line_items",
    notes:             "notes",
    senderName:        "sender_name",
    senderEmail:       "email_sender",
    driveFileLink:     "drive_file_link",
    monthFolderLink:   "drive_folder_link",
    originalEmailLink: "message_link",
    emailReceivedAt:   "received_at",
    n8nErrorLink:      "execution_log_url",
    decodeQuality:     "ai_confidence",
    status:            "status",
    isDuplicate:       "is_duplicate",
    // "Both are fine" in the duplicates dialog — exempts the row from the
    // one-number-per-supplier index (migration 20261129000000).
    duplicateOk:       "duplicate_ok",
    hasError:          "has_error",
    isPartialReturn:   "partial_return",
  };
  for (const [fe, db] of Object.entries(CAMEL)) {
    if (body[fe] !== undefined) row[db] = body[fe];
  }

  // `transferred_at` ("הועבר לרו״ח") is no longer written: the owner dropped the
  // mark on 28.11.2026. The column stays for the history it holds; nothing reads it.

  return row;
}

async function createInvoice(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  if (!body.supplier && !body.supplierId && !body.supplier_name && !body.supplier_id)
    return json({ error: "supplier is required" }, 400);

  const row = invoiceToRow(body);
  const { data, error } = await supabase.from("invoices").insert(row).select("id").single();
  if (error || !data) return json({ error: error?.message }, 500);
  return json({ id: data.id }, 201);
}

async function updateInvoice(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const row = invoiceToRow(body);
  if (Object.keys(row).length === 0) return json({ error: "No fields to update" }, 400);

  // When the invoice DATE changes, re-file the Drive copy into the correct
  // year/month folder using the SAME rules as ingest (../_shared/drive-filing),
  // and refresh the stored folder links. Best-effort: a Drive hiccup or missing
  // credentials must NEVER block the DB update (dev leaves GMAIL_* unset, so this
  // path is skipped there and verified in prod — see driveConfigured guard).
  //
  // החזר חלקי moves the file the same way: the month folder's "החזר חלקי"
  // subfolder (resolveInvoiceFolder), and back out when the mark is removed.
  let drive = "unchanged";
  // Where the file was, so a refused update can put it back (see below).
  let movedBack: { fileId: string; date: string; partial: boolean } | null = null;
  if (row.invoice_date !== undefined || row.partial_return !== undefined) {
    const { data: cur } = await supabase
      .from("invoices")
      .select("invoice_date, drive_file_link, partial_return")
      .eq("id", id)
      .maybeSingle();

    const oldDate    = String(cur?.invoice_date ?? "").slice(0, 10);
    const newDate    = row.invoice_date !== undefined ? String(row.invoice_date ?? "").slice(0, 10) : oldDate;
    const oldPartial = !!cur?.partial_return;
    const newPartial = row.partial_return !== undefined ? !!row.partial_return : oldPartial;
    const fileId  = driveFileIdFromLink(cur?.drive_file_link ?? null);
    const driveConfigured = googleConfigured();

    if (!newDate || (newDate === oldDate && newPartial === oldPartial)) {
      drive = "unchanged";                 // neither date nor החזר חלקי changing → nothing to move
    } else if (!fileId) {
      drive = "skipped_no_file";           // manual invoice / no Drive copy to move
    } else if (!driveConfigured) {
      drive = "skipped_no_creds";          // dev: Drive unset → skip gracefully
    } else {
      try {
        const token   = await getGoogleAccessToken();
        const target  = await resolveInvoiceFolder(token, newDate, newPartial);
        await driveMoveFile(token, fileId, target.fileFolderId);
        if (oldDate) movedBack = { fileId, date: oldDate, partial: oldPartial };
        const newLink = await driveGetFolderLink(token, target.monthFolderId);
        if (newLink) {
          // Mirror ingest: month_folder_link and drive_folder_link both point at
          // the (new) month folder.
          row.month_folder_link = newLink;
          row.drive_folder_link = newLink;
        } else {
          // The move succeeded but the folder-link lookup hiccupped (returned "").
          // Do NOT blank the columns — leave them at their prior value so the
          // invoice keeps showing a working link. (row.drive_folder_link keeps the
          // value the client round-tripped; month_folder_link is left untouched in
          // the DB by not adding it to `row`.)
          delete row.month_folder_link;
          delete row.drive_folder_link;
          console.warn("[updateInvoice] folder-link lookup empty after move — keeping prior link");
        }
        drive = "moved";
      } catch (e) {
        // Do NOT abort — a Drive failure must not strand the date edit.
        console.error("[updateInvoice] Drive re-file failed — skipping:", e instanceof Error ? e.message : e);
        await logFailure(supabase, "move invoice file in Drive after date change", e, { invoiceId: id });
        drive = "move_failed";
      }
    }
  }

  const { error } = await supabase.from("invoices").update(row).eq("id", id);
  if (error) {
    // The file moved first; a refused update must not leave it in the new
    // month's folder (review 01.12, finding 10). Put it back, best-effort.
    if (movedBack) {
      try {
        const token = await getGoogleAccessToken();
        const back = await resolveInvoiceFolder(token, movedBack.date, movedBack.partial);
        await driveMoveFile(token, movedBack.fileId, back.fileFolderId);
      } catch (e) {
        await logFailure(supabase, "move invoice file back after a refused update", e, { invoiceId: id });
      }
    }
    // The supplier + number index (20261129000000): say what it means.
    if (error.code === "23505") {
      return json({ error: "לספק הזה כבר יש חשבונית עם המספר הזה. אם זו אותה חשבונית — זו כפילות; אם לא, יש לבדוק את המספר." }, 409);
    }
    return json({ error: error.message }, 500);
  }
  return json({
    success: true, drive,
    warnings: drive === "move_failed"
      ? ["החשבונית עודכנה, אבל הקובץ שלה בדרייב לא הועבר לתיקיית החודש החדש. אפשר להעביר אותו ידנית בדרייב."]
      : [],
  });
}

/**
 * Clear the approval gate on one invoice.
 *
 * APPROVAL ONLY. Rejection is a DELETE — it removes the row, the Drive copy and
 * the alerts — and that already exists as deleteInvoice below. There is
 * deliberately no way to re-raise the flag from here: the gate is set by ingest
 * from the threshold in force at the time, and letting the UI put an invoice
 * back into "waiting" would invent a state nothing measured.
 */
async function approveInvoice(supabase: SupabaseClient, id: string): Promise<Response> {
  const { data, error } = await supabase
    .from("invoices")
    .update({ awaiting_approval: false })
    .eq("id", id)
    .select("id");
  if (error) return json({ error: error.message }, 500);
  // An id that matched nothing is a 404, not a success: the caller is about to
  // mark an alert resolved on the strength of this answer.
  if (!data || data.length === 0) return json({ error: "Invoice not found" }, 404);
  return json({ success: true });
}

async function updateInvoiceStatus(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const { status } = await req.json();
  if (!status) return json({ error: "status is required" }, 400);
  const { error } = await supabase.from("invoices").update({ status }).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// Full invoice deletion: Drive file → related alerts → Storage copy → DB row.
// Drive trashing is BEST-EFFORT: when Drive isn't configured (no GMAIL_* secrets,
// e.g. dev) or the trash call fails, we log and skip rather than abort — the
// invoice row and its alerts must still be removed. Alerts/Storage are best-effort too.
async function deleteInvoice(supabase: SupabaseClient, id: string, by: string): Promise<Response> {
  // The WHOLE row, not just the columns this function needs: it is written to
  // deletion_log as the record of what was removed (see below).
  const { data: inv, error: fetchErr } = await supabase.from("invoices")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (fetchErr) return json({ error: fetchErr.message }, 500);
  if (!inv)     return json({ error: "Invoice not found" }, 404);

  // Whatever went only half-right, said in the reply (shown by ServerWarnings).
  const warnings: string[] = [];
  // 1. Drive — trash the file. Skipped when there is no Drive copy (manual invoices)
  //    OR when Drive credentials aren't configured / the call fails (graceful skip).
  let drive = "skipped";
  const fileId = driveFileIdFromLink(inv.drive_file_link);
  const driveConfigured = googleConfigured();
  if (fileId && driveConfigured) {
    try {
      const token = await getGoogleAccessToken();
      await driveTrashFile(token, fileId);
      drive = "deleted";
    } catch (e) {
      // Do NOT abort — a Drive hiccup must not strand the invoice/alerts.
      console.error("[deleteInvoice] Drive trash failed — skipping:", e instanceof Error ? e.message : e);
      await logFailure(supabase, "trash deleted invoice's Drive file", e, { invoiceId: id, fileId });
      warnings.push("החשבונית נמחקה, אבל הקובץ שלה בדרייב לא הועבר לאשפה. אפשר למחוק אותו ידנית.");
      drive = "skip_failed";
    }
  } else if (fileId && !driveConfigured) {
    drive = "skipped_no_creds";
  }

  // 2. Alerts referencing this invoice (payload JSON keys; best-effort)
  let alerts = 0;
  try {
    const ors = [
      `payload->>invoiceId.eq.${id}`,
      `payload->>existingInvoiceId.eq.${id}`,
      `payload->>duplicateInvoiceId.eq.${id}`,
    ];
    if (inv.gmail_message_id) ors.push(`payload->>gmailMessageId.eq.${inv.gmail_message_id}`);
    const { data: deleted, error: alErr } = await supabase.from("alerts")
      .delete()
      .or(ors.join(","))
      .select("id");
    if (alErr) throw new Error(alErr.message);
    alerts = deleted?.length ?? 0;
  } catch (e) {
    console.error("[deleteInvoice] alerts cleanup failed:", e instanceof Error ? e.message : e);
    await logFailure(supabase, "delete the deleted invoice's alerts", e, { invoiceId: id });
    warnings.push("ההתראות של החשבונית שנמחקה לא נמחקו — אפשר לסמן אותן כטופלו.");
  }

  // 3. Storage preview copy (best-effort)
  if (inv.storage_url) {
    const { error: stErr } = await supabase.storage.from("documents").remove([inv.storage_url]);
    if (stErr) await checkWrite(supabase, { error: stErr }, "remove deleted invoice's Storage copy", { invoiceId: id, path: inv.storage_url });
  }

  // 3b. Delivery notes attached to this invoice. `delivery_note_invoices` cascades on
  //     the delete below, but a cascade only removes the LINK — it cannot know what
  //     state the note should land in, and a note left "closed" pointing at an
  //     invoice that no longer exists is a pair nobody can ever resolve.
  //     Rejecting a ₪20K invoice is exactly this path, so it is not a rare case.
  //     Captured BEFORE the delete, because afterwards the link rows are gone.
  const { data: linkedNotes } = await supabase.from("delivery_note_invoices")
    .select("delivery_note_id").eq("invoice_id", id);
  const orphanedNoteIds = ((linkedNotes ?? []) as Array<{ delivery_note_id: string }>)
    .map(r => String(r.delivery_note_id));

  // 4. The invoice row itself
  const { error } = await supabase.from("invoices").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);

  // 4a. The record that it happened (migration 20261129010000). After the delete,
  //     so a refused delete leaves no false entry; checked, but not fatal — the
  //     invoice IS gone, and failing the request now would invite a retry that
  //     finds nothing to delete.
  {
    const amount = inv.total_amount != null ? `₪${Number(inv.total_amount).toLocaleString("he-IL")}` : "ללא סכום";
    const { error: logErr } = await supabase.from("deletion_log").insert({
      deleted_by: by,
      table_name: "invoices",
      record_id:  String(id),
      summary:    `חשבונית ${inv.invoice_number || "ללא מספר"} · ${inv.supplier_name || inv.supplier_id || "ספק לא ידוע"} · ${amount} · ${inv.invoice_date || "ללא תאריך"}`,
      snapshot:   inv,
    });
    if (logErr) {
      await checkWrite(supabase, { error: logErr }, "record the deletion in deletion_log", { invoiceId: id });
      warnings.push("החשבונית נמחקה, אבל המחיקה לא נרשמה ביומן המחיקות.");
    }
  }

  // 4b. Re-derive each of those notes from what it STILL holds. A note that also
  //     carries another invoice is still paired (and closed); one
  //     left with none goes back to waiting for an invoice; one still waiting for
  //     goods stays waiting — withdrawing a bill does not make goods arrive.
  //     The empty shell an invoice opened (no goods, no number, no other invoice,
  //     no order behind it) is removed, as dismantlePipeline does: left alone it is
  //     a delivery that never happened.
  let notesReleased = 0;
  let shellsRemoved = 0;
  if (orphanedNoteIds.length > 0) {
    const { data: notes } = await supabase.from("delivery_notes")
      .select("id, stage, note_number, intake_source").in("id", orphanedNoteIds);
    for (const n of notes ?? []) {
      const noteId = String(n.id);
      if (n.intake_source === "invoice" && !n.note_number && n.stage === "awaiting_goods") {
        const [links, { data: orders }] = await Promise.all([
          linkedInvoiceIds(supabase, noteId),
          supabase.from("orders").select("id").eq("delivery_note_id", noteId).limit(1),
        ]);
        if (links.length === 0 && !(orders && orders.length > 0)) {
          const { error: shellErr } = await supabase.from("delivery_notes").delete().eq("id", noteId);
          if (!shellErr) { shellsRemoved++; continue; }
          await checkWrite(supabase, { error: shellErr }, "remove the empty delivery shell of a deleted invoice", { invoiceId: id, noteId });
        }
      }
      const res = await recomputeNoteStage(supabase, noteId);
      if (res.error) await logFailure(supabase, "re-derive a delivery note after its invoice was deleted", res.error, { invoiceId: id, noteId });
      else if (res.stage) notesReleased++;
    }
  }

  // 5. Duplicate cleanup: after deleting one of a duplicate pair, if exactly ONE
  //    invoice now remains sharing this invoice number, it is no longer a duplicate —
  //    clear its is_duplicate flag so the "כפילות" tag disappears. Prefer the
  //    (invoice_number, supplier_id) key; when supplier_id is NULL/empty (supplier not
  //    resolved), fall back to matching by invoice_number ALONE. Numberless invoices
  //    are skipped (they dedupe by storage_url, not number).
  let unflagged = 0;
  if (inv.invoice_number) {
    let q = supabase.from("invoices").select("id").eq("invoice_number", inv.invoice_number);
    if (inv.supplier_id) q = q.eq("supplier_id", inv.supplier_id);
    const { data: siblings } = await q;
    if (siblings && siblings.length === 1) {
      await checkWrite(supabase, await supabase.from("invoices").update({ is_duplicate: false }).eq("id", siblings[0].id),
        "clear the duplicate flag of the deleted invoice's twin", { invoiceId: id, siblingId: siblings[0].id });
      unflagged = 1;
    }
  }

  return json({ success: true, drive, alerts, unflagged, notesReleased, shellsRemoved, warnings });
}

// ─── Payments ─────────────────────────────────────────────────────────────────
// Whitelist: supplier_id (resolved from name if needed), amount, payment_type,
//            payment_date, reference, value_date, notes, status
// Excluded (no DB column): supplier (name stored in suppliers table, not here)

// (Exact-name lookup removed — supplier resolution now uses the SAME fuzzy name
//  matcher as the invoice ingest pipeline. See findBestSupplierRow below.)

function paymentToRow(body: Record<string, unknown>, supplierId: string | null): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (supplierId !== null)        row.supplier_id   = supplierId;
  if (body.amount     !== undefined) row.amount       = body.amount;
  if (body.type       !== undefined) row.payment_type = body.type;
  if (body.date       !== undefined) row.payment_date = body.date;
  if (body.ref        !== undefined) row.reference    = body.ref;
  if (body.valueDate  !== undefined) row.value_date   = body.valueDate || null;
  if (body.notes      !== undefined) row.notes        = body.notes;
  // A payment has no status but "בוטל" (owner, 28.11.2026): paid = the order was
  // given, even before the value date. Anything but "cancelled" is stored "paid".
  if (body.status     !== undefined) row.status       = body.status === "cancelled" ? "cancelled" : "paid";
  return row;
}

/**
 * The same payment, entered twice — ask, never block.
 *
 * The owner's rule: "אם קיים במערכת תשלום לאותו ספק עם אותו סכום ואותו תאריך
 * תשלום (התאריך שיורד בפועל, לא ביצוע התשלום) — להקפיץ שאלה."
 *
 * `value_date` and not `payment_date`, and that distinction is the whole rule:
 * two cheques written on one Tuesday for two different clearing dates are two
 * payments; two for the SAME clearing date and the same amount are almost
 * always one payment recorded twice.
 *
 * The effective value date is `value_date ?? payment_date`, because the screen
 * fills a blank value date with the payment date before sending (Payments.tsx)
 * and older rows may carry none at all. Comparing the stored column alone would
 * let exactly those rows through the check.
 *
 * Returns the twin, or null. Cancelled payments are not twins — cancelling one
 * and re-entering it is the ordinary correction.
 */
async function findTwinPayment(
  supabase: SupabaseClient, supplierId: string, amount: number, valueDate: string,
): Promise<Record<string, unknown> | null> {
  // Narrowed by the date in the query (the two `.or`s are ANDed): reading every
  // payment of the supplier was a list PostgREST cuts at 1000, and a twin past
  // the cut went unseen. A failed read is not "no twin" — it throws.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valueDate)) return null;   // nothing to compare a non-date to
  const { data, error } = await supabase.from("payments")
    .select("id, amount, payment_date, value_date, payment_type, reference, status")
    .eq("supplier_id", supplierId)
    // `.neq` alone drops rows whose status is NULL (SQL three-valued logic).
    .or("status.is.null,status.neq.cancelled")
    .or(`value_date.eq.${valueDate},payment_date.eq.${valueDate}`);
  if (error) throw new Error(`duplicate-payment check failed: ${error.message}`);
  const target = Math.abs(amount);
  return (data ?? []).find(p => {
    const theirs = String(p.value_date ?? p.payment_date ?? "");
    if (theirs !== valueDate) return false;
    // To the agora. A rounding difference is not the same payment, and a float
    // comparison on money is how a 0.01 gap becomes "not a duplicate".
    return Math.abs(Math.abs(Number(p.amount ?? 0)) - target) < 0.005;
  }) ?? null;
}

async function createPayment(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  if (!body.amount || !body.date) return json({ error: "amount and date are required" }, 400);

  let supplierId: string | null = null;
  if (body.supplier_id) {
    supplierId = body.supplier_id as string;
  } else if (body.supplier || body.hp) {
    // Auto-create (PART 3B): a payment for a supplier that does not exist yet
    // creates one from whatever is available (name and/or ח.פ), flagged incomplete.
    supplierId = await resolveOrCreateSupplier(supabase, body.supplier as string | undefined, body.hp as string | undefined);
  }

  // ── Is this the same payment again? ──────────────────────────────────────
  //
  // Asked BEFORE anything is written, and answered with a question rather than
  // an error: two identical payments do exist — two cheques handed to one
  // supplier for one clearing date — so a person decides. Same shape as the
  // goods intake's "כבר יש תעודה ממתינה": nothing has happened yet, so the call
  // is safe to repeat with `force: true`.
  const force = body.force === true || body.forceNew === true;
  const effectiveValueDate = String(body.valueDate || body.value_date || body.date || "");
  if (!force && supplierId && effectiveValueDate) {
    const twin = await findTwinPayment(supabase, supplierId, Number(body.amount), effectiveValueDate);
    if (twin) {
      return json({
        success: false, needsChoice: true,
        duplicate: {
          id:        String(twin.id),
          amount:    twin.amount,
          date:      twin.payment_date,
          valueDate: twin.value_date ?? twin.payment_date,
          type:      twin.payment_type,
          ref:       twin.reference,
        },
      }, 200);
    }
  }

  const row = paymentToRow(body, supplierId);
  const { data, error } = await supabase.from("payments").insert(row).select("id").single();
  if (error || !data) return json({ error: error?.message }, 500);
  return json({ id: data.id }, 201);
}

async function updatePayment(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();

  let supplierId: string | null = null;
  if (body.supplier_id) {
    supplierId = body.supplier_id as string;
  } else if (body.supplier || body.hp) {
    // Auto-create (PART 3B): same as createPayment — resolve by ח.פ/name or create.
    supplierId = await resolveOrCreateSupplier(supabase, body.supplier as string | undefined, body.hp as string | undefined);
  }

  const row = paymentToRow(body, supplierId);
  if (Object.keys(row).length === 0) return json({ error: "No fields to update" }, 400);

  // `cancelled_at` follows `status` — the same pair cancelPayment writes. Without
  // this, an edit back to an active status left the cancel stamp behind, and an
  // edit TO cancelled had none. An edit that keeps it cancelled keeps the original.
  if (row.status !== undefined) {
    if (row.status === "cancelled") {
      const { data: cur } = await supabase.from("payments")
        .select("status, cancelled_at").eq("id", id).maybeSingle();
      if (!(cur?.status === "cancelled" && cur?.cancelled_at)) row.cancelled_at = new Date().toISOString();
    } else {
      row.cancelled_at = null;
    }
  }

  const { error } = await supabase.from("payments").update(row).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

async function cancelPayment(supabase: SupabaseClient, id: string): Promise<Response> {
  const { error } = await supabase.from("payments").update({
    status: "cancelled",
    cancelled_at: new Date().toISOString(),
  }).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// Stamps bizbox_exported_at on the given payments so they are never exported
// to BizBox again. Touches ONLY the stamp — status is deliberately unchanged
// (pending payments must keep appearing in upcoming payments until paid).
// The .is() guard preserves the original stamp if an id is sent twice.
async function markBizboxExported(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((x) => typeof x === "string"))
    return json({ error: "ids must be a non-empty array of payment ids" }, 400);

  const { data, error } = await supabase.from("payments")
    .update({ bizbox_exported_at: new Date().toISOString() })
    .in("id", ids)
    .is("bizbox_exported_at", null)
    .select("id");
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, count: data?.length ?? 0 });
}

// Hard delete — distinct from the cancel flow (status='cancelled'), which is
// reversible. Removes the row entirely.
async function deletePayment(supabase: SupabaseClient, id: string): Promise<Response> {
  const { error } = await supabase.from("payments").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// ─── Delivery Notes ───────────────────────────────────────────────────────────
// updateDeliveryNote whitelist: status, invoice_id, amount, date, supplier_name
// Excluded (no DB column): notes, isoDate

async function createDeliveryNote(req: Request, supabase: SupabaseClient, role = "manager"): Promise<Response> {
  const body = await req.json();
  // An employee does not enter amounts (second review, 01.12, ק11): a figure she
  // types is ignored, and prices are taken out of her item list. Otherwise this
  // route was a slow way to probe an invoice's total through the suggestions.
  if (role !== "manager") {
    delete body.amount; delete body.amount_before_vat; delete body.vat_amount;
    if (typeof body.line_items === "string") body.line_items = stripPrices(body.line_items);
    // Nor does she say where a note came from (third review, ק-א). "email" is
    // the supplier's own document — set only by ingest; from her it would get
    // around the email-note guards (supplier change, /pair). Her doors are the
    // hand, the camera and the handwritten sheet.
    const src = String(body.intake_source ?? body.intakeSource ?? "manual");
    body.intake_source = ["manual", "photo", "sheet"].includes(src) ? src : "manual";
    delete body.intakeSource;
  }
  const { supplier_name, note_number, date, amount, amount_before_vat, vat_amount, line_items, source_email, received_at } = body;
  // The photographed page, when the sheet path filed one. Without this the
  // reading survives and the document it came from does not.
  const storageUrl = body.storage_url ?? body.storageUrl ?? null;
  // A MANUAL goods receipt has only a supplier + item list — no delivery-note number
  // and often no amount. Email-ingested notes pass the full set. Require only the
  // supplier; default the rest. No gmail_message_id → the row reads as source='manual'.
  if (!supplier_name && !body.supplier_id)
    return json({ error: "supplier is required" }, 400);

  // Auto-create (PART 3B): resolve by ח.פ / name, else create a supplier flagged incomplete.
  const supplierId = body.supplier_id
    ? String(body.supplier_id)
    : await resolveOrCreateSupplier(supabase, supplier_name, body.hp as string | undefined);
  if (!supplierId) return json({ error: "Failed to resolve/create supplier" }, 500);

  // ── Is this delivery already in the system? ───────────────────────────────
  //
  // The ordinary case, and the one the owner drew: the supplier's note or his
  // invoice reached the mailbox BEFORE the goods reached the door. Inserting a
  // fresh row regardless produced two records of one physical delivery — the same
  // duplication fixed on the order path, still open here, and this is the path
  // employees use most.
  //
  // Two shapes of candidate, and they resolve differently:
  //   awaiting_invoice — his note arrived by email. Same delivery: fill in what
  //                      the employee saw and leave the stage alone.
  //   awaiting_goods   — his INVOICE arrived first and opened a chain. The goods
  //                      just closed that gap, so with an invoice already attached
  //                      the pair is complete: in_ledger (a link is final).
  //
  // Nothing is adopted automatically. Two deliveries from one supplier in a week
  // are ordinary, and a silent merge loses a shipment while a duplicate only shows
  // one — of the two errors, only the visible one can be corrected.
  const adoptId  = body.delivery_note_id ?? body.deliveryNoteId ?? null;
  const forceNew = body.force_new === true || body.forceNew === true;

  if (!adoptId && !forceNew) {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const { data: waiting } = await supabase.from("delivery_notes")
      .select("id, note_number, date, stage, supplier_name, intake_source")
      .eq("supplier_id", supplierId)
      .in("stage", ["awaiting_invoice", "awaiting_goods"])
      .gte("date", since)
      .order("date", { ascending: false })
      .limit(10);
    if (waiting && waiting.length > 0) {
      // Nothing has happened yet, so the call is safe to repeat with an answer.
      return json({ success: false, needsChoice: true, candidates: await withCandidateExtras(supabase, waiting) }, 200);
    }
  }

  if (adoptId) {
    const { data: target } = await supabase.from("delivery_notes")
      .select("id, stage, intake_source, line_items, note_number, amount, " +
              "amount_before_vat, vat_amount, storage_url")
      .eq("id", String(adoptId)).maybeSingle();
    if (!target) return json({ error: "That delivery no longer exists" }, 409);

    // What the employee saw, added to what the document said. ONLY what she
    // actually sent: the previous version wrote `?? null` and `?? "manual"` into
    // both columns on every adopt, so confirming that an emailed note was the
    // delivery in hand erased the two things the row knew about itself — who took
    // it, and that it came from the supplier's own document. The row then read
    // "הקלדה" while holding a document, which is precisely the provenance the
    // owner asked to be able to see.
    const patch: Record<string, unknown> = {};
    const adoptEmployee = body.employee_id ?? body.employeeId ?? null;
    if (adoptEmployee) patch.employee_id = adoptEmployee;
    // The door stays the door the ROW came through. Joining an emailed note at
    // the counter does not turn it into a typed receipt — the supplier's document
    // is still what the row is made of. Filled only when the target never named a
    // door at all.
    const adoptSource = body.intake_source ?? body.intakeSource ?? "manual";
    if (!target.intake_source) patch.intake_source = adoptSource;
    // ── What the counter may overwrite ──────────────────────────────────────
    //
    // The comments here always said "only fills a hole" and the code wrote every
    // field unconditionally. So confirming that the emailed note was the delivery
    // in hand replaced the supplier's own item table, his figure and his file
    // with a reading taken beside the pallet: the row kept its number and lost
    // its evidence.
    //
    // The line is whether the target holds a DOCUMENT.
    // An emailed or photographed note does, so what it says wins and the counter
    // only fills gaps. A shell — the row an order or an invoice opened — holds a
    // placeholder: the order's description and a zero, written before anyone had
    // seen the goods. There, what actually arrived is the better record and
    // replaces it.
    const targetHasDocument =
      ["email", "photo", "sheet"].includes(String(target.intake_source ?? "")) ||
      !!target.storage_url;
    const canFill = (current: unknown) =>
      !targetHasDocument || current === null || current === undefined || current === "";

    if (line_items  && canFill(target.line_items))  patch.line_items  = line_items;
    if (note_number && canFill(target.note_number)) patch.note_number = note_number;
    // All three, not just the total: the typed grid is priced per unit and BEFORE
    // VAT, so a row that keeps only `amount` cannot say whether the figure on it
    // includes the tax — which is precisely the question the owner asks before
    // she pays. Same hole rule as everything else here.
    const safeAmount = storableAmount(amount);
    if (safeAmount !== null && canFill(target.amount)) patch.amount = safeAmount;
    const safeNet = storableAmount(amount_before_vat);
    if (safeNet !== null && canFill(target.amount_before_vat)) patch.amount_before_vat = safeNet;
    const safeVat = storableAmount(vat_amount);
    if (safeVat !== null && canFill(target.vat_amount)) patch.vat_amount = safeVat;
    // The document itself is the one field that is hole-only in every case: a
    // photograph never displaces a file that is already on the row.
    if (storageUrl && !target.storage_url) patch.storage_url = storageUrl;
    // Goods have now been seen, so a row that was waiting for them moves on — but
    // to WHERE depends on what it already holds: an invoice-first chain is
    // complete (a link is final), an order's shell still waits for its invoice.
    // recomputeNoteStage reads the links and writes the legacy mirror with the stage.
    if (Object.keys(patch).length > 0) {
      const { error: updErr } = await supabase.from("delivery_notes")
        .update(patch).eq("id", String(adoptId));
      if (updErr) return json({ error: updErr.message }, 500);
    }
    if (target.stage === "awaiting_goods") {
      const res = await recomputeNoteStage(supabase, String(adoptId), { goodsArrived: true });
      if (res.error) return json({ error: res.error }, 500);
      // The goods were recorded INTO an order's row: that order has arrived (and
      // the customer orders it carries). Before, it stayed "בדרך" with a 👍 beside
      // goods already in the system.
      const arriveErr = await arriveOrdersOnNote(supabase, String(adoptId));
      if (arriveErr) return json({ error: arriveErr }, 500);
    }
    return json({ id: adoptId, adopted: true }, 200);
  }

  const { data: note, error: noteErr } = await supabase.from("delivery_notes")
    .insert({
      supplier_id: supplierId,
      supplier_name:     supplier_name     ?? null,
      note_number:       note_number       ?? "",   // NOT NULL; manual receipts have no number
      date:              date              ?? new Date().toISOString().slice(0, 10),
      // null, not 0 — "not known" and "cost nothing" are different claims, and
      // an unstorable figure is dropped rather than taking the row down with it.
      amount:            storableAmount(amount),
      amount_before_vat: storableAmount(amount_before_vat),
      vat_amount:        storableAmount(vat_amount),
      line_items:        line_items        ?? null,
      source_email:      source_email      ?? null,
      received_at:       received_at       ?? null,
      storage_url:       storageUrl,
      status: "pending",
      // Goods are in hand and no invoice is attached — the pipeline's starting state.
      stage: "awaiting_invoice" satisfies PipelineStage,
      // Who physically took the delivery. The UI has always sent this; it used to be
      // dropped here because the column did not exist (added 20260823000000).
      employee_id:   body.employee_id ?? body.employeeId ?? null,
      // How the row was made. 'manual' is the honest default for this endpoint —
      // the camera path passes 'photo' explicitly; email ingest inserts directly.
      intake_source: body.intake_source ?? body.intakeSource ?? "manual",
    })
    .select("id").single();

  if (noteErr || !note) return json({ error: "Failed to create delivery note", details: noteErr?.message }, 500);
  return json({ id: note.id }, 201);
}

async function getDeliveryNotes(req: Request, supabase: SupabaseClient, url: URL): Promise<Response> {
  const supplierId = url.searchParams.get("supplier_id");
  const status = url.searchParams.get("status");

  // Paged: with no filter this is the whole table, and PostgREST stops at 1000.
  const out: DbRow[] = [];
  for (let from = 0; ; from += 1000) {
    let query = supabase.from("delivery_notes").select("*").order("date", { ascending: false }).order("id");
    if (supplierId) query = query.eq("supplier_id", supplierId);
    if (status)     query = query.eq("status", status);
    const { data, error } = await query.range(from, from + 999);
    if (error) return json({ error: error.message }, 500);
    out.push(...((data ?? []) as DbRow[]));
    if (!data || data.length < 1000) break;
  }
  return json(out);
}

async function updateDeliveryNote(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const updates: Record<string, unknown> = {};
  if (body.status          !== undefined) updates.status        = body.status;
  if (body.invoiceId       !== undefined) updates.invoice_id    = body.invoiceId;
  if (body.linkedInvoiceId !== undefined) updates.invoice_id    = body.linkedInvoiceId;
  if (body.amount          !== undefined) updates.amount        = body.amount;
  if (body.date            !== undefined) updates.date          = body.date;
  if (body.supplierName    !== undefined) updates.supplier_name = body.supplierName;
  // "שינוי ספק" — reassigning a delivery whose supplier was read wrong. The id and
  // the NAME move together, resolved server-side from the id, exactly as the
  // invoice screen does: a row showing one supplier and belonging to another is
  // the specific defect that free-text supplier fields kept producing. Sending a
  // name alongside is therefore ignored; the id decides.
  if (body.supplierId      !== undefined) {
    updates.supplier_id = body.supplierId || null;
    const { data: sup } = await supabase
      .from("suppliers").select("name").eq("id", body.supplierId).maybeSingle();
    if (sup?.name) updates.supplier_name = sup.name;
  }
  // PIECE 2 — manual↔arrived match correction: the matched arrived note's document +
  // number are copied onto the manual row (mirrors Returns storing the credit-note doc
  // in drive_file_link). Setting them = confirm/override; clearing = unmatch.
  if (body.driveFileLink   !== undefined) updates.drive_file_link = body.driveFileLink;
  if (body.noteNumber      !== undefined) updates.note_number     = body.noteNumber;
  // Pipeline columns. `stage` is normally moved by link/unlink/approve rather than
  // written directly, but the screen must be able to correct a state by hand — §6.f
  // is explicit that a suggested match is always overridable from the page.
  if (body.stage           !== undefined) updates.stage         = body.stage;
  if (body.employeeId      !== undefined) updates.employee_id   = body.employeeId || null;
  if (body.intakeSource    !== undefined) updates.intake_source = body.intakeSource;
  // `notes` has its own narrow route (PUT /delivery-notes/:id/notes), open to
  // employees, and is accepted here too now that the column exists —
  // 20260914010000. The old comment said it was excluded because there was
  // nowhere to put it; there is.
  if (body.notes           !== undefined) updates.notes         = body.notes;

  if (Object.keys(updates).length === 0) return json({ error: "No fields to update" }, 400);
  const { error } = await supabase.from("delivery_notes").update(updates).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

async function deleteDeliveryNote(supabase: SupabaseClient, id: string, by = "unknown"): Promise<Response> {
  const { data: row } = await supabase.from("delivery_notes").select("*").eq("id", id).maybeSingle();
  const { error } = await supabase.from("delivery_notes").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  if (row) await logDeletion(supabase, by, "delivery_notes", row,
    `תעודה ${row.note_number || "ללא מספר"} · ${row.supplier_name || row.supplier_id || "ספק לא ידוע"} · ${row.date || "ללא תאריך"}`);
  return json({ success: true });
}

/**
 * One row in deletion_log (20261129010000) — the record of what was removed,
 * whole. Checked and logged, never fatal: the row IS gone, and failing the
 * request now would invite a retry that finds nothing to delete.
 */
async function logDeletion(supabase: SupabaseClient, by: string, table: string, row: DbRow, summary: string): Promise<void> {
  const { error } = await supabase.from("deletion_log").insert({
    deleted_by: by, table_name: table, record_id: String(row.id), summary, snapshot: row,
  });
  if (error) await checkWrite(supabase, { error }, "record the deletion in deletion_log", { table, id: row.id });
}

// PIECE 2 — auto-match an ARRIVED (email) delivery note to a manual goods receipt.
// Rule (mirrors §2a matching): same supplier; pick the most recent UNMATCHED manual
// receipt (source='manual' → no gmail_message_id; not yet linked → no drive_file_link).
// On match, copy the arrived note's document link + number onto the manual row — the
// same soft-link Returns uses (matched row stores the counterpart's drive_file_link),
// so the manual row's "הצג מסמך מספק" button opens the supplier's document. AI-suggested;
// the user can confirm/override/unmatch via updateDeliveryNote (drive_file_link/note_number).
async function matchDeliveryNote(supabase: SupabaseClient, arrivedId: string): Promise<Response> {
  const { data: arrived } = await supabase.from("delivery_notes")
    .select("id, supplier_id, note_number, drive_file_link, gmail_message_id")
    .eq("id", arrivedId).maybeSingle();
  if (!arrived) return json({ error: "Arrived note not found" }, 404);
  if (!arrived.gmail_message_id) return json({ error: "Not an arrived (email) note" }, 400);

  const { data: candidates } = await supabase.from("delivery_notes")
    .select("id, drive_file_link")
    .eq("supplier_id", arrived.supplier_id)
    .is("gmail_message_id", null)                 // manual receipts only
    .order("date", { ascending: false });
  const manual = (candidates ?? []).find(c => !c.drive_file_link);   // not already linked
  if (!manual) return json({ success: true, matched: null });

  const { error } = await supabase.from("delivery_notes")
    .update({ drive_file_link: arrived.drive_file_link, note_number: arrived.note_number })
    .eq("id", manual.id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, matched: manual.id });
}

// ─── The goods pipeline state machine (spec ch. 6) ────────────────────────────
//
//   סחורה → חשבונית → אישור → בכרטסת
//
// `delivery_notes.stage` is the state; `delivery_note_invoices` is the link, and it
// is many-to-many because ONE invoice routinely covers several deliveries (a
// consolidated supplier) and, rarely, one delivery is split across invoices.
//
// The legacy `status` column and the single `invoice_id` are still WRITTEN here, as
// a mirror, because screens and scripts still read them. They are no longer the
// truth: stage and the link table are. Dropping the mirror is a later, separate step.
// No "awaiting_approval" (owner, 28.11): a linked note is final.
type PipelineStage = "awaiting_goods" | "awaiting_invoice" | "in_ledger";

/** Which invoices is this delivery note attached to? */
async function linkedInvoiceIds(supabase: SupabaseClient, noteId: string): Promise<string[]> {
  // THROWS on a read error. An empty list means "this note holds no invoice", and
  // callers act on that: re-derive the stage to awaiting_invoice, clear the
  // invoice_id mirror, delete a "shell". A failed read must never look like that.
  const { data, error } = await supabase.from("delivery_note_invoices")
    .select("invoice_id").eq("delivery_note_id", noteId);
  if (error) throw new Error(`delivery_note_invoices read failed: ${error.message}`);
  return ((data ?? []) as Array<{ invoice_id: string }>).map(r => String(r.invoice_id));
}

/** The legacy `status` mirror for a stage. Read by DeliveryNotes.tsx `normalizeStatus`. */
function legacyStatusFor(stage: PipelineStage, linkCount: number): string {
  switch (stage) {
    case "in_ledger":         return "archived";
    case "awaiting_invoice":  return "unlinked";
    case "awaiting_goods":    return linkCount > 0 ? "linked" : "pending";
  }
}

/**
 * Derive a note's stage from what it ACTUALLY holds, and write it with both mirrors.
 *
 * One rule, used by every handler that changes a note's links, its receipt mark or
 * its goods, so no handler can decide the stage by its own private logic:
 *
 *   still waiting for goods (and the caller does not say they arrived)
 *                                        → awaiting_goods. Nothing here makes goods
 *                                          appear; only a person saying so does.
 *   has invoices                         → in_ledger  (a link is final — owner, 28.11;
 *                                          there is no approval step any more)
 *   no invoices, settled by a receipt    → in_ledger
 *   no invoices                          → awaiting_invoice
 *
 * `goodsArrived` is passed by the routes that ARE the witness (an order marked
 * arrived, a counter adopting a row); everywhere else an awaiting_goods row stays.
 */
async function recomputeNoteStage(
  supabase: SupabaseClient, noteId: string, opts: { goodsArrived?: boolean } = {},
): Promise<{ stage: PipelineStage | null; remaining: number; error?: string }> {
  const { data: note, error: readErr } = await supabase.from("delivery_notes")
    .select("id, stage, invoice_id, receipt_settled_at").eq("id", noteId).maybeSingle();
  if (readErr) return { stage: null, remaining: 0, error: readErr.message };
  if (!note)   return { stage: null, remaining: 0 };

  let links: string[];
  try { links = await linkedInvoiceIds(supabase, noteId); }
  catch (e) { return { stage: null, remaining: 0, error: e instanceof Error ? e.message : String(e) }; }
  let stage: PipelineStage;
  if (note.stage === "awaiting_goods" && !opts.goodsArrived) {
    stage = "awaiting_goods";
  } else if (links.length > 0) {
    stage = "in_ledger";
  } else {
    stage = note.receipt_settled_at ? "in_ledger" : "awaiting_invoice";
  }

  // The single-link mirror keeps its current value while that link survives.
  const current = note.invoice_id ? String(note.invoice_id) : null;
  const mirror  = current && links.includes(current) ? current : (links[0] ?? null);
  const { error } = await supabase.from("delivery_notes")
    .update({ stage, status: legacyStatusFor(stage, links.length), invoice_id: mirror })
    .eq("id", noteId);
  if (error) return { stage: null, remaining: links.length, error: error.message };
  return { stage, remaining: links.length };
}

/**
 * Move every invoice link from one note to another (deduped by the composite key),
 * then drop the source's links. Used when one row replaces another, so the bills
 * it carried are not lost with it.
 */
async function moveNoteLinks(
  supabase: SupabaseClient, fromId: string, toId: string,
): Promise<string | null> {
  const { data: links, error: readErr } = await supabase.from("delivery_note_invoices")
    .select("invoice_id, created_by, matched_by").eq("delivery_note_id", fromId);
  if (readErr) return readErr.message;
  // How the link was made travels with it.
  type MovedLink = { invoice_id: string; created_by: string | null; matched_by: string | null };
  const rows = ((links ?? []) as MovedLink[])
    .map(l => ({
      delivery_note_id: toId, invoice_id: String(l.invoice_id), created_by: l.created_by ?? null,
      matched_by: l.matched_by ?? null,
    }));
  if (rows.length > 0) {
    const { error: insErr } = await supabase.from("delivery_note_invoices")
      .upsert(rows, { onConflict: "delivery_note_id,invoice_id", ignoreDuplicates: true });
    if (insErr) return insErr.message;
  }
  const { error: delErr } = await supabase.from("delivery_note_invoices")
    .delete().eq("delivery_note_id", fromId);
  return delErr ? delErr.message : null;
}

/** `2026-09-14` → `14/09/2026`. Israeli order, for a message a person reads. */
function isoToHe(iso: string): string {
  const [y, m, d] = iso.split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

/**
 * The date the chain STARTED, when an order started it.
 *
 * The owner's rule: "כשנפתח פייפליין עם הזמנה אסור לקשר אליו חשבונית עם תאריך
 * מוקדם יותר — זה לא הגיוני." An invoice written before anyone had even ordered
 * the goods cannot be the invoice for them.
 *
 * ⚠️ Read from the ORDER, never from `delivery_notes.date`. `markOrderArrived`
 * overwrites the row's date with the arrival date, so comparing against the row
 * would reject a perfectly good invoice that arrived between the order and the
 * delivery — the common case, not an edge one.
 *
 * The EARLIEST order, because several orders (a restock and the customer orders
 * riding on it) can point here; the chain began at the first of them.
 *
 * `null` when no order opened this chain — then there is nothing to enforce and
 * the rule does not apply.
 */
async function chainOrderDate(
  supabase: SupabaseClient, noteId: string,
): Promise<string | null> {
  const { data } = await supabase.from("orders")
    .select("date").eq("delivery_note_id", noteId)
    .order("date", { ascending: true }).limit(1);
  const d = data?.[0]?.date;
  return d ? String(d) : null;
}

async function linkDeliveryNote(
  req: Request, supabase: SupabaseClient, id: string, actor?: string,
): Promise<Response> {
  const { invoice_id } = await req.json();
  if (!invoice_id) return json({ error: "invoice_id is required" }, 400);

  const { data: inv } = await supabase.from("invoices")
    .select("id, invoice_date, invoice_number").eq("id", invoice_id).maybeSingle();
  if (!inv) return json({ error: "Invoice not found" }, 404);

  // ── An invoice cannot predate the order it is supposed to be for ─────────
  //
  // Refused rather than warned, because the owner ruled it out ("זה לא הגיוני")
  // and because the honest fix is usually the ORDER's date: an order recorded a
  // few days after it was phoned in carries the day it was typed, not the day it
  // was placed. So the message names both dates and points at the thing that is
  // actually wrong, instead of offering a way around it.
  const orderDate = await chainOrderDate(supabase, id);
  if (orderDate && inv.invoice_date && String(inv.invoice_date) < orderDate) {
    return json({
      error: `חשבונית מ-${isoToHe(String(inv.invoice_date))} מוקדמת מההזמנה ` +
             `(${isoToHe(orderDate)}) ולכן אינה יכולה להיות עליה. ` +
             `אם ההזמנה נרשמה באיחור — תקני את תאריך ההזמנה ונסי שוב.`,
      code: "INVOICE_BEFORE_ORDER",
      invoiceDate: inv.invoice_date, orderDate,
    }, 409);
  }

  // A link is final (owner, 28.11) — no approval step; a mistake is undone with
  // "ביטול קישור". Who linked comes from the JWT, never from the body.
  const { error: linkErr } = await supabase.from("delivery_note_invoices")
    .upsert(
      {
        delivery_note_id: id, invoice_id, created_by: actor ?? null,
        matched_by: "manual",
      },
      { onConflict: "delivery_note_id,invoice_id" },
    );
  if (linkErr) return json({ error: linkErr.message }, 500);

  // The stage is DERIVED: an invoice attached to a row still waiting for goods
  // leaves it waiting — goodsArrivedWithInvoice is the witness for that step,
  // not the link.
  const { stage, error } = await recomputeNoteStage(supabase, id);
  if (error) return json({ error }, 500);
  return json({ success: true, stage });
}

/**
 * "הסחורה הגיעה עם החשבונית" — the invoice IS the record of what arrived.
 *
 * The owner's rule, and it removes real friction from the counter: "אם משלוח
 * הגיע עם חשבונית זה נחשב כקליטת סחורה, אין צורך לקלוט בנוסף, זה מעיק עליהם. רק
 * אם יש בעיה הן רושמות הערה." Most deliveries in the shop arrive with the
 * supplier's invoice in the box; asking someone to type a grid describing a
 * document that is already attached is asking her to copy it out by hand.
 *
 * A PERSON says it, and that is the whole design: a link alone never moves a row
 * that is still waiting for goods, because "בכרטסת" on a delivery nobody
 * witnessed is the system asserting something it cannot know. This route is the
 * witness — one click that says the goods came with the invoice.
 *
 * Employees may call it: it is a statement about goods, made by whoever took
 * them in, and it carries no figure.
 */
async function goodsArrivedWithInvoice(
  supabase: SupabaseClient, noteId: string,
): Promise<Response> {
  const { data: note } = await supabase.from("delivery_notes")
    .select("id, stage").eq("id", noteId).maybeSingle();
  if (!note) return json({ error: "Delivery not found" }, 404);

  // Only from "waiting for goods". Anywhere else the goods are already recorded,
  // and re-stating it would drag a row backwards or forwards past a step.
  if (note.stage !== "awaiting_goods")
    return json({ error: "השורה כבר אינה ממתינה לסחורה" }, 409);

  // An invoice must actually be attached — the claim is that THIS document is
  // the record, so without one there is nothing to stand on.
  const attached = await linkedInvoiceIds(supabase, noteId);
  if (attached.length === 0)
    return json({ error: "אין חשבונית מוצמדת לשורה הזו" }, 409);

  // Goods are now witnessed; the next stage is DERIVED, not assumed.
  const { stage, error } = await recomputeNoteStage(supabase, noteId, { goodsArrived: true });
  if (error) return json({ error }, 500);
  return json({ success: true, stage });
}

// Unlink one invoice, or all of them. With many-to-many, "unlink" is ambiguous:
// pass `invoice_id` to detach a single one, omit it to detach every invoice from the
// note. The stage is then DERIVED from what is left — a note that still holds another
// invoice has not gone back to waiting for one.
async function unlinkDeliveryNote(
  req: Request, supabase: SupabaseClient, id: string,
): Promise<Response> {
  let invoiceId: string | undefined;
  try {
    const body = await req.json();
    invoiceId = body?.invoice_id ? String(body.invoice_id) : undefined;
  } catch { /* no body = detach everything, the pre-many-to-many behaviour */ }

  let del = supabase.from("delivery_note_invoices").delete().eq("delivery_note_id", id);
  if (invoiceId) del = del.eq("invoice_id", invoiceId);
  const { error: delErr } = await del;
  if (delErr) return json({ error: delErr.message }, 500);

  const { stage, remaining, error } = await recomputeNoteStage(supabase, id);
  if (error) return json({ error }, 500);
  return json({ success: true, stage, remaining });
}

// ─── Suggested matches (§6.f) ─────────────────────────────────────────────────
//
// The system SUGGESTS; a human confirms. It never attaches on its own — a wrong
// automatic link is worse than no link, because nobody goes looking for it.
//
// Ranked on supplier + date proximity + amount, in that order of trust. Amount is the
// strongest single signal when it matches, so an exact amount outranks a closer date.
// Line items are deliberately NOT used: `delivery_notes.line_items` is free-form and
// its shape varies per supplier (spec/12 §constraints), so matching on it would look
// precise while being arbitrary.
const MATCH_WINDOW_DAYS = 45;

interface ScoredCandidate {
  invoice: { id: string; invoice_number: string | null; invoice_date: string | null;
             total_amount: number | null; ledger_approved_at: string | null };
  dayGap: number | null;
  amountGap: number | null;
  amountMatch: boolean;
}

// ⚠️ `role` is NOT optional decoration. This function runs on the SERVICE-ROLE key, so
// it reads the BASE `invoices` table and bypasses `invoices_v` — the very view whose
// job is to NULL the amount columns for anyone who is not a manager. Employees are
// allowed to call this (§6.7 lets them confirm a match), so returning `total_amount`
// raw would hand them, through this endpoint, the exact figures the view withholds
// everywhere else. The mask below reproduces `invoices_v` by hand because there is no
// view to lean on down here.
async function deliveryNoteCandidates(
  supabase: SupabaseClient, id: string, role?: string,
): Promise<Response> {
  const isManager = role === "manager";
  const { data: note, error: noteErr } = await supabase.from("delivery_notes")
    .select("id, supplier_id, date, amount").eq("id", id).maybeSingle();
  if (noteErr) return json({ error: noteErr.message }, 500);
  if (!note)   return json({ error: "Delivery note not found" }, 404);
  if (!note.supplier_id) return json({ candidates: [], reason: "note has no supplier" });

  const noteDate = note.date ? new Date(note.date) : null;

  interface CandidateInvoice {
    id: string;
    invoice_number: string | null;
    invoice_date: string | null;
    total_amount: number | null;
    ledger_approved_at: string | null;
  }
  const { data: invoices } = await supabase.from("invoices")
    .select("id, invoice_number, invoice_date, total_amount, ledger_approved_at")
    .eq("supplier_id", note.supplier_id)
    .or("is_duplicate.is.false,is_duplicate.is.null")
    .or("has_error.is.false,has_error.is.null");

  const already = new Set(await linkedInvoiceIds(supabase, id));
  const noteAmount = Math.abs(Number(note.amount ?? 0));
  // An invoice that may not be LINKED must not be OFFERED. `linkDeliveryNote`
  // refuses an invoice dated before the order that opened this chain; a
  // suggestion the system will then reject is a suggestion that wastes a click
  // and teaches that the matching is unreliable.
  const orderDate = await chainOrderDate(supabase, id);

  const scored = ((invoices ?? []) as CandidateInvoice[])
    .filter((i: CandidateInvoice) => !already.has(String(i.id)))
    .map((i: CandidateInvoice) => {
      const invDate = i.invoice_date ? new Date(i.invoice_date) : null;
      const dayGap = noteDate && invDate
        ? Math.round(Math.abs(invDate.getTime() - noteDate.getTime()) / 86_400_000)
        : null;
      const invAmount = Math.abs(Number(i.total_amount ?? 0));
      // "Same amount" to the agora, with a 1% tolerance for a delivery note that
      // rounds or omits a line the invoice carries.
      const amountGap = noteAmount > 0 && invAmount > 0 ? Math.abs(invAmount - noteAmount) : null;
      const amountMatch = amountGap !== null && amountGap <= Math.max(1, noteAmount * 0.01);
      return { invoice: i, dayGap, amountGap, amountMatch };
    })
    .filter((c: ScoredCandidate) => c.dayGap === null || c.dayGap <= MATCH_WINDOW_DAYS)
    // ⚠️ `dayGap` is an ABSOLUTE distance, so without this an invoice from before
    // the order scores exactly like one from after it.
    .filter((c: ScoredCandidate) =>
      !orderDate || !c.invoice.invoice_date || String(c.invoice.invoice_date) >= orderDate)
    .sort((a: ScoredCandidate, b: ScoredCandidate) => {
      // An employee's list is ordered by date only — the ORDER would otherwise
      // say what `amount_match` no longer does (see below).
      if (isManager && a.amountMatch !== b.amountMatch) return a.amountMatch ? -1 : 1;
      return (a.dayGap ?? 9999) - (b.dayGap ?? 9999);
    })
    .slice(0, 10);

  return json({
    candidates: scored.map((c: ScoredCandidate) => ({
      invoice_id:     c.invoice.id,
      invoice_number: c.invoice.invoice_number,
      invoice_date:   c.invoice.invoice_date,
      // Masked exactly as invoices_v masks it — and `amount_match` too (review
      // 01.12, small 7): a yes/no about a number she cannot see is still an
      // answer, and an employee who types the note's amount herself could ask it
      // again and again until it said yes. Employees see no amounts, in any form.
      total_amount:   isManager ? c.invoice.total_amount : null,
      already_in_ledger: !!c.invoice.ledger_approved_at,
      day_gap:        c.dayGap,
      amount_match:   isManager ? c.amountMatch : false,
    })),
    windowDays: MATCH_WINDOW_DAYS,
  });
}

// ─── Orders (spec ch. 7) ──────────────────────────────────────────────────────
//
// The board that replaces the WhatsApp group. A supplier, free text, a date.
//
// 🔑 D22 — AN ORDER IS NOT A SOURCE OF TRUTH. Nothing here computes a quantity or
// an amount, and nothing here reaches the ledger. The order catches goods early
// and answers a waiting customer; the money is settled by the delivery note
// against the invoice.

async function createOrder(
  body: Awaited<ReturnType<Request["json"]>>, supabase: SupabaseClient, actor?: string, viaApi?: ViaApi,
): Promise<Response> {
  const supplierName = body.supplier_name ?? body.supplierName ?? null;
  if (!body.supplier_id && !supplierName) return json({ error: "supplier is required" }, 400);

  const supplierId = body.supplier_id
    ? String(body.supplier_id)
    : await resolveOrCreateSupplier(supabase, supplierName, body.hp as string | undefined);
  if (!supplierId) return json({ error: "Failed to resolve/create supplier" }, 500);

  const { data, error } = await supabase.from("orders").insert({
    supplier_id:    supplierId,
    supplier_name:  supplierName,
    description:    body.description ?? "",
    // §7.b — the date is automatic. Accepted from the body only so a back-dated
    // entry is possible; the UI never sends one.
    date:           body.date ?? new Date().toISOString().slice(0, 10),
    // §7.7 — when the supplier said it would arrive. Nullable and never required:
    // the owner usually does not know, and a required field she cannot fill gets
    // an invented answer.
    expected_date:  body.expected_date ?? body.expectedDate ?? null,
    status:         "order_waiting",
    customer_name:  body.customer_name  ?? body.customerName  ?? null,
    customer_phone: body.customer_phone ?? body.customerPhone ?? null,
    // A customer order starts its promise line at the beginning, as the
    // 20260906 migration backfilled every existing one; a restock has none.
    customer_status: (body.customer_name ?? body.customerName) ? "customer_waiting" : null,
    created_by:     actor ?? null,
    // Only on an API order, so a screen order never depends on these columns.
    ...(viaApi ? { intake_source: "api", api_key_name: viaApi.keyName, api_request_hash: viaApi.requestHash } : {}),
  }).select("id").single();

  if (error || !data) return json({ error: "Failed to create order", details: error?.message }, 500);

  // ── The order opens its pipeline immediately ──────────────────────────────
  //
  // Each of the three parts starts a chain — that is the model, and an order was
  // the one still waiting for a second event before it counted. So an order lived
  // only on its own board, and the goods list, which is where the owner actually
  // looks, did not know it existed. Nothing showed a purchase between "asked for"
  // and "arrived".
  //
  // `awaiting_goods` is the right stage and not a new one: it says the goods are
  // what is missing, which is equally true of an invoice that came first and of an
  // order not yet delivered. The strip tells them apart from the order step, which
  // is why that step exists.
  // The error is READ. It was not, and the cost was invisible: a rejected insert
  // left `pipe` null, `if (pipe)` skipped the link, and createOrder still answered
  // 201 — an order with no pipeline behind it and nothing in the logs. An insert
  // whose failure is not checked is a write you have not really made.
  const { data: pipe, error: pipeErr } = await supabase.from("delivery_notes").insert({
    supplier_id:   supplierId,
    supplier_name: supplierName,
    note_number:   "",
    date:          body.date ?? new Date().toISOString().slice(0, 10),
    amount:        0,
    status:        "pending",
    stage:         "awaiting_goods" satisfies PipelineStage,
    // Names the door it came through, so a row that never carried goods is never
    // read as a delivery that happened.
    intake_source: "order",
    line_items:    body.description ?? null,
  }).select("id").single();
  if (pipeErr || !pipe) {
    // The order exists and is not lost, but it is not in the chain — say so rather
    // than report success. Half a thing reported as a whole one is the failure the
    // owner cannot see and cannot chase.
    return json({
      id: data.id,
      pipelineOpened: false,
      warning: "ההזמנה נשמרה אך לא נפתח עבורה מעקב סחורה",
      details: pipeErr?.message ?? null,
    }, 201);
  }
  const warnings: string[] = [];
  if (!await checkWrite(supabase, await supabase.from("orders").update({ delivery_note_id: pipe.id }).eq("id", data.id),
    "link a new order to its goods-tracking row", { orderId: data.id, noteId: pipe.id })) {
    warnings.push("ההזמנה נשמרה, אבל לא קושרה לשורת מעקב הסחורה שלה.")
  }

  // ── Customer orders carried by this one ───────────────────────────────────
  //
  // This replaces an ALERT (`customer_order_joins_shipment`, 03.09–13.10.2026).
  // That alert fired on the wrong side of the decision: an employee took a
  // customer's order, the manager got a notification about a shipment already on
  // its way, and by the time she read it the window had often closed. Her verdict
  // was short — *"לבטל התראה על הזמנה מלקוחה, זה מציק"* — and she named the moment
  // that actually matters: **when a new order is being opened** at a supplier who
  // has customer orders waiting on his name. The form asks there (see
  // `OrderForm`), and what it sends back is this list.
  //
  // So the write is small and the reason it is a write at all: a customer order
  // the manager has just added to a real order HAS been ordered from the supplier,
  // and leaving it on `ממתינה` is the notebook lying about work that was done.
  // `customer_ordered` is her click, not the system's inference — the rule in
  // `src/lib/customerStatus.ts` (only `customer_arrived` is automatic) holds.
  const joined: string[] = Array.isArray(body.joined_order_ids ?? body.joinedOrderIds)
    ? (body.joined_order_ids ?? body.joinedOrderIds).map(String).filter(Boolean)
    : [];
  if (joined.length > 0) {
    // Scoped to the same supplier on purpose: the ids come from the browser, and
    // an order at another supplier could never have been carried by this one.
    // `carried_by` says WHICH order carries it, so the customer's item stops
    // showing as an order of its own and arrives with this one (carryArrival).
    if (!await checkWrite(supabase, await supabase.from("orders")
      .update({ customer_status: "customer_ordered", carried_by: data.id })
      .in("id", joined)
      .eq("supplier_id", supplierId)
      .not("customer_name", "is", null), "join customer orders to a new order", { orderId: data.id, joined })) {
      warnings.push("הזמנות הלקוחות שצורפו לא עודכנו — הן עדיין מסומנות 'ממתינה'.")
    }
  }

  return json({ id: data.id, joined: joined.length, warnings }, 201);
}

/**
 * "הגיע" — one click (§7.e), and the only place an order touches the pipeline.
 *
 * Full arrival: the order is marked arrived and a delivery row is opened for it,
 * entering at `awaiting_invoice` — goods in hand, no invoice yet.
 *
 * PARTIAL arrival (§7.5) is the subtle one: a NEW order is created for what came,
 * and **the original keeps waiting** for the rest. The new one is what feeds the
 * pipeline. Splitting rather than editing is what keeps the outstanding remainder
 * visible instead of quietly shrinking an order nobody re-reads.
 */
/**
 * An invoice that arrived before its goods opens a pipeline of its own.
 *
 * The model the owner settled on: order, delivery and invoice are three parts of
 * one chain, and EACH can start it — every part first looks for a pipeline it
 * belongs to, and opens one only when there is none. Two of the three legs
 * existed; this is the third. `awaiting_goods` was drawn, labelled and filterable
 * from the start, but nothing ever wrote it, so an invoice that came first was
 * invisible to the pipeline and there was nothing to attach it to.
 *
 * That case is not an edge: in the first months most invoices will arrive with no
 * order behind them at all.
 *
 * The pipeline row lives in `delivery_notes` because that table IS the spine —
 * `note_number` stays empty and `intake_source` says where it came from, so a row
 * with no goods behind it is never mistaken for a delivery that happened.
 */
// ─── Documents that never got in ────────────────────────────────────────────
//
// A parked email is the one failure mode that is INVISIBLE. Ingest retries twice,
// then labels the mail "פענוח נכשל" so it stops clogging the queue — and from
// that moment nothing in the app mentions it. `ingest_failures` was surfaced on no
// screen at all, so a supplier's invoice could sit unread for months while every
// dashboard read as healthy.
//
// That is the wrong shape for a system whose whole promise is that documents stop
// getting lost, and it matters most exactly when it hurts most: in a busy month,
// when the owner is least able to notice a gap by memory.
//
// Read-only, manager-only, and it carries no figures — a parked email has not been
// parsed, so there is nothing to mask.
/**
 * Reassign a delivery to a different supplier — and nothing else.
 *
 * A narrow route rather than opening `PUT /delivery-notes/:id` to employees: that
 * handler also writes `amount`, `date` and `status`, and an employee who may fix a
 * misread supplier has no business setting a figure. The permission belongs to the
 * ACTION, not to the record.
 *
 * The id decides and the NAME follows it, resolved here — a delivery showing one
 * supplier and belonging to another is the defect free-text supplier fields kept
 * producing.
 */
const CUSTOMER_STATUSES = [
  "customer_waiting", "customer_ordered", "customer_arrived",
  "customer_notified", "customer_delivered",
] as const;

/**
 * Move a customer order along its own line.
 *
 * Every value here except `customer_arrived` describes something that happened in
 * a conversation — she was called, she collected it. The system was not present
 * for any of them, so it does not guess: a customer marked "notified" who was
 * never called is worse than one marked nothing.
 *
 * Employees set these. They are the ones on the phone.
 */
async function setCustomerStatus(
  req: Request, supabase: SupabaseClient, id: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const next = String(body?.customer_status ?? body?.customerStatus ?? "");
  if (!(CUSTOMER_STATUSES as readonly string[]).includes(next))
    return json({ error: "Unknown customer status" }, 400);

  const { data: order } = await supabase.from("orders")
    .select("id, customer_name").eq("id", id).maybeSingle();
  if (!order) return json({ error: "Order not found" }, 404);
  // Guarded rather than silently accepted: a restock with a customer status is a
  // promise to nobody, and it would show up in the notebook as a nameless line.
  if (!order.customer_name)
    return json({ error: "This order has no customer" }, 409);

  const { error } = await supabase.from("orders")
    .update({ customer_status: next }).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, customerStatus: next });
}

/**
 * Write an invoice's note — and nothing else.
 *
 * A narrow route rather than opening `PUT /invoices/:id` to employees: that
 * handler also writes the amounts, the supplier and the status, and someone who
 * may leave a remark has no business changing a figure. The permission belongs to
 * the ACTION.
 *
 * She is often the one who knows: she took the delivery, she saw what was short.
 * A note she cannot leave is knowledge the system loses at the counter.
 */
// ─── A number that cannot be stored is not a price ──────────────────────────
//
// The same guard invoices-ingest carries, on the path employees actually use.
// `delivery_notes.amount` is numeric(10,2) in production — up to 99,999,999.99 —
// and Postgres answers an oversized value with 22003 by rejecting the WHOLE ROW.
// Ingest learned this when a barcode read as a price kept an entire document out
// of the system; hadas-api never did, and the handwritten sheet now POSTs
// Σ price × quantity, so one mistyped unit price loses the delivery.
//
// Dropping the figure and keeping the document is the right trade in both places:
// the amount is a comparison aid here, never the ledger's number.
const NUMERIC_10_2_MAX = 99_999_999.99;

function storableAmount(n: unknown): number | null {
  if (n === null || n === undefined || n === "") return null;
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return null;
  return Math.abs(v) > NUMERIC_10_2_MAX ? null : v;
}

/**
 * Write a DELIVERY's note — and nothing else.
 *
 * The same narrow shape `setInvoiceNotes` has, for the same reason, and this is
 * the screen where it matters most: the person standing in front of the pallet
 * is the one who sees that two boxes are crushed or that one item is short, and
 * a remark she cannot leave is knowledge the system loses at the counter. §11 of
 * the owner's batch says exactly this — with an invoice attached nothing needs
 * recording, "רק אם יש בעיה הן רושמות הערות".
 *
 * NOT `line_items`: that is the document's own contents. This is what someone
 * thought about it.
 */
async function setDeliveryNotes(
  req: Request, supabase: SupabaseClient, id: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const notes = typeof body?.notes === "string" ? body.notes : null;
  if (notes === null) return json({ error: "notes is required" }, 400);

  const { error } = await supabase.from("delivery_notes").update({ notes }).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

/**
 * noteSources keys whose rows an employee cannot read (see setNoteHandled).
 * Not 'manual' (supplier_notes) since 25.11: employees READ supplier notes
 * (20261125060000_employee_reads_notes), so "טופל" on one she reads is hers to
 * mark too (review 01.12, small 8 — the old list predated that decision).
 */
const EMPLOYEE_HANDLED_CLOSED = new Set(["payments", "statements"]);

/**
 * "טופל" — a person is done with a note.
 *
 * Keyed by (source, record) rather than stored on each note's own table: the
 * panel is a cross-section of six places, and a column on each would be six
 * migrations and six routes for one toggle. This holds the ANSWER; the note
 * itself is never touched, which is what keeps a collected note read-only where
 * it was written.
 *
 * Reversible, and deliberately not per-user: two people working one supplier are
 * working one list.
 */
async function setNoteHandled(
  req: Request, supabase: SupabaseClient, actor?: string, role?: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const sourceKey  = String(body?.sourceKey ?? "").trim();
  const recordId   = String(body?.recordId ?? "").trim();
  const supplierId = String(body?.supplierId ?? "").trim();
  const handled    = body?.handled !== false;
  if (!sourceKey || !recordId) return json({ error: "sourceKey and recordId are required" }, 400);
  // An employee marks only notes she can READ. Every thread line qualifies (the
  // owner, 25.11: threads on all record types are hers, payments and statements
  // included). The panel's own notes (`manual`, supplier_notes) and the note
  // columns on payments and statements do not — those tables are manager-only
  // under RLS, so a mark there would be a judgement on a note she never saw.
  if (role === "employee" && EMPLOYEE_HANDLED_CLOSED.has(sourceKey))
    return json({ error: "Forbidden — manager role required", role: "employee" }, 403);

  if (!handled) {
    const { error } = await supabase.from("note_handled").delete()
      .eq("source_key", sourceKey).eq("record_id", recordId);
    if (error) return json({ error: error.message }, 500);
    return json({ success: true, handled: false });
  }

  // A thread line (record_notes) carries its own supplier, set by the server from
  // the record it hangs on — that, not the body, says whose note it is. A thread
  // on a record with no supplier has nothing to file the mark under.
  let markSupplier = supplierId;
  if (sourceKey === "thread") {
    const { data: rn, error: rnErr } = await supabase.from("record_notes")
      .select("supplier_id").eq("id", recordId).maybeSingle();
    if (rnErr) return json({ error: rnErr.message }, 500);
    if (!rn) return json({ error: "Note not found" }, 404);
    markSupplier = rn.supplier_id ? String(rn.supplier_id) : "";
  }
  if (!markSupplier) return json({ error: "supplierId is required" }, 400);
  const { error } = await supabase.from("note_handled").upsert({
    source_key:  sourceKey,
    record_id:   recordId,
    supplier_id: markSupplier,
    handled_at:  new Date().toISOString(),
    handled_by:  actor ?? null,
  }, { onConflict: "source_key,record_id" });
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, handled: true });
}

/**
 * Correct the item list — on a delivery or on an invoice — and nothing else.
 *
 * The owner: "אפשרות עריכה גם לעובדות לפריטים בתעודות משלוח וחשבוניות, לפעמים
 * הפענוח טועה וזה לא ברור מה הכוונה." The reading is a machine's, the goods are
 * in front of her, and she is the only one who can say that "חוט כותנה 6" was
 * actually "חוט כותנה 8". A line nobody may fix is a line nobody trusts.
 *
 * Narrow, like the notes routes beside it: `line_items` is TEXT about what
 * arrived, and it is already visible to employees (neither `_v` view masks it).
 * The amounts are not touched here, and the general update route stays closed.
 */
async function setLineItems(
  req: Request, supabase: SupabaseClient, table: "invoices" | "delivery_notes", id: string,
  role?: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const lineItems = typeof body?.lineItems === "string" ? body.lineItems
    : typeof body?.line_items === "string" ? body.line_items : null;
  if (lineItems === null) return json({ error: "lineItems is required" }, 400);

  // ── An employee's list comes back WITHOUT prices ─────────────────────────
  //
  // 20261106000000 strips the unit price out of every line an employee reads
  // (the owner's rule: an employee never sees or types a price). So the text she
  // saves after fixing a quantity has no prices in it, and writing it as-is would
  // erase every price the owner's document carried. The stored prices are put
  // back here, and any price in her text is ignored — she cannot set one either.
  let toStore = lineItems;
  if (role !== "manager") {
    const { data: row, error: readErr } = await supabase.from(table)
      .select("line_items").eq("id", id).maybeSingle();
    if (readErr) return json({ error: readErr.message }, 500);
    if (!row) return json({ error: "Not found" }, 404);
    toStore = restoreStoredPrices(lineItems, storedLineText(row.line_items));
  }

  const { error } = await supabase.from(table).update({ line_items: toStore }).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

/**
 * The stored item list as text, whatever shape it was stored in: invoices hold
 * TEXT; delivery_notes hold jsonb — a string, an array of strings, or (rarely, from
 * old ingest) an array of objects.
 */
function storedLineText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    return v.map(e => {
      if (typeof e === "string") return e;
      if (e && typeof e === "object") {
        const o = e as Record<string, unknown>;
        const pick = (...k: string[]) => { for (const x of k) if (o[x] != null && String(o[x]).trim()) return String(o[x]).trim(); return ""; };
        return linesToText([{
          item: pick("item", "name", "description"), sku: pick("sku", "model"),
          quantity: pick("quantity", "qty"), price: pick("price", "unit_price"),
        }]);
      }
      return "";
    }).filter(Boolean).join("\n");
  }
  return "";
}

async function setInvoiceNotes(
  req: Request, supabase: SupabaseClient, id: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const notes = typeof body?.notes === "string" ? body.notes : null;
  if (notes === null) return json({ error: "notes is required" }, 400);

  const { error } = await supabase.from("invoices").update({ notes }).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

/**
 * The supplier's note turned up after the goods were already recorded by hand.
 *
 * `absorb` — the emailed note wins. It carries the supplier's own document and his
 *   number, which outrank a page typed at the counter; the manual row keeps only
 *   what the document does not have (the employee who took it, and her item list
 *   when the extraction found none). The manual row is then removed, because two
 *   rows for one delivery is the thing being fixed.
 *
 * `keep` — a person looked and said these are different shipments. Recorded rather
 *   than acted on, so the question stops being asked: a prompt re-raised after it
 *   was answered is one people learn to click past.
 *
 * Never decided automatically. Two deliveries from one supplier in a week are
 * ordinary, and a silent merge loses a shipment while a duplicate only shows one.
 */
async function resolveDeliveryPair(
  req: Request, supabase: SupabaseClient, manualId: string, by = "unknown",
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const arrivedId = String(body?.arrived_id ?? body?.arrivedId ?? "");
  const action    = body?.action === "keep" ? "keep" : "absorb";
  if (!arrivedId) return json({ error: "arrived_id is required" }, 400);

  const { data: rows } = await supabase.from("delivery_notes")
    .select("*")
    .in("id", [manualId, arrivedId]);
  const manual  = rows?.find(r => String(r.id) === manualId);
  const arrived = rows?.find(r => String(r.id) === arrivedId);
  if (!manual || !arrived) return json({ error: "Delivery not found" }, 404);

  // ── The pair must BE the pair the screen offered (review 01.12, finding 13) ──
  // This route is open to employees, and "absorb" deletes a row and moves its
  // receipt settlement, payments and links. With two unrelated ids it deleted any
  // delivery note and carried a receipt closure to the wrong one — things only
  // the manager may do directly. The same rule as lib/deliveryPairs.ts
  // pendingPairFor: the first typed by hand, the second the supplier's own
  // (email), one supplier, neither answered for, neither in the ledger yet,
  // within 14 days.
  {
    const HAND = new Set(["manual", "photo", "sheet"]);
    const open = (n: DbRow) => !n.stage || n.stage === "awaiting_invoice";
    const days = (a: unknown, b: unknown) => {
      const d = Math.abs(new Date(String(a ?? "")).getTime() - new Date(String(b ?? "")).getTime());
      return Number.isFinite(d) ? d / 86_400_000 : Infinity;
    };
    const why =
      !HAND.has(String(manual.intake_source ?? "")) ? "the first note was not typed by hand"
      : String(arrived.intake_source ?? "") !== "email" ? "the second note is not the supplier's emailed document"
      : String(manual.supplier_id ?? "") !== String(arrived.supplier_id ?? "") || !manual.supplier_id ? "the notes belong to different suppliers"
      // Already answered — including "both are separate deliveries" (`keep` points
      // the two at each other). The screen stops asking; so does the server
      // (second review, ק10).
      : (action === "absorb" && (manual.paired_note_id || arrived.paired_note_id))
        || (manual.paired_note_id && String(manual.paired_note_id) !== arrivedId)
        || (arrived.paired_note_id && String(arrived.paired_note_id) !== manualId) ? "one of the notes was already answered for"
      : !open(manual) || !open(arrived) ? "one of the notes is already in the ledger"
      : days(manual.date, arrived.date) > 14 ? "the notes are more than 14 days apart"
      : null;
    if (why) return json({ error: `אלה לא זוג שהמערכת הציעה (${why}).` }, 409);
  }

  if (action === "keep") {
    // Both directions, so whichever row the screen opens next already knows.
    // Both sides are checked: a half-written pair kept asking the same question.
    const a = await supabase.from("delivery_notes").update({ paired_note_id: arrivedId }).eq("id", manualId);
    const b = await supabase.from("delivery_notes").update({ paired_note_id: manualId }).eq("id", arrivedId);
    if (a.error || b.error) {
      await checkWrite(supabase, { error: a.error ?? b.error }, "record 'both are separate deliveries'", { manualId, arrivedId });
      return json({ error: "התשובה לא נשמרה — נסי שוב." }, 500);
    }
    return json({ success: true, action: "keep" });
  }

  // The arrived row absorbs what only the manual row knows, then replaces it.
  const patch: Record<string, unknown> = {};
  if (manual.employee_id && !arrived.employee_id) patch.employee_id = manual.employee_id;
  // Her list is kept only where the document produced none — a supplier's own
  // itemisation is the better record of what he says he sent.
  if (manual.line_items && !arrived.line_items) patch.line_items = manual.line_items;
  if (manual.amount != null && arrived.amount == null) patch.amount = manual.amount;
  // A receipt settlement recorded on the manual row belongs to the delivery, and
  // the payments that carry it are re-pointed below.
  if (manual.receipt_settled_at && !arrived.receipt_settled_at) patch.receipt_settled_at = manual.receipt_settled_at;
  // The pair is being resolved — the survivor no longer has a twin to point at.
  patch.paired_note_id = null;
  {
    const { error } = await supabase.from("delivery_notes").update(patch).eq("id", arrivedId);
    if (error) return json({ error: error.message }, 500);
  }

  // Anything hanging off the manual row moves before it goes, or it goes with it.
  // The invoice links MOVE (deduped) — deleting them dropped a bill attached to the
  // hand-typed row on the floor, and the survivor never learned it was paired.
  // Every move is checked BEFORE the delete: `receipt_delivery_note_id` has no FK,
  // so a failed move followed by the delete would leave payments pointing at a row
  // that no longer exists. A failure here stops with both rows still standing —
  // the repeat call finishes the job (each step is idempotent).
  {
    const { error } = await supabase.from("orders")
      .update({ delivery_note_id: arrivedId }).eq("delivery_note_id", manualId);
    if (error) return json({ error: error.message }, 500);
  }
  const moveErr = await moveNoteLinks(supabase, manualId, arrivedId);
  if (moveErr) return json({ error: moveErr }, 500);
  {
    const { error } = await supabase.from("payments")
      .update({ receipt_delivery_note_id: arrivedId }).eq("receipt_delivery_note_id", manualId);
    if (error) return json({ error: error.message }, 500);
  }
  {
    const { error } = await supabase.from("delivery_notes")
      .update({ paired_note_id: null }).eq("paired_note_id", manualId);
    if (error) return json({ error: error.message }, 500);
  }

  const { error: delErr } = await supabase.from("delivery_notes").delete().eq("id", manualId);
  if (delErr) return json({ error: delErr.message }, 500);
  await logDeletion(supabase, by, "delivery_notes", manual,
    `תעודה ${manual.note_number || "ללא מספר"} (הוקלדה ביד) · אוחדה עם ${arrived.note_number || arrivedId}`);

  // Both rows recorded goods in hand, so the survivor is past awaiting_goods.
  const res = await recomputeNoteStage(supabase, arrivedId, { goodsArrived: true });
  if (res.error) return json({ error: res.error }, 500);
  return json({ success: true, action: "absorb", keptId: arrivedId, stage: res.stage });
}

async function reassignDeliverySupplier(
  req: Request, supabase: SupabaseClient, id: string, role = "manager",
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const supplierId = body?.supplier_id ?? body?.supplierId;
  if (!supplierId) return json({ error: "supplier_id is required" }, 400);
  // An employee re-files only a note typed in BY HAND (second review, ק10). The
  // supplier's own emailed document says who sent it; moving it was how two
  // unrelated notes could be made to look like a pair for /pair to absorb.
  if (role !== "manager") {
    const { data: cur } = await supabase.from("delivery_notes").select("intake_source").eq("id", id).maybeSingle();
    if (cur && String(cur.intake_source ?? "") === "email") {
      return json({ error: "שינוי הספק של תעודה שהגיעה מהספק במייל — רק למנהלת." }, 403);
    }
  }

  const { data: sup } = await supabase
    .from("suppliers").select("id, name").eq("id", String(supplierId)).maybeSingle();
  if (!sup) return json({ error: "Supplier not found" }, 404);

  const { error } = await supabase.from("delivery_notes")
    .update({ supplier_id: sup.id, supplier_name: sup.name })
    .eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, supplierId: sup.id, supplierName: sup.name });
}

async function listParkedDocuments(supabase: SupabaseClient): Promise<Response> {
  const { data, error } = await supabase.from("ingest_failures")
    .select("gmail_message_id, attempts, last_error, last_attempt_at")
    .order("last_attempt_at", { ascending: false })
    .limit(200);
  if (error) return json({ error: error.message }, 500);

  // Parked = given up on. A row with fewer attempts than ingest's cap
  // (MAX_INGEST_ATTEMPTS = 2 in invoices-ingest) is still in the queue and will be
  // retried on the next tick — unless it has aged past the 14-day lookback, after
  // which no routine tick will ever see it again (the `sweep` hole), so it is
  // parked in practice and is listed.
  const PARKED_AFTER_ATTEMPTS = 2;
  const agedOut = Date.now() - 14 * 86_400_000;
  const parkedRows = (data ?? []).filter(r =>
    Number(r.attempts ?? 0) >= PARKED_AFTER_ATTEMPTS ||
    (r.last_attempt_at && new Date(String(r.last_attempt_at)).getTime() < agedOut));

  return json({
    count: parkedRows.length,
    parked: parkedRows.map(r => ({
      gmailMessageId: r.gmail_message_id,
      attempts:       r.attempts,
      lastAttemptAt:  r.last_attempt_at,
      // Trimmed: these are raw extractor errors, often a whole truncated JSON
      // document. The screen needs the shape of the problem, not the payload.
      lastError:      String(r.last_error ?? "").slice(0, 200),
    })),
  });
}

/**
 * Put parked emails back in the queue, from the UI.
 *
 * Recovery existed only as a curl call carrying a secret that cannot be read back
 * from the dashboard — which meant it existed for me and not for the owner. This
 * calls invoices-ingest server-to-server with the key both functions already
 * share, so the button needs nothing but a normal login.
 *
 * `mode` picks which hole to sweep. They are different holes:
 *   requeue — emails wearing the FAILED label
 *   sweep   — emails that failed, were left UNLABELED for a retry, and then aged
 *             out of the routine 14-day window. Invisible to requeue.
 */
/**
 * "לא רלוונטי" on a parked document (owner, 01.12.2026). The banner "מסמך לא
 * נכנס למערכת" had only "נסי שוב" — an email that is not a document at all (an
 * ad, a reply, a test) stayed on it for ever. Closing it means all of:
 *   · Gmail: processed label on, failed + source labels off — so no routine run,
 *     requeue or sweep picks it up again;
 *   · the ingest_failures row deleted — off the banner;
 *   · its parked-failure alerts resolved;
 *   · a log line naming who closed it.
 * Manager-only (no /ingest route is open to employees).
 */
async function dismissParked(supabase: SupabaseClient, msgId: string, by: string): Promise<Response> {
  if (!/^[A-Za-z0-9_-]{6,}$/.test(msgId)) return json({ error: "bad message id" }, 400);
  const warnings: string[] = [];
  if (googleConfigured()) {
    try {
      const token = await getGoogleAccessToken();
      const [processed, failed, source] = await Promise.all([
        gmailLabelId(token, PROCESSED_LABEL_NAME), gmailLabelId(token, FAILED_LABEL_NAME), gmailLabelId(token, SOURCE_LABEL_NAME),
      ]);
      const resp = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}/modify`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          addLabelIds:    processed ? [processed] : [],
          removeLabelIds: [failed, source, "UNREAD"].filter(Boolean),
        }),
      });
      if (!resp.ok) throw new Error(`gmail modify(${msgId}) failed: ${resp.status} ${await resp.text()}`);
    } catch (e) {
      await logFailure(supabase, "relabel a dismissed parked email", e, { msgId });
      warnings.push("המסמך הוסר מהרשימה, אבל התוויות בג'ימייל לא עודכנו — אם הוא יחזור, אפשר לסמן שוב.");
    }
  }
  const { error: delErr } = await supabase.from("ingest_failures").delete().eq("gmail_message_id", msgId);
  if (delErr) return json({ error: delErr.message }, 500);
  const { error: alErr } = await supabase.from("alerts")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("payload->>gmailMessageId", msgId)
    .in("type", ["invoice_ingest_failed", "extraction_failed", "delivery_note_ingest_failed", "statement_ingest_failed", "return_ingest_failed"])
    .neq("status", "resolved");
  if (alErr) await checkWrite(supabase, { error: alErr }, "resolve a dismissed email's alerts", { msgId });
  await supabase.from("system_logs").insert({
    source: "hadas-api", level: "info", message: "parked document dismissed as not relevant",
    message_id: msgId, context: { by },
  });
  return json({ success: true, warnings: warnings.length ? warnings : undefined });
}

async function requeueParked(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const mode = body?.mode === "sweep" ? "sweep" : "requeue";
  const days = Number(body?.days) || (mode === "sweep" ? 120 : undefined);

  const key = Deno.env.get("HADAS_API_KEY");
  const url = Deno.env.get("SUPABASE_URL");
  if (!key || !url) return json({ error: "Ingest credentials are not configured" }, 500);

  // Counted by the database, not by the length of a capped list (1000 rows).
  const before = await supabase.from("ingest_failures").select("gmail_message_id", { count: "exact", head: true });
  const beforeCount = before.count ?? 0;

  const res = await fetch(`${url}/functions/v1/invoices-ingest`, {
    method:  "POST",
    headers: { "Content-Type": "application/json", "x-hadas-key": key },
    body:    JSON.stringify({ source: mode, days }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) return json({ error: "Ingest run failed", details: out }, 502);

  const after = await supabase.from("ingest_failures").select("gmail_message_id", { count: "exact", head: true });
  return json({
    success: true, mode,
    parkedBefore: beforeCount,
    parkedAfter:  after.count ?? 0,
    result: out,
  });
}

async function openPipelineForInvoice(
  supabase: SupabaseClient, invoiceId: string, actor?: string,
): Promise<Response> {
  const { data: inv, error: invErr } = await supabase.from("invoices")
    .select("id, supplier_id, supplier_name, invoice_date").eq("id", invoiceId).maybeSingle();
  if (invErr) return json({ error: invErr.message }, 500);
  if (!inv)   return json({ error: "Invoice not found" }, 404);

  // Already in a pipeline? Then there is nothing to open — say so rather than
  // opening a second one, which is the duplication this whole rule prevents.
  const { data: existing } = await supabase.from("delivery_note_invoices")
    .select("delivery_note_id").eq("invoice_id", invoiceId).limit(1);
  if (existing && existing.length > 0)
    return json({ success: true, alreadyLinked: true, deliveryNoteId: existing[0].delivery_note_id });

  const { data: note, error } = await supabase.from("delivery_notes").insert({
    supplier_id:   inv.supplier_id,
    supplier_name: inv.supplier_name,
    note_number:   "",
    date:          inv.invoice_date ?? new Date().toISOString().slice(0, 10),
    amount:        0,
    // The invoice is in and the goods are not — the mirror image of the usual start.
    stage:         "awaiting_goods" satisfies PipelineStage,
    intake_source: "invoice",
    // ── The mirror, written here too ────────────────────────────────────────
    //
    // `delivery_notes.invoice_id` is the legacy single-link column, and the
    // header comment above `linkDeliveryNote` is explicit that it is still
    // WRITTEN as a mirror because screens still read it. This handler wrote only
    // the link table — so the row it opened existed, was correctly linked, and
    // was invisible to the one screen that asks the question: the invoice panel
    // reads `linkedInvoiceId`, found nothing, and went on offering "פתיחת
    // הפייפליין" as though the press had done nothing. Pressing again answered
    // `alreadyLinked` and still showed nothing. That is the owner's "החשבוניות
    // לא פותחות פייפליין": it opened one every time and never said so.
    invoice_id:    invoiceId,
    status:        "linked",
  }).select("id").single();
  if (error || !note) return json({ error: "Failed to open pipeline", details: error?.message }, 500);

  const { error: linkErr } = await supabase.from("delivery_note_invoices")
    .insert({ delivery_note_id: note.id, invoice_id: invoiceId, created_by: actor ?? null });
  if (linkErr) {
    // Without its link the row is an awaiting_goods shell nothing points at, and
    // the next press would open another beside it. Take it back out.
    const { error: undoErr } = await supabase.from("delivery_notes").delete().eq("id", note.id);
    if (undoErr) await checkWrite(supabase, { error: undoErr }, "clean up an orphan delivery shell", { noteId: note.id });
    return json({ error: linkErr.message }, 500);
  }

  return json({ success: true, deliveryNoteId: note.id }, 201);
}

/**
 * Take a pipeline apart without deleting anything it holds.
 *
 * "Dismantle only" is the owner's decision, and it is the right one: deleting a
 * document is a separate action that already exists behind its own confirmation,
 * and folding the two together during a learning period is how an invoice gets
 * deleted by someone who only meant to undo a match. So the links go, the stages
 * reset, and every document stays exactly where it was.
 *
 * The empty shell — a pipeline row that never carried goods — is removed too,
 * because leaving it produces a delivery that never happened.
 */
async function dismantlePipeline(
  supabase: SupabaseClient, noteId: string,
): Promise<Response> {
  const { data: note, error: noteErr } = await supabase.from("delivery_notes")
    .select("id, stage, note_number, intake_source").eq("id", noteId).maybeSingle();
  if (noteErr) return json({ error: noteErr.message }, 500);
  if (!note)   return json({ error: "Pipeline not found" }, 404);

  const { data: links, error: linksErr } = await supabase.from("delivery_note_invoices")
    .select("invoice_id").eq("delivery_note_id", noteId);
  if (linksErr) return json({ error: linksErr.message }, 500);
  const invoiceIds = (links ?? []).map(l => String(l.invoice_id));

  const { error: unlinkErr } = await supabase.from("delivery_note_invoices")
    .delete().eq("delivery_note_id", noteId);
  if (unlinkErr) return json({ error: unlinkErr.message }, 500);

  // A row opened BY an invoice holds no goods of its own, so once the invoice is
  // detached nothing is left to keep. One that recorded a real delivery stays and
  // its stage is re-derived from what it still holds (a row still waiting for
  // goods stays waiting — undoing a match does not make goods arrive).
  // Only while it is still waiting for goods — the same rule deleteInvoice uses.
  // Once goodsArrivedWithInvoice moved it on, the row IS the record that the goods
  // came, and deleting it would erase that.
  const wasShell = note.intake_source === "invoice" && !note.note_number
    && note.stage === "awaiting_goods";
  const keepsWaiting = !wasShell && note.stage === "awaiting_goods";

  // Orders go back to waiting — except
  //  · orders whose row is still waiting for their goods. That row IS their
  //    pipeline (createOrder opens it); detaching them leaves a "waiting for goods"
  //    line no order owns, and the order with no line at all.
  if (!keepsWaiting) {
    // Checked: a failed reset left the order "arrived" on a note about to vanish.
    if (!await checkWrite(supabase, await supabase.from("orders")
      .update({ delivery_note_id: null, status: "order_waiting", arrived_at: null })
      .eq("delivery_note_id", noteId), "reset the order of an undone arrival", { noteId })) {
      return json({ error: "ההזמנה לא הוחזרה ל'ממתינה' — לא בוצע שינוי בתעודה. נסי שוב." }, 500);
    }
  }

  if (wasShell) {
    await checkWrite(supabase, await supabase.from("delivery_notes").delete().eq("id", noteId), "remove the empty shell of an undone arrival", { noteId });
  } else {
    const res = await recomputeNoteStage(supabase, noteId);
    if (res.error) return json({ error: res.error }, 500);
  }

  return json({
    success: true, removedShell: wasShell, releasedInvoices: invoiceIds,
    note: "המסמכים לא נמחקו — רק הקשר ביניהם פורק.",
  });
}

// ─── Arrival, in one place (step ג) ─────────────────────────────────────────
//
// Three doors lead to "the goods of this order are here": 👍 on the order
// (markOrderArrived), the counter recording goods INTO the row the order opened
// (createDeliveryNote adopting an awaiting_goods row), and — through both — the
// customer orders riding on it (orders.carried_by). Before, the second door moved
// the delivery row and left the order "בדרך" with a 👍 beside goods already in the
// system, and the riders never arrived at all.

/** Customer stages that precede arrival — the only ones the system moves forward. */
const CUSTOMER_PRE_ARRIVAL = new Set<string | null>(["customer_waiting", "customer_ordered", null]);

/** A carrying order arrived: the customer orders riding on it arrived too. */
async function carryArrival(
  supabase: SupabaseClient, orderId: string, arrivedAt: string,
): Promise<string | null> {
  const { data: riders, error } = await supabase.from("orders")
    .select("id, customer_status").eq("carried_by", orderId).is("cancelled_at", null);
  if (error) return error.message;
  const ids = ((riders ?? []) as Array<{ id: string; customer_status: string | null }>)
    .filter(r => CUSTOMER_PRE_ARRIVAL.has(r.customer_status ?? null))
    .map(r => String(r.id));
  if (ids.length === 0) return null;
  const { error: updErr } = await supabase.from("orders")
    .update({ status: "order_arrived", arrived_at: arrivedAt, customer_status: "customer_arrived" })
    .in("id", ids);
  return updErr ? updErr.message : null;
}

/**
 * Goods were recorded into this delivery row: every live order still WAITING on
 * it has arrived (status, date, the customer's forward step) and carries its
 * riders.
 */
async function arriveOrdersOnNote(supabase: SupabaseClient, noteId: string): Promise<string | null> {
  const { data: orders, error } = await supabase.from("orders")
    .select("id, customer_name, customer_status")
    .eq("delivery_note_id", noteId).eq("status", "order_waiting").is("cancelled_at", null);
  if (error) return error.message;
  const now = new Date().toISOString();
  for (const o of (orders ?? []) as Array<{ id: string; customer_name: string | null; customer_status: string | null }>) {
    const { error: updErr } = await supabase.from("orders").update({
      status: "order_arrived", arrived_at: now,
      ...(o.customer_name && CUSTOMER_PRE_ARRIVAL.has(o.customer_status ?? null)
        ? { customer_status: "customer_arrived" } : {}),
    }).eq("id", o.id);
    if (updErr) return updErr.message;
    const carryErr = await carryArrival(supabase, String(o.id), now);
    if (carryErr) return carryErr;
  }
  return null;
}

/**
 * The arrival question's candidates say what each one IS: its `stage`, and — for
 * the row an ORDER opened — what was ordered (text only, never a figure). So the
 * question reads "is it this order?" rather than "is it a delivery note waiting
 * for an invoice?". Mirrors `candidateExtra` in src/lib/demoWrites.ts.
 */
async function withCandidateExtras<T extends { id: string; stage?: string | null; intake_source?: string | null }>(
  supabase: SupabaseClient, rows: T[],
): Promise<Array<T & { stage: string | null; order_description: string | null }>> {
  const ids = rows.map(r => String(r.id));
  const owners = new Map<string, string>();
  if (ids.length > 0) {
    const { data } = await supabase.from("orders")
      .select("delivery_note_id, description, date")
      .in("delivery_note_id", ids).is("cancelled_at", null)
      .order("date", { ascending: true });
    for (const o of (data ?? []) as Array<{ delivery_note_id: string; description: string | null }>) {
      const k = String(o.delivery_note_id);
      if (!owners.has(k)) owners.set(k, String(o.description ?? ""));
    }
  }
  return rows.map(r => {
    const owner = owners.get(String(r.id));
    const isOrderRow = r.intake_source === "order" || r.stage === "awaiting_goods";
    return { ...r, stage: r.stage ?? null, order_description: owner !== undefined && isOrderRow ? owner : null };
  });
}

async function markOrderArrived(
  req: Request, supabase: SupabaseClient, id: string, _actor?: string,
): Promise<Response> {
  // No partial arrival (owner, 28.11): an order arrived or it did not, and what
  // was missing is written on the order's note. A `partial` in the body is ignored.
  let adoptId: string | null = null;
  let forceNew = false;
  try {
    const body = await req.json();
    // Set by the screen AFTER it asked: adopt this specific waiting delivery, or
    // go ahead and open a new one because none of them is this shipment.
    adoptId  = typeof body?.delivery_note_id === "string" ? body.delivery_note_id : null;
    forceNew = !!body?.force_new;
  } catch { /* no body = a full arrival */ }

  const { data: order, error: fetchErr } = await supabase.from("orders")
    .select("id, supplier_id, supplier_name, description, status, delivery_note_id, customer_name, customer_status, cancelled_at").eq("id", id).maybeSingle();
  if (fetchErr) return json({ error: fetchErr.message }, 500);
  if (!order)   return json({ error: "Order not found" }, 404);
  // A cancelled order's goods are not expected, and cancelOrder may already have
  // removed its row. Undo the cancellation first — that is a separate, deliberate act.
  if (order.cancelled_at)
    return json({ error: "ההזמנה בוטלה — יש לבטל את הביטול לפני סימון הגעה", code: "ORDER_CANCELLED" }, 409);
  if (order.status !== "order_waiting") {
    // Idempotent: pressing "הגיע" twice changes nothing.
    return json({ success: true, alreadyArrived: true });
  }

  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  // ── Is the delivery ALREADY here? ─────────────────────────────────────────
  //
  // The ordinary case is that the supplier's note arrives by EMAIL before the
  // goods do. This used to insert a fresh row regardless, so pressing "הגיע"
  // produced a SECOND row for one physical delivery and left the employee to
  // guess which was real — the exact confusion the pipeline exists to remove.
  //
  // So look first. A candidate is a delivery from this supplier that is still
  // waiting for an invoice and is not already attached to another order.
  //
  // Nothing is attached automatically. The system SUGGESTS and a person confirms
  // (§6.f): only the caller passing `delivery_note_id` adopts a specific row, and
  // an unresolved match comes back as `candidates` for the screen to ask about.
  // Guessing here would silently merge two different deliveries that happened to
  // share a supplier and a week.
  const ARRIVAL_WINDOW_DAYS = 30;
  const since = new Date(Date.now() - ARRIVAL_WINDOW_DAYS * 86_400_000)
    .toISOString().slice(0, 10);

  let noteId: string | null = null;

  const { data: waiting } = await supabase.from("delivery_notes")
    .select("id, note_number, date, supplier_name, intake_source, stage")
    .eq("supplier_id", order.supplier_id)
    .eq("stage", "awaiting_invoice")
    .gte("date", since)
    .order("date", { ascending: false })
    .limit(10);

  const claimed = new Set<string>();
  if (waiting && waiting.length > 0) {
    // Only the ≤10 candidates are asked about — reading every order's link was a
    // list PostgREST cuts at 1000, and a claimed note past the cut was offered again.
    const { data: others, error: othersErr } = await supabase.from("orders")
      .select("delivery_note_id").in("delivery_note_id", waiting.map(n => String(n.id)));
    if (othersErr) return json({ error: `לא ניתן לבדוק אילו תעודות כבר שייכות להזמנה: ${othersErr.message}` }, 500);
    for (const o of others ?? []) claimed.add(String(o.delivery_note_id));
  }
  // The order's own row is not a candidate to merge with itself.
  const candidates = (waiting ?? [])
    .filter(n => !claimed.has(String(n.id)) && String(n.id) !== String(order.delivery_note_id ?? ""));

  // The order opened a row when it was created, so "arrived" normally MOVES that
  // row rather than making another. The offer below is about merging: if the
  // supplier also emailed a note for this same shipment, two rows describe one
  // delivery and the emailed one — which carries the document — should win.
  const ownRow = order.delivery_note_id ? String(order.delivery_note_id) : null;

  if (adoptId) {
    // The screen asked the person and she picked one.
    if (!candidates.some(c => String(c.id) === adoptId))
      return json({ error: "That delivery is not available to attach" }, 409);
    noteId = adoptId;
    // The order's own placeholder held no goods; keeping it would leave a delivery
    // that never happened beside the one that did. But it may hold an INVOICE
    // (attached while the goods were awaited) — that moves to the adopted row
    // rather than being dropped, and so do any other orders riding on it.
    // A row that is not such a placeholder is a real record and is left alone.
    if (ownRow && ownRow !== adoptId) {
      const { data: own } = await supabase.from("delivery_notes")
        .select("id, stage, intake_source, note_number").eq("id", ownRow).maybeSingle();
      if (own && own.intake_source === "order" && own.stage === "awaiting_goods" && !own.note_number) {
        const moveErr = await moveNoteLinks(supabase, ownRow, adoptId);
        if (moveErr) return json({ error: moveErr }, 500);
        // Checked, and in order: the shell is removed only once its orders point
        // at the adopted row — otherwise they would point at a deleted note.
        if (!await checkWrite(supabase, await supabase.from("orders")
          .update({ delivery_note_id: adoptId }).eq("delivery_note_id", ownRow), "re-point orders to the adopted delivery", { ownRow, adoptId })) {
          return json({ error: "ההזמנה לא הועברה לשורה הקיימת — לא בוצע שינוי. נסי שוב." }, 500);
        }
        await checkWrite(supabase, await supabase.from("delivery_notes").delete().eq("id", ownRow), "remove the order's empty own row after adopting", { ownRow, adoptId });
      }
    }
    // The adopted row is past the goods step; its stage now follows its links.
    const res = await recomputeNoteStage(supabase, adoptId, { goodsArrived: true });
    if (res.error) return json({ error: res.error }, 500);
  } else if (ownRow && (candidates.length === 0 || forceNew)) {
    // Nothing else to merge with: this row IS the delivery, and the goods just
    // turned up in it.
    //
    // `forceNew` lands here too, and that is the fix for the worst thing this
    // handler did. "לא, זו סחורה אחרת" means "not the note you found" — it does
    // NOT mean "not the order I am standing on". Inserting a fresh row for it
    // left the order's own row behind, empty and orphaned, so answering the
    // duplicate question opened the duplicate it was asked to prevent: the popup
    // appeared and a new line appeared right behind it.
    //
    // The stage is derived, not set: an invoice attached while the goods were
    // awaited makes the row final at once (a link is final — owner, 28.11), and a
    // row already moved on must not be dragged back.
    const { error: dateErr } = await supabase.from("delivery_notes")
      .update({ date: today }).eq("id", ownRow);
    if (dateErr) return json({ error: dateErr.message }, 500);
    const res = await recomputeNoteStage(supabase, ownRow, { goodsArrived: true });
    if (res.error) return json({ error: res.error }, 500);
    noteId = ownRow;
  } else if (candidates.length > 0 && !forceNew) {
    // Hand the choice back rather than deciding it. The order is left untouched,
    // so nothing has happened yet and the call is safe to repeat.
    return json({ success: false, needsChoice: true, candidates: await withCandidateExtras(supabase, candidates) }, 200);
  }

  if (!noteId) {
    // The delivery row. Goods are in hand and no invoice is attached — the pipeline's
    // starting state. No amount: an order carries no figure worth trusting (D22), and
    // inventing one here would put a number nobody measured in front of a person.
    const { data: note, error: noteErr } = await supabase.from("delivery_notes").insert({
      supplier_id:   order.supplier_id,
      supplier_name: order.supplier_name,
      note_number:   "",
      date:          today,
      amount:        0,
      status:        "pending",
      stage:         "awaiting_invoice" satisfies PipelineStage,
      intake_source: "manual",
    }).select("id").single();
    if (noteErr || !note) return json({ error: "Failed to open delivery", details: noteErr?.message }, 500);
    noteId = String(note.id);
  }
  const note = { id: noteId };

  const { error } = await supabase.from("orders")
    .update({
      status: "order_arrived", arrived_at: nowIso, delivery_note_id: note.id,
      // The one step the system can witness. Only forward, and only past the
      // stages that precede it: an order already marked delivered must not be
      // dragged back to "arrived" by a late goods record.
      ...(order.customer_name && ["customer_waiting", "customer_ordered", null, undefined]
        .includes(order.customer_status as string | null)
        ? { customer_status: "customer_arrived" } : {}),
    })
    .eq("id", id);
  if (error) return json({ error: error.message }, 500);
  // The customer orders riding on this one arrived with it (orders.carried_by).
  const carryErr = await carryArrival(supabase, id, nowIso);
  if (carryErr) return json({ error: carryErr }, 500);
  return json({ success: true, deliveryNoteId: note.id });
}

/**
 * ביטול הזמנה — the line through the notebook entry.
 *
 * "אם מהחברה אמרו שהדגם אזל, שזה לא יופיע כל הזמן על המסך אלא רק בסינון הזמנות
 * לא רלוונטיות." Nothing is deleted: the customer may ask next month whether it
 * was ever ordered, and a page torn out answers nothing.
 *
 * The reason is REQUIRED, and it is the feature rather than paperwork. "אזל אצל
 * הספק" and "הלקוחה התחרטה" lead to opposite next steps — reorder elsewhere, or
 * drop it — and three months later the difference lives only in those words. The
 * same hard 400 the ledger reset uses, for the same reason.
 *
 * The EMPTY SHELL goes with it. An order opens a pipeline row the moment it is
 * placed, and a cancelled order's row describes a delivery that will now never
 * happen — leaving it would put a permanent "ממתין לסחורה" on the goods screen
 * for goods nobody is waiting for. Only the shell: a row that already carried
 * goods, or already holds an invoice, is a real record and stays untouched.
 */
async function cancelOrder(
  req: Request, supabase: SupabaseClient, id: string, actor?: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const reason = String(body?.reason ?? "").trim();

  const { data: order } = await supabase.from("orders")
    .select("id, delivery_note_id, cancelled_at, customer_name").eq("id", id).maybeSingle();
  if (!order) return json({ error: "Order not found" }, 404);
  // The reason is required on a CUSTOMER order only. A supplier order is
  // cancelled with a plain "בטוח?" and no reason (owner, 28.11).
  if (!reason && order.customer_name) return json({ error: "חובה לרשום סיבה לביטול" }, 400);
  if (order.cancelled_at) return json({ success: true, alreadyCancelled: true });

  const { error } = await supabase.from("orders").update({
    cancelled_at:  new Date().toISOString(),
    cancel_reason: reason || null,
    cancelled_by:  actor ?? null,
  }).eq("id", id);
  if (error) return json({ error: error.message }, 500);

  let shellRemoved = false;
  const noteId = order.delivery_note_id ? String(order.delivery_note_id) : null;
  if (noteId) {
    const { data: note } = await supabase.from("delivery_notes")
      .select("id, stage, intake_source, note_number, storage_url, amount")
      .eq("id", noteId).maybeSingle();
    const links = await linkedInvoiceIds(supabase, noteId);
    // A shell and nothing else: opened BY this order, still waiting for goods,
    // carrying no document, no number, no figure and no invoice.
    const isEmptyShell = !!note
      && note.intake_source === "order"
      && note.stage === "awaiting_goods"
      && !note.note_number
      && !note.storage_url
      && !(note.amount && Number(note.amount) !== 0)
      && links.length === 0;
    if (isEmptyShell) {
      // The shell goes only once the order no longer points at it.
      if (await checkWrite(supabase, await supabase.from("orders").update({ delivery_note_id: null }).eq("id", id), "detach an order from its empty shell", { orderId: id, noteId })) {
        shellRemoved = await checkWrite(supabase, await supabase.from("delivery_notes").delete().eq("id", noteId), "remove an empty delivery shell", { orderId: id, noteId });
      }
    }
  }
  return json({ success: true, shellRemoved });
}

/**
 * …and un-crossing it. A supplier who calls back the next morning to say the
 * model is in after all is an ordinary Tuesday, and a cancellation that cannot be
 * undone is one people avoid using — which returns the screen to the state this
 * whole feature exists to fix.
 *
 * The pipeline row is NOT re-created here. Marking "הגיע" opens one, and inventing
 * a second path to the same row is how two rows for one delivery start.
 */
async function uncancelOrder(supabase: SupabaseClient, id: string): Promise<Response> {
  const { error } = await supabase.from("orders")
    .update({ cancelled_at: null, cancel_reason: null, cancelled_by: null })
    .eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

/**
 * PUT /orders/:id/unarrive — "ביטול הגעה" (owner, 28.11). A 👍 pressed by
 * mistake: manager AND employee, no confirmation, and the order can be marked
 * arrived again. Back to `order_waiting`; the customer orders riding on it go
 * back with it; a customer the system moved to `customer_arrived` steps back to
 * `customer_ordered` (only that automatic step — what a person set is kept).
 * The order's own row returns to "waiting for goods" only while it is still the
 * bare row the order opened (no document, no number, no invoice). Carries no
 * figure, so it is open to employees. Mirrors `unarriveOrd` in demoWrites.
 */
async function unarriveOrder(supabase: SupabaseClient, id: string): Promise<Response> {
  const { data: order, error: readErr } = await supabase.from("orders")
    .select("id, status, delivery_note_id").eq("id", id).maybeSingle();
  if (readErr) return json({ error: readErr.message }, 500);
  if (!order) return json({ error: "Order not found" }, 404);
  if (order.status !== "order_arrived") return json({ success: true, alreadyWaiting: true });

  const { data: riders } = await supabase.from("orders")
    .select("id").eq("carried_by", id).eq("status", "order_arrived");
  const ids = [id, ...((riders ?? []) as Array<{ id: string }>).map(r => String(r.id))];
  const { error: backErr } = await supabase.from("orders")
    .update({ status: "order_waiting", arrived_at: null }).in("id", ids);
  if (backErr) return json({ error: backErr.message }, 500);
  const { error: custErr } = await supabase.from("orders")
    .update({ customer_status: "customer_ordered" })
    .in("id", ids).eq("customer_status", "customer_arrived");
  if (custErr) return json({ error: custErr.message }, 500);

  const noteId = order.delivery_note_id ? String(order.delivery_note_id) : null;
  if (noteId) {
    const { data: note } = await supabase.from("delivery_notes")
      .select("id, intake_source, note_number, storage_url").eq("id", noteId).maybeSingle();
    const links = await linkedInvoiceIds(supabase, noteId);
    if (note && note.intake_source === "order" && !note.note_number && !note.storage_url && links.length === 0) {
      const { error } = await supabase.from("delivery_notes")
        .update({ stage: "awaiting_goods" satisfies PipelineStage, status: "pending" }).eq("id", noteId);
      if (error) return json({ error: error.message }, 500);
    }
  }
  return json({ success: true });
}

// ─── Returns ──────────────────────────────────────────────────────────────────
// Whitelist: supplier_id, date (from dateIso), amount, reason, invoice_id,
//            status, created_by, email_sender
// Excluded: id (DB auto-generates), date display string, supplier name (no column),
//           dateIso key (value maps to `date`), originalInvoiceId key → invoice_id

function returnToRow(body: Record<string, unknown>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (body.supplierId        !== undefined) row.supplier_id = body.supplierId;
  if (body.dateIso           !== undefined) row.date        = body.dateIso;   // ISO value → date column
  row.amount = body.amount ?? 0;   // tracking-only returns have no amount → default 0 (NOT NULL)
  if (body.reason            !== undefined) row.reason      = body.reason;
  if (body.detail            !== undefined) row.detail      = body.detail;
  if (body.originalInvoiceId !== undefined) row.invoice_id  = body.originalInvoiceId;
  // `status` is NOT taken from the body (28.11.2026): a return's state is
  // derived (`returnState`, _shared/matching.ts). Create writes `ממתינה לזיכוי`,
  // a credit writes `זוכתה`, and only PUT /returns/:id/status writes `נדחתה`.
  if (body.employeeId        !== undefined) row.employee_id = body.employeeId || null;
  // Sending address of the supplier credit note that closed this return
  // (migration 20260802010000). Ingest writes it directly with the service role;
  // it is whitelisted here so a re-file / hand correction through the API can
  // carry it too instead of silently dropping it. snake_case first, camelCase
  // second so the frontend value wins — same ordering rule as the statement and
  // invoice mappings.
  if (body.email_sender      !== undefined) row.email_sender = body.email_sender;
  if (body.senderEmail       !== undefined) row.email_sender = body.senderEmail;
  // Intentionally excluded: body.id, body.date (display), body.supplier (no column), body.createdBy (display)
  return row;
}

async function createReturn(req: Request, supabase: SupabaseClient, role = "manager"): Promise<Response> {
  const body = await req.json();
  // Not from an employee (second review, ק11): the amount is the credit note's
  // to set — a figure she typed steered which return a credit would close.
  if (role !== "manager") delete body.amount;
  // Returns are tracking-only: amount is NOT required (defaults to 0; the matching
  // credit note sets it later). Only supplier + reason are mandatory (spec/01-PRD.md §6).
  if (!body.supplierId || !body.reason)
    return json({ error: "supplierId and reason are required" }, 400);

  const row = { ...returnToRow(body), status: RETURN_AWAITING_STATUS };
  const { data, error } = await supabase.from("returns").insert(row).select("id").single();
  if (error || !data) return json({ error: error?.message }, 500);

  // Balance is computed in the frontend (opening + Σ invoices − Σ non-cancelled
  // payments; credit notes are negative invoices). Returns do NOT move the balance
  // directly — only a matching credit note does. No balance RPC. (spec/06-RULES.md §2)
  return json({ id: data.id }, 201);
}

async function updateReturn(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const row = returnToRow(body);
  if (Object.keys(row).length === 0) return json({ error: "No fields to update" }, 400);

  const { error } = await supabase.from("returns").update(row).eq("id", id);
  if (error) return json({ error: error.message }, 500);

  // No balance mutation — balance is frontend-computed (spec/06-RULES.md §2).
  return json({ success: true });
}

async function updateReturnStatus(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const { status } = await req.json();
  // Only rejection is set by hand (and undone); זוכתה comes from a credit link.
  if (status !== RETURN_REJECTED_STATUS && status !== RETURN_AWAITING_STATUS)
    return json({ error: `status must be ${RETURN_REJECTED_STATUS} or ${RETURN_AWAITING_STATUS}` }, 400);
  const { data: ret } = await supabase.from("returns")
    .select("id, status, credit_invoice_id, supplier_credit_note_number").eq("id", id).maybeSingle();
  if (!ret) return json({ error: "Return not found" }, 404);
  if (returnState(ret) === "credited") return json({ error: "לחזרה יש זיכוי — אי אפשר לסמן אותה כנדחתה" }, 409);

  const { error } = await supabase.from("returns").update({ status }).eq("id", id);
  if (error) return json({ error: error.message }, 500);

  // No balance mutation — balance is frontend-computed (spec/06-RULES.md §2).
  return json({ success: true });
}

// ─── Statements ───────────────────────────────────────────────────────────────
// Whitelist: supplier_id, month, our_balance, vendor_balance, diff, status, uploaded_at,
//            email_sender, match_method
// Excluded: supplier_name (no DB column), id (DB auto-generates)
// email_sender / match_method record WHO sent the statement and HOW the supplier was
// resolved, so the screen can say so and offer an override. Same camelCase-OR-snake_case
// acceptance as the invoice mapping above (senderEmail → email_sender).

async function createStatement(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  if (!body.supplierId && !body.supplier_id)
    return json({ error: "supplierId is required" }, 400);

  const { data, error } = await supabase.from("vendor_statements")
    .insert({
      supplier_id:    body.supplierId    ?? body.supplier_id,
      month:          body.month,
      our_balance:    body.ourBalance    ?? body.our_balance    ?? 0,
      vendor_balance: body.vendorBalance ?? body.vendor_balance ?? null,
      diff:           body.diff          ?? 0,
      status:         body.status        ?? "pending",
      uploaded_at:    body.uploadedAt    ?? body.uploaded_at    ?? new Date().toISOString(),
      email_sender:   body.senderEmail   ?? body.email_sender   ?? null,
      match_method:   body.matchMethod   ?? body.match_method   ?? null,
      // supplier_name intentionally excluded — no such column in vendor_statements
    })
    .select("id").single();

  if (error || !data) return json({ error: error?.message }, 500);
  // Records OUR balance on arrival (opening+Σinvoices−Σnon-cancelled payments) and
  // the difference, as a filing record. No verdict and no alert: the check is the
  // owner's, by hand (28.11.2026, spec/01-PRD.md §7). Never trust a supplied
  // our_balance (that's how a debit/placeholder figure used to leak through).
  await reconcileStatement(supabase, data.id as string);
  return json({ id: data.id }, 201);
}

const STATEMENT_STATUSES: unknown[] = ["pending", "matched", "mismatch", "investigating", "needs_review"];

async function resolveStatement(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const updates: Record<string, unknown> = {};
  if (body.status        !== undefined) {
    // The vocabulary the screen knows (useStatements.ts VendorStatementStatus) and
    // ingest writes. Anything else is a typo that would drop the row out of every
    // filter on the page.
    if (!STATEMENT_STATUSES.includes(body.status))
      return json({ error: `status must be one of: ${STATEMENT_STATUSES.join(", ")}` }, 400);
    updates.status = body.status;
    // `resolved_at` marks when the gap was closed: stamped on the move TO matched
    // (kept if it was already matched), cleared when the row is re-opened.
    if (body.status === "matched") {
      const { data: cur } = await supabase.from("vendor_statements")
        .select("status, resolved_at").eq("id", id).maybeSingle();
      if (!(cur?.status === "matched" && cur?.resolved_at)) updates.resolved_at = new Date().toISOString();
    } else {
      updates.resolved_at = null;
    }
  }
  if (body.ourBalance    !== undefined) updates.our_balance    = body.ourBalance;
  if (body.vendorBalance !== undefined) updates.vendor_balance = body.vendorBalance;
  if (body.diff          !== undefined) updates.diff           = body.diff;
  // snake_case first, camelCase second so the frontend value wins — same ordering
  // rule as invoiceToRow (a frontend edit ships BOTH representations).
  if (body.email_sender  !== undefined) updates.email_sender   = body.email_sender;
  if (body.senderEmail   !== undefined) updates.email_sender   = body.senderEmail;
  // The reconciliation note the manager writes while comparing the two ledgers.
  // Without this the screen's "הערות התאמה" box had nowhere to land and a save
  // came back "No fields to update" — the note lived only until the page closed.
  if (body.resolution_notes !== undefined) updates.resolution_notes = body.resolution_notes;
  if (body.resolutionNotes  !== undefined) updates.resolution_notes = body.resolutionNotes;

  // Assigning a supplier HERE is by definition a hand correction — that is what the
  // screen's "change supplier" override does — so the route is recorded as 'manual'.
  const supplierId = body.supplierId ?? body.supplier_id;
  if (supplierId !== undefined) {
    updates.supplier_id  = supplierId;
    updates.match_method = "manual";
  }
  // ...unless the caller states the route explicitly (e.g. re-running an automatic
  // match through this endpoint), which overrides the 'manual' default above.
  if (body.match_method  !== undefined) updates.match_method   = body.match_method;
  if (body.matchMethod   !== undefined) updates.match_method   = body.matchMethod;

  if (Object.keys(updates).length === 0) return json({ error: "No fields to update" }, 400);
  const { error } = await supabase.from("vendor_statements").update(updates).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// ─── Statement reconciliation (StatementReconciliation §7) ─────────────────────
// Reconciliation only FLAGS the gap; it never edits data (§5).
//
// This used to hold an inline `computeOurBalance` — a FOURTH copy of the balance rule
// (spec/06-RULES.md §9), and it chose differently from every other copy in two ways:
//   · it summed EVERY invoice, including rows flagged is_duplicate / has_error, so a
//     suspected double-charge inflated what the supplier was owed here while the
//     screens excluded it;
//   · it matched on |diff| < 0.01, a tolerance band the owner's rule does not have —
//     `תואם` is diff EXACTLY zero.
// Both are gone: the figure now comes from the shared engine and nothing else.

interface StatementLedgerResult {
  ourBalance:         number;
  paymentArrangement: boolean;
  /** Carried along so the mismatch alert does not re-read the same supplier row. */
  supplierName:       string;
}

/**
 * OUR balance for a supplier, computed by the SHARED ledger engine — the identical
 * `buildLedger` the statements screen, the supplier page and the supplier list all
 * call (spec/06-RULES.md §9). The DB rows are re-shaped here into exactly the field
 * names `useInvoices` / `usePayments` hand it; feeding it anything else would make
 * the twin worthless and put the server back in disagreement with the screen.
 *
 * ⚠️ The body below is a deliberate line-for-line copy of `computeStatementLedger`
 * in invoices-ingest. Two functions writing the same column from the same engine
 * must map the raw rows the same way, or the divergence merely moves from the
 * arithmetic into the mapping. Change both together.
 *
 * Returns null when a read failed — the caller then leaves the statement's status
 * alone rather than filing a verdict it could not compute.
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
  supplierId: string,
): Promise<StatementLedgerResult | null> {
  // All three reads are independent — the supplier row is only consumed after the
  // ledger is built, so awaiting it first just serialised a round-trip. `name` rides
  // along because the caller needs it for the mismatch alert and was re-reading this
  // same row to get it.
  const [
    { data: sup, error: supErr },
    { data: invRows, error: invErr },
    { data: payRows, error: payErr },
    { data: resetRows, error: resetErr },
  ] = await Promise.all([
    supabase.from("suppliers")
      .select("name, opening_balance, payment_arrangement")
      .eq("id", supplierId)
      .maybeSingle(),
    pagedForSupplier(supabase, "invoices", "id, supplier_id, total_amount, invoice_date, invoice_number, is_duplicate, has_error", supplierId),
    pagedForSupplier(supabase, "payments", "id, supplier_id, amount, payment_date, payment_type, status, receipt_settled_at", supplierId),
    // A statement is compared against OUR balance, so it has to be the same
    // balance the screens show. Reading the ledger here without the resets would
    // reconcile against a figure nobody sees any more and raise a mismatch alert
    // for every supplier whose ledger was ever zeroed.
    supabase.from("ledger_resets")
      .select("id, supplier_id, reset_on, reason")
      .eq("supplier_id", supplierId),
  ]);
  if (supErr) {
    console.error("[reconcileStatement] supplier read failed:", supErr.message);
    return null;
  }
  if (invErr || payErr || resetErr) {
    console.error("[reconcileStatement] ledger read failed:", invErr?.message ?? payErr?.message ?? resetErr?.message);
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
    supplierName:       (sup?.name as string | null) ?? "",
  };
}

// Record our ledger figure beside a vendor statement. It used to draw a verdict
// (status 'matched' / 'mismatch') and raise a `statement_mismatch` alert; the owner
// removed the automatic comparison on 28.11.2026 — a statement is checked by hand
// ("בדקתי · תואם / לא תואם", statement_checks), and its stored status is left alone.
async function reconcileStatement(supabase: SupabaseClient, id: string): Promise<Response> {
  const { data: st } = await supabase.from("vendor_statements")
    .select("id, supplier_id, vendor_balance, status").eq("id", id).maybeSingle();
  if (!st) return json({ error: "Statement not found" }, 404);

  // No supplier → no ledger of ours to record.
  if (!st.supplier_id) {
    return json({ success: true, status: st.status ?? "needs_review", ourBalance: null,
      vendorBalance: st.vendor_balance == null ? null : Number(st.vendor_balance), diff: null });
  }

  const ledger = await computeStatementLedger(supabase, st.supplier_id as string);
  if (!ledger) return json({ error: "Ledger read failed" }, 500);

  const ourBalance = ledger.ourBalance;
  // The supplier's figure was never read (NULL, never a fabricated 0): there is no
  // difference to record.
  const vendorBalance = st.vendor_balance == null ? null : Number(st.vendor_balance);
  const diff = vendorBalance == null ? null : statementDiff(ourBalance, vendorBalance);   // our − vendor
  // Checked: the reply carries the new figures, and the list reads the row — a
  // failed write showed one number here and the old one there.
  const { error: stErr } = await supabase.from("vendor_statements").update({ our_balance: ourBalance, diff: diff ?? 0 }).eq("id", id);
  if (stErr) return json({ error: `היתרה חושבה אך לא נשמרה בכרטסת: ${stErr.message}` }, 500);
  return json({ success: true, status: st.status ?? null, ourBalance, vendorBalance, diff });
}

// ─── Document re-classification (document_misclassified alert) ─────────────────
// The AI filed a document as "not an invoice". When a human picks the correct type
// in the re-classify popup, re-FILE the document into the right table so it shows in
// the correct list, then resolve the originating alert.
//
//   docType (Hebrew)  → target table
//   ─────────────────────────────────────────────────────────────────
//   חשבונית           → invoices        (invoice_type 'חשבונית')
//   זיכוי             → invoices        (invoice_type 'זיכוי' — credit note = negative invoice)
//   תעודת משלוח       → delivery_notes  (status 'unlinked')
//   כרטסת             → vendor_statements (status 'needs_review')
//   אחר               → no record; just resolve the alert
//
// The document reference (drive_file_link / storage_url / message_link / gmail id)
// and the typed supplier name ride along from the alert payload. Amounts/numbers are
// left blank for the owner to complete in the target screen.
function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// ─── Supplier auto-create (Suppliers PART 3B) ──────────────────────────────────
// Resolve a supplier by ח.פ (PRIMARY) then name; if NEITHER matches, AUTO-CREATE a
// minimal supplier from whatever is available (name and/or hp) and mark it incomplete
// via the `needs_details` flag (the SOURCE OF TRUTH), keeping a short human note too.
// NOTE: the "השלם פרטים" ALERT is piece C — deliberately NOT raised here.
const INCOMPLETE_SUPPLIER_NOTE = "נוצר אוטומטית — יש להשלים פרטי ספק (ח.פ / איש קשר / טלפון)";

// Tax-id normalizer — digits only, so "51-423-789 / 0" and "514237890" compare equal.
function normalizeHp(s: string | null | undefined): string {
  return (s ?? "").replace(/\D/g, "");
}

// ─── Fuzzy supplier matching (mirrors invoices-ingest findBestSupplier) ────────
// So the manual/reclassify resolve paths match a name-only supplier despite spelling
// differences ("תנובה" vs "תנובה בע\"מ"), instead of the old exact-name miss → dup.
interface SupplierMatchRow { id: string; name: string; hp: string | null; alt_names?: string[] | null }

function normalizeForMatch(s: string): string {
  return s.toLowerCase()
    .replace(/[֑-ׇ]/g, "")                              // niqqud / cantillation
    .replace(/['"`׳״‘’“”]/g, "")    // quotes / geresh / gershayim
    .replace(/[^א-תa-z0-9\s]/g, "")                     // keep Hebrew + latin alnum + space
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

// Best name match among the loaded suppliers (score ≥ threshold), or null.
function findBestSupplierRow(typed: string, rows: SupplierMatchRow[], threshold = 0.85): SupplierMatchRow | null {
  let best: { row: SupplierMatchRow; score: number } | null = null;
  for (const s of rows) {
    // The aliases count exactly like the name — same as findBestSupplier in ingest.
    for (const candidate of [s.name, ...(s.alt_names ?? [])]) {
      if (!candidate) continue;
      const score = similarityScore(typed, candidate);
      if (!best || score > best.score) best = { row: s, score };
    }
  }
  return best && best.score >= threshold ? best.row : null;
}

async function resolveOrCreateSupplier(
  supabase: SupabaseClient,
  supplierName: string | undefined,
  hp?: string | undefined,
): Promise<string | null> {
  const normHp = normalizeHp(hp);
  // Load candidates once (small table) so hp + fuzzy-name matching runs in memory.
  const { data: rows } = await supabase.from("suppliers").select("id, name, hp, alt_names");
  const suppliers = (rows ?? []) as SupplierMatchRow[];

  // 1. PRIMARY — match by ח.פ (business number). Authoritative.
  if (normHp) {
    const byHp = suppliers.find(s => normalizeHp(s.hp) === normHp);
    if (byHp) return byHp.id;
  }
  // 2. FUZZY NAME fallback (same 0.85 matcher as invoice ingest) — used ONLY when
  //    ח.פ gave no match. Catches spelling variants a ".eq(name)" used to miss.
  if (supplierName) {
    const match = findBestSupplierRow(supplierName, suppliers);
    if (match) {
      // Gap #5: matched a name-only supplier but the doc carries a ח.פ it lacks →
      // back-fill so every future doc dedupes by ח.פ (never overwrite a different hp).
      if (normHp && !normalizeHp(match.hp)) {
        await checkWrite(supabase, await supabase.from("suppliers").update({ hp: normHp }).eq("id", match.id), "back-fill a supplier's ח.פ", { supplierId: match.id });
      }
      return match.id;
    }
  }
  // 3. Nothing to match on or create from.
  if (!supplierName && !normHp) return null;
  // 4. AUTO-CREATE from whatever is available (name and/or hp), flagged incomplete
  //    via needs_details=true (source of truth) + a short human note.
  const { data, error } = await supabase.from("suppliers")
    .insert({ name: supplierName || "ספק ללא שם", hp: normHp || null, needs_details: true, notes: INCOMPLETE_SUPPLIER_NOTE })
    .select("id").single();
  if (error || !data) return null;
  // PART 3C: raise the "השלם פרטים" alert for the freshly-created incomplete supplier.
  await raiseSupplierIncompleteAlert(supabase, data.id as string, supplierName || "ספק ללא שם");
  return data.id as string;
}

// ─── Supplier "השלם פרטים" alert (Suppliers PART 3C) ───────────────────────────
// Raised when a supplier is auto-created (needs_details=true). Idempotent per the
// alert super-rules (07-ALERTS.md): skips if an unresolved supplier_incomplete alert
// already exists for this supplier. Clicking it opens the supplier (payload.supplierId).
async function raiseSupplierIncompleteAlert(
  supabase: SupabaseClient,
  supplierId: string,
  supplierName: string,
): Promise<void> {
  const { data: existing } = await supabase.from("alerts")
    .select("id")
    .eq("type", "supplier_incomplete")
    .eq("payload->>supplierId", supplierId)
    .neq("status", "resolved")
    .limit(1);
  if (existing && existing.length) return;
  await checkWrite(supabase, await supabase.from("alerts").insert({
    type:    "supplier_incomplete",
    title:   "ספק – חסר פרטים",
    message: "ספק חדש נוצר — יש להשלים פרטים",
    status:  "unread",
    payload: { supplierId, typedSupplierName: supplierName },
  }), "raise supplier_incomplete for a new supplier", { supplierId });
}

async function reclassifyDocument(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  const docType: string = (body.docType ?? body.type ?? "").toString().trim();
  if (!docType) return json({ error: "docType is required" }, 400);

  const alertId:        string | undefined = body.alertId;
  const supplierName:   string | undefined = body.supplierName ?? body.typedSupplierName;
  const driveFileLink:  string | undefined = body.driveFileLink ?? body.documentUrl;
  const storageUrl:     string | undefined = body.storageUrl ?? body.storagePath;
  const messageLink:    string | undefined = body.messageLink;
  const gmailMessageId: string | undefined = body.gmailMessageId;
  // The second caller: a statement that was really an invoice ("שינוי סוג מסמך"
  // on the statement page). Its supplier is already known, so it is passed by id
  // rather than re-guessed from a name.
  const statementId:    string | undefined = body.statementId;
  const knownSupplier:  string | undefined = body.supplierId || undefined;

  // A statement may only BECOME something. "אחר" (or "כרטסת") would remove the
  // row and file nothing — the document would leave the system with no trace.
  if (statementId && !["חשבונית", "זיכוי", "תעודת משלוח"].includes(docType)) {
    return json({ error: "a statement can only be changed to an invoice, credit note or delivery note" }, 400);
  }

  // Idempotent per alert: the alert is resolved at the end of a successful run, so
  // a second press (double click, retry after a slow answer) finds it resolved and
  // files nothing — otherwise every press created another copy of the document.
  //
  // The check is a CLAIM, not a read: one conditional update moves the alert to
  // resolved only if it is still in the status we saw, so of two concurrent
  // requests exactly one gets the row back and files the document. If filing then
  // fails, the claim is released so she can try again.
  let claimedFrom: string | null = null;
  if (alertId) {
    const { data: alert, error: readErr } = await supabase.from("alerts")
      .select("id, status").eq("id", alertId).maybeSingle();
    if (readErr) return json({ error: readErr.message }, 500);
    if (alert?.status === "resolved")
      return json({ success: true, alreadyResolved: true, docType, table: null, id: null }, 200);
    if (alert) {
      const { data: claimed, error: claimErr } = await supabase.from("alerts")
        .update({ status: "resolved", resolved_at: new Date().toISOString() })
        .eq("id", alertId).eq("status", alert.status).select("id");
      if (claimErr) return json({ error: claimErr.message }, 500);
      if (!claimed || claimed.length === 0)
        return json({ success: true, alreadyResolved: true, docType, table: null, id: null }, 200);
      claimedFrom = String(alert.status);
    }
  }
  const releaseClaim = async () => {
    if (!alertId || claimedFrom === null) return;
    const { error } = await supabase.from("alerts")
      .update({ status: claimedFrom, resolved_at: null }).eq("id", alertId);
    if (error) await checkWrite(supabase, { error }, "release a reclassify claim on an alert", { alertId });
  };

  let table: string | null = null;
  let recordId: string | null = null;

  // A throw anywhere below (supplier lookup, upload) must not leave the alert
  // claimed with no record filed — the document would vanish from the queue.
  try {
    if (docType === "חשבונית" || docType === "זיכוי") {
      const supplierId = knownSupplier ?? await resolveOrCreateSupplier(supabase, supplierName);
      const { data, error } = await supabase.from("invoices").insert({
        supplier_id:     supplierId,
        supplier_name:   supplierName ?? "",
        invoice_type:    docType,
        status:          "ממתין",
        drive_file_link: driveFileLink ?? null,
        storage_url:     storageUrl ?? null,
        message_link:    messageLink ?? null,
        gmail_message_id: gmailMessageId ?? null,
      }).select("id").single();
      if (error || !data) { await releaseClaim(); return json({ error: `Failed to create invoice: ${error?.message}` }, 500); }
      table = "invoices"; recordId = data.id;
    } else if (docType === "תעודת משלוח") {
      const supplierId = knownSupplier ?? await resolveOrCreateSupplier(supabase, supplierName);
      const { data, error } = await supabase.from("delivery_notes").insert({
        supplier_id:     supplierId,
        supplier_name:   supplierName ?? "",
        note_number:     "",
        date:            new Date().toISOString().slice(0, 10),
        amount:          0,
        status:          "unlinked",
        drive_file_link: driveFileLink ?? null,
        storage_url:     storageUrl ?? null,
      }).select("id").single();
      if (error || !data) { await releaseClaim(); return json({ error: `Failed to create delivery note: ${error?.message}` }, 500); }
      table = "delivery_notes"; recordId = data.id;
    } else if (docType === "כרטסת") {
      // A statement never creates a supplier card (PRD §7.4) — look up only, and
      // leave it an orphan for "שינוי ספק" when nothing matches. The balance is NULL,
      // not 0: nobody has read it yet, and a 0 showed the whole ledger as the gap.
      const { data: supRows } = await supabase.from("suppliers").select("id, name, hp, alt_names");
      const supplierId = supplierName
        ? (findBestSupplierRow(supplierName, (supRows ?? []) as SupplierMatchRow[])?.id ?? null)
        : null;
      const { data, error } = await supabase.from("vendor_statements").insert({
        supplier_id:     supplierId,
        month:           body.month ?? currentMonth(),
        vendor_balance:  null,
        our_balance:     0,
        diff:            0,
        status:          "needs_review",
        uploaded_at:     new Date().toISOString(),
        drive_file_link: driveFileLink ?? null,
        storage_url:     storageUrl ?? null,
      }).select("id").single();
      if (error || !data) { await releaseClaim(); return json({ error: `Failed to create statement: ${error?.message}` }, 500); }
      table = "vendor_statements"; recordId = data.id;
    }
  } catch (e) {
    await releaseClaim();
    throw e;
  }
  // docType 'אחר' (or anything else) → no record created; the alert is still resolved.

  // The originating alert was resolved by the claim above (it leaves the queue).

  // The statement row goes only now, AFTER the new record exists — and its
  // Storage file stays, because the new record points at the same path (this
  // is why it is not deleteStatement, which removes the file too). Alerts raised
  // about it as a statement are closed: they describe a statement that no
  // longer exists.
  if (statementId) {
    const { error: delErr } = await supabase.from("vendor_statements").delete().eq("id", statementId);
    if (delErr) return json({ error: `Created ${table} ${recordId}, but the statement was not removed: ${delErr.message}` }, 500);
    const closed = await checkWrite(supabase, await supabase.from("alerts").update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("payload->>statementId", statementId), "close the alerts of a reclassified statement", { statementId });
    if (!closed) return json({ success: true, docType, table, id: recordId, warnings: ["המסמך סווג מחדש, אבל ההתראות של הכרטסת הישנה לא נסגרו — אפשר לסמן אותן כטופלו."] }, 201);
  }

  return json({ success: true, docType, table, id: recordId }, 201);
}

// ─── Gmail helpers (used by createPaymentFromAlert) ───────────────────────────

// gmailAccessToken was a THIRD copy of the same refresh-token exchange, with
// weaker error handling (it never checked resp.ok). It now delegates.
const gmailAccessToken = getGoogleAccessToken;

async function gmailLabelId(token: string, name: string): Promise<string | null> {
  const resp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/labels", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) return null;
  const data = await resp.json() as { labels?: Array<{ id: string; name: string }> };
  return data.labels?.find(l => l.name === name)?.id ?? null;
}

async function gmailMarkProcessed(token: string, messageId: string, labelId: string): Promise<void> {
  // Read the answer: a label that did not land left the email in the payments
  // query, re-read every five minutes (the source_message_id dedup saved the
  // data, not the loop).
  const resp = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/modify`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ addLabelIds: [labelId], removeLabelIds: ["UNREAD"] }),
    },
  );
  if (!resp.ok) throw new Error(`gmail modify(${messageId}) failed: ${resp.status} ${await resp.text()}`);
}

// ─── Payments from alert ───────────────────────────────────────────────────────

async function createPaymentFromAlert(req: Request, supabase: SupabaseClient): Promise<Response> {
  const { alertId, supplierId } = await req.json();
  if (!alertId || !supplierId) return json({ error: "alertId and supplierId are required" }, 400);

  const { data: alert } = await supabase
    .from("alerts")
    .select("*")
    .eq("id", alertId)
    .maybeSingle();

  if (!alert) return json({ error: "Alert not found" }, 404);

  const payload = (alert.payload ?? alert.details) as Record<string, unknown> | null;
  if (!payload) return json({ error: "Alert has no payload" }, 400);

  // Insert payment (unique index on source_message_id prevents duplicates)
  let paymentId: string | null = null;
  const { data: pay, error: payErr } = await supabase.from("payments").insert({
    supplier_id:       supplierId,
    amount:            payload.amount,
    payment_type:      payload.paymentType,
    payment_date:      payload.paymentDate,
    value_date:        payload.valueDate ?? null,
    reference:         payload.reference ?? "",
    notes:             payload.notes ?? "",
    status:            "paid",
    source:            "email",
    email_received_at: payload.emailReceivedAt ?? null,
    source_message_id: payload.gmailMessageId ?? null,
  }).select("id").single();

  if (payErr) {
    if (payErr.code !== "23505") return json({ error: payErr.message }, 500);
    // 23505 = unique violation → payment already exists, proceed to mark+resolve
  } else {
    paymentId = pay?.id ?? null;
  }

  // Mark Gmail message as processed (best effort — don't fail the whole request)
  const gmailMessageId = payload.gmailMessageId as string | null;
  if (gmailMessageId) {
    try {
      const token   = await gmailAccessToken();
      const labelId = await gmailLabelId(token, "תשלומים שנקלטו");
      if (labelId) await gmailMarkProcessed(token, gmailMessageId, labelId);
    } catch (e) {
      console.error("Gmail mark-processed failed:", e);
      await logFailure(supabase, "label the payment email processed in Gmail", e, { gmailMessageId });
    }
  }

  // Resolve the alert — checked: a failed close left the alert asking for a
  // payment that is already in.
  const closed = await checkWrite(supabase, await supabase.from("alerts")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("id", alertId), "close the payment alert after recording the payment", { alertId, paymentId });

  return json({ success: true, paymentId, warnings: closed ? [] : ["התשלום נרשם, אבל ההתראה לא נסגרה — אפשר לסמן אותה כטופלה."] });
}

// ─── Alerts ───────────────────────────────────────────────────────────────────

async function createAlert(req: Request, supabase: SupabaseClient): Promise<Response> {
  // The live table (docs/02-DATA-MODEL.md `alerts`): `title` is NOT NULL, the
  // structured data lives in `payload` — there is no `details` column any more.
  // `details` is still ACCEPTED from callers, as an alias for payload.
  const { type, title, message, payload, details } = await req.json();
  if (!type || !message) return json({ error: "type and message are required" }, 400);
  const { data, error } = await supabase.from("alerts")
    .insert({
      type,
      title:   title || message,
      message,
      status:  "unread",
      payload: payload ?? details ?? null,
    })
    .select("id").single();
  if (error || !data) return json({ error: error?.message }, 500);
  return json({ id: data.id }, 201);
}

// Delete a statement, and the stored copy of the document with it.
//
// A statement is a REPORT, not a financial record: nothing references it, and the
// ledger it is compared against is computed from invoices and payments, so
// removing one moves no balance. That is what makes a hard delete safe here where
// suppliers get deactivation instead.
//
// The Storage object goes too. Leaving it behind would accumulate files no screen
// can reach and no one can account for — the row is the only handle on them.
// A Storage failure is logged and does NOT block the row delete: an orphaned file
// is a smaller problem than a row the owner cannot get rid of.
async function deleteStatement(supabase: SupabaseClient, id: string): Promise<Response> {
  const { data: stmt } = await supabase
    .from("vendor_statements").select("id, storage_url").eq("id", id).maybeSingle();
  if (!stmt) return json({ error: "statement not found" }, 404);

  let storage = "skipped";
  const path = (stmt.storage_url ?? "").trim();
  if (path && !/^https?:\/\//i.test(path)) {
    const { error: rmErr } = await supabase.storage.from("documents").remove([path]);
    storage = rmErr ? `failed: ${rmErr.message}` : "deleted";
  }

  const { error } = await supabase.from("vendor_statements").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, storage });
}

// ─── Supplier notes (per-supplier CRM log) ────────────────────────────────────
//
// A LIST of dated, authored notes — unlike suppliers.notes, which is one
// overwritable blob. Notes belong to the SUPPLIER and are written from wherever a
// supplier is in focus; `tag` records which screen that was.
//
// `author_email` is stamped HERE from the verified JWT and is never read from the
// request body. A client-supplied author is a client-chosen author.

const NOTE_TAGS = ["suppliers", "payments", "statements"];

async function listSupplierNotes(supabase: SupabaseClient, supplierId: string): Promise<Response> {
  if (!supplierId) return json({ error: "supplierId is required" }, 400);
  const { data, error } = await supabase
    .from("supplier_notes")
    .select("*")
    .eq("supplier_id", supplierId)
    .order("created_at", { ascending: false });   // newest first — the only order the panel wants
  if (error) return json({ error: error.message }, 500);
  return json(data ?? []);
}

async function createSupplierNote(
  req: Request, supabase: SupabaseClient, authorEmail?: string,
): Promise<Response> {
  const body = await req.json();
  const supplierId = String(body.supplierId ?? body.supplier_id ?? "").trim();
  const text       = String(body.body ?? "").trim();
  if (!supplierId) return json({ error: "supplierId is required" }, 400);
  if (!text)       return json({ error: "an empty note is not saved" }, 400);

  // An unknown tag is coerced rather than rejected: the tag is derived from the
  // screen, so a bad one is our bug, and losing the note would be the wrong
  // punishment for it.
  const rawTag = String(body.tag ?? "suppliers");
  const tag = NOTE_TAGS.includes(rawTag) ? rawTag : "suppliers";

  const { data, error } = await supabase
    .from("supplier_notes")
    .insert({ supplier_id: supplierId, body: text, tag, author_email: authorEmail ?? null })
    .select()
    .single();
  if (error) return json({ error: error.message }, 500);
  return json(data, 201);
}

// ── Ledger resets ────────────────────────────────────────────────────────────
//
// A declared zero point for one supplier. See 20260907000000 for why this is a
// row and not a rewrite; the arithmetic lives in ledgerEngine's buildLedger.
//
// MANAGER-ONLY. Not listed in employeeMayAccess, and it must stay that way: an
// employee never sees a balance, so there is nothing here she could be asked to
// judge — and `reason` is free text that will contain figures.
// ✓ on a row of OUR ledger: "this one is on the supplier's statement too".
// Keyed by supplier + ledger row id, never by statement — the owner's rule is
// that a tick is certain and stays (20261021010000). `marked: false` removes it.
async function setLedgerMark(req: Request, supabase: SupabaseClient, authorEmail?: string): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const supplierId = String(body.supplierId ?? "").trim();
  const rowId      = String(body.rowId ?? "").trim();
  if (!supplierId || !rowId) return json({ error: "supplierId and rowId are required" }, 400);
  // A reset line is a declaration, not a movement the supplier could list.
  if (rowId.startsWith("reset:")) return json({ error: "a reset line cannot be marked" }, 400);

  if (body.marked === false) {
    const { error } = await supabase.from("ledger_marks").delete()
      .eq("supplier_id", supplierId).eq("row_id", rowId);
    if (error) return json({ error: error.message }, 500);
    return json({ success: true, marked: false });
  }
  const { error } = await supabase.from("ledger_marks").upsert(
    { supplier_id: supplierId, row_id: rowId, marked_by: authorEmail ?? null, marked_at: new Date().toISOString() },
    { onConflict: "supplier_id,row_id" },
  );
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, marked: true });
}

async function createLedgerReset(
  req: Request, supabase: SupabaseClient, supplierId: string, authorEmail?: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const reason = String(body.reason ?? "").trim();
  // The reason is the feature. A zero with no explanation is a worse artefact
  // than the tangle it replaced, so this is a hard 400 and not a default string.
  if (!reason) return json({ error: "חובה לרשום סיבה לאיפוס" }, 400);

  // Back-dating is allowed (a reset "as of the end of last quarter" is a real
  // request), but a malformed date is not: it would silently land the zero line
  // somewhere nobody chose. Absent → today.
  const raw = String(body.resetOn ?? body.reset_on ?? "").trim();
  if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw))
    return json({ error: "תאריך איפוס לא תקין" }, 400);
  const resetOn = raw || new Date().toISOString().slice(0, 10);

  const { data, error } = await supabase
    .from("ledger_resets")
    .insert({ supplier_id: supplierId, reset_on: resetOn, reason, author_email: authorEmail ?? null })
    .select()
    .single();
  if (error) return json({ error: error.message }, 500);
  return json(data, 201);
}

// Undo. The reset is additive, so removing the row restores the balance exactly —
// which is the whole reason it was modelled as a row.
async function deleteLedgerReset(supabase: SupabaseClient, id: string): Promise<Response> {
  const { error } = await supabase.from("ledger_resets").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// ── A receipt closes a payment, and with it the delivery ─────────────────────
//
// For the handful of suppliers who never issue an invoice. Marking the receipt
// does two things at once because they are one event: the payment stops counting
// (there is no invoice on the other side of it either), and the delivery stops
// waiting for a document that is not coming.
//
// The payments are named EXPLICITLY by the caller. Guessing which payment a
// receipt covers — by amount, by date, by being the only open one — is the kind
// of inference that is right until the week it is not, and it would be silently
// moving money.
async function settleByReceipt(
  req: Request, supabase: SupabaseClient, noteId: string, authorEmail?: string,
): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const raw = Array.isArray(body.paymentIds) ? body.paymentIds : [];
  const paymentIds: string[] = [...new Set<string>(raw.map((v: unknown) => String(v)).filter(Boolean))];
  if (paymentIds.length === 0)
    return json({ error: "יש לבחור לפחות תשלום אחד" }, 400);

  // Same condition the screen offers the button on: a delivery still waiting for a
  // document, or one already closed this way (adding a payment to it). A row
  // waiting for goods has nothing to settle, and one holding an invoice already
  // has its ending — approval — and must not be offered a second one.
  const { data: note, error: readErr } = await supabase.from("delivery_notes")
    .select("id, stage, receipt_settled_at").eq("id", noteId).maybeSingle();
  if (readErr) return json({ error: readErr.message }, 500);
  if (!note)   return json({ error: "Delivery not found" }, 404);
  if (note.stage !== "awaiting_invoice" && !note.receipt_settled_at)
    return json({ error: "ניתן לסגור בקבלה רק משלוח שממתין לחשבונית", code: "NOT_AWAITING_INVOICE" }, 409);

  const { data: pays, error: pReadErr } = await supabase.from("payments")
    .select("id, status, receipt_delivery_note_id").in("id", paymentIds);
  if (pReadErr) return json({ error: pReadErr.message }, 500);
  if ((pays ?? []).length !== paymentIds.length)
    return json({ error: "Payment not found" }, 404);
  // A cancelled payment paid nothing, so it cannot close a delivery.
  if ((pays ?? []).some(p => p.status === "cancelled"))
    return json({ error: "לא ניתן לסגור משלוח בתשלום שבוטל", code: "PAYMENT_CANCELLED" }, 409);
  // A payment already closing ANOTHER delivery is moving off it; that delivery is
  // re-derived below so it does not stay "בכרטסת" with nothing behind it.
  const previousNotes = [...new Set((pays ?? [])
    .map(p => p.receipt_delivery_note_id ? String(p.receipt_delivery_note_id) : "")
    .filter(n => n && n !== noteId))];

  const stamp = new Date().toISOString();
  const { error: payErr } = await supabase
    .from("payments")
    .update({
      receipt_settled_at: stamp,
      receipt_settled_by: authorEmail ?? null,
      receipt_delivery_note_id: noteId,
    })
    .in("id", paymentIds);
  if (payErr) return json({ error: payErr.message }, 500);

  // The delivery is closed only after the payments actually took the mark. The
  // other order would leave a pipeline row reporting "settled" over payments that
  // are still counted — a lie that reads as a reconciliation.
  const { error: noteErr } = await supabase
    .from("delivery_notes")
    .update({ receipt_settled_at: note.receipt_settled_at ?? stamp })
    .eq("id", noteId);
  if (noteErr) return json({ error: noteErr.message, paymentsSettled: paymentIds.length }, 500);
  const res = await recomputeNoteStage(supabase, noteId);
  if (res.error) return json({ error: res.error, paymentsSettled: paymentIds.length }, 500);

  for (const prev of previousNotes) await releaseReceiptIfEmpty(supabase, prev);

  return json({ success: true, paymentsSettled: paymentIds.length, stage: res.stage });
}

/**
 * A delivery closed by receipt stays closed only while a payment still carries
 * that receipt. When the last one has moved away, the mark comes off and the
 * stage is re-derived from what the row still holds.
 */
async function releaseReceiptIfEmpty(supabase: SupabaseClient, noteId: string): Promise<void> {
  const { data: still, error: readErr } = await supabase.from("payments")
    .select("id").eq("receipt_delivery_note_id", noteId).limit(1);
  // A failed read is NOT "no payment carries it" — leave the mark as it is.
  if (readErr) { await checkWrite(supabase, { error: readErr }, "check whether a receipt still closes a delivery", { noteId }); return; }
  if (still && still.length > 0) return;
  const { error } = await supabase.from("delivery_notes")
    .update({ receipt_settled_at: null }).eq("id", noteId);
  if (error) { await checkWrite(supabase, { error }, "release a receipt mark from a delivery", { noteId }); return; }
  const res = await recomputeNoteStage(supabase, noteId);
  if (res.error) await logFailure(supabase, "re-derive a delivery after its receipt was released", res.error, { noteId });
}

// Undo, for the same reason the reset has one: the mark is reversible by
// construction, so refusing to reverse it would be a choice, not a limitation.
async function unsettleByReceipt(supabase: SupabaseClient, noteId: string): Promise<Response> {
  const { error: payErr } = await supabase
    .from("payments")
    .update({ receipt_settled_at: null, receipt_settled_by: null, receipt_delivery_note_id: null })
    .eq("receipt_delivery_note_id", noteId);
  if (payErr) return json({ error: payErr.message }, 500);
  const { error: noteErr } = await supabase
    .from("delivery_notes")
    .update({ receipt_settled_at: null })
    .eq("id", noteId);
  if (noteErr) return json({ error: noteErr.message }, 500);
  // Derived, not forced: a row that has since gained an invoice is not "waiting
  // for an invoice" just because its receipt mark came off.
  const res = await recomputeNoteStage(supabase, noteId);
  if (res.error) return json({ error: res.error }, 500);
  return json({ success: true, stage: res.stage });
}

// Editing changes the TEXT only. The tag records where the note was born and the
// author who wrote it — rewriting either on edit would falsify the record.
async function updateSupplierNote(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const text = String(body.body ?? "").trim();
  if (!text) return json({ error: "an empty note is not saved" }, 400);

  const { data, error } = await supabase
    .from("supplier_notes")
    .update({ body: text, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) return json({ error: error.message }, 500);
  if (!data)  return json({ error: "note not found" }, 404);
  return json(data);
}

async function deleteSupplierNote(supabase: SupabaseClient, id: string): Promise<Response> {
  const { error } = await supabase.from("supplier_notes").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// ─── Employees ────────────────────────────────────────────────────────────────

async function listEmployees(supabase: SupabaseClient): Promise<Response> {
  const { data, error } = await supabase.from("employees").select("*").order("name");
  if (error) return json({ error: error.message }, 500);
  return json(data);
}

async function createEmployee(req: Request, supabase: SupabaseClient): Promise<Response> {
  const { name, role, phone, active } = await req.json();
  if (!name) return json({ error: "name is required" }, 400);
  const { data, error } = await supabase
    .from("employees")
    .insert({ name, role: role ?? null, phone: phone ?? null, active: active ?? true })
    .select("id")
    .single();
  if (error || !data) return json({ error: error?.message, code: error?.code, details: error?.details, hint: error?.hint }, 500);
  return json({ id: data.id }, 201);
}

async function updateEmployee(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const ALLOWED: Record<string, string> = { name: "name", role: "role", phone: "phone", active: "active" };
  const updates: Record<string, unknown> = {};
  for (const [key, col] of Object.entries(ALLOWED)) {
    if (body[key] !== undefined) updates[col] = body[key];
  }
  if (Object.keys(updates).length === 0) return json({ error: "No fields to update" }, 400);
  const { error } = await supabase.from("employees").update(updates).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

async function deleteEmployee(supabase: SupabaseClient, id: string): Promise<Response> {
  const { error } = await supabase.from("employees").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

// ─── Backups (Settings → גיבוי) ───────────────────────────────────────────────
// MANAGER-ONLY, and enforced by OMISSION from employeeMayAccess, which returns
// false for anything unlisted. The reason belongs on the record:
//
//   · POST /backups/run produces a file holding every column invoices_v,
//     suppliers_v and delivery_notes_v exist to hide from an employee — and then
//     answers with a link to it. The masking-view warning in CLAUDE.md applies at
//     full strength here: this function runs on the service-role key, and the
//     entire POINT of this payload is the unmasked rows.
//   · POST /backups/year-end-cleanup moves folders to the Drive bin. The employee
//     allowlist exists for judgements about goods in front of her that carry no
//     figure; this is the opposite on both counts.
//
// There is deliberately NO `GET /backups`: the panel reads `backup_runs` through
// the anon client under RLS, which is the house pattern ("reads through anon,
// writes through hadas-api") and the same way useLedgerResets reads its table. A
// read route here would bypass that RLS and have to re-implement the role check.

/** Fires backup-run server-to-server with the machine key, the same shape as the
 *  ingest re-invocation above. The owner's identity is stamped from the VERIFIED
 *  JWT, never from the request body. */
async function runBackupNow(actorEmail?: string): Promise<Response> {
  const key = Deno.env.get("HADAS_API_KEY");
  const url = Deno.env.get("SUPABASE_URL");
  if (!key || !url) return json({ error: "Backup credentials are not configured" }, 500);

  // Not waited to the end (review 01.12, finding 16). A full backup can outlast
  // this function's own time limit, and the button then showed a 502 for a
  // backup that may well have succeeded. After 25 s the answer is "started" —
  // backup_runs is the record, and the panel polls it.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25_000);
  let res: Response;
  try {
    res = await fetch(`${url}/functions/v1/backup-run`, {
      method:  "POST",
      headers: { "Content-Type": "application/json", "x-hadas-key": key },
      // force: a manual run is a deliberate act and must not be answered with
      // "there is already one from today" — that is the cron's rule, not hers.
      body:    JSON.stringify({ mode: "weekly", force: true, triggeredBy: "manual", actorEmail: actorEmail ?? null }),
      signal:  ctl.signal,
    });
  } catch (e) {
    if (ctl.signal.aborted) return json({ success: true, started: true, running: true }, 202);
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const out = await res.json().catch(() => ({}));
  // 409 (already running) is relayed as itself: it is a real answer, not a fault.
  if (!res.ok) return json({ error: "Backup run failed", details: out }, res.status === 409 ? 409 : 502);
  return json({ success: true, result: out });
}

/**
 * Year-end prune: the month folders of a FINISHED year go to the Drive bin, and
 * the four quarter folders stay.
 *
 * `year` is validated here as well as inside backup-run. A destructive route gets
 * its guard on both sides of the wire, because the whole point of a second guard
 * is that it is not the one that was bypassed.
 */
async function cleanupBackupYear(req: Request, actorEmail?: string): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const year = Number(body?.year);
  if (!Number.isInteger(year)) return json({ error: "year is required" }, 400);
  if (body?.confirm !== true)  return json({ error: "confirm: true is required" }, 400);

  // Israel-local year, so the first days of January are never read as still being
  // inside the year the prune is about to delete.
  const thisYear = Number(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem", year: "numeric",
  }).format(new Date()));
  if (year >= thisYear) {
    return json({ error: `לא ניתן לנקות שנה שלא הסתיימה (${year})` }, 400);
  }

  const key = Deno.env.get("HADAS_API_KEY");
  const url = Deno.env.get("SUPABASE_URL");
  if (!key || !url) return json({ error: "Backup credentials are not configured" }, 500);

  const res = await fetch(`${url}/functions/v1/backup-run`, {
    method:  "POST",
    headers: { "Content-Type": "application/json", "x-hadas-key": key },
    body:    JSON.stringify({ mode: "year-end-cleanup", year, confirm: true, triggeredBy: "manual", actorEmail: actorEmail ?? null }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) return json({ error: "Cleanup failed", details: out }, res.status === 409 ? 409 : 502);
  return json({ success: true, result: out });
}

// ─── Step ג: note threads, order edits, paid marks, checks, credits, matching ──
//
// Every route below mirrors a branch of `applyDemoWrite` (src/lib/demoWrites.ts),
// which is the behaviour the owner approved in the demo: same path, same body,
// same answer. Authorship (author, matched_by_email, approved_by, checked_by,
// rejected_by) comes from the VERIFIED JWT — never from the body.
//
// Only two of them are open to employees (employeeMayAccess): POST /record-notes
// and PUT /orders/:id. Neither reads or returns a figure.

type DbRow = Record<string, unknown>;

/** Same cap as RECORD_NOTE_MAX in demoWrites, and as the table's CHECK. */
const RECORD_NOTE_MAX = 2000;

/** record_type → the table the record lives in (and takes its supplier from). */
const RECORD_TABLE: Record<string, string> = {
  invoice: "invoices", delivery_note: "delivery_notes", payment: "payments",
  return: "returns", order: "orders", statement: "vendor_statements",
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * POST /record-notes — one line in a record's thread. Employee and manager, on
 * every record type (owner, 25.11: payments and statements too).
 *
 * `supplier_id` is read off the record itself, so a line can never be filed under
 * a supplier the record does not belong to (the body's `supplierId` is ignored).
 * The author is the JWT's. Answers the stored row, as the demo does.
 */
async function createRecordNote(req: Request, supabase: SupabaseClient, auth: AuthResult): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const recordType = String(body?.recordType ?? "").trim();
  const recordId   = String(body?.recordId ?? "").trim();
  const text       = String(body?.body ?? "").trim().slice(0, RECORD_NOTE_MAX);
  if (!text || !recordType || !recordId)
    return json({ error: "body, recordType and recordId are required" }, 400);
  const table = RECORD_TABLE[recordType];
  if (!table) return json({ error: `unknown recordType: ${recordType}` }, 400);
  // Every record type is open to an employee (owner, 25.11) — payments and
  // statements included. What keeps the figure from her is that this route reads
  // ONLY `supplier_id` off the record and answers ONLY the note row: no amount
  // column is selected, so none can leak, whichever table `table` is.

  // Only `supplier_id` is read — nothing from the base row reaches the answer.
  const { data: rec, error: recErr } = await supabase.from(table)
    .select("supplier_id").eq("id", recordId).maybeSingle();
  if (recErr) return json({ error: recErr.message }, 500);
  if (!rec) return json({ error: "Record not found" }, 404);

  const { data, error } = await supabase.from("record_notes").insert({
    supplier_id:  rec.supplier_id ? String(rec.supplier_id) : null,
    record_type:  recordType,
    record_id:    recordId,
    body:         text,
    author_email: auth.email ?? null,
    // NOT user_metadata: any user can set her own metadata (auth.updateUser),
    // so a name from there would let an employee post lines that read as the
    // owner's. The verified email is the only server-controlled identity — no
    // table maps an email to a display name (allowed_users is email+role,
    // employees has no email) — so the name is its local part, the same
    // `authorLabel` the notes panel uses.
    author_name:  auth.email ? auth.email.split("@")[0] : null,
  }).select("id, supplier_id, record_type, record_id, body, author_email, author_name, created_at").single();
  if (error || !data) return json({ error: "Failed to save note", details: error?.message }, 500);
  return json(data, 201);
}

/**
 * PUT /orders/:id — the words on an order: description, customer name and phone,
 * expected date. Never its stage, its supplier or its pipeline row (those have
 * their own routes), and an order holds no money. Employee and manager — she is
 * the one on the phone with the customer.
 */
async function updateOrder(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const { data: order, error: readErr } = await supabase.from("orders")
    .select("id, customer_name").eq("id", id).maybeSingle();
  if (readErr) return json({ error: readErr.message }, 500);
  if (!order) return json({ error: "Order not found" }, 404);

  const patch: DbRow = {};
  if (typeof body?.description === "string" && body.description.trim()) patch.description = body.description.trim();
  // An empty name keeps the old one (as the demo does): a customer order without
  // a name is a restock, and that is not a change made by clearing a field.
  if (typeof body?.customerName === "string" && body.customerName.trim()) patch.customer_name = body.customerName.trim();
  if (typeof body?.customerPhone === "string") patch.customer_phone = body.customerPhone.trim() || null;
  if (typeof body?.expectedDate === "string") {
    const d = body.expectedDate.trim();
    if (d && !ISO_DAY.test(d)) return json({ error: "expectedDate must be YYYY-MM-DD" }, 400);
    patch.expected_date = d || null;
  }
  if (Object.keys(patch).length === 0) return json({ error: "No fields to update" }, 400);

  const { data, error } = await supabase.from("orders").update(patch).eq("id", id).select("*").maybeSingle();
  if (error) return json({ error: error.message }, 500);
  return json(data ?? { success: true });
}

/**
 * POST /invoice-payments — "שולם": with the payment she picked, or a date only
 * (`paymentId` null). One date-only mark per invoice; a payment once per invoice
 * (a repeat replaces the row). Manager-only.
 */
async function linkInvoicePayment(req: Request, supabase: SupabaseClient, actor?: string): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const invoiceId = String(body?.invoiceId ?? "").trim();
  const paymentId = body?.paymentId ? String(body.paymentId).trim() : null;
  if (!invoiceId) return json({ error: "invoiceId is required" }, 400);

  const { data: inv } = await supabase.from("invoices")
    .select("id, supplier_id").eq("id", invoiceId).maybeSingle();
  if (!inv) return json({ error: "Invoice not found" }, 404);
  let payDate = "";
  if (paymentId) {
    const { data: pay } = await supabase.from("payments")
      .select("id, supplier_id, payment_date").eq("id", paymentId).maybeSingle();
    if (!pay) return json({ error: "Payment not found" }, 404);
    // A payment to one supplier does not pay another's invoice.
    if (inv.supplier_id && pay.supplier_id && String(inv.supplier_id) !== String(pay.supplier_id))
      return json({ error: "התשלום והחשבונית שייכים לספקים שונים" }, 409);
    payDate = pay.payment_date ? String(pay.payment_date) : "";
  }
  const paidDate = String(body?.paidDate || payDate || "").slice(0, 10);
  if (!ISO_DAY.test(paidDate)) return json({ error: "paidDate is required (YYYY-MM-DD)" }, 400);

  const row = {
    invoice_id: invoiceId, payment_id: paymentId, paid_date: paidDate,
    matched_by: "manual", matched_at: new Date().toISOString(),
  };
  let existing = supabase.from("invoice_payments").select("id").eq("invoice_id", invoiceId);
  existing = paymentId ? existing.eq("payment_id", paymentId) : existing.is("payment_id", null);
  const { data: found, error: findErr } = await existing.maybeSingle();
  if (findErr) return json({ error: findErr.message }, 500);
  const write = found
    ? supabase.from("invoice_payments").update({ ...row, matched_by_email: actor ?? null }).eq("id", found.id)
    : supabase.from("invoice_payments").insert({ ...row, matched_by_email: actor ?? null });
  const { error } = await write;
  if (error) return json({ error: error.message }, 500);
  return json(row);
}

/**
 * DELETE /invoice-payments/:invoiceId/:paymentId|none — undo one mark.
 *
 * Undoing a payment↔invoice PAIR — hers or the weekly job's — is a decision, so it
 * is remembered in invoice_payment_rejects and the job never makes it again
 * (17.11). A date-only mark (`none`) has no pair to remember.
 */
async function unlinkInvoicePayment(
  supabase: SupabaseClient, invoiceId: string, payKey: string, actor?: string,
): Promise<Response> {
  const paymentId = payKey === "none" ? null : payKey;
  let q = supabase.from("invoice_payments").select("id").eq("invoice_id", invoiceId);
  q = paymentId ? q.eq("payment_id", paymentId) : q.is("payment_id", null);
  const { data: found, error: findErr } = await q.maybeSingle();
  if (findErr) return json({ error: findErr.message }, 500);
  if (!found) return json({ success: true });

  if (paymentId) {
    const { error: rejErr } = await supabase.from("invoice_payment_rejects").upsert(
      { invoice_id: invoiceId, payment_id: paymentId, rejected_at: new Date().toISOString(), rejected_by: actor ?? null },
      { onConflict: "invoice_id,payment_id", ignoreDuplicates: true },
    );
    if (rejErr) return json({ error: rejErr.message }, 500);
  }
  const { error } = await supabase.from("invoice_payments").delete().eq("id", found.id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

/** PUT /statement-checks — her "תואם" / "לא תואם" on a supplier. History; the latest counts. Manager-only. */
async function markStatementCheck(req: Request, supabase: SupabaseClient, actor?: string): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const supplierId = String(body?.supplierId ?? "").trim();
  const status = body?.status === "mismatch" ? "mismatch" : body?.status === "match" ? "match" : null;
  if (!supplierId || !status) return json({ error: "supplierId and status ('match' | 'mismatch') are required" }, 400);
  const { data: sup } = await supabase.from("suppliers").select("id").eq("id", supplierId).maybeSingle();
  if (!sup) return json({ error: "Supplier not found" }, 404);
  const { data, error } = await supabase.from("statement_checks")
    .insert({ supplier_id: supplierId, status, checked_by: actor ?? null })
    .select("supplier_id, status, checked_at, checked_by").single();
  if (error || !data) return json({ error: "Failed to save", details: error?.message }, 500);
  return json(data);
}

/** The fields a credit note writes onto the return it closes — one place, two callers. */
function creditFields(credit: DbRow): DbRow {
  return {
    credit_invoice_id:           String(credit.id),
    supplier_credit_note_number: credit.invoice_number ?? null,
    supplier_credit_note_date:   credit.invoice_date ?? null,
    supplier_credit_note_amount: Math.abs(Number(credit.total_amount ?? 0)),
    status:                      RETURN_CREDITED_STATUS,
  };
}

/**
 * PUT /returns/:id/credit — attach a credit note to a return by hand (the
 * ambiguous case the job leaves to her — the `ambiguous_credit_note` alert's
 * "pick" calls this). Manager-only. Answers the return row, and resolves any
 * open ambiguity alert of this credit note: once she has decided, the question
 * is answered wherever she answered it from.
 */
async function attachReturnCredit(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const invoiceId = String(body?.invoiceId ?? "").trim();
  if (!invoiceId) return json({ error: "invoiceId is required" }, 400);
  const { data: ret } = await supabase.from("returns").select("id, supplier_id, credit_invoice_id").eq("id", id).maybeSingle();
  if (!ret) return json({ error: "Return not found" }, 404);
  // A return already answered by ANOTHER credit is not overwritten: that credit
  // would be orphaned without anyone being told.
  if (ret.credit_invoice_id && String(ret.credit_invoice_id) !== invoiceId)
    return json({ error: "לחזרה כבר משויך זיכוי אחר", invoiceId: ret.credit_invoice_id }, 409);
  const { data: credit } = await supabase.from("invoices")
    .select("id, supplier_id, invoice_number, invoice_date, total_amount, invoice_type").eq("id", invoiceId).maybeSingle();
  if (!credit) return json({ error: "Invoice not found" }, 404);
  if (!(Number(credit.total_amount) < 0 || credit.invoice_type === "זיכוי"))
    return json({ error: "החשבונית אינה חשבונית זיכוי" }, 409);
  if (ret.supplier_id && credit.supplier_id && String(ret.supplier_id) !== String(credit.supplier_id))
    return json({ error: "הזיכוי והחזרה שייכים לספקים שונים" }, 409);
  const { data: other } = await supabase.from("returns")
    .select("id").eq("credit_invoice_id", invoiceId).neq("id", id).limit(1);
  if (other && other.length > 0) return json({ error: "הזיכוי כבר משויך לחזרה אחרת", returnId: other[0].id }, 409);

  const { data, error } = await supabase.from("returns")
    .update({ ...creditFields(credit), matched_by: "manual" }).eq("id", id).select("*").maybeSingle();
  if (error) return json({ error: error.message }, 500);
  const { error: alErr } = await supabase.from("alerts")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("type", AMBIGUOUS_CREDIT_ALERT).filter("payload->>invoiceId", "eq", invoiceId).neq("status", "resolved");
  if (alErr) await checkWrite(supabase, { error: alErr }, "close the ambiguous-credit alert", {});
  return json(data);
}

/** Every row of a table, paged — PostgREST answers at most ~1000 rows a request. */
async function fetchAll(
  supabase: SupabaseClient, table: string, columns: string, orderBy: string[],
  filter?: <Q extends { eq: (c: string, v: unknown) => Q }>(q: Q) => Q,
): Promise<DbRow[]> {
  const PAGE = 1000;
  const out: DbRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from(table).select(columns);
    if (filter) q = filter(q);
    for (const c of orderBy) q = q.order(c, { ascending: true });
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    const rows = (data ?? []) as unknown as DbRow[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

/**
 * GET /suppliers/balances — every supplier's balance, computed HERE (29.11.2026).
 *
 * The suppliers list used to compute them in the browser from a read of every
 * invoice and every payment. Two costs: the whole of both tables crossed the
 * network on every load and every refresh, and PostgREST answers at most 1000
 * rows — past that, every balance on the list was built from an arbitrary
 * subset, and nothing said so.
 *
 * Same rule, not a new one: buildLedger from _shared/ledgerEngine.ts — the
 * byte-locked twin of the one the browser runs — with the same inputs and the
 * same mapping useSuppliers used (payment_date → date, resets, opening balance,
 * payment arrangement). A fifth copy of the balance rule is what
 * spec/06-RULES.md §9 is about; this is the existing one, run in another place.
 *
 * Manager-only: NOT in employeeMayAccess. An employee's list keeps its own,
 * masked, path.
 */
async function supplierBalances(supabase: SupabaseClient): Promise<Response> {
  const [suppliers, invoices, payments, resets] = await Promise.all([
    fetchAll(supabase, "suppliers", "id, opening_balance, payment_arrangement", ["id"]),
    fetchAll(supabase, "invoices",
      "id, supplier_id, total_amount, invoice_date, is_duplicate, has_error, awaiting_approval, ledger_approved_at", ["id"]),
    fetchAll(supabase, "payments", "id, supplier_id, amount, payment_date, status, receipt_settled_at", ["id"]),
    fetchAll(supabase, "ledger_resets", "id, supplier_id, reset_on, reason", ["id"]),
  ]);
  const invBy = new Map<string, DbRow[]>();
  const invCount: Record<string, number> = {};
  for (const r of invoices) {
    const sid = r.supplier_id as string | null;
    if (!sid) continue;
    invCount[sid] = (invCount[sid] ?? 0) + 1;
    (invBy.get(sid) ?? invBy.set(sid, []).get(sid)!).push(r);
  }
  const payBy = new Map<string, DbRow[]>();
  for (const r of payments) {
    const sid = r.supplier_id as string | null;
    if (sid) (payBy.get(sid) ?? payBy.set(sid, []).get(sid)!).push({ ...r, date: r.payment_date });
  }
  const balances: Record<string, number> = {};
  for (const s of suppliers) {
    const id = String(s.id);
    balances[id] = buildLedger(id,
      (invBy.get(id) ?? []) as unknown as Parameters<typeof buildLedger>[1],
      (payBy.get(id) ?? []) as unknown as Parameters<typeof buildLedger>[2],
      Number(s.opening_balance ?? 0),
      { paymentArrangement: !!s.payment_arrangement, resets: resets as unknown as ResetLike[] },
    ).closingBalance;
  }
  return json({ balances, invoiceCounts: invCount, computedAt: new Date().toISOString() });
}

/**
 * POST /matching/run — one run of the matching job. Manager-only; the weekly cron
 * calls it with the machine key (supabase/SCHEDULE-MATCHING-RUN.sql).
 *
 * Exactly the demo's run, on the shared rules (`_shared/matching.ts`):
 *   · payments ↔ invoices — only while app_settings `payment_auto_match` is not
 *     'off'; only pairs unique on BOTH sides; never a pair she undid;
 *   · delivery notes ↔ invoices — exactly one candidate on both sides; a link
 *     is final (owner, 28.11);
 *   · credit notes → returns — the one open return with the same supplier and
 *     amount; a new closed return when there is none; with two or more, an
 *     `ambiguous_credit_note` alert (once per credit, never twice) and nothing
 *     written. A credit with an OPEN ambiguity alert is skipped — it waits for her.
 * Then `matching_last_run`, one system_logs line, and `{ linked, at, payments,
 * deliveries, credits }`. With no `matching_start_date` nothing is decided —
 * `{ linked: 0, reason: 'no_start_date' }` — because a date nobody chose is not
 * one to invent here.
 */
async function runMatching(supabase: SupabaseClient, auth: AuthResult): Promise<Response> {
  const { data: settingRows, error: setErr } = await supabase.from("app_settings")
    .select("key, value").in("key", [MATCHING_START_KEY, PAY_AUTO_KEY]);
  if (setErr) return json({ error: setErr.message }, 500);
  const setting = (k: string) =>
    ((settingRows ?? []) as Array<{ key: string; value: string | null }>).find(r => r.key === k)?.value ?? null;
  const start = String(setting(MATCHING_START_KEY) ?? "");
  if (!ISO_DAY.test(start)) return json({ linked: 0, reason: "no_start_date" });

  const now = new Date().toISOString();
  const by = auth.viaKey ? "cron" : (auth.email ?? "manager");
  const log = async (level: "info" | "error", message: string, context: DbRow) => {
    const { error } = await supabase.from("system_logs").insert({ source: "matching", level, message, context });
    if (error) console.error(`[matching] system_logs insert failed: ${error.message}`);
  };

  try {
    const [invoices, payments, payLinks, rejects, notes, dnLinks, returns] = await Promise.all([
      fetchAll(supabase, "invoices", "id, supplier_id, invoice_number, invoice_date, total_amount, is_duplicate, has_error", ["id"]),
      fetchAll(supabase, "payments", "id, supplier_id, amount, payment_date, value_date, status, cancelled_at", ["id"]),
      fetchAll(supabase, "invoice_payments", "invoice_id, payment_id, paid_date, matched_by, matched_at", ["id"]),
      fetchAll(supabase, "invoice_payment_rejects", "invoice_id, payment_id", ["invoice_id", "payment_id"]),
      fetchAll(supabase, "delivery_notes", "id, supplier_id, date, amount, invoice_id, receipt_settled_at, intake_source, is_duplicate", ["id"]),
      fetchAll(supabase, "delivery_note_invoices", "delivery_note_id, invoice_id, created_at, matched_by", ["delivery_note_id", "invoice_id"]),
      fetchAll(supabase, "returns", "id, supplier_id, amount, date, reason, created_by, credit_invoice_id, supplier_credit_note_number, status", ["id"]),
    ]);

    // ── Payments ↔ invoices ────────────────────────────────────────────────
    let paid = 0;
    if (setting(PAY_AUTO_KEY) !== "off") {
      const add = autoMatchPayments({
        payments, invoices, links: payLinks as unknown as InvoicePaymentLink[],
        rejects: rejects as unknown as PaymentReject[], startDate: start, now,
      }).add;
      if (add.length > 0) {
        const { data, error } = await supabase.from("invoice_payments").upsert(
          add.map(l => ({
            invoice_id: l.invoice_id, payment_id: l.payment_id, paid_date: l.paid_date,
            matched_by: "auto", matched_at: now,
          })),
          { onConflict: "invoice_id,payment_id", ignoreDuplicates: true },
        ).select("invoice_id");
        if (error) throw new Error(`invoice_payments insert failed: ${error.message}`);
        paid = (data ?? []).length;
      }
    }

    // ── Delivery notes ↔ invoices ──────────────────────────────────────────
    const dn = matchDeliveries({ notes, invoices, links: dnLinks as unknown as DnLink[], startDate: start, now });
    let delivered = 0;
    for (const l of dn.add) {
      const { data, error } = await supabase.from("delivery_note_invoices").upsert({
        delivery_note_id: l.delivery_note_id, invoice_id: l.invoice_id, created_by: "matching",
        matched_by: "auto",
      }, { onConflict: "delivery_note_id,invoice_id", ignoreDuplicates: true }).select("invoice_id");
      if (error) throw new Error(`delivery_note_invoices insert failed: ${error.message}`);
      if ((data ?? []).length === 0) continue;
      // The note's stage and invoice_id mirror follow its links — the same rule
      // as a person's link (recomputeNoteStage), not a private one.
      const res = await recomputeNoteStage(supabase, l.delivery_note_id);
      if (res.error) throw new Error(`stage of ${l.delivery_note_id}: ${res.error}`);
      delivered++;
    }

    // ── Credit notes → returns ─────────────────────────────────────────────
    let credits = 0;
    const credited = new Set(returns.map(r => String(r.credit_invoice_id ?? "")).filter(Boolean));
    const creditNotes = invoices.filter(i =>
      Number(i.total_amount) < 0 && !i.is_duplicate && !i.has_error && !!i.supplier_id &&
      String(i.invoice_date ?? "") >= start && !credited.has(String(i.id)));
    // Every ambiguity alert already raised, by credit invoice id: an open one
    // means "waiting for her" (skip the credit); any one means "never raise again".
    const ambiguity = new Map<string, boolean>();   // invoiceId → alert still open
    if (creditNotes.length > 0) {
      // Paged: past 1000 such alerts a single read was cut, and the run raised
      // duplicates of the ones it could not see.
      const alertRows: DbRow[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error: alertErr } = await supabase.from("alerts")
          .select("id, status, payload").eq("type", AMBIGUOUS_CREDIT_ALERT).order("id").range(from, from + 999);
        if (alertErr) throw new Error(`alerts read failed: ${alertErr.message}`);
        alertRows.push(...((data ?? []) as DbRow[]));
        if (!data || data.length < 1000) break;
      }
      for (const a of (alertRows ?? []) as Array<{ status: string | null; payload: DbRow | null }>) {
        const id = String(a.payload?.invoiceId ?? "");
        if (id) ambiguity.set(id, (ambiguity.get(id) ?? false) || a.status !== "resolved");
      }
    }
    let ambiguous = 0;
    const supplierNames = new Map<string, string>();
    for (const c of creditNotes) {
      if (ambiguity.get(String(c.id))) continue;          // her decision is pending
      // The same paper already applied BY ITS NUMBER (camera path, or a return
      // closed by hand with the credit-note number) — adopt it, exactly as ingest
      // does, instead of counting it twice or opening a second return (review
      // 01.12, finding 5). Only a return still without a credit invoice; the
      // `.is(null)` guard keeps a concurrent ingest's link.
      const num = String(c.invoice_number ?? "").trim();
      if (num) {
        const byNum = returns.filter(r => String(r.supplier_id ?? "") === String(c.supplier_id)
          && String(r.supplier_credit_note_number ?? "").trim() === num);
        if (byNum.length > 0) {
          const open = byNum.find(r => !r.credit_invoice_id);
          if (open && byNum.length === 1) {
            const { data: adopted, error } = await supabase.from("returns")
              .update({ credit_invoice_id: String(c.id), matched_by: "auto", status: RETURN_CREDITED_STATUS })
              .eq("id", String(open.id)).is("credit_invoice_id", null).select("id");
            if (error && error.code !== "23505") throw new Error(`returns update failed: ${error.message}`);
            if ((adopted ?? []).length > 0) { open.credit_invoice_id = String(c.id); credits++ }
          }
          // Two returns carry this credit's number: hers to sort out — and SAID
          // (second review, ק14), once, like any other ambiguous credit.
          if (byNum.length > 1 && !ambiguity.has(String(c.id))) {
            const sid = String(c.supplier_id);
            if (!supplierNames.has(sid)) {
              const { data: sup } = await supabase.from("suppliers").select("name").eq("id", sid).maybeSingle();
              supplierNames.set(sid, String(sup?.name ?? ""));
            }
            const alert = ambiguousCreditAlert(c, byNum, supplierNames.get(sid) ?? "");
            const { error } = await supabase.from("alerts").insert({ ...alert, status: "unread" });
            if (error) throw new Error(`alert insert failed: ${error.message}`);
            ambiguity.set(String(c.id), true);
            ambiguous++;
          }
          continue;   // already applied by number
        }
      }
      const fields = creditFields(c);
      const where = returnForCredit(c, returns);
      if ("ambiguous" in where) {
        if (ambiguity.has(String(c.id))) continue;        // raised once already — never twice
        const sid = String(c.supplier_id);
        if (!supplierNames.has(sid)) {
          const { data: sup } = await supabase.from("suppliers").select("name").eq("id", sid).maybeSingle();
          supplierNames.set(sid, String(sup?.name ?? ""));
        }
        const alert = ambiguousCreditAlert(c, where.ambiguous, supplierNames.get(sid) ?? "");
        const { error } = await supabase.from("alerts").insert({ ...alert, status: "unread" });
        if (error) throw new Error(`alert insert failed: ${error.message}`);
        ambiguity.set(String(c.id), true);
        ambiguous++;
        continue;
      }
      if ("attachTo" in where) {
        // `.is(null)`: a concurrent ingest may have linked this return a moment
        // ago — never overwrite that link (as ingest guards it).
        const { data: upd, error } = await supabase.from("returns")
          .update({ ...fields, matched_by: "auto" }).eq("id", String(where.attachTo.id))
          .is("credit_invoice_id", null).select("id");
        if (error) {
          if (error.code === "23505") continue;   // another run took it first
          throw new Error(`returns update failed: ${error.message}`);
        }
        if ((upd ?? []).length === 0) continue;   // linked by someone else meanwhile
        Object.assign(where.attachTo, fields);
      } else {
        const row = {
          supplier_id: c.supplier_id, date: c.invoice_date, amount: Math.abs(Number(c.total_amount)),
          reason: "נפתח מחשבונית זיכוי", opened_by_credit: true, created_by: "מהמייל", ...fields,
        };
        const { data, error } = await supabase.from("returns").insert(row).select("id").single();
        if (error) {
          if (error.code === "23505") continue;
          throw new Error(`returns insert failed: ${error.message}`);
        }
        returns.unshift({ ...row, id: data?.id });
      }
      credits++;
    }

    const run = { at: now, payments: paid, deliveries: delivered, credits };
    const { error: lastErr } = await supabase.from("app_settings").upsert(
      { key: MATCHING_LAST_RUN_KEY, value: JSON.stringify(run), updated_at: now },
      { onConflict: "key" },
    );
    if (lastErr) await checkWrite(supabase, { error: lastErr }, "record the matching run's date", {});
    await log("info", "matching run", {
      action: `ריצת התאמות — ${paid} תשלומים, ${delivered} תעודות, ${credits} זיכויים נסגרו`,
      doc_type: "—", intake: "system", ok: true, by, ambiguousCredits: ambiguous,
    });
    await jobOk(supabase, "matching-run");
    return json({ linked: paid + delivered + credits, ...run, ambiguousCredits: ambiguous });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log("error", "matching run failed", { action: "ריצת התאמות נכשלה", doc_type: "—", intake: "system", ok: false, by, error: msg });
    // A weekly job: one failure is already a week without matching — alert at once.
    await jobFailed(supabase, "matching-run", msg, { threshold: 1 });
    return json({ error: "Matching run failed", details: msg }, 500);
  }
}

// ─── Router ───────────────────────────────────────────────────────────────────

// Result of authenticating a request. `role` is the SERVER-DERIVED role
// ('manager' | 'employee') — read from allowed_users by the JWT's verified email,
// NEVER from anything the client can set. `viaKey` marks trusted machine calls.
interface AuthResult {
  ok: boolean;
  role?: "manager" | "employee";
  viaKey?: boolean;
  /** The JWT's VERIFIED email. The only trustworthy identity on a request — used
   *  to stamp authorship server-side so a client cannot claim to be someone else.
   *  Absent on x-hadas-key calls, which have no human behind them. */
  email?: string;
  // No `name`: the only display name on a session is user_metadata, which the
  // user sets herself — never an authorship source (see createRecordNote).
}

// Two valid auth paths:
//   1. x-hadas-key header  — N8N / cron server-to-server calls (trusted → manager)
//   2. Authorization: Bearer <jwt> — frontend user calls; role from allowed_users
async function authenticate(req: Request, supabase: SupabaseClient): Promise<AuthResult> {
  const hadasKey = req.headers.get("x-hadas-key");
  if (hadasKey) {
    // Machine/cron identity — full trust, treated as manager.
    return validateKey(hadasKey) ? { ok: true, role: "manager", viaKey: true } : { ok: false };
  }

  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7);
    // getUser() verifies the JWT signature server-side — the email below is
    // therefore trustworthy and cannot be forged by the caller.
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) return { ok: false };
    const { data } = await supabase
      .from("allowed_users")
      .select("role")
      .eq("email", user.email)
      .maybeSingle();
    if (!data) return { ok: false };
    // Mirrors src/hooks/useAuth.ts: 'employee' is the only restricted role;
    // anything else (incl. 'manager' / null) is treated as manager.
    const role = (data.role as string) === "employee" ? "employee" : "manager";
    return { ok: true, role, email: user.email ?? undefined };
  }

  return { ok: false };
}

// Employee WRITE allowlist. hadas-api runs with the service-role key, which
// bypasses RLS, so role enforcement MUST live here — otherwise any authenticated
// employee JWT could create/update/delete anything.
//
// The two long-standing creates, both from EmployeeSupplierView:
//   • POST /returns        — create a manual return   (useReturns.create)
//   • POST /delivery-notes — create a manual goods-receipt (useDeliveryNotes.create)
//
// Plus the goods pipeline (spec §6.7, decision D18 — "גם עובדת וגם מנהלת"). The owner
// was explicit: employees already see invoices at the invoice level; what is withheld
// from them is the FULL LEDGER. Confirming that the goods in front of them match the
// supplier's invoice is their job, and routing it through the manager would add work
// to the one person the pipeline exists to unburden.
//
// This stays safe because the money never becomes visible: `invoices_v` NULLs the
// amount columns for a non-manager and `delivery_notes_v` does the same, so an
// employee's approval screen compares a document to goods, not figures. Aggregate
// balances remain manager-only through those same views.
//
// Everything else — payments, invoice edits, deletes, statement reconcile, bizbox
// stamp, reclassify, category/employee/supplier admin, and every GET (employees read
// via the anon client under RLS, never through this API) — stays manager-only.
// CaptureDocument posts to invoices-ingest, not here.
const EMPLOYEE_PIPELINE_WRITES: RegExp[] = [
  // The orders board is the employee screen (§7). Marking "הגיע" is the gesture the
  // whole chapter is built around, and it moves no money — it opens a delivery row
  // with no amount on it.
  /^\/orders\/[^/]+\/arrived$/,
  // Opening a pipeline for an invoice is the same class of act as attaching one:
  // it says goods are expected, and carries no figure. Dismantling is NOT here —
  // taking a chain apart is the owner's call even during the learning period.
  /^\/invoices\/[^/]+\/open-pipeline$/,
  /^\/delivery-notes\/[^/]+\/link$/,
  // Correcting a misread supplier is squarely the employee's job — she is the one
  // holding the goods and reading the header. It carries no figure, which is why
  // it is its own route rather than the general update.
  /^\/delivery-notes\/[^/]+\/supplier$/,
  // "the goods came with the invoice" — a statement about goods, made by whoever
  // took them in, carrying no figure. The approval that follows is still the
  // owner's, and still separate.
  /^\/delivery-notes\/[^/]+\/goods-with-invoice$/,
  // The supplier told her the model is out of stock. She is the one who was told,
  // and crossing the line out carries no figure — only the reason she was given.
  /^\/orders\/[^/]+\/cancel$/,
  /^\/orders\/[^/]+\/uncancel$/,
  /^\/orders\/[^/]+\/unarrive$/,
  // The customer line is hers to move — she is the one who phones.
  /^\/orders\/[^/]+\/customer-status$/,
  // A remark on an invoice. She took the delivery and saw what was short; a note
  // she cannot leave is knowledge lost at the counter.
  /^\/invoices\/[^/]+\/notes$/,
  // A remark on a DELIVERY, for the same reason and more so: she is the one who
  // saw the crushed box. And marking a note handled is a judgement about work,
  // not about money.
  /^\/delivery-notes\/[^/]+\/notes$/,
  // Correcting a misread item list. Text about goods, no figure, and she is the
  // one holding them — the same argument as the misread supplier.
  /^\/delivery-notes\/[^/]+\/line-items$/,
  /^\/invoices\/[^/]+\/line-items$/,
  // Answering "is the note that just arrived the same delivery you recorded?" —
  // a judgement about goods she handled, which is hers to make.
  /^\/delivery-notes\/[^/]+\/pair$/,
  /^\/delivery-notes\/[^/]+\/unlink$/,
];

function employeeMayAccess(method: string, path: string): boolean {
  if (method === "POST" && (path === "/returns" || path === "/delivery-notes" || path === "/orders")) return true;
  // A line in a record's thread (05.11 §6) — the employee writes it, the owner
  // answers under it. Any record type (owner, 25.11). The handler reads only the
  // record's supplier_id and returns only the note itself. No figure.
  if (method === "POST" && path === "/record-notes") return true;
  // The words on a customer order — name, phone, description, expected date. She
  // is the one on the phone. Orders hold no money; stage moves by its own routes.
  if (method === "PUT" && /^\/orders\/[^/]+$/.test(path)) return true;
  if (method === "PUT" && path === "/note-handled") return true;
  // The suggestion list is a read, but it is served by this API rather than the anon
  // client because it joins invoices to the link table. Advisory only — it attaches
  // nothing, and the handler masks `total_amount` for a non-manager itself, because
  // running on the service-role key means it does NOT get invoices_v's mask for free.
  if (method === "GET" && /^\/delivery-notes\/[^/]+\/candidates$/.test(path)) return true;
  if (method === "PUT" && EMPLOYEE_PIPELINE_WRITES.some(re => re.test(path))) return true;
  return false;
}

// ─── Categories (Settings → category management) ───────────────────────────────
// Master pool = `categories` (name, usage_count). The category is stored as TEXT on
// invoices.category / suppliers.category / supplier_categories.category, so rename,
// merge and delete-with-reassign must RE-POINT those text columns — never orphaning
// a record. The AI extraction list reads from `categories` (invoices-ingest), so any
// change here feeds the picker AND the AI automatically. Manager-only at the UI level
// (Settings screen); DB role enforcement is the deferred RLS audit.

async function repointCategory(supabase: SupabaseClient, oldName: string, newName: string): Promise<void> {
  // Each update is CHECKED and a failure THROWS (29.11.2026). Unchecked, a failed
  // re-point was followed by deleting the old category (merge) or renaming it,
  // leaving records tagged with a category that no longer exists — reported as
  // success. Throwing stops the caller before its delete; the route's catch
  // turns it into a 500 the screen shows.
  for (const table of ["invoices", "suppliers", "supplier_categories"]) {
    const { error } = await supabase.from(table).update({ category: newName }).eq("category", oldName);
    if (error) throw new Error(`category re-point failed on ${table}: ${error.message}`);
  }
}

async function categoryUsage(supabase: SupabaseClient, name: string): Promise<number> {
  const inv = await supabase.from("invoices").select("id", { count: "exact", head: true }).eq("category", name);
  const sup = await supabase.from("suppliers").select("id", { count: "exact", head: true }).eq("category", name);
  return (inv.count ?? 0) + (sup.count ?? 0);
}

async function listCategories(supabase: SupabaseClient): Promise<Response> {
  const { data, error } = await supabase.from("categories").select("id, name, usage_count").order("name");
  if (error) return json({ error: error.message }, 500);
  return json(data ?? []);
}

async function createCategory(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  const clean = String(body.name ?? "").trim();
  if (!clean) return json({ error: "name is required" }, 400);
  const { data: existing } = await supabase.from("categories").select("id").eq("name", clean).maybeSingle();
  if (existing) return json({ error: "Category already exists", code: "DUPLICATE" }, 409);
  const { data, error } = await supabase.from("categories").insert({ name: clean, usage_count: 0 }).select("id").single();
  if (error || !data) return json({ error: error?.message }, 500);
  return json({ id: data.id }, 201);
}

async function renameCategory(req: Request, supabase: SupabaseClient, id: string): Promise<Response> {
  const body = await req.json();
  const clean = String(body.name ?? "").trim();
  if (!clean) return json({ error: "name is required" }, 400);
  const { data: cat } = await supabase.from("categories").select("name").eq("id", id).maybeSingle();
  if (!cat) return json({ error: "Category not found" }, 404);
  if (cat.name === clean) return json({ success: true });
  const { data: dup } = await supabase.from("categories").select("id").eq("name", clean).maybeSingle();
  if (dup) return json({ error: "A category with that name already exists — use merge", code: "DUPLICATE" }, 409);
  const { error } = await supabase.from("categories").update({ name: clean }).eq("id", id);
  if (error) return json({ error: error.message }, 500);
  await repointCategory(supabase, cat.name, clean);   // cascade rename to all tagged records
  return json({ success: true });
}

async function deleteCategory(supabase: SupabaseClient, id: string, url: URL): Promise<Response> {
  const { data: cat } = await supabase.from("categories").select("name").eq("id", id).maybeSingle();
  if (!cat) return json({ error: "Category not found" }, 404);
  const reassignTo = (url.searchParams.get("reassignTo") ?? "").trim();
  const usage = await categoryUsage(supabase, cat.name);
  if (usage > 0 && !reassignTo) {
    // Never silently orphan — block and report usage so the UI can offer reassignment.
    return json({ error: "Category is in use", code: "IN_USE", usage }, 409);
  }
  if (reassignTo) {
    if (reassignTo === cat.name) return json({ error: "reassignTo must differ" }, 400);
    const { data: target } = await supabase.from("categories").select("id").eq("name", reassignTo).maybeSingle();
    if (!target) return json({ error: "reassignTo category not found" }, 400);
    await repointCategory(supabase, cat.name, reassignTo);
  }
  const { error } = await supabase.from("categories").delete().eq("id", id);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true });
}

async function mergeCategory(req: Request, supabase: SupabaseClient): Promise<Response> {
  const body = await req.json();
  const fromId = body.fromId as string, intoId = body.intoId as string;
  if (!fromId || !intoId || fromId === intoId) return json({ error: "fromId and intoId (distinct) are required" }, 400);
  const { data: from } = await supabase.from("categories").select("name, usage_count").eq("id", fromId).maybeSingle();
  const { data: into } = await supabase.from("categories").select("name, usage_count").eq("id", intoId).maybeSingle();
  if (!from || !into) return json({ error: "Category not found" }, 404);
  // Re-point every record from `from` → `into` (no orphans), sum usage, remove `from`.
  await repointCategory(supabase, from.name, into.name);
  await checkWrite(supabase, await supabase.from("categories").update({ usage_count: (into.usage_count ?? 0) + (from.usage_count ?? 0) }).eq("id", intoId),
    "add the merged category's usage count", { fromId, intoId });
  const { error } = await supabase.from("categories").delete().eq("id", fromId);
  if (error) return json({ error: error.message }, 500);
  return json({ success: true, into: into.name });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const url = new URL(req.url);
  const path = url.pathname
    .replace(/^\/functions\/v1\/hadas-api/, "")
    .replace(/^\/hadas-api/, "")
    .replace(/\/$/, "") || "/";

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  // SUPABASE_SERVICE_ROLE_KEY is a built-in secret injected automatically by Supabase
  // into every Edge Function — no manual configuration needed. It bypasses RLS.
  // HADAS_SERVICE_KEY was the previous custom secret; kept as fallback during transition.
  const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("HADAS_SERVICE_KEY") ?? "";
  const supabase    = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  // The public API has its own keys and never reaches the routes below.
  if (path === "/v1" || path.startsWith("/v1/")) {
    return await handleV1(req, path, url, supabase, { json, createOrder, similarity: similarityScore, normalize: normalizeForMatch });
  }

  const auth = await authenticate(req, supabase);
  if (!auth.ok) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...CORS, "Content-Type": "application/json" },
    });
  }

  // Role gate (Gap #1): employees are limited to their allowlisted writes.
  // Everything else — payments, invoices, deletes, statement reconcile, bizbox
  // stamp, reclassify, category/employee/supplier admin, and all GETs — is 403.
  if (auth.role === "employee" && !employeeMayAccess(req.method, path)) {
    return json({ error: "Forbidden — manager role required", role: "employee" }, 403);
  }

  try {
    if (path === "/api-keys" || path.startsWith("/api-keys/"))
      return await handleApiKeys(req, path, supabase, auth.email, json);

    // ── Suppliers ────────────────────────────────────────────────────────────
    if (path === "/suppliers") {
      if (req.method === "POST") return await createSupplier(req, supabase);
    }
    if (path === "/suppliers/merge" && req.method === "POST") return await mergeSuppliers(req, supabase);
    if (path === "/suppliers/balances" && req.method === "GET") return await supplierBalances(supabase);
    // Exclude "merge" so PUT/DELETE /suppliers/merge never treat it as an id (mirrors
    // the /categories/merge guard below).
    const supplierMatch = path.match(/^\/suppliers\/([^/]+)$/);
    if (supplierMatch && supplierMatch[1] !== "merge") {
      const id = supplierMatch[1];
      if (req.method === "PUT")    return await updateSupplier(req, supabase, id);
      if (req.method === "DELETE") return await deleteSupplier(supabase, id);
    }

    // ── Invoices ─────────────────────────────────────────────────────────────
    if (path === "/invoices") {
      if (req.method === "POST") return await createInvoice(req, supabase);
    }
    const invoiceStatusMatch = path.match(/^\/invoices\/([^/]+)\/status$/);
    if (invoiceStatusMatch && req.method === "PUT")
      return await updateInvoiceStatus(req, supabase, invoiceStatusMatch[1]);

    const invoiceApproveMatch = path.match(/^\/invoices\/([^/]+)\/approve$/);
    if (invoiceApproveMatch && req.method === "PUT")
      return await approveInvoice(supabase, invoiceApproveMatch[1]);

    const invoiceMatch = path.match(/^\/invoices\/([^/]+)$/);
    if (invoiceMatch) {
      const id = invoiceMatch[1];
      if (req.method === "PUT")    return await updateInvoice(req, supabase, id);
      if (req.method === "DELETE")
        return await deleteInvoice(supabase, id, auth.viaKey ? "cron" : (auth.email ?? "unknown"));
    }

    // ── Payments ─────────────────────────────────────────────────────────────
    if (path === "/payments") {
      if (req.method === "POST") return await createPayment(req, supabase);
    }
    if (path === "/payments/from-alert" && req.method === "POST")
      return await createPaymentFromAlert(req, supabase);
    if (path === "/payments/mark-bizbox-exported" && req.method === "POST")
      return await markBizboxExported(req, supabase);
    const paymentCancelMatch = path.match(/^\/payments\/([^/]+)\/cancel$/);
    if (paymentCancelMatch && req.method === "PUT")
      return await cancelPayment(supabase, paymentCancelMatch[1]);

    const paymentMatch = path.match(/^\/payments\/([^/]+)$/);
    if (paymentMatch) {
      const id = paymentMatch[1];
      if (req.method === "PUT") return await updatePayment(req, supabase, id);
      if (req.method === "DELETE") return await deletePayment(supabase, id);
    }

    // ── Delivery Notes ────────────────────────────────────────────────────────
    if (path === "/delivery-notes") {
      if (req.method === "POST") return await createDeliveryNote(req, supabase, auth.viaKey ? "manager" : (auth.role ?? "employee"));
      if (req.method === "GET")  return await getDeliveryNotes(req, supabase, url);
    }
    const linkMatch   = path.match(/^\/delivery-notes\/([^/]+)\/link$/);
    const unlinkMatch = path.match(/^\/delivery-notes\/([^/]+)\/unlink$/);
    const goodsWithInv = path.match(/^\/delivery-notes\/([^/]+)\/goods-with-invoice$/);
    if (goodsWithInv && req.method === "PUT")
      return await goodsArrivedWithInvoice(supabase, goodsWithInv[1]);
    if (linkMatch   && req.method === "PUT") return await linkDeliveryNote(req, supabase, linkMatch[1], auth.email);
    if (unlinkMatch && req.method === "PUT") return await unlinkDeliveryNote(req, supabase, unlinkMatch[1]);

    // Suggested invoices for a delivery note — advisory only, never attached.
    const dnCandidates = path.match(/^\/delivery-notes\/([^/]+)\/candidates$/);
    if (dnCandidates && req.method === "GET")
      return await deliveryNoteCandidates(supabase, dnCandidates[1], auth.role);

    // PIECE 2 — auto-match an arrived (email) note {id} to a manual goods receipt.
    const dnMatchRoute = path.match(/^\/delivery-notes\/([^/]+)\/match$/);
    if (dnMatchRoute && req.method === "POST") return await matchDeliveryNote(supabase, dnMatchRoute[1]);

    const dnMatch = path.match(/^\/delivery-notes\/([^/]+)$/);
    if (dnMatch) {
      const id = dnMatch[1];
      if (req.method === "PUT")    return await updateDeliveryNote(req, supabase, id);
      if (req.method === "DELETE") return await deleteDeliveryNote(supabase, id, auth.viaKey ? "cron" : (auth.email ?? "unknown"));
    }

    // ── Orders ────────────────────────────────────────────────────────────────
    // Each of the three parts can start the chain (the owner's model): the invoice
    // leg was the one that could not.
    const custStatus = path.match(/^\/orders\/([^/]+)\/customer-status$/);
    if (custStatus && req.method === "PUT")
      return await setCustomerStatus(req, supabase, custStatus[1]);

    const pair = path.match(/^\/delivery-notes\/([^/]+)\/pair$/);
    if (pair && req.method === "PUT")
      return await resolveDeliveryPair(req, supabase, pair[1], auth.viaKey ? "cron" : (auth.email ?? "unknown"));

    if (path === "/note-handled" && req.method === "PUT")
      return await setNoteHandled(req, supabase, auth.email, auth.role);
    const dnLines = path.match(/^\/delivery-notes\/([^/]+)\/line-items$/);
    if (dnLines && req.method === "PUT")
      return await setLineItems(req, supabase, "delivery_notes", dnLines[1], auth.role);
    const invLines = path.match(/^\/invoices\/([^/]+)\/line-items$/);
    if (invLines && req.method === "PUT")
      return await setLineItems(req, supabase, "invoices", invLines[1], auth.role);
    const dnNotes = path.match(/^\/delivery-notes\/([^/]+)\/notes$/);
    if (dnNotes && req.method === "PUT")
      return await setDeliveryNotes(req, supabase, dnNotes[1]);
    const invNotes = path.match(/^\/invoices\/([^/]+)\/notes$/);
    if (invNotes && req.method === "PUT")
      return await setInvoiceNotes(req, supabase, invNotes[1]);

    const reassign = path.match(/^\/delivery-notes\/([^/]+)\/supplier$/);
    if (reassign && req.method === "PUT")
      return await reassignDeliverySupplier(req, supabase, reassign[1], auth.viaKey ? "manager" : (auth.role ?? "employee"));

    if (path === "/backups/run" && req.method === "POST")
      return await runBackupNow(auth.email);
    if (path === "/backups/year-end-cleanup" && req.method === "POST")
      return await cleanupBackupYear(req, auth.email);

    if (path === "/ingest/parked" && req.method === "GET")
      return await listParkedDocuments(supabase);
    if (path === "/ingest/requeue" && req.method === "PUT")
      return await requeueParked(req, supabase);
    const dismiss = path.match(/^\/ingest\/parked\/([^/]+)\/dismiss$/);
    if (dismiss && req.method === "PUT")
      return await dismissParked(supabase, decodeURIComponent(dismiss[1]), auth.viaKey ? "cron" : (auth.email ?? "unknown"));

    const openPipe = path.match(/^\/invoices\/([^/]+)\/open-pipeline$/);
    if (openPipe && req.method === "PUT")
      return await openPipelineForInvoice(supabase, openPipe[1], auth.email);

    const dismantle = path.match(/^\/delivery-notes\/([^/]+)\/dismantle$/);
    if (dismantle && req.method === "DELETE")
      return await dismantlePipeline(supabase, dismantle[1]);

    if (path === "/orders" && req.method === "POST")
      return await createOrder(await req.json(), supabase, auth.email);
    const orderArrived = path.match(/^\/orders\/([^/]+)\/arrived$/);
    if (orderArrived && req.method === "PUT")
      return await markOrderArrived(req, supabase, orderArrived[1], auth.email);
    const orderCancel = path.match(/^\/orders\/([^/]+)\/cancel$/);
    if (orderCancel && req.method === "PUT")
      return await cancelOrder(req, supabase, orderCancel[1], auth.email);
    const orderUncancel = path.match(/^\/orders\/([^/]+)\/uncancel$/);
    if (orderUncancel && req.method === "PUT")
      return await uncancelOrder(supabase, orderUncancel[1]);
    const orderUnarrive = path.match(/^\/orders\/([^/]+)\/unarrive$/);
    if (orderUnarrive && req.method === "PUT")
      return await unarriveOrder(supabase, orderUnarrive[1]);

    // ── Returns ───────────────────────────────────────────────────────────────
    if (path === "/returns") {
      if (req.method === "POST") return await createReturn(req, supabase, auth.viaKey ? "manager" : (auth.role ?? "employee"));
    }
    const returnStatusMatch = path.match(/^\/returns\/([^/]+)\/status$/);
    if (returnStatusMatch && req.method === "PUT")
      return await updateReturnStatus(req, supabase, returnStatusMatch[1]);

    const returnMatch = path.match(/^\/returns\/([^/]+)$/);
    if (returnMatch) {
      const id = returnMatch[1];
      if (req.method === "PUT") return await updateReturn(req, supabase, id);
    }

    // ── Statements ────────────────────────────────────────────────────────────
    if (path === "/statements") {
      if (req.method === "POST") return await createStatement(req, supabase);
    }
    const stmtResolveMatch = path.match(/^\/statements\/([^/]+)\/resolve$/);
    if (stmtResolveMatch && req.method === "PUT")
      return await resolveStatement(req, supabase, stmtResolveMatch[1]);
    const stmtReconcileMatch = path.match(/^\/statements\/([^/]+)\/reconcile$/);
    if (stmtReconcileMatch && req.method === "POST")
      return await reconcileStatement(supabase, stmtReconcileMatch[1]);
    const stmtIdMatch = path.match(/^\/statements\/([^/]+)$/);
    if (stmtIdMatch && req.method === "DELETE")
      return await deleteStatement(supabase, stmtIdMatch[1]);

    // ── Supplier notes ────────────────────────────────────────────────────────
    if (path === "/supplier-notes") {
      if (req.method === "GET")
        return await listSupplierNotes(supabase, url.searchParams.get("supplierId") ?? "");
      if (req.method === "POST")
        return await createSupplierNote(req, supabase, auth.email);
    }
    const noteIdMatch = path.match(/^\/supplier-notes\/([^/]+)$/);
    if (noteIdMatch) {
      if (req.method === "PUT")    return await updateSupplierNote(req, supabase, noteIdMatch[1]);
      if (req.method === "DELETE") return await deleteSupplierNote(supabase, noteIdMatch[1]);
    }

    // ── ✓ on our ledger (manager-only — employeeMayAccess does not list it) ──
    if (path === "/ledger-marks" && req.method === "PUT")
      return await setLedgerMark(req, supabase, auth.email);

    // ── Ledger resets (manager-only) ──────────────────────────────────────────
    const resetMatch = path.match(/^\/suppliers\/([^/]+)\/ledger-reset$/);
    if (resetMatch && req.method === "POST")
      return await createLedgerReset(req, supabase, resetMatch[1], auth.email);
    const resetIdMatch = path.match(/^\/ledger-resets\/([^/]+)$/);
    if (resetIdMatch && req.method === "DELETE")
      return await deleteLedgerReset(supabase, resetIdMatch[1]);

    // ── A receipt instead of an invoice (manager-only) ────────────────────────
    const receiptMatch = path.match(/^\/delivery-notes\/([^/]+)\/receipt$/);
    if (receiptMatch) {
      if (req.method === "POST")   return await settleByReceipt(req, supabase, receiptMatch[1], auth.email);
      if (req.method === "DELETE") return await unsettleByReceipt(supabase, receiptMatch[1]);
    }

    // ── Employees ─────────────────────────────────────────────────────────────
    if (path === "/employees") {
      if (req.method === "GET")  return await listEmployees(supabase);
      if (req.method === "POST") return await createEmployee(req, supabase);
    }
    const employeeMatch = path.match(/^\/employees\/([^/]+)$/);
    if (employeeMatch) {
      const id = employeeMatch[1];
      if (req.method === "PUT")    return await updateEmployee(req, supabase, id);
      if (req.method === "DELETE") return await deleteEmployee(supabase, id);
    }

    // ── Alerts ────────────────────────────────────────────────────────────────
    if (path === "/alerts" && req.method === "POST") return await createAlert(req, supabase);

    // ── Categories (Settings → category management) ────────────────────────────
    if (path === "/categories") {
      if (req.method === "GET")  return await listCategories(supabase);
      if (req.method === "POST") return await createCategory(req, supabase);
    }
    if (path === "/categories/merge" && req.method === "POST") return await mergeCategory(req, supabase);
    const categoryMatch = path.match(/^\/categories\/([^/]+)$/);
    if (categoryMatch && categoryMatch[1] !== "merge") {
      if (req.method === "PUT")    return await renameCategory(req, supabase, categoryMatch[1]);
      if (req.method === "DELETE") return await deleteCategory(supabase, categoryMatch[1], url);
    }

    // ── Step ג: threads, order edits, paid marks, checks, credits, matching ──
    if (path === "/record-notes" && req.method === "POST")
      return await createRecordNote(req, supabase, auth);
    const orderEdit = path.match(/^\/orders\/([^/]+)$/);
    if (orderEdit && req.method === "PUT")
      return await updateOrder(req, supabase, decodeURIComponent(orderEdit[1]));
    if (path === "/invoice-payments" && req.method === "POST")
      return await linkInvoicePayment(req, supabase, auth.email);
    const ipDel = path.match(/^\/invoice-payments\/([^/]+)\/([^/]+)$/);
    if (ipDel && req.method === "DELETE")
      return await unlinkInvoicePayment(supabase, decodeURIComponent(ipDel[1]), decodeURIComponent(ipDel[2]), auth.email);
    if (path === "/statement-checks" && req.method === "PUT")
      return await markStatementCheck(req, supabase, auth.email);
    const retCredit = path.match(/^\/returns\/([^/]+)\/credit$/);
    if (retCredit && req.method === "PUT")
      return await attachReturnCredit(req, supabase, decodeURIComponent(retCredit[1]));
    if (path === "/matching/run" && req.method === "POST")
      return await runMatching(supabase, auth);

    // ── Documents ─────────────────────────────────────────────────────────────
    // Re-classify a misclassified document into the correct table (see document_misclassified).
    if (path === "/documents/reclassify" && req.method === "POST") return await reclassifyDocument(req, supabase);

    return json({ error: "Not Found" }, 404);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return json({ error: "Internal Server Error", details: msg }, 500);
  }
});
