"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const humidityJs = fs.readFileSync(path.join(ROOT, "operator/humidity.js"), "utf8");
const WeatherAdvisory = require(path.join(ROOT, "operator/weather-advisory.js"));

const VERIFIED_PAYLOAD = Object.freeze({
  state: "verified",
  scope: "regional_outdoor",
  warehouse_uid: "LOC-WARE-001",
  station_id: "NWS KMDT",
  observed_at_utc: "2026-12-11T15:00:00Z",
  receipt: Object.freeze({
    server_verified: true,
    proof_id: "IS50-HUMIDITY-0123456789abcdef012345",
  }),
  kpi: Object.freeze({
    server_verified: true,
    warehouse_open_advisories: 1,
    total_open_advisories: 2,
  }),
});

test("the evidence shows the qualifying interval only for a verified and consistent replay", () => {
  const weather_rule = {
    threshold_percent: 80,
    minimum_duration_minutes: 60,
    qualified_window_utc: ["2026-12-11T13:00:00Z", "2026-12-11T14:00:00Z"],
  };
  const report = { ...VERIFIED_PAYLOAD, weather_rule };
  for (const language of ["en", "pt", "es", "zh"]) {
    const rows = WeatherAdvisory.buildViewModel(report, language).evidenceRows;
    assert.match(rows.find((row) => row.key === "activation_rule").value, /80%.*60/);
    assert.ok(rows.some((row) => row.key === "qualifying_window"));
  }
  const invalid = [
    ["2026-12-11T13:30:00Z", "2026-12-11T14:00:00Z"],
    ["2026-12-11T14:00:00Z", "2026-12-11T15:30:00Z"],
  ];
  for (const qualified_window_utc of invalid) {
    const rows = WeatherAdvisory.buildViewModel({
      ...report, weather_rule: { ...weather_rule, qualified_window_utc },
    }).evidenceRows;
    assert.ok(!rows.some((row) => row.key === "activation_rule"));
  }
  const unavailable = WeatherAdvisory.buildViewModel({ ...report, state: "unavailable" });
  assert.ok(!unavailable.evidenceRows.some((row) => row.key === "qualifying_window"));
});

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createFakeDom() {
  const listenersByDoc = new Map();

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.id = "";
      this.className = "";
      this.hidden = false;
      this.type = "";
      this.textContent = "";
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
      this.parentNode = null;
    }

    get firstChild() {
      return this.children[0] || null;
    }

    setAttribute(name, value) {
      const str = String(value);
      if (name === "id") this.id = str;
      this.attributes.set(name, str);
    }

    getAttribute(name) {
      if (name === "id") return this.id || null;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    replaceChildren(...nodes) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    click() {
      const fns = this.listeners.get("click") || [];
      for (const fn of fns) fn({ target: this });
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    querySelector(selector) {
      const match = (node) => {
        if (selector.startsWith(".")) {
          const cls = selector.slice(1);
          return node.className.split(/\s+/).includes(cls);
        }
        if (selector.startsWith("#")) {
          return node.id === selector.slice(1);
        }
        return node.tagName.toLowerCase() === selector.toLowerCase();
      };
      const walk = (node) => {
        for (const child of node.children) {
          if (match(child)) return child;
          const nested = walk(child);
          if (nested) return nested;
        }
        return null;
      };
      return walk(this);
    }
  }

  const byId = new Map();
  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    addEventListener(type, fn) {
      if (!listenersByDoc.has(type)) listenersByDoc.set(type, []);
      listenersByDoc.get(type).push(fn);
    },
    dispatchEvent(type) {
      const fns = listenersByDoc.get(type) || [];
      for (const fn of fns) fn({ type });
    },
  };

  const body = doc.createElement("body");
  doc.body = body;
  doc.activeElement = body;

  const slot = doc.createElement("div");
  slot.setAttribute("id", "humidity-advisory-slot");
  byId.set("humidity-advisory-slot", slot);

  const loading = doc.createElement("p");
  loading.setAttribute("id", "humidity-loading");
  loading.hidden = false;
  byId.set("humidity-loading", loading);

  const languageSelect = doc.createElement("select");
  languageSelect.setAttribute("id", "operator-language");
  byId.set("operator-language", languageSelect);

  return { doc, slot, loading, languageSelect };
}

function createTimerController() {
  let nextId = 1;
  const active = new Map();
  let scheduledCount = 0;
  let clearedCount = 0;

  function fakeSetTimeout(fn, ms) {
    const id = nextId++;
    scheduledCount += 1;
    active.set(id, { fn, ms });
    return id;
  }

  function fakeClearTimeout(id) {
    if (active.has(id)) {
      clearedCount += 1;
      active.delete(id);
    }
  }

  function triggerAll() {
    const entries = Array.from(active.entries());
    for (const [id, entry] of entries) {
      active.delete(id);
      entry.fn();
    }
  }

  return {
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    triggerAll,
    get activeCount() {
      return active.size;
    },
    get scheduledCount() {
      return scheduledCount;
    },
    get clearedCount() {
      return clearedCount;
    },
    get lastDelayMs() {
      const entries = Array.from(active.values());
      return entries.length ? entries[entries.length - 1].ms : null;
    },
  };
}

function mountHumidityPage({ fetchImpl, initialLocale = "en" }) {
  const dom = createFakeDom();
  const timers = createTimerController();
  let currentLocale = initialLocale;
  const fetchCalls = [];

  const wrappedFetch = (url, options) => {
    fetchCalls.push({ url, options });
    return fetchImpl(url, options);
  };

  const sandbox = {
    document: dom.doc,
    fetch: wrappedFetch,
    AbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    Promise,
    WeatherAdvisory,
    HolidayRushLanguage: {
      getLanguage: () => currentLocale,
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(humidityJs, sandbox, { filename: "operator/humidity.js" });

  function changeLanguage(nextLocale) {
    currentLocale = nextLocale;
    dom.doc.dispatchEvent("holidayrush:languagechange");
  }

  return { dom, timers, fetchCalls, changeLanguage };
}

test("renders verified payload on OK response and cancels the request timer", async () => {
  const env = mountHumidityPage({
    initialLocale: "en",
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(VERIFIED_PAYLOAD),
      }),
  });

  await flushMicrotasks();

  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.fetchCalls[0].url, "/api/humidity-advisory");
  assert.equal(env.fetchCalls[0].options.cache, "no-store");
  assert.ok(env.fetchCalls[0].options.signal);
  assert.equal(env.dom.loading.hidden, true);
  assert.equal(env.timers.scheduledCount, 1);
  assert.equal(env.timers.clearedCount, 1);
  assert.equal(env.timers.activeCount, 0);

  const card = env.dom.slot.querySelector(".wa-card");
  assert.ok(card);
  assert.equal(card.getAttribute("data-wa-state"), "verified");
  assert.equal(card.getAttribute("data-wa-locale"), "en");
  assert.equal(card.getAttribute("data-wa-shows-receipt"), "true");
  assert.equal(card.getAttribute("data-wa-shows-kpi"), "true");
});

test("renders localized unavailable state on HTTP error, network failure, and invalid JSON body", async () => {
  const failures = [
    () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve(VERIFIED_PAYLOAD) }),
    () => Promise.reject(new Error("network down")),
    () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError("bad json")) }),
  ];

  for (const fetchImpl of failures) {
    const env = mountHumidityPage({ initialLocale: "pt-BR", fetchImpl });
    await flushMicrotasks();

    assert.equal(env.dom.loading.hidden, true);
    assert.equal(env.timers.activeCount, 0);
    assert.equal(env.timers.clearedCount, 1);
    const card = env.dom.slot.querySelector(".wa-card");
    assert.ok(card);
    assert.equal(card.getAttribute("data-wa-state"), "unavailable");
    assert.equal(card.getAttribute("data-wa-locale"), "pt");
  }
});

test("times out a hanging GET request, aborts it, and ignores a late response", async () => {
  const pendingFetch = createDeferred();
  const env = mountHumidityPage({
    initialLocale: "es",
    fetchImpl: () => pendingFetch.promise,
  });

  await flushMicrotasks();
  assert.equal(env.dom.loading.hidden, false);
  assert.equal(env.timers.activeCount, 1);
  assert.ok(env.timers.lastDelayMs > 0 && env.timers.lastDelayMs <= 10000);

  // Trigger timeout while GET is still pending
  env.timers.triggerAll();
  await flushMicrotasks();

  assert.equal(env.fetchCalls[0].options.signal.aborted, true);
  assert.equal(env.dom.loading.hidden, true);
  let card = env.dom.slot.querySelector(".wa-card");
  assert.ok(card);
  assert.equal(card.getAttribute("data-wa-state"), "unavailable");
  assert.equal(card.getAttribute("data-wa-locale"), "es");

  // Late response arrives after timeout: must NOT replace already-shown unavailable state
  pendingFetch.resolve({
    ok: true,
    json: () => Promise.resolve(VERIFIED_PAYLOAD),
  });
  await flushMicrotasks();

  card = env.dom.slot.querySelector(".wa-card");
  assert.equal(card.getAttribute("data-wa-state"), "unavailable");
  assert.equal(card.getAttribute("data-wa-shows-receipt"), "false");
});

test("times out a hanging response.json() body read and ignores a late body", async () => {
  const pendingBody = createDeferred();
  const env = mountHumidityPage({
    initialLocale: "zh-Hans",
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        json: () => pendingBody.promise,
      }),
  });

  await flushMicrotasks();
  // Headers arrived (200 OK), but body is still pending: timer must remain armed
  assert.equal(env.dom.loading.hidden, false);
  assert.equal(env.timers.activeCount, 1);

  env.timers.triggerAll();
  await flushMicrotasks();

  assert.equal(env.fetchCalls[0].options.signal.aborted, true);
  assert.equal(env.dom.loading.hidden, true);
  let card = env.dom.slot.querySelector(".wa-card");
  assert.ok(card);
  assert.equal(card.getAttribute("data-wa-state"), "unavailable");
  assert.equal(card.getAttribute("data-wa-locale"), "zh");

  // Late body resolves after timeout: must NOT overwrite the shown state
  pendingBody.resolve(VERIFIED_PAYLOAD);
  await flushMicrotasks();

  card = env.dom.slot.querySelector(".wa-card");
  assert.equal(card.getAttribute("data-wa-state"), "unavailable");
});

test("language change preserves open evidence and never steals focus from the language selector", async () => {
  const env = mountHumidityPage({
    initialLocale: "en",
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(VERIFIED_PAYLOAD),
      }),
  });
  await flushMicrotasks();

  const toggleBefore = env.dom.slot.querySelector(".wa-toggle");
  toggleBefore.click();
  assert.equal(toggleBefore.getAttribute("aria-expanded"), "true");
  assert.equal(env.dom.slot.querySelector(".wa-evidence").hidden, false);

  // User focuses the language selector and switches to pt-BR
  env.dom.languageSelect.focus();
  assert.equal(env.dom.doc.activeElement, env.dom.languageSelect);

  env.changeLanguage("pt-BR");

  const cardAfter = env.dom.slot.querySelector(".wa-card");
  const toggleAfter = env.dom.slot.querySelector(".wa-toggle");
  const panelAfter = env.dom.slot.querySelector(".wa-evidence");

  assert.equal(cardAfter.getAttribute("data-wa-locale"), "pt");
  assert.equal(toggleAfter.getAttribute("aria-expanded"), "true");
  assert.equal(panelAfter.hidden, false);
  assert.equal(env.dom.doc.activeElement, env.dom.languageSelect);
});

test("language change restores focus to evidence toggle ONLY when the toggle had focus before", async () => {
  const env = mountHumidityPage({
    initialLocale: "pt-BR",
    fetchImpl: () =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve(VERIFIED_PAYLOAD),
      }),
  });
  await flushMicrotasks();

  const toggle1 = env.dom.slot.querySelector(".wa-toggle");
  toggle1.focus();
  assert.equal(env.dom.doc.activeElement, toggle1);

  env.changeLanguage("es");

  const toggle2 = env.dom.slot.querySelector(".wa-toggle");
  assert.notEqual(toggle2, toggle1);
  assert.equal(env.dom.slot.querySelector(".wa-card").getAttribute("data-wa-locale"), "es");
  assert.equal(env.dom.doc.activeElement, toggle2);

  // When focus is outside the toggle (e.g. document.body), language change must not move focus to toggle
  env.dom.doc.activeElement = env.dom.doc.body;
  env.changeLanguage("en");
  assert.equal(env.dom.doc.activeElement, env.dom.doc.body);
});

test("language change while request is still pending does not render prematurely and uses new locale on settle", async () => {
  const pendingFetch = createDeferred();
  const env = mountHumidityPage({
    initialLocale: "en",
    fetchImpl: () => pendingFetch.promise,
  });

  await flushMicrotasks();
  env.dom.languageSelect.focus();
  env.changeLanguage("pt-BR");

  assert.equal(env.dom.loading.hidden, false);
  assert.equal(env.dom.slot.querySelector(".wa-card"), null);
  assert.equal(env.dom.doc.activeElement, env.dom.languageSelect);

  pendingFetch.resolve({
    ok: true,
    json: () => Promise.resolve(VERIFIED_PAYLOAD),
  });
  await flushMicrotasks();

  assert.equal(env.dom.loading.hidden, true);
  assert.equal(env.dom.slot.querySelector(".wa-card").getAttribute("data-wa-locale"), "pt");
  assert.equal(env.dom.doc.activeElement, env.dom.languageSelect);
});
