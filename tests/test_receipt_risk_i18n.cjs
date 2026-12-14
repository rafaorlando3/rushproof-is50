"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const messagesSource = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");
const languageSource = fs.readFileSync(path.join(root, "operator/language.js"), "utf8");

const KEY = "Without this receipt: {saved}. FEFO with it: {fefo}.";

function loadLanguage(initialCode = "en") {
  const nodes = [];
  const sandbox = {
    document: {
      documentElement: { lang: initialCode },
      getElementById: () => null,
      querySelectorAll: () => nodes,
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
    nodes,
  };
}

test("messages.js defines PT-BR, ES, and zh-Hans translations for the blocked risk-basis key", () => {
  const { messages } = loadLanguage("en");
  const translations = messages[KEY];
  assert.ok(Array.isArray(translations) && translations.length === 3, "must provide PT-BR, ES, zh-Hans translations");

  for (const text of [KEY, ...translations]) {
    assert.equal(typeof text, "string");
    assert.ok(text.trim().length > 0);
    assert.doesNotMatch(text, /—/, "must not use em-dash");
    assert.ok(text.includes("FEFO"), `must preserve FEFO: ${text}`);
    assert.doesNotMatch(text, /\b(waste|desperdício|desperdicio|better|melhor|mejor|saves|economiza|ahorra)\b|浪费|更优|节省/i,
      "must not infer waste reduction or benefit");
    for (const token of ["{saved}", "{fefo}"]) {
      const count = text.split(token).length - 1;
      assert.equal(count, 1, `${text} must contain ${token} exactly once`);
    }
  }

  // Existing blocked fallback key remains intact.
  assert.ok(Array.isArray(messages["Saved plan: {saved}. FEFO with this receipt: {fefo}."]));
});

test("formats two synthetic variations and re-renders live across language switches", () => {
  const variations = [
    { saved: 116453, fefo: 116216 },
    { saved: 12, fefo: 12 },
  ];

  const { language, nodes } = loadLanguage("en");
  const attrs = new Map();
  const liveNode = {
    textContent: "",
    childElementCount: 0,
    hasAttribute: (name) => attrs.has(name),
    getAttribute: (name) => attrs.get(name) ?? null,
    setAttribute: (name, value) => attrs.set(name, String(value)),
    removeAttribute: (name) => attrs.delete(name),
  };
  nodes.push(liveNode);

  for (const values of variations) {
    language.setLanguage("en");
    language.message(liveNode, KEY, values);
    const seen = new Set();

    for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
      language.setLanguage(lang);
      const rendered = liveNode.textContent;
      seen.add(rendered);
      assert.ok(rendered.includes(String(values.saved)), `${lang}: missing saved in "${rendered}"`);
      assert.ok(rendered.includes(String(values.fefo)), `${lang}: missing fefo in "${rendered}"`);
      assert.ok(rendered.includes("FEFO"), `${lang}: missing FEFO in "${rendered}"`);
      assert.doesNotMatch(rendered, /\{[A-Za-z]+\}/, `${lang}: unresolved placeholder in "${rendered}"`);
      assert.doesNotMatch(rendered, /—/, `${lang}: unexpected em-dash`);
    }
    assert.equal(seen.size, 4, "all 4 languages must produce distinct localized risk labels");
  }
});
