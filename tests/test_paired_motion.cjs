/* Offline Node contract tests for Card 6A V2 (disclosure after #paired-check-exceptions, conveyor SVG, ~2.9s motion). */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const root = path.join(__dirname, "../judge-demo");
const reviewSrc = fs.readFileSync(path.join(root, "review.js"), "utf-8");
const cssSrc = fs.readFileSync(path.join(root, "review.css"), "utf-8");
const caseRaw = fs.readFileSync(path.join(root, "case.json"));
const caseDataBase = JSON.parse(caseRaw.toString("utf-8"));
const pairedRaw = fs.readFileSync(path.join(root, "receipts/paired-promises.json"));
const pairedData = JSON.parse(pairedRaw.toString("utf-8"));

function makeElement(tag, doc, id = "") {
  const attrs = new Map();
  const listeners = new Map();
  const styleProps = new Map();
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    className: "",
    textContent: "",
    value: "",
    href: "",
    download: "",
    title: "",
    htmlFor: "",
    dateTime: "",
    type: "",
    hidden: false,
    open: false,
    tabIndex: 0,
    dataset: {},
    style: {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ""; },
    },
    children: [],
    childNodes: [],
    options: [],
    parentNode: null,
    ownerDocument: doc,
    get firstChild() { return this.childNodes[0] || null; },
    removeAttribute(k) { attrs.delete(k); },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "id") {
        this.id = String(v);
        doc._register(this);
      }
      if (k === "class") this.className = String(v);
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(v);
      }
    },
    getAttribute(k) {
      if (k === "href") return this.href || attrs.get(k) || "";
      if (k === "download") return this.download || attrs.get(k) || "";
      if (k === "class") return this.className || attrs.get(k) || "";
      return attrs.get(k) ?? null;
    },
    appendChild(child) {
      if (typeof child === "string") child = { nodeType: 3, textContent: child };
      if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) {
        this.children.push(child);
        if (child.id) doc._register(child);
      }
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      if (child.nodeType === 1) {
        const eIdx = ref ? this.children.indexOf(ref) : -1;
        if (eIdx >= 0) this.children.splice(eIdx, 0, child);
        else this.children.push(child);
        if (child.id) doc._register(child);
      }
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
    append(...items) {
      for (const item of items) this.appendChild(item);
    },
    replaceChildren(...items) {
      this.childNodes = [];
      this.children = [];
      for (const item of items) this.appendChild(item);
    },
    add(opt) {
      this.options.push(opt);
      this.appendChild(opt);
    },
    remove(idx) {
      this.options.splice(idx, 1);
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch(ev, payload = {}) {
      for (const fn of listeners.get(ev) || []) fn(payload);
    },
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => c.contains && c.contains(other));
    },
    closest() { return null; },
    focus() {},
    scrollIntoView() {},
    getBoundingClientRect() { return { top: 0, bottom: 100 }; },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const match = (n) => {
        if (sel.startsWith("#")) return n.id === sel.slice(1);
        if (sel.startsWith(".")) return (n.className || "").split(/\s+/).includes(sel.slice(1));
        const tagAttr = sel.match(/^([a-z]+)\[([^=\]]+)(?:="([^"]*)")?\]$/i);
        if (tagAttr) {
          if (n.tagName !== tagAttr[1].toUpperCase()) return false;
          const val = n.getAttribute(tagAttr[2]);
          return tagAttr[3] === undefined ? val !== null : val === tagAttr[3];
        }
        const attrMatch = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
          const val = n.getAttribute(attrMatch[1]);
          return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
        }
        return n.tagName === sel.toUpperCase();
      };
      const walk = (node) => {
        for (const c of node.children) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return el;
}

function collectText(node) {
  if (!node) return "";
  return [node.textContent || "", ...(node.children || []).map(collectText)].join(" ").replace(/\s+/g, " ").trim();
}

async function buildDom({ lang = "en", reducedMotion = false, pairedOverride = null, caseOverride = null } = {}) {
  const byId = new Map();
  const doc = {
    documentElement: { lang: "en" },
    title: "",
    _register(el) { if (el.id) byId.set(el.id, el); },
    getElementById(id) {
      if (!byId.has(id)) {
        const el = makeElement("div", doc, id);
        byId.set(id, el);
      }
      return byId.get(id);
    },
    createElement(tag) { return makeElement(tag, doc); },
    createElementNS(_ns, tag) { return makeElement(tag, doc); },
    createDocumentFragment() { return makeElement("fragment", doc); },
    querySelector(sel) {
      if (sel === ".paired-plan-body") return byId.get("paired-plan-body") || null;
      if (sel === ".paired-changes") return byId.get("paired-changes") || null;
      return null;
    },
  };

  // Exact paired-plan hierarchy from index.html including #paired-check-exceptions and #shipment-stress
  const pairedPlan = makeElement("details", doc, "paired-plan");
  pairedPlan.hidden = true;
  const pairedHeading = makeElement("summary", doc, "paired-heading");
  const pairedTitle = makeElement("span", doc, "paired-title");
  const pairedPreview = makeElement("span", doc, "paired-preview");
  pairedHeading.append(pairedTitle, pairedPreview);
  const pairedBody = makeElement("div", doc, "paired-plan-body");
  pairedBody.className = "paired-plan-body";
  const pairedDownload = makeElement("a", doc, "paired-download");
  const pairedCondition = makeElement("p", doc, "paired-condition");
  const pairedOutcome = makeElement("p", doc, "paired-outcome");
  const pairedChanges = makeElement("dl", doc, "paired-changes");
  pairedChanges.className = "paired-changes";
  const pairedRestoredLabel = makeElement("dt", doc, "paired-restored-label");
  const pairedRestored = makeElement("dd", doc, "paired-restored");
  const pairedReplacedLabel = makeElement("dt", doc, "paired-replaced-label");
  const pairedReplaced = makeElement("dd", doc, "paired-replaced");
  pairedChanges.append(pairedRestoredLabel, pairedRestored, pairedReplacedLabel, pairedReplaced);
  const pairedTarget = makeElement("p", doc, "paired-target");
  const pairedCheckExceptions = makeElement("button", doc, "paired-check-exceptions");
  const shipmentStress = makeElement("div", doc, "shipment-stress");
  pairedBody.append(
    pairedDownload, pairedCondition, pairedOutcome, pairedChanges,
    pairedTarget, pairedCheckExceptions, shipmentStress
  );
  pairedPlan.append(pairedHeading, pairedBody);

  for (const el of [
    pairedPlan, pairedHeading, pairedTitle, pairedPreview, pairedBody,
    pairedDownload, pairedCondition, pairedOutcome, pairedChanges,
    pairedRestoredLabel, pairedRestored, pairedReplacedLabel, pairedReplaced,
    pairedTarget, pairedCheckExceptions, shipmentStress,
  ]) {
    doc._register(el);
  }

  const langSelect = makeElement("select", doc, "lang-select");
  langSelect.value = lang;
  doc._register(langSelect);

  const policyTabs = makeElement("div", doc, "policy-tabs");
  doc._register(policyTabs);

  const fetchImpl = async (url) => {
    if (url.includes("case.json")) {
      return { ok: true, status: 200, json: async () => (caseOverride || structuredClone(caseDataBase)) };
    }
    if (url.includes("paired-promises.json")) {
      const buf = pairedOverride ? Buffer.from(pairedOverride) : pairedRaw;
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      };
    }
    return { ok: false, status: 404 };
  };

  const hashes = [];
  const sandbox = {
    document: doc,
    window: {
      innerHeight: 800,
      matchMedia: (q) => ({
        matches: reducedMotion && String(q).includes("prefers-reduced-motion: reduce"),
      }),
      requestAnimationFrame: (cb) => { cb(); return 1; },
      cancelAnimationFrame: () => {},
    },
    location: { search: lang ? `?lang=${lang}` : "", hash: "" },
    navigator: { language: lang },
    URLSearchParams,
    Intl,
    Date,
    Number,
    Math,
    Array,
    Object,
    String,
    JSON,
    TextDecoder, Blob, URL,
    Uint8Array,
    crypto: { subtle: {
      digest(...args) {
        const pending = webcrypto.subtle.digest(...args);
        hashes.push(pending);
        return pending;
      },
    } },
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
  };
  sandbox.window.document = doc;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(reviewSrc, sandbox, { filename: "review.js" });
  // The mocked fetch resolves in microtasks. Wait for the actual WebCrypto
  // results before asserting either the valid rendering or a tampered receipt.
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(hashes.length, "the paired receipt must be checked");
  for (const pending of hashes) {
    await pending;
    await new Promise(resolve => setImmediate(resolve));
  }
  return { doc, sandbox };
}

test("6A V2 placement: native closed <details> after #paired-check-exceptions and before #shipment-stress (0px button displacement)", async () => {
  const { doc } = await buildDom({ lang: "pt-BR" });

  const body = doc.getElementById("paired-plan-body");
  const btn = doc.getElementById("paired-check-exceptions");
  const stress = doc.getElementById("shipment-stress");
  const disc = doc.getElementById("paired-lanes-disclosure");
  const summary = doc.getElementById("paired-lanes-summary");
  const lanes = doc.getElementById("paired-lanes");

  assert.ok(disc && disc.tagName === "DETAILS", "#paired-lanes-disclosure must be a native <details>");
  assert.equal(disc.open, false, "disclosure must start closed");
  assert.ok(summary && summary.tagName === "SUMMARY", "#paired-lanes-summary must be a <summary>");
  assert.ok(disc.contains(summary), "summary must live inside disclosure");
  assert.ok(disc.contains(lanes), "#paired-lanes must live inside disclosure");

  const idxBtn = body.children.indexOf(btn);
  const idxDisc = body.children.indexOf(disc);
  const idxStress = body.children.indexOf(stress);
  assert.ok(idxBtn >= 0 && idxDisc > idxBtn, "disclosure must appear AFTER #paired-check-exceptions");
  assert.ok(idxStress > idxDisc, "disclosure must appear BEFORE #shipment-stress");
  assert.ok(summary.querySelector("svg"), "summary must include an icon");
  assert.match(collectText(summary), /Comparar com FEFO/);
});

test("6A V2 motion: animates ONLY on explicit #paired-lanes-summary activation, NEVER on parent open, auto-open, lang/tab switch", async () => {
  const { doc } = await buildDom({ lang: "en", reducedMotion: false });

  const parent = doc.getElementById("paired-plan");
  const parentSummary = doc.getElementById("paired-heading");
  const disc = doc.getElementById("paired-lanes-disclosure");
  const laneSummary = doc.getElementById("paired-lanes-summary");
  const lanes = doc.getElementById("paired-lanes");

  // 1. Static on load
  assert.equal(lanes.getAttribute("data-motion"), "static");
  assert.equal(Number(lanes.getAttribute("data-motion-runs") || "0"), 0);

  // 2. Manual OR automatic opening of parent #paired-plan must NOT animate 6A
  parentSummary.dispatch("click");
  parent.open = true;
  parent.dispatch("toggle");
  assert.equal(disc.open, false);
  assert.equal(lanes.getAttribute("data-motion"), "static");
  assert.equal(Number(lanes.getAttribute("data-motion-runs") || "0"), 0);

  // 3. Programmatic auto-open of #paired-lanes-disclosure without summary activation must NOT animate
  disc.open = true;
  disc.dispatch("toggle");
  assert.equal(lanes.getAttribute("data-motion"), "static");
  assert.equal(Number(lanes.getAttribute("data-motion-runs") || "0"), 0);

  // Close disclosure
  disc.open = false;
  disc.dispatch("toggle");

  // 4. Explicit click on #paired-lanes-summary -> animates ONCE (~2.9s)
  laneSummary.dispatch("click", { isTrusted: true });
  disc.open = true;
  disc.dispatch("toggle");
  assert.equal(lanes.getAttribute("data-motion"), "playing");
  assert.equal(Number(lanes.getAttribute("data-motion-runs")), 1);

  // 5. Language switch while open cancels motion and does NOT re-trigger
  const langSelect = doc.getElementById("lang-select");
  langSelect.value = "pt-BR";
  langSelect.dispatch("change", { target: langSelect });
  assert.equal(lanes.getAttribute("data-motion"), "static");
  assert.equal(Number(lanes.getAttribute("data-motion-runs")), 1);

  // 6. Closing cancels motion; explicit keyboard Enter re-triggers cleanly
  disc.open = false;
  disc.dispatch("toggle");
  assert.equal(lanes.getAttribute("data-motion"), "static");
  laneSummary.dispatch("keydown", { key: "Enter" });
  laneSummary.dispatch("click", { isTrusted: true });
  disc.open = true;
  disc.dispatch("toggle");
  assert.equal(lanes.getAttribute("data-motion"), "playing");
  assert.equal(Number(lanes.getAttribute("data-motion-runs")), 2);

  // 7. Policy switch to inclusive cancels motion and hides disclosure
  const incTab = doc.getElementById("tab-inclusive");
  incTab.dispatch("click");
  assert.equal(lanes.getAttribute("data-motion"), "static");
  assert.equal(Number(lanes.getAttribute("data-motion-runs")), 2);
});

test("6A V2 drawing & 4 locales: real conveyor SVG (rollers, closed gate, crates, remainder, exclusive baskets), no semicolons or em-dash", async () => {
  const expectedCommon = pairedData.alternative.kept_fefo;
  const expectedRp = pairedData.alternative.orders;
  const expectedFefo = pairedData.fefo_orders;
  const expectedRpOnly = expectedRp - expectedCommon;
  const expectedFefoOnly = expectedFefo - expectedCommon;
  const expectedRem = expectedCommon % 10;

  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const { doc } = await buildDom({ lang });

    const lanes = doc.getElementById("paired-lanes");
    const disc = doc.getElementById("paired-lanes-disclosure");
    assert.equal(lanes.getAttribute("role"), "region");
    assert.equal(lanes.getAttribute("aria-labelledby"), "paired-lanes-heading");
    assert.equal(lanes.getAttribute("aria-describedby"), "paired-lanes-note");

    const allText = collectText(disc);
    assert.ok(!allText.includes("\u2014"), `${lang}: em-dash found`);
    assert.ok(!allText.includes(";"), `${lang}: semicolon found in 6A copy`);

    const fefoLane = lanes.querySelector('[data-lane="fefo"]');
    const rpLane = lanes.querySelector('[data-lane="rushproof"]');
    assert.ok(fefoLane && rpLane, `${lang}: both lanes required`);

    for (const [lane, extraKey, extraCount] of [
      [fefoLane, "fefo", expectedFefoOnly],
      [rpLane, "rushproof", expectedRpOnly],
    ]) {
      const svg = lane.querySelector('svg[role="img"]');
      assert.ok(svg, `${lang}/${extraKey}: real SVG with role=img required`);
      assert.ok((svg.getAttribute("aria-label") || "").length > 10, `${lang}/${extraKey}: SVG aria-label required`);
      assert.ok(svg.querySelectorAll("[data-roller]").length >= 5, `${lang}/${extraKey}: conveyor rollers required`);
      assert.ok(svg.querySelector("[data-gate]"), `${lang}/${extraKey}: closed gate required`);
      assert.equal(svg.querySelectorAll('[data-block="ten"]').length, Math.floor(expectedCommon / 10));
      const remBlocks = svg.querySelectorAll('[data-block="rem"]');
      assert.equal(remBlocks.length, expectedRem > 0 ? 1 : 0);
      if (expectedRem > 0) {
        assert.ok(collectText(remBlocks[0]).includes(String(expectedRem)), `${lang}: remainder ${expectedRem} must appear in last crate`);
      }
      assert.ok(svg.querySelector("[data-extra-frame]"), `${lang}/${extraKey}: exclusive frame required`);
      assert.equal(svg.querySelectorAll(`[data-extra="${extraKey}"]`).length, extraCount);
    }

    const noteText = collectText(doc.getElementById("paired-lanes-note"));
    assert.ok(noteText.includes("144"), `${lang}: inclusive tie 144 expected when inclusive actually ties`);
    assert.ok(noteText.includes("2027"), `${lang}: hypothetical expiry year expected`);
  }
});

test("6A V2 counterproof: inclusive tie caveat omitted when inclusive does NOT tie; reduced motion stays static; tampered receipt hides disclosure", async () => {
  // 1. Inclusive does NOT tie -> must NOT mention inclusive tie
  const modifiedCase = structuredClone(caseDataBase);
  const incPol = modifiedCase.policies.find((p) => p.id === "inclusive");
  incPol.rushproof = 145;
  incPol.fefo = 144;
  const { doc: docNoTie } = await buildDom({ lang: "en", caseOverride: modifiedCase });
  const noteNoTie = collectText(docNoTie.getElementById("paired-lanes-note"));
  assert.ok(!noteNoTie.includes("144") && !noteNoTie.includes("145"), "must not claim inclusive tie when counts differ");

  // 2. Reduced motion -> static with 0 runs
  const { doc: docRed } = await buildDom({ lang: "en", reducedMotion: true });
  const discRed = docRed.getElementById("paired-lanes-disclosure");
  const sumRed = docRed.getElementById("paired-lanes-summary");
  const lanesRed = docRed.getElementById("paired-lanes");
  sumRed.dispatch("click", { isTrusted: true });
  discRed.open = true;
  discRed.dispatch("toggle");
  assert.equal(lanesRed.getAttribute("data-motion"), "static");
  assert.equal(Number(lanesRed.getAttribute("data-motion-runs") || "0"), 0);

  // 3. Tampered receipt -> disclosure hidden, 0 runs
  const tampered = JSON.stringify({ ...pairedData, fefo_orders: 999 });
  const { doc: docBad } = await buildDom({ lang: "en", pairedOverride: tampered });
  assert.equal(docBad.getElementById("paired-plan").hidden, true);
  assert.equal(docBad.getElementById("paired-lanes").children.length, 0);
});

test("6A V2 CSS contract: conveyor beltDrop keyframes (~2.9s total, transform/opacity only, no infinite), reduced motion, 320px safe", () => {
  assert.match(cssSrc, /\.paired-lanes-disclosure\b/);
  assert.match(cssSrc, /\.paired-lanes-summary\b/);
  assert.match(cssSrc, /@keyframes\s+pairedBeltDrop\b/);
  assert.match(cssSrc, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssSrc, /--paired-delay/);

  const kf = cssSrc.match(/@keyframes\s+pairedBeltDrop\s*\{[\s\S]*?\n\}/);
  assert.ok(kf, "pairedBeltDrop keyframes must exist");
  assert.ok(!/width|height|left|top|margin|padding/.test(kf[0]), "keyframes must use transform/opacity only");
  assert.ok(!/pairedBeltDrop[^;]*infinite/i.test(cssSrc), "animation must never loop");
});

test("Swapped orders have two distinct identities and dates on each side", async () => {
  const { doc } = await buildDom({ lang: "en" });
  for (const [key, element] of [["restored_fefo", "paired-restored"], ["replaced_from_published", "paired-replaced"]]) {
    const rows = doc.getElementById(element).children;
    assert.equal(rows.length, 2);
    pairedData.alternative[key].forEach(({ id, ship_by }, i) => {
      const [day, code] = rows[i].children;
      assert.equal(code.title, id);
      assert.equal(code.textContent, id.slice(0, 8));
      assert.ok(day.textContent.includes(ship_by.slice(-2)));
    });
  }
});

test("Synthetic and canceled activations never arm the next disclosure", async () => {
  const { doc } = await buildDom({ lang: "en", reducedMotion: false });
  doc.getElementById("paired-plan").open = true;
  const summary = doc.getElementById("paired-lanes-summary");
  const disclosure = doc.getElementById("paired-lanes-disclosure");
  const lanes = doc.getElementById("paired-lanes");
  for (const [type, trusted] of [["click", false], ["click", true], ["keydown", true]]) {
    const event = { key: "Enter", isTrusted: trusted, defaultPrevented: false };
    summary.dispatch(type, event);
    if (trusted) event.defaultPrevented = true;
    disclosure.open = true;
    disclosure.dispatch("toggle");
    assert.equal(lanes.getAttribute("data-motion"), "static");
    assert.equal(Number(lanes.getAttribute("data-motion-runs") || "0"), 0);
    disclosure.open = false;
    disclosure.dispatch("toggle");
  }
});

test("the original plan swaps and the comparison against FEFO name distinct baselines", async () => {
  for (const [lang, base, restored, replaced] of [
    ["en", /original plan/, /restored/, /replaced/],
    ["pt-BR", /plano original/, /recuperados/, /trocados/],
    ["es", /plan original/, /recuperados/, /sustituidos/],
    ["zh-Hans", /原方案/, /恢复/, /替换/],
  ]) {
    const { doc } = await buildDom({ lang, reducedMotion: true });
    const read = (id) => collectText(doc.getElementById(id));
    for (const [slot, label, rows] of [
      ["restored", restored, pairedData.alternative.restored_fefo],
      ["replaced", replaced, pairedData.alternative.replaced_from_published],
    ]) {
      const title = read("paired-" + slot + "-label");
      assert.match(title, base);
      assert.match(title, label);
      assert.doesNotMatch(title, /left out|de fora|fuera|未纳入|lost|perdid|cancel|取消|丢失/i);
      assert.deepEqual(title.match(/[0-9]+/g), [String(rows.length)]);
      for (const row of rows) assert.ok(read("paired-" + slot).includes(row.id.slice(0, 8)));
    }
    assert.match(read("paired-lanes-summary"), /FEFO/);
    assert.match(read("paired-lanes"), /123/);
    assert.match(read("paired-lanes"), /\+8/);
    assert.match(read("paired-lanes"), /\+3/);
    assert.match(read("paired-preview"), /123\/126/);
  }
});

test("receipts separate original-plan swaps from the three FEFO-only orders", () => {
  const strict = JSON.parse(fs.readFileSync(path.join(root, "receipts/strict.json"), "utf8"));
  const alt = pairedData.alternative;
  assert.equal(strict.snapshot_sha256, pairedData.snapshot_sha256);
  const ids = (rows) => rows.map((row) => row.id).sort();
  const diff = (left, right) => [...left].filter((id) => !right.has(id)).sort();
  const original = new Set([...strict.simulation.protected_order_ids, ...strict.simulation.recovered_order_ids]);
  const fefo = new Set([...diff(original, new Set(ids(strict.rushproof_only))), ...ids(strict.fefo_only)]);
  const paired = new Set(alt.allocations.map((line) => line.order_id));
  assert.deepEqual([original.size, paired.size, fefo.size], [131, 131, 126]);
  const restored = diff(paired, original);
  const replaced = diff(original, paired);
  const excluded = diff(fefo, paired);
  assert.deepEqual(restored, ids(alt.restored_fefo));
  assert.deepEqual(replaced, ids(alt.replaced_from_published));
  assert.deepEqual([restored.length, replaced.length, excluded.length, diff(paired, fefo).length], [2, 2, 3, 8]);
  assert.equal(new Set([...restored, ...replaced, ...excluded]).size, 7);
  const guide = fs.readFileSync(path.join(root, "../docs/judge-online.md"), "utf8");
  for (const text of ["2 restored vs original plan", "2 original plan orders replaced", "Compare with FEFO"]) {
    assert.ok(guide.includes(text), text);
  }
});
