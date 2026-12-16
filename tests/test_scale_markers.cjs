"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const briefCss = fs.readFileSync(path.join(root, "operator/brief.css"), "utf8");
const recoveryCss = fs.readFileSync(path.join(root, "operator/recovery.css"), "utf8");
const summarySrc = fs.readFileSync(path.join(root, "operator/triage-summary.js"), "utf8");
const messagesSrc = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");

function loadRenderCompare(lang = "en") {
  const msgSandbox = { globalThis: {} };
  vm.runInNewContext(messagesSrc, msgSandbox);
  const dict = msgSandbox.globalThis.HolidayRushMessages;
  const idx = { en: -1, "pt-BR": 0, es: 1, "zh-Hans": 2 }[lang];
  const translator = () => ({
    text(source) {
      if (lang === "en") return source;
      return dict[source]?.[idx] || source;
    },
  });

  function makeNode(tag) {
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      findAll(pred, out = []) {
        if (pred(this)) out.push(this);
        for (const c of this.children) if (c && typeof c === "object") c.findAll(pred, out);
        return out;
      },
    };
  }

  const start = summarySrc.indexOf("  function renderCompare(figure, totals, riskDelta) {");
  const end = summarySrc.indexOf("\n  function mountRecoveryBrief()", start);
  assert.ok(start > 0 && end > start, "renderCompare must exist in triage-summary.js");
  const fnBody = summarySrc.slice(start, end);

  const ctx = {
    page: { createElement: (tag) => makeNode(tag) },
    translator,
    element(tag, className, label) {
      const n = makeNode(tag);
      if (className) n.className = className;
      if (label) n.textContent = translator().text(label);
      return n;
    },
  };
  vm.runInNewContext(`${fnBody}\nthis.renderCompare = renderCompare;`, ctx);
  return { renderCompare: ctx.renderCompare, makeNode };
}

test("IS50-ESCALA-1526: truncated axis (126 vs 131) renders axis-break, distinct marker classes, numeric short values, delta, and explicit scale caption", () => {
  for (const [lang, expectedUnit] of [
    ["en", /Scale starts at 120 orders\./],
    ["pt-BR", /Escala a partir de 120 pedidos\./],
    ["es", /Escala desde 120 pedidos\./],
    ["zh-Hans", /刻度从 120 个订单开始。/],
  ]) {
    const { renderCompare, makeNode } = loadRenderCompare(lang);
    const fig = makeNode("figure");
    renderCompare(fig, { fefo: 126, plan: 131, gain: 5 }, "-80");
    assert.equal(fig.hidden, false);

    const grid = fig.findAll((n) => n.className === "rp-cmp")[0];
    assert.ok(grid);
    assert.equal(grid.dataset.scaleOrigin, "offset");
    assert.equal(grid.getAttribute("aria-hidden"), "true");

    const names = fig.findAll((n) => n.className === "rp-cmp-name");
    assert.equal(names[0].children.join(""), "FEFO");
    const [first, breakPoint, last] = names[1].children;
    assert.equal(breakPoint.tagName, "WBR", "wrap at the word boundary in narrow layouts");
    assert.equal(first + last, "RushProof");
    assert.equal(first, "Rush");

    const breaks = fig.findAll((n) => n.className === "rp-cmp-break");
    assert.equal(breaks.length, 2, "both truncated tracks carry .rp-cmp-break");

    const longs = fig.findAll((n) => n.className === "rp-cmp-long").map((n) => n.textContent);
    const shorts = fig.findAll((n) => n.className === "rp-cmp-short");
    assert.equal(longs.length, 2);
    assert.deepEqual(shorts.map((n) => n.textContent), ["126", "131"]);
    assert.ok(shorts.every((n) => n.getAttribute("aria-hidden") === "true"));

    const deltas = fig.findAll((n) => n.className === "rp-cmp-delta");
    assert.equal(deltas.length, 1);

    const caption = fig.findAll((n) => n.tagName === "FIGCAPTION")[0];
    assert.match(caption.className, /\brp-scale-offset\b/);
    assert.match(caption.textContent, expectedUnit, lang);
  }
});

test("IS50-ESCALA-1526: tie case (144 vs 144) keeps equal positions on offset scale and omits delta bracket", () => {
  const { renderCompare, makeNode } = loadRenderCompare("en");
  const fig = makeNode("figure");
  renderCompare(fig, { fefo: 144, plan: 144, gain: 0 }, "0");

  const grid = fig.findAll((n) => n.className === "rp-cmp")[0];
  assert.equal(grid.dataset.scaleOrigin, "offset");
  const bars = fig.findAll((n) => n.className.includes("rp-cmp-bar-"));
  assert.equal(bars.length, 2);
  assert.equal(bars[0].style.width, bars[1].style.width, "tied values must align at identical axis position");
  assert.equal(fig.findAll((n) => n.className === "rp-cmp-delta").length, 0, "tie omits delta bracket");
  assert.deepEqual(fig.findAll((n) => n.className === "rp-cmp-short").map((n) => n.textContent), ["144", "144"]);
});

test("IS50-ESCALA-1526: true zero-origin scale (low === 0) omits .rp-cmp-break and preserves filled bars for both gain and tie", () => {
  for (const totals of [{ fefo: 3, plan: 5, gain: 2 }, { fefo: 4, plan: 4, gain: 0 }]) {
    const { renderCompare, makeNode } = loadRenderCompare("en");
    const fig = makeNode("figure");
    renderCompare(fig, totals, "0");

    const grid = fig.findAll((n) => n.className === "rp-cmp")[0];
    assert.equal(grid.dataset.scaleOrigin, "zero");
    assert.equal(fig.findAll((n) => n.className === "rp-cmp-break").length, 0, "zero-origin must NOT emit .rp-cmp-break");

    const caption = fig.findAll((n) => n.tagName === "FIGCAPTION")[0];
    assert.doesNotMatch(caption.className, /\brp-scale-offset\b/);
    assert.equal(caption.textContent, "Completed orders.");
    assert.equal(fig.findAll((n) => n.className === "rp-cmp-delta").length, totals.gain === 0 ? 0 : 1);
  }
});

test("IS50-ESCALA-1526: brief.css uses circle/square markers only on truncated axes and recovery.css compacts narrow 320px/200% values without shrinking type", () => {
  // Truncated-axis markers in brief.css
  assert.match(briefCss, /\.rp-cmp:has\(\.rp-cmp-break\)\s+\.rp-cmp-bar::after\s*\{[^}]*border-radius:\s*50%/s);
  assert.match(briefCss, /\.rp-cmp:has\(\.rp-cmp-break\)\s+\.rp-cmp-bar-plan::after\s*\{[^}]*border-radius:\s*3px/s);
  assert.match(briefCss, /@media\s*\(forced-colors:\s*active\)[\s\S]*\.rp-cmp:has\(\.rp-cmp-break\)\s+\.rp-cmp-bar::after/);
  // True zero-origin filled bars remain intact
  assert.match(briefCss, /\.rp-cmp-bar-fefo\s*\{\s*background:\s*var\(--rp-ink-soft/);
  assert.match(briefCss, /\.rp-cmp-bar-plan\s*\{\s*background:\s*var\(--rp-accent/);

  // Compact narrow layout in recovery.css without font-size reduction
  const narrowBlock = recoveryCss.match(/@container\s*\(max-width:\s*13rem\)\s*\{\s*#recovery-compare\s+\.rp-cmp:has\(\.rp-cmp-short\)[\s\S]*?\n\}/);
  assert.ok(narrowBlock, "narrow @container (max-width: 13rem) compact grid rule must exist in recovery.css");
  assert.match(narrowBlock[0], /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+max-content/);
  assert.match(narrowBlock[0], /\.rp-cmp-long\s*\{\s*display:\s*none;\s*\}/);
  assert.match(narrowBlock[0], /\.rp-cmp-short\s*\{\s*display:\s*inline;\s*\}/);
  assert.doesNotMatch(narrowBlock[0], /font-size|transform:\s*scale/i, "must never shrink font size");
});
