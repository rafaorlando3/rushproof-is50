/* RushProof Expiry-Hypothesis Comparison Component (Neon, IS50).
 * Standalone module populating <section id="expiry-compare" class="card" aria-labelledby="expiry-heading">.
 * Loads ./expiry.json and checks its local receipt on demand, syncs with #lang-select (EN/PT-BR/ES/ZH-Hans),
 * displays 123/5, 125/6, 126/8 under explicit unverified-expiry hypotheses, and degrades honestly on error. */
(function () {
  "use strict";

  const COPY = Object.freeze({
    en: Object.freeze({
      heading: "What if the lot expires earlier?",
      badgeUnverified: "Expiry unconfirmed in SCO",
      sub: "{sku} · {units} units due {eta}. Strict only, over 21 days at dispatch. FEFO is recalculated for each date. Select a count to see days gained.",
      colExpiry: "Assumed expiry",
      footNote: "Peak extra stock vs FEFO at any expiry cutoff: {peak} units. Gap on {horizon}: 0. Simulation only.",
      fileError: "Could not verify or save the receipt. Try again.",
      receiptLink: "Download expiry evidence (JSON)",
      loading: "Loading expiry-date hypotheses…",
      errorTitle: "Expiry scenarios are unavailable",
      errorDetail: "SCO has no confirmed expiry for this lot. The comparison figures are unavailable.",
      retry: "Try again",
      subset: "{improved} of {orders}",
      daysTitle: "{date} · Days left at dispatch",
      metric: "Earliest expiry among ingredients. Same orders as FEFO.",
      days: "{before} to {after} days",
      one: "1 order",
      many: "{count} orders",
      checking: "Checking the receipt…",
      noProof: "Could not verify days gained. Select the count again to retry.",
      colImproved: "FEFO orders with longer shelf life",
    }),
    "pt-BR": Object.freeze({
      heading: "E se o lote vencer antes?",
      badgeUnverified: "Validade não confirmada no SCO",
      sub: "{sku} · {units} unidades previstas para {eta}. Regra estrita, mais de 21 dias na expedição. Recalculamos o FEFO por data. Selecione o resultado para ver os dias ganhos.",
      colExpiry: "Validade simulada",
      footNote: "Estoque extra frente ao FEFO por corte de validade: até {peak} unidades. Diferença em {horizon}: 0. Apenas simulação.",
      fileError: "Falha ao conferir ou salvar o recibo. Tente de novo.",
      receiptLink: "Baixar evidência de validade (JSON)",
      loading: "Carregando hipóteses de validade…",
      errorTitle: "Cenários de validade indisponíveis",
      errorDetail: "O SCO não tem validade confirmada para este lote. Os números da comparação estão indisponíveis.",
      retry: "Tentar novamente",
      subset: "{improved} de {orders}",
      daysTitle: "{date} · Dias restantes na expedição",
      metric: "Vale o ingrediente que vence primeiro. São os mesmos pedidos do FEFO.",
      days: "De {before} para {after} dias",
      one: "1 pedido",
      many: "{count} pedidos",
      checking: "Conferindo o recibo…",
      noProof: "Não foi possível conferir os dias ganhos. Selecione o resultado de novo para tentar.",
      colImproved: "Pedidos FEFO com mais validade",
    }),
    es: Object.freeze({
      heading: "¿Y si el lote vence antes?",
      badgeUnverified: "Caducidad sin confirmar en SCO",
      sub: "{sku} · {units} unidades previstas para el {eta}. Regla estricta, más de 21 días al despachar. Recalculamos FEFO para cada fecha. Elige un resultado para ver los días ganados.",
      colExpiry: "Caducidad simulada",
      footNote: "Inventario adicional frente a FEFO por fecha de corte: hasta {peak} unidades. Diferencia al {horizon}: 0. Solo simulación.",
      fileError: "No se pudo verificar o guardar el comprobante. Inténtalo de nuevo.",
      receiptLink: "Descargar evidencia de caducidad (JSON)",
      loading: "Cargando hipótesis de caducidad…",
      errorTitle: "Escenarios de caducidad no disponibles",
      errorDetail: "SCO no tiene una fecha de caducidad confirmada para este lote. Las cifras de comparación no están disponibles.",
      retry: "Intentar de nuevo",
      subset: "{improved} de {orders}",
      daysTitle: "{date} · Días restantes al despachar",
      metric: "Cuenta el ingrediente que vence primero. Son los mismos pedidos de FEFO.",
      days: "De {before} a {after} días",
      one: "1 pedido",
      many: "{count} pedidos",
      checking: "Verificando el comprobante…",
      noProof: "No se pudo verificar la ganancia. Elige otra vez la cifra para reintentar.",
      colImproved: "Pedidos FEFO con más vida útil",
    }),
    "zh-Hans": Object.freeze({
      heading: "如果批次提前到期？",
      badgeUnverified: "SCO 尚未确认有效期",
      sub: "{sku} 共 {units} 件，预计 {eta} 到货。仅按严格规则，发货时剩余超过 21 天。每个日期均重新计算 FEFO。选择数字查看增加的天数。",
      colExpiry: "假设有效期",
      footNote: "按各到期日统计，库存比 FEFO 最多多出 {peak} 件。{horizon} 差额为 0。仅为模拟。",
      fileError: "无法核对或保存凭证，请重试。",
      receiptLink: "下载效期核验证据（JSON）",
      loading: "正在加载效期情景假设…",
      errorTitle: "有效期情景暂不可用",
      errorDetail: "SCO 未确认此批次的有效期。当前无法显示比较数据。",
      retry: "重试",
      subset: "{orders} 单中有 {improved} 单",
      daysTitle: "{date} · 发货时剩余天数",
      metric: "以最早到期的原料为准。订单与 FEFO 相同。",
      days: "从 {before} 天到 {after} 天",
      one: "1 单",
      many: "{count} 单",
      checking: "正在核对凭证…",
      noProof: "无法核实增加的天数。请重新选择数字重试。",
      colImproved: "保质期延长的 FEFO 订单",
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

    // One read on demand. Keep the dated FEFO populations separate.
    let gains;
    // Only one verified receipt can exist for this build. Keep its object URL
    // through language switches and back/forward restores, until document unload.
    let pinnedUrl;
    function readGains(data) {
      if (!gains) {
        gains = loadGains(data).catch(error => {
          gains = null;
          throw error;
        });
      }
      return gains;
    }

    async function loadGains(data) {
      if (!state.evidence) throw new Error("Unverified expiry inputs");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      let bytes;
      try {
        const response = await fetch(data.receipt, {
          cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        bytes = await response.arrayBuffer();
      } finally {
        clearTimeout(timeout);
      }
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const sha = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
      if (sha !== receiptSHA) throw new Error("Receipt digest mismatch");
      const proof = JSON.parse(new TextDecoder().decode(bytes));
      if (proof.expiry_json_sha256 !== expirySHA || proof.source.physical_expiry_confirmed !== false ||
          proof.rules.minimum_remaining_days_exclusive !== 21) throw new Error("Expiry scope mismatch");
      const rows = new Map();
      for (const expected of data.scenarios) {
        const row = proof.scenarios.find(r => r.expiry === expected.expiry);
        if (!row || row.orders !== expected.orders || row.improved_orders.length !== expected.improved) {
          throw new Error("Expiry totals mismatch");
        }
        const groups = new Map();
        for (const order of row.improved_orders) {
          const before = order.remaining_days_before;
          const after = order.remaining_days_after;
          const key = before + ":" + after;
          if (!groups.has(key)) groups.set(key, { before, after, count: 0 });
          groups.get(key).count++;
        }
        rows.set(row.expiry, [...groups.values()].sort((a, b) => a.before - b.before || a.after - b.after));
      }
      return { rows, bytes };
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
      const cols = [t("colExpiry"), t("colImproved")];
      for (const label of cols) {
        const th = el("th", "", label);
        th.scope = "col";
        hrow.append(th);
      }
      thead.append(hrow);
      table.append(thead);

      const tbody = document.createElement("tbody");
      const detail = el("div", "exp-detail");
      detail.id = "exp-detail";
      detail.setAttribute("role", "status");
      detail.hidden = true;
      let active;
      let maxPeak = 0;
      for (const row of data.scenarios) {
        if (row.peak > maxPeak) maxPeak = row.peak;
        const tr = document.createElement("tr");

        const dateCell = el("th", "exp-date");
        dateCell.scope = "row";
        const date = el("time", "", formatDate(row.expiry));
        date.dateTime = row.expiry;
        dateCell.append(date);
        const cell = el("td", "exp-pair");
        const button = el("button", "exp-count", t("subset", row));
        button.type = "button";
        dateCell.id = "exp-date-" + row.expiry;
        button.setAttribute("aria-describedby", dateCell.id);
        button.setAttribute("aria-expanded", "false");
        button.setAttribute("aria-controls", detail.id);
        button.addEventListener("click", async () => {
          const collapse = active === button;
          if (active) active.setAttribute("aria-expanded", "false");
          active = collapse ? null : button;
          detail.hidden = collapse;
          if (collapse) return;
          button.setAttribute("aria-expanded", "true");
          detail.textContent = t("checking");
          try {
            const { rows } = await readGains(data);
            if (active !== button || !detail.isConnected) return;
            const list = el("ul", "exp-gains");
            for (const group of rows.get(row.expiry)) {
              const item = document.createElement("li");
              item.append(el("span", "", group.count === 1 ? t("one") : t("many", group)),
                          el("strong", "", t("days", group)));
              list.append(item);
            }
            detail.replaceChildren(el("strong", "", t("daysTitle", { date: formatDate(row.expiry) })),
                                   list, el("p", "", t("metric")));
          } catch (error) {
            if (active !== button || !detail.isConnected) return;
            console.warn("RushProof shelf life:", error.message);
            button.setAttribute("aria-expanded", "false");
            active = null;
            detail.textContent = t("noProof");
          }
        });
        cell.append(button);
        tr.append(dateCell, cell);
        tbody.append(tr);
      }
      table.append(tbody);
      host.append(table, detail);

      const foot = el("div", "exp-foot");
      foot.append(el("p", "exp-note", t("footNote", { peak: maxPeak, horizon: formatDate(data.risk_through) })));
      const receipt = el("button", "exp-receipt-link", t("receiptLink"));
      receipt.type = "button";
      const status = el("p", "exp-save-status");
      status.setAttribute("role", "status");
      receipt.addEventListener("click", async () => {
        if (receipt.getAttribute("aria-busy") === "true") return;
        receipt.setAttribute("aria-busy", "true");
        receipt.setAttribute("aria-disabled", "true");
        status.textContent = t("checking");
        try {
          const { bytes } = await readGains(data);
          if (!receipt.isConnected) return;
          // Use the exact bytes that supplied the table, never a second HTTP read.
          if (!pinnedUrl) {
            pinnedUrl = URL.createObjectURL(new Blob([bytes], { type: "application/json" }));
          }
          const saver = document.createElement("a");
          saver.href = pinnedUrl;
          saver.download = "expiry-evidence.json";
          document.body.append(saver);
          try {
            saver.click();
          } finally {
            saver.remove();
          }
          status.textContent = "";
        } catch (error) {
          console.warn("RushProof expiry download:", error.message);
          if (receipt.isConnected) status.textContent = t("fileError");
        } finally {
          receipt.removeAttribute("aria-busy");
          receipt.removeAttribute("aria-disabled");
        }
      });
      foot.append(receipt, status);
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
