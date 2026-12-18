// Recovery: the origin the scenario catalog writes must read as itself, never "Unknown scenario origin"
// (coherence audit 17/12: every scenario showed it, because the catalog writes sentences and the page expected codes).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
const src = fs.readFileSync(path.join(root, "operator/recovery.js"), "utf8");
const start = src.indexOf("  const ORIGIN_SENTENCES"), end = src.indexOf("  function humanProposalKind");
assert.ok(start > 0 && end > start);
const api = vm.runInNewContext(src.slice(start, end) + "\n({ scenarioOriginLabel, isHypotheticalOrigin })");
const catalog = fs.readFileSync(path.join(root, "scripts/build_recovery_scenarios.py"), "utf8");
const origins = [...catalog.matchAll(/"(SCO inventory snapshot[^"]*)"/g)].map((m) => m[1]);
assert.equal(origins.length, 2);
for (const origin of origins) assert.equal(api.scenarioOriginLabel(origin), origin);
assert.equal(api.isHypotheticalOrigin(origins[0]), true);
assert.equal(api.isHypotheticalOrigin(origins[1]), false);
assert.equal(api.scenarioOriginLabel("hypothetical_receipt"), "Hypothetical receipt");
assert.equal(api.scenarioOriginLabel(undefined), "Unknown scenario origin");
const messages = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");
for (const origin of origins) assert.ok(messages.includes(JSON.stringify(origin) + ":"), `${origin} is translated`);
console.log("recovery origin labels ok");
