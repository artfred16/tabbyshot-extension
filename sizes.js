"use strict";

/* Export or import the viewport list. A tab, not the popup: a file window can close the popup,
 * and the import would be lost with it. */

const $ = (s) => document.querySelector(s);

function say(text, isError) {
  const el = $("#sizes-status");
  el.textContent = text;
  el.className = "status" + (isError ? " error" : "");
}
const sizes = (n) => `${n} size${n === 1 ? "" : "s"}`;

async function showCount() {
  $("#sizes-count").textContent = `You have ${sizes((await loadViewports()).length)} now.`;
}

async function exportFile() {
  const list = await loadViewports();
  const url = URL.createObjectURL(new Blob([exportSizes(list)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "tabbyshot-sizes.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  say(`Exported ${sizes(list.length)}.`);
}

async function importFile(file) {
  try {
    if (file.size > SIZES_MAX_BYTES) throw new Error("This file is too big to be a file with Tabbyshot sizes.");
    const incoming = parseSizes(await file.text());
    const { viewports, added, skipped } = addSizes(await loadViewports(), incoming);
    if (added) await chrome.storage.local.set({ viewports });
    const had = skipped ? ` ${sizes(skipped)} you already had ${skipped === 1 ? "was" : "were"} skipped.` : "";
    say(added ? `Added ${sizes(added)}.${had}` : "Nothing to add: you already have every size in this file.");
    await showCount();
  } catch (e) {
    say(`${(e && e.message) || "The file could not be read."} Your sizes were not changed.`, true);
  }
}

$("#export-sizes").addEventListener("click", exportFile);
$("#import-sizes").addEventListener("click", () => $("#sizes-file").click());
$("#sizes-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (file) await importFile(file);
  e.target.value = ""; // so the same file can be chosen again
});
showCount();
