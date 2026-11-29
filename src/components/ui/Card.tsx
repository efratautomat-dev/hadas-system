import type { HTMLAttributes } from 'react'

// Card primitive, v2 (29.11.2026): white surface, 22px radius, the one soft
// shadow, no border, 24px padding. Wraps the `.hds-card` class in index.css.
export function Card({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`hds-card ${className}`} {...props} />
}

export default Card
