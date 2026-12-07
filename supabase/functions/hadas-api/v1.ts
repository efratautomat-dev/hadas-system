// ── The public API (/v1) and the keys that open it ───────────────────────────
//
// First version (03.12.2026): an AI agent that opens orders. TWO routes exist;
// everything else under /v1 is 404 until someone needs it.
//
// A key works here and nowhere else: the rest of hadas-api never reads X-Api-Key,
// and /v1 never reads x-hadas-key or a user's JWT. X-Api-Key is deliberately NOT
// in the CORS header list — a key belongs on a server, never in a browser page.
//
// A route added here must also be marked `live` in src/lib/apiCatalog.ts.

import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;

/** What marks an order as opened through the API. requestHash: see addOrder. */
export interface ViaApi { keyName: string; requestHash: string | null }

export interface V1Deps {
  json: (data: unknown, status?: number) => Response;
  createOrder: (body: Row, supabase: SupabaseClient, actor?: string, viaApi?: ViaApi) => Promise<Response>;
  /** The system's one supplier-name matcher (0..1), shared with document intake. */
  similarity: (a: string, b: string) => number;
  normalize: (s: string) => string;
}

const ROUTES: Record<string, { scope: string; title: string }> = {
  "GET /v1/suppliers": { scope: "suppliers:read", title: "חיפוש ספקים" },
  "POST /v1/orders":   { scope: "orders:write",   title: "הוספת הזמנה" },
};
export const LIVE_SCOPES = Object.values(ROUTES).map((r) => r.scope);

const PER_MINUTE = 60;
const MATCH = 0.85;
const MAX_OPTIONS = 20;
const REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;
const ORDER_FIELDS = ["supplierId", "description", "expectedDate", "customerName", "customerPhone"];

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function log(supabase: SupabaseClient, level: string, message: string, context: Row): Promise<void> {
  const { error } = await supabase.from("system_logs").insert({ source: "api", level, message, context });
  if (error) console.error(`[v1] log failed: ${error.message}`);
}

// ── Requests ─────────────────────────────────────────────────────────────────

export async function handleV1(
  req: Request, path: string, url: URL, supabase: SupabaseClient, d: V1Deps,
): Promise<Response> {
  const route = ROUTES[`${req.method} ${path}`];
  if (!route) return d.json({ error: "הפעולה לא קיימת" }, 404);

  const secret = req.headers.get("x-api-key")?.trim();
  if (!secret) return d.json({ error: "חסר מפתח בכותרת X-Api-Key" }, 401);
  const { data, error } = await supabase.rpc("use_api_key", { p_hash: await sha256(secret) });
  if (error) {
    console.error(`[v1] use_api_key failed: ${error.message}`);
    return d.json({ error: "תקלה במערכת" }, 500);
  }
  const key = (data as { id: string; name: string; scopes: string[]; requests: number }[] | null)?.[0];
  // Neither 401 nor 429 is logged: a caller stuck in a loop would fill the table.
  if (!key) return d.json({ error: "המפתח לא מוכר או שבוטל" }, 401);
  if (key.requests > PER_MINUTE) return d.json({ error: "יותר מ-60 בקשות בדקה. נסו שוב בעוד דקה" }, 429);

  let res: Response;
  if (!key.scopes.includes(route.scope)) {
    res = d.json({ error: `למפתח אין הרשאה לפעולה הזו (${route.scope})` }, 403);
  } else {
    try {
      res = route.scope === "suppliers:read"
        ? await findSupplier(url, supabase, d)
        : await addOrder(req, supabase, d, key);
    } catch (e) {
      console.error("[v1]", e);
      res = d.json({ error: "תקלה במערכת" }, 500);
    }
  }
  await log(supabase, res.status >= 500 ? "error" : res.status >= 400 ? "warn" : "info", `API · ${route.title}`, {
    intake: "api", method: req.method, path, key: key.name, status: res.status, ok: res.status < 400,
  });
  return res;
}

/** One match → the supplier. Several → 409 with all of them; the caller chooses, never us. */
async function findSupplier(url: URL, supabase: SupabaseClient, d: V1Deps): Promise<Response> {
  const unknown = [...url.searchParams.keys()].filter((k) => k !== "q");
  if (unknown.length) return d.json({ error: `פרמטר לא מוכר: ${unknown.join(", ")}`, allowed: ["q"] }, 400);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (d.normalize(q).length < 2) return d.json({ error: "צריך לשלוח שם ספק ב-q, לפחות שתי אותיות", field: "q" }, 400);

  const { data, error } = await supabase.from("suppliers").select("id, name, hp, alt_names, active").order("name");
  if (error) throw new Error(error.message);
  const hits = ((data ?? []) as { id: string; name: string; hp: string | null; alt_names: string[] | null; active: boolean | null }[])
    .filter((s) => s.active !== false)
    .filter((s) => [s.name, ...(s.alt_names ?? [])].some((n) => n && d.similarity(q, n) >= MATCH))
    .map((s) => ({ id: s.id, name: s.name, hp: s.hp }));

  if (hits.length === 0) return d.json({ error: "לא נמצא ספק בשם הזה" }, 404);
  if (hits.length === 1) return d.json(hits[0]);
  return d.json({
    error: "נמצאו כמה ספקים מתאימים. צריך לבחור אחד ולשלוח את ה-id שלו",
    options: hits.slice(0, MAX_OPTIONS),
    total: hits.length,
  }, 409);
}

function isDate(s: string): boolean {
  const t = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s;
}

async function addOrder(req: Request, supabase: SupabaseClient, d: V1Deps, key: { id: string; name: string }): Promise<Response> {
  const body = await req.json().catch(() => null) as Row | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return d.json({ error: "גוף הבקשה צריך להיות JSON" }, 400);
  // Refused, not ignored: a "quantity" dropped in silence is an order missing its quantity.
  const unknown = Object.keys(body).filter((k) => !ORDER_FIELDS.includes(k));
  if (unknown.length) return d.json({ error: `שדה לא מוכר: ${unknown.join(", ")}`, field: unknown[0], allowed: ORDER_FIELDS }, 400);

  const v: Record<string, string> = {};
  for (const f of ORDER_FIELDS) {
    const raw = body[f] ?? "";
    if (typeof raw !== "string") return d.json({ error: `השדה ${f} צריך להיות טקסט`, field: f }, 400);
    v[f] = raw.trim();
    if (v[f].length > (f === "description" ? 2000 : 200)) return d.json({ error: `השדה ${f} ארוך מדי`, field: f }, 400);
  }
  for (const f of ["supplierId", "description"]) if (!v[f]) return d.json({ error: `השדה ${f} חובה`, field: f }, 400);
  if (v.expectedDate && !isDate(v.expectedDate)) {
    return d.json({ error: "expectedDate: תאריך בפורמט YYYY-MM-DD", field: "expectedDate" }, 400);
  }

  const { data: sup, error } = await supabase.from("suppliers").select("id, name, active").eq("id", v.supplierId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!sup || sup.active === false) return d.json({ error: "ספק לא נמצא", field: "supplierId" }, 404);

  // Same Idempotency-Key from the same API key within 24 hours = the same order.
  // Claimed by the order's own insert (unique index), so two copies of a request
  // running at once cannot both get through.
  const repeatKey = req.headers.get("idempotency-key")?.trim();
  const requestHash = repeatKey ? await sha256(`${key.id}:${repeatKey}`) : null;
  if (requestHash) {
    const { error: expireErr } = await supabase.from("orders").update({ api_request_hash: null })
      .eq("api_request_hash", requestHash).lt("created_at", new Date(Date.now() - REPEAT_WINDOW_MS).toISOString());
    if (expireErr) throw new Error(expireErr.message);
  }

  const made = await d.createOrder({
    supplier_id: sup.id, supplier_name: sup.name, description: v.description,
    expected_date: v.expectedDate || null, customer_name: v.customerName || null, customer_phone: v.customerPhone || null,
  }, supabase, undefined, { keyName: key.name, requestHash });
  const out = await made.json() as Row;
  if (made.status !== 201 && requestHash) {
    const { data: first } = await supabase.from("orders").select("id, supplier_name").eq("api_request_hash", requestHash).maybeSingle();
    if (first) return d.json({ id: first.id, supplierName: first.supplier_name }, 200);
  }
  if (made.status !== 201) throw new Error(`createOrder: ${out.error} ${out.details ?? ""}`);
  // The order IS saved here, so a partial failure is our log line, not an error the
  // agent would answer by sending the order again.
  const partial = [out.warning, ...(Array.isArray(out.warnings) ? out.warnings : [])].filter(Boolean);
  if (partial.length) await log(supabase, "error", "API · ההזמנה נשמרה חלקית", { key: key.name, orderId: out.id, partial });
  return d.json({ id: out.id, supplierName: sup.name }, 201);
}

// ── Managing keys (the API screen; a signed-in manager only) ─────────────────

const KEY_COLUMNS = "id, name, prefix, scopes, created_at, revoked_at, last_used_at";

export async function handleApiKeys(
  req: Request, path: string, supabase: SupabaseClient, email: string | undefined, json: V1Deps["json"],
): Promise<Response> {
  // No email = the shared machine key. It must not be able to mint itself others.
  if (!email) return json({ error: "Forbidden — a signed-in manager is required" }, 403);

  if (path === "/api-keys" && req.method === "GET") {
    const { data, error } = await supabase.from("api_keys").select(KEY_COLUMNS).order("created_at", { ascending: false });
    return error ? json({ error: error.message }, 500) : json(data);
  }

  if (path === "/api-keys" && req.method === "POST") {
    const body = await req.json() as Row;
    const name = String(body.name ?? "").trim();
    const scopes = Array.isArray(body.scopes) ? [...new Set(body.scopes.map(String))] : [];
    if (!name || name.length > 60) return json({ error: "צריך לתת למפתח שם, עד 60 תווים" }, 400);
    if (!scopes.length || scopes.some((s) => !LIVE_SCOPES.includes(s))) return json({ error: "צריך לבחור הרשאה מהרשימה" }, 400);

    const secret = "hk_live_" + Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
    const { data, error } = await supabase.from("api_keys")
      .insert({ name, scopes, key_hash: await sha256(secret), prefix: secret.slice(0, 12), created_by: email })
      .select(KEY_COLUMNS).single();
    if (error?.code === "23505") return json({ error: "כבר יש מפתח פעיל בשם הזה" }, 409);
    if (error) return json({ error: error.message }, 500);
    await log(supabase, "info", "API · נוצר מפתח", { key: name, scopes, by: email });
    return json({ key: data, secret }, 201);
  }

  const revoke = path.match(/^\/api-keys\/([^/]+)\/revoke$/);
  if (revoke && req.method === "PUT") {
    const { data, error } = await supabase.from("api_keys")
      .update({ revoked_at: new Date().toISOString() }).eq("id", revoke[1]).is("revoked_at", null).select("name");
    if (error) return json({ error: error.message }, 500);
    if (!data?.length) return json({ error: "המפתח לא נמצא או שכבר בוטל" }, 404);
    await log(supabase, "info", "API · בוטל מפתח", { key: data[0].name, by: email });
    return json({ success: true });
  }
  return json({ error: "Not found" }, 404);
}
