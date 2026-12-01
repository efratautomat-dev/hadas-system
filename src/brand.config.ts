// ─────────────────────────────────────────────────────────────────────────────
// BRAND CONFIG — the ONE file to edit to reskin the whole app for a new client.
//
// Change appName, tabTitle, logoPath and the palette below and the WHOLE system
// reskins: header, sidebar, login, buttons, active states, inline-styled surfaces,
// the Tailwind `bg-primary` / `text-primary` utilities, the `.hds-*` component
// classes, and the PDF header all read from these values (applied to CSS variables
// at startup by src/lib/applyBrand.ts).
//
// This is the SWAPPABLE (brand) layer. The FIXED (functional) layer — status &
// alert colors: blue / yellow / green / orange / red — lives in src/theme/status.ts
// and must NOT be put here; those semantics never change per client.
// ─────────────────────────────────────────────────────────────────────────────

export interface BrandColors {
  primary:       string  // main buttons, active nav, headers
  primaryDark:   string  // hover / pressed
  secondary:     string  // secondary accents, highlights, tags (Hadas: coral)
  secondaryTint: string  // soft fills / hover backgrounds
  secondaryBg:   string  // light section backgrounds
  accent:        string  // small highlights / attention (Hadas: mustard)
  activeBg:      string  // selected-row / active pill background
  background:    string  // app canvas
  surface:       string  // cards / panels
  text:          string  // primary text
  textMuted:     string  // secondary text
  border:        string  // hairlines / card borders
}

export interface Brand {
  appName:      string   // system name — sidebar, login, tab, page headers
  greetingName: string   // who the dashboard says hello TO ("בוקר טוב ___")
  tabTitle:     string   // browser tab title
  logoPath:     string   // default logo (public/ path or URL); DB app_logo_url overrides
  faviconPath:  string   // browser tab icon; applied at startup over index.html's <link>
  supportEmail: string   // who a user without access should write to (WaitingScreen); '' = no address shown
  colors:       BrandColors
}

// ── DEFAULT CLIENT: Hadas ────────────────────────────────────────────────────
// ── DEFAULTS: the PRODUCT, not a client (30.11.2026) ─────────────────────────
// The code is copied per client, so no client's name, address or logo may live
// in it. A client's identity is set at BUILD time through the VITE_BRAND_*
// variables below (Vercel → Settings → Environment Variables for production,
// `.env.demo` for the public demo). Unset, the app shows the product's neutral
// identity rather than another client's.
const defaults: Brand = {
  appName:  'InControl',
  // `appName` is the product as the client calls it; `greetingName` is the
  // person the dashboard greets. Empty = a greeting with no name.
  greetingName: '',
  tabTitle: 'InControl',
  logoPath: '/incontrol-logo.svg',
  faviconPath: '/favicon.png',
  supportEmail: '',
  colors: {
    primary:       '#8B1A36', // burgundy — the v2 action colour (29.11.2026)
    primaryDark:   '#741630',
    secondary:     '#F5847C', // coral
    secondaryTint: '#F9BAB5',
    secondaryBg:   '#FDEEEC',
    accent:        '#F3B335', // mustard
    activeBg:      '#F8EDF0',
    background:    '#F3F4F7',
    surface:       '#FFFFFF',
    text:          '#1C1E24',
    textMuted:     '#5A5E69',
    border:        '#ECEDF1',
  },
}

// ── Per-BUILD overrides ──────────────────────────────────────────────────────
// Everything that identifies a client comes from these VITE_BRAND_* variables,
// set per build (30.11.2026): the name, the greeting, the tab title, the logo,
// the favicon, the support address — and, optionally, the action colour (the
// three variables below; unset = the product palette, which is the approved v2
// design). The neutral and status colours are the product's, not a client's,
// and live in src/theme/palette.ts.
//
// ⚠️ Each variable is read BY NAME (01.12.2026). `const env = import.meta.env`
// made Vite inline the WHOLE env object into the bundle — every VITE_* variable
// defined in Vercel, used or not, readable by anyone who opens the site. That is
// how a key set as VITE_HADAS_API_KEY ended up public. Named reads inline only
// the value read. Never take `import.meta.env` as an object anywhere in src/.
const env = {
  VITE_BRAND_NAME:          import.meta.env.VITE_BRAND_NAME,
  VITE_BRAND_GREETING:      import.meta.env.VITE_BRAND_GREETING,
  VITE_BRAND_TAB_TITLE:     import.meta.env.VITE_BRAND_TAB_TITLE,
  VITE_BRAND_LOGO:          import.meta.env.VITE_BRAND_LOGO,
  VITE_BRAND_FAVICON:       import.meta.env.VITE_BRAND_FAVICON,
  VITE_BRAND_SUPPORT_EMAIL: import.meta.env.VITE_BRAND_SUPPORT_EMAIL,
  VITE_BRAND_PRIMARY:       import.meta.env.VITE_BRAND_PRIMARY,
  VITE_BRAND_PRIMARY_DARK:  import.meta.env.VITE_BRAND_PRIMARY_DARK,
  VITE_BRAND_ACTIVE_BG:     import.meta.env.VITE_BRAND_ACTIVE_BG,
} as Record<string, string | undefined>

export const brand: Brand = {
  ...defaults,
  appName:      env.VITE_BRAND_NAME     || defaults.appName,
  greetingName: env.VITE_BRAND_GREETING || defaults.greetingName,
  tabTitle:     env.VITE_BRAND_TAB_TITLE || defaults.tabTitle,
  logoPath:     env.VITE_BRAND_LOGO     || defaults.logoPath,
  faviconPath:  env.VITE_BRAND_FAVICON  || defaults.faviconPath,
  supportEmail: env.VITE_BRAND_SUPPORT_EMAIL || defaults.supportEmail,
  colors: {
    ...defaults.colors,
    primary:     env.VITE_BRAND_PRIMARY      || defaults.colors.primary,
    primaryDark: env.VITE_BRAND_PRIMARY_DARK || defaults.colors.primaryDark,
    activeBg:    env.VITE_BRAND_ACTIVE_BG    || defaults.colors.activeBg,
  },
}

export default brand
