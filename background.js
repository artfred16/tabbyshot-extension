"use strict";

importScripts("cookie-selectors.js", "page-wait.js"); // self.tabbyshot…, shared with results.js

/*
 * Tabbyshot — background service worker.
 *
 * Decides the capture engine per page and runs the hidden one:
 *   1. HIDDEN (preferred) — chrome.debugger in a background tab. Exact viewport
 *      emulation (true widths, device-scale, mobile), full page in one shot, no
 *      visible window. Used whenever the debugger can attach + emulate.
 *   2. IFRAME (fallback) — when another extension injects an iframe (LastPass,
 *      Grammarly, wallets, …) that blocks the debugger, runCapture returns
 *      { useIframe: true } and the RESULTS PAGE captures via an in-page iframe
 *      (it has the DOM + captureVisibleTab we need). This worker only sets up the
 *      declarativeNetRequest rules (header strip + cookie injection) for it.
 */

const SETTLE_MS = 300;
const MAX_DIM = 16384;
const PROTOCOL_VERSION = "1.3";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// "Host access is restricted by policy": the admin blocked some sites for extensions. That
// refuses the debugger on every site, but the iframe engine still works on the allowed ones.
const isBlock = (msg) => /different extension|Cannot access|host access is restricted/i.test(msg || "");

// jobId lets each results tab ignore progress from another tab's concurrent capture.
function progress(jobId, done, total, label, tile, tiles) {
  chrome.runtime.sendMessage({ type: "vs-progress", jobId, done, total, label, tile, tiles }).catch(() => {});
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

/* ---------- iframe-engine support: strip framing headers + inject session cookies ---------- */
const DNR_HEADER_RULE = 9101, DNR_COOKIE_RULE = 9102;

// A small public-suffix guard so we never inject cookies across an entire shared suffix
// (e.g. all of *.co.uk). Extend as needed; correctness degrades gracefully (we just stay
// scoped to the page host).
const PUBLIC_SUFFIXES = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "co.jp", "com.au", "net.au", "org.au", "co.nz",
  "com.br", "co.in", "co.za", "com.mx", "com.sg", "com.hk", "com.tr", "co.kr",
]);
// The page host's parent, when it's safe to use (covers a sibling API host like
// app.example.com → api.example.com). null for 2-label hosts or public suffixes.
function parentDomain(host) {
  const parts = (host || "").split(".");
  if (parts.length < 3) return null;
  const parent = parts.slice(1).join(".");
  if (parent.split(".").length < 2 || PUBLIC_SUFFIXES.has(parent)) return null;
  return parent;
}
// The domain family whose cookies we re-inject for a capture: the page host (covers its
// subdomains) plus its safe parent (covers same-company API hosts) — no per-site config.
function cookieDomainsFor(host) {
  const out = host ? [host] : [];
  const p = parentDomain(host);
  if (p) out.push(p);
  return out;
}

// The rules are scoped to the results tab running the capture (tabIds), so the stripped
// framing headers and the re-injected cookie never apply to the user's other browsing.
async function iframeRulesOn(url, tabId) {
  // Without the port: requestDomains and the cookie lookup only know domains.
  const host = hostOf(url).replace(/:\d+$/, "");
  if (!host || tabId == null) { await iframeRulesOff(); return; }
  const domains = cookieDomainsFor(host);
  const tabIds = [tabId];
  const rules = [{
    id: DNR_HEADER_RULE, priority: 1,
    action: { type: "modifyHeaders", responseHeaders: [
      { header: "x-frame-options", operation: "remove" },
      { header: "frame-options", operation: "remove" },
      { header: "content-security-policy", operation: "remove" },
      { header: "content-security-policy-report-only", operation: "remove" },
    ] },
    condition: { requestDomains: [host], tabIds, resourceTypes: ["sub_frame"] },
  }];
  // Re-inject the user's session cookies the browser withholds from a cross-site iframe,
  // across the page's domain family, so logged-in pages — including a separate same-family
  // API host the SPA calls — authenticate. All local; nothing is sent anywhere.
  try {
    const seen = new Set(); const pairs = [];
    for (const d of domains) {
      let cks = [];
      try { cks = await chrome.cookies.getAll({ domain: d }); } catch (e) { /* per-domain */ }
      for (const c of cks) { if (!seen.has(c.name)) { seen.add(c.name); pairs.push(`${c.name}=${c.value}`); } }
    }
    const cookieStr = pairs.join("; ");
    if (cookieStr) {
      rules.push({
        id: DNR_COOKIE_RULE, priority: 1,
        action: { type: "modifyHeaders", requestHeaders: [{ header: "cookie", operation: "set", value: cookieStr }] },
        condition: { requestDomains: domains, tabIds, resourceTypes: ["sub_frame", "xmlhttprequest", "script", "stylesheet", "image", "font", "media", "other"] },
      });
    }
  } catch (e) { /* no cookies / permission */ }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [DNR_HEADER_RULE, DNR_COOKIE_RULE], addRules: rules });
}
async function iframeRulesOff() {
  try { await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [DNR_HEADER_RULE, DNR_COOKIE_RULE] }); } catch (e) { /* ignore */ }
}
// If the results tab is closed mid-capture its finally{} never sends "vs-iframe-off" —
// drop the rules here so they don't outlive the capture.
async function iframeRulesOffForTab(tabId) {
  try {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    const ours = rules.some((r) => (r.id === DNR_HEADER_RULE || r.id === DNR_COOKIE_RULE) &&
      r.condition && Array.isArray(r.condition.tabIds) && r.condition.tabIds.includes(tabId));
    if (ours) await iframeRulesOff();
  } catch (e) { /* ignore */ }
}

/* ---------- promisified chrome APIs ---------- */
function createTab(props) {
  return new Promise((resolve, reject) => chrome.tabs.create(props, (t) => {
    const e = chrome.runtime.lastError; if (e) reject(new Error(e.message)); else resolve(t);
  }));
}
function removeTab(id) {
  return new Promise((resolve) => chrome.tabs.remove(id, () => { void chrome.runtime.lastError; resolve(); }));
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
    if (self.tabbyshotPolicyBlocked(e && e.message)) throw new Error(self.TABBYSHOT_POLICY_ERROR);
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

/* ---------- load waiter ---------- */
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

// Scroll through the page (debugger engine) to trigger lazy content before a full shot.
const LAZY_SCROLL = `(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);const step=Math.max(window.innerHeight*0.9,200);for(let y=0;y<h;y+=step){window.scrollTo(0,y);await s(40);}window.scrollTo(0,0);await s(60);return true;})()`;

const RENDER_WAIT_MS = 8000;
// Wait for client-rendered (SPA) content to paint and settle before capturing, so we
// don't screenshot a blank white shell. Resolves once the DOM size/content stop changing
// (or after RENDER_WAIT_MS). Mirrors frameWaitRender() in results.js.
// skipLoad: don't wait for the load event, it was already given up on.
const renderWait = (skipLoad) => `(async()=>{const M=${RENDER_WAIT_MS},t0=Date.now(),s=ms=>new Promise(r=>setTimeout(r,ms)),raf=()=>new Promise(r=>requestAnimationFrame(()=>r()));const score=()=>{const b=document.body;if(!b)return[0,0];const h=Math.max(b.scrollHeight,document.documentElement.scrollHeight);const tx=(b.innerText||'').replace(/\\s+/g,'').length;const n=b.getElementsByTagName('*').length;const m=b.querySelectorAll('img,svg,canvas,video,picture').length;return[tx+n*2+m*5,h];};while(${!skipLoad}&&document.readyState!=='complete'&&Date.now()-t0<M)await s(50);try{if(document.fonts&&document.fonts.ready)await Promise.race([document.fonts.ready,s(1500)]);}catch(e){}let p=-1,ph=-1,st=0;while(Date.now()-t0<M){await raf();await raf();const[sc,h]=score();if(sc>0&&sc===p&&h===ph){if(++st>=2)break;}else st=0;p=sc;ph=h;await s(150);}await raf();await s(80);return true;})()`;

const LOAD_WAIT_MS = 20000;
// Runs tabbyshotWaitPictures (page-wait.js) in the page.
async function waitPictures(target, phase, known, shotHeight) {
  const args = { phase, known: [...known], idleMs: self.TABBYSHOT_PICTURE_IDLE_MS, maxMs: LOAD_WAIT_MS - 1000, shotHeight: shotHeight || 0 };
  const r = await cmd(target, "Runtime.evaluate", { expression: inPage(self.tabbyshotWaitPictures, args), awaitPromise: true, returnByValue: true }, LOAD_WAIT_MS + 5000);
  return (r && r.result && r.result.value) || null;
}

// Source text that calls a self-contained function inside the page.
const inPage = (fn, ...args) => `(${fn})(${args.map((a) => JSON.stringify(a)).join(",")})`;

/* ---------- image helpers ---------- */
function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(",");
  const mime = (dataUrl.slice(0, comma).match(/data:([^;]+)/) || [])[1] || "image/png";
  const bin = atob(dataUrl.slice(comma + 1));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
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

/* ---------- on-tab progress overlay for the debug engine ----------
 * The debug capture tab is visible, so we draw a small progress header on it and hide it
 * the instant before each Page.captureScreenshot so it never appears in a shot. */
const PROG_ID = "__tabbyshot_prog";
const overlayInit = `(()=>{try{var d=document;if(d.getElementById('${PROG_ID}'))return;var o=d.createElement('div');o.id='${PROG_ID}';o.style.cssText='position:fixed;top:0;left:0;right:0;z-index:2147483647;height:46px;display:flex;align-items:center;gap:10px;padding:0 16px;background:linear-gradient(135deg,#4F46E5,#3730A3);color:#fff;font:600 13px/1.2 system-ui,-apple-system,sans-serif;box-shadow:0 1px 6px rgba(0,0,0,.25)';o.innerHTML='<strong>Tabbyshot</strong><span id="${PROG_ID}_t" style="white-space:nowrap;opacity:.9">Capturing\\u2026</span><span style="flex:1;height:6px;background:rgba(255,255,255,.25);border-radius:3px;overflow:hidden"><span id="${PROG_ID}_b" style="display:block;height:100%;width:0;background:#fff;transition:width .2s"></span></span>';(d.body||d.documentElement).appendChild(o);}catch(e){}})()`;
const OVERLAY_HIDE = `(()=>{try{var o=document.getElementById('${PROG_ID}');if(o)o.style.visibility='hidden';}catch(e){}})()`;
const OVERLAY_SHOW = `(()=>{try{var o=document.getElementById('${PROG_ID}');if(o)o.style.visibility='visible';}catch(e){}})()`;
function overlaySetExpr(pct, label) {
  return `(()=>{try{var t=document.getElementById('${PROG_ID}_t'),b=document.getElementById('${PROG_ID}_b');if(t)t.textContent=${JSON.stringify(String(label || ""))};if(b)b.style.width='${Math.round(pct)}%';}catch(e){}})()`;
}

// "light" / "dark" when the user forced a prefers-color-scheme, else null (follow browser).
function forcedScheme(options) {
  const s = options && options.colorScheme;
  return s === "light" || s === "dark" ? s : null;
}

// Screenshot clip for one viewport. MAX_DIM limits the OUTPUT image in device pixels,
// so the CSS height cap shrinks by the device scale (a @3x shot of 16384 CSS px would be
// 49152 px tall), and very wide custom viewports are downscaled via clip.scale so the
// image width also stays within the limit.
function computeClip(vp, contentHeight, fullPage) {
  const dsf = vp.scale || 1;
  const clipScale = Math.min(1, MAX_DIM / (vp.width * dsf));
  const maxCss = Math.floor(MAX_DIM / (dsf * clipScale));
  const want = fullPage ? Math.max(Math.ceil(contentHeight || 0), vp.height) : vp.height;
  const height = Math.min(want, maxCss);
  return { clip: { x: 0, y: 0, width: vp.width, height, scale: clipScale }, truncated: want > maxCss };
}

/* ===================================================================
 * ENGINE 1 — DEBUG (chrome.debugger, visible capture tab)
 * =================================================================== */
// stuck: keys of pictures that were given up on, shared by all sizes (see page-wait.js).
async function captureViewportDebugger(target, vp, options, stuck) {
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

  let contentHeight = vp.height;
  if (options.fullPage) {
    await cmd(target, "Runtime.evaluate", { expression: LAZY_SCROLL, awaitPromise: true }).catch(() => {});
    await sleep(SETTLE_MS);
  }
  const pics = await waitPictures(target, "shot", stuck, options.fullPage ? 0 : vp.height).catch(() => null);
  for (const k of pics ? pics.stuck : []) stuck.add(k);
  if (options.fullPage) {
    // Again, now that late banners are up: one may have locked the page height.
    if (options.hideCookies !== false) await cmd(target, "Runtime.evaluate", { expression: inPage(self.tabbyshotClearBanners, self.TABBYSHOT_COOKIE_HIDE) }, 5000).catch(() => {});
    const m = await cmd(target, "Page.getLayoutMetrics", {});
    const size = m.cssContentSize || m.contentSize || { height: vp.height };
    contentHeight = size.height;
  }
  const { clip, truncated } = computeClip(vp, contentHeight, options.fullPage);

  const params = { format: isJpeg ? "jpeg" : "png", captureBeyondViewport: true, fromSurface: true, clip };
  if (isJpeg) params.quality = Math.min(100, Math.max(1, options.quality || 85));
  // Hide the progress header for just the screenshot, then restore it.
  await cmd(target, "Runtime.evaluate", { expression: OVERLAY_HIDE }).catch(() => {});
  const shot = await cmd(target, "Page.captureScreenshot", params);
  await cmd(target, "Runtime.evaluate", { expression: OVERLAY_SHOW }).catch(() => {});
  const mime = isJpeg ? "image/jpeg" : "image/png";
  const out = makeShot(vp, mime, shot.data, vp.width, clip.height, truncated);
  out.colorScheme = forcedScheme(options);
  out.missing = pics ? pics.missing : 0;
  return out;
}

// Returns shots, or throws an Error with `.fallback = true` if the debugger can't be
// used here (attach refused, or emulation blocked by an injected extension iframe).
async function captureHidden(url, viewports, options, jobId) {
  // active:true — a background/inactive tab paints blank, so the capture tab must be
  // visible to render. It shows a progress header and is closed when the capture ends
  // (focus returns to the results tab).
  const tab = await createTab({ url: "about:blank", active: true });
  const target = { tabId: tab.id };
  let attached = false;
  try {
    try { await attach(target); attached = true; }
    catch (e) { const err = new Error(`debugger attach refused: ${e && e.message}`); err.fallback = true; throw err; }

    await cmd(target, "Page.enable").catch(() => {});
    // Color-scheme option: emulate prefers-color-scheme BEFORE navigating, so pages that
    // read matchMedia() once at boot also come up in the chosen theme.
    const scheme = forcedScheme(options);
    if (scheme) {
      await cmd(target, "Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }).catch(() => {});
    }
    await cmd(target, "Page.navigate", { url }, 15000);
    const stuck = new Set();
    const early = await self.tabbyshotUntilLoaded(waitDebuggerLoad(tab.id, LOAD_WAIT_MS), () => waitPictures(target, "load", stuck), stuck);
    await sleep(500);

    // Fast block detection: if another extension has injected a frame, bail to the
    // window engine immediately rather than waiting on the (hang-prone) emulation call.
    const tree = await cmd(target, "Page.getFrameTree", {}, 6000).catch(() => null);
    if (tree && treeHasForeignExtension(tree.frameTree)) {
      const err = new Error("injected extension iframe present");
      err.fallback = true;
      throw err;
    }

    // Wait for client-rendered (SPA) content to paint before screenshotting a blank shell.
    await cmd(target, "Runtime.evaluate", { expression: renderWait(early), awaitPromise: true, returnByValue: true }, RENDER_WAIT_MS + 2000).catch(() => {});

    // Hide cookie banners (defaults) + user selectors + bottom-anchored floating bars.
    const hideCss = self.tabbyshotHideCss(options.hideCookies !== false, options.hideSelectors);
    const floating = options.hideFloating !== false;
    // Before the floating-bar sweep, which could hide the banner that explains a scroll lock.
    if (options.hideCookies !== false) await cmd(target, "Runtime.evaluate", { expression: inPage(self.tabbyshotClearBanners, self.TABBYSHOT_COOKIE_HIDE) }, 5000).catch(() => {});
    if (hideCss || floating) {
      const cssJs = hideCss ? inPage(self.tabbyshotAddCss, hideCss) + ";" : "";
      const floatJs = floating
        ? "var vh=window.innerHeight,all=document.body?document.body.getElementsByTagName('*'):[];for(var i=0;i<all.length;i++){var el=all[i],p=getComputedStyle(el).position;if(p==='fixed'||p==='sticky'){var r=el.getBoundingClientRect();if(r.height&&r.top>vh*0.4)el.style.setProperty('display','none','important');}}"
        : "";
      await cmd(target, "Runtime.evaluate", { expression: `(()=>{try{${cssJs}${floatJs}}catch(e){}})()` }, 5000).catch(() => {});
    }

    const total = viewports.length;
    const shots = [];
    for (let i = 0; i < total; i++) {
      const vp = viewports[i];
      progress(jobId, i, total, vp.name);
      // Update the on-tab progress header (re-inject is idempotent in case the page nuked it).
      await cmd(target, "Runtime.evaluate", { expression: overlayInit }).catch(() => {});
      await cmd(target, "Runtime.evaluate", { expression: overlaySetExpr(Math.round(((i + 1) / total) * 100), `${vp.name} · ${i + 1}/${total}`) }).catch(() => {});
      let shot;
      try {
        shot = await captureViewportDebugger(target, vp, options, stuck);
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
 * Orchestration — hidden debugger when possible, else iframe engine
 * (the iframe engine itself runs in the results page; here we just decide).
 * =================================================================== */
async function runCapture(req) {
  const { url, tabId, viewports, options, jobId } = req;
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error("This page can't be captured — only http/https pages are supported.");
  }

  // Probe the live tab: if the debugger is blocked by an injected iframe, remember it.
  if (await isDebuggerBlocked(tabId)) await markHostBlocked(url);

  // Hidden debugger engine first (exact emulation, no window) — unless known blocked.
  if (!(await isHostBlocked(url))) {
    try {
      const shots = await captureHidden(url, viewports, options || {}, jobId);
      return { ok: true, shots, mode: "hidden" };
    } catch (e) {
      if (self.tabbyshotPolicyBlocked(e && e.message)) throw new Error(self.TABBYSHOT_POLICY_ERROR);
      // Only remember the host when the debugger was really unusable there; a one-off
      // failure (timeout, capture tab closed) must not pin the site to the iframe engine.
      if (e && e.fallback) await markHostBlocked(url);
      else console.log("[Tabbyshot] hidden capture failed, using iframe engine:", e && e.message);
    }
  }

  // Blocked → the results page captures via an iframe (it has the DOM we need).
  return { ok: true, useIframe: true };
}

/* ---------- message entry point ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "vs-capture") {
    runCapture(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true;
  }
  if (msg.type === "vs-iframe-on") {
    iframeRulesOn(msg.url, sender && sender.tab ? sender.tab.id : null).then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === "vs-iframe-off") {
    iframeRulesOff().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: true }));
    return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => { iframeRulesOffForTab(tabId); });

chrome.debugger.onDetach.addListener(() => {});
