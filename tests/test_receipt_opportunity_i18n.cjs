"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const messagesSource = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");
const languageSource = fs.readFileSync(path.join(root, "operator/language.js"), "utf8");

const KEY = "Saved: {saved}. With this receipt, FEFO could cover {fefo} (+{extra} on other orders).";

function loadLanguage(initialCode = "en") {
  const sandbox = {
    document: {
      documentElement: { lang: initialCode },
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      dispatchEvent() {},
    },
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
  };
  vm.runInNewContext(messagesSource, sandbox);
  vm.runInNewContext(languageSource, sandbox);
  sandbox.HolidayRushLanguage.setLanguage(initialCode);
  return {
    messages: sandbox.HolidayRushMessages,
    language: sandbox.HolidayRushLanguage,
  };
}

test("messages.js defines PT, ES, and ZH translations for the blocked FEFO opportunity key", () => {
  const { messages } = loadLanguage("en");
  const translations = messages[KEY];
  assert.ok(Array.isArray(translations) && translations.length === 3, "must provide PT, ES, ZH translations");

  const [pt, es, zh] = translations;
  for (const text of [KEY, pt, es, zh]) {
    assert.equal(typeof text, "string");
    assert.ok(text.trim().length > 0);
    assert.doesNotMatch(text, /—/, "must not use em-dash");
    assert.doesNotMatch(text, /\bliberad[ao]s?\b|\breleased\b|已释放|已放行/i, "must not imply basket release");
    assert.doesNotMatch(text, /\brisk\b|\brisco\b|\briesgo\b|风险/i, "must not repeat risk label");
    for (const token of ["{saved}", "{fefo}", "{extra}"]) {
      const occurrences = text.split(token).length - 1;
      assert.equal(occurrences, 1, `${text} must contain ${token} exactly once`);
    }
    assert.doesNotMatch(text, /\+\{extra\}\s+(?:order|orders|pedido|pedidos|basket|baskets|cesta|cestas|unit|units|unidade|unidades)\b/i,
      "must not place an inflected noun right after +{extra}");
  }

  // Conditional tone check per language.
  assert.match(pt, /\bpoderia\b/i);
  assert.match(es, /\bpodría\b/i);
  assert.match(zh, /可能/);

  // Existing blocked baseline key remains untouched.
  assert.ok(Array.isArray(messages["Saved plan: {saved}. FEFO with this receipt: {fefo}."]));
});

test("HolidayRushLanguage formats real placeholders for single (+1) and multi (+23) cases across all 4 languages", () => {
  const cases = [
    { saved: 96, fefo: 97, extra: 1 },
    { saved: 96, fefo: 119, extra: 23 },
  ];
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const { language } = loadLanguage(lang);
    for (const values of cases) {
      const node = { textContent: "", hasAttribute: () => false, setAttribute() {}, removeAttribute() {} };
      language.message(node, KEY, values);
      const rendered = node.textContent;
      assert.ok(rendered.includes(String(values.saved)), `${lang}: missing saved`);
      assert.ok(rendered.includes(String(values.fefo)), `${lang}: missing fefo`);
      assert.ok(rendered.includes(`+${values.extra}`), `${lang}: missing +extra`);
      assert.doesNotMatch(rendered, /\{[a-z]+\}/, `${lang}: unresolved placeholder in "${rendered}"`);
      assert.doesNotMatch(rendered, /—/, `${lang}: unexpected em-dash`);
      assert.doesNotMatch(rendered, /\bliberad[ao]s?\b|\breleased\b/i, `${lang}: must not say released`);
      assert.doesNotMatch(rendered, /\brisk\b|\brisco\b|\briesgo\b|风险/i, `${lang}: must not repeat risk`);
    }
  }
});
