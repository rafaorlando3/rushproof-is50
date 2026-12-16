/* Offline Node contract tests for T4/T8 paired-plan reachability in judge-demo/index.html. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const indexPath = path.join(__dirname, "../judge-demo/index.html");
const html = fs.readFileSync(indexPath, "utf-8");

function extractPairedPlanBlock(src) {
  const match = src.match(/<details\b[^>]*id="paired-plan"[\s\S]*?<\/details>\s*(?=<p><a id="native-proof-link")/);
  assert.ok(match, "Could not locate #paired-plan block in judge-demo/index.html");
  return match[0];
}

test("T4/T8 reach: DOM order places #paired-target + #paired-check-exceptions after the validity and swapped IDs and before #paired-outcome", () => {
  const block = extractPairedPlanBlock(html);
  const bodyMatch = block.match(/<div\b[^>]*class="paired-plan-body"[^>]*>([\s\S]*)<\/div>\s*<\/details>/);
  assert.ok(bodyMatch, "Could not locate .paired-plan-body");
  const body = bodyMatch[1];

  const orderedTokens = [
    'id="paired-download"',
    'id="paired-condition"',
    'class="paired-changes"',
    'id="paired-restored"',
    'id="paired-replaced"',
    'id="paired-target"',
    'id="paired-check-exceptions"',
    'id="paired-outcome"',
    'id="shipment-stress"',
  ];

  let prevIdx = -1;
  for (const token of orderedTokens) {
    const idx = body.indexOf(token);
    assert.ok(idx >= 0, `Missing required token ${token} in .paired-plan-body`);
    assert.ok(idx > prevIdx, `Expected ${token} after previous element in .paired-plan-body (idx=${idx}, prev=${prevIdx})`);
    prevIdx = idx;
  }

  // #paired-target and #paired-check-exceptions must remain adjacent as one block
  assert.match(
    body,
    /<p\b[^>]*id="paired-target"[^>]*><\/p>\s*<button\b[^>]*id="paired-check-exceptions"[^>]*>/,
    "#paired-target and #paired-check-exceptions must stay adjacent"
  );
});

test("T4/T8 reach: hides until validated and preserves links, IDs, native controls, and zero inline styles", () => {
  const block = extractPairedPlanBlock(html);

  // Hidden until validated
  assert.match(block, /<details\b[^>]*id="paired-plan"[^>]*\shidden\b/);
  assert.match(block, /<button\b[^>]*id="paired-check-exceptions"[^>]*\shidden\b/);
  assert.match(block, /<details\b[^>]*id="shipment-stress"[^>]*\shidden\b/);

  // Links, ARIA, and native button semantics preserved
  assert.match(block, /<summary\b[^>]*id="paired-heading"[^>]*aria-describedby="sim-notice"/);
  assert.match(block, /<span\b[^>]*id="paired-title"[^>]*><\/span>/);
  assert.match(block, /<span\b[^>]*id="paired-preview"[^>]*class="paired-preview"[^>]*><\/span>/);
  assert.match(
    block,
    /<a\b[^>]*id="paired-download"[^>]*aria-describedby="paired-condition"[^>]*href="\.\/receipts\/paired-promises\.json"[^>]*download="rushproof-paired-promises\.json"/
  );
  assert.match(
    block,
    /<button\b[^>]*id="paired-check-exceptions"[^>]*type="button"[^>]*class="btn btn-secondary"[^>]*\shidden\b/
  );
  assert.match(block, /<dt\b[^>]*id="paired-restored-label"[^>]*><\/dt><dd\b[^>]*id="paired-restored"[^>]*><\/dd>/);
  assert.match(block, /<dt\b[^>]*id="paired-replaced-label"[^>]*><\/dt><dd\b[^>]*id="paired-replaced"[^>]*><\/dd>/);

  // No inline styles or new hardcoded copy inside #paired-plan
  assert.doesNotMatch(block, /\sstyle=/i, "No inline CSS or artificial visual reordering allowed");
  const stripped = block.replace(/<[^>]+>/g, "").trim();
  assert.equal(stripped, "", "No new hardcoded text allowed inside #paired-plan");
});
