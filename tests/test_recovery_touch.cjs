"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const RECOVERY_SRC = fs.readFileSync(
  path.join(__dirname, "..", "operator", "recovery.js"),
  "utf8"
);

function makeStyle() {
  const props = new Map();
  return {
    getPropertyValue(k) { return props.get(k)?.val || ""; },
    getPropertyPriority(k) { return props.get(k)?.prio || ""; },
    setProperty(k, v, p = "") { if (v) props.set(k, { val: v, prio: p }); else props.delete(k); },
    removeProperty(k) { props.delete(k); },
  };
}

function makeEl(id = "") {
  const attrs = new Map();
  const classes = new Set();
  return {
    id,
    hidden: false,
    open: false,
    disabled: false,
    tabIndex: 0,
    textContent: "",
    className: "",
    isConnected: true,
    dataset: {},
    style: makeStyle(),
    children: [],
    get firstChild() { return this.children[0] || null; },
    classList: {
      add(...cs) { cs.forEach((c) => classes.add(c)); },
      remove(...cs) { cs.forEach((c) => classes.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains(c) { return classes.has(c); },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
    append(...cs) { this.children.push(...cs); },
    replaceChildren(...cs) { this.children = cs; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
    closest(sel) {
      if (sel === "#receiving-horizon[open]" && this._inReceiving) return this;
      return null;
    },
    getBoundingClientRect() {
      return this._rect || { top: 240, bottom: 288, height: 48 };
    },
    focus() {},
  };
}

function createHarness() {
  const winListeners = new Map();
  const docListeners = new Map();
  const rafs = new Map();
  let nextRaf = 1;
  let resolveFetch = null;
  let rejectFetch = null;
  const scrollCalls = [];

  const elsById = new Map();
  const getEl = (id) => {
    if (!elsById.has(id)) elsById.set(id, makeEl(id));
    return elsById.get(id);
  };

  const pickLock = getEl("pick-lock");
  pickLock._inReceiving = true;
  pickLock._rect = { top: 240, bottom: 288, height: 48 };

  const workspace = getEl("recovery-workspace");
  workspace.classList.add("hidden");
  const origRemove = workspace.classList.remove.bind(workspace.classList);
  workspace.classList.remove = (...cs) => {
    origRemove(...cs);
    if (cs.includes("hidden")) {
      // Simulate late workspace expansion pushing #pick-lock down by 2400px.
      pickLock._rect = { top: pickLock._rect.top + 2400, bottom: pickLock._rect.bottom + 2400, height: 48 };
    }
  };

  const rootStyle = makeStyle();
  const rootEl = { style: rootStyle };

  const doc = {
    readyState: "complete",
    activeElement: pickLock,
    scrollingElement: rootEl,
    documentElement: rootEl,
    body: makeEl("body"),
    getElementById: getEl,
    createElement: (tag) => makeEl(tag),
    createTextNode: (t) => ({ textContent: t }),
    querySelector(sel) {
      if (sel === ".topbar") return { getBoundingClientRect: () => ({ top: 0, bottom: 64, height: 64 }) };
      if (sel === ".rp-tabbar") return { getBoundingClientRect: () => ({ top: 760, bottom: 844, height: 84 }) };
      return null;
    },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) { docListeners.get(ev)?.delete(fn); },
  };

  const win = {
    location: { search: "", hash: "#receiving-horizon", pathname: "/recovery.html" },
    innerHeight: 844,
    scrollY: 320,
    scrollBy(opts) {
      scrollCalls.push(opts);
      pickLock._rect = {
        top: pickLock._rect.top - opts.top,
        bottom: pickLock._rect.bottom - opts.top,
        height: 48,
      };
    },
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) { winListeners.get(ev)?.delete(fn); },
    requestAnimationFrame(fn) {
      const id = nextRaf++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) { rafs.delete(id); },
  };

  const payload = {
    scenarios: [
      {
        id: "demo",
        title: "Demo",
        origin: "snapshot_only",
        simulation: {
          schema_version: 1,
          mode: "simulation",
          status: "recoverable",
          order_id: "o1",
          proposal_kind: "reallocate",
          proposal: {},
          reason: "ok",
          before: {},
          after: {},
          same_input_fefo: {},
          recovered_order_ids: [],
          displaced_order_ids: [],
          protected_order_ids: [],
          violations: [],
          snapshot_sha256: "a".repeat(64),
          simulation_sha256: "b".repeat(64),
        },
      },
    ],
  };

  const sandbox = {
    window: win,
    document: doc,
    location: win.location,
    URLSearchParams,
    AbortController,
    Intl,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    getComputedStyle: () => ({ position: "fixed" }),
    fetch: () => new Promise((res, rej) => { resolveFetch = res; rejectFetch = rej; }),
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(RECOVERY_SRC, sandbox);

  const emitTouch = (type, touches) => {
    let prevented = false;
    const ev = { touches, preventDefault() { prevented = true; } };
    for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
    assert.strictEqual(prevented, false, `Must never call preventDefault on ${type}`);
  };

  const completeLoad = async () => {
    resolveFetch({ ok: true, status: 200, text: async () => JSON.stringify(payload) });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };

  const failLoad = async () => {
    rejectFetch(new Error("network down"));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };

  const flushRafs = () => {
    while (rafs.size > 0) {
      const entries = [...rafs.entries()];
      rafs.clear();
      for (const [, fn] of entries) fn();
    }
  };

  return { win, doc, pickLock, rootStyle, scrollCalls, winListeners, emitTouch, completeLoad, failLoad, flushRafs };
}

test("same-touch reversal (190 -> 430 -> 195) restores overflow-anchor and keeps #pick-lock anchored", async () => {
  const h = createHarness();
  h.emitTouch("touchstart", [{ identifier: 1, clientX: 180, clientY: 190 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 430 }]);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "none");

  // Reverse back to 195 without lifting finger and without crossing 190
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 195 }]);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");

  await h.completeLoad();
  assert.strictEqual(h.scrollCalls.length, 1);
  assert.ok(Math.abs(h.pickLock.getBoundingClientRect().top - 240) <= 2);
  assert.strictEqual(h.winListeners.get("touchmove")?.size || 0, 0);
});

test("simple upward touch (190 -> 430) keeps overflow-anchor none during repaint and does not steal scroll", async () => {
  const h = createHarness();
  h.emitTouch("touchstart", [{ identifier: 1, clientX: 180, clientY: 190 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 430 }]);
  h.emitTouch("touchend", []);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "none");

  await h.completeLoad();
  assert.strictEqual(h.scrollCalls.length, 0);
  // Still none until double-rAF completes, then restored cleanly
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "none");
  h.flushRafs();
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");
});

test("jitter at peak (190 -> 430 -> 426 -> 432 -> 429) does not falsely reverse upward intent", async () => {
  const h = createHarness();
  h.emitTouch("touchstart", [{ identifier: 1, clientX: 180, clientY: 190 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 430 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 426 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 432 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 429 }]);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "none");

  await h.completeLoad();
  assert.strictEqual(h.scrollCalls.length, 0);
  h.flushRafs();
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");
});

test("neutral gestures (horizontal swipe, multitouch pinch-zoom, tiny tap) leave anchoring intact", async () => {
  const h = createHarness();
  // Horizontal swipe
  h.emitTouch("touchstart", [{ identifier: 1, clientX: 100, clientY: 190 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 260, clientY: 198 }]);
  h.emitTouch("touchend", []);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");

  // Multitouch pinch-zoom
  h.emitTouch("touchstart", [
    { identifier: 1, clientX: 100, clientY: 190 },
    { identifier: 2, clientX: 200, clientY: 300 },
  ]);
  h.emitTouch("touchmove", [
    { identifier: 1, clientX: 100, clientY: 260 },
    { identifier: 2, clientX: 200, clientY: 380 },
  ]);
  h.emitTouch("touchend", []);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");

  // Tiny vertical tap noise (<= 6px)
  h.emitTouch("touchstart", [{ identifier: 3, clientX: 180, clientY: 190 }]);
  h.emitTouch("touchmove", [{ identifier: 3, clientX: 180, clientY: 194 }]);
  h.emitTouch("touchend", []);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");

  await h.completeLoad();
  assert.strictEqual(h.scrollCalls.length, 1);
  assert.ok(Math.abs(h.pickLock.getBoundingClientRect().top - 240) <= 2);
});

test("failed load immediately restores overflow-anchor and removes all touch listeners", async () => {
  const h = createHarness();
  h.emitTouch("touchstart", [{ identifier: 1, clientX: 180, clientY: 190 }]);
  h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY: 430 }]);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "none");

  await h.failLoad();
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");
  assert.strictEqual(h.winListeners.get("touchstart")?.size || 0, 0);
  assert.strictEqual(h.winListeners.get("touchmove")?.size || 0, 0);
  assert.strictEqual(h.winListeners.get("touchend")?.size || 0, 0);
  assert.strictEqual(h.winListeners.get("touchcancel")?.size || 0, 0);
});

test("returning by touch keeps the chosen reading offset even at the sticky edge", async () => {
  const h = createHarness();
  h.pickLock.id = "receiving-horizon-toggle";
  h.pickLock._rect = { top: 62, bottom: 110, height: 48 };
  h.emitTouch("touchstart", [{ identifier: 1, clientX: 180, clientY: 190 }]);
  for (const clientY of [430, 195]) {
    h.emitTouch("touchmove", [{ identifier: 1, clientX: 180, clientY }]);
  }
  h.emitTouch("touchend", []);
  await h.completeLoad();
  assert.strictEqual(h.pickLock.getBoundingClientRect().top, 62);
  assert.strictEqual(h.rootStyle.getPropertyValue("overflow-anchor"), "");
});
