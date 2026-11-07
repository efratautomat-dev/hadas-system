import { useEffect, useRef, useState } from 'react'
import { X, FileText } from 'lucide-react'
import { Button } from '../ui/Button'
import { supabase } from '../../lib/supabase'
import { PdfPreviewModal } from '../PdfPreviewModal'
import { useBackToClose } from '../../hooks/useBackToClose'
import { intakeShort } from '../../lib/intakeSource'
import NoteInvoiceCell from './NoteInvoiceCell'
import type { NoteMatching } from './useNoteMatching'
import type { Order } from '../../hooks/useOrders'
import type { DeliveryNote } from '../../data/mockData'

/**
 * One delivery note, over whatever screen opened it: what came, from which
 * order, and the invoice it points at. Opened from an order row, from the goods
 * list and from the delivery-notes page — the same window from all three.
 */
export default function DeliveryNotePopup(props: {
  noteId: string
  m: NoteMatching
  orders: Order[]
  onClose: () => void
  onOpenInvoice?: (invoiceId: string) => void
  onGoNotesPage?: () => void
}) {
  // Opened straight from a link (search, home, an invoice) the list may still be
  // loading: the body mounts only once the note is in hand, so its fields start
  // from the saved text rather than from an empty box she could save over it.
  const note = props.m.noteById.get(props.noteId)
  if (!note) return null
  const { noteId: _id, ...rest } = props
  void _id
  return <NotePopupBody key={note.id} note={note} {...rest} />
}

function NotePopupBody({ note, m, orders, onClose, onOpenInvoice, onGoNotesPage }: {
  note: DeliveryNote
  m: NoteMatching
  orders: Order[]
  onClose: () => void
  onOpenInvoice?: (invoiceId: string) => void
  onGoNotesPage?: () => void
}) {
  const [text, setText] = useState(note.notes ?? '')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(false)
  const [docView, setDocView] = useState<{ url: string; previewSrc?: string } | null>(null)
  useBackToClose(!!docView, () => setDocView(null))

  // The note is saved as she types (a pause) and when the window goes away by
  // ANY route — X, the backdrop, Back, opening the invoice. It used to be saved
  // only by the close button, so Back silently dropped what she had written.
  const savedRef = useRef(note.notes ?? '')
  const textRef = useRef(text)
  const flushRef = useRef<() => Promise<void>>(async () => {})
  useEffect(() => {
    flushRef.current = async () => {
      const t = textRef.current
      if (t === savedRef.current) return
      savedRef.current = t
      setSaving(true)
      try { await m.notesApi.saveNotes(note.id, t); setSavedAt(true) } finally { setSaving(false) }
    }
  })
  useEffect(() => {
    textRef.current = text
    const t = setTimeout(() => { void flushRef.current() }, 900)
    return () => clearTimeout(t)
  }, [text])
  useEffect(() => () => { void flushRef.current() }, [])

  const order = orders.find(o => o.deliveryNoteId === note.id && !o.customerName) ?? orders.find(o => o.deliveryNoteId === note.id)
  const lines = (note.lineItems ?? '').split('\n').map(l => l.trim()).filter(Boolean)
  // Notes that came by email are filed to Storage only, never to Drive — the
  // button keyed on the Drive link alone was missing for exactly those.
  const hasDoc = !!(note.driveFileLink || note.storageUrl)
  async function openDoc() {
    if (note.driveFileLink) { setDocView({ url: note.driveFileLink }); return }
    if (note.storageUrl) {
      const { data } = await supabase.storage.from('documents').createSignedUrl(note.storageUrl, 3600)
      if (data?.signedUrl) setDocView({ url: note.storageUrl, previewSrc: data.signedUrl })
    }
  }

  function close() {
    void flushRef.current()
    onClose()
  }

  return (
    <>
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" style={{ background: 'rgba(17,24,39,.45)' }} onClick={close}>
      <div className="bg-white rounded-2xl w-full p-5 flex flex-col gap-4" dir="rtl"
        style={{ maxWidth: 620, maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 16px 40px rgba(0,0,0,.2)' }}
        onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-extrabold">תעודת משלוח {note.noteNumber || ''}</h2>
            <div className="text-sm text-gray-500">{note.supplierName} · {note.date} · {intakeShort(note.intakeSource)}</div>
          </div>
          <button type="button" aria-label="סגירה" onClick={close}
            className="rounded-xl border flex items-center justify-center" style={{ width: 44, height: 44, borderColor: '#D1D5DB' }}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="rounded-xl p-3 text-sm" style={{ background: '#F9FAFB', border: '1px solid #EEF0F3' }}>
          {lines.length > 0
            ? <ul className="list-disc pr-5 space-y-0.5">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            : <span className="text-gray-400">לא נרשמו פריטים</span>}
          {hasDoc && (
            <button type="button" className="mt-2 inline-flex items-center gap-1 text-sm font-bold underline" style={{ color: 'var(--brand-primary)' }}
              onClick={() => void openDoc()}>
              <FileText size={14} />פתיחת המסמך
            </button>
          )}
        </div>

        <div className="grid gap-3" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,2fr)' }}>
          <div>
            <div className="text-xs text-gray-500 mb-1">הזמנה</div>
            <div className="font-bold text-sm">{order ? `${order.description || 'הזמנה'} · ${order.date}` : 'בלי הזמנה'}</div>
          </div>
          <div>
            <div className="text-xs text-gray-500 mb-1">חשבונית</div>
            <NoteInvoiceCell note={note} m={m} onOpenInvoice={onOpenInvoice} />
          </div>
        </div>

        <label className="flex flex-col gap-1 text-xs font-semibold text-gray-600">הערות
          <textarea rows={2} value={text} onChange={e => { setText(e.target.value); setSavedAt(false) }} onBlur={() => void flushRef.current()}
            placeholder="למשל: חסרים 2 גלילים"
            className="rounded-xl border px-3 py-2 text-sm" style={{ borderColor: '#D1D5DB' }} />
          <span className="font-normal text-gray-400" style={{ minHeight: 16 }}>{saving ? 'שומר…' : savedAt ? 'נשמר' : ''}</span>
        </label>

        <div className="flex gap-2 justify-between flex-wrap">
          {onGoNotesPage ? <Button variant="outline" onClick={onGoNotesPage}>לעמוד תעודות המשלוח</Button> : <span />}
          <Button onClick={close}>סגירה</Button>
        </div>
      </div>
    </div>
    {/* The preview is z-50 and this window z-70: a stacking context lifts it over. */}
    {docView && (
      <div style={{ position: 'relative', zIndex: 80 }}>
        <PdfPreviewModal url={docView.url} previewSrc={docView.previewSrc} onClose={() => setDocView(null)} />
      </div>
    )}
    </>
  )
}
