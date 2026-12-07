(function () {
  "use strict";

  const ENDPOINT = "/api/receiving-horizon";
  const DIGEST_RE = /^[a-f0-9]{64}$/;
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function showCopy(element, source, values = {}) {
    if (!element) return;
    if (globalThis.HolidayRushLanguage && typeof globalThis.HolidayRushLanguage.message === "function") {
      globalThis.HolidayRushLanguage.message(element, source, values);
      return;
    }
    element.textContent = source.replace(/\{([A-Za-z_]+)\}/g, (token, key) =>
      Object.hasOwn(values, key) ? String(values[key]) : token
    );
  }

  function isSafeNonNegativeInt(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  }

  function isSafePositiveInt(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  }

  function isNonEmptyString(value, maxLen) {
    return (
      typeof value === "string"
      && value.length > 0
      && value.length <= maxLen
      && value.trim() === value
    );
  }

  function isCanonicalDate(value) {
    if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function validatePayload(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (data.mode !== "conditional_receiving_simulation") return null;
    if (data.dispatch_guarantee !== false) return null;
    if (!isSafePositiveInt(data.total_orders)) return null;
    if (!isSafeNonNegativeInt(data.verified_stock_orders) || data.verified_stock_orders > data.total_orders) return null;
    if (!isSafeNonNegativeInt(data.optimistic_fefo_orders) || data.optimistic_fefo_orders > data.total_orders) return null;
    if (!isSafeNonNegativeInt(data.protected_orders) || data.protected_orders > data.verified_stock_orders) return null;
    if (typeof data.evidence_sha256 !== "string" || !DIGEST_RE.test(data.evidence_sha256)) return null;
    if (!Array.isArray(data.shipments) || data.shipments.length === 0) return null;

    const seenShipments = new Set();
    const cleanShipments = [];
    for (const raw of data.shipments) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      if (!isNonEmptyString(raw.shipment_id, 128) || seenShipments.has(raw.shipment_id)) return null;
      seenShipments.add(raw.shipment_id);
      if (!isSafeNonNegativeInt(raw.without_orders) || raw.without_orders > data.total_orders) return null;
      if (
        raw.alternative_orders !== null
        && (!isSafeNonNegativeInt(raw.alternative_orders) || raw.alternative_orders > data.total_orders)
      ) {
        return null;
      }
      if (!Array.isArray(raw.lines) || raw.lines.length === 0) return null;

      const cleanLines = [];
      for (const line of raw.lines) {
        if (!line || typeof line !== "object" || Array.isArray(line)) return null;
        if (!isNonEmptyString(line.sku, 64)) return null;
        if (!isCanonicalDate(line.eta)) return null;
        if (!isSafePositiveInt(line.required_quantity)) return null;
        if (!isCanonicalDate(line.minimum_expiry_inclusive)) return null;
        if (line.minimum_expiry_inclusive <= line.eta) return null;
        cleanLines.push({
          sku: line.sku,
          eta: line.eta,
          required_quantity: line.required_quantity,
          minimum_expiry_inclusive: line.minimum_expiry_inclusive,
        });
      }

      cleanShipments.push({
        shipment_id: raw.shipment_id,
        lines: cleanLines,
        replacement_shipments: Array.isArray(raw.replacement_shipments)
          ? [...new Set(raw.replacement_shipments.filter(value => isNonEmptyString(value, 128) && value !== raw.shipment_id))]
          : [],
        without_orders: raw.without_orders,
        alternative_orders: raw.alternative_orders,
      });
    }

    return {
      mode: data.mode,
      dispatch_guarantee: false,
      total_orders: data.total_orders,
      verified_stock_orders: data.verified_stock_orders,
      optimistic_fefo_orders: data.optimistic_fefo_orders,
      protected_orders: data.protected_orders,
      shipments: cleanShipments,
      evidence_sha256: data.evidence_sha256,
    };
  }

  function getElements() {
    const panel = document.getElementById("receiving-horizon");
    const toggle = document.getElementById("receiving-horizon-toggle");
    const body = document.getElementById("receiving-horizon-body");
    const status = document.getElementById("receiving-horizon-status");
    const select = document.getElementById("receiving-horizon-shipment");
    const lines = document.getElementById("receiving-horizon-lines");
    const fallback = document.getElementById("receiving-horizon-fallback");
    const download = document.getElementById("receiving-horizon-download");
    if (!panel || !toggle || !body || !status || !select || !lines || !fallback || !download) {
      return null;
    }
    return { panel, toggle, body, status, select, lines, fallback, download };
  }

  function hidePanel(els) {
    els.panel.hidden = true;
    els.panel.open = false;
    els.select.replaceChildren();
    els.lines.replaceChildren();
    els.fallback.replaceChildren();
    showCopy(els.status, "");
    els.download.hidden = true;
    els.download.removeAttribute("href");
    els.download.removeAttribute("download");
  }

  function renderShipment(els, data, shipment, announce) {
    els.lines.replaceChildren();
    for (const line of shipment.lines) {
      const item = document.createElement("li");
      const sku = document.createElement("strong");
      sku.textContent = line.sku;
      const details = document.createElement("span");
      showCopy(
        details,
        "ETA {eta}. At least {quantity} units with expiry on or after {expiry} (verify physically at receiving).",
        {
          eta: line.eta,
          quantity: line.required_quantity,
          expiry: line.minimum_expiry_inclusive,
        }
      );
      item.append(sku, " · ", details);
      els.lines.appendChild(item);
    }

    els.fallback.replaceChildren();
    const baselineNote = document.createElement("p");
    showCopy(
      baselineNote,
      "Verified stock covers {verified} of {total} orders, including {protected} reservations. With all expected receipts and enough shelf life, FEFO could cover {fefo}.",
      {
        verified: data.verified_stock_orders,
        total: data.total_orders,
        protected: data.protected_orders,
        fefo: data.optimistic_fefo_orders,
      }
    );

    const impactNote = document.createElement("p");
    const hasBetterAlternative =
      shipment.alternative_orders !== null && shipment.alternative_orders > shipment.without_orders;
    if (hasBetterAlternative && shipment.alternative_orders >= data.total_orders) {
      showCopy(
        impactNote,
        "Without this shipment, the checklist covers {without} of {total} orders. Verify the replacement shipments to reach {alternative} in the simulation.",
        {
          shipment: shipment.shipment_id,
          without: shipment.without_orders,
          alternative: shipment.alternative_orders,
          total: data.total_orders,
        }
      );
    } else if (hasBetterAlternative) {
      showCopy(
        impactNote,
        "Without this shipment, the checklist covers {without} of {total} orders. The alternative could cover {alternative} after receiving verification.",
        {
          shipment: shipment.shipment_id,
          without: shipment.without_orders,
          alternative: shipment.alternative_orders,
          total: data.total_orders,
        }
      );
    } else {
      showCopy(
        impactNote,
        "Without this shipment, coverage remains {without} of {total} orders. Keep the remaining orders on hold.",
        {
          shipment: shipment.shipment_id,
          without: shipment.without_orders,
          total: data.total_orders,
        }
      );
    }

    els.fallback.append(baselineNote, impactNote);
    if (hasBetterAlternative && shipment.replacement_shipments.length > 0) {
      const replacement = document.createElement("p");
      showCopy(replacement, "Check these replacement shipments: {shipments}.", {
        // Record UUIDs read as noise; show their short delivery code, other codes as they are.
        shipments: shipment.replacement_shipments
          .map((id) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id)) ? String(id).slice(0, 8) : String(id)))
          .join(", "),
      });
      els.fallback.appendChild(replacement);
    }

    if (announce) {
      showCopy(
        els.status,
        shipment.lines.length === 1
          ? "Showing shipment {shipment} ({count} line to verify). Verify the lot before dispatch."
          : "Showing shipment {shipment} ({count} lines to verify). Verify the lots before dispatch.",
        {
          shipment: shipment.shipment_id,
          count: shipment.lines.length,
        }
      );
    }
  }

  let activeCleanup = null;

  function render(data) {
    const els = getElements();
    if (!els) return false;
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }

    const validated = validatePayload(data);
    if (!validated) {
      hidePanel(els);
      return false;
    }

    const byId = new Map();
    els.select.replaceChildren();
    for (const shipment of validated.shipments) {
      byId.set(shipment.shipment_id, shipment);
      const option = document.createElement("option");
      option.value = shipment.shipment_id;
      showCopy(
        option,
        shipment.lines.length === 1
          ? "{shipment} ({count} line)"
          : "{shipment} ({count} lines)",
        {
          shipment: shipment.shipment_id,
          count: shipment.lines.length,
        }
      );
      els.select.appendChild(option);
    }

    const first = validated.shipments[0];
    els.select.value = first.shipment_id;

    const onChange = () => {
      const selected = byId.get(els.select.value);
      if (selected) renderShipment(els, validated, selected, true);
    };
    els.select.addEventListener("change", onChange);
    activeCleanup = () => els.select.removeEventListener("change", onChange);

    renderShipment(els, validated, first, false);
    showCopy(
      els.status,
      validated.shipments.length === 1
        ? "Conditional receiving checklist ready ({count} shipment). Verify physical arrival, quantity, and lot expiry before dispatch."
        : "Conditional receiving checklist ready ({count} shipments). Verify physical arrival, quantity, and lot expiry before dispatch.",
      { count: validated.shipments.length }
    );

    els.download.setAttribute("href", ENDPOINT);
    els.download.setAttribute(
      "download",
      "holiday-rush-receiving-horizon-" + validated.evidence_sha256.slice(0, 12) + ".json"
    );
    els.download.hidden = false;
    els.panel.hidden = false;
    if (globalThis.location?.hash === "#receiving-horizon") {
      els.panel.open = true;
      els.toggle.focus?.();
    }
    return true;
  }

  async function init(fetchImpl) {
    const els = getElements();
    const link = document.getElementById("receiving-horizon-link");
    if (!els && !link) return false;
    if (els) hidePanel(els);
    if (link) link.hidden = true;
    const fetcher = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
    if (typeof fetcher !== "function") return false;
    try {
      const response = await fetcher(ENDPOINT, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response?.ok) return false;
      const data = await response.json();
      if (els) return render(data);
      const available = validatePayload(data) !== null;
      link.hidden = !available;
      return available;
    } catch {
      if (els) hidePanel(els);
      return false;
    }
  }

  globalThis.ReceivingHorizon = Object.freeze({
    ENDPOINT,
    validatePayload,
    render,
    init,
  });

  if (typeof document !== "undefined" && typeof globalThis.fetch === "function") {
    init();
  }
})();
