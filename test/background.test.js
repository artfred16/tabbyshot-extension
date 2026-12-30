"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, makeChrome, tick } = require("./harness");

// Objects created inside the vm context have that realm's prototypes; compare as plain JSON.
const plain = (v) => JSON.parse(JSON.stringify(v));
const bg = (chrome = makeChrome()) => load("background.js", { chrome });

test("computeClip: plain viewport and full page at scale 1", () => {
  const ctx = bg();
  const computeClip = ctx.eval("computeClip");
  const vp = { width: 1366, height: 768, scale: 1 };
  assert.deepEqual(plain(computeClip(vp, 3000, false)), { clip: { x: 0, y: 0, width: 1366, height: 768, scale: 1 }, truncated: false });
  assert.deepEqual(computeClip(vp, 3000.4, true).clip.height, 3001);
  // Content shorter than the viewport still yields a full viewport.
  assert.equal(computeClip(vp, 200, true).clip.height, 768);
});

test("computeClip: MAX_DIM caps the OUTPUT image in device pixels (regression)", () => {
  const ctx = bg();
  const computeClip = ctx.eval("computeClip");
  const MAX = ctx.eval("MAX_DIM");
  const vp = { width: 393, height: 852, scale: 3 };
  const { clip, truncated } = computeClip(vp, 20000, true);
  assert.equal(truncated, true);
  assert.ok(clip.height * vp.scale * clip.scale <= MAX, `image height ${clip.height * 3} > ${MAX}`);
  assert.equal(clip.height, Math.floor(MAX / 3));
  // Previously 6000 CSS px @3x (18000 px) was accepted untruncated.
  assert.equal(computeClip(vp, 6000, true).truncated, true);
  assert.equal(computeClip(vp, 5000, true).truncated, false);
});

test("computeClip: very wide custom viewports are downscaled to fit MAX_DIM", () => {
  const ctx = bg();
  const computeClip = ctx.eval("computeClip");
  const MAX = ctx.eval("MAX_DIM");
  const vp = { width: 10000, height: 2000, scale: 5 };
  const { clip, truncated } = computeClip(vp, 2000, false);
  assert.ok(vp.width * vp.scale * clip.scale <= MAX + 1e-6);
  assert.ok(clip.height * vp.scale * clip.scale <= MAX + 1e-6);
  assert.equal(truncated, false);
});

test("runCapture: a non-fallback failure does NOT pin the host to the iframe engine (regression)", async () => {
  const chrome = makeChrome();
  chrome.tabs.create = (_p, cb) => { chrome.runtime.lastError = { message: "boom" }; cb(undefined); chrome.runtime.lastError = undefined; };
  const ctx = bg(chrome);
  const r = await ctx.eval("runCapture")({ url: "https://example.com/", tabId: null, viewports: [], options: {} });
  assert.equal(r.useIframe, true);
  assert.equal(chrome.storage.session._store.vsBlocked, undefined);
});

test("runCapture: a real debugger block IS remembered for the host", async () => {
  const chrome = makeChrome();
  chrome.debugger.attach = (_t, _v, cb) => { chrome.runtime.lastError = { message: "Cannot access a chrome-extension:// URL of different extension" }; cb(); chrome.runtime.lastError = undefined; };
  const ctx = bg(chrome);
  const r = await ctx.eval("runCapture")({ url: "https://example.com/", tabId: null, viewports: [], options: {} });
  assert.equal(r.useIframe, true);
  assert.deepEqual(chrome.storage.session._store.vsBlocked, { "example.com": 1 });
});

test("runCapture rejects non-http(s) URLs", async () => {
  const ctx = bg();
  await assert.rejects(ctx.eval("runCapture")({ url: "file:///etc/hosts", viewports: [], options: {} }), /http\/https/);
});

function debuggerStub(chrome) {
  chrome._onCommand = (method) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { url: "https://example.com/" } } };
    if (method === "Page.getLayoutMetrics") return { cssContentSize: { height: 1200 } };
    if (method === "Page.captureScreenshot") return { data: "iVBORw0KGgo=" };
    return {};
  };
}

test("forcedScheme only accepts light/dark", () => {
  const f = bg().eval("forcedScheme");
  assert.equal(f({ colorScheme: "dark" }), "dark");
  assert.equal(f({ colorScheme: "light" }), "light");
  assert.equal(f({ colorScheme: "auto" }), null);
  assert.equal(f({ colorScheme: "<x>" }), null);
  assert.equal(f({}), null);
  assert.equal(f(undefined), null);
});

test("color scheme: hidden engine emulates prefers-color-scheme before navigating", async () => {
  const chrome = makeChrome();
  debuggerStub(chrome);
  const ctx = bg(chrome);
  const vps = [{ name: "Laptop", width: 1366, height: 768, scale: 1 }];
  const shots = await ctx.eval("captureHidden")("https://example.com/", vps, { fullPage: true, colorScheme: "dark" }, "job1");
  const methods = chrome.debugger._commands.map((c) => c.method);
  const media = methods.indexOf("Emulation.setEmulatedMedia");
  assert.ok(media >= 0, "setEmulatedMedia not sent");
  assert.ok(media < methods.indexOf("Page.navigate"), "media must be emulated before navigation");
  assert.deepEqual(plain(chrome.debugger._commands[media].params), { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  assert.equal(shots.length, 1);
  assert.equal(shots[0].colorScheme, "dark");
  assert.equal(shots[0].cssHeight, 1200);
});

test("color scheme light is forced too", async () => {
  const chrome = makeChrome();
  debuggerStub(chrome);
  const ctx = bg(chrome);
  const shots = await ctx.eval("captureHidden")("https://example.com/", [{ name: "A", width: 400, height: 800 }], { colorScheme: "light" }, "j");
  const m = chrome.debugger._commands.find((c) => c.method === "Emulation.setEmulatedMedia");
  assert.equal(m.params.features[0].value, "light");
  assert.equal(shots[0].colorScheme, "light");
});

test("color scheme auto: no media emulation, shot not flagged", async () => {
  const chrome = makeChrome();
  debuggerStub(chrome);
  const ctx = bg(chrome);
  const shots = await ctx.eval("captureHidden")("https://example.com/", [{ name: "A", width: 400, height: 800, scale: 1 }], { fullPage: false, colorScheme: "auto" }, "j");
  assert.ok(!chrome.debugger._commands.some((c) => c.method === "Emulation.setEmulatedMedia"));
  assert.equal(shots[0].colorScheme, null);
});

test("progress messages carry the jobId (regression: cross-talk between results tabs)", async () => {
  const chrome = makeChrome();
  debuggerStub(chrome);
  const ctx = bg(chrome);
  await ctx.eval("captureHidden")("https://example.com/", [{ name: "A", width: 400, height: 800 }], {}, "job-42");
  const prog = chrome.runtime._sent.filter((m) => m.type === "vs-progress");
  assert.ok(prog.length >= 1);
  assert.ok(prog.every((m) => m.jobId === "job-42"));
});

test("hidden engine injects cookie + user selectors as separate CSS rules", async () => {
  const chrome = makeChrome();
  debuggerStub(chrome);
  const ctx = bg(chrome);
  await ctx.eval("captureHidden")("https://example.com/", [{ name: "A", width: 400, height: 800 }], { hideSelectors: "#bad[", hideFloating: false }, "j");
  const expr = chrome.debugger._commands.filter((c) => c.method === "Runtime.evaluate").map((c) => c.params.expression).find((e) => e.includes("replaceSync") && e.includes("#onetrust-banner-sdk"));
  assert.ok(expr, "hide stylesheet not injected");
  assert.match(expr, /\{display:none!important\}\\n#bad\[\{display:none!important\}/);
});

test("hidden engine clears banners before measuring the page, and only when asked", async () => {
  for (const hideCookies of [true, false]) {
    const chrome = makeChrome();
    debuggerStub(chrome);
    const ctx = bg(chrome);
    await ctx.eval("captureHidden")("https://example.com/", [{ name: "A", width: 400, height: 800 }], { hideCookies, fullPage: true }, "j");
    const log = chrome.debugger._commands.map((c) => (c.method === "Runtime.evaluate" ? c.params.expression : c.method));
    const clears = log.flatMap((e, i) => (e.includes("[document.documentElement, body]") ? [i] : []));
    assert.equal(clears.length, hideCookies ? 2 : 0);
    if (!hideCookies) continue;
    assert.ok(clears[0] < log.findIndex((e) => e.includes("innerHeight,all=")), "runs before the floating-bar sweep");
    assert.ok(clears[1] < log.indexOf("Page.getLayoutMetrics"), "runs again before measuring");
  }
});

test("DNR rules are scoped to the requesting results tab (regression)", async () => {
  const chrome = makeChrome();
  chrome.cookies.getAll = async () => [{ name: "sid", value: "abc" }];
  bg(chrome);
  const [listener] = chrome.runtime.onMessage.listeners;
  const resp = await new Promise((res) => listener({ type: "vs-iframe-on", url: "https://app.example.com/x" }, { tab: { id: 42 } }, res));
  assert.equal(resp.ok, true);
  const rules = await chrome.declarativeNetRequest.getSessionRules();
  assert.equal(rules.length, 2);
  for (const r of rules) assert.deepEqual(r.condition.tabIds, [42]);
  assert.deepEqual(rules.find((r) => r.id === 9102).condition.requestDomains, ["app.example.com", "example.com"]);
});

test("DNR rules leave the port out of the domain, for sites such as localhost:3000 (regression)", async () => {
  const chrome = makeChrome();
  const ctx = bg(chrome);
  await ctx.eval("iframeRulesOn")("http://localhost:3000/page", 7);
  const rules = plain(await chrome.declarativeNetRequest.getSessionRules());
  assert.ok(rules.length > 0);
  for (const r of rules) assert.deepEqual(r.condition.requestDomains, ["localhost"]);
});

test("DNR rules are removed when the results tab is closed mid-capture (regression)", async () => {
  const chrome = makeChrome();
  bg(chrome);
  const [listener] = chrome.runtime.onMessage.listeners;
  await new Promise((res) => listener({ type: "vs-iframe-on", url: "https://example.com/" }, { tab: { id: 42 } }, res));
  assert.equal((await chrome.declarativeNetRequest.getSessionRules()).length, 1);
  chrome.tabs.onRemoved.fire(7);   // some unrelated tab
  await tick(10);
  assert.equal((await chrome.declarativeNetRequest.getSessionRules()).length, 1);
  chrome.tabs.onRemoved.fire(42);  // the results tab
  await tick(10);
  assert.equal((await chrome.declarativeNetRequest.getSessionRules()).length, 0);
});

test("parentDomain never widens to a public suffix", () => {
  const ctx = bg();
  const parentDomain = ctx.eval("parentDomain");
  assert.equal(parentDomain("app.example.com"), "example.com");
  assert.equal(parentDomain("example.com"), null);
  assert.equal(parentDomain("shop.co.uk"), null);
  assert.equal(parentDomain("a.shop.co.uk"), "shop.co.uk");
});

test("a screenshot policy is reported, not worked around; ordinary errors are not mistaken for one", async () => {
  const shots = { url: "https://example.com/", tabId: 9, viewports: [{ name: "A", width: 400, height: 800 }], options: {} };
  // From Chromium's debugger_api.cc.
  for (const message of ["Screenshot capture is restricted by policy.", "Screenshot capture is restricted on this target."]) {
    for (const tabId of [9, null]) { // refused on the user's tab, or only on the capture tab
      const chrome = makeChrome();
      chrome.debugger.attach = (_t, _v, cb) => { chrome.runtime.lastError = { message }; cb(); chrome.runtime.lastError = undefined; };
      const ctx = load("background.js", { chrome });
      await assert.rejects(ctx.eval("runCapture")({ ...shots, tabId }), /policy blocks screenshots/);
    }
  }
  const blocked = load("background.js").eval("self.tabbyshotPolicyBlocked");
  for (const m of ["Page.captureScreenshot: timed out", "Page.captureScreenshot: Unable to capture screenshot", "Cannot attach to this target.",
    "Cannot access a chrome-extension:// URL of different extension", "Host access is restricted by policy.", "", undefined]) assert.equal(blocked(m), false, m);
});

test("a policy that blocks some sites refuses the debugger everywhere, so the iframe engine is used", async () => {
  const chrome = makeChrome();
  chrome.debugger.attach = (_t, _v, cb) => { chrome.runtime.lastError = { message: "Host access is restricted by policy." }; cb(); chrome.runtime.lastError = undefined; };
  const r = await load("background.js", { chrome }).eval("runCapture")({ url: "https://example.com/", tabId: 9, viewports: [], options: {} });
  assert.equal(r.useIframe, true);
});
