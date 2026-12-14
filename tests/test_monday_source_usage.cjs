"use strict";
// Projected use by source in the critical part table (IS50-CONSUMO-0704). Node only, no dependencies, no network,
// no browser. A tiny fake DOM runs the real messages.js, language.js and monday-charts.js.
// The two last columns are running totals of the units the projection takes from stock and from shipments up to
// each date. They are not balances, so their labels say where the units came from, up to the date, projected.
// Usage: node --test tests/test_monday_source_usage.cjs
// Optional: IS50_MONDAY_JSON=<monday.json> also checks every critical part of a real /api/monday payload.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const OPERATOR = path.join(__dirname, "..", "operator");
const LANGS = ["en", "pt-BR", "es", "zh-Hans"];

const LABELS = {
  en: ["Projected stock use", "Projected inbound use"],
  "pt-BR": ["Uso previsto do estoque", "Uso previsto de remessas"],
  es: ["Uso previsto de stock", "Uso previsto de envíos"],
  "zh-Hans": ["预测截至当日库存用量", "预测截至当日来货用量"],
};
const OLD = ["Projected stock", "Projected inbound", "Estoque projetado", "Remessa projetada", "Stock proyectado",
  "Envío proyectado", "预测库存覆盖", "预测来货覆盖"];
const NOTES = {
  en: { both: "Use shows the total units taken from each source through that date.",
    stock: "Use shows the total units taken from stock through that date.",
    inbound: "Use shows the total units taken from shipments through that date." },
  "pt-BR": { both: "O uso mostra o total de unidades consumidas por origem até a data.",
    stock: "O uso mostra o total consumido do estoque até a data.",
    inbound: "O uso mostra o total consumido das remessas até a data." },
  es: { both: "El uso indica el total de unidades consumidas por origen hasta la fecha.",
    stock: "El uso indica el total consumido del stock hasta la fecha.",
    inbound: "El uso indica el total consumido de los envíos hasta la fecha." },
  "zh-Hans": { both: "用量列为截至当日从各来源累计取用的数量。",
    stock: "用量列为截至当日从库存累计取用的数量。",
    inbound: "用量列为截至当日从来货累计取用的数量。" },
};
const SHIPMENT_WORDS = { en: /shipment|inbound/i, "pt-BR": /remessa/i, es: /envío/i, "zh-Hans": /来货/ };
const STOCK_WORDS = { en: /stock/i, "pt-BR": /estoque/i, es: /stock/i, "zh-Hans": /库存/ };

class Node {
  constructor(tag) {
    Object.assign(this, { tagName: String(tag).toUpperCase(), children: [], parentNode: null, attributes: new Map(),
      className: "", style: {}, scope: "", _text: "" });
  }
  get classList() {
    const node = this;
    const list = () => String(node.className || "").split(/\s+/).filter(Boolean);
    const set = (items) => { node.className = [...new Set(items)].join(" "); };
    return { add: (...c) => set([...list(), ...c]), remove: (...c) => set(list().filter((x) => !c.includes(x))),
      contains: (c) => list().includes(c),
      toggle: (c, f) => { const on = f === undefined ? !list().includes(c) : Boolean(f); set(on ? [...list(), c] : list().filter((x) => x !== c)); return on; } };
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children = []; this._text = String(v); }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) { this.attributes.delete(k); }
  append(...kids) { for (const k of kids) { const n = typeof k === "string" ? Object.assign(new Node("#text"), { _text: k }) : k; n.parentNode = this; this.children.push(n); } }
  replaceChildren(...kids) { this.children = []; this._text = ""; this.append(...kids); }
  addEventListener() {}
  querySelectorAll() { return []; }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
}
const all = (root, pred) => { const out = []; root.walk((n) => { if (pred(n)) out.push(n); }); return out; };
const byClass = (root, cls) => all(root, (n) => (" " + n.className + " ").includes(" " + cls + " "));
const spoken = (n) => (n.getAttribute && n.getAttribute("aria-hidden") === "true" ? "" : n._text + n.children.map(spoken).join(""));

function boot(lang) {
  const document = { documentElement: { lang: "en" }, readyState: "complete", createElement: (t) => new Node(t),
    createElementNS: (_, t) => new Node(t), getElementById: () => null, querySelectorAll: () => [],
    addEventListener() {}, dispatchEvent() {} };
  const ctx = { document, Intl, Date, JSON, Math, Object, Array, String, Number, Boolean, Set, Map,
    CustomEvent: class { constructor(type) { this.type = type; } } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const file of ["messages.js", "language.js", "monday-charts.js"]) {
    vm.runInContext(fs.readFileSync(path.join(OPERATOR, file), "utf8"), ctx, { filename: file });
  }
  ctx.HolidayRushLanguage.setLanguage(lang);
  return { charts: ctx.RushProofMondayCharts, t: (k) => ctx.HolidayRushLanguage.text(k) };
}

// PART004 as Codex measured it: 11 Dec demand 2, supply 233, use 2 from stock and 0 from shipments, and on
// 31 Jan demand 501, supply 495, use 156 from stock and 339 from shipments. The days between are filled so the
// use columns stay running totals.
const DAYS = Array.from({ length: 52 }, (_, i) => new Date(Date.UTC(2026, 11, 11 + i)).toISOString().slice(0, 10));
function series(values) { return DAYS.map((date, i) => ({ date, units: values(i) })); }
function part({ stock = true, inbound = true } = {}) {
  const last = DAYS.length - 1;
  const demand = (i) => (i === 0 ? 2 : i === last ? 501 : 2 + i * 9);
  const stockUse = (i) => (i === 0 ? 2 : i === last ? 156 : Math.min(156, 2 + i * 3));
  const inboundUse = (i) => (i === 0 ? 0 : i === last ? 339 : Math.min(339, i * 6));
  const p = {
    sku: "PART004", shortage_from: "2026-12-24", assumed_life_days: 60, projected_shortage_from: "2027-01-25",
    demand_cum: series(demand), supply_cum: series((i) => Math.min(demand(i), 40)),
    projected_demand_cum: series(demand), projected_supply_cum: series((i) => (i === 0 ? 233 : i === last ? 495 : 233 + i)),
  };
  if (stock) p.projected_stock_covered_cum = series(stockUse);
  if (inbound) p.projected_inbound_covered_cum = series(inboundUse);
  return p;
}

function table(env, p) {
  const root = new Node("div");
  env.charts.renderCurve(root, p, { asOf: "2026-12-11", riskThrough: "2027-01-31", assumedLifeDays: 60 });
  const details = byClass(root, "mc-alt")[0];
  const tableNode = all(root, (n) => n.tagName === "TABLE")[0];
  const head = all(tableNode.children.find((c) => c.tagName === "THEAD"), (n) => n.tagName === "TH");
  const rows = tableNode.children.find((c) => c.tagName === "TBODY").children;
  const hint = byClass(root, "mc-curve-hint")[0];
  return { root, details, head, rows, hint: hint ? hint.textContent : "", hintNode: hint };
}

function checkValues(lang, p, got, keys) {
  const num = (v) => new Intl.NumberFormat(lang).format(v);
  got.rows.forEach((tr, i) => {
    const cells = tr.children.slice(1).map((c) => c.textContent);
    assert.deepEqual(cells, keys.map((k) => num(p[k][i].units)), `${lang} row ${i}`);
    assert.equal(tr.children[0].scope, "row");
  });
  for (const th of got.head) assert.equal(th.scope, "col");
}

test("use columns say where the units came from, up to the date, as a projection (4 languages)", () => {
  const keys = ["projected_demand_cum", "projected_supply_cum", "projected_stock_covered_cum", "projected_inbound_covered_cum"];
  for (const lang of LANGS) {
    const env = boot(lang);
    const p = part();
    const got = table(env, p);
    const names = got.head.map(spoken);
    assert.equal(names.length, 5);
    assert.deepEqual(names.slice(3), LABELS[lang]);
    assert.equal(names[0], env.t("Date"));
    for (const old of OLD) assert.ok(!names.includes(old), lang + " old label " + old);
    assert.match(names[3], STOCK_WORDS[lang]);
    assert.match(names[4], SHIPMENT_WORDS[lang]);
    checkValues(lang, p, got, keys);
    const num = (v) => new Intl.NumberFormat(lang).format(v);
    assert.deepEqual(got.rows[0].children.slice(1).map((c) => c.textContent), [2, 233, 2, 0].map(num));
    assert.deepEqual(got.rows[51].children.slice(1).map((c) => c.textContent), [501, 495, 156, 339].map(num));
    assert.ok(got.hint.endsWith(NOTES[lang].both), lang + ": " + got.hint);
    assert.equal(got.hintNode.parentNode, got.details, "the sentence is only inside the optional table");
    assert.doesNotMatch(got.hint + names.join(" "), /[—;]/);
    if (lang === "zh-Hans") assert.doesNotMatch(got.hint, /。 /);
  }
});

test("with one source only, the label and the sentence name only that source", () => {
  for (const lang of LANGS) {
    const env = boot(lang);
    const stockOnly = table(env, part({ inbound: false }));
    assert.deepEqual(stockOnly.head.map(spoken).slice(3), [LABELS[lang][0]]);
    assert.ok(stockOnly.hint.endsWith(NOTES[lang].stock));
    assert.doesNotMatch(stockOnly.hint, SHIPMENT_WORDS[lang], lang + ": no shipment claimed");
    checkValues(lang, part({ inbound: false }), stockOnly, ["projected_demand_cum", "projected_supply_cum", "projected_stock_covered_cum"]);

    const inboundOnly = table(env, part({ stock: false }));
    assert.deepEqual(inboundOnly.head.map(spoken).slice(3), [LABELS[lang][1]]);
    assert.ok(inboundOnly.hint.endsWith(NOTES[lang].inbound));
    assert.doesNotMatch(inboundOnly.hint.replace(env.t("Scroll the table to see all dates and columns."), ""), STOCK_WORDS[lang], lang + ": no stock claimed");

    const plain = table(env, part({ stock: false, inbound: false }));
    assert.equal(plain.head.length, 3);
    assert.equal(plain.hint, "", lang + ": no sentence without a use column");
  }
});

test("without projection the reference table keeps its own labels and no sentence", () => {
  for (const lang of LANGS) {
    const env = boot(lang);
    const p = part();
    delete p.projected_demand_cum;
    delete p.projected_supply_cum;
    const got = table(env, p);
    assert.deepEqual(got.head.map(spoken), [env.t("Date"), env.t("Demand"), env.t("Covered")]);
    assert.equal(got.hint, "");
  }
});

test("real payload, when given: running totals by source, labels and values for every critical part", { skip: !process.env.IS50_MONDAY_JSON }, () => {
  const payload = JSON.parse(fs.readFileSync(process.env.IS50_MONDAY_JSON, "utf8"));
  const keys = ["projected_demand_cum", "projected_supply_cum", "projected_stock_covered_cum", "projected_inbound_covered_cum"];
  for (const p of payload.critical_parts) {
    // The data really are uses, not balances: they never go down, and together they never exceed demand.
    for (let i = 0; i < p.projected_demand_cum.length; i += 1) {
      const s = p.projected_stock_covered_cum[i].units, n = p.projected_inbound_covered_cum[i].units;
      assert.ok(s + n <= p.projected_demand_cum[i].units, p.sku + " day " + i);
      if (i) {
        assert.ok(s >= p.projected_stock_covered_cum[i - 1].units);
        assert.ok(n >= p.projected_inbound_covered_cum[i - 1].units);
      }
    }
    for (const lang of LANGS) {
      const env = boot(lang);
      const got = table(env, p);
      assert.deepEqual(got.head.map(spoken).slice(3), LABELS[lang]);
      checkValues(lang, p, got, keys);
    }
  }
  const p4 = payload.critical_parts.find((p) => p.sku === "PART004");
  if (p4) {
    const at = (k, i) => p4[k].at(i).units;
    assert.deepEqual(keys.map((k) => at(k, 0)), [2, 233, 2, 0]);
    assert.deepEqual(keys.map((k) => at(k, -1)), [501, 495, 156, 339]);
  }
});
