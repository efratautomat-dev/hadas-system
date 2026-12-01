import { DEMO_MODE } from './demo'

// ── What works, and where ────────────────────────────────────────────────────
//
// The owner, 05.11.2026: the features below are shown IN FULL in the demo, and
// are INACTIVE in production. Production shows them, keeps their settings, and
// answers "הפעל" / "שלח" with the one shared popup (ui/NotActiveYet) — the same
// pattern for every one of them, never a disabled button that says nothing.
//
// One switch per feature, in this file only. A screen asks `LIVE_FEATURES.x`;
// it never reads DEMO_MODE for this.
export const LIVE_FEATURES = {
  /** Settings → monthly task: send the month to the accountant on a chosen day. */
  monthlyAccountantTask: DEMO_MODE,
  /** Settings → בקרת תשומות: the accountant's input-VAT file against the month. */
  vatControl: DEMO_MODE,
  /** Sending a note to a supplier by mail / WhatsApp (invoice, statement). */
  noteSend: DEMO_MODE,
  /** The API screen: making integration keys (09.11). The docs show either way. */
  apiKeys: DEMO_MODE,
} as const
