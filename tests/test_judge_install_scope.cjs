"use strict";

// IS50-PARIDADE-0020-R2: the native-proof install link must say what v1.1.0 installs
// (the original plan, 121/126 FEFO promises kept, one click) in all four languages,
// without a new element and without changing the release URL.
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const demoDir = path.join(__dirname, "../judge-demo");
const reviewSource = fs.readFileSync(path.join(demoDir, "review.js"), "utf8");
const indexSource = fs.readFileSync(path.join(demoDir, "index.html"), "utf8");
const RELEASE = "https://github.com/rafaorlando3/rushproof-is50/releases/tag/v1.1.0";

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

async function bootJudgeDemo(lang = "en") {
  const byId = new Map();
  const getById = (id) => {
    if (!byId.has(id)) byId.set(id, makeElement("div", id));
    return byId.get(id);
  };
  const pairedDownload = getById("paired-download");
  pairedDownload.setAttribute("href", "./receipts/paired-promises.json");
  pairedDownload.setAttribute("download", "rushproof-paired-promises.json");

  const localFetch = async (url) => {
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
  vm.runInNewContext(reviewSource, sandbox);

  // Wait for case.json + paired-promises.json SHA-256 verification microtasks.
  for (let i = 0; i < 15; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  return {
    el: getById,
    setLanguage(next) {
      const select = getById("lang-select");
      select.value = next;
      select.dispatch("change", { target: select });
    },
  };
}

const LANGUAGES = [
  { code: "en", original: /\boriginal plan\b/i, oneClick: /\bone-click\b/i },
  { code: "pt-BR", original: /\bplano original\b/i, oneClick: /\bum clique\b/i },
  { code: "es", original: /\bplan original\b/i, oneClick: /\bun clic\b/i },
  { code: "zh-Hans", original: /原方案/, oneClick: /一键/ },
];

function assertInstallText(text, lang) {
  assert.match(text, /v1\.1\.0/, `${lang.code}: names v1.1.0`);
  assert.match(text, lang.original, `${lang.code}: says it is the original plan`);
  assert.match(text, /(^|[^0-9])121\/126([^0-9]|$)/, `${lang.code}: states 121/126`);
  assert.match(text, /\bFEFO\b/, `${lang.code}: names FEFO`);
  assert.match(text, lang.oneClick, `${lang.code}: says one-click install`);
  assert.doesNotMatch(text, /123\/126/, `${lang.code}: the paired 123/126 result is not attributed to v1.1.0`);
}

function nativeProofSection() {
  const start = indexSource.indexOf('id="native-proof"');
  return indexSource.slice(start, indexSource.indexOf("</section>", start));
}

test("static English fallback states what v1.1.0 installs, with one link and the same URL", () => {
  const section = nativeProofSection();
  assert.equal((section.match(/<a\b[^>]*\bhref\s*=/gi) || []).length, 1, "only the installer has a static destination");
  assert.match(section, /<a id="saved-to-orders" hidden><\/a>/, "the browser shortcut is inert until verified");
  assert.equal((indexSource.match(/id="native-proof-install"/g) || []).length, 1);
  const m = section.match(/<a id="native-proof-install" href="([^"]+)">([^<]+)<\/a>/);
  assert.ok(m, "install link keeps its id, href and plain text");
  assert.equal(m[1], RELEASE);
  assertInstallText(m[2], LANGUAGES[0]);
});

for (const lang of LANGUAGES) {
  test(`${lang.code}: install link states v1.1.0, original plan, 121/126 FEFO and one-click`, async () => {
    const demo = await bootJudgeDemo(lang.code);
    if (lang.code !== "en") demo.setLanguage(lang.code);
    assertInstallText(demo.el("native-proof-install").textContent, lang);
  });
}

test("English runtime text equals the static fallback", async () => {
  const demo = await bootJudgeDemo("en");
  const m = nativeProofSection().match(/<a id="native-proof-install" href="[^"]+">([^<]+)<\/a>/);
  assert.equal(demo.el("native-proof-install").textContent, m[1]);
});

// The one external release must never be the paired-plan verification path.
test("paired verification stays on the page and matches the documented command", () => {
  const section = nativeProofSection();
  assert.match(indexSource, /id="verify-link" hidden href="#native-proof"/);
  assert.ok(section.includes('id="native-recount"'));
  assert.ok(section.indexOf('id="native-recount"') < section.indexOf('id="native-proof-install"'));
  const command = fs.readFileSync(path.join(demoDir, "../docs/judge-online.md"), "utf8")
    .split("\n").find(line => line.includes("scripts.verify_paired_units --paired - < rushproof-paired-promises.json"));
  assert.ok(command && section.includes(command.replace("<", "&lt;")));
  assert.equal((section.match(/<li\b/g) || []).length, 4);
});

for (const {code} of LANGUAGES) {
  test(code + ": paired guide names the matching source, distinct from one-click v1.1.0", async () => {
    const demo = await bootJudgeDemo(code);
    if (code !== "en") demo.setLanguage(code);
    const label = id => demo.el(id).textContent;
    assert.match(label("native-recount"), /123\/126/);
    assert.doesNotMatch(label("native-recount"), /121\/126|v1\.1\.0/);
    assert.match(label("native-require"), /scripts\/verify_paired_units\.py/);
    assert.match(label("native-require"), /v1\.1\.0/);
    assert.match(label("native-steps"), /compose\.yaml/);
    assert.match(label("native-result"), /123.+8.+3/);
    assert.ok(label("native-proof-dashboard").includes("IRIS BI"));
    assert.ok(label("verify-link").length > 5);
  });
}
