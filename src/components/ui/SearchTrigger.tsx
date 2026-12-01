import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'

/**
 * The search, as it opens GlobalSearch — one control for the manager AND the
 * employee (NAV-02, owner 30.11): a full field ("חיפוש...") on a tablet or a
 * computer, an icon that opens it on a phone. The employee had the icon at every
 * width, which read as "there is no search here".
 *
 * `onColor` is the employee's coloured header; `light` the manager's white one.
 */
export function SearchTrigger({ onOpen, tone = 'light' }: { onOpen: () => void; tone?: 'light' | 'onColor' }) {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640)
  useEffect(() => {
    const h = () => setPhone(window.innerWidth < 640)
    window.addEventListener('resize', h)
    return () => window.removeEventListener('resize', h)
  }, [])
  const onColor = tone === 'onColor'
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="חיפוש"
      title="חיפוש (Ctrl+K)"
      className="flex items-center gap-2 rounded-xl transition-all"
      style={{
        minHeight: '44px', minWidth: '44px', padding: '0 12px', fontSize: '14px', cursor: 'pointer', fontFamily: 'inherit',
        justifyContent: phone ? 'center' : 'space-between',
        width: phone ? undefined : 'clamp(180px, 24vw, 280px)',
        background: onColor ? 'rgba(255,255,255,0.18)' : 'white',
        color: onColor ? 'rgba(255,255,255,0.92)' : 'var(--ds-muted)',
        border: onColor ? '1px solid rgba(255,255,255,0.28)' : '1px solid var(--ds-border)',
      }}
    >
      {!phone && <span>חיפוש...</span>}
      <Search className="w-4 h-4 flex-shrink-0" />
    </button>
  )
}
