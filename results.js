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

/* ---------- views ---------- */
function show(which) {
  $("#capturing").hidden = which !== "capturing";
  $("#error-state").hidden = which !== "error";
  $("#results").hidden = which !== "results";
}
function setProgress(pct, text) {
  $("#progress-bar").style.width = `${Math.round(pct)}%`;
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
    if (!msg || msg.type !== "vs-progress") return;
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
      url: job.url,
      viewports: job.viewports,
      options: job.options,
    });
    if (!resp || !resp.ok) throw new Error((resp && resp.error) || "Capture failed");

    state.shots = resp.shots.map((s) => ({
      ...s, id: uid(),
      filename: cleanName(`${s.vpName}_${s.width}x${s.height}`),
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
function includedShots() { return state.shots.filter((s) => s.include); }
function updateInclCount() {
  const n = includedShots().length;
  $("#incl-badge").textContent = String(n);
  $("#download").disabled = n === 0;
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
    vp.innerHTML = `<b>${s.vpName}</b> · ${s.width}×${s.height}` +
      (clamped ? ` <span class="tag" title="Captured at the browser's minimum window width">≈${s.cssWidth}px actual</span>` : "");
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
async function buildPdf(included, baseName) {
  const { PDFDocument } = PDFLib;
  const doc = await PDFDocument.create();
  for (const s of included) {
    const bytes = b64ToBytes(s.base64);
    const img = s.mime === "image/jpeg" ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
    const page = doc.addPage([img.width, img.height]);
    page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  }
  const bytes = await doc.save();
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
  const included = includedShots();
  if (!included.length) return;
  const btn = $("#download");
  btn.disabled = true;
  const status = $("#download-status");
  status.hidden = false;
  status.className = "status-text";
  status.textContent = "Packaging…";

  try {
    const baseName = `tabbyshot-${state.host}-${timestamp()}`;
    let files;
    if (state.format === "images") files = buildImages(included, baseName);
    else if (state.format === "pdf") files = await buildPdf(included, baseName);
    else files = await buildZip(included, baseName);

    for (const f of files) await triggerDownload(f.url, f.filename);

    const label = state.format === "images" ? `${included.length} image${included.length === 1 ? "" : "s"}` : state.format.toUpperCase();
    status.className = "status-text done";
    status.textContent = `Saved ${label} to your Downloads.`;
  } catch (err) {
    status.className = "status-text error";
    status.textContent = err && err.message ? err.message : String(err);
  } finally {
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
