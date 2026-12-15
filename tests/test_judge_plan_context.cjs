"use strict";

const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const demoDir = path.join(__dirname, "../judge-demo");
const reviewSource = fs.readFileSync(path.join(demoDir, "review.js"), "utf8");

function makeElement(tag, id = "") {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    className: "",
    textContent: "",
    value: "",
    href: "",
    download: "",
    hidden: false,
    open: false,
    tabIndex: 0,
    title: "",
    dataset: {},
    children,
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    replaceChildren(...items) {
      children.length = 0;
      children.push(...items);
    },
    append(...items) { children.push(...items); },
    contains: () => false,
    closest: () => null,
    querySelector: () => null,
    focus() {},
    scrollIntoView() {},
  };
  return el;
}

async function bootJudgeDemo(lang = "en", options = {}) {
  const byId = new Map();
  const getById = (id) => {
    if (!byId.has(id)) byId.set(id, makeElement("div", id));
    return byId.get(id);
  };
  const pairedDownload = getById("paired-download");
  pairedDownload.setAttribute("href", "./receipts/paired-promises.json");
  pairedDownload.setAttribute("download", "rushproof-paired-promises.json");

  const fetchLog = [];
  const localFetch = async (url) => {
    fetchLog.push(String(url));
    if (options.context && /(^|\/)context\.json$/.test(String(url))) return options.context(String(url));
    const rel = String(url).replace(/^\.\//, "");
    const full = path.join(demoDir, rel);
    if (!fs.existsSync(full)) return { ok: false, status: 404 };
    const buf = fs.readFileSync(full);
    return {
      ok: true,
      status: 200,
      async json() { return JSON.parse(buf.toString("utf8")); },
      async arrayBuffer() {
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    };
  };

  const sandbox = {
    document: {
      documentElement: { lang },
      title: "",
      activeElement: null,
      getElementById: getById,
      createElement: (tag) => makeElement(tag),
    },
    window: {
      renderShipmentStress() {},
    },
    navigator: { language: lang },
    location: { search: "", hash: "" },
    fetch: localFetch,
    crypto: webcrypto,
    TextDecoder,
    URLSearchParams,
    Intl,
    Date,
    Number,
    Array,
    Object,
    String,
    Set,
    Map,
    Promise,
  };
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(reviewSource, sandbox);

  // Wait for case.json + paired-promises.json SHA-256 verification microtasks.
  for (let i = 0; i < 15; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  return {
    el: getById,
    byId,
    fetchLog,
    setLanguage(next) {
      const select = getById("lang-select");
      select.value = next;
      select.dispatch("change", { target: select });
    },
  };
}

const LANGUAGES = [
  { code: "en", originalPattern: /\boriginal\b/i },
  { code: "pt-BR", originalPattern: /\boriginal\b/i },
  { code: "es", originalPattern: /\boriginal\b/i },
  { code: "zh-Hans", originalPattern: /原方案/ },
];

test("judge demo paired plan distinguishes +5 orders, +10 physical baskets, 123/126 FEFO kept, and 48 fewer at-risk units in 4 languages", async () => {
  const demo = await bootJudgeDemo("en");
  assert.equal(demo.el("paired-plan").hidden, false, "verified paired-promises.json must display paired plan");

  for (const { code } of LANGUAGES) {
    demo.setLanguage(code);
    const preview = demo.el("paired-preview").textContent;
    const outcome = demo.el("paired-outcome").textContent;
    const combined = `${preview} ${outcome}`;

    assert.ok(preview.includes("+5"), `${code}: paired preview must show +5 orders: ${preview}`);
    assert.ok(preview.includes("+10"), `${code}: paired preview must show +10 physical baskets: ${preview}`);
    assert.ok(preview.includes("123/126"), `${code}: paired preview must show 123/126 FEFO promises: ${preview}`);
    assert.ok(preview.includes("48"), `${code}: paired preview must show 48 fewer at-risk units: ${preview}`);
    assert.ok(outcome.includes("261") && outcome.includes("251"), `${code}: paired outcome must show 261 vs 251 physical baskets: ${outcome}`);
    assert.ok(outcome.includes("121"), `${code}: paired outcome must distinguish original 121 kept: ${outcome}`);
    assert.doesNotMatch(combined, /\b(waste|loss|perda|pérdida)\b|浪费|损失/i, `${code}: must not equate risk units with waste/loss`);
  }
});

test("judge demo Strict risk tile names the original plan right next to the -22 delta in all 4 languages", async () => {
  const demo = await bootJudgeDemo("en");
  assert.equal(demo.el("paired-plan").hidden, false, "paired plan must be active in Strict mode");

  for (const { code, originalPattern } of LANGUAGES) {
    demo.setLanguage(code);
    const riskValue = demo.el("val-risk").textContent;
    const riskLabel = demo.el("label-risk").textContent;
    const riskUnit = demo.el("unit-risk").textContent;
    const tileCopy = `${riskLabel} | ${riskUnit}`;

    assert.equal(riskValue, "-22", `${code}: Strict original risk tile must show -22`);
    assert.match(
      tileCopy,
      originalPattern,
      `${code}: risk tile beside -22 must explicitly name the original plan (got "${tileCopy}") so 320px viewports never confuse -22 with the paired plan's -48`,
    );
  }
});

// IS50-EVENTO-0207 · recorded shipment reference in the Strict paired plan.
// Facts from the contract only, never an exact sentence: shipment a91f55ee recorded in SCO, purchase 9c2e279b,
// 117 PART001, ETA 11 Dec, expiry 13 Jan 2027 is a hypothesis, physical arrival not confirmed. The context is optional,
// read on demand once, shared by the details disclosure and the paired plan, and never a live query.

const FROZEN_CONTEXT = JSON.parse(fs.readFileSync(path.join(demoDir, "context.json"), "utf8"));
const SHIP = "a91f55ee";
const PURCHASE = "9c2e279b";
const REAL_SUPPLIER = FROZEN_CONTEXT.native_lead.supplier_name;
const OTHER_SHIP = "b72e19c4-1a2b-4c3d-8e4f-5a6b7c8d9e0f";
const OTHER_PURCHASE = "d41c07aa-2b3c-4d5e-9f60-718293a4b5c6";
const OTHER_SUPPLIER = "Northwind Provisions";
const REVEALING = [SHIP, PURCHASE, REAL_SUPPLIER, OTHER_SHIP.slice(0, 8), OTHER_PURCHASE.slice(0, 8), OTHER_SUPPLIER, "SUP-0005", "SUP-0009"];

const FACTS = {
  en: { shipped: /ship/i, arrival: /arriv|receiv|dock/i, verify: /verif|check|confirm/i,
    claims: /\bdelivered\b|\bin stock\b|\bon hand\b|\blive\b|real[- ]time/i },
  "pt-BR": { shipped: /envi|expedi|remess|embarc/i, arrival: /cheg|receb/i, verify: /verifi|confer|confir|cheq|checa/i,
    claims: /\bentregue|\bem estoque\b|ao vivo|tempo real/i },
  es: { shipped: /env[ií]|despach|remesa|embarc/i, arrival: /lleg|recep|recib/i, verify: /verifi|compr[ou]eb|confirm|revis|cheque/i,
    claims: /\bentregad|\ben (stock|almac[eé]n)\b|en vivo|tiempo real/i },
  "zh-Hans": { shipped: /发货|发运|已发|运单|装运|发出/, arrival: /到货|收货|抵达|到达|入库时/, verify: /核|确认|检查|查验/,
    claims: /已交付|已送达|已签收|已入库|实时|在库/ },
};

function contextResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok, status,
    async json() {
      if (typeof body === "string") return JSON.parse(body);
      return JSON.parse(JSON.stringify(body));
    },
  };
}

function frozen(change) {
  const copy = JSON.parse(JSON.stringify(FROZEN_CONTEXT));
  if (change) change(copy);
  return copy;
}

async function settle(rounds = 15) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

// The paired receipt is verified with WebCrypto, which finishes off the event loop. Wait for the outcome instead of
// a fixed number of turns, so the tests do not depend on machine load.
async function until(predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await settle();
}

function deepText(el, seen = new Set()) {
  if (!el || seen.has(el)) return "";
  seen.add(el);
  return [el.textContent || "", el.getAttribute?.("aria-label") || "", ...(el.children || []).map((c) => deepText(c, seen))].join(" ");
}

function allText(demo) {
  const seen = new Set();
  return [...demo.byId.values()].map((el) => deepText(el, seen)).join(" ");
}

function contextFetches(demo) {
  return demo.fetchLog.filter((url) => /context\.json$/.test(url));
}

function toggle(demo, id, open = true) {
  const el = demo.el(id);
  el.open = open;
  el.dispatch("toggle", { target: el, newState: open ? "open" : "closed" });
}

async function openPlan(demo) { toggle(demo, "paired-plan"); await settle(); await pause(); }
async function openDetails(demo) { toggle(demo, "details-disclosure"); await settle(); await pause(); }

// Lets a resolved context.json finish rendering, including any work scheduled with timers.
async function pause() { await new Promise((resolve) => setTimeout(resolve, 20)); await settle(); }

function clickPolicy(demo, id) {
  const tab = demo.el("policy-tablist").children.find((child) => child.id === `tab-${id}`);
  assert.ok(tab, `policy tab ${id} exists`);
  tab.dispatch("click", { target: tab });
}

async function safeConditions(demo) {
  await until(() => demo.el("paired-plan").hidden === false && demo.el("paired-condition").textContent, "verified paired plan");
  const safe = {};
  for (const code of Object.keys(FACTS)) {
    demo.setLanguage(code);
    safe[code] = demo.el("paired-condition").textContent;
    assert.ok(safe[code].length > 0, `${code}: safe condition exists`);
    assert.ok(!safe[code].includes(SHIP), `${code}: safe condition carries no shipment reference`);
  }
  demo.setLanguage("en");
  return safe;
}

function assertEnriched(demo, code, safe) {
  const text = demo.el("paired-condition").textContent;
  assert.ok(text.includes(safe[code]), `${code}: keeps the hypothesis text (${text})`);
  const added = text.replace(safe[code], "");
  const facts = FACTS[code];
  assert.ok(added.includes(SHIP), `${code}: names shipment ${SHIP} (${added})`);
  assert.ok(added.includes("SCO"), `${code}: says the shipment is recorded in SCO (${added})`);
  assert.match(added, facts.shipped, `${code}: says it is a recorded shipment`);
  assert.match(added, facts.arrival, `${code}: points to arrival`);
  assert.match(added, facts.verify, `${code}: asks to verify expiry`);
  assert.doesNotMatch(text, facts.claims, `${code}: no delivery, stock or live claim`);
  assert.ok(added.length <= 200, `${code}: the extra sentence stays short (${added.length})`);
  assert.ok(!added.includes(FROZEN_CONTEXT.native_lead.shipment_id), `${code}: only the short reference, not the full ID`);
}

function assertNoOrigin(demo, safe, label) {
  assert.equal(demo.el("paired-condition").textContent, safe.en, `${label}: plan keeps only the safe text`);
  const text = allText(demo);
  for (const value of REVEALING) assert.ok(!text.includes(value), `${label}: no surface shows ${value}`);
  assert.equal(demo.el("paired-plan").hidden, false, `${label}: paired plan still shown`);
  assert.ok(demo.el("paired-outcome").textContent.includes("123/126") || demo.el("paired-preview").textContent.includes("123/126"),
    `${label}: paired figures still shown`);
  assert.equal(demo.el("paired-download").getAttribute("href"), "./receipts/paired-promises.json", `${label}: receipt still downloadable`);
  assert.ok(contextFetches(demo).length <= 1, `${label}: one read at most`);
}

test("EVENTO-0207: first frame stays unchanged and context.json is read only on demand", async () => {
  const demo = await bootJudgeDemo("en");
  const safe = await safeConditions(demo);
  assert.equal(contextFetches(demo).length, 0, "no context read before a disclosure opens");
  assert.equal(demo.el("paired-condition").textContent, safe.en);
  assert.ok(!allText(demo).includes(SHIP), "first frame shows no shipment reference");
  assert.equal(demo.el("paired-download").getAttribute("href"), "./receipts/paired-promises.json");
});

test("EVENTO-0207: opening #paired-plan in Strict adds the recorded shipment reference in 4 languages", async () => {
  const demo = await bootJudgeDemo("en");
  const safe = await safeConditions(demo);
  await openPlan(demo);
  assert.deepEqual(contextFetches(demo), ["./context.json"], "one relative read, no live query");
  assert.ok(demo.fetchLog.every((url) => !/^[a-z]+:/i.test(url)), "no absolute URL");
  for (const code of Object.keys(FACTS)) {
    demo.setLanguage(code);
    assertEnriched(demo, code, safe);
  }
  assert.equal(contextFetches(demo).length, 1, "language changes reuse the same read");
});

test("EVENTO-0207: details and plan share one read in either order", async () => {
  for (const order of [["plan", "details"], ["details", "plan"]]) {
    const demo = await bootJudgeDemo("en");
    const safe = await safeConditions(demo);
    for (const step of order) {
      if (step === "plan") await openPlan(demo); else await openDetails(demo);
    }
    toggle(demo, "paired-plan", false);
    toggle(demo, "details-disclosure", false);
    await openPlan(demo);
    await openDetails(demo);
    assert.equal(contextFetches(demo).length, 1, `${order.join(" then ")}: a single shared read`);
    assertEnriched(demo, "en", safe);
    assert.ok(deepText(demo.el("provenance-list")).includes(SHIP), `${order.join(" then ")}: details show the same reference`);
  }
});

test("EVENTO-0207: switching language while context.json is pending ends in the chosen language", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const demo = await bootJudgeDemo("en", { context: () => pending });
  const safe = await safeConditions(demo);
  toggle(demo, "paired-plan");
  await settle(3);
  demo.setLanguage("zh-Hans");
  demo.setLanguage("pt-BR");
  assert.equal(demo.el("paired-condition").textContent, safe["pt-BR"], "while waiting the safe text stays");
  release(contextResponse(FROZEN_CONTEXT));
  await settle();
  await pause();
  assert.equal(demo.byId.get("lang-select").value, "pt-BR");
  assertEnriched(demo, "pt-BR", safe);
  assert.equal(contextFetches(demo).length, 1);
});

test("EVENTO-0207: the reference stays in Strict only", async () => {
  const demo = await bootJudgeDemo("en");
  const safe = await safeConditions(demo);
  await openPlan(demo);
  assertEnriched(demo, "en", safe);
  clickPolicy(demo, "inclusive");
  assert.equal(demo.el("paired-plan").hidden, true, "inclusive hides the paired plan");
  clickPolicy(demo, "strict");
  assertEnriched(demo, "en", safe);
  assert.equal(contextFetches(demo).length, 1);
});

const COUNTERPROOFS = [
  ["missing context", () => contextResponse("", { ok: false, status: 404 })],
  ["invalid JSON", () => contextResponse("{\"native_lead\": ")],
  ["network failure", () => Promise.reject(new TypeError("network"))],
  ["other well-formed shipment ID", () => contextResponse(frozen((c) => { c.native_lead.shipment_id = OTHER_SHIP; }))],
  ["other well-formed purchase ID", () => contextResponse(frozen((c) => { c.native_lead.purchase_order_id = OTHER_PURCHASE; }))],
  ["swapped supplier name", () => contextResponse(frozen((c) => { c.native_lead.supplier_name = OTHER_SUPPLIER; }))],
  ["swapped supplier ID", () => contextResponse(frozen((c) => { c.native_lead.supplier_id = "SUP-0009"; }))],
  ["shelf life marked verified", () => contextResponse(frozen((c) => { c.native_lead.shelf_life_verified = true; }))],
  ["other quantity", () => contextResponse(frozen((c) => { c.native_lead.quantity = 116; }))],
  ["other ETA", () => contextResponse(frozen((c) => { c.native_lead.eta = "2026-12-12"; }))],
  ["other order", () => contextResponse(frozen((c) => { c.order_id = OTHER_SHIP; }))],
  ["other snapshot", () => contextResponse(frozen((c) => { c.snapshot_sha256 = "0".repeat(64); }))],
];

for (const [label, context] of COUNTERPROOFS) {
  test(`EVENTO-0207 counterproof: ${label} keeps the safe text on both surfaces without blocking`, async () => {
    const demo = await bootJudgeDemo("en", { context });
    const safe = await safeConditions(demo);
    await openPlan(demo);
    await openDetails(demo);
    assertNoOrigin(demo, safe, label);
    demo.setLanguage("es");
    assert.equal(demo.el("paired-condition").textContent, safe.es, `${label}: language still switches`);
    assert.equal(demo.el("lang-select").value, "es");
  });
}
