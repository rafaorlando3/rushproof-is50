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

function bootVerifyEvidence(fetchImpl, lang = "en") {
  const byId = new Map();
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
      replaceChildren(...items) {
        children.length = 0;
        children.push(...items);
      },
      append(...items) { children.push(...items); },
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

  const doc = {
    readyState: "complete",
    body,
    documentElement: { lang },
    get activeElement() { return activeElement; },
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeElement(tag),
    addEventListener() {},
  };

  const sandbox = {
    window: { innerHeight: 720 },
    document: doc,
    fetch: fetchImpl,
    crypto: webcrypto,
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
  };

  vm.runInNewContext(scriptSource, sandbox);
  return { doc, body, btn, panel, provJump };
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
