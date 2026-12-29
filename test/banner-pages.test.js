"use strict";
/*
 * Banner hiding on small local pages (test/pages) that copy the structure of real sites
 * where it once failed. Layout and CSP need a real browser, so this drives an installed
 * Chrome headless with a throwaway profile, and is skipped when there is none
 * (set CHROME=/path/to/chrome to choose one).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const CHROME = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome", "/usr/bin/chromium",
].find((p) => p && fs.existsSync(p));
const PAGES = path.join(__dirname, "pages");

for (const file of fs.readdirSync(PAGES).filter((f) => f.endsWith(".html"))) {
  test(`banner page: ${file}`, { skip: !CHROME && "no Chrome found" }, async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tabbyshot-test-"));
    try {
      const dom = await new Promise((resolve, reject) => execFile(CHROME, [
        "--headless", "--disable-gpu", "--no-first-run", "--window-size=1200,800",
        `--user-data-dir=${profile}`, "--dump-dom", pathToFileURL(path.join(PAGES, file)).href,
      ], { timeout: 30000 }, (e, out) => (e ? reject(e) : resolve(out))));
      const m = /<title>RESULT (.*?)<\/title>/.exec(dom);
      assert.ok(m, "page did not report a result");
      assert.deepEqual(JSON.parse(m[1]), []);
    } finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); }
  });
}
