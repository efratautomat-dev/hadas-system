import { Plus, Trash2 } from 'lucide-react'
import { newLine, rowTotal, lineAmounts, type Line } from '../../lib/lineItems'
import { vatPercentFor } from '../../lib/vat'
import { useHidePrices } from '../../lib/viewerRole'
import { useIsWide } from '../../hooks/useIsWide'

// ── פריטים, כמויות ומחירים ───────────────────────────────────────────────────
//
// One editor, two callers: the typed receipt and the confirmation screen after a
// handwritten sheet is read. They ask for exactly the same three things, and the
// owner asked for the price on both — a free-text box on one and a priced grid on
// the other would have been two ways to record one delivery.
//
// The price column is OPTIONAL by design: goods often arrive with no price on
// them, and a required field you cannot fill is a field people put a zero in.
//
// An employee gets the same grid WITHOUT the money: no line total, no VAT block,
// and no unit price (owner, 05.11 — an employee never sees a price).
// ONE exception, `allowPriceEntry` (28.11): goods that arrived with no document
// at all are typed in at the counter, and she copies the unit price off the
// product labels. She may TYPE it there, never see a total, and once saved the
// price is hidden from her like any other (the `_v` views strip it). Editing an
// existing list stays price-free for her; hadas-api puts the stored prices back.

const CELL: React.CSSProperties = {
  border: 'none', background: 'transparent', padding: '9px 11px',
  fontSize: '13.5px', fontFamily: 'inherit', outline: 'none', width: '100%',
}

export default function LineItemsEditor({
  lines, onChange, isoDate, allowPriceEntry = false,
}: {
  lines: Line[]
  onChange: (next: Line[]) => void
  /** The delivery's date — the VAT rate is keyed on it, never on today. */
  isoDate?: string | null
  /** Intake with no document: an employee may type a unit price (not see totals). */
  allowPriceEntry?: boolean
}) {
  const hidePrices = useHidePrices()
  const priceInput = !hidePrices || allowPriceEntry
  const amounts = hidePrices ? null : lineAmounts(lines, isoDate)
  const cols = !hidePrices ? '1fr 96px 62px 88px 80px 38px'
    : allowPriceEntry ? '1fr 96px 62px 88px 38px' : '1fr 96px 62px 38px'
  const set = (i: number, patch: Partial<Line>) =>
    onChange(lines.map((l, j) => j === i ? { ...l, ...patch, uncertain: false } : l))

  // Totals and "add a line" — the same under the grid and under the cards.
  const footer = (
    <>
        {amounts && (
          <div style={{ borderTop: '1px solid var(--ds-border)', background: 'var(--ds-th-bg)', padding: '8px 11px' }}>
            {/* All three, and in this order: the column she filled, what the state
                adds, and what the delivery is actually worth. A single number
                labelled "total" is the ambiguity this whole change is about. */}
            <div className="flex items-center justify-between" style={{ fontSize: '13px', color: 'var(--ds-text-2)' }}>
              <span>סה"כ לפני מע"מ</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>₪{amounts.net.toLocaleString('he-IL')}</span>
            </div>
            <div className="flex items-center justify-between" style={{ fontSize: '13px', color: 'var(--ds-text-2)', marginTop: '2px' }}>
              <span>מע"מ {vatPercentFor(isoDate)}%</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>₪{amounts.vat.toLocaleString('he-IL')}</span>
            </div>
            <div
              className="flex items-center justify-between"
              style={{ fontSize: '13px', fontWeight: 800, marginTop: '4px', paddingTop: '4px', borderTop: '1px solid var(--ds-border)' }}
            >
              <span>סה"כ כולל מע"מ</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>₪{amounts.gross.toLocaleString('he-IL')}</span>
            </div>
          </div>
        )}

        <button
          onClick={() => onChange([...lines, newLine()])}
          className="inline-flex items-center gap-1.5"
          style={{ background: 'transparent', border: 'none', color: 'var(--brand-primary)', fontSize: '13px', fontWeight: 600, cursor: 'pointer', padding: '0 11px', minHeight: '44px' }}
        ><Plus className="w-4 h-4" />הוספת שורה</button>
    </>
  )

  // On a phone the grid's fixed columns (up to ~360px of them) left the ITEM name
  // 30–50px. There each line is a small card instead: the item across the full
  // width, the other fields under it, each with its own label — a column header
  // cannot label a field that is no longer under it.
  const stacked = !useIsWide(640)
  if (stacked) {
    const LABEL: React.CSSProperties = { display: 'grid', gap: '3px', fontSize: '13px', fontWeight: 700, color: 'var(--ds-text-2)', minWidth: 0 }
    const BOX: React.CSSProperties = { ...CELL, border: '1px solid var(--ds-border)', borderRadius: '8px', minHeight: '44px', background: 'white' }
    return (
      <div className="grid" style={{ gap: '10px' }}>
        {lines.map((l, i) => (
          <div key={l.key} className="border" style={{ borderColor: 'var(--ds-border)', borderRadius: '10px', padding: '10px', display: 'grid', gap: '8px', background: l.uncertain ? 'var(--ds-tint-wait)' : 'var(--ds-th-bg)' }}>
            <div className="flex items-end" style={{ gap: '8px' }}>
              <label style={{ ...LABEL, flex: 1 }}>פריט
                <input value={l.item} onChange={e => set(i, { item: e.target.value })} style={BOX} />
              </label>
              <button
                onClick={() => onChange(lines.filter((_, j) => j !== i))}
                aria-label="מחיקת שורה"
                style={{ background: 'none', border: '1px solid var(--ds-border)', borderRadius: '8px', cursor: 'pointer', color: 'var(--ds-muted)', width: 44, height: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}
              ><Trash2 className="w-4 h-4" /></button>
            </div>
            <div className="grid" style={{ gridTemplateColumns: priceInput ? '1fr 1fr 1fr' : '1fr 1fr', gap: '8px' }}>
              <label style={LABEL}>דגם / מק״ט
                <input value={l.sku ?? ''} onChange={e => set(i, { sku: e.target.value })} placeholder="—" style={BOX} />
              </label>
              <label style={LABEL}>כמות
                <input value={l.quantity} inputMode="decimal" onChange={e => set(i, { quantity: e.target.value })} style={BOX} />
              </label>
              {priceInput && (
                <label style={LABEL}>מחיר ליח׳ (לפני מע״מ)
                  <input value={l.price} inputMode="decimal" placeholder="—" onChange={e => set(i, { price: e.target.value })} style={{ ...BOX, fontVariantNumeric: 'tabular-nums' }} />
                </label>
              )}
            </div>
            {!hidePrices && rowTotal(l) !== null && (
              <span style={{ fontSize: '13px', color: 'var(--ds-text-2)', fontVariantNumeric: 'tabular-nums' }}>סה״כ לשורה: ₪{rowTotal(l)!.toLocaleString('he-IL')}</span>
            )}
          </div>
        ))}
        {footer}
      </div>
    )
  }

  return (
    <div className="border" style={{ borderColor: 'var(--ds-border)' }}>
      <div
        className="grid"
        style={{ gridTemplateColumns: cols, background: 'var(--ds-bg)', borderBottom: '1px solid var(--ds-border)', fontSize: '13px', fontWeight: 800, color: 'var(--ds-text-2)' }}
      >
        <span style={{ padding: '7px 11px' }}>פריט</span>
        {/* Optional, and said so: most deliveries carry no model number, and a
            column that looks required is a column people put a dash in. */}
        <span style={{ padding: '7px 11px' }}>דגם / מק״ט<span style={{ fontWeight: 600, color: 'var(--ds-muted)' }}> (לא חובה)</span></span>
        <span style={{ padding: '7px 11px' }}>כמות</span>
        {/* Said on the header, because it decides what the total means. The
            supplier's own note prints the price this way and the owner asked for
            the same: the column is pre-VAT and the total adds it. */}
        {priceInput && <span style={{ padding: '7px 11px' }}>מחיר ליחידה<span style={{ fontWeight: 600, color: 'var(--ds-muted)' }}> (לפני מע"מ)</span></span>}
        {/* Computed, never typed. Showing it makes the arithmetic visible, which
            is how a wrong unit price gets noticed on the line rather than in a
            grand total nobody can take apart. */}
        {!hidePrices && <span style={{ padding: '7px 11px', color: 'var(--ds-muted)' }}>סה"כ</span>}
        <span />
      </div>

      {lines.map((l, i) => (
        <div
          key={l.key}
          className="grid items-center"
          style={{
            gridTemplateColumns: cols,
            borderBottom: '1px solid var(--ds-row-line)',
            background: l.uncertain ? 'var(--ds-tint-wait)' : undefined,
          }}
        >
          <input value={l.item} onChange={e => set(i, { item: e.target.value })} style={CELL} />
          <input
            value={l.sku ?? ''}
            onChange={e => set(i, { sku: e.target.value })}
            placeholder="—"
            style={{ ...CELL, borderInlineStart: '1px solid var(--ds-row-line)' }}
          />
          <input
            value={l.quantity}
            inputMode="decimal"
            onChange={e => set(i, { quantity: e.target.value })}
            style={{ ...CELL, borderInlineStart: '1px solid var(--ds-row-line)' }}
          />
          {priceInput && (
          <input
            value={l.price}
            inputMode="decimal"
            placeholder="—"
            onChange={e => set(i, { price: e.target.value })}
            style={{ ...CELL, borderInlineStart: '1px solid var(--ds-row-line)', fontVariantNumeric: 'tabular-nums' }}
          />
          )}
          {!hidePrices && (
          <span
            style={{
              padding: '9px 11px', fontSize: '13px', color: 'var(--ds-text-2)',
              borderInlineStart: '1px solid var(--ds-row-line)', fontVariantNumeric: 'tabular-nums',
              background: 'var(--ds-th-bg)',
            }}
          >
            {rowTotal(l) !== null ? `₪${rowTotal(l)!.toLocaleString('he-IL')}` : '—'}
          </span>
          )}
          <button
            onClick={() => onChange(lines.filter((_, j) => j !== i))}
            title="מחיקת שורה"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-border)' }}
          ><Trash2 className="w-3.5 h-3.5" /></button>
        </div>
      ))}

      {footer}
    </div>
  )
}
