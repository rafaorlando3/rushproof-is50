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
  appendChild(child) {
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
  focus() {}
  scrollIntoView() {}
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

function createTriageHarness(fetchHandler) {
  const byId = new Map();
  const getOrCreate = (id) => {
    if (!byId.has(id)) byId.set(id, new FakeElement('div', id));
    return byId.get(id);
  };

  const docListeners = new Map();
  const winListeners = new Map();

  const document = {
    body: new FakeElement('body'),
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

  const sandbox = {
    console,
    document,
    window: windowObj,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => {},
    fetch: fetchHandler,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(TRIAGE_JS, sandbox, { filename: 'operator/triage.js' });
  return { byId, windowObj, document };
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
