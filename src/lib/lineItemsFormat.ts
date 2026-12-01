// The line-item TEXT FORMAT — one shape, written by two runtimes.
//
// `delivery_notes.line_items` is a text column, and until now two different
// producers wrote into it with no agreement about what they were writing:
//
//   the typed / handwritten path  wrote  "עגבניות — 12 · ₪4.90"
//   the email extractor           wrote  whatever the model returned, usually a
//                                        bare item name with the quantity and the
//                                        price dropped on the floor
//
// The owner: "יש בכל תעודה טבלה מסודרת של פריט מחיר עלות וכמות למה זה לא עולה?"
// It did not come up because the extractor was never asked for it — the prompt
// said "רשימת פריטים כטקסט פשוט", which is an instruction to flatten the table.
//
// This file is the agreement. It is copied verbatim to
// `supabase/functions/_shared/lineItemsFormat.ts` so the Deno edge functions can
// WRITE the format the React screens PARSE; `scripts/check-twins.mjs` compares
// the two below this header and fails the build the moment they drift. Zero
// imports, for the same reason ledgerEngine has none.
//
// Why a text format rather than a jsonb column: three years of rows are already
// text, the note that arrives tomorrow may be a photo with no table in it at all,
// and a format that degrades to a plain list of names is one that never loses a
// document. Round-tripping is best-effort by design — `parseLines` returns what
// it can read and leaves the rest as the item name, because a line nobody can
// parse is still a line somebody wrote down.

export interface ParsedLine {
  item: string
  /**
   * דגם / מק״ט — optional, and optional in the strong sense: most deliveries
   * carry none, the printed sheet leaves the column blank, and a row without one
   * must read exactly as it did before this field existed.
   *
   * Written as a bracketed tag right after the item — `חוט כותנה [מק״ט 4412]` —
   * so every line stored before today still parses to precisely the same three
   * fields, and a supplier's own text containing a dash or a ₪ is unaffected.
   */
  sku: string
  /** '' when the note did not say. Not 1 — an assumed quantity is a made-up one. */
  quantity: string
  /** Cost per UNIT, as printed. '' when absent. */
  price: string
}

/** ` — 12` for the quantity, ` · ₪4.90` for the unit price. Both optional. */
export function lineToText(l: ParsedLine): string {
  const item = l.item.trim()
  if (!item) return ''
  // Empty stays ABSENT rather than becoming `[מק״ט ]`: a blank tag would make
  // every old row differ from its own re-save, and the panel would show brackets
  // around nothing.
  const sku = (l.sku ?? '').trim() ? ` [מק״ט ${(l.sku ?? '').trim()}]` : ''
  const q = l.quantity.trim() ? ` — ${l.quantity.trim()}` : ''
  const p = l.price.trim() ? ` · ₪${l.price.trim()}` : ''
  return `${item}${sku}${q}${p}`
}

/** One line per item, in the shape a typed receipt has always been stored in. */
export function linesToText(lines: ParsedLine[]): string {
  return lines.map(lineToText).filter(Boolean).join('\n')
}

/**
 * Read the format back. Best-effort, and deliberately forgiving:
 *
 * - a line that matches fully gives item + quantity + price
 * - a line with only one of them gives that one
 * - a line that matches nothing becomes an item with no figures, which is exactly
 *   what the old rows are and what a photo of a handwritten page produces
 *
 * It never throws and never drops a line. A parser that discards what it cannot
 * read turns a note the reader could still have used into an empty panel.
 */
export function parseLines(text: string | null | undefined): ParsedLine[] {
  if (!text) return []
  return String(text)
    .split('\n')
    .map(raw => raw.trim())
    .filter(Boolean)
    .map(raw => {
      // Price first: it is anchored by the ₪ and so is the least ambiguous.
      // `·` is the separator the writer emits, but a note pasted by hand may use
      // a plain dash, so the currency sign is what actually identifies it.
      let rest = raw
      let price = ''
      const priceMatch = rest.match(/[·|-]?\s*₪\s*([\d.,]+)\s*$/)
      if (priceMatch) {
        price = priceMatch[1].replace(/,/g, '')
        rest = rest.slice(0, priceMatch.index).trim()
      }
      // Quantity: an em-dash and a number at the end of what is left. A dash
      // INSIDE a product name ("קמח 1-2") survives, because the number must be
      // the last thing on the line.
      let quantity = ''
      const qtyMatch = rest.match(/\s[—–-]\s*([\d.,]+)\s*$/)
      if (qtyMatch) {
        quantity = qtyMatch[1].replace(/,/g, '')
        rest = rest.slice(0, qtyMatch.index).trim()
      }
      // The model / SKU tag, taken out of whatever is left. Read AFTER the
      // figures so a tag containing a dash or a number cannot be mistaken for a
      // quantity, and absent from a line that never carried one.
      let sku = ''
      const skuMatch = rest.match(/\[\s*מק["״']?ט\s*([^\]]+)\]/)
      if (skuMatch) {
        sku = skuMatch[1].trim()
        rest = (rest.slice(0, skuMatch.index) + rest.slice(skuMatch.index! + skuMatch[0].length)).trim()
      }
      return { item: rest.replace(/[·—–-]\s*$/, '').trim(), quantity, price, sku }
    })
    .filter(l => l.item || l.quantity || l.price || l.sku)
}

/** Σ unit price × quantity, and ONLY when every line carries a price.
 *
 * `null` means "not known", which is a different claim from zero. A partial sum
 * looks like the delivery's value and is not — and nobody re-checks a figure that
 * is already sitting there. Same rule as `lineTotal` in `./lineItems`, which is
 * the editor's copy of this arithmetic for lines being typed.
 */
export function parsedTotal(lines: ParsedLine[]): number | null {
  const filled = lines.filter(l => l.item)
  if (filled.length === 0) return null
  if (filled.some(l => !l.price)) return null
  return filled.reduce((s, l) => s + (Number(l.price) || 0) * (Number(l.quantity) || 1), 0)
}

/**
 * A money figure written inside free text, in any of the shapes it turns up in:
 * `₪4.90`, `· ₪ 1,234.50`, `₪-4.90`, `- ₪4.90`, `4.90 ₪`, `4.90₪`, `12 ש״ח`.
 * Anywhere on the line, not only at its end — a price in the middle of a line is
 * still a price (`עגבניות ₪4.90 — 12` is how a pasted note can read, and how a
 * typed one could be made to read on purpose). The separator in front of it goes
 * with it, so `עגבניות — 12 · ₪4.90` becomes `עגבניות — 12`.
 *
 * Mirrored in SQL by the employee line-items mask migration — change both.
 */
// Three more shapes (review 01.12, small 6) — prices written without a currency
// sign, in lines that did not come from linesToText (handwriting, old rows):
// a figure after × / * / @ or a spaced x ("10 × 4.90", "10 x 4.90"), and any
// number with exactly two decimals, which is how amounts are written and
// quantities almost never are. supabase/migrations/20261201020000 masks with
// the SAME pattern — the view and restoreStoredPrices must agree on what was
// hidden, or an employee's edit would drop what she could not see.
const PRICE_TOKEN =
  /[ \t]*[·|]?[ \t]*(?:-[ \t]*)?₪[ \t]*-?[ \t]*[\d.,]*\d[\d.,]*|[ \t]*[·|]?[ \t]*-?[\d.,]*\d[\d.,]*[ \t]*(?:₪|ש["״']?ח(?![֐-׿]))|[ \t]*[×*@][ \t]*-?\d[\d.,]*|[ \t]+[xX][ \t]+\d[\d.,]*|[ \t]*(?<![\d.,])\d+[.,]\d{2}(?![\d.,])/g

/**
 * The same text with every price taken out — what an employee is shown.
 *
 * Delivery-note line items are stored as TEXT with the price inline
 * (`עגבניות — 12 · ₪4.90`), so masking the amount columns alone still leaves
 * the price readable inside the line. Every `PRICE_TOKEN` on every line goes,
 * wherever it sits. The database view applies the same expression for
 * production (see the employee line-items mask migration); this is the screen's
 * copy, so the demo — which has no views — shows what production will.
 */
export function stripPrices(text: string | null | undefined): string {
  if (!text) return ''
  return String(text)
    .split(/\r?\n/)
    .map(l => l.replace(PRICE_TOKEN, ''))
    .join('\n')
}

/** Item / SKU text from an employee: every price figure out, and the ₪ sign
 *  itself, so nothing she types can be read back as a price by `parseLines`. */
function scrubText(s: string | null | undefined): string {
  return stripPrices(s ?? '').replace(/₪/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * An employee's edit of an item list, with the STORED prices put back — the
 * only prices it can carry. The owner's rule: an employee never sees or types a
 * price. She reads the list without prices (the `_v` views strip them), so the
 * text she saves has none, and saving it as-is would erase the owner's.
 *
 * Every price in her text is dropped, wherever it sits — the trailing one, and
 * one typed into the item or the מק״ט (`Foo ₪999 —` would otherwise be stored as
 * item `Foo ₪999` and read back by `parseLines` later as a price of 999).
 *
 * Then each line takes a stored price only from a stored line with the SAME
 * identity (item + מק״ט, whitespace collapsed, price figures ignored):
 *   1. the stored line in the same position, when its identity is the same —
 *      so two identical lines keep their own prices where they stand;
 *   2. otherwise the first unclaimed stored line with that identity.
 * Each stored price is given once. A line she RENAMED, or added, gets no price:
 * a price never moves to a line whose item text differs from the one it was
 * stored on. The rename is the honest cost — the line keeps its quantity, the
 * manager sees it unpriced and can enter the price again. Before, a renamed line
 * took the price of its position, which let a price be walked from one item to
 * another by renaming, saving and renaming back.
 */
export function restoreStoredPrices(edited: string, stored: string): string {
  const old = parseLines(stored)
  const neu: ParsedLine[] = parseLines(edited).map(l => ({
    item: scrubText(l.item), sku: scrubText(l.sku), quantity: l.quantity, price: '',
  }))
  const ident = (l: ParsedLine) => `${scrubText(l.item)}|${scrubText(l.sku)}`
  const used = new Set<number>()
  const given = new Set<number>()
  // A stored line whose ITEM text carried a hidden figure ("10 × 4.90" — no
  // "· ₪" field to restore) keeps its original text when she leaves the line
  // as she saw it: she could not see that part, so she cannot have meant to
  // remove it.
  const keepHidden = (l: ParsedLine, o: ParsedLine) => {
    l.price = o.price
    if (stripPrices(o.item) !== o.item) l.item = o.item
  }
  neu.forEach((l, i) => {
    if (i < old.length && ident(old[i]) === ident(l)) {
      used.add(i); given.add(i); keepHidden(l, old[i])
    }
  })
  neu.forEach((l, i) => {
    if (given.has(i)) return
    const j = old.findIndex((o, k) => !used.has(k) && ident(o) === ident(l))
    if (j >= 0) { used.add(j); keepHidden(l, old[j]) }
  })
  return linesToText(neu)
}
