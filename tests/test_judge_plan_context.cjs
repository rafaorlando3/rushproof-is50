"use strict";

const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const demoDir = path.join(__dirname, "../judge-demo");
const reviewSource = fs.readFileSync(path.join(demoDir, "review.js"), "utf8");

// Focus model shared by the elements of the current boot (tests in a file run one after another).
const focusState = { active: null, body: null, scrolls: [], scrollTo: 0 };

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
      // A removed node takes focus with it, as in a browser: focus falls back to the body.
      for (let n = focusState.active; n; n = n.parentNode) if (children.includes(n)) focusState.active = focusState.body;
      for (const c of children) if (c && typeof c === "object") c.parentNode = null;
      children.length = 0;
      el.append(...items);
    },
    append(...items) { for (const i of items) if (i && typeof i === "object") i.parentNode = el; children.push(...items); },
    contains: () => false,
    closest: () => null,
    querySelector: () => null,
    focus() { focusState.active = el; },
    scrollIntoView() { focusState.scrolls.push(el.id); },
  };
  return el;
}

async function bootJudgeDemo(lang = "en", options = {}) {
  const byId = new Map();
  const body = makeElement("body");
  Object.assign(focusState, { active: body, body, scrolls: [], scrollTo: 0 });
  // Elements created by review.js (the policy tabs) are found in the tree before a new one is made.
  const inTree = (root, id) => {
    for (const c of root.children || []) {
      if (!c || typeof c !== "object") continue;
      if (c.id === id) return c;
      const hit = inTree(c, id);
      if (hit) return hit;
    }
    return null;
  };
  const getById = (id) => {
    if (byId.has(id)) return byId.get(id);
    for (const node of byId.values()) {
      const hit = inTree(node, id);
      if (hit) return hit;
    }
    byId.set(id, makeElement("div", id));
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
      get activeElement() { return focusState.active; },
      getElementById: getById,
      createElement: (tag) => makeElement(tag),
    },
    window: {
      renderShipmentStress() {},
      scrollTo() { focusState.scrollTo += 1; },
      scrollBy() { focusState.scrollTo += 1; },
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

// IS50-ABAS-0252 · policy tabs keep keyboard focus and never steal focus.
// Base gap (qa/after-tab.json): click, Enter and Space re-render the tabs and drop focus to BODY; arrows work.
const liveTabs = (demo) => demo.el("policy-tablist").children.filter((c) => c && c.tagName === "BUTTON");
const liveTab = (demo, id) => liveTabs(demo).find((tab) => tab.id === `tab-${id}`);
const focused = () => (focusState.active === focusState.body ? "BODY" : focusState.active?.id || "detached");
const keyEvent = (key, target) => ({ key, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });

async function press(tab, key) {
  const down = keyEvent(key, tab);
  tab.dispatch("keydown", down);
  // A button turns Enter (on keydown) and Space (on keyup) into a click unless the page prevents it.
  if (key === "Enter" && !down.defaultPrevented) tab.dispatch("click", { target: tab, detail: 0 });
  if (key === " ") {
    const up = keyEvent(key, tab);
    tab.dispatch("keyup", up);
    if (!down.defaultPrevented && !up.defaultPrevented) tab.dispatch("click", { target: tab, detail: 0 });
  }
  await settle();
}

async function pointerClick(tab, withFocus = true) {
  if (withFocus) tab.focus();
  tab.dispatch("click", { target: tab, detail: 1 });
  await settle();
}

function assertTabs(demo, selected, label) {
  const tabs = liveTabs(demo);
  assert.equal(tabs.length, 2, `${label}: two tabs`);
  assert.deepEqual(tabs.filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.id), [`tab-${selected}`],
    `${label}: one selected tab`);
  for (const tab of tabs) {
    assert.equal(tab.tabIndex, tab.id === `tab-${selected}` ? 0 : -1, `${label}: roving tabindex sends Tab to the next destination`);
    assert.equal(tab.getAttribute("aria-controls"), "policy-panel", `${label}: aria-controls kept`);
  }
  assert.equal(demo.el("policy-panel").getAttribute("aria-labelledby"), `tab-${selected}`, `${label}: panel labelled by the tab`);
}

async function tabsReady() {
  const demo = await bootJudgeDemo("en");
  await until(() => liveTabs(demo).length === 2 && !demo.el("paired-plan").hidden, "tabs and paired plan");
  return demo;
}

for (const [how, act] of [
  ["click", (tab) => pointerClick(tab)],
  ["Enter", (tab) => { tab.focus(); return press(tab, "Enter"); }],
  ["Space", (tab) => { tab.focus(); return press(tab, " "); }],
]) {
  test(`ABAS-0252: ${how} on a policy tab keeps focus on the selected tab`, async () => {
    const demo = await tabsReady();
    const before = demo.fetchLog.length;
    await act(liveTab(demo, "inclusive"));
    assert.equal(focused(), "tab-inclusive", `${how}: focus stays on the chosen tab, not BODY`);
    assert.ok(liveTabs(demo).includes(focusState.active), `${how}: the focused tab is the live one`);
    assertTabs(demo, "inclusive", how);
    await act(liveTab(demo, "strict"));
    assert.equal(focused(), "tab-strict", `${how}: back to Strict keeps focus`);
    assertTabs(demo, "strict", `${how} back`);
    assert.equal(demo.fetchLog.length, before, `${how}: no new request`);
    assert.deepEqual([focusState.scrolls, focusState.scrollTo], [[], 0], `${how}: no jump`);
  });
}

test("ABAS-0252: arrows, Home and End still move selection and focus to the live tab", async () => {
  const demo = await tabsReady();
  liveTab(demo, "strict").focus();
  for (const [key, expected] of [["ArrowRight", "inclusive"], ["ArrowRight", "strict"], ["ArrowLeft", "inclusive"], ["Home", "strict"], ["End", "inclusive"]]) {
    await press(focusState.active, key);
    assert.equal(focused(), `tab-${expected}`, `${key}: focus follows selection`);
    assert.ok(liveTabs(demo).includes(focusState.active), `${key}: live tab`);
    assertTabs(demo, expected, key);
  }
});

test("ABAS-0252: re-activating the selected tab keeps focus, open plan and details without a new request", async () => {
  const demo = await tabsReady();
  await openPlan(demo);
  await openDetails(demo);
  const [condition, requests] = [demo.el("paired-condition").textContent, demo.fetchLog.length];
  assert.ok(condition.includes(SHIP), "context already shown");
  await pointerClick(liveTab(demo, "strict"));
  assert.equal(focused(), "tab-strict");
  assert.ok(demo.el("paired-plan").open && demo.el("details-disclosure").open, "plan and details stay open");
  assert.equal(demo.el("paired-condition").textContent, condition, "checked context kept");
  assert.ok(deepText(demo.el("provenance-list")).includes(SHIP), "details content kept");
  assert.equal(demo.fetchLog.length, requests, "no new request");
  assertTabs(demo, "strict", "re-activation");
});

test("ABAS-0252 counterproof: activation without focus or by language change does not steal external focus", async () => {
  const demo = await tabsReady();
  const outside = demo.el("prov-jump");
  outside.focus();
  await pointerClick(liveTab(demo, "inclusive"), false);
  assert.equal(focused(), "prov-jump", "touch or programmatic click leaves external focus alone");
  assertTabs(demo, "inclusive", "touch");
  const select = demo.el("lang-select");
  select.focus();
  demo.setLanguage("es");
  await settle();
  assert.equal(focused(), "lang-select", "language change keeps focus on the picker");
  assertTabs(demo, "inclusive", "language");
  assert.deepEqual([focusState.scrolls, focusState.scrollTo], [[], 0], "no jump");
});
