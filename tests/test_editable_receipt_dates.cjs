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

  const recoveryQty = { summarizeRecovery: () => ({ targetStatus: "neither" }) };
  if (extras.matchesDigest !== undefined) {
    recoveryQty.matchesDigest = extras.matchesDigest;
  }
  const sandbox = {
    // extras.missing simulates older HTML without the newer elements.
    document: { getElementById: (id) => (extras.missing?.includes(id) ? null : element(id)), createElement: () => ({}) },
    fetch: async (route, options) => {
      requests.push({ route, body: JSON.parse(options.body) });
      return fetchHandler(route, options);
    },
    AbortController,
    sessionStorage,
    RecoveryQuantity: recoveryQty,
    ...(extras.crypto !== undefined ? { crypto: extras.crypto } : {}),
    ...(extras.language ? { HolidayRushLanguage: extras.language } : {}),
  };
  vm.runInNewContext(script, sandbox);
  load(sandbox);
  const field = (suffix) => element(name + "-" + suffix);
  return {
    field, requests, sandbox,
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

function bootJointEditor(fetchHandler, fixture = jointFixture()) {
  return bootEditorModule("editable-joint-receipt",
    (sandbox) => sandbox.JointReceipt.load(fixture.data, fixture.source), fetchHandler);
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
    let attemptedRender = false;
    reply({ ...busyResponse(), get ok() { attemptedRender = true; return ok; } });
    await operation;

    assert.equal(attemptedRender, false);
    assert.equal(editor.field("second-quantity").value, "3");
    assert.equal(editor.field("status-hold").hidden, true);
    assert.equal(editor.field("status-detail").textContent, "");
    assert.equal(editor.field("download").hidden, true);
    assert.equal(editor.field("submit").getAttribute("aria-disabled"), null);
  }
});

async function rehearseShortage(mutate = () => {}) {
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
  }, fixture);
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
