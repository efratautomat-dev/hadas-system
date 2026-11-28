import { useCallback, useState } from 'react'
import DeliveryPage from '../pipeline/DeliveryPage'
import SupplierPicker from '../pipeline/SupplierPicker'
import { useIsWide } from '../../hooks/useIsWide'
import { useSuppliers } from '../../hooks/useSuppliers'
import { useOrders } from '../../hooks/useOrders'
import { pendingPairFor } from '../../lib/deliveryPairs'
import type { NoteMatching } from './useNoteMatching'
import type { DeliveryNote } from '../../data/mockData'

// ── The manager's delivery note, as a PAGE (IN-10, 28.11) ────────────────────
//
// "אצל המנהלת זה נפתח בפופאפ ולא במסך כמו החשבונית — בצד ימין מסמך ובצד שמאל
// פענוח, כמו אצל העובדות." The employee had the full page (DeliveryPage) and
// the manager a dialog over the list. Same component now, the manager's props:
// figures shown (useHidePrices is false for her), the pipeline can be taken
// apart, and an invoice opens on its own screen.
export default function ManagerDeliveryPage({ note, m, onBack, onOpenInvoice, capturedBy }: {
  note: DeliveryNote
  m: NoteMatching
  onBack: () => void
  onOpenInvoice?: (invoiceId: string) => void
  capturedBy?: string
}) {
  const isWide = useIsWide()
  const { data: suppliers } = useSuppliers()
  const { data: orders, setCustomerStatus } = useOrders()
  const [reassign, setReassign] = useState(false)
  const api = m.notesApi
  const linked = m.links
    .filter(l => l.deliveryNoteId === note.id)
    .map(l => m.invById.get(l.invoiceId))
    .filter((i): i is NonNullable<typeof i> => !!i)
  // A stable loader: DeliveryPage re-asks for candidates whenever it changes, and
  // the hook hands out a new function on every render. Reading the server needs
  // nothing from the render it was created in.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const loadCandidates = useCallback((id: string) => api.candidates(id), [])

  return (
    <>
      <DeliveryPage
        note={note}
        stage={note.stage ?? 'awaiting_invoice'}
        linked={linked}
        invoices={m.invoices}
        isWide={isWide}
        onBack={onBack}
        onLoadCandidates={loadCandidates}
        onLink={async (id, invoiceId) => { await api.link(id, invoiceId); await api.reload() }}
        onUnlink={async (id, invoiceId) => { await api.unlink(id, invoiceId); await api.reload() }}
        onChangeSupplier={() => setReassign(true)}
        onDismantle={async () => { await api.dismantle(note.id); await api.reload() }}
        onOpenInvoice={onOpenInvoice}
        customerOrders={orders.filter(o => o.deliveryNoteId === note.id && !!o.customerName)}
        onSetCustomerStatus={setCustomerStatus}
        pendingPair={pendingPairFor(note, m.notes)}
        onResolvePair={async (arrivedId, action) => { await api.resolvePair(note.id, arrivedId, action) }}
        capturedBy={capturedBy}
        onReload={api.reload}
        onGoodsWithInvoice={async () => { await api.goodsWithInvoice(note.id) }}
        onSaveNotes={async text => { await api.saveNotes(note.id, text) }}
        onSaveLineItems={async text => { await api.saveLineItems(note.id, text) }}
        onRecordGoods={async d => {
          const res = await api.create(d)
          await api.reload()
          return res
        }}
      />
      {reassign && (
        <SupplierPicker
          current={note.supplierId ?? ''}
          suppliers={suppliers.map(s => ({ id: s.id, name: s.name, hp: (s as { hp?: string }).hp }))}
          onClose={() => setReassign(false)}
          onPick={async supplierId => { await api.reassignSupplier(note.id, supplierId); setReassign(false) }}
        />
      )}
    </>
  )
}
