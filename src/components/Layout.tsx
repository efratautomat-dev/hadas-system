import { useState, useEffect, useRef } from 'react'
import { ledgerRowOpens, type OpenLedgerRow } from '../lib/ledgerOpen'
import { useNotesTargetValue } from '../lib/notesTargetContext'
import { SupplierNotesPanel, NOTES_PANEL_WIDTH } from './SupplierNotesPanel'
import type { NoteTag } from '../hooks/useSupplierNotes'
import type { NoteOpenIntent } from '../lib/noteSources'
import { Bell, Search, Menu, ArrowRight } from 'lucide-react'
import { alertsCountOnly } from '../lib/native'
import { AlertsCountOnly } from './ui/AlertsCountOnly'
import Sidebar from './Sidebar'
import UpdateBanner from './UpdateBanner'
import Home from './home/Home'
import GlobalSearch, { type SearchTarget } from './GlobalSearch'
import { useSearchHotkey } from '../lib/searchHotkey'
import WishButton from './home/WishButton'
import { DEMO_MODE } from '../lib/demo'
import Suppliers from './Suppliers'
import Invoices, { type DuplicateResolution } from './Invoices'
import Payments from '../pages/Payments'
import OrdersHub from './orders/OrdersHub'
import DeliveryNotesPage from './orders/DeliveryNotesPage'
import StatementReconciliation from './StatementReconciliation'
import Returns from './Returns'
import CaptureDocument from './CaptureDocument'
import Alerts from './Alerts'
import Settings from '../pages/Settings'
import Integrations from './Integrations'
import ActivityLog from '../pages/ActivityLog'
import ApiPage from './api/ApiPage'
import type { Alert } from '../data/mockData'
import { useAlerts } from '../hooks/useAlerts'
import { useDeliveryNotes } from '../hooks/useDeliveryNotes'
import { AppLogoProvider } from '../hooks/useAppLogo'
import { brand } from '../brand.config'
import { tierAllows } from '../lib/tiers'
import { api } from '../lib/api'
import { supabase } from '../lib/supabase'

function useIsMobile() {
  const [v, setV] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640)
  useEffect(() => {
    const h = () => setV(window.innerWidth < 640)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  return v
}

function useIsTablet() {
  const [v, setV] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 640 && window.innerWidth <= 1024
  )
  useEffect(() => {
    const h = () => setV(window.innerWidth >= 640 && window.innerWidth <= 1024)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  return v
}

interface LayoutProps {
  userEmail: string
  onLogout: () => void | Promise<void>
}

const pageLabels: Record<string, string> = {
  dashboard:             'בית',
  capture:               'צילום מסמך',
  alerts:                'התראות',
  suppliers:             'ספקים',
  ledger:                'כרטסת ספק',
  invoices:              'חשבוניות',
  'invoices-duplicates': 'חשבוניות',
  payments:              'תשלומים',
  deliveries:            'הזמנות וסחורה',
  'delivery-notes':      'תעודות משלוח',
  returns:               'חזרות',
  reconciliation:        'התאמת כרטסות',
  'system-logs':         'לוגי מערכת',
  api:                   'API',
  settings:              'הגדרות',
}

function ComingSoon({ page }: { page: string }) {
  return (
    <div className="flex flex-col items-center justify-center" style={{ minHeight: '60vh' }}>
      <div className="w-20 h-20 rounded-2xl flex items-center justify-center mb-5 text-4xl shadow-sm" style={{ background: 'var(--brand-active-bg)' }}>
        🚧
      </div>
      <h2 className="text-xl font-semibold text-gray-700 mb-2">{pageLabels[page]} · בפיתוח</h2>
      <p className="text-gray-400 text-sm">מסך זה יהיה זמין בקרוב</p>
    </div>
  )
}

interface NavEntry {
  page: string
  /** A list opened from a home tile, already filtered to what the tile counted. */
  listFilter?: string
  ledgerSupplierId?: string
  supplierViewId?: string
  supplierViewName?: string
  invoiceSelectedId?: string
  invoiceDuplicateId?: string
  paymentsSupplierFilter?: string
  returnsEditId?: string
  statementViewId?: string
  /** Open this delivery's goods page on arrival — the supplier card links here. */
  deliverySelectedId?: string
  /** Open this exact payment's row on arrival. Set when a collected note in the
   *  notes panel links back to the payment it was written on. */
  paymentOpenId?: string
  /** The supplier card's tab and open row (05.11 §40): Back from a record opened
   *  on a tab returns to THAT tab, not to the card's default one. */
  supplierTab?: string
  supplierOpenKey?: string
  supplierOrderView?: 'open' | 'arrived'
  /** Settings' tab, and the list open inside "התאמות": Back from a record opened
   *  there returns to the same tab and list (17.11). */
  settingsTab?: string
  matchingTab?: string
  /** Land on the alerts screen with THIS approval alert's popup open (DOC-03). */
  approvalAlertId?: string
}

interface AlertPrefillState {
  alertId:      string
  supplierName: string
  payload:      Record<string, unknown>
}

// Which screen a note written right now belongs to. Derived from the active page,
// so a new screen produces its tag by being added here once — nothing to keep in
// sync elsewhere. Anything not listed files under the supplier itself, which is
// true by construction: the note is on a supplier card either way.
const PAGE_NOTE_TAG: Record<string, NoteTag> = {
  payments:       'payments',
  reconciliation: 'statements',
}

export default function Layout({ userEmail, onLogout }: LayoutProps) {
  // The rail state is REMEMBERED. Collapsing already worked (256px → 72px) but
  // reset on every reload, so the 184px it frees was never actually kept.
  const [isCollapsed, setIsCollapsed] = useState(() => {
    try { return localStorage.getItem('hadas.sidebarCollapsed') === '1' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('hadas.sidebarCollapsed', isCollapsed ? '1' : '0') } catch { /* private mode */ }
  }, [isCollapsed])
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  // ── Notes panel ───────────────────────────────────────────────────────────
  // Which supplier the open screen is about, declared by that screen. Read HERE
  // and not only inside the panel, because it decides whether the page content
  // is shifted over to make room.
  const notesTarget = useNotesTargetValue()
  const [notesOpen, setNotesOpen] = useState(() => {
    try { return localStorage.getItem('hadas.notesOpen') === '1' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('hadas.notesOpen', notesOpen ? '1' : '0') } catch { /* private mode */ }
  }, [notesOpen])
  const { data: alerts, markRead, markResolved, remove: removeAlert } = useAlerts()
  // Counted here rather than inside the goods screen: the badge has to be right
  // while she is anywhere else, which is the only time it is worth having.
  const { data: pipelineNotes } = useDeliveryNotes()
  const pendingApprovalCount = pipelineNotes.filter(n => n.stage === 'awaiting_approval').length
  const [alertForSupplier, setAlertForSupplier] = useState<AlertPrefillState | null>(null)
  // Single source of truth for navigation — index 0 is always the origin (dashboard)
  const [navStack, setNavStack] = useState<NavEntry[]>([{ page: 'dashboard' }])
  // Remembered window scroll for the alerts list. Saved when the user clicks an
  // alert (before we navigate away) and restored when the Alerts page re-mounts,
  // so resolving a duplicate and returning lands them where they left off.
  const alertsScrollY = useRef(0)

  // "כרטסת ספק" was folded into the supplier card (21.10): view and print there,
  // compare in התאמת כרטסות. A 'ledger' entry can still arrive from browser
  // history or an old link — it opens that supplier's card (or the suppliers list
  // when it named none) rather than a screen that no longer exists.
  const rawNav           = navStack[navStack.length - 1]
  const currentNav: NavEntry = rawNav.page === 'ledger'
    ? { ...rawNav, page: 'suppliers', supplierViewId: rawNav.ledgerSupplierId }
    : rawNav
  const activePage       = currentNav.page
  const canGoBack        = navStack.length > 1

  // ── Browser back/forward: mirror navStack into window.history ──────────────
  // Every push adds one history entry carrying the FULL stack snapshot, so both
  // Back and Forward can replay it (NavEntry fields are strings → clone-safe).
  // pushState is done via a ref, OUTSIDE any setState updater, so StrictMode's
  // double-invoke can't double-push.
  const stackRef = useRef(navStack)
  stackRef.current = navStack
  const pushNav = (entry: NavEntry) => {
    const next = [...stackRef.current, entry]
    stackRef.current = next
    setNavStack(next)
    history.pushState({ stack: next }, '')
    setMobileMenuOpen(false)
    // The "new supplier from alert" prefill belongs to the trip it was made for.
    // Left set, it reopened the add form on the NEXT visit to suppliers.
    if (entry.page !== 'suppliers') setAlertForSupplier(null)
  }
  // The same place, another view of it (a tab): rewrite the current entry, no
  // new history step — Back skips tabs but lands on the last one used.
  const replaceNav = (patch: Partial<NavEntry>) => {
    const stack = [...stackRef.current]
    const top = stack[stack.length - 1]
    if (Object.entries(patch).every(([k, v]) => top[k as keyof NavEntry] === v)) return
    stack[stack.length - 1] = { ...top, ...patch }
    stackRef.current = stack
    // Keep whatever else the entry carries (an open window's Back token).
    history.replaceState({ ...(history.state ?? {}), stack }, '')
  }
  // Leave a screen whose place lives in local state (the statement open on the
  // reconciliation screen, the supplier on the ledger): write that place into the
  // CURRENT entry first, so Back reopens it instead of the list above it.
  const pushNavFrom = (here: Partial<NavEntry> | undefined, entry: NavEntry) => {
    if (here && Object.keys(here).length) {
      const stack = [...stackRef.current]
      stack[stack.length - 1] = { ...stack[stack.length - 1], ...here }
      stackRef.current = stack
      history.replaceState({ stack }, '')
    }
    pushNav(entry)
  }
  // Every ledger row opens the record it was built from — see lib/ledgerOpen.ts.
  const openLedgerRow: OpenLedgerRow = (row, here) => {
    if (!ledgerRowOpens(row)) return
    // A basic-tier demo has invoices but not payments: a payment row stays put
    // rather than open a screen the viewer cannot see.
    if (row.type === 'תשלום' && !tierAllows('payments')) return
    pushNavFrom(here as Partial<NavEntry> | undefined, row.type === 'תשלום'
      ? { page: 'payments', paymentOpenId: row.id }
      : { page: 'invoices', invoiceSelectedId: row.id })
  }
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const stack = (e.state?.stack as NavEntry[] | undefined) ?? [{ page: 'dashboard' }]
      stackRef.current = stack
      setNavStack(stack)
      setMobileMenuOpen(false)
      if (stack[stack.length - 1]?.page !== 'suppliers') setAlertForSupplier(null)
    }
    window.addEventListener('popstate', onPop)
    history.replaceState({ stack: stackRef.current }, '')  // seed entry 0 so first Back has state
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const isMobile = useIsMobile()
  const isTablet = useIsTablet()

  const newAlertsCount = alerts.filter(a => a.status === 'new').length
  const countOnly = alertsCountOnly()

  const handleMarkRead     = (id: string) => markRead(id)
  const handleMarkResolved = (id: string) => markResolved(id)
  const handleDeleteAlert  = (id: string) => removeAlert(id)

  // Called by Invoices once a duplicate pair has been resolved (deleted /
  // approved). Super-rule "deleted duplicate → resolve both": every alert that
  // points at the pair — the one the user clicked AND any twin referencing the
  // same pair — is marked RESOLVED (not deleted, so it stays auditable and drops
  // off the active queue). Then, if we came from a duplicate alert, go back.
  const handleDuplicateResolved = (info: DuplicateResolution) => {
    for (const a of alerts) {
      const t = a.type as string
      if (t !== 'duplicate_invoice' && t !== 'invoice_duplicate') continue
      if (a.status === 'resolved') continue
      const p = (a.payload ?? {}) as Record<string, unknown>
      // By invoice id only (invoiceId, existingInvoiceId, duplicateInvoiceId,
      // relatedId). NOT by Gmail message id, which alertRefersToInvoice also
      // accepts: one email can carry two invoices, each with its own duplicate
      // alert, and settling one pair must not close the other undecided.
      const ids = [p.invoiceId, p.existingInvoiceId, p.duplicateInvoiceId, a.relatedId]
      const matchesId   = info.invoices.some(inv => !!inv.id && ids.includes(inv.id))
      const matchesPair = !!info.invoiceNumber &&
        p.invoiceNumber === info.invoiceNumber && p.supplierId === info.supplierId
      if (matchesId || matchesPair) markResolved(a.id)
    }
    if (info.fromAlert) goBack()
  }

  const handleCreateSupplierFromAlert = (alert: Alert) => {
    setAlertForSupplier({
      alertId:      alert.id,
      supplierName: (alert.payload?.typedSupplierName as string) ?? '',
      payload:      alert.payload ?? {},
    })
    handlePageChange('suppliers')
  }

  // invoice_low_confidence / invoice_old_date alerts are written BEFORE the
  // invoice row is inserted, so their payload only carries gmailMessageId.
  // Resolve to the saved invoice on demand and navigate to its detail page;
  // if not found, fall back to the invoices list.
  // `onNotFound` is the caller's own answer for "no invoice was saved" — from the
  // alerts screen that is the source email. The full invoices list is only the
  // last resort: it has nothing to do with the alert she clicked.
  const handleOpenInvoiceByGmailMessageId = async (msgId: string, onNotFound?: () => void) => {
    const { data, error } = await supabase
      .from('invoices_v')
      .select('id')
      .eq('gmail_message_id', msgId)
      .limit(1)
    if (error) console.error('[alert→invoice] supabase error:', error)
    const id = data?.[0]?.id as string | undefined
    if (id) {
      pushNav({ page: 'invoices', invoiceSelectedId: id })
    } else if (onNotFound) {
      onNotFound()
    } else {
      handlePageChange('invoices')
    }
  }

  // The notes panel SQUEEZES the page instead of covering it: the content column
  // gives up exactly the panel's width and reflows inside what is left, so the
  // row you were reading is never hidden behind the thing you just opened.
  // On mobile there is no width to give up, so there it stays an overlay.
  const notesPush = !isMobile && notesTarget.supplierId && notesOpen ? NOTES_PANEL_WIDTH : 0

  // A collected note names the record it came from; this is how it gets there.
  // The intent is already NavEntry-shaped, so a NEW note source needs no change
  // here — only its own entry in lib/noteSources.ts.
  const handleOpenNoteRecord = (intent: NoteOpenIntent) => {
    const { page, ...fields } = intent
    pushNav({ page, ...fields } as NavEntry)
  }

  // ── Global search (05.11) ── every result opens the record itself.
  const [searchOpen, setSearchOpen] = useState(false)
  useSearchHotkey(() => setSearchOpen(true))
  const openSearchResult = (t: SearchTarget) => {
    switch (t.kind) {
      case 'supplier':  return pushNav({ page: 'suppliers', supplierViewId: t.id })
      case 'invoice':   return pushNav({ page: 'invoices', invoiceSelectedId: t.id })
      case 'delivery':  return pushNav({ page: 'delivery-notes', deliverySelectedId: t.id })
      case 'payment':   return pushNav({ page: 'payments', paymentOpenId: t.id })
      case 'statement': return pushNav({ page: 'reconciliation', statementViewId: t.id })
      case 'return':    return pushNav({ page: 'returns', returnsEditId: t.id })
      // An order opens where it lives: its supplier's card, orders tab, row open
      // — the same place the 👍 lands (05.11 §20).
      case 'order':     return pushNav(t.supplierId
        ? { page: 'suppliers', supplierViewId: t.supplierId, supplierTab: t.isCustomer ? 'customerOrders' : 'supplierOrders', supplierOpenKey: `ord:${t.id}` }
        : { page: 'deliveries' })
      case 'note':      return handleOpenNoteRecord(t.open)
    }
  }

  const sidebarWidth = isMobile ? 0 : isCollapsed ? 72 : isTablet ? 200 : 256
  // Page gutters. 32px all round left a wide empty margin on desktop while the
  // content column stayed narrow; the top gutter is tightest because the sticky
  // bar above it already separates the content from the chrome.
  const pad = isMobile ? '12px' : isTablet ? '16px' : '20px'
  const padTop = isMobile ? '12px' : '14px'

  const handlePageChange = (page: string) => {
    if (stackRef.current[stackRef.current.length - 1]?.page === page) { setMobileMenuOpen(false); return } // no-op if already here
    pushNav({ page })
  }

  const onSupplierTab = (tab: string) => replaceNav({ supplierTab: tab })
  const goBack = () => {
    history.back()   // popstate handler restores navStack from the prior snapshot
    setMobileMenuOpen(false)
  }

  // The home screen (who is waiting, and why — src/components/home). The
  // old Dashboard retired with the 05.11 production round.
  const renderHome = () => (
    <Home
      alerts={countOnly ? [] : alerts}
      alertsCount={countOnly ? newAlertsCount : undefined}
      onPageChange={handlePageChange}
      onOpenList={(page, listFilter) => pushNav({ page, listFilter })}
      onMarkRead={handleMarkRead}
      onOpenInvoice={(id)                => pushNav({ page: 'invoices',  invoiceSelectedId:  id   })}
      onOpenInvoiceDuplicate={(id)       => pushNav({ page: 'invoices',  invoiceDuplicateId: id   })}
      onOpenInvoiceByGmailMessageId={handleOpenInvoiceByGmailMessageId}
      onOpenSupplier={(id)               => pushNav({ page: 'suppliers', supplierViewId:     id   })}
      onOpenCustomerOrder={o => pushNav({ page: 'suppliers', supplierViewId: o.supplierId, supplierTab: 'customerOrders', supplierOpenKey: `ord:${o.id}` })}
      onOpenSupplierByName={(name)       => pushNav({ page: 'suppliers', supplierViewName:   name })}
      onOpenReturn={(id)                 => pushNav({ page: 'returns',   returnsEditId:      id   })}
      onOpenStatement={(id)              => pushNav({ page: 'reconciliation', statementViewId: id })}
      onOpenDeliveryNote={(id)           => pushNav({ page: 'delivery-notes', deliverySelectedId: id })}
      onOpenPayment={(id)                => pushNav({ page: 'payments',  paymentOpenId:      id   })}
      onOpenApproval={(alertId)          => pushNav({ page: 'alerts',    approvalAlertId:    alertId })}
      onCreateSupplierFromAlert={handleCreateSupplierFromAlert}
      onNavigate={handleOpenNoteRecord}
    />
  )


  const renderPage = () => {
    // A screen outside the viewer's tier is not reachable from the nav, but it is
    // still reachable through history state (a back button into a page that was
    // open before, a restored session). Falling back to the dashboard keeps the
    // tier honest wherever the navigation came from.
    if (!tierAllows(activePage)) return renderHome()
    if (activePage === 'dashboard')      return renderHome()
    // The app: a count, never the list (05.11 §28). Reached only by an old link
    // or history — the nav item and the bell do not lead here on the tablet.
    if (activePage === 'alerts' && countOnly) return <AlertsCountOnly count={newAlertsCount} />
    if (activePage === 'alerts')         return (
      <Alerts
        key={currentNav.approvalAlertId ?? 'alerts'}
        alerts={alerts}
        initialApprovalAlertId={currentNav.approvalAlertId ?? null}
        onApprovalDone={goBack}
        onMarkRead={handleMarkRead}
        onMarkResolved={handleMarkResolved}
        onDelete={handleDeleteAlert}
        onCreateSupplierFromAlert={handleCreateSupplierFromAlert}
        onOpenInvoice={(id)                => pushNav({ page: 'invoices',  invoiceSelectedId:  id   })}
        onOpenInvoiceDuplicate={(id)       => pushNav({ page: 'invoices',  invoiceDuplicateId: id   })}
        onOpenInvoiceByGmailMessageId={handleOpenInvoiceByGmailMessageId}
        onOpenSupplier={(id)               => pushNav({ page: 'suppliers', supplierViewId:     id   })}
        onOpenSupplierByName={(name)       => pushNav({ page: 'suppliers', supplierViewName:   name })}
        onOpenReturn={(id)                 => pushNav({ page: 'returns',   returnsEditId:      id   })}
        onOpenStatement={(id)              => pushNav({ page: 'reconciliation', statementViewId: id })}
        // Same nav intent the supplier card uses, so an alert and a supplier row
        // land on exactly the same page rather than on two versions of it.
        onOpenDeliveryNote={(id)           => pushNav({ page: 'delivery-notes', deliverySelectedId: id })}
        onPageChange={handlePageChange}
        savedScrollY={alertsScrollY.current}
        onScrollSave={(y) => { alertsScrollY.current = y }}
      />
    )
    if (activePage === 'suppliers')      return (
      <Suppliers
        onOpenDelivery={(id) => pushNav({ page: 'delivery-notes', deliverySelectedId: id })}
        onViewPayments={(name) => pushNav({ page: 'payments', paymentsSupplierFilter: name })}
        controlledViewId={currentNav.supplierViewId ?? null}
        controlledViewName={currentNav.supplierViewName ?? null}
        onOpenDetail={(id) => pushNav({ page: 'suppliers', supplierViewId: id })}
        detailTab={currentNav.supplierTab}
        detailOpenKey={currentNav.supplierOpenKey ?? null}
        detailOrderView={currentNav.supplierOrderView}
        onDetailTab={onSupplierTab}
        onCloseDetail={goBack}
        onNavigate={handleOpenNoteRecord}
        onOpenInvoice={(id) => pushNav({ page: 'invoices', invoiceSelectedId: id })}
        onOpenRow={openLedgerRow}
        onOpenStatement={tierAllows('reconciliation') ? (id) => pushNav({ page: 'reconciliation', statementViewId: id }) : undefined}
        prefillForAlert={alertForSupplier}
        onAlertSupplierCreated={async (supplierId, alertId, _payload) => {
          setAlertForSupplier(null)
          try {
            await api.post('/payments/from-alert', { alertId, supplierId })
          } catch (e) {
            // The alert stays OPEN: resolving it here hid a payment that was never
            // recorded. The supplier itself was created, so she retries from the alert.
            console.error('from-alert failed:', e)
            alert(`הספק נוצר, אך התשלום מההתראה לא נרשם — ההתראה נשארה פתוחה. ${e instanceof Error ? e.message : ''}`)
            return
          }
          markResolved(alertId)
        }}
        onCancelAlertPrefill={() => setAlertForSupplier(null)}
      />
    )
    if (activePage === 'invoices') return (
      <Invoices
        key="invoices"
        initialPayFilter={currentNav.listFilter === 'unpaid' ? 'unpaid' : null}
        controlledSelectedId={currentNav.invoiceSelectedId ?? null}
        initialDuplicateInvoiceId={currentNav.invoiceDuplicateId ?? null}
        onOpenInvoice={(id) => pushNav({ page: 'invoices', invoiceSelectedId: id })}
        onCloseInvoice={goBack}
        onOpenSupplier={(id) => pushNav({ page: 'suppliers', supplierViewId: id })}
        onOpenDelivery={(id) => pushNav({ page: 'delivery-notes', deliverySelectedId: id })}
        onDuplicateResolved={handleDuplicateResolved}
        onDuplicateDismissed={goBack}
      />
    )
    if (activePage === 'invoices-duplicates') return (
      <Invoices
        key="invoices-dup"
        initialFilter="כפילויות"
        controlledSelectedId={currentNav.invoiceSelectedId ?? null}
        onOpenInvoice={(id) => pushNav({ page: 'invoices-duplicates', invoiceSelectedId: id })}
        onCloseInvoice={goBack}
        onOpenSupplier={(id) => pushNav({ page: 'suppliers', supplierViewId: id })}
        onOpenDelivery={(id) => pushNav({ page: 'delivery-notes', deliverySelectedId: id })}
        onDuplicateResolved={handleDuplicateResolved}
        onDuplicateDismissed={goBack}
      />
    )
    if (activePage === 'payments')       return (
      <Payments
        initialSupplier={currentNav.paymentsSupplierFilter}
        initialPaymentId={currentNav.paymentOpenId}
        onCloseInitial={currentNav.paymentOpenId ? goBack : undefined}
      />
    )
    // D24 — one area, one chain. `DeliveryNotes` used to be stacked UNDER the new
    // screen so its link/match work stayed reachable, and the result was the whole
    // old screen — its own filters, its own "מסמכים שהגיעו / קליטה ידנית" split, its
    // own vocabulary — sitting below a screen describing the same records. Two
    // pictures of one thing is worse than a missing feature, and everything it did
    // is now here: attach and detach in the delivery panel, intake behind one door.
    if (activePage === 'deliveries') return (
      <OrdersHub
        userEmail={userEmail}
        initialNoteId={currentNav.deliverySelectedId ?? null}
        onOpenInvoice={(id) => pushNav({ page: 'invoices', invoiceSelectedId: id })}
        onGoNotesPage={() => pushNav({ page: 'delivery-notes' })}
      />
    )
    if (activePage === 'delivery-notes') return (
      <DeliveryNotesPage
        key={currentNav.deliverySelectedId ?? 'list'}
        initialFilter={currentNav.listFilter === 'open' ? 'open' : 'all'}
        initialNoteId={currentNav.deliverySelectedId ?? null}
        onOpenInvoice={(id) => pushNav({ page: 'invoices', invoiceSelectedId: id })}
        // Every entry point opens a note HERE (search, invoice, home, supplier
        // card, duplicates, camera — 05.11), and closing it goes back to where
        // she was rather than leaving her on a list she did not ask for.
        onCloseInitial={currentNav.deliverySelectedId ? goBack : undefined}
      />
    )
    if (activePage === 'reconciliation') return <StatementReconciliation initialStatementId={currentNav.statementViewId ?? null} onOpenRow={openLedgerRow} onCloseInitial={currentNav.statementViewId ? goBack : undefined} />
    if (activePage === 'returns')        return <Returns initialEditId={currentNav.returnsEditId} />
    if (activePage === 'capture')        return (
      // ── "קח אותי למסמך" ────────────────────────────────────────────────
      // The button that says "המסמך כבר קיים · פתחי את דף הסחורה" has existed
      // for a while, but it renders only when a handler is passed — and this
      // screen, the one where most photographing actually happens, passed none.
      // So the message appeared here without the way onward. The intents are the
      // same ones <Alerts> already uses.
      <CaptureDocument
        capturedBy={userEmail}
        onOpenDelivery={(id) => pushNav({ page: 'delivery-notes', deliverySelectedId: id })}
        onOpenInvoice={(id) => pushNav({ page: 'invoices', invoiceSelectedId: id })}
      />
    )
    if (activePage === 'integrations')   return <Integrations />
    if (activePage === 'system-logs')    return <ActivityLog />
    if (activePage === 'api')            return <ApiPage />
    if (activePage === 'settings')       return (
      <Settings onNavigate={handleOpenNoteRecord}
        initialTab={currentNav.settingsTab} onTabChange={t => replaceNav({ settingsTab: t })}
        matchingTab={currentNav.matchingTab} onMatchingTab={t => replaceNav({ matchingTab: t })} />
    )
    return <ComingSoon page={activePage} />
  }

  return (
    <AppLogoProvider>
    <div className="min-h-screen" style={{ backgroundColor: '#F8F8FA', direction: 'rtl' }}>
      {searchOpen && (
        <GlobalSearch onClose={() => setSearchOpen(false)} onSelect={openSearchResult} />
      )}

      {/* The supplier notes panel — ONE instance for the whole app. Mounted here
          rather than per screen so the open/closed state survives navigation and
          the tag comes straight from the active page. It floats over the content
          on the LEFT (the nav sidebar owns the right edge under RTL), so no
          screen has to reserve room for it. */}
      <SupplierNotesPanel
        supplierId={notesTarget.supplierId}
        supplierName={notesTarget.supplierName}
        tag={PAGE_NOTE_TAG[activePage] ?? 'suppliers'}
        open={notesOpen}
        onToggle={() => setNotesOpen(o => !o)}
        onOpenRecord={handleOpenNoteRecord}
      />

      {/* Mobile overlay */}
      {isMobile && mobileMenuOpen && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 49 }}
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <Sidebar
        isCollapsed={isCollapsed}
        onToggle={() => setIsCollapsed(!isCollapsed)}
        activePage={activePage === 'invoices-duplicates' ? 'invoices' : activePage}
        onPageChange={handlePageChange}
        onLogout={onLogout}
        userEmail={userEmail}
        pendingApprovalCount={pendingApprovalCount}
        newAlertsCount={newAlertsCount}
        hideAlerts={countOnly}
        mobileStyle={isMobile ? {
          transform: mobileMenuOpen ? 'translateX(0)' : 'translateX(110%)',
          transition: 'transform 0.3s ease',
        } : undefined}
      />

      {/* Main content */}
      <div
        className="flex flex-col min-h-screen"
        style={{
          marginRight: `${sidebarWidth}px`,
          marginLeft:  `${notesPush}px`,
          transition: isMobile ? 'none' : 'margin-right 0.3s, margin-left 0.25s ease',
          // Wide content scrolls inside its own container; the PAGE never scrolls
          // sideways. Without this, anything that overflows — a table with long
          // supplier names, a grid one column too wide — pushes the whole document
          // instead, and because the sidebar is fixed the content slides underneath
          // it. On a tablet that reads as "the menu jumped on top of the page".
          //
          // `clip` rather than `hidden`: hidden would turn this into a scroll
          // container and break the sticky top bar. Engines too old for `clip`
          // ignore it and behave exactly as before.
          minWidth: 0,
          overflowX: 'clip',
        }}
      >
        {/* The app's own update notice. No-op in the browser. */}
        <UpdateBanner />

        {/* Top bar */}
        <header
          className="bg-white border-b sticky top-0 z-40 flex items-center justify-between"
          style={{ borderColor: '#EEEEF2', height: '64px', paddingLeft: pad, paddingRight: pad }}
        >
          {/* Left: hamburger (mobile) + search */}
          <div className="flex items-center gap-2">
            {isMobile && (
              <button
                onClick={() => setMobileMenuOpen(true)}
                aria-label="תפריט"
                className="flex items-center justify-center rounded-xl flex-shrink-0"
                style={{ width: '40px', height: '40px', background: 'var(--brand-active-bg)', color: 'var(--brand-primary)', border: 'none', cursor: 'pointer' }}
              >
                <Menu className="w-5 h-5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="חיפוש"
              title="חיפוש (Ctrl+K)"
              className="flex items-center gap-2 rounded-xl text-gray-400 border transition-all"
              style={{ borderColor: '#EEEEF2', minHeight: '44px', minWidth: '44px', padding: '0 12px', fontSize: '14px', background: 'white', cursor: 'pointer' }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.borderColor = 'var(--brand-primary)')}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.borderColor = '#EEEEF2')}
            >
              {!isMobile && <span>חיפוש...</span>}
              <Search className="w-4 h-4 flex-shrink-0" />
            </button>
            {/* Demo-only, like the home screen it was designed with. */}
            {DEMO_MODE && (
              <WishButton
                page={activePage}
                pageLabel={pageLabels[activePage] ?? activePage}
                compact={isMobile || isTablet}
              />
            )}
          </div>

          {/* Right: title + bell + avatar */}
          <div className="flex items-center gap-3">
            {!isMobile && (
              <h2 className="font-medium" style={{ fontSize: isTablet ? '17px' : '16px', color: '#1A1A2E' }}>
                {activePage === 'dashboard' ? pageLabels.dashboard : pageLabels[activePage]}
              </h2>
            )}
            {isMobile && (
              <h2 className="font-medium" style={{ fontSize: '15px', color: '#1A1A2E' }}>
                {activePage === 'dashboard' ? brand.appName : pageLabels[activePage]}
              </h2>
            )}

            {/* The app shows the count once: the home screen carries the full line,
                every other screen this compact one. */}
            {countOnly ? (activePage === 'dashboard' ? null : <AlertsCountOnly count={newAlertsCount} compact />) : (
            <button
              onClick={() => handlePageChange('alerts')}
              className="relative rounded-xl flex items-center justify-center transition-colors flex-shrink-0"
              style={{ background: 'var(--brand-active-bg)', color: '#9CA3AF', width: '36px', height: '36px' }}
              onMouseEnter={(e) => ((e.currentTarget as HTMLElement).style.color = 'var(--brand-primary)')}
              onMouseLeave={(e) => ((e.currentTarget as HTMLElement).style.color = '#9CA3AF')}
            >
              <Bell className="w-5 h-5" />
              {newAlertsCount > 0 && (
                <span
                  className="absolute flex items-center justify-center text-white font-medium"
                  style={{
                    top: '-4px',
                    right: '-4px',
                    minWidth: '16px',
                    height: '16px',
                    borderRadius: '8px',
                    background: '#DC2626',
                    fontSize: '10px',
                    padding: '0 3px',
                  }}
                >
                  {newAlertsCount}
                </span>
              )}
            </button>
            )}

            <div
              className="rounded-xl flex items-center justify-center text-white font-medium cursor-pointer select-none flex-shrink-0"
              style={{ background: 'var(--brand-primary)', width: '36px', height: '36px', fontSize: '14px' }}
              title={userEmail}
            >
              {userEmail.charAt(0).toUpperCase()}
            </div>
          </div>
        </header>

        {/* Page content */}
        <main
          className="flex-1"
          style={{
            // Four longhands, not `padding` + `paddingTop`: React warns on every
            // resize that changes them (tablet rotation does), since mixing a
            // shorthand with its own longhand can leave a stale value behind.
            paddingTop: padTop, paddingRight: pad, paddingBottom: pad, paddingLeft: pad,
            // NO overflow rule here, and that is deliberate. Setting either axis to
            // `hidden` or `auto` makes CSS compute the OTHER axis as `auto` too, so
            // this element becomes a scroll container in both directions — and the
            // page's own scrolling moves inside it. On the shop's tablet that left
            // the buttons at the foot of a long form unreachable, and a menu that
            // would not open. A page that slides a little sideways is a blemish; a
            // control that cannot be pressed is a broken screen.
            //
            // Wide content scrolls inside its own container instead — that is the
            // rule everywhere in this codebase, and where a screen breaks it the fix
            // belongs in that screen.
            minWidth: 0,
          }}
        >
          {canGoBack && (
            // A flex row, so the round button lands at the start of the line — the
            // RIGHT in an RTL page. As a bare block it drifted to the far edge and
            // read as a stray control floating above the screen.
            <div style={{ display: 'flex', justifyContent: 'flex-start', marginBottom: '12px' }}>
              <button
                onClick={goBack}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '38px',
                  height: '38px',
                  borderRadius: '50%',
                  background: 'white',
                  border: '1px solid #EEEEF2',
                  color: 'var(--brand-primary)',
                  cursor: 'pointer',
                  boxShadow: 'none',
                  transition: 'box-shadow 0.15s',
                  flexShrink: 0,
                }}
                onMouseEnter={(e) => {
                  (e.currentTarget as HTMLElement).style.boxShadow = '0 2px 8px rgba(0,0,0,0.12)'
                }}
                onMouseLeave={(e) => {
                  (e.currentTarget as HTMLElement).style.boxShadow = 'none'
                }}
                title="חזור"
              >
                <ArrowRight className="w-5 h-5" />
              </button>
            </div>
          )}
          {renderPage()}
        </main>
      </div>
    </div>
    </AppLogoProvider>
  )
}
