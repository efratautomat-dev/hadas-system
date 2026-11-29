import { useEffect, useState } from 'react'
import { AlertTriangle, X } from 'lucide-react'
import { subscribeWarnings } from '../../lib/serverWarnings'

/** Shows what the server said went only half-right (lib/serverWarnings). Stays until closed. */
export function ServerWarnings() {
  const [list, setList] = useState<string[]>([])
  useEffect(() => subscribeWarnings(w => setList(prev => [...prev, ...w].slice(-5))), [])
  if (list.length === 0) return null
  return (
    <div role="alert" style={{ position: 'fixed', insetInline: 16, bottom: 16, zIndex: 90, display: 'grid', gap: 8, maxWidth: 560, marginInline: 'auto' }}>
      {list.map((w, i) => (
        <div key={i} className="flex items-start gap-3" style={{ background: 'var(--ds-tint-wait)', border: '1px solid var(--ds-tint-wait-line)', color: 'var(--ds-st-wait)', borderRadius: 12, padding: '12px 14px', boxShadow: 'var(--ds-shadow)', fontSize: 14 }}>
          <AlertTriangle className="w-5 h-5" style={{ flex: 'none' }} aria-hidden />
          <span style={{ flex: 1 }}>{w}</span>
          <button type="button" aria-label="סגירה" onClick={() => setList(l => l.filter((_, j) => j !== i))}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', minWidth: 32, minHeight: 32 }}>
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  )
}

export default ServerWarnings
