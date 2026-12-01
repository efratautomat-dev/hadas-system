import type React from 'react'

// The two button looks every such window uses — so "keep" and "delete" read the
// same in all of them.
export const decisionBtn = {
  keep: (busy: boolean): React.CSSProperties => ({
    flex: '1 1 200px', minHeight: '46px', borderRadius: '12px', border: 'none', fontWeight: 700,
    fontSize: '15px', fontFamily: 'inherit', cursor: busy ? 'wait' : 'pointer',
    background: 'var(--brand-primary)', color: 'white', opacity: busy ? 0.6 : 1,
  }),
  destroy: (): React.CSSProperties => ({
    flex: '1 1 200px', minHeight: '46px', borderRadius: '12px', fontWeight: 700,
    fontSize: '15px', fontFamily: 'inherit', cursor: 'pointer',
    background: 'white', color: 'var(--ds-st-error)', border: '1.5px solid var(--ds-tint-error-line)',
  }),
  confirmYes: (busy: boolean): React.CSSProperties => ({
    flex: '1 1 180px', minHeight: '44px', borderRadius: '12px', border: 'none', fontWeight: 700,
    fontSize: '14.5px', fontFamily: 'inherit', cursor: busy ? 'wait' : 'pointer',
    background: 'var(--ds-st-error)', color: 'white', opacity: busy ? 0.6 : 1,
  }),
  confirmNo: (): React.CSSProperties => ({
    flex: '1 1 120px', minHeight: '44px', borderRadius: '12px', fontWeight: 700,
    fontSize: '14.5px', fontFamily: 'inherit', cursor: 'pointer',
    background: 'white', color: 'var(--ds-text-2)', border: '1px solid var(--ds-border)',
  }),
}

