/* RushProof Expiry-Hypothesis Comparison Component (Neon, IS50).
 * Standalone module populating <section id="expiry-compare" class="card" aria-labelledby="expiry-heading">.
 * Fetches relative ./expiry.json only (zero external URLs), syncs with #lang-select (EN/PT-BR/ES/ZH-Hans),
 * displays 123/5, 125/6, 126/8 under explicit unverified-expiry hypotheses, and degrades honestly on error. */
(function () {
  "use strict";

  const COPY = Object.freeze({
    en: Object.freeze({
      heading: "How lot expiry changes the result",
      badgeUnverified: "Expiry unconfirmed in SCO",
      sub: "SCO lists {units} units of {sku} due {eta}. These three dates are assumptions. Each simulation keeps the orders served by its own FEFO run. Those orders can change with the date.",
      colExpiry: "Assumed expiry",
      footNote: "More than 21 days left at dispatch. Peak: {peak} extra units left vs FEFO at any expiry cutoff. Difference on {horizon}: 0. Read-only simulation.",
      receiptLink: "Download expiry evidence (JSON)",
      loading: "Loading expiry-date hypotheses…",
      errorTitle: "Expiry scenarios are unavailable",
      errorDetail: "SCO has no confirmed expiry for this lot. The comparison figures are unavailable.",
      retry: "Try again",
      colOrders: "Orders kept",
      colImproved: "More shelf life",
    }),
    "pt-BR": Object.freeze({
      heading: "Como a validade do lote muda o resultado",
      badgeUnverified: "Validade não confirmada no SCO",
      sub: "O SCO registra {units} unidades de {sku} com chegada prevista em {eta}. As três validades são hipóteses. Cada simulação mantém os pedidos atendidos pelo FEFO daquela data. Os pedidos podem mudar entre datas.",
      colExpiry: "Validade simulada",
      footNote: "Mais de 21 dias de validade na expedição. Pico de {peak} unidades a mais no estoque frente ao FEFO em qualquer corte de vencimento. Diferença em {horizon}: 0. Simulação somente leitura.",
      receiptLink: "Baixar evidência de validade (JSON)",
      loading: "Carregando hipóteses de validade…",
      errorTitle: "Cenários de validade indisponíveis",
      errorDetail: "O SCO não tem validade confirmada para este lote. Os números da comparação estão indisponíveis.",
      retry: "Tentar novamente",
      colOrders: "Pedidos mantidos",
      colImproved: "Com mais validade",
    }),
    es: Object.freeze({
      heading: "Cómo cambia el resultado con la caducidad del lote",
      badgeUnverified: "Caducidad sin confirmar en SCO",
      sub: "SCO registra {units} unidades de {sku} con llegada prevista el {eta}. Las tres fechas son supuestos. Cada simulación conserva los pedidos atendidos por su propio FEFO. Los pedidos pueden cambiar entre fechas.",
      colExpiry: "Caducidad simulada",
      footNote: "Más de 21 días de vida útil al despacho. Pico de {peak} unidades extra en inventario frente a FEFO en cualquier corte de caducidad. Diferencia al {horizon}: 0. Simulación de solo lectura.",
      receiptLink: "Descargar evidencia de caducidad (JSON)",
      loading: "Cargando hipótesis de caducidad…",
      errorTitle: "Escenarios de caducidad no disponibles",
      errorDetail: "SCO no tiene una fecha de caducidad confirmada para este lote. Las cifras de comparación no están disponibles.",
      retry: "Intentar de nuevo",
      colOrders: "Pedidos mantenidos",
      colImproved: "Más vida útil",
    }),
    "zh-Hans": Object.freeze({
      heading: "批次有效期如何影响结果",
      badgeUnverified: "SCO 尚未确认有效期",
      sub: "SCO 记录了 {units} 件 {sku}，预计 {eta} 到货。三个有效期均为假设。每个情景保留其对应 FEFO 基准所满足的订单。订单可能随日期而变化。",
      colExpiry: "假设有效期",
      footNote: "发货时有效期须超过 21 天。任一有效期截止日，相比 FEFO 库存最多多留 {peak} 件。{horizon} 的差额为 0。只读模拟。",
      receiptLink: "下载效期核验证据（JSON）",
      loading: "正在加载效期情景假设…",
      errorTitle: "有效期情景暂不可用",
      errorDetail: "SCO 未确认此批次的有效期。当前无法显示比较数据。",
      retry: "重试",
      colOrders: "保留订单数",
      colImproved: "有效期余量增加",
    }),
  });

  function normalizeLocale(raw) {
    if (raw && Object.prototype.hasOwnProperty.call(COPY, raw)) return raw;
    const low = String(raw || "").toLowerCase();
    if (low.startsWith("pt")) return "pt-BR";
    if (low.startsWith("es")) return "es";
    if (low.startsWith("zh")) return "zh-Hans";
    return "en";
  }

  function readLocale() {
    const sel = document.getElementById("lang-select");
    if (sel && sel.value) return normalizeLocale(sel.value);
    return normalizeLocale(document.documentElement.lang || navigator.language || "en");
  }

  // Generated evidence for this replay, independent of the announced physical expiry.
  const expirySHA = "48476a917f24d6a12f8e812258d7032ce92d60f690ea1000b42d155eeb2fc7fb";
  const receiptSHA = "40fb4e09ebd72d56ca616943b5ad9cc0390e1874c68fbb9a115754b1b8a4455c";
  const scenarioDates = ["2027-01-11", "2027-01-12", "2027-01-13"];

  function validatePayload(data) {
    if (!data || data.status !== "unverified"
        || !Number.isInteger(data.announced_units) || data.announced_units <= 0
        || typeof data.sku !== "string" || !data.sku.trim()
        || !/^\d{4}-\d{2}-\d{2}$/.test(data.eta) || !/^\d{4}-\d{2}-\d{2}$/.test(data.risk_through)
        || !Array.isArray(data.scenarios) || data.scenarios.length !== scenarioDates.length
        || data.receipt !== "./receipts/expiry-evidence.json") {
      throw new Error("Invalid expiry scenario metadata");
    }
    if (!data.scenarios.every((row, i) => row && row.expiry === scenarioDates[i]
        && Number.isInteger(row.orders) && row.orders > 0
        && Number.isInteger(row.improved) && row.improved >= 0 && row.improved <= row.orders
        && Number.isInteger(row.peak) && row.peak >= 0 && row.peak <= 5
        && row.risk_delta_at_horizon === 0
        && row.difference_vs_jan13 === data.scenarios[2]?.orders - row.orders)) {
      throw new Error("Invalid expiry scenario rows");
    }
    return data;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function init() {
    const host = document.getElementById("expiry-compare");
    if (!host) return;

    let locale = readLocale();
    let state = { kind: "loading" };
    let pending;
    Object.defineProperty(globalThis, "RushProofExpiryPending", {
      get: () => state.kind === "loading" ? pending : null,
    });
    Object.defineProperty(globalThis, "RushProofExpiryEvidence", {
      get: () => state.kind === "ready" ? state.evidence : null,
    });

    function t(key, vars) {
      const dict = COPY[locale] || COPY.en;
      const tpl = dict[key] || COPY.en[key] || key;
      return vars ? String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : tpl;
    }

    function formatDate(value) {
      const language = locale === "en" ? "en-GB" : locale;
      const options = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };
      return new Intl.DateTimeFormat(language, options).format(new Date(`${value}T00:00:00Z`));
    }

    function render() {
      host.replaceChildren();
      const head = el("div", "exp-head");
      const h2 = el("h2", "exp-title", t("heading"));
      h2.id = "expiry-heading";
      head.append(h2);

      head.append(el("span", "exp-badge", t("badgeUnverified")));
      host.append(head);

      if (state.kind === "loading") {
        const p = el("p", "exp-state", t("loading"));
        p.setAttribute("role", "status");
        host.append(p);
        return;
      }

      if (state.kind === "error") {
        const box = el("div", "exp-error");
        box.setAttribute("role", "alert");
        box.append(
          el("p", "", t("errorTitle")),
          el("p", "", t("errorDetail"))
        );
        const btn = el("button", "exp-retry", t("retry"));
        btn.type = "button";
        btn.addEventListener("click", startLoad);
        box.append(btn);
        host.append(box);
        return;
      }

      const data = state.data;
      host.append(el("p", "exp-sub", t("sub", {
        sku: data.sku,
        units: data.announced_units,
        eta: formatDate(data.eta),
      })));

      const table = el("table", "exp-table");
      const thead = document.createElement("thead");
      const hrow = document.createElement("tr");
      const cols = [t("colExpiry"), t("colOrders"), t("colImproved")];
      for (const label of cols) {
        const th = el("th", "", label);
        th.scope = "col";
        hrow.append(th);
      }
      thead.append(hrow);
      table.append(thead);

      const tbody = document.createElement("tbody");
      let maxPeak = 0;
      for (const row of data.scenarios) {
        if (row.peak > maxPeak) maxPeak = row.peak;
        const tr = document.createElement("tr");

        const dateCell = el("th", "exp-date");
        dateCell.scope = "row";
        const date = el("time", "", formatDate(row.expiry));
        date.dateTime = row.expiry;
        dateCell.append(date);
        tr.append(dateCell, el("td", "", row.orders), el("td", "exp-pair", row.improved));
        tbody.append(tr);
      }
      table.append(tbody);
      host.append(table);

      const foot = el("div", "exp-foot");
      foot.append(el("p", "exp-note", t("footNote", { peak: maxPeak, horizon: formatDate(data.risk_through) })));
      const receipt = el("a", "exp-receipt-link", t("receiptLink"));
      receipt.href = data.receipt;
      receipt.download = "expiry-evidence.json";
      foot.append(receipt);
      host.append(foot);
    }

    function startLoad() {
      pending = load();
    }

    async function load() {
      state = { kind: "loading" };
      render();
      let failure = "fetch";
      try {
        const resp = await fetch("./expiry.json", { cache: "no-store" });
        failure = "HTTP " + resp.status;
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        failure = "response bytes";
        const bytes = await resp.arrayBuffer();
        let evidence = null;
        if (globalThis.crypto?.subtle) {
          failure = "digest";
          const digest = await crypto.subtle.digest("SHA-256", bytes);
          const sha256 = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
          if (sha256 !== expirySHA) throw new Error("Expiry scenarios differ from this build");
          evidence = Object.freeze({ sha256, receiptSHA });
        }
        failure = "invalid JSON or scenario data";
        const data = validatePayload(JSON.parse(new TextDecoder().decode(bytes)));
        state = { kind: "ready", data, evidence };
      } catch {
        console.warn("RushProof expiry comparison unavailable:", failure);
        state = { kind: "error" };
      }
      render();
    }

    const sel = document.getElementById("lang-select");
    if (sel) {
      sel.addEventListener("change", () => {
        locale = readLocale();
        render();
      });
    }

    startLoad();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
