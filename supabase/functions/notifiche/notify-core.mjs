// Decide se e quale notifica mandare a un utente. Puro: niente rete, niente orologio.
// Usato dalla Edge Function "notifiche" (Deno) e dai test (Node).

const DAY = 86400000;
const QUIET_DAYS = 3; // giorni senza attività prima di avvisare
const GAP_DAYS = 2; // giorni minimi tra due notifiche
const MAX_STREAK = 4; // notifiche di fila senza attività, poi basta
const MAX_BODY = 60;
// Il giro parte ogni sera alla stessa ora: qualche ora di margine evita che 3 giorni diventino 4 (o 2 diventino 3)
// per pochi minuti di differenza.
const SLACK = 6 * 3600000;

const eps = (n) => (n === 1 ? "1 episodio" : `${n} episodi`);

// Ogni variante riceve il titolo (già accorciato) e i dati; il titolo si accorcia per stare in 60 caratteri.
const VARIANTS = {
  remaining: [
    (t, x) => `${t}: mancano ${x.left} episodi`,
    (t, x) => `Sei all'ep. ${x.ep} di ${t}, ne restano ${x.left}`,
    (t, x) => `${x.left} episodi alla fine di ${t}`,
  ],
  almost: [
    (t, x) => `Ancora ${eps(x.left)} e ${t} è finito`,
    (t, x) => `${x.left === 1 ? "Manca solo 1 episodio" : `Mancano solo ${x.left} episodi`} alla fine di ${t}`,
  ],
  time: [
    (t, x) => `${x.min} minuti e sei all'ep. ${x.ep + 1} di ${t}`,
    (t, x) => `Un episodio di ${t}? Bastano ${x.min} minuti`,
  ],
  paused: [
    (t, x) => `${t} è fermo all'ep. ${x.ep} da ${x.days} giorni`,
    (t, x) => `Da ${x.days} giorni non vai avanti con ${t}`,
  ],
  plan: [
    (t) => `Stasera inizi ${t}?`,
    (t) => `${t} ti aspetta in Da vedere`,
    (t) => `Che ne dici di iniziare ${t}?`,
  ],
  rec: [
    (t, x) => `${x.from} ti ha consigliato ${t}`,
    (t, x) => `Hai un consiglio di ${x.from}: ${t}`,
  ],
};

function shorten(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return s.slice(0, Math.max(1, max - 1)).trimEnd() + "…";
}

function lastActivity(list, log) {
  let t = 0;
  for (const e of log || []) if (e && e.t > t) t = e.t;
  for (const a of list || []) for (const k of ["updatedAt", "addedAt", "ratingAt"]) if (a && a[k] > t) t = a[k];
  return t;
}

function candidates(list, recs, now, activity) {
  const out = [];
  const watching = (list || []).filter((a) => a && a.status === "watching");
  const ref = watching.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
  if (ref) {
    const ep = ref.ep || 0;
    const left = ref.episodes ? ref.episodes - ep : null;
    const base = { title: ref.title, animeId: ref.id };
    if (left === null || left > 0) {
      if (left > 3) out.push({ kind: "remaining", ...base, data: { ep, left } });
      if (left >= 1 && left <= 3) out.push({ kind: "almost", ...base, data: { ep, left } });
      if (ref.duration > 0) out.push({ kind: "time", ...base, data: { ep, min: ref.duration } });
      if (ep > 0) {
        const days = Math.round((now - (ref.updatedAt || activity)) / DAY);
        if (days >= QUIET_DAYS) out.push({ kind: "paused", ...base, data: { ep, days } });
      }
    }
  } else {
    const plans = (list || []).filter((a) => a && a.status === "plan");
    if (plans.length) out.push({ kind: "plan", pickFrom: plans });
  }
  const rec = (recs || []).find((r) => r && r.title);
  if (rec) out.push({ kind: "rec", title: rec.title, animeId: rec.animeId || null, data: { from: shorten(rec.from || "Un amico", 16) } });
  return out;
}

const pickOne = (arr, rand) => arr[Math.min(arr.length - 1, Math.floor(rand() * arr.length))];

export function pickNotification({ list = [], log = [], recs = [], state = {}, now = Date.now(), rand = Math.random }) {
  const activity = lastActivity(list, log);
  const st = { lastSentAt: state.lastSentAt ?? null, lastKind: state.lastKind ?? null, streak: state.streak || 0 };
  if (st.lastSentAt != null && activity > st.lastSentAt) st.streak = 0;

  const quiet = now - activity >= QUIET_DAYS * DAY - SLACK;
  const gapOk = st.lastSentAt == null || now - st.lastSentAt >= GAP_DAYS * DAY - SLACK;
  if (!quiet || !gapOk || st.streak >= MAX_STREAK) return { notification: null, state: st };

  const all = candidates(list, recs, now, activity);
  // Lo stesso tipo non esce due volte di fila; se c'è solo quello, si usa con un'altra frase.
  const pool = all.filter((c) => c.kind !== st.lastKind);
  const options = pool.length ? pool : all;
  if (!options.length) return { notification: null, state: st };

  let c = pickOne(options, rand);
  if (c.pickFrom) {
    const a = pickOne(c.pickFrom, rand);
    c = { kind: c.kind, title: a.title, animeId: a.id, data: {} };
  }
  const variant = pickOne(VARIANTS[c.kind], rand);
  const room = MAX_BODY - variant("", c.data).length;
  const body = variant(shorten(c.title, room), c.data);

  const notification = { kind: c.kind, title: "Animeteca", body, animeId: c.animeId ?? null };
  return { notification, state: { lastSentAt: now, lastKind: c.kind, streak: st.streak + 1 } };
}
