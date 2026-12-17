(function () {
  "use strict";

  const PAGE_SIZE = 24;
  const validCauses = new Set(["all", "structural_shortage", "allocation_competition"]);
  const state = {
    snapshot: null,
    orders: [],
    codeOwners: new Map(),
    searchQuery: "",
    causeFilter: "all",
    limit: PAGE_SIZE,
  };
  let returnHref;

  const els = {
    reloadBtn: document.getElementById("btn-reload-queue"),
    banner: document.getElementById("queue-banner"),
    summary: document.getElementById("queue-summary"),
    results: document.getElementById("queue-results"),
    snapshotAsOf: document.getElementById("snapshot-as-of"),
    snapshotShaBadge: document.getElementById("snapshot-sha-badge"),
    kpiTotal: document.getElementById("kpi-total"),
    kpiStructural: document.getElementById("kpi-structural"),
    kpiAllocation: document.getElementById("kpi-allocation"),
    resultsCount: document.getElementById("results-count"),
    orderSearch: document.getElementById("order-search"),
    causeFilter: document.getElementById("cause-filter"),
    clearFiltersBtn: document.getElementById("btn-clear-filters"),
    emptyBox: document.getElementById("queue-empty-box"),
    tableWrap: document.getElementById("queue-table-wrap"),
    queueBody: document.getElementById("queue-body"),
    moreBtn: document.getElementById("btn-show-more-queue"),
  };

  const language = globalThis.HolidayRushLanguage;
  const actionLabels = new WeakMap();
  // Same sources as the column headers in queue.html, in the same order. In the compact layout each value is shown
  // with its column name. The header cells stay in the table for assistive technology, so this copy is hidden from
  // it and nothing is read twice. language.message keeps the label translated without rebuilding the row.
  const COLUMN_LABELS = Object.freeze(["Order ID", "Due", "Cause", "Short items", "Inbound supply"]);

  function text(source, values) {
    return language?.text(source, values) ?? (values
      ? source.replace(/\{([a-z]+)\}/g, (token, key) => values[key] ?? token)
      : source);
  }

  function message(el, source, values) {
    if (language) language.message(el, source, values);
    else el.textContent = text(source, values);
  }

  function labelAction(el, source, order) {
    actionLabels.set(el, {source, order});
    el.setAttribute("aria-label", text(source, {order}));
  }

  function clearEl(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function queueCell(column, className) {
    const td = document.createElement("td");
    // Explicit roles keep the cell and its column header announced when a compact layout changes the display.
    td.setAttribute("role", "cell");
    if (className) td.className = className;
    const label = document.createElement("span");
    label.className = "queue-cell-label";
    label.setAttribute("aria-hidden", "true");
    message(label, COLUMN_LABELS[column]);
    td.appendChild(label);
    return td;
  }

  function setBanner(el, source, kind, values) {
    message(el, source, values);
    el.className = "banner banner-" + kind;
  }

  function formatVal(val) {
    if (val === null || val === undefined || val === "") return "None";
    return String(val);
  }

  function humanCause(cause) {
    if (cause === "structural_shortage") return "Structural shortage";
    if (cause === "allocation_competition") return "Allocation competition";
    return formatVal(cause);
  }

  function causeBadgeClass(cause) {
    if (cause === "structural_shortage") return "badge badge-err";
    if (cause === "allocation_competition") return "badge badge-warn";
    return "badge badge-neutral";
  }

  function renderSummary() {
    const snap = state.snapshot && typeof state.snapshot === "object" ? state.snapshot : {};
    const sha = typeof snap.sha256 === "string" && snap.sha256 ? snap.sha256 : "n/a";
    const shortSha = sha.length > 16 ? sha.slice(0, 12) + "..." : sha;

    message(els.snapshotAsOf, "Snapshot as of: {date}", {date: formatVal(snap.as_of)});
    els.snapshotShaBadge.textContent = "SHA-256: " + shortSha;
    els.snapshotShaBadge.title = sha;

    let structural = 0;
    let allocation = 0;
    for (const order of state.orders) {
      if (order.cause === "structural_shortage") structural += 1;
      else if (order.cause === "allocation_competition") allocation += 1;
    }

    els.kpiTotal.textContent = String(state.orders.length);
    els.kpiStructural.textContent = String(structural);
    els.kpiAllocation.textContent = String(allocation);
  }

  function matchingOrders() {
    const needle = state.searchQuery.trim().toLowerCase();
    const cause = state.causeFilter;
    return state.orders.filter((row) => (cause === "all" || row.cause === cause)
      && String(row.order_id || "").toLowerCase().includes(needle));
  }

  function updateResultCount(total) {
    const visible = Math.min(total, state.limit);
    message(els.resultsCount, "Showing {visible} of {total}", {
      visible,
      total,
    });
    els.moreBtn.hidden = visible >= total;
  }

  function renderTable() {
    if (!state.snapshot) return;
    els.results.querySelector?.(".rp-order-delta")?.remove();
    clearEl(els.queueBody);
    const filtered = matchingOrders();
    if (returnHref) {
      // Before pagination, a history entry could record a link outside the first window.
      const target = filtered.findIndex((row) => {
        const order = encodeURIComponent(String(row.order_id || ""));
        return returnHref === "/?case=" + order || returnHref === "/suppliers.html?order_id=" + order;
      });
      if (target >= state.limit) state.limit = Math.ceil((target + 1) / PAGE_SIZE) * PAGE_SIZE;
    }
    updateResultCount(filtered.length);

    if (!state.orders.length) {
      els.tableWrap.classList.add("hidden");
      setBanner(els.emptyBox, "No blocked orders returned in the current snapshot.", "warn");
      els.emptyBox.classList.remove("hidden");
      return;
    }

    if (!filtered.length) {
      els.tableWrap.classList.add("hidden");
      setBanner(
        els.emptyBox,
        "No blocked orders match the current order ID search or cause filter.",
        "warn"
      );
      els.emptyBox.classList.remove("hidden");
      return;
    }

    els.emptyBox.classList.add("hidden");
    els.tableWrap.classList.remove("hidden");
    appendRows(filtered.slice(0, state.limit));
  }

  // Match the drawer's case-insensitive substring search across the entire snapshot.
  // Index only potential prefixes, once per load. Repeats in one ID count as one row.
  function countCodeOwners(orders) {
    const ids = orders.map(row => String(row.order_id || "").toLowerCase());
    const codeOwners = new Map();
    for (const id of ids) codeOwners.set(id.slice(0, 8), 0);
    for (const id of ids) {
      const seen = new Set();
      for (let i = 0; i + 8 <= id.length; i++) {
        const code = id.slice(i, i + 8);
        if (!codeOwners.has(code) || seen.has(code)) continue;
        seen.add(code);
        codeOwners.set(code, codeOwners.get(code) + 1);
      }
    }
    return codeOwners;
  }

  function appendRows(orders) {
    for (const row of orders) {
      const tr = document.createElement("tr");
      tr.setAttribute("role", "row");
      const orderId = String(row.order_id || "");
      const encodedId = encodeURIComponent(orderId);

      const tdId = queueCell(0, "mono");
      const triageLink = document.createElement("a");
      triageLink.className = "queue-order-link";
      triageLink.href = "/?case=" + encodedId;
      const isUuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(orderId);
      const code = orderId.slice(0, 8).toLowerCase();
      triageLink.textContent = isUuid && state.codeOwners.get(code) === 1 ? orderId.slice(0, 8) : orderId;
      if (triageLink.textContent !== orderId) triageLink.title = orderId;
      labelAction(triageLink, "Open order {order} in triage", orderId);
      tdId.appendChild(triageLink);

      const tdShip = queueCell(1);
      tdShip.appendChild(document.createTextNode(formatVal(row.ship_by)));

      const tdCause = queueCell(2);
      const badge = document.createElement("span");
      badge.className = causeBadgeClass(row.cause);
      message(badge, humanCause(row.cause));
      tdCause.appendChild(badge);
      if (globalThis.RushProofOrderDelta) {
        const note = globalThis.RushProofOrderDelta.buildNote({
          surface: "queue",
          orderDelta: state.orderDelta,
          snapshotSha: state.snapshot?.sha256,
          asOf: state.snapshot?.as_of,
          orderId: row.order_id,
          shipBy: row.ship_by,
          cause: row.cause,
        });
        if (note) els.tableWrap.before(note);
      }

      const tdSkus = queueCell(3, "num");
      tdSkus.appendChild(document.createTextNode(formatVal(row.shortfall_sku_count)));

      const tdActions = queueCell(4);
      const actionsWrap = document.createElement("div");
      actionsWrap.className = "action-links";

      if (row.supplier_available === true && row.shortfall_sku_count === 1) {
        const supLink = document.createElement("a");
        supLink.className = "btn btn-secondary btn-sm";
        supLink.href = "/suppliers.html?order_id=" + encodedId;
        message(supLink, "Suppliers");
        labelAction(supLink, "Check suppliers for order {order}", orderId);
        actionsWrap.appendChild(supLink);
      } else {
        const note = document.createElement("span");
        note.className = "muted-note";
        message(note, row.shortfall_sku_count > 1 ? "Several items short" : "Unavailable");
        actionsWrap.appendChild(note);
      }

      tdActions.appendChild(actionsWrap);

      tr.appendChild(tdId);
      tr.appendChild(tdShip);
      tr.appendChild(tdCause);
      tr.appendChild(tdSkus);
      tr.appendChild(tdActions);
      els.queueBody.appendChild(tr);
    }
  }

  async function loadQueue() {
    if (els.reloadBtn.getAttribute("aria-disabled") === "true") return;
    els.reloadBtn.setAttribute("aria-disabled", "true");
    state.snapshot = null;
    els.summary.hidden = true;
    els.results.hidden = true;
    els.resultsCount.hidden = true;
    els.moreBtn.hidden = true;
    message(els.resultsCount, "");
    els.emptyBox.classList.add("hidden");
    message(els.emptyBox, "");
    els.results.querySelector?.(".rp-order-delta")?.remove();
    clearEl(els.queueBody);
    setBanner(els.banner, "Loading the order queue…", "info");

    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 10000);
    try {
      const response = await fetch("/api/order-queue", { cache: "no-store", signal: request.signal });
      if (!response.ok) throw new Error("Order queue unavailable");
      const payload = await response.json();
      request.signal.throwIfAborted();
      if (
        !payload ||
        typeof payload !== "object" ||
        !payload.snapshot || typeof payload.snapshot.as_of !== "string" ||
        typeof payload.snapshot.sha256 !== "string" ||
        !Array.isArray(payload.orders)
      ) {
        throw new Error("Response from /api/order-queue is missing snapshot or orders array.");
      }

      state.snapshot = payload.snapshot;
      state.orders = payload.orders;
      state.codeOwners = countCodeOwners(state.orders);
      state.orderDelta = payload.order_delta;
      renderSummary();
      renderTable();
      els.summary.hidden = false;
      els.results.hidden = false;
      els.resultsCount.hidden = false;
      if (returnHref && document.activeElement === document.body) {
        const links = els.queueBody.querySelectorAll("a[aria-label]");
        const target = Array.from(links).find((link) => link.getAttribute("href") === returnHref);
        (target || els.orderSearch).focus();
      }
      returnHref = undefined;

      setBanner(
        els.banner,
        state.orders.length === 1
          ? "Status: ready. Loaded {count} blocked order (as of {date})."
          : "Status: ready. Loaded {count} blocked orders (as of {date}).",
        "ok",
        {count: state.orders.length, date: formatVal(state.snapshot.as_of)}
      );
    } catch {
      state.snapshot = null;
      state.orders = [];
      state.codeOwners.clear();
      state.orderDelta = null;
      setBanner(els.banner, "Could not load orders. Try again.", "err");
    } finally {
      clearTimeout(timeout);
      els.reloadBtn.removeAttribute("aria-disabled");
    }
  }

  document.addEventListener("holidayrush:languagechange", () => {
    for (const link of els.queueBody.querySelectorAll("a[aria-label]")) {
      const label = actionLabels.get(link);
      if (label) link.setAttribute("aria-label", text(label.source, {order: label.order}));
    }
  });

  function restoreFilters() {
    const saved = globalThis.history?.state?.rushproofQueueFilters;
    const query = typeof saved?.query === "string" ? saved.query : els.orderSearch.value;
    const cause = saved?.cause ?? els.causeFilter.value;
    state.searchQuery = els.orderSearch.value = query || "";
    state.causeFilter = els.causeFilter.value = validCauses.has(cause) ? cause : "all";
    if (Number.isSafeInteger(saved?.limit) && saved.limit >= PAGE_SIZE) state.limit = saved.limit;
    if (globalThis.performance?.getEntriesByType?.("navigation")[0]?.type === "back_forward"
        && typeof saved?.returnHref === "string") {
      returnHref = saved.returnHref;
    }
  }

  function saveFilters(href) {
    const history = globalThis.history;
    if (!history?.replaceState) return;
    try {
      // Keep the search with this history entry without putting order IDs in the URL.
      history.replaceState({ ...history.state, rushproofQueueFilters: {
        query: state.searchQuery, cause: state.causeFilter, limit: state.limit, returnHref: href,
      } }, "");
    } catch {
      // Restricted browsers can still filter in memory.
    }
  }

  function showClearIfFiltered() {
    els.clearFiltersBtn.hidden = !state.searchQuery && state.causeFilter === "all";
  }

  function filterResults() {
    showClearIfFiltered();
    returnHref = undefined;
    state.limit = PAGE_SIZE;
    saveFilters();
    renderTable();
  }

  els.queueBody.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest("a[aria-label]");
    if (link) saveFilters(link.getAttribute("href"));
  });

  els.orderSearch.addEventListener("input", () => {
    state.searchQuery = els.orderSearch.value;
    filterResults();
  });

  els.causeFilter.addEventListener("change", () => {
    state.causeFilter = validCauses.has(els.causeFilter.value) ? els.causeFilter.value : "all";
    filterResults();
  });

  els.clearFiltersBtn.addEventListener("click", () => {
    state.searchQuery = "";
    state.causeFilter = "all";
    els.orderSearch.value = "";
    els.causeFilter.value = "all";
    filterResults();
    els.orderSearch.focus();
  });

  els.reloadBtn.addEventListener("click", () => {
    loadQueue();
  });

  els.moreBtn.addEventListener("click", () => {
    if (els.moreBtn.hidden) return;
    const orders = matchingOrders();
    const previous = state.limit;
    state.limit += PAGE_SIZE;
    appendRows(orders.slice(previous, state.limit));
    updateResultCount(orders.length);
    saveFilters();
    els.queueBody.children[previous]?.querySelector(".queue-order-link")?.focus();
  });

  restoreFilters();
  showClearIfFiltered();
  loadQueue();
})();
