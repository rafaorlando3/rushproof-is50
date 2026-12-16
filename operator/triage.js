(function () {
  "use strict";

  function showCopy(element, source, values = {}) {
    if (globalThis.HolidayRushLanguage) {
      globalThis.HolidayRushLanguage.message(element, source, values);
    } else {
      element.textContent = source.replace(/\{([A-Za-z]+)\}/g, (token, key) =>
        Object.hasOwn(values, key) ? String(values[key]) : token);
    }
  }

  const state = {
    scenarios: [],
    snapshot: null,
    activeScenario: null,
    detailsOpen: false,
    selectedEvidenceId: null,
    evidenceChosen: false,
    deterministicResult: null,
    deterministicError: null,
    liveResult: null,
    lotResult: null,
    lotError: null,
    lotChange: null,
    requestSeq: 0,
  };
  let liveRequest = null;

  const els = {
    headerControls: document.querySelector(".triage-header-controls"),
    refreshBtn: document.getElementById("btn-refresh-scenarios"),
    globalBanner: document.getElementById("global-banner"),
    globalBannerMessage: document.getElementById("global-banner-message"),
    caseStartupActions: document.getElementById("case-startup-actions"),
    fallbackGuide: document.getElementById("triage-fallback-guide"),
    caseLoadError: document.getElementById("case-load-error"),
    caseLoadErrorDetail: document.getElementById("case-load-error-detail"),
    switcherSection: document.getElementById("scenario-switcher-section"),
    scenarioCountBadge: document.getElementById("scenario-count-badge"),
    scenarioButtons: document.getElementById("scenario-buttons"),
    decisionSection: document.getElementById("decision-section"),
    reviewerExample: document.getElementById("reviewer-example"),
    reviewerExampleLink: document.getElementById("reviewer-example-link"),
    shipStatusBadge: document.getElementById("ship-status-badge"),
    shipAnswer: document.getElementById("ship-answer"),
    plainCause: document.getElementById("plain-cause"),
    plainNextAction: document.getElementById("plain-next-action"),
    supplierLink: document.getElementById("supplier-case-link"),
    guidedDecisionStep: document.getElementById("guided-decision-step"),
    showWhyBtn: document.getElementById("btn-show-why"),
    openLotCheckBtn: document.getElementById("btn-open-lot-check"),
    downloadEvidenceBtn: document.getElementById("btn-download-evidence"),
    ruleSummaryText: document.getElementById("rule-summary-text"),
    detailsPanel: document.getElementById("details-panel"),
    ruleModeBadge: document.getElementById("rule-mode-badge"),
    contingencyBanner: document.getElementById("contingency-banner"),
    evidenceCountBadge: document.getElementById("evidence-count-badge"),
    evidenceList: document.getElementById("evidence-list"),
    inspectorTitle: document.getElementById("inspector-title"),
    inspectorDetail: document.getElementById("inspector-detail"),
    inspectorRefs: document.getElementById("inspector-refs"),
    lotStatusBadge: document.getElementById("lot-status-badge"),
    lotForm: document.getElementById("lot-query-form"),
    lotSku: document.getElementById("lot-sku"),
    lotWarehouse: document.getElementById("lot-warehouse"),
    lotAsOf: document.getElementById("lot-as-of"),
    checkLotBtn: document.getElementById("btn-check-lot"),
    lotErrorBanner: document.getElementById("lot-error-banner"),
    lotErrorDetails: document.getElementById("lot-error-details"),
    lotErrorDetail: document.getElementById("lot-error-detail"),
    lotFreshnessBanner: document.getElementById("lot-freshness-banner"),
    lotResStatus: document.getElementById("lot-res-status"),
    lotResId: document.getElementById("lot-res-id"),
    lotResExpires: document.getElementById("lot-res-expires"),
    lotResCutoff: document.getElementById("lot-res-cutoff"),
    lotResQty: document.getElementById("lot-res-qty"),
    lotResPickPlan: document.getElementById("lot-res-pick-plan"),
    lotResScope: document.getElementById("lot-res-scope"),
    runLiveAiBtn: document.getElementById("btn-run-live-ai"),
    detLatency: document.getElementById("det-latency"),
    detActionLabel: document.getElementById("det-action-label"),
    detActionMeta: document.getElementById("det-action-meta"),
    detEvidenceChips: document.getElementById("det-evidence-chips"),
    liveModeBadge: document.getElementById("live-mode-badge"),
    liveActionLabel: document.getElementById("live-action-label"),
    liveActionMeta: document.getElementById("live-action-meta"),
    liveEvidenceChips: document.getElementById("live-evidence-chips"),
    comparisonVerdict: document.getElementById("comparison-verdict"),
    candidatesCount: document.getElementById("candidates-count"),
    candidatesBody: document.getElementById("candidates-body"),
  };

  // A failed retry does not erase a previously verified change in stock.
  function currentPlanAction(candidate) {
    if (state.lotChange) return "rebuild_pick_plan";
    return candidate ? "follow_snapshot" : "manual_review";
  }

  function currentLotCheckStatus() {
    if (state.lotResult) return "received";
    if (state.lotError) return "failed";
    return "pending";
  }

  els.downloadEvidenceBtn.addEventListener("click", () => {
    if (!state.activeScenario || !state.deterministicResult) return;
    const scenario = state.activeScenario;
    const lotStatus = currentLotCheckStatus();
    const receipt = {
      schema_version: 1,
      scenario: scenario.id,
      provenance: {
        order_id: scenario.certificate?.order_id ?? null,
        scenario_sha256: scenario.sha256 ?? null,
        snapshot: state.snapshot,
      },
      decision: state.deterministicResult,
      operator_guidance: {
        release_allowed: false,
        decision_scope: "saved_snapshot",
        plan_action: currentPlanAction(findCandidate(scenario, state.deterministicResult.action_id)),
        lot_check: lotStatus,
      },
      evidence: scenario.evidence,
      certificate: scenario.certificate,
      sco_lot_query: scenario.lot_query ?? null,
      sco_lot_check_status: lotStatus,
      sco_lot_check: state.lotResult,
    };
    if (state.lotChange) {
      receipt.sco_lot_snapshot_comparison = {
        ...state.lotChange,
        observation: state.lotChange.observed_lot_check === state.lotResult ? "current" : "last_verified",
      };
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], {
      type: "application/json",
    }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "holiday-rush-" + state.activeScenario.id + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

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
    showCopy(el === els.globalBanner ? els.globalBannerMessage : el, text, values);
    el.className = "banner banner-" + kind;
  }

  function formatValue(val) {
    if (val === null || val === undefined || val === "") return "None";
    return String(val);
  }

  function translate(source) {
    return globalThis.HolidayRushLanguage?.text(source) ?? source;
  }

  function formatLatency(ms) {
    if (typeof ms !== "number" || Number.isNaN(ms)) return "n/a";
    return ms.toFixed(0) + " ms";
  }

  async function fetchJson(url, options) {
    const response = await fetch(url, Object.assign({ cache: "no-store" }, options || {}));
    const rawText = await response.text();
    let data = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch (_err) {
        data = null;
      }
    }
    if (!response.ok) {
      const detail =
        data && typeof data === "object" && (data.detail || data.error || data.message || data.status)
          ? String(data.detail || data.error || data.message || data.status)
          : response.statusText || "Request failed";
      const err = new Error("HTTP " + response.status + ": " + detail);
      err.status = response.status;
      throw err;
    }
    if (data === null || typeof data !== "object") {
      throw new Error("Server returned a non-JSON response.");
    }
    return data;
  }

  function findCandidate(scenario, actionId) {
    if (!scenario || !Array.isArray(scenario.candidates)) return null;
    return scenario.candidates.find((c) => c && c.id === actionId) || null;
  }

  function findEvidence(scenario, evidenceId) {
    if (!scenario || !Array.isArray(scenario.evidence)) return null;
    return scenario.evidence.find((e) => e && e.id === evidenceId) || null;
  }

  function buildPlainCause(scenario) {
    if (!scenario) return "No case selected.";
    if (typeof scenario.plain_reason === "string" && scenario.plain_reason) return scenario.plain_reason;
    const title = String(scenario.title || "").trim();
    const desc = String(scenario.description || "").trim();
    const shipDate = scenario.lot_query && scenario.lot_query.as_of ? String(scenario.lot_query.as_of) : "";

    const hasValidity = findEvidence(scenario, "validity");
    const hasAllocation = findEvidence(scenario, "allocation");
    const hasWitness = findEvidence(scenario, "lot_witness");

    if (title.toLowerCase().includes("structural")) {
      return (
        "Not enough fresh stock is on hand to build this basket" +
        (shipDate ? " for " + shipDate : "") +
        ". Lots expiring within 3 weeks of the ship date cannot be used."
      );
    }
    if (title.toLowerCase().includes("allocation")) {
      return (
        "Earlier committed baskets already claimed the eligible stock" +
        (shipDate ? " for " + shipDate : "") +
        "." +
        (hasWitness ? " Another ingredient still has a good lot, but the full basket cannot ship incomplete." : "")
      );
    }
    if (desc) return desc;
    if (hasValidity) return formatValue(hasValidity.label) + ".";
    if (hasAllocation) return formatValue(hasAllocation.label) + ".";
    return "This basket is missing eligible stock for at least one required ingredient.";
  }

  function setDetailsOpen(open, preserveButtonFocus) {
    state.detailsOpen = Boolean(open);
    els.detailsPanel.classList.toggle("hidden", !state.detailsOpen);
    els.showWhyBtn.setAttribute("aria-expanded", state.detailsOpen ? "true" : "false");
    if (state.detailsOpen) globalThis.RushProofEvidenceTabs?.open("evidence");
    showCopy(els.showWhyBtn, state.detailsOpen ? "Hide why" : "Show why");
    if (preserveButtonFocus) {
      els.showWhyBtn.focus();
    }
  }

  function renderScenarioSwitcher() {
    clearEl(els.scenarioButtons);
    const list = state.scenarios;
    setBadge(
      els.scenarioCountBadge,
      list.length === 1 ? "{count} case" : "{count} cases",
      "neutral",
      {count: list.length}
    );

    if (!list.length) {
      els.switcherSection.classList.add("hidden");
      return;
    }

    els.switcherSection.classList.remove("hidden");

    list.forEach((sc, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "scenario-card-btn";
      btn.dataset.scenarioId = sc.id;

      const head = document.createElement("div");
      head.className = "scenario-card-head";

      const title = document.createElement("span");
      title.className = "scenario-card-title";
      const titleCopy = document.createElement("span");
      showCopy(titleCopy, formatValue(sc.title || sc.id));
      title.append(String(idx + 1) + ". ", titleCopy);

      const status = document.createElement("span");
      status.className = "badge";

      head.appendChild(title);
      head.appendChild(status);

      const desc = document.createElement("span");
      desc.className = "scenario-card-desc";
      showCopy(desc, buildPlainCause(sc));

      btn.appendChild(head);
      btn.appendChild(desc);

      btn.addEventListener("click", () => {
        if (!state.activeScenario || state.activeScenario.id !== sc.id) {
          const url = new URL(window.location.href);
          url.searchParams.set("case", sc.id);
          window.history.replaceState(null, "", url);
          routeSearch = window.location.search;
          if (els.reviewerExample) els.reviewerExample.hidden = true;
          activateScenario(sc);
        }
      });

      els.scenarioButtons.appendChild(btn);
    });
  }

  function updateScenarioSelection() {
    for (const btn of els.scenarioButtons.children) {
      const active = btn.dataset.scenarioId === state.activeScenario.id;
      btn.setAttribute("aria-pressed", String(active));
      setBadge(btn.querySelector(".badge"), active ? "Viewing now" : "Compare", active ? "ok" : "neutral");
    }
  }

  const lotChangeAction = "Keep this basket on hold. Rebuild the pick plan from current SCO stock.";
  const lotFacts = ["status", "lot_id", "expires_on", "quantity"];

  function civilDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
  }

  // SCO's native stock check always excludes the exact 21-day boundary.
  function validLiveLot(lot, query) {
    if (!lot || ["sku", "warehouse", "as_of"].some((key) =>
      typeof lot[key] !== "string" || !lot[key].trim() || lot[key] !== query.get(key))) return false;
    const day = civilDate(lot.as_of);
    if (!day || lot.ship_by !== lot.as_of || !civilDate(lot.cutoff_exclusive)) return false;
    day.setUTCDate(day.getUTCDate() + 21);
    if (day.toISOString().slice(0, 10) !== lot.cutoff_exclusive) return false;
    if (lot.status === "no_eligible_lot") {
      return lot.lot_id === null && lot.expires_on === null && lot.quantity === null;
    }
    return lot.status === "eligible" && typeof lot.lot_id === "string" && Boolean(lot.lot_id.trim())
      && Boolean(civilDate(lot.expires_on)) && lot.expires_on > lot.cutoff_exclusive
      && Number.isSafeInteger(lot.quantity) && lot.quantity > 0;
  }

  function compareLotEvidence(expected, actual, query) {
    if (!validLiveLot(actual, query) || (expected != null && !validLiveLot(expected, query))) {
      throw new Error("SCO lot evidence could not be verified against this case.");
    }
    if (expected == null) return;
    const changedFields = lotFacts.filter((field) => actual[field] !== expected[field]);
    state.lotChange = changedFields.length ? {
      status: "changed",
      changed_fields: changedFields,
      frozen_lot_check: expected,
      observed_lot_check: actual,
    } : null;
  }

  function renderLotComparison() {
    let message = "";
    if (state.lotChange) {
      message = state.lotResult
        ? "SCO lot evidence changed. Keep this basket on hold. Rebuild the pick plan from current SCO stock."
        : "The last verified SCO check showed a change. Keep this basket on hold and rebuild the pick plan from current stock.";
    }
    showCopy(els.lotFreshnessBanner, message);
    els.lotFreshnessBanner.hidden = !state.lotChange;
  }

  // IS50-LOTE-1955. Both lot actions name the ingredient that the SCO lot read actually queries: the case's
  // lot_query SKU, and only when the form holds that same SKU. Never the group or the first component. Without it
  // the generic labels stay. Visible text is the accessible name, and showCopy keeps it across language changes.
  const LOT_SKU = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
  function lotQuerySku(query) {
    const sku = typeof query?.sku === "string" ? query.sku.trim() : "";
    return LOT_SKU.test(sku) && els.lotSku?.value.trim() === sku ? sku : "";
  }

  function renderLotActionLabels(query) {
    const sku = lotQuerySku(query);
    if (sku) {
      showCopy(els.openLotCheckBtn, "Open lot check for {sku}", {sku});
      if (els.checkLotBtn) showCopy(els.checkLotBtn, "Recheck {sku} in SCO", {sku});
    } else {
      showCopy(els.openLotCheckBtn, "Open lot check");
      if (els.checkLotBtn) showCopy(els.checkLotBtn, "Recheck lot in SCO");
    }
  }

  function renderCaseStatus() {
    const scenario = state.activeScenario;
    const query = scenario?.lot_query;
    renderLotActionLabels(query);
    els.openLotCheckBtn.hidden = !(state.lotError && query?.sku && query?.warehouse && query?.as_of);
    els.guidedDecisionStep.hidden = els.supplierLink.hidden;
    // Guided view keeps one basket on screen; other cases stay reachable from Orders and search.
    document.body.classList.toggle("rp-guided", !els.guidedDecisionStep.hidden);
    const supplyReady = Boolean(
      !els.supplierLink.hidden
      && scenario?.certificate?.order_id === scenario?.id
      && scenario?.frozen_lot_check
      && state.deterministicResult?.mode === "deterministic"
      && findCandidate(scenario, state.deterministicResult.action_id)
      && !state.deterministicError
      && state.lotResult
      && !state.lotError
      && !state.lotChange
    );
    // One primary action at a time. While the SCO lot read failed, retrying it leads; the shipment
    // view stays available as a lookup and the basket remains on hold.
    const lotRetry = !els.openLotCheckBtn.hidden;
    const primary = lotRetry ? els.openLotCheckBtn : supplyReady ? els.supplierLink : els.showWhyBtn;
    for (const control of [els.openLotCheckBtn, els.supplierLink, els.showWhyBtn]) {
      control.classList.toggle("btn-primary", control === primary);
      control.classList.toggle("btn-secondary", control !== primary);
    }
    if (!els.supplierLink.hidden && !els.guidedDecisionStep.hidden) {
      showCopy(els.supplierLink, lotRetry ? "View incoming stock" : "Next: incoming stock");
    }
    if (lotRetry) {
      els.supplierLink.setAttribute("data-i18n-title", "Check incoming stock");
      els.supplierLink.setAttribute("title", "Check incoming stock");
      if (typeof globalThis.HolidayRushLanguage?.apply === "function") globalThis.HolidayRushLanguage.apply(els.supplierLink);
    } else if (els.supplierLink.getAttribute("data-i18n-title") !== null) {
      els.supplierLink.removeAttribute("data-i18n-title");
      els.supplierLink.removeAttribute("title");
    }
    if (state.deterministicError) {
      setBanner(els.globalBanner, "Decision unavailable. Reload cases before making a dispatch decision.", "err");
      return;
    }
    if (!state.deterministicResult) {
      setBanner(els.globalBanner, "Keep this basket on hold. Checking this order…", "info");
      return;
    }
    if (state.lotChange) {
      setBanner(els.globalBanner, state.lotError
        ? "The latest SCO recheck failed. The last verified evidence showed a change. Keep this basket on hold. Rebuild the pick plan from current SCO stock."
        : "SCO lot evidence changed. Keep this basket on hold. Rebuild the pick plan from current SCO stock.", "warn");
      return;
    }
    if (state.lotError) {
      setBanner(els.globalBanner, "Lot check failed.", "warn");
      return;
    }
    if (!state.lotResult) {
      setBanner(els.globalBanner, "Keep this basket on hold. Checking lot eligibility in SCO…", "info");
      return;
    }
    setBanner(els.globalBanner, supplyReady
      ? "Decision ready. You can check inbound supply for this case."
      : "Decision ready. Open Show why for the evidence.", "ok");
  }

  // Short, localized due date for the order line ("Dec 22"); the ISO value stays if parsing fails.
  function shortDate(iso) {
    const match = typeof iso === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!match) return iso;
    try {
      const language = globalThis.HolidayRushLanguage?.getLanguage?.() || "en";
      const style = language.startsWith("zh") ? {month: "numeric", day: "numeric"} : {month: "short", day: "numeric"};
      return new Intl.DateTimeFormat(language, {...style, timeZone: "UTC"})
        .format(new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])));
    } catch {
      return iso;
    }
  }

  function renderPrimaryDecisionCard(detResult, errorMsg) {
    const scenario = state.activeScenario;
    if (!scenario) return;

    const cause = buildPlainCause(scenario);
    showCopy(els.plainCause, cause);

    if (errorMsg) {
      setBadge(els.shipStatusBadge, "Check failed", "err");
      showCopy(els.shipAnswer, "Keep this basket on hold. The check could not verify dispatch.");
      showCopy(els.plainNextAction, "Retry loading the rule check before making a dispatch decision.");
      showCopy(els.ruleSummaryText, "Rule check error: {detail}", {detail: errorMsg});
      return;
    }

    if (!detResult) {
      setBadge(els.shipStatusBadge, "Checking", "neutral");
      showCopy(els.shipAnswer, "Keep this basket on hold while checks run.");
      showCopy(els.plainNextAction, "Waiting for verified next step...");
      showCopy(els.ruleSummaryText, "Rule check: running...");
      return;
    }

    const cand = findCandidate(scenario, detResult.action_id);
    const planAction = currentPlanAction(cand);
    setBadge(els.shipStatusBadge, "Do not ship", "warn");
    showCopy(els.shipAnswer, "No. Keep this basket on hold.");
    if (planAction === "rebuild_pick_plan") {
      showCopy(els.plainCause, cause);
      showCopy(els.plainNextAction, lotChangeAction);
      showCopy(els.ruleSummaryText, "The fixed rule used the saved stock snapshot.");
      return;
    }
    showCopy(els.plainNextAction, planAction === "follow_snapshot"
      ? formatValue(cand.label)
      : "Review the blocked basket manually (unrecognized rule action).");

    const evCount = Array.isArray(detResult.evidence_ids) ? detResult.evidence_ids.length : 0;
    showCopy(els.ruleSummaryText,
      evCount === 1 ? "Verified by fixed rule using {count} evidence record." : "Verified by fixed rule using {count} evidence records.",
      {count: evCount});
  }

  function renderEvidenceChips(container, scenario, evidenceIds) {
    clearEl(container);
    const ids = Array.isArray(evidenceIds) ? evidenceIds : [];
    if (!ids.length) {
      const span = document.createElement("span");
      span.className = "action-meta";
      showCopy(span, "None cited.");
      container.appendChild(span);
      return;
    }

    for (const id of ids) {
      const known = findEvidence(scenario, id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "evidence-chip";
      if (!known) {
        btn.classList.add("is-unverified");
        showCopy(btn, "{key} (unverified)", {key: id});
      } else {
        showCopy(btn, formatValue(known.label));
      }
      if (state.selectedEvidenceId === id) {
        btn.classList.add("is-selected");
      }
      btn.addEventListener("click", () => {
        selectEvidence(id);
        globalThis.RushProofEvidenceTabs?.open?.("evidence", {focus: true});
      });
      container.appendChild(btn);
    }
  }

  function syncEvidenceSelection(updateTags = false) {
    // Only a new scenario replaces options. Late results may update their badges.
    const nodes = Array.from(els.evidenceList.children);
    const detIds = new Set(
      state.deterministicResult && Array.isArray(state.deterministicResult.evidence_ids)
        ? state.deterministicResult.evidence_ids
        : []
    );
    const liveIds = new Set(
      state.liveResult && Array.isArray(state.liveResult.evidence_ids) ? state.liveResult.evidence_ids : []
    );

    for (const node of nodes) {
      if (node.getAttribute("role") !== "option") continue;
      const id = node.dataset.evidenceId;
      if (updateTags) renderEvidenceTags(node.children[1], id, detIds, liveIds);
      const selected = id === state.selectedEvidenceId;
      node.setAttribute("aria-selected", selected ? "true" : "false");
    }
  }

  function selectEvidence(evidenceId) {
    state.evidenceChosen = true;
    state.selectedEvidenceId = evidenceId;
    syncEvidenceSelection();
    renderInspector();
    if (state.activeScenario && state.deterministicResult) {
      renderEvidenceChips(els.detEvidenceChips, state.activeScenario, state.deterministicResult.evidence_ids);
    }
    if (state.activeScenario && state.liveResult) {
      renderEvidenceChips(els.liveEvidenceChips, state.activeScenario, state.liveResult.evidence_ids);
    }
  }

  // Match the human-readable detail formats supplied by the scenario and order-case builders.
  // Unknown formats remain visible, and identifiers and quantities pass through.
  const evidenceDetailPatterns = [
    [/^Order (?<order>\S+) needs (?<quantity>[\d,]+) units of (?<sku>\S+) for dispatch on (?<date>\d{4}-\d{2}-\d{2})\.$/,
      "Order {order} needs {quantity} units of {sku} for dispatch on {date}."],
    [/^This order requires (?<quantity>[\d,]+) units of (?<sku>\S+) by (?<date>\d{4}-\d{2}-\d{2})\.$/,
      "This order requires {quantity} units of {sku} by {date}."],
    [/^An eligible lot must expire after (?<date>\d{4}-\d{2}-\d{2})\. (?<quantity>[\d,]+) on-hand units of (?<sku>\S+) were excluded\.$/,
      "An eligible lot must expire after {date}. {quantity} on-hand units of {sku} were excluded."],
    [/^A replacement lot must expire after (?<date>\d{4}-\d{2}-\d{2})\.$/,
      "A replacement lot must expire after {date}."],
    [/^(?<before>[\d,]+) eligible units of (?<sku>\S+) before the plan and (?<after>[\d,]+) left after it\.$/,
      "{before} eligible units of {sku} before the plan and {after} left after it."],
    [/^(?<sku>\S+): (?<before>[\d,]+) eligible before the plan; (?<after>[\d,]+) left after it\.$/,
      "{sku}: {before} eligible before the plan; {after} left after it."],
    [/^Missing eligible units by component: (?<shortages>.+)\. Every replacement lot must expire after (?<date>\d{4}-\d{2}-\d{2})\. Any change must keep the entire basket feasible and preserve locked allocations\.$/,
      "Missing eligible units by component: {shortages}. Every replacement lot must expire after {date}. Any change must keep the entire basket feasible and preserve locked allocations."],
    [/^(?<sku>\S+) has eligible residual lot (?<lot>.+) expiring on (?<date>\d{4}-\d{2}-\d{2})\. The lookup is a component witness\.$/,
      "{sku} has eligible residual lot {lot} expiring on {date}. The lookup is a component witness."],
  ];

  function renderEvidenceDetail(element, source) {
    for (const [pattern, message] of evidenceDetailPatterns) {
      const match = source.match(pattern);
      if (match) {
        showCopy(element, message, match.groups);
        return;
      }
    }
    showCopy(element, source);
  }

  function renderInspector() {
    const scenario = state.activeScenario;
    const id = state.selectedEvidenceId;
    if (!scenario || !id) {
      showCopy(els.inspectorTitle, "Select an item above to read its details.");
      showCopy(els.inspectorDetail, "");
      showCopy(els.inspectorRefs, "");
      return;
    }

    const ev = findEvidence(scenario, id);
    if (!ev) {
      showCopy(els.inspectorTitle, "Unverified reference: {key}", {key: id});
      showCopy(els.inspectorDetail, "This cited reference is missing from the verified evidence list.");
      showCopy(els.inspectorRefs, "");
      return;
    }

    showCopy(els.inspectorTitle, formatValue(ev.label));
    renderEvidenceDetail(els.inspectorDetail, formatValue(ev.detail));

    if (state.lotChange && state.deterministicResult && !state.deterministicError) {
      showCopy(els.inspectorRefs, "{action} ({key})", {
        action: translate(lotChangeAction),
        key: ev.id,
      });
      return;
    }

    const referencing = (scenario.candidates || [])
      .filter((c) => Array.isArray(c.evidence_ids) && c.evidence_ids.includes(id))
      .map((c) => translate(formatValue(c.label)));
    showCopy(els.inspectorRefs, referencing.length
      ? "Supports action: {actions} (key: {key})."
      : "Context record (key: {key}).", {actions: referencing.join(" · "), key: ev.id});
  }

  document.addEventListener("holidayrush:languagechange", renderInspector);
  document.addEventListener("holidayrush:languagechange", () => document.getElementById("order-context")?.rushProofRender?.());

  function renderEvidenceTags(tags, id, detIds, liveIds) {
    clearEl(tags);
    if (detIds.has(id)) {
      const tag = document.createElement("span");
      tag.className = "badge badge-ok";
      showCopy(tag, "Used by fixed rule");
      tags.appendChild(tag);
    }
    if (liveIds.has(id)) {
      const tag = document.createElement("span");
      tag.className =
        state.liveResult && state.liveResult.mode === "live" ? "badge badge-ok" : "badge badge-warn";
      showCopy(tag, state.liveResult && state.liveResult.mode === "live" ? "Cited by live AI" : "Cited by fallback");
      tags.appendChild(tag);
    }
  }

  function renderEvidenceList() {
    clearEl(els.evidenceList);
    const scenario = state.activeScenario;
    const items = scenario && Array.isArray(scenario.evidence) ? scenario.evidence : [];
    setBadge(els.evidenceCountBadge, items.length === 1 ? "{count} fact" : "{count} facts",
      "neutral", {count: items.length});

    if (!items.length) {
      const p = document.createElement("p");
      p.className = "action-meta";
      showCopy(p, "No evidence records returned for this case.");
      els.evidenceList.appendChild(p);
      return;
    }

    items.forEach((ev, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "evidence-item-btn";
      btn.dataset.evidenceId = String(ev.id);
      btn.setAttribute("role", "option");

      const main = document.createElement("span");
      main.className = "evidence-item-main";
      const label = document.createElement("span");
      label.className = "evidence-item-label";
      showCopy(label, formatValue(ev.label));
      const code = document.createElement("span");
      code.className = "evidence-item-id";
      code.textContent = "(" + formatValue(ev.id) + ")";
      main.appendChild(label);
      main.appendChild(code);

      const tags = document.createElement("span");
      tags.className = "evidence-item-tags";
      btn.appendChild(main);
      btn.appendChild(tags);

      btn.addEventListener("click", () => {
        selectEvidence(ev.id);
      });
      btn.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          const nextIdx = (index + 1) % items.length;
          selectEvidence(items[nextIdx].id);
          const nextBtn = els.evidenceList.children[nextIdx];
          if (nextBtn) nextBtn.focus();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          const prevIdx = (index - 1 + items.length) % items.length;
          selectEvidence(items[prevIdx].id);
          const prevBtn = els.evidenceList.children[prevIdx];
          if (prevBtn) prevBtn.focus();
        }
      });

      els.evidenceList.appendChild(btn);
    });
    syncEvidenceSelection(true);
  }

  function renderCandidatesTable() {
    clearEl(els.candidatesBody);
    const scenario = state.activeScenario;
    const candidates = scenario && Array.isArray(scenario.candidates) ? scenario.candidates : [];
    els.candidatesCount.textContent = String(candidates.length);

    if (!candidates.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      showCopy(td, "No candidate actions provided.");
      tr.appendChild(td);
      els.candidatesBody.appendChild(tr);
      return;
    }

    const detActionId = state.deterministicResult ? state.deterministicResult.action_id : null;
    const liveActionId = state.liveResult ? state.liveResult.action_id : null;

    for (const cand of candidates) {
      const tr = document.createElement("tr");

      const tdLabel = document.createElement("td");
      showCopy(tdLabel, formatValue(cand.label));

      const tdPriority = document.createElement("td");
      tdPriority.className = "num";
      tdPriority.textContent = formatValue(cand.priority);

      const tdEv = document.createElement("td");
      if (Array.isArray(cand.evidence_ids) && cand.evidence_ids.length) {
        tdEv.textContent = cand.evidence_ids.join(", ");
      } else {
        showCopy(tdEv, "None");
      }

      const tdStatus = document.createElement("td");
      const labels = [];
      if (cand.id === detActionId) labels.push("Selected by fixed rule");
      if (cand.id === liveActionId) {
        labels.push(
          state.liveResult && state.liveResult.mode === "live"
            ? "Selected by live AI"
            : "Selected by fallback"
        );
      }
      const statuses = labels.length ? labels : ["Alternative"];
      statuses.forEach((source, index) => {
        if (index) tdStatus.append(" · ");
        const label = document.createElement("span");
        showCopy(label, source);
        tdStatus.append(label);
      });

      tr.appendChild(tdLabel);
      tr.appendChild(tdPriority);
      tr.appendChild(tdEv);
      tr.appendChild(tdStatus);
      els.candidatesBody.appendChild(tr);
    }
  }

  function syncRuleModeBadge(result, errorMsg) {
    if (errorMsg) {
      setBadge(els.ruleModeBadge, "Rule: error", "err");
    } else if (!result) {
      setBadge(els.ruleModeBadge, "Rule: running", "neutral");
    } else if (state.lotChange) {
      setBadge(els.ruleModeBadge, "The fixed rule used the saved stock snapshot.", "warn");
    } else {
      setBadge(els.ruleModeBadge, "Rule: verified", "ok");
    }
  }

  function renderDeterministicPanel(result, errorMsg) {
    const scenario = state.activeScenario;
    renderPrimaryDecisionCard(result, errorMsg);
    syncRuleModeBadge(result, errorMsg);

    if (errorMsg) {
      els.detLatency.textContent = "n/a";
      showCopy(els.detActionLabel, "Fixed-rule check failed.");
      showCopy(els.detActionMeta, errorMsg);
      clearEl(els.detEvidenceChips);
      return;
    }

    if (!result) {
      els.detLatency.textContent = "...";
      showCopy(els.detActionLabel, "Running fixed rule...");
      showCopy(els.detActionMeta, "");
      clearEl(els.detEvidenceChips);
      return;
    }

    const cand = findCandidate(scenario, result.action_id);
    els.detLatency.textContent = formatLatency(result.latency_ms);
    renderActionLabel(els.detActionLabel, cand, result.action_id);
    showCopy(els.detActionMeta, cand ? "Rule key: {key} · Priority {priority}" : "Rule key: {key} · Not in candidate list",
      {key: formatValue(result.action_id), priority: formatValue(cand?.priority)});

    renderEvidenceChips(els.detEvidenceChips, scenario, result.evidence_ids);
  }

  function renderActionLabel(element, candidate, actionId) {
    if (candidate) {
      showCopy(element, formatValue(candidate.label));
    } else {
      showCopy(element, "Unrecognized action: {key}", {key: formatValue(actionId)});
    }
  }

  function renderLivePanel(result, errorMsg) {
    const scenario = state.activeScenario;
    els.contingencyBanner.classList.add("hidden");
    els.comparisonVerdict.classList.add("hidden");

    if (errorMsg) {
      setBadge(els.liveModeBadge, "AI: unavailable", "err");
      showCopy(els.liveActionLabel, "Live AI check could not run. Keep this basket on hold.");
      showCopy(els.liveActionMeta, errorMsg);
      clearEl(els.liveEvidenceChips);
      setBanner(
        els.contingencyBanner,
        "The live AI check is unavailable. Keep this basket on hold.",
        "warn"
      );
      els.contingencyBanner.classList.remove("hidden");
      return;
    }

    if (!result) {
      setBadge(els.liveModeBadge, "AI: not run", "neutral");
      showCopy(els.liveActionLabel, "Not run yet.");
      showCopy(els.liveActionMeta, "Click 'Run live AI check' to compare on demand.");
      clearEl(els.liveEvidenceChips);
      return;
    }

    const cand = findCandidate(scenario, result.action_id);
    const mode = String(result.mode || "unknown");

    const latency = formatLatency(result.latency_ms);
    if (mode === "live") {
      setBadge(els.liveModeBadge, "AI: live ({latency})", "ok", {latency});
    } else if (mode === "fallback") {
      setBadge(els.liveModeBadge, "AI: fallback ({latency})", "warn", {latency});
      setBanner(
        els.contingencyBanner,
        "Failover active (fallback mode): Live AI was unavailable, over budget, or rejected by checks. The fixed-rule action was returned instead.",
        "warn"
      );
      els.contingencyBanner.classList.remove("hidden");
    } else {
      setBadge(els.liveModeBadge, "AI: {mode} ({latency})", "neutral", {mode, latency});
    }

    renderActionLabel(els.liveActionLabel, cand, result.action_id);
    showCopy(els.liveActionMeta, cand ? "Action key: {key} · Priority {priority}" : "Action key: {key}",
      {key: formatValue(result.action_id), priority: formatValue(cand?.priority)});

    renderEvidenceChips(els.liveEvidenceChips, scenario, result.evidence_ids);

    renderComparisonVerdict(result);
  }

  function renderComparisonVerdict(result) {
    if (state.deterministicResult) {
      const detId = state.deterministicResult.action_id;
      const sameAction = detId === result.action_id;
      const unknownEv = result.evidence_ids.filter((id) => !findEvidence(state.activeScenario, id));

      els.comparisonVerdict.classList.remove("hidden");
      if (unknownEv.length) {
        els.comparisonVerdict.className = "verdict-box verdict-err";
        showCopy(els.comparisonVerdict, "Check failed. AI cited unknown evidence keys: {keys}",
          {keys: unknownEv.join(", ")});
      } else if (result.mode === "fallback") {
        els.comparisonVerdict.className = "verdict-box verdict-diff";
        showCopy(els.comparisonVerdict, sameAction
          ? "Fallback returned the same action as the fixed rule."
          : "Fallback returned a different action. Check the evidence before deciding.");
      } else if (sameAction) {
        els.comparisonVerdict.className = "verdict-box verdict-match";
        showCopy(els.comparisonVerdict, "Result: Live AI agrees with the fixed rule.");
      } else {
        els.comparisonVerdict.className = "verdict-box verdict-diff";
        showCopy(els.comparisonVerdict,
          "Result: Live AI chose a different action than the fixed rule. Check the evidence above before deciding.");
      }
    }
  }

  // Read-only fields can still become stale during an asynchronous retry.
  function displayedLotQueryMatches(query) {
    return Boolean(query && query.sku && query.warehouse && query.as_of &&
      query.sku === els.lotSku.value && query.warehouse === els.lotWarehouse.value &&
      query.as_of === els.lotAsOf.value);
  }

  // A date-qualified physical lot is not a free balance. Only join it to
  // the saved allocation if compareLotEvidence matched this exact reading.
  function savedPlanHasNoFreeUnits(scenario, component, data) {
    const cert = scenario?.certificate;
    return Boolean(scenario?.frozen_lot_check && !state.lotChange && component &&
      component.sku === data.sku && data.sku === lotQuerySku(scenario.lot_query) &&
      scenario.id && cert?.order_id === scenario.id && cert.ship_by === data.ship_by &&
      cert.min_shelf_life_days === 21 && cert.expiry_cutoff_exclusive === data.cutoff_exclusive &&
      Number.isSafeInteger(component.required) && component.required > 0 &&
      component.short_after_allocation === component.required &&
      component.eligible_after_allocation === 0 &&
      Number.isSafeInteger(component.eligible_at_origin) && component.eligible_at_origin >= data.quantity &&
      component.held_by_other_orders === component.eligible_at_origin);
  }

  function renderLotResult(data, errorMsg) {
    const components = state.activeScenario?.certificate?.components;
    const sku = data?.sku || lotQuerySku(state.activeScenario?.lot_query);
    const matches = displayedLotQueryMatches(state.activeScenario?.lot_query) && sku === els.lotSku.value && Array.isArray(components)
      ? components.filter(part => part?.sku === sku) : [];
    const component = matches.length === 1 ? matches[0] : null;
    const eligibleAfter = component?.eligible_after_allocation;
    showCopy(els.lotResPickPlan, Number.isSafeInteger(eligibleAfter) && eligibleAfter >= 0
      ? formatValue(eligibleAfter) : "Unavailable");

    els.lotErrorBanner.classList.add("hidden");
    els.lotErrorDetails.hidden = !errorMsg;
    if (!errorMsg) {
      els.lotErrorDetails.open = false;
      showCopy(els.lotErrorDetail, "");
    }

    if (errorMsg) {
      setBadge(els.lotStatusBadge, "Lot check: unavailable", "err");
      showCopy(els.lotErrorBanner, "SCO lot could not be verified.");
      showCopy(els.lotErrorDetail, errorMsg);
      els.lotErrorBanner.className = "banner banner-err";
      showCopy(els.lotResStatus, "Unavailable");
      showCopy(els.lotResId, "None");
      showCopy(els.lotResExpires, "None");
      showCopy(els.lotResCutoff, "None");
      showCopy(els.lotResQty, "None");
      showCopy(els.lotResScope, "{warehouse} / {sku}",
        {warehouse: els.lotWarehouse.value || "—", sku: els.lotSku.value || "—"});
      return;
    }

    if (!data) {
      setBadge(els.lotStatusBadge, "Lot check: querying SCO", "neutral");
      showCopy(els.lotResStatus, "Checking SCO...");
      showCopy(els.lotResId, "...");
      showCopy(els.lotResExpires, "...");
      showCopy(els.lotResCutoff, "...");
      showCopy(els.lotResQty, "...");
      showCopy(els.lotResScope, "{warehouse} / {sku}",
        {warehouse: els.lotWarehouse.value || "—", sku: els.lotSku.value || "—"});
      return;
    }

    if (data.status === "eligible" && savedPlanHasNoFreeUnits(state.activeScenario, component, data)) {
      setBadge(els.lotStatusBadge, "Saved plan: fully allocated", "warn");
      showCopy(els.lotResStatus, "0 units free in the saved plan. Other orders use all eligible stock for this ingredient.");
    } else if (data.status === "eligible") {
      setBadge(els.lotStatusBadge, "Free stock unconfirmed", "warn");
      showCopy(els.lotResStatus, "Shelf life is sufficient. Free stock unconfirmed. Keep this basket on hold.");
    } else if (data.status === "no_eligible_lot") {
      setBadge(els.lotStatusBadge, "Lot check: no eligible lot", "warn");
      showCopy(els.lotResStatus, "No eligible lot. Expiry must be after {date}.", {date: data.cutoff_exclusive});
    } else {
      setBadge(els.lotStatusBadge, "Lot check: {status}", "neutral", {status: formatValue(data.status)});
      showCopy(els.lotResStatus, formatValue(data.status));
    }

    showCopy(els.lotResId, formatValue(data.lot_id));
    showCopy(els.lotResExpires, formatValue(data.expires_on));
    showCopy(els.lotResCutoff, formatValue(data.cutoff_exclusive));
    showCopy(els.lotResQty, formatValue(data.quantity));
    showCopy(els.lotResScope, "{warehouse} / {sku} on {date}",
      {warehouse: formatValue(data.warehouse), sku: formatValue(data.sku), date: formatValue(data.as_of)});
  }

  let lotRequest = null;
  let lotSeq = 0;

  function cancelLotRequest() {
    lotRequest?.abort();
    lotRequest = null;
    lotSeq += 1;
  }

  function syncLotCheckState() {
    if (!els.decisionSection) return;
    if (state.lotError) {
      els.decisionSection.dataset.lotCheckFailed = "true";
    } else {
      delete els.decisionSection.dataset.lotCheckFailed;
    }
  }

  async function runLotQuery(sku, warehouse, asOf, seq, activation = "auto") {
    // If the decision above changes height, preserve the clicked location.
    // Some browsers leave focus on the body or the previous control.
    // Preserve the focus actually observed at submit, without forcing focus.
    const focusAtClick = activation === "pointer" ? document.activeElement : null;
    const anchor = activation === "pointer" ? els.checkLotBtn.getBoundingClientRect?.().top : null;
    cancelLotRequest();
    const thisLotSeq = lotSeq;
    state.lotResult = null;
    state.lotError = null;
    syncLotCheckState();
    renderLotResult(null, null);
    renderLotComparison();
    renderCaseStatus();
    els.checkLotBtn.disabled = false;
    els.checkLotBtn.setAttribute("aria-disabled", "true");
    const request = new AbortController();
    lotRequest = request;
    // Only follow an explicit keyboard retry. A new user action during a
    // slow read cancels the scroll, never the evidence request itself.
    const reveal = activation === "keyboard" && focusedLotControl() === els.checkLotBtn;
    const watch = (reveal || activation === "pointer") ? new AbortController() : null;
    let interrupted = false;
    if (watch) {
      const stop = () => { interrupted = true; watch.abort(); };
      for (const type of ["wheel", "touchmove", "pointerdown", "keydown", "blur"]) {
        globalThis.addEventListener?.(type, stop, { capture: true, passive: true, signal: watch.signal });
      }
    }
    const timeout = setTimeout(() => request.abort(), 15000);
    try {
      const params = new URLSearchParams({
        sku: String(sku || "").trim(),
        warehouse: String(warehouse || "").trim(),
        as_of: String(asOf || "").trim(),
      });
      const data = await fetchJson("/api/lot?" + params.toString(), { method: "GET", signal: request.signal });
      if ((seq !== undefined && seq !== state.requestSeq) || thisLotSeq !== lotSeq) return;
      const query = state.activeScenario.lot_query;
      if (!displayedLotQueryMatches(query) ||
          ["sku", "warehouse", "as_of"].some(key => query[key] !== params.get(key))) {
        throw new Error("SCO lot evidence could not be verified against this case.");
      }
      compareLotEvidence(state.activeScenario.frozen_lot_check, data, params);
      state.lotResult = data;
      state.lotError = null;
      syncLotCheckState();
      renderLotComparison();
      renderLotResult(data, null);
    } catch (err) {
      if ((seq !== undefined && seq !== state.requestSeq) || thisLotSeq !== lotSeq) return;
      state.lotError = request.signal.aborted ? "The SCO lot check timed out." : err.message;
      syncLotCheckState();
      renderLotResult(null, state.lotError);
    } finally {
      clearTimeout(timeout);
      watch?.abort();
      if (lotRequest === request) lotRequest = null;
      if (seq === state.requestSeq && thisLotSeq === lotSeq) {
        const keyboardControl = focusedLotControl();
        const retainedClick = Number.isFinite(anchor) && !interrupted && document.activeElement === focusAtClick;
        els.checkLotBtn.removeAttribute("aria-disabled");
        renderPrimaryDecisionCard(state.deterministicResult, state.deterministicError);
        syncRuleModeBadge(state.deterministicResult, state.deterministicError);
        renderInspector();
        renderCaseStatus();
        if (retainedClick && (document.activeElement === focusAtClick ||
            (document.activeElement === document.body && focusAtClick?.isConnected === false))) {
          const change = els.checkLotBtn.getBoundingClientRect().top - anchor;
          if (Math.abs(change) >= 1) globalThis.scrollBy?.({ top: change, behavior: "instant" });
        }
        if (activation !== "pointer" && (!interrupted || keyboardControl !== els.checkLotBtn)) {
          keepFocusedControlInView(keyboardControl, seq, thisLotSeq, reveal);
        }
      }
    }
  }

  // The lot answer can move the retry button as well as controls on the decision card (Next,
  // Full analysis, Listen). Remember that control before the render. After the card settles (next frame),
  // if it is still the focused control of the same query and now sits under the sticky header or the fixed
  // bottom bar, bring it back with the smallest scroll. For a keyboard retry,
  // include as much of the priority answer as fits without losing the button.
  function isLotControl(control) {
    return control === els.checkLotBtn || els.decisionSection?.contains?.(control);
  }

  function focusedLotControl() {
    const active = document.activeElement;
    if (!active || active === document.body || !isLotControl(active)) return null;
    return active.matches?.(":focus-visible") ? active : null;
  }

  function keepFocusedControlInView(control, seq, lotToken, reveal) {
    if (!control) return;
    const check = () => {
      if (document.activeElement !== control || seq !== state.requestSeq || lotToken !== lotSeq) return;
      if (control.hidden || !isLotControl(control)) return;
      const box = control.getBoundingClientRect?.();
      if (!box) return;
      const edge = (selector, side) => {
        const bar = document.querySelector?.(selector)?.getBoundingClientRect?.();
        return bar && bar.height > 0 ? bar[side] : null;
      };
      const top = Math.max(0, edge(".topbar", "bottom") ?? 0);
      const bottom = Math.min(globalThis.innerHeight || Infinity, edge(".rp-tabbar", "top") ?? Infinity);
      // The retry button sits outside the card. Native nearest scrolling cannot
      // account for the fixed bars when the button is inside the viewport.
      if (control === els.checkLotBtn && typeof globalThis.scrollBy === "function") {
        const pad = 4;
        const start = top + pad;
        const end = bottom - pad;
        if (!box.height || end <= start) return;
        const target = state.lotError ? els.lotErrorBanner
          : state.lotChange ? els.lotFreshnessBanner : els.lotResStatus;
        const reply = reveal && target?.getBoundingClientRect?.();
        const required = Math.max(box.bottom, reply?.bottom ?? box.bottom) - end;
        const shift = Math.min(box.top - start, Math.max(0, required));
        if (Math.abs(shift) >= 1) globalThis.scrollBy({ top: shift, behavior: "instant" });
        return;
      }
      if (box.top >= top && box.bottom <= bottom) return;
      const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      control.scrollIntoView?.({ block: "nearest", behavior: reduce ? "instant" : "auto" });
    };
    // Prevent a hidden frame when Tab and the lot result arrive together.
    // Recheck after layout only if the same query and keyboard target still own focus.
    check();
    const frame = globalThis.requestAnimationFrame;
    if (typeof frame === "function") frame(check);
  }

  async function runTriagePriority(scenarioId, mode, seq, signal) {
    const data = await fetchJson("/api/triage/priority", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ id: scenarioId, mode: mode }),
      signal,
    });
    if (seq !== undefined && seq !== state.requestSeq) return null;
    const modes = mode === "live" ? ["live", "fallback"] : ["deterministic"];
    if (!modes.includes(data.mode) || typeof data.action_id !== "string" || !data.action_id
      || !Array.isArray(data.evidence_ids) || !data.evidence_ids.every((id) => typeof id === "string")) {
      throw new Error("The priority response could not be verified.");
    }
    return data;
  }

  globalThis.RushProofTriageSuggestion = async (signal) => {
    const scenario = state.activeScenario;
    if (!scenario) return null;
    const response = await runTriagePriority(scenario.id, "live", state.requestSeq, signal);
    if (response?.mode !== "live") return null;
    const candidate = scenario.candidates?.find((option) => option.id === response.action_id);
    if (!candidate || !Array.isArray(candidate.evidence_ids)) return null;
    const cited = new Set(response.evidence_ids);
    if (cited.size !== response.evidence_ids.length || cited.size !== candidate.evidence_ids.length
        || !candidate.evidence_ids.every((id) => cited.has(id))) return null;
    return candidate.label;
  };

  async function activateScenario(scenario) {
    state.requestSeq += 1;
    const seq = state.requestSeq;
    cancelLiveRequest();

    state.activeScenario = scenario;
    els.decisionSection.dataset.summaryCaseKey = typeof scenario.sha256 === "string" && /^[0-9a-f]{64}$/.test(scenario.sha256)
      ? scenario.sha256 : "";
    const isOrder = scenario.id === scenario.certificate?.order_id;
    const context = document.getElementById("order-context");
    context.classList.toggle("hidden", !isOrder);
    const renderContext = () => {
      showCopy(context, isOrder ? "Due {date}" : "",
        isOrder ? {date: shortDate(scenario.certificate.ship_by)} : undefined);
      // The full order ID stays available on hover and to screen readers.
      if (isOrder) context.setAttribute("title", scenario.id);
      else context.removeAttribute("title");
    };
    renderContext();
    context.rushProofRender = renderContext;
    const canCheckSupply = scenario.id === "allocated" || (isOrder && scenario.supplier_available === true);
    if (canCheckSupply) {
      const section = window.location.hash === "#triage-main" ? "#suppliers-main" : "";
      els.supplierLink.href = isOrder
        ? "/suppliers.html?order_id=" + encodeURIComponent(scenario.id) + section
        : "/suppliers.html";
    }
    els.supplierLink.hidden = !canCheckSupply;
    if (!canCheckSupply) els.supplierLink.removeAttribute("href");
    state.deterministicResult = null;
    state.deterministicError = null;
    state.liveResult = null;
    cancelLotRequest();
    state.lotResult = null;
    state.lotError = null;
    state.lotChange = null;
    syncLotCheckState();
    renderLotComparison();
    state.evidenceChosen = false;
    state.selectedEvidenceId =
      scenario && Array.isArray(scenario.evidence) && scenario.evidence.length ? scenario.evidence[0].id : null;

    els.decisionSection.classList.remove("hidden");
    els.runLiveAiBtn.disabled = false;
    updateScenarioSelection();

    const lq = scenario.lot_query || {};
    els.lotSku.value = lq.sku ? String(lq.sku) : "";
    els.lotWarehouse.value = lq.warehouse ? String(lq.warehouse) : "";
    els.lotAsOf.value = lq.as_of ? String(lq.as_of) : "";

    renderDeterministicPanel(null, null);
    renderLivePanel(null, null);
    renderEvidenceList();
    renderInspector();
    renderCandidatesTable();

    const detPromise = runTriagePriority(scenario.id, "deterministic", seq)
      .then((res) => {
        if (!res) return;
        state.deterministicResult = res;
        if (!state.evidenceChosen && Array.isArray(res.evidence_ids) && res.evidence_ids.length) {
          state.selectedEvidenceId = res.evidence_ids[0];
        }
        renderDeterministicPanel(res, null);
        if (state.liveResult) renderComparisonVerdict(state.liveResult);
        syncEvidenceSelection(true);
        renderInspector();
        renderCandidatesTable();
      })
      .catch((err) => {
        if (seq !== state.requestSeq) return;
        state.deterministicError = err.message;
        renderDeterministicPanel(null, state.deterministicError);
      })
      .finally(() => {
        if (seq === state.requestSeq) renderCaseStatus();
      });

    if (lq.sku && lq.warehouse && lq.as_of) {
      await Promise.all([detPromise, runLotQuery(lq.sku, lq.warehouse, lq.as_of, seq)]);
    } else {
      state.lotError = "Case did not include a complete lot query.";
      syncLotCheckState();
      els.checkLotBtn.disabled = true;
      els.checkLotBtn.removeAttribute("aria-disabled");
      renderLotResult(null, state.lotError);
      renderCaseStatus();
      await detPromise;
    }
  }

  let caseRequest;
  let routeSearch = window.location.search;

  async function loadScenarios({ changingRoute = false } = {}) {
    if (caseRequest && !changingRoute) return;
    caseRequest?.abort();
    const request = new AbortController();
    caseRequest = request;
    els.refreshBtn.setAttribute("aria-disabled", "true");
    const previousId = changingRoute ? null : state.activeScenario?.id;
    els.caseLoadError.hidden = true;
    els.caseLoadError.open = false;
    els.caseStartupActions.hidden = false;
    els.fallbackGuide.hidden = new URLSearchParams(routeSearch).has("case");
    showCopy(els.caseLoadErrorDetail, "");
    state.requestSeq += 1;
    cancelLiveRequest();
    cancelLotRequest();
    state.activeScenario = null;
    state.lotResult = null;
    state.lotError = null;
    state.lotChange = null;
    delete els.decisionSection.dataset.summaryCaseKey;
    delete els.decisionSection.dataset.lotCheckFailed;
    state.scenarios = [];
    state.snapshot = null;
    els.runLiveAiBtn.disabled = true;
    els.switcherSection.classList.add("hidden");
    els.decisionSection.classList.add("hidden");
    setDetailsOpen(false, false);
    els.supplierLink.hidden = true;
    els.supplierLink.removeAttribute("href");
    setBanner(els.globalBanner, "Status: Loading warehouse cases...", "info");

    const timeout = setTimeout(() => request.abort(), 10000);
    const options = { method: "GET", signal: request.signal };
    try {
      const data = await fetchJson("/api/scenarios", options);
      if (caseRequest !== request) return;
      const list = Array.isArray(data.scenarios) ? data.scenarios : [];
      state.scenarios = list;
      state.snapshot = data.snapshot ?? null;

      if (!list.length) {
        setBanner(els.globalBanner, "No warehouse cases are available. Reload cases to try again.", "warn");
        return;
      }

      const params = new URLSearchParams(window.location.search);
      const requestedId = previousId ?? params.get("case");
      let selected = list[0];
      if (requestedId !== null) {
        if (params.getAll("case").length > 1 || !requestedId) throw new Error("Invalid order link");
        selected = list.find((scenario) => scenario.id === requestedId);
        if (!selected) {
          selected = await fetchJson("/api/order-case?order_id=" + encodeURIComponent(requestedId), options);
          if (caseRequest !== request) return;
          if (selected.id !== requestedId || selected.certificate?.order_id !== requestedId) {
            throw new Error("The returned evidence belongs to another order");
          }
        }
      }
      renderScenarioSwitcher();
      els.caseStartupActions.hidden = true;
      await activateScenario(selected);
    } catch (err) {
      if (caseRequest !== request) return;
      state.activeScenario = null;
      delete els.decisionSection.dataset.summaryCaseKey;
      state.scenarios = [];
      els.caseStartupActions.hidden = false;
      els.switcherSection.classList.add("hidden");
      els.decisionSection.classList.add("hidden");
      setDetailsOpen(false, false);
      setBanner(els.globalBanner, "No decision is available. Reload cases or open the order from the queue.", "err");
      showCopy(els.caseLoadErrorDetail, err.message);
      els.caseLoadError.hidden = false;
    } finally {
      clearTimeout(timeout);
      if (caseRequest === request) {
        caseRequest = null;
        els.refreshBtn.removeAttribute("aria-disabled");
      }
    }
  }

  els.showWhyBtn.addEventListener("click", () => {
    setDetailsOpen(!state.detailsOpen, true);
  });

  els.openLotCheckBtn.addEventListener("click", () => {
    setDetailsOpen(true, false);
    globalThis.RushProofEvidenceTabs?.open("lot", {focus: true});
    // Land on the retry control when it can run now; otherwise the lot tab keeps focus.
    if (els.checkLotBtn && !els.checkLotBtn.hidden && els.checkLotBtn.getAttribute("aria-disabled") !== "true") {
      els.checkLotBtn.focus();
    }
  });

  els.refreshBtn.addEventListener("click", () => {
    loadScenarios();
  });

  function cancelLiveRequest() {
    liveRequest?.abort();
    liveRequest = null;
    els.runLiveAiBtn.removeAttribute("aria-disabled");
  }

  els.runLiveAiBtn.addEventListener("keydown", (event) => {
    if (event.repeat && event.key === "Enter") event.preventDefault();
  });

  els.runLiveAiBtn.addEventListener("click", async () => {
    const scenario = state.activeScenario;
    if (!scenario || liveRequest) return;
    const seq = state.requestSeq;
    const request = new AbortController();
    liveRequest = request;
    els.runLiveAiBtn.setAttribute("aria-disabled", "true");
    state.liveResult = null;
    renderLivePanel(null, null);
    syncEvidenceSelection(true);
    renderCandidatesTable();
    setBadge(els.liveModeBadge, "AI: running...", "neutral");
    showCopy(els.liveActionLabel, "Running live AI check...");
    showCopy(els.liveActionMeta, "");
    const timeout = setTimeout(() => request.abort(), 10000);
    try {
      const res = await runTriagePriority(scenario.id, "live", seq, request.signal);
      if (!res || liveRequest !== request) return;
      state.liveResult = res;
      renderLivePanel(res, null);
      syncEvidenceSelection(true);
      renderCandidatesTable();
    } catch (err) {
      if (seq !== state.requestSeq || liveRequest !== request) return;
      renderLivePanel(null, request.signal.aborted ? "The live AI check timed out." : err.message);
    } finally {
      clearTimeout(timeout);
      if (liveRequest === request) cancelLiveRequest();
    }
  });

  // A mouse click on an already focused button can retain :focus-visible.
  // The native submit event lacks the click detail, so consume it once.
  let pointerRetry = false;
  els.checkLotBtn.addEventListener("click", event => { pointerRetry = event.detail > 0; });
  els.lotForm.addEventListener("submit", (event) => {
    const activation = pointerRetry ? "pointer" : "keyboard";
    pointerRetry = false;
    event.preventDefault();
    if (els.checkLotBtn.disabled || els.checkLotBtn.getAttribute("aria-disabled") === "true") return;
    const sku = els.lotSku.value.trim();
    const warehouse = els.lotWarehouse.value.trim();
    const asOf = els.lotAsOf.value.trim();
    if (!sku || !warehouse || !asOf) {
      renderLotResult(null, "Ingredient code, warehouse, and ship date are required.");
      return;
    }
    runLotQuery(sku, warehouse, asOf, state.requestSeq, activation);
  });

  function showReviewerHome() {
    els.reviewerExample.hidden = false;
    els.globalBanner.hidden = true;
    els.headerControls.hidden = true;
    document.body.classList.add("guided-home");
  }

  function showCaseArea() {
    els.reviewerExample.hidden = true;
    els.globalBanner.hidden = false;
    els.headerControls.hidden = false;
    document.body.classList.remove("guided-home");
  }

  function openCase(href) {
    const link = new URL(href, window.location.href);
    if (link.origin !== window.location.origin || !link.searchParams.get("case")) return false;
    try {
      window.history.pushState(null, "", link);
    } catch {
      return false; // Use the real link if the browser has disabled pushState.
    }
    routeSearch = window.location.search;
    showCaseArea();
    document.getElementById("triage-main").focus();
    loadScenarios({ changingRoute: true });
    return true;
  }

  els.reviewerExampleLink.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (openCase(els.reviewerExampleLink.href)) event.preventDefault();
  });

  window.addEventListener("holidayrush:open-case", (event) => {
    if (openCase(event.detail.href)) event.preventDefault();
  });

  window.addEventListener("popstate", () => {
    if (routeSearch === window.location.search) return;
    routeSearch = window.location.search;
    if (new URLSearchParams(routeSearch).has("case")) {
      showCaseArea();
      loadScenarios({ changingRoute: true });
      return;
    }

    caseRequest?.abort();
    caseRequest = null;
    state.requestSeq += 1;
    cancelLiveRequest();
    cancelLotRequest();
    state.activeScenario = null;
    state.lotResult = null;
    state.lotError = null;
    state.lotChange = null;
    delete els.decisionSection.dataset.summaryCaseKey;
    delete els.decisionSection.dataset.lotCheckFailed;
    state.scenarios = [];
    els.refreshBtn.removeAttribute("aria-disabled");
    els.caseLoadError.hidden = true;
    els.switcherSection.classList.add("hidden");
    els.decisionSection.classList.add("hidden");
    els.supplierLink.removeAttribute("href");
    els.supplierLink.hidden = true;
    setDetailsOpen(false, false);
    showReviewerHome();
    els.reviewerExampleLink.focus();
  });

  async function loadReviewerExample() {
    const hasRequestedCase = () => new URLSearchParams(window.location.search).has("case");
    if (!els.reviewerExample || !els.reviewerExampleLink || hasRequestedCase()) return false;
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 10000);
    try {
      const {order_id: orderId} = await fetchJson("/api/reviewer-example", {method: "GET", signal: request.signal});
      if (hasRequestedCase() || typeof orderId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(orderId)) return false;
      els.reviewerExampleLink.href = "/?" + new URLSearchParams({case: orderId}) + "#triage-main";
      showReviewerHome();
      return true;
    } catch {
      // The regular triage flow works when no verified example is available.
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function loadReviewerBuildLink() {
    const link = document.getElementById("reviewer-build-link");
    if (!link) return;
    try {
      const build = await fetchJson(link.getAttribute("href"), {method: "GET", cache: "no-store"});
      const isDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
      link.hidden = !(build.schema_version === 1 && build.scope === "startup_source"
        && isDigest(build.source_sha256) && isDigest(build.snapshot_sha256));
    } catch {
      // The evidence link is optional and does not affect triage.
    }
  }

  loadReviewerExample().then((opened) => {
    if (!opened) {
      showCaseArea();
      return loadScenarios();
    }
  });
  loadReviewerBuildLink();
})();
