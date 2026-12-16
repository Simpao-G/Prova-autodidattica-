// Prova: dentro l'app Android il backup e l'invito passano dalle funzioni dell'app. Avvio: node tests/android-ui.cjs
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const assert = require("assert/strict");

const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "application/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

(async () => {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ serviceWorkers: "block" });
    await ctx.addInitScript(() => {
      window.androidCalls = [];
      window.AnimetecaAndroid = {
        saveFile: (name, text) => window.androidCalls.push({ name, text }),
        share: (text) => window.androidCalls.push({ share: text }),
      };
      localStorage.setItem("animeteca.v1", JSON.stringify([{ id: "al-1", title: "Prova", status: "plan", ep: 0, episodes: 12, addedAt: 1, updatedAt: 1 }]));
    });
    await ctx.route("https://app.test/**", (route) => {
      let p = new URL(route.request().url()).pathname;
      if (p === "/") p = "/index.html";
      if (p === "/config.js") return route.fulfill({ contentType: "application/javascript", body: "window.ANIMETECA_CONFIG={};" });
      const f = path.join(ROOT, p);
      if (p.startsWith("/data/") || !fs.existsSync(f)) return route.fulfill({ status: 404, body: "" });
      route.fulfill({ body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || "text/plain" });
    });
    await ctx.route(/anilist|jikan|myanimelist/, (route) => route.fulfill({ status: 404, body: "" }));
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("https://app.test/");
    await page.click("#menuBtn");
    await page.waitForSelector("#menuSheet.open");
    await page.click("#exportBtn");
    const calls = await page.evaluate(() => window.androidCalls);
    assert.equal(calls.length, 1);
    assert.match(calls[0].name, /^animeteca-backup-\d{4}-\d\d-\d\d\.json$/);
    assert.equal(JSON.parse(calls[0].text).list[0].title, "Prova");
    assert.deepEqual(errors, []);
    console.log("android-ui: tutto ok");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
