"use strict";

const assert = require("node:assert/strict");
const { webcrypto, createHash } = require("node:crypto");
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
    let raw = fs.readFileSync(full);
    if (options.response) raw = await options.response(rel, raw);
    if (Number.isInteger(raw?.status)) return { ok: false, status: raw.status };

    if (rel === "case.json" && options.editPolicy) {
      const data = JSON.parse(raw);
      options.editPolicy(data.policies);
      raw = Buffer.from(JSON.stringify(data));
    }
    const buf = options.changed && rel === "case.json" ? Buffer.concat([raw, Buffer.from(" ")]) : raw;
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
      body,
      documentElement: { lang },
      title: "",
      get activeElement() { return focusState.active; },
      getElementById: getById,
      createElement: (tag) => makeElement(tag),
    },
    window: {
      history: options.history,
      renderShipmentStress() {},
      scrollTo() { focusState.scrollTo += 1; },
      scrollBy() { focusState.scrollTo += 1; },
    },
    navigator: { language: lang },
    location: { search: "", hash: options.hash || "" },
    fetch: localFetch,
    crypto: webcrypto,
    setTimeout, clearTimeout, AbortController, Uint8Array,
    TextDecoder, Blob, URL,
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
  if (options.setup) options.setup(sandbox, getById);
  vm.runInNewContext(reviewSource, sandbox);
  if (options.verify) {
    for (const asset of ["expiry.js", "verify-evidence.js"]) {
      vm.runInNewContext(fs.readFileSync(path.join(demoDir, asset), "utf8"), sandbox);
    }
  }
  if (options.languageDuringLoad) {
    const select = getById("lang-select");
    select.value = options.languageDuringLoad;
    select.dispatch("change", { target: select });
  }

  // A stored view checks the case digest off the event loop before mounting the tabs.
  // The paired receipt has its own readiness condition (and may remain hidden).
  await until(() => liveTabs({ el: getById }).length === 2 ||
    getById("status-card").getAttribute("data-state") === "error", "case policies or error");

  if (options.verify) {
    await until(() => getById("expiry-compare").children.some((node) =>
      ["exp-table", "exp-error"].includes(node.className)), "expiry table or error");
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
  en: { shipped: /shipped/i, arrival: /arriv|receiv|dock/i, verify: /verif|check|confirm/i,
    claims: /\bdelivered\b|\bin stock\b|\bon hand\b|\blive\b|real[- ]time/i },
  "pt-BR": { shipped: /expedid|enviad/i, arrival: /cheg|receb/i, verify: /verifi|confer|confir|cheq|checa/i,
    claims: /\bentregue|\bem estoque\b|ao vivo|tempo real/i },
  es: { shipped: /despachad|enviad/i, arrival: /lleg|recep|recib/i, verify: /verifi|compr[ou]eb|confirm|revis|cheque/i,
    claims: /\bentregad|\ben (stock|almac[eé]n)\b|en vivo|tiempo real/i },
  "zh-Hans": { shipped: /已发货/, arrival: /到货|收货|抵达|到达|入库时/, verify: /核|确认|检查|查验/,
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
  assert.match(demo.el("paired-download").getAttribute("href"), /^blob:/, `${label}: receipt still downloadable`);
  assert.ok(contextFetches(demo).length <= 1, `${label}: one read at most`);
}

test("EVENTO-0207: first frame stays unchanged and context.json is read only on demand", async () => {
  const demo = await bootJudgeDemo("en");
  const safe = await safeConditions(demo);
  assert.equal(contextFetches(demo).length, 0, "no context read before a disclosure opens");
  assert.equal(demo.el("paired-condition").textContent, safe.en);
  assert.ok(!allText(demo).includes(SHIP), "first frame shows no shipment reference");
  assert.match(demo.el("paired-download").getAttribute("href"), /^blob:/);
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

test("judge returns to the selected rule and language only for this exact case and history entry", async () => {
  const history = { state: { other: 17 }, replaceState(state) { this.state = state; } };
  const demo = await bootJudgeDemo("en", { history });
  demo.setLanguage("es");
  await pointerClick(liveTab(demo, "inclusive"));
  const back = await bootJudgeDemo("en", { history });
  assertTabs(back, "inclusive", "restored");
  assert.equal(back.el("receipt-download").href, "./receipts/inclusive.json");
  assert.equal(back.el("lang-select").value, "es");
  assert.equal(back.el("paired-plan").hidden, true);
  assert.equal(history.state.other, 17);
  const explicit = await bootJudgeDemo("en", { history, languageDuringLoad: "pt-BR" });
  assertTabs(explicit, "inclusive", "restore only the rule");
  assert.equal(explicit.el("lang-select").value, "pt-BR");
  assert.equal(history.state.rushProofView.locale, "pt-BR");
  assert.ok(!JSON.stringify(history.state).includes("50e1fd5c"));
  assertTabs(await bootJudgeDemo("en", { history, changed: true }), "strict", "case bytes changed");
  const unpinned = { state: null, replaceState(state) { this.state = state; } };
  const different = await bootJudgeDemo("en", { history: unpinned, changed: true });
  await pointerClick(liveTab(different, "inclusive"));
  assert.equal(unpinned.state, null, "a different case must not write a preference for this one");
  assertTabs(await bootJudgeDemo(), "strict", "new visit");
  const reset = await bootJudgeDemo("en", { history });
  await pointerClick(liveTab(reset, "strict"));
  assertTabs(await bootJudgeDemo("en", { history }), "strict", "explicit reset");
});

test("inconsistent shelf-life metadata never labels a receipt with another policy", async () => {
  for (const { code } of LANGUAGES) {
    for (const i of [0, 1]) {
      for (const [field, change] of [
        ["accept_day_21", p => { p.accept_day_21 = !p.accept_day_21; }],
        ["accept_day_21", p => { p.accept_day_21 = Number(p.accept_day_21); }],
        ["accept_day_21", p => { delete p.accept_day_21; }],
        ["minimum_days", p => { p.minimum_days = 20; }],
        ["minimum_days", p => { p.minimum_days = "21"; }],
        ["minimum_days", p => { delete p.minimum_days; }],
      ]) {
        const demo = await bootJudgeDemo(code, { editPolicy: rows => change(rows[i]) });
        const policy = i === 0 ? "strict" : "inclusive";
        assert.ok(demo.el("status-detail").textContent.includes(`Invalid ${policy} policy field in case.json: ${field}`));
        assert.equal(demo.el("status-card").getAttribute("role"), "alert", code);
        assert.equal(demo.el("demo-app").hidden, true);
        assert.equal(liveTabs(demo).length, 0);
        assert.deepEqual(demo.fetchLog, ["./case.json"]);
      }
    }
  }
});

test("a consistent second download can only verify the exact case shown by this build", async () => {
  const reload = { en: /Reload the page/, "pt-BR": /Recarregue a página/, es: /Recarga la página/, "zh-Hans": /重新加载页面/ };
  const original = fs.readFileSync(path.join(demoDir, "case.json"));
  const alternate = Buffer.concat([original, Buffer.from(" ")]);
  for (const { code } of LANGUAGES) {
    for (const initial of [original, alternate]) {
      let next = initial;
      const demo = await bootJudgeDemo(code, {
        verify: true,
        response(rel, raw) {
          if (rel === "case.json") return next;
          if (rel !== "verify-manifest.json") return raw;
          const manifest = JSON.parse(raw);
          manifest.files["case.json"] = createHash("sha256").update(next).digest("hex");
          return Buffer.from(JSON.stringify(manifest));
        },
      });
      const btn = demo.el("verify-evidence-btn");
      const panel = demo.el("verify-evidence-panel");
      for (next of [original, alternate, original]) {
        const start = demo.fetchLog.length;
        btn.focus();
        btn.dispatch("click");
        btn.dispatch("click");
        await until(() => btn.getAttribute("aria-busy") === "false", "verification complete");
        assert.equal(demo.fetchLog.length - start, 7, "one manifest and six files");
        if (initial === original && next === original) {
          assert.equal(panel.getAttribute("data-state"), "verified");
        } else {
          assert.equal(panel.getAttribute("data-state"), "inconclusive", code);
          assert.equal(panel.getAttribute("role"), "alert");
          assert.match(deepText(panel), reload[code]);
          assert.ok(!panel.children.some((el) => ["ve-reconcile", "ve-details"].includes(el.className)));
        }
      }
    }
  }
});

test("expiry display and receipt must agree with the case build, even after a consistent rehash", async () => {
  const modified = JSON.parse(fs.readFileSync(path.join(demoDir, "expiry.json"), "utf8"));
  modified.scenarios[2].improved = 7;
  const altered = Buffer.from(JSON.stringify(modified));
  const proofPath = "receipts/expiry-evidence.json";
  const proof = Buffer.concat([fs.readFileSync(path.join(demoDir, proofPath)), Buffer.from(" ")]);
  for (const problem of ["initial", "later", "both", "receipt"]) {
    let initial = true;
    let retry = false;
    const demo = await bootJudgeDemo("en", {
      verify: true,
      response(rel, raw) {
        if (retry) return raw;
        if (rel === "expiry.json" && (problem === "both" || problem === (initial ? "initial" : "later"))) return altered;
        if (rel === proofPath && problem === "receipt") return proof;
        if (rel !== "verify-manifest.json" || problem === "initial") return raw;
        const manifest = JSON.parse(raw);
        const receipt = problem === "receipt";
        manifest.files[receipt ? proofPath : "expiry.json"] = createHash("sha256").update(receipt ? proof : altered).digest("hex");
        return Buffer.from(JSON.stringify(manifest));
      },
    });
    initial = false;
    const panel = demo.el("verify-evidence-panel");
    const host = demo.el("expiry-compare");
    const btn = demo.el("verify-evidence-btn");
    const check = async () => {
      const first = demo.fetchLog.length;
      btn.dispatch("click");
      await until(() => btn.getAttribute("aria-busy") === "false", "completed verification");
      assert.equal(demo.fetchLog.length - first, 7);
      return panel.getAttribute("data-state");
    };
    assert.equal(await check(), "inconclusive", problem);
    assert.match(deepText(panel), /expiry/i);
    assert.equal(panel.getAttribute("role"), "alert");
    retry = true;
    if (problem === "initial" || problem === "both") {
      assert.ok(!host.children.some((x) => x.className === "exp-table"));
      const error = host.children.find((x) => x.className === "exp-error");
      error.children.find((x) => x.className === "exp-retry").dispatch("click");
      await until(() => host.children.some((x) => x.className === "exp-table"), "retry shows the pinned table");
    }
    assert.equal(await check(), "verified", problem);
  }
});

async function arriveAtPlan({ hash = "#paired-plan", type = "navigate", top = 850, action } = {}) {
  const events = new EventTarget();
  const frames = [];
  const demo = await bootJudgeDemo("en", {
    hash,
    setup(sandbox, get) {
      Object.assign(sandbox.window, {
        performance: { getEntriesByType: () => [{ type }] },
        scrollY: 0,
        innerHeight: 720,
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
        requestAnimationFrame: (callback) => frames.push(callback),
      });
      get("paired-heading").getBoundingClientRect = () => ({ top, bottom: top + 105, height: 105 });
    },
  });
  await until(() => !!demo.el("paired-preview").textContent, "paired plan reveal");
  if (action) events.dispatchEvent(new Event(action));
  while (frames.length) frames.shift()();
  return demo;
}

test("the paired fragment reveals a clipped summary once, without focus or disclosure changes", async () => {
  for (const top of [850, 690]) {
    const demo = await arriveAtPlan({ top });
    assert.deepEqual(focusState.scrolls, ["paired-plan"]);
    assert.equal(demo.el("paired-plan").open, false);
    assert.equal(focusState.active, focusState.body);
    demo.setLanguage("es");
    assert.deepEqual(focusState.scrolls, ["paired-plan"]);
    assert.equal(demo.fetchLog.filter((url) => url.endsWith("paired-promises.json")).length, 1);
  }
});

test("ordinary entry, restoration, an already visible summary or intervening input keep their position", async () => {
  for (const options of [
    { hash: "" }, { hash: "#expiry-compare" }, { type: "reload" }, { type: "back_forward" }, { top: 80 },
    ...["pointerdown", "wheel", "touchstart", "keydown", "focusin", "hashchange", "popstate", "pagehide", "scroll"]
      .map((action) => ({ action })),
  ]) {
    await arriveAtPlan(options);
    assert.deepEqual(focusState.scrolls, [], JSON.stringify(options));
  }
});

test("listing shortcut follows the verified Strict target, including language and policy changes", async () => {
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const demo = await bootJudgeDemo("en", { response: async (file, bytes) => {
    if (file === "receipts/paired-promises.json") await gate;
    return bytes;
  }});
  const jump = demo.el("paired-jump");
  assert.equal(jump.getAttribute("href"), null);
  assert.equal(demo.el("paired-wait").getAttribute("data-current"), "true");
  resume();
  await until(() => jump.getAttribute("href") === "#paired-plan", "verified entry");
  for (const { code } of LANGUAGES) {
    demo.setLanguage(code);
    assert.equal(jump.textContent, demo.el("paired-title").textContent.split(" · ")[0]);
    assert.equal(demo.el("paired-plan").hidden, false);
    clickPolicy(demo, "inclusive");
    assert.equal(jump.getAttribute("href"), null);
    assert.equal(demo.el("plan-entry").hidden, true);
    clickPolicy(demo, "strict");
    assert.equal(jump.getAttribute("href"), "#paired-plan");
  }
});

test("listing shortcut explains an unverified receipt and cannot point to a hidden plan", async () => {
  const demo = await bootJudgeDemo("en", { response: (file, bytes) =>
    file === "receipts/paired-promises.json" ? Buffer.concat([bytes, Buffer.from(" ")]) : bytes });
  const problem = demo.el("paired-failed");
  await until(() => problem.getAttribute("data-current") === "true", "unverified notice");
  for (const { code } of LANGUAGES) {
    demo.setLanguage(code);
    assert.ok(problem.textContent);
    assert.equal(demo.el("paired-jump").getAttribute("href"), null);
    assert.equal(demo.el("paired-plan").hidden, true);
  }
});

test("entry opens once on unmodified activation and leaves browser navigation alone", async () => {
  const frames = [];
  let here;
  const demo = await bootJudgeDemo("en", { setup(env) {
    here = env.location;
    env.window.requestAnimationFrame = cb => frames.push(cb);
  }});
  const link = demo.el("paired-jump"), panel = demo.el("paired-plan");
  await until(() => link.getAttribute("href") === "#paired-plan", "verified link");
  const activate = opts => link.dispatch("click", { button: 0, isTrusted: true, ...opts });
  assert.equal(frames.length, 0);
  for (const opts of [{ button: 1 }, { ctrlKey: true }, { metaKey: true }, { altKey: true },
    { shiftKey: true }, { defaultPrevented: true }, { isTrusted: false }]) activate(opts);
  assert.equal(frames.length, 0);
  activate({});
  assert.equal(frames.length, 1);
  here.hash = "#native-proof";
  frames.shift()();
  assert.equal(panel.open, false);
  here.hash = "#paired-plan";
  activate({});
  demo.el("lang-select").focus();
  frames.shift()();
  assert.equal(focused(), "lang-select");
  assert.equal(panel.open, false);
  link.focus();
  activate({});
  clickPolicy(demo, "inclusive");
  frames.shift()();
  assert.equal(panel.open, false);
  clickPolicy(demo, "strict");
  link.focus();
  activate({ detail: 0 });
  frames.shift()();
  assert.equal(panel.open, true);
  assert.equal(focused(), "paired-heading");
});

test("Tab before the first frame starts at the plan summary exactly once", async () => {
  const frames = [], listeners = new Set();
  let here;
  const demo = await bootJudgeDemo("en", { setup(env) {
    here = env.location;
    env.window.requestAnimationFrame = cb => frames.push(cb);
    env.window.addEventListener = (type, fn) => { if (type === "keydown") listeners.add(fn); };
    env.window.removeEventListener = (type, fn) => { if (type === "keydown") listeners.delete(fn); };
  }});
  const link = demo.el("paired-jump"), panel = demo.el("paired-plan");
  await until(() => link.getAttribute("href") === "#paired-plan", "verified link");
  function activate() {
    link.focus();
    link.dispatch("click", { button: 0, isTrusted: true, detail: 0 });
    here.hash = "#paired-plan";
    assert.equal(listeners.size, 1);
  }
  function tab(opts) {
    for (const fn of [...listeners]) fn({ key: "Tab", isTrusted: true, ...opts,
      preventDefault() { assert.fail("keep the native Tab action"); } });
  }
  for (const opts of [{ shiftKey: true }, { ctrlKey: true }, { defaultPrevented: true }]) {
    activate();
    tab(opts);
    assert.equal(listeners.size, 0);
    frames.shift()();
    assert.equal(panel.open, false);
    assert.equal(focused(), "paired-jump");
  }
  activate();
  demo.el("lang-select").focus();
  tab();
  frames.shift()();
  assert.equal(focused(), "lang-select");
  assert.equal(panel.open, false);
  activate();
  activate();
  frames.shift()();
  tab({ isTrusted: false });
  tab({ isComposing: true });
  assert.equal(panel.open, false);
  tab();
  assert.equal(panel.open, true);
  assert.equal(focused(), "paired-heading");
  assert.equal(listeners.size, 0);
  demo.el("paired-download").focus();
  frames.shift()();
  assert.equal(focused(), "paired-download");
  activate();
  frames.shift()();
  assert.equal(listeners.size, 0);
});

test("entry stylesheet and secondary fallback ship with the page", () => {
  const html = fs.readFileSync(path.join(demoDir, "index.html"), "utf8");
  assert.match(html, /<a id="paired-jump" class="btn-secondary">/);
  assert.match(html, /<link rel="stylesheet" href="\.\/plan-entry\.css">/);
  const css = fs.readFileSync(path.join(demoDir, "plan-entry.css"), "utf8");
  assert.match(css, /#paired-jump\s*\{[^}]*min-height:\s*44px/);
  assert.match(css, /#paired-jump:focus-visible/);
});

test("the collapsed paired summary names unmet FEFO promises, not the two original-plan swaps", async () => {
  const receipt = JSON.parse(fs.readFileSync(path.join(demoDir, "receipts/paired-promises.json"), "utf8"));
  const plan = receipt.alternative;
  const unmet = Object.values(plan.lost_fefo_by_date).reduce((sum, count) => sum + count, 0);
  assert.equal(unmet, receipt.fefo_orders - plan.kept_fefo);
  assert.notEqual(unmet, plan.replaced_from_published.length);
  const demo = await bootJudgeDemo("en");
  for (const { code } of LANGUAGES) {
    demo.setLanguage(code);
    const preview = demo.el("paired-preview").textContent;
    assert.match(preview, /\+5(?!\d)/);
    assert.match(preview, new RegExp(`(?:^|[^0-9])${unmet}(?![0-9])`), code + ": state the FEFO shortfall without subtraction");
    assert.doesNotMatch(preview, /[{}]/);
  }
});

test("both paired links share the exact verified bytes across language changes", async () => {
  const demo = await bootJudgeDemo("en");
  const expected = fs.readFileSync(path.join(demoDir, "receipts/paired-promises.json"));
  const url = demo.el("paired-download").getAttribute("href");
  assert.match(url, /^blob:/);
  try {
    const saved = require("node:buffer").resolveObjectURL(url);
    assert.equal(saved.type, "application/json");
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()), expected);
    for (const {code} of LANGUAGES) {
      demo.setLanguage(code);
      const row = demo.el("provenance-list").children.find(item => item.dataset.plan === "paired");
      const link = row.children[1].children[0];
      assert.equal(link.href, url);
      assert.equal(link.download, "rushproof-paired-promises.json");
      const { receipt } = JSON.parse(expected);
      const date = new Intl.DateTimeFormat(code, {
        day: "numeric", month: "short", timeZone: "UTC",
      }).format(new Date(receipt.expires_on));
      const label = demo.el("paired-download").textContent;
      assert.equal(link.textContent, label, code + ": both links describe the same download");
      assert.ok(label.includes(String(receipt.quantity)), code + ": show the quantity in the file");
      assert.ok(label.includes(date), code + ": show the expiry in the file");
      assert.doesNotMatch(label, /[{}]/);
      assert.equal(demo.el("paired-download").getAttribute("href"), url);
    }
    assert.equal(demo.fetchLog.filter(s => s.endsWith("/paired-promises.json")).length, 1);
  } finally {
    URL.revokeObjectURL(url);
  }
});

test("no unverified network link remains if the receipt cannot be saved", async () => {
  const demo = await bootJudgeDemo("en", {
    setup(env) {
      env.URL = class extends URL {
        static createObjectURL() { throw new Error("storage unavailable"); }
      };
    },
  });
  await until(() => demo.el("paired-failed").getAttribute("data-current") === "true", "refusal notice");
  demo.setLanguage("zh-Hans");
  assert.equal(demo.el("paired-failed").textContent, "回执无法下载");
  assert.equal(demo.el("paired-download").getAttribute("href"), null);
  assert.equal(demo.el("paired-plan").hidden, true);
  assert.ok(!demo.el("provenance-list").children.some(row => row.dataset.plan === "paired"));
});

// Receipt-only errors must not reset the verified case or reuse an unverified link.
const receiptFile = "receipts/paired-promises.json";
async function receiptFixture(plan) {
  const calls = { receipt: 0, case: 0 };
  const demo = await bootJudgeDemo("en", { response: async (file, bytes) => {
    if (file === "case.json") calls.case++;
    if (file !== receiptFile) return bytes;
    const step = plan[Math.min(calls.receipt++, plan.length - 1)];
    if (typeof step === "function") return step(bytes);
    if (step === "503") return { status: 503 };
    if (step === "reject") throw new TypeError("network");
    if (step === "tamper") return Buffer.concat([bytes, Buffer.from(" ")]);
    return bytes;
  }});
  const failure = demo.el("paired-failed");
  await until(() => failure.getAttribute("data-current") === "true", "receipt failure");
  assert.equal(demo.el("demo-app").hidden, false);
  assert.equal(demo.el("status-card").hidden, true);
  assert.equal(demo.el("paired-jump").getAttribute("href"), null);
  assert.equal(demo.el("paired-download").getAttribute("href"), null);
  assert.equal(demo.el("paired-plan").hidden, true);
  const retry = demo.el("paired-retry");
  return { demo, calls, failure, retry, reason: () => failure.getAttribute("data-reason") };
}

test("receipt only: 503 and rejected bytes explain different failures in every locale", async () => {
  const a = await receiptFixture(["503"]), b = await receiptFixture(["tamper"]);
  for (const { code } of LANGUAGES) {
    a.demo.setLanguage(code);
    b.demo.setLanguage(code);
    assert.equal(a.reason(), "unavailable");
    assert.equal(b.reason(), "unverified");
    assert.ok(a.failure.textContent && b.failure.textContent && a.retry.textContent);
    assert.notEqual(a.failure.textContent, b.failure.textContent);
    assert.equal(a.retry.hidden, false);
    assert.equal(b.retry.hidden, true);
  }
  b.retry.dispatch("click");
  assert.equal(b.calls.receipt, 1);
});

test("receipt only: a network rejection offers a retry", async () => {
  const { retry, reason } = await receiptFixture(["reject"]);
  assert.equal(reason(), "unavailable");
  assert.equal(retry.hidden, false);
});

test("receipt only: a verified retry restores the comparator without a second case", async () => {
  const { demo, calls, retry } = await receiptFixture(["503", "ok"]);
  retry.dispatch("click");
  await until(() => demo.el("paired-jump").getAttribute("href") === "#paired-plan", "verified retry");
  assert.deepEqual(calls, { receipt: 2, case: 1 });
  assert.equal(demo.el("paired-plan").hidden, false);
  assert.equal(retry.hidden, true);
  assert.match(demo.el("paired-download").getAttribute("href"), /^blob:/);
  clickPolicy(demo, "inclusive");
  assert.equal(demo.el("paired-jump").getAttribute("href"), null);
  clickPolicy(demo, "strict");
  assert.equal(demo.el("paired-jump").getAttribute("href"), "#paired-plan");
});

test("receipt only: a retry cannot accept modified bytes", async () => {
  const { demo, reason, retry } = await receiptFixture(["503", "tamper"]);
  retry.dispatch("click");
  await until(() => reason() === "unverified", "integrity refusal", 1000);
  assert.equal(retry.hidden, true);
  assert.equal(demo.el("paired-download").getAttribute("href"), null);
  assert.equal(demo.el("paired-plan").hidden, true);
});

test("receipt only: retain focus and ignore duplicate retry while checking", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { calls, retry } = await receiptFixture(["503", async bytes => { await gate; return bytes; }]);
  retry.focus();
  retry.dispatch("click");
  retry.dispatch("click");
  assert.equal(retry.hidden, false);
  assert.equal(retry.getAttribute("aria-disabled"), "true");
  assert.equal(calls.receipt, 2);
  release();
  await until(() => retry.hidden, "verified and hidden");
});

test("receipt only: switching policy during retry does not force Strict or steal focus", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { demo, calls, retry } = await receiptFixture(["503", async bytes => { await gate; return bytes; }]);
  retry.dispatch("click");
  clickPolicy(demo, "inclusive");
  release();
  await until(() => demo.el("paired-download").getAttribute("href"), "verified receipt stored");
  assert.equal(demo.el("paired-plan").hidden, true);
  assert.equal(demo.el("plan-entry").hidden, true);
  assert.equal(calls.case, 1);
  clickPolicy(demo, "strict");
  assert.equal(demo.el("paired-plan").hidden, false);
});

test("receipt only: keyboard focus follows the result only if retry still owns it", async () => {
  for (const [step, target] of [["ok", "paired-heading"], ["tamper", "paired-failed"], ["503", "paired-retry"]]) {
    const { demo, retry } = await receiptFixture(["503", step]);
    retry.focus();
    retry.dispatch("click");
    await until(() => retry.getAttribute("aria-disabled") === "false", step);
    assert.equal(focusState.active, demo.el(target), step);
  }
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { demo, retry } = await receiptFixture(["503", async bytes => { await gate; return bytes; }]);
  retry.focus();
  retry.dispatch("click");
  demo.el("lang-select").focus();
  release();
  await until(() => demo.el("paired-jump").getAttribute("href") === "#paired-plan", "ready");
  assert.equal(focusState.active, demo.el("lang-select"));
});

const physicalClaim = /\b(arrived|received|in stock|in transit|chegou|em estoque|a caminho|en camino|en stock)\b|llegó|recibid|recebid|em trânsito|en tránsito|已到货|在途|已收货|\{\w+\}/i;

test("the dock guard catches physical claims including accented endings", () => {
  for (const claim of ["El envío llegó.", "recibido", "en tránsito", "em estoque", "received", "已到货"]) {
    assert.match(claim, physicalClaim);
  }
});

test("the dock distinguishes expected quantities, assumed expiry and physical checks without context", async () => {
  const demo = await bootJudgeDemo("en");
  const safe = await safeConditions(demo);
  const checks = {
    en: [/expected/i, /assum/i, /arrival unverified/i, /quantity/i, /expiry/i, /saved|replay/i],
    "pt-BR": [/previst/i, /hipótese|hipotética/i, /chegada a confirmar/i, /quantidade/i, /validade/i, /gravado|salv/i],
    es: [/previst/i, /hipótesis|hipotética/i, /llegada por confirmar/i, /cantidad/i, /caducidad/i, /guardad/i],
    "zh-Hans": [/预计/, /假设/, /到货待确认/, /数量/, /有效期/, /已保存|回放/],
  };
  for (const [code, [expected, assumption, arrival, quantity, expiry, saved]] of Object.entries(checks)) {
    demo.setLanguage(code);
    const main = demo.el("sim-notice").textContent;
    const scope = demo.el("native-proof-scope").textContent;
    for (const fact of [expected, assumption, /117/, /PART001/, /13/]) assert.match(main, fact);
    for (const fact of [arrival, assumption, /13/]) assert.match(safe[code], fact);
    for (const fact of [quantity, expiry, saved, /SCO/]) assert.match(scope, fact);
    assert.doesNotMatch(scope, /117|2027|a91f55ee/);
    for (const line of [main, safe[code], scope]) {
      assert.doesNotMatch(line, physicalClaim);
    }
  }
  assert.equal(contextFetches(demo).length, 0);
});
