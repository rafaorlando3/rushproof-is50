const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "..", "operator", "language.js"), "utf8");
const storageKey = "holiday-rush-language";
const messages = {
  "Start here": ["Comece aqui", "Empieza aquí", "从这里开始"],
  "Order number": ["Número do pedido", "Número del pedido", "订单编号"],
  "Inspect {count} baskets": ["Inspecionar {count} cestas", "Revisar {count} cestas", "检查 {count} 个礼篮"],
};

function element(content, values = {}, childElementCount = 0) {
  const attributes = new Map(Object.entries(values));
  return {
    textContent: content,
    childElementCount,
    hasAttribute: (name) => attributes.has(name),
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    matches: (selector) => selector.split(",").some((part) => attributes.has(part.slice(1, -1))),
    querySelectorAll: () => [],
  };
}

function boot({ stored, storageAllowed = true, readyState = "complete", nodes = [] } = {}) {
  const storage = new Map(stored ? [[storageKey, stored]] : []);
  const select = { id: "operator-language", value: "en" };
  const events = [];
  const handlers = {};
  const page = {
    documentElement: { lang: "en" },
    readyState,
    getElementById: (id) => id === select.id ? select : null,
    querySelectorAll: (selector) => nodes.filter((node) => node.matches(selector)),
    addEventListener: (type, listener) => { handlers[type] = listener; },
    dispatchEvent: (event) => { events.push(event); },
  };
  const context = {
    document: page,
    HolidayRushMessages: messages,
    localStorage: {
      getItem(key) {
        if (!storageAllowed) throw new Error("Storage is disabled");
        return storage.get(key);
      },
      setItem(key, value) {
        if (!storageAllowed) throw new Error("Storage is disabled");
        storage.set(key, value);
      },
    },
    CustomEvent: class {
      constructor(type, { detail }) {
        this.type = type;
        this.detail = detail;
      }
    },
  };
  vm.runInNewContext(script, context);
  return { api: context.HolidayRushLanguage, events, page, select, storage, handlers };
}

test("English is the default and all four codes select the matching message", () => {
  const { api, page, select } = boot();
  for (const [code, sentence] of [
    ["en", "Start here"],
    ["pt-BR", "Comece aqui"],
    ["es", "Empieza aquí"],
    ["zh-Hans", "从这里开始"],
    ["en", "Start here"],
  ]) {
    assert.equal(api.setLanguage(code), true);
    assert.equal(api.getLanguage(), code);
    assert.equal(page.documentElement.lang, code);
    assert.equal(select.value, code);
    assert.equal(api.text("Start here"), sentence);
  }
  assert.equal(api.setLanguage("xx"), false);
  assert.equal(api.getLanguage(), "en");
});

test("persistent choice is applied before late static markup and still works if storage is blocked", () => {
  const title = element("Start here", { "data-i18n": "" });
  const { api, handlers, page, storage } = boot({ stored: "es", readyState: "loading", nodes: [title] });
  assert.equal(page.documentElement.lang, "es");
  assert.equal(title.textContent, "Start here");
  handlers.DOMContentLoaded();
  assert.equal(title.textContent, "Empieza aquí");
  api.setLanguage("zh-Hans");
  assert.equal(storage.get(storageKey), "zh-Hans");

  assert.equal(boot({ stored: "invalid" }).api.getLanguage(), "en");
  const blocked = boot({ stored: "pt-BR", storageAllowed: false });
  assert.equal(blocked.api.getLanguage(), "en");
  blocked.api.setLanguage("es");
  assert.equal(blocked.api.text("Start here"), "Empieza aquí");
});

test("named substitution retains identifiers and English fallback", () => {
  const { api } = boot({ stored: "zh-Hans" });
  assert.equal(api.text("Inspect  {count}\n baskets", { count: 2 }), "检查 2 个礼篮");
  assert.equal(api.text("Order {id}", { id: "SCO-PART001" }), "Order SCO-PART001");
  assert.equal(api.text("Inspect {count} baskets", {}), "检查 {count} 个礼篮");
  assert.equal(api.text("constructor"), "constructor");
});

test("marked attributes and leaf text switch reversibly without touching controls", () => {
  const note = element("  Start here\n", { "data-i18n": "" });
  const input = element("", {
    placeholder: "Order number",
    "data-i18n-placeholder": "",
    "data-i18n-aria-label": "Order number",
  });
  input.value = "SCO-PART001";
  const wrapper = element("Start here", { "data-i18n": "" }, 1);
  const unmarked = element("Start here");
  const { api, events, handlers, select } = boot({ nodes: [note, input, wrapper, unmarked] });
  select.value = "pt-BR";
  handlers.change({ target: select });
  assert.equal(note.textContent, "  Comece aqui\n");
  assert.equal(input.getAttribute("placeholder"), "Número do pedido");
  assert.equal(input.getAttribute("aria-label"), "Número do pedido");
  assert.equal(input.value, "SCO-PART001");
  assert.equal(wrapper.textContent, "Start here");
  assert.equal(unmarked.textContent, "Start here");
  assert.equal(events[0].type, "holidayrush:languagechange");
  assert.equal(events[0].detail.previousLanguage, "en");
  assert.equal(events[0].detail.language, "pt-BR");

  api.setLanguage("en");
  api.setLanguage("en");
  assert.equal(events.length, 2);
  assert.equal(note.textContent, "  Start here\n");
  assert.equal(input.getAttribute("placeholder"), "Order number");
});

test("newly inserted marked leaf text can be translated without revisiting the page", () => {
  const { api } = boot({ stored: "es" });
  const dynamic = element("", { "data-i18n": "Start here", "data-i18n-title": "Order number" });
  api.apply(dynamic);
  assert.equal(dynamic.textContent, "Empieza aquí");
  assert.equal(dynamic.getAttribute("title"), "Número del pedido");
});

test("live messages retain the latest source and parameters across language changes", () => {
  const status = element("Start here", { "data-i18n": "" });
  const { api } = boot({ nodes: [status] });
  const params = { count: 4 };
  api.message(status, "Inspect {count} baskets", params);
  params.count = 9;
  assert.equal(status.textContent, "Inspect 4 baskets");

  api.setLanguage("zh-Hans");
  assert.equal(status.textContent, "检查 4 个礼篮");
  api.message(status, "Order {id}", { id: "SCO-PART001" });
  api.setLanguage("pt-BR");
  assert.equal(status.textContent, "Order SCO-PART001");
  assert.equal(status.getAttribute("data-i18n-message"), "");
});
