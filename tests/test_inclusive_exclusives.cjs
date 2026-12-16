/* Offline Node contract tests for T6: verified inclusive exclusive-order basket comparison in judge-demo/review.js. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const root = path.join(__dirname, "../judge-demo");
const reviewSrc = fs.readFileSync(path.join(root, "review.js"), "utf-8");
const caseRaw = fs.readFileSync(path.join(root, "case.json"));
const inclusiveRaw = fs.readFileSync(path.join(root, "receipts/inclusive.json"));
const strictRaw = fs.readFileSync(path.join(root, "receipts/strict.json"));
const pairedRaw = fs.readFileSync(path.join(root, "receipts/paired-promises.json"));

function makeElement(tag, doc, id = "") {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    className: "",
    textContent: "",
    value: "",
    href: "",
    download: "",
    title: "",
    htmlFor: "",
    dateTime: "",
    type: "",
    hidden: false,
    open: false,
    tabIndex: 0,
    dataset: {},
    style: { setProperty() {}, getPropertyValue() { return ""; } },
    children: [],
    childNodes: [],
    options: [],
    parentNode: null,
    ownerDocument: doc,
    get firstChild() { return this.childNodes[0] || null; },
    removeAttribute(k) { attrs.delete(k); },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") { this.id = String(v); doc._register(this); }
      if (k === "class") this.className = String(v);
    },
    getAttribute(k) {
      if (k === "href") return this.href || attrs.get(k) || "";
      if (k === "download") return this.download || attrs.get(k) || "";
      return attrs.get(k) ?? null;
    },
    appendChild(child) {
      if (typeof child === "string") child = { nodeType: 3, textContent: child };
      if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) {
        this.children.push(child);
        if (child.id) doc._register(child);
      }
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      if (child.nodeType === 1) {
        const eIdx = ref ? this.children.indexOf(ref) : -1;
        if (eIdx >= 0) this.children.splice(eIdx, 0, child);
        else this.children.push(child);
        if (child.id) doc._register(child);
      }
      return child;
    },
    removeChild(child) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) this.childNodes.splice(i, 1);
      const j = this.children.indexOf(child);
      if (j >= 0) this.children.splice(j, 1);
      child.parentNode = null;
      return child;
    },
    append(...items) { for (const item of items) this.appendChild(item); },
    replaceChildren(...items) {
      this.childNodes = [];
      this.children = [];
      for (const item of items) this.appendChild(item);
    },
    add(opt) { this.options.push(opt); this.appendChild(opt); },
    remove(idx) { this.options.splice(idx, 1); },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch(ev, payload = {}) {
      for (const fn of listeners.get(ev) || []) fn(payload);
    },
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => c.contains && c.contains(other));
    },
    closest() { return null; },
    focus() {},
    scrollIntoView() {},
    getBoundingClientRect() { return { top: 0, bottom: 100 }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return el;
}

function toArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function boot({
  lang = "en",
  caseBuf = caseRaw,
  inclusiveHandler = null,
  legacyJsonOnly = false,
  disableCrypto = false,
  observer,
} = {}) {
  const byId = new Map();
  const fetches = [];
  const doc = {
    documentElement: { lang: "en" },
    title: "",
    _register(el) { if (el.id) byId.set(el.id, el); },
    _has(id) { return byId.has(id); },
    getElementById(id) {
      if (!byId.has(id)) {
        const el = makeElement("div", doc, id);
        byId.set(id, el);
      }
      return byId.get(id);
    },
    createElement(tag) { return makeElement(tag, doc); },
    createElementNS(_ns, tag) { return makeElement(tag, doc); },
    createDocumentFragment() { return makeElement("fragment", doc); },
    querySelector() { return null; },
  };

  // Exclusives section header matching index.html
  const promisesSection = makeElement("section", doc, "promises-section");
  const sectionHead = makeElement("div", doc, "promises-section-head");
  sectionHead.className = "section-head";
  const promisesHeading = makeElement("h2", doc, "promises-heading");
  const promisesSummary = makeElement("p", doc, "promises-summary");
  promisesSummary.className = "section-sub";
  sectionHead.append(promisesHeading, promisesSummary);
  promisesSection.append(sectionHead);
  for (const el of [promisesSection, sectionHead, promisesHeading, promisesSummary]) doc._register(el);

  const langSelect = makeElement("select", doc, "lang-select");
  langSelect.value = lang;
  doc._register(langSelect);

  const fetchImpl = async (url) => {
    fetches.push(url);
    if (url.includes("case.json")) {
      if (legacyJsonOnly) {
        return { ok: true, status: 200, json: async () => JSON.parse(caseBuf.toString("utf-8")) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => JSON.parse(caseBuf.toString("utf-8")),
        arrayBuffer: async () => toArrayBuffer(caseBuf),
      };
    }
    if (url.includes("receipts/inclusive.json")) {
      if (inclusiveHandler) return inclusiveHandler(url);
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(inclusiveRaw) };
    }
    if (url.includes("receipts/paired-promises.json")) {
      return { ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(pairedRaw) };
    }
    return { ok: false, status: 404 };
  };

  // A fixed number of event-loop turns can expire before WebCrypto finishes.
  // Track this document's real digests, but leave deliberately deferred fetches pending.
  const pending = new Set();
  const subtle = {
    async digest(...args) {
      const work = webcrypto.subtle.digest(...args);
      pending.add(work);
      try { return await work; } finally { pending.delete(work); }
    },
  };
  async function flush() {
    const deadline = Date.now() + 3000;
    do {
      await new Promise((resolve) => setImmediate(resolve));
      if (pending.size === 0) return;
      assert.ok(Date.now() < deadline, "WebCrypto did not settle");
      await new Promise((resolve) => setTimeout(resolve, 1));
    } while (true);
  }

  const sandbox = {
    document: doc,
    IntersectionObserver: observer,
    window: {
      innerHeight: 800,
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: (cb) => { cb(); return 1; },
      cancelAnimationFrame: () => {},
    },
    location: { search: `?lang=${lang}`, hash: "" },
    navigator: { language: lang },
    URLSearchParams,
    Intl,
    Date,
    Number,
    Math,
    Array,
    Object,
    String,
    JSON,
    TextDecoder, Blob, URL,
    TextEncoder,
    Uint8Array,
    crypto: disableCrypto ? undefined : { subtle },
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
  };
  sandbox.window.document = doc;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(reviewSrc, sandbox, { filename: "review.js" });
  return { doc, fetches, flush };
}

test("T6: zero inclusive fetch on strict; switching to inclusive validates pins and renders 1 short sentence in 4 locales", async () => {
  const { doc, fetches, flush } = boot({ lang: "en" });
  await flush();

  // Strict is active by default: ZERO fetches to receipts/inclusive.json
  assert.equal(fetches.filter((u) => u.includes("inclusive.json")).length, 0);
  assert.equal(doc._has("inclusive-exclusives-note"), false, "T6 note must not exist on strict");

  // Switch to inclusive
  doc.getElementById("tab-inclusive").dispatch("click");
  await flush();
  assert.equal(fetches.filter((u) => u.includes("inclusive.json")).length, 1);

  const note = doc.getElementById("inclusive-exclusives-note");
  const head = doc.getElementById("promises-section-head");
  const summary = doc.getElementById("promises-summary");
  assert.ok(head.contains(note), "note must live inside exclusives section-head");
  assert.equal(head.children.indexOf(note), head.children.indexOf(summary) + 1, "note must appear right after #promises-summary");
  assert.equal(note.tagName, "P");

  const expectedByLocale = {
    en: /8.*19.*23.*-4/,
    "pt-BR": /8.*19.*23.*-4/,
    es: /8.*19.*23.*-4/,
    "zh-Hans": /8.*19.*23.*-4/,
  };

  const langSelect = doc.getElementById("lang-select");
  for (const [loc, rx] of Object.entries(expectedByLocale)) {
    langSelect.value = loc;
    langSelect.dispatch("change", { target: langSelect });
    await flush();
    assert.equal(note.hidden, false, `${loc}: note must be visible on verified inclusive`);
    assert.match(note.textContent, rx, `${loc}: must state 8 exclusive orders, 19 vs 23 baskets, and -4 balance`);
    assert.ok(!note.textContent.includes("\u2014"), `${loc}: no em-dash`);
    assert.ok(!note.textContent.includes("144"), `${loc}: must not confuse exclusive sums with 144 total`);
    assert.equal(note.children.length, 0, `${loc}: plain text sentence without links or nested cards`);
  }

  // Switching back to strict hides note immediately and triggers no new inclusive fetch
  const beforeBack = fetches.filter((u) => u.includes("inclusive.json")).length;
  doc.getElementById("tab-strict").dispatch("click");
  await flush();
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, "");
  assert.equal(fetches.filter((u) => u.includes("inclusive.json")).length, beforeBack);
});

test("T6 negative counterproofs: tampered case, swapped strict receipt, truncated receipt, offline, no WebCrypto, legacy mock all hide note cleanly", async () => {
  const scenarios = [
    { name: "tampered case bytes", opts: { caseBuf: Buffer.concat([caseRaw, Buffer.from(" ")]) } },
    { name: "strict receipt swapped", opts: { inclusiveHandler: async () => ({ ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(strictRaw) }) } },
    { name: "truncated inclusive receipt", opts: { inclusiveHandler: async () => ({ ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(inclusiveRaw.subarray(0, 100)) }) } },
    { name: "503 offline", opts: { inclusiveHandler: async () => ({ ok: false, status: 503 }) } },
    { name: "network error", opts: { inclusiveHandler: async () => { throw new Error("offline"); } } },
    { name: "no WebCrypto", opts: { disableCrypto: true } },
    { name: "legacy json-only mock", opts: { legacyJsonOnly: true } },
  ];

  for (const sc of scenarios) {
    const { doc, flush } = boot({ lang: "en", ...sc.opts });
    await flush();
    doc.getElementById("tab-inclusive").dispatch("click");
    await flush();
    const note = doc.getElementById("inclusive-exclusives-note");
    assert.equal(note.hidden || note.textContent === "", true, `${sc.name}: note must stay hidden`);
    // Base inclusive takeaway remains intact
    assert.match(doc.getElementById("policy-takeaway").textContent, /144/);
  }
});

test("T6 stale response & locale/policy switch race: stale inclusive response is ignored after switching to strict or another locale", async () => {
  let resolveFirst;
  let calls = 0;
  const { doc, flush } = boot({
    lang: "en",
    inclusiveHandler: () => {
      calls += 1;
      if (calls === 1) {
        return new Promise((res) => { resolveFirst = res; });
      }
      return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(inclusiveRaw) });
    },
  });
  await flush();

  // Start inclusive load (stays pending)
  doc.getElementById("tab-inclusive").dispatch("click");
  assert.equal(doc._has("inclusive-exclusives-note"), false, "must stay hidden while pending");

  // Switch back to strict BEFORE first fetch resolves
  doc.getElementById("tab-strict").dispatch("click");
  resolveFirst({ ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(inclusiveRaw) });
  await flush();
  assert.equal(doc._has("inclusive-exclusives-note"), false, "stale response after switching to strict must be ignored");

  // Switch to inclusive again, then change locale to es
  doc.getElementById("tab-inclusive").dispatch("click");
  await flush();
  const note = doc.getElementById("inclusive-exclusives-note");
  const langSelect = doc.getElementById("lang-select");
  langSelect.value = "es";
  langSelect.dispatch("change", { target: langSelect });
  await flush();
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /exclusivos.*19.*23.*-4/);
});

test("T6: switching tabs alone does not fetch and a stale visibility notification is harmless", async () => {
  const callbacks = [];
  class Observer {
    constructor(callback) { callbacks.push(callback); }
    observe(node) { assert.equal(node.id, "promises-summary"); }
    disconnect() {}
  }
  const { doc, fetches, flush } = boot({ observer: Observer });
  const count = () => fetches.filter((url) => url.endsWith("receipts/inclusive.json")).length;
  await flush();
  doc.getElementById("tab-inclusive").dispatch("click");
  assert.equal(count(), 0);
  doc.getElementById("tab-strict").dispatch("click");
  callbacks[0]([{ isIntersecting: true }]);
  assert.equal(count(), 0);
  doc.getElementById("tab-inclusive").dispatch("click");
  callbacks[1]([{ isIntersecting: false }]);
  assert.equal(count(), 0);
  callbacks[1]([{ isIntersecting: true }]);
  await flush();
  assert.equal(count(), 1);
  assert.match(doc.getElementById("inclusive-exclusives-note").textContent, /19.*23.*-4/);
});
