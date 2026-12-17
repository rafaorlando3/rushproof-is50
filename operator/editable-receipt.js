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

  const panel = document.getElementById("editable-receipt");
  if (!panel) return;

  const element = (name) => document.getElementById("editable-receipt-" + name);
  const form = element("form");
  const quantity = element("quantity");
  const arrival = element("arrival");
  const expiry = element("expiry");
  const status = element("status");
  const result = element("result");
  const download = element("download");
  const dispatch = (suffix) => document.getElementById("editable-dispatch-" + suffix);
  const impactPanel = dispatch("impact");
  const constraintPanel = dispatch("constraint");
  const fitPanel = document.getElementById("editable-ingredient-fit");
  const shortcut = element("shortcut");
  const draftNote = element("draft-note");
  const draftReset = element("draft-reset");
  const expiryAction = element("expiry-next-action");
  const expiryCopy = element("expiry-next-copy");
  const expiryButton = element("expiry-next");
  const submit = form.querySelector("button[type=submit]");
  const nextPanel = document.getElementById("next-priority-panel");
  const nextButton = document.getElementById("next-priority-open");
  const nextFeedback = document.getElementById("next-priority-feedback");
  // Optional with older HTML: without them the form still works and only these lines are skipped.
  const receiptOrigin = element("origin");
  const receiptScope = element("scope");
  // Civil day beside each native date field. Optional with older HTML.
  const civilDates = [[arrival, element("arrival-civil")], [expiry, element("expiry-civil")]];
  let context = null;
  let controller = null;
  let receipt = null;
  let suggested = null;
  let draftScope = null;
  let nextExpiry = null;
  let origin = null;
  let nextToken = 0;
  let nextRequest = null;
  let nextBound = null;
  const draftKey = "holiday-rush:receipt-draft:v1";
  const draftFields = ["quantity", "arrival", "expiry"];

  function draftIdentity(payload) {
    const { order_id, snapshot_sha256, evidence_sha256 } = payload;
    if (typeof order_id !== "string" || !order_id || order_id.length > 128
      || !digest.test(snapshot_sha256) || !digest.test(evidence_sha256)) return null;
    return [order_id, snapshot_sha256, evidence_sha256].join(":");
  }

  function validDraftValues(values) {
    return typeof values?.quantity === "string" && values.quantity.length <= 24
      && /^(-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?)?$/.test(values.quantity)
      && ["arrival", "expiry"].every((field) => values[field] === "" || canonicalDate(values[field]));
  }

  function readDraft() {
    if (!draftScope) return null;
    try {
      const raw = globalThis.sessionStorage?.getItem(draftKey);
      if (!raw || raw.length > 512) return null;
      const stored = JSON.parse(raw);
      return stored?.scope === draftScope && validDraftValues(stored.values) ? stored.values : null;
    } catch {
      return null;
    }
  }

  function updateDraftControls(dirty, saved) {
    if (draftReset) draftReset.hidden = !dirty;
    if (draftNote) draftNote.hidden = !saved;
    if (shortcut && draftNote) {
      shortcut.setAttribute("aria-describedby", saved ? "receipt-scope-note " + draftNote.id : "receipt-scope-note");
      showCopy(shortcut, saved ? "Resume receipt draft" : "Test your own receipt");
    }
  }

  function setReceiptValues(values) {
    quantity.value = values.quantity;
    arrival.value = values.arrival;
    expiry.value = values.expiry;
    showCivilDates();
    markFieldsSeen();
  }

  // Last field values the page has reacted to. A change event that repeats them (pickers often fire input and
  // then change for the same edit) must not cancel a pending simulation or drop a good result.
  let seenValues = null;
  function markFieldsSeen() {
    seenValues = currentValues();
  }
  function fieldsChanged() {
    const values = currentValues();
    return !seenValues || draftFields.some((field) => seenValues[field] !== values[field]);
  }

  // The native field follows the device locale (12/11/2026 can read as 11 December or 12 November). This names
  // the same ISO day with month words in the app language, in UTC, whatever the browser locale or time zone.
  // ISO when Intl is missing or refuses the language, or for years below 1000 that would print without 4 digits.
  function civilDay(value) {
    if (!canonicalDate(value)) return "";
    const format = globalThis.Intl?.DateTimeFormat;
    if (typeof format !== "function" || value < "1000") return value;
    try {
      return new format(globalThis.HolidayRushLanguage?.getLanguage?.() || "en",
        {year: "numeric", month: "short", day: "numeric", timeZone: "UTC"}).format(new Date(value + "T00:00:00Z"));
    } catch {
      return value;
    }
  }

  function showCivilDates() {
    for (const [field, time] of civilDates) {
      if (!time) continue;
      const day = civilDay(field.value);
      if (time.textContent !== day) time.textContent = day;
      if (day) time.setAttribute("datetime", field.value);
      else time.removeAttribute("datetime");
    }
  }

  function currentValues() {
    return { quantity: String(quantity.value), arrival: arrival.value, expiry: expiry.value };
  }

  function edited(values = currentValues()) {
    return Boolean(suggested) && draftFields.some((field) => String(suggested[field]) !== values[field]);
  }

  // Says which receipt the form and the proof describe. Before a result: the suggested values or the operator's
  // own, not yet simulated. After a verified result: the quantity of that request, never the announced one.
  // Any reset, edit, failure or new load brings back the pre-result copy and the plain download label.
  function showOrigin(simulatedQuantity, jointAvailable = false) {
    const simulated = Number.isSafeInteger(simulatedQuantity) && simulatedQuantity >= 0;
    const values = simulated ? {qty: simulatedQuantity} : {};
    let copy = "";
    if (simulated) copy = "Your simulated receipt · Qty {qty}";
    else if (suggested) {
      copy = edited() ? "Your values. Run the simulation to check them."
        : "Suggested values. Change a field to test another receipt.";
    }
    if (receiptOrigin) showCopy(receiptOrigin, copy, values);
    if (receiptScope) showCopy(receiptScope, simulated ? copy : "", values);
    const proof = jointAvailable ? "Download first proof · Qty {qty}" : "Download proof · Qty {qty}";
    showCopy(download, simulated ? proof : "Download simulation proof", values);
  }

  function updateDraft() {
    if (!suggested) return;
    const values = currentValues();
    const dirty = edited(values);
    let saved = false;
    try {
      const storage = globalThis.sessionStorage;
      if (storage && draftScope) {
        if (dirty && validDraftValues(values)) {
          storage.setItem(draftKey, JSON.stringify({ scope: draftScope, values }));
          saved = true;
        } else if (!dirty && readDraft()) {
          storage.removeItem(draftKey);
        }
      }
    } catch {
      // A blocked browser store still allows editing and running the form.
    }
    updateDraftControls(dirty, saved);
    showOrigin();
  }

  // Optional shortcut to the next Monday basket of the same shipment (same logic as the
  // tools/next_priority.cjs bindNext lab). Memory only: no storage, no inputs carried, no
  // automatic navigation. Any change, reset, navigation, failure or late reply closes it.
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const casePattern = /^\/\?case=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
  const checkKeys = ["evidence_sha256", "inputs", "order_id", "reference_plan_sha256", "simulation_sha256",
    "snapshot_sha256", "status", "target"];

  function frozenData(value, seen = new Set()) {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object" || seen.has(value)) throw new TypeError("not JSON data");
    seen.add(value);
    let copy;
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) {
        throw new TypeError("not a dense array");
      }
      copy = Array.from({length: value.length}, (_, index) => {
        const d = Object.getOwnPropertyDescriptor(value, index);
        if (!d || !("value" in d)) throw new TypeError("array hole");
        return frozenData(d.value, seen);
      });
    } else {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) throw new TypeError("not a plain object");
      copy = {};
      for (const key of Reflect.ownKeys(value)) {
        const d = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== "string" || !d.enumerable || !("value" in d)) throw new TypeError("not data");
        copy[key] = frozenData(d.value, seen);
      }
    }
    seen.delete(value);
    return Object.freeze(copy);
  }

  function sameData(a, b) {
    if (a === b) return true;
    if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length
      && keys.every((key) => Object.hasOwn(b, key) && sameData(a[key], b[key]));
  }

  function validCheck(check) {
    const inputs = check?.inputs;
    return Boolean(check) && Object.keys(check).sort().join() === checkKeys.join()
      && Object.keys(inputs || {}).sort().join() === "arrival,expiry,quantity"
      && uuidPattern.test(check.order_id) && uuidPattern.test(check.target) && check.status === "recoverable"
      && ["evidence_sha256", "reference_plan_sha256", "simulation_sha256", "snapshot_sha256"]
        .every((key) => digest.test(check[key]))
      && Number.isSafeInteger(inputs.quantity) && inputs.quantity > 0
      && canonicalDate(inputs.arrival) && canonicalDate(inputs.expiry) && !inputs.arrival.startsWith("0000")
      && inputs.arrival < inputs.expiry;
  }

  // Second basket of the same shipment and SKU, only after the first Monday action was simulated.
  // Basket ids of a well-formed Monday list, else null.
  function caseIds(monday) {
    if (typeof monday.snapshot_sha256 !== "string" || !digest.test(monday.snapshot_sha256)
      || !Array.isArray(monday.actions)) return null;
    const ids = [];
    for (const action of monday.actions) {
      const id = casePattern.exec(typeof action?.case === "string" ? action.case : "")?.[1];
      if (action?.kind !== "confirm_lot" || !id || typeof action.target !== "string"
        || !uuidPattern.test(action.target) || !Array.isArray(action.shipment_ids)
        || !action.shipment_ids.includes(action.target) || !Array.isArray(action.skus) || !action.skus.length
        || !canonicalDate(action.eta) || !canonicalDate(action.required_expiry_after)
        || !Number.isSafeInteger(action.simulated_baskets_using_shipment) || action.simulated_baskets_using_shipment < 1
        || ![action.supplier_id, action.supplier_name, ...action.shipment_ids, ...action.skus]
          .every((value) => typeof value === "string" && value.trim())) return null;
      ids.push(id);
    }
    return new Set(ids).size === ids.length ? ids : null;
  }

  function nextCase(monday, verified, current, sku) {
    const ids = caseIds(monday);
    if (!ids || ids.length < 2 || typeof sku !== "string"
      || !validCheck(verified) || !validCheck(current) || !sameData(verified, current)
      || verified.snapshot_sha256 !== monday.snapshot_sha256 || ids[0] !== verified.order_id) return null;
    const [first, second] = monday.actions;
    const sameShipment = (action) => action.target === verified.target
      && Array.isArray(action.shipment_ids) && action.shipment_ids.includes(verified.target)
      && Array.isArray(action.skus) && action.skus.includes(sku);
    if (!sameShipment(first) || !sameShipment(second) || !canonicalDate(first.required_expiry_after)
      || verified.inputs.expiry <= first.required_expiry_after) return null;
    return ids[1];
  }

  function mondayView(payload) {
    if (payload?.mode !== "simulation" || payload.release_allowed !== false) return null;
    try {
      return frozenData({snapshot_sha256: payload.snapshot_sha256, actions: payload.actions});
    } catch {
      return null;
    }
  }

  async function readMonday(signal) {
    const response = await fetch("/api/monday", {cache: "no-store", headers: {Accept: "application/json"}, signal});
    if (!response.ok) throw new Error("Monday priorities are unavailable.");
    return mondayView(await response.json());
  }

  function checkRecord(data) {
    const sim = data?.scenario?.simulation;
    if (!context || !sim) return null;
    return {
      order_id: context.order_id,
      inputs: {quantity: quantity.valueAsNumber, arrival: arrival.value, expiry: expiry.value},
      snapshot_sha256: data.snapshot_sha256,
      evidence_sha256: data.evidence_sha256,
      target: context.native_lead?.shipment_id,
      simulation_sha256: sim.simulation_sha256,
      status: sim.status,
      reference_plan_sha256: sim.reference_plan_sha256,
    };
  }

  function closeNext() {
    nextToken += 1;
    nextRequest?.abort();
    nextRequest = null;
    nextBound = null;
    if (nextPanel) nextPanel.hidden = true;
    nextButton?.removeAttribute("aria-disabled");
  }

  async function offerNext(verified) {
    if (origin !== "monday" || !nextPanel || !nextButton) return;
    const token = nextToken;
    const pending = new AbortController();
    nextRequest = pending;
    try {
      const monday = await readMonday(pending.signal);
      if (token !== nextToken || !monday) return;
      const check = frozenData(verified);
      const caseId = nextCase(monday, check, check, context?.sku);
      if (!caseId) return;
      nextBound = Object.freeze({monday, check, caseId, sku: context.sku});
      nextPanel.hidden = false;
    } catch {
      // The receipt and the normal return stay as they are.
    } finally {
      if (nextRequest === pending) nextRequest = null;
    }
  }

  // Additional conditions for the illustration only. inspect() still owns the receipt contract.
  function palletEligible(sim, request, source, verified) {
    const lead = source?.native_lead;
    const lot = sim?.proposal?.lot;
    const id = value => typeof value === "string" && value !== "" && value === value.trim();
    if (verified !== true || !lot || !request || !lead ||
        sim.mode !== "simulation" || sim.status !== "recoverable" || sim.after?.target_complete !== true ||
        sim.proposal_kind !== "confirmed_receipt" || sim.proposal.kind !== sim.proposal_kind ||
        sim.saved_example || sim.alternative_balance != null || sim.origin && sim.origin !== "hypothetical_receipt" ||
        !Array.isArray(sim.violations) || sim.violations.length !== 0) return false;
    if (![source.order_id, source.sku, lead.shipment_id, lead.purchase_order_id, source.snapshot_sha256].every(id) ||
        request.order_id !== source.order_id || sim.order_id !== source.order_id ||
        sim.snapshot_sha256 !== source.snapshot_sha256 || lead.shelf_life_verified !== false ||
        !Number.isSafeInteger(lead.quantity) || !Number.isSafeInteger(request.quantity) ||
        request.quantity < 1 || request.quantity > lead.quantity) return false;
    const cutoff = source.expiry_cutoff_exclusive;
    return [source.as_of, source.ship_by, lead.eta, cutoff, request.arrival, request.expiry].every(canonicalDate) &&
      source.as_of <= lead.eta && lead.eta <= source.ship_by &&
      source.as_of <= request.arrival && request.arrival <= source.ship_by &&
      source.ship_by < cutoff && cutoff < request.expiry &&
      sim.proposal.evidence_ref === `hypothetical:${lead.shipment_id}:${lead.purchase_order_id}:operator_receipt` &&
      lot.id === `hypothetical:${source.order_id}:operator_receipt` &&
      lot.sku === source.sku && lot.quantity === request.quantity &&
      lot.available_on === request.arrival && lot.expires_on === request.expiry;
  }

  let palletScene = null;
  let userActivated = false;
  // A programmatic requestSubmit can itself fire a trusted submit event.
  // Keyboard activation of the submit button also fires a trusted click.
  form.addEventListener("click", event => {
    if (!event.isTrusted || event.target !== submit) return;
    userActivated = true;
    setTimeout(() => { userActivated = false; }, 0);
  });
  function clearPallet() {
    if (!palletScene) return;
    palletScene.stop();
    palletScene.art.remove();
    receiptScope.classList.remove("rp-sim-scope");
    palletScene = null;
  }
  function showPallet(count) {
    const art = document.createElement("span");
    art.className = "rp-arrival-art";
    art.setAttribute("aria-hidden", "true");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const motion = drawSimulatedPallet(art, !reduce || reduce.matches);
    const stop = () => {
      motion.stop();
      reduce?.removeEventListener?.("change", stop);
    };
    reduce?.addEventListener?.("change", stop);
    palletScene = {art, stop};
    receiptScope.before(art);
    receiptScope.classList.add("rp-sim-scope");
    showCopy(receiptScope, "Simulation · {qty} units. Stock unchanged.", {qty: count});
  }
  document.addEventListener?.("holidayrush:languagechange", () => palletScene?.stop());
  panel.addEventListener?.("toggle", () => { if (!panel.open) palletScene?.stop(); });

  // Card 2: decorative simulated pallet (always dashed, forklift to shelf, no event wiring).
  function palletSvgEl(tag, attrs) {
    const el = typeof document.createElementNS === "function"
      ? document.createElementNS("http://www.w3.org/2000/svg", tag)
      : document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    }
    return el;
  }

  function palletReducedMotion() {
    try {
      return typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
    } catch {
      return false;
    }
  }

  function buildPalletWheel(cx, cy, rOuter, rInner, spokeY, spokeLen) {
    const g = palletSvgEl("g", { "data-wheel": "", class: "rp-sim-p-tb" });
    g.appendChild(palletSvgEl("circle", { cx, cy, r: rOuter, class: "rp-sim-p-f-ink" }));
    g.appendChild(palletSvgEl("circle", { cx, cy, r: rInner, class: "rp-sim-p-f-s3" }));
    g.appendChild(palletSvgEl("path", { d: `M${cx} ${spokeY}v${spokeLen}`, class: "rp-sim-p-st rp-sim-p-s-s3", "stroke-width": 1.6 }));
    return g;
  }

  function drawSimulatedPallet(root, instant) {
    if (!root) return { stop() {} };
    while (root.firstChild) root.removeChild(root.firstChild);

    const shouldAnimate = instant !== true && !palletReducedMotion();
    const svg = palletSvgEl("svg", {
      viewBox: "0 0 320 180",
      class: "rp-sim-pallet-stage",
      "aria-hidden": "true",
      focusable: "false",
      "data-pallet-motion": shouldAnimate ? "playing" : "static",
    });

    // Floor and dashed staging zone (no text labels or numbers)
    svg.appendChild(palletSvgEl("rect", { x: 0, y: 150, width: 320, height: 30, class: "rp-sim-p-f-s2" }));
    svg.appendChild(palletSvgEl("path", { d: "M0 150 H320", class: "rp-sim-p-st rp-sim-p-s-line", "stroke-width": 1.5 }));
    svg.appendChild(palletSvgEl("rect", { x: 12, y: 132, width: 98, height: 18, rx: 4, class: "rp-sim-p-st rp-sim-p-s-muted", "stroke-width": 1.2, "stroke-dasharray": "3 3" }));

    // No solid crate here. The simulation provides no evidence of physical stock.
    const rack = palletSvgEl("g");
    rack.appendChild(palletSvgEl("rect", { x: 226, y: 30, width: 5, height: 120, rx: 2, class: "rp-sim-p-f-s3" }));
    rack.appendChild(palletSvgEl("rect", { x: 300, y: 30, width: 5, height: 120, rx: 2, class: "rp-sim-p-f-s3" }));
    rack.appendChild(palletSvgEl("rect", { x: 222, y: 52, width: 88, height: 5, rx: 2, class: "rp-sim-p-f-line" }));
    rack.appendChild(palletSvgEl("rect", { x: 222, y: 98, width: 88, height: 5, rx: 2, class: "rp-sim-p-f-line" }));
    svg.appendChild(rack);

    // Simulated pallet (always dashed outline so it is never mistaken for real stock)
    const pallet = palletSvgEl("g", { "data-pallet": "" });
    pallet.appendChild(palletSvgEl("rect", { x: 74, y: 139, width: 46, height: 6, rx: 1.5, class: "rp-sim-p-f-s3" }));
    pallet.appendChild(palletSvgEl("rect", { x: 78, y: 139, width: 6, height: 6, class: "rp-sim-p-f-line" }));
    pallet.appendChild(palletSvgEl("rect", { x: 94, y: 139, width: 6, height: 6, class: "rp-sim-p-f-line" }));
    pallet.appendChild(palletSvgEl("rect", { x: 110, y: 139, width: 6, height: 6, class: "rp-sim-p-f-line" }));
    pallet.appendChild(palletSvgEl("path", { d: "M78 115 l5 -5 h38 l-5 5z", class: "rp-sim-p-f-bs", opacity: 0.8 }));
    pallet.appendChild(palletSvgEl("rect", { x: 78, y: 115, width: 38, height: 24, rx: 2.5, class: "rp-sim-p-f-bs", opacity: 0.75 }));
    pallet.appendChild(palletSvgEl("rect", { x: 78.75, y: 115.75, width: 36.5, height: 22.5, rx: 2, class: "rp-sim-p-st rp-sim-p-s-b", "stroke-width": 1.7, "stroke-dasharray": "4 3" }));
    pallet.appendChild(palletSvgEl("path", { d: "M83 110 h38 M116 115 l5 -5", class: "rp-sim-p-st rp-sim-p-s-b", "stroke-width": 1.4, "stroke-dasharray": "3 3" }));
    svg.appendChild(pallet);

    // Forklift carrying pallet to the shelf
    const carry = palletSvgEl("g", { "data-carry": "" });
    carry.appendChild(palletSvgEl("ellipse", { cx: 44, cy: 153, rx: 36, ry: 3.5, class: "rp-sim-p-sh" }));
    carry.appendChild(palletSvgEl("rect", { x: 66, y: 64, width: 6, height: 84, rx: 2, class: "rp-sim-p-f-s3" }));
    const fork = palletSvgEl("g", { "data-fork": "" });
    fork.appendChild(palletSvgEl("rect", { x: 70, y: 126, width: 5, height: 22, rx: 1.5, class: "rp-sim-p-f-ink" }));
    fork.appendChild(palletSvgEl("rect", { x: 70, y: 145, width: 52, height: 3, rx: 1.5, class: "rp-sim-p-f-ink" }));
    carry.appendChild(fork);
    carry.appendChild(palletSvgEl("path", { d: "M22 110 V80 q0 -4 4 -4 H62", class: "rp-sim-p-st rp-sim-p-s-ink", "stroke-width": 3 }));
    carry.appendChild(palletSvgEl("rect", { x: 8, y: 116, width: 14, height: 26, rx: 6, class: "rp-sim-p-f-bm" }));
    carry.appendChild(palletSvgEl("rect", { x: 12, y: 108, width: 56, height: 34, rx: 8, class: "rp-sim-p-f-b" }));
    carry.appendChild(palletSvgEl("rect", { x: 30, y: 100, width: 15, height: 9, rx: 3, class: "rp-sim-p-f-ink" }));
    carry.appendChild(palletSvgEl("rect", { x: 50, y: 113, width: 12, height: 9, rx: 2.5, class: "rp-sim-p-f-bs" }));
    carry.appendChild(buildPalletWheel(28, 145, 8, 3, 139, 2.4));
    carry.appendChild(buildPalletWheel(58, 146, 7, 2.6, 140.6, 2.2));
    svg.appendChild(carry);

    root.appendChild(svg);

    return {stop() { svg.setAttribute("data-pallet-motion", "static"); }};
  }

  function resetResult() {
    clearPallet();
    closeNext();
    if (nextFeedback) {
      nextFeedback.hidden = true;
      showCopy(nextFeedback, "");
    }
    globalThis.JointReceipt?.load?.(null);
    controller?.abort();
    controller = null;
    receipt = null;
    nextExpiry = null;
    if (expiryAction) expiryAction.hidden = true;
    download.hidden = true;
    result.hidden = true;
    impactPanel.hidden = true;
    constraintPanel.hidden = true;
    fitPanel.hidden = true;
    expiry.removeAttribute("aria-invalid");
    expiry.removeAttribute("aria-describedby");
    showCopy(status, "");
    submit.removeAttribute("aria-disabled");
    showOrigin();
  }

  function load(payload, options) {
    resetResult();
    origin = options?.origin === "monday" ? "monday" : null;
    context = null;
    suggested = null;
    draftScope = null;
    showOrigin();
    updateDraftControls(false, false);
    panel.hidden = true;
    panel.open = false;
    element("comparison").open = true;  // inside the receipt tool, the comparison is content: loads open
    if (shortcut) shortcut.hidden = true;
    if (payload?.editable_receipt_available !== true) return;

    const minimum = payload.scenarios.find((item) => item.id === "minimum_receipt")?.simulation;
    const lot = minimum?.proposal?.lot;
    const announced = payload.native_lead?.quantity;
    if (!lot || !Number.isSafeInteger(announced) || announced < lot.quantity
      || !Array.isArray(minimum.protected_order_ids)) return;
    context = payload;
    quantity.max = announced;
    arrival.min = payload.as_of;
    suggested = { quantity: lot.quantity, arrival: lot.available_on, expiry: lot.expires_on };
    draftScope = draftIdentity(payload);
    const saved = readDraft();
    setReceiptValues(saved || suggested);
    updateDraftControls(Boolean(saved), Boolean(saved));
    showOrigin();
    panel.hidden = false;
    if (shortcut) shortcut.hidden = false;
  }

  shortcut?.addEventListener("click", () => {
    if (!context || panel.hidden) return;
    panel.open = true;
    quantity.focus();
  });

  const digest = /^[a-f0-9]{64}$/;
  const validCounts = (numbers) =>
    numbers.every((value) => Number.isSafeInteger(value) && value >= 0);

  // The purchase context the server fingerprints (inbound_recovery.CONTEXT_FIELDS). An edited simulation must repeat
  // the context that was verified when the page loaded: same fields present, same values, key order aside. Only
  // scenario.inputs may differ, and those are checked against the request below.
  const contextFields = ["order_id", "sku", "ship_by", "expiry_cutoff_exclusive", "as_of", "snapshot_sha256",
    "deficit_units", "native_lead"];

  function sameContext(data, source) {
    return Boolean(data) && typeof data === "object" && contextFields.every((key) =>
      Object.hasOwn(source, key) === Object.hasOwn(data, key)
      && (!Object.hasOwn(source, key) || sameData(source[key], data[key])));
  }

  // Use the shipment in the verified context, never a ranked alternative.
  // Keep the generic instruction for labels that cannot be shown unambiguously.
  function shipmentSupplier(lead) {
    const {supplier_id: id, supplier_name: name} = lead;
    if (typeof id !== "string" || id.length > 40 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ||
        typeof name !== "string" || !name || name.length > 60 || name.trim() !== name ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>{}]|\s{2}/u.test(name)) return null;
    return `${name} (${id})`;
  }

  function expectedProposal(request, source) {
    if (request.quantity === 0) return {kind: "reallocate"};
    const lead = source?.native_lead;
    if (!lead || typeof lead.shipment_id !== "string" || !lead.shipment_id
      || typeof lead.purchase_order_id !== "string" || !lead.purchase_order_id
      || typeof source.order_id !== "string" || !source.order_id
      || typeof source.sku !== "string" || !source.sku) return null;
    return {
      kind: "confirmed_receipt",
      evidence_ref: `hypothetical:${lead.shipment_id}:${lead.purchase_order_id}:operator_receipt`,
      lot: {
        id: `hypothetical:${source.order_id}:operator_receipt`,
        sku: source.sku,
        quantity: request.quantity,
        available_on: request.arrival,
        expires_on: request.expiry,
      },
    };
  }

  function inspect(data, request, source) {
    const scenario = data?.scenario;
    const sim = scenario?.simulation;
    const expected = source.scenarios.find((item) => item.id === "minimum_receipt").simulation;
    const proposal = expectedProposal(request, source);
    if (data?.order_id !== request.order_id || !sameContext(data, source) || data.evidence_sha256 !== source.evidence_sha256
      || data.snapshot_sha256 !== source.snapshot_sha256 || scenario?.id !== "operator_receipt"
      || scenario.origin !== "hypothetical_receipt" || !digest.test(scenario.inputs_sha256)
      || ["quantity", "arrival", "expiry"].some((field) => request[field] !== scenario.inputs?.[field])
      || sim?.mode !== "simulation" || sim.order_id !== request.order_id
      || sim.snapshot_sha256 !== data.snapshot_sha256
      || sim.reference_plan_sha256 !== expected.reference_plan_sha256 || !digest.test(sim.simulation_sha256)
      || !proposal || !sameData(sim.proposal, proposal)
      || !Array.isArray(sim.violations) || sim.violations.length
      || !["recoverable", "blocked"].includes(sim.status)
      || typeof sim.reason !== "string" || sim.after?.target_complete !== (sim.status === "recoverable")
      || !Array.isArray(sim.protected_order_ids) || sim.protected_order_ids.length !== expected.protected_order_ids.length
      || sim.protected_order_ids.some((id, index) => id !== expected.protected_order_ids[index])) {
      throw new Error("The simulation could not be verified for this order and input.");
    }
    return sim;
  }

  const targetMessages = {
    recovered: "Only the proposed plan covers this basket.",
    "fefo-only": "Only FEFO would cover this basket.",
    both: "The proposed plan and FEFO each cover this basket in simulation.",
    neither: "Neither plan covers this basket.",
  };

  function showDelta(element, delta, total) {
    const message = delta > 0 ? "{total}, which is {count} more than FEFO."
      : delta < 0 ? "{total}, which is {count} fewer than FEFO." : "{total}, the same as FEFO.";
    showCopy(element, message, {total, count: Math.abs(delta)});
  }

  // The intersection comes from the verified exclusive sets, never from protected reservations.
  function tieSwap(sim, comparison, impact) {
    const total = sim.after.complete_orders;
    if (total !== sim.same_input_fefo.complete_orders) return null;
    const alt = impact.alternative_only;
    const fefo = impact.fefo_only;
    const count = alt.length;
    const inAlt = alt.some((row) => row.order_id === sim.order_id);
    if (!Number.isSafeInteger(total) || count !== fefo.length || count > total
      || fefo.some((row) => row.order_id === sim.order_id) || inAlt !== (comparison.targetStatus === "recovered")
      || ![...alt, ...fefo].every((row) => uuidPattern.test(row.order_id))) {
      throw new Error("The dispatch comparison could not be verified for this simulation.");
    }
    return count ? {total, shared: total - count, count} : null;
  }

  // inspectImpact has already checked the IDs and sorted ISO days on each side.
  // State a deadline trade only when every FEFO-only order is due before every
  // proposal-only order. Mixed dates also require the impact digest.
  // Common orders must include all protected reservations plus a shared target.
  function tradeByDate(sim, comparison, impact, impactVerified) {
    const total = sim.after?.complete_orders;
    const fefo = sim.same_input_fefo?.complete_orders;
    const added = impact?.alternative_only;
    const lost = impact?.fefo_only;
    if (sim.status !== "recoverable" || !Number.isSafeInteger(total) || !Number.isSafeInteger(fefo)
      || fefo < 0 || total <= fefo || !Array.isArray(added) || !Array.isArray(lost)
      || !added.length || !lost.length) return null;
    const gain = total - fefo;
    const rows = [...added, ...lost];
    const ids = new Set(rows.map((row) => row?.order_id));
    const protectedIds = sim.protected_order_ids;
    if (!Array.isArray(protectedIds) || !protectedIds.every((id) => typeof id === "string" && uuidPattern.test(id))) {
      return null;
    }
    const reserved = new Set(protectedIds);
    const shared = total - added.length;
    const sharedTarget = comparison?.targetStatus === "both" ? 1 : 0;
    if (reserved.size !== protectedIds.length || reserved.has(sim.order_id)
      || reserved.size + sharedTarget > shared) return null;
    const addedDate = added[0].ship_by;
    const lostDate = lost[lost.length - 1].ship_by;
    if (comparison?.coverageDelta !== gain || added.length - lost.length !== gain || added.length > total
      || lost.length > fefo || ids.size !== rows.length
      || !rows.every((row) => uuidPattern.test(row?.order_id) && !reserved.has(row.order_id))
      || !canonicalDate(addedDate) || !canonicalDate(lostDate) || lostDate >= addedDate
      || lost.some((row) => row.order_id === sim.order_id)
      || added.some((row) => row.order_id === sim.order_id) !== (comparison.targetStatus === "recovered")) return null;
    const counts = {total, fefo, gain, added: added.length, lost: lost.length};
    const mixed = added[added.length - 1].ship_by !== addedDate || lost[0].ship_by !== lostDate;
    if (mixed) return impactVerified ? counts : null;
    return {...counts, addedDate, lostDate};
  }

  // A blocked receipt keeps the saved plan. FEFO with the same receipt may still complete more orders, but this is
  // only stated as a gain on other orders when the simulation itself proves it, with no order ids needed:
  // - the plan stayed the saved plan (after equals before, result plan hash equals reference plan hash),
  // - every saved order is protected (protected count equals saved count, and protected lines stay fixed in FEFO),
  // - the basket is complete on neither side,
  // - the counts agree (coverage_change_from_scenario equals FEFO minus saved, no comparison vs FEFO when blocked).
  // Any doubt keeps the existing sentence. Nothing is applied or released.
  function fefoOpportunity(sim) {
    const saved = sim.after?.complete_orders;
    const fefo = sim.same_input_fefo?.complete_orders;
    const before = sim.before;
    if (sim.status !== "blocked" || !Number.isSafeInteger(saved) || !Number.isSafeInteger(fefo)
      || saved < 0 || fefo <= saved || !before || !sameData(before, sim.after)
      || sim.after.target_complete !== false || sim.same_input_fefo.target_complete !== false
      || !digest.test(sim.reference_plan_sha256) || sim.result_plan_sha256 !== sim.reference_plan_sha256
      || !Array.isArray(sim.protected_order_ids) || sim.protected_order_ids.length !== saved
      || new Set(sim.protected_order_ids).size !== saved || sim.protected_order_ids.includes(sim.order_id)
      || sim.coverage_change_from_scenario !== fefo - saved || sim.coverage_change_vs_same_input_fefo !== null
      || !Array.isArray(sim.displaced_order_ids) || sim.displaced_order_ids.length) return null;
    return {saved, fefo, extra: fefo - saved};
  }

  // Units at risk of a blocked receipt, named by base. Only when the saved plan is provably retained (after equals
  // before, result plan hash equals reference plan hash, basket incomplete, nothing displaced, no comparison
  // against FEFO) and the receipt has a positive quantity: the saved figure is then the plan without this receipt
  // and the FEFO figure uses it. No difference is computed and no order advantage is required.
  function retainedRisk(sim) {
    const saved = sim.after?.remaining_at_risk;
    const fefo = sim.same_input_fefo?.remaining_at_risk;
    const units = sim.proposal?.lot?.quantity;
    if (sim.status !== "blocked" || sim.proposal?.kind !== "confirmed_receipt"
      || !Number.isSafeInteger(units) || units <= 0
      || !Number.isSafeInteger(saved) || saved < 0 || !Number.isSafeInteger(fefo) || fefo < 0
      || !sim.before || !sameData(sim.before, sim.after) || sim.after.target_complete !== false
      || !digest.test(sim.reference_plan_sha256) || sim.result_plan_sha256 !== sim.reference_plan_sha256
      || sim.coverage_change_vs_same_input_fefo !== null
      || !Array.isArray(sim.displaced_order_ids) || sim.displaced_order_ids.length) return null;
    return {saved, fefo};
  }

  function showComparison(sim, comparison, impact, impactVerified) {
    showCopy(element("target-summary"), targetMessages[comparison.targetStatus]);
    if (sim.status === "blocked") {
      const opportunity = fefoOpportunity(sim);
      if (opportunity) {
        showCopy(element("orders-summary"),
          "Saved: {saved}. With this receipt, FEFO could cover {fefo} (+{extra} on other orders).", opportunity);
      } else {
        showCopy(element("orders-summary"), "Saved plan: {saved}. FEFO with this receipt: {fefo}.",
          {saved: sim.after.complete_orders, fefo: sim.same_input_fefo.complete_orders});
      }
      const risk = retainedRisk(sim);
      if (risk) showCopy(element("risk-summary"), "Without this receipt: {saved}. FEFO with it: {fefo}.", risk);
      else {
        showCopy(element("risk-summary"), "Saved plan: {saved}. FEFO with this receipt: {fefo}.",
          {saved: sim.after.remaining_at_risk, fefo: sim.same_input_fefo.remaining_at_risk});
      }
      return;
    }
    const swap = tieSwap(sim, comparison, impact);
    const trade = swap ? null : tradeByDate(sim, comparison, impact, impactVerified);
    if (swap) showCopy(element("orders-summary"), "{total} each. {shared} in common, {count} only in the proposal and {count} only in FEFO.", swap);
    else if (trade && !trade.addedDate) {
      showCopy(element("orders-summary"),
        "{total} vs {fefo} FEFO (+{gain}). Proposal only · {added}. FEFO only · {lost} due earlier.", trade);
    } else if (trade) {
      // Keep the day together at 200% text zoom. The proof and order details retain ASCII ISO dates.
      const displayDay = (day) => day.replace(/-/g, "\u2011");
      showCopy(element("orders-summary"),
        "{total} vs {fefo} FEFO (+{gain}). Proposal only · {added} on {addedDate}. FEFO only · {lost} on {lostDate}.",
        {...trade, addedDate: displayDay(trade.addedDate), lostDate: displayDay(trade.lostDate)});
    } else showDelta(element("orders-summary"), comparison.coverageDelta, sim.after.complete_orders);
    showDelta(element("risk-summary"), comparison.riskDelta, sim.after.remaining_at_risk);
  }

  function canonicalDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function suggestExpiry(cutoff) {
    if (!expiryAction || !expiryCopy || !expiryButton || !canonicalDate(cutoff)) return;
    const nextDay = new Date(cutoff + "T00:00:00Z");
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const next = nextDay.toISOString().slice(0, 10);
    if (!canonicalDate(next)) return;
    nextExpiry = next;
    showCopy(expiryCopy, "Earliest date past the shelf-life cutoff: {date}. Run a simulation to check this receipt.",
      {date: next});
    expiryAction.hidden = false;
  }

  function matchingRows(rows, orderIds) {
    if (!Array.isArray(rows) || !Array.isArray(orderIds) || rows.length !== orderIds.length) return false;
    const remaining = new Set(orderIds);
    let previous = "";
    for (const row of rows) {
      if (typeof row?.order_id !== "string" || !canonicalDate(row.ship_by) || !remaining.delete(row.order_id)) return false;
      const key = row.ship_by + " " + row.order_id;
      if (key <= previous) return false;
      previous = key;
    }
    return remaining.size === 0;
  }

  function inspectImpact(scenario, simulation) {
    const impact = scenario.dispatch_impact;
    if (simulation.status === "blocked" && !Object.hasOwn(scenario, "dispatch_impact")
      && !Object.hasOwn(scenario, "dispatch_impact_sha256")) return null;
    if (simulation.status !== "recoverable" || impact?.scenario_id !== "operator_receipt"
      || !digest.test(scenario.dispatch_impact_sha256)
      || impact.protected_count !== simulation.protected_order_ids.length
      || !matchingRows(impact.alternative_only, simulation.covered_by_candidate_only)
      || !matchingRows(impact.fefo_only, simulation.covered_by_same_input_fefo_only)) {
      throw new Error("The dispatch comparison could not be verified for this simulation.");
    }
    // An order cannot be exclusive to both plans, even if both supporting lists repeat the error.
    const proposalOnly = new Set(simulation.covered_by_candidate_only);
    const other = simulation.covered_by_same_input_fefo_only;
    if (other.some((id) => proposalOnly.has(id))
      || ((proposalOnly.size || other.length)
        && proposalOnly.size - other.length !== simulation.after.complete_orders - simulation.same_input_fefo.complete_orders)) {
      throw new Error("The dispatch comparison could not be verified for this simulation.");
    }
    return impact;
  }

  function inspectConstraint(scenario, impact, source) {
    if (!Object.hasOwn(scenario, "dispatch_constraint")
      && !Object.hasOwn(scenario, "dispatch_constraint_sha256")) return null;
    const proof = scenario.dispatch_constraint;
    if (!impact || proof?.scenario_id !== "operator_receipt" || !digest.test(scenario.dispatch_constraint_sha256)
      || typeof proof.sku !== "string" || !proof.sku || proof.sku.trim() !== proof.sku
      || !validCounts([proof.demand_units, proof.capacity_upper_bound, proof.cohort_order_count])
      || proof.capacity_upper_bound >= proof.demand_units || proof.cohort_order_count < 1
      || proof.cohort_order_count > proof.demand_units
      || !canonicalDate(proof.ship_by_through) || proof.ship_by_through < source.as_of
      || proof.ship_by_through > source.ship_by) {
      throw new Error("The eligible-stock comparison could not be verified for this simulation.");
    }
    return proof;
  }

  function inspectIngredientFit(scenario, impact, sim, source) {
    if (!Object.hasOwn(scenario, "ingredient_fit") && !Object.hasOwn(scenario, "ingredient_fit_sha256")) return null;
    const fit = scenario.ingredient_fit;
    const requiredFields = ["required_units", "assignable_units", "shortfall_units"];
    let lastSku = "";
    const matchingIngredient = (row) => {
      if (typeof row?.sku !== "string" || row.sku <= lastSku || row.sku.trim() !== row.sku
        || !validCounts(requiredFields.map((key) => row[key])) || row.shortfall_units < 1
        || row.required_units - row.assignable_units !== row.shortfall_units
        || !canonicalDate(row.first_short_date) || row.first_short_date < source.as_of
        || row.first_short_date > source.ship_by) return false;
      lastSku = row.sku;
      return true;
    };
    if (!impact || fit?.scenario_id !== "operator_receipt" || !digest.test(scenario.ingredient_fit_sha256)
      || fit.protected_count !== impact.protected_count || !Number.isSafeInteger(fit.cohort_order_count)
      || fit.cohort_order_count < 1 || fit.cohort_order_count > sim.same_input_fefo.complete_orders - impact.protected_count + 1
      || !Array.isArray(fit.ingredients) || !fit.ingredients.length || !fit.ingredients.every(matchingIngredient)) {
      throw new Error("The ingredient shortages could not be verified for this simulation.");
    }
    return fit;
  }

  function renderIngredientFit(fit) {
    if (!fit) return;
    const count = fit.cohort_order_count;
    showCopy(document.getElementById("editable-ingredient-fit-summary"), count === 1
      ? "This basket is the only order in this group. These ingredients have shortages after existing reservations."
      : "This basket and earlier FEFO deadlines make up {count} orders. These ingredients have shortages after existing reservations.", {count});
    const list = document.getElementById("editable-ingredient-fit-list");
    list.replaceChildren();
    for (const row of fit.ingredients) {
      const item = document.createElement("li");
      const sku = document.createElement("strong");
      sku.textContent = row.sku;
      const details = document.createElement("span");
      showCopy(details, row.shortfall_units === 1
        ? "{available} of {required} units fit the deadlines. {shortfall} unit short. First shortage by {date}."
        : "{available} of {required} units fit the deadlines. {shortfall} units short. First shortage by {date}.", {
        available: row.assignable_units,
        required: row.required_units,
        shortfall: row.shortfall_units,
        date: row.first_short_date,
      });
      item.append(sku, " · ", details);
      list.appendChild(item);
    }
    fitPanel.hidden = false;
  }

  function renderConstraint(proof) {
    if (!proof) return;
    const count = proof.cohort_order_count;
    showCopy(dispatch("constraint-summary"), count === 1
      ? "The order due through {date} needs {units} units of {sku}. At most {capacity} units are eligible after existing reservations."
      : "Among this basket and earlier orders covered by FEFO, {count} orders due through {date} need {units} units of {sku}. At most {capacity} units are eligible after existing reservations.", {
      count,
      date: proof.ship_by_through,
      units: proof.demand_units,
      sku: proof.sku,
      capacity: proof.capacity_upper_bound,
    });
    const gap = proof.demand_units - proof.capacity_upper_bound;
    showCopy(dispatch("constraint-gap"), gap === 1
      ? "Meeting those deadlines together requires at least {count} more eligible unit."
      : "Meeting those deadlines together requires at least {count} more eligible units.", {count: gap});
    constraintPanel.hidden = false;
  }

  function describeGroup(name, rows) {
    const summary = dispatch(name + "-summary");
    const list = dispatch(name + "-list");
    const first = rows[0];
    showCopy(summary, first
      ? (rows.length === 1 ? "{count} order. Earliest due {date}." : "{count} orders. Earliest due {date}.")
      : "No orders in this group.", {count: rows.length, date: first?.ship_by});
    list.replaceChildren();
    for (const {order_id, ship_by} of rows) {
      const item = document.createElement("li");
      item.textContent = ship_by + " · " + order_id;
      list.appendChild(item);
    }
  }

  function renderImpact(impact) {
    if (!impact) return;
    const {alternative_only: alternative, fefo_only: fefo} = impact;
    describeGroup("alt", alternative);
    describeGroup("fefo", fefo);
    const firstAlternative = alternative[0]?.ship_by;
    const earlier = firstAlternative ? fefo.filter((row) => row.ship_by < firstAlternative).length : 0;
    let summary = "Compare which orders each plan covers before changing priorities.";
    if (earlier) {
      summary = earlier === 1
        ? "FEFO covers {count} order due before the first order covered only by the alternative."
        : "FEFO covers {count} orders due before the first order covered only by the alternative.";
    } else if (!alternative.length && !fefo.length) {
      summary = "Both plans cover the same orders under this receipt.";
    }
    showCopy(dispatch("impact-summary"), summary, {count: earlier});
    const details = impactPanel.querySelector(".editable-dispatch-details");
    details.hidden = !alternative.length && !fefo.length;
    details.open = !details.hidden;  // no nested fold inside the receipt result
    impactPanel.hidden = false;
  }

  form.addEventListener("input", () => {
    showCivilDates();
    markFieldsSeen();
    resetResult();
    updateDraft();
  });
  // Some date pickers report only on change. A real change is an edit like input: the old result, download and
  // any pending reply go, and the draft follows. A change that repeats the values already seen does nothing.
  form.addEventListener("change", () => {
    showCivilDates();
    if (!fieldsChanged()) return;
    markFieldsSeen();
    resetResult();
    updateDraft();
  });
  // A language switch rewrites only the two civil dates, never the simulation or its result.
  document.addEventListener?.("holidayrush:languagechange", showCivilDates);
  // After reading a tall summary, a partly visible reset button may remain behind the sticky header on Tab.
  draftReset?.addEventListener("focus", () => {
    if (!draftReset.matches(":focus-visible")) return;
    const header = document.querySelector("header.topbar")?.getBoundingClientRect().bottom;
    if (header > 0) {
      const offset = draftReset.getBoundingClientRect().top - header - 8;
      if (offset < 0) window.scrollBy({top: offset, behavior: "instant"});
    }
  });
  draftReset?.addEventListener("click", () => {
    if (!suggested) return;
    resetResult();
    setReceiptValues(suggested);
    quantity.focus();
    updateDraft();
  });
  expiryButton?.addEventListener("click", () => {
    if (!context || !nextExpiry) return;
    const date = nextExpiry;
    resetResult();
    expiry.value = date;
    showCivilDates();
    markFieldsSeen();
    updateDraft();
    showCopy(status, "Keep this basket on hold. Expiry updated to {date}. Run the simulation to check this receipt.",
      {date});
    expiry.focus();
  });
  // A user who stayed on Submit should see the result without losing the control behind a sticky header.
  function revealSummary(startY, end = element("risk-summary")) {
    if (startY == null || document.activeElement !== submit || window.scrollY !== startY) return;
    const header = document.querySelector("header.topbar")?.getBoundingClientRect().bottom || 0;
    const footer = document.querySelector(".rp-tabbar")?.getBoundingClientRect().height || 0;
    const room = submit.getBoundingClientRect().top - header - 8;
    const hidden = end.getBoundingClientRect().bottom - window.innerHeight + footer + 12;
    // Leave room below for a next-basket offer that may arrive later, without a second scroll.
    if (room > 0 && hidden > 0) window.scrollBy({top: room, behavior: "instant"});
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const animate = userActivated && event.isTrusted && event.submitter === submit;
    userActivated = false;
    if (!context || controller || !form.reportValidity()) return;
    resetResult();
    if (expiry.valueAsNumber <= arrival.valueAsNumber) {
      showCopy(status, "Keep this basket on hold. Enter an expiry after the arrival.");
      expiry.setAttribute("aria-invalid", "true");
      expiry.setAttribute("aria-describedby", status.id);
      expiry.focus();
      return;
    }
    const source = context;
    const request = {
      order_id: source.order_id,
      quantity: quantity.valueAsNumber,
      arrival: arrival.value,
      expiry: expiry.value,
    };
    const startY = document.activeElement === submit && typeof window !== "undefined" ? window.scrollY : null;
    const pending = new AbortController();
    controller = pending;
    submit.setAttribute("aria-disabled", "true");
    showCopy(status, "Keep this basket on hold. Checking this receipt against the saved plan…");
    try {
      const response = await fetch("/api/rehearse-receipt", {
        method: "POST",
        headers: {"Content-Type": "application/json", Accept: "application/json"},
        body: JSON.stringify(request),
        signal: pending.signal,
      });
      const data = await response.json();
      if (controller !== pending) return;
      if (!response.ok) {
        if (response.status === 503 && data.status === "receipt_simulation_busy") {
          throw new Error("Simulations are busy. Your values are still here. Try again in a moment.");
        }
        if (data.status === "invalid_receipt") {
          if (request.arrival < source.as_of) throw new Error("Enter an arrival on or after the snapshot date.");
          if (request.expiry <= request.arrival) throw new Error("Enter an expiry after the arrival.");
          throw new Error("Check the receipt quantities and dates, then try again.");
        }
        throw new Error("This simulation is unavailable. Try again.");
      }
      const sim = inspect(data, request, source);
      let verified = false;
      const hasWebCrypto = Boolean(globalThis.crypto?.subtle);
      const matchesDigest = globalThis.RecoveryQuantity?.matchesDigest;
      if (hasWebCrypto && typeof matchesDigest !== "function") {
        throw new Error("The simulation could not be verified for this order and input.");
      }
      if (typeof matchesDigest === "function") {
        const {simulation_sha256: simHash, ...simBody} = sim;
        const simOk = await matchesDigest(simBody, simHash, globalThis.crypto);
        if (controller !== pending) return;
        if (simOk === false || (hasWebCrypto && simOk !== true)) {
          throw new Error("The simulation could not be verified for this order and input.");
        }
        const inputsBody = {
          order_id: data.order_id,
          evidence_sha256: data.evidence_sha256,
          inputs: data.scenario.inputs,
        };
        const inputsOk = await matchesDigest(inputsBody, data.scenario.inputs_sha256, globalThis.crypto);
        if (controller !== pending) return;
        verified = hasWebCrypto && simOk === true && inputsOk === true;
        if (inputsOk === false || (hasWebCrypto && inputsOk !== true)) {
          throw new Error("The simulation could not be verified for this order and input.");
        }
      }
      const comparison = globalThis.RecoveryQuantity?.summarizeRecovery(sim);
      // The labelled quantity is the one this verified request carried, zero included.
      if (!Number.isSafeInteger(request.quantity) || request.quantity < 0) {
        throw new Error("The simulation could not be verified for this order and input.");
      }
      if (!comparison) throw new Error("The simulation could not be verified for this order and input.");
      const impact = inspectImpact(data.scenario, sim);
      // Match operator_dispatch_impact_sha256 before displaying deadlines or
      // offering a download. The simulation digest alone does not cover them.
      const impactVerified = verified && impact !== null;
      if (impactVerified) {
        const impactOk = await matchesDigest(
          {simulation_sha256: sim.simulation_sha256, dispatch_impact: impact},
          data.scenario.dispatch_impact_sha256, globalThis.crypto);
        if (controller !== pending) return;
        if (impactOk !== true) {
          throw new Error("The dispatch comparison could not be verified for this simulation.");
        }
      }
      const constraint = inspectConstraint(data.scenario, impact, source);
      const fit = inspectIngredientFit(data.scenario, impact, sim, source);
      const complete = sim.status === "recoverable";
      let decision = sim.reason;
      if (complete) {
        decision = "Keep this basket on hold. The simulated receipt covers it. Verify the physical lot and its expiry before dispatch.";
      } else if (request.quantity > 0 && request.arrival > source.ship_by) {
        decision = "Keep this basket on hold. This receipt arrives after the ship date.";
      } else if (request.quantity > 0 && request.expiry <= source.expiry_cutoff_exclusive) {
        decision = "Keep this basket on hold. This lot expires too soon for this basket.";
        if (canonicalDate(source.ship_by)) suggestExpiry(source.expiry_cutoff_exclusive);
      } else {
        decision = "Keep this basket on hold. " + decision;
      }
      showComparison(sim, comparison, impact, impactVerified);
      showCopy(element("decision"), decision);
      showCopy(element("plan"), complete ? "{count} complete orders" : "{count} complete orders in the saved plan",
        {count: sim.after.complete_orders});
      showCopy(element("fefo"), "{count} complete orders with the same receipt",
        {count: sim.same_input_fefo.complete_orders});
      const retained = retainedRisk(sim);
      if (retained) showCopy(element("risk"), "Without this receipt: {saved}. FEFO with it: {fefo}.", retained);
      else {
        showCopy(element("risk"), "{count} units at risk, compared with {fefo} under FEFO", {
          count: sim.after.remaining_at_risk,
          fefo: sim.same_input_fefo.remaining_at_risk,
        });
      }
      element("protected").textContent = String(sim.protected_order_ids.length);
      renderImpact(impact);
      renderConstraint(constraint);
      renderIngredientFit(fit);
      let jointAvailable = false;
      if (data.joint_receipt_option && typeof globalThis.JointReceipt?.load !== "function") {
        document.getElementById("recovery-module-status").hidden = false;
      } else {
        jointAvailable = globalThis.JointReceipt?.load?.(data, source) === true;
      }
      const {joint_receipt_option, ...primaryReceipt} = data;
      receipt = joint_receipt_option ? primaryReceipt : data;
      showOrigin(request.quantity, jointAvailable);
      result.hidden = false;
      download.hidden = false;
      showCopy(status, decision);
      if (animate && receiptScope && controller === pending && context === source && panel.open &&
          quantity.valueAsNumber === request.quantity && arrival.value === request.arrival &&
          expiry.value === request.expiry && palletEligible(sim, request, source, verified)) {
        showPallet(request.quantity);
      }
      // inspect already bound the SKU and shipment to this request. Only compare
      // the planned delivery with an eligible lot on that same date.
      const lead = source.native_lead;
      if (receiptScope && verified && lead?.shelf_life_verified === false &&
          Number.isSafeInteger(lead.quantity) && request.quantity > 0 && request.quantity < lead.quantity &&
          request.arrival === lead.eta && request.arrival >= source.as_of && request.arrival <= source.ship_by &&
          request.expiry > source.expiry_cutoff_exclusive && canonicalDate(source.expiry_cutoff_exclusive)) {
        const supplier = shipmentSupplier(lead);
        const values = {qty: request.quantity, expected: lead.quantity, gap: lead.quantity - request.quantity};
        if (supplier) {
          showCopy(receiptScope, "Simulation · {qty} of {expected} units planned. Confirm the remaining {gap} with {supplier}. Stock unchanged.",
            {...values, supplier});
        } else {
          showCopy(receiptScope, "Simulation · {qty} of {expected} units planned. Confirm the remaining {gap} with the supplier. Stock unchanged.",
            values);
        }
      }
      revealSummary(startY);
      if (complete && origin === "monday") void offerNext(checkRecord(receipt));
    } catch (error) {
      if (controller === pending) {
        const message = error instanceof TypeError || error instanceof SyntaxError
          ? "This simulation is unavailable. Try again." : error.message;
        showCopy(status, "Keep this basket on hold. " + message);
        revealSummary(startY, status);
      }
    } finally {
      if (controller === pending) {
        controller = null;
        submit.removeAttribute("aria-disabled");
      }
    }
  });

  nextButton?.addEventListener("click", async () => {
    const held = nextBound;
    if (!held || nextRequest || nextPanel?.hidden) return;
    const token = nextToken;
    const pending = new AbortController();
    nextRequest = pending;
    nextButton.setAttribute("aria-disabled", "true");
    // go | changed (valid Monday data that differs) | unverified (failure or doubt) | null (input changed).
    let outcome = "unverified";
    try {
      const monday = await readMonday(pending.signal);
      const current = controller ? null : checkRecord(receipt);
      if (!monday || !caseIds(monday)) outcome = "unverified";
      else if (!current || !sameData(held.check, current)) outcome = null;
      else if (!sameData(held.monday, monday)) outcome = "changed";
      else if (nextCase(held.monday, held.check, current, held.sku) === held.caseId) outcome = "go";
    } catch {
      outcome = "unverified";
    } finally {
      if (nextRequest === pending) {
        nextRequest = null;
        nextButton.removeAttribute("aria-disabled");
      }
    }
    if (token !== nextToken || nextBound !== held) return;
    if (outcome === "go") {
      globalThis.location?.assign?.("/?case=" + held.caseId + "&from=monday");
      return;
    }
    closeNext();
    if (!outcome || !nextFeedback) {
      (download.hidden ? status : download).focus?.();
      return;
    }
    showCopy(nextFeedback, outcome === "changed"
      ? "Priorities changed. Review the queue in More › Monday panel."
      : "Could not verify the next basket. Check again in More › Monday panel.");
    nextFeedback.hidden = false;
    nextFeedback.focus?.();
  });
  if (typeof globalThis.addEventListener === "function") globalThis.addEventListener("pagehide", closeNext);

  download.addEventListener("click", () => {
    if (!receipt) return;
    const sha = receipt.scenario.simulation.simulation_sha256;
    const documentUrl = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2) + "\n"], {type:"application/json"}));
    const anchor = document.createElement("a");
    anchor.href = documentUrl;
    anchor.download = "holiday-rush-rehearsal-" + sha.slice(0, 12) + ".json";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(documentUrl), 1000);
  });

  globalThis.EditableReceipt = {load, civilDay};
})();
