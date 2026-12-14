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

function createHarness({ fetchImpl, languageImpl, viewport } = {}) {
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
  if (viewport) {
    document.querySelector = (selector) => viewport.querySelector(selector);
  }

  const sandbox = {
    document,
    fetch: fetchImpl,
    HolidayRushLanguage: languageImpl,
    crypto: require('node:crypto').webcrypto,
    TextEncoder: require('node:util').TextEncoder,
  };
  if (viewport) {
    sandbox.innerHeight = viewport.innerHeight;
    sandbox.getComputedStyle = (el) => ({ position: el?.position || 'sticky' });
    sandbox.window = {
      scrollBy: (opts) => viewport.scrollCalls.push({ top: opts.top, behavior: opts.behavior }),
    };
  }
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
  assert.match(fallback.fullText(), /Without this shipment, 360 orders in a simulation with the other shipments complete and simulated expiry\./);
  assert.match(fallback.fullText(), /To try for 389, check SHIPMENT-REPLACEMENT\./);
  assert.doesNotMatch(fallback.fullText(), /checklist covers|with the minimums/);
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
  assert.match(fallback.fullText(), /Without this shipment, 340 orders in a simulation with the other shipments complete and simulated expiry\. Keep the remaining orders on hold\./);
  assert.doesNotMatch(fallback.fullText(), /checklist covers|coverage remains|with the minimums|To try/);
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
  assert.match(fallback(), /294 orders with the minimums or 308 with/);
  assert.doesNotMatch(fallback(), /264|572|180/, '80ee1cef does not carry the 99571a54 shortfall');
  const one = pick(h, '99571a54-2447-4517-bc51-04cd31d803c3');
  assert.match(one, /PART004.*2026-12-15.*371.*2027-02-16/);
  assert.match(fallback(), /214 orders with the minimums or 264 with/);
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

// IS50-MINIMOS-1835 R3. On the verified plan the impact paragraph is a short strict contrast: listed minimums
// or the other shipments complete (expiry simulated 2027-02-16), one number on a tie. The conditional action
// is written once, on its own line with the replacement codes. Any other plan states one simulated total with
// the other shipments complete. Never "the checklist covers", never full as a minimums figure, no new paragraph.
const STRICT = {
  '36e86923-ca13-47e2-ae82-f5d4acee8d44': [335, 335],
  '807ac1b0-2006-4747-9a50-be6afa19d467': [310, 310],
  '80ee1cef-aafa-48eb-8569-746203cf826f': [294, 308],
  '81b8b7b9-c823-4381-a91b-d9d44fc91f95': [375, 383],
  '99571a54-2447-4517-bc51-04cd31d803c3': [214, 264],
  'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0': [172, 332],
  'be9cb7cb-6875-4cc7-b13c-61eb7257cbc2': [306, 306],
  'deb80f67-33ec-4ed7-ad3d-f3abb1e9ebde': [254, 319],
  'e1c0c46b-129c-417b-9ebd-78c1ff1ae020': [317, 352],
  'f9cf1253-8c6c-4b4b-9218-20d123d66fe0': [275, 275],
};
const TAIL = 'More than 21 days left at shipping. Expiry simulated as 2027-02-16.';
const paragraphs = (h) => h.byId.get('receiving-horizon-fallback').children.filter((c) => c.tagName === 'P');
const fallbackDetails = (h) => h.byId.get('receiving-horizon-fallback').children.filter((c) => c.tagName === 'DETAILS');
const countOf = (text, n) => (text.match(new RegExp(`(?<!\\d)${n}(?!\\d)`, 'g')) || []).length;
const shortCodes = (s) => s.replacement_shipments.map((id) => id.slice(0, 8)).join(', ');

const STRICT_EXTRAS = {
  '80ee1cef-aafa-48eb-8569-746203cf826f': ['+34 PART010 \u00b7 807ac1b0'],
  'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0': ['+180 PART001 \u00b7 81b8b7b9', '+51 PART011 \u00b7 e1c0c46b'],
  'e1c0c46b-129c-417b-9ebd-78c1ff1ae020': ['+67 PART012 \u00b7 be9cb7cb'],
};
const expectedAction = (s) => (
  STRICT_EXTRAS[s.shipment_id]
    ? `To try for 389, check ${shortCodes(s)} and these units above the minimums. ${STRICT_EXTRAS[s.shipment_id].join(' ')}`
    : `To try for 389, check ${shortCodes(s)}.`
);

test('R3 verified plan: short contrast, action once on its own line with the codes, same three paragraphs', async () => {
  const horizon = loadHorizon();
  const h = await renderWith(horizon);
  for (const s of horizon.shipments) {
    pick(h, s.shipment_id);
    const [min, full] = STRICT[s.shipment_id];
    assert.equal(full, s.without_orders, `${s.shipment_id}: full equals the plan value`);
    const head = min === full
      ? `Without this shipment, ${full} orders with the minimums or with the other shipments complete. ${TAIL}`
      : `Without this shipment, ${min} orders with the minimums or ${full} with the other shipments complete. ${TAIL}`;
    const p = paragraphs(h);
    assert.equal(p.length, 3, `${s.shipment_id}: baseline, impact, action`);
    assert.equal(p[1].fullText(), head, `${s.shipment_id}: impact`);
    assert.equal(p[2].fullText(), expectedAction(s), `${s.shipment_id}: action with codes`);
    const all = h.byId.get('receiving-horizon-fallback').fullText();
    assert.equal((all.match(/To try|check the replacement/g) || []).length, 1, `${s.shipment_id}: action once`);
    assert.doesNotMatch(all, /checklist covers|coverage remains/, `${s.shipment_id}: old attribution gone`);
    assert.equal(countOf(all, full), 1, `${s.shipment_id}: ${full} once`);
    assert.ok(!/[—–;]/.test(all), `${s.shipment_id}: no dash or semicolon`);
  }
});

test('R3 99571a54 reads 214 with the minimums and keeps 264 only for complete shipments', async () => {
  const h = await renderWith(loadHorizon());
  pick(h, '99571a54-2447-4517-bc51-04cd31d803c3');
  const text = paragraphs(h)[1].fullText();
  assert.match(text, /^Without this shipment, 214 orders with the minimums or 264 with the other shipments complete\./);
  assert.doesNotMatch(text, /covers 264|264 of 389|264 orders with the minimums/);
  assert.equal(paragraphs(h)[2].fullText(), 'To try for 389, check 10596417, e9fc26e0.');
  pick(h, 'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0');
  assert.match(paragraphs(h)[1].fullText(), /172 orders with the minimums or 332 with/);
  assert.equal(
    paragraphs(h)[2].fullText(),
    'To try for 389, check 822ba292 and these units above the minimums. +180 PART001 \u00b7 81b8b7b9 +51 PART011 \u00b7 e1c0c46b'
  );
});

test('R3 tie writes the count once', async () => {
  const h = await renderWith(loadHorizon());
  for (const id of ['36e86923-ca13-47e2-ae82-f5d4acee8d44', '807ac1b0-2006-4747-9a50-be6afa19d467', 'be9cb7cb-6875-4cc7-b13c-61eb7257cbc2', 'f9cf1253-8c6c-4b4b-9218-20d123d66fe0']) {
    pick(h, id);
    const [, full] = STRICT[id];
    const text = paragraphs(h)[1].fullText();
    assert.equal(countOf(text, full), 1, `${id}: once`);
    assert.match(text, /orders with the minimums or with the other shipments complete/, id);
  }
});

test('R3 four languages keep absence, rule at shipping and simulated expiry, action once, catalog keys only', async () => {
  const messageContext = {};
  vm.runInNewContext(fs.readFileSync(STRINGS_PATH, 'utf8'), messageContext);
  const catalog = messageContext.HolidayRushMessages;
  const marks = [
    [/^Without this shipment/, /More than 21 days left at shipping/, /Expiry simulated as 2027-02-16/, /^To try for 389, check 10596417, e9fc26e0\.$/],
    [/^Sem esta remessa/, /Mais de 21 dias no envio/, /Validade simulada em 2027-02-16/, /^Para tentar 389, confira 10596417, e9fc26e0\.$/],
    [/^Sin este envío/, /Más de 21 días al enviar/, /Vencimiento simulado el 2027-02-16/, /^Para intentar 389, verifica 10596417, e9fc26e0\.$/],
    [/^移除该货运批次后/, /发货时剩余保质期须超过 21 天/, /模拟到期日 2027-02-16/, /^如需争取 389 个订单，请核实 10596417, e9fc26e0。$/],
  ];
  const seen = new Set();
  for (const [n, index] of [null, 0, 1, 2].entries()) {
    const used = new Set();
    const languageImpl = index === null ? undefined : {
      message(el, source, values = {}) {
        used.add(source);
        const text = catalog[source]?.[index] || source;
        el.textContent = text.replace(/\{([A-Za-z_]+)\}/g, (t, k) => (Object.hasOwn(values, k) ? String(values[k]) : t));
      },
    };
    const h = await renderWith(loadHorizon(), languageImpl);
    pick(h, '99571a54-2447-4517-bc51-04cd31d803c3');
    const [, impact, action] = paragraphs(h).map((x) => x.fullText());
    for (const re of marks[n].slice(0, 3)) assert.match(impact, re, `language ${index}: ${re}`);
    assert.match(action, marks[n][3], `language ${index}: action`);
    assert.equal(countOf(impact, 214), 1, `language ${index}: 214 once`);
    assert.equal(countOf(impact, 264), 1, `language ${index}: 264 once`);
    assert.ok(!/[—–;]/.test(impact + action), `language ${index}: no dash or semicolon`);
    seen.add(impact);
    pick(h, 'f9cf1253-8c6c-4b4b-9218-20d123d66fe0');
    assert.equal(countOf(paragraphs(h)[1].fullText(), 275), 1, `language ${index}: tie once`);
    for (const source of used) if (source) assert.ok(Object.hasOwn(catalog, source), `language ${index}: catalog has ${source}`);
  }
  assert.equal(seen.size, 4, 'four distinct translations');
});

test('R3 other plans: one simulated total with complete shipments, alternative with codes kept, never a minimums figure', async () => {
  const cases = [
    ['other digest', (p) => { p.evidence_sha256 = 'b'.repeat(64); }, null],
    ['full value changed', (p) => { p.shipments.find((s) => s.shipment_id.startsWith('99571a54')).without_orders = 263; }, '99571a54-2447-4517-bc51-04cd31d803c3'],
    ['same prefix, other id', (p) => { p.shipments.find((s) => s.shipment_id.startsWith('99571a54')).shipment_id = '99571a54-2447-4517-bc51-04cd31d803c4'; }, '99571a54-2447-4517-bc51-04cd31d803c4'],
    ['upper case id', (p) => { p.shipments.find((s) => s.shipment_id.startsWith('a4d7b9fc')).shipment_id = 'A4D7B9FC-95B6-4C94-B1F9-DBC8A34F44D0'; }, 'A4D7B9FC-95B6-4C94-B1F9-DBC8A34F44D0'],
  ];
  for (const [name, mutate, target] of cases) {
    const payload = loadHorizon();
    mutate(payload);
    const h = await renderWith(payload);
    assert.equal(h.ok, true, `${name}: payload accepted`);
    const ids = target ? [target] : payload.shipments.map((s) => s.shipment_id);
    for (const id of ids) {
      pick(h, id);
      const s = payload.shipments.find((x) => x.shipment_id === id);
      const p = paragraphs(h);
      assert.equal(p.length, 3, `${name}: same paragraph count`);
      assert.equal(p[1].fullText(), `Without this shipment, ${s.without_orders} orders in a simulation with the other shipments complete and simulated expiry.`, `${name}: ${id}`);
      assert.equal(p[2].fullText(), `To try for 389, check ${shortCodes(s)}.`, `${name}: codes kept`);
      assert.doesNotMatch(h.byId.get('receiving-horizon-fallback').fullText(), /with the minimums|checklist covers/, `${name}: no minimums figure`);
    }
    if (target) {
      const other = payload.shipments.find((s) => s.shipment_id !== target && STRICT[s.shipment_id]);
      pick(h, other.shipment_id);
      assert.match(paragraphs(h)[1].fullText(), /with the minimums/, `${name}: untouched shipment keeps its contrast`);
    }
  }
});

test('R3 alternative without codes stays in place, partial alternative keeps its own number, no alternative holds', async () => {
  const payload = loadHorizon();
  payload.evidence_sha256 = 'd'.repeat(64);
  payload.shipments[0].alternative_orders = 360;
  payload.shipments[1].replacement_shipments = [];
  payload.shipments[2].alternative_orders = null;
  const h = await renderWith(payload);
  pick(h, payload.shipments[0].shipment_id);
  assert.equal(paragraphs(h)[2].fullText(), `To try for 360, check ${shortCodes(payload.shipments[0])}.`);
  pick(h, payload.shipments[1].shipment_id);
  assert.equal(paragraphs(h).length, 2, 'no codes: no action line');
  assert.match(paragraphs(h)[1].fullText(), /simulated expiry\. To try for 389, check the replacement shipments\.$/);
  pick(h, payload.shipments[2].shipment_id);
  assert.equal(paragraphs(h).length, 2);
  assert.match(paragraphs(h)[1].fullText(), /simulated expiry\. Keep the remaining orders on hold\.$/);
});

// IS50-ALTERNATIVAS-1850-R2. In 3 of 10 strict cases, named replacement shipments plus minimums are not
// enough for 389. The existing action paragraph states the lead once (without repeating 2027-02-16) and
// places each extra increment on its own line via <br> + <span>. The other 7 and unverified plans keep
// the exact previous contract.
test('IS50-ALTERNATIVAS-1850: exact strict extras on separate lines for the 3 affected shipments, 2027-02-16 once, other 7 unchanged', async () => {
  const horizon = loadHorizon();
  const h = await renderWith(horizon);
  const affected = new Set(Object.keys(STRICT_EXTRAS));
  for (const s of horizon.shipments) {
    pick(h, s.shipment_id);
    const p = paragraphs(h);
    assert.equal(p.length, 3, `${s.shipment_id}: still three paragraphs`);
    const all = h.byId.get('receiving-horizon-fallback').fullText();
    assert.equal((all.match(/2027-02-16/g) || []).length, 1, `${s.shipment_id}: simulated expiry stated once`);
    const action = p[2].fullText();
    if (affected.has(s.shipment_id)) {
      const items = STRICT_EXTRAS[s.shipment_id];
      assert.equal(action, expectedAction(s), `${s.shipment_id}: strict extras included`);
      assert.equal(p[2].children.filter((c) => c.tagName === 'BR').length, items.length, `${s.shipment_id}: one <br> per extra`);
      const spans = p[2].children.filter((c) => c.tagName === 'SPAN');
      assert.deepEqual(spans.slice(1).map((x) => x.textContent), items, `${s.shipment_id}: each extra in its own span`);
      assert.doesNotMatch(action, /2027-02-16/, `${s.shipment_id}: expiry not repeated in action`);
      assert.doesNotMatch(action, /\+(32|48|65) /, `${s.shipment_id}: never inclusive quantities`);
    } else {
      assert.equal(action, `To try for 389, check ${shortCodes(s)}.`, `${s.shipment_id}: unchanged contract`);
      assert.doesNotMatch(action, /units above the minimums/, `${s.shipment_id}: no extras appended`);
    }
  }
});

test('IS50-ALTERNATIVAS-1850: four languages translate lead via catalog and preserve separated extra lines', async () => {
  const messageContext = {};
  vm.runInNewContext(fs.readFileSync(STRINGS_PATH, 'utf8'), messageContext);
  const catalog = messageContext.HolidayRushMessages;
  const expectedLeads = [
    'To try for 389, check 822ba292 and these units above the minimums.',
    'Para tentar 389, confira 822ba292 e estas unidades além dos mínimos.',
    'Para intentar 389, verifica 822ba292 y estas unidades por encima de los mínimos.',
    '如需争取 389 个订单，请核实 822ba292 及以下超出最低数量的部分。',
  ];
  const seen = new Set();
  for (const [n, index] of [null, 0, 1, 2].entries()) {
    const used = new Set();
    const languageImpl = index === null ? undefined : {
      message(el, source, values = {}) {
        used.add(source);
        const text = catalog[source]?.[index] || source;
        el.textContent = text.replace(/\{([A-Za-z_]+)\}/g, (t, k) => (Object.hasOwn(values, k) ? String(values[k]) : t));
      },
    };
    const h = await renderWith(loadHorizon(), languageImpl);
    pick(h, 'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0');
    const p2 = paragraphs(h)[2];
    const spans = p2.children.filter((c) => c.tagName === 'SPAN');
    assert.equal(spans[0].textContent, expectedLeads[n], `language ${index}: exact translated lead`);
    assert.deepEqual(
      spans.slice(1).map((x) => x.textContent),
      ['+180 PART001 \u00b7 81b8b7b9', '+51 PART011 \u00b7 e1c0c46b'],
      `language ${index}: extra lines intact`
    );
    const full = p2.fullText();
    assert.ok(!/[—–;]/.test(full), `language ${index}: no dash or semicolon`);
    assert.doesNotMatch(full, /2027-02-16/, `language ${index}: expiry not repeated`);
    seen.add(spans[0].textContent);
    for (const source of used) if (source) assert.ok(Object.hasOwn(catalog, source), `language ${index}: catalog has ${source}`);
  }
  assert.equal(seen.size, 4, 'four distinct translations for extras lead');
});

test('IS50-ALTERNATIVAS-1850 contraprova: digest, full count, id, or target mismatch suppresses extras', async () => {
  const cases = [
    ['digest changed', (p) => { p.evidence_sha256 = 'c'.repeat(64); }],
    ['full count changed', (p) => { p.shipments.find((s) => s.shipment_id.startsWith('a4d7b9fc')).without_orders = 331; }],
    ['uppercase id', (p) => { p.shipments.find((s) => s.shipment_id.startsWith('a4d7b9fc')).shipment_id = 'A4D7B9FC-95B6-4C94-B1F9-DBC8A34F44D0'; }],
    ['alternative target changed', (p) => { p.shipments.find((s) => s.shipment_id.startsWith('a4d7b9fc')).alternative_orders = 360; }],
  ];
  for (const [name, mutate] of cases) {
    const payload = loadHorizon();
    mutate(payload);
    const h = await renderWith(payload);
    const target = payload.shipments.find((s) => s.shipment_id.toLowerCase().startsWith('a4d7b9fc'));
    pick(h, target.shipment_id);
    const p2 = paragraphs(h)[2];
    const action = p2.fullText();
    assert.equal(action, `To try for ${target.alternative_orders}, check ${shortCodes(target)}.`, `${name}: falls back cleanly without extras`);
    assert.equal(p2.children.filter((c) => c.tagName === 'BR').length, 0, `${name}: no line breaks`);
    assert.equal(fallbackDetails(h).length, 0, `${name}: no details`);
    assert.doesNotMatch(action, /\+180|\+51|extras above the minimums|units above the minimums/, `${name}: no stale extras`);
  }
});

// IS50-CONFERENCIA-1935. Optional collapsed <details>/<summary> after the extras for the 3 verified
// strict cases only: shows short replacement code, only the 4 strictly required SKU quantities (no
// dispensable lines), common simulated expiry note (no new dates), joint PART001 warning on a4d7b9fc,
// all 4 languages via catalog, fail-closed on replacement_shipments/digest/id/full/target mismatch.
const STRICT_CHECK_ITEMS = {
  '80ee1cef-aafa-48eb-8569-746203cf826f': { code: '70a70c59', items: ['101 PART015', '36 PART006'], joint: false },
  'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0': { code: '822ba292', items: ['250 PART001'], joint: true },
  'e1c0c46b-129c-417b-9ebd-78c1ff1ae020': { code: '50777ba6', items: ['42 PART013'], joint: false },
};

test('IS50-CONFERENCIA-1935: collapsed details on 3 strict cases only, 4 required lines, no new dates, 7 others unchanged', async () => {
  const horizon = loadHorizon();
  const h = await renderWith(horizon);
  let totalLines = 0;
  for (const s of horizon.shipments) {
    pick(h, s.shipment_id);
    const dets = fallbackDetails(h);
    const spec = STRICT_CHECK_ITEMS[s.shipment_id];
    const all = h.byId.get('receiving-horizon-fallback').fullText();
    assert.equal((all.match(/2027-02-16/g) || []).length, 1, `${s.shipment_id}: 2027-02-16 once`);
    assert.doesNotMatch(all, /2027-01-(18|22|23)|2027-02-15/, `${s.shipment_id}: no separate threshold date in UI`);
    assert.ok(!/[—–;]/.test(all), `${s.shipment_id}: no dash or semicolon`);
    if (!spec) {
      assert.equal(dets.length, 0, `${s.shipment_id}: no details on other 7 shipments`);
      continue;
    }
    assert.equal(dets.length, 1, `${s.shipment_id}: single native details`);
    const det = dets[0];
    assert.equal(det.open, false, `${s.shipment_id}: collapsed by default`);
    assert.equal(det.children[0].tagName, 'SUMMARY');
    assert.equal(det.children[0].textContent, 'Check replacement items');
    const itemsP = det.children[1];
    const spans = itemsP.children.filter((c) => c.tagName === 'SPAN');
    assert.equal(spans[0].textContent, `Minimum for ${spec.code}`);
    assert.ok(!spans[0].textContent.endsWith(':'), `${s.shipment_id}: no trailing colon on lead`);
    assert.deepEqual(spans.slice(1).map((x) => x.textContent), spec.items);
    assert.equal(itemsP.children.filter((c) => c.tagName === 'BR').length, spec.items.length);
    totalLines += spec.items.length;
    const note = det.children[2].fullText();
    assert.match(note, /Expiry is simulated, not confirmed\. If a date differs, recalculate before counting on 389\./);
    if (spec.joint) {
      assert.match(note, /^Check both PART001 quantities together \(250 \+ 180\)\./);
    } else {
      assert.doesNotMatch(note, /PART001/);
    }
  }
  assert.equal(totalLines, 4, 'only 4 strictly required replacement lines across the 3 cases');
});

test('IS50-CONFERENCIA-1935: four languages translate summary, lead, and caution via catalog', async () => {
  const messageContext = {};
  vm.runInNewContext(fs.readFileSync(STRINGS_PATH, 'utf8'), messageContext);
  const catalog = messageContext.HolidayRushMessages;
  const expectedSummaries = [
    'Check replacement items',
    'Peças da substituta',
    'Piezas del reemplazo',
    '核查替代货运明细',
  ];
  const expectedLeadsA = [
    'Minimum for 822ba292',
    'Mínimo na 822ba292',
    'Mínimo en 822ba292',
    '822ba292 最低要求',
  ];
  const seenJoint = new Set();
  const seenPlain = new Set();
  for (const [n, index] of [null, 0, 1, 2].entries()) {
    const used = new Set();
    const languageImpl = index === null ? undefined : {
      message(el, source, values = {}) {
        used.add(source);
        const text = catalog[source]?.[index] || source;
        el.textContent = text.replace(/\{([A-Za-z_]+)\}/g, (t, k) => (Object.hasOwn(values, k) ? String(values[k]) : t));
      },
    };
    const h = await renderWith(loadHorizon(), languageImpl);
    pick(h, 'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0');
    const detA = fallbackDetails(h)[0];
    assert.equal(detA.children[0].textContent, expectedSummaries[n], `lang ${index}: summary`);
    const spansA = detA.children[1].children.filter((c) => c.tagName === 'SPAN');
    assert.equal(spansA[0].textContent, expectedLeadsA[n], `lang ${index}: lead without colon`);
    assert.deepEqual(spansA.slice(1).map((x) => x.textContent), ['250 PART001']);
    const jointNote = detA.children[2].fullText();
    assert.match(jointNote, /PART001/);
    assert.match(jointNote, /250 \+ 180/);
    assert.ok(!/[—–;]/.test(detA.fullText()), `lang ${index}: no dash or semicolon`);
    seenJoint.add(jointNote);

    pick(h, '80ee1cef-aafa-48eb-8569-746203cf826f');
    const detB = fallbackDetails(h)[0];
    assert.deepEqual(detB.children[1].children.filter((c) => c.tagName === 'SPAN').slice(1).map((x) => x.textContent), ['101 PART015', '36 PART006']);
    seenPlain.add(detB.children[2].fullText());
    for (const source of used) if (source) assert.ok(Object.hasOwn(catalog, source), `lang ${index}: catalog has ${source}`);
  }
  assert.equal(seenJoint.size, 4, 'four distinct joint-caution translations');
  assert.equal(seenPlain.size, 4, 'four distinct plain-caution translations');
});

test('IS50-CONFERENCIA-1935 fail-closed: raw replacement_shipments, snapshot_sha256, and baseline count mutations suppress extras and details', async () => {
  const payloadMutations = [
    ['swapped replacement', (p, s) => { s.replacement_shipments = ['10596417-dd97-4670-b28b-33cf6ec09863']; }],
    ['extra replacement appended', (p, s) => { s.replacement_shipments = [...s.replacement_shipments, '10596417-dd97-4670-b28b-33cf6ec09863']; }],
    ['duplicate raw replacement', (p, s) => { s.replacement_shipments = [s.replacement_shipments[0], s.replacement_shipments[0]]; }],
    ['raw replacement with false', (p, s) => { s.replacement_shipments = [s.replacement_shipments[0], false]; }],
    ['raw replacement with own shipment_id', (p, s) => { s.replacement_shipments = [s.replacement_shipments[0], s.shipment_id]; }],
    ['uppercase replacement', (p, s) => { s.replacement_shipments = [s.replacement_shipments[0].toUpperCase()]; }],
    ['same prefix different tail', (p, s) => { s.replacement_shipments = ['822ba292-11dc-4e01-a12c-ea9845c23083']; }],
    ['protected_orders decremented', (p) => { p.protected_orders -= 1; }],
    ['snapshot_sha256 altered', (p) => { p.snapshot_sha256 = 'a'.repeat(64); }],
    ['verified_stock_orders altered', (p) => { p.verified_stock_orders = 97; }],
    ['optimistic_fefo_orders altered', (p) => { p.optimistic_fefo_orders = 388; }],
  ];
  for (const [name, mutate] of payloadMutations) {
    const payload = loadHorizon();
    const target = payload.shipments.find((s) => s.shipment_id === 'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0');
    mutate(payload, target);
    const h = await renderWith(payload);
    assert.equal(h.ok, true, `${name}: generic panel still accepted`);
    pick(h, target.shipment_id);
    const p2 = paragraphs(h)[2];
    assert.equal(p2.children.filter((c) => c.tagName === 'BR').length, 0, `${name}: no extras`);
    assert.equal(fallbackDetails(h).length, 0, `${name}: details suppressed`);
    assert.doesNotMatch(p2.fullText(), /\+180|\+51|units above the minimums/, `${name}: no unverified quantities`);
  }
});

test('IS50-CONFERENCIA-1935 CSS: local summary rule enforces >=44px touch target, native marker, and focus-visible', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'operator', 'recovery.css'), 'utf8');
  assert.match(css, /#receiving-horizon-fallback > details > summary\s*\{[^}]*display:\s*list-item;[^}]*min-height:\s*44px;/s);
  assert.match(css, /#receiving-horizon-fallback > details > summary:focus-visible\s*\{[^}]*outline:/s);
});

// IS50-OCURUSH-1950: verify the existing toggle visibility guard on the replacement details disclosure
// with simulated bounding rectangles (clipped -> minimal scroll, capped by sticky header +8, unclipped
// or closed -> no scroll, summary already under top/bottom bar -> no scroll).
test('IS50-OCURUSH-1950: toggle visibility guard handles clipped, header+8 cap, unclipped/closed, and under-bar cases', async () => {
  const scrollCalls = [];
  const topbar = { position: 'sticky', getBoundingClientRect: () => ({ top: 0, bottom: 56, height: 56 }) };
  const tabbar = { getBoundingClientRect: () => ({ top: 580, bottom: 640, height: 60 }) };
  const viewport = {
    innerHeight: 640,
    scrollCalls,
    querySelector: (selector) => {
      if (selector === '.topbar') return topbar;
      if (selector === '.rp-tabbar') return tabbar;
      return null;
    },
  };
  const payload = loadHorizon();
  const h = createHarness({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }),
    viewport,
  });
  assert.equal(await h.api.init(), true);
  const select = h.byId.get('receiving-horizon-shipment');
  select.value = 'a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0';
  select.dispatch('change');
  const det = fallbackDetails(h)[0];
  assert.ok(det, 'replacement details present on a4d7b9fc');

  let currentRect = { top: 430, bottom: 635.3 };
  det.getBoundingClientRect = () => currentRect;
  det.isConnected = true;

  // 1) Clipped by footer bar: scrolls only the minimum needed (ceil(635.3 - 580 + 8) = 64)
  det.open = true;
  det.dispatch('toggle');
  assert.deepEqual(scrollCalls, [{ top: 64, behavior: 'instant' }], 'clipped scrolls minimum needed');

  // 2) Tall expansion capped by sticky header + 8 (90 - (56 + 8) = 26 < 700 - 580 + 8 = 128)
  scrollCalls.length = 0;
  currentRect = { top: 90, bottom: 700 };
  det.open = true;
  det.dispatch('toggle');
  assert.deepEqual(scrollCalls, [{ top: 26, behavior: 'instant' }], 'scroll capped by sticky header + 8');

  // 3a) Unclipped: no scroll
  scrollCalls.length = 0;
  currentRect = { top: 200, bottom: 500 };
  det.open = true;
  det.dispatch('toggle');
  assert.equal(scrollCalls.length, 0, 'unclipped does not scroll');

  // 3b) Closed even if clipped: no scroll
  scrollCalls.length = 0;
  currentRect = { top: 430, bottom: 650 };
  det.open = false;
  det.dispatch('toggle');
  assert.equal(scrollCalls.length, 0, 'closed details does not scroll');

  // 3c) Disconnected: no scroll
  scrollCalls.length = 0;
  det.open = true;
  det.isConnected = false;
  det.dispatch('toggle');
  assert.equal(scrollCalls.length, 0, 'disconnected details does not scroll');
  det.isConnected = true;

  // 4a) Summary already under sticky topbar (top 50 < 56 + 8): no scroll
  scrollCalls.length = 0;
  currentRect = { top: 50, bottom: 650 };
  det.open = true;
  det.dispatch('toggle');
  assert.equal(scrollCalls.length, 0, 'under sticky topbar does not scroll');

  // 4b) Summary already under bottom tabbar (top 580 >= end 580): no scroll
  scrollCalls.length = 0;
  currentRect = { top: 580, bottom: 720 };
  det.open = true;
  det.dispatch('toggle');
  assert.equal(scrollCalls.length, 0, 'under bottom tabbar does not scroll');
});
