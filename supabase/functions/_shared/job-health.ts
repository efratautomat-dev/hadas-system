// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  job-health (shared) — a scheduled job that keeps failing must SAY so      ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// Until 29.11.2026 a cron-driven run that failed at setup (Google token, a DB
// read, a lease) wrote one line to system_logs and returned 500 — every five
// minutes, forever, with nothing on any screen. pg_cron itself reports such a
// run as "succeeded" (net.http_post only queues the request).
//
// Every run now records itself in `job_health` (migration 20261129040000):
//   • jobOk     — last_ok_at = now, the failure streak reset, and any open
//                 `job_failing` / `google_auth_failed` alert for it resolved;
//   • jobFailed — the streak +1; at `threshold` consecutive failures ONE
//                 `job_failing` alert (no second while it is open); and when the
//                 error is Google refusing the refresh token, ONE
//                 `google_auth_failed` alert straight away, whatever the streak.
// A job that stops running at all cannot report anything; the hourly
// `job-health-watch` SQL job (SCHEDULE-LOG-RETENTION.sql) reads last_ok_at and
// raises `job_stale` for that.
//
// Never throws: health bookkeeping must not be the thing that fails a run.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

/** Google said the refresh token is no good — re-authorising is the only fix. */
export function isGoogleAuthError(message: string): boolean {
  return /invalid_grant|token exchange failed|Token has been expired or revoked|unauthorized_client/i.test(message);
}

const JOB_LABEL: Record<string, string> = {
  "invoices-ingest": "קליטת מסמכים מהמייל",
  "payments-ingest": "קליטת תשלומים מהמייל",
  "backup-run":      "הגיבוי היומי",
  "matching-run":    "הרצת ההתאמות השבועית",
  "hadas-api":       "פעולה במערכת (דרייב / ג'ימייל)",
};

async function openAlertExists(supabase: SupabaseClient, type: string, job: string): Promise<boolean> {
  const { data, error } = await supabase.from("alerts").select("id")
    .eq("type", type).filter("payload->>job", "eq", job).neq("status", "resolved").limit(1);
  // An unreadable answer counts as "exists": a missed alert is better than a
  // new one every five minutes.
  return !!error || (data?.length ?? 0) > 0;
}

export async function jobOk(supabase: SupabaseClient, job: string): Promise<void> {
  try {
    await supabase.from("job_health").upsert(
      { job, last_ok_at: new Date().toISOString(), consecutive_failures: 0, last_error: null },
      { onConflict: "job" },
    );
    await supabase.from("alerts")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .in("type", ["job_failing", "google_auth_failed", "job_stale"])
      .filter("payload->>job", "eq", job)
      .neq("status", "resolved");
  } catch (e) {
    console.error("[job-health] jobOk failed:", e instanceof Error ? e.message : e);
  }
}

export async function jobFailed(
  supabase: SupabaseClient,
  job: string,
  error: string,
  opts: { threshold?: number; raiseFailing?: boolean } = {},
): Promise<void> {
  const threshold = opts.threshold ?? 6;
  const label = JOB_LABEL[job] ?? job;
  try {
    const { data: row } = await supabase.from("job_health")
      .select("consecutive_failures").eq("job", job).maybeSingle();
    const streak = (row?.consecutive_failures ?? 0) + 1;
    await supabase.from("job_health").upsert(
      { job, last_fail_at: new Date().toISOString(), consecutive_failures: streak, last_error: error.slice(0, 500) },
      { onConflict: "job" },
    );

    if (isGoogleAuthError(error) && !(await openAlertExists(supabase, "google_auth_failed", job))) {
      await supabase.from("alerts").insert({
        type:    "google_auth_failed",
        title:   "החיבור לחשבון הגוגל נותק",
        message: `${label} נעצרה: גוגל דחתה את ההרשאה של המערכת (ג'ימייל / דרייב). ` +
                 `עד שיחודש החיבור לא ייקלטו מסמכים חדשים מהמייל ולא יישמרו קבצים בדרייב. ` +
                 `שום מייל לא אבד — הם ממתינים בתיבה. נדרש חידוש הרשאה (GMAIL_REFRESH_TOKEN).`,
        status:  "unread",
        payload: { job, error: error.slice(0, 300) },
      });
    }

    if ((opts.raiseFailing ?? true) && streak >= threshold && !(await openAlertExists(supabase, "job_failing", job))) {
      await supabase.from("alerts").insert({
        type:    "job_failing",
        title:   `${label} נכשלת שוב ושוב`,
        message: `${label} נכשלה ${streak} פעמים ברצף. השגיאה האחרונה: ${error.slice(0, 200)}`,
        status:  "unread",
        payload: { job, streak, error: error.slice(0, 300) },
      });
    }
  } catch (e) {
    console.error("[job-health] jobFailed failed:", e instanceof Error ? e.message : e);
  }
}
