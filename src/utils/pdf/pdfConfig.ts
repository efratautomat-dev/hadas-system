import { hex } from '../../theme/palette'
import { brand } from '../../brand.config'
import { printHtml } from '../../lib/native'

// PDFs render as standalone HTML in a print window where CSS variables aren't
// available, so they read the brand color as a REAL hex straight from the config
// (not var(--brand-*)). Rebranding brand.config.ts reskins the PDF header too.
export const PDF_BRAND       = brand.colors.primary
export const PDF_BRAND_LIGHT = brand.colors.activeBg
export const PDF_DIVIDER     = hex('--ds-border')
export const PDF_GRAY_1      = hex('--ds-text')
export const PDF_GRAY_4      = hex('--ds-text-2')
export const PDF_GRAY_5      = hex('--ds-muted')

export function getPdfLogoUrl(): string {
  // Same source as the rest of the app — the brand config's logoPath. Resolved to
  // an absolute URL because PDFs render in a standalone print window.
  return `${window.location.origin}${brand.logoPath}`
}

export function fmtILS(n: number | null | undefined): string {
  return '₪' + (n ?? 0).toLocaleString('he-IL')
}

export function todayHebrew(): string {
  return new Date().toLocaleDateString('he-IL', {
    year: 'numeric', month: 'long', day: 'numeric',
  })
}

export const PDF_BASE_CSS = `
  * { box-sizing: border-box; font-family: 'Heebo', Arial, sans-serif; margin: 0; padding: 0; }
  body { padding: 18mm 20mm; color: ${hex('--ds-text')}; direction: rtl; background: white; font-size: 14px; line-height: 1.5; }
  @page { size: A4; margin: 0; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  .hdr { display: flex; align-items: flex-start; justify-content: space-between; padding-bottom: 14px; margin-bottom: 22px; border-bottom: 2px solid ${PDF_BRAND}; }
  .logo { height: 50px; object-fit: contain; }
  .doc-title { font-size: 26px; font-weight: 900; color: ${PDF_BRAND}; }
  .doc-sub { font-size: 13px; color: ${hex('--ds-text-2')}; margin-top: 3px; }
  .sec { margin-bottom: 20px; }
  .sec-title { font-size: 10px; font-weight: 700; color: ${PDF_BRAND}; letter-spacing: 0.1em; text-transform: uppercase; margin-bottom: 10px; padding-bottom: 5px; border-bottom: 1px solid ${hex('--ds-border')}; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .grid3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 14px; }
  .grid4 { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 14px; }
  .lbl { font-size: 11px; color: ${hex('--ds-muted')}; font-weight: 600; margin-bottom: 2px; }
  .val { font-size: 14px; color: ${hex('--ds-text')}; font-weight: 500; }
  .footer { margin-top: 28px; padding-top: 10px; border-top: 1px solid ${hex('--ds-border')}; font-size: 11px; color: ${hex('--ds-muted')}; text-align: center; }
`

export function escHtml(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

// Every generated document in the app prints through here — returns, statements,
// the goods sheet and the supplier ledger. In the browser that is still the popup
// window it always was; on the tablet the Android WebView cannot print at all, so
// `printHtml` hands the document to Chrome instead. Callers are unchanged.
export function openPrintWindow(html: string): void {
  printHtml(html)
}
