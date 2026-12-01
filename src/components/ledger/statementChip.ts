import type { CSSProperties } from 'react'
import type { StatementState } from '../../lib/matching'

// The statement-check chip's words and colours — kept out of the component file
// so the card, the supplier list and the home screen import one definition.

const GREEN  = { background: 'var(--ds-tint-done-2)', color: 'var(--ds-st-done)', border: '1px solid var(--ds-tint-done-line)' }
const ORANGE = { background: 'var(--ds-tint-wait)', color: 'var(--ds-cat-orange)', border: '1px solid var(--ds-cat-orange-line)' }
const GRAY   = { background: 'var(--ds-tag-bg)', color: 'var(--ds-text-2)', border: '1px solid var(--ds-border)' }

/** The chip's words and colours for one state — one place, so the card, the
 *  supplier list and the home screen say the same thing. */
export function statementChipView(state: StatementState): { label: string; style: CSSProperties } {
  switch (state.kind) {
    case 'match':    return { label: 'תואם', style: GREEN }
    case 'mismatch': return { label: 'לא תואם', style: ORANGE }
    case 'stale':    return { label: `לא תואם · ${state.newRows.length} ${state.newRows.length === 1 ? 'תנועה חדשה' : 'תנועות חדשות'}`, style: ORANGE }
    // "חדש", not "לא נבדק" (owner, 28.11.2026).
    default:         return { label: 'חדש', style: GRAY }
  }
}
