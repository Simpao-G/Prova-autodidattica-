// Prova nel browser dell'accesso con MyAnimeList e dell'importazione. Avvio: node tests/mal-ui.cjs
// La funzione "mal" di Supabase e l'accesso sono finti.
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");

const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "application/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };
const DB = {
  version: 1,
  updated: "2026-11-16",
  coverPrefix: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/",
  shards: 64,
  fields: ["anilistId", "malId", "title", "altTitle", "type", "year", "episodes", "cover", "score", "popularity", "isSeason", "duration"],
  items: [[20, 20, "Naruto", "", "TV", 2002, 220, "", 80, 900000, 1, 23]],
};
const CONFIG = `window.ANIMETECA_CONFIG={supabaseUrl:"https://sb.test",supabaseKey:"sb_publishable_test"};`;
const SESSION = { access_token: "t", refresh_token: "r", expires_at: Date.now() + 3600e3, user: { id: "u1", email: "io@example.com" } };
const START = { id: "11111111-2222-3333-4444-555555555555", poll: "p", url: "https://myanimelist.net/v1/oauth2/authorize?prova=1" };
const MAL_URL = "https://myanimelist.net/v1/oauth2/authorize?prova=1";
const entry = (malId, title, status, watched = 0) => ({ malId, title, image: "", episodes: 12, status, watched, score: 8 });

// statuses: risposte di /mal/status in ordine (l'ultima si ripete)
async function open(browser, { loggedIn = false, list = null, statuses, linked = false, clock = false }) {
  const ctx = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  const server = { starts: [], verify: [], polls: 0, remote: null };
  if (loggedIn) await ctx.addInitScript((s) => localStorage.setItem("animeteca.auth.v1", JSON.stringify(s)), SESSION);
  if (list) await ctx.addInitScript((l) => localStorage.getItem("animeteca.v1") || localStorage.setItem("animeteca.v1", JSON.stringify(l)), list);
  await ctx.route("https://app.test/**", (route) => {
    let p = new URL(route.request().url()).pathname;
    if (p === "/") p = "/index.html";
    if (p === "/config.js") return route.fulfill({ contentType: "application/javascript", body: CONFIG });
    if (p === "/data/anime.json") return route.fulfill({ contentType: "application/json", body: JSON.stringify(DB) });
    if (p.startsWith("/data/")) return route.fulfill({ status: 404, body: "" });
    const f = path.join(ROOT, p);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: "" });
    route.fulfill({ body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || "text/plain" });
  });
  await ctx.route("https://sb.test/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const reply = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p === "/functions/v1/mal/start") {
      server.starts.push({ body: JSON.parse(req.postData()), auth: req.headers().authorization || null });
      return reply(START);
    }
    if (p === "/functions/v1/mal/status") {
      const body = JSON.parse(req.postData());
      assert.deepEqual(body, { id: START.id, poll: START.poll });
      return reply(statuses[Math.min(server.polls++, statuses.length - 1)]);
    }
    if (p === "/auth/v1/verify") {
      server.verify.push(JSON.parse(req.postData()));
      return reply({ access_token: "t2", refresh_token: "r2", expires_in: 3600, user: { id: "u2", email: "mal-42@mal.animeteca.invalid" } });
    }
    if (p === "/rest/v1/animeteca_data") {
      if (req.method() === "GET") return reply(server.remote ? [{ data: server.remote, rev: "1" }] : []);
      return reply([{ rev: "2" }], 201);
    }
    if (p === "/rest/v1/mal_links") return reply(linked || server.verify.length ? [{ mal_name: "Simo" }] : []);
    if (req.method() === "GET") return reply([]);
    route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
  });
  await ctx.route(/s4\.anilist\.co|graphql\.anilist\.co|jikan\.moe|myanimelist\.net/, (route) => route.fulfill({ status: 404, body: "" }));
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.server = server;
  await page.goto("https://app.test/");
  return page;
}
const text = (page, sel) => page.textContent(sel).then((t) => t.replace(/\s+/g, " ").trim());
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("animeteca.v1") || "[]"));
async function openMenu(page) {
  await page.click("#menuBtn");
  await page.waitForSelector("#menuSheet.open");
}

(async () => {
  const browser = await chromium.launch();
  try {
    // 1. Accedi con MyAnimeList: link per aprire MAL, attesa, accesso e importazione
    const login = await open(browser, {
      statuses: [{ status: "waiting" }, { status: "done", tokenHash: "th", malName: "Simo", mal: [entry(20, "Naruto MAL", "watching", 5), entry(777, "Solo su MAL", "plan_to_watch"), entry(5, "Lasciato", "dropped")] }],
    });
    await openMenu(login);
    await login.click("#malLogin");
    await login.waitForSelector("#malOpen");
    assert.equal(await login.getAttribute("#malOpen", "href"), MAL_URL);
    assert.equal(await login.getAttribute("#malOpen", "target"), "_blank");
    assert.deepEqual(login.server.starts[0], { body: { mode: "login" }, auth: null });
    await login.waitForFunction(() => /Collegato come Simo/.test(document.querySelector("#accountBox").textContent), null, { timeout: 15000 });
    assert.deepEqual(login.server.verify, [{ type: "magiclink", token_hash: "th" }]);
    const head = await text(login, "#accountBox .acc-head");
    assert.match(head, /Simo/, "si vede il nome MAL");
    assert.doesNotMatch(head, /animeteca\.invalid/, "l'email interna non si vede");
    const after = await stored(login);
    assert.deepEqual(after.map((a) => [a.id, a.status, a.ep]).sort(), [["mal-20", "watching", 5], ["mal-777", "plan", 0]]);
    assert.equal(after.find((a) => a.id === "mal-20").title, "Naruto", "titolo dal database dell'app");
    assert.match(await text(login, "#toast"), /Importati 2 anime da MyAnimeList/);
    assert.deepEqual(login.errors, []);
    await login.context().close();

    // 2. Collega MyAnimeList da un account con email: niente doppioni, "Collegato come"
    const naruto = { id: "mal-20", malId: 20, title: "Naruto", status: "done", ep: 220, episodes: 220, updatedAt: Date.now(), addedAt: Date.now() };
    const link = await open(browser, {
      loggedIn: true,
      list: [naruto],
      statuses: [{ status: "done", tokenHash: null, malName: "Simo", mal: [entry(20, "Naruto", "watching", 3), entry(30, "Nuovo", "completed")] }],
    });
    await openMenu(link);
    assert.match(await text(link, "#malBox"), /Collega MyAnimeList/);
    await link.click("#malLink");
    await link.waitForFunction(() => /Collegato come Simo/.test(document.querySelector("#malBox").textContent), null, { timeout: 15000 });
    assert.equal(link.server.starts[0].auth, "Bearer t", "per collegare serve il token dell'account");
    assert.deepEqual(link.server.starts[0].body, { mode: "link" });
    assert.equal(link.server.verify.length, 0, "nessun nuovo accesso");
    const linked = await stored(link);
    assert.deepEqual(linked.map((a) => [a.id, a.status, a.ep]).sort(), [["mal-20", "done", 220], ["mal-30", "done", 12]]);
    assert.ok(await link.locator("#malReimport").count(), "pulsante Importa di nuovo");
    assert.deepEqual(link.errors, []);
    await link.context().close();

    // 3. Errore dal server: messaggio in italiano, pulsante di nuovo attivo
    const err = await open(browser, { loggedIn: true, statuses: [{ status: "error", message: "Questo MyAnimeList è già collegato a un altro account Animeteca." }] });
    await openMenu(err);
    await err.click("#malLink");
    await err.waitForFunction(() => /già collegato a un altro account/.test(document.querySelector("#malBox").textContent), null, { timeout: 15000 });
    assert.equal(await err.locator("#malLink").isDisabled(), false);
    assert.equal(await err.locator("#malOpen").count(), 0);
    assert.deepEqual(err.errors, []);
    await err.context().close();

    // 4. Attesa scaduta dopo 5 minuti
    const slow = await open(browser, { loggedIn: true, statuses: [{ status: "waiting" }], clock: true });
    await openMenu(slow);
    await slow.click("#malLink");
    await slow.waitForSelector("#malOpen");
    await slow.clock.runFor(5 * 60 * 1000 + 5000);
    await slow.waitForFunction(() => /Tempo scaduto/.test(document.querySelector("#malBox").textContent));
    assert.equal(await slow.locator("#malLink").isDisabled(), false);
    assert.deepEqual(slow.errors, []);
    await slow.context().close();

    // 5. "Importa di nuovo" dopo una cancellazione fatta su un altro dispositivo: prima sincronizza, poi importa
    const re = await open(browser, { loggedIn: true, linked: true, statuses: [{ status: "done", tokenHash: null, malName: "Simo", mal: [entry(30, "Cancellato altrove", "completed"), entry(31, "Nuovo", "watching", 1)] }] });
    await openMenu(re);
    await re.waitForSelector("#malReimport");
    re.server.remote = { list: [], log: [], real: [], deleted: { anime: { "mal-30": Date.now() }, real: {} } };
    await re.click("#malReimport");
    await re.waitForFunction(() => /Importato 1 anime/.test(document.querySelector("#toast").textContent), null, { timeout: 15000 });
    assert.deepEqual((await stored(re)).map((a) => a.id), ["mal-31"], "l'anime cancellato altrove non torna");
    assert.deepEqual(re.errors, []);
    await re.context().close();

    // 6. Annulla: il pulsante torna normale
    const cancel = await open(browser, { loggedIn: true, statuses: [{ status: "waiting" }] });
    await openMenu(cancel);
    await cancel.click("#malLink");
    await cancel.waitForSelector("#malOpen");
    await cancel.click("#malCancel");
    await cancel.waitForSelector("#malLink:not([disabled])");
    assert.equal(await cancel.locator("#malOpen").count(), 0);
    assert.deepEqual(cancel.errors, []);
    await cancel.context().close();

    // 7. Esci durante l'attesa: il risultato che arriva dopo non tocca la lista
    const out = await open(browser, { loggedIn: true, clock: true, statuses: [{ status: "waiting" }, { status: "waiting" }, { status: "done", tokenHash: null, malName: "Simo", mal: [entry(40, "Dopo", "watching", 1)] }] });
    out.on("dialog", (d) => d.accept());
    await openMenu(out);
    await out.click("#malLink");
    await out.waitForSelector("#malOpen");
    await out.click("#accLogout");
    await out.waitForSelector("#malLogin");
    await out.clock.runFor(10000);
    assert.deepEqual(await stored(out), [], "niente importazione dopo l'uscita");
    assert.equal(await out.locator("#malOpen").count(), 0);
    assert.deepEqual(out.errors, []);
    await out.context().close();

    // 8. Community: il nome utente proposto è quello di MyAnimeList
    const comm = await open(browser, { loggedIn: true, linked: true, statuses: [{ status: "waiting" }] });
    await openMenu(comm);
    await comm.waitForFunction(() => /Collegato come Simo/.test(document.querySelector("#malBox").textContent));
    await comm.keyboard.press("Escape");
    await comm.evaluate(() => document.querySelector("#commBtn").click());
    await comm.waitForSelector("#pfUser");
    assert.equal(await comm.inputValue("#pfUser"), "simo");
    assert.deepEqual(comm.errors, []);
    await comm.context().close();

    console.log("mal-ui: tutto ok");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
