"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const script = readFileSync(path.join(__dirname, "../operator/triage-search.js"), "utf8");
const flush = () => new Promise(setImmediate);

function interpolate(source, values = {}) {
  return source.replace(/\{([A-Za-z]+)\}/g, (token, key) =>
    Object.hasOwn(values, key) ? String(values[key]) : token);
}

function mount(...responses) {
  const ordersRequested = [];
  const window = new EventTarget();
  const document = new EventTarget();
  document.activeElement = null;
  let translateText = (source) => source;

  class Element extends EventTarget {
    constructor() {
      super();
      this.children = [];
      this.attributes = new Map();
      this.value = "";
      this.hidden = true;
      this.open = false;
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    get lastElementChild() { return this.children.at(-1); }
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name); }
    focus() { document.activeElement = this; }
    showModal() { this.open = true; }
    close() {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    }
    click(properties = {}) {
      const event = Object.assign(new Event("click", {cancelable: true}), properties);
      this.dispatchEvent(event);
      return event;
    }
  }

  class CustomEvent extends Event {
    constructor(type, {detail, ...options}) {
      super(type, options);
      this.detail = detail;
    }
  }

  const nodes = new Map();
  const element = (id) => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  const lookup = element("order-lookup");
  lookup.contains = (node) => node === lookup ||
    [...nodes].some(([id, value]) => id.startsWith("lookup-") && value === node);
  const launcher = element("find-order");
  launcher.href = "/queue.html";
  element("lookup-cause").value = "all";
  Object.assign(document, {
    getElementById: element,
    querySelectorAll: (selector) => selector === "[data-order-search]" ? [launcher] : [],
    createElement: () => new Element(),
  });

  runInNewContext(script, {
    document, window, CustomEvent, AbortController, URLSearchParams,
    HolidayRushLanguage: {
      text(source, values) { return interpolate(translateText(source), values); },
      message(node, source, values) { node.textContent = interpolate(source, values); },
    },
    setTimeout: () => 1,
    clearTimeout() {},
    async fetch(url) {
      ordersRequested.push(url);
      return responses.shift();
    },
  });
  function changeLanguage(translate) {
    translateText = translate;
    document.dispatchEvent(new Event("holidayrush:languagechange"));
  }
  return {document, element, launcher, ordersRequested, window, changeLanguage};
}

function order(id) {
  return {order_id: id, cause: "allocation_competition", ship_by: "2026-12-18"};
}

function queue(...orders) {
  return {ok: true, json: async () => ({orders})};
}

function orderLinks(element) {
  return element("lookup-results").children.map((row) => row.lastElementChild);
}

test("lookup distinguishes an empty snapshot from a load error and returns focus on retry", async () => {
  const {document, element, launcher, ordersRequested} = mount({ok: false}, queue());
  const query = element("lookup-query");
  const retry = element("lookup-retry");
  assert.equal(launcher.getAttribute("aria-haspopup"), "dialog");
  assert.equal(launcher.click().defaultPrevented, true);
  assert.equal(element("order-lookup").open, true);
  assert.equal(document.activeElement, query);
  await flush();

  assert.equal(element("lookup-count").textContent, "Could not load orders. Try again.");
  assert.equal(retry.hidden, false);
  assert.deepEqual(orderLinks(element), []);

  retry.focus();
  retry.click();
  assert.equal(document.activeElement, query);
  await flush();

  assert.deepEqual(ordersRequested, ["/api/order-queue", "/api/order-queue"]);
  assert.equal(element("lookup-count").textContent, "No blocked orders returned in the current snapshot.");
  assert.equal(retry.hidden, true);
  assert.equal(element("lookup-more").hidden, true);
  assert.deepEqual(orderLinks(element), []);
});

test("more results focus the first appended order and a filter starts from the first page", async () => {
  const rows = Array.from({length: 8}, (_unused, index) => order("order-" + (index + 1)));
  const {document, element, launcher} = mount(queue(...rows));
  launcher.click();
  await flush();
  const more = element("lookup-more");
  const query = element("lookup-query");

  assert.equal(orderLinks(element).length, 6);
  assert.equal(element("lookup-count").textContent, "Showing 6 of 8");
  assert.equal(more.hidden, false);
  more.focus();
  more.click();
  const links = orderLinks(element);
  assert.equal(links.length, 8);
  assert.equal(element("lookup-count").textContent, "Showing 8 of 8");
  assert.equal(document.activeElement, links[6]);
  assert.equal(links[6].href, "/?case=order-7#triage-main");
  assert.equal(more.hidden, true);

  query.focus();
  query.value = "unknown";
  query.dispatchEvent(new Event("input"));
  assert.equal(element("lookup-count").textContent, "No orders match. Check the ID or clear the filters.");
  assert.deepEqual(orderLinks(element), []);
  element("lookup-clear").click();
  assert.equal(element("lookup-count").textContent, "Showing 6 of 8");
  assert.equal(document.activeElement, query);
});

test("keyboard activation and native navigation use the selected case URL", async () => {
  const selected = "order/1&queue#check";
  const current = queue(order("other"), order(selected));
  const {document, element, launcher, window} = mount(current, current);
  launcher.click({detail: 0});
  await flush();
  const link = orderLinks(element)[1];
  const dialog = element("order-lookup");
  const route = new URL(link.href, "http://localhost");
  assert.equal(route.searchParams.get("case"), selected);
  assert.deepEqual([...route.searchParams.keys()], ["case"]);
  assert.equal(route.hash, "#triage-main");
  assert.equal(link.getAttribute("aria-label"), "Open order " + selected + " in triage");

  const attemptedRoutes = [];
  window.addEventListener("holidayrush:open-case", (event) => attemptedRoutes.push(event.detail.href));
  link.click({metaKey: true});
  assert.deepEqual(attemptedRoutes, []);
  assert.equal(dialog.open, true);

  // Browsers expose Enter on an anchor as a click with detail zero.
  link.focus();
  assert.equal(link.click({detail: 0}).defaultPrevented, false);
  assert.deepEqual(attemptedRoutes, [link.href]);
  assert.equal(dialog.open, false);
  assert.notEqual(document.activeElement, launcher);

  launcher.click();
  await flush();
  window.addEventListener("holidayrush:open-case", (event) => event.preventDefault(), {once: true});
  const secondLink = orderLinks(element)[1];
  assert.equal(secondLink.click({detail: 0}).defaultPrevented, true);
  assert.deepEqual(attemptedRoutes, [link.href, link.href]);
});

test("reopening searches the current queue and retains the entered filter", async () => {
  let finishRefresh;
  const newer = new Promise((resolve) => { finishRefresh = resolve; });
  const {document, element, launcher, ordersRequested, window} = mount(queue(order("old-1")), newer);
  const query = element("lookup-query");
  const dialog = element("order-lookup");
  const routes = [];
  window.addEventListener("holidayrush:open-case", (event) => routes.push(event.detail.href));
  launcher.click();
  await flush();
  assert.equal(orderLinks(element).length, 1);
  query.value = "old-1";
  query.dispatchEvent(new Event("input"));
  const escape = Object.assign(new Event("keydown", {cancelable: true}), {key: "Escape"});
  query.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(dialog.open, false);
  assert.equal(document.activeElement, launcher);

  launcher.click();
  assert.equal(ordersRequested.length, 2);
  assert.deepEqual(orderLinks(element), []);
  assert.equal(query.value, "old-1");
  assert.equal(document.activeElement, query);
  query.dispatchEvent(Object.assign(new Event("keydown", {cancelable: true}), {key: "Enter"}));
  assert.deepEqual(routes, []);
  finishRefresh(queue(order("new-1")));
  await flush();
  assert.equal(element("lookup-count").textContent, "No orders match. Check the ID or clear the filters.");
  element("lookup-clear").click();
  assert.equal(orderLinks(element)[0].getAttribute("data-order-id"), "new-1");
});

test("a late close must not take focus back from the next toolbar control", async () => {
  const {document, element, launcher} = mount(queue(order("one")));
  const dialog = element("order-lookup");
  const language = element("language-trigger");
  launcher.click();
  await flush();

  // A browser restores focus immediately, then queues the close event.
  dialog.open = false;
  launcher.focus();
  language.focus();
  dialog.dispatchEvent(new Event("close"));
  assert.equal(document.activeElement, language);
});

test("a close without native focus restoration still returns to search", async () => {
  const {document, element, launcher} = mount(queue(order("one")));
  launcher.click();
  await flush();
  document.activeElement = null;
  element("order-lookup").close();
  assert.equal(document.activeElement, launcher);
});

test("focus left on the dialog itself is restored to the search trigger", async () => {
  const {document, element, launcher} = mount(queue(order("one")));
  launcher.click();
  await flush();
  const dialog = element("order-lookup");
  dialog.focus();
  dialog.close();
  assert.equal(document.activeElement, launcher);
});

test("a delayed close and queue reply cannot disrupt a newer open search", async () => {
  let finishOld;
  const old = new Promise((resolve) => { finishOld = resolve; });
  const {document, element, launcher} = mount(old, queue(order("new-1")));
  const dialog = element("order-lookup");
  launcher.click();
  dialog.open = false;
  launcher.click();
  dialog.dispatchEvent(new Event("close"));
  await flush();
  assert.equal(orderLinks(element)[0].getAttribute("data-order-id"), "new-1");
  finishOld(queue(order("old-1")));
  await flush();
  assert.equal(orderLinks(element)[0].getAttribute("data-order-id"), "new-1");
  assert.equal(document.activeElement, element("lookup-query"));
});

test("changing language updates spoken labels without replacing the selected order", async () => {
  const rows = Array.from({length: 8}, (_unused, index) => order("order-" + (index + 1)));
  const {document, element, launcher, changeLanguage} = mount(queue(...rows));
  launcher.click();
  await flush();
  element("lookup-more").click();
  const links = orderLinks(element);
  const selected = links[6];
  assert.equal(document.activeElement, selected);

  for (const translated of ["Abrir pedido {order} na triagem", "Abrir pedido {order} en triaje", "在分拣中打开订单 {order}"]) {
    changeLanguage((source) => source === "Open order {order} in triage" ? translated : source);
    assert.equal(orderLinks(element)[6], selected);
    assert.equal(orderLinks(element).length, links.length);
    assert.equal(document.activeElement, selected);
    assert.equal(selected.getAttribute("aria-label"), translated.replace("{order}", "order-7"));
  }
});

test("Enter opens an exact order from the search field and leaves partial or composed input alone", async () => {
  const {element, launcher, window} = mount(queue(order("pick-410"), order("pick-41")));
  const query = element("lookup-query");
  const dialog = element("order-lookup");
  const routes = [];
  window.addEventListener("holidayrush:open-case", (event) => routes.push(event.detail.href));
  launcher.click();
  await flush();

  function input(value) {
    query.value = value;
    query.dispatchEvent(new Event("input"));
  }

  function enter(options = {}) {
    const event = Object.assign(new Event("keydown", {cancelable: true}), {key: "Enter", ...options});
    query.dispatchEvent(event);
    return event.defaultPrevented;
  }

  input("pick-4");
  assert.equal(enter(), false);
  assert.equal(dialog.open, true);
  input(" PICK-41 ");
  assert.equal(enter({isComposing: true}), false);
  assert.equal(enter({repeat: true}), false);
  assert.equal(enter({ctrlKey: true}), false);
  assert.deepEqual(routes, []);
  assert.equal(enter(), true);
  assert.equal(dialog.open, false);
  assert.deepEqual(routes, ["/?case=pick-41#triage-main"]);
});

// IS50-BUSCA-2302: Enter on an exact, globally unique 8-hex canonical UUID prefix focuses the
// matching open link (without opening, changing URL, or closing), while blocking collisions
// (including hidden by cause filter, substring collisions, and case-insensitive duplicates).
const CASE_50E = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820";
const CASE_02A = "02a33955-8781-483d-83d5-e79a3517c07c";

function orderWithCause(id, cause = "allocation_competition") {
  return {order_id: id, cause, ship_by: "2026-12-27"};
}

function sendInput(query, value) {
  query.value = value;
  query.dispatchEvent(new Event("input"));
}

function sendEnter(query, options = {}) {
  const event = Object.assign(new Event("keydown", {cancelable: true}), {key: "Enter", ...options});
  query.dispatchEvent(event);
  return event.defaultPrevented;
}

test("IS50-BUSCA-2302: Enter on unique 8-hex canonical UUID prefix focuses open link without opening, then native Enter opens case", async () => {
  const {document, element, launcher, window} = mount(queue(
    orderWithCause(CASE_50E, "allocation_competition"),
    orderWithCause(CASE_02A, "allocation_competition"),
  ));
  const query = element("lookup-query");
  const dialog = element("order-lookup");
  const routes = [];
  window.addEventListener("holidayrush:open-case", (event) => routes.push(event.detail.href));

  launcher.click();
  await flush();
  assert.equal(document.activeElement, query);

  // Typing alone never moves focus or opens.
  sendInput(query, "  02A33955  ");
  assert.equal(document.activeElement, query, "typing 8-hex prefix must not steal focus");
  assert.equal(dialog.open, true);
  assert.deepEqual(routes, []);

  // IME, repeat, and modifier Enter are ignored.
  for (const mod of [{isComposing: true}, {keyCode: 229}, {repeat: true}, {ctrlKey: true}, {metaKey: true}, {altKey: true}, {shiftKey: true}]) {
    assert.equal(sendEnter(query, mod), false, JSON.stringify(mod));
    assert.equal(document.activeElement, query, JSON.stringify(mod));
    assert.equal(dialog.open, true, JSON.stringify(mod));
    assert.deepEqual(routes, [], JSON.stringify(mod));
  }

  // Plain Enter focuses the exact matching link without opening or closing the dialog.
  assert.equal(sendEnter(query), true, "Enter on unique 8-hex prefix must preventDefault and focus link");
  const links = orderLinks(element);
  assert.equal(links.length, 1);
  assert.equal(document.activeElement, links[0], "Enter must focus the matching open link");
  assert.equal(links[0].getAttribute("data-order-id"), CASE_02A);
  assert.equal(links[0].href, `/?case=${CASE_02A}#triage-main`);
  assert.equal(dialog.open, true, "first Enter on 8-hex prefix must keep dialog open");
  assert.deepEqual(routes, [], "first Enter on 8-hex prefix must not navigate or open automatically");

  // Second Enter on the focused link uses native link activation.
  assert.equal(links[0].click({detail: 0}).defaultPrevented, false);
  assert.equal(dialog.open, false);
  assert.deepEqual(routes, [`/?case=${CASE_02A}#triage-main`]);
});

test("IS50-BUSCA-2302 negative: hidden prefix or substring collision under cause filter blocks 8-hex Enter, and filter switch updates eligibility", async () => {
  // 1) Prefix collision hidden by cause filter
  {
    const {document, element, launcher, window} = mount(queue(
      orderWithCause(CASE_02A, "allocation_competition"),
      orderWithCause("02a33955-9999-483d-83d5-e79a3517c07c", "structural_shortage"),
    ));
    const query = element("lookup-query");
    const cause = element("lookup-cause");
    const routes = [];
    window.addEventListener("holidayrush:open-case", (event) => routes.push(event.detail.href));

    launcher.click();
    await flush();
    cause.value = "allocation_competition";
    cause.dispatchEvent(new Event("change"));
    sendInput(query, "02a33955");
    assert.equal(orderLinks(element).length, 1, "filter leaves one visible row while collision exists in loaded queue");
    assert.equal(sendEnter(query), false, "prefix collision in full queue must block 8-hex Enter even when hidden by cause filter");
    assert.equal(document.activeElement, query);
    assert.equal(element("order-lookup").open, true);
    assert.deepEqual(routes, []);
  }

  // 2) Substring collision in another order (both with cause=all and hidden by cause filter)
  {
    const {document, element, launcher, window} = mount(queue(
      orderWithCause(CASE_02A, "allocation_competition"),
      orderWithCause("11111111-2222-4333-8444-02a33955ffff", "structural_shortage"),
    ));
    const query = element("lookup-query");
    const cause = element("lookup-cause");
    const routes = [];
    window.addEventListener("holidayrush:open-case", (event) => routes.push(event.detail.href));

    launcher.click();
    await flush();
    sendInput(query, "02a33955");
    assert.equal(orderLinks(element).length, 2);
    assert.equal(sendEnter(query), false, "substring match in another order must block 8-hex Enter");
    assert.equal(document.activeElement, query);

    cause.value = "allocation_competition";
    cause.dispatchEvent(new Event("change"));
    assert.equal(orderLinks(element).length, 1);
    assert.equal(sendEnter(query), false, "substring collision hidden by cause filter must still block 8-hex Enter");
    assert.equal(document.activeElement, query);
    assert.deepEqual(routes, []);
  }

  // 3) Cause filter hiding the unique match blocks Enter; switching filter back restores focus behavior
  {
    const {document, element, launcher} = mount(queue(
      orderWithCause(CASE_02A, "allocation_competition"),
      orderWithCause(CASE_50E, "structural_shortage"),
    ));
    const query = element("lookup-query");
    const cause = element("lookup-cause");
    launcher.click();
    await flush();
    cause.value = "structural_shortage";
    cause.dispatchEvent(new Event("change"));
    sendInput(query, "02a33955");
    assert.equal(orderLinks(element).length, 0);
    assert.equal(sendEnter(query), false, "zero visible results must not preventDefault or move focus");
    assert.equal(document.activeElement, query);

    cause.value = "all";
    cause.dispatchEvent(new Event("change"));
    assert.equal(orderLinks(element).length, 1);
    assert.equal(sendEnter(query), true, "switching filter back to expose unique match enables 8-hex focus");
    assert.equal(document.activeElement, orderLinks(element)[0]);
    assert.equal(element("order-lookup").open, true);
  }
});

test("IS50-BUSCA-2302 negative: case-insensitive duplicate exact IDs block exact Enter even under cause filter, while unique exact UUID still opens", async () => {
  const {document, element, launcher, window} = mount(queue(
    orderWithCause(CASE_02A, "allocation_competition"),
    orderWithCause(CASE_02A.toUpperCase(), "structural_shortage"),
    orderWithCause(CASE_50E, "allocation_competition"),
  ));
  const query = element("lookup-query");
  const cause = element("lookup-cause");
  const dialog = element("order-lookup");
  const routes = [];
  window.addEventListener("holidayrush:open-case", (event) => routes.push(event.detail.href));

  launcher.click();
  await flush();
  cause.value = "allocation_competition";
  cause.dispatchEvent(new Event("change"));
  sendInput(query, CASE_02A);
  assert.equal(orderLinks(element).length, 1);
  assert.equal(sendEnter(query), false, "case-insensitive duplicate IDs in full queue must block exact Enter");
  assert.equal(dialog.open, true);
  assert.equal(document.activeElement, query);
  assert.deepEqual(routes, []);

  // Unique exact full UUID still opens directly on Enter.
  sendInput(query, ` ${CASE_50E.toUpperCase()} `);
  assert.equal(sendEnter(query), true, "unique exact full UUID preserves direct Enter open");
  assert.equal(dialog.open, false);
  assert.deepEqual(routes, [`/?case=${CASE_50E}#triage-main`]);
});

test("IS50-BUSCA-2302 negative: non-canonical IDs, non-8-hex, shorter/longer/internal substrings, and pre-load Enter do nothing", async () => {
  // 1) Before load finishes
  let finishLoad;
  const pending = new Promise((resolve) => { finishLoad = resolve; });
  const {document, element, launcher, window} = mount(pending);
  const query = element("lookup-query");
  const routes = [];
  window.addEventListener("holidayrush:open-case", (event) => routes.push(event.detail.href));

  launcher.click();
  sendInput(query, "02a33955");
  assert.equal(sendEnter(query), false, "Enter before queue loads must do nothing");
  assert.equal(document.activeElement, query);
  assert.deepEqual(routes, []);

  finishLoad(queue(
    orderWithCause(CASE_02A, "allocation_competition"),
    orderWithCause("deadbeef-not-a-canonical-uuid", "allocation_competition"),
  ));
  await flush();

  // 2) Non-canonical UUID with 8-hex prefix, shorter (7), longer (9), non-hex, and internal 8-hex substring
  for (const bad of ["deadbeef", "02a3395", "02a33955-", "02a339558", "02a3395g", "e79a3517"]) {
    sendInput(query, bad);
    assert.equal(sendEnter(query), false, `query=${JSON.stringify(bad)} must not focus or open`);
    assert.equal(document.activeElement, query, `query=${JSON.stringify(bad)} keeps focus on input`);
    assert.equal(element("order-lookup").open, true);
    assert.deepEqual(routes, []);
  }
});

// IS50-BUSCA-2302: the accessible name of each Open link must contain its visible label and the order ID
// in every language of the real catalog (axe label-content-name-mismatch).
test("IS50-BUSCA-2302: Open order accessible name contains the visible label and the ID in all four languages", async () => {
  const sandbox = {};
  runInNewContext(readFileSync(path.join(__dirname, "../operator/messages.js"), "utf8"), sandbox);
  const catalog = sandbox.HolidayRushMessages;
  const id = "02a33955-8781-483d-83d5-e79a3517c07c";
  const normalize = (text) => String(text).normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const {element, launcher, changeLanguage} = mount(queue(order(id)));
  launcher.click();
  await flush();
  const link = orderLinks(element)[0];
  for (const [index, lang] of ["en", "pt-BR", "es", "zh-Hans"].entries()) {
    const translate = (source) => (index === 0 ? source : catalog[source]?.[index - 1] ?? source);
    if (index) {
      assert.ok(catalog["Open order"]?.[index - 1], `${lang}: visible label translated`);
      assert.ok(catalog["Open order {order} in triage"]?.[index - 1], `${lang}: accessible name translated`);
    }
    changeLanguage(translate);
    const visible = translate("Open order");
    const name = link.getAttribute("aria-label");
    assert.ok(normalize(name).includes(normalize(visible)), `${lang}: "${name}" must contain "${visible}"`);
    assert.ok(name.includes(id), `${lang}: "${name}" must contain the order ID`);
  }
});


test("short labels retain full destinations and never hide ambiguity behind a filter", async () => {
  const ids = ["deed8888-1234-1234-1234-123456789abc", "12345678-1234-1234-1234-123456789abc", "abcdefab-1234-1234-1234-123456789abc",
    "ABCDEFAB-9999-1234-1234-123456789abc", "non-uuid"];
  const { element, launcher } = mount(queue(...ids.map(order)));
  launcher.click();
  await flush();
  const labels = () => element("lookup-results").children.map(row => row.children[0].children[0].textContent);
  assert.deepEqual(labels(), ["Order deed8888", ...ids.slice(1)]);
  assert.equal(orderLinks(element)[0].getAttribute("data-order-id"), ids[0]);
  assert.ok(orderLinks(element)[0].href.includes(ids[0]));
  const input = element("lookup-query");
  input.value = ids[2];
  input.dispatchEvent(new Event("input"));
  assert.deepEqual(labels(), [ids[2]]);
});
