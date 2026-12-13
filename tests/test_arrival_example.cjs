/* Offline only. Exercise the browser's actual validator and pinned digest, without a provider. */
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {webcrypto} = require("node:crypto");
if (!globalThis.crypto) globalThis.crypto = webcrypto;
require("../operator/arrival-example.js");
const {validate, load} = globalThis.ArrivalExample;
const raw = fs.readFileSync(path.join(__dirname, "../operator/arrival-example.json"));
const fresh = () => JSON.parse(raw);
const reply = bytes => async () => ({ok: true, arrayBuffer: async () => new Uint8Array(bytes).buffer});

test("the pinned example includes both simulation outcomes", async () => {
  const doc = fresh();
  assert.equal(validate(doc), doc);
  const loaded = await load(reply(raw));
  assert.deepEqual(loaded.data.partial, doc.partial);
});

test("the browser rejects even a whitespace-only change and never invents an answer offline", async () => {
  const changed = Buffer.concat([raw, Buffer.from(" ")]);
  assert.deepEqual(await load(reply(changed)), {error: "unverified"});
  assert.deepEqual(await load(async () => { throw Error("offline"); }), {error: "unavailable"});
});

for (const [label, mutate] of Object.entries({
  "unverified simulation": p => { p.keep.simulation = false; },
  "extra field": p => { p.keep.released = true; },
  "incorrect total": p => { p.keep.orders++; },
  "inconsistent frozen allocation": p => { p.defer.frozen_without++; },
  "invented original after replay": p => { p.replay_original.defer++; },
  "changed recipient": p => { p.defer.exposed[0] = p.keep.added[0]; },
  "duplicate exposure": p => { p.keep.exposed[1] = p.keep.exposed[0]; },
  "missing replay evidence": p => { delete p.replay_original; },
  "invalid deferral": p => { p.deferred_due = "2026-12-14"; },
  "full shipment in partial scenario": p => { p.units++; }
})) {
  test("reject " + label, () => {
    const doc = fresh();
    mutate(doc.partial);
    assert.equal(validate(doc), null);
  });
}
