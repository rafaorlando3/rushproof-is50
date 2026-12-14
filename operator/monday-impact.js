(function () {
  "use strict";

  var PLAN_KEYS = [
    "strict-RushProof",
    "strict-FEFO",
    "inclusive-RushProof",
    "inclusive-FEFO",
  ];

  var STRINGS = {
    en: {
      summary: "How many customers would wait?",
      loading: "Checking the four plans…",
      error: "Could not verify this simulation.",
      retry: "Try again",
      policyLabel: "Shelf life left on promised ship date",
      policyStrict: "Over 21 days",
      policyInclusive: "21 days or more",
      portfolioLabel: "Plan",
      portfolioRushProof: "RushProof",
      portfolioFefo: "FEFO",
      protectTitle: "Protect",
      volumeTitle: "Volume",
      completeLabel: "Complete orders",
      keptLabel: "Promises kept (of 96)",
      customersLabel: "Customers facing delays",
      peakLabel: "Most delays per customer",
      diffTitle: "Protecting promises keeps {kept} more of the original orders but completes {cost} fewer overall.",
      conditions: "Simulation · 389 orders. Hold 60 PART004 units. Assume 117 PART001 arrive Dec 11, 2026. Jan 13, 2027 expiry unconfirmed.",
    },
    "pt-BR": {
      summary: "Quantos clientes teriam atrasos?",
      loading: "Conferindo os quatro planos…",
      error: "Não foi possível verificar a simulação.",
      retry: "Tentar de novo",
      policyLabel: "Validade restante no envio prometido",
      policyStrict: "Mais de 21 dias",
      policyInclusive: "21 dias ou mais",
      portfolioLabel: "Plano",
      portfolioRushProof: "RushProof",
      portfolioFefo: "FEFO",
      protectTitle: "Proteger",
      volumeTitle: "Volume",
      completeLabel: "Pedidos completos",
      keptLabel: "Promessas mantidas (de 96)",
      customersLabel: "Clientes com atrasos",
      peakLabel: "Máximo de atrasos por cliente",
      diffTitle: "Proteger mantém mais {kept} promessas, mas completa {cost} pedidos a menos no total.",
      conditions: "Simulação · 389 pedidos. Retenção de 60 PART004. Chegada prevista de 117 PART001 em 11/12/2026. Validade de 13/01/2027 não confirmada.",
    },
    es: {
      summary: "¿Cuántos clientes tendrían retrasos?",
      loading: "Verificando los cuatro planes…",
      error: "No se pudo verificar la simulación.",
      retry: "Reintentar",
      policyLabel: "Vida útil restante en el envío prometido",
      policyStrict: "Más de 21 días",
      policyInclusive: "21 días o más",
      portfolioLabel: "Plan",
      portfolioRushProof: "RushProof",
      portfolioFefo: "FEFO",
      protectTitle: "Proteger",
      volumeTitle: "Volumen",
      completeLabel: "Pedidos completos",
      keptLabel: "Compromisos mantenidos (de 96)",
      customersLabel: "Clientes con retrasos",
      peakLabel: "Máximo de retrasos por cliente",
      diffTitle: "Proteger conserva {kept} compromisos más, pero completa {cost} pedidos menos en total.",
      conditions: "Simulación · 389 pedidos. Retención de 60 PART004. Llegada prevista de 117 PART001 el 11/12/2026. Vencimiento del 13/01/2027 sin confirmar.",
    },
    "zh-Hans": {
      summary: "库存暂扣会影响多少位客户？",
      loading: "正在核对四种方案…",
      error: "无法验证本次模拟。",
      retry: "重试",
      policyLabel: "承诺发货日剩余保质期",
      policyStrict: "超过21天",
      policyInclusive: "至少21天",
      portfolioLabel: "方案",
      portfolioRushProof: "RushProof",
      portfolioFefo: "FEFO",
      protectTitle: "保承诺",
      volumeTitle: "保数量",
      completeLabel: "完整订单",
      keptLabel: "保留承诺（共96笔）",
      customersLabel: "延迟涉及客户数",
      peakLabel: "单客户最多延迟订单数",
      diffTitle: "优先保承诺可多保留{kept}笔原订单，但总计少完成{cost}笔订单。",
      conditions: "模拟共389笔订单。暂扣60件PART004，假设117件PART001于2026年12月11日到货。2027年1月13日的到期日尚未确认。",
    },
  };

  const states = new WeakMap();

  function normalizeLang(lang) {
    if (typeof lang !== "string") return "en";
    var clean = lang.trim();
    if (Object.prototype.hasOwnProperty.call(STRINGS, clean)) return clean;
    var low = clean.toLowerCase();
    if (low === "pt" || low.indexOf("pt-") === 0) return "pt-BR";
    if (low === "es" || low.indexOf("es-") === 0) return "es";
    if (low === "zh" || low.indexOf("zh-") === 0) return "zh-Hans";
    return "en";
  }

  function validQuad(row, count) {
    if (!Array.isArray(row) || row.length !== 4 || !row.every(Number.isSafeInteger)) return false;
    const [complete, kept, customers, peak] = row;
    if (kept < 0 || kept > count || complete < kept || complete > 389) return false;
    const delayed = count - kept;
    if (delayed === 0) return customers === 0 && peak === 0;
    return customers > 0 && peak > 0 && customers + peak - 1 <= delayed && delayed <= customers * peak;
  }

  function isValidPayload(data, sha) {
    if (!data || data.schema !== "customer-impact-v1" || Object.keys(data).length !== 7 ||
        data.simulation !== true || data.release_allowed !== false || data.physical_expiry_confirmed !== false ||
        data.protected_count !== 96 || !/^[a-f0-9]{64}$/.test(sha) || data.snapshot_sha256 !== sha ||
        !data.plans || Object.keys(data.plans).length !== PLAN_KEYS.length) return false;
    return PLAN_KEYS.every(key => {
      const pair = data.plans[key];
      return pair && Object.keys(pair).length === 2 &&
        validQuad(pair.protect, 96) && validQuad(pair.volume, 96) &&
        pair.protect[1] > pair.volume[1] && pair.protect[0] < pair.volume[0];
    });
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function getState(root) {
    var st = states.get(root);
    if (!st) {
      st = {
        lang: "en",
        snapshotSha: "",
        policy: "strict",
        portfolio: "RushProof",
        status: "idle",
        data: null,
        reqId: 0,
        controller: null,
        bound: false,
      };
      states.set(root, st);
    }
    return st;
  }

  function getSummary(root) {
    return root && typeof root.querySelector === "function" ? root.querySelector("summary") : null;
  }

  function getBody(root) {
    return root && typeof root.querySelector === "function"
      ? root.querySelector("[data-impact-body]")
      : null;
  }

  function abortPending(st) {
    if (st.controller && typeof st.controller.abort === "function") {
      try {
        st.controller.abort();
      } catch (_e) {
        // Ignore abort errors on older runtimes.
      }
    }
    st.controller = null;
  }

  function renderBody(root, st) {
    var copy = STRINGS[st.lang] || STRINGS.en;
    var summary = getSummary(root);
    if (summary) summary.textContent = copy.summary;

    var body = getBody(root);
    if (!body) return;

    var activeId =
      typeof document !== "undefined" && document.activeElement ? document.activeElement.id : "";

    if (typeof body.replaceChildren === "function") {
      body.replaceChildren();
    } else {
      body.textContent = "";
    }

    if (st.status === "idle") {
      return;
    }

    if (st.status === "loading") {
      var loading = el("p", "mp-impact-status", copy.loading);
      loading.setAttribute("role", "status");
      body.appendChild(loading);
      return;
    }

    if (st.status === "error" || !st.data) {
      var errWrap = el("div", "mp-impact-error");
      var msg = el("p", "mp-impact-status", copy.error);
      msg.setAttribute("role", "status");
      var retryBtn = el("button", "btn btn-secondary mp-impact-retry", copy.retry);
      retryBtn.type = "button";
      retryBtn.id = "mp-impact-retry";
      retryBtn.addEventListener("click", function () {
        summary.focus();
        loadImpact(root, st);
      });
      errWrap.appendChild(msg);
      errWrap.appendChild(retryBtn);
      body.appendChild(errWrap);
      return;
    }

    var controls = el("div", "mp-impact-controls");

    var polField = el("div", "mp-impact-field");
    var polLabel = el("label", "mp-impact-label", copy.policyLabel);
    polLabel.setAttribute("for", "mp-impact-policy");
    var polSelect = el("select", "mp-impact-select");
    polSelect.id = "mp-impact-policy";
    var optStrict = el("option", "", copy.policyStrict);
    optStrict.value = "strict";
    var optInc = el("option", "", copy.policyInclusive);
    optInc.value = "inclusive";
    polSelect.appendChild(optStrict);
    polSelect.appendChild(optInc);
    polSelect.value = st.policy;
    polSelect.addEventListener("change", function () {
      st.policy = polSelect.value === "inclusive" ? "inclusive" : "strict";
      updateComparison();
    });
    polField.appendChild(polLabel);
    polField.appendChild(polSelect);

    var portField = el("div", "mp-impact-field");
    var portLabel = el("label", "mp-impact-label", copy.portfolioLabel);
    portLabel.setAttribute("for", "mp-impact-portfolio");
    var portSelect = el("select", "mp-impact-select");
    portSelect.id = "mp-impact-portfolio";
    var optRp = el("option", "", copy.portfolioRushProof);
    optRp.value = "RushProof";
    var optFefo = el("option", "", copy.portfolioFefo);
    optFefo.value = "FEFO";
    portSelect.appendChild(optRp);
    portSelect.appendChild(optFefo);
    portSelect.value = st.portfolio;
    portSelect.addEventListener("change", function () {
      st.portfolio = portSelect.value === "FEFO" ? "FEFO" : "RushProof";
      updateComparison();
    });
    portField.appendChild(portLabel);
    portField.appendChild(portSelect);

    controls.appendChild(polField);
    controls.appendChild(portField);
    body.appendChild(el("p", "mp-impact-note", copy.conditions));
    body.appendChild(controls);

    const result = el("p", "mp-impact-result");
    result.setAttribute("role", "status");
    const tableSlot = el("div", "mp-impact-table-slot");
    body.append(result, tableSlot);
    function updateComparison() {
      const key = st.policy + "-" + st.portfolio;
      const pair = st.data.plans[key];
      const protect = pair.protect;
      const volume = pair.volume;
      const summaryText = copy.diffTitle.replace("{kept}", protect[1] - volume[1])
        .replace("{cost}", volume[0] - protect[0]);
      result.textContent = summaryText;
      const table = el("table", "mp-impact-table");
      table.setAttribute("aria-label", copy.summary);
      const header = table.createTHead().insertRow();
      header.appendChild(el("td"));
      for (const label of [copy.protectTitle, copy.volumeTitle]) {
        const col = el("th", "", label);
        col.scope = "col";
        header.appendChild(col);
      }
      const rows = table.createTBody();
      [copy.completeLabel, copy.keptLabel, copy.customersLabel, copy.peakLabel].forEach((label, i) => {
        const row = rows.insertRow();
        const term = el("th", "", label);
        term.scope = "row";
        row.appendChild(term);
        row.insertCell().textContent = protect[i];
        row.insertCell().textContent = volume[i];
      });
      tableSlot.replaceChildren(table);
    }
    updateComparison();

    if (activeId === "mp-impact-policy" || activeId === "mp-impact-portfolio") {
      var restore = document.getElementById(activeId);
      if (restore && typeof restore.focus === "function") {
        restore.focus();
      }
    }
  }

  function loadImpact(root, st) {
    abortPending(st);
    st.reqId += 1;
    var myReq = st.reqId;
    var mySha = st.snapshotSha;
    st.status = "loading";
    st.data = null;
    renderBody(root, st);

    var controller = typeof AbortController === "function" ? new AbortController() : null;
    st.controller = controller;
    var opts = controller ? { cache: "no-store", signal: controller.signal } : { cache: "no-store" };

    const timer = setTimeout(() => {
      if (st.reqId !== myReq || st.status !== "loading") return;
      st.reqId += 1;
      abortPending(st);
      st.status = "error";
      renderBody(root, st);
    }, 8000);
    Promise.resolve()
      .then(function () {
        if (typeof fetch !== "function") {
          throw new Error("fetch unavailable");
        }
        return fetch("/api/monday/impact", opts);
      })
      .then(function (resp) {
        if (!resp || resp.status !== 200 || resp.ok === false) {
          throw new Error("http");
        }
        return resp.json();
      })
      .then(function (payload) {
        if (st.reqId !== myReq || st.snapshotSha !== mySha) return;
        if (!isValidPayload(payload, mySha)) {
          st.status = "error";
          st.data = null;
          renderBody(root, st);
          return;
        }
        st.status = "ready";
        st.data = payload;
        renderBody(root, st);
      })
      .catch(function () {
        if (st.reqId !== myReq || st.snapshotSha !== mySha) return;
        st.status = "error";
        st.data = null;
        renderBody(root, st);
      })
      .finally(() => clearTimeout(timer));
  }

  function render(root, lang, snapshotSha) {
    if (!root) return;
    var st = getState(root);
    st.lang = normalizeLang(lang);
    var nextSha = typeof snapshotSha === "string" ? snapshotSha.trim() : "";

    if (st.snapshotSha !== nextSha) {
      abortPending(st);
      st.reqId += 1;
      st.snapshotSha = nextSha;
      st.status = "idle";
      st.data = null;
    }

    if (!st.bound && typeof root.addEventListener === "function") {
      st.bound = true;
      root.addEventListener("toggle", function () {
        if (root.open && st.status === "idle") {
          loadImpact(root, st);
        }
      });
    }

    renderBody(root, st);

    if (root.open && st.status === "idle") {
      loadImpact(root, st);
    }
  }

  globalThis.RushProofImpact = { render };
})();
