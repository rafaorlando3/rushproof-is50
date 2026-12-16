(function () {
  "use strict";

  const dialog = document.getElementById("order-lookup");
  if (!dialog?.showModal) return;

  const language = globalThis.HolidayRushLanguage;
  const query = document.getElementById("lookup-query");
  const cause = document.getElementById("lookup-cause");
  const count = document.getElementById("lookup-count");
  const results = document.getElementById("lookup-results");
  const clearButton = document.getElementById("lookup-clear");
  const retryButton = document.getElementById("lookup-retry");
  const moreButton = document.getElementById("lookup-more");
  const pageSize = 6;
  const causeNames = {
    structural_shortage: "Structural shortage",
    allocation_competition: "Allocation competition",
  };
  let rows;
  let request;
  let opener;
  let limit = pageSize;

  function message(element, source, values) {
    language.message(element, source, values);
  }

  function field(tag, className) {
    const element = document.createElement(tag);
    element.className = className;
    return element;
  }

  function plainActivation(event) {
    return !event.defaultPrevented && !event.button && !event.ctrlKey &&
      !event.metaKey && !event.altKey && !event.shiftKey;
  }

  function closeForNavigation() {
    opener = null;
    dialog.close();
  }

  function localizeOrderLink(link) {
    link.setAttribute("aria-label", language.text("Open order {order} in triage", {
      order: link.getAttribute("data-order-id"),
    }));
  }

  function showDue(node, value) {
    const day = new Date(value + "T00:00:00Z");
    const valid = Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
    const date = valid ? new Intl.DateTimeFormat(language.getLanguage?.() || "en", {
      day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
    }).format(day) : value;
    message(node, "Ship by {date}", {date});
  }

  function orderRow(order) {
    const item = field("li", "lookup-order");
    const info = field("div", "lookup-order-info");
    const id = field("strong", "lookup-order-id");
    const code = order.order_id.slice(0, 8);
    // Resolve against the entire loaded queue, even if the current filter hides a collision.
    const short = canonicalOrder.test(order.order_id) &&
      rows.filter(row => row.order_id.toLowerCase().includes(code.toLowerCase())).length === 1;
    if (short) {
      message(id, "Order {order}", {order: code});
      id.title = order.order_id;
    } else {
      id.textContent = order.order_id;
    }
    const facts = field("p", "lookup-order-facts");
    const reason = document.createElement("span");
    const due = document.createElement("span");
    message(reason, causeNames[order.cause] || "Unavailable");
    due.setAttribute("data-ship-date", order.ship_by);
    showDue(due, order.ship_by);
    reason.className = "lookup-reason";
    due.className = "lookup-due";
    const icon = globalThis.RushProofIcon;
    if (icon) {
      const heading = field("div", "lookup-heading");
      heading.append(icon("cube"), id);
      const dispatch = field("span", "lookup-dispatch");
      dispatch.append(icon("calendar"), due);
      facts.append(reason, dispatch);
      info.append(heading, facts);
    } else {
      facts.append(reason, due);
      info.append(id, facts);
    }

    const link = field("a", "btn btn-secondary lookup-open");
    link.href = "/?" + new URLSearchParams({case: order.order_id}) + "#triage-main";
    link.setAttribute("data-order-id", order.order_id);
    if (icon) {
      const label = field("span", "lookup-open-label");
      message(label, "Open order");
      link.append(label, icon("guided"));
    } else {
      message(link, "Open order");
    }
    localizeOrderLink(link);
    link.addEventListener("click", (event) => {
      if (!plainActivation(event)) return;
      closeForNavigation();
      const route = new CustomEvent("holidayrush:open-case", {
        detail: {href: link.href}, cancelable: true,
      });
      if (!window.dispatchEvent(route)) event.preventDefault();
    });
    item.append(info, link);
    return item;
  }

  // A select cannot wrap its selected text. Keep the native control and its semantics.
  const choice = field("span", "lookup-choice");
  function syncChoice() {
    choice.textContent = cause.selectedOptions?.[0]?.textContent || "";
  }
  if (cause.parentElement) {
    const wrap = field("div", "lookup-choice-wrap");
    choice.setAttribute("aria-hidden", "true");
    cause.parentElement.insertBefore(wrap, cause);
    wrap.append(cause, choice);
    cause.addEventListener("input", syncChoice);
  }

  function render(focusIndex) {
    syncChoice();
    const needle = query.value.trim().toLowerCase();
    const reason = cause.value;
    clearButton.hidden = !needle && reason === "all";
    if (!rows) return;
    const matches = rows.filter((order) => order.order_id.toLowerCase().includes(needle)
      && (reason === "all" || order.cause === reason));
    if (needle) matches.sort((a, b) =>
      Number(b.order_id.toLowerCase() === needle) - Number(a.order_id.toLowerCase() === needle));
    const visible = matches.slice(0, limit);
    results.replaceChildren(...visible.map(orderRow));
    moreButton.hidden = visible.length === matches.length;
    if (matches.length) {
      message(count, "Showing {visible} of {total}", {visible: visible.length, total: matches.length});
    } else {
      message(count, rows.length ? "No orders match. Check the ID or clear the filters." :
        "No blocked orders returned in the current snapshot.");
    }
    if (focusIndex !== undefined) results.children[focusIndex]?.lastElementChild.focus();
  }

  async function load() {
    request?.abort();
    const current = new AbortController();
    request = current;
    const timer = setTimeout(() => current.abort(), 8000);
    rows = null;
    limit = pageSize;
    results.replaceChildren();
    moreButton.hidden = true;
    retryButton.hidden = true;
    message(count, "Loading the order queue…");
    try {
      const response = await fetch("/api/order-queue", {cache: "no-store", signal: current.signal});
      if (!response.ok) throw new Error("Order queue unavailable");
      const payload = await response.json();
      if (request !== current || !dialog.open) return;
      current.signal.throwIfAborted();
      if (!Array.isArray(payload.orders)) throw new Error("Invalid order queue");
      rows = payload.orders.filter((order) => typeof order?.order_id === "string" && order.order_id);
      render();
    } catch {
      if (request !== current || !dialog.open) return;
      message(count, "Could not load orders. Try again.");
      retryButton.hidden = false;
    } finally {
      clearTimeout(timer);
      if (request === current) request = null;
    }
  }

  document.querySelectorAll("[data-order-search]").forEach((link) => {
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", (event) => {
      if (!plainActivation(event)) return;
      event.preventDefault();
      opener = link;
      syncChoice();
      dialog.showModal();
      query.focus();
      load();
    });
  });

  dialog.addEventListener("close", () => {
    if (!dialog.open) {
      request?.abort();
      request = null;
      // Native focus restoration precedes the queued close event. A quick Tab
      // may already have moved to the language menu or another page control.
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement ||
          dialog.contains(active)) {
        opener?.focus();
      }
      opener = null;
    }
  });

  // Clear the modal before the guided route handles focus for the restored step.
  window.addEventListener("popstate", () => {
    if (dialog.open) closeForNavigation();
  }, {capture: true});

  function filter() {
    limit = pageSize;
    render();
  }

  query.addEventListener("input", filter);
  // The short code shown in the queue and the README (first 8 hex digits of a canonical UUID).
  const canonicalOrder = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const shortCode = /^[0-9a-f]{8}$/;

  // Enter on a short code only moves focus to that order's Open link, and only when the code is unambiguous
  // in the whole loaded queue (any filter, any position in another ID) and that one order is the only row
  // shown. The operator still chooses with a second Enter. Partial text never opens anything.
  function shortCodeLink(needle) {
    if (!rows || !shortCode.test(needle)) return null;
    const hits = rows.filter((order) => order.order_id.toLowerCase().includes(needle));
    if (hits.length !== 1) return null;
    const id = hits[0].order_id;
    if (!canonicalOrder.test(id) || !id.toLowerCase().startsWith(needle)) return null;
    if (results.children.length !== 1) return null;
    const link = results.children[0]?.lastElementChild;
    return link?.getAttribute("data-order-id") === id ? link : null;
  }

  query.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229 || event.repeat || !plainActivation(event)) return;
    if (event.key === "Escape") {
      // Search fields can consume Escape by clearing the input instead of closing the dialog.
      event.preventDefault();
      dialog.close();
      return;
    }
    if (event.key !== "Enter" || !rows) return;
    const needle = query.value.trim().toLowerCase();
    const first = results.children[0]?.lastElementChild;
    const order = first?.getAttribute("data-order-id");
    if (order && order.toLowerCase() === needle) {
      // A full ID opens only when no other loaded order has the same ID ignoring case.
      if (rows.filter((row) => row.order_id.toLowerCase() === needle).length !== 1) return;
      event.preventDefault();
      first.click();
      return;
    }
    const link = shortCodeLink(needle);
    if (!link) return;
    event.preventDefault();
    link.focus();
  });
  cause.addEventListener("change", filter);
  clearButton.addEventListener("click", () => {
    query.value = "";
    cause.value = "all";
    filter();
    query.focus();
  });
  retryButton.addEventListener("click", () => {
    load();
    query.focus();
  });
  moreButton.addEventListener("click", () => {
    const previousLimit = limit;
    limit += pageSize;
    render(previousLimit);
  });

  document.addEventListener("holidayrush:languagechange", () => {
    // Live messages update in place. Refresh the accessible link labels without moving focus.
    if (!dialog.open) return;
    syncChoice();
    for (const row of results.children) {
      localizeOrderLink(row.lastElementChild);
      const due = row.querySelector?.(".lookup-due");
      if (due) showDue(due, due.getAttribute("data-ship-date"));
    }
  });
})();
