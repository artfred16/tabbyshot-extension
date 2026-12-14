"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, makeChrome, tick } = require("./harness");

const FILES = ["cookie-selectors.js", "results.js"];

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
  await assert.rejects(ctx.eval("captureIframeShot")(1, 2, vp, { fullPage: true }, 1, 1, 700, 0, 64), /cancelled/);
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
