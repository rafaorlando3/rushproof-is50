/* RushProof Read-Only Judge Demo controller (Neon, IS50).
 * Fetches relative ./case.json only (zero external URLs at runtime),
 * supports EN / PT-BR / ES / ZH-Hans with browser auto-detection,
 * switches between strict (>21d) and inclusive (>=21d) policies,
 * sorts exclusive promises by earliest ship-by date, and links active receipt download. */
(function () {
  "use strict";

  const COPY = Object.freeze({
    en: Object.freeze({
      docTitle: "RushProof — Read-Only SCO Policy Comparison",
      skipLink: "Skip to policy comparison",
      brandSub: "SCO Dispatch Triage · Read-only Judge Demo",
      langLabel: "Language",
      loadingTitle: "Loading verified SCO case…",
      expiryJump: "Compare assumed arrival-lot expiry dates",
      pairedHeading: "Keep {orders} baskets and restore two earlier promises",
      pairedCondition: "Simulation. Inbound expiry {expiry} is assumed and awaits SCO confirmation.",
      pairedOutcome: "{kept} of {fefo} FEFO promises preserved, up from {before} in the original RushProof plan. {risk} fewer unused units due to expire by 31 Jan than with FEFO.",
      pairedRestored: "Back on plan",
      pairedReplaced: "Leave the original plan",
      pairedTarget: "The 22 Dec basket stays covered. {lost} FEFO promises still fall outside this plan.",
      pairedDownload: "Download the paired-plan receipt (JSON)",
      loadingDetail: "Reading the frozen snapshot comparison from case.json.",
      errorTitle: "Could not load case.json",
      errorDetail: "No figures were substituted. Confirm case.json is served beside this page and retry.",
      retryBtn: "Try again",
      simBadge: "Read-only simulation · Verified SCO snapshot",
      heroHeading: "Guided receipt comparison",
      simNotice: "Same verified SCO snapshot (as of {asOf}) and hypothetical receipt ({sku}, {qty} units, available {avail}, expires {exp}). Read-only simulation: no stock or dispatch changes.",
      tabStrict: "Strict (> {days} days)",
      policyLabel: "Shelf-life eligibility policy",
      tabStrictSub: "Published policy · rejects day {days}",
      tabInclusive: "Inclusive (≥ {days} days)",
      tabInclusiveSub: "Accepts expiry on day {days}",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · original plan",
      labelFefo: "FEFO reference",
      labelRisk: "Units at risk",
      unitOrders: "complete orders",
      unitRisk: "vs FEFO",
      takeawayGain: "RushProof completes {rp} orders vs {fefo} with FEFO ({delta} units at risk) while keeping all {prot} orders from the initial plan covered.",
      takeawayTie: "Equal volume ({rp} vs {fefo}, {delta} units at risk) still swaps {rpOnly} RushProof-only and {fefoOnly} FEFO-only promises while keeping {prot} orders from the initial plan covered.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} units at risk) with {prot} orders from the initial plan still covered.",
      downloadStrict: "Download original strict-plan receipt (JSON)",
      downloadInclusive: "Download inclusive-plan receipt (JSON)",
      protectedNote: "{prot} orders from the initial plan stay covered · hold stays until physical receiving confirms lot and expiry.",
      promisesHeading: "Exclusive promises by earliest ship-by date",
      promisesSummary: "Sorted earliest ship-by first so you can inspect which customer promises change under {policy}.",
      fefoOnlyHeading: "FEFO only ({count})",
      rpOnlyHeading: "RushProof only ({count})",
      earlierFefoNote: "Earliest exclusive promises: {count} FEFO-only order(s) ship earlier than the RushProof-only set.",
      emptyList: "No exclusive orders for this side.",
      detailsSummary: "Snapshot provenance & receipt verification",
      provCase: "Case ID",
      provCommit: "Source commit",
      provSnapshot: "SCO snapshot SHA-256",
      provAsOf: "Snapshot date (as_of)",
      provReceipt: "Hypothetical receipt",
      provReceiptUrl: "Active receipt file",
      provVerifyHint: "Compare the digest in the JSON with the rebuilt receipt.",
      verifyLink: "Rebuild and verify the receipts",
      caseMeta: "Case {id} · {sku} ({qty})",
    }),
    "pt-BR": Object.freeze({
      docTitle: "RushProof — Comparação Somente Leitura de Políticas SCO",
      skipLink: "Ir para a comparação de políticas",
      brandSub: "Triagem de Expedição SCO · Demo Somente Leitura",
      langLabel: "Idioma",
      loadingTitle: "Carregando caso SCO verificado…",
      expiryJump: "Comparar hipóteses de validade do lote",
      pairedHeading: "Manter {orders} cestas e recuperar duas promessas mais cedo",
      pairedCondition: "Simulação. A validade da remessa em {expiry} é uma hipótese e aguarda confirmação no SCO.",
      pairedOutcome: "{kept} das {fefo} promessas do FEFO mantidas, ante {before} no plano original. Em relação ao FEFO, sobram {risk} unidades a menos com validade até 31/01.",
      pairedRestored: "Voltam ao plano",
      pairedReplaced: "Saem do plano original",
      pairedTarget: "A cesta de 22/12 continua coberta. {lost} promessas do FEFO ainda ficam de fora.",
      pairedDownload: "Baixar o recibo do plano comparado (JSON)",
      loadingDetail: "Lendo a comparação congelada em case.json.",
      errorTitle: "Não foi possível carregar case.json",
      errorDetail: "Nenhum número foi substituído. Verifique se case.json está disponível ao lado desta página e tente novamente.",
      retryBtn: "Tentar novamente",
      simBadge: "Simulação somente leitura · Snapshot SCO verificado",
      heroHeading: "Comparação do recebimento guiado",
      simNotice: "Mesmo snapshot SCO verificado (base {asOf}) e remessa hipotética ({sku}, {qty} unidades, disponível {avail}, validade {exp}). Simulação somente leitura: sem alteração de estoque ou envio.",
      tabStrict: "Estrita (> {days} dias)",
      policyLabel: "Regra de validade por lote",
      tabStrictSub: "Política publicada · rejeita o dia {days}",
      tabInclusive: "Inclusiva (≥ {days} dias)",
      tabInclusiveSub: "Aceita vencimento no dia {days}",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · plano original",
      labelFefo: "Referência FEFO",
      labelRisk: "Unidades em risco",
      unitOrders: "pedidos completos",
      unitRisk: "vs FEFO",
      takeawayGain: "RushProof completa {rp} pedidos contra {fefo} do FEFO ({delta} unidades em risco), preservando os {prot} pedidos já cobertos pelo plano inicial.",
      takeawayTie: "Empate em volume ({rp} vs {fefo}, {delta} unidades em risco) ainda troca {rpOnly} promessas exclusivas do RushProof por {fefoOnly} do FEFO, mantendo os {prot} pedidos do plano inicial.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} unidades em risco) com os {prot} pedidos do plano inicial preservados.",
      downloadStrict: "Baixar recibo do plano estrito original (JSON)",
      downloadInclusive: "Baixar recibo do plano inclusivo (JSON)",
      protectedNote: "{prot} pedidos do plano inicial preservados · retenção mantida até o recebimento físico confirmar lote e validade.",
      promisesHeading: "Promessas exclusivas por data mais cedo",
      promisesSummary: "Ordenadas pela menor data de envio para mostrar quais promessas mudam na política {policy}.",
      fefoOnlyHeading: "Somente FEFO ({count})",
      rpOnlyHeading: "Somente RushProof ({count})",
      earlierFefoNote: "O FEFO cobre {count} pedidos com prazo anterior ao primeiro pedido exclusivo do RushProof.",
      emptyList: "Nenhum pedido exclusivo neste lado.",
      detailsSummary: "Proveniência do snapshot e verificação do recibo",
      provCase: "ID do caso",
      provCommit: "Commit de origem",
      provSnapshot: "SHA-256 do snapshot SCO",
      provAsOf: "Data base (as_of)",
      provReceipt: "Remessa hipotética",
      provReceiptUrl: "Arquivo do recibo ativo",
      provVerifyHint: "Compare o hash no JSON com a do recibo reconstruído.",
      verifyLink: "Reconstruir e verificar os recibos",
      caseMeta: "Caso {id} · {sku} ({qty})",
    }),
    es: Object.freeze({
      docTitle: "RushProof — Comparación de Políticas SCO (Solo Lectura)",
      skipLink: "Ir a la comparación de políticas",
      brandSub: "Triaje de Despacho SCO · Demo Solo Lectura",
      langLabel: "Idioma",
      loadingTitle: "Cargando caso SCO verificado…",
      expiryJump: "Comparar supuestos de caducidad del lote",
      pairedHeading: "Mantener {orders} cestas y recuperar dos compromisos más tempranos",
      pairedCondition: "Simulación. La caducidad del envío del {expiry} es un supuesto pendiente de confirmación en SCO.",
      pairedOutcome: "Se conservan {kept} de {fefo} compromisos FEFO, frente a {before} en el plan original. Quedan {risk} unidades menos sin usar con caducidad hasta el 31/01 que con FEFO.",
      pairedRestored: "Vuelven al plan",
      pairedReplaced: "Salen del plan original",
      pairedTarget: "La cesta del 22/12 sigue cubierta. {lost} compromisos FEFO aún quedan fuera.",
      pairedDownload: "Descargar el recibo del plan comparado (JSON)",
      loadingDetail: "Leyendo la comparación congelada desde case.json.",
      errorTitle: "No se pudo cargar case.json",
      errorDetail: "No se sustituyó ningún dato. Verifique que case.json esté servido junto a esta página e intente de nuevo.",
      retryBtn: "Intentar de nuevo",
      simBadge: "Simulación de solo lectura · Instantánea SCO verificada",
      heroHeading: "Comparación de recepción guiada",
      simNotice: "Misma instantánea SCO verificada (fecha {asOf}) y envío hipotético ({sku}, {qty} unidades, disponible {avail}, caduca {exp}). Simulación de solo lectura: sin cambios de inventario ni despacho.",
      tabStrict: "Estricta (> {days} días)",
      policyLabel: "Regla de caducidad por lote",
      tabStrictSub: "Política publicada · rechaza el día {days}",
      tabInclusive: "Inclusiva (≥ {days} días)",
      tabInclusiveSub: "Acepta caducidad en el día {days}",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · plan original",
      labelFefo: "Referencia FEFO",
      labelRisk: "Unidades en riesgo",
      unitOrders: "pedidos completos",
      unitRisk: "vs FEFO",
      takeawayGain: "RushProof completa {rp} pedidos frente a {fefo} con FEFO ({delta} unidades en riesgo), preservando los {prot} pedidos del plan inicial.",
      takeawayTie: "Un empate en volumen ({rp} vs {fefo}, {delta} unidades en riesgo) sigue cambiando {rpOnly} promesas exclusivas de RushProof por {fefoOnly} de FEFO, conservando los {prot} pedidos del plan inicial.",
      takeawayOther: "RushProof: {rp} vs FEFO: {fefo} ({delta} unidades en riesgo) con los {prot} pedidos del plan inicial protegidos.",
      downloadStrict: "Descargar recibo del plan estricto original (JSON)",
      downloadInclusive: "Descargar recibo del plan inclusivo (JSON)",
      protectedNote: "{prot} pedidos del plan inicial protegidos · retención vigente hasta confirmar lote y caducidad en recepción.",
      promisesHeading: "Promesas exclusivas por fecha más temprana",
      promisesSummary: "Ordenadas por fecha de envío más próxima para ver qué promesas cambian bajo {policy}.",
      fefoOnlyHeading: "Solo FEFO ({count})",
      rpOnlyHeading: "Solo RushProof ({count})",
      earlierFefoNote: "Promesas más tempranas: {count} pedido(s) exclusivos de FEFO salen antes que el grupo exclusivo de RushProof.",
      emptyList: "Sin pedidos exclusivos en este lado.",
      detailsSummary: "Procedencia de la instantánea y verificación del recibo",
      provCase: "ID del caso",
      provCommit: "Commit de origen",
      provSnapshot: "SHA-256 de instantánea SCO",
      provAsOf: "Fecha base (as_of)",
      provReceipt: "Recepción hipotética",
      provReceiptUrl: "Archivo de recibo activo",
      provVerifyHint: "Compare la huella del JSON con la del comprobante reconstruido.",
      verifyLink: "Reconstruir y verificar los comprobantes",
      caseMeta: "Caso {id} · {sku} ({qty})",
    }),
    "zh-Hans": Object.freeze({
      docTitle: "RushProof — SCO 策略只读对比演示",
      skipLink: "跳转到策略对比",
      brandSub: "SCO 发货分诊 · 评委只读演示",
      langLabel: "语言",
      loadingTitle: "正在加载已验证的 SCO 案例…",
      expiryJump: "比较批次有效期假设",
      pairedHeading: "保持 {orders} 份礼篮齐套，并恢复两笔较早的承诺",
      pairedCondition: "模拟。假设到货批次有效期为 {expiry}，SCO 尚未确认。",
      pairedOutcome: "保留 FEFO 方案 {fefo} 笔中的 {kept} 笔承诺，原方案保留 {before} 笔。与 FEFO 相比，截至 1 月 31 日到期的未用库存少 {risk} 件。",
      pairedRestored: "恢复到计划",
      pairedReplaced: "移出原计划",
      pairedTarget: "12 月 22 日的礼篮仍可齐套。另有 {lost} 笔 FEFO 承诺未纳入此方案。",
      pairedDownload: "下载方案对比凭证（JSON）",
      loadingDetail: "正在从 case.json 读取冻结快照对比数据。",
      errorTitle: "无法加载 case.json",
      errorDetail: "未以固定数字替代。请确认 case.json 与本页位于同一目录后重试。",
      retryBtn: "重试",
      simBadge: "只读模拟 · 已验证 SCO 快照",
      heroHeading: "引导收货方案对比",
      simNotice: "基于同一已验证 SCO 快照（基准日 {asOf}）和假设来货（{sku}，{qty} 件，到货 {avail}，效期 {exp}）。只读模拟，不改动库存或发货。",
      tabStrict: "严格（> {days} 天）",
      policyLabel: "批次效期判定规则",
      tabStrictSub: "已发布策略 · 拒绝第 {days} 天",
      tabInclusive: "包含（≥ {days} 天）",
      tabInclusiveSub: "允许第 {days} 天边界",
      labelRushProof: "RushProof",
      labelRushProofStrict: "RushProof · 原方案",
      labelFefo: "FEFO 基准",
      labelRisk: "风险件数",
      unitOrders: "完整订单",
      unitRisk: "较 FEFO",
      takeawayGain: "RushProof 完成 {rp} 笔订单，FEFO 完成 {fefo} 笔（风险件数 {delta}），同时保留初始方案覆盖的全部 {prot} 笔订单。",
      takeawayTie: "总量持平（{rp} 对 {fefo}，风险件数 {delta}）仍会互换 {rpOnly} 笔 RushProof 独有承诺与 {fefoOnly} 笔 FEFO 独有承诺，同时保留初始方案覆盖的 {prot} 笔订单。",
      takeawayOther: "RushProof：{rp} 对 FEFO：{fefo}（风险件数 {delta}），保留初始方案覆盖的 {prot} 笔订单。",
      downloadStrict: "下载原严格规则方案回执（JSON）",
      downloadInclusive: "下载包含边界日方案回执（JSON）",
      protectedNote: "保留初始方案覆盖的 {prot} 笔订单 · 在收货处核实批次与效期前保持暂扣。",
      promisesHeading: "按最早发货日排序的独有承诺",
      promisesSummary: "按最早发货日升序排列，直观查看 {policy} 策略下哪些客户承诺发生变化。",
      fefoOnlyHeading: "仅 FEFO 覆盖（{count}）",
      rpOnlyHeading: "仅 RushProof 覆盖（{count}）",
      earlierFefoNote: "更早承诺提示：有 {count} 笔仅 FEFO 覆盖的订单发货日早于 RushProof 独有集合。",
      emptyList: "该侧无独有订单。",
      detailsSummary: "快照溯源与回执核验",
      provCase: "案例 ID",
      provCommit: "源码提交 SHA",
      provSnapshot: "SCO 快照 SHA-256",
      provAsOf: "快照基准日 (as_of)",
      provReceipt: "假设来货",
      provReceiptUrl: "当前回执文件",
      provVerifyHint: "将 JSON 中的哈希与重新生成的凭证比对。",
      verifyLink: "重新生成并验证凭证",
      caseMeta: "案例 {id} · {sku} ({qty})",
    }),
  });

  function detectLocale() {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : [navigator.language || "en"];
    for (const raw of langs) {
      const lower = String(raw || "").toLowerCase();
      if (lower.startsWith("pt")) return "pt-BR";
      if (lower.startsWith("es")) return "es";
      if (lower.startsWith("zh")) return "zh-Hans";
      if (lower.startsWith("en")) return "en";
    }
    return "en";
  }

  let locale = detectLocale();
  let caseData = null;
  let activePolicyId = "strict";
  let pairedPlan = null;

  const $ = (id) => document.getElementById(id);

  function t(key, vars) {
    const dict = COPY[locale] || COPY.en;
    const tpl = dict[key] || COPY.en[key] || key;
    return vars ? String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : tpl;
  }

  function formatSigned(n) {
    if (typeof n !== "number" || !Number.isFinite(n)) return "—";
    if (n > 0) return "+" + n;
    return String(n);
  }

  function sortPromises(list) {
    return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
      const da = String(a?.ship_by || "");
      const db = String(b?.ship_by || "");
      if (da !== db) return da.localeCompare(db);
      return String(a?.id || "").localeCompare(String(b?.id || ""));
    });
  }

  function validateCasePayload(data) {
    if (!data || typeof data !== "object") throw new Error("Invalid case payload");
    if (!data.case_id || !data.receipt || !Array.isArray(data.policies) || data.policies.length === 0) {
      throw new Error("Missing required case.json fields");
    }
    if (data.policies.map((policy) => policy?.id).join(",") !== "strict,inclusive") {
      throw new Error("Expected strict and inclusive policies");
    }
    for (const p of data.policies) {
      if (!Number.isInteger(p.rushproof) || !Number.isInteger(p.fefo)
          || p.receipt_url !== `receipts/${p.id}.json`) {
        throw new Error("Invalid policy entry in case.json");
      }
    }
    return data;
  }

  function policyShortName(p) {
    return p.accept_day_21
      ? t("tabInclusive", { days: p.minimum_days })
      : t("tabStrict", { days: p.minimum_days });
  }

  function renderStaticChrome() {
    document.documentElement.lang = locale;
    document.title = t("docTitle");
    $("skip-link").textContent = t("skipLink");
    $("brand-sub").textContent = t("brandSub");
    $("expiry-jump").textContent = t("expiryJump");
    $("lang-label").textContent = t("langLabel");
    $("lang-select").setAttribute("aria-label", t("langLabel"));
    $("policy-tablist").setAttribute("aria-label", t("policyLabel"));
    $("lang-select").value = locale;
    $("retry-btn").textContent = t("retryBtn");
  }

  function showState(kind, detailText) {
    const card = $("status-card");
    card.hidden = false;
    card.setAttribute("data-state", kind);
    card.setAttribute("role", kind === "error" ? "alert" : "status");
    $("demo-app").hidden = true;
    if (kind === "loading") {
      $("status-title").textContent = t("loadingTitle");
      $("status-detail").textContent = t("loadingDetail");
      $("status-actions").hidden = true;
    } else {
      $("status-title").textContent = t("errorTitle");
      $("status-detail").textContent = detailText ? `${t("errorDetail")} (${detailText})` : t("errorDetail");
      $("status-actions").hidden = false;
    }
  }

  function renderPromiseList(container, items) {
    container.replaceChildren();
    if (!items.length) {
      const li = document.createElement("li");
      li.className = "promise-item";
      li.textContent = t("emptyList");
      container.append(li);
      return;
    }
    for (const item of items) {
      const li = document.createElement("li");
      li.className = "promise-item";
      const d = document.createElement("span");
      d.className = "promise-date";
      d.textContent = String(item.ship_by || "—");
      const id = document.createElement("span");
      id.className = "promise-id";
      id.textContent = String(item.id || "").slice(0, 8);
      id.title = String(item.id || "");
      li.append(d, id);
      container.append(li);
    }
  }

  function renderProvenance(data, policy) {
    const dl = $("provenance-list");
    dl.replaceChildren();
    const r = data.receipt;
    const rows = [
      [t("provCase"), String(data.case_id)],
      [t("provCommit"), String(data.source_commit || "—")],
      [t("provSnapshot"), String(data.snapshot_sha256 || "—")],
      [t("provAsOf"), String(data.as_of || "—")],
      [t("provReceipt"), `${r.sku} · ${r.quantity} · ${r.available_on} → ${r.expires_on}`],
      [t("provReceiptUrl"), `${policy.receipt_url} — ${t("provVerifyHint")}`],
    ];
    for (const [label, value] of rows) {
      const wrap = document.createElement("div");
      wrap.className = "prov-row";
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = value;
      wrap.append(dt, dd);
      dl.append(wrap);
    }
  }

  function renderTabs(policies) {
    const bar = $("policy-tablist");
    bar.replaceChildren();
    policies.forEach((p, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "policy-tab";
      btn.id = `tab-${p.id}`;
      btn.setAttribute("role", "tab");
      const selected = p.id === activePolicyId;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.setAttribute("aria-controls", "policy-panel");
      btn.tabIndex = selected ? 0 : -1;

      const title = document.createElement("span");
      title.textContent = `${policyShortName(p)} · ${p.rushproof}×${p.fefo}`;
      const sub = document.createElement("span");
      sub.className = "policy-tab-sub";
      sub.textContent = p.accept_day_21
        ? t("tabInclusiveSub", { days: p.minimum_days })
        : t("tabStrictSub", { days: p.minimum_days });
      btn.append(title, sub);

      btn.addEventListener("click", () => {
        activePolicyId = p.id;
        renderCase();
      });
      btn.addEventListener("keydown", (ev) => {
        let nextIdx = null;
        if (ev.key === "ArrowRight") nextIdx = (idx + 1) % policies.length;
        else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + policies.length) % policies.length;
        else if (ev.key === "Home") nextIdx = 0;
        else if (ev.key === "End") nextIdx = policies.length - 1;
        if (nextIdx !== null) {
          ev.preventDefault();
          activePolicyId = policies[nextIdx].id;
          renderCase();
          const target = $(`tab-${activePolicyId}`);
          if (target) target.focus();
        }
      });
      bar.append(btn);
    });
  }

  function renderPairedPlan() {
    const panel = $("paired-plan");
    panel.hidden = activePolicyId !== "strict" || !pairedPlan;
    if (panel.hidden) return;

    const { alternative: plan, published_plan: before, fefo_orders: fefo } = pairedPlan;
    const formatDate = (iso, withYear = false) => new Intl.DateTimeFormat(locale, {
      day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC",
    }).format(new Date(iso));
    const dates = (rows) => rows.map(({ ship_by }) => formatDate(ship_by)).join(" · ");
    $("paired-heading").textContent = t("pairedHeading", { orders: plan.orders });
    $("paired-condition").textContent = t("pairedCondition", { expiry: formatDate(pairedPlan.receipt.expires_on, true) });
    $("paired-outcome").textContent = t("pairedOutcome", {
      kept: plan.kept_fefo, fefo, before: before.kept_fefo, risk: -plan.risk_delta_vs_fefo,
    });
    $("paired-restored-label").textContent = t("pairedRestored");
    $("paired-restored").textContent = dates(plan.restored_fefo);
    $("paired-replaced-label").textContent = t("pairedReplaced");
    $("paired-replaced").textContent = dates(plan.replaced_from_published);
    $("paired-target").textContent = t("pairedTarget", { lost: fefo - plan.kept_fefo });
    $("paired-download").textContent = t("pairedDownload");
  }

  async function loadPairedPlan(data) {
    try {
      const response = await fetch("./receipts/paired-promises.json", {
        cache: "no-store", credentials: "omit", redirect: "error",
      });
      if (!response.ok) return;
      const candidate = await response.json();
      const reference = data.policies.find(({ id }) => id === "strict");
      const plan = candidate.alternative;
      const before = candidate.published_plan;
      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      const hasDates = (value) => Array.isArray(value) && value.length === 2 &&
        value.every(({ ship_by }) => datePattern.test(ship_by) && Number.isFinite(Date.parse(ship_by)));
      if (caseData !== data || !reference || !plan || !before ||
          candidate.kind !== "rushproof_paired_promise_receipt_v1" ||
          candidate.case_id !== data.case_id || candidate.snapshot_sha256 !== data.snapshot_sha256 ||
          candidate.policy?.id !== "strict" || candidate.policy.accept_day_21 !== false ||
          candidate.policy.minimum_days !== reference.minimum_days ||
          candidate.physical_expiry_confirmed !== false || candidate.protected_count !== data.protected_count ||
          !["sku", "quantity", "available_on", "expires_on"].every((key) => candidate.receipt?.[key] === data.receipt[key]) ||
          candidate.fefo_orders !== reference.fefo || before.orders !== reference.rushproof ||
          before.kept_fefo !== reference.fefo - reference.fefo_only.length ||
          before.risk_delta_vs_fefo !== reference.risk_delta || plan.orders !== before.orders ||
          plan.kept_fefo !== before.kept_fefo + 2 || plan.kept_fefo > candidate.fefo_orders ||
          !Number.isInteger(plan.risk_delta_vs_fefo) || plan.risk_delta_vs_fefo >= before.risk_delta_vs_fefo ||
          plan.target_complete !== true || !hasDates(plan.restored_fefo) || !hasDates(plan.replaced_from_published)) return;
      pairedPlan = candidate;
      renderPairedPlan();
    } catch {
      // The reference case remains available if its optional comparison cannot load.
    }
  }

  function renderCase() {
    if (!caseData) return;
    $("status-card").hidden = true;
    $("demo-app").hidden = false;

    const policies = caseData.policies;
    const active = policies.find((p) => p.id === activePolicyId) || policies[0];
    activePolicyId = active.id;

    const r = caseData.receipt;
    $("sim-badge").textContent = t("simBadge");
    $("case-meta").textContent = t("caseMeta", {
      id: String(caseData.case_id).slice(0, 8),
      sku: r.sku,
      qty: r.quantity,
    });
    $("hero-heading").textContent = t("heroHeading");
    $("sim-notice").textContent = t("simNotice", {
      asOf: caseData.as_of,
      sku: r.sku,
      qty: r.quantity,
      avail: r.available_on,
      exp: r.expires_on,
    });

    renderTabs(policies);

    $("policy-panel").setAttribute("aria-labelledby", `tab-${active.id}`);
    $("label-rushproof").textContent = t(active.id === "strict" ? "labelRushProofStrict" : "labelRushProof");
    $("label-fefo").textContent = t("labelFefo");
    $("label-risk").textContent = t("labelRisk");
    $("unit-rushproof").textContent = t("unitOrders");
    $("unit-fefo").textContent = t("unitOrders");
    $("unit-risk").textContent = t("unitRisk");

    $("val-rushproof").textContent = String(active.rushproof);
    $("val-fefo").textContent = String(active.fefo);
    $("val-risk").textContent = formatSigned(active.risk_delta);

    const fefoSorted = sortPromises(active.fefo_only);
    const rpSorted = sortPromises(active.rushproof_only);

    const takeawayKey = active.rushproof > active.fefo
      ? "takeawayGain"
      : (active.rushproof === active.fefo ? "takeawayTie" : "takeawayOther");
    $("policy-takeaway").textContent = t(takeawayKey, {
      rp: active.rushproof,
      fefo: active.fefo,
      delta: formatSigned(active.risk_delta),
      prot: caseData.protected_count,
      rpOnly: rpSorted.length,
      fefoOnly: fefoSorted.length,
    });

    const dlLink = $("receipt-download");
    dlLink.href = `./${active.receipt_url.replace(/^\.\//, "")}`;
    dlLink.download = `rushproof-${active.id}-receipt.json`;
    dlLink.textContent = t(active.id === "strict" ? "downloadStrict" : "downloadInclusive");

    $("protected-note").textContent = t("protectedNote", { prot: caseData.protected_count });

    $("promises-heading").textContent = t("promisesHeading");
    $("promises-summary").textContent = t("promisesSummary", { policy: policyShortName(active) });
    $("fefo-only-heading").textContent = t("fefoOnlyHeading", { count: fefoSorted.length });
    $("rp-only-heading").textContent = t("rpOnlyHeading", { count: rpSorted.length });

    const earlierNote = $("fefo-earlier-note");
    if (typeof active.earlier_fefo_only === "number" && active.earlier_fefo_only > 0) {
      earlierNote.textContent = t("earlierFefoNote", { count: active.earlier_fefo_only });
      earlierNote.hidden = false;
    } else {
      earlierNote.hidden = true;
    }

    renderPromiseList($("fefo-only-list"), fefoSorted);
    renderPromiseList($("rp-only-list"), rpSorted);

    $("details-summary").textContent = t("detailsSummary");
    $("verify-link").textContent = t("verifyLink");
    renderProvenance(caseData, active);
    renderPairedPlan();
  }

  async function loadCase() {
    renderStaticChrome();
    showState("loading");
    pairedPlan = null;
    try {
      const resp = await fetch("./case.json", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      caseData = validateCasePayload(json);
      activePolicyId = caseData.policies.some((p) => p.id === "strict")
        ? "strict"
        : caseData.policies[0].id;
      renderCase();
      void loadPairedPlan(caseData);
    } catch (err) {
      caseData = null;
      showState("error", err && err.message ? err.message : "fetch_failed");
    }
  }

  $("lang-select").addEventListener("change", (ev) => {
    const next = ev.target.value;
    if (Object.prototype.hasOwnProperty.call(COPY, next)) {
      locale = next;
      renderStaticChrome();
      if (caseData) renderCase();
      else showState($("status-card").getAttribute("data-state") || "loading");
    }
  });

  $("retry-btn").addEventListener("click", () => {
    loadCase();
  });

  loadCase();
})();
