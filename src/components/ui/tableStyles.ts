import type { CSSProperties } from 'react'

// ─────────────────────────────────────────────────────────────────────────────
// Shared DATA-TABLE style tokens — the single source of the unified table look
// (reference: the Suppliers table). Every screen's grid-"table" (Invoices,
// Payments, Returns, DeliveryNotes, StatementReconciliation) spreads these onto
// its header/rows so headers, spacing, separators and hover are pixel-identical.
// Columns (gridTemplateColumns) and minWidth stay per-screen — spread them in
// alongside these tokens. Status colors keep coming from <StatusBadge/>.
// ─────────────────────────────────────────────────────────────────────────────

// Outer wrapper: white surface, hairline border, 16px radius, soft shadow,
// horizontal scroll so wide tables never break the page.
export const tableWrap: CSSProperties = {
  background: 'var(--ds-surface)',
  // v2: one white surface with the soft shadow — no border of its own.
  borderRadius: 'var(--ds-radius-surface)',
  boxShadow: 'var(--ds-shadow)',
  overflowX: 'auto',
}

// Header row container — spread with { gridTemplateColumns, minWidth, display:'grid' }.
/** A table INSIDE a v2 surface (tabs and table in one white panel): the surface
 *  carries the radius and the shadow, so the table itself carries neither. */
export const tableInSurface: CSSProperties = {
  overflowX: 'auto',
  borderTop: '1px solid var(--ds-border)',
}

/** The v2 surface that holds a screen's tabs, its filters and its table. */
export const listSurface: CSSProperties = {
  background: 'var(--ds-surface)',
  borderRadius: 'var(--ds-radius-surface)',
  boxShadow: 'var(--ds-shadow)',
  overflow: 'hidden',
}
/** Padding for the part of that surface above the table. */
export const listSurfaceHead: CSSProperties = {
  padding: '12px 20px 14px',
  display: 'grid',
  gap: '12px',
}

export const tableHeadRow: CSSProperties = {
  background: 'var(--ds-th-bg)',
  borderBottom: '1px solid var(--ds-border)',
  padding: '12px 20px',
  textAlign: 'right',
}

// Header cell text.
export const tableHeadCell: CSSProperties = {
  fontSize: '13px',
  fontWeight: 500,
  color: 'var(--ds-th-text)',
  whiteSpace: 'nowrap',
}

// Data row container — spread with { gridTemplateColumns, minWidth, display:'grid' }.
// Pass first=true on the first row to drop its top separator.
export const tableRow = (first = false): CSSProperties => ({
  // 12×20 with a mouse, 18×20 on touch (--ds-cell-pad, index.css).
  padding: 'var(--ds-cell-pad)',
  borderTop: first ? undefined : '1px solid var(--ds-row-line)',
  textAlign: 'right',
})

// Row hover background — set on mouseenter, clear ('transparent') on mouseleave.
export const TABLE_HOVER = 'var(--ds-th-bg)'

// Common cell text styles.
export const tableCellStrong: CSSProperties = { fontSize: '15px', fontWeight: 600, color: 'var(--ds-text)' }
export const tableCellMuted:  CSSProperties = { fontSize: '13px', color: 'var(--ds-text-2)' }
export const tableCellSubtle: CSSProperties = { fontSize: '12px', color: 'var(--ds-muted)' }
