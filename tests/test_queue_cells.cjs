"use strict";
// Exercise translated, accessible queue rows without a browser dependency.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert/strict");

const BASE = path.join(__dirname, "..", "operator");
const read = (name) => fs.readFileSync(path.join(BASE, name), "utf8");
const QUEUE_JS = read("queue.js");
const QUEUE_HTML = read("queue.html");
const LANGUAGE_JS = read("language.js");
const MESSAGES_JS = read("messages.js");

// ---------- tiny DOM ----------
function parseSelector(sel) {
  const m = sel.trim().match(/^([a-z0-9]*)((?:\.[\w-]+)*)((?:\[[\w-]+\])*)$/i);
  if (!m) throw new Error("unsupported selector " + sel);
  return { tag: m[1].toUpperCase(), classes: (m[2].match(/[\w-]+/g) || []), attrs: (m[3].match(/[\w-]+/g) || []) };
}
function matchesOne(n, s) {
  if (!n.tagName || n.tagName === "#TEXT") return false;
  if (s.tag && n.tagName !== s.tag) return false;
  const cls = String(n.className || "").split(/\s+/);
  if (!s.classes.every((c) => cls.includes(c))) return false;
  return s.attrs.every((a) => n.hasAttribute(a));
}
class Node {
  constructor(doc, tag) {
    Object.assign(this, { ownerDocument: doc, tagName: String(tag).toUpperCase(), childNodes: [], parentNode: null,
      attrs: new Map(), listeners: new Map(), hidden: false, value: "", href: "", title: "", className: "", _text: "", id: "" });
    const node = this;
    this.classList = {
      add(c) { const s = new Set(node.className.split(/\s+/).filter(Boolean)); s.add(c); node.className = [...s].join(" "); },
      remove(c) { node.className = node.className.split(/\s+/).filter((x) => x && x !== c).join(" "); },
      contains(c) { return node.className.split(/\s+/).includes(c); },
    };
  }
  get children() { return this.childNodes.filter((c) => c.tagName !== "#TEXT"); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] || null; }
  get textContent() { return this.tagName === "#TEXT" ? this._text : this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) { this.childNodes.forEach((c) => (c.parentNode = null)); this.childNodes = []; if (String(v)) this.appendChild(text(this.ownerDocument, String(v))); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); this.ownerDocument.created += 0; return c; }
  append(...kids) { kids.forEach((k) => this.appendChild(typeof k === "string" ? text(this.ownerDocument, k) : k)); }
  removeChild(c) { this.childNodes.splice(this.childNodes.indexOf(c), 1); c.parentNode = null; return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  before(n) { const p = this.parentNode; if (n.parentNode) n.parentNode.removeChild(n); n.parentNode = p; p.childNodes.splice(p.childNodes.indexOf(this), 0, n); }
  matches(sel) { return sel.split(",").some((s) => matchesOne(this, parseSelector(s))); }
  closest(sel) { for (let n = this; n && n.tagName; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) { const out = []; const walk = (n) => n.children.forEach((c) => { if (c.matches(sel)) out.push(c); walk(c); }); walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
  dispatchEvent(ev) { for (let n = this; n; n = n.parentNode) for (const fn of n.listeners.get(ev.type) || []) fn(ev); return true; }
  focus() { this.ownerDocument.activeElement = this; }
}
function text(doc, t) { const n = new Node(doc, "#text"); n._text = t; return n; }

function makeDocument() {
  const doc = { created: 0, readyState: "complete", documentElement: { lang: "en" } };
  doc.body = new Node(doc, "body");
  doc.activeElement = doc.body;
  doc.listeners = new Map();
  doc.createElement = (tag) => { doc.created += 1; return new Node(doc, tag); };
  doc.createTextNode = (t) => text(doc, t);
  doc.addEventListener = (t, fn) => { if (!doc.listeners.has(t)) doc.listeners.set(t, []); doc.listeners.get(t).push(fn); };
  doc.dispatchEvent = (ev) => { (doc.listeners.get(ev.type) || []).forEach((fn) => fn(ev)); return true; };
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  const byId = new Map();
  doc.getElementById = (id) => {
    if (byId.has(id)) return byId.get(id);
    if (id === "operator-language") return null;
    const tag = id === "queue-body" ? "tbody" : id.startsWith("btn-") ? "button" : id === "order-search" ? "input" : id === "cause-filter" ? "select" : "div";
    const node = new Node(doc, tag);
    node.id = id;
    if (id === "cause-filter") node.value = "all";
    byId.set(id, node);
    if (id === "queue-results") doc.body.appendChild(node);
    else if (id === "queue-body") doc.getElementById("queue-table-wrap").appendChild(node);
    else doc.getElementById("queue-results").appendChild(node);
    return node;
  };
  return doc;
}

const UUID = (i) => `${(0x10000000 + i).toString(16)}-0000-4000-8000-${String(i).padStart(12, "0")}`;
function orders(n) {
  return Array.from({ length: n }, (_, i) => ({
    order_id: UUID(i), ship_by: `2026-12-${String(11 + (i % 15)).padStart(2, "0")}`,
    cause: i % 3 ? "allocation_competition" : "structural_shortage",
    shortfall_sku_count: 1 + (i % 4 === 0 ? 1 : 0), supplier_available: i % 5 !== 0,
  }));
}

async function boot({ withLanguage = true, lang = "en", n = 293, list } = {}) {
  const doc = makeDocument();
  const store = new Map([["holiday-rush-language", lang]]);
  const ctx = {
    document: doc, console, Promise, JSON, Math, Object, Array, String, Number, Boolean, Map, Set, WeakMap, RegExp,
    setTimeout, clearTimeout, AbortController, encodeURIComponent,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    history: { state: null, replaceState(s) { this.state = s; } },
    performance: { getEntriesByType: () => [{ type: "navigate" }] },
    fetch: async () => ({ ok: true, json: async () => ({ snapshot: { as_of: "2026-12-11", sha256: "a".repeat(64) }, orders: list || orders(n) }) }),
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(MESSAGES_JS, ctx);
  if (withLanguage) vm.runInContext(LANGUAGE_JS, ctx);
  vm.runInContext(QUEUE_JS, ctx);
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  const body = doc.getElementById("queue-body");
  return { doc, ctx, body, rows: () => body.children };
}

// Text a screen reader gets from a node: skip aria-hidden subtrees.
function spoken(n) {
  if (n.tagName === "#TEXT") return n._text;
  if (n.getAttribute("aria-hidden") === "true") return "";
  return n.childNodes.map(spoken).join("");
}

const HEADERS = [...QUEUE_HTML.matchAll(/<th\b([^>]*)>([^<]+)<\/th>/g)].map((m) => ({ attrs: m[1], text: m[2].trim() }));
const results = [];
let finished = false;
process.exitCode = 1;
process.on("exit", () => { if (!finished) console.log(`harness did not finish: ${results.length} results`); });
async function test(name, fn) {
  try { await fn(); results.push(["ok", name]); } catch (e) { results.push(["FAIL", `${name}: ${e.message}`]); }
}

(async () => {
  await test("queue.html keeps one semantic table with explicit roles and scoped headers in order", () => {
    assert.equal((QUEUE_HTML.match(/<table\b/g) || []).length, 1);
    assert.match(QUEUE_HTML, /<div id="queue-table-wrap"[^>]*>\s*<table class="data-table" role="table">\s*<thead role="rowgroup">\s*<tr role="row">/);
    assert.match(QUEUE_HTML, /<tbody id="queue-body" role="rowgroup"><\/tbody>/);
    assert.deepEqual(HEADERS.map((h) => h.text), ["Order ID", "Due", "Cause", "Short items", "Inbound supply"]);
    for (const h of HEADERS) assert.match(h.attrs, /scope="col" role="columnheader"/);
    assert.doesNotMatch(QUEUE_HTML, /display\s*:\s*none/);
  });

  await test("every row: role row, five cells, hidden label first, then the same value as before", async () => {
    const { rows } = await boot();
    assert.equal(rows().length, 24);
    for (const tr of rows()) {
      assert.equal(tr.getAttribute("role"), "row");
      assert.equal(tr.children.length, 5);
      tr.children.forEach((td, i) => {
        assert.equal(td.tagName, "TD");
        assert.equal(td.getAttribute("role"), "cell");
        const label = td.childNodes[0];
        assert.equal(label.tagName, "SPAN");
        assert.equal(label.className, "queue-cell-label");
        assert.equal(label.getAttribute("aria-hidden"), "true");
        assert.equal(label.textContent, HEADERS[i].text);
        assert.equal(td.querySelectorAll(".queue-cell-label").length, 1);
      });
    }
    const [id, due, cause, count, action] = rows()[0].children;
    const order = UUID(0);
    const link = id.querySelector(".queue-order-link");
    assert.equal(link.href, "/?case=" + encodeURIComponent(order), "full UUID in the destination");
    assert.equal(link.getAttribute("aria-label"), `Open order ${order} in triage`);
    assert.equal(spoken(due), "2026-12-11");
    assert.match(cause.querySelector("span.badge").textContent, /Structural shortage/);
    assert.equal(spoken(count), "2");
    assert.equal(count.className, "num");
    assert.equal(id.className, "mono");
    assert.ok(action.querySelector(".action-links"));
    const sup = rows()[1].children[4].querySelector("a");
    assert.equal(sup.href, "/suppliers.html?order_id=" + encodeURIComponent(UUID(1)));
  });

  await test("screen reader text has no label copies", async () => {
    const { rows } = await boot();
    for (const tr of rows()) {
      const said = tr.children.map(spoken).join("|");
      for (const h of HEADERS) assert.ok(!said.includes(h.text), `${h.text} would be read twice`);
    }
  });

  await test("labels follow the language without rebuilding rows, in all four languages", async () => {
    const { rows, ctx, doc } = await boot();
    const before = rows().slice();
    const created = doc.created;
    const expected = {
      "pt-BR": ["ID do pedido", "Prazo", "Motivo", "Itens em falta", "Remessas previstas"],
      es: ["ID del pedido", "Plazo", "Motivo", "Artículos faltantes", "Suministro entrante"],
      "zh-Hans": ["订单编号", "发货期限", "原因", "缺货原料数", "待到货供应"],
      en: ["Order ID", "Due", "Cause", "Short items", "Inbound supply"],
    };
    for (const [lang, labels] of Object.entries(expected)) {
      ctx.HolidayRushLanguage.setLanguage(lang);
      assert.ok(rows().every((tr, i) => tr === before[i]), "same row nodes");
      for (const tr of rows()) assert.deepEqual(tr.children.map((td) => td.childNodes[0].textContent), labels, lang);
    }
    assert.equal(doc.created, created, "no element created on language change");
  });

  await test("starts in pt-BR when saved, labels translated on first render", async () => {
    const { rows } = await boot({ lang: "pt-BR" });
    assert.equal(rows()[0].children[3].childNodes[0].textContent, "Itens em falta");
  });

  await test("show more adds 24 labelled rows and focuses the first new order", async () => {
    const { rows, doc } = await boot();
    doc.getElementById("btn-show-more-queue").dispatchEvent({ type: "click" });
    assert.equal(rows().length, 48);
    assert.equal(rows()[24].children[0].childNodes[0].className, "queue-cell-label");
    assert.ok(doc.activeElement === rows()[24].querySelector(".queue-order-link"), "focus on row 25");
  });

  await test("search still filters by order ID", async () => {
    const { rows, doc } = await boot();
    const search = doc.getElementById("order-search");
    search.value = UUID(7).slice(0, 8);
    search.dispatchEvent({ type: "input" });
    assert.equal(rows().length, 1);
    assert.equal(spoken(rows()[0].children[1]), "2026-12-18");
  });

  await test("IS50-FILA-1725: short UUID only when its 8-hex code is in one global row", async () => {
    const only = "aaaaaaaa-0000-4000-8000-0000000000aa";
    const host = "bbbbbbbb-0000-4000-8000-aaaaaaaa00bb";
    const twice = "cccccccc-0000-4000-8000-cccccccccccc";
    const opaque = "not-a-uuid-but-unique";
    const upper = "AAAAAAAA-0000-4000-8000-0000000000ff";
    const other = "eeeeeeee-0000-4000-8000-aaaaaaaa00ee";
    const row = (order_id, day) => ({
      order_id, ship_by: `2026-12-${day}`, cause: "structural_shortage",
      shortfall_sku_count: 1, supplier_available: true,
    });
    const { rows } = await boot({ list: [
      row(only, "11"), row(host, "12"), row(twice, "13"),
      row(opaque, "14"), row(upper, "15"), row(other, "16"),
    ]});
    const link = (i) => rows()[i].querySelector(".queue-order-link");
    assert.equal(link(0).textContent, only);
    assert.equal(link(1).textContent, "bbbbbbbb");
    assert.equal(link(1).title, host);
    assert.equal(link(2).textContent, "cccccccc");
    assert.equal(link(2).title, twice);
    assert.equal(link(3).textContent, opaque);
    assert.equal(link(4).textContent, upper);
    assert.equal(link(5).textContent, "eeeeeeee");
    assert.equal(link(5).title, other);
  });

  await test("IS50-FILA-1725: a code on the next page still blocks the short form", async () => {
    const list = orders(25);
    const code = list[0].order_id.slice(0, 8);
    list[24] = { ...list[24], order_id: `dddddddd-0000-4000-8000-${code}0001` };
    const { rows, doc } = await boot({ list });
    assert.equal(rows().length, 24);
    assert.equal(rows()[0].querySelector(".queue-order-link").textContent, list[0].order_id);
    assert.equal(rows()[1].querySelector(".queue-order-link").textContent, list[1].order_id.slice(0, 8));

    const filter = doc.getElementById("order-search");
    filter.value = list[0].order_id;
    filter.dispatchEvent({ type: "input" });
    const link = () => rows()[0].querySelector(".queue-order-link");
    assert.equal(rows().length, 1);
    assert.equal(link().textContent, list[0].order_id, "filter must not hide ambiguity");
    assert.equal(link().href, "/?case=" + list[0].order_id);

    list.pop();
    doc.getElementById("btn-reload-queue").dispatchEvent({ type: "click" });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(link().textContent, code, "a new snapshot must rebuild the index");
  });

  await test("without the language module labels fall back to English", async () => {
    const { rows } = await boot({ withLanguage: false });
    assert.deepEqual(rows()[0].children.map((td) => td.childNodes[0].textContent), HEADERS.map((h) => h.text));
  });

  for (const [s, n] of results) console.log(s, n);
  const failed = results.filter(([s]) => s !== "ok").length;
  console.log(`${results.length - failed}/${results.length} passed`);
  finished = true;
  process.exitCode = failed ? 1 : 0;
})();
