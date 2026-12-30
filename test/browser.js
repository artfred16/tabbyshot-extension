"use strict";
/*
 * Runs the unpacked extension in an installed Chrome, headless, with a throwaway profile.
 * No dependencies: it speaks the DevTools protocol over a pipe, the only way that branded
 * Chrome still lets a script load an unpacked extension.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { ROOT } = require("./harness");

// Set CHROME=/path/to/chrome to choose one.
const CHROME = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
].find((p) => p && fs.existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Another extension that puts its own iframe in every page, the way LastPass and Grammarly
// do. That blocks the debugger, so Tabbyshot has to use the fallback capture.
function makeBlocker(dir) {
  fs.mkdirSync(dir);
  const put = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  put("manifest.json", JSON.stringify({
    manifest_version: 3, name: "Stand-in", version: "1",
    content_scripts: [{ matches: ["<all_urls>"], js: ["add.js"], run_at: "document_end" }],
    web_accessible_resources: [{ resources: ["frame.html"], matches: ["<all_urls>"] }],
  }));
  put("frame.html", "<!DOCTYPE html>");
  put("add.js", `const f = document.createElement("iframe"); f.src = chrome.runtime.getURL("frame.html");
    f.style.cssText = "position:absolute;width:1px;height:1px;border:0;opacity:0"; document.documentElement.append(f);`);
}

async function startBrowser({ fallback = false, dark = false, root = ROOT } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tabbyshot-test-"));
  if (!dark) { // Otherwise it follows the computer, which can turn dark in the evening.
    fs.mkdirSync(path.join(tmp, "profile", "Default"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "profile", "Default", "Preferences"), JSON.stringify({ browser: { theme: { color_scheme: 1, color_scheme2: 1 } } }));
  }
  const proc = spawn(CHROME, [
    "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--window-size=1200,800", ...(dark ? ["--force-dark-mode"] : []),
    "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", `--user-data-dir=${path.join(tmp, "profile")}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const gone = new Promise((r) => proc.once("exit", r));
  const [, , , toChrome, fromChrome] = proc.stdio;
  toChrome.on("error", () => {});

  let id = 0, buf = [];
  const waiting = new Map();
  fromChrome.on("data", (chunk) => {
    let end;
    while ((end = chunk.indexOf(0)) >= 0) {
      buf.push(chunk.subarray(0, end));
      const m = JSON.parse(Buffer.concat(buf).toString("utf8"));
      buf = []; chunk = chunk.subarray(end + 1);
      const w = waiting.get(m.id);
      if (!w) continue;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result);
    }
    buf.push(chunk);
  });
  gone.then(() => { for (const w of waiting.values()) w.reject(new Error("Chrome closed")); });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    toChrome.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });

  const open = async (url) => {
    const { targetId } = await send("Target.createTarget", { url });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const page = {
      // Runs a function in the page and returns what it returns.
      run: async (fn, ...args) => {
        const r = await send("Runtime.evaluate", { expression: `(${fn})(${args.map((a) => JSON.stringify(a)).join(",")})`, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      },
      send: (method, params) => send(method, params, sessionId),
      close: () => send("Target.closeTarget", { targetId }),
    };
    // Not until it is loaded: some test pages never are.
    for (let i = 0; i < 100 && (await page.run(() => location.href).catch(() => "")) === "about:blank"; i++) await sleep(50);
    return page;
  };
  const close = async () => {
    await Promise.race([send("Browser.close").catch(() => {}), sleep(3000)]);
    if (await Promise.race([gone.then(() => false), sleep(5000).then(() => true)])) { proc.kill("SIGKILL"); await gone; }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    if (fallback) {
      makeBlocker(path.join(tmp, "stand-in"));
      await send("Extensions.loadUnpacked", { path: path.join(tmp, "stand-in") });
    }
    const { id: ext } = await send("Extensions.loadUnpacked", { path: root });

    // Captures a page the way the popup does: opens it, stores a job, opens the results tab.
    // Returns that tab with the finished capture still in it (its `state`).
    const capture = async (url, viewports, options = {}, timeoutMs = 240000) => {
      const page = await open(url);
      const about = await open(`chrome-extension://${ext}/about.html`);
      let ready = false;
      for (let i = 0; i < 100 && !ready; i++) { ready = await about.run(() => !!globalThis.chrome?.storage).catch(() => false); if (!ready) await sleep(100); }
      const started = await about.run(async (url, viewports, options) => {
        const tab = (await chrome.tabs.query({})).find((t) => (t.pendingUrl || t.url || "").startsWith(url));
        await chrome.storage.local.set({ "vs-job-t": { tabId: tab.id, url, viewports, options, ts: Date.now() } });
        return Date.now();
      }, url, viewports, options);
      const results = await open(`chrome-extension://${ext}/results.html?job=t`);
      while (Date.now() - started < timeoutMs) {
        await sleep(200);
        const now = await results.run(() => ({
          done: !document.querySelector("#results").hidden,
          error: document.querySelector("#error-state").hidden ? "" : document.querySelector("#error-text").textContent,
        })).catch(() => ({}));
        if (now.error) throw new Error(now.error);
        if (now.done) {
          await about.close(); await page.close();
          return Object.assign(results, { ms: Date.now() - started });
        }
      }
      throw new Error("the capture did not finish");
    };
    return { capture, open, close };
  } catch (e) { await close(); throw e; }
}

module.exports = { CHROME, startBrowser };
