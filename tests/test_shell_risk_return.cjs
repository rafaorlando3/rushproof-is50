"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const baseDir = path.join(__dirname, "..");
const shellSrc = fs.readFileSync(path.join(baseDir, "operator/shell.js"), "utf8");

const KEY = "rp.monday.risk.v1";
const ORDER_ID = "f1a46627-1111-4111-8111-111111111111";
const SHA = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";

function makeNode(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    id: "",
    href: "",
    hidden: false,
    open: false,
    textContent: "",
    innerHTML: "",
    offsetHeight: 56,
    scrollWidth: 100,
    clientWidth: 100,
    dataset: {},
    children: [],
    parentElement: null,
    style: {
      props: {},
      setProperty(k, v) { this.props[k] = v; },
      removeProperty(k) { delete this.props[k]; },
    },
    classList: {
      add(...xs) { xs.forEach((x) => classes.add(x)); },
      remove(...xs) { xs.forEach((x) => classes.delete(x)); },
      contains(x) { return classes.has(x); },
    },
    get className() { return [...classes].join(" "); },
    set className(v) {
      classes.clear();
      String(v || "").split(/\s+/).filter(Boolean).forEach((x) => classes.add(x));
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    append(...items) {
      for (const item of items) {
        if (item && typeof item === "object") {
          item.parentElement = this;
          this.children.push(item);
        }
      }
    },
    prepend(...items) {
      for (const item of items.reverse()) {
        if (item && typeof item === "object") {
          item.parentElement = this;
          this.children.unshift(item);
        }
      }
    },
    after(...items) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      this.parentElement.children.splice(idx + 1, 0, ...items);
      items.forEach((x) => { if (x && typeof x === "object") x.parentElement = this.parentElement; });
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch(ev, eventObj = {}) {
      const e = {
        defaultPrevented: false,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault() { this.defaultPrevented = true; },
        ...eventObj,
      };
      for (const fn of listeners.get(ev) || []) fn(e);
      return e;
    },
    getBoundingClientRect() { return { left: 10, right: 90, height: 48 }; },
    querySelector(sel) {
      if (sel === ".topbar-inner") return this.children.find((c) => c.classList.contains("topbar-inner")) || null;
      if (sel === ".rp-back") return this.children.find((c) => c.classList.contains("rp-back")) || null;
      return null;
    },
    querySelectorAll() { return []; },
    contains() { return false; },
    focus() {},
  };
  return node;
}

function makeStorage(initial = {}, throwOn = null) {
  const map = new Map(Object.entries(initial));
  return {
    _map: map,
    getItem(k) {
      if (throwOn === "get" || throwOn === "all") throw new Error("SecurityError");
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (throwOn === "set" || throwOn === "all") throw new Error("SecurityError");
      map.set(k, String(v));
    },
    removeItem(k) {
      if (throwOn === "remove" || throwOn === "all") throw new Error("SecurityError");
      map.delete(k);
    },
  };
}

function bootShell({
  url = `http://127.0.0.1:8762/?case=${ORDER_ID}&from=monday`,
  referrer = "http://127.0.0.1:8762/monday.html",
  sessionInitial = {},
  sessionThrow = null,
  nowMs = 1_765_660_000_000,
} = {}) {
  const parsed = new URL(url);
  const body = makeNode("body");
  const header = makeNode("header");
  header.className = "topbar";
  const inner = makeNode("div");
  inner.className = "topbar-inner";
  header.append(inner);
  const main = makeNode("main");
  body.append(header, main);

  const docEl = makeNode("html");
  docEl.lang = "en";
  docEl.clientWidth = 1280;

  const sessionStorage = makeStorage({ "other.key": "keep", ...sessionInitial }, sessionThrow);
  const localStorage = makeStorage({ "rushproof-theme": "day" });

  let currentNow = nowMs;
  const FakeDate = class extends Date {
    static now() { return currentNow; }
  };

  const doc = {
    body,
    documentElement: docEl,
    referrer,
    createElement: (tag) => {
      const n = makeNode(tag);
      if (tag === "template") n.content = makeNode("fragment");
      return n;
    },
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector(sel) {
      if (sel === "header.topbar") return header;
      if (sel === "main") return main;
      if (sel === ".rp-back") return body.children.find((c) => c.classList.contains("rp-back")) || null;
      return null;
    },
    getElementById() { return null; },
    addEventListener() {},
  };

  const sandbox = {
    URL,
    URLSearchParams,
    Date: FakeDate,
    document: doc,
    location: {
      origin: parsed.origin,
      pathname: parsed.pathname,
      search: parsed.search,
      href: parsed.href,
    },
    sessionStorage,
    localStorage,
    addEventListener() {},
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(shellSrc, sandbox);
  const mondayBack = main.children.find((c) => c.dataset?.rpReturn === "monday") || null;

  return {
    mondayBack,
    sessionStorage,
    localStorage,
    advanceMs(ms) { currentNow += ms; },
  };
}

test("happy path: consumes out record on load and rewrites phase=back with original at on simple click", () => {
  const t0 = 1_765_660_000_000;
  const origAt = t0 - 5_000;
  const { mondayBack, sessionStorage, localStorage } = bootShell({
    nowMs: t0,
    sessionInitial: {
      [KEY]: JSON.stringify({ phase: "out", id: ORDER_ID, index: 15, snapshot: SHA, at: origAt }),
    },
  });

  assert.ok(mondayBack, "mondayBack link should exist");
  assert.equal(mondayBack.href, "/monday.html");
  assert.equal(sessionStorage._map.has(KEY), false, "shell must remove record on load");
  assert.equal(sessionStorage._map.get("other.key"), "keep");
  assert.equal(localStorage._map.has(KEY), false);

  const ev = mondayBack.dispatch("click");
  assert.equal(ev.defaultPrevented, false, "must preserve native link navigation");
  assert.equal(mondayBack.href, "/monday.html");

  const stored = JSON.parse(sessionStorage._map.get(KEY));
  assert.deepEqual(stored, {
    phase: "back",
    id: ORDER_ID,
    index: 15,
    snapshot: SHA,
    at: origAt,
  });
});

test("modifier clicks, non-primary button, or defaultPrevented do not rewrite phase=back", () => {
  const t0 = 1_765_660_000_000;
  const modifiers = [
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
    { button: 1 },
    { defaultPrevented: true },
  ];
  for (const mod of modifiers) {
    const { mondayBack, sessionStorage } = bootShell({
      nowMs: t0,
      sessionInitial: {
        [KEY]: JSON.stringify({ phase: "out", id: ORDER_ID, index: 12, snapshot: SHA, at: t0 - 1000 }),
      },
    });
    mondayBack.dispatch("click", mod);
    assert.equal(sessionStorage._map.has(KEY), false, JSON.stringify(mod));
  }
});

test("invalid referrer or non-root guided path removes key and fails closed", () => {
  const t0 = 1_765_660_000_000;
  const cases = [
    { name: "empty_referrer", referrer: "" },
    { name: "cross_origin", referrer: "https://other.example/monday.html" },
    { name: "wrong_path", referrer: "http://127.0.0.1:8762/queue.html" },
    { name: "triage_path", url: `http://127.0.0.1:8762/triage.html?case=${ORDER_ID}&from=monday` },
  ];
  for (const c of cases) {
    const { mondayBack, sessionStorage } = bootShell({
      nowMs: t0,
      url: c.url,
      referrer: c.referrer,
      sessionInitial: {
        [KEY]: JSON.stringify({ phase: "out", id: ORDER_ID, index: 12, snapshot: SHA, at: t0 - 1000 }),
      },
    });
    assert.equal(sessionStorage._map.has(KEY), false, c.name);
    mondayBack.dispatch("click");
    assert.equal(sessionStorage._map.has(KEY), false, c.name);
  }
});

test("malformed, wrong-id, future, or expired payloads fail closed", () => {
  const t0 = 1_765_660_000_000;
  const badValues = [
    "{not-json",
    JSON.stringify({ phase: "back", id: ORDER_ID, index: 12, snapshot: SHA, at: t0 - 1000 }),
    JSON.stringify({ phase: "out", id: "00000000-0000-4000-8000-000000000000", index: 12, snapshot: SHA, at: t0 - 1000 }),
    JSON.stringify({ phase: "out", id: ORDER_ID, index: -1, snapshot: SHA, at: t0 - 1000 }),
    JSON.stringify({ phase: "out", id: ORDER_ID, index: 1.5, snapshot: SHA, at: t0 - 1000 }),
    JSON.stringify({ phase: "out", id: ORDER_ID, index: 12, snapshot: "<bad>", at: t0 - 1000 }),
    JSON.stringify({ phase: "out", id: ORDER_ID, index: 12, snapshot: SHA, at: t0 + 1000 }),
    JSON.stringify({ phase: "out", id: ORDER_ID, index: 12, snapshot: SHA, at: t0 - 15 * 60 * 1000 - 1 }),
  ];
  for (const raw of badValues) {
    const { mondayBack, sessionStorage } = bootShell({
      nowMs: t0,
      sessionInitial: { [KEY]: raw },
    });
    assert.equal(sessionStorage._map.has(KEY), false);
    mondayBack.dispatch("click");
    assert.equal(sessionStorage._map.has(KEY), false);
  }

  // Valid at load (14 min old), expires after 2 more minutes before click
  const { mondayBack, sessionStorage, advanceMs } = bootShell({
    nowMs: t0,
    sessionInitial: {
      [KEY]: JSON.stringify({ phase: "out", id: ORDER_ID, index: 12, snapshot: SHA, at: t0 - 14 * 60 * 1000 }),
    },
  });
  advanceMs(2 * 60 * 1000);
  mondayBack.dispatch("click");
  assert.equal(sessionStorage._map.has(KEY), false, "expired before click must not write");
});

test("storage denied degrades cleanly without throwing and preserves mondayBack href", () => {
  const { mondayBack } = bootShell({ sessionThrow: "all" });
  assert.ok(mondayBack);
  assert.equal(mondayBack.href, "/monday.html");
  assert.doesNotThrow(() => mondayBack.dispatch("click"));
});
