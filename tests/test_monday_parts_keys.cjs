"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const opDir = path.join(__dirname, "../operator");
const messagesSrc = fs.readFileSync(path.join(opDir, "messages.js"), "utf8");
const languageSrc = fs.readFileSync(path.join(opDir, "language.js"), "utf8");
const chartsSrc = fs.readFileSync(path.join(opDir, "monday-charts.js"), "utf8");
const mondaySrc = fs.readFileSync(path.join(opDir, "monday.js"), "utf8");

function makeFixtureParts(skus) {
  return skus.map((sku, idx) => ({
    sku,
    shortage_from: `2026-12-${15 + idx}`,
    demand_cum: [
      { date: "2026-12-11", units: 2 + idx },
      { date: `2026-12-${15 + idx}`, units: 10 + idx },
    ],
    supply_cum: [
      { date: "2026-12-11", units: 5 + idx },
      { date: `2026-12-${15 + idx}`, units: 5 + idx },
    ],
  }));
}

function makePayload(skus) {
  return {
    as_of: "2026-12-11",
    snapshot_sha256: "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734",
    mode: "simulation",
    release_allowed: false,
    assumed_life_days: 60,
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
    critical_parts: makeFixtureParts(skus),
    expiry_cliff: [],
    shelf_life_sensitivity: [],
    sensitivity: [],
  };
}

async function bootMondayParts(skus = ["PART003", "PART016", "PART004"], lang = "en") {
  const byId = new Map();
  let activeElement = null;

  function containsNode(root, target) {
    if (!root || !target) return false;
    if (root === target) return true;
    for (const child of root.children || []) {
      if (containsNode(child, target)) return true;
    }
    return false;
  }

  function makeNode(tag, id = "") {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const classes = new Set();
    const upper = tag.toUpperCase();
    let tabIndexProp = upper === "BUTTON" || upper === "A" || upper === "INPUT" || upper === "SUMMARY" ? 0 : -1;

    const node = {
      tagName: upper,
      get id() { return attrs.get("id") ?? id; },
      set id(v) { attrs.set("id", String(v)); },
      get tabIndex() { return tabIndexProp; },
      set tabIndex(v) {
        tabIndexProp = Number(v);
        attrs.set("tabindex", String(tabIndexProp));
      },
      get className() { return [...classes].join(" "); },
      set className(val) {
        classes.clear();
        for (const cls of String(val || "").split(/\s+/).filter(Boolean)) classes.add(cls);
      },
      classList: {
        add: (...list) => list.forEach((c) => classes.add(c)),
        remove: (...list) => list.forEach((c) => classes.delete(c)),
        toggle: (c, force) => (force === undefined
          ? (classes.has(c) ? classes.delete(c) : classes.add(c))
          : (force ? classes.add(c) : classes.delete(c))),
        contains: (c) => classes.has(c),
      },
      style: {},
      dataset: {},
      hidden: false,
      open: false,
      value: "",
      textContent: "",
      children,
      focus() {
        activeElement = node;
      },
      setAttribute(name, value) {
        attrs.set(name, String(value));
        if (name === "tabindex") tabIndexProp = Number(value);
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      hasAttribute(name) { return attrs.has(name); },
      removeAttribute(name) {
        attrs.delete(name);
        if (name === "tabindex") {
          tabIndexProp = upper === "BUTTON" || upper === "A" || upper === "INPUT" || upper === "SUMMARY" ? 0 : -1;
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        const ev = {
          target: node,
          currentTarget: node,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          ...event,
        };
        for (const fn of listeners.get(type) || []) fn(ev);
        return ev;
      },
      click() {
        return node.dispatch("click");
      },
      replaceChildren(...items) {
        const hadFocus = containsNode(node, activeElement) && activeElement !== node;
        for (const child of children) {
          if (child && typeof child === "object") child.parentNode = null;
        }
        children.length = 0;
        for (const item of items) {
          if (item && typeof item === "object") item.parentNode = node;
          if (item !== null && item !== undefined) children.push(item);
        }
        // Real browser behavior: removing the focused node drops focus to document.body.
        if (hadFocus && !containsNode(node, activeElement)) {
          activeElement = body;
        }
      },
      append(...items) {
        for (const item of items) {
          if (item && typeof item === "object") item.parentNode = node;
          if (item !== null && item !== undefined) children.push(item);
        }
      },
      querySelectorAll(selector) {
        const out = [];
        const match = (el) => {
          if (!el || typeof el !== "object" || !el.tagName) return false;
          if (selector.startsWith(".")) return el.classList.contains(selector.slice(1));
          return el.tagName.toLowerCase() === selector.toLowerCase();
        };
        const walk = (el) => {
          for (const child of el.children || []) {
            if (match(child)) out.push(child);
            walk(child);
          }
        };
        walk(node);
        return out;
      },
      querySelector(selector) {
        return node.querySelectorAll(selector)[0] || null;
      },
    };
    return node;
  }

  const body = makeNode("body", "body");
  activeElement = body;

  const getById = (id) => {
    if (!byId.has(id)) byId.set(id, makeNode("div", id));
    return byId.get(id);
  };

  const doc = {
    readyState: "complete",
    body,
    documentElement: { lang },
    title: "",
    get activeElement() { return activeElement; },
    getElementById: getById,
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    addEventListener(type, fn) {
      if (!doc._listeners.has(type)) doc._listeners.set(type, []);
      doc._listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of doc._listeners.get(event.type) || []) fn(event);
    },
    _listeners: new Map(),
  };

  const payload = makePayload(skus);
  const sandbox = {
    document: doc,
    window: {
      location: { search: "", hash: "", pathname: "/monday.html" },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
      innerWidth: 1280,
    },
    location: { search: "", hash: "", pathname: "/monday.html" },
    navigator: { language: lang },
    fetch: async () => ({
      ok: true,
      status: 200,
      async json() { return payload; },
    }),
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    Intl,
    Date,
    Number,
    Array,
    Object,
    String,
    Set,
    Map,
    Math,
    Promise,
    setTimeout,
    clearTimeout,
  };
  sandbox.window.document = doc;

  vm.runInNewContext(messagesSrc, sandbox);
  vm.runInNewContext(languageSrc, sandbox);
  sandbox.HolidayRushLanguage.setLanguage(lang);
  vm.runInNewContext(chartsSrc, sandbox);
  vm.runInNewContext(mondaySrc, sandbox);

  for (let i = 0; i < 15; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.equal(getById("monday-content").hidden, false, "fixture must render the decision, not just create tabs");
  assert.ok(getById("monday-curve").querySelector("caption"));
  return {
    doc,
    body,
    el: getById,
    tabs: () => getById("monday-parts-tabs").querySelectorAll("button"),
  };
}

test("initial load does not hijack focus, exposes a single Tab stop, and wires ARIA tab-to-panel linkage", async () => {
  const ui = await bootMondayParts(["PART003", "PART016", "PART004"]);

  assert.equal(ui.doc.activeElement, ui.body, "initial load must not hijack focus");
  const tabs = ui.tabs();
  assert.equal(tabs.length, 3);

  // Roving tabindex: only the active tab is in the Tab sequence.
  assert.deepEqual(tabs.map((b) => b.tabIndex), [0, -1, -1], "only active part tab may have tabIndex 0");
  assert.deepEqual(tabs.map((b) => b.getAttribute("aria-selected")), ["true", "false", "false"]);

  // ARIA tablist -> tabpanel linkage.
  const panel = ui.el("monday-curve");
  assert.equal(ui.el("monday-parts-tabs").getAttribute("aria-labelledby"), "monday-parts-heading");
  assert.equal(panel.getAttribute("role"), "tabpanel", "curve container must have role='tabpanel'");
  assert.ok(tabs[0].id, "active tab must have a non-empty id");
  assert.equal(tabs[0].getAttribute("aria-controls"), "monday-curve", "tab must declare aria-controls='monday-curve'");
  assert.equal(panel.getAttribute("aria-labelledby"), tabs[0].id, "tabpanel must point aria-labelledby to active tab id");
});

test("ArrowRight, ArrowLeft, Home, and End select cyclically, keep focus on active tab, and update brief/table", async () => {
  const ui = await bootMondayParts(["PART003", "PART016", "PART004"]);
  ui.tabs()[0].focus();
  assert.equal(ui.doc.activeElement, ui.tabs()[0]);

  // ArrowRight: 0 -> 1 (PART016)
  let ev = ui.doc.activeElement.dispatch("keydown", { key: "ArrowRight" });
  assert.equal(ev.defaultPrevented, true, "ArrowRight must prevent default");
  assert.equal(ui.tabs()[1].getAttribute("aria-selected"), "true");
  assert.deepEqual(ui.tabs().map((b) => b.tabIndex), [-1, 0, -1]);
  assert.equal(ui.doc.activeElement, ui.tabs()[1], "focus must move to PART016 tab");
  assert.ok(ui.el("monday-parts-brief").textContent.includes("PART016"));
  assert.equal(ui.el("monday-curve").querySelector("caption").textContent, "PART016");
  assert.equal(ui.el("monday-curve").getAttribute("aria-labelledby"), ui.tabs()[1].id);

  // End: jump to last (PART004) and prevent page scroll
  ev = ui.doc.activeElement.dispatch("keydown", { key: "End" });
  assert.equal(ev.defaultPrevented, true, "End must prevent page scrolling");
  assert.equal(ui.tabs()[2].getAttribute("aria-selected"), "true");
  assert.equal(ui.doc.activeElement, ui.tabs()[2], "focus must move to PART004 tab");
  assert.ok(ui.el("monday-parts-brief").textContent.includes("PART004"));
  assert.equal(ui.el("monday-curve").querySelector("caption").textContent, "PART004");
  assert.equal(ui.el("monday-curve").getAttribute("aria-labelledby"), ui.tabs()[2].id);

  // ArrowRight from last wraps cyclically to 0 (PART003)
  ev = ui.doc.activeElement.dispatch("keydown", { key: "ArrowRight" });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ui.tabs()[0].getAttribute("aria-selected"), "true");
  assert.equal(ui.doc.activeElement, ui.tabs()[0]);

  // ArrowLeft from 0 wraps cyclically to last (PART004)
  ev = ui.doc.activeElement.dispatch("keydown", { key: "ArrowLeft" });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ui.tabs()[2].getAttribute("aria-selected"), "true");
  assert.equal(ui.doc.activeElement, ui.tabs()[2]);

  // Home returns to 0 (PART003)
  ev = ui.doc.activeElement.dispatch("keydown", { key: "Home" });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ui.tabs()[0].getAttribute("aria-selected"), "true");
  assert.equal(ui.doc.activeElement, ui.tabs()[0]);
});

test("modifier key combinations are not intercepted and Enter/click retain focus without dropping to BODY", async () => {
  const ui = await bootMondayParts(["PART003", "PART016", "PART004"]);
  ui.tabs()[0].focus();

  for (const mod of [{ ctrlKey: true, key: "ArrowRight" }, { altKey: true, key: "ArrowLeft" }, { metaKey: true, key: "End" }, { shiftKey: true, key: "Home" }]) {
    const ev = ui.doc.activeElement.dispatch("keydown", mod);
    assert.equal(ev.defaultPrevented, false, `modifier shortcut ${JSON.stringify(mod)} must not be intercepted`);
    assert.equal(ui.tabs()[0].getAttribute("aria-selected"), "true");
  }

  // Activating the focused tab via Enter/Space/click must NOT drop focus to BODY.
  ui.tabs()[0].click();
  assert.notEqual(ui.doc.activeElement, ui.body, "click/Enter on active tab must not drop focus to BODY");
  assert.equal(ui.doc.activeElement, ui.tabs()[0], "focus must stay on the active tab after activation");

  // Curve disclosure summary remains reachable in Tab order.
  const detailsSummary = ui.el("monday-curve").querySelector("summary");
  assert.ok(detailsSummary, "curve table disclosure summary must exist");
  assert.equal(detailsSummary.tabIndex, 0, "details summary must remain reachable by Tab");
});

test("single critical part hides tabs with no ghost tab and does not hijack focus", async () => {
  const ui = await bootMondayParts(["PART003"]);
  assert.equal(ui.doc.activeElement, ui.body);
  assert.equal(ui.el("monday-parts-tabs").hidden, true, "single part must hide tablist");
  assert.equal(ui.tabs().length, 0, "single part must not render any ghost tab");
  assert.ok(ui.el("monday-parts-brief").textContent.includes("PART003"));
  assert.equal(ui.el("monday-curve").getAttribute("aria-labelledby"), null, "single part must not leave dangling aria-labelledby");
});
