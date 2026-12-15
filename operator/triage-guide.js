(function () {
  "use strict";

  const trigger = document.getElementById("supplier-case-link");
  const basketHeading = document.getElementById("decision-heading");
  const panel = document.getElementById("guided-receiving");
  const heading = document.getElementById("guided-receiving-heading");
  const status = document.getElementById("guided-receiving-status");
  const dates = document.getElementById("guided-receiving-dates");
  const next = document.getElementById("guided-to-simulation");
  const retry = document.getElementById("guided-retry-receiving");
  const back = document.getElementById("guided-back-to-basket");
  const tools = document.getElementById("guided-receiving-tools");
  const full = document.getElementById("guided-supplier-details");
  const matchedShipment = document.getElementById("guided-matched-shipment");
  const shortage = document.getElementById("guided-shortage-quantity");
  const deadline = document.getElementById("guided-basket-deadline");
  const cutoff = document.getElementById("guided-expiry-cutoff");
  const supplier = document.getElementById("guided-lead-supplier");
  const shipment = document.getElementById("guided-lead-shipment");
  const purchase = document.getElementById("guided-lead-purchase");
  const timeline = document.getElementById("guided-timeline");
  // The keyboard may open this optional example just above the fixed mobile bar.
  // Keep its heading and first lines together, without taking focus from the reader.
  const example = document.getElementById("pick-lock");
  example?.addEventListener("toggle", () => {
    if (example.hidden || !example.open || panel.hidden) return;
    const bar = document.querySelector(".rp-tabbar");
    const bottom = bar?.getBoundingClientRect().top || window.innerHeight;
    if (example.getBoundingClientRect().top + 180 > bottom) {
      example.querySelector("summary")?.scrollIntoView({block: "start", behavior: "instant"});
    }
  });
  const svgNs = "http://www.w3.org/2000/svg";
  const stepHash = "#guided-receiving";
  const basketHash = "#triage-main";
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const calendarDate = /^\d{4}-\d{2}-\d{2}$/;
  let request;
  let currentOrder;
  let coverage;
  let returningToBasket = false;

  // The server withholds supplier-ranked advice when its history is inconsistent. Only this exact
  // body is read as that permanent hold. Any other failure keeps the generic retry copy.
  async function supplierHistoryHeld(response) {
    if (response.status !== 409) return false;
    try {
      const body = await response.json();
      return body !== null && typeof body === "object" && !Array.isArray(body)
        && Object.keys(body).length === 1 && body.status === "supplier_history_unverified";
    } catch {
      return false;
    }
  }

  function copy(target, text, values) {
    globalThis.HolidayRushLanguage.message(target, text, values);
  }

  function orderFromTrigger() {
    const href = trigger.getAttribute("href");
    if (!href) return null;
    const url = new URL(href, location.href);
    const order = url.searchParams.get("order_id");
    return url.origin === location.origin && url.pathname === "/suppliers.html" && uuid.test(order ?? "")
      ? order : null;
  }

  // Only the exact Monday link for this basket (?case=<order>&from=monday) carries the origin forward.
  function openedFromMonday(order) {
    const params = new URLSearchParams(location.search);
    return [...params.keys()].every((key) => key === "case" || key === "from")
      && params.getAll("case").length === 1 && params.get("case") === order
      && params.getAll("from").length === 1 && params.get("from") === "monday";
  }

  // Tells the step 2 summary card how the shipment check ended.
  function setCoverageState(value) {
    if (value) panel.setAttribute("data-coverage", value);
    else panel.removeAttribute("data-coverage");
  }

  function hideResult() {
    setCoverageState("");
    dates.hidden = true;
    next.hidden = true;
    next.removeAttribute("href");
    retry.hidden = true;
    tools.hidden = true;
    tools.open = false;
    matchedShipment.hidden = true;
    [shortage, deadline, cutoff, supplier, shipment, purchase].forEach((field) => {
      field.textContent = "";
      field.removeAttribute("title");
    });
    if (timeline) {
      timeline.hidden = true;
      timeline.replaceChildren?.();
    }
  }

  function closeStep({focus = false} = {}) {
    request?.abort();
    request = null;
    currentOrder = null;
    coverage = null;
    hideResult();
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus();
  }

  function returnToBasket() {
    if (returningToBasket) return;
    if (location.hash === stepHash && history.state?.rushProofReceivingFromBasket === currentOrder) {
      returningToBasket = true;
      history.back();
      return;
    }
    if (location.hash === stepHash) history.replaceState(null, "", basketHash);
    closeStep();
    basketHeading.focus();
    // A direct link has no opener. Keep the focused question clear of the fixed navigation.
    if (blocked(basketHeading)) basketHeading.scrollIntoView?.({block: "center", behavior: "instant"});
  }

  function isDate(value) {
    if (typeof value !== "string" || !calendarDate.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }

  function matchedLead(payload) {
    const lead = payload.simulation_lead;
    if (payload.simulation_available !== true || !lead || lead.shelf_life_verified !== false ||
        !isDate(lead.eta) || lead.eta > payload.case.ship_by ||
        !Number.isInteger(lead.quantity) || lead.quantity < payload.case.required_units) return null;
    const same = ["shipment_id", "purchase_order_id", "supplier_id", "eta", "quantity"];
    return payload.shipments.find((row) =>
      same.every((field) => row[field] === lead[field]) &&
      ["shipment_id", "purchase_order_id", "supplier_id", "supplier_name"].every(
        (field) => typeof row[field] === "string" && row[field].trim()
      )
    ) ?? null;
  }

  function displayDate(value) {
    const locale = globalThis.HolidayRushLanguage.getLanguage();
    return new Intl.DateTimeFormat(locale, {dateStyle: "medium", timeZone: "UTC"}).format(new Date(value + "T00:00:00Z"));
  }

  // Record IDs stay available (tooltip and copy) but the screen shows a short, readable code.
  function shortCode(target, value) {
    target.textContent = String(value).slice(0, 8);
    target.title = String(value);
  }

  function days(from, to) {
    return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
  }

  function shortDay(value) {
    const locale = globalThis.HolidayRushLanguage.getLanguage();
    return new Intl.DateTimeFormat(locale, {month: "short", day: "numeric", timeZone: "UTC"})
      .format(new Date(value + "T00:00:00Z"));
  }

  function svg(tag, attributes, parent) {
    const node = document.createElementNS(svgNs, tag);
    for (const [name, value] of Object.entries(attributes || {})) node.setAttribute(name, String(value));
    parent?.appendChild(node);
    return node;
  }

  function label(parent, x, y, text, className, anchor = "middle") {
    const node = svg("text", {x, y, class: className, "text-anchor": anchor}, parent);
    node.textContent = text;
    return node;
  }

  // Timeline of verified dates (design explored in v0): the matched shipment, the other announced ones,
  // the ship-by date and the minimum expiry. The SVG only draws marks; every word lives in fixed HTML
  // lanes below it (facts, margin, other arrivals), so labels never collide in any language or width.
  // It only shows facts from the shipment check; nothing here says the basket can ship.
  function renderTimeline(basket, lead, shipments) {
    if (!timeline) return;
    timeline.replaceChildren?.();
    timeline.removeAttribute("data-summary");
    timeline.removeAttribute("data-caption");
    const etas = shipments.map((row) => row.eta).filter(isDate);
    if (!lead || !etas.length || days(lead.eta, basket.expiry_cutoff_exclusive) <= 0) {
      timeline.hidden = true;
      return;
    }
    const t = (key, values) => {
      const translate = globalThis.HolidayRushLanguage.text;
      const text = typeof translate === "function" ? translate(key) : key;
      return values ? text.replace(/\{(\w+)\}/g, (_, name) => values[name]) : text;
    };
    const margin = days(lead.eta, basket.ship_by);
    const others = shipments.filter((row) => row !== lead);
    const earlier = others.filter((row) => row.eta < basket.ship_by).length;
    const sameDay = others.filter((row) => row.eta === basket.ship_by).length;
    // ETAs are announcements, not arrivals: "expected", and a same-day ETA still needs confirming before dispatch.
    const values = {supplier: lead.supplier_name, eta: shortDay(lead.eta), days: margin,
      cutoff: shortDay(basket.expiry_cutoff_exclusive)};
    const summary = (margin > 0
      ? t("{supplier} is expected on {eta}, {days} days before the ship date. The lot must expire after {cutoff}.", values)
      : t("{supplier} is expected on the ship date ({eta}). Confirm it arrives before dispatch. The lot must expire after {cutoff}.", values)
    ).replace(/\.\.(?=\s|$)/g, ".");
    timeline.setAttribute("data-summary", summary);
    const captionText = [
      earlier > 0 ? t("{count} more shipments are expected before the ship date.", {count: earlier}) : "",
      sameDay > 0 ? t("{count} more are expected on the ship date.", {count: sameDay}) : "",
    ].filter(Boolean).join(" ");
    timeline.setAttribute("data-caption", captionText);

    const element = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };
    if (lead.shelf_life_verified === false) {
      timeline.appendChild(element("p", "rp-chip rp-chip-warn", t("Lot expiry to confirm")));
    }

    // Marks drawn 1:1 at the figure's width.
    const width = Math.round(Math.min(Math.max(timeline.clientWidth || 320, 260), 760));
    const height = 66;
    const axis = 42;
    const left = 18;
    const right = width - 10;
    const start = etas.reduce((min, value) => (value < min ? value : min), lead.eta);
    const span = Math.max(days(start, basket.expiry_cutoff_exclusive), 1);
    const x = (value) => left + (right - left) * (days(start, value) / (span * 1.14));
    const leadX = x(lead.eta);
    const shipX = x(basket.ship_by);
    const cutX = x(basket.expiry_cutoff_exclusive);
    const chart = svg("svg", {viewBox: `0 0 ${width} ${height}`, width, height, role: "img",
      "aria-labelledby": "guided-timeline-title", class: "rp-tl-chart"}, timeline);
    svg("title", {id: "guided-timeline-title"}, chart).textContent = summary;
    svg("rect", {x: cutX, y: axis - 20, width: right - cutX, height: 40, rx: 7, class: "rp-tl-zone rp-tl-fade"}, chart);
    svg("line", {x1: cutX, y1: axis - 24, x2: cutX, y2: axis + 22, class: "rp-tl-cut rp-tl-fade"}, chart);
    if (shipX > leadX) {
      svg("rect", {x: leadX, y: axis - 9, width: shipX - leadX, height: 18, rx: 5, class: "rp-tl-band rp-tl-fade"}, chart);
    }
    svg("line", {x1: left, y1: axis, x2: right, y2: axis, pathLength: 1, class: "rp-tl-track rp-tl-draw"}, chart);
    if (shipX > leadX) {
      svg("line", {x1: leadX, y1: axis, x2: shipX, y2: axis, pathLength: 1, class: "rp-tl-accent rp-tl-draw"}, chart);
    }
    svg("line", {x1: shipX, y1: axis - 30, x2: shipX, y2: axis + 22, class: "rp-tl-ship rp-tl-fade"}, chart);
    // Other shipments: small dots above the track, stacked when they share a date.
    const stacks = new Map();
    for (const row of others) {
      const level = stacks.get(row.eta) || 0;
      stacks.set(row.eta, level + 1);
      const cx = x(row.eta);
      const cy = axis - 15 - level * 9;
      if (level === 0) svg("line", {x1: cx, y1: cy, x2: cx, y2: axis - 4, class: "rp-tl-stem rp-tl-fade"}, chart);
      svg("circle", {cx, cy, r: 3.4, class: "rp-tl-dot rp-tl-pop"}, chart);
    }
    svg("circle", {cx: leadX, cy: axis, r: 12, class: "rp-tl-halo rp-tl-pop"}, chart);
    svg("circle", {cx: leadX, cy: axis, r: 6.5, class: "rp-tl-lead rp-tl-pop"}, chart);

    const facts = element("ul", "rp-tl-facts");
    for (const [swatch, key, value] of [
      ["lead", "Expected", shortDay(lead.eta) + " · " + t("{quantity} units", {quantity: lead.quantity})],
      ["ship", "Ship by", shortDay(basket.ship_by)],
      ["zone", "Must expire after", shortDay(basket.expiry_cutoff_exclusive)],
    ]) {
      const item = element("li", "rp-tl-fact");
      item.append(element("span", "rp-tl-swatch rp-tl-swatch-" + swatch), element("span", "rp-tl-k", t(key)),
        element("span", "rp-tl-v", value));
      item.firstChild.setAttribute("aria-hidden", "true");
      facts.appendChild(item);
    }
    timeline.appendChild(facts);
    timeline.appendChild(element("p", margin > 0 ? "rp-chip rp-chip-accent" : "rp-chip rp-chip-warn",
      margin > 0 ? t("{days} days of margin", {days: margin}) : t("Expected on the ship date")));

    const caption = element("figcaption", "rp-timeline-caption", captionText);
    caption.hidden = !captionText;
    timeline.appendChild(caption);
    timeline.hidden = false;
  }

  // The chart is an aid: if it cannot be drawn, it stays hidden and the reason is kept on the element.
  function drawTimeline(basket, lead, shipments) {
    try {
      timeline?.removeAttribute("data-timeline-error");
      renderTimeline(basket, lead, shipments);
    } catch (error) {
      if (!timeline) return;
      timeline.hidden = true;
      timeline.setAttribute("data-timeline-error", String(error?.message || error));
    }
  }

  function renderCoverage() {
    if (!coverage || panel.hidden) return;
    const basket = coverage.case;
    const lead = matchedLead(coverage);
    shortage.textContent = new Intl.NumberFormat(globalThis.HolidayRushLanguage.getLanguage())
      .format(basket.required_units);
    deadline.textContent = displayDate(basket.ship_by);
    cutoff.textContent = displayDate(basket.expiry_cutoff_exclusive);
    tools.hidden = false;
    copy(dates, "Ship by {ship}. The arriving lot must expire after {cutoff}.", {
      ship: deadline.textContent, cutoff: cutoff.textContent,
    });
    dates.hidden = false;
    if (!lead) {
      copy(status, "No announced shipment can be simulated for this shortage. Step 3 is unavailable. Ask the supplier to confirm enough units can arrive by the ship date.");
      setCoverageState("no-lead");
      return;
    }
    supplier.textContent = lead.supplier_name;
    shortCode(shipment, lead.shipment_id);
    shortCode(purchase, lead.purchase_order_id);
    drawTimeline(basket, lead, coverage.shipments.filter((row) =>
      isDate(row?.eta) && row.eta <= basket.ship_by && Number.isInteger(row.quantity)));
    matchedShipment.hidden = false;
    copy(status, lead.eta === basket.ship_by
      ? "{supplier} expects to deliver {quantity} units on the ship date ({eta}). Confirm it can arrive before dispatch. Step 3 tests this assumption."
      : "{supplier} expects to deliver {quantity} units on {eta}. Test how this receipt would affect the basket.", {
      supplier: lead.supplier_name, quantity: lead.quantity, eta: displayDate(lead.eta),
    });
    const destination = new URLSearchParams({order_id: currentOrder, from: "receiving"});
    if (openedFromMonday(currentOrder)) destination.set("origin", "monday");
    next.href = "/recovery.html?" + destination + "#guided-recovery";
    next.hidden = false;
    setCoverageState("ready");
  }

  async function openStep(order, moveFocus) {
    if (panel.hidden) {
      const why = document.getElementById("btn-show-why");
      if (why.getAttribute("aria-expanded") === "true") why.click();
    }
    request?.abort();
    const active = new AbortController();
    request = active;
    currentOrder = order;
    coverage = null;
    hideResult();
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    full.href = "/suppliers.html?" + new URLSearchParams({order_id: order, from: "receiving"}) + "#suppliers-main";
    if (moveFocus) heading.focus();
    copy(status, "Checking shipments for this basket…");

    const timeout = setTimeout(() => active.abort(), 10000);
    let held = false;
    try {
      const response = await fetch("/api/supplier-coverage?" + new URLSearchParams({order_id: order}), {
        cache: "no-store", signal: active.signal,
      });
      if (!response.ok) {
        held = await supplierHistoryHeld(response);
        throw new Error("Supplier coverage was unavailable.");
      }
      const payload = await response.json();
      if (request !== active) return;
      const basket = payload?.case;
      if (basket?.order_id !== order || basket.release_allowed !== false ||
          !isDate(basket.ship_by) || !isDate(basket.expiry_cutoff_exclusive) ||
          !Number.isInteger(basket.required_units) || basket.required_units < 1 ||
          !Array.isArray(payload.shipments) || payload.shipments.some((row) => row?.shelf_life_verified !== false)) {
        throw new Error("Supplier coverage does not match the held basket.");
      }
      coverage = payload;
      renderCoverage();
    } catch {
      if (request !== active) return;
      copy(status, held
        ? "Supplier history could not be verified. Keep this basket on hold and ask the planner to check delivery records."
        : "The shipment check could not be verified. Retry or return to the basket.");
      retry.hidden = false;
      setCoverageState("failed");
    } finally {
      clearTimeout(timeout);
    }
  }

  function isReceivingRoute(order) {
    const requestedOrder = new URLSearchParams(location.search).get("case");
    return order && location.hash === stepHash && (requestedOrder === null || requestedOrder === order);
  }

  function syncStepLink() {
    const order = orderFromTrigger();
    if (currentOrder && currentOrder !== order) {
      if (order && location.hash === stepHash && history.state?.rushProofReceivingFromBasket === currentOrder) {
        history.replaceState(null, "", basketHash);
      }
      closeStep();
    }
    if (!order) {
      basketHeading.removeAttribute("aria-describedby");
      trigger.removeAttribute("aria-controls");
      trigger.removeAttribute("aria-expanded");
      copy(trigger, "Check inbound supply for this case");
      return;
    }
    basketHeading.setAttribute("aria-describedby", "guided-decision-step");
    trigger.setAttribute("aria-controls", panel.id);
    trigger.setAttribute("aria-expanded", String(!panel.hidden));
    copy(trigger, "Next: incoming stock");
    if (isReceivingRoute(order) && panel.hidden) openStep(order, true);
  }

  trigger.addEventListener("click", (event) => {
    if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const order = orderFromTrigger();
    if (!order) return;
    event.preventDefault();
    if (currentOrder === order && !panel.hidden) {
      heading.focus();
      return;
    }
    if (location.hash !== stepHash) {
      history.pushState({...history.state, rushProofReceivingFromBasket: order}, "", stepHash);
    }
    openStep(order, true);
  });
  retry.addEventListener("click", () => {
    if (currentOrder) openStep(currentOrder, true);
  });
  back.addEventListener("click", returnToBasket);

  // Back to the basket through history (the button or the browser): the opener gets focus in popstate, but the
  // browser may still apply the #triage-main fragment afterwards and move focus there. For the next two frames
  // that focus goes back to the opener, only while the same order and route stay, the step is closed and no one
  // has acted or moved focus elsewhere. No timer, no extra history entry, no page-level scroll.
  let returnFocus = null;
  function stillReturning(pending) {
    return returnFocus === pending && panel.hidden && !trigger.hidden && location.hash !== stepHash
      && location.pathname + location.search === pending.route && orderFromTrigger() === pending.order;
  }
  function blocked(node) {
    const box = node.getBoundingClientRect?.();
    if (!box) return false;
    const edge = (selector, side) => {
      const bar = document.querySelector?.(selector)?.getBoundingClientRect?.();
      return bar && bar.height > 0 ? bar[side] : null;
    };
    const top = Math.max(0, edge(".topbar", "bottom") ?? 0);
    const bottom = Math.min(window.innerHeight || Infinity, edge(".rp-tabbar", "top") ?? Infinity);
    return box.top < top || box.bottom > bottom;
  }
  function reclaimFocus(pending) {
    if (!stillReturning(pending)) return;
    const active = document.activeElement;
    if (active === trigger) {
      // Already focused, but a restored scroll position can leave it under a fixed bar.
      if (blocked(trigger)) trigger.scrollIntoView?.({block: "nearest"});
      return;
    }
    if (active && active !== document.body && active !== document.getElementById("triage-main")) {
      returnFocus = null;
      return;
    }
    trigger.focus();
  }
  function keepReturnFocus(order) {
    const frame = globalThis.requestAnimationFrame;
    if (typeof frame !== "function") return;
    const pending = {order, route: location.pathname + location.search};
    returnFocus = pending;
    frame(() => {
      reclaimFocus(pending);
      frame(() => {
        reclaimFocus(pending);
        if (returnFocus === pending) returnFocus = null;
      });
    });
  }
  document.addEventListener("focusin", (event) => {
    if (returnFocus && event.target === document.getElementById("triage-main")) reclaimFocus(returnFocus);
  });
  // The reader acting first always wins.
  document.addEventListener("keydown", () => { returnFocus = null; }, true);
  document.addEventListener("pointerdown", () => { returnFocus = null; }, true);

  window.addEventListener("popstate", () => {
    returningToBasket = false;
    returnFocus = null;
    const order = orderFromTrigger();
    if (isReceivingRoute(order)) {
      if (currentOrder !== order || panel.hidden) openStep(order, true);
    } else if (!panel.hidden) {
      const sameBasket = Boolean(order && currentOrder === order);
      closeStep({focus: sameBasket});
      if (sameBasket) keepReturnFocus(order);
    }
  });
  document.getElementById("scenario-buttons").addEventListener("click", () => {
    if (!panel.hidden && currentOrder !== orderFromTrigger()) {
      if (location.hash === stepHash) history.replaceState(null, "", basketHash);
      closeStep();
    }
  });
  document.addEventListener("holidayrush:languagechange", renderCoverage);
  // The marks are drawn at the figure's own width; redraw when that width changes.
  if (timeline && typeof ResizeObserver === "function") {
    let drawnWidth = 0;
    new ResizeObserver(() => {
      const width = Math.round(timeline.clientWidth || 0);
      if (!width || Math.abs(width - drawnWidth) < 8 || timeline.hidden) return;
      drawnWidth = width;
      renderCoverage();
    }).observe(timeline);
  }
  // AI suggestion for the full analysis (paid per opening): which announced shipment to confirm first.
  // The server only lets the model pick a verified shipment and cite its evidence; anything else is a
  // fallback, which shows nothing here. The answer is checked again against the loaded shipments.
  globalThis.RushProofReceivingSuggestion = async (signal) => {
    const order = currentOrder;
    const loaded = coverage;
    if (!order || loaded?.case?.order_id !== order) return null;
    const response = await fetch("/api/step-suggestion", {
      method: "POST",
      headers: {"Content-Type": "application/json", Accept: "application/json"},
      body: JSON.stringify({step: "receiving", order_id: order, mode: "live"}),
      signal,
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (order !== currentOrder || loaded !== coverage || data?.mode !== "live" || data.step !== "receiving" ||
        data.order_id !== order || !Array.isArray(data.candidate_ids) || !data.candidate_ids.includes(data.action_id)) {
      return null;
    }
    const row = loaded.shipments.find((item) => item?.shipment_id === data.action_id);
    if (!row || !isDate(row.eta) || !Number.isInteger(row.quantity) || typeof row.supplier_name !== "string") return null;
    const source = "Confirm shipment {code} from {supplier} first: expected {date}, {quantity} units.";
    return {
      text: () => {
        const values = {code: row.shipment_id.slice(0, 8), supplier: row.supplier_name, date: shortDay(row.eta),
          quantity: row.quantity};
        return typeof globalThis.HolidayRushLanguage?.text === "function"
          ? globalThis.HolidayRushLanguage.text(source, values)
          : source.replace(/\{([a-z]+)\}/g, (token, key) => values[key] ?? token);
      },
    };
  };

  new MutationObserver(syncStepLink).observe(trigger, {attributes: true, attributeFilter: ["href"]});
  syncStepLink();
})();
