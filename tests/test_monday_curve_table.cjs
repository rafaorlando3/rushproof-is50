"use strict";
// Contract of the critical part daily table (IS50-TABELA-0604). Node only, no dependencies, no network, no browser.
// A tiny fake DOM runs the real messages.js, language.js and monday-charts.js.
// Usage: node --test tests/test_monday_curve_table.cjs
// Optional: IS50_MONDAY_JSON=<monday.json> also checks every critical part of a real /api/monday payload.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const OPERATOR = path.join(__dirname, "..", "operator");
const LANGS = ["en", "pt-BR", "es", "zh-Hans"];

class Node {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.className = "";
    this.style = {};
    this.scope = "";
    this._text = "";
  }
  get classList() {
    const node = this;
    const list = () => String(node.className || "").split(/\s+/).filter(Boolean);
    const set = (items) => { node.className = [...new Set(items)].join(" "); };
    return {
      add: (...c) => set([...list(), ...c]),
      remove: (...c) => set(list().filter((x) => !c.includes(x))),
      contains: (c) => list().includes(c),
      toggle: (c, force) => { const on = force === undefined ? !list().includes(c) : Boolean(force); set(on ? [...list(), c] : list().filter((x) => x !== c)); return on; },
    };
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children = []; this._text = String(v); }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) { this.attributes.delete(k); }
  append(...kids) { for (const k of kids) { const n = typeof k === "string" ? text(k) : k; n.parentNode = this; this.children.push(n); } }
  replaceChildren(...kids) { this.children = []; this._text = ""; this.append(...kids); }
  addEventListener() {}
  querySelectorAll() { return []; }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
}
function text(value) { const n = new Node("#text"); n._text = value; return n; }
const all = (root, pred) => { const out = []; root.walk((n) => { if (pred(n)) out.push(n); }); return out; };
const hasClass = (cls) => (n) => (" " + n.className + " ").includes(" " + cls + " ");
const tag = (name) => (n) => n.tagName === name;
// Text that assistive technology reads: subtrees marked aria-hidden="true" are skipped.
const accessibleText = (n) => (n.getAttribute && n.getAttribute("aria-hidden") === "true" ? "" : n._text + n.children.map(accessibleText).join(""));

function boot(lang) {
  const document = {
    documentElement: { lang: "en" }, readyState: "complete",
    createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t),
    getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {},
  };
  const ctx = { document, Intl, Date, JSON, Math, Object, Array, String, Number, Boolean, Set, Map,
    CustomEvent: class { constructor(type) { this.type = type; } } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const file of ["messages.js", "language.js", "monday-charts.js"]) {
    vm.runInContext(fs.readFileSync(path.join(OPERATOR, file), "utf8"), ctx, { filename: file });
  }
  ctx.HolidayRushLanguage.setLanguage(lang);
  return { ctx, charts: ctx.RushProofMondayCharts, t: (k) => ctx.HolidayRushLanguage.text(k) };
}

// 52 days from 11 Dec 2026, as in the registered snapshot window.
const DAYS = Array.from({ length: 52 }, (_, i) => new Date(Date.UTC(2026, 11, 11 + i)).toISOString().slice(0, 10));
const series = (f) => DAYS.map((date, i) => ({ date, units: f(i) }));
function part(projection) {
  const base = {
    sku: "PART004", shortage_from: "2026-12-24",
    demand_cum: series((i) => 2 + 3 * i), supply_cum: series((i) => Math.min(2 + 3 * i, 40)),
  };
  if (!projection) return base;
  return {
    ...base,
    projected_demand_cum: series((i) => 2 + 3 * i), projected_supply_cum: series(() => 233),
    projected_stock_covered_cum: series((i) => Math.min(2 + 3 * i, 40)), projected_inbound_covered_cum: series((i) => (i > 20 ? i - 20 : 0)),
    projected_shortage_from: "2027-01-25", assumed_life_days: 60,
  };
}

function curveTable(env, p) {
  const root = new Node("div");
  env.charts.renderCurve(root, p, { asOf: "2026-12-11", riskThrough: "2027-01-31", assumedLifeDays: 60 });
  return root;
}

function checkCurveContract(env, lang, p, projection) {
  const root = curveTable(env, p);
  const details = all(root, hasClass("mc-alt"));
  assert.equal(details.length, 1, "one disclosure");
  const d = details[0];
  assert.equal(d.tagName, "DETAILS");
  assert.equal(d.children[0].tagName, "SUMMARY", "native summary stays first");
  assert.equal(d.children[0].textContent, env.t("See as table"));

  const regions = all(root, hasClass("mc-curve-scroll"));
  assert.equal(regions.length, 1, "one scroll container");
  const region = regions[0];
  assert.equal(region.tagName, "DIV");
  assert.equal(region.parentNode, d);
  assert.equal(region.getAttribute("role"), "region");
  assert.equal(region.getAttribute("tabindex"), "0");
  const label = region.getAttribute("aria-label");
  assert.ok(label && label.includes(p.sku) && !/\{\w+\}/.test(label), label);
  assert.equal(all(root, (n) => n.getAttribute("tabindex") !== null).length, 1, "the region is the only added Tab stop");
  assert.equal(all(root, (n) => n.getAttribute("role") === "region").length, 1);

  assert.equal(region.children.length, 1);
  const table = region.children[0];
  assert.equal(table.tagName, "TABLE");
  assert.equal(table.className, "mc-table");
  assert.equal(all(root, tag("TABLE")).length, 1);
  const caption = table.children.find((c) => c.tagName === "CAPTION");
  assert.equal(caption.textContent, p.sku);
  assert.equal(caption.className, "mp-sr-only", "caption kept for assistive technology, not shown twice");
  assert.equal(all(table, tag("CAPTION")).length, 1);

  const head = all(table.children.find((c) => c.tagName === "THEAD"), tag("TH"));
  assert.equal(head.length, projection ? 5 : 3);
  for (const th of head) { assert.equal(th.scope, "col"); assert.ok(th.textContent.length > 0); }
  // The column header keeps its original accessible name. The SKU above it is decorative.
  assert.equal(accessibleText(head[0]), env.t("Date"));
  for (const th of head.slice(1)) assert.equal(accessibleText(th), th.textContent);
  const marks = all(root, hasClass("mc-curve-sku"));
  assert.equal(marks.length, 1, "one SKU mark");
  const mark = marks[0];
  assert.equal(mark.tagName, "SPAN");
  assert.equal(mark.parentNode, head[0], "in the fixed top left corner");
  assert.equal(head[0].children[0], mark, "before the date label");
  assert.equal(mark.getAttribute("aria-hidden"), "true");
  assert.equal(mark.textContent, p.sku, "literal SKU");
  // Line layout belongs in monday.css. The integrated browser check verifies the computed style.
  assert.ok(!mark.style.display && !mark.style.whiteSpace, "layout stays in the stylesheet");
  // No break inside the letters or the digits: no inline rule that would allow it.
  assert.ok(!mark.style.wordBreak && !mark.style.overflowWrap && !mark.style.hyphens, "no break inside PART or the digits");
  assert.equal(head[0].textContent, p.sku + env.t("Date"));
  const split = /^([A-Za-z]+)(\d.*)$/.exec(p.sku);
  if (split) {
    assert.deepEqual(mark.children.map((c) => c.tagName), ["#TEXT", "WBR", "#TEXT"], "the only break is between letters and digits");
    assert.deepEqual([mark.children[0]._text, mark.children[2]._text], [split[1], split[2]]);
  } else {
    assert.equal(all(mark, tag("WBR")).length, 0);
  }

  const rows = table.children.find((c) => c.tagName === "TBODY").children;
  const source = projection ? p.projected_demand_cum : p.demand_cum;
  assert.equal(rows.length, source.length, "one row per day");
  assert.equal(rows.length, 52, "52 days");
  const dayFmt = new Intl.DateTimeFormat(lang, { day: "numeric", month: "short", timeZone: "UTC" });
  const num = (v) => new Intl.NumberFormat(lang).format(v);
  rows.forEach((tr, i) => {
    const [first, ...rest] = tr.children;
    assert.equal(first.tagName, "TH");
    assert.equal(first.scope, "row");
    // Same short date as the chart module, which drops the abbreviation dot ("11 de dez").
    assert.equal(first.textContent, dayFmt.format(new Date(source[i].date + "T00:00:00Z")).replace(/\./g, ""));
    assert.equal(rest.length, head.length - 1);
    for (const cell of rest) { assert.equal(cell.tagName, "TD"); assert.equal(cell.className, "mc-num"); }
    const expected = projection
      ? [p.projected_demand_cum[i].units, p.projected_supply_cum[i].units, p.projected_stock_covered_cum[i].units, p.projected_inbound_covered_cum[i].units]
      : [p.demand_cum[i].units, p.supply_cum[i].units];
    assert.deepEqual(rest.map((c) => c.textContent), expected.map(num));
  });

  const hints = all(root, hasClass("mc-curve-hint"));
  if (projection) {
    assert.equal(hints.length, 1);
    assert.equal(hints[0].parentNode, d, "hint only inside the expanded table");
    assert.ok(d.children.indexOf(hints[0]) > 0 && d.children.indexOf(hints[0]) < d.children.indexOf(region));
    assert.doesNotMatch(hints[0].textContent, /[—;]/);
  } else {
    assert.equal(hints.length, 0, "no hint on the narrow table");
  }
  return { label, hint: hints[0]?.textContent || "", head: head.map((h) => h.textContent) };
}

test("critical part daily table: one labelled scroll region, row and column headers, same values (with and without projection, 4 languages)", () => {
  const english = {};
  for (const lang of LANGS) {
    const env = boot(lang);
    for (const projection of [true, false]) {
      const got = checkCurveContract(env, lang, part(projection), projection);
      if (lang === "en") english[projection] = got;
      else {
        assert.notEqual(got.label, english[projection].label, lang + " label is translated");
        if (projection) assert.notEqual(got.hint, english[projection].hint, lang + " hint is translated");
      }
    }
  }
});

test("no other Monday table changes: waterfall, inbound, cliff and what if keep a plain table", () => {
  for (const lang of LANGS) {
    const env = boot(lang);
    const roots = [];
    const wf = new Node("div");
    env.charts.renderWaterfall(wf, { total: 7, served_today: 1, lost_no_stock: 3, lost_expiry: 2, lost_competition: 1, recoverable_inbound: 1, net_on_time: 2 }, 60, "x".repeat(64));
    roots.push(wf);
    const inbound = new Node("div");
    env.charts.renderInbound(inbound, [{ shipment_id: "a91f55ee-528e", supplier_name: "Prairie", sku: "PART001", quantity: 117, baskets_waiting: 12,
      eta: "2026-12-11", eta_p50: "2026-12-11", eta_p90: "2026-12-14", ship_by: "2026-12-22", p_on_time: 0.9 }]);
    roots.push(inbound);
    const cliff = new Node("div");
    env.charts.renderCliff(cliff, [{ last_ship_date: "2026-12-11", units: 1560 }, { last_ship_date: "2026-12-12", units: 1804 }], 69660);
    roots.push(cliff);
    const whatif = new Node("div");
    env.charts.renderWhatIf(whatif, [{ days: 30, baskets_on_time: 1 }, { days: 60, baskets_on_time: 2 }],
      { key: "days", unit: "d", label: "Shelf", caption: "c", startIndex: 0 });
    roots.push(whatif);
    for (const root of roots) {
      const tables = all(root, tag("TABLE"));
      assert.ok(tables.length >= 1);
      for (const table of tables) assert.equal(table.parentNode.tagName, "DETAILS", "table stays directly in its disclosure");
      assert.equal(all(root, hasClass("mc-curve-scroll")).length, 0);
      assert.equal(all(root, hasClass("mc-curve-hint")).length, 0);
      assert.equal(all(root, (n) => n.getAttribute("role") === "region").length, 0);
      assert.equal(all(root, (n) => n.tagName === "TH" && n.scope === "row").length, 0);
      assert.equal(all(root, hasClass("mc-curve-sku")).length, 0, "no SKU mark outside the part tables");
      for (const caption of all(root, tag("CAPTION"))) assert.equal(caption.className, "", "other captions stay visible");
    }
  }
});

test("SKU mark is literal text, also for unusual SKUs, and never adds a Tab stop", () => {
  const env = boot("es");
  for (const sku of ["GIFT-BOX", "<img src=x onerror=alert(1)>", "PART003", "abc12x"]) {
    const p = { ...part(true), sku };
    const root = curveTable(env, p);
    const mark = all(root, hasClass("mc-curve-sku"))[0];
    assert.equal(mark.textContent, sku);
    assert.ok(mark.children.every((c) => c.tagName === "#TEXT" || c.tagName === "WBR"), "no element built from the SKU");
    assert.equal(all(mark, tag("IMG")).length, 0);
    assert.equal(all(root, (n) => n.getAttribute("tabindex") !== null).length, 1);
  }
});

test("real payload, when given: every critical part keeps its days and its four numeric fields", { skip: !process.env.IS50_MONDAY_JSON }, () => {
  const payload = JSON.parse(fs.readFileSync(process.env.IS50_MONDAY_JSON, "utf8"));
  for (const lang of LANGS) {
    const env = boot(lang);
    assert.equal(payload.critical_parts.length, 3);
    for (const p of payload.critical_parts) checkCurveContract(env, lang, p, true);
  }
});
