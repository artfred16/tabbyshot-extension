"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, makeChrome, tick } = require("./harness");

const plain = (v) => JSON.parse(JSON.stringify(v)); // out of the vm context
const size = (o = {}) => ({ name: "Kiosk", width: 1080, height: 1920, scale: 1.5, mobile: false, enabled: true, ...o });
const file = (viewports, o = {}) => JSON.stringify({ app: "Tabbyshot", version: 1, viewports, ...o });

async function page(stored) {
  const chrome = makeChrome();
  if (stored) await chrome.storage.local.set({ viewports: stored });
  const ctx = load(["viewports.js", "sizes.js"], { chrome, dom: true });
  await tick(10);
  const imports = async (text, bytes = text.length) => {
    await ctx.eval("importFile")({ size: bytes, text: async () => text });
    return ctx.document.querySelector("#sizes-status");
  };
  return { ctx, imports, stored: () => chrome.storage.local._store.viewports };
}

test("the whole list survives an export and import, names included", async () => {
  const { ctx } = await page();
  const list = [...ctx.eval("DEFAULT_VIEWPORTS"), size({ name: 'Wíde "4K" <b>é</b> 猫', enabled: false })];
  assert.deepEqual(plain(ctx.eval("parseSizes")(ctx.eval("exportSizes")(list))), plain(list));
});

test("an import adds to the list and skips sizes that are already there", async () => {
  const mine = [{ id: "x", ...size() }];
  const { imports, stored } = await page(mine);
  const el = await imports(file([size({ enabled: false }), size({ name: "Watch", width: 200, height: 200 }), size({ name: "Watch", width: 200, height: 200 })]));
  assert.match(el.textContent, /^Added 1 size\. 2 sizes you already had were skipped\.$/);
  assert.deepEqual(stored()[0], mine[0]);
  assert.deepEqual(stored().map((v) => v.name), ["Kiosk", "Watch"]);
  assert.ok(stored()[1].id);
  assert.match((await imports(file([size()]))).textContent, /Nothing to add/);
});

test("the first import keeps the default sizes, which are not in storage yet", async () => {
  const { ctx, imports, stored } = await page();
  await imports(file([size()]));
  assert.equal(stored().length, ctx.eval("DEFAULT_VIEWPORTS").length + 1);
});

test("unknown fields are dropped", async () => {
  const { imports, stored } = await page([{ id: "x", ...size() }]);
  await imports(`{"app":"Tabbyshot","version":1,"extra":1,"viewports":[{"id":"x","name":"N","width":300,"height":300,"evil":"<img>","__proto__":{"polluted":1}}]}`);
  assert.deepEqual(Object.keys(stored()[1]).sort(), ["enabled", "height", "id", "mobile", "name", "scale", "width"]);
  assert.notEqual(stored()[1].id, "x");
  assert.equal({}.polluted, undefined);
});

test("a wrong, damaged or hostile file changes nothing and says why", async () => {
  const mine = [{ id: "x", ...size() }];
  const { imports, stored } = await page(mine);
  const bad = {
    empty: ["", /damaged/], cut: [file([size()]).slice(0, 60), /damaged/], array: ["[]", /isn't a file/], null: ["null", /isn't a file/],
    otherApp: [file([size()], { app: "Other" }), /isn't a file/], noList: [file({}), /isn't a file/], noVersion: [file([size()], { version: undefined }), /isn't a file/],
    newer: [file([size()], { version: 2 }), /newer/], none: [file([]), /no sizes/], many: [file(Array(201).fill(size())), /more than 200/],
    item: [file([size(), null]), /Size 2 .*damaged/], noName: [file([size({ name: " \n " })]), /no name/], nameType: [file([size({ name: 5 })]), /no name/],
    longName: [file([size({ name: "x".repeat(41) })]), /longer than 40/], small: [file([size({ width: 49 })]), /width/], big: [file([size({ height: 10001 })]), /height/],
    text: [file([size({ width: "<b>300</b>" })]), /width/], fraction: [file([size({ width: 300.5 })]), /width/], scale: [file([size({ scale: 6 })]), /scale/],
    scaleType: [file([size({ scale: "2" })]), /scale/], mobile: [file([size({ mobile: "yes" })]), /damaged/],
  };
  for (const [what, [text, why]] of Object.entries(bad)) {
    const el = await imports(text);
    assert.match(el.textContent, why, what);
    assert.match(el.textContent, /were not changed/, what);
    assert.deepEqual(stored(), mine, what);
  }
  assert.match((await imports(file([size({ name: "New" })]), 300 * 1024)).textContent, /too big/);
  assert.deepEqual(stored(), mine);
});

test("an import can't grow the list past the limit", async () => {
  const mine = Array.from({ length: 199 }, (_, i) => ({ id: `v${i}`, ...size({ name: `S${i}` }) }));
  const { imports, stored } = await page(mine);
  assert.match((await imports(file([size({ name: "P" }), size({ name: "Q" })]))).textContent, /more than 200/);
  assert.equal(stored().length, 199);
});

test("the popup shows imported names as text, never as HTML", async () => {
  const chrome = makeChrome();
  const evil = '<img src=x onerror="alert(1)">';
  await chrome.storage.local.set({ viewports: [{ id: "x", ...size({ name: evil, mobile: true }) }] });
  const ctx = load(["viewports.js", "popup.js"], { chrome, dom: true });
  await tick(20);
  const walk = (n, out = []) => { out.push(n); for (const c of n.children || []) if (typeof c === "object") walk(c, out); return out; };
  const nodes = walk(ctx.document.querySelector("#viewport-list"));
  assert.ok(nodes.some((n) => n.className === "vp-name" && n.textContent === evil));
  assert.ok(nodes.some((n) => n.className === "vp-dims" && n.textContent === "1080 × 1920 @1.5x mobile"));
  for (const n of nodes) for (const h of n._innerHTMLLog || []) assert.equal(h, "");
});
