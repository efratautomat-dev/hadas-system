// A failed "הגיע" with no choice dialog open — said at the bottom of the screen
// instead of nowhere. Shared by both roles (useArrival.error).
export function ArrivalError({ message, onClose }: { message: string | null; onClose: () => void }) {
  if (!message) return null
  return (
    <div
      role="alert"
      style={{
        position: 'fixed', bottom: '20px', left: '50%', transform: 'translateX(-50%)', zIndex: 120,
        maxWidth: 'min(560px, calc(100vw - 32px))', padding: '10px 14px', fontSize: '13.5px',
        background: 'var(--ds-tint-error)', color: 'var(--ds-st-error)', border: '1px solid var(--ds-tint-error-line)', direction: 'rtl',
        display: 'flex', alignItems: 'flex-start', gap: '10px',
      }}
    >
      <span style={{ flex: 1 }}>{message}</span>
      <button onClick={onClose} title="סגירה" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit' }}>✕</button>
    </div>
  )
}
