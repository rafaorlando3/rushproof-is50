'use strict';
// IS50-ACAO-1249 (Claude). Contract for step 2 priority, written before the implementation.
// The deterministic verdict and the step 2 actions come right after the hold warning. The summary,
// the chart and the separate PART001 example follow on demand. Nothing is hidden or removed to save height,
// and nothing is reordered by CSS. Markup comes from operator/triage.html, the behaviour from the real
// triage-guide.js running on that same markup. No dependencies, no network.
// IS50_OPERATOR_DIR may point to a candidate copy of operator/ (default: ../operator).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const OPERATOR = process.env.IS50_OPERATOR_DIR || path.join(__dirname, '..', 'operator');
const read = (name) => fs.readFileSync(path.join(OPERATOR, name), 'utf8');
const HTML = read('triage.html');
const GUIDE = read('triage-guide.js');
const CSS = ['styles.css', 'brief.css', 'triage.css', 'shell.css'].map((name) => [name, read(name)]);
const ORDER = '50e1fd5c-cc22-4c90-be89-cb95d2ae6820';

const MESSAGES = (() => {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(read('messages.js'), sandbox);
  return sandbox.HolidayRushMessages;
})();

// ---------- Minimal HTML tree (enough for this markup) ----------
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function parse(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let node = root;
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    if (m[4] !== undefined) { node.children.push({ text: m[4], parent: node }); continue; }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      let up = node;
      while (up && up.tag !== tag) up = up.parent;
      if (up) node = up.parent;
      continue;
    }
    const attrs = {};
    const ar = /([^\s=/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;
    let a;
    while ((a = ar.exec(m[3]))) attrs[a[1].toLowerCase()] = a[2] === undefined ? '' : a[2].replace(/^["']|["']$/g, '');
    const el = { tag, attrs, children: [], parent: node };
    node.children.push(el);
    if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) node = el;
  }
  return root;
}

const isEl = (n) => n && n.tag !== undefined;
function walk(node, out = []) {
  for (const c of node.children || []) if (isEl(c)) { out.push(c); walk(c, out); }
  return out;
}
const textOf = (n) => (n.text !== undefined ? n.text : (n.children || []).map(textOf).join('')).replace(/\s+/g, ' ');
const classes = (n) => (n.attrs.class || '').split(/\s+/).filter(Boolean);
const ancestors = (n) => { const out = []; for (let p = n.parent; p && p.tag !== '#root'; p = p.parent) out.push(p); return out; };

const DOC = parse(HTML);
const ALL = walk(DOC);
const STEP = ALL.find((n) => n.attrs.id === 'guided-receiving');
const IN_STEP = STEP ? walk(STEP) : [];
const byId = (id) => IN_STEP.find((n) => n.attrs.id === id);
const byClass = (cls) => IN_STEP.filter((n) => classes(n).includes(cls));
const pos = (n) => ALL.indexOf(n);
const insideDetails = (n, stop = STEP) => ancestors(n).some((p) => p.tag === 'details' && p !== stop);

const ORDER_CHAIN = [
  ['guided-receiving-heading', () => byId('guided-receiving-heading')],
  ['guided-receiving-hold', () => byId('guided-receiving-hold')],
  ['.receiving-verdict', () => byClass('receiving-verdict')[0]],
  ['.guided-receiving-actions', () => byClass('guided-receiving-actions')[0]],
  ['rp-brief-receiving', () => byId('rp-brief-receiving')],
  ['pick-lock', () => byId('pick-lock')],
  ['guided-receiving-tools', () => byId('guided-receiving-tools')],
];

// Everything a reader must still reach without opening anything.
const ALWAYS_REACHABLE = ['guided-receiving-heading', 'guided-receiving-hold', 'guided-receiving-status', 'guided-receiving-dates',
  'guided-to-simulation', 'guided-retry-receiving', 'guided-back-to-basket', 'rp-brief-receiving', 'rp-brief-receiving-play',
  'rp-brief-receiving-audio-note', 'rp-brief-receiving-audio'];
const FACT_IDS = ['guided-shortage-quantity', 'guided-basket-deadline', 'guided-expiry-cutoff', 'guided-lead-supplier',
  'guided-lead-shipment', 'guided-lead-purchase', 'guided-supplier-details', 'pick-lock-scope'];

test('step 2 exists once and every ID inside it is unique on the page', () => {
  assert.ok(STEP, '#guided-receiving');
  assert.equal(ALL.filter((n) => n.attrs.id === 'guided-receiving').length, 1);
  const counts = new Map();
  for (const n of ALL) if (n.attrs.id) counts.set(n.attrs.id, (counts.get(n.attrs.id) || 0) + 1);
  const dupes = IN_STEP.map((n) => n.attrs.id).filter((id) => id && counts.get(id) !== 1);
  assert.deepEqual([...new Set(dupes)], []);
  assert.equal(byClass('receiving-verdict').length, 1);
  assert.equal(byClass('guided-receiving-actions').length, 1);
  assert.equal(IN_STEP.filter((n) => n.attrs['data-triage-summary'] === 'receiving').length, 1, 'one analysis trigger');
});

test('DOM order: hold > verdict > actions > summary > PART001 example > shipment tools', () => {
  const found = ORDER_CHAIN.map(([name, get]) => [name, get()]);
  for (const [name, n] of found) assert.ok(n, name + ' present');
  for (let i = 1; i < found.length; i += 1) {
    assert.ok(pos(found[i - 1][1]) < pos(found[i][1]), found[i - 1][0] + ' before ' + found[i][0]);
  }
  const verdict = byClass('receiving-verdict')[0];
  for (const id of ['guided-receiving-status', 'guided-receiving-dates']) {
    assert.ok(ancestors(byId(id)).includes(verdict), id + ' stays in the verdict');
  }
  const actions = byClass('guided-receiving-actions')[0];
  for (const id of ['guided-to-simulation', 'guided-retry-receiving', 'guided-back-to-basket']) {
    assert.ok(ancestors(byId(id)).includes(actions), id + ' stays in the actions');
  }
});

test('keyboard: after the title, the first focusable control is "Next: test the receipt"', () => {
  const heading = byId('guided-receiving-heading');
  const next = byId('guided-to-simulation');
  const focusable = (n) => n.tag === 'button' || n.tag === 'summary' || n.tag === 'select' || n.tag === 'textarea'
    || (n.tag === 'a' && (n.attrs.href !== undefined || n === next)) || (n.tag === 'input' && n.attrs.type !== 'hidden')
    || (n.attrs.tabindex !== undefined && Number(n.attrs.tabindex) >= 0) || (n.tag === 'audio' && 'controls' in n.attrs);
  const between = IN_STEP.filter((n) => pos(n) > pos(heading) && pos(n) < pos(next) && focusable(n));
  assert.deepEqual(between.map((n) => n.attrs.id || n.tag + '.' + classes(n).join('.')), []);
  assert.equal(heading.attrs.tabindex, '-1', 'title takes programmatic focus only');
});

test('facts, warnings, audio and analysis stay in the markup and outside any closed disclosure', () => {
  for (const id of ALWAYS_REACHABLE) {
    const n = byId(id);
    assert.ok(n, id + ' present');
    assert.equal(insideDetails(n), false, id + ' is not inside a details');
  }
  assert.equal('hidden' in byId('guided-receiving-hold').attrs, false, 'hold warning is never hidden by markup');
  const status = byId('guided-receiving-status');
  assert.equal(status.attrs.role, 'status');
  assert.equal(status.attrs['aria-live'], 'polite');
  for (const id of FACT_IDS) assert.ok(byId(id), id + ' present');
  const brief = byId('rp-brief-receiving');
  for (const id of ['rp-brief-receiving-play', 'rp-brief-receiving-audio-note', 'rp-brief-receiving-audio']) {
    assert.ok(ancestors(byId(id)).includes(brief), id + ' stays in the summary');
  }
  const analysis = IN_STEP.find((n) => n.attrs['data-triage-summary'] === 'receiving');
  assert.ok(analysis && analysis.tag === 'button' && ancestors(analysis).includes(brief), 'analysis button in the summary');
  assert.equal(insideDetails(analysis), false);
  assert.match(textOf(byId('rp-brief-receiving-play-label')), /\S/, 'audio button keeps its label');
  assert.ok(ancestors(byId('pick-lock-scope')).includes(byId('pick-lock')), 'PART001 scope note stays in its example');
});

test('only the chart moves into a new collapsed details with a translated summary, after the actions', () => {
  const figures = IN_STEP.filter((n) => n.attrs.id === 'guided-timeline');
  assert.equal(figures.length, 1);
  const figure = figures[0];
  assert.equal(figure.tag, 'figure');
  const box = figure.parent;
  assert.equal(box.tag, 'details', 'the chart sits directly in a details');
  assert.notEqual(box.attrs.id, 'guided-receiving-tools');
  assert.notEqual(box.attrs.id, 'pick-lock');
  assert.equal('open' in box.attrs, false, 'collapsed by default');
  const kids = box.children.filter(isEl);
  assert.deepEqual(kids.map((n) => n.tag), ['summary', 'figure'], 'nothing else moves into it');
  assert.ok('data-i18n' in kids[0].attrs, 'summary is translated');
  assert.ok(pos(box) > pos(byClass('guided-receiving-actions')[0]), 'chart after the actions');
  const key = textOf(kids[0]).trim();
  const entry = MESSAGES[key];
  assert.ok(Array.isArray(entry) && entry.length === 3 && entry.every((s) => typeof s === 'string' && s.trim()),
    'pt-BR, ES and zh-Hans for "' + key + '"');
});

test('an empty chart toggle is never shown: CSS hides the details while the figure is hidden', () => {
  const rules = cssRules();
  const hides = rules.some(({ selector, body }) => /:has\([^)]*#guided-timeline\[hidden\]/.test(selector) && /display\s*:\s*none/.test(body));
  assert.ok(hides, 'a rule like details:has(> #guided-timeline[hidden]) { display: none }');
});

function cssRules() {
  const out = [];
  for (const [file, text] of CSS) {
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(clean))) out.push({ file, selector: m[1].trim(), body: m[2] });
  }
  return out;
}

test('no visual reordering in CSS for step 2', () => {
  // .rp-brief is shared with the decision card, so a reorder there also moves step 2. .rp-briefed is another component.
  const step2 = /guided-receiving|receiving-verdict|receiving-hold|\.rp-brief(?![\w-])|rp-brief-step|rp-brief-receiving|rp-timeline|guided-timeline|pick-lock|receiving-tools|receiving-detail/;
  const bad = cssRules().filter(({ selector, body }) => step2.test(selector)
    && /(^|;|\s)(order\s*:|grid-row\s*:|grid-area\s*:|grid-template-areas\s*:|flex-direction\s*:\s*\w+-reverse|flex-flow\s*:[^;]*-reverse)/.test(body));
  assert.deepEqual(bad.map(({ file, selector }) => file + ' ' + selector), []);
});

test('every translated text in step 2 exists in pt-BR, ES and zh-Hans', () => {
  const missing = [];
  for (const n of IN_STEP.filter((x) => 'data-i18n' in x.attrs)) {
    const key = textOf(n).trim();
    const entry = MESSAGES[key];
    if (!(Array.isArray(entry) && entry.length === 3 && entry.every((s) => typeof s === 'string' && s.trim()))) missing.push(key);
  }
  for (const source of [
    'Ship by {ship}. The arriving lot must expire after {cutoff}.',
    '{supplier} expects to deliver {quantity} units on {eta}. Test how this receipt would affect the basket.',
    '{supplier} expects to deliver {quantity} units on the ship date ({eta}). Confirm it can arrive before dispatch. Step 3 tests this assumption.',
    'The shipment check could not be verified. Retry or return to the basket.',
    'No announced shipment can be simulated for this shortage. Step 3 is unavailable. Ask the supplier to confirm enough units can arrive by the ship date.',
  ]) {
    const entry = MESSAGES[source];
    if (!(Array.isArray(entry) && entry.length === 3 && entry.every((s) => s && s.trim()))) missing.push(source);
  }
  assert.deepEqual(missing, []);
});

// ---------- The real guide on this markup ----------
function mount(load) {
  const ids = new Map();
  let focused = null;
  const requests = [];
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.attrs = new Map(Object.entries(attrs));
      this.children = [];
      this.parent = null;
      this.events = new Map();
      this.textContent = '';
      this.title = '';
      this.className = attrs.class || '';
      this.hidden = 'hidden' in attrs;
      this.open = 'open' in attrs;
      this.clientWidth = 0;
      this.id = attrs.id || '';
      if (this.id) ids.set(this.id, this);
    }
    get href() { return this.getAttribute('href'); }
    set href(value) { this.setAttribute('href', value); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    hasAttribute(k) { return this.attrs.has(k); }
    appendChild(c) { if (typeof c === 'object') c.parent = this; this.children.push(c); return c; }
    append(...items) { for (const i of items) this.appendChild(typeof i === 'string' ? Object.assign(new El('#text'), { textContent: i }) : i); }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    addEventListener(n, f) { this.events.set(n, f); }
    click() { this.events.get('click')?.({ button: 0, detail: 0, preventDefault() {} }); }
    focus() { focused = this; }
  }
  const build = (node, parent) => {
    for (const c of node.children) {
      if (!isEl(c)) continue;
      const el = parent.appendChild(new El(c.tag, c.attrs));
      build(c, el);
    }
  };
  const root = new El('main');
  build({ children: [STEP] }, root);
  for (const id of ['supplier-case-link', 'decision-heading', 'btn-show-why', 'scenario-buttons']) root.appendChild(new El('div', { id }));
  ids.get('supplier-case-link').href = '/suppliers.html?order_id=' + ORDER;

  const location = new URL('http://127.0.0.1/?case=' + ORDER + '#triage-main');
  const entries = [{ href: location.origin + '/', state: null }, { href: location.href, state: null }];
  let index = 1;
  const windowEvents = new Map();
  const history = {
    get state() { return entries[index].state; },
    pushState(state, _t, href) { location.href = new URL(href, location.href).href; entries.splice(++index, entries.length, { href: location.href, state }); },
    replaceState(state, _t, href) { location.href = new URL(href, location.href).href; entries[index] = { href: location.href, state }; },
    back() { index -= 1; location.href = entries[index].href; windowEvents.get('popstate')?.({ state: entries[index].state }); },
  };
  const fill = (source, values = {}) => source.replace(/\{(\w+)\}/g, (t, k) => (k in values ? String(values[k]) : t));
  const context = {
    document: {
      getElementById: (id) => ids.get(id) || null,
      createElement: (tag) => new El(tag),
      createElementNS: (_ns, tag) => new El(tag),
      addEventListener() {},
    },
    window: { location, history, addEventListener: (n, f) => windowEvents.set(n, f) },
    location, history,
    HolidayRushLanguage: { message(node, source, values) { node.textContent = fill(source, values); }, text: fill, getLanguage: () => 'en' },
    MutationObserver: class { observe() {} },
    async fetch(url) { requests.push(String(url)); return load(String(url)); },
    AbortController, URL, URLSearchParams, Intl,
    setTimeout: () => 1, clearTimeout() {},
  };
  vm.runInNewContext(GUIDE, context, { filename: 'triage-guide.js' });
  const visible = (id) => { for (let n = ids.get(id); n && n !== root; n = n.parent) if (n.hidden || (n.tagName === 'DETAILS' && !n.open && n !== ids.get(id))) return false; return true; };
  return { ids, requests, visible, focused: () => focused?.id, open: () => ids.get('supplier-case-link').click() };
}

function coverage(extra = {}, lead = {}) {
  const shipment = { shipment_id: 'b7e1c2d4-0000-4000-8000-000000000001', purchase_order_id: 'po-1', supplier_id: 'sup-1',
    supplier_name: 'Northwind Farms', eta: '2026-12-11', quantity: 117, shelf_life_verified: false, ...lead };
  return { case: { order_id: ORDER, ship_by: '2026-12-22', expiry_cutoff_exclusive: '2027-01-12', required_units: 1, release_allowed: false },
    shipments: [shipment], simulation_available: true, simulation_lead: { ...shipment }, ...extra };
}
const answer = (payload) => async () => ({ ok: true, json: async () => payload });
const settle = () => new Promise((done) => setTimeout(done, 20));

test('ready basket: focus on the title, verdict with supplier, quantity, ETA and both dates visible without opening anything', async () => {
  const page = mount(answer(coverage()));
  page.open();
  await settle();
  assert.equal(page.focused(), 'guided-receiving-heading');
  const status = page.ids.get('guided-receiving-status').textContent;
  assert.match(status, /Northwind Farms/);
  assert.match(status, /117/);
  assert.match(status, /Dec 11, 2026/);
  const dates = page.ids.get('guided-receiving-dates').textContent;
  assert.match(dates, /Dec 22, 2026/, 'ship by');
  assert.match(dates, /Jan 12, 2027/, 'exclusive expiry limit');
  for (const id of ['guided-receiving-hold', 'guided-receiving-status', 'guided-receiving-dates', 'guided-to-simulation', 'guided-back-to-basket']) {
    assert.equal(page.visible(id), true, id + ' visible');
  }
  assert.equal(page.ids.get('guided-to-simulation').href, '/recovery.html?order_id=' + ORDER + '&from=receiving#guided-recovery');
  assert.equal(page.ids.get('guided-lead-supplier').textContent, 'Northwind Farms', 'facts still filled in the tools');
  assert.equal(page.ids.get('guided-lead-shipment').textContent, 'b7e1c2d4');
});

test('same-day ETA keeps the confirmation condition in the verdict', async () => {
  const page = mount(answer(coverage({}, { eta: '2026-12-22' })));
  page.open();
  await settle();
  assert.match(page.ids.get('guided-receiving-status').textContent, /on the ship date \(Dec 22, 2026\)\. Confirm it can arrive before dispatch/);
  assert.equal(page.visible('guided-to-simulation'), true);
});

test('failure shows the reason and Retry next to Back, and Retry asks again', async () => {
  let calls = 0;
  const page = mount(async () => (++calls === 1 ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => coverage() }));
  page.open();
  await settle();
  assert.match(page.ids.get('guided-receiving-status').textContent, /could not be verified/);
  assert.equal(page.visible('guided-retry-receiving'), true);
  assert.equal(page.visible('guided-back-to-basket'), true);
  assert.equal(page.visible('guided-to-simulation'), false);
  page.ids.get('guided-retry-receiving').click();
  await settle();
  assert.equal(page.requests.length, 2);
  assert.equal(page.visible('guided-to-simulation'), true);
  page.ids.get('guided-back-to-basket').click();
  assert.equal(page.ids.get('guided-receiving').hidden, true);
});

test('no simulable shipment states that step 3 is unavailable and keeps the dates', async () => {
  const page = mount(answer(coverage({ simulation_available: false })));
  page.open();
  await settle();
  assert.match(page.ids.get('guided-receiving-status').textContent, /Step 3 is unavailable/);
  assert.equal(page.visible('guided-receiving-dates'), true);
  assert.equal(page.visible('guided-to-simulation'), false);
});
