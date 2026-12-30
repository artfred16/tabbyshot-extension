"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, makeChrome, tick } = require("./harness");

const FILES = ["cookie-selectors.js", "page-wait.js", "results.js"];

function results({ job, onSend } = {}) {
  const chrome = makeChrome();
  if (job) chrome.storage.local._store["vs-job-j1"] = job;
  if (onSend) chrome._onSend = onSend;
  const ctx = load(FILES, { chrome, dom: true, extras: { location: { search: job ? "?job=j1" : "" } } });
  return { ctx, chrome };
}

function allNodes(el, out = []) {
  out.push(el);
  for (const c of el.children || []) if (typeof c === "object") allNodes(c, out);
  return out;
}

test("renderResults never puts the (user-defined) viewport name into innerHTML (regression)", async () => {
  const { ctx } = results();
  await tick(5);
  const evil = '<img src=x onerror="alert(1)">';
  ctx.eval("state").shots = [{ id: "1", vpName: evil, width: 375, height: 667, cssWidth: 375, mime: "image/png", base64: "AA", include: true, filename: "x", truncated: true, colorScheme: "dark" }];
  ctx.eval("renderResults")();
  const list = ctx.document.querySelector("#preview-list");
  const nodes = allNodes(list);
  for (const n of nodes) for (const h of n._innerHTMLLog || []) assert.ok(!h.includes("<img"), `markup injected: ${h}`);
  const b = nodes.find((n) => n.tagName === "B");
  assert.equal(b.textContent, evil);
  const tags = nodes.filter((n) => n.className === "tag").map((n) => n.textContent);
  assert.deepEqual(tags, ["truncated", "dark"]);
});

test("a shot says how many pictures were left out", async () => {
  const { ctx } = results();
  await tick(5);
  const shot = { vpName: "A", width: 400, height: 800, cssWidth: 400, mime: "image/png", base64: "AA", include: true, filename: "x" };
  ctx.eval("state").shots = [{ ...shot, missing: 0 }, { ...shot, missing: 1 }, { ...shot, missing: 3 }];
  ctx.eval("renderResults")();
  const notes = allNodes(ctx.document.querySelector("#preview-list")).filter((n) => n.className === "shot-note").map((n) => n.textContent);
  assert.deepEqual(notes, ["1 picture was left out. It did not finish loading.", "3 pictures were left out. They did not finish loading."]);
});

test("defaultFilename adds the forced color scheme as a suffix", () => {
  const { ctx } = results();
  const f = ctx.eval("defaultFilename");
  assert.equal(f({ vpName: "Mobile — iPhone SE", width: 375, height: 667 }), "Mobile-iPhone-SE_375x667");
  assert.equal(f({ vpName: "Laptop", width: 1366, height: 768, colorScheme: "dark" }), "Laptop_1366x768_dark");
  assert.equal(f({ vpName: "Laptop", width: 1366, height: 768, colorScheme: "light" }), "Laptop_1366x768_light");
  assert.equal(f({ vpName: "Laptop", width: 1366, height: 768, colorScheme: null }), "Laptop_1366x768");
});

test("progress from another job's capture is ignored; jobId is sent with vs-capture (regression)", async () => {
  let release;
  const pending = new Promise((r) => { release = r; });
  const job = { tabId: 9, url: "https://example.com/", viewports: [], options: { format: "zip" }, ts: Date.now() };
  const { ctx, chrome } = results({ job, onSend: (m) => (m.type === "vs-capture" ? pending : undefined) });
  await tick(10);
  const capMsg = chrome.runtime._sent.find((m) => m.type === "vs-capture");
  assert.equal(capMsg.jobId, "j1");
  const status = ctx.document.querySelector("#capture-status");
  const before = status.textContent;
  chrome.runtime.onMessage.fire({ type: "vs-progress", jobId: "other", done: 0, total: 2, label: "OTHER" });
  assert.equal(status.textContent, before);
  chrome.runtime.onMessage.fire({ type: "vs-progress", jobId: "j1", done: 0, total: 2, label: "Laptop" });
  assert.match(status.textContent, /Laptop/);
  release({ ok: true, shots: [] });
  await tick(10);
});

test("captureIframeShot stops once the capture is aborted (regression: loop ran on after timeout)", async () => {
  const { ctx } = results();
  await tick(5);
  ctx.eval("captureAborted = true");
  const vp = { name: "A", width: 400, height: 800 };
  await assert.rejects(ctx.eval("captureIframeShot")(1, 2, vp, { fullPage: true }, 1, 1, 700), /cancelled/);
});

test("iframe engine sets color-scheme on the frame for a forced scheme and resets it after", async () => {
  const job = { tabId: 9, url: "https://example.com/", viewports: [{ name: "A", width: 400, height: 800 }], options: { colorScheme: "dark" } };
  const { ctx } = results();
  await tick(5);
  // No frame is ever found → the engine throws, but only after the frame was set up.
  await assert.rejects(ctx.eval("captureViaIframe")(job), /Couldn't access the page/);
  const frame = ctx.document.querySelector("#capture-frame");
  const log = frame._styleLog.filter(([k]) => k === "colorScheme").map(([, v]) => v);
  assert.deepEqual(log, ["dark", ""]);
});

// Runs the iframe engine against a pretend window and page, and returns the canvas rows that
// were never drawn, the rows showing the wrong part of the page, and the shot itself.
// `win` ({ w, h, dpr }) can be changed by onShot(n, win), called before the nth screenshot;
// `seen` is what the browser puts in the picture when that lags behind or is wrong.
async function captureStrips({ pageH, win, vpWidth = 400, scrollHeight = Math.round(pageH), onShot = () => {} }) {
  const { ctx, chrome } = results();
  await tick(5);
  const doc = ctx.document, stage = doc.querySelector("#capture-stage"), frame = doc.querySelector("#capture-frame");
  const live = (obj, key, get) => Object.defineProperty(obj, key, { get, configurable: true });
  live(stage, "clientWidth", () => win.w); live(stage, "clientHeight", () => win.h);
  live(ctx.window, "innerWidth", () => win.w); live(ctx.window, "innerHeight", () => win.h);
  live(ctx.window, "devicePixelRatio", () => win.dpr);

  let scrollY = 0, taken = 0, shown = null;
  chrome.webNavigation.getAllFrames = async () => [{ frameId: 3, parentFrameId: 0, url: "https://example.com/" }];
  chrome.scripting.executeScript = async ({ func, args = [] }) => {
    if (/\biw:/.test(String(func))) return [{ result: { sh: scrollHeight, iw: vpWidth } }];
    if (args.length === 1 && typeof args[0] === "number" && /scrollTo/.test(String(func))) {
      scrollY = Math.max(0, Math.min(args[0], pageH - parseFloat(frame.style.height)));
      return [{ result: scrollY }];
    }
    return [{ result: null }];
  };
  chrome.tabs.captureVisibleTab = (...args) => {
    const seen = onShot(++taken, win) || win;
    const scale = Number(/scale\((.*)\)/.exec(frame.style.transform)[1]);
    shown = { width: Math.round(seen.w * seen.dpr), height: Math.round(seen.h * seen.dpr), dpr: seen.dpr, scale, scrollY, top: parseFloat(frame.style.top) || 64, close() {} };
    args.at(-1)("data:image/png;base64,AAAA");
  };
  ctx.fetch = async () => ({ blob: async () => ({}) });
  ctx.createImageBitmap = async () => shown;
  ctx.FileReader = class { readAsDataURL() { this.result = "data:image/png;base64,AAAA"; this.onload(); } };

  const canvases = [], make = doc.createElement;
  doc.createElement = (tag) => {
    const el = make(tag);
    if (tag !== "canvas") return el;
    canvases.push(el);
    el.rows = []; // page position (CSS px) drawn on each row
    el.getContext = () => ({ drawImage(src, ...a) {
      if (src.rows) { el.rows = src.rows.slice(0, el.height); return; }
      const [, sy, , sh, , dy, , dh] = a;
      for (let i = 0; i < dh; i++) {
        const from = sy + (i + 0.5) * (sh / dh);
        if (from < src.height) el.rows[dy + i] = src.scrollY + (from / src.dpr - src.top) / src.scale;
      }
    } });
    return el;
  };
  const start = { ...win };
  const job = { url: "https://example.com/", viewports: [{ name: "A", width: vpWidth, height: 800 }], options: { fullPage: true } };
  const { shots: [shot], failed } = await ctx.eval("captureViaIframe")(job);
  assert.deepEqual([...failed], []);
  const canvas = canvases.at(-1), px = Math.min(1, start.w / vpWidth) * start.dpr;
  const empty = [], wrong = [];
  for (let y = 0; y < canvas.height; y++) {
    if (canvas.rows[y] === undefined) empty.push(y);
    else if (Math.abs(canvas.rows[y] * px - (y + 0.5)) > 1.01) wrong.push(y);
  }
  return { shot, canvas, empty, wrong, taken };
}

for (const vpWidth of [400, 1920]) {
  for (const dpr of [1, 2]) {
    test(`iframe slices cover the page when the window gets shorter mid-capture, ${vpWidth}px @${dpr}x (regression: black strips)`, async () => {
      const win = { w: 1100, h: 673, dpr };
      // The "started debugging this browser" bar takes 56px, and goes again.
      const r = await captureStrips({ pageH: 4137, win, vpWidth, onShot: (n) => { win.h = n >= 2 && n <= 5 ? 617 : 673; } });
      assert.deepEqual(r.empty, []);
      assert.deepEqual(r.wrong, []);
      assert.equal(r.shot.cssHeight, 4137);
    });
  }
}

test("iframe slices reach the end of the page when the window stays shorter (regression)", async () => {
  const win = { w: 1100, h: 673, dpr: 2 };
  const r = await captureStrips({ pageH: 4137, win, onShot: (n) => { if (n >= 3) win.h = 500; } });
  assert.deepEqual([r.empty, r.wrong, r.shot.cssHeight], [[], [], 4137]);
});

test("a slice is taken again when the picture is smaller than the window said", async () => {
  const win = { w: 1100, h: 673, dpr: 1 };
  const steady = await captureStrips({ pageH: 2000, win });
  const r = await captureStrips({ pageH: 2000, win, onShot: (n) => (n === 2 ? { w: 1100, h: 400, dpr: 1 } : null) });
  assert.deepEqual([r.empty, r.wrong], [[], []]);
  assert.equal(r.taken, steady.taken + 1);
});

test("no hairline between slices at fractional display scales and zoom (regression)", async () => {
  for (const dpr of [0.9, 1.1, 1.25, 1.5, 1.75]) {
    for (const vpWidth of [400, 1920]) {
      const r = await captureStrips({ pageH: 6000, win: { w: 1101, h: 675, dpr }, vpWidth });
      assert.deepEqual([r.empty, r.wrong], [[], []], `dpr ${dpr}, ${vpWidth}px`);
    }
  }
});

test("rows below the real end of the page are cut off, not left empty (regression: GOV.UK's last row)", async () => {
  const r = await captureStrips({ pageH: 7466.4, scrollHeight: 7467, win: { w: 1100, h: 673, dpr: 1 } });
  assert.deepEqual([r.empty, r.canvas.height, r.shot.cssHeight], [[], 7466, 7466]);
});

test("a browser that never returns the whole window gives a clear error, not a striped image", async () => {
  // What device-scale emulation does: devicePixelRatio says 2, the picture is made at 1x.
  await assert.rejects(captureStrips({ pageH: 3000, win: { w: 1280, h: 720, dpr: 2 }, onShot: () => ({ w: 1280, h: 720, dpr: 1 }) }), /complete picture/);
});

/* ---------- pages that refuse, and policies ---------- */
const VPS = [{ name: "A", width: 400, height: 800 }, { name: "B", width: 500, height: 800 }, { name: "C", width: 600, height: 800 }];
// `script(load)` stands in for the browser running a script in the frame of the nth page load.
async function engine({ script = () => {}, capture }) {
  const { ctx, chrome } = results();
  await tick(5);
  let loads = 0;
  const frame = ctx.document.querySelector("#capture-frame");
  Object.defineProperty(frame, "src", { set: (u) => { if (u !== "about:blank") loads++; } });
  chrome.webNavigation.getAllFrames = async () => [{ frameId: 3, parentFrameId: 0, url: "https://example.com/" }];
  chrome.scripting.executeScript = async () => { script(loads); return [{ result: null }]; };
  ctx.createImageBitmap = async () => ({ close() {} });
  ctx.fetch = async () => ({ blob: async () => ({}) });
  if (capture) chrome.tabs.captureVisibleTab = (...a) => {
    chrome.runtime.lastError = { message: capture }; a.at(-1)(); chrome.runtime.lastError = undefined;
  };
  else ctx.eval("captureIframeShot = async (t, f, vp) => makeShot(vp, 'image/png', 'AA', vp.width, vp.height)");
  return { ctx, run: () => ctx.eval("captureViaIframe")({ url: "https://example.com/", viewports: VPS, options: {} }) };
}
const refuse = () => { throw new Error("Frame with ID 3 is showing error page"); };

test("a size whose page is refused is reported, and the other sizes are kept (regression: grey sad page saved as a shot)", async () => {
  const { ctx, run } = await engine({ script: (n) => { if (n === 2) refuse(); } });
  const r = await run();
  assert.deepEqual([...r.shots.map((s) => s.vpName)], ["A", "C"]);
  assert.deepEqual([...r.failed.map((f) => f.vpName)], ["B"]);
  assert.match(r.failed[0].error, /refuse to be shown/);
  Object.assign(ctx.eval("state"), { shots: [], failed: [{ ...r.failed[0], vpName: "<img src=x>" }] });
  ctx.eval("renderResults")();
  const nodes = allNodes(ctx.document.querySelector("#preview-list"));
  assert.ok(nodes.some((n) => n.className === "shot-error" && /Not captured/.test(n.textContent)));
  for (const n of nodes) for (const h of n._innerHTMLLog || []) assert.ok(!h.includes("<img"));
  assert.match(ctx.document.querySelector("#results-title").textContent, /1 failed/);
});

test("when every size is refused the capture ends with the reason", async () => {
  await assert.rejects((await engine({ script: refuse })).run(), /refuse to be shown/);
  await assert.rejects((await engine({ script: () => { throw new Error("This page cannot be scripted due to an ExtensionsSettings policy."); } })).run(), /work or school/);
});

test("a page that can't be scripted for a moment is not reported as refused", async () => {
  let calls = 0;
  const { run } = await engine({ script: () => { if (++calls <= 2) throw new Error("The frame was removed."); } });
  const r = await run();
  assert.deepEqual([r.shots.length, r.failed.length], [3, 0]);
});

test("captureVisibleTab blocked by a policy is explained plainly", async () => {
  for (const capture of ["Taking screenshots has been disabled", "Administrator policy disables screen capture when confidential content is visible"]) {
    await assert.rejects((await engine({ capture })).run(), /policy blocks screenshots/, capture);
  }
});
