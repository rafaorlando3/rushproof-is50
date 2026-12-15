"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const script = readFileSync(path.join(__dirname, "../operator/triage-guide.js"), "utf8");
const triage = readFileSync(path.join(__dirname, "../operator/triage.html"), "utf8");
const recovery = readFileSync(path.join(__dirname, "../operator/recovery.html"), "utf8");
const order = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820";
const secondOrder = "f810d4e2-7d40-4753-844d-f5a819a92c86";
const flush = () => new Promise(setImmediate);

function response(payload, httpStatus = 200) {
  return {ok: httpStatus === 200, json: async () => payload};
}

function deferredBody() {
  let resolve;
  const body = new Promise((done) => { resolve = done; });
  return {resolve, response: {ok: true, json: () => body}};
}

function fixture() {
  const shipment = {
    shipment_id: "shipment", purchase_order_id: "po", supplier_id: "supplier",
    supplier_name: "Supplier", eta: "2026-12-11", quantity: 117, shelf_life_verified: false,
  };
  return {
    case: {order_id: order, ship_by: "2026-12-22", expiry_cutoff_exclusive: "2027-01-12",
      required_units: 1, release_allowed: false},
    shipments: [shipment],
    simulation_available: true,
    simulation_lead: {...shipment},
  };
}

function mount({payload = fixture(), httpStatus = 200, load = () => response(payload, httpStatus),
  startHash = "#triage-main", language} = {}) {
  const elements = new Map();
  const observers = new Map();
  const requests = [];
  const signals = [];
  const windowEvents = new Map();
  const documentEvents = new Map();
  const frames = [];
  let frameId = 0;
  const location = new URL("http://127.0.0.1/?case=" + order + startHash);
  const entries = [{href: location.origin + "/", state: null}, {href: location.href, state: null}];
  let entryIndex = 1;
  let focus = null;

  function addListener(map, name, handler) {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(handler);
  }
  function dispatchAll(map, name, event = {}) {
    for (const handler of [...(map.get(name) || [])]) handler(event);
  }

  function moveHistory(offset) {
    const entry = entries[entryIndex + offset];
    if (!entry) return;
    entryIndex += offset;
    location.href = entry.href;
    dispatchAll(windowEvents, "popstate", {state: entry.state});
  }

  function runFrames(count = 4) {
    for (let i = 0; i < count; i += 1) {
      const batch = frames.splice(0, frames.length);
      for (const entry of batch) {
        if (!entry.cancelled) entry.callback(i * 16);
      }
    }
  }

  const history = {
    get state() { return entries[entryIndex].state; },
    get length() { return entries.length; },
    pushState(state, _title, href) {
      location.href = new URL(href, location.href).href;
      entries.splice(++entryIndex, entries.length, {href: location.href, state});
    },
    replaceState(state, _title, href) {
      location.href = new URL(href, location.href).href;
      entries[entryIndex] = {href: location.href, state};
    },
    back: () => moveHistory(-1),
    forward: () => moveHistory(1),
  };

  function notifyMutation(target, name) {
    const observer = observers.get(target);
    if (!observer?.options.attributes || !observer.options.attributeFilter.includes(name)) return;
    queueMicrotask(() => observer.callback([{type: "attributes", target, attributeName: name}]));
  }

  function element(id) {
    if (!elements.has(id)) {
      const attributes = new Map();
      const events = new Map();
      elements.set(id, {
        id,
        hidden: true,
        get href() { return attributes.get("href"); },
        set href(value) { this.setAttribute("href", value); },
        setAttribute(key, value) {
          attributes.set(key, value);
          notifyMutation(this, key);
        },
        removeAttribute(key) {
          if (attributes.delete(key)) notifyMutation(this, key);
        },
        getAttribute: (key) => attributes.get(key) ?? null,
        hasAttribute: (key) => attributes.has(key),
        addEventListener: (name, action) => addListener(events, name, action),
        removeEventListener(name, action) {
          const list = events.get(name);
          if (!list) return;
          const idx = list.indexOf(action);
          if (idx >= 0) list.splice(idx, 1);
        },
        click(detail = 0) { dispatchAll(events, "click", {button: 0, detail, preventDefault() {}}); },
        scrollIntoView(options) { (this.scrollCalls ||= []).push(options || {}); },
        focus() {
          focus = id;
          dispatchAll(events, "focus", {target: this});
          dispatchAll(documentEvents, "focusin", {target: this});
        },
      });
    }
    return elements.get(id);
  }
  // The opener in the rendered case is visible. A hidden mock would suppress restoration.
  element("supplier-case-link").hidden = false;
  element("supplier-case-link").href = "/suppliers.html?order_id=" + order;
  const body = {id: "", tagName: "BODY", focus() { focus = null; }};
  const requestAnimationFrame = (callback) => {
    const entry = {id: ++frameId, callback, cancelled: false};
    frames.push(entry);
    return entry.id;
  };
  const cancelAnimationFrame = (id) => {
    const entry = frames.find((item) => item.id === id);
    if (entry) entry.cancelled = true;
  };
  const context = {
    document: {
      body,
      get activeElement() { return focus ? element(focus) : body; },
      getElementById: element,
      addEventListener: (name, handler) => addListener(documentEvents, name, handler),
      removeEventListener(name, handler) {
        const list = documentEvents.get(name);
        if (!list) return;
        const idx = list.indexOf(handler);
        if (idx >= 0) list.splice(idx, 1);
      },
    },
    window: {
      location,
      history,
      requestAnimationFrame,
      cancelAnimationFrame,
      addEventListener: (name, handler) => addListener(windowEvents, name, handler),
      removeEventListener(name, handler) {
        const list = windowEvents.get(name);
        if (!list) return;
        const idx = list.indexOf(handler);
        if (idx >= 0) list.splice(idx, 1);
      },
    },
    HolidayRushLanguage: language ?? {
      message(node, source, values = {}) {
        node.textContent = source.replace(/\{(\w+)\}/g, (token, key) => values[key] ?? token);
      },
      getLanguage: () => "en",
    },
    location,
    history,
    requestAnimationFrame,
    cancelAnimationFrame,
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, options) { observers.set(target, {callback: this.callback, options}); }
    },
    async fetch(url, {signal}) {
      requests.push(url);
      signals.push(signal);
      return load(url);
    },
    AbortController, URL, URLSearchParams, Intl,
    setTimeout: () => 1,
    clearTimeout() {},
  };
  runInNewContext(script, context);
  return {context, element, requests, signals, location, history, focused: () => focus, runFrames,
    userInput: (name) => dispatchAll(documentEvents, name, {key: "Tab"}),
    fireHashChange: () => dispatchAll(windowEvents, "hashchange", {}),
    languageChange: () => dispatchAll(documentEvents, "holidayrush:languagechange", {})};
}

test("opening step two keeps the order and leaves progression as an explicit choice", async () => {
  const {element, location, requests, focused} = mount();
  assert.equal(requests.length, 0);
  element("supplier-case-link").click();
  await flush();
  assert.deepEqual(requests, ["/api/supplier-coverage?order_id=" + order]);
  assert.equal(location.searchParams.get("case"), order);
  assert.equal(location.hash, "#guided-receiving");
  assert.equal(focused(), "guided-receiving-heading");
  assert.equal(element("guided-to-simulation").href, "/recovery.html?order_id=" + order + "&from=receiving#guided-recovery");
  element("guided-back-to-basket").click();
  assert.equal(location.hash, "#triage-main");
  assert.equal(focused(), "supplier-case-link");
});

test("keyboard Back and Forward leave and resume receiving in the same held basket", async () => {
  const pending = deferredBody();
  let loads = 0;
  const {element, location, history, requests, signals, focused, languageChange} = mount({
    load: () => ++loads === 1 ? pending.response : response(fixture()),
  });
  const trigger = element("supplier-case-link");
  const panel = element("guided-receiving");
  const simulation = element("guided-to-simulation");
  const why = element("btn-show-why");
  why.addEventListener("click", () => why.setAttribute("aria-expanded", "false"));
  why.setAttribute("aria-expanded", "true");

  trigger.focus();
  trigger.click(0); // Native activation of a focused link with Enter synthesizes a click with zero detail.
  await flush();
  assert.equal(why.getAttribute("aria-expanded"), "false");
  assert.equal(focused(), "guided-receiving-heading");
  assert.equal(location.hash, "#guided-receiving");
  assert.equal(simulation.hidden, true);

  history.back(); // The browser Back command, including its keyboard shortcut.
  assert.equal(location.searchParams.get("case"), order);
  assert.equal(location.hash, "#triage-main");
  assert.equal(panel.hidden, true);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(focused(), "supplier-case-link");
  assert.equal(signals[0].aborted, true);

  why.setAttribute("aria-expanded", "true");
  history.forward();
  await flush();
  assert.equal(location.searchParams.get("case"), order);
  assert.equal(location.hash, "#guided-receiving");
  assert.equal(panel.hidden, false);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(focused(), "guided-receiving-heading");
  assert.equal(why.getAttribute("aria-expanded"), "false");
  assert.equal(simulation.hidden, false);
  assert.equal(simulation.href, "/recovery.html?order_id=" + order + "&from=receiving#guided-recovery");
  assert.equal(element("guided-supplier-details").href,
    "/suppliers.html?order_id=" + order + "&from=receiving#suppliers-main");
  assert.deepEqual(requests, Array(2).fill("/api/supplier-coverage?order_id=" + order));

  pending.resolve({...fixture(), simulation_available: false});
  languageChange();
  trigger.href = "/suppliers.html?order_id=" + order + "#suppliers-main";
  trigger.click(0);
  await flush();
  assert.equal(simulation.hidden, false);
  assert.equal(history.length, 3);
  assert.equal(requests.length, 2);

  const back = element("guided-back-to-basket");
  back.focus();
  back.click(0);
  assert.equal(focused(), "supplier-case-link");
  assert.equal(panel.hidden, true);
  assert.equal(history.length, 3);
  history.back();
  assert.equal(location.href, "http://127.0.0.1/");
});

test("a shared receiving link returns to its own basket without adding or traversing history", async () => {
  const {element, location, history, requests, focused} = mount({startHash: "#guided-receiving"});
  await flush();
  assert.equal(focused(), "guided-receiving-heading");
  assert.equal(element("guided-receiving").hidden, false);
  assert.equal(requests.length, 1);
  const back = element("guided-back-to-basket");
  back.focus();
  back.click(0);
  assert.equal(location.searchParams.get("case"), order);
  assert.equal(location.hash, "#triage-main");
  assert.equal(focused(), "decision-heading");
  assert.equal(element("decision-heading").getAttribute("aria-describedby"), "guided-decision-step");
  assert.equal(history.length, 2);
  history.back();
  assert.equal(location.href, "http://127.0.0.1/");
});

test("the focused guided headings reference the step labels and all three indicators are translated", async () => {
  assert.match(triage, /id="decision-heading"[^>]*tabindex="-1"/);
  const basket = /id="guided-decision-step"[^>]*>([^<]+)</.exec(triage);
  const receiving = /id="guided-receiving-step"[^>]*>([^<]+)</.exec(triage);
  const simulation = />(Step 3 of 3 · [^<]+)</.exec(recovery);
  assert.ok(basket && receiving && simulation);
  assert.match(triage, /id="guided-receiving-heading"[^>]*tabindex="-1"[^>]*aria-describedby="guided-receiving-step"/);
  const context = {};
  for (const asset of ["messages.js", "language.js"]) {
    runInNewContext(readFileSync(path.join(__dirname, "../operator", asset), "utf8"), context);
  }
  for (const [locale, number] of [
    ["en", (n) => "Step " + n + " of 3"],
    ["pt-BR", (n) => "Etapa " + n + " de 3"],
    ["es", (n) => "Paso " + n + " de 3"],
    ["zh-Hans", (n) => "第 " + n + " 步，共 3 步"],
  ]) {
    const language = context.HolidayRushLanguage;
    language.setLanguage(locale);
    for (const [index, marker] of [basket, receiving, simulation].entries()) {
      assert.ok(language.text(marker[1]).startsWith(number(index + 1)), locale);
    }
  }

  const {element} = mount();
  const heading = element("decision-heading");
  assert.equal(heading.getAttribute("aria-describedby"), "guided-decision-step");
  element("supplier-case-link").href = "/suppliers.html";
  await flush();
  assert.equal(heading.getAttribute("aria-describedby"), null);
});

test("a shared receiving link explains same-day and unavailable progress in every language", async () => {
  const languageContext = {};
  for (const asset of ["messages.js", "language.js"]) {
    runInNewContext(readFileSync(path.join(__dirname, "../operator", asset), "utf8"), languageContext);
  }
  const language = languageContext.HolidayRushLanguage;
  const inputs = [
    ["en", /on the ship date/, /Confirm it can arrive before dispatch/, /Step 3 tests this assumption/,
      /Step 3 is unavailable.*enough units/, /expires? after/i, /hold/],
    ["pt-BR", /na data de expedição/, /Confirme se a remessa pode chegar antes da expedição/, /A etapa 3 testa essa hipótese/,
      /etapa 3 está indisponível.*quantidade necessária/, /vencer depois/, /bloqueada/],
    ["es", /en la fecha de despacho/, /Confirma si la entrega puede llegar antes del despacho/, /El paso 3 prueba ese supuesto/,
      /paso 3 no está disponible.*unidades necesarias/, /caducar después/, /retenida/],
    ["zh-Hans", /发货当天/, /确认货件能否在发货前到达/, /第 3 步模拟这一假设/,
      /第 3 步暂不可用.*所需数量/, /有效期必须晚于/, /暂缓.*发货/],
  ];
  for (const [locale, sameDay, preDispatch, simulation, unavailable, expiry, held] of inputs) {
    language.setLanguage(locale);
    const eligible = fixture();
    eligible.shipments[0].eta = eligible.simulation_lead.eta = eligible.case.ship_by;
    const onTime = mount({payload: eligible, startHash: "#guided-receiving", language});
    await flush();
    const action = onTime.element("guided-receiving-status").textContent;
    assert.match(action, sameDay, locale);
    assert.match(action, preDispatch, locale);
    assert.match(action, simulation, locale);
    assert.match(onTime.element("guided-receiving-dates").textContent, expiry, locale);
    assert.match(language.text("Keep the basket on hold until the arriving lot and its expiry are confirmed."), held, locale);
    assert.equal(onTime.element("guided-to-simulation").href, "/recovery.html?order_id=" + order + "&from=receiving#guided-recovery");
    assert.equal(onTime.requests.length, 1, locale);

    const late = fixture();
    late.shipments[0].eta = late.simulation_lead.eta = "2026-12-23";
    const nativeView = {...late, shipments: []};
    delete nativeView.simulation_available;
    delete nativeView.simulation_lead;
    for (const payload of [late, nativeView]) {
      const inaccessible = mount({payload, startHash: "#guided-receiving", language});
      await flush();
      assert.match(inaccessible.element("guided-receiving-status").textContent, unavailable, locale);
      assert.equal(inaccessible.element("guided-basket-deadline").textContent,
        onTime.element("guided-basket-deadline").textContent, locale);
      assert.match(inaccessible.element("guided-receiving-dates").textContent, expiry, locale);
      assert.equal(inaccessible.element("guided-receiving-dates").hidden, false, locale);
      assert.equal(inaccessible.element("guided-to-simulation").hidden, true, locale);
      assert.equal(inaccessible.element("guided-to-simulation").href, undefined, locale);
      assert.equal(inaccessible.requests.length, 1, locale);
    }
  }
});

test("lead mismatch and late or invalid dates cannot offer step three", async () => {
  for (const alter of [
    (payload) => { payload.simulation_lead.shipment_id = "other-shipment"; },
    (payload) => { payload.simulation_lead.quantity -= 1; },
    (payload) => { payload.simulation_lead.eta = payload.shipments[0].eta = "2026-12-23"; },
    (payload) => { payload.simulation_lead.eta = payload.shipments[0].eta = "2026-11-31"; },
    (payload) => { payload.simulation_lead.shelf_life_verified = true; },
    (payload) => { payload.simulation_available = false; },
  ]) {
    const payload = fixture();
    alter(payload);
    const {element} = mount({payload});
    element("supplier-case-link").click();
    await flush();
    assert.equal(element("guided-to-simulation").hidden, true);
    assert.equal(element("guided-to-simulation").href, undefined);
    assert.match(element("guided-receiving-status").textContent, /No announced shipment/);
    assert.equal(element("guided-matched-shipment").hidden, true);
    assert.equal(element("guided-lead-supplier").textContent, "");
    assert.equal(element("guided-lead-shipment").textContent, "");
    assert.equal(element("guided-lead-purchase").textContent, "");
  }
});

test("invalid or failed coverage leaves the basket on hold and the tools hidden", async () => {
  for (const [change, httpStatus] of [
    [(payload) => { payload.case.order_id = "other-order"; }, 200],
    [(payload) => { payload.case.release_allowed = true; }, 200],
    [(payload) => { payload.shipments[0].shelf_life_verified = true; }, 200],
    [() => {}, 404],
  ]) {
    const payload = fixture();
    change(payload);
    const {element} = mount({payload, httpStatus});
    element("supplier-case-link").click();
    await flush();
    assert.equal(element("guided-to-simulation").hidden, true);
    assert.equal(element("guided-retry-receiving").hidden, false);
    assert.equal(element("guided-receiving-tools").hidden, true);
    assert.equal(element("guided-matched-shipment").hidden, true);
    assert.equal(element("guided-lead-shipment").textContent, "");
    assert.match(element("guided-receiving-status").textContent, /could not be verified/);
  }
});

test("an href change invalidates the pending basket even when its HTTP body finishes last", async () => {
  const oldRead = deferredBody();
  const newRead = deferredBody();
  const {element, location, requests, signals} = mount({
    load: (url) => new URL(url, "http://127.0.0.1").searchParams.get("order_id") === order
      ? oldRead.response : newRead.response,
  });
  const trigger = element("supplier-case-link");
  const panel = element("guided-receiving");
  const tools = element("guided-receiving-tools");
  const next = element("guided-to-simulation");

  trigger.click();
  await flush();
  assert.equal(panel.hidden, false);
  assert.match(element("guided-receiving-status").textContent, /Checking shipments/);

  location.searchParams.set("case", secondOrder);
  trigger.href = "/suppliers.html?order_id=" + secondOrder;
  await flush(); // Deliver the observed href mutation before opening the new basket.
  assert.equal(signals[0].aborted, true);
  assert.equal(panel.hidden, true);
  assert.equal(next.href, undefined);

  trigger.click();
  await flush();
  assert.equal(tools.hidden, true);
  assert.deepEqual(requests, [order, secondOrder].map((id) => "/api/supplier-coverage?order_id=" + id));

  const newPayload = fixture();
  newPayload.case.order_id = secondOrder;
  newPayload.case.required_units = 4;
  Object.assign(newPayload.shipments[0], {
    supplier_name: "Second Supplier", shipment_id: "second-shipment", purchase_order_id: "second-po", quantity: 73,
  });
  newPayload.simulation_lead = {...newPayload.shipments[0]};
  newRead.resolve(newPayload);
  await flush();

  const nextHref = "/recovery.html?order_id=" + secondOrder + "&from=receiving#guided-recovery";
  assert.equal(location.searchParams.get("case"), secondOrder);
  assert.equal(location.hash, "#guided-receiving");
  assert.equal(tools.hidden, false);
  assert.equal(element("guided-matched-shipment").hidden, false);
  assert.equal(element("guided-shortage-quantity").textContent, "4");
  assert.equal(element("guided-lead-supplier").textContent, "Second Supplier");
  // Record IDs show as a short code; the full ID stays in the tooltip.
  assert.equal(element("guided-lead-shipment").textContent, "second-s");
  assert.equal(element("guided-lead-shipment").title, "second-shipment");
  assert.equal(element("guided-lead-purchase").textContent, "second-p");
  assert.equal(element("guided-lead-purchase").title, "second-po");
  assert.equal(next.href, nextHref);

  // Deliver the old body even after abort to exercise the app's stale response guard.
  oldRead.resolve(fixture());
  await flush();
  assert.equal(next.href, nextHref);
  assert.equal(next.hidden, false);
  assert.equal(element("guided-lead-shipment").title, "second-shipment");
  assert.match(element("guided-receiving-status").textContent, /Second Supplier expects to deliver 73 units/);
});

test("returning to the basket before the HTTP body finishes prevents late evidence", async () => {
  const pending = deferredBody();
  const {element, location, signals, focused} = mount({load: () => pending.response});
  const trigger = element("supplier-case-link");
  const panel = element("guided-receiving");
  const tools = element("guided-receiving-tools");
  trigger.click();
  await flush();
  assert.equal(panel.hidden, false);
  assert.equal(tools.hidden, true);

  element("guided-back-to-basket").click();
  assert.equal(signals[0].aborted, true);
  assert.equal(location.searchParams.get("case"), order);
  assert.equal(location.hash, "#triage-main");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(focused(), "supplier-case-link");

  pending.resolve(fixture());
  await flush();
  assert.equal(panel.hidden, true);
  assert.equal(tools.hidden, true);
  assert.equal(element("guided-matched-shipment").hidden, true);
  assert.equal(element("guided-lead-supplier").textContent, "");
  assert.equal(element("guided-lead-shipment").textContent, "");
  assert.equal(element("guided-to-simulation").hidden, true);
  assert.equal(element("guided-to-simulation").href, undefined);
  assert.equal(focused(), "supplier-case-link");
});

test("the timeline describes ETAs as expected and keeps ship-date arrivals apart from earlier ones", async () => {
  const sameDay = fixture();
  sameDay.case.ship_by = "2026-12-11";
  sameDay.shipments.push({...sameDay.shipments[0], shipment_id: "other-same", purchase_order_id: "po-same", eta: "2026-12-11"});
  const {element} = mount({payload: sameDay});
  await flush();
  element("supplier-case-link").click();
  await flush();
  await flush();
  const timeline = element("guided-timeline");
  const summary = timeline.getAttribute("data-summary") || "";
  assert.match(summary, /is expected on the ship date/);
  assert.match(summary, /Confirm it arrives before dispatch/);
  assert.doesNotMatch(summary, /Supplier arrives|0 days before/);
  assert.doesNotMatch(timeline.getAttribute("data-caption") || "", /before the ship date/,
    "a shipment due on the ship date is not announced as earlier");
  assert.match(timeline.getAttribute("data-caption") || "", /1 more are expected on the ship date/);
});

test("the step 2 AI suggestion names only a verified, loaded shipment", async () => {
  const answers = [];
  const {context, element, requests} = mount({
    load: (url) => url === "/api/step-suggestion" ? response(answers.shift()) : response(fixture()),
  });
  assert.equal(await context.RushProofReceivingSuggestion(), null, "nothing before the shipments load");
  element("supplier-case-link").click();
  await flush();
  const live = {mode: "live", step: "receiving", order_id: order, action_id: "shipment", candidate_ids: ["shipment"]};
  answers.push(live);
  const suggestion = await context.RushProofReceivingSuggestion();
  assert.equal(suggestion.text(), "Confirm shipment shipment from Supplier first: expected Dec 11, 117 units.");
  assert.equal(requests.filter((url) => url === "/api/step-suggestion").length, 1);
  for (const forged of [{...live, mode: "fallback"}, {...live, action_id: "other", candidate_ids: ["other"]},
    {...live, candidate_ids: []}, {...live, order_id: "another-order"}]) {
    answers.push(forged);
    assert.equal(await context.RushProofReceivingSuggestion(), null, JSON.stringify(forged));
  }
});

test("the visible deadline in the receipt timeline is exclusive, just like the spoken warning", async () => {
  const {context, element} = mount();
  const makeNode = () => ({
    children: [], setAttribute() {},
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.append(item); return item; },
    get firstChild() { return this.children[0]; },
  });
  context.document.createElement = context.document.createElementNS = makeNode;
  const timeline = element("guided-timeline");
  timeline.children = [];
  timeline.appendChild = item => { timeline.children.push(item); return item; };
  element("supplier-case-link").click();
  await flush();
  const facts = timeline.children.find(node => node.className === "rp-tl-facts");
  assert.ok(facts, "the chart rendered its labels");
  const [, label, date] = facts.children[2].children;
  assert.equal(label.textContent, "Must expire after");
  assert.equal(date.textContent, "Jan 12");
  assert.match(timeline.getAttribute("data-summary"), /must expire after Jan 12/);
});

// IS50-ORIENTACAO-2139: 409 supplier_history_unverified contract in step 2 (triage-guide.js).
const UNVERIFIED_HISTORY_COPY =
  "Supplier history could not be verified. Keep this basket on hold and ask the planner to check delivery records.";

test("IS50-ORIENTACAO-2139: 409 supplier_history_unverified shows exact hold guidance, keeps data-coverage failed, and recovers on next valid lookup", async () => {
  let calls = 0;
  const {element} = mount({
    load: () => {
      calls += 1;
      if (calls === 1) {
        const body = JSON.stringify({status: "supplier_history_unverified"});
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => JSON.parse(body),
          text: async () => body,
        });
      }
      return response(fixture());
    },
  });

  element("supplier-case-link").click();
  await flush();
  assert.equal(element("guided-receiving-status").textContent, UNVERIFIED_HISTORY_COPY);
  assert.equal(element("guided-receiving").getAttribute("data-coverage"), "failed");
  assert.equal(element("guided-to-simulation").hidden, true);
  assert.equal(element("guided-matched-shipment").hidden, true);

  // Reopening the same step focuses its heading. Retry runs a fresh check.
  element("supplier-case-link").click();
  assert.equal(calls, 1);
  assert.equal(element("guided-retry-receiving").hidden, false);
  element("guided-retry-receiving").click();
  await flush();
  assert.equal(calls, 2);
  assert.notEqual(element("guided-receiving-status").textContent, UNVERIFIED_HISTORY_COPY);
  assert.equal(element("guided-to-simulation").hidden, false);
});

test("IS50-ORIENTACAO-2139: non-matching 409, non-JSON 409, or 503 with same status keeps generic failure and never echoes raw text", async () => {
  const cases = [
    ["409 other status", 409, JSON.stringify({status: "other_conflict", detail: "RAW_SECRET_TEXT"})],
    ["409 ambiguous body", 409, JSON.stringify({status: "supplier_history_unverified", detail: "untrusted"})],
    ["409 invalid json", 409, "RAW_NON_JSON_BODY"],
    ["503 same status", 503, JSON.stringify({status: "supplier_history_unverified"})],
    ["404 not found", 404, JSON.stringify({status: "order_view_not_found"})],
  ];
  for (const [label, httpStatus, bodyText] of cases) {
    const {element} = mount({
      load: () => Promise.resolve({
        ok: false,
        status: httpStatus,
        text: async () => bodyText,
        json: async () => JSON.parse(bodyText),
      }),
    });
    element("supplier-case-link").click();
    await flush();
    const statusText = element("guided-receiving-status").textContent;
    assert.equal(element("guided-receiving").getAttribute("data-coverage"), "failed", label);
    assert.notEqual(statusText, UNVERIFIED_HISTORY_COPY, `${label}: must not show 409 history copy`);
    assert.doesNotMatch(statusText, /RAW_SECRET_TEXT|RAW_NON_JSON_BODY/, `${label}: must not echo raw server body`);
  }
});

test("IS50-ORIENTACAO-2139: shared 409 guidance is localized in pt-BR, es, and zh-Hans via catalog", () => {
  const languageContext = {};
  for (const asset of ["messages.js", "language.js"]) {
    runInNewContext(readFileSync(path.join(__dirname, "../operator", asset), "utf8"), languageContext);
  }
  const catalog = languageContext.HolidayRushMessages;
  assert.ok(Object.hasOwn(catalog, UNVERIFIED_HISTORY_COPY), "messages.js must define the shared 409 key");
  const translations = catalog[UNVERIFIED_HISTORY_COPY];
  assert.equal(Array.isArray(translations) && translations.length, 3, "pt-BR, es, zh-Hans translations required");
  assert.equal(new Set([UNVERIFIED_HISTORY_COPY, ...translations.map((s) => s.trim())]).size, 4, "4 distinct locale strings");
});

// IS50-LEITURA-2228: returning from step 2 (#guided-receiving) to #triage-main in the same basket
// must survive late native fragment focus on #triage-main after popstate (before hashchange / rAF),
// while respecting user-moved focus, order switches, re-entry to step 2, and direct return without origin.
test("IS50-LEITURA-2228: returning by button or browser Back restores #supplier-case-link even after late native #triage-main focus", async () => {
  for (const via of ["button", "history"]) {
    const {element, location, history, focused, fireHashChange, runFrames} = mount();
    const trigger = element("supplier-case-link");
    trigger.focus();
    trigger.click(0);
    await flush();
    assert.equal(location.hash, "#guided-receiving");
    assert.equal(focused(), "guided-receiving-heading");

    if (via === "button") {
      element("guided-back-to-basket").focus();
      element("guided-back-to-basket").click(0);
    } else {
      history.back();
    }
    assert.equal(location.hash, "#triage-main", via);
    // Simulate Chromium/WebKit applying native #triage-main fragment focus right after popstate,
    // before hashchange and animation frames run.
    element("triage-main").focus();
    fireHashChange();
    runFrames(4);
    await flush();

    assert.equal(element("guided-receiving").hidden, true, via);
    assert.equal(trigger.getAttribute("aria-expanded"), "false", via);
    assert.equal(focused(), "supplier-case-link",
      `${via}: focus must return to #supplier-case-link after late native #triage-main focus`);
    assert.equal(history.length, 3, `${via}: must not duplicate history entries`);

    // Pressing Enter again on the restored control reopens step 2 cleanly.
    trigger.click(0);
    await flush();
    assert.equal(location.hash, "#guided-receiving", via);
    assert.equal(focused(), "guided-receiving-heading", via);
  }
});

test("IS50-LEITURA-2228: if the user moves focus before the deferred callback, returning does not steal focus", async () => {
  const {element, focused, fireHashChange, runFrames} = mount();
  element("supplier-case-link").click(0);
  await flush();

  element("guided-back-to-basket").click(0);
  // Late fragment focus happens, then the user actively moves focus to another basket control.
  element("triage-main").focus();
  element("btn-show-why").focus();
  fireHashChange();
  runFrames(4);
  await flush();

  assert.equal(focused(), "btn-show-why",
    "deferred restoration must not steal focus once the user focused another control");
});

test("IS50-LEITURA-2228: switching basket order or re-entering step 2 before the deferred callback cancels restoration", async () => {
  // 1) Order changes before deferred callback runs
  const switched = mount();
  switched.element("supplier-case-link").click(0);
  await flush();
  switched.element("guided-back-to-basket").click(0);
  switched.location.searchParams.set("case", secondOrder);
  switched.element("supplier-case-link").href = "/suppliers.html?order_id=" + secondOrder;
  await flush();
  // Let the old fragment land only after the order changed, before any pending frame.
  switched.element("triage-main").focus();
  switched.fireHashChange();
  switched.runFrames(4);
  await flush();
  assert.notEqual(switched.focused(), "supplier-case-link",
    "stale return callback from the previous order must not focus #supplier-case-link after order switch");

  // 2) Operator advances back into step 2 (history.forward) before deferred callback runs
  const reentered = mount();
  reentered.element("supplier-case-link").click(0);
  await flush();
  reentered.history.back();
  reentered.element("triage-main").focus();
  reentered.history.forward();
  await flush();
  reentered.fireHashChange();
  reentered.runFrames(4);
  await flush();
  assert.equal(reentered.element("guided-receiving").hidden, false);
  assert.equal(reentered.location.hash, "#guided-receiving");
  assert.equal(reentered.focused(), "guided-receiving-heading",
    "stale return callback must not pull focus back out of step 2 after Forward");
});

test("IS50-LEITURA-2228: direct step 2 link without basket origin keeps #decision-heading focus and does not alter history", async () => {
  const {element, location, history, focused, fireHashChange, runFrames} = mount({startHash: "#guided-receiving"});
  await flush();
  assert.equal(focused(), "guided-receiving-heading");

  element("guided-back-to-basket").focus();
  element("guided-back-to-basket").click(0);
  fireHashChange();
  runFrames(4);
  await flush();

  assert.equal(location.hash, "#triage-main");
  assert.equal(focused(), "decision-heading", "direct return without origin focuses #decision-heading");
  assert.equal(history.length, 2, "must not push or traverse history on direct return");
});

test("IS50-LEITURA-2228: keyboard or pointer input ends pending focus recovery", async () => {
  for (const action of ["keydown", "pointerdown"]) {
    const {element, history, userInput, focused, runFrames} = mount();
    element("supplier-case-link").click();
    await flush();
    history.back();
    userInput(action);
    element("triage-main").focus();
    runFrames();
    assert.equal(focused(), "triage-main", action);
  }
});
