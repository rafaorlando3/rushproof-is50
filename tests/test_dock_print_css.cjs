/* Offline CSS contract tests for single-page dock handoff printing in operator/arrival-example.css. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const cssPath = path.join(__dirname, "../operator/arrival-example.css");
const rawCss = fs.readFileSync(cssPath, "utf-8");
const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");

function extractAtBlock(source, headerRegex) {
  const match = headerRegex.exec(source);
  if (!match) return null;
  let depth = 0;
  let start = -1;
  for (let i = match.index; i < source.length; i += 1) {
    if (source[i] === "{") {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          full: source.slice(match.index, i + 1),
          body: source.slice(start, i),
          start: match.index,
          end: i + 1,
        };
      }
    }
  }
  throw new Error("Unbalanced braces in at-rule");
}

function parseRules(source) {
  const rules = [];
  const re = /([^{}@]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const selector = m[1].replace(/\s+/g, " ").trim();
    const body = m[2].replace(/\s+/g, " ").trim();
    if (selector) rules.push({ selector, body });
  }
  return rules;
}

test("arrival-example.css has balanced braces and no global @page or animation/transition", () => {
  let depth = 0;
  for (const ch of css) {
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    assert.ok(depth >= 0, "unexpected closing brace");
  }
  assert.equal(depth, 0, "unclosed brace");
  assert.doesNotMatch(css, /@page\b/i, "must not declare global @page");
  assert.doesNotMatch(css, /\b(transition|animation)\s*:/i, "must not use transitions or animations");
});

test("secondary action button #dock-print inside .dock-choice-details meets theme, focus, 320px and zoom rules", () => {
  const printBlock = extractAtBlock(css, /@media\s+print\b/);
  assert.ok(printBlock, "@media print block must exist");
  const screenCss = css.slice(0, printBlock.start) + css.slice(printBlock.end);
  const rules = parseRules(screenCss);

  const btnRule = rules.find((r) => r.selector === "#arrival-example .dock-choice-details #dock-print");
  assert.ok(btnRule, "base rule for #arrival-example .dock-choice-details #dock-print must exist");
  assert.match(btnRule.body, /min-height:\s*44px/);
  assert.match(btnRule.body, /max-width:\s*100%/);
  assert.match(btnRule.body, /overflow-wrap:\s*anywhere/);
  assert.match(btnRule.body, /background:\s*var\(--surface\)/);
  assert.match(btnRule.body, /color:\s*var\(--text\)/);
  assert.match(btnRule.body, /border:\s*1px solid var\(--border\)/);

  const focusRule = rules.find((r) => r.selector === "#arrival-example .dock-choice-details #dock-print:focus-visible");
  assert.ok(focusRule, ":focus-visible rule for #dock-print must exist");
  assert.match(focusRule.body, /outline:\s*3px solid var\(--accent\)/);
  assert.match(focusRule.body, /outline-offset:\s*2px/);

  // Narrow container (320px / high zoom) full-width button support
  const narrowMatch = screenCss.match(/@container\s*\(max-width:\s*22rem\)\s*\{[\s\S]*?#dock-print[\s\S]*?\}/);
  assert.ok(narrowMatch, "narrow @container rule for #dock-print must exist");
  assert.match(narrowMatch[0], /width:\s*100%/);
});

test("#dock-print-sheet is strictly invisible outside @media print", () => {
  const printBlock = extractAtBlock(css, /@media\s+print\b/);
  assert.ok(printBlock);
  const screenCss = css.slice(0, printBlock.start) + css.slice(printBlock.end);
  const screenRules = parseRules(screenCss).filter((r) => r.selector.includes("#dock-print-sheet"));
  assert.equal(screenRules.length, 1, "only one screen rule should target #dock-print-sheet");
  assert.equal(screenRules[0].selector, "#dock-print-sheet");
  assert.match(screenRules[0].body, /display:\s*none\b/);
});

test("@media print activates exclusively under body.rp-dock-printing and preserves normal Ctrl+P", () => {
  const printBlock = extractAtBlock(css, /@media\s+print\b/);
  assert.ok(printBlock);
  const rules = parseRules(printBlock.body);
  assert.ok(rules.length >= 10, "expected full scoped print rules");

  // Every selector inside @media print must be gated by body.rp-dock-printing
  for (const rule of rules) {
    const selectors = rule.selector.split(",").map((s) => s.trim());
    for (const sel of selectors) {
      assert.match(
        sel,
        /body\.rp-dock-printing\b/,
        `print selector "${sel}" must be gated by body.rp-dock-printing so normal Ctrl+P is untouched`
      );
    }
    // No colored background fills in print
    const bgMatches = rule.body.match(/background(?:-color)?\s*:\s*([^;]+)/gi) || [];
    for (const bg of bgMatches) {
      assert.match(bg, /transparent\b/i, `print background must be transparent, got: ${bg}`);
    }
  }

  // Hides siblings of #dock-print-sheet
  const hideSiblings = rules.find((r) => r.selector === "body.rp-dock-printing > :not(#dock-print-sheet)");
  assert.ok(hideSiblings, "must hide direct siblings of #dock-print-sheet");
  assert.match(hideSiblings.body, /display:\s*none\s*!important/);

  // Resets body position, height, overflow
  const bodyReset = rules.find((r) => r.selector.includes("body.rp-dock-printing") && !r.selector.includes("> #dock-print-sheet") && !r.selector.includes(":not("));
  assert.ok(bodyReset, "must reset body.rp-dock-printing");
  for (const prop of [/position:\s*static/, /height:\s*auto/, /overflow:\s*visible/, /background:\s*transparent/, /color:\s*#000\b/]) {
    assert.match(bodyReset.body, prop);
  }

  // Sheet itself: visible, no clipping, readable font, black on paper
  const sheetRule = rules.find((r) => r.selector === "body.rp-dock-printing > #dock-print-sheet");
  assert.ok(sheetRule, "must style body.rp-dock-printing > #dock-print-sheet");
  for (const prop of [
    /display:\s*block\s*!important/,
    /position:\s*static/,
    /height:\s*auto/,
    /overflow:\s*visible/,
    /background:\s*transparent/,
    /color:\s*#000\b/,
    /font-size:\s*10\.5pt/,
    /overflow-wrap:\s*anywhere/,
  ]) {
    assert.match(sheetRule.body, prop);
  }

  // Contract elements styled for single-page readability
  const requiredSelectors = [
    "body.rp-dock-printing > #dock-print-sheet *",
    "body.rp-dock-printing > #dock-print-sheet h1",
    "body.rp-dock-printing > #dock-print-sheet h2",
    "body.rp-dock-printing > #dock-print-sheet p",
    "body.rp-dock-printing > #dock-print-sheet section",
    "body.rp-dock-printing > #dock-print-sheet .dock-print-notice",
    "body.rp-dock-printing > #dock-print-sheet .dock-print-result",
    "body.rp-dock-printing > #dock-print-sheet footer",
    "body.rp-dock-printing > #dock-print-sheet .dock-print-source",
  ];
  for (const reqSel of requiredSelectors) {
    assert.ok(
      rules.some((r) => r.selector === reqSel),
      `missing contract print selector: ${reqSel}`
    );
  }
});
