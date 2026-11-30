import { useEffect, useMemo, useState } from 'react'
import { RefreshCw, ExternalLink } from 'lucide-react'
import { SectionCard } from '../ui/form'
import { Button } from '../ui/Button'
import { useMatchingJob } from '../../hooks/useMatchingJob'
import { usePaidMarks } from '../../hooks/usePaidMarks'
import { useInvoices } from '../../hooks/useInvoices'
import { useSuppliers } from '../../hooks/useSuppliers'
import { useNoteMatching } from '../orders/useNoteMatching'
import {
  openPaymentWork, explainDelivery, isOpenDelivery,
  PAY_WINDOW_BEFORE_DAYS, PAY_WINDOW_AFTER_DAYS, DN_WINDOW_DAYS,
  type OpenReason, type OpenReasonKind,
} from '../../lib/matching'
import { invoiceAsRow, paymentAsRow, deliveryAsRow } from '../../lib/supplierTimeline'
import { todayIso } from '../../lib/clock'
import { fmtILS } from '../../utils/pdf/pdfConfig'
import { STATUS } from '../../theme/status'
import { LinkPaymentDialog, MarkPaidDialog } from '../shared/PaidMark'
import type { NoteOpenIntent } from '../../lib/noteSources'
import type { Invoice } from '../../data/mockData'
import type { Payment } from '../../hooks/usePayments'

// ── Settings → התאמות (owner, 17.11.2026) ────────────────────────────────────
//
// The weekly job is back: it closes an invoice with a payment by supplier,
// amount and a near date — only when the pair is unique on both sides — and
// links delivery notes and credit notes as before. This tab is where she sees
// what it did NOT close, and why. Every reason comes from lib/matching.ts, the
// same functions the job itself runs on, so the list and the job cannot disagree.

const isoDay = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso || '—')
const HAIRLINE = 'var(--ds-border)'
const count = (n: number | undefined, one: string, many: string) => (n === 1 ? one : `${n ?? 0} ${many}`)

const REASON_LABEL: Record<OpenReasonKind, string> = {
  will_close: 'ייסגר בריצה הבאה',
  no_amount: 'אין מסמך באותו סכום',
  combined: 'כנראה מרוכז',
  partial: 'כנראה חלקי',
  far: 'תאריך רחוק',
  several: 'כמה מועמדים',
  rival: 'מתחרה על אותו מסמך',
  rejected: 'ביטלת בעבר',
  no_supplier: 'בלי ספק',
  zero: 'בלי סכום',
  recurring: 'סכום חוזר',
  bad_date: 'בלי תאריך תקין',
}
// Tone per reason: a decision of hers (amber), waiting for a document (grey), fine (green).
const REASON_TONE: Record<OpenReasonKind, { bg: string; fg: string }> = {
  will_close: STATUS.green,
  no_amount: { bg: 'var(--ds-tag-bg)', fg: 'var(--ds-text-2)' },
  zero: { bg: 'var(--ds-tag-bg)', fg: 'var(--ds-text-2)' },
  combined: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
  partial: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
  far: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
  several: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
  rival: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
  rejected: { bg: 'var(--ds-cat-indigo-bg)', fg: 'var(--ds-cat-violet)' },
  no_supplier: { bg: 'var(--ds-tint-error-2)', fg: 'var(--ds-st-error)' },
  bad_date: { bg: 'var(--ds-tint-error-2)', fg: 'var(--ds-st-error)' },
  recurring: { bg: 'var(--ds-tint-wait-2)', fg: 'var(--ds-st-wait)' },
}

/** The next Sunday 06:00 — today if the job has not run yet today. */
function nextSunday(today: string, lastRunAt: string | null): string {
  const d = new Date(`${today}T12:00:00`)
  let add = (7 - d.getDay()) % 7
  if (add === 0 && lastRunAt?.slice(0, 10) === today) add = 7
  d.setDate(d.getDate() + add)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

type Tab = 'payments' | 'invoices' | 'deliveries'
type Item = { id: string; kind: Tab; title: string; sub: string; date: string; amount: number; reason: OpenReason }

// Where she was when she opened a row (MATCH-01, 30.11): the reason chip and the
// scroll. Back remounts this screen; without it the filter she chose was gone —
// the same gap the ledger closed with placeBySupplier (MON-05). Read once.
let savedPlace: { tab: Tab; reason: OpenReasonKind | null; scrollY: number } | null = null

export default function MatchingCenter({ onNavigate, initialTab, onTabChange }: {
  onNavigate?: (intent: NoteOpenIntent) => void
  initialTab?: string
  onTabChange?: (tab: string) => void
}) {
  const job = useMatchingJob()
  const marks = usePaidMarks()
  const { data: invoices } = useInvoices()
  const dn = useNoteMatching()
  const { data: suppliers } = useSuppliers()
  // A supplier בהסדר תשלום is settled by the arrangement: its invoices already
  // read as paid and its balance is 0, so its unlinked invoices and payments are
  // not "open" work here (owner decision 17.11). Delivery notes still are.
  const arrangement = useMemo(() => new Set((suppliers as { id: string; paymentArrangement?: boolean }[]).filter(s => s.paymentArrangement).map(s => String(s.id))), [suppliers])
  const [tab, setTabState] = useState<Tab>(() => (initialTab === 'invoices' || initialTab === 'deliveries' ? initialTab : 'payments'))
  const setTab = (t: Tab) => { setTabState(t); onTabChange?.(t) }
  const [restored] = useState(() => {
    const p = savedPlace; savedPlace = null
    return p && p.tab === tab ? p : null
  })
  const [reasonFilter, setReasonFilter] = useState<OpenReasonKind | null>(restored?.reason ?? null)
  useEffect(() => {
    if (!restored) return
    const id = window.setTimeout(() => window.scrollTo(0, restored.scrollY), 60)
    return () => window.clearTimeout(id)
  }, [restored])
  const [run, setRun] = useState<{ busy: boolean; msg: string }>({ busy: false, msg: '' })
  const [toggleErr, setToggleErr] = useState('')
  const [linkFor, setLinkFor] = useState<Payment | null>(null)
  const [markFor, setMarkFor] = useState<Invoice | null>(null)
  const startDate = marks.startDate

  const invById = useMemo(() => new Map(invoices.map(i => [i.id, i])), [invoices])
  const payById = useMemo(() => new Map(marks.payments.map(p => [String(p.id), p])), [marks.payments])
  const noteById = useMemo(() => new Map(dn.notes.map(n => [n.id, n])), [dn.notes])

  const { lists: items, hidden: arrangementHidden } = useMemo(() => {
    const out: Record<Tab, Item[]> = { payments: [], invoices: [], deliveries: [] }
    if (!startDate) return { lists: out, hidden: { payments: 0, invoices: 0, deliveries: 0 } as Record<Tab, number> }
    const hidden: Record<Tab, number> = { payments: 0, invoices: 0, deliveries: 0 }
    const work = openPaymentWork({
      payments: marks.payments.map(paymentAsRow), invoices: invoices.map(invoiceAsRow),
      links: marks.links, rejects: job.rejects, startDate, autoOn: job.autoOn,
    })
    for (const w of work.payments) {
      const p = payById.get(String(w.row.id))
      if (!p) continue
      if (arrangement.has(String(w.row.supplier_id ?? ''))) { hidden.payments++; continue }
      out.payments.push({ id: p.id, kind: 'payments', title: p.supplier || 'ללא ספק', sub: [p.type, p.ref].filter(Boolean).join(' · '), date: p.date, amount: p.amount, reason: w.reason })
    }
    for (const w of work.invoices) {
      const i = invById.get(String(w.row.id))
      if (!i) continue
      if (arrangement.has(String(i.supplierId ?? ''))) { hidden.invoices++; continue }
      out.invoices.push({ id: i.id, kind: 'invoices', title: i.supplier, sub: `חשבונית ${i.invoiceNumber || '—'}`, date: i.invoiceDate ?? '', amount: Number(i.amount) || 0, reason: w.reason })
    }
    // EVERY note goes to the rule (as the job sees them: a shell's invoice_id
    // takes its invoice); only the listed ones are filtered.
    const allNoteRows = dn.notes.map(deliveryAsRow)
    const noteRows = dn.notes.filter(n => n.stage !== 'awaiting_goods' && !n.isDuplicate).map(deliveryAsRow)
    const invRows = dn.invoices.map(invoiceAsRow)
    for (const r of noteRows) {
      if (!isOpenDelivery(r, dn.dnLinks, startDate)) continue
      const n = noteById.get(String(r.id))
      if (!n) continue
      out.deliveries.push({
        id: n.id, kind: 'deliveries', title: n.supplierName, sub: `תעודה ${n.noteNumber || '—'}`, date: n.isoDate, amount: n.amount,
        reason: explainDelivery(r, { notes: allNoteRows, invoices: invRows, links: dn.dnLinks, startDate }),
      })
    }
    for (const k of Object.keys(out) as Tab[]) out[k].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    return { lists: out, hidden }
  }, [arrangement, startDate, marks.payments, marks.links, invoices, job.rejects, job.autoOn, payById, invById, dn.notes, dn.invoices, dn.dnLinks, noteById])

  const list = items[tab]
  // While the switch is off nothing "closes next run" — it is just a clear match.
  const labelOf = (k: OpenReasonKind) => (k === 'will_close' && !job.autoOn && tab !== 'deliveries' ? 'התאמה ברורה' : REASON_LABEL[k])
  const counts = useMemo(() => {
    const m = new Map<OpenReasonKind, number>()
    for (const it of list) m.set(it.reason.kind, (m.get(it.reason.kind) ?? 0) + 1)
    return m
  }, [list])
  const shown = reasonFilter ? list.filter(it => it.reason.kind === reasonFilter) : list

  /** A related document, named the way she knows it. */
  const relatedLabel = (r: Record<string, unknown>): string => {
    const id = String(r.id ?? '')
    const inv = invById.get(id) ?? dn.invoices.find(i => i.id === id)
    if (inv) return `חשבונית ${inv.invoiceNumber || '—'} · ${isoDay(inv.invoiceDate ?? '')} · ${fmtILS(inv.amount)}`
    const p = payById.get(id)
    if (p) return `${p.type || 'תשלום'} · ${isoDay(p.date)} · ${fmtILS(p.amount)}`
    const n = noteById.get(id)
    if (n) return `תעודה ${n.noteNumber || '—'} · ${isoDay(n.isoDate)} · ${fmtILS(n.amount)}`
    return ''
  }

  async function onRun() {
    setRun({ busy: true, msg: '' })
    try {
      const res = await job.runNow()
      setRun({ busy: false, msg: res?.reason === 'no_start_date'
        ? 'לא נקבע תאריך תחילת מעקב — לא הותאם דבר'
        : `הריצה הסתיימה — נסגרו ${count(res?.payments, 'תשלום אחד', 'תשלומים')}, ${count(res?.deliveries, 'תעודת משלוח אחת', 'תעודות משלוח')} ו${count(res?.credits, 'זיכוי אחד', 'זיכויים')}` })
    } catch (e) {
      setRun({ busy: false, msg: e instanceof Error ? e.message : 'ההרצה נכשלה' })
    }
  }

  const tabs: [Tab, string][] = [['payments', 'תשלומים שלא שויכו'], ['invoices', 'חשבוניות שלא סומנו שולם'], ['deliveries', 'תעודות משלוח פתוחות']]

  return (
    <div className="space-y-5" data-testid="matching-center">
      <SectionCard title="סגירה שבועית אוטומטית">
        <p className="text-sm text-gray-500 mb-3" style={{ lineHeight: 1.7 }}>
          פעם בשבוע, ביום ראשון ב-06:00, המערכת סוגרת לבד מה שאין בו ספק:
        </p>
        <ul className="text-sm text-gray-700 mb-3" style={{ lineHeight: 1.8, paddingInlineStart: 18, listStyle: 'disc' }}>
          <li><b>תשלום ↔ חשבונית</b> — אותו ספק, אותו סכום עד האגורה, והתשלום עד {PAY_WINDOW_BEFORE_DAYS} ימים אחרי החשבונית (או עד {PAY_WINDOW_AFTER_DAYS} ימים לפניה).</li>
          <li><b>תעודת משלוח ↔ חשבונית</b> — אותו ספק, אותו סכום, עד {DN_WINDOW_DAYS} ימים בין התאריכים.</li>
          <li><b>זיכוי ↔ החזרה</b> — אותו ספק ואותו סכום.</li>
        </ul>
        <p className="text-sm text-gray-500 mb-3" style={{ lineHeight: 1.7 }}>
          נסגר רק כשיש התאמה <b>אחת</b> משני הצדדים. אם יש שתי חשבוניות או שני תשלומים שמתאימים — לא נסגר כלום, והפריט מופיע למטה עם הסיבה.
          ספק שמחייב את אותו סכום שוב ושוב (שכירות, ליסינג, מנוי) לא נסגר אוטומטית — המערכת לא מנחשת לאיזה חודש התשלום שייך.
          שיוך אוטומטי מסומן <b>"אוטומטי"</b>, ואפשר לבטל אותו. זוג שביטלת לא ישויך שוב לבד.
        </p>
        <div className="flex items-center gap-3 flex-wrap rounded-xl border p-3" style={{ borderColor: HAIRLINE }}>
          <button type="button" role="switch" aria-checked={job.autoOn} aria-label="סגירה אוטומטית של תשלומים"
            onClick={() => { setToggleErr(''); job.saveAutoOn(!job.autoOn).catch(e => setToggleErr(e instanceof Error ? e.message : 'השמירה נכשלה')) }}
            className="relative flex-shrink-0 rounded-full"
            style={{ width: 52, height: 30, background: job.autoOn ? 'var(--brand-primary)' : 'var(--ds-border)', border: 'none', cursor: 'pointer', margin: '7px 0' }}>
            <span className="absolute rounded-full bg-white shadow" style={{ width: 22, height: 22, top: 4, right: job.autoOn ? 4 : 26, transition: 'right .15s' }} />
          </button>
          <div className="flex-1" style={{ minWidth: 180 }}>
            <p className="text-sm font-semibold text-gray-800">סגירה אוטומטית של תשלומים {job.autoOn ? 'פעילה' : 'כבויה'}</p>
            <p className="text-xs text-gray-500 mt-0.5">
              {job.autoOn ? 'כשכבוי — תשלומים נסגרים רק ידנית. תעודות וזיכויים ממשיכים לפי ההגדרות שלהם.' : 'הריצה השבועית לא תשייך תשלומים. אפשר לשייך ידנית מכאן או ממסך התשלומים.'}
            </p>
          </div>
        </div>
        {toggleErr && <p className="text-sm mt-2" style={{ color: 'var(--ds-st-error)' }}>{toggleErr}</p>}
        <div className="flex items-center gap-3 flex-wrap mt-3">
          <div className="text-sm text-gray-700" style={{ lineHeight: 1.7 }}>
            {job.lastRun
              ? <>הריצה האחרונה: <b>{isoDay(job.lastRun.at)} {job.lastRun.at.slice(11, 16)}</b> — נסגרו {job.lastRun.payments} תשלומים, {job.lastRun.deliveries} תעודות, {job.lastRun.credits} זיכויים.</>
              : 'עוד לא הייתה ריצה.'}
            <br />הריצה הבאה: <b>יום ראשון {nextSunday(todayIso(), job.lastRun?.at ?? null)}, 06:00</b>
          </div>
          <Button variant="outline" style={{ minHeight: 44, marginInlineStart: 'auto' }} disabled={run.busy || !startDate} onClick={() => void onRun()}>
            <RefreshCw className="w-4 h-4" />
            {run.busy ? 'מריצה…' : 'הרץ עכשיו'}
          </Button>
        </div>
        {run.msg && <p className="text-sm mt-2" role="status" style={{ color: 'var(--ds-text)' }}>{run.msg}</p>}
      </SectionCard>

      <SectionCard title="מה נשאר פתוח, ולמה">
        {!startDate ? (
          <p className="text-sm rounded-xl px-3 py-2" style={{ background: 'var(--ds-tint-wait-2)', color: 'var(--ds-st-wait)' }}>
            לא נקבע תאריך תחילת מעקב התאמות (למעלה) — עד שייקבע, שום דבר לא נסגר ואין כאן מה להציג.
          </p>
        ) : (<>
          <p className="text-sm text-gray-500 mb-3">מתאריך {isoDay(startDate)}. כל פריט עם הסיבה שבגללה לא נסגר.</p>
          {arrangementHidden[tab] > 0 && (
            <p className="text-xs text-gray-500 mb-3" data-testid="arrangement-hidden">
              {arrangementHidden[tab] === 1 ? 'פריט אחד' : `${arrangementHidden[tab]} פריטים`} של ספקים בהסדר תשלום לא מוצגים — ההסדר סוגר אותם.
            </p>
          )}
          <div role="tablist" className="flex gap-2 flex-wrap mb-3">
            {tabs.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k}
                onClick={() => { setTab(k); setReasonFilter(null) }}
                className="rounded-xl text-sm font-semibold"
                style={{ minHeight: 44, padding: '0 14px', border: `1.5px solid ${tab === k ? 'var(--brand-primary)' : HAIRLINE}`, background: tab === k ? 'var(--brand-active-bg)' : 'white', color: tab === k ? 'var(--brand-primary)' : 'var(--ds-text)', cursor: 'pointer', fontFamily: 'inherit' }}>
                {label} ({items[k].length})
              </button>
            ))}
          </div>
          {list.length > 0 && (
            <div className="flex gap-1.5 flex-wrap mb-3" aria-label="סינון לפי סיבה">
              {[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => (
                <button key={k} type="button" aria-pressed={reasonFilter === k}
                  onClick={() => setReasonFilter(reasonFilter === k ? null : k)}
                  style={{ fontSize: 12, fontWeight: 700, padding: '0 10px', minHeight: 36, borderRadius: 8, border: reasonFilter === k ? `2px solid ${REASON_TONE[k].fg}` : '2px solid transparent', background: REASON_TONE[k].bg, color: REASON_TONE[k].fg, cursor: 'pointer', fontFamily: 'inherit' }}>
                  {labelOf(k)} · {n}
                </button>
              ))}
            </div>
          )}
          {shown.length === 0 ? (
            <p className="text-sm text-gray-400 py-6 text-center">
              {tab === 'payments' ? 'כל התשלומים משויכים' : tab === 'invoices' ? 'כל החשבוניות מסומנות שולם' : 'אין תעודות משלוח פתוחות'}
            </p>
          ) : (
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: HAIRLINE }}>
              {shown.map(it => {
                const tone = REASON_TONE[it.reason.kind]
                const rel = it.reason.related.map(relatedLabel).filter(Boolean).slice(0, 4)
                return (
                  <div key={it.id} data-testid="open-item" className="flex flex-wrap items-start gap-x-3 gap-y-1.5 border-b last:border-b-0" style={{ padding: '12px 14px', borderColor: 'var(--ds-row-line)' }}>
                    <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                      <div className="text-sm font-bold text-gray-800">{it.title} · {fmtILS(it.amount)}</div>
                      <div className="text-xs text-gray-500">{[it.sub, isoDay(it.date)].filter(Boolean).join(' · ')}</div>
                    </div>
                    <div style={{ flex: '2 1 260px', minWidth: 0 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 7, background: tone.bg, color: tone.fg, whiteSpace: 'nowrap' }}>{labelOf(it.reason.kind)}</span>
                      <div className="text-sm text-gray-700 mt-1" data-testid="reason-text">{it.reason.text}</div>
                      {rel.length > 0 && <div className="text-xs text-gray-500 mt-0.5">{rel.join(' | ')}</div>}
                    </div>
                    <div className="flex items-center gap-1 flex-wrap" style={{ flex: '0 0 auto' }}>
                      {it.kind === 'payments' && (
                        <Button variant="outline" style={{ minHeight: 40 }} onClick={() => setLinkFor(payById.get(it.id) ?? null)}>שייכי לחשבונית</Button>
                      )}
                      {it.kind === 'invoices' && (
                        <Button variant="outline" style={{ minHeight: 40 }} onClick={() => setMarkFor(invById.get(it.id) ?? null)}>סמני שולם</Button>
                      )}
                      {onNavigate && (
                        <button type="button" title="פתיחה במסך שלו"
                          onClick={() => { savedPlace = { tab, reason: reasonFilter, scrollY: window.scrollY }; onNavigate(it.kind === 'payments' ? { page: 'payments', paymentOpenId: it.id }
                            : it.kind === 'invoices' ? { page: 'invoices', invoiceSelectedId: it.id }
                            : { page: 'delivery-notes', deliverySelectedId: it.id }) }}
                          className="inline-flex items-center gap-1 text-sm font-semibold"
                          style={{ minHeight: 40, padding: '0 10px', background: 'none', border: 'none', color: 'var(--brand-primary)', cursor: 'pointer', fontFamily: 'inherit' }}>
                          <ExternalLink className="w-4 h-4" /> פתיחה
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>)}
      </SectionCard>
      {linkFor && <LinkPaymentDialog payment={linkFor} invoices={invoices} marks={marks} onClose={() => setLinkFor(null)} />}
      {markFor && <MarkPaidDialog invoice={markFor} marks={marks} onClose={() => setMarkFor(null)} />}
    </div>
  )
}
