// Edge Function "notifiche": ogni sera (pg_cron) sceglie e spedisce i promemoria Web Push.
// Chiamate:
//   GET  ?key=1         -> chiave VAPID pubblica (per l'app; non è segreta)
//   POST (x-cron-secret) -> giro normale
//   POST ?dry=1          -> dice cosa manderebbe, senza spedire
//   POST ?test=1         -> manda "Notifiche attive" a tutti i dispositivi iscritti
// Le chiavi VAPID le crea al primo avvio e le salva nel Vault (vedi supabase/notifiche.sql).
import webpush from "npm:web-push@3.6.7";
import { pickNotification } from "./notify-core.mjs";

const BASE = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AUTH: Record<string, string> = KEY.startsWith("sb_") ? { apikey: KEY } : { apikey: KEY, Authorization: `Bearer ${KEY}` };
const SUBJECT = "https://simpao-g.github.io/Prova-autodidattica-/";

async function rest(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const res = await fetch(`${BASE}/rest/v1/${path}`, {
    ...init,
    headers: { ...AUTH, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path.split("?")[0]}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const rpc = (name: string, body: unknown = {}) => rest(`rpc/${name}`, { method: "POST", body: JSON.stringify(body) });

const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function config() {
  let c = await rpc("notifiche_config");
  if (!c.public || !c.private) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pub = b64url(await crypto.subtle.exportKey("raw", kp.publicKey));
    const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
    await rpc("notifiche_set_vapid", { p_public: pub, p_private: jwk.d });
    c = await rpc("notifiche_config");
  }
  return c as { public: string; private: string; cron: string | null };
}

function sameSecret(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });

type Sub = { endpoint: string; p256dh: string; auth: string };
type UserInput = {
  user_id: string;
  subs: Sub[] | null;
  list: unknown;
  lastLog: number | null;
  recs: { from: string; title: string; animeId: string }[] | null;
  state: { last_sent_at: string | null; last_kind: string | null; streak: number } | null;
};

async function runForUser(u: UserInput, mode: { dry: boolean; test: boolean }, now: number) {
  const st = u.state
    ? { lastSentAt: u.state.last_sent_at ? Date.parse(u.state.last_sent_at) : null, lastKind: u.state.last_kind, streak: u.state.streak }
    : { lastSentAt: null, lastKind: null, streak: 0 };
  const picked = mode.test
    ? { notification: { kind: "test", title: "Animeteca", body: "Notifiche attive", animeId: null }, state: null }
    : pickNotification({
        list: Array.isArray(u.list) ? u.list : [],
        log: u.lastLog ? [{ t: Number(u.lastLog) }] : [],
        recs: u.recs || [],
        state: st,
        now,
      });
  const subs = u.subs || [];
  const out: Record<string, unknown> = { user: u.user_id.slice(0, 8), devices: subs.length, notification: picked.notification };
  if (!picked.notification || mode.dry) return out;

  let sent = 0;
  const gone: string[] = [];
  const errors: string[] = [];
  const payload = JSON.stringify(picked.notification);
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
        TTL: 12 * 3600,
        urgency: "normal",
        timeout: 10000, // un server lento non deve bloccare gli altri invii
      });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) gone.push(s.endpoint);
      else errors.push(code ? `HTTP ${code}` : String((e as Error).message || e).slice(0, 120));
    }
  }
  for (const ep of gone) await rest(`push_subscriptions?endpoint=eq.${encodeURIComponent(ep)}`, { method: "DELETE" });
  if (sent && picked.state) {
    await rest("push_state", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({
        user_id: u.user_id,
        last_sent_at: new Date(picked.state.lastSentAt).toISOString(),
        last_kind: picked.state.lastKind,
        streak: picked.state.streak,
      }),
    });
  }
  return { ...out, sent, removed: gone.length, errors };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  try {
    const c = await config();
    if (url.searchParams.has("key")) return json({ publicKey: c.public });
    if (req.method !== "POST" || !sameSecret(req.headers.get("x-cron-secret") || "", c.cron || "")) {
      return json({ error: "non autorizzato" }, 401);
    }
    webpush.setVapidDetails(SUBJECT, c.public, c.private);
    const mode = { dry: url.searchParams.has("dry"), test: url.searchParams.has("test") };
    const users: UserInput[] = (await rpc("notifiche_input")) || [];
    const now = Date.now();
    const report = [];
    for (const u of users) {
      try {
        report.push(await runForUser(u, mode, now));
      } catch (e) {
        report.push({ user: u.user_id.slice(0, 8), error: String((e as Error).message || e) });
      }
    }
    return json({ mode: mode.test ? "test" : mode.dry ? "dry" : "run", users: report.length, report });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
