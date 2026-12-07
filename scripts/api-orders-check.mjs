#!/usr/bin/env node
// api-orders-check — does a repeated POST /v1/orders open ONE order?
//
//   npm run check:api      (needs docker; touches no real database)
//
// Runs the real hadas-api and the real api_keys migration on a throwaway Postgres +
// PostgREST: the guarantee is a unique index, so a fake database would prove nothing.

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const NAME = `hadas-api-check-${process.pid}`
const docker = (args, input) => execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const sql = (q) => docker(['exec', '-i', `${NAME}-db`, 'psql', '-U', 'postgres', '-h', '127.0.0.1', '-qtA', '-v', 'ON_ERROR_STOP=1'], q)
const hash = (s) => createHash('sha256').update(s).digest('hex')
const until = async (what, fn) => {
  for (let i = 0; i < 120; i++) {
    try { if (await fn()) return } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 500))
  }
  throw new Error(`${what} did not start`)
}

let failures = 0
const is = (got, want, what) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  console.log(ok ? `  ok    ${what}` : `  FAIL  ${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  if (!ok) failures++
}

// Only the columns an API order touches.
const SCHEMA = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create table suppliers (id text primary key, name text, hp text, alt_names text[], active boolean default true);
  create table delivery_notes (id text primary key default gen_random_uuid()::text, supplier_id text, supplier_name text,
    note_number text, date date, amount numeric, status text, stage text, intake_source text, line_items text);
  create table system_logs (id bigserial primary key, source text, level text, message text, context jsonb);
  create sequence orders_seq;
  create table orders (id text primary key default 'ORD-' || lpad(nextval('orders_seq')::text, 4, '0'),
    supplier_id text references suppliers(id), supplier_name text, description text, date date, expected_date date,
    status text, customer_name text, customer_phone text, customer_status text, created_by text,
    created_at timestamptz not null default now(), delivery_note_id text references delivery_notes(id));
  insert into suppliers (id, name) values ('S1', 'ספק בדיקה');
  grant all on all tables in schema public to service_role;
  grant all on all sequences in schema public to service_role;`

let proxy, api, apiLog = ''
try {
  docker(['network', 'create', NAME])
  docker(['run', '-d', '--rm', '--name', `${NAME}-db`, '--network', NAME, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16-alpine'])
  await until('Postgres', () => sql('select 1') === '1')
  sql(SCHEMA)
  sql(readFileSync(`${ROOT}supabase/migrations/20261203000000_api_keys.sql`, 'utf8'))
  for (const k of ['a', 'b']) sql(`insert into api_keys (name, key_hash, prefix, scopes) values ('${k}', '${hash(k)}', '', '{orders:write}')`)

  docker(['run', '-d', '--rm', '--name', `${NAME}-rest`, '--network', NAME, '-p', '127.0.0.1::3000',
    '-e', `PGRST_DB_URI=postgres://postgres@${NAME}-db/postgres`, '-e', 'PGRST_DB_ANON_ROLE=service_role', 'postgrest/postgrest:v12.2.3'])
  const restPort = docker(['port', `${NAME}-rest`, '3000']).split(':').pop()
  // supabase-js asks for /rest/v1/... with a JWT; plain PostgREST wants neither.
  proxy = http.createServer((req, res) => {
    const headers = { ...req.headers }
    delete headers.authorization
    req.pipe(http.request({ port: restPort, host: '127.0.0.1', method: req.method, path: req.url.replace('/rest/v1', ''), headers },
      r => { res.writeHead(r.statusCode, r.headers); r.pipe(res) }).on('error', () => res.destroy()))
  })
  await new Promise(r => proxy.listen(0, '127.0.0.1', r))
  await until('PostgREST', async () => (await fetch(`http://127.0.0.1:${proxy.address().port}/rest/v1/suppliers`)).ok)

  const port = 20000 + (process.pid % 20000)
  api = spawn('npx', ['-y', 'deno@2', 'run', '-A', '--no-check', '--no-lock', '--config', 'supabase/functions/hadas-api/deno.json', 'supabase/functions/hadas-api/index.ts'], {
    cwd: ROOT, detached: true,
    env: { ...process.env, DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`, SUPABASE_URL: `http://127.0.0.1:${proxy.address().port}`, SUPABASE_SERVICE_ROLE_KEY: 'x' },
  })
  for (const s of [api.stdout, api.stderr]) s.on('data', d => { apiLog += d })
  const url = `http://127.0.0.1:${port}/hadas-api/v1/orders`
  await until('hadas-api', async () => (await fetch(url)).status === 404)

  const order = async (repeatKey, apiKey = 'a') => {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey, 'Content-Type': 'application/json', ...(repeatKey ? { 'Idempotency-Key': repeatKey } : {}) },
      body: JSON.stringify({ supplierId: 'S1', description: 'בדיקה' }),
    })
    return { status: r.status, ...await r.json() }
  }
  const count = () => Number(sql('select count(*) from orders'))

  const first = await order('k1'), again = await order('k1')
  is([first.status, again.status], [201, 200], 'same key twice: 201, then 200')
  is(again.id, first.id, 'the repeat returns the same id')
  is([count(), Number(sql('select count(*) from delivery_notes'))], [1, 1], 'one order, one goods-tracking row')

  const burst = await Promise.all(Array.from({ length: 10 }, () => order('k2')))
  is([burst.filter(r => r.status === 201).length, burst.filter(r => r.status === 200).length, new Set(burst.map(r => r.id)).size, count()],
    [1, 9, 1, 2], 'ten at the same moment: one order')

  is([(await order('k1', 'b')).status, count()], [201, 3], 'another API key with the same value: its own order')
  is([(await order()).status, (await order()).status, count()], [201, 201, 5], 'no header: every request opens an order')

  sql(`update orders set created_at = now() - interval '25 hours' where id = '${first.id}'`)
  is([(await order('k1')).status, count()], [201, 6], 'after 24 hours the key is free again')
} catch (e) {
  failures++
  console.error(e.message, apiLog)
} finally {
  if (api?.pid) try { process.kill(-api.pid) } catch { /* already gone */ }
  proxy?.close()
  for (const c of ['rest', 'db']) try { docker(['rm', '-f', `${NAME}-${c}`]) } catch { /* never started */ }
  try { docker(['network', 'rm', NAME]) } catch { /* never created */ }
}
console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
