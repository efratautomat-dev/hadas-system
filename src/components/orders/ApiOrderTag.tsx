import type { Order } from '../../hooks/useOrders'

/** "נוצרה ע״י <key>" — beside an order another system opened through the API. */
export default function ApiOrderTag({ order }: { order?: Order | null }) {
  if (!order?.apiKeyName) return null
  return (
    <span className="ds-tag" style={{ fontSize: '11.5px', padding: '1px 8px', marginInlineStart: 6, cursor: 'inherit' }}>
      נוצרה ע״י&nbsp;<bdi>{order.apiKeyName}</bdi>
    </span>
  )
}
