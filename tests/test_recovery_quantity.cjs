// IS50-QUANTITY-A · Node contract tests for RecoveryQuantity.compare
// node:test + node:assert. Requires the real module at ../operator/recovery-quantity.js
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { compare, summarizeRecovery, verifiedAlternative } = require("../operator/recovery-quantity.js");

const ORDER = "order-a";
const SKU = "PART001";
const SNAP = "a".repeat(64);
const ETA = "2026-12-18";
const EXPIRY = "2027-01-18";
const SHIP = "SHIP-A";
const PO = "PO-A";

function sim({
  id,
  qty,
  status = "recoverable",
  before = { complete_orders: 1, remaining_at_risk: 5, target_complete: false },
  after = { complete_orders: 2, remaining_at_risk: 2, target_complete: true },
  fefo = { complete_orders: 1, remaining_at_risk: 5, target_complete: false },
  displaced = [],
  violations = [],
  protectedIds = ["PROT-1"],
  snapshot = SNAP,
  evidence = `hypothetical:${SHIP}:${PO}:${id}`,
  available_on = ETA,
  expires_on = EXPIRY,
  sku = SKU,
}) {
  return {
    id,
    title: id,
    origin: "hypothetical",
    simulation: {
      schema_version: 1,
      mode: "simulation",
      status,
      order_id: ORDER,
      proposal_kind: "confirmed_receipt",
      snapshot_sha256: snapshot,
      simulation_sha256: "b".repeat(64),
      proposal: {
        kind: "confirmed_receipt",
        evidence_ref: evidence,
        lot: { sku, quantity: qty, available_on, expires_on },
      },
      before,
      after: status === "blocked" ? { ...before, target_complete: false } : after,
      same_input_fefo: fefo,
      displaced_order_ids: displaced,
      violations,
      protected_order_ids: protectedIds,
    },
  };
}

function deck(overrides = {}) {
  const base = {
    order_id: ORDER,
    sku: SKU,
    ship_by: "2026-12-27",
    expiry_cutoff_exclusive: "2027-01-17",
    snapshot_sha256: SNAP,
    deficit_units: 4,
    native_lead: {
      shipment_id: SHIP,
      purchase_order_id: PO,
      eta: ETA,
      quantity: 12,
      shelf_life_verified: false,
    },
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4 }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  };
  return { ...base, ...overrides };
}

test("both recoverable, different quantities → success pair", () => {
  const r = compare(deck());
  assert.ok(r);
  assert.equal(r.minimum.id, "minimum_receipt");
  assert.equal(r.minimum.units, 4);
  assert.equal(r.full.id, "full_quantity");
  assert.equal(r.full.units, 12);
  assert.equal(r.minimum.status, "recoverable");
  assert.equal(r.full.status, "recoverable");
  assert.equal(typeof r.minimum.targetComplete, "boolean");
  assert.equal(typeof r.minimum.planOrders, "number");
  assert.equal(typeof r.minimum.fefoOrders, "number");
});

test("blocked to recoverable direction", () => {
  const d = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, status: "blocked" }),
      sim({ id: "full_quantity", qty: 12, status: "recoverable" }),
    ],
  });
  const r = compare(d);
  assert.ok(r);
  assert.equal(r.minimum.status, "blocked");
  assert.equal(r.minimum.targetComplete, false);
  assert.equal(r.full.status, "recoverable");
});

test("recoverable to blocked direction", () => {
  const d = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, status: "recoverable" }),
      sim({ id: "full_quantity", qty: 12, status: "blocked" }),
    ],
  });
  const r = compare(d);
  assert.ok(r);
  assert.equal(r.full.status, "blocked");
  assert.equal(r.full.targetComplete, false);
});

test("violation present → null", () => {
  const d = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, violations: ["partial"] }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  });
  assert.equal(compare(d), null);
});

test("displacement present → null", () => {
  const d = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, displaced: ["ORD-X"] }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  });
  assert.equal(compare(d), null);
});

test("uses each offer's own FEFO and keeps the effective blocked plan", () => {
  const d = deck({
    scenarios: [
      sim({id: "minimum_receipt", qty: 4,
        fefo: {complete_orders: 2, remaining_at_risk: 5, target_complete: false}}),
      sim({id: "full_quantity", qty: 12, status: "blocked",
        fefo: {complete_orders: 3, remaining_at_risk: 6, target_complete: true}}),
    ],
  });
  const original = structuredClone(d);
  const r = compare(d);
  assert.equal(r.minimum.fefoOrders, 2);
  assert.equal(r.full.fefoOrders, 3);
  assert.equal(r.full.planOrders, 1);
  assert.equal(r.full.unitsAtRisk, 5);
  assert.equal(r.full.targetComplete, false);
  assert.deepEqual(d, original);
});

test("incorrect snapshot → null", () => {
  const d = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, snapshot: "c".repeat(64) }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  });
  assert.equal(compare(d), null);
});

test("expiry / ETA divergence → null", () => {
  const d = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, expires_on: "2027-02-01" }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  });
  assert.equal(compare(d), null);
  const d2 = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, available_on: "2026-12-19" }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  });
  assert.equal(compare(d2), null);
});

test("evidence_ref points to other PO → null", () => {
  const d = deck({
    scenarios: [
      sim({ id: "minimum_receipt", qty: 4, evidence: "hypothetical:SHIP-A:PO-OTHER:minimum_receipt" }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  });
  assert.equal(compare(d), null);
});

test("missing full_quantity scenario → null", () => {
  const d = deck({
    scenarios: [sim({ id: "minimum_receipt", qty: 4 })],
  });
  assert.equal(compare(d), null);
});

test("equal quantities → null", () => {
  const d = deck({
    deficit_units: 12,
    scenarios: [
      sim({ id: "minimum_receipt", qty: 12 }),
      sim({ id: "full_quantity", qty: 12 }),
    ],
  });
  assert.equal(compare(d), null);
});

test("absent context → null", () => {
  assert.equal(compare(null), null);
  assert.equal(compare({}), null);
  assert.equal(compare({ scenarios: [] }), null);
});

test("blocked outcome cannot change the retained plan", () => {
  const d = deck({scenarios: [
    sim({id: "minimum_receipt", qty: 4}),
    sim({id: "full_quantity", qty: 12, status: "blocked"}),
  ]});
  d.scenarios[1].simulation.after.remaining_at_risk += 1;
  assert.equal(compare(d), null);
});

test("cannot pair different protected orders or original plans", () => {
  const first = deck();
  first.scenarios[1].simulation.protected_order_ids = ["OTHER"];
  assert.equal(compare(first), null);
  const second = deck();
  second.scenarios[1].simulation.before.complete_orders += 1;
  assert.equal(compare(second), null);
});

test("cannot present a quantity tied to verified stock", () => {
  const d = deck();
  d.native_lead.shelf_life_verified = true;
  assert.equal(compare(d), null);
});

function outcome(target_complete, complete_orders, remaining_at_risk) {
  return {target_complete, complete_orders, remaining_at_risk};
}

test("same-receipt comparison keeps target, coverage and expiry risk independent", () => {
  const pairs = [
    [outcome(true, 97, 116450), outcome(false, 97, 116437), "recovered", 0, 13],
    [outcome(true, 142, 115994), outcome(false, 139, 115941), "recovered", 3, 53],
    [outcome(true, 125, 116157), outcome(false, 123, 116159), "recovered", 2, -2],
    [outcome(false, 96, 116453), outcome(false, 98, 116428), "neither", -2, 25],
    [outcome(false, 3, 2), outcome(true, 4, 2), "fefo-only", -1, 0],
    [outcome(true, 97, 116437), outcome(true, 97, 116437), "both", 0, 0],
  ];
  for (const [after, same_input_fefo, targetStatus, coverageDelta, riskDelta] of pairs) {
    assert.deepEqual(summarizeRecovery({after, same_input_fefo}), {targetStatus, coverageDelta, riskDelta});
  }
});

test("presentation comparison accepts measured zero and rejects missing or malformed values", () => {
  const zero = outcome(false, 0, 0);
  assert.deepEqual(summarizeRecovery({after: zero, same_input_fefo: zero}),
    {targetStatus: "neither", coverageDelta: 0, riskDelta: 0});
  for (const fefo of [undefined, outcome("false", 0, 0), outcome(false, "0", 0), outcome(false, 0, -1),
    outcome(false, 0.5, 0), outcome(false, 0, undefined), outcome(false, Number.MAX_SAFE_INTEGER + 1, 0)]) {
    assert.equal(summarizeRecovery({after: zero, same_input_fefo: fefo}), null);
  }
});


function alternativeDeck() {
  const baseline = outcome(false, 3, 6);
  const full = sim({id: "full_quantity", qty: 12, status: "blocked", fefo: baseline});
  const alternative = sim({id: "coverage_repair", qty: 12, after: outcome(true, 4, 5), fefo: {...baseline}});
  alternative.simulation.simulation_sha256 = "d".repeat(64);
  for (const entry of [full, alternative]) {
    entry.simulation.proposal.lot.id = `hypothetical:${ORDER}:full_quantity`;
    entry.simulation.reference_plan_sha256 = "e".repeat(64);
  }
  return deck({evidence_sha256: "c".repeat(64), scenarios: [sim({id: "minimum_receipt", qty: 4}), full, alternative]});
}

test("featured alternative uses the same announced receipt, comparator and reservations", () => {
  assert.deepEqual(verifiedAlternative(alternativeDeck()), {planOrders: 4, fefoOrders: 3, riskDelta: -1});
  const higherRisk = alternativeDeck();
  higherRisk.scenarios[2].simulation.after.remaining_at_risk = 9;
  assert.deepEqual(verifiedAlternative(higherRisk), {planOrders: 4, fefoOrders: 3, riskDelta: 3});
  delete higherRisk.scenarios[2].simulation.after.remaining_at_risk;
  assert.equal(verifiedAlternative(higherRisk), null);
  const tie = alternativeDeck();
  tie.scenarios[2].simulation.after.complete_orders = 3;
  assert.deepEqual(verifiedAlternative(tie), {planOrders: 3, fefoOrders: 3, riskDelta: -1});
  tie.scenarios[2].simulation.after.remaining_at_risk = 6;
  assert.equal(verifiedAlternative(tie), null);
  const bothCoverTarget = alternativeDeck();
  for (const entry of bothCoverTarget.scenarios.slice(1)) entry.simulation.same_input_fefo.target_complete = true;
  assert.deepEqual(verifiedAlternative(bothCoverTarget), {planOrders: 4, fefoOrders: 3, riskDelta: -1});
});

test("featured alternative rejects changed input, reordered identities, invalid dates and earlier displacement", () => {
  for (const mutate of [
    (d, a) => { a.order_id = "other"; },
    (d, a) => { a.proposal.lot.quantity = 13; },
    (d, a) => { a.proposal.lot.id = `hypothetical:${ORDER}:somewhere-else`; },
    (d, a) => { a.proposal.lot.expires_on = "2027-02-29"; },
    (d, a) => { a.proposal.lot.expires_on = "2027-01-17"; },
    (d, a) => { a.reference_plan_sha256 = "f".repeat(64); },
    (d, a) => { a.simulation_sha256 = "invalid"; },
    (d, a) => { a.simulation_sha256 = d.scenarios[1].simulation.simulation_sha256; },
    (d, a) => { d.evidence_sha256 = "invalid"; },
    (d, a) => { d.scenarios[1].simulation.proposal.lot.id = a.proposal.lot.id = "actual-stock-lot"; },
    (d, a) => {
      for (const entry of d.scenarios) entry.simulation.proposal.lot.expires_on = d.expiry_cutoff_exclusive;
    },
    (d, a) => { a.protected_order_ids = ["other-reservation"]; },
    (d, a) => { a.displaced_order_ids = ["earlier"]; },
    (d, a) => { a.mode = "dispatch"; },
    (d, a) => { a.after.target_complete = false; },
    (d, a) => { delete a.same_input_fefo; },
    (d, a) => { a.same_input_fefo.complete_orders = 2; },
    (d, a) => { d.scenarios.push(d.scenarios[2]); },
  ]) {
    const sample = alternativeDeck();
    mutate(sample, sample.scenarios[2].simulation);
    assert.equal(verifiedAlternative(sample), null);
  }
});
