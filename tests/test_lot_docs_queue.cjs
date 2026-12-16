"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "../operator/lot-docs.js"), "utf8");
const early = "2026-12-13";
const late = "2026-12-14";
const tick = () => new Promise(setImmediate);

// Drive the real request and validation code, stopping just before DOM rendering.
function fixture(overrides = {}) {
  const calls = [];
  const seen = [];
  const ctx = {
    document: { getElementById: () => ({}) },
    setTimeout, clearTimeout, AbortController, URLSearchParams,
    record(view) { seen.push(view); },
    fetch(url, opts) {
      const params = Object.fromEntries(new URL(url, "http://localhost").searchParams);
      return new Promise((resolve, reject) => {
        opts.signal.addEventListener("abort", () => reject(new Error("aborted")));
        calls.push({
          day: params.ship_by,
          finish(status = 200, extra = {}) {
            const old = params.ship_by === early;
            const body = { ...params, status: "eligible", lot_id: old ? "A" : "B",
              expires_on: old ? "2027-01-04" : "2027-01-14",
              cutoff_exclusive: old ? "2027-01-03" : "2027-01-04",
              quantity: old ? 93 : 50, ...extra };
            resolve({ status, text: async () => JSON.stringify(body) });
          },
        });
      });
    },
  };
  Object.assign(ctx, overrides);
  runInNewContext(source.replace("  init();", `
    render = () => record(state.view);
    globalThis.api = { state, send, previousEvidence,
      failRead() { currentQuery = () => { throw new Error("read fault"); }; },
      failValidation() { validAnswer = () => { throw new Error("validation fault"); }; },
      failRender() { render = () => { throw new Error("render fault"); }; },
    };
  `), ctx);
  const { state, send, previousEvidence } = ctx.api;
  state.selection = { sku: "PART004", warehouse: "LOC-WARE-001", as_of: "2026-12-11", ship_by: early };
  state.params = new Map(Object.entries(state.selection).map(([name, value]) =>
    [name, { values: name === "ship_by" ? [early, late] : [value] }]));
  function select(day) {
    state.selection.ship_by = day;
    void send();
  }
  return { calls, seen, state, select, previousEvidence, api: ctx.api };
}

test("a fast date switch waits for the single service slot and keeps the verified comparison", async () => {
  const f = fixture();
  f.select(early);
  f.select(late);
  f.select(late);
  const atStart = f.calls.length;
  f.calls[0].finish();
  await tick();
  for (const call of f.calls.slice(1)) call.finish();
  await tick();
  assert.equal(atStart, 1);
  assert.deepEqual(f.calls.map(c => c.day), [early, late]);
  // One result object, rendered again when its digest becomes available.
  const views = new Set(f.seen.filter(v => v.kind === "result"));
  assert.equal(views.size, 1);
  assert.deepEqual([...views].map(v => v.body.lot_id), ["B"]);
  assert.equal(f.previousEvidence(f.state.selection).lot_id, "A");
});

test("returning to the pending date cancels the intervening choice", async () => {
  const f = fixture();
  f.select(early);
  f.select(late);
  f.select(early);
  for (const call of f.calls) call.finish();
  await tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.state.view.body.lot_id, "A");
});

test("a superseded failure stays hidden, a current failure needs an explicit retry", async () => {
  const f = fixture();
  f.select(early);
  f.select(late);
  f.calls[0].finish(503);
  await tick();
  assert.equal(f.state.view.kind, "loading");
  f.calls[1].finish(503);
  await tick();
  assert.equal(f.state.view.key, "err503");
  assert.equal(f.calls.length, 2);
  f.select(late);
  f.calls[2].finish();
  await tick();
  assert.equal(f.state.view.body.lot_id, "B");
  assert.equal(f.previousEvidence(f.state.selection), null);
});

test("invalid superseded data never becomes evidence for a replacement", async () => {
  const f = fixture();
  f.select(early);
  f.select(late);
  f.calls[0].finish(200, { expires_on: "2027-01-03" });
  await tick();
  f.calls[1].finish();
  await tick();
  assert.equal(f.state.view.body.lot_id, "B");
  assert.equal(f.previousEvidence(f.state.selection), null);
});

test("a superseded receipt digest cannot be shown for the next ship date", async () => {
  const hashes = [];
  const f = fixture({ TextEncoder, crypto: { subtle: {
    digest() { return new Promise(resolve => hashes.push(resolve)); },
  } } });
  f.select(early);
  f.calls[0].finish();
  await tick();
  assert.equal(hashes.length, 1);
  f.select(late);
  assert.equal(f.state.view.kind, "loading");
  hashes[0](new Uint8Array([1]).buffer);
  await tick();
  assert.equal(f.state.view.digest, undefined);
  f.calls[1].finish();
  await tick();
  hashes[1](new Uint8Array([2]).buffer);
  await tick();
  assert.equal(f.state.view.body.lot_id, "B");
  assert.equal(f.state.view.digest, "02");
});

test("a timeout frees the slot for an explicit retry without looping", async () => {
  let fire;
  const f = fixture({ setTimeout(fn) { fire = fn; }, clearTimeout() {} });
  f.select(early);
  fire();
  await tick();
  assert.equal(f.state.view.key, "errTimeout");
  assert.equal(f.calls.length, 1);
  f.select(early);
  f.calls[1].finish();
  await tick();
  assert.equal(f.state.view.body.lot_id, "A");
});

test("computing a receipt digest never holds the service slot", async () => {
  const hashes = [];
  const f = fixture({ TextEncoder, crypto: { subtle: {
    digest() { return new Promise(resolve => hashes.push(resolve)); },
  } } });
  f.select(early);
  f.calls[0].finish();
  await tick();
  f.select(late);
  const requests = f.calls.length;
  if (requests === 1) hashes[0](new Uint8Array([1]).buffer);
  await tick();
  f.calls[1].finish();
  await tick();
  hashes[1](new Uint8Array([2]).buffer);
  await tick();
  hashes[0](new Uint8Array([1]).buffer);
  await tick();
  assert.equal(requests, 2);
  assert.equal(f.state.view.body.lot_id, "B");
  assert.equal(f.state.view.digest, "02");
});

test("a selection read error cannot strand the request slot", async () => {
  const f = fixture();
  const pending = f.api.send();
  f.api.failRead();
  f.calls[0].finish();
  await pending;
  assert.equal(f.state.inFlight, false);
  assert.equal(f.state.view.key, "errContract");
});

test("a validation fault is never classified as a network failure", async () => {
  const f = fixture();
  f.api.failValidation();
  f.select(early);
  f.calls[0].finish();
  await tick();
  assert.equal(f.state.view.key, "errContract");
  assert.equal(f.state.inFlight, false);
});

test("an incomplete selection stops loading and accepts a new choice", async () => {
  const f = fixture();
  f.select(early);
  delete f.state.selection.ship_by;
  f.calls[0].finish();
  await tick();
  assert.equal(f.state.view.kind, "idle");
  f.select(late);
  f.calls[1].finish();
  await tick();
  assert.equal(f.state.view.body.lot_id, "B");
});

test("the slot is already free if rendering the outcome fails", async () => {
  const f = fixture();
  const pending = f.api.send();
  f.api.failRender();
  f.calls[0].finish();
  await assert.rejects(pending, /render fault/);
  assert.equal(f.state.inFlight, false);
});

test("unavailable browser hashing has its own visible state", async () => {
  const f = fixture();
  f.select(early);
  f.calls[0].finish();
  await tick();
  assert.equal(f.state.view.kind, "result");
  assert.equal(f.state.view.digestUnavailable, true);
});
