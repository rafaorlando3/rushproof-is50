'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT_PATH = path.join(__dirname, '..', 'operator', 'receiving-horizon.js');
const STRINGS_PATH = path.join(__dirname, '..', 'operator', 'messages.js');
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

class MockElement {
  constructor(tagName, id = '') {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.hidden = false;
    this.open = false;
    this.value = '';
    this.textContent = '';
    this.children = [];
    this.attrs = new Map();
    this.listeners = new Map();
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  append(...items) {
    for (const item of items) {
      if (typeof item === 'string') {
        const span = new MockElement('text');
        span.textContent = item;
        this.children.push(span);
      } else {
        this.children.push(item);
      }
    }
  }

  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }

  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }

  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  removeAttribute(name) {
    this.attrs.delete(name);
  }

  addEventListener(type, fn) {
    this.listeners.set(type, fn);
  }

  removeEventListener(type, fn) {
    if (this.listeners.get(type) === fn) this.listeners.delete(type);
  }

  dispatch(type) {
    const fn = this.listeners.get(type);
    if (fn) fn({ type, target: this });
  }

  fullText() {
    if (this.children.length === 0) return this.textContent;
    return this.children.map((c) => c.fullText()).join('');
  }
}

function createHarness({ fetchImpl, languageImpl } = {}) {
  const byId = new Map([
    ['receiving-horizon', new MockElement('details', 'receiving-horizon')],
    ['receiving-horizon-toggle', new MockElement('summary', 'receiving-horizon-toggle')],
    ['receiving-horizon-body', new MockElement('div', 'receiving-horizon-body')],
    ['receiving-horizon-status', new MockElement('p', 'receiving-horizon-status')],
    ['receiving-horizon-shipment', new MockElement('select', 'receiving-horizon-shipment')],
    ['receiving-horizon-lines', new MockElement('ul', 'receiving-horizon-lines')],
    ['receiving-horizon-fallback', new MockElement('div', 'receiving-horizon-fallback')],
    ['receiving-horizon-download', new MockElement('a', 'receiving-horizon-download')],
  ]);
  byId.get('receiving-horizon').hidden = true;

  const document = {
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new MockElement(tag),
  };

  const sandbox = {
    document,
    fetch: fetchImpl,
    HolidayRushLanguage: languageImpl,
    crypto: require('node:crypto').webcrypto,
    TextEncoder: require('node:util').TextEncoder,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SCRIPT_SOURCE, sandbox, { filename: 'receiving-horizon.js' });
  return { byId, api: sandbox.ReceivingHorizon };
}

function validPayload() {
  return {
    mode: 'conditional_receiving_simulation',
    dispatch_guarantee: false,
    total_orders: 389,
    verified_stock_orders: 96,
    optimistic_fefo_orders: 389,
    protected_orders: 96,
    shipments: [
      {
        shipment_id: '36e86923-ca13-47e2-ae82-f5d4acee8d44',
        lines: [
          {
            sku: 'PART007',
            eta: '2026-12-16',
            required_quantity: 96,
            minimum_expiry_inclusive: '2027-02-16',
          },
        ],
        replacement_shipments: ["SHIPMENT-REPLACEMENT", "SHIPMENT-REPLACEMENT", "36e86923-ca13-47e2-ae82-f5d4acee8d44", false],
        without_orders: 360,
        alternative_orders: 389,
      },
      {
        shipment_id: '80ee1cef-aafa-48eb-8569-746203cf826f',
        lines: [
          {
            sku: 'PART015',
            eta: '2026-12-12',
            required_quantity: 101,
            minimum_expiry_inclusive: '2027-02-16',
          },
          {
            sku: 'PART010',
            eta: '2026-12-12',
            required_quantity: 34,
            minimum_expiry_inclusive: '2027-02-16',
          },
        ],
        without_orders: 340,
        alternative_orders: null,
      },
    ],
    evidence_sha256: 'a'.repeat(64),
  };
}

test('source uses only textContent/createElement (no innerHTML or HTML sinks)', () => {
  assert.doesNotMatch(SCRIPT_SOURCE, /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/);
});

test('HTTP 404 and 409 keep panel hidden and download link disabled', async () => {
  for (const status of [404, 409, 500]) {
    const { byId, api } = createHarness();
    const ok = await api.init(async () => ({ ok: false, status, json: async () => ({}) }));
    assert.equal(ok, false);
    assert.equal(byId.get('receiving-horizon').hidden, true);
    assert.equal(byId.get('receiving-horizon-download').hidden, true);
    assert.equal(byId.get('receiving-horizon-download').getAttribute('href'), null);
  }
});

test('valid 200 payload reveals panel, updates on select change, and sets GET JSON download link', async () => {
  const payload = validPayload();
  const seenCalls = [];
  const { byId, api } = createHarness();
  const ok = await api.init(async (url, opts) => {
    seenCalls.push({ url, opts });
    return { ok: true, status: 200, json: async () => payload };
  });

  assert.equal(ok, true);
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].url, '/api/receiving-horizon');
  assert.equal(byId.get('receiving-horizon').hidden, false);
  assert.equal(byId.get('receiving-horizon').open, false);

  const select = byId.get('receiving-horizon-shipment');
  assert.equal(select.children.length, 2);
  assert.equal(select.value, '36e86923-ca13-47e2-ae82-f5d4acee8d44');

  const lines = byId.get('receiving-horizon-lines');
  assert.equal(lines.children.length, 1);
  assert.match(lines.fullText(), /PART007.*2026-12-16.*96.*2027-02-16/);

  const fallback = byId.get('receiving-horizon-fallback');
  assert.match(fallback.fullText(), /Verified stock/i);
  assert.match(fallback.fullText(), /360 of 389/);
  assert.match(fallback.fullText(), /replacement shipments to reach 389/i);
  assert.equal(fallback.fullText().match(/SHIPMENT-REPLACEMENT/g)?.length, 1);
  assert.doesNotMatch(fallback.fullText(), /36e86923-ca13-47e2-ae82-f5d4acee8d44|false/);

  const download = byId.get('receiving-horizon-download');
  assert.equal(download.hidden, false);
  assert.equal(download.getAttribute('href'), '/api/receiving-horizon');
  assert.equal(download.getAttribute('download'), 'holiday-rush-receiving-horizon-aaaaaaaaaaaa.json');

  // Switch to second shipment (no alternative route)
  select.value = '80ee1cef-aafa-48eb-8569-746203cf826f';
  select.dispatch('change');
  assert.equal(lines.children.length, 2);
  assert.match(lines.fullText(), /PART015/);
  assert.match(lines.fullText(), /PART010/);
  assert.match(fallback.fullText(), /340 of 389/);
  assert.match(fallback.fullText(), /Keep the remaining orders on hold/i);
  assert.match(byId.get('receiving-horizon-status').textContent, /80ee1cef-aafa-48eb-8569-746203cf826f/);
});

test('uses HolidayRushLanguage.message when available and preserves all catalog keys', async () => {
  const messageContext = {};
  vm.runInNewContext(fs.readFileSync(STRINGS_PATH, 'utf8'), messageContext);
  const catalog = messageContext.HolidayRushMessages;
  const usedKeys = new Set();
  const languageImpl = {
    message(el, source, values = {}) {
      if (source) usedKeys.add(source);
      const translated = catalog[source]?.[0] || source;
      el.textContent = translated.replace(/\{([A-Za-z_]+)\}/g, (tok, k) =>
        Object.hasOwn(values, k) ? String(values[k]) : tok
      );
    },
  };
  const { byId, api } = createHarness({ languageImpl });
  const ok = await api.init(async () => ({ ok: true, status: 200, json: async () => validPayload() }));
  assert.equal(ok, true);
  assert.match(byId.get('receiving-horizon-fallback').fullText(), /estoque verificado/);

  const select = byId.get('receiving-horizon-shipment');
  select.value = '80ee1cef-aafa-48eb-8569-746203cf826f';
  select.dispatch('change');

  for (const key of usedKeys) {
    assert.ok(Object.hasOwn(catalog, key), `Used string missing from catalog: ${key}`);
    assert.equal(catalog[key].length, 3, `Expected [pt-BR, es, zh-Hans] for: ${key}`);
  }
});

test('rejects unsafe or malformed payloads and keeps panel hidden', async () => {
  const badCases = [
    { ...validPayload(), dispatch_guarantee: true },
    { ...validPayload(), mode: 'verified_dispatch' },
    { ...validPayload(), evidence_sha256: 'not-a-sha' },
    { ...validPayload(), shipments: [] },
    {
      ...validPayload(),
      shipments: [
        {
          ...validPayload().shipments[0],
          lines: [
            {
              sku: 'PART007',
              eta: '2026-12-16',
              required_quantity: 96,
              minimum_expiry_inclusive: '2026-12-16', // not strictly after eta
            },
          ],
        },
      ],
    },
  ];
  for (const bad of badCases) {
    const { byId, api } = createHarness();
    const ok = await api.init(async () => ({ ok: true, status: 200, json: async () => bad }));
    assert.equal(ok, false);
    assert.equal(byId.get('receiving-horizon').hidden, true);
  }
});

test('only the pinned pick comparison is offered, without hiding the receiving plan', async () => {
  const load = name => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'operator', name), 'utf8'));
  const { byId, api } = createHarness();
  for (const suffix of ['', '-toggle', '-note', '-compare', '-rules', '-caveat', '-download']) {
    const id = 'pick-lock' + suffix;
    byId.set(id, new MockElement('div', id));
  }
  const horizon = load('receiving-horizon.json');
  const proof = load('pick-lock.json');
  const run = async body => api.init(async url => ({
    ok: true, status: 200, json: async () => url === '/api/pick-lock' ? body : horizon,
  }));
  assert.equal(await run(proof), true);
  assert.equal(byId.get('pick-lock').hidden, false);
  assert.equal(byId.get('pick-lock').open, false);
  assert.equal(byId.get('pick-lock-download').getAttribute('href'), '/api/pick-lock');
  for (const mutate of [
    p => { p.snapshot_sha256 = 'f'.repeat(64); },
    p => { p.results.strict.one_swap.changes[0].quantity *= -1; },
    p => { p.results.inclusive.locked_at -= 1; },
    p => { p.results.strict.locked_min_expiry = '2027-01-09'; },
  ]) {
    const altered = load('pick-lock.json');
    mutate(altered);
    assert.equal(await run(altered), true);
    assert.equal(byId.get('receiving-horizon').hidden, false);
    assert.equal(byId.get('pick-lock').hidden, true);
    assert.equal(byId.get('pick-lock-download').getAttribute('href'), null);
  }
});

// IS50-REMESSA-1805. Shipment options read as codes on one line: first SKU, +N other SKUs, validated
// supplier and the shortest UUID prefix from 8 characters that tells the shipments apart. The value stays
// the full id. Without a valid supplier the earlier option text is kept. No new words to translate.
const SEP = ' · ';
const loadHorizon = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'operator', 'receiving-horizon.json'), 'utf8'));
const oldLabel = (s) => `${s.shipment_id} (${s.lines.length} ${s.lines.length === 1 ? 'line' : 'lines'})`;

async function renderWith(payload, languageImpl) {
  const h = createHarness({ languageImpl });
  const ok = await h.api.init(async () => ({ ok: true, status: 200, json: async () => payload }));
  return { ...h, ok, select: h.byId.get('receiving-horizon-shipment') };
}

function pick(h, id) {
  h.select.value = id;
  h.select.dispatch('change');
  return h.byId.get('receiving-horizon-lines').fullText();
}

test('shipment options name the first SKU, +N, supplier and short code, value stays the full id', async () => {
  const horizon = loadHorizon();
  const h = await renderWith(horizon);
  assert.equal(h.ok, true);
  const options = h.select.children;
  assert.deepEqual(options.map((o) => o.value), horizon.shipments.map((s) => s.shipment_id), 'values are the full ids in order');
  const label = (id) => options.find((o) => o.value === id).textContent;
  assert.equal(label('99571a54-2447-4517-bc51-04cd31d803c3'), 'PART004' + SEP + 'SUP-0003' + SEP + '99571a54');
  assert.equal(label('80ee1cef-aafa-48eb-8569-746203cf826f'), 'PART015 +2' + SEP + 'SUP-0003' + SEP + '80ee1cef');
  assert.equal(label('a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0'), 'PART001 +1' + SEP + 'SUP-0002' + SEP + 'a4d7b9fc');
  for (const [i, o] of options.entries()) {
    const s = horizon.shipments[i];
    assert.match(o.textContent, /^PART\d{3}( \+\d+)? · SUP-\d{4} · [0-9a-f]{8}$/, `${s.shipment_id}: codes only`);
    assert.ok(!/\n|\(|line/.test(o.textContent), `${s.shipment_id}: one line, no words`);
    assert.ok(o.textContent.length < oldLabel(s).length, `${s.shipment_id}: shorter than before, no vertical growth`);
  }
});

test('selecting a shipment lists every SKU and date of its lines, and independent shortfalls are not summed', async () => {
  const h = await renderWith(loadHorizon());
  const fallback = () => h.byId.get('receiving-horizon-fallback').fullText();
  const many = pick(h, '80ee1cef-aafa-48eb-8569-746203cf826f');
  for (const sku of ['PART015', 'PART010', 'PART006']) assert.match(many, new RegExp(`${sku}.*?2026-12-12.*?2027-02-16`), sku);
  assert.match(fallback(), /308 of 389/);
  assert.doesNotMatch(fallback(), /264|572|180/, '80ee1cef does not carry the 99571a54 shortfall');
  const one = pick(h, '99571a54-2447-4517-bc51-04cd31d803c3');
  assert.match(one, /PART004.*2026-12-15.*371.*2027-02-16/);
  assert.match(fallback(), /264 of 389/);
  assert.doesNotMatch(fallback(), /308/, '99571a54 does not carry the 80ee1cef shortfall');
  assert.match(h.byId.get('receiving-horizon-status').textContent, /99571a54-2447-4517-bc51-04cd31d803c3/, 'status keeps the full id');
});

test('with the language swapped, option codes stay the same and lines keep all SKUs and dates', async () => {
  const messageContext = {};
  vm.runInNewContext(fs.readFileSync(STRINGS_PATH, 'utf8'), messageContext);
  const catalog = messageContext.HolidayRushMessages;
  const seen = [];
  for (const index of [null, 0, 1, 2]) {
    const sources = new Set();
    const languageImpl = index === null ? undefined : {
      message(el, source, values = {}) {
        sources.add(source);
        const text = catalog[source]?.[index] || source;
        el.textContent = text.replace(/\{([A-Za-z_]+)\}/g, (t, k) => (Object.hasOwn(values, k) ? String(values[k]) : t));
      },
    };
    const h = await renderWith(loadHorizon(), languageImpl);
    seen.push(h.select.children.map((o) => o.textContent).join('|'));
    const lines = pick(h, '80ee1cef-aafa-48eb-8569-746203cf826f');
    for (const code of ['PART015', 'PART010', 'PART006', '2026-12-12', '2027-02-16']) assert.ok(lines.includes(code), `language ${index}: ${code}`);
    for (const source of sources) {
      assert.ok(!/SUP-|PART0/.test(source), `language ${index}: no code sent for translation (${source})`);
      if (source) assert.ok(Object.hasOwn(catalog, source), `language ${index}: only existing catalog strings (${source})`);
    }
  }
  assert.equal(new Set(seen).size, 1, 'option labels identical in every language');
});

test('short codes widen only on collision, case-insensitive, never ending on a hyphen', async () => {
  const base = loadHorizon().shipments[0];
  const ids = [
    'abcdef01-1111-4111-8111-111111111111',
    'ABCDEF01-2222-4222-8222-222222222222',
    'abcdef01-1111-4111-8111-111111111112',
    '12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'SHIP-42',
  ];
  const payload = { ...loadHorizon(), shipments: ids.map((id) => ({ ...base, shipment_id: id, replacement_shipments: [] })) };
  const h = await renderWith(payload);
  const codes = h.select.children.map((o) => o.textContent.split(SEP)[2]);
  assert.deepEqual(codes, ['abcdef01-1111-4111-8111-111111111111', 'ABCDEF01-2', 'abcdef01-1111-4111-8111-111111111112', '12345678', 'SHIP-42']);
  assert.ok(codes.every((c) => !c.endsWith('-')), 'no trailing hyphen');
  assert.equal(new Set(codes.map((c) => c.toLowerCase())).size, codes.length, 'all distinct');
  assert.deepEqual(h.select.children.map((o) => o.value), ids, 'values untouched');
});

test('repeated SKU lines do not add +N', async () => {
  const base = loadHorizon().shipments[5];
  const line = base.lines[0];
  const payload = { ...loadHorizon(), shipments: [{ ...base, lines: [line, { ...line, required_quantity: 3 }] }] };
  const h = await renderWith(payload);
  assert.equal(h.select.children[0].textContent, 'PART001' + SEP + 'SUP-0002' + SEP + 'a4d7b9fc');
});

test('negative: an absent or invalid supplier keeps the earlier option text and the payload stays valid', async () => {
  const horizon = loadHorizon();
  for (const bad of [undefined, null, '', ' SUP-0003', 'SUP 0003', '<b>SUP</b>', '-SUP', 'S'.repeat(65), 42, ['SUP-0003'], { id: 'SUP-0003' }]) {
    const shipments = horizon.shipments.map((s, i) => {
      const copy = { ...s };
      if (i === 0) { if (bad === undefined) delete copy.supplier_id; else copy.supplier_id = bad; }
      return copy;
    });
    const h = await renderWith({ ...horizon, shipments });
    assert.equal(h.ok, true, `${JSON.stringify(bad)}: payload still accepted`);
    const [first, second] = h.select.children;
    assert.equal(first.textContent, oldLabel(shipments[0]), `${JSON.stringify(bad)}: earlier text kept`);
    assert.ok(!first.textContent.includes('SUP'), `${JSON.stringify(bad)}: no supplier invented`);
    assert.equal(second.textContent, 'PART009' + SEP + 'SUP-0001' + SEP + '807ac1b0', 'neighbour with a valid supplier still shortened');
  }
});
