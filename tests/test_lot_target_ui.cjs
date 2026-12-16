"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const operatorDir = path.join(__dirname, "../operator");
const messagesSource = readFileSync(path.join(operatorDir, "messages.js"), "utf8");
const languageSource = readFileSync(path.join(operatorDir, "language.js"), "utf8");
const detailsSource = readFileSync(path.join(operatorDir, "triage-details.js"), "utf8");
const triageSource = readFileSync(path.join(operatorDir, "triage.js"), "utf8");

const CASE_A = "41d37bfa-1a73-446d-8de9-d1925ccab917";
const CASE_B = "02a33955-cffa-4ab9-89e2-dbbd603ef56b";
const CASE_C = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820";

const flush = () => new Promise(setImmediate);
const json = (value, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(value),
  json: async () => value,
});

function makeScenario(id, { sku, warehouse = "LOC-WARE-001", asOf = "2027-01-08", components, withLotQuery = true }) {
  return {
    id,
    title: "Eligible stock shortage",
    focus: "Choose a safe next action for this blocked order.",
    description: `Review the stock and allocation evidence for order ${id}, due ${asOf}.`,
    plain_reason: "At least one ingredient lacks enough eligible stock before the pick plan.",
    certificate: {
      order_id: id,
      classification: "structural_shortage",
      evidence_type: "origin_shortage",
      depends_on_plan: false,
      ship_by: asOf,
      expiry_cutoff_exclusive: "2027-01-29",
      min_shelf_life_days: 21,
      components: components.map((c, idx) => ({
        sku: c,
        required: 1,
        eligible_at_origin: idx === 0 ? 70 : 0,
        eligible_after_allocation: 0,
        held_by_other_orders: idx === 0 ? 70 : 0,
        short_at_origin: idx === 0 ? 0 : 1,
        short_after_allocation: 1,
        excluded_late_arrival: 0,
        excluded_by_expiry: idx === 0 ? 0 : 713,
        next_eligible_lot: null,
        blocks_at: idx === 0 ? "allocation" : "origin",
      })),
      status: "not_recoverable_by_reallocation",
    },
    evidence: [
      { id: "demand", label: "Basket requirements", detail: `Requires 1 unit of ${sku || components[0]} by ${asOf}.` },
    ],
    supplier_available: false,
    lot_query: withLotQuery ? { sku, warehouse, as_of: asOf } : null,
    candidates: [
      {
        id: "escalate_fresh_supply",
        label: "Confirm enough eligible fresh stock for every short ingredient. Keep the basket on hold.",
        priority: 1,
        evidence_ids: ["demand"],
      },
    ],
    frozen_lot_check: withLotQuery
      ? {
          sku,
          warehouse,
          as_of: asOf,
          ship_by: asOf,
          cutoff_exclusive: "2027-01-29",
          status: "no_eligible_lot",
          lot_id: null,
          expires_on: null,
          quantity: null,
        }
      : null,
  };
}

const scenarioA = makeScenario(CASE_A, {
  sku: "PART004",
  warehouse: "LOC-WARE-001",
  asOf: "2027-01-08",
  components: ["PART001", "PART004", "PART005", "PART016"],
});
const scenarioB = makeScenario(CASE_B, {
  sku: "PART009",
  warehouse: "LOC-WARE-001",
  asOf: "2027-01-09",
  components: ["PART002", "PART009"],
});
const scenarioC = makeScenario(CASE_C, {
  sku: null,
  components: ["PART003"],
  withLotQuery: false,
});

function accessibleName(node) {
  const aria = node.getAttribute("aria-label");
  if (typeof aria === "string" && aria.trim()) return aria.trim();
  return String(node.textContent || "").trim();
}

async function bootTriage({
  initialUrl = `http://127.0.0.1/?case=${CASE_A}&from=monday&source=group`,
  scenarios = [scenarioA, scenarioB, scenarioC],
  lotHandler = () => json({ status: "sco_unavailable" }, 503),
} = {}) {
  const elements = new Map();
  const requests = [];
  const docListeners = new Map();
  const winTarget = new EventTarget();
  const location = new URL(initialUrl);
  let sharedFocus = null;
  let currentState = null;

  function createNode(id = "") {
    const attributes = new Map();
    const classes = new Set();
    const actions = new Map();
    const node = {
      id,
      hidden: id === "btn-open-lot-check",
      disabled: false,
      open: false,
      value: "",
      dataset: {},
      children: [],
      classList: {
        add: (...ks) => ks.forEach((k) => classes.add(k)),
        remove: (...ks) => ks.forEach((k) => classes.delete(k)),
        contains: (k) => classes.has(k),
        toggle: (k, shown) => (shown ? classes.add(k) : classes.delete(k)),
      },
      get textContent() {
        return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
      },
      set textContent(v) {
        this.replaceChildren(String(v ?? ""));
      },
      get childElementCount() {
        return this.children.filter((c) => c && typeof c === "object").length;
      },
      append(...xs) { this.children.push(...xs); },
      appendChild(x) { this.children.push(x); },
      replaceChildren(...xs) { this.children = xs; },
      removeChild(x) {
        const idx = this.children.indexOf(x);
        if (idx >= 0) this.children.splice(idx, 1);
      },
      get firstChild() { return this.children[0]; },
      get lastElementChild() { return this.children.at(-1); },
      get href() { return this.getAttribute("href"); },
      set href(u) { this.setAttribute("href", u); },
      getAttribute: (k) => (attributes.has(k) ? attributes.get(k) : null),
      setAttribute(k, v) { attributes.set(k, String(v)); },
      removeAttribute(k) { attributes.delete(k); },
      hasAttribute: (k) => attributes.has(k),
      addEventListener(type, fn) {
        if (!actions.has(type)) actions.set(type, []);
        actions.get(type).push(fn);
      },
      dispatch(type, opts = {}) {
        const ev = { button: 0, preventDefault() { this.defaultPrevented = true; }, ...opts };
        for (const fn of actions.get(type) || []) fn(ev);
        return Boolean(ev.defaultPrevented);
      },
      click(opts) { return this.dispatch("click", opts); },
      focus() { sharedFocus = id; },
      querySelector(sel) {
        if (id === "details-panel" && sel === ".evidence-tabs") return tablist;
        if (sel === ".badge") return this.children[0]?.children?.find((c) => c.className?.startsWith("badge")) || null;
        return null;
      },
      querySelectorAll() { return []; },
      contains(target) { return this.children.some((c) => c === target || c.contains?.(target)); },
    };
    return node;
  }

  function element(id) {
    if (!elements.has(id)) elements.set(id, createNode(id));
    return elements.get(id);
  }

  // Seed default HTML copy for the two lot buttons (mirrors operator/triage.html)
  element("reviewer-build-link").setAttribute("href", "/api/reviewer-build");
  const openLotBtn = element("btn-open-lot-check");
  openLotBtn.hidden = true;
  openLotBtn.setAttribute("data-i18n", "");
  openLotBtn.textContent = "Check lot";

  const recheckBtn = element("btn-check-lot");
  recheckBtn.hidden = false;
  recheckBtn.setAttribute("data-i18n", "");
  recheckBtn.textContent = "Recheck lot in SCO";

  const tablist = {
    querySelectorAll: () => ["evidence", "lot", "ai"].map((name) => {
      const tab = element(`${name}-tab`);
      tab.dataset.evidenceTab = name;
      tab.setAttribute("aria-controls", `${name}-tab-panel`);
      return tab;
    }),
  };

  const docElement = createNode("html");
  docElement.lang = "en";
  const doc = {
    documentElement: docElement,
    body: element("body"),
    title: "",
    getElementById: element,
    querySelector: (sel) => (sel === "#details-panel .evidence-tabs" ? tablist : element(sel)),
    querySelectorAll: (sel) => {
      const all = [...elements.values()];
      if (sel.includes("[data-i18n")) {
        return all.filter((n) => n.hasAttribute("data-i18n") || n.hasAttribute("data-i18n-message") || n.hasAttribute("data-i18n-aria-label"));
      }
      return [];
    },
    createElement: () => createNode(),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of docListeners.get(ev.type) || []) fn(ev);
      return true;
    },
  };

  const history = {
    get state() { return currentState; },
    pushState(st, _t, target) {
      currentState = st;
      location.href = new URL(target, location.href).href;
    },
    replaceState(st, _t, target) {
      currentState = st;
      location.href = new URL(target, location.href).href;
    },
  };
  Object.assign(winTarget, { location, history });

  const storageMap = new Map();
  const context = {
    URL,
    URLSearchParams,
    AbortController,
    Event,
    CustomEvent: class extends Event {
      constructor(type, { detail, ...opts } = {}) { super(type, opts); this.detail = detail; }
    },
    setTimeout,
    clearTimeout,
    location,
    history,
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
    document: doc,
    window: winTarget,
    async fetch(url, opts) {
      requests.push({ url, opts });
      if (url === "/api/scenarios") return json({ scenarios });
      if (url.startsWith("/api/order-case?order_id=")) {
        const id = decodeURIComponent(url.split("order_id=")[1] || "");
        const sc = scenarios.find((s) => s.id === id);
        return sc ? json(sc) : json({ error: "not_found" }, 404);
      }
      if (url === "/api/reviewer-example") return json({ order_id: CASE_A });
      if (url === "/api/reviewer-build") return json({}, 404);
      if (url === "/api/triage/priority") {
        const body = JSON.parse(opts.body);
        const sc = scenarios.find((s) => s.id === body.scenario_id) || scenarios[0];
        return json({
          mode: "deterministic",
          action_id: sc.candidates[0].id,
          evidence_ids: sc.candidates[0].evidence_ids,
          latency_ms: 0,
        });
      }
      if (url.startsWith("/api/lot?")) return lotHandler(url, opts);
      return json({}, 404);
    },
  };
  context.globalThis = context;

  runInNewContext(messagesSource, context);
  runInNewContext(languageSource, context);
  runInNewContext(detailsSource + "\n" + triageSource, context);
  await flush();
  await flush();

  async function selectCase(caseId) {
    winTarget.dispatchEvent(new context.CustomEvent("holidayrush:open-case", {
      detail: { href: `/?case=${caseId}` },
      cancelable: true,
    }));
    await flush();
    await flush();
  }

  return {
    element,
    requests,
    selectCase,
    setLanguage: (lang) => context.HolidayRushLanguage.setLanguage(lang),
    currentFocus: () => sharedFocus,
  };
}

test("IS50-LOTE-1955: failed 503 lot check names the real lot_query SKU (PART004) in both buttons, never the group (PART016) or first component (PART001)", async () => {
  const { element, requests, currentFocus } = await bootTriage();
  const openBtn = element("btn-open-lot-check");
  const retryBtn = element("btn-check-lot");

  assert.equal(openBtn.hidden, false, "primary lot-check shortcut must appear after 503");
  assert.equal(openBtn.classList.contains("btn-primary"), true, "lot-check shortcut must be the primary action on 503");

  const lotReqs = requests.filter((r) => r.url.startsWith("/api/lot?"));
  assert.equal(lotReqs.length, 1);
  assert.match(lotReqs[0].url, /sku=PART004/);
  assert.match(lotReqs[0].url, /warehouse=LOC-WARE-001/);
  assert.match(lotReqs[0].url, /as_of=2027-01-08/);

  for (const [name, btn] of [["btn-open-lot-check", openBtn], ["btn-check-lot", retryBtn]]) {
    const visible = btn.textContent.trim();
    const acc = accessibleName(btn);
    assert.ok(visible.includes("PART004"), `${name} visible text must name PART004, got: ${JSON.stringify(visible)}`);
    assert.ok(acc.includes("PART004"), `${name} accessible name must name PART004, got: ${JSON.stringify(acc)}`);
    assert.ok(!visible.includes("PART016") && !acc.includes("PART016"), `${name} must never use group PART016`);
    assert.ok(!visible.includes("PART001") && !acc.includes("PART001"), `${name} must never use first component PART001`);
    assert.ok(!visible.includes("\u2014"), `${name} must not contain em-dash`);
  }

  // Hold intact, unavailable distinguished from confirmed shortage, and shortcut focuses retry button.
  assert.match(element("lot-res-status").textContent, /Unavailable|Indisponível|No disponible|不可用/);
  assert.match(element("ship-status-badge").textContent, /Do not ship|Não enviar|No enviar|暂不发货/);
  openBtn.click();
  assert.equal(element("details-panel").classList.contains("hidden"), false);
  assert.equal(element("lot-tab").getAttribute("aria-selected"), "true");
  assert.equal(currentFocus(), "btn-check-lot");
});

test("IS50-LOTE-1955: both buttons keep the real lot_query SKU across pt-BR, en, es, zh-Hans language switches", async () => {
  const { element, setLanguage } = await bootTriage();
  const openBtn = element("btn-open-lot-check");
  const retryBtn = element("btn-check-lot");

  for (const lang of ["pt-BR", "es", "zh-Hans", "en"]) {
    setLanguage(lang);
    await flush();
    for (const [name, btn] of [["btn-open-lot-check", openBtn], ["btn-check-lot", retryBtn]]) {
      const visible = btn.textContent.trim();
      const acc = accessibleName(btn);
      assert.ok(visible.length > 0 && visible.length <= 64, `${lang} ${name} must stay concise: ${JSON.stringify(visible)}`);
      assert.ok(visible.includes("PART004"), `${lang} ${name} visible text must keep PART004, got: ${JSON.stringify(visible)}`);
      assert.ok(acc.includes("PART004"), `${lang} ${name} accessible name must keep PART004, got: ${JSON.stringify(acc)}`);
      assert.ok(!visible.includes("PART016") && !visible.includes("PART001"), `${lang} ${name} must not leak group or first component`);
    }
  }
});

test("IS50-LOTE-1955: switching baskets updates both buttons to the new lot_query SKU and clears stale SKU when a basket has no lot_query", async () => {
  const { element, selectCase } = await bootTriage();
  const openBtn = element("btn-open-lot-check");
  const retryBtn = element("btn-check-lot");

  assert.ok(openBtn.textContent.includes("PART004"));
  assert.ok(retryBtn.textContent.includes("PART004"));

  await selectCase(CASE_B);
  assert.equal(openBtn.hidden, false);
  for (const [name, btn] of [["btn-open-lot-check", openBtn], ["btn-check-lot", retryBtn]]) {
    const visible = btn.textContent.trim();
    const acc = accessibleName(btn);
    assert.ok(visible.includes("PART009") && acc.includes("PART009"), `${name} must update to PART009, got: ${JSON.stringify(visible)}`);
    assert.ok(!visible.includes("PART004") && !acc.includes("PART004"), `${name} must drop stale PART004`);
    assert.ok(!visible.includes("PART002") && !acc.includes("PART002"), `${name} must not use first component PART002`);
  }

  await selectCase(CASE_C);
  assert.equal(openBtn.hidden, true, "basket without lot_query hides the lot-check shortcut");
  assert.ok(!retryBtn.textContent.includes("PART009"), "retry button must clear stale SKU when switching to a basket without lot_query");
  assert.ok(!accessibleName(retryBtn).includes("PART009"), "retry button accessible name must clear stale SKU");
});
