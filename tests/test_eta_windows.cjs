"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const repoRoot = path.resolve(__dirname, "..");
const supplierScript = fs.readFileSync(path.join(repoRoot, "operator/suppliers.js"), "utf8");

function makeShipments(count, startDay = "2026-12-11") {
  return Array.from({ length: count }, (_, i) => ({
    shipment_id: `SHP-UP-${i + 1}`,
    purchase_order_id: `PO-UP-${i + 1}`,
    supplier_id: "SUP-1",
    supplier_name: "Northwind",
    eta: startDay,
    quantity: 20,
    shelf_life_verified: false,
  }));
}

function makePayload({
  sku = "PART003",
  asOf = "2026-12-11",
  upcomingCount = 11,
  overdueCount = 9,
  carrierPriority = undefined,
} = {}) {
  const shipments = makeShipments(upcomingCount, asOf);
  const payload = {
    as_of: asOf,
    simulation_available: true,
    overdue_eta_count: overdueCount,
    case: {
      order_id: "order-1",
      sku,
      warehouse: "LOC-WARE-001",
      ship_by: "2026-12-14",
      expiry_cutoff_exclusive: "2027-01-04",
      release_allowed: false,
      required_units: 12,
      action: "Hold until receipt and shelf life are confirmed",
    },
    shipments,
    simulation_lead: shipments[0]
      ? {
          shipment_id: shipments[0].shipment_id,
          purchase_order_id: shipments[0].purchase_order_id,
          supplier_id: shipments[0].supplier_id,
        }
      : null,
    performance: { suppliers: [] },
  };
  if (carrierPriority !== undefined) {
    payload.carrier_priority = carrierPriority;
  }
  return payload;
}

function makePart003Priority() {
  return {
    scope: "overdue_eta_and_purchase_due",
    as_of: "2026-12-11",
    sku: "PART003",
    rows: [
      { sku: "PART003", carrier_id: "CAR003", carrier_name: "DHL", units: 840, shipments: ["SHP-D1", "SHP-D2"], source: "official_csv" },
      { sku: "PART003", carrier_id: "CAR002", carrier_name: "FedEx", units: 500, shipments: ["SHP-F1", "SHP-F2"], source: "official_csv" },
    ],
  };
}

function boot(payload) {
  const elements = new Map();
  let created = 0;
  function element(id) {
    if (!elements.has(id)) {
      const attributes = new Map();
      elements.set(id, {
        id,
        hidden: true,
        textContent: "",
        children: [],
        get firstChild() { return this.children[0] || null; },
        appendChild(c) { this.children.push(c); return c; },
        append(...children) { this.children.push(...children); },
        removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
        replaceChildren(...children) { this.children = [...children]; },
        classList: { add() {}, remove() {}, toggle() {} },
        getAttribute: (name) => attributes.get(name) ?? null,
        setAttribute: (name, value) => attributes.set(name, String(value)),
        removeAttribute: (name) => attributes.delete(name),
        addEventListener() {},
      });
    }
    return elements.get(id);
  }

  vm.runInNewContext(supplierScript, {
    URLSearchParams,
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => {},
    window: { location: { search: "?order_id=order-1", hash: "" }, addEventListener() {} },
    document: {
      getElementById: element,
      createElement: () => element("__tmp__" + created++),
      addEventListener() {},
    },
    fetch: () => Promise.resolve({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
    }),
  });
  return { element };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise(setImmediate);
  }
}

test("shipments count badge names both shipment count and dynamic snapshot cutoff date (day and month)", async () => {
  // Official cutoff 2026-12-11
  const runDec = boot(makePayload({ sku: "PART003", asOf: "2026-12-11", upcomingCount: 11, overdueCount: 9 }));
  await flush();
  const badgeDec = runDec.element("shipments-count-badge").textContent;
  assert.match(badgeDec, /\b11\b/, `badge must include shipment count 11: ${JSON.stringify(badgeDec)}`);
  assert.match(badgeDec, /(Dec\D+11|11\D+Dec|2026-12-11)/i,
    `badge must include snapshot cutoff day and month for 2026-12-11: ${JSON.stringify(badgeDec)}`);

  // Dynamic date check (2026-11-05) so hardcoded "Dec 11" fails
  const runNov = boot(makePayload({ sku: "PART001", asOf: "2026-11-05", upcomingCount: 6, overdueCount: 4 }));
  await flush();
  const badgeNov = runNov.element("shipments-count-badge").textContent;
  assert.match(badgeNov, /\b6\b/, `badge must include shipment count 6: ${JSON.stringify(badgeNov)}`);
  assert.match(badgeNov, /(Nov\D+0?5|0?5\D+Nov|2026-11-05)/i,
    `badge must derive cutoff date dynamically from payload.as_of (2026-11-05): ${JSON.stringify(badgeNov)}`);
});

test("overdue-eta carrier priority explicitly distinguishes other/separate past-ETA shipments and keeps 4 of 9 + DHL 840", async () => {
  const payload = makePayload({
    sku: "PART003",
    asOf: "2026-12-11",
    upcomingCount: 11,
    overdueCount: 9,
    carrierPriority: makePart003Priority(),
  });
  const { element } = boot(payload);
  await flush();

  const badge = element("shipments-count-badge").textContent;
  const overdueEl = element("overdue-eta");
  assert.equal(overdueEl.hidden, false);
  const text = overdueEl.textContent;

  // Keeps 4 of 9 and DHL 840 in sequence, without claiming arrival or confirmed stock
  assert.match(text, /\b4\D+\b9\b[\s\S]+\bDHL\b[\s\S]+\b840\b/,
    `must preserve 4, 9, DHL, 840 sequence: ${JSON.stringify(text)}`);
  assert.match(text, /\b(other|additional|separate)\b/i,
    `must distinguish past-ETA set as other/separate from the ${JSON.stringify(badge)} listed above: ${JSON.stringify(text)}`);
  assert.doesNotMatch(text, /\b(arrived|delivered|stock confirmed|ready to release)\b/i,
    `must not claim arrival or confirmed stock: ${JSON.stringify(text)}`);
  // Never sums disjoint windows (11 + 9 = 20)
  assert.doesNotMatch(badge, /\b20\b/);
  assert.doesNotMatch(text, /\b20\b/);
});

test("PART001 (6 and 4) and PART011 (9 and 8) keep ETA windows disjoint without summing", async () => {
  const cases = [
    {
      sku: "PART001",
      upcoming: 6,
      overdue: 4,
      sumForbidden: "10",
      due: "2",
      carrier: "FedEx",
      units: "440",
      priority: {
        scope: "overdue_eta_and_purchase_due",
        as_of: "2026-12-11",
        sku: "PART001",
        rows: [
          { sku: "PART001", carrier_id: "CAR002", carrier_name: "FedEx", units: 440, shipments: ["S1"], source: "official_csv" },
          { sku: "PART001", carrier_id: "CAR001", carrier_name: "UPS", units: 210, shipments: ["S2"], source: "official_csv" },
        ],
      },
    },
    {
      sku: "PART011",
      upcoming: 9,
      overdue: 8,
      sumForbidden: "17",
      due: "5",
      carrier: "FedEx",
      units: "490",
      priority: {
        scope: "overdue_eta_and_purchase_due",
        as_of: "2026-12-11",
        sku: "PART011",
        rows: [
          { sku: "PART011", carrier_id: "CAR002", carrier_name: "FedEx", units: 490, shipments: ["S1", "S2"], source: "official_csv" },
          { sku: "PART011", carrier_id: "CAR003", carrier_name: "DHL", units: 380, shipments: ["S3", "S4"], source: "official_csv" },
          { sku: "PART011", carrier_id: "CAR001", carrier_name: "UPS", units: 320, shipments: ["S5"], source: "official_csv" },
        ],
      },
    },
  ];

  for (const c of cases) {
    const { element } = boot(makePayload({
      sku: c.sku,
      asOf: "2026-12-11",
      upcomingCount: c.upcoming,
      overdueCount: c.overdue,
      carrierPriority: c.priority,
    }));
    await flush();

    const badge = element("shipments-count-badge").textContent;
    const overdue = element("overdue-eta").textContent;
    assert.match(badge, new RegExp(`\\b${c.upcoming}\\b`), c.sku);
    assert.match(badge, /(Dec\D+11|11\D+Dec|2026-12-11)/i, c.sku);
    assert.match(overdue, new RegExp(`\\b${c.due}\\D+\\b${c.overdue}\\b[\\s\\S]+\\b${c.carrier}\\b[\\s\\S]+\\b${c.units}\\b`), c.sku);
    assert.match(overdue, /\b(other|additional|separate)\b/i, c.sku);
    assert.doesNotMatch(badge, new RegExp(`\\b${c.sumForbidden}\\b`), `${c.sku}: badge must not sum disjoint windows`);
    assert.doesNotMatch(overdue, new RegExp(`\\b${c.sumForbidden}\\b`), `${c.sku}: overdue must not sum disjoint windows`);
  }
});

test("ETA window includes both boundaries and falls back for missing, invalid or out-of-range dates", async () => {
  for (const [cutoff, day, shipBy, valid] of [
    ["2026-12-11", "2026-12-11", "2026-12-14", true],
    ["2026-12-11", "2026-12-14", "2026-12-14", true],
    ["2026-12-11", "2026-12-15", "2026-12-14", false],
    ["2026-12-11", "2026-12-10", "2026-12-14", false],
    ["2026-12-11", "2026-12-14", null, false],
    [null, "2026-12-13", "2026-12-14", false],
    ["2026-11-18", "2026-11-31", "2026-12-14", false],
  ]) {
    const input = makePayload({ upcomingCount: 1, asOf: cutoff });
    input.case.ship_by = shipBy;
    input.shipments[0].eta = day;
    const { element } = boot(input);
    await flush();
    const label = element("shipments-count-badge").textContent;
    if (valid) assert.match(label, /^1 shipment .*Dec 11.*Dec 14$/);
    else assert.equal(label, "1 shipment");
  }
});
