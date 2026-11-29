// Design tokens v2 (29.11.2026) — the TS face of the CSS variables in
// src/index.css (`--ds-*`). Inline styles use THESE, never a hex: change a value
// in index.css and every screen that reads it follows. The values live in CSS
// alone so the two can never disagree.
export const ds = {
  bg: 'var(--ds-bg)', surface: 'var(--ds-surface)', border: 'var(--ds-border)',
  rowLine: 'var(--ds-row-line)', thBg: 'var(--ds-th-bg)',
  text: 'var(--ds-text)', text2: 'var(--ds-text-2)', thText: 'var(--ds-th-text)', muted: 'var(--ds-muted)',
  action: 'var(--ds-action)', activeBg: 'var(--ds-active-bg)', btn2Border: 'var(--ds-btn2-border)',
  tagBg: 'var(--ds-tag-bg)', tagText: 'var(--ds-tag-text)', countBg: 'var(--ds-count-bg)',
  radiusSurface: 'var(--ds-radius-surface)', radiusNav: 'var(--ds-radius-nav)', radiusPill: 'var(--ds-radius-pill)',
  shadow: 'var(--ds-shadow)',
} as const

/** Status → the v2 class (dot + word). Same four meanings as theme/status.ts. */
export type DsStatus = 'wait' | 'open' | 'done' | 'error'
export const dsStatusClass = (s: DsStatus) => `ds-status is-${s}`

/**
 * The CATEGORY palette — kinds, not states (payment type, tag, document kind).
 * Each kind: text, soft fill, line. Values live in index.css (`--ds-cat-*`).
 */
const cat = (n: string) => ({ fg: `var(--ds-cat-${n})`, bg: `var(--ds-cat-${n}-bg)`, line: `var(--ds-cat-${n}-line)` })
export const dsCategory = {
  violet: cat('violet'), indigo: cat('indigo'), pink: cat('pink'), rose: cat('rose'),
  orange: cat('orange'), teal: cat('teal'), sky: cat('sky'),
} as const
