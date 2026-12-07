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
