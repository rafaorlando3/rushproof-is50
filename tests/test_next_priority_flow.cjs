"use strict";

// Monday origin and the optional next-basket shortcut. Synthetic fakes of the captured fixture; no provider.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const read = (name) => readFileSync(path.join(__dirname, "../operator", name), "utf8");
const flush = async (rounds = 8) => { for (let i = 0; i < rounds; i += 1) await new Promise(setImmediate); };
const SNAPSHOT = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";
const SHIPMENT = "a91f55ee-528e-43a5-9dfc-97b445ea05e6";
const FIRST = "5dd8951b-60b0-4d25-847c-741a3a5fadbe";
const SECOND = "60061e07-6ec0-4b56-b22d-9fd101907bf2";
const PLAN = "a917d7b28334649ab318c7b5e1c696ded895ae4ae5c2b0776d11a627bdc11fc1";
const EVIDENCE = "73265f79481ad99e6672b27867c1850de94b852e781f3130af9358b1c5a7cd09";

// ---------- triage-guide.js: origin only from the exact Monday link ----------

function guide(search) {
  const nodes = new Map();
  const location = new URL("http://127.0.0.1/" + search + "#triage-main");
  function element(id) {
    if (!nodes.has(id)) {
      const attributes = new Map();
      const events = new Map();
      nodes.set(id, {
        id, hidden: true,
        get href() { return attributes.get("href"); },
        set href(value) { attributes.set("href", value); },
        setAttribute: (key, value) => attributes.set(key, value),
        removeAttribute: (key) => attributes.delete(key),
        getAttribute: (key) => attributes.get(key) ?? null,
        hasAttribute: (key) => attributes.has(key),
        addEventListener: (name, action) => events.set(name, action),
        click() { events.get("click")?.({button: 0, detail: 0, preventDefault() {}}); },
        focus() {},
      });
    }
    return nodes.get(id);
  }
  element("supplier-case-link").href = "/suppliers.html?order_id=" + FIRST;
  const shipment = {shipment_id: SHIPMENT, purchase_order_id: "po", supplier_id: "SUP-0005",
    supplier_name: "Prairie Crunch Snacks", eta: "2026-12-11", quantity: 117, shelf_life_verified: false};
  const payload = {case: {order_id: FIRST, ship_by: "2026-12-17", expiry_cutoff_exclusive: "2027-01-07",
    required_units: 2, release_allowed: false}, shipments: [shipment], simulation_available: true,
  simulation_lead: {...shipment}};
  const history = {state: null, length: 2, pushState() {}, replaceState() {}, back() {}, forward() {}};
  vm.runInNewContext(read("triage-guide.js"), {
    document: {getElementById: element, addEventListener() {}},
    window: {location, history, addEventListener() {}}, location, history,
    HolidayRushLanguage: {message(node, source, values = {}) {
      node.textContent = source.replace(/\{(\w+)\}/g, (token, key) => values[key] ?? token);
    }, getLanguage: () => "en"},
    MutationObserver: class { observe() {} },
    fetch: async () => ({ok: true, json: async () => payload}),
    AbortController, URL, URLSearchParams, Intl, setTimeout: () => 1, clearTimeout() {},
  });
  return element;
}

test("guide: only ?case=<this order>&from=monday adds origin=monday to step 3", async () => {
  const plain = "/recovery.html?order_id=" + FIRST + "&from=receiving#guided-recovery";
  const withOrigin = "/recovery.html?order_id=" + FIRST + "&from=receiving&origin=monday#guided-recovery";
  const cases = {
    ["?case=" + FIRST + "&from=monday"]: withOrigin,
    ["?from=monday&case=" + FIRST]: withOrigin,
    ["?case=" + FIRST]: plain,
    ["?case=" + FIRST + "&from=monday&from=monday"]: plain,
    ["?case=" + FIRST + "&from=Monday"]: plain,
    ["?case=" + FIRST + "&from=monday&x=1"]: plain,
    ["?case=" + SECOND + "&from=monday"]: plain,
    ["?case=" + FIRST.toUpperCase() + "&from=monday"]: plain,
  };
  for (const [search, expected] of Object.entries(cases)) {
    const element = guide(search);
    element("supplier-case-link").click();
    await flush();
    assert.equal(element("guided-to-simulation").href, expected, search);
  }
});

// ---------- recovery.js: strict parameter list with the optional origin ----------

function parser(search) {
  const source = read("recovery.js");
  const start = source.indexOf("  function parseOrderIdParam() {");
  let depth = 0;
  let end = start;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}" && --depth === 0) { end = i + 1; break; }
  }
  const location = new URL("http://127.0.0.1/recovery.html" + search);
  const context = {window: {location, history: {state: null, replaceState() {}}}, URLSearchParams};
  vm.runInNewContext(source.slice(start, end) + "\nresult = (() => { try { return parseOrderIdParam(); }"
    + " catch (error) { return {error: error.message}; } })();", context);
  return context.result;
}

test("recovery: origin=monday is accepted once and only with from=receiving; other rejections stay", () => {
  const ok = parser("?order_id=" + FIRST + "&from=receiving&origin=monday");
  assert.deepEqual({...ok}, {mode: "inbound", orderId: FIRST, fromGuide: true, origin: "monday"});
  assert.equal(parser("?order_id=" + FIRST + "&from=receiving").origin, null);
  assert.equal(parser("?order_id=" + FIRST).origin, null);
  for (const search of ["&origin=monday", "&from=receiving&origin=other", "&from=receiving&origin=monday&origin=monday",
    "&from=receiving&origin=", "&from=receiving&origin=monday&x=1", "&from=other&origin=monday", "&x=1",
    "&from=receiving&from=receiving"]) {
    assert.ok(parser("?order_id=" + FIRST + search).error, search);
  }
  assert.equal(parser("?origin=monday").mode, "legacy", "unchanged legacy behaviour without order_id or from");
});

// ---------- editable-receipt.js: the shortcut itself ----------

function monday(overrides = {}) {
  const action = (order) => ({kind: "confirm_lot", target: SHIPMENT, shipment_ids: [SHIPMENT],
    supplier_id: "SUP-0005", supplier_name: "Prairie Crunch Snacks", eta: "2026-12-11", skus: ["PART001"],
    simulated_baskets_using_shipment: 57, required_expiry_after: "2027-01-07", case: "/?case=" + order});
  return {snapshot_sha256: SNAPSHOT, actions: [action(FIRST), action(SECOND)], mode: "simulation",
    release_allowed: false, ...overrides};
}

function rehearsal(request, status = "recoverable") {
  return {
    order_id: FIRST, evidence_sha256: EVIDENCE, snapshot_sha256: SNAPSHOT,
    as_of: "2026-12-11", sku: "PART001", ship_by: "2026-12-17", expiry_cutoff_exclusive: "2027-01-07",
    native_lead: {quantity: 117, shipment_id: SHIPMENT, purchase_order_id: "po"},
    scenario: {
      id: "operator_receipt", origin: "hypothetical_receipt", inputs_sha256: "1".repeat(64),
      inputs: {quantity: request.quantity, arrival: request.arrival, expiry: request.expiry},
      simulation: {
        mode: "simulation", order_id: FIRST, snapshot_sha256: SNAPSHOT, reference_plan_sha256: PLAN,
        simulation_sha256: "0fdb0be1c1fd88368be079d2bc43e811db53e9d8ad711eef471123e438b4753c",
        proposal: request.quantity === 0 ? {kind: "reallocate"} : {
          kind: "confirmed_receipt", evidence_ref: "hypothetical:" + SHIPMENT + ":po:operator_receipt",
          lot: {id: "hypothetical:" + FIRST + ":operator_receipt", sku: "PART001", quantity: request.quantity,
            available_on: request.arrival, expires_on: request.expiry},
        },
        violations: [], status, reason: "Synthetic reason.", after: {target_complete: status === "recoverable",
          complete_orders: 131, remaining_at_risk: 1}, same_input_fefo: {complete_orders: 126, remaining_at_risk: 2},
        protected_order_ids: [], covered_by_candidate_only: [], covered_by_same_input_fefo_only: [],
      },
      ...(status === "recoverable" ? {dispatch_impact: {scenario_id: "operator_receipt", protected_count: 0,
        alternative_only: [], fefo_only: []}, dispatch_impact_sha256: "2".repeat(64)} : {}),
    },
  };
}

function editor({origin = "monday", mondayReplies = [() => ({ok: true, status: 200, json: async () => monday()})],
  status = "recoverable", payload = {}, shape = (data) => data} = {}) {
  const nodes = new Map();
  const requests = [];
  const navigations = [];
  const stored = [];
  let focused = null;
  const replies = [...mondayReplies];
  function element(id) {
    if (!nodes.has(id)) {
      const attributes = new Map();
      nodes.set(id, {
        id, value: "", textContent: "", hidden: true, events: new Map(),
        addEventListener(type, listener) { this.events.set(type, listener); },
        setAttribute: (name, value) => attributes.set(name, value),
        removeAttribute: (name) => attributes.delete(name),
        getAttribute: (name) => attributes.get(name) ?? null,
        focus() { focused = id; },
        querySelector: () => element("submit-button"),
        reportValidity: () => true, replaceChildren() {}, append() {}, appendChild() {},
        get valueAsNumber() { return id.endsWith("-quantity") ? Number(this.value) : Date.parse(this.value); },
      });
    }
    return nodes.get(id);
  }
  const sandbox = {
    document: {getElementById: element, createElement: () => ({})},
    location: {assign: (url) => navigations.push(url)},
    sessionStorage: {getItem: () => null, setItem: (key) => stored.push(key), removeItem() {}},
    AbortController,
    RecoveryQuantity: {summarizeRecovery: () => ({targetStatus: "recovered", coverageDelta: 5, riskDelta: -1})},
    fetch: async (route, options = {}) => {
      requests.push({route, cache: options.cache, method: options.method || "GET"});
      if (route === "/api/rehearse-receipt") {
        const body = JSON.parse(options.body);
        return {ok: true, status: 200, json: async () => shape(rehearsal(body, status))};
      }
      if (route === "/api/monday") {
        const reply = replies.length > 1 ? replies.shift() : replies[0];
        // Response.json creates objects in the receiving realm, as it does in the browser.
        const response = await reply(options.signal);
        const parse = vm.runInContext("JSON.parse", sandbox);
        return {...response, json: async () => parse(JSON.stringify(await response.json()))};
      }
      throw new Error("unexpected route " + route);
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(read("editable-receipt.js"), sandbox);
  const base = {
    editable_receipt_available: true, order_id: FIRST, as_of: "2026-12-11", sku: "PART001",
    ship_by: "2026-12-17", expiry_cutoff_exclusive: "2027-01-07",
    native_lead: {quantity: 117, shipment_id: SHIPMENT, purchase_order_id: "po"},
    scenarios: [{id: "minimum_receipt", simulation: {reference_plan_sha256: PLAN, protected_order_ids: [],
      proposal: {lot: {quantity: 117, available_on: "2026-12-11", expires_on: "2027-01-13"}}}}],
    snapshot_sha256: SNAPSHOT, evidence_sha256: EVIDENCE, ...payload,
  };
  if (origin) sandbox.EditableReceipt.load(base, {origin});
  else sandbox.EditableReceipt.load(base);
  const field = (suffix) => element("editable-receipt-" + suffix);
  return {
    sandbox, element, field, requests, navigations, stored, focused: () => focused,
    panel: element("next-priority-panel"), button: element("next-priority-open"),
    feedback: element("next-priority-feedback"),
    submit: async () => { await field("form").events.get("submit")({preventDefault() {}}); await flush(); },
    click: async () => { await element("next-priority-open").events.get("click")(); await flush(); },
    edit: () => field("form").events.get("input")(),
    mondayCalls: () => requests.filter((r) => r.route === "/api/monday"),
  };
}

const ok = (payload) => () => ({ok: true, status: 200, json: async () => payload});

test("verified recoverable receipt from Monday offers the second basket; the click re-reads Monday fresh", async () => {
  const flow = editor();
  await flow.submit();
  assert.equal(flow.field("result").hidden, false);
  assert.equal(flow.panel.hidden, false);
  assert.equal(flow.mondayCalls().length, 1);
  assert.equal(flow.mondayCalls()[0].cache, "no-store");
  assert.equal(flow.navigations.length, 0, "no automatic navigation");
  await flow.click();
  assert.equal(flow.mondayCalls().length, 2, "fresh read on activation");
  assert.deepEqual(flow.navigations, ["/?case=" + SECOND + "&from=monday"]);
  assert.ok(!flow.navigations[0].includes("117") && !flow.navigations[0].includes("2027"), "no inputs carried");
  assert.deepEqual(flow.stored.filter((key) => !key.includes("receipt-draft")), [], "no storage of the shortcut");
});

test("without the Monday origin, for a blocked receipt or a single basket there is no offer", async () => {
  for (const options of [{origin: null}, {status: "blocked"}, {mondayReplies: [ok({...monday(), actions: monday().actions.slice(0, 1)})]}]) {
    const flow = editor(options);
    await flow.submit();
    assert.equal(flow.panel.hidden, true, JSON.stringify(options).slice(0, 60));
    if (!options.mondayReplies) assert.equal(flow.mondayCalls().length, 0);
  }
});

test("Monday state, identity, shipment, SKU and cutoff must all match before the offer", async () => {
  const swap = monday();
  swap.actions.reverse();
  const otherShipment = monday();
  otherShipment.actions[1].target = "b91f55ee-528e-43a5-9dfc-97b445ea05e6";
  otherShipment.actions[1].shipment_ids = ["b91f55ee-528e-43a5-9dfc-97b445ea05e6"];
  const otherSku = monday();
  otherSku.actions[1].skus = ["PART002"];
  const lateCutoff = monday();
  lateCutoff.actions[0].required_expiry_after = "2027-01-13";
  const sparse = monday();
  delete sparse.actions[1];
  const badMondays = [
    {...monday(), mode: "live"}, {...monday(), release_allowed: true}, {...monday(), snapshot_sha256: "f".repeat(64)},
    swap, otherShipment, otherSku, lateCutoff, sparse, {...monday(), actions: [monday().actions[0], monday().actions[0]]},
  ];
  for (const payload of badMondays) {
    const flow = editor({mondayReplies: [ok(payload)]});
    await flow.submit();
    assert.equal(flow.panel.hidden, true);
  }
  for (const reply of [() => ({ok: false, status: 503, json: async () => ({})}), () => { throw new TypeError("offline"); },
    () => ({ok: true, status: 200, json: async () => { throw new SyntaxError("bad"); }})]) {
    const flow = editor({mondayReplies: [reply]});
    await flow.submit();
    assert.equal(flow.panel.hidden, true);
    assert.equal(flow.field("result").hidden, false, "the receipt stays");
  }
  const wrongTarget = editor({payload: {native_lead: {quantity: 117, shipment_id: "b91f55ee-528e-43a5-9dfc-97b445ea05e6"}}});
  await wrongTarget.submit();
  assert.equal(wrongTarget.panel.hidden, true);
});

const CHANGED = "Priorities changed. Review the queue in More › Monday panel.";
const UNVERIFIED = "Could not verify the next basket. Check again in More › Monday panel.";

test("a Monday change between offer and click explains why, keeps the receipt and focuses the notice", async () => {
  const changes = [
    [(m) => { delete m.actions[1].eta; }, UNVERIFIED],
    [(m) => { m.actions[1].required_expiry_after = "2027-02-31"; }, UNVERIFIED],
    [(m) => { m.actions[1].shipment_ids = null; }, UNVERIFIED],
    [(m) => { m.actions[0].eta = "2026-12-14"; }, CHANGED], [(m) => { m.actions[1].required_expiry_after = "2027-01-08"; }, CHANGED],
    [(m) => { m.actions.reverse(); }, CHANGED], [(m) => { m.actions[1].supplier_name = "Other"; }, CHANGED],
    [(m) => { m.snapshot_sha256 = "e".repeat(64); }, CHANGED], [(m) => { m.release_allowed = true; }, UNVERIFIED],
    [(m) => { m.mode = "live"; }, UNVERIFIED], [(m) => { delete m.actions[1]; }, UNVERIFIED],
  ];
  for (const [change, notice] of changes) {
    const later = monday();
    change(later);
    const flow = editor({mondayReplies: [ok(monday()), ok(later)]});
    await flow.submit();
    const decision = flow.field("status").textContent;
    assert.equal(flow.panel.hidden, false);
    await flow.click();
    assert.deepEqual(flow.navigations, [], change.toString());
    assert.equal(flow.panel.hidden, true);
    assert.equal(flow.feedback.hidden, false);
    assert.equal(flow.feedback.textContent, notice, change.toString());
    assert.equal(flow.focused(), "next-priority-feedback");
    assert.equal(flow.field("result").hidden, false, "the receipt stays");
    assert.equal(flow.field("download").hidden, false);
    assert.equal(flow.field("status").textContent, decision, "the hold notice is not replaced");
  }
  const same = editor({mondayReplies: [ok(monday()), ok(JSON.parse(JSON.stringify(monday())))]});
  await same.submit();
  await same.click();
  assert.deepEqual(same.navigations, ["/?case=" + SECOND + "&from=monday"], "an equivalent copy still works");
});

test("editing, resetting or leaving invalidates the shortcut, including late replies", async () => {
  const edited = editor();
  await edited.submit();
  edited.edit();
  assert.equal(edited.panel.hidden, true);
  await edited.click();
  assert.deepEqual(edited.navigations, []);

  let release;
  const slow = editor({mondayReplies: [() => new Promise((done) => { release = done; })]});
  await slow.submit();
  slow.edit();
  release({ok: true, status: 200, json: async () => monday()});
  await flush();
  assert.equal(slow.panel.hidden, true, "late offer after an edit is ignored");

  let releaseClick;
  const leaving = editor({mondayReplies: [ok(monday()), () => new Promise((done) => { releaseClick = done; })]});
  await leaving.submit();
  const pending = leaving.button.events.get("click")();
  await flush(2);
  assert.equal(leaving.button.getAttribute("aria-disabled"), "true");
  await leaving.button.events.get("click")();
  assert.equal(leaving.mondayCalls().length, 2, "a second click while checking does nothing");
  leaving.sandbox.EditableReceipt.load(null);
  releaseClick({ok: true, status: 200, json: async () => monday()});
  await pending;
  await flush();
  assert.deepEqual(leaving.navigations, [], "late activation after navigation is ignored");
  assert.equal(leaving.panel.hidden, true);

  const changedField = editor();
  await changedField.submit();
  changedField.field("quantity").value = "116";
  await changedField.click();
  assert.deepEqual(changedField.navigations, [], "fields no longer match the verified receipt");
});

test("a failed or uncertain check on click explains it; editing again clears the notice", async () => {
  const failures = [
    () => ({ok: false, status: 503, json: async () => ({status: "busy"})}),
    () => { throw new TypeError("offline"); },
    () => ({ok: true, status: 200, json: async () => { throw new SyntaxError("bad json"); }}),
  ];
  for (const failure of failures) {
    const flow = editor({mondayReplies: [ok(monday()), failure]});
    await flow.submit();
    await flow.click();
    assert.deepEqual(flow.navigations, []);
    assert.equal(flow.feedback.textContent, UNVERIFIED);
    assert.equal(flow.feedback.hidden, false);
    assert.equal(flow.focused(), "next-priority-feedback");
    assert.equal(flow.field("result").hidden, false);
    flow.edit();
    assert.equal(flow.feedback.hidden, true, "editing clears the notice");
    assert.equal(flow.feedback.textContent, "");
  }
  const retried = editor({mondayReplies: [ok(monday()), failures[0], ok(monday())]});
  await retried.submit();
  await retried.click();
  assert.equal(retried.feedback.hidden, false);
  await retried.submit();
  assert.equal(retried.feedback.hidden, true, "a new simulation clears the notice");
  assert.equal(retried.panel.hidden, false, "and offers the verified next basket again");
});

test("no notice when the input changed, the page was left or the reply is stale", async () => {
  let release;
  const edited = editor({mondayReplies: [ok(monday()), () => new Promise((done) => { release = done; })]});
  await edited.submit();
  const pending = edited.button.events.get("click")();
  await flush(2);
  edited.edit();
  release({ok: false, status: 503, json: async () => ({})});
  await pending;
  await flush();
  assert.equal(edited.feedback.hidden, true);
  assert.deepEqual(edited.navigations, []);

  let releaseLeave;
  const left = editor({mondayReplies: [ok(monday()), () => new Promise((done) => { releaseLeave = done; })]});
  await left.submit();
  const leaving = left.button.events.get("click")();
  await flush(2);
  left.sandbox.EditableReceipt.load(null);
  releaseLeave({ok: true, status: 200, json: async () => ({...monday(), snapshot_sha256: "e".repeat(64)})});
  await leaving;
  await flush();
  assert.equal(left.feedback.hidden, true);

  const typed = editor();
  await typed.submit();
  typed.field("quantity").value = "116";
  await typed.click();
  assert.equal(typed.feedback.hidden, true, "a changed field is not reported as a Monday change");
  assert.deepEqual(typed.navigations, []);
});

test("the both-plans summary names each plan separately", async () => {
  const flow = editor();
  flow.sandbox.RecoveryQuantity = {summarizeRecovery: () => ({targetStatus: "both", coverageDelta: 0, riskDelta: 0})};
  await flow.submit();
  assert.equal(flow.field("target-summary").textContent, "The proposed plan and FEFO each cover this basket in simulation.");
});

// ---------- editable-receipt.js: explaining a tie in complete orders ----------

const {summarizeRecovery} = require("../operator/recovery-quantity.js");
const SWAP = "98 each. 96 in common, 2 only in the proposal and 2 only in FEFO.";
const ALT_LATER = "3865e46e-7cdd-48ec-a91c-442ef2a08940";
const FEFO_A = "2d98041d-b803-43e1-8d59-f73a29ee86b4";
const FEFO_B = "846732b0-95a5-4b89-ad8b-8547934c195b";

// Shape of qa/swap.json for 5dd8951b (3 units, strict). Risk units are synthetic: the proposal has 2 more.
function tie(change = () => {}) {
  return (data) => {
    const sim = data.scenario.simulation;
    sim.after = {target_complete: true, complete_orders: 98, remaining_at_risk: 3};
    sim.same_input_fefo = {target_complete: false, complete_orders: 98, remaining_at_risk: 1};
    const impact = {scenario_id: "operator_receipt", protected_count: 0,
      alternative_only: [{order_id: FIRST, ship_by: "2026-12-17"}, {order_id: ALT_LATER, ship_by: "2026-12-20"}],
      fefo_only: [{order_id: FEFO_A, ship_by: "2026-12-17"}, {order_id: FEFO_B, ship_by: "2026-12-19"}]};
    data.scenario.dispatch_impact = impact;
    if (change(data, sim, impact) === "raw") return data;
    sim.covered_by_candidate_only = impact.alternative_only.map((row) => row.order_id);
    sim.covered_by_same_input_fefo_only = impact.fefo_only.map((row) => row.order_id);
    return data;
  };
}

async function summaries(change, options = {}) {
  const flow = editor({origin: null, shape: tie(change), ...options});
  flow.sandbox.RecoveryQuantity = {summarizeRecovery};
  await flow.submit();
  return {flow, orders: flow.field("orders-summary").textContent, risk: flow.field("risk-summary").textContent};
}

test("a tie with different orders says how many are shared and swapped, without summing", async () => {
  const {flow, orders, risk} = await summaries();
  assert.equal(orders, SWAP);
  assert.equal(risk, "3, which is 2 more than FEFO.", "the risk summary is unchanged");
  assert.equal(flow.field("result").hidden, false);
});

test("the original summary stays for same orders, no tie and blocked results", async () => {
  const same = await summaries((data, sim, impact) => { sim.same_input_fefo.target_complete = true; impact.alternative_only = []; impact.fefo_only = []; });
  assert.equal(same.orders, "98, the same as FEFO.");
  const ahead = await summaries((data, sim, impact) => {
    sim.after.complete_orders = 99;
    impact.fefo_only.pop();
  });
  assert.equal(ahead.orders, "99, which is 1 more than FEFO.");
  const blocked = await summaries((data, sim) => {
    sim.after.target_complete = false;
    delete data.scenario.dispatch_impact;
    delete data.scenario.dispatch_impact_sha256;
  }, {status: "blocked"});
  assert.equal(blocked.orders, "Saved plan: 98. FEFO with this receipt: 98.");
});

test("no swap is claimed from overlapping, invalid, incoherent or impossible evidence", async () => {
  const cases = {
    overlap: (data, sim, impact) => { impact.fefo_only[1].order_id = ALT_LATER; },
    "invalid id": (data, sim, impact) => { impact.fefo_only[1].order_id = "846732b0"; },
    "unequal sides": (data, sim, impact) => { impact.fefo_only.pop(); },
    "basket on FEFO side": (data, sim, impact) => {
      impact.alternative_only[0].order_id = FEFO_B;
      impact.fefo_only[1].order_id = FIRST;
    },
    "basket missing from proposal side": (data, sim, impact) => {
      impact.alternative_only[0].order_id = "11111111-1111-4111-8111-111111111111";
    },
    "both plans cover it but FEFO lists it alone": (data, sim, impact) => {
      sim.same_input_fefo.target_complete = true;
      impact.alternative_only[0].order_id = "11111111-1111-4111-8111-111111111111";
      impact.fefo_only[1].order_id = FIRST;
    },
    "totals disagree with the lists": (data, sim) => { sim.after.complete_orders = 99; },
    "identical lists but target missing under FEFO": (data, sim, impact) => {
      impact.alternative_only = [];
      impact.fefo_only = [];
    },
    "more swapped than complete": (data, sim) => {
      sim.after.complete_orders = 1;
      sim.same_input_fefo.complete_orders = 1;
    },
  };
  for (const [name, change] of Object.entries(cases)) {
    const {flow, orders} = await summaries(change);
    assert.notEqual(orders, SWAP, name);
    assert.equal(flow.field("result").hidden, true, name);
    assert.equal(flow.field("download").hidden, true, name);
    assert.equal(flow.panel.hidden, true, name);
    assert.equal(flow.mondayCalls().length, 0, name);
    assert.match(flow.field("status").textContent, /could not be verified/, name);
  }
  for (const [name, change] of Object.entries({
    "repeated id": (data, sim, impact) => { impact.fefo_only[1] = {...impact.fefo_only[0]}; },
    "lists disagree": (data, sim, impact) => {
      sim.covered_by_candidate_only = impact.alternative_only.map((row) => row.order_id);
      sim.covered_by_same_input_fefo_only = [FEFO_A, ALT_LATER];
      return "raw";
    },
  })) {
    const {flow, orders} = await summaries(change);
    assert.equal(flow.field("result").hidden, true, name + " keeps the existing rejection");
    assert.equal(orders, "", name);
  }
});
