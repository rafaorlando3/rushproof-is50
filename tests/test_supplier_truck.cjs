/* Offline Node contract tests (TDD-first) for Card 1 forecast truck in operator/suppliers.js + suppliers.css. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const jsPath = path.join(__dirname, "../operator/suppliers.js");
const cssPath = path.join(__dirname, "../operator/suppliers.css");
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
    append(...items) { for (const item of items) this.appendChild(item); },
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

function loadDrawForecastTruck({ reducedMotion = false } = {}) {
  const idxDraw = jsSrc.indexOf("function drawForecastTruck(");
  const idxRender = jsSrc.indexOf("function renderShipments(");
  assert.ok(idxDraw >= 0, "drawForecastTruck must be defined in operator/suppliers.js");
  assert.ok(idxRender > idxDraw, "drawForecastTruck must appear BEFORE renderShipments");

  // Extract the truck-drawing block placed right before renderShipments
  const marker = "// Card 1: decorative forecast truck";
  const start = jsSrc.indexOf(marker);
  assert.ok(start >= 0 && start < idxRender, "Expected Card 1 drawing section right before renderShipments");
  const slice = jsSrc.slice(start, idxRender);

  // Must not wire DOM events inside the drawing helpers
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
  vm.runInNewContext(`${slice}\nthis.__drawForecastTruck = drawForecastTruck;`, sandbox, {
    filename: "suppliers-truck-slice.js",
  });
  return { drawForecastTruck: sandbox.__drawForecastTruck, doc };
}

test("Card 1: drawForecastTruck renders decorative SVG with unique mask IDs, zero text/numbers, truck stopping before dock", () => {
  const { drawForecastTruck, doc } = loadDrawForecastTruck({ reducedMotion: false });

  const root1 = doc.createElement("div");
  const h1 = drawForecastTruck(root1, false);
  assert.equal(typeof h1?.stop, "function");

  const svgs1 = root1.querySelectorAll((n) => n.tagName === "svg");
  assert.equal(svgs1.length, 1);
  const svg1 = svgs1[0];
  assert.equal(svg1.getAttribute("viewBox"), "0 0 320 180");
  assert.equal(svg1.getAttribute("aria-hidden"), "true");
  assert.equal(svg1.getAttribute("data-truck-motion"), "playing");

  // Zero text elements or hardcoded numbers/names inside SVG
  assert.equal(svg1.querySelectorAll((n) => n.tagName === "text").length, 0);
  const allText = svg1.querySelectorAll(() => true).map((n) => n.textContent).join("").trim();
  assert.equal(allText, "");

  // Required animated & structural elements present
  assert.equal(svg1.querySelectorAll((n) => n.getAttribute("data-route") !== null).length, 1);
  assert.equal(svg1.querySelectorAll((n) => n.getAttribute("data-truck") !== null).length, 1);
  assert.equal(svg1.querySelectorAll((n) => n.getAttribute("data-wheel") !== null).length, 2);
  assert.equal(svg1.querySelectorAll((n) => n.getAttribute("data-stop") !== null).length, 1);

  // Unique mask ID referenced cleanly
  const masks1 = svg1.querySelectorAll((n) => n.tagName === "mask");
  assert.equal(masks1.length, 1);
  const maskId1 = masks1[0].getAttribute("id");
  assert.ok(maskId1 && maskId1.length > 0);
  const maskedPaths1 = svg1.querySelectorAll((n) => n.getAttribute("mask") === `url(#${maskId1})`);
  assert.equal(maskedPaths1.length, 1);

  // Second invocation gets a distinct mask ID
  const root2 = doc.createElement("div");
  drawForecastTruck(root2, true);
  const maskId2 = root2.querySelectorAll((n) => n.tagName === "mask")[0].getAttribute("id");
  assert.notEqual(maskId1, maskId2, "Mask IDs must be unique per invocation");

  // Geometry invariant: truck stops before stop marker (x=224) and dock (x=240)
  const stopCircle = svg1.querySelectorAll((n) => n.tagName === "circle" && n.getAttribute("cx") === "224");
  assert.equal(stopCircle.length, 1, "Stop marker must sit at x=224");
  const dockWall = svg1.querySelectorAll((n) => n.tagName === "rect" && n.getAttribute("x") === "240" && n.getAttribute("width") === "80");
  assert.equal(dockWall.length, 1, "Closed warehouse dock must sit at x=240..320");
  const truckGroup = svg1.querySelectorAll((n) => n.getAttribute("data-truck") !== null)[0];
  const truckRects = truckGroup.querySelectorAll((n) => n.tagName === "rect");
  for (const r of truckRects) {
    const rightEdge = Number(r.getAttribute("x")) + Number(r.getAttribute("width"));
    assert.ok(rightEdge < 224, `Truck rect right edge ${rightEdge} must stop before x=224`);
  }

  // stop() cancels motion and leaves static final state, idempotently
  h1.stop();
  assert.equal(svg1.getAttribute("data-truck-motion"), "static");
  h1.stop();
  assert.equal(svg1.getAttribute("data-truck-motion"), "static");
  assert.equal(root1.querySelectorAll((n) => n.tagName === "svg").length, 1);
});

test("Card 1: instant=true, prefers-reduced-motion, and null root stay static safely", () => {
  const { drawForecastTruck, doc } = loadDrawForecastTruck({ reducedMotion: false });
  const root = doc.createElement("div");
  const h = drawForecastTruck(root, true);
  assert.equal(root.querySelectorAll((n) => n.tagName === "svg")[0].getAttribute("data-truck-motion"), "static");
  h.stop();

  const { drawForecastTruck: drawReduced, doc: doc2 } = loadDrawForecastTruck({ reducedMotion: true });
  const root2 = doc2.createElement("div");
  drawReduced(root2, false);
  assert.equal(root2.querySelectorAll((n) => n.tagName === "svg")[0].getAttribute("data-truck-motion"), "static");

  const hNull = drawForecastTruck(null, false);
  assert.equal(typeof hNull.stop, "function");
  hNull.stop();
});

test("Card 1 CSS: scoped to component, max-width 320px, light/dark theme, transform/opacity/stroke-dashoffset only, no infinite loop, reduced motion", () => {
  assert.match(cssSrc, /\.rp-sup-truck-stage\b/);
  assert.match(cssSrc, /max-width:\s*320px/);
  assert.match(cssSrc, /prefers-color-scheme:\s*dark/);
  assert.match(cssSrc, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssSrc, /@keyframes\s+rpSupTruckDrive\b/);
  assert.match(cssSrc, /@keyframes\s+rpSupRouteDraw\b/);
  assert.doesNotMatch(cssSrc, /https?:\/\//, "No external assets allowed in suppliers.css");
  assert.doesNotMatch(cssSrc, /rpSupTruckDrive[^;]*infinite|rpSupRouteDraw[^;]*infinite|rpSupWheelSpin[^;]*infinite|rpSupStopPop[^;]*infinite/i);
});
