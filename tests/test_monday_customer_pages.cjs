"use strict";
// Regression check of operator/monday.js pagination of customers at risk.
// Node only, no dependencies, no network, no browser. A tiny fake DOM runs the real file in a vm context.
// Usage: node --test tests/test_monday_customer_pages.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert/strict");

const SOURCE = path.join(__dirname, "..", "operator", "monday.js");
const CODE = fs.readFileSync(SOURCE, "utf8");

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
  listenerCount(type) { return (this.listeners.get(type) || []).length; }
  dispatchEvent(ev) { for (const fn of this.listeners.get(ev.type) || []) fn(ev); return true; }
  click() { if (this.getAttribute("disabled") !== null || this.disabled) return; this.dispatchEvent({ type: "click", target: this }); }
  focus() { this.ownerDocument.activeElement = this; }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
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
      fold.append(doc.getElementById("monday-impact"));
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

function rows(n, tag) {
  return Array.from({ length: n }, (_, i) => ({
    order_id: `${tag}${String(i).padStart(4, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`,
    ship_by: "2026-12-1" + (i % 10), cause: ["expiry", "no_stock", "competition", "late_inbound"][i % 4],
    case_available: i % 5 !== 0,
  }));
}

function payload(n, base, tag = "c") {
  return {
    as_of: "2026-12-11", snapshot_sha256: base,
    waterfall: { total: 389, served_today: 95, lost_expiry: 10, lost_competition: 284 },
    customers_at_risk: rows(n, tag),
  };
}

async function harness({ impact = true, payloads }) {
  const doc = makeDocument();
  let lang = "en";
  const fetches = [];
  const queue = [...payloads];
  const ctx = {
    document: doc, console, Intl, Date, JSON, Math, Promise, URLSearchParams, Object, Array, String, Number, Boolean,
    setTimeout, clearTimeout, AbortController, innerWidth: 1280,
    HolidayRushLanguage: { getLanguage: () => lang },
    fetch: async (url, opts) => { fetches.push([url, opts && opts.method]); const body = queue.shift(); return { ok: true, json: async () => body }; },
  };
  if (impact) ctx.RushProofImpact = { render() {} };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  // Keep the real count validator. Only drawing is outside this test.
  vm.runInContext(fs.readFileSync(path.join(path.dirname(SOURCE), "monday-charts.js"), "utf8"), ctx);
  for (const key of Object.keys(ctx.RushProofMondayCharts)) {
    if (key.startsWith("render")) ctx.RushProofMondayCharts[key] = () => {};
  }
  vm.runInContext(CODE, ctx, { filename: "monday.js" });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  await flush(); await flush();
  const $ = (id) => doc.getElementById(id);
  return {
    doc, fetches, flush, $,
    setLang(v) { lang = v; doc.dispatch("holidayrush:languagechange"); },
    async reload() { $("monday-retry-btn").click(); await flush(); await flush(); },
    pager: () => {
      const pager = doc.getElementById("monday-customers-pages");
      return pager?.children.length ? pager : null;
    },
    items: () => $("monday-customers-list").children,
  };
}

const results = [];
async function test(name, fn) {
  try { await fn(); results.push(["ok", name]); } catch (e) { results.push(["FAIL", name + ": " + e.message]); }
}

(async () => {
  const BASE_A = "a".repeat(64), BASE_B = "b".repeat(64);

  await test("294 orders: first page of 12, controls before the list, localized status", async () => {
    const h = await harness({ payloads: [payload(294, BASE_A)] });
    assert.equal(h.items().length, 12);
    const box = h.pager();
    assert.ok(box && box.isConnected, "pager rendered");
    const list = h.$("monday-customers-list");
    assert.equal(box.parentNode, list.parentNode);
    assert.equal(box.parentNode.children.indexOf(box) + 1, box.parentNode.children.indexOf(list), "pager right before list");
    const [prev, status, next] = box.children;
    for (const [btn, step] of [[prev, "prev"], [next, "next"]]) {
      assert.equal(btn.tagName, "BUTTON");
      assert.equal(btn.type, "button");
      assert.equal(btn.className, "btn btn-secondary");
      assert.equal(btn.dataset.pageStep, step);
      assert.equal(btn.listenerCount("click"), 1);
    }
    assert.equal(status.getAttribute("role"), "status");
    assert.equal(status.textContent, "Orders 1 to 12 of 294");
    assert.equal(prev.getAttribute("aria-disabled"), "true");
    assert.equal(next.getAttribute("aria-disabled"), "false");
    assert.equal(h.$("monday-customers-brief").textContent, "294 orders at risk · simulate protecting promises");
    assert.equal(h.$("monday-customers-heading").textContent, "Customers at risk");
  });

  await test("ends keep focus, no-op past the limits, last page has 6 orders", async () => {
    const h = await harness({ payloads: [payload(294, BASE_A)] });
    const [prev, status, next] = h.pager().children;
    prev.focus(); prev.click();
    assert.equal(status.textContent, "Orders 1 to 12 of 294");
    assert.equal(h.doc.activeElement, prev);
    next.focus();
    for (let i = 0; i < 30; i++) next.click();
    assert.equal(status.textContent, "Orders 289 to 294 of 294");
    assert.equal(h.items().length, 6);
    assert.equal(next.getAttribute("aria-disabled"), "true");
    assert.equal(next.getAttribute("disabled"), null, "never disabled, so focus is not lost");
    assert.equal(h.doc.activeElement, next);
    assert.ok(next.isConnected);
    assert.equal(h.items()[0].children[0].children[0].textContent.slice(0, 8), "c0288-00");
  });

  await test("language change keeps the page and the same controls, 4 languages", async () => {
    const h = await harness({ payloads: [payload(294, BASE_A)] });
    const [prev, , next] = h.pager().children;
    next.click(); next.click();
    const expect = {
      "pt-BR": ["Pedidos 25 a 36 de 294", "Anterior", "Próxima", "294 pedidos em risco · simule proteger promessas", "Clientes em risco"],
      es: ["Pedidos 25 a 36 de 294", "Anterior", "Siguiente", "294 pedidos en riesgo · simula proteger compromisos", "Clientes en riesgo"],
      "zh-Hans": ["第 25 至 36 笔，共 294 笔", "上一页", "下一页", "294 笔订单有风险 · 模拟优先保障承诺", "风险客户订单"],
      en: ["Orders 25 to 36 of 294", "Previous", "Next", "294 orders at risk · simulate protecting promises", "Customers at risk"],
    };
    for (const [lang, [range, p, n, brief, heading]] of Object.entries(expect)) {
      h.setLang(lang);
      const box = h.pager();
      assert.equal(box.children[0], prev, "same prev node");
      assert.equal(box.children[2], next, "same next node");
      assert.equal(box.children[1].textContent, range, lang);
      assert.equal(prev.textContent, p);
      assert.equal(next.textContent, n);
      assert.equal(h.$("monday-customers-brief").textContent, brief);
      assert.equal(h.$("monday-customers-heading").textContent, heading);
      assert.equal(prev.listenerCount("click"), 1);
      assert.equal(next.listenerCount("click"), 1);
    }
  });

  await test("a new base restarts at page 1, one request per load, no extra calls", async () => {
    const h = await harness({ payloads: [payload(294, BASE_A), payload(294, BASE_B, "d")] });
    const next = h.pager().children[2];
    next.click(); next.click(); next.click();
    assert.equal(h.pager().children[1].textContent, "Orders 37 to 48 of 294");
    await h.reload();
    assert.equal(h.pager().children[1].textContent, "Orders 1 to 12 of 294");
    assert.equal(h.items()[0].children[0].children[0].textContent.slice(0, 2), "d0");
    assert.deepEqual(h.fetches, [["/api/monday", "GET"], ["/api/monday", "GET"]]);
    assert.equal(h.pager().children[2].listenerCount("click"), 1);
  });

  await test("12 or fewer orders render no controls, 13 render two pages", async () => {
    const h = await harness({ payloads: [payload(12, BASE_A), payload(13, BASE_B)] });
    assert.equal(h.pager(), null);
    assert.equal(h.items().length, 12);
    await h.reload();
    assert.ok(h.pager());
    assert.equal(h.pager().children[1].textContent, "Orders 1 to 12 of 13");
    h.pager().children[2].click();
    assert.equal(h.items().length, 1);
  });

  await test("case_available false keeps no link, others link to the guided case", async () => {
    const h = await harness({ payloads: [payload(294, BASE_A)] });
    const items = h.items();
    for (let i = 0; i < items.length; i++) {
      const link = items[i].children[1];
      if (i % 5 === 0) assert.equal(link, undefined, "no invented link");
      else assert.ok(link.href.startsWith("/?case=c") && link.href.includes("from=monday"));
    }
  });

  await test("without the impact view the brief does not promise a comparison", async () => {
    const h = await harness({ impact: false, payloads: [payload(294, BASE_A)] });
    assert.equal(h.$("monday-customers-brief").textContent, "294 orders at risk");
  });

  await test("list shows only customers_at_risk rows, never the 96 simulated commitments", async () => {
    const h = await harness({ payloads: [payload(30, BASE_A)] });
    const titles = h.items().map((li) => li.children[0].children[0].textContent);
    assert.ok(titles.every((t) => /^c00\d\d-00 · /.test(t)));
    assert.ok(!h.$("monday-customers-brief").textContent.includes("96"));
  });

  for (const [s, n] of results) console.log(s, n);
  const failed = results.filter(([s]) => s !== "ok").length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
})();
