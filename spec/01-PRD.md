# 01 — Product Requirements (PRD)

> Screen-by-screen product requirements for the Hadas rebuild. For each screen: **purpose**,
> **what the user sees**, **actions**, and **what's NEW vs the current system**. Status values,
> colors and labels follow the unified taxonomy in `06-RULES.md`. The data model is the existing
> production schema — see `02-ERD.md`.

---

## Roles (applies to every screen)

- **Manager** — full access: cost prices, payments, statements, alerts, settings, employees.
- **Employee** (6 of them) — operational only: suppliers, invoices (no cost prices), delivery
  notes, returns. **No** payments, statements, or alerts.

See `06-RULES.md` for the enforcement model (RLS + service-role writes).

---

## 1. Dashboard

- **Purpose:** at-a-glance state of the business — what needs attention today.
- **User sees:** summary cards (total owed, open credits, open alerts, this month's invoice
  count), recent activity, and shortcuts into the screens that need action.
- **Actions:** click through to any flagged item (alert, mismatch, unmatched delivery note).
- **NEW vs current:** surface the two confirmed reports — **debt by supplier** and
  **open credits** — directly as dashboard widgets.

---

## 2. Suppliers (+ SupplierDetail + Ledger)

- **Purpose:** the master list and the per-supplier financial picture.
- **User sees:**
  - **Suppliers list:** searchable table (name, category, balance, contact). Shows **active**
    suppliers by default; inactive ones are hidden and surfaced via an **"inactive" filter/search**.
  - **SupplierDetail:** supplier header (details, tax id, category, opening balance) + tabs.
  - **Ledger:** chronological line of opening balance, invoices (+), credit notes (negative
    invoices, −), payments (−), with a running balance.
- **Actions:** create / edit a supplier; **activate / deactivate** (inactive/active toggle); edit
  opening balance + opening-balance date; view ledger. Hard delete is blocked if invoices reference
  the supplier (`409 HAS_INVOICES`) — **deactivation replaces deletion** for suppliers with history.

### Supplier form — CONFIRMED (2026-07-28)

The add/edit form is a **centred 640px column over the list**, built from the **same components as
the categories form in Settings** (`components/ui/form.tsx` — `SectionCard` / `Field` / `TextInput`
/ `Select` / `Textarea`, shared by both screens, not copied). It previously rendered **inside a
grid cell** in card view, squeezing ten fields across four groups into a third of the screen.

- Identical in the **card and table** views — the form no longer belongs to either.
- The list stays mounted behind it, dimmed, so search / filters / scroll survive a cancel.
- Dismissed by **Esc**, the ✕, ביטול, or a click outside.
- Grouped as before: פרטי זיהוי · פרטי קשר · כספי · כללי.

### Supplier detail (manager) — CONFIRMED (2026-07-28)

The manager gets the **same card-per-section layout the employees already have**, extended with
the two sections that were missing entirely — **חזרות** and **התאמת כרטסת**.

- **Six cards** across the top: כרטסת · חשבוניות · תעודות משלוח · חזרות · תשלומים · התאמת כרטסת.
  Each shows its record count (כרטסת shows the current balance); **התאמת כרטסת carries a red badge**
  counting rows in `mismatch` / `needs_review`.
- **Clicking a card opens that section full width BENEATH the cards** — not in a side pane. These
  tables are wide (תאריך · סוג · אסמכתא · חובה · זכות · יתרה); a half-screen pane would force
  horizontal scrolling, and on tablet each pane would be ~380px. There is also no need to read two
  sections at once, unlike the invoice screen where the scan and the fields are used together.
- Header, identity fields and the four financial stat cards stay **above** the cards, always visible.
- Everything links by **`supplier_id`**, never by name (`06-RULES.md §2b`).
- Return statuses render through the **gray-fallback** rule (`06-RULES.md §1`) — returns carry a
  mixed vocabulary (`אושר`/`בטיפול`/`נדחה` from the UI, `הסתיים` from ingest).
- **NEW vs current:**
  - **Active/inactive toggle:** inactive suppliers drop out of the default list and are reachable
    only via the inactive filter — the supported way to retire a supplier while keeping history
    (see `02-ERD.md §C`).
  - Balance is **computed in the frontend** (`opening_balance + Σ invoices − Σ non-cancelled
    payments`) — **no balance RPCs** (the old `increment/decrement_supplier_balance` calls are
    dead — see `06-RULES.md §2`, `09-IDEAS.md`). Credit notes are **negative invoices** already in
    Σ invoices; returns do not move the balance directly. Employees see the ledger **without cost
    prices**.

---

## 3. Invoices

- **Purpose:** every supplier invoice (and credit note as a negative invoice).
- **User sees:** list with supplier, number, date, total, duplicate/error flags;
  **two-pane detail view** — the source document on the **right**, every field on the **left**.
- **Actions:** create manual invoice; edit; delete (trashes the Drive file first,
  then cleans alerts + Storage + row); **convert charge ⇄ credit note** (`06-RULES.md §2c`).
- **Marks, decided 28.11.2026 — no invoice status:** what an invoice shows is
  `שולם` (with `אוטומטי` when the weekly run closed it) / `לא סומנה` / `לפני תחילת המעקב`
  — all from `invoice_payments` (`PaidMark`) — plus `ממתינה לאישור`, `כפילות`, `שגיאה`,
  `בהסדר` and `נבדק`. The old derived trio (`ממתין` / `בבדיקה` / `הועבר לרו״ח`) and the
  "הועבר לרו״ח" checkbox are **gone**; `transferred_at` is no longer written (the column
  keeps its history) and the API's `paid` comes from the paid mark.
  `line_items` is unified to **jsonb** (see `02-ERD.md`).

### Detail view — CONFIRMED (2026-07-28)

- **Two panes, no preview popup.** The document renders **inline on the right** and is
  **sticky**, so it stays put while the fields on the left scroll — the owner types while
  looking at the scan. The old eye-icon → modal is replaced by **"הגדל"** (full screen) and
  an open-in-new-tab link in the pane header; both still use the shared renderer, so
  multi-page PDFs keep the browser/Drive viewer.
- **Stacks below 1100px** (document above, fields below) rather than squeezing two panes.
- **"אין מסמך מצורף" state** for rows with neither `storage_url` nor `drive_file_link`.
- The pane resolves its URL **on mount** with a **1-hour** signed Storage URL (the old 120s
  preview URL expired mid-review).
- **Two invoice numbers, clearly separated:**
  - **`invoice_number` — "מספר חשבונית של הספק"**: the number printed on the document.
    Editable, and it is the **headline** of the detail view.
  - **`id` — "מספר במערכת"**: the system key (`INV-YYYY-NNN`). **READ-ONLY** — it is the
    target of `PUT /invoices/:id`, so editing it sent the save to a non-existent row and the
    change vanished silently.
- **Any one of the three amounts is editable** and derives the other two, to the **agora**.
  The three are **never left partially blank**: a row that arrives with only a total is completed
  at ingest and again when opened. See `06-RULES.md §3`.

---

## 4. Payments

- **Purpose:** payments made to suppliers (manual or email-ingested).
- **User sees:** list with supplier, amount, type, date, value date, reference;
  not-yet-exported payments highlighted for Bizibox export.
- **No payment status, decided 28.11.2026:** a payment is paid once the payment order was
  given, even before its value date. The only state is **`בוטל`** (`status='cancelled'`);
  everything else is stored `paid` (manual, email ingest, restore). A payment linked to an
  invoice (`invoice_payments`, from either side) marks that invoice `שולם`.
- **Actions:** create manual payment (an identical supplier + amount + value date asks
  "זה תשלום נוסף?" first); edit; **cancel** (reversible); delete (hard); mark
  Bizibox-exported (batch); create payment from an alert.
- **NEW vs current — CONFIRMED:**
  - **`reference` field is OPTIONAL.** Remove the required-validation on the form; the column is
    already nullable.
  - Manager-only screen (employees have no payments access).

---

## 5. DeliveryNotes — **NEW screen**

- **Purpose:** record goods receipts (delivery notes / תעודות משלוח) and match them to invoices.
- **Structure:** **structurally identical to Returns** (same two-view layout, same matching UX).
- **User sees — TWO views:**
  - **(a) "Arrived documents"** — delivery notes that came in **by email**, shown with supplier
    name + AI-parsed fields (number, date, amount, line items) and a link to the source document.
  - **(b) "קליטת סחורה" (goods receipt)** — the real-world case is **goods arriving WITHOUT a
    delivery note**: the employee **enters a supplier and lists the items manually**. This is a
    first-class record and **MUST be persisted to the DB** (`POST /delivery-notes`).
    > ⚠️ Today this is a **bug** — the manual add is local-state only and never persisted
    > (see `08-BUGS.md`). The rebuild must persist it.
  - When a **goods-receipt** row is matched to an **arrived** document, it shows a
    **"Show supplier document"** button linking to the document viewer.
- **Actions:** create a manual goods-receipt entry (persisted); edit; link/unlink to an invoice;
  **accept or correct** the AI-suggested match (matching is AI-suggested, manual correction always
  allowed).
- **NEW vs current:** this whole screen is new. Status: `pending`→`new`, `linked`→`matched`,
  `unlinked`→`new`, `archived`→`done`.

---

## 6. Returns

- **Purpose:** goods returned to suppliers, tracked until a supplier credit note closes the credit.
- **User sees — TWO views (same pattern as DeliveryNotes):**
  - **(a) "Arrived documents"** — credit notes received **by email**, with supplier name +
    AI parsing.
  - **(b) "Manual entry"** — returns logged by staff.
  - A matched row shows the **"קישור לחשבונית זיכוי"** button, which opens the linked credit-note
    document in the viewer.
- **Actions:** create a manual return; edit; **accept/correct AI-suggested match** to an arrived
  credit note; **print the return document**.
- **NEW vs current — CONFIRMED:**
  - **Manual-create form has NO amount field** — the return is **tracking only** (supplier, reason,
    original invoice, detail, employee, date). Amount is set later by the matching credit note.
  - **Status is just `new` (חדש) → `closed` (נסגר).** A return starts `new`; when a credit note
    with the **same supplier + same amount** arrives it auto-matches, links the two documents, and
    flips the return to **`closed`** (see `06-RULES.md §2a`). No `in_progress`/`done`/`cancelled`
    for returns.
  - The **printable return document stays as today**.
  - Two-view + AI matching layout is new.

---

## 7. StatementReconciliation

- **Purpose:** reconcile each supplier's monthly statement against our ledger.
- **User sees:** incoming statements with our balance, vendor balance and their difference as
  plain numbers, and **her own check**: `חדש` / `תואם` / `לא תואם` / `לא תואם · N תנועות חדשות`.
- **Actions:** upload/ingest a statement; compare by hand ("בדקתי · תואם / לא תואם",
  `statement_checks`); resolve with notes.
- **MANUAL CHECK ONLY — decided 28.11.2026.** The system **does not** compare a statement
  against the ledger any more: no automatic `תואם`/`לא תואם` chip, no `statement_mismatch`
  alert, no verdict written to `vendor_statements.status` (ingest files every statement
  `needs_review`, shown as `חדש`). Ingest still extracts and stores the **closing balance and
  the period**, and records our ledger figure on the filing day. Manager-only.

### SPECIFIED (2026-08-02) — how the reconciliation actually works

Six decisions taken with the owner. They are what the implementation follows; treat a
divergence from any of them as a bug, not as latitude.

1. **The AI extracts ONE number: the supplier's closing balance.** Plus `hp` and the
   statement's own period, for filing. It does **not** parse the statement's rows.
   No unambiguous closing balance on the document ⇒ `null`, never a guess or a
   self-computed total.
2. **The comparison is balance-against-balance.** The line-by-line detail is read by
   eye — the supplier's document sits beside our ledger and the manager finds the gap.
   Row-to-row matching is deliberately **out of scope**; the screen exists to make the
   two totals and their difference obvious, not to automate the argument.
3. ~~**The comparison runs in ingest, when the statement arrives.**~~ **Reversed
   28.11.2026:** there is no automatic comparison and no `statement_mismatch` alert — the
   owner checks each statement by hand. Ingest only records the figures (the Deno twin of
   the ledger engine is still what computes our filing-day figure, `06-RULES.md §9`).
4. **A statement with no ח.פ and no usable name is identified by the sending address.**
   Order: `hp` → `suppliers.email` → name (0.85 fuzzy) → the address that has sent this
   supplier's **invoices** before (`invoices.email_sender`) → orphan. **Exact evidence
   beats a guess**, which is why the address is tried before the name — the heading of a
   כרטסת is frequently *our* card in *their* books, so the name is exactly where a fuzzy
   match goes wrong. The route taken is
   stored in `match_method` and **shown to the manager**, with a `שינוי ספק` override —
   an automatic match is offered, never imposed. A statement **never creates a supplier
   card**: the heading of a כרטסת is frequently *our* name in *their* books, so a card
   minted from it would then attract real invoices and split a live balance in two.
5. **The reconciliation view is a full page**, not a modal.
6. **Mail and WhatsApp are composed but not sent.** The message is prefilled from the
   real figures and is editable; the send button is deliberately inert.

**A supplier `בהסדר תשלום`** is "excluded from balance tracking": the screen shows the
**true** ledger figure with a banner. It must **not** pass
`paymentArrangement` into `buildLedger` — that option zeroes the closing balance for
display and would print ₪0 beside the supplier's real number.

**Still not built:** sending; row-level matching (out of scope by decision 2).

---

## 8. Alerts

- **Purpose:** the action queue — everything the system flags for a human.
- **User sees:** alert list by severity/color, each with a Hebrew label and a click action
  (see `07-ALERTS.md` for the full type catalog).
- **Actions:** open (→ marks read), resolve, delete; resolved alerts hidden from the main view.
- **NEW vs current:** super-rules formalized (opened→read, deleted-duplicate→resolves both,
  resolved→hidden). Two new types: `supplier_details_review`, `return_amount_mismatch`.
  StatusBadge **must** have a gray fallback (see `06-RULES.md`). Manager-only.

---

## 9. Settings

- **Purpose:** app configuration and admin.
- **User sees:** key/value app settings, employees list, category pool, allowed users.
- **Actions:** manage employees (CRUD), edit settings, manage allowed users / roles.
- **NEW vs current:** Drive folder targets are configured via **env vars**, not in the UI or any
  spec doc (`DRIVE_FOLDER_INVOICES` etc. — see `03-STACK.md`). Manager-only.

### Category management (C10) — **manager-only**

The owner manages the **category list** from Settings.

- **Actions:** **add / edit / delete / merge** categories.
- **Two consumers, one source:** managed categories feed BOTH (1) the **category picker** in manual
  forms (invoices, suppliers) and (2) the **list the AI extraction chooses from** during document
  parsing. Adding a category makes it immediately available to both (see `06-RULES.md` — AI
  category selection).
- **MERGE:** merging two categories into one **re-points** every invoice / record tagged with the
  old category to the merged category — **no orphaned tags**.
- **DELETE:** deleting a category in use is **blocked or requires reassignment** — either prevent
  the delete or prompt to reassign its records to another category. **Never silently orphan.**
  (Confirm exact block-vs-reassign behavior in the build.)
- **Backing store:** the existing `categories` table (name + `usage_count`) and
  `supplier_categories` — **no schema change** (see `02-ERD.md`).

---

## 10. Email ingest (background, surfaced in UI)

- **Purpose:** turn inbound emails into records automatically.
- **Pipelines:** invoices/credit notes, payments, delivery notes, returns, statements — each
  read from a labelled mailbox, extracted with AI, filed to Drive + Storage, deduped, inserted,
  and alerted on low confidence / errors.
- **User sees:** ingested items appear in their respective "arrived documents" views; low-confidence
  or failed items raise alerts.
- **NEW vs current:** delivery notes and returns each gain the **"arrived documents" view** fed by
  the email pipeline, with AI-suggested matching to manual rows.

---

## 11. Permissions

- **Purpose:** enforce the manager / employee split.
- **Behavior:** role comes from `allowed_users(email → role)`. Frontend reads via the authenticated
  anon client (RLS-governed); writes go through `hadas-api` with the service-role key. Employees
  are blocked from payments, statements and alerts at the data layer (RLS), not just the UI.
- **NEW vs current:** documented as a first-class screen-gating contract across all screens above.
