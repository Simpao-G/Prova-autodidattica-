// Edge Function "mal": accesso con MyAnimeList e lettura della lista (mai scrittura su MAL).
//   POST /mal/start    {mode: "login"|"link"}  (per "link" serve il token dell'utente Animeteca)
//                       -> {id, poll, url}: l'app apre url (pagina di accesso MAL) e intanto chiede lo stato
//   GET  /mal/callback  ritorno da MAL: scambia il codice, legge profilo e lista, trova o crea l'account
//   POST /mal/status   {id, poll} -> {status: "waiting"} | {status: "done", tokenHash, malName, mal} | {status: "error", message}
// Segreti della funzione: MAL_CLIENT_ID, MAL_CLIENT_SECRET (inseriti dal proprietario nella dashboard).
// Il token di MAL non si conserva: serve solo durante il ritorno.

const BASE = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SERVICE: Record<string, string> = KEY.startsWith("sb_") ? { apikey: KEY } : { apikey: KEY, Authorization: `Bearer ${KEY}` };
const CLIENT_ID = Deno.env.get("MAL_CLIENT_ID") || "";
const CLIENT_SECRET = Deno.env.get("MAL_CLIENT_SECRET") || "";
const REDIRECT = "https://neltgdazdgaocapgijbq.supabase.co/functions/v1/mal/callback";
const EMAIL_DOMAIN = "mal.animeteca.invalid";
const MAX_AGE = 10 * 60 * 1000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class Fail extends Error {}

async function api(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...SERVICE, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  return { ok: res.ok, status: res.status, body };
}
async function must(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const r = await api(path, init);
  if (!r.ok) throw new Error(`${path.split("?")[0]}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.body;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha256(text: string) {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

// ---------- start ----------
async function start(req: Request) {
  if (!CLIENT_ID || !CLIENT_SECRET) return json({ error: "MyAnimeList non è ancora configurato." }, 503);
  const { mode } = await req.json().catch(() => ({}));
  if (mode !== "login" && mode !== "link") return json({ error: "richiesta non valida" }, 400);
  let linkUser: string | null = null;
  if (mode === "link") {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const me = token ? await api("/auth/v1/user", { headers: { ...SERVICE, Authorization: `Bearer ${token}` } }) : null;
    if (!me || !me.ok || !me.body?.id) return json({ error: "Serve l'accesso ad Animeteca." }, 401);
    linkUser = me.body.id;
  }
  const poll = random(24);
  const state = random(24);
  const verifier = random(64); // PKCE: MAL accetta solo il metodo "plain"
  const rows = await must("/rest/v1/mal_logins", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ poll_hash: await sha256(poll), state, verifier, mode, link_user: linkUser }),
  });
  const url =
    "https://myanimelist.net/v1/oauth2/authorize?" +
    new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      state,
      redirect_uri: REDIRECT,
      code_challenge: verifier,
      code_challenge_method: "plain",
    });
  return json({ id: rows[0].id, poll, url });
}

// ---------- callback ----------
async function malGet(path: string, token: string) {
  const res = await fetch(path.startsWith("http") ? path : `https://api.myanimelist.net/v2${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Fail("MyAnimeList non risponde, riprova più tardi.");
  return res.json();
}

async function readMal(token: string) {
  const me = await malGet("/users/@me", token);
  const mal = [];
  let next: string | null = "/users/@me/animelist?fields=list_status,num_episodes&limit=1000&nsfw=true";
  for (let page = 0; next && page < 20; page++) {
    const j = await malGet(next, token);
    for (const e of j.data || []) {
      const n = e.node || {};
      const s = e.list_status || {};
      mal.push({
        malId: n.id,
        title: n.title,
        image: n.main_picture?.large || n.main_picture?.medium || "",
        episodes: n.num_episodes || null,
        status: s.status,
        watched: s.num_episodes_watched || 0,
        score: s.score || 0,
      });
    }
    next = j.paging?.next || null;
  }
  return { malId: Number(me.id), malName: String(me.name || ""), mal };
}

async function tokenFor(email: string) {
  const link = await must("/auth/v1/admin/generate_link", { method: "POST", body: JSON.stringify({ type: "magiclink", email }) });
  const hash = link.hashed_token || link.properties?.hashed_token;
  const id = link.id || link.user?.id;
  if (!hash || !id) throw new Error("generate_link senza token");
  return { tokenHash: hash, userId: id as string };
}

async function finish(row: Record<string, string>, code: string) {
  const res = await fetch("https://myanimelist.net/v1/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      code_verifier: row.verifier,
    }),
  });
  if (!res.ok) throw new Fail("MyAnimeList non ha confermato l'accesso, riprova.");
  const { access_token } = await res.json();
  const { malId, malName, mal } = await readMal(access_token);
  if (!malId) throw new Fail("Profilo MyAnimeList non trovato.");

  const existing = (await must(`/rest/v1/mal_links?select=user_id&mal_id=eq.${malId}`))[0] || null;
  let tokenHash: string | null = null;
  if (row.mode === "link") {
    if (existing && existing.user_id !== row.link_user) throw new Fail("Questo MyAnimeList è già collegato a un altro account Animeteca.");
    await must("/rest/v1/mal_links?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: row.link_user, mal_id: malId, mal_name: malName }),
    });
  } else if (existing) {
    const user = await must(`/auth/v1/admin/users/${existing.user_id}`);
    tokenHash = (await tokenFor(user.email)).tokenHash;
  } else {
    const email = `mal-${malId}@${EMAIL_DOMAIN}`;
    const created = await api("/auth/v1/admin/users", {
      method: "POST",
      body: JSON.stringify({ email, email_confirm: true, user_metadata: { mal_id: malId, mal_name: malName } }),
    });
    if (!created.ok && created.status !== 422) throw new Error(`creazione utente: HTTP ${created.status}`);
    const t = await tokenFor(email); // 422 = esisteva già (tentativo precedente interrotto)
    tokenHash = t.tokenHash;
    await must("/rest/v1/mal_links?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: t.userId, mal_id: malId, mal_name: malName }),
    });
  }
  return { tokenHash, malName, mal };
}

function page(title: string, text: string, status = 200) {
  const html = `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Animeteca</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0c;color:#f4f4f5;font:17px/1.45 -apple-system,system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}
h1{font-size:24px;margin:0 0 8px}p{margin:0;color:#a1a1aa}b{color:#f5c542}</style></head>
<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function callback(url: URL) {
  const state = url.searchParams.get("state") || "";
  const rows = state ? await must(`/rest/v1/mal_logins?select=*&state=eq.${encodeURIComponent(state)}&status=eq.waiting`) : [];
  const row = rows[0];
  if (!row || Date.now() - Date.parse(row.created_at) > MAX_AGE) {
    return page("Richiesta scaduta", "Torna ad Animeteca e riprova.", 400);
  }
  const save = (patch: unknown) =>
    must(`/rest/v1/mal_logins?id=eq.${row.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
  const code = url.searchParams.get("code");
  if (!code) {
    await save({ status: "error", result: { message: "Accesso a MyAnimeList annullato." } });
    return page("Accesso annullato", "Torna ad Animeteca.");
  }
  try {
    const result = await finish(row, code);
    await save({ status: "done", result });
    return page("Fatto!", "Torna ad <b>Animeteca</b>: la tua lista MyAnimeList sta arrivando. Puoi chiudere questa pagina.");
  } catch (e) {
    const message = e instanceof Fail ? e.message : "Qualcosa è andato storto, riprova.";
    if (!(e instanceof Fail)) console.error(e);
    await save({ status: "error", result: { message } });
    return page("Non è andata", message);
  }
}

// ---------- status ----------
async function status(req: Request) {
  const { id, poll } = await req.json().catch(() => ({}));
  if (!/^[0-9a-f-]{36}$/.test(String(id || "")) || !poll) return json({ error: "richiesta non valida" }, 400);
  const row = (await must(`/rest/v1/mal_logins?select=*&id=eq.${id}`))[0];
  if (!row || row.poll_hash !== (await sha256(String(poll)))) return json({ error: "non trovata" }, 404);
  if (row.status === "waiting") {
    if (Date.now() - Date.parse(row.created_at) > MAX_AGE) return json({ status: "error", message: "Tempo scaduto, riprova." });
    return json({ status: "waiting" });
  }
  await must(`/rest/v1/mal_logins?id=eq.${id}`, { method: "DELETE" });
  return json({ status: row.status, ...(row.result || {}) });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const action = url.pathname.split("/").filter(Boolean).pop();
  try {
    if (action === "start" && req.method === "POST") return await start(req);
    if (action === "callback" && req.method === "GET") return await callback(url);
    if (action === "status" && req.method === "POST") return await status(req);
    return json({ error: "non trovata" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: "errore del server" }, 500);
  }
});
