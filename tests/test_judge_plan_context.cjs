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
