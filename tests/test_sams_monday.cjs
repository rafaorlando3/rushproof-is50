// Sam's Monday (judge-demo/sams-monday.js): four languages stay in step, the data file carries every field the
// screen reads, the operator copy is identical, and both pages mount it. Browser flow: tests/e2e_sams_monday.py.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const source = read("judge-demo/sams-monday.js");
const sandbox = { window: {}, document: { getElementById: () => null, documentElement: {} } };
vm.runInNewContext(source, sandbox);
const COPY = sandbox.window.RushProofSamCopy;
assert.ok(COPY, "COPY is exposed for tests");

function shape(obj, prefix = "") {
  return Object.keys(obj).sort().flatMap((k) => (typeof obj[k] === "object" ? shape(obj[k], prefix + k + ".") : [prefix + k]));
}
function placeholders(obj, prefix = "") {
  return Object.keys(obj).sort().flatMap((k) => typeof obj[k] === "object" ? placeholders(obj[k], prefix + k + ".")
    : [prefix + k + ":" + (obj[k].match(/\{\w+\}/g) || []).sort().join(",")]);
}
assert.deepEqual(Object.keys(COPY).sort(), ["en", "es", "pt-BR", "zh-Hans"]);
for (const loc of Object.keys(COPY)) {
  assert.deepEqual(shape(COPY[loc]), shape(COPY.en), `${loc} has the same keys as en`);
  assert.deepEqual(placeholders(COPY[loc]), placeholders(COPY.en), `${loc} keeps every placeholder`);
  assert.ok(!/\u2014/.test(JSON.stringify(COPY[loc])), `${loc} has no em dash`);
}

const data = JSON.parse(read("judge-demo/receipts/sam-monday.json"));
assert.equal(data.format, "rushproof_sam_monday_v1");
assert.equal(data.monday, "2026-12-14");
assert.deepEqual([data.call.on_time, data.call.delivered, data.call.all_on_time, data.call.all_delivered], [153, 267, 994, 1667]);
assert.deepEqual([data.pack.from.days_left, data.pack.to.days_left, data.pack.rule_days], [21, 31, 21]);
assert.deepEqual(data.decide.options.map((o) => o.orders), [131, 126]);
assert.equal(data.decide.waiting.length, 3);
assert.deepEqual(data.decide.recorded.map((r) => r.option), [1, 2], "both options were recorded in SCO");
for (const r of data.decide.recorded) {
  assert.equal(r.issue.status, "closed");
  assert.equal(r.issue.resolutionUser, "Sam");
  assert.ok(r.issue.resolutionNote.startsWith(`Option ${r.option}:`));
}
assert.equal(read("operator/sam-monday.json"), read("judge-demo/receipts/sam-monday.json"), "operator data is the same file");
assert.equal(read("operator/sams-monday.js"), source, "operator script is the same file");
assert.equal(read("operator/sams-monday.css"), read("judge-demo/sams-monday.css"), "operator style is the same file");

const judge = read("judge-demo/index.html"), operator = read("operator/monday.html");
assert.match(judge, /<section id="sams-monday"[^>]*><div id="rp-sam"[^>]*data-source="\.\/receipts\/sam-monday\.json"/);
assert.doesNotMatch(judge, /id="rp-sam"[^>]*data-live/, "the online demo never claims a live SCO");
assert.match(operator, /id="rp-sam"[^>]*data-live="true"/);
assert.ok(judge.indexOf('id="sams-monday"') < judge.indexOf('id="status-card"'), "Sam's Monday is the first thing in main");
assert.ok(!/style="/.test(source) && !/\.style\s*=/.test(source), "no inline style attributes under the CSP");
assert.ok(!/<script|javascript:|on[a-z]+="/i.test(source.replace(/scripts\/build_sam_monday\.py/, "")), "no inline script or handler");
console.log("sams-monday ok");

// Shelf and AI layer
assert.equal(data.pack.lots.length, 9, "the shelf shows every PART004 lot");
const ai = JSON.parse(read("judge-demo/receipts/sam-ai.json"));
assert.equal(ai.format, "rushproof_sam_ai_v1");
assert.equal(read("operator/sam-ai.json"), read("judge-demo/receipts/sam-ai.json"), "operator AI file is the same file");
for (const loc of ["en", "pt-BR", "es", "zh-Hans"]) {
  for (const key of ["decide", "call", "notice"]) {
    const x = ai.locales[loc][key];
    const found = (x.text.match(/\d[\d,.]*/g) || []).map((r) => Number(r.replace(/[.,]$/, "").replace(/,(?=\d{3}\b)/g, "")));
    assert.deepEqual(found, x.checks.map((c) => c.value), `${loc} ${key}: every number is checked`);
    assert.ok(!/\u2014/.test(x.text), `${loc} ${key}: no em dash`);
  }
  const src = ai.locales[loc].narration.src;
  if (src) for (const base of ["judge-demo", "operator"]) assert.ok(fs.existsSync(path.join(root, base, src)), `${loc} narration file exists in ${base}`);
}
console.log("sams-monday shelf and ai ok");

// Issue identity (Sol 17/12 20h17, uid.cjs): only the issue these facts open counts, even against a valid-looking uid.
{
  const start = source.indexOf("function expectedNote("), end = source.indexOf("function buildDecide()", start);
  assert.ok(start > 0 && end > start);
  const api = vm.runInNewContext(source.slice(start, end) + "\n({ judgeIssue, canonJson })");
  const crypto = require("node:crypto");
  const otherValid = "IS50-SHORTAGE-5c14d8c0675a2ffabe682c";  // the earlier run: valid format, another issue
  for (const opt of [1, 2]) {
    const run = JSON.parse(read(`tests/fixtures/sam/decided-${opt}.json`));
    const uid = "IS50-SHORTAGE-" + crypto.createHash("sha256").update(api.canonJson(run.facts)).digest("hex").slice(0, 22);
    assert.equal(uid, run.issue.uid, "the page derives the same uid as the server (canonical JSON)");
    const verdict = (change, expected = uid) => {
      const j = api.judgeIssue({ ...run.issue, ...change }, run.facts, expected);
      return j === null ? "open" : j.mismatch ? "rejected" : j.option === opt ? "accepted" : "other";
    };
    assert.equal(verdict({}), "accepted");
    for (const [name, change] of Object.entries({ otherUid: { uid: otherValid }, invalid: { uid: "SYNTHETIC-OTHER-ISSUE" },
      author: { resolutionUser: "Other" }, noAuthor: { resolutionUser: "" }, note: { resolutionNote: `Option ${opt}: unrelated` },
      opposite: { resolutionNote: `Option ${3 - opt}: unrelated` } })) {
      assert.equal(verdict(change), "rejected", `option ${opt}: ${name} is not this decision`);
    }
    assert.equal(verdict({}, null), "rejected", "no expected uid, no decision shown");
    assert.equal(verdict({ status: "open", resolutionUser: "", resolutionNote: "" }), "open", "this issue open: offer the decision");
    assert.equal(verdict({ status: "open", uid: otherValid, resolutionUser: "", resolutionNote: "" }), "rejected",
      "another issue open: no decision offered");
  }
  console.log("sams-monday issue identity ok");
}

// One card on its own page (data-only): Suppliers shows Call, Humidity shows Check, Lot check shows Pack.
for (const [page, only] of [["operator/suppliers.html", "call"], ["operator/humidity.html", "check"], ["operator/lot-docs.html", "pack"]]) {
  const html = read(page);
  assert.match(html, new RegExp(`id="rp-sam"[^>]*data-only="${only}"`), `${page} opens with the ${only} card`);
  assert.match(html, /\/sams-monday\.css/);
  assert.match(html, /<script src="\/sams-monday\.js"/);
}
console.log("sams-monday solo cards ok");
