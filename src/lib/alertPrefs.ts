import { supabase } from './supabase'

// ── Which alert types she wants to see (Settings → התראות) ──────────────────
//
// Stored as the list of types turned OFF, in app_settings under one key — the
// same key/value table as the approval threshold and the logo, so it changes
// without a deploy and the demo writes it for real (demoSettings).
//
// The OFF list, not the ON list, on purpose: a type added next month is ON until
// someone turns it off. An ON list would hide every new warning by default, and
// hiding a warning nobody chose to hide is the error this screen must not make —
// the same rule as `tierAllowsAlert`, where an unmapped type stays visible.
//
// Ingest is untouched: alerts of a muted type are still written, so turning the
// type back on shows them. Muting is a view, never a deletion.

export const ALERT_PREFS_KEY = 'alerts_disabled'

/** Used while nothing is saved yet. Customer-order alerts were the one she asked to
 *  drop outright (18.10, item 4); everything else starts on. */
export const DEFAULT_DISABLED: readonly string[] = ['customer_order_joins_shipment']

/**
 * Alerts that can NOT be muted (owner, 29.11.2026). Each one means an email is
 * parked behind the "פענוח נכשל" label (or its payments twin): nothing was saved,
 * and nothing will retry until a person acts. Muted, the email would sit in the
 * mailbox with nothing in the system pointing at it — so these stay on screen
 * until someone handles them, whatever the switches say. A setting saved before
 * this rule that turned one off is overruled here, at the one place every
 * consumer reads.
 */
export const ALWAYS_SHOWN_ALERTS: readonly string[] = [
  'invoice_ingest_failed', 'extraction_failed',
  'delivery_note_ingest_failed', 'statement_ingest_failed', 'return_ingest_failed',
  // Not parked, but the same kind of stop: a כרטסת saved with no supplier and no
  // balance, inert until a person reads it. It shares a switch with the parked
  // one, and one switch must mean one thing.
  'statement_extract_failed',
  'payment_ingest_failed',
  // Operations: the system itself has stopped doing its job. Muted, nothing
  // would say so — these were added precisely because nothing did.
  'job_failing', 'job_stale', 'google_auth_failed', 'db_size_warning',
]
const withoutLocked = (s: Set<string>) => {
  for (const t of ALWAYS_SHOWN_ALERTS) s.delete(t)
  return s
}

export interface AlertSettingRow {
  /** Every type this switch covers — legacy aliases and per-document siblings ride
   *  together, so one switch means one thing on screen. */
  types: string[]
  label: string
  desc: string
}

export interface AlertSettingGroup {
  bucket: 'urgent' | 'action' | 'check' | 'info'
  title: string
  sub: string
  rows: AlertSettingRow[]
}

// Mirrors the buckets in Alerts.tsx (ALERT_TYPE_CONFIG). A type registered there
// and not here simply has no switch — it stays visible, never silently hidden.
export const ALERT_SETTING_GROUPS: AlertSettingGroup[] = [
  { bucket: 'urgent', title: 'דחוף', sub: 'משהו נכשל ודורש טיפול ידני', rows: [
    { types: ['invoice_ingest_failed', 'extraction_failed'], label: 'פענוח חשבונית נכשל', desc: 'מייל עם חשבונית שהמערכת לא הצליחה לקרוא — צריך להזין ידנית.' },
    { types: ['invoice_duplicate', 'duplicate_invoice'], label: 'כפילות חשבונית', desc: 'הגיעה חשבונית עם מספר שכבר קיים אצל אותו ספק.' },
    { types: ['delivery_note_duplicate'], label: 'תעודת משלוח כפולה', desc: 'הגיעה תעודה עם מספר שכבר קיים אצל אותו ספק.' },
    { types: ['return_amount_mismatch'], label: 'פער בהחזר', desc: 'הזיכוי שהגיע לא תואם לסכום החזרה שנרשמה.' },
    { types: ['statement_extract_failed', 'statement_ingest_failed'], label: 'פענוח כרטסת נכשל', desc: 'כרטסת שהמערכת לא הצליחה לקרוא.' },
    { types: ['delivery_note_ingest_failed'], label: 'פענוח תעודת משלוח נכשל', desc: 'תעודה שהמערכת לא הצליחה לקרוא.' },
    { types: ['return_ingest_failed'], label: 'פענוח זיכוי / חזרה נכשל', desc: 'מסמך זיכוי שהמערכת לא הצליחה לקרוא.' },
    { types: ['payment_ingest_failed'], label: 'קליטת תשלום ממייל נכשלה', desc: 'מייל תשלום שנכשל 3 פעמים ולא ינוסה שוב — אם זה תשלום אמיתי, להזין ידנית.' },
    { types: ['backup_failed'], label: 'הגיבוי היומי נכשל', desc: 'הגיבוי הלילי לא הושלם.' },
    { types: ['job_failing', 'job_stale'], label: 'משימה אוטומטית נכשלת או הפסיקה', desc: 'קליטה מהמייל, גיבוי או התאמות שנכשלים שוב ושוב, או שהפסיקו לרוץ.' },
    { types: ['document_file_missing'], label: 'מסמך נשמר בלי קובץ', desc: 'השורה נשמרה אבל הקובץ לא נשמר לא בדרייב ולא באחסון — המייל הוא העותק היחיד.' },
    { types: ['google_auth_failed'], label: 'החיבור לגוגל נותק', desc: 'גוגל דחתה את ההרשאה — אין קליטה מהמייל ואין שמירה בדרייב עד לחידוש.' },
    { types: ['db_size_warning'], label: 'המסד מתקרב למגבלת האחסון', desc: 'גודל המסד עבר 400MB מתוך 500MB בתוכנית החינמית.' },
  ]},
  { bucket: 'action', title: 'פעולה', sub: 'צריך לעשות משהו, לא בהכרח עכשיו', rows: [
    { types: ['supplier_incomplete'], label: 'ספק חדש — חסרים פרטים', desc: 'נוצר ספק אוטומטית מחשבונית; צריך להשלים ח.פ, טלפון, קטגוריה.' },
    { types: ['supplier_details_review'], label: 'ספק — לבדוק פרטים', desc: 'חשבונית עם ח.פ של ספק קיים אבל בשם אחר.' },
    { types: ['unmatched_credit_note'], label: 'זיכוי בלי חזרה', desc: 'הגיע זיכוי שלא נמצאה לו חזרה פתוחה.' },
    { types: ['ambiguous_credit_note'], label: 'זיכוי מתאים לכמה חזרות', desc: 'הגיע זיכוי שמתאים בסכום ליותר מחזרה פתוחה אחת — צריך לבחור לאיזו.' },
    { types: ['statement_save_failed'], label: 'שמירת כרטסת נכשלה', desc: 'הכרטסת נקראה אבל לא נשמרה.' },
    { types: ['invoice_approval_required'], label: 'חשבונית גדולה — נדרש אישור', desc: 'חשבונית מעל הסכום שהגדרת לאישור.' },
    { types: ['invoice_date_suspect'], label: 'תאריך חשוד בחשבונית', desc: 'תאריך ישן משנה או יותר משבוע קדימה — החשבונית ממתינה לאישור.' },
    { types: ['invoice_incomplete'], label: 'חשבונית בסכום 0 או בלי ספק', desc: 'נקלטה חשבונית שאינה משפיעה על יתרה או שאינה שייכת לספק.' },
    { types: ['invoice_amount_unreadable', 'delivery_note_amount_unreadable'], label: 'סכום לא נקרא', desc: 'חשבונית או תעודה שנקלטו בלי סכום.' },
    { types: ['customer_order_joins_shipment'], label: 'הזמנת לקוחה — אפשר לצרף למשלוח', desc: 'הזמנת לקוחה שאפשר להוסיף להזמנה פתוחה מאותו ספק.' },
  ]},
  { bucket: 'check', title: 'לבדוק', sub: 'כנראה בסדר, אבל כדאי להעיף מבט', rows: [
    { types: ['invoice_low_confidence'], label: 'ודאות נמוכה בפענוח', desc: 'החשבונית נקלטה, אבל ייתכן שהתאריך או הסכום שגויים.' },
    { types: ['document_misclassified'], label: 'מסמך לא חשבונית', desc: 'הגיע לתיבת החשבוניות מסמך שאינו חשבונית — לבחור מה הוא.' },
    { types: ['invoice_no_attachment', 'invoice_no_valid_attachment', 'statement_no_file', 'delivery_note_no_file', 'return_no_file'], label: 'מייל בלי קובץ / קובץ לא תקין', desc: 'מייל שסומן אבל אין בו מסמך שאפשר לקרוא (חשבונית, תעודה, כרטסת או זיכוי).' },
    { types: ['delivery_note_date_suspect'], label: 'תאריך בתעודת משלוח', desc: 'תעודה בלי תאריך או בתאריך חשוד — נשמרה עם יום ההגעה.' },
    { types: ['invoice_link_failed'], label: 'הורדה מקישור נכשלה', desc: 'המסמך נשלח כקישור, וההורדה שלו נכשלה.' },
    { types: ['backup_table_unlisted'], label: 'טבלה חדשה אינה מגובה', desc: 'נוספה למערכת טבלה שהגיבוי עוד לא כולל.' },
  ]},
  { bucket: 'info', title: 'מידע', sub: 'לידיעה בלבד', rows: [
    { types: ['invoice_old_date'], label: 'תאריך מוקדם', desc: 'חשבונית עם תאריך ישן מהרגיל — נשמרה בחודש שלה.' },
    { types: ['receipt_skipped'], label: 'קבלה — לא נקלטה', desc: 'מייל שזוהה כקבלה ולכן לא נקלט כחשבונית.' },
    { types: ['ingest_skipped'], label: 'לא נקלט בכוונה', desc: 'קבלת תרומה או שולח מרשימת המוחרגים — המייל דולג. ההתראה כדי שדילוג בטעות לא יעבור בשקט.' },
  ]},
]

/** Parses the stored value. Anything unreadable falls back to the defaults rather
 *  than to "everything off" — a corrupt setting must never mute the feed. */
export function parseDisabled(value: string | null | undefined): Set<string> {
  if (value == null || value === '') return new Set(DEFAULT_DISABLED)
  try {
    const list = JSON.parse(value)
    if (Array.isArray(list)) return new Set(list.filter((t): t is string => typeof t === 'string'))
  } catch {
    // fall through
  }
  return new Set(DEFAULT_DISABLED)
}

/**
 * For the SETTINGS screen: throws when the stored choice cannot be read. The
 * lenient loader below falls back to the defaults (right for the feed — never
 * mute on a bad read), but a settings screen that showed those defaults as if
 * they were her choice would overwrite her real choice on the next save.
 */
export async function loadDisabledAlertTypesStrict(): Promise<Set<string>> {
  const { data, error } = await supabase
    .from('app_settings').select('value').eq('key', ALERT_PREFS_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  return withoutLocked(parseDisabled(data?.value as string | null | undefined))
}

export async function loadDisabledAlertTypes(): Promise<Set<string>> {
  try {
    const { data } = await supabase
      .from('app_settings').select('value').eq('key', ALERT_PREFS_KEY).maybeSingle()
    return withoutLocked(parseDisabled(data?.value as string | null | undefined))
  } catch {
    return new Set(DEFAULT_DISABLED)
  }
}

export async function saveDisabledAlertTypes(disabled: Set<string>): Promise<void> {
  const { error } = await supabase.from('app_settings').upsert(
    { key: ALERT_PREFS_KEY, value: JSON.stringify([...disabled].sort()), updated_at: new Date().toISOString() },
    { onConflict: 'key' },
  )
  if (error) throw error
}
