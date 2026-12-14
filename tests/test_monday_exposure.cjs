"use strict";
// Node VM test for optional strict-only projection_reasons.exposure note inside #monday-fold-customers (IS50-DEPENDENCIA-0834).
// Usage: node --test tests/test_monday_exposure.cjs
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
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return i >= 0 && i + 1 < this.parentNode.children.length ? this.parentNode.children[i + 1] : null;
  }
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
  click() { if (this.getAttribute("disabled") !== null || this.disabled) return; this.dispatchEvent({ type: "click", target: this }); }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
  findAll(pred) { const out = []; this.walk((n) => { if (pred(n)) out.push(n); }); return out; }
  querySelector(sel) {
    if (sel.startsWith(".")) {
      const cls = sel.slice(1);
      return this.findAll((n) => String(n.className).split(/\s+/).includes(cls))[0] || null;
    }
    return null;
  }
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

function makeRows(n) {
  return Array.from({ length: n }, (_, i) => ({
    order_id: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    ship_by: "2027-01-25",
    stage: "supply",
    parts: [
      { sku: "PART002", required: 1, eligible: 0, after_protection: 0, after_joint: 0, late: 0, expired: 1, reason: "supply" },
    ],
  }));
}

function makeIds(prefix, n) {
  return Array.from({ length: n }, (_, i) => `${prefix}000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
}

function makePayload(overrides = {}) {
  const pendingRows = makeRows(23);
  const protectedIds = makeIds("20", 95);
  const recoveredIds = makeIds("30", 271);
  return {
    as_of: "2026-12-11",
    snapshot_sha256: SHA_OK,
    mode: "simulation",
    release_allowed: false,
    assumed_life_days: 60,
    reality: {
      basis: "atomic_fefo_on_hand", served_baskets: 95, protected_baskets: 95,
      protected_order_ids: protectedIds,
    },
    projection: {
      expiry_unconfirmed: true,
      shelf_life_verified: false,
      assumed_life_days: 60,
      delay_days: 0,
      basis: "guarded_atomic_fefo",
      expiry_anchor: "eta_plus_assumed_life",
      separate_from_stock: true,
      protected_baskets: 95, recovered_baskets: 271, guarded_baskets_on_time: 366,
      reference_baskets_on_time: 366, reference_order_ids: [...recoveredIds, ...protectedIds],
      reference_gained_order_ids: [...recoveredIds], reference_lost_order_ids: [],
      recovered_order_ids: recoveredIds,
    },
    waterfall: { net_on_time: 366, recoverable_inbound: 271, total: 389, served_today: 95, lost_expiry: 10, lost_competition: 284 },
    customers_at_risk: pendingRows.map((r) => ({
      order_id: r.order_id,
      ship_by: r.ship_by,
      cause: "expiry",
      case_available: true,
    })),
    projection_reasons: {
      mode: "simulation",
      release_allowed: false,
      snapshot_sha256: SHA_OK,
      as_of: "2026-12-11",
      assumed_life_days: 60,
      expiry_unconfirmed: true,
      rows: pendingRows,
      exposure: {
        min_shelf_life_days: 21,
        original: 95,
        served: 366,
        reference_dependent: 44,
        guarded_dependent: 0,
      },
    },
    ...overrides,
  };
}

async function runHarness(payloads) {
  const doc = makeDocument();
  let lang = "en";
  const fetches = [];
  const queue = Array.isArray(payloads) ? [...payloads] : [payloads];
  const ctx = {
    document: doc, console, Intl, Date, JSON, Math, Promise, URLSearchParams, Object, Array, String, Number, Boolean, Set, Map,
    setTimeout, clearTimeout, AbortController, innerWidth: 1280,
    HolidayRushLanguage: { getLanguage: () => lang },
    fetch: async (url) => { fetches.push(url); const body = queue.shift(); return { ok: true, json: async () => body }; },
  };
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
    fold: () => doc.getElementById("monday-fold-customers"),
    exposures: () => doc.getElementById("monday-fold-customers").findAll((n) => n.className === "mp-exposure"),
    setLang(v) { lang = v; doc.dispatch("holidayrush:languagechange"); },
    async reload() { doc.getElementById("monday-retry-btn").click(); await flush(); await flush(); },
  };
}

test("renders single mp-exposure paragraph inside collapsed #monday-fold-customers before pager, no buttons/links, 4 languages without em-dash", async () => {
  const h = await runHarness(makePayload());
  assert.equal(h.fetches.length, 1);
  assert.equal(h.fold().open, false);

  const notes = h.exposures();
  assert.equal(notes.length, 1);
  const note = notes[0];
  assert.equal(note.tagName, "P");
  assert.equal(note.findAll((n) => n.tagName === "BUTTON" || n.tagName === "A").length, 0);

  // Positioned right before #monday-customers-pages inside #monday-fold-customers.
  const kids = h.fold().children;
  const noteIdx = kids.indexOf(note);
  const pagerIdx = kids.indexOf(h.doc.getElementById("monday-customers-pages"));
  assert.ok(noteIdx >= 0 && pagerIdx > noteIdx);

  // Verify 4 languages, no duplication, no em-dash or en-dash.
  const checks = [
    ["en", /366/, /95/, /44/, /0/, /60/],
    ["pt-BR", /Mesmos 366 pedidos projetados/, /95/, /44/, /0/, /60/],
    ["es", /Mismos 366 pedidos proyectados/, /95/, /44/, /0/, /60/],
    ["zh-Hans", /366/, /95/, /44/, /0/, /60/],
  ];
  for (const [lang, ...patterns] of checks) {
    h.setLang(lang);
    const cur = h.exposures();
    assert.equal(cur.length, 1);
    const txt = cur[0].textContent;
    assert.equal(/[—–]/.test(txt), false, `Dash found in ${lang}: ${txt}`);
    for (const re of patterns) assert.match(txt, re);
  }
});

test("updates and removes mp-exposure cleanly without duplicating on reload", async () => {
  const p1 = makePayload();
  const p2 = makePayload();
  p2.projection_reasons.exposure.reference_dependent = 41;
  const p3 = makePayload();
  delete p3.projection_reasons.exposure;

  const h = await runHarness([p1, p2, p3]);
  assert.equal(h.exposures().length, 1);
  assert.match(h.exposures()[0].textContent, /44/);

  await h.reload();
  assert.equal(h.exposures().length, 1);
  assert.match(h.exposures()[0].textContent, /41/);

  await h.reload();
  assert.equal(h.exposures().length, 0);
});

test("rejects inclusive rule, nonzero guarded_dependent, reference <= guarded, mismatched counts, or mismatched plan IDs", async () => {
  // 1. Inclusive (min_shelf_life_days=20)
  const pInc = makePayload();
  pInc.projection_reasons.exposure.min_shelf_life_days = 20;
  assert.equal((await runHarness(pInc)).exposures().length, 0);

  // 2. Nonzero guarded_dependent
  const pGuard = makePayload();
  pGuard.projection_reasons.exposure.guarded_dependent = 1;
  assert.equal((await runHarness(pGuard)).exposures().length, 0);

  // 3. Reference not greater than guarded
  const pEq = makePayload();
  pEq.projection_reasons.exposure.reference_dependent = 0;
  assert.equal((await runHarness(pEq)).exposures().length, 0);

  // 4. Mismatched served + pending != total
  const pBadSum = makePayload();
  pBadSum.projection_reasons.exposure.served = 365;
  assert.equal((await runHarness(pBadSum)).exposures().length, 0);

  // 5. Mismatched original != waterfall.served_today
  const pBadOrig = makePayload();
  pBadOrig.projection_reasons.exposure.original = 96;
  assert.equal((await runHarness(pBadOrig)).exposures().length, 0);

  for (const id of ["not-in-plan", makePayload().projection.reference_order_ids[1]]) {
    const swapped = makePayload();
    swapped.projection.reference_order_ids[0] = id;
    assert.equal((await runHarness(swapped)).exposures().length, 0);
  }
  // Reject unknown fields even with valid IDs.
  const pBadIds = makePayload();
  pBadIds.projection_reasons.exposure.reference_ids_sha256 = "c".repeat(64);
  pBadIds.projection_reasons.exposure.guarded_ids_sha256 = "d".repeat(64);
  assert.equal((await runHarness(pBadIds)).exposures().length, 0);

  // 7. Stale snapshot_sha256
  const pStale = makePayload();
  pStale.projection_reasons.snapshot_sha256 = "e".repeat(64);
  assert.equal((await runHarness(pStale)).exposures().length, 0);
});

test("a failed refresh clears the old comparison and a retry renders it once", async () => {
  const bad = makePayload();
  bad.waterfall.net_on_time++;
  const h = await runHarness([makePayload(), bad, makePayload()]);
  assert.equal(h.exposures().length, 1);
  await h.reload();
  assert.equal(h.exposures().length, 0);
  await h.reload();
  assert.equal(h.exposures().length, 1);
});
