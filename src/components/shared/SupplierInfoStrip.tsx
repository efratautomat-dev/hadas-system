import { User, Phone, Mail, Hash, Tag, MessageSquare, CreditCard, Pencil } from 'lucide-react'
import { useHidePrices } from '../../lib/viewerRole'
import { STATUS } from '../../theme/status'

// ── The supplier's details, in one compact strip ─────────────────────────────
//
// One component for the manager's supplier card AND the employee's, so the two
// cannot drift apart (the owner, 03.11: it is the same system). Empty fields
// drop out; the notes line appears only when there ARE notes.
//
// Two things left out on purpose (06.11): the payment terms for an employee —
// money terms are the owner's, the same as the amounts — and the internal row id
// for everyone, which is a database key, not something a person looks anything up by.
//
// MISSING DETAILS (owner, 28.11.2026). The details a supplier card must carry —
// the ones the "ספק חדש – חסר פרטים" alert asks for (ח.פ, category, contact,
// phone, email) — no longer drop out when empty: each one stays, framed in a
// dashed amber outline with "חסר", until it is filled. With `onFill` (the
// manager, who can edit the card) the frame is a button that opens the edit
// form, and a "השלמת פרטים" button sits at the end of the strip. Without it (the
// employee) the frame is the same, as information only — and she only ever sees
// fields she is allowed to see: payment terms are not in the required set.
const REQUIRED = new Set(['hp', 'category', 'contact', 'phone', 'email'])

export function SupplierInfoStrip({ supplier, onFill }: {
  supplier: {
    id: string
    hp?: string | null
    category?: string | null
    contact?: string | null
    phone?: string | null
    email?: string | null
    paymentTerms?: string | null
    notes?: string | null
  }
  /** Opens the supplier's edit form. Manager only — the employee cannot edit a supplier. */
  onFill?: () => void
}) {
  const hidePrices = useHidePrices()
  const fields = [
    { key: 'hp',       Icon: Hash,       label: 'ח.פ / ע.מ',  value: supplier.hp },
    { key: 'category', Icon: Tag,        label: 'קטגוריה',     value: supplier.category },
    { key: 'contact',  Icon: User,       label: 'איש קשר',     value: supplier.contact },
    { key: 'phone',    Icon: Phone,      label: 'טלפון',        value: supplier.phone },
    { key: 'email',    Icon: Mail,       label: 'מייל',         value: supplier.email },
    { key: 'terms',    Icon: CreditCard, label: 'תנאי תשלום',  value: hidePrices ? null : supplier.paymentTerms },
  ]
  const filled  = (v: unknown) => !!(v ?? '').toString().trim()
  const missing = fields.filter(f => REQUIRED.has(f.key) && !filled(f.value))
  const amber   = STATUS.orange
  return (
    <div className="bg-white rounded-2xl shadow-sm border" style={{ borderColor: 'var(--ds-border)', padding: '14px 18px' }}>
      <div className="flex flex-wrap items-center" style={{ gap: '8px 26px' }}>
        {missing.map(({ Icon, label }) => {
          const style: React.CSSProperties = {
            border: `1.5px dashed ${amber.fg}`, background: amber.bg, color: amber.fg,
            borderRadius: '10px', padding: '4px 10px', minHeight: '32px', fontSize: '13px', fontWeight: 600,
          }
          const body = (
            <>
              <Icon className="w-3.5 h-3.5 flex-shrink-0" />
              <span>{label}</span>
              <span style={{ fontWeight: 800 }}>חסר</span>
            </>
          )
          return onFill
            ? <button key={label} type="button" onClick={onFill} className="inline-flex items-center gap-2" style={{ ...style, cursor: 'pointer' }} title="לחצי כדי להשלים">{body}</button>
            : <span key={label} className="inline-flex items-center gap-2" style={style}>{body}</span>
        })}
        {fields.filter(f => filled(f.value)).map(({ Icon, label, value }) => (
          <span key={label} className="inline-flex items-center gap-2" style={{ minWidth: 0 }}>
            <Icon className="w-3.5 h-3.5 flex-shrink-0" style={{ color: 'var(--ds-muted)' }} />
            <span style={{ fontSize: '12px', color: 'var(--ds-muted)' }}>{label}</span>
            <span className="font-semibold truncate" style={{ fontSize: '14px', color: 'var(--ds-text)' }} title={String(value)}>
              {value}
            </span>
          </span>
        ))}
        {onFill && missing.length > 0 && (
          <button
            type="button"
            onClick={onFill}
            className="inline-flex items-center gap-1.5 rounded-xl font-bold"
            style={{ background: amber.fg, color: 'white', border: 'none', padding: '0 14px', minHeight: '36px', fontSize: '13px', cursor: 'pointer' }}
          >
            <Pencil className="w-3.5 h-3.5" />
            השלמת פרטים
          </button>
        )}
      </div>
      {/* Notes only when there ARE notes — an empty labelled row is pure noise. */}
      {supplier.notes?.trim() && (
        <div className="flex items-start gap-2 mt-3 pt-3" style={{ borderTop: '1px solid var(--ds-row-line)' }}>
          <MessageSquare className="w-3.5 h-3.5 flex-shrink-0" style={{ color: 'var(--ds-muted)', marginTop: '3px' }} />
          <span className="text-right" style={{ fontSize: '13px', color: 'var(--ds-text-2)', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
            {supplier.notes}
          </span>
        </div>
      )}
    </div>
  )
}
