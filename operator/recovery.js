(function () {
  "use strict";

  function showCopy(element, source, values = {}) {
    if (globalThis.HolidayRushLanguage) {
      globalThis.HolidayRushLanguage.message(element, source, values);
    } else {
      element.textContent = source.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (token, key) =>
        Object.hasOwn(values, key) ? String(values[key]) : token);
    }
  }

  function showCopyParts(element, parts) {
    const nodes = parts.flatMap(([source, values]) => {
      const span = document.createElement("span");
      showCopy(span, source.trim(), values);
      return [source.match(/^\s*/)[0], span, source.match(/\s*$/)[0]];
    });
    element.replaceChildren(...nodes);
  }

  const KNOWN_SIM_KEYS = new Set([
    "schema_version",
    "mode",
    "status",
    "order_id",
    "proposal_kind",
    "proposal",
    "reason",
    "before",
    "after",
    "same_input_fefo",
    "recovered_order_ids",
    "displaced_order_ids",
    "protected_order_ids",
    "violations",
    "snapshot_sha256",
    "simulation_sha256",
  ]);

  const state = {
    inboundContext: null,
    dispatchImpact: null,
    dispatchTimingLead: null,
    dispatchConstraint: null,
    dispatchReplenishment: null,
    dispatchExpiryBoundary: null,
    dispatchPartialReceipt: null,
    dualReceiptAvailable: false,
    evidenceVerified: false,
    scenarios: [],
    activeId: null,
    proofOpen: false,
  };

  const els = {
    backSupplierLink: document.getElementById("recovery-back-supplier"),
    backTriageLink: document.getElementById("recovery-back-triage"),
    reloadBtn: document.getElementById("btn-reload-recovery"),
    retryBtn: document.getElementById("btn-retry-recovery"),
    errorReturn: document.getElementById("recovery-return-from-error"),
    errorReturnLink: document.getElementById("recovery-return-from-error-link"),
    banner: document.getElementById("recovery-banner"),
    invalidOrder: document.getElementById("recovery-invalid-order"),
    errorDetails: document.getElementById("recovery-error-details"),
    errorDetail: document.getElementById("recovery-error-detail"),
    moduleStatus: document.getElementById("recovery-module-status"),
    moduleReload: document.getElementById("recovery-module-reload"),
    moduleBackOrder: document.getElementById("recovery-module-back-order"),
    inboundPanel: document.getElementById("inbound-context-panel"),
    leadShelfBadge: document.getElementById("lead-shelf-badge"),
    ctxOrderId: document.getElementById("ctx-order-id"),
    ctxSku: document.getElementById("ctx-sku"),
    ctxShipBy: document.getElementById("ctx-ship-by"),
    ctxCutoff: document.getElementById("ctx-cutoff"),
    ctxSupplier: document.getElementById("ctx-supplier"),
    ctxShipmentPo: document.getElementById("ctx-shipment-po"),
    ctxEtaQty: document.getElementById("ctx-eta-qty"),
    ctxShelfVerified: document.getElementById("ctx-shelf-verified"),
    workspace: document.getElementById("recovery-workspace"),
    quantityComparison: document.getElementById("quantity-comparison"),
    quantityDescription: document.getElementById("quantity-description"),
    quantityMinimum: document.getElementById("quantity-minimum"),
    quantityFull: document.getElementById("quantity-full"),
    quantityFullHeading: document.getElementById("quantity-full-heading"),
    quantityAlternative: document.getElementById("quantity-alternative"),
    briefShipment: document.getElementById("rp-brief-recovery-shipment"),
    quantityAlternativeAction: document.getElementById("quantity-alternative-action"),
    quantityAlternativeSummary: document.getElementById("quantity-alternative-summary"),
    inspectCoverageRepair: document.getElementById("inspect-coverage-repair"),
    downloadCoverageRepair: document.getElementById("download-coverage-repair"),
    queueCountBadge: document.getElementById("queue-count-badge"),
    queueList: document.getElementById("scenario-queue"),
    originEyebrow: document.getElementById("sim-origin-eyebrow"),
    simTitle: document.getElementById("sim-title"),
    simStatusBadge: document.getElementById("sim-status-badge"),
    simVerdict: document.getElementById("sim-verdict-line"),
    riskTradeoff: document.getElementById("risk-tradeoff"),
    hypotheticalNote: document.getElementById("sim-hypothetical-note"),
    proposalKind: document.getElementById("sim-proposal-kind"),
    simReason: document.getElementById("sim-reason"),
    hypothesisCard: document.getElementById("hypothesis-card"),
    hypothesisMain: document.getElementById("sim-hypothesis-main"),
    hypothesisSub: document.getElementById("sim-hypothesis-sub"),
    sameInputFefo: document.getElementById("same-input-fefo"),
    coverageAttribution: document.getElementById("coverage-attribution"),
    coverageTradeoff: document.getElementById("coverage-tradeoff"),
    dispatchImpact: document.getElementById("dispatch-impact"),
    dispatchProtected: document.getElementById("dispatch-impact-protected"),
    dispatchTiming: document.getElementById("dispatch-impact-timing"),
    dispatchConstraint: document.getElementById("dispatch-constraint"),
    dispatchConstraintSummary: document.getElementById("dispatch-constraint-summary"),
    dispatchReplenishment: document.getElementById("dispatch-replenishment"),
    dispatchReplenishmentSummary: document.getElementById("dispatch-replenishment-summary"),
    dispatchReplenishmentSource: document.getElementById("dispatch-replenishment-source"),
    dualReceiptDownload: document.getElementById("download-dual-receipt"),
    expiryBoundary: document.getElementById("dispatch-expiry-boundary"),
    expiryBoundarySummary: document.getElementById("dispatch-expiry-boundary-summary"),
    expiryBoundaryOrderIds: document.getElementById("dispatch-expiry-order-ids"),
    partialReceipt: document.getElementById("dispatch-partial-receipt"),
    partialReceiptSummary: document.getElementById("dispatch-partial-receipt-summary"),
    partialReceiptOrderIds: document.getElementById("dispatch-partial-receipt-order-ids"),
    receivingDecision: document.getElementById("receiving-decision"),
    receivingFallback: document.getElementById("receiving-decision-fallback"),
    receivingFullCondition: document.getElementById("receiving-full-condition"),
    receivingFullAction: document.getElementById("receiving-full-action"),
    receivingPartialCondition: document.getElementById("receiving-partial-condition"),
    receivingPartialAction: document.getElementById("receiving-partial-action"),
    receivingPhysicalCheck: document.getElementById("receiving-physical-check"),
    receivingFirstLot: document.getElementById("receiving-first-lot"),
    dispatchAlternativeSummary: document.getElementById("dispatch-impact-alternative-summary"),
    dispatchFefoSummary: document.getElementById("dispatch-impact-fefo-summary"),
    dispatchAlternativeList: document.getElementById("dispatch-impact-alternative-list"),
    dispatchFefoList: document.getElementById("dispatch-impact-fefo-list"),
    targetBadge: document.getElementById("target-complete-badge"),
    baCompleteAfter: document.getElementById("ba-complete-after"),
    baCompleteSub: document.getElementById("ba-complete-sub"),
    baRiskAfter: document.getElementById("ba-risk-after"),
    baRiskSub: document.getElementById("ba-risk-sub"),
    baTargetAfter: document.getElementById("ba-target-after"),
    baTargetSub: document.getElementById("ba-target-sub"),
    violationsBadge: document.getElementById("violations-badge"),
    protectedCount: document.getElementById("protected-count"),
    protectedList: document.getElementById("protected-list"),
    protectedDetails: document.getElementById("orders-protected-details"),
    recoveredCount: document.getElementById("recovered-count"),
    recoveredList: document.getElementById("recovered-list"),
    recoveredDetails: document.getElementById("orders-recovered-details"),
    displacedCount: document.getElementById("displaced-count"),
    displacedList: document.getElementById("displaced-list"),
    displacedDetails: document.getElementById("orders-displaced-details"),
    violationsBox: document.getElementById("violations-box"),
    proofHeading: document.getElementById("proof-heading"),
    toggleProofBtn: document.getElementById("btn-toggle-proof"),
    proofActions: document.getElementById("sim-proof-actions"),
    downloadBtn: document.getElementById("btn-download-recovery"),
    proofDetails: document.getElementById("proof-details"),
    proofShortcut: document.getElementById("sim-proof-shortcut"),
    proofOrderId: document.getElementById("proof-order-id"),
    proofSchemaMode: document.getElementById("proof-schema-mode"),
    proofOriginKey: document.getElementById("proof-origin-key"),
    proofInterventionKey: document.getElementById("proof-intervention-key"),
    proofEvidenceRef: document.getElementById("proof-evidence-ref"),
    proofSnapshotSha: document.getElementById("proof-snapshot-sha"),
    proofSimSha: document.getElementById("proof-sim-sha"),
    proofExtraWrap: document.getElementById("proof-extra-wrap"),
    proofExtraList: document.getElementById("proof-extra-list"),
  };

  function clearEl(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function setBadge(el, text, kind, values) {
    showCopy(el, text, values);
    el.className = "badge badge-" + kind;
  }

  function setBanner(el, text, kind, values) {
    showCopy(el, text, values);
    el.className = "banner banner-" + kind;
  }

  function formatVal(val) {
    if (val === null || val === undefined || val === "") return "None";
    if (typeof val === "object") return JSON.stringify(val);
    return String(val);
  }

  function formatBool(val) {
    if (val === true) return "Yes";
    if (val === false) return "No";
    return "n/a";
  }

  function formatSignedDelta(beforeVal, afterVal) {
    if (typeof beforeVal !== "number" || typeof afterVal !== "number") return "";
    const delta = afterVal - beforeVal;
    if (delta === 0) return " (no change)";
    return " (" + (delta > 0 ? "+" : "") + String(delta) + ")";
  }

  // The scenario catalog (scripts/build_recovery_scenarios.py) states the origin as a sentence; older inline
  // scenarios use a code. Both are shown; only a missing origin reads as unknown.
  const ORIGIN_SENTENCES = {
    hypothetical: "SCO inventory snapshot with a hypothetical receipt",
    snapshot: "SCO inventory snapshot with no additional stock",
  };
  function isHypotheticalOrigin(origin) {
    return origin === "hypothetical_receipt" || origin === ORIGIN_SENTENCES.hypothetical;
  }
  function scenarioOriginLabel(origin) {
    if (origin === "hypothetical_receipt") return "Hypothetical receipt";
    if (origin === "snapshot_only") return "Stock snapshot only";
    if (origin === ORIGIN_SENTENCES.hypothetical || origin === ORIGIN_SENTENCES.snapshot) return origin;
    return "Unknown scenario origin";
  }

  function humanProposalKind(kind) {
    const k = String(kind || "").trim();
    if (k === "confirmed_receipt") return "Simulate receipt";
    if (k === "reallocate") return "Reallocation within existing lots";
    return "Unknown intervention";
  }

  const orderAudit = [
    {details: els.protectedDetails, list: els.protectedList, count: els.protectedCount,
      key: "protected_order_ids", empty: "No protected orders specified."},
    {details: els.recoveredDetails, list: els.recoveredList, count: els.recoveredCount,
      key: "recovered_order_ids", empty: "No newly recovered orders."},
    {details: els.displacedDetails, list: els.displacedList, count: els.displacedCount,
      key: "displaced_order_ids", empty: "No displaced orders."},
  ];

  function renderAuditGroup({details, list, count, key, empty}, simulation) {
    const ids = Array.isArray(simulation?.[key]) ? simulation[key] : [];
    count.textContent = String(ids.length);
    clearEl(list);
    if (!details.open) return;
    if (!ids.length) {
      const li = document.createElement("li");
      li.className = "id-empty";
      showCopy(li, empty);
      list.appendChild(li);
      return;
    }
    for (const id of ids) {
      const li = document.createElement("li");
      li.textContent = formatVal(id);
      list.appendChild(li);
    }
  }

  function closeOrderAudit() {
    for (const {details, list} of orderAudit) {
      details.open = false;
      clearEl(list);
    }
  }

  function setProofOpen(open, keepFocus) {
    state.proofOpen = Boolean(open);
    els.proofDetails.classList.toggle("hidden", !state.proofOpen);
    els.toggleProofBtn.setAttribute("aria-expanded", state.proofOpen ? "true" : "false");
    els.proofShortcut?.setAttribute("aria-expanded", state.proofOpen ? "true" : "false");
    showCopy(els.toggleProofBtn, state.proofOpen ? "Hide technical proof" : "Show technical proof");
    if (keepFocus) {
      els.toggleProofBtn.focus();
    }
  }

  function proofFingerprint(scenario) {
    const simulation = scenario?.simulation;
    const hash = simulation?.simulation_sha256;
    return ["recoverable", "blocked"].includes(simulation?.status)
      && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash) ? hash : null;
  }

  function setProofAvailability(available) {
    els.proofActions.hidden = !available;
    els.downloadBtn.hidden = !available;
    els.downloadBtn.disabled = !available;
    els.proofShortcut.hidden = !available;
    els.toggleProofBtn.hidden = !available;
    if (!available) setProofOpen(false, false);
  }

  function renderInboundContext() {
    const ctx = state.inboundContext;
    if (!ctx) {
      els.inboundPanel.classList.add("hidden");
      return;
    }

    const lead = ctx.native_lead && typeof ctx.native_lead === "object" ? ctx.native_lead : {};
    els.inboundPanel.classList.remove("hidden");
    setBadge(els.leadShelfBadge, "Shelf life: Unverified (purchase lead)", "warn");

    els.ctxOrderId.textContent = formatVal(ctx.order_id);
    els.ctxSku.textContent = formatVal(ctx.sku);
    renderInboundDateFields(ctx);
    els.ctxSupplier.textContent =
      formatVal(lead.supplier_name) + " (" + formatVal(lead.supplier_id) + ")";
    els.ctxShipmentPo.textContent =
      formatVal(lead.shipment_id) + " / PO " + formatVal(lead.purchase_order_id);
    showCopy(els.ctxShelfVerified, "Not verified. The shipment is not in stock yet.");
  }

  function renderInboundDateFields(context) {
    const dateOptions = {dateStyle: "medium"};
    els.ctxShipBy.textContent = formatCivilDate(context.ship_by, dateOptions);
    els.ctxCutoff.textContent = formatCivilDate(context.expiry_cutoff_exclusive, dateOptions);
    const language = globalThis.HolidayRushLanguage;
    const lead = context.native_lead;
    const quantity = Number.isSafeInteger(lead?.quantity) && lead.quantity >= 0
      ? new Intl.NumberFormat(language?.getLanguage?.() || "en").format(lead.quantity)
      : language?.text?.("Unavailable") ?? "Unavailable";
    showCopy(els.ctxEtaQty, "ETA {date} · Announced qty {quantity}", {
      date: formatCivilDate(lead?.eta, dateOptions), quantity,
    });
  }

  // The original coverage_repair simulation published in judge-demo/receipts/strict.json, identified by its
  // canonical simulation digest and its input (order and snapshot). Only this simulation, after the page's
  // Web Crypto check, is labelled as the original plan with the FEFO orders it keeps. A different plan with
  // the same totals (for example the paired variant) never receives this label.
  const ORIGINAL_SIMULATION = Object.freeze({
    simulation: "bfedeea2d694a43c0839bbd085f7787a5310c993f33773e20ee53db794a24e0a",
    order: "50e1fd5c-cc22-4c90-be89-cb95d2ae6820",
    snapshot: "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734",
  });

  // FEFO orders the original plan keeps, counted from both sides: FEFO minus its own exclusive orders, and
  // the plan total minus its new orders. Null unless both agree and match the totals already shown.
  function originalKept(alternative) {
    const context = state.inboundContext;
    if (state.evidenceVerified !== true || !alternative || context?.order_id !== ORIGINAL_SIMULATION.order
        || context.snapshot_sha256 !== ORIGINAL_SIMULATION.snapshot) return null;
    const sim = state.scenarios.find((entry) => entry?.id === "coverage_repair")?.simulation;
    if (!sim || sim.simulation_sha256 !== ORIGINAL_SIMULATION.simulation || sim.order_id !== ORIGINAL_SIMULATION.order
        || sim.snapshot_sha256 !== ORIGINAL_SIMULATION.snapshot) return null;
    const distinct = (list) => Array.isArray(list) && list.every((id) => typeof id === "string" && id)
      && new Set(list).size === list.length;
    const plan = sim.after?.complete_orders;
    const fefo = sim.same_input_fefo?.complete_orders;
    const added = sim.covered_by_candidate_only;
    const removed = sim.covered_by_same_input_fefo_only;
    if (!Number.isInteger(plan) || !Number.isInteger(fefo) || !distinct(added) || !distinct(removed)) return null;
    const kept = fefo - removed.length;
    if (kept !== plan - added.length || kept < 0 || plan !== alternative.planOrders || fefo !== alternative.fefoOrders) {
      return null;
    }
    return {kept, fefo};
  }

  function describeRiskChange(riskDelta) {
    if (!Number.isInteger(riskDelta)) return [""];
    if (riskDelta === 0) return ["Same number of remaining units at risk as FEFO."];
    const count = Math.abs(riskDelta);
    const source = riskDelta > 0
      ? (count === 1 ? "{count} more remaining unit at risk than FEFO." : "{count} more remaining units at risk than FEFO.")
      : (count === 1 ? "{count} fewer remaining unit at risk than FEFO." : "{count} fewer remaining units at risk than FEFO.");
    return [source, { count }];
  }

  // Tells the step 3 summary card how the simulation ended: ready (verified alternative), no-alternative
  // (simulations loaded without a comparable plan), none (no inbound context) or failed (did not load).
  function setSummaryState(value) {
    if (!els.quantityAlternative) return;
    if (value) els.quantityAlternative.setAttribute("data-summary-state", value);
    else els.quantityAlternative.removeAttribute?.("data-summary-state");
  }

  // One line in the step 3 summary, between the hold and the action: the shipment the simulation uses, its supplier
  // and the unconfirmed expiry. Shown only for the same payload whose two quantities were just verified, when the
  // evidence references name the full shipment and purchase IDs, the supplier is a clean name, the fingerprints and
  // dates are valid and the ETA falls between the snapshot and the ship date. Otherwise it is cleared and hidden.
  // The text is a live message, so a language change re-renders the same facts and an empty line stays empty.
  const SHIPMENT_LINE = "Shipment {shipment} · {supplier} · Expiry to confirm";

  function clearShipmentLine() {
    if (!els.briefShipment) return;
    els.briefShipment.hidden = true;
    showCopy(els.briefShipment, "");
  }

  function shipmentLine(payload, comparison) {
    const lead = payload?.native_lead;
    if (!comparison || !lead || typeof lead !== "object" || lead.shelf_life_verified !== false) return null;
    const {shipment_id: id, purchase_order_id: purchase, supplier_name: supplier, eta} = lead;
    const clean = (value) => typeof value === "string" && value.length > 0 && value === value.trim()
      && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
    if (!clean(lead.supplier_id) || !clean(id) || !clean(purchase) || !clean(supplier)) return null;
    if (![payload.snapshot_sha256, payload.evidence_sha256].every((value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value))) return null;
    if (![payload.as_of, payload.ship_by, eta].every(isCivilDate) || eta < payload.as_of || eta > payload.ship_by) return null;
    for (const scenarioId of ["minimum_receipt", "full_quantity"]) {
      const entries = Array.isArray(payload.scenarios) ? payload.scenarios.filter((entry) => entry?.id === scenarioId) : [];
      if (entries.length !== 1 ||
          entries[0].simulation?.proposal?.evidence_ref !== `hypothetical:${id}:${purchase}:${scenarioId}`) return null;
    }
    return {shipment: id.length > 12 ? id.slice(0, 8) : id, supplier};
  }

  // Canonical JSON and SHA-256 live in RecoveryQuantity.matchesDigest. This checks consistency, not
  // authenticity. It always hands over this page's own Web Crypto. true: the digest matches. false: it does
  // not, or it could not be computed. null: no Web Crypto here (old browsers, plain HTTP on a non-local host,
  // Node test sandboxes), so nothing can be checked. A missing helper with Web Crypto present fails closed.
  function digestMatches(body, expectedHex) {
    const check = globalThis.RecoveryQuantity?.matchesDigest;
    if (typeof check === "function") return check(body, expectedHex, globalThis.crypto);
    return Promise.resolve(globalThis.crypto?.subtle ? false : null);
  }

  // Uses the verdict taken once per load, before the context was used. Without a confirmed digest the line stays empty.
  function renderShipmentLine(payload, comparison) {
    const values = shipmentLine(payload, comparison);
    if (!values || !els.briefShipment || !state.inboundContext || state.evidenceVerified !== true) {
      clearShipmentLine();
      return;
    }
    showCopy(els.briefShipment, SHIPMENT_LINE, values);
    els.briefShipment.hidden = false;
  }

  function renderQuantityComparison(comparison, alternative) {
    if (!comparison) clearShipmentLine();
    if (!els.quantityComparison) return;
    els.quantityComparison.hidden = !comparison;
    els.quantityAlternative.hidden = true;
    setSummaryState(comparison ? (alternative ? "ready" : "no-alternative") : "");
    for (const name of ["data-plan-orders", "data-fefo-orders", "data-risk-delta", "data-original-kept"]) {
      els.quantityAlternative.removeAttribute?.(name);
    }
    if (els.downloadCoverageRepair) els.downloadCoverageRepair.disabled = true;
    showCopy(els.quantityFullHeading, comparison && alternative
      ? "Announced quantity in the original allocation order" : "Full Announced Quantity");
    if (!comparison) return;

    const {minimum, full} = comparison;
    const minimumPass = minimum.status === "recoverable";
    const fullPass = full.status === "recoverable";
    const verifiedUnits = state.evidenceVerified === true
      && Number.isSafeInteger(minimum?.units) && minimum.units > 0
      && Number.isSafeInteger(full?.units) && full.units > 0
      && minimum.units !== full.units;
    let summary = verifiedUnits
      ? "Both simulated quantities ({minimum} or {full} units) keep the existing plan."
      : "Both simulated quantities keep the existing plan.";
    if (minimumPass && fullPass) {
      summary = verifiedUnits
        ? "The basket fits in simulation with either {minimum} or {full} units."
        : "The basket fits with both simulated quantities.";
    } else if (minimumPass) {
      summary = "The simulated minimum ({minimum}) fits this basket. The announced quantity ({full}) keeps the existing plan.";
    } else if (fullPass) {
      summary = "The simulated announced quantity ({full}) fits this basket. The minimum ({minimum}) keeps the existing plan.";
    }
    const summaryParts = [["Keep the basket on hold. "]];
    if (alternative) {
      const minimumSummary = minimumPass ? "The simulated minimum ({minimum}) fits this basket. "
        : "The simulated minimum ({minimum}) keeps the existing plan. ";
      summaryParts.push(
        [minimumSummary, {minimum: minimum.units}],
        ["The verified alternative uses all {full} announced units with a different allocation order.",
          {full: full.units}]);
      showCopy(els.quantityAlternativeAction,
        "Keep the basket on hold until receiving verifies the lot, quantity and expiry.");
      const totals = {
        count: alternative.planOrders,
        fefo: alternative.fefoOrders,
        gain: alternative.planOrders - alternative.fefoOrders,
      };
      const orderSummary = totals.gain > 0
        ? "With the same stock snapshot and simulated receipt, the RushProof plan completes {count} orders including this basket. That is {gain} more than the earliest-expiry plan (FEFO), which completes {fefo}. "
        : "With the same stock snapshot and simulated receipt, the RushProof and earliest-expiry (FEFO) plans each complete {count} orders. The RushProof plan completes this basket. ";
      const original = totals.gain > 0 ? originalKept(alternative) : null;
      showCopyParts(els.quantityAlternativeSummary, [
        [orderSummary, totals],
        ...(original ? [["This is the original simulation. It keeps {kept} of the {fefo} FEFO orders. ", original]] : []),
        describeRiskChange(alternative.riskDelta),
      ]);
      if (original) els.quantityAlternative.setAttribute("data-original-kept", String(original.kept));
      // Verified totals for the step 3 summary card and its comparison chart (read-only).
      els.quantityAlternative.setAttribute("data-plan-orders", String(totals.count));
      els.quantityAlternative.setAttribute("data-fefo-orders", String(totals.fefo));
      els.quantityAlternative.setAttribute("data-risk-delta", Number.isInteger(alternative.riskDelta) ? String(alternative.riskDelta) : "");
      els.quantityAlternative.hidden = false;
      if (els.downloadCoverageRepair) {
        els.downloadCoverageRepair.disabled = !state.scenarios.some(
          (entry) => entry.id === "coverage_repair" && proofFingerprint(entry),
        );
      }
    } else {
      summaryParts.push([summary, {minimum: minimum.units, full: full.units}]);
    }
    showCopyParts(els.quantityDescription, summaryParts);

    for (const [card, result] of [[els.quantityMinimum, minimum], [els.quantityFull, full]]) {
      const resultText = result.status === "recoverable" ? "Recoverable in simulation" : "Hold · plan retained";
      const fields = {units: result.units, verdict: resultText, plan: result.planOrders,
        fefo: result.fefoOrders, risk: result.unitsAtRisk, protected: result.protectedCount};
      for (const [key, value] of Object.entries(fields)) {
        showCopy(card.querySelector(`[data-quantity="${key}"]`), String(value));
      }
      const retained = result.status === "blocked";
      showCopy(card.querySelector('[data-quantity="plan"]').previousElementSibling,
        retained ? "Complete orders in retained plan" : "Complete orders in resulting plan");
      showCopy(card.querySelector('[data-quantity="risk"]').previousElementSibling,
        retained ? "Units at risk in retained plan" : "Units at risk in resulting plan");
      card.querySelector('[data-quantity="verdict"]').dataset.outcome = result.status;
    }
  }

  function scenarioCopy(entry, numbered) {
    const title = formatVal(entry.title || entry.id);
    const minimum = /^Receive the (\d+)-unit deficit at the ETA with enough shelf life$/.exec(title);
    const full = /^Receive all (\d+) announced units with enough shelf life$/.exec(title);
    const numberedTitle = numbered === undefined ? [] : [["{index}. ", { index: numbered }]];
    if (minimum) {
      const key = minimum[1] === "1"
        ? "Receive the 1-unit deficit at the ETA with enough shelf life"
        : "Receive the {quantity}-unit deficit at the ETA with enough shelf life";
      return [...numberedTitle, [key, { quantity: minimum[1] }]];
    }
    if (full) {
      const key = full[1] === "1"
        ? "Receive the 1 announced unit with enough shelf life"
        : "Receive all {quantity} announced units with enough shelf life";
      return [...numberedTitle, [key, { quantity: full[1] }]];
    }
    return [...numberedTitle, [title]];
  }

  function renderQueue() {
    clearEl(els.queueList);
    const list = state.scenarios;
    setBadge(
      els.queueCountBadge,
      list.length === 1 ? "{count} scenario" : "{count} scenarios",
      "neutral", { count: list.length }
    );

    list.forEach((entry, index) => {
      const sim = entry && entry.simulation && typeof entry.simulation === "object" ? entry.simulation : {};
      const status = String(sim.status || "unknown");
      const isSelected = entry.id === state.activeId;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "queue-item-btn";
      btn.tabIndex = isSelected ? 0 : -1;
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");

      const head = document.createElement("span");
      head.className = "queue-item-head";

      const title = document.createElement("span");
      title.className = "queue-item-title";
      showCopyParts(title, scenarioCopy(entry, index + 1));

      const badge = document.createElement("span");
      if (status === "recoverable") {
        badge.className = "badge badge-ok";
        showCopy(badge, "Recoverable");
      } else if (status === "blocked") {
        badge.className = "badge badge-warn";
        showCopy(badge, "Blocked");
      } else {
        badge.className = "badge badge-neutral";
        showCopy(badge, "Status: {status}", { status });
      }

      head.appendChild(title);
      head.appendChild(badge);

      const meta = document.createElement("span");
      meta.className = "queue-item-meta";
      if (isHypotheticalOrigin(entry.origin) && sim.proposal_kind === "confirmed_receipt") {
        showCopy(meta, "Simulated receipt · not verified in SCO");
      } else {
        showCopyParts(meta, [
          ["Origin: "],
          [scenarioOriginLabel(entry.origin)],
          [" · "],
          [humanProposalKind(sim.proposal_kind)],
        ]);
      }

      btn.appendChild(head);
      btn.appendChild(meta);

      btn.addEventListener("click", () => {
        const focused = document.activeElement === btn;
        selectScenario(entry.id);
        if (focused) els.queueList.children[index]?.focus({preventScroll: true});
      });
      btn.addEventListener("keydown", (event) => {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey
            || event.metaKey || event.shiftKey) return;
        let nextIndex;
        switch (event.key) {
          case "ArrowDown": nextIndex = (index + 1) % list.length; break;
          case "ArrowUp": nextIndex = (index - 1 + list.length) % list.length; break;
          case "Home": nextIndex = 0; break;
          case "End": nextIndex = list.length - 1; break;
          default: return;
        }
        event.preventDefault();
        selectScenario(list[nextIndex].id);
        els.queueList.children[nextIndex]?.focus();
      });

      els.queueList.appendChild(btn);
    });
  }

  function renderHypothesisCard(sim) {
    const proposal = sim.proposal && typeof sim.proposal === "object" ? sim.proposal : null;
    const lot = proposal && proposal.lot && typeof proposal.lot === "object" ? proposal.lot : null;

    if (!lot) {
      els.hypothesisCard.classList.add("hidden");
      return;
    }

    els.hypothesisCard.classList.remove("hidden");
    const dateOptions = {dateStyle: "medium"};
    showCopy(els.hypothesisMain, "Qty {quantity} of {sku} · Expires {date}", {
      quantity: formatVal(lot.quantity), sku: formatVal(lot.sku), date: formatCivilDate(lot.expires_on, dateOptions),
    });
    showCopy(els.hypothesisSub,
      "Assumed available on {date}. This hypothetical lot is separate from the observed purchase lead.",
      { date: formatCivilDate(lot.available_on, dateOptions) });
  }

  function dispatchGroupMatches(rows, expected) {
    if (!Array.isArray(rows) || !Array.isArray(expected) || rows.length !== expected.length) return false;
    const ids = new Set(expected);
    return rows.every((row, index) => row && ids.delete(row.order_id) &&
      isCivilDate(row.ship_by) &&
      (index === 0 || rows[index - 1].ship_by <= row.ship_by));
  }

  function isCivilDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const day = new Date(value + "T00:00:00Z");
    return Number.isFinite(day.valueOf()) && day.toISOString().slice(0, 10) === value;
  }

  function renderDispatchGroup(summary, list, rows) {
    showCopy(summary, rows.length === 0 ? "0 orders." : (rows.length === 1
      ? "{count} order. Earliest ship-by date: {date}."
      : "{count} orders. Earliest ship-by date: {date}."),
    { count: rows.length, date: rows[0]?.ship_by });
    const details = list.closest("details");
    details.hidden = rows.length === 0;
    list.replaceChildren();
    for (const {order_id: orderId, ship_by: shipBy} of rows) {
      const row = document.createElement("li");
      const time = document.createElement("time");
      time.dateTime = shipBy;
      time.textContent = shipBy;
      row.append(time, document.createTextNode(" · " + orderId));
      list.appendChild(row);
    }
  }

  function renderDispatchCounterfactual({panel, summary, list}, change, lead, premise, opening, decision = "") {
    if (!panel) return;
    const uncovered = change?.uncovered_order_ids;
    const orderId = state.inboundContext?.order_id;
    const visible = premise && orderId && change?.scenario_id === lead.scenario_id &&
      change.mode === "simulation" && change.cohort_order_count === lead.cohort_order_count &&
      Number.isSafeInteger(change.covered_order_count) && change.covered_order_count >= 0 &&
      change.covered_order_count < change.cohort_order_count && change.protected_count === lead.protected_count &&
      typeof change.plan_sha256 === "string" && /^[a-f0-9]{64}$/.test(change.plan_sha256) &&
      Array.isArray(uncovered) && uncovered.length === change.cohort_order_count - change.covered_order_count &&
      uncovered.every((id, index) => typeof id === "string" && id.trim() &&
        (index === 0 || uncovered[index - 1] < id)) &&
      change.target_complete === !uncovered.includes(orderId);
    panel.hidden = !visible;
    list.hidden = !visible;
    if (!visible) {
      panel.open = false;
      summary.textContent = "";
      list.replaceChildren();
      return false;
    }
    const [openingSource, openingValues] = opening;
    const parts = [
      [openingSource, {
        ...openingValues,
        covered: change.covered_order_count,
        cohort: change.cohort_order_count,
      }],
      [change.target_complete
        ? " This basket has a complete simulated allocation."
        : " This basket is still incomplete in the simulation."],
      [" Protected orders keep their simulated lot allocations."],
    ];
    if (decision) parts.push([" " + decision]);
    parts.push([" Incomplete orders:"]);
    showCopyParts(summary, parts);
    list.replaceChildren(...uncovered.map(id => {
      const item = document.createElement("li");
      item.textContent = id;
      return item;
    }));
    return true;
  }

  function renderReceivingPhysicalCheck(proofVisible) {
    if (!els.receivingPhysicalCheck) return;
    const context = state.inboundContext;
    const first = context?.native_lead;
    const entry = state.scenarios.find(scenario => scenario.id === state.activeId);
    const simulation = entry?.simulation;
    const proposal = simulation?.proposal;
    const lot = proposal?.lot;
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const matched = proofVisible && first && lot && entry.id === "coverage_repair" &&
      typeof context.order_id === "string" && context.order_id.trim() &&
      typeof context.sku === "string" && context.sku.trim() &&
      simulation.order_id === context.order_id && simulation.status === "recoverable" &&
      proposal.kind === "confirmed_receipt" && first.shelf_life_verified === false &&
      typeof first.shipment_id === "string" && first.shipment_id.trim() &&
      typeof first.purchase_order_id === "string" && first.purchase_order_id.trim() &&
      proposal.evidence_ref === "hypothetical:" + first.shipment_id + ":" + first.purchase_order_id + ":coverage_repair" &&
      lot.id === "hypothetical:" + context.order_id + ":full_quantity" &&
      lot.sku === context.sku && Number.isSafeInteger(lot.quantity) && lot.quantity > 0 &&
      lot.quantity === first.quantity && lot.available_on === first.eta &&
      typeof lot.available_on === "string" && day.test(lot.available_on) &&
      typeof lot.expires_on === "string" && day.test(lot.expires_on) &&
      lot.expires_on > lot.available_on && day.test(context.expiry_cutoff_exclusive) &&
      Date.parse(lot.expires_on) - Date.parse(context.expiry_cutoff_exclusive) === 86400000;
    els.receivingPhysicalCheck.hidden = !matched;
    showCopy(els.receivingFirstLot, matched
      ? "First lot in the simulation uses {count} units of {sku}. Assumed arrival {arrival}. Tested expiry {expiry}."
      : "", matched ? { count: lot.quantity, sku: lot.sku, arrival: lot.available_on, expiry: lot.expires_on } : {});
  }

  function renderReceivingDecision(lead, received, required, proofVisible) {
    if (!els.receivingDecision) return;
    els.receivingDecision.hidden = !proofVisible;
    els.receivingFallback.hidden = Boolean(proofVisible);
    renderReceivingPhysicalCheck(proofVisible);
    if (!proofVisible) {
      showCopy(els.receivingFullCondition, "");
      showCopy(els.receivingFullAction, "");
      showCopy(els.receivingPartialCondition, "");
      showCopy(els.receivingPartialAction, "");
      return;
    }
    showCopy(els.receivingFullCondition, required === 1
      ? "If at least {required} eligible unit arrives on {date} with expiry on or after {expiry}"
      : "If at least {required} eligible units arrive on {date} with expiry on or after {expiry}",
    { required, date: lead.eta, expiry: lead.hypothetical_minimum_expiry });
    showCopy(els.receivingFullAction,
      "Keep the basket on hold. At receiving, check both lots and verify their expiry dates. Then reassess with updated stock.");
    showCopy(els.receivingPartialCondition, required === 1
      ? "If only {received} of {required} eligible unit arrives" : "If only {received} of {required} eligible units arrive",
    { received, required });
    showCopy(els.receivingPartialAction,
      "Keep the basket on hold. Confirm the missing eligible unit from the second shipment.");
  }

  function renderDispatchReceiptControls(lead, leadVisible) {
    const expiry = state.dispatchExpiryBoundary?.expiry;
    renderDispatchCounterfactual({
      panel: els.expiryBoundary, summary: els.expiryBoundarySummary, list: els.expiryBoundaryOrderIds,
    }, state.dispatchExpiryBoundary, lead,
      leadVisible && typeof expiry === "string" && /^\d{4}-\d{2}-\d{2}$/.test(expiry) &&
        Date.parse(lead.hypothetical_minimum_expiry) - Date.parse(expiry) === 86400000 && expiry > lead.eta,
      ["With expiry on {expiry}, this rehearsal covers {covered} of {cohort} selected orders.", { expiry }]);

    const partial = state.dispatchPartialReceipt;
    const received = partial?.received_units;
    const required = partial?.required_units;
    const partialVisible = renderDispatchCounterfactual({
      panel: els.partialReceipt, summary: els.partialReceiptSummary, list: els.partialReceiptOrderIds,
    }, partial, lead,
      leadVisible && partial && partial.expiry === lead.hypothetical_minimum_expiry &&
        required === lead.hypothetical_receipt_units && Number.isSafeInteger(received) &&
        received >= 0 && received === required - 1,
      [
        required === 1
          ? "With {received} of {required} eligible unit, this rehearsal covers {covered} of {cohort} selected orders."
          : "With {received} of {required} eligible units, this rehearsal covers {covered} of {cohort} selected orders.",
        { received, required },
      ],
      "Keep the basket on hold and confirm one more eligible unit before reconsidering release.");
    renderReceivingDecision(lead, received, required, partialVisible);
  }

  function renderDispatchReplenishment(constraint, proofVisible) {
    if (!els.dispatchReplenishment) return;
    const lead = state.dispatchReplenishment;
    const isoDay = /^\d{4}-\d{2}-\d{2}$/;
    const visible = proofVisible && lead && lead.scenario_id === constraint.scenario_id &&
      lead.sku === constraint.sku &&
      [lead.shipment_id, lead.supplier_id, lead.purchase_order_id].every(
        value => typeof value === "string" && value.trim().length > 0
      ) &&
      typeof lead.eta === "string" && isoDay.test(lead.eta) &&
      typeof lead.hypothetical_minimum_expiry === "string" && isoDay.test(lead.hypothetical_minimum_expiry) &&
      lead.hypothetical_minimum_expiry > lead.eta &&
      lead.protected_count === state.dispatchImpact.protected_count &&
      Number.isSafeInteger(lead.cohort_order_count) && lead.cohort_order_count >= constraint.cohort_order_count &&
      typeof lead.proof_sha256 === "string" && /^[a-f0-9]{64}$/.test(lead.proof_sha256) &&
      Number.isSafeInteger(lead.announced_quantity) &&
      lead.hypothetical_receipt_units === constraint.demand_units - constraint.capacity_upper_bound &&
      lead.announced_quantity >= lead.hypothetical_receipt_units;
    els.dispatchReplenishment.hidden = !visible;
    renderDispatchReceiptControls(lead, visible);
    if (els.dualReceiptDownload) {
      const downloadable = visible && state.dualReceiptAvailable && state.inboundContext;
      els.dualReceiptDownload.hidden = !downloadable;
      if (downloadable) {
        els.dualReceiptDownload.href = "/api/dual-receipt?order_id=" + encodeURIComponent(state.inboundContext.order_id);
      } else {
        els.dualReceiptDownload.removeAttribute("href");
      }
    }
    if (!visible) return;
    showCopy(els.dispatchReplenishmentSummary,
      "The second shipment needs {count} of {sku} on {arrival}, with expiry on or after {expiry}. If both receipts arrive as simulated, this basket and the earlier FEFO orders fit without changing the simulated allocations for protected orders.",
      {count: lead.hypothetical_receipt_units, sku: lead.sku, arrival: lead.eta, expiry: lead.hypothetical_minimum_expiry});
    showCopy(els.dispatchReplenishmentSource,
      "SCO shipment {shipment} · PO {purchase} · supplier {supplier} · ETA {arrival} · announced quantity {quantity}",
      {shipment: lead.shipment_id, purchase: lead.purchase_order_id, supplier: lead.supplier_id,
        arrival: lead.eta, quantity: lead.announced_quantity});
  }

  function renderDispatchConstraint(entry, impactAvailable) {
    if (!els.dispatchConstraint) return;
    const proof = state.dispatchConstraint;
    const visible = impactAvailable && proof?.scenario_id === entry?.id &&
      typeof proof.sku === "string" && proof.sku.trim() &&
      Number.isSafeInteger(proof.demand_units) &&
      Number.isSafeInteger(proof.capacity_upper_bound) &&
      proof.demand_units > proof.capacity_upper_bound && proof.capacity_upper_bound >= 0 &&
      Number.isSafeInteger(proof.cohort_order_count) && proof.cohort_order_count > 0 &&
      typeof proof.ship_by_through === "string" && /^\d{4}-\d{2}-\d{2}$/.test(proof.ship_by_through);
    els.dispatchConstraint.hidden = !visible;
    renderDispatchReplenishment(proof, visible);
    if (!visible) {
      showCopy(els.dispatchConstraintSummary, "");
      return;
    }
    const message = proof.cohort_order_count === 1
      ? "This basket needs {required} of {sku} by {date}. Eligible stock is limited to {capacity}."
      : "This basket and the earlier FEFO orders make up {orders} orders due by {date}. They need {required} of {sku}, and eligible stock is limited to {capacity}.";
    showCopy(els.dispatchConstraintSummary, message, {orders: proof.cohort_order_count,
      date: proof.ship_by_through, required: proof.demand_units, capacity: proof.capacity_upper_bound, sku: proof.sku});
  }

  function firstFefoCumulativeLead(alternativeRows, fefoRows) {
    // Orders common to both plans cancel. Reconcile all orders for a date
    // before checking the cumulative difference at that date.
    const difference = new Map();
    for (const [rows, delta] of [[fefoRows, 1], [alternativeRows, -1]]) {
      for (const {ship_by} of rows) {
        difference.set(ship_by, (difference.get(ship_by) ?? 0) + delta);
      }
    }
    let lead = 0;
    for (const day of [...difference.keys()].sort()) {
      lead += difference.get(day);
      if (lead > 0) return {date: day, delta: lead};
    }
    return null;
  }

  function formatCivilDate(isoDay, options = {month: "long", day: "numeric"}) {
    const language = globalThis.HolidayRushLanguage;
    if (!isCivilDate(isoDay)) return language?.text?.("Unavailable") ?? "Unavailable";
    const date = new Date(isoDay + "T00:00:00Z");
    return new Intl.DateTimeFormat(language?.getLanguage?.() || "en", {...options, timeZone: "UTC"}).format(date);
  }

  function renderDispatchTiming(lead) {
    state.dispatchTimingLead = lead;
    if (!els.dispatchTiming) return;
    els.dispatchTiming.hidden = !lead;
    if (!lead) {
      showCopy(els.dispatchTiming, "");
      return;
    }
    showCopy(
      els.dispatchTiming,
      lead.delta === 1
        ? "Through {date}, FEFO covers {count} more order with the same simulated receipt."
        : "Through {date}, FEFO covers {count} more orders with the same simulated receipt.",
      { date: formatCivilDate(lead.date), count: lead.delta },
    );
  }

  function renderDispatchImpact(entry, sim) {
    if (!els.dispatchImpact) return false;
    const impact = state.dispatchImpact;
    const available = entry?.id === "coverage_repair" && impact?.scenario_id === entry.id &&
      sim.status === "recoverable" && Number.isInteger(impact.protected_count) &&
      impact.protected_count === sim.protected_order_ids?.length &&
      dispatchGroupMatches(impact.alternative_only, sim.covered_by_candidate_only) &&
      dispatchGroupMatches(impact.fefo_only, sim.covered_by_same_input_fefo_only);
    els.dispatchImpact.hidden = !available;
    renderDispatchConstraint(entry, available);
    if (!available) {
      renderDispatchTiming(null);
      for (const details of els.dispatchImpact.querySelectorAll("details[open]")) details.open = false;
      return false;
    }
    showCopy(els.dispatchProtected, impact.protected_count === 1
      ? "Simulation · Both plans protect {count} order" : "Simulation · Both plans protect {count} orders",
    { count: impact.protected_count });
    renderDispatchTiming(firstFefoCumulativeLead(impact.alternative_only, impact.fefo_only));
    renderDispatchGroup(els.dispatchAlternativeSummary, els.dispatchAlternativeList, impact.alternative_only);
    renderDispatchGroup(els.dispatchFefoSummary, els.dispatchFefoList, impact.fefo_only);
    return true;
  }

  function renderActiveScenario() {
    const entry = state.scenarios.find((s) => s.id === state.activeId);
    if (!entry) return;

    const sim = entry.simulation && typeof entry.simulation === "object" ? entry.simulation : {};
    const before = sim.before && typeof sim.before === "object" ? sim.before : {};
    const after = sim.after && typeof sim.after === "object" ? sim.after : {};
    const status = String(sim.status || "unknown");
    setProofAvailability(Boolean(proofFingerprint(entry)));

    const origin = scenarioOriginLabel(entry.origin);
    showCopyParts(els.originEyebrow, [["Intervention origin: "], [origin]]);
    showCopyParts(els.simTitle, scenarioCopy(entry));

    if (status === "recoverable") {
      setBadge(els.simStatusBadge, "Status: Recoverable", "ok");
      showCopy(els.simVerdict,
        "Simulation passes all checks: target basket can be recovered without harming protected orders or creating partial baskets.");
    } else if (status === "blocked") {
      setBadge(els.simStatusBadge, "Blocked. Prior plan kept", "warn");
      showCopy(els.simVerdict,
        "Simulation blocked: this intervention does not safely improve the target basket while preserving prior coverage. The prior plan remains in force.");
    } else {
      setBadge(els.simStatusBadge, "Status: {status}", "neutral", { status });
      showCopy(els.simVerdict, "Simulation returned status: {status}.", { status });
    }

    if (sim.proposal_kind === "confirmed_receipt") {
      showCopy(els.hypotheticalNote,
        "Hypothetical scenario condition: this receipt quantity and expiration date are simulated what-if inputs, not a stock balance or lot arrival observed in InterSystems SCO.");
      els.hypotheticalNote.classList.remove("hidden");
    } else {
      els.hypotheticalNote.classList.add("hidden");
    }

    showCopy(els.proposalKind, humanProposalKind(sim.proposal_kind));
    showCopy(els.simReason, formatVal(sim.reason));

    renderHypothesisCard(sim);

    const comparator = sim.same_input_fefo;
    showCopyParts(els.sameInputFefo, comparator ? [
      ["Same-input FEFO: {count} complete orders. Target complete: ", { count: formatVal(comparator.complete_orders) }],
      [formatBool(comparator.target_complete)],
      [". The additional stock, when present, is also available to FEFO."],
    ] : []);

    const supplyChange = sim.coverage_change_from_scenario;
    const planChange = sim.coverage_change_vs_same_input_fefo;
    const signed = (value) => (value > 0 ? "+" : "") + value;
    showCopyParts(els.coverageAttribution, Number.isInteger(supplyChange) ? [
      ["Change after the same scenario in FEFO: {count} orders. ", { count: signed(supplyChange) }],
      Number.isInteger(planChange)
        ? ["Proposed plan versus that FEFO result: {count} orders.", { count: signed(planChange) }]
        : ["The proposed plan is blocked. Original coverage is preserved."],
    ] : []);

    const planRisk = after.remaining_at_risk;
    const fefoRisk = comparator?.remaining_at_risk;
    const showRisk = status === "recoverable"
      && [planRisk, fefoRisk].every((value) => Number.isSafeInteger(value) && value >= 0);
    const riskDelta = showRisk ? planRisk - fefoRisk : 0;
    const higherRisk = riskDelta > 0;
    const tradeoff = [];
    if (showRisk) {
      const count = after.complete_orders;
      if (higherRisk && Number.isSafeInteger(count) && count > 0 && count === comparator.complete_orders) {
        tradeoff.push([count === 1 ? "Both plans complete {count} order. " : "Both plans complete {count} orders. ", {count}]);
      }
      tradeoff.push(describeRiskChange(riskDelta));
    }
    els.riskTradeoff.hidden = !showRisk;
    els.riskTradeoff.classList.toggle("notice-box", higherRisk);
    els.riskTradeoff.classList.toggle("notice-warn", higherRisk);
    showCopyParts(els.riskTradeoff, tradeoff);

    const alternateOrders = sim.covered_by_same_input_fefo_only || [];
    const hasDispatchImpact = renderDispatchImpact(entry, sim);
    showCopy(els.coverageTradeoff, !hasDispatchImpact && alternateOrders.length
      ? (alternateOrders.length === 1
        ? "{count} order is covered only by FEFO with the same scenario. Inspect the order IDs in the technical proof."
        : "{count} orders are covered only by FEFO with the same scenario. Inspect the order IDs in the technical proof.")
      : "", { count: alternateOrders.length });

    // Before vs After metrics
    els.baCompleteAfter.textContent = formatVal(after.complete_orders);
    showCopyParts(els.baCompleteSub, [
      ["Before: {value}", { value: formatVal(before.complete_orders) }],
      [formatSignedDelta(before.complete_orders, after.complete_orders)],
    ]);

    els.baRiskAfter.textContent = formatVal(after.remaining_at_risk);
    showCopyParts(els.baRiskSub, [
      ["Before: {value}", { value: formatVal(before.remaining_at_risk) }],
      [formatSignedDelta(before.remaining_at_risk, after.remaining_at_risk)],
    ]);

    showCopy(els.baTargetAfter, formatBool(after.target_complete));
    showCopyParts(els.baTargetSub, [["Before: "], [formatBool(before.target_complete)]]);

    if (after.target_complete === true) {
      setBadge(els.targetBadge, "Basket complete in simulation", "ok");
    } else {
      setBadge(els.targetBadge, "Basket still short in simulation", "warn");
    }

    for (const group of orderAudit) renderAuditGroup(group, sim);

    const violations = Array.isArray(sim.violations) ? sim.violations : [];
    if (violations.length) {
      setBadge(els.violationsBadge, "Violations: {count}", "err", { count: violations.length });
      showCopy(els.violationsBox, "Constraint violations detected: {violations}", {
        violations: violations.map(formatVal).join("; "),
      });
      els.violationsBox.classList.remove("hidden");
    } else {
      setBadge(els.violationsBadge, "Violations: {count}", "ok", { count: 0 });
      els.violationsBox.classList.add("hidden");
    }

    // Technical proof & audit hashes
    els.proofOrderId.textContent = formatVal(sim.order_id);
    els.proofSchemaMode.textContent =
      "v" + formatVal(sim.schema_version) + " / " + formatVal(sim.mode);
    els.proofOriginKey.textContent = formatVal(entry.origin);
    els.proofInterventionKey.textContent = formatVal(sim.proposal_kind);
    els.proofEvidenceRef.textContent = formatVal(sim.proposal?.evidence_ref);
    els.proofSnapshotSha.textContent = formatVal(sim.snapshot_sha256);
    els.proofSimSha.textContent = formatVal(sim.simulation_sha256);

    clearEl(els.proofExtraList);
    const extraKeys = Object.keys(sim).filter((k) => !KNOWN_SIM_KEYS.has(k));
    if (extraKeys.length) {
      els.proofExtraWrap.classList.remove("hidden");
      for (const key of extraKeys) {
        const box = document.createElement("div");
        box.className = "summary-item";
        const dt = document.createElement("dt");
        dt.textContent = key;
        const dd = document.createElement("dd");
        dd.className = "mono";
        dd.textContent = formatVal(sim[key]);
        box.appendChild(dt);
        box.appendChild(dd);
        els.proofExtraList.appendChild(box);
      }
    } else {
      els.proofExtraWrap.classList.add("hidden");
    }
  }

  function selectScenario(id) {
    if (id !== state.activeId) {
      closeOrderAudit();
      setProofOpen(false, false);
    }
    state.activeId = id;
    renderQueue();
    renderActiveScenario();
  }

  // AI suggestion for the full analysis (paid per opening): which simulated scenario to inspect first.
  // The server only lets the model pick one of the verified scenarios and cite its evidence; a fallback
  // shows nothing. The answer must also be one of the scenarios shown on this page.
  globalThis.RushProofRecoverySuggestion = async (signal) => {
    const context = state.inboundContext;
    const shown = state.scenarios;
    if (!context || typeof context.order_id !== "string" || !Array.isArray(shown) || !shown.length) return null;
    const response = await fetch("/api/step-suggestion", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ step: "recovery", order_id: context.order_id, mode: "live" }),
      signal,
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (state.inboundContext !== context || state.scenarios !== shown || data?.mode !== "live" ||
        data.step !== "recovery" || data.order_id !== context.order_id ||
        !Array.isArray(data.candidate_ids) || !data.candidate_ids.includes(data.action_id)) {
      return null;
    }
    const index = shown.findIndex(entry => entry.id === data.action_id);
    if (index < 0) return null;
    const entry = shown[index];
    return {
      id: entry.id,
      text: () => {
        const language = globalThis.HolidayRushLanguage;
        const title = scenarioCopy(entry)
          .map(([source, values]) => (language?.text ? language.text(source, values) : source)).join("");
        const sentence = "Inspect scenario {index} first ({title}).";
        const values = { index: index + 1, title };
        return (language?.text ? language.text(sentence, values) : sentence)
          .replace(/\{(index|title)\}/g, (_, key) => String(values[key]));
      },
      select: () => {
        if (state.scenarios.includes(entry)) selectScenario(entry.id);
      },
    };
  };

  function parseOrderIdParam() {
    const params = new URLSearchParams(window.location.search);
    const values = params.getAll("order_id");
    const sources = params.getAll("from");
    const origins = params.getAll("origin");
    if (values.length === 0 && sources.length === 0) {
      return { mode: "legacy", orderId: null };
    }
    if (values.length > 1) {
      throw new Error("Duplicate order_id query parameter. No example scenario shown.");
    }
    if (!values[0] || values[0].trim() !== values[0]
        || sources.length > 1 || (sources.length === 1 && sources[0] !== "receiving")
        || [...params.keys()].some((key) => key !== "order_id" && key !== "from" && key !== "origin")
        || origins.length > 1 || (origins.length === 1 && (origins[0] !== "monday" || sources.length !== 1))) {
      throw new Error("Invalid order link. Open the simulation from the supplier view.");
    }
    const fromGuide = sources.length === 1 || window.location.hash === "#guided-recovery";
    if (fromGuide && sources.length === 0) {
      // Keep existing guided links working after an in-page jump and browser reload.
      params.set("from", "receiving");
      try {
        window.history.replaceState(window.history.state, "", "?" + params + window.location.hash);
      } catch {
        // The return link still works when the browser refuses to rewrite the URL.
      }
    }
    return { mode: "inbound", orderId: values[0], fromGuide, origin: origins.length === 1 ? "monday" : null };
  }

  function configureNavigation(orderId, fromGuide, origin = null) {
    els.backTriageLink.hidden = false;
    let backLabel = "Back to Triage";
    if (orderId) {
      const encoded = encodeURIComponent(orderId);
      els.backSupplierLink.href = "/suppliers.html?order_id=" + encoded
        + (fromGuide ? "&from=receiving#suppliers-main" : "");
      showCopy(els.backSupplierLink, "Back to suppliers for this order");
      els.backSupplierLink.hidden = false;
      els.backTriageLink.href = "/?case=" + encoded + (fromGuide ? "#guided-receiving" : "");
      backLabel = fromGuide ? "Back to step 2 · Incoming stock" : "Back to this order";
      els.moduleBackOrder.href = els.backTriageLink.getAttribute("href");
      els.moduleReload.href = "/recovery.html?order_id=" + encoded
        + (fromGuide ? "&from=receiving" + (origin ? "&origin=" + origin : "") + "#guided-recovery" : "");
    } else {
      els.backSupplierLink.hidden = true;
      els.backTriageLink.href = "/";
    }
    showCopy(els.backTriageLink, backLabel);
    els.errorReturnLink.href = els.backTriageLink.getAttribute("href");
    showCopy(els.errorReturnLink, backLabel);
  }

  function showLoadError(message, detail, kind = "err") {
    clearShipmentLine();
    setSummaryState("failed");
    setProofAvailability(false);
    els.errorReturn.hidden = els.backTriageLink.hidden;
    setBanner(els.banner, message, kind);
    els.errorDetail.textContent = detail;
    els.errorDetails.hidden = false;
    // At large text sizes the new retry button can land behind the bottom navigation.
    if (document.activeElement === els.retryBtn && els.retryBtn.getBoundingClientRect) {
      window.requestAnimationFrame(() => {
        if (document.activeElement !== els.retryBtn || els.retryBtn.hidden) return;
        const footer = document.querySelector(".rp-tabbar")?.getBoundingClientRect().height || 0;
        const hidden = els.retryBtn.getBoundingClientRect().bottom + footer + 12 - window.innerHeight;
        if (hidden > 0) window.scrollBy({top: hidden, behavior: "instant"});
      });
    }
  }

  function showRecoveryRetry(visible) {
    const restoreFocus = document.activeElement === (visible ? els.reloadBtn : els.retryBtn);
    els.reloadBtn.hidden = visible;
    els.retryBtn.hidden = !visible;
    if (restoreFocus) {
      const next = visible ? els.retryBtn : document.getElementById("recovery-main");
      next?.focus?.({preventScroll: true});
    }
  }

  let pendingAnchorGuard = null;

  function createAnchorSuppressor() {
    if (pendingAnchorGuard) pendingAnchorGuard.restore();
    let active = false;
    let target = null;
    let prevValue = "";
    let prevPriority = "";
    let raf1 = null;
    let raf2 = null;

    const cancelRafs = () => {
      if (raf1 !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(raf1);
      }
      if (raf2 !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(raf2);
      }
      raf1 = null;
      raf2 = null;
    };

    const readAnchor = (el) => {
      const style = el?.style;
      if (!style) return null;
      if (typeof style.getPropertyValue === "function") {
        return {
          value: style.getPropertyValue("overflow-anchor"),
          priority: typeof style.getPropertyPriority === "function"
            ? style.getPropertyPriority("overflow-anchor")
            : "",
        };
      }
      if ("overflowAnchor" in style) {
        return { value: String(style.overflowAnchor || ""), priority: "" };
      }
      return null;
    };

    const writeAnchor = (el, value, priority) => {
      const style = el?.style;
      if (!style) return;
      if (typeof style.setProperty === "function") {
        if (value) style.setProperty("overflow-anchor", value, priority || "");
        else if (typeof style.removeProperty === "function") style.removeProperty("overflow-anchor");
        else style.setProperty("overflow-anchor", "");
      } else if ("overflowAnchor" in style) {
        style.overflowAnchor = value;
      }
    };

    const restore = () => {
      cancelRafs();
      if (pendingAnchorGuard === guard) pendingAnchorGuard = null;
      if (!active || !target) return;
      const cur = readAnchor(target);
      if (cur && cur.value === "none" && cur.priority === "") {
        writeAnchor(target, prevValue, prevPriority);
      }
      active = false;
      target = null;
      prevValue = "";
      prevPriority = "";
    };

    const suppress = () => {
      if (active) return;
      const root = document.scrollingElement || document.documentElement;
      const cur = readAnchor(root);
      if (!cur || cur.value === "none") return;
      target = root;
      prevValue = cur.value;
      prevPriority = cur.priority;
      writeAnchor(target, "none", "");
      active = true;
      pendingAnchorGuard = guard;
    };

    const scheduleRestore = (immediate) => {
      if (!active) return;
      if (immediate || typeof globalThis.requestAnimationFrame !== "function") {
        restore();
        return;
      }
      cancelRafs();
      raf1 = globalThis.requestAnimationFrame(() => {
        raf1 = null;
        raf2 = globalThis.requestAnimationFrame(() => {
          raf2 = null;
          restore();
        });
      });
    };

    const guard = { suppress, restore, scheduleRestore };
    return guard;
  }

  async function loadRecoveryQueue() {
    if (els.reloadBtn.getAttribute("aria-disabled") === "true") return;
    els.reloadBtn.hidden = !els.retryBtn.hidden;
    els.reloadBtn.setAttribute("aria-disabled", "true");
    els.retryBtn.setAttribute("aria-disabled", "true");
    els.invalidOrder.hidden = true;
    els.errorReturn.hidden = true;
    setProofAvailability(false);
    closeOrderAudit();
    els.errorDetails.hidden = true;
    els.errorDetails.open = false;
    els.errorDetail.textContent = "";
    els.moduleStatus.hidden = true;
    globalThis.EditableReceipt?.load?.(null);
    els.workspace.classList.add("hidden");
    state.scenarios = [];
    state.inboundContext = null;
    state.evidenceVerified = false;
    state.dispatchImpact = null;
    renderDispatchTiming(null);
    state.dispatchConstraint = null;
    state.dispatchReplenishment = null;
    state.dispatchExpiryBoundary = null;
    state.dispatchPartialReceipt = null;
    state.dualReceiptAvailable = false;
    if (els.dispatchImpact) els.dispatchImpact.hidden = true;
    els.inboundPanel.classList.add("hidden");
    renderQuantityComparison(null);

    let target;
    try {
      target = parseOrderIdParam();
    } catch (err) {
      state.activeId = null;
      els.backSupplierLink.hidden = true;
      els.backSupplierLink.removeAttribute("href");
      els.backTriageLink.hidden = true;
      els.backTriageLink.removeAttribute("href");
      showRecoveryRetry(false);
      els.reloadBtn.hidden = true;
      els.reloadBtn.removeAttribute("aria-disabled");
      els.retryBtn.removeAttribute("aria-disabled");
      showLoadError("Keep this basket on hold. This order link is invalid. Open the order from the queue.", err.message);
      els.invalidOrder.hidden = false;
      return;
    }

    configureNavigation(target.orderId, target.fromGuide, target.origin);

    const endpoint =
      target.mode === "inbound"
        ? "/api/inbound-recovery?order_id=" + encodeURIComponent(target.orderId)
        : "/api/recovery";

    setBanner(els.banner, "Keep the basket on hold while the simulation loads.", "info");

    const request = new AbortController();
    // A late queue can expand above the receiving panel after the deep link has focused it.
    // Preserve a visible control across this synchronous repaint, never reclaim focus or
    // follow an operator who has already scrolled elsewhere.
    let anchor = null;
    let anchorTop = 0;
    let loadFailed = false;
    let userScrolledUp = false;
    let tabbing = false;
    let reanchoredByTab = false;
    let touchAnchorY = null;
    let touchAnchorX = null;
    let touchId = null;
    let touchDir = 0;
    let returningByTouch = false;
    const TOUCH_STEP = 6;
    const anchorGuard = createAnchorSuppressor();
    const watchingIntent = window.location.hash === "#receiving-horizon"
      && typeof window.addEventListener === "function"
      && typeof document.addEventListener === "function";
    const upwardKeys = new Set(["Home", "PageUp", "ArrowUp"]);
    const downwardKeys = new Set(["End", "PageDown", "ArrowDown"]);
    const markUpwardIntent = () => {
      returningByTouch = false;
      anchorGuard.suppress();
      userScrolledUp = true;
      reanchoredByTab = false;
      tabbing = false;
    };
    const markDownwardIntent = (touch = false) => {
      returningByTouch = touch && userScrolledUp;
      anchorGuard.restore();
      userScrolledUp = false;
      tabbing = false;
    };
    const onIntentWheel = (ev) => {
      if (ev.ctrlKey) return;
      const dy = Number(ev.deltaY) || 0;
      const dx = Number(ev.deltaX) || 0;
      if (Math.abs(dy) < Math.abs(dx) || dy === 0) return;
      if (dy < 0) markUpwardIntent();
      else markDownwardIntent();
    };
    const resetTouch = () => {
      touchAnchorY = null;
      touchAnchorX = null;
      touchId = null;
      touchDir = 0;
    };
    const onIntentTouchStart = (ev) => {
      if (!ev.touches || ev.touches.length !== 1) {
        resetTouch();
        return;
      }
      const t = ev.touches[0];
      touchAnchorY = t.clientY;
      touchAnchorX = t.clientX;
      touchId = t.identifier ?? null;
      touchDir = 0;
    };
    const onIntentTouchMove = (ev) => {
      if (!ev.touches || ev.touches.length !== 1 || touchAnchorY === null || touchAnchorX === null) {
        resetTouch();
        return;
      }
      const t = ev.touches[0];
      if (touchId !== null && t.identifier !== undefined && t.identifier !== touchId) {
        resetTouch();
        return;
      }
      const dy = t.clientY - touchAnchorY;
      const dx = t.clientX - touchAnchorX;
      if (touchDir === 0) {
        if (Math.abs(dy) <= TOUCH_STEP && Math.abs(dx) <= TOUCH_STEP) return;
        if (Math.abs(dy) < Math.abs(dx)) {
          touchAnchorY = t.clientY;
          touchAnchorX = t.clientX;
          return;
        }
        if (dy > TOUCH_STEP) {
          touchDir = 1;
          touchAnchorY = t.clientY;
          touchAnchorX = t.clientX;
          markUpwardIntent();
        } else if (dy < -TOUCH_STEP) {
          touchDir = -1;
          touchAnchorY = t.clientY;
          touchAnchorX = t.clientX;
          markDownwardIntent(true);
        }
        return;
      }
      if (touchDir === 1) {
        if (dy >= 0) {
          touchAnchorY = t.clientY;
          touchAnchorX = t.clientX;
          return;
        }
        if (Math.abs(dy) > TOUCH_STEP && Math.abs(dy) >= Math.abs(dx)) {
          touchDir = -1;
          touchAnchorY = t.clientY;
          touchAnchorX = t.clientX;
          markDownwardIntent(true);
        }
        return;
      }
      if (dy <= 0) {
        touchAnchorY = t.clientY;
        touchAnchorX = t.clientX;
        return;
      }
      if (Math.abs(dy) > TOUCH_STEP && Math.abs(dy) >= Math.abs(dx)) {
        touchDir = 1;
        touchAnchorY = t.clientY;
        touchAnchorX = t.clientX;
        markUpwardIntent();
      }
    };
    const onIntentTouchEnd = (ev) => {
      if (!ev.touches || ev.touches.length !== 1) resetTouch();
    };
    const onIntentKeyDown = (ev) => {
      returningByTouch = false;
      if (ev.key === "Tab") {
        tabbing = true;
        return;
      }
      if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const tag = ev.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (upwardKeys.has(ev.key) || (ev.key === " " && ev.shiftKey)) {
        markUpwardIntent();
      } else if (downwardKeys.has(ev.key) || (ev.key === " " && !ev.shiftKey)) {
        markDownwardIntent();
      }
    };
    const onIntentFocusIn = (ev) => {
      if (tabbing && ev.target?.closest?.("#receiving-horizon[open]")) {
        anchorGuard.restore();
        userScrolledUp = false;
        reanchoredByTab = true;
      }
      tabbing = false;
    };
    if (watchingIntent) {
      window.addEventListener("wheel", onIntentWheel, { passive: true });
      window.addEventListener("touchstart", onIntentTouchStart, { passive: true });
      window.addEventListener("touchmove", onIntentTouchMove, { passive: true });
      window.addEventListener("touchend", onIntentTouchEnd, { passive: true });
      window.addEventListener("touchcancel", onIntentTouchEnd, { passive: true });
      document.addEventListener("keydown", onIntentKeyDown, true);
      document.addEventListener("focusin", onIntentFocusIn, true);
    }
    const stopWatchingIntent = () => {
      if (!watchingIntent) return;
      window.removeEventListener?.("wheel", onIntentWheel);
      window.removeEventListener?.("touchstart", onIntentTouchStart);
      window.removeEventListener?.("touchmove", onIntentTouchMove);
      window.removeEventListener?.("touchend", onIntentTouchEnd);
      window.removeEventListener?.("touchcancel", onIntentTouchEnd);
      document.removeEventListener?.("keydown", onIntentKeyDown, true);
      document.removeEventListener?.("focusin", onIntentFocusIn, true);
    };
    const timeout = setTimeout(() => request.abort(), 10000);
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal: request.signal });
      const raw = await response.text();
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
        if (target.mode === "inbound" && response.status === 404) {
          state.activeId = null;
          showRecoveryRetry(false);
          els.reloadBtn.hidden = true;
          showLoadError("Keep this basket on hold. No receipt simulation is available for this order. Return to this order for the shortage details.",
            `HTTP 404 · ${endpoint} · ${detail}`, "warn");
          return;
        }
        throw new Error("HTTP " + response.status + ": " + detail);
      }

      if (!payload || typeof payload !== "object" || !Array.isArray(payload.scenarios)) {
        throw new Error("Response from " + endpoint + " is missing a scenarios array.");
      }

      if (target.mode === "inbound") {
        if (payload.order_id !== target.orderId) {
          throw new Error(
            "Envelope order_id mismatch (expected " +
              target.orderId +
              ", received " +
              formatVal(payload.order_id) +
              ")."
          );
        }
        if (
          !payload.native_lead ||
          typeof payload.native_lead !== "object" ||
          payload.native_lead.shelf_life_verified !== false
        ) {
          throw new Error("Inbound envelope is missing native_lead or violates shelf_life_verified=false.");
        }
        if (![payload.evidence_sha256, payload.snapshot_sha256].every(
          value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
        )) {
          throw new Error("The purchase evidence or snapshot fingerprint is missing.");
        }
        const badScenario = payload.scenarios.some(
          (entry) =>
            !entry ||
            !entry.simulation ||
            typeof entry.simulation !== "object" ||
            entry.simulation.order_id !== target.orderId ||
            entry.simulation.snapshot_sha256 !== payload.snapshot_sha256
        );
        if (badScenario) {
          throw new Error("A simulation refers to a different order or snapshot.");
        }
        // An intact simulation from another scenario or test must not fill this slot. Without the helper
        // the binding cannot be shown, so the load fails closed.
        const binds = globalThis.RecoveryQuantity?.bindsScenarios;
        if (typeof binds !== "function" || !binds(payload, payload.scenarios)) {
          throw new Error("A simulation does not match the receipt its scenario allows.");
        }
        const context = {
          order_id: payload.order_id,
          sku: payload.sku,
          ship_by: payload.ship_by,
          expiry_cutoff_exclusive: payload.expiry_cutoff_exclusive,
          native_lead: payload.native_lead,
          as_of: payload.as_of,
          snapshot_sha256: payload.snapshot_sha256,
          deficit_units: payload.deficit_units,
          evidence_sha256: payload.evidence_sha256,
        };
        // Once per load and before any part of the context reaches the page: detail, editing, download, return.
        // The reload and retry buttons stay aria-disabled until finally, so a second load cannot start meanwhile.
        // Web Crypto cannot be cancelled. A stalled digest must not hold the retry lock indefinitely.
        const aborted = new Promise(resolve => {
          if (request.signal.aborted) resolve(false);
          else request.signal.addEventListener("abort", () => resolve(false), {once: true});
        });
        // The purchase facts and every simulation body (FEFO, counts, lot expiry) are checked together
        // against their own fingerprints before any state is set.
        const {evidence_sha256: evidenceHex, ...facts} = context;
        const checks = [digestMatches(facts, evidenceHex), ...payload.scenarios.map(entry => {
          const {simulation_sha256: simulationHex, ...body} = entry.simulation;
          return digestMatches(body, simulationHex);
        })];
        const verdicts = await Promise.race([Promise.all(checks), aborted]);
        if (request.signal.aborted) throw new Error("Request timed out after 10 seconds.");
        if (verdicts[0] === false) {
          throw new Error("The purchase evidence does not match its fingerprint.");
        }
        if (verdicts.includes(false)) {
          throw new Error("A simulation does not match its fingerprint.");
        }
        state.dispatchImpact = payload.dispatch_impact ?? null;
        state.dispatchConstraint = payload.dispatch_constraint ?? null;
        state.dispatchReplenishment = payload.dispatch_replenishment ?? null;
        state.dispatchExpiryBoundary = payload.dispatch_expiry_boundary ?? null;
        state.dispatchPartialReceipt = payload.dispatch_partial_receipt ?? null;
        state.dualReceiptAvailable = payload.dual_receipt_available === true;
        state.inboundContext = context;
        state.evidenceVerified = verdicts.every(verdict => verdict === true);
      }

      const active = document.activeElement;
      if (!userScrolledUp && (window.scrollY > 0 || reanchoredByTab)
          && window.location.hash === "#receiving-horizon"
          && active?.closest?.("#receiving-horizon[open]")) {
        const rect = active.getBoundingClientRect();
        const topbar = document.querySelector?.(".topbar");
        const topbarRect = topbar?.getBoundingClientRect?.();
        const topbarPos = topbar ? globalThis.getComputedStyle?.(topbar)?.position : null;
        const topLimit = topbarRect && topbarRect.height > 0 && topbarRect.top <= 1 && topbarRect.bottom > 0
          && (!topbarPos || topbarPos === "sticky" || topbarPos === "fixed")
          ? topbarRect.bottom
          : 0;
        const tabbar = document.querySelector?.(".rp-tabbar");
        const tabbarRect = tabbar?.getBoundingClientRect?.();
        const tabbarPos = tabbar ? globalThis.getComputedStyle?.(tabbar)?.position : null;
        const bottomLimit = tabbarRect && tabbarRect.height > 0 && tabbarRect.top < window.innerHeight
          && tabbarRect.bottom >= window.innerHeight - 1
          && (!tabbarPos || tabbarPos === "fixed" || tabbarPos === "sticky")
          ? tabbarRect.top
          : window.innerHeight;
        if (bottomLimit > topLimit && rect.height > 0 && rect.bottom > topLimit && rect.top < bottomLimit) {
          const minTop = topLimit > 0 && topLimit + 8 < bottomLimit ? topLimit + 8 : topLimit;
          anchor = active;
          // On a touch return the user positioned the content, not the focused title.
          // Keep that offset through the repaint. Keyboard navigation still clears the bar.
          anchorTop = returningByTouch && active.id === "receiving-horizon-toggle"
            ? rect.top : Math.max(rect.top, minTop);
        }
      }
      const alternative = state.inboundContext ? globalThis.RecoveryQuantity?.verifiedAlternative?.(payload) : null;
      state.scenarios = state.inboundContext && !alternative
        ? payload.scenarios.filter(entry => entry.id !== "coverage_repair")
        : payload.scenarios;
      if (!state.scenarios.length) {
        showRecoveryRetry(false);
        els.workspace.classList.add("hidden");
        showLoadError("Keep the basket on hold. There are no simulations to show. Return to triage for the order decision.",
          `${endpoint} · 0 scenarios`, "warn");
        return;
      }

      renderInboundContext();
      if (state.inboundContext && payload.editable_receipt_available === true) {
        if (typeof globalThis.EditableReceipt?.load === "function") {
          if (target.origin) globalThis.EditableReceipt.load(payload, {origin: target.origin});
          else globalThis.EditableReceipt.load(payload);
        } else {
          els.moduleStatus.hidden = false;
        }
      }
      els.workspace.classList.remove("hidden");
      if (state.inboundContext) {
        try {
          const comparison = globalThis.RecoveryQuantity?.compare?.(payload);
          renderQuantityComparison(comparison, alternative);
          renderShipmentLine(payload, els.quantityComparison?.hidden ? null : comparison);
        } catch {
          renderQuantityComparison(null);
        }
      }
      if (els.quantityComparison?.hidden) setSummaryState("none");
      const keepActive = state.scenarios.some((s) => s.id === state.activeId);
      state.activeId = keepActive ? state.activeId : state.scenarios[0].id;
      renderQueue();
      renderActiveScenario();
      showRecoveryRetry(false);
      setBanner(
        els.banner,
        target.mode === "inbound"
          ? (state.scenarios.length === 1
            ? "Ready. {count} read-only simulation for this order."
            : "Ready. {count} read-only simulations for this order.")
          : (state.scenarios.length === 1
            ? "Ready. {count} recovery scenario loaded (read-only simulation)."
            : "Ready. {count} recovery scenarios loaded (read-only simulation)."),
        "ok", { count: state.scenarios.length }
      );
      if (target.mode === "inbound" && ["#recovery-main", "#guided-recovery"].includes(window.location.hash)
          && document.activeElement === document.body) {
        document.getElementById("recovery-main")?.focus?.({preventScroll: true});
      }
    } catch (err) {
      loadFailed = true;
      els.moduleStatus.hidden = true;
      state.inboundContext = null;
      state.evidenceVerified = false;
      state.dispatchImpact = null;
      renderDispatchTiming(null);
      state.dispatchConstraint = null;
      state.dispatchReplenishment = null;
      state.dispatchExpiryBoundary = null;
      state.dispatchPartialReceipt = null;
      state.dualReceiptAvailable = false;
      state.scenarios = [];
      state.activeId = null;
      els.inboundPanel.classList.add("hidden");
      els.workspace.classList.add("hidden");
      renderQuantityComparison(null);
      const timedOut = request.signal.aborted;
      const detail = timedOut ? "Request timed out after 10 seconds." : err.message;
      showRecoveryRetry(true);
      showLoadError(timedOut
        ? "Keep the basket on hold. The simulation took too long. Retry the same order."
        : "Keep the basket on hold. The simulation did not load. Reload the simulation or return to triage.",
      `${endpoint} · ${detail}`);
    } finally {
      clearTimeout(timeout);
      stopWatchingIntent();
      anchorGuard.scheduleRestore(loadFailed);
      if (anchor && anchor === document.activeElement && anchor.isConnected) {
        const offset = anchor.getBoundingClientRect().top - anchorTop;
        if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: "instant" });
      }
      els.reloadBtn.removeAttribute("aria-disabled");
      els.retryBtn.removeAttribute("aria-disabled");
    }
  }

  function inspectQuantityScenario(scenarioId) {
    if (els.quantityComparison.hidden || !state.scenarios.some(entry => entry.id === scenarioId)) return;
    selectScenario(scenarioId);
    els.simTitle.tabIndex = -1;
    els.simTitle.focus();
  }

  for (const [card, scenarioId] of [[els.quantityMinimum, "minimum_receipt"], [els.quantityFull, "full_quantity"]]) {
    card?.querySelector('[data-quantity="inspect"]')?.addEventListener("click", () => inspectQuantityScenario(scenarioId));
  }
  els.inspectCoverageRepair?.addEventListener("click", () => inspectQuantityScenario("coverage_repair"));

  for (const group of orderAudit) {
    group.details.addEventListener("toggle", () => {
      const active = state.scenarios.find((entry) => entry.id === state.activeId);
      renderAuditGroup(group, active?.simulation);
    });
    group.details.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
          || event.shiftKey || event.key !== "Escape" || !group.details.open) return;
      event.preventDefault();
      group.details.open = false;
      clearEl(group.list);
      group.details.querySelector("summary").focus();
    });
  }

  els.proofShortcut?.addEventListener("click", () => {
    if (els.proofShortcut.hidden) return;
    setProofOpen(true, false);
    els.proofHeading.focus();
  });

  els.toggleProofBtn.addEventListener("click", () => {
    if (!els.toggleProofBtn.hidden) setProofOpen(!state.proofOpen, true);
  });

  function downloadScenarioProof(scenario) {
    const fingerprint = proofFingerprint(scenario);
    if (!fingerprint) return;

    const exportPayload = state.inboundContext
      ? { ...state.inboundContext, scenario }
      : scenario;

    const blob = new Blob([JSON.stringify(exportPayload, null, 2) + "\n"], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const download = document.createElement("a");
    download.href = url;
    download.download = "holiday-rush-rehearsal-" + fingerprint.slice(0, 12) + ".json";
    document.body.appendChild(download);
    download.click();
    download.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  els.downloadCoverageRepair?.addEventListener("click", () => {
    if (els.quantityAlternative.hidden || els.downloadCoverageRepair.disabled) return;
    const scenario = state.scenarios.find((entry) => entry.id === "coverage_repair");
    downloadScenarioProof(scenario);
  });

  els.downloadBtn.addEventListener("click", () => {
    if (els.downloadBtn.disabled) return;
    const scenario = state.scenarios.find((entry) => entry.id === state.activeId);
    downloadScenarioProof(scenario);
  });

  els.reloadBtn.addEventListener("click", loadRecoveryQueue);
  els.retryBtn.addEventListener("click", loadRecoveryQueue);
  document.addEventListener?.("holidayrush:languagechange", () => {
    if (state.inboundContext) renderInboundDateFields(state.inboundContext);
    if (state.dispatchTimingLead) renderDispatchTiming(state.dispatchTimingLead);
  });

  loadRecoveryQueue();
})();
