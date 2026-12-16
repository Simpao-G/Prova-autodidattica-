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
const MAX_AGE = 5 * 60 * 1000; // come l'attesa dell'app: meno tempo per usare un link MAL altrui

// Messaggi per codice: la pagina di ritorno (mal-fatto.html) mostra solo questi, mai testo preso dall'indirizzo.
const MSG: Record<string, string> = {
  scaduta: "Richiesta scaduta: torna ad Animeteca e riprova.",
  annullato: "Accesso a MyAnimeList annullato.",
  mal: "MyAnimeList non risponde, riprova più tardi.",
  conferma: "MyAnimeList non ha confermato l'accesso, riprova.",
  profilo: "Profilo MyAnimeList non trovato.",
  occupato: "Questo MyAnimeList è già collegato a un altro account Animeteca.",
  altro: "Animeteca è già collegata a un altro account MyAnimeList: su MyAnimeList entra con quello e riprova.",
  errore: "Qualcosa è andato storto, riprova.",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class Fail extends Error {
  constructor(public code: string) {
    super(MSG[code]);
  }
}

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
  if (!res.ok) throw new Fail("mal");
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
  if (!res.ok) throw new Fail("conferma");
  const { access_token } = await res.json();
  const { malId, malName, mal } = await readMal(access_token);
  if (!malId) throw new Fail("profilo");

  const existing = (await must(`/rest/v1/mal_links?select=user_id&mal_id=eq.${malId}`))[0] || null;
  let tokenHash: string | null = null;
  if (row.mode === "link") {
    if (existing && existing.user_id !== row.link_user) throw new Fail("occupato");
    const mine = (await must(`/rest/v1/mal_links?select=mal_id&user_id=eq.${row.link_user}`))[0];
    if (mine && Number(mine.mal_id) !== malId) throw new Fail("altro");
    await must("/rest/v1/mal_links?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: row.link_user, mal_id: malId, mal_name: malName }),
    });
  } else if (existing) {
    const user = await must(`/auth/v1/admin/users/${existing.user_id}`);
    tokenHash = (await tokenFor(user.email)).tokenHash;
  } else {
    // Email interna con parte casuale: nessuno può registrarla prima per farsi consegnare l'account MAL di un altro.
    // L'unico legame MAL -> account è mal_links, che scrive solo questa funzione.
    const tag = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    const email = `mal-${malId}-${tag}@${EMAIL_DOMAIN}`;
    await must("/auth/v1/admin/users", {
      method: "POST",
      body: JSON.stringify({ email, email_confirm: true, app_metadata: { mal_id: malId }, user_metadata: { mal_name: malName } }),
    });
    const t = await tokenFor(email);
    tokenHash = t.tokenHash;
    await must("/rest/v1/mal_links?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: t.userId, mal_id: malId, mal_name: malName }),
    });
  }
  return { tokenHash, malName, mal };
}

// Le Edge Functions mostrano l'HTML come testo: la pagina di ritorno sta su GitHub Pages (mal-fatto.html).
const DONE_PAGE = "https://simpao-g.github.io/Prova-autodidattica-/mal-fatto.html";
function page(esito: "ok" | "annullato" | "errore", code = "") {
  const q = new URLSearchParams({ esito, ...(code ? { code } : {}) });
  return new Response(null, { status: 302, headers: { Location: `${DONE_PAGE}?${q}` } });
}

async function callback(url: URL) {
  const state = url.searchParams.get("state") || "";
  const rows = state ? await must(`/rest/v1/mal_logins?select=*&state=eq.${encodeURIComponent(state)}&status=eq.waiting`) : [];
  const row = rows[0];
  if (!row || Date.now() - Date.parse(row.created_at) > MAX_AGE) {
    return page("errore", "scaduta");
  }
  const save = (patch: unknown) =>
    must(`/rest/v1/mal_logins?id=eq.${row.id}&status=eq.waiting`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(patch) });
  const code = url.searchParams.get("code");
  if (!code) {
    await save({ status: "error", result: { message: MSG.annullato } });
    return page("annullato");
  }
  try {
    const result = await finish(row, code);
    await save({ status: "done", result });
    return page("ok");
  } catch (e) {
    const code = e instanceof Fail ? e.code : "errore";
    if (!(e instanceof Fail)) console.error(e);
    await save({ status: "error", result: { message: MSG[code] } });
    return page("errore", code);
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
