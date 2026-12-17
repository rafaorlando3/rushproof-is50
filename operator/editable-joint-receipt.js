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

  const element = (name) => document.getElementById("editable-joint-receipt-" + name);
  const panel = document.getElementById("editable-joint-receipt");
  if (!panel) return;
  const form = element("form");
  const submit = element("submit");
  const status = element("status");
  const statusHold = element("status-hold");
  const statusDetail = element("status-detail");
  const result = element("result");
  const assumptions = element("assumptions");
  const expiryRecovery = element("expiry-recovery");
  const expiryUseButton = element("expiry-use");
  const detailsPanel = element("details");
  const dateWindow = element("window");
  const latestArrival = element("latest-arrival");
  const earliestExpiry = element("earliest-expiry");
  const download = element("download");
  const handoffButton = element("handoff");
  const dispatchContext = element("dispatch-context");
  const firstLegend = element("first-legend");
  const secondLegend = element("second-legend");
  const firstQuantity = element("first-quantity");
  const secondQuantity = element("second-quantity");
  const secondArrival = element("second-arrival");
  const secondExpiry = element("second-expiry");
  const civilDates = [
    [secondArrival, element("second-arrival-civil")],
    [secondExpiry, element("second-expiry-civil")],
  ];
  const digest = /^[a-f0-9]{64}$/;
  const positive = (value) => Number.isSafeInteger(value) && value > 0;
  const sameInputs = (first, second) => ["quantity", "arrival", "expiry"].every((key) => first?.[key] === second[key]);
  const formValues = () => [firstQuantity, secondQuantity, secondArrival, secondExpiry].map((field) => String(field.value ?? ""));
  const sameFormValues = (first, second) => Boolean(first && second) && first.every((value, index) => value === second[index]);
  const staleCopy = "Values changed. Keep the basket on hold and run the rehearsal again.";
  let current = null;
  let pending = null;
  let receipt = null;
  let handoff = null;
  let activeValues = null;
  let staleNotice = false;
  let suggestedExpiry = null;

  function announce(message, repeatHold = false) {
    statusHold.hidden = !repeatHold;
    showCopy(statusDetail, message);
  }

  function syncDispatchContext() {
    if (!dispatchContext) return;
    // The dispatch groups below the panel belong to the unchanged first run,
    // even while the second run is pending, rejected or edited.
    const refQuantity = current?.reference.inputs.quantity;
    if (!panel.open || !positive(refQuantity)) {
      dispatchContext.hidden = true;
      showCopy(dispatchContext, "");
      return;
    }
    showCopy(dispatchContext, "First simulation · Qty {qty}", {qty: refQuantity});
    dispatchContext.hidden = false;
  }

  function clearResult(preserveStale = false) {
    pending?.abort();
    pending = null;
    receipt = null;
    handoff = null;
    suggestedExpiry = null;
    download.hidden = true;
    if (handoffButton) handoffButton.hidden = true;
    if (expiryUseButton) {
      expiryUseButton.hidden = true;
      showCopy(expiryUseButton, "");
    }
    if (detailsPanel) detailsPanel.open = true;  // assumptions shown with the joint result, no nested fold
    result.hidden = true;
    assumptions.replaceChildren();
    expiryRecovery.hidden = true;
    showCopy(expiryRecovery, "");
    renderDateLimits(null);
    syncDispatchContext();
    submit.removeAttribute("aria-disabled");
    secondExpiry.removeAttribute("aria-invalid");
    secondExpiry.removeAttribute("aria-describedby");
    if (!preserveStale) {
      staleNotice = false;
      announce("");
    }
  }

  function load(data, source) {
    current = null;
    clearResult();
    activeValues = null;
    panel.open = false;
    panel.hidden = true;
    if (!data?.joint_receipt_option) return false;
    const lead = data.joint_receipt_option;
    const terms = source.dispatch_replenishment;
    const reference = data.scenario;
    if (!terms || lead.shelf_life_verified !== false || lead.status !== "Shipped"
      || lead.sku === source.sku || !positive(lead.quantity) || lead.quantity !== terms.announced_quantity
      || lead.source_proof_sha256 !== terms.proof_sha256
      || !["sku", "shipment_id", "purchase_order_id", "supplier_name", "eta"].every((key) => lead[key] === terms[key])
      || !positive(reference.inputs.quantity) || !positive(reference.ingredient_fit?.cohort_order_count)) return false;
    current = {source, lead, reference};
    if (firstLegend) showCopy(firstLegend, "First shipment ({sku})", {sku: source.sku});
    else if (element("first-sku")) element("first-sku").textContent = source.sku;
    if (secondLegend) showCopy(secondLegend, "Second shipment ({sku})", {sku: lead.sku});
    else if (element("second-sku")) element("second-sku").textContent = lead.sku;
    showCopy(element("supplier"), "{supplier} announced {count} units for {date}.", {
      supplier: lead.supplier_name,
      count: lead.quantity,
      date: lead.eta,
    });
    showCopy(element("reference"), "Reference: {count} units, arrival {arrival}, expiry {expiry}. Test a new quantity for these same dates.", {
      count: reference.inputs.quantity,
      arrival: reference.inputs.arrival,
      expiry: reference.inputs.expiry,
    });
    firstQuantity.min = reference.inputs.quantity;
    firstQuantity.max = source.native_lead.quantity;
    firstQuantity.value = reference.inputs.quantity;
    secondQuantity.min = 1;
    secondQuantity.max = lead.quantity;
    secondQuantity.value = "";
    secondArrival.min = source.as_of;
    secondArrival.value = lead.eta;
    secondExpiry.value = "";
    showCivilDates();
    activeValues = formValues();
    panel.hidden = false;
    return true;
  }

  function formatCivilDay(value) {
    const formatDay = globalThis.EditableReceipt?.civilDay;
    return typeof formatDay === "function" ? formatDay(value) : (canonicalDay(value) ? value : "");
  }

  function renderExpiryUseButton() {
    if (!expiryUseButton) return;
    if (!suggestedExpiry || !receipt || !canonicalDay(suggestedExpiry)) {
      expiryUseButton.hidden = true;
      showCopy(expiryUseButton, "");
      return;
    }
    const labelDate = formatCivilDay(suggestedExpiry) || suggestedExpiry;
    showCopy(expiryUseButton, "Use {date} in simulation", {date: labelDate});
    expiryUseButton.hidden = false;
  }

  function showCivilDates() {
    for (const [field, time] of civilDates) {
      if (!time) continue;
      const value = String(field.value ?? "");
      const day = formatCivilDay(value);
      if (time.textContent !== day) time.textContent = day;
      if (day) time.setAttribute("datetime", value);
      else time.removeAttribute("datetime");
    }
    renderExpiryUseButton();
  }

  function canonicalDay(day) {
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const date = new Date(day + "T00:00:00Z");
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
  }

  function validDateLimits(evidence, tested, shipBy, schemaVersion) {
    const limits = evidence.secondary_date_limits;
    if (schemaVersion === 1) return limits === undefined;
    if (limits === null) return true;
    if (!limits || evidence.status !== "cohort_complete" || Object.keys(limits).length !== 2) return false;
    const {latest_arrival_at_fixed_expiry: latest, earliest_expiry_at_fixed_arrival: earliest} = limits;
    return latest?.anchor_day === tested.expiry && earliest?.anchor_day === tested.arrival
      && Object.keys(latest).length === 2 && Object.keys(earliest).length === 2
      && canonicalDay(latest.limit_day) && latest.limit_day >= tested.arrival
      && latest.limit_day <= shipBy && latest.limit_day < tested.expiry
      && canonicalDay(earliest.limit_day) && earliest.limit_day > tested.arrival && earliest.limit_day <= tested.expiry;
  }

  function readExpiryRecovery(data, submitted, basis) {
    const evidence = data.result;
    if (data.schema_version !== 3 || evidence?.status !== "cohort_shortage" || evidence.allocation !== null
      || !Array.isArray(evidence.shortages) || evidence.shortages.length !== 1
      || evidence.shortages[0]?.sku !== basis.lead.sku) return null;
    const recovery = evidence.secondary_expiry_recovery;
    if (!recovery || typeof recovery !== "object" || Object.keys(recovery).length !== 2) return null;
    const {tested_expiry_day: tested, earliest_completing_expiry_day: earliest} = recovery;
    return canonicalDay(tested) && canonicalDay(earliest) && tested === submitted.secondary.expiry && earliest > tested
      ? {tested, earliest}
      : null;
  }

  function renderDateLimits(limits) {
    dateWindow.hidden = !limits;
    if (!limits) {
      showCopy(latestArrival, "");
      showCopy(earliestExpiry, "");
      return;
    }
    const {latest_arrival_at_fixed_expiry: latest, earliest_expiry_at_fixed_arrival: earliest} = limits;
    showCopy(latestArrival, "If the lot expires on {expiry}, it must arrive by {arrival}.",
      {expiry: latest.anchor_day, arrival: latest.limit_day});
    showCopy(earliestExpiry, "If the lot arrives on {arrival}, it must expire on or after {expiry}.",
      {arrival: earliest.anchor_day, expiry: earliest.limit_day});
  }

  function inspect(data, submitted, basis) {
    const original = data?.reference;
    const result = data?.result;
    const fit = basis.reference.ingredient_fit;
    const cohort = result?.cohort_order_ids;
    const lockedIds = new Set(basis.reference.simulation.protected_order_ids);
    if (data?.kind !== "operator_joint_receipt" || data.mode !== "hypothetical" || ![1, 2, 3].includes(data.schema_version)
      || !digest.test(data.receipt_sha256) || original?.order_id !== submitted.order_id
      || original.evidence_sha256 !== basis.source.evidence_sha256 || original.sku !== basis.source.sku
      || original.scenario?.simulation?.simulation_sha256 !== submitted.reference_simulation_sha256
      || !sameInputs(original.scenario.inputs, submitted.reference_inputs)
      || !Object.keys(basis.lead).every((key) => data.secondary_lead?.[key] === basis.lead[key])
      || data.inputs?.primary_quantity !== submitted.primary_quantity || !sameInputs(data.inputs.secondary, submitted.secondary)
      || !Array.isArray(cohort) || cohort.length !== fit.cohort_order_count || !cohort.includes(submitted.order_id)
      || cohort.some((id, index) => typeof id !== "string" || !id || lockedIds.has(id) || (index > 0 && id <= cohort[index - 1]))
      || result.protected_count !== fit.protected_count || !digest.test(result.protected_plan_sha256)) {
      throw new Error("The rehearsal could not be verified for this case.");
    }

    if (!validDateLimits(result, submitted.secondary, basis.source.ship_by, data.schema_version)) {
      throw new Error("The conditional dates could not be verified for these receipts.");
    }

    if (result.status === "cohort_complete" && result.shortages === null && Array.isArray(result.allocation)) {
      const ids = new Set(cohort);
      const covered = new Set();
      for (const line of result.allocation) {
        if (!ids.has(line?.order_id) || typeof line.lot_id !== "string" || !line.lot_id || !positive(line.quantity)) {
          throw new Error("The lot allocation could not be verified.");
        }
        covered.add(line.order_id);
      }
      if (covered.size === ids.size) return result;
    }
    if (result.status === "cohort_shortage" && result.allocation === null && Array.isArray(result.shortages)
      && result.shortages.length && result.shortages.every((row) => typeof row?.sku === "string"
        && positive(row.shortfall_units) && Number.isSafeInteger(row.assignable_units) && row.assignable_units >= 0
        && positive(row.required_units) && row.required_units - row.assignable_units === row.shortfall_units
        && canonicalDay(row.first_short_date)
        && row.first_short_date >= basis.source.as_of && row.first_short_date <= basis.source.ship_by)) {
      return result;
    }
    throw new Error("The rehearsal result could not be verified.");
  }

  function renderAssumptions(verifiedReceipt) {
    const {reference, inputs, secondary_lead: lead} = verifiedReceipt;
    const receipts = [
      [reference.sku, {...reference.scenario.inputs, quantity: inputs.primary_quantity}],
      [lead.sku, inputs.secondary],
    ];
    const rows = receipts.map(([sku, {quantity, arrival, expiry}], index) => {
      const row = document.createElement("li");
      const source = index === 0
        ? (quantity === 1 ? "First receipt {sku}, {count} unit, arrival {arrival}, expiry {expiry}."
          : "First receipt {sku}, {count} units, arrival {arrival}, expiry {expiry}.")
        : (quantity === 1 ? "Second receipt {sku}, {count} unit, arrival {arrival}, expiry {expiry}."
          : "Second receipt {sku}, {count} units, arrival {arrival}, expiry {expiry}.");
      showCopy(row, source, {sku, count: quantity, arrival, expiry});
      return row;
    });
    assumptions.replaceChildren(...rows);
  }

  function invalidateFromEdit() {
    const hadActive = Boolean(receipt || pending);
    if (hadActive) {
      clearResult(true);
      if (!staleNotice) {
        staleNotice = true;
        announce(staleCopy);
      }
      return;
    }
    if (staleNotice) {
      secondExpiry.removeAttribute("aria-invalid");
      secondExpiry.removeAttribute("aria-describedby");
      return;
    }
    clearResult();
  }

  function handleInput() {
    showCivilDates();
    activeValues = formValues();
    invalidateFromEdit();
  }

  function handleChange() {
    showCivilDates();
    const next = formValues();
    if (sameFormValues(next, activeValues)) return;
    activeValues = next;
    invalidateFromEdit();
  }

  document.addEventListener("holidayrush:languagechange", showCivilDates);
  panel.addEventListener("toggle", syncDispatchContext);
  form.addEventListener("input", handleInput);
  form.addEventListener("change", handleChange);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!current || pending || !form.reportValidity()) return;
    clearResult();
    activeValues = formValues();
    if (secondExpiry.valueAsNumber <= secondArrival.valueAsNumber) {
      announce("Keep this basket on hold. Enter an expiry after the second arrival.");
      secondExpiry.setAttribute("aria-invalid", "true");
      secondExpiry.setAttribute("aria-describedby", status.id);
      secondExpiry.focus();
      return;
    }
    const basis = current;
    const submitted = {
      order_id: basis.source.order_id,
      reference_inputs: basis.reference.inputs,
      reference_simulation_sha256: basis.reference.simulation.simulation_sha256,
      primary_quantity: firstQuantity.valueAsNumber,
      secondary: {quantity: secondQuantity.valueAsNumber, arrival: secondArrival.value, expiry: secondExpiry.value},
    };
    const operation = new AbortController();
    pending = operation;
    submit.setAttribute("aria-disabled", "true");
    announce("Checking both receipts against the same orders…", true);
    try {
      const response = await fetch("/api/rehearse-joint-receipt", {
        method: "POST", headers: {"Content-Type": "application/json", Accept: "application/json"},
        body: JSON.stringify(submitted), signal: operation.signal,
      });
      const data = await response.json();
      if (pending !== operation) return;
      if (!response.ok) {
        if (response.status === 503 && data.status === "receipt_simulation_busy") {
          throw new Error("Simulations are busy. Your values are still here. Try again in a moment.");
        }
        if (data.status === "invalid_receipt") {
          const referenceChanged = data.detail === "The reference simulation changed. Run the first simulation again.";
          throw new Error(referenceChanged ? data.detail : "Check the receipt quantities and dates, then try again.");
        }
        throw new Error("This rehearsal is unavailable. Try again.");
      }
      const evidence = inspect(data, submitted, basis);
      // The server hashes the whole joint record except its own fingerprint.
      // Check consistency before showing guidance or offering either export.
      if (globalThis.crypto?.subtle) {
        const {receipt_sha256: hash, ...body} = data;
        const matchesDigest = globalThis.RecoveryQuantity?.matchesDigest;
        let verified = false;
        if (typeof matchesDigest === "function") {
          try {
            verified = await matchesDigest(body, hash, globalThis.crypto);
          } catch {
            verified = false;
          }
        }
        if (pending !== operation) return;
        if (verified !== true) throw new Error("The rehearsal could not be verified for this case.");
      }
      const complete = evidence.status === "cohort_complete";
      const orderCount = evidence.cohort_order_ids.length;
      renderAssumptions(data);
      renderDateLimits(evidence.secondary_date_limits);
      showCopy(element("decision"), complete
        ? (orderCount === 1 ? "This order fits the simulated receipts." : "All {count} orders in this group fit the simulated receipts.")
        : "The simulated receipts still leave this group short.", {count: orderCount});
      showCopy(element("summary"),
        "This group includes the basket and earlier orders from the first simulation. Keep the basket on hold until receiving verifies both physical lots, their quantities and expiry dates.");
      element("coverage").textContent = String(orderCount);
      element("protected").textContent = String(evidence.protected_count);
      const shortages = element("shortages");
      shortages.replaceChildren();
      if (complete) {
        const label = document.createElement("span");
        showCopy(label, "None for these orders.");
        shortages.appendChild(label);
      } else {
        evidence.shortages.forEach((row, index) => {
          const label = document.createElement("span");
          showCopy(label, row.shortfall_units === 1 ? "{sku}: {count} unit by {date}" : "{sku}: {count} units by {date}",
            {sku: row.sku, count: row.shortfall_units, date: row.first_short_date});
          if (index > 0) shortages.append("; ");
          shortages.appendChild(label);
        });
      }
      const laterExpiry = readExpiryRecovery(data, submitted, basis);
      if (laterExpiry) {
        showCopy(expiryRecovery,
          "Same arrivals and quantities. Second lot valid until {earliest} or later (tested: {tested}).",
          laterExpiry);
      }
      expiryRecovery.hidden = laterExpiry === null;
      suggestedExpiry = laterExpiry?.earliest ?? null;
      receipt = data;
      renderExpiryUseButton();
      result.hidden = false;
      download.hidden = false;
      syncDispatchContext();
      if (handoffButton) {
        try {
          handoff = globalThis.JointHandoff?.build(data) ?? null;
        } catch {
          // The optional text projection must not block the replayable JSON.
          handoff = null;
        }
        handoffButton.hidden = handoff === null;
      }
      announce(complete
        ? "Keep the basket on hold. The simulated receipts cover this group."
        : (laterExpiry
          ? "Keep the basket on hold. The simulated receipts leave this group short. The earliest second-lot expiry that fits is shown below."
          : "Keep the basket on hold. The simulated receipts leave this group short."));
    } catch (error) {
      if (pending === operation) {
        const message = error instanceof TypeError || error instanceof SyntaxError
          ? "This rehearsal is unavailable. Try again." : error.message;
        announce(message, true);
      }
    } finally {
      if (pending === operation) {
        pending = null;
        submit.removeAttribute("aria-disabled");
      }
    }
  });

  function saveFile(text, filename, type) {
    const url = URL.createObjectURL(new Blob([text], {type}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  expiryUseButton?.addEventListener("click", () => {
    if (!suggestedExpiry || !receipt || !canonicalDay(suggestedExpiry)) return;
    if (!sameFormValues(formValues(), activeValues)) {
      invalidateFromEdit();
      return;
    }
    const nextExpiry = suggestedExpiry;
    secondExpiry.value = nextExpiry;
    activeValues = formValues();
    invalidateFromEdit();
    showCivilDates();
    submit.focus();
  });

  download.addEventListener("click", () => {
    if (!receipt) return;
    const filename = "holiday-rush-joint-receipt-" + receipt.receipt_sha256.slice(0, 12) + ".json";
    saveFile(JSON.stringify(receipt, null, 2) + "\n", filename, "application/json");
  });
  handoffButton?.addEventListener("click", () => {
    if (!handoff) return;
    let projection = handoff;
    try {
      projection = globalThis.JointHandoff?.build(receipt, globalThis.HolidayRushLanguage?.text) ?? handoff;
    } catch {
      // The checked English projection is still available if translation fails.
    }
    saveFile(projection.text, projection.filename, "text/plain;charset=utf-8");
  });

  globalThis.JointReceipt = {load};
})();
