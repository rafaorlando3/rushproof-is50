"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const busyResponse = () => ({ ok: false, status: 503, json: async () => ({ status: "receipt_simulation_busy" }) });

function bootEditorModule(name, load, fetchHandler = busyResponse, sessionStorage, extras = {}) {
  const script = fs.readFileSync(path.join(__dirname, "../operator", name + ".js"), "utf8");
  const nodes = new Map();
  const requests = [];
  const documentEvents = new Map();
  let focused = null;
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
        reportValidity: () => true,
        replaceChildren() {},
        append() {},
        appendChild() {},
        get valueAsNumber() {
          return id.endsWith("-quantity") ? Number(this.value) : Date.parse(this.value);
        },
      });
    }
    return nodes.get(id);
  }

  // extras.summarizeRecovery lets a test use the real comparison from recovery-quantity.js.
  const recoveryQty = { summarizeRecovery: extras.summarizeRecovery ?? (() => ({ targetStatus: "neither" })) };
  if (extras.matchesDigest !== undefined) {
    recoveryQty.matchesDigest = extras.matchesDigest;
  }
  const sandbox = {
    // extras.missing simulates older HTML without the newer elements.
    document: { getElementById: (id) => (extras.missing?.includes(id) ? null : element(id)), createElement: () => ({}),
      addEventListener: (type, listener) => documentEvents.set(type, listener) },
    fetch: async (route, options) => {
      requests.push({ route, body: JSON.parse(options.body) });
      return fetchHandler(route, options);
    },
    AbortController,
    sessionStorage,
    RecoveryQuantity: recoveryQty,
    ...(extras.crypto !== undefined ? { crypto: extras.crypto } : {}),
    ...(extras.language ? { HolidayRushLanguage: extras.language } : {}),
    ...("Intl" in extras ? { Intl: extras.Intl } : {}),
  };
  vm.runInNewContext(script, sandbox);
  load(sandbox);
  const field = (suffix) => element(name + "-" + suffix);
  return {
    field, requests, sandbox, documentEvents,
    submit: () => field("form").events.get("submit")({ preventDefault() {} }),
    edit: () => field("form").events.get("input")(),
    focused: () => focused,
  };
}

const ORIGIN_CONTEXT = {
  order_id: "order-a",
  sku: "PART001",
  as_of: "2026-12-11",
  ship_by: "2026-12-22",
  expiry_cutoff_exclusive: "2027-01-12",
  deficit_units: 4,
  native_lead: {
    shipment_id: "ship-a",
    purchase_order_id: "po-a",
    supplier_id: "SUP-A",
    supplier_name: "Supplier A",
    eta: "2026-12-11",
    quantity: 60,
    shelf_life_verified: false,
  },
  snapshot_sha256: "a".repeat(64),
  evidence_sha256: "b".repeat(64),
};

function bootEditor(storage, identity = {}, fetchHandler = busyResponse, extras = {}) {
  return bootEditorModule("editable-receipt", (sandbox) => {
    sandbox.EditableReceipt.load({
      editable_receipt_available: true,
      ...ORIGIN_CONTEXT,
      native_lead: { ...ORIGIN_CONTEXT.native_lead, ...(identity.native_lead || {}) },
      scenarios: [{ id: "minimum_receipt", simulation: {
        proposal: { lot: { quantity: 1, available_on: "2026-12-11", expires_on: "2027-01-13" } },
        protected_order_ids: [],
      } }],
      ...identity,
    });
  }, fetchHandler, storage, extras);
}

function storageFixture() {
  const saved = new Map();
  return { getItem: (name) => saved.get(name) ?? null, setItem: (name, value) => saved.set(name, value),
    removeItem: (name) => saved.delete(name) };
}

test("reopening the same snapshot restores fields without a result or request", () => {
  const storage = storageFixture();
  const editor = bootEditor(storage);
  assert.equal(editor.field("shortcut").getAttribute("aria-describedby"), "receipt-scope-note");
  editor.field("quantity").value = "58";
  editor.field("arrival").value = "2026-12-12";
  editor.field("expiry").value = "";
  editor.edit();

  const resumed = bootEditor(storage);
  assert.deepEqual(["quantity", "arrival", "expiry"].map((key) => resumed.field(key).value),
    ["58", "2026-12-12", ""]);
  assert.equal(resumed.field("draft-note").hidden, false);
  assert.match(resumed.field("shortcut").getAttribute("aria-describedby"), /editable-receipt-draft-note$/);
  assert.equal(resumed.field("result").hidden, true);
  assert.equal(resumed.field("download").hidden, true);
  assert.equal(resumed.requests.length, 0);
});

test("opening another order, snapshot or evidence retains defaults and preserves the original draft", () => {
  const storage = storageFixture();
  const editor = bootEditor(storage);
  editor.field("quantity").value = "58";
  editor.edit();
  for (const identity of [{order_id: "order-b"}, {snapshot_sha256: "c".repeat(64)},
    {evidence_sha256: "c".repeat(64)}]) {
    const other = bootEditor(storage, identity);
    assert.equal(other.field("quantity").value, 1);
    assert.equal(other.field("draft-note").hidden, true);
    assert.equal(other.field("draft-reset").hidden, true);
  }
  assert.equal(bootEditor(storage).field("quantity").value, "58");
});

test("a storage failure preserves the normal form and shows no saved-draft claim", async () => {
  const denied = () => { throw new Error("Storage denied"); };
  const editor = bootEditor({getItem: denied, setItem: denied, removeItem: denied});
  editor.field("quantity").value = "58";
  editor.edit();
  assert.equal(editor.field("draft-note").hidden, true);
  assert.equal(editor.field("draft-reset").hidden, false);
  await editor.submit();
  assert.equal(editor.requests.length, 1);
  assert.equal(editor.requests[0].body.quantity, 58);
});

test("using the suggested values clears the scope and returns focus to quantity", () => {
  const storage = storageFixture();
  const editor = bootEditor(storage);
  editor.field("quantity").value = "58";
  editor.edit();
  assert.equal(editor.field("draft-reset").hidden, false);
  editor.field("draft-reset").events.get("click")();
  assert.equal(editor.focused(), editor.field("quantity").id);
  assert.equal(editor.field("draft-reset").hidden, true);
  assert.equal(editor.field("draft-note").hidden, true);
  assert.equal(bootEditor(storage).field("quantity").value, 1);
});

function makeEditedPayload(request, overrides = {}) {
  const inputs = {quantity: request.quantity, arrival: request.arrival, expiry: request.expiry};
  const plan = {target_complete: false, complete_orders: 96, remaining_at_risk: 12};
  const lead = { ...ORIGIN_CONTEXT.native_lead, ...(overrides.native_lead || {}) };
  const sku = overrides.sku ?? ORIGIN_CONTEXT.sku;
  const proposal = request.quantity === 0
    ? { kind: "reallocate" }
    : {
      kind: "confirmed_receipt",
      evidence_ref: `hypothetical:${lead.shipment_id}:${lead.purchase_order_id}:operator_receipt`,
      lot: {
        id: `hypothetical:${request.order_id}:operator_receipt`,
        sku,
        quantity: request.quantity,
        available_on: request.arrival,
        expires_on: request.expiry,
      },
    };
  return {
    ...ORIGIN_CONTEXT,
    native_lead: lead,
    order_id: request.order_id,
    ...overrides,
    scenario: {
      id: "operator_receipt", origin: "hypothetical_receipt", inputs, inputs_sha256: "c".repeat(64),
      simulation: {
        mode: "simulation", order_id: request.order_id, snapshot_sha256: "a".repeat(64),
        simulation_sha256: "d".repeat(64), proposal, violations: [], status: "blocked", reason: "Insufficient supply.",
        after: plan, same_input_fefo: plan, protected_order_ids: [],
      },
    },
  };
}

function blockedReceipt(_route, options) {
  const request = JSON.parse(options.body);
  return {ok: true, json: async () => makeEditedPayload(request)};
}

test("an expiry cutoff fills only expiry, requires a second submission and invalidates the old proof", async () => {
  const storage = storageFixture();
  const editor = bootEditor(storage, {}, blockedReceipt);
  editor.field("quantity").value = "58";
  editor.field("arrival").value = "2026-12-12";
  editor.field("expiry").value = "2027-01-12";
  editor.edit();
  await editor.submit();
  assert.equal(editor.field("expiry-next-action").hidden, false);
  assert.match(editor.field("expiry-next-copy").textContent, /2027-01-13/);
  assert.equal(editor.field("download").hidden, false);

  editor.field("expiry-next").events.get("click")();
  assert.equal(editor.field("expiry").value, "2027-01-13");
  assert.equal(editor.field("quantity").value, "58");
  assert.equal(editor.field("arrival").value, "2026-12-12");
  assert.equal(editor.requests.length, 1);
  assert.equal(editor.field("download").hidden, true);
  assert.equal(editor.field("result").hidden, true);
  assert.equal(editor.field("expiry-next-action").hidden, true);
  assert.equal(editor.focused(), editor.field("expiry").id);
  assert.match(editor.field("status").textContent, /Keep this basket on hold.*2027-01-13/);
  assert.equal(bootEditor(storage).field("expiry").value, "2027-01-13");
});

test("late, zero, and unrepresentable date cases do not offer an expiry action", async () => {
  for (const [qty, arrival, expiry, cutoff] of [
    ["58", "2026-12-23", "2027-01-12", "2027-01-12"],
    ["0", "2026-12-12", "2027-01-12", "2027-01-12"],
    ["58", "2026-12-12", "2027-01-12", "9999-12-31"],
    ["58", "2026-12-12", "2027-01-12", "2027-02-31"],
  ]) {
    const editor = bootEditor(null, {expiry_cutoff_exclusive: cutoff}, blockedReceipt);
    editor.field("quantity").value = qty;
    editor.field("arrival").value = arrival;
    editor.field("expiry").value = expiry;
    await editor.submit();
    assert.equal(editor.field("expiry-next-action").hidden, true);
    assert.equal(editor.requests.length, 1);
  }
});

function jointFixture() {
  const lead = {
    sku: "PART004", quantity: 60, shipment_id: "ship-b", purchase_order_id: "po-b",
    supplier_name: "Supplier B", eta: "2026-12-14", status: "Shipped",
    shelf_life_verified: false, source_proof_sha256: "a".repeat(64),
  };
  const reference = {
    inputs: { quantity: 58, arrival: "2026-12-11", expiry: "2027-01-13" },
    simulation: { simulation_sha256: "b".repeat(64), protected_order_ids: ["locked-order"] },
    ingredient_fit: { cohort_order_count: 1, protected_count: 1 },
  };
  const source = {
    order_id: "order-a", sku: "PART001", as_of: "2026-12-11", ship_by: "2026-12-27",
    evidence_sha256: "c".repeat(64), native_lead: { quantity: 60 },
    dispatch_replenishment: { ...lead, announced_quantity: lead.quantity, proof_sha256: lead.source_proof_sha256 },
  };
  return { data: { joint_receipt_option: lead, scenario: reference }, source };
}

function bootJointEditor(fetchHandler, fixture = jointFixture(), extras = {}) {
  return bootEditorModule("editable-joint-receipt",
    (sandbox) => sandbox.JointReceipt.load(fixture.data, fixture.source), fetchHandler, undefined, extras);
}

test("expiry on or before arrival is explained and focused without a request", async () => {
  for (const invalidDay of ["2026-12-10", "2026-12-11"]) {
    const editor = bootEditor();
    const expiry = editor.field("expiry");
    expiry.value = invalidDay;
    await editor.submit();

    assert.equal(editor.requests.length, 0);
    assert.equal(editor.focused(), expiry.id);
    assert.equal(expiry.getAttribute("aria-invalid"), "true");
    assert.equal(expiry.getAttribute("aria-describedby"), editor.field("status").id);
    assert.match(editor.field("status").textContent, /Keep this basket on hold.*expiry after the arrival/);
    assert.equal(editor.field("quantity").value, 1);
    assert.equal(editor.field("arrival").value, "2026-12-11");
    assert.equal(expiry.value, invalidDay);
    assert.equal(editor.field("download").hidden, true);
  }
});

test("editing clears the field error and admits the commercial cutoff test", async () => {
  const editor = bootEditor();
  const expiry = editor.field("expiry");
  expiry.value = "2026-12-11";
  await editor.submit();
  assert.equal(expiry.getAttribute("aria-invalid"), "true");

  expiry.value = "2027-01-12";
  editor.edit();
  assert.equal(expiry.getAttribute("aria-invalid"), null);
  assert.equal(expiry.getAttribute("aria-describedby"), null);
  assert.equal(editor.field("status").textContent, "");

  await editor.submit();
  assert.deepEqual(editor.requests, [{
    route: "/api/rehearse-receipt",
    body: { order_id: "order-a", quantity: 1, arrival: "2026-12-11", expiry: "2027-01-12" },
  }]);
});

test("second-lot correction keeps the hold and clears the field error before retry", async () => {
  const editor = bootJointEditor();
  const expiry = editor.field("second-expiry");
  editor.field("second-quantity").value = "2";
  expiry.value = "2026-12-14";
  await editor.submit();

  assert.equal(editor.requests.length, 0);
  assert.equal(editor.focused(), expiry.id);
  assert.equal(expiry.getAttribute("aria-describedby"), editor.field("status").id);
  assert.equal(expiry.getAttribute("aria-invalid"), "true");
  assert.equal(editor.field("status-hold").hidden, true);
  assert.match(editor.field("status-detail").textContent, /Keep this basket on hold.*second arrival/);
  assert.equal(editor.field("download").hidden, true);

  expiry.value = "2027-01-08";
  editor.edit();
  assert.equal(expiry.getAttribute("aria-invalid"), null);
  assert.equal(expiry.getAttribute("aria-describedby"), null);
  await editor.submit();
  assert.equal(editor.requests.length, 1);
  assert.equal(editor.requests[0].route, "/api/rehearse-joint-receipt");
  assert.deepEqual(editor.requests[0].body.secondary, { quantity: 2, arrival: "2026-12-14", expiry: "2027-01-08" });
});

test("waiting and 503 keep the hold, preserve values, and leave the download hidden", async () => {
  let reply;
  const pending = new Promise((resolve) => { reply = resolve; });
  const editor = bootJointEditor(() => pending);
  const values = ["first-quantity", "second-quantity", "second-arrival", "second-expiry"];
  const submittedValues = values.map((name) => editor.field(name).value);
  const operation = editor.submit();

  assert.equal(editor.field("status-hold").hidden, false);
  assert.equal(editor.field("status-detail").textContent, "Checking both receipts against the same orders…");
  assert.equal(editor.field("submit").getAttribute("aria-disabled"), "true");
  assert.equal(editor.field("download").hidden, true);

  reply(busyResponse());
  await operation;
  assert.equal(editor.field("status-hold").hidden, false);
  assert.match(editor.field("status-detail").textContent, /Simulations are busy.*values are still here/);
  assert.deepEqual(values.map((name) => editor.field(name).value), submittedValues);
  assert.equal(editor.field("download").hidden, true);
  assert.equal(editor.field("handoff").hidden, true);
  assert.equal(editor.field("submit").getAttribute("aria-disabled"), null);
});

test("a changed reference keeps the hold and asks to rerun the first simulation", async () => {
  const detail = "The reference simulation changed. Run the first simulation again.";
  const editor = bootJointEditor(() => ({
    ok: false, status: 400, json: async () => ({ status: "invalid_receipt", detail }),
  }));
  await editor.submit();
  assert.equal(editor.field("status-hold").hidden, false);
  assert.equal(editor.field("status-detail").textContent, detail);
  assert.equal(editor.field("download").hidden, true);
});

test("editing while pending drops both late failure and late success", async () => {
  for (const ok of [false, true]) {
    let reply;
    let signal;
    const pending = new Promise((resolve) => { reply = resolve; });
    const editor = bootJointEditor((_route, options) => {
      signal = options.signal;
      return pending;
    });
    const operation = editor.submit();

    editor.field("second-quantity").value = "3";
    editor.edit();
    assert.equal(signal.aborted, true);
    const notice = "Values changed. Keep the basket on hold and run the rehearsal again.";
    assert.equal(editor.field("status-detail").textContent, notice);
    assert.equal(editor.field("result").hidden, true);
    assert.equal(editor.field("download").hidden, true);
    let attemptedRender = false;
    reply({ ...busyResponse(), get ok() { attemptedRender = true; return ok; } });
    await operation;

    assert.equal(attemptedRender, false);
    assert.equal(editor.field("second-quantity").value, "3");
    assert.equal(editor.field("status-hold").hidden, true);
    assert.equal(editor.field("status-detail").textContent, notice);
    assert.equal(editor.field("result").hidden, true);
    assert.equal(editor.field("download").hidden, true);
    assert.equal(editor.field("submit").getAttribute("aria-disabled"), null);
  }
});

async function rehearseShortage(mutate = () => {}, extras = {}) {
  const fixture = jointFixture();
  const editor = bootJointEditor((_route, options) => {
    const input = JSON.parse(options.body);
    const payload = {
      kind: "operator_joint_receipt",
      mode: "hypothetical",
      schema_version: 3,
      receipt_sha256: "d".repeat(64),
      reference: {
        order_id: fixture.source.order_id,
        sku: fixture.source.sku,
        evidence_sha256: fixture.source.evidence_sha256,
        scenario: fixture.data.scenario,
      },
      inputs: { primary_quantity: input.primary_quantity, secondary: input.secondary },
      secondary_lead: fixture.data.joint_receipt_option,
      result: {
        status: "cohort_shortage",
        allocation: null,
        cohort_order_ids: [fixture.source.order_id],
        protected_count: 1,
        protected_plan_sha256: "e".repeat(64),
        shortages: [{
          sku: "PART004", required_units: 3, assignable_units: 1, shortfall_units: 2, first_short_date: "2026-12-24",
        }],
        secondary_date_limits: null,
        secondary_expiry_recovery: { tested_expiry_day: input.secondary.expiry, earliest_completing_expiry_day: "2027-01-08" },
      },
    };
    mutate(payload);
    return { ok: true, status: 200, json: async () => payload };
  }, fixture, extras);
  editor.field("second-quantity").value = "2";
  editor.field("second-expiry").value = "2027-01-07";
  await editor.submit();
  return editor;
}

test("the verified expiry hint works without the optional handoff module", async () => {
  const editor = await rehearseShortage();
  assert.equal(editor.field("expiry-recovery").hidden, false);
  assert.match(editor.field("expiry-recovery").textContent, /2027-01-08.*2027-01-07/);
  assert.match(editor.field("status-detail").textContent, /on hold.*earliest second-lot expiry/);
  assert.equal(editor.field("download").hidden, false);
  assert.equal(editor.field("handoff").hidden, true);
});

test("results retain JSON without proposing an unverified expiry", async () => {
  const cases = [
    ["absent hint", (receipt) => { delete receipt.result.secondary_expiry_recovery; }],
    ["unchanged date", (receipt) => { receipt.result.secondary_expiry_recovery.earliest_completing_expiry_day = "2027-01-07"; }],
    ["impossible day", (receipt) => { receipt.result.secondary_expiry_recovery.earliest_completing_expiry_day = "2027-02-29"; }],
    ["different shortage", (receipt) => { receipt.result.shortages[0].sku = "OTHER"; }],
    ["legacy receipt", (receipt) => { receipt.schema_version = 2; }],
    ["foreign field", (receipt) => { receipt.result.secondary_expiry_recovery.other_date = "2027-01-09"; }],
    ["different assumption", (receipt) => { receipt.result.secondary_expiry_recovery.tested_expiry_day = "2027-01-06"; }],
  ];
  for (const [label, mutate] of cases) {
    const editor = await rehearseShortage(mutate);
    assert.equal(editor.field("expiry-recovery").hidden, true, label);
    assert.equal(editor.field("expiry-recovery").textContent, "", label);
    assert.equal(editor.field("status-detail").textContent, "Keep the basket on hold. The simulated receipts leave this group short.", label);
    assert.equal(editor.field("download").hidden, false, label);
  }
});

test("an inconsistent shortage exposes neither the expiry hint nor the receipt", async () => {
  const editor = await rehearseShortage((receipt) => {
    receipt.result.shortages[0].assignable_units = 2;
  });
  assert.equal(editor.field("status-hold").hidden, false);
  assert.match(editor.field("status-detail").textContent, /result could not be verified/);
  assert.equal(editor.field("expiry-recovery").hidden, true);
  assert.equal(editor.field("download").hidden, true);
});

test("rehearse-receipt accepts a matching purchase context with reordered object keys", async () => {
  const reordered = (_route, options) => {
    const request = JSON.parse(options.body);
    const base = makeEditedPayload(request);
    const reversedLead = Object.fromEntries(Object.entries(base.native_lead).reverse());
    const reversedRoot = Object.fromEntries(
      Object.entries({ ...base, native_lead: reversedLead }).reverse(),
    );
    return { ok: true, json: async () => reversedRoot };
  };
  const editor = bootEditor(null, {}, reordered);
  editor.field("quantity").value = "4";
  editor.field("arrival").value = "2026-12-12";
  editor.field("expiry").value = "2027-01-13";
  await editor.submit();
  assert.equal(editor.field("result").hidden, false);
  assert.equal(editor.field("download").hidden, false);
});

test("rehearse-receipt rejects divergent purchase context and clears any prior download on retry", async () => {
  const mutations = [
    ["supplier_name_changed", (p) => { p.native_lead.supplier_name = "Wrong Supplier"; }],
    ["supplier_id_changed", (p) => { p.native_lead.supplier_id = "SUP-WRONG"; }],
    ["shelf_life_verified_true", (p) => { p.native_lead.shelf_life_verified = true; }],
    ["expiry_cutoff_changed", (p) => { p.expiry_cutoff_exclusive = "2027-01-13"; }],
    ["announced_quantity_changed", (p) => { p.native_lead.quantity = 61; }],
    ["native_lead_missing", (p) => { delete p.native_lead; }],
    ["deficit_units_changed", (p) => { p.deficit_units = 5; }],
    ["ship_by_changed", (p) => { p.ship_by = "2026-12-23"; }],
    ["as_of_changed", (p) => { p.as_of = "2026-12-12"; }],
    ["lead_eta_changed", (p) => { p.native_lead.eta = "2026-12-12"; }],
  ];

  for (const [label, mutate] of mutations) {
    let call = 0;
    const editor = bootEditor(null, {}, (_route, options) => {
      call += 1;
      const request = JSON.parse(options.body);
      const payload = makeEditedPayload(request);
      if (call === 2) mutate(payload);
      return { ok: true, json: async () => payload };
    });

    // 1. Legitimate response establishes a downloadable receipt.
    editor.field("quantity").value = "4";
    editor.field("arrival").value = "2026-12-12";
    editor.field("expiry").value = "2027-01-13";
    await editor.submit();
    assert.equal(editor.field("result").hidden, false, `${label}: initial load should succeed`);
    assert.equal(editor.field("download").hidden, false, `${label}: initial download should show`);

    // 2. Retry returns a response whose purchase context diverges from the verified origin.
    editor.field("quantity").value = "5";
    await editor.submit();
    assert.equal(editor.field("result").hidden, true, `${label}: divergent response must hide result`);
    assert.equal(editor.field("download").hidden, true, `${label}: divergent response must clear prior download`);
  }
});

test("rehearse-receipt checks simulation body without hash and inputs_sha256 using caller crypto", async () => {
  const fakeCrypto = { subtle: { digest: async () => new ArrayBuffer(32) } };
  const calls = [];
  const editor = bootEditor(null, {}, blockedReceipt, {
    crypto: fakeCrypto,
    matchesDigest: async (body, expectedHex, cryptoProvider) => {
      calls.push({ body, expectedHex, cryptoProvider });
      return true;
    },
  });

  editor.field("quantity").value = "4";
  editor.field("arrival").value = "2026-12-12";
  editor.field("expiry").value = "2027-01-13";
  await editor.submit();

  assert.equal(calls.length, 2);
  assert.equal("simulation_sha256" in calls[0].body, false, "simulation body must exclude simulation_sha256");
  assert.equal(calls[0].expectedHex, "d".repeat(64));
  assert.equal(calls[0].cryptoProvider, fakeCrypto);

  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].body)), {
    order_id: "order-a",
    evidence_sha256: "b".repeat(64),
    inputs: { quantity: 4, arrival: "2026-12-12", expiry: "2027-01-13" },
  });
  assert.equal(calls[1].expectedHex, "c".repeat(64));
  assert.equal(calls[1].cryptoProvider, fakeCrypto);
  assert.equal(editor.field("result").hidden, false);
  assert.equal(editor.field("download").hidden, false);
});

test("rehearse-receipt blocks digest mismatch, helper error, or missing helper when Web Crypto is available", async () => {
  const fakeCrypto = { subtle: { digest: async () => new ArrayBuffer(32) } };
  const cases = [
    ["sim_digest_false", { crypto: fakeCrypto, matchesDigest: async () => false }],
    ["inputs_digest_false", {
      crypto: fakeCrypto,
      matchesDigest: (() => { let n = 0; return async () => (++n === 1); })(),
    }],
    ["helper_null_with_webcrypto", { crypto: fakeCrypto, matchesDigest: async () => null }],
    ["helper_throws", { crypto: fakeCrypto, matchesDigest: async () => { throw new Error("digest_err"); } }],
    ["helper_missing_with_webcrypto", { crypto: fakeCrypto }],
  ];

  for (const [label, extras] of cases) {
    const editor = bootEditor(null, {}, blockedReceipt, extras);
    editor.field("quantity").value = "4";
    editor.field("arrival").value = "2026-12-12";
    editor.field("expiry").value = "2027-01-13";
    await editor.submit();

    assert.equal(editor.field("result").hidden, true, `${label}: result must stay hidden`);
    assert.equal(editor.field("download").hidden, true, `${label}: download must stay hidden`);
    assert.match(editor.field("status").textContent, /Keep this basket on hold/, label);
  }
});

test("editing while matchesDigest is pending drops late digest result and allows a clean retry", async () => {
  const fakeCrypto = { subtle: { digest: async () => new ArrayBuffer(32) } };
  let releaseFirst;
  let callNum = 0;
  const editor = bootEditor(null, {}, blockedReceipt, {
    crypto: fakeCrypto,
    matchesDigest: () => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise((resolve) => { releaseFirst = () => resolve(true); });
      }
      return Promise.resolve(true);
    },
  });

  editor.field("quantity").value = "4";
  editor.field("arrival").value = "2026-12-12";
  editor.field("expiry").value = "2027-01-13";
  const firstRun = editor.submit();
  await new Promise(setImmediate);
  assert.equal(typeof releaseFirst, "function");
  assert.equal(editor.field("result").hidden, true);
  assert.equal(editor.field("download").hidden, true);

  // User edits while digest is still pending: late digest resolution must be dropped.
  editor.field("quantity").value = "5";
  editor.edit();
  releaseFirst();
  await firstRun;
  assert.equal(editor.field("result").hidden, true);
  assert.equal(editor.field("download").hidden, true);

  // Fresh retry succeeds cleanly.
  await editor.submit();
  assert.equal(editor.requests.length, 2);
  assert.equal(editor.field("result").hidden, false);
  assert.equal(editor.field("download").hidden, false);
});

test("without Web Crypto, matchesDigest returning null preserves compatibility", async () => {
  const calls = [];
  const editor = bootEditor(null, {}, blockedReceipt, {
    matchesDigest: async (_body, _hex, cryptoProvider) => {
      calls.push(cryptoProvider);
      return null;
    },
  });
  editor.field("quantity").value = "4";
  editor.field("arrival").value = "2026-12-12";
  editor.field("expiry").value = "2027-01-13";
  await editor.submit();
  assert.deepEqual(calls, [undefined, undefined]);
  assert.equal(editor.field("result").hidden, false);
  assert.equal(editor.field("download").hidden, false);
});

test("rehearse-receipt accepts zero quantity reallocate proposal with and without Web Crypto", async () => {
  const fakeCrypto = { subtle: { digest: async () => new ArrayBuffer(32) } };
  for (const extras of [{ crypto: fakeCrypto, matchesDigest: async () => true }, {}]) {
    const editor = bootEditor(null, {}, blockedReceipt, extras);
    editor.field("quantity").value = "0";
    editor.field("arrival").value = "2026-12-12";
    editor.field("expiry").value = "2027-01-13";
    await editor.submit();
    assert.equal(editor.field("result").hidden, false);
    assert.equal(editor.field("download").hidden, false);
  }
});

test("rehearse-receipt rejects swapped or altered sim.proposal even when matchesDigest returns true", async () => {
  const fakeCrypto = { subtle: { digest: async () => new ArrayBuffer(32) } };
  const swaps = [
    ["swapped_quantity_117", "4", (sim) => { sim.proposal.lot.quantity = 117; }],
    ["swapped_expiry_boundary", "4", (sim) => { sim.proposal.lot.expires_on = "2027-01-20"; }],
    ["swapped_arrival", "4", (sim) => { sim.proposal.lot.available_on = "2026-12-15"; }],
    ["swapped_sku", "4", (sim) => { sim.proposal.lot.sku = "PART999"; }],
    ["swapped_lot_id_scenario", "4", (sim) => { sim.proposal.lot.id = "hypothetical:order-a:minimum_receipt"; }],
    ["swapped_evidence_ref_shipment", "4", (sim) => { sim.proposal.evidence_ref = "hypothetical:ship-other:po-a:operator_receipt"; }],
    ["swapped_evidence_ref_po", "4", (sim) => { sim.proposal.evidence_ref = "hypothetical:ship-a:po-other:operator_receipt"; }],
    ["swapped_evidence_ref_scenario", "4", (sim) => { sim.proposal.evidence_ref = "hypothetical:ship-a:po-a:expiry_boundary"; }],
    ["reallocate_for_positive_qty", "4", (sim) => { sim.proposal = { kind: "reallocate" }; }],
    ["confirmed_receipt_for_zero_qty", "0", (sim) => {
      sim.proposal = {
        kind: "confirmed_receipt",
        evidence_ref: "hypothetical:ship-a:po-a:operator_receipt",
        lot: { id: "hypothetical:order-a:operator_receipt", sku: "PART001", quantity: 0, available_on: "2026-12-12", expires_on: "2027-01-13" },
      };
    }],
    ["extra_field_on_proposal", "4", (sim) => { sim.proposal.extra = true; }],
    ["extra_field_on_lot", "4", (sim) => { sim.proposal.lot.extra = 1; }],
    ["missing_proposal", "4", (sim) => { delete sim.proposal; }],
  ];

  for (const [label, qty, mutateSim] of swaps) {
    let call = 0;
    const editor = bootEditor(null, {}, (_route, options) => {
      call += 1;
      const request = JSON.parse(options.body);
      const payload = makeEditedPayload(request);
      if (call === 2) mutateSim(payload.scenario.simulation);
      return { ok: true, json: async () => payload };
    }, { crypto: fakeCrypto, matchesDigest: async () => true });

    // 1. Valid response establishes a downloadable receipt.
    editor.field("quantity").value = "4";
    editor.field("arrival").value = "2026-12-12";
    editor.field("expiry").value = "2027-01-13";
    await editor.submit();
    assert.equal(editor.field("result").hidden, false, `${label}: initial submit should succeed`);
    assert.equal(editor.field("download").hidden, false, `${label}: initial download should show`);

    // 2. Retry with a swapped proposal (even with valid digest) must block and clear prior download.
    editor.field("quantity").value = qty;
    await editor.submit();
    assert.equal(editor.field("result").hidden, true, `${label}: swapped proposal must hide result`);
    assert.equal(editor.field("download").hidden, true, `${label}: swapped proposal must clear prior download`);
    assert.match(editor.field("status").textContent, /Keep this basket on hold/, `${label}: must keep hold`);
  }
});

const SUGGESTED_COPY = "Suggested values. Change a field to test another receipt.";
const EDITED_COPY = "Your values. Run the simulation to check them.";
const PLAIN_DOWNLOAD = "Download simulation proof";

function receiptCopy(editor) {
  return {origin: editor.field("origin").textContent, scope: editor.field("scope").textContent,
    download: editor.field("download").textContent};
}

function setFields(editor, qty, arrivalDay = "2026-12-12", expiryDay = "2027-01-13") {
  editor.field("quantity").value = qty;
  editor.field("arrival").value = arrivalDay;
  editor.field("expiry").value = expiryDay;
}

const preResult = (origin) => ({origin, scope: "", download: PLAIN_DOWNLOAD});
const simulated = (qty) => ({origin: "Your simulated receipt · Qty " + qty, scope: "Your simulated receipt · Qty " + qty,
  download: "Download proof · Qty " + qty});

test("the origin line separates suggested, restored and date-only edited values before any result", () => {
  const storage = storageFixture();
  const editor = bootEditor(storage);
  assert.deepEqual(receiptCopy(editor), preResult(SUGGESTED_COPY));

  editor.field("expiry").value = "2027-01-20";
  editor.edit();
  assert.deepEqual(receiptCopy(editor), preResult(EDITED_COPY));
  assert.equal(editor.requests.length, 0);

  const restored = bootEditor(storage);
  assert.equal(restored.field("expiry").value, "2027-01-20");
  assert.deepEqual(receiptCopy(restored), preResult(EDITED_COPY));

  restored.field("expiry").value = "2027-01-13";
  restored.edit();
  assert.deepEqual(receiptCopy(restored), preResult(SUGGESTED_COPY), "typing the suggestion back is not an edit");

  restored.field("arrival").value = "2026-12-13";
  restored.edit();
  assert.deepEqual(receiptCopy(restored), preResult(EDITED_COPY), "an arrival-only change counts as an edit");
  restored.field("draft-reset").events.get("click")();
  assert.deepEqual(receiptCopy(restored), preResult(SUGGESTED_COPY));
});

test("blocked storage still reports suggested and edited values truthfully", () => {
  const denied = () => { throw new Error("Storage denied"); };
  const editor = bootEditor({getItem: denied, setItem: denied, removeItem: denied});
  assert.deepEqual(receiptCopy(editor), preResult(SUGGESTED_COPY));
  editor.field("quantity").value = "58";
  editor.edit();
  assert.equal(editor.field("draft-note").hidden, true);
  assert.deepEqual(receiptCopy(editor), preResult(EDITED_COPY));
});

test("a verified result names the requested quantity, never the announced one, and edits invalidate it", async () => {
  const editor = bootEditor(null, {}, blockedReceipt);
  setFields(editor, "4");
  editor.edit();
  await editor.submit();
  assert.equal(editor.requests[0].body.quantity, 4);
  assert.equal(editor.field("result").hidden, false);
  assert.deepEqual(receiptCopy(editor), simulated(4));
  assert.ok(!Object.values(receiptCopy(editor)).some((text) => text.includes("60")), "announced quantity is never shown");

  // A date-only change drops the simulated label before any request.
  editor.field("arrival").value = "2026-12-14";
  editor.edit();
  assert.deepEqual(receiptCopy(editor), preResult(EDITED_COPY));
  assert.equal(editor.field("download").hidden, true);

  // Running again labels the new request.
  editor.field("quantity").value = "5";
  await editor.submit();
  assert.deepEqual(receiptCopy(editor), simulated(5));

  // The expiry shortcut also invalidates the previous label.
  setFields(editor, "5", "2026-12-12", "2027-01-12");
  editor.edit();
  await editor.submit();
  assert.deepEqual(receiptCopy(editor), simulated(5));
  editor.field("expiry-next").events.get("click")();
  assert.deepEqual(receiptCopy(editor), preResult(EDITED_COPY));

  // Reset after a result goes back to the suggestion.
  await editor.submit();
  assert.deepEqual(receiptCopy(editor), simulated(5));
  editor.field("draft-reset").events.get("click")();
  assert.deepEqual(receiptCopy(editor), preResult(SUGGESTED_COPY));
});

test("zero quantity is labelled as Qty 0 after a verified reallocation", async () => {
  const editor = bootEditor(null, {}, blockedReceipt);
  setFields(editor, "0");
  editor.edit();
  await editor.submit();
  assert.equal(editor.field("result").hidden, false);
  assert.deepEqual(receiptCopy(editor), simulated(0));
});

test("a failure or unverified reply after a result removes the old label and keeps values", async () => {
  let call = 0;
  const editor = bootEditor(null, {}, (route, options) => {
    call += 1;
    if (call === 2) return busyResponse();
    const payload = makeEditedPayload(JSON.parse(options.body));
    if (call === 3) payload.scenario.simulation.proposal.lot.quantity = 117;
    return {ok: true, json: async () => payload};
  });
  setFields(editor, "4");
  editor.edit();
  await editor.submit();
  assert.deepEqual(receiptCopy(editor), simulated(4));

  await editor.submit();
  assert.match(editor.field("status").textContent, /Keep this basket on hold/);
  assert.equal(editor.field("download").hidden, true);
  assert.deepEqual(receiptCopy(editor), preResult(EDITED_COPY));

  await editor.submit();
  assert.match(editor.field("status").textContent, /could not be verified/);
  assert.deepEqual(receiptCopy(editor), preResult(EDITED_COPY), "a 117-unit reply to a 4-unit request is never labelled");
  assert.equal(editor.field("quantity").value, "4");
});

test("a late success after an edit never labels the edited form", async () => {
  let finish;
  const editor = bootEditor(null, {}, (route, options) => new Promise((resolve) => {
    finish = () => resolve({ok: true, json: async () => makeEditedPayload(JSON.parse(options.body))});
  }));
  setFields(editor, "4");
  editor.edit();
  const pending = editor.submit();
  editor.field("quantity").value = "6";
  editor.edit();
  finish();
  await pending;
  assert.equal(editor.field("result").hidden, true);
  assert.deepEqual(receiptCopy(editor), preResult(EDITED_COPY));
});

test("loading an order without the editable receipt clears every origin label", async () => {
  const editor = bootEditor(null, {editable_receipt_available: false});
  assert.deepEqual(receiptCopy(editor), preResult(""));

  // A page reload calls load(null) after a result: no stale label may survive it.
  const reloaded = bootEditor(null, {}, blockedReceipt);
  setFields(reloaded, "4");
  reloaded.edit();
  await reloaded.submit();
  assert.deepEqual(receiptCopy(reloaded), simulated(4));
  reloaded.sandbox.EditableReceipt.load(null);
  assert.deepEqual(receiptCopy(reloaded), preResult(""));
});

test("the copy uses the exact message keys and a numeric quantity for every language", async () => {
  const calls = [];
  const language = {message(element, source, values) {
    // Copied into this realm: the module's objects come from the vm context.
    calls.push({id: element.id, source, values: {...values}});
    element.textContent = source;
  }};
  const editor = bootEditor(null, {}, blockedReceipt, {language});
  setFields(editor, "4");
  editor.edit();
  await editor.submit();
  const last = (id) => calls.filter((call) => call.id === id).at(-1);
  assert.deepEqual(last("editable-receipt-origin"), {id: "editable-receipt-origin", source: "Your simulated receipt · Qty {qty}", values: {qty: 4}});
  assert.deepEqual(last("editable-receipt-scope"), {id: "editable-receipt-scope", source: "Your simulated receipt · Qty {qty}", values: {qty: 4}});
  assert.deepEqual(last("editable-receipt-download"), {id: "editable-receipt-download", source: "Download proof · Qty {qty}", values: {qty: 4}});
  const sources = new Set(calls.filter((call) => /-(origin|scope|download)$/.test(call.id)).map((call) => call.source));
  assert.deepEqual([...sources].sort(), ["", "Download proof · Qty {qty}", PLAIN_DOWNLOAD, EDITED_COPY,
    SUGGESTED_COPY, "Your simulated receipt · Qty {qty}"].sort());
});

test("older HTML without the origin and scope lines keeps the form, result and download working", async () => {
  const editor = bootEditor(null, {}, blockedReceipt,
    {missing: ["editable-receipt-origin", "editable-receipt-scope"]});
  setFields(editor, "4");
  editor.edit();
  await editor.submit();
  assert.equal(editor.field("result").hidden, false);
  assert.equal(editor.field("download").hidden, false);
  assert.equal(editor.field("download").textContent, "Download proof · Qty 4");
  assert.equal(editor.field("origin").textContent, "");
  assert.equal(editor.field("scope").textContent, "");
});

// Civil dates beside the native fields (IS50-DATAS-0103).
function languageStub(initial = "en") {
  let current = initial;
  return {
    getLanguage: () => current,
    set(next) { current = next; },
    message(element, source, values = {}) {
      element.textContent = source.replace(/\{([A-Za-z]+)\}/g, (token, key) => Object.hasOwn(values, key) ? String(values[key]) : token);
    },
  };
}

function civil(editor) {
  return ["arrival", "expiry"].map((name) => {
    const time = editor.field(name + "-civil");
    return [time.textContent, time.getAttribute("datetime")];
  });
}

function switchLanguage(editor, language, next) {
  language.set(next);
  editor.documentEvents.get("holidayrush:languagechange")();
}

test("each date label names the same ISO day in the app language, in UTC, for all four languages", () => {
  const language = languageStub();
  const editor = bootEditor(null, {}, blockedReceipt, {language});
  setFields(editor, "117", "2026-12-11", "2027-01-11");
  editor.edit();
  for (const [code, arrivalDay, expiryDay] of [
    ["en", "Dec 11, 2026", "Jan 11, 2027"],
    ["pt-BR", "11 de dez. de 2026", "11 de jan. de 2027"],
    ["es", "11 dic 2026", "11 ene 2027"],
    ["zh-Hans", "2026年12月11日", "2027年1月11日"],
  ]) {
    switchLanguage(editor, language, code);
    assert.deepEqual(civil(editor), [[arrivalDay, "2026-12-11"], [expiryDay, "2027-01-11"]], code);
  }
  // Year boundaries stay on the ISO day whatever the process time zone.
  setFields(editor, "4", "2026-12-31", "2027-01-01");
  editor.edit();
  assert.deepEqual(civil(editor), [["2026年12月31日", "2026-12-31"], ["2027年1月1日", "2027-01-01"]]);
  setFields(editor, "4", "2028-02-29", "2028-03-01");
  editor.edit();
  switchLanguage(editor, language, "en");
  assert.deepEqual(civil(editor), [["Feb 29, 2028", "2028-02-29"], ["Mar 1, 2028", "2028-03-01"]]);
});

test("civil dates follow load, restored draft, date-only edits, the expiry shortcut and reset", async () => {
  const storage = storageFixture();
  const language = languageStub("pt-BR");
  const editor = bootEditor(storage, {}, blockedReceipt, {language});
  assert.deepEqual(civil(editor), [["11 de dez. de 2026", "2026-12-11"], ["13 de jan. de 2027", "2027-01-13"]]);

  editor.field("arrival").value = "2026-12-12";
  editor.edit();
  assert.deepEqual(civil(editor)[0], ["12 de dez. de 2026", "2026-12-12"], "arrival-only edit");
  assert.deepEqual(civil(editor)[1], ["13 de jan. de 2027", "2027-01-13"]);

  const restored = bootEditor(storage, {}, blockedReceipt, {language});
  assert.deepEqual(civil(restored)[0], ["12 de dez. de 2026", "2026-12-12"], "restored draft");

  restored.field("expiry").value = "2027-01-12";
  restored.edit();
  await restored.submit();
  assert.equal(restored.field("expiry-next-action").hidden, false);
  restored.field("expiry-next").events.get("click")();
  assert.deepEqual(civil(restored)[1], ["13 de jan. de 2027", "2027-01-13"], "expiry shortcut");

  restored.field("arrival").value = "2026-12-20";
  restored.edit();
  restored.field("draft-reset").events.get("click")();
  assert.deepEqual(civil(restored), [["11 de dez. de 2026", "2026-12-11"], ["13 de jan. de 2027", "2027-01-13"]], "reset");
});

test("an empty, partial or impossible value clears the old civil text and datetime", () => {
  const editor = bootEditor(null, {}, blockedReceipt, {language: languageStub()});
  assert.equal(civil(editor)[1][0], "Jan 13, 2027");
  for (const value of ["", "2027-02-31", "2027-1-5", "20270113", "2027-01-13T00:00"]) {
    editor.field("expiry").value = value;
    editor.edit();
    assert.deepEqual(civil(editor)[1], ["", null], JSON.stringify(value));
    assert.deepEqual(civil(editor)[0], ["Dec 11, 2026", "2026-12-11"]);
  }
  // A picker that only reports on change still updates the label, without a request.
  editor.field("expiry").value = "2027-01-14";
  editor.field("form").events.get("change")();
  assert.deepEqual(civil(editor)[1], ["Jan 14, 2027", "2027-01-14"]);
  assert.equal(editor.requests.length, 0);
});

test("a language switch rewrites only the civil dates and keeps the result, status and download", async () => {
  const language = languageStub();
  const editor = bootEditor(null, {}, blockedReceipt, {language});
  setFields(editor, "4", "2026-12-11", "2027-01-11");
  editor.edit();
  await editor.submit();
  const before = ["result", "download", "status", "origin", "decision"].map((id) =>
    [editor.field(id).hidden, editor.field(id).textContent]);
  switchLanguage(editor, language, "zh-Hans");
  assert.deepEqual(civil(editor), [["2026年12月11日", "2026-12-11"], ["2027年1月11日", "2027-01-11"]]);
  assert.deepEqual(["result", "download", "status", "origin", "decision"].map((id) =>
    [editor.field(id).hidden, editor.field(id).textContent]), before);
  assert.equal(editor.requests.length, 1);
  assert.deepEqual(["quantity", "arrival", "expiry"].map((name) => editor.field(name).value), ["4", "2026-12-11", "2027-01-11"]);
});

test("without Intl, with a refused language or before year 1000 the label falls back to the ISO day", () => {
  const noIntl = bootEditor(null, {}, blockedReceipt, {language: languageStub(), Intl: undefined});
  assert.deepEqual(civil(noIntl), [["2026-12-11", "2026-12-11"], ["2027-01-13", "2027-01-13"]]);

  const refused = bootEditor(null, {}, blockedReceipt, {language: languageStub("not a tag!")});
  assert.deepEqual(civil(refused)[0], ["2026-12-11", "2026-12-11"]);

  const early = bootEditor(null, {}, blockedReceipt, {language: languageStub()});
  early.field("arrival").value = "0999-12-31";
  early.edit();
  assert.deepEqual(civil(early)[0], ["0999-12-31", "0999-12-31"]);

  // Without the language module the label uses English and still names the ISO day.
  const plain = bootEditor(null, {}, blockedReceipt);
  assert.deepEqual(civil(plain)[0], ["Dec 11, 2026", "2026-12-11"]);
});

test("older HTML without the time elements keeps every field, event and result working", async () => {
  const language = languageStub();
  const editor = bootEditor(null, {}, blockedReceipt,
    {language, missing: ["editable-receipt-arrival-civil", "editable-receipt-expiry-civil"]});
  setFields(editor, "4", "2026-12-11", "2027-01-11");
  editor.edit();
  editor.field("form").events.get("change")();
  switchLanguage(editor, language, "es");
  await editor.submit();
  assert.equal(editor.field("result").hidden, false);
  assert.equal(editor.field("download").hidden, false);
  assert.deepEqual(civil(editor), [["", null], ["", null]]);
});

// Change-only pickers (IS50-DATAS-0103B, qa/pilot-event.json): 117 units, expiry moved from 01/11 to the 01/10 cutoff.
const LEAD_117 = {native_lead: {...ORIGIN_CONTEXT.native_lead, quantity: 117}};
const DRAFT_KEY = "holiday-rush:receipt-draft:v1";

function receipt117(_route, options) {
  return {ok: true, json: async () => makeEditedPayload(JSON.parse(options.body), LEAD_117)};
}

function delayed117() {
  const pending = [];
  return {
    pending,
    handler: (_route, options) => new Promise((resolve) => pending.push(() => resolve(receipt117(_route, options)))),
  };
}

const pickerChange = (editor) => editor.field("form").events.get("change")();

function resultState(editor) {
  return {result: editor.field("result").hidden, download: editor.field("download").hidden,
    origin: editor.field("origin").textContent};
}

async function approved117(storage, handler = receipt117, language = languageStub("pt-BR")) {
  const editor = bootEditor(storage, LEAD_117, handler, {language});
  setFields(editor, "117", "2026-12-11", "2027-01-11");
  editor.edit();
  await editor.submit();
  return editor;
}

test("a change-only picker that moves expiry drops the old result and download and saves the new draft", async () => {
  const storage = storageFixture();
  const editor = await approved117(storage);
  assert.deepEqual(resultState(editor), {result: false, download: false, origin: "Your simulated receipt · Qty 117"});

  editor.field("expiry").value = "2027-01-10";
  pickerChange(editor);
  assert.deepEqual(resultState(editor), {result: true, download: true, origin: EDITED_COPY});
  assert.deepEqual(civil(editor)[1], ["10 de jan. de 2027", "2027-01-10"]);
  assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).values.expiry, "2027-01-10");
  assert.equal(bootEditor(storage, LEAD_117).field("expiry").value, "2027-01-10", "the restored draft keeps the new day");
  assert.equal(editor.requests.length, 1);
});

test("a change that only repeats the values keeps a good result and never cancels a pending simulation", async () => {
  const storage = storageFixture();
  const editor = await approved117(storage);
  pickerChange(editor);
  pickerChange(editor);
  assert.deepEqual(resultState(editor), {result: false, download: false, origin: "Your simulated receipt · Qty 117"});

  // input then change for the same edit: one reset, then the run completes despite the trailing change.
  const later = delayed117();
  const pending = bootEditor(storage, LEAD_117, later.handler, {language: languageStub("pt-BR")});
  setFields(pending, "117", "2026-12-11", "2027-01-12");
  pending.edit();
  pickerChange(pending);
  const run = pending.submit();
  pickerChange(pending);
  later.pending.shift()();
  await run;
  assert.equal(pending.requests.length, 1);
  assert.deepEqual(resultState(pending), {result: false, download: false, origin: "Your simulated receipt · Qty 117"});
});

test("a real change-only edit while a simulation is pending drops the late reply", async () => {
  const later = delayed117();
  const editor = bootEditor(null, LEAD_117, later.handler, {language: languageStub()});
  setFields(editor, "117", "2026-12-11", "2027-01-11");
  editor.edit();
  const run = editor.submit();
  editor.field("expiry").value = "2027-01-10";
  pickerChange(editor);
  later.pending.shift()();
  await run;
  assert.deepEqual(resultState(editor), {result: true, download: true, origin: EDITED_COPY});
  assert.equal(editor.field("status").textContent, "");
  assert.equal(editor.field("expiry").value, "2027-01-10");
});

test("a change-only edit of arrival or quantity also invalidates the result", async () => {
  for (const [name, value] of [["arrival", "2026-12-12"], ["quantity", "116"]]) {
    const storage = storageFixture();
    const editor = await approved117(storage);
    editor.field(name).value = value;
    pickerChange(editor);
    assert.deepEqual(resultState(editor), {result: true, download: true, origin: EDITED_COPY}, name);
    assert.equal(JSON.parse(storage.getItem(DRAFT_KEY)).values[name], value, name);
  }
});

test("after the expiry shortcut, reset or a language switch a repeated change changes nothing", async () => {
  const language = languageStub("pt-BR");
  const editor = bootEditor(null, LEAD_117, receipt117, {language});
  // Fixture cutoff 2027-01-12: an expiry on the cutoff offers the next day.
  setFields(editor, "117", "2026-12-11", "2027-01-12");
  editor.edit();
  await editor.submit();
  assert.equal(editor.field("expiry-next-action").hidden, false);
  editor.field("expiry-next").events.get("click")();
  const shortcutStatus = editor.field("status").textContent;
  assert.match(shortcutStatus, /2027-01-13/);
  pickerChange(editor);
  assert.equal(editor.field("status").textContent, shortcutStatus, "the shortcut message survives a repeated change");
  assert.equal(editor.focused(), editor.field("expiry").id);

  await editor.submit();
  assert.equal(editor.field("result").hidden, false);
  switchLanguage(editor, language, "zh-Hans");
  pickerChange(editor);
  assert.deepEqual(resultState(editor), {result: false, download: false, origin: "Your simulated receipt · Qty 117"});
  assert.deepEqual(civil(editor)[1], ["2027年1月13日", "2027-01-13"]);

  editor.field("draft-reset").events.get("click")();
  assert.deepEqual(resultState(editor), {result: true, download: true, origin: SUGGESTED_COPY});
  pickerChange(editor);
  assert.equal(editor.field("draft-reset").hidden, true);
  assert.deepEqual(resultState(editor), {result: true, download: true, origin: SUGGESTED_COPY});
  assert.equal(editor.requests.length, 2);
});

test("loaded, restored or reset values run without typing and survive a repeated change", async () => {
  const storage = storageFixture();
  const editor = bootEditor(storage, {}, blockedReceipt, {language: languageStub()});
  await editor.submit();
  assert.equal(editor.requests[0].body.quantity, 1, "suggested values, no input event");
  pickerChange(editor);
  assert.deepEqual(resultState(editor), {result: false, download: false, origin: "Your simulated receipt · Qty 1"});

  editor.field("quantity").value = "58";
  editor.edit();
  const restored = bootEditor(storage, {}, blockedReceipt, {language: languageStub()});
  await restored.submit();
  pickerChange(restored);
  assert.deepEqual(resultState(restored), {result: false, download: false, origin: "Your simulated receipt · Qty 58"});

  restored.field("draft-reset").events.get("click")();
  await restored.submit();
  pickerChange(restored);
  assert.deepEqual(resultState(restored), {result: false, download: false, origin: "Your simulated receipt · Qty 1"});
});

// Blocked receipt with a FEFO opportunity on other orders (IS50-LIMITE-0118, qa/sim10.json shape).
const PROTECTED_96 = Array.from({length: 96}, (_, index) => "p-" + String(index).padStart(3, "0"));
const REFERENCE_PLAN = "e".repeat(64);
const OPPORTUNITY = "Saved: {saved}. With this receipt, FEFO could cover {fefo} (+{extra} on other orders).";

function protectedIdentity(ids = PROTECTED_96) {
  return {scenarios: [{id: "minimum_receipt", simulation: {
    proposal: {lot: {quantity: 1, available_on: "2026-12-11", expires_on: "2027-01-13"}},
    protected_order_ids: ids, reference_plan_sha256: REFERENCE_PLAN,
  }}]};
}

function blockedWithFefo(change = () => {}, ids = PROTECTED_96) {
  return (_route, options) => {
    const payload = makeEditedPayload(JSON.parse(options.body));
    const saved = {complete_orders: 96, remaining_at_risk: 116453, target_complete: false};
    Object.assign(payload.scenario.simulation, {
      status: "blocked", reason: "The basket cannot be completed with eligible stock while keeping prior commitments.",
      before: {...saved}, after: {...saved},
      same_input_fefo: {complete_orders: 119, remaining_at_risk: 116216, target_complete: false},
      coverage_change_from_scenario: 23, coverage_change_vs_same_input_fefo: null,
      covered_by_candidate_only: [], covered_by_same_input_fefo_only: [], displaced_order_ids: [],
      recovered_order_ids: [], would_displace_order_ids: [], protected_order_ids: [...ids],
      reference_plan_sha256: REFERENCE_PLAN, result_plan_sha256: REFERENCE_PLAN,
    });
    change(payload.scenario.simulation, payload.scenario);
    return {ok: true, json: async () => payload};
  };
}

async function runBlocked(change, extras = {}, ids = PROTECTED_96) {
  const editor = bootEditor(null, protectedIdentity(ids), blockedWithFefo(change, ids), extras);
  setFields(editor, "117", "2026-12-11", "2027-01-10");
  editor.edit();
  await editor.submit();
  assert.equal(editor.field("result").hidden, false);
  return editor;
}

test("a blocked receipt states the saved plan and the FEFO gain on other orders with integer counts", async () => {
  const editor = await runBlocked();
  assert.equal(editor.field("orders-summary").textContent,
    "Saved: 96. With this receipt, FEFO could cover 119 (+23 on other orders).");
  // Risk, decision and hold are unchanged: nothing is applied or released.
  // IS50-RISCO-0248: the retained plan now names the bases of the risk figures.
  assert.equal(editor.field("risk-summary").textContent, "Without this receipt: 116453. FEFO with it: 116216.");
  assert.equal(editor.field("plan").textContent, "96 complete orders in the saved plan");
  assert.match(editor.field("status").textContent, /^Keep this basket on hold\./);
  assert.equal(editor.field("download").hidden, false);

  const one = await runBlocked((sim) => {
    sim.same_input_fefo.complete_orders = 97;
    sim.coverage_change_from_scenario = 1;
  });
  assert.equal(one.field("orders-summary").textContent,
    "Saved: 96. With this receipt, FEFO could cover 97 (+1 on other orders).", "same sentence for one order");

  // No order id is needed: the lists the API leaves empty when blocked can be absent.
  const noIds = await runBlocked((sim) => {
    delete sim.covered_by_candidate_only;
    delete sim.covered_by_same_input_fefo_only;
    delete sim.recovered_order_ids;
    delete sim.would_displace_order_ids;
  });
  assert.match(noIds.field("orders-summary").textContent, /\(\+23 on other orders\)/);
});

test("the opportunity uses the exact message key with integer values", async () => {
  const calls = [];
  const language = {message(element, source, values) {
    calls.push({id: element.id, source, values: {...values}});
    element.textContent = source;
  }};
  await runBlocked(() => {}, {language});
  const orders = calls.filter((call) => call.id === "editable-receipt-orders-summary").at(-1);
  assert.deepEqual(orders, {id: "editable-receipt-orders-summary", source: OPPORTUNITY,
    values: {saved: 96, fefo: 119, extra: 23}});
  assert.ok(Object.values(orders.values).every(Number.isSafeInteger));
});

test("any doubt about protection, counts, hashes, the basket or the gain keeps the plain sentence", async () => {
  const plain = "Saved plan: 96. FEFO with this receipt: 119.";
  const cases = [
    ["no gain", (sim) => { sim.same_input_fefo.complete_orders = 96; sim.coverage_change_from_scenario = 0; },
      "Saved plan: 96. FEFO with this receipt: 96."],
    ["fewer in FEFO", (sim) => { sim.same_input_fefo.complete_orders = 90; sim.coverage_change_from_scenario = -6; },
      "Saved plan: 96. FEFO with this receipt: 90."],
    ["basket complete in FEFO", (sim) => { sim.same_input_fefo.target_complete = true; }],
    ["result plan differs", (sim) => { sim.result_plan_sha256 = "0".repeat(64); }],
    ["result plan missing", (sim) => { delete sim.result_plan_sha256; }],
    ["before differs", (sim) => { sim.before.remaining_at_risk += 1; }],
    ["before missing", (sim) => { delete sim.before; }],
    ["count disagrees", (sim) => { sim.coverage_change_from_scenario = 22; }],
    ["count missing", (sim) => { delete sim.coverage_change_from_scenario; }],
    ["count as text", (sim) => { sim.coverage_change_from_scenario = "23"; }],
    ["compared vs FEFO", (sim) => { sim.coverage_change_vs_same_input_fefo = 0; }],
    ["displaced order", (sim) => { sim.displaced_order_ids = ["x"]; }],
    ["fractional FEFO", (sim) => { sim.same_input_fefo.complete_orders = 119.5; sim.coverage_change_from_scenario = 23.5; },
      "Saved plan: 96. FEFO with this receipt: 119.5."],
    ["unsafe FEFO", (sim) => {
      sim.same_input_fefo.complete_orders = Number.MAX_SAFE_INTEGER + 2;
      sim.coverage_change_from_scenario = Number.MAX_SAFE_INTEGER + 2 - 96;
    }, "Saved plan: 96. FEFO with this receipt: " + String(Number.MAX_SAFE_INTEGER + 2) + "."],
  ];
  for (const [label, change, expected = plain] of cases) {
    const editor = await runBlocked(change);
    assert.equal(editor.field("orders-summary").textContent, expected, label);
  }
  // Not every saved order protected: FEFO could drop an unprotected saved order, so "+extra" is unproven.
  const partial = PROTECTED_96.slice(0, 95);
  const editor = await runBlocked(() => {}, {}, partial);
  assert.equal(editor.field("orders-summary").textContent, plain, "95 protected of 96 saved");
  const duplicated = [...PROTECTED_96.slice(0, 95), PROTECTED_96[0]];
  const twice = await runBlocked(() => {}, {}, duplicated);
  assert.equal(twice.field("orders-summary").textContent, plain, "duplicated protected id");
  const repeated = [...PROTECTED_96, PROTECTED_96[0]];
  const extra = await runBlocked(() => {}, {}, repeated);
  assert.equal(extra.field("orders-summary").textContent, plain, "97 entries for 96 saved orders");
  const withTarget = [...PROTECTED_96.slice(0, 95), "order-a"];
  const target = await runBlocked(() => {}, {}, withTarget);
  assert.equal(target.field("orders-summary").textContent, plain, "basket among protected orders");
});

test("a recoverable receipt and a later edit keep their own sentences", async () => {
  const editor = await runBlocked((sim, scenario) => {
    // A recoverable result carries its verified dispatch comparison (empty exclusive lists here).
    Object.assign(scenario, {dispatch_impact_sha256: "a".repeat(64), dispatch_impact: {scenario_id: "operator_receipt",
      protected_count: 96, alternative_only: [], fefo_only: []}});
    Object.assign(sim, {status: "recoverable", reason: "The basket can be completed in simulation while preserving prior coverage.",
      result_plan_sha256: "f".repeat(64), coverage_change_from_scenario: 27, coverage_change_vs_same_input_fefo: 2});
    sim.after = {complete_orders: 125, remaining_at_risk: 116131, target_complete: true};
    sim.same_input_fefo = {complete_orders: 123, remaining_at_risk: 116159, target_complete: false};
  });
  // The harness stub of summarizeRecovery has no deltas, so only the existing recoverable path is checked here.
  assert.match(editor.field("orders-summary").textContent, /^125, /);
  assert.doesNotMatch(editor.field("orders-summary").textContent, /on other orders/);
  editor.field("expiry").value = "2027-01-12";
  editor.edit();
  assert.equal(editor.field("result").hidden, true);
});

// Recoverable trade by date in the first summary (IS50-TROCA-0233). Synthetic UUIDs only.
const {summarizeRecovery: realSummary} = require("../operator/recovery-quantity.js");
const TRADE = "{total} vs {fefo} FEFO (+{gain}). Proposal only · {added} on {addedDate}. FEFO only · {lost} on {lostDate}.";
const uuid = (n) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const TARGET_UUID = uuid(0xabc);
// Protected reservations are real UUIDs in production, so the trade fixtures use distinct synthetic UUIDs too.
const PROTECTED_UUID = Array.from({length: 96}, (_, i) => uuid(0x10000 + i));

// added and lost are [id, ship_by] pairs. targetRecovered puts the basket on the proposal side only.
function recoverableTrade({total = 125, fefo = 123, added, lost, targetRecovered = true, change = () => {},
  protectedIds = PROTECTED_UUID}) {
  const rows = (pairs) => pairs.map(([order_id, ship_by]) => ({order_id, ship_by}))
    .sort((a, b) => (a.ship_by + " " + a.order_id < b.ship_by + " " + b.order_id ? -1 : 1));
  return (_route, options) => {
    const payload = makeEditedPayload(JSON.parse(options.body));
    const alternative = rows(added);
    const fefoOnly = rows(lost);
    Object.assign(payload.scenario.simulation, {
      status: "recoverable", reason: "The basket can be completed in simulation while preserving prior coverage.",
      after: {complete_orders: total, remaining_at_risk: 116131, target_complete: true},
      same_input_fefo: {complete_orders: fefo, remaining_at_risk: 116159, target_complete: !targetRecovered},
      covered_by_candidate_only: alternative.map((row) => row.order_id),
      covered_by_same_input_fefo_only: fefoOnly.map((row) => row.order_id),
      protected_order_ids: [...protectedIds], reference_plan_sha256: REFERENCE_PLAN, result_plan_sha256: "f".repeat(64),
    });
    Object.assign(payload.scenario, {dispatch_impact_sha256: "a".repeat(64), dispatch_impact: {
      scenario_id: "operator_receipt", protected_count: 96, alternative_only: alternative, fefo_only: fefoOnly}});
    change(payload.scenario.simulation, payload.scenario);
    return {ok: true, json: async () => payload};
  };
}

async function runTrade(handler, extras = {}, protectedIds = PROTECTED_UUID) {
  const editor = bootEditor(null, {order_id: TARGET_UUID, ...protectedIdentity(protectedIds)}, handler,
    {summarizeRecovery: realSummary, ...extras});
  setFields(editor, "117", "2026-12-11", "2027-01-11");
  editor.edit();
  await editor.submit();
  return editor;
}

const REAL_SHAPE = {added: [[TARGET_UUID, "2026-12-20"], [uuid(1), "2026-12-20"], [uuid(2), "2026-12-20"]],
  lost: [[uuid(3), "2026-12-18"]]};

test("a recoverable gain shows the trade by date in the first summary, with unbroken display days matching the ISO days of the details", async () => {
  const editor = await runTrade(recoverableTrade(REAL_SHAPE));
  assert.equal(editor.field("result").hidden, false);
  assert.equal(editor.field("orders-summary").textContent,
    "125 vs 123 FEFO (+2). Proposal only · 3 on 2026\u201112\u201120. FEFO only · 1 on 2026\u201112\u201118.");
  // The details group the same orders under the same ISO days.
  assert.equal(editor.sandbox.document.getElementById("editable-dispatch-alt-summary").textContent,
    "3 orders. Earliest due 2026-12-20.");
  assert.equal(editor.sandbox.document.getElementById("editable-dispatch-fefo-summary").textContent,
    "1 order. Earliest due 2026-12-18.");
  assert.equal(editor.field("risk-summary").textContent, "116131, which is 28 fewer than FEFO.");
  assert.equal(editor.field("download").hidden, false);
});

test("the trade sentence follows other numbers and a basket that FEFO also covers", async () => {
  const added = Array.from({length: 6}, (_, i) => [uuid(10 + i), "2026-12-31"]);
  const lost = [[uuid(30), "2026-12-30"]];
  // 140 - 6 = 134 orders in both plans hold the 96 reservations and the basket that FEFO also covers.
  const editor = await runTrade(recoverableTrade({total: 140, fefo: 135, added, lost, targetRecovered: false}));
  assert.equal(editor.field("orders-summary").textContent,
    "140 vs 135 FEFO (+5). Proposal only · 6 on 2026\u201112\u201131. FEFO only · 1 on 2026\u201112\u201130.");

  // 110 - 2 = 108 shared orders hold the 96 reservations. The basket is on the proposal side.
  const year = await runTrade(recoverableTrade({total: 110, fefo: 109,
    added: [[TARGET_UUID, "2027-01-02"], [uuid(41), "2027-01-02"]], lost: [[uuid(42), "2026-12-31"]]}));
  assert.equal(year.field("orders-summary").textContent,
    "110 vs 109 FEFO (+1). Proposal only · 2 on 2027\u201101\u201102. FEFO only · 1 on 2026\u201112\u201131.");
});

test("the sentence uses the exact message key with numbers and ISO days", async () => {
  const calls = [];
  const language = {message(element, source, values) {
    calls.push({id: element.id, source, values: {...values}});
    element.textContent = source;
  }};
  await runTrade(recoverableTrade(REAL_SHAPE), {language});
  assert.deepEqual(calls.filter((call) => call.id === "editable-receipt-orders-summary").at(-1), {
    id: "editable-receipt-orders-summary", source: TRADE,
    values: {total: 125, fefo: 123, gain: 2, added: 3, addedDate: "2026\u201112\u201120", lost: 1, lostDate: "2026\u201112\u201118"}});
});

test("mixed or out-of-order dates, reserved or malformed ids and doubtful counts keep the previous summary", async () => {
  const previous = "125, which is 2 more than FEFO.";
  const cases = [
    ["mixed proposal dates", {added: [[TARGET_UUID, "2026-12-20"], [uuid(1), "2026-12-19"], [uuid(2), "2026-12-20"]],
      lost: REAL_SHAPE.lost}],
    ["mixed FEFO dates", {added: [...REAL_SHAPE.added, [uuid(4), "2026-12-20"]],
      lost: [[uuid(3), "2026-12-18"], [uuid(5), "2026-12-17"]]}],
    ["same day", {added: REAL_SHAPE.added, lost: [[uuid(3), "2026-12-20"]]}],
    ["FEFO later", {added: REAL_SHAPE.added, lost: [[uuid(3), "2026-12-21"]]}],
    ["no FEFO-only order", {total: 125, fefo: 122, added: REAL_SHAPE.added, lost: []}, "125, which is 3 more than FEFO."],
    // The same list on both sides passes inspect, but a reservation can never be a FEFO-only order.
    ["reserved order among the exclusive", {...REAL_SHAPE, protectedIds: [uuid(3), ...PROTECTED_UUID.slice(1)]}],
    ["id that is not a UUID", {added: [[TARGET_UUID, "2026-12-20"], ["x-1", "2026-12-20"], [uuid(2), "2026-12-20"]],
      lost: REAL_SHAPE.lost}],
    ["basket recovered but not on the proposal side", {added: [[uuid(7), "2026-12-20"], [uuid(1), "2026-12-20"],
      [uuid(2), "2026-12-20"]], lost: REAL_SHAPE.lost}],
    ["basket on the proposal side while FEFO also covers it", {...REAL_SHAPE, targetRecovered: false}],
  ];
  for (const [label, shape, expected = previous] of cases) {
    const editor = await runTrade(recoverableTrade(shape), {}, shape.protectedIds);
    assert.equal(editor.field("result").hidden, false, label);
    assert.equal(editor.field("orders-summary").textContent, expected, label);
  }
  // Without the real comparison (no coverage delta) the gain is not proven either.
  const stub = await runTrade(recoverableTrade(REAL_SHAPE), {summarizeRecovery: () => ({targetStatus: "recovered"})});
  assert.doesNotMatch(stub.field("orders-summary").textContent, /Proposal only/);
});

test("a tie keeps its own sentence and a gain without exclusive orders keeps the delta", async () => {
  const tie = await runTrade(recoverableTrade({total: 123, fefo: 123,
    added: [[TARGET_UUID, "2026-12-20"]], lost: [[uuid(3), "2026-12-18"]]}));
  assert.equal(tie.field("orders-summary").textContent, "123 each. 122 in common, 1 only in the proposal and 1 only in FEFO.");
  const plain = await runTrade(recoverableTrade({total: 125, fefo: 123, added: [], lost: [],
    change: (sim) => { sim.after.target_complete = true; }}));
  assert.equal(plain.field("orders-summary").textContent, "125, which is 2 more than FEFO.");
});

test("one sentence replaces the other across reruns, edits and a blocked result", async () => {
  const replies = [recoverableTrade(REAL_SHAPE),
    recoverableTrade({added: [[TARGET_UUID, "2026-12-20"], [uuid(1), "2026-12-19"], [uuid(2), "2026-12-20"]], lost: REAL_SHAPE.lost}),
    blockedWithFefo(() => {}, PROTECTED_UUID), recoverableTrade(REAL_SHAPE)];
  const editor = bootEditor(null, {order_id: TARGET_UUID, ...protectedIdentity(PROTECTED_UUID)},
    (route, options) => replies.shift()(route, options), {summarizeRecovery: realSummary});
  setFields(editor, "117", "2026-12-11", "2027-01-11");
  editor.edit();
  await editor.submit();
  assert.match(editor.field("orders-summary").textContent, /^125 vs 123 FEFO \(\+2\)/);
  await editor.submit();
  assert.equal(editor.field("orders-summary").textContent, "125, which is 2 more than FEFO.");
  await editor.submit();
  assert.equal(editor.field("orders-summary").textContent,
    "Saved: 96. With this receipt, FEFO could cover 119 (+23 on other orders).");
  editor.field("expiry").value = "2027-01-12";
  editor.edit();
  assert.equal(editor.field("result").hidden, true);
  editor.field("expiry").value = "2027-01-11";
  editor.edit();
  await editor.submit();
  assert.equal(editor.field("orders-summary").textContent,
    "125 vs 123 FEFO (+2). Proposal only · 3 on 2026\u201112\u201120. FEFO only · 1 on 2026\u201112\u201118.");
  assert.equal(editor.requests.length, 4);
});

test("reservations must be distinct UUIDs that fit in the orders both plans cover", async () => {
  const previous = (total, fefo) => total + ", which is " + (total - fefo) + " more than FEFO.";
  // Exclusive counts alone are plausible (3 - 1 = 2), but 98 - 3 = 95 shared orders cannot hold 96 reservations.
  const tight = await runTrade(recoverableTrade({...REAL_SHAPE, total: 98, fefo: 96}));
  assert.equal(tight.field("result").hidden, false);
  assert.equal(tight.field("orders-summary").textContent, previous(98, 96));

  // Exactly 96 shared orders: enough when the basket is proposal-only, one short when FEFO also covers it.
  const exact = await runTrade(recoverableTrade({...REAL_SHAPE, total: 99, fefo: 97}));
  assert.equal(exact.field("orders-summary").textContent,
    "99 vs 97 FEFO (+2). Proposal only · 3 on 2026\u201112\u201120. FEFO only · 1 on 2026\u201112\u201118.");
  const commonAdded = [[uuid(1), "2026-12-20"], [uuid(2), "2026-12-20"], [uuid(4), "2026-12-20"]];
  const common = await runTrade(recoverableTrade({total: 99, fefo: 97, added: commonAdded, lost: REAL_SHAPE.lost,
    targetRecovered: false}));
  assert.equal(common.field("orders-summary").textContent, previous(99, 97), "basket shared with FEFO does not fit");
  const commonRoom = await runTrade(recoverableTrade({total: 100, fefo: 98, added: commonAdded, lost: REAL_SHAPE.lost,
    targetRecovered: false}));
  assert.match(commonRoom.field("orders-summary").textContent, /^100 vs 98 FEFO \(\+2\)\. Proposal only/);

  const cases = [
    ["reservation id that is not a UUID", [...PROTECTED_UUID.slice(0, 95), "p-095"]],
    ["duplicated reservation", [...PROTECTED_UUID.slice(0, 95), PROTECTED_UUID[0]]],
    ["basket among the reservations", [...PROTECTED_UUID.slice(0, 95), TARGET_UUID]],
  ];
  for (const [label, protectedIds] of cases) {
    const editor = await runTrade(recoverableTrade({...REAL_SHAPE, protectedIds}), {}, protectedIds);
    assert.equal(editor.field("result").hidden, false, label);
    assert.equal(editor.field("orders-summary").textContent, previous(125, 123), label);
  }
  // A basket covered by both plans is still never a prior reservation.
  const reservedBasket = [...PROTECTED_UUID.slice(0, 95), TARGET_UUID];
  const shared = await runTrade(recoverableTrade({total: 125, fefo: 123, added: commonAdded, lost: REAL_SHAPE.lost,
    targetRecovered: false, protectedIds: reservedBasket}), {}, reservedBasket);
  assert.equal(shared.field("result").hidden, false);
  assert.equal(shared.field("orders-summary").textContent, previous(125, 123), "shared basket among the reservations");
});

test("keyboard focus on the draft reset clears a sticky header after the user reads the result", () => {
  const editor = bootEditor(null);
  const button = editor.field("draft-reset");
  const moves = [];
  editor.sandbox.window = {scrollBy: ({top, behavior}) => moves.push([top, behavior])};
  const focus = button.events.get("focus");
  function visit(visible, top, bottom) {
    button.matches = (selector) => selector === ":focus-visible" && visible;
    button.getBoundingClientRect = () => ({top});
    editor.sandbox.document.querySelector = () => bottom ? {getBoundingClientRect: () => ({bottom})} : null;
    focus();
  }
  visit(false, 5, 80);
  visit(true, 5, 0);
  visit(true, 88, 80);
  assert.deepEqual(moves, []);
  visit(true, 5, 80);
  assert.deepEqual(moves, [[-83, "instant"]]);
});

// Risk bases for a blocked receipt with the saved plan retained (IS50-RISCO-0248). Synthetic recut.
const RISK_KEY = "Without this receipt: {saved}. FEFO with it: {fefo}.";
const OLD_RISK_SUMMARY = "Saved plan: 116453. FEFO with this receipt: 116216.";
const OLD_RISK_DETAIL = "116453 units at risk, compared with 116216 under FEFO";

function riskTexts(editor) {
  return [editor.field("risk-summary").textContent, editor.field("risk").textContent];
}

async function runRisk(change, qty = "117", extras = {}) {
  const editor = bootEditor(null, protectedIdentity(), blockedWithFefo(change), extras);
  setFields(editor, qty, "2026-12-11", "2027-01-10");
  editor.edit();
  await editor.submit();
  assert.equal(editor.field("result").hidden, false);
  return editor;
}

test("a retained blocked plan names both risk bases in the summary and the detail", async () => {
  const editor = await runRisk();
  const both = "Without this receipt: 116453. FEFO with it: 116216.";
  assert.deepEqual(riskTexts(editor), [both, both]);
  // Orders, decision, hold, controls and the proof stay as they were.
  assert.equal(editor.field("orders-summary").textContent,
    "Saved: 96. With this receipt, FEFO could cover 119 (+23 on other orders).");
  assert.equal(editor.field("plan").textContent, "96 complete orders in the saved plan");
  assert.match(editor.field("status").textContent, /^Keep this basket on hold\./);
  assert.equal(editor.field("download").hidden, false);
  assert.equal(editor.field("submit-button").getAttribute("aria-disabled"), null);
  assert.equal(editor.requests.length, 1);
});

test("the risk key is exact, takes integers and computes no difference", async () => {
  const calls = [];
  const language = {message(element, source, values) {
    calls.push({id: element.id, source, values: {...values}});
    element.textContent = source;
  }};
  await runRisk(() => {}, "117", {language});
  for (const id of ["editable-receipt-risk-summary", "editable-receipt-risk"]) {
    assert.deepEqual(calls.filter((call) => call.id === id).at(-1),
      {id, source: RISK_KEY, values: {saved: 116453, fefo: 116216}}, id);
  }
  assert.ok(!calls.some((call) => Object.values(call.values).includes(237)), "no 237 difference anywhere");
});

test("the risk bases do not depend on an order advantage, a lower FEFO risk or a tie", async () => {
  const noGain = await runRisk((sim) => {
    sim.same_input_fefo.complete_orders = 96;
    sim.coverage_change_from_scenario = 0;
  });
  assert.deepEqual(riskTexts(noGain), Array(2).fill("Without this receipt: 116453. FEFO with it: 116216."));
  assert.equal(noGain.field("orders-summary").textContent, "Saved plan: 96. FEFO with this receipt: 96.");

  const higher = await runRisk((sim) => { sim.same_input_fefo.remaining_at_risk = 116500; });
  assert.deepEqual(riskTexts(higher), Array(2).fill("Without this receipt: 116453. FEFO with it: 116500."));

  const tie = await runRisk((sim) => { sim.same_input_fefo.remaining_at_risk = 116453; });
  assert.deepEqual(riskTexts(tie), Array(2).fill("Without this receipt: 116453. FEFO with it: 116453."));

  const one = await runRisk((sim) => {
    sim.after.remaining_at_risk = 0;
    sim.before.remaining_at_risk = 0;
    sim.same_input_fefo.remaining_at_risk = 1;
  }, "1");
  assert.deepEqual(riskTexts(one), Array(2).fill("Without this receipt: 0. FEFO with it: 1."));
});

test("zero quantity or an unproven retained plan keeps the previous risk texts", async () => {
  const cases = [
    ["result plan differs", (sim) => { sim.result_plan_sha256 = "0".repeat(64); }],
    ["result plan missing", (sim) => { delete sim.result_plan_sha256; }],
    ["result plan in another case", (sim) => { sim.result_plan_sha256 = "E".repeat(64); }],
    ["before differs", (sim) => { sim.before.complete_orders = 95; }],
    ["before missing", (sim) => { delete sim.before; }],
    ["displaced order", (sim) => { sim.displaced_order_ids = ["x"]; }],
    ["compared against FEFO", (sim) => { sim.coverage_change_vs_same_input_fefo = 0; }],
    ["risk as text", (sim) => { sim.after.remaining_at_risk = "116453"; sim.before.remaining_at_risk = "116453"; }],
    ["fractional FEFO risk", (sim) => { sim.same_input_fefo.remaining_at_risk = 116216.5; }],
    ["negative FEFO risk", (sim) => { sim.same_input_fefo.remaining_at_risk = -1; }],
  ];
  for (const [label, change] of cases) {
    const editor = await runRisk(change);
    const [summary, detail] = riskTexts(editor);
    assert.doesNotMatch(summary, /Without this receipt/, label);
    assert.doesNotMatch(detail, /Without this receipt/, label);
  }
  const plain = await runRisk((sim) => { sim.result_plan_sha256 = "0".repeat(64); });
  assert.deepEqual(riskTexts(plain), [OLD_RISK_SUMMARY, OLD_RISK_DETAIL]);

  // Zero units is a reallocation, not a receipt: no "without this receipt" base exists.
  const zero = await runRisk(() => {}, "0");
  assert.deepEqual(riskTexts(zero), [OLD_RISK_SUMMARY, OLD_RISK_DETAIL]);
});

test("risk texts follow edits and state changes without leaving an old label", async () => {
  const replies = [blockedWithFefo(), blockedWithFefo((sim) => { sim.result_plan_sha256 = "0".repeat(64); }),
    blockedWithFefo((sim) => { sim.same_input_fefo.remaining_at_risk = 116300; })];
  const editor = bootEditor(null, protectedIdentity(), (route, options) => replies.shift()(route, options));
  setFields(editor, "117", "2026-12-11", "2027-01-10");
  editor.edit();
  await editor.submit();
  assert.deepEqual(riskTexts(editor), Array(2).fill("Without this receipt: 116453. FEFO with it: 116216."));

  await editor.submit();
  assert.deepEqual(riskTexts(editor), [OLD_RISK_SUMMARY, OLD_RISK_DETAIL], "unproven plan replaces the label");

  editor.field("quantity").value = "116";
  editor.edit();
  assert.equal(editor.field("result").hidden, true, "edited inputs hide the old result");
  await editor.submit();
  assert.equal(editor.requests.at(-1).body.quantity, 116);
  assert.deepEqual(riskTexts(editor), Array(2).fill("Without this receipt: 116453. FEFO with it: 116300."));
});

test("IS50-DATAS-1440: recovery.html wires civil <time> labels for both second-shipment dates using existing classes", () => {
  const html = fs.readFileSync(path.join(__dirname, "../operator/recovery.html"), "utf8");
  for (const [suffix, labelText] of [
    ["second-arrival", "Second shipment arrival date"],
    ["second-expiry", "Second shipment expiry date"],
  ]) {
    const re = new RegExp(
      `<label\\s+for="editable-joint-receipt-${suffix}"\\s+class="editable-receipt-date-label">` +
      `<span\\s+data-i18n>${labelText}<\\/span>\\s+` +
      `<time\\s+id="editable-joint-receipt-${suffix}-civil"\\s+class="editable-receipt-civil"><\\/time><\\/label>`
    );
    assert.match(html, re, `missing civil <time> label for ${suffix}`);
  }
});

test("IS50-DATAS-1440: second-shipment civil dates reuse EditableReceipt.civilDay in UTC across load, input, change, invalid/empty, language switch (without invalidating receipt), and legacy markup", async () => {
  const jointSrc = fs.readFileSync(path.join(__dirname, "../operator/editable-joint-receipt.js"), "utf8");
  const firstSrc = fs.readFileSync(path.join(__dirname, "../operator/editable-receipt.js"), "utf8");

  function bootPaired(missing = []) {
    const nodes = new Map();
    const docListeners = new Map();
    let lang = "en";
    let focused = null;
    const el = (id) => {
      if (missing.includes(id)) return null;
      if (!nodes.has(id)) {
        const attrs = new Map();
        nodes.set(id, {
          id, value: "", textContent: "", hidden: true, open: false, events: new Map(),
          addEventListener(t, fn) { this.events.set(t, fn); },
          setAttribute: (k, v) => attrs.set(k, String(v)),
          removeAttribute: (k) => attrs.delete(k),
          getAttribute: (k) => attrs.get(k) ?? null,
          focus() { focused = id; },
          querySelector: () => el("submit-button"),
          reportValidity: () => true,
          replaceChildren() {},
          append() {},
          appendChild() {},
          get valueAsNumber() {
            return id.endsWith("-quantity") ? Number(this.value) : Date.parse(this.value);
          },
        });
      }
      return nodes.get(id);
    };
    const language = {
      getLanguage: () => lang,
      setLanguage(next) {
        lang = next;
        for (const fn of docListeners.get("holidayrush:languagechange") || []) fn();
      },
      message(target, source, values = {}) {
        target.textContent = source.replace(/\{([A-Za-z]+)\}/g, (p, k) => (Object.hasOwn(values, k) ? String(values[k]) : p));
      },
    };
    let nextFetch = busyResponse;
    const sandbox = {
      document: {
        getElementById: el,
        createElement: () => ({}),
        addEventListener(t, fn) {
          if (!docListeners.has(t)) docListeners.set(t, []);
          docListeners.get(t).push(fn);
        },
      },
      fetch: (...args) => nextFetch(...args),
      AbortController,
      Intl,
      RecoveryQuantity: { summarizeRecovery: () => ({ targetStatus: "neither" }) },
      HolidayRushLanguage: language,
    };
    // Load in the exact recovery.html order: editable-joint-receipt.js BEFORE editable-receipt.js
    vm.runInNewContext(jointSrc, sandbox);
    vm.runInNewContext(firstSrc, sandbox);
    assert.equal(typeof sandbox.EditableReceipt.civilDay, "function");
    return {
      el, sandbox, language,
      setFetch: (fn) => { nextFetch = fn; },
      focused: () => focused,
      input: () => el("editable-joint-receipt-form").events.get("input")(),
      change: () => el("editable-joint-receipt-form").events.get("change")(),
      submit: () => el("editable-joint-receipt-form").events.get("submit")({ preventDefault() {} }),
    };
  }

  const fixture = jointFixture();
  const app = bootPaired();
  app.sandbox.JointReceipt.load(fixture.data, fixture.source);

  const arrTime = app.el("editable-joint-receipt-second-arrival-civil");
  const expTime = app.el("editable-joint-receipt-second-expiry-civil");
  const arrInput = app.el("editable-joint-receipt-second-arrival");
  const expInput = app.el("editable-joint-receipt-second-expiry");

  // 1. Load shows ETA (2026-12-14) in UTC with year and keeps empty expiry blank
  assert.equal(arrTime.textContent, app.sandbox.EditableReceipt.civilDay("2026-12-14"));
  assert.match(arrTime.textContent, /2026/);
  assert.equal(arrTime.getAttribute("datetime"), "2026-12-14");
  assert.equal(expTime.textContent, "");
  assert.equal(expTime.getAttribute("datetime"), null);

  // 2. input and change update civil dates (including 2027-01-08 with full year)
  expInput.value = "2027-01-08";
  app.input();
  assert.equal(expTime.textContent, app.sandbox.EditableReceipt.civilDay("2027-01-08"));
  assert.match(expTime.textContent, /2027/);
  assert.equal(expTime.getAttribute("datetime"), "2027-01-08");

  expInput.value = "2027-01-07";
  app.change();
  assert.equal(expTime.textContent, app.sandbox.EditableReceipt.civilDay("2027-01-07"));
  assert.equal(expTime.getAttribute("datetime"), "2027-01-07");

  // 3. Invalid or empty date clears textContent and removes datetime
  for (const bad of ["", "2027-02-30", "not-a-date"]) {
    expInput.value = bad;
    app.input();
    assert.equal(expTime.textContent, "", `bad=${bad}`);
    assert.equal(expTime.getAttribute("datetime"), null, `bad=${bad}`);
  }

  // 4. Verified joint result survives language switch while both civil dates re-format in UTC without moving focus
  app.el("editable-joint-receipt-second-quantity").value = "2";
  expInput.value = "2027-01-08";
  app.input();
  app.setFetch(async (_route, opts) => {
    const req = JSON.parse(opts.body);
    return {
      ok: true, status: 200,
      json: async () => ({
        kind: "operator_joint_receipt", mode: "hypothetical", schema_version: 3, receipt_sha256: "d".repeat(64),
        reference: { order_id: fixture.source.order_id, sku: fixture.source.sku, evidence_sha256: fixture.source.evidence_sha256, scenario: fixture.data.scenario },
        inputs: { primary_quantity: req.primary_quantity, secondary: req.secondary },
        secondary_lead: fixture.data.joint_receipt_option,
        result: {
          status: "cohort_complete", cohort_order_ids: [fixture.source.order_id],
          protected_count: 1, protected_plan_sha256: "e".repeat(64),
          shortages: null, secondary_date_limits: null,
          allocation: [{ order_id: fixture.source.order_id, lot_id: "lot-1", quantity: 1 }],
        },
      }),
    };
  });
  await app.submit();
  assert.equal(app.el("editable-joint-receipt-result").hidden, false);
  assert.equal(app.el("editable-joint-receipt-download").hidden, false);
  const focusBefore = app.focused();

  for (const locale of ["pt-BR", "es", "zh-Hans", "en"]) {
    app.language.setLanguage(locale);
    assert.equal(arrTime.textContent, app.sandbox.EditableReceipt.civilDay("2026-12-14"), locale);
    assert.equal(expTime.textContent, app.sandbox.EditableReceipt.civilDay("2027-01-08"), locale);
    assert.equal(app.el("editable-joint-receipt-result").hidden, false, `${locale}: language switch must not invalidate receipt`);
    assert.equal(app.el("editable-joint-receipt-download").hidden, false, `${locale}: language switch must not hide download`);
    assert.equal(app.focused(), focusBefore, `${locale}: language switch must not move focus`);
  }

  // 5. Legacy markup without the two <time> nodes works without throwing
  const legacy = bootPaired([
    "editable-joint-receipt-second-arrival-civil",
    "editable-joint-receipt-second-expiry-civil",
  ]);
  legacy.sandbox.JointReceipt.load(fixture.data, fixture.source);
  legacy.el("editable-joint-receipt-second-expiry").value = "2027-01-08";
  legacy.input();
  legacy.change();
  legacy.language.setLanguage("pt-BR");
});

test("IS50-PERCURSO-1459: compact joint result puts decision/shortage and expiry-use action first, keeps downloads outside collapsed details, and preserves all IDs", () => {
  const html = fs.readFileSync(path.join(__dirname, "../operator/recovery.html"), "utf8");
  const resultStart = html.indexOf('id="editable-joint-receipt-result"');
  const detailsStart = html.indexOf('id="editable-joint-receipt-details"');
  const detailsEnd = html.indexOf("</details>", detailsStart);
  assert.ok(resultStart > 0 && detailsStart > resultStart && detailsEnd > detailsStart);
  const beforeDetails = html.slice(resultStart, detailsStart);
  const insideDetails = html.slice(detailsStart, detailsEnd);

  // Primary decision, shortages, expiry recovery, action button, window, and downloads stay outside collapsed details.
  for (const id of [
    "editable-joint-receipt-decision",
    "editable-joint-receipt-shortages",
    "editable-joint-receipt-expiry-recovery",
    "editable-joint-receipt-expiry-use",
    "editable-joint-receipt-window",
    "editable-joint-receipt-download",
    "editable-joint-receipt-handoff",
  ]) {
    assert.ok(beforeDetails.includes(`id="${id}"`), `${id} must stay directly visible before collapsed details`);
  }
  assert.ok(!beforeDetails.includes(" open"), "details panel must start collapsed");
  // Secondary summary, coverage, protected count, and assumptions list live inside collapsed details with preserved IDs.
  for (const id of [
    "editable-joint-receipt-summary",
    "editable-joint-receipt-coverage",
    "editable-joint-receipt-protected",
    "editable-joint-receipt-assumptions-heading",
    "editable-joint-receipt-assumptions",
  ]) {
    assert.ok(insideDetails.includes(`id="${id}"`), `${id} must be preserved inside collapsed details`);
  }
});

test("IS50-PERCURSO-1459: #editable-joint-receipt-expiry-use applies validated expiry without auto-submit, localizes across 4 languages, and blocks silent/invalid/complete/legacy misuse", async () => {
  const jointSrc = fs.readFileSync(path.join(__dirname, "../operator/editable-joint-receipt.js"), "utf8");
  const firstSrc = fs.readFileSync(path.join(__dirname, "../operator/editable-receipt.js"), "utf8");
  const messagesSrc = fs.readFileSync(path.join(__dirname, "../operator/messages.js"), "utf8");
  const langSrc = fs.readFileSync(path.join(__dirname, "../operator/language.js"), "utf8");

  function bootFull(missing = []) {
    const nodes = new Map();
    const docListeners = new Map();
    const requests = [];
    let focused = null;
    const el = (id) => {
      if (missing.includes(id)) return null;
      if (!nodes.has(id)) {
        const attrs = new Map();
        nodes.set(id, {
          id, isConnected: true, value: "", textContent: "", hidden: true, open: false, events: new Map(), dataset: {},
          addEventListener(t, fn) { this.events.set(t, fn); },
          setAttribute: (k, v) => attrs.set(k, String(v)),
          removeAttribute: (k) => attrs.delete(k),
          getAttribute: (k) => attrs.get(k) ?? null,
          hasAttribute: (k) => attrs.has(k),
          focus() { focused = id; },
          querySelector: () => el("submit-button"),
          reportValidity: () => true,
          replaceChildren() {},
          append() {},
          appendChild() {},
          get valueAsNumber() {
            return id.endsWith("-quantity") ? Number(this.value) : Date.parse(this.value);
          },
        });
      }
      return nodes.get(id);
    };
    let nextFetch = busyResponse;
    const sandbox = {
      window: { location: { search: "" }, setTimeout() {}, addEventListener() {} },
      document: {
        documentElement: el("html"),
        getElementById: el,
        createElement: () => ({ setAttribute() {}, hasAttribute: () => false }),
        querySelectorAll: (sel) => (sel.includes("[data-i18n-message]") ? [...nodes.values()].filter((n) => n.hasAttribute("data-i18n-message")) : []),
        addEventListener(t, fn) {
          if (!docListeners.has(t)) docListeners.set(t, []);
          docListeners.get(t).push(fn);
        },
        dispatchEvent(ev) {
          for (const fn of docListeners.get(ev.type) || []) fn(ev);
        },
      },
      localStorage: { getItem: () => null, setItem() {} },
      URLSearchParams,
      CustomEvent: class { constructor(type, detail) { this.type = type; this.detail = detail; } },
      fetch: (route, opts) => {
        requests.push(JSON.parse(opts.body));
        return nextFetch(route, opts);
      },
      AbortController,
      Intl,
      RecoveryQuantity: { summarizeRecovery: () => ({ targetStatus: "neither" }) },
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(messagesSrc, sandbox);
    vm.runInNewContext(langSrc, sandbox);
    vm.runInNewContext(jointSrc, sandbox);
    vm.runInNewContext(firstSrc, sandbox);
    return {
      el, sandbox, requests,
      setFetch: (fn) => { nextFetch = fn; },
      focused: () => focused,
      input: () => el("editable-joint-receipt-form").events.get("input")(),
      submit: () => el("editable-joint-receipt-form").events.get("submit")({ preventDefault() {} }),
      clickUse: () => el("editable-joint-receipt-expiry-use").events.get("click")(),
    };
  }

  const fixture = jointFixture();
  const makeShortageResp = (recovery) => async (_route, opts) => {
    const req = JSON.parse(opts.body);
    return {
      ok: true, status: 200,
      json: async () => ({
        kind: "operator_joint_receipt", mode: "hypothetical", schema_version: 3, receipt_sha256: "d".repeat(64),
        reference: { order_id: fixture.source.order_id, sku: fixture.source.sku, evidence_sha256: fixture.source.evidence_sha256, scenario: fixture.data.scenario },
        inputs: { primary_quantity: req.primary_quantity, secondary: req.secondary },
        secondary_lead: fixture.data.joint_receipt_option,
        result: {
          status: "cohort_shortage", allocation: null, cohort_order_ids: [fixture.source.order_id],
          protected_count: 1, protected_plan_sha256: "e".repeat(64),
          shortages: [{ sku: "PART004", required_units: 3, assignable_units: 1, shortfall_units: 2, first_short_date: "2026-12-24" }],
          secondary_date_limits: null,
          ...(recovery !== undefined ? { secondary_expiry_recovery: recovery } : {}),
        },
      }),
    };
  };

  const app = bootFull();
  app.sandbox.JointReceipt.load(fixture.data, fixture.source);
  const useBtn = app.el("editable-joint-receipt-expiry-use");
  assert.equal(useBtn.hidden, true);

  // 1. Valid shortage with recovery shows button in all 4 languages without em dashes
  app.el("editable-joint-receipt-second-quantity").value = "120";
  app.el("editable-joint-receipt-second-expiry").value = "2027-01-07";
  app.input();
  app.setFetch(makeShortageResp({ tested_expiry_day: "2027-01-07", earliest_completing_expiry_day: "2027-01-08" }));
  await app.submit();
  assert.equal(useBtn.hidden, false);
  for (const [locale, expected] of [
    ["en", /^Use .*2027 in simulation$/],
    ["pt-BR", /^Usar .*2027 na simulação$/],
    ["es", /^Usar .*2027 en la simulación$/],
    ["zh-Hans", /^在模拟中使用 .*2027.*$/],
  ]) {
    app.sandbox.HolidayRushLanguage.setLanguage(locale);
    assert.match(useBtn.textContent, expected, locale);
    assert.doesNotMatch(useBtn.textContent, /\u2014/);
  }
  app.sandbox.HolidayRushLanguage.setLanguage("en");

  // 2. Clicking button fills ONLY second-expiry, updates civil date, invalidates result, announces rerun, focuses submit, NO auto-submit
  const reqCountBefore = app.requests.length;
  app.clickUse();
  assert.equal(app.el("editable-joint-receipt-second-expiry").value, "2027-01-08");
  assert.equal(app.el("editable-joint-receipt-first-quantity").value, 58);
  assert.equal(app.el("editable-joint-receipt-second-quantity").value, "120");
  assert.equal(app.el("editable-joint-receipt-second-arrival").value, "2026-12-14");
  assert.equal(app.el("editable-joint-receipt-second-expiry-civil").getAttribute("datetime"), "2027-01-08");
  assert.equal(app.el("editable-joint-receipt-result").hidden, true);
  assert.equal(app.el("editable-joint-receipt-download").hidden, true);
  assert.equal(useBtn.hidden, true);
  assert.equal(app.el("editable-joint-receipt-status-detail").textContent, "Values changed. Keep the basket on hold and run the rehearsal again.");
  assert.equal(app.focused(), "editable-joint-receipt-submit");
  assert.equal(app.requests.length, reqCountBefore, "must NOT auto-submit");

  // 3. Silent field change blocks applying stale suggestion and invalidates instead
  app.el("editable-joint-receipt-second-expiry").value = "2027-01-07";
  app.input();
  await app.submit();
  assert.equal(useBtn.hidden, false);
  app.el("editable-joint-receipt-second-quantity").value = "1"; // silent mutation without input/change
  app.clickUse();
  assert.equal(app.el("editable-joint-receipt-second-expiry").value, "2027-01-07", "silent edit must prevent applying stale suggestion");
  assert.equal(useBtn.hidden, true);
  assert.equal(app.el("editable-joint-receipt-result").hidden, true);

  // 4. Invalid/absent recovery keeps button hidden
  app.el("editable-joint-receipt-second-quantity").value = "120";
  app.el("editable-joint-receipt-second-expiry").value = "2027-01-07";
  app.input();
  app.setFetch(makeShortageResp(undefined));
  await app.submit();
  assert.equal(useBtn.hidden, true);

  // 5. Legacy HTML without #editable-joint-receipt-expiry-use and #editable-joint-receipt-details works cleanly
  const legacy = bootFull(["editable-joint-receipt-expiry-use", "editable-joint-receipt-details"]);
  legacy.sandbox.JointReceipt.load(fixture.data, fixture.source);
  legacy.el("editable-joint-receipt-second-quantity").value = "120";
  legacy.el("editable-joint-receipt-second-expiry").value = "2027-01-07";
  legacy.input();
  legacy.setFetch(makeShortageResp({ tested_expiry_day: "2027-01-07", earliest_completing_expiry_day: "2027-01-08" }));
  await legacy.submit();
  assert.equal(legacy.el("editable-joint-receipt-result").hidden, false);
  assert.equal(legacy.el("editable-joint-receipt-download").hidden, false);
});

test("a verified partial simulation reconciles only units on the planned date and clears on edit", async () => {
  const crypto = {subtle: {}};
  const verified = {crypto, matchesDigest: async () => true};
  const editor = bootEditor(null, LEAD_117, receipt117, verified);
  for (const [qty, arrival, expiry, gap] of [
    ["70", "2026-12-11", "2027-01-13", 47],
    ["116", "2026-12-11", "2027-01-13", 1],
    ["117", "2026-12-11", "2027-01-13"],
    ["0", "2026-12-11", "2027-01-13"],
    ["70", "2026-12-12", "2027-01-13"],
    ["70", "2026-12-11", "2027-01-12"],
  ]) {
    setFields(editor, qty, arrival, expiry);
    editor.edit();
    assert.equal(editor.field("scope").textContent, "");
    await editor.submit();
    const {scope, origin, download} = receiptCopy(editor);
    assert.equal(origin, simulated(qty).origin);
    assert.equal(download, simulated(qty).download);
    assert.equal(scope, gap ?
      `Simulation · ${qty} of 117 units planned. Confirm the remaining ${gap} with Supplier A (SUP-A). Stock unchanged.` :
      simulated(qty).scope);
    assert.match(editor.field("status").textContent, /hold/);
  }
});

test("no supplier balance without verified inputs and simulation", async () => {
  for (const extras of [{}, {crypto: {subtle: {}}, matchesDigest: async () => false}]) {
    const editor = bootEditor(null, LEAD_117, receipt117, extras);
    setFields(editor, "70", "2026-12-11", "2027-01-13");
    editor.edit();
    await editor.submit();
    assert.doesNotMatch(editor.field("scope").textContent, /117|47|supplier/);
  }
});

test("a partial receipt names only the supplier bound to its shipment", async () => {
  async function scopeFor(changes, responseChanges = changes) {
    const lead = {native_lead: {...LEAD_117.native_lead, ...changes}};
    const response = {native_lead: {...LEAD_117.native_lead, ...responseChanges}};
    const editor = bootEditor(null, lead, (_route, options) => ({
      ok: true, json: async () => makeEditedPayload(JSON.parse(options.body), response),
    }), {crypto: {subtle: {}}, matchesDigest: async () => true});
    setFields(editor, "70", "2026-12-11", "2027-01-13");
    editor.edit();
    await editor.submit();
    return editor.field("scope").textContent;
  }
  const valid = {supplier_name: "Prairie Crunch Snacks", supplier_id: "SUP-0005"};
  const scope = await scopeFor(valid);
  assert.match(scope, /47 with Prairie Crunch Snacks \(SUP-0005\)/);
  assert.doesNotMatch(scope, /received|first|orders|131|126/i);
  for (const changes of [
    {supplier_name: " Supplier A"}, {supplier_name: "Supplier  A"},
    {supplier_name: "Supplier A\nCall SUP-OTHER"}, {supplier_name: "A\u202eB"},
    {supplier_name: "A\u200bB"}, {supplier_name: "A".repeat(61)},
    {supplier_name: null}, {supplier_id: ""}, {supplier_id: "SUP-A\n"},
    {supplier_id: "not an id"}, {supplier_name: "Supplier <B>"},
  ]) {
    assert.equal(await scopeFor(changes),
      "Simulation · 70 of 117 units planned. Confirm the remaining 47 with the supplier. Stock unchanged.");
  }
  for (const mismatch of [{supplier_id: "SUP-OTHER"}, {shipment_id: "other"}, {supplier_name: "Other"}]) {
    assert.equal(await scopeFor(valid, {...valid, ...mismatch}), "");
  }
});

const mixedTrade = {
  total: 131, fefo: 126,
  added: [20, 20, 20, 21, 22, 22, 22, 22, 22].map((day, i) =>
    [i ? uuid(i) : TARGET_UUID, "2026-12-" + day]),
  lost: [17, 18, 19, 19].map((day, i) => [uuid(i + 9), "2026-12-" + day]),
};
const mixedCrypto = {crypto: {subtle: {}}, matchesDigest: async () => true};

test("a verified net gain with mixed dates states the earlier FEFO trade in the first summary", async () => {
  const calls = [];
  const editor = await runTrade(recoverableTrade(mixedTrade), {
    ...mixedCrypto, matchesDigest: async (body, hex) => { calls.push({body, hex}); return true; },
  });
  assert.equal(editor.field("orders-summary").textContent,
    "131 vs 126 FEFO (+5). Proposal only · 9. FEFO only · 4 due earlier.");
  assert.equal(calls.length, 3);
  assert.equal(calls[2].hex, "a".repeat(64));
  assert.deepEqual(Object.keys(calls[2].body).sort(), ["dispatch_impact", "simulation_sha256"]);
  assert.equal(calls[2].body.simulation_sha256, "d".repeat(64));
  assert.equal(calls[2].body.dispatch_impact.fefo_only.length, 4);
  assert.equal((await runTrade(recoverableTrade(mixedTrade))).field("orders-summary").textContent,
    "131, which is 5 more than FEFO.");
  const oneSide = {...REAL_SHAPE, added: [...REAL_SHAPE.added.slice(0, 2), [uuid(2), "2026-12-21"]]};
  const one = await runTrade(recoverableTrade(oneSide), mixedCrypto);
  assert.equal(one.field("orders-summary").textContent,
    "125 vs 123 FEFO (+2). Proposal only · 3. FEFO only · 1 due earlier.");
});

test("a later or coincident FEFO deadline cannot be described as strictly earlier", async () => {
  for (const day of ["2026-12-20", "2026-12-22", "2027-01-01"]) {
    const lost = [...mixedTrade.lost.slice(0, 3), [uuid(12), day]];
    const editor = await runTrade(recoverableTrade({...mixedTrade, lost}), mixedCrypto);
    assert.equal(editor.field("result").hidden, false);
    assert.equal(editor.field("orders-summary").textContent, "131, which is 5 more than FEFO.");
  }
});

test("impact hash mismatch or indeterminate result blocks both summary and proof with Web Crypto", async () => {
  for (const answer of [false, null]) {
    for (const shape of [mixedTrade, REAL_SHAPE]) {
      const editor = await runTrade(recoverableTrade(shape), {
        ...mixedCrypto, matchesDigest: async (_body, hex) => hex === "a".repeat(64) ? answer : true,
      });
      assert.equal(editor.field("result").hidden, true);
      assert.equal(editor.field("download").hidden, true);
      assert.match(editor.field("status").textContent, /dispatch comparison could not be verified/);
    }
  }
});

test("a late dispatch digest cannot restore a stale summary after editing", async () => {
  let resolveImpact;
  const editor = bootEditor(null, {order_id: TARGET_UUID, ...protectedIdentity(PROTECTED_UUID)},
    recoverableTrade(mixedTrade), {...mixedCrypto, summarizeRecovery: realSummary,
      matchesDigest: async (_body, hex) => hex === "a".repeat(64)
        ? new Promise(resolve => { resolveImpact = resolve; }) : true});
  setFields(editor, "70", "2026-12-11", "2027-01-13");
  editor.edit();
  const checking = editor.submit();
  await new Promise(setImmediate);
  assert.equal(typeof resolveImpact, "function");
  editor.field("quantity").value = "71";
  editor.edit();
  resolveImpact(true);
  await checking;
  assert.equal(editor.field("result").hidden, true);
  assert.equal(editor.field("download").hidden, true);
});

test("a divergent joint receipt hash blocks the result, handoff and download", async () => {
  let seen = null;
  const editor = await rehearseShortage(() => {}, {
    crypto: {subtle: {}},
    matchesDigest: async (body, hash) => {
      seen = {body, hash};
      return false;
    },
  });
  assert.equal(seen.hash, "d".repeat(64));
  assert.equal(Object.hasOwn(seen.body, "receipt_sha256"), false);
  assert.match(editor.field("status-detail").textContent, /The rehearsal could not be verified for this case/);
  assert.equal(editor.field("expiry-recovery").hidden, true);
  assert.equal(editor.field("handoff").hidden, true);
  assert.equal(editor.field("download").hidden, true);
});

test("joint receipts cannot proceed with Web Crypto but no definite digest match", async () => {
  for (const matchesDigest of [undefined, async () => null, async () => { throw new TypeError("digest failed"); }]) {
    const editor = await rehearseShortage(undefined, { crypto: { subtle: {} }, matchesDigest });
    assert.equal(editor.field("result").hidden, true);
    assert.equal(editor.field("status-hold").hidden, false);
    assert.equal(editor.field("download").hidden, true);
    assert.match(editor.field("status-detail").textContent, /could not be verified/);
  }
});

test("a joint receipt check finishing after an edit cannot restore the earlier result", async () => {
  const editor = await rehearseShortage(undefined, { crypto: { subtle: {} }, matchesDigest: async () => true });
  assert.equal(editor.field("download").hidden, false);
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  editor.sandbox.RecoveryQuantity.matchesDigest = () => new Promise(resolve => {
    release = resolve;
    started();
  });
  const pending = editor.submit();
  await Promise.race([ready, pending.then(() => assert.fail("submit finished without a digest check"))]);
  assert.equal(editor.field("download").hidden, true);
  editor.field("second-quantity").value = "3";
  editor.edit();
  release(true);
  await pending;
  assert.equal(editor.field("result").hidden, true);
  assert.equal(editor.field("download").hidden, true);
  assert.equal(editor.field("handoff").hidden, true);
});
