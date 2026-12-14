"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const baseDir = path.join(__dirname, "..");
const shellSrc = fs.readFileSync(path.join(baseDir, "operator/shell.js"), "utf8");
const cssSrc = fs.readFileSync(path.join(baseDir, "operator/shell.css"), "utf8");

const FLAG = "strict-stock-95-96-v1";
const SHA = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";
const AS_OF = "2026-12-11";
const SHIP_BY = "2026-12-17";
const QUEUE_ID = "2d98041d-b803-43e1-8d59-f73a29ee86b4";
const MONDAY_ID_1 = "4ffd0ee1-e22d-4116-8f83-a7521281b0ac";
const MONDAY_ID_2 = "b27fa38f-be41-49e0-99cf-03bb66071a39";

function makeNode(tag) {
  const attrs = new Map();
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    id: "",
    href: "",
    hidden: false,
    open: false,
    textContent: "",
    innerHTML: "",
    offsetHeight: 56,
    scrollWidth: 100,
    clientWidth: 100,
    dataset: {},
    children: [],
    parentElement: null,
    style: { setProperty() {}, removeProperty() {} },
    classList: {
      add(...xs) { xs.forEach((x) => classes.add(x)); },
      remove(...xs) { xs.forEach((x) => classes.delete(x)); },
      contains(x) { return classes.has(x); },
    },
    get className() { return [...classes].join(" "); },
    set className(v) {
      classes.clear();
      String(v || "").split(/\s+/).filter(Boolean).forEach((x) => classes.add(x));
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    append(...items) {
      for (const item of items) {
        if (item && typeof item === "object") {
          item.parentElement = this;
          this.children.push(item);
        }
      }
    },
    prepend(...items) {
      for (const item of items.reverse()) {
        if (item && typeof item === "object") {
          item.parentElement = this;
          this.children.unshift(item);
        }
      }
    },
    after() {},
    addEventListener() {},
    getBoundingClientRect() { return { left: 10, right: 90, height: 48 }; },
    querySelector(sel) {
      if (sel === ".topbar-inner") return this.children.find((c) => c.classList.contains("topbar-inner")) || null;
      if (sel === "summary") return this.children.find((c) => c.tagName === "SUMMARY") || null;
      if (sel === "p") return this.children.find((c) => c.tagName === "P") || null;
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (sel === "details.rp-order-delta" && c.tagName === "DETAILS" && c.classList.contains("rp-order-delta")) {
            out.push(c);
          }
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    contains() { return false; },
    focus() {},
  };
  return node;
}

function bootShell(initialLang = "en") {
  let lang = initialLang;
  const pageListeners = new Map();
  const body = makeNode("body");
  const header = makeNode("header");
  header.className = "topbar";
  const inner = makeNode("div");
  inner.className = "topbar-inner";
  header.append(inner);
  body.append(header);
  const docEl = makeNode("html");
  docEl.lang = initialLang;
  docEl.clientWidth = 1280;

  const doc = {
    body,
    documentElement: docEl,
    referrer: "",
    createElement: (tag) => {
      const n = makeNode(tag);
      if (tag === "template") n.content = makeNode("fragment");
      return n;
    },
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: (sel) => (sel === "header.topbar" ? header : null),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    getElementById: () => null,
    addEventListener(ev, fn) {
      if (!pageListeners.has(ev)) pageListeners.set(ev, []);
      pageListeners.get(ev).push(fn);
    },
  };

  const sandbox = {
    URL,
    URLSearchParams,
    document: doc,
    location: { origin: "http://127.0.0.1:8762", pathname: "/monday.html", search: "", href: "http://127.0.0.1:8762/monday.html" },
    HolidayRushLanguage: {
      getLanguage: () => lang,
      setLanguage: (next) => {
        lang = next;
        for (const fn of pageListeners.get("holidayrush:languagechange") || []) fn();
      },
    },
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(shellSrc, sandbox);

  return {
    api: sandbox.RushProofOrderDelta,
    body,
    setLanguage: sandbox.HolidayRushLanguage.setLanguage,
  };
}

test("syntax check passes on all modified JS files", () => {
  for (const rel of ["operator/shell.js", "operator/monday.js", "operator/queue.js"]) {
    execFileSync(process.execPath, ["--check", path.join(baseDir, rel)]);
  }
});

test("renders collapsed rp-order-delta on the 2 Monday rows and 1 Queue row with all 4 locales", () => {
  const { api, body, setLanguage } = bootShell("en");
  assert.ok(api && typeof api.buildNote === "function");

  const monday1 = api.buildNote({
    surface: "monday",
    orderDelta: FLAG,
    snapshotSha: SHA,
    asOf: AS_OF,
    mode: "simulation",
    releaseAllowed: false,
    orderId: MONDAY_ID_1,
    shipBy: SHIP_BY,
    caseAvailable: false,
    cause: "competition",
  });
  const monday2 = api.buildNote({
    surface: "monday",
    orderDelta: FLAG,
    snapshotSha: SHA,
    asOf: AS_OF,
    mode: "simulation",
    releaseAllowed: false,
    orderId: MONDAY_ID_2,
    shipBy: SHIP_BY,
    caseAvailable: false,
    cause: "competition",
  });
  const queue1 = api.buildNote({
    surface: "queue",
    orderDelta: FLAG,
    snapshotSha: SHA,
    asOf: AS_OF,
    orderId: QUEUE_ID,
    shipBy: SHIP_BY,
    cause: "allocation_competition",
  });

  for (const node of [monday1, monday2, queue1]) {
    assert.ok(node);
    assert.equal(node.tagName, "DETAILS");
    assert.equal(node.open, false, "must start collapsed");
    assert.equal(node.classList.contains("rp-order-delta"), true);
    assert.equal(node.children.length, 2, "only summary and body paragraph, no extra CTA/link");
    assert.equal(node.children[0].tagName, "SUMMARY");
    assert.equal(node.children[1].tagName, "P");
    body.append(node);
  }

  assert.match(monday1.children[0].textContent, /not in the queue/i);
  assert.match(queue1.children[0].textContent, /2d98041d held here/i);
  for (const token of ["21 days", "389", "94", "95", "96", "PART001", "2d98041d", "4ffd0ee1", "b27fa38f"]) {
    assert.ok(monday1.children[1].textContent.includes(token));
    assert.ok(queue1.children[1].textContent.includes(token));
  }
  assert.notEqual(monday1.children[1].textContent, queue1.children[1].textContent);

  // Language switch updates all 4 locales in place and preserves open state
  monday1.open = true;
  setLanguage("pt-BR");
  assert.equal(monday1.open, true);
  assert.match(monday1.children[0].textContent, /não aparece na fila/i);
  assert.match(queue1.children[0].textContent, /2d98041d está retido/i);
  assert.match(queue1.children[1].textContent, /94 pedidos em comum/);

  setLanguage("es");
  assert.match(monday1.children[0].textContent, /no aparece en la cola/i);
  assert.match(queue1.children[0].textContent, /retenido 2d98041d/i);

  setLanguage("zh-Hans");
  assert.match(monday1.children[0].textContent, /为何不在队列中/);
  assert.match(queue1.children[0].textContent, /为何在此暂扣/);
  assert.match(queue1.children[1].textContent, /94 单/);
});

test("rejects every negative/inconsistent condition cleanly (returns null)", () => {
  const { api } = bootShell("en");
  const validMonday = {
    surface: "monday",
    orderDelta: FLAG,
    snapshotSha: SHA,
    asOf: AS_OF,
    mode: "simulation",
    releaseAllowed: false,
    orderId: MONDAY_ID_1,
    shipBy: SHIP_BY,
    caseAvailable: false,
    cause: "competition",
  };
  const validQueue = {
    surface: "queue",
    orderDelta: FLAG,
    snapshotSha: SHA,
    asOf: AS_OF,
    orderId: QUEUE_ID,
    shipBy: SHIP_BY,
    cause: "allocation_competition",
  };

  const badCases = [
    { ...validMonday, orderDelta: "wrong-flag" },
    { ...validMonday, orderDelta: undefined },
    { ...validMonday, snapshotSha: "0".repeat(64) },
    { ...validMonday, asOf: "2026-12-12" },
    { ...validMonday, shipBy: "2026-12-18" },
    { ...validMonday, orderId: "4ffd0ee1" }, // partial ID
    { ...validMonday, caseAvailable: true },
    { ...validMonday, mode: "live" },
    { ...validMonday, mode: undefined },
    { ...validMonday, releaseAllowed: true },
    { ...validMonday, cause: "expiry" },
    { ...validMonday, orderId: QUEUE_ID },
    { ...validQueue, orderDelta: null },
    { ...validQueue, snapshotSha: "bad" },
    { ...validQueue, asOf: "2026-12-10" },
    { ...validQueue, shipBy: "2026-12-16" },
    { ...validQueue, orderId: "2d98041d" }, // partial ID
    { ...validQueue, cause: "structural_shortage" },
    { ...validQueue, orderId: MONDAY_ID_1 },
    { ...validQueue, surface: "other" },
  ];

  for (const c of badCases) {
    assert.equal(api.buildNote(c), null, JSON.stringify(c));
  }
});

test("shell.css scopes rp-order-delta with 44px target, focus-visible, reflow, and night theme", () => {
  assert.match(cssSrc, /\.rp-order-delta-summary[\s\S]*min-height:\s*44px/);
  assert.match(cssSrc, /\.rp-order-delta-summary:focus-visible/);
  assert.match(cssSrc, /html\[data-rp-theme="night"\]\s+\.rp-order-delta-body/);
  assert.match(cssSrc, /\.rp-order-delta[\s\S]*overflow-wrap:\s*anywhere/);
});
