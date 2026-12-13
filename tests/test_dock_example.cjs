/* Offline unit tests for #dock-choice inside operator/arrival-example.js (no browser). */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { webcrypto } = require("node:crypto");

if (!globalThis.crypto) globalThis.crypto = webcrypto;
require("../operator/arrival-example.js");
const { validateDock, loadDock, mount, DOCK_SHA256 } = globalThis.ArrivalExample;

const arrivalRaw = fs.readFileSync(path.join(__dirname, "../operator/arrival-example.json"));
const dockPath = path.join(__dirname, "../operator/dock-example.json");
const dockRaw = fs.readFileSync(dockPath);
const freshDock = () => JSON.parse(dockRaw.toString("utf-8"));
const okReply = (bytes) => ({ ok: true, arrayBuffer: async () => new Uint8Array(bytes).buffer });

function makeFakeDoc() {
  const docListeners = new Map();
  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      value: "",
      open: false,
      hidden: false,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k); },
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch(ev) {
        for (const fn of listeners.get(ev) || []) fn();
      },
      querySelector(sel) {
        const match = (n) => (sel.startsWith("#") ? n.id === sel.slice(1) : n.tagName.toLowerCase() === sel);
        const stack = [...this.children];
        while (stack.length) {
          const cur = stack.shift();
          if (match(cur)) return cur;
          stack.push(...cur.children);
        }
        return null;
      },
      getBoundingClientRect() { return { top: 10, bottom: 20, height: 10 }; },
      scrollIntoView() {},
    };
    return node;
  }
  const host = makeNode("div");
  host.id = "arrival-example";
  const horizon = makeNode("div");
  horizon.id = "receiving-horizon";
  return {
    body: makeNode("body"),
    activeElement: null,
    createElement: makeNode,
    getElementById(id) {
      if (id === "arrival-example") return host;
      if (id === "receiving-horizon") return horizon;
      return host.querySelector("#" + id);
    },
    querySelector() { return null; },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    dispatch(ev) {
      for (const fn of docListeners.get(ev) || []) fn();
    },
  };
}

test("dock-example pinned JSON validates and loads", async () => {
  const doc = freshDock();
  assert.equal(validateDock(doc), doc);
  const res = await loadDock(async (url) => {
    assert.equal(url, "/api/dock-example");
    return okReply(dockRaw);
  });
  assert.deepEqual(res.data, doc);
  assert.equal(DOCK_SHA256.length, 64);
});

test("loadDock fails closed on tamper, HTTP error, offline, and missing crypto", async () => {
  const tampered = Buffer.concat([dockRaw, Buffer.from(" ")]);
  assert.deepEqual(await loadDock(async () => okReply(tampered)), { error: "unverified" });
  assert.deepEqual(await loadDock(async () => ({ ok: false, status: 500 })), { error: "unavailable" });
  assert.deepEqual(await loadDock(async () => { throw new Error("offline"); }), { error: "unavailable" });

  const savedCrypto = globalThis.crypto;
  try {
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    assert.deepEqual(await loadDock(async () => okReply(dockRaw)), { error: "nocrypto" });
  } finally {
    Object.defineProperty(globalThis, "crypto", { value: savedCrypto, configurable: true });
  }
});

for (const [label, mutate] of Object.entries({
  "simulation_only false": (d) => { d.simulation_only = false; },
  "release_allowed true": (d) => { d.release_allowed = true; },
  "strict_days not 21": (d) => { d.strict_days = 20; },
  "after exceeds before": (d) => { d.days[0].after = d.days[0].before + 1; },
  "changed length mismatch": (d) => { d.days[0].changed.pop(); },
  "extra top-level field": (d) => { d.extra = 1; },
})) {
  test("validateDock rejects " + label, () => {
    const doc = freshDock();
    mutate(doc);
    assert.equal(validateDock(doc), null);
  });
}

test("details#dock-choice loads lazily on open, updates by select#dock-day, and translates live", async () => {
  let lang = "en";
  globalThis.HolidayRushLanguage = { getLanguage: () => lang };
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url === "/api/arrival-example") return okReply(arrivalRaw);
    if (url === "/api/dock-example") return okReply(dockRaw);
    throw new Error("unexpected url " + url);
  };
  const doc = makeFakeDoc();
  const mounted = mount(doc, fetcher);
  mounted.details.open = true;
  mounted.details.dispatch("toggle");
  await mounted.ready();

  // Only /api/arrival-example fetched so far; #dock-choice is closed
  assert.deepEqual(calls, ["/api/arrival-example"]);
  const dockDetails = doc.getElementById("dock-choice");
  assert.ok(dockDetails);
  assert.equal(dockDetails.open, false);

  // Opening #dock-choice fetches /api/dock-example once
  dockDetails.open = true;
  dockDetails.dispatch("toggle");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls, ["/api/arrival-example", "/api/dock-example"]);

  const select = dockDetails.querySelector("#dock-day");
  assert.ok(select);
  assert.deepEqual(select.children.map((o) => o.value), ["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-22"]);
  assert.equal(select.value, "2026-12-18");

  const body = dockDetails.children[2];
  const notice = body.children[0];
  const field = body.children[1];
  const liveRegion = body.children[2];
  const extraDetails = body.children[3];
  const advice = liveRegion.children[0];
  const deadlines = liveRegion.children[1];
  const extraIds = extraDetails.children[1];
  const extraHyp = extraDetails.children[2];

  // Atomic polite live region and closed secondary details
  assert.equal(liveRegion.getAttribute("aria-live"), "polite");
  assert.equal(liveRegion.getAttribute("aria-atomic"), "true");
  assert.equal(extraDetails.tagName, "DETAILS");
  assert.equal(extraDetails.open, false);

  // 18/12 default
  assert.match(notice.textContent, /Confirm receipt/i);
  assert.match(field.children[0].textContent, /PART004/);
  assert.match(advice.textContent, /136/);
  assert.match(advice.textContent, /FEFO 7.*2/);
  assert.match(deadlines.textContent, /In both plans, 2 recovered out of 3/);
  assert.doesNotMatch(deadlines.textContent, /Do not wait/);
  assert.match(deadlines.textContent, /5dd8951b/);
  assert.match(extraIds.textContent, /846732b0, 8da4a9f0/);
  assert.match(extraIds.textContent, /b6e91426, f43b0052/);
  assert.match(extraIds.textContent, /136 orders = 131 planned . 2 recovered . 3 others/);
  assert.match(extraHyp.textContent, /117 PART001/);
  const allText = [dockDetails.children[0].textContent, notice.textContent, advice.textContent, deadlines.textContent, extraIds.textContent, extraHyp.textContent].join(" ");
  assert.doesNotMatch(allText, /\u2014|\(s\)|\(m\)|time|minutes|hours/i);

  // 19/12
  select.value = "2026-12-19";
  select.dispatch("change");
  assert.match(advice.textContent, /137/);
  assert.match(advice.textContent, /FEFO 6.*5/);
  assert.match(deadlines.textContent, /1 recovered/);
  assert.match(extraIds.textContent, /137 orders = 131 planned . 1 recovered . 5 others/);
  assert.match(deadlines.textContent, /5dd8951b, b6e91426/);
  assert.match(extraIds.textContent, /1\./);

  // 20/12 tie
  select.value = "2026-12-20";
  select.dispatch("change");
  assert.match(advice.textContent, /Tie/i);
  assert.match(advice.textContent, /131/);
  assert.match(deadlines.textContent, /0 recovered/);
  assert.match(deadlines.textContent, /5dd8951b, b6e91426, f43b0052/);

  // Dynamic language switch across pt-BR, es, zh-Hans without refetch
  for (const [code, advPat, lblPat] of [
    ["pt-BR", /Empate/, /Disponibilidade de PART004/],
    ["es", /Empate/, /Disponibilidad de PART004/],
    ["zh-Hans", /\u6301\u5e73/, /PART004/],
  ]) {
    lang = code;
    doc.dispatch("holidayrush:languagechange");
    assert.match(advice.textContent, advPat);
    assert.match(field.children[0].textContent, lblPat);
    assert.doesNotMatch(advice.textContent + deadlines.textContent + extraIds.textContent, /\u2014|\(s\)|\(m\)/);
  }
  assert.deepEqual(calls, ["/api/arrival-example", "/api/dock-example"]);
});
