"use strict";
/*
 * Minimal test harness: loads the extension's plain scripts into a Node `vm` context with
 * an in-memory `chrome.*` stub and a tiny fake DOM. No dependencies — run with
 *   node --test test/
 * Top-level `const`/`let` in the loaded scripts share the context's global lexical scope,
 * so tests read them with `ctx.eval("name")`.
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");

function event() {
  const listeners = [];
  return {
    listeners,
    addListener: (f) => listeners.push(f),
    removeListener: (f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); },
    fire: (...a) => listeners.map((f) => f(...a)),
  };
}

// Callback-style chrome API helper: supports both callback and promise call styles.
function api(impl) {
  return (...args) => {
    const cb = typeof args[args.length - 1] === "function" ? args.pop() : null;
    const p = Promise.resolve().then(() => impl(...args));
    if (!cb) return p;
    p.then((v) => { chrome_.runtime.lastError = undefined; cb(v); },
      (e) => { chrome_.runtime.lastError = { message: e.message }; cb(undefined); chrome_.runtime.lastError = undefined; });
    return undefined;
  };
}
let chrome_ = null;

function makeChrome(overrides = {}) {
  const local = {}, session = {};
  const area = (store) => ({
    get: async (keys) => {
      if (keys == null) return { ...store };
      const ks = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of ks) if (k in store) out[k] = store[k];
      return out;
    },
    set: async (obj) => { Object.assign(store, JSON.parse(JSON.stringify(obj))); },
    remove: async (keys) => { for (const k of [].concat(keys)) delete store[k]; },
    _store: store,
  });
  let sessionRules = [];
  const sent = [], commands = [];
  const chrome = {
    runtime: {
      id: "abcdefghijklmnopabcdefghijklmnop",
      lastError: undefined,
      getURL: (p) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${p}`,
      sendMessage: async (msg) => { sent.push(msg); return chrome._onSend ? chrome._onSend(msg) : undefined; },
      onMessage: event(),
      _sent: sent,
    },
    storage: { local: area(local), session: area(session) },
    tabs: {
      create: api(async (props) => ({ id: 77, ...props })),
      remove: api(async () => {}),
      get: api(async (id) => ({ id, status: "complete" })),
      query: async () => [],
      update: async () => ({}),
      getCurrent: async () => ({ id: 5, windowId: 1, active: true }),
      captureVisibleTab: api(async () => "data:image/png;base64,AAAA"),
      onRemoved: event(),
      onUpdated: event(),
    },
    debugger: {
      attach: api(async () => {}),
      detach: api(async () => {}),
      sendCommand: api(async (target, method, params) => { commands.push({ method, params }); return chrome._onCommand ? chrome._onCommand(method, params) : {}; }),
      onEvent: event(),
      onDetach: event(),
      _commands: commands,
    },
    declarativeNetRequest: {
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        sessionRules = sessionRules.filter((r) => !removeRuleIds.includes(r.id)).concat(JSON.parse(JSON.stringify(addRules)));
      },
      getSessionRules: async () => JSON.parse(JSON.stringify(sessionRules)),
    },
    cookies: { getAll: async () => [] },
    scripting: { executeScript: async () => [{ result: null }] },
    webNavigation: { getAllFrames: async () => [] },
    downloads: { download: api(async () => 1), onChanged: event() },
  };
  for (const [k, v] of Object.entries(overrides)) Object.assign(chrome[k], v);
  chrome_ = chrome;
  return chrome;
}

/* ---------- fake DOM ---------- */
function makeElement(tag) {
  const listeners = {};
  const styleLog = [];
  const style = new Proxy({}, { set(t, k, v) { t[k] = v; styleLog.push([k, v]); return true; } });
  const classes = new Set();
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    children: [], style, _styleLog: styleLog, _innerHTMLLog: [],
    hidden: false, value: "", checked: false, disabled: false, title: "", type: "", className: "",
    _text: "",
    get textContent() { return this._text + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); },
    set textContent(v) { this._text = String(v); this.children = []; },
    get innerHTML() { return this._html || ""; },
    set innerHTML(v) { this._html = String(v); this._innerHTMLLog.push(String(v)); this.children = []; this._text = ""; },
    classList: {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => { const want = on === undefined ? !classes.has(c) : on; if (want) classes.add(c); else classes.delete(c); return want; },
    },
    append(...nodes) { this.children.push(...nodes); },
    appendChild(n) { this.children.push(n); return n; },
    addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
    removeEventListener() {},
    dispatch(t, e = {}) { (listeners[t] || []).forEach((f) => f({ target: el, preventDefault() {}, ...e })); },
    getContext: () => ({ drawImage() {}, fillRect() {}, fillStyle: "" }),
    toBlob: (cb) => cb({ size: 1 }),
    reset() {},
    clientWidth: 1280, clientHeight: 800, offsetHeight: 64,
  };
  return el;
}

// Radio groups present in popup.html / results.html, by input name.
const RADIOS = { imgformat: ["png", "jpeg"], colorscheme: ["auto", "light", "dark"], format: ["images", "zip", "pdf"] };

function makeDocument() {
  const byQuery = new Map();
  const lists = new Map();
  return {
    _byQuery: byQuery,
    querySelector(sel) { if (!byQuery.has(sel)) byQuery.set(sel, makeElement("div")); return byQuery.get(sel); },
    querySelectorAll(sel) {
      if (!lists.has(sel)) {
        const m = /^input\[name="([^"]+)"\]$/.exec(sel);
        lists.set(sel, m && RADIOS[m[1]] ? RADIOS[m[1]].map((v) => Object.assign(makeElement("input"), { type: "radio", value: v })) : []);
      }
      return lists.get(sel);
    },
    createElement: (t) => makeElement(t),
    getElementById(id) { return this.querySelector("#" + id); },
  };
}

// Load one or more repo scripts (in order) into a fresh context.
function load(files, { chrome = makeChrome(), dom = false, extras = {}, fastTimers = true } = {}) {
  const realSetTimeout = setTimeout;
  const ctx = {
    console, URL, URLSearchParams, Blob, TextEncoder, atob, btoa, Promise,
    setTimeout: fastTimers ? (f, _ms, ...a) => realSetTimeout(f, 0, ...a) : setTimeout,
    clearTimeout,
    chrome,
    location: { search: "" },
    ...extras,
  };
  ctx.self = ctx;
  ctx.importScripts = (...names) => { for (const n of names) vm.runInContext(fs.readFileSync(path.join(ROOT, n), "utf8"), ctx, { filename: n }); };
  if (dom) {
    ctx.document = makeDocument();
    ctx.window = { close() { ctx._closed = true; }, addEventListener() {}, devicePixelRatio: 1, innerWidth: 1280, innerHeight: 800 };
  }
  vm.createContext(ctx);
  for (const f of [].concat(files)) vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f });
  ctx.eval = (code) => vm.runInContext(code, ctx);
  return ctx;
}

const tick = (n = 5) => new Promise((r) => { let i = 0; const step = () => (++i >= n ? r() : setImmediate(step)); setImmediate(step); });

module.exports = { load, makeChrome, makeElement, tick, ROOT };
