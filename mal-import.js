/* Animeteca - importazione della lista MyAnimeList.
 * importMal() trasforma la lista MAL (forma ridotta mandata dalla funzione "mal" di Supabase) in anime da
 * aggiungere ad Animeteca. Non tocca mai gli anime già presenti né quelli cancellati.
 * Funziona sia nel browser (window.AnimetecaMal) sia in Node (per i test).
 */
(function (root) {
  "use strict";

  const STATUS = { watching: "watching", plan_to_watch: "plan", completed: "done", on_hold: "watching" }; // dropped: escluso

  function importMal({ mal, list, deleted, dbById, now }) {
    const have = new Set();
    for (const a of list || []) {
      have.add(a.id);
      if (a.malId) have.add("mal-" + a.malId);
    }
    const gone = deleted || {};
    const added = [];
    let skipped = 0;
    for (const m of mal || []) {
      const malId = Number(m && m.malId);
      const status = m && STATUS[m.status];
      const id = "mal-" + malId;
      if (!malId || !status || have.has(id) || gone[id]) {
        skipped++;
        continue;
      }
      have.add(id);
      const fromDb = dbById ? dbById(id) : null;
      const base = fromDb
        ? Object.fromEntries(Object.entries(fromDb).filter(([k]) => !k.startsWith("_")))
        : {
            id,
            malId,
            title: m.title || "Senza titolo",
            image: m.image || "",
            episodes: m.episodes || null,
            url: `https://myanimelist.net/anime/${malId}`,
          };
      const episodes = base.episodes || m.episodes || null;
      let ep = Math.max(0, Number(m.watched) || 0);
      if (status === "done" && episodes) ep = episodes;
      if (episodes) ep = Math.min(ep, episodes);
      const item = { ...base, id, malId, status, ep, addedAt: now, updatedAt: now };
      const score = Number(m.score) || 0;
      if (score >= 1 && score <= 10) {
        item.rating = score / 2;
        item.ratingAt = now;
      }
      added.push(item);
    }
    return { added, skipped };
  }

  const exported = { importMal };
  if (typeof module === "object" && module.exports) module.exports = exported;
  else root.AnimetecaMal = exported;
})(typeof window !== "undefined" ? window : globalThis);
