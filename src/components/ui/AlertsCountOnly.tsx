import { Bell } from 'lucide-react'

// ── In the app, alerts are a NUMBER, not a list (owner, 05.11 §28) ───────────
//
// On the shop's tablet the system shows only "קיימות N התראות לטיפול". It does
// not list them and does not open them: handling an alert happens in the system,
// on a computer. N is the bell's number — `newAlertsCount` in Layout, computed
// from `useAlerts` — so the two can never disagree.
export function AlertsCountOnly({ count, compact = false }: { count: number; compact?: boolean }) {
  const none = count === 0
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-xl font-bold"
      style={{
        padding: compact ? '0 12px' : '12px 16px', minHeight: compact ? '36px' : '48px',
        fontSize: compact ? '13px' : '15px',
        background: none ? 'var(--ds-tag-bg)' : 'var(--brand-active-bg)',
        color: none ? 'var(--ds-text-2)' : 'var(--brand-primary)',
        border: `1px solid ${none ? 'var(--ds-border)' : 'transparent'}`,
        whiteSpace: 'nowrap',
      }}
    >
      <Bell className={compact ? 'w-4 h-4' : 'w-5 h-5'} style={{ flex: 'none' }} />
      {none ? 'אין התראות לטיפול' : count === 1 ? 'קיימת התראה אחת לטיפול' : `קיימות ${count} התראות לטיפול`}
      {!compact && !none && <span className="font-medium" style={{ color: 'var(--ds-text-2)', fontSize: '13px' }}>· הטיפול במערכת</span>}
    </div>
  )
}
