"use strict";

// Quick summary voice: Cedar is offered when the server lists it, requested only on click,
// reused when replayed, and never replaced in silence. All responses are local fakes.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const script = readFileSync(path.join(__dirname, "../operator/triage-summary.js"), "utf8");
const flush = async (rounds = 6) => {
  for (let i = 0; i < rounds; i += 1) await new Promise(setImmediate);
};

function wave() {
  const bytes = new Uint8Array(64);
  bytes.set([82, 73, 70, 70], 0);
  bytes.set([87, 65, 86, 69], 8);
  return new Blob([bytes], {type: "audio/wav"});
}

class FakeElement {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.textContent = "";
    this.className = "";
    const element = this;
    this.classList = {
      add: (...names) => { const set = new Set(element.className.split(/\s+/).filter(Boolean)); names.forEach((n) => set.add(n)); element.className = [...set].join(" "); },
      remove: (...names) => { element.className = element.className.split(/\s+/).filter((n) => n && !names.includes(n)).join(" "); },
      toggle: (name, force) => { const on = force ?? !element.className.split(/\s+/).includes(name); if (on) element.classList.add(name); else element.classList.remove(name); return on; },
      contains: (name) => element.className.split(/\s+/).includes(name),
    };
  }
  append(...nodes) {
    // Text appended around a <wbr> contributes to textContent, not Element.children.
    for (const node of nodes) {
      if (typeof node === "string") this.textContent += node;
      else this.children.push(node);
    }
  }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  after() {}
  before() {}
  replaceWith() {}
  remove() {}
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(listener);
  }
  removeEventListener() {}
  dispatch(name) { for (const listener of this.listeners.get(name) || []) listener({type: name, target: this, preventDefault() {}}); }
  click() { this.dispatch("click"); }
  closest(selector) { return this.hidden && String(selector).includes("[hidden]") ? this : null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains() { return false; }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView(options) { (this.scrollCalls ||= []).push(options || {}); }
  get disabled() { return this.hasAttribute("disabled"); }
  set disabled(value) { if (value) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  get title() { return this.getAttribute("title") || ""; }
  set title(value) { this.setAttribute("title", value); }
}

class FakeAudio extends FakeElement {
  constructor(doc) {
    super("audio", doc);
    this.paused = true;
    this.plays = 0;
  }
  play() { this.plays += 1; this.paused = false; this.dispatch("play"); return Promise.resolve(); }
  pause() { if (!this.paused) { this.paused = true; this.dispatch("pause"); } }
  load() {}
}

const CAPTIONS = {
  "pt-BR": {"Cause": "Motivo", "Suggested next step": "Próximo passo sugerido"},
  es: {"Cause": "Motivo", "Suggested next step": "Siguiente paso sugerido"},
  "zh-Hans": {"Cause": "原因", "Suggested next step": "建议的下一步"},
};

function setup({voices = {available: true, voices: ["cedar", "marin"]}, cedar = "ok", local = "ok", caseKey = "a".repeat(64),
  next = "Ask the supplier to confirm the arriving lot and its expiry.", receiving = null, recovery = null, beforeRun = null,
  lot = false, modal = false} = {}) {
  const calls = [];
  const pending = [];
  const observers = [];
  const docListeners = new Map();
  let language = "en";
  const doc = {
    readyState: "complete",
    activeElement: null,
    createElement: (tag) => (tag === "audio" ? new FakeAudio(doc) : new FakeElement(tag, doc)),
    createElementNS: (_ns, tag) => new FakeElement(tag, doc),
    getElementById: (id) => byId[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (name, listener) => {
      if (!docListeners.has(name)) docListeners.set(name, []);
      docListeners.get(name).push(listener);
    },
    removeEventListener() {},
    body: null,
  };
  const make = (id, tag = "div") => {
    const node = tag === "audio" ? new FakeAudio(doc) : new FakeElement(tag, doc);
    node.id = id;
    return node;
  };
  const byId = {
    "decision-section": make("decision-section", "section"),
    "rp-brief": make("rp-brief", "section"),
    "rp-brief-text": make("rp-brief-text", "p"),
    "rp-brief-source": make("rp-brief-source", "span"),
    "rp-brief-play": make("rp-brief-play", "button"),
    "rp-brief-play-label": make("rp-brief-play-label", "span"),
    "rp-brief-audio-note": make("rp-brief-audio-note", "span"),
    "rp-brief-audio": make("rp-brief-audio", "audio"),
    "ship-status-badge": make("ship-status-badge", "span"),
    "ship-answer": make("ship-answer", "p"),
    "plain-cause": make("plain-cause", "p"),
    "plain-next-action": make("plain-next-action", "p"),
  };
  if (recovery) {
    for (const [id, tag] of [["quantity-alternative", "div"], ["quantity-alternative-action", "span"],
      ["quantity-alternative-summary", "span"], ["recovery-compare", "figure"], ["rp-brief-recovery", "section"],
      ["rp-brief-recovery-text", "p"], ["rp-brief-recovery-source", "span"], ["rp-brief-recovery-play", "button"],
      ["rp-brief-recovery-play-label", "span"], ["rp-brief-recovery-audio-note", "span"], ["rp-brief-recovery-audio", "audio"],
      ["rp-brief-recovery-more", "button"], ["rp-brief-recovery-ai", "div"], ["rp-brief-recovery-ai-wait", "p"],
      ["rp-brief-recovery-ask", "button"], ["rp-brief-recovery-ai-note", "p"], ["rp-brief-recovery-hold", "p"],
      ["rp-brief-recovery-verify", "button"], ["editable-receipt-shortcut", "button"], ["inspect-coverage-repair", "button"],
      ["download-coverage-repair", "button"], ["quantity-comparison", "section"], ["quantity-comparison-heading", "h2"],
      ["rp-brief-recovery-ai-dots", "span"], ["rp-brief-recovery-ai-label", "p"], ["rp-brief-recovery-ai-text", "p"],
      ["rp-brief-recovery-ai-open", "button"]]) {
      byId[id] = make(id, tag);
    }
    byId["rp-brief-recovery-more"].setAttribute("aria-controls", "quantity-comparison");
    byId["download-coverage-repair"].disabled = recovery.downloadDisabled ?? !recovery.ready;
    byId["quantity-comparison"].hidden = recovery.comparisonHidden ?? false;
    byId["quantity-comparison"].querySelector = (selector) => (selector === "h2" ? byId["quantity-comparison-heading"] : null);
    byId["rp-brief-recovery-play"].hidden = true;
    for (const id of ["rp-brief-recovery-ai", "rp-brief-recovery-ai-wait", "rp-brief-recovery-ai-label", "rp-brief-recovery-ai-open",
      "rp-brief-recovery-ai-note"]) {
      byId[id].hidden = true;
    }
    byId["quantity-alternative"].hidden = !recovery.ready;
    byId["quantity-alternative-action"].textContent = "Keep the basket on hold until receiving verifies the lot, quantity and expiry.";
    byId["editable-receipt-shortcut"].textContent = "Test your own receipt";
    byId["editable-receipt-shortcut"].hidden = recovery.receipt !== true;
    byId["inspect-coverage-repair"].textContent = "Inspect alternative";
    byId["quantity-alternative-summary"].textContent = recovery.summary || "";
    if (recovery.plan !== undefined) byId["quantity-alternative"].setAttribute("data-plan-orders", String(recovery.plan));
    if (recovery.fefo !== undefined) byId["quantity-alternative"].setAttribute("data-fefo-orders", String(recovery.fefo));
    if (recovery.risk !== undefined) byId["quantity-alternative"].setAttribute("data-risk-delta", String(recovery.risk));
    if (recovery.originalKept !== undefined) {
      byId["quantity-alternative"].setAttribute("data-original-kept", String(recovery.originalKept));
    }
    byId["quantity-description"] = make("quantity-description", "p");
    byId["quantity-description"].textContent = recovery.description || "";
    const summaryState = recovery.state ?? (recovery.ready ? "ready" : "");
    if (summaryState) byId["quantity-alternative"].setAttribute("data-summary-state", summaryState);
  }
  if (receiving) {
    for (const [id, tag] of [["guided-receiving", "section"], ["guided-receiving-hold", "p"], ["guided-receiving-status", "p"],
      ["guided-receiving-dates", "p"], ["guided-to-simulation", "a"], ["rp-brief-receiving", "section"],
      ["rp-brief-receiving-text", "p"], ["rp-brief-receiving-source", "span"], ["rp-brief-receiving-play", "button"],
      ["rp-brief-receiving-play-label", "span"], ["rp-brief-receiving-audio-note", "span"], ["rp-brief-receiving-audio", "audio"]]) {
      byId[id] = make(id, tag);
    }
    byId["rp-brief-receiving-play"].hidden = true;
    byId["guided-receiving-hold"].textContent = "Keep the basket on hold until the arriving lot and its expiry are confirmed.";
    byId["guided-receiving-status"].textContent = receiving.status;
    byId["guided-receiving-dates"].textContent = "Ship by Dec 22, 2026. The arriving lot must expire after Jan 12, 2027.";
    byId["guided-receiving-dates"].hidden = !receiving.dates;
    byId["guided-to-simulation"].hidden = !receiving.next;
    if (receiving.next) byId["guided-to-simulation"].setAttribute("href", "/recovery.html?order_id=x&from=receiving");
    if (receiving.state) byId["guided-receiving"].setAttribute("data-coverage", receiving.state);
  }
  doc.body = new FakeElement("body", doc);
  byId["rp-brief-play"].hidden = true;
  byId["decision-section"].dataset.summaryCaseKey = caseKey;
  byId["ship-status-badge"].className = "badge badge-warn";
  byId["ship-answer"].textContent = "No, keep this basket on hold.";
  byId["plain-cause"].textContent = "The basket needs 1 unit. Other orders now hold some of the required units.";
  byId["plain-next-action"].textContent = next;
  if (lot) byId["decision-section"].dataset.lotCheckFailed = "true";
  if (modal) {
    // The decision card row lets the full analysis dialog mount, as on the page.
    const row = make("decision-top-row", "div");
    row.className = "decision-top-row";
    byId["decision-section"].querySelector = (selector) => (selector === ".decision-top-row" ? row : null);
    byId["decision-top-row"] = row;
  }

  const response = (status, type, body) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {get: (name) => (name.toLowerCase() === "content-type" ? type : null)},
    json: async () => body,
    blob: async () => body,
  });
  const fetch = (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    const call = {url, method: options.method || "GET", body, signal: options.signal};
    calls.push(call);
    if (url === "/api/summary-voices") return Promise.resolve(response(200, "application/json", voices));
    if (url === "/api/read-summary" && body?.voice === "cedar") {
      if (cedar === "defer") {
        return new Promise((resolve, reject) => {
          pending.push({call, resolve: () => resolve(response(200, "audio/wav", wave()))});
          options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), {name: "AbortError"})));
        });
      }
      if (cedar === "fail") return Promise.resolve(response(503, "application/json", {status: "summary_voice_unavailable"}));
      return Promise.resolve(response(200, "audio/wav", wave()));
    }
    if (url === "/api/read-summary") {
      if (local === "fail") return Promise.resolve(response(503, "application/json", {status: "local_unavailable"}));
      return Promise.resolve(response(200, "audio/wav", wave()));
    }
    return Promise.resolve(response(404, "application/json", {}));
  };

  const observed = [];
  class MutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(node, options) { observed.push({node, options}); }
    disconnect() {}
  }

  const context = {
    document: doc,
    fetch,
    Blob,
    Uint8Array,
    AbortController,
    URLSearchParams,
    URL: {createObjectURL: () => `blob:clip-${calls.length}`, revokeObjectURL() {}},
    MutationObserver,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    JSON,
    Array,
    Object,
    String,
    Error,
    Date,
    console,
    matchMedia: () => ({matches: true}),
    addEventListener() {},
    HolidayRushLanguage: {
      message: (node, source, values) => { node.textContent = values?.name ? source.replace("{name}", values.name) : source; },
      text: (source) => CAPTIONS[language]?.[source] || source,
      getLanguage: () => language,
      apply() {},
    },
  };
  context.globalThis = context;
  beforeRun?.(context);
  runInNewContext(script, context);

  return {
    context,
    document: doc,
    calls,
    pending,
    el: byId,
    observed,
    posts: () => calls.filter((call) => call.method === "POST"),
    cedarPosts: () => calls.filter((call) => call.method === "POST" && call.body?.voice === "cedar"),
    rerender: () => observers.forEach((observer) => observer.callback([])),
    setLanguage: (next, cause, step, answer) => {
      language = next;
      if (cause) byId["plain-cause"].textContent = cause;
      if (step) byId["plain-next-action"].textContent = step;
      if (answer) byId["ship-answer"].textContent = answer;
      for (const listener of docListeners.get("holidayrush:languagechange") || []) listener({});
    },
  };
}

test("Cedar is offered by default without any paid request until the click", async () => {
  const page = setup();
  await flush();
  const play = page.el["rp-brief-play"];
  assert.equal(play.hidden, false);
  assert.equal(play.dataset.mode, "cedar");
  assert.match(play.getAttribute("aria-description"), /AI-generated voice/);
  assert.equal(page.el["rp-brief-play-label"].textContent, "Listen");
  assert.equal(page.el["rp-brief"].dataset.audio, "cedar");
  assert.equal(page.calls.filter((call) => call.url === "/api/summary-voices").length, 1);
  assert.equal(page.posts().length, 0);

  page.rerender();
  page.setLanguage("pt-BR", "A cesta precisa de 1 unidade. Outros pedidos agora reservam parte das unidades.");
  await flush();
  page.setLanguage("en", "The basket needs 1 unit. Other orders now hold some of the required units.");
  await flush();
  assert.equal(page.posts().length, 0, "no POST on re-render or language change");
  assert.equal(page.calls.filter((call) => call.url === "/api/summary-voices").length, 1, "discovery runs once");
});

test("one click sends exactly one Cedar request, then play and pause reuse the same WAV", async () => {
  const page = setup();
  await flush();
  const play = page.el["rp-brief-play"];
  const audio = page.el["rp-brief-audio"];
  play.click();
  await flush();
  assert.equal(page.cedarPosts().length, 1);
  assert.deepEqual(Object.keys(page.cedarPosts()[0].body).sort(), ["language", "text", "voice"]);
  assert.equal(page.cedarPosts()[0].body.language, "en");
  assert.equal(audio.plays, 1);
  assert.equal(play.getAttribute("aria-pressed"), "true");
  assert.equal(page.el["rp-brief-play-label"].textContent, "Pause");

  play.click();
  assert.equal(audio.paused, true);
  assert.equal(page.el["rp-brief-play-label"].textContent, "Listen");
  play.click();
  await flush();
  assert.equal(audio.plays, 2);
  assert.equal(page.cedarPosts().length, 1, "replay reuses the ready WAV");

  // Back to a language already heard: the cached clip is reused without a new request.
  page.setLanguage("es", "La cesta necesita 1 unidad. Otros pedidos ahora reservan parte de las unidades.");
  await flush();
  assert.equal(page.el["rp-brief-play-label"].textContent, "Listen");
  assert.equal(play.dataset.clip, "");
  page.setLanguage("en", "The basket needs 1 unit. Other orders now hold some of the required units.");
  await flush();
  assert.equal(play.dataset.clip, "ready");
  play.click();
  await flush();
  assert.equal(page.cedarPosts().length, 1);
  assert.equal(page.posts().length, 1, "no local request while Cedar is offered");
});

test("a late Cedar answer for an old language or case is ignored", async () => {
  const page = setup({cedar: "defer"});
  await flush();
  const play = page.el["rp-brief-play"];
  play.click();
  await flush();
  assert.equal(play.getAttribute("aria-busy"), "true");
  assert.equal(page.el["rp-brief-play-label"].textContent, "Listen", "visible label keeps its width");
  assert.equal(page.el["rp-brief-play"].getAttribute("aria-label"), "Preparing…");
  page.setLanguage("zh-Hans", "这个礼篮需要 1 件，其他订单现在占用了部分所需库存。");
  await flush();
  assert.equal(page.pending[0].call.signal.aborted, true, "the old request is cancelled");
  page.pending[0].resolve();
  await flush();
  assert.equal(play.dataset.clip, "", "old clip not attached");
  assert.equal(page.el["rp-brief-play-label"].textContent, "Listen");
  assert.equal(page.el["rp-brief-audio"].plays, 0);

  play.click();
  await flush();
  assert.equal(page.pending[1].call.body.language, "zh-Hans");
  page.el["decision-section"].dataset.summaryCaseKey = "b".repeat(64);
  page.rerender();
  await flush();
  page.pending[1].resolve();
  await flush();
  assert.equal(play.dataset.clip, "", "clip for the previous case is ignored");
  assert.equal(page.el["rp-brief-audio"].plays, 0);
  assert.equal(page.cedarPosts().length, 2);
});

test("without Cedar on the server the local voice is labelled as local", async () => {
  for (const voices of [{available: false, voices: []}, {available: true, voices: ["marin"]}]) {
    const page = setup({voices});
    await flush();
    const play = page.el["rp-brief-play"];
    assert.equal(page.cedarPosts().length, 0);
    assert.equal(page.posts().length, 1);
    assert.equal(page.posts()[0].body.voice, undefined);
    assert.equal(play.dataset.mode, "clip");
    assert.equal(page.el["rp-brief-play-label"].textContent, "Local voice");
    assert.notEqual(page.el["rp-brief-play-label"].textContent.includes("Cedar"), true);
    assert.equal(page.el["rp-brief-audio"].plays, 0, "no autoplay");
  }
});

test("a Cedar failure keeps the text, names Cedar as unavailable and does not switch voice silently", async () => {
  const page = setup({cedar: "fail"});
  await flush();
  const play = page.el["rp-brief-play"];
  play.focus();
  play.click();
  await flush();
  assert.equal(page.cedarPosts().length, 1);
  assert.equal(page.el["rp-brief-audio-note"].textContent, "Cedar unavailable");
  assert.equal(page.el["rp-brief"].dataset.audioReason, "summary_voice_unavailable");
  assert.equal(page.el["rp-brief-play-label"].textContent, "Local voice");
  assert.equal(play.dataset.mode, "clip");
  assert.equal(page.el["rp-brief-audio"].plays, 0, "the local voice waits for its own click");
  assert.equal(page.document.activeElement, play, "keyboard focus stays on the voice button");
  assert.equal(page.el["rp-brief-text"].textContent, "Other orders now hold some of the required units.");
  play.click();
  await flush();
  assert.equal(page.el["rp-brief-audio"].plays, 1);
  assert.equal(page.cedarPosts().length, 1, "no retry of the paid voice from the local button");

  page.setLanguage("pt-BR", "A cesta precisa de 1 unidade. Outros pedidos agora reservam parte das unidades.");
  await flush();
  assert.equal(page.el["rp-brief-audio-note"].textContent, "Cedar unavailable", "a recent failure stays visible");
  assert.equal(page.cedarPosts().length, 1);
});

test("with no local audio either, the summary stays as text with the reason", async () => {
  const page = setup({cedar: "fail", local: "fail"});
  await flush();
  page.el["rp-brief-play"].click();
  await flush();
  assert.equal(page.el["rp-brief-play"].hidden, true);
  assert.equal(page.el["rp-brief-audio-note"].textContent, "Cedar unavailable");
  assert.equal(page.el["rp-brief"].dataset.audio, "cedar-unavailable");
  assert.match(page.el["rp-brief"].dataset.audioReason, /summary_voice_unavailable/);
});

// Expanded narration: "Listen" explains the decision, the verified cause and the rule's next step.
const CASE_TEXT = {
  en: ["No. Keep this basket on hold.", "The basket needs 1 unit. Other orders now hold some of the required units.",
    "Ask the supplier to confirm the arriving lot and its expiry."],
  "pt-BR": ["Não. Mantenha esta cesta retida.", "A cesta precisa de 1 unidade. Outros pedidos agora reservam parte das unidades.",
    "Peça ao fornecedor para confirmar o lote que está chegando e a validade."],
  es: ["No. Mantén esta cesta retenida.", "La cesta necesita 1 unidad. Otros pedidos ahora reservan parte de las unidades.",
    "Pide al proveedor que confirme el lote que llega y su caducidad."],
  "zh-Hans": ["不能。请继续暂缓这个礼篮。", "这个礼篮需要 1 件。其他订单现在占用了部分所需库存。", "请供应商确认到货批次及其有效期。"],
};

test("in all four languages the audio explains the cause and the next step beyond the card sentence", async () => {
  const page = setup();
  await flush();
  for (const [language, [answer, cause, step]] of Object.entries(CASE_TEXT)) {
    page.setLanguage(language, cause, step, answer);
    await flush();
    const card = page.el["rp-brief-text"].textContent;
    page.el["rp-brief-play"].click();
    await flush();
    const text = page.cedarPosts().at(-1).body.text;
    assert.equal(page.cedarPosts().at(-1).body.language, language);
    const lastCause = cause.split(/(?<=[.!?。！？])\s*/).filter(Boolean).at(-1);
    assert.equal(card, lastCause, "the card keeps only the short sentence");
    const lead = language === "zh-Hans" ? "AI-generated voice." : "AI-generated voice. ";
    assert.ok(text.startsWith(lead + answer), `${language}: AI disclosure, then the decision`);
    assert.ok(text.includes(cause.split(/(?<=[.!?。！？])\s*/)[0]), `${language}: explains the cause, not only the card line`);
    assert.ok(text.includes(step), `${language}: says the next step`);
    const caption = (CAPTIONS[language] || {})["Suggested next step"] || "Suggested next step";
    assert.ok(text.includes(caption), `${language}: next step is labelled`);
    assert.ok(Array.from(text).length > Array.from(answer + " " + card).length);
    assert.ok(Array.from(text).length <= 900);
    page.el["rp-brief-audio"].pause();
  }
  assert.equal(page.cedarPosts().length, 4, "one Cedar request per language, only on click");
});

test("repeated sentences are said once and a pending next step is not narrated", async () => {
  const page = setup({next: "Keep this basket on hold. Rebuild the pick plan from current SCO stock."});
  page.el["ship-answer"].textContent = "No. Keep this basket on hold.";
  page.rerender();
  await flush();
  page.el["rp-brief-play"].click();
  await flush();
  const text = page.cedarPosts()[0].body.text;
  assert.equal(text.split("Keep this basket on hold.").length - 1, 1);
  assert.match(text, /Suggested next step: Rebuild the pick plan from current SCO stock\.$/);

  const waiting = setup({next: "Waiting for verified next step..."});
  await flush();
  waiting.el["rp-brief-play"].click();
  await flush();
  assert.doesNotMatch(waiting.cedarPosts()[0].body.text, /Waiting|Suggested next step/);
});

test("a new verified next step replaces the old narration and its pending answer", async () => {
  const page = setup({cedar: "defer"});
  await flush();
  page.el["rp-brief-play"].click();
  await flush();
  page.el["plain-next-action"].textContent = "Retry loading the rule check before making a dispatch decision.";
  page.rerender();
  await flush();
  assert.equal(page.pending[0].call.signal.aborted, true);
  page.pending[0].resolve();
  await flush();
  assert.equal(page.el["rp-brief-play"].dataset.clip, "", "old narration is not attached");
  page.el["rp-brief-play"].click();
  await flush();
  assert.match(page.pending[1].call.body.text, /Retry loading the rule check/);
  assert.doesNotMatch(page.pending[1].call.body.text, /Ask the supplier/);
});

test("the local voice reads the same expanded narration", async () => {
  const cedarPage = setup();
  await flush();
  cedarPage.el["rp-brief-play"].click();
  await flush();
  const localPage = setup({voices: {available: false, voices: []}});
  await flush();
  assert.equal(localPage.posts().length, 1);
  assert.equal(localPage.posts()[0].body.voice, undefined);
  assert.equal("AI-generated voice. " + localPage.posts()[0].body.text, cedarPage.cedarPosts()[0].body.text,
    "same narration; only the hosted voice adds the AI disclosure");
  assert.doesNotMatch(localPage.posts()[0].body.text, /AI-generated/);
  assert.equal(localPage.el["rp-brief-audio"].plays, 0, "still no autoplay");
});

test("a long cause stays within 900 characters and keeps the card sentence and the step", async () => {
  const filler = Array.from({length: 30}, (_, i) => `Order ${i + 1} holds two units of the same stock.`).join(" ");
  const page = setup();
  page.el["plain-cause"].textContent = `${filler} Other orders now hold some of the required units.`;
  page.rerender();
  await flush();
  page.el["rp-brief-play"].click();
  await flush();
  const text = page.cedarPosts()[0].body.text;
  assert.ok(Array.from(text).length <= 900);
  assert.match(text, /Other orders now hold some of the required units\./);
  assert.match(text, /Suggested next step: Ask the supplier to confirm the arriving lot and its expiry\.$/);
  assert.doesNotMatch(text, /Order 1 holds/);
});

test("the button says only Listen and the hosted audio opens with the AI disclosure", async () => {
  const page = setup();
  await flush();
  const label = page.el["rp-brief-play-label"].textContent;
  assert.equal(label, "Listen");
  assert.doesNotMatch(label, /Cedar/);
  assert.match(page.el["rp-brief-play"].title, /AI-generated voice/, "the written disclosure stays on the control");
  page.el["rp-brief-play"].click();
  await flush();
  const text = page.cedarPosts()[0].body.text;
  assert.match(text, /^AI-generated voice\. No, keep this basket on hold\./);
  assert.ok(Array.from(text).length <= 900);
  assert.equal(page.el["rp-brief-play"].children.filter((child) => child.className === "rp-ai-dots").length, 1,
    "the AI dots live inside the Listen button");
});

test("leaving the step pauses playback, and a Cedar answer that arrives after leaving is not played", async () => {
  const page = setup();
  await flush();
  const play = page.el["rp-brief-play"];
  const audio = page.el["rp-brief-audio"];
  play.click();
  await flush();
  assert.equal(audio.paused, false);
  page.el["rp-brief"].getClientRects = () => [];
  page.rerender();
  await flush();
  assert.equal(audio.paused, true, "audio stops when the step leaves the screen");
  assert.equal(play.dataset.clip, "ready", "the ready clip is kept for later");

  const late = setup({cedar: "defer"});
  await flush();
  late.el["rp-brief-play"].click();
  await flush();
  late.el["rp-brief"].getClientRects = () => [];
  late.rerender();
  await flush();
  assert.equal(late.pending[0].call.signal.aborted, true, "the pending Cedar request is cancelled");
  assert.equal(late.el["rp-brief-play"].getAttribute("aria-busy"), null);
  late.pending[0].resolve();
  await flush();
  assert.equal(late.el["rp-brief-audio"].plays, 0, "nothing plays after leaving");
});

// IS50-LOTE-1319. Step 1 when GET /api/lot fails for the guided case: the page sets
// decision-section data-lot-check-failed="true" and removes it when a lookup starts, changes or succeeds.
const LOT_NOTE = "SCO lot could not be verified.";
const LOT_BADGE = "Lot check failed.";
const LOT_CATALOG = (() => {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  runInNewContext(readFileSync(path.join(__dirname, "../operator/messages.js"), "utf8"), sandbox);
  return sandbox.HolidayRushMessages;
})();
const LOT_LANGUAGES = ["en", "pt-BR", "es", "zh-Hans"];
const count = (text, part) => text.split(part).length - 1;
const cardText = (page) => page.cedarPosts().map((call) => call.body.text).filter((text) => !/Incoming stock|Simulation result/.test(text) && /^AI-generated voice\./.test(text));
const modalText = (page) => page.cedarPosts().map((call) => call.body.text).filter((text) => !/^AI-generated voice\./.test(text));
const setLot = (page, failed) => {
  if (failed) page.el["decision-section"].dataset.lotCheckFailed = "true";
  else delete page.el["decision-section"].dataset.lotCheckFailed;
  page.rerender();
};

function dialogParts(page) {
  const tree = (node) => [node, ...(node.children || []).filter((child) => child && typeof child === "object").flatMap(tree)];
  const panel = page.document.body.children.find((node) => node.tagName === "DIALOG");
  const nodes = panel ? tree(panel) : [];
  return {
    panel,
    source: nodes.find((node) => node.className.split(/\s+/).includes("triage-summary-voice-hint")),
    listen: nodes.find((node) => node.tagName === "BUTTON" && node.textContent === "Listen to summary"),
    trigger: tree(page.el["decision-top-row"]).find((node) => node.dataset?.triageSummary === "basket"),
  };
}

test("lot lookup failure: step 1 badge says so, the card sentence stays, and the narration says it once", async () => {
  const ok = setup();
  const failed = setup({lot: true});
  await flush();
  assert.equal(ok.el["rp-brief-source"].textContent, "Verified rule", "success unchanged");
  assert.equal(failed.el["rp-brief-source"].textContent, LOT_BADGE);
  assert.equal(failed.el["rp-brief-text"].textContent, ok.el["rp-brief-text"].textContent, "no new text on the first screen");
  for (const page of [ok, failed]) {
    page.el["rp-brief-play"].click();
    await flush();
  }
  const [good] = cardText(ok);
  const [bad] = cardText(failed);
  assert.equal(count(good, LOT_NOTE), 0, "success narration unchanged");
  assert.equal(count(bad, LOT_NOTE), 1);
  for (const kept of ["No, keep this basket on hold.", "Cause: The basket needs 1 unit.", "Suggested next step: Ask the supplier"]) {
    assert.ok(bad.includes(kept), "hold, cause and next step kept: " + kept);
  }
});

test("a late lot failure drops the old clip and pending answer, and success restores the old badge and narration", async () => {
  const page = setup();
  await flush();
  const play = page.el["rp-brief-play"];
  play.click();
  await flush();
  assert.equal(play.dataset.clip, "ready");
  const plays = page.el["rp-brief-audio"].plays;

  setLot(page, true);
  await flush();
  assert.equal(page.el["rp-brief-source"].textContent, LOT_BADGE);
  assert.notEqual(play.dataset.clip, "ready", "the success clip is not replayed after the failure");
  play.click();
  await flush();
  assert.equal(cardText(page).length, 2);
  assert.equal(count(cardText(page)[1], LOT_NOTE), 1);
  assert.equal(page.el["rp-brief-audio"].plays, plays + 1);

  setLot(page, false); // A new lookup starts or succeeds: the flag is removed.
  await flush();
  assert.equal(page.el["rp-brief-source"].textContent, "Verified rule");
  assert.equal(play.dataset.clip, "ready", "the cached success narration is back, without the lot note");
  assert.equal(cardText(page).length, 2, "no new request on the way back");

  const late = setup({cedar: "defer"});
  await flush();
  late.el["rp-brief-play"].click();
  await flush();
  setLot(late, true); // The failure arrives while the success narration is still being prepared.
  await flush();
  late.pending[0].resolve();
  await flush();
  assert.equal(late.el["rp-brief-audio"].plays, 0, "the old narration never plays");
  assert.equal(late.el["rp-brief-source"].textContent, LOT_BADGE);
});

test("lot failure badge and narration in pt-BR, es and zh-Hans come from the existing catalog keys", async () => {
  const page = setup({lot: true, beforeRun(ctx) {
    const index = () => LOT_LANGUAGES.indexOf(ctx.HolidayRushLanguage.getLanguage()) - 1;
    const base = ctx.HolidayRushLanguage.text;
    ctx.HolidayRushLanguage.text = (source) => (index() >= 0 && LOT_CATALOG[source]?.[index()]) || base(source);
    ctx.HolidayRushLanguage.message = (node, source) => { node.textContent = ctx.HolidayRushLanguage.text(source); };
  }});
  await flush();
  for (const [index, language] of LOT_LANGUAGES.entries()) {
    page.setLanguage(language);
    await flush();
    const badge = index ? LOT_CATALOG[LOT_BADGE][index - 1] : LOT_BADGE;
    const note = index ? LOT_CATALOG[LOT_NOTE][index - 1] : LOT_NOTE;
    assert.equal(page.el["rp-brief-source"].textContent, badge, language);
    page.el["rp-brief-play"].click();
    await flush();
    assert.equal(count(page.cedarPosts().at(-1).body.text, note), 1, "narration note in " + language);
  }
  assert.deepEqual([...LOT_CATALOG[LOT_BADGE]], ["Falha ao conferir lote.", "Fallo al verificar lote.", "批次核查失败。"]);
  assert.deepEqual([...LOT_CATALOG[LOT_NOTE]], ["Não foi possível verificar o lote no SCO.", "No se pudo verificar el lote en SCO.", "无法在 SCO 中核实批次。"]);
});

test("full analysis: on lot failure the source line names it, not the generic guidance, and its narration says it once", async () => {
  const page = setup({modal: true});
  await flush();
  const dialog = dialogParts(page);
  assert.ok(dialog.trigger && dialog.source, "dialog mounted");
  dialog.trigger.click();
  await flush();
  assert.equal(dialog.panel.open, true);
  assert.equal(dialog.source.textContent, "Showing guidance from the checked case.", "success unchanged");

  setLot(page, true); // The failure arrives while the dialog is open.
  await flush();
  assert.equal(dialog.source.textContent, LOT_NOTE);
  dialog.listen.click();
  await flush();
  const [text] = modalText(page);
  assert.equal(count(text, LOT_NOTE), 1);
  for (const kept of ["No, keep this basket on hold.", "The basket needs 1 unit.", "Ask the supplier to confirm"]) {
    assert.ok(text.includes(kept), "dialog keeps " + kept);
  }

  setLot(page, false);
  await flush();
  assert.equal(dialog.source.textContent, "Showing guidance from the checked case.", "back to success");
  dialog.listen.click();
  await flush();
  assert.equal(count(modalText(page).at(-1), LOT_NOTE), 0);

  const opened = setup({modal: true, lot: true}); // Failure already known when the dialog opens.
  await flush();
  const second = dialogParts(opened);
  second.trigger.click();
  await flush();
  assert.equal(second.source.textContent, LOT_NOTE);
});

test("only data-lot-check-failed=\"true\" counts, and both the card and the dialog watch that attribute", async () => {
  for (const value of ["false", "", "1", "TRUE"]) {
    const page = setup({modal: true});
    page.el["decision-section"].dataset.lotCheckFailed = value;
    page.rerender();
    await flush();
    assert.equal(page.el["rp-brief-source"].textContent, "Verified rule", JSON.stringify(value));
    const dialog = dialogParts(page);
    dialog.trigger.click();
    await flush();
    assert.equal(dialog.source.textContent, "Showing guidance from the checked case.", JSON.stringify(value));
  }
  const page = setup({modal: true});
  await flush();
  const watching = page.observed.filter(({node, options}) => node === page.el["decision-section"]
    && options.attributes && (options.attributeFilter || []).includes("data-lot-check-failed"));
  assert.equal(watching.length, 2, "card and dialog both react to the flag");
});

test("the step 2 dialog keeps its own source and narration when the lot flag is set", async () => {
  const receiving = {state: "ready", dates: true, next: true, status: "Northwind Farms expects to deliver 117 units on Dec 11, 2026. Test how this receipt would affect the basket."};
  const sources = [];
  for (const lot of [false, true]) {
    let trigger = null;
    const page = setup({modal: true, lot, receiving, beforeRun(ctx) {
      // The step 2 heading and its existing "Full analysis" button, as in triage.html.
      trigger = ctx.document.createElement("button");
      trigger.dataset.triageSummary = "receiving";
      const heading = ctx.document.createElement("h1");
      const byId = ctx.document.getElementById;
      ctx.document.getElementById = (id) => (id === "guided-receiving-heading" ? heading : byId(id));
      byId("guided-receiving").querySelector = (selector) =>
        (selector === '[data-triage-summary="receiving"]' ? trigger : null);
    }});
    await flush();
    const dialog = dialogParts(page);
    trigger.click();
    await flush();
    sources.push(dialog.source.textContent);
    if (dialog.listen && !dialog.listen.hidden) {
      dialog.listen.click();
      await flush();
      assert.equal(modalText(page).filter((text) => text.includes(LOT_NOTE)).length, 0, "no lot note in step 2 dialog");
    }
  }
  assert.ok(sources[0], "step 2 dialog opened");
  assert.equal(sources[1], sources[0]);
});
test("a failed lot lookup offers the page retry as the primary dialog action and reuses its handler", async () => {
  const page = setup({modal: true});
  const retry = page.el["btn-open-lot-check"] = page.document.createElement("button");
  retry.id = "btn-open-lot-check";
  retry.classList.add("btn-primary");
  let clicks = 0;
  retry.addEventListener("click", () => { clicks += 1; });
  const dialog = dialogParts(page);
  dialog.trigger.click();
  await flush();
  setLot(page, true);
  await flush();
  const find = (node) => node?.textContent === "Open lot check" ? node : node?.children?.map(find).find(Boolean);
  const action = find(dialog.panel);
  assert.ok(action && !action.hidden && action.classList.contains("btn-primary"));
  setLot(page, false);
  await flush();
  assert.equal(action.hidden, true, "retry disappears on recovery");
  setLot(page, true);
  await flush();
  action.click();
  assert.equal(clicks, 1);
  assert.equal(dialog.panel.open, false);
});

test("the lot flag changes nothing in step 2 or step 3", async () => {
  const receiving = {state: "ready", dates: true, next: true, status: "Northwind Farms expects to deliver 117 units on Dec 11, 2026. Test how this receipt would affect the basket."};
  const recovery = {ready: true, plan: 131, fefo: 126, risk: -22, summary: "With the same stock snapshot and simulated receipt, the RushProof plan completes 131 orders including this basket. That is 5 more than the earliest-expiry plan (FEFO), which completes 126."};
  const ok = setup({receiving, recovery});
  const failed = setup({receiving, recovery, lot: true});
  await flush();
  for (const id of ["rp-brief-receiving-source", "rp-brief-receiving-text", "rp-brief-recovery-source", "rp-brief-recovery-text"]) {
    assert.equal(failed.el[id].textContent, ok.el[id].textContent, id);
  }
});

const stepTwoText = (page) => page.cedarPosts().map((call) => call.body.text).find((text) => /Incoming stock/.test(text)) || "";

test("step 2 without an eligible shipment closes the card with the verified notice and no step 3", async () => {
  const page = setup({receiving: {state: "no-lead", dates: true, next: false,
    status: "No announced shipment can be simulated for this shortage. Step 3 is unavailable. Ask the supplier to confirm enough units can arrive by the ship date."}});
  await flush();
  assert.equal(page.el["rp-brief-receiving"].dataset.state, "ready", "not stuck loading");
  assert.equal(page.el["rp-brief-receiving-text"].textContent, "No announced shipment can be simulated for this shortage.");
  assert.equal(page.el["rp-brief-receiving-source"].textContent, "Rule · no eligible shipment");
  page.el["rp-brief-receiving-play"].click();
  await flush();
  const text = stepTwoText(page);
  assert.match(text, /Suggested next step: Step 3 is unavailable\. Ask the supplier to confirm enough units can arrive by the ship date\.$/);
  assert.doesNotMatch(text, /Test the receipt|test how this receipt/i, "no step 3 is offered");
});

test("step 2 when the shipment check fails offers the retry guidance without inventing evidence", async () => {
  const page = setup({receiving: {state: "failed", dates: false, next: false,
    status: "The shipment check could not be verified. Retry or return to the basket."}});
  await flush();
  assert.equal(page.el["rp-brief-receiving"].dataset.state, "ready");
  assert.equal(page.el["rp-brief-receiving-source"].textContent, "Check failed");
  page.el["rp-brief-receiving-play"].click();
  await flush();
  const text = stepTwoText(page);
  assert.match(text, /Incoming stock: The shipment check could not be verified\. Suggested next step: Retry or return to the basket\.$/);
  assert.doesNotMatch(text, /Ship by|expects to deliver|units/);
});

test("step 2 stays loading, with no request, while the shipment check is still running", async () => {
  const page = setup({receiving: {state: "", dates: false, next: false, status: "Checking shipments for this basket…"}});
  await flush();
  assert.equal(page.el["rp-brief-receiving"].dataset.state, "loading");
  assert.equal(page.el["rp-brief-receiving-play"].hidden, true);
  assert.equal(stepTwoText(page), "");
});

// A shipment calculation leaves the physical lot unconfirmed.
// EN source, then pt-BR, es, zh-Hans, as in the shared catalog.
const RECEIVING_BADGES = {
  "Rule · lot unconfirmed": ["Regra · lote não confirmado", "Regla · lote sin confirmar", "规则 · 批次未确认"],
  "Rule · no eligible shipment": ["Regra · sem remessa elegível", "Regla · sin envío elegible", "规则 · 无符合条件的到货"],
};
const LANGUAGES = ["en", "pt-BR", "es", "zh-Hans"];
const CATALOG = (() => {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  runInNewContext(readFileSync(path.join(__dirname, "../operator/messages.js"), "utf8"), sandbox);
  return sandbox.HolidayRushMessages;
})();
const READY_STATUS = "Northwind Farms expects to deliver 117 units on Dec 11, 2026. Test how this receipt would affect the basket.";
const CHECKING = "Checking shipments for this basket…";

// Read the integrated catalog. A missing translation must fail the test.
function translating(ctx) {
  const lang = () => ctx.HolidayRushLanguage.getLanguage();
  const translate = (source) => {
    const index = LANGUAGES.indexOf(lang()) - 1;
    if (index < 0 || !source) return source;
    const entry = CATALOG[source];
    return entry?.[index] || source;
  };
  ctx.HolidayRushLanguage.message = (node, source) => { node.textContent = translate(source); };
}

function moveTo(page, {hidden = false, state, status, next = false}) {
  const panel = page.el["guided-receiving"];
  panel.hidden = hidden;
  if (state) panel.setAttribute("data-coverage", state);
  else panel.removeAttribute("data-coverage");
  page.el["guided-receiving-status"].textContent = status;
  page.el["guided-to-simulation"].hidden = !next;
  if (next) page.el["guided-to-simulation"].setAttribute("href", "/recovery.html?order_id=x&from=receiving");
  else page.el["guided-to-simulation"].removeAttribute("href");
  page.rerender();
}

test("step 2 ready: the badge says the lot is unconfirmed, the hold warning and the next step stay", async () => {
  const page = setup({receiving: {state: "ready", dates: true, next: true, status: READY_STATUS}});
  await flush();
  assert.equal(page.el["rp-brief-receiving"].dataset.state, "ready");
  assert.equal(page.el["rp-brief-receiving-source"].textContent, "Rule · lot unconfirmed");
  assert.equal(page.el["guided-receiving-hold"].textContent, "Keep the basket on hold until the arriving lot and its expiry are confirmed.");
  assert.equal(page.el["guided-to-simulation"].hidden, false);
  assert.equal(page.el["guided-receiving-status"].textContent, READY_STATUS, "the verdict is not rewritten");
  assert.equal(page.el["rp-brief-source"].textContent, "Verified rule", "step 1 keeps its own badge");
});

test("step 2 badge follows every state change and never shows an earlier answer while loading", async () => {
  const page = setup({receiving: {state: "ready", dates: true, next: true, status: READY_STATUS}});
  await flush();
  const badge = () => page.el["rp-brief-receiving-source"].textContent;
  const card = () => page.el["rp-brief-receiving"].dataset.state;
  assert.equal(badge(), "Rule · lot unconfirmed");

  moveTo(page, {hidden: true, state: "", status: ""}); // Back to the basket.
  await flush();
  assert.deepEqual([card(), badge()], ["loading", ""]);

  moveTo(page, {state: "", status: CHECKING}); // Re-entry: the check runs again.
  await flush();
  assert.deepEqual([card(), badge()], ["loading", ""]);

  moveTo(page, {state: "failed", status: "The shipment check could not be verified. Retry or return to the basket."});
  await flush();
  assert.deepEqual([card(), badge()], ["ready", "Check failed"]);
  assert.equal(page.el["guided-to-simulation"].hidden, true, "no simulation after a failure");

  moveTo(page, {state: "", status: CHECKING}); // Retry after the failure.
  await flush();
  assert.deepEqual([card(), badge()], ["loading", ""], "loading after a failure shows no failure badge");

  moveTo(page, {state: "no-lead", status: "No announced shipment can be simulated for this shortage. Step 3 is unavailable."});
  await flush();
  assert.deepEqual([card(), badge()], ["ready", "Rule · no eligible shipment"]);
  assert.equal(page.el["guided-to-simulation"].hidden, true, "no simulation without an eligible shipment");

  moveTo(page, {state: "", status: CHECKING});
  await flush();
  moveTo(page, {state: "ready", status: READY_STATUS, next: true});
  await flush();
  assert.deepEqual([card(), badge()], ["ready", "Rule · lot unconfirmed"]);

  // A hidden step with a stale state attribute is not an answer.
  moveTo(page, {hidden: true, state: "ready", status: READY_STATUS, next: true});
  await flush();
  assert.deepEqual([card(), badge()], ["loading", ""]);
});

test("step 2 badge in pt-BR, es and zh-Hans, and a language change while loading keeps it empty", async () => {
  const page = setup({beforeRun: translating, receiving: {state: "ready", dates: true, next: true, status: READY_STATUS}});
  await flush();
  const badge = () => page.el["rp-brief-receiving-source"].textContent;
  const expected = {
    ready: ["Rule · lot unconfirmed", "Regra · lote não confirmado", "Regla · lote sin confirmar", "规则 · 批次未确认"],
    "no-lead": ["Rule · no eligible shipment", "Regra · sem remessa elegível", "Regla · sin envío elegible", "规则 · 无符合条件的到货"],
    failed: ["Check failed", ...CATALOG["Check failed"]],
  };
  const statusFor = {ready: READY_STATUS, "no-lead": "No announced shipment can be simulated for this shortage.",
    failed: "The shipment check could not be verified. Retry or return to the basket."};
  for (const [state, labels] of Object.entries(expected)) {
    moveTo(page, {state, status: statusFor[state], next: state === "ready"});
    await flush();
    for (const [index, language] of LANGUAGES.entries()) {
      page.setLanguage(language);
      await flush();
      assert.equal(badge(), labels[index], state + " in " + language);
    }
    page.setLanguage("en");
    await flush();
  }
  assert.deepEqual([...CATALOG["Check failed"]], ["Falha na verificação", "Error de comprobación", "核对失败"], "existing failure copy kept");

  moveTo(page, {state: "", status: CHECKING});
  for (const language of ["zh-Hans", "pt-BR", "en"]) {
    page.setLanguage(language);
    await flush();
    assert.equal(badge(), "", "no badge while loading in " + language);
  }
});

test("the new badges exist only in step 2: step 1 and step 3 keep theirs in every step 2 state", async () => {
  for (const state of ["ready", "no-lead", "failed", ""]) {
    const page = setup({recovery: {ready: true, plan: 131, fefo: 126, risk: -22, summary: "With the same stock snapshot and simulated receipt, the RushProof plan completes 131 orders including this basket. That is 5 more than the earliest-expiry plan (FEFO), which completes 126."},
      receiving: {state, dates: true, next: state === "ready", status: state ? READY_STATUS : CHECKING}});
    await flush();
    assert.equal(page.el["rp-brief-source"].textContent, "Verified rule", "step 1 with step 2 " + (state || "loading"));
    assert.equal(page.el["rp-brief-recovery-source"].textContent, "Simulation", "step 3 with step 2 " + (state || "loading"));
    // Steps 1 and 3 keep their constant badge while they reload, exactly as before this change.
    page.el["quantity-alternative"].removeAttribute("data-summary-state");
    page.el["decision-section"].dataset.summaryCaseKey = "";
    page.rerender();
    await flush();
    assert.equal(page.el["rp-brief-recovery"].dataset.state, "loading");
    assert.equal(page.el["rp-brief-recovery-source"].textContent, "Simulation", "step 3 loading unchanged");
    assert.equal(page.el["rp-brief-source"].textContent, "Verified rule", "step 1 loading unchanged");
  }
  const source = readFileSync(path.join(__dirname, "../operator/triage-summary.js"), "utf8");
  for (const label of Object.keys(RECEIVING_BADGES)) {
    assert.equal(source.split(label).length - 1, 1, label + " is written once");
  }
});

test("shared catalog: require step 2 badges in pt-BR, es, zh-Hans order", () => {
  for (const [key, values] of Object.entries(RECEIVING_BADGES)) {
    assert.ok(Object.hasOwn(CATALOG, key), key);
    assert.deepEqual([...CATALOG[key]], values, key);
  }
});

const stepThreeText = (page) => page.cedarPosts().map((call) => call.body.text).find((text) => /Simulation result/.test(text)) || "";

test("step 3 card states the verified totals, draws the comparison and narrates the result only on click", async () => {
  const page = setup({recovery: {ready: true, plan: 131, fefo: 126, risk: -22,
    summary: "With the same stock snapshot and simulated receipt, the RushProof plan completes 131 orders including this basket. That is 5 more than the earliest-expiry plan (FEFO), which completes 126. 22 fewer remaining units at risk than FEFO."}});
  await flush();
  assert.equal(page.el["rp-brief-recovery"].dataset.state, "ready");
  assert.equal(page.el["rp-brief-recovery-text"].textContent, "In the simulation, the RushProof plan completes 131 orders, 5 more than FEFO.");
  assert.equal(page.el["rp-brief-recovery-source"].textContent, "Simulation");
  const figure = page.el["recovery-compare"];
  assert.equal(figure.hidden, false);
  const all = (node) => [node, ...node.children.flatMap(all)];
  const texts = all(figure).map((node) => node.textContent).filter(Boolean);
  assert.ok(texts.includes("FEFO") && texts.includes("RushProof"));
  assert.ok(texts.includes("+5 orders"));
  assert.ok(texts.includes("126 orders") && texts.includes("131 orders"));
  assert.ok(texts.includes("22 fewer remaining units at risk than FEFO."));
  assert.equal(stepThreeText(page), "", "nothing paid before the click");
  page.el["rp-brief-recovery-play"].click();
  await flush();
  const text = stepThreeText(page);
  assert.match(text, /^AI-generated voice\. Simulation result: With the same stock snapshot/);
  assert.match(text, /Suggested next step: Keep the basket on hold until receiving verifies the lot, quantity and expiry\.$/);
});

test("step 3 card waits while the simulation has no verified totals", async () => {
  const page = setup({recovery: {ready: false}});
  await flush();
  assert.equal(page.el["rp-brief-recovery"].dataset.state, "loading");
  assert.equal(page.el["rp-brief-recovery-play"].hidden, true);
  assert.equal(stepThreeText(page), "");
});

test("step 3 without a comparable plan closes with the verified result and no gain chart", async () => {
  const page = setup({recovery: {ready: false, state: "no-alternative",
    description: "Keep the basket on hold. The simulated minimum (1) keeps the existing plan. The announced quantity (117) keeps the existing plan."}});
  await flush();
  assert.equal(page.el["rp-brief-recovery"].dataset.state, "ready", "not stuck loading");
  assert.equal(page.el["rp-brief-recovery"].hidden, false);
  assert.equal(page.el["rp-brief-recovery-hold"].textContent, "Keep the basket on hold.",
    "the hold leads the card so a simulated fit never reads as a release");
  assert.equal(page.el["rp-brief-recovery-hold"].hidden, false);
  assert.equal(page.el["rp-brief-recovery-text"].textContent,
    "The simulated minimum (1) keeps the existing plan. The announced quantity (117) keeps the existing plan.");
  assert.equal(page.el["rp-brief-recovery-verify"].hidden, true, "no verification action to reuse here");
  assert.equal(page.el["recovery-compare"].hidden, true, "no gain chart without a comparable plan");
  assert.equal(stepThreeText(page), "", "nothing paid on load");
  page.el["rp-brief-recovery-play"].click();
  await flush();
  const text = stepThreeText(page);
  assert.match(text, /^AI-generated voice\. Keep the basket on hold\. Simulation result: The simulated minimum/);
  assert.doesNotMatch(text, /RushProof plan completes|more than FEFO|Suggested next step/);
});

test("step 3 folds the card when the simulation fails or has no inbound context, without any request", async () => {
  for (const state of ["failed", "none"]) {
    const page = setup({recovery: {ready: false, state}});
    await flush();
    assert.equal(page.el["rp-brief-recovery"].hidden, true, state + " folds the card");
    assert.equal(page.el["rp-brief-recovery-play"].hidden, true);
    assert.equal(page.posts().filter((call) => /Simulation/.test(call.body?.text || "")).length, 0);
  }
});

test("step 3 asks the AI only from the visible action, one request in flight, and Full analysis never asks", async () => {
  const asked = [];
  let answer;
  const selected = [];
  const page = setup({recovery: {ready: true, plan: 131, fefo: 126, risk: -22, summary: "The plan completes 131 orders."},
    beforeRun: (context) => {
      context.RushProofRecoverySuggestion = (signal) => {
        asked.push(signal);
        return new Promise((resolve) => { answer = resolve; });
      };
    }});
  await flush();
  const box = page.el["rp-brief-recovery-ai"];
  const ask = page.el["rp-brief-recovery-ask"];
  assert.equal(box.hidden, false, "the optional action is visible once the facts are ready");
  assert.equal(ask.hidden, false);
  page.el["rp-brief-recovery-more"].click();
  await flush();
  assert.equal(asked.length, 0, "Full analysis opens the verified facts without asking the AI");
  ask.focus();
  ask.click();
  ask.click();
  assert.equal(asked.length, 1, "at most one request in flight");
  assert.equal(page.el["rp-brief-recovery-ai-wait"].hidden, false, "the AI dots sit next to the action");
  assert.equal(ask.getAttribute("aria-disabled"), "true");
  answer({text: () => "Inspect scenario 1 first (Minimum).", select: () => selected.push(1)});
  await flush();
  assert.equal(page.el["rp-brief-recovery-ai-wait"].hidden, true);
  assert.equal(page.el["rp-brief-recovery-ai-label"].hidden, false);
  assert.equal(page.el["rp-brief-recovery-ai-text"].textContent, "Inspect scenario 1 first (Minimum).");
  assert.equal(ask.hidden, true);
  assert.equal(page.document.activeElement, page.el["rp-brief-recovery-ai-open"], "focus moves to the new action");
  page.el["rp-brief-recovery-ai-open"].click();
  assert.deepEqual(selected, [1]);
  ask.click();
  await flush();
  assert.equal(asked.length, 1, "a checked answer is kept for this case");
});

test("step 3 keeps the facts and says so when the AI answer is a fallback or fails", async () => {
  for (const outcome of [null, "throw"]) {
    let calls = 0;
    const page = setup({recovery: {ready: true, plan: 131, fefo: 126, summary: "The plan completes 131 orders."},
      beforeRun: (context) => {
        context.RushProofRecoverySuggestion = async () => {
          calls += 1;
          if (outcome === "throw") throw new Error("offline");
          return outcome;
        };
      }});
    await flush();
    page.el["rp-brief-recovery-ask"].click();
    await flush();
    assert.equal(page.el["rp-brief-recovery-ai-note"].hidden, false, String(outcome));
    assert.equal(page.el["rp-brief-recovery-ai-text"].textContent, "");
    assert.equal(page.el["rp-brief-recovery-ai-wait"].hidden, true);
    assert.equal(page.el["rp-brief-recovery-ask"].getAttribute("aria-disabled"), null, "the action can be tried again");
    assert.equal(page.el["rp-brief-recovery-text"].textContent, "In the simulation, the RushProof plan completes 131 orders, 5 more than FEFO.");
    page.el["rp-brief-recovery-ask"].click();
    await flush();
    assert.equal(calls, 2);
  }
});

test("step 3 leads with the current hold and reuses one existing verification action", async () => {
  for (const [receipt, label] of [[true, "Test your own receipt"], [false, "Inspect alternative"]]) {
    const page = setup({recovery: {ready: true, plan: 131, fefo: 126, receipt, summary: "The plan completes 131 orders."}});
    await flush();
    assert.equal(page.el["rp-brief-recovery-hold"].textContent,
      "Keep the basket on hold until receiving verifies the lot, quantity and expiry.");
    const verify = page.el["rp-brief-recovery-verify"];
    assert.equal(verify.hidden, false);
    assert.equal(verify.textContent, label);
    let clicked = 0;
    page.el[receipt ? "editable-receipt-shortcut" : "inspect-coverage-repair"].addEventListener("click", () => { clicked += 1; });
    verify.click();
    assert.equal(clicked, 1, "the card button runs the page's own action");
    assert.equal(page.posts().length, 0, "nothing is requested");
  }
});

// IS50-PROMESSAS-2153: step 3 summary card renders the original-simulation FEFO-kept wording only
// when #quantity-alternative carries a valid data-original-kept attribute (e.g. 121 in 131 vs 126).
const ORIGINAL_BRIEF_KEY = "Original simulation: {count} orders, {gain} more than FEFO. Keeps {kept} of {fefo} FEFO orders.";

test("IS50-PROMESSAS-2153: step 3 card with data-original-kept=121 renders exact original-simulation copy without 123", async () => {
  const page = setup({recovery: {ready: true, plan: 131, fefo: 126, risk: -22, originalKept: 121, summary: "The plan completes 131 orders."}});
  await flush();
  assert.equal(page.el["rp-brief-recovery"].dataset.state, "ready");
  assert.equal(
    page.el["rp-brief-recovery-text"].textContent,
    "Original simulation: 131 orders, 5 more than FEFO. Keeps 121 of 126 FEFO orders."
  );
  assert.doesNotMatch(page.el["rp-brief-recovery-text"].textContent, /\b123\b/);
});

test("IS50-PROMESSAS-2153 negative: absent or invalid data-original-kept keeps standard step 3 card text", async () => {
  for (const originalKept of [undefined, "", "abc", "-1", "127"]) {
    const page = setup({recovery: {ready: true, plan: 131, fefo: 126, risk: -22, originalKept, summary: "The plan completes 131 orders."}});
    await flush();
    assert.equal(
      page.el["rp-brief-recovery-text"].textContent,
      "In the simulation, the RushProof plan completes 131 orders, 5 more than FEFO.",
      `originalKept=${JSON.stringify(originalKept)}`
    );
  }
});

test("IS50-PROMESSAS-2153 catalog: original-simulation brief key exists in pt-BR, es, and zh-Hans", () => {
  assert.ok(Object.hasOwn(CATALOG, ORIGINAL_BRIEF_KEY), "messages.js must define the original-simulation brief key");
  const translations = CATALOG[ORIGINAL_BRIEF_KEY];
  assert.equal(Array.isArray(translations) && translations.length, 3);
  assert.equal(new Set([ORIGINAL_BRIEF_KEY, ...translations.map((s) => s.trim())]).size, 4);
});

// IS50-TECLADO-2208: Full analysis (#rp-brief-recovery-more) routes keyboard focus to #quantity-alternative
// when the verified alternative is visible, ready, and its proof download is enabled (2 Tabs to download),
// while preserving coherent aria-controls, safe fallback without alternative, and reload state switches.
test("IS50-TECLADO-2208: Full analysis focuses #quantity-alternative with tabindex=-1 and coherent aria-controls when alternative proof is ready", async () => {
  const page = setup({recovery: {
    ready: true, plan: 131, fefo: 126, risk: -22, originalKept: 121,
    summary: "The plan completes 131 orders.",
  }});
  await flush();

  // No autofocus on load and no automatic download.
  assert.equal(page.document.activeElement, null, "no autofocus on page load");
  let downloaded = 0;
  let inspected = 0;
  page.el["download-coverage-repair"].addEventListener("click", () => { downloaded += 1; });
  page.el["inspect-coverage-repair"].addEventListener("click", () => { inspected += 1; });

  const more = page.el["rp-brief-recovery-more"];
  const alt = page.el["quantity-alternative"];
  assert.equal(more.getAttribute("aria-controls"), "quantity-alternative",
    "aria-controls must point to #quantity-alternative when verified alternative and proof are active");

  more.click();
  assert.equal(page.document.activeElement, alt,
    "Full analysis must focus the start of #quantity-alternative");
  assert.equal(alt.getAttribute("tabindex"), "-1",
    "#quantity-alternative must use programmatic tabindex=-1 (never positive)");
  assert.equal(alt.scrollCalls?.length, 1, "target region must be scrolled into view");
  assert.equal(alt.scrollCalls[0].behavior, "auto", "reduced-motion preference uses auto scroll behavior");
  assert.equal(downloaded, 0, "Full analysis must never auto-download the receipt");
  assert.equal(inspected, 0, "Full analysis must not auto-trigger Inspect alternative");
  assert.equal(page.posts().length, 0, "Full analysis must not trigger any network/AI request");
});

test("IS50-TECLADO-2208: without active alternative or enabled proof, Full analysis falls back to visible comparison and never reveals hidden/obsolete areas", async () => {
  // 1) no-alternative state with visible comparison
  const noAlt = setup({recovery: {
    ready: false, state: "no-alternative",
    description: "Keep the basket on hold. The simulated minimum fits this basket.",
    comparisonHidden: false,
  }});
  await flush();
  assert.equal(noAlt.el["rp-brief-recovery-more"].getAttribute("aria-controls"), "quantity-comparison");
  noAlt.el["rp-brief-recovery-more"].click();
  assert.equal(noAlt.document.activeElement, noAlt.el["quantity-comparison-heading"],
    "no-alternative branch focuses the visible comparison heading");
  assert.equal(noAlt.el["quantity-comparison-heading"].getAttribute("tabindex"), "-1");
  assert.equal(noAlt.el["quantity-alternative"].hidden, true, "never reveals hidden alternative");

  // 2) alternative visible and ready, but proof download is disabled -> must NOT target #quantity-alternative
  const disabledProof = setup({recovery: {
    ready: true, plan: 131, fefo: 126, risk: -22, downloadDisabled: true,
    summary: "The plan completes 131 orders.", comparisonHidden: false,
  }});
  await flush();
  assert.equal(disabledProof.el["rp-brief-recovery-more"].getAttribute("aria-controls"), "quantity-comparison",
    "disabled proof download must not advertise #quantity-alternative");
  disabledProof.el["rp-brief-recovery-more"].click();
  assert.equal(disabledProof.document.activeElement, disabledProof.el["quantity-comparison-heading"],
    "disabled proof falls back to visible comparison heading");

  // 3) both alternative and comparison hidden (dataless/obsolete) -> never reveal or focus hidden content
  const hiddenAll = setup({recovery: {
    ready: false, state: "no-alternative",
    description: "Keep the basket on hold. Waiting for comparison.",
    comparisonHidden: true,
  }});
  await flush();
  hiddenAll.el["rp-brief-recovery-more"].focus();
  hiddenAll.el["rp-brief-recovery-more"].click();
  assert.equal(hiddenAll.el["quantity-comparison"].hidden, true,
    "Full analysis must never reveal a hidden/obsolete comparison region");
  assert.equal(hiddenAll.el["quantity-alternative"].hidden, true,
    "Full analysis must never reveal a hidden alternative region");
  assert.equal(hiddenAll.document.activeElement, hiddenAll.el["rp-brief-recovery-more"],
    "focus must not move into hidden content");
});

test("IS50-TECLADO-2208: reload with state transitions keeps target, focus, aria-controls, and safe visibility coherent", async () => {
  const page = setup({recovery: {
    ready: true, plan: 131, fefo: 126, risk: -22, originalKept: 121,
    summary: "The plan completes 131 orders.", comparisonHidden: false,
  }});
  await flush();
  const more = page.el["rp-brief-recovery-more"];
  const alt = page.el["quantity-alternative"];
  const comp = page.el["quantity-comparison"];
  const compHeading = page.el["quantity-comparison-heading"];
  const dl = page.el["download-coverage-repair"];

  // Phase 1: verified alternative active
  assert.equal(more.getAttribute("aria-controls"), "quantity-alternative");
  more.click();
  assert.equal(page.document.activeElement, alt);

  // Phase 2: reload switches to no-alternative (alternative hidden, proof disabled, comparison visible)
  alt.hidden = true;
  alt.setAttribute("data-summary-state", "no-alternative");
  dl.disabled = true;
  page.el["quantity-description"].textContent = "Keep the basket on hold. Only the minimum fits.";
  comp.hidden = false;
  page.rerender();
  await flush();
  assert.equal(more.getAttribute("aria-controls"), "quantity-comparison",
    "reload to no-alternative must update aria-controls back to quantity-comparison");
  more.click();
  assert.equal(page.document.activeElement, compHeading,
    "after reload to no-alternative, Full analysis focuses visible comparison heading");
  assert.equal(alt.hidden, true);

  // Phase 3: reload fails / hides comparison -> must not reveal obsolete comparison or move focus to hidden node
  alt.setAttribute("data-summary-state", "failed");
  comp.hidden = true;
  page.rerender();
  await flush();
  more.focus();
  more.click();
  assert.equal(comp.hidden, true, "failed reload must keep hidden comparison hidden");
  assert.equal(alt.hidden, true, "failed reload must keep hidden alternative hidden");
  assert.equal(page.document.activeElement, more, "focus must not enter hidden region after failed reload");

  // Phase 4: retry succeeds with verified alternative again -> restores #quantity-alternative target
  alt.hidden = false;
  alt.setAttribute("data-summary-state", "ready");
  dl.disabled = false;
  comp.hidden = false;
  page.rerender();
  await flush();
  assert.equal(more.getAttribute("aria-controls"), "quantity-alternative",
    "recovery after reload must restore aria-controls to quantity-alternative");
  more.click();
  assert.equal(page.document.activeElement, alt,
    "recovery after reload must focus #quantity-alternative again");
});

test("IS50-TECLADO-2208 markup: #quantity-alternative precedes #quantity-comparison and reaches #download-coverage-repair in two Tabs without positive tabindex", () => {
  const html = readFileSync(path.join(__dirname, "../operator/recovery.html"), "utf8");
  const altStart = html.indexOf('id="quantity-alternative"');
  const compStart = html.indexOf('id="quantity-comparison"');
  assert.ok(altStart > 0 && compStart > altStart, "#quantity-alternative must precede #quantity-comparison in DOM order");
  const altEnd = html.indexOf("</div>", altStart);
  const altSlice = html.slice(altStart, altEnd);
  const focusables = [...altSlice.matchAll(/<(button|a|input|select|textarea)\b[^>]*id="([^"]+)"/g)].map((m) => m[2]);
  assert.deepEqual(focusables, ["inspect-coverage-repair", "download-coverage-repair"],
    "from #quantity-alternative, Tab 1 is #inspect-coverage-repair and Tab 2 is #download-coverage-repair");
  assert.doesNotMatch(altSlice, /tabindex\s*=\s*"[1-9]/i, "no positive tabindex inside #quantity-alternative");
});
