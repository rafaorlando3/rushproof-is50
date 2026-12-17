(function () {
  "use strict";

  const els = {
    reloadBtn: document.getElementById("btn-reload-suppliers"),
    backLink: document.getElementById("supplier-back-link"),
    banner: document.getElementById("suppliers-banner"),
    content: document.getElementById("suppliers-content"),
    sourceAsOf: document.getElementById("source-as-of"),
    releaseStatusBadge: document.getElementById("release-status-badge"),
    caseAction: document.getElementById("case-action"),
    verification: document.getElementById("case-verification"),
    ctaRow: document.getElementById("supplier-cta-row"),
    recoveryLink: document.getElementById("supplier-recovery-link"),
    overdue: document.getElementById("overdue-eta"),
    caseOrderId: document.getElementById("case-order-id"),
    caseSku: document.getElementById("case-sku"),
    caseRequired: document.getElementById("case-required"),
    caseShipBy: document.getElementById("case-ship-by"),
    caseCutoff: document.getElementById("case-cutoff"),
    caseReleaseAllowed: document.getElementById("case-release-allowed"),
    shipmentsCountBadge: document.getElementById("shipments-count-badge"),
    shipmentsEmpty: document.getElementById("shipments-empty"),
    shipmentsTableWrap: document.getElementById("shipments-table-wrap"),
    shipmentsBody: document.getElementById("shipments-body"),
    overallRateBadge: document.getElementById("overall-rate-badge"),
    nativeVerification: document.getElementById("native-kpi-verification"),
    kpiOverallEligible: document.getElementById("kpi-overall-eligible"),
    kpiOverallSub: document.getElementById("kpi-overall-sub"),
    kpiOverallOnTime: document.getElementById("kpi-overall-ontime"),
    kpiOverallRate: document.getElementById("kpi-overall-rate"),
    kpiOverallLate: document.getElementById("kpi-overall-late"),
    suppliersEmpty: document.getElementById("suppliers-empty"),
    suppliersTableWrap: document.getElementById("suppliers-table-wrap"),
    suppliersPerfBody: document.getElementById("suppliers-perf-body"),
    evidencePanel: document.getElementById("delivery-evidence-panel"),
    evidenceBadge: document.getElementById("delivery-evidence-badge"),
    evidenceStatus: document.getElementById("delivery-evidence-status"),
    evidenceTableWrap: document.getElementById("delivery-evidence-table-wrap"),
    evidenceBody: document.getElementById("delivery-evidence-body"),
    exclusionsTotalBadge: document.getElementById("exclusions-total-badge"),
    exclusionsGrid: document.getElementById("exclusions-grid"),
  };

  let lastCoverage = null;
  let evidenceRequest;
  let evidenceTrigger;
  let evidenceNeedsRetry = false;
  const language = globalThis.HolidayRushLanguage;
  const historyLabels = new WeakMap();

  function text(source, values) {
    return language?.text(source, values) ?? (values
      ? source.replace(/\{([a-z]+)\}/g, (token, key) => values[key] ?? token)
      : source);
  }

  function message(el, source, values) {
    if (language) language.message(el, source, values);
    else {
      const next = text(source, values);
      if (el.textContent !== next) el.textContent = next;
    }
  }

  function labelHistory(button, supplier) {
    historyLabels.set(button, supplier);
    const description = text("Late delivery history for {supplier}", {supplier});
    button.setAttribute("aria-label", description);
    button.setAttribute("title", description);
  }

  function clearEl(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function setBadge(el, source, kind, values) {
    message(el, source, values);
    el.className = "badge badge-" + kind;
  }

  function setBanner(el, source, kind, values) {
    message(el, source, values);
    el.className = "banner banner-" + kind;
  }

  function formatVal(val) {
    if (val === null || val === undefined || val === "") return "None";
    if (typeof val === "object") return JSON.stringify(val);
    return String(val);
  }

  function formatRate(onTime, eligible) {
    if (typeof eligible !== "number" || typeof onTime !== "number" || eligible <= 0) {
      return "No denominator (0 eligible)";
    }
    const pct = (onTime / eligible) * 100;
    return pct.toFixed(1) + "% (" + onTime + "/" + eligible + ")";
  }

  // Dates in the chosen language; record IDs as a short code with the full ID in the tooltip.
  function displayDay(value, withoutYear) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatVal(value);
    const locale = language?.getLanguage?.() || "en";
    const parts = withoutYear ? {day: "numeric", month: "short"} : {day: "numeric", month: "short", year: "numeric"};
    return new Intl.DateTimeFormat(locale, {...parts, timeZone: "UTC"})
      .format(new Date(value + "T00:00:00Z"));
  }

  function shortCode(el, value) {
    const full = formatVal(value);
    el.textContent = full.length > 12 ? full.slice(0, 8) : full;
    if (full.length > 12) el.setAttribute("title", full);
    else el.removeAttribute("title");
  }

  function daysBetween(from, to) {
    return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
  }

  function humanExclusionLabel(key) {
    return String(key || "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }

  // First carrier to ask, only from a fully consistent carrier_priority (overdue ETA on purchases due by the
  // cut-off). Any doubt returns null and the general overdue notice stays as it was.
  const PRIORITY_KEYS = "as_of,rows,scope,sku";
  const ROW_KEYS = "carrier_id,carrier_name,shipments,sku,source,units";
  const cleanText = (value) => typeof value === "string" && value !== "" && value === value.trim();

  function carrierPriority(payload) {
    const sku = payload?.case?.sku;
    const count = payload?.overdue_eta_count;
    const priority = payload?.carrier_priority;
    if (!cleanText(sku) || payload.case.release_allowed !== false || payload.as_of !== "2026-12-11" ||
        !Number.isSafeInteger(count) || count <= 0 || !priority || typeof priority !== "object" ||
        Object.keys(priority).sort().join() !== PRIORITY_KEYS || priority.scope !== "overdue_eta_and_purchase_due" ||
        priority.sku !== sku || priority.as_of !== payload.as_of ||
        !Array.isArray(priority.rows) || priority.rows.length === 0) return null;
    if ("sku" in payload && payload.sku !== sku) return null;
    const carrierNames = new Set();
    const carriers = new Set();
    const shipments = new Set();
    let previous = Infinity;
    for (const row of priority.rows) {
      if (!row || typeof row !== "object" || Object.keys(row).sort().join() !== ROW_KEYS || row.sku !== sku ||
          !cleanText(row.carrier_id) || !cleanText(row.carrier_name) || row.source !== "official_csv" ||
          !Number.isSafeInteger(row.units) || row.units <= 0 || row.units > previous ||
          carriers.has(row.carrier_id) || !Array.isArray(row.shipments) || row.shipments.length === 0) return null;
      // The operator sees only a name. Two distinct IDs with the same label are ambiguous.
      const name = row.carrier_name.toLowerCase();
      if (carrierNames.has(name)) return null;
      carrierNames.add(name);
      carriers.add(row.carrier_id);
      previous = row.units;
      for (const id of row.shipments) {
        if (!cleanText(id) || shipments.has(id)) return null;
        shipments.add(id);
      }
    }
    const [first, second] = priority.rows;
    if ((second && second.units === first.units) || shipments.size > count) return null;
    return {due: shipments.size, count, date: priority.as_of, carrier: first.carrier_name, units: first.units};
  }

  const HOLD_ACTION = "Keep the basket on hold. Ask the supplier to confirm the arriving lot and its expiry.";

  function renderCaseSummary(payload) {
    const c = payload.case && typeof payload.case === "object" ? payload.case : {};
    const sourceText =
      typeof payload.source === "object" && payload.source !== null
        ? payload.source.name || payload.source.kind || JSON.stringify(payload.source)
        : formatVal(payload.source);

    message(els.sourceAsOf, "Source: {source} · Snapshot as of {date}", {
      source: sourceText, date: formatVal(payload.as_of),
    });
    // Fixed instruction from scripts/build_supplier_coverage.py. The payload's free text is never shown here, so a
    // missing, non-string or contradictory action cannot read as a release.
    message(els.caseAction, HOLD_ACTION);
    message(els.verification, "Lot validity is unverified. Expiry must be after {date}.", {
      date: displayDay(c.expiry_cutoff_exclusive),
    });
    const overdue = payload.overdue_eta_count;
    els.overdue.hidden = !Number.isInteger(overdue) || overdue <= 0;
    const priority = carrierPriority(payload);
    if (priority) {
      const number = new Intl.NumberFormat(language?.getLanguage?.() || "en");
      message(els.overdue,
        "{due} of {count} other shipments with a past ETA were requested for delivery by {date}. Check {carrier} first ({units} units in transit). Stock unconfirmed.",
        {due: number.format(priority.due), count: number.format(priority.count), date: displayDay(priority.date, true).replace(/\.$/, ""),
          carrier: priority.carrier, units: number.format(priority.units)});
    } else {
      message(els.overdue, overdue === 1
        ? "One additional shipment has a past ETA. Confirm its latest status separately."
        : "{count} additional shipments have past ETAs. Confirm their latest status separately.", {count: overdue});
    }
    shortCode(els.caseOrderId, c.order_id);
    els.caseSku.textContent = formatVal(c.sku);
    els.caseRequired.textContent = formatVal(c.required_units);
    els.caseShipBy.textContent = displayDay(c.ship_by);
    els.caseCutoff.textContent = displayDay(c.expiry_cutoff_exclusive);

    setBadge(els.releaseStatusBadge, "Hold for lot confirmation", "warn");
    message(els.caseReleaseAllowed, "Hold until receipt and shelf life are confirmed");
  }

  // Who to confirm first (design explored in v0). A fixed, stated rule ranks the announced shipments:
  // those due by the ship date with enough units first, then the supplier's on-time rate from the verified
  // delivery history, then the earlier ETA. It orders confirmations; it never releases the basket.
  function rankShipments(list, basket, performance) {
    const rates = new Map();
    for (const sup of Array.isArray(performance?.suppliers) ? performance.suppliers : []) {
      if (typeof sup?.supplier_id === "string" && typeof sup.eligible === "number" && sup.eligible > 0 &&
          typeof sup.on_time === "number") {
        rates.set(sup.supplier_id, sup.on_time / sup.eligible);
      }
    }
    const due = (row) => typeof row.eta === "string" && typeof basket?.ship_by === "string" && row.eta <= basket.ship_by &&
      Number.isInteger(row.quantity) && Number.isInteger(basket?.required_units) && row.quantity >= basket.required_units;
    return list.map((row, index) => ({row, index, due: due(row), rate: rates.get(row.supplier_id)}))
      .sort((a, b) => (Number(b.due) - Number(a.due))
        || ((b.rate ?? -1) - (a.rate ?? -1))
        || String(a.row.eta).localeCompare(String(b.row.eta))
        || a.index - b.index);
  }

  function cell(className, labelSource, valueText, subText, interactive = false) {
    const box = document.createElement("div");
    box.className = "rp-sup-cell " + className;
    const label = document.createElement("span");
    label.className = "rp-sup-k";
    message(label, labelSource);
    const value = document.createElement(interactive ? "button" : "span");
    value.className = "rp-sup-v";
    value.textContent = valueText;
    box.append(label, value);
    if (subText) {
      const sub = document.createElement("span");
      sub.className = "rp-sup-s";
      box.append(sub);
      return {box, sub, value};
    }
    return {box, sub: null};
  }

  // Older exports omit case identifiers on shipments and status on the simulation lead.
  // Check any explicit claim against the held order before showing even the contact plan.
  function linkedToCase(item, basket) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const warehouse = basket.warehouse ?? basket.warehouse_id;
    return (item.order_id === undefined || item.order_id === basket.order_id) &&
      (item.sku === undefined || item.sku === basket.sku) &&
      (item.warehouse === undefined || item.warehouse === warehouse) &&
      (item.warehouse_id === undefined || item.warehouse_id === warehouse) &&
      (item.status === undefined || item.status === "Shipped") &&
      (item.release_allowed === undefined || item.release_allowed === false) &&
      (item.shelf_life_verified === undefined || item.shelf_life_verified === false);
  }

  // Only the case can authorize the hold. A shipment row describes a forecast,
  // never an inventory lot, and older responses may not have a transport status.
  function forecastEligible(row, list, basket, asOf) {
    if (!row || !Array.isArray(list) || !list.includes(row) || !list.every(Boolean) ||
        list.filter(item => item.shipment_id === row.shipment_id).length !== 1 ||
        basket?.release_allowed !== false || row.shelf_life_verified !== false ||
        row.status !== "Shipped" || !Number.isSafeInteger(row.quantity) || row.quantity < 1) return false;
    if (![row.shipment_id, row.purchase_order_id, row.supplier_id, row.supplier_name,
      basket.order_id, basket.sku].every(cleanText)) return false;
    if (("sku" in row && row.sku !== basket.sku) ||
        ("order_id" in row && row.order_id !== basket.order_id) ||
        ("release_allowed" in row && row.release_allowed !== false)) return false;
    const fields = ["shipment_id", "purchase_order_id", "supplier_id", "supplier_name", "status",
      "shelf_life_verified", "quantity", "eta", "sku", "order_id", "release_allowed"];
    return Object.keys(row).every(key => fields.includes(key)) &&
      [asOf, row.eta, basket.ship_by].every(isValidIsoDate) && asOf <= row.eta && row.eta <= basket.ship_by;
  }

  let activeForecast = null;
  function closeForecast() {
    if (!activeForecast) return;
    const { button, panel, scene } = activeForecast;
    activeForecast = null;
    scene.stop();
    panel.hidden = true;
    clearEl(panel);
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-describedby", panel.id + "-margin");
  }

  function attachForecast(item, eta, row, basket, position, restore) {
    const panel = document.createElement("div");
    panel.id = "rp-forecast-" + position;
    panel.className = "rp-forecast-panel";
    panel.hidden = true;
    const button = eta.value;
    button.type = "button";
    button.className = "rp-sup-v rp-forecast-toggle";
    button.setAttribute("aria-label", text("Supplier forecast for {supplier}, {date}", {
      supplier: row.supplier_name, date: button.textContent
    }));
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", panel.id);
    eta.sub.id = panel.id + "-margin";
    button.setAttribute("aria-describedby", eta.sub.id);
    item.append(panel);

    function openForecast(instant) {
      closeForecast();
      const legend = document.createElement("div");
      const warning = document.createElement("strong");
      warning.id = panel.id + "-status";
      warning.textContent = text("Arrival not confirmed");
      const forecast = document.createElement("p");
      forecast.textContent = text("{supplier} · {quantity} units of {sku} · ETA {date}", {
        supplier: row.supplier_name, quantity: row.quantity, sku: basket.sku, date: displayDay(row.eta)
      });
      legend.append(warning, forecast);
      const art = document.createElement("div");
      art.className = "rp-forecast-art";
      art.setAttribute("aria-hidden", "true");
      panel.append(legend, art);
      panel.hidden = false;
      button.setAttribute("aria-expanded", "true");
      button.setAttribute("aria-describedby", warning.id + " " + eta.sub.id);
      // Expose the forecast without scrolling its date behind the fixed shell.
      if (!instant) {
        const style = getComputedStyle(button);
        const top = parseFloat(style.scrollMarginTop) || 0;
        const bottom = window.innerHeight - (parseFloat(style.scrollMarginBottom) || 0);
        const room = button.getBoundingClientRect().top - top;
        const cut = panel.getBoundingClientRect().bottom - bottom;
        const shift = Math.min(room, Math.max(0, cut));
        if (shift) window.scrollBy({top: shift, behavior: "instant"});
      }
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
      const painting = drawForecastTruck(art, instant || !reduce || reduce.matches);
      const stop = () => painting.stop();
      reduce?.addEventListener?.("change", stop);
      activeForecast = {
        row, button, panel,
        scene: { stop() { reduce?.removeEventListener?.("change", stop); stop(); } }
      };
    }

    button.addEventListener("click", () => {
      if (activeForecast?.button === button) closeForecast();
      else openForecast(false);
    });
    button.addEventListener("keydown", event => {
      if (event.key === "Escape" && activeForecast?.button === button && !event.defaultPrevented) {
        event.preventDefault();
        closeForecast();
        button.focus({preventScroll: true});
      }
    });
    if (restore?.row === row) {
      openForecast(true);
      if (restore.focused) button.focus({preventScroll: true});
    }
  }

  // Card 1: decorative forecast truck (static SVG + optional single-run motion, no event wiring).
  let forecastTruckMaskSeq = 0;

  function truckSvgEl(tag, attrs) {
    const el = typeof document.createElementNS === "function"
      ? document.createElementNS("http://www.w3.org/2000/svg", tag)
      : document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    }
    return el;
  }

  function truckReducedMotion() {
    try {
      return typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
    } catch {
      return false;
    }
  }

  function buildTruckWheel(cx) {
    const g = truckSvgEl("g", { "data-wheel": "", class: "rp-sup-truck-tb" });
    g.appendChild(truckSvgEl("circle", { cx, cy: 135, r: 8.5, class: "rp-sup-t-f-ink" }));
    g.appendChild(truckSvgEl("circle", { cx, cy: 135, r: 3.2, class: "rp-sup-t-f-s3" }));
    g.appendChild(truckSvgEl("path", { d: `M${cx} 128.5v2.5`, class: "rp-sup-t-st rp-sup-t-s-s3", "stroke-width": 1.6 }));
    return g;
  }

  function drawForecastTruck(root, instant) {
    if (!root) return { stop() {} };
    while (root.firstChild) root.removeChild(root.firstChild);

    forecastTruckMaskSeq += 1;
    const maskId = `rp-sup-truck-mask-${forecastTruckMaskSeq}`;
    const shouldAnimate = instant !== true && !truckReducedMotion();

    const svg = truckSvgEl("svg", {
      viewBox: "0 0 320 180",
      class: "rp-sup-truck-stage",
      "aria-hidden": "true",
      focusable: "false",
      "data-truck-motion": shouldAnimate ? "playing" : "static",
    });

    const defs = truckSvgEl("defs");
    const mask = truckSvgEl("mask", { id: maskId, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: 320, height: 180 });
    mask.appendChild(truckSvgEl("path", {
      "data-route": "",
      d: "M-4 138 H218",
      stroke: "#ffffff",
      "stroke-width": 10,
      fill: "none",
      pathLength: 1,
      "stroke-dasharray": 1,
    }));
    defs.appendChild(mask);
    svg.appendChild(defs);

    // Horizon, ground, road and dashed forecast route stopping before the dock
    svg.appendChild(truckSvgEl("path", { d: "M0 110 C40 98 76 104 116 97 C156 90 190 98 240 94 V122 H0Z", class: "rp-sup-t-f-s2" }));
    svg.appendChild(truckSvgEl("rect", { x: 0, y: 122, width: 320, height: 58, class: "rp-sup-t-f-s2" }));
    svg.appendChild(truckSvgEl("rect", { x: 0, y: 124, width: 320, height: 30, class: "rp-sup-t-f-s3" }));
    svg.appendChild(truckSvgEl("path", { d: "M0 124 H320 M0 154 H320", class: "rp-sup-t-st rp-sup-t-s-line", "stroke-width": 1.5 }));
    svg.appendChild(truckSvgEl("path", {
      d: "M-4 138 H218",
      class: "rp-sup-t-st rp-sup-t-s-b",
      "stroke-width": 2.5,
      "stroke-dasharray": "7 7",
      mask: `url(#${maskId})`,
    }));

    // Closed warehouse dock (x = 240..320)
    const dock = truckSvgEl("g");
    dock.appendChild(truckSvgEl("path", { d: "M240 64 l12 -12 h68 v12z", class: "rp-sup-t-f-s3" }));
    dock.appendChild(truckSvgEl("rect", { x: 240, y: 64, width: 80, height: 60, class: "rp-sup-t-f-s" }));
    dock.appendChild(truckSvgEl("path", { d: "M240 64 H320", class: "rp-sup-t-st rp-sup-t-s-line", "stroke-width": 1.5 }));
    dock.appendChild(truckSvgEl("rect", { x: 262, y: 71, width: 30, height: 7, rx: 3.5, class: "rp-sup-t-f-bs" }));
    dock.appendChild(truckSvgEl("rect", { x: 254, y: 84, width: 46, height: 40, rx: 2.5, class: "rp-sup-t-f-s2" }));
    dock.appendChild(truckSvgEl("path", { d: "M256 92 H298 M256 100 H298 M256 108 H298 M256 116 H298", class: "rp-sup-t-st rp-sup-t-s-line", "stroke-width": 1.2 }));
    dock.appendChild(truckSvgEl("rect", { x: 250, y: 112, width: 4, height: 12, rx: 1.5, class: "rp-sup-t-f-ink" }));
    dock.appendChild(truckSvgEl("rect", { x: 300, y: 112, width: 4, height: 12, rx: 1.5, class: "rp-sup-t-f-ink" }));
    svg.appendChild(dock);

    // Stop marker at x = 224 (between truck front and closed dock)
    const stopMark = truckSvgEl("g", { "data-stop": "", class: "rp-sup-truck-tb" });
    stopMark.appendChild(truckSvgEl("path", { d: "M224 126 V152", class: "rp-sup-t-st rp-sup-t-s-muted", "stroke-width": 1.5, "stroke-dasharray": "2 3" }));
    stopMark.appendChild(truckSvgEl("circle", { cx: 224, cy: 122, r: 3.2, class: "rp-sup-t-f-muted" }));
    svg.appendChild(stopMark);

    // Truck resting cleanly before the stop marker (x = 118..212.5)
    const truck = truckSvgEl("g", { "data-truck": "" });
    truck.appendChild(truckSvgEl("ellipse", { cx: 166, cy: 143, rx: 54, ry: 4, class: "rp-sup-t-sh" }));
    truck.appendChild(truckSvgEl("path", { d: "M118 98 l7 -7 h56 l-7 7z", class: "rp-sup-t-f-s2" }));
    truck.appendChild(truckSvgEl("rect", { x: 118, y: 98, width: 56, height: 36, rx: 4, class: "rp-sup-t-f-s" }));
    truck.appendChild(truckSvgEl("rect", { x: 118.75, y: 98.75, width: 54.5, height: 34.5, rx: 3.5, class: "rp-sup-t-st rp-sup-t-s-line", "stroke-width": 1.5 }));
    truck.appendChild(truckSvgEl("rect", { x: 124, y: 110, width: 44, height: 5, rx: 2.5, class: "rp-sup-t-f-bm" }));
    truck.appendChild(truckSvgEl("path", { d: "M131 120 h30", class: "rp-sup-t-st rp-sup-t-s-line", "stroke-width": 1.2 }));
    truck.appendChild(truckSvgEl("path", { d: "M176 106 h20 q6 0 9 5 l6 10 q1.5 2.5 1.5 5 v6 q0 2 -2 2 h-34.5 z", class: "rp-sup-t-f-b" }));
    truck.appendChild(truckSvgEl("path", { d: "M186 110 h9 q3 0 4.5 2.5 l4 6.5 h-17.5 z", class: "rp-sup-t-f-bs" }));
    truck.appendChild(truckSvgEl("rect", { x: 207, y: 126, width: 5, height: 3, rx: 1.5, class: "rp-sup-t-f-s" }));
    truck.appendChild(buildTruckWheel(136));
    truck.appendChild(buildTruckWheel(196));
    svg.appendChild(truck);

    root.appendChild(svg);

    return { stop() { svg.setAttribute("data-truck-motion", "static"); } };
  }

  function renderShipments(shipments, lead, basket, performance, asOf) {
    const restore = activeForecast && {row: activeForecast.row, focused: activeForecast.button === document.activeElement};
    closeForecast();
    clearEl(els.shipmentsBody);
    const list = Array.isArray(shipments) ? shipments : [];
    // Use the same inclusive bounds as rank_shipments. Never infer an arrival from its ETA.
    const end = basket?.ship_by;
    const inWindow = list.length > 0 && isValidIsoDate(asOf) && isValidIsoDate(end) &&
      list.every((row) => isValidIsoDate(row?.eta) && asOf <= row.eta && row.eta <= end);
    if (inWindow) {
      const shortDate = (day) => displayDay(day, true).replace(/\.$/, "");
      setBadge(
        els.shipmentsCountBadge,
        list.length === 1 ? "{count} shipment · ETA {date} to {end}" : "{count} shipments · ETA {date} to {end}",
        "neutral",
        {count: list.length, date: shortDate(asOf), end: shortDate(end)}
      );
    } else {
      setBadge(
        els.shipmentsCountBadge,
        list.length === 1 ? "{count} shipment" : "{count} shipments",
        "neutral",
        {count: list.length}
      );
    }

    if (!list.length) {
      els.shipmentsEmpty.classList.remove("hidden");
      els.shipmentsTableWrap.classList.add("hidden");
      return;
    }

    els.shipmentsEmpty.classList.add("hidden");
    els.shipmentsTableWrap.classList.remove("hidden");

    const ranked = rankShipments(list, basket, performance);
    for (const [position, {row, due, rate}] of ranked.entries()) {
      const item = document.createElement("li");
      item.className = "rp-sup" + (position === 0 ? " rp-sup-first" : "");

      const rank = document.createElement("span");
      rank.className = "rp-sup-rank";
      rank.textContent = String(position + 1);

      const main = document.createElement("div");
      main.className = "rp-sup-main";
      const name = document.createElement("p");
      name.className = "rp-sup-name";
      name.textContent = formatVal(row.supplier_name);
      if (typeof row.supplier_id === "string") name.setAttribute("title", row.supplier_id);
      const meta = document.createElement("p");
      meta.className = "rp-sup-meta";
      const code = document.createElement("code");
      shortCode(code, row.shipment_id);
      meta.append(code);
      if (lead === row) {
        const flag = document.createElement("span");
        flag.className = "rp-sup-flag";
        message(flag, "Used in simulation · earliest eligible ETA");
        meta.append(flag);
      }
      main.append(name, meta);

      const interactive = forecastEligible(row, list, basket, asOf);
      const eta = cell("rp-sup-eta", "Expected", displayDay(row.eta, true), true, interactive);
      if (eta.sub && typeof basket?.ship_by === "string" && typeof row.eta === "string") {
        const margin = daysBetween(row.eta, basket.ship_by);
        message(eta.sub, margin > 0 ? "{days} days before the ship date" : margin === 0 ? "On the ship date" : "After the ship date",
          {days: margin});
      }
      const units = cell("rp-sup-units", "Units", formatVal(row.quantity));

      const meterBox = document.createElement("div");
      meterBox.className = "rp-sup-cell rp-sup-meter";
      const meterLabel = document.createElement("span");
      meterLabel.className = "rp-sup-k";
      message(meterLabel, "On time");
      const meterRow = document.createElement("span");
      meterRow.className = "rp-sup-meter-row";
      const meter = document.createElement("span");
      meter.className = "rp-sup-bar";
      meter.setAttribute("aria-hidden", "true");
      const fill = document.createElement("span");
      fill.setAttribute("style", "width:" + (rate === undefined ? 0 : Math.round(rate * 1000) / 10) + "%");
      meter.append(fill);
      const pct = document.createElement("span");
      pct.className = "rp-sup-v";
      if (rate === undefined) message(pct, "No history");
      else pct.textContent = new Intl.NumberFormat(language?.getLanguage?.() || "en",
        {style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1}).format(rate);
      meterRow.append(meter, pct);
      meterBox.append(meterLabel, meterRow);

      const chip = document.createElement("span");
      chip.className = row.shelf_life_verified === true ? "rp-sup-chip rp-sup-chip-ok" : "rp-sup-chip rp-sup-chip-warn";
      message(chip, row.shelf_life_verified === true ? "Verified" : "Expiry to confirm");
      if (!due) {
        const late = document.createElement("span");
        late.className = "rp-sup-chip rp-sup-chip-muted";
        message(late, "Does not meet this basket's requirements");
        item.classList.add("rp-sup-out");
        item.append(rank, main, eta.box, units.box, meterBox, chip, late);
      } else {
        item.append(rank, main, eta.box, units.box, meterBox, chip);
      }
      els.shipmentsBody.appendChild(item);
      if (interactive) attachForecast(item, eta, row, basket, position, restore);
    }
  }

  // Next to the simulation link: which shipment to confirm first (the first row of rankShipments, due by the ship
  // date with enough units) and which one the simulation uses (the server's simulation_lead). The lead is shown only
  // when it matches exactly one listed shipment with an ETA inside the window, a positive quantity, unconfirmed
  // expiry and no conflicting field. Older payloads that carry only the three IDs, or rows without a status, still
  // pass. Any doubt hides the plan and the link, and the basket stays on hold. An ETA is never read as a delivery.
  const LEAD_IDS = ["shipment_id", "purchase_order_id", "supplier_id"];
  const LEAD_FIELDS = new Set([...LEAD_IDS, "supplier_name", "eta", "quantity", "shelf_life_verified"]);
  const PLAN_SAME = "Contact the same shipment’s supplier first. It has the earliest eligible ETA.";
  const PLAN_CONFIRM_RATE =
    "Confirm {supplier} · {shipment} first. Best on-time rate ({rate}).";
  const PLAN_CONFIRM_ETA =
    "Confirm {supplier} · {shipment} first. Earliest eligible ETA.";
  const PLAN_SIMULATE = "Simulate the earliest eligible ETA.";

  // Verify, never select a substitute. A supplier ETA is not a receipt. Older
  // snapshots may carry only lead IDs and omit shipment status.
  function coveragePlan(payload) {
    const {simulation_lead: lead, shipments, as_of: day, performance} = payload;
    const {ship_by: end, required_units: required} = payload.case;
    const validId = value => typeof value === "string" && !!value && value.trim() === value;
    if (payload.simulation_available !== true || !lead || !LEAD_IDS.every(key => validId(lead[key])) ||
        !isValidIsoDate(day) || !isValidIsoDate(end) || !Number.isSafeInteger(required) || required < 1) return null;

    const ids = new Set();
    for (const row of shipments) {
      if (!LEAD_IDS.every(key => validId(row[key])) || ids.has(row.shipment_id) ||
          !validId(row.supplier_name) || row.shelf_life_verified !== false ||
          (row.status !== undefined && row.status !== "Shipped") ||
          !Number.isSafeInteger(row.quantity) || row.quantity < 1 ||
          !isValidIsoDate(row.eta) || row.eta < day || row.eta > end) return null;
      ids.add(row.shipment_id);
    }
    // Validate the announced lead against this case's minimum shortfall.
    // If the evidence cannot justify the earliest ETA, leave the link hidden.
    const eligible = shipments.filter(row => row.quantity >= required);
    const keys = ["eta", "shipment_id", "purchase_order_id"];
    const row = eligible.sort((a, b) => {
      for (const key of keys) if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
      return 0;
    })[0];
    if (!row || Object.keys(lead).some(key =>
      (LEAD_FIELDS.has(key) || Object.hasOwn(row, key)) && lead[key] !== row[key])) return null;
    const stats = performance.suppliers ?? [];
    if (!Array.isArray(stats) || stats.some(s => !Number.isSafeInteger(s?.eligible) ||
        !Number.isSafeInteger(s?.on_time) || s.on_time < 0 || s.on_time > s.eligible)) return null;
    const top = rankShipments(shipments, payload.case, performance)[0];
    const collision = new Set([...ids].map(planShortId)).size < ids.size;
    return {first: top.row, rate: top.rate, lead: row, collision};
  }

  function planShortId(value) {
    return value.length > 12 ? value.slice(0, 8) : value;
  }

  function clearPlan() {
    const box = document.getElementById("supplier-plan");
    const confirm = document.getElementById("supplier-confirm-plan");
    const simulate = document.getElementById("supplier-simulate-plan");
    if (els.recoveryLink) message(els.recoveryLink, "Simulate this shipment");
    if (box) box.hidden = true;
    if (confirm) message(confirm, "");
    if (simulate) {
      message(simulate, "");
      simulate.hidden = true;
    }
  }

  function renderPlan(plan) {
    const box = document.getElementById("supplier-plan");
    const confirm = document.getElementById("supplier-confirm-plan");
    const simulate = document.getElementById("supplier-simulate-plan");
    if (!box || !confirm || !simulate || !plan) return;
    const names = (row) => ({supplier: row.supplier_name.trim(), shipment: plan.collision ? row.shipment_id : planShortId(row.shipment_id)});
    // Contact priority can differ from the shipment the verified recovery deck uses.
    message(els.recoveryLink, "Simulate {supplier} · {shipment}", names(plan.lead));
    // Keep exact localized text and full ID on prefix collisions.
    const link = els.recoveryLink;
    const suffix = " · " + names(plan.lead).shipment;
    if (link && typeof link.replaceChildren === "function" && link.textContent.endsWith(suffix)) {
      const name = document.createElement("span");
      name.textContent = link.textContent.slice(0, -suffix.length);
      const ref = document.createElement("small");
      ref.textContent = suffix;
      link.replaceChildren(name, ref);
    }
    if (plan.first === plan.lead) {
      message(confirm, PLAN_SAME);
      message(simulate, "");
      simulate.hidden = true;
    } else {
      if (plan.rate === undefined) {
        message(confirm, PLAN_CONFIRM_ETA, names(plan.first));
      } else {
        const rate = new Intl.NumberFormat(language?.getLanguage?.() || "en",
          {style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1}).format(plan.rate);
        message(confirm, PLAN_CONFIRM_RATE, {...names(plan.first), rate});
      }
      message(simulate, PLAN_SIMULATE);
      simulate.hidden = false;
    }
    box.hidden = false;
  }

  function isValidIsoDate(val) {
    if (typeof val !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
    const parsed = new Date(val + "T00:00:00Z");
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === val;
  }

  function validateNativeVerification(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const source = typeof raw.source === "string" ? raw.source.trim() : "";
    const warehouseId = typeof raw.warehouse_id === "string" ? raw.warehouse_id.trim() : "";
    if (!source || raw.cube !== "IS50SupplierDelivery" || !isValidIsoDate(raw.as_of) || !warehouseId) {
      return null;
    }
    if (!Number.isInteger(raw.supplier_count) || raw.supplier_count < 0) {
      return null;
    }
    return {
      source: source,
      cube: raw.cube,
      as_of: raw.as_of,
      warehouse_id: warehouseId,
      supplier_count: raw.supplier_count,
    };
  }

  function renderNativeVerification(raw, asOf) {
    if (!els.nativeVerification) return;
    const verified = validateNativeVerification(raw);
    if (!verified || verified.as_of !== asOf) {
      message(els.nativeVerification, "");
      els.nativeVerification.hidden = true;
      return;
    }
    message(els.nativeVerification, verified.supplier_count === 1
      ? "Verified by {source} · {count} supplier · snapshot {date}"
      : "Verified by {source} · {count} suppliers · snapshot {date}",
    {source: verified.source, count: verified.supplier_count, date: verified.as_of});
    els.nativeVerification.hidden = false;
  }

  function checkSupplierRequest(signal) {
    if (signal.aborted) throw signal.reason ?? new Error("Supplier request aborted");
  }

  function labelSpan(source) {
    const span = document.createElement("span");
    span.className = "rp-late-label";
    span.setAttribute("aria-hidden", "true");
    message(span, source);
    return span;
  }

  function putShortDetails(cell, ids, label) {
    const full = ids.join(", ");
    cell.setAttribute("title", full);
    const details = document.createElement("details");
    details.className = "rp-late-id";
    const summary = document.createElement("summary");
    const short = document.createElement("span");
    short.textContent = ids.map(id => id.length > 12 ? id.slice(0, 8) : id).join(", ");
    // Keep the column name in the table header, use a short caption on phones.
    const caption = label === "Shipment ID" ? "Shipment" : ids.length === 1 ? "Purchase Order" : label;
    summary.append(labelSpan(caption), short);
    const complete = document.createElement("span");
    complete.className = "rp-late-full";
    complete.textContent = full;
    details.append(summary, complete);
    cell.append(details);
  }

  function resetDeliveryEvidence() {
    evidenceRequest?.abort();
    evidenceRequest = null;
    evidenceTrigger?.setAttribute("aria-pressed", "false");
    evidenceTrigger = null;
    evidenceNeedsRetry = false;
    els.evidencePanel.classList.add("hidden");
    els.evidenceTableWrap.classList.add("hidden");
    message(els.evidenceStatus, "");
    clearEl(els.evidenceBody);
  }

  async function loadSupplierDeliveryEvidence(orderId, supplier, cutoff, triggerButton) {
    if (els.content.classList.contains("hidden")) return;
    const supplierId = supplier.supplier_id;
    const alreadyOpen = evidenceTrigger === triggerButton && !evidenceNeedsRetry;
    resetDeliveryEvidence();
    if (alreadyOpen) {
      triggerButton.focus();
      return;
    }
    const label = historyLabels.get(triggerButton) || supplier.supplier_name || supplierId;
    evidenceTrigger = triggerButton;
    evidenceTrigger.setAttribute("aria-pressed", "true");
    els.evidencePanel.classList.remove("hidden");
    // Start at the supplier context. Do not pull focus back when the request finishes.
    document.getElementById("delivery-evidence-heading").focus?.({preventScroll: true});
    els.evidencePanel.scrollIntoView({block: "start"});
    setBadge(els.evidenceBadge, "Loading…", "neutral");
    message(els.evidenceStatus, "Loading late deliveries for {supplier}…", {supplier: label});

    const request = new AbortController();
    evidenceRequest = request;
    const query = new URLSearchParams({order_id: orderId, supplier_id: supplierId});
    const timer = setTimeout(() => request.abort(), 10000);
    try {
      const response = await fetch("/api/supplier-delivery-evidence?" + query, {signal: request.signal});
      checkSupplierRequest(request.signal);
      if (response.status === 404) {
        setBadge(els.evidenceBadge, "Unavailable", "neutral");
        message(els.evidenceStatus, "Delivery history is unavailable for {supplier}.", {supplier: label});
        return;
      }
      if (!response.ok) throw new Error("Unable to load evidence");
      const evidence = await response.json();
      checkSupplierRequest(request.signal);
      const counts = evidence.counts;
      const shipments = evidence.shipments;
      if (evidence.status !== "ready" || evidence.supplier_id !== supplierId || evidence.as_of !== cutoff ||
          counts?.late !== supplier.late || counts?.on_time !== supplier.on_time || counts?.eligible !== supplier.eligible ||
          !Array.isArray(shipments) || shipments.length !== Math.min(5, supplier.late)) {
        throw new Error("Delivery evidence did not match the scoreboard");
      }
      if (!counts.eligible) {
        setBadge(els.evidenceBadge, "No data", "neutral");
        message(els.evidenceStatus, "No eligible deliveries recorded for {supplier}.", {supplier: label});
        return;
      }
      if (!shipments.length) {
        setBadge(els.evidenceBadge, "0 late", "ok");
        message(els.evidenceStatus, "No late deliveries among {count} eligible shipments for {supplier}.", {
          count: counts.eligible, supplier: label,
        });
        return;
      }

      const rows = shipments.map(item => {
        const row = document.createElement("tr");
        row.setAttribute("role", "row");
        for (const [index, label] of ["Shipment ID", "Verified Purchase Orders", "Committed", "Delivered", "Days Late"].entries()) {
          const cell = document.createElement("td");
          cell.setAttribute("role", "cell");
          if (index < 2) {
            cell.className = "mono";
            putShortDetails(cell, index === 0 ? [item.shipment_id] : item.purchase_order_ids, label);
          } else if (index < 4) {
            const day = document.createElement("time");
            day.dateTime = index === 2 ? item.committed_on : item.delivered_on;
            day.textContent = displayDay(day.dateTime);
            cell.append(labelSpan(label), day);
          } else {
            cell.className = "num";
            cell.textContent = String(item.days_late);
            // The mobile label must not become part of the numeric cell value.
            const caption = document.createElement("span");
            caption.className = "rp-late-unit";
            caption.setAttribute("aria-hidden", "true");
            caption.dataset.label = text(label);
            cell.appendChild(caption);
          }
          row.appendChild(cell);
        }
        return row;
      });
      for (const row of rows) els.evidenceBody.appendChild(row);
      setBadge(els.evidenceBadge, "{visible} of {total} late", "warn", {visible: shipments.length, total: counts.late});
      message(els.evidenceStatus, "Latest late deliveries for {supplier} as of {date}.", {supplier: label, date: cutoff});
      els.evidenceTableWrap.classList.remove("hidden");
    } catch {
      // Closing the panel or switching suppliers revokes ownership. A timeout
      // keeps it so the same button can retry immediately, just as for HTTP errors.
      if (evidenceRequest !== request) return;
      evidenceNeedsRetry = true;
      setBadge(els.evidenceBadge, "Unavailable", "warn");
      message(els.evidenceStatus, "Could not load delivery history for {supplier}. Select the supplier to retry.", {
        supplier: label,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function bindSupplierMetricLabels() {
    // Keep mobile captions out of numeric text and use the same keys as the headers.
    const captions = ["Eligible", "On Time", "Late", "On-Time Rate"].map(key => text(key));
    for (const row of els.suppliersPerfBody.children) {
      for (let index = 2; index < 6; index += 1) {
        const cell = row.children[index];
        cell.dataset.label = captions[index - 2];
      }
    }
  }

  function renderPerformance(performance, asOf, orderId) {
    const perf = performance && typeof performance === "object" ? performance : {};
    const overall = perf.overall && typeof perf.overall === "object" ? perf.overall : {};
    const suppliers = Array.isArray(perf.suppliers) ? perf.suppliers : [];
    const exclusions = perf.exclusions && typeof perf.exclusions === "object" ? perf.exclusions : {};

    resetDeliveryEvidence();
    renderNativeVerification(perf.native_verification, perf.as_of);

    const eligible = overall.eligible;
    const onTime = overall.on_time;
    const late = overall.late;

    els.kpiOverallEligible.textContent = formatVal(eligible);
    message(els.kpiOverallSub, "Delivered on or before {date}", {date: formatVal(asOf)});
    els.kpiOverallOnTime.textContent = formatVal(onTime);
    const overallRate = formatRate(onTime, eligible);
    if (overallRate === "No denominator (0 eligible)") {
      message(els.kpiOverallRate, "Rate: No denominator (0 eligible)");
    } else {
      message(els.kpiOverallRate, "Rate: {rate}", {rate: overallRate});
    }
    els.kpiOverallLate.textContent = formatVal(late);

    if (typeof eligible === "number" && eligible > 0 && typeof onTime === "number") {
      const pct = ((onTime / eligible) * 100).toFixed(1);
      setBadge(els.overallRateBadge, "Overall: {percent}% on time", "neutral", {percent: pct});
    } else {
      setBadge(els.overallRateBadge, "Overall: no eligible deliveries", "warn");
    }

    clearEl(els.suppliersPerfBody);
    if (!suppliers.length) {
      els.suppliersEmpty.classList.remove("hidden");
      els.suppliersTableWrap.classList.add("hidden");
    } else {
      els.suppliersEmpty.classList.add("hidden");
      els.suppliersTableWrap.classList.remove("hidden");

      // Also disambiguate matching names in the accessible action and the opened history.
      const names = new Set();
      const duplicates = new Set();
      for (const {supplier_name: name} of suppliers) {
        if (names.has(name)) duplicates.add(name);
        names.add(name);
      }
      for (const sup of suppliers) {
        const tr = document.createElement("tr");

        const tdName = document.createElement("td");
        tdName.textContent = formatVal(sup.supplier_name);

        const tdId = document.createElement("td");
        tdId.className = "mono";
        tdId.textContent = formatVal(sup.supplier_id);

        const tdElig = document.createElement("td");
        tdElig.className = "num";
        tdElig.textContent = formatVal(sup.eligible);

        const tdOn = document.createElement("td");
        tdOn.className = "num";
        tdOn.textContent = formatVal(sup.on_time);

        const tdLate = document.createElement("td");
        tdLate.className = "num";
        tdLate.textContent = formatVal(sup.late);

        const tdRate = document.createElement("td");
        tdRate.className = "num";
        if (typeof sup.eligible !== "number" || sup.eligible <= 0) {
          tdRate.classList.add("muted-cell");
          message(tdRate, "No denominator (0 eligible)");
        } else {
          tdRate.textContent = formatRate(sup.on_time, sup.eligible);
        }

        if (orderId && typeof sup.supplier_id === "string" && sup.supplier_id) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "btn btn-secondary evidence-button";
          button.dataset.supplierId = sup.supplier_id;
          button.setAttribute("aria-pressed", "false");
          button.setAttribute("aria-controls", "delivery-evidence-panel");
          const supplierLabel = sup.supplier_name && duplicates.has(sup.supplier_name)
            ? sup.supplier_name + " (" + sup.supplier_id + ")"
            : sup.supplier_name || sup.supplier_id;
          labelHistory(button, supplierLabel);
          message(button, "History");
          button.addEventListener("click", () => loadSupplierDeliveryEvidence(orderId, sup, perf.as_of, button));
          tdName.appendChild(button);
        }

        tr.appendChild(tdName);
        tr.appendChild(tdId);
        tr.appendChild(tdElig);
        tr.appendChild(tdOn);
        tr.appendChild(tdLate);
        tr.appendChild(tdRate);
        tr.setAttribute("role", "row");
        for (const cell of tr.children) cell.setAttribute("role", "cell");
        els.suppliersPerfBody.appendChild(tr);
      }
      bindSupplierMetricLabels();
    }

    clearEl(els.exclusionsGrid);
    const entries = Object.entries(exclusions).filter(([, count]) => count > 0);
    let totalExcluded = 0;
    for (const [, val] of entries) {
      if (typeof val === "number") totalExcluded += val;
    }
    setBadge(els.exclusionsTotalBadge, "{count} excluded", "neutral", {count: totalExcluded});

    if (!entries.length) {
      const box = document.createElement("div");
      box.className = "summary-item";
      const dt = document.createElement("dt");
      message(dt, "Exclusions");
      const dd = document.createElement("dd");
      message(dd, "None reported");
      box.appendChild(dt);
      box.appendChild(dd);
      els.exclusionsGrid.appendChild(box);
      return;
    }

    for (const [reason, count] of entries) {
      const box = document.createElement("div");
      box.className = "summary-item";
      const dt = document.createElement("dt");
      message(dt, humanExclusionLabel(reason));
      const dd = document.createElement("dd");
      dd.textContent = formatVal(count);
      box.appendChild(dt);
      box.appendChild(dd);
      els.exclusionsGrid.appendChild(box);
    }
  }

  async function loadSupplierCoverage(isRetry = false) {
    if (els.reloadBtn.getAttribute("aria-disabled") === "true") return;
    closeForecast();
    els.reloadBtn.setAttribute("aria-disabled", "true");
    els.content.classList.add("hidden");
    els.ctaRow.hidden = true;
    els.recoveryLink.removeAttribute("href");
    lastCoverage = null;
    clearPlan();
    const params = new URLSearchParams(window.location.search);
    const orderIds = params.getAll("order_id");
    const orderId = orderIds[0];
    const invalidId = orderId !== undefined && (!orderId || orderId !== orderId.trim());
    if (orderIds.length > 1 || invalidId) {
      els.backLink.hidden = true;
      els.backLink.removeAttribute("href");
      els.reloadBtn.hidden = true;
      els.reloadBtn.removeAttribute("aria-disabled");
      resetDeliveryEvidence();
      setBanner(els.banner, "Keep this basket on hold. This order link is invalid. Open the order from the queue.", "err");
      return;
    }

    const fromValues = params.getAll("from");
    const fromReceiving = Boolean(orderId) && fromValues.length === 1 && fromValues[0] === "receiving";
    const encodedOrderId = orderId ? encodeURIComponent(orderId) : null;
    const endpoint = encodedOrderId ? "/api/supplier-coverage?order_id=" + encodedOrderId : "/api/supplier-coverage";
    els.backLink.href = "/?case=" + (encodedOrderId ?? "allocated") + (fromReceiving ? "#guided-receiving" : "");
    // The shell hides the old link. Its visible order arrow must return to the same receiving step.
    const orderArrow = fromReceiving && document.querySelector?.("a.rp-back");
    if (orderArrow) orderArrow.href = els.backLink.href;
    const backLabel = orderId ? "Back to this order" : "Back to the allocation case";
    message(els.backLink, fromReceiving ? "Back to step 2 · Incoming stock" : backLabel);
    els.backLink.hidden = false;
    els.reloadBtn.hidden = false;
    setBanner(els.banner, isRetry ? "Rechecking supplier coverage…" : "Checking supplier coverage…", "info");

    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 10000);
    let held = false;
    try {
      resetDeliveryEvidence();
      const response = await fetch(endpoint, { cache: "no-store", signal: request.signal });
      const raw = await response.text();
      checkSupplierRequest(request.signal);
      let payload = null;
      if (raw) {
        try {
          payload = JSON.parse(raw);
        } catch (_err) {
          payload = null;
        }
      }

      if (!response.ok) {
        // Exact server hold for an inconsistent supplier history. The body is never shown.
        held = Boolean(orderId) && response.status === 409 && payload !== null && typeof payload === "object"
          && !Array.isArray(payload) && Object.keys(payload).length === 1
          && payload.status === "supplier_history_unverified";
        const detail =
          payload && typeof payload === "object" && (payload.detail || payload.error || payload.status)
            ? String(payload.detail || payload.error || payload.status)
            : response.statusText || "Request failed";
        throw new Error("HTTP " + response.status + ": " + detail);
      }

      if (
        !payload ||
        typeof payload !== "object" ||
        !payload.case || payload.case.release_allowed !== false ||
        !cleanText(payload.case.sku) || !cleanText(payload.case.order_id) ||
        (orderId && payload.case.order_id !== orderId) ||
        !Array.isArray(payload.shipments) ||
        payload.shipments.some(row => !linkedToCase(row, payload.case) || row.shelf_life_verified !== false) ||
        (payload.simulation_lead != null && !linkedToCase(payload.simulation_lead, payload.case)) ||
        !payload.performance || typeof payload.performance !== "object"
      ) {
        throw new Error("Supplier evidence is incomplete or violates the hold rule.");
      }

      renderCaseSummary(payload);
      const plan = coveragePlan(payload);
      const lead = plan?.lead;
      renderShipments(payload.shipments, lead, payload.case, payload.performance, payload.as_of);
      renderDispatchCheck(payload);
      lastCoverage = {payload, lead, plan: null};
      renderPerformance(payload.performance, payload.as_of, orderId);

      const verifiedOrderId =
        typeof payload.case.order_id === "string" ? payload.case.order_id.trim() : "";
      const canSimulate =
        payload.simulation_available === true &&
        plan !== null &&
        verifiedOrderId !== "" &&
        (!orderId || verifiedOrderId === orderId);
      if (canSimulate) {
        lastCoverage.plan = plan;
        renderPlan(plan);
        const suffix = fromReceiving
          ? "&from=receiving#guided-recovery"
          : (orderId && window.location.hash === "#suppliers-main" ? "#recovery-main" : "");
        els.recoveryLink.href = "/recovery.html?order_id=" + encodeURIComponent(verifiedOrderId) + suffix;
        els.ctaRow.hidden = false;
      }

      els.content.classList.remove("hidden");
      setBanner(
        els.banner,
        "Supplier coverage is ready for {sku}.",
        "ok",
        {sku: formatVal(payload.case.sku)}
      );
    } catch {
      els.content.classList.add("hidden");
      els.ctaRow.hidden = true;
      els.recoveryLink.removeAttribute("href");
      clearPlan();
      els.overdue.hidden = true;
      message(els.overdue, "");
      resetDeliveryEvidence();
      lastCoverage = null;
      renderDispatchCheck(null);
      renderNativeVerification(null);
      setBanner(
        els.banner,
        held
          ? "Supplier history could not be verified. Keep this basket on hold and ask the planner to check delivery records."
          : "Supplier coverage could not be verified. Keep the basket on hold. Choose Reload data to try again.",
        "err"
      );
    } finally {
      clearTimeout(timeout);
      els.reloadBtn.removeAttribute("aria-disabled");
    }
  }

  function closeDeliveryOnEscape(event) {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (els.evidencePanel.classList.contains("hidden")) return;
    const activeButton = evidenceTrigger;
    if (event.currentTarget === els.suppliersPerfBody && event.target !== activeButton) return;
    event.preventDefault();
    resetDeliveryEvidence();
    activeButton?.focus();
  }

  els.evidencePanel.addEventListener("keydown", closeDeliveryOnEscape);
  els.suppliersPerfBody.addEventListener("keydown", closeDeliveryOnEscape);

  const DISPATCH_COPY = {
    en: {
      summary: "Dispatch · {unlinked} to confirm, {trace} to trace",
      note: "Simulation · {scope} · {asOf}. Partial warehouse list, separate from this basket. No stock confirmed.",
      unlinkedTitle: "Confirm dispatch · no linked shipment ({count})",
      traceTitle: "Trace {sku} · expected arrival passed ({count})",
      poDue: "Due today ({due})",
      poShort: "PO {short}",
      pastDue: "Past due ({due})",
      lineUnlinked: "{sku} · {missing} units pending",
      lineTrace: "{sku} · {missing} pending · shipment {shipShort} · expected {eta}",
      fullIds: "Show full IDs",
      fullPoLabel: "Full PO ID: {po}",
      fullShipLabel: "Full shipment ID ({sku}): {ship}",
    },
    "pt-BR": {
      summary: "Despachos · {unlinked} a confirmar, {trace} a rastrear",
      note: "Simulação · {scope} · {asOf}. Lista parcial do armazém, separada desta cesta. Sem confirmação de estoque.",
      unlinkedTitle: "Confirmar despacho · sem remessa vinculada ({count})",
      traceTitle: "Rastrear {sku} · previsão de chegada vencida ({count})",
      poDue: "Vence hoje ({due})",
      poShort: "PO {short}",
      pastDue: "Venceu em {due}",
      lineUnlinked: "{sku} · {missing} unidades pendentes",
      lineTrace: "{sku} · {missing} pendentes · remessa {shipShort} · prevista para {eta}",
      fullIds: "Ver IDs completos",
      fullPoLabel: "ID completo do PO: {po}",
      fullShipLabel: "ID completo da remessa ({sku}): {ship}",
    },
    es: {
      summary: "Despachos · {unlinked} por confirmar, {trace} por rastrear",
      note: "Simulación · {scope} · {asOf}. Lista parcial del almacén, separada de esta cesta. No confirma existencias.",
      unlinkedTitle: "Confirmar despacho · sin envío vinculado ({count})",
      traceTitle: "Rastrear {sku} · llegada prevista vencida ({count})",
      poDue: "Vence hoy ({due})",
      poShort: "OC {short}",
      pastDue: "Venció el {due}",
      lineUnlinked: "{sku} · {missing} unidades pendientes",
      lineTrace: "{sku} · {missing} pendientes · envío {shipShort} · previsto para {eta}",
      fullIds: "Ver IDs completos",
      fullPoLabel: "ID completo OC: {po}",
      fullShipLabel: "ID completo envío ({sku}): {ship}",
    },
    "zh-Hans": {
      summary: "发货 · {unlinked} 笔待确认，{trace} 笔待追踪",
      note: "模拟 · {scope} · {asOf}。仓库部分清单，与当前篮子无关。库存未确认。",
      unlinkedTitle: "确认发货 · 未关联发货单（{count} 笔）",
      traceTitle: "追踪 {sku} · 已过预计到货日（{count} 笔）",
      poDue: "今日到期（{due}）",
      poShort: "采购单 {short}",
      pastDue: "已逾期（{due}）",
      lineUnlinked: "{sku} · 待收 {missing} 件",
      lineTrace: "{sku} · 待收 {missing} 件 · 运单 {shipShort} · 预计到货 {eta}",
      fullIds: "查看完整 ID",
      fullPoLabel: "完整采购单 ID：{po}",
      fullShipLabel: "完整发货单 ID（{sku}）：{ship}",
    },
  };

  function dispatchDict() {
    const raw = (globalThis.HolidayRushLanguage?.getLanguage?.() || document.documentElement.lang || "en").trim();
    if (DISPATCH_COPY[raw]) return DISPATCH_COPY[raw];
    if (raw.startsWith("pt")) return DISPATCH_COPY["pt-BR"];
    if (raw.startsWith("es")) return DISPATCH_COPY.es;
    if (raw.startsWith("zh")) return DISPATCH_COPY["zh-Hans"];
    return DISPATCH_COPY.en;
  }

  function dcFmt(tpl, vars) {
    return tpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (k in vars ? String(vars[k]) : ""));
  }

  function dcIsoDay(val) {
    if (typeof val !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
    const date = new Date(val + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === val;
  }

  function dcId(id) {
    return typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
  }

  function validDispatchGroup(list, requireShipment, dc, seen) {
    if (!Array.isArray(list)) return false;
    return list.every((item) => {
      if (!item || typeof item !== "object") return false;
      if (!dcId(item.po) || seen.has(item.po.toLowerCase())) return false;
      seen.add(item.po.toLowerCase());
      if (typeof item.supplier !== "string" || !item.supplier.trim()) return false;
      if (typeof item.name !== "string" || !item.name.trim()) return false;
      if (!dcIsoDay(item.due) || item.due > dc.as_of) return false;
      if (!Array.isArray(item.lines) || item.lines.length === 0) return false;
      return item.lines.every((ln) => {
        if (!ln || typeof ln !== "object") return false;
        if (typeof ln.sku !== "string" || !ln.sku.trim()) return false;
        if (typeof ln.missing !== "number" || !Number.isSafeInteger(ln.missing) || ln.missing <= 0) return false;
        if (requireShipment) {
          return ln.sku === dc.sku && dcId(ln.shipment) && dcIsoDay(ln.eta) && ln.eta < dc.as_of;
        }
        return ln.shipment === null && ln.eta === null;
      });
    });
  }

  function validDispatchCheck(dc, payload) {
    if (!dc || typeof dc !== "object" || !payload || typeof payload !== "object") return false;
    if (dc.mode !== "simulation") return false;
    if (!dcIsoDay(dc.as_of) || dc.as_of !== payload.as_of) return false;
    if (typeof dc.sku !== "string" || !payload.case || dc.sku !== payload.case.sku) return false;
    // This snapshot has only one verified receiving warehouse.
    if (dc.scope !== "LOC-WARE-001") return false;
    const seen = new Set();
    if (!validDispatchGroup(dc.unlinked, false, dc, seen) || !validDispatchGroup(dc.trace, true, dc, seen)) return false;
    return dc.unlinked.length > 0 || dc.trace.length > 0;
  }

  function renderDispatchGroup(titleText, items, isTrace, dict, asOf) {
    const section = document.createElement("section");
    section.className = "dispatch-group";
    const h3 = document.createElement("h3");
    h3.className = "dispatch-group-title";
    h3.textContent = titleText;
    section.append(h3);

    const ul = document.createElement("ul");
    ul.className = "dispatch-list";
    for (const item of items) {
      const li = document.createElement("li");
      li.className = "dispatch-item";

      const head = document.createElement("div");
      head.className = "dispatch-item-head";
      const sup = document.createElement("strong");
      sup.textContent = `${item.name} (${item.supplier})`;
      const due = document.createElement("span");
      due.className = "dispatch-meta";
      due.textContent = `${dcFmt(dict.poShort, { short: item.po.slice(0, 8) })} · ${dcFmt(item.due === asOf ? dict.poDue : dict.pastDue, { due: item.due })}`;
      head.append(sup, due);
      li.append(head);

      const lineList = document.createElement("ul");
      lineList.className = "dispatch-lines";
      for (const ln of item.lines) {
        const lineLi = document.createElement("li");
        lineLi.textContent = isTrace
          ? dcFmt(dict.lineTrace, { sku: ln.sku, missing: ln.missing, shipShort: ln.shipment.slice(0, 8), eta: ln.eta })
          : dcFmt(dict.lineUnlinked, { sku: ln.sku, missing: ln.missing });
        lineList.append(lineLi);
      }
      li.append(lineList);

      const fullDet = document.createElement("details");
      fullDet.className = "dispatch-full-ids";
      const fullSum = document.createElement("summary");
      fullSum.textContent = dict.fullIds;
      const fullBox = document.createElement("div");
      fullBox.className = "dispatch-full-ids-box";
      const poLine = document.createElement("span");
      poLine.textContent = dcFmt(dict.fullPoLabel, { po: item.po });
      fullBox.append(poLine);
      if (isTrace) {
        for (const ln of item.lines) {
          const sLine = document.createElement("span");
          sLine.textContent = dcFmt(dict.fullShipLabel, { sku: ln.sku, ship: ln.shipment });
          fullBox.append(sLine);
        }
      }
      fullDet.append(fullSum, fullBox);
      li.append(fullDet);

      ul.append(li);
    }
    section.append(ul);
    return section;
  }

  const dispatchPanel = document.getElementById("dispatch-check-details");
  // On phones, avoid making the operator page through all incoming shipments.
  if (dispatchPanel && globalThis.matchMedia?.("(max-width: 680px)").matches) {
    els.shipmentsTableWrap.before(dispatchPanel);
    dispatchPanel.classList.remove("panel");
  }
  dispatchPanel?.addEventListener("focusin", (event) => {
    if (!event.target.matches("summary:focus-visible")) return;
    const rect = event.target.getBoundingClientRect();
    if (rect.top < 76 || rect.bottom > window.innerHeight - 96) {
      event.target.scrollIntoView({ block: "center", behavior: "instant" });
    }
  });

  dispatchPanel?.addEventListener("toggle", (event) => {
    const details = event.currentTarget;
    if (!details.open || details.hidden) return;
    const top = details.getBoundingClientRect().top;
    if (top < 76 || top > window.innerHeight / 3) {
      details.scrollIntoView({ block: "start", behavior: "instant" });
    }
  });

  function renderDispatchCheck(payload) {
    const detailsEl = document.getElementById("dispatch-check-details");
    const summaryEl = document.getElementById("dispatch-check-summary");
    const bodyEl = document.getElementById("dispatch-check-body");
    if (!detailsEl || !summaryEl || !bodyEl) return;

    const dc = payload && payload.dispatch_check;
    if (!validDispatchCheck(dc, payload)) {
      detailsEl.hidden = true;
      detailsEl.open = false;
      bodyEl.textContent = "";
      return;
    }

    const dict = dispatchDict();
    summaryEl.textContent = dcFmt(dict.summary, { unlinked: dc.unlinked.length, trace: dc.trace.length });
    const note = document.createElement("p");
    note.className = "dispatch-check-note";
    note.setAttribute("role", "note");
    note.textContent = dcFmt(dict.note, { scope: dc.scope, asOf: dc.as_of });

    const children = [note];
    if (dc.unlinked.length > 0) {
      children.push(renderDispatchGroup(dcFmt(dict.unlinkedTitle, { count: dc.unlinked.length }), dc.unlinked, false, dict, dc.as_of));
    }
    if (dc.trace.length > 0) {
      children.push(renderDispatchGroup(dcFmt(dict.traceTitle, { sku: dc.sku, count: dc.trace.length }), dc.trace, true, dict, dc.as_of));
    }
    bodyEl.replaceChildren(...children);
    detailsEl.hidden = false;
  }

  document.addEventListener("holidayrush:languagechange", () => {
    // Dates and percentages follow the chosen language.
    if (lastCoverage) {
      renderCaseSummary(lastCoverage.payload);
      renderShipments(lastCoverage.payload.shipments, lastCoverage.lead, lastCoverage.payload.case,
        lastCoverage.payload.performance, lastCoverage.payload.as_of);
      renderDispatchCheck(lastCoverage.payload);
      if (lastCoverage.plan) renderPlan(lastCoverage.plan);
    }
    // Update the currently verified rows in place, preserving open references and focus.
    for (const day of els.evidenceBody.querySelectorAll("time")) {
      day.textContent = displayDay(day.dateTime);
    }
    for (const unit of els.evidenceBody.querySelectorAll(".rp-late-unit")) {
      unit.dataset.label = text("Days Late");
    }
    bindSupplierMetricLabels();
    for (const button of els.suppliersPerfBody.querySelectorAll("button[data-supplier-id]")) {
      const supplier = historyLabels.get(button);
      if (supplier) labelHistory(button, supplier);
    }
  });

  els.reloadBtn.addEventListener("click", () => {
    loadSupplierCoverage(true);
  });

  loadSupplierCoverage();
})();
