"use strict";

/* ============================================================
 * Tabbyshot — the viewport list: defaults, and its export/import file.
 * Shared by the popup and the "Export or import sizes" page.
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

const uid = () => `vp_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const withIds = (vps) => vps.map((v) => ({ id: uid(), ...v }));

async function loadViewports() {
  const { viewports } = await chrome.storage.local.get("viewports");
  return Array.isArray(viewports) && viewports.length ? viewports : withIds(DEFAULT_VIEWPORTS);
}

/* ---------- export / import file ---------- */
const SIZES_APP = "Tabbyshot", SIZES_VERSION = 1;
const SIZES_MAX_BYTES = 256 * 1024;
const SIZES_MAX = 200; // sizes in a file, and in the list after an import
const NAME_MAX = 40;   // the name, width, height and scale limits are those of the popup's form

const sizeFields = ({ name, width, height, scale, mobile, enabled }) =>
  ({ name, width, height, scale: scale || 1, mobile: !!mobile, enabled: !!enabled });

function exportSizes(viewports) {
  return JSON.stringify({ app: SIZES_APP, version: SIZES_VERSION, viewports: viewports.map(sizeFields) }, null, 2) + "\n";
}

// Reads an exported file. Throws an Error with a message for the user when anything is wrong:
// a file is taken completely or not at all. Only the known fields are copied over.
function parseSizes(text) {
  let data;
  try { data = JSON.parse(String(text).replace(/^\uFEFF/, "")); }
  catch { throw new Error("This file is damaged or isn't a JSON file."); }
  if (!data || typeof data !== "object" || data.app !== SIZES_APP || !Array.isArray(data.viewports)) {
    throw new Error("This isn't a file with Tabbyshot sizes.");
  }
  if (data.version !== SIZES_VERSION) {
    throw new Error(data.version > SIZES_VERSION
      ? "This file comes from a newer Tabbyshot. Update Tabbyshot and try again."
      : "This isn't a file with Tabbyshot sizes.");
  }
  if (!data.viewports.length) throw new Error("There are no sizes in this file.");
  if (data.viewports.length > SIZES_MAX) throw new Error(`This file has more than ${SIZES_MAX} sizes.`);
  return data.viewports.map((v, i) => {
    const bad = (what) => new Error(`Size ${i + 1} in this file ${what}.`);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("is damaged");
    const name = typeof v.name === "string" ? v.name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
    if (!name) throw bad("has no name");
    if (name.length > NAME_MAX) throw bad(`has a name longer than ${NAME_MAX} characters`);
    for (const side of ["width", "height"]) {
      if (!Number.isInteger(v[side]) || v[side] < 50 || v[side] > 10000) throw bad(`needs a ${side} from 50 to 10000`);
    }
    const { scale = 1, mobile = false, enabled = true } = v;
    if (typeof scale !== "number" || !(scale >= 1 && scale <= 5)) throw bad("needs a scale from 1 to 5");
    if (typeof mobile !== "boolean" || typeof enabled !== "boolean") throw bad("is damaged");
    return sizeFields({ name, width: v.width, height: v.height, scale, mobile, enabled });
  });
}

// Importing only ever adds: the current sizes stay as they are, and a size that is already
// there (whether ticked or not) is skipped.
function addSizes(current, incoming) {
  const key = (v) => { const { enabled, ...rest } = sizeFields(v); return JSON.stringify(rest); };
  const have = new Set(current.map(key));
  const fresh = incoming.filter((v) => { const k = key(v); return !have.has(k) && !!have.add(k); });
  if (fresh.length && current.length + fresh.length > SIZES_MAX) {
    throw new Error(`That would make more than ${SIZES_MAX} sizes. Remove some first.`);
  }
  return { viewports: [...current, ...withIds(fresh)], added: fresh.length, skipped: incoming.length - fresh.length };
}
