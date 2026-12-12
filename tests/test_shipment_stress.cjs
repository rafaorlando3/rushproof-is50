"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

const dataPath = process.argv[2] || require("node:path").join(__dirname, "../judge-demo/stress.json");
assert.equal(typeof dataPath, "string", "process.argv[2] é o caminho do JSON");

const loaded = JSON.parse(fs.readFileSync(dataPath, "utf8"));

const MISSED_JAN13 = ["2026-12-17", "2026-12-18", "2026-12-19"];

const REMOVED_JAN12 = [
  "2bd26664",
  "50e1fd5c",
  "8b00bb2b",
  "a80e4df7",
  "cb2a2da5",
  "cf31c678"
];

const REMOVED_JAN11 = [
  "2bd26664",
  "50e1fd5c",
  "6518aa73",
  "8583112f",
  "8b00bb2b",
  "a80e4df7",
  "cb2a2da5",
  "cf31c678",
  "e2b16fbc"
];

const EXPECTED = [
  {
    quantity: 117,
    expiry: "2027-01-13",
    kept: 131,
    target: true,
    removed: [],
    conditional: 131,
    fefo: 126,
    fefoKept: 123,
    missedDates: MISSED_JAN13
  },
  {
    quantity: 75,
    expiry: "2027-01-13",
    kept: 131,
    target: true,
    removed: [],
    conditional: 131,
    fefo: 126,
    fefoKept: 123,
    missedDates: MISSED_JAN13
  },
  {
    quantity: 74,
    expiry: "2027-01-13",
    kept: 130,
    target: true,
    removed: ["cf31c678"],
    conditional: 130,
    fefo: 126,
    fefoKept: 123,
    missedDates: MISSED_JAN13
  },
  {
    quantity: 117,
    expiry: "2027-01-12",
    kept: 125,
    target: false,
    removed: REMOVED_JAN12,
    conditional: 128,
    fefo: 125,
    fefoKept: 124,
    missedDates: ["2026-12-18"]
  },
  {
    quantity: 117,
    expiry: "2027-01-11",
    kept: 122,
    target: false,
    removed: REMOVED_JAN11,
    conditional: 124,
    fefo: 123,
    fefoKept: 122,
    missedDates: ["2026-12-19"]
  }
];

const KEYS = [
  "quantity",
  "expiry",
  "kept",
  "target",
  "removed",
  "conditional",
  "fefo",
  "fefoKept",
  "missedDates"
];

function validate(data) {
  assert.ok(data && typeof data === "object");
  assert.ok(Array.isArray(data.cases));
  assert.equal(data.cases.length, 5);
  assert.deepEqual(
    data.cases.map((row) => [row.quantity, row.expiry]),
    [
      [117, "2027-01-13"],
      [75, "2027-01-13"],
      [74, "2027-01-13"],
      [117, "2027-01-12"],
      [117, "2027-01-11"]
    ]
  );

  data.cases.forEach((row, index) => {
    const expected = EXPECTED[index];
    assert.deepEqual(Object.keys(row).sort(), KEYS.slice().sort());
    assert.equal(row.quantity, expected.quantity);
    assert.equal(row.expiry, expected.expiry);
    assert.equal(typeof row.kept, "number");
    assert.equal(row.kept, expected.kept);
    assert.equal(typeof row.target, "boolean");
    assert.equal(row.target, expected.target);
    assert.equal(row.conditional, expected.conditional);
    assert.equal(row.fefo, expected.fefo);
    assert.equal(row.fefoKept, expected.fefoKept);
    assert.ok(Array.isArray(row.removed));
    assert.deepEqual(row.removed, expected.removed);
    row.removed.forEach((id) => {
      assert.equal(typeof id, "string");
      assert.match(id, /^[0-9a-f]{8}$/);
    });
    assert.equal(new Set(row.removed).size, row.removed.length);
    assert.ok(Array.isArray(row.missedDates));
    assert.deepEqual(row.missedDates, expected.missedDates);
  });

  const [full, qty75, qty74, jan12, jan11] = data.cases;

  assert.equal(qty75.fefo, 126);
  assert.equal(qty75.fefoKept, 123);
  assert.equal(qty74.fefo, 126);
  assert.equal(qty74.fefoKept, 123);
  assert.deepEqual(qty75.fefo, full.fefo);
  assert.deepEqual(qty75.fefoKept, full.fefoKept);
  assert.deepEqual(qty74.fefo, full.fefo);
  assert.deepEqual(qty74.fefoKept, full.fefoKept);
  assert.deepEqual(qty75.missedDates, full.missedDates);
  assert.deepEqual(qty74.missedDates, full.missedDates);
  assert.equal(qty74.conditional, 130);
  assert.equal(qty74.kept, 130);
  assert.equal(qty74.target, true);
  assert.deepEqual(qty74.removed, ["cf31c678"]);
  assert.equal(qty74.removed.includes("50e1fd5c"), false);
  assert.equal(full.removed.includes("50e1fd5c"), false);
  assert.equal(qty75.removed.includes("50e1fd5c"), false);

  assert.equal(jan12.target, false);
  assert.equal(jan12.removed.includes("50e1fd5c"), true);
  assert.equal(jan11.target, false);
  assert.equal(jan11.removed.includes("50e1fd5c"), true);

  assert.equal(jan11.kept, 122);
  assert.equal(jan11.fefo, 123);
  assert.equal(jan11.kept < jan11.fefo, true);
  assert.equal(jan11.fefoKept, 122);
  assert.deepEqual(
    data.cases.filter((row) => row.kept < row.fefo).map((row) => row.expiry),
    ["2027-01-11"]
  );

  data.cases.forEach((row) => {
    if (row.target === false) {
      assert.equal(row.removed.includes("50e1fd5c"), true);
    }
  });
}

function clone(data) {
  return JSON.parse(JSON.stringify(data));
}

validate(loaded);

const targetFlipped = clone(loaded);
targetFlipped.cases[3].target = true;
assert.equal(targetFlipped.cases[3].expiry, "2027-01-12");
assert.throws(() => validate(targetFlipped));

const targetIdDropped = clone(loaded);
targetIdDropped.cases[4].removed = targetIdDropped.cases[4].removed.filter(
  (id) => id !== "50e1fd5c"
);
assert.equal(targetIdDropped.cases[4].expiry, "2027-01-11");
assert.equal(targetIdDropped.cases[4].removed.includes("50e1fd5c"), false);
assert.throws(() => validate(targetIdDropped));

const keptRaisedToFefo = clone(loaded);
keptRaisedToFefo.cases[4].kept = keptRaisedToFefo.cases[4].fefo;
assert.equal(keptRaisedToFefo.cases[4].kept, 123);
assert.equal(keptRaisedToFefo.cases[4].kept >= keptRaisedToFefo.cases[4].fefo, true);
assert.throws(() => validate(keptRaisedToFefo));
