"use strict";

// IS50-FORNECEDOR-2216-N: Pure Node test (no browser, no network) verifying the collapsible
// SUP-0003 receiving-check disclosure inside #monday-inbound in all 4 locales and strict
// contract gating against legacy or mismatched payloads.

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

const SNAPSHOT_SHA = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";
const PROOF_SHA = "a99a687c6ff75a364bc8973ee38133453df666d57bf8dfac3b257959a94d3820";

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
    this.title = "";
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
        const next = force === undefined ? !set.has(c) : Boolean(force);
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
    for (const item of items) if (item !== null && item !== undefined) this.children.push(item);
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
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) { this.attributes.delete(k); }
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
    const match = (n) => (sel.startsWith(".") ? n.classList.contains(sel.slice(1)) : sel.startsWith("#") ? n.id === sel.slice(1) : n.tagName === sel.toUpperCase());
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
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function validPayload() {
  return {
    mode: "simulation",
    release_allowed: false,
    as_of: "2026-12-07",
    snapshot_sha256: SNAPSHOT_SHA,
    assumed_life_days: 60,
    inbound_identity: { accepted_lines: 93 },
    projection: { expiry_unconfirmed: true, shelf_life_verified: false, delay_days: 0, assumed_life_days: 60 },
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
    inbound: [
      {
        shipment_id: "b4983ee8-64a8-4888-93c9-6b1ad13c527f",
        supplier_id: "SUP-0003",
        supplier_name: "Supplier Three",
        sku: "PART001",
        quantity: 151,
        baskets_waiting: 57,
        eta: "2026-12-13",
        eta_p50: "2026-12-13",
        eta_p90: "2026-12-15",
        ship_by: "2026-12-22",
        p_on_time: 0.99,
        on_time: 100,
        eligible: 100,
        rate_low: 0.95,
        rate_high: 1.0,
      },
    ],
    critical_parts: [],
    expiry_cliff: [],
    shelf_life_sensitivity: [],
    sensitivity: [],
    supplier_drafts: [],
    customers_at_risk: [],
    projection_reasons: {
      supplier_check: {
        mode: "simulation",
        release_allowed: false,
        expiry_verified: false,
        proof_sha256: PROOF_SHA,
        snapshot_sha256: SNAPSHOT_SHA,
        supplier: "SUP-0003",
        expiry_min: "2027-02-12",
        lines: [
          { sku: "PART001", line_id: "b4983ee8-64a8-4888-93c9-6b1ad13c527f-10", line_quantity: 151, eta: "2026-12-13" },
          { sku: "PART012", line_id: "be9cb7cb-6875-4cc7-b13c-61eb7257cbc2-30", line_quantity: 150, eta: "2026-12-12" },
        ],
        total: 62,
        strict: { before: 60, after: 62, orders: 366 },
        inclusive: { before: 58, after: 60, orders: 371 },
      },
    },
  };
}

async function boot(lang, payload) {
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

test("SUP-0003 supplier_check renders collapsed native details inside #monday-inbound in all 4 locales without duplication", async () => {
  const expected = {
    en: {
      summary: "Expiry simulation · SUP-0003",
      strictRe: /Strict rule \(>21d\): 60\/62 to 62\/62.*366 orders on time/,
      inclRe: /Inclusive rule \(>=21d\): 58\/62 to 60\/62.*371 orders on time/,
      noteRe: /ETA \+ 60 days.*zero delay.*one shipment absent.*not extra orders gained.*no release or guarantee/i,
    },
    "pt-BR": {
      summary: "Simular validade · SUP-0003",
      strictRe: /Regra estrita \(>21d\): de 60\/62 para 62\/62.*366 pedidos no prazo/,
      inclRe: /Regra inclusiva \(>=21d\): de 58\/62 para 60\/62.*371 pedidos no prazo/,
      noteRe: /ETA \+ 60 dias.*atraso zero.*uma ausência por vez.*Não são pedidos ganhos.*sem liberação nem garantia/i,
    },
    es: {
      summary: "Simular caducidad · SUP-0003",
      strictRe: /Regla estricta \(>21d\): de 60\/62 a 62\/62.*366 pedidos a tiempo/,
      inclRe: /Regla inclusiva \(>=21d\): de 58\/62 a 60\/62.*371 pedidos a tiempo/,
      noteRe: /ETA \+ 60 días.*retraso cero.*una ausencia por vez.*No son pedidos ganados.*sin liberación ni garantía/i,
    },
    "zh-Hans": {
      summary: "效期模拟 · SUP-0003",
      strictRe: /严格规则（>21天）.*366 个订单.*60\/62.*62\/62/,
      inclRe: /宽松规则（>=21天）.*371 个订单.*58\/62.*60\/62/,
      noteRe: /ETA \+ 60 天.*零延迟.*并非新增订单.*无放行或保证/,
    },
  };

  for (const [lang, exp] of Object.entries(expected)) {
    const ui = await boot(lang, validPayload());
    const inbound = ui.el("monday-inbound");
    const blocks = inbound.querySelectorAll(".mp-supplier-check");
    assert.equal(blocks.length, 1, `${lang}: exactly one supplier_check disclosure`);
    const details = blocks[0];
    assert.equal(details.tagName, "DETAILS", `${lang}: native details`);
    assert.equal(details.open, false, `${lang}: collapsed initially`);
    assert.equal(inbound.children.at(-1), details, `${lang}: appended after charts.renderInbound`);
    assert.equal(details.querySelector("summary").textContent, exp.summary, `${lang}: short summary`);

    const lines = details.querySelectorAll(".mp-supplier-check-line");
    assert.equal(lines.length, 2, `${lang}: 2 lines`);
    assert.match(lines[0].textContent, /PART001.*b4983ee8.*151/);
    assert.equal(lines[0].title, "b4983ee8-64a8-4888-93c9-6b1ad13c527f-10");
    assert.match(lines[1].textContent, /PART012.*be9cb7cb.*150/);
    assert.equal(lines[1].title, "be9cb7cb-6875-4cc7-b13c-61eb7257cbc2-30");

    const rules = details.querySelectorAll(".mp-supplier-check-rule");
    assert.equal(rules.length, 2);
    assert.match(rules[0].textContent, exp.strictRe, `${lang}: strict rule copy`);
    assert.match(rules[1].textContent, exp.inclRe, `${lang}: inclusive rule copy`);
    assert.match(details.querySelector(".mp-supplier-check-note").textContent, exp.noteRe, `${lang}: disclaimer note`);
    assert.doesNotMatch(details.textContent, /\u2014/, `${lang}: no em-dash`);

    // Language switch re-render must not duplicate disclosure
    ui.ctx.HolidayRushLanguage.setLanguage("en");
    assert.equal(inbound.querySelectorAll(".mp-supplier-check").length, 1, `${lang}: no duplication after language switch`);
  }
});

test("strict contract gate hides supplier_check on legacy or mismatched payloads without error", async () => {
  const cases = [
    ["different proof", (p) => { p.projection_reasons.supplier_check.proof_sha256 = "0".repeat(64); }],
    ["altered units", (p) => { p.projection_reasons.supplier_check.lines[0].line_quantity++; }],
    ["different date", (p) => { p.projection_reasons.supplier_check.expiry_min = "2027-02-11"; }],
    ["altered result", (p) => { p.projection_reasons.supplier_check.inclusive.after++; }],
    ["different life", (p) => { p.projection.assumed_life_days++; }],
    ["legacy without supplier_check", (p) => { delete p.projection_reasons; }],
    ["mode not simulation", (p) => { p.mode = "live"; }],
    ["release_allowed true", (p) => { p.release_allowed = true; }],
    ["expiry_unconfirmed false", (p) => { p.projection.expiry_unconfirmed = false; }],
    ["shelf_life_verified true", (p) => { p.projection.shelf_life_verified = true; }],
    ["delay_days non-zero", (p) => { p.projection.delay_days = 2; }],
    ["snapshot mismatch", (p) => { p.projection_reasons.supplier_check.snapshot_sha256 = "0".repeat(64); }],
    ["expiry_verified true", (p) => { p.projection_reasons.supplier_check.expiry_verified = true; }],
    ["incompatible waterfall net_on_time", (p) => { p.waterfall.net_on_time = 360; p.waterfall.recoverable_inbound = 265; }],
    ["extra key in supplier_check", (p) => { p.projection_reasons.supplier_check.extra = 1; }],
  ];

  for (const [label, mutate] of cases) {
    const p = validPayload();
    mutate(p);
    const ui = await boot("pt-BR", p);
    assert.equal(ui.el("monday-inbound").querySelectorAll(".mp-supplier-check").length, 0, `must hide on: ${label}`);
  }
});
