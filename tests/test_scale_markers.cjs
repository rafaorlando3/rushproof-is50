"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const briefCss = fs.readFileSync(path.join(root, "operator/brief.css"), "utf8");
const recoveryCss = fs.readFileSync(path.join(root, "operator/recovery.css"), "utf8");
const summarySrc = fs.readFileSync(path.join(root, "operator/triage-summary.js"), "utf8");
const messagesSrc = fs.readFileSync(path.join(root, "operator/messages.js"), "utf8");

function loadRenderCompare(lang = "en") {
  const msgSandbox = { globalThis: {} };
  vm.runInNewContext(messagesSrc, msgSandbox);
  const dict = msgSandbox.globalThis.HolidayRushMessages;
  const idx = { en: -1, "pt-BR": 0, es: 1, "zh-Hans": 2 }[lang];
  const translator = () => ({
    text(source) {
      if (lang === "en") return source;
      return dict[source]?.[idx] || source;
    },
  });

  function makeNode(tag) {
    const attrs = new Map();
    return {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      hidden: false,
      style: {},
      dataset: {},
      children: [],
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = nodes; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      findAll(pred, out = []) {
        if (pred(this)) out.push(this);
        for (const c of this.children) if (c && typeof c === "object") c.findAll(pred, out);
        return out;
      },
    };
  }

  const start = summarySrc.indexOf("  function renderCompare(figure, totals, riskDelta) {");
  const end = summarySrc.indexOf("\n  function mountRecoveryBrief()", start);
  assert.ok(start > 0 && end > start, "renderCompare must exist in triage-summary.js");
  const fnBody = summarySrc.slice(start, end);

  const ctx = {
    page: { createElement: (tag) => makeNode(tag) },
    translator,
    element(tag, className, label) {
      const n = makeNode(tag);
      if (className) n.className = className;
      if (label) n.textContent = translator().text(label);
      return n;
    },
  };
  vm.runInNewContext(`${fnBody}\nthis.renderCompare = renderCompare;`, ctx);
  return { renderCompare: ctx.renderCompare, makeNode };
}

// A zero baseline makes the former broken-axis assertions obsolete.
for (const [fefo, plan] of [[126,131],[144,144],[3,5],[4,4],[140,143],[5,3],[0,0],[0,5]]) {
 test("V2: independent zero baseline, totals, risk and net for "+fefo+" / "+plan, () => {
  for (const lang of ["en","pt-BR","es","zh-Hans"]) {
    const {renderCompare,makeNode}=loadRenderCompare(lang);
    const fig=makeNode("figure");
    const gain=plan-fefo;
    renderCompare(fig,{fefo,plan,gain},"-80");
    const nodes=cls=>fig.findAll(n=>n.className===cls);
    assert.equal(fig.hidden,false);
    assert.equal(nodes("rp-cmp-break").length,0);
    assert.deepEqual(nodes("rp-compare-name").map(n=>n.textContent),["FEFO","RushProof"]);
    const unit=lang==="en"?"orders":lang==="zh-Hans"?"个订单":"pedidos";
    assert.deepEqual(nodes("rp-amount").map(n=>n.textContent),[fefo,plan].map(n=>n+" "+unit));
    const bars=nodes("rp-fill").map(n=>parseFloat(n.style.width));
    assert.equal(bars.length,2);
    for (const [i,n] of [fefo,plan].entries()) {
     assert.ok(Math.abs(bars[i] - n*100/Math.max(fefo,plan,1))<.001);
     assert.equal(nodes("rp-rail")[i].getAttribute("aria-hidden"),"true");
    }
    const sign=gain<=0?"":lang==="zh-Hans"?"多 ":"+";
    assert.equal(nodes("rp-net")[0].textContent,sign+gain+" "+unit);
    assert.match(nodes("rp-chip rp-chip-accent")[0].textContent,/80/);
    renderCompare(fig,null,null);
    assert.equal(fig.hidden,true);
    assert.equal(nodes("rp-amount").length,0);
  }
 });
}

test("IS50-ESCALA-1526: brief.css uses circle/square markers only on truncated axes and recovery.css compacts narrow 320px/200% values without shrinking type", () => {
  // Truncated-axis markers in brief.css
  assert.match(briefCss, /\.rp-cmp:has\(\.rp-cmp-break\)\s+\.rp-cmp-bar::after\s*\{[^}]*border-radius:\s*50%/s);
  assert.match(briefCss, /\.rp-cmp:has\(\.rp-cmp-break\)\s+\.rp-cmp-bar-plan::after\s*\{[^}]*border-radius:\s*3px/s);
  assert.match(briefCss, /@media\s*\(forced-colors:\s*active\)[\s\S]*\.rp-cmp:has\(\.rp-cmp-break\)\s+\.rp-cmp-bar::after/);
  // True zero-origin filled bars remain intact
  assert.match(briefCss, /\.rp-cmp-bar-fefo\s*\{\s*background:\s*var\(--rp-ink-soft/);
  assert.match(briefCss, /\.rp-cmp-bar-plan\s*\{\s*background:\s*var\(--rp-accent/);

  // Compact narrow layout in recovery.css without font-size reduction
  const narrowBlock = recoveryCss.match(/@container\s*\(max-width:\s*13rem\)\s*\{\s*#recovery-compare\s+\.rp-cmp:has\(\.rp-cmp-short\)[\s\S]*?\n\}/);
  assert.ok(narrowBlock, "narrow @container (max-width: 13rem) compact grid rule must exist in recovery.css");
  assert.match(narrowBlock[0], /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+max-content/);
  assert.match(narrowBlock[0], /\.rp-cmp-long\s*\{\s*display:\s*none;\s*\}/);
  assert.match(narrowBlock[0], /\.rp-cmp-short\s*\{\s*display:\s*inline;\s*\}/);
  assert.doesNotMatch(narrowBlock[0], /font-size|transform:\s*scale/i, "must never shrink font size");
});
