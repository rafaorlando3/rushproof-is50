'use strict';
// IS50-LIMIAR-1505 (Claude). Contract of the PART004 boundary detail inside the existing #lot-rule-free fold.
// The real operator/lot-rule.js runs in memory on a small fake DOM and loads the real pinned
// operator/lot-rule.json. After a valid load: #lot-rule-boundary is a closed <details> under #lot-rule-free,
// its title shows 93 and its body shows 140, 233, 16:46 and 7c6c1fec in en, pt-BR, es and zh-Hans.
// Earlier content stays as it was and 93 is never added to the free stock. A tampered file renders nothing.
// No phrase or internal key is imposed. No external path, no dependency, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SCRIPT = fs.readFileSync(path.join(ROOT, 'operator', 'lot-rule.js'), 'utf8');
const DATA = fs.readFileSync(path.join(ROOT, 'operator', 'lot-rule.json'));
const LANGUAGES = ['en', 'pt-BR', 'es', 'zh-Hans'];

class El {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.listeners = new Map();
    this.style = {};
    this.id = '';
    this.className = '';
    this.hidden = false;
    this.open = false;
    this._text = '';
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join(' ') : this._text; }
  set textContent(value) { this.children = []; this._text = String(value); }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; }
  after(node) {
    const list = this.parentNode.children;
    node.remove();
    node.parentNode = this.parentNode;
    list.splice(list.indexOf(this) + 1, 0, node);
  }
  get firstElementChild() { return this.children[0] || null; }
  get nextElementSibling() { const list = this.parentNode?.children || []; return list[list.indexOf(this) + 1] || null; }
  get isConnected() { let node = this; while (node.parentNode) node = node.parentNode; return node === this.ownerDocument.root; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  removeEventListener() {}
  dispatch(type) { for (const fn of this.listeners.get(type) || []) fn({ type, target: this }); }
  descendants() { return this.children.flatMap((c) => [c, ...c.descendants()]); }
  matchesSelector(sel) {
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }
  querySelector(sel) { return this.descendants().find((n) => n.matchesSelector(sel)) || null; }
  querySelectorAll(sel) { return this.descendants().filter((n) => n.matchesSelector(sel)); }
  matches() { return false; }
  getBoundingClientRect() { return { top: 0, bottom: 0, height: 0 }; }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() {}
}

function makeDocument() {
  const doc = { readyState: 'loading', activeElement: null, listeners: new Map() };
  doc.createElement = (tag) => new El(tag, doc);
  doc.root = new El('html', doc);
  doc.body = doc.root.appendChild(new El('body', doc));
  doc.getElementById = (id) => doc.root.querySelector('#' + id);
  doc.querySelector = (sel) => doc.root.querySelector(sel);
  doc.addEventListener = (type, fn) => { if (!doc.listeners.has(type)) doc.listeners.set(type, []); doc.listeners.get(type).push(fn); };
  doc.removeEventListener = () => {};
  for (const id of ['receiving-horizon', 'lot-rule']) {
    const node = doc.body.appendChild(new El('div', doc));
    node.id = id;
  }
  return doc;
}

// Mounts the real example. With open=false nothing is opened, so a test can check the closed entry.
async function mountExample(bytes = DATA, { open = true } = {}) {
  const doc = makeDocument();
  let language = 'en';
  const sandbox = {
    document: doc,
    crypto: require('node:crypto').webcrypto,
    TextDecoder,
    HolidayRushLanguage: { getLanguage: () => language },
    addEventListener() {},
    removeEventListener() {},
    scrollBy() {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SCRIPT, sandbox, { filename: 'lot-rule.js' });
  let fetches = 0;
  const fetcher = async () => {
    fetches += 1;
    return { ok: true, arrayBuffer: async () => Uint8Array.from(bytes).buffer };
  };
  const api = sandbox.LotRuleExample.mount(doc, fetcher);
  assert.ok(api, 'example mounted');
  if (open) {
    api.details.open = true;
    api.details.dispatch('toggle');
    await api.ready();
  }
  const setLanguage = (next) => {
    language = next;
    for (const fn of doc.listeners.get('holidayrush:languagechange') || []) fn({});
  };
  return { doc, api, setLanguage, fetches: () => fetches };
}

// A whole number: no digit around it, and not part of a decimal or thousands group (a final period is fine).
const has = (text, number) => new RegExp(`(?<!\\d|\\d[.,])${number}(?!\\d|[.,]\\d)`).test(text);

function boundaryParts(doc) {
  const box = doc.getElementById('lot-rule-boundary');
  if (!box) return null;
  const summary = box.children.find((c) => c.tagName === 'SUMMARY');
  const body = box.children.filter((c) => c.tagName !== 'SUMMARY').map((c) => c.textContent).join(' ');
  return { box, title: summary ? summary.textContent : '', body };
}

test('valid example: #lot-rule-boundary is a closed details inside #lot-rule-free', async () => {
  const { doc } = await mountExample();
  const free = doc.getElementById('lot-rule-free');
  assert.ok(free, '#lot-rule-free exists');
  const parts = boundaryParts(doc);
  assert.ok(parts, '#lot-rule-boundary exists');
  assert.equal(parts.box.tagName, 'DETAILS');
  assert.ok(free.descendants().includes(parts.box), 'under #lot-rule-free');
  assert.equal(parts.box.open, false, 'closed by default');
  free.open = true;
  free.dispatch('toggle');
  assert.equal(parts.box.open, false, 'opening the parent does not open it');
});

test('title shows 93 and body shows 140, 233, 16:46 and 7c6c1fec in four languages', async () => {
  const { doc, setLanguage } = await mountExample();
  const titles = new Set();
  for (const language of LANGUAGES) {
    setLanguage(language);
    const parts = boundaryParts(doc);
    assert.ok(parts, `boundary in ${language}`);
    assert.ok(has(parts.title, 93), `${language}: 93 in the title`);
    for (const number of [140, 233]) assert.ok(has(parts.body, number), `${language}: ${number} in the body`);
    assert.ok(parts.body.includes('16:46'), `${language}: 16:46 in the body`);
    assert.ok(parts.body.includes('7c6c1fec'), `${language}: lot 7c6c1fec in the body`);
    assert.ok(!/[\u2014\u2013;]/.test(parts.title + parts.body), `${language}: no dash or semicolon`);
    titles.add(parts.title);
  }
  assert.equal(titles.size, 4, 'the title is translated in each language');
});

test('earlier content and actions are preserved, and 93 is never added to the free stock', async () => {
  const { doc, api, setLanguage } = await mountExample();
  const content = api.content;
  assert.ok(doc.getElementById('lot-rule-choice'), 'main example kept');
  assert.equal(content.querySelectorAll('.lot-rule-sub').length, 3, 'the three earlier sub-details keep their count');
  assert.ok(doc.getElementById('lot-rule-capacity'), 'capacity fold kept');
  const advice = content.querySelector('.lot-rule-advice');
  assert.ok(advice && advice.textContent.includes('PART004') && advice.textContent.includes('PART007'), 'strict advice kept');
  for (const language of LANGUAGES) {
    setLanguage(language);
    const free = doc.getElementById('lot-rule-free');
    const boundary = doc.getElementById('lot-rule-boundary');
    const own = free.descendants().filter((n) => n.tagName === 'P' && !(boundary && boundary.descendants().includes(n)))
      .map((n) => n.textContent).join(' ');
    assert.ok(own.includes('dc6f93ce'), `${language}: free lot still named`);
    assert.ok(has(own, 26) && has(own, 16), `${language}: 26 free and 16 planned still stated`);
    const all = free.textContent;
    for (const wrong of [119, 109, 166, 249]) assert.ok(!has(all, wrong), `${language}: 93 or 233 added to free stock (${wrong})`);
  }
});

test('a tampered example renders nothing, boundary included', async () => {
  const tampered = Buffer.from(DATA);
  tampered[tampered.length - 2] ^= 1;
  const { doc, api } = await mountExample(tampered);
  assert.equal(doc.getElementById('lot-rule-boundary'), null);
  assert.equal(doc.getElementById('lot-rule-free'), null);
  assert.equal(api.content.children.length, 0);
  assert.ok(api.status.textContent.trim(), 'status explains it is not shown');
});

// IS50-LIMIAR-1505-TRILHA. #lot-rule-trace: the 9 orders that held the 16 units of lot 7c6c1fec on Dec 11 to 13.
// Checked independently against the contest CSV (tests/test_lot_rule.py rebuild of the 96 strict reservations).
// Under strict on Dec 14 the lot leaves, 114 stay reserved, 26 are free in dc6f93ce, refilling 16 leaves 10.
// Text may sit in collapsed descendants. No phrase, style or internal key is imposed.
const TRACE = [
  ['dc6720f5', 1], ['6f495144', 1], ['0832d2ad', 1], ['d94f87ad', 1], ['7e794f03', 1],
  ['5cb194c5', 4], ['904abcb7', 3], ['d83a06f7', 3], ['e590e6e6', 1],
];

test('trail: #lot-rule-trace is closed inside #lot-rule-boundary with the 9 orders and their units', async () => {
  const { doc, setLanguage } = await mountExample();
  assert.equal(TRACE.reduce((sum, [, units]) => sum + units, 0), 16);
  for (const language of LANGUAGES) {
    setLanguage(language);
    const boundary = doc.getElementById('lot-rule-boundary');
    assert.ok(boundary, `${language}: boundary exists`);
    const trace = doc.getElementById('lot-rule-trace');
    assert.ok(trace, `${language}: #lot-rule-trace exists`);
    assert.equal(trace.tagName, 'DETAILS');
    assert.ok(boundary.descendants().includes(trace), `${language}: trace under the boundary`);
    assert.equal(trace.open, false, `${language}: trace closed by default`);
    const nodes = trace.descendants();
    for (const [id, units] of TRACE) {
      const holders = nodes.filter((n) => n.textContent.includes(id)).sort((a, b) => a.textContent.length - b.textContent.length);
      assert.ok(holders.length, `${language}: order ${id} listed`);
      const row = holders[0].textContent;
      const rest = row.replace(id, ' ');
      assert.ok(has(rest, units), `${language}: ${id} shown with ${units} unit(s)`);
    }
  }
});

test('trail: 114 reserved, 26 free, 16 refilled for 9 orders, 10 left, from 7c6c1fec to dc6f93ce, never adding 93', async () => {
  const { doc, setLanguage } = await mountExample();
  for (const language of LANGUAGES) {
    setLanguage(language);
    const boundary = doc.getElementById('lot-rule-boundary');
    assert.ok(boundary, `${language}: boundary exists`);
    const text = boundary.textContent;
    for (const number of [114, 26, 16, 9, 10]) assert.ok(has(text, number), `${language}: ${number} stated`);
    assert.ok(text.includes('7c6c1fec') && text.includes('dc6f93ce'), `${language}: origin and destination lots named`);
    for (const wrong of [103, 119, 109, 166, 249]) assert.ok(!has(text, wrong), `${language}: 93 or 233 mixed into the balance (${wrong})`);
  }
});

// IS50-DESCOBERTA-1520-ATRASO. The closed #lot-rule-choice label names a fixed example about lots, the balance
// and the delayed dispatch, in each language. It names no SKU and shows no result: PART004 stays inside the
// example. Word families are broad on purpose, so the wording stays free.
// Changing language with the panel closed only relabels: no example load, summary stays closed.
const LABEL = {
  en: { example: /\b(example|sample|simulat\w*)\b/i, lots: /\blots?\b/i,
    balance: /\b(balance|left|remain\w*|free|available)\b/i, delay: /\b(delay\w*|late|postpon\w*|held)\b/i },
  'pt-BR': { example: /\b(exemplo|simula\S*)/i, lots: /\blotes?\b/i,
    balance: /\b(saldo|sobra\w*|restante\w*|livre\w*|dispon\S*)/i, delay: /\b(atras\S*|adia\S*)/i },
  es: { example: /\b(ejemplo|simula\S*)/i, lots: /\blotes?\b/i,
    balance: /\b(saldo|restante\w*|sobra\w*|libre\w*|disponible\w*|queda\w*)/i, delay: /\b(retras\S*|demora\w*|aplaz\S*)/i },
  'zh-Hans': { example: /\u793a\u4f8b|\u6a21\u62df/, lots: /\u6279\u6b21/,
    balance: /\u4f59\u91cf|\u5269\u4f59|\u7ed3\u4f59|\u4f59\u989d|\u53ef\u7528/, delay: /\u5ef6\u8fdf|\u63a8\u8fdf|\u5ef6\u8bef|\u5ef6\u540e/ },
};
const RESULTS = [10, 16, 26, 93, 114, 140, 233];

test('closed entry: the #lot-rule-choice label names the example, lots, balance and delay, with no SKU or result', async () => {
  const { doc, api, setLanguage, fetches } = await mountExample(DATA, { open: false });
  const choice = doc.getElementById('lot-rule-choice');
  assert.ok(choice, '#lot-rule-choice exists before opening');
  assert.equal(choice, api.details);
  const labels = new Set();
  for (const language of LANGUAGES) {
    setLanguage(language);
    const summary = choice.children.find((c) => c.tagName === 'SUMMARY');
    assert.ok(summary, `${language}: summary present`);
    const label = summary.textContent;
    for (const [concept, pattern] of Object.entries(LABEL[language])) {
      assert.match(label, pattern, `${language}: ${concept} named in the closed label`);
    }
    assert.doesNotMatch(label, /PART\s*\d+/i, `${language}: no SKU in the general label`);
    for (const number of RESULTS) assert.ok(!has(label, number), `${language}: no result (${number}) in the closed label`);
    assert.ok(!/[\u2014\u2013;]/.test(label), `${language}: no dash or semicolon`);
    labels.add(label);
  }
  assert.equal(labels.size, 4, 'label translated in each language');
  assert.equal(fetches(), 0, 'reading the label loads nothing');
});

test('closed entry: a language change does not load the example or open the summary, and PART004 stays inside', async () => {
  const { doc, api, setLanguage, fetches } = await mountExample(DATA, { open: false });
  for (const language of [...LANGUAGES, 'en']) {
    setLanguage(language);
    await new Promise((done) => setImmediate(done));
    assert.equal(api.details.open, false, `${language}: summary stays closed`);
    assert.equal(fetches(), 0, `${language}: no example request while closed`);
    assert.equal(api.content.children.length, 0, `${language}: nothing rendered while closed`);
    assert.equal(api.ready(), null, `${language}: loading not started`);
  }
  api.details.open = true;
  api.details.dispatch('toggle');
  await api.ready();
  assert.equal(fetches(), 1, 'one load when the reader opens it');
  for (const language of LANGUAGES) {
    setLanguage(language);
    const free = doc.getElementById('lot-rule-free');
    const summary = free && free.children.find((c) => c.tagName === 'SUMMARY');
    assert.ok(summary && /PART004/.test(summary.textContent), `${language}: PART004 kept in the inner control`);
  }
});

// IS50-ROTAS-1535. Path discovery in es and zh-Hans, read only from the immediate <summary> of each fold,
// so hidden content cannot make up for a weak label. #lot-rule-free names PART004, the balance and the orders.
// #lot-rule-boundary names 16, 93, the orders and their count 9 (IS50-ROTAS-1535-NOVE, 93 alone is not 9). Word families stay broad. PT and EN keep their working labels.
const ROUTE = {
  es: { balance: /\b(saldo|libres?|disponibles?|queda\w*|restante\w*)/i, orders: /\bpedidos?\b/i },
  'zh-Hans': { balance: /\u4f59\u91cf|\u5269\u4f59|\u53ef\u7528|\u7ed3\u4f59|\u4f59\u989d/, orders: /\u8ba2\u5355/ },
};

function ownSummary(doc, id) {
  const box = doc.getElementById(id);
  const summary = box && box.children.find((c) => c.tagName === 'SUMMARY');
  return summary ? summary.textContent : '';
}

test('route: in es and zh-Hans the immediate summaries of #lot-rule-free and #lot-rule-boundary lead to the orders', async () => {
  const { doc, setLanguage } = await mountExample();
  for (const [language, words] of Object.entries(ROUTE)) {
    setLanguage(language);
    const free = ownSummary(doc, 'lot-rule-free');
    assert.match(free, /PART004/, `${language}: PART004 in the #lot-rule-free summary`);
    assert.match(free, words.balance, `${language}: balance named in the #lot-rule-free summary`);
    assert.match(free, words.orders, `${language}: orders named in the #lot-rule-free summary`);
    const edge = ownSummary(doc, 'lot-rule-boundary');
    assert.ok(has(edge, 16) && has(edge, 93), `${language}: 16 and 93 in the #lot-rule-boundary summary`);
    assert.match(edge, words.orders, `${language}: orders named in the #lot-rule-boundary summary`);
    assert.ok(has(edge, 9), `${language}: the 9 orders counted in the #lot-rule-boundary summary, 93 alone does not count`);
    for (const label of [free, edge]) assert.ok(!/[\u2014\u2013;]/.test(label), `${language}: no dash or semicolon`);
  }
  for (const language of ['en', 'pt-BR']) {
    setLanguage(language);
    assert.match(ownSummary(doc, 'lot-rule-free'), /PART004/, `${language}: working label kept`);
    const edge = ownSummary(doc, 'lot-rule-boundary');
    assert.ok(has(edge, 16) && has(edge, 93), `${language}: working label kept`);
  }
});

// IS50-RESERVADAS-1550. The immediate paragraph of dc6f93ce in #lot-rule-free lets a reader check the sum in one
// reading, in four languages: lots 50 and 60 in one sentence, plus 30, 4 reserved, 26 free, 16 moved, 10 left, in
// that order, and never 93. Lot and order ids are removed first, so the 93 inside dc6f93ce does not count.
// Order of first appearance is checked, not the exact sentence.
const LOT_ID = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{8}\b/g;
const wholeNumbers = (text) => [...text.replace(LOT_ID, (id) => ' '.repeat(id.length)).matchAll(/(?<!\d|\d[.,])\d+(?!\d|[.,]\d)/g)]
  .map((m) => ({ value: Number(m[0]), at: m.index }));

// IS50-RESERVADAS-1550-PLANO. The 26 free is today, the 10 is only what the plan would leave, with no new
// reservation. Broad word families per language, never the whole sentence. "10 free" style wording is refused
// even when the numbers keep their order.
const PLAN_SENSE = {
  en: {
    plan: /\b(would|if|simulat\w*|hypothetical\w*)\b/i,
    none: /\b(no|without|zero)\s+(new|additional|extra)\s+reserv\w*/i,
    tenFree: /(?<!\d)10\s*(units?\s*)?(are\s*|stay\s*|left\s*)?(free|available|unreserved)\b|\b(free|available)\s*:?\s*10(?!\d)/i,
  },
  'pt-BR': {
    plan: /\b[a-z]+(aria|eria|iria)m?\b|\bsimula\w*|\bhipot\w*|\bse o plano\b/i,
    none: /\b(sem|nenhuma)\s+nova?s?\s+reserv\w*/i,
    tenFree: /(?<!\d)10\s*(unidades\s*)?(ficam\s*|ficariam\s*)?(livres?|dispon\w+)|\b(livres?|dispon\w+)\s*:?\s*10(?!\d)/i,
  },
  es: {
    plan: /(ar|er|ir)ían?(?![a-z])|\bsimula\w*|\bhipot\w*|\bsi el plan\b/i,
    none: /\b(sin|ninguna)\s+nuevas?\s+reserv\w*/i,
    tenFree: /(?<!\d)10\s*(unidades\s*)?(quedan\s*|quedarían\s*)?(libres?|disponibles?)|\b(libres?|disponibles?)\s*:?\s*10(?!\d)/i,
  },
  'zh-Hans': {
    plan: /将|按计划|模拟|如果|若|假设/,
    none: /不新增预留|无新增预留|没有新增预留|不再预留|不增加预留/,
    tenFree: /(?<!\d)10\s*件?\s*(可用|空闲|未预留)|(可用|空闲|未预留)\s*10(?!\d)/,
  },
};

function freeLotParagraph(doc) {
  const free = doc.getElementById('lot-rule-free');
  const boundary = doc.getElementById('lot-rule-boundary');
  const own = free.children.filter((c) => c.tagName !== 'SUMMARY')
    .flatMap((c) => (c.tagName === 'P' ? [c] : c.children.filter((n) => n.tagName === 'P')))
    .filter((n) => !(boundary && boundary.descendants().includes(n)) && n.textContent.includes('dc6f93ce'));
  return own;
}

test('one reading: the dc6f93ce paragraph in #lot-rule-free shows 50 and 60, 30 minus 4 leaves 26, 16 moved leaves 10, no 93', async () => {
  const { doc, setLanguage } = await mountExample();
  for (const language of LANGUAGES) {
    setLanguage(language);
    const found = freeLotParagraph(doc);
    assert.equal(found.length, 1, `${language}: exactly one immediate dc6f93ce paragraph in #lot-rule-free`);
    const text = found[0].textContent;
    const numbers = wholeNumbers(text);
    const first = (value) => { const hit = numbers.find((n) => n.value === value); return hit ? hit.at : -1; };
    for (const value of [50, 60, 30, 4, 26, 16, 10]) assert.ok(first(value) >= 0, `${language}: ${value} stated in the paragraph`);
    const sentences = text.replace(LOT_ID, ' ').split(/[.。!?！？]/);
    assert.ok(sentences.some((s) => has(s, 50) && has(s, 60)), `${language}: 50 and 60 named together as the first two lots`);
    const chain = [30, 4, 26, 16, 10].map(first);
    for (let i = 1; i < chain.length; i += 1) {
      assert.ok(chain[i - 1] < chain[i], `${language}: ${[30, 4, 26, 16, 10][i - 1]} comes before ${[30, 4, 26, 16, 10][i]}`);
    }
    const between = numbers.filter((n) => n.at > chain[0] && n.at < chain[2]).map((n) => n.value);
    assert.deepEqual([...between], [4], `${language}: only the 4 reserved sits between 30 and 26`);
    for (const wrong of [93, 119, 103, 123, 130]) assert.ok(!numbers.some((n) => n.value === wrong), `${language}: no ${wrong}`);
    const sense = PLAN_SENSE[language];
    const after = text.slice(chain[2]);
    assert.match(after, sense.plan, `${language}: the 16 and the 10 are stated as what the plan would do`);
    assert.match(text, sense.none, `${language}: no new reservations stated`);
    assert.ok(!sense.tenFree.test(text), `${language}: the 10 left by the plan is not called free now`);
    assert.ok(!/[—–;]/.test(text), `${language}: no dash or semicolon`);
  }
});
