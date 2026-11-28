/** The small "new" dot on a delivery note linked since she last opened it (owner, 28.11). */
export function NewDot({ title = 'קושרה לאחרונה — עוד לא נפתחה' }: { title?: string }) {
  return (
    <span
      role="img"
      aria-label="חדש"
      title={title}
      style={{
        display: 'inline-block', width: 9, height: 9, borderRadius: 999, flex: 'none',
        background: 'var(--brand-primary)', boxShadow: '0 0 0 2px rgba(169,29,58,0.18)',
        verticalAlign: 'middle', marginInlineEnd: 6,
      }}
    />
  )
}
