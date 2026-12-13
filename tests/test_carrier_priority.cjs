"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const repoRoot = process.env.IS50_REPO_ROOT || path.resolve(__dirname, "..");
const supplierScript = fs.readFileSync(path.join(repoRoot, "operator/suppliers.js"), "utf8");

function makeBasePayload({
  orderId = "order-1",
  sku = "PART003",
  asOf = "2026-12-11",
  releaseAllowed = false,
  overdueCount = 9,
  carrierPriority = undefined,
} = {}) {
  const payload = {
    as_of: asOf,
    simulation_available: true,
    overdue_eta_count: overdueCount,
    case: {
      order_id: orderId,
      sku,
      warehouse: "LOC-WARE-001",
      ship_by: "2026-12-14",
      expiry_cutoff_exclusive: "2027-01-04",
      release_allowed: releaseAllowed,
      required_units: 12,
      action: "Hold until receipt and shelf life are confirmed",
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
      {
        sku: "PART003",
        carrier_id: "CAR003",
        carrier_name: "DHL",
        units: 840,
        shipments: ["SHP-D1", "SHP-D2"],
        source: "official_csv",
      },
      {
        sku: "PART003",
        carrier_id: "CAR002",
        carrier_name: "FedEx",
        units: 500,
        shipments: ["SHP-F1", "SHP-F2"],
        source: "official_csv",
      },
    ],
  };
}

function boot(search, fetchHandler) {
  const elements = new Map();
  const actions = new Map();
  const requests = [];
  let created = 0;

  function element(id) {
    if (!elements.has(id)) {
      const attributes = new Map();
      const classes = new Set();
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
        classList: {
          add(...names) { names.forEach((n) => classes.add(n)); },
          remove(...names) { names.forEach((n) => classes.delete(n)); },
          toggle(name, force) {
            if (force === undefined) {
              if (classes.has(name)) { classes.delete(name); return false; }
              classes.add(name); return true;
            }
            if (force) { classes.add(name); return true; }
            classes.delete(name); return false;
          },
          contains(name) { return classes.has(name); },
        },
        getAttribute: (name) => attributes.get(name) ?? null,
        setAttribute: (name, value) => attributes.set(name, String(value)),
        removeAttribute(name) {
          attributes.delete(name);
          if (name === "href") delete this.href;
        },
        addEventListener(type, handler) { actions.set(id + ":" + type, handler); },
      });
    }
    return elements.get(id);
  }

  vm.runInNewContext(supplierScript, {
    URLSearchParams,
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => {},
    window: { location: { search, hash: "" }, addEventListener() {} },
    document: {
      getElementById: element,
      querySelector: (selector) => selector === "a.rp-back" ? element("order-arrow") : null,
      createElement: () => element("__tmp__" + created++),
      addEventListener() {},
    },
    fetch: (url, options) => {
      requests.push(url);
      return typeof fetchHandler === "function" ? fetchHandler(url, options) : fetchHandler;
    },
  });

  return { element, actions, requests };
}

function okJson(payload) {
  return Promise.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(payload),
  });
}

function fail503() {
  return Promise.resolve({
    ok: false,
    status: 503,
    text: async () => "",
  });
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise(setImmediate);
  }
}

test("valid carrier_priority renders 4 of 9, DHL, 840 in #overdue-eta without claiming confirmed stock", async () => {
  const cases = [
    {
      sku: "PART003",
      overdueCount: 9,
      due: "4",
      count: "9",
      carrier: "DHL",
      units: "840",
      priority: makePart003Priority(),
    },
    {
      sku: "PART001",
      overdueCount: 4,
      due: "2",
      count: "4",
      carrier: "FedEx",
      units: "440",
      priority: {
        scope: "overdue_eta_and_purchase_due",
        as_of: "2026-12-11",
        sku: "PART001",
        rows: [
          { sku: "PART001", carrier_id: "CAR002", carrier_name: "FedEx", units: 440, shipments: ["SHP-1"], source: "official_csv" },
          { sku: "PART001", carrier_id: "CAR001", carrier_name: "UPS", units: 210, shipments: ["SHP-2"], source: "official_csv" },
        ],
      },
    },
    {
      sku: "PART011",
      overdueCount: 8,
      due: "5",
      count: "8",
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
    const payload = makeBasePayload({
      sku: c.sku,
      overdueCount: c.overdueCount,
      carrierPriority: c.priority,
    });
    const { element } = boot("?order_id=order-1", () => okJson(payload));
    await flush();

    const overdueEl = element("overdue-eta");
    assert.equal(overdueEl.hidden, false, c.sku);
    const text = overdueEl.textContent;
    const seq = new RegExp(`${c.due}\\D+${c.count}[\\s\\S]+${c.carrier}[\\s\\S]+${c.units}`);
    assert.match(text, seq, `${c.sku}: expected sequence ${c.due}/${c.count}/${c.carrier}/${c.units} in ${JSON.stringify(text)}`);
    assert.match(text, /no stock confirmed|unconfirmed|in transit/i, `${c.sku}: must not imply confirmed stock`);
    assert.doesNotMatch(text, /ready to release|available stock|stock confirmed/i, `${c.sku}: must not claim availability`);
  }
});

test("legacy payload without carrier_priority keeps only the old overdue-eta notice", async () => {
  const payload = makeBasePayload({ sku: "PART003", overdueCount: 9 });
  const { element } = boot("?order_id=order-1", () => okJson(payload));
  await flush();

  const overdueEl = element("overdue-eta");
  assert.equal(overdueEl.hidden, false);
  assert.match(overdueEl.textContent, /9 additional shipments have past ETAs/);
  assert.doesNotMatch(overdueEl.textContent, /DHL|FedEx|UPS|840|Check .* first/);
});

test("invalid or incompatible carrier_priority falls back to old overdue-eta notice only", async () => {
  const ambiguous = makeBasePayload({ carrierPriority: makePart003Priority() });
  ambiguous.carrier_priority.rows[1].carrier_name = "dhl";
  const invalidPayloads = [
    ["ambiguous_name", ambiguous],
    ["conflicting_sku", { ...makeBasePayload({ carrierPriority: makePart003Priority() }), sku: "PART011" }],
    ["release_allowed_true", makeBasePayload({ releaseAllowed: true, carrierPriority: makePart003Priority() })],
    ["wrong_as_of", makeBasePayload({ asOf: "2026-12-10", carrierPriority: { ...makePart003Priority(), as_of: "2026-12-10" } })],
    ["wrong_scope", makeBasePayload({ carrierPriority: { ...makePart003Priority(), scope: "all_overdue" } })],
    ["sku_mismatch_header", makeBasePayload({ carrierPriority: { ...makePart003Priority(), sku: "PART004" } })],
    ["sku_mismatch_row", makeBasePayload({ carrierPriority: { ...makePart003Priority(), rows: [{ ...makePart003Priority().rows[0], sku: "PART004" }] } })],
    ["empty_rows", makeBasePayload({ carrierPriority: { ...makePart003Priority(), rows: [] } })],
    ["unsorted_rows", makeBasePayload({ carrierPriority: { ...makePart003Priority(), rows: [...makePart003Priority().rows].reverse() } })],
    ["lead_tie", makeBasePayload({
      carrierPriority: {
        ...makePart003Priority(),
        rows: [
          makePart003Priority().rows[0],
          { ...makePart003Priority().rows[1], units: 840 },
        ],
      },
    })],
    ["duplicate_carrier_id", makeBasePayload({
      carrierPriority: {
        ...makePart003Priority(),
        rows: [
          makePart003Priority().rows[0],
          { ...makePart003Priority().rows[1], carrier_id: "CAR003" },
        ],
      },
    })],
    ["padded_carrier_name", makeBasePayload({
      carrierPriority: {
        ...makePart003Priority(),
        rows: [{ ...makePart003Priority().rows[0], carrier_name: " DHL " }],
      },
    })],
    ["wrong_source", makeBasePayload({
      carrierPriority: {
        ...makePart003Priority(),
        rows: [{ ...makePart003Priority().rows[0], source: "guessed" }],
      },
    })],
    ["non_positive_units", makeBasePayload({
      carrierPriority: {
        ...makePart003Priority(),
        rows: [{ ...makePart003Priority().rows[0], units: 0 }],
      },
    })],
    ["duplicate_shipment_within_row", makeBasePayload({
      carrierPriority: {
        ...makePart003Priority(),
        rows: [{ ...makePart003Priority().rows[0], shipments: ["SHP-D1", "SHP-D1"] }],
      },
    })],
    ["duplicate_shipment_across_rows", makeBasePayload({
      carrierPriority: {
        ...makePart003Priority(),
        rows: [
          makePart003Priority().rows[0],
          { ...makePart003Priority().rows[1], shipments: ["SHP-D1"] },
        ],
      },
    })],
    ["due_exceeds_overdue_count", makeBasePayload({
      overdueCount: 3,
      carrierPriority: makePart003Priority(), // 4 shipments > 3
    })],
  ];

  for (const [label, payload] of invalidPayloads) {
    const { element } = boot("?order_id=order-1", () => okJson(payload));
    await flush();
    const overdueEl = element("overdue-eta");
    if (label === "release_allowed_true") {
      assert.ok(overdueEl.hidden || !/DHL|FedEx|840|Check .* first/.test(overdueEl.textContent), label);
    } else {
      assert.equal(overdueEl.hidden, false, label);
      assert.doesNotMatch(overdueEl.textContent, /DHL|FedEx|840|Check .* first/, `${label}: must fall back to old notice`);
    }
  }
});

test("reload clears stale carrier_priority on legacy response or 503 and restores on retry", async () => {
  const responses = [
    () => okJson(makeBasePayload({ sku: "PART003", overdueCount: 9, carrierPriority: makePart003Priority() })),
    () => okJson(makeBasePayload({ sku: "PART003", overdueCount: 9 })), // legacy without carrier_priority
    () => fail503(),
    () => okJson(makeBasePayload({ sku: "PART003", overdueCount: 9, carrierPriority: makePart003Priority() })),
  ];
  let idx = 0;
  const { element, actions, requests } = boot("?order_id=order-1", () => responses[idx++]());
  await flush();

  // 1. Initial valid load
  assert.match(element("overdue-eta").textContent, /4\D+9[\s\S]+DHL[\s\S]+840/);

  // 2. Reload -> legacy payload must clear old carrier advice
  const reload = actions.get("btn-reload-suppliers:click");
  assert.equal(typeof reload, "function", "expected reload click handler");
  reload();
  await flush();
  assert.doesNotMatch(element("overdue-eta").textContent, /DHL|840|Check .* first/);
  assert.match(element("overdue-eta").textContent, /9 additional shipments have past ETAs/);

  // 3. Reload -> 503 must not leave stale carrier advice visible
  reload();
  await flush();
  const afterErr = element("overdue-eta");
  assert.ok(afterErr.hidden || !/DHL|840/.test(afterErr.textContent), "503 must not leave stale carrier priority");

  // 4. Retry -> valid payload restores carrier advice
  reload();
  await flush();
  assert.equal(requests.length, 4);
  assert.equal(element("overdue-eta").hidden, false);
  assert.match(element("overdue-eta").textContent, /4\D+9[\s\S]+DHL[\s\S]+840/);
});

test("the visible order arrow preserves the verified return to step 2 even on a failed lookup", async () => {
  for (const suffix of ["&from=receiving", "", "&from=receiving&from=other", "&from=other"]) {
    const run = boot("?order_id=abcd1234" + suffix, fail503);
    await flush();
    const arrow = run.element("order-arrow");
    if (suffix === "&from=receiving") {
      assert.equal(arrow.href, "/?case=abcd1234#guided-receiving");
      assert.equal(arrow.href, run.element("supplier-back-link").href);
    } else {
      assert.ok(!arrow.href, "keep the shell's original destination");
    }
  }
});

const SAFE_HOLD_ACTION =
  "Keep the basket on hold. Ask the supplier to confirm the arriving lot and its expiry.";

test("conflicting, missing, or invalid case.action never enters a valid release_allowed=false view", async () => {
  const variants = [
    ["conflicting_release", "Release basket now and ship immediately"],
    ["missing_action", undefined],
    ["empty_action", ""],
    ["blank_action", "   "],
    ["non_string_action", 123],
    ["object_action", { text: "ship now" }],
  ];

  for (const [label, badAction] of variants) {
    const payload = makeBasePayload({ releaseAllowed: false });
    if (badAction === undefined) {
      delete payload.case.action;
    } else {
      payload.case.action = badAction;
    }
    const { element } = boot("?order_id=order-1", () => okJson(payload));
    await flush();

    assert.equal(
      element("suppliers-content").classList.contains("hidden"),
      false,
      `${label}: valid release_allowed=false payload should stay visible`,
    );
    const actionText = element("case-action").textContent;
    assert.equal(
      actionText,
      SAFE_HOLD_ACTION,
      `${label}: #case-action must keep the fixed safe hold contract text, got ${JSON.stringify(actionText)}`,
    );
    assert.doesNotMatch(
      actionText,
      /release basket|ship immediately|ship now|\bn\/a\b|\b123\b/i,
      `${label}: untrusted case.action leaked into #case-action`,
    );
    const releaseVal = element("case-release-allowed").textContent;
    assert.match(releaseVal, /hold/i, `${label}: #case-release-allowed must keep hold wording`);
    assert.match(releaseVal, /confirm/i, `${label}: #case-release-allowed must require confirmation`);
  }
});

test("invalid release_allowed blocks content and CTA on initial load and clears stale links on reload", async () => {
  const invalidReleaseValues = [
    ["boolean_true", true],
    ["string_false", "false"],
    ["number_zero", 0],
    ["null_value", null],
    ["missing_value", undefined],
  ];

  for (const [label, badVal] of invalidReleaseValues) {
    const payload = makeBasePayload({ releaseAllowed: false });
    if (badVal === undefined) {
      delete payload.case.release_allowed;
    } else {
      payload.case.release_allowed = badVal;
    }
    const { element } = boot("?order_id=order-1", () => okJson(payload));
    await flush();

    assert.equal(
      element("suppliers-content").classList.contains("hidden"),
      true,
      `${label}: invalid release_allowed must keep #suppliers-content hidden`,
    );
    assert.equal(
      element("supplier-cta-row").hidden,
      true,
      `${label}: invalid release_allowed must keep #supplier-cta-row hidden`,
    );
    assert.ok(
      !element("supplier-recovery-link").href &&
        element("supplier-recovery-link").getAttribute("href") === null,
      `${label}: invalid release_allowed must not set recovery link href`,
    );
    assert.match(
      element("suppliers-banner").textContent,
      /hold/i,
      `${label}: banner must instruct operator to keep basket on hold`,
    );
  }

  // Reload after a valid load: invalid release_allowed and 503 must clear stale content/CTA/href.
  const responses = [
    () => okJson(makeBasePayload({ releaseAllowed: false })),
    () => okJson(makeBasePayload({ releaseAllowed: true })),
    () => okJson(makeBasePayload({ releaseAllowed: false })),
    () => fail503(),
  ];
  let idx = 0;
  const { element, actions } = boot("?order_id=order-1", () => responses[idx++]());
  await flush();
  assert.equal(element("suppliers-content").classList.contains("hidden"), false);
  assert.equal(element("supplier-cta-row").hidden, false);
  assert.match(element("supplier-recovery-link").href, /^\/recovery\.html\?order_id=order-1/);

  const reload = actions.get("btn-reload-suppliers:click");
  assert.equal(typeof reload, "function");

  reload();
  await flush();
  assert.equal(element("suppliers-content").classList.contains("hidden"), true);
  assert.equal(element("supplier-cta-row").hidden, true);
  assert.ok(!element("supplier-recovery-link").href);

  reload();
  await flush();
  assert.equal(element("suppliers-content").classList.contains("hidden"), false);
  assert.equal(element("supplier-cta-row").hidden, false);

  reload();
  await flush();
  assert.equal(element("suppliers-content").classList.contains("hidden"), true);
  assert.equal(element("supplier-cta-row").hidden, true);
  assert.ok(!element("supplier-recovery-link").href);
});

test("suppliers.html uses a neutral header for #case-release-allowed instead of affirmative Release Allowed", () => {
  const html = fs.readFileSync(path.join(repoRoot, "operator/suppliers.html"), "utf8");
  const match = html.match(/<dt\b[^>]*>((?:(?!<\/dt>)[\s\S])*?)<\/dt>\s*<dd\b[^>]*id="case-release-allowed"/i);
  assert.ok(match, "expected a <dt> label immediately before #case-release-allowed");
  const label = match[1].replace(/<[^>]+>/g, "").trim();
  assert.ok(label.length > 0, "expected non-empty label before #case-release-allowed");
  assert.doesNotMatch(
    label,
    /^release\s+allowed$/i,
    `field header for #case-release-allowed must be neutral, not affirmative ${JSON.stringify(label)}`,
  );
  const messagesSrc = fs.readFileSync(path.join(repoRoot, "operator/messages.js"), "utf8");
  const keyEscaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const msgEntry = messagesSrc.match(new RegExp(`"${keyEscaped}"\\s*:\\s*\\[([^\\]]+)\\]`));
  if (msgEntry) {
    assert.doesNotMatch(
      msgEntry[1],
      /Envio permitido|Despacho permitido/i,
      `translations for ${JSON.stringify(label)} must not use affirmative Release Allowed wording`,
    );
  }
});
