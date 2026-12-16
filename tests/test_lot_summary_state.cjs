'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const TRIAGE_JS = fs.readFileSync(
  path.join(__dirname, '..', 'operator', 'triage.js'),
  'utf8',
);

class FakeClassList {
  constructor() {
    this._set = new Set();
  }
  add(...names) {
    for (const n of names) this._set.add(n);
  }
  remove(...names) {
    for (const n of names) this._set.delete(n);
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) {
        this._set.delete(name);
        return false;
      }
      this._set.add(name);
      return true;
    }
    if (force) this._set.add(name);
    else this._set.delete(name);
    return Boolean(force);
  }
  contains(name) {
    return this._set.has(name);
  }
}

// Browser focus model for the harness: removing the focused node (or an ancestor) returns focus to BODY.
const focusState = { active: null, body: null };
const holds = (ancestor, node) => {
  for (let current = node; current; current = current.parentNode) if (current === ancestor) return true;
  return false;
};

class FakeElement {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.hidden = false;
    this.open = false;
    this.disabled = false;
    this.value = '';
    this.href = '';
    this.textContent = '';
    this.className = '';
    this.classList = new FakeClassList();
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.attrs = new Map();
    this.listeners = new Map();
  }
  get firstChild() {
    return this.children[0] || null;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child && typeof child === 'object') {
      if (focusState.active && holds(child, focusState.active)) focusState.active = focusState.body;
      child.parentNode = null;
    }
    return child;
  }
  appendChild(child) {
    if (child && typeof child === 'object') child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...items) {
    for (const item of items) {
      if (typeof item === 'string') {
        const node = new FakeElement('text');
        node.textContent = item;
        this.children.push(node);
      } else if (item) {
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
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatch(type, event = {}) {
    const payload = {
      type,
      target: this,
      preventDefault() {},
      ...event,
    };
    for (const fn of this.listeners.get(type) || []) {
      fn(payload);
    }
  }
  querySelector(sel) {
    if (!this._qMap) this._qMap = new Map();
    if (!this._qMap.has(sel)) this._qMap.set(sel, new FakeElement('span'));
    return this._qMap.get(sel);
  }
  querySelectorAll() {
    return [];
  }
  focus() {
    focusState.active = this;
  }
  scrollIntoView() {}
  click() {
    this.dispatch('click');
  }
}

function makeLotPayload(sku, { lotId = 'LOT-ORIG-1', expiresOn = '2027-02-01', quantity = 10 } = {}) {
  return {
    status: 'eligible',
    lot_id: lotId,
    expires_on: expiresOn,
    quantity,
    ship_by: '2026-12-22',
    cutoff_exclusive: '2027-01-12',
    sku,
    warehouse: 'WH-1',
    as_of: '2026-12-22',
  };
}

function makeScenario(id, sku, { frozenLotId = 'LOT-ORIG-1', completeLotQuery = true } = {}) {
  return {
    id,
    title: `Order ${id}`,
    order_id: id,
    sku,
    warehouse: 'WH-1',
    ship_by: '2026-12-22',
    lot_query: completeLotQuery
      ? { sku, warehouse: 'WH-1', as_of: '2026-12-22' }
      : { sku: '', warehouse: 'WH-1', as_of: '2026-12-22' },
    frozen_lot_check: makeLotPayload(sku, { lotId: frozenLotId }),
    evidence: [{ id: 'ev-1', label: 'Evidence 1', detail: 'Pinned stock check.' }],
    candidates: [{ id: 'hold', label: 'Hold basket', summary: 'Hold basket', evidence_ids: ['ev-1'] }],
  };
}

function makeDeterministic(scenarioId) {
  return {
    scenario_id: scenarioId,
    mode: 'deterministic',
    action_id: 'hold',
    ship_now: false,
    status: 'hold',
    action: 'Hold basket until lot and expiry are verified.',
    cause: 'Shortage on one ingredient.',
    next_action: 'Check incoming stock.',
    evidence_ids: ['ev-1'],
    candidates: [],
  };
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Optional: a language mock (labels change, data must not) and capture of the evidence download.
function createTriageHarness(fetchHandler, { language = null, globals = {} } = {}) {
  const byId = new Map();
  const getOrCreate = (id) => {
    if (!byId.has(id)) byId.set(id, new FakeElement('div', id));
    return byId.get(id);
  };

  const docListeners = new Map();
  const winListeners = new Map();

  const document = {
    body: new FakeElement('body'),
    get activeElement() {
      return focusState.active || this.body;
    },
    documentElement: new FakeElement('html'),
    getElementById: getOrCreate,
    createElement: (tag) => new FakeElement(tag),
    querySelector: (sel) => getOrCreate('qs:' + sel),
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const windowObj = {
    location: { search: '?case=50e1fd5c', pathname: '/', hash: '', href: 'http://127.0.0.1/?case=50e1fd5c' },
    history: { replaceState() {}, pushState() {} },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  };

  const downloads = [];
  class CaptureURL extends URL {
    static createObjectURL(blob) {
      downloads.push(blob);
      return 'blob:test-' + downloads.length;
    }
    static revokeObjectURL() {}
  }

  const sandbox = {
    console,
    document,
    window: windowObj,
    URL: CaptureURL,
    Blob,
    URLSearchParams,
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => {},
    fetch: fetchHandler,
  };
  if (language) sandbox.HolidayRushLanguage = language;
  Object.assign(sandbox, globals);
  focusState.active = null;
  focusState.body = document.body;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(TRIAGE_JS, sandbox, { filename: 'operator/triage.js' });
  return { byId, windowObj, document, downloads };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    text: async () => JSON.stringify(body),
  };
}

test('503 sets lotCheckFailed="true", recheck clears immediately, 200 keeps it absent', async () => {
  const s1 = makeScenario('50e1fd5c', 'PART001');
  const recheckDeferred = makeDeferred();
  let lotCalls = 0;

  const { byId } = createTriageHarness(async (url) => {
    if (url.startsWith('/api/scenarios')) {
      return jsonResponse(200, { scenarios: [s1], snapshot: { as_of: '2026-12-11' } });
    }
    if (url.startsWith('/api/triage/priority')) {
      return jsonResponse(200, makeDeterministic('50e1fd5c'));
    }
    if (url.startsWith('/api/lot')) {
      lotCalls += 1;
      if (lotCalls === 1) {
        return jsonResponse(503, { error: 'SCO unavailable' });
      }
      return recheckDeferred.promise;
    }
    throw new Error('Unexpected URL: ' + url);
  });

  await flushMicrotasks();
  const decision = byId.get('decision-section');
  assert.equal(decision.dataset.lotCheckFailed, 'true');
  assert.equal(byId.get('global-banner-message').textContent, 'Lot check failed.');

  // Trigger manual recheck: dataset.lotCheckFailed must be removed immediately while loading
  byId.get('lot-query-form').dispatch('submit');
  assert.equal(Object.hasOwn(decision.dataset, 'lotCheckFailed'), false);

  // Resolve recheck with 200: dataset.lotCheckFailed remains absent
  recheckDeferred.resolve(jsonResponse(200, makeLotPayload('PART001')));
  await flushMicrotasks();
  assert.equal(Object.hasOwn(decision.dataset, 'lotCheckFailed'), false);
});

test('failed recheck after a detected lot change sets lotCheckFailed="true" while preserving change alert', async () => {
  const s1 = makeScenario('50e1fd5c', 'PART001', { frozenLotId: 'LOT-ORIG-1' });
  let lotCalls = 0;

  const { byId } = createTriageHarness(async (url) => {
    if (url.startsWith('/api/scenarios')) {
      return jsonResponse(200, { scenarios: [s1] });
    }
    if (url.startsWith('/api/triage/priority')) {
      return jsonResponse(200, makeDeterministic('50e1fd5c'));
    }
    if (url.startsWith('/api/lot')) {
      lotCalls += 1;
      if (lotCalls === 1) {
        return jsonResponse(200, makeLotPayload('PART001', { lotId: 'LOT-DIFFERENT-9', expiresOn: '2027-02-05' }));
      }
      return jsonResponse(503, { error: 'SCO unavailable' });
    }
    throw new Error('Unexpected URL: ' + url);
  });

  await flushMicrotasks();
  const decision = byId.get('decision-section');
  assert.equal(Object.hasOwn(decision.dataset, 'lotCheckFailed'), false);
  assert.match(byId.get('global-banner-message').textContent, /SCO lot evidence changed/);

  // Recheck fails with 503: lotCheckFailed becomes "true" AND critical lot-change alert is preserved
  byId.get('lot-query-form').dispatch('submit');
  await flushMicrotasks();
  assert.equal(decision.dataset.lotCheckFailed, 'true');
  assert.equal(
    byId.get('global-banner-message').textContent,
    'The latest SCO recheck failed. The last verified evidence showed a change. Keep this basket on hold. Rebuild the pick plan from current SCO stock.',
  );
});

test('delayed /api/lot failure from a previous basket is aborted and cannot contaminate the active basket', async () => {
  const s1 = makeScenario('50e1fd5c', 'PART001');
  const s2 = makeScenario('basket-b', 'PART004');
  const slowLotA = makeDeferred();
  let signalA = null;

  const { byId } = createTriageHarness(async (url, opts = {}) => {
    if (url.startsWith('/api/scenarios')) {
      return jsonResponse(200, { scenarios: [s1, s2] });
    }
    if (url.startsWith('/api/triage/priority')) {
      const id = url.includes('basket-b') ? 'basket-b' : '50e1fd5c';
      return jsonResponse(200, makeDeterministic(id));
    }
    if (url.startsWith('/api/lot')) {
      if (url.includes('PART001')) {
        signalA = opts.signal;
        return slowLotA.promise;
      }
      return jsonResponse(200, makeLotPayload('PART004'));
    }
    throw new Error('Unexpected URL: ' + url);
  });

  await flushMicrotasks();
  const decision = byId.get('decision-section');
  assert.equal(Object.hasOwn(decision.dataset, 'lotCheckFailed'), false);

  // Switch to basket-b while 50e1fd5c /api/lot is still pending
  const buttons = byId.get('scenario-buttons').children;
  assert.equal(buttons.length, 2);
  buttons[1].dispatch('click');
  await flushMicrotasks();

  assert.equal(signalA?.aborted, true, 'previous basket /api/lot request should be aborted on switch');
  assert.equal(Object.hasOwn(decision.dataset, 'lotCheckFailed'), false);

  // Now reject the old slow request from basket A: must NOT contaminate basket B
  slowLotA.reject(new Error('503 delayed failure from basket A'));
  await flushMicrotasks();
  assert.equal(Object.hasOwn(decision.dataset, 'lotCheckFailed'), false);
});

test('incomplete lot_query sets lotCheckFailed="true" and switching to a valid basket clears it', async () => {
  const incomplete = makeScenario('50e1fd5c', 'PART001', { completeLotQuery: false });
  const valid = makeScenario('basket-b', 'PART004');
  const pendingB = makeDeferred();

  const { byId } = createTriageHarness(async (url) => {
    if (url.startsWith('/api/scenarios')) {
      return jsonResponse(200, { scenarios: [incomplete, valid] });
    }
    if (url.startsWith('/api/triage/priority')) {
      return jsonResponse(200, makeDeterministic('50e1fd5c'));
    }
    if (url.startsWith('/api/lot')) {
      return pendingB.promise;
    }
    throw new Error('Unexpected URL: ' + url);
  });

  await flushMicrotasks();
  const decision = byId.get('decision-section');
  assert.equal(decision.dataset.lotCheckFailed, 'true');

  // Switch to valid basket: cleared immediately while /api/lot is in flight
  byId.get('scenario-buttons').children[1].dispatch('click');
  assert.equal(Object.hasOwn(decision.dataset, 'lotCheckFailed'), false);
});

// ---------------------------------------------------------------------------
// IS50-HISTORICO-1334. Basket decision download (schema_version 1), exported by the real click handler.
// Proposed contract: only operator_guidance is added, with exactly
// {release_allowed:false, decision_scope:"saved_snapshot", plan_action, lot_check}.
// plan_action: "rebuild_pick_plan" while a lot change is known (current or last verified), else
// "follow_snapshot" for a recognized candidate, else "manual_review". lot_check repeats the lookup status:
// "received" is an SCO answer, never a physical receipt. Everything else in the file stays as it is.

const LANGUAGES = ['en', 'pt-BR', 'es', 'zh-Hans'];
const LEAKS = ['SCO unavailable', 'could not be verified', 'timed out', 'PART999', 'Error'];

function languageMock(lang) {
  // Synthetic translation: every visible label changes with the language, the exported data must not.
  const translate = (source, values = {}) => {
    const text = String(source).replace(/\{(\w+)\}/g, (token, key) => (key in values ? String(values[key]) : token));
    return lang === 'en' ? text : `[${lang}] ${text}`;
  };
  return {
    message(element, source, values) { element.textContent = translate(source, values); },
    text: (source) => translate(source),
    getLanguage: () => lang,
    apply() {},
  };
}

async function exported(byId, downloads) {
  const before = downloads.length;
  byId.get('btn-download-evidence').dispatch('click');
  assert.equal(downloads.length, before + 1, 'the click handler exported one file');
  const blob = downloads.at(-1);
  assert.equal(blob.type, 'application/json');
  const text = await blob.text();
  return { text, receipt: JSON.parse(text) };
}

// Synthetic PART001 fixture mirroring the archived quantity of 10, injected 503 and wrong-SKU answers, synthetic quantity 9.
async function runSequence({ lang = 'en', actionId = 'hold' } = {}) {
  const scenario = makeScenario('50e1fd5c', 'PART001');
  const pending = [];
  const answers = [
    () => jsonResponse(503, { error: 'SCO unavailable' }),                     // first503
    () => jsonResponse(200, makeLotPayload('PART001')),                        // retryOK
    () => jsonResponse(200, makeLotPayload('PART001', { quantity: 9 })),       // changed
    () => { const d = makeDeferred(); pending.push(d); return d.promise; },    // during-retry503 -> retry503
    () => jsonResponse(200, makeLotPayload('PART999')),                        // wrongScope
    () => { const d = makeDeferred(); pending.push(d); return d.promise; },    // during-backOK -> backOK
  ];
  let lotCalls = 0;
  const { byId, downloads } = createTriageHarness(async (url) => {
    if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios: [scenario], snapshot: { as_of: '2026-12-11' } });
    if (url.startsWith('/api/triage/priority')) return jsonResponse(200, { ...makeDeterministic('50e1fd5c'), action_id: actionId });
    if (url.startsWith('/api/lot')) return answers[lotCalls++]();
    throw new Error('Unexpected URL: ' + url);
  }, { language: languageMock(lang) });
  const recheck = async () => {
    byId.get('lot-query-form').dispatch('submit');
    await flushMicrotasks();
  };
  const states = {};
  await flushMicrotasks();
  states.first503 = await exported(byId, downloads);
  await recheck();
  states.retryOK = await exported(byId, downloads);
  await recheck();
  states.changed = await exported(byId, downloads);
  await recheck();
  states['during-retry503'] = await exported(byId, downloads);
  pending[0].resolve(jsonResponse(503, { error: 'SCO unavailable' }));
  await flushMicrotasks();
  states.retry503 = await exported(byId, downloads);
  await recheck();
  states.wrongScope = await exported(byId, downloads);
  await recheck();
  states['during-backOK'] = await exported(byId, downloads);
  pending[1].resolve(jsonResponse(200, makeLotPayload('PART001')));
  await flushMicrotasks();
  states.backOK = await exported(byId, downloads);
  assert.equal(lotCalls, 6);
  return states;
}

// state: [lot_check, plan_action, comparison observation or null]
const EXPECTED = {
  first503: ['failed', 'follow_snapshot', null],
  retryOK: ['received', 'follow_snapshot', null],
  changed: ['received', 'rebuild_pick_plan', 'current'],
  'during-retry503': ['pending', 'rebuild_pick_plan', 'last_verified'],
  retry503: ['failed', 'rebuild_pick_plan', 'last_verified'],
  wrongScope: ['failed', 'rebuild_pick_plan', 'last_verified'],
  'during-backOK': ['pending', 'rebuild_pick_plan', 'last_verified'],
  backOK: ['received', 'follow_snapshot', null],
};

test('decision download: existing fields, hold and fingerprints are kept in all 8 states', async () => {
  const states = await runSequence();
  assert.deepEqual(Object.keys(states), Object.keys(EXPECTED));
  for (const [name, [lotCheck, , observation]] of Object.entries(EXPECTED)) {
    const { receipt } = states[name];
    assert.equal(receipt.schema_version, 1, name);
    assert.equal(receipt.scenario, '50e1fd5c', name);
    assert.deepEqual(receipt.decision, makeDeterministic('50e1fd5c'), name + ': decision is the snapshot result, unchanged');
    assert.equal(receipt.decision.ship_now, false, name + ': hold kept');
    assert.deepEqual(receipt.provenance, { order_id: null, scenario_sha256: null, snapshot: { as_of: '2026-12-11' } }, name);
    assert.deepEqual(receipt.evidence, makeScenario('50e1fd5c', 'PART001').evidence, name);
    assert.deepEqual(receipt.sco_lot_query, { sku: 'PART001', warehouse: 'WH-1', as_of: '2026-12-22' }, name);
    assert.equal(receipt.sco_lot_check_status, lotCheck, name);
    if (lotCheck === 'received') {
      assert.deepEqual(receipt.sco_lot_check, makeLotPayload('PART001', { quantity: name === 'changed' ? 9 : 10 }), name);
    } else {
      assert.equal(receipt.sco_lot_check, null, name + ': no answer stored while pending or failed');
    }
    const comparison = receipt.sco_lot_snapshot_comparison;
    if (!observation) {
      assert.equal(comparison, undefined, name + ': no comparison');
    } else {
      assert.equal(comparison.observation, observation, name);
      assert.equal(comparison.status, 'changed', name);
      assert.deepEqual(comparison.changed_fields, ['quantity'], name);
      assert.equal(comparison.frozen_lot_check.quantity, 10, name);
      assert.equal(comparison.observed_lot_check.quantity, 9, name + ': last verified quantity 9 preserved');
    }
  }
});

test('decision download: operator_guidance is the only new field, exact keys, plan precedence and lot_check', async () => {
  const states = await runSequence();
  for (const [name, [lotCheck, planAction]] of Object.entries(EXPECTED)) {
    const { receipt } = states[name];
    assert.ok(Object.hasOwn(receipt, 'operator_guidance'), name + ': operator_guidance present');
    assert.deepEqual(receipt.operator_guidance, {
      release_allowed: false,
      decision_scope: 'saved_snapshot',
      plan_action: planAction,
      lot_check: lotCheck,
    }, name);
    assert.equal(receipt.operator_guidance.lot_check, receipt.sco_lot_check_status, name);
    const known = ['schema_version', 'scenario', 'provenance', 'decision', 'evidence', 'certificate', 'sco_lot_query',
      'sco_lot_check_status', 'sco_lot_check', 'sco_lot_snapshot_comparison', 'operator_guidance'];
    assert.deepEqual(Object.keys(receipt).filter((key) => !known.includes(key)), [], name + ': nothing else added');
    assert.equal(receipt.decision.action_id, 'hold', name + ': guidance never rewrites the algorithm result');
  }
  const rebuild = Object.entries(states).filter(([, s]) => s.receipt.operator_guidance?.plan_action === 'rebuild_pick_plan');
  assert.deepEqual(rebuild.map(([name]) => name), ['changed', 'during-retry503', 'retry503', 'wrongScope', 'during-backOK']);
});

test('decision download: no invalid answer or technical message leaks, and nothing claims a physical receipt', async () => {
  const states = await runSequence();
  for (const [name, { text, receipt }] of Object.entries(states)) {
    for (const leak of LEAKS) assert.ok(!text.includes(leak), name + ' leaks ' + leak);
    assert.ok(!/"(arrival|received|shipped|expiry)_confirmed"\s*:\s*true/i.test(text), name + ': no confirmation claim');
    assert.equal(receipt.operator_guidance?.release_allowed, false, name);
  }
});

test('decision download: same case in en, pt-BR, es and zh-Hans exports byte-identical files', async () => {
  const runs = [];
  for (const lang of LANGUAGES) runs.push(await runSequence({ lang }));
  for (const name of Object.keys(EXPECTED)) {
    for (let i = 1; i < runs.length; i += 1) {
      assert.equal(runs[i][name].text, runs[0][name].text, `${name} in ${LANGUAGES[i]}`);
    }
    assert.ok(!runs[0][name].text.includes('[pt-BR]'), name + ': no translated label in the file');
  }
});

test('decision download: an unrecognized decision is manual_review, and a lot change still wins', async () => {
  const states = await runSequence({ actionId: 'not-a-candidate' });
  assert.equal(states.retryOK.receipt.decision.action_id, 'not-a-candidate', 'decision kept as returned');
  assert.equal(states.retryOK.receipt.operator_guidance?.plan_action, 'manual_review');
  assert.equal(states.first503.receipt.operator_guidance?.plan_action, 'manual_review');
  assert.equal(states.changed.receipt.operator_guidance?.plan_action, 'rebuild_pick_plan');
  assert.equal(states.wrongScope.receipt.operator_guidance?.plan_action, 'rebuild_pick_plan');
  assert.equal(states.backOK.receipt.operator_guidance?.plan_action, 'manual_review');
});

// ---------------------------------------------------------------------------
// IS50-EVIDENCIA-1349. Evidence tab after a valid lot change: separate saved data from current conduct.
// Same case, 5 states without a new selection: same (10), changed (9), pending, failed (503), restored (10).
// No new literal or exact warning class is required: the green verified badge and the stale
// "Supports action" footer must go, the footer keeps the evidence key and says to hold and rebuild.

async function evidenceSequence({ lang = 'en', evidenceIds = ['ev-1'], ruleFails = false, select = 'ev-1' } = {}) {
  const scenario = makeScenario('50e1fd5c', 'PART001');
  const pending = [];
  const answers = [
    () => jsonResponse(200, makeLotPayload('PART001')),                        // same
    () => jsonResponse(200, makeLotPayload('PART001', { quantity: 9 })),       // changed
    () => { const d = makeDeferred(); pending.push(d); return d.promise; },    // pending -> failed
    () => jsonResponse(200, makeLotPayload('PART001')),                        // restored
  ];
  let lotCalls = 0;
  const { byId, downloads } = createTriageHarness(async (url) => {
    if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios: [scenario], snapshot: { as_of: '2026-12-11' } });
    if (url.startsWith('/api/triage/priority')) {
      return ruleFails ? jsonResponse(500, { error: 'rule failed' })
        : jsonResponse(200, { ...makeDeterministic('50e1fd5c'), evidence_ids: evidenceIds });
    }
    if (url.startsWith('/api/lot')) return answers[lotCalls++]();
    throw new Error('Unexpected URL: ' + url);
  }, { language: languageMock(lang) });
  await flushMicrotasks();

  // The person selects one item once; every later state arrives without a new selection.
  const chips = byId.get('det-evidence-chips').children;
  const listButton = byId.get('evidence-list').children.find((node) => node.listeners?.has('click'));
  const target = select === 'ev-1' ? listButton : chips.find((node) => (node.textContent || '').includes(select));
  if (target) target.dispatch('click');
  await flushMicrotasks();

  const read = () => ({
    badgeText: byId.get('rule-mode-badge').textContent,
    badgeClass: byId.get('rule-mode-badge').className,
    title: byId.get('inspector-title').textContent,
    detail: byId.get('inspector-detail').textContent,
    refs: byId.get('inspector-refs').textContent,
    listFirst: byId.get('evidence-list').children[0],
    listSize: byId.get('evidence-list').children.length,
  });
  const focusCalls = [];
  const realFocus = FakeElement.prototype.focus;
  FakeElement.prototype.focus = function focus() { focusCalls.push(this.id || this.tagName); };
  const states = {};
  try {
    states.same = read();
    const recheck = async () => { byId.get('lot-query-form').dispatch('submit'); await flushMicrotasks(); };
    await recheck();
    states.changed = read();
    await recheck();
    states.pending = read();
    pending[0].resolve(jsonResponse(503, { error: 'SCO unavailable' }));
    await flushMicrotasks();
    states.failed = read();
    await recheck();
    states.restored = read();
  } finally {
    FakeElement.prototype.focus = realFocus;
  }
  const blocked = ruleFails ? null : (await exported(byId, downloads)).receipt;
  return { states, focusCalls, blocked, lotCalls };
}

const DIVERGENT = ['changed', 'pending', 'failed'];

for (const lang of LANGUAGES) {
  test(`evidence tab (${lang}): saved rule data vs current conduct across same, changed, pending, failed, restored`, async () => {
    const { states, focusCalls, blocked, lotCalls } = await evidenceSequence({ lang });
    assert.equal(lotCalls, 4);
    const base = states.same;
    const tag = lang === 'en' ? '' : `[${lang}] `;
    assert.equal(base.badgeClass, 'badge badge-ok', 'before any change the rule badge is the green verified one');
    assert.match(base.refs, /Supports action: .*ev-1/, 'before any change the footer names the supported action');

    for (const name of DIVERGENT) {
      const now = states[name];
      assert.ok(!/\bbadge-ok\b/.test(now.badgeClass), `${name}: no green badge`);
      assert.notEqual(now.badgeText, base.badgeText, `${name}: not "Rule: verified"`);
      assert.ok(now.badgeText.trim() && !/Rule: (error|running)/.test(now.badgeText), `${name}: a saved-data warning, not error or running`);
      if (tag) assert.ok(now.badgeText.startsWith(tag), `${name}: badge text goes through the translation layer`);
      assert.ok(!/Supports action/.test(now.refs), `${name}: stale recommendation removed`);
      assert.ok(now.refs.includes('ev-1'), `${name}: evidence key kept`);
      assert.match(now.refs, /hold/i, `${name}: keep the basket on hold`);
      assert.match(now.refs, /rebuild the pick plan/i, `${name}: rebuild the plan from current SCO stock`);
      if (tag) assert.ok(now.refs.startsWith(tag), `${name}: footer text goes through the translation layer`);
      assert.equal(now.title, base.title, `${name}: selected title kept`);
      assert.equal(now.detail, base.detail, `${name}: selected body kept`);
      assert.equal(now.listFirst, base.listFirst, `${name}: evidence list not re-rendered`);
      assert.equal(now.listSize, base.listSize, `${name}: same list`);
    }
    for (const field of ['badgeText', 'badgeClass', 'title', 'detail', 'refs', 'listFirst']) {
      assert.equal(states.restored[field], base[field], `restored: ${field} back to the original`);
    }
    assert.deepEqual(focusCalls, [], 'no focus change during the transitions');
    assert.equal(blocked.operator_guidance.release_allowed, false, 'basket stays blocked');
    assert.equal(blocked.decision.ship_now, false);
  });
}

test('evidence tab: a rule error and a missing reference are preserved while the lot changes', async () => {
  const failing = await evidenceSequence({ ruleFails: true });
  for (const name of ['same', ...DIVERGENT, 'restored']) {
    assert.equal(failing.states[name].badgeClass, 'badge badge-err', `${name}: rule error kept`);
    assert.equal(failing.states[name].badgeText, 'Rule: error', name);
  }
  const missing = await evidenceSequence({ evidenceIds: ['ev-1', 'ev-missing'], select: 'ev-missing' });
  assert.match(missing.states.same.title, /Unverified reference: ev-missing/, 'missing reference selected');
  for (const name of DIVERGENT) {
    assert.equal(missing.states[name].title, missing.states.same.title, `${name}: missing reference title kept`);
    assert.equal(missing.states[name].refs, '', `${name}: no instruction attached to a missing reference`);
    assert.equal(missing.states[name].detail, missing.states.same.detail, name);
  }
});

test('evidence tab: a lot change known before the rule answers still shows the warning, never the green badge', async () => {
  const scenario = makeScenario('50e1fd5c', 'PART001');
  const rule = makeDeferred();
  const { byId } = createTriageHarness(async (url) => {
    if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios: [scenario], snapshot: { as_of: '2026-12-11' } });
    if (url.startsWith('/api/triage/priority')) return rule.promise;
    if (url.startsWith('/api/lot')) return jsonResponse(200, makeLotPayload('PART001', { quantity: 9 }));
    throw new Error('Unexpected URL: ' + url);
  });
  await flushMicrotasks();
  rule.resolve(jsonResponse(200, makeDeterministic('50e1fd5c')));
  await flushMicrotasks();
  const badge = byId.get('rule-mode-badge');
  assert.ok(!/\bbadge-ok\b/.test(badge.className), 'no green badge when the rule arrives after the change');
  assert.notEqual(badge.textContent, 'Rule: verified');
  const refs = byId.get('inspector-refs').textContent;
  assert.ok(!/Supports action/.test(refs));
  assert.ok(refs.includes('ev-1'));
  assert.match(refs, /rebuild the pick plan/i);
});


// ---------------------------------------------------------------------------
// IS50-FOCO-1404. Evidence list keyboard focus, on the real producer. Activating an item (click, Enter,
// Space) or moving with the arrows keeps the same option nodes and native focus, one valid aria-selected,
// arrows cycle, async answers never move focus, and a chip opens the Evidence tab with focus on the tab.

function evidenceScenario() {
  const scenario = makeScenario('50e1fd5c', 'PART001');
  scenario.evidence = [
    { id: 'ev-1', label: 'Evidence 1', detail: 'Pinned stock check.' },
    { id: 'ev-2', label: 'Evidence 2', detail: 'Second fact.' },
    { id: 'ev-3', label: 'Evidence 3', detail: 'Third fact.' },
  ];
  return scenario;
}

async function evidencePage({ ruleIds = ['ev-1'], lot = null, rule = null } = {}) {
  const tab = new FakeElement('button', 'evidence-tab');
  const opened = [];
  const tabs = { open(name, options = {}) { opened.push([name, { ...options }]); if (options.focus) tab.focus(); } };
  const scenario = evidenceScenario();
  const { byId, document } = createTriageHarness(async (url) => {
    if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios: [scenario], snapshot: { as_of: '2026-12-11' } });
    if (url.startsWith('/api/triage/priority')) {
      return rule ? rule.promise : jsonResponse(200, { ...makeDeterministic('50e1fd5c'), evidence_ids: ruleIds });
    }
    if (url.startsWith('/api/lot')) return lot ? lot() : jsonResponse(200, makeLotPayload('PART001'));
    throw new Error('Unexpected URL: ' + url);
  }, { globals: { RushProofEvidenceTabs: tabs } });
  await flushMicrotasks();
  const list = byId.get('evidence-list');
  const options = () => list.children.filter((node) => node.getAttribute?.('role') === 'option');
  const selected = () => options().filter((node) => node.getAttribute('aria-selected') === 'true');
  // The item key is read from its .evidence-item-id text, wherever it sits inside the option.
  const idOf = (node) => {
    const stack = [node];
    while (stack.length) {
      const current = stack.pop();
      if (String(current.className || '').split(/\s+/).includes('evidence-item-id')) return current.textContent.replace(/[()]/g, '');
      stack.push(...(current.children || []).filter((child) => child && typeof child === 'object'));
    }
    return '';
  };
  return { byId, document, list, options, selected, idOf, tab, opened };
}

function press(node, key) {
  node.dispatch('keydown', { key });
  // A native button turns Enter (on keydown) and Space (on keyup) into a click.
  if (key === 'Enter') node.dispatch('click', { detail: 0 });
  if (key === ' ') {
    node.dispatch('keyup', { key });
    node.dispatch('click', { detail: 0 });
  }
}

function assertListState(page, wantedId, label) {
  const sel = page.selected();
  assert.equal(sel.length, 1, label + ': exactly one aria-selected');
  assert.equal(page.idOf(sel[0]), wantedId, label + ': aria-selected on the chosen item');
  for (const node of page.options()) {
    assert.equal(['true', 'false'].includes(node.getAttribute('aria-selected')), true, label + ': aria-selected is true or false');
  }
}

for (const [name, key] of [['click', null], ['Enter', 'Enter'], ['Space', ' ']]) {
  test(`evidence list: ${name} on an item keeps the same option nodes and focus on the activated item`, async () => {
    const page = await evidencePage();
    const before = page.options();
    assert.equal(before.length, 3);
    const target = before[1];
    target.focus();
    if (key) press(target, key);
    else target.dispatch('click', { detail: 1 });
    await flushMicrotasks();
    assert.deepEqual(page.options(), before, 'same option nodes in the same order (no rebuild)');
    assert.equal(page.document.activeElement, target, 'focus stays on the activated item, not BODY');
    assert.equal(holds(page.list, target), true, 'the item is still in the list');
    assertListState(page, 'ev-2', name);
    assert.match(page.byId.get('inspector-title').textContent, /Evidence 2/);
  });
}

test('evidence list: arrows move focus and selection on the same nodes and cycle at both ends', async () => {
  const page = await evidencePage();
  const nodes = page.options();
  nodes[0].focus();
  press(page.document.activeElement, 'ArrowDown');
  await flushMicrotasks();
  assert.equal(page.document.activeElement, nodes[1], 'ArrowDown');
  assertListState(page, 'ev-2', 'ArrowDown');
  press(page.document.activeElement, 'ArrowDown');
  press(page.document.activeElement, 'ArrowDown');
  await flushMicrotasks();
  assert.equal(page.document.activeElement, nodes[0], 'ArrowDown cycles from last to first');
  assertListState(page, 'ev-1', 'cycle down');
  press(page.document.activeElement, 'ArrowUp');
  await flushMicrotasks();
  assert.equal(page.document.activeElement, nodes[2], 'ArrowUp cycles from first to last');
  assertListState(page, 'ev-3', 'cycle up');
  assert.deepEqual(page.options(), nodes, 'arrows never rebuild the options');
});

test('evidence list: async answers never move focus or replace the focused item', async () => {
  const rule = makeDeferred();
  const lot = makeDeferred();
  const page = await evidencePage({ rule, lot: () => lot.promise });
  const nodes = page.options();
  nodes[2].focus(); // Keyboard focus only: nothing is activated, so any later change comes from the answers.
  rule.resolve(jsonResponse(200, makeDeterministic('50e1fd5c')));
  await flushMicrotasks();
  lot.resolve(jsonResponse(200, makeLotPayload('PART001', { quantity: 9 })));
  await flushMicrotasks();
  assert.equal(page.document.activeElement, nodes[2], 'focus kept after the rule and lot answers');
  assert.equal(holds(page.list, nodes[2]), true, 'focused item still in the list');
  assert.equal(page.selected().length, 1, 'still exactly one aria-selected');
});

test('evidence chips: a chip selects the item and focuses the Evidence tab, and a missing reference selects no option', async () => {
  const page = await evidencePage({ ruleIds: ['ev-3', 'ev-missing'] });
  const nodes = page.options();
  const chips = () => page.byId.get('det-evidence-chips').children;
  const chipFor = (text) => chips().find((node) => (node.textContent || '').includes(text));

  chipFor('Evidence 3').dispatch('click', { detail: 1 });
  await flushMicrotasks();
  assert.deepEqual(page.opened.at(-1), ['evidence', { focus: true }]);
  assert.equal(page.document.activeElement, page.tab, 'focus on the Evidence tab');
  assertListState(page, 'ev-3', 'chip');
  assert.deepEqual(page.options(), nodes, 'chip selection reuses the options');

  chipFor('ev-missing').dispatch('click', { detail: 1 });
  await flushMicrotasks();
  assert.equal(page.document.activeElement, page.tab, 'focus on the Evidence tab for a missing reference');
  assert.match(page.byId.get('inspector-title').textContent, /Unverified reference: ev-missing/);
  assert.equal(page.selected().length, 0, 'no valid option is marked for a missing reference');
  assert.deepEqual(page.options(), nodes);
});

test('evidence list: a late rule updates citations without overwriting a deliberate selection', async () => {
  const rule = makeDeferred();
  const page = await evidencePage({ rule });
  const nodes = page.options();
  nodes[2].focus();
  nodes[2].dispatch('click');
  rule.resolve(jsonResponse(200, { ...makeDeterministic('50e1fd5c'), evidence_ids: ['ev-1'] }));
  await flushMicrotasks();
  assert.equal(page.selected()[0], nodes[2]);
  assert.equal(page.document.activeElement, nodes[2]);
  assert.equal(nodes[0].children[1].children[0].textContent, 'Used by fixed rule');
  assert.equal(nodes[2].children[1].children.length, 0);
});

async function auditLiveResponse(change, pinned = true) {
  const scenario = makeScenario('50e1fd5c', 'PART001');
  if (!pinned) delete scenario.frozen_lot_check;
  const actual = { ...makeLotPayload('PART001'), ...change };
  const { byId, downloads } = createTriageHarness(async url => {
    if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios: [scenario], snapshot: { as_of: '2026-12-11' } });
    if (url.startsWith('/api/triage/priority')) return jsonResponse(200, makeDeterministic('50e1fd5c'));
    if (url.startsWith('/api/lot')) return jsonResponse(200, actual);
    throw new Error('Unexpected URL: ' + url);
  });
  await flushMicrotasks();
  const { receipt: result } = await exported(byId, downloads);
  return { result, failed: byId.get('decision-section').dataset.lotCheckFailed };
}

for (const pinned of [true, false]) {
  const label = pinned ? 'with frozen evidence' : 'without frozen evidence';
  for (const [name, change] of Object.entries({
    boundary: { expires_on: '2027-01-12' },
    expired: { expires_on: '2026-12-28' },
    calendar: { expires_on: '2027-02-29' },
    cutoff: { cutoff_exclusive: '2027-01-11' },
    date: { ship_by: '2026-12-21' },
    item: { sku: 'PART002' },
    warehouse: { warehouse: 'WH-2' },
    fractional: { quantity: 1.5 },
    unsafe: { quantity: 9007199254740992 },
    inconsistent: { status: 'no_eligible_lot' },
  })) {
    test('SCO lot refusal ' + name + ' ' + label, async () => {
      const { result, failed } = await auditLiveResponse(change, pinned);
      assert.equal(failed, 'true');
      assert.equal(result.sco_lot_check_status, 'failed');
      assert.equal(result.sco_lot_check, null);
    });
  }
  for (const [name, change] of Object.entries({
    thresholdPlusOne: { expires_on: '2027-01-13' },
    empty: { status: 'no_eligible_lot', lot_id: null, expires_on: null, quantity: null },
    unchanged: {},
  })) {
    test('SCO lot response ' + name + ' ' + label, async () => {
      const { result, failed } = await auditLiveResponse(change, pinned);
      assert.equal(failed, undefined);
      assert.equal(result.sco_lot_check_status, 'received');
      assert.deepEqual(result.sco_lot_check, { ...makeLotPayload('PART001'), ...change });
    });
  }
}

for (const [label, top, fromKeyboard, moveAway, expected, replyBottom, interrupted, clicks, initial] of [
  ['answer under the bar', 220, true, false, 20, 600],
  ['tall answer preserves the whole button', 220, true, false, 93, 960],
  ['manual scroll takes precedence', 720, true, false, null, 1200, true],
  ['pointer with no native focus', 680, false, false, 460, 960, false, 1, 'body'],
  ['pointer with previous field focused', 680, false, false, 460, 960, false, 1, 'lot-sku'],
  ['no native focus after manual wheel', 680, false, false, null, 960, true, 1, 'body'],
  ['focus left the original field', 680, false, true, null, 960, false, 1, 'lot-sku'],
  ['a new focus after a body click', 680, false, true, null, 960, false, 1, 'body'],
  ['pointer keeps the button still across a card update', 680, true, false, 460, 960, false, 1],
  ['manual scroll cancels pointer compensation', 680, true, false, null, 960, true, 1],
  ['pointer on keyboard-focused retry', 220, true, false, null, 620, false, 1],
  ['pointer does not reveal the answer', 220, false, false, null, 620],
  ['header hides the beginning', -2, true, false, -129],
  ['bottom bar covers the end', 452, true, false, 50],
  ['already visible', 220, true, false, null],
  ['pointer input', -2, false, false, null],
  ['focus moved during the read', -2, true, true, null],
]) {
  test('lot retry focus after a valid reply: ' + label, async () => {
    const next = makeDeferred(), scenario = makeScenario('50e1fd5c', 'PART001');
    const moves = [], input = new EventTarget();
    let calls = 0;
    const { byId, document } = createTriageHarness(async url => {
      if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios: [scenario] });
      if (url.startsWith('/api/triage/priority')) return jsonResponse(200, makeDeterministic(scenario.id));
      if (url.startsWith('/api/lot')) return ++calls === 1 ? jsonResponse(503, {}) : next.promise;
      throw new Error('Unexpected URL: ' + url);
    }, { globals: { addEventListener: input.addEventListener.bind(input), innerHeight: 720, scrollBy: opts => moves.push(opts.top) } });
    await flushMicrotasks();
    const retry = byId.get('btn-check-lot');
    document.querySelector('.topbar').getBoundingClientRect = () => ({ height:123, bottom:123 });
    document.querySelector('.rp-tabbar').getBoundingClientRect = () => ({ height:136, top:584 });
    retry.matches = selector => selector === ':focus-visible' && fromKeyboard;
    retry.getBoundingClientRect = () => ({ top:220, bottom:398, height:178 });
    const startFocus = initial === 'body' ? document.body : initial ? byId.get(initial) : retry;
    startFocus.focus();
    retry.dispatch('click', { detail: clicks ?? 0 });
    byId.get('lot-query-form').dispatch('submit');
    if (interrupted) input.dispatchEvent(new Event('wheel'));
    if (replyBottom) byId.get('lot-res-status').getBoundingClientRect = () => ({ bottom:replyBottom });
    if (moveAway) byId.get('btn-show-why').focus();
    retry.getBoundingClientRect = () => ({ top, bottom:top+178, height:178 });
    next.resolve(jsonResponse(200, makeLotPayload('PART001')));
    await flushMicrotasks();
    assert.equal(calls, 2);
    assert.deepEqual(moves, expected === null ? [] : [expected]);
    assert.equal(document.activeElement, moveAway ? byId.get('btn-show-why') : startFocus);
  });
}

test('retry at the strict expiry boundary preserves a prior change only as history', async () => {
  const scenario = makeScenario('50e1fd5c', 'PART001');
  const previous = { ...scenario.frozen_lot_check, quantity: 9 };
  const invalid = { ...scenario.frozen_lot_check, expires_on: previous.cutoff_exclusive };
  const waiting = makeDeferred();
  let calls = 0;
  const { byId, downloads } = createTriageHarness(async url => {
    if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios:[scenario] });
    if (url.startsWith('/api/triage/priority')) return jsonResponse(200, makeDeterministic(scenario.id));
    if (url.startsWith('/api/lot')) return ++calls === 1 ? jsonResponse(200, previous) : waiting.promise;
    throw new Error('Unexpected URL: ' + url);
  });
  await flushMicrotasks();
  const first = (await exported(byId, downloads)).receipt;
  assert.equal(first.sco_lot_snapshot_comparison.observation, 'current');
  byId.get('lot-query-form').dispatch('submit');
  byId.get('lot-query-form').dispatch('submit');
  for (const state of ['pending', 'failed']) {
    if (state === 'failed') {
      waiting.resolve(jsonResponse(200, invalid));
      await flushMicrotasks();
    }
    const { receipt } = await exported(byId, downloads);
    assert.equal(receipt.sco_lot_check_status, state);
    assert.equal(receipt.sco_lot_check, null);
    assert.equal(receipt.sco_lot_snapshot_comparison.observation, 'last_verified');
    assert.deepEqual(receipt.sco_lot_snapshot_comparison.observed_lot_check, previous);
    assert.equal(receipt.operator_guidance.release_allowed, false);
    assert.equal(receipt.operator_guidance.plan_action, 'rebuild_pick_plan');
    assert.match(byId.get('lot-freshness-banner').textContent, /last verified/i);
    assert.notEqual(byId.get('lot-res-qty').textContent, String(previous.quantity));
  }
  assert.equal(calls, 2);
});

async function savedStock(change = () => {}, overrideField = null) {
  const sc = makeScenario('50e1fd5c', 'PART001');
  const actual = makeLotPayload('PART001');
  const part = {
    sku: 'PART001', required: 2, eligible_after_allocation: 0,
    eligible_at_origin: 70, held_by_other_orders: 70, short_after_allocation: 2,
  };
  sc.certificate = {
    order_id: sc.id, ship_by: actual.ship_by, min_shelf_life_days: 21,
    expiry_cutoff_exclusive: actual.cutoff_exclusive, components: [part],
  };
  change({ sc, actual, part });
  const { byId } = createTriageHarness(async url => {
    if (url.startsWith('/api/scenarios')) return jsonResponse(200, { scenarios: [sc], snapshot: { as_of: '2026-12-11' } });
    if (url.startsWith('/api/triage/priority')) return jsonResponse(200, makeDeterministic(sc.id));
    if (url.startsWith('/api/lot')) {
      if (overrideField) {
        await Promise.resolve();
        byId.get(overrideField[0]).value = overrideField[1];
      }
      return jsonResponse(200, actual);
    }
    throw new Error('Unexpected URL: ' + url);
  });
  await flushMicrotasks();
  return { message: byId.get('lot-res-status').textContent, badge: byId.get('lot-status-badge').className,
    qty: byId.get('lot-res-qty').textContent, saved: byId.get('lot-res-pick-plan').textContent };
}

test('lot result separates physical stock from unallocated stock in the saved order', async () => {
  const answer = await savedStock();
  assert.equal(answer.qty, '10');
  assert.equal(answer.saved, '0');
  assert.match(answer.message, /^0 units free in the saved plan/);
  assert.match(answer.badge, /badge-warn/);
});

test('a rejected lot query states the exclusive date without suggesting a pick', async () => {
  const answer = await savedStock(({sc, actual}) => {
    Object.assign(actual, { status: 'no_eligible_lot', lot_id: null, expires_on: null, quantity: null });
    sc.frozen_lot_check = { ...actual };
    Object.assign(sc.certificate.components[0], { eligible_at_origin: 0, held_by_other_orders: 0 });
  });
  assert.match(answer.message, /after 2027-01-12/);
  assert.match(answer.badge, /badge-warn/);
});

for (const [reason, change] of Object.entries({
  'another lot': ({actual}) => { actual.lot_id = 'LOT-NEW'; },
  'changed quantity': ({actual}) => { actual.quantity++; },
  'changed expiration': ({actual}) => { actual.expires_on = '2027-02-02'; },
  'no capture': ({sc}) => { delete sc.frozen_lot_check; },
  'duplicate SKU': ({sc, part}) => { sc.certificate.components.push({...part}); },
  'wrong SKU': ({part}) => { part.sku = 'PART099'; },
  'another order': ({sc}) => { sc.certificate.order_id = 'order-B'; },
  'different ship date': ({sc}) => { sc.certificate.ship_by = '2026-12-21'; },
  'another cutoff': ({sc}) => { sc.certificate.expiry_cutoff_exclusive = '2027-01-13'; },
  'inclusive rule': ({sc}) => { sc.certificate.min_shelf_life_days = 20; },
  'positive units': ({part}) => { part.eligible_after_allocation = 1; },
  'boolean zero': ({part}) => { part.eligible_after_allocation = false; },
  'empty requirement': ({part}) => { part.required = 0; },
  'changed reserve': ({part}) => { part.held_by_other_orders = 60; },
  'shortfall mismatch': ({part}) => { part.short_after_allocation = 1; },
  'inconsistent physical quantity': ({part}) => { part.eligible_at_origin = part.held_by_other_orders = 9; },
})) {
  test('do not infer zero unallocated stock with ' + reason, async () => {
    const answer = await savedStock(change);
    assert.doesNotMatch(answer.message, /0 units free/);
  });
}

test('physical 12 instead of 10 does not confirm any unallocated units', async () => {
  const answer = await savedStock(({actual}) => {actual.quantity = 12;});
  assert.equal(answer.qty, '12');
  assert.match(answer.message, /Free stock unconfirmed/);
  assert.match(answer.badge, /badge-warn/);
});

for (const field of [['lot-sku', 'PART004'], ['lot-warehouse', 'OTHER'], ['lot-as-of', '2026-12-23']]) {
  test('a stale ' + field[0] + ' cannot present availability or validity for another query', async () => {
    const answer = await savedStock(({ sc, part }) => {
      sc.certificate.components.push({ ...part, sku: 'PART004' });
      Object.assign(part, { eligible_after_allocation: 1, held_by_other_orders: 69, short_after_allocation: 1 });
    }, field);
    assert.equal(answer.message, 'Unavailable');
    assert.match(answer.badge, /badge-err/);
    assert.equal(answer.saved, 'Unavailable');
    assert.equal(answer.qty, 'None');
  });
}
