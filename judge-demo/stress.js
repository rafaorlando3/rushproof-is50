/* RushProof · shipment stress detail (Claude, IS50-ROBUSTEZ-UX-1645).
 * window.renderShipmentStress(host, locale, data, receipt) fills <details id="shipment-stress" hidden>.
 * Simulated cases only: strict rule (more than 21 days at dispatch), expiry not confirmed in SCO.
 * No fetch, no innerHTML, no CSS. Keeps the chosen case and the open state across language changes.
 * Returns true when rendered; on invalid input it leaves the host hidden and returns false. */
(function () {
  "use strict";

  const TARGET = "50e1fd5c";

  const COPY = {
    "en": {
      "summary": "What if the shipment changes?",
      "label": "Simulated units and expiry",
      "option": "{qty} · {exp}",
      "count": "{kept} of {total} orders still covered",
      "targetKept": "Keep the 22 Dec order ({id}).",
      "targetHeld": "Hold {lost} orders, including {id} (22 Dec). This shipment only covers dispatch through {last}.",
      "fefo": "Keeps {kept} of {fefo} FEFO promises. Misses {dates}.",
      "fefoCond": "Of {fefo} FEFO promises, the {n}-order plan keeps {kept}. It misses {dates}.",
      "margin": "35 orders need 75 PART001 units. With 74, the plan drops to 130 orders.",
      "simulation": "Expiry unconfirmed. Check for more than 21 days at dispatch.",
      "outsideReceipt": "This scenario is outside the paired JSON.",
      "conditional": "If the other items are available, rebuild to {n} orders."
    },
    "pt-BR": {
      "summary": "E se a remessa vier diferente?",
      "label": "Unidades e validade simuladas",
      "option": "{qty} · {exp}",
      "count": "{kept} de {total} pedidos mantidos",
      "targetKept": "Mantenha o pedido de 22/12 ({id}) no plano.",
      "targetHeld": "Retenha {lost} pedidos, incluindo {id} de 22/12. A remessa só vale para envios até {last}.",
      "fefo": "Mantém {kept} de {fefo} promessas do FEFO. Ficam de fora as de {dates}.",
      "fefoCond": "O plano de {n} pedidos mantém {kept} de {fefo} promessas FEFO. Fica de fora a de {dates}.",
      "margin": "35 pedidos usam 75 unidades de PART001. Com 74, o plano cai para 130 pedidos.",
      "simulation": "Validade não confirmada. Exija mais de 21 dias no envio.",
      "outsideReceipt": "Este cenário não consta no JSON pareado.",
      "conditional": "Se os demais itens estiverem disponíveis, o plano passa a {n} pedidos."
    },
    "es": {
      "summary": "¿Y si cambia el envío?",
      "label": "Unidades y caducidad simuladas",
      "option": "{qty} · {exp}",
      "count": "Se mantienen {kept} de {total} pedidos",
      "targetKept": "Mantenga en el plan el pedido del 22/12 ({id}).",
      "targetHeld": "Retenga {lost} pedidos, incluido {id} del 22/12. El lote solo sirve para despachos hasta el {last}.",
      "fefo": "Se mantienen {kept} de {fefo} compromisos FEFO. Se pierden los del {dates}.",
      "fefoCond": "El plan de {n} pedidos conserva {kept} de {fefo} compromisos FEFO. Se pierde el del {dates}.",
      "margin": "35 pedidos usan 75 unidades de PART001. Con 74, el plan baja a 130 pedidos.",
      "simulation": "Caducidad sin confirmar. Exija más de 21 días al despachar.",
      "outsideReceipt": "Este escenario no figura en el JSON del plan pareado.",
      "conditional": "Si los demás artículos están disponibles, el plan pasa a {n} pedidos."
    },
    "zh-Hans": {
      "summary": "如果到货有变化？",
      "label": "模拟到货数量和到期日",
      "option": "{qty} 件 · {exp}",
      "count": "原计划 {total} 笔订单中保留 {kept} 笔",
      "targetKept": "12月22日的订单 {id} 仍在计划中。",
      "targetHeld": "暂缓 {lost} 笔订单，包括12月22日的 {id}。此批次最迟可在{last}发货。",
      "fefo": "保留 FEFO 的 {fefo} 项承诺中的 {kept} 项，未保留 {dates} 的承诺。",
      "fefoCond": "{n} 笔订单方案保留 FEFO 的 {fefo} 项承诺中的 {kept} 项，未保留 {dates} 的承诺。",
      "margin": "35 笔订单需要 75 件 PART001。若只有 74 件，计划只能满足 130 笔订单。",
      "simulation": "有效期未确认。发货时须剩余超过21天。",
      "outsideReceipt": "配对方案的 JSON 不包含此情景。",
      "conditional": "若其他物品仍可用，可重新安排为 {n} 笔订单。"
    }
  };

  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const SHORT_ID = /^[0-9a-f]{8}$/;
  const isCount = (v) => Number.isInteger(v) && v >= 0;
  const isDate = (v) => typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z"));

  function pickLocale(locale) {
    const raw = String(locale || "en");
    if (COPY[raw]) return raw;
    const lower = raw.toLowerCase();
    if (lower.startsWith("pt")) return "pt-BR";
    if (lower.startsWith("es")) return "es";
    if (lower.startsWith("zh")) return "zh-Hans";
    return "en";
  }

  function validCase(c) {
    return c && typeof c === "object" &&
      isCount(c.quantity) && isDate(c.expiry) && isCount(c.kept) && typeof c.target === "boolean" &&
      Array.isArray(c.removed) && c.removed.every((id) => typeof id === "string" && SHORT_ID.test(id)) &&
      isCount(c.conditional) && c.conditional >= c.kept &&
      isCount(c.fefo) && isCount(c.fefoKept) && c.fefoKept <= c.fefo &&
      Array.isArray(c.missedDates) && c.missedDates.every(isDate) &&
      c.missedDates.length === c.fefo - c.fefoKept &&
      c.target === !c.removed.includes(TARGET) && new Set(c.removed).size === c.removed.length;
  }

  function valid(data) {
    if (!data || !Array.isArray(data.cases) || data.cases.length !== 5 || !data.cases.every(validCase)) return false;
    const total = data.cases[0].kept;
    return data.cases.every((c) => c.kept <= total && c.kept + c.removed.length === total);
  }

  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (m, key) => (key in values ? String(values[key]) : m)).replace(/\.\./g, ".");

  // An order dropped from the paired plan and a missed FEFO promise are separate decisions.
  const ORDER_CHANGE_COPY = {
    "en": {
      "summary": "Which orders change?",
      "removed": "Orders removed from the {total}-order paired plan",
      "before": "FEFO promises outside the {n}-order plan",
      "beforeHold": "FEFO promises outside the {n}-order plan, without reusing items",
      "after": "Still outside the {n}-order plan if the other items are available"
    },
    "pt-BR": {
      "summary": "Quais pedidos mudam?",
      "removed": "Saem do plano pareado de {total} pedidos",
      "before": "Promessas FEFO fora do plano de {n} pedidos",
      "beforeHold": "Promessas FEFO fora do plano de {n} pedidos, sem reaproveitar itens",
      "after": "Continuam fora do plano de {n} pedidos se os demais itens estiverem disponíveis"
    },
    "es": {
      "summary": "¿Qué pedidos cambian?",
      "removed": "Salen del plan emparejado de {total} pedidos",
      "before": "Compromisos FEFO fuera del plan de {n} pedidos",
      "beforeHold": "Compromisos FEFO fuera del plan de {n} pedidos, sin reutilizar artículos",
      "after": "Siguen fuera del plan de {n} pedidos si los demás artículos están disponibles"
    },
    "zh-Hans": {
      "summary": "哪些订单有变化？",
      "removed": "移出 {total} 笔订单的配对计划",
      "before": "{n} 笔订单计划外的 FEFO 承诺",
      "beforeHold": "{n} 笔订单计划外的 FEFO 承诺（不重新使用物品）",
      "after": "若其他物品可用，{n} 笔订单计划外仍有的 FEFO 承诺"
    }
  };

  function renderOrderChanges(changes, lang, c, row) {
    if (!changes || changes.nodeType !== 1) return false;
    const doc = changes.ownerDocument;
    const copy = ORDER_CHANGE_COPY[lang] || ORDER_CHANGE_COPY.en;
    const locale = ORDER_CHANGE_COPY[lang] ? lang : "en";

    // Keep the existing summary node (focus stays on it); drop anything else except the ids box.
    let summary = changes.querySelector(":scope > summary");
    if (!summary) {
      summary = doc.createElement("summary");
      changes.insertBefore(summary, changes.firstChild);
    }
    let box = changes.querySelector(":scope > div.stress-ids");
    Array.from(changes.childNodes).forEach((node) => {
      if (node !== summary && node !== box) changes.removeChild(node);
    });
    if (!box) {
      box = doc.createElement("div");
      box.className = "stress-ids";
      changes.appendChild(box);
    }
    const clear = () => { while (box.firstChild) box.removeChild(box.firstChild); };
    const reject = () => {
      clear();
      changes.open = false;
      changes.hidden = true;
      delete changes.dataset.orderCase;
      return false;
    };

    // Validation: format first, then consistency between the case and its identities.
    const DAY = /^\d{4}-\d{2}-\d{2}$/;
    const isId = (v) => typeof v === "string" && SHORT_ID.test(v);
    const isDay = (v) => {
      if (typeof v !== "string" || !DAY.test(v)) return false;
      const d = new Date(v + "T00:00:00Z");
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
    };
    const isCount = (v) => Number.isInteger(v) && v >= 0;
    const isPairs = (list) => Array.isArray(list) &&
      list.every((p) => Array.isArray(p) && p.length === 2 && isDay(p[0]) && isId(p[1]));
    const unique = (ids) => new Set(ids).size === ids.length;

    if (!c || typeof c !== "object" || !row || typeof row !== "object") return reject();
    if (!isCount(c.quantity) || !isDay(c.expiry) || !isCount(c.kept) || !isCount(c.conditional) ||
        c.conditional < c.kept || !isCount(c.fefo) || !isCount(c.fefoKept) || c.fefoKept > c.fefo ||
        !Array.isArray(c.removed) || !c.removed.every(isId) || !unique(c.removed) ||
        !Array.isArray(c.missedDates) || !c.missedDates.every(isDay)) return reject();
    if (row.quantity !== c.quantity || row.expiry !== c.expiry) return reject();
    if (!isPairs(row.before) || !isPairs(row.after)) return reject();

    const beforeIds = row.before.map((p) => p[1]);
    const afterIds = row.after.map((p) => p[1]);
    if (!unique(beforeIds) || !unique(afterIds)) return reject();
    const beforeDay = new Map(row.before.map((p) => [p[1], p[0]]));
    const rebuilt = c.conditional > c.kept;

    // Promises still missed after rebuilding were already missed before, with the same date.
    if (!row.after.every((p) => beforeDay.get(p[1]) === p[0])) return reject();
    // Without a rebuild both lists describe the same plan.
    if (!rebuilt && afterIds.length !== beforeIds.length) return reject();
    // The final list is exactly the case's missed FEFO promises (count and dates).
    if (afterIds.length !== c.fefo - c.fefoKept) return reject();
    const sortedDays = (list) => list.slice().sort().join(",");
    if (sortedDays(row.after.map((p) => p[0])) !== sortedDays(c.missedDates)) return reject();
    // Recovered promises must fit in the baskets the rebuild adds; nothing exceeds the FEFO reference.
    if (beforeIds.length > c.fefo || beforeIds.length - afterIds.length > c.conditional - c.kept) return reject();
    // A basket removed from the paired plan is not a FEFO promise listed here.
    if (c.removed.some((id) => beforeDay.has(id))) return reject();

    // Render.
    const num = new Intl.NumberFormat(locale);
    const dayFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
    const byDay = (list) => list.slice().sort(([a, i], [b, j]) => a.localeCompare(b) || i.localeCompare(j));

    const groups = [];
    if (c.removed.length) {
      groups.push({ kind: "removed", title: fill(copy.removed, { total: num.format(c.kept + c.removed.length) }),
        items: c.removed.slice().sort().map((id) => [null, id]) });
    }
    if (beforeIds.length) {
      groups.push({ kind: "before", title: fill(rebuilt ? copy.beforeHold : copy.before, { n: num.format(c.kept) }),
        items: byDay(row.before) });
    }
    if (rebuilt && afterIds.length) {
      groups.push({ kind: "after", title: fill(copy.after, { n: num.format(c.conditional) }), items: byDay(row.after) });
    }

    const key = c.quantity + "|" + c.expiry;
    if (changes.dataset.orderCase !== key) changes.open = true;  // new case: shown open (no nested click); same case: keep the reader's choice
    changes.dataset.orderCase = key;
    summary.textContent = copy.summary;
    clear();
    if (!groups.length) {
      changes.hidden = true;
      return true;
    }
    groups.forEach((g) => {
      const section = doc.createElement("section");
      section.dataset.kind = g.kind;
      const title = doc.createElement("strong");
      title.id = "stress-ids-" + g.kind;
      title.textContent = g.title;
      const list = doc.createElement("ul");
      list.setAttribute("aria-labelledby", title.id);
      g.items.forEach((item) => {
        const li = doc.createElement("li");
        if (item[0]) {
          const time = doc.createElement("time");
          time.dateTime = item[0];
          time.textContent = dayFormat.format(new Date(item[0] + "T00:00:00Z"));
          li.append(time, doc.createTextNode(" "));
        }
        const code = doc.createElement("code");
        code.textContent = item[1];
        li.appendChild(code);
        list.appendChild(li);
      });
      section.append(title, list);
      box.appendChild(section);
    });
    changes.hidden = false;
    return true;
  }

  function build(host) {
    while (host.firstChild) host.removeChild(host.firstChild);
    const doc = host.ownerDocument;
    const summary = doc.createElement("summary");
    const body = doc.createElement("div");
    body.className = "stress-body";
    const label = doc.createElement("label");
    label.htmlFor = "stress-choice";
    const select = doc.createElement("select");
    select.id = "stress-choice";
    const result = doc.createElement("div");
    result.className = "stress-result";
    result.setAttribute("role", "status");
    const count = doc.createElement("strong");
    count.className = "stress-count";
    const target = doc.createElement("p");
    target.className = "stress-target";
    const condition = doc.createElement("p");
    condition.className = "stress-condition";
    const refill = doc.createElement("p");
    refill.className = "stress-refill";
    const impact = doc.createElement("p");
    impact.className = "stress-impact";
    const changes = doc.createElement("details");
    changes.className = "stress-removed";
    changes.append(doc.createElement("summary"));
    result.append(count, target, condition, refill, impact);
    body.append(label, select, result, changes);
    host.append(summary, body);
    return { summary, label, select, count, target, impact, condition, refill };
  }

  function nodes(host) {
    const q = (sel) => host.querySelector(sel);
    const n = { summary: q(":scope > summary"), label: q("label[for=stress-choice]"), select: q("select#stress-choice"),
      count: q(".stress-result strong.stress-count"), target: q("p.stress-target"), impact: q("p.stress-impact"),
      refill: q("p.stress-refill"), condition: q("p.stress-condition") };
    return Object.values(n).every(Boolean) ? n : null;
  }

  window.renderShipmentStress = function renderShipmentStress(host, locale, data, receipt) {
    if (!host || host.nodeType !== 1 || !valid(data)) {
      if (host && host.nodeType === 1) host.hidden = true;
      return false;
    }
    const lang = pickLocale(locale);
    const copy = COPY[lang];
    const n = nodes(host) || build(host);
    const previous = n.select.value;
    const changes = host.querySelector(".stress-removed");
    const num = new Intl.NumberFormat(lang);
    const day = new Intl.DateTimeFormat(lang, { day: "numeric", month: "short", timeZone: "UTC" });
    const date = (iso) => day.format(new Date(iso + "T00:00:00Z"));
    const list = (items) => (typeof Intl.ListFormat === "function"
      ? new Intl.ListFormat(lang, { style: "long", type: "conjunction" }).format(items) : items.join(", "));
    const total = data.cases[0].kept;

    // The threshold is local to the paired plan and the same assumed expiry.
    const [full, limit, short] = data.cases;
    const boundary = full.quantity === 117 && total === 131 && full.expiry === "2027-01-13" &&
      limit.expiry === full.expiry && short.expiry === full.expiry &&
      limit.quantity === 75 && limit.kept === total && short.quantity === 74 && short.kept === total - 1 && short.target;

    n.summary.textContent = copy.summary;
    n.label.textContent = copy.label;
    while (n.select.options.length > data.cases.length) n.select.remove(n.select.options.length - 1);
    data.cases.forEach((c, i) => {
      let opt = n.select.options[i];
      if (!opt) { opt = host.ownerDocument.createElement("option"); n.select.add(opt); }
      opt.value = String(i);
      opt.textContent = fill(copy.option, { qty: num.format(c.quantity), exp: date(c.expiry) });
    });
    n.select.value = /^[0-4]$/.test(previous) ? previous : "0";

    const show = () => {
      const c = data.cases[Number(n.select.value)] || data.cases[0];
      n.count.textContent = fill(copy.count, { kept: num.format(c.kept), total: num.format(total) });
      // Strict dispatch requires at least 22 full calendar days, in UTC.
      const last = new Date(c.expiry + "T00:00:00Z");
      last.setUTCDate(last.getUTCDate() - 22);
      n.target.textContent = fill(c.target ? copy.targetKept : copy.targetHeld, {
        id: TARGET, lost: num.format(c.removed.length), last: day.format(last)
      });
      const sep = lang === "zh-Hans" ? "" : " ";
      if (boundary && (c === full || c === limit)) n.target.textContent += sep + copy.margin;
      const conditional = c.conditional > c.kept;
      const outside = receipt && (c.quantity !== receipt.quantity || c.expiry !== receipt.expires_on);
      n.condition.textContent = copy.simulation + (outside ? sep + copy.outsideReceipt : "");
      n.refill.hidden = !conditional;
      n.refill.textContent = conditional ? fill(copy.conditional, { n: num.format(c.conditional) }) : "";
      n.impact.textContent = fill(conditional ? copy.fefoCond : copy.fefo, {
        n: num.format(c.conditional), fefo: num.format(c.fefo), kept: num.format(c.fefoKept), dates: list(c.missedDates.map(date))
      });
      renderOrderChanges(changes, lang, c, data.identities?.[Number(n.select.value)]);

    };
    if (!n.select.dataset.stressBound) {
      n.select.addEventListener("change", () => host.__stressShow && host.__stressShow());
      // Keep the expiry warning with the decision on explicit opens only.
      let opening = null;
      n.summary.addEventListener("click", (event) => {
        opening = event.isTrusted && !host.open ? event : null;
      });
      host.addEventListener("toggle", () => {
        const action = opening;
        opening = null;
        if (!host.open || !action || action.defaultPrevented || host.hidden) return;
        const warning = n.condition.getBoundingClientRect();
        if (warning.height && warning.bottom > window.innerHeight) {
          host.scrollIntoView({ block: "start", behavior: "instant" });
        }
      });
      n.select.dataset.stressBound = "1";
    }
    host.__stressShow = show;
    show();
    host.hidden = false;
    // Inside the paired plan, this answer is read, not hunted for: it loads open once, the reader may still fold it.
    if (!host.dataset.autoOpened) { host.open = true; host.dataset.autoOpened = "1"; }
    return true;
  };
})();
