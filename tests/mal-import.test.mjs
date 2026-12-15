// Prove della conversione della lista MyAnimeList (mal-import.js). Avvio: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { importMal } = createRequire(import.meta.url)("../mal-import.js");

const NOW = 1797000000000;
const DB = new Map([
  ["mal-1535", { id: "mal-1535", alId: 1535, malId: 1535, title: "Death Note", type: "TV", episodes: 37, duration: 23, image: "https://s4.anilist.co/dn.jpg", _nt: "death note" }],
  ["mal-20", { id: "mal-20", alId: 20, malId: 20, title: "Naruto", type: "TV", episodes: 220, duration: 23, image: "", _nt: "naruto" }],
]);
const dbById = (id) => DB.get(id) || null;
const entry = (over) => ({ malId: 1535, title: "Death Note (MAL)", image: "https://cdn.myanimelist.net/dn.jpg", episodes: 37, status: "watching", watched: 13, score: 0, ...over });
const run = (mal, over = {}) => importMal({ mal, list: [], deleted: {}, dbById, now: NOW, ...over });

test("mappa degli stati e Dropped escluso", () => {
  const ids = { watching: 1, plan_to_watch: 2, completed: 3, on_hold: 4, dropped: 5 };
  const mal = Object.entries(ids).map(([status, malId]) => entry({ malId, title: `A${malId}`, status }));
  const r = run(mal);
  assert.deepEqual(r.added.map((a) => [a.id, a.status]), [["mal-1", "watching"], ["mal-2", "plan"], ["mal-3", "done"], ["mal-4", "watching"]]);
  assert.equal(r.skipped, 1);
});

test("episodi visti, limitati al totale; Completed = tutti gli episodi", () => {
  const [a, b, c] = run([entry({ watched: 13 }), entry({ malId: 2, episodes: 12, watched: 40 }), entry({ malId: 3, episodes: 24, watched: 0, status: "completed" })]).added;
  assert.equal(a.ep, 13);
  assert.equal(b.ep, 12);
  assert.equal(c.ep, 24);
});

test("voto MAL diviso 2, niente voto se 0", () => {
  const [a, b] = run([entry({ score: 7 }), entry({ malId: 2, score: 0 })]).added;
  assert.equal(a.rating, 3.5);
  assert.equal(a.ratingAt, NOW);
  assert.equal(b.rating, undefined);
  assert.equal(b.ratingAt, undefined);
});

test("niente doppioni: stesso id o stesso malId salvato come al-…", () => {
  const list = [
    { id: "mal-1535", title: "Death Note", status: "done", ep: 37 },
    { id: "al-9999", malId: 20, title: "Naruto (AniList)", status: "plan", ep: 0 },
  ];
  const r = run([entry(), entry({ malId: 20, title: "Naruto" }), entry({ malId: 30, title: "Nuovo" })], { list });
  assert.deepEqual(r.added.map((a) => a.id), ["mal-30"]);
  assert.equal(r.skipped, 2);
  assert.equal(list[0].status, "done", "l'anime già presente non si tocca");
});

test("gli anime cancellati non tornano", () => {
  const r = run([entry()], { deleted: { "mal-1535": NOW - 1000 } });
  assert.equal(r.added.length, 0);
  assert.equal(r.skipped, 1);
});

test("dati dal database dell'app quando c'è, altrimenti da MAL", () => {
  const [db, mal] = run([entry(), entry({ malId: 777, title: "Solo su MAL", image: "https://cdn.myanimelist.net/x.jpg", episodes: 0 })]).added;
  assert.equal(db.title, "Death Note");
  assert.equal(db.alId, 1535);
  assert.equal(db.duration, 23);
  assert.equal(db._nt, undefined, "niente campi interni del database");
  assert.equal(db.addedAt, NOW);
  assert.equal(db.updatedAt, NOW);
  assert.deepEqual(
    { id: mal.id, malId: mal.malId, title: mal.title, image: mal.image, episodes: mal.episodes, url: mal.url },
    { id: "mal-777", malId: 777, title: "Solo su MAL", image: "https://cdn.myanimelist.net/x.jpg", episodes: null, url: "https://myanimelist.net/anime/777" }
  );
});

test("doppioni nella stessa lista MAL e voci senza id si saltano", () => {
  const r = run([entry(), entry(), { title: "senza id", status: "watching" }]);
  assert.equal(r.added.length, 1);
  assert.equal(r.skipped, 2);
});
