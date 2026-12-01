import { LogOut } from 'lucide-react'
import { brand } from '../brand.config'

interface Props {
  userEmail: string
  onSignOut: () => Promise<void>
}

export default function WaitingScreen({ userEmail, onSignOut }: Props) {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'var(--ds-tag-bg)',
        direction: 'rtl',
      }}
    >
      <div
        style={{
          background: 'white',
          borderRadius: '24px',
          boxShadow: '0 4px 24px rgba(0,0,0,0.08)',
          maxWidth: '460px',
          width: '90%',
          padding: '48px 40px',
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: '52px', marginBottom: '20px' }}>💜</div>

        <h1 style={{ fontSize: '20px', fontWeight: 700, color: 'var(--ds-text)', marginBottom: '12px' }}>
          המסך שלך נמצא בפיתוח
        </h1>

        <p style={{ color: 'var(--ds-text-2)', lineHeight: 1.7, marginBottom: '8px' }}>
          בקרוב כאן יופיעו הפעולות שלך 💜
        </p>

        {/* The manager's address comes from the build (VITE_BRAND_SUPPORT_EMAIL),
            never from the code — the code is shared by every client. */}
        <p style={{ color: 'var(--ds-muted)', fontSize: '14px', marginBottom: '28px' }}>
          לשאלות פנו למנהלת
          {brand.supportEmail && (<>
            :{' '}
            <a
              href={`mailto:${brand.supportEmail}`}
              style={{ color: 'var(--brand-primary-dark)', textDecoration: 'none' }}
            >
              {brand.supportEmail}
            </a>
          </>)}
        </p>

        <div
          style={{
            background: 'var(--ds-tag-bg)',
            borderRadius: '12px',
            padding: '10px 16px',
            fontSize: '14px',
            color: 'var(--ds-text-2)',
            marginBottom: '24px',
          }}
        >
          מחוברת בתור:{' '}
          <span style={{ color: 'var(--ds-text)', fontWeight: 500 }}>{userEmail}</span>
        </div>

        <button
          onClick={onSignOut}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            background: 'var(--ds-active-bg)',
            color: 'var(--ds-action)',
            border: 'none',
            borderRadius: '12px',
            padding: '10px 20px',
            fontSize: '14px',
            fontWeight: 500,
            cursor: 'pointer',
          }}
          onMouseEnter={e => ((e.currentTarget as HTMLButtonElement).style.background = 'var(--ds-tint-error-2)')}
          onMouseLeave={e => ((e.currentTarget as HTMLButtonElement).style.background = 'var(--ds-cat-rose-bg)')}
        >
          <LogOut style={{ width: '16px', height: '16px' }} />
          התנתקות
        </button>
      </div>
    </div>
  )
}
