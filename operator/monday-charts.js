// Monday panel charts (Claude, IS50). Vanilla SVG and HTML, no dependencies, drawn from the
// GET /api/monday contract. Every chart gets a one-line text summary and a table alternative,
// respects prefers-reduced-motion, and never says a basket was released.
(function () {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const page = globalThis.document;

  function t(source, values) {
    const language = globalThis.HolidayRushLanguage;
    const text = typeof language?.text === "function" ? language.text(source, values) : source;
    return values ? String(text).replace(/\{(\w+)\}/g, (token, key) => (key in values ? String(values[key]) : token)) : text;
  }

  function locale() {
    return globalThis.HolidayRushLanguage?.getLanguage?.() || "pt-BR";
  }

  function num(value) {
    return new Intl.NumberFormat(locale()).format(value);
  }

  function pct(value, digits = 0) {
    return new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: digits }).format(value);
  }

  function day(value) {
    return new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", timeZone: "UTC" })
      .format(new Date(String(value).slice(0, 10) + "T00:00:00Z"))
      // "29 de dez." would read "dez.." at the end of a sentence; short month names need no dot here.
      .replace(/\./g, "");
  }

  function el(tag, className, text) {
    const node = page.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function svg(tag, attributes, parent) {
    const node = page.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes || {})) node.setAttribute(name, String(value));
    if (parent) parent.append(node);
    return node;
  }

  // Decorative SKU above the date header (aria-hidden: the caption and the region already name the part, and the
  // column header keeps its own name). Its own line, and the only allowed break sits between letters and digits,
  // so a narrow date column shows "PART" over "003" instead of pushing into the numeric column.
  function skuMark(sku) {
    const mark = el("span", "mc-curve-sku");
    mark.setAttribute("aria-hidden", "true");
    const parts = /^([A-Za-z]+)(\d.*)$/.exec(String(sku));
    if (parts) mark.append(parts[1], el("wbr"), parts[2]);
    else mark.textContent = String(sku);
    return mark;
  }

  // "See as table": a native disclosure with a real table, so the data is reachable without the chart.
  // A data table behind a native disclosure, summary first. Options, used only by the critical part curves:
  // rowHeader makes the first cell of each row a row header (th scope=row), and region puts the table in one
  // keyboard focusable scroll container (role=region), so a wide daily table scrolls inside itself and never
  // the page or a cell (WCAG 2.2 Reflow). Every other table is built exactly as before.
  function tableAlternative(caption, headers, rows, options) {
    const opts = options && typeof options === "object" ? options : {};
    const details = el("details", "mc-alt");
    details.append(el("summary", "", t("See as table")));
    const table = el("table", "mc-table");
    // In the scroll region the caption stays for assistive technology but is not shown twice: the SKU is
    // drawn in the fixed top left corner instead, so it is still visible after End scrolls to the last column.
    table.append(el("caption", opts.region ? "mp-sr-only" : "", caption));
    const head = el("tr");
    headers.forEach((label, index) => {
      const corner = index === 0 && opts.region && opts.region.sku;
      const cell = el("th", index ? "mc-num" : "", corner ? undefined : label);
      if (corner) cell.append(skuMark(opts.region.sku), label);
      cell.scope = "col";
      head.append(cell);
    });
    const thead = el("thead");
    thead.append(head);
    const tbody = el("tbody");
    for (const row of rows) {
      const line = el("tr");
      row.forEach((value, index) => {
        if (index === 0 && opts.rowHeader) {
          const cell = el("th", "", value);
          cell.scope = "row";
          line.append(cell);
        } else {
          line.append(el("td", index ? "mc-num" : "", value));
        }
      });
      tbody.append(line);
    }
    table.append(thead, tbody);
    if (opts.region) {
      if (opts.region.hint) details.append(el("p", "mc-curve-hint", opts.region.hint));
      const scroll = el("div", "mc-curve-scroll");
      scroll.setAttribute("role", "region");
      scroll.setAttribute("tabindex", "0");
      scroll.setAttribute("aria-label", opts.region.label);
      scroll.append(table);
      details.append(scroll);
    } else {
      details.append(table);
    }
    return details;
  }

  function summary(text) {
    const node = el("p", "mc-summary", text);
    return node;
  }

  // The 21-day rule is only stated for the frozen demonstration snapshot, where it is known. Eligibility is
  // measured on the promised ship date: a lot must be on hand then and expire more than 21 days later
  // (monday._lot_eligible). The expiry bucket also holds orders whose stock arrives too late (monday._limits),
  // so any other base gets a generic explanation without a number that names both causes.
  const KNOWN_RULE_SNAPSHOT = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";

  function dateHoldLabel(knownRule) {
    return knownRule ? "Held by expiry" : "Held by expiry or arrival";
  }

  // One reading of the waterfall for the KPI strip, the chart, its summary and the page brief. The engine
  // guarantees served + missing stock + expiry + competition = total (monday.py), so a payload that breaks the
  // sum is refused instead of drawn: no total, held count or share is ever derived from incoherent counts.
  // A legacy payload without lost_no_stock is read as zero missing stock only when its other buckets close the
  // total on their own. Recoverable baskets come out of the held ones, and on time is complete plus recoverable.
  function waterfallCounts(wf) {
    const count = (value) => Number.isSafeInteger(value) && value >= 0;
    if (!wf || typeof wf !== "object") return null;
    if (![wf.total, wf.served_today, wf.lost_expiry, wf.lost_competition].every(count)) return null;
    const legacy = wf.lost_no_stock === undefined;
    if (!legacy && !count(wf.lost_no_stock)) return null;
    const noStock = legacy ? 0 : wf.lost_no_stock;
    const held = noStock + wf.lost_expiry + wf.lost_competition;
    if (wf.served_today + held !== wf.total) return null;
    const counts = { total: wf.total, served: wf.served_today, noStock, expiry: wf.lost_expiry,
      competition: wf.lost_competition, held, inbound: false };
    if (wf.recoverable_inbound !== undefined || wf.net_on_time !== undefined) {
      const recoverable = wf.recoverable_inbound;
      if (!count(recoverable) || recoverable > held || wf.net_on_time !== wf.served_today + recoverable) return null;
      Object.assign(counts, { inbound: true, recoverable, net: wf.net_on_time });
    }
    return Object.freeze(counts);
  }

  // The canonical snapshot has no basket held by missing stock, so the 21-day wording is kept only for it.
  function isKnownRule(snapshotSha, counts) {
    return snapshotSha === KNOWN_RULE_SNAPSHOT && counts.noStock === 0;
  }

  // Accepted shipment lines (inbound_identity.accepted_lines) are the only authority for drawing incoming supply.
  // With an explicit zero, no arrival, assumed shelf life or projected recovery is drawn. That says nothing about
  // the real world, only about this simulation. Without the object the payload is legacy and renders as before.
  // When present it must be coherent: an invalid count, or a zero next to a positive recovery, modeled inbound
  // rows, a shipment action or a supplier draft, is refused instead of drawn.
  const SHIPMENT_ACTIONS = new Set(["confirm_lot", "expedite"]);
  function shipmentScope(payload) {
    const count = (value) => Number.isSafeInteger(value) && value >= 0;
    if (!payload || typeof payload !== "object") return null;
    const identity = payload.inbound_identity;
    if (identity === undefined) return Object.freeze({ legacy: true, accepted: null, noLines: false });
    if (!identity || typeof identity !== "object" || Array.isArray(identity)) return null;
    // Modern payloads always supply the modeled subset. A missing subset is not an empty one.
    if (!count(identity.accepted_lines) || !Array.isArray(payload.inbound)) return null;
    for (const key of ["duplicate_lines_ignored", "before_as_of_ignored"]) {
      if (identity[key] !== undefined && !count(identity[key])) return null;
    }
    const shared = identity.purchase_order_lines_on_several_shipments;
    if (shared !== undefined && !Array.isArray(shared)) return null;
    if (identity.accepted_lines === 0) {
      const nonZero = (value) => value !== undefined && value !== 0;
      const wf = payload.waterfall && typeof payload.waterfall === "object" ? payload.waterfall : {};
      if (nonZero(wf.recoverable_inbound)) return null;
      if (payload.inbound.length) return null;
      const projection = payload.projection;
      if (projection && typeof projection === "object") {
        if (nonZero(projection.recovered_baskets)) return null;
        if (Array.isArray(projection.recovered_order_ids) && projection.recovered_order_ids.length) return null;
      }
      for (const series of [payload.shelf_life_sensitivity, payload.sensitivity]) {
        if (Array.isArray(series) && series.some((point) => point && nonZero(point.recovered_baskets))) return null;
      }
      const actions = Array.isArray(payload.actions) ? payload.actions : [];
      if (actions.some((act) => act && (SHIPMENT_ACTIONS.has(act.kind) ||
        (Array.isArray(act.shipment_ids) && act.shipment_ids.length)))) return null;
      if (Array.isArray(payload.supplier_drafts) && payload.supplier_drafts.length) return null;
    }
    return Object.freeze({ legacy: false, accepted: identity.accepted_lines, noLines: identity.accepted_lines === 0 });
  }

  // 1. KPI strip: one count with a share bar per waterfall step, in the waterfall's order. Missing stock gets its
  // own indicator only when some basket is held by it.
  function renderKpis(root, waterfall, snapshotSha) {
    const counts = waterfallCounts(waterfall);
    if (!counts) {
      root.replaceChildren();
      return false;
    }
    const total = counts.total || 1;
    const items = [
      ["Open orders", counts.total, "neutral"],
      ["Complete today", counts.served, "ok"],
    ];
    if (counts.noStock > 0) items.push(["Held by missing stock", counts.noStock, "err"]);
    items.push([dateHoldLabel(isKnownRule(snapshotSha, counts)), counts.expiry, "err"],
      ["Held by competition", counts.competition, "warn"]);
    const list = el("ul", "mc-kpis");
    for (const [label, value, tone] of items) {
      const item = el("li", "mc-kpi mc-" + tone);
      const bar = el("span", "mc-kpi-bar");
      bar.setAttribute("aria-hidden", "true");
      const fill = el("span");
      fill.style.width = Math.round((value / total) * 1000) / 10 + "%";
      bar.append(fill);
      item.append(el("span", "mc-kpi-label", t(label)), el("strong", "mc-kpi-value", num(value)),
        el("span", "mc-kpi-share", pct(value / total)), bar);
      list.append(item);
    }
    root.replaceChildren(list);
    return true;
  }

  // 2. Basket waterfall: open → complete today → held (expiry, competition) → recoverable → on time.
  function renderWaterfall(root, wf, assumedLife, snapshotSha, scope) {
    const c = waterfallCounts(wf);
    if (!c) {
      root.replaceChildren();
      return false;
    }
    const knownRule = isKnownRule(snapshotSha, c);
    // Real counts always stay. The incoming rows are a projection and need accepted shipment lines.
    const noLines = Boolean(scope && scope.noLines);
    const showInbound = c.inbound && !noLines;
    const total = c.total || 1;
    const steps = [
      { label: t("Open orders"), hint: t("Every order in the SCO snapshot."), value: c.total, from: 0, to: c.total, tone: "neutral" },
      { label: t("Complete with eligible stock"), hint: t("Every part has a valid unit today."), value: c.served, from: 0, to: c.served, tone: "ok" },
    ];
    // No stock at all is a different problem from stock that loses eligibility by date: separate rows.
    const noStock = c.noStock;
    let held = c.served;
    if (noStock > 0) {
      steps.push({ label: t("Held by missing stock"), hint: t("Not enough units of a part in the warehouse."),
        value: -noStock, from: held, to: held + noStock, tone: "err" });
      held += noStock;
    }
    steps.push({ label: t(dateHoldLabel(knownRule)),
      hint: t(knownRule ? "On the promised ship date, stock must be on hand with more than 21 days of shelf life."
        : "On the promised ship date, stock is not yet on hand or has too little shelf life."),
      value: -c.expiry, from: held, to: held + c.expiry, tone: "err" });
    held += c.expiry;
    steps.push({ label: t("Held by competition"), hint: t("Eligible stock already used by earlier orders."), value: -c.competition, from: held, to: held + c.competition, tone: "warn" });
    if (showInbound) {
      steps.push({ label: t("Recoverable with incoming shipments"),
        hint: t("If arriving lots expire in {days} days from expected arrival, no delay. To confirm with the supplier.", { days: assumedLife }),
        value: c.recoverable, from: c.served, to: c.served + c.recoverable, tone: "hatch" });
      steps.push({ label: t("On time in the simulation"), hint: t("Complete today plus recoverable, still pending confirmation."),
        value: c.net, from: 0, to: c.net, tone: "soft" });
    }
    const list = el("ol", "mc-wf");
    for (const step of steps) {
      const row = el("li", "mc-wf-row mc-" + step.tone);
      const text = el("div", "mc-wf-text");
      text.append(el("span", "mc-wf-label", step.label), el("span", "mc-wf-hint", step.hint));
      const track = el("span", "mc-wf-track");
      track.setAttribute("aria-hidden", "true");
      const bar = el("span", "mc-wf-bar");
      bar.style.left = (step.from / total) * 100 + "%";
      bar.style.width = Math.max(0.6, ((step.to - step.from) / total) * 100) + "%";
      track.append(bar);
      const value = el("span", "mc-wf-value", (step.value > 0 && step.tone === "hatch" ? "+" : "") + num(step.value).replace("-", "−"));
      row.append(text, track, value);
      list.append(row);
    }
    const counts = { total: num(c.total), served: num(c.served), missing: num(c.noStock), expiry: num(c.expiry), competition: num(c.competition) };
    let sentence;
    if (showInbound && noStock > 0) {
      Object.assign(counts, { recoverable: num(c.recoverable), net: num(c.net), days: num(assumedLife) });
      sentence = t("Open orders total {total}. Eligible stock covers {served} today. Missing stock blocks {missing}, expiry or late arrival blocks {expiry} and competition blocks {competition}. Incoming shipments could add {recoverable}, for {net} on time, if arriving lots expire in {days} days from expected arrival with no delay.", counts);
    } else if (noStock > 0) {
      sentence = t("Open orders total {total}. Eligible stock covers {served} today. Missing stock blocks {missing}, expiry or late arrival blocks {expiry} and competition blocks {competition}.", counts);
    } else if (showInbound) {
      Object.assign(counts, { recoverable: num(c.recoverable), net: num(c.net), days: num(assumedLife) });
      sentence = t(knownRule
        ? "Of {total} open orders, {served} can be completed with eligible stock today. {expiry} are held by expiry and {competition} by competition. Incoming shipments could add {recoverable}, for {net} on time, if arriving lots expire in {days} days from expected arrival with no delay."
        : "Of {total} open orders, {served} can be completed with eligible stock today. {expiry} are held by expiry or late arrival and {competition} by competition. Incoming shipments could add {recoverable}, for {net} on time, if arriving lots expire in {days} days from expected arrival with no delay.", counts);
    } else {
      sentence = t(knownRule
        ? "Of {total} open orders, {served} can be completed with eligible stock today. {expiry} are held by expiry and {competition} by competition."
        : "Of {total} open orders, {served} can be completed with eligible stock today. {expiry} are held by expiry or late arrival and {competition} by competition.", counts);
    }
    // Chinese sentences end with a full-width stop and take no space before the next one.
    if (noLines) sentence += (/[。！？]$/.test(sentence) ? "" : " ") + t("This simulation has no accepted shipment lines, so check stock and open orders.");
    root.replaceChildren(list, summary(sentence),
      tableAlternative(t("Order waterfall"), [t("Step"), t("Orders")], steps.map((s) => [s.label, num(s.value)])));
    return true;
  }

  // 3. Incoming shipments: ETA marker, likely arrival band (P50 to P90), ship date line, chance.
  function renderInbound(root, rows) {
    const list = el("ul", "mc-inbound");
    const dates = rows.flatMap((r) => [r.eta, r.eta_p90, r.ship_by]).map((v) => Date.parse(v + "T00:00:00Z"));
    const start = Math.min(...dates) - 86400000;
    const end = Math.max(...dates) + 86400000;
    const x = (value) => ((Date.parse(value + "T00:00:00Z") - start) / (end - start)) * 100;
    for (const row of rows) {
      const item = el("li", "mc-in-row");
      const head = el("div", "mc-in-head");
      const code = el("code", "", String(row.shipment_id).slice(0, 8));
      code.title = row.shipment_id;
      head.append(el("strong", "", row.supplier_name), code,
        el("span", "mc-in-meta", t("{sku} · {quantity} units · {baskets} baskets need it", { sku: row.sku, quantity: num(row.quantity), baskets: num(row.baskets_waiting) })));
      const line = el("div", "mc-in-line");
      line.setAttribute("aria-hidden", "true");
      const band = el("span", "mc-in-band");
      band.style.left = x(row.eta_p50) + "%";
      band.style.width = Math.max(1.5, x(row.eta_p90) - x(row.eta_p50)) + "%";
      const eta = el("span", "mc-in-eta");
      eta.style.left = x(row.eta) + "%";
      const ship = el("span", "mc-in-ship");
      ship.style.left = x(row.ship_by) + "%";
      line.append(band, eta, ship);
      const chance = el("div", "mc-in-chance");
      // An empirical estimate, not a promise: a history where every delivery was in time reads "> 99%".
      chance.append(el("strong", "", row.empirical_cap ? "> " + pct(0.99) : pct(row.p_on_time)),
        el("span", "", t("in the history, by {date}", { date: day(row.ship_by) })));
      const rate = el("p", "mc-in-rate", row.rate_low === null || row.rate_low === undefined
        ? t("No delivery history")
        : t("{rate} on time, between {low} and {high} ({eligible} deliveries)", {
          rate: pct(row.on_time / row.eligible, 1), low: pct(row.rate_low), high: pct(row.rate_high), eligible: num(row.eligible) }));
      const when = el("p", "mc-in-when", t("Expected {eta}. Likely between {p50} and {p90}.", { eta: day(row.eta), p50: day(row.eta_p50), p90: day(row.eta_p90) }));
      item.append(head, line, when, chance, rate);
      list.append(item);
    }
    const lowest = rows.reduce((min, row) => Math.min(min, row.p_on_time), 1);
    root.replaceChildren(list, summary(lowest >= 0.99
      ? t("In the delivery history, each shipment that unblocks baskets arrives in time in more than 99% of cases. Timing is not the main risk here: shelf life is.")
      : t("In the delivery history, the lowest chance of arriving in time is {chance}.", { chance: pct(lowest) })),
    tableAlternative(t("Incoming shipments"), [t("Shipment"), t("Expected"), t("Likely by"), t("Chance")],
      rows.map((r) => [r.supplier_name + " " + String(r.shipment_id).slice(0, 8), day(r.eta), day(r.eta_p90),
        r.empirical_cap ? "> " + pct(0.99) : pct(r.p_on_time)])));
  }

  const PROJ_COPY = Object.freeze({
    en: Object.freeze({
      projSupplyKey: "Projected supply (announced shipment)",
      projDemandKey: "Projected daily demand",
      projShortKey: "Projected deficit marker",
      projSummaryDeficit: "Projection through {through} ({days}d assumed lot shelf life): deficit from {date}. Stock baseline: short from {stockDate}.",
      projSummaryCovered: "Projection through {through} ({days}d assumed lot shelf life): no deficit in the projected curve (announced shipment is a projection, not confirmed stock).",
      projNote: "Horizon {start} to {end}. Confirmed stock and announced shipment projection ({days}d assumed shelf life) are shown separately.",
      colProjDemand: "Projected demand",
      colProjSupply: "Projected supply",
      colProjStock: "Projected stock use",
      colProjInbound: "Projected inbound use",
      curveUseBoth: "Use shows the total units taken from each source through that date.",
      curveUseStock: "Use shows the total units taken from stock through that date.",
      curveUseInbound: "Use shows the total units taken from shipments through that date.",
      curveTableLabel: "Daily table for {sku}",
      curveTableHint: "Scroll the table to see all dates and columns.",
    }),
    "pt-BR": Object.freeze({
      projSupplyKey: "Oferta projetada (remessa anunciada)",
      projDemandKey: "Demanda diária projetada",
      projShortKey: "Marcador de déficit projetado",
      projSummaryDeficit: "Projeção até {through} (validade assumida de {days} dias na chegada): déficit a partir de {date}. Referência de estoque: falta a partir de {stockDate}.",
      projSummaryCovered: "Projeção até {through} (validade assumida de {days} dias na chegada): sem déficit na curva projetada (remessa anunciada é projeção, não estoque confirmado).",
      projNote: "Horizonte de {start} a {end}. Estoque confirmado e projeção com remessa anunciada (validade assumida de {days} dias) aparecem separados.",
      colProjDemand: "Demanda projetada",
      colProjSupply: "Oferta projetada",
      colProjStock: "Uso previsto do estoque",
      colProjInbound: "Uso previsto de remessas",
      curveUseBoth: "O uso mostra o total de unidades consumidas por origem até a data.",
      curveUseStock: "O uso mostra o total consumido do estoque até a data.",
      curveUseInbound: "O uso mostra o total consumido das remessas até a data.",
      curveTableLabel: "Tabela diária de {sku}",
      curveTableHint: "Role a tabela para ver todas as datas e colunas.",
    }),
    es: Object.freeze({
      projSupplyKey: "Oferta proyectada (envío anunciado)",
      projDemandKey: "Demanda diaria proyectada",
      projShortKey: "Marcador de déficit proyectado",
      projSummaryDeficit: "Proyección hasta {through} (vida útil supuesta de {days} días): déficit desde {date}. Referencia de stock: falta desde {stockDate}.",
      projSummaryCovered: "Proyección hasta {through} (vida útil supuesta de {days} días): sin déficit en la curva proyectada (el envío anunciado es proyección, no stock confirmado).",
      projNote: "Horizonte de {start} a {end}. El stock confirmado y la proyección con envío anunciado ({days} días de vida útil supuesta) se muestran separados.",
      colProjDemand: "Demanda proyectada",
      colProjSupply: "Oferta proyectada",
      colProjStock: "Uso previsto de stock",
      colProjInbound: "Uso previsto de envíos",
      curveUseBoth: "El uso indica el total de unidades consumidas por origen hasta la fecha.",
      curveUseStock: "El uso indica el total consumido del stock hasta la fecha.",
      curveUseInbound: "El uso indica el total consumido de los envíos hasta la fecha.",
      curveTableLabel: "Tabla diaria de {sku}",
      curveTableHint: "Desplázate por la tabla para ver todas las fechas y columnas.",
    }),
    "zh-Hans": Object.freeze({
      projSupplyKey: "预测供应（含在途来货）",
      projDemandKey: "预测日累计需求",
      projShortKey: "预测缺口标记",
      projSummaryDeficit: "截至 {through} 的预测（假设到货保质期 {days} 天）：自 {date} 起出现缺口。库存基准：自 {stockDate} 起短缺。",
      projSummaryCovered: "截至 {through} 的预测（假设到货保质期 {days} 天）：预测曲线无缺口（在途来货为预测，非已确认库存）。",
      projNote: "范围 {start} 至 {end}。已确认库存与在途来货预测（假设保质期 {days} 天）分开显示。",
      colProjDemand: "预测需求",
      colProjSupply: "预测供应",
      colProjStock: "预测截至当日库存用量",
      colProjInbound: "预测截至当日来货用量",
      curveUseBoth: "用量列为截至当日从各来源累计取用的数量。",
      curveUseStock: "用量列为截至当日从库存累计取用的数量。",
      curveUseInbound: "用量列为截至当日从来货累计取用的数量。",
      curveTableLabel: "{sku} 每日数据表",
      curveTableHint: "滚动表格可查看所有日期和列。",
    }),
  });

  function tp(key, values) {
    const raw = locale();
    let lang = "en";
    if (Object.prototype.hasOwnProperty.call(PROJ_COPY, raw)) lang = raw;
    else {
      const base = String(raw).toLowerCase().split(/[-_]/)[0];
      if (base === "pt") lang = "pt-BR";
      else if (base === "es") lang = "es";
      else if (base === "zh") lang = "zh-Hans";
    }
    const text = PROJ_COPY[lang][key] || PROJ_COPY.en[key] || key;
    return values ? String(text).replace(/\{(\w+)\}/g, (token, k) => (k in values ? String(values[k]) : token)) : text;
  }

  // The daily table of a critical part, with or without projection: dates as row headers, one scroll region.
  // The scroll hint is only added to the wider projected table (more than three columns), where it is needed.
  // The use columns are running totals of the units the projection takes from each source up to that date,
  // not balances. When a use column is shown, one sentence in the expanded table says so, naming only the
  // sources that are present.
  function curveTable(sku, headers, rows, sources) {
    const used = sources || {};
    const useKey = used.stock && used.inbound ? "curveUseBoth" : used.stock ? "curveUseStock" : used.inbound ? "curveUseInbound" : "";
    let hint = headers.length > 3 ? tp("curveTableHint") : "";
    if (hint && useKey) hint += (/[。！？]$/.test(hint) ? "" : " ") + tp(useKey);
    return tableAlternative(sku, headers, rows, {
      rowHeader: true,
      region: { sku, label: tp("curveTableLabel", { sku }), hint },
    });
  }

  // 4. Critical part: cumulative demand versus cumulative covered units; optional projected series.
  function renderCurve(root, part, options) {
    const opts = options && typeof options === "object" ? options : {};
    // Without accepted shipment lines the projection (arrivals with an assumed shelf life) is not drawn.
    const noLines = opts.noLines === true;
    const projDemand = Array.isArray(part.projected_demand_cum) && part.projected_demand_cum.length ? part.projected_demand_cum : null;
    const projSupply = Array.isArray(part.projected_supply_cum) && part.projected_supply_cum.length ? part.projected_supply_cum : null;
    const hasProjection = !noLines && Boolean(projDemand && projSupply && projDemand.length === projSupply.length);

    const width = 640;
    const height = 220;
    const pad = { l: 44, r: 12, t: 16, b: 26 };

    const allPoints = [
      ...(part.demand_cum || []),
      ...(part.supply_cum || []),
      ...(hasProjection ? projDemand : []),
      ...(hasProjection ? projSupply : []),
    ];
    const allDates = allPoints.map((p) => Date.parse(p.date + "T00:00:00Z")).filter(Number.isFinite);
    const minDate = Math.min(...allDates);
    const maxDate = Math.max(...allDates);
    // Scale to what decides a shortage (demand and units actually covered). Projected supply can be many times
    // larger (all eligible stock counts) and would flatten the demand lines; it is clipped and named instead.
    const decisive = [...(part.demand_cum || []), ...(part.supply_cum || []), ...(hasProjection ? projDemand : [])];
    const max = Math.max(1, Math.ceil(1.25 * Math.max(...decisive.map((p) => Number(p.units) || 0))));
    const clipped = hasProjection ? projSupply.filter((point) => point.units > max) : [];

    const x = (value) => pad.l + ((value - minDate) / Math.max(1, maxDate - minDate)) * (width - pad.l - pad.r);
    const y = (value) => height - pad.b - (Math.min(Number(value) || 0, max) / max) * (height - pad.t - pad.b);

    const chart = svg("svg", {
      viewBox: `0 0 ${width} ${height}`,
      class: "mc-curve",
      role: "img",
      "aria-label": t("{sku}: demand and covered units over time", { sku: part.sku }),
    });
    for (const fraction of [0, 0.5, 1]) {
      svg("line", { x1: pad.l, x2: width - pad.r, y1: y(max * fraction), y2: y(max * fraction), class: "mc-grid" }, chart);
      svg("text", { x: pad.l - 6, y: y(max * fraction) + 4, class: "mc-axis", "text-anchor": "end" }, chart).textContent = num(Math.round(max * fraction));
    }
    const path = (points) => points.map((p, i) => (i ? "L" : "M") + x(Date.parse(p.date + "T00:00:00Z")).toFixed(1) + " " + y(p.units).toFixed(1)).join(" ");
    const gap = path(part.demand_cum) + " " + [...part.supply_cum].reverse()
      .map((p) => "L" + x(Date.parse(p.date + "T00:00:00Z")).toFixed(1) + " " + y(p.units).toFixed(1)).join(" ") + " Z";
    svg("path", { d: gap, class: "mc-gap" }, chart);
    svg("path", { d: path(part.supply_cum), class: "mc-supply" }, chart);
    svg("path", { d: path(part.demand_cum), class: "mc-demand" }, chart);

    if (hasProjection) {
      svg("path", { d: path(projDemand), class: "mc-proj-demand", "data-series": "projected_demand_cum" }, chart);
      svg("path", { d: path(projSupply), class: "mc-proj-supply", "data-series": "projected_supply_cum" }, chart);
      for (const point of clipped) {
        const marker = svg("circle", {
          cx: x(Date.parse(point.date + "T00:00:00Z")), cy: pad.t, r: 2.5, class: "mc-clip-mark",
        }, chart);
        svg("title", {}, marker).textContent = t("{date}: {units} units", { date: day(point.date), units: num(point.units) });
      }
    }

    if (part.shortage_from) {
      const sx = x(Date.parse(part.shortage_from + "T00:00:00Z"));
      svg("line", { x1: sx, x2: sx, y1: pad.t, y2: height - pad.b, class: "mc-short", "data-marker": "shortage_from" }, chart);
    }
    if (hasProjection && part.projected_shortage_from) {
      const psx = x(Date.parse(part.projected_shortage_from + "T00:00:00Z"));
      svg("line", { x1: psx, x2: psx, y1: pad.t, y2: height - pad.b, class: "mc-short-proj", "data-marker": "projected_shortage_from" }, chart);
    }

    for (const value of [minDate, maxDate]) {
      svg("text", { x: x(value), y: height - 6, class: "mc-axis", "text-anchor": value === minDate ? "start" : "end" }, chart)
        .textContent = day(new Date(value).toISOString());
    }

    const last = { demand: part.demand_cum.at(-1).units, covered: part.supply_cum.at(-1).units };
    const legend = el("p", "mc-legend");
    legend.append(
      el("span", "mc-key mc-key-supply", t("Covered with eligible stock")),
      el("span", "mc-key mc-key-demand", t("Demand"))
    );
    if (hasProjection) {
      legend.append(
        el("span", "mc-key mc-key-proj-supply", tp("projSupplyKey")),
        el("span", "mc-key mc-key-proj-demand", tp("projDemandKey"))
      );
      if (part.projected_shortage_from) {
        legend.append(el("span", "mc-key mc-key-proj-short", tp("projShortKey")));
      }
    }

    const refSummary = summary(part.shortage_from
      ? t("{sku}: short from {date}. By {end}, {missing} of {demand} units are missing.", {
        sku: part.sku, date: day(part.shortage_from), end: day(part.demand_cum.at(-1).date), missing: num(last.demand - last.covered), demand: num(last.demand) })
      : t("{sku}: eligible stock covers the demand.", { sku: part.sku }));

    const children = [chart, legend, refSummary];

    if (hasProjection) {
      if (clipped.length) {
        children.push(el("p", "mc-proj-note", t("Dots at the top mark projected supply above the chart scale. See the data table for exact values.")));
      }
      const assumedDays = Number.isInteger(part.assumed_life_days)
        ? part.assumed_life_days
        : (Number.isInteger(opts.assumedLifeDays) ? opts.assumedLifeDays : 60);
      const throughDate = opts.riskThrough || projDemand.at(-1).date;
      const startDate = opts.asOf || projDemand[0].date;

      const projText = part.projected_shortage_from
        ? tp("projSummaryDeficit", {
          through: day(throughDate),
          days: num(assumedDays),
          date: day(part.projected_shortage_from),
          stockDate: part.shortage_from ? day(part.shortage_from) : day(throughDate),
        })
        : tp("projSummaryCovered", { through: day(throughDate), days: num(assumedDays) });
      children.push(el("p", "mc-summary mc-proj-summary", projText));
      children.push(el("p", "mc-proj-note", tp("projNote", { start: day(startDate), end: day(throughDate), days: num(assumedDays) })));

      const stockCov = Array.isArray(part.projected_stock_covered_cum) && part.projected_stock_covered_cum.length === projDemand.length
        ? part.projected_stock_covered_cum : null;
      const inbCov = Array.isArray(part.projected_inbound_covered_cum) && part.projected_inbound_covered_cum.length === projDemand.length
        ? part.projected_inbound_covered_cum : null;

      const headers = [t("Date"), tp("colProjDemand"), tp("colProjSupply")];
      if (stockCov) headers.push(tp("colProjStock"));
      if (inbCov) headers.push(tp("colProjInbound"));

      const rows = projDemand.map((p, i) => {
        const row = [day(p.date), num(p.units), num(projSupply[i].units)];
        if (stockCov) row.push(num(stockCov[i].units));
        if (inbCov) row.push(num(inbCov[i].units));
        return row;
      });
      children.push(curveTable(part.sku, headers, rows, { stock: Boolean(stockCov), inbound: Boolean(inbCov) }));
    } else {
      children.push(curveTable(part.sku, [t("Date"), t("Demand"), t("Covered")],
        part.demand_cum.map((p, i) => [day(p.date), num(p.units), num(part.supply_cum[i].units)])));
    }

    root.replaceChildren(...children);
  }

  // 5. Expiry cliff: units that stop qualifying for any shipment after each day.
  function renderCliff(root, cliff, alreadyIneligible) {
    const max = Math.max(0, ...cliff.map((c) => c.units));
    const peakIndex = cliff.findIndex((c) => c.units === max);
    // With many steps, every value and date would wrap into unreadable stacks: show the value on the peak only
    // and about six evenly spaced dates (always the first, the peak and the last). The table keeps every row.
    const every = Math.max(1, Math.ceil(cliff.length / 6));
    const list = el("ol", "mc-bars" + (cliff.length > 12 ? " mc-bars-dense" : ""));
    cliff.forEach((step, index) => {
      const item = el("li", "mc-bar" + (index === peakIndex ? " mc-bar-peak" : ""));
      const fill = el("span", "mc-bar-fill");
      fill.style.height = Math.max(2, (step.units / Math.max(1, max)) * 100) + "%";
      fill.setAttribute("aria-hidden", "true");
      const label = t("{date}: {units} units", { date: day(step.last_ship_date), units: num(step.units) });
      item.title = label;
      item.setAttribute("aria-label", label);
      const dense = cliff.length > 12;
      item.append(el("span", "mc-bar-value", !dense || index === peakIndex ? num(step.units) : ""), fill);
      if (!dense) item.append(el("span", "mc-bar-label", day(step.last_ship_date)));
      list.append(item);
    });
    // Dense charts: a separate date axis with a few labels placed under their bars, so labels never resize
    // the bar columns or overlap each other.
    let axis = null;
    if (cliff.length > 12) {
      axis = el("div", "mc-bar-axis");
      axis.setAttribute("aria-hidden", "true");
      // The peak and the last date always get a label; the first and the evenly spaced ones only where they
      // keep a clear gap from every label already placed.
      const pos = (index) => ((index + 0.5) / cliff.length) * 100;
      const minGap = 100 / 7;
      const last = cliff.length - 1;
      const chosen = peakIndex === last ? [last] : [peakIndex, last];
      const splitEnd = peakIndex !== last && pos(last) - pos(peakIndex) < minGap;
      if (splitEnd) axis.classList.add("mc-bar-axis-two-lines");
      const tryAdd = (index) => {
        if (chosen.every((other) => Math.abs(pos(other) - pos(index)) >= minGap)) chosen.push(index);
      };
      tryAdd(0);
      for (let i = every; i < cliff.length - 1; i += every) tryAdd(i);
      for (const index of chosen.sort((a, b) => a - b)) {
        const tick = el("span", "mc-bar-tick" + (index === peakIndex ? " mc-bar-tick-peak" : ""), day(cliff[index].last_ship_date));
        tick.style.left = pos(index) + "%";
        if (index === 0) tick.classList.add("mc-bar-tick-start");
        if (index === last) tick.classList.add("mc-bar-tick-end");
        if (index === last && splitEnd) tick.classList.add("mc-bar-tick-second-line");
        axis.append(tick);
      }
    }
    const peak = cliff.find((c) => c.units === max);
    root.replaceChildren(
      el("p", "mc-alert", t("{units} units already cannot serve any shipment from today.", { units: num(alreadyIneligible) })),
      list,
      ...(axis ? [axis] : []),
      summary(t("The largest step is {date}, with {units} units.", { date: day(peak.last_ship_date), units: num(peak.units) })),
      tableAlternative(t("Expiry cliff"), [t("Last ship date"), t("Units")], cliff.map((c) => [day(c.last_ship_date), num(c.units)])));
  }

  // 6. What if: a slider over a precomputed series (shelf life of arriving lots, or delay).
  function renderWhatIf(root, series, options) {
    const { key, unit, unitOne, label, caption, captionOne, modelDays, startIndex = 0 } = options;
    const unitFor = (value) => (value === 1 && unitOne ? unitOne : unit);
    const max = Math.max(1, ...series.map((s) => s.baskets_on_time));
    const id = "mc-whatif-" + key;
    const field = el("label", "mc-slider");
    field.htmlFor = id;
    field.append(el("span", "", label));
    const input = el("input");
    input.type = "range";
    input.id = id;
    input.min = "0";
    input.max = String(series.length - 1);
    input.step = "1";
    input.value = String(startIndex);
    const ends = el("span", "mc-slider-ends");
    ends.append(
      el("span", "", series[0][key] + " " + unitFor(series[0][key])),
      el("span", "", series.at(-1)[key] + " " + unitFor(series.at(-1)[key]))
    );
    field.append(input, ends);
    const big = el("p", "mc-big");
    big.setAttribute("aria-live", "polite");
    const bars = el("ol", "mc-bars mc-bars-small");
    series.forEach((point) => {
      const item = el("li", "mc-bar");
      const fill = el("span", "mc-bar-fill");
      fill.style.height = Math.max(2, (point.baskets_on_time / max) * 100) + "%";
      fill.setAttribute("aria-hidden", "true");
      item.append(el("span", "mc-bar-value", num(point.baskets_on_time)), fill, el("span", "mc-bar-label", point[key] + " " + unitFor(point[key])));
      bars.append(item);
    });
    const show = () => {
      const index = Number(input.value);
      const point = series[index];
      const u = unitFor(point[key]);
      const cap = point.baskets_on_time === 1 && captionOne ? captionOne : caption;
      const params = { value: point[key], unit: u, daysUnit: unit };
      if (modelDays !== undefined) params.days = modelDays;
      big.replaceChildren(el("strong", "", num(point.baskets_on_time)), el("span", "", t(cap, params)));
      [...bars.children].forEach((bar, i) => bar.classList.toggle("mc-bar-on", i === index));
      input.setAttribute("aria-valuetext", point[key] + " " + u + ": " + num(point.baskets_on_time));
    };
    input.addEventListener("input", show);
    show();
    root.replaceChildren(field, big, bars,
      tableAlternative(label, [label, t("Orders on time")], series.map((s) => [s[key] + " " + unitFor(s[key]), num(s.baskets_on_time)])));
  }

  globalThis.RushProofMondayCharts = { waterfallCounts, shipmentScope, renderKpis, renderWaterfall, renderInbound, renderCurve, renderCliff, renderWhatIf };
})();
