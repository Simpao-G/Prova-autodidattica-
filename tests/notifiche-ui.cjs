// Prova nel browser della riga Notifiche e del link ?anime=. Avvio: node tests/notifiche-ui.cjs
// Account, PushManager, Notification e service worker sono finti.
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
const CONFIG = `window.ANIMETECA_CONFIG={supabaseUrl:"https://sb.test",supabaseKey:"sb_publishable_test",vapidPublicKey:"BPyp_ZLNixQTBQ_7tk5feqV13Yajcte6zouMeuvYlPnGi9IIZIuZ4yPoR0hZkPazYJwEr_IFj35UunrUTSVb8xc"};`;
const SESSION = { access_token: "t", refresh_token: "r", expires_at: Date.now() + 3600e3, user: { id: "u1", email: "io@example.com" } };

// standalone: app aperta dalla Home; permission: stato iniziale del permesso; answer: risposta alla richiesta
function fakes({ standalone, permission, answer, subscribed = false }) {
  return `(() => {
    let sub = null;
    const calls = (window.__push = { subscribe: 0, unsubscribe: 0 });
    Object.defineProperty(navigator, "standalone", { get: () => ${standalone} });
    window.PushManager = function () {};
    window.Notification = { permission: "${permission}", requestPermission: async () => (window.Notification.permission = "${answer}") };
    const make = () => ({
      endpoint: "https://push.example/abc",
      toJSON: () => ({ endpoint: "https://push.example/abc", keys: { p256dh: "P", auth: "A" } }),
          unsubscribe: async () => { calls.unsubscribe++; sub = null; return true; },
    });
    if (${subscribed}) sub = make();
    const pushManager = {
      getSubscription: async () => sub,
      subscribe: async () => {
        calls.subscribe++;
        sub = make();
        return sub;
      },
    };
    const reg = { pushManager };
    Object.defineProperty(navigator, "serviceWorker", {
      value: { register: async () => reg, ready: Promise.resolve(reg), addEventListener: () => {} },
    });
  })();`;
}

async function open(browser, opts, url = "https://app.test/") {
  const ctx = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  const server = { rpc: [], deletes: [], rpcFail: Boolean(opts.rpcFail) };
  await ctx.addInitScript(fakes(opts));
  await ctx.addInitScript((s) => localStorage.setItem("animeteca.auth.v1", JSON.stringify(s)), SESSION);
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
    if (p === "/rest/v1/rpc/save_push_subscription") {
      server.rpc.push(JSON.parse(req.postData()));
      if (server.rpcFail) return route.fulfill({ status: 500, contentType: "application/json", body: '{"message":"errore del server"}' });
      return route.fulfill({ status: 204, body: "" });
    }
    if (p === "/rest/v1/push_subscriptions" && req.method() === "DELETE") {
      server.deletes.push(req.url());
      return route.fulfill({ status: 204, body: "" });
    }
    if (req.method() === "GET") return route.fulfill({ contentType: "application/json", body: "[]" });
    route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
  });
  await ctx.route(/s4\.anilist\.co|graphql\.anilist\.co|jikan\.moe/, (route) => route.fulfill({ status: 404, body: "" }));
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  page.server = server;
  await page.goto(url);
  return page;
}
const text = (page, sel) => page.textContent(sel).then((t) => t.replace(/\s+/g, " ").trim());
async function openMenu(page) {
  await page.click("#menuBtn");
  await page.waitForSelector("#menuSheet.open");
  await page.waitForSelector("#notifBox");
}

(async () => {
  const browser = await chromium.launch();
  try {
    // aperta nel browser, non dalla Home: istruzioni, nessun pulsante
    const browserTab = await open(browser, { standalone: false, permission: "default", answer: "granted" });
    await openMenu(browserTab);
    assert.match(await text(browserTab, "#notifBox"), /Aggiungi alla schermata Home/);
    assert.equal(await browserTab.locator("#notifBox button").count(), 0, "nessun pulsante fuori dalla Home");
    assert.deepEqual(browserTab.errors, []);
    await browserTab.context().close();

    // dalla Home: Attiva -> iscrizione salvata -> Disattiva
    const home = await open(browser, { standalone: true, permission: "default", answer: "granted" });
    await openMenu(home);
    assert.match(await text(home, "#notifToggle"), /Attiva/);
    await home.click("#notifToggle");
    await home.waitForFunction(() => /Disattiva/.test(document.querySelector("#notifToggle")?.textContent || ""));
    assert.deepEqual(home.server.rpc, [{ p_endpoint: "https://push.example/abc", p_p256dh: "P", p_auth: "A" }], "iscrizione salvata sul server");
    await home.click("#notifToggle");
    await home.waitForFunction(() => /Attiva/.test(document.querySelector("#notifToggle")?.textContent || "") && !/Disattiva/.test(document.querySelector("#notifToggle").textContent));
    assert.equal(home.server.deletes.length, 1, "iscrizione tolta dal server");
    assert.match(decodeURIComponent(home.server.deletes[0]), /endpoint=eq\.https:\/\/push\.example\/abc/);
    assert.equal(await home.evaluate(() => window.__push.unsubscribe), 1);
    // uscendo dall'account le notifiche si spengono
    await home.click("#notifToggle");
    await home.waitForFunction(() => /Disattiva/.test(document.querySelector("#notifToggle")?.textContent || ""));
    await home.click("#accLogout");
    await home.waitForFunction(() => window.__push.unsubscribe === 2);
    assert.equal(home.server.deletes.length, 2, "uscendo dall'account l'iscrizione si toglie");
    assert.deepEqual(home.errors, []);
    await home.context().close();

    // permesso negato: spiegazione, nessun errore
    const denied = await open(browser, { standalone: true, permission: "default", answer: "denied" });
    await openMenu(denied);
    await denied.click("#notifToggle");
    await denied.waitForFunction(() => /Impostazioni/.test(document.querySelector("#notifBox").textContent));
    assert.equal(denied.server.rpc.length, 0);
    assert.deepEqual(denied.errors, []);
    await denied.context().close();
    const blocked = await open(browser, { standalone: true, permission: "denied", answer: "denied" });
    await openMenu(blocked);
    assert.match(await text(blocked, "#notifBox"), /Impostazioni/);
    assert.equal(await blocked.locator("#notifToggle").count(), 0);
    await blocked.context().close();

    // iscrizione già presente sul dispositivo: a ogni apertura si ricorda al server (per l'account attuale)
    const again = await open(browser, { standalone: true, permission: "granted", answer: "granted", subscribed: true });
    await openMenu(again);
    await again.waitForFunction(() => /Disattiva/.test(document.querySelector("#notifToggle")?.textContent || ""));
    assert.equal(again.server.rpc.length, 1, "iscrizione salvata di nuovo all'apertura");
    assert.deepEqual(again.errors, []);
    await again.context().close();

    // il server non salva l'iscrizione: il dispositivo la toglie e la riga resta su "Attiva"
    const fail = await open(browser, { standalone: true, permission: "default", answer: "granted", rpcFail: true });
    await openMenu(fail);
    await fail.click("#notifToggle");
    await fail.waitForFunction(() => window.__push.unsubscribe === 1);
    await fail.waitForFunction(() => !document.querySelector("#notifToggle").disabled);
    assert.doesNotMatch(await text(fail, "#notifToggle"), /Disattiva/, "resta Attiva se il server non l'ha salvata");
    assert.match(await text(fail, "#notifBox"), /errore del server/);
    assert.deepEqual(fail.errors, []);
    await fail.context().close();

    // tocco sulla notifica: ?anime=mal-20 apre la scheda di Naruto e pulisce l'indirizzo
    const link = await open(browser, { standalone: true, permission: "granted", answer: "granted" }, "https://app.test/?anime=mal-20");
    await link.waitForSelector("#detailSheet.open");
    assert.match(await text(link, ".detail-title"), /Naruto/);
    assert.equal(await link.evaluate(() => location.search), "");
    assert.deepEqual(link.errors, []);
    await link.context().close();

    console.log("notifiche-ui: tutto ok");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
