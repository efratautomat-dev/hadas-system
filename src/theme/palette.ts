// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  palette — THE source of every fixed v2 colour (29.11.2026)               ║
// ╚══════════════════════════════════════════════════════════════════════════╝
//
// Two layers, two files, one value each:
//   • brand.config.ts — the SWAPPABLE layer (action colour, page background…),
//     per client.
//   • this file       — the FIXED layer: neutrals, statuses, tints, categories.
//     Never per client (brand.config.ts says so in its own header).
//
// Both are written to CSS variables at startup by src/lib/applyBrand.ts, so the
// screens read `var(--ds-…)`. The PDF generator cannot read CSS variables and
// imports the hex values from HERE (and the brand ones from brand.config.ts) —
// so the screens and the PDF have one source.
//
// The `:root` copy in src/index.css is only the pre-JS fallback (the first paint,
// before applyBrand runs). scripts/check-twins.mjs fails the build if the two
// disagree, so the fallback cannot drift from this file.

export const DS_PALETTE = {
  '--ds-bg': '#F3F4F7',
  '--ds-surface': '#FFFFFF',
  '--ds-border': '#ECEDF1',
  '--ds-row-line': '#F1F2F5',
  '--ds-th-bg': '#FAFAFB',
  '--ds-text': '#1C1E24',
  '--ds-text-2': '#5A5E69',
  '--ds-th-text': '#6B6F7A',
  '--ds-muted': '#A3A7B0',
  '--ds-action': '#8B1A36',
  '--ds-active-bg': '#F8EDF0',
  '--ds-btn2-border': '#D9B8C1',
  '--ds-tag-bg': '#F3F4F6',
  '--ds-tag-text': '#3A3D46',
  '--ds-count-bg': '#EEEFF2',
  '--ds-st-wait': '#92400E',
  '--ds-st-wait-dot': '#D97706',
  '--ds-st-open': '#1E40AF',
  '--ds-st-open-dot': '#3B6FD8',
  '--ds-st-done': '#166534',
  '--ds-st-done-dot': '#22A05A',
  '--ds-st-error': '#B42318',
  '--ds-st-error-dot': '#D64535',
  '--ds-tint-error': '#FEF2F2',
  '--ds-tint-error-2': '#FEE2E2',
  '--ds-tint-error-line': '#FECACA',
  '--ds-tint-done': '#F0FDF4',
  '--ds-tint-done-2': '#DCFCE7',
  '--ds-tint-done-line': '#BBF7D0',
  '--ds-tint-wait': '#FFFBEB',
  '--ds-tint-wait-2': '#FEF3C7',
  '--ds-tint-wait-line': '#FDE68A',
  '--ds-tint-open': '#EFF6FF',
  '--ds-tint-open-2': '#DBEAFE',
  '--ds-tint-open-line': '#BFDBFE',
  '--ds-on-action': '#FFFFFF',
  '--ds-cat-violet': '#6D28D9',
  '--ds-cat-violet-bg': '#F5F3FF',
  '--ds-cat-violet-line': '#DDD6FE',
  '--ds-cat-indigo': '#3730A3',
  '--ds-cat-indigo-bg': '#EEF2FF',
  '--ds-cat-indigo-line': '#C7D2FE',
  '--ds-cat-pink': '#9D174D',
  '--ds-cat-pink-bg': '#FDF2F8',
  '--ds-cat-pink-line': '#FBCFE8',
  '--ds-cat-rose': '#9F1239',
  '--ds-cat-rose-bg': '#FFF1F2',
  '--ds-cat-rose-line': '#FECDD3',
  '--ds-cat-orange': '#9A3412',
  '--ds-cat-orange-bg': '#FFF7ED',
  '--ds-cat-orange-line': '#FED7AA',
  '--ds-cat-teal': '#0F766E',
  '--ds-cat-teal-bg': '#F0FDFA',
  '--ds-cat-teal-line': '#99F6E4',
  '--ds-cat-sky': '#0369A1',
  '--ds-cat-sky-bg': '#E0F2FE',
  '--ds-cat-sky-line': '#BAE6FD',
} as const

export type DsVar = keyof typeof DS_PALETTE

/** The literal hex for a token — for consumers that cannot read CSS (the PDF). */
export const hex = (v: DsVar): string => DS_PALETTE[v]
