"use strict";
/*
 * Whole captures in a real Chrome (see browser.js), in the normal and the fallback engine:
 * the forced color scheme, and pages with pictures that are slow, lazy or never arrive.
 * Skipped when there is no Chrome.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const zlib = require("node:zlib");
const { ROOT } = require("./harness");
const { CHROME, startBrowser } = require("./browser");

const skip = !CHROME && "no Chrome found";
const PHONE = { name: "Phone", width: 390, height: 700, scale: 1, mobile: true };
const LAPTOP = { name: "Laptop", width: 1000, height: 700, scale: 1 };

const svg = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="${color}"/></svg>`;
const pic = (query, more = "") => `<img src="/pic?${query}" width="200" height="100" style="display:block" ${more}>`;
const tall = '<div style="height:2500px"></div>';
const PAGES = {
  // Magenta when CSS and script see dark, yellow when both see light, grey when they differ.
  "/scheme": `<style>body{margin:0;height:900px;background:#ff0}body.js-dark{background:#888}
    @media (prefers-color-scheme:dark){body{background:#888}body.js-dark{background:#f0f}}</style><body><script>
    if (matchMedia("(prefers-color-scheme: dark)").matches) document.body.className = "js-dark";</script>${pic("ms=0")}`,
  "/slow": '<script>onload = () => fetch("/loaded?at=" + performance.now())</script>' + pic("ms=4000") + tall + pic("ms=2500&lazy", 'loading="lazy"'),
  "/stuck": pic("stuck") + pic("ms=0") + '<img src="/pic?stuck&pixel" width="1" height="1">' + tall,
  "/hidden": `<div style="display:none">${pic("stuck")}</div>` + pic("ms=0") + tall,
};

PAGES["/partly"] = pic("partly");
PAGES["/app"] = '<script defer src="/script"></script>';

// A plain green PNG, stored uncompressed so that its first half is a picture too.
function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.alloc(1), Buffer.alloc(width * 3, Buffer.from([0, 204, 0]))]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(height).fill(row)), { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}

async function withBrowser(options, body) {
  const loaded = []; // when pages had their load event, in ms
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.searchParams.has("stuck")) return; // never answered
    if (url.pathname === "/loaded") { loaded.push(Math.round(url.searchParams.get("at"))); return res.end(); }
    if (url.pathname === "/script") {
      return setTimeout(() => { res.writeHead(200, { "content-type": "text/javascript" }); res.end('document.body.append("app")'); }, 11000);
    }
    if (url.searchParams.has("partly")) {
      const data = png(200, 100);
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
      res.write(data.subarray(0, 30000));
      return setTimeout(() => res.end(data.subarray(30000)), 11000);
    }
    const html = PAGES[url.pathname];
    const type = html ? "text/html" : "image/svg+xml";
    setTimeout(() => {
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      res.end(html ? `<!DOCTYPE html><meta name="viewport" content="width=device-width"><style>body{margin:0}</style>${html}` : svg("#0c0"));
    }, Number(url.searchParams.get("ms")) || 0);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await startBrowser(options);
  try { await body(browser, `http://localhost:${server.address().port}`, loaded); }
  finally { await browser.close(); server.closeAllConnections(); server.close(); }
}

// What a finished capture holds: per shot its tags, the pictures left out, the color near the
// bottom and how many of the green 200×100 pictures are in it.
const read = (results) => results.run(async () => ({
  fallback: Object.keys((await chrome.storage.session.get("vsBlocked")).vsBlocked || {}).length > 0,
  notes: [...document.querySelectorAll(".shot-note")].map((n) => n.textContent),
  shots: await Promise.all(state.shots.map(async (s) => {
    const bmp = await createImageBitmap(await (await fetch(`data:${s.mime};base64,${s.base64}`)).blob());
    const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 40 && d[i + 1] > 170 && d[i + 2] < 40) green++;
    const at = ((bmp.height - 2) * bmp.width + 5) * 4;
    const [r, g, b] = d.slice(at, at + 3);
    const color = r > 200 && b > 200 && g < 60 ? "dark" : r > 200 && g > 200 && b < 60 ? "light" : `${r},${g},${b}`;
    return { name: s.vpName, scheme: s.colorScheme, filename: s.filename, missing: s.missing, color, pictures: Math.round(green / (bmp.width / s.cssWidth) ** 2 / 20000) };
  })),
}));

// Timed inside the page, so a busy computer doesn't matter much.
test("a stuck picture is waited for once; slow and half-arrived ones are not given up on", { skip }, () => withBrowser({}, async (browser, base) => {
  const source = fs.readFileSync(path.join(ROOT, "page-wait.js"), "utf8");
  const wait = async (tab, phase, known) => tab.run(async (source, args) => {
    const self = {};
    new Function("self", source)(self);
    const t0 = performance.now();
    const r = await self.tabbyshotWaitPictures({ idleMs: self.TABBYSHOT_PICTURE_IDLE_MS, maxMs: 24000, shotHeight: 0, ...args });
    return { ...r, ms: performance.now() - t0 };
  }, source, { phase, known });

  const stuck = await browser.open(`${base}/stuck`);
  const first = await wait(stuck, "load", []);
  assert.ok(first.quiet && first.ms >= 8000 && first.ms < 16000, JSON.stringify(first));
  assert.deepEqual(first.stuck, ["img /pic?stuck", "img /pic?stuck&pixel"]);
  const again = await wait(stuck, "load", first.stuck);
  assert.ok(again.quiet && again.ms < 5000, JSON.stringify(again));
  const shot = await wait(stuck, "shot", first.stuck);
  assert.ok(shot.missing === 1 && shot.ms < 5000, JSON.stringify(shot));
  await stuck.close();

  // Headers and a few rows at once, the rest after 11 s without any sign of life.
  const partly = await browser.open(`${base}/partly`);
  const r = await wait(partly, "load", []);
  assert.deepEqual([r.quiet, r.stuck], [false, []], JSON.stringify(r));
  await partly.close();

  // A script that takes longer than the wait for pictures may still build the whole page.
  const app = await browser.open(`${base}/app`);
  assert.equal((await wait(app, "load", [])).quiet, false);
  assert.equal(await app.run(() => document.body.textContent.trim()), "app");
}));

for (const fallback of [true, false]) {
  const name = fallback ? "fallback" : "normal";

  // In a light and in a dark browser, so neither answer can come from the browser itself.
  for (const dark of [false, true]) {
    test(`${name} capture in a ${dark ? "dark" : "light"} browser: Light and Dark are both obeyed`, { skip }, () => withBrowser({ fallback, dark }, async (browser, base) => {
      const check = await browser.open(`${base}/scheme`);
      assert.equal(await check.run(() => matchMedia("(prefers-color-scheme: dark)").matches), dark, "the browser itself");
      await check.close();
      for (const colorScheme of ["light", "dark"]) {
        const tab = await browser.capture(`${base}/scheme`, [PHONE, LAPTOP], { colorScheme });
        const r = await read(tab);
        assert.equal(r.fallback, fallback, "engine");
        assert.deepEqual(r.shots.map((s) => [s.name, s.color, s.scheme]), [["Phone", colorScheme, colorScheme], ["Laptop", colorScheme, colorScheme]]);
        assert.ok(r.shots.every((s) => s.filename.endsWith("_" + colorScheme)));
        await tab.close();
      }
    }));
  }

  test(`${name} capture: slow and lazy pictures are waited for, stuck ones once and with a note`, { skip }, () => withBrowser({ fallback }, async (browser, base, loaded) => {
    const slow = await browser.capture(`${base}/slow`, [PHONE, LAPTOP], { fullPage: true });
    let r = await read(slow);
    assert.equal(r.fallback, fallback, "engine");
    assert.deepEqual(r.shots.map((s) => [s.pictures, s.missing]), [[2, 0], [2, 0]]);
    assert.deepEqual(r.notes, []);
    // Watching the page must not hold back its load event, which comes after 4 s.
    assert.ok(loaded.length >= 2 && Math.max(...loaded) < 9000, `load events at ${loaded} ms`);
    await slow.close();

    const stuck = await browser.capture(`${base}/stuck`, [PHONE, LAPTOP], { fullPage: true });
    r = await read(stuck);
    assert.deepEqual(r.shots.map((s) => [s.pictures, s.missing]), [[1, 1], [1, 1]]);
    assert.deepEqual(r.notes, Array(2).fill("1 picture was left out. It did not finish loading."));
    await stuck.close();

    // A stuck picture that the page doesn't show is nothing to tell about.
    r = await read(await browser.capture(`${base}/hidden`, [PHONE], { fullPage: true }));
    assert.deepEqual([r.shots[0].pictures, r.shots[0].missing, r.notes], [1, 0, []]);
  }));
}
