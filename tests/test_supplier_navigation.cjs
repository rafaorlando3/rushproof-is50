"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const repoRoot = process.env.IS50_REPO_ROOT || path.resolve(__dirname, "..");
const supplierScript = fs.readFileSync(path.join(repoRoot, "operator/suppliers.js"), "utf8");
const messagesScript = fs.readFileSync(path.join(repoRoot, "operator/messages.js"), "utf8");

function makeVerifiedPayload(orderId, { simulationAvailable = true } = {}) {
  return {
    as_of: "2026-12-11",
    simulation_available: simulationAvailable,
    case: {
      order_id: orderId,
      sku: "PART001",
      warehouse: "WH01",
      ship_by: "2026-12-12",
      release_allowed: false,
      required_units: 10,
    },
    shipments: [
      {
        shipment_id: "SHP-1",
        purchase_order_id: "PO-1",
        supplier_id: "SUP-1",
        supplier_name: "Northwind",
        eta: "2026-12-12",
        quantity: 20,
        shelf_life_verified: false,
      },
    ],
    simulation_lead: {
      shipment_id: "SHP-1",
      purchase_order_id: "PO-1",
      supplier_id: "SUP-1",
    },
    performance: {
      suppliers: [],
    },
  };
}

function boot(search, fetchResponse, hash = "", clocks = {}) {
  const elements = new Map();
  const requests = [];
  const actions = new Map();
  let created = 0;
  function element(id) {
    if (!elements.has(id)) {
      const attributes = new Map();
      elements.set(id, {
        dataset: {},
        hidden: true,
        textContent: "",
        children: [],
        get firstChild() { return this.children[0] || null; },
        appendChild(c) { this.children.push(c); return c; },
        append(...children) { this.children.push(...children); },
        removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
        classList: { add() {}, remove() {}, contains() { return false; } },
        scrollIntoView() {},
        click() { actions.get(id + ":click")(); },
        getAttribute: (name) => attributes.get(name) ?? null,
        setAttribute: (name, value) => attributes.set(name, String(value)),
        removeAttribute: (name) => attributes.delete(name),
        addEventListener(type, handler) { actions.set(id + ":" + type, handler); },
      });
    }
    return elements.get(id);
  }

  vm.runInNewContext(supplierScript, {
    URLSearchParams,
    AbortController: clocks.AbortController ?? AbortController,
    setTimeout: clocks.setTimeout ?? (() => 1),
    clearTimeout: clocks.clearTimeout ?? (() => {}),
    window: { location: { search, hash } },
    document: {
      getElementById: element,
      createElement: () => element("__tmp__" + created++),
      addEventListener() {},
    },
    fetch: (url, options) => {
      const back = element("supplier-back-link");
      requests.push({
        url,
        back: back.href,
        backText: back.textContent,
        backHidden: back.hidden,
      });
      return typeof fetchResponse === "function" ? fetchResponse(options) : fetchResponse;
    },
  });
  return { element, requests, actions };
}

test("supplier view exposes the same order before and after a failed lookup", async () => {
  let sendResponse;
  const response = new Promise((resolve) => { sendResponse = resolve; });
  const { element, requests } = boot("?order_id=order%2F1", response);
  assert.deepEqual(requests, [{
    url: "/api/supplier-coverage?order_id=order%2F1",
    back: "/?case=order%2F1",
    backText: "Back to this order",
    backHidden: false,
  }]);
  assert.equal(element("supplier-cta-row").hidden, true);
  sendResponse({ ok: false, status: 503, text: async () => "" });
  await new Promise(setImmediate);
  assert.equal(element("supplier-back-link").href, "/?case=order%2F1");
  assert.equal(element("btn-reload-suppliers").getAttribute("aria-disabled"), null);
  assert.equal(element("supplier-cta-row").hidden, true);
});

test("supplier overview keeps its example shortcut", () => {
  const { requests } = boot("", new Promise(() => {}));
  assert.deepEqual(requests, [{
    url: "/api/supplier-coverage",
    back: "/?case=allocated",
    backText: "Back to the allocation case",
    backHidden: false,
  }]);
});

test("an ambiguous, empty or padded order link shows the queue exit without fetching", () => {
  for (const query of [
    "?order_id=a&order_id=b",
    "?order_id=",
    "?order_id=%20",
    "?order_id=%20a",
    "?order_id=a%20",
    "?order_id=a&order_id=b&from=receiving",
    "?order_id=&from=receiving",
  ]) {
    const { element, requests } = boot(query);
    assert.deepEqual(requests, [], query);
    assert.equal(element("supplier-back-link").hidden, true, query);
    assert.equal(element("btn-reload-suppliers").hidden, true, query);
    assert.equal(element("btn-reload-suppliers").getAttribute("aria-disabled"), null, query);
    assert.match(element("suppliers-banner").textContent, /Open the order from the queue/, query);
  }
});

test("guided receiving entry keeps Back to step 2 on load/503 and targets guided-recovery only after verification", async () => {
  const msgCtx = { globalThis: {} };
  vm.runInNewContext(messagesScript, msgCtx);
  const entry = msgCtx.globalThis.HolidayRushMessages["Back to step 2 · Incoming stock"];
  assert.ok(Array.isArray(entry) && entry.length === 3 && entry.every((s) => typeof s === "string" && s.trim()));

  let sendFail;
  const failPromise = new Promise((resolve) => { sendFail = resolve; });
  const failRun = boot("?order_id=order%2F1&from=receiving", failPromise, "#suppliers-main");
  assert.deepEqual(failRun.requests, [{
    url: "/api/supplier-coverage?order_id=order%2F1",
    back: "/?case=order%2F1#guided-receiving",
    backText: "Back to step 2 · Incoming stock",
    backHidden: false,
  }]);
  assert.equal(failRun.element("supplier-cta-row").hidden, true);
  sendFail({ ok: false, status: 503, text: async () => "" });
  await new Promise(setImmediate);
  assert.equal(failRun.element("supplier-back-link").href, "/?case=order%2F1#guided-receiving");
  assert.equal(failRun.element("supplier-back-link").textContent, "Back to step 2 · Incoming stock");
  assert.equal(failRun.element("supplier-cta-row").hidden, true);
  assert.equal(failRun.element("supplier-recovery-link").getAttribute("href"), null);

  const okPayload = makeVerifiedPayload("order/1");
  const okRun = boot(
    "?order_id=order%2F1&from=receiving",
    Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(okPayload) }),
    "#suppliers-main"
  );
  await new Promise(setImmediate);
  assert.equal(okRun.element("supplier-back-link").href, "/?case=order%2F1#guided-receiving");
  assert.equal(okRun.element("supplier-cta-row").hidden, false);
  assert.equal(
    okRun.element("supplier-recovery-link").href,
    "/recovery.html?order_id=order%2F1&from=receiving#guided-recovery"
  );
});

test("duplicate, non-receiving, or orderless from parameters are ignored and preserve legacy destinations and focus hash", async () => {
  const noOrder = boot(
    "?from=receiving",
    Promise.resolve({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(makeVerifiedPayload("allocated-1")),
    }),
    "#suppliers-main"
  );
  await new Promise(setImmediate);
  assert.equal(noOrder.element("supplier-back-link").href, "/?case=allocated");
  assert.equal(noOrder.element("supplier-back-link").textContent, "Back to the allocation case");
  assert.equal(noOrder.element("supplier-recovery-link").href, "/recovery.html?order_id=allocated-1");

  for (const query of [
    "?order_id=ord-1&from=receiving&from=receiving",
    "?order_id=ord-1&from=receiving&from=other",
    "?order_id=ord-1&from=triage",
    "?order_id=ord-1&from=RECEIVING",
    "?order_id=ord-1&from=%20receiving",
    "?order_id=ord-1&from=",
    "?order_id=ord-1",
  ]) {
    const run = boot(
      query,
      Promise.resolve({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(makeVerifiedPayload("ord-1")),
      }),
      "#suppliers-main"
    );
    await new Promise(setImmediate);
    assert.equal(run.element("supplier-back-link").href, "/?case=ord-1", query);
    assert.equal(run.element("supplier-back-link").textContent, "Back to this order", query);
    assert.equal(run.element("supplier-recovery-link").href, "/recovery.html?order_id=ord-1#recovery-main", query);
  }
});

test("a stalled coverage body times out while preserving the guided exit and allowing retry", async () => {
  let abort;
  let deliverOldBody;
  let signal;
  const lateBody = new Promise((resolve) => { deliverOldBody = resolve; });
  const ready = JSON.stringify(makeVerifiedPayload("order/1"));
  let calls = 0;
  let clears = 0;
  const { element, requests, actions } = boot("?order_id=order%2F1&from=receiving", (options) => {
    calls += 1;
    if (calls === 1) signal = options.signal;
    return Promise.resolve({ok: true, text: () => calls === 1 ? lateBody : Promise.resolve(ready)});
  }, "#suppliers-main", {
    setTimeout(callback, duration) {
      assert.equal(duration, 10000);
      abort = callback;
      return 1;
    },
    clearTimeout(id) { assert.equal(id, 1); clears += 1; },
  });
  await new Promise(setImmediate);
  abort();
  assert.equal(signal.aborted, true);
  deliverOldBody(ready);
  await new Promise(setImmediate);
  assert.equal(element("supplier-cta-row").hidden, true);
  assert.equal(element("supplier-back-link").href, "/?case=order%2F1#guided-receiving");
  assert.equal(element("btn-reload-suppliers").getAttribute("aria-disabled"), null);
  assert.match(element("suppliers-banner").textContent, /Choose Reload data to try again/);
  actions.get("btn-reload-suppliers:click")();
  actions.get("btn-reload-suppliers:click")();
  await new Promise(setImmediate);
  assert.equal(clears, 2);
  assert.deepEqual(requests.map(({url}) => url), Array(2).fill("/api/supplier-coverage?order_id=order%2F1"));
  assert.equal(element("supplier-recovery-link").href,
    "/recovery.html?order_id=order%2F1&from=receiving#guided-recovery");
});

test("shipments are ranked by who to confirm first and record IDs are shortened", async () => {
  const payload = makeVerifiedPayload("50e1fd5c-cc22-4c90-be89-cb95d2ae6820");
  payload.case.required_units = 100;
  payload.as_of = "2026-12-09"; // Keep all three ETAs inside the snapshot window.
  payload.shipments = [
    { shipment_id: "a91f55ee-0000-4000-8000-000000000001", purchase_order_id: "PO-1", supplier_id: "SUP-A",
      supplier_name: "Early but less punctual", eta: "2026-12-10", quantity: 117, shelf_life_verified: false },
    { shipment_id: "313fe7b5-0000-4000-8000-000000000002", purchase_order_id: "PO-2", supplier_id: "SUP-B",
      supplier_name: "More punctual", eta: "2026-12-11", quantity: 160, shelf_life_verified: false },
    { shipment_id: "b4983ee8-0000-4000-8000-000000000003", purchase_order_id: "PO-3", supplier_id: "SUP-B",
      supplier_name: "Too few units", eta: "2026-12-09", quantity: 40, shelf_life_verified: false },
  ];
  payload.simulation_lead = { shipment_id: payload.shipments[0].shipment_id, purchase_order_id: "PO-1", supplier_id: "SUP-A" };
  payload.performance.suppliers = [
    { supplier_id: "SUP-A", eligible: 100, on_time: 50 },
    { supplier_id: "SUP-B", eligible: 100, on_time: 70 },
  ];
  const run = boot("?order_id=50e1fd5c-cc22-4c90-be89-cb95d2ae6820",
    Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify(payload) }));
  await new Promise(setImmediate);
  const texts = (node) => [node.textContent, ...node.children.flatMap(texts)];
  const rows = run.element("shipments-body").children;
  assert.equal(rows.length, 3);
  assert.match(run.element("supplier-confirm-plan").textContent, /More punctual.*313fe7b5/);
  assert.equal(run.element("supplier-recovery-link").textContent, "Simulate Early but less punctual · a91f55ee");
  assert.match(run.element("supplier-simulate-plan").textContent, /earliest eligible ETA/i);
  assert.doesNotMatch(run.element("supplier-simulate-plan").textContent, /a91f55ee/);
  assert.equal(run.element("supplier-plan").hidden, false);
  const names = rows.map((row) => texts(row).find((value) => /punctual|units/.test(value)));
  assert.deepEqual(names, ["More punctual", "Early but less punctual", "Too few units"]);
  assert.ok(texts(rows[0]).includes("313fe7b5"));
  assert.ok(texts(rows[1]).includes("Used in simulation · earliest eligible ETA"));
  assert.ok(texts(rows[2]).includes("Does not meet this basket's requirements"));
  assert.equal(run.element("case-order-id").textContent, "50e1fd5c");
  assert.equal(run.element("case-order-id").getAttribute("title"), "50e1fd5c-cc22-4c90-be89-cb95d2ae6820");
  const all = rows.flatMap(texts).join(" ");
  assert.doesNotMatch(all, /release|0000-4000/i);
});

test("supplier action names a shared target once and hides unverified plans", async () => {
  const verify = async (change) => {
    const payload = makeVerifiedPayload("order-1");
    change(payload);
    const { element } = boot("?order_id=order-1", Promise.resolve({
      ok: true, status: 200, text: async () => JSON.stringify(payload),
    }));
    await new Promise(setImmediate);
    return element;
  };
  const valid = await verify(() => {});
  assert.equal(valid("supplier-plan").hidden, false);
  assert.match(valid("supplier-confirm-plan").textContent, /same shipment.*earliest eligible ETA/i);
  assert.equal(valid("supplier-recovery-link").textContent, "Simulate Northwind · SHP-1");
  assert.doesNotMatch(valid("supplier-confirm-plan").textContent, /SHP-1/);
  assert.equal(valid("supplier-simulate-plan").hidden, true);
  assert.equal(valid("supplier-cta-row").hidden, false);
  for (const change of [
    p => { p.shipments[0].eta = "2026-12-10"; },
    p => { p.shipments[0].quantity = 9; },
    p => { p.simulation_lead.quantity = 21; },
    p => { p.simulation_lead.supplier_id = "SUP-2"; },
    p => { p.shipments.length = 0; },
    p => { p.shipments.push({ ...p.shipments[0] }); },
    p => { p.shipments.push({ ...p.shipments[0], shipment_id: "SHP-2", eta: p.as_of }); },
  ]) {
    const el = await verify(change);
    assert.equal(el("supplier-plan").hidden, true, String(change));
    assert.doesNotMatch(el("supplier-recovery-link").textContent, /Northwind|SHP-/);
    assert.equal(el("supplier-cta-row").hidden, true, String(change));
    const texts = node => [node.textContent, ...node.children.flatMap(texts)];
    assert.doesNotMatch(texts(el("shipments-body")).join(" "), /Used in simulation/);
  }
});

// IS50-ORIENTACAO-2139: 409 supplier_history_unverified contract on suppliers.html (suppliers.js).
const UNVERIFIED_HISTORY_COPY =
  "Supplier history could not be verified. Keep this basket on hold and ask the planner to check delivery records.";

test("IS50-ORIENTACAO-2139: 409 supplier_history_unverified shows exact hold guidance, preserves navigation, and recovers cleanly on reload", async () => {
  let calls = 0;
  const { element, actions } = boot("?order_id=ord-1&from=receiving", () => {
    calls += 1;
    if (calls === 1) {
      const body = JSON.stringify({ status: "supplier_history_unverified" });
      return Promise.resolve({ ok: false, status: 409, text: async () => body, json: async () => JSON.parse(body) });
    }
    const okBody = JSON.stringify(makeVerifiedPayload("ord-1"));
    return Promise.resolve({ ok: true, status: 200, text: async () => okBody, json: async () => JSON.parse(okBody) });
  }, "#suppliers-main");

  await new Promise(setImmediate);
  assert.equal(element("suppliers-banner").textContent, UNVERIFIED_HISTORY_COPY);
  assert.equal(element("supplier-plan").hidden, true);
  assert.equal(element("supplier-cta-row").hidden, true);
  assert.equal(element("supplier-back-link").href, "/?case=ord-1#guided-receiving");
  assert.equal(element("btn-reload-suppliers").getAttribute("aria-disabled"), null);

  // Reload with a valid response recovers cleanly without stale 409 guidance.
  actions.get("btn-reload-suppliers:click")();
  await new Promise(setImmediate);
  assert.equal(calls, 2);
  assert.notEqual(element("suppliers-banner").textContent, UNVERIFIED_HISTORY_COPY);
  assert.equal(element("supplier-plan").hidden, false);
  assert.equal(element("supplier-cta-row").hidden, false);
});

test("IS50-ORIENTACAO-2139: non-matching 409, non-JSON 409, or 503 with same status keeps generic failure and never echoes raw text", async () => {
  const cases = [
    ["409 other status", 409, JSON.stringify({ status: "different_conflict", detail: "LEAK_ME_NOT" })],
    ["409 ambiguous body", 409, JSON.stringify({status: "supplier_history_unverified", detail: "untrusted"})],
    ["409 invalid json", 409, "NOT_JSON_LEAK"],
    ["503 same status", 503, JSON.stringify({ status: "supplier_history_unverified" })],
  ];
  for (const [label, status, body] of cases) {
    const { element } = boot("?order_id=ord-1", () => Promise.resolve({
      ok: false,
      status,
      text: async () => body,
      json: async () => JSON.parse(body),
    }));
    await new Promise(setImmediate);
    const banner = element("suppliers-banner").textContent;
    assert.notEqual(banner, UNVERIFIED_HISTORY_COPY, `${label}: must keep generic failure`);
    assert.doesNotMatch(banner, /LEAK_ME_NOT|NOT_JSON_LEAK/, `${label}: must not echo raw text`);
    assert.equal(element("supplier-plan").hidden, true, label);
    assert.equal(element("supplier-cta-row").hidden, true, label);
  }
});

test("only an unambiguous in-window shipment on a held basket can expose the forecast", async () => {
  const id = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820";
  for (const mutate of [
    null,
    (row) => { delete row.status; },
    (row) => { row.status = "Delivered"; },
    (row) => { row.quantity = 0; },
    (row) => { row.shelf_life_verified = true; },
    (row) => { row.eta = "2026-12-13"; },
    (row) => { row.eta = "2026-12-10"; },
    (row) => { row.sku = "PART012"; },
    (row, data) => { data.case.release_allowed = true; },
    (row, data) => { data.shipments.push({ ...row }); },
  ]) {
    const data = makeVerifiedPayload(id);
    const row = data.shipments[0];
    row.status = "Shipped";
    if (mutate) mutate(row, data);
    const run = boot("?order_id=" + id, Promise.resolve({
      ok: true, status: 200, text: async () => JSON.stringify(data),
    }));
    await new Promise(setImmediate);
    const flatten = node => [node, ...node.children.flatMap(flatten)];
    const all = flatten(run.element("shipments-body"));
    const buttons = all.filter(node => node.className?.includes("rp-forecast-toggle"));
    assert.equal(buttons.length, mutate ? 0 : 1);
    if (mutate) continue;
    const [button] = buttons;
    assert.equal(button.type, "button");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.ok(button.getAttribute("aria-label").includes(button.textContent));
    assert.ok(button.getAttribute("aria-label").includes(row.supplier_name));
    assert.ok(all.find(node => node.id === button.getAttribute("aria-controls")).hidden);
  }
});

test("supplier history times out during JSON, retries once and ignores an obsolete result", async () => {
  const payload = makeVerifiedPayload("basket");
  const supplier = id => ({ supplier_id: id, supplier_name: id, eligible: 4, on_time: 4, late: 0 });
  payload.performance = { as_of: payload.as_of, suppliers: [supplier("Alpha"), supplier("Beta")] };
  const tick = () => new Promise(setImmediate);
  const timers = new Map();
  const requests = [];
  const {element} = boot("?order_id=basket", ({signal}) => {
    if (!requests.length) {
      requests.push("coverage");
      return {ok: true, text: async () => JSON.stringify(payload)};
    }
    const row = {signal};
    requests.push(row);
    if (requests.length === 3) return {ok: false, status: 503};
    return {ok: true, json: () => new Promise((resolve, reject) => {
      row.finish = id => resolve({status: "ready", supplier_id: id, as_of: payload.as_of,
        counts: {eligible: 4, on_time: 4, late: 0}, shipments: []});
      // Simulate the browser aborting a pending body. Alpha's later stale result deliberately ignores abort.
      if (requests.length === 2) signal.addEventListener("abort", () => reject(signal.reason));
    })};
  }, "", {
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  await tick();
  const [alpha, beta] = element("suppliers-perf-body").children.map(row => row.children[0].children[0]);
  const status = () => element("delivery-evidence-status").textContent;
  const open = async button => { button.click(); await tick(); };
  await open(alpha);
  assert.deepEqual([...timers.values()], [10000]);
  timers.keys().next().value();
  await tick();
  assert.match(status(), /Select the supplier to retry/);
  assert.equal(timers.size, 0);
  await open(alpha);
  assert.equal(requests.length, 3);
  assert.match(status(), /Select the supplier to retry/);
  await open(alpha);
  await open(beta);
  assert(requests[3].signal.aborted);
  requests[4].finish("Beta");
  await tick();
  assert.match(status(), /No late deliveries.*Beta/);
  requests[3].finish("Alpha");
  await tick();
  assert.match(status(), /No late deliveries.*Beta/);
  assert.equal(timers.size, 0);
});

test("supplier history handles a deadline during JSON without relying on throwIfAborted", async () => {
  const payload = makeVerifiedPayload("basket");
  payload.performance = {as_of: payload.as_of, suppliers: [
    {supplier_id: "A", supplier_name: "Acme", eligible: 3, on_time: 3, late: 0},
  ]};
  class LegacyController extends AbortController {
    constructor() {
      super();
      Object.defineProperty(this.signal, "throwIfAborted", {value: undefined});
    }
  }
  const tick = () => new Promise(setImmediate);
  const valid = {status: "ready", supplier_id: "A", as_of: payload.as_of,
    counts: {eligible: 3, on_time: 3, late: 0}, shipments: []};
  let calls = 0;
  let deadline;
  const {element} = boot("?order_id=basket", () => {
    calls++;
    if (calls === 1) return {ok: true, text: async () => JSON.stringify(payload)};
    return {ok: true, json: async () => {
      if (calls === 2) deadline();
      return valid;
    }};
  }, "", {
    AbortController: LegacyController,
    setTimeout(fn) { deadline = fn; return fn; },
    clearTimeout() { deadline = null; },
  });
  await tick();
  const button = element("suppliers-perf-body").children[0]?.children[0].children[0];
  assert.ok(button, "coverage should load without throwIfAborted");
  button.click();
  await tick();
  assert.match(element("delivery-evidence-status").textContent, /Select the supplier to retry/);
  assert.equal(deadline, null);
  button.click();
  await tick();
  assert.equal(calls, 3);
  assert.match(element("delivery-evidence-status").textContent, /No late deliveries.*Acme/);
  assert.equal(deadline, null);
});

test("late delivery references are keyboard disclosures and keep IDs, UTC days and delay aligned", async () => {
  const payload = makeVerifiedPayload("basket");
  const counts = {eligible: 3, on_time: 2, late: 1};
  payload.performance = {as_of: payload.as_of, suppliers: [
    {supplier_id: "A", supplier_name: "Acme", ...counts},
  ]};
  const shipment = {shipment_id: "12345678-1234-1234-1234-123456789abc",
    purchase_order_ids: ["98765432-0000-1111-1111-222222222222", "98765432-0000-2222-2222-333333333333"],
    committed_on: "2026-11-30", delivered_on: "2026-12-02", days_late: 2};
  let calls = 0;
  const {element} = boot("?order_id=basket", async () => ++calls === 1
    ? {ok: true, text: async () => JSON.stringify(payload)}
    : {ok: true, json: async () => ({status: "ready", supplier_id: "A", as_of: payload.as_of,
      counts, shipments: [shipment]})});
  await new Promise(setImmediate);
  element("suppliers-perf-body").children[0].children[0].children[0].click();
  await new Promise(setImmediate);
  const body = element("delivery-evidence-body");
  assert.equal(body.children.length, 1);
  const cells = body.children[0].children;
  assert.equal(cells.length, 5);
  for (const [index, value] of [shipment.shipment_id, shipment.purchase_order_ids.join(", ")].entries()) {
    assert.equal(cells[index].getAttribute("title"), value);
    const disclosure = cells[index].children.find(e => e.className === "rp-late-id");
    assert.ok(disclosure, "full value available without hover");
    assert.equal(disclosure.children[1].textContent, value);
  }
  assert.equal(cells[2].children.at(-1).dateTime, shipment.committed_on);
  assert.equal(cells[3].children.at(-1).dateTime, shipment.delivered_on);
  assert.equal(Number(cells[4].textContent), 2);
  assert.equal(calls, 2);
});

test("supplier comparisons bind localized metric labels to the right supplier, including zero eligible", async () => {
  const payload = makeVerifiedPayload("basket");
  payload.performance = {as_of: payload.as_of, suppliers: [
    {supplier_id: "X", supplier_name: "Same", eligible: 3, on_time: 2, late: 1},
    {supplier_id: "Y", supplier_name: "Same", eligible: 0, on_time: 0, late: 0},
  ]};
  const run = boot("?order_id=basket", Promise.resolve({ok: true, text: async () => JSON.stringify(payload)}));
  await new Promise(setImmediate);
  const rows = run.element("suppliers-perf-body").children;
  assert.equal(rows.length, 2);
  for (const [i, row] of rows.entries()) {
    const cells = row.children;
    assert.equal(cells.length, 6);
    assert.equal(cells[0].children[0].dataset.supplierId, cells[1].textContent);
    assert.equal(cells[1].textContent, i ? "Y" : "X");
    const trigger = cells[0].children[0];
    assert.ok(trigger.getAttribute("aria-label").includes("Same (" + cells[1].textContent + ")"));
    assert.equal(trigger.textContent, "History");
    assert.deepEqual(cells.slice(2).map(c => c.dataset.label), ["Eligible", "On Time", "Late", "On-Time Rate"]);
    assert.equal(cells[5].textContent, i ? "No denominator (0 eligible)" : "66.7% (2/3)");
  }
});

test("shipment and simulation lead must both describe this held order", async () => {
  const id = "order-1";
  async function load(change) {
    const data = makeVerifiedPayload(id);
    change(data);
    const {element} = boot("?order_id=" + id, Promise.resolve({
      ok: true, status: 200, text: async () => JSON.stringify(data),
    }));
    await new Promise(setImmediate);
    return element;
  }
  for (const change of [
    p => { delete p.case.sku; },
    p => { p.simulation_lead.sku = "PART004"; },
    p => { p.shipments[0].sku = "PART004"; },
    p => { p.shipments[0].order_id = p.simulation_lead.order_id = "other"; },
    p => { p.simulation_lead.status = "Received"; },
    p => { p.shipments[0].status = "Delivered"; },
    p => { p.simulation_lead.release_allowed = true; },
    p => { p.shipments[0].release_allowed = true; },
    p => { p.simulation_lead.shelf_life_verified = true; },
    p => { p.shipments[0].warehouse = "WH02"; },
    p => { p.simulation_lead.warehouse_id = "WH02"; },
    p => { p.shipments.push({...p.shipments[0], shipment_id: "SHP-2", order_id: "other"}); },
  ]) {
    const el = await load(change);
    assert.equal(el("supplier-cta-row").hidden, true, String(change));
    assert.match(el("suppliers-banner").textContent, /keep the basket on hold.*reload/i, String(change));
    assert.equal(el("btn-reload-suppliers").hidden, false);
    assert.equal(el("shipments-body").children.length, 0);
  }
  for (const fields of [{}, {status: "Shipped", order_id: id, warehouse_id: "WH01", sku: "PART001",
      release_allowed: false, shelf_life_verified: false}]) {
    const el = await load(p => Object.assign(p.simulation_lead, fields));
    assert.equal(el("supplier-cta-row").hidden, false);
    assert.equal(el("supplier-recovery-link").href, "/recovery.html?order_id=" + id);
  }
});
