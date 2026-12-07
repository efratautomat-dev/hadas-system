// ── The public API, as documented on the API screen (her request 09.11) ──────
//
// One list, read by two readers: the documentation screen (src/components/api)
// and the demo's "נסו עכשיו" playground (src/lib/apiPlayground.ts). Writing the
// description and the behaviour in one place is what keeps the page from
// promising a field the demo — and later the server — does not take.
//
// The rules the whole surface keeps, and the reason each exists:
//   · ADD and UPDATE only. No route deletes. A record that should go away is
//     cancelled or deactivated and stays in the history — the same rule the
//     screens keep (a supplier is deactivated, a payment is cancelled).
//   · camelCase everywhere, the same name for the same thing on every resource.
//     The internal hadas-api routes grew snake and camel side by side; the
//     public surface maps onto them (step ג), it does not expose them.
//   · A supplier is found by id, ח.פ or name, in that order, on every write that
//     names one.
//
// The server half is supabase/functions/hadas-api/v1.ts. First version (03.12.2026):
// only the endpoints marked `live` exist there; the rest answer 404, and production
// shows them as "עדיין לא פעיל". The demo runs all of them on its own data.

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

export interface ApiField {
  name: string
  type: 'טקסט' | 'מספר' | 'תאריך' | 'כן/לא' | 'רשימה'
  /** true = required; 'supplier' = one of supplierId / hp / supplierName. */
  required?: boolean | 'supplier'
  desc: string
}

/** Ids from the data the reader is looking at — the demo's, or placeholders. */
export interface ExampleCtx {
  supplierId: string
  supplierName: string
  orderId: string
  paymentId: string
  invoiceId: string
  deliveryNoteId: string
  returnId: string
  today: string
}

export interface ApiEndpoint {
  id: string
  /** Served by the real system today, not only by the demo. */
  live?: boolean
  method: HttpMethod
  /** With `{id}` where the record's id goes. */
  path: string
  title: string
  /** Plain Hebrew: when you would use it and what happens in the system. */
  explain: string
  query?: ApiField[]
  fields?: ApiField[]
  example?: (c: ExampleCtx) => Record<string, unknown>
  exampleId?: (c: ExampleCtx) => string
  /** Example query string for a GET. */
  exampleQuery?: (c: ExampleCtx) => string
  response: string
  /** Where in the system the result shows up. */
  seeIn?: string
}

export interface ApiGroup {
  id: string
  title: string
  intro: string
  endpoints: ApiEndpoint[]
}

const SUPPLIER_REF: ApiField[] = [
  { name: 'supplierId', type: 'טקסט', required: 'supplier', desc: 'מזהה הספק במערכת (מתקבל מחיפוש ספקים).' },
  { name: 'hp', type: 'טקסט', required: 'supplier', desc: 'ח.פ / עוסק מורשה של הספק — אם אין מזהה.' },
  { name: 'supplierName', type: 'טקסט', required: 'supplier', desc: 'שם הספק — אם אין מזהה ואין ח.פ. ספק שלא נמצא נוצר ומסומן "חסרים פרטים".' },
]

const SUPPLIER_FIELDS: ApiField[] = [
  { name: 'hp', type: 'טקסט', desc: 'ח.פ / עוסק מורשה.' },
  { name: 'category', type: 'טקסט', desc: 'קטגוריה (למשל "טקסטיל").' },
  { name: 'contact', type: 'טקסט', desc: 'איש קשר.' },
  { name: 'phone', type: 'טקסט', desc: 'טלפון.' },
  { name: 'email', type: 'טקסט', desc: 'כתובת מייל.' },
  { name: 'notes', type: 'טקסט', desc: 'הערה כללית על הספק.' },
]

const PAYMENT_FIELDS: ApiField[] = [
  { name: 'amount', type: 'מספר', required: true, desc: 'הסכום ששולם, בשקלים (למשל 1250.50).' },
  { name: 'date', type: 'תאריך', required: true, desc: 'תאריך ביצוע התשלום.' },
  { name: 'valueDate', type: 'תאריך', desc: 'התאריך שהכסף יורד בפועל (צ\'ק דחוי). בלי — כמו date.' },
  { name: 'type', type: 'טקסט', desc: 'אמצעי תשלום: העברה בנקאית · צ\'ק · מזומן · כרטיס אשראי · הרשאה לחיוב חשבון · אחר.' },
  { name: 'reference', type: 'טקסט', desc: 'אסמכתא — מספר צ\'ק, מספר העברה או מספר החשבונית ששולמה.' },
  { name: 'notes', type: 'טקסט', desc: 'הערה.' },
]

const INVOICE_FIELDS: ApiField[] = [
  { name: 'invoiceNumber', type: 'טקסט', required: true, desc: 'מספר החשבונית כפי שמופיע על המסמך.' },
  { name: 'invoiceDate', type: 'תאריך', required: true, desc: 'תאריך החשבונית. קובע גם את שיעור המע"מ.' },
  { name: 'amount', type: 'מספר', required: true, desc: 'סה"כ כולל מע"מ. תמיד חיובי — גם בזיכוי (ראו type).' },
  { name: 'amountBeforeVat', type: 'מספר', desc: 'לפני מע"מ. בלי — המערכת מחשבת לפי תאריך החשבונית.' },
  { name: 'vat', type: 'מספר', desc: 'סכום המע"מ. בלי — המערכת מחשבת.' },
  { name: 'type', type: 'טקסט', desc: '"invoice" (ברירת מחדל) או "credit" לחשבונית זיכוי — הסכום נרשם כזיכוי.' },
  { name: 'category', type: 'טקסט', desc: 'קטגוריה.' },
  { name: 'notes', type: 'טקסט', desc: 'הערה.' },
]

const ORDER_FIELDS: ApiField[] = [
  { name: 'description', type: 'טקסט', required: true, desc: 'מה הוזמן — דגם, כמות, מידה.' },
  { name: 'expectedDate', type: 'תאריך', desc: 'מתי הסחורה צפויה להגיע.' },
  { name: 'customerName', type: 'טקסט', desc: 'שם הלקוחה — רק בהזמנה עבור לקוחה. בלי — הזמנת מלאי.' },
  { name: 'customerPhone', type: 'טקסט', desc: 'טלפון הלקוחה.' },
]

export const API_GROUPS: ApiGroup[] = [
  {
    id: 'suppliers',
    title: 'ספקים',
    intro: 'חיפוש ספק כדי לקבל את המזהה שלו, הוספת ספק חדש ועדכון פרטים. ספק לא נמחק — מעבירים אותו ל"לא פעיל".',
    endpoints: [
      {
        id: 'suppliers.list', live: true, method: 'GET', path: '/v1/suppliers', title: 'חיפוש ספק',
        explain: 'מוצא ספק לפי שם, כדי לקבל את המזהה (id) שלו לפני הוספת הזמנה. אם כמה ספקים מתאימים, המערכת לא בוחרת: היא מחזירה 409 עם רשימת האפשרויות.',
        query: [
          { name: 'q', type: 'טקסט', required: true, desc: 'שם הספק, חלק ממנו או שם נוסף שלו. לדוגמה q=חוטי.' },
        ],
        exampleQuery: c => `q=${c.supplierName.split(' ')[0]}`,
        response: '200 — { id, name, hp } · 409 — { options: [{ id, name, hp }] }',
      },
      {
        id: 'suppliers.create', method: 'POST', path: '/v1/suppliers', title: 'הוספת ספק',
        explain: 'יוצר כרטיס ספק חדש. אם כבר יש ספק עם אותו ח.פ או אותו שם — לא נוצר כפול, ומוחזרת שגיאת 409 עם הספק הקיים.',
        fields: [{ name: 'name', type: 'טקסט', required: true, desc: 'שם הספק.' }, ...SUPPLIER_FIELDS],
        example: () => ({ name: 'בדים ושות\'', hp: '514000123', category: 'טקסטיל', contact: 'יעל', phone: '050-0000000' }),
        response: '201 — { "id": "..." }',
        seeIn: 'ספקים',
      },
      {
        id: 'suppliers.update', method: 'PUT', path: '/v1/suppliers/{id}', title: 'עדכון פרטי ספק',
        explain: 'מעדכן רק את השדות ששולחים; כל השאר נשאר כמו שהוא. להשבתת ספק שולחים active: false — הוא נעלם מהרשימות אבל כל ההיסטוריה שלו נשמרת.',
        fields: [{ name: 'name', type: 'טקסט', desc: 'שם הספק.' }, ...SUPPLIER_FIELDS, { name: 'active', type: 'כן/לא', desc: 'false = לא פעיל (במקום מחיקה).' }],
        exampleId: c => c.supplierId,
        example: () => ({ phone: '03-0000000', contact: 'דנה' }),
        response: '200 — { "success": true }',
        seeIn: 'ספקים ← כרטיס הספק',
      },
    ],
  },
  {
    id: 'orders',
    title: 'הזמנות',
    intro: 'הזמנה מספק — למלאי או עבור לקוחה. הזמנה שנוספת דרך ה-API נראית בדיוק כמו הזמנה שהוקלדה בחנות: ב"הזמנות וסחורה", בכרטיס הספק ובמסך הבית.',
    endpoints: [
      {
        id: 'orders.list', method: 'GET', path: '/v1/orders', title: 'רשימת הזמנות',
        explain: 'מחזיר הזמנות, עם אפשרות לסנן לפי מצב ולפי ספק.',
        query: [
          { name: 'status', type: 'טקסט', desc: 'open (בדרך) · arrived (הגיעה) · cancelled (בוטלה). בלי — הכל.' },
          { name: 'supplierId', type: 'טקסט', desc: 'רק הזמנות של ספק אחד.' },
        ],
        exampleQuery: () => 'status=open',
        response: '200 — רשימה: id, supplierId, supplierName, description, date, expectedDate, status, customerName, customerStatus',
      },
      {
        id: 'orders.create', live: true, method: 'POST', path: '/v1/orders', title: 'הוספת הזמנה',
        explain: 'פותח הזמנה חדשה מספק. בלי customerName — הזמנת מלאי, והיא נכנסת ישר ל"הזמנות עתידיות". עם customerName — הזמנה עבור לקוחה: היא מתחילה ב"מחברת לקוחות" במצב "ממתינה", ועוברת להזמנות שבדרך כשמעדכנים אותה ל-ordered (עדכון מצב הלקוחה).',
        fields: [{ name: 'supplierId', type: 'טקסט', required: true, desc: 'מזהה הספק (id), כפי שהתקבל מחיפוש ספק.' }, ...ORDER_FIELDS],
        example: c => ({ supplierId: c.supplierId, description: 'שמלת ערב כחולה, מידה 38', expectedDate: c.today, customerName: 'רותי לוי', customerPhone: '052-0000000' }),
        response: '201 — { id, supplierName }. כדי שניסיון חוזר לא יפתח הזמנה כפולה, שולחים מזהה בכותרת Idempotency-Key: אותו מזהה תוך 24 שעות מחזיר 200 עם ההזמנה הקיימת.',
        seeIn: 'הזמנות וסחורה ← הזמנות עתידיות, או מחברת לקוחות',
      },
      {
        id: 'orders.update', method: 'PUT', path: '/v1/orders/{id}', title: 'עדכון הזמנה',
        explain: 'משנה את פרטי ההזמנה: התיאור, התאריך הצפוי ופרטי הלקוחה. הספק ומצב ההזמנה משתנים רק בפעולות הייעודיות שלמטה.',
        fields: ORDER_FIELDS.map(f => ({ ...f, required: false })),
        exampleId: c => c.orderId,
        example: c => ({ expectedDate: c.today, description: 'שמלת ערב כחולה, מידה 40' }),
        response: '200 — { "success": true }',
        seeIn: 'הזמנות וסחורה',
      },
      {
        id: 'orders.arrived', method: 'PUT', path: '/v1/orders/{id}/arrived', title: 'סימון שההזמנה הגיעה',
        explain: 'אותו דבר כמו 👍 בחנות: ההזמנה עוברת ל"הגיעה" ונפתחת שורת סחורה. אם זו הזמנת לקוחה — הלקוחה עוברת ל"הגיעה לחנות".',
        fields: [],
        exampleId: c => c.orderId,
        example: () => ({}),
        response: '200 — { "success": true }',
        seeIn: 'הזמנות וסחורה ← הזמנות שהגיעו',
      },
      {
        id: 'orders.customerStatus', method: 'PUT', path: '/v1/orders/{id}/customer-status', title: 'עדכון מצב הלקוחה',
        explain: 'מקדם את הלקוחה בשרשרת: ממתינה ← הוזמנה מהספק ← הגיעה לחנות ← נמסרה הודעה ← נמסר. רק בהזמנה עבור לקוחה.',
        fields: [{ name: 'customerStatus', type: 'טקסט', required: true, desc: 'waiting · ordered · arrived · notified · delivered' }],
        exampleId: c => c.orderId,
        example: () => ({ customerStatus: 'notified' }),
        response: '200 — { "success": true }',
        seeIn: 'הזמנות וסחורה ← הזמנות לקוחות',
      },
      {
        id: 'orders.cancel', method: 'PUT', path: '/v1/orders/{id}/cancel', title: 'ביטול הזמנה',
        explain: 'ההזמנה נשארת ברשימה, מסומנת "בוטלה" עם הסיבה. אפשר להחזיר אותה עם uncancel.',
        fields: [{ name: 'reason', type: 'טקסט', required: true, desc: 'למה בוטלה (למשל "הספק: הדגם אזל").' }],
        exampleId: c => c.orderId,
        example: () => ({ reason: 'הספק: הדגם אזל' }),
        response: '200 — { "success": true }',
        seeIn: 'הזמנות וסחורה',
      },
      {
        id: 'orders.uncancel', method: 'PUT', path: '/v1/orders/{id}/uncancel', title: 'החזרת הזמנה שבוטלה',
        explain: 'מבטל את הביטול — ההזמנה חוזרת להיות פתוחה.',
        exampleId: c => c.orderId,
        example: () => ({}),
        response: '200 — { "success": true }',
      },
    ],
  },
  {
    id: 'payments',
    title: 'תשלומים',
    intro: 'תשלום לספק מוריד את היתרה שלו בכרטסת. תשלום לא נמחק — מבטלים אותו, והוא נשאר בהיסטוריה עם סימון "בוטל" ולא נספר ביתרה.',
    endpoints: [
      {
        id: 'payments.list', method: 'GET', path: '/v1/payments', title: 'רשימת תשלומים',
        explain: 'מחזיר תשלומים, עם סינון לפי ספק ולפי טווח תאריכים.',
        query: [
          { name: 'supplierId', type: 'טקסט', desc: 'רק תשלומים לספק אחד.' },
          { name: 'from', type: 'תאריך', desc: 'מתאריך.' },
          { name: 'to', type: 'תאריך', desc: 'עד תאריך.' },
        ],
        exampleQuery: c => `supplierId=${c.supplierId}`,
        response: '200 — רשימה: id, supplierId, amount, date, valueDate, type, reference, notes, cancelled',
      },
      {
        id: 'payments.create', method: 'POST', path: '/v1/payments', title: 'הוספת תשלום',
        explain: 'רושם תשלום לספק. אם כבר קיים תשלום לאותו ספק, באותו סכום ובאותו תאריך ירידה — מוחזר 409 עם התשלום הקיים, ושום דבר לא נרשם. אם זה באמת תשלום נוסף (למשל שני צ\'קים זהים), שולחים שוב עם force: true.',
        fields: [...SUPPLIER_REF, ...PAYMENT_FIELDS, { name: 'force', type: 'כן/לא', desc: 'true = לרשום גם אם יש תשלום זהה.' }],
        example: c => ({ supplierId: c.supplierId, amount: 2500, date: c.today, type: 'העברה בנקאית', reference: 'העברה 88123' }),
        response: '201 — { "id": "..." } · 409 — { "duplicate": { ... } }',
        seeIn: 'תשלומים, וכרטסת הספק',
      },
      {
        id: 'payments.update', method: 'PUT', path: '/v1/payments/{id}', title: 'עדכון תשלום',
        explain: 'מתקן תשלום שנרשם: סכום, תאריכים, אמצעי תשלום, אסמכתא או הערה. היתרה בכרטסת מתעדכנת מיד.',
        fields: PAYMENT_FIELDS.map(f => ({ ...f, required: false })),
        exampleId: c => c.paymentId,
        example: () => ({ reference: 'צ\'ק 004512', notes: 'עודכן מהנהלת החשבונות' }),
        response: '200 — { "success": true }',
        seeIn: 'תשלומים',
      },
      {
        id: 'payments.cancel', method: 'PUT', path: '/v1/payments/{id}/cancel', title: 'ביטול תשלום',
        explain: 'למשל צ\'ק שחזר. התשלום נשאר ברשימה מסומן "בוטל", ויוצא מהיתרה של הספק.',
        exampleId: c => c.paymentId,
        example: () => ({}),
        response: '200 — { "success": true }',
        seeIn: 'תשלומים',
      },
    ],
  },
  {
    id: 'invoices',
    title: 'חשבוניות',
    intro: 'רוב החשבוניות נכנסות לבד מהמייל. ה-API מיועד למערכת שמפיקה או מקבלת חשבוניות בעצמה. אחרי ההוספה החשבונית עוברת את אותן בדיקות כמו חשבונית מהמייל (כפילות, סף אישור).',
    endpoints: [
      {
        id: 'invoices.list', method: 'GET', path: '/v1/invoices', title: 'רשימת חשבוניות',
        explain: 'מחזיר חשבוניות, עם סינון לפי ספק ולפי טווח תאריכים.',
        query: [
          { name: 'supplierId', type: 'טקסט', desc: 'רק חשבוניות של ספק אחד.' },
          { name: 'from', type: 'תאריך', desc: 'מתאריך חשבונית.' },
          { name: 'to', type: 'תאריך', desc: 'עד תאריך חשבונית.' },
        ],
        exampleQuery: c => `supplierId=${c.supplierId}`,
        response: '200 — רשימה: id, supplierId, invoiceNumber, invoiceDate, amount, amountBeforeVat, vat, type, paid (true = סומנה "שולם" או משויכת לתשלום)',
      },
      {
        id: 'invoices.create', method: 'POST', path: '/v1/invoices', title: 'הוספת חשבונית',
        explain: 'מוסיף חשבונית (או זיכוי) לספק. היא נכנסת לכרטסת ומעדכנת את היתרה.',
        fields: [...SUPPLIER_REF.filter(f => f.name !== 'hp'), ...INVOICE_FIELDS],
        example: c => ({ supplierId: c.supplierId, invoiceNumber: '40021', invoiceDate: c.today, amount: 1180 }),
        response: '201 — { "id": "..." }',
        seeIn: 'חשבוניות, וכרטסת הספק',
      },
      {
        id: 'invoices.update', method: 'PUT', path: '/v1/invoices/{id}', title: 'עדכון חשבונית',
        explain: 'מתקן פרטי חשבונית. שינוי תאריך מעביר גם את הקובץ לתיקיית החודש הנכונה בדרייב.',
        fields: INVOICE_FIELDS.filter(f => f.name !== 'type').map(f => ({ ...f, required: false })),
        exampleId: c => c.invoiceId,
        example: () => ({ notes: 'אושר מול הספק בטלפון' }),
        response: '200 — { "success": true }',
        seeIn: 'חשבוניות',
      },
    ],
  },
  {
    id: 'delivery-notes',
    title: 'תעודות משלוח',
    intro: 'קליטת סחורה שהגיעה עם תעודה. התעודה נרשמת תמיד כשורה חדשה; אם יש מאותו ספק הזמנה או תעודה שמחכות — המערכת מציעה את החיבור במסך, ואדם מאשר. שום דבר לא מתחבר לבד.',
    endpoints: [
      {
        id: 'deliveryNotes.create', method: 'POST', path: '/v1/delivery-notes', title: 'הוספת תעודת משלוח',
        explain: 'רושם סחורה שהגיעה. התעודה מחכה לחשבונית ומופיעה ב"תעודות משלוח" ובכרטיס הספק.',
        fields: [
          ...SUPPLIER_REF,
          { name: 'noteNumber', type: 'טקסט', desc: 'מספר התעודה.' },
          { name: 'date', type: 'תאריך', desc: 'תאריך התעודה. בלי — היום.' },
          { name: 'items', type: 'טקסט', desc: 'מה הגיע — שורה לכל פריט.' },
          { name: 'amount', type: 'מספר', desc: 'הסכום שעל התעודה, אם יש.' },
        ],
        example: c => ({ supplierId: c.supplierId, noteNumber: '7781', date: c.today, items: '12 חולצות לבנות\n6 מכנסי פשתן' }),
        response: '201 — { "id": "..." }',
        seeIn: 'תעודות משלוח',
      },
      {
        id: 'deliveryNotes.update', method: 'PUT', path: '/v1/delivery-notes/{id}', title: 'עדכון תעודת משלוח',
        explain: 'מתקן מספר תעודה, תאריך או הערה.',
        fields: [
          { name: 'noteNumber', type: 'טקסט', desc: 'מספר התעודה.' },
          { name: 'date', type: 'תאריך', desc: 'תאריך התעודה.' },
          { name: 'notes', type: 'טקסט', desc: 'הערה.' },
        ],
        exampleId: c => c.deliveryNoteId,
        example: () => ({ notes: 'קרטון אחד הגיע פתוח' }),
        response: '200 — { "success": true }',
        seeIn: 'תעודות משלוח',
      },
    ],
  },
  {
    id: 'returns',
    title: 'חזרות',
    intro: 'סחורה שחוזרת לספק. החזרה לא משנה את היתרה — רק הזיכוי שהספק שולח עליה.',
    endpoints: [
      {
        id: 'returns.create', method: 'POST', path: '/v1/returns', title: 'הוספת חזרה',
        explain: 'פותח חזרה לספק. היא מחכה לזיכוי, וכשהזיכוי מגיע הם מתחברים.',
        fields: [
          { name: 'supplierId', type: 'טקסט', required: true, desc: 'מזהה הספק.' },
          { name: 'reason', type: 'טקסט', required: true, desc: 'סיבת ההחזרה (פגום, לא הוזמן, מידה לא נכונה...).' },
          { name: 'detail', type: 'טקסט', desc: 'מה בדיוק חזר.' },
          { name: 'date', type: 'תאריך', desc: 'תאריך ההחזרה. בלי — היום.' },
          { name: 'invoiceId', type: 'טקסט', desc: 'החשבונית שעליה הסחורה הגיעה, אם ידוע.' },
        ],
        example: c => ({ supplierId: c.supplierId, reason: 'פגום', detail: '2 חולצות עם כתם' }),
        response: '201 — { "id": "..." }',
        seeIn: 'חזרות',
      },
      {
        id: 'returns.update', method: 'PUT', path: '/v1/returns/{id}', title: 'עדכון חזרה',
        explain: 'מעדכן את פרטי החזרה או את המצב שלה.',
        fields: [
          { name: 'reason', type: 'טקסט', desc: 'סיבת ההחזרה.' },
          { name: 'detail', type: 'טקסט', desc: 'מה חזר.' },
          { name: 'status', type: 'טקסט', desc: 'נדחתה · ממתינה לזיכוי (זוכתה נקבע רק מזיכוי מקושר)' },
        ],
        exampleId: c => c.returnId,
        example: () => ({ status: 'נדחתה' }),
        response: '200 — { "success": true }',
        seeIn: 'חזרות',
      },
    ],
  },
  {
    id: 'notes',
    title: 'הערות',
    intro: 'הערה על ספק — נכנסת לפאנל ההערות של הספק, כמו הערה שנכתבה בחנות.',
    endpoints: [
      {
        id: 'notes.create', method: 'POST', path: '/v1/supplier-notes', title: 'הוספת הערה לספק',
        explain: 'מוסיף הערה כללית לספק. הערות לא נמחקות דרך ה-API.',
        fields: [
          { name: 'supplierId', type: 'טקסט', required: true, desc: 'מזהה הספק.' },
          { name: 'body', type: 'טקסט', required: true, desc: 'תוכן ההערה.' },
        ],
        example: c => ({ supplierId: c.supplierId, body: 'הספק מעדכן: משלוחים רק בימי שלישי' }),
        response: '201 — { "id": "..." }',
        seeIn: 'כרטיס הספק ← הערות',
      },
    ],
  },
]

export const ALL_ENDPOINTS: ApiEndpoint[] = API_GROUPS.flatMap(g => g.endpoints)

/** What a key may touch. Reading and writing are separate on purpose. */
/** `live` — what a real key can be given today; must match LIVE_SCOPES in hadas-api/v1.ts. */
export const API_SCOPES: { id: string; label: string; live?: 'read' | 'write' }[] = [
  { id: 'suppliers', label: 'ספקים', live: 'read' },
  { id: 'orders', label: 'הזמנות', live: 'write' },
  { id: 'payments', label: 'תשלומים' },
  { id: 'invoices', label: 'חשבוניות' },
  { id: 'delivery-notes', label: 'תעודות משלוח' },
  { id: 'returns', label: 'חזרות' },
  { id: 'notes', label: 'הערות' },
]

export const API_ERRORS: { code: string; title: string; when: string }[] = [
  { code: '200', title: 'עודכן', when: 'העדכון נשמר.' },
  { code: '201', title: 'נוצר', when: 'הרשומה נוספה; בתשובה המזהה שלה.' },
  { code: '400', title: 'חסר או לא תקין', when: 'שדה חובה חסר, תאריך לא בפורמט, סכום שאינו מספר. בתשובה — איזה שדה.' },
  { code: '401', title: 'לא מזוהה', when: 'אין מפתח, או שהמפתח בוטל.' },
  { code: '403', title: 'אין הרשאה', when: 'למפתח אין הרשאה לתחום הזה (למשל מפתח של הזמנות שמנסה לרשום תשלום).' },
  { code: '404', title: 'לא נמצא', when: 'אין רשומה עם המזהה הזה.' },
  { code: '405', title: 'מחיקה חסומה', when: 'כל בקשת DELETE. מחיקה אינה אפשרית דרך ה-API.' },
  { code: '409', title: 'צריך לבחור, או כבר קיים', when: 'כמה ספקים מתאימים לחיפוש (בתשובה — האפשרויות), ספק עם אותו ח.פ, או תשלום זהה.' },
  { code: '429', title: 'יותר מדי בקשות', when: 'יותר מ-60 בקשות בדקה למפתח. מחכים דקה ושולחים שוב.' },
  { code: '500', title: 'תקלה במערכת', when: 'שולחים שוב מאוחר יותר; אם חוזר — פונים אלינו.' },
]
