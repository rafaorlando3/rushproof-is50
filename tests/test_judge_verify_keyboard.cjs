"use strict";

const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const demoDir = path.join(__dirname, "../judge-demo");
const scriptSource = fs.readFileSync(path.join(demoDir, "verify-evidence.js"), "utf8");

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

function bootVerifyEvidence(fetchImpl, lang = "en", opts = {}) {
  const byId = new Map();
  const docListeners = new Map();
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
      hidden: false,
      open: false,
      parentNode: null,
      children,
      get disabled() { return disabled; },
      set disabled(val) {
        const next = Boolean(val);
        disabled = next;
        // Real browser behavior: disabling the active element drops focus to document.body.
        if (next && activeElement === el) {
          activeElement = body;
        }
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
      click() {
        // Real browser behavior: native disabled blocks click; aria-disabled still fires click.
        if (disabled) return;
        return Promise.all((listeners.get("click") || []).map(fn => fn({ target: el })));
      },
      dispatchEvent(ev) {
        const event = typeof ev === "string" ? { type: ev, target: el } : ev;
        return Promise.all((listeners.get(event.type) || []).map((fn) => fn(event)));
      },
      replaceChildren(...items) {
        for (const old of children) if (old && typeof old === "object") old.parentNode = null;
        children.length = 0;
        for (const item of items) {
          if (item && typeof item === "object") item.parentNode = el;
          children.push(item);
        }
      },
      prepend(item) { item.parentNode = el; children.unshift(item); },
      append(...items) {
        for (const item of items) {
          if (item && typeof item === "object") item.parentNode = el;
          children.push(item);
        }
      },
      after(...items) {
        const parent = el.parentNode;
        if (!parent) return;
        const idx = parent.children.indexOf(el);
        if (idx < 0) return;
        for (const item of items) if (item && typeof item === "object") item.parentNode = parent;
        parent.children.splice(idx + 1, 0, ...items);
      },
      remove() {
        const parent = el.parentNode;
        if (!parent) return;
        const idx = parent.children.indexOf(el);
        if (idx >= 0) parent.children.splice(idx, 1);
        el.parentNode = null;
      },
    };
    return el;
  }

  const body = makeElement("body", "body");
  activeElement = body;

  const btn = makeElement("button", "verify-evidence-btn");
  const panel = makeElement("div", "verify-evidence-panel");
  const provJump = makeElement("a", "prov-jump");
  provJump.matches = selector => selector === ":focus-visible" && activeElement === provJump;
  provJump.getBoundingClientRect = () => ({ top: 580, bottom: 600 });
  const langSelect = makeElement("select", "lang-select");
  langSelect.value = lang;
  for (const node of [btn, panel, provJump, langSelect]) byId.set(node.id, node);

  let tablist = null;
  let tabStrict = null;
  let tabInclusive = null;
  let stressChoice = null;
  if (opts.withControls) {
    tablist = makeElement("div", "policy-tablist");
    byId.set(tablist.id, tablist);
    if (opts.includeTabStrict !== false) {
      tabStrict = makeElement("button", "tab-strict");
      tabStrict.setAttribute("aria-selected", opts.strictSelected ?? "true");
      byId.set(tabStrict.id, tabStrict);
      tablist.append(tabStrict);
    }
    tabInclusive = makeElement("button", "tab-inclusive");
    tabInclusive.setAttribute("aria-selected", (opts.strictSelected ?? "true") === "true" ? "false" : "true");
    byId.set(tabInclusive.id, tabInclusive);
    tablist.append(tabInclusive);
    if (opts.includeStressChoice !== false) {
      stressChoice = makeElement("select", "stress-choice");
      stressChoice.value = opts.stressValue ?? "0";
      byId.set(stressChoice.id, stressChoice);
    }
  }

  const doc = {
    readyState: "complete",
    body,
    documentElement: { lang },
    get activeElement() { return activeElement; },
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeElement(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of docListeners.get(event.type) || []) fn(event);
    },
  };

  const releaseFiles = JSON.parse(fs.readFileSync(path.join(demoDir, "verify-manifest.json"), "utf8")).files;
  const sandbox = {
    window: { innerHeight: 720 },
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
    Intl,
  };

  // Isolate compatibility checks from Node's own Object and from the other tests.
  if (opts.noHasOwn) delete sandbox.Object;
  if (opts.svg) doc.createElementNS = (_, tag) => makeElement(tag);
  const source = opts.compound
    ? scriptSource.replace('el("p", "ve-action"', 'el("p", "highlight ve-action"')
    : scriptSource;
  vm.runInNewContext((opts.noHasOwn ? "Object.hasOwn = undefined;\n" : "") + source, sandbox);
  if (opts.noHasOwn) assert.equal(vm.runInContext("typeof Object.hasOwn", sandbox), "undefined");
  return { sandbox, doc, body, btn, panel, provJump, langSelect, tablist, tabStrict, tabInclusive, stressChoice };
}

function isAriaDisabledCleared(btn) {
  const val = btn.getAttribute("aria-disabled");
  return val === null || val === "false";
}

test("keeps keyboard focus on #verify-evidence-btn while pending and after 6-of-6 verification", async () => {
  let releaseManifest;
  const manifestGate = new Promise((resolve) => { releaseManifest = resolve; });

  const env = bootVerifyEvidence(async (url) => {
    if (String(url).includes("verify-manifest.json")) await manifestGate;
    return readLocalAsset(url);
  });

  env.btn.focus();
  assert.equal(env.doc.activeElement, env.btn);

  const check = env.btn.click();

  // While running: focus stays on button via aria-disabled, never native disabled.
  assert.equal(env.btn.disabled, false, "button must not set native disabled while running");
  assert.equal(env.btn.getAttribute("aria-disabled"), "true", "button must expose aria-disabled='true' while running");
  assert.equal(env.btn.getAttribute("aria-busy"), "true");
  assert.equal(env.doc.activeElement, env.btn, "focus must remain on button while verification is pending");

  releaseManifest();
  await check;

  assert.equal(env.panel.getAttribute("data-state"), "verified");
  assert.equal(env.btn.disabled, false);
  assert.equal(isAriaDisabledCleared(env.btn), true, "aria-disabled must clear when idle");
  assert.equal(env.btn.getAttribute("aria-busy"), "false");
  assert.equal(env.doc.activeElement, env.btn, "focus must remain on button after verification succeeds");
});

test("allows Tab away while pending without stealing focus on completion", async () => {
  let releaseManifest;
  const manifestGate = new Promise((resolve) => { releaseManifest = resolve; });

  const env = bootVerifyEvidence(async (url) => {
    if (String(url).includes("verify-manifest.json")) await manifestGate;
    return readLocalAsset(url);
  });

  env.btn.focus();
  const check = env.btn.click();

  // User tabs away to #prov-jump before verification finishes.
  env.provJump.focus();
  assert.equal(env.doc.activeElement, env.provJump);

  releaseManifest();
  await check;

  assert.equal(env.panel.getAttribute("data-state"), "verified");
  assert.equal(env.doc.activeElement, env.provJump, "completion must not steal focus back from #prov-jump");
});

test("blocks re-entry while busy and accepts a fresh recheck once idle", async () => {
  let manifestCalls = 0;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

  const env = bootVerifyEvidence(async (url) => {
    if (String(url).includes("verify-manifest.json")) {
      manifestCalls += 1;
      if (manifestCalls === 1) await firstGate;
    }
    return readLocalAsset(url);
  });

  env.btn.focus();
  const check = env.btn.click();

  assert.equal(env.btn.disabled, false);
  assert.equal(env.btn.getAttribute("aria-disabled"), "true");
  assert.equal(env.doc.activeElement, env.btn);

  // Re-activating via Enter/Space/click while busy must NOT start a second fetch.
  env.btn.click();
  env.btn.click();
  assert.equal(manifestCalls, 1, "re-entry while busy must be ignored");

  releaseFirst();
  await check;
  assert.equal(env.panel.getAttribute("data-state"), "verified");
  assert.equal(isAriaDisabledCleared(env.btn), true);

  // Once idle, a fresh recheck must run cleanly.
  await env.btn.click();
  assert.equal(manifestCalls, 2, "recheck after completion must run a new verification");
  assert.equal(env.panel.getAttribute("data-state"), "verified");
  assert.equal(env.doc.activeElement, env.btn);
});

test("manifest 503 keeps focus on #verify-evidence-btn and allows immediate keyboard retry", async () => {
  let attempt = 0;
  const env = bootVerifyEvidence(async (url) => {
    if (String(url).includes("verify-manifest.json")) {
      attempt += 1;
      if (attempt === 1) return { ok: false, status: 503 };
    }
    return readLocalAsset(url);
  });

  env.btn.focus();
  await env.btn.click();

  assert.equal(env.panel.getAttribute("data-state"), "inconclusive");
  assert.equal(env.panel.getAttribute("role"), "alert");
  assert.equal(env.btn.disabled, false);
  assert.equal(isAriaDisabledCleared(env.btn), true);
  assert.equal(env.btn.getAttribute("aria-busy"), "false");
  assert.equal(env.doc.activeElement, env.btn, "focus must NOT drop to BODY on 503 failure");

  // Immediate retry with Enter/click on the still-focused button succeeds.
  await env.btn.click();

  assert.equal(attempt, 2);
  assert.equal(env.panel.getAttribute("data-state"), "verified");
  assert.equal(env.doc.activeElement, env.btn);
});


test("only scroll a keyboard link back into view if the result displaced it", async () => {
  for (const [initial, final, expected] of [[690, 760, 1], [300, 390, 0], [-90, -20, 0], [770, 840, 0]]) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const {btn, provJump, panel, doc} = bootVerifyEvidence(async url => {
      await pending;
      return readLocalAsset(url);
    });
    let scrolls = 0;
    provJump.getBoundingClientRect = () => {
      const top = panel.getAttribute("data-state") === "pending" ? initial : final;
      return { top, bottom: top + 18 };
    };
    provJump.scrollIntoView = options => {
      assert.equal(options.block, "nearest");
      assert.equal(options.behavior, "instant");
      scrolls++;
    };
    btn.focus();
    const check = btn.click();
    provJump.focus();
    release();
    await check;
    assert.equal(doc.activeElement, provJump);
    assert.equal(scrolls, expected);
  }
});

test("an unsupported focus-visible selector must not block verification or retry", async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const {btn, provJump, panel, doc} = bootVerifyEvidence(async url => {
    await pending;
    return readLocalAsset(url);
  });
  provJump.matches = () => { throw new SyntaxError("unsupported selector"); };
  btn.focus();
  const check = btn.click();
  provJump.focus();
  release();
  await check;
  assert.equal(panel.getAttribute("data-state"), "verified");
  assert.equal(btn.getAttribute("aria-busy"), "false");
  assert.equal(isAriaDisabledCleared(btn), true);
  assert.equal(doc.activeElement, provJump);
  btn.focus();
  await btn.click();
  assert.equal(panel.getAttribute("data-state"), "verified");
  assert.equal(doc.activeElement, btn);
});

test("recounts strict promises from the six checked files without fetching more", async () => {
  const calls = [];
  const env = bootVerifyEvidence(async (url) => {
    calls.push(String(url));
    return readLocalAsset(url);
  });
  await env.btn.click();
  const result = env.panel.children.find(el => el.getAttribute("data-reconcile"));
  assert.equal(result.getAttribute("data-reconcile"), "ok");
  assert.match(result.textContent, /Strict.*123.*8.*3.*FEFO/);
  assert.equal(calls.length, 7); // manifest plus six files
  assert.equal(new Set(calls).size, 7);
});

test("a new manifest cannot attach a different strict receipt to the displayed build", async () => {
  const file = "receipts/paired-promises.json";
  const receipt = await readLocalAsset(file).json();
  receipt.alternative.kept_fefo -= 1;
  const changed = Buffer.from(JSON.stringify(receipt));
  const digest = require("node:crypto").createHash("sha256").update(changed).digest("hex");
  const env = bootVerifyEvidence(async (url) => {
    if (String(url).endsWith("verify-manifest.json")) {
      const manifest = await readLocalAsset(url).json();
      manifest.files[file] = digest;
      return { ok: true, json: async () => manifest };
    }
    if (String(url).endsWith(file)) {
      return { ok: true, arrayBuffer: async () => Uint8Array.from(changed).buffer };
    }
    return readLocalAsset(url);
  });
  await env.btn.click();
  assert.equal(env.panel.getAttribute("data-state"), "verified");
  const result = env.panel.children.find(el => el.getAttribute("data-reconcile"));
  assert.equal(result.getAttribute("data-reconcile"), "inconclusive");
  assert.doesNotMatch(result.textContent, /123/);
});

// IS50-MOTIVO-2335: closed-by-default <details class="ve-gap"> right after ul.ve-exceptions
// explaining the original-queue (PART001) vs paired-simulation (9 PART004 = 3+4+2) bottleneck
// across 4 languages, strictly gated on both controls present (tab-strict=true, stress-choice=0)
// and verified fixed receipt bytes/hashes, with clean teardown on switch or re-verification.
function collectText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  return [node.textContent || "", ...(node.children || []).map(collectText)].join(" ").replace(/\s+/g, " ").trim();
}

function findNodes(root, pred, out = []) {
  if (!root || typeof root !== "object") return out;
  if (pred(root)) out.push(root);
  for (const child of root.children || []) findNodes(child, pred, out);
  return out;
}

const flushTick = () => new Promise((resolve) => setTimeout(resolve, 10));

test("IS50-MOTIVO-2335: verified strict default renders one closed <details class='ve-gap'> after .ve-exceptions in all 4 languages without extra fetches or +7/+9 counts", async () => {
  const renderedByLang = new Map();
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const calls = [];
    const env = bootVerifyEvidence(async (url) => {
      calls.push(String(url));
      return readLocalAsset(url);
    }, lang, { withControls: true, strictSelected: "true", stressValue: "0" });

    await env.btn.click();
    assert.equal(env.panel.getAttribute("data-state"), "verified", lang);
    assert.equal(calls.length, 7, `${lang}: must not fetch beyond manifest + 6 files`);

    const exIdx = env.panel.children.findIndex(el => el.tagName === "UL" && el.className === "ve-exceptions");
    const gaps = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap");
    assert.ok(exIdx >= 0, `${lang}: .ve-exceptions must remain present`);
    assert.equal(gaps.length, 1, `${lang}: exactly one <details class='ve-gap'> must render`);
    const gap = gaps[0];
    assert.equal(env.panel.children.indexOf(gap), exIdx + 1,
      `${lang}: <details class='ve-gap'> must appear immediately after ul.ve-exceptions`);
    assert.equal(gap.open, false, `${lang}: <details class='ve-gap'> must be closed by default`);

    const summary = gap.children.find(el => el.tagName === "SUMMARY");
    assert.ok(summary && collectText(summary).length > 0, `${lang}: summary must be present and non-empty`);
    const downloads = findNodes(gap, el => el.tagName === "A" || el.tagName === "BUTTON");
    assert.deepEqual(downloads, [], `${lang}: no new download link or button inside .ve-gap`);

    const bodyText = collectText(gap);
    assert.match(bodyText, /PART001/, `${lang}: must mention original queue bottleneck PART001`);
    assert.match(bodyText, /PART004/, `${lang}: must mention residual bottleneck PART004`);
    assert.match(bodyText, /\b9\b/, `${lang}: must state joint residual 9 units`);
    assert.match(bodyText, /3.*4.*2/, `${lang}: must preserve 3, 4, 2 in list order`);
    assert.doesNotMatch(bodyText, /\+7|\+9|\b133\b|\b134\b/,
      `${lang}: must never show extra +7/+9 scenario counts`);
    renderedByLang.set(lang, bodyText);
  }
  assert.equal(new Set(renderedByLang.values()).size, 4, "all 4 languages must render distinct localized copy");
});

test("IS50-MOTIVO-2335 negative: missing controls, inclusive tab, non-zero scenario, or rehashed tampered receipt hides .ve-gap", async () => {
  // 1) Missing tab-strict or missing stress-choice -> must NOT render .ve-gap
  for (const [label, opts] of [
    ["missing_both_controls", { withControls: false }],
    ["missing_tab_strict", { withControls: true, includeTabStrict: false, stressValue: "0" }],
    ["missing_stress_choice", { withControls: true, strictSelected: "true", includeStressChoice: false }],
    ["inclusive_tab", { withControls: true, strictSelected: "false", stressValue: "0" }],
    ["non_zero_scenario", { withControls: true, strictSelected: "true", stressValue: "1" }],
  ]) {
    const env = bootVerifyEvidence(readLocalAsset, "en", opts);
    await env.btn.click();
    assert.equal(env.panel.getAttribute("data-state"), "verified", label);
    const gaps = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap");
    assert.equal(gaps.length, 0, `${label}: .ve-gap must stay hidden when controls or strict/0 state are absent`);
  }

  // 2) Rehashed tampered strict.json or paired-promises.json (manifest matches tampered bytes) -> must NOT render .ve-gap
  for (const file of ["receipts/strict.json", "receipts/paired-promises.json"]) {
    const raw = readLocalAsset(file);
    const obj = await raw.json();
    obj.tamper_marker = "altered";
    const changed = Buffer.from(JSON.stringify(obj));
    const digest = require("node:crypto").createHash("sha256").update(changed).digest("hex");
    const env = bootVerifyEvidence(async (url) => {
      if (String(url).endsWith("verify-manifest.json")) {
        const manifest = await readLocalAsset(url).json();
        manifest.files[file] = digest;
        return { ok: true, json: async () => manifest };
      }
      if (String(url).endsWith(file)) {
        return { ok: true, arrayBuffer: async () => Uint8Array.from(changed).buffer };
      }
      return readLocalAsset(url);
    }, "en", { withControls: true, strictSelected: "true", stressValue: "0" });

    await env.btn.click();
    const gaps = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap");
    assert.equal(gaps.length, 0, `${file} rehashed tamper must hide .ve-gap`);
  }
});

test("IS50-MOTIVO-2335 lifecycle: switching scenario, switching to inclusive, or repeating verification removes/closes .ve-gap cleanly", async () => {
  const env = bootVerifyEvidence(readLocalAsset, "en", { withControls: true, strictSelected: "true", stressValue: "0" });
  env.btn.focus();
  await env.btn.click();

  let gaps = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap");
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].open, false);
  gaps[0].open = true;

  // Switch scenario away from 0 -> .ve-gap removed
  env.stressChoice.value = "1";
  env.doc.dispatchEvent({ type: "change", target: env.stressChoice });
  await flushTick();
  assert.equal(findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap").length, 0,
    "switching scenario must remove .ve-gap");

  // Switch back to 0 -> .ve-gap returns closed
  env.stressChoice.value = "0";
  env.doc.dispatchEvent({ type: "change", target: env.stressChoice });
  await flushTick();
  gaps = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap");
  assert.equal(gaps.length, 1, "returning to scenario 0 restores .ve-gap");
  assert.equal(gaps[0].open, false, "restored .ve-gap must return closed");
  gaps[0].open = true;

  // Switch to inclusive -> .ve-gap removed
  env.tabStrict.setAttribute("aria-selected", "false");
  env.tabInclusive.setAttribute("aria-selected", "true");
  await env.tablist.click();
  await flushTick();
  assert.equal(findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap").length, 0,
    "switching to inclusive must remove .ve-gap");

  // Return to strict -> .ve-gap returns closed
  env.tabStrict.setAttribute("aria-selected", "true");
  env.tabInclusive.setAttribute("aria-selected", "false");
  await env.tablist.click();
  await flushTick();
  gaps = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap");
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].open, false);
  gaps[0].open = true;

  // Repeat verification -> .ve-gap returns closed and focus stays on #verify-evidence-btn
  env.btn.focus();
  await env.btn.click();
  gaps = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap");
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].open, false, "repeat verification must reset .ve-gap to closed");
  assert.equal(env.doc.activeElement, env.btn, "focus must remain on #verify-evidence-btn");
});

// IS50-PROVA-2350-CLAREZA: gapBody (.ve-gap-text) in all 4 languages must unambiguously state that
// the 131 orders are already covered in the simulation and that the 9 PART004 shortfall belongs
// solely to the 3 excluded orders (while retaining PART001 from the original queue).
test("IS50-PROVA-2350-CLAREZA: .ve-gap-text distinguishes 131 covered orders from the 3 excluded orders lacking 9 PART004 in all 4 languages", async () => {
  const specs = [
    [
      "en",
      /(?:covers?|covered|completes?|meets?)\D{0,25}\b131\b|\b131\b\D{0,25}(?:already\s+)?(?:covered|completed|met)/i,
      /(?:three|\b3\b)\D{0,25}(?:excluded|outside|other|unmet|displaced|omitted)/i,
    ],
    [
      "pt-BR",
      /(?:cobre|cobertos?|atende|atendidos?|completa|completos?)\D{0,25}\b131\b|\b131\b\D{0,25}(?:já\s+)?(?:cobertos?|atendidos?|completos?)/i,
      /(?:três|tres|\b3\b)\D{0,25}(?:excluíd|excluid|fora|outr|deslocad|não atendid)/i,
    ],
    [
      "es",
      /(?:cubre|cubiertos?|atiende|atendidos?|completa|completos?)\D{0,25}\b131\b|\b131\b\D{0,25}(?:ya\s+)?(?:cubiertos?|atendidos?|completos?)/i,
      /(?:tres|\b3\b)\D{0,25}(?:excluid|fuera|otr|desplazad|no atendid)/i,
    ],
    [
      "zh-Hans",
      /(?:已?满足|已?覆盖|已?完成)\D{0,12}131|131\D{0,12}(?:已满足|已覆盖|已完成|满足|覆盖)/,
      /(?:(?:这\s*)?(?:3|三)\D{0,10}(?:未包含|被排除|排除|未满足|额外|其他|其余)|(?:未包含|被排除|排除|未满足|另外|其余)\D{0,10}(?:3|三))/,
    ],
  ];

  for (const [lang, covered131Re, excluded3Re] of specs) {
    const env = bootVerifyEvidence(readLocalAsset, lang, {
      withControls: true, strictSelected: "true", stressValue: "0",
    });
    await env.btn.click();
    const gap = findNodes(env.panel, el => el.tagName === "DETAILS" && el.className === "ve-gap")[0];
    assert.ok(gap, `${lang}: .ve-gap must be present`);
    const bodyEl = findNodes(gap, el => el.tagName === "P" && el.className === "ve-gap-text")[0];
    assert.ok(bodyEl, `${lang}: first .ve-gap-text paragraph must be present`);
    const text = collectText(bodyEl);

    assert.match(text, /PART001/, `${lang}: must retain PART001 from original queue`);
    assert.match(text, /PART004/, `${lang}: must name PART004`);
    assert.match(text, /\b9\b|9\s*件/, `${lang}: must state 9 PART004 units`);
    assert.match(text, covered131Re, `${lang}: must explicitly state the 131 orders are covered in the simulation`);
    assert.match(text, excluded3Re, `${lang}: must explicitly scope the 9 PART004 shortage to the 3 excluded orders`);
    assert.doesNotMatch(text, /\+7|\+9|\b133\b|\b134\b/, `${lang}: must not introduce extra scenario counts`);
  }
});

// IS50-ORIGEM-0308 · .ve-trace inside the closed .ve-gap: why one 18 Dec order is back in the paired plan
// (alternative.allocations: fc94b526 takes PART001 from the simulated receipt, 26 days left vs the > 21 rule)
// while b6e91426, same day, stays out (pre-computed shortage: 4 PART004). Facts only, never exact wording.
const cssTraceSource = fs.readFileSync(path.join(demoDir, "verify-evidence.css"), "utf8");
const TRACE_LANGS = ["en", "pt-BR", "es", "zh-Hans"];
const STRICT_DEFAULT = { withControls: true, strictSelected: "true", stressValue: "0" };
const hasClass = (node, name) => String(node.className || "").split(/\s+/).includes(name);
const gapsOf = (env) => findNodes(env.panel, (n) => n.tagName === "DETAILS" && hasClass(n, "ve-gap"));
const tracesOf = (env) => findNodes(env.panel, (n) => hasClass(n, "ve-trace"));
const FORBIDDEN = [
  [/in production|em produ[cç][aã]o|en producci[oó]n|生产中|已投产/i, "production claim"],
  [/released|liberad|已释放|已下达/i, "released order claim"],
  [/\blive\b|ao vivo|en vivo|实时/i, "live SCO claim"],
  [/FEFO[^.。]*(\blost\b|perdeu|perdi[oó]|丢失|失去)/i, "FEFO lost the order"],
  [/\benough\b|sufficient|bastam|basta\b|bastan|suficiente|足够|足以/i, "three units suffice"],
  [/swap|replac|troc|substitu|reemplaz|intercambi|替换|交换|换成/i, "one order swapped for the other"],
  [/—/, "em dash"],
];

// Smallest node whose text holds the value, so each fact can be tied to its own block.
function deepestHolding(root, value) {
  let best = null;
  findNodes(root, (n) => typeof n === "object" && collectText(n).includes(value)).forEach((n) => {
    if (!best || collectText(n).length < collectText(best).length) best = n;
  });
  return best;
}

async function verifiedTrace(lang, opts = STRICT_DEFAULT, calls = []) {
  const env = bootVerifyEvidence(async (url) => { calls.push(String(url)); return readLocalAsset(url); }, lang, opts);
  await env.btn.click();
  await flushTick();
  return env;
}

test("IS50-ORIGEM-0308: one .ve-trace inside the closed .ve-gap states the recorded allocation facts in 4 languages", async () => {
  const texts = new Set();
  for (const lang of TRACE_LANGS) {
    const calls = [];
    const env = await verifiedTrace(lang, STRICT_DEFAULT, calls);
    const [gap] = gapsOf(env);
    assert.ok(gap, `${lang}: .ve-gap rendered`);
    assert.equal(gap.open, false, `${lang}: nothing new in the first view, the detail stays closed`);
    const traces = tracesOf(env);
    assert.equal(traces.length, 1, `${lang}: exactly one .ve-trace`);
    assert.ok(findNodes(gap, (n) => n === traces[0]).length === 1, `${lang}: .ve-trace lives inside .ve-gap`);
    assert.equal(calls.length, 7, `${lang}: no request beyond the manifest and six files`);
    assert.deepEqual(findNodes(traces[0], (n) => n.tagName === "A" || n.tagName === "BUTTON"), [], `${lang}: no link or button`);
    const text = collectText(traces[0]);
    const paired = readLocalAsset("receipts/paired-promises.json");
    const receipt = await paired.json();
    const path = text.match(/alternative\.allocations\[(\d+)\]/);
    assert.ok(path, lang + ": a precise path is visible");
    const row = receipt.alternative.allocations[Number(path[1])];
    assert.equal(row.order_id, "fc94b526-da28-40a7-94d3-beedbe5f10e9");
    assert.equal(row.lot_id, receipt.receipt.id);
    assert.equal(row.quantity, 3);
    for (const fact of ["fc94b526", "alternative.allocations", "PART001", "b6e91426", "PART004"]) {
      assert.ok(text.includes(fact), `${lang}: mentions ${fact}`);
    }
    assert.match(text, /(^|\D)26(\D|$)/, `${lang}: days left computed from 18 Dec to 13 Jan`);
    assert.match(text, /(^|\D)21(\D|$)/, `${lang}: compared with the strict > 21 day rule`);
    assert.match(text, /(^|\D)3(\D|$)/, `${lang}: the allocated quantity from the receipt`);
    assert.match(text, /(^|\D)4(\D|$)/, `${lang}: the pre-computed shortage`);
    assert.match(text, /hypothe|simulat|hipot|simulad|假设|模拟/i, `${lang}: the receipt stays hypothetical`);
    for (const [pattern, why] of FORBIDDEN) assert.doesNotMatch(text, pattern, `${lang}: no ${why}`);
    texts.add(text);
  }
  assert.equal(texts.size, TRACE_LANGS.length, "four localized texts");
});

test("IS50-ORIGEM-0308: the two sources stay distinct blocks", async () => {
  for (const lang of TRACE_LANGS) {
    const env = await verifiedTrace(lang);
    const [trace] = tracesOf(env);
    assert.ok(trace, `${lang}: trace present`);
    const restored = deepestHolding(trace, "fc94b526");
    const shortage = deepestHolding(trace, "b6e91426");
    assert.ok(restored && shortage && restored !== shortage, `${lang}: the restored order and the order still out sit in separate blocks`);
    const [a, b] = [collectText(restored), collectText(shortage)];
    assert.ok(a.includes("alternative.allocations") && a.includes("PART001"), `${lang}: restored order cites the receipt allocation`);
    assert.ok(!a.includes("b6e91426") && !a.includes("PART004"), `${lang}: restored block does not borrow the shortage`);
    assert.ok(b.includes("PART004") && !b.includes("alternative.allocations") && !b.includes("fc94b526"),
      `${lang}: the order still out cites the pre-computed shortage, not the allocation`);
  }
});

test("IS50-ORIGEM-0308: copy computes quantity and days, uses safe text and wraps at 320 px", () => {
  assert.doesNotMatch(scriptSource, /\b26\s*(days|dias|días|天)|\b3\s*(units?|unidades)?\s*(de\s+)?PART001/i, "no fixed day count or quantity in the copy");
  assert.equal((scriptSource.match(/innerHTML|insertAdjacentHTML|outerHTML/g) || []).length, 0, "text nodes only");
  assert.match(cssTraceSource, /\.ve-trace[^{}]*\{[^}]*(overflow-wrap:\s*anywhere|word-break:\s*break-(all|word))/, "long IDs and paths wrap");
});

test("IS50-ORIGEM-0308 negative: other tab, other scenario, missing controls, failure or rehashed receipt show no trace", async () => {
  for (const [label, opts] of [
    ["inclusive", { withControls: true, strictSelected: "false", stressValue: "0" }],
    ["scenario 1", { withControls: true, strictSelected: "true", stressValue: "1" }],
    ["no controls", { withControls: false }],
  ]) {
    const env = await verifiedTrace("en", opts);
    assert.equal(tracesOf(env).length, 0, `${label}: no trace`);
  }
  const failed = bootVerifyEvidence(async (url) => (String(url).endsWith("verify-manifest.json") ? { ok: false, status: 503 } : readLocalAsset(url)), "en", STRICT_DEFAULT);
  await failed.btn.click();
  assert.equal(tracesOf(failed).length, 0, "failed check: no trace");
  const raw = await readLocalAsset("receipts/paired-promises.json").json();
  raw.alternative.allocations = raw.alternative.allocations.map((line) => ({ ...line }));
  const changed = Buffer.from(JSON.stringify(raw));
  const digest = require("node:crypto").createHash("sha256").update(changed).digest("hex");
  const rehashed = bootVerifyEvidence(async (url) => {
    if (String(url).endsWith("verify-manifest.json")) {
      const manifest = await readLocalAsset(url).json();
      manifest.files["receipts/paired-promises.json"] = digest;
      return { ok: true, json: async () => manifest };
    }
    if (String(url).endsWith("receipts/paired-promises.json")) return { ok: true, arrayBuffer: async () => Uint8Array.from(changed).buffer };
    return readLocalAsset(url);
  }, "en", STRICT_DEFAULT);
  await rehashed.btn.click();
  assert.equal(tracesOf(rehashed).length, 0, "re-serialized receipt with a matching new manifest: no trace");
});

test("IS50-ORIGEM-0308 lifecycle: scenario, tab and language changes keep one trace only where allowed", async () => {
  const env = await verifiedTrace("en");
  const english = collectText(tracesOf(env)[0]);
  env.stressChoice.value = "1";
  env.doc.dispatchEvent({ type: "change", target: env.stressChoice });
  await flushTick();
  assert.equal(tracesOf(env).length, 0, "scenario 1 hides the trace");
  env.stressChoice.value = "0";
  env.doc.dispatchEvent({ type: "change", target: env.stressChoice });
  await flushTick();
  assert.equal(tracesOf(env).length, 1, "scenario 0 restores one trace");
  env.tabStrict.setAttribute("aria-selected", "false");
  env.tabInclusive.setAttribute("aria-selected", "true");
  await env.tablist.click();
  await flushTick();
  assert.equal(tracesOf(env).length, 0, "inclusive hides the trace");
  env.tabStrict.setAttribute("aria-selected", "true");
  env.tabInclusive.setAttribute("aria-selected", "false");
  await env.tablist.click();
  await flushTick();
  env.langSelect.value = "es";
  await env.langSelect.dispatchEvent({ type: "change", target: env.langSelect });
  await flushTick();
  const traces = tracesOf(env);
  assert.equal(traces.length, 1, "one trace after language change");
  assert.notEqual(collectText(traces[0]), english, "trace follows the language");
  await env.btn.click();
  await flushTick();
  assert.equal(tracesOf(env).length, 1, "repeat verification keeps a single trace");
  assert.equal(gapsOf(env)[0].open, false, "detail closed again after repeat");
});

// IS50-CONCILIACAO-0323 · files verified but orders not reconciled: the decision limit comes first.
// Semantics only: first line differs from the success headline and speaks of orders, then the six files.
const SPLIT_FILE = "receipts/paired-promises.json";
const ORDER_WORD = /order|pedido|订单/i;
const SIX = /(^|\D)6(\D|$)|\bsix\b|\bseis\b|六/i;
const CORRUPT = /corrupt|corromp|damag|danific|dañad|tamper|adulter|损坏|篡改/i;
const DECISION_COUNTS = /(^|\D)(121|123|126|131|136|144)(\D|$)/;
// collectText of the normal strict verified panel with order, ship date and shortage shown together, per language.
const NORMAL_PANEL = {
  en: "ece64aa404f45b983f020e9bac4e7cdea5c0129851eefb3ac0d16e49d3432e55",
  "pt-BR": "cf97e863f4838cbe450be1e26895990e2bc1d3613df575de4cc05ae388c17606",
  es: "c869d17554dde5fa31df2a1b915dc04a5b0b697b535a73669d775c8d6b7010bf",
  "zh-Hans": "bf2f0fcb3f9c560d2acff6d5d309ee66161c5acfbfa63d7b7ca15d69acc0a2cb",
};
const sha = (text) => require("node:crypto").createHash("sha256").update(text).digest("hex");
const textLines = (env) => findNodes(env.panel, (n) => typeof n === "object" && String(n.textContent || "").trim())
  .map((n) => n.textContent.trim());

async function orderCheckController() {
  const receipt = await readLocalAsset(SPLIT_FILE).json();
  receipt.alternative.kept_fefo -= 1;
  const bytes = Buffer.from(JSON.stringify(receipt));
  const ctl = { mode: "split", calls: [], bytes, digest: sha(bytes), release: null, gate: null };
  ctl.hold = () => { ctl.gate = new Promise((resolve) => { ctl.release = resolve; }); };
  ctl.fetch = async (url) => {
    const u = String(url);
    ctl.calls.push(u);
    if (u.endsWith("verify-manifest.json")) {
      if (ctl.gate) await ctl.gate;
      if (ctl.mode === "503") return { ok: false, status: 503 };
      if (ctl.mode === "split") {
        const manifest = await readLocalAsset(u).json();
        manifest.files[SPLIT_FILE] = ctl.digest;
        return { ok: true, json: async () => manifest };
      }
    }
    if ((ctl.mode === "split" || ctl.mode === "mismatch") && u.endsWith(SPLIT_FILE)) {
      return { ok: true, arrayBuffer: async () => Uint8Array.from(ctl.bytes).buffer };
    }
    return readLocalAsset(u);
  };
  return ctl;
}

async function normalFirstLine(lang) {
  const env = bootVerifyEvidence(readLocalAsset, lang, STRICT_DEFAULT);
  await env.btn.click();
  return textLines(env)[0];
}

test("IS50-CONCILIACAO-0323: unreconciled orders lead the panel, then the six files, in 4 languages", async () => {
  const firsts = new Set();
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ctl = await orderCheckController();
    const env = bootVerifyEvidence(ctl.fetch, lang, STRICT_DEFAULT);
    env.btn.focus();
    await env.btn.click();
    assert.equal(env.panel.getAttribute("data-state"), "verified", `${lang}: file integrity stays verified`);
    assert.equal(env.panel.getAttribute("data-order-check"), "inconclusive", `${lang}: panel flags the order check`);
    const rec = findNodes(env.panel, (n) => n.getAttribute && n.getAttribute("data-reconcile"));
    assert.deepEqual(rec.map((n) => n.getAttribute("data-reconcile")), ["inconclusive"], `${lang}: secondary block kept`);
    const [first, second] = textLines(env);
    assert.notEqual(first, await normalFirstLine(lang), `${lang}: the success headline is not first`);
    assert.match(first, ORDER_WORD, `${lang}: first line is about the orders`);
    assert.ok(second.includes(env.btn.textContent), `${lang}: retry instruction names the current button`);
    assert.doesNotMatch(first, SIX, `${lang}: the order limit precedes file counts`);
    assert.match(second, SIX, `${lang}: next line says the six files match`);
    const text = collectText(env.panel);
    assert.equal(text.split(first).length - 1, 1, `${lang}: headline not repeated`);
    assert.doesNotMatch(text, CORRUPT, `${lang}: files are not called corrupted`);
    assert.doesNotMatch(text, DECISION_COUNTS, `${lang}: no decision counts`);
    assert.equal(findNodes(env.panel, (n) => /\bve-(gap|trace|exceptions)\b/.test(String(n.className || ""))).length, 0, `${lang}: no trace`);
    const files = findNodes(env.panel, (n) => n.tagName === "LI" && n.getAttribute("data-ok") === "true");
    assert.equal(files.length, 6, `${lang}: hash inspection kept`);
    assert.equal(env.doc.activeElement?.id, "verify-evidence-btn", `${lang}: focus kept`);
    assert.equal(ctl.calls.length, 7, `${lang}: no extra request`);
    firsts.add(first);
  }
  assert.equal(firsts.size, 4, "four localized headlines");
});

test("IS50-CONCILIACAO-0323: the verified panel matches the localized decision and carries no order-check flag", async () => {
  for (const [lang, digest] of Object.entries(NORMAL_PANEL)) {
    const env = bootVerifyEvidence(readLocalAsset, lang, STRICT_DEFAULT);
    await env.btn.click();
    await flushTick();
    assert.equal(env.panel.getAttribute("data-order-check"), null, `${lang}: no flag`);
    assert.equal(sha(collectText(env.panel)), digest, `${lang}: same text as base`);
  }
});

test("IS50-CONCILIACAO-0323: the warning clears on pending, success, 503 and mismatch, and follows the language", async () => {
  const ctl = await orderCheckController();
  const env = bootVerifyEvidence(ctl.fetch, "en", STRICT_DEFAULT);
  const flagged = async (label) => {
    assert.equal(env.panel.getAttribute("data-order-check"), "inconclusive", `${label}: flagged`);
    return textLines(env)[0];
  };
  await env.btn.click();
  const warning = await flagged("split");
  env.langSelect.value = "es";
  await env.langSelect.dispatchEvent({ type: "change", target: env.langSelect });
  const spanish = await flagged("language");
  assert.notEqual(spanish, warning, "headline follows the language");
  env.langSelect.value = "en";
  await env.langSelect.dispatchEvent({ type: "change", target: env.langSelect });
  const clear = (label) => {
    assert.equal(env.panel.getAttribute("data-order-check"), null, `${label}: flag removed`);
    assert.ok(!collectText(env.panel).includes(warning), `${label}: no stale warning`);
  };
  ctl.mode = "ok";
  ctl.hold();
  const pending = env.btn.click();
  await flushTick();
  assert.equal(env.panel.getAttribute("data-state"), "pending");
  clear("pending");
  ctl.release();
  ctl.gate = null;
  await pending;
  assert.equal(env.panel.getAttribute("data-state"), "verified");
  clear("success");
  assert.equal(textLines(env)[0], await normalFirstLine("en"), "success headline back");
  for (const [mode, state] of [["503", "inconclusive"], ["mismatch", "mismatch"]]) {
    ctl.mode = "split";
    await env.btn.click();
    await flagged(`split before ${mode}`);
    ctl.mode = mode;
    await env.btn.click();
    assert.equal(env.panel.getAttribute("data-state"), state, `${mode}: own result shown`);
    clear(mode);
  }
});

test("IS50-CONCILIACAO-0323: the order-check warning has its own high-contrast style", () => {
  assert.match(cssTraceSource, /\[data-order-check="inconclusive"\][^{}]*\{[^}]*(border|background|color)\s*:/, "warning style present");
});

test("verification requires the same rendered case from click through completion", async () => {
  for (const scenario of ["absent", "replaced"]) {
    const env = bootVerifyEvidence(async (url) => {
      if (String(url).endsWith("verify-manifest.json") && scenario === "replaced") {
        env.sandbox.RushProofActiveCase = Object.freeze({ ...env.sandbox.RushProofActiveCase });
      }
      return readLocalAsset(url);
    });
    if (scenario === "absent") delete env.sandbox.RushProofActiveCase;
    env.btn.focus();
    await env.btn.click();
    assert.equal(env.panel.getAttribute("data-state"), "inconclusive", scenario);
    assert.equal(env.doc.activeElement, env.btn);
    assert.ok(isAriaDisabledCleared(env.btn));
  }
});

test("an expiry comparison that finishes while the manifest is pending can verify on the first click", async () => {
  const env = bootVerifyEvidence(async (url) => {
    if (String(url).endsWith("verify-manifest.json")) env.sandbox.RushProofExpiryEvidence = ready;
    return readLocalAsset(url);
  });
  const ready = env.sandbox.RushProofExpiryEvidence;
  env.sandbox.RushProofExpiryEvidence = null;
  await env.btn.click();
  assert.equal(env.panel.getAttribute("data-state"), "verified");
});

test("Strict connects each affected order to its own PART004 deadline and quantity, with a firm-promise safeguard", async () => {
  const rows = [["5dd8951b","2026-12-17",3],["b6e91426","2026-12-18",4],["f43b0052","2026-12-19",2]];
  for (const [lang,action] of [["en","Keep FEFO"],["pt-BR","Mantenha o FEFO"],["es","Mantenga FEFO"],["zh-Hans","保留 FEFO"]]) {
    const env = bootVerifyEvidence(readLocalAsset, lang, {
      withControls: true, strictSelected: "true", stressValue: "0",
    });
    await env.btn.click();
    const [gap] = gapsOf(env);
    assert.ok(collectText(gap).includes(action), lang);
    const [list] = findNodes(gap, n => hasClass(n, "ve-gap-days"));
    assert.equal(list.children.length, rows.length);
    rows.forEach(([order, day, units], i) => {
      const row = list.children[i];
      assert.equal(collectText(row.children[0]).trim(), order);
      assert.equal(row.children[1].getAttribute("datetime"), day);
      assert.match(collectText(row.children[2]).trim(), new RegExp("^"+units+" (units|un[.]|uds[.]|件)$"));
    });
  }
});

test("Decision hierarchy: the receipt address and hashes are opt-in, the quantities are available first", async () => {
  for (const lang of TRACE_LANGS) {
    const env = await verifiedTrace(lang);
    const [trace] = tracesOf(env);
    const [title] = findNodes(env.panel, el => el.className === "ve-decision");
    assert.match(title.textContent, /131.*126/);
    const [expiry] = findNodes(env.panel, el => el.className === "ve-exceptions-label");
    assert.match(expiry.textContent, /PART001/);
    assert.equal(trace.tagName, "DETAILS");
    assert.equal(trace.open, false);
    assert.equal(trace.children[0].tagName, "SUMMARY");
    const [stats] = findNodes(env.panel, el => el.className === "ve-stats");
    assert.deepEqual(stats.children.map(el=>el.children[0].textContent), ["123", "8", "3"]);
    const [audit] = findNodes(env.panel, el => el.className === "ve-details");
    assert.equal(audit.open, false);
    assert.ok(findNodes(audit, el=>el.className === "ve-scope").length);
    assert.equal(findNodes(env.panel, el=>el.className === "ve-action").length, 1);
  }
});

test("receipt icons require no data URLs under the public content security policy", () => {
  const css = fs.readFileSync(path.join(demoDir, "verify-evidence.css"), "utf8");
  assert.doesNotMatch(css, /data:image|--ve-icon/);
  assert.match(css, /[.]ve-icon[^}]*pointer-events: none/);
  assert.match(scriptSource, /addIcon[(]shortcut, "paired-check-exceptions"[)]/);
  assert.match(scriptSource, /icon.setAttribute[(]"aria-hidden", "true"[)]/);
  assert.match(fs.readFileSync(path.join(demoDir, "review.js"), "utf8"), /download.prepend[(]icon[)]/);
});

for (const options of [{ noHasOwn: true }, { compound: true }]) {
  test("receipt verification preserves decorative icons " + JSON.stringify(options), async () => {
    const env = bootVerifyEvidence(readLocalAsset, "en", { ...STRICT_DEFAULT, svg: true, ...options });
    await env.btn.click();
    assert.equal(env.panel.getAttribute("data-state"), "verified");
    for (const lang of ["en", "pt-BR", "es", "zh-Hans", "en"]) {
      env.langSelect.value = lang;
      await env.langSelect.dispatchEvent({ type: "change", target: env.langSelect });
      await flushTick();
      for (const name of ["ve-action", "ve-decision", "ve-summary", "ve-gap-summary", "ve-exceptions-label", "ve-trace-title"]) {
        const [target] = findNodes(env.panel, node => hasClass(node, name));
        const icons = target.children.filter(node => node.tagName === "SVG");
        assert.equal(icons.length, 1, name);
        assert.equal(icons[0].getAttribute("aria-hidden"), "true");
        assert.equal(icons[0].getAttribute("focusable"), "false");
        assert.ok(icons[0].children[0].getAttribute("d"));
      }
    }
  });
}

test("judge scripts avoid known compatibility hazards without a build step", () => {
  // Conservative source check. Exercise the missing Object.hasOwn path in the VM above.
  const unsupported = /\bObject\.hasOwn\b|\bAbortSignal\.timeout\b|\.at\(|\.findLast(?:Index)?\(|\bstructuredClone\b|\bcrypto\.randomUUID\b|\.toSorted\(|\.toReversed\(|\(\?<[=!]|\bstatic\s*\{/;
  const scripts = fs.readdirSync(demoDir).filter(file => file.endsWith(".js"));
  assert.ok(scripts.includes("verify-evidence.js"));
  for (const file of scripts) {
    assert.doesNotMatch(fs.readFileSync(path.join(demoDir, file), "utf8"), unsupported, file);
  }
});
