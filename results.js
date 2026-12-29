"use strict";

/* ============================================================
 * Tabbyshot — results page.
 * Runs in a stable extension tab (not the transient popup), so the capture tab
 * can be foregrounded and focus changes never destroy this UI.
 * Reads the job saved by the popup, asks the service worker to capture, then
 * previews / packages / downloads here (blob + chrome.downloads share this context).
 * ========================================================== */

const state = { shots: [], format: "zip", host: "page" };
const objectUrls = new Set();
const pendingRevoke = new Map();
let captureWindowId = null;
// Set when the overall capture times out, so the iframe loop stops instead of carrying
// on (and keeping the DNR rules on) behind the error message.
let captureAborted = false;
function checkAborted() { if (captureAborted) throw new Error("Capture cancelled."); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const uid = () => `s_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

/* ---------- helpers ---------- */
function sanitizeHost(url) {
  try {
    return (new URL(url).host || "page").replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "page";
  } catch { return "page"; }
}
function cleanName(s) {
  return (s || "").trim()
    .replace(/[\\/:*?"<>|]+/g, "")
    .replace(/[\u2014\u2013]/g, "-")
    .replace(/[\u0000-\u001f]+/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "shot";
}
function extOf(mime) { return mime === "image/jpeg" ? "jpg" : "png"; }
function defaultFilename(s) { return cleanName(`${s.vpName}_${s.width}x${s.height}${s.colorScheme ? "_" + s.colorScheme : ""}`); }
function timestamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function b64ToBytes(b64) {
  const bin = atob(b64), arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}
function makeUrl(blob) { const u = URL.createObjectURL(blob); objectUrls.add(u); return u; }

/* ============================================================
 * IFRAME CAPTURE ENGINE
 * Renders the page in an iframe (at each viewport width), and screenshots the
 * results tab (which is already active) with chrome.tabs.captureVisibleTab — so no
 * extra window to resize/focus. Used when the debugger is blocked (e.g. LastPass).
 * ============================================================ */
const IFRAME_MAX_DIM = 16384;
const IFRAME_TILE_MS = 600;

function hostOf(url) { try { return new URL(url).host; } catch { return ""; } }
function makeShot(vp, mime, base64, cssW, cssH) {
  return {
    vpName: vp.name, width: vp.width, height: vp.height,
    cssWidth: Math.round(cssW), cssHeight: Math.round(cssH),
    mobile: !!vp.mobile, scale: vp.scale || 1, mime, base64, truncated: false,
  };
}
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(new Error("read failed"));
    r.readAsDataURL(blob);
  });
}
function captureTab() {
  return new Promise((resolve, reject) => {
    const cb = (d) => { const e = chrome.runtime.lastError; if (e) reject(new Error(e.message)); else resolve(d); };
    if (captureWindowId != null) chrome.tabs.captureVisibleTab(captureWindowId, { format: "png" }, cb);
    else chrome.tabs.captureVisibleTab({ format: "png" }, cb);
  });
}
async function captureTabRetry() {
  let last;
  for (let i = 0; i < 6; i++) {
    try { return await captureTab(); }
    catch (e) { last = e; if (/MAX_CAPTURE|quota/i.test(e.message || "")) { await sleep(700); continue; } throw e; }
  }
  throw last;
}
function loadFrame(frame, url) {
  return new Promise((resolve) => {
    const finish = () => { frame.removeEventListener("load", finish); clearTimeout(t); resolve(); };
    const t = setTimeout(finish, 25000);
    frame.addEventListener("load", finish, { once: true });
    frame.src = url;
  });
}
async function getFrameId(tabId, targetHost) {
  // Retry: the frame may not be registered the instant onload fires. Match the DIRECT
  // child of the top frame (parentFrameId === 0) on the target host.
  for (let i = 0; i < 6; i++) {
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      const f = (frames || []).find((fr) => fr.parentFrameId === 0 && fr.frameId !== 0 && fr.url && hostOf(fr.url) === targetHost);
      if (f) return f.frameId;
    } catch { /* retry */ }
    await sleep(250);
  }
  return null;
}
async function frameEval(tabId, frameId, func, args) {
  if (frameId == null) return null;
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func, args: args || [] });
    return res && res[0] ? res[0].result : null;
  } catch { return null; }
}

const DEBUG = false; // flip to true for verbose capture logging in the results-page console
function dbg(...a) { if (DEBUG) { try { console.log("[tabbyshot]", ...a); } catch (e) {} } }
// Probe the iframe's current document so we can see WHY a shot is blank (logged out, not
// yet rendered, redirected to login, …). Returns null if the frame isn't reachable.
async function probeFrame(tabId, frameId) {
  return await frameEval(tabId, frameId, () => {
    const b = document.body;
    return {
      href: location.href,
      title: document.title,
      ready: document.readyState,
      textLen: b ? (b.innerText || "").trim().length : -1,
      nodes: b ? b.getElementsByTagName("*").length : -1,
      scrollH: b ? Math.max(b.scrollHeight, document.documentElement.scrollHeight) : -1,
      bodyBg: b ? getComputedStyle(b).backgroundColor : "",
      htmlHead: (document.documentElement.outerHTML || "").replace(/\s+/g, " ").slice(0, 300),
    };
  }, []);
}

// Read the user's client-side session (localStorage/sessionStorage) from their real,
// authenticated tab — run via chrome.scripting in that tab.
function readAuthState() {
  const dump = (s) => { const o = {}; try { for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } } catch (e) {} return o; };
  return { local: dump(window.localStorage), session: dump(window.sessionStorage) };
}
// Write that session into the capture iframe before the app boots, so SPAs that auth from
// a localStorage token or a client-read cookie (e.g. XSRF-TOKEN) see themselves logged in.
function injectAuthState(local, session, cookies) {
  try { for (const k in local) localStorage.setItem(k, local[k]); } catch (e) {}
  try { for (const k in session) sessionStorage.setItem(k, session[k]); } catch (e) {}
  try { for (const c of cookies) document.cookie = `${c.name}=${c.value}; path=/`; } catch (e) {}
}

const RENDER_WAIT_MS = 8000;
// Injected into the capture frame: resolve once client-rendered (SPA) content has
// painted and stopped changing (or after maxMs), so we don't screenshot a blank shell.
// Mirrors RENDER_WAIT in background.js.
async function frameWaitRender(maxMs) {
  const t0 = Date.now();
  const s = (ms) => new Promise((r) => setTimeout(r, ms));
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  const score = () => {
    const b = document.body;
    if (!b) return [0, 0];
    const h = Math.max(b.scrollHeight, document.documentElement.scrollHeight);
    const tx = (b.innerText || "").replace(/\s+/g, "").length;
    const n = b.getElementsByTagName("*").length;
    const m = b.querySelectorAll("img,svg,canvas,video,picture").length;
    return [tx + n * 2 + m * 5, h];
  };
  while (document.readyState !== "complete" && Date.now() - t0 < maxMs) await s(50);
  try { if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, s(1500)]); } catch (e) {}
  let p = -1, ph = -1, st = 0;
  while (Date.now() - t0 < maxMs) {
    await raf(); await raf();
    const [sc, h] = score();
    if (sc > 0 && sc === p && h === ph) { if (++st >= 2) break; } else st = 0;
    p = sc; ph = h;
    await s(150);
  }
  await raf(); await s(80);
  const fin = score();
  return { score: fin[0], h: fin[1], ms: Date.now() - t0, ready: document.readyState };
}

function coverProgress(pct, text) {
  if (pct != null) $("#cover-bar").style.width = `${Math.round(pct)}%`;
  if (text != null) $("#cover-text").textContent = text;
}

// Loading overlay over the iframe region — shown while the next viewport loads/renders,
// hidden just before each screenshot so it's never captured.
function captureLoading(show, text) {
  const el = $("#capture-loading");
  if (!el) return;
  if (text != null) $("#cl-text").textContent = text;
  el.hidden = !show;
}

// Capture one viewport from the iframe (scroll-and-stitch for full page).
// tileH = the iframe's element height (how much is captured per slice).
// srcX/srcY = device-pixel offset of the iframe in the captured tab (it's centered
// horizontally and sits below the header).
async function captureIframeShot(tabId, frameId, vp, options, scale, dpr, tileH, srcX, srcY, onTile) {
  const mime = options.imageFormat === "jpeg" ? "image/jpeg" : "image/png";
  const quality = Math.min(100, Math.max(1, options.quality || 85)) / 100;

  // Trigger lazy content, then measure full height and reset scroll.
  await frameEval(tabId, frameId, async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    document.documentElement.style.scrollBehavior = "auto";
    const h = () => Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement.scrollHeight);
    for (let y = 0; y < h(); y += window.innerHeight) { window.scrollTo(0, y); await sleep(30); }
    window.scrollTo(0, 0);
    await sleep(60);
  });
  // Again, now that late banners are up: one may have locked the page height.
  if (options.hideCookies !== false) await frameEval(tabId, frameId, self.tabbyshotClearBanners, [self.TABBYSHOT_COOKIE_HIDE]);
  const meta = await frameEval(tabId, frameId, () => ({
    sh: Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement.scrollHeight), iw: window.innerWidth,
  }));
  const contentH = meta && meta.sh ? meta.sh : vp.height;
  let fullH = options.fullPage ? contentH : vp.height;
  let truncated = false;
  const maxCss = Math.floor(IFRAME_MAX_DIM / (scale * dpr));
  if (fullH > maxCss) { fullH = maxCss; truncated = true; }

  const srcW = Math.round(vp.width * scale * dpr);   // on-screen iframe width in device px
  const tileCss = tileH || vp.height;                 // scroll step (iframe element height)
  const canvas = document.createElement("canvas");
  canvas.width = srcW;
  canvas.height = Math.round(fullH * scale * dpr);
  const ctx = canvas.getContext("2d");

  let y = 0, guard = 0;
  const tiles = Math.max(1, Math.ceil(fullH / tileCss));
  while (y < fullH && guard < 300) {
    checkAborted();
    guard++;
    const actualY = await frameEval(tabId, frameId, (yy) => { window.scrollTo(0, yy); return window.scrollY || window.pageYOffset || 0; }, [y]);
    const ay = typeof actualY === "number" ? actualY : y;
    await sleep(IFRAME_TILE_MS);
    const bmp = await createImageBitmap(await (await fetch(await captureTabRetry())).blob());
    const srcH = Math.round(Math.min(tileCss, fullH - ay) * scale * dpr);
    ctx.drawImage(bmp, srcX, srcY, srcW, srcH, 0, Math.round(ay * scale * dpr), srcW, srcH);
    bmp.close();
    if (onTile) onTile(guard, tiles);
    if (ay + tileCss >= fullH - 1) break;
    y += tileCss;
  }

  const blob = await new Promise((res) => canvas.toBlob(res, mime, mime === "image/jpeg" ? quality : undefined));
  if (!blob) throw new Error("Failed to encode the screenshot (the page may be too tall).");
  const shot = makeShot(vp, mime, await blobToBase64(blob), vp.width, fullH);
  shot.truncated = truncated;
  return shot;
}

async function captureViaIframe(job) {
  const me = await chrome.tabs.getCurrent();
  const tabId = me.id;
  captureWindowId = me.windowId;
  const dpr = window.devicePixelRatio || 1;
  const targetHost = hostOf(job.url);
  const stage = $("#capture-stage");
  const frame = $("#capture-frame");
  const shots = [];

  // Mirror the user's OWN session into the capture frame so logged-in SPAs render
  // logged-in — fully generic (no per-site config), all on this device. localStorage /
  // sessionStorage cover token auth; readable cookies cover client-side CSRF/XSRF reads;
  // httpOnly session cookies are handled on the request side by declarativeNetRequest.
  let authState = { local: {}, session: {} }, readableCookies = [];
  try {
    if (job.tabId != null) {
      const r = await chrome.scripting.executeScript({ target: { tabId: job.tabId }, func: readAuthState });
      if (r && r[0] && r[0].result) authState = r[0].result;
    }
  } catch (e) { /* tab gone / not scriptable */ }
  try {
    readableCookies = (await chrome.cookies.getAll({ url: job.url })).filter((c) => !c.httpOnly).map((c) => ({ name: c.name, value: c.value }));
  } catch (e) { /* no cookies / permission */ }
  const hasAuth = Object.keys(authState.local).length > 0 || Object.keys(authState.session).length > 0 || readableCookies.length > 0;
  let primed = false;
  dbg("auth", { hasAuth, localKeys: Object.keys(authState.local).length, sessionKeys: Object.keys(authState.session).length, readableCookies: readableCookies.length, host: targetHost, url: job.url });
  // Default cookie-banner selectors + the user's custom ones.
  const hideCss = self.tabbyshotHideCss(job.options.hideCookies !== false, job.options.hideSelectors);
  const scheme = job.options.colorScheme === "light" || job.options.colorScheme === "dark" ? job.options.colorScheme : null;
  const N = job.viewports.length;
  try {
    await chrome.runtime.sendMessage({ type: "vs-iframe-on", url: job.url });
    stage.hidden = false;
    // Color-scheme option: an iframe's prefers-color-scheme follows the color-scheme of its
    // <iframe> element, so this makes the embedded page render the chosen theme.
    frame.style.colorScheme = scheme || "";
    coverProgress(2, "Starting…");
    // captureVisibleTab reads this window's active tab — make sure that's us.
    try { if (!me.active) await chrome.tabs.update(tabId, { active: true }); } catch (e) {}

    const stageW = stage.clientWidth || window.innerWidth;
    const stageH = stage.clientHeight || window.innerHeight;
    const headerH = ($("#capture-header").offsetHeight) || 64;   // iframe sits below this
    const availH = stageH - headerH;
    for (let i = 0; i < N; i++) {
      checkAborted();
      const vp = job.viewports[i];
      const scale = Math.min(1, stageW / vp.width);   // fit the viewport width into the stage
      // Each slice is as tall as the area below the header → fewest captures. (The
      // header stays permanently on top and is cropped out, so nothing flashes.)
      const frameH = Math.max(120, Math.floor((availH - 8) / scale));
      // Centre the (scaled) iframe horizontally; shift the crop's X offset to match.
      const leftOffset = Math.max(0, Math.round((stageW - vp.width * scale) / 2));
      const srcX = Math.round(leftOffset * dpr);
      const srcY = Math.round(headerH * dpr);
      const base = 4 + (i / N) * 92, span = (1 / N) * 92;
      coverProgress(base, `Rendering ${vp.name}…`);
      frame.style.left = leftOffset + "px";
      frame.style.width = vp.width + "px";
      frame.style.height = frameH + "px";
      frame.style.transform = `scale(${scale})`;
      captureLoading(true, `Loading ${vp.name}…`);
      frame.src = "about:blank";
      await sleep(60);
      await loadFrame(frame, job.url);
      await sleep(150);
      let frameId = await getFrameId(tabId, targetHost);
      if (frameId == null) {
        throw new Error(`Couldn't access the page inside the frame for ${vp.name}. The site may block being embedded, or the login cookie didn't carry over.`);
      }
      // Seed the iframe's storage partition with the user's session once, then reload so
      // the app boots authenticated (logged-in SPA capture, no per-site config). The
      // partition persists across the remaining viewports, so we only need to do it once.
      if (hasAuth && !primed) {
        await frameEval(tabId, frameId, injectAuthState, [authState.local, authState.session, readableCookies]);
        await loadFrame(frame, job.url);
        await sleep(150);
        frameId = await getFrameId(tabId, targetHost);
        if (frameId == null) {
          throw new Error(`Couldn't access the page inside the frame for ${vp.name}. The site may block being embedded, or the login cookie didn't carry over.`);
        }
        primed = true;
      }
      // SPA / client-rendered pages paint *after* load — wait for content to settle so
      // we don't screenshot a blank white frame.
      coverProgress(base + span * 0.1, `Rendering ${vp.name}…`);
      const rw = await frameEval(tabId, frameId, frameWaitRender, [RENDER_WAIT_MS]);
      if (DEBUG) dbg(`vp[${i}] ${vp.name} render-wait`, rw, "→ probe", await probeFrame(tabId, frameId));
      // Hide the iframe's scrollbar + cookie banners/user selectors, and (optionally)
      // bottom-anchored fixed/sticky bars that would otherwise repeat down the page.
      // The banner check goes first: the sweep could hide the banner that explains a scroll lock.
      if (job.options.hideCookies !== false) await frameEval(tabId, frameId, self.tabbyshotClearBanners, [self.TABBYSHOT_COOKIE_HIDE]);
      await frameEval(tabId, frameId, self.tabbyshotAddCss, ["::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}\n" + hideCss]);
      await frameEval(tabId, frameId, (hideFloating) => {
        if (hideFloating) {
          try {
            const vh = window.innerHeight;
            const all = document.body ? document.body.getElementsByTagName("*") : [];
            for (let i = 0; i < all.length; i++) {
              const el = all[i], pos = getComputedStyle(el).position;
              if (pos === "fixed" || pos === "sticky") {
                const r = el.getBoundingClientRect();
                if (r.height && r.top > vh * 0.4) el.style.setProperty("display", "none", "important");
              }
            }
          } catch (e) {}
        }
      }, [job.options.hideFloating !== false]);
      const onTile = (tile, tiles) => coverProgress(
        base + (tiles > 1 ? (tile / tiles) * span : span * 0.6),
        tiles > 1 ? `${vp.name} · ${tile}/${tiles}` : `Capturing ${vp.name}…`
      );
      captureLoading(false);   // hide the loader so it isn't captured
      const shot = await captureIframeShot(tabId, frameId, vp, job.options, scale, dpr, frameH, srcX, srcY, onTile);
      if (scale < 1) shot.cssWidth = vp.width; // logical width is correct; image is scaled to fit
      shot.colorScheme = scheme;
      shots.push(shot);
    }
    coverProgress(100, "Finishing…");
    return shots;
  } finally {
    stage.hidden = true;
    captureLoading(false);
    frame.src = "about:blank";
    frame.style.colorScheme = "";
    captureWindowId = null;
    await chrome.runtime.sendMessage({ type: "vs-iframe-off" }).catch(() => {});
  }
}

/* ---------- views ---------- */
function show(which) {
  $("#capturing").hidden = which !== "capturing";
  $("#error-state").hidden = which !== "error";
  $("#results").hidden = which !== "results";
}
function setProgress(pct, text) {
  if (pct != null) $("#progress-bar").style.width = `${Math.round(pct)}%`;
  if (text != null) $("#capture-status").textContent = text;
}
function showMessage(msg, kind) {
  const el = $("#error-text");
  el.textContent = msg;
  el.className = "status-text" + (kind ? " " + kind : "");
  show("error");
}
function showError(msg) { showMessage(msg, "error"); }
function showDone(msg) { showMessage(msg, ""); }

/* ---------- capture ---------- */
async function run() {
  const jobId = new URLSearchParams(location.search).get("job");
  const key = jobId ? `vs-job-${jobId}` : null;
  const job = key ? (await chrome.storage.local.get(key))[key] : null;
  if (!job || !job.url) {
    // Already ran (e.g. this tab was refreshed) or the request expired.
    showDone("This capture has finished. To capture again, click the Tabbyshot icon in your toolbar.");
    return;
  }
  // Consume the job immediately so refreshing this tab won't re-capture.
  await chrome.storage.local.remove(key);
  state.format = (job.options && job.options.format) || "zip";
  state.host = sanitizeHost(job.url);
  $("#page-host").textContent = (() => { try { return new URL(job.url).host; } catch { return job.url; } })();

  // Format control — chosen here, and remembered for next time.
  document.querySelectorAll('input[name="format"]').forEach((r) => {
    r.checked = r.value === state.format;
    r.addEventListener("change", async () => {
      if (!r.checked) return;
      state.format = r.value;
      const { options } = await chrome.storage.local.get("options");
      await chrome.storage.local.set({ options: { ...(options || {}), format: r.value } });
    });
  });

  show("capturing");
  setProgress(4, "Opening capture tab…");

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== "vs-progress" || (msg.jobId && msg.jobId !== jobId)) return;
    const total = Math.max(1, msg.total);
    const within = msg.tiles && msg.tiles > 1 ? (msg.tile / msg.tiles) / total : 0;
    const pct = 4 + ((msg.done / total) + within) * 90;
    const vtxt = msg.total > 1 ? `Viewport ${Math.min(msg.done + 1, msg.total)}/${msg.total} · ` : "";
    const ttxt = msg.tiles && msg.tiles > 1 ? ` · full-page slice ${msg.tile}/${msg.tiles}` : "";
    setProgress(pct, `${vtxt}${msg.label}${ttxt}`);
  });

  try {
    const resp = await chrome.runtime.sendMessage({
      type: "vs-capture",
      jobId,
      tabId: job.tabId,
      url: job.url,
      viewports: job.viewports,
      options: job.options,
    });
    if (!resp || !resp.ok) throw new Error((resp && resp.error) || "Capture failed");

    // Either the service worker captured via the hidden debugger, or it tells us to
    // capture here via an iframe (works with LastPass etc., reliable widths).
    let timer;
    const rawShots = resp.useIframe
      ? await Promise.race([
          captureViaIframe(job),
          new Promise((_, rej) => { timer = setTimeout(() => { captureAborted = true; rej(new Error("Capture timed out — the page may not have loaded.")); }, 300000); }),
        ]).finally(() => clearTimeout(timer))
      : resp.shots;

    state.shots = rawShots.map((s) => ({
      ...s, id: uid(),
      filename: defaultFilename(s),
      include: true,
    }));
    setProgress(100);
    renderResults();
    show("results");
    // Return focus to this tab (the capture tab closed and may have handed focus elsewhere).
    try { const me = await chrome.tabs.getCurrent(); if (me) chrome.tabs.update(me.id, { active: true }); } catch {}
  } catch (err) {
    showError(err && err.message ? err.message : String(err));
  }
}

/* ---------- preview ---------- */
let downloading = false;
function includedShots() { return state.shots.filter((s) => s.include); }
function updateInclCount() {
  const n = includedShots().length;
  const badge = $("#incl-badge");
  if (badge) badge.textContent = String(n);
  $("#download").disabled = downloading || n === 0;
}

function renderResults() {
  $("#results-title").textContent = `${state.shots.length} shot${state.shots.length === 1 ? "" : "s"} captured`;
  const listEl = $("#preview-list");
  listEl.innerHTML = "";

  for (const s of state.shots) {
    const li = document.createElement("li");
    li.className = "shot-card" + (s.include ? "" : " excluded");

    const wrap = document.createElement("div");
    wrap.className = "shot-thumb-wrap";
    const img = document.createElement("img");
    img.className = "shot-thumb";
    img.src = `data:${s.mime};base64,${s.base64}`;
    img.alt = s.vpName;
    wrap.addEventListener("click", (e) => {
      if (e.target.classList.contains("shot-include")) return;
      li.classList.toggle("zoom");
    });
    const incl = document.createElement("input");
    incl.type = "checkbox";
    incl.className = "shot-include";
    incl.checked = s.include;
    incl.title = "Include in export";
    incl.addEventListener("change", () => {
      s.include = incl.checked;
      li.classList.toggle("excluded", !s.include);
      updateInclCount();
    });
    wrap.append(img, incl);

    const body = document.createElement("div");
    body.className = "shot-body";
    const vp = document.createElement("div");
    vp.className = "shot-vp";
    const clamped = s.cssWidth && Math.abs(s.cssWidth - s.width) > 2;
    // Built with DOM nodes, not innerHTML: vpName is user-defined (custom viewports).
    const vpName = document.createElement("b");
    vpName.textContent = s.vpName;
    vp.append(vpName, ` · ${s.width}×${s.height}`);
    const tag = (text, title) => {
      const t = document.createElement("span");
      t.className = "tag"; t.title = title; t.textContent = text;
      vp.append(" ", t);
    };
    if (clamped) tag(`≈${s.cssWidth}px actual`, "Captured at the browser's minimum window width");
    if (s.truncated) tag("truncated", "Page taller than 16384px — the bottom was cut off");
    if (s.colorScheme) tag(s.colorScheme, `Captured with prefers-color-scheme: ${s.colorScheme}`);
    const nameRow = document.createElement("div");
    nameRow.className = "shot-name-row";
    const nameInput = document.createElement("input");
    nameInput.className = "shot-name";
    nameInput.type = "text";
    nameInput.value = s.filename;
    nameInput.addEventListener("input", () => { s.filename = nameInput.value; });
    nameInput.addEventListener("blur", () => { s.filename = cleanName(nameInput.value); nameInput.value = s.filename; });
    const ext = document.createElement("span");
    ext.className = "shot-ext";
    ext.textContent = "." + extOf(s.mime);
    nameRow.append(nameInput, ext);
    body.append(vp, nameRow);

    li.append(wrap, body);
    listEl.appendChild(li);
  }
  updateInclCount();
}

/* ---------- packaging ---------- */
function buildImages(included, baseName) {
  return included.map((s) => ({
    url: makeUrl(new Blob([b64ToBytes(s.base64)], { type: s.mime })),
    filename: `${baseName}/${cleanName(s.filename)}.${extOf(s.mime)}`,
  }));
}
async function buildZip(included, baseName) {
  const zip = new JSZip();
  const folder = zip.folder(baseName) || zip;
  const seen = {};
  for (const s of included) {
    let base = cleanName(s.filename);
    seen[base] = (seen[base] || 0) + 1;
    if (seen[base] > 1) base = `${base}-${seen[base]}`;
    folder.file(`${base}.${extOf(s.mime)}`, s.base64, { base64: true });
  }
  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
  return [{ url: makeUrl(blob), filename: `${baseName}.zip` }];
}
// Re-encode an image to JPEG bytes (keeps PDFs small — lossless PNG screenshots can be
// 5–10× larger). Flattens any transparency onto white.
async function toJpegBytes(base64, mime, quality) {
  const blob = await (await fetch(`data:${mime};base64,${base64}`)).blob();
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width; canvas.height = bmp.height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const out = await new Promise((r) => canvas.toBlob(r, "image/jpeg", quality));
  if (!out) throw new Error("Failed to encode PDF image");
  return new Uint8Array(await out.arrayBuffer());
}

async function buildPdf(included, baseName) {
  const { PDFDocument } = PDFLib;
  const doc = await PDFDocument.create();
  for (const s of included) {
    let img;
    if (s.mime === "image/jpeg") {
      img = await doc.embedJpg(b64ToBytes(s.base64));
    } else {
      // Embed whichever is smaller: re-encoded JPEG (photo-heavy pages) vs the original
      // PNG (flat/text pages stay crisp). Big win for full-page screenshots.
      const pngBytes = b64ToBytes(s.base64);
      const jpegBytes = await toJpegBytes(s.base64, s.mime, 0.8);
      img = jpegBytes.length < pngBytes.length ? await doc.embedJpg(jpegBytes) : await doc.embedPng(pngBytes);
    }
    const page = doc.addPage([img.width, img.height]);
    page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  }
  const bytes = await doc.save({ useObjectStreams: true });
  return [{ url: makeUrl(new Blob([bytes], { type: "application/pdf" })), filename: `${baseName}.pdf` }];
}

function triggerDownload(url, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" }, (id) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else { if (id != null) pendingRevoke.set(id, url); resolve(id); }
    });
  });
}

async function startDownload() {
  if (downloading) return;
  const included = includedShots();
  if (!included.length) return;

  downloading = true;
  const dlText = $("#dl-text"), spinner = $("#dl-spinner");
  $("#download").disabled = true;
  spinner.hidden = false;
  dlText.textContent = state.format === "pdf" ? "Building PDF…" : state.format === "zip" ? "Zipping…" : "Preparing…";
  const status = $("#download-status");
  status.hidden = true;

  try {
    const baseName = `tabbyshot-${state.host}-${timestamp()}`;
    let files;
    if (state.format === "images") files = buildImages(included, baseName);
    else if (state.format === "pdf") files = await buildPdf(included, baseName);
    else files = await buildZip(included, baseName);

    dlText.textContent = "Saving…";
    for (const f of files) await triggerDownload(f.url, f.filename);

    const label = state.format === "images" ? `${included.length} image${included.length === 1 ? "" : "s"}` : state.format.toUpperCase();
    status.hidden = false;
    status.className = "status-text done";
    status.textContent = `Saved ${label} to your Downloads.`;
  } catch (err) {
    status.hidden = false;
    status.className = "status-text error";
    status.textContent = err && err.message ? err.message : String(err);
  } finally {
    downloading = false;
    spinner.hidden = true;
    dlText.textContent = "Download";
    updateInclCount();
  }
}

/* ---------- revoke blob URLs after downloads finish ---------- */
chrome.downloads.onChanged.addListener((delta) => {
  if (!delta.state) return;
  const s = delta.state.current;
  if (s === "complete" || s === "interrupted") {
    const url = pendingRevoke.get(delta.id);
    if (url) { URL.revokeObjectURL(url); objectUrls.delete(url); pendingRevoke.delete(delta.id); }
  }
});
window.addEventListener("unload", () => { for (const u of objectUrls) URL.revokeObjectURL(u); });

/* ---------- wire up ---------- */
$("#download").addEventListener("click", startDownload);
$("#incl-all").addEventListener("click", () => { state.shots.forEach((s) => (s.include = true)); renderResults(); });
$("#retry-btn").addEventListener("click", async () => {
  try { const me = await chrome.tabs.getCurrent(); if (me) chrome.tabs.remove(me.id); } catch { window.close(); }
});

run();
