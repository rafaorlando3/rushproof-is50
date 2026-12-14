'use strict';

// IS50-TOQUE-1735 and IS50-TOQUE-1735-ZOOM. While the operator is still on the focused receiving title,
// keep it where it was read and below the sticky header's real edge when the header or the title changes
// size after focus (late text spacing, late zoom before or after the response). Leaving ends the watch.
// Fake DOM only, no browser, no dependency. Geometry taken from qa/early*.json and qa/beforeDelay*.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'operator', 'receiving-horizon.js'), 'utf8');
const TOL = 2;
const LISTENERS = 5;

class El {
  constructor(tag, id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.hidden = false;
    this.open = false;
    this.value = '';
    this.textContent = '';
    this.children = [];
    this.attrs = new Map();
    this.listeners = new Map();
    this.style = {};
  }
  appendChild(c) { this.children.push(c); return c; }
  append(...items) { for (const i of items) this.children.push(typeof i === 'string' ? Object.assign(new El('text'), { textContent: i }) : i); }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  removeAttribute(n) { this.attrs.delete(n); }
  addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
  removeEventListener(t, fn) { const l = this.listeners.get(t) || []; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
  dispatch(t, extra = {}) { for (const fn of [...(this.listeners.get(t) || [])]) fn({ type: t, target: this, ...extra }); }
  count(t) { return (this.listeners.get(t) || []).length; }
  contains(x) { return x === this; }
}

function payload() {
  return {
    mode: 'conditional_receiving_simulation', dispatch_guarantee: false, total_orders: 389,
    verified_stock_orders: 96, optimistic_fefo_orders: 389, protected_orders: 96,
    shipments: [{
      shipment_id: '36e86923-ca13-47e2-ae82-f5d4acee8d44',
      lines: [{ sku: 'PART007', eta: '2026-12-16', required_quantity: 96, minimum_expiry_inclusive: '2027-02-16' }],
      without_orders: 360, alternative_orders: 389,
    }],
    evidence_sha256: 'a'.repeat(64),
  };
}

// header: bottom edge of the sticky .topbar. title: top of the focused summary in the viewport.
function harness({ header = 65, title = 90.2, height = 46.4, viewport = 568, observer = 'ok', hash = '#receiving-horizon', intoView = null, rem = 0 } = {}) {
  const state = { header, title, height, scrolls: [] };
  const ids = ['receiving-horizon', 'receiving-horizon-toggle', 'receiving-horizon-body', 'receiving-horizon-status',
    'receiving-horizon-shipment', 'receiving-horizon-lines', 'receiving-horizon-fallback', 'receiving-horizon-download'];
  const tagOf = (id) => (id === 'receiving-horizon' ? 'details' : id.endsWith('toggle') ? 'summary' : id.endsWith('shipment') ? 'select' : 'div');
  const byId = new Map(ids.map((id) => [id, new El(tagOf(id), id)]));
  const toggle = byId.get('receiving-horizon-toggle');
  const select = byId.get('receiving-horizon-shipment');
  const topbar = new El('header');
  const root = new El('html');
  const other = new El('button', 'pick-lock-toggle');
  topbar.getBoundingClientRect = () => ({ top: 0, bottom: state.header });
  toggle.getBoundingClientRect = () => ({ top: state.title, bottom: state.title + state.height });
  toggle.scrollIntoView = () => { if (intoView !== null) state.title = intoView; };
  const document = {
    activeElement: null,
    documentElement: root,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new El(tag),
    querySelector: (sel) => (sel === '.topbar' ? topbar : null),
  };
  const focusOn = (el) => {
    const prev = document.activeElement;
    if (prev && prev !== el) prev.dispatch('blur');
    document.activeElement = el;
    el.dispatch('focus');
  };
  toggle.focus = () => focusOn(toggle);
  other.focus = () => focusOn(other);
  const windowListeners = [];
  const observers = [];
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; this.live = true; observers.push(this); }
    observe(t) { if (observer === 'throws') throw new Error('unsupported'); this.targets.push(t); }
    disconnect() { this.live = false; }
  }
  const sandbox = {
    document,
    location: { hash },
    innerHeight: viewport,
    getComputedStyle: (el) => ({ position: 'sticky', fontSize: el === root && rem ? rem + 'px' : '' }),
    scrollBy: (opt) => { state.scrolls.push(opt); state.title -= opt.top; },
    addEventListener: (type, fn, opts) => windowListeners.push({ type, fn, opts }),
    removeEventListener: (type, fn, opts) => {
      const i = windowListeners.findIndex((l) => l.type === type && l.fn === fn && !!(l.opts && l.opts.capture) === !!(opts && opts.capture));
      if (i >= 0) windowListeners.splice(i, 1);
    },
    crypto: require('node:crypto').webcrypto,
    TextEncoder: require('node:util').TextEncoder,
  };
  if (observer) sandbox.ResizeObserver = FakeResizeObserver;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SOURCE, sandbox, { filename: 'receiving-horizon.js' });
  const live = () => observers.filter((o) => o.live);
  // A layout change: new header edge and new title geometry, then the observer reports it.
  // Like the browser, an observer only reports a target whose size changed. No change: initial report to all.
  const layout = (next = {}) => {
    const before = { header: state.header, height: state.height };
    Object.assign(state, next);
    const changed = [];
    if (state.header !== before.header) changed.push(topbar);
    if (state.height !== before.height) changed.push(toggle);
    for (const o of live()) {
      if (!changed.length || o.targets.some((t) => changed.includes(t))) o.cb([]);
    }
  };
  const fire = (type, event) => { for (const l of windowListeners.filter((x) => x.type === type)) l.fn({ target: toggle, ...event }); };
  return { state, api: sandbox.ReceivingHorizon, toggle, select, other, root, topbar, document, windowListeners, live, layout, fire, observers };
}

const gap = (h) => h.state.title - h.state.header;

test('late spacing grows the header from 65 to 145.8: the focused title goes back below it in four languages', () => {
  for (const [lang, title, height] of [['pt-BR', 90.2, 46.4], ['en', 90.2, 44], ['es', 90.2, 46.4], ['zh-Hans', 89.9, 44]]) {
    const h = harness({ title, height });
    assert.equal(h.api.render(payload()), true, lang);
    assert.equal(h.document.activeElement, h.toggle, `${lang}: focus on the title`);
    h.layout();
    assert.equal(h.state.scrolls.length, 0, `${lang}: the first observer report changes nothing`);
    h.layout({ header: 145.78125 });
    assert.ok(Math.abs(gap(h) - 8) <= TOL, `${lang}: title ${h.state.title} sits 8px below the header`);
    assert.equal(h.state.scrolls.length, 1, `${lang}: one correction`);
    assert.equal(h.state.scrolls[0].behavior, 'instant', `${lang}: no smooth motion`);
    assert.equal(h.document.activeElement, h.toggle, `${lang}: focus not moved`);
    assert.match(h.toggle.style.scrollMarginBlockStart, /154px/, `${lang}: scroll margin follows the real edge`);
  }
});

test('zoom after the response at 390: the title pushed 4659 to 6654px down comes back below the header', () => {
  for (const [lang, top, height] of [['pt-BR', 6538.8, 139.2], ['en', 5855.6, 92.8], ['es', 6787.0, 139.2], ['zh-Hans', 4792.8, 92.8]]) {
    const h = harness({ title: 90.2, height: 46.4, viewport: 844 });
    h.api.render(payload());
    h.layout({ header: 133.3, title: top, height });
    assert.ok(Math.abs(gap(h) - 8) <= TOL, `${lang}: title ${h.state.title} below the header ${h.state.header}`);
    assert.ok(h.state.title + h.state.height <= 844, `${lang}: whole title on screen`);
    assert.equal(h.document.activeElement, h.toggle, `${lang}: focus kept`);
  }
});

test('zoom before the response at 320: the title sent out of view comes back below the header', () => {
  for (const [lang, top, height] of [['pt-BR', 477.1, 185.6], ['en', 387.0, 139.2], ['es', 477.1, 185.6], ['zh-Hans', 359.0, 92.8]]) {
    const h = harness({ title: 90.2 });
    h.api.render(payload());
    h.layout({ header: 133.3, title: top, height });
    assert.ok(Math.abs(gap(h) - 8) <= TOL, `${lang}: title back at ${h.state.title}`);
    assert.ok(h.state.title + h.state.height <= 568, `${lang}: whole title on screen`);
  }
});

test('the title alone grows and moves while the header keeps its size: it returns to where it was read', () => {
  for (const [lang, top, height] of [['pt-BR', 1490.5, 92.8], ['zh-Hans', 1210.4, 66.0]]) {
    const h = harness();
    h.api.render(payload());
    h.layout({ title: top, height });
    assert.ok(Math.abs(h.state.title - 90.2) <= TOL, `${lang}: title back at ${h.state.title}`);
    assert.equal(h.state.header, 65, `${lang}: header unchanged`);
  }
});

test('control: same geometry, a smaller header or a header that does not reach the reading position leave the page alone', () => {
  const same = harness();
  same.api.render(payload());
  same.layout(); same.layout(); same.layout();
  assert.equal(same.state.scrolls.length, 0, 'repeated reports with the same geometry');
  same.layout({ title: 90.8, height: 46.6 });
  assert.equal(same.state.scrolls.length, 0, 'sub-pixel rounding is not corrected');
  const shrink = harness({ header: 145.8, title: 160 });
  shrink.api.render(payload());
  shrink.layout({ header: 65 });
  assert.equal(shrink.state.scrolls.length, 0, 'header got smaller');
  const far = harness({ title: 477 });
  far.api.render(payload());
  far.layout({ header: 133.3 });
  assert.equal(far.state.scrolls.length, 0, 'title read at 477 stays at 477');
});

test('zoom out after a correction returns the title to where it was read', () => {
  const h = harness();
  h.api.render(payload());
  h.layout({ header: 133.3, title: 6000, height: 139.2 });
  h.layout({ header: 65, title: 150, height: 46.4 });
  assert.ok(Math.abs(h.state.title - 90.2) <= TOL, `title at ${h.state.title}`);
});

test('the deep link measures the reading position after it scrolls the title into view', () => {
  const h = harness({ title: 400, intoView: 90.2 });
  h.api.render(payload());
  assert.equal(h.state.title, 90.2);
  h.layout();
  assert.equal(h.state.scrolls.length, 0, 'the first report does not pull the title back to 400');
  h.layout({ header: 133.3, title: 3000, height: 92.8 });
  assert.ok(Math.abs(gap(h) - 8) <= TOL);
});

test('negative: after leaving, a later zoom or spacing change never takes the page back, and everything is cleaned', () => {
  for (const [name, act] of [
    ['wheel up', (h) => h.fire('wheel', { deltaY: -120, deltaX: 0 })],
    ['drag down', (h) => { h.fire('touchstart', { touches: [{ clientX: 195, clientY: 190 }] }); h.fire('touchmove', { touches: [{ clientX: 196, clientY: 430 }] }); }],
    ['drag down and back without lifting', (h) => { h.fire('touchstart', { touches: [{ clientX: 195, clientY: 190 }] }); h.fire('touchmove', { touches: [{ clientX: 195, clientY: 430 }] }); h.fire('touchmove', { touches: [{ clientX: 195, clientY: 195 }] }); }],
    ['PageDown', (h) => h.fire('keydown', { key: 'PageDown' })],
    ['ArrowUp on the title', (h) => h.fire('keydown', { key: 'ArrowUp' })],
    ['Home', (h) => h.fire('keydown', { key: 'Home' })],
    ['Tab', (h) => h.fire('keydown', { key: 'Tab' })],
    ['mouse on the scrollbar', (h) => h.fire('pointerdown', { pointerType: 'mouse', target: h.root })],
    ['pen elsewhere', (h) => h.fire('pointerdown', { pointerType: 'pen', target: h.select })],
  ]) {
    const h = harness();
    h.api.render(payload());
    assert.equal(h.windowListeners.length, LISTENERS, `${name}: passive listeners while reading`);
    assert.ok(h.windowListeners.every((l) => l.opts && l.opts.passive === true && l.opts.capture === true), `${name}: never blocks the gesture`);
    act(h);
    assert.equal(h.windowListeners.length, 0, `${name}: listeners removed`);
    assert.equal(h.live().length, 0, `${name}: observer disconnected`);
    assert.equal(h.toggle.count('blur'), 0, `${name}: blur listener removed`);
    h.layout({ header: 133.3, title: 5000, height: 139.2 });
    h.layout({ header: 145.8 });
    assert.equal(h.state.scrolls.length, 0, `${name}: the page is not taken back`);
  }
});

test('Tab or a focus change releases, and a later focus re-arms one single watch', () => {
  const h = harness();
  h.api.render(payload());
  h.other.focus();
  assert.equal(h.windowListeners.length, 0, 'blur releases');
  h.layout({ header: 145.8 });
  assert.equal(h.state.scrolls.length, 0, 'focus elsewhere: no scroll');
  h.state.header = 65;
  h.toggle.focus();
  assert.equal(h.windowListeners.length, LISTENERS, 're-armed on focus');
  assert.equal(h.live().length, 1, 'one observer');
  h.toggle.focus();
  assert.equal(h.windowListeners.length, LISTENERS, 'no duplicate listeners');
  assert.equal(h.live().length, 1, 'no duplicate observer');
  assert.equal(h.toggle.count('blur'), 1, 'one blur listener');
});

test('focus moved without a blur event: the next report releases and does not scroll', () => {
  const h = harness();
  h.api.render(payload());
  h.document.activeElement = h.other;
  h.layout({ header: 145.8 });
  assert.equal(h.state.scrolls.length, 0);
  assert.equal(h.windowListeners.length, 0);
  assert.equal(h.live().length, 0);
});

test('gestures that do not leave the title keep it protected', () => {
  for (const [name, act] of [
    ['horizontal wheel', (h) => h.fire('wheel', { deltaY: 3, deltaX: -80 })],
    ['ctrl wheel zoom', (h) => h.fire('wheel', { deltaY: -100, deltaX: 0, ctrlKey: true })],
    ['ctrl plus', (h) => h.fire('keydown', { key: 'Home', ctrlKey: true })],
    ['pinch with two fingers', (h) => { h.fire('touchstart', { touches: [{ clientX: 100, clientY: 300 }, { clientX: 200, clientY: 300 }] }); h.fire('touchmove', { touches: [{ clientX: 80, clientY: 380 }, { clientX: 220, clientY: 220 }] }); }],
    ['horizontal drag', (h) => { h.fire('touchstart', { touches: [{ clientX: 100, clientY: 300 }] }); h.fire('touchmove', { touches: [{ clientX: 250, clientY: 310 }] }); }],
    ['tap jitter', (h) => { h.fire('touchstart', { touches: [{ clientX: 100, clientY: 300 }] }); h.fire('touchmove', { touches: [{ clientX: 101, clientY: 303 }] }); }],
    ['touch press', (h) => h.fire('pointerdown', { pointerType: 'touch', target: h.root })],
    ['mouse press on the title', (h) => h.fire('pointerdown', { pointerType: 'mouse', target: h.toggle })],
    ['Space on the title', (h) => h.fire('keydown', { key: ' ' })],
    ['ArrowDown inside the shipment select', (h) => h.fire('keydown', { key: 'ArrowDown', target: h.select })],
  ]) {
    const h = harness();
    h.api.render(payload());
    act(h);
    assert.equal(h.windowListeners.length, LISTENERS, `${name}: still watching`);
    h.layout({ header: 133.3, title: 5000, height: 92.8 });
    assert.ok(Math.abs(gap(h) - 8) <= TOL, `${name}: title kept below the header`);
  }
});

test('no ResizeObserver, or one that throws: nothing registered and the page behaves as before', () => {
  for (const mode of [null, 'throws']) {
    const h = harness({ observer: mode });
    assert.equal(h.api.render(payload()), true, String(mode));
    assert.equal(h.windowListeners.length, 0, `${mode}: no listeners`);
    assert.equal(h.document.activeElement, h.toggle, `${mode}: deep link focus unchanged`);
    assert.equal(h.toggle.count('blur'), 0, `${mode}: no blur listener`);
  }
});

test('hiding the panel after an invalid payload ends the watch', () => {
  const h = harness();
  h.api.render(payload());
  assert.equal(h.windowListeners.length, LISTENERS);
  assert.equal(h.api.render({ broken: true }), false);
  assert.equal(h.windowListeners.length, 0);
  assert.equal(h.live().length, 0);
});

test('without the deep link the title is not focused and nothing is watched until the operator focuses it', () => {
  const h = harness({ hash: '' });
  assert.equal(h.api.render(payload()), true);
  assert.equal(h.document.activeElement, null, 'focus not taken');
  assert.equal(h.windowListeners.length, 0, 'nothing watched');
  h.layout({ header: 145.8 });
  assert.equal(h.state.scrolls.length, 0, 'no scroll');
  h.state.header = 65;
  h.toggle.focus();
  assert.equal(h.windowListeners.length, LISTENERS, 'the operator focusing the title arms the watch');
});

// IS50-FOLGA-1750. The deep link leaves one typographic unit (1rem) under the bar. With text spacing the
// bar ends at 93.8 in 390px. Before, the title started 8px below it and a finger that went 190 to 430 and
// back to 195 left it about 10px higher, hiding 6 to 7px of its 5px outline (3px plus 2px offset).
const OUTLINE = 5;

test('deep entry at 390 with spacing: 1rem of room under the 93.8 bar keeps the outline visible after a finger drift', () => {
  for (const [lang, height] of [['pt-BR', 48], ['en', 44], ['es', 48], ['zh-Hans', 44]]) {
    const h = harness({ header: 93.78125, title: 102.3, height, viewport: 844, intoView: 102.3, rem: 16 });
    h.api.render(payload());
    assert.ok(Math.abs(gap(h) - 16) <= TOL, `${lang}: title ${h.state.title} sits 1rem below the bar ${h.state.header}`);
    assert.equal(h.toggle.style.scrollMarginBlockStart, 'max(90px, 5rem, 102px, calc(94px + 1rem))', `${lang}: CSS keeps 90px, 5rem and the 8px floor`);
    assert.equal(h.document.activeElement, h.toggle, `${lang}: focus on the title`);
    const before = h.state.scrolls.length;
    h.fire('touchstart', { touches: [{ clientX: 195, clientY: 190 }] });
    h.fire('touchmove', { touches: [{ clientX: 195, clientY: 430 }] });
    h.fire('touchmove', { touches: [{ clientX: 195, clientY: 195 }] });
    h.state.title -= 10;
    h.layout();
    assert.equal(h.state.scrolls.length, before, `${lang}: no scroll after the finger`);
    assert.ok(h.state.title - OUTLINE >= h.state.header, `${lang}: outline top ${h.state.title - OUTLINE} not under the bar ${h.state.header}`);
  }
});

test('deep entry with a small bar keeps the 90px position, and a later resize without gesture still uses the 8px rule', () => {
  const h = harness({ rem: 16 });
  h.api.render(payload());
  assert.equal(h.state.scrolls.length, 0, '65 + 1rem is above 90, nothing to do');
  assert.equal(h.state.title, 90.2);
  h.layout({ header: 145.78125 });
  assert.ok(Math.abs(gap(h) - 8) <= TOL, `title ${h.state.title} 8px below the grown bar`);
});

test('keyboard focus keeps the 8px floor and a browser without a root font size falls back to it', () => {
  const key = harness({ hash: '', header: 93.78125, title: 95, rem: 16 });
  key.api.render(payload());
  key.toggle.focus();
  assert.ok(Math.abs(gap(key) - 8) <= TOL, `keyboard: title ${key.state.title} 8px below the bar`);
  assert.match(key.toggle.style.scrollMarginBlockStart, /^max\(90px, 5rem, 102px\)$/, 'keyboard margin unchanged');
  const bare = harness({ header: 93.78125, title: 95, rem: 0 });
  bare.api.render(payload());
  assert.ok(Math.abs(gap(bare) - 8) <= TOL, `no font size: title ${bare.state.title} 8px below the bar`);
});

test('deep entry never leaves less than the 8px floor, even with a tiny root font and no focus event', () => {
  const h = harness({ header: 93.78125, title: 95, rem: 4 });
  h.document.activeElement = h.toggle;
  h.toggle.focus = () => {};
  h.api.render(payload());
  assert.ok(Math.abs(gap(h) - 8) <= TOL, `title ${h.state.title} at least 8px below the bar`);
});
