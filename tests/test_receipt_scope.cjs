"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "operator/recovery.html"), "utf8");
const css = fs.readFileSync(path.join(root, "operator/recovery.css"), "utf8");
const messagesSource = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");

function loadMessages() {
  const sandbox = {};
  vm.runInNewContext(messagesSource, sandbox);
  return sandbox.HolidayRushMessages;
}

test("recovery.html exposes #editable-receipt-origin and #editable-receipt-scope per contract without new tabstops", () => {
  assert.doesNotMatch(
    html,
    /The suggested quantity and dates are filled in\. Change a field to test a different receipt\./,
    "old static suggestion paragraph must be replaced",
  );

  const originMatch = html.match(/<p\s+id="editable-receipt-origin"[^>]*>([^<]*)<\/p>/);
  assert.ok(originMatch, "#editable-receipt-origin paragraph must exist");
  assert.match(originMatch[0], /\bclass="editable-receipt-note"/);
  assert.match(originMatch[0], /\bdata-i18n\b/);
  assert.doesNotMatch(originMatch[0], /\btabindex=/i, "origin note must not add a tabstop");
  assert.equal(originMatch[1].trim(), "Suggested values. Change a field to test another receipt.");

  const resultMatch = html.match(/<div\s+id="editable-receipt-result"[^>]*>\s*(<[^>]+>)/);
  assert.ok(resultMatch, "#editable-receipt-result must exist");
  const firstChild = resultMatch[1];
  assert.match(firstChild, /^<p\s+id="editable-receipt-scope"(?=[\s>])/, "#editable-receipt-scope must be first child of #editable-receipt-result");
  assert.match(firstChild, /\bclass="editable-receipt-scope"(?=[\s>])/);
  assert.doesNotMatch(firstChild, /\btabindex=/i, "scope label must not add a tabstop");

  assert.match(html, /id="editable-receipt-download"/);
  assert.match(html, /id="editable-joint-receipt-download"/);
  assert.match(html, /id="editable-joint-receipt-handoff"/);
});

test("messages.js provides receipt scope keys in EN/PT/ES/ZH with valid {qty} placeholders", () => {
  const messages = loadMessages();
  const staticKeys = [
    "Suggested values. Change a field to test another receipt.",
    "Your values. Run the simulation to check them.",
  ];
  const qtyKeys = [
    "Your simulated receipt · Qty {qty}",
    "Download proof · Qty {qty}",
    "Download first proof · Qty {qty}",
  ];

  for (const key of staticKeys) {
    const translations = messages[key];
    assert.ok(Array.isArray(translations) && translations.length === 3, `${key} must have PT/ES/ZH translations`);
    for (const text of translations) {
      assert.equal(typeof text, "string");
      assert.ok(text.trim().length > 0, `${key} translation must be non-empty`);
      assert.doesNotMatch(text, /\{[^}]+\}/, `${key} must not introduce unexpected placeholders`);
    }
  }

  for (const key of qtyKeys) {
    const translations = messages[key];
    assert.ok(Array.isArray(translations) && translations.length === 3, `${key} must have PT/ES/ZH translations`);
    for (const text of [key, ...translations]) {
      assert.equal(typeof text, "string");
      const matches = text.match(/\{qty\}/g) || [];
      assert.equal(matches.length, 1, `${text} must contain exactly one {qty} placeholder`);
      for (const qty of [0, 4, 117]) {
        const rendered = text.replace("{qty}", String(qty));
        assert.ok(rendered.includes(String(qty)));
        assert.doesNotMatch(rendered, /\{qty\}/);
      }
    }
  }
});

test("recovery.css styles .editable-receipt-scope compactly for 320px, dark mode, and no motion", () => {
  assert.match(css, /\.editable-receipt-scope\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  assert.match(css, /\.editable-receipt-scope\s*\{[^}]*max-width:\s*100%/s);
  assert.match(css, /\.editable-receipt-scope\[hidden\],\s*\.editable-receipt-scope:empty\s*\{\s*display:\s*none;\s*\}/s);
  assert.match(css, /html\[data-rp-theme="night"\]\s+\.editable-receipt-scope\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*360px\)\s*and\s*\(max-height:\s*750px\)[\s\S]*\.editable-receipt-scope\s*\{/);

  const scopeBlock = css.match(/\.editable-receipt-scope\s*\{([^}]*)\}/);
  assert.ok(scopeBlock);
  assert.doesNotMatch(scopeBlock[1], /\b(animation|transition)\b/i, "discreet label needs no motion");
});

test("recovery.css reserves --rp-tabbar-space for focused #recovery-main controls at max-width: 1100px", () => {
  const rule = css.match(
    /@media\s*\(max-width:\s*1100px\)\s*\{\s*#recovery-main\s+:is\(a\[href\],\s*button,\s*input,\s*select,\s*textarea,\s*summary,\s*\[tabindex\]\)\s*\{([^}]*)\}\s*\}/s,
  );
  assert.ok(rule, "@media (max-width: 1100px) #recovery-main focus scroll-margin rule must exist");
  assert.match(
    rule[1],
    /scroll-margin-bottom:\s*calc\(var\(--rp-tabbar-space,\s*var\(--rp-tabbar-h,\s*64px\)\)\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)\s*\+\s*1rem\)/,
    "scroll-margin-bottom must use --rp-tabbar-space with --rp-tabbar-h fallback, safe-area, and 1rem",
  );
});

test("IS50-CONTEXTO-1325: recovery.html places #editable-joint-receipt-dispatch-context between joint details and .editable-dispatch-groups without extra controls, tabstops, or aria-live", () => {
  const between = html.match(/<\/details>\s*(<p\s+id="editable-joint-receipt-dispatch-context"[^>]*><\/p>)\s*<div\s+class="editable-dispatch-groups">/);
  assert.ok(between, "#editable-joint-receipt-dispatch-context must appear directly after </details> and before .editable-dispatch-groups");
  const tag = between[1];
  assert.match(tag, /\bclass="editable-receipt-scope"/);
  assert.match(tag, /\bhidden\b/);
  assert.doesNotMatch(tag, /\btabindex=/i);
  assert.doesNotMatch(tag, /\baria-live=/i);
  assert.doesNotMatch(tag, /\brole=/i);
});

test("IS50-CONTEXTO-1325: messages.js translates 'First simulation · Qty {qty}' in all 4 languages without em dashes", () => {
  const messages = loadMessages();
  const key = "First simulation · Qty {qty}";
  const translations = messages[key];
  assert.deepEqual(Array.from(translations), [
    "Primeira simulação · Qtd. {qty}",
    "Primera simulación · Cant. {qty}",
    "首次模拟 · 数量 {qty}",
  ]);
  for (const text of [key, ...translations]) {
    assert.doesNotMatch(text, /\u2014/);
    assert.equal((text.match(/\{qty\}/g) || []).length, 1);
  }
});

test("IS50-CONTEXTO-1325: editable-joint-receipt.js keeps the first dispatch labeled while testing a second receipt, including edits and errors", async () => {
  const jointScript = fs.readFileSync(path.join(root, "operator/editable-joint-receipt.js"), "utf8");
  const langScript = fs.readFileSync(path.join(root, "operator/language.js"), "utf8");
  const nodes = new Map();
  const listeners = new Map();
  function makeNode(id = "") {
    const attrs = new Map();
    return {
      id,
      isConnected: true,
      hidden: id.includes("dispatch-context") || id.includes("result") || id.includes("download") || id.includes("handoff") || id.includes("window") || id.includes("expiry-recovery"),
      open: false,
      value: "",
      min: "",
      max: "",
      children: [],
      dataset: {},
      get valueAsNumber() {
        if (/^\d{4}-\d{2}-\d{2}$/.test(this.value)) return Date.parse(this.value + "T00:00:00Z");
        return Number(this.value);
      },
      get textContent() {
        return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
      },
      set textContent(v) { this.children = [String(v)]; },
      appendChild(c) { this.children.push(c); },
      append(...c) { this.children.push(...c); },
      replaceChildren(...c) { this.children = c; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      reportValidity() { return true; },
      focus() {},
      click() {},
      addEventListener(name, fn) {
        if (!listeners.has(id + ":" + name)) listeners.set(id + ":" + name, []);
        listeners.get(id + ":" + name).push(fn);
      },
    };
  }
  const getEl = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id);
  };
  const dispatch = async (id, name, event = { preventDefault() {} }) => {
    for (const fn of listeners.get(id + ":" + name) || []) await fn(event);
  };

  let nextFetch;
  const ctx = {
    window: { location: { search: "" }, setTimeout() {}, addEventListener() {} },
    document: {
      documentElement: makeNode("html"),
      getElementById: getEl,
      createElement: () => makeNode(),
      querySelectorAll: (selector) => {
        if (selector.includes("[data-i18n-message]")) return [...nodes.values()].filter((n) => n.hasAttribute("data-i18n-message"));
        return [];
      },
      addEventListener() {},
      dispatchEvent() {},
    },
    localStorage: { getItem: () => null, setItem() {} },
    URLSearchParams,
    AbortController,
    Blob,
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    CustomEvent: class { constructor(type, detail) { this.type = type; this.detail = detail; } },
    fetch: () => nextFetch(),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(messagesSource, ctx);
  vm.runInNewContext(langScript, ctx);
  vm.runInNewContext(jointScript, ctx);

  const hash = "a".repeat(64);
  const source = {
    order_id: "order-1",
    sku: "PART001",
    as_of: "2026-12-11",
    ship_by: "2026-12-24",
    evidence_sha256: "b".repeat(64),
    native_lead: { quantity: 117 },
    dispatch_replenishment: {
      sku: "PART004", shipment_id: "ship-2", purchase_order_id: "po-2",
      supplier_name: "Cedar", eta: "2026-12-13", announced_quantity: 120, proof_sha256: "c".repeat(64),
    },
  };
  const data = {
    joint_receipt_option: {
      sku: "PART004", shipment_id: "ship-2", purchase_order_id: "po-2",
      supplier_name: "Cedar", eta: "2026-12-13", quantity: 120,
      shelf_life_verified: false, status: "Shipped", source_proof_sha256: "c".repeat(64),
    },
    scenario: {
      inputs: { quantity: 58, arrival: "2026-12-11", expiry: "2027-01-13" },
      simulation: { simulation_sha256: "d".repeat(64), protected_order_ids: ["prot-1"] },
      ingredient_fit: { cohort_order_count: 2, protected_count: 96 },
    },
  };
  function makeResponse(complete) {
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          kind: "operator_joint_receipt",
          mode: "hypothetical",
          schema_version: 3,
          receipt_sha256: hash,
          reference: {
            order_id: "order-1",
            sku: "PART001",
            evidence_sha256: source.evidence_sha256,
            scenario: {
              inputs: { quantity: 58, arrival: "2026-12-11", expiry: "2027-01-13" },
              simulation: { simulation_sha256: "d".repeat(64) },
            },
          },
          secondary_lead: data.joint_receipt_option,
          inputs: {
            primary_quantity: 59,
            secondary: { quantity: 2, arrival: "2026-12-13", expiry: "2027-01-08" },
          },
          result: complete ? {
            status: "cohort_complete",
            cohort_order_ids: ["order-1", "order-2"],
            protected_count: 96,
            protected_plan_sha256: "e".repeat(64),
            shortages: null,
            secondary_date_limits: null,
            allocation: [
              { order_id: "order-1", lot_id: "lot-1", quantity: 1 },
              { order_id: "order-2", lot_id: "lot-1", quantity: 1 },
            ],
          } : {
            status: "cohort_shortage",
            cohort_order_ids: ["order-1", "order-2"],
            protected_count: 96,
            protected_plan_sha256: "e".repeat(64),
            allocation: null,
            secondary_date_limits: null,
            shortages: [{
              sku: "PART004", required_units: 3, assignable_units: 2, shortfall_units: 1,
              first_short_date: "2026-12-24",
            }],
          },
        };
      },
    };
  }

  const panel = getEl("editable-joint-receipt");
  const badge = getEl("editable-joint-receipt-dispatch-context");
  assert.equal(ctx.JointReceipt.load(data, source), true);
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");

  // Open panel, revise first quantity to 59, run complete rehearsal -> badge must show 58 (NOT 59)
  panel.open = true;
  await dispatch("editable-joint-receipt", "toggle");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "First simulation · Qty 58");
  getEl("editable-joint-receipt-first-quantity").value = "59";
  getEl("editable-joint-receipt-second-quantity").value = "2";
  getEl("editable-joint-receipt-second-arrival").value = "2026-12-13";
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-08";
  nextFetch = async () => makeResponse(true);
  await dispatch("editable-joint-receipt-form", "submit");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "First simulation · Qty 58");

  // Collapse hides badge; switch language while collapsed; reopen restores translated badge
  panel.open = false;
  await dispatch("editable-joint-receipt", "toggle");
  assert.equal(badge.hidden, true);
  ctx.HolidayRushLanguage.setLanguage("pt-BR");
  panel.open = true;
  await dispatch("editable-joint-receipt", "toggle");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "Primeira simulação · Qtd. 58");

  // Switch to ES and ZH while open
  ctx.HolidayRushLanguage.setLanguage("es");
  assert.equal(badge.textContent, "Primera simulación · Cant. 58");
  ctx.HolidayRushLanguage.setLanguage("zh-Hans");
  assert.equal(badge.textContent, "首次模拟 · 数量 58");
  ctx.HolidayRushLanguage.setLanguage("en");

  // Shortage result also shows the first-simulation quantity
  nextFetch = async () => makeResponse(false);
  await dispatch("editable-joint-receipt-form", "submit");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "First simulation · Qty 58");

  // The groups below the joint panel still describe the first simulation.
  const assertOnlyFirst = () => {
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "First simulation · Qty 58");
    for (const name of ["result", "download", "handoff"]) {
      assert.equal(getEl("editable-joint-receipt-" + name).hidden, true);
    }
  };
  await dispatch("editable-joint-receipt-form", "input");
  assertOnlyFirst();

  for (const [status, code] of [[503, "receipt_simulation_busy"], [422, "invalid_receipt"]]) {
    nextFetch = async () => ({ ok: false, status, async json() { return { status: code, quantity: 59 }; } });
    await dispatch("editable-joint-receipt-form", "submit");
    assertOnlyFirst();
  }
  panel.open = false;
  await dispatch("editable-joint-receipt", "toggle");
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");
  panel.open = true;
  await dispatch("editable-joint-receipt", "toggle");
  assertOnlyFirst();

  // New load clears and hides even after a verified result
  nextFetch = async () => makeResponse(true);
  await dispatch("editable-joint-receipt-form", "submit");
  assert.equal(badge.hidden, false);
  const wrongLead = { ...data.joint_receipt_option, shipment_id: "different" };
  assert.equal(ctx.JointReceipt.load({ ...data, joint_receipt_option: wrongLead }, source), false);
  assert.equal(panel.hidden, true);
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");
  assert.equal(ctx.JointReceipt.load(data, source), true);
  assert.equal(panel.open, false);
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");
});

test("IS50-CONJUNTO-1355: change without input preserves the first scope and invalidates joint result, downloads, and in-flight response across all 4 fields, while no-op change preserves state", async () => {
  const jointScript = fs.readFileSync(path.join(root, "operator/editable-joint-receipt.js"), "utf8");
  const handoffScript = fs.readFileSync(path.join(root, "operator/joint-handoff.js"), "utf8");
  const langScript = fs.readFileSync(path.join(root, "operator/language.js"), "utf8");
  const nodes = new Map();
  const listeners = new Map();
  const exports = [];
  let clearCount = 0;

  function makeNode(id = "") {
    const attrs = new Map();
    return {
      id,
      isConnected: true,
      hidden: id.includes("dispatch-context") || id.includes("result") || id.includes("download") || id.includes("handoff") || id.includes("window") || id.includes("expiry-recovery"),
      open: false,
      value: "",
      min: "",
      max: "",
      children: [],
      dataset: {},
      get valueAsNumber() {
        if (/^\d{4}-\d{2}-\d{2}$/.test(this.value)) return Date.parse(this.value + "T00:00:00Z");
        return Number(this.value);
      },
      get textContent() {
        return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
      },
      set textContent(v) { this.children = [String(v)]; },
      appendChild(c) { this.children.push(c); },
      append(...c) { this.children.push(...c); },
      replaceChildren(...c) {
        if (id === "editable-joint-receipt-assumptions" && c.length === 0) clearCount += 1;
        this.children = c;
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      reportValidity() { return true; },
      focus() {},
      click() {},
      addEventListener(name, fn) {
        if (!listeners.has(id + ":" + name)) listeners.set(id + ":" + name, []);
        listeners.get(id + ":" + name).push(fn);
      },
    };
  }
  const getEl = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id);
  };
  const dispatch = async (id, name, event = { preventDefault() {} }) => {
    for (const fn of listeners.get(id + ":" + name) || []) await fn(event);
  };

  let nextFetch;
  const ctx = {
    window: { location: { search: "" }, setTimeout() {}, addEventListener() {} },
    document: {
      documentElement: makeNode("html"),
      getElementById: getEl,
      createElement: () => makeNode(),
      querySelectorAll: (selector) => (selector.includes("[data-i18n-message]") ? [...nodes.values()].filter((n) => n.hasAttribute("data-i18n-message")) : []),
      addEventListener() {},
      dispatchEvent() {},
    },
    localStorage: { getItem: () => null, setItem() {} },
    URLSearchParams,
    AbortController,
    Blob,
    URL: {
      createObjectURL(blob) { exports.push(blob); return "blob:test"; },
      revokeObjectURL() {},
    },
    CustomEvent: class { constructor(type, detail) { this.type = type; this.detail = detail; } },
    fetch: (url, opts) => nextFetch(url, opts),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(messagesSource, ctx);
  vm.runInNewContext(langScript, ctx);
  vm.runInNewContext(handoffScript, ctx);
  vm.runInNewContext(jointScript, ctx);

  const hash = "a".repeat(64);
  const source = {
    order_id: "order-1", sku: "PART001", as_of: "2026-12-11", ship_by: "2026-12-24",
    evidence_sha256: "b".repeat(64), native_lead: { quantity: 117 },
    dispatch_replenishment: {
      sku: "PART004", shipment_id: "ship-2", purchase_order_id: "po-2",
      supplier_name: "Cedar", eta: "2026-12-13", announced_quantity: 120, proof_sha256: "c".repeat(64),
    },
  };
  const data = {
    joint_receipt_option: {
      sku: "PART004", shipment_id: "ship-2", purchase_order_id: "po-2",
      supplier_name: "Cedar", eta: "2026-12-13", quantity: 120,
      shelf_life_verified: false, status: "Shipped", source_proof_sha256: "c".repeat(64),
    },
    scenario: {
      inputs: { quantity: 58, arrival: "2026-12-11", expiry: "2027-01-13" },
      simulation: { simulation_sha256: "d".repeat(64), protected_order_ids: ["prot-1"] },
      ingredient_fit: { cohort_order_count: 2, protected_count: 96 },
    },
  };
  const makeResponse = () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        kind: "operator_joint_receipt", mode: "hypothetical", schema_version: 3, receipt_sha256: hash,
        reference: {
          order_id: "order-1", sku: "PART001", evidence_sha256: source.evidence_sha256,
          scenario: {
            inputs: { quantity: 58, arrival: "2026-12-11", expiry: "2027-01-13" },
            simulation: { simulation_sha256: "d".repeat(64) },
          },
        },
        secondary_lead: data.joint_receipt_option,
        inputs: {
          primary_quantity: 59,
          secondary: { quantity: 2, arrival: "2026-12-13", expiry: "2027-01-08" },
        },
        result: {
          status: "cohort_complete", cohort_order_ids: ["order-1", "order-2"],
          protected_count: 96, protected_plan_sha256: "e".repeat(64),
          shortages: null, secondary_date_limits: null,
          allocation: [
            { order_id: "order-1", lot_id: "lot-1", quantity: 1 },
            { order_id: "order-2", lot_id: "lot-1", quantity: 1 },
          ],
        },
      };
    },
  });

  const panel = getEl("editable-joint-receipt");
  const result = getEl("editable-joint-receipt-result");
  const badge = getEl("editable-joint-receipt-dispatch-context");
  const dlBtn = getEl("editable-joint-receipt-download");
  const handoffBtn = getEl("editable-joint-receipt-handoff");

  const runVerified = async () => {
    ctx.JointReceipt.load(data, source);
    panel.open = true;
    await dispatch("editable-joint-receipt", "toggle");
    getEl("editable-joint-receipt-first-quantity").value = "59";
    getEl("editable-joint-receipt-second-quantity").value = "2";
    getEl("editable-joint-receipt-second-arrival").value = "2026-12-13";
    getEl("editable-joint-receipt-second-expiry").value = "2027-01-08";
    nextFetch = async () => makeResponse();
    await dispatch("editable-joint-receipt-form", "submit");
    assert.equal(result.hidden, false);
    assert.equal(badge.hidden, false);
    assert.equal(dlBtn.hidden, false);
    assert.equal(handoffBtn.hidden, false);
  };

  // 1. No-op change after verified result must NOT invalidate result, scope, or downloads
  await runVerified();
  const clearsBeforeNoop = clearCount;
  await dispatch("editable-joint-receipt-form", "change");
  assert.equal(clearCount, clearsBeforeNoop);
  assert.equal(result.hidden, false);
  assert.equal(badge.hidden, false);
  assert.equal(dlBtn.hidden, false);
  assert.equal(handoffBtn.hidden, false);
  await dispatch("editable-joint-receipt-download", "click");
  assert.equal(exports.length, 1);

  // 2. Real change WITHOUT input on each of the 4 fields (including clearing to "") invalidates the joint result only
  for (const [fieldId, nextVal] of [
    ["editable-joint-receipt-second-expiry", "2027-01-07"],
    ["editable-joint-receipt-second-expiry", ""],
    ["editable-joint-receipt-first-quantity", "60"],
    ["editable-joint-receipt-second-quantity", "3"],
    ["editable-joint-receipt-second-arrival", "2026-12-14"],
  ]) {
    await runVerified();
    const exportsBefore = exports.length;
    getEl(fieldId).value = nextVal;
    await dispatch("editable-joint-receipt-form", "change");
    assert.equal(result.hidden, true, `${fieldId}=${nextVal} must hide result`);
    assert.equal(badge.hidden, false, `${fieldId}=${nextVal} must retain the first scope`);
    assert.equal(badge.textContent, "First simulation · Qty 58");
    assert.equal(dlBtn.hidden, true, `${fieldId}=${nextVal} must hide JSON download`);
    assert.equal(handoffBtn.hidden, true, `${fieldId}=${nextVal} must hide TXT download`);
    await dispatch("editable-joint-receipt-download", "click");
    await dispatch("editable-joint-receipt-handoff", "click");
    assert.equal(exports.length, exportsBefore, `${fieldId}=${nextVal} must block stale exports`);
  }

  // 3. input followed by change with the same value does NOT duplicate cleanup
  await runVerified();
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-07";
  const clearsBeforeInput = clearCount;
  await dispatch("editable-joint-receipt-form", "input");
  assert.equal(clearCount, clearsBeforeInput + 1);
  await dispatch("editable-joint-receipt-form", "change");
  assert.equal(clearCount, clearsBeforeInput + 1, "trailing change after input must not duplicate cleanup");

  // 4. While response is pending: no-op change does NOT abort; real change aborts & ignores late response
  ctx.JointReceipt.load(data, source);
  panel.open = true;
  getEl("editable-joint-receipt-first-quantity").value = "59";
  getEl("editable-joint-receipt-second-quantity").value = "2";
  getEl("editable-joint-receipt-second-arrival").value = "2026-12-13";
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-08";

  let resolvePending;
  let capturedSignal;
  nextFetch = (_url, opts) => {
    capturedSignal = opts.signal;
    return new Promise((resolve) => { resolvePending = resolve; });
  };
  const inFlightOk = dispatch("editable-joint-receipt-form", "submit");
  await dispatch("editable-joint-receipt-form", "change"); // no-op change
  assert.equal(capturedSignal.aborted, false, "no-op change must not abort pending request");
  resolvePending(makeResponse());
  await inFlightOk;
  assert.equal(result.hidden, false);
  assert.equal(badge.hidden, false);

  // Now real change while pending must abort and ignore late response
  let resolveStale;
  let staleSignal;
  nextFetch = (_url, opts) => {
    staleSignal = opts.signal;
    return new Promise((resolve) => { resolveStale = resolve; });
  };
  const inFlightStale = dispatch("editable-joint-receipt-form", "submit");
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-07";
  await dispatch("editable-joint-receipt-form", "change");
  assert.equal(staleSignal.aborted, true, "real change without input must abort pending request");
  resolveStale(makeResponse());
  await inFlightStale;
  assert.equal(result.hidden, true, "obsolete response must not render after change");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "First simulation · Qty 58");
  assert.equal(dlBtn.hidden, true);
  assert.equal(handoffBtn.hidden, true);

  ctx.JointReceipt.load(null);
  panel.open = true;
  await dispatch("editable-joint-receipt", "toggle");
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "");
});

test("IS50-RECALCULAR-1425: localizes shipment legends with SKU across 4 languages and announces stale status once after editing a result or canceling pending without moving focus", async () => {
  assert.match(html, /<legend\s+id="editable-joint-receipt-first-legend"\s+class="editable-joint-receipt-legend">/);
  assert.match(html, /<legend\s+id="editable-joint-receipt-second-legend"\s+class="editable-joint-receipt-legend">/);

  const messages = loadMessages();
  for (const key of [
    "First shipment ({sku})",
    "Second shipment ({sku})",
    "Values changed. Keep the basket on hold and run the rehearsal again.",
  ]) {
    assert.ok(Array.isArray(messages[key]) && messages[key].length === 3, key);
    for (const s of [key, ...messages[key]]) assert.doesNotMatch(s, /\u2014/);
  }
  assert.equal(messages["First shipment ({sku})"][2], "第一批到货（{sku}）");
  assert.equal(messages["Second shipment ({sku})"][2], "第二批到货（{sku}）");

  const jointScript = fs.readFileSync(path.join(root, "operator/editable-joint-receipt.js"), "utf8");
  const langScript = fs.readFileSync(path.join(root, "operator/language.js"), "utf8");
  const nodes = new Map();
  const listeners = new Map();
  let statusWrites = 0;
  let focusCalls = 0;

  function makeNode(id = "") {
    const attrs = new Map();
    return {
      id,
      isConnected: true,
      hidden: id.includes("dispatch-context") || id.includes("result") || id.includes("download") || id.includes("handoff") || id.includes("window") || id.includes("expiry-recovery"),
      open: false,
      value: "",
      min: "",
      max: "",
      children: [],
      dataset: {},
      get valueAsNumber() {
        if (/^\d{4}-\d{2}-\d{2}$/.test(this.value)) return Date.parse(this.value + "T00:00:00Z");
        return Number(this.value);
      },
      get textContent() {
        return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
      },
      set textContent(v) {
        if (id === "editable-joint-receipt-status-detail") statusWrites += 1;
        this.children = [String(v)];
      },
      appendChild(c) { this.children.push(c); },
      append(...c) { this.children.push(...c); },
      replaceChildren(...c) { this.children = c; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      hasAttribute(k) { return attrs.has(k); },
      reportValidity() { return true; },
      focus() { focusCalls += 1; },
      click() {},
      addEventListener(name, fn) {
        if (!listeners.has(id + ":" + name)) listeners.set(id + ":" + name, []);
        listeners.get(id + ":" + name).push(fn);
      },
    };
  }
  const getEl = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id);
  };
  const dispatch = async (id, name, event = { preventDefault() {} }) => {
    for (const fn of listeners.get(id + ":" + name) || []) await fn(event);
  };

  let nextFetch;
  const ctx = {
    window: { location: { search: "" }, setTimeout() {}, addEventListener() {} },
    document: {
      documentElement: makeNode("html"),
      getElementById: getEl,
      createElement: () => makeNode(),
      querySelectorAll: (selector) => (selector.includes("[data-i18n-message]") ? [...nodes.values()].filter((n) => n.hasAttribute("data-i18n-message")) : []),
      addEventListener() {},
      dispatchEvent() {},
    },
    localStorage: { getItem: () => null, setItem() {} },
    URLSearchParams,
    AbortController,
    Blob,
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    CustomEvent: class { constructor(type, detail) { this.type = type; this.detail = detail; } },
    fetch: (url, opts) => nextFetch(url, opts),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(messagesSource, ctx);
  vm.runInNewContext(langScript, ctx);
  vm.runInNewContext(jointScript, ctx);

  const hash = "a".repeat(64);
  const source = {
    order_id: "order-1", sku: "PART001", as_of: "2026-12-11", ship_by: "2026-12-24",
    evidence_sha256: "b".repeat(64), native_lead: { quantity: 117 },
    dispatch_replenishment: {
      sku: "PART004", shipment_id: "ship-2", purchase_order_id: "po-2",
      supplier_name: "Cedar", eta: "2026-12-13", announced_quantity: 120, proof_sha256: "c".repeat(64),
    },
  };
  const data = {
    joint_receipt_option: {
      sku: "PART004", shipment_id: "ship-2", purchase_order_id: "po-2",
      supplier_name: "Cedar", eta: "2026-12-13", quantity: 120,
      shelf_life_verified: false, status: "Shipped", source_proof_sha256: "c".repeat(64),
    },
    scenario: {
      inputs: { quantity: 58, arrival: "2026-12-11", expiry: "2027-01-13" },
      simulation: { simulation_sha256: "d".repeat(64), protected_order_ids: ["prot-1"] },
      ingredient_fit: { cohort_order_count: 2, protected_count: 96 },
    },
  };
  const makeResponse = () => ({
    ok: true, status: 200,
    async json() {
      return {
        kind: "operator_joint_receipt", mode: "hypothetical", schema_version: 3, receipt_sha256: hash,
        reference: {
          order_id: "order-1", sku: "PART001", evidence_sha256: source.evidence_sha256,
          scenario: {
            inputs: { quantity: 58, arrival: "2026-12-11", expiry: "2027-01-13" },
            simulation: { simulation_sha256: "d".repeat(64) },
          },
        },
        secondary_lead: data.joint_receipt_option,
        inputs: { primary_quantity: 59, secondary: { quantity: 2, arrival: "2026-12-13", expiry: "2027-01-08" } },
        result: {
          status: "cohort_complete", cohort_order_ids: ["order-1", "order-2"],
          protected_count: 96, protected_plan_sha256: "e".repeat(64),
          shortages: null, secondary_date_limits: null,
          allocation: [
            { order_id: "order-1", lot_id: "lot-1", quantity: 1 },
            { order_id: "order-2", lot_id: "lot-1", quantity: 1 },
          ],
        },
      };
    },
  });

  const firstLeg = getEl("editable-joint-receipt-first-legend");
  const secondLeg = getEl("editable-joint-receipt-second-legend");
  const statusDetail = getEl("editable-joint-receipt-status-detail");
  const statusHold = getEl("editable-joint-receipt-status-hold");

  // 1. Load sets legends in EN and keeps status empty (no notice on load)
  ctx.JointReceipt.load(data, source);
  assert.equal(firstLeg.textContent, "First shipment (PART001)");
  assert.equal(secondLeg.textContent, "Second shipment (PART004)");
  assert.equal(statusDetail.textContent, "");

  // 2. First typing (input and change) before any submit must NOT show stale notice
  getEl("editable-joint-receipt-first-quantity").value = "59";
  await dispatch("editable-joint-receipt-form", "input");
  getEl("editable-joint-receipt-second-quantity").value = "2";
  await dispatch("editable-joint-receipt-form", "change");
  getEl("editable-joint-receipt-second-arrival").value = "2026-12-13";
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-08";
  await dispatch("editable-joint-receipt-form", "input");
  assert.equal(statusDetail.textContent, "");

  // 3. Submit and verify result; no-op change must NOT show stale notice
  nextFetch = async () => makeResponse();
  await dispatch("editable-joint-receipt-form", "submit");
  await dispatch("editable-joint-receipt-form", "change");
  assert.equal(statusDetail.textContent, "Keep the basket on hold. The simulated receipts cover this group.");

  // 4. Edit after verified result announces stale notice ONCE without moving focus
  const writesBeforeEdit = statusWrites;
  const focusBeforeEdit = focusCalls;
  getEl("editable-joint-receipt-first-quantity").value = "60";
  await dispatch("editable-joint-receipt-form", "input");
  assert.equal(statusDetail.textContent, "Values changed. Keep the basket on hold and run the rehearsal again.");
  assert.equal(statusHold.hidden, true);
  assert.equal(statusWrites, writesBeforeEdit + 1);
  assert.equal(focusCalls, focusBeforeEdit);

  // 5. Subsequent edits preserve the notice WITHOUT repeating announcements or moving focus
  getEl("editable-joint-receipt-first-quantity").value = "61";
  await dispatch("editable-joint-receipt-form", "input");
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-07";
  await dispatch("editable-joint-receipt-form", "change");
  assert.equal(statusDetail.textContent, "Values changed. Keep the basket on hold and run the rehearsal again.");
  assert.equal(statusWrites, writesBeforeEdit + 1, "must not repeat status announcement per keystroke");
  assert.equal(focusCalls, focusBeforeEdit, "must not move focus on edit");

  // 6. Language switch translates both legends AND the active stale notice
  ctx.HolidayRushLanguage.setLanguage("pt-BR");
  assert.equal(firstLeg.textContent, "Primeira remessa (PART001)");
  assert.equal(secondLeg.textContent, "Segunda remessa (PART004)");
  assert.equal(statusDetail.textContent, "Valores alterados. Mantenha a cesta bloqueada e execute a simulação novamente.");
  ctx.HolidayRushLanguage.setLanguage("es");
  assert.equal(firstLeg.textContent, "Primer envío (PART001)");
  assert.equal(secondLeg.textContent, "Segundo envío (PART004)");
  assert.equal(statusDetail.textContent, "Valores modificados. Mantén la cesta retenida y ejecuta la simulación de nuevo.");
  ctx.HolidayRushLanguage.setLanguage("zh-Hans");
  assert.equal(firstLeg.textContent, "第一批到货（PART001）");
  assert.equal(secondLeg.textContent, "第二批到货（PART004）");
  assert.equal(statusDetail.textContent, "参数已更改。请继续暂缓礼篮发货并重新运行模拟。");
  ctx.HolidayRushLanguage.setLanguage("en");

  // 7. Canceling a pending calculation via change shows stale notice once; load() clears it
  getEl("editable-joint-receipt-first-quantity").value = "59";
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-08";
  let resolvePending;
  nextFetch = () => new Promise((resolve) => { resolvePending = resolve; });
  const inFlight = dispatch("editable-joint-receipt-form", "submit");
  const writesDuringPending = statusWrites;
  getEl("editable-joint-receipt-second-expiry").value = "2027-01-07";
  await dispatch("editable-joint-receipt-form", "change");
  assert.equal(statusDetail.textContent, "Values changed. Keep the basket on hold and run the rehearsal again.");
  assert.equal(statusWrites, writesDuringPending + 1);
  resolvePending(makeResponse());
  await inFlight;
  assert.equal(statusDetail.textContent, "Values changed. Keep the basket on hold and run the rehearsal again.");

  // 8. Reset / order switch clears the notice
  ctx.JointReceipt.load(data, source);
  assert.equal(statusDetail.textContent, "");
});
