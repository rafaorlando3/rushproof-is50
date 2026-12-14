(function () {
  "use strict";

  const ENDPOINT = "/api/receiving-horizon";
  const PICK_LOCK_ENDPOINT = "/api/pick-lock";
  const DIGEST_RE = /^[a-f0-9]{64}$/;
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SUPPLIER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

  // Strict (>21 days of shelf life at ship_by) totals of complete orders without each shipment.
  // Origin: local isolated simulation IS50-MINIMOS-1835 (qa/cases.json, sha256 e64a2f99...), same input as
  // qa/input.json (760162cd...), 389 orders with 96 locked. "minimum" keeps only the minimum quantities and
  // dates of the listed lines of the other nine shipments. "full" keeps the other shipments complete, extra
  // unlisted lines included, with expiry simulated as STRICT_EXPIRY. "full" equals the plan's own
  // without_orders. 99571a54 minimum also matches an earlier independent check (264 minus 50 unlisted
  // PART004 units). Simulation counts only, never a physical confirmation. Used only for the exact plan
  // (evidence_sha256), the exact full shipment id and the same "full" value. Otherwise nothing is shown.
  const STRICT_PLAN = "10175f6aa418f35c5e0484e17f5c0b38b6a61655193cb90e7ea336e459541b83";
  const STRICT_SNAPSHOT = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";
  const STRICT_EXPIRY = "2027-02-16";
  const STRICT_WITHOUT = new Map([
    ["36e86923-ca13-47e2-ae82-f5d4acee8d44", [335, 335]],
    ["807ac1b0-2006-4747-9a50-be6afa19d467", [310, 310]],
    ["80ee1cef-aafa-48eb-8569-746203cf826f", [294, 308]],
    ["81b8b7b9-c823-4381-a91b-d9d44fc91f95", [375, 383]],
    ["99571a54-2447-4517-bc51-04cd31d803c3", [214, 264]],
    ["a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0", [172, 332]],
    ["be9cb7cb-6875-4cc7-b13c-61eb7257cbc2", [306, 306]],
    ["deb80f67-33ec-4ed7-ad3d-f3abb1e9ebde", [254, 319]],
    ["e1c0c46b-129c-417b-9ebd-78c1ff1ae020", [317, 352]],
    ["f9cf1253-8c6c-4b4b-9218-20d123d66fe0", [275, 275]],
  ]);

  // Strict (>21 days at ship_by) extra units above listed minimums and minimum replacement-line checks
  // still needed alongside the named replacement shipment to reach 389 complete orders.
  // Origin: local isolated simulations IS50-ALTERNATIVAS-1850 (qa/facts.json) and IS50-LIMIARES-1920 /
  // IS50-CONFERENCIA-1935 (qa/limits.json, qa/joint.json). Only the 3 shipments below need extras and
  // the optional collapsed replacement check in strict mode; the other 7 keep the unchanged contract.
  // Common simulated expiry STRICT_EXPIRY applies, never a physical confirmation. Guarded fail-closed
  // by STRICT_PLAN digest, exact full shipment id, exact full replacement_shipments list, full count
  // and alternative target (389).
  const STRICT_ALTERNATIVE_PLANS = new Map([
    [
      "80ee1cef-aafa-48eb-8569-746203cf826f",
      {
        replacements: ["70a70c59-a128-498b-b322-008e583038dc"],
        extras: [[34, "PART010", "807ac1b0-2006-4747-9a50-be6afa19d467"]],
        needed: [
          [101, "PART015"],
          [36, "PART006"],
        ],
        jointSku: null,
      },
    ],
    [
      "a4d7b9fc-95b6-4c94-b1f9-dbc8a34f44d0",
      {
        replacements: ["822ba292-11dc-4e01-a12c-ea9845c23082"],
        extras: [
          [180, "PART001", "81b8b7b9-c823-4381-a91b-d9d44fc91f95"],
          [51, "PART011", "e1c0c46b-129c-417b-9ebd-78c1ff1ae020"],
        ],
        needed: [[250, "PART001"]],
        jointSku: "PART001",
      },
    ],
    [
      "e1c0c46b-129c-417b-9ebd-78c1ff1ae020",
      {
        replacements: ["50777ba6-8964-49d1-9609-252fd06f8662"],
        extras: [[67, "PART012", "be9cb7cb-6875-4cc7-b13c-61eb7257cbc2"]],
        needed: [[42, "PART013"]],
        jointSku: null,
      },
    ],
  ]);

  function exactIdListMatch(actual, expected) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i += 1) {
      if (actual[i] !== expected[i]) return false;
    }
    return true;
  }

  function strictContrast(data, shipment) {
    if (data.evidence_sha256 !== STRICT_PLAN || !STRICT_WITHOUT.has(shipment.shipment_id)) return null;
    const [minimum, full] = STRICT_WITHOUT.get(shipment.shipment_id);
    if (full !== shipment.without_orders || minimum > full || full > data.total_orders) return null;
    const sourceVerified =
      data.snapshot_sha256 === STRICT_SNAPSHOT
      && data.total_orders === 389
      && data.verified_stock_orders === 96
      && data.protected_orders === 96
      && data.optimistic_fefo_orders === 389;
    const plan = sourceVerified && shipment.alternative_orders === 389
      ? STRICT_ALTERNATIVE_PLANS.get(shipment.shipment_id) || null
      : null;
    const verifiedAlt = plan && exactIdListMatch(shipment.raw_replacement_shipments, plan.replacements)
      ? plan
      : null;
    let jointQuantities = null;
    if (verifiedAlt && verifiedAlt.jointSku) {
      const repEntry = verifiedAlt.needed.find(([, sku]) => sku === verifiedAlt.jointSku);
      const extEntry = verifiedAlt.extras.find(([, sku]) => sku === verifiedAlt.jointSku);
      if (repEntry && extEntry) {
        jointQuantities = {
          sku: verifiedAlt.jointSku,
          replacementQty: repEntry[0],
          extraQty: extEntry[0],
        };
      }
    }
    return {
      minimum,
      full,
      extras: verifiedAlt ? verifiedAlt.extras : null,
      replacementCheck: verifiedAlt
        ? {
            shipment: shortCode(verifiedAlt.replacements[0]),
            needed: verifiedAlt.needed,
            joint: jointQuantities,
          }
        : null,
    };
  }

  function shortCode(id) {
    const text = String(id);
    return UUID_RE.test(text) ? text.slice(0, 8) : text;
  }

  // Shortest UUID prefix, from 8 characters, that tells the listed shipments apart. Other ids stay whole.
  // UUIDs share their hyphen positions, so a prefix never stops on a hyphen.
  function shipmentCodes(ids) {
    const uuids = ids.filter((id) => UUID_RE.test(String(id))).map((id) => String(id).toLowerCase());
    const codes = new Map();
    for (const id of ids) {
      const text = String(id);
      if (!UUID_RE.test(text)) {
        codes.set(id, text);
        continue;
      }
      const lower = text.toLowerCase();
      let size = 8;
      while (size < text.length && uuids.some((other) => other !== lower && other.slice(0, size) === lower.slice(0, size))) {
        size += 1;
      }
      codes.set(id, text.slice(0, size));
    }
    return codes;
  }

  // One line per option, codes only (no words to translate): first SKU, +N other SKUs, supplier, code.
  // Without a valid supplier the caller keeps the earlier option text.
  function shipmentLabel(shipment, code) {
    if (!shipment.supplier_id || !code) return null;
    const skus = [...new Set(shipment.lines.map((line) => line.sku))];
    const head = skus.length > 1 ? skus[0] + " +" + (skus.length - 1) : skus[0];
    return [head, shipment.supplier_id, code].join(" \u00b7 ");
  }

  function daysBetween(startIso, endIso) {
    const ms = Date.parse(endIso + "T00:00:00Z") - Date.parse(startIso + "T00:00:00Z");
    return Math.round(ms / 86400000);
  }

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
        // A plain supplier code, or null so the option keeps its earlier form. Never invented or rejected.
        supplier_id: typeof raw.supplier_id === "string" && SUPPLIER_RE.test(raw.supplier_id) ? raw.supplier_id : null,
        lines: cleanLines,
        raw_replacement_shipments: Array.isArray(raw.replacement_shipments) ? raw.replacement_shipments.slice() : null,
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
      snapshot_sha256: typeof data.snapshot_sha256 === "string" ? data.snapshot_sha256 : null,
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

  function getPickLockElements() {
    const panel = document.getElementById("pick-lock");
    const toggle = document.getElementById("pick-lock-toggle");
    const note = document.getElementById("pick-lock-note");
    const compare = document.getElementById("pick-lock-compare");
    const rules = document.getElementById("pick-lock-rules");
    const caveat = document.getElementById("pick-lock-caveat");
    const download = document.getElementById("pick-lock-download");
    if (!panel || !toggle || !note || !compare || !rules || !caveat || !download) {
      return null;
    }
    return { panel, toggle, note, compare, rules, caveat, download };
  }

  function hidePickLock(pickEls) {
    if (!pickEls) return;
    pickEls.panel.hidden = true;
    pickEls.panel.open = false;
    showCopy(pickEls.note, "");
    pickEls.compare.replaceChildren();
    pickEls.rules.replaceChildren();
    showCopy(pickEls.caveat, "");
    pickEls.download.hidden = true;
    pickEls.download.removeAttribute("href");
    pickEls.download.removeAttribute("download");
  }

  function validatePickLockPolicy(policy, totalOrders) {
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) return null;
    if (!isNonEmptyString(policy.target_id, 128)) return null;
    if (!isCanonicalDate(policy.target_ship_by)) return null;
    if (!isCanonicalDate(policy.flexible_min_expiry)) return null;
    if (!isCanonicalDate(policy.locked_min_expiry)) return null;
    const deltaDays = daysBetween(policy.flexible_min_expiry, policy.locked_min_expiry);
    if (!Number.isSafeInteger(deltaDays) || deltaDays < 0) return null;
    if (!isSafeNonNegativeInt(policy.short_complete) || policy.short_complete > totalOrders) return null;
    if (!isSafeNonNegativeInt(policy.locked_before) || policy.locked_before > totalOrders) return null;
    if (!isSafePositiveInt(policy.locked_at) || policy.locked_at > totalOrders) return null;
    if (!Array.isArray(policy.flexible_changed_ids) || policy.flexible_changed_ids.length === 0) return null;
    if (!policy.flexible_changed_ids.every((id) => isNonEmptyString(id, 128))) return null;
    const swap = policy.one_swap;
    if (!swap || typeof swap !== "object" || Array.isArray(swap)) return null;
    if (!isNonEmptyString(swap.donor_id, 128)) return null;
    if (!isCanonicalDate(swap.donor_ship_by)) return null;
    if (!isSafePositiveInt(swap.complete) || swap.complete > totalOrders) return null;
    return {
      target_id: policy.target_id,
      target_ship_by: policy.target_ship_by,
      flexible_min_expiry: policy.flexible_min_expiry,
      locked_min_expiry: policy.locked_min_expiry,
      delta_days: deltaDays,
      short_complete: policy.short_complete,
      locked_before: policy.locked_before,
      locked_at: policy.locked_at,
      fefo_changed: policy.flexible_changed_ids.length,
      donor_id: swap.donor_id,
      donor_ship_by: swap.donor_ship_by,
      swap_complete: swap.complete,
    };
  }

  function validatePickLock(data, expectedPlanSha256, totalOrders) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (data.simulation !== true || data.expiry_confirmed !== false) return null;
    if (typeof data.plan_sha256 !== "string" || !DIGEST_RE.test(data.plan_sha256)) return null;
    if (data.plan_sha256 !== expectedPlanSha256) return null;
    if (typeof data.snapshot_sha256 !== "string" || !DIGEST_RE.test(data.snapshot_sha256)) return null;
    if (!data.results || typeof data.results !== "object" || Array.isArray(data.results)) return null;
    const strict = validatePickLockPolicy(data.results.strict, totalOrders);
    const inclusive = validatePickLockPolicy(data.results.inclusive, totalOrders);
    if (!strict || !inclusive) return null;
    return {
      plan_sha256: data.plan_sha256,
      snapshot_sha256: data.snapshot_sha256,
      strict,
      inclusive,
    };
  }

  function renderPickLock(pickEls, proof, totalOrders) {
    const s = proof.strict;
    const inc = proof.inclusive;

    showCopy(
      pickEls.note,
      "Dec 11 simulation. One extra unit on Dec 12, 2026. Arrival and expiry unconfirmed."
    );

    // Keep the year, month and day on one line on narrow screens.
    const displayDate = iso => iso.replaceAll("-", "‑");

    const beforeCard = document.createElement("section");
    beforeCard.setAttribute("class", "pick-lock-card");
    const beforeHeading = document.createElement("h3");
    showCopy(beforeHeading, "Before picking");
    const beforeText = document.createElement("p");
    showCopy(
      beforeText,
      "{complete} of {total} either way. FEFO changes lots in {fefo_changed} baskets. Change just 1 instead. The extra unit goes to {donor} (ship by {donor_ship_by}). Its original unit goes to {target} (ship by {target_ship_by}).",
      {
        complete: s.swap_complete,
        total: totalOrders,
        fefo_changed: s.fefo_changed,
        donor: shortCode(s.donor_id),
        donor_ship_by: displayDate(s.donor_ship_by),
        target: shortCode(s.target_id),
        target_ship_by: displayDate(s.target_ship_by),
      }
    );
    beforeCard.append(beforeHeading, beforeText);

    const afterCard = document.createElement("section");
    afterCard.setAttribute("class", "pick-lock-card");
    const afterHeading = document.createElement("h3");
    showCopy(afterHeading, "After picking");
    const afterText = document.createElement("p");
    showCopy(
      afterText,
      "With the same expiry, {before} of {total}. Covering all {after} without swaps requires {delta} more days of shelf life.",
      {
        before: s.locked_before,
        after: s.locked_at,
        total: totalOrders,
        delta: s.delta_days,
      }
    );
    afterCard.append(afterHeading, afterText);
    pickEls.compare.replaceChildren(beforeCard, afterCard);

    const rulesHeading = document.createElement("h3");
    showCopy(rulesHeading, "Earliest expiry before and after picking");
    const rulesList = document.createElement("ul");
    const strictItem = document.createElement("li");
    showCopy(
      strictItem,
      "Strict (>21 days) · {before} → {after}",
      { before: displayDate(s.flexible_min_expiry), after: displayDate(s.locked_min_expiry) }
    );
    const inclusiveItem = document.createElement("li");
    showCopy(
      inclusiveItem,
      "Inclusive (≥21 days) · {before} → {after}",
      { before: displayDate(inc.flexible_min_expiry), after: displayDate(inc.locked_min_expiry) }
    );
    rulesList.append(strictItem, inclusiveItem);
    pickEls.rules.replaceChildren(rulesHeading, rulesList);

    showCopy(
      pickEls.caveat,
      "Keep picked baskets intact. Check the lot label first."
    );
    pickEls.download.setAttribute("href", PICK_LOCK_ENDPOINT);
    pickEls.download.setAttribute(
      "download",
      "holiday-rush-pick-lock-" + proof.plan_sha256.slice(0, 12) + ".json"
    );
    pickEls.download.hidden = false;
    pickEls.panel.open = false;
    pickEls.panel.hidden = false;
  }

  // Pin the parsed proof, including both policies and the signed lot changes.
  // The fixed receipt contains only ASCII keys and values, integers and booleans.
  const PICK_LOCK_SHA256 = "a6e78c1ce6e68edc25da47049907c62f1f091e0c4fda71ad4ad2428ae6ff5e5e";
  async function verifiedPickLock(data) {
    if (!globalThis.crypto?.subtle) return false;
    const canonical = JSON.stringify(data, (_, value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") === PICK_LOCK_SHA256;
  }

  let pickLockToken = 0;

  async function loadPickLock(fetcher, expectedPlanSha256, totalOrders) {
    const pickEls = getPickLockElements();
    if (!pickEls) return false;
    hidePickLock(pickEls);
    const token = ++pickLockToken;
    try {
      const response = await fetcher(PICK_LOCK_ENDPOINT, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (token !== pickLockToken || !response?.ok) {
        if (token === pickLockToken) hidePickLock(pickEls);
        return false;
      }
      const raw = await response.json();
      if (token !== pickLockToken) return false;
      const proof = validatePickLock(raw, expectedPlanSha256, totalOrders);
      if (!proof) {
        hidePickLock(pickEls);
        return false;
      }
      if (!(await verifiedPickLock(raw)) || token !== pickLockToken) return false;
      // A slow proof may arrive while the operator is already choosing a shipment.
      // Keep the active control in place without changing focus or its value.
      const active = document.activeElement;
      const keepPosition = active?.closest?.("#receiving-horizon-body, #guided-receiving");
      const top = keepPosition && active.getBoundingClientRect().top;
      renderPickLock(pickEls, proof, totalOrders);
      if (keepPosition && document.activeElement === active) {
        const shift = active.getBoundingClientRect().top - top;
        if (Math.abs(shift) >= 1) globalThis.scrollBy?.({ top: shift, behavior: "instant" });
      }
      return true;
    } catch {
      if (token === pickLockToken) hidePickLock(pickEls);
      return false;
    }
  }

  // Triage step 2 offers the same pinned example on demand. The proof is requested only once the
  // shipment check for the held basket is ready, against the receiving plan the page already fetched
  // for its menu link. Leaving, failing or changing basket hides and collapses it, and a late proof
  // for an earlier state is dropped. The example never opens itself and never takes focus.
  const guided = { panel: null, fetcher: null, plan: null, key: null, observer: null };

  function guidedKey() {
    const panel = guided.panel;
    if (!panel || panel.hidden || panel.getAttribute("data-coverage") !== "ready") return null;
    const next = document.getElementById("guided-to-simulation");
    const href = next?.getAttribute("href");
    return next && !next.hidden && href ? href : null;
  }

  async function syncGuidedPickLock() {
    const key = guidedKey();
    if (key === guided.key) return false;
    guided.key = key;
    const pickEls = getPickLockElements();
    ++pickLockToken;
    hidePickLock(pickEls);
    if (!key || !pickEls || pickEls.panel.closest?.("#guided-receiving") !== guided.panel) return false;
    const token = pickLockToken;
    const plan = await guided.plan;
    if (!plan || token !== pickLockToken || guided.key !== key) return false;
    return loadPickLock(guided.fetcher, plan.evidence_sha256, plan.total_orders);
  }

  function watchGuidedStep(panel, fetcher) {
    let settle;
    guided.plan = new Promise((resolve) => { settle = resolve; });
    guided.panel = panel;
    guided.fetcher = fetcher;
    guided.key = null;
    guided.observer?.disconnect?.();
    guided.observer = null;
    if (typeof MutationObserver === "function") {
      guided.observer = new MutationObserver(() => { syncGuidedPickLock(); });
      guided.observer.observe(panel, { attributes: true, attributeFilter: ["hidden", "data-coverage"] });
    }
    syncGuidedPickLock();
    return settle;
  }

  function hidePanel(els) {
    ++pickLockToken;
    releaseHeaderWatch();
    els.panel.hidden = true;
    els.panel.open = false;
    els.select.replaceChildren();
    els.lines.replaceChildren();
    els.fallback.replaceChildren();
    showCopy(els.status, "");
    els.download.hidden = true;
    els.download.removeAttribute("href");
    els.download.removeAttribute("download");
    hidePickLock(getPickLockElements());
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

    // Impact paragraph: what happens without this shipment. On the verified plan it contrasts the listed
    // minimums with the other shipments complete (strict rule, one number on a tie). On any other plan it
    // states the single simulated total with the other shipments complete, never as a minimums figure.
    // The conditional action is written once: on its own line when replacement codes exist, else in place.
    const impactNote = document.createElement("p");
    const situation = document.createElement("span");
    const contrast = strictContrast(data, shipment);
    if (contrast && contrast.minimum === contrast.full) {
      showCopy(
        situation,
        "Without this shipment, {count} orders with the minimums or with the other shipments complete. More than 21 days left at shipping. Expiry simulated as {expiry}.",
        { count: contrast.full, expiry: STRICT_EXPIRY }
      );
    } else if (contrast) {
      showCopy(
        situation,
        "Without this shipment, {minimum} orders with the minimums or {full} with the other shipments complete. More than 21 days left at shipping. Expiry simulated as {expiry}.",
        { minimum: contrast.minimum, full: contrast.full, expiry: STRICT_EXPIRY }
      );
    } else {
      showCopy(
        situation,
        "Without this shipment, {without} orders in a simulation with the other shipments complete and simulated expiry.",
        { without: shipment.without_orders }
      );
    }
    impactNote.appendChild(situation);
    const hasBetterAlternative =
      shipment.alternative_orders !== null && shipment.alternative_orders > shipment.without_orders;
    const codes = hasBetterAlternative
      // Record UUIDs read as noise; show their short delivery code, other codes as they are.
      ? shipment.replacement_shipments.map((id) => (UUID_RE.test(String(id)) ? String(id).slice(0, 8) : String(id)))
      : [];
    if (!hasBetterAlternative || codes.length === 0) {
      const action = document.createElement("span");
      if (hasBetterAlternative) {
        showCopy(action, "To try for {alternative}, check the replacement shipments.", { alternative: shipment.alternative_orders });
      } else {
        showCopy(action, "Keep the remaining orders on hold.");
      }
      impactNote.append(" ", action);
    }
    els.fallback.append(baselineNote, impactNote);
    if (codes.length > 0) {
      const replacement = document.createElement("p");
      if (contrast && contrast.extras && contrast.extras.length > 0) {
        const lead = document.createElement("span");
        showCopy(
          lead,
          "To try for {alternative}, check {shipments} and these units above the minimums.",
          {
            alternative: shipment.alternative_orders,
            shipments: codes.join(", "),
          }
        );
        replacement.appendChild(lead);
        for (const [qty, sku, id] of contrast.extras) {
          const item = document.createElement("span");
          item.textContent = `+${qty} ${sku} \u00b7 ${shortCode(id)}`;
          replacement.append(document.createElement("br"), " ", item);
        }
      } else {
        showCopy(replacement, "To try for {alternative}, check {shipments}.", {
          alternative: shipment.alternative_orders,
          shipments: codes.join(", "),
        });
      }
      els.fallback.appendChild(replacement);
      if (contrast && contrast.replacementCheck) {
        const check = contrast.replacementCheck;
        const details = document.createElement("details");
        details.open = false;
        const summary = document.createElement("summary");
        showCopy(summary, "Check replacement items");
        const itemsNote = document.createElement("p");
        const itemsLead = document.createElement("span");
        showCopy(itemsLead, "Minimum for {shipment}", { shipment: check.shipment });
        itemsNote.appendChild(itemsLead);
        for (const [qty, sku] of check.needed) {
          const line = document.createElement("span");
          line.textContent = `${qty} ${sku}`;
          itemsNote.append(document.createElement("br"), " ", line);
        }
        const caution = document.createElement("p");
        if (check.joint) {
          showCopy(
            caution,
            "Check both {sku} quantities together ({replacementQty} + {extraQty}). Expiry is simulated, not confirmed. If a date differs, recalculate before counting on 389.",
            check.joint
          );
        } else {
          showCopy(
            caution,
            "Expiry is simulated, not confirmed. If a date differs, recalculate before counting on 389."
          );
        }
        details.append(summary, itemsNote, caution);
        // A fixed mobile bar can cover the entire answer after keyboard expansion.
        // Reveal only the clipped portion, keeping the disclosure and its focus ring in view.
        details.addEventListener("toggle", () => {
          if (!details.open || !details.isConnected) return;
          const rect = details.getBoundingClientRect();
          const footer = document.querySelector(".rp-tabbar")?.getBoundingClientRect();
          const end = footer?.height ? Math.min(innerHeight, footer.top) : innerHeight;
          const top = stickyHeaderBottom() + 8;
          if (rect.top < top || rect.top >= end) return;
          const shift = Math.min(rect.bottom - end + 8, rect.top - top);
          if (shift > 0) window.scrollBy({ top: Math.ceil(shift), behavior: "instant" });
        });
        els.fallback.appendChild(details);
      }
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

  const focusGuarded = typeof WeakSet === "function" ? new WeakSet() : null;

  function stickyHeaderBottom() {
    const topbar = document.querySelector?.(".topbar");
    const barRect = topbar?.getBoundingClientRect?.();
    if (!barRect || barRect.bottom <= 0 || barRect.top > 1) return 0;
    const pos = globalThis.getComputedStyle?.(topbar)?.position;
    if (pos && pos !== "sticky" && pos !== "fixed") return 0;
    return barRect.bottom;
  }

  // One root em in px, or 0 when the browser cannot say (the 8px floor then applies).
  function rootEm() {
    const size = Number.parseFloat(globalThis.getComputedStyle?.(document.documentElement)?.fontSize);
    return Number.isFinite(size) && size > 0 ? size : 0;
  }

  // The deep link (entry) leaves one typographic unit (1rem) of natural room between the bar and the
  // title, so a focus outline and a small finger drift stay visible when text spacing grows the bar.
  // Keyboard focus keeps the 8px floor. 90px and 5rem stay as the minimum scroll margin.
  function keepToggleBelowSticky(toggle, scrollIntoViewFirst, entry = false) {
    const stickyBottom = stickyHeaderBottom();
    const room = entry ? Math.max(8, rootEm()) : 8;
    if (stickyBottom > 0 && toggle.style) {
      const edge = Math.ceil(stickyBottom);
      toggle.style.scrollMarginBlockStart = entry
        ? "max(90px, 5rem, " + (edge + 8) + "px, calc(" + edge + "px + 1rem))"
        : "max(90px, 5rem, " + (edge + 8) + "px)";
    }
    if (scrollIntoViewFirst) {
      toggle.scrollIntoView?.({ block: "start", behavior: "instant" });
    }
    if (stickyBottom > 0) {
      const rect = toggle.getBoundingClientRect?.();
      if (rect && rect.top < stickyBottom + room) {
        globalThis.scrollBy?.({ top: rect.top - stickyBottom - room, behavior: "instant" });
      }
    }
  }

  function guardToggleFocus(toggle) {
    if (!toggle?.addEventListener) return;
    if (focusGuarded) {
      if (focusGuarded.has(toggle)) return;
      focusGuarded.add(toggle);
    }
    toggle.addEventListener("focus", () => {
      if (document.activeElement !== toggle) return;
      keepToggleBelowSticky(toggle, false);
      watchHeaderWhileReading(toggle);
    });
  }

  // A late text-spacing style or zoom can grow the sticky header, or the focused title and the content
  // above it, after the title took focus. While the operator is still on that title, keep it where it was
  // read and never under the header's real edge. Leaving ends the watch at once: a vertical wheel or
  // drag, a scroll key, Tab, a mouse or pen press outside the title (scrollbar included) or any focus
  // change. Without ResizeObserver nothing is watched and the page behaves as before.
  let headerWatch = null;

  function releaseHeaderWatch() {
    const stop = headerWatch;
    headerWatch = null;
    if (stop) stop();
  }

  const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Spacebar"]);

  function editableTarget(target) {
    const tag = String(target?.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable === true;
  }

  function watchHeaderWhileReading(toggle) {
    releaseHeaderWatch();
    const Observer = globalThis.ResizeObserver;
    const topbar = document.querySelector?.(".topbar");
    const on = globalThis.addEventListener;
    const off = globalThis.removeEventListener;
    const readTop = toggle?.getBoundingClientRect?.()?.top;
    if (typeof Observer !== "function" || !topbar || typeof on !== "function" || typeof off !== "function"
        || typeof readTop !== "number" || !Number.isFinite(readTop)) return;
    let start = null;
    const opts = { capture: true, passive: true };

    // Called after layout whenever the header or the title changes size. Same geometry, same answer.
    const keepReading = () => {
      if (document.activeElement !== toggle || toggle.isConnected === false) {
        releaseHeaderWatch();
        return;
      }
      const rect = toggle.getBoundingClientRect?.();
      if (!rect || !Number.isFinite(rect.top)) return;
      const edge = stickyHeaderBottom();
      const target = edge > 0 ? Math.max(readTop, edge + 8) : readTop;
      if (Math.abs(rect.top - target) <= 1) return;
      if (edge > 0 && toggle.style) {
        toggle.style.scrollMarginBlockStart = "max(90px, 5rem, " + (Math.ceil(edge) + 8) + "px)";
      }
      globalThis.scrollBy?.({ top: rect.top - target, behavior: "instant" });
    };
    const onWheel = (event) => {
      if (event.ctrlKey) return;
      if (Math.abs(event.deltaY || 0) > Math.abs(event.deltaX || 0)) releaseHeaderWatch();
    };
    const onTouchStart = (event) => {
      const t = event.touches;
      start = t && t.length === 1 ? { x: t[0].clientX, y: t[0].clientY } : null;
    };
    const onTouchMove = (event) => {
      const t = event.touches;
      if (!start || !t || t.length !== 1) return;
      const dx = t[0].clientX - start.x;
      const dy = t[0].clientY - start.y;
      if (Math.abs(dy) > 6 && Math.abs(dy) > Math.abs(dx)) releaseHeaderWatch();
    };
    const onKey = (event) => {
      if (event.key === "Tab") return releaseHeaderWatch();
      if (!SCROLL_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
      if (editableTarget(event.target)) return;
      if ((event.key === " " || event.key === "Spacebar") && event.target === toggle) return;
      releaseHeaderWatch();
    };
    const onPointer = (event) => {
      if (event.pointerType === "touch") return;
      const inside = event.target === toggle || (typeof toggle.contains === "function" && toggle.contains(event.target));
      if (!inside) releaseHeaderWatch();
    };
    const onLeave = () => releaseHeaderWatch();

    let observer;
    try {
      observer = new Observer(keepReading);
      observer.observe(topbar);
      observer.observe(toggle);
    } catch {
      observer?.disconnect?.();
      return;
    }
    on.call(globalThis, "wheel", onWheel, opts);
    on.call(globalThis, "touchstart", onTouchStart, opts);
    on.call(globalThis, "touchmove", onTouchMove, opts);
    on.call(globalThis, "keydown", onKey, opts);
    on.call(globalThis, "pointerdown", onPointer, opts);
    toggle.addEventListener("blur", onLeave);
    headerWatch = () => {
      observer.disconnect?.();
      off.call(globalThis, "wheel", onWheel, opts);
      off.call(globalThis, "touchstart", onTouchStart, opts);
      off.call(globalThis, "touchmove", onTouchMove, opts);
      off.call(globalThis, "keydown", onKey, opts);
      off.call(globalThis, "pointerdown", onPointer, opts);
      toggle.removeEventListener?.("blur", onLeave);
    };
  }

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
    const codes = shipmentCodes(validated.shipments.map((shipment) => shipment.shipment_id));
    els.select.replaceChildren();
    for (const shipment of validated.shipments) {
      byId.set(shipment.shipment_id, shipment);
      const option = document.createElement("option");
      option.value = shipment.shipment_id;
      const label = shipmentLabel(shipment, codes.get(shipment.shipment_id));
      if (label) {
        option.textContent = label;
      } else {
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
      }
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
    guardToggleFocus(els.toggle);
    if (globalThis.location?.hash === "#receiving-horizon") {
      els.panel.open = true;
      // Leave the shipment controls in view below the sticky header.
      els.toggle.focus?.({ preventScroll: true });
      keepToggleBelowSticky(els.toggle, true, true);
      // Measure the reading position after the deep link settled the title, not before.
      if (document.activeElement === els.toggle) watchHeaderWhileReading(els.toggle);
    }
    return true;
  }

  async function init(fetchImpl) {
    const els = getElements();
    const link = document.getElementById("receiving-horizon-link");
    const guidedPanel = els ? null : document.getElementById("guided-receiving");
    if (!els && !link && !guidedPanel) return false;
    if (els) hidePanel(els);
    if (link) link.hidden = true;
    const fetcher = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
    if (typeof fetcher !== "function") return false;
    // Step 2 reuses this entry request. It adds no request of its own until the step is ready.
    const settlePlan = guidedPanel ? watchGuidedStep(guidedPanel, fetcher) : null;
    try {
      const response = await fetcher(ENDPOINT, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response?.ok) return false;
      const data = await response.json();
      if (els) {
        const rendered = render(data);
        if (rendered && getPickLockElements()) {
          await loadPickLock(fetcher, data.evidence_sha256, data.total_orders);
        }
        return rendered;
      }
      const plan = validatePayload(data);
      if (link) link.hidden = plan === null;
      settlePlan?.(plan);
      return plan !== null;
    } catch {
      if (els) hidePanel(els);
      return false;
    } finally {
      settlePlan?.(null);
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
