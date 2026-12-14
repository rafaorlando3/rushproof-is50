'use strict';
// IS50-CAMINHO-1234 (Claude). The separate +1 PART001 example appears inside triage step 2 only on demand:
// the pinned proof is requested only after the shipment check for the held basket is ready and the receiving
// plan from the entry request is valid. It stays collapsed, never takes focus, and hides again on Back,
// failure, basket change or a late answer. Real triage-guide.js and receiving-horizon.js share one synthetic
// DOM. No dependencies, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const GUIDE = fs.readFileSync(path.join(ROOT, 'operator', 'triage-guide.js'), 'utf8');
const HORIZON_JS = fs.readFileSync(process.env.IS50_RECEIVING_JS || path.join(ROOT, 'operator', 'receiving-horizon.js'), 'utf8');
const PROOF = fs.readFileSync(path.join(ROOT, 'operator', 'pick-lock.json'), 'utf8');
const PLAN = fs.readFileSync(path.join(ROOT, 'operator', 'receiving-horizon.json'), 'utf8');
const TRIAGE_HTML = fs.readFileSync(path.join(ROOT, 'operator', 'triage.html'), 'utf8');
const ORDER = '50e1fd5c-cc22-4c90-be89-cb95d2ae6820';
const SECOND = 'f810d4e2-7d40-4753-844d-f5a819a92c86';
const PLAN_URL = '/api/receiving-horizon';
const PICK_URL = '/api/pick-lock';
const quiet = () => new Promise((done) => setTimeout(done, 40));

function coverage(order = ORDER, extra = {}) {
  const shipment = {
    shipment_id: 'shipment', purchase_order_id: 'po', supplier_id: 'supplier',
    supplier_name: 'Supplier', eta: '2026-12-11', quantity: 117, shelf_life_verified: false,
  };
  return {
    case: { order_id: order, ship_by: '2026-12-22', expiry_cutoff_exclusive: '2027-01-12', required_units: 1, release_allowed: false },
    shipments: [shipment], simulation_available: true, simulation_lead: { ...shipment }, ...extra,
  };
}

const ok = (text) => ({ ok: true, status: 200, json: async () => JSON.parse(text) });
const failed = (status) => ({ ok: false, status, json: async () => ({}) });
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function mount({ load, pickInside = true, guidedStep = true } = {}) {
  const ids = new Map();
  const observers = [];
  const requests = [];
  const openWrites = [];
  let focused = null;

  function notify(target, name) {
    for (const o of observers) {
      if (o.target === target && o.options.attributeFilter?.includes(name)) {
        queueMicrotask(() => o.callback([{ type: 'attributes', target, attributeName: name }]));
      }
    }
  }

  class El {
    constructor(tag, id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.attrs = new Map();
      this.children = [];
      this.parent = null;
      this.events = new Map();
      this.textContent = '';
      this.title = '';
      this._hidden = false;
      this._open = false;
      if (id) ids.set(id, this);
    }
    get hidden() { return this._hidden; }
    set hidden(value) {
      const was = this._hidden;
      this._hidden = Boolean(value);
      if (this._hidden || was) notify(this, 'hidden');
    }
    get open() { return this._open; }
    set open(value) { this._open = Boolean(value); openWrites.push([this.id, this._open]); }
    get href() { return this.getAttribute('href'); }
    set href(value) { this.setAttribute('href', value); }
    setAttribute(name, value) { this.attrs.set(name, String(value)); notify(this, name); }
    removeAttribute(name) { if (this.attrs.delete(name)) notify(this, name); }
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
    hasAttribute(name) { return this.attrs.has(name); }
    appendChild(child) { if (typeof child === 'object') child.parent = this; this.children.push(child); return child; }
    append(...items) {
      for (const item of items) {
        if (typeof item === 'string') { const t = new El('text'); t.textContent = item; this.appendChild(t); } else this.appendChild(item);
      }
    }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    addEventListener(name, fn) { this.events.set(name, fn); }
    removeEventListener(name) { this.events.delete(name); }
    click(detail = 0) { this.events.get('click')?.({ button: 0, detail, preventDefault() {} }); }
    focus() { focused = this; }
    closest(selectors) {
      const wanted = selectors.split(',').map((s) => s.trim().replace(/^#/, ''));
      for (let node = this; node; node = node.parent) if (wanted.includes(node.id)) return node;
      return null;
    }
    getBoundingClientRect() { return { top: 0 }; }
    text() { return this.children.length ? this.children.map((c) => c.text()).join(' ') : this.textContent; }
  }

  const main = new El('main', 'triage-main');
  for (const id of ['supplier-case-link', 'decision-heading', 'btn-show-why', 'scenario-buttons', 'receiving-horizon-link']) main.appendChild(new El('div', id));
  ids.get('receiving-horizon-link').hidden = true;
  if (guidedStep) {
    const step = main.appendChild(new El('section', 'guided-receiving'));
    step.hidden = true;
    for (const id of ['guided-receiving-heading', 'guided-receiving-status', 'guided-receiving-dates', 'guided-to-simulation',
      'guided-retry-receiving', 'guided-back-to-basket', 'guided-receiving-tools', 'guided-supplier-details',
      'guided-matched-shipment', 'guided-shortage-quantity', 'guided-basket-deadline', 'guided-expiry-cutoff',
      'guided-lead-supplier', 'guided-lead-shipment', 'guided-lead-purchase']) step.appendChild(new El('div', id));
  }
  // The subtree Neon adds before #guided-receiving-tools, with the same IDs as recovery.html.
  const pick = new El('details', 'pick-lock');
  pick.hidden = true;
  (pickInside && guidedStep ? ids.get('guided-receiving') : main).appendChild(pick);
  pick.appendChild(new El('summary', 'pick-lock-toggle'));
  const body = pick.appendChild(new El('div', 'pick-lock-body'));
  for (const id of ['pick-lock-note', 'pick-lock-compare', 'pick-lock-rules', 'pick-lock-caveat', 'pick-lock-download']) body.appendChild(new El('div', id));
  ids.get('supplier-case-link').href = '/suppliers.html?order_id=' + ORDER;

  const location = new URL('http://127.0.0.1/?case=' + ORDER + '#triage-main');
  const entries = [{ href: location.origin + '/', state: null }, { href: location.href, state: null }];
  let index = 1;
  const windowEvents = new Map();
  const documentEvents = new Map();
  const move = (offset) => {
    const entry = entries[index + offset];
    if (!entry) return;
    index += offset;
    location.href = entry.href;
    windowEvents.get('popstate')?.({ state: entry.state });
  };
  const history = {
    get state() { return entries[index].state; },
    pushState(state, _t, href) { location.href = new URL(href, location.href).href; entries.splice(++index, entries.length, { href: location.href, state }); },
    replaceState(state, _t, href) { location.href = new URL(href, location.href).href; entries[index] = { href: location.href, state }; },
    back: () => move(-1),
    forward: () => move(1),
  };

  const context = {
    document: {
      getElementById: (id) => ids.get(id) || null,
      createElement: (tag) => new El(tag),
      createElementNS: (_ns, tag) => new El(tag),
      addEventListener: (name, fn) => documentEvents.set(name, fn),
      get activeElement() { return focused; },
    },
    window: { location, history, addEventListener: (name, fn) => windowEvents.set(name, fn) },
    location,
    history,
    HolidayRushLanguage: {
      message(node, source, values = {}) { node.textContent = source.replace(/\{(\w+)\}/g, (t, k) => (k in values ? String(values[k]) : t)); },
      text: (source) => source,
      getLanguage: () => 'en',
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.entries = []; }
      observe(target, options) { const e = { target, options, callback: this.callback }; this.entries.push(e); observers.push(e); }
      disconnect() { for (const e of this.entries) observers.splice(observers.indexOf(e), 1); this.entries = []; }
    },
    async fetch(url, options = {}) {
      requests.push(String(url));
      return load(String(url), options);
    },
    AbortController, URL, URLSearchParams, Intl, TextEncoder,
    crypto: require('node:crypto').webcrypto,
    setTimeout: () => 1,
    clearTimeout() {},
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(GUIDE, context, { filename: 'triage-guide.js' });
  vm.runInContext(HORIZON_JS, context, { filename: 'receiving-horizon.js' });

  const pickRequests = () => requests.filter((u) => u === PICK_URL).length;
  const shown = () => !pick.hidden && ids.get('pick-lock-compare').children.length > 0;
  const toStep = async (order = ORDER) => {
    if (order !== ORDER) {
      ids.get('supplier-case-link').href = '/suppliers.html?order_id=' + order;
      await quiet(); // The guide reacts to the rewritten basket link before the next click.
    }
    ids.get('supplier-case-link').click();
  };
  return { ids, pick, requests, pickRequests, shown, toStep, history, location, openWrites,
    focused: () => focused?.id, languageChange: () => documentEvents.get('holidayrush:languagechange')(),
    scriptOpened: () => openWrites.some(([id, value]) => id === 'pick-lock' && value) };
}

// Default server: plan and proof answer at once, coverage is ready for the requested basket.
function server(overrides = {}) {
  return (url) => {
    if (url === PLAN_URL) return overrides.plan ? overrides.plan() : ok(PLAN);
    if (url === PICK_URL) return overrides.pick ? overrides.pick() : ok(PROOF);
    if (url.startsWith('/api/supplier-coverage?')) {
      const order = new URLSearchParams(url.split('?')[1]).get('order_id');
      return overrides.coverage ? overrides.coverage(order) : ok(JSON.stringify(coverage(order)));
    }
    throw new Error('unexpected request ' + url);
  };
}

async function until(predicate, label) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.fail('timed out waiting for ' + label);
}

test('entry and step 1 never request the extra proof and keep the example hidden', async () => {
  const page = mount({ load: server() });
  await quiet();
  assert.deepEqual(page.requests, [PLAN_URL]);
  assert.equal(page.ids.get('receiving-horizon-link').hidden, false);
  assert.equal(page.pick.hidden, true);
});

test('step 2 ready shows the example collapsed, keeps focus and the main action, and opens only by the user', async () => {
  const page = mount({ load: server() });
  await page.toStep();
  await until(page.shown, 'example shown');
  assert.equal(page.pickRequests(), 1);
  assert.equal(page.pick.open, false);
  assert.equal(page.scriptOpened(), false);
  assert.equal(page.focused(), 'guided-receiving-heading');
  const next = page.ids.get('guided-to-simulation');
  assert.equal(next.hidden, false);
  assert.equal(next.href, '/recovery.html?order_id=' + ORDER + '&from=receiving#guided-recovery');
  assert.match(page.ids.get('pick-lock-compare').text(), /389/);

  page.pick.open = true; // The user expands the summary.
  page.languageChange(); // Coverage re-renders with the same basket: no reload, no collapse.
  await quiet();
  assert.equal(page.pick.open, true);
  assert.equal(page.pickRequests(), 1);
  assert.equal(page.shown(), true);

  page.ids.get('guided-back-to-basket').click();
  await quiet();
  assert.equal(page.pick.hidden, true);
  assert.equal(page.pick.open, false);
  assert.equal(page.location.hash, '#triage-main');
});

test('coverage ready before the entry plan arrives waits for the plan, then shows once', async () => {
  const plan = deferred();
  const page = mount({ load: server({ plan: () => plan.promise }) });
  await page.toStep();
  await quiet();
  assert.equal(page.ids.get('guided-receiving').getAttribute('data-coverage'), 'ready');
  assert.equal(page.pickRequests(), 0);
  plan.resolve(ok(PLAN));
  await until(page.shown, 'example shown after plan');
  assert.equal(page.pickRequests(), 1);
  assert.equal(page.requests.filter((u) => u === PLAN_URL).length, 1);
});

test('Back while the plan or the proof is pending drops the late answer', async () => {
  const plan = deferred();
  const first = mount({ load: server({ plan: () => plan.promise }) });
  await first.toStep();
  await quiet();
  first.ids.get('guided-back-to-basket').click();
  plan.resolve(ok(PLAN));
  await quiet();
  assert.equal(first.pickRequests(), 0);
  assert.equal(first.pick.hidden, true);

  const proof = deferred();
  const second = mount({ load: server({ pick: () => proof.promise }) });
  await second.toStep();
  await until(() => second.pickRequests() === 1, 'proof requested');
  second.history.back();
  proof.resolve(ok(PROOF));
  await quiet();
  assert.equal(second.pick.hidden, true);
  assert.equal(second.pick.open, false);
  assert.equal(second.ids.get('pick-lock-compare').children.length, 0);
});

test('a basket change drops the earlier proof and shows the example once for the new basket', async () => {
  const proofs = [];
  const page = mount({ load: server({ pick: () => { const d = deferred(); proofs.push(d); return d.promise; } }) });
  await page.toStep();
  await until(() => proofs.length === 1, 'first proof requested');
  await page.toStep(SECOND); // Scenario change rewrites the basket link and the guide closes and reopens.
  await until(() => proofs.length === 2, 'second proof requested');
  proofs[0].resolve(ok(PROOF));
  await quiet();
  assert.equal(page.pick.hidden, true, 'the first answer does not show');
  proofs[1].resolve(ok(PROOF));
  await until(page.shown, 'second basket shows the example');
  assert.match(page.ids.get('guided-to-simulation').href, new RegExp(SECOND));
});

test('failures keep it hidden: coverage failure, no lead, plan failure, proof failure or tampered proof', async () => {
  const cases = {
    'coverage 500': server({ coverage: () => failed(500) }),
    'no lead': server({ coverage: (order) => ok(JSON.stringify(coverage(order, { simulation_available: false }))) }),
    'plan 409': server({ plan: () => failed(409) }),
  };
  for (const [name, load] of Object.entries(cases)) {
    const page = mount({ load });
    await page.toStep();
    await quiet();
    assert.equal(page.pickRequests(), 0, name);
    assert.equal(page.pick.hidden, true, name);
  }
  const swapped = JSON.parse(PROOF);
  for (const p of Object.values(swapped.results)) [p.one_swap.donor_id, p.target_id] = [p.target_id, p.one_swap.donor_id];
  for (const [name, answer] of [['proof 500', () => failed(500)], ['tampered proof', () => ok(JSON.stringify(swapped))]]) {
    const page = mount({ load: server({ pick: answer }) });
    await page.toStep();
    await until(() => page.pickRequests() === 1, name + ' requested');
    await quiet();
    assert.equal(page.pick.hidden, true, name);
    assert.equal(page.ids.get('pick-lock-compare').children.length, 0, name);
  }
});

test('a 200 plan that fails validation hides the menu link and never requests the proof', async () => {
  const bad = { ...JSON.parse(PLAN), dispatch_guarantee: true };
  const page = mount({ load: server({ plan: () => ok(JSON.stringify(bad)) }) });
  await page.toStep();
  await quiet();
  assert.equal(page.ids.get('receiving-horizon-link').hidden, true);
  assert.equal(page.pickRequests(), 0);
  assert.equal(page.pick.hidden, true);
});

test('only data-coverage=ready counts, and a basket swap in one mutation batch collapses and reloads', async () => {
  const page = mount({ load: server() });
  await page.toStep();
  await until(page.shown, 'example shown');
  const step = page.ids.get('guided-receiving');
  const next = page.ids.get('guided-to-simulation');
  step.setAttribute('data-coverage', 'no-lead'); // The action is still visible, the state is not ready.
  await quiet();
  assert.equal(page.pick.hidden, true);
  step.setAttribute('data-coverage', 'ready');
  await until(page.shown, 'example back');
  assert.equal(page.pickRequests(), 2);

  page.pick.open = true;
  step.removeAttribute('data-coverage'); // Same task: another basket becomes ready before observers run.
  next.href = '/recovery.html?order_id=' + SECOND + '&from=receiving#guided-recovery';
  step.setAttribute('data-coverage', 'ready');
  await quiet();
  await until(page.shown, 'reloaded for the new basket');
  assert.equal(page.pickRequests(), 3);
  assert.equal(page.pick.open, false);
});

test('a pick-lock block outside step 2 is never filled by the guided step', async () => {
  const page = mount({ load: server(), pickInside: false });
  await page.toStep();
  await quiet();
  assert.equal(page.pickRequests(), 0);
  assert.equal(page.pick.hidden, true);
});

test('triage.html places the block inside step 2 after the actions and before the tools', () => {
  const at = TRIAGE_HTML.indexOf('<details id="pick-lock"');
  assert.notEqual(at, -1, 'step 2 needs the optional comparison');
  const step = TRIAGE_HTML.indexOf('id="guided-receiving"');
  const actions = TRIAGE_HTML.indexOf('class="guided-receiving-actions"');
  const tools = TRIAGE_HTML.indexOf('id="guided-receiving-tools"');
  assert.ok(step >= 0 && step < actions && actions < at && at < tools, 'order: step, actions, pick-lock, tools');
  const block = TRIAGE_HTML.slice(at, tools);
  assert.match(block, /<details id="pick-lock"[^>]*\shidden/);
  assert.doesNotMatch(block, /<details id="pick-lock"[^>]*\sopen/);
  for (const id of ['pick-lock-toggle', 'pick-lock-note', 'pick-lock-compare', 'pick-lock-rules', 'pick-lock-caveat', 'pick-lock-download']) {
    assert.match(block, new RegExp('id="' + id + '"'), id);
  }
  assert.match(block, /<summary id="pick-lock-toggle"[^>]*>[^<]*PART001/);
});
