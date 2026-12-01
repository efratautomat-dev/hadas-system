#!/usr/bin/env node
// check-twins — the mechanical half of "these two files are twins".
//
// Some rules must exist twice. The frontend is bundled by Vite out of `src/`, the
// edge functions run on Deno, and `.vercelignore` keeps `supabase/` out of the
// frontend build — so neither side can import the other, and a shared rule has to
// be COPIED. spec/06-RULES.md §9 records what happens when such a copy is trusted
// to a comment: one ledger rule lived in three places and one supplier reported
// three different balances (9000 / 7000 / 6000).
//
// This script is the guard that a comment cannot be. It compares each twin pair
// below its header comment block and exits non-zero the moment they diverge.
//
//   node scripts/check-twins.mjs        (runs as part of `npm run lint` AND `npm run build`)
//
// ── Frontend-only build contexts ─────────────────────────────────────────────
// `.vercelignore` excludes `supabase/`, so in the VERCEL build the Deno half of
// every pair does not exist at all. That is deliberate, not drift — there is
// nothing to compare and nothing to be wrong. The script detects the whole tree
// being absent and skips those pairs.
//
// A MISSING FILE while the tree still HAS content is the opposite case and still
// fails: that means a twin was deleted or renamed, which is exactly the silent
// breakage this guard exists to catch.
//
// Note the test is "does the tree contain any files", NOT "does the directory
// exist". Vercel's .vercelignore removes the FILES and leaves the (now empty)
// directories behind — a first attempt at this checked for the directory, found
// it, concluded the tree was present, and failed the build.

import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The header comment block is the ONLY part allowed to differ: each copy needs to
 * say where it lives and which runtime it serves. It is defined as the run of
 * lines at the very top of the file that are blank or are `//` line comments, up
 * to the first line that is neither. Everything from that line on — including
 * every `//` comment inside the code — is compared byte for byte, after
 * normalising CRLF line endings and trailing blank lines (editor noise, not
 * logic). Deliberately narrow: no whitespace collapsing, no comment stripping, no
 * token normalisation, because every one of those would let a real behavioural
 * change slip through looking like formatting.
 */
function body(path) {
  const lines = readFileSync(resolve(ROOT, path), 'utf8').replace(/\r\n/g, '\n').split('\n')
  let i = 0
  while (i < lines.length && (lines[i].trim() === '' || lines[i].trim().startsWith('//'))) i++
  return lines.slice(i).join('\n').replace(/\s+$/, '') + '\n'
}

const sha = s => createHash('sha256').update(s).digest('hex').slice(0, 16)

const PAIRS = [
  {
    a: 'src/lib/ledgerEngine.ts',
    b: 'supabase/functions/_shared/ledgerEngine.ts',
    what: 'the supplier ledger engine (balance = opening + Σ invoices − Σ payments)',
  },
  {
    a: 'src/lib/lineItemsFormat.ts',
    b: 'supabase/functions/_shared/lineItemsFormat.ts',
    what: 'the line-item text format (item — quantity · ₪unit price)',
  },
  {
    a: 'src/lib/matching.ts',
    b: 'supabase/functions/_shared/matching.ts',
    what: 'the matching rules (payment↔invoice weekly job, delivery note↔invoice, credit note→return, explain* reasons)',
  },
  {
    a: 'src/lib/vat.ts',
    b: 'supabase/functions/_shared/vat.ts',
    what: 'Israeli VAT bands + amount completion',
    // KNOWN DIVERGENT — not a byte copy, and pretending otherwise would be the
    // lie this script exists to prevent. The VAT BANDS and the hole-filling
    // branch order do agree; the files differ in surface and in scope:
    //   · the UI copy adds `vatPercentFor`, `VAT_RATE_TODAY`, `EditedAmount` and
    //     the whole `edited` path (which field the user just typed) — ingest has
    //     no user typing anything, so its copy stops at hole-filling;
    //   · `completeAmounts` therefore has a different signature on each side
    //     (`(input, { rate, edited })` vs `(input, rate)`);
    //   · the UI copy accepts a `Date`, the Deno copy only an ISO string;
    //   · Deno style: semicolons, `unknown` instead of the local `AmountLike`.
    // Widening the comparison rule until this passed would have hidden the very
    // drift it is meant to catch. So the divergence is PINNED instead: the exact
    // content of both files is fixed by digest, and touching either one fails
    // this check until a human re-reads both sides and re-pins on purpose.
    divergent: {
      reason: 'UI copy carries the `edited` path and display helpers that ingest has no use for',
      pins: { a: '3e6be3b1783da729', b: '0d3f18487860be6d' },
    },
  },
]

let failed = 0
let skipped = 0
const say = (...m) => console.log(...m)

/** Any file at all under this path? Empty and absent both count as "nothing here". */
function hasAnyFile(rel) {
  const abs = resolve(ROOT, rel)
  if (!existsSync(abs)) return false
  for (const e of readdirSync(abs, { withFileTypes: true, recursive: true })) {
    if (e.isFile()) return true
  }
  return false
}

// Is the Deno half of the repo present at all? Empty or absent = a frontend-only
// build (Vercel strips it via .vercelignore). Any content = every twin must be there.
const denoTreePresent = hasAnyFile('supabase/functions')

for (const pair of PAIRS) {
  const missing = [pair.a, pair.b].filter(f => !existsSync(resolve(ROOT, f)))
  if (missing.length) {
    if (!denoTreePresent && missing.every(f => f.startsWith('supabase/'))) {
      skipped++
      say(`  skipped   ${pair.a}  (no supabase/ tree here — frontend-only build)`)
      continue
    }
    failed++
    say('')
    say(`  MISSING   ${pair.what}`)
    for (const f of missing) say(`            ${f} does not exist`)
    say('            A twin was deleted or renamed. Restore it, or remove the pair')
    say('            from PAIRS in scripts/check-twins.mjs on purpose.')
    say('')
    continue
  }

  const [ba, bb] = [body(pair.a), body(pair.b)]

  if (!pair.divergent) {
    if (ba === bb) {
      say(`  ok        ${pair.a}  ==  ${pair.b}`)
      continue
    }
    failed++
    const la = ba.split('\n'), lb = bb.split('\n')
    let n = 0
    while (n < la.length && n < lb.length && la[n] === lb[n]) n++
    say('')
    say(`  DIVERGED  ${pair.what}`)
    say(`            ${pair.a}`)
    say(`            ${pair.b}`)
    say(`            first difference at body line ${n + 1}:`)
    say(`              ${pair.a}: ${JSON.stringify(la[n] ?? '<end of file>')}`)
    say(`              ${pair.b}: ${JSON.stringify(lb[n] ?? '<end of file>')}`)
    say('            These two files are twins: the same rule, copied because Vite and')
    say('            Deno cannot import across the boundary. Apply the change to BOTH,')
    say('            byte for byte below the header comment.')
    say('')
    continue
  }

  const [ha, hb] = [sha(ba), sha(bb)]
  const { pins, reason } = pair.divergent
  if (ha === pins.a && hb === pins.b) {
    say(`  pinned    ${pair.a}  !=  ${pair.b}  (known divergence: ${reason})`)
    continue
  }
  failed++
  say('')
  say(`  UNPINNED  ${pair.what}`)
  say(`            ${pair.a}          ${ha}  (pinned ${pins.a})`)
  say(`            ${pair.b}  ${hb}  (pinned ${pins.b})`)
  say(`            This pair is recorded as KNOWN DIVERGENT (${reason}) and its`)
  say('            content is pinned, because a divergent twin cannot be diffed. One')
  say('            side just changed. Read both files, make the matching change on the')
  say('            other side, then update the pins in scripts/check-twins.mjs to the')
  say('            digests printed above. If the two are now identical, delete the')
  say('            `divergent` block instead and let them be compared properly.')
  say('')
}

// ── The v2 palette and its pre-JS fallback ─────────────────────────────────
// src/theme/palette.ts is the source of every fixed colour (the screens get it
// from applyBrand at startup, the PDF imports it). src/index.css keeps a copy in
// :root only so the first paint, before any JS, is already right. Same value on
// both sides, token by token — or the first paint and the app disagree.
{
  const pal = readFileSync(resolve(ROOT, 'src/theme/palette.ts'), 'utf8')
  const css = readFileSync(resolve(ROOT, 'src/index.css'), 'utf8')
  const want = new Map([...pal.matchAll(/'(--ds-[a-z0-9-]+)':\s*'(#[0-9A-Fa-f]{6})'/g)].map(m => [m[1], m[2].toUpperCase()]))
  const have = new Map([...css.matchAll(/(--ds-[a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})/g)].map(m => [m[1], m[2].toUpperCase()]))
  const off = [...want].filter(([k, v]) => have.get(k) !== v).map(([k, v]) => `${k}: palette ${v} / index.css ${have.get(k) ?? '(missing)'}`)
  const extra = [...have.keys()].filter(k => !want.has(k)).map(k => `${k}: in index.css only`)
  if (off.length || extra.length) {
    failed++
    say('')
    say('  PALETTE   src/theme/palette.ts  !=  src/index.css :root fallback')
    for (const l of [...off, ...extra]) say(`            ${l}`)
    say('            palette.ts is the source; copy its value into index.css.')
  }
}

// ── Sample data only in demo mode ───────────────────────────────────────────
// Five hooks used to put the FICTITIOUS demo rows (mockData / FALLBACK_*) on the
// production screen whenever a read came back empty or failed (fixed 29.11.2026).
// Any line in src/ that hands sample rows to state must carry DEMO_MODE on the
// same line — `if (DEMO_MODE) setData(mockX)` — or the build fails.
{
  const walk = (dir) => readdirSync(resolve(ROOT, dir), { withFileTypes: true }).flatMap(d =>
    d.isDirectory() ? walk(`${dir}/${d.name}`) : /\.(ts|tsx)$/.test(d.name) ? [`${dir}/${d.name}`] : [])
  const bad = []
  for (const f of walk('src')) {
    if (f.startsWith('src/data/') || /\/demo[A-Z][A-Za-z]*\.ts$/.test(f)) continue
    readFileSync(resolve(ROOT, f), 'utf8').split('\n').forEach((line, i) => {
      if (/set[A-Z]\w*\(\s*(mock[A-Z]\w*|FALLBACK_\w+)/.test(line) && !line.includes('DEMO_MODE')) bad.push(`${f}:${i + 1}  ${line.trim()}`)
    })
  }
  if (bad.length) {
    failed++
    say('')
    say('  DEMO DATA  sample rows reach state without a DEMO_MODE guard:')
    for (const l of bad) say(`            ${l}`)
  }
}

if (failed) {
  say(`check-twins: ${failed} twin pair(s) out of sync.`)
  process.exit(1)
}
say(
  `check-twins: ${PAIRS.length - skipped} twin pair(s) in order` +
  (skipped ? `, ${skipped} skipped (frontend-only build).` : '.'),
)
