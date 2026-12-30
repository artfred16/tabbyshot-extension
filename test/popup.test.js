"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, makeChrome, tick } = require("./harness");

async function popup(tab) {
  const chrome = makeChrome();
  chrome.tabs.query = async () => (tab ? [tab] : []);
  const ctx = load(["viewports.js", "popup.js"], { chrome, dom: true });
  await tick(20);
  return { ctx, chrome };
}

test("isCapturableUrl: only http(s), never restricted pages (regression)", async () => {
  const { ctx } = await popup();
  const ok = ctx.eval("isCapturableUrl");
  assert.equal(ok("https://example.com/"), true);
  assert.equal(ok("http://localhost:8080/a"), true);
  for (const u of ["file:///Users/x/a.html", "data:text/html,hi", "blob:https://x/1", "ftp://x", "chrome://settings",
    "https://chromewebstore.google.com/detail/x", "chrome-extension://abc/popup.html", "", undefined]) {
    assert.equal(ok(u), false, u);
  }
});

test("capture button is disabled on a file:// tab (regression)", async () => {
  const { ctx } = await popup({ id: 3, url: "file:///tmp/a.html", title: "a" });
  assert.equal(ctx.document.querySelector("#capture").disabled, true);
});

const radios = (ctx) => ctx.document.querySelectorAll('input[name="colorscheme"]');
const checked = (ctx) => radios(ctx).filter((r) => r.checked).map((r) => r.value);

test("color scheme defaults to auto and the choice is passed through in the job", async () => {
  const { ctx, chrome } = await popup({ id: 3, url: "https://example.com/", title: "Example" });
  assert.equal(ctx.eval("DEFAULT_OPTIONS").colorScheme, "auto");
  assert.deepEqual(checked(ctx), ["auto"]);
  const dark = radios(ctx).find((r) => r.value === "dark");
  dark.checked = true;
  dark.dispatch("change");
  await tick(5);
  assert.equal(chrome.storage.local._store.options.colorScheme, "dark");
  await ctx.eval("startCapture")();
  const jobKey = Object.keys(chrome.storage.local._store).find((k) => k.startsWith("vs-job-"));
  assert.ok(jobKey);
  assert.equal(chrome.storage.local._store[jobKey].options.colorScheme, "dark");
  assert.equal(ctx._closed, true);
});

test("color scheme persists across popup opens; junk values fall back to auto", async () => {
  for (const [stored, want] of [["light", "light"], ["dark", "dark"], ["purple", "auto"]]) {
    const chrome = makeChrome();
    await chrome.storage.local.set({ options: { colorScheme: stored } });
    chrome.tabs.query = async () => [{ id: 1, url: "https://example.com/" }];
    const ctx = load(["viewports.js", "popup.js"], { chrome, dom: true });
    await tick(20);
    assert.deepEqual(checked(ctx), [want], stored);
  }
});
