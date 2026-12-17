/* Offline Node tests verifying order vs physical-basket units in judge-demo/review.js & stress.js across 4 locales. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const root = path.join(__dirname, "../judge-demo");
const reviewSrc = fs.readFileSync(path.join(root, "review.js"), "utf-8");
const stressSrc = fs.readFileSync(path.join(root, "stress.js"), "utf-8");
const caseRaw = fs.readFileSync(path.join(root, "case.json"));
const pairedRaw = fs.readFileSync(path.join(root, "receipts/paired-promises.json"));
const stressRaw = fs.readFileSync(path.join(root, "stress.json"));
const stressData = JSON.parse(stressRaw.toString("utf-8"));

function makeElement(tag, doc, id = "") {
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    className: "",
    textContent: "",
    value: "",
    href: "",
    download: "",
    title: "",
    htmlFor: "",
    dateTime: "",
    type: "",
    hidden: false,
    open: false,
    tabIndex: 0,
    dataset: {},
    children: [],
    childNodes: [],
    options: [],
    parentNode: null,
    ownerDocument: doc,
    get firstChild() { return this.childNodes[0] || null; },
    removeAttribute(k) { attrs.delete(k); },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) {
      if (k === "href") return this.href || attrs.get(k) || "";
      if (k === "download") return this.download || attrs.get(k) || "";
      return attrs.get(k);
    },
    appendChild(child) {
      if (typeof child === "string") child = { nodeType: 3, textContent: child };
      child.parentNode = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
      if (child.nodeType === 1) this.children.unshift(child);
      return child;
    },
    removeChild(child) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) this.childNodes.splice(i, 1);
      const j = this.children.indexOf(child);
      if (j >= 0) this.children.splice(j, 1);
      child.parentNode = null;
      return child;
    },
    append(...items) {
      for (const item of items) this.appendChild(item);
    },
    replaceChildren(...items) {
      this.childNodes = [];
      this.children = [];
      for (const item of items) this.appendChild(item);
    },
    add(opt) {
      this.options.push(opt);
      this.appendChild(opt);
    },
    remove(idx) {
      this.options.splice(idx, 1);
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch(ev, payload = {}) {
      for (const fn of listeners.get(ev) || []) fn(payload);
    },
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => c.contains && c.contains(other));
    },
    closest() { return null; },
    focus() {},
    querySelector(sel) {
      const match = (n) => {
        if (sel === ":scope > summary") return this.children.includes(n) && n.tagName === "SUMMARY";
        if (sel === ":scope > div.stress-ids") return this.children.includes(n) && n.tagName === "DIV" && n.className === "stress-ids";
        if (sel === "label[for=stress-choice]") return n.tagName === "LABEL" && n.htmlFor === "stress-choice";
        if (sel === "select#stress-choice") return n.tagName === "SELECT" && n.id === "stress-choice";
        if (sel === ".stress-result strong.stress-count") return n.tagName === "STRONG" && n.className === "stress-count";
        if (sel === "p.stress-target") return n.tagName === "P" && n.className === "stress-target";
        if (sel === "p.stress-impact") return n.tagName === "P" && n.className === "stress-impact";
        if (sel === "p.stress-refill") return n.tagName === "P" && n.className === "stress-refill";
        if (sel === "p.stress-condition") return n.tagName === "P" && n.className === "stress-condition";
        if (sel === ".stress-removed") return n.className === "stress-removed";
        return false;
      };
      const stack = [...this.children];
      while (stack.length) {
        const cur = stack.shift();
        if (match(cur)) return cur;
        stack.push(...cur.children);
      }
      return null;
    },
  };
  return el;
}

function collectText(node) {
  if (!node || node.hidden) return "";
  if (node.nodeType === 3) return node.textContent || "";
  const own = node.textContent || "";
  const kids = (node.childNodes || []).map(collectText).filter(Boolean).join(" ");
  return [own, kids].filter(Boolean).join(" ");
}

async function bootJudgeDemo({ lang = "en", pairedMode = "valid", script = reviewSrc } = {}) {
  const byId = new Map();
  const doc = {
    documentElement: { lang },
    title: "",
    activeElement: null,
    readyState: "complete",
    createElement(tag) { return makeElement(tag, doc); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
    getElementById(id) {
      if (!byId.has(id)) {
        const tag = id === "lang-select" ? "select" : id === "paired-download" || id === "receipt-download" ? "a" : "div";
        const el = makeElement(tag, doc, id);
        if (id === "paired-download") {
          el.href = "./receipts/paired-promises.json";
          el.download = "rushproof-paired-promises.json";
        }
        byId.set(id, el);
      }
      return byId.get(id);
    },
    addEventListener() {},
  };

  const fetchMock = async (url) => {
    if (url === "./case.json") {
      return { ok: true, json: async () => JSON.parse(caseRaw.toString("utf-8")) };
    }
    if (url === "./receipts/paired-promises.json") {
      if (pairedMode === "missing") return { ok: false, status: 404 };
      if (pairedMode === "tampered") {
        const bad = Buffer.concat([pairedRaw, Buffer.from(" ")]);
        return { ok: true, arrayBuffer: async () => new Uint8Array(bad).buffer };
      }
      return { ok: true, arrayBuffer: async () => new Uint8Array(pairedRaw).buffer };
    }
    if (url === "./stress.json") {
      return { ok: true, arrayBuffer: async () => new Uint8Array(stressRaw).buffer };
    }
    return { ok: false, status: 404 };
  };

  const ctx = vm.createContext({
    document: doc,
    location: { hash: "" },
    navigator: { language: lang, languages: [lang] },
    crypto: webcrypto,
    fetch: fetchMock,
    TextDecoder, Blob, URL,
    Intl,
    console,
    addEventListener() {},
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;

  vm.runInContext(stressSrc, ctx, { filename: "stress.js" });
  vm.runInContext(script, ctx, { filename: "review.js" });
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 15));
    if (pairedMode !== "valid" || !doc.getElementById("paired-plan").hidden) break;
  }
  return { ctx, doc, byId };
}

test("strict paired plan shows +5 orders / +10 physical baskets, 131/261 vs 126/251, 123/126 and 48 component units across 4 locales", async () => {
  const { doc } = await bootJudgeDemo({ lang: "en", pairedMode: "valid" });
  const langSelect = doc.getElementById("lang-select");

  const expectations = {
    en: {
      title: /131 orders/,
      noTitleBasket: /basket/i,
      preview: /\+5 orders by Jan 25 vs FEFO, 71 vs 72 due by Dec 20 · 3\u00a0promises left out \(123\/126 kept\).*\+10 physical baskets.*48 fewer at-risk component units/,
      outcome: /131 orders \(261 physical baskets\) vs 126 \(251\).*123\/126.*\(121 in the original plan\).*48 fewer at-risk component units/,
      target: /22 Dec order/,
      prov: /complete orders.*96 orders/,
    },
    "pt-BR": {
      title: /131 pedidos/,
      noTitleBasket: /cesta/i,
      preview: /\+5 pedidos até 25 de jan\. vs FEFO, 71 contra 72 com prazo até 20 de dez\. · 3\u00a0promessas de fora \(123\/126 mantidas\).*\+10 cestas físicas.*−48 unidades de componentes em risco/,
      outcome: /131 pedidos \(261 cestas f\u00edsicas\) vs 126 \(251\).*123\/126.*\(121 no plano original\).*48 unidades de componentes a menos em risco/,
      target: /pedido de 22\/12/,
      prov: /pedidos completos.*96 pedidos/,
    },
    es: {
      title: /131 pedidos/,
      noTitleBasket: /cesta/i,
      preview: /\+5 pedidos hasta el 25 ene vs FEFO, 71 contra 72 con plazo hasta el 20 dic · 3\u00a0promesas fuera \(123\/126 cubiertas\).*\+10 cestas físicas.*−48 unidades de componentes en riesgo/,
      outcome: /131 pedidos \(261 cestas f\u00edsicas\) vs 126 \(251\).*123\/126.*\(121 en el plan original\).*48 unidades de componentes menos en riesgo/,
      target: /pedido del 22\/12/,
      prov: /pedidos completos.*96 pedidos/,
    },
    "zh-Hans": {
      title: /131 \u7b14\u8ba2\u5355/,
      noTitleBasket: /\u793c\u7bee/,
      preview: /截至 1月25日 较 FEFO \+5 笔订单（截至 12月20日 到期：71 对 72），3 项承诺未纳入（保留 123\/126）.*\+10 个实体礼篮.*少 48 件风险组件/,
      outcome: /131 \u7b14\u8ba2\u5355\uff08261 \u4e2a\u5b9e\u4f53\u793c\u7bee\uff09\u5bf9\u6bd4 FEFO 126 \u7b14\uff08251 \u4e2a\uff09.*123\/126.*48 \u4ef6\u98ce\u9669\u7ec4\u4ef6/,
      target: /12 \u6708 22 \u65e5\u7684\u8ba2\u5355/,
      prov: /\u5b8c\u6574\u8ba2\u5355.*96 \u7b14\u8ba2\u5355/,
    },
  };

  for (const [loc, exp] of Object.entries(expectations)) {
    langSelect.value = loc;
    langSelect.dispatch("change", { target: langSelect });

    const panel = doc.getElementById("paired-plan");
    assert.equal(panel.hidden, false, `paired panel must be visible on strict for ${loc}`);

    const title = doc.getElementById("paired-title").textContent;
    const preview = doc.getElementById("paired-preview").textContent;
    const outcome = doc.getElementById("paired-outcome").textContent;
    const target = doc.getElementById("paired-target").textContent;
    const prov = collectText(doc.getElementById("provenance-list"));

    assert.match(title, exp.title);
    assert.doesNotMatch(title, exp.noTitleBasket);
    assert.match(preview, exp.preview);
    // A promise excluded from this plan is not an observed delivery failure.
    assert.doesNotMatch(preview, /unmet|delayed|failed|falha|atraso|incumpl|SKU|种|延误|未履行/i);
    assert.doesNotMatch(preview, /[{}]/);
    assert.match(outcome, exp.outcome);
    assert.match(target, exp.target);
    // These are a subset of shared orders, not another quantity to add.
    const { protected_count, alternative } = JSON.parse(pairedRaw);
    const subset = {
      en: "The 123 orders kept include all 96 protected in this simulation.",
      "pt-BR": "Os 123 pedidos mantidos incluem os 96 protegidos na simulação.",
      es: "Los 123 pedidos que se mantienen incluyen los 96 protegidos en la simulación.",
      "zh-Hans": "保留的 123 笔订单包含模拟中受保护的全部 96 笔订单。",
    };
    assert.ok(target.includes(subset[loc]), loc + ": keep the protected orders in context");
    assert.ok(target.includes(String(protected_count)));
    assert.ok(target.includes(String(alternative.kept_fefo)));
    assert.doesNotMatch(target, /[{}]|undefined/);
    assert.doesNotMatch(target, exp.noTitleBasket);
    assert.match(prov, exp.prov);
    assert.doesNotMatch(title + preview + outcome + target, /\u2014/);
  }
});

test("physical basket constants never appear on inclusive policy or without verified paired receipt", async () => {
  // 1. Inclusive tab hides paired panel and omits 261/251/+10
  const { doc } = await bootJudgeDemo({ lang: "pt-BR", pairedMode: "valid" });
  const tabs = doc.getElementById("policy-tablist").children;
  const inclusiveTab = tabs.find((b) => b.id === "tab-inclusive");
  assert.ok(inclusiveTab);
  inclusiveTab.dispatch("click");
  assert.equal(doc.getElementById("paired-plan").hidden, true);
  const inclusiveMain = [
    doc.getElementById("policy-takeaway").textContent,
    doc.getElementById("protected-note").textContent,
    collectText(doc.getElementById("provenance-list")),
  ].join(" ");
  assert.doesNotMatch(inclusiveMain, /\b(261|251)\b|\+10/);

  // 2. Missing paired receipt -> paired panel stays hidden, no 261/251/+10 anywhere
  for (const mode of ["missing", "tampered"]) {
    const { doc: d2 } = await bootJudgeDemo({ lang: "en", pairedMode: mode });
    assert.equal(d2.getElementById("paired-plan").hidden, true);
    const origText = [
      d2.getElementById("policy-takeaway").textContent,
      d2.getElementById("protected-note").textContent,
      collectText(d2.getElementById("provenance-list")),
    ].join(" ");
    assert.doesNotMatch(origText, /\b(261|251)\b|\+10|basket/i);
  }
});

test("stress.js uses orders (never baskets) across all 5 cases and 4 locales", async () => {
  const { ctx, doc } = await bootJudgeDemo({ lang: "en", pairedMode: "valid" });
  const host = doc.getElementById("shipment-stress");
  const { receipt, alternative } = JSON.parse(pairedRaw);
  const allocations = alternative.allocations.filter(row => row.lot_id === receipt.id);
  const affected = new Set(allocations.map(row => row.order_id)).size;
  const used = allocations.reduce((sum, row) => sum + row.quantity, 0);
  assert.equal(used, stressData.cases[1].quantity);
  assert.equal(receipt.sku, "PART001");

  for (const loc of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ok = ctx.window.renderShipmentStress(host, loc, stressData);
    assert.equal(ok, true);
    assert.equal(host.hidden, false);
    const select = host.querySelector("select#stress-choice");
    for (let i = 0; i < stressData.cases.length; i += 1) {
      select.value = String(i);
      select.dispatch("change");
      const rendered = collectText(host);
      assert.doesNotMatch(rendered, /basket|cesta|\u793c\u7bee|\u2014/i, `found basket/em-dash in stress (${loc} case ${i}): ${rendered}`);
      const explanation = host.querySelector("p.stress-target").textContent;
      assert.equal(/75.*PART001.*74.*130/.test(explanation), i < 2);
      if (i < 2) {
        assert.equal(stressData.cases[i].target, true);
        assert.ok(explanation.includes(String(affected)));
        assert.ok(explanation.includes(String(used)));
        assert.doesNotMatch(explanation, /dispatch|envios|despachos|发货/i);
      }
      if (i === 0) assert.match(rendered, /75 .*PART001|75 \u4ef6 PART001/);
    }
  }
});

test("no threshold when the 74-unit scenario has a different expiry or outcome", async () => {
  const { ctx, doc } = await bootJudgeDemo({ lang: "en", pairedMode: "valid" });
  const host = doc.getElementById("shipment-stress");
  for (const variant of [{ expiry: "2027-01-12" }, { kept: 131, conditional: 131, removed: [] }, { quantity: 73 }]) {
    const data = JSON.parse(JSON.stringify(stressData));
    Object.assign(data.cases[2], variant);
    assert.equal(ctx.window.renderShipmentStress(host, "en", data), true);
    assert.doesNotMatch(host.querySelector("p.stress-target").textContent, /PART001/);
  }
});

test("strict risk card and takeaway name the original plan in 4 locales, apart from the paired plan's 48", async () => {
  const { doc } = await bootJudgeDemo({ lang: "en", pairedMode: "valid" });
  const langSelect = doc.getElementById("lang-select");
  const expectations = {
    en: {unit: "original plan vs FEFO", takeaway: /^Original plan: 131 orders vs 126 with FEFO \(-22 units at risk\)/},
    "pt-BR": {unit: "plano original vs FEFO", takeaway: /^Plano original: 131 pedidos contra 126 do FEFO \(-22 unidades em risco\)/},
    es: {unit: "plan original vs FEFO", takeaway: /^Plan original: 131 pedidos frente a 126 con FEFO \(-22 unidades en riesgo\)/},
    "zh-Hans": {unit: "原方案较 FEFO", takeaway: /^原方案：完成 131 笔订单，FEFO 完成 126 笔（风险件数 -22）/},
  };
  for (const [loc, exp] of Object.entries(expectations)) {
    langSelect.value = loc;
    langSelect.dispatch("change", { target: langSelect });
    assert.equal(doc.getElementById("val-risk").textContent, "-22", loc);
    assert.equal(doc.getElementById("unit-risk").textContent, exp.unit, loc);
    const takeaway = doc.getElementById("policy-takeaway").textContent;
    assert.match(takeaway, exp.takeaway, loc);
    assert.doesNotMatch(takeaway, /48/, loc);
    // The paired plan keeps its own 48 in its own panel.
    assert.match(doc.getElementById("paired-outcome").textContent, /48/, loc);
    assert.doesNotMatch(doc.getElementById("paired-outcome").textContent, /-22|22 (fewer|unidades|件)/, loc);
    assert.doesNotMatch(takeaway + exp.unit, /[—;]/, loc);
  }
});

test("inclusive ties refer to order counts, not physical volume, in each language", async () => {
  const cases = {
    en: /^Same order count/,
    "pt-BR": /^Empate em número de pedidos/,
    es: /^Un empate en número de pedidos/,
    "zh-Hans": /^订单数相同/,
  };
  for (const [lang, label] of Object.entries(cases)) {
    const { doc } = await bootJudgeDemo({ lang, pairedMode: "valid" });
    doc.getElementById("policy-tablist").children.find(b => b.id === "tab-inclusive").dispatch("click");
    const text = doc.getElementById("policy-takeaway").textContent;
    assert.match(text, label, lang);
    assert.equal(text.match(/144/g)?.length, 2, lang);
    assert.doesNotMatch(text, /volume|volumen|总量持平/i, lang);
  }
});

test("inclusive keeps its risk unit and takeaway, and strict keeps the label without a verified paired receipt", async () => {
  const { doc } = await bootJudgeDemo({ lang: "en", pairedMode: "valid" });
  const inclusiveTab = doc.getElementById("policy-tablist").children.find((b) => b.id === "tab-inclusive");
  inclusiveTab.dispatch("click");
  assert.equal(doc.getElementById("unit-risk").textContent, "vs FEFO");
  const inclusive = doc.getElementById("policy-takeaway").textContent;
  assert.match(inclusive, /^Same order count \(144 vs 144/);
  assert.doesNotMatch(inclusive, /original plan/i);
  const strictTab = doc.getElementById("policy-tablist").children.find((b) => b.id === "tab-strict");
  strictTab.dispatch("click");
  assert.equal(doc.getElementById("unit-risk").textContent, "original plan vs FEFO", "label returns with the strict tab");

  for (const mode of ["missing", "tampered"]) {
    const { doc: d2 } = await bootJudgeDemo({ lang: "en", pairedMode: mode });
    assert.equal(d2.getElementById("paired-plan").hidden, true, mode);
    assert.equal(d2.getElementById("unit-risk").textContent, "original plan vs FEFO", mode);
    assert.match(d2.getElementById("policy-takeaway").textContent, /^Original plan: 131 orders/, mode);
  }
});

// IS50-RETOMADA-0005 (Front A): paired-restored pairs each localized date with the 8-char short code
// extracted from restored_fefo in the SHA-verified receipt (never hardcoded), across all 4 locales,
// without confusing with excluded FEFO orders or breaking policy switching.
test("IS50-RETOMADA-0005: paired-restored binds localized dates to restored_fefo 8-char codes in 4 locales without excluded IDs and respects policy switch", async () => {
  const pairedJson = JSON.parse(pairedRaw.toString("utf-8"));
  const expectedPairs = pairedJson.alternative.restored_fefo.map(({ id, ship_by }) => ({
    id,
    short: id.slice(0, 8),
    ship_by,
  }));
  const excludedCodes = ["5dd8951b", "b6e91426", "f43b0052"];

  const { doc } = await bootJudgeDemo({ lang: "en", pairedMode: "valid" });
  const langSelect = doc.getElementById("lang-select");
  const restoredEl = doc.getElementById("paired-restored");

  for (const loc of ["en", "pt-BR", "es", "zh-Hans"]) {
    langSelect.value = loc;
    langSelect.dispatch("change", { target: langSelect });

    assert.equal(doc.getElementById("paired-plan").hidden, false, loc);
    assert.equal(restoredEl.childNodes.length, expectedPairs.length,
      `${loc}: must use flex gap without loose separator text nodes`);
    const items = restoredEl.children.filter((n) => n.tagName === "SPAN" && n.className.includes("paired-restored-item"));
    assert.equal(items.length, expectedPairs.length, `${loc}: must render one atomic span per restored_fefo entry`);

    for (let i = 0; i < expectedPairs.length; i += 1) {
      const pair = expectedPairs[i];
      const expectedDate = new Intl.DateTimeFormat(loc, {
        day: "numeric", month: "short", timeZone: "UTC",
      }).format(new Date(pair.ship_by));
      const dateNode = items[i].children.find((c) => c.tagName === "SPAN" && c.className.includes("paired-restored-date"));
      assert.ok(dateNode, `${loc}[${i}]: date must render in its own element inside the atomic column group`);
      assert.equal(dateNode.textContent, expectedDate, `${loc}[${i}]: expected localized date "${expectedDate}"`);
      const itemText = collectText(items[i]);
      assert.ok(itemText.includes(expectedDate), `${loc}[${i}]: expected localized date "${expectedDate}" in "${itemText}"`);
      assert.ok(itemText.includes(pair.short), `${loc}[${i}]: expected restored code "${pair.short}" in "${itemText}"`);
      const codeNode = items[i].children.find((c) => c.tagName === "CODE");
      assert.ok(codeNode, `${loc}[${i}]: short code must render inside a non-interactive <code> element`);
      assert.equal(codeNode.textContent, pair.short, `${loc}[${i}]: code text must be first 8 chars of restored_fefo id`);
      assert.equal(codeNode.title, pair.id, `${loc}[${i}]: code title preserves full UUID`);
      // No interactive controls (<a> or <button>) inside paired-restored.
      assert.equal(items[i].children.some((c) => c.tagName === "A" || c.tagName === "BUTTON"), false, loc);
    }

    const fullText = collectText(restoredEl);
    for (const ex of excludedCodes) {
      assert.equal(fullText.includes(ex), false, `${loc}: excluded FEFO code ${ex} must never appear in paired-restored`);
    }
  }

  // Policy switch: inclusive hides paired-plan; returning to strict restores paired-restored cleanly.
  const tabs = doc.getElementById("policy-tablist").children;
  tabs.find((b) => b.id === "tab-inclusive").dispatch("click");
  assert.equal(doc.getElementById("paired-plan").hidden, true, "inclusive hides paired-plan");
  tabs.find((b) => b.id === "tab-strict").dispatch("click");
  assert.equal(doc.getElementById("paired-plan").hidden, false, "strict restores paired-plan");
  assert.ok(collectText(restoredEl).includes(expectedPairs[0].short), "strict keeps restored_fefo code after tab round-trip");
});

test("strict paired trace shows the dated PART004 switch, never for a missing or altered plan", async () => {
  const rows = JSON.parse(pairedRaw).alternative.allocations;
  for (const [lang, label] of [["en", "lot"], ["pt-BR", "lote"], ["es", "lote"], ["zh-Hans", "批次"]]) {
    const { doc } = await bootJudgeDemo({ lang });
    const box = doc.getElementById("paired-lot-switch");
    assert.equal(box.hidden, false);
    assert.equal(box.open, true, "the lot switch loads open inside the paired plan (Rafael 17/12: no card inside a card)");
    assert.ok(doc.getElementById("lot-question").textContent.includes(label));
    const why = doc.getElementById("lot-reason").textContent;
    assert.match(why, /21/);
    assert.ok(why.includes(rows[113].lot_id.slice(0, 8)));
    const labels = { en: ["First lot", "Other lot"], "pt-BR": ["Primeiro lote", "Outro lote"], es: ["Primer lote", "Otro lote"], "zh-Hans": ["原批次", "另一批次"] };
    for (const [index, days, id] of [[113, 22, "lot-first"], [140, 31, "lot-next"]]) {
      const text = doc.getElementById(id).textContent;
      for (const field of ["order_id", "lot_id"]) assert.ok(text.includes(rows[index][field].slice(0, 8)));
      assert.ok(text.includes(labels[lang][index === 113 ? 0 : 1]));
      assert.ok(text.includes(String(days)));
      assert.ok(text.includes(String(rows[index].quantity)));
    }
    box.open = true;
    doc.getElementById("policy-tablist").children.find(b => b.id === "tab-inclusive").dispatch("click");
    assert.equal(box.hidden, true);
    assert.equal(box.open, false);
  }
  for (const pairedMode of ["missing", "tampered"]) {
    const { doc } = await bootJudgeDemo({ pairedMode });
    assert.equal(doc.getElementById("paired-plan").hidden, true);
    assert.equal(doc.getElementById("lot-first").textContent, "");
  }
});

test("a stale expiry or snapshot suppresses the illustration without hiding the verified plan", async () => {
  for (const [current, updated] of [
    ['expiry: "2027-01-04"', 'expiry: "2027-01-05"'],
    ['pairedPlan.snapshot_sha256 !== "c8b3', 'pairedPlan.snapshot_sha256 !== "08b3'],
    ['PAIRED_RECEIPT_SHA256 !== "36e5', 'PAIRED_RECEIPT_SHA256 !== "26e5'],
  ]) {
    assert.ok(reviewSrc.includes(current));
    const { doc } = await bootJudgeDemo({ script: reviewSrc.replace(current, updated) });
    const box = doc.getElementById("paired-lot-switch");
    assert.equal(doc.getElementById("paired-plan").hidden, false);
    assert.equal(box.hidden, true);
    assert.equal(box.getAttribute("data-reason"), "trail-stale");
    assert.equal(doc.getElementById("lot-reason").textContent, "");
  }
});

test("a delayed open event preserves keyboard focus on the receipt, but still frames the summary on normal open", async () => {
  const { ctx, doc } = await bootJudgeDemo();
  const panel = doc.getElementById("paired-plan");
  const heading = doc.getElementById("paired-heading");
  const receipt = doc.getElementById("paired-download");
  panel.append(heading, receipt);
  panel.open = true;
  ctx.innerHeight = 720;
  doc.getElementById("paired-outcome").getBoundingClientRect = () => ({ bottom: 1300 });
  let jumps = 0;
  heading.scrollIntoView = () => { jumps++; };
  doc.activeElement = heading;
  panel.dispatch("toggle");
  assert.equal(jumps, 1);
  doc.activeElement = receipt;
  panel.dispatch("toggle");
  assert.equal(jumps, 1, "the browser has already scrolled the focused link into view");
  doc.activeElement = doc.getElementById("verify-evidence-btn");
  panel.dispatch("toggle");
  assert.equal(jumps, 1, "Shift+Tab already moved focus above the panel");
  doc.body = doc.createElement("body");
  doc.activeElement = doc.body;
  panel.dispatch("toggle");
  assert.equal(jumps, 2, "an unfocused pointer opening still frames the summary");
});
