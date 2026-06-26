"use strict";

importScripts("cookie-selectors.js"); // sets self.TABBYSHOT_COOKIE_HIDE

/*
 * Tabbyshot — background service worker (hybrid capture).
 *
 * Two engines, auto-selected per page:
 *   1. HIDDEN (preferred) — chrome.debugger in a background tab. Exact viewport
 *      emulation (true widths, device-scale, mobile), full page in one shot, no
 *      visible window. Used whenever the debugger can attach + emulate.
 *   2. WINDOW (fallback) — chrome.tabs.captureVisibleTab in a minimal popup window
 *      with window-resize + scroll-stitch. Used when another extension injects an
 *      iframe (LastPass, Grammarly, wallets, …) that blocks the debugger.
 *
 * runCapture tries the hidden engine first; if the debugger is blocked (detected on
 * the first emulation call), it transparently falls back to the window engine.
 */

const SETTLE_MS = 300;
const TILE_DELAY_MS = 600;   // between captureVisibleTab calls (~2/sec quota)
const MAX_DIM = 16384;
const PROTOCOL_VERSION = "1.3";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isBlock = (msg) => /different extension|Cannot access/i.test(msg || "");

function progress(done, total, label, tile, tiles) {
  chrome.runtime.sendMessage({ type: "vs-progress", done, total, label, tile, tiles }).catch(() => {});
}

// Per-host memory (this browser session) of sites where the debugger was blocked by an
// injected iframe — lets repeat captures skip the doomed hidden attempt and go straight
// to the window engine.
function hostOf(url) { try { return new URL(url).host; } catch { return ""; } }
async function isHostBlocked(url) {
  try { const { vsBlocked } = await chrome.storage.session.get("vsBlocked"); return !!(vsBlocked && vsBlocked[hostOf(url)]); }
  catch { return false; }
}
async function markHostBlocked(url) {
  try {
    const h = hostOf(url); if (!h) return;
    const { vsBlocked } = await chrome.storage.session.get("vsBlocked");
    const map = vsBlocked || {}; map[h] = 1;
    await chrome.storage.session.set({ vsBlocked: map });
  } catch { /* ignore */ }
}

/* ---------- iframe-engine support: strip framing headers + inject session cookie ---------- */
const DNR_HEADER_RULE = 9101, DNR_COOKIE_RULE = 9102;
async function iframeRulesOn(url) {
  const host = hostOf(url);
  const rules = [{
    id: DNR_HEADER_RULE, priority: 1,
    action: { type: "modifyHeaders", responseHeaders: [
      { header: "x-frame-options", operation: "remove" },
      { header: "frame-options", operation: "remove" },
      { header: "content-security-policy", operation: "remove" },
      { header: "content-security-policy-report-only", operation: "remove" },
    ] },
    condition: { urlFilter: `||${host}`, resourceTypes: ["sub_frame"] },
  }];
  // Re-inject the session cookie the browser withholds from a cross-site iframe so
  // logged-in pages render logged-in.
  try {
    const cookies = await chrome.cookies.getAll({ url });
    const cookieStr = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    if (cookieStr) {
      rules.push({
        id: DNR_COOKIE_RULE, priority: 1,
        action: { type: "modifyHeaders", requestHeaders: [{ header: "cookie", operation: "set", value: cookieStr }] },
        condition: { urlFilter: `||${host}`, resourceTypes: ["sub_frame", "xmlhttprequest", "script", "stylesheet", "image", "font", "media", "other"] },
      });
    }
  } catch (e) { /* no cookies / permission */ }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [DNR_HEADER_RULE, DNR_COOKIE_RULE], addRules: rules });
}
async function iframeRulesOff() {
  try { await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [DNR_HEADER_RULE, DNR_COOKIE_RULE] }); } catch (e) { /* ignore */ }
}

/* ---------- promisified chrome APIs ---------- */
function createWindow(props) {
  return new Promise((resolve, reject) => chrome.windows.create(props, (w) => {
    const e = chrome.runtime.lastError; if (e) reject(new Error(e.message)); else resolve(w);
  }));
}
function updateWindow(id, props) {
  return new Promise((resolve) => chrome.windows.update(id, props, () => { void chrome.runtime.lastError; resolve(); }));
}
function removeWindow(id) {
  return new Promise((resolve) => chrome.windows.remove(id, () => { void chrome.runtime.lastError; resolve(); }));
}
function getLastFocused() {
  return new Promise((resolve) => chrome.windows.getLastFocused({}, (w) => { void chrome.runtime.lastError; resolve(w || null); }));
}
function createTab(props) {
  return new Promise((resolve, reject) => chrome.tabs.create(props, (t) => {
    const e = chrome.runtime.lastError; if (e) reject(new Error(e.message)); else resolve(t);
  }));
}
function removeTab(id) {
  return new Promise((resolve) => chrome.tabs.remove(id, () => { void chrome.runtime.lastError; resolve(); }));
}
function captureVisible(windowId, opts, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const to = setTimeout(() => { if (!settled) { settled = true; reject(new Error("captureVisibleTab timed out")); } }, timeoutMs || 12000);
    chrome.tabs.captureVisibleTab(windowId, opts, (d) => {
      if (settled) return;
      settled = true; clearTimeout(to);
      const e = chrome.runtime.lastError; if (e) reject(new Error(e.message)); else resolve(d);
    });
  });
}
async function captureVisibleRetry(windowId, opts) {
  let lastErr;
  for (let i = 0; i < 6; i++) {
    try { return await captureVisible(windowId, opts); }
    catch (e) { lastErr = e; if (/MAX_CAPTURE|quota/i.test(e.message || "")) { await sleep(700); continue; } throw e; }
  }
  throw lastErr;
}
function exec(tabId, func, args) {
  return new Promise((resolve) => {
    try {
      chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] }, (res) => {
        void chrome.runtime.lastError; resolve(res && res[0] ? res[0].result : null);
      });
    } catch (e) { resolve(null); }
  });
}

/* ---------- debugger helpers ---------- */
function attach(target) {
  return new Promise((resolve, reject) => chrome.debugger.attach(target, PROTOCOL_VERSION, () => {
    const e = chrome.runtime.lastError; if (e) reject(new Error(e.message)); else resolve();
  }));
}
function detach(target) {
  return new Promise((resolve) => chrome.debugger.detach(target, () => { void chrome.runtime.lastError; resolve(); }));
}
function cmd(target, method, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const to = setTimeout(() => { if (!settled) { settled = true; reject(new Error(`${method}: timed out`)); } }, timeoutMs || 20000);
    chrome.debugger.sendCommand(target, method, params || {}, (res) => {
      if (settled) return;
      settled = true; clearTimeout(to);
      const e = chrome.runtime.lastError;
      if (e) reject(new Error(`${method}: ${e.message}`)); else resolve(res);
    });
  });
}

// Fast check on the LIVE tab: try to attach the debugger. If it's refused with the
// cross-extension error, the page has an injected extension iframe and the debugger
// can't be used here — go straight to the window engine (no banner shows, because the
// attach never succeeds). Returns true only when definitively blocked.
async function isDebuggerBlocked(tabId) {
  if (tabId == null) return false;
  try {
    await attach({ tabId });
  } catch (e) {
    return isBlock(e && e.message);
  }
  await detach({ tabId });
  return false;
}

// Walk a Page.getFrameTree result for a frame owned by ANOTHER extension.
function treeHasForeignExtension(node) {
  const ours = chrome.runtime.id;
  const walk = (n) => {
    if (!n) return false;
    const u = (n.frame && n.frame.url) || "";
    const m = u.match(/^chrome-extension:\/\/([a-p]{32})/i);
    if (m && m[1] !== ours) return true;
    return (n.childFrames || []).some(walk);
  };
  return walk(node);
}

/* ---------- load waiters ---------- */
function waitTabLoad(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(onUpd); resolve(); };
    const onUpd = (id, info) => { if (id === tabId && info.status === "complete") finish(); };
    chrome.tabs.get(tabId, (t) => {
      if (chrome.runtime.lastError || (t && t.status === "complete")) return finish();
      chrome.tabs.onUpdated.addListener(onUpd);
      setTimeout(finish, timeoutMs);
    });
  });
}
function waitDebuggerLoad(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      chrome.debugger.onEvent.removeListener(onEvt);
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve();
    };
    const onEvt = (src, method) => { if (src.tabId === tabId && (method === "Page.loadEventFired" || method === "Page.frameStoppedLoading")) finish(); };
    const onUpd = (id, info) => { if (id === tabId && info.status === "complete") finish(); };
    chrome.debugger.onEvent.addListener(onEvt);
    chrome.tabs.onUpdated.addListener(onUpd);
    // Guard against the load completing before listeners were attached.
    chrome.tabs.get(tabId, (t) => { if (!chrome.runtime.lastError && t && t.status === "complete") finish(); });
    setTimeout(finish, timeoutMs);
  });
}

/* ---------- in-page helpers (window engine) ---------- */
function pageMetrics() {
  const d = document.documentElement, b = document.body;
  return {
    innerWidth: window.innerWidth, innerHeight: window.innerHeight,
    outerWidth: window.outerWidth, outerHeight: window.outerHeight,
    screenW: screen.availWidth, screenH: screen.availHeight,
    scrollHeight: Math.max(d ? d.scrollHeight : 0, b ? b.scrollHeight : 0, d ? d.offsetHeight : 0),
    dpr: window.devicePixelRatio || 1,
  };
}
function scrollToY(y) { window.scrollTo(0, y); document.documentElement.style.scrollBehavior = "auto"; return { y: window.scrollY || window.pageYOffset || 0 }; }
function fireResize() { window.dispatchEvent(new Event("resize")); return window.innerWidth; }

// Scroll through the page (debugger engine) to trigger lazy content before a full shot.
const LAZY_SCROLL = `(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);const step=Math.max(window.innerHeight*0.9,200);for(let y=0;y<h;y+=step){window.scrollTo(0,y);await s(40);}window.scrollTo(0,0);await s(60);return true;})()`;

/* ---------- image helpers ---------- */
function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(",");
  const mime = (dataUrl.slice(0, comma).match(/data:([^;]+)/) || [])[1] || "image/png";
  const bin = atob(dataUrl.slice(comma + 1));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}
async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(bin);
}
function makeShot(vp, mime, base64, cssW, cssH, truncated) {
  return {
    vpName: vp.name, width: vp.width, height: vp.height,
    cssWidth: Math.round(cssW), cssHeight: Math.round(cssH),
    mobile: !!vp.mobile, scale: vp.scale || 1, mime, base64,
    truncated: !!truncated,
  };
}

// Detect an all-one-colour (blank/transparent) capture — background tabs can in rare
// cases fail to paint. Downscale to 64px so any real content shows as non-uniform.
async function looksBlank(base64, mime) {
  try {
    const bmp = await createImageBitmap(dataUrlToBlob(`data:${mime};base64,${base64}`));
    const w = Math.min(bmp.width, 64) || 1, h = Math.min(bmp.height, 64) || 1;
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d");
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const d = ctx.getImageData(0, 0, w, h).data;
    const r = d[0], g = d[1], b = d[2], a = d[3];
    for (let i = 4; i < d.length; i += 4) {
      if (d[i] !== r || d[i + 1] !== g || d[i + 2] !== b || d[i + 3] !== a) return false;
    }
    return true; // perfectly uniform → treat as blank
  } catch { return false; }
}

/* ===================================================================
 * ENGINE 1 — HIDDEN (chrome.debugger, background tab)
 * =================================================================== */
async function captureViewportDebugger(target, vp, options) {
  const isJpeg = options.imageFormat === "jpeg";
  const scale = vp.scale || 1;

  // The command Chromium blocks when a foreign-extension iframe is present (bounded
  // timeout because on a background tab it can hang rather than error):
  await cmd(target, "Emulation.setDeviceMetricsOverride", {
    width: vp.width, height: vp.height, deviceScaleFactor: scale, mobile: !!vp.mobile,
    screenWidth: vp.width, screenHeight: vp.height,
    screenOrientation: vp.mobile ? { angle: 0, type: "portraitPrimary" } : { angle: 0, type: "landscapePrimary" },
  }, 8000);
  await cmd(target, "Emulation.setTouchEmulationEnabled", { enabled: !!vp.mobile, maxTouchPoints: vp.mobile ? 5 : 1 }).catch(() => {});
  await sleep(SETTLE_MS);

  let clip, truncated = false;
  if (options.fullPage) {
    await cmd(target, "Runtime.evaluate", { expression: LAZY_SCROLL, awaitPromise: true }).catch(() => {});
    await sleep(SETTLE_MS);
    const m = await cmd(target, "Page.getLayoutMetrics", {});
    const size = m.cssContentSize || m.contentSize || { height: vp.height };
    const full = Math.max(Math.ceil(size.height), vp.height);
    const h = Math.min(full, MAX_DIM);
    truncated = full > MAX_DIM;
    clip = { x: 0, y: 0, width: vp.width, height: h, scale: 1 };
  } else {
    clip = { x: 0, y: 0, width: vp.width, height: vp.height, scale: 1 };
  }

  const params = { format: isJpeg ? "jpeg" : "png", captureBeyondViewport: true, fromSurface: true, clip };
  if (isJpeg) params.quality = Math.min(100, Math.max(1, options.quality || 85));
  const shot = await cmd(target, "Page.captureScreenshot", params);
  const mime = isJpeg ? "image/jpeg" : "image/png";
  return makeShot(vp, mime, shot.data, vp.width, clip.height, truncated);
}

// Returns shots, or throws an Error with `.fallback = true` if the debugger can't be
// used here (attach refused, or emulation blocked by an injected extension iframe).
async function captureHidden(url, viewports, options) {
  const tab = await createTab({ url: "about:blank", active: false });
  const target = { tabId: tab.id };
  let attached = false;
  try {
    try { await attach(target); attached = true; }
    catch (e) { const err = new Error("debugger attach refused"); err.fallback = true; throw err; }

    await cmd(target, "Page.enable").catch(() => {});
    await cmd(target, "Page.navigate", { url }, 15000);
    await waitDebuggerLoad(tab.id, 20000);
    await sleep(500);

    // Fast block detection: if another extension has injected a frame, bail to the
    // window engine immediately rather than waiting on the (hang-prone) emulation call.
    const tree = await cmd(target, "Page.getFrameTree", {}, 6000).catch(() => null);
    if (tree && treeHasForeignExtension(tree.frameTree)) {
      const err = new Error("injected extension iframe present");
      err.fallback = true;
      throw err;
    }

    // Hide cookie banners (defaults) + user selectors + bottom-anchored floating bars.
    const hideParts = [];
    if (options.hideCookies !== false && self.TABBYSHOT_COOKIE_HIDE) hideParts.push(self.TABBYSHOT_COOKIE_HIDE);
    const userSel = (options.hideSelectors || "").trim();
    if (userSel) hideParts.push(userSel);
    const hideSel = hideParts.join(", ");
    const floating = options.hideFloating !== false;
    if (hideSel || floating) {
      const cssJs = hideSel
        ? `var s=document.createElement('style');s.textContent=${JSON.stringify(hideSel + "{display:none!important}")};(document.head||document.documentElement).appendChild(s);`
        : "";
      const floatJs = floating
        ? "var vh=window.innerHeight,all=document.body?document.body.getElementsByTagName('*'):[];for(var i=0;i<all.length;i++){var el=all[i],p=getComputedStyle(el).position;if(p==='fixed'||p==='sticky'){var r=el.getBoundingClientRect();if(r.height&&r.top>vh*0.4)el.style.setProperty('display','none','important');}}"
        : "";
      await cmd(target, "Runtime.evaluate", { expression: `(()=>{try{${cssJs}${floatJs}}catch(e){}})()` }, 5000).catch(() => {});
    }

    const total = viewports.length;
    const shots = [];
    for (let i = 0; i < total; i++) {
      const vp = viewports[i];
      progress(i, total, vp.name);
      let shot;
      try {
        shot = await captureViewportDebugger(target, vp, options);
      } catch (e) {
        // A foreign-extension iframe blocks emulation — bail so we can fall back.
        if (isBlock(e && e.message)) { const err = new Error("debugger blocked by injected iframe"); err.fallback = true; throw err; }
        throw e;
      }
      // Guard against background tabs that didn't paint: if the first shot is blank,
      // abandon hidden mode and let the window engine handle the whole job.
      if (i === 0 && await looksBlank(shot.base64, shot.mime)) {
        const err = new Error("hidden capture returned a blank image");
        err.fallback = true;
        throw err;
      }
      shots.push(shot);
    }
    return shots;
  } finally {
    if (attached) { await cmd(target, "Emulation.clearDeviceMetricsOverride").catch(() => {}); await detach(target); }
    await removeTab(tab.id);
  }
}

/* ===================================================================
 * ENGINE 2 — WINDOW (captureVisibleTab + resize + scroll-stitch)
 * =================================================================== */
async function captureViewportWindow(winId, tabId, vp, options, sendP) {
  const isJpeg = options.imageFormat === "jpeg";
  const mime = isJpeg ? "image/jpeg" : "image/png";
  const quality = Math.min(100, Math.max(1, options.quality || 85));
  const capOpts = isJpeg ? { format: "jpeg", quality } : { format: "png" };

  const m = await exec(tabId, pageMetrics) || { innerWidth: vp.width, innerHeight: vp.height, scrollHeight: vp.height, dpr: 1 };
  const dpr = m.dpr || 1, vw = m.innerWidth, vh = m.innerHeight;

  if (!options.fullPage) {
    await sleep(TILE_DELAY_MS);
    const dataUrl = await captureVisibleRetry(winId, capOpts);
    return makeShot(vp, mime, dataUrl.slice(dataUrl.indexOf(",") + 1), vw, vh);
  }

  const fullH = Math.min(m.scrollHeight, Math.floor(MAX_DIM / dpr));
  const truncated = m.scrollHeight > Math.floor(MAX_DIM / dpr);
  const canvas = new OffscreenCanvas(Math.round(vw * dpr), Math.round(fullH * dpr));
  const ctx = canvas.getContext("2d");
  const tiles = Math.max(1, Math.ceil(fullH / vh));
  let y = 0, guard = 0;
  while (y < fullH && guard < 250) {
    guard++;
    const s = await exec(tabId, scrollToY, [y]);
    const actualY = s ? s.y : y;
    await sleep(TILE_DELAY_MS);
    const dataUrl = await captureVisibleRetry(winId, capOpts);
    const bmp = await createImageBitmap(dataUrlToBlob(dataUrl));
    try { ctx.drawImage(bmp, 0, Math.round(actualY * dpr)); } finally { bmp.close(); }
    if (sendP) sendP(Math.min(guard, tiles), tiles);
    if (actualY + vh >= fullH - 1) break;
    y += vh;
  }
  await exec(tabId, scrollToY, [0]);
  const outBlob = await canvas.convertToBlob(isJpeg ? { type: "image/jpeg", quality: quality / 100 } : { type: "image/png" });
  return makeShot(vp, mime, await blobToBase64(outBlob), vw, fullH, truncated);
}

// chrome.windows.update can't reliably resize a window on some platforms (notably
// macOS — it silently ignores width/height changes). Window *creation* sizes reliably,
// so we open a fresh window per viewport at the target width instead of resizing one.
// Each window is a real top-level navigation, so logged-in pages stay logged in.
async function captureOneWindow(url, vp, options, sendP, chromeW, focused) {
  const winH = options.fullPage ? 4000 : Math.round(vp.height) + 140;
  const win = await createWindow({
    url, type: "normal", focused, state: "normal",
    width: Math.round(vp.width) + chromeW, height: winH,
  });
  const tabId = win.tabs[0].id;
  try {
    await waitTabLoad(tabId, 25000);
    await sleep(600);
    const m = await exec(tabId, pageMetrics);
    let nextChromeW = chromeW;
    if (m && m.innerWidth) {
      nextChromeW = Math.max(0, (m.outerWidth || 0) - m.innerWidth) || chromeW;
      console.log(`[Tabbyshot] ${vp.name}: target ${vp.width}px -> inner ${m.innerWidth}px (screen ${m.screenW}) focused=${focused}`);
    }
    await exec(tabId, fireResize);
    // captureVisibleTab needs this window frontmost; some setups don't honour
    // focused:true at create, so force focus again right before capturing.
    await updateWindow(win.id, { focused: true, state: "normal" });
    await sleep(SETTLE_MS);
    const shot = await captureViewportWindow(win.id, tabId, vp, options, sendP);
    return { shot, chromeW: nextChromeW };
  } finally {
    await removeWindow(win.id);
  }
}

async function captureWindow(url, viewports, options) {
  const total = viewports.length;
  const prevWin = await getLastFocused();
  let chromeW = 8;   // horizontal window chrome, refined after the first window
  const shots = [];
  try {
    for (let i = 0; i < total; i++) {
      const vp = viewports[i];
      const sendP = (tile, tiles) => progress(i, total, vp.name, tile, tiles);
      progress(i, total, `Opening ${vp.name}…`);
      // The window must be active/focused — captureVisibleTab can't read a hidden
      // window (it hangs or fails "image readback failed").
      const res = await captureOneWindow(url, vp, options, sendP, chromeW, true);
      chromeW = res.chromeW;
      shots.push(res.shot);
    }
    return shots;
  } finally {
    if (prevWin && prevWin.id != null) await updateWindow(prevWin.id, { focused: true });
  }
}

/* ===================================================================
 * Orchestration — hidden debugger when possible, else iframe engine
 * (the iframe engine itself runs in the results page; here we just decide).
 * =================================================================== */
async function runCapture(req) {
  const { url, tabId, viewports, options } = req;
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error("This page can't be captured — only http/https pages are supported.");
  }

  // Probe the live tab: if the debugger is blocked by an injected iframe, remember it.
  if (await isDebuggerBlocked(tabId)) await markHostBlocked(url);

  // Hidden debugger engine first (exact emulation, no window) — unless known blocked.
  if (!(await isHostBlocked(url))) {
    try {
      const shots = await captureHidden(url, viewports, options);
      return { ok: true, shots, mode: "hidden" };
    } catch (e) {
      await markHostBlocked(url);
      if (!(e && e.fallback)) console.log("[Tabbyshot] hidden capture failed, using iframe engine:", e && e.message);
    }
  }

  // Blocked → the results page captures via an iframe (it has the DOM we need).
  return { ok: true, useIframe: true };
}

/* ---------- message entry point ---------- */
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "vs-capture") {
    runCapture(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true;
  }
  if (msg.type === "vs-iframe-on") {
    iframeRulesOn(msg.url).then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === "vs-iframe-off") {
    iframeRulesOff().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: true }));
    return true;
  }
});

chrome.debugger.onDetach.addListener(() => {});
