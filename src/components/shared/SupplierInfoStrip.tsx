import { User, Phone, Mail, Hash, Tag, MessageSquare, CreditCard } from 'lucide-react'
import { useHidePrices } from '../../lib/viewerRole'

// ── The supplier's details, in one compact strip ─────────────────────────────
//
// One component for the manager's supplier card AND the employee's, so the two
// cannot drift apart (the owner, 03.11: it is the same system). Empty fields
// drop out; the notes line appears only when there ARE notes.
//
// Two things left out on purpose (06.11): the payment terms for an employee —
// money terms are the owner's, the same as the amounts — and the internal row id
// for everyone, which is a database key, not something a person looks anything up by.

export function SupplierInfoStrip({ supplier }: {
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
}) {
  const hidePrices = useHidePrices()
  return (
    <div className="bg-white rounded-2xl shadow-sm border" style={{ borderColor: '#E2E4E9', padding: '14px 18px' }}>
      <div className="flex flex-wrap items-center" style={{ gap: '8px 26px' }}>
        {[
          { Icon: Hash,       label: 'ח.פ / ע.מ',  value: supplier.hp },
          { Icon: Tag,        label: 'קטגוריה',     value: supplier.category },
          { Icon: User,       label: 'איש קשר',     value: supplier.contact },
          { Icon: Phone,      label: 'טלפון',        value: supplier.phone },
          { Icon: Mail,       label: 'מייל',         value: supplier.email },
          { Icon: CreditCard, label: 'תנאי תשלום',  value: hidePrices ? null : supplier.paymentTerms },
        ].filter(f => (f.value ?? '').toString().trim()).map(({ Icon, label, value }) => (
          <span key={label} className="inline-flex items-center gap-2" style={{ minWidth: 0 }}>
            <Icon className="w-3.5 h-3.5 flex-shrink-0" style={{ color: '#9CA3AF' }} />
            <span style={{ fontSize: '12px', color: '#9CA3AF' }}>{label}</span>
            <span className="font-semibold truncate" style={{ fontSize: '14px', color: '#1F2937' }} title={String(value)}>
              {value}
            </span>
          </span>
        ))}
      </div>
      {/* Notes only when there ARE notes — an empty labelled row is pure noise. */}
      {supplier.notes?.trim() && (
        <div className="flex items-start gap-2 mt-3 pt-3" style={{ borderTop: '1px solid #F1F2F4' }}>
          <MessageSquare className="w-3.5 h-3.5 flex-shrink-0" style={{ color: '#9CA3AF', marginTop: '3px' }} />
          <span className="text-right" style={{ fontSize: '13px', color: '#4B5563', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
            {supplier.notes}
          </span>
        </div>
      )}
    </div>
  )
}
