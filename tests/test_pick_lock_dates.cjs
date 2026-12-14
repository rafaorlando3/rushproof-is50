'use strict';
// IS50-LEITURA-1219 (Claude). The pick-lock detail must name both ship-by dates, taken from the proof, next to their
// baskets: donor first, then target. Ship-by is a dispatch deadline, never an expiry. Synthetic DOM, real proof,
// real receiving-horizon.js, no dependencies. IS50_RECEIVING_JS may point to a candidate script.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SCRIPT = fs.readFileSync(process.env.IS50_RECEIVING_JS || path.join(ROOT, 'operator', 'receiving-horizon.js'), 'utf8');
const PROOF_BYTES = fs.readFileSync(path.join(ROOT, 'operator', 'pick-lock.json'));
const HORIZON = JSON.parse(fs.readFileSync(path.join(ROOT, 'operator', 'receiving-horizon.json'), 'utf8'));
const PROOF_SHA256 = '4c08fad1518123ad489c393ceefc21c15c8e817a50a69bd5ba123815228c623b';

class El {
  constructor(tag, id = '') {
    Object.assign(this, { tagName: tag.toUpperCase(), id, hidden: false, open: false, value: '', textContent: '' });
    this.children = [];
    this.attrs = new Map();
    this.listeners = new Map();
  }
  appendChild(child) { this.children.push(child); return child; }
  append(...items) {
    for (const item of items) {
      if (typeof item === 'string') { const t = new El('text'); t.textContent = item; this.children.push(t); }
      else this.children.push(item);
    }
  }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  removeAttribute(name) { this.attrs.delete(name); }
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  removeEventListener(type) { this.listeners.delete(type); }
  text() { return this.children.length ? this.children.map((c) => c.text()).join(' ') : this.textContent; }
}

const IDS = ['receiving-horizon', 'receiving-horizon-toggle', 'receiving-horizon-body', 'receiving-horizon-status',
  'receiving-horizon-shipment', 'receiving-horizon-lines', 'receiving-horizon-fallback', 'receiving-horizon-download',
  'pick-lock', 'pick-lock-toggle', 'pick-lock-note', 'pick-lock-compare', 'pick-lock-rules', 'pick-lock-caveat',
  'pick-lock-download'];

async function render(proofText) {
  const byId = new Map(IDS.map((id) => [id, new El('div', id)]));
  const document = { getElementById: (id) => byId.get(id) || null, createElement: (tag) => new El(tag) };
  const sandbox = { document, crypto: crypto.webcrypto, TextEncoder };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SCRIPT, sandbox, { filename: 'receiving-horizon.js' });
  const fetcher = async (url) => ({
    ok: true, status: 200,
    json: async () => JSON.parse(url === '/api/pick-lock' ? proofText : JSON.stringify(HORIZON)),
  });
  assert.equal(await sandbox.ReceivingHorizon.init(fetcher), true, 'receiving plan renders');
  return byId;
}

const normalize = (s) => s.replace(/[‐‑‒–]/g, '-').replace(/\s+/g, ' ');

function positions(text, needles) {
  const out = [];
  for (const needle of needles) {
    let at = text.indexOf(needle);
    while (at !== -1) { out.push(at); at = text.indexOf(needle, at + 1); }
  }
  return out.sort((a, b) => a - b);
}

// Find an ID and a date that belong together, in either order (the ID usually first): close to each other, a ship
// word between them or just before the first one, and no expiry word in that span.
function pair(text, idNeedles, date, from) {
  for (const idAt of positions(text, idNeedles).filter((p) => p >= from)) {
    for (const dateAt of positions(text, [date])) {
      const [a, b] = idAt < dateAt ? [idAt, dateAt] : [dateAt, idAt];
      if (b - a > 80 || a < from) continue;
      const span = text.slice(Math.max(from, a - 30), b);
      if (/ship|dispatch/i.test(span) && !/expir|shelf|valid/i.test(span)) return { start: a, end: b + date.length };
    }
  }
  return null;
}

function facts(proof) {
  const s = proof.results.strict;
  const i = proof.results.inclusive;
  // Both policies name the same baskets and ship dates in this proof. The panel shows them once.
  assert.equal(s.one_swap.donor_id, i.one_swap.donor_id);
  assert.equal(s.one_swap.donor_ship_by, i.one_swap.donor_ship_by);
  assert.equal(s.target_id, i.target_id);
  assert.equal(s.target_ship_by, i.target_ship_by);
  return {
    donor: [s.one_swap.donor_id, s.one_swap.donor_id.slice(0, 8)], donorShip: s.one_swap.donor_ship_by,
    target: [s.target_id, s.target_id.slice(0, 8)], targetShip: s.target_ship_by,
  };
}

test('the proof under test is the pinned receipt', () => {
  assert.equal(crypto.createHash('sha256').update(PROOF_BYTES).digest('hex'), PROOF_SHA256);
});

test('compare names both ship-by dates next to their baskets, donor first, then target', async () => {
  const byId = await render(PROOF_BYTES.toString('utf8'));
  assert.equal(byId.get('pick-lock').hidden, false, 'verified proof is shown');
  const text = normalize(byId.get('pick-lock-compare').text());
  const f = facts(JSON.parse(PROOF_BYTES));
  const donor = pair(text, f.donor, f.donorShip, 0);
  assert.ok(donor, `donor ${f.donor[1]} with ship date ${f.donorShip} in: ${text}`);
  const target = pair(text, f.target, f.targetShip, donor.end);
  assert.ok(target, `target ${f.target[1]} with ship date ${f.targetShip} after the donor in: ${text}`);
});

test('ship-by dates are not presented as expiry', async () => {
  const byId = await render(PROOF_BYTES.toString('utf8'));
  const f = facts(JSON.parse(PROOF_BYTES));
  const rules = normalize(byId.get('pick-lock-rules').text());
  for (const date of [f.donorShip, f.targetShip]) assert.ok(!rules.includes(date), `${date} must not sit in the expiry list`);
  const compare = normalize(byId.get('pick-lock-compare').text());
  for (const date of [f.donorShip, f.targetShip]) {
    for (const at of positions(compare, [date])) {
      assert.doesNotMatch(compare.slice(Math.max(0, at - 30), at), /expir|shelf life/i, `${date} read as expiry`);
    }
  }
});

test('a swapped proof is refused and nothing is shown', async () => {
  const proof = JSON.parse(PROOF_BYTES);
  for (const policy of Object.values(proof.results)) {
    [policy.one_swap.donor_ship_by, policy.target_ship_by] = [policy.target_ship_by, policy.one_swap.donor_ship_by];
  }
  const byId = await render(JSON.stringify(proof));
  assert.equal(byId.get('pick-lock').hidden, true);
  assert.equal(byId.get('pick-lock-compare').children.length, 0);
  const ids = JSON.parse(PROOF_BYTES);
  for (const policy of Object.values(ids.results)) {
    [policy.one_swap.donor_id, policy.target_id] = [policy.target_id, policy.one_swap.donor_id];
  }
  const second = await render(JSON.stringify(ids));
  assert.equal(second.get('pick-lock').hidden, true);
});
