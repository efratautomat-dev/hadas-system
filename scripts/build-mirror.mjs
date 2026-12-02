#!/usr/bin/env node
// build-mirror — publishes a customer's own copy of the system on the vendor server.
//
// Why a copy exists at all: the shop's tablet WebView would not load the Vercel
// deployment, on a device whose Chrome loaded it without trouble. Rather than keep
// guessing at the difference, the app points at a copy served from the same host
// that the WebView demonstrably does load. Same code, same Supabase project, same
// data — only the origin differs.
//
// The copy is therefore NOT a second system. It is the same build, and the only
// thing that can go wrong with it is falling behind — which is invisible from the
// outside and shows up as "but on my computer it looks different". That is exactly
// why this runs as part of `npm run deploy` instead of being remembered.
//
//   node scripts/build-mirror.mjs            every client that has a mirror
//   node scripts/build-mirror.mjs hadas      one of them
//
// Each client's connection settings live in `.env.<code>` (gitignored — it holds
// the public anon key, which is public by design, but it is still per-customer
// configuration and does not belong in the repo).

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { listClients, loadClient } from './lib/clients.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MIRROR_ROOT = process.env.MIRROR_DIR ?? '/home/runner/hadas-demo/html'

const step = (msg) => console.log(`\n\x1b[1m▸ ${msg}\x1b[0m`)
const info = (msg) => console.log(`  ${msg}`)
const warn = (msg) => console.log(`  \x1b[33m! ${msg}\x1b[0m`)

/** A client has a mirror when its site is served from this very server. */
function mirrorPath(client) {
  const m = String(client.siteUrl).match(/^https:\/\/[^/]+\/([^/]+)\/?$/)
  return m ? m[1] : null
}

const only = process.argv[2]
const codes = only ? [only] : listClients()
let built = 0
// A client whose mirror could not be built. Collected rather than thrown at once so
// one broken client does not stop the others from updating, and reported at the end
// with a non-zero exit. This used to be a yellow line and `continue`: from 14.10 to
// 02.12.2026 every deploy skipped the shop's mirror that way (the env file lived in
// another checkout), and the tablets ran a seven-week-old build against a database
// that had moved on. A mirror that did not update is a FAILED deploy.
const failed = []
const fail = (msg) => {
  console.log(`  \x1b[31m✗ ${msg}\x1b[0m`)
  failed.push(msg)
}

for (const code of codes) {
  const client = loadClient(code)
  const sub = mirrorPath(client)
  if (!sub) continue

  const envFile = resolve(ROOT, `.env.${code}`)
  if (!existsSync(envFile)) {
    fail(
      `${code}: .env.${code} חסר ב-${ROOT} — העותק ב-${client.siteUrl} לא נבנה ונשאר על גרסה ישנה.\n` +
        `    העתיקי אותו מה-checkout שבו הוא קיים (למשל /home/runner/hadas-android/.env.${code}) והריצי שוב.`,
    )
    continue
  }

  step(`mirror — ${client.label} → ${client.siteUrl}`)

  // Read the per-customer settings rather than inheriting whatever .env happens
  // to say: the repo's own .env points at the DEV project, and a mirror built
  // against it would look right and show the wrong data.
  const env = { ...process.env }
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }

  // The brand's logo and favicon are root-absolute paths (`/logo.png`) because on
  // Vercel the app sits at the root. A mirror sits under `/<sub>/`, and there the
  // same path resolves against the HOST's root, which is the public demo: the
  // tablet showed the demo's file, or nothing once the demo stopped shipping it.
  // So the same values as Vercel's work here unchanged, and an already-prefixed
  // one is left alone. Favicon unset = the product default, which has the same problem.
  if (!env.VITE_BRAND_FAVICON) env.VITE_BRAND_FAVICON = '/favicon.png'
  for (const k of ['VITE_BRAND_LOGO', 'VITE_BRAND_FAVICON']) {
    const v = env[k]
    if (v && v.startsWith('/') && !v.startsWith(`/${sub}/`)) env[k] = `/${sub}${v}`
  }

  const out = `dist-${code}`
  execFileSync('npx', ['vite', 'build', `--base=/${sub}/`, '--outDir', out], { cwd: ROOT, env, stdio: 'inherit' })
  execFileSync('rsync', ['-a', '--delete', `${ROOT}/${out}/`, `${MIRROR_ROOT}/${sub}/`], { stdio: 'inherit' })

  // Check what is SERVED, not what was copied: a proxy cache or a wrong mount would
  // keep the old build live behind a sync that succeeded.
  const entry = (html) => html.match(/assets\/index-[^"']+\.js/)?.[0]
  const builtEntry = entry(readFileSync(resolve(ROOT, out, 'index.html'), 'utf8'))
  let liveEntry
  try {
    const res = await fetch(client.siteUrl, { cache: 'no-store' })
    liveEntry = entry(await res.text())
  } catch (e) {
    liveEntry = `fetch failed: ${e.message}`
  }
  if (!builtEntry || liveEntry !== builtEntry) {
    fail(`${code}: ${client.siteUrl} מגיש ${liveEntry ?? 'דף בלי bundle'} — ציפינו ל-${builtEntry}`)
    continue
  }

  info(`${client.siteUrl} updated → ${builtEntry}`)
  built += 1
}

if (failed.length) {
  console.log(`\n\x1b[31m✗ ${failed.length} עותק(י) לקוחות לא עודכנו — הטאבלטים נשארים על הגרסה הקודמת.\x1b[0m`)
  process.exit(1)
}
if (built === 0 && !only) info('no client is mirrored on this server — nothing to do')
