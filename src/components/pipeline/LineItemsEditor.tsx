import { Plus, Trash2 } from 'lucide-react'
import { newLine, rowTotal, lineAmounts, type Line } from '../../lib/lineItems'
import { vatPercentFor } from '../../lib/vat'
import { useHidePrices } from '../../lib/viewerRole'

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

  return (
    <div className="border" style={{ borderColor: '#E2E4E9' }}>
      <div
        className="grid"
        style={{ gridTemplateColumns: cols, background: '#F8F8FA', borderBottom: '1px solid #E2E4E9', fontSize: '11.5px', fontWeight: 800, color: '#6B6E73' }}
      >
        <span style={{ padding: '7px 11px' }}>פריט</span>
        {/* Optional, and said so: most deliveries carry no model number, and a
            column that looks required is a column people put a dash in. */}
        <span style={{ padding: '7px 11px' }}>דגם / מק״ט<span style={{ fontWeight: 600, color: '#9CA3AF' }}> (לא חובה)</span></span>
        <span style={{ padding: '7px 11px' }}>כמות</span>
        {/* Said on the header, because it decides what the total means. The
            supplier's own note prints the price this way and the owner asked for
            the same: the column is pre-VAT and the total adds it. */}
        {priceInput && <span style={{ padding: '7px 11px' }}>מחיר ליחידה<span style={{ fontWeight: 600, color: '#9CA3AF' }}> (לפני מע"מ)</span></span>}
        {/* Computed, never typed. Showing it makes the arithmetic visible, which
            is how a wrong unit price gets noticed on the line rather than in a
            grand total nobody can take apart. */}
        {!hidePrices && <span style={{ padding: '7px 11px', color: '#9CA3AF' }}>סה"כ</span>}
        <span />
      </div>

      {lines.map((l, i) => (
        <div
          key={l.key}
          className="grid items-center"
          style={{
            gridTemplateColumns: cols,
            borderBottom: '1px solid #F3F4F6',
            background: l.uncertain ? '#FFFBEB' : undefined,
          }}
        >
          <input value={l.item} onChange={e => set(i, { item: e.target.value })} style={CELL} />
          <input
            value={l.sku ?? ''}
            onChange={e => set(i, { sku: e.target.value })}
            placeholder="—"
            style={{ ...CELL, borderInlineStart: '1px solid #F3F4F6' }}
          />
          <input
            value={l.quantity}
            inputMode="decimal"
            onChange={e => set(i, { quantity: e.target.value })}
            style={{ ...CELL, borderInlineStart: '1px solid #F3F4F6' }}
          />
          {priceInput && (
          <input
            value={l.price}
            inputMode="decimal"
            placeholder="—"
            onChange={e => set(i, { price: e.target.value })}
            style={{ ...CELL, borderInlineStart: '1px solid #F3F4F6', fontVariantNumeric: 'tabular-nums' }}
          />
          )}
          {!hidePrices && (
          <span
            style={{
              padding: '9px 11px', fontSize: '13px', color: '#6B6E73',
              borderInlineStart: '1px solid #F3F4F6', fontVariantNumeric: 'tabular-nums',
              background: '#FAFAFC',
            }}
          >
            {rowTotal(l) !== null ? `₪${rowTotal(l)!.toLocaleString('he-IL')}` : '—'}
          </span>
          )}
          <button
            onClick={() => onChange(lines.filter((_, j) => j !== i))}
            title="מחיקת שורה"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#C9C7CC' }}
          ><Trash2 className="w-3.5 h-3.5" /></button>
        </div>
      ))}

      {amounts && (
        <div style={{ borderTop: '1px solid #E2E4E9', background: '#FAFAFC', padding: '8px 11px' }}>
          {/* All three, and in this order: the column she filled, what the state
              adds, and what the delivery is actually worth. A single number
              labelled "total" is the ambiguity this whole change is about. */}
          <div className="flex items-center justify-between" style={{ fontSize: '12.5px', color: '#6B6E73' }}>
            <span>סה"כ לפני מע"מ</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>₪{amounts.net.toLocaleString('he-IL')}</span>
          </div>
          <div className="flex items-center justify-between" style={{ fontSize: '12.5px', color: '#6B6E73', marginTop: '2px' }}>
            <span>מע"מ {vatPercentFor(isoDate)}%</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>₪{amounts.vat.toLocaleString('he-IL')}</span>
          </div>
          <div
            className="flex items-center justify-between"
            style={{ fontSize: '13px', fontWeight: 800, marginTop: '4px', paddingTop: '4px', borderTop: '1px solid #E9E9EE' }}
          >
            <span>סה"כ כולל מע"מ</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>₪{amounts.gross.toLocaleString('he-IL')}</span>
          </div>
        </div>
      )}

      <button
        onClick={() => onChange([...lines, newLine()])}
        className="inline-flex items-center gap-1.5"
        style={{ background: 'transparent', border: 'none', color: 'var(--brand-primary)', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer', padding: '9px 11px' }}
      ><Plus className="w-3.5 h-3.5" />הוספת שורה</button>
    </div>
  )
}
