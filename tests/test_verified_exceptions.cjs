"use strict";

const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const demoDir = path.join(__dirname, "../judge-demo");
const scriptSource = fs.readFileSync(path.join(demoDir, "verify-evidence.js"), "utf8");
const cssSource = fs.readFileSync(path.join(demoDir, "verify-evidence.css"), "utf8");

const EXPECTED_LOST = [
  { prefix: "5dd8951b", date: "2026-12-17" },
  { prefix: "b6e91426", date: "2026-12-18" },
  { prefix: "f43b0052", date: "2026-12-19" },
];

function readLocalAsset(url) {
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
}

function bootVerifyEvidence(fetchImpl, { lang = "en", policy = "strict", includeStress = true, stressValue = "0", reducedMotion = false } = {}) {
  const byId = new Map();
  const scrolls = [];
  const history = { calls: 0, pushState() { history.calls += 1; }, replaceState() { history.calls += 1; } };
  let activeElement = null;

  function makeElement(tag, id = "") {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    let disabled = false;

    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: "",
      textContent: "",
      title: "",
      value: "",
      hidden: false,
      open: false,
      children,
      parentNode: null,
      get disabled() { return disabled; },
      set disabled(val) {
        const next = Boolean(val);
        disabled = next;
        if (next && activeElement === el) activeElement = body;
      },
      focus() {
        if (!disabled) activeElement = el;
      },
      setAttribute(name, value) {
        attrs.set(name, String(value));
        if (name === "disabled") el.disabled = true;
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      removeAttribute(name) {
        attrs.delete(name);
        if (name === "disabled") el.disabled = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const type = typeof ev === "string" ? ev : ev.type;
        const eventObj = typeof ev === "string" ? { type, target: el } : ev;
        return Promise.all((listeners.get(type) || []).map((fn) => fn(eventObj)));
      },
      click() {
        if (disabled) return;
        el.lastClick = { type: "click", target: el, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        return Promise.all((listeners.get("click") || []).map((fn) => fn(el.lastClick)));
      },
      scrollIntoView(options) { scrolls.push({ id: el.id, options }); },
      after(...items) {
        let at = el.parentNode.children.indexOf(el) + 1;
        for (const item of items) { if (item.parentNode) item.remove(); item.parentNode = el.parentNode; el.parentNode.children.splice(at++, 0, item); }
      },
      replaceChildren(...items) {
        children.length = 0;
        for (const item of items) {
          if (item && typeof item === "object") item.parentNode = el;
          children.push(item);
        }
      },
      append(...items) {
        for (const item of items) {
          if (item && typeof item === "object") item.parentNode = el;
          children.push(item);
        }
      },
      appendChild(item) {
        if (item && typeof item === "object") item.parentNode = el;
        children.push(item);
        return item;
      },
      remove() {
        if (el.parentNode) {
          const idx = el.parentNode.children.indexOf(el);
          if (idx >= 0) el.parentNode.children.splice(idx, 1);
          el.parentNode = null;
        }
      },
      querySelector(selector) {
        return findFirst(el, selector);
      },
      querySelectorAll(selector) {
        const out = [];
        collectAll(el, selector, out);
        return out;
      },
    };
    return el;
  }

  function matchesSimple(node, selector) {
    if (!node || typeof node !== "object" || !node.tagName) return false;
    const sel = selector.trim();
    if (sel.startsWith("#")) return node.id === sel.slice(1);
    if (sel.startsWith(".")) {
      return String(node.className || "").split(/\s+/).includes(sel.slice(1));
    }
    const attrRole = /^\[role="([^"]+)"\]\[aria-selected="([^"]+)"\]$/.exec(sel);
    if (attrRole) {
      return node.getAttribute("role") === attrRole[1] && node.getAttribute("aria-selected") === attrRole[2];
    }
    const tagClass = /^([a-z]+)\.([a-z0-9_-]+)$/i.exec(sel);
    if (tagClass) {
      return node.tagName === tagClass[1].toUpperCase()
        && String(node.className || "").split(/\s+/).includes(tagClass[2]);
    }
    const tagAttr = /^([a-z]+)\[([a-z0-9_-]+)\]$/i.exec(sel);
    if (tagAttr) {
      return node.tagName === tagAttr[1].toUpperCase() && node.getAttribute(tagAttr[2]) !== null;
    }
    return node.tagName === sel.toUpperCase();
  }

  function collectAll(root, selector, out) {
    for (const child of root.children || []) {
      if (typeof child !== "object" || !child) continue;
      if (matchesSimple(child, selector)) out.push(child);
      collectAll(child, selector, out);
    }
  }

  function findFirst(root, selector) {
    const out = [];
    collectAll(root, selector, out);
    return out[0] || null;
  }

  const body = makeElement("body", "body");
  activeElement = body;

  const btn = makeElement("button", "verify-evidence-btn");
  const panel = makeElement("div", "verify-evidence-panel");
  panel.hidden = true;
  const paired = makeElement("details", "paired-plan");
  const shortcut = makeElement("button", "paired-check-exceptions");
  shortcut.hidden = true;
  paired.append(shortcut);
  body.append(paired);
  byId.set(paired.id, paired);
  byId.set(shortcut.id, shortcut);
  const provJump = makeElement("a", "prov-jump");
  const langSelect = makeElement("select", "lang-select");
  langSelect.value = lang;

  const tablist = makeElement("div", "policy-tablist");
  tablist.setAttribute("role", "tablist");
  const tabStrict = makeElement("button", "tab-strict");
  tabStrict.setAttribute("role", "tab");
  tabStrict.setAttribute("aria-selected", policy === "strict" ? "true" : "false");
  const tabInclusive = makeElement("button", "tab-inclusive");
  tabInclusive.setAttribute("role", "tab");
  tabInclusive.setAttribute("aria-selected", policy === "inclusive" ? "true" : "false");
  tablist.append(tabStrict, tabInclusive);

  const policyPanel = makeElement("div", "policy-panel");
  policyPanel.setAttribute("aria-labelledby", policy === "strict" ? "tab-strict" : "tab-inclusive");

  body.append(langSelect, tablist, policyPanel, btn, panel, provJump);
  for (const node of [btn, panel, provJump, langSelect, tablist, tabStrict, tabInclusive, policyPanel]) {
    byId.set(node.id, node);
  }

  if (/id="paired-return"/.test(indexSource)) {
    const declared = makeElement("button", "paired-return");
    declared.hidden = true;
    btn.after(declared);
    byId.set(declared.id, declared);
  }
  const stress = makeElement("details", "shipment-stress");
  stress.hidden = !includeStress;
  paired.append(stress);
  byId.set(stress.id, stress);
  let stressChoice = null;
  if (includeStress) {
    stressChoice = makeElement("select", "stress-choice");
    stressChoice.value = stressValue;
    body.append(stressChoice);
    byId.set(stressChoice.id, stressChoice);
  }

  const docListeners = new Map();
  const doc = {
    readyState: "complete",
    body,
    documentElement: { lang },
    get activeElement() { return activeElement; },
    getElementById: (id) => byId.get(id) || null,
    querySelector: (selector) => findFirst(body, selector),
    querySelectorAll: (selector) => {
      const out = [];
      collectAll(body, selector, out);
      return out;
    },
    createElement: (tag) => makeElement(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const type = typeof ev === "string" ? ev : ev.type;
      return Promise.all((docListeners.get(type) || []).map((fn) => fn(ev)));
    },
  };

  const releaseFiles = JSON.parse(fs.readFileSync(path.join(demoDir, "verify-manifest.json"), "utf8")).files;
  const sandbox = {
    window: { innerHeight: 720, history, matchMedia: (q) => ({ matches: reducedMotion && /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} }) },
    history,
    location: { hash: "", href: "" },
    document: doc,
    fetch: fetchImpl,
    crypto: webcrypto,
    RushProofActiveCase: Object.freeze({ sha256: releaseFiles["case.json"] }),
    RushProofExpiryEvidence: Object.freeze({
      sha256: releaseFiles["expiry.json"],
      receiptSHA: releaseFiles["receipts/expiry-evidence.json"],
    }),
    AbortController,
    setTimeout(fn, ms) {
      const t = setTimeout(fn, ms);
      if (t && typeof t.unref === "function") t.unref();
      return t;
    },
    clearTimeout,
    Promise,
    Object,
    Array,
    String,
    Number,
    Set,
    Map,
    Uint8Array,
    TextDecoder,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  };

  sandbox.matchMedia = sandbox.window.matchMedia;
  vm.runInNewContext(scriptSource, sandbox);
  return { win: sandbox.window, scrolls, history, location: sandbox.location, doc, body, btn, panel, paired, shortcut, provJump, langSelect, tablist, tabStrict, tabInclusive, policyPanel, stressChoice };
}

function selectPolicy(env, nextPolicy) {
  env.tabStrict.setAttribute("aria-selected", nextPolicy === "strict" ? "true" : "false");
  env.tabInclusive.setAttribute("aria-selected", nextPolicy === "inclusive" ? "true" : "false");
  env.policyPanel.setAttribute("aria-labelledby", nextPolicy === "strict" ? "tab-strict" : "tab-inclusive");
  const target = nextPolicy === "strict" ? env.tabStrict : env.tabInclusive;
  return Promise.all([
    target.click(),
    env.tablist.dispatchEvent({ type: "click", target }),
    env.doc.dispatchEvent({ type: "click", target }),
  ]);
}

function getExceptionsElements(panel) {
  const label = panel.querySelector(".ve-exceptions-label");
  const list = panel.querySelector("ul.ve-exceptions");
  return { label, list };
}

function assertExpectedThreeExceptions(panel) {
  const reconcile = panel.querySelector(".ve-reconcile");
  assert.ok(reconcile, ".ve-reconcile must be rendered");
  const { label, list } = getExceptionsElements(panel);
  assert.ok(label, ".ve-exceptions-label must be rendered after .ve-reconcile");
  assert.ok(label.textContent.trim().length > 0, ".ve-exceptions-label must have context text");
  assert.ok(list, "ul.ve-exceptions must be rendered after .ve-reconcile");

  const idxReconcile = panel.children.indexOf(reconcile);
  const idxLabel = panel.children.indexOf(label);
  const idxList = panel.children.indexOf(list);
  assert.ok(idxReconcile >= 0 && idxLabel > idxReconcile && idxList > idxLabel, "order: .ve-reconcile -> .ve-exceptions-label -> ul.ve-exceptions");

  const items = list.children.filter((c) => c.tagName === "LI");
  assert.equal(items.length, 3, "ul.ve-exceptions must render exactly 3 li items");

  const parsed = items.map((li) => {
    const code = li.querySelector("code");
    const time = li.querySelector("time[datetime]");
    assert.ok(code, "each li must contain <code>");
    assert.ok(time, "each li must contain <time datetime>");
    return {
      prefix: code.textContent.trim(),
      date: time.getAttribute("datetime"),
    };
  });
  assert.deepEqual(parsed, EXPECTED_LOST, "must list the exact 3 FEFO orders left out by paired strict plan");
}

test("positive: strict + default stress (value=0) renders .ve-exceptions-label and ul.ve-exceptions with 3 FEFO-dropped IDs and dates without stealing focus", async () => {
  const env = bootVerifyEvidence(async (url) => readLocalAsset(url), {
    lang: "en",
    policy: "strict",
    includeStress: true,
    stressValue: "0",
  });

  env.btn.focus();
  await env.btn.click();

  assert.equal(env.panel.getAttribute("data-state"), "verified");
  assert.equal(env.doc.activeElement, env.btn, "verification must not steal focus");
  assertExpectedThreeExceptions(env.panel);
});

test("positive: strict with absent #stress-choice still renders the 3 verified exceptions", async () => {
  const env = bootVerifyEvidence(async (url) => readLocalAsset(url), {
    lang: "en",
    policy: "strict",
    includeStress: false,
  });

  await env.btn.click();
  assert.equal(env.panel.getAttribute("data-state"), "verified");
  assertExpectedThreeExceptions(env.panel);
});

test("positive: hides ul.ve-exceptions on inclusive tab or non-default stress scenario (value=1)", async () => {
  const env = bootVerifyEvidence(async (url) => readLocalAsset(url), {
    lang: "en",
    policy: "strict",
    includeStress: true,
    stressValue: "0",
  });

  await env.btn.click();
  assertExpectedThreeExceptions(env.panel);

  // Switch to inclusive tab -> must hide exceptions
  await selectPolicy(env, "inclusive");
  await new Promise(resolve => setTimeout(resolve, 0)); // flush queueSync after tab click
  const afterInclusive = getExceptionsElements(env.panel);
  assert.equal(Boolean(afterInclusive.list && !afterInclusive.list.hidden), false, "inclusive policy must hide ul.ve-exceptions");

  // Switch back to strict, then change stress-choice to non-default ('1') -> must hide exceptions
  await selectPolicy(env, "strict");
  await new Promise(resolve => setTimeout(resolve, 0));
  assertExpectedThreeExceptions(env.panel);
  env.stressChoice.value = "1";
  await env.stressChoice.dispatchEvent({ type: "change", target: env.stressChoice });
  await env.doc.dispatchEvent({ type: "change", target: env.stressChoice }); // delegated change listener
  await new Promise(resolve => setTimeout(resolve, 0));
  const afterStress = getExceptionsElements(env.panel);
  assert.equal(Boolean(afterStress.list && !afterStress.list.hidden), false, "non-default stress scenario must hide ul.ve-exceptions");
});

test("positive: translates .ve-exceptions-label across all 4 languages while keeping 8-char codes and ISO dates", async () => {
  const labels = new Set();
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const env = bootVerifyEvidence(async (url) => readLocalAsset(url), {
      lang,
      policy: "strict",
      includeStress: true,
      stressValue: "0",
    });
    await env.btn.click();
    assertExpectedThreeExceptions(env.panel);
    labels.add(env.panel.querySelector(".ve-exceptions-label").textContent.trim());
  }
  assert.equal(labels.size, 4, "all 4 languages must provide distinct .ve-exceptions-label copy");
});

test("negative: pre-click first-minute state keeps panel hidden with no ul.ve-exceptions", () => {
  const env = bootVerifyEvidence(async (url) => readLocalAsset(url));
  assert.equal(env.panel.hidden, true);
  assert.equal(env.panel.querySelector("ul.ve-exceptions"), null);
  assert.equal(env.panel.querySelector(".ve-exceptions-label"), null);
});

test("negative: tampered paired-promises.json fails closed and never renders ul.ve-exceptions", async () => {
  const env = bootVerifyEvidence(async (url) => {
    const asset = readLocalAsset(url);
    if (!String(url).includes("paired-promises.json")) return asset;
    const raw = JSON.parse(fs.readFileSync(path.join(demoDir, "receipts/paired-promises.json"), "utf8"));
    raw.protected_count = 122;
    const tampered = Buffer.from(JSON.stringify(raw), "utf8");
    return {
      ok: true,
      status: 200,
      async json() { return raw; },
      async arrayBuffer() { return tampered.buffer.slice(tampered.byteOffset, tampered.byteOffset + tampered.byteLength); },
    };
  });

  await env.btn.click();
  assert.notEqual(env.panel.getAttribute("data-state"), "verified");
  assert.equal(env.panel.querySelector("ul.ve-exceptions"), null);
  assert.equal(env.panel.querySelector(".ve-exceptions-label"), null);
});

test("negative: manifest 503 failure never renders ul.ve-exceptions", async () => {
  const env = bootVerifyEvidence(async (url) => {
    if (String(url).includes("verify-manifest.json")) return { ok: false, status: 503 };
    return readLocalAsset(url);
  });

  await env.btn.click();
  assert.equal(env.panel.getAttribute("data-state"), "inconclusive");
  assert.equal(env.panel.querySelector("ul.ve-exceptions"), null);
  assert.equal(env.panel.querySelector(".ve-exceptions-label"), null);
});

test("css: verify-evidence.css scopes .ve-exceptions-label and ul.ve-exceptions under .ve-panel without global rules or card boxes", () => {
  assert.match(cssSource, /\.ve-panel\s+\.ve-exceptions-label\s*\{[^}]*overflow-wrap:\s*anywhere;/s);
  assert.match(cssSource, /\.ve-panel\s+ul\.ve-exceptions\s*\{[^}]*list-style:\s*none;/s);
  assert.match(cssSource, /\.ve-panel\s+ul\.ve-exceptions\s+li\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(cssSource, /\.ve-panel\s+ul\.ve-exceptions\s+code\s*\{[^}]*font-family:/s);
  assert.match(cssSource, /\.ve-panel\s+ul\.ve-exceptions\s+time\s*\{/s);
  assert.doesNotMatch(cssSource, /^\s*(ul|li|code|time)\s*\{/m, "no global element rules added");
});

const indexSource = fs.readFileSync(path.join(demoDir, "index.html"), "utf8");
const reviewSource = fs.readFileSync(path.join(demoDir, "review.js"), "utf8");
const MANIFEST_RE = /verify-manifest\.json/;
const LANGS = ["en", "pt-BR", "es", "zh-Hans"];
const CLAIMS = /deliver|entreg|送达|交付|guarant|garant|certain|certez|top\s*5|first place|primeiro lugar|primer lugar|第一名/i;
const THREE = /\b3\b|three|três|tres|三/i;

test("the three-promise check is next to the decision and respects hidden even with .btn styles", () => {
  assert.match(indexSource, /id="paired-target"[^>]*><\/p>\s*<button\b[^>]*id="paired-check-exceptions"[^>]*\shidden\b/);
  assert.match(cssSource, /#paired-check-exceptions\[hidden\]\s*\{[^}]*display:\s*none;/);
  const sources = reviewSource + scriptSource;
  for (const { prefix } of EXPECTED_LOST) {
    const count = sources.split(prefix).length - 1;
    assert.ok(count <= 1, `${prefix} appears ${count} times: reuse the existing list`);
  }
});

test("paired shortcut uses the single verifier, keeps later focus and reuses the verified list", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const requests = [];
  const env = bootVerifyEvidence(async (url) => {
    requests.push(url);
    if (MANIFEST_RE.test(url)) await gate;
    return readLocalAsset(url);
  });
  assert.equal(env.shortcut.hidden, false);
  assert.deepEqual(requests, []);
  const check = env.shortcut.click();
  assert.equal(env.doc.activeElement?.id, env.btn.id);
  assert.equal(env.panel.getAttribute("data-state"), "pending");
  assert.equal(env.shortcut.getAttribute("aria-disabled"), "true");
  env.provJump.getBoundingClientRect = () => ({ top: 100, bottom: 144 });
  env.provJump.focus();
  await env.shortcut.click();
  await env.btn.click();
  assert.equal(requests.length, 1);
  release();
  await check;
  assert.equal(env.doc.activeElement?.id, env.provJump.id);
  assertExpectedThreeExceptions(env.panel);
  await env.shortcut.click();
  assert.equal(env.doc.activeElement?.id, env.btn.id);
  assert.equal(env.panel.querySelectorAll("ul.ve-exceptions").length, 1);
  assert.equal(requests.length, 7, "one manifest and its six files");
});

test("paired shortcut follows locale, strict policy and the default shipment", async () => {
  const env = bootVerifyEvidence(async () => ({ ok: false, status: 503 }));
  const labels = new Set();
  for (const lang of LANGS) {
    env.langSelect.value = lang;
    await env.langSelect.dispatchEvent("change");
    const label = env.shortcut.textContent;
    assert.match(label, /FEFO/);
    assert.match(label, /left out|de fora|fuera del plan|未覆盖/);
    assert.doesNotMatch(label, /unmet|pendentes|pendientes|cancel|delay|atraso/i);
    assert.match(label, THREE);
    assert.doesNotMatch(label, CLAIMS);
    labels.add(label);
  }
  assert.equal(labels.size, LANGS.length);
  for (const [policy, scenario, visible] of [["inclusive", "0", false], ["strict", "1", false], ["strict", "0", true]]) {
    env.stressChoice.value = scenario;
    await selectPolicy(env, policy);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(env.shortcut.hidden, !visible);
  }
  await env.shortcut.click();
  assert.equal(env.doc.activeElement?.id, env.btn.id);
  assert.equal(env.panel.getAttribute("data-state"), "inconclusive");
  assert.equal(env.panel.querySelector("ul.ve-exceptions"), null);
});

test("no shortcut without the paired plan or an explicit default scenario", async () => {
  const env = bootVerifyEvidence(readLocalAsset, { includeStress: false });
  assert.equal(env.shortcut.hidden, true);
  const hidden = bootVerifyEvidence(readLocalAsset);
  hidden.paired.hidden = true;
  await hidden.paired.dispatchEvent("toggle");
  assert.equal(hidden.shortcut.hidden, true);
  await hidden.shortcut.click();
  assert.equal(hidden.panel.hidden, true);
});

// IS50-VOLTA-0237 · contextual return #paired-return after entering through #paired-check-exceptions.
const RETURN = "paired-return";
const CONFIRMED = /verified|confirmed|conferid|confirmad|verificad|已确认|已验证|已核实/i;
const settle = async () => { for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 5)); };
const shown = (node) => { for (let n = node; n; n = n.parentNode) if (n.hidden) return false; return Boolean(node); };
const findReturn = (env) => env.body.querySelector(`#${RETURN}`);
const label = (node) => `${node.getAttribute("aria-label") || ""} ${node.textContent}`.trim();
const tabbable = (c) => (/^(BUTTON|SELECT|SUMMARY)$/.test(c.tagName) || (c.tagName === "A" && (c.href || c.getAttribute("href")))
  || Number(c.getAttribute("tabindex") ?? -1) >= 0) && shown(c) && !c.disabled;
const tabOrder = (node) => (node.children || []).filter((c) => c && c.tagName).flatMap((c) => [...(tabbable(c) ? [c] : []), ...tabOrder(c)]);
const nextTabStop = (env, from) => { const order = tabOrder(env.body); return order[order.indexOf(from) + 1] || null; };
async function viaShortcut(env) { env.paired.open = true; await env.shortcut.click(); await settle(); }
const recording = (requests, fail = false) => async (url) => (requests.push(url), fail && MANIFEST_RE.test(url) ? { ok: false, status: 503 } : readLocalAsset(url));

test("VOLTA-0237: return only after the paired shortcut, one Tab after the verify button, no automatic focus", async () => {
  assert.match(indexSource, /id="verify-evidence-btn"[^>]*>[^<]*<\/button>\s*<button\b[^>]*id="paired-return"[^>]*\shidden\b/);
  assert.match(cssSource, /#paired-return\[hidden\][^{]*\{[^}]*display:\s*none;/);
  const direct = bootVerifyEvidence(recording([]));
  assert.equal(shown(findReturn(direct)), false, "first frame has no return");
  await direct.btn.click(); await settle();
  assert.equal(direct.panel.getAttribute("data-state"), "verified");
  assert.equal(shown(findReturn(direct)), false, "direct verification offers no return");
  const env = bootVerifyEvidence(recording([]));
  await viaShortcut(env);
  assertExpectedThreeExceptions(env.panel);
  assert.equal(env.doc.activeElement?.id, "verify-evidence-btn", "the response does not move focus");
  assert.ok(shown(findReturn(env)), "return offered after the shortcut");
  assert.equal(nextTabStop(env, env.btn)?.id, RETURN, "one Tab from #verify-evidence-btn");
});

test("VOLTA-0237: the return focuses #paired-check-exceptions in the open plan, keeps context, no fetch or history", async () => {
  const requests = [];
  const env = bootVerifyEvidence(recording(requests), { lang: "pt-BR", reducedMotion: true });
  await viaShortcut(env);
  const [before, back] = [requests.length, findReturn(env)];
  env.scrolls.length = 0;
  assert.ok(back, "return exists after the shortcut");
  await back.click(); await settle();
  assert.equal(env.doc.activeElement?.id, "paired-check-exceptions");
  assert.ok(env.paired.open && shown(env.shortcut), "plan stays open and visible");
  assert.equal(requests.length, before, "no new request");
  assertExpectedThreeExceptions(env.panel);
  assert.deepEqual([env.langSelect.value, env.stressChoice.value, env.tabStrict.getAttribute("aria-selected")], ["pt-BR", "0", "true"]);
  assert.deepEqual([env.history.calls, env.location.hash], [0, ""], "history and hash untouched");
  if (back.tagName === "A") assert.equal(back.lastClick.defaultPrevented, true, "an internal link does not navigate");
  for (const s of env.scrolls) assert.notEqual(s.options && s.options.behavior, "smooth", "reduced motion respected");
});

test("VOLTA-0237: the return label follows the four languages", async () => {
  const env = bootVerifyEvidence(recording([]));
  await viaShortcut(env);
  const labels = new Set();
  for (const lang of LANGS) {
    env.langSelect.value = lang; await env.langSelect.dispatchEvent("change"); await settle();
    const back = findReturn(env);
    assert.ok(shown(back) && label(back).length <= 60, `${lang}: short return still offered`);
    assert.doesNotMatch(label(back), CLAIMS);
    labels.add(label(back));
  }
  assert.equal(labels.size, LANGS.length, "four localized labels");
});

test("VOLTA-0237: no return once the plan closes, the policy or scenario changes, or the origin disappears", async () => {
  const changes = { "plan closed": async (env) => { env.paired.open = false; await env.paired.dispatchEvent("toggle"); },
    inclusive: (env) => selectPolicy(env, "inclusive"),
    "other scenario": async (env) => { env.stressChoice.value = "1"; await env.doc.dispatchEvent({ type: "change", target: env.stressChoice }); },
    "origin hidden": async (env) => { env.paired.hidden = true; await env.paired.dispatchEvent("toggle"); } };
  for (const [name, change] of Object.entries(changes)) {
    const requests = [];
    const env = bootVerifyEvidence(recording(requests));
    await viaShortcut(env);
    const before = requests.length;
    await change(env); await settle();
    const back = findReturn(env);
    assert.equal(shown(back), false, `${name}: return withdrawn`);
    if (back) await back.click();
    assert.notEqual(env.doc.activeElement?.id, "paired-check-exceptions", `${name}: no stale jump`);
    assert.equal(requests.length, before, `${name}: no new request`);
  }
});

test("VOLTA-0237: a failed check never suggests the list was confirmed", async () => {
  const env = bootVerifyEvidence(recording([], true));
  await viaShortcut(env);
  assert.deepEqual([env.panel.getAttribute("data-state"), env.panel.querySelector("ul.ve-exceptions")], ["inconclusive", null]);
  const back = findReturn(env);
  if (shown(back)) assert.doesNotMatch(label(back), CONFIRMED, "return copy claims no confirmation");
});

test("the empty integrity panel does not reserve a blank row before verification", () => {
  assert.match(indexSource, /id="verify-evidence-panel"[^>]*\shidden/);
  assert.match(cssSource, /\.ve-panel\[hidden\][^{]*\{[^}]*display:\s*none;/);
});

function clipPromises(env) {
  const create = env.doc.createElement;
  env.doc.createElement = (tag) => {
    const el = create(tag);
    if (tag === "li") el.getBoundingClientRect = () => ({ top: 950, bottom: 1010 });
    return el;
  };
}

test("an explicit request brings clipped promises and their expiry caveat together, also on repeat", async () => {
  const requests = [];
  const env = bootVerifyEvidence(recording(requests));
  clipPromises(env);
  await viaShortcut(env);
  const { label } = getExceptionsElements(env.panel);
  assert.equal(env.doc.activeElement, label);
  assert.equal(label.getAttribute("tabindex"), "-1");
  assert.equal(env.scrolls.at(-1).options.behavior, "instant");
  await findReturn(env).click();
  assert.equal(env.doc.activeElement, env.shortcut);
  const n = requests.length;
  await viaShortcut(env);
  assert.equal(env.doc.activeElement, label);
  assert.equal(requests.length, n);
});

test("a wheel during verification cancels the jump even if focus did not move", async () => {
  const env = bootVerifyEvidence(recording([]));
  const events = new Map();
  env.win.addEventListener = (type, fn) => events.set(type, fn);
  env.win.removeEventListener = (type, fn) => { if (events.get(type) === fn) events.delete(type); };
  clipPromises(env);
  env.paired.open = true;
  const pending = env.shortcut.click();
  events.get("wheel")();
  await pending;
  assertExpectedThreeExceptions(env.panel);
  assert.equal(env.doc.activeElement, env.btn);
  assert.equal(events.size, 0);
});

test("the 3 second attention limit never cancels verification or blocks a fresh shortcut", async () => {
  let clock = 0;
  const env = bootVerifyEvidence(async (url) => {
    clock = 3001;
    return readLocalAsset(url);
  });
  clipPromises(env);
  env.win.performance = { now: () => clock };
  await viaShortcut(env);
  assertExpectedThreeExceptions(env.panel);
  assert.equal(env.doc.activeElement, env.btn);
  await viaShortcut(env);
  assert.equal(env.doc.activeElement, getExceptionsElements(env.panel).label);
});

test("the single return travels to distant exceptions and survives rerender, close and retry", async () => {
  const env = bootVerifyEvidence(recording([]));
  clipPromises(env);
  const back = findReturn(env);
  back.getBoundingClientRect = () => ({ top: 8, bottom: 62 });
  const create = env.doc.createElement;
  env.doc.createElement = (tag) => {
    const node = create(tag);
    if (tag === "ul") node.getBoundingClientRect = () => ({ top: 412, bottom: 651 });
    return node;
  };
  await viaShortcut(env);
  assert.equal(back.parentNode, env.panel);
  const { label } = getExceptionsElements(env.panel);
  assert.equal(env.panel.children.indexOf(back) + 1, env.panel.children.indexOf(label));
  assert.equal(env.doc.activeElement, label);
  assert.equal(nextTabStop(env, env.btn), back);
  back.focus();
  await env.langSelect.dispatchEvent("change");
  assert.equal(env.doc.activeElement, back);
  assert.equal(back.parentNode, env.btn.parentNode);
  env.win.visualViewport = { height: 400 };
  await viaShortcut(env);
  assert.equal(back.parentNode, env.btn.parentNode);
  env.win.visualViewport = { height: 720 };
  assert.equal(back.getAttribute("aria-live"), null);
  await viaShortcut(env);
  assert.equal(back.parentNode, env.panel);
  env.paired.open = false;
  await env.paired.dispatchEvent("toggle");
  assert.equal(back.parentNode, env.btn.parentNode);
  assert.ok(back.hidden);
  await viaShortcut(env);
  await back.click();
  assert.equal(back.parentNode, env.btn.parentNode);
  assert.equal(env.doc.activeElement, env.shortcut);
  assert.ok(back.hidden);
});


test("only a terminal failure for this paired receipt can replace the optional selector for navigation", async () => {
  const env = bootVerifyEvidence(readLocalAsset, { includeStress: false });
  const sha = JSON.parse(fs.readFileSync(path.join(demoDir, "verify-manifest.json"))).files["receipts/paired-promises.json"];
  const refresh = () => env.paired.dispatchEvent("toggle");
  env.paired.open = true;
  env.paired.setAttribute("data-plan-sha", sha);
  await refresh();
  assert.equal(env.shortcut.hidden, true, "still loading");
  env.paired.setAttribute("data-replay", "unavailable:other");
  await refresh();
  assert.equal(env.shortcut.hidden, true, "different receipt");
  env.paired.setAttribute("data-replay", "unavailable:" + sha);
  const replay = env.doc.getElementById("shipment-stress");
  replay.hidden = false;
  await refresh();
  assert.equal(env.shortcut.hidden, true, "a visible scenario needs a real selection");
  replay.hidden = true;
  await refresh();
  assert.equal(env.shortcut.hidden, false);
  assert.equal(env.panel.hidden, true);
  await env.shortcut.click();
  assertExpectedThreeExceptions(env.panel);
  assert.equal(env.panel.querySelector(".ve-gap"), null);
  env.tabStrict.setAttribute("aria-selected", "false");
  await refresh();
  assert.equal(env.shortcut.hidden, true);
});
