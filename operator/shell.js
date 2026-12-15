/* RushProof shared frame: one navigation for every operator page.
 * Loads synchronously before page scripts so their handlers see the shell controls.
 * It only adds navigation; page content, IDs and workflow logic stay where they are. */
(function () {
  "use strict";

  const page = globalThis.document;
  if (!page || !page.body || page.body.dataset.rpShell === "ready") return;

  const SVG = "http://www.w3.org/2000/svg";
  const ICONS = {
    guided: "M5 12h14M13 6l6 6-6 6",
    orders: "M4 6h16M4 12h16M4 18h10",
    suppliers: "M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a1.5 1.5 0 1 0 0-.01M17 19a1.5 1.5 0 1 0 0-.01",
    simulate: "M4 12a8 8 0 1 1 2.3 5.6M4 6v6h6",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4",
    back: "M15 18l-6-6 6-6",
    cube: "M12 2.5 20.5 7v10L12 21.5 3.5 17V7L12 2.5ZM3.5 7 12 11.5 20.5 7M12 11.5v10",
    bulb: "M9 18v-1.4C9 14.8 6 14 6 10.5a6 6 0 1 1 12 0c0 3.5-3 4.3-3 6.1V18H9ZM10 21h4",
    bulbRays: "M12 1v1M3.5 4.5l1.2 1.2M20.5 4.5l-1.2 1.2M1.5 11h1.5M21 11h1.5",
    check: "m5 12 4 4L19 6",
    globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z",
  };

  // Destinations kept in the same order on every page so the layout stays predictable.
  const SECTIONS = [
    { key: "guided", label: "Guided case", short: "Guided", href: "/", match: (p) => p === "/" || p === "/index.html" || p === "/triage.html" },
    { key: "orders", label: "Orders", short: "Orders", href: "/queue.html", match: (p) => p === "/queue.html" },
    { key: "suppliers", label: "Suppliers", short: "Suppliers", href: "/suppliers.html", match: (p) => p === "/suppliers.html" },
    { key: "simulate", label: "Simulations", short: "Simulate", href: "/recovery.html", match: (p) => p === "/recovery.html" },
  ];
  const MORE = [
    { label: "Monday panel", href: "/monday.html" },
    { label: "Public cases", href: "/public-cases.html" },
    { label: "Warehouse humidity", href: "/humidity.html" },
    { label: "Check receiving for all orders", href: "/recovery.html#receiving-horizon" },
    { label: "Review build and stock snapshot", href: "/api/reviewer-build" },
  ];

  function icon(name) {
    const svg = page.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", "rp-icon");
    const path = page.createElementNS(SVG, "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    return svg;
  }

  function el(tag, className, text) {
    const node = page.createElement(tag);
    if (className) node.className = className;
    if (text) {
      node.textContent = text;
      node.setAttribute("data-i18n", "");
    }
    return node;
  }

  // Theme: A (light) by default, B (dark) when the reviewer picks it. Stored per browser only.
  const THEME_KEY = "rushproof-theme";
  function readTheme() {
    try {
      return globalThis.localStorage?.getItem(THEME_KEY) === "night" ? "night" : "day";
    } catch {
      return "day";
    }
  }
  function applyTheme(theme) {
    page.documentElement.dataset.rpTheme = theme;
  }
  applyTheme(readTheme());

  const path = globalThis.location?.pathname || "/";
  const params = new URLSearchParams(globalThis.location?.search || "");
  const current = SECTIONS.find((section) => section.match(path));
  const orderId = params.get("order_id") || params.get("case") || "";
  const validOrder = /^[0-9a-f-]{8,40}$/i.test(orderId) ? orderId : "";

  function guidedHref() {
    return validOrder ? `/?case=${encodeURIComponent(validOrder)}#triage-main` : "/";
  }

  function sectionLink(section, variant) {
    const link = el("a", `rp-nav-link rp-nav-${variant}`);
    link.href = section.key === "guided" ? guidedHref() : section.href;
    link.dataset.rpSection = section.key;
    if (section === current) link.setAttribute("aria-current", "page");
    link.append(icon(section.key));
    link.append(el("span", "rp-nav-label", variant === "tab" ? section.short : section.label));
    return link;
  }

  // A popup is anchored to its trigger; when that would cross a screen edge (narrow screen, large text), shift
  // it back inside with an 8px margin. Recomputed on every open, so it follows size and language changes.
  function keepInView(menu, list) {
    menu.addEventListener("toggle", () => {
      list.style.removeProperty("right");
      if (!menu.open) return;
      const box = list.getBoundingClientRect();
      const width = page.documentElement.clientWidth;
      const shift = box.left < 8 ? box.left - 8 : box.right > width - 8 ? box.right - (width - 8) : 0;
      if (shift) list.style.right = `${shift}px`;
    });
  }

  function moreMenu(variant) {
    const details = el("details", `rp-more rp-more-${variant}`);
    const summary = el("summary", "rp-nav-link");
    summary.append(icon("more"), el("span", "rp-nav-label", "More"));
    const list = el("ul", "rp-more-list");
    for (const item of MORE) {
      const li = el("li");
      const link = el("a", "rp-more-link", item.label);
      link.href = item.href;
      if (item.href === path) link.setAttribute("aria-current", "page");
      li.append(link);
      list.append(li);
    }
    details.append(summary, list);
    keepInView(details, list);
    details.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && details.open) {
        details.open = false;
        summary.focus();
      }
    });
    return details;
  }

  const header = page.querySelector("header.topbar");
  const brandText = header?.querySelector(".brand-title") || header?.querySelector(".topbar-title-group .eyebrow, .topbar-inner > div > .eyebrow");
  if (brandText && !brandText.querySelector(".rp-brand-mark")) {
    const mark = icon("cube");
    mark.classList.add("rp-brand-mark");
    brandText.prepend(mark);
  }
  const inner = header?.querySelector(".topbar-inner") || header;
  if (!header || !inner) return;

  // Desktop and tablet: section links in the header.
  const top = el("nav", "rp-nav rp-nav-top");
  top.setAttribute("aria-label", "Sections");
  top.setAttribute("data-i18n-aria-label", "");
  for (const section of SECTIONS) top.append(sectionLink(section, "top"));
  top.append(moreMenu("top"));

  // Search opens the order drawer where the page provides one, else the order list.
  const search = el("a", "rp-search");
  search.href = "/queue.html";
  search.setAttribute("data-order-search", "");
  search.setAttribute("aria-label", "Find an order");
  search.setAttribute("data-i18n-aria-label", "");
  search.append(icon("search"), el("span", "rp-search-label", "Find an order"));

  function languageMenu(nativePicker) {
    const menu = el("details", "rp-language-menu");
    const trigger = el("summary", "rp-header-icon");
    trigger.setAttribute("aria-label", "Language");
    trigger.setAttribute("data-i18n-aria-label", "");
    trigger.append(icon("globe"));
    const choices = el("ul", "rp-language-list");
    for (const option of nativePicker.options) {
      const row = el("li");
      const button = el("button", "rp-language-choice");
      button.type = "button";
      button.value = option.value;
      const name = el("span");
      name.lang = option.lang || option.value;
      name.textContent = option.textContent.trim();
      button.append(name, icon("check"));
      button.addEventListener("click", () => {
        globalThis.HolidayRushLanguage.setLanguage(button.value);
        menu.open = false;
        trigger.focus();
      });
      row.append(button);
      choices.append(row);
    }
    const update = () => {
      const currentLanguage = globalThis.HolidayRushLanguage.getLanguage();
      for (const button of choices.querySelectorAll("button")) {
        if (button.value === currentLanguage) button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
      }
    };
    menu.append(trigger, choices);
    update();
    page.addEventListener("holidayrush:languagechange", update);
    menu.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !menu.open) return;
      event.preventDefault();
      menu.open = false;
      trigger.focus();
    });
    page.addEventListener("click", (event) => {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
    return menu;
  }

  function themeToggle() {
    const button = el("button", "rp-header-icon rp-theme-toggle");
    button.type = "button";
    button.setAttribute("aria-label", "Dark theme");
    button.setAttribute("data-i18n-aria-label", "");
    const bulb = icon("bulb");
    const rays = page.createElementNS(SVG, "path");
    rays.setAttribute("class", "rp-bulb-rays");
    rays.setAttribute("d", ICONS.bulbRays);
    bulb.append(rays);
    button.append(bulb);
    button.setAttribute("aria-pressed", String(readTheme() === "night"));
    button.addEventListener("click", () => {
      const nextTheme = page.documentElement.dataset.rpTheme === "night" ? "day" : "night";
      applyTheme(nextTheme);
      button.setAttribute("aria-pressed", String(nextTheme === "night"));
      try {
        globalThis.localStorage?.setItem(THEME_KEY, nextTheme);
      } catch {
        // The theme still changes for this page when storage is blocked.
      }
    });
    return button;
  }

  const tools = el("div", "rp-header-tools");
  tools.append(search);
  const originalLanguage = header.querySelector(".operator-language");
  const nativePicker = originalLanguage?.querySelector("select");
  const language = nativePicker && globalThis.HolidayRushLanguage
    ? languageMenu(nativePicker)
    : originalLanguage;
  if (language && language !== originalLanguage) originalLanguage.hidden = true;
  if (language) tools.append(language);
  tools.append(themeToggle());
  inner.append(top, tools);

  // Same order search drawer on every page. The triage page already has it; others get the same markup,
  // and triage-search.js (loaded after this script) binds every [data-order-search] control to it.
  if (!page.getElementById("order-lookup")) {
    const holder = page.createElement("template");
    holder.innerHTML = `
    <dialog id="order-lookup" class="order-lookup" aria-labelledby="order-lookup-title">
      <div class="lookup-header">
        <h2 id="order-lookup-title" data-i18n>Find an order</h2>
        <form method="dialog"><button class="btn btn-secondary" data-i18n>Close search</button></form>
      </div>
      <div class="lookup-content">
        <div class="lookup-filters">
          <div class="form-field">
            <label for="lookup-query" data-i18n>Order ID (full or partial)</label>
            <input id="lookup-query" type="search" autocomplete="off" spellcheck="false" />
          </div>
          <div class="form-field">
            <label for="lookup-cause" data-i18n>Blocking cause</label>
            <select id="lookup-cause">
              <option value="all" data-i18n>All causes</option>
              <option value="structural_shortage" data-i18n>Structural shortage</option>
              <option value="allocation_competition" data-i18n>Allocation competition</option>
            </select>
          </div>
        </div>
        <div class="lookup-status">
          <p id="lookup-count" role="status" aria-live="polite" aria-atomic="true"></p>
          <button id="lookup-clear" class="btn btn-secondary" type="button" hidden data-i18n>Clear filters</button>
          <button id="lookup-retry" class="btn btn-secondary" type="button" hidden data-i18n>Try again</button>
        </div>
        <ul id="lookup-results" class="lookup-results" aria-label="Blocked orders" data-i18n-aria-label></ul>
        <button id="lookup-more" class="btn btn-secondary lookup-more" type="button" hidden data-i18n>Show more orders</button>
      </div>
    </dialog>`;
    page.body.append(holder.content);
  }

  // Phones: one bottom bar with the same destinations.
  const bar = el("nav", "rp-nav rp-tabbar");
  bar.setAttribute("aria-label", "Sections");
  bar.setAttribute("data-i18n-aria-label", "");
  for (const section of SECTIONS) bar.append(sectionLink(section, "tab"));
  bar.append(moreMenu("tab"));
  // Monday panel only: the bar follows its skip link in the DOM, so the keyboard reaches the guided case before
  // the long panel. It stays fixed at the bottom on screen, and the skip link still goes straight to the panel.
  const mondaySkip = path === "/monday.html" ? page.getElementById("monday-skip-link") : null;
  if (mondaySkip && mondaySkip.parentElement === page.body) mondaySkip.after(bar);
  else if (path === "/monday.html" && header?.parentElement === page.body && typeof header.before === "function") header.before(bar);
  else page.body.append(bar);

  // Back is a small arrow with the order name; large back buttons become redundant.
  if (validOrder && current?.key !== "guided") {
    const back = el("a", "rp-back");
    back.href = guidedHref();
    back.append(icon("back"));
    const label = el("span", "rp-back-label");
    label.setAttribute("data-i18n-message", "");
    label.dataset.rpOrder = validOrder.slice(0, 8);
    label.textContent = `Order ${validOrder.slice(0, 8)}`;
    back.append(label);
    header.after(back);
    const render = () => {
      const text = globalThis.HolidayRushLanguage?.text;
      label.textContent = text ? text("Order {order}", { order: label.dataset.rpOrder }) : `Order ${label.dataset.rpOrder}`;
    };
    render();
    page.addEventListener("holidayrush:languagechange", render);
  }

  // The guided case can link back to the panel when opened from a panel action.
  let mondayBack = null;
  if (current?.key === "guided" && validOrder && params.get("case") === validOrder && params.get("from") === "monday") {
    const MONDAY_RETURN_LABELS = Object.freeze({
      en: "Back to Monday panel",
      "pt-BR": "Voltar ao painel da segunda-feira",
      es: "Volver al panel del lunes",
      "zh-Hans": "返回周一面板",
    });
    const mondayReturnLabel = () => {
      const raw = globalThis.HolidayRushLanguage?.getLanguage?.() || page.documentElement?.lang || "en";
      if (Object.prototype.hasOwnProperty.call(MONDAY_RETURN_LABELS, raw)) return MONDAY_RETURN_LABELS[raw];
      const base = String(raw).toLowerCase().split(/[-_]/)[0];
      if (base === "pt") return MONDAY_RETURN_LABELS["pt-BR"];
      if (base === "es") return MONDAY_RETURN_LABELS.es;
      if (base === "zh") return MONDAY_RETURN_LABELS["zh-Hans"];
      return MONDAY_RETURN_LABELS.en;
    };
    mondayBack = el("a", "rp-back rp-back-monday");
    mondayBack.href = "/monday.html";
    mondayBack.dataset.rpReturn = "monday";
    mondayBack.append(icon("back"));
    const label = el("span", "rp-back-label");
    mondayBack.append(label);
    const renderMondayBack = () => {
      label.textContent = mondayReturnLabel();
    };
    renderMondayBack();
    page.addEventListener("holidayrush:languagechange", renderMondayBack);

    const MONDAY_RISK_KEY = "rp.monday.risk.v1";
    const MONDAY_RISK_TTL_MS = 15 * 60 * 1000;
    const hasExpectedMondayReferrer = () => {
      if (path !== "/" || Array.from(params).length !== 2) return false;
      const rawRef = page.referrer;
      if (typeof rawRef !== "string" || !rawRef) return false;
      try {
        const ref = new URL(rawRef);
        return Boolean(globalThis.location?.origin)
          && ref.origin === globalThis.location.origin
          && ref.pathname === "/monday.html" && !ref.search && !ref.username && !ref.password;
      } catch {
        return false;
      }
    };
    const takeMondayRiskReturn = () => {
      let raw = null;
      try {
        const store = globalThis.sessionStorage;
        if (!store) return null;
        raw = store.getItem(MONDAY_RISK_KEY);
        if (raw !== null) store.removeItem(MONDAY_RISK_KEY);
      } catch {
        return null;
      }
      if (typeof raw !== "string" || !raw || !hasExpectedMondayReferrer()) return null;
      let rec;
      try {
        rec = JSON.parse(raw);
      } catch {
        return null;
      }
      if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
      if (Object.keys(rec).sort().join(",") !== "at,id,index,phase,snapshot") return null;
      if (rec.phase !== "out" || rec.id !== validOrder) return null;
      if (!Number.isSafeInteger(rec.index) || rec.index < 0) return null;
      if (typeof rec.snapshot !== "string" || !/^[0-9a-f]{64}$/.test(rec.snapshot)) return null;
      if (!Number.isSafeInteger(rec.at)) return null;
      const now = Date.now();
      if (rec.at > now || now - rec.at > MONDAY_RISK_TTL_MS) return null;
      return { id: rec.id, index: rec.index, snapshot: rec.snapshot, at: rec.at };
    };
    const pendingMondayReturn = takeMondayRiskReturn();
    if (pendingMondayReturn) {
      mondayBack.addEventListener("click", (event) => {
        if (event.defaultPrevented) return;
        if (typeof event.button === "number" && event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const now = Date.now();
        if (pendingMondayReturn.at > now || now - pendingMondayReturn.at > MONDAY_RISK_TTL_MS) return;
        try {
          globalThis.sessionStorage?.setItem(
            MONDAY_RISK_KEY,
            JSON.stringify({
              phase: "back",
              id: pendingMondayReturn.id,
              index: pendingMondayReturn.index,
              snapshot: pendingMondayReturn.snapshot,
              at: pendingMondayReturn.at,
            }),
          );
        } catch {
          // Storage denied: preserve native link navigation without restoration.
        }
      });
    }
  }

  // Page navigation that the frame already covers is hidden, not removed, so page scripts keep working.
  // Page scripts may rewrite class names, so covered links are also marked with a data attribute.
  const covered = new Set(["/", "/queue.html", "/suppliers.html", "/recovery.html", "/public-cases.html", "/humidity.html"]);
  const backIds = new Set(["supplier-back-link", "recovery-back-triage"]);
  const pageNavs = [...header.querySelectorAll("nav:not(.rp-nav)")];
  for (const nav of pageNavs) {
    for (const link of nav.querySelectorAll("a")) {
      const href = link.getAttribute("href");
      const target = href ? new URL(href, globalThis.location.href) : null;
      const sameSection = target && covered.has(target.pathname) && !target.search && !target.hash;
      if (sameSection || backIds.has(link.id)) link.setAttribute("data-rp-covered", "");
    }
    nav.classList.add("rp-page-actions");
  }

  // Pages other than the guided case: brand stays in the bar, the page title and its own actions sit below.
  const title = header.querySelector("h1");
  const group = title?.parentElement;
  if (group && !group.querySelector(".brand-title")) {
    const brand = group.querySelector(".eyebrow");
    if (brand) brand.classList.add("rp-brand");
  }
  if (title) {
    const bar = el("div", "container rp-pagebar");
    title.classList.add("rp-page-title");
    bar.append(title, ...pageNavs);
    // Back link and title share one named region, so no page content sits outside a landmark.
    const head = el("div", "rp-pagehead");
    head.setAttribute("role", "region");
    if (!title.id) title.id = "rp-page-title";
    head.setAttribute("aria-labelledby", title.id);
    header.after(head);
    const back = page.querySelector(".rp-back");
    if (back) head.append(back);
    if (mondayBack) head.append(mondayBack);
    head.append(bar);
  } else if (mondayBack) {
    const main = page.querySelector("main");
    if (main) main.prepend(mondayBack);
    else header.after(mondayBack);
  }

  if (mondayBack) {
    const syncReturnOffset = () => {
      mondayBack.style.setProperty("--rp-monday-topbar-height", `${header.offsetHeight}px`);
    };
    syncReturnOffset();
    if (typeof globalThis.ResizeObserver === "function") new ResizeObserver(syncReturnOffset).observe(header);
  }

  // The build link lives in More; the page footer copy is hidden to keep one place for it.
  const buildLink = page.getElementById("reviewer-build-link");
  if (buildLink) buildLink.setAttribute("data-rp-covered", "");

  page.body.classList.add("rp-shell");
  page.body.dataset.rpShell = "ready";

  // Fit the frame to its content, not only to the viewport width: with large text (200% root size, browser
  // zoom) or long translations the one-row header can overflow even on a wide screen. Each check starts from
  // the full layout and steps down synchronously, before paint: first the section links move to the bottom
  // bar (rp-fit-compact), then the header row may wrap (rp-fit-wrap). Starting from the same state every time
  // gives the same answer for the same size, so the layout cannot oscillate. At 16px nothing changes.
  const root = page.documentElement;
  const overflows = () => inner.scrollWidth > inner.clientWidth + 1
    || tools.getBoundingClientRect().right > root.clientWidth + 1;
  function fit() {
    root.classList.remove("rp-fit-compact", "rp-fit-wrap", "rp-fit-bar");
    if (overflows()) root.classList.add("rp-fit-compact");
    if (overflows()) root.classList.add("rp-fit-wrap");
    // Keep the original five columns whenever labels fit.
    if (bar.scrollWidth > bar.clientWidth + 1) root.classList.add("rp-fit-bar");
    root.style.setProperty("--rp-tabbar-space", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    // The sticky header grows with text size. Focus scrolling keeps controls below it (see shell.css).
    root.style.setProperty("--rp-topbar-space", `${Math.ceil(header.getBoundingClientRect().height)}px`);
  }
  fit();
  if (typeof globalThis.ResizeObserver === "function") {
    const watcher = new ResizeObserver(() => fit());
    for (const node of [root, header, top, tools, bar]) watcher.observe(node);
  } else {
    globalThis.addEventListener?.("resize", fit);
  }
  page.addEventListener("holidayrush:languagechange", fit);
  page.fonts?.ready?.then(fit, () => {});

  // Local 95 vs 96 plan-delta disclosure (strict stock >21d, no inbound) shared by Monday panel and Queue.
  const ORDER_DELTA_FLAG = "strict-stock-95-96-v1";
  const ORDER_DELTA_SNAPSHOT = "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734";
  const ORDER_DELTA_AS_OF = "2026-12-11";
  const ORDER_DELTA_SHIP_BY = "2026-12-17";
  const ORDER_DELTA_QUEUE_ID = "2d98041d-b803-43e1-8d59-f73a29ee86b4";
  const ORDER_DELTA_MONDAY_IDS = new Set([
    "4ffd0ee1-e22d-4116-8f83-a7521281b0ac",
    "b27fa38f-be41-49e0-99cf-03bb66071a39",
  ]);
  const ORDER_DELTA_COPY = Object.freeze({
    en: Object.freeze({
      mondaySummary: "Why is this not in the queue?",
      queueSummary: "Why is 2d98041d held here?",
      mondayLead: "The queue already covers this order.",
      queueLead: "Only the Monday plan covers this order.",
      body: "Stock only, over 21 days left. Of 389 orders, both plans cover the same 94. On Dec 17, Monday sorts by date and ID and assigns 2 units of PART001 to 2d98041d (95 total). The queue prioritizes smaller PART001 requests that day, one each for 4ffd0ee1 and b27fa38f (96 total). Simulation only. Keep holds in place.",
    }),
    "pt-BR": Object.freeze({
      mondaySummary: "Por que não aparece na fila?",
      queueSummary: "Por que 2d98041d está retido aqui?",
      mondayLead: "A fila já atende este pedido.",
      queueLead: "Só o plano de segunda atende este pedido.",
      body: "Só estoque com mais de 21 dias de validade. Entre 389 pedidos, há 94 pedidos em comum. Em 17/12, por data e ID, o painel destina 2 unidades de PART001 a 2d98041d (95 no total). A fila prioriza quem usa menos PART001 no dia, uma para 4ffd0ee1 e outra para b27fa38f (96 no total). Simulação. Mantenha os bloqueios.",
    }),
    es: Object.freeze({
      mondaySummary: "¿Por qué no aparece en la cola?",
      queueSummary: "¿Por qué está retenido 2d98041d?",
      mondayLead: "La cola ya cubre este pedido.",
      queueLead: "Solo el plan del lunes cubre este pedido.",
      body: "Solo existencias con más de 21 días de vigencia. De 389 pedidos, 94 coinciden. El 17/12 el panel ordena por fecha e ID y asigna 2 unidades de PART001 a 2d98041d (95 en total). La cola prioriza a quienes usan menos PART001 ese día, una para 4ffd0ee1 y otra para b27fa38f (96 en total). Simulación. Mantenga los bloqueos.",
    }),
    "zh-Hans": Object.freeze({
      mondaySummary: "为何不在队列中？",
      queueSummary: "为何在此暂扣 2d98041d？",
      mondayLead: "队列方案已满足此订单。",
      queueLead: "只有周一方案能满足此订单。",
      body: "仅计剩余保质期超过 21 天的现货。389 单中两方案共同满足 94 单。12 月 17 日，周一方案按日期和编号将 2 件 PART001 分给 2d98041d（共 95 单）。队列优先满足当天需要较少 PART001 的订单，给 4ffd0ee1 和 b27fa38f 各 1 件（共 96 单）。此为模拟，请保持暂扣。",
    }),
  });
  function deltaLocale() {
    const raw = globalThis.HolidayRushLanguage?.getLanguage?.() || page.documentElement?.lang || "en";
    if (Object.prototype.hasOwnProperty.call(ORDER_DELTA_COPY, raw)) return raw;
    const base = String(raw).toLowerCase().split(/[-_]/)[0];
    if (base === "pt") return "pt-BR";
    if (base === "es") return "es";
    if (base === "zh") return "zh-Hans";
    return "en";
  }
  function applyDeltaCopy(details) {
    const surface = details?.dataset?.rpOrderDeltaSurface;
    if (surface !== "monday" && surface !== "queue") return;
    const copy = ORDER_DELTA_COPY[deltaLocale()] || ORDER_DELTA_COPY.en;
    const summary = details.querySelector?.("summary");
    const body = details.querySelector?.("p");
    if (summary) summary.textContent = surface === "monday" ? copy.mondaySummary : copy.queueSummary;
    if (summary && surface === "monday") {
      summary.setAttribute("aria-label", summary.textContent + " " + details.dataset.rpOrderShort);
    }
    if (body) body.textContent = (surface === "monday" ? copy.mondayLead : copy.queueLead) + " " + copy.body;
  }
  function buildOrderDeltaNote(ctx) {
    if (!ctx || typeof ctx !== "object") return null;
    if (ctx.orderDelta !== ORDER_DELTA_FLAG) return null;
    if (ctx.snapshotSha !== ORDER_DELTA_SNAPSHOT) return null;
    if (ctx.asOf !== ORDER_DELTA_AS_OF) return null;
    if (ctx.shipBy !== ORDER_DELTA_SHIP_BY) return null;
    if (typeof ctx.orderId !== "string") return null;
    if (ctx.surface === "monday") {
      if (!ORDER_DELTA_MONDAY_IDS.has(ctx.orderId)) return null;
      if (ctx.caseAvailable !== false) return null;
      if (ctx.mode !== "simulation" || ctx.releaseAllowed !== false) return null;
      if (ctx.cause !== "competition") return null;
    } else if (ctx.surface === "queue") {
      if (ctx.orderId !== ORDER_DELTA_QUEUE_ID) return null;
      if (ctx.cause !== "allocation_competition") return null;
    } else {
      return null;
    }
    const details = page.createElement("details");
    details.className = "rp-order-delta";
    details.dataset.rpOrderDeltaSurface = ctx.surface;
    details.dataset.rpOrderShort = ctx.orderId.slice(0, 8);
    const summary = page.createElement("summary");
    summary.className = "rp-order-delta-summary";
    const body = page.createElement("p");
    body.className = "rp-order-delta-body";
    details.append(summary, body);
    applyDeltaCopy(details);
    return details;
  }
  function refreshOrderDeltaNotes(scope) {
    const target = scope || page;
    if (!target || typeof target.querySelectorAll !== "function") return;
    for (const node of target.querySelectorAll("details.rp-order-delta")) {
      applyDeltaCopy(node);
    }
  }
  page.addEventListener("holidayrush:languagechange", () => refreshOrderDeltaNotes(page));
  globalThis.RushProofOrderDelta = Object.freeze({
    buildNote: buildOrderDeltaNote,
    refreshNotes: refreshOrderDeltaNotes,
  });
})();
