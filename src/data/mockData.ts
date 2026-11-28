export const mockStats = {
  activeSuppliers: 47,
  pendingInvoices: 12,
  monthlyPayments: 128500,
  openReturns: 3,
}

export interface Invoice {
  id: string
  invoiceDate: string
  supplierId: string
  supplier: string
  category: string
  isPartialReturn: boolean
  lineDetails: string
  amountBeforeVat: number
  vat: number
  amount: number
  senderName: string
  senderEmail: string
  driveFileLink: string
  // Path in the private "documents" storage bucket (DB column: storage_url).
  // Used to mint a short-lived signed URL for in-app preview, so viewing works
  // without Drive permissions. Optional: legacy/mock rows omit it and the
  // preview falls back to driveFileLink.
  storage_url?: string | null
  monthFolderLink: string
  originalEmailLink: string
  emailReceivedAt: string
  // Ingestion time (DB: created_at). Drives the invoices-list row order
  // (newest ingested first). Optional: mock rows omit it.
  createdAt?: string
  emailId: string
  uploadDate: string
  status: string
  isDuplicate: boolean
  hasError: boolean
  /**
   * Over the approval threshold and not yet approved or rejected by the owner
   * (DB: awaiting_approval). The invoice is REAL — it is filed and it counts in
   * the balance; this only says the decision is outstanding. Optional: mock rows
   * omit it.
   */
  awaitingApproval?: boolean
  /** Pipeline approval into the ledger (§6.e). Null/absent = not approved yet. */
  ledgerApprovedAt?: string | null
  /**
   * A remark about THIS invoice (DB: notes). Same shape as a statement's
   * resolution_notes: one field, edited where the row is edited. Collected
   * read-only into the supplier notes panel. Optional: mock rows omit it.
   */
  notes?: string
  n8nErrorLink: string
  decodeQuality: string
  sentToAccountant: boolean
  date: string
  invoiceNumber: string
  duplicateFlag: 'כפילות אפשרית' | null
  duplicateNote: string
  emailSubject?: string
  // Source Gmail message id (DB: gmail_message_id). Used to match alerts that
  // reference an invoice only by message id. Optional: mock rows omit it.
  gmailMessageId?: string
  // Document sub-type: 'חשבונית' (charge) or 'זיכוי' (credit note). Rides along
  // from the raw DB row (useInvoices spreads it). Kept in lockstep with the sign
  // of the amounts by `lib/creditNote.ts` — never set it on its own. Optional:
  // mock rows and legacy rows omit it.
  invoice_type?: string | null
  // A credit note by its SIGN, computed in `invoices_v` for every role. The
  // employee's amount is masked to NULL, so without this she cannot tell a credit
  // from a charge, and the same document would sit on a different tab for her
  // than for the owner. A sign is not a figure. Absent in the demo (no views) —
  // there the amount itself is visible and serves the same test.
  is_credit?: boolean | null
}

export const mockInvoices: Invoice[] = [
  {
    id: 'INV-2026-001', supplier: 'תבורי בע"מ', supplierId: 'SUP-002',
    date: '01/05/2026', invoiceDate: '2026-05-01',
    amount: 12500, amountBeforeVat: 10684, vat: 1816,
    status: 'ממתין', category: 'ספקים ביגוד',
    isPartialReturn: false, lineDetails: '',
    senderName: 'רחל לוי', senderEmail: 'rachel@tavorim.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-05-01T09:00', emailId: 'MSG-001', uploadDate: '2026-05-01',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'גבוהה', sentToAccountant: false,
    invoiceNumber: 'TAB-5501', duplicateFlag: 'כפילות אפשרית', duplicateNote: '',
  },
  {
    id: 'INV-2026-002', supplier: 'מקורות מים', supplierId: 'SUP-006',
    date: '28/04/2026', invoiceDate: '2026-04-28',
    amount: 8300, amountBeforeVat: 7094, vat: 1206,
    status: 'הושלם', category: 'הוצאות ניהול',
    isPartialReturn: false, lineDetails: '',
    senderName: 'אסתר מזרחי', senderEmail: 'esther@makorot.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-28T11:30', emailId: 'MSG-002', uploadDate: '2026-04-28',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'גבוהה', sentToAccountant: true,
    invoiceNumber: 'MAK-6601', duplicateFlag: null, duplicateNote: '',
  },
  {
    id: 'INV-2026-003', supplier: 'תנובה', supplierId: 'SUP-001',
    date: '25/04/2026', invoiceDate: '2026-04-25',
    amount: 45200, amountBeforeVat: 38632, vat: 6568,
    status: 'ממתין', category: 'ספקים כיסויי ראש',
    isPartialReturn: false, lineDetails: 'כיסויי ראש קיץ - 120 יח׳\nמטפחות - 60 יח׳',
    senderName: 'משה כהן', senderEmail: 'moshe@tnuva.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-25T08:15', emailId: 'MSG-003', uploadDate: '2026-04-25',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'בינונית', sentToAccountant: false,
    invoiceNumber: 'TNV-10082', duplicateFlag: 'כפילות אפשרית', duplicateNote: '',
  },
  {
    id: 'INV-2026-004', supplier: 'אסם השקעות', supplierId: 'SUP-003',
    date: '20/04/2026', invoiceDate: '2026-04-20',
    amount: 6800, amountBeforeVat: 5812, vat: 988,
    status: 'בטיפול', category: 'הוצאות משרד',
    isPartialReturn: true, lineDetails: '',
    senderName: 'יוסף אברהם', senderEmail: 'yosef@osem.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-20T14:00', emailId: 'MSG-004', uploadDate: '2026-04-20',
    isDuplicate: false, hasError: true, n8nErrorLink: '', decodeQuality: 'נמוכה', sentToAccountant: false,
    invoiceNumber: 'OSM-7701', duplicateFlag: null, duplicateNote: '',
  },
  {
    id: 'INV-2026-005', supplier: 'עלית', supplierId: 'SUP-004',
    date: '18/04/2026', invoiceDate: '2026-04-18',
    amount: 3200, amountBeforeVat: 2735, vat: 465,
    status: 'הושלם', category: 'שונות',
    isPartialReturn: false, lineDetails: '',
    senderName: 'שרה גרין', senderEmail: 'sarah@elite.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-18T10:45', emailId: 'MSG-005', uploadDate: '2026-04-18',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'גבוהה', sentToAccountant: true,
    invoiceNumber: 'ELT-3301', duplicateFlag: null, duplicateNote: '',
  },
  {
    id: 'INV-2026-006', supplier: 'נסטלה ישראל', supplierId: 'SUP-005',
    date: '15/04/2026', invoiceDate: '2026-04-15',
    amount: 23100, amountBeforeVat: 19744, vat: 3356,
    status: 'הושלם', category: 'ספקים בגדי ים',
    isPartialReturn: false, lineDetails: '',
    senderName: 'דוד רוזן', senderEmail: 'david@nestle.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-15T09:30', emailId: 'MSG-006', uploadDate: '2026-04-15',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'גבוהה', sentToAccountant: true,
    invoiceNumber: 'NST-9901', duplicateFlag: null, duplicateNote: '',
  },
  {
    id: 'INV-2026-007', supplier: 'שטראוס גרופ', supplierId: 'SUP-007',
    date: '10/04/2026', invoiceDate: '2026-04-10',
    amount: 9750, amountBeforeVat: 8333, vat: 1417,
    status: 'ממתין', category: 'ספקים ביגוד',
    isPartialReturn: false, lineDetails: '',
    senderName: 'נתן שפירא', senderEmail: 'natan@strauss.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-10T13:00', emailId: 'MSG-007', uploadDate: '2026-04-10',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'בינונית', sentToAccountant: false,
    invoiceNumber: 'STR-7801', duplicateFlag: null, duplicateNote: '',
  },
  {
    id: 'INV-2026-008', supplier: 'תנובה', supplierId: 'SUP-001',
    date: '05/04/2026', invoiceDate: '2026-04-05',
    amount: 18400, amountBeforeVat: 15726, vat: 2674,
    status: 'הושלם', category: 'ספקים שונות',
    isPartialReturn: false, lineDetails: '',
    senderName: 'משה כהן', senderEmail: 'moshe@tnuva.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-05T11:00', emailId: 'MSG-008', uploadDate: '2026-04-05',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'גבוהה', sentToAccountant: true,
    invoiceNumber: 'TNV-10082', duplicateFlag: 'כפילות אפשרית', duplicateNote: '',
  },
  {
    id: 'INV-2026-009', supplier: 'אסם השקעות', supplierId: 'SUP-003',
    date: '01/04/2026', invoiceDate: '2026-04-01',
    amount: 4200, amountBeforeVat: 3590, vat: 610,
    status: 'בטיפול', category: 'הוצאות משרד',
    isPartialReturn: false, lineDetails: '',
    senderName: 'יוסף אברהם', senderEmail: 'yosef@osem.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-04-01T09:00', emailId: 'MSG-009', uploadDate: '2026-04-01',
    isDuplicate: true, hasError: false, n8nErrorLink: '', decodeQuality: 'נמוכה', sentToAccountant: false,
    invoiceNumber: 'OSM-7702', duplicateFlag: null, duplicateNote: '',
  },
  {
    id: 'INV-2026-010', supplier: 'תבורי בע"מ', supplierId: 'SUP-002',
    date: '28/03/2026', invoiceDate: '2026-03-28',
    amount: 7600, amountBeforeVat: 6496, vat: 1104,
    status: 'הושלם', category: 'שונות',
    isPartialReturn: false, lineDetails: '',
    senderName: 'רחל לוי', senderEmail: 'rachel@tavorim.co.il',
    driveFileLink: '', monthFolderLink: '', originalEmailLink: '',
    emailReceivedAt: '2026-03-28T10:00', emailId: 'MSG-010', uploadDate: '2026-03-28',
    isDuplicate: false, hasError: false, n8nErrorLink: '', decodeQuality: 'גבוהה', sentToAccountant: true,
    invoiceNumber: 'TAB-5501', duplicateFlag: 'כפילות אפשרית', duplicateNote: '',
  },
]

export const mockPayments = [
  { id: 'PAY-001', supplier: 'תנובה', amount: 45200, dueDate: '10/05/2026', method: 'העברה בנקאית' },
  { id: 'PAY-002', supplier: 'תבורי בע"מ', amount: 12500, dueDate: '15/05/2026', method: 'שיק' },
  { id: 'PAY-003', supplier: 'נסטלה ישראל', amount: 23100, dueDate: '20/05/2026', method: 'העברה בנקאית' },
]

export const mockDeliveries = [
  { id: 'DEL-001', supplier: 'מקורות מים', items: 24, date: '02/05/2026', status: 'נתקבל' },
  { id: 'DEL-002', supplier: 'אסם השקעות', items: 12, date: '01/05/2026', status: 'בדרך' },
  { id: 'DEL-003', supplier: 'עלית', items: 36, date: '30/04/2026', status: 'נתקבל' },
  { id: 'DEL-004', supplier: 'שטראוס גרופ', items: 8, date: '29/04/2026', status: 'נתקבל' },
]

export interface LedgerEntry {
  id: string
  supplierId: string
  date: string        // YYYY-MM-DD for sorting
  displayDate: string // DD/MM/YYYY for display
  description: string
  type: 'חשבונית' | 'תשלום' | 'זיכוי'
  debit: number
  credit: number
}

export const supplierOpeningBalances: Record<string, number> = {
  'SUP-001': 15000,
  'SUP-002': 5000,
  'SUP-003': 0,
  'SUP-004': 2000,
  'SUP-005': 8000,
  'SUP-006': 3500,
  'SUP-007': 6000,
  'SUP-008': 0,
}

export const mockLedgerEntries: LedgerEntry[] = [
  // תנובה SUP-001
  { id: 'LE-001', supplierId: 'SUP-001', date: '2026-01-15', displayDate: '15/01/2026', description: 'חשבונית 10045 - כיסויי ראש קיץ', type: 'חשבונית', debit: 18500, credit: 0 },
  { id: 'LE-002', supplierId: 'SUP-001', date: '2026-02-01', displayDate: '01/02/2026', description: 'תשלום - העברה בנקאית', type: 'תשלום', debit: 0, credit: 15000 },
  { id: 'LE-003', supplierId: 'SUP-001', date: '2026-02-20', displayDate: '20/02/2026', description: 'חשבונית 10082 - מטפחות קיץ', type: 'חשבונית', debit: 22000, credit: 0 },
  { id: 'LE-004', supplierId: 'SUP-001', date: '2026-03-01', displayDate: '01/03/2026', description: 'זיכוי 202 - החזרת סחורה פגומה', type: 'זיכוי', debit: 0, credit: 3500 },
  { id: 'LE-005', supplierId: 'SUP-001', date: '2026-03-15', displayDate: '15/03/2026', description: 'תשלום - שיק 4521', type: 'תשלום', debit: 0, credit: 18500 },
  { id: 'LE-006', supplierId: 'SUP-001', date: '2026-04-05', displayDate: '05/04/2026', description: 'חשבונית INV-2026-008 - שונות', type: 'חשבונית', debit: 18400, credit: 0 },
  { id: 'LE-007', supplierId: 'SUP-001', date: '2026-04-25', displayDate: '25/04/2026', description: 'חשבונית INV-2026-003 - כיסויי ראש', type: 'חשבונית', debit: 45200, credit: 0 },
  { id: 'LE-008', supplierId: 'SUP-001', date: '2026-05-10', displayDate: '10/05/2026', description: 'תשלום - העברה בנקאית', type: 'תשלום', debit: 0, credit: 45200 },

  // תבורי SUP-002
  { id: 'LE-010', supplierId: 'SUP-002', date: '2026-01-20', displayDate: '20/01/2026', description: 'חשבונית 5501 - ביגוד חורף', type: 'חשבונית', debit: 9200, credit: 0 },
  { id: 'LE-011', supplierId: 'SUP-002', date: '2026-02-15', displayDate: '15/02/2026', description: 'תשלום - שיק 8810', type: 'תשלום', debit: 0, credit: 5000 },
  { id: 'LE-012', supplierId: 'SUP-002', date: '2026-02-28', displayDate: '28/02/2026', description: 'תשלום - שיק 8811', type: 'תשלום', debit: 0, credit: 9200 },
  { id: 'LE-013', supplierId: 'SUP-002', date: '2026-03-28', displayDate: '28/03/2026', description: 'חשבונית INV-2026-010 - שונות', type: 'חשבונית', debit: 7600, credit: 0 },
  { id: 'LE-014', supplierId: 'SUP-002', date: '2026-05-01', displayDate: '01/05/2026', description: 'חשבונית INV-2026-001 - ביגוד', type: 'חשבונית', debit: 12500, credit: 0 },

  // אסם SUP-003
  { id: 'LE-020', supplierId: 'SUP-003', date: '2026-02-10', displayDate: '10/02/2026', description: 'חשבונית 7701 - הוצאות משרד', type: 'חשבונית', debit: 3800, credit: 0 },
  { id: 'LE-021', supplierId: 'SUP-003', date: '2026-03-01', displayDate: '01/03/2026', description: 'תשלום - העברה בנקאית', type: 'תשלום', debit: 0, credit: 3800 },
  { id: 'LE-022', supplierId: 'SUP-003', date: '2026-04-01', displayDate: '01/04/2026', description: 'חשבונית INV-2026-009 - משרד', type: 'חשבונית', debit: 4200, credit: 0 },
  { id: 'LE-023', supplierId: 'SUP-003', date: '2026-04-20', displayDate: '20/04/2026', description: 'חשבונית INV-2026-004 - ציוד', type: 'חשבונית', debit: 6800, credit: 0 },

  // עלית SUP-004
  { id: 'LE-030', supplierId: 'SUP-004', date: '2026-01-15', displayDate: '15/01/2026', description: 'חשבונית 3301 - שונות', type: 'חשבונית', debit: 4500, credit: 0 },
  { id: 'LE-031', supplierId: 'SUP-004', date: '2026-02-15', displayDate: '15/02/2026', description: 'תשלום - שיק 9900', type: 'תשלום', debit: 0, credit: 2000 },
  { id: 'LE-032', supplierId: 'SUP-004', date: '2026-03-15', displayDate: '15/03/2026', description: 'תשלום - שיק 9901', type: 'תשלום', debit: 0, credit: 4500 },
  { id: 'LE-033', supplierId: 'SUP-004', date: '2026-04-18', displayDate: '18/04/2026', description: 'חשבונית INV-2026-005 - שונות', type: 'חשבונית', debit: 3200, credit: 0 },

  // נסטלה SUP-005
  { id: 'LE-040', supplierId: 'SUP-005', date: '2026-01-20', displayDate: '20/01/2026', description: 'חשבונית 9901 - בגדי ים', type: 'חשבונית', debit: 15000, credit: 0 },
  { id: 'LE-041', supplierId: 'SUP-005', date: '2026-02-20', displayDate: '20/02/2026', description: 'תשלום - העברה בנקאית', type: 'תשלום', debit: 0, credit: 8000 },
  { id: 'LE-042', supplierId: 'SUP-005', date: '2026-03-20', displayDate: '20/03/2026', description: 'זיכוי 330 - החזרת פריטים', type: 'זיכוי', debit: 0, credit: 2000 },
  { id: 'LE-043', supplierId: 'SUP-005', date: '2026-03-25', displayDate: '25/03/2026', description: 'תשלום - שיק 5520', type: 'תשלום', debit: 0, credit: 13000 },
  { id: 'LE-044', supplierId: 'SUP-005', date: '2026-04-15', displayDate: '15/04/2026', description: 'חשבונית INV-2026-006 - בגדי ים', type: 'חשבונית', debit: 23100, credit: 0 },

  // מקורות SUP-006
  { id: 'LE-050', supplierId: 'SUP-006', date: '2026-02-01', displayDate: '01/02/2026', description: 'חשבונית 6601 - ניהול שוטף', type: 'חשבונית', debit: 7500, credit: 0 },
  { id: 'LE-051', supplierId: 'SUP-006', date: '2026-03-01', displayDate: '01/03/2026', description: 'תשלום - שיק 1120', type: 'תשלום', debit: 0, credit: 3500 },
  { id: 'LE-052', supplierId: 'SUP-006', date: '2026-04-01', displayDate: '01/04/2026', description: 'תשלום - העברה בנקאית', type: 'תשלום', debit: 0, credit: 7500 },
  { id: 'LE-053', supplierId: 'SUP-006', date: '2026-04-28', displayDate: '28/04/2026', description: 'חשבונית INV-2026-002 - ניהול', type: 'חשבונית', debit: 8300, credit: 0 },

  // שטראוס SUP-007
  { id: 'LE-060', supplierId: 'SUP-007', date: '2026-01-10', displayDate: '10/01/2026', description: 'חשבונית 7801 - ביגוד', type: 'חשבונית', debit: 12000, credit: 0 },
  { id: 'LE-061', supplierId: 'SUP-007', date: '2026-02-10', displayDate: '10/02/2026', description: 'זיכוי 501 - החזרת פריטים', type: 'זיכוי', debit: 0, credit: 2000 },
  { id: 'LE-062', supplierId: 'SUP-007', date: '2026-03-10', displayDate: '10/03/2026', description: 'תשלום - העברה בנקאית', type: 'תשלום', debit: 0, credit: 6000 },
  { id: 'LE-063', supplierId: 'SUP-007', date: '2026-04-10', displayDate: '10/04/2026', description: 'חשבונית INV-2026-007 - ביגוד', type: 'חשבונית', debit: 9750, credit: 0 },
  { id: 'LE-064', supplierId: 'SUP-007', date: '2026-04-30', displayDate: '30/04/2026', description: 'תשלום - שיק 2244', type: 'תשלום', debit: 0, credit: 10000 },
]

export const mockSuppliers = [
  { id: 'SUP-001', name: 'תנובה', category: 'מוצרי חלב', contact: 'משה כהן', phone: '03-5551234', status: 'פעיל', paymentTerms: 'שוטף+30', lastOrderDate: '01/05/2026', balance: 45200 },
  { id: 'SUP-002', name: 'תבורי בע"מ', category: 'משקאות', contact: 'רחל לוי', phone: '04-9876543', status: 'פעיל', paymentTerms: 'שוטף+60', lastOrderDate: '28/04/2026', balance: 12500 },
  { id: 'SUP-003', name: 'אסם השקעות', category: 'מזון יבש', contact: 'יוסף אברהם', phone: '03-1234567', status: 'פעיל', paymentTerms: 'שוטף+45', lastOrderDate: '20/04/2026', balance: 6800 },
  { id: 'SUP-004', name: 'עלית', category: 'ממתקים', contact: 'שרה גרין', phone: '09-4441111', status: 'פעיל', paymentTerms: 'שוטף+30', lastOrderDate: '18/04/2026', balance: 3200 },
  { id: 'SUP-005', name: 'נסטלה ישראל', category: 'שתייה חמה', contact: 'דוד רוזן', phone: '03-7778899', status: 'פעיל', paymentTerms: 'שוטף+30', lastOrderDate: '15/04/2026', balance: 23100 },
  { id: 'SUP-006', name: 'מקורות מים', category: 'משקאות', contact: 'אסתר מזרחי', phone: '08-6665544', status: 'פעיל', paymentTerms: 'שוטף+60', lastOrderDate: '10/04/2026', balance: 8300 },
  { id: 'SUP-007', name: 'שטראוס גרופ', category: 'מוצרי חלב', contact: 'נתן שפירא', phone: '03-9990001', status: 'פעיל', paymentTerms: 'שוטף+45', lastOrderDate: '05/04/2026', balance: 18700 },
  { id: 'SUP-008', name: 'אנגל בייקרס', category: 'מאפים', contact: 'מרים כץ', phone: '02-5553332', status: 'לא פעיל', paymentTerms: 'שוטף+30', lastOrderDate: '15/02/2026', balance: 0 },
]

export interface DeliveryNote {
  id: string
  supplierName: string
  supplierId: string
  date: string        // DD/MM/YYYY
  isoDate: string     // YYYY-MM-DD
  amount: number
  /** The legacy `status` column. NOT read for display (owner, 28.11) — the
   *  stage and the link table say where a note stands. Kept only for old mocks. */
  status?: 'pending' | 'archived'
  linkedInvoiceId?: string
  /**
   * A remark about THIS delivery — what was short, what was damaged, what the
   * driver said. NOT `lineItems`, which is the document's own contents.
   *
   * The field was declared here long before the COLUMN existed: until
   * `20260914010000` there was nowhere to store it, and `updateDeliveryNote`
   * carried a comment saying so. It is real now, and registered in `noteSources`
   * so a remark written on the goods page reaches the supplier's notes panel.
   */
  notes?: string
  driveFileLink?: string
  /**
   * Storage PATH (not a URL) of the source document.
   *
   * Ingested delivery notes are deliberately NOT filed to Drive, so they carry
   * `drive_file_link: null` and only this. It was never mapped to the frontend,
   * which is why every screen that keyed on driveFileLink showed no document for
   * exactly the notes that came in by email — the majority of them.
   *
   * Needs a signed URL before it can be displayed.
   */
  storageUrl?: string
  /**
   * Closed by a receipt instead of an invoice, for the suppliers who never issue
   * one. The delivery stops waiting and its payments stop counting.
   */
  receiptSettledAt?: string | null
  /**
   * A note with this number already existed for this supplier, from a different
   * email. Marked, never dropped — which of the two is the real delivery is a
   * judgement about goods, and losing a document is the one outcome ruled out.
   */
  isDuplicate?: boolean
  duplicateOf?: string | null
  /**
   * When the ROW entered the system, as distinct from the date on the document.
   * Every list of deliveries sorts on this: a pipeline opened just now for an
   * invoice dated last month is the newest thing that happened, and ordering by
   * the document's own date buried it mid-list.
   */
  createdAt?: string
  receivedAt?: string
  // 'email' = arrived by email (has gmail_message_id); 'manual' = goods receipt
  // entered by hand. Derived in useDeliveryNotes; splits the two views.
  source?: 'email' | 'manual'
  lineItems?: string  // free-text item list (goods receipt / AI-parsed)
  noteNumber?: string // supplier delivery-note number (email notes); blank for manual
  employeeId?: string // who received the goods (manual receipt) — delivery_notes.employee_id
  /**
   * The goods pipeline's state machine (spec ch. 6):
   *   סחורה → חשבונית → אישור → בכרטסת
   * This is the truth about where a delivery stands. `status` above is the legacy
   * five-value vocabulary, still written as a mirror while screens migrate — it is
   * NOT the state, and new code should read `stage`.
   */
  stage?: PipelineStage
  /** How the row came to exist. Recorded now rather than derived, so a typed
   *  receipt and a photographed one are distinguishable (§6.5). */
  /**
   * Which door this row came through.
   *
   * `order` and `invoice` are rows the pipeline opened ITSELF — one when an order
   * was placed, one when an invoice arrived before its goods. Neither describes a
   * delivery that happened, and naming the door is what keeps them from being read
   * as one (their `note_number` is empty for the same reason).
   *
   * `email`, `photo` and `sheet` were each made FROM a document, so a row of those
   * three with no file attached has LOST something; `manual` never had one. That
   * distinction is the whole reason `sheet` is separate from `manual` — both are
   * lines in a grid, but one of them is a model's reading of a photograph and is
   * worth nothing without the photograph. See `src/lib/intakeSource.ts`.
   */
  intakeSource?: 'email' | 'manual' | 'photo' | 'sheet' | 'order' | 'invoice' | 'api'
  /**
   * Another delivery a PERSON confirmed is a different shipment, despite looking
   * like a duplicate. Set only by answering "keep both" — never inferred.
   */
  pairedNoteId?: string | null
}

/** The four pipeline states. Mirrors delivery_notes_stage_check in the DB. */
// No `awaiting_approval` (owner, 28.11): a linked note is final.
export type PipelineStage = 'awaiting_goods' | 'awaiting_invoice' | 'in_ledger'

/**
 * An invoice the system SUGGESTS for a delivery note. Returned ranked by
 * `GET /delivery-notes/:id/candidates`; a person still confirms (§6.f).
 */
export interface InvoiceCandidate {
  invoice_id: string
  invoice_number: string | null
  invoice_date: string | null
  total_amount: number | null
  /** The invoice is already in the ledger — attaching adds this note to it directly. */
  already_in_ledger: boolean
  /** Days between the note's date and the invoice's; null when either is missing. */
  day_gap: number | null
  amount_match: boolean
}

export const mockDeliveryNotes: DeliveryNote[] = [
  // ── 4 ממתינות ──────────────────────────────────────────────────────────────
  { id: 'DN-001', supplierName: 'תנובה', supplierId: 'SUP-001', date: '02/05/2026', isoDate: '2026-05-02', amount: 18500, status: 'pending', notes: 'כיסויי ראש - 45 יח׳' },
  { id: 'DN-002', supplierName: 'תבורי בע"מ', supplierId: 'SUP-002', date: '30/04/2026', isoDate: '2026-04-30', amount: 12500, status: 'pending', notes: 'ביגוד קיץ - 30 יח׳' },
  { id: 'DN-003', supplierName: 'נסטלה ישראל', supplierId: 'SUP-005', date: '28/04/2026', isoDate: '2026-04-28', amount: 23100, status: 'pending' },
  { id: 'DN-004', supplierName: 'שטראוס גרופ', supplierId: 'SUP-007', date: '25/04/2026', isoDate: '2026-04-25', amount: 9750, status: 'pending', notes: 'ביגוד קיץ - 18 יח׳' },
  // ── 3 בארכיון ──────────────────────────────────────────────────────────────
  { id: 'DN-005', supplierName: 'אסם השקעות', supplierId: 'SUP-003', date: '20/04/2026', isoDate: '2026-04-20', amount: 6800,  status: 'archived', linkedInvoiceId: 'INV-2026-004' },
  { id: 'DN-006', supplierName: 'עלית',        supplierId: 'SUP-004', date: '18/04/2026', isoDate: '2026-04-18', amount: 3200,  status: 'archived', linkedInvoiceId: 'INV-2026-005' },
  { id: 'DN-007', supplierName: 'מקורות מים',  supplierId: 'SUP-006', date: '15/04/2026', isoDate: '2026-04-15', amount: 8300,  status: 'archived', linkedInvoiceId: 'INV-2026-002' },
]

export type VendorStatementStatus = 'matched' | 'mismatch' | 'pending' | 'investigating'

export const mockVendorStatements: { id: string; supplier_id: string; status: VendorStatementStatus }[] = [
  { id: 'VS-001', supplier_id: 'SUP-001', status: 'matched' },
  { id: 'VS-002', supplier_id: 'SUP-002', status: 'mismatch' },
  { id: 'VS-003', supplier_id: 'SUP-003', status: 'pending' },
]

/**
 * `alerts.type` is FREE TEXT written by the edge functions, and the list grows every
 * time an ingest rule is added — there are ~20 live values today. The union here used
 * to name three of them, which made `useAlerts` cast blindly past it and made the type
 * a claim the data does not honour.
 *
 * Per-type behaviour (label, icon, color, filter bucket) belongs to ALERT_TYPE_CONFIG
 * in `components/Alerts.tsx`, which carries a gray + raw-label fallback for anything it
 * does not know — the same rule `spec/06-RULES.md §1` makes mandatory for StatusBadge.
 * That is the single place to register a new type; nothing needs changing here.
 */
export type AlertType = string
export type AlertStatus = 'new' | 'read' | 'resolved'

export interface Alert {
  id: string
  type: AlertType
  date: string
  description: string
  status: AlertStatus
  supplier?: string
  relatedId?: string
  payload?: Record<string, unknown>
}

export const mockAlerts: Alert[] = [
  {
    id: 'ALT-001',
    type: 'duplicate_invoice',
    date: '13/05/2026',
    description: 'נמצאה חשבונית כפולה אפשרית — INV-2026-001 ו-INV-2026-003 זהות במספר ובסכום מאותו ספק',
    status: 'new',
    supplier: 'תבורי בע"מ',
    relatedId: 'INV-2026-001',
  },
  {
    id: 'ALT-002',
    type: 'statement_mismatch',
    date: '12/05/2026',
    description: 'הפרש של ₪3,200 בין כרטסת ספק למסמכי ספק — יש לבדוק ולפתור לפני סגירת החודש',
    status: 'new',
    supplier: 'אסם השקעות',
    relatedId: 'REC-044',
  },
  {
    id: 'ALT-003',
    type: 'delivery_note',
    date: '12/05/2026',
    description: 'תעודת משלוח DN-002 טרם שויכה לחשבונית — ממתינה לשיוך כבר 5 ימים',
    status: 'new',
    supplier: 'תבורי בע"מ',
    relatedId: 'DN-002',
  },
  {
    id: 'ALT-004',
    type: 'duplicate_invoice',
    date: '11/05/2026',
    description: 'חשבונית INV-2026-007 זהה בסכום ובתאריך לחשבונית קיימת מאותו ספק — נדרשת בדיקה',
    status: 'new',
    supplier: 'שטראוס גרופ',
    relatedId: 'INV-2026-007',
  },
  {
    id: 'ALT-005',
    type: 'statement_mismatch',
    date: '10/05/2026',
    description: 'הפרש של ₪850 בין כרטסת ספק לנתוני המערכת — טרם טופל',
    status: 'read',
    supplier: 'שטראוס גרופ',
    relatedId: 'REC-041',
  },
  {
    id: 'ALT-006',
    type: 'delivery_note',
    date: '09/05/2026',
    description: 'תעודת משלוח DN-004 התקבלה ללא חשבונית מתאימה — ממתינה כבר 7 ימים לשיוך',
    status: 'read',
    supplier: 'שטראוס גרופ',
    relatedId: 'DN-004',
  },
  {
    id: 'ALT-007',
    type: 'duplicate_invoice',
    date: '07/05/2026',
    description: 'כפילות חשבונית INV-2026-002 טופלה בהצלחה — הוסרה הדגלה לאחר בדיקה ואישור',
    status: 'resolved',
    supplier: 'מקורות מים',
    relatedId: 'INV-2026-002',
  },
  {
    id: 'ALT-008',
    type: 'statement_mismatch',
    date: '05/05/2026',
    description: 'אי-התאמה בכרטסת ספק נסטלה ישראל טופלה — עודכנה רשומת התשלום ואושרה',
    status: 'resolved',
    supplier: 'נסטלה ישראל',
    relatedId: 'REC-038',
  },
]
