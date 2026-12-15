// Prove della scelta delle notifiche (supabase/functions/notifiche/notify-core.mjs). Avvio: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickNotification } from "../supabase/functions/notifiche/notify-core.mjs";

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 15, 19);
const fresh = () => ({ lastSentAt: null, lastKind: null, streak: 0 });
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

function watching(over = {}) {
  return { id: "mal-1535", title: "Death Note", status: "watching", ep: 13, episodes: 37, duration: 23, updatedAt: NOW - 5 * DAY, ...over };
}
function pick(over = {}) {
  return pickNotification({ list: [watching()], log: [], recs: [], state: fresh(), now: NOW, rand: Math.random, ...over });
}

test("nessuna notifica se l'ultima attività è di 2 giorni fa", () => {
  const r = pick({ list: [watching({ updatedAt: NOW - 2 * DAY })] });
  assert.equal(r.notification, null);
});

test("notifica con attività di 3 giorni fa e un anime in corso", () => {
  const r = pick({ list: [watching({ updatedAt: NOW - 3 * DAY })] });
  assert.ok(r.notification);
  assert.equal(r.notification.title, "Animeteca");
  assert.equal(r.notification.animeId, "mal-1535");
  assert.equal(r.state.lastSentAt, NOW);
  assert.equal(r.state.lastKind, r.notification.kind);
  assert.equal(r.state.streak, 1);
});

test("anche il registro episodi conta come attività", () => {
  const r = pick({ log: [{ t: NOW - DAY }] });
  assert.equal(r.notification, null);
});

test("nessuna se l'ultima notifica è di 1 giorno fa", () => {
  const r = pick({ state: { lastSentAt: NOW - DAY, lastKind: "time", streak: 1 } });
  assert.equal(r.notification, null);
});

test("si ferma dopo 4 di fila e riparte dopo nuova attività", () => {
  const stop = pick({ list: [watching({ updatedAt: NOW - 20 * DAY })], state: { lastSentAt: NOW - 2 * DAY, lastKind: "time", streak: 4 } });
  assert.equal(stop.notification, null);
  // nuova attività dopo l'ultima notifica (5 giorni fa), poi di nuovo 3 giorni di pausa
  const again = pick({ list: [watching({ updatedAt: NOW - 3 * DAY })], state: { lastSentAt: NOW - 5 * DAY, lastKind: "time", streak: 4 } });
  assert.ok(again.notification);
  assert.equal(again.state.streak, 1);
});

test("il tipo non si ripete due volte di fila (50 estrazioni)", () => {
  const recs = [{ from: "Marco", title: "Frieren", animeId: "mal-52991" }];
  for (const lastKind of ["remaining", "time", "paused", "rec"]) {
    for (let i = 0; i < 50; i++) {
      const r = pick({ recs, state: { lastSentAt: null, lastKind, streak: 0 } });
      assert.notEqual(r.notification.kind, lastKind);
    }
  }
});

test("almost solo se mancano 1-3 episodi, remaining solo se più di 3", () => {
  const kinds = (ep) => {
    const set = new Set();
    for (let i = 0; i < 80; i++) set.add(pick({ list: [watching({ ep })] }).notification.kind);
    return set;
  };
  assert.ok(kinds(34).has("almost"));
  assert.ok(!kinds(34).has("remaining"));
  assert.ok(kinds(36).has("almost"));
  assert.ok(kinds(33).has("remaining"));
  assert.ok(!kinds(33).has("almost"));
  const one = pick({ list: [watching({ ep: 36 })], rand: seq(0, 0) }).notification;
  if (one.kind === "almost") assert.match(one.body, /1 episodio\b/);
});

test("plan solo senza anime in corso", () => {
  const plan = { id: "mal-52991", title: "Frieren", status: "plan", ep: 0, episodes: 28, addedAt: NOW - 10 * DAY };
  const kinds = new Set();
  for (let i = 0; i < 50; i++) kinds.add(pick({ list: [watching(), plan] }).notification.kind);
  assert.ok(!kinds.has("plan"));
  const r = pick({ list: [plan] });
  assert.equal(r.notification.kind, "plan");
  assert.equal(r.notification.animeId, "mal-52991");
  assert.match(r.notification.body, /Frieren/);
});

test("rec usa il nome dell'amico", () => {
  const r = pick({ list: [], recs: [{ from: "Marco", title: "Frieren", animeId: "mal-52991" }] });
  assert.equal(r.notification.kind, "rec");
  assert.match(r.notification.body, /Marco/);
  assert.match(r.notification.body, /Frieren/);
  assert.equal(r.notification.animeId, "mal-52991");
});

test("corpo al massimo di 60 caratteri anche con titoli di 120", () => {
  const long = "T".repeat(120);
  const recs = [{ from: "Un nome davvero molto lungo per un amico", title: long, animeId: "x" }];
  for (let i = 0; i < 200; i++) {
    const r = pick({ list: [watching({ title: long, ep: 10 + (i % 27) })], recs, state: fresh() });
    assert.ok(r.notification.body.length <= 60, r.notification.body);
    assert.match(r.notification.body, /…/);
  }
  const plan = pick({ list: [{ id: "a", title: long, status: "plan", ep: 0, addedAt: NOW - 9 * DAY }] });
  assert.ok(plan.notification.body.length <= 60);
});

test("null con lista vuota e senza consigli", () => {
  const r = pick({ list: [], recs: [] });
  assert.equal(r.notification, null);
  const done = pick({ list: [{ id: "a", title: "A", status: "done", ep: 12, episodes: 12, updatedAt: NOW - 9 * DAY }] });
  assert.equal(done.notification, null);
});

test("l'orario della sera non sposta il ritmo: qualche ora di margine", () => {
  const H = 3600000;
  // segnato alle 20 UTC di 3 giorni fa, giro delle 19 UTC: è comunque il terzo giorno
  const late = pick({ list: [watching({ updatedAt: NOW - 3 * DAY + H })] });
  assert.ok(late.notification, "terzo giorno anche se mancano pochi minuti alle 72 ore");
  // ultima notifica partita qualche secondo più tardi due giorni fa
  const gap = pick({ list: [watching({ updatedAt: NOW - 9 * DAY })], state: { lastSentAt: NOW - 2 * DAY + 30000, lastKind: "time", streak: 1 } });
  assert.ok(gap.notification, "due giorni dopo anche se il giro precedente era partito un po' dopo");
  // ma non il giorno dopo, né dopo solo 2 giorni e mezzo senza attività
  assert.equal(pick({ state: { lastSentAt: NOW - DAY - 2 * H, lastKind: "time", streak: 1 } }).notification, null);
  assert.equal(pick({ list: [watching({ updatedAt: NOW - 2.5 * DAY })] }).notification, null);
});
