import { useState, useEffect } from 'react'
import UpdateBanner from '../UpdateBanner'
import { Camera, X, LogOut, Search, FileText, Truck, RotateCcw, ChevronRight, ChevronDown, Plus } from 'lucide-react'
import { SearchableSelect } from '../SearchableSelect'
import CaptureDocument from '../CaptureDocument'
import OrdersRail from '../pipeline/OrdersRail'
import CustomerOrdersBook from '../pipeline/CustomerOrdersBook'
import OrderForm from '../pipeline/OrderForm'
import { FilterTabs } from '../ui/FilterTabs'
import { useOrders, upcomingOrders, type ArrivalCandidate } from '../../hooks/useOrders'
import ArrivalChoice from '../pipeline/ArrivalChoice'
import DeliveryPage from '../pipeline/DeliveryPage'
import SupplierPicker from '../pipeline/SupplierPicker'
import { useIsWide } from '../../hooks/useIsWide'
import { useDeliveryLinks } from '../../hooks/useDeliveryLinks'
import { useDeliveryNotes } from '../../hooks/useDeliveryNotes'
import { supplierAttention, ATTENTION_COLOR } from '../../lib/supplierAttention'
import { pendingPairCount, pendingPairFor } from '../../lib/deliveryPairs'
import { useInvoices } from '../../hooks/useInvoices'
import { useSuppliers } from '../../hooks/useSuppliers'
import { tierAllows } from '../../lib/tiers'
import EmployeeSupplierView, { type EmployeeSection } from './EmployeeSupplierView'
import EmployeeSupplierPicker from './EmployeeSupplierPicker'
import UpcomingOrders from './UpcomingOrders'
import { DEMO_MODE } from '../../lib/demo'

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

interface Props {
  userEmail: string
  onLogout: () => void | Promise<void>
}

// The three sections an employee can drill into. Order matches the cards below.
const SECTION_CARDS: { key: EmployeeSection; label: string; Icon: typeof FileText }[] = [
  { key: 'invoices',   label: 'חשבוניות',     Icon: FileText },
  { key: 'deliveries', label: 'הזמנות וסחורה', Icon: Truck },
  { key: 'returns',    label: 'חזרות',        Icon: RotateCcw },
]

export default function EmployeeDashboard({ userEmail, onLogout }: Props) {
  const { data: suppliers } = useSuppliers()
  const { data: orders, markArrived, setCustomerStatus, cancel: cancelOrder, uncancel: uncancelOrder, create: createOrder } = useOrders()
  // Cards ⇄ notebook. Two ways of reading the same orders: the board is what
  // you glance at mid-task, the notebook is what you search when a customer
  // calls. Neither replaces the other, so it is a tab and not a setting.
  const [board, setBoard] = useState<'cards' | 'book'>('cards')
  // A document open below means the rail gives up its column.
  const [fullPage, setFullPage] = useState(false)
  // The employee hits this more often than the manager does: the note is almost
  // always already in the inbox by the time the goods reach the counter.
  const [arrival, setArrival] = useState<
    { orderId: string; partial: boolean; candidates: ArrivalCandidate[] } | null
  >(null)

  // The SAME panel the manager opens. The role difference is which props are
  // passed, not which component renders: no onDismantle here, and the amounts are
  // already NULL because the masking view decided that long before this screen.
  const { data: allNotes, link, unlink, candidates, reassignSupplier, resolvePair, create: createDelivery, goodsWithInvoice, saveNotes: saveNoteText, saveLineItems, reload: reloadNotes } = useDeliveryNotes()
  const { data: allInv, ledgerApprove } = useInvoices()
  const [openNoteId, setOpenNoteId] = useState<string | null>(null)
  // The delivery page's two-pane threshold (1100) is NOT the board's (1024):
  // one asks "can a document and its details sit side by side", the other "is
  // there a spare column for the orders rail". Different questions, so different
  // numbers, and naming them apart keeps a later edit from collapsing them.
  const isDocWide = useIsWide()
  const { invoicesFor } = useDeliveryLinks()
  const [reassign, setReassign] = useState<string | null>(null)
  const openNote = allNotes.find(n => n.id === openNoteId)

  const arrive = async (id: string, partial: boolean, choice?: { adopt?: string; forceNew?: boolean }) => {
    const res = await markArrived(id, partial, choice)
    if (res.needsChoice) { setArrival({ orderId: id, partial, candidates: res.candidates ?? [] }); return }
    setArrival(null)
    // Same as the manager's board: arrival opens the chain rather than leaving the
    // employee to go looking for what the order became.
    if (res.deliveryNoteId) { await reloadNotes(); setOpenNoteId(res.deliveryNoteId) }
  }
  // DEMO (03.11): the 👍 on an upcoming order — mark it arrived and let it leave
  // the list, without opening the delivery page over what she was doing. Only a
  // supplier with deliveries already waiting stops to ask which one it was.
  const likeArrived = async (id: string) => {
    const res = await markArrived(id, false)
    if (res.needsChoice) setArrival({ orderId: id, partial: false, candidates: res.candidates ?? [] })
  }
  const [selectedSupplierId, setSelectedSupplierId] = useState('')
  const [activeSection, setActiveSection] = useState<EmployeeSection>('invoices')
  const [showCapture, setShowCapture] = useState(false)
  const [newCustomerOrder, setNewCustomerOrder] = useState(false)
  // DEMO (03.11): the upcoming supplier orders sit in the action row, folded by default.
  const [upcomingOpen, setUpcomingOpen] = useState(false)
  // Folded on a tablet, remembered for the visit: a board she opened once should
  // not close itself behind her back on the next screen.
  const [boardOpen, setBoardOpen] = useState(
    () => { try { return sessionStorage.getItem('empBoardOpen') === '1' } catch { return false } },
  )
  useEffect(() => {
    try { sessionStorage.setItem('empBoardOpen', boardOpen ? '1' : '0') } catch { /* private mode */ }
  }, [boardOpen])
  // The board only gets its own column when there is width to give it.
  const [isWide, setIsWide] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 1024,
  )
  useEffect(() => {
    const h = () => setIsWide(window.innerWidth >= 1024)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])

  // Arrived orders leave the board — it shows what is still on its way.
  // Crossed-out entries leave every board and every count. They live in exactly
  // one place — the notebook's "לא רלוונטיות" filter — which is the difference
  // between a notebook and a list nobody trusts.
  const openOrders = orders.filter(o => o.status !== 'order_arrived' && !o.cancelledAt)

  // Browser back/forward across employee sections (flat set, no stack).
  const go = (section: EmployeeSection) => { setActiveSection(section); history.pushState({ section }, '') }
  useEffect(() => {
    const onPop = (e: PopStateEvent) => setActiveSection((e.state?.section as EmployeeSection) ?? 'invoices')
    window.addEventListener('popstate', onPop)
    history.replaceState({ section: 'invoices' }, '')
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const selectedSupplier = suppliers.find(s => s.id === selectedSupplierId) ?? null

  // The delivery opens as a PAGE for the employee too — same component, same
  // layout, fewer props. Comparing two documents needs the width whoever is doing
  // it, and handing her a cramped dialog for the job the manager gets a page for
  // is exactly the split that "identical but for permissions" forbids.
  //
  // Kept inside the shell: the header carries the logout and the role switcher,
  // and a page that drops them strands her.
  if (openNote) {
    return (
      <div className="min-h-screen" style={{ background: '#F8F8FA', direction: 'rtl' }}>
        <header
          className="sticky top-0 z-40 flex items-center"
          style={{ height: '60px', padding: '0 16px', background: ACCENT, color: 'white' }}
        >
          <span className="font-semibold" style={{ fontSize: '16px' }}>הזמנות וסחורה</span>
        </header>
        <main style={{ padding: '20px 16px', margin: '0 auto', maxWidth: '1420px' }}>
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
            onApprove={async invoiceId => { const n = await ledgerApprove(invoiceId); await reloadNotes(); return n }}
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
    <div className="min-h-screen" style={{ background: '#F8F8FA', direction: 'rtl' }}>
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
        <h2 className="font-semibold" style={{ fontSize: '17px', color: '#FFFFFF' }}>
          {getGreeting()}
        </h2>

        {/* Last child → LEFT in RTL: logout */}
        <button
          onClick={onLogout}
          className="flex items-center gap-2 rounded-xl font-medium transition-colors"
          style={{ height: '38px', padding: '0 14px', background: 'rgba(255,255,255,0.18)', color: '#FFFFFF', border: 'none', cursor: 'pointer', fontSize: '14px' }}
          title="התנתקות"
          onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.30)')}
          onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'rgba(255,255,255,0.18)')}
        >
          <LogOut className="w-4 h-4" />
          יציאה
        </button>
      </header>

      {/* ── Content ──
          Two columns from 1024px up: the screen keeps its 1000px column on the
          RIGHT (first child in RTL) and the orders board takes the space that was
          empty to its LEFT. Below that width the board drops underneath rather
          than disappearing — on a phone there is no width to give it, and the
          same rule the supplier notes panel follows. */}
      <main
        style={{
          padding: '20px 16px', margin: '0 auto', maxWidth: '1420px',
          display: 'grid', gap: '20px', alignItems: 'start',
          // RTL: the FIRST track is the right-hand one. The screen keeps its own
          // column there; the board takes the narrow track on the left.
          gridTemplateColumns: !DEMO_MODE && isWide && !fullPage ? 'minmax(0, 1000px) minmax(0, 320px)' : '1fr',
          // DEMO (31.10): no orders board on the employee home, so one column.
          ...(DEMO_MODE ? { maxWidth: '1100px' } : {}),
        }}
      >
        {/* LEFT in RTL — declared last so the reading order stays screen-first. */}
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
        {!DEMO_MODE && !fullPage && !isWide && !boardOpen && (
          <button
            onClick={() => setBoardOpen(true)}
            className="bg-white border flex items-center gap-2 w-full text-right"
            style={{ order: 1, borderColor: '#EEEEF2', padding: '11px 14px', cursor: 'pointer', font: 'inherit' }}
          >
            <ChevronDown className="w-4 h-4" style={{ color: ACCENT, flex: 'none' }} />
            <span style={{ fontSize: '13.5px', fontWeight: 700, color: '#1F2125' }}>הזמנות ומחברת לקוחות</span>
            <span style={{ fontSize: '12px', color: '#9CA3AF' }}>
              {openOrders.length} בדרך · {orders.filter(o => o.customerName && o.customerStatus !== 'customer_delivered' && !o.cancelledAt).length} ללקוחות
            </span>
          </button>
        )}

        {!DEMO_MODE && !fullPage && (isWide || boardOpen) && (
        <div style={{ order: isWide ? 2 : 1 }}>
          {!isWide && (
            <button
              onClick={() => setBoardOpen(false)}
              className="inline-flex items-center gap-1"
              style={{
                background: 'none', border: 'none', cursor: 'pointer', color: '#9CA3AF',
                fontSize: '12px', fontWeight: 600, fontFamily: 'inherit', padding: '0 2px 8px',
              }}
            ><ChevronDown className="w-3.5 h-3.5" style={{ transform: 'rotate(180deg)' }} />סגירה</button>
          )}
          <FilterTabs
            tabs={[
              { key: 'cards' as const, label: 'הזמנות בדרך', count: openOrders.length },
              // Delivered orders are gone from her board, so counting them here
              // would advertise lines she cannot see.
              { key: 'book'  as const, label: 'מחברת לקוחות', count: orders.filter(o => o.customerName && o.customerStatus !== 'customer_delivered' && !o.cancelledAt).length },
            ]}
            value={board}
            onChange={setBoard}
            style={{ marginBottom: '12px' }}
          />
          {board === 'cards' ? (
            <OrdersRail
              orders={openOrders}
              onArrived={id => arrive(id, false)}
              onArrivedPartial={id => arrive(id, true)}
              onCancel={cancelOrder}
            />
          ) : (
            <>
              {/* ── הזמנה חדשה, מתוך המחברת ──────────────────────────────────
                  The owner: "במחברת לקוחות אפשרות הזמנה חדשה ובחירת ספק מהרשימה
                  כדי להקל על חוויית המשתמש." Until now a customer order could be
                  opened only from INSIDE a supplier's card — which is the right
                  place when you are already there, and the wrong one when the
                  customer is on the phone and the notebook is what is open. The
                  supplier is then a field like any other, picked from the list.
                  Same form either way: `customerOnly`, so the customer's name
                  stays required — an order for nobody is a restock, and it
                  belongs on the other tab. */}
              {newCustomerOrder ? (
                <div style={{ marginBottom: '12px' }}>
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
              ) : (
                <button
                  onClick={() => setNewCustomerOrder(true)}
                  className="w-full flex items-center justify-center gap-1.5 font-bold"
                  style={{
                    background: 'white', color: ACCENT, border: `1px solid ${ACCENT}`,
                    padding: '9px', fontSize: '13px', cursor: 'pointer',
                    marginBottom: '12px', fontFamily: 'inherit',
                  }}
                ><Plus className="w-4 h-4" />הזמנה חדשה ללקוחה</button>
              )}
              <CustomerOrdersBook
                orders={orders}
                onOpen={setOpenNoteId}
                onSetStatus={setCustomerStatus}
                onCancel={cancelOrder}
                onUncancel={uncancelOrder}
                delivered="hide"
              />
            </>
          )}
        </div>
        )}

        <div style={{ order: isWide ? 1 : 2, minWidth: 0 }}>
        {/* Prominent standalone capture button (below header, visual left in RTL) */}
        <div className="flex mb-5 gap-3 flex-wrap" style={{ justifyContent: 'flex-end' }}>
          {/* DEMO (31.10): the orders board left the home screen; the one thing
              from it she needs here — taking a customer's order on the phone —
              stays as a button, with the supplier picked from the list. */}
          {DEMO_MODE && (
            <button
              type="button"
              aria-expanded={upcomingOpen}
              onClick={() => setUpcomingOpen(!upcomingOpen)}
              className="flex items-center gap-2 rounded-2xl font-bold"
              style={{ minHeight: '52px', padding: '0 18px', background: upcomingOpen ? ACCENT_BG : 'white', color: '#374151', border: '1.5px solid #DEDFE5', fontSize: '15px', cursor: 'pointer', fontFamily: 'inherit' }}
            >
              <span aria-hidden style={{ fontSize: '11px', color: ACCENT, display: 'inline-block', transform: upcomingOpen ? 'rotate(-90deg)' : undefined, transition: 'transform .15s' }}>◀</span>
              <Truck className="w-5 h-5" style={{ color: ACCENT }} />
              הזמנות מספקים קרובות · {upcomingOrders(orders).length}
            </button>
          )}
          {DEMO_MODE && !newCustomerOrder && (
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

        {DEMO_MODE && upcomingOpen && (
          <UpcomingOrders
            orders={orders}
            onLike={likeArrived}
            onOpenSupplier={id => { setSelectedSupplierId(id); setUpcomingOpen(false); go('invoices') }}
          />
        )}

        {DEMO_MODE && newCustomerOrder && (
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

        {DEMO_MODE && (
          <EmployeeSupplierPicker
            suppliers={suppliers.map(s => ({ id: s.id, name: s.name, hp: (s as { hp?: string }).hp }))}
            invoices={allInv}
            deliveryNotes={allNotes}
            orders={orders}
            value={selectedSupplierId}
            onChange={v => { setSelectedSupplierId(v); go('invoices') }}
          />
        )}

        {/* Supplier search */}
        {!DEMO_MODE && (
        <div className="bg-white rounded-2xl shadow-sm border p-4 mb-5" style={{ borderColor: '#EEEEF2' }}>
          <div className="flex items-center gap-2 mb-3">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: ACCENT_BG }}>
              <Search className="w-4 h-4" style={{ color: ACCENT }} />
            </div>
            <div className="text-right">
              <h1 className="font-bold text-gray-800" style={{ fontSize: '17px' }}>חיפוש ספק</h1>
              <p className="text-gray-400" style={{ fontSize: '13px' }}>בחרי ספק כדי לצפות בחשבוניות, בהזמנות ובסחורה, בחזרות ובפרטי קשר</p>
            </div>
          </div>
          <SearchableSelect
            value={selectedSupplierId}
            onChange={(v) => { setSelectedSupplierId(v); go('invoices') }}
            placeholder="— חיפוש לפי שם ספק או ח.פ —"
            allowClear
            options={suppliers.map(s => {
              // Derived from STAGES only — how many and at which step, never how
              // much. Safe on a screen where every amount is masked.
              const mine = allNotes.filter(n => n.supplierId === s.id)
              const a = supplierAttention(mine.map(n => n.stage), pendingPairCount(mine))
              return {
                value: s.id,
                label: s.name,
                keywords: (s as { hp?: string }).hp,
                dot: { color: ATTENTION_COLOR[a.level], title: a.label },
              }
            })}
          />
        </div>
        )}

        {/* Section cards — replaced by the supplier card's own tabs in demo. */}
        {!DEMO_MODE && (
        <div className="grid grid-cols-3 gap-3 mb-5">
          {/* Same tier rule as the manager nav — an employee on a basic-tier
              account has no deliveries or returns to open either. */}
          {SECTION_CARDS.filter(({ key }) => tierAllows(key)).map(({ key, label, Icon }) => {
            const active = !!selectedSupplier && activeSection === key
            const enabled = !!selectedSupplier
            return (
              <button
                key={key}
                disabled={!enabled}
                onClick={() => go(key)}
                className="bg-white rounded-2xl shadow-sm border flex flex-col items-center justify-center gap-2 transition-all"
                style={{
                  borderColor: active ? ACCENT : '#EEEEF2',
                  background: active ? ACCENT_BG : 'white',
                  padding: '18px 8px',
                  cursor: enabled ? 'pointer' : 'not-allowed',
                  opacity: enabled ? 1 : 0.55,
                }}
              >
                <Icon className="w-7 h-7" style={{ color: active ? ACCENT : '#9CA3AF' }} />
                <span className="font-bold" style={{ fontSize: '14px', color: active ? ACCENT : '#374151' }}>{label}</span>
              </button>
            )
          })}
        </div>
        )}

        {/* Scoped supplier view, or empty hint */}
        {selectedSupplier ? (
          <div className="space-y-4">
            <button
              onClick={() => { setSelectedSupplierId(''); go('invoices') }}
              className="flex items-center gap-1.5 font-medium transition-colors"
              style={{ background: 'white', border: '1.5px solid #DEDFE5', borderRadius: '12px', padding: '10px 16px', fontSize: '14px', color: '#6B7280', cursor: 'pointer' }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.background = '#FAFAFC')}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.background = 'white')}
            >
              <ChevronRight className="w-4 h-4" />
              חזרה לחיפוש
            </button>
            <EmployeeSupplierView
              supplier={selectedSupplier}
              activeSection={activeSection}
            onOpenPipeline={setOpenNoteId}
            userEmail={userEmail}
            onFullPage={setFullPage}
            onArriveOrder={DEMO_MODE ? id => { void likeArrived(id) } : undefined}
            />
          </div>
        ) : DEMO_MODE ? null : (
          <div
            className="bg-white rounded-2xl border flex flex-col items-center justify-center text-center"
            style={{ borderColor: '#EEEEF2', padding: '48px 20px' }}
          >
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4" style={{ background: ACCENT_BG }}>
              <Search className="w-8 h-8" style={{ color: ACCENT }} />
            </div>
            <p className="font-semibold text-gray-700" style={{ fontSize: '16px' }}>בחרי ספק כדי להתחיל</p>
            <p className="text-gray-400 mt-1" style={{ fontSize: '14px' }}>כל המידע שיוצג שייך לספק שתבחרי בלבד</p>
          </div>
        )}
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
            <div className="flex items-center justify-between px-5 py-3 border-b" style={{ borderColor: '#EEEEF2' }}>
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
              <CaptureDocument capturedBy={userEmail} />
            </div>
          </div>
        </div>
      )}


      {arrival && (
        <ArrivalChoice
          supplierName={orders.find(o => o.id === arrival.orderId)?.supplierName ?? ''}
          candidates={arrival.candidates}
          onClose={() => setArrival(null)}
          onPick={async id => { await arrive(arrival.orderId, arrival.partial, { adopt: id }) }}
          onNew={async () => { await arrive(arrival.orderId, arrival.partial, { forceNew: true }) }}
        />
      )}
    </div>
  )
}
