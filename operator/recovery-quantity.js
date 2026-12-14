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

  // Python's sort_keys orders by code point. Plain sort() would order by UTF-16 unit.
  function byCodePoint(first, second) {
    const a = Array.from(first, c => c.codePointAt(0));
    const b = Array.from(second, c => c.codePointAt(0));
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
  }

  // Same text as rushproof.triage.json_sha256 hashes: sorted keys, compact separators, ASCII escaped.
  function canonicalJson(value) {
    return JSON.stringify(value, (_, item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      return Object.fromEntries(Object.keys(item).sort(byCodePoint).map(key => [key, item[key]]));
    }).replace(/[\u007f-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  }

  // Consistency, never authenticity. body arrives without its hash field. cryptoProvider is the
  // caller's globalThis.crypto, never this module's own. true: match. false: divergent, malformed or
  // failed. null: the caller has no Web Crypto, so nothing could be checked.
  async function matchesDigest(body, expectedHex, cryptoProvider) {
    let subtle;
    try {
      subtle = cryptoProvider?.subtle;
    } catch {
      return null;
    }
    if (!subtle || typeof subtle.digest !== "function" || typeof TextEncoder !== "function") return null;
    try {
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof expectedHex !== "string" || !/^[a-f0-9]{64}$/.test(expectedHex)) return false;
      const digest = await subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(body)));
      return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") === expectedHex;
    } catch {
      return false;
    }
  }

  const scenarioIds = ["minimum_receipt", "expiry_boundary", "late_receipt", "no_receipt", "full_quantity", "coverage_repair"];
  const nextDay = day => new Date(Date.parse(day + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
  const isIdentity = value => typeof value === "string" && value.trim().length > 0;

  // Mirrors rushproof/inbound_recovery.py scenario_proposal: the one proposal each GET scenario may carry.
  // null when the scenario is unknown or its proposal cannot be rebuilt from this context.
  function expectedProposal(context, scenarioId) {
    if (!scenarioIds.includes(scenarioId)) return null;
    if (scenarioId === "no_receipt") return {kind: "reallocate"};
    const lead = context?.native_lead;
    if (!lead || typeof lead !== "object" || lead.shelf_life_verified !== false) return null;
    const quantity = lead.quantity;
    const deficit = context.deficit_units;
    if (!Number.isSafeInteger(quantity) || !Number.isSafeInteger(deficit) || deficit < 1 || deficit > quantity ||
        ![lead.eta, context.ship_by, context.expiry_cutoff_exclusive].every(isDay) ||
        ![lead.shipment_id, lead.purchase_order_id].every(isIdentity) ||
        typeof context.order_id !== "string" || typeof context.sku !== "string") return null;
    let arrival = lead.eta;
    let expiry = nextDay(context.expiry_cutoff_exclusive);
    let units = deficit;
    if (scenarioId === "expiry_boundary") expiry = context.expiry_cutoff_exclusive;
    else if (scenarioId === "late_receipt") arrival = nextDay(context.ship_by);
    else if (scenarioId === "full_quantity" || scenarioId === "coverage_repair") {
      if (quantity === deficit) return null;
      units = quantity;
    }
    const lotScenario = scenarioId === "coverage_repair" ? "full_quantity" : scenarioId;
    return {
      kind: "confirmed_receipt",
      evidence_ref: `hypothetical:${lead.shipment_id}:${lead.purchase_order_id}:${scenarioId}`,
      lot: {id: `hypothetical:${context.order_id}:${lotScenario}`, sku: context.sku,
        quantity: units, available_on: arrival, expires_on: expiry},
    };
  }

  // Exact structural equality, independent of key order, without stringifying.
  function sameValue(first, second) {
    if (first === second) return true;
    if (!first || !second || typeof first !== "object" || typeof second !== "object" ||
        Array.isArray(first) !== Array.isArray(second)) return false;
    const keys = Object.keys(first);
    return keys.length === Object.keys(second).length &&
      keys.every(key => Object.hasOwn(second, key) && sameValue(first[key], second[key]));
  }

  // Consistency, never authenticity: a simulation with an intact hash still has to carry the proposal its
  // scenario id allows for this order, SKU, quantity, ETA and expiry. Ids must be unique in the deck.
  function bindsScenarios(context, scenarios) {
    if (!Array.isArray(scenarios)) return false;
    const seen = new Set();
    return scenarios.every(entry => {
      const expected = expectedProposal(context, entry?.id);
      const sim = entry?.simulation;
      if (!expected || seen.has(entry.id) || !sim || typeof sim !== "object") return false;
      seen.add(entry.id);
      return sim.proposal_kind === expected.kind &&
        entry.origin === (expected.kind === "reallocate" ? "snapshot_only" : "hypothetical_receipt") &&
        sameValue(sim.proposal, expected);
    });
  }

  const api = {compare, verifiedAlternative, summarizeRecovery, matchesDigest, expectedProposal, bindsScenarios};
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.RecoveryQuantity = api;
})();
