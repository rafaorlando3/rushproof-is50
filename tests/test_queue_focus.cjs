"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const queueHtml = fs.readFileSync(path.join(ROOT, "operator/queue.html"), "utf8");
const queueCss = fs.readFileSync(path.join(ROOT, "operator/queue.css"), "utf8");
const stylesCss = fs.readFileSync(path.join(ROOT, "operator/styles.css"), "utf8");
const messagesJs = fs.readFileSync(path.join(ROOT, "operator/messages.js"), "utf8");

function loadMessages() {
  const ctx = { globalThis: {} };
  vm.runInNewContext(messagesJs, ctx);
  return ctx.globalThis.HolidayRushMessages;
}

test("queue controls preserve touch targets, keyboard focus and reduced motion", () => {
  assert.match(queueHtml, /<body class="rushproof">/);
  assert.match(stylesCss, /\.rushproof\s+\.topbar\s+\.btn-secondary:focus-visible/);
  assert.match(queueCss, /\.btn\s*\{[^}]*min-height:\s*44px;/);
  assert.match(queueCss, /\.btn-sm\s*\{[^}]*min-height:\s*44px;/);
  assert.match(queueCss, /\.operator-language select\s*\{[^}]*min-height:\s*44px;/);
  assert.match(queueCss, /\.form-field input,\s*\.form-field select\s*\{[^}]*min-height:\s*44px;/);
  assert.match(queueCss, /\.queue-order-link\s*\{[^}]*min-height:\s*44px;/);
  assert.match(queueCss, /\.queue-order-link\s*\{[^}]*min-inline-size:\s*9rem;/);
  assert.match(queueCss, /#queue-table-wrap:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--accent\);/);
  assert.match(queueCss, /\.skip-link:focus-visible\s*\{[^}]*outline-color:\s*#ffffff;/);
  assert.match(queueCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*transition:\s*none;/);
  assert.match(queueHtml, /<\/table>\s*<\/div>\s*<button id="btn-show-more-queue" type="button"[^>]*\bhidden\b[^>]*\bdata-i18n\b/);
  assert.match(queueCss, /\.queue-more\[hidden\]\s*\{[^}]*display:\s*none;/);
});

test("all 4 languages (en, pt-BR, es, zh-Hans) cover queue navigation, filters, and row actions", () => {
  const messages = loadMessages();
  const keys = [
    "Skip to blocked order queue",
    "Blocked Basket Order Queue",
    "Back to Triage",
    "Reload queue",
    "Language",
    "Find a Blocked Order",
    "Order ID (full or partial)",
    "Search by order ID...",
    "Blocking cause",
    "All causes",
    "Structural shortage",
    "Allocation competition",
    "Clear filters",
    "Blocked orders",
    "Ordered by ship date, then order ID",
    "Order results table",
    "Order ID",
    "Due",
    "Cause",
    "Short items",
    "Inbound supply",
    "Suppliers",
    "Showing {visible} of {total}",
    "Show more orders",
    "Could not load orders. Try again.",
    "Open order {order} in triage",
    "Check suppliers for order {order}",
  ];

  for (const key of keys) {
    assert.ok(Object.hasOwn(messages, key), `Missing i18n key: ${key}`);
    const entry = messages[key];
    assert.equal(Array.isArray(entry) && entry.length === 3, true);
    for (const translated of entry) {
      assert.equal(typeof translated === "string" && translated.trim().length > 0, true);
    }
  }
});
