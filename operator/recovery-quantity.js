/* Read the two quantity scenarios from an existing inbound recovery deck. */
(function () {
  "use strict";

  const minimumId = "minimum_receipt";
  const fullId = "full_quantity";
  const isCount = value => Number.isSafeInteger(value) && value >= 0;
  const isText = value => typeof value === "string" && value.length > 0 && value === value.trim();
  const isDay = value => {
    if (!isText(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const day = new Date(value + "T00:00:00Z");
    return !Number.isNaN(day.valueOf()) && day.toISOString().slice(0, 10) === value;
  };

  function metrics(result) {
    if (!result || typeof result.target_complete !== "boolean" ||
        !isCount(result.complete_orders) || !isCount(result.remaining_at_risk)) return null;
    return {target: result.target_complete, orders: result.complete_orders, risk: result.remaining_at_risk};
  }

  function sameMetrics(first, second) {
    return first.target === second.target && first.orders === second.orders && first.risk === second.risk;
  }

  function offer(deck, id, units) {
    const lead = deck.native_lead;
    const entries = deck.scenarios.filter(scenario => scenario?.id === id);
    const sim = entries.length === 1 ? entries[0].simulation : null;
    if (!sim || sim.mode !== "simulation" || !["recoverable", "blocked"].includes(sim.status) ||
        sim.order_id !== deck.order_id || sim.snapshot_sha256 !== deck.snapshot_sha256 ||
        !Array.isArray(sim.displaced_order_ids) || sim.displaced_order_ids.length ||
        !Array.isArray(sim.violations) || sim.violations.length ||
        !Array.isArray(sim.protected_order_ids) || !sim.protected_order_ids.every(isText)) return null;

    const proposal = sim.proposal;
    const lot = proposal?.lot;
    if (proposal?.kind !== "confirmed_receipt" || !lot || lot.sku !== deck.sku ||
        lot.available_on !== lead.eta || !isDay(lot.expires_on) ||
        lot.expires_on <= deck.expiry_cutoff_exclusive || lot.quantity !== units ||
        proposal.evidence_ref !== `hypothetical:${lead.shipment_id}:${lead.purchase_order_id}:${id}`) return null;

    const before = metrics(sim.before);
    const plan = metrics(sim.after);
    const fefo = metrics(sim.same_input_fefo);
    const protectedIds = new Set(sim.protected_order_ids);
    if (!before || !plan || !fefo || protectedIds.size !== sim.protected_order_ids.length ||
        plan.target !== (sim.status === "recoverable") ||
        (sim.status === "blocked" && !sameMetrics(plan, before)) ||
        (sim.status === "recoverable" && plan.orders < fefo.orders)) return null;

    return {
      before, plan, fefo, lotId: lot.id, expiry: lot.expires_on, protectedIds,
      proof: sim.simulation_sha256, reference: sim.reference_plan_sha256,
      card: {id, units, status: sim.status, targetComplete: plan.target, planOrders: plan.orders,
        fefoOrders: fefo.orders, unitsAtRisk: plan.risk, protectedCount: protectedIds.size},
    };
  }

  function compare(deck) {
    const lead = deck?.native_lead;
    if (!lead || lead.shelf_life_verified !== false || !Array.isArray(deck.scenarios) ||
        !isText(deck.order_id) || !isText(deck.sku) || typeof deck.snapshot_sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(deck.snapshot_sha256) || !isText(lead.shipment_id) ||
        !isText(lead.purchase_order_id) || !isDay(lead.eta) || !isDay(deck.expiry_cutoff_exclusive) ||
        !isCount(deck.deficit_units) || !deck.deficit_units ||
        !isCount(lead.quantity) || lead.quantity <= deck.deficit_units) return null;

    const minimum = offer(deck, minimumId, deck.deficit_units);
    const full = offer(deck, fullId, lead.quantity);
    if (!minimum || !full || !sameMetrics(minimum.before, full.before) ||
        minimum.expiry !== full.expiry || minimum.protectedIds.size !== full.protectedIds.size ||
        [...minimum.protectedIds].some(id => !full.protectedIds.has(id))) return null;

    return {minimum: minimum.card, full: full.card};
  }

  function verifiedAlternative(deck) {
    if (!compare(deck) || typeof deck.evidence_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(deck.evidence_sha256)) {
      return null;
    }
    const full = offer(deck, fullId, deck.native_lead.quantity);
    const repair = offer(deck, "coverage_repair", deck.native_lead.quantity);
    const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    if (!repair || ![full.reference, full.proof, repair.proof].every(validHash) ||
        full.proof === repair.proof || full.reference !== repair.reference ||
        full.card.status !== "blocked" || repair.card.status !== "recoverable" ||
        full.before.target || !isText(full.lotId) || !full.lotId.startsWith("hypothetical:") ||
        full.lotId !== repair.lotId || full.expiry !== repair.expiry ||
        !sameMetrics(full.before, repair.before) || !sameMetrics(full.fefo, repair.fefo) ||
        !full.protectedIds.size || full.protectedIds.size !== repair.protectedIds.size ||
        [...full.protectedIds].some(id => !repair.protectedIds.has(id))) return null;
    const coverageDelta = repair.plan.orders - repair.fefo.orders;
    const riskDelta = repair.plan.risk - repair.fefo.risk;
    if (coverageDelta < 0 || (coverageDelta === 0 && riskDelta >= 0)) return null;
    return {planOrders: repair.plan.orders, fefoOrders: repair.fefo.orders, riskDelta};
  }

  function summarizeRecovery(sim) {
    const plan = metrics(sim?.after);
    const fefo = metrics(sim?.same_input_fefo);
    if (!plan || !fefo) return null;

    let targetStatus = "neither";
    if (plan.target) targetStatus = fefo.target ? "both" : "recovered";
    else if (fefo.target) targetStatus = "fefo-only";

    return {targetStatus, coverageDelta: plan.orders - fefo.orders, riskDelta: plan.risk - fefo.risk};
  }

  const api = {compare, verifiedAlternative, summarizeRecovery};
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.RecoveryQuantity = api;
})();
