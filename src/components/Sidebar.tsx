import { useState, useEffect } from 'react'
import { useAppLogo } from '../hooks/useAppLogo'
import { brand } from '../brand.config'
import { tierAllows } from '../lib/tiers'
import {
  LayoutDashboard,
  Users,
  FileText,
  CreditCard,
  Truck,
  RotateCcw,
  BookOpen,
  LogOut,
  ChevronLeft,
  Settings,
  Bell,
  ScrollText,
  Camera,
  Plug,
  ClipboardList,
  Braces,
} from 'lucide-react'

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

interface SidebarProps {
  isCollapsed: boolean
  onToggle: () => void
  activePage: string
  onPageChange: (page: string) => void
  onLogout: () => void
  userEmail: string
  mobileStyle?: React.CSSProperties
  newAlertsCount?: number
  /** The app: no alerts screen — the header carries the count (05.11 §28). */
  hideAlerts?: boolean
}

const navItems = [
  { id: 'dashboard', label: 'בית', Icon: LayoutDashboard },
  { id: 'capture',   label: 'צילום מסמך', Icon: Camera },
  { id: 'alerts',    label: 'התראות',  Icon: Bell },
  { id: 'suppliers', label: 'ספקים', Icon: Users },
  { id: 'invoices',  label: 'חשבוניות', Icon: FileText },
  { id: 'payments', label: 'תשלומים', Icon: CreditCard },
  // Orders and goods on one screen, delivery notes on their own page like
  // invoices (the 21.10 layout; production since the 05.11 round).
  { id: 'deliveries', label: 'הזמנות וסחורה', Icon: Truck },
  { id: 'delivery-notes', label: 'תעודות משלוח', Icon: ClipboardList },
  { id: 'returns', label: 'חזרות', Icon: RotateCcw },
  { id: 'reconciliation', label: 'התאמת כרטסות', Icon: BookOpen },
  { id: 'integrations',   label: 'אינטגרציות',    Icon: Plug },
  { id: 'api',            label: 'API',           Icon: Braces },
  { id: 'system-logs',    label: 'לוגי מערכת',    Icon: ScrollText },
  { id: 'settings',       label: 'הגדרות',        Icon: Settings },
]

export default function Sidebar({
  isCollapsed,
  onToggle,
  activePage,
  onPageChange,
  onLogout,
  userEmail,
  mobileStyle,
  newAlertsCount = 0,
  hideAlerts = false,
}: SidebarProps) {
  const isTablet = useIsTablet()
  const collapsed = isCollapsed
  const initials = userEmail ? userEmail.charAt(0).toUpperCase() : 'מ'
  const { logoUrl } = useAppLogo()

  return (
    <aside
      className="flex flex-col h-screen fixed right-0 top-0 z-50"
      style={{
        width: collapsed ? '72px' : isTablet ? '200px' : '256px',
        background: 'var(--ds-surface)',
        boxShadow: '-1px 0 0 var(--ds-border)',
        transition: 'transform 0.3s ease, width 0.3s',
        ...mobileStyle,
      }}
    >
      {/* Header */}
      <div
        className="flex items-center px-4 border-b"
        style={{
          borderColor: 'var(--ds-border)',
          height: '68px',
          justifyContent: collapsed ? 'center' : 'space-between',
        }}
      >
        {!collapsed && (
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0"
              style={{ background: 'var(--brand-active-bg)' }}
            >
              <img src={logoUrl} alt={`${brand.appName} לוגו`} className="w-7 h-7 object-contain" />
            </div>
            <div>
              <h1 className="text-lg leading-tight" style={{ color: 'var(--ds-text)', fontWeight: 600 }}>
                {brand.appName}
              </h1>
              <p className="text-xs leading-none" style={{ color: 'var(--ds-muted)' }}>
                ניהול ספקים
              </p>
            </div>
          </div>
        )}

        {collapsed && (
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{ background: 'var(--brand-active-bg)' }}
          >
            <img src={logoUrl} alt={`${brand.appName} לוגו`} className="w-7 h-7 object-contain" />
          </div>
        )}

        {/* Collapse toggle */}
        {!collapsed && (
          <button
            onClick={onToggle}
            className="p-1.5 rounded-lg transition-all"
            style={{ color: 'var(--ds-muted)' }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'var(--ds-bg)'
              ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--ds-th-text)'
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
              ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--ds-muted)'
            }}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Expand toggle when collapsed */}
      {collapsed && (
        <button
          onClick={onToggle}
          className="mx-auto mt-2 p-1.5 rounded-lg transition-all"
          style={{ color: 'rgba(255,255,255,0.5)' }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'rgba(255,255,255,0.1)'
            ;(e.currentTarget as HTMLButtonElement).style.color = 'white'
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
            ;(e.currentTarget as HTMLButtonElement).style.color = 'rgba(255,255,255,0.5)'
          }}
        >
          <ChevronLeft className="w-4 h-4 rotate-180" />
        </button>
      )}

      {/* Navigation */}
      <nav className="flex-1 py-3 px-2 overflow-y-auto overflow-x-hidden">
        {/* Only the screens the viewer's product tier includes. One list, one
            filter — the tier catalogue in src/lib/tiers.ts decides. */}
        {navItems.filter(({ id }) => tierAllows(id) && !(hideAlerts && id === 'alerts')).map(({ id, label, Icon }) => {
          const isActive = activePage === id
          return (
            <button
              key={id}
              onClick={() => onPageChange(id)}
              className="w-full flex items-center transition-all relative"
              style={{
                padding: collapsed ? '12px 0' : '11px 14px',
                justifyContent: collapsed ? 'center' : 'flex-start',
                gap: collapsed ? '0' : '10px',
                minHeight: isTablet ? '44px' : undefined,
                // v2: the active item is a soft tint with the action colour, not a
                // filled block; 12px radius.
                borderRadius: 'var(--ds-radius-nav)',
                marginBottom: '2px',
                color: isActive ? 'var(--ds-action)' : 'var(--ds-text-2)',
                background: isActive ? 'var(--ds-active-bg)' : 'transparent',
              }}
              onMouseEnter={(e) => {
                if (!isActive) {
                  (e.currentTarget as HTMLButtonElement).style.background = 'var(--ds-th-bg)'
                  ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--ds-text)'
                }
              }}
              onMouseLeave={(e) => {
                if (!isActive) {
                  (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
                  ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--ds-text-2)'
                }
              }}
            >
              {!collapsed && (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span
                    style={{
                      fontWeight: isActive ? 600 : 400,
                      fontSize: isTablet ? '16px' : '14px',
                    }}
                  >
                    {label}
                  </span>
                  {(() => {
                    const n = id === 'alerts' ? newAlertsCount : 0
                    return n > 0 ? (
                    <span
                      style={{
                        minWidth: '20px',
                        height: '20px',
                        borderRadius: '10px',
                        // Alerts are red because something went wrong. Approvals
                        // are orange because nothing did — a person is simply
                        // needed. Same shape, different urgency, and using red for
                        // both is how red stops meaning anything.
                        background: id === 'alerts' ? 'var(--ds-st-error-dot)' : 'var(--ds-st-wait)',
                        color: 'white',
                        fontSize: '11px',
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '0 5px',
                      }}
                    >
                      {n}
                    </span>
                    ) : null
                  })()}
                </div>
              )}
              <div style={{ position: 'relative', flexShrink: 0 }}>
                <Icon className="w-5 h-5" />
                {collapsed && id === 'alerts' && newAlertsCount > 0 && (
                  <span
                    style={{
                      position: 'absolute',
                      top: '-5px',
                      left: '-5px',
                      minWidth: '16px',
                      height: '16px',
                      borderRadius: '8px',
                      background: 'var(--ds-st-error-dot)',
                      color: 'white',
                      fontSize: '10px',
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '0 3px',
                    }}
                  >
                    {newAlertsCount}
                  </span>
                )}
              </div>
            </button>
          )
        })}
      </nav>

      {/* Footer */}
      <div className="border-t p-3" style={{ borderColor: 'var(--ds-border)' }}>
        {!collapsed && (
          <div className="flex items-center gap-2.5 px-2 mb-2">
            <div
              className="w-8 h-8 rounded-full flex items-center justify-center font-medium text-white flex-shrink-0"
              style={{ background: 'var(--brand-primary)', fontSize: '14px' }}
            >
              {initials}
            </div>
            <div className="overflow-hidden">
              <p style={{ color: 'var(--ds-muted)', fontSize: '12px' }}>מחוברת</p>
              <p
                className="font-medium truncate"
                style={{ color: 'var(--ds-text)', fontSize: '14px' }}
              >
                {userEmail}
              </p>
            </div>
          </div>
        )}

        <button
          onClick={onLogout}
          className="w-full flex items-center rounded-xl transition-all px-2"
          style={{
            gap: collapsed ? '0' : '8px',
            justifyContent: collapsed ? 'center' : 'flex-start',
            color: 'var(--ds-muted)',
            minHeight: isTablet ? '44px' : '40px',
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'var(--ds-bg)'
            ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--ds-th-text)'
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'transparent'
            ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--ds-muted)'
          }}
        >
          {!collapsed && (
            <span style={{ fontSize: isTablet ? '16px' : '14px' }}>התנתקות</span>
          )}
          <LogOut className="w-4 h-4 flex-shrink-0" />
        </button>
      </div>
    </aside>
  )
}
