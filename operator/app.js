(function () {
  "use strict";

  const REQUIRED_KEYS = ["source", "baseline", "candidate", "oracle", "comparison"];

  const els = {
    fileInput: document.getElementById("report-file"),
    sourceBadge: document.getElementById("source-badge"),
    statusBanner: document.getElementById("status-banner"),
    comparisonSection: document.getElementById("comparison-section"),
    oracleBadge: document.getElementById("oracle-badge"),
    kpiGrid: document.getElementById("kpi-grid"),
    comparisonDetails: document.getElementById("comparison-details"),
    briefSection: document.getElementById("brief-section"),
    briefMode: document.getElementById("brief-mode"),
    briefItems: document.getElementById("brief-items"),
    changesSection: document.getElementById("changes-section"),
    changesBody: document.getElementById("changes-body"),
    sourceSection: document.getElementById("source-section"),
    sourceMeta: document.getElementById("source-meta"),
    omissionsCount: document.getElementById("omissions-count"),
    omissionsBody: document.getElementById("omissions-body"),
    plansSection: document.getElementById("plans-section"),
    candidateStatus: document.getElementById("candidate-status"),
    candidateSummary: document.getElementById("candidate-summary"),
    candidateFilter: document.getElementById("candidate-filter"),
    candidateAllocations: document.getElementById("candidate-allocations"),
    baselineStatus: document.getElementById("baseline-status"),
    baselineSummary: document.getElementById("baseline-summary"),
    baselineFilter: document.getElementById("baseline-filter"),
    baselineAllocations: document.getElementById("baseline-allocations"),
    oracleSection: document.getElementById("oracle-section"),
    oracleMeta: document.getElementById("oracle-meta"),
    embedded: document.getElementById("embedded-report"),
  };

  let currentReport = null;

  function setBadge(el, text, kind) {
    el.textContent = text;
    el.className = "badge badge-" + kind;
  }

  function setBanner(text, kind) {
    els.statusBanner.textContent = text;
    els.statusBanner.className = "banner banner-" + kind;
  }

  function clearEl(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function formatVal(val) {
    if (val === null || val === undefined || val === "") {
      return "n/a";
    }
    if (typeof val === "object") {
      return JSON.stringify(val);
    }
    return String(val);
  }

  function readPlanMetric(plan, keys) {
    if (!plan || typeof plan !== "object") return null;
    const summary = plan.summary && typeof plan.summary === "object" ? plan.summary : plan;
    for (const key of keys) {
      if (summary[key] !== undefined && summary[key] !== null) {
        return summary[key];
      }
      if (plan[key] !== undefined && plan[key] !== null) {
        return plan[key];
      }
    }
    return null;
  }

  function readAllocations(plan) {
    if (!plan || typeof plan !== "object") return [];
    if (Array.isArray(plan.allocations)) return plan.allocations;
    if (Array.isArray(plan.plan)) return plan.plan;
    if (Array.isArray(plan.lines)) return plan.lines;
    return [];
  }

  function renderMetaList(container, entries) {
    clearEl(container);
    for (const [label, value] of entries) {
      const div = document.createElement("div");
      div.className = "meta-row";
      const strong = document.createElement("strong");
      strong.textContent = label + ":";
      div.appendChild(strong);
      div.appendChild(document.createTextNode(formatVal(value)));
      container.appendChild(div);
    }
  }

  function renderPlanSummary(container, statusEl, plan) {
    clearEl(container);
    const complete = readPlanMetric(plan, ["complete_orders", "completeOrders"]);
    const rejected = readPlanMetric(plan, ["rejected_order_ids", "rejected_orders", "rejectedOrders"]);
    const risk = readPlanMetric(plan, ["remaining_at_risk", "remainingAtRisk"]);
    const allocs = readAllocations(plan);
    const feasible = readPlanMetric(plan, ["feasible", "valid"]);

    if (feasible === true) {
      setBadge(statusEl, "Feasible", "ok");
    } else if (feasible === false) {
      setBadge(statusEl, "Invalid", "err");
    } else {
      setBadge(statusEl, "Reported", "neutral");
    }

    const items = [
      ["Complete orders", complete],
      ["Rejected orders", Array.isArray(rejected) ? rejected.length : rejected],
      ["Remaining at risk", risk],
      ["Allocation lines", allocs.length],
    ];
    for (const [label, value] of items) {
      const box = document.createElement("dl");
      box.className = "summary-item";
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = formatVal(value);
      box.appendChild(dt);
      box.appendChild(dd);
      container.appendChild(box);
    }
  }

  function renderAllocationRows(tbody, lines, query) {
    clearEl(tbody);
    const needle = (query || "").trim().toLowerCase();
    const filtered = lines.filter((line) => {
      if (!needle) return true;
      const oid = String(line.order_id || "").toLowerCase();
      const lid = String(line.lot_id || "").toLowerCase();
      return oid.includes(needle) || lid.includes(needle);
    });

    if (!filtered.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 3;
      td.textContent = lines.length ? "No allocation lines match the filter." : "No allocations.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const line of filtered) {
      const tr = document.createElement("tr");
      const tdOrder = document.createElement("td");
      tdOrder.textContent = formatVal(line.order_id);
      const tdLot = document.createElement("td");
      tdLot.textContent = formatVal(line.lot_id);
      const tdQty = document.createElement("td");
      tdQty.className = "num";
      tdQty.textContent = formatVal(line.quantity);
      tr.appendChild(tdOrder);
      tr.appendChild(tdLot);
      tr.appendChild(tdQty);
      tbody.appendChild(tr);
    }
  }

  function renderComparison(report) {
    const cmp = report.comparison || {};
    const baseComplete = readPlanMetric(report.baseline, ["complete_orders", "completeOrders"]);
    const candComplete = readPlanMetric(report.candidate, ["complete_orders", "completeOrders"]);
    const baseRisk = readPlanMetric(report.baseline, ["remaining_at_risk", "remainingAtRisk"]);
    const candRisk = readPlanMetric(report.candidate, ["remaining_at_risk", "remainingAtRisk"]);

    const deltaComplete =
      cmp.complete_orders_delta !== undefined
        ? cmp.complete_orders_delta
        : typeof candComplete === "number" && typeof baseComplete === "number"
        ? candComplete - baseComplete
        : null;

    const deltaRisk =
      cmp.remaining_at_risk_delta !== undefined
        ? cmp.remaining_at_risk_delta
        : typeof candRisk === "number" && typeof baseRisk === "number"
        ? candRisk - baseRisk
        : null;

    clearEl(els.kpiGrid);
    const cards = [
      {
        label: "Complete Orders (Candidate)",
        value: formatVal(candComplete),
        sub: "Baseline: " + formatVal(baseComplete) + " (delta: " + formatVal(deltaComplete) + ")",
      },
      {
        label: "Remaining Units at Risk",
        value: formatVal(candRisk),
        sub: "Baseline: " + formatVal(baseRisk) + " (delta: " + formatVal(deltaRisk) + ")",
      },
      {
        label: "Oracle Optimal Orders",
        value: formatVal(
          report.oracle && (report.oracle.optimal_complete_orders ?? report.oracle.complete_orders)
        ),
        sub:
          "Optimal risk proxy: " +
          formatVal(
            report.oracle &&
              (report.oracle.optimal_remaining_at_risk ?? report.oracle.remaining_at_risk)
          ),
      },
    ];

    for (const card of cards) {
      const el = document.createElement("div");
      el.className = "kpi-card";
      const lbl = document.createElement("div");
      lbl.className = "kpi-label";
      lbl.textContent = card.label;
      const val = document.createElement("div");
      val.className = "kpi-value";
      val.textContent = card.value;
      const sub = document.createElement("div");
      sub.className = "kpi-sub";
      sub.textContent = card.sub;
      el.appendChild(lbl);
      el.appendChild(val);
      el.appendChild(sub);
      els.kpiGrid.appendChild(el);
    }

    const extraEntries = Object.entries(cmp).map(([k, v]) => [k, v]);
    renderMetaList(els.comparisonDetails, extraEntries);
  }

  function renderSource(source) {
    const mode = (source && (source.mode || source.kind)) || "unknown";
    if (mode === "sco_native" && source.sco_connected === true) {
      setBadge(els.sourceBadge, "SCO native snapshot", "ok");
    } else if (mode === "csv_fixture") {
      setBadge(els.sourceBadge, "CSV Fixture (offline)", "warn");
    } else {
      setBadge(els.sourceBadge, "Source: " + mode, "neutral");
    }

    const entries = [];
    for (const [key, val] of Object.entries(source || {})) {
      if (key === "omissions") continue;
      entries.push([key, val]);
    }
    renderMetaList(els.sourceMeta, entries);

    const omissions = Array.isArray(source && source.omissions) ? source.omissions : [];
    els.omissionsCount.textContent = String(omissions.length);
    clearEl(els.omissionsBody);
    if (!omissions.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = "No omitted records reported.";
      tr.appendChild(td);
      els.omissionsBody.appendChild(tr);
      return;
    }
    for (const item of omissions) {
      const tr = document.createElement("tr");
      for (const col of ["entity", "record_id", "reason", "detail"]) {
        const td = document.createElement("td");
        td.textContent = formatVal(item && item[col]);
        tr.appendChild(td);
      }
      els.omissionsBody.appendChild(tr);
    }
  }

  function renderChanges(explanation) {
    const gained = explanation?.gained_order_ids || [];
    const displaced = new Set(explanation?.displaced_order_ids || []);
    const unattended = explanation?.unattended_order_ids || [];
    els.changesSection.classList.toggle("hidden", !gained.length && !unattended.length);
    clearEl(els.changesBody);
    const decisions = [
      ...gained.map((id) => [id, "Recovered"]),
      ...unattended.map((id) => [id, displaced.has(id) ? "Displaced" : "Still unfilled"]),
    ];
    for (const [id, decision] of decisions) {
      const row = document.createElement("tr");
      const shortage = Object.entries(explanation.shortages?.[id] || {})
        .map(([sku, quantity]) => sku + " × " + quantity)
        .join(", ");
      for (const value of [id, decision, shortage || "—"]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.appendChild(cell);
      }
      els.changesBody.appendChild(row);
    }
  }

  function renderBrief(brief) {
    const items = brief && Array.isArray(brief.findings) ? brief.findings : [];
    els.briefSection.classList.toggle("hidden", items.length === 0);
    clearEl(els.briefItems);
    if (!items.length) return;

    const assisted = brief.mode === "ai-verified";
    setBadge(els.briefMode, assisted ? "AI-prioritized" : "Rules-based", assisted ? "ok" : "neutral");
    for (const finding of items) {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      const evidence = document.createElement("p");
      const action = document.createElement("p");
      label.textContent = finding.label;
      evidence.textContent = finding.text;
      action.textContent = finding.next_check;
      item.append(label, evidence, action);
      els.briefItems.appendChild(item);
    }
  }

  function renderOracle(oracle) {
    if (oracle?.candidate_matches === true) {
      setBadge(els.oracleBadge, "Oracle matched", "ok");
    } else if (oracle?.candidate_matches === false) {
      setBadge(els.oracleBadge, "Oracle differs", "err");
    } else {
      setBadge(els.oracleBadge, "Oracle unavailable", "neutral");
    }
    renderMetaList(els.oracleMeta, Object.entries(oracle || {}));
  }

  function renderReport(report) {
    if (!report || typeof report !== "object") {
      setBanner("Invalid report payload: expected a JSON object.", "err");
      return;
    }
    const missing = REQUIRED_KEYS.filter((k) => !(k in report));
    if (missing.length) {
      setBanner("Report is missing required CLI fields: " + missing.join(", "), "err");
      return;
    }

    currentReport = report;
    els.comparisonSection.classList.remove("hidden");
    els.sourceSection.classList.remove("hidden");
    els.plansSection.classList.remove("hidden");
    els.oracleSection.classList.toggle("hidden", !report.oracle);

    renderSource(report.source);
    renderComparison(report);
    renderBrief(report.brief);
    renderChanges(report.explanation);
    renderOracle(report.oracle);

    renderPlanSummary(els.candidateSummary, els.candidateStatus, report.candidate);
    renderPlanSummary(els.baselineSummary, els.baselineStatus, report.baseline);

    renderAllocationRows(
      els.candidateAllocations,
      readAllocations(report.candidate),
      els.candidateFilter.value
    );
    renderAllocationRows(
      els.baselineAllocations,
      readAllocations(report.baseline),
      els.baselineFilter.value
    );

    const mode = report.source && (report.source.mode || report.source.kind);
    if (mode === "sco_native") {
      setBanner("Loaded report extracted from native SCO tables.", "ok");
    } else {
      setBanner(
        "Loaded report from offline/non-SCO source (" + formatVal(mode) + ").",
        "warn"
      );
    }
  }

  els.candidateFilter.addEventListener("input", () => {
    if (!currentReport) return;
    renderAllocationRows(
      els.candidateAllocations,
      readAllocations(currentReport.candidate),
      els.candidateFilter.value
    );
  });

  els.baselineFilter.addEventListener("input", () => {
    if (!currentReport) return;
    renderAllocationRows(
      els.baselineAllocations,
      readAllocations(currentReport.baseline),
      els.baselineFilter.value
    );
  });

  els.fileInput.addEventListener("change", (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        renderReport(JSON.parse(String(reader.result || "")));
      } catch (err) {
        setBanner("Failed to parse report JSON: " + err.message, "err");
      }
    };
    reader.readAsText(file);
  });

  // Boot order: embedded JSON first, then optional ./report.json when served over HTTP.
  const embeddedText = els.embedded && els.embedded.textContent ? els.embedded.textContent.trim() : "";
  if (embeddedText) {
    try {
      renderReport(JSON.parse(embeddedText));
      return;
    } catch (err) {
      setBanner("Embedded report JSON is invalid: " + err.message, "err");
      return;
    }
  }

  if (window.location.protocol.startsWith("http")) {
    fetch("./report.json", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) renderReport(data);
      })
      .catch(() => {
        // No default report.json present; stay in clean empty state awaiting file upload.
      });
  }
})();
