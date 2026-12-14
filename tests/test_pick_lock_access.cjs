'use strict';
// IS50-ACESSO-1204 (Claude). Where the collapsed pick-lock detail sits inside the receiving panel of recovery.html.
// Static markup check, no browser. Expected order inside #receiving-horizon-body:
//   #receiving-horizon-status, then details#pick-lock (hidden by default), then the shipment label and its select.
// The label stays directly before its select, every id stays unique and both downloads keep their links.
// IS50_RECOVERY_HTML may point to a candidate copy, so a changed order can be checked without editing the app.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HTML_PATH = process.env.IS50_RECOVERY_HTML || path.join(__dirname, '..', 'operator', 'recovery.html');
const HTML = fs.readFileSync(HTML_PATH, 'utf8');
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const FOCUSABLE = new Set(['a', 'button', 'select', 'input', 'textarea', 'summary']);

function attrs(raw) {
  const out = {};
  for (const m of raw.matchAll(/([^\s=/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)) {
    out[m[1].toLowerCase()] = m[2] === undefined ? '' : m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

// Flat element list with parent links, enough for ordering and nesting checks.
function parse(html) {
  const nodes = [];
  const stack = [];
  const markup = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  for (const m of markup.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)) {
    const [, closing, rawName, rawAttrs] = m;
    const name = rawName.toLowerCase();
    if (closing) {
      while (stack.length && stack[stack.length - 1].name !== name) stack.pop();
      stack.pop();
      continue;
    }
    const node = { name, attrs: attrs(rawAttrs), parent: stack[stack.length - 1] || null, index: nodes.length };
    nodes.push(node);
    if (!VOID.has(name) && !rawAttrs.trim().endsWith('/')) stack.push(node);
  }
  return nodes;
}

const NODES = parse(HTML);
const byId = (id) => NODES.filter((node) => node.attrs.id === id);
const one = (id) => {
  const found = byId(id);
  assert.equal(found.length, 1, `#${id} must appear exactly once`);
  return found[0];
};
const inside = (node, ancestor) => {
  for (let p = node.parent; p; p = p.parent) if (p === ancestor) return true;
  return false;
};
const children = (parent) => NODES.filter((node) => node.parent === parent);

test('pick-lock detail sits after the status and before the shipment label, in the same panel', () => {
  const body = one('receiving-horizon-body');
  const status = one('receiving-horizon-status');
  const pick = one('pick-lock');
  const label = NODES.filter((n) => n.name === 'label' && n.attrs.for === 'receiving-horizon-shipment');
  assert.equal(label.length, 1, 'exactly one label for the shipment select');
  const select = one('receiving-horizon-shipment');
  for (const node of [status, pick, label[0], select]) assert.equal(node.parent, body, 'direct child of the panel body');
  const order = children(body);
  const at = (node) => order.indexOf(node);
  assert.ok(at(status) < at(pick), 'detail after the status line');
  assert.ok(at(pick) < at(label[0]), 'detail before the shipment label');
  assert.equal(at(pick), at(status) + 1, 'nothing between status and detail');
});

test('label stays directly before its select', () => {
  const body = one('receiving-horizon-body');
  const order = children(body);
  const label = order.find((n) => n.name === 'label' && n.attrs.for === 'receiving-horizon-shipment');
  const select = one('receiving-horizon-shipment');
  assert.equal(select.name, 'select');
  assert.equal(order.indexOf(select), order.indexOf(label) + 1, 'no element between label and select');
  assert.ok(!inside(one('pick-lock'), label), 'detail is not nested in the label');
});

test('detail is collapsed and hidden by default, with its toggle and its own download', () => {
  const pick = one('pick-lock');
  assert.equal(pick.name, 'details');
  assert.ok('hidden' in pick.attrs, 'hidden until the proof is verified');
  assert.ok(!('open' in pick.attrs), 'collapsed by default');
  const first = children(pick)[0];
  assert.equal(first.name, 'summary');
  assert.equal(first.attrs.id, 'pick-lock-toggle');
  const download = one('pick-lock-download');
  assert.ok(inside(download, pick));
  assert.equal(download.attrs.href, '/api/pick-lock');
  assert.ok('download' in download.attrs && 'hidden' in download.attrs);
});

test('receiving panel keeps its toggle, opening and download', () => {
  const panel = one('receiving-horizon');
  assert.equal(panel.name, 'details');
  assert.ok(!('open' in panel.attrs));
  assert.equal(children(panel)[0].attrs.id, 'receiving-horizon-toggle');
  const download = one('receiving-horizon-download');
  assert.ok(inside(download, one('receiving-horizon-body')));
  assert.equal(download.attrs.href, '/api/receiving-horizon');
  assert.ok('download' in download.attrs);
  for (const id of ['receiving-horizon-lines', 'receiving-horizon-fallback', 'pick-lock-note', 'pick-lock-compare',
    'pick-lock-rules', 'pick-lock-caveat', 'arrival-example', 'lot-rule']) one(id);
});

test('keyboard path: one Tab from the panel toggle reaches the detail, the select costs one more', () => {
  const toggle = one('receiving-horizon-toggle');
  const panel = one('receiving-horizon');
  const pick = one('pick-lock');
  // Focus order inside the opened panel, with the proof verified (detail shown, its body collapsed).
  const stops = NODES.filter((n) => inside(n, panel) && n.index > toggle.index && FOCUSABLE.has(n.name)
    && !(inside(n, pick) && n.name !== 'summary')
    && !(n.name === 'a' && 'hidden' in n.attrs));
  assert.equal(stops[0].attrs.id, 'pick-lock-toggle', 'first Tab reaches the detail');
  assert.equal(stops[1].attrs.id, 'receiving-horizon-shipment', 'second Tab reaches the shipment select');
});
