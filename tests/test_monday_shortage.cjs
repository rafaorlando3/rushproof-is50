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
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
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

  return {
    el: getById,
    setLanguage(next) {
      sandbox.HolidayRushLanguage.setLanguage(next);
    },
  };
}

function makeShortagePayload() {
  return {
    as_of: "2026-12-11",
    snapshot_sha256: "13b16e29a3e80213926038fe9b55e78dff5fb5d645fe8a0b3c9f8749f9ff0072",
    mode: "simulation",
    release_allowed: false,
    waterfall: {
      total: 7,
      served_today: 1,
      lost_no_stock: 3,
      lost_expiry: 2,
      lost_competition: 1,
    },
    actions: [],
    inbound: [],
    critical_parts: [],
    expiry_cliff: [],
    shelf_life_sensitivity: [],
    sensitivity: [],
  };
}

function makeOfficialBasePayload() {
  return {
    as_of: "2026-12-11",
    snapshot_sha256: "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734",
    mode: "simulation",
    release_allowed: false,
    waterfall: {
      total: 389,
      served_today: 95,
      lost_no_stock: 0,
      lost_expiry: 192,
      lost_competition: 102,
    },
    actions: [],
    inbound: [],
    critical_parts: [],
    expiry_cliff: [],
    shelf_life_sensitivity: [],
    sensitivity: [],
  };
}

function makeLegacyPayload() {
  return {
    as_of: "2026-12-11",
    snapshot_sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    mode: "simulation",
    release_allowed: false,
    waterfall: {
      total: 10,
      served_today: 4,
      lost_expiry: 4,
      lost_competition: 2,
    },
    actions: [],
    inbound: [],
    critical_parts: [],
    expiry_cliff: [],
    shelf_life_sensitivity: [],
    sensitivity: [],
  };
}

test("shortage payload reports 6 held, renders physical shortage KPI, and keeps table and summary coherent in 4 languages", async () => {
  const payload = makeShortagePayload();
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = await bootMondayPanel(payload, lang);

    // 1. Waterfall brief must report 1 complete and 6 held (3 + 2 + 1), never 3.
    const brief = ui.el("monday-waterfall-brief").textContent;
    assert.match(brief, /\b1\b/, `${lang}: brief must include 1 complete (got "${brief}")`);
    assert.match(brief, /\b6\b/, `${lang}: brief must report 6 held, not 3 (got "${brief}")`);

    // 2. KPI strip must include the physical-shortage indicator (3) alongside 7, 1, 2, 1 (5 KPIs, no double counting).
    const kpiValues = ui.el("monday-kpis").querySelectorAll(".mc-kpi-value").map((n) => n.textContent.trim());
    assert.equal(kpiValues.length, 5, `${lang}: KPI strip must have 5 indicators when lost_no_stock > 0 (got ${JSON.stringify(kpiValues)})`);
    assert.ok(kpiValues.includes("3"), `${lang}: KPI strip must display shortage count 3 (got ${JSON.stringify(kpiValues)})`);
    assert.deepEqual(kpiValues.filter((v) => v === "3").length, 1, `${lang}: shortage count 3 must not be double-counted`);

    // 3. Waterfall table includes the shortage row (-3) and matches all 5 steps (7, 1, -3, -2, -1).
    const tableCells = ui.el("monday-waterfall").querySelectorAll("td").map((n) => n.textContent.trim());
    assert.ok(tableCells.some((c) => /[-−]3/.test(c)), `${lang}: table must include -3 shortage row (got ${JSON.stringify(tableCells)})`);

    // 4. Accessible summary mentions the shortage count (3) anywhere, plus 7, 1, 2, 1.
    const summaryEl = ui.el("monday-waterfall").querySelector(".mc-summary");
    assert.ok(summaryEl, `${lang}: accessible .mc-summary must exist`);
    const summaryText = collectText(summaryEl);
    for (const expectedNum of ["7", "1", "3", "2"]) {
      assert.ok(
        new RegExp(`(?:^|[^0-9])${expectedNum}(?:$|[^0-9])`).test(summaryText),
        `${lang}: summary must include count ${expectedNum} (got "${summaryText}")`,
      );
    }
  }
});

test("official SCO base (389/95/0/192/102) keeps 294 held and 4 KPI indicators", async () => {
  const ui = await bootMondayPanel(makeOfficialBasePayload(), "en");
  const brief = ui.el("monday-waterfall-brief").textContent;
  assert.match(brief, /\b95\b/);
  assert.match(brief, /\b294\b/);

  const kpiValues = ui.el("monday-kpis").querySelectorAll(".mc-kpi-value").map((n) => n.textContent.trim());
  assert.deepEqual(kpiValues, ["389", "95", "192", "102"]);
});

test("legacy payload without lost_no_stock preserves 4 KPI indicators and coherent held count", async () => {
  const ui = await bootMondayPanel(makeLegacyPayload(), "en");
  const brief = ui.el("monday-waterfall-brief").textContent;
  assert.match(brief, /\b4\b/);
  assert.match(brief, /\b6\b/);

  const kpiValues = ui.el("monday-kpis").querySelectorAll(".mc-kpi-value").map((n) => n.textContent.trim());
  assert.deepEqual(kpiValues, ["10", "4", "4", "2"]);

  const summaryText = collectText(ui.el("monday-waterfall").querySelector(".mc-summary"));
  assert.ok(summaryText.includes("10") && summaryText.includes("4") && summaryText.includes("2"));
});

test("inconsistent stock or inbound figures show a retry state without any substitute counts", async () => {
  const unsafe = 2 ** 54;
  for (const patch of [
    { lost_no_stock: null, lost_expiry: 5 },
    { lost_no_stock: -1, lost_expiry: 6 },
    { lost_no_stock: false, lost_expiry: 5 },
    { lost_no_stock: 2.5, lost_expiry: 2.5 },
    { lost_no_stock: 4 },
    { total: unsafe, served_today: unsafe, lost_no_stock: 0, lost_expiry: 0, lost_competition: 0 },
    { recoverable_inbound: 7, net_on_time: 8 },
    { recoverable_inbound: 2, net_on_time: 4 },
    { net_on_time: 3 },
  ]) {
    const payload = makeShortagePayload();
    Object.assign(payload.waterfall, patch);
    const ui = await bootMondayPanel(payload);
    assert.equal(ui.el("monday-status").getAttribute("data-state"), "error");
    assert.equal(ui.el("monday-content").hidden, true);
    assert.equal(ui.el("monday-retry-btn").hidden, false);
    assert.equal(ui.el("monday-waterfall-brief").textContent, "");
    assert.equal(ui.el("monday-kpis").children.length, 0);
  }
});

test("a single completed or held basket takes singular agreement in Portuguese and Spanish", async () => {
  for (const [lang, day, held] of [["pt-BR", "hoje", "retida"], ["es", "hoy", "retenida"]]) {
    for (const [served, waiting] of [[1, 6], [1, 1], [2, 1]]) {
      const payload = makeShortagePayload();
      Object.assign(payload.waterfall, { total: served + waiting, served_today: served,
        lost_no_stock: waiting, lost_competition: 0, lost_expiry: 0 });
      const ui = await bootMondayPanel(payload, lang);
      assert.equal(ui.el("monday-waterfall-brief").textContent,
        `${served} completa${served === 1 ? "" : "s"} ${day} · ${waiting} ${held}${waiting === 1 ? "" : "s"}`);
    }
  }
});
