"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const source = readFileSync(path.join(__dirname, "../operator/triage.js"), "utf8");
const detailsSource = readFileSync(path.join(__dirname, "../operator/triage-details.js"), "utf8");
const guideSource = readFileSync(path.join(__dirname, "../operator/triage-guide.js"), "utf8");
const searchSource = readFileSync(path.join(__dirname, "../operator/triage-search.js"), "utf8");
const triageHtml = readFileSync(path.join(__dirname, "../operator/triage.html"), "utf8");
const order = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820";
const otherOrder = "02a33955-cffa-4ab9-89e2-dbbd603ef56b";
const flush = () => new Promise(setImmediate);
const json = (value, status = 200) => ({ok: status === 200, status,
  text: async () => JSON.stringify(value), json: async () => value});

function rejectOnAbort(signal) {
  return new Promise((_resolve, reject) => signal.addEventListener(
    "abort", () => reject(signal.reason), {once: true},
  ));
}

async function start({
  load = (url, {signal}) => url === "/api/scenarios" ? rejectOnAbort(signal) : json({}),
  schedule = setTimeout,
  cancel = clearTimeout,
  useGuide = false,
} = {}) {
  const elements = new Map();
  const requests = [];
  const navigation = [];
  const states = [];
  const observers = new Map();
  const window = new EventTarget();
  let currentState;
  let sharedFocus;
  const location = new URL("http://127.0.0.1/");
  function notifyMutation(node, name) {
    const observer = observers.get(node);
    if (observer?.attributeFilter.includes(name)) queueMicrotask(observer.callback);
  }
  function createNode(id) {
    const attributes = new Map();
    const classes = new Set();
    const actions = new Map();
    return {
      hidden: true,
      dataset: {},
      children: [],
      open: false,
      value: "",
      classList: {
        add: (key) => classes.add(key),
        remove: (key) => classes.delete(key),
        contains: (key) => classes.has(key),
        toggle: (key, shown) => shown ? classes.add(key) : classes.delete(key),
      },
      get textContent() { return this.children.map((node) => typeof node === "string" ? node : node.textContent).join(""); },
      set textContent(value) { this.replaceChildren(value); },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
      get firstChild() { return this.children[0]; },
      get lastElementChild() { return this.children.at(-1); },
      get href() { return this.getAttribute("href"); },
      set href(url) { this.setAttribute("href", url); },
      querySelector(selector) {
        if (id === "details-panel" && selector === ".evidence-tabs") return tablist;
        if (selector === ".badge") return this.children[0].children.find((node) => node.className?.startsWith("badge"));
        return null;
      },
      contains(node) { return this.children.some((child) => child === node || child.contains?.(node)); },
      getAttribute: (key) => attributes.get(key) ?? null,
      setAttribute(key, value) { attributes.set(key, value); notifyMutation(this, key); },
      removeAttribute(key) { if (attributes.delete(key)) notifyMutation(this, key); },
      addEventListener: (type, handler) => actions.set(type, handler),
      focus() {
        const dialog = elements.get("order-lookup");
        if (!dialog?.open || dialog.contains(this)) sharedFocus = id;
      },
      showModal() { this.open = true; },
      close() { this.open = false; this.dispatch("close"); },
      dispatch(type, options) {
        const event = {button: 0, preventDefault() { this.defaultPrevented = true; }, ...options};
        actions.get(type)?.(event);
        return Boolean(event.defaultPrevented);
      },
      click(options) { return this.dispatch("click", options); },
    };
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, createNode(id));
    return elements.get(id);
  }
  const history = {
    get state() { return currentState; },
    pushState(state, _title, target) {
      navigation.push(location.href);
      states.push(currentState);
      this.replaceState(state, _title, target);
    },
    replaceState(state, _title, target) {
      currentState = state;
      location.href = new URL(target, location.href).href;
    },
    back() {
      this.replaceState(states.pop(), "", navigation.pop());
      window.dispatchEvent(new Event("popstate"));
    },
  };
  Object.assign(window, {location, history});
  const searchLink = element("search-launcher");
  searchLink.href = "/queue.html";
  element("lookup-cause").value = "all";
  element("order-lookup").append(element("lookup-query"), element("lookup-results"));
  element("reviewer-build-link").setAttribute("href", "/api/reviewer-build");
  const tablist = {
    querySelectorAll: () => ["evidence", "lot", "ai"].map((name) => {
      const tab = element(name + "-tab");
      tab.dataset.evidenceTab = name;
      tab.setAttribute("aria-controls", name + "-tab-panel");
      return tab;
    }),
  };
  const context = {
    URL, URLSearchParams, AbortController, setTimeout: schedule, clearTimeout: cancel, location, history,
    CustomEvent: class extends Event {
      constructor(type, {detail, ...options}) { super(type, options); this.detail = detail; }
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, {attributeFilter}) { observers.set(target, {attributeFilter, callback: this.callback}); }
    },
    HolidayRushLanguage: {
      text: (text, values = {}) => text.replace(/\{(\w+)\}/g, (token, key) => values[key] ?? token),
      message(node, text, values) { node.textContent = this.text(text, values); },
      getLanguage: () => "en",
    },
    document: {
      getElementById: element,
      querySelector: (selector) => selector === "#details-panel .evidence-tabs" ? tablist : element(selector),
      querySelectorAll: (selector) => selector === "[data-order-search]" ? [searchLink] : [],
      createElement: () => createNode(),
      addEventListener() {},
      body: element("body"),
    },
    window,
    async fetch(url, options) {
      requests.push({url, signal: options.signal});
      if (url === "/api/reviewer-example") return json({order_id: order});
      if (url === "/api/reviewer-build") return json({}, 404);
      return load(url, options);
    },
  };
  runInNewContext(detailsSource + "\n" + source, context);
  if (useGuide) runInNewContext(guideSource + "\n" + searchSource, context);
  await flush();
  return {element, location, requests, navigation, currentFocus: () => sharedFocus, back: () => history.back()};
}

test("guided keyboard activation updates the same document, and Back cancels its pending read", async () => {
  const {element, location, requests, navigation, back, currentFocus} = await start();
  const trigger = element("reviewer-example-link");
  assert.equal(element("reviewer-example").hidden, false);
  assert.equal(trigger.click(), true);
  assert.equal(location.searchParams.get("case"), order);
  assert.equal(location.hash, "#triage-main");
  assert.deepEqual(navigation, ["http://127.0.0.1/"]);
  assert.equal(currentFocus(), "triage-main");
  assert.equal(element("reviewer-example").hidden, true);
  assert.equal(element("case-startup-actions").hidden, false);
  assert.equal(element("triage-fallback-guide").hidden, true);
  assert.equal(element("global-banner-message").textContent, "Status: Loading warehouse cases...");
  const load = requests.find((request) => request.url === "/api/scenarios");
  assert.equal(load.signal.aborted, false);

  back();
  await flush();
  assert.equal(load.signal.aborted, true);
  assert.equal(element("reviewer-example").hidden, false);
  assert.equal(element("case-load-error").hidden, true);
  assert.equal(element("decision-section").classList.contains("hidden"), true);
  assert.equal(currentFocus(), "reviewer-example-link");
});

test("modified clicks keep native link behavior and do not fetch a second case", async () => {
  const {element, requests, navigation} = await start();
  const trigger = element("reviewer-example-link");
  for (const event of [{ctrlKey: true}, {metaKey:true}, {altKey:true}, {shiftKey:true}, {button:1}]) {
    assert.equal(trigger.click(event), false);
  }
  assert.deepEqual(navigation, []);
  assert.equal(requests.filter(({url}) => url === "/api/scenarios").length, 0);
});

const frozenLot = {
  sku: "PART001", warehouse: "WARE-001", as_of: "2026-12-27", ship_by: "2026-12-27",
  cutoff_exclusive: "2027-01-17", status: "eligible", lot_id: "LIVE-LOT-1",
  expires_on: "2027-01-18", quantity: 89,
};
const lotFailure = json({status: "sco_unavailable"}, 503);

function caseLoad(lotResponse, orderIds = [order]) {
  const scenarios = orderIds.map((id) => ({
    id, title: "Held basket", plain_reason: "Order allocation leaves the basket short.",
    certificate: {order_id: id, ship_by: frozenLot.ship_by,
      components: [{sku: frozenLot.sku, eligible_after_allocation: 3}]},
    supplier_available: true,
    frozen_lot_check: frozenLot,
    lot_query: {sku: frozenLot.sku, warehouse: frozenLot.warehouse, as_of: frozenLot.as_of},
    evidence: [],
    candidates: [{id: "review_allocation", priority: 1, label: "Review the allocation"}],
  }));
  return (url, {signal}) => {
    if (url === "/api/scenarios") return json({scenarios});
    if (url === "/api/triage/priority") {
      return json({mode: "deterministic", action_id: "review_allocation", evidence_ids: []});
    }
    if (url.startsWith("/api/lot?")) return lotResponse(signal);
    throw new Error("Unexpected request: " + url);
  };
}

test("AI retry clears the previous result and discards a response after switching baskets", async () => {
  const live = {mode: "live", action_id: "review_allocation", evidence_ids: [], latency_ms: 10};
  const loadCase = caseLoad(() => json(frozenLot), [order, otherOrder]);
  const liveRequests = [];
  let resolveRetry;
  const retry = new Promise((resolve) => { resolveRetry = resolve; });
  const {element, currentFocus} = await start({load(url, options) {
    if (url === "/api/triage/priority" && JSON.parse(options.body).mode === "live") {
      liveRequests.push({id: JSON.parse(options.body).id, signal: options.signal});
      return liveRequests.length === 1 ? json(live) : retry;
    }
    return loadCase(url, options);
  }});
  element("reviewer-example-link").click();
  await flush();
  const run = element("btn-run-live-ai");
  const verdict = element("comparison-verdict");
  assert.equal(liveRequests.length, 0);
  run.focus();
  run.click();
  await flush();
  assert.match(verdict.textContent, /Live AI agrees/);
  run.click();
  run.click();
  assert.equal(run.getAttribute("aria-disabled"), "true");
  assert.equal(currentFocus(), "btn-run-live-ai");
  assert.equal(verdict.classList.contains("hidden"), true);
  assert.equal(liveRequests.length, 2);

  element("scenario-buttons").children[1].click();
  await flush();
  assert.equal(liveRequests[1].id, order);
  assert.equal(liveRequests[1].signal.aborted, true);
  resolveRetry(json(live));
  await flush();
  assert.equal(element("live-action-label").textContent, "Not run yet.");
  assert.equal(verdict.classList.contains("hidden"), true);
  assert.equal(run.getAttribute("aria-disabled"), null);
  assert.equal(liveRequests.length, 2);
  assert.equal(run.dispatch("keydown", {key: "Enter", repeat: true}), true);
  assert.equal(run.dispatch("keydown", {key: "Enter", repeat: false}), false);
});

test("an early AI result gains its verdict when the fixed rule arrives", async () => {
  const result = {action_id: "review_allocation", evidence_ids: [], latency_ms: 10};
  const loadCase = caseLoad(() => json(frozenLot));
  let resolveFixed;
  const fixed = new Promise((resolve) => { resolveFixed = resolve; });
  const {element} = await start({load(url, options) {
    if (url !== "/api/triage/priority") return loadCase(url, options);
    return JSON.parse(options.body).mode === "live" ? json({...result, mode: "live"}) : fixed;
  }});
  element("reviewer-example-link").click();
  await flush();
  element("btn-run-live-ai").click();
  await flush();
  const verdict = element("comparison-verdict");
  assert.equal(verdict.classList.contains("hidden"), true);
  resolveFixed(json({...result, mode: "deterministic"}));
  await flush();
  assert.equal(verdict.classList.contains("hidden"), false);
  assert.match(verdict.textContent, /Live AI agrees/);
});

test("a stalled AI check times out and leaves the fixed action and retry available", async () => {
  const loadCase = caseLoad(() => json(frozenLot));
  let liveSignal;
  const timers = new Map();
  const {element} = await start({
    load(url, options) {
      if (url === "/api/triage/priority" && JSON.parse(options.body).mode === "live") {
        liveSignal = options.signal;
        return rejectOnAbort(liveSignal);
      }
      return loadCase(url, options);
    },
    schedule(callback, delay) { timers.set(callback, delay); return callback; },
    cancel(callback) { timers.delete(callback); },
  });
  element("reviewer-example-link").click();
  await flush();
  const retry = element("btn-run-live-ai");
  retry.click();
  const [[timeout, deadline]] = timers;
  assert.equal(deadline, 10000);
  timeout();
  await flush();
  assert.equal(liveSignal.aborted, true);
  assert.equal(retry.getAttribute("aria-disabled"), null);
  assert.equal(element("live-action-meta").textContent, "The live AI check timed out.");
  assert.equal(element("det-action-label").textContent, "Review the allocation");
  assert.equal(timers.size, 0);
});

test("an invalid AI response keeps the basket on hold and cannot mask a valid fixed action", async () => {
  const loadCase = caseLoad(() => json(frozenLot));
  let resolveFixed;
  const fixed = new Promise((resolve) => { resolveFixed = resolve; });
  const {element} = await start({load(url, options) {
    if (url !== "/api/triage/priority") return loadCase(url, options);
    return JSON.parse(options.body).mode === "live"
      ? json({mode: "live", action_id: "review_allocation"}) : fixed;
  }});
  element("reviewer-example-link").click();
  await flush();
  element("btn-run-live-ai").click();
  await flush();
  assert.match(element("contingency-banner").textContent, /Keep this basket on hold/);
  assert.equal(element("live-action-meta").textContent, "The priority response could not be verified.");
  resolveFixed(json({mode: "deterministic", action_id: "review_allocation", evidence_ids: [], latency_ms: 9}));
  await flush();
  assert.equal(element("det-action-label").textContent, "Review the allocation");
  assert.equal(element("comparison-verdict").classList.contains("hidden"), true);
});

function coverage(supplier) {
  const lead = {shipment_id: "shipment", purchase_order_id: "purchase", supplier_id: "supplier",
    supplier_name: supplier, eta: "2026-12-15", quantity: 117, shelf_life_verified: false};
  return {case: {order_id: order, ship_by: frozenLot.ship_by, expiry_cutoff_exclusive: "2027-01-17",
    required_units: 1, release_allowed: false}, shipments: [lead], simulation_lead: lead,
    simulation_available: true};
}

for (const leaveSearchOpen of [false, true]) {
  test(`Back resumes the original receiving step after searching for another order${leaveSearchOpen ? " with the search reopened" : ""}`, async () => {
    let finishOldCoverage;
    const oldCoverage = new Promise((resolve) => { finishOldCoverage = resolve; });
    let receivingCalls = 0;
    const standardLoad = caseLoad(() => json(frozenLot), [order, otherOrder]);
    const receivingUrl = "/api/supplier-coverage?order_id=" + order;
    const {element, location, requests, currentFocus, back} = await start({
      useGuide: true,
      schedule: () => 1,
      cancel() {},
      load(url, options) {
        if (url === "/api/order-queue") return json({orders: [{order_id: otherOrder,
          cause: "allocation_competition", ship_by: frozenLot.ship_by}]});
        if (url === receivingUrl) {
          receivingCalls += 1;
          if (receivingCalls === 1) return {ok: true, json: () => oldCoverage};
          return json(coverage("Current supplier"));
        }
        return standardLoad(url, options);
      },
    });
    const receiving = element("guided-receiving");
    const search = element("search-launcher");
    const dialog = element("order-lookup");
    const simulation = element("guided-to-simulation");
    element("reviewer-example-link").click({detail: 0});
    await flush();
    element("supplier-case-link").click({detail: 0});
    await flush();
    const started = requests.find(({url}) => url === receivingUrl);
    assert.equal(started.signal.aborted, false);
    assert.equal(simulation.hidden, true);

    search.click({detail: 0});
    await flush();
    assert.equal(element("lookup-results").firstChild.lastElementChild.click({detail: 0}), true);
    await flush();
    assert.equal(location.searchParams.get("case"), otherOrder);
    assert.equal(location.hash, "#triage-main");
    assert.equal(started.signal.aborted, true);
    assert.equal(receiving.hidden, true);
    assert.equal(currentFocus(), "triage-main");

    if (leaveSearchOpen) {
      search.click({detail: 0});
      assert.equal(dialog.open, true);
      assert.equal(currentFocus(), "lookup-query");
    }
    back();
    await flush();
    assert.equal(location.searchParams.get("case"), order);
    assert.equal(location.hash, "#guided-receiving");
    assert.equal(dialog.open, false);
    assert.equal(receiving.hidden, false);
    assert.equal(currentFocus(), "guided-receiving-heading");
    assert.equal(receivingCalls, 2);
    assert.equal(simulation.href, "/recovery.html?order_id=" + order + "&from=receiving#guided-recovery");

    finishOldCoverage(coverage("Previous supplier"));
    await flush();
    assert.equal(element("guided-lead-supplier").textContent, "Current supplier");
  });
}

test("SCO 503 clears previous physical lot facts and opens the Lot check retry with hold intact", async () => {
  let resolveRecheck;
  const recheck = new Promise((resolve) => { resolveRecheck = resolve; });
  const replies = [json(frozenLot), recheck, json(frozenLot)];
  const {element, currentFocus, requests} = await start({load: caseLoad(() => replies.shift())});
  element("reviewer-example-link").click();
  await flush();

  const lotId = element("lot-res-id");
  const lotQuantity = element("lot-res-qty");
  const lotExpiry = element("lot-res-expires");
  const recheckButton = element("btn-check-lot");
  const shortcut = element("btn-open-lot-check");
  assert.equal(lotId.textContent, "LIVE-LOT-1");
  assert.equal(lotQuantity.textContent, "89");
  assert.equal(lotExpiry.textContent, frozenLot.expires_on);
  assert.equal(shortcut.hidden, true);

  assert.equal(element("lot-query-form").dispatch("submit"), true);
  assert.equal(recheckButton.getAttribute("aria-disabled"), "true");
  assert.equal(recheckButton.disabled, false);
  assert.equal(element("lot-query-form").dispatch("submit"), true);
  assert.equal(requests.filter(({url}) => url.startsWith("/api/lot?")).length, 2);
  assert.notEqual(lotId.textContent, "LIVE-LOT-1");
  assert.notEqual(lotQuantity.textContent, "89");
  assert.notEqual(lotExpiry.textContent, frozenLot.expires_on);
  assert.match(element("lot-res-status").textContent, /Checking SCO/);
  assert.match(element("ship-answer").textContent, /Keep this basket on hold/);

  resolveRecheck(lotFailure);
  await flush();
  assert.equal(recheckButton.getAttribute("aria-disabled"), null);
  assert.equal(shortcut.hidden, false);
  assert.notEqual(lotId.textContent, "LIVE-LOT-1");
  assert.notEqual(lotQuantity.textContent, "89");
  assert.notEqual(lotExpiry.textContent, frozenLot.expires_on);
  assert.equal(element("lot-res-status").textContent, "Unavailable");
  assert.equal(element("lot-error-banner").textContent, "SCO lot could not be verified.");
  assert.equal(element("lot-error-details").hidden, false);
  assert.match(element("lot-error-detail").textContent, /HTTP 503/);
  assert.equal(element("lot-res-pick-plan").textContent, "3");
  assert.match(triageHtml,
    />Eligible units left in the saved pick plan<\/dt>\s*<dd id="lot-res-pick-plan"/);

  // While the lot read failed, retrying it is the only primary action; the shipment view is a lookup.
  const supplier = element("supplier-case-link");
  const showWhy = element("btn-show-why");
  assert.equal(shortcut.classList.contains("btn-primary"), true);
  assert.equal(supplier.classList.contains("btn-primary"), false);
  assert.equal(supplier.classList.contains("btn-secondary"), true);
  assert.equal(supplier.hidden, false);
  assert.equal(supplier.textContent, "View incoming stock");
  assert.equal(supplier.getAttribute("title"), "Check incoming stock");
  assert.equal(showWhy.classList.contains("btn-primary"), false);
  assert.equal(element("ship-status-badge").textContent, "Do not ship");
  assert.equal(element("global-banner-message").textContent, "Lot check failed.");
  assert.equal(requests.some(({url}) => url.startsWith("/api/rehearse")), false);

  shortcut.click();
  assert.equal(element("details-panel").classList.contains("hidden"), false);
  assert.equal(element("lot-tab").getAttribute("aria-selected"), "true");
  assert.equal(element("lot-tab-panel").hidden, false);
  assert.equal(currentFocus(), "lot-tab");
  assert.match(element("ship-answer").textContent, /Keep this basket on hold/);

  // In the page the retry control is visible inside the lot panel, so focus lands on it.
  recheckButton.hidden = false;
  shortcut.click();
  assert.equal(currentFocus(), "btn-check-lot");

  element("lot-query-form").dispatch("submit");
  await flush();
  assert.equal(shortcut.hidden, true);
  assert.equal(lotId.textContent, "LIVE-LOT-1");
  assert.equal(element("lot-error-details").hidden, true);
  assert.equal(element("lot-error-detail").textContent, "");
  assert.match(element("ship-answer").textContent, /Keep this basket on hold/);
  // Recovery 503 -> valid lot: the shipment view is the single primary action again.
  assert.equal(supplier.classList.contains("btn-primary"), true);
  assert.equal(shortcut.classList.contains("btn-primary"), false);
  assert.equal(showWhy.classList.contains("btn-primary"), false);
  assert.equal(supplier.textContent, "Next: incoming stock");
  assert.equal(supplier.getAttribute("title"), null);
  assert.equal(element("ship-status-badge").textContent, "Do not ship");
});

test("a stalled SCO lot read ends at 15 seconds and leaves a reachable retry", async () => {
  let timeout;
  const {element, requests} = await start({
    load: caseLoad((signal) => rejectOnAbort(signal)),
    schedule(callback, delay) {
      if (delay === 15000) timeout = callback;
      return callback;
    },
    cancel() {},
  });
  element("reviewer-example-link").click();
  await flush();

  const lotRead = requests.find(({url}) => url.startsWith("/api/lot?"));
  assert.equal(lotRead.signal.aborted, false);
  assert.equal(element("case-startup-actions").hidden, true);
  assert.equal(element("supplier-case-link").hidden, false);
  assert.equal(element("btn-check-lot").getAttribute("aria-disabled"), "true");
  assert.equal(typeof timeout, "function");
  timeout();
  await flush();

  assert.equal(lotRead.signal.aborted, true);
  assert.match(element("lot-error-detail").textContent, /The SCO lot check timed out\./);
  assert.equal(element("lot-res-status").textContent, "Unavailable");
  assert.equal(element("btn-check-lot").getAttribute("aria-disabled"), null);
  assert.equal(element("btn-open-lot-check").hidden, false);
  assert.equal(element("case-startup-actions").hidden, true);
  assert.match(element("ship-answer").textContent, /Keep this basket on hold/);
});

test("evidence tabs respect modified keys and Escape closes details without changing the basket", async () => {
  const {element, currentFocus, location} = await start({load: caseLoad(() => json(frozenLot))});
  element("reviewer-example-link").click();
  await flush();
  const activeCase = location.searchParams.get("case");
  const toggle = element("btn-show-why");
  const panel = element("details-panel");
  const evidence = element("evidence-tab");
  const lot = element("lot-tab");
  toggle.click();
  evidence.focus();

  assert.equal(evidence.dispatch("keydown", {key: "ArrowRight", altKey: true}), false);
  assert.equal(currentFocus(), "evidence-tab");
  assert.equal(evidence.dispatch("keydown", {key: "ArrowRight"}), true);
  assert.equal(currentFocus(), "lot-tab");
  assert.equal(lot.getAttribute("aria-selected"), "true");
  assert.equal(panel.dispatch("keydown", {key: "Escape", isComposing: true}), false);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");

  assert.equal(panel.dispatch("keydown", {key: "Escape"}), true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(panel.classList.contains("hidden"), true);
  assert.equal(currentFocus(), "btn-show-why");
  assert.equal(location.searchParams.get("case"), activeCase);
  assert.match(element("ship-answer").textContent, /Keep this basket on hold/);
});
