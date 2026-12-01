import { createContext, useContext } from 'react'

/**
 * Who is looking at the screen — for the shared components that render the
 * same layout to both roles and drop the money for the employee.
 *
 * App sets it once, above the employee dashboard and above Layout. The DEFAULT
 * is 'employee' on purpose: a component that renders outside a provider hides
 * prices instead of showing them. A manager missing a price column is a bug
 * someone reports; an employee seeing one is a leak nobody notices.
 *
 * This is presentation only. The database views (`*_v`) and the hand-masked
 * hadas-api routes are the boundary; this keeps the screens from asking an
 * employee to fill in a price she must not see.
 */
export type ViewerRole = 'manager' | 'employee'

export const ViewerRoleContext = createContext<ViewerRole>('employee')

/** Who is looking — for code that must decide more than "hide the price", such
 *  as whether a collected note may link into a record (`noteSources`). */
export function useViewerRole(): ViewerRole {
  return useContext(ViewerRoleContext)
}

/** True when prices and totals must not be shown or typed on this screen. */
export function useHidePrices(): boolean {
  return useContext(ViewerRoleContext) !== 'manager'
}
