"use strict";
/*
 * Waiting for the pictures of a page, without waiting long for one that never comes.
 * Shared by background.js (importScripts) and results.html (<script>).
 *
 * A single stuck picture keeps the page's "load" event from ever firing. So besides that
 * event, both engines watch the page from inside: as long as things keep arriving the wait
 * goes on, and when nothing has for PICTURE_IDLE_MS the capture goes ahead. What was given
 * up on is remembered for the rest of the capture, so the next sizes don't wait for it again.
 */
self.TABBYSHOT_PICTURE_IDLE_MS = 8000;

// Runs INSIDE the captured page (serialized by both engines), so it must stay self-contained.
//   phase "load": until the page has loaded, or only stuck things are left.
//   phase "shot": until the pictures in the shot are there (lazy ones start on scrolling).
//   known: keys of what was given up on before. shotHeight: CSS px, or 0 for the full page.
// Returns { quiet: ended because nothing more arrived, stuck: keys to add to `known`,
// missing: pictures the shot will lack (phase "shot") }.
// With an `id` it answers at once: "waiting", until a later call with the same id gets the
// result. chrome.scripting needs that, because Chrome holds back a page's load event for as
// long as a promise from an injected script is pending.
self.tabbyshotWaitPictures = function ({ id, phase, known, idleMs, maxMs, shotHeight }) {
  if (id) {
    let job = window.__tabbyshotWait;
    if (!job || job.id !== id) {
      job = window.__tabbyshotWait = { id, result: "waiting" };
      wait().then((r) => { job.result = r; }, () => { job.result = null; });
    }
    return job.result;
  }
  return wait();

  async function wait() {
    const QUIET_MS = 1000; // when only known stuck things are left
    const t0 = performance.now();
    const isKnown = new Set(known);
    const clean = (url) => { try { const u = new URL(url, document.baseURI); u.hash = ""; return u.href; } catch (e) { return ""; } };

    // Everything that has finished, failed ones too. An observer, because the plain list stops
    // at 250. Not the page's own data requests: some pages poll for ever.
    const finished = new Set();
    const note = (list) => { for (const e of list) if (!/^(xmlhttprequest|fetch|beacon)$/.test(e.initiatorType)) finished.add(clean(e.name)); };
    const watcher = new PerformanceObserver((l) => note(l.getEntries()));
    watcher.observe({ type: "resource", buffered: true });

    // The same picture at every size, though srcset may pick another file.
    const keyOf = (img) => {
      const from = [...(img.parentElement && img.parentElement.localName === "picture" ? img.parentElement.children : [img])];
      return "img " + (from.map((e) => `${e.getAttribute("srcset") || ""} ${e.getAttribute("src") || ""}`).join(" ").trim() || img.currentSrc);
    };
    const pictures = () => [...document.images].filter((i) => !i.complete).map((i) => ({ el: i, key: keyOf(i), partly: i.naturalWidth > 0 }));
    const backgrounds = () => {
      const out = [];
      for (const el of document.body ? document.body.getElementsByTagName("*") : []) {
        const css = getComputedStyle(el).backgroundImage;
        if (!css.includes("url(") || !el.getClientRects().length) continue;
        for (const m of css.matchAll(/url\("((?:[^"\\]|\\.)*)"\)/g)) {
          const url = clean(m[1]);
          if (/^https?:/.test(url) && !finished.has(url)) out.push({ el, key: "bg " + url });
        }
      }
      return out;
    };
    // Scripts and styles can change the whole page, so they get the full wait.
    const code = () => [...document.querySelectorAll("script[src],link[rel~=stylesheet][href]")]
      .map((el) => clean(el.src || el.href)).filter((url) => /^https?:/.test(url) && !finished.has(url)).map((url) => ({ key: "code " + url, code: true }));
    const frames = () => [...document.querySelectorAll("iframe[src]:not([loading=lazy])")]
      .map((el) => clean(el.src)).filter((url) => /^https?:/.test(url) && !finished.has(url)).map((url) => ({ key: "frame " + url }));

    // Of these, the ones a shot would show: not hidden, not clipped away, not a tracking pixel.
    const inShot = async (items) => {
      items = items.filter(({ el }) => {
        const r = el.getBoundingClientRect(), dot = (n) => /^[01](px)?$/.test(el.getAttribute(n) || "");
        return el.getClientRects().length && getComputedStyle(el).visibility !== "hidden" &&
          !(dot("width") || dot("height")) && !(r.width > 0 && r.width <= 2 && r.height <= 2);
      });
      if (!items.length) return items;
      const below = shotHeight ? Math.max(0, Math.round(shotHeight - innerHeight)) : 1000000;
      const seen = await new Promise((resolve) => {
        const io = new IntersectionObserver((list) => { io.disconnect(); resolve(new Set(list.filter((e) => e.isIntersecting).map((e) => e.target))); },
          { root: document, rootMargin: `0px 0px ${below}px 0px` });
        for (const el of new Set(items.map((i) => i.el))) io.observe(el);
        setTimeout(() => resolve(new Set(items.map((i) => i.el))), 1000);
      });
      return items.filter((i) => seen.has(i.el));
    };

    let left = [], last = t0, before = "", quiet = false;
    for (;;) {
      note(watcher.takeRecords());
      if (phase === "load") {
        if (document.readyState === "complete") { left = []; break; }
        left = pictures().filter((i) => i.el.loading !== "lazy");
        // Looking through the whole page costs more, so only when no picture explains the wait.
        if (left.every((i) => isKnown.has(i.key))) left.push(...backgrounds(), ...frames());
        left.push(...code());
        if (!left.length) left = [{ key: "other" }];
      } else {
        left = await inShot(pictures());
        if (left.every((i) => isKnown.has(i.key))) break;
      }
      const now = performance.now();
      const state = [finished.size, left.length, left.filter((i) => i.partly).length].join();
      if (state !== before) { before = state; last = now; }
      if (now - t0 >= maxMs) break;
      const fresh = left.filter((i) => !isKnown.has(i.key));
      const nav = performance.getEntriesByType("navigation")[0];
      const running = phase === "load" && !(nav && nav.domContentLoadedEventEnd > 0);
      // A picture that has partly arrived is still coming, but its progress can't be seen.
      const patient = running || (phase === "load" && fresh.some((i) => i.code || i.partly));
      if (!patient && now - last >= (fresh.length ? idleMs : QUIET_MS)) { quiet = true; break; }
      await new Promise((r) => setTimeout(r, 150));
    }
    watcher.disconnect();
    if (phase === "load") {
      // Out of time while pictures still came in: they get another chance, see phase "shot".
      return { quiet, stuck: left.filter((i) => quiet || !i.el).map((i) => i.key), missing: 0 };
    }
    const bg = known.some((k) => k.startsWith("bg ")) ? await inShot(backgrounds().filter((i) => isKnown.has(i.key))) : [];
    return { quiet, stuck: left.map((i) => i.key), missing: new Set([...left, ...bg].map((i) => i.el)).size };
  }
};

// Waits for `loaded` (a promise for the load event or its timeout) or until `look` (runs
// tabbyshotWaitPictures, phase "load") says that nothing more is coming. `look` starts again
// when the page moves on to its next address. Adds to `known`; true when it ended early.
self.tabbyshotUntilLoaded = async function (loaded, look, known) {
  let over = false;
  const end = loaded.then(() => { over = true; return null; });
  while (!over) {
    const r = await Promise.race([end, look().catch(() => null)]);
    if (r) {
      for (const k of r.stuck) known.add(k);
      return r.quiet;
    }
    await Promise.race([end, new Promise((done) => setTimeout(done, 200))]);
  }
  return false;
};
