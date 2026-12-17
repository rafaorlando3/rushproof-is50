/* RushProof Browser Integrity Check (Neon, IS50).
 * Verifies exact raw-byte SHA-256 of the fixed published JSON artifacts against
 * ./verify-manifest.json (schema: rushproof.judge-integrity.v1) on user click only.
 * Reconciles published strict order IDs after integrity verification.
 * Never fetches paths from the manifest, never claims cryptographic signature,
 * live SCO execution, physical confirmation, or allocation recomputation. */
(function () {
  "use strict";

  const MANIFEST_URL = "./verify-manifest.json";
  const EXPECTED_SCHEMA = "rushproof.judge-integrity.v1";
  const FIXED_PATHS = Object.freeze([
    "case.json",
    "expiry.json",
    "receipts/strict.json",
    "receipts/inclusive.json",
    "receipts/expiry-evidence.json",
    "receipts/paired-promises.json",
  ]);
  // Receipt hashes are also pinned to this build. A consistent but stale
  // manifest must never attach an unrelated comparison to this screen.
  const STRICT_SHA = "096f5a22e416740a5c865a6578e468a814ff56b5d1b770e8c25506f166c24fd8";
  const PAIRED_SHA = "36e5f21192a9b6f3f89777fba04232ea284f73bae25289e7537c8bfea3f04e18";
  const STRICT_PATH = "receipts/strict.json";
  const PAIRED_PATH = "receipts/paired-promises.json";
  const HEX64_RE = /^[0-9a-f]{64}$/;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  // Above this many FEFO exceptions the counts stay, but no list is shown.
  const MAX_EXCEPTIONS = 5;
  const TIMEOUT_MS = 8000;
  // Pre-computed and read-only: what the three FEFO promises above still lack in the strict paired
  // simulation that keeps every line of its 131 orders (source: vinculos-2319/qa/bound.json). It is shown
  // only when the pinned strict and paired receipt bytes, the snapshot, the hypothetical receipt and the
  // exact three orders with their dates all match. It is not recalculated from the six files.
  const GAP = Object.freeze({
    snapshot: "c8b3f84a8cdf0557f59820021637b744f62cf765127c6f146865b2700dacc734",
    caseId: "50e1fd5c-cc22-4c90-be89-cb95d2ae6820",
    planOrders: 131,
    missingSku: "PART004",
    receipt: Object.freeze({ sku: "PART001", quantity: 117, available_on: "2026-12-11", expires_on: "2027-01-13" }),
    items: Object.freeze([
      Object.freeze({ id: "5dd8951b-60b0-4d25-847c-741a3a5fadbe", ship_by: "2026-12-17", units: 3 }),
      Object.freeze({ id: "b6e91426-7a31-403d-a68d-487e4df18dd3", ship_by: "2026-12-18", units: 4 }),
      Object.freeze({ id: "f43b0052-bf32-4527-8fd3-e762343e0610", ship_by: "2026-12-19", units: 2 }),
    ]),
  });

  const COPY = Object.freeze({
    en: Object.freeze({
      btnIdle: "Verify published evidence",
      fileProof: "{count}/{count} files verified",
      decision: "Paired · Strict · {plan} orders vs {base} FEFO",
      kept: "Kept",
      added: "Added",
      removed: "Left out",
      pendingOrders: "Orders left out",
      gapTotal: "{total} units short",
      conditions: "Check PART001 on arrival. Each PART004 lot needs over 21 days left at dispatch.",
      detailGuide: "Precomputed shortage, not recalculated here.",
      btnBusy: "Checking {count} files…",
      pairedCheckExceptions: "Check 3 FEFO promises left out",
      pairedReturn: "Back to paired plan",
      pendingTitle: "Checking SHA-256 of all {count} published files…",
      verifiedTitle: "Integrity verified: {count} of {count} published files match this version's manifest.",
      mismatchTitle: "Verification failed (inconclusive): file digest mismatch.",
      inconclusiveTitle: "Verification inconclusive: could not confirm all {count} files.",
      scopeNote: "Checks file hashes and compares order IDs locally. No signature, live SCO run, physical confirmation or recalculation of allocations. No orders change.",
      detailsSummary: "Files and verification limits",
      reasonTimeout: "Timed out waiting for a published file.",
      reasonCrypto: "Browser Web Crypto SHA-256 is unavailable in this context.",
      reasonManifest: "Manifest verify-manifest.json is missing, unreadable, or invalid.",
      reasonFetch: "One or more published files could not be fetched.",
      reasonMismatch: "At least one file's SHA-256 differs from the manifest; no partial pass is granted.",
      reasonActiveCase: "The displayed case could not be matched to the checked files. Reload the page and check again.",
      reasonExpiry: "The expiry scenarios or their receipt could not be verified. Reload the page and check again.",
      reasonExpiryLoading: "The expiry scenarios are still loading. Wait a moment and check again.",
      fileMatch: "Match · {short}",
      fileMismatch: "Mismatch · got {short}",
      fileMissing: "Unavailable ({reason})",
      reconcileOk: "Strict paired plan vs FEFO · {kept} orders in both, {added} only in the paired plan, {removed} only in FEFO.",
      reconcileInconclusive: "Orders not verified",
      reconcileFilesMatch: "All {count} files match the manifest. To retry the Strict comparison, select “{button}”.",
      exceptionsLabel: "PART001 · Unconfirmed expiry · {expiry}",
      gapSummary: "What is missing for the three orders?",
      gapBody: "Simulated PART001 covers 131 orders. The three excluded orders lack {total} PART004 units.",
      gapUnits: "{count} units",
      gapNext: "Firm deadline? Keep FEFO and replan.",
      gapNote: "Simulation · Fixed allocations",
      traceTitle: "Why two outcomes on {day}?",
      traceRestored: "{code} · Restored. {qty} units of {sku} from the simulated shipment. {days} days left (> {minDays}). Receipt",
      traceExcluded: "{code} · Still out. Short by {units} units of {missing} in the separate calculation.",
    }),
    "pt-BR": Object.freeze({
      btnIdle: "Verificar evidência publicada",
      fileProof: "{count}/{count} arquivos conferidos",
      decision: "Pareado · Regra estrita · {plan} pedidos vs. {base} no FEFO",
      kept: "Mantidos",
      added: "Novos",
      removed: "De fora",
      pendingOrders: "Pedidos de fora",
      gapTotal: "Faltam {total} unidades",
      conditions: "Confira PART001 na chegada. No envio, PART004 precisa ter mais de 21 dias de validade.",
      detailGuide: "Falta pré-calculada, sem recálculo nesta tela.",
      btnBusy: "Verificando {count} arquivos…",
      pairedCheckExceptions: "Ver 3 promessas FEFO de fora",
      pairedReturn: "Voltar ao plano pareado",
      pendingTitle: "Verificando SHA-256 dos {count} arquivos publicados…",
      verifiedTitle: "Integridade conferida: {count} de {count} arquivos publicados batem com o manifesto desta versão.",
      mismatchTitle: "Verificação falhou (inconclusiva): divergência de SHA-256.",
      inconclusiveTitle: "Verificação inconclusiva: não foi possível confirmar todos os {count} arquivos.",
      scopeNote: "Confere os hashes dos arquivos e compara IDs de pedidos localmente. Sem assinatura, execução no SCO, confirmação física ou recálculo da alocação. Nenhum pedido é alterado.",
      detailsSummary: "Arquivos e limites da conferência",
      reasonTimeout: "Tempo esgotado ao aguardar um arquivo publicado.",
      reasonCrypto: "Web Crypto SHA-256 indisponível neste contexto do navegador.",
      reasonManifest: "O manifesto verify-manifest.json está ausente, ilegível ou inválido.",
      reasonFetch: "Um ou mais arquivos publicados não puderam ser lidos.",
      reasonMismatch: "Pelo menos um arquivo diverge do manifesto; nenhum sucesso parcial é concedido.",
      reasonActiveCase: "Não foi possível vincular o caso na tela aos arquivos conferidos. Recarregue a página e confira de novo.",
      reasonExpiry: "Não foi possível conferir os cenários de validade ou o recibo. Recarregue a página e confira de novo.",
      reasonExpiryLoading: "Os cenários de validade ainda estão carregando. Aguarde um instante e confira de novo.",
      fileMatch: "Confere · {short}",
      fileMismatch: "Diverge · obtido {short}",
      fileMissing: "Indisponível ({reason})",
      reconcileOk: "Pareado e FEFO na regra estrita · {kept} pedidos em comum, {added} só no pareado, {removed} só no FEFO.",
      reconcileInconclusive: "Pedidos não conferidos",
      reconcileFilesMatch: "Os {count} arquivos conferem com o manifesto. Para repetir a comparação estrita, use “{button}”.",
      exceptionsLabel: "PART001 · Validade a confirmar · {expiry}",
      gapSummary: "O que falta para os três pedidos?",
      gapBody: "Com PART001, a simulação cobre 131 pedidos. Para os três de fora, faltam {total} unidades de PART004.",
      gapUnits: "{count} un.",
      gapNext: "Prazo fixo? Mantenha o FEFO e refaça o plano.",
      gapNote: "Simulação · Alocações fixas",
      traceTitle: "O que mudou em {day}?",
      traceRestored: "{code} · Recuperado. {qty} un. de {sku} da remessa simulada. Restam {days} dias (> {minDays}). Recibo",
      traceExcluded: "{code} · Fora. Faltam {units} un. de {missing} (cálculo separado).",
    }),
    es: Object.freeze({
      btnIdle: "Verificar evidencia publicada",
      fileProof: "{count}/{count} archivos verificados",
      decision: "Plan pareado · Regla estricta · {plan} pedidos frente a {base} con FEFO",
      kept: "Mantenidos",
      added: "Nuevos",
      removed: "Fuera",
      pendingOrders: "Pedidos fuera del plan",
      gapTotal: "Faltan {total} unidades",
      conditions: "Revise PART001 al recibirlo. PART004 debe tener más de 21 días de vida útil al enviar.",
      detailGuide: "Déficit precalculado, sin recálculo en esta pantalla.",
      btnBusy: "Verificando {count} archivos…",
      pairedCheckExceptions: "Ver 3 promesas FEFO fuera del plan",
      pairedReturn: "Volver al plan pareado",
      pendingTitle: "Verificando SHA-256 de los {count} archivos publicados…",
      verifiedTitle: "Integridad verificada: {count} de {count} archivos publicados coinciden con el manifiesto de esta versión.",
      mismatchTitle: "Verificación fallida (no concluyente): divergencia de SHA-256.",
      inconclusiveTitle: "Verificación no concluyente: no se pudieron confirmar los {count} archivos.",
      scopeNote: "Comprueba los hashes y compara los ID de pedidos localmente. Sin firma, ejecución en SCO, confirmación física ni recálculo de asignaciones. Ningún pedido cambia.",
      detailsSummary: "Archivos y límites de verificación",
      reasonTimeout: "Tiempo agotado al esperar un archivo publicado.",
      reasonCrypto: "Web Crypto SHA-256 no está disponible en este contexto del navegador.",
      reasonManifest: "El manifiesto verify-manifest.json falta, no se puede leer o no es válido.",
      reasonFetch: "No se pudieron obtener uno o más archivos publicados.",
      reasonMismatch: "Al menos un archivo difiere del manifiesto; nunca se otorga éxito parcial.",
      reasonActiveCase: "No se pudo vincular el caso en pantalla con los archivos verificados. Recarga la página y vuelve a verificar.",
      reasonExpiry: "No se pudieron verificar los escenarios de caducidad o el recibo. Recarga la página y vuelve a verificar.",
      reasonExpiryLoading: "Los escenarios de caducidad aún se están cargando. Espera un momento y vuelve a verificar.",
      fileMatch: "Coincide · {short}",
      fileMismatch: "Difiere · obtenido {short}",
      fileMissing: "No disponible ({reason})",
      reconcileOk: "Plan emparejado y FEFO con regla estricta · {kept} pedidos en común, {added} solo en el emparejado, {removed} solo en FEFO.",
      reconcileInconclusive: "Pedidos sin verificar",
      reconcileFilesMatch: "Los {count} archivos coinciden con el manifiesto. Para repetir la comparación estricta, seleccione «{button}».",
      exceptionsLabel: "PART001 · Caducidad sin confirmar · {expiry}",
      gapSummary: "¿Qué falta para los tres pedidos?",
      gapBody: "Con PART001, la simulación cubre 131 pedidos. A los tres excluidos les faltan {total} unidades de PART004.",
      gapUnits: "{count} uds.",
      gapNext: "¿Fecha fija? Mantenga FEFO y vuelva a planificar.",
      gapNote: "Simulación · Asignaciones fijas",
      traceTitle: "¿Qué cambió el {day}?",
      traceRestored: "{code} · Recuperado. {qty} uds. de {sku} del envío simulado. Quedan {days} días (> {minDays}). Recibo",
      traceExcluded: "{code} · Fuera. Faltan {units} uds. de {missing} (cálculo aparte).",
    }),
    "zh-Hans": Object.freeze({
      btnIdle: "核验已发布证据",
      fileProof: "已核验 {count}/{count} 个文件",
      decision: "配对方案 · 严格规则 · {plan} 单，FEFO 为 {base} 单",
      kept: "保留",
      added: "新增",
      removed: "未覆盖",
      pendingOrders: "未覆盖的订单",
      gapTotal: "缺少 {total} 件",
      conditions: "收货时请核对 PART001。发货时，PART004 的剩余保质期须超过 21 天。",
      detailGuide: "此处展示预先计算的缺口，不重新计算。",
      btnBusy: "正在核验 {count} 个文件…",
      pairedCheckExceptions: "核对未覆盖的 3 项 FEFO 承诺",
      pairedReturn: "返回配对方案",
      pendingTitle: "正在核验全部 {count} 个已发布文件的 SHA-256…",
      verifiedTitle: "完整性已核验：全部 {count} 个已发布文件均与本版本清单一致。",
      mismatchTitle: "核验未通过（结果不确定）：文件 SHA-256 不一致。",
      inconclusiveTitle: "核验结果不确定：无法确认全部 {count} 个文件。",
      scopeNote: "在本地校验文件哈希并比对订单编号。无数字签名，不运行 SCO、不确认实物或重算分配，不会更改订单。",
      detailsSummary: "文件与核验范围",
      reasonTimeout: "等待已发布文件响应超时。",
      reasonCrypto: "当前浏览器环境不可用 Web Crypto SHA-256。",
      reasonManifest: "清单 verify-manifest.json 缺失、无法读取或格式无效。",
      reasonFetch: "一个或多个已发布文件无法读取。",
      reasonMismatch: "至少一个文件的 SHA-256 与清单不符；不给予部分通过。",
      reasonActiveCase: "无法将屏幕上的案例与已校验的文件对应。请重新加载页面后再次校验。",
      reasonExpiry: "无法核对效期情景或其凭证。请重新加载页面后再次校验。",
      reasonExpiryLoading: "效期情景仍在加载。请稍候再校验。",
      fileMatch: "一致 · {short}",
      fileMismatch: "不符 · 实际 {short}",
      fileMissing: "不可用（{reason}）",
      reconcileOk: "严格规则 · 两个方案共同满足 {kept} 个订单，仅配对方案满足 {added} 个，仅 FEFO 满足 {removed} 个。",
      reconcileInconclusive: "订单未核实",
      reconcileFilesMatch: "{count} 个文件均与清单一致。点击“{button}”可按严格规则重新核对订单。",
      exceptionsLabel: "PART001 · 假设到期日 · {expiry} · 待确认",
      gapSummary: "这三个订单还缺什么？",
      gapBody: "模拟补入 PART001 后覆盖 131 个订单。三个未满足的订单仍缺 {total} 件 PART004。",
      gapUnits: "{count} 件",
      gapNext: "交期固定？请保留 FEFO 并重新排程。",
      gapNote: "模拟 · 固定分配",
      traceTitle: "{day}为何有两种结果？",
      traceRestored: "{code} · 配对方案恢复了该订单。模拟到货分配了 {qty} 件 {sku}，剩余保质期为 {days} 天（> {minDays}）。回执",
      traceExcluded: "{code} · 仍未纳入。单独预先计算的结果显示还缺 {units} 件 {missing}。",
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

  function bytesToHex(buffer) {
    const bytes = new Uint8Array(buffer);
    let out = "";
    for (let i = 0; i < bytes.length; i += 1) {
      out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
  }

  function parseManifest(data) {
    if (!data || typeof data !== "object" || data.schema !== EXPECTED_SCHEMA ||
        Object.keys(data).length !== 2) return null;
    if (!data.files || typeof data.files !== "object" ||
        Object.keys(data.files).length !== FIXED_PATHS.length) return null;
    const expected = Object.create(null);
    for (const rel of FIXED_PATHS) {
      const val = data.files[rel];
      if (!Object.prototype.hasOwnProperty.call(data.files, rel) || typeof val !== "string" || !HEX64_RE.test(val)) return null;
      expected[rel] = val;
    }
    return expected;
  }

  // Recount orders by ID in the two strict receipts, independently of the displayed totals.
  function reconcileStrictCheck(strict, paired) {
    var fail = function (reason) { return { ok: false, reason: reason, result: null }; };
    var isObj = function (x) { return x !== null && typeof x === "object" && !Array.isArray(x); };
    var count = function (n) { return typeof n === "number" && Number.isInteger(n) && n >= 0; };
    var canon = function (x) {
      if (Array.isArray(x)) return "[" + x.map(canon).join(",") + "]";
      if (x !== null && typeof x === "object") {
        return "{" + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ":" + canon(x[k]); }).join(",") + "}";
      }
      return JSON.stringify(x);
    };
    var same = function (a, b) { return a !== undefined && b !== undefined && canon(a) === canon(b); };
    var ids = function (list, label) {
      if (!Array.isArray(list)) throw label + " is not a list";
      var s = new Set();
      for (var i = 0; i < list.length; i++) {
        var v = list[i];
        if (typeof v !== "string" || !v) throw label + " has an invalid id";
        if (s.has(v)) throw label + " repeats " + v;
        s.add(v);
      }
      return s;
    };
    var objIds = function (list, label) {
      if (!Array.isArray(list)) throw label + " is not a list";
      return ids(list.map(function (x) { return isObj(x) ? x.id : null; }), label);
    };
    var minus = function (a, b) { var o = new Set(); a.forEach(function (v) { if (!b.has(v)) o.add(v); }); return o; };
    var inter = function (a, b) { var o = new Set(); a.forEach(function (v) { if (b.has(v)) o.add(v); }); return o; };
    var union = function (a, b) { var o = new Set(a); b.forEach(function (v) { o.add(v); }); return o; };
    var subset = function (a, b) { var ok = true; a.forEach(function (v) { if (!b.has(v)) ok = false; }); return ok; };
    var eqSet = function (a, b) { return a.size === b.size && subset(a, b); };

    try {
      if (!isObj(strict) || !isObj(paired)) return fail("receipts missing");
      var sim = strict.simulation;
      var alt = paired.alternative;
      if (!isObj(sim) || !isObj(alt)) return fail("simulation or alternative missing");
      if (strict.kind !== "rushproof_public_judge_receipt" || paired.kind !== "rushproof_paired_promise_receipt_v1") return fail("receipt kind");

      // Scenario link: same case, snapshot, source and simulation in both receipts.
      var caseId = strict.case_id;
      if (typeof caseId !== "string" || !caseId) return fail("case id missing");
      if (sim.order_id !== caseId || paired.case_id !== caseId) return fail("case id differs");
      if (!strict.snapshot_sha256 || sim.snapshot_sha256 !== strict.snapshot_sha256 || paired.snapshot_sha256 !== strict.snapshot_sha256) return fail("snapshot differs");
      if (!strict.source_commit || paired.source_commit !== strict.source_commit) return fail("source commit differs");
      if (!strict.simulation_sha256 || sim.simulation_sha256 !== strict.simulation_sha256) return fail("simulation digest differs");
      if (sim.mode !== "simulation" || !Array.isArray(sim.violations) || sim.violations.length) return fail("not a simulation");

      // Strict policy in both.
      var pol = strict.policy;
      if (!isObj(pol) || pol.id !== "strict" || pol.accept_day_21 !== false || pol.minimum_days !== 21 || !same(pol, paired.policy)) return fail("policy is not the same strict rule");

      // Hypothetical receipt, the same in both, never presented as physically confirmed.
      var rec = strict.receipt;
      if (!isObj(rec) || typeof rec.id !== "string" || rec.id.indexOf("hypothetical:" + caseId + ":") !== 0) return fail("receipt is not the hypothetical one for this case");
      if (!count(rec.quantity) || rec.quantity === 0) return fail("receipt quantity");
      if (!isObj(sim.proposal) || !same(sim.proposal.lot, rec) || !same(paired.receipt, rec)) return fail("receipt differs");
      if (paired.physical_expiry_confirmed !== false) return fail("hypothetical receipt claimed as physical");

      // Original promise set: protected plus recovered, disjoint, target recovered, nobody displaced.
      var protectedIds = ids(sim.protected_order_ids, "protected");
      if (!same(strict.protected_order_ids, sim.protected_order_ids)) return fail("protected list differs");
      var recovered = ids(sim.recovered_order_ids, "recovered");
      if (inter(protectedIds, recovered).size) return fail("an order is both protected and recovered");
      if (!recovered.has(caseId)) return fail("target not recovered");
      var displaced = union(ids(sim.displaced_order_ids, "displaced"), ids(sim.would_displace_order_ids, "would displace"));
      if (inter(displaced, protectedIds).size) return fail("a protected order is displaced");
      var original = union(protectedIds, recovered);

      // FEFO set from the same input.
      var candOnly = ids(sim.covered_by_candidate_only, "candidate only");
      var fefoOnly = ids(sim.covered_by_same_input_fefo_only, "fefo only");
      if (!subset(candOnly, original)) return fail("candidate-only order outside the original set");
      if (inter(fefoOnly, original).size) return fail("fefo-only order inside the original set");
      if (!eqSet(objIds(strict.rushproof_only, "rushproof_only"), candOnly)) return fail("rushproof_only differs from the simulation");
      var fefoOnlyList = strict.fefo_only;
      if (!eqSet(objIds(fefoOnlyList, "fefo_only"), fefoOnly)) return fail("fefo_only differs from the simulation");
      var fefo = union(minus(original, candOnly), fefoOnly);

      // Paired set from the allocations.
      if (!Array.isArray(alt.allocations) || !alt.allocations.length) return fail("allocations missing");
      var pair = new Set();
      for (var i = 0; i < alt.allocations.length; i++) {
        var a = alt.allocations[i];
        if (!isObj(a) || typeof a.order_id !== "string" || !a.order_id || typeof a.lot_id !== "string" || !a.lot_id
            || !count(a.quantity) || a.quantity === 0) return fail("allocation " + i + " invalid");
        pair.add(a.order_id);
      }
      if (!subset(protectedIds, pair)) return fail("a protected promise is missing from the paired plan");
      if (alt.target_complete !== pair.has(caseId)) return fail("target_complete disagrees with the allocations");

      // Swaps between published and paired plans.
      var restored = objIds(alt.restored_fefo, "restored_fefo");
      var replaced = objIds(alt.replaced_from_published, "replaced_from_published");
      if (!subset(restored, minus(inter(fefo, pair), original))) return fail("restored order is not a FEFO order outside the published plan");
      if (!subset(replaced, minus(original, pair))) return fail("replaced order is not a published order outside the paired plan");
      if (!eqSet(pair, union(minus(original, replaced), restored))) return fail("paired plan is not the published plan with the declared swaps");

      // Stated totals against the sets.
      var kept = inter(pair, fefo).size;
      var added = minus(pair, fefo).size;
      var removed = minus(fefo, pair).size;
      var t = strict.totals;
      var pub = paired.published_plan;
      var checks = [
        [isObj(t) && t.rushproof === original.size, "totals.rushproof"],
        [isObj(t) && t.fefo === fefo.size, "totals.fefo"],
        [isObj(t) && t.earlier_fefo_only === fefoOnly.size, "totals.earlier_fefo_only"],
        [isObj(sim.after) && sim.after.complete_orders === original.size, "after.complete_orders"],
        [isObj(sim.same_input_fefo) && sim.same_input_fefo.complete_orders === fefo.size, "same_input_fefo.complete_orders"],
        [sim.coverage_change_vs_same_input_fefo === original.size - fefo.size, "coverage_change_vs_same_input_fefo"],
        [paired.protected_count === protectedIds.size, "protected_count"],
        [paired.fefo_orders === fefo.size, "fefo_orders"],
        [isObj(pub) && pub.orders === original.size, "published_plan.orders"],
        [isObj(pub) && pub.kept_fefo === inter(original, fefo).size, "published_plan.kept_fefo"],
        [alt.orders === pair.size, "alternative.orders"],
        [alt.kept_fefo === kept, "alternative.kept_fefo"],
      ];
      for (var c = 0; c < checks.length; c++) if (!checks[c][0]) return fail(checks[c][1] + " disagrees with the order sets");

      // FEFO orders lost by the paired plan, by ship date when the dates are published.
      var lost = alt.lost_fefo_by_date;
      if (!isObj(lost)) return fail("lost_fefo_by_date missing");
      var lostSum = 0;
      for (var d in lost) { if (!count(lost[d])) return fail("lost_fefo_by_date invalid"); lostSum += lost[d]; }
      if (lostSum !== removed) return fail("lost_fefo_by_date disagrees with removed orders");
      var shipBy = {};
      fefoOnlyList.forEach(function (x) { shipBy[x.id] = x.ship_by; });
      var byDate = {};
      var dated = true;
      minus(fefo, pair).forEach(function (id) { if (!shipBy[id]) dated = false; else byDate[shipBy[id]] = (byDate[shipBy[id]] || 0) + 1; });
      if (dated) {
        var keys = Object.keys(lost).filter(function (k) { return lost[k] > 0; }).sort();
        if (!same(keys, Object.keys(byDate).sort()) || keys.some(function (k) { return lost[k] !== byDate[k]; })) return fail("lost_fefo_by_date dates disagree");
      }

      // FEFO promises the paired plan does not keep, named only when both receipts prove them:
      // dated in fefo_only, full lowercase UUIDs, canonical days and an 8-character code that is
      // unique among every order of the published, FEFO and paired plans. Otherwise counts only.
      var exceptions = null;
      var isDay = function (v) {
        if (typeof v !== "string" || !ISO_DAY_RE.test(v)) return false;
        var dt = new Date(v + "T00:00:00Z");
        return !isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === v;
      };
      var lostIds = minus(fefo, pair);
      if (dated && lostIds.size > 0 && lostIds.size === removed && lostIds.size <= MAX_EXCEPTIONS && isDay(rec.expires_on)) {
        var universe = union(union(original, fefo), pair);
        var list = [];
        var valid = true;
        lostIds.forEach(function (id) {
          var code = typeof id === "string" ? id.slice(0, 8) : "";
          if (!UUID_RE.test(id) || !isDay(shipBy[id])) { valid = false; return; }
          universe.forEach(function (other) { if (other !== id && String(other).slice(0, 8) === code) valid = false; });
          list.push({ id: id, code: code, ship_by: shipBy[id] });
        });
        if (valid) {
          list.sort(function (a, b) { return a.ship_by < b.ship_by ? -1 : a.ship_by > b.ship_by ? 1 : (a.id < b.id ? -1 : 1); });
          exceptions = { expiry: rec.expires_on, items: list };
        }
      }

      return { ok: true, reason: "", result: { kept: kept, added: added, removed: removed }, exceptions: exceptions };
    } catch (err) {
      return fail(typeof err === "string" ? err : "malformed receipt");
    }
  }

  function reconcileStrict(strict, paired) {
    return reconcileStrictCheck(strict, paired).result;
  }

  function isValidReconcile(res) {
    return Boolean(
      res &&
      typeof res === "object" &&
      Number.isInteger(res.kept) && res.kept >= 0 &&
      Number.isInteger(res.added) && res.added >= 0 &&
      Number.isInteger(res.removed) && res.removed >= 0
    );
  }

  // True only when both verified receipts carry exactly the case, snapshot, hypothesis, plan size and the
  // three dated FEFO promises the pre-computed analysis was made for.
  function gapBound(strict, paired, exceptions) {
    try {
      const sameReceipt = (r) => r && r.sku === GAP.receipt.sku && r.quantity === GAP.receipt.quantity
        && r.available_on === GAP.receipt.available_on && r.expires_on === GAP.receipt.expires_on;
      const items = exceptions && Array.isArray(exceptions.items) ? exceptions.items : [];
      return GAP.missingSku === "PART004" && strict.case_id === GAP.caseId && paired.case_id === GAP.caseId
        && strict.snapshot_sha256 === GAP.snapshot && paired.snapshot_sha256 === GAP.snapshot
        && sameReceipt(strict.receipt) && sameReceipt(paired.receipt) && paired.physical_expiry_confirmed === false
        && paired.alternative && paired.alternative.orders === GAP.planOrders
        && exceptions.expiry === GAP.receipt.expires_on && items.length === GAP.items.length
        && GAP.items.every((g, i) => items[i] && items[i].id === g.id && items[i].ship_by === g.ship_by);
    } catch {
      return false;
    }
  }

  function extractSameDayTrace(paired) {
    try {
      const targetDay = "2026-12-18";
      const restoredId = "fc94b526-da28-40a7-94d3-beedbe5f10e9";
      const alt = paired && paired.alternative;
      const rec = paired && paired.receipt;
      const pol = paired && paired.policy;
      if (!alt || !rec || !pol || !Array.isArray(alt.restored_fefo) || !Array.isArray(alt.allocations)) return null;
      const restoredEntry = alt.restored_fefo.find((r) => r && r.id === restoredId && r.ship_by === targetDay);
      if (!restoredEntry || rec.id !== `hypothetical:${GAP.caseId}:full_quantity`) return null;
      const matchingAllocs = alt.allocations.filter((a) => a && a.order_id === restoredId && a.lot_id === rec.id);
      if (matchingAllocs.length !== 1) return null;
      const qty = matchingAllocs[0].quantity;
      if (!Number.isSafeInteger(qty) || qty <= 0 || qty > rec.quantity) return null;
      const expMs = Date.parse(`${rec.expires_on}T00:00:00Z`);
      const shipMs = Date.parse(`${targetDay}T00:00:00Z`);
      if (!Number.isFinite(expMs) || !Number.isFinite(shipMs)) return null;
      const daysLeft = Math.round((expMs - shipMs) / 86400000);
      const minDays = pol.minimum_days;
      if (!Number.isInteger(minDays) || daysLeft <= minDays) return null;
      // gapBound already matched every excluded order and date to the pinned receipts.
      // The residual SKU and units are from the separate offline calculation.
      const excluded = GAP.items.filter((g) => g.ship_by === targetDay);
      if (excluded.length !== 1) return null;
      const [excludedGap] = excluded;
      if (!excludedGap || !Number.isInteger(excludedGap.units) || excludedGap.units <= 0) return null;
      return {
        day: targetDay,
        restoredCode: restoredId.slice(0, 8),
        qty,
        allocationIndex: alt.allocations.indexOf(matchingAllocs[0]),
        sku: rec.sku,
        daysLeft,
        minDays,
        excludedCode: excludedGap.id.slice(0, 8),
        excludedUnits: excludedGap.units,
      };
    } catch {
      return null;
    }
  }

  function decodeJsonBytes(buf) {
    if (!buf || typeof TextDecoder !== "function") return null;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  // Decorative paths keep the receipt usable under default-src 'self'.
  const iconPaths = {
    "ve-decision": "M4 6h16M4 12h16M4 18h16M9 3v6M15 9v6M8 15v6",
    "ve-exceptions-label": "M7 3v4m10-4v4M3 10h18M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM8 15h3",
    "ve-gap-summary": "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5",
    "ve-action": "M4 21V4c5-5 10 5 16 0v10c-6 5-11-5-16 0",
    "ve-trace-title": "M3 6h14l-3-3m3 3-3 3M21 18H7l3 3m-3-3 3-3",
    "ve-summary": "M6 2h8l5 5v15H6ZM14 2v6h5M9 12h7m-7 4h5",
    "paired-check-exceptions": "M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-2 6 6 6M7 10l2 2 4-4"
  };

  function addIcon(node, classes) {
    if (!classes || !node.prepend || !document.createElementNS) return;
    const key = classes.split(/\s+/).find(name => Object.prototype.hasOwnProperty.call(iconPaths, name));
    if (!key) return;
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg");
    icon.setAttribute("class", "ve-icon");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("focusable", "false");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", iconPaths[key]);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    icon.append(path);
    node.prepend(icon);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    addIcon(node, className);
    return node;
  }

  function init() {
    const btn = document.getElementById("verify-evidence-btn");
    const panel = document.getElementById("verify-evidence-panel");
    const shortcut = document.getElementById("paired-check-exceptions");
    const pairedPanel = document.getElementById("paired-plan");
    const returnBtn = document.getElementById("paired-return");
    if (!btn || !panel) return;

    let locale = readLocale();
    let running = false;
    let returnAvailable = false;
    let state = { kind: "idle", reasonKey: "", items: [], reconcile: null, exceptions: null };
    // Nodes of the FEFO exception list currently in the panel, so policy or scenario changes
    // can add or remove only them, without rebuilding the panel, moving focus or closing details.
    let recNode = null;
    let comparisonNodes = [];
    function syncComparison() {
      const hidden = !viewAllowsExceptions();
      for (const node of comparisonNodes) node.hidden = hidden;
    }
    let exNodes = null;
    // The closed "what is still missing" detail right after the exception list, when it applies.
    let gapNode = null;

    function t(key, vars) {
      const dict = COPY[locale] || COPY.en;
      const tpl = dict[key] || COPY.en[key] || key;
      const values = { count: FIXED_PATHS.length, ...vars };
      return tpl.replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match);
    }

    // Exceptions belong to the strict rule and the default shipment scenario only.
    function viewAllowsExceptions() {
      const strictTab = document.getElementById("tab-strict");
      if (strictTab) {
        if (strictTab.getAttribute("aria-selected") !== "true") return false;
      } else {
        const other = document.getElementById("tab-inclusive");
        if (other && other.getAttribute("aria-selected") === "true") return false;
      }
      const choice = document.getElementById("stress-choice");
      if (choice && choice.value !== "0") return false;
      return true;
    }

    // The shortage detail requires an explicit default scenario, even if the shortcut is available.
    function isStrictDefaultScenario() {
      const strictTab = document.getElementById("tab-strict");
      const choice = document.getElementById("stress-choice");
      return Boolean(strictTab && strictTab.getAttribute("aria-selected") === "true" && choice && choice.value === "0");
    }

    function canShowPairedShortcut() {
      if (!pairedPanel || pairedPanel.hidden) return false;
      if (document.getElementById("stress-choice")) return isStrictDefaultScenario();
      return document.getElementById("tab-strict")?.getAttribute("aria-selected") === "true" &&
        pairedPanel.getAttribute("data-plan-sha") === PAIRED_SHA &&
        pairedPanel.getAttribute("data-replay") === "unavailable:" + PAIRED_SHA &&
        document.getElementById("shipment-stress")?.hidden === true;
    }

    function syncShortcut() {
      if (!shortcut) return;
      shortcut.hidden = !canShowPairedShortcut();
      shortcut.textContent = t("pairedCheckExceptions");
      addIcon(shortcut, "paired-check-exceptions");
      if (running) shortcut.setAttribute("aria-disabled", "true");
      else shortcut.removeAttribute("aria-disabled");
      shortcut.setAttribute("aria-busy", running ? "true" : "false");
    }

    function canShowPairedReturn() {
      return Boolean(returnAvailable && shortcut && !shortcut.hidden &&
        shortcut.isConnected !== false && pairedPanel?.open && canShowPairedShortcut());
    }

    // The one return button normally follows Verify. Rescue it before clearing
    // the live panel, including language changes and closing the paired plan.
    function restoreReturn() {
      if (returnBtn && returnBtn.parentNode === panel) {
        const keepFocus = document.activeElement === returnBtn && canShowPairedReturn();
        returnBtn.removeAttribute("aria-live");
        btn.after(returnBtn);
        if (keepFocus) returnBtn.focus();
      }
    }

    function syncReturn() {
      if (!returnBtn) return;
      const visible = canShowPairedReturn();
      if (!visible) {
        returnAvailable = false;
        restoreReturn();
      }
      returnBtn.hidden = !visible;
      returnBtn.textContent = t("pairedReturn");
    }

    function formatDay(iso, withYear) {
      try {
        return new Intl.DateTimeFormat(locale, {
          day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC",
        }).format(new Date(iso + "T00:00:00Z"));
      } catch {
        return iso;
      }
    }

    function buildExceptions() {
      const ex = state.exceptions;
      if (state.kind !== "verified" || !state.reconcile || !ex || !viewAllowsExceptions()) return null;
      const label = el("p", "ve-exceptions-label", t("exceptionsLabel", { expiry: formatDay(ex.expiry, true) }));
      const ul = el("ul", "ve-exceptions");
      ul.setAttribute("aria-label", t("pendingOrders"));
      for (const item of ex.items) {
        const li = el("li", "ve-exception");
        const code = el("code", "", item.code);
        code.title = item.id;
        const time = el("time", "", formatDay(item.ship_by, false));
        time.setAttribute("datetime", item.ship_by);
        li.append(code, el("span", "", " · "), time);
        ul.append(li);
      }
      return [label, ul];
    }

    function buildGap() {
      if (!state.gap || !exNodes || !isStrictDefaultScenario()) return null;
      const total = GAP.items.reduce((sum, item) => sum + item.units, 0);
      const details = el("details", "ve-gap");
      // One short line per ship date, so each date reads with its own quantity.
      const days = el("ul", "ve-gap-days");
      for (const item of GAP.items) {
        const li = el("li", "");
        const time = el("time", "", formatDay(item.ship_by, false));
        time.setAttribute("datetime", item.ship_by);
        li.append(el("code", "", item.id.slice(0, 8)), time,
          el("strong", "", t("gapUnits", { count: item.units })));
        days.append(li);
      }
      const breakdown = el("div", "ve-breakdown");
      const summary = el("summary", "ve-gap-summary", t("gapSummary"));
      details.append(summary, breakdown);
      // Only an explicit opening may bring the advice into view. Keep the
      // disclosure and its keyboard focus visible, including at large zoom.
      summary.addEventListener("click", (event) => {
        if (details.open || !event.isTrusted) return;
        const origin = window.scrollY;
        window.requestAnimationFrame(() => {
          if (!details.open || !details.isConnected || window.scrollY !== origin ||
              (document.activeElement !== summary && document.activeElement !== document.body)) return;
          const height = window.visualViewport?.height ?? window.innerHeight;
          const top = summary.getBoundingClientRect().top;
          const bottom = breakdown.getBoundingClientRect().bottom;
          if (bottom <= height - 8 || top < 8) return;
          const dy = Math.min(top - 8, bottom - height + 8);
          window.scrollBy({ top: dy, behavior: "instant" });
        });
      });
      const next = el("div", "ve-next");
      next.append(
        el("p", "ve-action", t("gapNext")),
        el("p", "ve-conditions", t("conditions")),
        el("p", "ve-gap-note", t("gapNote")),
      );
      const short = el("div", "ve-short");
      const totalLabel = el("p", "ve-shortage", t("gapTotal", { total }) + " · " + GAP.missingSku);
      totalLabel.setAttribute("aria-hidden", "true");
      short.append(el("p", "ve-gap-text", t("gapBody", { total })), totalLabel, days);
      breakdown.append(short, next);
      if (state.trace) {
        const dayText = formatDay(state.trace.day, false);
        const trace = el("details", "ve-trace");
        const list = el("ul", "ve-trace-list");
        const restored = el("li", "", t("traceRestored", {
          code: state.trace.restoredCode,
          qty: state.trace.qty,
          sku: state.trace.sku,
          days: state.trace.daysLeft,
          minDays: state.trace.minDays,
        }));
        restored.append(el("code", "ve-trace-path", `alternative.allocations[${state.trace.allocationIndex}]`));
        list.append(restored, el("li", "", t("traceExcluded", {
          code: state.trace.excludedCode,
          units: state.trace.excludedUnits,
          missing: GAP.missingSku,
        })));
        trace.append(el("summary", "ve-trace-title", t("traceTitle", { day: dayText })), list, el("p", "ve-conditions", t("detailGuide")));
        details.append(trace);
      }
      return details;
    }

    // Add or remove only the exception nodes and the detail after them. Falls back to a full
    // render where the engine cannot insert after or remove a node.
    function syncExceptions() {
      if (state.kind !== "verified" || !recNode) return;
      syncComparison();
      const want = Boolean(state.reconcile && state.exceptions && viewAllowsExceptions());
      const have = Boolean(exNodes);
      if (want !== have) {
        if (want) {
          const next = buildExceptions();
          if (!next) return;
          if (typeof recNode.after !== "function") { render(); return; }
          recNode.after(next[0], next[1]);
          exNodes = next;
        } else {
          if (typeof exNodes[0].remove !== "function" || (gapNode && typeof gapNode.remove !== "function")) {
            render();
            return;
          }
          if (gapNode) gapNode.remove();
          gapNode = null;
          exNodes[0].remove();
          exNodes[1].remove();
          exNodes = null;
        }
      }
      const wantGap = Boolean(exNodes && state.gap && isStrictDefaultScenario());
      if (wantGap === Boolean(gapNode)) return;
      if (wantGap) {
        const node = buildGap();
        if (!node) return;
        if (typeof exNodes[1].after !== "function") { render(); return; }
        exNodes[1].after(node);
        gapNode = node;
      } else {
        if (typeof gapNode.remove !== "function") { render(); return; }
        gapNode.remove();
        gapNode = null;
      }
    }

    let syncQueued = false;
    function queueSync() {
      if (syncQueued) return;
      syncQueued = true;
      setTimeout(() => {
        syncQueued = false;
        syncShortcut();
        syncReturn();
        syncExceptions();
      }, 0);
    }

    function render() {
      restoreReturn();
      btn.textContent = running ? t("btnBusy") : t("btnIdle");
      // Native disabled drops keyboard focus. runCheck blocks duplicate activations.
      if (running) btn.setAttribute("aria-disabled", "true");
      else btn.removeAttribute("aria-disabled");
      btn.setAttribute("aria-busy", running ? "true" : "false");
      syncShortcut();
      syncReturn();

      // A language change keeps an open detail open. Every other rebuild starts it closed.
      const gapWasOpen = Boolean(gapNode && gapNode.open && state.kind === "verified");
      recNode = null;
      exNodes = null;
      gapNode = null;
      if (state.kind === "idle") {
        panel.hidden = true;
        if (typeof panel.removeAttribute === "function") panel.removeAttribute("data-order-check");
        comparisonNodes = [];
      panel.replaceChildren();
        return;
      }

      const orderCheckInconclusive = state.kind === "verified" && !state.reconcile;
      panel.hidden = false;
      panel.setAttribute("data-state", state.kind);
      if (orderCheckInconclusive) panel.setAttribute("data-order-check", "inconclusive");
      else if (typeof panel.removeAttribute === "function") panel.removeAttribute("data-order-check");
      panel.setAttribute(
        "role",
        state.kind === "mismatch" || state.kind === "inconclusive" ? "alert" : "status"
      );
      let wasOpen = null;
      if (Array.isArray(panel.children) || (panel.children && typeof panel.children.length === "number")) {
        for (let i = 0; i < panel.children.length; i += 1) {
          const child = panel.children[i];
          if (child && child.className === "ve-details" && state.items.length > 0) wasOpen = Boolean(child.open);
        }
      }
      comparisonNodes = [];
      panel.replaceChildren();

      const titleKey = state.kind === "pending"
        ? "pendingTitle"
        : (orderCheckInconclusive
          ? "reconcileInconclusive"
          : (state.kind === "verified" ? "verifiedTitle" : (state.kind === "mismatch" ? "mismatchTitle" : "inconclusiveTitle")));
      const head = el("div", "ve-head");
      const matched = state.kind === "verified" && Boolean(state.reconcile);
      if (matched) {
        const { kept, added, removed } = state.reconcile;
        head.append(el("strong", "ve-decision", t("decision", {
          plan: kept + added, base: kept + removed,
        })));
      }
      head.append(el("p", "ve-status", t(matched ? "fileProof" : titleKey)));
      panel.append(head);

      if (state.reasonKey) {
        panel.append(el("p", "ve-detail", t(state.reasonKey)));
      }
      if (state.kind === "verified") {
        const recEl = state.reconcile
          ? el("p", "ve-reconcile", t("reconcileOk", state.reconcile))
          : el("p", "ve-reconcile", t("reconcileFilesMatch", { button: t("btnIdle") }));
        recEl.setAttribute("data-reconcile", state.reconcile ? "ok" : "inconclusive");

        if (matched) {
          // The full localized sentence is announced once, without a second reading of the tiles.
          const stats = el("div", "ve-stats");
          stats.setAttribute("aria-hidden", "true");
          for (const key of ["kept", "added", "removed"]) {
            const metric = el("div", "ve-" + key);
            metric.append(el("strong", "", String(state.reconcile[key])), el("span", "", t(key)));
            stats.append(metric);
          }
          panel.append(stats);
          comparisonNodes = [head.children[0], stats, recEl];
          syncComparison();
        }
        panel.append(recEl);
        recNode = recEl;
        exNodes = buildExceptions();
        if (exNodes) panel.append(exNodes[0], exNodes[1]);
        gapNode = buildGap();
        if (gapNode) {
          if (gapWasOpen) gapNode.open = true;
          panel.append(gapNode);
        }
      }
      const scope = el("p", "ve-scope", t("scopeNote"));
      if (!matched) panel.append(scope);

      if (state.items.length > 0) {
        const details = el("details", "ve-details");
        if (wasOpen !== null) details.open = wasOpen;
        else if (state.kind === "mismatch" || state.kind === "inconclusive") details.open = true;
        details.append(el("summary", "ve-summary", t("detailsSummary")));
        if (matched) details.append(scope);
        const ul = el("ul", "ve-list");
        for (const item of state.items) {
          const li = el("li", "ve-item");
          li.setAttribute("data-ok", item.ok ? "true" : "false");
          li.append(el("span", "ve-file", item.path));
          const digestText = item.ok
            ? t("fileMatch", { short: item.computed.slice(0, 16) + "…" })
            : (item.computed
              ? t("fileMismatch", { short: item.computed.slice(0, 16) + "…" })
              : t("fileMissing", { reason: item.error || "error" }));
          const dSpan = el("span", "ve-digest", digestText);
          if (item.computed) dSpan.title = item.computed;
          li.append(dSpan);
          ul.append(li);
        }
        details.append(ul);
        panel.append(details);
      }
    }

    async function runCheck() {
      if (running) return;
      const displayed = globalThis.RushProofActiveCase;
      const expiryAtClick = globalThis.RushProofExpiryEvidence;
      running = true;
      state = { kind: "pending", reasonKey: "", items: [], reconcile: null };
      render();

      if (!globalThis.crypto || !globalThis.crypto.subtle || typeof globalThis.crypto.subtle.digest !== "function") {
        running = false;
        state = { kind: "inconclusive", reasonKey: "reasonCrypto", items: [], reconcile: null };
        render();
        return;
      }

      const controller = typeof AbortController === "function" ? new AbortController() : null;
      let timedOut = false;
      let endWait;
      const deadline = new Promise((resolve) => { endWait = resolve; });
      const timer = setTimeout(() => {
        timedOut = true;
        endWait();
        if (controller) controller.abort();
      }, TIMEOUT_MS);

      try {
        const fetchOpts = {
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          signal: controller?.signal,
        };

        const manifestResp = await fetch(MANIFEST_URL, fetchOpts);
        if (!manifestResp.ok) {
          state = { kind: "inconclusive", reasonKey: "reasonManifest", items: [], reconcile: null };
          return;
        }
        const manifestJson = await manifestResp.json().catch(() => null);
        const expectedMap = parseManifest(manifestJson);
        if (!expectedMap) {
          state = { kind: "inconclusive", reasonKey: "reasonManifest", items: [], reconcile: null };
          return;
        }

        // One request per fixed hardcoded path; never fetch URLs from the manifest.
        const verifiedBytes = Object.create(null);
        const items = await Promise.all(FIXED_PATHS.map(async (rel) => {
          try {
            const resp = await fetch(`./${rel}`, fetchOpts);
            if (!resp.ok) {
              return { path: rel, ok: false, computed: "", error: `HTTP ${resp.status}` };
            }
            const buf = await resp.arrayBuffer();
            const digestBuf = await globalThis.crypto.subtle.digest("SHA-256", buf);
            const computed = bytesToHex(digestBuf);
            const ok = computed === expectedMap[rel];
            if (ok && (rel === STRICT_PATH || rel === PAIRED_PATH)) {
              verifiedBytes[rel] = buf;
            }
            return { path: rel, ok, computed, error: "" };
          } catch (err) {
            return { path: rel, ok: false, computed: "", error: err && err.name === "AbortError" ? "timeout" : "fetch" };
          }
        }));

        if (timedOut) {
          state = { kind: "inconclusive", reasonKey: "reasonTimeout", items, reconcile: null };
        } else if (items.every((it) => it.ok) && items.length === FIXED_PATHS.length) {
          // A consistent second download alone cannot attest to the first render.
          const checkedCase = items.find((it) => it.path === "case.json");
          if (!displayed || displayed !== globalThis.RushProofActiveCase ||
              !checkedCase || displayed.sha256 !== checkedCase.computed) {
            state = { kind: "inconclusive", reasonKey: "reasonActiveCase", items: [], reconcile: null };
            return;
          }
          // Reuse the initial request if the user checked before the table loaded.
          // Its wait shares the original timeout and never fetches a seventh file.
          const pending = globalThis.RushProofExpiryPending;
          if (pending) await Promise.race([pending, deadline]);
          if (timedOut) {
            state = { kind: "inconclusive", reasonKey: "reasonExpiryLoading", items: [], reconcile: null };
            return;
          }
          const expiry = globalThis.RushProofExpiryEvidence;
          if (!expiry || (expiryAtClick && expiryAtClick !== expiry) ||
              displayed !== globalThis.RushProofActiveCase ||
              expiry.sha256 !== expectedMap["expiry.json"] ||
              expiry.receiptSHA !== expectedMap["receipts/expiry-evidence.json"]) {
            state = { kind: "inconclusive", reasonKey: "reasonExpiry", items: [], reconcile: null };
            return;
          }
          let reconcile = null;
          let exceptions = null;
          let gap = false;
          let trace = null;
          const strictItem = items.find((it) => it.path === STRICT_PATH);
          const pairedItem = items.find((it) => it.path === PAIRED_PATH);
          if (
            strictItem && strictItem.ok && strictItem.computed === STRICT_SHA &&
            pairedItem && pairedItem.ok && pairedItem.computed === PAIRED_SHA &&
            verifiedBytes[STRICT_PATH] && verifiedBytes[PAIRED_PATH]
          ) {
            const strictObj = decodeJsonBytes(verifiedBytes[STRICT_PATH]);
            const pairedObj = decodeJsonBytes(verifiedBytes[PAIRED_PATH]);
            if (strictObj && pairedObj) {
              try {
                const checked = reconcileStrictCheck(strictObj, pairedObj);
                const candidate = checked.result;
                if (isValidReconcile(candidate)) {
                  reconcile = {
                    kept: candidate.kept,
                    added: candidate.added,
                    removed: candidate.removed,
                  };
                  if (checked.exceptions && checked.exceptions.items.length === candidate.removed) {
                    exceptions = checked.exceptions;
                    gap = gapBound(strictObj, pairedObj, exceptions);
                    if (gap) trace = extractSameDayTrace(pairedObj);
                  }
                }
              } catch {
                reconcile = null;
                exceptions = null;
                gap = false;
                trace = null;
              }
            }
          }
          state = { kind: "verified", reasonKey: "", items, reconcile, exceptions, gap, trace };
        } else if (items.some((it) => !it.ok && it.computed)) {
          state = { kind: "mismatch", reasonKey: "reasonMismatch", items, reconcile: null };
        } else {
          state = { kind: "inconclusive", reasonKey: "reasonFetch", items, reconcile: null };
        }
      } catch (err) {
        state = {
          kind: "inconclusive",
          reasonKey: timedOut || (err && err.name === "AbortError") ? "reasonTimeout" : "reasonManifest",
          items: [],
          reconcile: null,
        };
      } finally {
        clearTimeout(timer);
        // Results grow above the next link. Only follow keyboard focus that was
        // already visible, never reclaim focus or undo a deliberate scroll away.
        const link = document.getElementById("prov-jump");
        let follow = false;
        if (link && document.activeElement === link) {
          const rect = link.getBoundingClientRect();
          try {
            follow = link.matches(":focus-visible") && rect.top >= 0 && rect.bottom <= window.innerHeight;
          } catch {
            // Older engines can reject :focus-visible. Verification still finishes.
          }
        }
        running = false;
        render();
        if (follow && link.getBoundingClientRect().bottom > window.innerHeight) {
          link.scrollIntoView({ block: "nearest", behavior: "instant" });
        }
      }
    }

    btn.addEventListener("click", runCheck);
    if (shortcut) {
      shortcut.addEventListener("click", async () => {
        if (running || !canShowPairedShortcut()) return;
        restoreReturn();
        returnAvailable = true;
        syncReturn();
        if (typeof btn.focus === "function") btn.focus({ preventScroll: true });
        if (typeof btn.scrollIntoView === "function") btn.scrollIntoView({ block: "start", behavior: "instant" });

        // Follow only this explicit request. Never interrupt reading or navigation
        // while verification is pending, including a user who tabs away and back.
        // A screen reader's virtual cursor can move without DOM events. Don't
        // pull it back to a late result. Verification itself keeps its full timeout.
        const followUntil = window.performance?.now() + 3000;
        const origin = window.scrollY;
        const language = locale;
        let interrupted = false;
        const cancel = () => { interrupted = true; };
        const events = ["pointerdown", "keydown", "wheel", "touchstart", "blur", "hashchange"];
        try {
          if (state.kind === "verified" && state.reconcile && state.exceptions) {
            syncExceptions();
          } else {
            for (const type of events) {
              window.addEventListener?.(type, cancel, { capture: true, passive: true });
            }
            await runCheck();
          }
          if (interrupted || window.performance?.now() > followUntil ||
              document.activeElement !== btn || window.scrollY !== origin ||
              language !== locale || !canShowPairedReturn() || !returnBtn || returnBtn.hidden || !exNodes) return;

          // At large text sizes the requested list can start a full screen below
          // the verifier. Keep the expiry caveat with it. Shift+Tab returns to the plan link.
          const [label, list] = exNodes;
          const first = list.children[0];
          const height = window.visualViewport?.height ?? window.innerHeight;
          if (!first || !first.getBoundingClientRect || first.getBoundingClientRect().bottom <= height) return;
          label.setAttribute("tabindex", "-1");
          label.focus({ preventScroll: true });
          // Shift+Tab and touch reach the same control. Never displace the
          // last promise below the viewport just to make room for the button.
          if (recNode?.after && btn.after && list.getBoundingClientRect) {
            returnBtn.setAttribute("aria-live", "off");
            recNode.after(returnBtn);
            const span = list.getBoundingClientRect().bottom - returnBtn.getBoundingClientRect().top;
            if (span + 16 > height) restoreReturn();
          }
          const start = returnBtn.parentNode === panel ? returnBtn : label;
          start.scrollIntoView({ block: "start", behavior: "instant" });
        } finally {
          for (const type of events) window.removeEventListener?.(type, cancel, true);
        }
      });
    }
    if (returnBtn) {
      returnBtn.addEventListener("click", () => {
        const canReturn = canShowPairedReturn();
        returnAvailable = false;
        syncReturn();
        if (!canReturn) return;
        shortcut.focus({ preventScroll: true });
        // At large text sizes centering the control cuts the decision above it.
        const target = document.getElementById("paired-target");
        const needsRoom = target && shortcut.getBoundingClientRect().bottom -
          target.getBoundingClientRect().top > (window.innerHeight + shortcut.offsetHeight) / 2;
        shortcut.scrollIntoView({ block: needsRoom ? "end" : "center", behavior: "instant" });
      });
    }

    // Policy tabs, paired plan visibility and shipment scenario: listen only where they live.
    if (pairedPanel) {
      if (typeof pairedPanel.addEventListener === "function") {
        pairedPanel.addEventListener("toggle", () => {
          syncShortcut();
          syncReturn();
        });
      }
      if (typeof MutationObserver === "function") {
        const planObserver = new MutationObserver(queueSync);
        planObserver.observe(pairedPanel, { attributes: true, attributeFilter: ["hidden", "open", "data-plan-sha", "data-replay"] });
        // If the origin is removed, retire its return control as well.
        if (shortcut?.parentNode) planObserver.observe(shortcut.parentNode, { childList: true });
      }
    }
    // The optional scenario selector may arrive after the paired receipt.
    const stress = document.getElementById("shipment-stress");
    if (stress && typeof MutationObserver === "function") {
      new MutationObserver(queueSync).observe(stress, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    }
    const tablist = document.getElementById("policy-tablist");
    if (tablist && typeof tablist.addEventListener === "function") {
      tablist.addEventListener("click", queueSync);
      tablist.addEventListener("keydown", queueSync);
      if (typeof MutationObserver === "function") {
        new MutationObserver(queueSync).observe(tablist, {
          subtree: true, childList: true, attributes: true, attributeFilter: ["aria-selected"],
        });
      }
    }
    if (typeof document.addEventListener === "function") {
      document.addEventListener("change", (event) => {
        if (event && event.target && event.target.id === "stress-choice") queueSync();
      });
    }

    const sel = document.getElementById("lang-select");
    if (sel) {
      sel.addEventListener("change", () => {
        locale = readLocale();
        render();
      });
    }
    if (typeof MutationObserver === "function") {
      new MutationObserver(() => {
        const next = readLocale();
        if (next !== locale) {
          locale = next;
          render();
        }
      }).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    }

    render();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
  // Read the same pinned pair that is used by the audit view.
  const summary = document.getElementById('impact');
  // This optional view may be missing during a version transition.
  // The receipt verifier above must remain usable on its own.
  if (!summary) return;
  let request = 0;
  const WEEK = {
    'en':'Due by Dec 20: 71 of 77 with RushProof, 72 with FEFO.',
    'pt-BR':'Com prazo até 20 dez: 71 de 77 com RushProof, 72 com FEFO.',
    'es':'Con plazo hasta el 20 dic: 71 de 77 con RushProof, 72 con FEFO.',
    'zh-Hans':'截至 12月20日到期：RushProof 71/77，FEFO 72。',
  };
  const labels = {
    'pt-BR':['Comparação dos planos','pedidos a mais até 25 jan','promessas mantidas','entram','ficam de fora','Estas três promessas ficam de fora','Faltam','Se os prazos forem firmes, mantenha o FEFO e replaneje.','Estrita · Mais de 21 dias. {qty} un. de PART001 previstas. Validade de 13/01/2027 é hipótese.','Com as alocações fixas, faltam 9 unidades de PART004.','Baixar recibo do plano','Falha ao conferir os recibos.','Analisar os pedidos','Enviar até'],
    'es':['Comparación de planes','pedidos más hasta el 25 ene','promesas mantenidas','entran','quedan fuera','Estas tres promesas quedan fuera','Faltan','Si los plazos son firmes, conserve FEFO y vuelva a planificar.','Estricta · Más de 21 días. {qty} uds. de PART001 previstas. Caducidad hipotética del 13/01/2027.','Con las asignaciones fijas faltan 9 unidades de PART004.','Descargar comprobante','No se pudieron verificar los comprobantes.','Analizar pedidos','Enviar hasta'],
    'zh-Hans':['方案比较','个额外订单（截至 1月25日）','个承诺保留','个新增','个未覆盖','这三项承诺未覆盖','缺少','如果交期不可调整，请保留 FEFO 并重新规划。','严格规则要求剩余保质期超过 21 天。预计到货 {qty} 件 PART001，假设有效期至 2027 年 1 月 13 日。','分配固定时，PART004 还缺 9 件。','下载方案凭证','无法验证凭证。','分析订单','最迟发货'],
    'en':['Compare plans','more orders by Jan 25','promises kept','added','left out','Three promises left out','Short by','If deadlines are firm, keep FEFO and replan.','Strict · Over 21 days. {qty} PART001 units expected. Assumed expiry 13 Jan 2027.','With allocations fixed, PART004 is short by 9 units.','Download plan receipt','Could not verify receipts.','Inspect orders','Ship by']
  };
  const observed=new WeakSet();
  const once=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
    for(const e of entries)if(e.isIntersecting&&e.intersectionRatio>=.18){
      if(!matchMedia('(prefers-reduced-motion: reduce)').matches)e.target.classList.add('arrived');
      once.unobserve(e.target);
    }
  },{threshold:.18}):null;
  function watch(target){
    if(!observed.has(target)){observed.add(target);once?.observe(target)}
  }
  const list=document.getElementById('sco-results');
  const anchor=document.getElementById('saved-to-orders');
  const panel=document.getElementById('paired-plan');
  const download=document.getElementById('paired-download');
  async function readReceipt(url,hex){
    const r=await fetch(url,{cache:'no-store'});
    if(!r.ok)throw Error('receipt absent');
    return decodeReceipt(r,hex);
  }
  async function decodeReceipt(source,hex){
    const raw=await source.arrayBuffer();
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),b=>b.toString(16).padStart(2,'0')).join('');
    if(digest!==hex)throw Error('receipt mismatch');
    return JSON.parse(new TextDecoder().decode(raw));
  }
  // Only the automatic summary shares the verified download. The manual
  // verifier still reads the published files independently on request.
  let summaryRead;
  function readSummary(url) {
    const source = download.receiptSource;
    if (!source || source.url !== url || !url.startsWith("blob:")) throw Error("receipt not bound");
    if (summaryRead?.url === url) return summaryRead.promise;
    const promise = Promise.all([
      readReceipt("./receipts/strict.json", "096f5a22e416740a5c865a6578e468a814ff56b5d1b770e8c25506f166c24fd8"),
      decodeReceipt(source.blob, "36e5f21192a9b6f3f89777fba04232ea284f73bae25289e7537c8bfea3f04e18"),
    ]);
    summaryRead = { url, promise };
    promise.catch(() => {
      if (summaryRead?.promise === promise) summaryRead = null;
    });
    return promise;
  }
  async function updateResult(){
    const epoch=++request;
    const lang=document.documentElement.lang;
    const t=labels[lang]||labels.en;
    summary.hidden=true;
    summary.replaceChildren();
    if(list.hidden)return;
    list.querySelectorAll('li').forEach(watch);
    if(panel.hidden||anchor.hidden)return;
    try{
      const url = download.href;
      const [s,p] = await readSummary(url);
      if (epoch !== request || download.href !== url) return;
      const res=reconcileStrictCheck(s,p);
      if(!res.ok||!gapBound(s,p,res.exceptions)||!download.href)throw Error('different scenario');
      const {kept,added,removed}=res.result;
      if(kept!==123||added!==8||removed!==3)throw Error('different reconciliation');
      const element=(parent,tag,text,cls='')=>{
        const node=document.createElement(tag);node.className=cls;node.textContent=text;parent.append(node);return node;
      };
      element(summary,'h3',t[0]);
      element(summary,'p',t[8].replace('{qty}', String(p.receipt.quantity)),'hypothesis');
      const row=element(summary,'div','','score-pair');
      for(const [label,value] of [['FEFO',p.fefo_orders],['RushProof',p.alternative.orders],[t[1],'+'+(added-removed)]]){
        const cell=element(row,'div','');element(cell,'strong',value);element(cell,'span',label);
      }
      element(summary,'p',kept+' '+t[2]+' · '+added+' '+t[3]+' · '+removed+' '+t[4],'reconciliation');
      // Due by Dec 20 (committed ship date, pinned snapshot): RushProof 71 of 77, FEFO 72. The three left out are due that week.
      element(summary,'p',(WEEK[lang]||WEEK.en),'reconciliation');
      element(summary,'h4',t[5]);
      const cards=element(summary,'div','','tickets');
      for(const g of GAP.items){
        const ticket=element(cards,'div','','ticket');
        const date=new Intl.DateTimeFormat(lang,{day:'numeric',month:'short',timeZone:'UTC'}).format(new Date(g.ship_by+'T00:00:00Z'));
        element(ticket,'b',t[13]+' '+date);
        const code=element(ticket,'code',g.id.slice(0,8));code.title=g.id;
        element(ticket,'span',t[6]+' '+g.units);
      }
      element(summary,'p',t[9]);
      element(summary,'p',t[7],'firm');
      const actions=element(summary,'div','','actions');
      const a=element(actions,'a',t[10],'btn btn-primary');
      a.href=download.href;a.download=download.download;
      const more=element(actions,'a',t[12]);more.href='#paired-plan';

      summary.hidden=false;
      watch(row);cards.querySelectorAll('.ticket').forEach(watch);
    }catch(e){
      if(epoch!==request)return;
      summary.textContent=t[11];summary.hidden=false;console.error(e);
    }
  }
  if (typeof MutationObserver !== "function" || !list || !download || !anchor || !panel) {
    // Keep the existing audited route usable without an automatic summary.
    anchor?.setAttribute('data-manual-review', 'true');
    return;
  }
  const resultObserver=new MutationObserver(updateResult);
  for(const el of [list,anchor,download,panel])resultObserver.observe(el,{attributes:true,attributeFilter:['hidden','href']});
  resultObserver.observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
  updateResult();

})();
