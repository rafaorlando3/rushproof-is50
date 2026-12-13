/* Offline tests for the paper handover sheet of #dock-choice (operator/arrival-example.js). No browser. */
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { webcrypto } = require("node:crypto");

if (!globalThis.crypto) globalThis.crypto = webcrypto;
require("../operator/arrival-example.js");
const { mount, format, DOCK_SHA256 } = globalThis.ArrivalExample;

const arrivalRaw = fs.readFileSync(path.join(__dirname, "../operator/arrival-example.json"));
const dockRaw = fs.readFileSync(path.join(__dirname, "../operator/dock-example.json"));
const okReply = (bytes) => ({ ok: true, arrayBuffer: async () => new Uint8Array(bytes).buffer });

function makeDoc() {
  function node(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const n = {
      tagName: tag.toUpperCase(), id: "", textContent: "", value: "", open: false, hidden: false,
      children: [], parentNode: null,
      get className() { return [...classes].join(" "); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      classList: {
        toggle(c, on) { if (on) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i < 0) throw new Error("not a child");
        this.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
      dispatch(ev) { for (const fn of listeners.get(ev) || []) fn(); },
      getBoundingClientRect() { return { top: 10, bottom: 20, height: 10 }; },
      scrollIntoView() {},
      querySelector(sel) {
        const match = (x) => (sel.startsWith("#") ? x.id === sel.slice(1) : x.tagName.toLowerCase() === sel);
        const stack = [...this.children];
        while (stack.length) {
          const cur = stack.shift();
          if (match(cur)) return cur;
          stack.push(...cur.children);
        }
        return null;
      },
    };
    return n;
  }
  const all = (root) => {
    const out = [];
    const stack = [root];
    while (stack.length) {
      const cur = stack.shift();
      out.push(cur);
      stack.push(...cur.children);
    }
    return out;
  };
  const body = node("body");
  const host = body.appendChild(node("div"));
  host.id = "arrival-example";
  const horizon = body.appendChild(node("div"));
  horizon.id = "receiving-horizon";
  return {
    body, activeElement: null, createElement: node,
    getElementById: (id) => all(body).find((n) => n.id === id) || null,
    find: (pred) => all(body).filter(pred),
    querySelector: () => null,
    addEventListener() {},
  };
}

/* Window-level stubs: print, afterprint listeners, matchMedia("print"), timers. Restored after each test. */
let win;
beforeEach(() => {
  const listeners = new Map();
  const media = { matches: false, handlers: [], addEventListener(ev, fn) { this.handlers.push(fn); },
    removeEventListener(ev, fn) { this.handlers = this.handlers.filter((h) => h !== fn); } };
  win = {
    printed: 0, throwOnPrint: false, fireAfterprint: true, timers: [], media, listeners,
  };
  globalThis.print = () => {
    win.printed += 1;
    if (win.throwOnPrint) throw new Error("blocked");
    if (win.fireAfterprint) for (const fn of [...(listeners.get("afterprint") || [])]) fn();
  };
  globalThis.addEventListener = (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); };
  globalThis.removeEventListener = (ev, fn) => listeners.set(ev, (listeners.get(ev) || []).filter((h) => h !== fn));
  globalThis.matchMedia = (q) => (q === "print" ? media : null);
  globalThis.setTimeout = (fn, ms) => { win.timers.push({ fn, ms }); return win.timers.length; };
  globalThis.clearTimeout = (id) => { if (win.timers[id - 1]) win.timers[id - 1].fn = null; };
  globalThis.HolidayRushLanguage = { getLanguage: () => win.lang || "en" };
});

async function openDock(doc, calls = []) {
  const fetcher = async (url) => {
    calls.push(url);
    if (url === "/api/arrival-example") return okReply(arrivalRaw);
    if (url === "/api/dock-example") return okReply(dockRaw);
    throw new Error("unexpected " + url);
  };
  const mounted = mount(doc, fetcher);
  mounted.details.open = true;
  mounted.details.dispatch("toggle");
  await mounted.ready();
  const choice = doc.getElementById("dock-choice");
  choice.open = true;
  choice.dispatch("toggle");
  // Web Crypto runs off the event loop. Wait for the verified selector, including print-less browsers.
  const until = performance.now() + 2000;
  while (!doc.getElementById("dock-day") && performance.now() < until) {
    await new Promise((resolve) => require("node:timers").setTimeout(resolve, 2));
  }
  assert.ok(doc.getElementById("dock-day"), "verified receiving choices did not render");
  return { choice, calls };
}

const sheetOf = (doc) => doc.body.children.filter((n) => n.id === "dock-print-sheet");
const messageOf = (doc) => doc.find((n) => n.className === "dock-print-message");

/* Clicks #dock-print for one day and returns what the sheet held while print() ran. */
function printDay(doc, dayValue) {
  doc.getElementById("dock-day").value = dayValue;
  let seen = null;
  const native = globalThis.print;
  globalThis.print = () => {
    const sheets = sheetOf(doc);
    seen = { count: sheets.length, printing: doc.body.classList.contains("rp-dock-printing"),
      parent: sheets[0].parentNode === doc.body, lang: sheets[0].getAttribute("lang"),
      hidden: sheets[0].getAttribute("aria-hidden"),
      parts: sheets[0].children.map((c) => [c.tagName + (c.className ? "." + c.className : ""), c.textContent]) };
    native();
  };
  doc.getElementById("dock-print").dispatch("click");
  globalThis.print = native;
  return seen;
}

test("print action is absent from the global API and the first screen, and only appears in verified details", async () => {
  assert.equal(globalThis.ArrivalExample.printDock, undefined);
  assert.equal(globalThis.ArrivalExample.dockSheet, undefined);
  const doc = makeDoc();
  assert.equal(doc.getElementById("dock-print"), null);
  await openDock(doc);
  const button = doc.getElementById("dock-print");
  assert.ok(button);
  assert.equal(button.tagName, "BUTTON");
  assert.equal(button.getAttribute("type"), "button");
  assert.ok(button.parentNode.className.split(" ").includes("dock-choice-details"));
  assert.equal(button.textContent, "Print handover sheet");
  assert.equal(sheetOf(doc).length, 0);
  assert.equal(doc.body.classList.contains("rp-dock-printing"), false);

  delete globalThis.print;
  const doc2 = makeDoc();
  await openDock(doc2);
  assert.equal(doc2.getElementById("dock-print"), null);
});

test("18/12: one sheet, sibling paragraphs, verified values, ISO dates, no action wording, state removed, no new request", async () => {
  const doc = makeDoc();
  const { calls } = await openDock(doc);
  const before = calls.length;
  const seen = printDay(doc, "2026-12-18");
  assert.equal(win.printed, 1);
  assert.equal(seen.count, 1);
  assert.equal(seen.printing, true);
  assert.equal(seen.parent, true);
  assert.equal(seen.lang, "en");
  assert.equal(seen.hidden, "true");
  assert.deepEqual(seen.parts.map((p) => p[0]), ["H1", "P.dock-print-notice", "H2", "P.dock-print-result",
    "P.dock-print-recovered", "P.dock-print-swaps", "P.dock-print-review", "P.dock-print-next", "FOOTER.dock-print-source"]);
  const t = Object.fromEntries(seen.parts.map(([k, v]) => [k, v]));
  assert.equal(t.H2, "If PART004 is available on 2026-12-18");
  assert.equal(t["P.dock-print-result"], "Same 136 orders and same lot totals in both plans. Lot swaps among the 131 planned orders: FEFO 7, proposal 2.");
  assert.equal(t["P.dock-print-recovered"], "Recovered in both plans by the hypothetical receipt, not by the proposal: b6e91426, f43b0052.");
  assert.equal(t["P.dock-print-swaps"], "Reservations that change lot in the proposal: 846732b0, 8da4a9f0.");
  assert.equal(t["P.dock-print-review"], "Deadlines missed in both plans, to review: 5dd8951b.");
  assert.match(t["P.dock-print-next"], /^Next step: after checking the stock physically, review these reservations and deadlines\. Nothing is applied/);
  assert.ok(t["FOOTER.dock-print-source"].includes(DOCK_SHA256));
  for (const iso of ["2026-12-15", "2027-01-13", "2027-01-10"]) assert.ok(t["FOOTER.dock-print-source"].includes(iso), iso);
  const all = seen.parts.map((p) => p[1]).join(" ");
  assert.doesNotMatch(all, /deliver|ship|dispatch|apply the|execute/i);
  assert.equal((all.match(/2026-12-18/g) || []).length, 1, "selected day printed once");
  assert.equal(sheetOf(doc).length, 0, "removed after afterprint");
  assert.equal(doc.body.classList.contains("rp-dock-printing"), false);
  assert.equal(doc.getElementById("dock-print").disabled, false);
  assert.equal(calls.length, before, "no extra request");
  assert.equal(win.listeners.get("afterprint").length, 0);
  assert.equal(win.media.handlers.length, 0);
});

test("19/12 gain 6 to 5, 20/12 and 22/12 tie with all three to review and no swap paragraph", async () => {
  const doc = makeDoc();
  await openDock(doc);
  const text = (dayValue) => Object.fromEntries(printDay(doc, dayValue).parts);
  const r19 = text("2026-12-19");
  assert.match(r19["P.dock-print-result"], /Same 137 orders.*FEFO 6, proposal 5\.$/);
  assert.equal(r19["P.dock-print-recovered"], "Recovered in both plans by the hypothetical receipt, not by the proposal: f43b0052.");
  assert.equal(r19["P.dock-print-review"], "Deadlines missed in both plans, to review: 5dd8951b, b6e91426.");
  assert.ok(r19["P.dock-print-swaps"]);
  for (const dayValue of ["2026-12-20", "2026-12-22"]) {
    const r = text(dayValue);
    assert.match(r["P.dock-print-result"], /Same 131 orders.*FEFO 0, proposal 0\. Tie\.$/);
    assert.equal(r["P.dock-print-recovered"], "Recovered by the hypothetical receipt: none.");
    assert.equal(r["P.dock-print-swaps"], undefined);
    assert.equal(r["P.dock-print-review"], "Deadlines missed in both plans, to review: 5dd8951b, b6e91426, f43b0052.");
    assert.match(r["P.dock-print-next"], /No reservation change is proposed\. Nothing is applied from this sheet\.$/);
  }
  assert.equal(win.printed, 3);
});

test("current language is read at click time in all four languages", async () => {
  const doc = makeDoc();
  await openDock(doc);
  const seen = [];
  for (const lang of ["pt-BR", "es", "zh-Hans"]) {
    win.lang = lang;
    seen.push(printDay(doc, "2026-12-20"));
  }
  assert.deepEqual(seen.map((s) => s.lang), ["pt-BR", "es", "zh-Hans"]);
  assert.match(seen[0].parts[1][1], /^APENAS SIMULA/);
  assert.match(seen[1].parts[1][1], /^SOLO SIMULACI/);
  assert.match(seen[2].parts[1][1], /^仅为模拟/);
  for (const s of seen) assert.ok(s.parts[2][1].includes("2026-12-20"));
  assert.equal(sheetOf(doc).length, 0);
});

test("missing selection is refused with a local translated message, never the first day, and cleared on success", async () => {
  const doc = makeDoc();
  await openDock(doc);
  win.lang = "pt-BR";
  doc.getElementById("dock-day").value = "";
  doc.getElementById("dock-print").dispatch("click");
  assert.equal(win.printed, 0);
  assert.equal(sheetOf(doc).length, 0);
  let msg = messageOf(doc);
  assert.equal(msg.length, 1);
  assert.equal(msg[0].textContent, "Escolha um dia antes de imprimir.");
  assert.equal(msg[0].getAttribute("role"), "status");
  assert.equal(msg[0].parentNode, doc.getElementById("dock-print").parentNode);
  doc.getElementById("dock-day").value = "2026-12-21";
  doc.getElementById("dock-print").dispatch("click");
  assert.equal(win.printed, 0, "unknown day refused too");
  assert.equal(messageOf(doc).length, 1);
  printDay(doc, "2026-12-19");
  assert.equal(win.printed, 1);
  assert.equal(messageOf(doc).length, 0, "message removed on success");
});

test("print exception shows the local message and leaves no state, a retry works", async () => {
  const doc = makeDoc();
  await openDock(doc);
  win.throwOnPrint = true;
  doc.getElementById("dock-print").dispatch("click");
  assert.equal(win.printed, 1);
  assert.equal(sheetOf(doc).length, 0);
  assert.equal(doc.body.classList.contains("rp-dock-printing"), false);
  assert.equal(doc.getElementById("dock-print").disabled, false);
  assert.equal(messageOf(doc)[0].textContent, "Printing did not start. Nothing was changed. Try again.");
  assert.equal(win.listeners.get("afterprint").length, 0);
  win.throwOnPrint = false;
  doc.getElementById("dock-print").dispatch("click");
  assert.equal(win.printed, 2);
  assert.equal(messageOf(doc).length, 0);
  assert.equal(sheetOf(doc).length, 0);
});

test("Safari-like early return: double click ignored, cleanup on print media end, then on timeout", async () => {
  const doc = makeDoc();
  await openDock(doc);
  win.fireAfterprint = false;
  const button = doc.getElementById("dock-print");
  button.dispatch("click");
  assert.equal(sheetOf(doc).length, 1);
  assert.equal(button.disabled, true);
  button.dispatch("click");
  assert.equal(win.printed, 1, "second click ignored while printing");
  assert.equal(sheetOf(doc).length, 1);
  win.media.handlers.slice().forEach((fn) => fn({ matches: false }));
  assert.equal(sheetOf(doc).length, 1, "no cleanup before print media was seen");
  win.media.handlers.slice().forEach((fn) => fn({ matches: true }));
  win.media.handlers.slice().forEach((fn) => fn({ matches: false }));
  assert.equal(sheetOf(doc).length, 0, "removed when print media ends");
  assert.equal(doc.body.classList.contains("rp-dock-printing"), false);
  assert.equal(button.disabled, false);

  win.timers.length = 0;
  button.dispatch("click");
  assert.equal(sheetOf(doc).length, 1);
  const timer = win.timers.find((t) => t.fn);
  assert.ok(timer && timer.ms >= 1000);
  timer.fn();
  assert.equal(sheetOf(doc).length, 0, "timeout fallback");
  assert.equal(doc.body.classList.contains("rp-dock-printing"), false);
  win.listeners.get("afterprint").slice().forEach((fn) => fn());
  assert.equal(win.listeners.get("afterprint").length, 0);
  assert.equal(win.media.handlers.length, 0);
});

test("sheet is text only: no markup sinks in the module", () => {
  const src = fs.readFileSync(path.join(__dirname, "../operator/arrival-example.js"), "utf-8");
  assert.doesNotMatch(src, /\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML\(|document\.write\(/);
});

test("print copy exists and is translated in all four languages without em dash or semicolon", () => {
  const keys = ["dockPrint", "dockPrintTitle", "dockPrintSeal", "dockPrintDay", "dockPrintGain", "dockPrintTie",
    "dockPrintRecovered", "dockPrintRecoveredNone", "dockPrintSwaps", "dockPrintReview", "dockPrintReviewNone",
    "dockPrintNextGain", "dockPrintNextTie", "dockPrintSource", "dockPrintNoDay", "dockPrintFailed"];
  const by = {};
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    win.lang = lang;
    by[lang] = keys.map((key) => format(key, {}));
    for (const text of by[lang]) assert.ok(text && !/[—;；]/.test(text), lang + " " + text);
  }
  for (const lang of ["pt-BR", "es", "zh-Hans"]) by[lang].forEach((text, i) => assert.notEqual(text, by.en[i], lang + " " + keys[i]));
});
