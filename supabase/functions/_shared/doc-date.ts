// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  doc-date (shared) — is the date read off a document believable?          ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// Owner's rule, 29.11.2026:
//   • A date more than a YEAR old, or more than a WEEK in the future, is
//     suspect. The document is still filed and still counted, but it waits for
//     review — the same "count and mark, never hide" shape as the approval gate.
//   • On a CAMERA capture, a suspect date whose year is not this year is first
//     re-read with this year (a photographed "1.11.25" that the model turned into
//     2015, or a year it guessed). If that lands inside the window it is used —
//     and the row is STILL marked, because a guess is not a reading.
//   • No folder may be opened, in Storage or in Drive, for a year that is over.
//     A suspect date therefore files by the day it ARRIVED, and so does any date
//     from an earlier year: the archive's shape must not be decided by a number
//     that may be a misreading.
//
// Pure: no I/O, `now` injectable.

export const SUSPECT_PAST_DAYS   = 365;
export const SUSPECT_FUTURE_DAYS = 7;

export type DateSuspicion = "missing" | "old" | "future" | null;

export interface JudgedDate {
  /** What to store: the date read, or the this-year correction on a capture. Null when none was read. */
  date:         string | null;
  /** Why it is suspect, judged on the date as READ (before any correction). */
  suspect:      DateSuspicion;
  /** The date exactly as read, for the alert. */
  original:     string | null;
  /** True when `date` is the this-year re-reading, not the date as read. */
  yearAdjusted: boolean;
}

const DAY = 86_400_000;

/** "YYYY-MM-DD" for `now` in Israel. */
export function israelDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

function isoOf(raw: string | null | undefined): string | null {
  const s = String(raw ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null;
}

function suspicionOf(iso: string, today: string): DateSuspicion {
  const d = Date.parse(iso), t = Date.parse(today);
  if (d < t - SUSPECT_PAST_DAYS * DAY)   return "old";
  if (d > t + SUSPECT_FUTURE_DAYS * DAY) return "future";
  return null;
}

export function judgeDocDate(
  raw: string | null | undefined,
  opts: { capture?: boolean; now?: Date } = {},
): JudgedDate {
  const today = israelDay(opts.now);
  const iso = isoOf(raw);
  if (!iso) return { date: null, suspect: "missing", original: raw ? String(raw) : null, yearAdjusted: false };

  const suspect = suspicionOf(iso, today);
  if (suspect && opts.capture && iso.slice(0, 4) !== today.slice(0, 4)) {
    const guess = today.slice(0, 4) + iso.slice(4);
    if (isoOf(guess) && suspicionOf(guess, today) === null) {
      return { date: guess, suspect, original: iso, yearAdjusted: true };
    }
  }
  return { date: iso, suspect, original: iso, yearAdjusted: false };
}

/** The date the Drive filing plan should start from: the arrival day when the
 *  date is suspect or missing, else the document's own date. (Drive then refuses,
 *  by itself, to open a folder for any year but this one — resolveInvoiceFolder.) */
export function driveDay(judged: JudgedDate, receivedIso: string): string {
  return !judged.date || judged.suspect ? israelDay(new Date(receivedIso)) : judged.date;
}

/**
 * The date that decides the Storage prefix ({type}/{YYYY}/{MM}).
 * The document's own date only when it is believable AND in the year the
 * document arrived; otherwise the arrival day. So no run can open a folder for
 * a year that is over, or for one that has not started.
 */
export function filingDay(judged: JudgedDate, receivedIso: string): string {
  const received = israelDay(new Date(receivedIso));
  if (!judged.date || judged.suspect) return received;
  return judged.date.slice(0, 4) === received.slice(0, 4) ? judged.date : received;
}

/** Hebrew line for an alert: why this date is held. */
export function suspicionText(j: JudgedDate): string {
  const shown = j.original ?? "—";
  const base = j.suspect === "missing" ? "לא נקרא תאריך מהמסמך"
    : j.suspect === "future" ? `התאריך שנקרא (${shown}) הוא יותר משבוע קדימה`
    : `התאריך שנקרא (${shown}) ישן מיותר משנה`;
  return j.yearAdjusted ? `${base}. בצילום נשקלה השנה הנוכחית ונשמר ${j.date} — נא לוודא.` : `${base}. נא לוודא.`;
}
