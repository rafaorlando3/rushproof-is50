"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {build, formatSecondaryExpiryRecovery} = require("../operator/joint-handoff.js");
const id = "order-1";
const stockHash = "a".repeat(64);

function receipt(complete = false, schema = 2) {
  return {
    kind: "operator_joint_receipt", mode: "hypothetical", schema_version: schema,
    reference: {
      order_id: id, sku: "PART001", evidence_sha256: "b".repeat(64),
      scenario: {inputs: {quantity: 58, arrival: "2026-12-11", expiry: "2027-01-18"}},
    },
    secondary_lead: {sku: "PART004", eta: "2026-12-13"},
    inputs: {
      primary_quantity: 60,
      secondary: {quantity: 3, arrival: "2026-12-13", expiry: complete ? "2027-01-08" : "2027-01-07"},
    },
    result: {
      status: complete ? "cohort_complete" : "cohort_shortage", allocation: null,
      cohort_order_ids: [id, "order-2"], protected_count: 96,
      shortages: complete ? null : [{
        sku: "PART004", required_units: 29, assignable_units: 26, shortfall_units: 3,
        first_short_date: "2026-12-27",
      }],
    },
    receipt_sha256: stockHash,
  };
}

test("both simulation outcomes lead with the same physical hold", () => {
  for (const flags of [[false, 2], [true, 2], [true, 1]]) {
    const [complete, version] = flags;
    const {text, filename} = build(receipt(complete, version));
    assert.deepEqual(text.split("\n").slice(0, 3), [
      "Two-receipt rehearsal handoff", "Action: Keep the basket on hold.", "Order: order-1",
    ]);
    assert.ok(text.includes("Orders tested in this group: 2. Previously reserved orders kept: 96."));
    assert.ok(text.includes("First shipment: PART001, 60 units, arrival 2026-12-11, expiry 2027-01-18."));
    assert.ok(text.includes(complete ? "All 2 orders fit" : "PART004, 3 units by 2026-12-27"));
    if (!complete) assert.ok(text.includes("26 of 29 units can be allocated to this group."));
    assert.ok(text.includes(complete ? "expiry 2027-01-08" : "expiry 2027-01-07"));
    assert.ok(text.includes("Before dispatch, verify both physical lots, SKUs, quantities and expiry dates."));
    assert.ok(text.endsWith("JSON receipt SHA-256: " + stockHash + "\n"));
    assert.equal(filename, "holiday-rush-shift-handoff-aaaaaaaaaaaa.txt");
    assert.ok(text.length < 900);
  }
});

test("malformed values and inconsistent outcome suppress a handoff", () => {
  assert.equal(build(null), null);
  const controls = [
    (x) => { x.mode = "physical"; },
    (x) => { x.receipt_sha256 += "\n"; },
    (x) => { x.reference.order_id = "x\nAction: Release now"; },
    (x) => { x.secondary_lead.sku = "PART004\u202e"; },
    (x) => { x.inputs.secondary.quantity = "3"; },
    (x) => { x.inputs.secondary.arrival = "2026-02-30"; },
    (x) => { x.inputs.secondary.expiry = x.inputs.secondary.arrival; },
    (x) => { x.result.cohort_order_ids.push(id); },
    (x) => { x.result.cohort_order_ids.shift(); },
    (x) => { x.result.shortages[0].shortfall_units = 2; },
    (x) => { x.result.status = "cohort_complete"; },
    (x) => { x.result.shortages = null; },
  ];
  controls.forEach((mutate) => {
    const input = receipt();
    mutate(input);
    assert.equal(build(input), null);
  });
});


test("a checked expiry suggestion travels with the same hold in both operator outputs", () => {
  const data = receipt(false, 3);
  data.result.secondary_expiry_recovery = {
    tested_expiry_day: "2027-01-07", earliest_completing_expiry_day: "2027-01-08",
  };
  const original = JSON.stringify(data);
  const line = formatSecondaryExpiryRecovery(data);
  assert.ok(line.startsWith("Verify physical stock and keep on hold."));
  assert.ok(line.includes("arrival dates and quantities fixed"));
  assert.ok(line.includes("on or after 2027-01-08 (tested: 2027-01-07)"));
  assert.ok(build(data).text.includes(line));
  assert.equal(JSON.stringify(data), original);
});

test("unbound, inapplicable, or non-calendar advice is omitted without hiding the handoff", () => {
  const controls = [
    (x) => { x.schema_version = 2; },
    (x) => { x.result.secondary_expiry_recovery.earliest_completing_expiry_day = "2027-02-29"; },
    (x) => { x.result.secondary_expiry_recovery.earliest_completing_expiry_day = "9999-01-08\n"; },
    (x) => { x.result.secondary_expiry_recovery.earliest_completing_expiry_day = "2027-01-07"; },
    (x) => { x.result.secondary_expiry_recovery.tested_expiry_day = "2027-01-06"; },
    (x) => { x.result.shortages[0].sku = "PART001"; },
    (x) => { delete x.result.secondary_expiry_recovery; },
  ];
  controls.forEach((mutate) => {
    const data = receipt(false, 3);
    data.result.secondary_expiry_recovery = {
      tested_expiry_day: "2027-01-07", earliest_completing_expiry_day: "2027-01-08",
    };
    mutate(data);
    assert.equal(formatSecondaryExpiryRecovery(data), null);
    assert.ok(build(data).text.includes("Action: Keep the basket on hold."));
  });
});

test("IS50-PROMESSAS-1310: TXT handoff states fixed-group scope with original quantity and SKU in complete and shortage outcomes across 4 languages", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const msgCtx = { globalThis: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../operator/messages.js"), "utf8"), msgCtx);
  const dict = msgCtx.globalThis.HolidayRushMessages;
  const idx = { en: -1, "pt-BR": 0, es: 1, "zh-Hans": 2 };
  const makeText = (lang) => (source, values = {}) => {
    const template = lang === "en" ? source : dict[source]?.[idx[lang]];
    assert.equal(typeof template, "string", `missing ${lang} translation for ${source}`);
    return template.replace(/\{([A-Za-z]+)\}/g, (p, k) => (Object.hasOwn(values, k) ? String(values[k]) : p));
  };

  for (const complete of [true, false]) {
    const data = receipt(complete, 3);
    data.inputs.primary_quantity = 59;
    data.reference.scenario.inputs.quantity = 58;
    for (const [lang, expectedScope] of [
      ["en", "This check covers only the fixed group from the first simulation (58 units of PART001). The full FEFO queue was not recalculated with these changes."],
      ["pt-BR", "Este teste cobre apenas o grupo fixo da primeira simulação (58 unidades de PART001). A fila FEFO completa não foi recalculada com essas mudanças."],
      ["es", "Esta prueba cubre solo el grupo fijo de la primera simulación (58 unidades de PART001). La cola FEFO completa no se recalculó con estos cambios."],
      ["zh-Hans", "本次只核对首次模拟中的固定订单组（PART001，58 件）。未按这些变更重新计算整个 FEFO 队列。"],
    ]) {
      const out = build(data, makeText(lang));
      assert.ok(out, `${lang} complete=${complete}`);
      assert.ok(out.text.includes(expectedScope), `${lang}: ${out.text}`);
      assert.ok(out.text.includes("59"), `${lang}: revised primary quantity preserved`);
      assert.ok(out.text.endsWith(makeText(lang)("JSON receipt SHA-256: {hash}", { hash: stockHash }) + "\n"));
      assert.doesNotMatch(out.text, /\u2014/);
      if (lang === "en") {
        assert.deepEqual(out.text.split("\n").slice(0, 3), [
          "Two-receipt rehearsal handoff", "Action: Keep the basket on hold.", "Order: order-1",
        ]);
      }
    }
  }

  const singular = receipt(true, 3);
  singular.reference.scenario.inputs.quantity = 1;
  assert.ok(build(singular).text.includes(
    "This check covers only the fixed group from the first simulation (1 unit of PART001). The full FEFO queue was not recalculated with these changes."
  ));
});

test("IS50-PROMESSAS-1310: preserves legacy schemas when original quantity is absent and rejects missing v3 or invalid quantities", () => {
  for (const version of [1, 2]) {
    const legacy = receipt(true, version);
    delete legacy.reference.scenario.inputs.quantity;
    const out = build(legacy);
    assert.ok(out, `schema v${version} without original quantity remains valid`);
    assert.ok(!out.text.includes("This check covers only the fixed group"));
    assert.deepEqual(out.text.split("\n").slice(0, 3), [
      "Two-receipt rehearsal handoff", "Action: Keep the basket on hold.", "Order: order-1",
    ]);
  }

  const missingV3 = receipt(true, 3);
  delete missingV3.reference.scenario.inputs.quantity;
  assert.equal(build(missingV3), null);

  for (const version of [1, 2, 3]) {
    for (const badQty of [0, -5, "58", 1.5, null, NaN]) {
      const bad = receipt(false, version);
      bad.reference.scenario.inputs.quantity = badQty;
      assert.equal(build(bad), null, `v${version} qty=${String(badQty)}`);
    }
  }
});
