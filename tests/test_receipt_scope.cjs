"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "operator/recovery.html"), "utf8");
const css = fs.readFileSync(path.join(root, "operator/recovery.css"), "utf8");
const messagesSource = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");

function loadMessages() {
  const sandbox = {};
  vm.runInNewContext(messagesSource, sandbox);
  return sandbox.HolidayRushMessages;
}

test("recovery.html exposes #editable-receipt-origin and #editable-receipt-scope per contract without new tabstops", () => {
  assert.doesNotMatch(
    html,
    /The suggested quantity and dates are filled in\. Change a field to test a different receipt\./,
    "old static suggestion paragraph must be replaced",
  );

  const originMatch = html.match(/<p\s+id="editable-receipt-origin"[^>]*>([^<]*)<\/p>/);
  assert.ok(originMatch, "#editable-receipt-origin paragraph must exist");
  assert.match(originMatch[0], /\bclass="editable-receipt-note"/);
  assert.match(originMatch[0], /\bdata-i18n\b/);
  assert.doesNotMatch(originMatch[0], /\btabindex=/i, "origin note must not add a tabstop");
  assert.equal(originMatch[1].trim(), "Suggested values. Change a field to test another receipt.");

  const resultMatch = html.match(/<div\s+id="editable-receipt-result"[^>]*>\s*(<[^>]+>)/);
  assert.ok(resultMatch, "#editable-receipt-result must exist");
  const firstChild = resultMatch[1];
  assert.match(firstChild, /^<p\s+id="editable-receipt-scope"(?=[\s>])/, "#editable-receipt-scope must be first child of #editable-receipt-result");
  assert.match(firstChild, /\bclass="editable-receipt-scope"(?=[\s>])/);
  assert.doesNotMatch(firstChild, /\btabindex=/i, "scope label must not add a tabstop");

  assert.match(html, /id="editable-receipt-download"/);
  assert.match(html, /id="editable-joint-receipt-download"/);
  assert.match(html, /id="editable-joint-receipt-handoff"/);
});

test("messages.js provides all 4 receipt scope keys in EN/PT/ES/ZH with valid {qty} placeholders", () => {
  const messages = loadMessages();
  const staticKeys = [
    "Suggested values. Change a field to test another receipt.",
    "Your values. Run the simulation to check them.",
  ];
  const qtyKeys = [
    "Your simulated receipt · Qty {qty}",
    "Download proof · Qty {qty}",
  ];

  for (const key of staticKeys) {
    const translations = messages[key];
    assert.ok(Array.isArray(translations) && translations.length === 3, `${key} must have PT/ES/ZH translations`);
    for (const text of translations) {
      assert.equal(typeof text, "string");
      assert.ok(text.trim().length > 0, `${key} translation must be non-empty`);
      assert.doesNotMatch(text, /\{[^}]+\}/, `${key} must not introduce unexpected placeholders`);
    }
  }

  for (const key of qtyKeys) {
    const translations = messages[key];
    assert.ok(Array.isArray(translations) && translations.length === 3, `${key} must have PT/ES/ZH translations`);
    for (const text of [key, ...translations]) {
      assert.equal(typeof text, "string");
      const matches = text.match(/\{qty\}/g) || [];
      assert.equal(matches.length, 1, `${text} must contain exactly one {qty} placeholder`);
      for (const qty of [0, 4, 117]) {
        const rendered = text.replace("{qty}", String(qty));
        assert.ok(rendered.includes(String(qty)));
        assert.doesNotMatch(rendered, /\{qty\}/);
      }
    }
  }
});

test("recovery.css styles .editable-receipt-scope compactly for 320px, dark mode, and no motion", () => {
  assert.match(css, /\.editable-receipt-scope\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  assert.match(css, /\.editable-receipt-scope\s*\{[^}]*max-width:\s*100%/s);
  assert.match(css, /\.editable-receipt-scope\[hidden\],\s*\.editable-receipt-scope:empty\s*\{\s*display:\s*none;\s*\}/s);
  assert.match(css, /html\[data-rp-theme="night"\]\s+\.editable-receipt-scope\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*360px\)\s*and\s*\(max-height:\s*750px\)[\s\S]*\.editable-receipt-scope\s*\{/);

  const scopeBlock = css.match(/\.editable-receipt-scope\s*\{([^}]*)\}/);
  assert.ok(scopeBlock);
  assert.doesNotMatch(scopeBlock[1], /\b(animation|transition)\b/i, "discreet label needs no motion");
});

test("recovery.css reserves --rp-tabbar-space for focused #recovery-main controls at max-width: 1100px", () => {
  const rule = css.match(
    /@media\s*\(max-width:\s*1100px\)\s*\{\s*#recovery-main\s+:is\(a\[href\],\s*button,\s*input,\s*select,\s*textarea,\s*summary,\s*\[tabindex\]\)\s*\{([^}]*)\}\s*\}/s,
  );
  assert.ok(rule, "@media (max-width: 1100px) #recovery-main focus scroll-margin rule must exist");
  assert.match(
    rule[1],
    /scroll-margin-bottom:\s*calc\(var\(--rp-tabbar-space,\s*var\(--rp-tabbar-h,\s*64px\)\)\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)\s*\+\s*1rem\)/,
    "scroll-margin-bottom must use --rp-tabbar-space with --rp-tabbar-h fallback, safe-area, and 1rem",
  );
});
