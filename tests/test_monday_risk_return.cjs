"use strict";
// IS50-VOLTA-2244 · isolated check of the Monday panel side of contract rp.monday.risk.v1.
// Node only, no dependencies, no network, no browser. A tiny fake DOM runs the real operator/monday.js in a vm.
// Usage: node --test tests/test_monday_risk_return.cjs
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert/strict");

const SOURCE = path.join(__dirname, "..", "operator", "monday.js");
const CODE = fs.readFileSync(SOURCE, "utf8");
const KEY = "rp.monday.risk.v1";
const ORIGIN = "https://rp.test";
const BASE_A = "a".repeat(64);
const BASE_B = "b".repeat(64);
const MIN = 60 * 1000;

class Node {
  constructor(doc, tag) {
    Object.assign(this, { ownerDocument: doc, tagName: String(tag).toUpperCase(), children: [], parentNode: null,
      attributes: new Map(), dataset: {}, listeners: new Map(), hidden: false, open: false, value: "", href: "",
      type: "", className: "", _text: "", id: "", scrolls: [] });
  }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children.forEach((c) => (c.parentNode = null)); this.children = []; this._text = String(v); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.body; }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  _adopt(c) { if (c.parentNode) c.remove(); c.parentNode = this; return c; }
  append(...kids) { for (const k of kids) this.children.push(this._adopt(typeof k === "string" ? text(this.ownerDocument, k) : k)); }
  replaceChildren(...kids) { this.children.forEach((c) => (c.parentNode = null)); this.children = []; this._text = ""; this.append(...kids); }
  insertBefore(n, ref) { this._adopt(n); this.children.splice(this.children.indexOf(ref), 0, n); return n; }
  remove() { if (this.parentNode) { const p = this.parentNode; p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; } }
  closest(sel) { let n = this; while (n && n.tagName) { if (n.tagName === sel.toUpperCase()) return n; n = n.parentNode; } return null; }
  addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
  listenerCount(t) { return (this.listeners.get(t) || []).length; }
  focus(opts) { this.ownerDocument.activeElement = this; this.ownerDocument.focusLog.push([this, opts]); }
  scrollIntoView(opts) { this.scrolls.push(opts); }
  click(extra = {}) {
    // Bubble a click like a browser would, then follow the link unless prevented (navigation is only recorded).
    const ev = { type: "click", target: this, button: 0, defaultPrevented: false, ...extra,
      preventDefault() { this.defaultPrevented = true; } };
    for (let n = this; n; n = n.parentNode) for (const fn of n.listeners.get("click") || []) fn(ev);
    return ev;
  }
  walk(fn) { fn(this); this.children.forEach((c) => c.walk(fn)); }
}
function text(doc, t) { const n = new Node(doc, "#text"); n._text = t; return n; }

function makeDocument(referrer, visibility) {
  const doc = { listeners: new Map(), title: "", referrer, visibilityState: visibility, focusLog: [] };
  doc.body = new Node(doc, "body");
  doc.documentElement = { lang: "en" };
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new Node(doc, tag);
  doc.getElementById = (id) => {
    let found = null;
    doc.body.walk((n) => { if (!found && n.id === id) found = n; });
    if (found || id === "monday-customers-pages") return found;
    const node = new Node(doc, id.includes("list") ? "ul" : id.includes("btn") ? "button" : id.includes("fold") ? "details" : "div");
    node.id = id;
    if (id === "monday-customers-list") doc.getElementById("monday-fold-customers").append(node);
    else doc.body.append(node);
    return node;
  };
  doc.addEventListener = (t, fn) => { if (!doc.listeners.has(t)) doc.listeners.set(t, []); doc.listeners.get(t).push(fn); };
  doc.removeEventListener = (t, fn) => { const a = doc.listeners.get(t) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
  doc.dispatch = (t) => [...(doc.listeners.get(t) || [])].forEach((fn) => fn({ type: t }));
  return doc;
}

function uuid(i, tag = "f1a46627") {
  return `${tag.slice(0, 4)}${String(i).padStart(4, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`;
}
function payload(n, base, tag) {
  return { as_of: "2026-12-11", snapshot_sha256: base,
    waterfall: { total: 389, served_today: 95, lost_expiry: 10, lost_competition: 284 },
    customers_at_risk: Array.from({ length: n }, (_, i) => ({ order_id: uuid(i, tag), ship_by: "2026-12-15",
      cause: "expiry", case_available: i !== 20 })) };
}

function makeStorage({ initial = {}, deny = false } = {}) {
  const data = new Map(Object.entries(initial));
  const log = [];
  return { log, data,
    getItem(k) { log.push(["get", k]); if (deny) throw new Error("denied"); return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { log.push(["set", k]); if (deny) throw new Error("denied"); data.set(k, String(v)); },
    removeItem(k) { log.push(["remove", k]); if (deny) throw new Error("denied"); data.delete(k); } };
}

async function harness({ record, referrer, storage, payloads, visibility = "visible", now = Date.now() }) {
  const store = storage || makeStorage({ initial: record === undefined ? {} : { [KEY]: typeof record === "string" ? record : JSON.stringify(record) } });
  const doc = makeDocument(referrer === undefined ? "" : referrer, visibility);
  const events = store.log;
  const queue = [...payloads];
  const ctx = {
    document: doc, console: { log() { throw new Error("no logs"); }, warn() { throw new Error("no logs"); }, error() { throw new Error("no logs"); } },
    Intl, JSON, Math, Promise, URL, URLSearchParams, Object, Array, String, Number, Boolean, WeakMap, Map, Set,
    setTimeout, clearTimeout, AbortController, innerWidth: 1280,
    Date: class extends Date { static now() { return now; } },
    location: { origin: ORIGIN, pathname: "/monday.html", href: ORIGIN + "/monday.html" },
    sessionStorage: store,
    RushProofImpact: { render() {} },
    HolidayRushLanguage: { getLanguage: () => "en" },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    fetch: async (url) => { events.push(["fetch", url]); const body = queue.shift(); return { ok: true, json: async () => body }; },
  };
  Object.defineProperty(ctx, "localStorage", { get() { throw new Error("localStorage must not be touched"); } });
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  // Keep the real count validator. Only drawing is outside this test.
  vm.runInContext(fs.readFileSync(path.join(path.dirname(SOURCE), "monday-charts.js"), "utf8"), ctx);
  for (const key of Object.keys(ctx.RushProofMondayCharts)) {
    if (key.startsWith("render")) ctx.RushProofMondayCharts[key] = () => {};
  }
  vm.runInContext(CODE, ctx, { filename: "monday.js" });
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
  await flush();
  const $ = (id) => doc.getElementById(id);
  return { doc, store, events, flush, $,
    status: () => (doc.getElementById("monday-customers-pages")?.children[1].textContent || ""),
    links: () => $("monday-customers-list").children.map((li) => li.children[1]).filter(Boolean),
    async reload() { $("monday-retry-btn").click(); await flush(); } };
}

// Never pass fake DOM nodes to assert.equal: their circular graph makes failure messages explode in memory.
const results = [];
let finished = false;
// Fail loudly if the event loop empties before the report (a promise that never settles would otherwise exit 0).
process.exitCode = 1;
process.on("exit", () => {
  if (!finished) {
    for (const [s, n] of results) console.log(s, n);
    console.log(`harness did not finish: ${results.length} results recorded`);
    process.exitCode = 1;
  }
});
async function test(name, fn) {
  try { await fn(); results.push(["ok", name]); } catch (e) { results.push(["FAIL", `${name}: ${e.message}`]); }
}

const ID15 = uuid(15);
const back = (over = {}) => ({ phase: "back", id: ID15, index: 15, snapshot: BASE_A, at: Date.now() - MIN, ...over });
const refFor = (id) => `${ORIGIN}/?case=${encodeURIComponent(id)}&from=monday`;

(async () => {
  await test("plain click on a case link records phase out, absolute index, snapshot and time", async () => {
    const h = await harness({ payloads: [payload(294, BASE_A)] });
    h.doc.getElementById("monday-customers-pages").children[2].click();
    assert.equal(h.status(), "Orders 13 to 24 of 294");
    const link = h.links()[3];
    const ev = link.click();
    assert.equal(ev.defaultPrevented, false, "native navigation kept");
    const rec = JSON.parse(h.store.data.get(KEY));
    assert.deepEqual(Object.keys(rec).sort(), ["at", "id", "index", "phase", "snapshot"]);
    assert.equal(rec.phase, "out");
    assert.equal(rec.id, ID15);
    assert.equal(rec.index, 15);
    assert.equal(rec.snapshot, BASE_A);
    assert.ok(Number.isInteger(rec.at));
    assert.ok(link.href.startsWith("/?case=" + ID15) && link.href.includes("from=monday"), "URL unchanged");
    assert.deepEqual([...h.store.data.keys()], [KEY], "no other key");
    assert.equal(h.$("monday-customers-list").listenerCount("click"), 1);
  });

  await test("modified, middle, prevented or non-link clicks record nothing", async () => {
    const h = await harness({ payloads: [payload(294, BASE_A)] });
    const link = h.links()[0];
    for (const extra of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
      link.click(extra);
    }
    h.$("monday-customers-list").children[0].children[0].click();
    assert.equal(h.store.data.has(KEY), false);
  });

  await test("explicit return restores card, page 2 and focus on the original link, without animation", async () => {
    const h = await harness({ record: back(), referrer: refFor(ID15), payloads: [payload(294, BASE_A)] });
    assert.equal(h.$("monday-fold-customers").open, true);
    assert.equal(h.status(), "Orders 13 to 24 of 294");
    const link = h.links()[3];
    assert.ok(link.href.startsWith("/?case=" + ID15));
    const name = link.getAttribute("aria-label");
    assert.ok(name.startsWith(link.textContent));
    assert.ok(name.includes(ID15.slice(0, 8)) && !name.includes(ID15));
    assert.ok(name.includes(link.parentNode.children[0].children[1].textContent));
    assert.ok(h.doc.activeElement === link, "focus on the original link");
    // Objects come from the vm realm, so compare their JSON form.
    assert.equal(JSON.stringify(h.doc.focusLog.at(-1)[1]), JSON.stringify({ preventScroll: true }));
    assert.equal(JSON.stringify(link.scrolls), JSON.stringify([{ block: "center", inline: "nearest", behavior: "instant" }]));
    assert.equal(h.store.data.has(KEY), false, "consumed");
    const firstFetch = h.events.findIndex((e) => e[0] === "fetch");
    const removed = h.events.findIndex((e) => e[0] === "remove");
    assert.ok(removed >= 0 && removed < firstFetch, "erased before the fetch");
    assert.equal(h.events.filter((e) => e[0] === "fetch").length, 1, "no extra request");
  });

  await test("restored once: a later reload of the same base does not refocus", async () => {
    const h = await harness({ record: back(), referrer: refFor(ID15), payloads: [payload(294, BASE_A), payload(294, BASE_A)] });
    const focusCount = h.doc.focusLog.length;
    await h.reload();
    assert.equal(h.doc.focusLog.length, focusCount);
  });

  await test("hidden tab waits until visible before focusing", async () => {
    const h = await harness({ record: back(), referrer: refFor(ID15), visibility: "hidden", payloads: [payload(294, BASE_A)] });
    assert.equal(h.doc.focusLog.length, 0);
    h.doc.visibilityState = "visible";
    h.doc.dispatch("visibilitychange");
    assert.ok(h.doc.activeElement === h.links()[3], "focus after becoming visible");
    assert.equal((h.doc.listeners.get("visibilitychange") || []).length, 0, "listener removed");
  });

  const now = Date.now();
  const failClosed = {
    "duplicate case": [back(), refFor(ID15) + "&case=" + ID15],
    "duplicate origin": [back(), refFor(ID15) + "&from=queue"],
    "competing ID": [back(), refFor(ID15) + "&order_id=" + uuid(24)],
    "phase out": [back({ phase: "out" }), refFor(ID15)],
    "older than 15 minutes": [back({ at: now - 16 * MIN }), refFor(ID15)],
    "time in the future": [back({ at: now + MIN }), refFor(ID15)],
    "other base": [back({ snapshot: BASE_B }), refFor(ID15)],
    "same ID at another position": [back({ index: 16 }), refFor(ID15)],
    "case not available at that position": [back({ id: uuid(20), index: 20 }), refFor(uuid(20))],
    "8-character prefix": [back({ id: ID15.slice(0, 8) }), refFor(ID15.slice(0, 8))],
    "extra key": [back({ extra: 1 }), refFor(ID15)],
    "index not an integer": [back({ index: "15" }), refFor(ID15)],
    "not JSON": ["<b>15</b>", refFor(ID15)],
    "JSON array": ["[1]", refFor(ID15)],
    "referrer other origin": [back(), `https://evil.test/?case=${ID15}&from=monday`],
    "referrer other path": [back(), `${ORIGIN}/queue.html?case=${ID15}&from=monday`],
    "referrer without from=monday": [back(), `${ORIGIN}/?case=${ID15}`],
    "referrer for another case": [back(), refFor(uuid(14))],
    "referrer suppressed": [back(), ""],
    "plain entry, no record": [undefined, ""],
  };
  for (const [name, [record, referrer]] of Object.entries(failClosed)) {
    await test(`falls back to the default: ${name}`, async () => {
      const h = await harness({ record, referrer, payloads: [payload(294, BASE_A)], now });
      assert.equal(h.status(), "Orders 1 to 12 of 294");
      assert.equal(h.$("monday-fold-customers").open, false);
      assert.equal(h.doc.focusLog.length, 0);
      assert.equal(h.store.data.has(KEY), false);
    });
  }

  await test("storage denied: panel works, clicks still navigate, nothing restored", async () => {
    const storage = makeStorage({ deny: true });
    const h = await harness({ storage, referrer: refFor(ID15), payloads: [payload(294, BASE_A)] });
    assert.equal(h.status(), "Orders 1 to 12 of 294");
    const ev = h.links()[0].click();
    assert.equal(ev.defaultPrevented, false);
    assert.equal(h.doc.focusLog.length, 0);
  });

  await test("a failed first load drops the pending return", async () => {
    const h = await harness({ record: back(), referrer: refFor(ID15), payloads: [undefined, payload(294, BASE_A)] });
    await h.reload();
    assert.equal(h.status(), "Orders 1 to 12 of 294");
    assert.equal(h.doc.focusLog.length, 0);
  });

  for (const [s, n] of results) console.log(s, n);
  const failed = results.filter(([s]) => s !== "ok").length;
  console.log(`${results.length - failed}/${results.length} passed`);
  finished = true;
  process.exitCode = failed ? 1 : 0;
})();
