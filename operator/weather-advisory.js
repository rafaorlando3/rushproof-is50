"use strict";

/**
 * Integrable, zero-dependency presentation component for regional outdoor
 * humidity advisories supplied as a product JSON payload.
 *
 * Task: IS50-20261201-HUMIDITY-PRODUCT-UI (base 0ac12e2)
 * Evolved from humidity-integration/neon/weather-advisory.js.
 *
 * Strict guarantees:
 * - Zero external network calls (purely consumes product-supplied JSON).
 * - Never mutates input, never invents answer keys, numbers, or receipts.
 * - Shows KPI count and receipt ONLY when explicitly server-verified
 *   (receipt.server_verified === true / kpi.server_verified === true).
 * - Always distinguishes external NWS historical weather from indoor warehouse
 *   sensors and explicitly preserves inventory hold (read-only advisory).
 * - Supports 4 locales (en, pt, es, zh), 320px viewports, keyboard navigation,
 *   visible focus, and progressive disclosure.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.WeatherAdvisory = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const VALID_STATES = Object.freeze(["verified", "no_advisory", "unavailable"]);
  const EXPECTED_SCOPE = "regional_outdoor";
  const PROOF_ID_RE = /^IS50-HUMIDITY-[0-9a-f]{22}$/;
  const UTC_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/;
  const STATION_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{1,39}$/;

  const MESSAGES = Object.freeze({
    en: Object.freeze({
      regionLabel: "Regional outdoor humidity advisory",
      badgeVerified: "External advisory verified",
      badgeUnavailable: "Check unavailable",
      badgeNoAdvisory: "No weather advisory",
      actionCheckSensor: "Check indoor humidity sensor",
      actionStandardCheck: "Keep standard warehouse checks",
      summaryVerified:
        "Historical external weather replay for this warehouse. External weather does not replace the indoor sensor; stock hold remains unchanged.",
      summaryUnavailable:
        "Weather check is unavailable. Rely on the indoor warehouse sensor; stock hold remains unchanged.",
      summaryNoAdvisory:
        "Historical external observations stayed below the advisory threshold. External weather does not replace the indoor sensor; stock hold remains unchanged.",
      historicalTag: "Historical NWS station",
      observedPrefix: "Observed (UTC):",
      toggleShow: "Show evidence",
      toggleHide: "Hide evidence",
      fieldWarehouse: "Warehouse",
      fieldStation: "External station",
      fieldObservedAt: "Observed (UTC)",
      fieldActivationRule: "Regional alert rule",
      activationRule: "At least {threshold}% relative humidity for {minutes} minutes",
      fieldQualifiedWindow: "Qualifying interval (UTC)",
      fieldBoundary: "External vs. indoor",
      boundaryText: "External NWS weather advisory only — verify indoor warehouse sensor",
      fieldHold: "Stock hold",
      holdText: "Preserved (read-only advisory; does not release orders)",
      fieldReceipt: "Server-verified receipt",
      fieldKpi: "Server-verified KPI",
      kpiValueTemplate: "{warehouse} open here · {total} total",
      notRecorded: "Unavailable",
    }),
    pt: Object.freeze({
      regionLabel: "Aviso regional externo de umidade",
      badgeVerified: "Aviso externo verificado",
      badgeUnavailable: "Verificação indisponível",
      badgeNoAdvisory: "Sem aviso meteorológico",
      actionCheckSensor: "Conferir sensor interno de umidade",
      actionStandardCheck: "Manter conferência padrão do armazém",
      summaryVerified:
        "Reprodução histórica da estação externa para este armazém. O aviso externo não substitui o sensor interno; a retenção de estoque permanece inalterada.",
      summaryUnavailable:
        "A verificação meteorológica está indisponível. Use o sensor interno do armazém; a retenção de estoque permanece inalterada.",
      summaryNoAdvisory:
        "As observações históricas externas ficaram abaixo do limiar de aviso. O aviso externo não substitui o sensor interno; a retenção de estoque permanece inalterada.",
      historicalTag: "Estação NWS histórica",
      observedPrefix: "Data (UTC):",
      toggleShow: "Mostrar evidência",
      toggleHide: "Ocultar evidência",
      fieldWarehouse: "Armazém",
      fieldStation: "Estação externa",
      fieldObservedAt: "Observado (UTC)",
      fieldActivationRule: "Regra do aviso regional",
      activationRule: "Pelo menos {threshold}% de umidade relativa por {minutes} minutos",
      fieldQualifiedWindow: "Intervalo que acionou o aviso (UTC)",
      fieldBoundary: "Externo vs. interno",
      boundaryText: "Apenas aviso meteorológico externo NWS — conferir sensor interno do armazém",
      fieldHold: "Retenção de estoque",
      holdText: "Conservada (aviso somente leitura; não libera pedidos)",
      fieldReceipt: "Recibo verificado pelo servidor",
      fieldKpi: "KPI verificado pelo servidor",
      kpiValueTemplate: "{warehouse} aberto aqui · {total} no total",
      notRecorded: "Indisponível",
    }),
    es: Object.freeze({
      regionLabel: "Aviso regional externo de humedad",
      badgeVerified: "Aviso externo verificado",
      badgeUnavailable: "Verificación no disponible",
      badgeNoAdvisory: "Sin aviso meteorológico",
      actionCheckSensor: "Revisar el sensor interno de humedad",
      actionStandardCheck: "Mantener la revisión estándar del almacén",
      summaryVerified:
        "Reproducción histórica de la estación externa para este almacén. El aviso externo no reemplaza al sensor interno; la retención de stock permanece intacta.",
      summaryUnavailable:
        "La verificación meteorológica no está disponible. Use el sensor interno del almacén; la retención de stock permanece intacta.",
      summaryNoAdvisory:
        "Las observaciones históricas externas quedaron por debajo del umbral de aviso. El aviso externo no reemplaza al sensor interno; la retención de stock permanece intacta.",
      historicalTag: "Estación NWS histórica",
      observedPrefix: "Fecha (UTC):",
      toggleShow: "Mostrar evidencia",
      toggleHide: "Ocultar evidencia",
      fieldWarehouse: "Almacén",
      fieldStation: "Estación externa",
      fieldObservedAt: "Observado (UTC)",
      fieldActivationRule: "Regla del aviso regional",
      activationRule: "Al menos {threshold}% de humedad relativa durante {minutes} minutos",
      fieldQualifiedWindow: "Intervalo que activó el aviso (UTC)",
      fieldBoundary: "Externo vs. interno",
      boundaryText: "Solo aviso meteorológico externo NWS — verificar sensor interno del almacén",
      fieldHold: "Retención de stock",
      holdText: "Conservada (aviso de solo lectura; no libera pedidos)",
      fieldReceipt: "Recibo verificado por el servidor",
      fieldKpi: "KPI verificado por el servidor",
      kpiValueTemplate: "{warehouse} abierto aquí · {total} en total",
      notRecorded: "No disponible",
    }),
    zh: Object.freeze({
      regionLabel: "区域室外湿度提示",
      badgeVerified: "外部提示已验证",
      badgeUnavailable: "验证不可用",
      badgeNoAdvisory: "无气象提示",
      actionCheckSensor: "检查仓库室内湿度传感器",
      actionStandardCheck: "保持仓库常规检查",
      summaryVerified:
        "该仓库的历史外部气象回放。外部提示不能替代室内传感器；库存保留状态保持不变。",
      summaryUnavailable:
        "气象验证暂不可用。请以仓库室内传感器读数为准；库存保留状态保持不变。",
      summaryNoAdvisory:
        "历史室外观测低于提示阈值。外部提示不能替代室内传感器；库存保留状态保持不变。",
      historicalTag: "NWS 历史观测站",
      observedPrefix: "观测时间 (UTC)：",
      toggleShow: "查看证据",
      toggleHide: "隐藏证据",
      fieldWarehouse: "仓库",
      fieldStation: "外部观测站",
      fieldObservedAt: "观测时间 (UTC)",
      fieldActivationRule: "区域提示规则",
      activationRule: "相对湿度至少为 {threshold}%，持续 {minutes} 分钟",
      fieldQualifiedWindow: "触发提示的时间段 (UTC)",
      fieldBoundary: "外部提示与室内传感器",
      boundaryText: "仅限 NWS 外部气象提示 — 请核实仓库室内传感器",
      fieldHold: "库存保留",
      holdText: "保持不变（只读提示，不放行订单）",
      fieldReceipt: "服务器已验证回执",
      fieldKpi: "服务器已验证 KPI",
      kpiValueTemplate: "本仓 {warehouse} 条 · 总计 {total} 条",
      notRecorded: "不可用",
    }),
  });

  function resolveLocale(locale) {
    if (typeof locale !== "string" || !locale.trim()) return "en";
    const base = locale.trim().toLowerCase().split(/[-_]/)[0];
    return Object.prototype.hasOwnProperty.call(MESSAGES, base) ? base : "en";
  }

  function nonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : "";
  }

  function isNonNegativeStrictInt(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }

  function normalizeReceipt(input) {
    const rec = input && typeof input.receipt === "object" && input.receipt !== null ? input.receipt : null;
    if (!rec || rec.server_verified !== true) {
      return Object.freeze({ server_verified: false, proof_id: "" });
    }
    const proofId = nonEmptyString(rec.proof_id);
    if (!PROOF_ID_RE.test(proofId)) {
      return Object.freeze({ server_verified: false, proof_id: "" });
    }
    return Object.freeze({ server_verified: true, proof_id: proofId });
  }

  function normalizeKpi(input) {
    const kpi = input && typeof input.kpi === "object" && input.kpi !== null ? input.kpi : null;
    if (!kpi || kpi.server_verified !== true) {
      return Object.freeze({ server_verified: false, warehouse_open_advisories: null, total_open_advisories: null });
    }
    const wh = kpi.warehouse_open_advisories;
    const total = kpi.total_open_advisories;
    if (!isNonNegativeStrictInt(wh) || !isNonNegativeStrictInt(total) || wh > total) {
      return Object.freeze({ server_verified: false, warehouse_open_advisories: null, total_open_advisories: null });
    }
    return Object.freeze({
      server_verified: true,
      warehouse_open_advisories: wh,
      total_open_advisories: total,
    });
  }

  function normalizeWeatherRule(rule, observedAt) {
    if (!rule || typeof rule !== "object") return null;
    const threshold = rule.threshold_percent;
    const duration = rule.minimum_duration_minutes;
    const window = rule.qualified_window_utc;
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100
        || !Number.isInteger(duration) || duration <= 0
        || !Array.isArray(window) || window.length !== 2
        || !window.every((value) => typeof value === "string" && UTC_TIMESTAMP_RE.test(value))) {
      return null;
    }
    const [start, end] = window.map(Date.parse);
    if (!Number.isFinite(start) || !Number.isFinite(end)
        || end > Date.parse(observedAt) || end - start < duration * 60_000) {
      return null;
    }
    return Object.freeze({ threshold, duration, start, end });
  }

  function normalizeContract(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return Object.freeze({
        state: "unavailable",
        warehouse_uid: "",
        station_id: "",
        observed_at_utc: "",
        scope: EXPECTED_SCOPE,
        receipt: Object.freeze({ server_verified: false, proof_id: "" }),
        kpi: Object.freeze({ server_verified: false, warehouse_open_advisories: null, total_open_advisories: null }),
        valid: false,
      });
    }

    const rawState = input.state;
    const rawScope = input.scope;
    const warehouse = nonEmptyString(input.warehouse_uid);
    const station = nonEmptyString(input.station_id);
    const observed = nonEmptyString(input.observed_at_utc);
    const receipt = normalizeReceipt(input);
    const kpi = normalizeKpi(input);

    const stateOk = VALID_STATES.includes(rawState);
    const scopeOk = rawScope === EXPECTED_SCOPE;
    const stationOk = STATION_RE.test(station);
    const dateOk = UTC_TIMESTAMP_RE.test(observed) && Number.isFinite(Date.parse(observed));

    let effectiveState = stateOk && scopeOk ? rawState : "unavailable";
    let valid = stateOk && scopeOk;

    if (effectiveState === "verified" && (!warehouse || !stationOk || !dateOk || !receipt.server_verified)) {
      effectiveState = "unavailable";
      valid = false;
    } else if (effectiveState === "no_advisory" && (!warehouse || !stationOk || !dateOk)) {
      effectiveState = "unavailable";
      valid = false;
    }

    return Object.freeze({
      state: effectiveState,
      warehouse_uid: warehouse,
      station_id: stationOk ? station : "",
      observed_at_utc: dateOk ? observed : "",
      scope: EXPECTED_SCOPE,
      weatherRule: effectiveState === "verified"
        ? normalizeWeatherRule(input.weather_rule, observed)
        : null,
      receipt: effectiveState === "unavailable"
        ? Object.freeze({ server_verified: false, proof_id: "" })
        : receipt,
      kpi: effectiveState === "unavailable"
        ? Object.freeze({ server_verified: false, warehouse_open_advisories: null, total_open_advisories: null })
        : kpi,
      valid,
    });
  }

  function buildViewModel(input, locale) {
    const lang = resolveLocale(locale);
    const copy = MESSAGES[lang];
    const data = normalizeContract(input);

    let badgeText = copy.badgeUnavailable;
    let summaryText = copy.summaryUnavailable;
    let actionText = copy.actionStandardCheck;

    if (data.state === "verified") {
      badgeText = copy.badgeVerified;
      summaryText = copy.summaryVerified;
      actionText = copy.actionCheckSensor;
    } else if (data.state === "no_advisory") {
      badgeText = copy.badgeNoAdvisory;
      summaryText = copy.summaryNoAdvisory;
      actionText = copy.actionStandardCheck;
    }

    const fallback = copy.notRecorded;
    const evidenceRows = [
      Object.freeze({ key: "warehouse_uid", label: copy.fieldWarehouse, value: data.warehouse_uid || fallback }),
      Object.freeze({ key: "station_id", label: copy.fieldStation, value: data.station_id || fallback }),
      Object.freeze({ key: "observed_at_utc", label: copy.fieldObservedAt, value: data.observed_at_utc || fallback }),
      Object.freeze({ key: "external_vs_indoor", label: copy.fieldBoundary, value: copy.boundaryText }),
      Object.freeze({ key: "stock_hold", label: copy.fieldHold, value: copy.holdText }),
    ];

    if (data.weatherRule) {
      const { threshold, duration, start, end } = data.weatherRule;
      const format = new Intl.DateTimeFormat(lang, {
        dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
      });
      evidenceRows.push(
        Object.freeze({
          key: "activation_rule",
          label: copy.fieldActivationRule,
          value: copy.activationRule.replace("{threshold}", String(threshold)).replace("{minutes}", String(duration)),
        }),
        Object.freeze({
          key: "qualifying_window",
          label: copy.fieldQualifiedWindow,
          value: `${format.format(start)} → ${format.format(end)}`,
        }),
      );
    }

    // ONLY include receipt row when explicitly server-verified
    if (data.receipt.server_verified) {
      evidenceRows.push(
        Object.freeze({ key: "server_verified_receipt", label: copy.fieldReceipt, value: data.receipt.proof_id })
      );
    }

    // ONLY include KPI row when explicitly server-verified
    if (data.kpi.server_verified) {
      const kpiText = copy.kpiValueTemplate
        .replace("{warehouse}", String(data.kpi.warehouse_open_advisories))
        .replace("{total}", String(data.kpi.total_open_advisories));
      evidenceRows.push(Object.freeze({ key: "server_verified_kpi", label: copy.fieldKpi, value: kpiText }));
    }

    return Object.freeze({
      locale: lang,
      state: data.state,
      regionLabel: copy.regionLabel,
      badgeText,
      actionText,
      summaryText,
      historicalTag: copy.historicalTag,
      stationId: data.station_id,
      observedAt: data.observed_at_utc,
      observedPrefix: copy.observedPrefix,
      toggleShowText: copy.toggleShow,
      toggleHideText: copy.toggleHide,
      showsReceipt: data.receipt.server_verified,
      showsKpi: data.kpi.server_verified,
      evidenceRows: Object.freeze(evidenceRows),
      readOnly: true,
      preservesStockHold: true,
    });
  }

  let instanceCounter = 0;

  function renderWeatherAdvisory(container, input, options) {
    if (!container || (typeof container.ownerDocument !== "object" && typeof document === "undefined")) {
      throw new TypeError("A DOM container element is required.");
    }
    const opts = options && typeof options === "object" ? options : {};
    const doc = container.ownerDocument || document;
    const vm = buildViewModel(input, opts.locale);
    const panelId = opts.panelId || `wa-evidence-panel-${++instanceCounter}`;

    const section = doc.createElement("section");
    section.className = `wa-card wa-state-${vm.state}`;
    section.setAttribute("role", "region");
    section.setAttribute("aria-label", vm.regionLabel);
    section.setAttribute("data-wa-state", vm.state);
    section.setAttribute("data-wa-locale", vm.locale);
    section.setAttribute("data-wa-mode", "historical-replay");
    section.setAttribute("data-wa-shows-receipt", vm.showsReceipt ? "true" : "false");
    section.setAttribute("data-wa-shows-kpi", vm.showsKpi ? "true" : "false");

    const header = doc.createElement("div");
    header.className = "wa-header";

    const badge = doc.createElement("span");
    badge.className = `wa-badge wa-badge-${vm.state}`;
    badge.textContent = vm.badgeText;

    const action = doc.createElement("p");
    action.className = "wa-action";
    action.textContent = vm.actionText;

    header.appendChild(badge);
    header.appendChild(action);

    const summary = doc.createElement("p");
    summary.className = "wa-summary";
    summary.textContent = vm.summaryText;

    const toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "wa-toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", panelId);
    toggle.textContent = vm.toggleShowText;

    const panel = doc.createElement("div");
    panel.id = panelId;
    panel.className = "wa-evidence";
    panel.hidden = true;

    const list = doc.createElement("dl");
    list.className = "wa-evidence-list";

    for (const row of vm.evidenceRows) {
      const item = doc.createElement("div");
      item.className = "wa-evidence-row";
      item.setAttribute("data-wa-field", row.key);

      const dt = doc.createElement("dt");
      dt.textContent = row.label;
      const dd = doc.createElement("dd");
      dd.textContent = row.value;

      item.appendChild(dt);
      item.appendChild(dd);
      list.appendChild(item);
    }
    panel.appendChild(list);

    function setExpanded(expanded) {
      const open = Boolean(expanded);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.textContent = open ? vm.toggleHideText : vm.toggleShowText;
      panel.hidden = !open;
    }

    toggle.addEventListener("click", function () {
      const isOpen = toggle.getAttribute("aria-expanded") === "true";
      setExpanded(!isOpen);
    });

    section.addEventListener("keydown", function (event) {
      if (event && event.key === "Escape" && toggle.getAttribute("aria-expanded") === "true") {
        setExpanded(false);
        if (typeof toggle.focus === "function") toggle.focus();
      }
    });

    section.appendChild(header);
    section.appendChild(summary);

    if (vm.stationId || vm.observedAt) {
      const meta = doc.createElement("p");
      meta.className = "wa-observed";
      const parts = [];
      if (vm.stationId) parts.push(`${vm.historicalTag}: ${vm.stationId}`);
      if (vm.observedAt) parts.push(vm.observedPrefix);
      meta.textContent = parts.join(" · ") + (vm.observedAt ? " " : "");
      if (vm.observedAt) {
        const value = doc.createElement("time");
        value.setAttribute("datetime", vm.observedAt);
        value.textContent = new Intl.DateTimeFormat(vm.locale, {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "UTC",
        }).format(new Date(vm.observedAt));
        meta.appendChild(value);
      }
      section.appendChild(meta);
    }

    section.appendChild(toggle);
    section.appendChild(panel);

    if (typeof container.replaceChildren === "function") {
      container.replaceChildren(section);
    } else {
      while (container.firstChild) container.removeChild(container.firstChild);
      container.appendChild(section);
    }

    return Object.freeze({
      element: section,
      toggleButton: toggle,
      evidencePanel: panel,
      viewModel: vm,
      setExpanded,
    });
  }

  return Object.freeze({
    VALID_STATES,
    EXPECTED_SCOPE,
    MESSAGES,
    resolveLocale,
    normalizeContract,
    buildViewModel,
    renderWeatherAdvisory,
  });
});
