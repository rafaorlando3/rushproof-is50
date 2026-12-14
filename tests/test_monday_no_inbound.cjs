"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const opDir = path.join(__dirname, "../operator");
const messagesSrc = fs.readFileSync(path.join(opDir, "messages.js"), "utf8");
const languageSrc = fs.readFileSync(path.join(opDir, "language.js"), "utf8");
const chartsSrc = fs.readFileSync(path.join(opDir, "monday-charts.js"), "utf8");
const mondaySrc = fs.readFileSync(path.join(opDir, "monday.js"), "utf8");

function makeNode(tag, id = "") {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    id,
    get className() { return [...classes].join(" "); },
    set className(val) {
      classes.clear();
      for (const cls of String(val || "").split(/\s+/).filter(Boolean)) classes.add(cls);
    },
    classList: {
      add: (...list) => list.forEach((c) => classes.add(c)),
      remove: (...list) => list.forEach((c) => classes.delete(c)),
      toggle: (c, force) => (force === undefined
        ? (classes.has(c) ? classes.delete(c) : classes.add(c))
        : (force ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c),
    },
    style: {},
    dataset: {},
    hidden: false,
    open: false,
    value: "",
    textContent: "",
    children,
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    hasAttribute(name) { return attrs.has(name); },
    removeAttribute(name) { attrs.delete(name); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    replaceChildren(...items) {
      children.length = 0;
      for (const item of items) {
        if (item !== null && item !== undefined) children.push(item);
      }
    },
    append(...items) {
      for (const item of items) {
        if (item !== null && item !== undefined) children.push(item);
      }
    },
    querySelectorAll(selector) {
      const out = [];
      const match = (el) => {
        if (!el || typeof el !== "object" || !el.tagName) return false;
        if (selector.startsWith(".")) return el.classList.contains(selector.slice(1));
        return el.tagName.toLowerCase() === selector.toLowerCase();
      };
      const walk = (el) => {
        for (const child of el.children || []) {
          if (match(child)) out.push(child);
          walk(child);
        }
      };
      walk(node);
      return out;
    },
    querySelector(selector) {
      return node.querySelectorAll(selector)[0] || null;
    },
  };
  return node;
}

function collectText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (!node.children || node.children.length === 0) return String(node.textContent || "");
  return node.children.map(collectText).join(" ");
}

async function bootMondayPanel(payload, lang = "en") {
  const byId = new Map();
  const getById = (id) => {
    if (!byId.has(id)) byId.set(id, makeNode("div", id));
    return byId.get(id);
  };

  const doc = {
    readyState: "complete",
    documentElement: { lang },
    title: "",
    getElementById: getById,
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    addEventListener(type, fn) {
      if (!doc._listeners.has(type)) doc._listeners.set(type, []);
      doc._listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of doc._listeners.get(event.type) || []) fn(event);
    },
    _listeners: new Map(),
  };

  const sandbox = {
    document: doc,
    window: {
      location: { search: "", hash: "", pathname: "/monday.html" },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
      innerWidth: 1280,
    },
    location: { search: "", hash: "", pathname: "/monday.html" },
    navigator: { language: lang },
    fetch: async () => ({
      ok: true,
      status: 200,
      async json() { return payload; },
    }),
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    Intl,
    Date,
    Number,
    Array,
    Object,
    String,
    Set,
    Map,
    Math,
    Promise,
    setTimeout,
    clearTimeout,
  };
  sandbox.window.document = doc;

  vm.runInNewContext(messagesSrc, sandbox);
  vm.runInNewContext(languageSrc, sandbox);
  sandbox.HolidayRushLanguage.setLanguage(lang);
  vm.runInNewContext(chartsSrc, sandbox);
  vm.runInNewContext(mondaySrc, sandbox);

  for (let i = 0; i < 15; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  return { el: getById };
}

function makeSyntheticPayload({ acceptedLines, recoverable = 0, netOnTime = 1 + recoverable, includeIdentity = true } = {}) {
  const payload = {
    as_of: "2026-12-11",
    snapshot_sha256: "13b16e29a3e80213926038fe9b55e78dff5fb5d645fe8a0b3c9f8749f9ff0072",
    mode: "simulation",
    release_allowed: false,
    assumed_life_days: 60,
    waterfall: {
      total: 7,
      served_today: 1,
      lost_no_stock: 3,
      lost_expiry: 2,
      lost_competition: 1,
      recoverable_inbound: recoverable,
      net_on_time: netOnTime,
    },
    actions: [],
    inbound: [],
    critical_parts: [],
    expiry_cliff: [],
    shelf_life_sensitivity: [
      { days: 30, baskets_on_time: 1 },
      { days: 60, baskets_on_time: netOnTime },
    ],
    sensitivity: [
      { delay_days: 0, baskets_on_time: netOnTime },
      { delay_days: 2, baskets_on_time: 1 },
    ],
  };
  if (includeIdentity) {
    payload.inbound_identity = { accepted_lines: acceptedLines };
  }
  return payload;
}

test("explicit zero accepted_lines hides what-if and omits 60-day recovery rows/summary in all 4 languages", async () => {
  const payload = makeSyntheticPayload({ acceptedLines: 0, recoverable: 0, netOnTime: 1 });
  // An explicit absence may mention shipments. Reject projected recovery, not the noun.
  const forbiddenSummary = /60|could recover|podem recuperar|poderiam recuperar|podrían recuperar|可恢复|可补足/i;

  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = await bootMondayPanel(payload, lang);
    assert.equal(ui.el("monday-content").hidden, false, `${lang}: valid zero-inbound payload must render`);
    assert.equal(ui.el("monday-whatif-card").hidden, true, `${lang}: what-if card must be hidden when accepted_lines === 0`);
    assert.equal(ui.el("monday-simulation-note").hidden, true, `${lang}: sim pill must stay hidden when accepted_lines === 0`);

    const wfRows = ui.el("monday-waterfall").querySelectorAll(".mc-wf-row");
    assert.equal(wfRows.length, 5, `${lang}: waterfall must omit inbound recovery/on-time rows when accepted_lines === 0 (got ${wfRows.length})`);

    const tableRows = ui.el("monday-waterfall").querySelector("tbody").querySelectorAll("tr");
    assert.equal(tableRows.length, 5, `${lang}: waterfall table must have only the 5 on-hand rows (got ${tableRows.length})`);
    assert.doesNotMatch(collectText(ui.el("monday-waterfall")), /\b60\b/, `${lang}: waterfall must not suggest a 60-day hypothesis`);

    const summaryText = collectText(ui.el("monday-waterfall").querySelector(".mc-summary"));
    assert.doesNotMatch(summaryText, forbiddenSummary, `${lang}: summary must not imply incoming recovery when accepted_lines === 0 (got "${summaryText}")`);
  }
});

test("1 accepted line with no history and zero recovery gain keeps the inbound scenario and what-if visible", async () => {
  const payload = makeSyntheticPayload({ acceptedLines: 1, recoverable: 0, netOnTime: 1 });
  const ui = await bootMondayPanel(payload, "en");

  assert.equal(ui.el("monday-content").hidden, false);
  assert.equal(ui.el("monday-whatif-card").hidden, false, "1 accepted line (even with 0 gain) must keep what-if visible");
  assert.equal(ui.el("monday-waterfall").querySelectorAll(".mc-wf-row").length, 7, "1 accepted line must keep inbound recovery rows");
  assert.equal(ui.el("monday-waterfall").querySelector("tbody").querySelectorAll("tr").length, 7);
});

test("1 accepted line with conditional recovery preserves projected recovery rows, sim pill, and what-if", async () => {
  const payload = makeSyntheticPayload({ acceptedLines: 1, recoverable: 1, netOnTime: 2 });
  const ui = await bootMondayPanel(payload, "en");

  assert.equal(ui.el("monday-content").hidden, false);
  assert.equal(ui.el("monday-whatif-card").hidden, false);
  assert.equal(ui.el("monday-simulation-note").hidden, false);
  assert.equal(ui.el("monday-waterfall").querySelectorAll(".mc-wf-row").length, 7);
  assert.match(collectText(ui.el("monday-waterfall")), /\+1/);
});

test("legacy payload without inbound_identity preserves existing inbound scenario and official 389 base", async () => {
  const legacy = makeSyntheticPayload({ includeIdentity: false, recoverable: 0, netOnTime: 1 });
  const uiLegacy = await bootMondayPanel(legacy, "en");
  assert.equal(uiLegacy.el("monday-content").hidden, false);
  assert.equal(uiLegacy.el("monday-whatif-card").hidden, false);
  assert.equal(uiLegacy.el("monday-waterfall").querySelectorAll(".mc-wf-row").length, 7);

  const official = {
    as_of: "2026-12-11",
    snapshot_sha256: "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734",
    mode: "simulation",
    release_allowed: false,
    assumed_life_days: 60,
    waterfall: {
      total: 389,
      served_today: 95,
      lost_no_stock: 0,
      lost_expiry: 192,
      lost_competition: 102,
      recoverable_inbound: 271,
      net_on_time: 366,
    },
    actions: [],
    inbound: [],
    critical_parts: [],
    expiry_cliff: [],
    shelf_life_sensitivity: [{ days: 60, baskets_on_time: 366 }],
    sensitivity: [],
  };
  const uiOfficial = await bootMondayPanel(official, "en");
  assert.equal(uiOfficial.el("monday-content").hidden, false);
  assert.equal(uiOfficial.el("monday-whatif-card").hidden, false);
  assert.match(uiOfficial.el("monday-waterfall-brief").textContent, /\b95\b.*\b294\b/);
  assert.equal(uiOfficial.el("monday-waterfall").querySelectorAll(".mc-wf-row").length, 6);
});

test("rejects contradictory payload with accepted_lines === 0 and positive recoverable_inbound", async () => {
  const bad = makeSyntheticPayload({ acceptedLines: 0, recoverable: 1, netOnTime: 2 });
  const ui = await bootMondayPanel(bad, "en");

  assert.equal(ui.el("monday-content").hidden, true, "contradictory zero-inbound + positive recovery must be rejected");
  assert.equal(ui.el("monday-status").hidden, false, "error status must be shown on contradictory payload");
  assert.equal(ui.el("monday-simulation-note").hidden, true, "sim pill must stay hidden on rejected payload");
});

test("a missing or null risk subset on modern shipment data is not a verified empty list", async () => {
  for (const [acceptedLines, recoverable] of [[0, 0], [1, 0], [1, 1]]) {
    for (const missing of [true, false]) {
      const payload = makeSyntheticPayload({ acceptedLines, recoverable, netOnTime: 1 + recoverable });
      if (missing) delete payload.inbound;
      else payload.inbound = null;
      const ui = await bootMondayPanel(payload);
      assert.equal(ui.el("monday-content").hidden, true);
      assert.equal(ui.el("monday-status").getAttribute("data-state"), "error");
      assert.equal(ui.el("monday-retry-btn").hidden, false);
    }
  }
});
