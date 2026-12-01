import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { READ_LABEL, readFailures, subscribeReadHealth } from '../../lib/readHealth'

/**
 * One line, at the top of every screen, while any data source failed to load:
 * "these figures may be incomplete, because X did not load". See lib/readHealth.
 * Silent until something fails; gone on the next successful load.
 */
export function DataHealthBanner() {
  const [list, setList] = useState(readFailures)
  useEffect(() => subscribeReadHealth(() => setList(readFailures())), [])
  if (list.length === 0) return null
  const names = list.map(([k]) => READ_LABEL[k] ?? k).join(', ')
  return (
    <div role="alert" className="flex items-start gap-3"
      style={{ background: 'var(--ds-tint-error)', border: '1px solid var(--ds-tint-error-line)', color: 'var(--ds-st-error)', borderRadius: 12, padding: '12px 16px', marginBottom: 16, fontSize: 14 }}>
      <AlertTriangle className="w-5 h-5" style={{ flex: 'none', marginTop: 1 }} aria-hidden />
      <div>
        <b>חלק מהנתונים לא נטענו ({names}).</b>{' '}
        סכומים, יתרות ומונים במסך עלולים להיות חסרים עד שהטעינה תצליח. המערכת תנסה שוב בעוד כמה דקות, או ברענון הדף.
      </div>
    </div>
  )
}

export default DataHealthBanner
