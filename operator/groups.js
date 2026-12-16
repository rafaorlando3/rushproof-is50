// Resolver em grupo (Claude, IS50 Monday panel item 7). Vanilla JS, no dependencies. Simulation only.
//
// Contract (coordinated by Codex):
//   GET  /api/monday/groups          -> {snapshot_sha256, mode, release_allowed, lives, protected, held, groups, joint_served}
//   POST /api/monday/groups/preview  <- {snapshot_sha256, life_days, selected_order_ids, excluded_order_ids}
//                                    -> {snapshot_sha256, life_days, protected, checked, joint_on_time,
//                                        on_time_order_ids, excluded_order_ids, mode, release_allowed}
//   POST /api/monday/groups/summary  <- {snapshot_sha256, life_days, group_keys, selected_order_ids, excluded_order_ids}
//                                    -> {checked, joint_on_time, focus, sku?}  (optional AI suggestion, only on request)
// Mount: any element with [data-rushproof-groups], or RushProofGroups.mount(element, options).
// Every count shown comes from one joint simulation run by the server; the page never adds groups up,
// never changes stock and never says a basket was released.
(function () {
  "use strict";

  const page = globalThis.document;
  const DEFAULT_ENDPOINTS = Object.freeze({
    list: "/api/monday/groups",
    preview: "/api/monday/groups/preview",
    summary: "/api/monday/groups/summary",
  });
  const SMALL_GROUP = 5;
  const TOP_VARIANTS = 3;

  // ---- Pure helpers (also exported for tests) -------------------------------------------------------

  function t(source, values) {
    const language = globalThis.HolidayRushLanguage;
    const text = typeof language?.text === "function" ? language.text(source, values) : source;
    return values ? String(text).replace(/\{(\w+)\}/g, (token, key) => (key in values ? String(values[key]) : token)) : text;
  }

  function locale() {
    return globalThis.HolidayRushLanguage?.getLanguage?.() || page?.documentElement?.lang || "en";
  }

  function day(value) {
    try {
      return new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", timeZone: "UTC" })
        .format(new Date(String(value).slice(0, 10) + "T00:00:00Z")).replace(/\./g, "");
    } catch {
      return String(value).slice(0, 10);
    }
  }

  function lanesOf(group) {
    return [group.same_solution, ...(group.similar || [])].filter(Boolean);
  }

  // Removes every record that belongs to one of `sets`. A record is one set per simulation, so a set is kept
  // whole or not at all. Returns whether anything was removed.
  function dropSets(plans, sets) {
    let removed = false;
    for (const [key, plan] of plans) {
      if (sets.has(plan.set)) {
        plans.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  function orderIdsOf(group) {
    return lanesOf(group).flatMap((lane) => lane.order_ids);
  }

  function onTime(item, life) {
    const value = item?.joint_on_time?.[String(life)];
    return Number.isInteger(value) ? value : 0;
  }

  // Codex 15:03: joint_on_time at the chosen life, then the earliest ship date, then the group key.
  function sortGroups(groups, life) {
    return [...groups].sort((a, b) =>
      onTime(b, life) - onTime(a, life)
      || String(a.earliest_ship_by).localeCompare(String(b.earliest_ship_by))
      || String(a.key).localeCompare(String(b.key)));
  }

  function splitSmall(sorted) {
    if (!sorted.some((g) => g.baskets >= SMALL_GROUP)) return { main: sorted, small: [] };
    return {
      main: sorted.filter((g) => g.baskets >= SMALL_GROUP),
      small: sorted.filter((g) => g.baskets < SMALL_GROUP),
    };
  }

  // The option that puts the most baskets on time at this life; ties go to the earlier ship date.
  function recommendLane(group, life) {
    let best = null;
    for (const lane of lanesOf(group)) {
      if (!best || onTime(lane, life) > onTime(best, life)
        || (onTime(lane, life) === onTime(best, life) && String(lane.earliest_ship_by) < String(best.earliest_ship_by))) {
        best = lane;
      }
    }
    return best;
  }

  function mostUrgent(group) {
    let urgent = null;
    for (const lane of lanesOf(group)) {
      (lane.order_ids || []).forEach((id, i) => {
        const ship = (lane.ship_by || [])[i] || lane.earliest_ship_by;
        if (!urgent || String(ship) < String(urgent.ship) || (ship === urgent.ship && id < urgent.id)) urgent = { id, ship };
      });
    }
    return urgent;
  }

  function causeText(group) {
    return group.main_sku ? t("Missing part {sku}", { sku: group.main_sku })
      : t("Orders compete for the same units in stock");
  }

  function reasonText(group) {
    const r = group.reason || {};
    if (r.kind === "competition" || !group.main_sku) return t("No part is missing; the ship-by order decides who gets the units.");
    if (group.baskets === 1) {
      return r.only_this_sku ? t("This order needs only {sku}.", { sku: group.main_sku })
        : t("This order also waits for other parts besides {sku}.", { sku: group.main_sku });
    }
    if (r.only_this_sku === 1 && r.with_other_skus > 0) {
      return t("1 needs only {sku}; {other} also wait for other parts.", { sku: group.main_sku, other: r.with_other_skus });
    }
    if (r.only_this_sku > 0 && r.with_other_skus > 0) {
      return t("{only} need only {sku}; {other} also wait for other parts.", { only: r.only_this_sku, sku: group.main_sku, other: r.with_other_skus });
    }
    if (r.only_this_sku > 0) return t("All {count} orders need only {sku}.", { count: r.only_this_sku, sku: group.main_sku });
    return t("All orders also wait for other parts besides {sku}.", { sku: group.main_sku });
  }

  function caseHref(id) {
    return "/?case=" + encodeURIComponent(id);
  }

  // Same contract as the queue and the order search: the 8-character code stands for a canonical order ID only
  // when no other loaded ID contains it, in any group, shown or not. Otherwise the full ID is shown, so two
  // baskets never read alike. Match without case, but only deduplicate exact selection keys.
  const CANONICAL_ORDER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function codeOwners(groups) {
    const ids = [...new Set((groups || []).flatMap(orderIdsOf))].map((id) => String(id).toLowerCase());
    const owners = new Map(ids.map((id) => [id.slice(0, 8), 0]));
    for (const id of ids) {
      const seen = new Set();
      for (let i = 0; i + 8 <= id.length; i++) {
        const code = id.slice(i, i + 8);
        if (!owners.has(code) || seen.has(code)) continue;
        seen.add(code);
        owners.set(code, owners.get(code) + 1);
      }
    }
    return owners;
  }

  function orderLabel(id, owners) {
    const text = String(id);
    return CANONICAL_ORDER.test(text) && owners?.get(text.slice(0, 8).toLowerCase()) === 1 ? text.slice(0, 8) : text;
  }

  const SUMMARY_FOCUSES = new Set(["timing", "competition", "main_part"]);

  function parseSummaryAnswer(body) {
    if (!body || typeof body !== "object") return null;
    const { checked, joint_on_time: onTime, focus, sku } = body;
    if (!Number.isInteger(checked) || checked < 0) return null;
    if (!Number.isInteger(onTime) || onTime < 0 || onTime > checked) return null;
    if (typeof focus !== "string" || !SUMMARY_FOCUSES.has(focus)) return null;
    if (focus === "main_part") {
      if (typeof sku !== "string" || !sku.trim()) return null;
      return { checked, joint_on_time: onTime, focus, sku: sku.trim() };
    }
    return { checked, joint_on_time: onTime, focus, sku: null };
  }

  function formatSummaryAnswer(summary) {
    if (!summary) return "";
    if (summary.focus === "timing") {
      return t("Simulation: orders on time · {on} of {checked}. Check the projected timing before recording a plan.", {
        on: summary.joint_on_time, checked: summary.checked,
      });
    }
    if (summary.focus === "competition") {
      return t("Simulation: orders on time · {on} of {checked}. Main watchpoint: orders competing for the same stock.", {
        on: summary.joint_on_time, checked: summary.checked,
      });
    }
    if (summary.focus === "main_part" && summary.sku) {
      return t("Simulation: orders on time · {on} of {checked}. Main watchpoint: missing part {sku}.", {
        on: summary.joint_on_time, checked: summary.checked, sku: summary.sku,
      });
    }
    return "";
  }

  function summaryErrorKey(response, body) {
    const status = typeof body?.status === "string" ? body.status.toLowerCase() : "";
    if (status === "monday_group_summary_unavailable") return "the AI is not turned on in this server";
    if (response?.status === 429 || status.includes("quota") || status.includes("budget") || status.includes("rate_limit")) {
      return "the AI summary quota was reached";
    }
    if (status.includes("busy") || status.includes("overload")) {
      return "the AI summary service is busy right now";
    }
    return "the summary request could not be completed";
  }

  function validList(data) {
    return data && typeof data === "object" && data.mode === "simulation" && data.release_allowed === false
      && typeof data.snapshot_sha256 === "string" && Array.isArray(data.groups) && Array.isArray(data.lives);
  }

  // The server refuses a third simultaneous preview with exactly this answer (HTTP 503 and this status).
  // Only that case gets the busy message and its retry. Every other 503, a 409 or an empty body keeps its
  // own handling. Nothing is sent again by itself: one click, one attempt.
  function isSimulationBusy(status, body) {
    return status === 503 && Boolean(body) && typeof body === "object" && !Array.isArray(body)
      && body.status === "monday_group_simulation_busy";
  }

  const BUSY_KEY = "Simulations are busy. Your selection is still here. Try again shortly.";
  function busyText() { return t(BUSY_KEY); }

  // A preview answer counts only if it is the latest request, for the same snapshot, selection and life.
  function previewProblem(answer, request, snapshot) {
    if (!answer || answer.mode !== "simulation" || answer.release_allowed !== false) return "not a simulation answer";
    if (answer.snapshot_sha256 !== snapshot) return "snapshot";
    if (!Number.isInteger(answer.life_days) || answer.life_days !== request.life_days) return "life";
    // The API sorts exclusions. Compare membership, not display order.
    const excluded = new Set(request.excluded_order_ids);
    const echoed = answer.excluded_order_ids;
    if (!Array.isArray(echoed) || echoed.length !== excluded.size ||
        new Set(echoed).size !== echoed.length || echoed.some((id) => !excluded.has(id))) return "exclusions";
    const kept = new Set(request.selected_order_ids.filter((id) => !excluded.has(id)));
    const onTimeIds = answer.on_time_order_ids;
    if (!Array.isArray(onTimeIds) || onTimeIds.some((id) => !kept.has(id))) return "baskets outside the selection";
    if (new Set(onTimeIds).size !== onTimeIds.length) return "duplicate";
    if (answer.checked !== kept.size ||
        answer.joint_on_time !== onTimeIds.length) return "counts do not match the baskets";
    return null;
  }

  // ---- Rendering --------------------------------------------------------------------------------------

  function el(tag, className, text) {
    const node = page.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(className, text, onClick) {
    const node = el("button", className, text);
    node.type = "button";
    if (onClick) node.addEventListener("click", onClick);
    return node;
  }

  function mount(root, options = {}) {
    if (!root || root.dataset.rpGroupsMounted) return null;
    root.dataset.rpGroupsMounted = "1";
    const endpoints = { ...DEFAULT_ENDPOINTS, ...(options.endpoints || {}) };
    const request = options.fetch || globalThis.fetch.bind(globalThis);
    const state = {
      data: null, life: null, focus: null, opened: null, marked: new Set(), plans: new Map(),
      stale: false, preview: null, previewSeq: 0, summarySeq: 0, summaryBusy: false,
      summaryController: null, summaryView: null,
      // IS50-RECARGA-0016: each load has a sequence; only the latest answer counts. `generation` changes
      // whenever recorded plans stop being valid, so an old Undo or a late answer cannot bring them back.
      loadSeq: 0, loading: false, loadError: null, generation: 0, notice: null, planSets: 0,
    };

    // A recorded plan is valid only for the snapshot, shelf life and exact baskets it was simulated with.
    function planSignature(group) {
      return orderIdsOf(group).slice().sort().join(",");
    }

    function validPlan(group) {
      const plan = state.plans.get(group.key);
      return Boolean(plan && state.data && plan.snapshot === state.data.snapshot_sha256
        && plan.life === state.life && plan.signature === planSignature(group));
    }

    // The badge carries the recorded figures, so it never reads like the projection with every basket. A plan
    // recorded for several groups keeps its joint total and says so: it is never one group's own result.
    function recordedText(plan) {
      if (plan.option) return t("Recorded option (simulation): orders on time · {on} of {total}", { on: plan.on, total: plan.total });
      return plan.groups > 1
        ? t("Plan recorded for {count} groups together (simulation): orders on time · {on} of {total}", { count: plan.groups, on: plan.on, total: plan.total })
        : t("Plan recorded (simulation): orders on time · {on} of {total}", { on: plan.on, total: plan.total });
    }

    function prunePlans() {
      const before = state.plans.size;
      const groupsByKey = new Map((state.data?.groups || []).map((g) => [g.key, g]));
      const broken = new Set();
      for (const [key, plan] of state.plans) {
        const group = groupsByKey.get(key);
        if (!group || plan.snapshot !== state.data.snapshot_sha256 || plan.signature !== planSignature(group)
          || !state.data.lives.includes(plan.life)) {
          state.plans.delete(key);
          if (plan.set !== undefined) broken.add(plan.set);
        }
      }
      dropSets(state.plans, broken); // a set that lost a member on reload goes whole
      return state.plans.size !== before;
    }

    function selectionKey() {
      if (!state.data) return "";
      const keys = state.data.groups.filter((g) => state.marked.has(g.key)).map((g) => g.key).join("|");
      return String(state.life) + "@" + keys;
    }

    function cancelSummary() {
      state.summarySeq += 1;
      if (state.summaryController) {
        state.summaryController.abort();
        state.summaryController = null;
      }
      state.summaryBusy = false;
      state.summaryView = null;
    }

    root.classList.add("rpg");
    root.setAttribute("aria-busy", "true");

    // With enlarged text, the browser can center a tall row under the sticky
    // header. Reveal its count and cause on keyboard entry only. Never recenter
    // during scrolling, or when the user taps a different part of the row.
    let keyboardFocus = false;
    page.addEventListener("keydown", () => { keyboardFocus = true; }, true);
    page.addEventListener("pointerdown", () => { keyboardFocus = false; }, true);
    root.addEventListener("focusin", ({ target }) => {
      if (!keyboardFocus || !target.classList.contains("rpg-row-open")) return;
      const count = target.querySelector(".rpg-count").getBoundingClientRect();
      const cause = target.querySelector(".rpg-cause").getBoundingClientRect();
      const top = page.querySelector(".topbar")?.getBoundingClientRect().bottom || 0;
      const bottom = page.querySelector(".rp-tabbar")?.getBoundingClientRect().top || globalThis.innerHeight;
      if (target.getBoundingClientRect().top < top || Math.max(count.bottom, cause.bottom) > bottom) {
        target.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
      }
    });

    // The card is named by #rpg-title, so every state draws the same single, translated title. The generic
    // .rpg div itself carries no name.
    function titleHead(descriptionId) {
      const head = el("header", "rpg-head");
      const title = el("h2", "rpg-title", t("Solve by group"));
      title.id = "rpg-title";
      if (descriptionId) title.setAttribute("aria-describedby", descriptionId);
      head.append(title);
      return head;
    }

    // Focus is still with the panel (or nowhere) rather than in another task the person moved to.
    function focusHere() {
      const active = page.activeElement;
      return !active || active === page.body || root.contains(active);
    }

    function renderLoading(moveFocus) {
      barObserver?.disconnect();
      selection = null;
      const keep = moveFocus || page.activeElement?.id === "rpg-title" && root.contains(page.activeElement);
      root.replaceChildren(titleHead(), el("p", "rpg-state", t("Loading groups…")));
      root.setAttribute("aria-busy", "true");
      if (keep) focusTitle(); // Try again: focus waits on the title instead of falling to BODY
    }

    function renderLoadError(moveFocus) {
      const box = el("div", "rpg-state rpg-error");
      box.setAttribute("role", "alert");
      const retry = button("btn btn-secondary", t("Try again"), () => load({ focus: true }));
      box.append(el("p", "", t("Could not load the groups: {reason}", { reason: state.loadError })), retry);
      root.replaceChildren(titleHead(), box);
      if (moveFocus) retry.focus();
    }

    // Predictable focus after a reload asked by the person: the section title, never BODY.
    function focusTitle() {
      const title = page.getElementById("rpg-title");
      if (!title) return;
      title.tabIndex = -1;
      title.focus();
    }

    // IS50-CASO-1940. Leaving from "Check one case" in the group header, and coming back with the same context.
    // A plain click records {phase:"out", at, snapshot, life, group, marked} in sessionStorage (group keys only)
    // and marks the current history entry with rpGroupAt. The shell turns "out" into "back" only on its explicit
    // Monday link. Here the record is restored once, after the list loads, if the way back and the data still
    // agree: the browser Back to this very entry, or the explicit link from the case of this group. Anything else,
    // including a reload, another page, a different snapshot or unknown groups, falls back to the default view.
    const GROUP_RETURN_KEY = "rp.monday.group.v1";
    const GROUP_RETURN_TTL_MS = 15 * 60 * 1000;
    const GROUP_RETURN_KEYS = "at,group,life,marked,phase,snapshot";
    const SNAPSHOT_HEX = /^[0-9a-f]{64}$/;
    let pendingGroupReturn = null;

    function groupStore() {
      try {
        return globalThis.sessionStorage || null;
      } catch {
        return null;
      }
    }

    function onMondayPage() {
      try {
        const here = globalThis.location;
        return here?.pathname === "/monday.html" && !here.search && !here.hash;
      } catch {
        return false;
      }
    }

    function navigationType() {
      try {
        const entry = globalThis.performance?.getEntriesByType?.("navigation")?.[0];
        if (entry?.type) return entry.type;
        const legacy = globalThis.performance?.navigation?.type;
        return legacy === 0 ? "navigate" : legacy === 1 ? "reload" : legacy === 2 ? "back_forward" : "";
      } catch {
        return "";
      }
    }

    function entryMark() {
      try {
        const current = globalThis.history?.state;
        return current && typeof current === "object" ? current.rpGroupAt : undefined;
      } catch {
        return undefined;
      }
    }

    function groupCaseHref(id) {
      return caseHref(id) + "&from=monday&source=group";
    }

    function cameFromGroupCase(group) {
      const urgent = group && mostUrgent(group);
      if (!urgent) return false;
      try {
        const here = globalThis.location;
        const ref = new URL(page.referrer);
        return ref.origin === here.origin && ref.pathname === "/" && !ref.hash && !ref.username && !ref.password
          && Array.from(ref.searchParams).length === 3 && ref.searchParams.get("case") === urgent.id
          && ref.searchParams.get("from") === "monday" && ref.searchParams.get("source") === "group";
      } catch {
        return false;
      }
    }

    function validGroupRecord(rec, now) {
      return Boolean(rec) && typeof rec === "object" && !Array.isArray(rec)
        && Object.keys(rec).sort().join(",") === GROUP_RETURN_KEYS
        && (rec.phase === "out" || rec.phase === "back")
        && Number.isSafeInteger(rec.at) && rec.at <= now && now - rec.at <= GROUP_RETURN_TTL_MS
        && typeof rec.snapshot === "string" && SNAPSHOT_HEX.test(rec.snapshot)
        && typeof rec.life === "string" && rec.life !== ""
        && typeof rec.group === "string" && rec.group !== ""
        && Array.isArray(rec.marked) && rec.marked.every((key) => typeof key === "string" && key !== "")
        && new Set(rec.marked).size === rec.marked.length;
    }

    // Read once at start. An "out" record written from another history entry is left for that entry's Back.
    function takeGroupReturn() {
      if (!onMondayPage()) return null;
      const store = groupStore();
      if (!store) return null;
      let raw;
      try {
        raw = store.getItem(GROUP_RETURN_KEY);
      } catch {
        return null;
      }
      if (raw === null) return null;
      let rec = null;
      try {
        rec = JSON.parse(raw);
      } catch {
        rec = null;
      }
      const nav = navigationType();
      const ours = validGroupRecord(rec, Date.now())
        && (rec.phase === "back" ? nav !== "reload" && nav !== "back_forward" : nav === "back_forward" && entryMark() === rec.at);
      const keep = !ours && rec?.phase === "out" && nav === "navigate" && validGroupRecord(rec, Date.now());
      if (!keep) {
        try {
          store.removeItem(GROUP_RETURN_KEY);
        } catch {
          return null;
        }
      }
      return ours ? rec : null;
    }

    // Checked against the list just loaded. Returns true when the context was put back.
    function applyGroupReturn(data) {
      const rec = pendingGroupReturn;
      pendingGroupReturn = null;
      if (!rec || !validGroupRecord(rec, Date.now()) || rec.snapshot !== data.snapshot_sha256 || !data.lives.includes(rec.life)) return false;
      const byKey = new Map(data.groups.map((g) => [g.key, g]));
      if (!byKey.has(rec.group) || !rec.marked.every((key) => byKey.has(key))) return false;
      if (rec.phase === "back" && !cameFromGroupCase(byKey.get(rec.group))) return false;
      state.life = rec.life;
      state.focus = rec.group;
      state.opened = rec.group;
      state.marked = new Set(rec.marked);
      return true;
    }

    function rememberGroupCase(event, group) {
      if (!event || event.defaultPrevented || (event.button || 0) !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const snapshot = state.data?.snapshot_sha256;
      if (typeof snapshot !== "string" || !SNAPSHOT_HEX.test(snapshot)) return;
      const keys = new Set(state.data.groups.map((g) => g.key));
      const at = Date.now();
      const record = { phase: "out", at, snapshot, life: String(state.life), group: group.key,
        marked: [...state.marked].filter((key) => keys.has(key)) };
      const store = groupStore();
      if (!store) return;
      try {
        store.setItem(GROUP_RETURN_KEY, JSON.stringify(record));
      } catch {
        return; // navigate normally, nothing to restore
      }
      try {
        const current = globalThis.history?.state;
        if (current === null || current === undefined) globalThis.history.replaceState({ rpGroupAt: at }, "");
        else if (typeof current === "object" && !Array.isArray(current)) globalThis.history.replaceState({ ...current, rpGroupAt: at }, "");
      } catch {
        // The explicit way back still works without the history mark.
      }
    }

    // Back from the page cache keeps the page as it was: only drop this entry's own record.
    globalThis.addEventListener?.("pageshow", (event) => {
      if (!event?.persisted || !onMondayPage()) return;
      const store = groupStore();
      try {
        const rec = JSON.parse(store?.getItem(GROUP_RETURN_KEY) ?? "null");
        if (rec?.phase === "out" && rec.at === entryMark()) store.removeItem(GROUP_RETURN_KEY);
      } catch {
        // nothing to drop
      }
    });

    async function load(options = {}) {
      const seq = ++state.loadSeq;
      const moveFocus = options.focus === true || (state.data !== null && (page.activeElement === page.body || root.contains(page.activeElement)));
      state.loading = true;
      state.loadError = null;
      // A queued close from the old dialog must never control the replacement list.
      state.preview = null;
      state.previewSeq += 1;
      renderLoading(moveFocus);
      try {
        const response = await request(endpoints.list, { cache: "no-store", headers: { Accept: "application/json" } });
        const body = await response.json().catch(() => null);
        if (seq !== state.loadSeq) return; // a newer reload was started
        if (response.status === 404 && body?.status === "monday_groups_not_configured") {
          const card = root.closest("#monday-groups-card");
          if (card) {
            // A retry can lose its entire card. Use the page's skip-link destination only if we still own focus.
            const returnToPanel = moveFocus && root.contains(page.activeElement);
            card.hidden = true;
            if (returnToPanel) page.getElementById("monday-main")?.focus();
          }
          return;
        }
        if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
        if (!validList(body)) throw new Error("the answer is not a read-only simulation");
        const sameSnapshot = state.data?.snapshot_sha256 === body.snapshot_sha256;
        const keepLife = sameSnapshot && body.lives.includes(state.life);
        state.data = body;
        state.stale = false;
        state.owners = codeOwners(body.groups);
        state.life = keepLife ? state.life : (body.lives.includes("60") ? "60" : body.lives[body.lives.length - 1]);
        state.marked.clear();
        cancelSummary();
        if (prunePlans() || !sameSnapshot) {
          state.generation += 1; // older Undo and older preview answers are now void
          state.notice = null;
        }
        const restored = applyGroupReturn(body);
        state.loading = false;
        const refocus = moveFocus && focusHere();
        render();
        if (restored) {
          // Keep the reason and the case link together above the mobile navigation.
          const link = root.querySelector(".rpg-detail-head .rpg-actions a");
          link?.focus({ preventScroll: true });
          const title = page.getElementById("rpg-detail-title");
          const back = root.querySelector(".rpg-return");
          const align = () => {
            if (!link || !title || page.activeElement !== link || !globalThis.scrollBy) return;
            const nav = page.querySelector(".rp-tabbar")?.getBoundingClientRect();
            const bottom = nav?.height ? nav.top : globalThis.innerHeight;
            const top = page.querySelector(".topbar")?.getBoundingClientRect().bottom || 0;
            const edge = back?.getBoundingClientRect();
            const end = link.getBoundingClientRect().bottom;
            // Use the rendered header height even before the shell updates its CSS margins.
            const start = edge?.height && end - edge.top + 16 <= bottom - top ? edge.top : title.getBoundingClientRect().top;
            if (start < top + 4 || end > bottom - 4) {
              globalThis.scrollBy({ top: start - top - 8, behavior: "instant" });
            }
          };
          align();
          globalThis.requestAnimationFrame?.(() => globalThis.requestAnimationFrame(align));
        } else if (refocus) focusTitle();
      } catch (error) {
        if (seq !== state.loadSeq) return;
        state.loading = false;
        state.loadError = error.message;
        renderLoadError(moveFocus && focusHere());
      } finally {
        if (seq === state.loadSeq) root.setAttribute("aria-busy", "false");
      }
    }

    function sorted() {
      return sortGroups(state.data.groups, state.life);
    }

    // Leave at least half the usable viewport for choosing the next group.
    // Measure the real controls after font, language and orientation changes.
    let selection = null;
    function fitSelection() {
      if (!selection?.isConnected) return;
      const height = selector => page.querySelector(selector)?.getBoundingClientRect().height || 0;
      const space = globalThis.innerHeight - height(".topbar") - height(".rp-tabbar");
      selection.classList.toggle("is-inline", (selection.getBoundingClientRect().height + 6) * 2 > space);
    }
    const barObserver = typeof globalThis.ResizeObserver === "function" ? new ResizeObserver(fitSelection) : null;
    if (barObserver) globalThis.addEventListener("resize", fitSelection);

    function render() {
      const data = state.data;
      barObserver?.disconnect();
      selection = null;
      root.replaceChildren();
      if (state.stale) {
        const box = el("div", "rpg-state rpg-error");
        box.setAttribute("role", "alert");
        box.append(el("p", "", t("The data changed since this list was loaded. Reload the list.")),
          button("btn btn-secondary", t("Reload"), () => load({ focus: true })));
        root.append(titleHead(), box);
        return;
      }
      if (!data.groups.length) {
        const message = el("p", "rpg-state", t("No held orders to group."));
        message.id = "rpg-empty";
        root.append(titleHead(message.id), message);
        return;
      }
      if (!state.focus || !data.groups.some((g) => g.key === state.focus)) state.focus = sorted()[0].key;
      if (state.opened !== state.focus) state.opened = null; // the shortcut belongs to an explicitly opened group

      const head = titleHead();
      const intro = el("p", "rpg-intro", t("{held} held orders, grouped by the part missing in the most held orders. Everything here is a simulation.", { held: data.held }));
      const rule = el("p", "rpg-rule", t("Grouping says what the orders wait for. The result always comes from one joint simulation of the whole warehouse, never from adding orders simulated alone."));
      head.append(intro, rule, lifePicker());

      const layout = el("div", "rpg-layout");
      layout.append(queue(), detail());
      root.append(head, layout);
      const note = noticeBox();
      if (note) root.append(note);
      selection = selectionBar();
      root.append(selection);
      if (!selection.hidden) {
        if (barObserver) {
          for (const node of [selection, page.querySelector(".topbar"), page.querySelector(".rp-tabbar")]) {
            if (node) barObserver.observe(node);
          }
          fitSelection();
        } else selection.classList.add("is-inline");
      }
    }

    function lifePicker() {
      const box = el("fieldset", "rpg-life");
      box.append(el("legend", "", t("Shelf life assumed for announced shipments")));
      for (const life of state.data.lives) {
        const id = `rpg-life-${life}`;
        const input = el("input");
        Object.assign(input, { type: "radio", name: "rpg-life", id, value: life, checked: life === state.life });
        input.addEventListener("change", () => {
          state.life = life;
          cancelSummary();
          // Plans recorded at another shelf life are not shown as valid; the notice and its Undo refer to them.
          state.generation += 1;
          state.notice = null;
          render();
          page.getElementById(id)?.focus();
        });
        const label = el("label", "", t("{days} days", { days: life }));
        label.htmlFor = id;
        box.append(input, label);
      }
      return box;
    }

    function queue() {
      const section = el("section", "rpg-queue");
      section.setAttribute("aria-labelledby", "rpg-queue-title");
      const top = el("div", "rpg-queue-top");
      const heading = el("h3", "", t("Group queue"));
      heading.id = "rpg-queue-title";
      const all = el("input");
      all.type = "checkbox";
      all.id = "rpg-mark-all";
      const total = state.data.groups.length;
      all.checked = state.marked.size === total;
      all.indeterminate = state.marked.size > 0 && state.marked.size < total;
      all.addEventListener("change", () => {
        if (all.checked) state.data.groups.forEach((g) => state.marked.add(g.key));
        else state.marked.clear();
        cancelSummary();
        render();
        page.getElementById("rpg-mark-all")?.focus();
      });
      const allLabel = el("label", "rpg-mark-all", t("Mark all"));
      allLabel.prepend(all);
      top.append(heading, allLabel);
      section.append(top, el("p", "rpg-hint", t("Sorted by orders on time in the joint simulation.")));
      const keys = el("p", "rpg-keys");
      keys.setAttribute("aria-hidden", "true");
      keys.textContent = t("Keys: j and k move, Enter opens, x marks");
      section.append(keys);

      const { main, small } = splitSmall(sorted());
      const list = el("ul", "rpg-list");
      main.forEach((g) => list.append(row(g)));
      section.append(list);
      if (small.length) {
        section.append(el("h4", "rpg-small-title", t("Others")));
        const smallList = el("ul", "rpg-list rpg-list-small");
        small.forEach((g) => smallList.append(row(g)));
        section.append(smallList);
      }
      section.addEventListener("keydown", onQueueKey);
      return section;
    }

    function row(group) {
      const item = el("li", "rpg-row" + (group.key === state.focus ? " is-focus" : ""));
      item.dataset.key = group.key;
      const open = button("rpg-row-open", undefined, () => {
        state.focus = group.key;
        state.opened = group.key;
        render();
        focusRow(group.key);
      });
      open.setAttribute("aria-current", group.key === state.focus ? "true" : "false");
      const count = el("span", "rpg-count");
      count.append(el("strong", "", String(group.baskets)), el("span", "", t(group.baskets === 1 ? "order" : "orders")));
      const body = el("span", "rpg-row-body");
      body.append(el("span", "rpg-cause", causeText(group)), el("span", "rpg-reason", reasonText(group)));
      const late = group.baskets - onTime(group, state.life);
      const facts = el("span", "rpg-facts");
      facts.append(el("span", "", t("{count} on time", { count: onTime(group, state.life) })));
      if (late > 0) facts.append(el("span", "rpg-late", t("{count} late", { count: late })));
      facts.append(el("span", "", t("earliest ship {date}", { date: day(group.earliest_ship_by) })));
      body.append(facts);
      if (validPlan(group)) body.append(el("span", "rpg-recorded", recordedText(state.plans.get(group.key))));
      open.append(count, body);
      const mark = el("input", "rpg-mark");
      mark.type = "checkbox";
      mark.checked = state.marked.has(group.key);
      mark.setAttribute("aria-label", t("Mark group {name}", { name: causeText(group) }));
      mark.addEventListener("change", () => {
        if (mark.checked) state.marked.add(group.key); else state.marked.delete(group.key);
        cancelSummary();
        render();
        page.querySelector(`.rpg-row[data-key="${CSS.escape(group.key)}"] .rpg-mark`)?.focus();
      });
      item.append(open, mark);
      // IS50-ATALHO-1925. Only the group opened on purpose gets one shortcut to its detail, after the checkbox.
      // In one column the detail sits below the whole queue. Nothing moves until the person activates it.
      if (group.key === state.opened) item.append(jumpButton("rpg-jump", "↓", t("View group"), focusDetailTitle));
      return item;
    }

    function jumpButton(className, icon, label, onClick) {
      const node = button(className, undefined, onClick);
      const mark = el("span", "rpg-jump-icon", icon);
      mark.setAttribute("aria-hidden", "true");
      node.title = label;
      node.append(mark, el("span", "", label));
      return node;
    }

    function focusDetailTitle() {
      const title = page.getElementById("rpg-detail-title");
      if (!title) return;
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      const back = root.querySelector(".rpg-return");
      back?.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
    }

    function focusRow(key) {
      page.querySelector(`.rpg-row[data-key="${CSS.escape(key)}"] .rpg-row-open`)?.focus();
    }

    function onQueueKey(event) {
      if (event.target.closest?.("input, textarea, select") && event.key !== "x") return;
      const keys = [...root.querySelectorAll(".rpg-row")].map((n) => n.dataset.key);
      const current = event.target.closest?.(".rpg-row")?.dataset.key;
      const at = keys.indexOf(current);
      if (event.key === "j" || event.key === "k") {
        event.preventDefault();
        const next = keys[Math.max(0, Math.min(keys.length - 1, (at < 0 ? 0 : at) + (event.key === "j" ? 1 : -1)))];
        focusRow(next);
      } else if (event.key === "x" && current) {
        event.preventDefault();
        if (state.marked.has(current)) state.marked.delete(current); else state.marked.add(current);
        cancelSummary();
        render();
        focusRow(current);
      }
    }

    function detail() {
      const group = state.data.groups.find((g) => g.key === state.focus);
      const section = el("section", "rpg-detail");
      section.setAttribute("aria-labelledby", "rpg-detail-title");
      const head = el("div", "rpg-detail-head");
      const h = el("h3", "", causeText(group));
      h.id = "rpg-detail-title";
      const actions = el("div", "rpg-actions");
      const urgent = mostUrgent(group);
      if (urgent) {
        const link = el("a", "btn btn-secondary", t("Check one case"));
        link.href = groupCaseHref(urgent.id);
        link.addEventListener("click", (event) => rememberGroupCase(event, group));
        actions.append(link);
      }
      actions.append(button("btn btn-primary", t("Apply to group (simulation)"),
        (e) => openPreview([group], orderIdsOf(group), e.currentTarget)));
      head.append(el("p", "rpg-eyebrow", t("Group")), h, actions);
      // The way back sits next to the title, before it in the tab order, and returns to the same row.
      if (state.opened === group.key) head.prepend(jumpButton("rpg-return", "↑", t("Back to group"), () => {
        focusRow(group.key);
        page.activeElement?.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
      }));
      section.append(head);

      const stats = el("dl", "rpg-stats");
      const stat = (label, value, extra) => {
        const box = el("div");
        box.append(el("dt", "", label));
        const dd = el("dd", "", value);
        if (extra) dd.append(extra);
        box.append(dd);
        stats.append(box);
      };
      stat(t("Held orders"), String(group.baskets));
      stat(t("Earliest ship date"), day(group.earliest_ship_by));
      const late = group.baskets - onTime(group, state.life);
      stat(t("Joint simulation at {days} days", { days: state.life }), t("{count} on time", { count: onTime(group, state.life) }),
        late > 0 ? el("span", "rpg-late rpg-stat-late", t("{count} late", { count: late })) : undefined);
      section.append(stats, el("p", "rpg-reason-line", reasonText(group)));
      if (validPlan(group)) {
        const note = el("p", "rpg-hint rpg-plan-note");
        note.append(el("strong", "", recordedText(state.plans.get(group.key))), el("span", "",
          " " + t("Simulating the group again starts with all orders selected.")));
        section.append(note);
      }

      const best = recommendLane(group, state.life);
      if (group.same_solution) section.append(sameLane(group, group.same_solution, best));
      if ((group.similar || []).length) section.append(similarLanes(group, best));
      return section;
    }

    function recommendation(lane, best) {
      if (lane !== best) return null;
      const box = el("p", "rpg-recommended");
      box.append(el("strong", "", t("Recommended")), el("span", "", " " + t("Most orders on time at {days} days: {on} of {total}.",
        { on: onTime(lane, state.life), total: lane.baskets, days: state.life })));
      return box;
    }

    function sameLane(group, lane, best) {
      const box = el("section", "rpg-lane" + (lane === best ? " is-best" : ""));
      box.append(el("h4", "", t("Same solution")), el("p", "rpg-hint", t("Orders missing only {sku}.", { sku: group.main_sku || "" })));
      if (!group.main_sku) box.lastChild.textContent = t("All orders in this group wait for the same thing.");
      const rec = recommendation(lane, best);
      if (rec) box.append(rec);
      box.append(laneFacts(lane), button("btn btn-primary", t("Apply to group (simulation)"),
        (e) => openPreview([group], lane.order_ids, e.currentTarget, lane)));
      return box;
    }

    function laneFacts(lane) {
      const facts = el("p", "rpg-facts");
      facts.append(el("span", "", t(lane.baskets === 1 ? "{count} order" : "{count} orders", { count: lane.baskets })),
        el("span", "", t("earliest ship {date}", { date: day(lane.earliest_ship_by) })),
        el("span", "", t("{count} on time", { count: onTime(lane, state.life) })));
      const late = lane.baskets - onTime(lane, state.life);
      if (late > 0) facts.append(el("span", "rpg-late", t("{count} late", { count: late })));
      return facts;
    }

    function similarLanes(group, best) {
      const box = el("section", "rpg-similar");
      box.append(el("h4", "", t("Similar, different solution")),
        el("p", "rpg-hint", t("Same main part plus other missing parts. Each column is one combination.")));
      const columns = el("div", "rpg-columns");
      group.similar.slice(0, TOP_VARIANTS).forEach((lane) => {
        const col = el("article", "rpg-column" + (lane === best ? " is-best" : ""));
        const chips = el("p", "rpg-chips");
        lane.extra_skus.forEach((sku) => chips.append(el("span", "rpg-chip", "+" + sku)));
        col.append(chips);
        const rec = recommendation(lane, best);
        if (rec) col.append(rec);
        col.append(laneFacts(lane), button("btn btn-secondary", t("Apply"), (e) => openPreview([group], lane.order_ids, e.currentTarget, lane)));
        columns.append(col);
      });
      box.append(columns);
      const rest = group.similar.slice(TOP_VARIANTS);
      if (rest.length) {
        const more = el("details", "rpg-more");
        more.append(el("summary", "", t("{count} more combinations", { count: rest.length })));
        const table = el("table", "rpg-table");
        const head = el("tr");
        [t("Extra parts"), t("Orders"), t("Earliest ship date"), t("On time at {days} days", { days: state.life }), ""].forEach((label) => head.append(el("th", "", label)));
        const thead = el("thead");
        thead.append(head);
        table.append(thead);
        const body = el("tbody");
        rest.forEach((lane) => {
          const tr = el("tr");
          tr.append(el("td", "", lane.extra_skus.join(", ")), el("td", "", String(lane.baskets)),
            el("td", "", day(lane.earliest_ship_by)), el("td", "", String(onTime(lane, state.life))));
          const cell = el("td");
          cell.append(button("rpg-link", t("Apply"), (e) => openPreview([group], lane.order_ids, e.currentTarget, lane)));
          tr.append(cell);
          body.append(tr);
        });
        table.append(body);
        more.append(table);
        box.append(more);
      }
      return box;
    }

    function selectionBar() {
      const bar = el("div", "rpg-bar");
      bar.setAttribute("role", "region");
      bar.setAttribute("aria-label", t("Selected groups"));
      const groups = state.data.groups.filter((g) => state.marked.has(g.key));
      if (!groups.length) {
        bar.hidden = true;
        return bar;
      }
      const baskets = groups.reduce((n, g) => n + g.baskets, 0);
      const countKey = groups.length === 1
        ? (baskets === 1 ? "{count} group marked · {orders} order" : "{count} group marked · {orders} orders")
        : (baskets === 1 ? "{count} groups marked · {orders} order" : "{count} groups marked · {orders} orders");
      const applyKey = groups.length === 1
        ? "Apply to {count} group (simulation)"
        : "Apply to {count} groups (simulation)";
      bar.append(el("p", "rpg-bar-count", t(countKey, { count: groups.length, orders: baskets })));
      const ai = button("btn btn-secondary", t("Suggest a point of attention (AI)"), () => summarize(groups, ai));
      ai.id = "rpg-ai-button";
      ai.disabled = state.summaryBusy;
      bar.append(ai, button("btn btn-primary", t(applyKey, { count: groups.length }),
        (e) => openPreview(groups, groups.flatMap(orderIdsOf), e.currentTarget)));
      const out = el("div", "rpg-ai");
      out.id = "rpg-ai";
      out.setAttribute("aria-live", "polite");
      const currentKey = selectionKey();
      if (state.summaryBusy) {
        out.append(el("p", "rpg-ai-wait", t("The AI is reading the calculated facts…")));
      } else if (state.summaryView && state.summaryView.key === currentKey) {
        if (state.summaryView.kind === "ok") {
          const card = el("div", "rpg-ai-card");
          card.append(
            el("p", "rpg-ai-label", t("AI suggestion, check the facts")),
            el("p", "rpg-ai-text", formatSummaryAnswer(state.summaryView.data))
          );
          out.append(card);
        } else if (state.summaryView.kind === "error") {
          out.append(el("p", "rpg-ai-error",
            t("The AI summary is unavailable: {reason}. The calculated facts above still hold.", {
              reason: t(state.summaryView.reasonKey),
            })));
        }
      }
      bar.append(out);
      return bar;
    }

    async function summarize(groups, trigger) {
      if (state.summaryBusy) return;
      const out = page.getElementById("rpg-ai");
      const sentHash = state.data.snapshot_sha256;
      const seq = ++state.summarySeq;
      const snapKey = selectionKey();
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      state.summaryController = controller;
      state.summaryBusy = true;
      state.summaryView = null;
      trigger.disabled = true;
      out?.replaceChildren(el("p", "rpg-ai-wait", t("The AI is reading the calculated facts…")));
      try {
        const fetchOpts = {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            snapshot_sha256: state.data.snapshot_sha256,
            life_days: Number(state.life),
            group_keys: groups.map((g) => g.key),
            selected_order_ids: groups.flatMap(orderIdsOf),
            excluded_order_ids: [],
          }),
        };
        if (controller) fetchOpts.signal = controller.signal;
        const response = await request(endpoints.summary, fetchOpts);
        // Both 409 contracts (changed snapshot or unverified groups) preclude
        // relying on these records. Never keep them on a malformed 409 either.
        // A stale response can outlive a reload that returned the very same hash.
        if (state.data?.snapshot_sha256 !== sentHash) return;
        if (response.status === 409) {
          state.stale = true;
          rejectSnapshot();
          if (!state.preview) showReload();
          return;
        }
        const body = await response.json().catch(() => null);
        if (seq !== state.summarySeq || selectionKey() !== snapKey) return;
        if (!response.ok) {
          throw Object.assign(new Error("summary_http_error"), { reasonKey: summaryErrorKey(response, body) });
        }
        const parsed = parseSummaryAnswer(body);
        if (!parsed) {
          throw Object.assign(new Error("summary_invalid_payload"), { reasonKey: "the summary request could not be completed" });
        }
        state.summaryView = { key: snapKey, kind: "ok", data: parsed };
        const card = el("div", "rpg-ai-card");
        card.append(
          el("p", "rpg-ai-label", t("AI suggestion, check the facts")),
          el("p", "rpg-ai-text", formatSummaryAnswer(parsed))
        );
        page.getElementById("rpg-ai")?.replaceChildren(card);
      } catch (error) {
        if (seq !== state.summarySeq || selectionKey() !== snapKey) return;
        const reasonKey = error?.reasonKey || "the summary request could not be completed";
        state.summaryView = { key: snapKey, kind: "error", reasonKey };
        page.getElementById("rpg-ai")?.replaceChildren(el("p", "rpg-ai-error",
          t("The AI summary is unavailable: {reason}. The calculated facts above still hold.", {
            reason: t(reasonKey),
          })));
      } finally {
        if (seq === state.summarySeq) {
          state.summaryBusy = false;
          state.summaryController = null;
          const current = root.querySelector("#rpg-ai-button");
          if (current) current.disabled = false;
        }
      }
    }

    // ---- Preview sheet ------------------------------------------------------------------------------

    // Each sheet is one session that owns its dialog. The browser fires "close" in a later task, so Escape then
    // Enter can open a new sheet first. The older sheet leaves at once, and its late event ends only itself.
    function openPreview(groups, orderIds, opener, lane) {
      const shipBy = new Map();
      groups.forEach((g) => lanesOf(g).forEach((l) => l.order_ids.forEach((id, i) => shipBy.set(id, (l.ship_by || [])[i] || l.earliest_ship_by))));
      root.querySelectorAll(".rpg-sheet").forEach((node) => node.remove());
      const dialog = el("dialog", "rpg-sheet");
      const p = { groups, lane, ids: [...orderIds], excluded: new Set(), result: null, error: null, busy: false, shipBy,
        dialog, returnFocus: opener || null };
      state.preview = p;
      dialog.setAttribute("aria-labelledby", "rpg-sheet-title");
      dialog.addEventListener("close", () => closePreview(p));
      dialog.addEventListener("cancel", (e) => { e.preventDefault(); dialog.close(); });
      root.append(dialog);
      renderPreview();
      if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "");
      dialog.querySelector(".rpg-sheet-close")?.focus();
      runPreview();
    }

    function closePreview(p) {
      p.dialog.remove();
      if (state.preview !== p) return; // a newer sheet owns the panel, its state and the focus
      state.preview = null;
      state.previewSeq += 1; // answers that arrive after closing are ignored
      if (state.stale) {
        showReload();
        return;
      }
      // Native focus restoration precedes the queued close event. Keep a newer Tab destination.
      const active = page.activeElement;
      if (!active || active === page.body || active === page.documentElement || p.dialog.contains(active)) {
        if (p.returnFocus?.isConnected) p.returnFocus.focus();
      }
    }

    // Escape can close the sheet without reloading. Invalidate the visible record now. Idempotent.
    function invalidateStaleSnapshot() {
      if (!state.plans.size && !state.notice && !state.summaryView && !state.summaryBusy) return;
      state.plans.clear();
      state.generation += 1;
      state.notice = null;
      cancelSummary();
      root.querySelectorAll(".rpg-recorded, .rpg-plan-note, .rpg-toast").forEach((node) => node.remove());
      root.querySelector("#rpg-ai")?.replaceChildren();
    }

    function showReload() {
      if (state.loading || state.loadError) return;
      const moveFocus = focusHere();
      render();
      if (moveFocus) root.querySelector(".rpg-error .btn")?.focus();
    }

    function rejectSnapshot() {
      invalidateStaleSnapshot();
      if (!state.preview) return;
      state.previewSeq += 1;
      state.preview.result = null;
      state.preview.busy = false;
      state.preview.error = { snapshot: true };
      renderPreview();
    }

    async function runPreview() {
      const p = state.preview;
      if (!p || state.stale) return;
      const origin = page.activeElement?.dataset?.focusKey;
      const seq = ++state.previewSeq;
      const sent = state.data; // a successful reload can return the same hash in a new object
      const body = { snapshot_sha256: state.data.snapshot_sha256, life_days: Number(state.life),
        selected_order_ids: p.ids, excluded_order_ids: p.ids.filter((id) => p.excluded.has(id)) };
      p.busy = true;
      p.error = null;
      p.result = null; // no older answer stays on screen, or can be recorded, while this one is computed
      renderPreview();
      try {
        const generation = state.generation;
        const response = await request(endpoints.preview, {
          method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body),
        });
        const answer = await response.json().catch(() => null);
        // A conflict applies to all previews of this snapshot, even after Escape.
        // Finish a replacement sheet explicitly, or its superseded reply can leave it busy forever.
        if (response.status === 409 && body.snapshot_sha256 === state.data?.snapshot_sha256) {
          rejectSnapshot();
          return;
        }
        if (state.data !== sent || seq !== state.previewSeq || state.preview !== p || generation !== state.generation) return;
        if (isSimulationBusy(response.status, answer)) throw Object.assign(new Error("busy"), { busy: true });
        if (!response.ok) throw new Error(answer?.error || `HTTP ${response.status}`);
        const problem = previewProblem(answer, body, state.data.snapshot_sha256);
        if (problem === "snapshot") throw Object.assign(new Error("snapshot"), { snapshot: true });
        if (problem) throw Object.assign(new Error(problem), { mismatch: true });
        p.result = { ...answer, onTime: new Set(answer.on_time_order_ids) };
      } catch (error) {
        if (state.data !== sent || seq !== state.previewSeq || state.preview !== p) return;
        p.result = null;
        if (error?.snapshot) invalidateStaleSnapshot();
        p.error = error;
      }
      p.busy = false;
      renderPreview(origin);
    }

    // Retry after a busy or inconsistent response: one click starts one new attempt with the same selection. A second click while it
    // runs does nothing.
    function retryPreview() {
      const p = state.preview;
      if (!p || p.busy) return;
      runPreview();
    }

    function renderPreview(origin) {
      const p = state.preview;
      if (!p) return;
      const dialog = p.dialog;
      const keepFocus = page.activeElement && dialog.contains(page.activeElement) ? page.activeElement.dataset.focusKey : null;
      dialog.replaceChildren();
      const head = el("header", "rpg-sheet-head");
      const title = el("h3", "", p.groups.length > 1
        ? t("Apply to {count} groups (simulation)", { count: p.groups.length })
        : t("Apply to group (simulation)"));
      title.id = "rpg-sheet-title";
      const close = button("rpg-sheet-close", "×", () => dialog.close());
      close.setAttribute("aria-label", t("Close"));
      close.dataset.focusKey = "close";
      head.append(title, close);
      dialog.append(head);

      const status = el("div", "rpg-sheet-status");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.tabIndex = -1; // keeps keyboard focus in the dialog while a retried simulation runs
      status.dataset.focusKey = "status";
      const kept = p.ids.filter((id) => !p.excluded.has(id)).length;
      if (p.busy) status.append(el("p", "rpg-busy", t("Recalculating the joint simulation…")));
      else if (p.error?.snapshot) {
        status.append(el("p", "rpg-error", t("The data changed since this list was loaded. Reload the list.")),
          button("btn btn-secondary", t("Reload"), () => { p.returnFocus = null; dialog.close(); load({ focus: true }); }));
      } else if (p.error?.busy || p.error?.mismatch) {
        const retry = button("btn btn-secondary rpg-retry", t("Try again"), retryPreview);
        retry.dataset.focusKey = "retry";
        // Store only a diagnostic code on the current status, never order IDs.
        if (p.error.mismatch) status.dataset.reason = p.error.message;
        const reason = p.error.busy ? busyText() : t({
          duplicate: "The result counts an order twice. Nothing was recorded.",
          exclusions: "The excluded orders do not match your selection.",
          life: "The shelf life does not match your selection.",
        }[p.error.message] || "The result does not match your selection. Try again.");
        status.append(el("p", "rpg-error", reason), retry);
      } else if (p.error) {
        status.append(el("p", "rpg-error", t("Could not run the simulation: {reason}", { reason: p.error.message })),
          button("btn btn-secondary", t("Try again"), runPreview));
      } else if (p.result) {
        status.append(el("p", "rpg-big", t("Joint simulation: orders on time · {on} of {total}", { on: p.result.joint_on_time, total: kept })));
      }
      status.append(el("p", "rpg-hint", t("Assumed shelf life: {days} days. Uncheck orders to recalculate.", { days: state.life })));
      dialog.append(status);

      const list = el("div", "rpg-sheet-list");
      p.groups.forEach((group) => {
        const ids = p.ids.filter((id) => orderIdsOf(group).includes(id));
        if (!ids.length) return;
        const block = el("section", "rpg-sheet-group");
        const gh = el("div", "rpg-sheet-group-head");
        gh.append(el("h4", "", causeText(group)));
        const urgent = mostUrgent(group);
        if (urgent && p.groups.length > 1) {
          const shown = orderLabel(urgent.id, state.owners);
          const link = el("a", "rpg-link", t("Check") + " " + shown);
          link.href = caseHref(urgent.id);
          if (shown !== urgent.id) link.title = urgent.id;
          else link.addEventListener("focus", () => {
            // At large text sizes Tab can reveal only the beginning of a shared code.
            // Move just the inner list, keeping the surrounding dialog in place.
            const frame = list.getBoundingClientRect?.();
            if (!frame) return;
            const box = link.getBoundingClientRect();
            if (box.top < frame.top || box.bottom > frame.bottom) {
              list.scrollTop += (box.top + box.bottom - frame.top - frame.bottom) / 2;
            }
          });
          gh.append(link);
        }
        block.append(gh);
        const ul = el("ul", "rpg-baskets");
        ids.sort((a, b) => String(p.shipBy.get(a)).localeCompare(String(p.shipBy.get(b))) || a.localeCompare(b)).forEach((id) => {
          const li = el("li");
          const box = el("input");
          box.type = "checkbox";
          box.checked = !p.excluded.has(id);
          box.disabled = state.stale;
          box.id = "rpg-b-" + id;
          box.dataset.focusKey = id;
          box.addEventListener("change", () => {
            if (box.checked) p.excluded.delete(id); else p.excluded.add(id);
            runPreview();
          });
          const label = el("label");
          label.htmlFor = box.id;
          const code = el("code", "", orderLabel(id, state.owners));
          if (code.textContent !== id) code.title = id;
          label.append(code, el("span", "rpg-ship", day(p.shipBy.get(id))));
          let status = "";
          if (p.excluded.has(id)) status = t("Order left out");
          else if (p.result) status = p.result.onTime.has(id) ? t("Order on time") : t("Order late");
          const tag = el("span", "rpg-tag" + (status && p.result && !p.excluded.has(id) && !p.result.onTime.has(id) ? " is-late" : ""), status);
          label.append(tag);
          li.append(box, label);
          ul.append(li);
        });
        block.append(ul);
        list.append(block);
      });
      dialog.append(list);

      const foot = el("footer", "rpg-sheet-foot");
      const record = button("btn btn-primary", t("Record plan (simulation)"), () => recordPlan());
      record.disabled = !p.result || p.busy || p.result.checked === 0;
      record.dataset.focusKey = "record";
      const cancel = button("btn btn-secondary", t("Cancel"), () => dialog.close());
      cancel.dataset.focusKey = "cancel";
      foot.append(el("p", "rpg-hint", p.result?.checked === 0
        ? t("Select at least one order to record a plan.") : t("Recorded plans are kept only on this page.")), cancel, record);
      dialog.append(foot);
      // Focus that was on the retry (or on the status that replaced it) stays in the dialog: on the retry
      // button if the service is busy again, otherwise on the status that now shows the new result.
      if (p.error?.snapshot && keepFocus) status.querySelector("button")?.focus();
      else if (keepFocus === "retry" || keepFocus === "status") (dialog.querySelector(".rpg-retry") || status).focus();
      else if (keepFocus) dialog.querySelector(`[data-focus-key="${CSS.escape(keepFocus)}"]`)?.focus();

      // At large text sizes the list may scroll the retry out of view. Avoid
      // interrupting someone who moved on to another control while waiting.
      if ((p.error?.busy || p.error?.mismatch) && keepFocus === origin && keepFocus && p.ids.includes(keepFocus)) {
        const retry = status.querySelector(".rpg-retry");
        const error = status.querySelector(".rpg-error");
        const frame = dialog.getBoundingClientRect?.();
        if (frame && (error.getBoundingClientRect().top < frame.top || retry.getBoundingClientRect().bottom > frame.bottom)) {
          retry.focus({ preventScroll: true });
          status.scrollIntoView({ block: "start", behavior: "instant" });
          if (retry.getBoundingClientRect().bottom > frame.bottom) retry.scrollIntoView({ block: "nearest", behavior: "instant" });
        }
      }
    }

    function recordPlan() {
      const p = state.preview;
      if (state.stale || !p?.result || p.result.checked === 0 || p.result.snapshot_sha256 !== state.data.snapshot_sha256 || String(p.result.life_days) !== String(state.life)) return;
      const before = new Map(state.plans);
      const summary = { on: p.result.joint_on_time, total: p.result.checked };
      // Only groups contributing a checked basket participated. Keep any unrelated prior record intact.
      const kept = new Set(p.ids.filter((id) => !p.excluded.has(id)));
      const participants = p.groups.filter((group) => orderIdsOf(group).some((id) => kept.has(id)));
      // A real replacement: every earlier set holding one of these groups goes whole, other sets stay.
      dropSets(state.plans, new Set(participants.map((g) => state.plans.get(g.key)?.set).filter((set) => set !== undefined)));
      const set = ++state.planSets; // identity of this simulation, never inferred from equal totals
      participants.forEach((g) => state.plans.set(g.key, { ...summary, set, groups: participants.length, option: !!p.lane, life: state.life, excluded: [...p.excluded],
        snapshot: state.data.snapshot_sha256, signature: planSignature(g) }));
      const generation = state.generation;
      state.notice = { summary, generation, undo: () => {
        if (generation !== state.generation) return; // reload or life change made this Undo obsolete
        state.plans = before;
        prunePlans();
      } };
      p.returnFocus = null;
      p.dialog.close();
      render();
      root.querySelector(".rpg-toast .btn")?.focus();
    }

    // The notice sits in the page flow, before the selection bar, so it never covers a button.
    function noticeBox() {
      const n = state.notice;
      if (!n || n.generation !== state.generation) return null;
      const box = el("div", "rpg-toast");
      box.setAttribute("role", "status");
      box.append(el("p", "", t("Plan recorded in simulation: orders on time · {on} of {total}. Nothing changed in the warehouse.", n.summary)),
        button("btn btn-secondary", t("Undo"), () => {
          state.notice = null;
          n.undo();
          render();
          focusTitle();
        }));
      return box;
    }

    // A language change only re-draws the current view; it never brings back data from an older load.
    page.addEventListener("holidayrush:languagechange", () => {
      if (state.loading) renderLoading();
      else if (state.loadError) renderLoadError(false);
      else if (state.data) render();
    });
    pendingGroupReturn = takeGroupReturn();
    load();
    return { reload: load, state };
  }

  const api = { mount, sortGroups, splitSmall, recommendLane, mostUrgent, previewProblem, isSimulationBusy, busyText, BUSY_KEY, validList, orderIdsOf, codeOwners, orderLabel, parseSummaryAnswer, formatSummaryAnswer, summaryErrorKey };
  globalThis.RushProofGroups = api;
  if (typeof module === "object" && module.exports) module.exports = { ...api, dropSets };
  if (page) {
    const start = () => page.querySelectorAll("[data-rushproof-groups]").forEach((node) => mount(node));
    if (page.readyState === "loading") page.addEventListener("DOMContentLoaded", start, { once: true });
    else start();
  }
})();
