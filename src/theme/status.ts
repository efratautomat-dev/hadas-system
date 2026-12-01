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
  blue:   { bg: 'var(--ds-tint-open-2)',  fg: 'var(--ds-st-open)',  dot: 'var(--ds-st-open-dot)' },
  orange: { bg: 'var(--ds-tint-wait-2)',  fg: 'var(--ds-st-wait)',  dot: 'var(--ds-st-wait-dot)' },
  yellow: { bg: 'var(--ds-tint-wait-2)',  fg: 'var(--ds-st-wait)',  dot: 'var(--ds-st-wait-dot)' },
  green:  { bg: 'var(--ds-tint-done-2)',  fg: 'var(--ds-st-done)',  dot: 'var(--ds-st-done-dot)' },
  red:    { bg: 'var(--ds-tint-error-2)', fg: 'var(--ds-st-error)', dot: 'var(--ds-st-error-dot)' },
  gray:   { bg: 'var(--ds-tag-bg)',       fg: 'var(--ds-text-2)',   dot: 'var(--ds-muted)' },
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
