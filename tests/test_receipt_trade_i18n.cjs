"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const messagesSource = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");
const languageSource = fs.readFileSync(path.join(root, "operator/language.js"), "utf8");

const KEY = "{total} vs {fefo} FEFO (+{gain}). Proposal only · {added} on {addedDate}. FEFO only · {lost} on {lostDate}.";
const PLACEHOLDERS = ["{total}", "{fefo}", "{gain}", "{added}", "{addedDate}", "{lost}", "{lostDate}"];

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

test("messages.js defines PT-BR, ES, and zh-Hans translations with all 7 placeholders and FEFO", () => {
  const { messages } = loadLanguage("en");
  const translations = messages[KEY];
  assert.ok(Array.isArray(translations) && translations.length === 3, "must provide PT-BR, ES, zh-Hans translations");

  for (const text of [KEY, ...translations]) {
    assert.equal(typeof text, "string");
    assert.ok(text.trim().length > 0);
    assert.doesNotMatch(text, /—/, "must not use em-dash");
    assert.ok(text.includes("FEFO"), `must preserve FEFO: ${text}`);
    assert.doesNotMatch(text, /\b(optimal|ótimo|óptimo|最优)\b/i, "must not claim optimal");
    for (const token of PLACEHOLDERS) {
      const count = text.split(token).length - 1;
      assert.equal(count, 1, `${text} must contain ${token} exactly once`);
    }
  }

  // Existing summary fallback key remains intact.
  assert.ok(Array.isArray(messages["{total}, which is {count} more than FEFO."]));
});

test("formats two synthetic variations and re-renders live across language switches", () => {
  const variations = [
    { total: 125, fefo: 123, gain: 2, added: 3, addedDate: "2026-12-20", lost: 1, lostDate: "2026-12-18" },
    { total: 42, fefo: 41, gain: 1, added: 2, addedDate: "2026-12-22", lost: 1, lostDate: "2026-12-19" },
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
      for (const expectedPart of [
        String(values.total),
        String(values.fefo),
        `+${values.gain}`,
        String(values.added),
        values.addedDate,
        String(values.lost),
        values.lostDate,
        "FEFO",
      ]) {
        assert.ok(rendered.includes(expectedPart), `${lang}: missing ${expectedPart} in "${rendered}"`);
      }
      assert.doesNotMatch(rendered, /\{[A-Za-z]+\}/, `${lang}: unresolved placeholder in "${rendered}"`);
      assert.doesNotMatch(rendered, /—/, `${lang}: must not contain em-dash`);
    }
    assert.equal(seen.size, 4, "all 4 languages must produce distinct localized summaries");
  }
});
