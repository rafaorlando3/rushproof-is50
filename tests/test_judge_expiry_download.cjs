"use strict";
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "../judge-demo");
const raw = fs.readFileSync(path.join(root, "receipts/expiry-evidence.json"));

async function boot(badFirst = false, legacy = false) {
  const clicks = [];
  const calls = [];
  const handlers = new Map();
  const urls = [];
  function element(tag) {
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(), children: [], isConnected: true,
      setAttribute(k, v) { attrs.set(k, v); },
      getAttribute(k) { return attrs.get(k); },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(k, fn) { handlers.set(this, fn); },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; },
      remove() { this.isConnected = false; },
      click() { clicks.push([this.href, this.download]); },
    };
  }
  const host = element("section");
  const doc = {
    documentElement: { lang: "en" }, body: element("body"),
    getElementById: id => id === "expiry-compare" ? host : null,
    createElement: element,
  };
  const sandbox = {
    document: doc, crypto: webcrypto, TextDecoder, AbortSignal: legacy ? {} : AbortSignal, Blob, AbortController, setTimeout, clearTimeout,
    URL: { createObjectURL(blob) { urls.push(blob); return "blob:proof"; }, revokeObjectURL() {} },
    console: { warn() {} },
    fetch: async name => {
      if (name === "./expiry.json") return new Response(fs.readFileSync(path.join(root, name)));
      calls.push(name);
      return new Response(calls.length === 1 && badFirst ? Buffer.concat([raw, Buffer.from(" ")]) : raw);
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "expiry.js"), "utf8"), sandbox);
  await sandbox.RushProofExpiryPending;
  const all = el => [el, ...el.children.flatMap(all)];
  const get = cls => all(host).find(el => el.className === cls);
  const click = el => handlers.get(el)({preventDefault() {}});
  const button = get("exp-receipt-link");
  assert.equal(button.tagName, "BUTTON");
  assert.deepEqual(calls, []);
  return {clicks, calls, urls, button, click, get};
}

test("expiry details and download share the same verified bytes", async () => {
  const t = await boot();
  await t.click(t.get("exp-count"));
  await Promise.all([t.click(t.button), t.click(t.button)]);
  assert.deepEqual(t.calls, ["./receipts/expiry-evidence.json"]);
  assert.deepEqual(t.clicks, [["blob:proof", "expiry-evidence.json"]]);
  assert.deepEqual(Buffer.from(await t.urls[0].arrayBuffer()), raw);
});

test("a changed expiry receipt cannot be downloaded, retry can succeed", async () => {
  const t = await boot(true);
  await t.click(t.button);
  assert.equal(t.clicks.length, 0);
  assert.equal(t.urls.length, 0);
  await t.click(t.button);
  assert.equal(t.calls.length, 2);
  assert.equal(t.clicks.length, 1);
  assert.deepEqual(Buffer.from(await t.urls[0].arrayBuffer()), raw);
});

test("expiry verification and retry work without AbortSignal.timeout", async () => {
  const t = await boot(true, true);
  await t.click(t.button);
  assert.equal(t.clicks.length, 0);
  await t.click(t.button);
  assert.equal(t.calls.length, 2);
  assert.deepEqual(Buffer.from(await t.urls[0].arrayBuffer()), raw);
});
