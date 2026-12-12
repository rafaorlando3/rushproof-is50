'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
function fefoBefore() {
  return [
    ['2026-12-17', '5dd8951b'],
    ['2026-12-18', 'b6e91426'],
    ['2026-12-19', 'f43b0052'],
  ];
}

const EXPECTED_IDENTITIES = [
  {
    quantity: 117,
    expiry: '2027-01-13',
    before: fefoBefore(),
    after: fefoBefore(),
  },
  {
    quantity: 75,
    expiry: '2027-01-13',
    before: fefoBefore(),
    after: fefoBefore(),
  },
  {
    quantity: 74,
    expiry: '2027-01-13',
    before: fefoBefore(),
    after: fefoBefore(),
  },
  {
    quantity: 117,
    expiry: '2027-01-12',
    before: fefoBefore(),
    after: [['2026-12-18', 'b6e91426']],
  },
  {
    quantity: 117,
    expiry: '2027-01-11',
    before: fefoBefore(),
    after: [['2026-12-19', 'f43b0052']],
  },
];

function readStress() {
  const given = process.argv[2];
  const file = given ? path.resolve(given) : path.join(__dirname, '../judge-demo/stress.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// The companion stress test pins all fields of cases. Check the join here,
// including which promise is lost when several orders share a due date.
function check(doc) {
  assert.deepEqual(Object.keys(doc).sort(), ['cases', 'identities']);
  assert.deepEqual(doc.identities, EXPECTED_IDENTITIES);
  assert.equal(doc.cases.length, doc.identities.length);
  for (const [i, row] of doc.identities.entries()) {
    const c = doc.cases[i];
    assert.deepEqual([c.quantity, c.expiry], [row.quantity, row.expiry]);
    assert.equal(c.kept + c.removed.length, 131);
    assert.equal(new Set(c.removed).size, c.removed.length);
    for (const [, id] of row.before) assert.ok(!c.removed.includes(id));
    assert.equal(row.after.length, c.fefo - c.fefoKept);
    assert.deepEqual(row.after.map(([day]) => day), c.missedDates);
  }
}

const data = readStress();
check(data);
for (const mutate of [
  d => d.identities[0].before.push(d.identities[0].before[0]),
  d => { d.identities[3].after[0][1] = 'fc94b526'; },
  d => { d.cases[3].removed[0] = 'b6e91426'; },
  d => d.identities.reverse(),
  d => { d.version = 'old'; },
  d => { d.cases[0].kept--; },
]) {
  const copy = JSON.parse(JSON.stringify(data));
  mutate(copy);
  assert.throws(() => check(copy), assert.AssertionError);
}
