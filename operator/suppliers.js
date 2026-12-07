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
    button.setAttribute("aria-label", text("Late delivery history for {supplier}", {supplier}));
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

  function renderCaseSummary(payload) {
    const c = payload.case && typeof payload.case === "object" ? payload.case : {};
    const sourceText =
      typeof payload.source === "object" && payload.source !== null
        ? payload.source.name || payload.source.kind || JSON.stringify(payload.source)
        : formatVal(payload.source);

    message(els.sourceAsOf, "Source: {source} · Snapshot as of {date}", {
      source: sourceText, date: formatVal(payload.as_of),
    });
    message(els.caseAction, formatVal(c.action));
    message(els.verification, "Lot validity is unverified. Expiry must be after {date}.", {
      date: displayDay(c.expiry_cutoff_exclusive),
    });
    const overdue = payload.overdue_eta_count;
    els.overdue.hidden = !Number.isInteger(overdue) || overdue <= 0;
    message(els.overdue, overdue === 1
      ? "One additional shipment has a past ETA. Confirm its latest status separately."
      : "{count} additional shipments have past ETAs. Confirm their latest status separately.", {count: overdue});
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

  function cell(className, labelSource, valueText, subText) {
    const box = document.createElement("div");
    box.className = "rp-sup-cell " + className;
    const label = document.createElement("span");
    label.className = "rp-sup-k";
    message(label, labelSource);
    const value = document.createElement("span");
    value.className = "rp-sup-v";
    value.textContent = valueText;
    box.append(label, value);
    if (subText) {
      const sub = document.createElement("span");
      sub.className = "rp-sup-s";
      box.append(sub);
      return {box, sub};
    }
    return {box, sub: null};
  }

  function renderShipments(shipments, lead, basket, performance) {
    clearEl(els.shipmentsBody);
    const list = Array.isArray(shipments) ? shipments : [];
    setBadge(
      els.shipmentsCountBadge,
      list.length === 1 ? "{count} shipment" : "{count} shipments",
      "neutral",
      {count: list.length}
    );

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

      const eta = cell("rp-sup-eta", "Expected", displayDay(row.eta, true), true);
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
    }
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
    const label = supplier.supplier_name || supplierId;
    evidenceTrigger = triggerButton;
    evidenceTrigger.setAttribute("aria-pressed", "true");
    els.evidencePanel.classList.remove("hidden");
    els.evidencePanel.scrollIntoView({block: "nearest"});
    setBadge(els.evidenceBadge, "Loading…", "neutral");
    message(els.evidenceStatus, "Loading late deliveries for {supplier}…", {supplier: label});

    const request = new AbortController();
    evidenceRequest = request;
    const query = new URLSearchParams({order_id: orderId, supplier_id: supplierId});
    try {
      const response = await fetch("/api/supplier-delivery-evidence?" + query, {signal: request.signal});
      if (request.signal.aborted) return;
      if (response.status === 404) {
        setBadge(els.evidenceBadge, "Unavailable", "neutral");
        message(els.evidenceStatus, "Delivery history is unavailable for {supplier}.", {supplier: label});
        return;
      }
      if (!response.ok) throw new Error("Unable to load evidence");
      const evidence = await response.json();
      if (request.signal.aborted) return;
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
        const cells = [item.shipment_id, item.purchase_order_ids.join(", "),
          displayDay(item.committed_on), displayDay(item.delivered_on), item.days_late];
        for (const [index, value] of cells.entries()) {
          const cell = document.createElement("td");
          if (index === 0) shortCode(cell, value);
          else if (index === 1) {
            cell.textContent = item.purchase_order_ids.map((id) => String(id).slice(0, 8)).join(", ");
            cell.setAttribute("title", String(value));
          } else cell.textContent = String(value);
          if (index < 2) cell.className = "mono";
          if (index === 4) cell.className = "num";
          row.appendChild(cell);
        }
        return row;
      });
      for (const row of rows) els.evidenceBody.appendChild(row);
      setBadge(els.evidenceBadge, "{visible} of {total} late", "warn", {visible: shipments.length, total: counts.late});
      message(els.evidenceStatus, "Latest late deliveries for {supplier} as of {date}.", {supplier: label, date: cutoff});
      els.evidenceTableWrap.classList.remove("hidden");
    } catch {
      if (request.signal.aborted) return;
      evidenceNeedsRetry = true;
      setBadge(els.evidenceBadge, "Unavailable", "warn");
      message(els.evidenceStatus, "Could not load delivery history for {supplier}. Select the supplier to retry.", {
        supplier: label,
      });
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
          labelHistory(button, sup.supplier_name || sup.supplier_id);
          message(button, "Late delivery history");
          button.addEventListener("click", () => loadSupplierDeliveryEvidence(orderId, sup, perf.as_of, button));
          tdName.appendChild(button);
        }

        tr.appendChild(tdName);
        tr.appendChild(tdId);
        tr.appendChild(tdElig);
        tr.appendChild(tdOn);
        tr.appendChild(tdLate);
        tr.appendChild(tdRate);
        els.suppliersPerfBody.appendChild(tr);
      }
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
    els.reloadBtn.setAttribute("aria-disabled", "true");
    els.content.classList.add("hidden");
    els.ctaRow.hidden = true;
    els.recoveryLink.removeAttribute("href");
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
    const backLabel = orderId ? "Back to this order" : "Back to the allocation case";
    message(els.backLink, fromReceiving ? "Back to step 2 · Incoming stock" : backLabel);
    els.backLink.hidden = false;
    els.reloadBtn.hidden = false;
    setBanner(els.banner, isRetry ? "Rechecking supplier coverage…" : "Checking supplier coverage…", "info");

    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 10000);
    try {
      resetDeliveryEvidence();
      const response = await fetch(endpoint, { cache: "no-store", signal: request.signal });
      const raw = await response.text();
      request.signal.throwIfAborted();
      let payload = null;
      if (raw) {
        try {
          payload = JSON.parse(raw);
        } catch (_err) {
          payload = null;
        }
      }

      if (!response.ok) {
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
        (orderId && payload.case.order_id !== orderId) ||
        !Array.isArray(payload.shipments) ||
        payload.shipments.some((shipment) => !shipment || shipment.shelf_life_verified !== false) ||
        !payload.performance || typeof payload.performance !== "object"
      ) {
        throw new Error("Supplier evidence is incomplete or violates the hold rule.");
      }

      renderCaseSummary(payload);
      const simulationLead = payload.simulation_lead;
      const lead = simulationLead && payload.shipments.find((row) =>
        row.shipment_id === simulationLead.shipment_id &&
        row.purchase_order_id === simulationLead.purchase_order_id &&
        row.supplier_id === simulationLead.supplier_id
      );
      renderShipments(payload.shipments, lead, payload.case, payload.performance);
      lastCoverage = {payload, lead};
      renderPerformance(payload.performance, payload.as_of, orderId);

      const verifiedOrderId =
        typeof payload.case.order_id === "string" ? payload.case.order_id.trim() : "";
      const canSimulate =
        payload.simulation_available === true &&
        verifiedOrderId !== "" &&
        (!orderId || verifiedOrderId === orderId);
      if (canSimulate) {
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
      resetDeliveryEvidence();
      renderNativeVerification(null);
      setBanner(
        els.banner,
        "Supplier coverage could not be verified. Keep the basket on hold. Choose Reload data to try again.",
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

  document.addEventListener("holidayrush:languagechange", () => {
    // Dates and percentages follow the chosen language.
    if (lastCoverage) {
      renderCaseSummary(lastCoverage.payload);
      renderShipments(lastCoverage.payload.shipments, lastCoverage.lead, lastCoverage.payload.case,
        lastCoverage.payload.performance);
    }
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
