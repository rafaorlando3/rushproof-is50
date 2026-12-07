(function () {
  "use strict";

  const ENDPOINT = "/api/public-cases";
  const CONDITIONS = ["eligible_arrival", "expiry_boundary", "arrives_late"];
  const METRICS = ["fefo", "rushproof", "exact_ceiling"];
  const DIGEST_RE = /^[a-f0-9]{64}$/;
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  function showCopy(element, source, values = {}) {
    if (!element) return;
    if (globalThis.HolidayRushLanguage && typeof globalThis.HolidayRushLanguage.message === "function") {
      globalThis.HolidayRushLanguage.message(element, source, values);
      return;
    }
    element.textContent = source.replace(/\{([A-Za-z_]+)\}/g, (token, key) =>
      Object.hasOwn(values, key) ? String(values[key]) : token
    );
  }

  function isSafeNonNegativeInt(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  }

  function isSafePositiveInt(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  }

  function isNonEmptyString(value, maxLen) {
    return (
      typeof value === "string"
      && value.length > 0
      && value.length <= maxLen
      && value.trim() === value
    );
  }

  function isCanonicalDate(value) {
    if (typeof value !== "string" || !ISO_DATE_RE.test(value) || value.startsWith("0000-")) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function validateTriple(triple, maxBaskets) {
    if (!triple || typeof triple !== "object" || Array.isArray(triple)
        || Object.keys(triple).length !== METRICS.length) return null;
    const { fefo, rushproof, exact_ceiling } = triple;
    if (!isSafeNonNegativeInt(fefo) || !isSafeNonNegativeInt(rushproof) || !isSafeNonNegativeInt(exact_ceiling)) {
      return null;
    }
    if (exact_ceiling > maxBaskets || fefo > exact_ceiling || rushproof > exact_ceiling) {
      return null;
    }
    return { fefo, rushproof, exact_ceiling };
  }

  function recordCaseIdentity(row, seenIds, seenDays) {
    if (!row || typeof row !== "object" || Array.isArray(row)
        || !isNonEmptyString(row.id, 128) || row.id === "all" || seenIds.has(row.id)
        || !isCanonicalDate(row.date) || !isNonEmptyString(row.outlet, 64)
        || !isSafePositiveInt(row.baskets)) return false;
    const storeDay = `${row.date}/${row.outlet}`;
    if (seenDays.has(storeDay)) return false;
    seenIds.add(row.id);
    seenDays.add(storeDay);
    return true;
  }

  function validatePayload(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (data.schema_version !== 1) return null;
    if (data.kind !== "public_inputs_simulation") return null;
    if (typeof data.evidence_sha256 !== "string" || !DIGEST_RE.test(data.evidence_sha256)) return null;

    const sample = data.sample;
    if (!sample || typeof sample !== "object" || Array.isArray(sample) || Object.keys(sample).length !== 4) return null;
    if (
      !isSafePositiveInt(sample.baskets)
      || !isSafePositiveInt(sample.days)
      || !isSafePositiveInt(sample.outlets)
      || !isSafeNonNegativeInt(sample.excluded_days)
    ) {
      return null;
    }

    if (!Array.isArray(data.cases) || data.cases.length === 0) return null;
    if (!data.totals || typeof data.totals !== "object" || Array.isArray(data.totals)
        || Object.keys(data.totals).length !== CONDITIONS.length) return null;
    const excluded = data.excluded === undefined ? [] : data.excluded;
    if (!Array.isArray(excluded) || excluded.length !== sample.excluded_days) return null;

    const cleanTotals = {};
    for (const cond of CONDITIONS) {
      const triple = validateTriple(data.totals[cond], sample.baskets);
      if (!triple) return null;
      cleanTotals[cond] = triple;
    }

    const seenIds = new Set();
    const seenDays = new Set();
    const cleanCases = [];
    let sumBaskets = 0;
    const sums = {
      eligible_arrival: { fefo: 0, rushproof: 0, exact_ceiling: 0 },
      expiry_boundary: { fefo: 0, rushproof: 0, exact_ceiling: 0 },
      arrives_late: { fefo: 0, rushproof: 0, exact_ceiling: 0 },
    };

    for (const raw of data.cases) {
      if (!recordCaseIdentity(raw, seenIds, seenDays)) return null;
      if (!raw.results || typeof raw.results !== "object" || Array.isArray(raw.results)
          || Object.keys(raw.results).length !== CONDITIONS.length) return null;

      const cleanResults = {};
      for (const cond of CONDITIONS) {
        const triple = validateTriple(raw.results[cond], raw.baskets);
        if (!triple) return null;
        cleanResults[cond] = triple;
        sums[cond].fefo += triple.fefo;
        sums[cond].rushproof += triple.rushproof;
        sums[cond].exact_ceiling += triple.exact_ceiling;
      }
      if (METRICS.some(key => cleanResults.expiry_boundary[key] !== cleanResults.arrives_late[key])) return null;

      sumBaskets += raw.baskets;
      cleanCases.push({
        id: raw.id,
        date: raw.date,
        outlet: raw.outlet,
        baskets: raw.baskets,
        results: cleanResults,
      });
    }
    if (excluded.some(row => !recordCaseIdentity(row, seenIds, seenDays))) return null;

    if (sumBaskets !== sample.baskets || cleanCases.length !== sample.days
        || new Set(cleanCases.map(item => item.outlet)).size !== sample.outlets) return null;
    for (const cond of CONDITIONS) {
      if (
        sums[cond].fefo !== cleanTotals[cond].fefo
        || sums[cond].rushproof !== cleanTotals[cond].rushproof
        || sums[cond].exact_ceiling !== cleanTotals[cond].exact_ceiling
      ) {
        return null;
      }
    }

    return {
      schema_version: 1,
      kind: data.kind,
      sample: {
        baskets: sample.baskets,
        days: sample.days,
        outlets: sample.outlets,
        excluded_days: sample.excluded_days,
      },
      cases: cleanCases,
      totals: cleanTotals,
      evidence_sha256: data.evidence_sha256,
    };
  }

  function getElements() {
    const day = document.getElementById("public-case-day");
    const condition = document.getElementById("public-case-condition");
    const controls = document.getElementById("public-case-controls");
    const status = document.getElementById("public-case-status");
    const linkStatus = document.getElementById("public-case-link-status");
    const retry = document.getElementById("public-case-retry");
    const baskets = document.getElementById("public-case-baskets");
    const fefo = document.getElementById("public-case-fefo");
    const rushproof = document.getElementById("public-case-rushproof");
    const ceiling = document.getElementById("public-case-ceiling");
    const rates = ["fefo", "rushproof", "ceiling"].map(key => document.getElementById(`public-case-${key}-rate`));
    const download = document.getElementById("public-case-download");
    const auditInstructions = document.getElementById("public-case-audit-instructions");
    const auditCommand = document.getElementById("public-case-audit-command");
    if (!day || !condition || !controls || !status || !baskets || !fefo || !rushproof || !ceiling || !download) {
      return null;
    }
    return { day, condition, controls, status, linkStatus, retry, baskets, fefo, rushproof, ceiling, download, rates,
      auditInstructions, auditCommand };
  }

  function clearDynamicDayOptions(select) {
    const children = Array.from(select.children || []);
    for (const child of children) {
      if (child.value !== "all") {
        if (typeof child.remove === "function") {
          child.remove();
        } else if (typeof select.removeChild === "function") {
          select.removeChild(child);
        }
      }
    }
  }

  function showUnavailable(els) {
    clearViewHandlers();
    els.controls.hidden = true;
    clearDynamicDayOptions(els.day);
    els.day.value = "all";
    els.baskets.textContent = "";
    els.fefo.textContent = "";
    els.rushproof.textContent = "";
    els.ceiling.textContent = "";
    for (const rate of els.rates) if (rate) rate.textContent = "";
    els.download.hidden = true;
    els.download.removeAttribute("href");
    els.download.removeAttribute("download");
    if (els.auditCommand) els.auditCommand.textContent = "";
    showCopy(els.auditInstructions, "");
    if (els.retry) els.retry.hidden = false;
    showCopy(
      els.status,
      "Public-input simulation cases are unavailable for this session."
    );
  }

  function resolveCondition(select) {
    return CONDITIONS.includes(select.value) ? select.value : CONDITIONS[0];
  }

  function readSelection(byId) {
    const params = new URLSearchParams(globalThis.location?.search);
    const days = params.getAll("day");
    const conditions = params.getAll("condition");
    const day = days[0] ?? "all";
    const condition = conditions[0] ?? CONDITIONS[0];
    const invalid = days.length > 1 || conditions.length > 1 || (day !== "all" && !byId.has(day))
      || !CONDITIONS.includes(condition);
    return invalid ? {day: "all", condition: CONDITIONS[0], invalid} : {day, condition, invalid};
  }

  function writeSelection(day, condition) {
    const {location, history} = globalThis;
    if (!location || !history) return;
    const params = new URLSearchParams(location.search);
    params.delete("day");
    params.delete("condition");
    if (day !== "all") params.set("day", day);
    if (condition !== CONDITIONS[0]) params.set("condition", condition);
    const query = params.toString();
    const search = query ? "?" + query : "";
    if (search !== location.search) {
      try {
        history.replaceState(history.state, "", location.pathname + search + location.hash);
      } catch (error) {
        if (error?.name !== "SecurityError") throw error;
        // Embedded browsers may block address changes after the comparison is verified.
      }
    }
  }

  let activeCleanup = null;
  let activeRequest = null;

  function clearViewHandlers() {
    activeCleanup?.();
    activeCleanup = null;
  }

  function render(data) {
    const els = getElements();
    if (!els) return false;
    clearViewHandlers();

    const validated = validatePayload(data);
    if (!validated) {
      showUnavailable(els);
      return false;
    }

    const byId = new Map();
    clearDynamicDayOptions(els.day);
    for (const item of validated.cases) {
      byId.set(item.id, item);
      const option = document.createElement("option");
      option.value = item.id;
      showCopy(option, "{date} · {outlet} ({baskets} baskets)", {
        date: item.date,
        outlet: item.outlet,
        baskets: item.baskets,
      });
      els.day.appendChild(option);
    }

    const selection = readSelection(byId);
    els.day.value = selection.day;
    els.condition.value = selection.condition;
    if (els.linkStatus) {
      els.linkStatus.hidden = !selection.invalid;
      if (selection.invalid) {
        showCopy(els.linkStatus, "This comparison link is unavailable. Showing all tested days with an eligible receipt.");
      }
    }
    if (selection.invalid) writeSelection(selection.day, selection.condition);

    function updateView() {
      const cond = resolveCondition(els.condition);
      const selected = byId.get(els.day.value);
      const counts = selected ? selected.results[cond] : validated.totals[cond];
      const baskets = selected?.baskets ?? validated.sample.baskets;
      els.baskets.textContent = String(baskets);
      els.fefo.textContent = String(counts.fefo);
      els.rushproof.textContent = String(counts.rushproof);
      els.ceiling.textContent = String(counts.exact_ceiling);
      const locale = document.documentElement?.lang || "en";
      const percent = new Intl.NumberFormat(locale, {
        style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
      const methodCounts = [counts.fefo, counts.rushproof, counts.exact_ceiling];
      els.rates.forEach((rate, index) => {
        if (rate) rate.textContent = percent.format(methodCounts[index] / baskets);
      });
      if (selected) {
        showCopy(els.status, "Showing {date} ({outlet}) for {baskets} baskets. Simulation counts only.", selected);
      } else {
        const { days, outlets, excluded_days: excluded, baskets } = validated.sample;
        showCopy(els.status,
          "Showing simulated totals for {baskets} baskets across {days} store-day cases from {outlets} stores. The comparison excludes {excluded} store-day cases.",
          { days, outlets, excluded, baskets });
      }
      showCopy(
        els.auditInstructions,
        "The JSON includes all tested days and receipt conditions. Save it in the source folder and run this command there to verify the counts and evidence digest."
      );
    }

    function selectComparison() {
      if (els.linkStatus) els.linkStatus.hidden = true;
      writeSelection(byId.has(els.day.value) ? els.day.value : "all", resolveCondition(els.condition));
      updateView();
    }

    els.day.addEventListener("change", selectComparison);
    els.condition.addEventListener("change", selectComparison);
    document.addEventListener?.("holidayrush:languagechange", updateView);
    activeCleanup = () => {
      els.day.removeEventListener("change", selectComparison);
      els.condition.removeEventListener("change", selectComparison);
      document.removeEventListener?.("holidayrush:languagechange", updateView);
    };

    const filename = "holiday-rush-public-cases-" + validated.evidence_sha256.slice(0, 12) + ".json";
    els.download.setAttribute("href", ENDPOINT);
    els.download.setAttribute("download", filename);
    if (els.auditCommand) els.auditCommand.textContent = "python3 -m rushproof.public_case_audit " + filename;
    els.download.hidden = false;
    if (els.retry) els.retry.hidden = true;
    els.controls.hidden = false;
    updateView();
    return true;
  }

  async function init(fetchImpl) {
    const els = getElements();
    if (!els) return false;
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    clearViewHandlers();
    els.controls.hidden = true;
    els.download.hidden = true;
    if (els.linkStatus) els.linkStatus.hidden = true;
    if (els.retry) els.retry.hidden = true;
    showCopy(els.status, "Loading public cases…");
    const fetcher = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
    const timeout = setTimeout(() => request.abort(), 10000);
    try {
      const response = await fetcher(ENDPOINT, {
        method: "GET",
        cache: "no-store",
        signal: request.signal,
        headers: { Accept: "application/json" },
      });
      if (activeRequest !== request) return false;
      if (!response?.ok) throw new Error("Public evidence unavailable");
      const data = await response.json();
      if (activeRequest !== request) return false;
      request.signal.throwIfAborted();
      return render(data);
    } catch {
      if (activeRequest === request) showUnavailable(els);
      return false;
    } finally {
      clearTimeout(timeout);
      if (activeRequest === request) activeRequest = null;
    }
  }

  globalThis.PublicCases = Object.freeze({
    ENDPOINT,
    CONDITIONS,
    validatePayload,
    render,
    init,
  });

  if (typeof document !== "undefined" && typeof globalThis.fetch === "function") {
    init();
  }
  if (typeof document !== "undefined") {
    const els = getElements();
    els?.retry?.addEventListener("click", async () => {
      if (els.retry.hidden) return;
      const restoreFocus = document.activeElement === els.retry;
      if (restoreFocus) {
        els.status.tabIndex = -1;
        els.status.focus();
      }
      const loaded = await init();
      if (restoreFocus && document.activeElement === els.status) {
        const target = loaded ? document.getElementById("public-case-heading") : els.retry;
        if (target) {
          if (loaded) target.tabIndex = -1;
          target.focus();
        }
      }
    });
  }
})();
