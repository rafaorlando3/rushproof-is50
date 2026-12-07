'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT_PATH = path.join(__dirname, '..', 'operator', 'public-cases.js');
const HTML_PATH = path.join(__dirname, '..', 'operator', 'public-cases.html');
const STRINGS_PATH = path.join(__dirname, '..', 'operator', 'messages.js');
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

class MockElement {
  constructor(tagName, id = '', value = '') {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.hidden = false;
    this.value = value;
    this.textContent = '';
    this.children = [];
    this.attrs = new Map();
    this.listeners = new Map();
    this.parentNode = null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }

  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  hasAttribute(name) {
    return this.attrs.has(name);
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
}

function createHarness({ languageImpl, route = '', timers = {}, denyHistory = false } = {}) {
  const daySelect = new MockElement('select', 'public-case-day', 'all');
  const allOpt = new MockElement('option', '', 'all');
  allOpt.textContent = 'All days';
  daySelect.appendChild(allOpt);

  const condSelect = new MockElement('select', 'public-case-condition', 'eligible_arrival');
  for (const key of ['eligible_arrival', 'expiry_boundary', 'arrives_late']) {
    const opt = new MockElement('option', '', key);
    opt.textContent = key;
    condSelect.appendChild(opt);
  }

  const controls = new MockElement('section', 'public-case-controls');
  controls.hidden = true;
  const download = new MockElement('a', 'public-case-download');
  download.hidden = true;

  const byId = new Map([
    ['public-case-day', daySelect],
    ['public-case-condition', condSelect],
    ['public-case-controls', controls],
    ['public-case-status', new MockElement('p', 'public-case-status')],
    ['public-case-link-status', new MockElement('p', 'public-case-link-status')],
    ['public-case-retry', new MockElement('button', 'public-case-retry')],
    ['public-case-heading', new MockElement('h2', 'public-case-heading')],
    ['public-case-baskets', new MockElement('dd', 'public-case-baskets')],
    ['public-case-fefo', new MockElement('dd', 'public-case-fefo')],
    ['public-case-rushproof', new MockElement('dd', 'public-case-rushproof')],
    ['public-case-ceiling', new MockElement('dd', 'public-case-ceiling')],
    ['public-case-fefo-rate', new MockElement('dd', 'public-case-fefo-rate')],
    ['public-case-rushproof-rate', new MockElement('dd', 'public-case-rushproof-rate')],
    ['public-case-ceiling-rate', new MockElement('dd', 'public-case-ceiling-rate')],
    ['public-case-download', download],
    ['public-case-audit-instructions', new MockElement('p', 'public-case-audit-instructions')],
    ['public-case-audit-command', new MockElement('code', 'public-case-audit-command')],
  ]);

  const documentListeners = new Map();
  const document = {
    activeElement: null,
    documentElement: { lang: 'en' },
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new MockElement(tag),
    addEventListener: (name, listener) => documentListeners.set(name, listener),
    removeEventListener: (name) => documentListeners.delete(name),
  };
  for (const el of byId.values()) el.focus = () => { document.activeElement = el; };

  const location = new URL('https://example.test/public-cases.html' + route);
  const replacements = [];
  const history = {
    state: { marker: 'untouched' },
    replaceState(state, _title, url) {
      if (denyHistory) throw new DOMException('Address changes are unavailable', 'SecurityError');
      replacements.push({ state, url });
      location.href = new URL(url, location).href;
    },
  };
  const sandbox = { document, location, history, URLSearchParams, AbortController,
    setTimeout: timers.setTimeout ?? (() => 0), clearTimeout: timers.clearTimeout ?? (() => {}),
    HolidayRushLanguage: languageImpl };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SCRIPT_SOURCE, sandbox, { filename: 'public-cases.js' });
  return { byId, api: sandbox.PublicCases, location, replacements, document,
    setFetch(fetcher) { sandbox.fetch = fetcher; }, setPageLanguage(locale) {
    document.documentElement.lang = locale;
    languageImpl?.setLanguage?.(locale);
    documentListeners.get('holidayrush:languagechange')?.();
  } };
}

function validPayload() {
  return {
    schema_version: 1,
    kind: 'public_inputs_simulation',
    sample: { baskets: 120, days: 2, outlets: 2, excluded_days: 3 },
    excluded: [
      { id: 'excluded-01', date: '2026-11-30', outlet: 'OUTLET-A', baskets: 20 },
      { id: 'excluded-02', date: '2026-11-30', outlet: 'OUTLET-B', baskets: 25 },
      { id: 'excluded-03', date: '2026-11-30', outlet: 'OUTLET-C', baskets: 30 },
    ],
    cases: [
      {
        id: 'day-01',
        date: '2026-12-01',
        outlet: 'OUTLET-A',
        baskets: 70,
        results: {
          eligible_arrival: { fefo: 50, rushproof: 58, exact_ceiling: 58 },
          expiry_boundary: { fefo: 40, rushproof: 40, exact_ceiling: 40 },
          arrives_late: { fefo: 40, rushproof: 40, exact_ceiling: 40 },
        },
      },
      {
        id: 'day-02',
        date: '2026-12-02',
        outlet: 'OUTLET-B',
        baskets: 50,
        results: {
          eligible_arrival: { fefo: 35, rushproof: 42, exact_ceiling: 42 },
          expiry_boundary: { fefo: 30, rushproof: 30, exact_ceiling: 30 },
          arrives_late: { fefo: 30, rushproof: 30, exact_ceiling: 30 },
        },
      },
    ],
    totals: {
      eligible_arrival: { fefo: 85, rushproof: 100, exact_ceiling: 100 },
      expiry_boundary: { fefo: 70, rushproof: 70, exact_ceiling: 70 },
      arrives_late: { fefo: 70, rushproof: 70, exact_ceiling: 70 },
    },
    evidence_sha256: 'b'.repeat(64),
  };
}

test('source uses only textContent/createElement for the evidence', () => {
  assert.doesNotMatch(SCRIPT_SOURCE, /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/);
});

test('a comparison link restores the exact case and receipt condition, and changes replace the URL', async () => {
  const {byId,api,location,replacements} = createHarness({route:'?day=day-02&condition=arrives_late#public-case-main'});
  const response = {ok:true,json:async()=>validPayload()};
  assert.equal(await api.init(async () => response), true);
  assert.equal(byId.get('public-case-day').value, 'day-02');
  assert.equal(byId.get('public-case-condition').value, 'arrives_late');
  assert.equal(byId.get('public-case-baskets').textContent, '50');
  assert.equal(byId.get('public-case-rushproof').textContent, '30');
  byId.get('public-case-condition').value = 'eligible_arrival';
  byId.get('public-case-condition').dispatch('change');
  assert.equal(location.search, '?day=day-02');
  assert.equal(location.hash, '#public-case-main');
  assert.equal(replacements.length, 1);
  assert.equal(replacements[0].state.marker, 'untouched');
  assert.equal(byId.get('public-case-rushproof').textContent, '42');
  const reopened = createHarness({route:location.search});
  assert.equal(await reopened.api.init(async()=>response),true);
  assert.equal(reopened.byId.get('public-case-rushproof').textContent,'42');
});

test('an unknown or ambiguous comparison link reports a reset instead of showing partial filters', async () => {
  const fixtures = ['?day=unknown&condition=arrives_late','?day=day-01&day=day-02','?day=day-02&condition=unknown'];
  for (const route of fixtures) {
    const {byId,api,location} = createHarness({route});
    assert.equal(await api.init(async()=>({ok:true,json:async()=>validPayload()})),true);
    assert.equal(byId.get('public-case-link-status').hidden,false);
    assert.match(byId.get('public-case-link-status').textContent,/link is unavailable/);
    assert.equal(byId.get('public-case-baskets').textContent,'120');
    assert.equal(byId.get('public-case-rushproof').textContent,'100');
    assert.equal(location.search,'');
    byId.get('public-case-day').value='day-01';
    byId.get('public-case-day').dispatch('change');
    assert.equal(byId.get('public-case-link-status').hidden,true);
  }
});

test('validated comparisons remain available where the browser blocks address updates', async () => {
  const {byId,api,location} = createHarness({route:'?day=unknown', denyHistory:true});
  assert.equal(await api.init(async()=>({ok:true,json:async()=>validPayload()})),true);
  assert.equal(byId.get('public-case-controls').hidden,false);
  assert.equal(byId.get('public-case-link-status').hidden,false);
  assert.equal(byId.get('public-case-rushproof').textContent,'100');
  assert.equal(location.search,'?day=unknown');
  byId.get('public-case-day').value='day-02';
  byId.get('public-case-day').dispatch('change');
  assert.equal(byId.get('public-case-rushproof').textContent,'42');
  assert.equal(byId.get('public-case-download').hidden,false);
});

test('loads totals for initial hypothesis, switches condition and day, and sets JSON download link', async () => {
  const { byId, api } = createHarness();
  const ok = await api.init(async () => ({ ok: true, status: 200, json: async () => validPayload() }));
  assert.equal(ok, true);
  assert.equal(byId.get('public-case-controls').hidden, false);
  assert.equal(byId.get('public-case-download').hidden, false);
  assert.equal(byId.get('public-case-download').getAttribute('href'), '/api/public-cases');
  assert.equal(byId.get('public-case-download').getAttribute('download'), 'holiday-rush-public-cases-bbbbbbbbbbbb.json');

  // Initial totals for eligible_arrival
  assert.equal(byId.get('public-case-baskets').textContent, '120');
  assert.equal(byId.get('public-case-fefo').textContent, '85');
  assert.equal(byId.get('public-case-rushproof').textContent, '100');
  assert.equal(byId.get('public-case-ceiling').textContent, '100');
  assert.equal(byId.get('public-case-fefo-rate').textContent, '70.83%');
  assert.equal(byId.get('public-case-rushproof-rate').textContent, '83.33%');
  assert.doesNotMatch(byId.get('public-case-status').textContent, /%/);

  // Switch condition to expiry_boundary
  byId.get('public-case-condition').value = 'expiry_boundary';
  byId.get('public-case-condition').dispatch('change');
  assert.equal(byId.get('public-case-fefo').textContent, '70');
  assert.equal(byId.get('public-case-rushproof').textContent, '70');
  assert.equal(byId.get('public-case-ceiling').textContent, '70');

  // Switch day to day-02 while keeping expiry_boundary
  byId.get('public-case-day').value = 'day-02';
  byId.get('public-case-day').dispatch('change');
  assert.equal(byId.get('public-case-baskets').textContent, '50');
  assert.equal(byId.get('public-case-fefo').textContent, '30');
  assert.equal(byId.get('public-case-rushproof').textContent, '30');
  assert.equal(byId.get('public-case-ceiling').textContent, '30');

  // Switch condition back to eligible_arrival on day-02
  byId.get('public-case-condition').value = 'eligible_arrival';
  byId.get('public-case-condition').dispatch('change');
  assert.equal(byId.get('public-case-fefo').textContent, '35');
  assert.equal(byId.get('public-case-rushproof').textContent, '42');
  assert.equal(byId.get('public-case-ceiling').textContent, '42');
  assert.equal(byId.get('public-case-rushproof-rate').textContent, '84.00%');
});

test('retains day and condition selections across language switches via HolidayRushLanguage', async () => {
  const messages = {};
  vm.runInNewContext(fs.readFileSync(STRINGS_PATH, 'utf8'), messages);
  const catalog = messages.HolidayRushMessages;
  const bound = new Map();
  let langIndex = -1; // -1 = English, 0 = pt-BR

  function renderBound(el, { source, values }) {
    const tpl = langIndex >= 0 && catalog[source] ? catalog[source][langIndex] : source;
    el.textContent = tpl.replace(/\{([A-Za-z_]+)\}/g, (tok, k) =>
      Object.hasOwn(values, k) ? String(values[k]) : tok
    );
  }

  const languageImpl = {
    message(el, source, values = {}) {
      bound.set(el, { source, values });
      renderBound(el, { source, values });
    },
    switchLanguage(idx) {
      langIndex = idx;
      for (const [el, entry] of bound.entries()) renderBound(el, entry);
    },
  };

  const { byId, api } = createHarness({ languageImpl });
  await api.init(async () => ({ ok: true, status: 200, json: async () => validPayload() }));

  byId.get('public-case-day').value = 'day-01';
  byId.get('public-case-day').dispatch('change');
  byId.get('public-case-condition').value = 'arrives_late';
  byId.get('public-case-condition').dispatch('change');

  // Simulate language change to pt-BR
  languageImpl.switchLanguage(0);
  assert.equal(byId.get('public-case-day').value, 'day-01');
  assert.equal(byId.get('public-case-condition').value, 'arrives_late');
  assert.match(byId.get('public-case-status').textContent, /Apenas contagens de simulação/);

  for (const { source } of bound.values()) {
    assert.ok(Object.hasOwn(catalog, source), `Missing catalog key: ${source}`);
    assert.equal(catalog[source].length, 3);
  }
});

test('public evidence download explains its full scope and how to audit it in every language', async () => {
  const localization = {};
  vm.runInNewContext(fs.readFileSync(STRINGS_PATH, 'utf8'), localization);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'operator', 'language.js'), 'utf8'), localization);
  const { byId, api, setPageLanguage } = createHarness({ languageImpl: localization.HolidayRushLanguage });
  await api.init(async () => ({ ok: true, json: async () => validPayload() }));
  const download = byId.get('public-case-download');
  const instructions = byId.get('public-case-audit-instructions');
  const command = byId.get('public-case-audit-command');
  const selectedDay = byId.get('public-case-day');
  const condition = byId.get('public-case-condition');
  selectedDay.value = 'day-02';
  selectedDay.dispatch('change');
  condition.value = 'arrives_late';
  condition.dispatch('change');

  for (const [locale, wording] of [
    ['en', /all tested days and receipt conditions.*source folder.*counts and evidence digest/],
    ['pt-BR', /todos os dias testados e todas as condições de recebimento.*pasta do código-fonte.*contagens e o hash/],
    ['es', /todos los días evaluados y todas las condiciones de recepción.*carpeta del código fuente.*recuentos y la huella/],
    ['zh-Hans', /所有测试日期和收货条件.*源代码文件夹.*核对计数和证据摘要/],
  ]) {
    setPageLanguage(locale);
    assert.match(instructions.textContent, wording, locale);
    assert.equal(command.textContent, 'python3 -m rushproof.public_case_audit ' + download.getAttribute('download'));
    assert.equal(download.getAttribute('href'), '/api/public-cases');
    assert.equal(selectedDay.value, 'day-02');
    assert.equal(condition.value, 'arrives_late');
  }
  assert.match(fs.readFileSync(HTML_PATH, 'utf8'),
    /id="public-case-download"[^>]+aria-describedby="public-case-audit-instructions"/);

  await api.init(async () => ({ ok: false, status: 409 }));
  assert.equal(download.hidden, true);
  assert.equal(command.textContent, '');
});

test('shows unavailable status and keeps controls hidden on HTTP errors or count mismatches', async () => {
  const badPayloads = [
    { ...validPayload(), schema_version: 2 },
    { ...validPayload(), kind: 'real_ops' },
    { ...validPayload(), sample: { baskets: 999, days: 2, outlets: 2, excluded_days: 3 } },
    {
      ...validPayload(),
      totals: {
        ...validPayload().totals,
        eligible_arrival: { fefo: 85, rushproof: 101, exact_ceiling: 100 }, // rushproof > ceiling
      },
    },
    {
      ...validPayload(),
      totals: {
        ...validPayload().totals,
        eligible_arrival: { fefo: 86, rushproof: 100, exact_ceiling: 100 }, // sum mismatch
      },
    },
  ];

  for (const bad of badPayloads) {
    const { byId, api } = createHarness();
    const ok = await api.init(async () => ({ ok: true, status: 200, json: async () => bad }));
    assert.equal(ok, false);
    assert.equal(byId.get('public-case-controls').hidden, true);
    assert.equal(byId.get('public-case-download').hidden, true);
    assert.match(byId.get('public-case-status').textContent, /unavailable/i);
  }

  const { byId, api } = createHarness();
  const ok404 = await api.init(async () => ({ ok: false, status: 404, json: async () => ({}) }));
  assert.equal(ok404, false);
  assert.equal(byId.get('public-case-controls').hidden, true);
  assert.match(byId.get('public-case-status').textContent, /unavailable/i);
});

test('reconciles all included and excluded store-days and both ineligible receipt controls', () => {
  const { api } = createHarness();
  const sameDateDifferentStores = validPayload();
  sameDateDifferentStores.cases[1].date = sameDateDifferentStores.cases[0].date;
  assert.ok(api.validatePayload(sameDateDifferentStores));

  const duplicateStoreDay = validPayload();
  Object.assign(duplicateStoreDay.cases[1], { date: '2026-12-01', outlet: 'OUTLET-A' });
  duplicateStoreDay.sample.outlets = 1;
  assert.equal(api.validatePayload(duplicateStoreDay), null);

  const includedAndExcluded = validPayload();
  includedAndExcluded.excluded[0].date = includedAndExcluded.cases[0].date;
  assert.equal(api.validatePayload(includedAndExcluded), null);

  const repeatedIdAcrossGroups = validPayload();
  repeatedIdAcrossGroups.excluded[0].id = repeatedIdAcrossGroups.cases[0].id;
  assert.equal(api.validatePayload(repeatedIdAcrossGroups), null);

  const hiddenExclusion = validPayload();
  hiddenExclusion.excluded.pop();
  assert.equal(api.validatePayload(hiddenExclusion), null);

  const contradictoryReceipts = validPayload();
  contradictoryReceipts.cases[0].results.arrives_late.fefo -= 1;
  contradictoryReceipts.totals.arrives_late.fefo -= 1;
  assert.equal(api.validatePayload(contradictoryReceipts), null, 'coherent aggregate cannot cover inconsistent controls');
});

test('a failed reload clears old results and language switches cannot resurrect them', async () => {
  const { byId, api, setPageLanguage } = createHarness();
  assert.equal(await api.init(async () => ({ ok: true, json: async () => validPayload() })), true);
  assert.equal(await api.init(async () => ({ ok: false, status: 409 })), false);
  setPageLanguage('pt-BR');
  byId.get('public-case-condition').dispatch('change');
  assert.match(byId.get('public-case-status').textContent, /unavailable/i);
  assert.equal(byId.get('public-case-rushproof').textContent, '');
  assert.equal(byId.get('public-case-audit-instructions').textContent, '');
  assert.equal(byId.get('public-case-download').hidden, true);
});

test('a slow response cannot replace the state from a newer request', async () => {
  const { byId, api } = createHarness();
  assert.equal(await api.init(async () => ({ ok: true, json: async () => validPayload() })), true);
  let release;
  const delayedBody = new Promise(resolve => { release = resolve; });
  const older = api.init(async () => ({ ok: true, json: () => delayedBody }));
  assert.match(byId.get('public-case-status').textContent, /Loading public cases/);
  await Promise.resolve();
  assert.equal(await api.init(async () => ({ ok: false, status: 409 })), false);
  release(validPayload());
  assert.equal(await older, false);
  assert.equal(byId.get('public-case-download').hidden, true);
  assert.match(byId.get('public-case-status').textContent, /unavailable/i);
});

test('timeout leaves the comparison link intact and retry restores the verified comparison and keyboard focus', async () => {
  let abort;
  const { api,byId,location,document,setFetch } = createHarness({
    route:'?day=day-02&condition=expiry_boundary',
    timers:{setTimeout(callback,ms) { assert.equal(ms,10000); abort=callback; return 1; }},
  });
  let calls=0;
  setFetch((_path,{signal}) => {
    calls+=1;
    if (calls===1) {
      return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    }
    return Promise.resolve({ok:true,json:async()=>validPayload()});
  });
  const loading=api.init();
  abort();
  assert.equal(await loading,false);
  const retry=byId.get('public-case-retry');
  assert.equal(retry.hidden,false);
  assert.equal(byId.get('public-case-download').hidden,true);
  assert.equal(location.search,'?day=day-02&condition=expiry_boundary');
  retry.focus();
  retry.dispatch('click');
  retry.dispatch('click');
  assert.equal(document.activeElement,byId.get('public-case-status'));
  await new Promise(setImmediate);
  assert.equal(calls,2);
  assert.equal(retry.hidden,true);
  assert.equal(document.activeElement,byId.get('public-case-heading'));
  assert.equal(byId.get('public-case-rushproof').textContent,'30');
  assert.equal(byId.get('public-case-download').getAttribute('href'),'/api/public-cases');
});
