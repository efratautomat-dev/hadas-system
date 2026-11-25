import { useState } from 'react'
import type { ArrivalCandidate } from './useOrders'

// ── The 👍 on a supplier order — one flow for both roles (05.11 §20) ─────────
//
// Mark the order arrived; when the supplier already has a row waiting (a note
// that came by email, or the row the order itself opened) STOP and ask which
// one it was — then mark, then land on the order. The employee had this and the
// manager's card skipped the question, so at a supplier with a waiting note her
// 👍 did nothing at all. Both screens now hold this hook, render ArrivalChoice
// from `pending`, and say only where to land.
//
// A failed mark says why (fix/implicit-state-machines, 11.11): in the choice
// dialog when it is open, as a banner otherwise. A failed retry used to leave
// the dialog sitting there with no word about what happened.

type MarkArrived = (
  id: string, partial?: boolean, choice?: { adopt?: string; forceNew?: boolean },
) => Promise<{ needsChoice?: boolean; candidates?: ArrivalCandidate[]; deliveryNoteId?: string }>

export function useArrival(markArrived: MarkArrived, onArrived: (orderId: string) => void) {
  const [pending, setPending] = useState<{ orderId: string; candidates: ArrivalCandidate[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const arrive = async (orderId: string, choice?: { adopt?: string; forceNew?: boolean }) => {
    setError(null)
    let res: Awaited<ReturnType<MarkArrived>>
    try {
      res = await markArrived(orderId, false, choice)
    } catch (e) {
      setError(`הסימון "הגיע" לא נשמר: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    if (res.needsChoice) { setPending({ orderId, candidates: res.candidates ?? [] }); return }
    setPending(null)
    onArrived(orderId)
  }

  return {
    arrive,
    pending,
    error,
    clearError: () => setError(null),
    /** "זו היא" — the goods are that row. */
    pick: async (rowId: string) => { if (pending) await arrive(pending.orderId, { adopt: rowId }) },
    /** "לא, זו סחורה אחרת". */
    fresh: async () => { if (pending) await arrive(pending.orderId, { forceNew: true }) },
    dismiss: () => { setPending(null); setError(null) },
  }
}
