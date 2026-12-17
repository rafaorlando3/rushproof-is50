"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const RecoveryQuantity = require("../operator/recovery-quantity.js");

const recoveryScript = fs.readFileSync(path.join(__dirname, "../operator/recovery.js"), "utf8");
const recoveryHtml = fs.readFileSync(path.join(__dirname, "../operator/recovery.html"), "utf8");

function boot(search, fetchResponse = new Promise(() => {}), controls = {}) {
  const nodes = new Map();
  const requests = [];
  const actions = new Map();
  const downloads = [];
  const location = new URL("http://127.0.0.1/recovery.html" + search + (controls.hash || ""));
  let focusedId;
  let focusedNode;
  function createNode(id) {
    const attributes = new Map();
    const classes = new Set(id === "proof-details" ? ["hidden"] : []);
    const listeners = new Map();
    return {
      children: [],
      dataset: {},
      open: false,
      hidden: ["recovery-invalid-order", "recovery-back-supplier", "btn-reload-recovery", "btn-retry-recovery"].includes(id),
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
        contains: (name) => classes.has(name),
      },
      get textContent() {
        return this.children.map((child) => typeof child === "string" ? child : child.textContent).join("");
      },
      set textContent(value) { this.children = [value]; },
      get firstChild() { return this.children[0]; },
      appendChild(child) { this.children.push(child); },
      append(...children) { this.children.push(...children); },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
      replaceChildren(...children) { this.children = children; },
      closest: (selector) => selector === "details" ? element(id + ":details") : null,
      click() {},
      remove() {},
      focus() { focusedId = id; focusedNode = this; },
      get href() { return attributes.get("href"); },
      set href(value) { attributes.set("href", value); },
      hasAttribute: (name) => attributes.has(name),
      getAttribute: (name) => attributes.get(name) ?? null,
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: (name) => attributes.delete(name),
      querySelectorAll: () => [],
      querySelector(selector) {
        if (selector === "summary" && /^orders-\w+-details$/.test(id)) return element(id + ":summary");
        if (!["quantity-full", "quantity-minimum"].includes(id)) return null;
        const key = /^\[data-quantity="(\w+)"\]$/.exec(selector)?.[1];
        if (!key || !recoveryHtml.includes('data-quantity="' + key + '"')) return null;
        const field = element(id + ":" + key);
        field.previousElementSibling = element(id + ":" + key + ":label");
        return field;
      },
      addEventListener(name, action) {
        if (id) actions.set(id + ":" + name, action);
        listeners.set(name, action);
      },
      dispatch(name, event) { listeners.get(name)?.(event); },
    };
  }
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, createNode(id));
    return nodes.get(id);
  }
  const heading = /id="quantity-full-heading"[^>]*>([^<]+)<\/h3>/.exec(recoveryHtml);
  assert.ok(heading, "full quantity card has its heading in the template");
  element("quantity-full-heading").textContent = heading[1];
  vm.runInNewContext(recoveryScript, {
    window: {
      location,
      history: {state: null, replaceState: controls.replaceState ?? ((_state, _title, url) => {
        location.href = new URL(url, location).href;
      })},
      setTimeout() {},
    },
    document: {
      getElementById: element,
      createElement: () => createNode(),
      createTextNode: String,
      addEventListener: (name, action) => actions.set("document:" + name, action),
      body: element("body"),
      get activeElement() { return focusedNode ?? element("body"); },
    },
    RecoveryQuantity: "quantity" in controls ? controls.quantity : RecoveryQuantity,
    EditableReceipt: controls.editable,
    crypto: controls.crypto, TextEncoder,
    HolidayRushLanguage: controls.language,
    Blob,
    URL: {
      createObjectURL(blob) { downloads.push(blob); return "blob:recovery-proof"; },
      revokeObjectURL() {},
    },
    URLSearchParams,
    AbortController,
    setTimeout: controls.setTimeout ?? (() => 1),
    clearTimeout: controls.clearTimeout ?? (() => {}),
    fetch: (url, options) => {
      requests.push(url);
      return typeof fetchResponse === "function" ? fetchResponse(options) : fetchResponse;
    },
  });
  return { element, requests, actions, downloads, location, focused: () => focusedId, focusedNode: () => focusedNode };
}

test("encoded order requests the same order and retains both returns after a retryable failure", async () => {
  let finish;
  const response = new Promise((resolve) => { finish = resolve; });
  const { element, requests } = boot("?order_id=order%2F1", response);
  assert.deepEqual(requests, ["/api/inbound-recovery?order_id=order%2F1"]);
  assert.equal(element("recovery-back-triage").href, "/?case=order%2F1");
  assert.equal(element("recovery-back-supplier").href, "/suppliers.html?order_id=order%2F1");
  assert.equal(element("recovery-back-triage").hidden, false);
  assert.equal(element("recovery-back-supplier").hidden, false);
  assert.equal(element("recovery-invalid-order").hidden, true);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), true);

  finish({ ok: false, status: 503, text: async () => "" });
  await new Promise(setImmediate);
  assert.equal(element("recovery-back-triage").href, "/?case=order%2F1");
  assert.equal(element("recovery-invalid-order").hidden, true);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), true);
  assert.equal(element("btn-reload-recovery").hidden, true);
  assert.equal(element("btn-retry-recovery").hidden, false);
  assert.equal(element("btn-retry-recovery").getAttribute("aria-disabled"), null);
});

test("no order keeps the recovery examples route", () => {
  const { element, requests } = boot("");
  assert.deepEqual(requests, ["/api/recovery"]);
  assert.equal(element("recovery-back-triage").href, "/");
  assert.equal(element("recovery-back-supplier").hidden, true);
  assert.equal(element("recovery-invalid-order").hidden, true);
});

test("invalid contextual links keep the basket on hold and offer the queue without fetching", () => {
  for (const query of [
    "?order_id=", "?order_id=A&order_id=B", "?order_id=%20", "?order_id=%20A", "?order_id=A%20",
    "?order_id=A&extra=1", "?from=receiving", "?order_id=A&from=other",
    "?order_id=A&from=receiving&from=receiving",
  ]) {
    const { element, requests } = boot(query);
    assert.deepEqual(requests, [], query);
    for (const id of ["recovery-back-triage", "recovery-back-supplier", "btn-reload-recovery"]) {
      assert.equal(element(id).hidden, true, `${id}: ${query}`);
    }
    assert.equal(element("recovery-back-triage").getAttribute("href"), null, query);
    assert.equal(element("recovery-back-supplier").getAttribute("href"), null, query);
    assert.equal(element("recovery-invalid-order").hidden, false, query);
    assert.equal(element("recovery-return-from-error").hidden, true, query);
    assert.equal(element("recovery-workspace").classList.contains("hidden"), true, query);
    assert.match(element("recovery-banner").textContent, /Keep this basket on hold.*Open the order from the queue/, query);
    assert.equal(element("quantity-alternative").getAttribute("data-summary-state"), "failed", query);
    assert.equal(element("btn-reload-recovery").getAttribute("aria-disabled"), null, query);
  }
});

test("a stalled receipt response times out and retries the original order", async () => {
  let timeout;
  let cleared = 0;
  const signals = [];
  const { element, requests, actions } = boot("?order_id=keep%2Fthis", ({ signal }) => {
    signals.push(signal);
    return signals.length === 1
      ? new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
      : Promise.resolve({ ok: false, status: 503, text: async () => "" });
  }, {
    setTimeout: (abort, delay) => {
      assert.equal(delay, 10000);
      timeout = abort;
      return 1;
    },
    clearTimeout: (id) => {
      assert.equal(id, 1);
      cleared += 1;
    },
  });

  assert.equal(element("btn-reload-recovery").getAttribute("aria-disabled"), "true");
  timeout();
  await new Promise(setImmediate);
  assert.equal(signals[0].aborted, true);
  assert.equal(cleared, 1);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), true);
  assert.match(element("recovery-banner").textContent, /Keep the basket on hold.*took too long.*same order/);
  assert.equal(element("recovery-return-from-error").hidden, false);
  assert.equal(element("recovery-return-from-error-link").href, "/?case=keep%2Fthis");
  assert.equal(element("sim-proof-shortcut").hidden, true);
  assert.match(element("recovery-error-detail").textContent, /timed out after 10 seconds/);
  assert.equal(element("btn-reload-recovery").getAttribute("aria-disabled"), null);

  assert.equal(element("btn-retry-recovery").hidden, false);
  actions.get("btn-retry-recovery:click")();
  assert.equal(element("btn-retry-recovery").getAttribute("aria-disabled"), "true");
  actions.get("btn-retry-recovery:click")(); // Repeated activation cannot start another request.
  await new Promise(setImmediate);
  assert.deepEqual(requests, Array(2).fill("/api/inbound-recovery?order_id=keep%2Fthis"));
  assert.equal(signals[1].aborted, false);
  assert.equal(cleared, 2);
  assert.match(element("recovery-error-detail").textContent, /HTTP 503/);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), true);
});

const quantityOrder = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820";
const quantitySnapshot = "a".repeat(64);

function quantityEnvelope() {
  const nativeLead = {
    shipment_id: "SHIP-1", purchase_order_id: "PO-1", eta: "2026-12-18", quantity: 12, shelf_life_verified: false,
  };
  const before = {complete_orders: 1, remaining_at_risk: 7, target_complete: false};
  function scenario(id, count, status, after, fingerprint) {
    return {id, title: id, origin: "hypothetical_receipt", simulation: {
      mode: "simulation",
      snapshot_sha256: quantitySnapshot,
      simulation_sha256: fingerprint.repeat(64),
      reference_plan_sha256: "f".repeat(64),
      order_id: quantityOrder,
      proposal_kind: "confirmed_receipt",
      status,
      proposal: {
        kind: "confirmed_receipt",
        evidence_ref: "hypothetical:SHIP-1:PO-1:" + id,
        // The server names the lot after its scenario. coverage_repair reuses the full_quantity lot.
        lot: {id: "hypothetical:" + quantityOrder + ":" + (id === "coverage_repair" ? "full_quantity" : id),
          sku: "PART001", quantity: count, available_on: nativeLead.eta, expires_on: "2027-01-18"},
      },
      before,
      after,
      same_input_fefo: {complete_orders: 2, remaining_at_risk: 6, target_complete: false},
      displaced_order_ids: [],
      protected_order_ids: ["RESERVATION-1"],
      violations: [],
    }};
  }
  return {
    order_id: quantityOrder, sku: "PART001", ship_by: "2026-12-27", expiry_cutoff_exclusive: "2027-01-17",
    snapshot_sha256: quantitySnapshot, evidence_sha256: "b".repeat(64), deficit_units: 4, native_lead: nativeLead,
    scenarios: [
      scenario("minimum_receipt", 4, "recoverable",
        {complete_orders: 2, remaining_at_risk: 3, target_complete: true}, "c"),
      scenario("full_quantity", 12, "blocked", before, "d"),
      scenario("coverage_repair", 12, "recoverable",
        {complete_orders: 3, remaining_at_risk: 5, target_complete: true}, "e"),
    ],
  };
}

function noReceiptScenario(template) {
  const entry = structuredClone(template);
  Object.assign(entry, {id: "no_receipt", title: "no_receipt", origin: "snapshot_only"});
  Object.assign(entry.simulation, {proposal_kind: "reallocate", proposal: {kind: "reallocate"}, status: "blocked"});
  return entry;
}

function inboundResponse(payload) {
  return {ok: true, text: async () => JSON.stringify(payload)};
}

test("audit IDs stay collapsed by default and in exports without leaking across scenarios", async () => {
  const receipt = quantityEnvelope();
  const minimum = receipt.scenarios[0].simulation;
  minimum.recovered_order_ids = [quantityOrder];
  const {element, actions, downloads, focused} = boot("?order_id=" + quantityOrder, inboundResponse(receipt));
  await new Promise(setImmediate);
  for (const name of ["protected", "recovered", "displaced"]) {
    assert.equal(element(`orders-${name}-details`).open, false);
    assert.equal(element(`${name}-list`).children.length, 0);
  }
  assert.equal(element("protected-count").textContent, "1");
  assert.equal(element("recovered-count").textContent, "1");
  assert.equal(element("displaced-count").textContent, "0");
  actions.get("btn-download-recovery:click")();

  const protectedAudit = element("orders-protected-details");
  protectedAudit.open = true;
  actions.get("orders-protected-details:toggle")();
  assert.equal(element("protected-list").textContent, "RESERVATION-1");
  assert.equal(element("recovered-list").children.length, 0);
  const auditKey = actions.get("orders-protected-details:keydown");
  for (const properties of [{altKey: true}, {isComposing: true}]) {
    auditKey({key: "Escape", ...properties, preventDefault() { assert.fail(" modified Escape was handled"); }});
    assert.equal(protectedAudit.open, true);
  }
  let defaultPrevented = false;
  auditKey({key: "Escape", preventDefault() { defaultPrevented = true; }});
  assert.equal(defaultPrevented, true);
  assert.equal(focused(), "orders-protected-details:summary");
  assert.equal(protectedAudit.open, false);
  assert.equal(element("protected-list").children.length, 0);
  actions.get("btn-download-recovery:click")();
  assert.equal(await downloads[0].text(), await downloads[1].text());
  assert.deepEqual(JSON.parse(await downloads[0].text()).scenario.simulation.recovered_order_ids, [quantityOrder]);

  element("orders-recovered-details").open = true;
  actions.get("orders-recovered-details:toggle")();
  assert.equal(element("recovered-list").textContent, quantityOrder);
  actions.get("quantity-full:inspect:click")();
  assert.equal(element("orders-recovered-details").open, false);
  assert.equal(element("recovered-count").textContent, "0");
  assert.equal(element("recovered-list").children.length, 0);
  assert.match(element("sim-status-badge").textContent, /Blocked/);
});

test("verified alternative identifies the original allocation order and the same announced units", async () => {
  const {element} = boot("?order_id=" + quantityOrder, inboundResponse(quantityEnvelope()));
  await new Promise(setImmediate);

  assert.equal(element("recovery-workspace").classList.contains("hidden"), false);
  assert.equal(element("quantity-comparison").hidden, false);
  assert.equal(element("quantity-alternative").hidden, false);
  assert.equal(element("quantity-full-heading").textContent, "Announced quantity in the original allocation order");
  assert.match(element("quantity-description").textContent,
    /verified alternative uses all 12 announced units with a different allocation order/i);
  assert.match(element("quantity-alternative-summary").textContent, /RushProof plan completes 3 orders/);
});

test("alternative shortcut exports its own scenario and disables immediately on reload", async () => {
  const payload = quantityEnvelope();
  let initialLoad = true;
  let failReload;
  const { element, actions, downloads } = boot("?order_id=" + quantityOrder, () => {
    if (initialLoad) {
      initialLoad = false;
      return inboundResponse(payload);
    }
    return new Promise((resolve) => { failReload = resolve; });
  });
  await new Promise(setImmediate);

  const shortcut = element("download-coverage-repair");
  const selectedDownload = element("btn-download-recovery");
  assert.equal(shortcut.disabled, false);
  assert.equal(selectedDownload.hidden, false);
  assert.equal(selectedDownload.disabled, false);
  actions.get("quantity-full:inspect:click")();
  assert.equal(element("sim-title").textContent, "full_quantity");
  actions.get("download-coverage-repair:click")();
  assert.deepEqual(JSON.parse(await downloads[0].text()).scenario, payload.scenarios[2]);
  actions.get("btn-download-recovery:click")();
  assert.deepEqual(JSON.parse(await downloads[1].text()).scenario, payload.scenarios[1]);

  actions.get("btn-reload-recovery:click")();
  assert.equal(shortcut.disabled, true);
  assert.equal(selectedDownload.hidden, true);
  assert.equal(selectedDownload.disabled, true);
  actions.get("download-coverage-repair:click")();
  actions.get("btn-download-recovery:click")();
  failReload({ok: false, status: 503, text: async () => ""});
  await new Promise(setImmediate);
  assert.equal(element("quantity-alternative").hidden, true);
  actions.get("download-coverage-repair:click")();
  assert.equal(downloads.length, 2);
});

test("proof controls wait for a valid scenario fingerprint and close when selection changes", async () => {
  const payload = quantityEnvelope();
  payload.scenarios[0].simulation.simulation_sha256 = "invalid";
  const {element, actions, downloads, focused} = boot("?order_id=" + quantityOrder, inboundResponse(payload));
  await new Promise(setImmediate);
  const download = element("btn-download-recovery");
  const actionsGroup = element("sim-proof-actions");
  const shortcut = element("sim-proof-shortcut");
  const toggle = element("btn-toggle-proof");
  const panel = element("proof-details");
  assert.equal(download.hidden, true);
  assert.equal(actionsGroup.hidden, true);
  assert.equal(download.disabled, true);
  assert.equal(shortcut.hidden, true);
  assert.equal(toggle.hidden, true);
  actions.get("btn-download-recovery:click")();
  actions.get("btn-toggle-proof:click")();
  assert.equal(downloads.length, 0);
  assert.equal(panel.classList.contains("hidden"), true);

  actions.get("quantity-full:inspect:click")();
  assert.equal(download.hidden, false);
  assert.equal(actionsGroup.hidden, false);
  actions.get("sim-proof-shortcut:click")();
  assert.equal(focused(), "proof-heading");
  assert.equal(panel.classList.contains("hidden"), false);
  actions.get("inspect-coverage-repair:click")();
  assert.equal(panel.classList.contains("hidden"), true);
  assert.equal(shortcut.getAttribute("aria-expanded"), "false");
});

test("the hold instruction and inspect action precede the detailed comparison and its download", () => {
  assert.match(recoveryHtml,
    /id="quantity-alternative-action"[\s\S]*?id="inspect-coverage-repair"[\s\S]*?id="quantity-alternative-summary"[\s\S]*?id="download-coverage-repair"/);
});

test("the active decision highlights equal coverage with higher expiry risk and clears a blocked comparison", async () => {
  const payload = quantityEnvelope();
  payload.scenarios[0].simulation.after.remaining_at_risk = 8;
  const {element, actions} = boot("?order_id=" + quantityOrder, inboundResponse(payload));
  await new Promise(setImmediate);
  const note = element("risk-tradeoff");
  assert.match(recoveryHtml, /id="sim-verdict-line"[^>]*><\/p>\s*<p id="risk-tradeoff"/);
  assert.equal(note.hidden, false);
  assert.equal(note.classList.contains("notice-warn"), true);
  assert.equal(note.textContent, "Both plans complete 2 orders. 2 more remaining units at risk than FEFO.");

  actions.get("quantity-full:inspect:click")();
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, "");
  assert.equal(note.classList.contains("notice-warn"), false);

  actions.get("inspect-coverage-repair:click")();
  assert.equal(note.hidden, false);
  assert.equal(note.classList.contains("notice-warn"), false);
  assert.equal(note.textContent, "1 fewer remaining unit at risk than FEFO.");
});

test("the decision never treats missing or string risk values as measured quantities", async () => {
  for (const value of [null, "8", -1]) {
    const payload = quantityEnvelope();
    payload.scenarios[0].simulation.after.remaining_at_risk = value;
    const {element} = boot("?order_id=" + quantityOrder, inboundResponse(payload));
    await new Promise(setImmediate);
    assert.equal(element("risk-tradeoff").hidden, true);
    assert.equal(element("risk-tradeoff").textContent, "");
    assert.equal(element("risk-tradeoff").classList.contains("notice-warn"), false);
  }
});

test("the scenario queue has one tab stop and keeps focus after keyboard selection", async () => {
  const payload = quantityEnvelope();
  const {element, focusedNode} = boot("?order_id=" + quantityOrder, inboundResponse(payload));
  await new Promise(setImmediate);
  const queue = element("scenario-queue");
  assert.deepEqual(queue.children.map((option) => option.tabIndex), [0, -1, -1]);
  queue.children[0].focus();
  let handled = false;
  const key = (name, options = {}) => ({key: name, ...options, preventDefault() { handled = true; }});
  queue.children[0].dispatch("keydown", key("End", {altKey: true}));
  assert.equal(handled, false);
  assert.equal(focusedNode(), queue.children[0]);
  queue.children[0].dispatch("keydown", key("End"));
  assert.equal(handled, true);
  assert.equal(focusedNode(), queue.children[2]);
  assert.equal(element("sim-title").textContent, "coverage_repair");
  assert.deepEqual(queue.children.map((option) => option.tabIndex), [-1, -1, 0]);

  queue.children[1].focus();
  queue.children[1].dispatch("click");
  assert.equal(focusedNode(), queue.children[1]);
  assert.equal(element("sim-title").textContent, "full_quantity");
  queue.children[1].dispatch("keydown", key("Home"));
  assert.equal(focusedNode(), queue.children[0]);
  assert.deepEqual(queue.children.map((option) => option.tabIndex), [0, -1, -1]);
});

function loadLanguage() {
  const localization = vm.createContext({});
  for (const asset of ["messages.js", "language.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../operator", asset), "utf8"), localization);
  }
  return localization.HolidayRushLanguage;
}

test("the first comparison scopes the two plans to one stock snapshot and keeps outcome units distinct in every language", async () => {
  const language = loadLanguage();
  const receipt = quantityEnvelope();
  const [, full, alternative] = receipt.scenarios.map((entry) => entry.simulation);
  for (const entry of receipt.scenarios) {
    entry.simulation.protected_order_ids = Array.from({length: 96}, (_, index) => "reservation-" + index);
  }
  full.same_input_fefo = alternative.same_input_fefo = {
    complete_orders: 126, remaining_at_risk: 100, target_complete: false,
  };
  alternative.after.remaining_at_risk = 78;
  for (const [locale, scope, orders, tie, risk, hold] of [
    ["en", /same stock snapshot/, /simulated receipt.*RushProof plan completes 131 orders.*FEFO.*completes 126/, /each complete 126 orders/, /22 fewer remaining units at risk/, /on hold.*verifies the lot/],
    ["pt-BR", /mesmo retrato de estoque/, /recebimento simulado.*plano do RushProof completa 131 pedidos.*FEFO.*completa 126/, /completam 126 pedidos cada/, /22 unidades restantes a menos em risco/, /cesta bloqueada.*conferência do lote/],
    ["es", /misma captura de inventario/, /recepción simulada.*plan de RushProof completa 131 pedidos.*FEFO.*completa 126/, /completan 126 pedidos cada uno/, /22 unidades restantes menos en riesgo/, /cesta retenida.*verifiquen el lote/],
    ["zh-Hans", /同一库存快照/, /模拟收货.*RushProof 方案可配齐 131 个订单.*FEFO 方案可配齐 126 个/, /均可配齐 126 个订单/, /剩余风险件数比 FEFO 少 22 件/, /核实批次.*暂缓此礼篮发货/],
  ]) {
    language.setLanguage(locale);
    for (const [complete, expected] of [[131, orders], [126, tie]]) {
      alternative.after.complete_orders = complete;
      const {element} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {language});
      await new Promise(setImmediate);
      assert.equal(element("quantity-alternative").hidden, false, locale);
      const summary = element("quantity-alternative-summary").textContent;
      assert.match(summary, scope, locale);
      assert.match(summary, expected, locale);
      assert.match(summary, risk, locale);
      assert.match(element("quantity-alternative-action").textContent, hold, locale);
      assert.equal(element("quantity-full:protected").textContent, "96", locale);
    }
  }
});

test("step 3 updates civil dates and quantity without changing the active scenario or ISO receipt", async () => {
  const language = loadLanguage();
  const receipt = quantityEnvelope();
  receipt.native_lead.quantity = 12345;
  for (const scenario of receipt.scenarios.slice(1)) scenario.simulation.proposal.lot.quantity = 12345;
  const {element, actions, downloads, requests} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {language});
  await new Promise(setImmediate);
  actions.get("quantity-full:inspect:click")();

  const check = (locale, deadline, cutoff, eta, quantity) => {
    assert.match(element("ctx-ship-by").textContent, deadline, locale);
    assert.match(element("ctx-cutoff").textContent, cutoff, locale);
    const lead = element("ctx-eta-qty").textContent;
    assert.match(lead, eta, locale);
    assert.ok(lead.includes(quantity), locale);
    assert.equal(element("sim-title").textContent, "full_quantity", locale);
    assert.equal(element("ctx-order-id").textContent, quantityOrder, locale);
  };
  for (const entry of [
    ["en", /Dec 27, 2026/, /Jan 17, 2027/, /Dec 18, 2026/, "12,345"],
    ["pt-BR", /27 de dez\.? de 2026/, /17 de jan\.? de 2027/, /18 de dez\.? de 2026/, "12.345"],
    ["es", /27 dic\.? 2026/, /17 ene\.? 2027/, /18 dic\.? 2026/, "12.345"],
    ["zh-Hans", /2026年12月27日/, /2027年1月17日/, /2026年12月18日/, "12,345"],
  ]) {
    language.setLanguage(entry[0]);
    actions.get("document:holidayrush:languagechange")();
    check(...entry);
  }

  assert.equal(requests.length, 1);
  actions.get("btn-download-recovery:click")();
  const proof = JSON.parse(await downloads[0].text());
  assert.equal(proof.ship_by, "2026-12-27");
  assert.equal(proof.expiry_cutoff_exclusive, "2027-01-17");
  assert.equal(proof.native_lead.eta, "2026-12-18");
  assert.equal(proof.native_lead.quantity, 12345);
  assert.deepEqual(proof.scenario, receipt.scenarios[1]);
});

test("step 3 displays translated unavailable fields for invalid or absent civil data", async () => {
  const language = loadLanguage();
  const receipt = quantityEnvelope();
  receipt.ship_by = "2026-02-30";
  receipt.expiry_cutoff_exclusive = null;
  receipt.native_lead.eta = "2027-13-17";
  receipt.native_lead.quantity = null;
  // No receipt proposal can be rebuilt from this context, so only the snapshot-only scenario binds.
  receipt.scenarios = [noReceiptScenario(receipt.scenarios[0])];
  const {element, actions} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {language});
  await new Promise(setImmediate);
  assert.equal(element("ctx-ship-by").textContent, "Unavailable");

  language.setLanguage("pt-BR");
  actions.get("document:holidayrush:languagechange")();
  assert.equal(element("ctx-ship-by").textContent, "Indisponível");
  assert.equal(element("ctx-cutoff").textContent, "Indisponível");
  assert.equal(element("ctx-eta-qty").textContent, "Chegada prevista: Indisponível · Quantidade anunciada: Indisponível");
  assert.equal(element("inbound-context-panel").classList.contains("hidden"), false);
});

test("the operating decision leaves machine keys and the evidence reference in the existing technical proof", async () => {
  const language = loadLanguage();
  const receipt = quantityEnvelope();
  const expected = receipt.scenarios[2];
  for (const [locale, action, origin, assumption, proofLabel] of [
    ["en", /Simulate receipt/, /Hypothetical receipt/, /Assumed available/, "Intervention key"],
    ["pt-BR", /Simular recebimento/, /Recebimento hipotético/, /Disponibilidade assumida/, "Chave da ação"],
    ["es", /Simular recepción/, /Recepción hipotética/, /Disponibilidad supuesta/, "Clave de la intervención"],
    ["zh-Hans", /模拟收货/, /假设收货/, /假设于/, "措施键"],
  ]) {
    language.setLanguage(locale);
    const {element, actions, downloads, focused} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {language});
    await new Promise(setImmediate);
    actions.get("inspect-coverage-repair:click")();

    assert.equal(element("proof-details").classList.contains("hidden"), true, locale);
    assert.match(element("sim-proposal-kind").textContent, action, locale);
    assert.match(element("sim-origin-eyebrow").textContent, origin, locale);
    assert.match(element("sim-hypothesis-sub").textContent, assumption, locale);
    const formatDay = new Intl.DateTimeFormat(locale, {dateStyle: "medium", timeZone: "UTC"});
    assert.ok(element("sim-hypothesis-sub").textContent.includes(formatDay.format(new Date("2026-12-18"))), locale);
    assert.ok(element("sim-hypothesis-main").textContent.includes(formatDay.format(new Date("2027-01-18"))), locale);
    assert.doesNotMatch(element("sim-hypothesis-sub").textContent, /hypothetical:SHIP-1/, locale);
    assert.doesNotMatch(recoveryHtml, /id="sim-origin-detail"|id="sim-mode-inline"/, locale);
    assert.equal(language.text("Intervention key"), proofLabel, locale);

    actions.get("sim-proof-shortcut:click")();
    assert.equal(element("proof-details").classList.contains("hidden"), false, locale);
    assert.equal(element("sim-proof-shortcut").getAttribute("aria-expanded"), "true", locale);
    assert.equal(focused(), "proof-heading", locale);
    assert.equal(element("proof-origin-key").textContent, expected.origin, locale);
    assert.equal(element("proof-intervention-key").textContent, expected.simulation.proposal_kind, locale);
    assert.equal(element("proof-evidence-ref").textContent, expected.simulation.proposal.evidence_ref, locale);
    assert.match(element("proof-schema-mode").textContent, /\/ simulation$/, locale);
    actions.get("btn-download-recovery:click")();
    const proof = JSON.parse(await downloads[0].text());
    assert.deepEqual(proof.scenario, expected, locale);
    assert.equal(proof.snapshot_sha256, quantitySnapshot, locale);
  }
});

test("returning to incoming stock is explicit and an old proof closes on a missing simulation", async () => {
  for (const [locale, label, notice] of [
    ["en", "Back to step 2 · Incoming stock", /No receipt simulation/],
    ["pt-BR", "Voltar à etapa 2 · Remessas previstas", /não tem simulação de recebimento/],
    ["es", "Volver al paso 2 · Entregas previstas", /no tiene una simulación de recepción/],
    ["zh-Hans", "返回第 2 步 · 待到货库存", /暂无收货模拟/],
  ]) {
    const language = loadLanguage();
    language.setLanguage(locale);
    const responses = [inboundResponse(quantityEnvelope()), {ok: false, status: 404, text: async () => ""}];
    let resolveMissing;
    const {element, actions, downloads, focused} = boot("?order_id=" + quantityOrder, () => {
      if (responses.length === 2) return responses.shift();
      return new Promise((resolve) => { resolveMissing = resolve; });
    }, {language, hash: "#guided-recovery"});
    await new Promise(setImmediate);
    const shortcut = element("sim-proof-shortcut");
    assert.equal(shortcut.hidden, false, locale);
    actions.get("sim-proof-shortcut:click")();
    assert.equal(focused(), "proof-heading", locale);
    assert.equal(element("recovery-return-from-error").hidden, true, locale);

    actions.get("btn-reload-recovery:click")();
    assert.equal(shortcut.hidden, true, locale);
    assert.equal(shortcut.getAttribute("aria-expanded"), "false", locale);
    assert.equal(element("proof-details").classList.contains("hidden"), true, locale);
    assert.equal(element("recovery-return-from-error").hidden, true, locale);
    actions.get("sim-proof-shortcut:click")();
    actions.get("btn-download-recovery:click")();
    assert.equal(downloads.length, 0, locale);

    resolveMissing(responses.shift());
    await new Promise(setImmediate);
    assert.match(element("recovery-banner").textContent, notice, locale);
    assert.equal(element("quantity-alternative").getAttribute("data-summary-state"), "failed", locale);
    assert.equal(element("recovery-return-from-error").hidden, false, locale);
    assert.equal(element("recovery-return-from-error-link").href, "/?case=" + quantityOrder + "#guided-receiving", locale);
    assert.equal(element("recovery-return-from-error-link").textContent, label, locale);
    assert.equal(element("btn-retry-recovery").hidden, true, locale);
    assert.equal(shortcut.hidden, true, locale);
    assert.equal(downloads.length, 0, locale);
  }
});

test("a shared step three link focuses the simulation and retains the localized return to the same receiving step", async () => {
  for (const [locale, label] of [
    ["en", "Back to step 2 · Incoming stock"],
    ["pt-BR", "Voltar à etapa 2 · Remessas previstas"],
    ["es", "Volver al paso 2 · Entregas previstas"],
    ["zh-Hans", "返回第 2 步 · 待到货库存"],
  ]) {
    const language = loadLanguage();
    language.setLanguage(locale);
    const {element, focused} = boot("?order_id=" + quantityOrder, inboundResponse(quantityEnvelope()),
      {language, hash: "#guided-recovery"});
    await new Promise(setImmediate);
    assert.equal(focused(), "recovery-main", locale);
    const back = element("recovery-back-triage");
    assert.equal(back.href, "/?case=" + quantityOrder + "#guided-receiving", locale);
    assert.equal(back.textContent, label, locale);
  }
});

test("the guided return survives a skip link and a fresh page load with the same order", () => {
  const direct = boot("?order_id=" + quantityOrder, undefined, {hash: "#guided-recovery"});
  assert.equal(direct.location.searchParams.get("from"), "receiving");
  assert.equal(direct.location.hash, "#guided-recovery");

  const reload = boot(direct.location.search, undefined, {hash: "#recovery-main"});
  assert.deepEqual(reload.requests, ["/api/inbound-recovery?order_id=" + quantityOrder]);
  assert.equal(reload.element("recovery-back-triage").href, "/?case=" + quantityOrder + "#guided-receiving");
  assert.equal(reload.element("recovery-back-supplier").href,
    "/suppliers.html?order_id=" + quantityOrder + "&from=receiving#suppliers-main");
  assert.equal(reload.element("recovery-module-reload").href,
    "/recovery.html?order_id=" + quantityOrder + "&from=receiving#guided-recovery");

  const fromSupplier = boot("?order_id=" + quantityOrder, undefined, {hash: "#recovery-main"});
  assert.equal(fromSupplier.element("recovery-back-triage").href, "/?case=" + quantityOrder);
});

test("a blocked history rewrite still opens the requested simulation and return link", () => {
  const direct = boot("?order_id=" + quantityOrder, undefined, {
    hash: "#guided-recovery",
    replaceState() { throw new Error("History unavailable"); },
  });
  assert.deepEqual(direct.requests, ["/api/inbound-recovery?order_id=" + quantityOrder]);
  assert.equal(direct.element("recovery-back-triage").href, "/?case=" + quantityOrder + "#guided-receiving");
  assert.equal(direct.element("recovery-module-reload").href,
    "/recovery.html?order_id=" + quantityOrder + "&from=receiving#guided-recovery");
});

function withDispatchImpact(alternativeDates, fefoDates) {
  const receipt = quantityEnvelope();
  const alternative = alternativeDates.map((ship_by, index) => ({order_id: `ALT-${index}`, ship_by}));
  const fefo = fefoDates.map((ship_by, index) => ({order_id: `FEFO-${index}`, ship_by}));
  const { simulation } = receipt.scenarios.find(({id}) => id === "coverage_repair");
  simulation.covered_by_candidate_only = alternative.map(({order_id}) => order_id);
  simulation.covered_by_same_input_fefo_only = fefo.map(({order_id}) => order_id);
  receipt.dispatch_impact = {scenario_id: "coverage_repair", protected_count: 1,
    alternative_only: alternative, fefo_only: fefo};
  return receipt;
}


test("the impact explanation describes simulated allocations without suggesting real warehouse holds", () => {
  assert.doesNotMatch(recoveryScript, /existing (lot )?reservations/i);
  assert.doesNotMatch(recoveryHtml, /protected reservations|existing lot reservations/i);
});

test("simulated receipts and protected orders stay explicit after a language change", async () => {
  for (const count of [1, 96]) {
    const language = loadLanguage();
    const receipt = withDispatchImpact(["2026-12-20"], ["2026-12-17"]);
    for (const {simulation} of receipt.scenarios) {
      simulation.protected_order_ids = Array.from({length: count}, (_, i) => "protected-" + i);
    }
    receipt.dispatch_impact.protected_count = count;
    const {element, actions} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {language});
    await new Promise(setImmediate);
    actions.get("inspect-coverage-repair:click")();
    for (const [locale, unit, simulated, unverified] of [
      ["en", count === 1 ? "order" : "orders", /Simulation/, /not verified in SCO/],
      ["pt-BR", count === 1 ? "pedido" : "pedidos", /Simulação/, /não verificado no SCO/],
      ["es", count === 1 ? "pedido" : "pedidos", /Simulación/, /no verificada en SCO/],
      ["zh-Hans", "张订单", /模拟/, /未在 SCO 中核实/],
    ]) {
      language.setLanguage(locale);
      // The VM has no document. Apply live translations before the event, as setLanguage does.
      const badge = element("dispatch-impact-protected");
      const queueMeta = element("scenario-queue").children[2].children[1];
      language.apply({querySelectorAll: () => [badge, queueMeta]});
      actions.get("document:holidayrush:languagechange")();
      assert.equal(element("dispatch-impact").hidden, false, locale);
      const seal = badge.textContent;
      assert.match(seal, simulated, locale);
      assert.ok(seal.endsWith(count + " " + unit), seal);
      const meta = queueMeta.textContent;
      assert.match(meta, unverified, locale);
      assert.equal(meta.split("·").length, 2, meta);
      assert.doesNotMatch(seal + meta, /reserv|confirmed|confirmad|预留|确认|hypothetical_receipt|confirmed_receipt/i);
    }
  }
});

test("dispatch does not claim protection if the count and the order IDs disagree", async () => {
  const receipt = withDispatchImpact(["2026-12-20"], ["2026-12-17"]);
  receipt.dispatch_impact.protected_count = 96;
  const {element, actions} = boot("?order_id=" + quantityOrder, inboundResponse(receipt));
  await new Promise(setImmediate);
  actions.get("inspect-coverage-repair:click")();
  assert.equal(element("dispatch-impact").hidden, true);
});

test("dispatch impact finds a later cumulative FEFO lead and localizes the date when the language changes", async () => {
  const language = loadLanguage();
  const receipt = withDispatchImpact(
    ["2026-12-14", "2026-12-22", "2026-12-22"],
    ["2026-12-19", "2026-12-19", "2026-12-19"],
  );
  const {element, actions} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {language});
  await new Promise(setImmediate);
  actions.get("inspect-coverage-repair:click")();
  const notice = element("dispatch-impact-timing");
  assert.equal(notice.hidden, false);
  for (const [locale, expected] of [
    ["en", /December 19.*2 more orders/],
    ["pt-BR", /19 de dezembro.*2 pedidos a mais/],
    ["es", /19 de diciembre.*2 pedidos más/],
    ["zh-Hans", /12月19日.*2 个订单/],
  ]) {
    language.setLanguage(locale);
    actions.get("document:holidayrush:languagechange")();
    assert.match(notice.textContent, expected, locale);
  }
});

test("dispatch impact suppresses a same-day tie and rejects an invalid civil date", async () => {
  for (const [fefoDate, valid] of [["2026-12-17", true], ["2026-02-30", false]]) {
    const receipt = withDispatchImpact(["2026-12-17"], [fefoDate]);
    const {element, actions} = boot("?order_id=" + quantityOrder, inboundResponse(receipt));
    await new Promise(setImmediate);
    actions.get("inspect-coverage-repair:click")();
    assert.equal(element("dispatch-impact").hidden, !valid, fefoDate);
    assert.equal(element("dispatch-impact-timing").hidden, true, fefoDate);
  }
});

test("a failed lead hides the comparison and an unverified alternative restores the standard summary", async () => {
  const valid = quantityEnvelope();
  const failed = quantityEnvelope();
  failed.native_lead.shelf_life_verified = true;
  const standard = quantityEnvelope();
  // Unverified alternative without touching the proposal, which the scenario binding would reject.
  standard.scenarios[2].simulation.reference_plan_sha256 = "0".repeat(64);
  const responses = [valid, failed, standard];
  const {element, actions} = boot("?order_id=" + quantityOrder, () => inboundResponse(responses.shift()));
  await new Promise(setImmediate);
  assert.equal(element("quantity-alternative").hidden, false);

  await actions.get("btn-reload-recovery:click")();
  assert.equal(element("quantity-comparison").hidden, true);
  assert.equal(element("quantity-alternative").hidden, true);
  assert.equal(element("btn-retry-recovery").hidden, false);

  await actions.get("btn-retry-recovery:click")();
  assert.equal(element("quantity-comparison").hidden, false);
  assert.equal(element("quantity-alternative").hidden, true);
  assert.equal(element("quantity-full-heading").textContent, "Full Announced Quantity");
  assert.equal(element("quantity-description").textContent,
    "Keep the basket on hold. The simulated minimum (4) fits this basket. The announced quantity (12) keeps the existing plan.");
});

function sealedReceipt() {
  const payload = quantityEnvelope();
  payload.as_of = "2026-12-01";
  Object.assign(payload.native_lead, {supplier_id: "SUP1", supplier_name: "West Mill"});
  const {as_of, deficit_units, expiry_cutoff_exclusive, order_id, ship_by, sku, snapshot_sha256} = payload;
  const native_lead = Object.fromEntries(Object.entries(payload.native_lead).sort());
  const facts = {as_of, deficit_units, expiry_cutoff_exclusive, native_lead, order_id, ship_by, sku, snapshot_sha256};
  payload.evidence_sha256 = require("node:crypto").createHash("sha256").update(JSON.stringify(facts)).digest("hex");
  for (const {simulation} of payload.scenarios) sealSimulation(simulation);
  return payload;
}

// Independent of the page code: the fixtures are ASCII, so sorted compact JSON is the Python text.
function sortedJson(value) {
  if (Array.isArray(value)) return "[" + value.map(sortedJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + sortedJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function sealSimulation(simulation) {
  delete simulation.simulation_sha256;
  simulation.simulation_sha256 = require("node:crypto").createHash("sha256").update(sortedJson(simulation)).digest("hex");
}

const testCrypto = {subtle: {async digest(algorithm, bytes) {
  assert.equal(algorithm, "SHA-256");
  return require("node:crypto").createHash("sha256").update(bytes).digest();
}}};

test("the brief names only the supplier and shipment bound to the compared simulations", async () => {
  for (const [change, expected] of [
    [() => {}, true],
    [p => { p.native_lead.supplier_name = "Wrong Mill"; }, false],
    [p => { p.evidence_sha256 = [p.evidence_sha256]; }, false],
    [p => { p.scenarios[0].simulation.proposal.evidence_ref = "hypothetical:OTHER:PO-1:minimum_receipt"; }, false],
  ]) {
    const receipt = sealedReceipt();
    change(receipt);
    const {element} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {crypto: testCrypto});
    await new Promise(setImmediate);
    const line = element("rp-brief-recovery-shipment");
    assert.equal(line.hidden, !expected);
    assert.equal(line.textContent, expected ? "Shipment SHIP-1 · West Mill · Expiry to confirm" : "");
  }
});

test("a pending digest blocks display, export, and duplicate reload until proof completes", async () => {
  const pending = [];
  const crypto = {subtle: {digest: (...args) => new Promise(resolve => {
    pending.push(() => resolve(testCrypto.subtle.digest(...args)));
  })}};
  const {element, actions, requests, downloads} = boot("?order_id=" + quantityOrder,
    () => inboundResponse(sealedReceipt()), {crypto});
  await new Promise(setImmediate);
  // The purchase facts and the three simulations are digested once each in the same load.
  assert.equal(pending.length, 4);

  // Before the digest resolves, nothing is displayed or exportable and reload is ignored by the mutex.
  assert.equal(element("recovery-workspace").classList.contains("hidden"), true);
  assert.equal(element("rp-brief-recovery-shipment").hidden, true);
  assert.equal(element("btn-download-recovery").disabled, true);
  assert.equal(element("download-coverage-repair").disabled, true);
  actions.get("btn-download-recovery:click")();
  actions.get("download-coverage-repair:click")();
  assert.equal(downloads.length, 0);

  assert.equal(element("btn-reload-recovery").getAttribute("aria-disabled"), "true");
  actions.get("btn-reload-recovery:click")();
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal(pending.length, 4);

  for (const finish of pending) finish();
  await new Promise(setImmediate);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), false);
  assert.equal(element("rp-brief-recovery-shipment").hidden, false);
  assert.equal(element("btn-download-recovery").disabled, false);
  assert.equal(element("btn-reload-recovery").getAttribute("aria-disabled"), null);
});

test("divergent hash or supplier swap blocks workspace and download until a valid retry", async () => {
  const variants = [
    ["supplier_swap", (p) => { p.native_lead.supplier_name = "Wrong Mill"; }],
    ["divergent_hash", (p) => { p.evidence_sha256 = "0".repeat(64); }],
  ];
  for (const [label, tamper] of variants) {
    const tampered = sealedReceipt();
    tamper(tampered);
    const valid = sealedReceipt();
    const responses = [tampered, valid];
    const {element, actions, downloads, requests} = boot(
      "?order_id=" + quantityOrder,
      () => inboundResponse(responses.shift()),
      {crypto: testCrypto},
    );
    await new Promise(setImmediate);

    assert.equal(element("recovery-workspace").classList.contains("hidden"), true, label);
    assert.equal(element("rp-brief-recovery-shipment").hidden, true, label);
    assert.equal(element("rp-brief-recovery-shipment").textContent, "", label);
    assert.equal(element("btn-download-recovery").disabled, true, label);
    assert.equal(element("download-coverage-repair").disabled, true, label);
    actions.get("btn-download-recovery:click")();
    actions.get("download-coverage-repair:click")();
    assert.equal(downloads.length, 0, label);
    assert.equal(element("btn-retry-recovery").hidden, false, label);

    actions.get("btn-retry-recovery:click")();
    await new Promise(setImmediate);
    assert.equal(requests.length, 2, label);
    assert.equal(element("recovery-workspace").classList.contains("hidden"), false, label);
    assert.equal(element("rp-brief-recovery-shipment").hidden, false, label);
    assert.equal(
      element("rp-brief-recovery-shipment").textContent,
      "Shipment SHIP-1 · West Mill · Expiry to confirm",
      label,
    );
    assert.equal(element("btn-download-recovery").disabled, false, label);
    actions.get("btn-download-recovery:click")();
    assert.equal(downloads.length, 1, label);
  }
});

test("an unresolved context digest times out and cannot interfere with a successful retry", async () => {
  let abort, finish;
  const crypto = {subtle: {digest(...args) {
    if (finish) return testCrypto.subtle.digest(...args);
    return new Promise(resolve => { finish = () => resolve(new Uint8Array(32)); });
  }}};
  const {element, actions, requests} = boot("?order_id=" + quantityOrder,
    () => inboundResponse(sealedReceipt()), {
      crypto,
      setTimeout: (fn, delay) => { if (delay === 10000) abort = fn; },
    });
  await new Promise(setImmediate);
  assert.equal(typeof finish, "function");
  abort();
  await new Promise(setImmediate);
  assert.equal(element("btn-retry-recovery").hidden, false);
  assert.equal(element("btn-download-recovery").disabled, true);
  assert.match(element("recovery-banner").textContent, /Keep the basket on hold.*took too long/);
  actions.get("btn-retry-recovery:click")();
  await new Promise(setImmediate);
  assert.equal(requests.length, 2);
  assert.equal(element("rp-brief-recovery-shipment").hidden, false);
  finish();
  await new Promise(setImmediate);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), false);
  assert.equal(element("btn-download-recovery").disabled, false);
  assert.equal(element("btn-retry-recovery").hidden, true);
});

test("without Web Crypto the brief remains unverified and malformed hash types are rejected", async () => {
  const receipt = sealedReceipt();
  const {element} = boot("?order_id=" + quantityOrder, inboundResponse(receipt));
  await new Promise(setImmediate);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), false);
  assert.equal(element("rp-brief-recovery-shipment").hidden, true);
  for (const key of ["evidence_sha256", "snapshot_sha256"]) {
    const invalid = sealedReceipt();
    invalid[key] = [invalid[key]];
    const retry = boot("?order_id=" + quantityOrder, inboundResponse(invalid));
    await new Promise(setImmediate);
    assert.equal(retry.element("btn-retry-recovery").hidden, false);
    assert.equal(retry.element("btn-download-recovery").disabled, true);
  }
});

test("matchesDigest uses only the caller's Web Crypto and reproduces the Python canonical hash", async () => {
  // rushproof.triage.json_sha256 of this body: code point key order, escaped non-ASCII, DEL and controls.
  const body = {z: 1, a: [true, null, "caf\u00e9 \u007f \u0001\n\t \u{1F600}"], "\uff5e": 0, "\u{1F600}": 2,
    m: {b: "\u5009", a: -3}};
  const python = "1aba0a0df743f2b6187f900582a80ade3f8431ff2a985abcf4e92bce21face23";
  const {matchesDigest} = RecoveryQuantity;
  assert.equal(typeof globalThis.crypto?.subtle?.digest, "function", "this module realm has Web Crypto");
  assert.equal(await matchesDigest(body, python, undefined), null);
  assert.equal(await matchesDigest(body, python, {}), null);
  assert.equal(await matchesDigest(body, python, globalThis.crypto), true);
  assert.equal(await matchesDigest(body, python, testCrypto), true);
  const reordered = Object.fromEntries(Object.entries(body).reverse());
  assert.equal(await matchesDigest(reordered, python, testCrypto), true);
  assert.equal(await matchesDigest({...body, z: 2}, python, testCrypto), false);
  for (const hex of [python.toUpperCase(), python.slice(1), [python], undefined]) {
    assert.equal(await matchesDigest(body, hex, testCrypto), false);
  }
  assert.equal(await matchesDigest([body], python, testCrypto), false);
  assert.equal(await matchesDigest(body, python, {subtle: {digest() { throw new Error("blocked"); }}}), false);
});

test("a changed simulation body under its old fingerprint never reaches display, editing or download", async () => {
  const mutations = [
    ["fefo", p => { p.scenarios[2].simulation.same_input_fefo.complete_orders += 1; }],
    ["counts", p => { p.scenarios[0].simulation.after.complete_orders += 1; }],
    ["risk", p => { p.scenarios[1].simulation.after.remaining_at_risk -= 1; }],
    ["expiry", p => { p.scenarios[1].simulation.proposal.lot.expires_on = "2027-02-18"; }],
    ["added_field", p => { p.scenarios[0].simulation.note = "late edit"; }],
  ];
  for (const [label, change] of mutations) {
    // A changed proposal now fails the scenario binding first. The other bodies fail their fingerprint.
    const detail = label === "expiry" ? /does not match the receipt its scenario allows/
      : /A simulation does not match its fingerprint/;
    const tampered = sealedReceipt();
    change(tampered);
    tampered.editable_receipt_available = true;
    const valid = sealedReceipt();
    valid.editable_receipt_available = true;
    const responses = [tampered, valid];
    const loads = [];
    const {element, actions, downloads, requests} = boot("?order_id=" + quantityOrder,
      () => inboundResponse(responses.shift()), {crypto: testCrypto, editable: {load: data => loads.push(data)}});
    await new Promise(setImmediate);

    assert.equal(element("recovery-workspace").classList.contains("hidden"), true, label);
    assert.equal(element("quantity-comparison").hidden, true, label);
    assert.equal(element("rp-brief-recovery-shipment").hidden, true, label);
    assert.deepEqual(loads, [null], label);
    assert.match(element("recovery-error-detail").textContent, detail, label);
    actions.get("btn-download-recovery:click")();
    actions.get("download-coverage-repair:click")();
    assert.equal(downloads.length, 0, label);
    assert.equal(element("btn-retry-recovery").hidden, false, label);

    actions.get("btn-retry-recovery:click")();
    await new Promise(setImmediate);
    assert.equal(requests.length, 2, label);
    assert.equal(element("recovery-workspace").classList.contains("hidden"), false, label);
    assert.equal(element("rp-brief-recovery-shipment").hidden, false, label);
    assert.equal(loads.length, 3, label);
    assert.equal(loads[2].scenarios.length, 3, label);
    actions.get("btn-download-recovery:click")();
    assert.equal(downloads.length, 1, label);
  }
});

test("without Web Crypto a changed body stays unconfirmed, and a missing helper never skips the check", async () => {
  const altered = sealedReceipt();
  altered.scenarios[0].simulation.after.complete_orders += 1;
  const legacy = boot("?order_id=" + quantityOrder, inboundResponse(altered));
  await new Promise(setImmediate);
  assert.equal(legacy.element("recovery-workspace").classList.contains("hidden"), false);
  assert.equal(legacy.element("rp-brief-recovery-shipment").hidden, true);

  const {matchesDigest, ...withoutHelper} = RecoveryQuantity;
  assert.equal(typeof matchesDigest, "function");
  const closed = boot("?order_id=" + quantityOrder, inboundResponse(sealedReceipt()),
    {crypto: testCrypto, quantity: withoutHelper});
  await new Promise(setImmediate);
  assert.equal(closed.element("recovery-workspace").classList.contains("hidden"), true);
  assert.equal(closed.element("btn-retry-recovery").hidden, false);
  assert.equal(closed.element("btn-download-recovery").disabled, true);

  // Without the helper the scenario binding cannot be shown either, so the load holds even without Web Crypto.
  const absent = boot("?order_id=" + quantityOrder, inboundResponse(sealedReceipt()), {quantity: undefined});
  await new Promise(setImmediate);
  assert.equal(absent.element("recovery-workspace").classList.contains("hidden"), true);
  assert.equal(absent.element("btn-retry-recovery").hidden, false);
  assert.match(absent.element("recovery-error-detail").textContent, /does not match the receipt its scenario allows/);
});

// Written out by hand from rushproof/inbound_recovery.py scenario_proposal for the fixture context:
// deficit 4, quantity 12, ETA 2026-12-18, ship by 2026-12-27, cutoff 2027-01-17.
function receiptProposal(slot, lotSlot, units, arrival, expiry) {
  return {kind: "confirmed_receipt", evidence_ref: "hypothetical:SHIP-1:PO-1:" + slot,
    lot: {id: "hypothetical:" + quantityOrder + ":" + lotSlot, sku: "PART001", quantity: units,
      available_on: arrival, expires_on: expiry}};
}

function sealedEntry(template, id, proposal, status) {
  const entry = structuredClone(template);
  Object.assign(entry, {id, title: id, origin: proposal.kind === "reallocate" ? "snapshot_only" : "hypothetical_receipt"});
  Object.assign(entry.simulation, {proposal, proposal_kind: proposal.kind, status});
  sealSimulation(entry.simulation);
  return entry;
}

function sixScenarioReceipt() {
  const receipt = sealedReceipt();
  const [minimum, full, repair] = receipt.scenarios;
  receipt.scenarios = [
    minimum,
    sealedEntry(minimum, "expiry_boundary", receiptProposal("expiry_boundary", "expiry_boundary", 4, "2026-12-18", "2027-01-17"), "blocked"),
    sealedEntry(minimum, "late_receipt", receiptProposal("late_receipt", "late_receipt", 4, "2026-12-28", "2027-01-18"), "blocked"),
    sealedEntry(minimum, "no_receipt", {kind: "reallocate"}, "blocked"),
    full, repair,
  ];
  return receipt;
}

test("every GET scenario binds to the one proposal the server builds for it, with coverage_repair on the full lot", async () => {
  const receipt = sixScenarioReceipt();
  assert.equal(RecoveryQuantity.bindsScenarios(receipt, receipt.scenarios), true);
  for (const entry of receipt.scenarios) {
    assert.deepEqual(RecoveryQuantity.expectedProposal(receipt, entry.id), entry.simulation.proposal, entry.id);
  }
  assert.equal(RecoveryQuantity.expectedProposal(receipt, "operator_receipt"), null);
  const equal = sealedReceipt();
  equal.native_lead.quantity = equal.deficit_units;
  assert.equal(RecoveryQuantity.expectedProposal(equal, "full_quantity"), null);
  assert.equal(RecoveryQuantity.expectedProposal(equal, "coverage_repair"), null);
  const reordered = structuredClone(receipt);
  reordered.scenarios[0].simulation.proposal = Object.fromEntries(
    Object.entries(reordered.scenarios[0].simulation.proposal).reverse());
  assert.equal(RecoveryQuantity.bindsScenarios(reordered, reordered.scenarios), true);

  const {element, actions, downloads} = boot("?order_id=" + quantityOrder, inboundResponse(receipt), {crypto: testCrypto});
  await new Promise(setImmediate);
  assert.equal(element("recovery-workspace").classList.contains("hidden"), false);
  assert.equal(element("rp-brief-recovery-shipment").hidden, false);
  actions.get("btn-download-recovery:click")();
  assert.equal(downloads.length, 1);
});

test("an intact simulation from another scenario or test cannot fill a slot, with or without Web Crypto", async () => {
  const swaps = [
    // Order 24 pilot: expiry_boundary took minimum_receipt's place with the same units and another expiry.
    ["boundary_as_minimum", p => {
      p.scenarios[0] = sealedEntry(p.scenarios[0], "expiry_boundary",
        receiptProposal("expiry_boundary", "expiry_boundary", 4, "2026-12-18", "2027-01-17"), "blocked");
      p.scenarios[0].id = "minimum_receipt";
    }],
    // Order 26 pilot: another test's intact receipt (all announced units) replaced the alternative.
    ["operator_as_repair", p => {
      p.scenarios[2] = sealedEntry(p.scenarios[2], "coverage_repair",
        receiptProposal("operator_receipt", "operator_receipt", 12, "2026-12-18", "2027-01-18"), "recoverable");
    }],
    ["repair_as_full", p => { p.scenarios[1].simulation = structuredClone(p.scenarios[2].simulation); }],
    ["minimum_full_swap", p => {
      [p.scenarios[0].simulation, p.scenarios[1].simulation] = [p.scenarios[1].simulation, p.scenarios[0].simulation];
    }],
    ["duplicate_id", p => { p.scenarios.push(structuredClone(p.scenarios[0])); }],
    ["late_relabeled", p => {
      const late = structuredClone(p.scenarios[0]);
      Object.assign(late, {id: "late_receipt", title: "late_receipt"});
      p.scenarios.push(late);
    }],
    ["origin_flip", p => { p.scenarios[0].origin = "snapshot_only"; }],
  ];
  for (const withCrypto of [true, false]) {
    for (const [label, swap] of swaps) {
      const name = label + (withCrypto ? " with crypto" : " without crypto");
      const swapped = sealedReceipt();
      swap(swapped);
      swapped.editable_receipt_available = true;
      for (const {simulation} of swapped.scenarios) {
        const {simulation_sha256, ...body} = simulation;
        assert.equal(await RecoveryQuantity.matchesDigest(body, simulation_sha256, testCrypto), true, name + " keeps intact hashes");
      }
      const valid = sealedReceipt();
      valid.editable_receipt_available = true;
      const responses = [swapped, valid];
      const loads = [];
      const {element, actions, downloads, requests} = boot("?order_id=" + quantityOrder,
        () => inboundResponse(responses.shift()),
        {crypto: withCrypto ? testCrypto : undefined, editable: {load: data => loads.push(data)}});
      await new Promise(setImmediate);

      assert.equal(element("recovery-workspace").classList.contains("hidden"), true, name);
      assert.equal(element("quantity-comparison").hidden, true, name);
      assert.equal(element("rp-brief-recovery-shipment").hidden, true, name);
      assert.deepEqual(loads, [null], name);
      assert.match(element("recovery-error-detail").textContent, /does not match the receipt its scenario allows/, name);
      actions.get("btn-download-recovery:click")();
      actions.get("download-coverage-repair:click")();
      assert.equal(downloads.length, 0, name);
      assert.equal(element("btn-retry-recovery").hidden, false, name);
      assert.equal(element("btn-reload-recovery").getAttribute("aria-disabled"), null, name);

      actions.get("btn-retry-recovery:click")();
      await new Promise(setImmediate);
      assert.equal(requests.length, 2, name);
      assert.equal(element("recovery-workspace").classList.contains("hidden"), false, name);
      assert.equal(element("rp-brief-recovery-shipment").hidden, !withCrypto, name);
      assert.equal(loads.length, 3, name);
      actions.get("btn-download-recovery:click")();
      assert.equal(downloads.length, 1, name);
    }
  }
});

// IS50-PROMESSAS-2153: distinguish the original strict coverage_repair simulation (121 of 126 FEFO
// kept) from the paired-promises plan (123 of 126) via verified Web Crypto digest + data-original-kept.
function strictOriginalDeck() {
  const strict = JSON.parse(require("node:fs").readFileSync(path.join(__dirname, "../judge-demo/receipts/strict.json"), "utf8"));
  const sim = structuredClone(strict.simulation);
  const [, shipId, poId] = sim.proposal.evidence_ref.split(":");
  const lot = sim.proposal.lot;
  const deck = sealedReceipt();
  deck.order_id = strict.case_id;
  deck.snapshot_sha256 = strict.snapshot_sha256;
  deck.as_of = "2026-12-11";
  deck.ship_by = "2026-12-22";
  deck.sku = lot.sku;
  deck.deficit_units = 1;
  deck.expiry_cutoff_exclusive = "2027-01-12";
  deck.native_lead = {
    eta: lot.available_on,
    purchase_order_id: poId,
    quantity: lot.quantity,
    shelf_life_verified: false,
    shipment_id: shipId,
    supplier_id: "SUP-0001",
    supplier_name: "Northwind Foods",
  };
  for (const [idx, kind, qty] of [[0, "minimum_receipt", 1], [1, "full_quantity", lot.quantity]]) {
    const s = deck.scenarios[idx].simulation;
    s.order_id = deck.order_id;
    s.snapshot_sha256 = deck.snapshot_sha256;
    s.reference_plan_sha256 = sim.reference_plan_sha256;
    s.before = structuredClone(sim.before);
    s.same_input_fefo = structuredClone(sim.same_input_fefo);
    s.protected_order_ids = structuredClone(sim.protected_order_ids);
    if (idx === 1) s.after = structuredClone(sim.before);
    else {
      s.after = {complete_orders: 97, remaining_at_risk: 116438, target_complete: true};
      s.same_input_fefo = {complete_orders: 97, remaining_at_risk: 116444, target_complete: false};
    }
    s.proposal.evidence_ref = `hypothetical:${shipId}:${poId}:${kind}`;
    s.proposal.lot = {
      available_on: lot.available_on,
      expires_on: lot.expires_on,
      id: `hypothetical:${deck.order_id}:${kind}`,
      quantity: qty,
      sku: lot.sku,
    };
    sealSimulation(s);
  }
  deck.scenarios[2] = {
    id: "coverage_repair",
    title: "coverage_repair",
    origin: "hypothetical_receipt",
    simulation: sim,
  };
  const {as_of, deficit_units, expiry_cutoff_exclusive, order_id, ship_by, sku, snapshot_sha256} = deck;
  const native_lead = Object.fromEntries(Object.entries(deck.native_lead).sort());
  const facts = {as_of, deficit_units, expiry_cutoff_exclusive, native_lead, order_id, ship_by, sku, snapshot_sha256};
  deck.evidence_sha256 = require("node:crypto").createHash("sha256").update(JSON.stringify(facts)).digest("hex");
  return deck;
}

test("IS50-PROMESSAS-2153: verified original strict coverage_repair exposes data-original-kept=121 and names 121 of 126 without 123", async () => {
  const deck = strictOriginalDeck();
  const {element} = boot("?order_id=" + deck.order_id, inboundResponse(deck), {crypto: testCrypto});
  await new Promise(setImmediate);

  assert.equal(element("recovery-workspace").classList.contains("hidden"), false, "workspace renders verified strict deck");
  const alt = element("quantity-alternative");
  assert.equal(alt.getAttribute("data-plan-orders"), "131");
  assert.equal(alt.getAttribute("data-fefo-orders"), "126");
  assert.equal(alt.getAttribute("data-original-kept"), "121", "verified original strict simulation must expose data-original-kept=121");
  const summary = element("quantity-alternative-summary").textContent;
  assert.match(summary, /original/i, "summary must identify the original simulation");
  assert.match(summary, /121.*126|121 of 126/, "summary must state 121 of 126 FEFO orders kept");
  assert.doesNotMatch(summary, /\b123\b/, "operator flow must never display 123 from paired-promises");
});

test("IS50-PROMESSAS-2153 negative: without Web Crypto or on another 131-vs-126 plan, data-original-kept stays absent", async () => {
  // 1) Same strict deck without Web Crypto: cannot verify digest -> no data-original-kept
  const deckNoCrypto = strictOriginalDeck();
  const noCrypto = boot("?order_id=" + deckNoCrypto.order_id, inboundResponse(deckNoCrypto), {crypto: undefined});
  await new Promise(setImmediate);
  assert.equal(noCrypto.element("quantity-alternative").getAttribute("data-original-kept"), null, "unverified without Web Crypto");
  assert.doesNotMatch(noCrypto.element("quantity-alternative-summary").textContent, /\b121\b|\b123\b/);

  // 2) Different verified simulation with the same 131 vs 126 totals -> must NOT carry data-original-kept
  const other = sealedReceipt();
  for (const idx of [1, 2]) {
    other.scenarios[idx].simulation.same_input_fefo.complete_orders = 126;
  }
  const repair = other.scenarios[2].simulation;
  repair.after.complete_orders = 131;
  repair.coverage_change_vs_same_input_fefo = 5;
  for (const idx of [1, 2]) sealSimulation(other.scenarios[idx].simulation);
  const diff = boot("?order_id=" + quantityOrder, inboundResponse(other), {crypto: testCrypto});
  await new Promise(setImmediate);
  assert.equal(diff.element("quantity-alternative").getAttribute("data-plan-orders"), "131");
  assert.equal(diff.element("quantity-alternative").getAttribute("data-fefo-orders"), "126");
  assert.equal(diff.element("quantity-alternative").getAttribute("data-original-kept"), null, "different 131-vs-126 plan must not claim original-kept");
  assert.doesNotMatch(diff.element("quantity-alternative-summary").textContent, /\b121\b|\b123\b/);
});

// IS50-QUANTIDADES-1155: name both verified simulated quantities in the single-sentence summary
// when both fit or both retain the plan (without alternative), while preserving safe fallback and 4 locales.
function equalOutcomeDeck(minQty, fullQty, outcome) {
  const deck = sealedReceipt();
  deck.deficit_units = minQty;
  deck.native_lead.quantity = fullQty;
  const template = outcome === "recoverable" ? deck.scenarios[0] : deck.scenarios[1];
  const lot0 = template.simulation.proposal.lot;
  deck.scenarios = [
    sealedEntry(template, "minimum_receipt",
      receiptProposal("minimum_receipt", "minimum_receipt", minQty, lot0.available_on, lot0.expires_on), outcome),
    sealedEntry(template, "full_quantity",
      receiptProposal("full_quantity", "full_quantity", fullQty, lot0.available_on, lot0.expires_on), outcome),
  ];
  const {as_of, deficit_units, expiry_cutoff_exclusive, order_id, ship_by, sku, snapshot_sha256} = deck;
  const native_lead = Object.fromEntries(Object.entries(deck.native_lead).sort());
  const facts = {as_of, deficit_units, expiry_cutoff_exclusive, native_lead, order_id, ship_by, sku, snapshot_sha256};
  deck.evidence_sha256 = require("node:crypto").createHash("sha256").update(JSON.stringify(facts)).digest("hex");
  return deck;
}

test("IS50-QUANTIDADES-1155: verified same-outcome comparison names both quantities (3 and 260) and falls back safely without Web Crypto", async () => {
  const bothFit = equalOutcomeDeck(3, 260, "recoverable");
  const fitVerified = boot("?order_id=" + bothFit.order_id, inboundResponse(bothFit), {crypto: testCrypto});
  await new Promise(setImmediate);
  assert.equal(fitVerified.element("quantity-alternative").hidden, true);
  assert.equal(fitVerified.element("quantity-description").textContent,
    "Keep the basket on hold. The basket fits in simulation with either 3 or 260 units.");
  assert.doesNotMatch(fitVerified.element("quantity-description").textContent, /263|received|dispatch|\u2014/i);

  const fitUnverified = boot("?order_id=" + bothFit.order_id, inboundResponse(bothFit), {crypto: undefined});
  await new Promise(setImmediate);
  assert.equal(fitUnverified.element("quantity-description").textContent,
    "Keep the basket on hold. The basket fits with both simulated quantities.");

  const bothBlocked = equalOutcomeDeck(3, 260, "blocked");
  const blockedVerified = boot("?order_id=" + bothBlocked.order_id, inboundResponse(bothBlocked), {crypto: testCrypto});
  await new Promise(setImmediate);
  assert.equal(blockedVerified.element("quantity-alternative").hidden, true);
  assert.equal(blockedVerified.element("quantity-description").textContent,
    "Keep the basket on hold. Both simulated quantities (3 or 260 units) keep the existing plan.");

  const blockedUnverified = boot("?order_id=" + bothBlocked.order_id, inboundResponse(bothBlocked), {crypto: undefined});
  await new Promise(setImmediate);
  assert.equal(blockedUnverified.element("quantity-description").textContent,
    "Keep the basket on hold. Both simulated quantities keep the existing plan.");
});

test("IS50-QUANTIDADES-1155: new same-outcome summary strings are translated in all 4 languages without em dashes", () => {
  const msgCtx = { globalThis: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../operator/messages.js"), "utf8"), msgCtx);
  const dict = msgCtx.globalThis.HolidayRushMessages;
  for (const key of [
    "The basket fits in simulation with either {minimum} or {full} units.",
    "Both simulated quantities ({minimum} or {full} units) keep the existing plan.",
  ]) {
    assert.doesNotMatch(key, /\u2014/);
    const entry = dict[key];
    assert.ok(Array.isArray(entry) && entry.length === 3, key);
    for (const translated of entry) {
      assert.equal(typeof translated, "string");
      assert.ok(translated.includes("{minimum}") && translated.includes("{full}"), translated);
      assert.doesNotMatch(translated, /\u2014/, translated);
    }
  }
});
