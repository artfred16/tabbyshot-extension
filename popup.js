"use strict";

/* ============================================================
 * Tabbyshot — popup (launcher).
 * Manages the viewport list + capture options, then hands a "job" to the stable
 * results page (results.html), which runs the capture and shows preview/download.
 * ========================================================== */

const DEFAULT_VIEWPORTS = [
  { name: "Mobile — iPhone SE",      width: 375,  height: 667,  scale: 2,     mobile: true,  enabled: true },
  { name: "Mobile — iPhone 14 Pro",  width: 393,  height: 852,  scale: 3,     mobile: true,  enabled: true },
  { name: "Mobile — Pixel 7",        width: 412,  height: 915,  scale: 2.625, mobile: true,  enabled: false },
  { name: "Tablet — iPad Mini",      width: 768,  height: 1024, scale: 2,     mobile: true,  enabled: true },
  { name: 'Tablet — iPad Pro 11"',   width: 834,  height: 1194, scale: 2,     mobile: true,  enabled: false },
  { name: "Laptop",                  width: 1366, height: 768,  scale: 1,     mobile: false, enabled: true },
  { name: "Desktop — Full HD",       width: 1920, height: 1080, scale: 1,     mobile: false, enabled: true },
  { name: "Desktop — QHD",           width: 2560, height: 1440, scale: 1,     mobile: false, enabled: false },
];

const DEFAULT_OPTIONS = { fullPage: true, imageFormat: "png", quality: 85, format: "zip", hideSelectors: "", hideCookies: true, hideFloating: true, colorScheme: "auto" };
const COLOR_SCHEMES = ["auto", "light", "dark"];

const state = { viewports: [], options: { ...DEFAULT_OPTIONS } };
let activeTab = null;

const $ = (s) => document.querySelector(s);
const uid = () => `vp_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const withIds = (vps) => vps.map((v) => ({ id: uid(), ...v }));

/* ---------- storage ---------- */
async function load() {
  const data = await chrome.storage.local.get(["viewports", "options"]);
  state.viewports = Array.isArray(data.viewports) && data.viewports.length ? data.viewports : withIds(DEFAULT_VIEWPORTS);
  state.options = { ...DEFAULT_OPTIONS, ...(data.options || {}) };
}
function save() { return chrome.storage.local.set({ viewports: state.viewports, options: state.options }); }

/* ---------- active tab ---------- */
async function loadActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;
  if (tab && tab.url) {
    try { $("#page-host").textContent = new URL(tab.url).host || tab.title || tab.url; }
    catch { $("#page-host").textContent = tab.title || ""; }
  }
}
const RESTRICTED = /^(chrome|edge|brave|about|devtools|view-source|chrome-extension|moz-extension):|^https?:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/i;
// Only http(s) can be captured (background.js refuses anything else), so file:, data:,
// blob: etc. must disable the button here rather than fail after the results tab opens.
function isCapturableUrl(url) { return !!url && /^https?:\/\//i.test(url) && !RESTRICTED.test(url); }
function tabIsCapturable() { return !!activeTab && isCapturableUrl(activeTab.url); }

/* ---------- viewport list ---------- */
function enabledViewports() { return state.viewports.filter((v) => v.enabled); }

function renderViewports() {
  const listEl = $("#viewport-list");
  listEl.innerHTML = "";
  if (!state.viewports.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "No viewports. Add one below or reset to defaults.";
    listEl.appendChild(li);
  }
  for (const vp of state.viewports) {
    const li = document.createElement("li");
    li.className = "vp-item";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !!vp.enabled;
    cb.addEventListener("change", () => { vp.enabled = cb.checked; save(); updateCount(); });

    const meta = document.createElement("div");
    meta.className = "vp-meta";
    const name = document.createElement("div");
    name.className = "vp-name";
    name.textContent = vp.name;
    const dims = document.createElement("div");
    dims.className = "vp-dims";
    dims.innerHTML = `${vp.width} × ${vp.height}` +
      (vp.scale && vp.scale !== 1 ? ` <span class="tag">@${vp.scale}x</span>` : "") +
      (vp.mobile ? ` <span class="tag">mobile</span>` : "");
    meta.append(name, dims);

    const del = document.createElement("button");
    del.className = "vp-delete";
    del.type = "button";
    del.title = "Remove";
    del.textContent = "×";
    del.addEventListener("click", () => {
      state.viewports = state.viewports.filter((v) => v.id !== vp.id);
      save(); renderViewports();
    });

    li.append(cb, meta, del);
    listEl.appendChild(li);
  }
  updateCount();
}

function updateCount() {
  const n = enabledViewports().length;
  $("#count-badge").textContent = String(n);
  $("#capture").disabled = n === 0 || !tabIsCapturable();
}

function setStatus(text, isError) {
  const el = $("#status");
  el.hidden = false;
  el.textContent = text;
  el.className = "status-text" + (isError ? " error" : "");
}

/* ---------- wire up ---------- */
function wireUp() {
  document.querySelectorAll('input[name="imgformat"]').forEach((r) => {
    r.checked = r.value === state.options.imageFormat;
    r.addEventListener("change", () => {
      if (!r.checked) return;
      state.options.imageFormat = r.value;
      $("#quality-group").hidden = r.value !== "jpeg";
      save();
    });
  });
  $("#quality-group").hidden = state.options.imageFormat !== "jpeg";
  const q = $("#quality");
  q.value = state.options.quality;
  $("#quality-val").textContent = state.options.quality;
  q.addEventListener("input", () => { $("#quality-val").textContent = q.value; });
  q.addEventListener("change", () => { state.options.quality = parseInt(q.value, 10); save(); });

  // Export format is chosen on the results page (not here); state.options.format is
  // just the initial value passed along in the job.

  const fp = $("#full-page");
  fp.checked = !!state.options.fullPage;
  fp.addEventListener("change", () => { state.options.fullPage = fp.checked; save(); });

  // Color scheme: "auto" follows the browser/OS; light/dark force prefers-color-scheme.
  if (!COLOR_SCHEMES.includes(state.options.colorScheme)) state.options.colorScheme = "auto";
  document.querySelectorAll('input[name="colorscheme"]').forEach((r) => {
    r.checked = r.value === state.options.colorScheme;
    r.addEventListener("change", () => { if (r.checked) { state.options.colorScheme = r.value; save(); } });
  });

  const hc = $("#hide-cookies");
  hc.checked = state.options.hideCookies !== false;
  hc.addEventListener("change", () => { state.options.hideCookies = hc.checked; save(); });

  const hf = $("#hide-floating");
  hf.checked = state.options.hideFloating !== false;
  hf.addEventListener("change", () => { state.options.hideFloating = hf.checked; save(); });

  const hide = $("#hide-selectors");
  hide.value = state.options.hideSelectors || "";
  hide.addEventListener("input", () => { state.options.hideSelectors = hide.value; save(); });

  $("#select-all").addEventListener("click", () => { state.viewports.forEach((v) => (v.enabled = true)); save(); renderViewports(); });
  $("#select-none").addEventListener("click", () => { state.viewports.forEach((v) => (v.enabled = false)); save(); renderViewports(); });
  $("#reset-defaults").addEventListener("click", () => { state.viewports = withIds(DEFAULT_VIEWPORTS); save(); renderViewports(); });

  $("#add-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const width = parseInt($("#vp-width").value, 10);
    const height = parseInt($("#vp-height").value, 10);
    if (!width || !height) return;
    state.viewports.push({
      id: uid(),
      name: $("#vp-name").value.trim() || "Custom",
      width: Math.min(10000, Math.max(50, width)),
      height: Math.min(10000, Math.max(50, height)),
      scale: Math.min(5, Math.max(1, parseFloat($("#vp-scale").value) || 1)),
      mobile: $("#vp-mobile").checked,
      enabled: true,
    });
    save(); renderViewports();
    e.target.reset();
    $("#vp-scale").value = "1";
    $("#add-details").open = true;
  });

  $("#capture").addEventListener("click", startCapture);
}

/* ---------- launch capture ---------- */
// Remove any job that was never opened (results page deletes its own on load).
async function pruneOldJobs() {
  const all = await chrome.storage.local.get(null);
  const now = Date.now();
  const stale = Object.keys(all).filter(
    (k) => k.startsWith("vs-job-") && now - ((all[k] && all[k].ts) || 0) > 5 * 60 * 1000
  );
  if (stale.length) await chrome.storage.local.remove(stale);
}

async function startCapture() {
  const viewports = enabledViewports();
  if (!viewports.length) return;
  if (!tabIsCapturable()) { setStatus("Open a normal web page (http/https) to capture it.", true); return; }

  // Each capture gets its own id so multiple pages can run independently and a
  // refresh of a results tab doesn't start a new capture.
  const jobId = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
  const job = {
    tabId: activeTab.id,
    url: activeTab.url,
    title: activeTab.title || "",
    viewports,
    options: {
      fullPage: state.options.fullPage,
      imageFormat: state.options.imageFormat,
      quality: state.options.quality,
      format: state.options.format,
      hideSelectors: state.options.hideSelectors || "",
      hideCookies: state.options.hideCookies !== false,
      hideFloating: state.options.hideFloating !== false,
      colorScheme: state.options.colorScheme,
    },
    ts: Date.now(),
  };
  await pruneOldJobs();
  await chrome.storage.local.set({ [`vs-job-${jobId}`]: job });
  await chrome.tabs.create({ url: chrome.runtime.getURL(`results.html?job=${jobId}`) });
  window.close();
}

/* ---------- init ---------- */
(async function init() {
  await Promise.all([load(), loadActiveTab()]);
  renderViewports();
  wireUp();
  updateCount();
  if (!tabIsCapturable()) setStatus("Open a normal web page (http/https) to capture it.", true);
})();
