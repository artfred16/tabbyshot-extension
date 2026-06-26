"use strict";

/*
 * Tabbyshot — background service worker (no-debugger capture).
 *
 * Captures with chrome.tabs.captureVisibleTab + window resizing + scroll-and-stitch
 * (the GoFullPage technique). No chrome.debugger, so it works even when other
 * extensions (LastPass, Grammarly, wallets, …) inject iframes into the page — those
 * block the DevTools debugger but not captureVisibleTab.
 *
 * Trade-offs vs. debugger emulation:
 *  - Real viewport WIDTH is limited by the browser's minimum window width, so very
 *    small mobile widths are clamped (the actual captured width is recorded).
 *  - No device-scale (@2x/@3x) or mobile user-agent emulation; capture uses the
 *    display's own pixel ratio.
 */

const SETTLE_MS = 250;
const TILE_DELAY_MS = 600;   // between captureVisibleTab calls (~2/sec quota)
const MAX_DIM = 16384;       // canvas / screenshot pixel ceiling

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- promisified chrome APIs ---------- */
function createWindow(props) {
  return new Promise((resolve, reject) => {
    chrome.windows.create(props, (w) => {
      const e = chrome.runtime.lastError;
      if (e) reject(new Error(e.message)); else resolve(w);
    });
  });
}
function updateWindow(id, props) {
  return new Promise((resolve) => chrome.windows.update(id, props, () => { void chrome.runtime.lastError; resolve(); }));
}
function removeWindow(id) {
  return new Promise((resolve) => chrome.windows.remove(id, () => { void chrome.runtime.lastError; resolve(); }));
}
function captureVisible(windowId, opts) {
  return new Promise((resolve, reject) => {
    chrome.tabs.captureVisibleTab(windowId, opts, (dataUrl) => {
      const e = chrome.runtime.lastError;
      if (e) reject(new Error(e.message)); else resolve(dataUrl);
    });
  });
}
async function captureVisibleRetry(windowId, opts) {
  let lastErr;
  for (let i = 0; i < 6; i++) {
    try { return await captureVisible(windowId, opts); }
    catch (e) {
      lastErr = e;
      if (/MAX_CAPTURE|quota/i.test(e.message || "")) { await sleep(700); continue; }
      throw e;
    }
  }
  throw lastErr;
}
function exec(tabId, func, args) {
  return new Promise((resolve) => {
    try {
      chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] }, (res) => {
        void chrome.runtime.lastError;
        resolve(res && res[0] ? res[0].result : null);
      });
    } catch (e) { resolve(null); }
  });
}
function waitLoad(tabId, timeoutMs) {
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

/* ---------- in-page helpers (serialized into the tab) ---------- */
function pageMetrics() {
  const d = document.documentElement, b = document.body;
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    scrollHeight: Math.max(d ? d.scrollHeight : 0, b ? b.scrollHeight : 0, d ? d.offsetHeight : 0),
    dpr: window.devicePixelRatio || 1,
  };
}
function scrollToY(y) {
  window.scrollTo(0, y);
  document.documentElement.style.scrollBehavior = "auto";
  return { y: window.scrollY || window.pageYOffset || 0 };
}

/* ---------- image helpers (service worker) ---------- */
function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(",");
  const head = dataUrl.slice(0, comma);
  const mime = (head.match(/data:([^;]+)/) || [])[1] || "image/png";
  const bin = atob(dataUrl.slice(comma + 1));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}
async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
  return btoa(bin);
}

/* ---------- capture ---------- */
// Resize the window so the page's inner width matches the target as closely as the
// browser allows (accounting for window chrome).
async function fitWindow(winId, tabId, targetW, targetH) {
  await updateWindow(winId, { state: "normal", focused: true, width: Math.max(300, Math.round(targetW) + 16), height: Math.round(targetH) + 140 });
  await sleep(160);
  const m = await exec(tabId, pageMetrics);
  if (m && m.outerWidth && m.innerWidth) {
    const dW = m.outerWidth - m.innerWidth;
    const dH = m.outerHeight - m.innerHeight;
    await updateWindow(winId, { width: Math.round(targetW + dW), height: Math.round(targetH + dH) });
    await sleep(160);
  }
}

function makeShot(vp, mime, base64, cssW, cssH) {
  return {
    vpName: vp.name, width: vp.width, height: vp.height,
    cssWidth: Math.round(cssW), cssHeight: Math.round(cssH),
    mobile: !!vp.mobile, scale: vp.scale || 1, mime, base64,
  };
}

async function captureViewport(winId, tabId, vp, options, progress) {
  const isJpeg = options.imageFormat === "jpeg";
  const mime = isJpeg ? "image/jpeg" : "image/png";
  const quality = Math.min(100, Math.max(1, options.quality || 85));
  const capOpts = isJpeg ? { format: "jpeg", quality } : { format: "png" };

  const m = await exec(tabId, pageMetrics) || { innerWidth: vp.width, innerHeight: vp.height, scrollHeight: vp.height, dpr: 1 };
  const dpr = m.dpr || 1;
  const vw = m.innerWidth, vh = m.innerHeight;

  if (!options.fullPage) {
    await sleep(TILE_DELAY_MS);
    const dataUrl = await captureVisibleRetry(winId, capOpts);
    return makeShot(vp, mime, dataUrl.slice(dataUrl.indexOf(",") + 1), vw, vh);
  }

  // Full page: scroll through, capture each tile, stitch on an OffscreenCanvas.
  const fullH = Math.min(m.scrollHeight, Math.floor(MAX_DIM / dpr));
  const canvas = new OffscreenCanvas(Math.round(vw * dpr), Math.round(fullH * dpr));
  const ctx = canvas.getContext("2d");
  let y = 0, guard = 0;
  const tiles = Math.max(1, Math.ceil(fullH / vh));
  while (y < fullH && guard < 250) {
    guard++;
    const s = await exec(tabId, scrollToY, [y]);
    const actualY = s ? s.y : y;
    await sleep(TILE_DELAY_MS);
    const dataUrl = await captureVisibleRetry(winId, capOpts);
    const bmp = await createImageBitmap(dataUrlToBlob(dataUrl));
    ctx.drawImage(bmp, 0, Math.round(actualY * dpr));
    bmp.close();
    if (progress) progress(Math.min(guard, tiles), tiles);
    if (actualY + vh >= fullH - 1) break;
    y += vh;
  }
  await exec(tabId, scrollToY, [0]);

  const outBlob = await canvas.convertToBlob(isJpeg ? { type: "image/jpeg", quality: quality / 100 } : { type: "image/png" });
  const base64 = await blobToBase64(outBlob);
  return makeShot(vp, mime, base64, vw, fullH);
}

/* ---------- orchestration ---------- */
async function runCapture(req) {
  const { url, viewports, options } = req;
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error("This page can't be captured — only http/https pages are supported.");
  }
  const total = viewports.length;
  const first = viewports[0];
  let win = null;
  try {
    chrome.runtime.sendMessage({ type: "vs-progress", done: 0, total, label: "Opening capture window…" }).catch(() => {});
    win = await createWindow({
      url, type: "normal", focused: true,
      width: Math.round(first.width) + 16, height: Math.round(first.height) + 140,
    });
    const tabId = win.tabs[0].id;
    await waitLoad(tabId, 25000);
    await sleep(600);

    const shots = [];
    for (let i = 0; i < total; i++) {
      const vp = viewports[i];
      const sendP = (tile, tiles) =>
        chrome.runtime.sendMessage({ type: "vs-progress", done: i, total, label: vp.name, tile, tiles }).catch(() => {});
      sendP(1, 1);
      // For full page, make the window as tall as the screen allows so each tile
      // captures more and we need far fewer scroll-and-stitch passes.
      const capHeight = options.fullPage ? 4000 : vp.height;
      await fitWindow(win.id, tabId, vp.width, capHeight);
      await sleep(SETTLE_MS);
      shots.push(await captureViewport(win.id, tabId, vp, options, sendP));
    }
    return { ok: true, shots };
  } catch (e) {
    throw new Error(
      "Couldn't capture this page. " + (e && e.message ? e.message : String(e)) +
      "\n\nTry reloading the page, or test on https://example.com."
    );
  } finally {
    if (win && win.id != null) await removeWindow(win.id);
  }
}

/* ---------- message entry point ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "vs-capture") return;
  runCapture(msg)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
  return true; // async response
});
