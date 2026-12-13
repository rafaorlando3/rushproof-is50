/* Offline positive and negative tests for details#dock-identity inside operator/arrival-example.js. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { webcrypto } = require("node:crypto");

if (!globalThis.crypto) globalThis.crypto = webcrypto;
require("../operator/arrival-example.js");
const {
  mount,
  validateDockIdentity,
  loadDockIdentity,
  DOCK_IDENTITY_SHA256,
} = globalThis.ArrivalExample;

const arrivalRaw = fs.readFileSync(path.join(__dirname, "../operator/arrival-example.json"));
const dockRaw = fs.readFileSync(path.join(__dirname, "../operator/dock-example.json"));

const identityRaw = fs.readFileSync(path.join(__dirname, "../operator/dock-identity.json"));
const freshIdentity = () => JSON.parse(identityRaw.toString("utf-8"));
const okReply = (bytes) => ({ ok: true, arrayBuffer: async () => new Uint8Array(bytes).buffer });

async function waitForProof(predicate) {
  const until = Date.now() + 4000;
  while (!predicate()) {
    assert.ok(Date.now() < until, "The pinned proof did not settle");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeFakeDoc() {
  const docListeners = new Map();
  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      value: "",
      open: false,
      hidden: false,
      children: [],
      parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k); },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch(ev) {
        for (const fn of listeners.get(ev) || []) fn();
      },
      querySelector(sel) {
        const match = (n) => (sel.startsWith("#") ? n.id === sel.slice(1) : n.tagName.toLowerCase() === sel);
        const stack = [...this.children];
        while (stack.length) {
          const cur = stack.shift();
          if (match(cur)) return cur;
          stack.push(...cur.children);
        }
        return null;
      },
      getBoundingClientRect() { return { top: 10, bottom: 20, height: 10 }; },
      scrollIntoView() {},
    };
    return node;
  }
  const host = makeNode("div");
  host.id = "arrival-example";
  const horizon = makeNode("div");
  horizon.id = "receiving-horizon";
  return {
    body: makeNode("body"),
    activeElement: null,
    createElement: makeNode,
    getElementById(id) {
      if (id === "arrival-example") return host;
      if (id === "receiving-horizon") return horizon;
      return host.querySelector("#" + id);
    },
    querySelector() { return null; },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    dispatch(ev) {
      for (const fn of docListeners.get(ev) || []) fn();
    },
  };
}

test("dock-identity pinned JSON validates and loads with cache no-store", async () => {
  const doc = freshIdentity();
  assert.equal(validateDockIdentity(doc), doc);
  let seenInit = null;
  const res = await loadDockIdentity(async (url, init) => {
    assert.equal(url, "/api/dock-identity");
    seenInit = init;
    return okReply(identityRaw);
  });
  assert.deepEqual(res.data, doc);
  assert.equal(seenInit.cache, "no-store");
  assert.equal(DOCK_IDENTITY_SHA256, "a158d7686d73ddaea66c4ed8edaf283a24e8eeacb55896835468085aee228378");
});

test("loadDockIdentity fails closed on tamper, oversize, HTTP error, offline, and missing crypto", async () => {
  const tampered = Buffer.concat([identityRaw, Buffer.from(" ")]);
  assert.deepEqual(await loadDockIdentity(async () => okReply(tampered)), { error: "unverified" });

  const huge = Buffer.alloc(70000, 0x20);
  assert.deepEqual(await loadDockIdentity(async () => okReply(huge)), { error: "unverified" });

  assert.deepEqual(await loadDockIdentity(async () => ({ ok: false, status: 500 })), { error: "unavailable" });
  assert.deepEqual(await loadDockIdentity(async () => { throw new Error("offline"); }), { error: "unavailable" });

  const savedCrypto = globalThis.crypto;
  try {
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    assert.deepEqual(await loadDockIdentity(async () => okReply(identityRaw)), { error: "nocrypto" });
  } finally {
    Object.defineProperty(globalThis, "crypto", { value: savedCrypto, configurable: true });
  }
});

for (const [label, mutate] of Object.entries({
  "wrong format": (d) => { d.format = "other"; },
  "simulation_only false": (d) => { d.simulation_only = false; },
  "release_allowed true": (d) => { d.release_allowed = true; },
  "physical_confirmation true": (d) => { d.physical_confirmation = true; },
  "bad packet_sha256": (d) => { d.packet_sha256 = "short"; },
  "missing case": (d) => { delete d.cases["wait|21|20|10|9"]; },
  "previous_131_missing null": (d) => { d.cases["advance|21|20|10|9"].previous_131_missing = null; },
  "previous_131_missing string": (d) => { d.cases["advance|21|20|10|9"].previous_131_missing = "ab"; },
  "reference_131 mismatch": (d) => { d.cases["advance|21|20|10|9"].reference_131 = 131; },
  "extra top-level key": (d) => { d.extra = 1; },
})) {
  test("validateDockIdentity rejects " + label, () => {
    const doc = freshIdentity();
    mutate(doc);
    assert.equal(validateDockIdentity(doc), null);
  });
}

test("details#dock-identity sits inside .dock-choice-details after #dock-print, lazy-loads on open, and translates live", async () => {
  let lang = "en";
  globalThis.HolidayRushLanguage = { getLanguage: () => lang };
  globalThis.print = () => {};
  const calls = [];
  const fetcher = async (url) => {
    calls.push(url);
    if (url === "/api/arrival-example") return okReply(arrivalRaw);
    if (url === "/api/dock-example") return okReply(dockRaw);
    if (url === "/api/dock-identity") return okReply(identityRaw);
    throw new Error("unexpected url " + url);
  };

  const doc = makeFakeDoc();
  const mounted = mount(doc, fetcher);
  mounted.details.open = true;
  mounted.details.dispatch("toggle");
  await mounted.ready();

  const dockDetails = doc.getElementById("dock-choice");
  dockDetails.open = true;
  dockDetails.dispatch("toggle");
  await waitForProof(() => doc.getElementById("dock-identity"));

  // /api/dock-identity NOT fetched until details#dock-identity opens
  assert.deepEqual(calls, ["/api/arrival-example", "/api/dock-example"]);

  const extra = dockDetails.children[2].children[3];
  assert.equal(extra.className, "dock-choice-details");
  const printIdx = extra.children.findIndex((c) => c.id === "dock-print");
  const idIdx = extra.children.findIndex((c) => c.id === "dock-identity");
  assert.ok(printIdx >= 0, "#dock-print must exist");
  assert.ok(idIdx > printIdx, "details#dock-identity must appear after #dock-print");

  const idDetails = extra.children[idIdx];
  assert.equal(idDetails.tagName, "DETAILS");
  assert.equal(idDetails.open, false);
  const idBody = idDetails.children[2];
  assert.equal(idBody.children.length, 0, "no numbers rendered before open and verification");

  // Open details#dock-identity -> fetches /api/dock-identity once
  idDetails.open = true;
  idDetails.dispatch("toggle");
  await waitForProof(() => idBody.children.length === 4);
  assert.deepEqual(calls, ["/api/arrival-example", "/api/dock-example", "/api/dock-identity"]);
  assert.equal(idBody.children.length, 4);
  const advice = idBody.children[0];
  const rule = idBody.children[1];
  const contrastList = idBody.children[2];
  const moreDetails = idBody.children[3];
  assert.equal(contrastList.tagName, "UL");
  assert.equal(contrastList.children.length, 2);
  assert.equal(moreDetails.tagName, "DETAILS");
  assert.equal(moreDetails.id, "dock-identity-more");
  assert.equal(moreDetails.open, false);

  const mainText = () => [
    advice.textContent,
    rule.textContent,
    ...contrastList.children.map((li) => li.textContent),
  ].join(" ");
  const moreText = () => [
    moreDetails.children[0].textContent,
    ...moreDetails.children.slice(1).map((p) => p.textContent),
  ].join(" ");

  const enMain = mainText();
  const enMore = moreText();
  assert.doesNotMatch(enMain + " " + enMore, /\u2014/);
  assert.match(enMain, /Without confirmation, wait/i);
  assert.match(enMain, /Fixed case/i);
  assert.match(enMain, /21 days/i);
  assert.match(enMain, /131 orders/i);
  assert.match(enMain, /131\/131 originals, 261 physical baskets/);
  assert.match(enMain, /129\/131 originals, 262 baskets\. Drops 50e1fd5c, 846732b0/);
  assert.match(enMore, /On time, inclusive rule and hypotheses/i);
  assert.match(enMore, /136.*134/);
  assert.match(enMore, /125\/126.*124\/126/);
  assert.match(enMore, /117 PART001/);
  assert.match(enMore, /9 PART004/);

  // Live translation across pt-BR (<= 60 words in main layer), es, zh-Hans without refetch
  for (const [code, mainPat, morePat] of [
    ["pt-BR", /Sem confirma\u00e7\u00e3o, espere.*50e1fd5c, 846732b0/, /Em dia, regra inclusiva e hip\u00f3teses/],
    ["es", /Sin confirmaci\u00f3n, espere.*50e1fd5c, 846732b0/, /A tiempo, regla inclusiva e hip\u00f3tesis/],
    ["zh-Hans", /\u672a\u7ecf\u786e\u8ba4\u8bf7\u7b49\u5f85.*50e1fd5c, 846732b0/, /\u51c6\u65f6\u3001\u5305\u5bb9\u89c4\u5219\u4e0e\u5047\u8bbe/],
  ]) {
    lang = code;
    doc.dispatch("holidayrush:languagechange");
    const m = mainText();
    const d = moreText();
    assert.match(m, mainPat);
    assert.match(d, morePat);
    assert.doesNotMatch(m + " " + d, /\u2014/);
    if (code === "pt-BR") {
      const words = m.trim().split(/\s+/).length;
      assert.ok(words <= 60, `pt-BR main layer too dense: ${words} words (${m})`);
    }
  }
  assert.deepEqual(calls, ["/api/arrival-example", "/api/dock-example", "/api/dock-identity"]);
});

test("details#dock-identity fails closed in UI with zero numbers on tampered payload", async () => {
  globalThis.HolidayRushLanguage = { getLanguage: () => "en" };
  const fetcher = async (url) => {
    if (url === "/api/arrival-example") return okReply(arrivalRaw);
    if (url === "/api/dock-example") return okReply(dockRaw);
    if (url === "/api/dock-identity") return okReply(Buffer.concat([identityRaw, Buffer.from(" ")]));
    throw new Error("unexpected url " + url);
  };
  const doc = makeFakeDoc();
  const mounted = mount(doc, fetcher);
  mounted.details.open = true;
  mounted.details.dispatch("toggle");
  await mounted.ready();

  const dockDetails = doc.getElementById("dock-choice");
  dockDetails.open = true;
  dockDetails.dispatch("toggle");
  await waitForProof(() => doc.getElementById("dock-identity"));

  const idDetails = doc.getElementById("dock-identity");
  idDetails.open = true;
  idDetails.dispatch("toggle");
  await waitForProof(() => /could not be verified/i.test(idDetails.children[1].textContent));

  const status = idDetails.children[1];
  const idBody = idDetails.children[2];
  assert.match(status.textContent, /could not be verified/i);
  assert.equal(idBody.children.length, 0);
});

test("the labelled contrast refuses unequal totals, different stock, missing IDs or an empty loss", () => {
  for (const change of [
    { orders: 130 }, { stock_sha: 'b'.repeat(64) },
    { previous_131_missing: null }, { previous_131_missing: [], reference_131: 131 },
  ]) {
    const receipt = freshIdentity();
    Object.assign(receipt.cases['advance|21|20|10|9'], change);
    assert.equal(validateDockIdentity(receipt), null);
  }
});
