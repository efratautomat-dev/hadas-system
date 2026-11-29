// ─────────────────────────────────────────────────────────────────────────────
// FUNCTIONAL / SEMANTIC status + alert colors — FIXED for every client.
//
// This is the NON-brand layer: standard traffic-light semantics that must stay
// consistent and legible no matter how the app is reskinned. Do NOT move these
// into src/brand.config.ts and do NOT recolor them per client.
//
//   new         → blue
//   in_progress → orange
//   pending     → yellow   (awaiting / needs a check)
//   done        → green    (done / matched / closed)
//   urgent      → red      (mismatch / error / urgent)
//   neutral     → gray     (cancelled / unknown)
//
// Each token is a soft {bg, fg} pair suited to a badge / pill.
// ─────────────────────────────────────────────────────────────────────────────

export interface Swatch { bg: string; fg: string; dot: string }

// The five fixed functional colors (+ neutral gray fallback).
export const STATUS = {
  // v2 (29.11.2026): four meanings, each a TEXT colour and an 8px DOT colour —
  // statuses are drawn as dot + word, no fill (StatusBadge). `bg` stays for the
  // few chips and alert badges that still fill. Orange folded into amber: v2 has
  // four status colours, and "in progress" is "something to do or wait for".
  blue:   { bg: '#DBEAFE', fg: '#1E40AF', dot: '#3B6FD8' },
  orange: { bg: '#FEF3C7', fg: '#92400E', dot: '#D97706' },
  yellow: { bg: '#FEF3C7', fg: '#92400E', dot: '#D97706' },
  green:  { bg: '#DCFCE7', fg: '#166534', dot: '#22A05A' },
  red:    { bg: '#FEE2E2', fg: '#B42318', dot: '#D64535' },
  gray:   { bg: '#F3F4F6', fg: '#5A5E69', dot: '#A3A7B0' },
} satisfies Record<string, Swatch>

// Semantic status/alert keys → fixed swatch. What a screen MEANS, mapped once.
export const SEMANTIC = {
  new:         STATUS.blue,
  in_progress: STATUS.orange,
  pending:     STATUS.yellow,
  check:       STATUS.yellow,
  done:        STATUS.green,
  matched:     STATUS.green,
  closed:      STATUS.green,
  mismatch:    STATUS.red,
  urgent:      STATUS.red,
  cancelled:   STATUS.gray,
  neutral:     STATUS.gray,
} satisfies Record<string, Swatch>

export type SemanticKey = keyof typeof SEMANTIC
