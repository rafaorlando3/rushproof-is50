"use strict";
// Black-box Node DOM test for collapsed projection_reasons detail inside Customers at risk (IS50-DETALHE-0804).
// Usage: node --test tests/test_monday_projection_detail.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const test = require("node:test");
const assert = require("node:assert/strict");

const SOURCE = path.join(__dirname, "..", "operator", "monday.js");
const CODE = fs.readFileSync(SOURCE, "utf8");
const CHARTS_CODE = fs.readFileSync(path.join(path.dirname(SOURCE), "monday-charts.js"), "utf8");

class Node {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.hidden = false;
    this.open = false;
    this.value = "";
    this.href = "";
    this.type = "";
    this.className = "";
    this._text = "";
    this._id = "";
  }
  get id() { return this._id; }
  set id(v) { this._id = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children.forEach((c) => (c.parentNode = null)); this.children = []; this._text = String(v); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.body; }
  setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === "id") this._id = String(v); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) { this.attributes.delete(k); }
  _adopt(child) { if (child.parentNode) child.remove(); child.parentNode = this; return child; }
  append(...kids) { for (const k of kids) this.children.push(this._adopt(typeof k === "string" ? textNode(this.ownerDocument, k) : k)); }
  replaceChildren(...kids) { this.children.forEach((c) => (c.parentNode = null)); this.children = []; this._text = ""; this.append(...kids); }
  insertBefore(node, ref) {
    this._adopt(node);
    const i = this.children.indexOf(ref);
    if (i < 0) throw new Error("insertBefore: reference is not a child");
    this.children.splice(i, 0, node);
    return node;
  }
  remove() { if (this.parentNode) { const p = this.parentNode; p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; } }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  dispatchEvent(ev) { for (const fn of this.listeners.get(ev.type) || []) fn(ev); return true; }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
  findAll(pred) { const out = []; this.walk((n) => { if (pred(n)) out.push(n); }); return out; }
}

function textNode(doc, text) { const n = new Node(doc, "#text"); n._text = text; return n; }

function makeDocument() {
  const doc = { listeners: new Map(), title: "" };
  doc.body = new Node(doc, "body");
  doc.documentElement = { lang: "en" };
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new Node(doc, tag);
  doc.getElementById = (id) => {
    let found = null;
    doc.body.walk((n) => { if (!found && n.id === id) found = n; });
    if (found || id === "monday-customers-pages") return found;
    const node = new Node(doc, id.includes("list") ? "ul" : id.includes("btn") ? "button" : "div");
    node.id = id;
    if (id === "monday-customers-list") {
      const fold = doc.getElementById("monday-fold-customers");
      const mount = new Node(doc, "div");
      mount.id = "monday-customers-pages";
      fold.append(mount);
      fold.append(node);
    } else {
      doc.body.append(node);
    }
    return node;
  };
  doc.addEventListener = (type, fn) => { if (!doc.listeners.has(type)) doc.listeners.set(type, []); doc.listeners.get(type).push(fn); };
  doc.dispatch = (type) => (doc.listeners.get(type) || []).forEach((fn) => fn({ type }));
  return doc;
}

const SHA_OK = "a".repeat(64);
const ORD_A = "11111111-1111-4111-8111-111111111111";
const ORD_B = "22222222-2222-4222-8222-222222222222";
const ORD_C = "33333333-3333-4333-8333-333333333333";

function validPayload(overrides = {}) {
  return {
    as_of: "2026-12-11",
    snapshot_sha256: SHA_OK,
    mode: "simulation",
    release_allowed: false,
    assumed_life_days: 60,
    waterfall: { total: 389, served_today: 95, lost_expiry: 10, lost_competition: 284 },
    reality: { protected_order_ids: [] },
    projection: {
      recovered_order_ids: [], assumed_life_days: 60, delay_days: 0, expiry_unconfirmed: true,
      shelf_life_verified: false, separate_from_stock: true,
      basis: "guarded_atomic_fefo", expiry_anchor: "eta_plus_assumed_life",
    },
    customers_at_risk: [
      { order_id: ORD_A, ship_by: "2027-01-25", cause: "expiry", case_available: true },
      { order_id: ORD_B, ship_by: "2027-01-24", cause: "competition", case_available: false },
      { order_id: ORD_C, ship_by: "2027-01-22", cause: "no_stock", case_available: true },
    ],
    projection_reasons: {
      mode: "simulation",
      release_allowed: false,
      snapshot_sha256: SHA_OK,
      as_of: "2026-12-11",
      assumed_life_days: 60,
      expiry_unconfirmed: true,
      rows: [
        {
          order_id: ORD_A,
          ship_by: "2027-01-25",
          stage: "supply",
          parts: [
            { sku: "PART005", required: 1, eligible: 0, after_protection: 0, after_joint: 0, late: 0, expired: 1, reason: "supply" },
            { sku: "PART001", required: 1, eligible: 2, after_protection: 0, after_joint: 0, late: 0, expired: 0, reason: "protected" },
            { sku: "PART004", required: 1, eligible: 2, after_protection: 2, after_joint: 0, late: 0, expired: 0, reason: "competition" },
          ],
        },
        {
          order_id: ORD_B,
          ship_by: "2027-01-24",
          stage: "protected",
          parts: [
            { sku: "PART001", required: 1, eligible: 3, after_protection: 0, after_joint: 0, late: 0, expired: 0, reason: "protected" },
          ],
        },
      ],
    },
    ...overrides,
  };
}

async function runHarness(payloadObj, { withOrderDelta = false } = {}) {
  const doc = makeDocument();
  let lang = "en";
  const fetches = [];
  const ctx = {
    document: doc, console, Intl, Date, JSON, Math, Promise, URLSearchParams, Object, Array, String, Number, Boolean, Set, Map,
    setTimeout, clearTimeout, AbortController, innerWidth: 320,
    HolidayRushLanguage: { getLanguage: () => lang },
    fetch: async (url) => { fetches.push(url); return { ok: true, json: async () => payloadObj }; },
  };
  if (withOrderDelta) {
    ctx.RushProofOrderDelta = {
      buildNote({ orderId }) {
        const p = doc.createElement("p");
        p.className = "mp-order-delta-note";
        p.textContent = `delta:${orderId.slice(0, 8)}`;
        return p;
      },
    };
  }
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(CHARTS_CODE, ctx);
  for (const key of Object.keys(ctx.RushProofMondayCharts)) {
    if (key.startsWith("render")) ctx.RushProofMondayCharts[key] = () => {};
  }
  vm.runInContext(CODE, ctx, { filename: "monday.js" });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  await flush(); await flush();
  return {
    doc,
    fetches,
    items: () => doc.getElementById("monday-customers-list").children,
    setLang(v) { lang = v; doc.dispatch("holidayrush:languagechange"); },
  };
}

test("renders collapsed details inside order text, groups SKUs, preserves links and order_delta, no extra fetch", async () => {
  const h = await runHarness(validPayload(), { withOrderDelta: true });
  assert.equal(h.fetches.length, 1);

  const items = h.items();
  assert.equal(items.length, 3);

  // ORD_A: has openCase link AND collapsed projection details inside .mp-action-item-text
  const [liA, liB, liC] = items;
  assert.equal(liA.findAll((n) => n.tagName === "A").length, 1);
  const textA = liA.children[0];
  assert.equal(textA.className, "mp-action-item-text");
  const detailsA = textA.findAll((n) => n.tagName === "DETAILS");
  assert.equal(detailsA.length, 1);
  assert.equal(detailsA[0].open, false);
  const summaryA = detailsA[0].findAll((n) => n.tagName === "SUMMARY")[0];
  assert.match(summaryA.getAttribute("aria-label"), /11111111/);
  const linesA = detailsA[0].findAll((n) => n.tagName === "LI").map((n) => n.textContent);
  assert.equal(linesA.length, 3);
  assert.match(linesA[0], /PART005/);
  assert.match(linesA[1], /PART001/);
  assert.match(linesA[2], /PART004/);

  // ORD_B: case_available=false -> coexists with RushProofOrderDelta note without conflict
  const textB = liB.children[0];
  assert.equal(textB.findAll((n) => n.tagName === "DETAILS").length, 1);
  assert.equal(textB.findAll((n) => n.className === "mp-order-delta-note").length, 1);

  // ORD_C: not present in projection_reasons -> omitted cleanly
  assert.equal(liC.findAll((n) => n.tagName === "DETAILS").length, 0);
});

test("supports all four UI languages on language change", async () => {
  const h = await runHarness(validPayload());
  const expectations = [
    ["en", /Why still held/, /Not enough eligible supply: PART005/],
    ["pt-BR", /Por que segue retida/, /Sem oferta elegível suficiente: PART005/],
    ["es", /Por qué sigue retenida/, /Sin oferta elegible suficiente: PART005/],
    ["zh-Hans", /为何仍暂扣/, /合格供应不足：PART005/],
  ];
  for (const [lang, sumRe, lineRe] of expectations) {
    h.setLang(lang);
    const details = h.items()[0].findAll((n) => n.tagName === "DETAILS")[0];
    const summary = details.findAll((n) => n.tagName === "SUMMARY")[0];
    const firstLine = details.findAll((n) => n.tagName === "LI")[0];
    assert.match(summary.textContent, sumRe);
    assert.match(firstLine.textContent, lineRe);
  }
});

test("rejects stale, duplicate, recovered, mismatched ship_by, or inconsistent projection_reasons", async () => {
  // 1. Stale snapshot_sha256
  const stale = validPayload();
  stale.projection_reasons.snapshot_sha256 = "b".repeat(64);
  assert.equal((await runHarness(stale)).items()[0].findAll((n) => n.tagName === "DETAILS").length, 0);

  // 2. Stale as_of
  const staleDate = validPayload();
  staleDate.projection_reasons.as_of = "2026-12-10";
  assert.equal((await runHarness(staleDate)).items()[0].findAll((n) => n.tagName === "DETAILS").length, 0);

  // 3. Mismatched ship_by for ORD_A (ORD_B still valid)
  const badShip = validPayload();
  badShip.projection_reasons.rows[0].ship_by = "2027-01-26";
  const hBadShip = await runHarness(badShip);
  assert.equal(hBadShip.items()[0].findAll((n) => n.tagName === "DETAILS").length, 0);
  assert.equal(hBadShip.items()[1].findAll((n) => n.tagName === "DETAILS").length, 1);

  // 4. Duplicate order_id rejected
  const dup = validPayload();
  dup.projection_reasons.rows.push({ ...dup.projection_reasons.rows[0] });
  const hDup = await runHarness(dup);
  assert.equal(hDup.items()[0].findAll((n) => n.tagName === "DETAILS").length, 0);
  assert.equal(hDup.items()[1].findAll((n) => n.tagName === "DETAILS").length, 1);

  // 5. Recovered order ID rejected
  const rec = validPayload();
  rec.projection.recovered_order_ids = [ORD_A];
  const hRec = await runHarness(rec);
  assert.equal(hRec.items()[0].findAll((n) => n.tagName === "DETAILS").length, 0);
  assert.equal(hRec.items()[1].findAll((n) => n.tagName === "DETAILS").length, 1);

  // 6. Wrong release_allowed or expiry_unconfirmed or assumed_life_days
  const badEnv = validPayload();
  badEnv.projection_reasons.release_allowed = true;
  assert.equal((await runHarness(badEnv)).items()[0].findAll((n) => n.tagName === "DETAILS").length, 0);

  const badLife = validPayload();
  badLife.projection_reasons.assumed_life_days = 45;
  assert.equal((await runHarness(badLife)).items()[0].findAll((n) => n.tagName === "DETAILS").length, 0);

  // 7. Inconsistent part reason vs balances (claims competition when A < required)
  const badReason = validPayload();
  badReason.projection_reasons.rows[1].parts[0].eligible = 0;
  badReason.projection_reasons.rows[1].parts[0].reason = "competition";
  const hBadReason = await runHarness(badReason);
  assert.equal(hBadReason.items()[0].findAll((n) => n.tagName === "DETAILS").length, 1);
  assert.equal(hBadReason.items()[1].findAll((n) => n.tagName === "DETAILS").length, 0);
});

test("never annotate protected orders, conflicting assumptions or duplicate customers", async () => {
  for (const corrupt of [
    p => p.reality.protected_order_ids.push(ORD_A),
    p => p.customers_at_risk.push({ ...p.customers_at_risk[0] }),
    p => { p.projection.shelf_life_verified = true; },
    p => { p.projection.delay_days = 1; },
    p => { delete p.projection.recovered_order_ids; },
    p => { delete p.mode; },
  ]) {
    const payload = validPayload();
    corrupt(payload);
    const h = await runHarness(payload);
    assert.equal(h.items()[0].findAll(n => n.tagName === "DETAILS").length, 0);
  }
});

test("shortcut seeks the first pending order, skips recovered rows and keeps ordinary paging", async () => {
  const f = validPayload();
  const earlier = Array.from({length: 27}, (_, i) => ({
    order_id: "recovered-" + i, ship_by: "2027-01-21", cause: "competition"
  }));
  f.customers_at_risk.unshift(...earlier);
  f.projection.recovered_order_ids = earlier.map(x => x.order_id);
  const h = await runHarness(f);
  const pages = h.doc.getElementById("monday-customers-pages");
  const list = h.doc.getElementById("monday-customers-list");
  const jump = pages.findAll(n => n.className.includes("mp-proj-jump"));
  assert.equal(jump.length, 1);
  let focused;
  list.querySelector = selector => {
    const el = list.findAll(n => n.className === selector.slice(1))[0];
    el.focus = () => { focused = el.getAttribute("aria-label"); };
    el.scrollIntoView = () => {};
    return el;
  };
  assert.equal(list.findAll(n => n.tagName === "SUMMARY").length, 0);
  jump[0].dispatchEvent({type:"click"});
  assert.match(focused, /11111111/);
  assert.equal(h.items().length, 6);
  assert.equal(list.findAll(n => n.tagName === "DETAILS" && n.open).length, 0);
  pages.findAll(n => n.dataset.pageStep === "prev")[0].dispatchEvent({type:"click"});
  assert.equal(h.items().length, 12);
  assert.equal(h.fetches.length, 1);
  delete f.projection_reasons;
  const legacy = await runHarness(f);
  assert.equal(legacy.doc.body.findAll(n => n.className.includes("mp-proj-jump")).length, 0);
});
