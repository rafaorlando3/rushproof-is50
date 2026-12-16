"use strict";

// IS50-INDICADORES-2116-N: Pure Node test (no browser, no network) verifying order units,
// masculine agreement, exact ETA+{days} zero-delay hypothesis, fixed-expiry delay model,
// and independent controls across all 4 locales in Monday panel indicators.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const OP_DIR = path.join(__dirname, "..", "operator");
const MESSAGES_SRC = fs.readFileSync(path.join(OP_DIR, "messages.js"), "utf8");
const LANG_SRC = fs.readFileSync(path.join(OP_DIR, "language.js"), "utf8");
const CHARTS_SRC = fs.readFileSync(path.join(OP_DIR, "monday-charts.js"), "utf8");
const MONDAY_SRC = fs.readFileSync(path.join(OP_DIR, "monday.js"), "utf8");
const MONDAY_HTML = fs.readFileSync(path.join(OP_DIR, "monday.html"), "utf8");

const CANONICAL_SHA = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.className = "";
    this.id = "";
    this.hidden = false;
    this.value = "";
    this.open = false;
    this.listeners = new Map();
    this._text = "";
    this.classList = {
      add: (...cls) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => set.add(c));
        this.className = [...set].join(" ");
      },
      remove: (...cls) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        cls.forEach((c) => set.delete(c));
        this.className = [...set].join(" ");
      },
      toggle: (c, force) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const has = set.has(c);
        const next = force === undefined ? !has : Boolean(force);
        if (next) set.add(c);
        else set.delete(c);
        this.className = [...set].join(" ");
        return next;
      },
      contains: (c) => this.className.split(/\s+/).includes(c),
    };
  }
  get textContent() {
    if (!this.children.length) return this._text;
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  set textContent(v) {
    this.children = [];
    this._text = v === null || v === undefined ? "" : String(v);
  }
  append(...items) {
    for (const item of items) {
      if (item === null || item === undefined) continue;
      this.children.push(item);
    }
  }
  replaceChildren(...items) {
    this.children = [];
    this._text = "";
    this.append(...items);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === "id") this.id = String(v);
    if (k === "class") this.className = String(v);
  }
  getAttribute(k) {
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(ev) {
    for (const fn of this.listeners.get(ev.type) || []) fn(ev);
    return true;
  }
  querySelectorAll(sel) {
    const out = [];
    const match = (n) => {
      if (sel.startsWith(".")) return n.classList.contains(sel.slice(1));
      if (sel.startsWith("#")) return n.id === sel.slice(1);
      return n.tagName === sel.toUpperCase();
    };
    const walk = (n) => {
      for (const c of n.children) {
        if (typeof c === "string") continue;
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

function collectText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (!node.children.length) return node._text || "";
  return node.children.map(collectText).join(" ").replace(/\s+/g, " ").trim();
}

function samplePayload(overrides = {}) {
  return {
    snapshot_sha256: CANONICAL_SHA,
    as_of: "2026-12-07",
    assumed_life_days: 60,
    inbound_identity: { accepted_lines: 93 },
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
    shelf_life_sensitivity: [
      { days: 22, baskets_on_time: 95 },
      { days: 45, baskets_on_time: 272 },
      { days: 60, baskets_on_time: 366 },
      { days: 75, baskets_on_time: 389 },
    ],
    sensitivity: [
      { delay_days: 0, baskets_on_time: 366 },
      { delay_days: 1, baskets_on_time: 366 },
      { delay_days: 7, baskets_on_time: 358 },
    ],
    supplier_drafts: [],
    customers_at_risk: [],
    ...overrides,
  };
}

async function bootMonday(lang, payload) {
  const byId = new Map();
  const ids = [
    "monday-skip-link", "monday-page-title", "monday-meta", "monday-simulation-note",
    "monday-status", "monday-status-title", "monday-status-detail", "monday-status-actions",
    "monday-retry-btn", "monday-fallback-queue", "monday-content",
    "monday-actions-heading", "monday-readonly-badge", "monday-primary-action",
    "monday-more-actions-wrap", "monday-more-actions-summary", "monday-secondary-actions",
    "monday-provenance", "monday-provenance-summary", "monday-provenance-note",
    "monday-prov-coverage-term", "monday-prov-coverage-desc",
    "monday-prov-inbound-term", "monday-prov-inbound-desc",
    "monday-prov-sim-term", "monday-prov-sim-desc",
    "monday-prov-native-term", "monday-prov-native-desc",
    "monday-kpis", "monday-fold-waterfall", "monday-waterfall-heading",
    "monday-waterfall-brief", "monday-waterfall",
    "monday-inbound-card", "monday-fold-inbound", "monday-inbound-heading",
    "monday-inbound-brief", "monday-inbound",
    "monday-parts-card", "monday-fold-parts", "monday-parts-heading",
    "monday-parts-brief", "monday-parts-tabs", "monday-curve",
    "monday-cliff-card", "monday-fold-cliff", "monday-cliff-heading",
    "monday-cliff-brief", "monday-cliff",
    "monday-whatif-card", "monday-fold-whatif", "monday-whatif-heading",
    "monday-whatif-brief", "monday-whatif-disclaimer", "monday-whatif-shelf", "monday-whatif-delay",
    "monday-drafts-card", "monday-fold-drafts", "monday-drafts-heading", "monday-drafts-brief",
    "monday-drafts-empty", "monday-drafts-body", "monday-draft-supplier", "monday-draft-supplier-label",
    "monday-draft-origin", "monday-draft-facts", "monday-draft-text", "monday-draft-text-label",
    "monday-draft-copy", "monday-draft-copy-status",
    "monday-customers-card", "monday-fold-customers", "monday-customers-heading",
    "monday-customers-brief", "monday-customers-pages", "monday-customers-list",
    "operator-language",
  ];
  for (const id of ids) {
    const n = new FakeNode(id.startsWith("monday-fold-") ? "details" : "div");
    n.id = id;
    byId.set(id, n);
  }
  const listeners = new Map();
  const doc = {
    readyState: "complete",
    title: "",
    documentElement: { lang },
    body: new FakeNode("body"),
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (_, tag) => new FakeNode(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent: (ev) => {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
      return true;
    },
  };
  const ctx = {
    document: doc,
    window: { innerWidth: 1280, addEventListener() {}, matchMedia: () => ({ matches: false }) },
    location: { search: "", pathname: "/monday.html", href: "http://localhost/monday.html" },
    console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, Boolean, Set, Map,
    Error, URLSearchParams, AbortController, setTimeout, clearTimeout,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    fetch: async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(payload)) }),
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(MESSAGES_SRC, ctx, { filename: "messages.js" });
  vm.runInContext(LANG_SRC, ctx, { filename: "language.js" });
  ctx.HolidayRushLanguage.setLanguage(lang);
  vm.runInContext(CHARTS_SRC, ctx, { filename: "monday-charts.js" });
  vm.runInContext(MONDAY_SRC, ctx, { filename: "monday.js" });
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  return { el: (id) => byId.get(id), ctx };
}

test("monday.html fallback heading names Order waterfall", () => {
  assert.match(MONDAY_HTML, /id="monday-waterfall-heading"[^>]*>Order waterfall</);
  assert.doesNotMatch(MONDAY_HTML, /id="monday-waterfall-heading"[^>]*>Basket waterfall</);
});

test("messages.js preserves existing basket keys and has zero duplicate keys", () => {
  const keys = [...MESSAGES_SRC.matchAll(/^\s+"((?:[^"\\]|\\.)+)":\s*\[/gm)].map((m) => m[1]);
  const seen = new Set();
  const dups = [];
  for (const k of keys) {
    if (seen.has(k)) dups.push(k);
    seen.add(k);
  }
  assert.deepEqual(dups, [], "no duplicate keys in messages.js");
  for (const preserved of ["Open baskets", "Basket waterfall", "Baskets", "Baskets on time", "Every basket in the SCO snapshot."]) {
    assert.ok(seen.has(preserved), `preserved key missing: ${preserved}`);
  }
});

test("Monday panel indicators use orders, exact ETA+days zero-delay hypothesis, fixed-expiry delay, and independent controls in all 4 locales", async () => {
  const specs = {
    en: {
      forbidden: /\b(basket|baskets)\b/i,
      kpiOpen: "Open orders",
      kpiComplete: "Complete today",
      wfHeading: "Order waterfall",
      wfTableCol: "Orders",
      whatifTableCol: "Orders on time",
      simPillRe: /366\/389 orders.*95 from stock.*\+271 inbound.*60 days.*no delay/i,
      wfSummaryRe: /389 open orders.*95.*192.*102.*271.*366.*60 days.*no delay/i,
      disclaimerRe: /Each chart changes one assumption.*original ETA plus 60 days/i,
      shelfLabelRe: /expected arrival \(no delay\)/i,
      shelfCapRe: /orders on time.*60 days.*no delay/i,
      delayLabelRe: /model expiry date fixed/i,
      delayCap7Re: /orders on time.*7 days late.*original ETA \+ 60 days/i,
      delayCap1Re: /orders on time.*1 day late.*original ETA \+ 60 days/i,
    },
    "pt-BR": {
      forbidden: /\b(cesta|cestas|completas|retidas)\b/i,
      kpiOpen: "Pedidos abertos",
      kpiComplete: "Completos hoje",
      wfHeading: "Cascata de pedidos",
      wfTableCol: "Pedidos",
      whatifTableCol: "Pedidos no prazo",
      simPillRe: /366\/389 pedidos.*95 com estoque.*\+271 com remessas.*60 dias.*sem atraso/i,
      wfSummaryRe: /389 pedidos abertos.*95.*192.*102.*271.*366.*60 dias.*sem atraso/i,
      disclaimerRe: /Cada gráfico muda uma hipótese.*chegada prevista original mais 60 dias/i,
      shelfLabelRe: /data prevista \(sem atraso\)/i,
      shelfCapRe: /pedidos no prazo.*60 dias.*sem atraso/i,
      delayLabelRe: /vencimento do modelo fixo/i,
      delayCap7Re: /pedidos no prazo.*atraso de 7 dias.*data prevista \+ 60 dias/i,
      delayCap1Re: /pedidos no prazo.*atraso de 1 dia.*data prevista \+ 60 dias/i,
    },
    es: {
      forbidden: /\b(cesta|cestas|completas|retenidas)\b/i,
      kpiOpen: "Pedidos abiertos",
      kpiComplete: "Completos hoy",
      wfHeading: "Cascada de pedidos",
      wfTableCol: "Pedidos",
      whatifTableCol: "Pedidos a tiempo",
      simPillRe: /366\/389 pedidos.*95 con existencias.*\+271 con envíos.*60 días.*sin retraso/i,
      wfSummaryRe: /389 pedidos abiertos.*95.*192.*102.*271.*366.*60 días.*sin retraso/i,
      disclaimerRe: /Cada gráfico cambia una hipótesis.*fecha prevista original más 60 días/i,
      shelfLabelRe: /fecha prevista \(sin retraso\)/i,
      shelfCapRe: /pedidos a tiempo.*60 días.*sin retraso/i,
      delayLabelRe: /caducidad del modelo fija/i,
      delayCap7Re: /pedidos a tiempo.*retraso de 7 días.*fecha prevista \+ 60 días/i,
      delayCap1Re: /pedidos a tiempo.*retraso de 1 día.*fecha prevista \+ 60 días/i,
    },
    "zh-Hans": {
      forbidden: /礼篮/,
      kpiOpen: "未完成订单",
      kpiComplete: "今日可完成",
      wfHeading: "订单瀑布图",
      wfTableCol: "订单",
      whatifTableCol: "按时订单",
      simPillRe: /366\/389 个订单.*库存满足 95.*到货增加 271.*假设保质期为 60 天且无延迟/,
      wfSummaryRe: /389 个未完成订单.*95.*192.*102.*正好 60 天到期且无延迟.*271.*366/,
      disclaimerRe: /各图单独模拟.*原预计到货日加 60 天/,
      shelfLabelRe: /自预计到货起的假设保质期（无延迟）/,
      shelfCapRe: /个订单按时完成.*保质期 60 天.*无延迟/,
      delayLabelRe: /模型到期日固定/,
      delayCap7Re: /个订单按时完成.*延迟 7 天.*原预计到货日加 60 天/,
      delayCap1Re: /个订单按时完成.*延迟 1 天.*原预计到货日加 60 天/,
    },
  };

  for (const [lang, sp] of Object.entries(specs)) {
    const ui = await bootMonday(lang, samplePayload());

    // 1. Gain pill: exact {days} (never 60+), orders, no delay, no em-dash
    const pill = ui.el("monday-simulation-note").textContent;
    assert.equal(ui.el("monday-simulation-note").hidden, false, `${lang}: sim pill visible`);
    assert.match(pill, sp.simPillRe, `${lang}: sim pill copy`);
    assert.doesNotMatch(pill, /60\+/, `${lang}: sim pill must not say 60+`);
    assert.doesNotMatch(pill, sp.forbidden, `${lang}: sim pill has no basket/feminine`);
    assert.doesNotMatch(pill, /\u2014/, `${lang}: sim pill has no em-dash`);

    // 2. KPI strip: orders + masculine agreement
    const kpiLabels = ui.el("monday-kpis").querySelectorAll(".mc-kpi-label").map((n) => n.textContent);
    assert.equal(kpiLabels[0], sp.kpiOpen, `${lang}: KPI open orders`);
    assert.equal(kpiLabels[1], sp.kpiComplete, `${lang}: KPI complete today`);
    const kpiText = collectText(ui.el("monday-kpis"));
    assert.doesNotMatch(kpiText, sp.forbidden, `${lang}: KPI strip has no basket/feminine`);
    assert.doesNotMatch(kpiText, /\u2014/, `${lang}: KPI strip has no em-dash`);

    // 3. Waterfall + accessible summary + accessible table
    assert.equal(ui.el("monday-waterfall-heading").textContent, sp.wfHeading, `${lang}: waterfall heading`);
    const wfBrief = ui.el("monday-waterfall-brief").textContent;
    assert.doesNotMatch(wfBrief, sp.forbidden, `${lang}: waterfall brief has no basket/feminine`);
    const wfText = collectText(ui.el("monday-waterfall"));
    assert.doesNotMatch(wfText, sp.forbidden, `${lang}: waterfall has no basket/feminine`);
    assert.doesNotMatch(wfText, /\u2014/, `${lang}: waterfall has no em-dash`);
    const wfSummary = ui.el("monday-waterfall").querySelector(".mc-summary").textContent;
    assert.match(wfSummary, sp.wfSummaryRe, `${lang}: waterfall accessible summary`);
    const wfTableHeaders = ui.el("monday-waterfall").querySelectorAll("th").map((n) => n.textContent);
    assert.equal(wfTableHeaders[1], sp.wfTableCol, `${lang}: waterfall table Orders column`);
    assert.equal(ui.el("monday-waterfall").querySelector("caption").textContent, sp.wfHeading, `${lang}: waterfall table caption`);

    // 4. What-if disclaimer + independent shelf-life and delay controls + tables
    const disc = ui.el("monday-whatif-disclaimer").textContent;
    assert.match(disc, sp.disclaimerRe, `${lang}: what-if disclaimer`);
    assert.doesNotMatch(disc, sp.forbidden, `${lang}: disclaimer has no basket/feminine`);
    assert.doesNotMatch(disc, /\u2014/, `${lang}: disclaimer has no em-dash`);

    const shelfText = collectText(ui.el("monday-whatif-shelf"));
    assert.match(shelfText, sp.shelfLabelRe, `${lang}: shelf label`);
    assert.match(shelfText, sp.shelfCapRe, `${lang}: shelf caption at 60d`);
    assert.doesNotMatch(shelfText, sp.forbidden, `${lang}: shelf chart has no basket/feminine`);
    assert.doesNotMatch(shelfText, /\u2014/, `${lang}: shelf chart has no em-dash`);
    assert.equal(ui.el("monday-whatif-shelf").querySelectorAll("th")[1].textContent, sp.whatifTableCol, `${lang}: shelf table header`);

    // Move delay slider to 1 day and 7 days to verify singular day + 358 orders with fixed expiry
    const delayInput = ui.el("monday-whatif-delay").querySelector("input");
    delayInput.value = "1";
    delayInput.dispatchEvent({ type: "input" });
    assert.match(collectText(ui.el("monday-whatif-delay").querySelector(".mc-big")), sp.delayCap1Re, `${lang}: delay 1 day caption`);
    delayInput.value = "2";
    delayInput.dispatchEvent({ type: "input" });
    const delayBig7 = collectText(ui.el("monday-whatif-delay").querySelector(".mc-big"));
    assert.match(delayBig7, /358/, `${lang}: delay 7 days shows 358`);
    assert.match(delayBig7, sp.delayCap7Re, `${lang}: delay 7 days caption`);
    const delayText = collectText(ui.el("monday-whatif-delay"));
    assert.match(delayText, sp.delayLabelRe, `${lang}: delay label`);
    assert.doesNotMatch(delayText, sp.forbidden, `${lang}: delay chart has no basket/feminine`);
    assert.doesNotMatch(delayText, /\u2014/, `${lang}: delay chart has no em-dash`);
    assert.equal(ui.el("monday-whatif-delay").querySelectorAll("th")[1].textContent, sp.whatifTableCol, `${lang}: delay table header`);
  }
});

test("dynamic assumed_life_days and singular agreement (no hardcoded 60)", async () => {
  const dynamicPayload = samplePayload({
    assumed_life_days: 45,
    waterfall: {
      total: 2,
      served_today: 1,
      lost_no_stock: 0,
      lost_expiry: 1,
      lost_competition: 0,
      recoverable_inbound: 1,
      net_on_time: 2,
    },
    shelf_life_sensitivity: [{ days: 45, baskets_on_time: 1 }],
    sensitivity: [{ delay_days: 0, baskets_on_time: 1 }],
  });

  const uiEn = await bootMonday("en", dynamicPayload);
  assert.match(uiEn.el("monday-simulation-note").textContent, /2\/2 orders.*1 from stock.*\+1 inbound.*45 days.*no delay/i);
  assert.doesNotMatch(uiEn.el("monday-simulation-note").textContent, /\b60\b/);
  assert.match(uiEn.el("monday-whatif-disclaimer").textContent, /45 days/);
  assert.doesNotMatch(uiEn.el("monday-whatif-disclaimer").textContent, /\b60\b/);
  assert.match(collectText(uiEn.el("monday-whatif-shelf").querySelector(".mc-big")), /1 order on time.*45 days/);
  assert.match(collectText(uiEn.el("monday-whatif-delay").querySelector(".mc-big")), /1 order on time.*\+ 45 days/);

  const uiPt = await bootMonday("pt-BR", dynamicPayload);
  assert.equal(uiPt.el("monday-waterfall-brief").textContent, "1 completo hoje · 1 retido");
  assert.match(uiPt.el("monday-simulation-note").textContent, /2\/2 pedidos.*1 com estoque.*\+1 com remessas.*45 dias.*sem atraso/i);

  const uiEs = await bootMonday("es", dynamicPayload);
  assert.equal(uiEs.el("monday-waterfall-brief").textContent, "1 completo hoy · 1 retenido");
  assert.match(uiEs.el("monday-simulation-note").textContent, /2\/2 pedidos.*1 con existencias.*\+1 con envíos.*45 días.*sin retraso/i);
});
