"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "operator/recovery.html"), "utf8");
const css = fs.readFileSync(path.join(root, "operator/recovery.css"), "utf8");

test("recovery.html wraps Arrival and Expiry label names in span[data-i18n] with accessible civil <time> elements", () => {
  for (const [field, name] of [["arrival", "Arrival"], ["expiry", "Expiry"]]) {
    const labelRegex = new RegExp(
      `<label\\s+for="editable-receipt-${field}"([^>]*)>([\\s\\S]*?)<\\/label>`,
    );
    const match = html.match(labelRegex);
    assert.ok(match, `label for editable-receipt-${field} must exist`);
    const attrs = match[1];
    const inner = match[2];

    assert.doesNotMatch(attrs, /\bdata-i18n\b/, `label for ${field} must not carry data-i18n on the container`);
    assert.match(attrs, /\bclass="editable-receipt-date-label"(?=[\s>]|$)/);

    const expectedInner = new RegExp(
      `^<span\\s+data-i18n>${name}<\\/span>\\s+<time\\s+id="editable-receipt-${field}-civil"[^>]*><\\/time>$`,
    );
    assert.match(inner, expectedInner, `${field} label must contain <span data-i18n>${name}</span>, an accessible space, and <time id="editable-receipt-${field}-civil">`);

    const timeTag = inner.match(/<time[^>]*>/)[0];
    assert.doesNotMatch(timeTag, /\bdata-i18n\b/, `<time> for ${field} must not carry data-i18n`);
    assert.doesNotMatch(timeTag, /\baria-hidden=/i, `<time> for ${field} must remain exposed to screen readers`);
    assert.doesNotMatch(timeTag, /\btabindex=/i, `<time> for ${field} must not add a tabstop`);
    assert.match(timeTag, /\bclass="editable-receipt-civil"(?=[\s>])/);
  }

  // Quantity label and native date inputs remain untouched.
  assert.match(html, /<label\s+for="editable-receipt-quantity"\s+data-i18n>Quantity<\/label>/);
  assert.match(html, /<input\s+id="editable-receipt-arrival"\s+name="arrival"\s+type="date"\s+required\s*\/>/);
  assert.match(html, /<input\s+id="editable-receipt-expiry"\s+name="expiry"\s+type="date"\s+required\s*\/>/);
});

test("recovery.css styles civil date labels for inline wrap, 320px/200% zoom, contrast, and empty collapse", () => {
  const labelBlock = css.match(/\.editable-receipt-date-label\s*\{([^}]*)\}/);
  assert.ok(labelBlock, ".editable-receipt-date-label rule must exist");
  assert.match(labelBlock[1], /display:\s*flex/);
  assert.match(labelBlock[1], /flex-wrap:\s*wrap/);
  assert.match(labelBlock[1], /min-width:\s*0/);

  const civilBlock = css.match(/\.editable-receipt-civil\s*\{([^}]*)\}/);
  assert.ok(civilBlock, ".editable-receipt-civil rule must exist");
  assert.match(civilBlock[1], /color:\s*var\(--text\)/);
  assert.match(civilBlock[1], /overflow-wrap:\s*anywhere/);
  assert.match(civilBlock[1], /max-width:\s*100%/);
  assert.doesNotMatch(civilBlock[1], /overflow:\s*hidden|text-overflow:\s*ellipsis|white-space:\s*nowrap/i, "civil date must never clip");

  assert.match(css, /\.editable-receipt-civil:empty\s*\{\s*display:\s*none;\s*\}/s);
});
