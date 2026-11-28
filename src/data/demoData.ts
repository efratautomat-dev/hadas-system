// ─── DEMO DATA ADAPTER ───────────────────────────────────────────────────────
// Reads the curated, 100% fictitious demo-seed.json from the project root and
// maps every record into the *DB-column shape* that the existing data hooks
// (useSuppliers / useInvoices / usePayments / useReturns / useStatements /
// useAlerts / useDeliveryNotes / useEmployees) already know how to consume.
//
// Because the hooks map snake_case DB columns → camelCase UI fields, we emit rows
// in that same snake_case shape so the real mapping logic runs untouched — no
// component or hook is modified for demo mode.
//
// The seed file itself is the single source of truth and is NEVER edited here.
// The only place this adapter goes beyond a pure field-rename is documented inline
// (the duplicate-invoice pair, which materialises exactly the scenario the seed's
// own "חשבונית כפולה" alert describes, and a small set of delivery notes derived
// from seed suppliers so the dashboard doesn't fall back to unrelated legacy mock).

import seed from '../../demo-seed.json'
import { vatRateFor } from '../lib/vat'
import { matchDeliveries, matchPayments, autoMatchPayments, returnForCredit, ambiguousCreditAlert, RETURN_CREDITED_STATUS, MATCHING_LAST_RUN_KEY, type InvoicePaymentLink, type StatementCheck } from '../lib/matching'

type Row = Record<string, unknown>

// Origin-based URL to the bundled sample document, used so the in-app PDF/preview
// modal renders a real page without any Supabase Storage call.
const demoDoc = (file: string) =>
  (typeof window !== 'undefined' ? window.location.origin : '') + '/demo/' + file

const DOC_URL = demoDoc('sample-invoice.html')

// ── lookups ──────────────────────────────────────────────────────────────────
const nameToId: Record<string, string> = {}
for (const s of seed.suppliers) nameToId[s.name] = s.id

// ── free-text notes scattered across the demo dataset ────────────────────────
// The supplier notes panel collects every note the system already holds about a
// supplier — from the supplier card, a payment, a return, a statement — and
// shows them in one column (see src/lib/noteSources.ts). The seed carries a
// statement note but nothing on the other three, so the demo showed an empty
// feature. These fill that in on ONE supplier (sup_01), which already has a
// payment, a return and a resolved statement, so the walkthrough can show all
// four sources side by side. Fictitious, like the rest of the seed.
const DEMO_SUPPLIER_NOTES: Record<string, string> = {
  sup_01: 'משלוחים ימי ב׳ ו‑ה׳ בבוקר בלבד. איש קשר: יעל, שלוחה 3. חשבוניות נשלחות מכתובת ההנהלה ולא מהמחסן.',
}
const DEMO_PAYMENT_NOTES: Record<string, string> = {
  pay_01: 'שולם בהעברה אחרי שהצ׳ק הראשון בוטל בטעות. אסמכתא חדשה נשלחה ליעל באותו יום.',
}
const DEMO_RETURN_DETAILS: Record<string, string> = {
  ret_01: 'שני גלילים עם פגם ארוג לרוחב כל היריעה. הנהג לקח בחזרה, זיכוי הובטח לחודש הבא.',
}

// ── suppliers ────────────────────────────────────────────────────────────────
// useSuppliers reads: id, name, hp, contact, opening_balance, email, phone, category
const suppliers: Row[] = seed.suppliers.map((s) => ({
  id: s.id,
  name: s.name,
  hp: s.tax_id,
  contact: '',
  email: s.email,
  phone: s.phone,
  category: s.category,
  opening_balance: 0,
  notes: DEMO_SUPPLIER_NOTES[s.id] ?? '',
}))

// ── invoices ─────────────────────────────────────────────────────────────────
// The seed's "חשבונית כפולה" alert states invoice 4471 from "הדפסות רימון" was
// ingested twice. We materialise that exact pair by aligning two existing seed
// invoices from that supplier (inv_025 / inv_026) onto invoice number 4471 and
// flagging both — making the dataset internally consistent so the duplicate
// comparison modal is demonstrable. No invoices are added or removed.
const DUP_PAIR = new Set(['inv_025', 'inv_026'])

// ── the approval gate, in the demo ───────────────────────────────────────────
// One invoice held for the owner's decision, so the gate is visible without an
// ingest run. inv_018 (טקסטיל הגליל, ₪27,030 → ₪22,907 pre-VAT) is a real seed
// row and clears the seeded ₪20,000 threshold on its own arithmetic — no figure
// was invented to make the demo work. It also sits on the supplier that carries
// the notes demo, so one screen shows both features.
const DEMO_AWAITING_APPROVAL = new Set(['inv_018'])

// ── the goods pipeline's own gate, in the demo ───────────────────────────────
// A DIFFERENT question from the threshold above and resolved on a different screen,
// so the demo has to show that a supplier can carry both marks at once without the
// reader having to guess which "approval" is meant. Everything else is stamped
// approved — matching the migration, which backfills every invoice that predates the
// pipeline. Without that, the whole history would wear the mark and it would say
// nothing.
//
// inv_001 is the OTHER invoice on טקסטיל הגליל, the supplier that already carries the
// threshold row (inv_018) — so one ledger shows the orange mark, the violet mark and
// both banners at once, which is the case worth being able to look at.
// Invoices filed but not yet approved into the ledger.
//
// Spread across several suppliers ON PURPOSE: with one, the banner and the row
// mark appear on exactly one supplier card and every other card looks like the
// feature is missing. A dataset that under-represents a state teaches that the
// state does not exist.
//
// ⚠️ DELIVERIES_AWAITING is not decoration — it is the half that kept getting
// forgotten. A delivery sitting at `awaiting_approval` and an invoice stamped
// `ledger_approved_at` are two descriptions of ONE fact, and here they were two
// hand-kept lists: הדפסות רימון showed goods waiting for approval while its
// ledger showed nothing pending, because dn_04's invoice was not in this set.
// The API keeps the two in step in production; the seed has to do it on purpose.
// Listed by delivery so adding a waiting delivery cannot silently skip its invoice.
const DELIVERIES_AWAITING_APPROVAL = ['inv_025'] as const
const DEMO_AWAITING_LEDGER = new Set<string>([
  'inv_001', 'inv_006', 'inv_012', 'inv_018',
  ...DELIVERIES_AWAITING_APPROVAL,
])

// A remark on ONE invoice. Same supplier as the notes/gate demos, so a single
// supplier screen shows every feature at once — and so the collected feed has an
// invoice row in it alongside the payment, return, statement and card notes.
const DEMO_INVOICE_NOTES: Record<string, string> = {
  inv_018: 'הספק חייב 400 מטר וסיפק 380. סוכם זיכוי על ההפרש — לא לאשר לתשלום עד שהזיכוי מגיע.',
}

// ── When a document ENTERED, not only when it was dated ─────────────────────
// Real invoices arrive by mail a few days after their date, and payments are
// typed in after they were made. With every row entered on its own date, the
// ledger's two orders ("פעילות אחרונה" / "תאריך ביצוע + יתרה") were identical
// and the toggle looked dead (owner, 28.11 MON-05 / NEW-01). A fixed 0–4 day lag
// per row, never past 14.06 — the seeded "תואם" check of 15.06 must stay matched.
const ENTRY_CAP = '2026-06-14'
function enteredOn(date: string, id: string, hour: string): string {
  const lag = [...id].reduce((a, c) => a + c.charCodeAt(0), 0) % 5
  if (!lag || date >= ENTRY_CAP) return `${date}T${hour}`
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + lag)
  const iso = d.toISOString().slice(0, 10)
  return `${iso < ENTRY_CAP ? iso : ENTRY_CAP}T${hour}`
}

const invoices: Row[] = seed.invoices.map((inv) => {
  const isDup = DUP_PAIR.has(inv.id)
  // Split at the rate in force on the invoice's own date (17% → 18% on 1.1.2025).
  const before = Math.round(inv.amount / (1 + vatRateFor(inv.date)))
  return {
    id: inv.id,
    invoice_number: isDup ? '4471' : inv.number,
    invoice_date: inv.date,
    received_at: enteredOn(inv.date, inv.id, '09:00:00'),
    total_amount: inv.amount,
    amount_before_vat: before,
    vat_amount: inv.amount - before,
    supplier_id: inv.supplier_id,
    supplier_name: inv.supplier_name,
    category: inv.category,
    status: inv.status,
    is_duplicate: isDup,
    has_error: false,
    awaiting_approval: DEMO_AWAITING_APPROVAL.has(inv.id),
    // A TIMESTAMP, not a flag — absence is the pending state (see isAwaitingLedgerApproval).
    ledger_approved_at: DEMO_AWAITING_LEDGER.has(inv.id) ? null : `${inv.date}T10:00:00`,
    notes: DEMO_INVOICE_NOTES[inv.id] ?? '',
    storage_url: DOC_URL,
    drive_file_link: DOC_URL,
    // Real invoices carry a month-folder link (ingest files them by year/month);
    // without it the "תיקיית החודש" button in the document pane never showed.
    drive_folder_link: DOC_URL,
    sender_name: inv.supplier_name,
    email_sender: nameToId[inv.supplier_name] ? `${inv.supplier_id}@demo.co.il` : '',
    email_subject: `חשבונית ${isDup ? '4471' : inv.number} — ${inv.supplier_name}`,
  }
})

// ── payments ─────────────────────────────────────────────────────────────────
// usePayments reads: payment_type, payment_date, reference, value_date, amount,
// status, supplier_id, bizbox_exported_at, created_at
const payments: Row[] = seed.payments.map((p) => ({
  id: p.id,
  supplier_id: nameToId[p.supplier_name] ?? '',
  amount: p.amount,
  payment_type: p.method,
  payment_date: p.date,
  value_date: p.date,
  reference: p.invoice_id,
  notes: DEMO_PAYMENT_NOTES[p.id] ?? '',
  status: 'paid',
  bizbox_exported_at: null,
  created_at: enteredOn(p.date, p.id, '08:00:00'),
}))

// ── returns ──────────────────────────────────────────────────────────────────
// useReturns reads DB columns; ReturnStatus is one of אושר|בטיפול|נדחה, so the
// seed's Hebrew lifecycle labels are mapped onto that union.
// ── payments still to leave the bank ─────────────────────────────────────────
// The seed's payments are all history (status paid), so the home screen's "today
// and tomorrow" had nothing to say. Three payments written and not yet cleared,
// dated around the demo's own today (src/lib/clock.ts → 2026-06-17): one today,
// one tomorrow, one later in the week. Fictitious, like the rest.
//
// ⚠️ Pending payments COUNT in the ledger (only cancelled ones do not), so none of
// these sits on a supplier that has a statement in the seed — a payment added to
// תוויות פלוס would turn its `תואם` statement into a gap nobody made.
const pendingPayments: Row[] = [
  { id: 'pay_p1', supplier_id: 'sup_07', amount: 3110, payment_type: 'צ׳ק', payment_date: '2026-06-01', value_date: '2026-06-17',
    reference: 'CHK-30411', notes: '', status: 'paid', bizbox_exported_at: null, created_at: '2026-06-01T08:00:00' },
  { id: 'pay_p2', supplier_id: 'sup_04', amount: 8240, payment_type: 'צ׳ק', payment_date: '2026-06-02', value_date: '2026-06-18',
    reference: '', notes: '', status: 'paid', bizbox_exported_at: null, created_at: '2026-06-02T08:00:00' },
  { id: 'pay_p3', supplier_id: 'sup_06', amount: 12400, payment_type: 'העברה בנקאית', payment_date: '2026-06-10', value_date: '2026-06-22',
    reference: 'TRF-88213', notes: '', status: 'paid', bizbox_exported_at: null, created_at: '2026-06-10T08:00:00' },
]

const RETURN_STATUS: Record<string, string> = {
  'הסתיים': 'אושר',
  'ממתין לזיכוי': 'בטיפול',
}
const returns: Row[] = seed.returns.map((r) => ({
  id: r.id,
  supplier_id: nameToId[r.supplier_name] ?? '',
  date: r.date,
  amount: r.amount,
  reason: r.reason,
  detail: DEMO_RETURN_DETAILS[r.id] ?? '',
  invoice_id: null,
  status: RETURN_STATUS[r.status] ?? 'בטיפול',
  employee_id: null,
  created_by: 'דנה לוי',
  drive_file_link: r.credit_note_number ? DOC_URL : '',
  supplier_credit_note_number: r.credit_note_number,
  supplier_credit_note_date: r.credit_note_date,
  supplier_credit_note_amount: r.credit_note_amount,
}))

// ── vendor_statements ────────────────────────────────────────────────────────
// useStatements reads: supplier_id, month, our_balance, vendor_balance, diff,
// status, uploaded_at, storage_url, drive_file_link, email_sender, match_method
// (+ resolution_notes — the manager's reconciliation note).
//
// `closing_balance` is what the SUPPLIER's document says. `our_balance` is left
// to the screen, which recomputes it live from these same invoices/payments via
// the shared ledger engine — so the demo can never show a figure the seed's own
// rows don't produce. Each statement's document is a bundled HTML page under
// public/demo/ whose rows add up to exactly that closing balance; the seed's
// `_why` field records what explains each gap.
const vendor_statements: Row[] = seed.vendor_statements.map((v) => ({
  id: v.id,
  // An empty supplier_name is an ORPHAN — arrived with no supplier match at all.
  supplier_id: v.supplier_name ? nameToId[v.supplier_name] ?? '' : '',
  month: v.period,
  our_balance: 0,
  vendor_balance: v.closing_balance,
  diff: 0,
  status: v.status,
  uploaded_at: v.uploaded_at,
  storage_url: demoDoc(v.document),
  drive_file_link: null,
  email_sender: v.email_sender,
  match_method: v.match_method,
  resolution_notes: v.resolution_notes,
}))

// ── alerts ───────────────────────────────────────────────────────────────────
// useAlerts reads: id, type, created_at, message, status, payload (or details).
// Alert.supplier is taken from payload.typedSupplierName; routing keys come from
// payload (existingInvoiceId / supplierId / supplierName). Seed types are kept
// verbatim; 'supplier_incomplete' gets a badge via the demo-safe config entry
// added in Alerts.tsx. The duplicate alert points at one half of the 4471 pair.
const ALERT_DATE: Record<string, string> = {
  al_01: '2026-06-12',
  al_02: '2026-06-11',
  al_03: '2026-06-10',
  al_04: '2026-06-09',
  al_05: '2026-06-08',
}
const ALERT_STATUS: Record<string, string> = {
  al_01: 'unread',
  al_02: 'unread',
  al_03: 'unread',
  al_04: 'read',
  al_05: 'unread',
}
function alertPayload(a: (typeof seed.alerts)[number]): Row {
  switch (a.type) {
    case 'invoice_duplicate':
      return {
        typedSupplierName: 'הדפסות רימון',
        existingInvoiceId: 'inv_026',
        invoiceNumber: '4471',
        supplierId: 'sup_03',
      }
    case 'supplier_incomplete':
      return { typedSupplierName: 'חוטי זוהר', supplierId: a.entity_id ?? '' }
    case 'unmatched_credit_note':
      return { typedSupplierName: 'מכבסת היוקרה', supplierName: 'מכבסת היוקרה', supplierId: 'sup_09' }
    case 'invoice_old_date':
      return { existingInvoiceId: a.entity_id ?? '', invoiceId: a.entity_id ?? '' }
    default:
      return {}
  }
}
const alerts: Row[] = [
  ...seed.alerts.map((a) => ({
    id: a.id,
    type: a.type,
    created_at: ALERT_DATE[a.id] ?? '2026-06-08',
    message: a.detail,
    status: ALERT_STATUS[a.id] ?? 'unread',
    resolved: false,
    payload: alertPayload(a),
  })),
  // The approval gate's alert, for the invoice held above. Its payload carries
  // everything the decision popup shows, exactly as ingest writes it — the point
  // of that payload is that the owner never has to go looking for a figure, and
  // a demo with half of it would hide the part worth demonstrating.
  {
    id: 'alert_approval_01',
    type: 'invoice_approval_required',
    created_at: '2026-04-17',
    title: 'חשבונית גדולה — נדרש אישור',
    message: 'חשבונית 2491 מ-טקסטיל הגליל בע״מ על ₪22,907 לפני מע״מ עברה את סף האישור (₪20,000). נא לאשר או לדחות.',
    status: 'unread',
    resolved: false,
    payload: {
      gmailMessageId:  'demo-msg-inv-018',
      invoiceId:       'inv_018',
      supplierId:      'sup_01',
      supplierName:    'טקסטיל הגליל בע"מ',
      invoiceNumber:   '2491',
      invoiceDate:     '2026-04-17',
      amountBeforeVat: 22907,
      vatAmount:       4123,
      totalAmount:     27030,
      threshold:       20000,
      isCreditNote:    false,
      category:        'בדים',
      lineItems:       'בד כותנה סרוק — 400 מטר\nבד ג׳ינס כבד — 120 מטר',
      driveFileLink:   DOC_URL,
      storageUrl:      DOC_URL,
      subject:         'חשבונית 2491 — טקסטיל הגליל בע"מ',
      from:            'office1@textil.co.il',
      messageLink:     '',
    },
  },
]

// ── delivery_notes ───────────────────────────────────────────────────────────
// The seed has no delivery notes, but the dashboard shows a "תעודות משלוח" card
// and useDeliveryNotes falls back to unrelated legacy mock data on an empty
// result — which would put off-brand names on screen. So we derive a few notes
// straight from seed suppliers/invoices to keep everything consistent.
//
// The screen's PRIMARY split is derived: a row with a `gmail_message_id` is
// "מסמכים שהגיעו" (email), one without is a manual goods receipt — and the screen
// OPENS on the email view. Every row here used to be manual, so the demo's delivery
// notes screen opened on an empty tab, and the demo could not exercise the value
// email ingest actually writes (`status: 'pending_match'`) — which is how that value
// stayed mis-bucketed and invisible in production without the demo ever noticing.
// dn_05/dn_06 mirror a real ingested note: gmail id, storage doc, no Drive link.
const delivery_notes: Row[] = [
  { id: 'dn_01', supplier_id: 'sup_02', supplier_name: 'אריזות שקד',       date: '2026-06-03', amount: 7700,  status: 'pending',       invoice_id: null,      drive_file_link: DOC_URL },
  { id: 'dn_02', supplier_id: 'sup_07', supplier_name: 'חוטי זוהר',        date: '2026-06-06', amount: 21400, status: 'pending',       invoice_id: null,      drive_file_link: DOC_URL },
  { id: 'dn_03', supplier_id: 'sup_04', supplier_name: 'סיטונאות אופיר',   date: '2026-06-02', amount: 5850,  status: 'archived',      invoice_id: 'inv_033', drive_file_link: DOC_URL, stage: 'in_ledger' },
  { id: 'dn_04', supplier_id: 'sup_03', supplier_name: 'הדפסות רימון',     date: '2026-06-11', amount: 7190,  status: 'archived',      invoice_id: 'inv_025', drive_file_link: DOC_URL, stage: 'awaiting_approval' },
  { id: 'dn_05', supplier_id: 'sup_02', supplier_name: 'אריזות שקד',       date: '2026-06-09', amount: 4310,  status: 'pending_match', invoice_id: null,      drive_file_link: null, storage_url: DOC_URL, note_number: '84120', gmail_message_id: 'demo-msg-dn-05', source_email: 'orders@shaked-demo.co.il' },
  { id: 'dn_06', supplier_id: 'sup_07', supplier_name: 'חוטי זוהר',        date: '2026-06-12', amount: 9640,  status: 'pending_match', invoice_id: null,      drive_file_link: null, storage_url: DOC_URL, note_number: '2260114', gmail_message_id: 'demo-msg-dn-06', source_email: 'mail@zohar-demo.co.il' },
  // The inverse case (§6.4) — an invoice arrived and the goods never did. Without
  // one of these the red step and its alert dot are unreachable in the demo.
  // ── Rows an ORDER opened ────────────────────────────────────────────────────
  // An order opens its pipeline the moment it is placed, so a waiting order IS a
  // row here. Seeded explicitly because the demo dataset predates that rule, and
  // without them the goods list showed no orders at all — which is exactly what it
  // would look like if the feature were broken.
  //
  // `note_number` empty and `intake_source: 'order'` together say "no delivery has
  // happened yet", so this can never be read as goods that arrived.
  { id: 'dn_o1', supplier_id: 'sup_05', supplier_name: 'כפתורים ופרטים בע"מ', date: '2026-06-08', amount: null, status: 'pending', invoice_id: null, drive_file_link: null, storage_url: null, note_number: '', stage: 'awaiting_goods', intake_source: 'order', line_items: 'כפתורי צדף לבנים, 3 גדלים + סרט גומי שחור' },
  { id: 'dn_o2', supplier_id: 'sup_06', supplier_name: 'משלוחים מהיר אקספרס',  date: '2026-06-11', amount: null, status: 'pending', invoice_id: null, drive_file_link: null, storage_url: null, note_number: '', stage: 'awaiting_goods', intake_source: 'order', line_items: 'שתי חבילות מהמחסן בחיפה' },
  { id: 'dn_o4', supplier_id: 'sup_07', supplier_name: 'חוטי זוהר',            date: '2026-06-10', amount: null, status: 'pending', invoice_id: null, drive_file_link: null, storage_url: null, note_number: '', stage: 'awaiting_goods', intake_source: 'order', line_items: 'חוט כותנה — 6 גוונים' },
  // A manual receipt and the supplier's own note for the same delivery — the case
  // the pairing cube exists for. Seeded because a feature the dataset never
  // produces is a feature that reads as missing.
  { id: 'dn_08', supplier_id: 'sup_03', supplier_name: 'הדפסות רימון', date: '2026-06-13', amount: null, status: 'pending', invoice_id: null, drive_file_link: null, storage_url: null, note_number: '', stage: 'awaiting_invoice', intake_source: 'manual', line_items: 'מדבקות לוגו — 3 גלילים' },
  { id: 'dn_09', supplier_id: 'sup_03', supplier_name: 'הדפסות רימון', date: '2026-06-14', amount: 2410, status: 'pending_match', invoice_id: null, drive_file_link: DOC_URL, storage_url: null, note_number: '5512', stage: 'awaiting_invoice', intake_source: 'email' },
  // An invoice that came in and opened its own pipeline row, and the goods never
  // followed — the home screen's "חשבונית בלי סחורה".
  { id: 'dn_i1', supplier_id: 'sup_06', supplier_name: 'משלוחים מהיר אקספרס', date: '2026-06-05', amount: null, status: 'pending', invoice_id: 'inv_027', drive_file_link: null, storage_url: null, note_number: '', stage: 'awaiting_goods', intake_source: 'invoice' },
  { id: 'dn_07', supplier_id: 'sup_08', supplier_name: 'תוויות פלוס',      date: '2026-06-14', amount: 3120,  status: 'pending',       invoice_id: null,      drive_file_link: null, storage_url: DOC_URL, note_number: '', stage: 'awaiting_goods', intake_source: 'manual' },
]

// ── orders ───────────────────────────────────────────────────────────────────
// The board that replaces the WhatsApp group (spec ch. 7). Free text, because
// that is what the owner actually writes there — not a structured item list.
//
// The mix is deliberate: two still waiting so "הזמנות קרובות" has something to
// scroll, one arrived-and-different so the documentation-only flag is visible,
// and a split pair (ord_05 opened out of ord_04) so the most confusing moment in
// the flow — a partial arrival producing a second row for the same supplier —
// can be seen rather than described.
const orders: Row[] = [
  { id: 'ord_01', supplier_id: 'sup_05', supplier_name: 'כפתורים ופרטים בע"מ',
    description: 'כפתורי צדף לבנים, 3 גדלים + סרט גומי שחור', date: '2026-06-08',
    status: 'order_waiting', arrived_at: null, arrived_differs: false, delivery_note_id: 'dn_o1' },
  { id: 'ord_02', supplier_id: 'sup_06', supplier_name: 'משלוחים מהיר אקספרס',
    description: 'שתי חבילות מהמחסן בחיפה', date: '2026-06-11',
    customer_name: 'רונית לוי', customer_phone: '052-4471902', expected_date: '2026-06-15',
    customer_status: 'customer_ordered',
    status: 'order_waiting', arrived_at: null, arrived_differs: false, delivery_note_id: 'dn_o2' },
  { id: 'ord_03', supplier_id: 'sup_02', supplier_name: 'אריזות שקד',
    description: 'קרטונים מידה 3, נייר משי לבן', date: '2026-06-09',
    status: 'order_arrived', arrived_at: '2026-06-09T08:20:00', arrived_differs: true,
    delivery_note_id: 'dn_05' },
  { id: 'ord_06', supplier_id: 'sup_02', supplier_name: 'אריזות שקד',
    description: 'קופסאות מתנה קטנות — 20 יחידות', date: '2026-06-05',
    customer_name: 'מיכל אברהם', customer_phone: '054-8123390',
    customer_status: 'customer_notified',
    status: 'order_arrived', arrived_at: '2026-06-09T08:20:00', arrived_differs: false,
    delivery_note_id: 'dn_05' },
  // Two customers the home screen should mention: one whose order arrived and
  // nobody has phoned yet, one whose order is three weeks old and has not come.
  { id: 'ord_07', supplier_id: 'sup_07', supplier_name: 'חוטי זוהר',
    description: 'חוט כותנה — 6 גוונים, 2 סלילים מכל גוון', date: '2026-06-04',
    customer_name: 'רונית כהן', customer_phone: '050-3318842',
    customer_status: 'customer_arrived',
    status: 'order_arrived', arrived_at: '2026-06-14T10:00:00', arrived_differs: false,
    delivery_note_id: 'dn_06' },
  { id: 'ord_08', supplier_id: 'sup_05', supplier_name: 'כפתורים ופרטים בע"מ',
    description: 'כפתורי צדף לבנים — 40 יחידות', date: '2026-05-27',
    customer_name: 'מיכל לוי', customer_phone: '052-6604117',
    customer_status: 'customer_ordered',
    status: 'order_waiting', arrived_at: null, arrived_differs: false, delivery_note_id: 'dn_o1' },
  { id: 'ord_04', supplier_id: 'sup_07', supplier_name: 'חוטי זוהר',
    description: 'חוט כותנה — 6 גוונים', date: '2026-06-10',
    status: 'order_waiting', arrived_at: null, arrived_differs: false, delivery_note_id: 'dn_o4' },
  { id: 'ord_05', supplier_id: 'sup_07', supplier_name: 'חוטי זוהר',
    description: 'הגיע: חוט כותנה, 4 גוונים', date: '2026-06-12',
    status: 'order_partial', arrived_at: '2026-06-12T09:05:00', arrived_differs: false,
    delivery_note_id: 'dn_06' },
]

// ── delivery_note_invoices ───────────────────────────────────────────────────
// The many-to-many link. Empty on purpose: every demo delivery is still waiting
// for its invoice, which is what makes the pipeline strip worth looking at.
const delivery_note_invoices: Row[] = [
  // The consolidated case, seeded: ONE invoice covering TWO deliveries, which is
  // what the owner described when a supplier combines a week onto one bill. Also
  // the case where a single approval must move both rows and the money once.
  // Linked by hand before approvals existed — approved (05.11 §35). dn_04 is left
  // waiting, so the "ממתינות לאישור" counter has a manual case too.
  { delivery_note_id: 'dn_03', invoice_id: 'inv_033', created_at: '2026-06-02T10:00:00', matched_by: 'manual', approved_at: '2026-06-02T10:05:00', approved_by: 'demo@example.com' },
  { delivery_note_id: 'dn_04', invoice_id: 'inv_025', created_at: '2026-06-11T10:00:00', matched_by: 'manual', approved_at: null, approved_by: null },
  { delivery_note_id: 'dn_i1', invoice_id: 'inv_027', created_at: '2026-06-05T10:00:00', matched_by: 'manual', approved_at: '2026-06-05T10:05:00', approved_by: 'demo@example.com' },
]

// ── employees ────────────────────────────────────────────────────────────────
const employees: Row[] = [
  { id: 'emp_01', name: 'דנה לוי',  role: 'מנהלת', phone: '', active: true, created_at: '2026-01-01' },
  { id: 'emp_02', name: 'נועה כהן', role: 'עובדת', phone: '', active: true, created_at: '2026-01-01' },
]

// ── demo user (injected by the stubbed auth so the full manager UI renders) ───
const demoMeta = seed._meta.demo_user
export const demoUser = {
  id: 'demo-manager',
  email: demoMeta.email,
  aud: 'authenticated',
  role: 'authenticated',
  app_metadata: { provider: 'demo' },
  user_metadata: { name: demoMeta.name, role: demoMeta.role },
  created_at: '2026-01-01T00:00:00Z',
}

// allowed_users gates the manager role in useAuth.fetchRole — return the demo
// manager so the full app (not the employee dashboard) is shown.
// NOTE: demoClient serves this table live from demoGate.getDemoRole() instead of
// from here, so the standalone demo's role switcher can flip the answer. This row
// stays as the seed's own statement of who the demo user is, and as the fallback
// shape anything else reading demoTables expects.
const allowed_users: Row[] = [{ email: demoMeta.email, role: demoMeta.role }]

// ── matching (31.10.2026) ────────────────────────────────────────────────────
// Tracking starts on 1.6 in the demo — the story's own month — so the earlier
// history shows the violet "לפני תחילת המעקב" mark and June asks for work.
const DEMO_MATCHING_START = '2026-06-01'

// Rows that exist only to make each matching outcome visible:
//  • inv_042 + pay_p4 — a payment with TWO open invoices of the same amount on
//    מכבסת היוקרה, so "צריך החלטה שלך" has a real choice in it;
//  • inv_c1 — a credit note that finds its open return (ret_02, same ₪1,850);
//  • inv_c2 — a credit note with no return, which opens a closed one;
//  • inv_c3 — a credit note that fits TWO open returns (ret_amb1, ret_amb2, both
//    ₪760): nothing is touched and an `ambiguous_credit_note` alert asks her to
//    pick (owner, 25.11.2026).
// None sits on a supplier that has a statement in the seed.
const extraInvoice = (id: string, supplier_id: string, number: string, date: string, amount: number): Row => {
  const before = Math.round(amount / (1 + vatRateFor(date)))
  const supplier_name = seed.suppliers.find(s => s.id === supplier_id)?.name ?? ''
  return {
    id, invoice_number: number, invoice_date: date, received_at: `${date}T09:00:00`,
    total_amount: amount, amount_before_vat: before, vat_amount: amount - before,
    supplier_id, supplier_name, category: '', status: 'נקלט',
    is_duplicate: false, has_error: false, awaiting_approval: false,
    ledger_approved_at: `${date}T10:00:00`, notes: '', transferred_at: null,
    storage_url: DOC_URL, drive_file_link: DOC_URL, drive_folder_link: DOC_URL,
    sender_name: supplier_name, email_sender: `${supplier_id}@demo.co.il`,
    email_subject: `${amount < 0 ? 'חשבונית זיכוי' : 'חשבונית'} ${number} — ${supplier_name}`,
  }
}
invoices.push(
  extraInvoice('inv_042', 'sup_09', '2061', '2026-06-10', 49370),
  extraInvoice('inv_c1', 'sup_05', '7012', '2026-06-12', -1850),
  extraInvoice('inv_c2', 'sup_10', '3790', '2026-06-15', -640),
  extraInvoice('inv_c3', 'sup_02', '4418', '2026-06-16', -760),
)
pendingPayments.push(
  { id: 'pay_p4', supplier_id: 'sup_09', amount: 49370, payment_type: 'העברה בנקאית', payment_date: '2026-06-12', value_date: '2026-06-12',
    reference: '', notes: '', status: 'paid', bizbox_exported_at: null, created_at: '2026-06-12T08:00:00' },
)

// The weekly job's own cases (17.11), on suppliers with no statement check so no
// "תואם" goes stale:
//  • inv_050 + pay_p5, inv_051 + pay_p6 — clean unique pairs: the 14.6 run closed
//    them, so they show "שולם · אוטומטי" (and the undo that remembers);
//  • inv_052 + pay_p7 — same amount, but the payment is 15 days BEFORE the
//    invoice: "תאריך רחוק";
//  • inv_053 + inv_054 = pay_p8 — one transfer for two invoices: "כנראה מרוכז";
//  • inv_055 (May) + inv_056 (June), both ₪3,500, and pay_p9 ₪3,500 — a fixed
//    monthly charge: "סכום חוזר", the job will not guess the month.
invoices.push(
  extraInvoice('inv_050', 'sup_06', '8840', '2026-06-04', 4680),
  extraInvoice('inv_051', 'sup_02', '3317', '2026-06-05', 2340),
  extraInvoice('inv_052', 'sup_06', '8857', '2026-06-16', 1500),
  extraInvoice('inv_053', 'sup_10', '5120', '2026-06-06', 1200),
  extraInvoice('inv_054', 'sup_10', '5133', '2026-06-08', 800),
  extraInvoice('inv_055', 'sup_05', '0511', '2026-05-05', 3500),
  extraInvoice('inv_056', 'sup_05', '0611', '2026-06-05', 3500),
)
const extraPayment = (id: string, supplier_id: string, amount: number, date: string, type = 'העברה בנקאית'): Row => ({
  id, supplier_id, amount, payment_type: type, payment_date: date, value_date: date,
  reference: '', notes: '', status: 'paid', bizbox_exported_at: null, created_at: `${date}T08:00:00`,
})
pendingPayments.push(
  extraPayment('pay_p5', 'sup_06', 4680, '2026-06-13'),
  extraPayment('pay_p6', 'sup_02', 2340, '2026-06-13', "צ'ק"),
  extraPayment('pay_p7', 'sup_06', 1500, '2026-06-01'),
  extraPayment('pay_p8', 'sup_10', 2000, '2026-06-15'),
  extraPayment('pay_p9', 'sup_05', 3500, '2026-06-12', 'הרשאה לחיוב חשבון'),
)

// A delivery with TWO same-amount invoices (inv_036, inv_042) — the delivery
// side of "צריך לבחור", which no other seed row produces.
delivery_notes.push(
  { id: 'dn_10', supplier_id: 'sup_09', supplier_name: 'מכבסת היוקרה', date: '2026-06-11', amount: 49370, status: 'pending_match', invoice_id: null, drive_file_link: null, storage_url: DOC_URL, note_number: '61190', stage: 'awaiting_invoice', intake_source: 'email', gmail_message_id: 'demo-msg-dn-10' },
)
// A return still waiting for its credit note, so "צירוף ידני" has a row to sit on.
returns.push(
  { id: 'ret_open', supplier_id: 'sup_07', date: '2026-06-13', amount: 980, reason: 'גוון לא תואם — 2 סלילים', detail: '', invoice_id: null, status: 'בטיפול', employee_id: null, created_by: 'נועה כהן', drive_file_link: '', supplier_credit_note_number: null, supplier_credit_note_date: null, supplier_credit_note_amount: null },
)

// Two open returns of the same supplier and amount — inv_c3 fits both.
returns.push(
  { id: 'ret_amb1', supplier_id: 'sup_02', date: '2026-06-03', amount: 760, reason: 'חוטים בגוון שגוי', detail: '', invoice_id: null, status: 'בטיפול', employee_id: null, created_by: 'נועה כהן', drive_file_link: '', supplier_credit_note_number: null, supplier_credit_note_date: null, supplier_credit_note_amount: null },
  { id: 'ret_amb2', supplier_id: 'sup_02', date: '2026-06-09', amount: 760, reason: 'סליל פגום', detail: '', invoice_id: null, status: 'בטיפול', employee_id: null, created_by: 'דנה לוי', drive_file_link: '', supplier_credit_note_number: null, supplier_credit_note_date: null, supplier_credit_note_amount: null },
)

// "שולם" is HER mark (05.11 §12) — nothing links payments behind her back, so
// the demo must not open with a screen full of marks nobody made. Two marks she
// made with a payment picked, and one with a date only, so each paid state has a
// row to show; every other payment since the start date waits in "תשלומים לסימון".
// (matchPayments is used only to FIND two clean single-candidate pairs.)
const WEEKLY_CASES = new Set(['pay_p5', 'pay_p6', 'pay_p7', 'pay_p8', 'pay_p9'])
const pickedPairs = matchPayments({
  // The weekly job's own example rows are left for the job (and its reasons).
  payments: [...payments, ...pendingPayments].filter(p => !WEEKLY_CASES.has(String(p.id))),
  invoices,
  links: [],
  startDate: DEMO_MATCHING_START,
  paymentsFrom: DEMO_MATCHING_START,
  now: '2026-06-14T06:00:00',
}).add.slice(0, 2)
const dateOnly = invoices.find(i =>
  String(i.invoice_date ?? '') >= DEMO_MATCHING_START && Number(i.total_amount) > 0 &&
  !i.is_duplicate && !pickedPairs.some(l => l.invoice_id === String(i.id)))
const invoice_payments: Row[] = [
  ...pickedPairs,
  ...(dateOnly ? [{ invoice_id: String(dateOnly.id), payment_id: null, paid_date: '2026-06-15', matched_by: 'manual', matched_at: '2026-06-15T12:00:00' } as InvoicePaymentLink] : []),
] as unknown as Row[]

// The weekly job (back since 17.11) last ran on Sunday 14.6 at 06:00: it closed
// every pair that was unique on both sides. Her own marks above came first, so
// it only took what was left — and everything it could not close waits in
// Settings → התאמות with its reason.
const DEMO_LAST_RUN = '2026-06-14T06:00:00'
const weeklyPairs = autoMatchPayments({
  payments: [...payments, ...pendingPayments],
  invoices,
  links: invoice_payments as unknown as InvoicePaymentLink[],
  rejects: [],
  startDate: DEMO_MATCHING_START,
  now: DEMO_LAST_RUN,
}).add
invoice_payments.push(...(weeklyPairs as unknown as Row[]))

// Delivery ↔ invoice: the same rule, applied when each invoice came in.
for (const l of matchDeliveries({
  notes: delivery_notes, invoices,
  links: delivery_note_invoices as never,
  startDate: DEMO_MATCHING_START, now: '2026-06-14T06:00:00',
}).add) {
  // Automatic links start waiting for her approval (the default mode).
  delivery_note_invoices.push({ ...l, approved_at: null, approved_by: null } as Row)
  const dn = delivery_notes.find(n => n.id === l.delivery_note_id)
  const inv = invoices.find(i => i.id === l.invoice_id)
  if (dn) {
    dn.invoice_id = l.invoice_id
    dn.stage = inv?.ledger_approved_at ? 'in_ledger' : 'awaiting_approval'
  }
}

// Credit note → returns record.
for (const credit of invoices.filter(i => Number(i.total_amount) < 0)) {
  const where = returnForCredit(credit, returns)
  if ('ambiguous' in where) {
    const al = ambiguousCreditAlert(credit, where.ambiguous, String(credit.supplier_name ?? ''))
    alerts.unshift({ id: `al_amb_${credit.id}`, ...al, status: 'unread', resolved: false, created_at: String(credit.invoice_date ?? '') })
    continue
  }
  const fields = {
    credit_invoice_id: credit.id,
    supplier_credit_note_number: credit.invoice_number,
    supplier_credit_note_date: credit.invoice_date,
    supplier_credit_note_amount: Math.abs(Number(credit.total_amount)),
    drive_file_link: DOC_URL,
    status: RETURN_CREDITED_STATUS,
  }
  if ('attachTo' in where) Object.assign(where.attachTo, fields, { matched_by: 'auto' })
  else returns.unshift({
    id: `ret_${credit.id}`, supplier_id: credit.supplier_id, date: credit.invoice_date,
    amount: Math.abs(Number(credit.total_amount)), reason: 'נפתח מחשבונית זיכוי',
    detail: '', invoice_id: null, employee_id: null, created_by: 'מהמייל',
    opened_by_credit: true, ...fields,
  })
}

// A note thread on a record — the employee's note first, the owner's answer
// after it — so an opened ledger row shows the conversation, not one string.
const record_notes: Row[] = [
  { id: 'rn_01', supplier_id: 'sup_01', record_type: 'invoice', record_id: 'inv_001',
    body: 'חסרים 2 גלילים מהתעודה, בדקתי מול הנהג', author_email: 'noa@demo.co.il', author_name: 'נועה כהן',
    created_at: '2026-06-02T09:20:00' },
  { id: 'rn_02', supplier_id: 'sup_01', record_type: 'invoice', record_id: 'inv_001',
    body: 'דיברתי עם הספק, ישלחו זיכוי על 2 הגלילים', author_email: demoMeta.email, author_name: demoMeta.name,
    created_at: '2026-06-16T10:30:00' },
  { id: 'rn_03', supplier_id: 'sup_07', record_type: 'delivery_note', record_id: 'dn_06',
    body: 'הגיע בלי הגוון הכחול, הספק אמר שישלים בשבוע הבא', author_email: 'noa@demo.co.il', author_name: 'נועה כהן',
    created_at: '2026-06-12T15:05:00' },
  // A thread under a PAYMENT, written by the employee (owner, 25.11: she may read
  // and write on every record type). In her view it is named by label only —
  // "תשלום pay_01", no link, no amount (noteSources, thread source).
  { id: 'rn_04', supplier_id: 'sup_01', record_type: 'payment', record_id: 'pay_01',
    body: 'הספק התקשר — ההעברה עוד לא נכנסה אצלם, ביקשו אסמכתא', author_email: 'noa@demo.co.il', author_name: 'נועה כהן',
    created_at: '2026-06-03T11:40:00' },
]

// Her manual "תואם": one supplier checked after its last movement (still
// matched), one checked before new movements came in (now stale).
const statement_checks: Row[] = [
  { supplier_id: 'sup_08', status: 'match', checked_at: '2026-06-15T12:00:00', checked_by: demoMeta.email },
  { supplier_id: 'sup_01', status: 'match', checked_at: '2026-05-31T12:00:00', checked_by: demoMeta.email },
] satisfies StatementCheck[] as unknown as Row[]

// ── table registry consumed by the demo Supabase client ──────────────────────
export const demoTables: Record<string, Row[]> = {
  suppliers,
  invoices,
  payments: [...payments, ...pendingPayments],
  // Empty on purpose, and REGISTERED on purpose. A ledger reset is a gesture the
  // walkthrough performs rather than a state it starts in — the demo supplier's
  // ledger should open with its real movements, not with a line already drawn
  // under them. Registering the table is what lets the gesture apply: an
  // unregistered name returns [] from demoClient and the write has nowhere to go.
  ledger_resets: [] as Row[],
  // ✓ "נבדק ומתאים" — a gesture, so it starts empty like the resets.
  ledger_marks: [] as Row[],
  invoice_payments,
  // Pairs she unlinked after the weekly job made them — the job never remakes
  // one. A gesture, so it starts empty.
  invoice_payment_rejects: [] as Row[],
  record_notes,
  statement_checks,
  returns,
  vendor_statements,
  alerts,
  delivery_notes,
  delivery_note_invoices,
  orders,
  employees,
  allowed_users,
  // The approval threshold the demo's held invoice is measured against.
  // Unlike every other table here, app_settings writes are REAL in demo mode and
  // survive a refresh (src/lib/demoSettings.ts) — this is where the logo upload
  // lands, and announcing a saved logo that was thrown away is not a demo, it is
  // a lie. The seeded story is unaffected: `awaiting_approval` is set per invoice
  // above, not derived from this number.
  app_settings: [
    { key: 'invoice_approval_threshold', value: '20000' },
    { key: 'matching_start_date', value: DEMO_MATCHING_START },
    { key: MATCHING_LAST_RUN_KEY, value: JSON.stringify({ at: DEMO_LAST_RUN, payments: weeklyPairs.length, deliveries: 0, credits: 0 }) },
  ],
  // A couple of notes on the first demo supplier, so the panel demonstrates the
  // thing that matters: notes written on DIFFERENT screens gathering on one
  // supplier card, each carrying the tag of where it came from.
  supplier_notes: [
    { id: 'note_01', supplier_id: 'sup_01', tag: 'statements',
      body: 'הכרטסת ליוני לא תואמת — חשבונית 7961 מסומנת אצלנו ככפילות. ממתין לתשובה מהספק.',
      author_email: demoMeta.email,
      created_at: '2026-08-18T09:20:00', updated_at: '2026-08-18T09:20:00' },
    { id: 'note_02', supplier_id: 'sup_01', tag: 'payments',
      body: 'סוכם בטלפון: מעבר לשוטף+45 מהחודש הבא.',
      author_email: demoMeta.email,
      created_at: '2026-08-12T14:05:00', updated_at: '2026-08-12T14:05:00' },
    { id: 'note_03', supplier_id: 'sup_01', tag: 'suppliers',
      body: 'איש קשר חדש — יוסי, אחראי הזמנות.',
      author_email: demoMeta.email,
      created_at: '2026-07-30T11:40:00', updated_at: '2026-07-30T11:40:00' },
    // Notes on the suppliers the home screen's story is about, so its noticeboard
    // shows several voices rather than one supplier's history.
    { id: 'note_04', supplier_id: 'sup_07', tag: 'suppliers',
      body: 'הגיע 380 מטר במקום 400 — צילמתי את התעודה',
      author_email: demoMeta.email,
      created_at: '2026-06-15T09:10:00', updated_at: '2026-06-15T09:10:00' },
    { id: 'note_05', supplier_id: 'sup_07', tag: 'suppliers',
      body: 'ביקשו שנחזיר את הגלילים הריקים במשלוח הבא',
      author_email: demoMeta.email,
      created_at: '2026-06-14T12:00:00', updated_at: '2026-06-14T12:00:00' },
    { id: 'note_06', supplier_id: 'sup_08', tag: 'payments',
      body: 'לשאול על הנחת כמות מ-500 יחידות',
      author_email: demoMeta.email,
      created_at: '2026-06-14T10:30:00', updated_at: '2026-06-14T10:30:00' },
    { id: 'note_07', supplier_id: 'sup_03', tag: 'suppliers',
      body: 'שתי חבילות הגיעו פגומות, הנהג צילם',
      author_email: demoMeta.email,
      created_at: '2026-06-13T08:45:00', updated_at: '2026-06-13T08:45:00' },
  ],
  // Fictitious log lines for the readable logs screen (src/pages/ActivityLog.tsx,
  // demo only). The friendly fields sit in `context`, where ActivityLog reads them.
  system_logs: [
    { id: 1, timestamp: '2026-06-17T08:02:11', source: 'invoices-ingest', level: 'info', message: 'invoice inserted', message_id: 'demo-msg-1701',
      context: { action: 'חשבונית נקלטה ונשמרה', doc_type: 'חשבונית', intake: 'email', ok: true, supplier: 'טקסטיל הגליל בע"מ' } },
    { id: 2, timestamp: '2026-06-17T08:02:14', source: 'invoices-ingest', level: 'info', message: 'drive upload ok', message_id: 'demo-msg-1701',
      context: { action: 'הקובץ נשמר בתיקיית הספק ב-Drive', doc_type: 'חשבונית', intake: 'email', ok: true, supplier: 'טקסטיל הגליל בע"מ' } },
    { id: 3, timestamp: '2026-06-17T08:15:40', source: 'invoices-ingest', level: 'error', message: 'extraction failed: JSON parse error', message_id: 'demo-msg-1702',
      context: { action: 'קריאת המסמך', doc_type: 'חשבונית', intake: 'email', ok: false, supplier: 'חוטי זוהר', error: 'המסמך לא נקרא: הקובץ המצורף מוגן בסיסמה', model: 'claude-sonnet-4-6', attachment: 'inv_2260.pdf' } },
    { id: 4, timestamp: '2026-06-17T09:31:05', source: 'invoices-ingest', level: 'info', message: 'statement reconciled', message_id: 'demo-msg-1703',
      context: { action: 'כרטסת הותאמה מול היתרה אצלנו', doc_type: 'כרטסת', intake: 'email', ok: true, supplier: 'תוויות פלוס', closing_balance: 48440, match_method: 'hp' } },
    { id: 5, timestamp: '2026-06-17T10:12:52', source: 'invoices-ingest', level: 'info', message: 'capture inserted', message_id: null,
      context: { action: 'תעודת משלוח נקלטה מצילום', doc_type: 'תעודת משלוח', intake: 'camera', ok: true, supplier: 'הדפסות רימון' } },
    { id: 6, timestamp: '2026-06-17T10:48:19', source: 'invoices-ingest', level: 'error', message: 'link fetch failed: 403', message_id: 'demo-msg-1704',
      context: { action: 'הורדת המסמך מהקישור במייל', doc_type: 'חשבונית', intake: 'email', ok: false, supplier: 'משלוחים מהיר אקספרס', error: 'הקישור במייל מוביל לדף שדורש התחברות, והמסמך לא הורד', url: 'https://portal.express-demo.co.il/doc/88213' } },
    { id: 7, timestamp: '2026-06-17T11:05:33', source: 'hadas-api', level: 'info', message: 'payment created', message_id: null,
      context: { action: 'תשלום נרשם', doc_type: 'תשלום', intake: 'manual', ok: true, supplier: 'סיטונאות אופיר', amount: 8240 } },
    { id: 8, timestamp: '2026-06-16T08:00:02', source: 'invoices-ingest', level: 'info', message: 'run finished', message_id: null,
      context: { action: 'סריקת תיבת המייל — 6 מסמכים חדשים', doc_type: '—', intake: 'system', ok: true } },
    { id: 9, timestamp: '2026-06-16T08:00:41', source: 'invoices-ingest', level: 'warn', message: 'possible duplicate', message_id: 'demo-msg-1601',
      context: { action: 'חשבונית נקלטה וסומנה ככפולה אפשרית', doc_type: 'חשבונית', intake: 'email', ok: true, supplier: 'הדפסות רימון', invoice_number: '4471' } },
    { id: 10, timestamp: '2026-06-16T08:01:15', source: 'invoices-ingest', level: 'info', message: 'credit note inserted', message_id: 'demo-msg-1602',
      context: { action: 'זיכוי נקלט ונרשם במינוס', doc_type: 'זיכוי', intake: 'email', ok: true, supplier: 'מכבסת היוקרה' } },
    { id: 11, timestamp: '2026-06-16T12:20:47', source: 'invoices-ingest', level: 'error', message: 'supplier not resolved', message_id: 'demo-msg-1603',
      context: { action: 'שיוך כרטסת לספק', doc_type: 'כרטסת', intake: 'email', ok: false, error: 'לא נמצא ספק תואם: אין ח.פ. במסמך והשם לא מוכר', sender: 'dekel.office2026@gmail.com' } },
    { id: 12, timestamp: '2026-06-16T14:03:10', source: 'hadas-api', level: 'info', message: 'return updated', message_id: null,
      context: { action: 'החזרה עודכנה', doc_type: 'החזרה', intake: 'manual', ok: true, supplier: 'כפתורים ופרטים בע"מ' } },
    { id: 13, timestamp: '2026-06-15T09:44:28', source: 'invoices-ingest', level: 'error', message: 'anthropic timeout', message_id: 'demo-msg-1501',
      context: { action: 'זיהוי סוג המסמך', doc_type: 'לא ידוע', intake: 'email', ok: false, supplier: 'אריזות שקד', error: 'שירות ה-AI לא ענה בזמן (timeout). המסמך יעבור ניסיון נוסף בסריקה הבאה', model: 'claude-haiku-4-5-20251001' } },
    { id: 14, timestamp: '2026-06-15T09:49:02', source: 'invoices-ingest', level: 'info', message: 'invoice inserted', message_id: 'demo-msg-1501',
      context: { action: 'חשבונית נקלטה בניסיון החוזר', doc_type: 'חשבונית', intake: 'email', ok: true, supplier: 'אריזות שקד' } },
  ],
  // The weekly backup's history. Registered AND seeded: demoClient returns [] for
  // an unregistered table, which would leave the public demo showing "never
  // backed up" for a feature it is there to show. The newest row carries a
  // quarterly anchor so the panel demonstrates that line too.
  //
  // The BUTTON stays disabled in the demo (useBackups.canRun) — there is no Drive
  // behind it, and a button announcing a backup it never made is worse than one
  // that is honestly out of reach.
  backup_runs: [
    { id: 'bk_03', kind: 'backup', status: 'ok', run_date: '2026-10-03',
      started_at: '2026-10-03T04:05:00', finished_at: '2026-10-03T04:05:41',
      duration_ms: 41_200, triggered_by: 'cron', actor_email: null,
      drive_folder_id: 'demo-folder-03', drive_folder_link: null,
      quarter_anchor: 'רבעון 3 2026', quarter_folder_link: null,
      total_rows: 13_004, file_count: 20, bytes: 3_512_000, readable_format: 'xlsx',
      summary: { tables: [{ table: 'invoices', label: 'חשבוניות', rows: 1284, expected: 1284 }], warnings: [] },
      error: null, error_stage: null },
    { id: 'bk_02', kind: 'backup', status: 'ok', run_date: '2026-09-26',
      started_at: '2026-09-26T04:06:00', finished_at: '2026-09-26T04:06:38',
      duration_ms: 38_400, triggered_by: 'cron', actor_email: null,
      drive_folder_id: 'demo-folder-02', drive_folder_link: null,
      quarter_anchor: null, quarter_folder_link: null,
      total_rows: 12_847, file_count: 20, bytes: 3_460_000, readable_format: 'xlsx',
      summary: { tables: [], warnings: [] }, error: null, error_stage: null },
    { id: 'bk_01', kind: 'backup', status: 'ok', run_date: '2026-09-19',
      started_at: '2026-09-19T04:04:00', finished_at: '2026-09-19T04:04:35',
      duration_ms: 35_100, triggered_by: 'manual', actor_email: demoMeta.email,
      drive_folder_id: 'demo-folder-01', drive_folder_link: null,
      quarter_anchor: null, quarter_folder_link: null,
      total_rows: 12_610, file_count: 20, bytes: 3_401_000, readable_format: 'xlsx',
      summary: { tables: [], warnings: [] }, error: null, error_stage: null },
  ],
  // Her own to-do list on the home screen. Demo-only for now: there is no table
  // in the live system yet, and these three tell the story the mockup told.
  tasks: [
    { id: 'task_01', body: 'לבדוק מול חוטי זוהר את הפרש ה-20 מטר', done: false,
      from_label: 'נוצרה מהערה · חוטי זוהר · 15/06', from_intent: { page: 'suppliers', supplierViewId: 'sup_07' },
      from_key: 'manual:note_04', created_at: '2026-06-15T09:30:00', done_at: null, author_email: demoMeta.email },
    { id: 'task_02', body: 'להתקשר לרו״ח לגבי הזיכוי ממאי', done: false,
      from_label: null, from_intent: null, from_key: null,
      created_at: '2026-06-14T16:10:00', done_at: null, author_email: demoMeta.email },
    { id: 'task_03', body: 'להשוות מחירי הדפסה — רימון מול תוויות פלוס', done: false,
      from_label: null, from_intent: null, from_key: null,
      created_at: '2026-06-12T11:00:00', done_at: null, author_email: demoMeta.email },
  ] as Row[],
  // "הייתי רוצה שיהיה אחרת" — requests about the SYSTEM, not about a supplier.
  wishes: [
    { id: 'wish_01', body: 'שבמסך החשבוניות יהיה אפשר לסנן גם לפי קטגוריה', page: 'invoices', page_label: 'חשבוניות',
      created_at: '2026-06-10T13:20:00', author_email: demoMeta.email },
  ] as Row[],
}
