import { useState, useEffect, useRef } from 'react'
import ServerWarnings from '../ui/ServerWarnings'
import DataHealthBanner from '../ui/DataHealthBanner'
import UpdateBanner from '../UpdateBanner'
import { Camera, X, LogOut, Truck, ChevronRight, Plus, Search } from 'lucide-react'
import GlobalSearch, { type SearchTarget } from '../GlobalSearch'
import { useSearchHotkey } from '../../lib/searchHotkey'
import CaptureDocument from '../CaptureDocument'
import OrderForm from '../pipeline/OrderForm'
import { useOrders, upcomingOrders } from '../../hooks/useOrders'
import { useArrival } from '../../hooks/useArrival'
import ArrivalChoice from '../pipeline/ArrivalChoice'
import { ArrivalError } from '../pipeline/ArrivalError'
import DeliveryPage from '../pipeline/DeliveryPage'
import SupplierPicker from '../pipeline/SupplierPicker'
import { useIsWide } from '../../hooks/useIsWide'
import { useDeliveryLinks } from '../../hooks/useDeliveryLinks'
import { useDeliveryNotes } from '../../hooks/useDeliveryNotes'
import { pendingPairFor } from '../../lib/deliveryPairs'
import { useInvoices } from '../../hooks/useInvoices'
import { useSuppliers } from '../../hooks/useSuppliers'
import EmployeeSupplierView from './EmployeeSupplierView'
import EmployeeSupplierPicker from './EmployeeSupplierPicker'
import UpcomingOrders from './UpcomingOrders'

// Time-based greeting WITHOUT a name (managers' header says "בוקר טוב הדס";
// employees get the neutral form per spec).
function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour >= 5 && hour < 12) return 'בוקר טוב'
  if (hour >= 12 && hour < 17) return 'צהריים טובים'
  if (hour >= 17 && hour < 21) return 'ערב טוב'
  return 'לילה טוב'
}

const ACCENT = 'var(--brand-primary)'
const ACCENT_BG = 'var(--brand-active-bg)'

/** Where the employee is. `idx` counts history entries; `supplierAt` is the
 *  entry the current supplier was opened on. */
interface EmpNav {
  idx: number
  supplierId: string
  supplierAt: number
  tab: string
  openKey: string | null
  orderView?: 'open' | 'arrived'
  invoiceId: string | null
  noteId: string | null
  capture: boolean
}
const EMP_HOME: EmpNav = {
  idx: 0, supplierId: '', supplierAt: 0, tab: 'invoices', openKey: null,
  invoiceId: null, noteId: null, capture: false,
}

interface Props {
  userEmail: string
  onLogout: () => void | Promise<void>
}

export default function EmployeeDashboard({ userEmail, onLogout }: Props) {
  const { data: suppliers, loading: suppliersLoading } = useSuppliers()
  const { data: orders, loading: ordersLoading, markArrived, setCustomerStatus, create: createOrder } = useOrders()

  // The SAME panel the manager opens. The role difference is which props are
  // passed, not which component renders: no onDismantle here, and the amounts are
  // already NULL because the masking view decided that long before this screen.
  const { data: allNotes, link, unlink, candidates, reassignSupplier, resolvePair, create: createDelivery, goodsWithInvoice, saveNotes: saveNoteText, saveLineItems, reload: reloadNotes } = useDeliveryNotes()
  const { data: allInv } = useInvoices()
  // ── Where she is — ONE state, and every step of it in the browser history ──
  // (owner, 05.11 §40). Before, only a "section" was in history: the supplier,
  // the tab, the open invoice and the open delivery were not, so Back from an
  // open document left the app section instead of closing the document, and
  // "חזרה לחיפוש" stacked a new entry on every press.
  //   push    — a new place (a supplier, a document, the camera): Back returns.
  //   replace — the same place, another view of it (a tab): Back skips it.
  const [nav, setNav] = useState<EmpNav>(EMP_HOME)
  // The ref is written only where the state is (never during render), so a
  // push right after another sees the first one.
  const navRef = useRef(nav)
  const setNavBoth = (next: EmpNav) => { navRef.current = next; setNav(next) }
  const push = (patch: Partial<EmpNav>) => {
    const next: EmpNav = { ...navRef.current, ...patch, idx: navRef.current.idx + 1 }
    if (patch.supplierId && patch.supplierId !== navRef.current.supplierId) next.supplierAt = next.idx
    setNavBoth(next); history.pushState({ emp: next }, '')
  }
  const replace = (patch: Partial<EmpNav>) => {
    const next: EmpNav = { ...navRef.current, ...patch }
    setNavBoth(next); history.replaceState({ ...(history.state ?? {}), emp: next }, '')
  }
  const back = () => history.back()
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const next = (e.state?.emp as EmpNav | undefined) ?? EMP_HOME
      navRef.current = next
      setNav(next)
    }
    window.addEventListener('popstate', onPop)
    history.replaceState({ emp: EMP_HOME }, '')
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const openNoteId = nav.noteId
  const setOpenNoteId = (id: string | null) => { if (id) push({ noteId: id }); else back() }
  /** Open a supplier's card — optionally on a tab, with a row already open. */
  const openSupplier = (supplierId: string, at?: Partial<EmpNav>) =>
    push({ supplierId, tab: 'invoices', openKey: null, orderView: undefined, invoiceId: null, noteId: null, ...at })
  // The delivery page's two-pane threshold (1100) is NOT the board's (1024):
  // one asks "can a document and its details sit side by side", the other "is
  // there a spare column for the orders rail". Different questions, so different
  // numbers, and naming them apart keeps a later edit from collapsing them.
  const isDocWide = useIsWide()
  const { invoicesFor } = useDeliveryLinks()
  const [reassign, setReassign] = useState<string | null>(null)
  const openNote = allNotes.find(n => n.id === openNoteId)

  // DEMO (03.11): the upcoming supplier orders sit in the action row, folded by default.
  const [upcomingOpen, setUpcomingOpen] = useState(false)
  const scrollToCard = useRef(false)
  const supplierCardRef = useRef<HTMLDivElement | null>(null)
  // The 👍 on a supplier order (owner, 05.11 §20): marks it arrived AND opens
  // that order inside its supplier — orders tab, row open — the same from the
  // home list, from inside the card, and after answering "which delivery was it?"
  // (that answer used to land on the delivery page instead). The question and the
  // marking are one hook shared with the manager's card.
  const arrival = useArrival(markArrived, id => {
    const o = orders.find(x => x.id === id)
    const at = { tab: 'supplierOrders', openKey: `ord:${id}`, orderView: 'arrived' as const }
    if (o && o.supplierId !== navRef.current.supplierId) {
      // From the home list: the list folds away and the card takes the screen —
      // scrolled to the card itself, not the top of the page (on a phone the top
      // is the action row, and the card was a long scroll below it).
      setUpcomingOpen(false)
      scrollToCard.current = true
      openSupplier(o.supplierId, at)
    } else replace(at)
  })
  const likeArrived = (id: string) => arrival.arrive(id)
  const selectedSupplierId = nav.supplierId
  // After a 👍 from the home list: bring the opened card into view once it renders.
  useEffect(() => {
    if (!scrollToCard.current || !selectedSupplierId) return
    scrollToCard.current = false
    supplierCardRef.current?.scrollIntoView({ block: 'start' })
  }, [selectedSupplierId])
  const showCapture = nav.capture
  const setShowCapture = (open: boolean) => { if (open) push({ capture: true }); else back() }
  const [newCustomerOrder, setNewCustomerOrder] = useState(false)


  const selectedSupplier = suppliers.find(s => s.id === selectedSupplierId) ?? null
  // "חזרה לחיפוש" walks back to the entry before the supplier was opened,
  // instead of pushing a new one on top (which is what filled history before).
  const backToSearch = () => {
    const steps = navRef.current.idx - navRef.current.supplierAt + 1
    if (navRef.current.supplierId && steps > 0) history.go(-steps)
  }

  // ── Global search (05.11) — the same box the manager has, employee mode: no
  // payments, statements, returns or notes, and never a figure. A result lands on
  // its supplier; a delivery opens its page, as everywhere else on her screen.
  const [searchOpen, setSearchOpen] = useState(false)
  useSearchHotkey(() => setSearchOpen(true))
  const openSearchResult = (t: SearchTarget) => {
    if (t.kind === 'delivery') { setOpenNoteId(t.id); return }
    const supplierId = t.kind === 'supplier' ? t.id
      : t.kind === 'invoice' || t.kind === 'order' ? t.supplierId : ''
    if (!supplierId) return
    if (t.kind === 'invoice') openSupplier(supplierId, { invoiceId: t.id })
    else openSupplier(supplierId, t.kind === 'order'
      ? (t.isCustomer ? { tab: 'customerOrders' } : { tab: 'supplierOrders', openKey: `ord:${t.id}` })
      : undefined)
  }

  // The delivery opens as a PAGE for the employee too — same component, same
  // layout, fewer props. Comparing two documents needs the width whoever is doing
  // it, and handing her a cramped dialog for the job the manager gets a page for
  // is exactly the split that "identical but for permissions" forbids.
  //
  // Kept inside the shell: the header carries the logout and the role switcher,
  // and a page that drops them strands her.
  if (openNote) {
    return (
      <div className="min-h-screen touch-targets" style={{ background: 'var(--ds-bg)', direction: 'rtl' }}>
        <header
          className="sticky top-0 z-40 flex items-center"
          style={{ height: '60px', padding: '0 16px', background: ACCENT, color: 'white' }}
        >
          {/* A way out and the search, as on every other screen of hers (05.11). */}
          <button type="button" onClick={() => setOpenNoteId(null)}
            className="flex items-center gap-1 rounded-xl font-medium"
            style={{ minHeight: '44px', padding: '0 12px', background: 'rgba(255,255,255,0.18)', color: 'var(--ds-surface)', border: 'none', cursor: 'pointer', fontSize: '14px' }}>
            <ChevronRight className="w-4 h-4" />חזרה
          </button>
          <span className="font-semibold" style={{ fontSize: '16px', marginInlineStart: '12px' }}>תעודת משלוח</span>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={() => setSearchOpen(true)} aria-label="חיפוש" title="חיפוש"
            className="flex items-center justify-center rounded-xl"
            style={{ minHeight: '44px', minWidth: '44px', background: 'rgba(255,255,255,0.18)', color: 'var(--ds-surface)', border: 'none', cursor: 'pointer' }}>
            <Search className="w-4 h-4" />
          </button>
        </header>
        {searchOpen && (
          <GlobalSearch mode="employee" onClose={() => setSearchOpen(false)} onSelect={openSearchResult} />
        )}
        <main style={{ padding: '20px 16px', margin: '0 auto', maxWidth: '1420px' }}>
          <DataHealthBanner />
          <DeliveryPage
            note={openNote}
            stage={openNote.stage ?? 'awaiting_invoice'}
            order="none"
            linked={invoicesFor(openNote.id).map(id => allInv.find(i => i.id === id)).filter(Boolean) as typeof allInv}
            invoices={allInv}
            isWide={isDocWide}
            onBack={() => setOpenNoteId(null)}
            customerOrders={orders.filter(o => o.deliveryNoteId === openNote.id && !!o.customerName)}
            onSetCustomerStatus={setCustomerStatus}
            onLoadCandidates={candidates}
            onLink={async (id, invoiceId) => { await link(id, invoiceId); await reloadNotes() }}
            onUnlink={async (id, invoiceId) => { await unlink(id, invoiceId); await reloadNotes() }}
            onChangeSupplier={() => setReassign(openNote.id)}
            pendingPair={pendingPairFor(openNote, allNotes)}
            onResolvePair={async (arrivedId, action) => { await resolvePair(openNote.id, arrivedId, action) }}
            capturedBy={userEmail}
            onReload={reloadNotes}
            onGoodsWithInvoice={async () => { await goodsWithInvoice(openNote.id) }}
            onSaveNotes={async text => { await saveNoteText(openNote.id, text) }}
            onSaveLineItems={async text => { await saveLineItems(openNote.id, text) }}
            onRecordGoods={async d => {
              const res = await createDelivery(d)
              await reloadNotes()
              return res
            }}
          />
          {reassign && (
            <SupplierPicker
              current={openNote.supplierId ?? ''}
              suppliers={suppliers.map(s => ({ id: s.id, name: s.name, hp: (s as { hp?: string }).hp }))}
              onClose={() => setReassign(null)}
              onPick={async supplierId => { await reassignSupplier(reassign, supplierId); setReassign(null) }}
            />
          )}
        </main>
      </div>
    )
  }

  return (
    <div className="min-h-screen" style={{ background: 'var(--ds-bg)', direction: 'rtl' }}>
      {/* The shared tablet is the hardest one to reinstall by hand, so the update
          notice belongs here more than anywhere. No-op in the browser. */}
      <UpdateBanner />

      {/* ── Header (accent band, brand colors) ── */}
      <header
        className="sticky top-0 z-40 flex items-center justify-between"
        style={{
          height: '60px',
          padding: '0 16px',
          background: 'linear-gradient(90deg, var(--brand-primary-dark) 0%, var(--brand-primary) 100%)',
          boxShadow: '0 1px 10px rgba(140,23,51,0.25)',
        }}
      >
        {/* First child → RIGHT in RTL: greeting, no name */}
        <h2 className="font-semibold" style={{ fontSize: '17px', color: 'var(--ds-surface)' }}>
          {getGreeting()}
        </h2>

        {/* Last child → LEFT in RTL: search, then logout */}
        <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          aria-label="חיפוש"
          title="חיפוש"
          className="flex items-center justify-center gap-2 rounded-xl font-medium"
          style={{ minHeight: '44px', minWidth: '44px', padding: '0 12px', background: 'rgba(255,255,255,0.18)', color: 'var(--ds-surface)', border: 'none', cursor: 'pointer', fontSize: '14px' }}
        >
          <Search className="w-4 h-4" />
        </button>
        <button
          onClick={onLogout}
          className="flex items-center gap-2 rounded-xl font-medium transition-colors"
          style={{ height: '38px', padding: '0 14px', background: 'rgba(255,255,255,0.18)', color: 'var(--ds-surface)', border: 'none', cursor: 'pointer', fontSize: '14px' }}
          title="התנתקות" aria-label="התנתקות"
          onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.30)')}
          onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.18)')}
        >
          <LogOut className="w-4 h-4" />
          יציאה
        </button>
        </div>
      </header>
      {searchOpen && (
        <GlobalSearch mode="employee" onClose={() => setSearchOpen(false)} onSelect={openSearchResult} />
      )}

      {/* ── Content ──
          Two columns from 1024px up: the screen keeps its 1000px column on the
          RIGHT (first child in RTL) and the orders board takes the space that was
          empty to its LEFT. Below that width the board drops underneath rather
          than disappearing — on a phone there is no width to give it, and the
          same rule the supplier notes panel follows. */}
      <main
        style={{
          // 31.10: no orders board on the employee home, so one column.
          padding: '20px 16px', margin: '0 auto', maxWidth: '1100px',
          display: 'grid', gap: '20px', alignItems: 'start', gridTemplateColumns: '1fr',
        }}
      >
        <DataHealthBanner />
        <ServerWarnings />
        {/* Hidden outright rather than shrunk: a board with no width is not a
            smaller board, it is a column of clipped text. */}
        {/* ── On a tablet the board sits ON TOP of the screen, so it opens SHUT ──
            The owner: "אני רוצה שזה יהיה סגור בדיפולט, מקופל, כך שחיפוש ספק
            יופיע מיד כשנכנסים למסך הבית."
            She is right, and the reason is the layout: from 1024px up the board
            is a column beside the screen and costs nothing, but below that it
            stacks above — so the first thing on the tablet was two boards, and
            the thing she actually came to do, find a supplier, was under them.
            Wide keeps it open; narrow folds it behind a line that still says
            how many are waiting, because a triangle with no count is a control
            nobody opens. */}


        <div style={{ minWidth: 0 }}>
        {/* Prominent standalone capture button (below header, visual left in RTL) */}
        <div className="flex mb-5 gap-3 flex-wrap" style={{ justifyContent: 'flex-end' }}>
          {/* DEMO (31.10): the orders board left the home screen; the one thing
              from it she needs here — taking a customer's order on the phone —
              stays as a button, with the supplier picked from the list. */}
          <button
            type="button"
            aria-expanded={upcomingOpen}
            onClick={() => setUpcomingOpen(!upcomingOpen)}
            className="flex items-center gap-2 rounded-2xl font-bold"
            style={{ minHeight: '52px', padding: '0 18px', background: upcomingOpen ? ACCENT_BG : 'white', color: 'var(--ds-text)', border: '1.5px solid var(--ds-border)', fontSize: '15px', cursor: 'pointer', fontFamily: 'inherit' }}
          >
            <span aria-hidden style={{ fontSize: '13px', color: ACCENT, display: 'inline-block', transform: upcomingOpen ? 'rotate(-90deg)' : undefined, transition: 'transform .15s' }}>◀</span>
            <Truck className="w-5 h-5" style={{ color: ACCENT }} />
            הזמנות מספקים קרובות · {ordersLoading ? '…' : upcomingOrders(orders).length}
          </button>
          {!newCustomerOrder && (
            <button
              onClick={() => setNewCustomerOrder(true)}
              className="flex items-center gap-2 rounded-2xl font-bold"
              style={{ minHeight: '52px', padding: '0 22px', background: 'white', color: ACCENT, border: `1.5px solid ${ACCENT}`, fontSize: '15px', cursor: 'pointer', fontFamily: 'inherit' }}
            >
              <Plus className="w-5 h-5" />
              הזמנה ללקוחה
            </button>
          )}
          <button
            onClick={() => setShowCapture(true)}
            className="flex items-center gap-2 rounded-2xl font-bold text-white transition-all"
            style={{ minHeight: '52px', padding: '0 28px', background: ACCENT, fontSize: '16px', boxShadow: '0 4px 14px rgba(169,29,58,0.30)' }}
            onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--brand-primary-dark)')}
            onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = ACCENT)}
          >
            <Camera className="w-6 h-6" />
            צלמי מסמך
          </button>
        </div>

        {upcomingOpen && (
          <UpcomingOrders
            orders={orders}
            loading={ordersLoading}
            onLike={likeArrived}
            onOpenSupplier={id => { setUpcomingOpen(false); openSupplier(id) }}
          />
        )}

        {newCustomerOrder && (
          <div className="mb-5">
            <OrderForm
              inline
              customerOnly
              suppliers={suppliers.map(sp => ({ id: sp.id, name: sp.name, hp: (sp as { hp?: string }).hp }))}
              openOrders={orders
                .filter(o => !o.cancelledAt && o.status !== 'order_arrived')
                .map(o => ({
                  id: o.id, supplierId: o.supplierId, description: o.description,
                  date: o.date, expectedDate: o.expectedDate, customerName: o.customerName,
                  customerStatus: o.customerStatus,
                }))}
              onClose={() => setNewCustomerOrder(false)}
              onCreate={async d => { await createOrder(d); setNewCustomerOrder(false) }}
            />
          </div>
        )}

        <EmployeeSupplierPicker
          loading={suppliersLoading}
          suppliers={suppliers.map(s => ({ id: s.id, name: s.name, hp: (s as { hp?: string }).hp }))}
          invoices={allInv}
          deliveryNotes={allNotes}
          orders={orders}
          value={selectedSupplierId}
          onChange={v => { if (v) openSupplier(v); else if (nav.supplierId) backToSearch() }}
        />

        {/* Supplier search */}

        {/* Section cards — replaced by the supplier card's own tabs in demo. */}

        {/* Scoped supplier view, or empty hint */}
        {selectedSupplier ? (
          <div className="space-y-4" ref={supplierCardRef} style={{ scrollMarginTop: 72 }}>
            <button
              onClick={backToSearch}
              className="flex items-center gap-1.5 font-medium transition-colors"
              style={{ background: 'white', border: '1.5px solid var(--ds-border)', borderRadius: '12px', padding: '10px 16px', fontSize: '14px', color: 'var(--ds-text-2)', cursor: 'pointer' }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'var(--ds-th-bg)')}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
            >
              <ChevronRight className="w-4 h-4" />
              חזרה לחיפוש
            </button>
            <EmployeeSupplierView
              supplier={selectedSupplier}
              tab={nav.tab}
              onTab={t => replace({ tab: t, openKey: null, orderView: undefined })}
              openKey={nav.openKey}
              orderView={nav.orderView}
              invoiceId={nav.invoiceId}
              onOpenInvoice={id => push({ invoiceId: id })}
              onCloseInvoice={back}
            onOpenPipeline={setOpenNoteId}
            userEmail={userEmail}
            onArriveOrder={id => likeArrived(id)}
            />
          </div>
        ) : null}
        </div>
      </main>

      {/* ── Capture overlay (reuses the existing CaptureDocument flow) ── */}
      {showCapture && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center"
          style={{ background: 'rgba(0,0,0,0.45)', overflowY: 'auto', padding: '24px 12px' }}
          onClick={(e) => { if (e.target === e.currentTarget) setShowCapture(false) }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full" style={{ maxWidth: '600px', direction: 'rtl' }}>
            <div className="flex items-center justify-between px-5 py-3 border-b" style={{ borderColor: 'var(--ds-border)' }}>
              <button
                onClick={() => setShowCapture(false)}
                className="text-gray-400 hover:text-gray-600 transition-colors"
                style={{ background: 'none', border: 'none', cursor: 'pointer' }}
                title="סגירה"
              >
                <X className="w-5 h-5" />
              </button>
              <span className="font-bold text-gray-700">צילום מסמך</span>
            </div>
            <div className="p-5">
              {/* "המסמך כבר קיים" leads on, as on the manager's screen. The camera
                  entry is REPLACED by the record, so Back from it returns home. */}
              <CaptureDocument
                capturedBy={userEmail}
                employee
                onOpenDelivery={id => replace({ capture: false, noteId: id })}
                onOpenInvoice={id => {
                  const inv = allInv.find(i => i.id === id)
                  if (!inv?.supplierId) return
                  replace({ capture: false, supplierId: inv.supplierId, supplierAt: navRef.current.idx,
                    tab: 'invoices', openKey: null, orderView: undefined, invoiceId: id, noteId: null })
                }}
              />
            </div>
          </div>
        </div>
      )}


      {!arrival.pending && <ArrivalError message={arrival.error} onClose={arrival.clearError} />}
      {arrival.pending && (
        <ArrivalChoice
          supplierName={orders.find(o => o.id === arrival.pending!.orderId)?.supplierName ?? ''}
          candidates={arrival.pending.candidates}
          error={arrival.error}
          onClose={arrival.dismiss}
          onPick={arrival.pick}
          onNew={arrival.fresh}
        />
      )}
    </div>
  )
}
