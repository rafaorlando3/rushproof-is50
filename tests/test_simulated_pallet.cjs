/* Offline Node contract tests (TDD-first) for Card 2 simulated pallet in operator/editable-receipt.js + recovery.css. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const jsPath = path.join(__dirname, "../operator/editable-receipt.js");
const cssPath = path.join(__dirname, "../operator/recovery.css");
const jsSrc = fs.readFileSync(jsPath, "utf-8");
const cssSrc = fs.readFileSync(cssPath, "utf-8");

function makeNode(tag) {
  const attrs = new Map();
  const node = {
    nodeType: 1,
    tagName: tag.toLowerCase(),
    textContent: "",
    children: [],
    childNodes: [],
    parentNode: null,
    get firstChild() { return this.childNodes[0] || null; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    appendChild(child) {
      if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      return child;
    },
    removeChild(child) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) this.childNodes.splice(i, 1);
      const j = this.children.indexOf(child);
      if (j >= 0) this.children.splice(j, 1);
      child.parentNode = null;
      return child;
    },
    querySelectorAll(pred) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (pred(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return node;
}

function loadDrawSimulatedPallet({ reducedMotion = false } = {}) {
  const idxDraw = jsSrc.indexOf("function drawSimulatedPallet(");
  const idxReset = jsSrc.indexOf("function resetResult(");
  assert.ok(idxDraw >= 0, "drawSimulatedPallet must be defined in operator/editable-receipt.js");
  assert.ok(idxReset > idxDraw, "drawSimulatedPallet must appear BEFORE resetResult");

  const marker = "// Card 2: decorative simulated pallet";
  const start = jsSrc.indexOf(marker);
  assert.ok(start >= 0 && start < idxReset, "Expected Card 2 drawing section right before resetResult");
  const slice = jsSrc.slice(start, idxReset);

  assert.doesNotMatch(slice, /addEventListener\s*\(/, "Drawing helpers must not wire any event listeners");

  const doc = {
    createElement(tag) { return makeNode(tag); },
    createElementNS(_ns, tag) { return makeNode(tag); },
  };
  const sandbox = {
    document: doc,
    window: {
      matchMedia: (q) => ({
        matches: reducedMotion && String(q).includes("prefers-reduced-motion: reduce"),
      }),
      requestAnimationFrame: (cb) => { cb(); return 1; },
      cancelAnimationFrame: () => {},
    },
    Object,
    String,
    Number,
    Array,
  };
  vm.runInNewContext(`${slice}\nthis.__drawSimulatedPallet = drawSimulatedPallet;`, sandbox, {
    filename: "editable-receipt-pallet-slice.js",
  });
  return { drawSimulatedPallet: sandbox.__drawSimulatedPallet, doc };
}

test("Card 2: drawSimulatedPallet renders decorative dashed-pallet + forklift SVG into empty span with zero text/numbers and idempotent stop()", () => {
  const { drawSimulatedPallet, doc } = loadDrawSimulatedPallet({ reducedMotion: false });
  const root = doc.createElement("span");
  const handle = drawSimulatedPallet(root, false);
  assert.equal(typeof handle?.stop, "function");

  const svgs = root.querySelectorAll((n) => n.tagName === "svg");
  assert.equal(svgs.length, 1);
  const svg = svgs[0];
  assert.equal(svg.getAttribute("viewBox"), "0 0 320 180");
  assert.equal(svg.getAttribute("aria-hidden"), "true");
  assert.equal(svg.getAttribute("data-pallet-motion"), "playing");

  // Zero labels, zero numbers, zero <text> nodes inside SVG
  assert.equal(svg.querySelectorAll((n) => n.tagName === "text").length, 0);
  const allText = svg.querySelectorAll(() => true).map((n) => n.textContent).join("").trim();
  assert.equal(allText, "");

  // Simulated pallet MUST always carry dashed outline
  const palletGroups = svg.querySelectorAll((n) => n.getAttribute("data-pallet") !== null);
  assert.equal(palletGroups.length, 1);
  const dashedInPallet = palletGroups[0].querySelectorAll((n) => Boolean(n.getAttribute("stroke-dasharray")));
  assert.ok(dashedInPallet.length >= 2, "Simulated pallet must keep dashed outline and edges");

  // Forklift parts present
  assert.equal(svg.querySelectorAll((n) => n.getAttribute("data-carry") !== null).length, 1);
  assert.equal(svg.querySelectorAll((n) => n.getAttribute("data-fork") !== null).length, 1);
  assert.equal(svg.querySelectorAll((n) => n.getAttribute("data-wheel") !== null).length, 2);

  // The simulated shelf has no verified inventory.
  const realBox = svg.querySelectorAll(
    (n) => n.tagName === "rect" && n.getAttribute("x") === "246.75" && n.getAttribute("y") === "30.75" && !n.getAttribute("stroke-dasharray")
  );
  assert.equal(realBox.length, 0, "No solid real-stock box without physical evidence");

  // stop() is idempotent and leaves SVG in static final state
  handle.stop();
  assert.equal(svg.getAttribute("data-pallet-motion"), "static");
  handle.stop();
  assert.equal(svg.getAttribute("data-pallet-motion"), "static");
  assert.equal(root.querySelectorAll((n) => n.tagName === "svg").length, 1);
});

test("Card 2: instant=true, prefers-reduced-motion, and null root stay static safely", () => {
  const { drawSimulatedPallet, doc } = loadDrawSimulatedPallet({ reducedMotion: false });
  const root = doc.createElement("span");
  const h = drawSimulatedPallet(root, true);
  assert.equal(root.querySelectorAll((n) => n.tagName === "svg")[0].getAttribute("data-pallet-motion"), "static");
  h.stop();

  const { drawSimulatedPallet: drawReduced, doc: doc2 } = loadDrawSimulatedPallet({ reducedMotion: true });
  const root2 = doc2.createElement("span");
  drawReduced(root2, false);
  assert.equal(root2.querySelectorAll((n) => n.tagName === "svg")[0].getAttribute("data-pallet-motion"), "static");

  const hNull = drawSimulatedPallet(null, false);
  assert.equal(typeof hNull.stop, "function");
  hNull.stop();
});

test("Card 2 CSS: scoped, light/dark, 112x63..320x180, static final shelf pose, transform-only keyframes, no loop, reduced motion", () => {
  assert.match(cssSrc, /\.rp-sim-pallet-stage\b/);
  assert.match(cssSrc, /max-width:\s*320px/);
  assert.match(cssSrc, /prefers-color-scheme:\s*dark/);
  assert.match(cssSrc, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssSrc, /@keyframes\s+rpSimPalletMove\b/);
  assert.match(cssSrc, /@keyframes\s+rpSimCarryMove\b/);
  assert.match(cssSrc, /translate\(164px,\s*-48px\)/);
  assert.match(cssSrc, /translateX\(126px\)/);
  assert.doesNotMatch(cssSrc, /https?:\/\//, "No external assets allowed");
  assert.doesNotMatch(cssSrc, /rpSim(Pallet|Carry|Fork|Wheel)Move[^;]*infinite/i);
});

test("Card 2: both proofs and a matching hypothetical receipt are required", () => {
  const extract = (start, end) => jsSrc.slice(jsSrc.indexOf(start), jsSrc.indexOf(end));
  const eligible = vm.runInNewContext(
    extract("function canonicalDate(", "function suggestExpiry(") +
    extract("function palletEligible(", "let palletScene") + ";palletEligible"
  );
  const request = {order_id: "A", quantity: 2, arrival: "2026-12-11", expiry: "2027-01-18"};
  const source = {order_id: "A", sku: "BOX", snapshot_sha256: "a".repeat(64),
    as_of: "2026-12-11", ship_by: "2026-12-27", expiry_cutoff_exclusive: "2027-01-17",
    native_lead: {shipment_id: "S", purchase_order_id: "P", quantity: 2,
      shelf_life_verified: false, eta: "2026-12-11"}};
  const sim = {mode: "simulation", order_id: "A", snapshot_sha256: source.snapshot_sha256,
    status: "recoverable", after: {target_complete: true}, violations: [],
    proposal_kind: "confirmed_receipt", proposal: {kind: "confirmed_receipt",
      evidence_ref: "hypothetical:S:P:operator_receipt",
      lot: {id: "hypothetical:A:operator_receipt", sku: "BOX", quantity: 2,
        available_on: request.arrival, expires_on: request.expiry}}};
  assert.equal(eligible(sim, request, source, true), true);
  for (const change of [
    v => { v.verified = false; }, v => { v.sim.status = "blocked"; },
    v => { v.sim.mode = "live"; }, v => { v.sim.violations.push("stock"); },
    v => { v.req.quantity = v.sim.proposal.lot.quantity = 0; },
    v => { v.src.native_lead.quantity = 1; }, v => { v.sim.proposal.lot.sku = "Y"; },
    v => { v.req.expiry = v.sim.proposal.lot.expires_on = v.src.expiry_cutoff_exclusive; },
    v => { v.sim.snapshot_sha256 = "b".repeat(64); }, v => { v.src.native_lead = null; },
    v => { v.sim.proposal.evidence_ref = "physical"; },
  ]) {
    const v = structuredClone({sim, req: request, src: source, verified: true});
    change(v);
    assert.equal(eligible(v.sim, v.req, v.src, v.verified), false);
  }
});
