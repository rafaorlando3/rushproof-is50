(function () {
  "use strict";

  const positive = (value) => Number.isSafeInteger(value) && value > 0;
  const token = (value) => typeof value === "string" && value.trim() === value
    && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value);
  const fingerprint = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
    && value.length === 64;

  function day(value) {
    if (typeof value !== "string" || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return !value.startsWith("0000-") && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function english(source, values = {}) {
    return source.replace(/\{([A-Za-z]+)\}/g, (placeholder, key) =>
      Object.hasOwn(values, key) ? String(values[key]) : placeholder);
  }

  function shipmentLine(label, sku, quantity, dates, text) {
    if (!token(sku) || !positive(quantity) || !day(dates?.arrival) || !day(dates.expiry)
      || dates.expiry <= dates.arrival) return null;
    return text(quantity === 1
      ? "{label}: {sku}, {count} unit, arrival {arrival}, expiry {expiry}."
      : "{label}: {sku}, {count} units, arrival {arrival}, expiry {expiry}.", {
      label: text(label), sku, count: quantity, arrival: dates.arrival, expiry: dates.expiry,
    });
  }

  function scopeLine(schemaVersion, sku, scenarioInputs, text) {
    const hasQuantity = Boolean(scenarioInputs) && Object.hasOwn(scenarioInputs, "quantity");
    if (!hasQuantity) return schemaVersion === 3 ? false : null;
    const originalQuantity = scenarioInputs.quantity;
    if (!positive(originalQuantity)) return false;
    return text(originalQuantity === 1
      ? "This check covers only the fixed group from the first simulation ({count} unit of {sku}). The full FEFO queue was not recalculated with these changes."
      : "This check covers only the fixed group from the first simulation ({count} units of {sku}). The full FEFO queue was not recalculated with these changes.", {
      count: originalQuantity, sku,
    });
  }

  function shortageLine(shortage, text) {
    if (!token(shortage?.sku) || !positive(shortage.required_units) || !positive(shortage.shortfall_units)
      || !Number.isSafeInteger(shortage.assignable_units) || shortage.assignable_units < 0
      || shortage.required_units - shortage.assignable_units !== shortage.shortfall_units
      || !day(shortage.first_short_date)) return null;
    return text(shortage.shortfall_units === 1
      ? "Shortage: {sku}, {count} unit by {date}. Under the assumptions, {available} of {required} units can be allocated to this group."
      : "Shortage: {sku}, {count} units by {date}. Under the assumptions, {available} of {required} units can be allocated to this group.", {
      sku: shortage.sku,
      count: shortage.shortfall_units,
      date: shortage.first_short_date,
      available: shortage.assignable_units,
      required: shortage.required_units,
    });
  }

  function formatSecondaryExpiryRecovery(receipt, text = english) {
    if (receipt?.kind !== "operator_joint_receipt" || receipt.mode !== "hypothetical"
      || receipt.schema_version !== 3 || !fingerprint(receipt.receipt_sha256)) return null;
    const {result, inputs, secondary_lead: lead} = receipt;
    if (result?.status !== "cohort_shortage" || result.allocation !== null
      || !token(lead?.sku) || !Array.isArray(result.shortages) || result.shortages.length !== 1
      || result.shortages[0]?.sku !== lead.sku) return null;
    const recovery = result.secondary_expiry_recovery;
    if (!recovery || Object.keys(recovery).length !== 2) return null;
    const {tested_expiry_day: tested, earliest_completing_expiry_day: earliest} = recovery;
    if (!day(tested) || !day(earliest) || inputs?.secondary?.expiry !== tested || tested >= earliest) return null;
    return text(
      "Verify physical stock and keep on hold. With the tested arrival dates and quantities fixed, the simulated group needs a second-lot expiry on or after {earliest} (tested: {tested}).",
      {earliest, tested});
  }

  // The JSON remains the replayable receipt. Data passed here has already been checked against the active form.
  function build(receipt, text = english) {
    if (receipt?.kind !== "operator_joint_receipt" || receipt.mode !== "hypothetical"
      || ![1, 2, 3].includes(receipt.schema_version) || !fingerprint(receipt.receipt_sha256)) return null;

    const {reference, inputs, secondary_lead: lead, result} = receipt;
    const orderId = reference?.order_id;
    const cohort = result?.cohort_order_ids;
    const protectedCount = result?.protected_count;
    if (!token(orderId) || !Array.isArray(cohort) || !cohort.includes(orderId)
      || cohort.some((id) => !token(id)) || new Set(cohort).size !== cohort.length
      || !Number.isSafeInteger(protectedCount) || protectedCount < 0
      || reference.sku === lead?.sku) return null;

    const first = shipmentLine("First shipment", reference.sku, inputs?.primary_quantity, reference.scenario?.inputs, text);
    const second = shipmentLine("Second shipment", lead?.sku, inputs?.secondary?.quantity, inputs?.secondary, text);
    if (!first || !second) return null;
    const scope = scopeLine(receipt.schema_version, reference.sku, reference.scenario?.inputs, text);
    if (scope === false) return null;
    const complete = result.status === "cohort_complete";
    let shortageLines;
    if (complete && result.shortages === null) {
      shortageLines = [text("Shortages: none for this group under the assumptions.")];
    } else if (result.status === "cohort_shortage" && Array.isArray(result.shortages) && result.shortages.length) {
      shortageLines = result.shortages.map((shortage) => shortageLine(shortage, text));
      if (shortageLines.some((line) => line === null)) return null;
    } else {
      return null;
    }

    const simulation = complete
      ? text("Simulation: All {count} orders fit the assumed receipts.", {count: cohort.length})
      : text("Simulation: The group remains short under the assumed receipts.");
    const expiryRecovery = formatSecondaryExpiryRecovery(receipt, text);
    const report = [
      text("Two-receipt rehearsal handoff"),
      text("Action: Keep the basket on hold."),
      text("Order: {id}", {id: orderId}),
      simulation,
      text("Orders tested in this group: {count}. Previously reserved orders kept: {protected}.",
        {count: cohort.length, protected: protectedCount}),
      ...(scope ? [scope] : []),
      "",
      text("Hypothetical receiving quantities and dates"),
      first,
      second,
      ...shortageLines,
      ...(expiryRecovery ? [expiryRecovery] : []),
      "",
      text("Before dispatch, verify both physical lots, SKUs, quantities and expiry dates."),
      text("Run a new rehearsal if the quantities or dates change."),
      "",
      text("JSON receipt SHA-256: {hash}", {hash: receipt.receipt_sha256}),
      "",
    ].join("\n");
    return {text: report, filename: "holiday-rush-shift-handoff-" + receipt.receipt_sha256.slice(0, 12) + ".txt"};
  }

  const api = {build, formatSecondaryExpiryRecovery};
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.JointHandoff = api;
})();
