// One motion language across the judge demo and the operator (Rafael 17/12: reuse the best animations, nothing off
// standard). Two curves: entrance cubic-bezier(.2, .7, .2, 1) and pop cubic-bezier(.3, 1.4, .5, 1). The only other
// curve is the looping belt of the review scene. Every stylesheet that animates also honours reduced motion.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const ALLOWED = new Set(["cubic-bezier(.2, .7, .2, 1)", "cubic-bezier(.3, 1.4, .5, 1)"]);
const SCENES = { "review.css": new Set(["cubic-bezier(0.45, 0.05, 0.35, 1)"]) };
const files = ["judge-demo", "operator"].flatMap((d) =>
  fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".css")).map((f) => path.join(d, f)));
assert.ok(files.length > 10);
const report = [];
for (const file of files) {
  const css = fs.readFileSync(path.join(root, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const name = path.basename(file);
  for (const curve of css.match(/cubic-bezier\([^)]*\)/g) || []) {
    assert.ok(ALLOWED.has(curve) || SCENES[name]?.has(curve), `${file}: curve ${curve} is off standard`);
  }
  const moves = /@keyframes|(^|[;{\s])animation(-name)?\s*:|(^|[;{\s])transition\s*:/m.test(css);
  if (moves) {
    assert.match(css, /prefers-reduced-motion/, `${file}: animates without a reduced-motion rule`);
    report.push(name);
  }
}
console.log(`motion standard ok: ${files.length} stylesheets, ${report.length} animate, all with reduced motion`);
