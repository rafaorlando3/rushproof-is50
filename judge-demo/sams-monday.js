/* RushProof · Sam's Monday. Design and interaction generated in v0 (chat v7BKB9qj8PL), adapted by Claude:
   data from receipts/sam-monday.json (built from a native SCO run by scripts/build_sam_monday.py),
   four languages following #lang-select, honest replay of the recorded SCO decision when no SCO is attached,
   live decision through /api/sam/shortage/decide when the local RushProof server is present. */
(function () {
  "use strict";

  var root = document.getElementById("rp-sam");
  var reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  var COPY = {
    en: {
      eyebrow: "Monday · {day} · {warehouse}", title: "Sam's Monday", doneTitle: "Monday sorted at {time}",
      progressCount: "{n} / {total}", progressLabel: "done", doneButton: "Done", doneAt: "Done at {time}", undo: "Undo",
      footer: "Simulation over the official CrunchCo snapshot. Nothing is shipped.",
      loading: "Loading Sam's Monday…", failed: "Sam's Monday did not load: {reason}",
      chips: { call: "SCO · Business KPI", pack: "SCO · Lot API", check: "SCO · Weather issue", decide: "SCO · Issue analysis" },
      pages: { call: "Suppliers", pack: "Lot check", check: "Humidity", decide: "Orders" }, open: "Open {page}", back: "Back to Sam's Monday",
      call: { verb: "Call", title: "Call {supplier}", line: "Ask for the label date on the {units} candy canes.",
              of: "of {total} deliveries on time", scope: "All suppliers {pct}%",
              control: "No slump in 14 days", controlSlump: "Slump on {day}", controlLabel: "Daily on-time share by committed day, with the normal range", backup: "Backup: {supplier} {pct}%" },
      pack: { verb: "Pack", title: "Switch gingerbread lot on {day}", line: "Lots with {rule} days or less never ship.",
              daysLeft: "days left", from: "Current lot", to: "Switch to" },
      check: { verb: "Check", title: "Read the indoor sensor", line: "Damp air outside for {minutes} min. Stock not moved.",
               gauge: "Humidity outside, 60 min at or above" },
      decide: { verb: "Decide", title: "Short stock: which orders first?", group: "Choose a plan",
                pack: "Pack", keep: "Keep", subPlan: "RushProof plan · +{gain} orders by {end}", subFefo: "FEFO · every earlier promise holds", week: "Due by {day}: {n} of {total}", of: "of {n} open orders",
                badge: "Recommended if dates can move", wait: "Would wait if you pack {n}",
                button: "Decide in SCO", pending: "Sending to SCO", closed: "Closed in SCO by {by} · Option {option}",
                replay: "Replay of a run recorded on a clean SCO install", live: "Saved in SCO just now", before: "Already decided in SCO before this visit",
                error: "SCO did not record it: {reason}", rIssue: "Issue", rNote: "Resolution note", rScen: "Action scenarios", rScenVal: "2, written by {process}",
                buttonReplay: "Show the recorded SCO run", modeLive: "Live SCO", modeReplay: "Replay · recorded on a clean SCO install",
                assume: "Assumes the {units} {sku} units arrive with label date {date}, not confirmed yet. A lot ships only with more than {rule} days left.",
                opening: "SCO is preparing the issue analysis", failed: "SCO is not ready: {reason}", mismatch: "SCO holds a different decision: {note}", retry: "Try again" },
      shelf: { label: "Gingerbread shelf, {n} lots by expiry. Lot {from} has {fromDays} days and stops shipping. Lot {to} has {toDays} days and ships next.",
               tip: "{id} · {units} units · {days}", days: "{n} d", expired: "expired", expiredShort: "exp.", cliff: "{n} d" },
      ai: { listen: "Listen", pause: "Pause", listenLabel: "Listen to Sam's Monday", heard: "spoken numbers checked by listening back", note: "AI note", ruleNote: "Note",
            checked: "{n} of {total} numbers checked against SCO",
            src: { option1: "orders, SCO scenario 1", option2: "orders, SCO scenario 2", week_plan: "due by the week end, RushProof", week_fefo: "due by the week end, FEFO", week_orders: "orders due this week", waiting: "earlier orders wait", gain: "more orders", truck_units: "units on the truck", open_orders: "open orders", rule_days: "days, shipping rule", lot_days: "days left on the lot", baskets: "baskets", supplier_on_time: "on time", supplier_delivered: "deliveries", supplier_pct: "% on time", all_on_time: "on time, all suppliers", all_delivered: "deliveries, all suppliers", all_pct: "% on time, all", backup_pct: "% on time, backup", humidity_pct: "% humidity", humidity_minutes: "minutes" },
            model: "Written by AI", rule: "Fixed text", stores: "Message for the stores", call: "Call script",
            copy: "Copy", copied: "Copied", copyFailed: "Copy failed. Select the text." }
    },
    "pt-BR": {
      eyebrow: "Segunda · {day} · {warehouse}", title: "A segunda do Sam", doneTitle: "Segunda resolvida às {time}",
      progressCount: "{n} / {total}", progressLabel: "feitas", doneButton: "Feito", doneAt: "Feito às {time}", undo: "Desfazer",
      footer: "Simulação sobre o snapshot oficial da CrunchCo. Nada é expedido.",
      loading: "Carregando a segunda do Sam…", failed: "A segunda do Sam não carregou: {reason}",
      chips: { call: "SCO · KPI de negócio", pack: "SCO · API de lote", check: "SCO · Issue de clima", decide: "SCO · Análise da issue" },
      pages: { call: "Fornecedores", pack: "Checagem de lote", check: "Umidade", decide: "Pedidos" }, open: "Abrir {page}", back: "Voltar para a segunda do Sam",
      call: { verb: "Ligar", title: "Ligar para {supplier}", line: "Pergunte a validade das {units} bengalas de doce.",
              of: "de {total} entregas no prazo", scope: "Todos os fornecedores {pct}%",
              control: "Sem queda em 14 dias", controlSlump: "Queda em {day}", controlLabel: "Entregas no prazo por dia prometido, com a faixa normal", backup: "Reserva: {supplier} {pct}%" },
      pack: { verb: "Separar", title: "Trocar o lote de gengibre em {day}", line: "Lotes com {rule} dias ou menos nunca saem.",
              daysLeft: "dias restantes", from: "Lote atual", to: "Trocar para" },
      check: { verb: "Conferir", title: "Ler o sensor interno", line: "Ar úmido lá fora por {minutes} min. Estoque não mexido.",
               gauge: "Umidade lá fora, 60 min nesse nível ou acima" },
      decide: { verb: "Decidir", title: "Estoque curto: quais pedidos primeiro?", group: "Escolha um plano",
                pack: "Separar", keep: "Manter", subPlan: "Plano RushProof · +{gain} pedidos até {end}", subFefo: "FEFO · toda promessa anterior se mantém", week: "Prazo até {day}: {n} de {total}", of: "de {n} pedidos abertos",
                badge: "Recomendado se as datas puderem mudar", wait: "Esperariam se você separar {n}",
                button: "Decidir no SCO", pending: "Enviando ao SCO", closed: "Fechada no SCO por {by} · Opção {option}",
                replay: "Reprodução de uma execução gravada numa instalação limpa do SCO", live: "Gravado no SCO agora", before: "Já decidido no SCO antes desta visita",
                error: "O SCO não gravou: {reason}", rIssue: "Issue", rNote: "Nota de resolução", rScen: "Cenários de ação", rScenVal: "2, gravados por {process}",
                buttonReplay: "Mostrar a execução gravada no SCO", modeLive: "SCO ao vivo", modeReplay: "Reprodução · gravada numa instalação limpa do SCO",
                assume: "Supõe que as {units} unidades de {sku} chegam com validade {date} na etiqueta, ainda não confirmada. Um lote só sai com mais de {rule} dias.",
                opening: "O SCO está preparando a análise da issue", failed: "O SCO não está pronto: {reason}", mismatch: "O SCO guarda outra decisão: {note}", retry: "Tentar de novo" },
      shelf: { label: "Prateleira de gengibre, {n} lotes por validade. O lote {from} tem {fromDays} dias e para de sair. O lote {to} tem {toDays} dias e sai em seguida.",
               tip: "{id} · {units} unidades · {days}", days: "{n} d", expired: "vencido", expiredShort: "venc.", cliff: "{n} d" },
      ai: { listen: "Ouvir", pause: "Pausar", listenLabel: "Ouvir a segunda do Sam", heard: "números falados conferidos ouvindo de volta", note: "Nota da IA", ruleNote: "Nota",
            checked: "{n} de {total} números conferidos no SCO",
            src: { option1: "pedidos, cenário 1 do SCO", option2: "pedidos, cenário 2 do SCO", week_plan: "no prazo da semana, RushProof", week_fefo: "no prazo da semana, FEFO", week_orders: "pedidos com prazo na semana", waiting: "pedidos anteriores esperam", gain: "pedidos a mais", truck_units: "unidades no caminhão", open_orders: "pedidos abertos", rule_days: "dias, regra de envio", lot_days: "dias restantes no lote", baskets: "cestas", supplier_on_time: "no prazo", supplier_delivered: "entregas", supplier_pct: "% no prazo", all_on_time: "no prazo, todos", all_delivered: "entregas, todos", all_pct: "% no prazo, todos", backup_pct: "% no prazo, reserva", humidity_pct: "% de umidade", humidity_minutes: "minutos" },
            model: "Escrito pela IA", rule: "Texto fixo", stores: "Mensagem para as lojas", call: "Roteiro da ligação",
            copy: "Copiar", copied: "Copiado", copyFailed: "Não copiou. Selecione o texto." }
    },
    es: {
      eyebrow: "Lunes · {day} · {warehouse}", title: "El lunes de Sam", doneTitle: "Lunes resuelto a las {time}",
      progressCount: "{n} / {total}", progressLabel: "hechas", doneButton: "Hecho", doneAt: "Hecho a las {time}", undo: "Deshacer",
      footer: "Simulación sobre el snapshot oficial de CrunchCo. No se envía nada.",
      loading: "Cargando el lunes de Sam…", failed: "El lunes de Sam no cargó: {reason}",
      chips: { call: "SCO · KPI de negocio", pack: "SCO · API de lotes", check: "SCO · Issue de clima", decide: "SCO · Análisis del issue" },
      pages: { call: "Proveedores", pack: "Revisión de lote", check: "Humedad", decide: "Pedidos" }, open: "Abrir {page}", back: "Volver al lunes de Sam",
      call: { verb: "Llamar", title: "Llamar a {supplier}", line: "Pregunte la fecha de vencimiento de los {units} bastones de caramelo.",
              of: "de {total} entregas a tiempo", scope: "Todos los proveedores {pct}%",
              control: "Sin caída en 14 días", controlSlump: "Caída el {day}", controlLabel: "Entregas a tiempo por día comprometido, con el rango normal", backup: "Respaldo: {supplier} {pct}%" },
      pack: { verb: "Preparar", title: "Cambiar el lote de jengibre el {day}", line: "Los lotes con {rule} días o menos nunca salen.",
              daysLeft: "días restantes", from: "Lote actual", to: "Cambiar a" },
      check: { verb: "Revisar", title: "Leer el sensor interior", line: "Aire húmedo afuera durante {minutes} min. Stock sin mover.",
               gauge: "Humedad exterior, 60 min en ese nivel o más" },
      decide: { verb: "Decidir", title: "Stock corto: ¿qué pedidos primero?", group: "Elija un plan",
                pack: "Preparar", keep: "Mantener", subPlan: "Plan RushProof · +{gain} pedidos hasta el {end}", subFefo: "FEFO · toda promesa anterior se mantiene", week: "Plazo hasta el {day}: {n} de {total}", of: "de {n} pedidos abiertos",
                badge: "Recomendado si las fechas pueden moverse", wait: "Esperarían si prepara {n}",
                button: "Decidir en SCO", pending: "Enviando a SCO", closed: "Cerrado en SCO por {by} · Opción {option}",
                replay: "Repetición de una ejecución grabada en una instalación limpia de SCO", live: "Guardado en SCO ahora", before: "Ya decidido en SCO antes de esta visita",
                error: "SCO no lo guardó: {reason}", rIssue: "Issue", rNote: "Nota de resolución", rScen: "Escenarios de acción", rScenVal: "2, escritos por {process}",
                buttonReplay: "Mostrar la ejecución grabada en SCO", modeLive: "SCO en vivo", modeReplay: "Repetición · grabada en una instalación limpia de SCO",
                assume: "Supone que las {units} unidades de {sku} llegan con fecha {date} en la etiqueta, aún sin confirmar. Un lote sale solo con más de {rule} días.",
                opening: "SCO está preparando el análisis del issue", failed: "SCO no está listo: {reason}", mismatch: "SCO guarda otra decisión: {note}", retry: "Reintentar" },
      shelf: { label: "Estante de jengibre, {n} lotes por vencimiento. El lote {from} tiene {fromDays} días y deja de salir. El lote {to} tiene {toDays} días y sale a continuación.",
               tip: "{id} · {units} unidades · {days}", days: "{n} d", expired: "vencido", expiredShort: "venc.", cliff: "{n} d" },
      ai: { listen: "Escuchar", pause: "Pausar", listenLabel: "Escuchar el lunes de Sam", heard: "números hablados verificados al escuchar de nuevo", note: "Nota de la IA", ruleNote: "Nota",
            checked: "{n} de {total} números verificados en SCO",
            src: { option1: "pedidos, escenario 1 de SCO", option2: "pedidos, escenario 2 de SCO", week_plan: "con plazo en la semana, RushProof", week_fefo: "con plazo en la semana, FEFO", week_orders: "pedidos con plazo en la semana", waiting: "pedidos anteriores esperan", gain: "pedidos más", truck_units: "unidades en el camión", open_orders: "pedidos abiertos", rule_days: "días, regla de envío", lot_days: "días restantes del lote", baskets: "cestas", supplier_on_time: "a tiempo", supplier_delivered: "entregas", supplier_pct: "% a tiempo", all_on_time: "a tiempo, todos", all_delivered: "entregas, todos", all_pct: "% a tiempo, todos", backup_pct: "% a tiempo, respaldo", humidity_pct: "% de humedad", humidity_minutes: "minutos" },
            model: "Escrito por la IA", rule: "Texto fijo", stores: "Mensaje para las tiendas", call: "Guion de la llamada",
            copy: "Copiar", copied: "Copiado", copyFailed: "No se copió. Seleccione el texto." }
    },
    "zh-Hans": {
      eyebrow: "周一 · {day} · {warehouse}", title: "Sam 的周一", doneTitle: "周一事项于 {time} 完成",
      progressCount: "{n} / {total}", progressLabel: "已完成", doneButton: "完成", doneAt: "{time} 完成", undo: "撤销",
      footer: "基于 CrunchCo 官方快照的模拟，不会发货。",
      loading: "正在加载 Sam 的周一…", failed: "Sam 的周一未能加载：{reason}",
      chips: { call: "SCO · 业务 KPI", pack: "SCO · 批次 API", check: "SCO · 天气问题单", decide: "SCO · 问题分析" },
      pages: { call: "供应商", pack: "批次检查", check: "湿度", decide: "订单" }, open: "打开{page}", back: "返回 Sam 的周一",
      call: { verb: "致电", title: "致电 {supplier}", line: "询问这 {units} 支拐杖糖的到期日期。",
              of: "/ {total} 次按时交付", scope: "全部供应商 {pct}%",
              control: "14 天内无下滑", controlSlump: "{day} 出现下滑", controlLabel: "按承诺日期的每日准时率及正常范围", backup: "备选：{supplier} {pct}%" },
      pack: { verb: "拣货", title: "{day} 更换姜饼批次", line: "剩余 {rule} 天或更少的批次一律不发。",
              daysLeft: "天剩余", from: "当前批次", to: "更换为" },
      check: { verb: "检查", title: "读取室内传感器", line: "室外潮湿持续 {minutes} 分钟。库存未移动。",
               gauge: "室外湿度，持续 60 分钟达到或超过" },
      decide: { verb: "决策", title: "库存不足：先发哪些订单？", group: "选择方案",
                pack: "打包", keep: "保持", subPlan: "RushProof 方案 · 截至 {end} 多 {gain} 单", subFefo: "FEFO · 所有更早的承诺不变", week: "截至 {day} 到期：{n}/{total}", of: "共 {n} 个未结订单",
                badge: "如日期可调整则推荐", wait: "打包 {n} 单时需等待", button: "在 SCO 中决策", pending: "正在发送到 SCO",
                closed: "{by} 已在 SCO 中关闭 · 选项 {option}", replay: "回放一次全新 SCO 安装中记录的运行", live: "刚刚已保存到 SCO",
                before: "本次访问前已在 SCO 中决定", error: "SCO 未记录：{reason}", rIssue: "问题单",
                rNote: "处理说明", rScen: "行动方案", rScenVal: "2 个，由 {process} 写入",
                buttonReplay: "显示 SCO 中记录的运行", modeLive: "实时 SCO", modeReplay: "回放 · 记录自一次全新的 SCO 安装",
                assume: "假设 {units} 件 {sku} 到货时标签日期为 {date}，尚未确认。批次剩余天数须多于 {rule} 天才能发货。",
                opening: "SCO 正在准备问题单分析", failed: "SCO 尚未就绪：{reason}", mismatch: "SCO 中是另一个决定：{note}", retry: "重试" },
      shelf: { label: "姜饼货架，按到期排列的 {n} 个批次。批次 {from} 剩 {fromDays} 天，停止发货。批次 {to} 剩 {toDays} 天，接着发货。",
               tip: "{id} · {units} 件 · {days}", days: "{n} 天", expired: "已过期", expiredShort: "过期", cliff: "{n} 天" },
      ai: { listen: "收听", pause: "暂停", listenLabel: "收听 Sam 的周一", heard: "已回听核对朗读的数字", note: "AI 说明", ruleNote: "说明",
            checked: "{n}/{total} 个数字已与 SCO 核对",
            src: { option1: "单，SCO 方案 1", option2: "单，SCO 方案 2", week_plan: "本周到期，RushProof", week_fefo: "本周到期，FEFO", week_orders: "本周到期订单", waiting: "更早的订单需等待", gain: "单（多出）", truck_units: "件在途", open_orders: "未结订单", rule_days: "天，发货规则", lot_days: "天（批次剩余）", baskets: "篮", supplier_on_time: "次按时", supplier_delivered: "次交付", supplier_pct: "% 按时", all_on_time: "次按时（全部）", all_delivered: "次交付（全部）", all_pct: "% 按时（全部）", backup_pct: "% 按时（备选）", humidity_pct: "% 湿度", humidity_minutes: "分钟" },
            model: "AI 撰写", rule: "固定文本", stores: "给门店的消息", call: "通话脚本",
            copy: "复制", copied: "已复制", copyFailed: "复制失败，请手动选择文本。" }
    }
  };

  window.RushProofSamCopy = COPY;
  if (!root) return;
  var SOURCE = root.getAttribute("data-source") || "./receipts/sam-monday.json";
  var LIVE = root.getAttribute("data-live") === "true";

  var state = { call: false, pack: false, check: false, decide: false, decided: null };
  var ORDER = ["call", "pack", "check", "decide"];
  /* data-only (call, pack or check): one card at the top of its own page, with a way back to the four. */
  var ONLY = root.getAttribute("data-only");
  var AI_SOURCE = root.getAttribute("data-ai") || SOURCE.replace(/sam-monday\.json(\?.*)?$/, "sam-ai.json");
  var data = null, ai = null, locale = "en", cards = {}, title, ring, progN, progL, progSr;
  var audio = null, listenBtn = null, listenBar = null;

  function T() { return COPY[locale] || COPY.en; }
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k === "html") el.innerHTML = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    (kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return el;
  }
  function fill(t, vars) { return String(t).replace(/\{(\w+)\}/g, function (m, k) { return k in vars ? vars[k] : m; }); }
  function num(n) { return Number(n).toLocaleString(locale); }
  function day(iso) {
    try { return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(iso + "T00:00:00Z")); }
    catch (e) { return iso; }
  }
  function hm(d) {
    try { return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(d); }
    catch (e) { return d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0"); }
  }
  function countUp(el, to, format, dur) {
    if (reduced || !window.requestAnimationFrame) { el.textContent = format(to); return; }
    var t0 = null;
    el.textContent = format(0);
    requestAnimationFrame(function step(t) {
      if (t0 === null) t0 = t;
      var k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = format(Math.round(to * e));
      if (k < 1) requestAnimationFrame(step);
    });
  }
  function emit(name, detail) { root.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: detail })); }

  var I = {
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
    box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/><path d="m7.5 5.5 9 5"/>',
    drop: '<path d="M12 2.7S6 9.2 6 13.7a6 6 0 0 0 12 0c0-4.5-6-11-6-11z"/>',
    scale: '<path d="M12 3v18"/><path d="M7 21h10"/><path d="M4 7h16"/><path d="m7 7-3 7a3 3 0 0 0 6 0z"/><path d="m17 7-3 7a3 3 0 0 0 6 0z"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5" pathLength="1"/>',
    arrow: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
    truck: '<path d="M2 6h11v10H2z"/><path d="M13 9h4.5l3.5 3.5V16h-8z"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
    speaker: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>',
    spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16l.7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7z"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    chevron: '<path d="m6 9 6 6 6-6"/>',
    sco: '<circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="5.5" r="2.5"/><circle cx="19" cy="18.5" r="2.5"/><path d="M7.3 11l9.4-4.4M7.3 13l9.4 4.4"/>'
  };
  function svg(name, sw) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (sw || 2) +
      '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + I[name] + "</svg>";
  }

  /* ---------- header and progress ---------- */
  function buildHeader() {
    title = h(root.getAttribute("data-heading") === "h2" ? "h2" : "h1", { class: "sm-title", id: "rp-sam-title", text: T().title });
    ring = h("div", { class: "sm-ring is-zero", html:
      '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><g transform="rotate(-90 24 24)">' +
      '<circle class="sm-ring__track" cx="24" cy="24" r="20" fill="none" stroke-width="5"/>' +
      '<circle class="sm-ring__fill" cx="24" cy="24" r="20" fill="none" stroke-width="5" stroke-linecap="round" pathLength="100"/></g>' +
      '<circle class="sm-ring__disc" cx="24" cy="24" r="22.5"/>' +
      '<path class="sm-ring__check" d="M15 24.5l6 6L33 18" fill="none" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" pathLength="1"/></svg>' });
    progN = h("span", { class: "sm-progress__n" });
    progL = h("span", { class: "sm-progress__l" });
    progSr = h("span", { class: "sm-sr" });
    var eyebrow = fill(T().eyebrow, { day: day(data.monday), warehouse: data.warehouse });
    var head = h("header", { class: "sm-head" }, [
      h("div", { class: "sm-head__main" }, [h("p", { class: "sm-eyebrow", text: eyebrow }), title]),
      listenButton(),
      h("div", { class: "sm-progress" }, [h("p", { class: "sm-progress__text", "aria-live": "polite", "aria-atomic": "true" }, [progN, progL, progSr]), ring])
    ]);
    listenBar = h("div", { class: "sm-listenbar", hidden: true, "aria-hidden": "true" }, [h("span")]);
    return h("div", { class: "sm-headwrap" }, [head, listenBar]);
  }
  function update(announce) {
    var total = ORDER.length, n = ORDER.filter(function (k) { return state[k]; }).length;
    ring.style.setProperty("--rp-ring-off", String(100 - (n / total) * 100));
    ring.classList.toggle("is-zero", n === 0);
    ring.classList.toggle("is-complete", n === total);
    progN.textContent = fill(T().progressCount, { n: n, total: total });
    progL.textContent = " " + T().progressLabel;
    if (n === total) {
      state.sortedAt = state.sortedAt || new Date();
      title.textContent = fill(T().doneTitle, { time: hm(state.sortedAt) });
      title.classList.add("is-sorted");
      progSr.textContent = ". " + title.textContent;
      if (announce) emit("rushproof:sam-complete", { at: state.sortedAt.toISOString() });
    } else {
      state.sortedAt = null;
      title.textContent = T().title;
      title.classList.remove("is-sorted");
      progSr.textContent = "";
    }
  }

  /* ---------- AI layer: recorded once by scripts/record_sam_ai.py, every number checked against the SCO facts ---------- */
  function aiFor() { return ai && ai.locales && (ai.locales[locale] || ai.locales.en) || null; }
  function aiText(key) {
    var a = aiFor(), x = a && a[key];
    if (!x || typeof x.text !== "string" || !Array.isArray(x.checks)) return null;
    /* Refuse a text whose numbers are not all listed in its checks (an edited file, a stale recording). */
    var found = (x.text.match(/\d[\d,.]*/g) || []).map(function (r) { return Number(r.replace(/[.,]$/, "").replace(/,(?=\d{3}\b)/g, "")); });
    var listed = x.checks.map(function (c) { return Number(c.value); });
    var ok = found.length === listed.length && found.every(function (n, i) { return n === listed[i]; });
    if (!ok) { if (window.console) console.warn("Sam's Monday: AI text '" + key + "' does not match its number checks; hidden"); return null; }
    return x;
  }
  function listenButton() {
    var a = aiFor(), src = a && a.narration && a.narration.src;
    if (audio) { audio.pause(); audio = null; }
    listenBtn = null;
    if (!src) return null;
    var t = T().ai;
    var label = h("span", { class: "sm-listen__l", text: t.listen });
    var heard = a.narration.heard && a.narration.heard.match ? " · " + t.heard : "";
    listenBtn = h("button", { type: "button", class: "sm-listen", "aria-pressed": "false", "aria-label": t.listenLabel + heard, title: t.listenLabel + heard }, [
      h("span", { class: "sm-listen__icon", html: svg("speaker", 1.9) }),
      h("span", { class: "sm-eq", "aria-hidden": "true" }, [h("i"), h("i"), h("i")]), label
    ]);
    function set(playing) {
      listenBtn.classList.toggle("is-playing", playing);
      listenBtn.setAttribute("aria-pressed", String(playing));
      label.textContent = playing ? t.pause : t.listen;
      if (listenBar) listenBar.hidden = !playing && !(audio && audio.currentTime > 0 && !audio.ended);
    }
    listenBtn.addEventListener("click", function () {
      if (!audio) {
        audio = new Audio(src);
        audio.preload = "auto";
        audio.addEventListener("play", function () { set(true); });
        audio.addEventListener("pause", function () { set(false); });
        audio.addEventListener("ended", function () { audio.currentTime = 0; set(false); if (listenBar) listenBar.hidden = true; });
        audio.addEventListener("timeupdate", function () {
          if (listenBar && audio.duration) listenBar.style.setProperty("--rp-p", String(audio.currentTime / audio.duration));
        });
        audio.addEventListener("error", function () {
          set(false);
          label.textContent = t.listen;
          listenBtn.hidden = true;
          if (window.console) console.warn("Sam's Monday: narration did not load (" + src + ")");
        });
      }
      if (audio.paused) {
        var p = audio.play();
        if (p && p.catch) p.catch(function (e) { set(false); if (window.console) console.warn("Sam's Monday: narration blocked: " + (e && e.message)); });
      } else audio.pause();
    });
    return listenBtn;
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = h("textarea", { class: "sm-sr", readonly: true });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      ta.remove();
      if (ok) resolve(); else reject(new Error("copy refused"));
    });
  }
  /* A ready text, shown open, with a Copy button: Sam reads it or copies it, nothing to unfold. */
  function aiBlock(key, label, idBase) {
    var x = aiText(key);
    if (!x) return null;
    var t = T().ai, hid = "rp-ai-" + idBase;
    var copied = h("span", { class: "sm-copy__l", text: t.copy });
    var copy = h("button", { type: "button", class: "sm-copy", "aria-describedby": hid }, [h("span", { class: "sm-copy__i", html: svg("copy", 1.9) }), copied]);
    var msg = h("p", { class: "sm-sr", role: "status", "aria-live": "polite" });
    copy.addEventListener("click", function () {
      copyText(x.text).then(function () {
        copy.classList.add("is-copied");
        copied.textContent = t.copied;
        msg.textContent = t.copied;
        setTimeout(function () { copy.classList.remove("is-copied"); copied.textContent = t.copy; }, 1800);
      }).catch(function () { msg.textContent = t.copyFailed; copied.textContent = t.copyFailed; });
    });
    return h("figure", { class: "sm-aiblock" }, [
      h("figcaption", { class: "sm-aiblock__head" }, [
        h("span", { class: "sm-ainote__i", html: svg(x.source === "model" ? "spark" : "check", 1.8) }),
        h("span", { class: "sm-ainote__k", id: hid, text: label }),
        h("span", { class: "sm-aiblock__src", text: x.source === "model" ? t.model : t.rule })
      ]),
      h("blockquote", { class: "sm-aiblock__text", text: x.text }), h("div", { class: "sm-aiblock__foot" }, [copy]), msg
    ]);
  }
  /* The AI sentence for the decision, with what was checked shown inline: each quantity and what it is. */
  function aiNote() {
    var x = aiText("decide");
    if (!x) return null;
    var t = T().ai, n = x.checks.length;
    var chips = x.checks.filter(function (k) { return k.key && k.key !== "date"; }).map(function (k) {
      return h("li", { class: "sm-numchip", title: k.source }, [h("b", { text: num(k.value) }), (t.src && t.src[k.key]) || k.key]);
    });
    return h("div", { class: "sm-ainote" }, [
      h("p", { class: "sm-ainote__head" }, [h("span", { class: "sm-ainote__i", html: svg(x.source === "model" ? "spark" : "check", 1.8) }),
        h("span", { class: "sm-ainote__k", text: x.source === "model" ? t.note : t.ruleNote }),
        h("span", { class: "sm-badge" }, [h("span", { class: "sm-badge__i", html: svg("check", 2.6) }), fill(t.checked, { n: num(n), total: num(n) })])]),
      h("p", { class: "sm-ainote__text", text: x.text }),
      chips.length ? h("ul", { class: "sm-numchips", "aria-label": fill(t.checked, { n: num(n), total: num(n) }) }, chips) : null
    ]);
  }

  /* ---------- cards ---------- */
  function shell(key, i, verb, heading, icon, extraClass) {
    var hid = "rp-" + key + "-h";
    var sec = h("section", { class: "sm-card" + (extraClass ? " " + extraClass : ""), "aria-labelledby": hid, "data-card": key });
    sec.style.setProperty("--rp-i", String(i));
    var inner = h("div"), collapse = h("div", { class: "sm-collapse" }, [inner]);
    sec.appendChild(h("div", { class: "sm-card__head" }, [
      h("span", { class: "sm-icon", html: svg(icon) }),
      h("div", null, [h("p", { class: "sm-verb", text: verb }), h("h2", { id: hid, text: heading })])
    ]));
    sec.appendChild(collapse);
    var c = { sec: sec, inner: inner, collapse: collapse, onIn: [] };
    cards[key] = c;
    return c;
  }
  /* Where each card's number comes from in SCO, and, in the operator, the RushProof page that goes deeper. */
  var PAGES = { call: "/suppliers.html", pack: "/docs", check: "/humidity.html", decide: "/queue.html" };
  function chip(c, key) {
    var foot = h("div", { class: "sm-foot" }, [h("span", { class: "sm-chip" }, [h("span", { html: svg("sco") }), T().chips[key]])]);
    if (LIVE && PAGES[key] && !ONLY) {
      var page = T().pages[key];
      foot.appendChild(h("a", { class: "sm-open", href: PAGES[key] }, [fill(T().open, { page: page }),
        h("span", { class: "sm-open__i", "aria-hidden": "true", html: svg("arrow", 2) })]));
    }
    c.sec.appendChild(foot);
  }
  function collapseBody(c, instant) {
    c.sec.classList.add("is-done");
    c.collapse.setAttribute("inert", "");
    if (instant || reduced) c.collapse.hidden = true;
    else setTimeout(function () { if (c.sec.classList.contains("is-done")) c.collapse.hidden = true; }, 380);
  }
  function expandBody(c) {
    c.collapse.hidden = false;
    c.collapse.removeAttribute("inert");
    void c.collapse.offsetHeight;
    c.sec.classList.remove("is-done");
  }
  function simpleCard(key, i, verb, heading, line, icon, visual) {
    var c = shell(key, i, verb, heading, icon);
    var btn = h("button", { type: "button", class: "sm-btn", text: T().doneButton });
    c.inner.appendChild(visual);
    c.inner.appendChild(h("p", { class: "sm-line", text: line }));
    if (!ONLY) c.inner.appendChild(btn);
    var doneText = h("span", { class: "sm-done__text" });
    var undo = h("button", { type: "button", class: "sm-link", text: T().undo });
    var done = h("div", { class: "sm-done", hidden: true }, [h("span", { class: "sm-check", html: svg("check", 2.6) }), doneText, undo]);
    c.sec.appendChild(done);
    chip(c, key);
    function show(at, instant) {
      doneText.textContent = fill(T().doneAt, { time: hm(at) });
      done.hidden = false;
      collapseBody(c, instant);
    }
    if (state[key]) show(state[key], true);
    btn.addEventListener("click", function () {
      state[key] = new Date();
      show(state[key]);
      undo.focus({ preventScroll: true });
      update(true);
      emit("rushproof:sam-done", { card: key, done: true });
    });
    undo.addEventListener("click", function () {
      state[key] = false;
      done.hidden = true;
      expandBody(c);
      btn.focus({ preventScroll: true });
      update(true);
      emit("rushproof:sam-done", { card: key, done: false });
    });
    return c;
  }

  function buildCall() {
    var d = data.call, t = T().call, v = d.on_time / d.delivered, all = d.all_on_time / d.all_delivered;
    var big = h("span", { class: "sm-big", text: num(d.on_time), "aria-hidden": "true" });
    var of = fill(t.of, { total: num(d.delivered) }), scope = fill(t.scope, { pct: Math.round(all * 100) });
    var stat = h("div", { class: "sm-stat" }, [big, h("span", { class: "sm-stat__of", "aria-hidden": "true" }, [of, h("br"), d.supplier])]);
    var meter = h("div", { class: "sm-meterwrap", role: "img",
      "aria-label": num(d.on_time) + " " + of + " (" + d.supplier + "). " + scope + "." }, [
      h("div", { class: "sm-truckrow" }, [h("div", { class: "sm-mover" }, [h("span", { class: "sm-truck", html: svg("truck", 1.8) })])]),
      h("div", { class: "sm-meter" }, [h("div", { class: "sm-meter__fill" })]),
      h("div", { class: "sm-marker" }, [h("span", { class: "sm-marker__tick" }), h("span", { class: "sm-marker__label", text: scope })])
    ]);
    var extra = [stat, meter];
    if (d.control && d.control.points && d.control.points.length) extra.push(controlStrip(d.control, t));
    if (d.backup) extra.push(h("p", { class: "sm-backup", text: fill(t.backup, { supplier: d.backup.supplier.split(" ").slice(0, 2).join(" "),
      pct: Math.round(100 * d.backup.on_time / d.backup.delivered) }) }));
    var c = simpleCard("call", 0, t.verb, fill(t.title, { supplier: d.supplier }), fill(t.line, { units: num(d.truck.units) }),
      "phone", h("div", { class: "sm-vstack" }, extra));
    c.sec.style.setProperty("--rp-v", String(v));
    c.sec.style.setProperty("--rp-m", String(all));
    c.onIn.push(function () { countUp(big, d.on_time, num, 1100); });
    var script = aiBlock("call", T().ai.call, "call");
    if (script) c.inner.insertBefore(script, c.inner.querySelector(".sm-btn"));
  }
  /* Supplier p-chart by committed day: band = normal range (3 sigma), dot = that day's on-time share. */
  function controlStrip(ctl, t) {
    var pts = ctl.points, W = 220, H = 60, n = pts.length, step = n > 1 ? (W - 12) / (n - 1) : 0;
    function x(i) { return 6 + i * step; }
    function y(v) { return 4 + (1 - v) * (H - 8); }
    var up = pts.map(function (p, i) { return x(i).toFixed(1) + "," + y(p.ucl).toFixed(1); });
    var down = pts.map(function (p, i) { return x(i).toFixed(1) + "," + y(p.lcl).toFixed(1); }).reverse();
    var dots = pts.map(function (p, i) {
      return '<circle class="sm-ctl__dot' + (p.signal === "slump" ? " is-slump" : "") + '" cx="' + x(i).toFixed(1) + '" cy="' + y(p.p).toFixed(1) + '" r="3.6"/>';
    }).join("");
    var line = '<line class="sm-ctl__centre" x1="6" x2="' + (W - 6) + '" y1="' + y(ctl.centre).toFixed(1) + '" y2="' + y(ctl.centre).toFixed(1) + '"/>';
    var slump = ctl.slumps && ctl.slumps.length;
    var caption = slump ? fill(t.controlSlump, { day: day(ctl.slumps[ctl.slumps.length - 1]) }) : t.control;
    return h("div", { class: "sm-ctl" + (slump ? " is-slump" : ""), role: "img", "aria-label": t.controlLabel + ". " + caption }, [
      h("span", { class: "sm-ctl__chart", html: '<svg viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true" focusable="false">' +
        '<polygon class="sm-ctl__band" points="' + up.concat(down).join(" ") + '"/>' + line + dots + "</svg>" }),
      h("span", { class: "sm-ctl__cap", text: caption })
    ]);
  }

  function lot(l, cls, label) {
    return h("div", { class: "sm-lot " + cls }, [
      h("span", { class: "sm-sr", text: label + ": " }), h("span", { class: "sm-lot__id", text: l.id }),
      h("span", { class: "sm-lot__days" }, [h("b", { text: num(l.days_left) }), T().pack.daysLeft])
    ]);
  }
  function buildPack() {
    var d = data.pack, t = T().pack;
    var lots = h("div", { class: "sm-lots" }, [lot(d.from, "is-old", t.from), h("span", { class: "sm-lots__arrow", html: svg("arrow") }), lot(d.to, "is-new", t.to)]);
    var shelfEl = d.lots && d.lots.length ? shelf(d) : null;
    simpleCard("pack", 1, t.verb, fill(t.title, { day: day(d.day) }), fill(t.line, { rule: d.rule_days }), "box",
      shelfEl ? h("div", { class: "sm-vstack" }, [shelfEl, lots]) : lots);
  }
  /* 2.5D shelf: one pallet per real lot of the part in the warehouse, height by units, colour by days left on the
     switch day. The dashed line is the shipping rule; pallets left of it never ship. Arrow keys walk the lots. */
  function shelf(d) {
    var t = T().shelf, lots = d.lots, W = 300, H = 128, floor = 98, fw = 21, dx = 8, dy = -5, gap = 31, cliffGap = 10;
    var max = Math.max.apply(null, lots.map(function (l) { return l.units; }));
    var cut = -1;
    lots.forEach(function (l, i) { if (l.days_left <= d.rule_days) cut = i; });
    var start = (W - (lots.length * gap - (gap - fw - dx) + (cut >= 0 && cut < lots.length - 1 ? cliffGap : 0))) / 2;
    function xAt(i) { return start + i * gap + (cut >= 0 && i > cut ? cliffGap : 0); }
    function daysText(l) { return l.days_left < 0 ? t.expiredShort : fill(t.days, { n: num(l.days_left) }); }
    function daysLong(l) { return l.days_left < 0 ? t.expired : fill(t.days, { n: num(l.days_left) }); }
    function tip(l) { return fill(t.tip, { id: l.id, units: num(l.units), days: daysLong(l) }); }
    function pt(x, y) { return x.toFixed(1) + "," + y.toFixed(1); }
    var parts = ['<svg viewBox="0 0 ' + W + " " + H + '" aria-hidden="true" focusable="false"><defs>' +
      '<pattern id="sm-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
      '<line class="sm-shelf__hatch" x1="0" y1="0" x2="0" y2="6"/></pattern></defs>' +
      '<polygon class="sm-shelf__board" points="' + [pt(6, floor), pt(6 + dx, floor + dy), pt(W - 6, floor + dy), pt(W - 6 - dx, floor),
        pt(W - 6 - dx, floor + 6), pt(6, floor + 6)].join(" ") + '"/>'];
    lots.forEach(function (l, i) {
      var x = xAt(i), ph = Math.round(16 + 62 * Math.sqrt(l.units / max)), top = floor - ph;
      var kind = l.days_left < 0 ? "is-expired" : l.days_left <= d.rule_days ? "is-warn" : "is-ok";
      if (l.id === d.from.id) kind += " is-from";
      if (l.id === d.to.id) kind += " is-to";
      var g = '<g class="sm-pal ' + kind + '" data-i="' + i + '">' +
        '<polygon class="sm-pal__side" points="' + [pt(x + fw, top), pt(x + fw + dx, top + dy), pt(x + fw + dx, floor + dy), pt(x + fw, floor)].join(" ") + '"/>' +
        '<polygon class="sm-pal__shade" points="' + [pt(x + fw, top), pt(x + fw + dx, top + dy), pt(x + fw + dx, floor + dy), pt(x + fw, floor)].join(" ") + '"/>' +
        '<polygon class="sm-pal__top" points="' + [pt(x, top), pt(x + dx, top + dy), pt(x + fw + dx, top + dy), pt(x + fw, top)].join(" ") + '"/>' +
        '<rect class="sm-pal__front" x="' + x.toFixed(1) + '" y="' + top + '" width="' + fw + '" height="' + ph + '" rx="1.5"/>' +
        (l.days_left < 0 ? '<rect class="sm-pal__hatch" x="' + x.toFixed(1) + '" y="' + top + '" width="' + fw + '" height="' + ph + '" rx="1.5"/>' : "") +
        (l.id === d.from.id ? '<line class="sm-pal__strike" x1="' + (x + 3).toFixed(1) + '" y1="' + (floor - 3) + '" x2="' + (x + fw - 3).toFixed(1) + '" y2="' + (top + 3) + '" pathLength="1"/>' : "") +
        (l.id === d.to.id ? '<path class="sm-pal__pick" d="M' + pt(x + fw / 2 + dx / 2 - 5, top - 22) + " l5 6 l5 -6" + '"/>' : "") +
        '<text class="sm-pal__days" x="' + (x + fw / 2).toFixed(1) + '" y="' + (floor + 22) + '" text-anchor="middle">' + daysText(l) + "</text>" +
        '<rect class="sm-pal__hit" x="' + (x - 4).toFixed(1) + '" y="8" width="' + (fw + dx + 8) + '" height="' + (H - 8) + '"/></g>';
      parts.push(g);
    });
    if (cut >= 0 && cut < lots.length - 1) {
      var cx = (xAt(cut) + fw + dx + xAt(cut + 1)) / 2;
      parts.push('<line class="sm-shelf__cliff" x1="' + cx.toFixed(1) + '" y1="14" x2="' + cx.toFixed(1) + '" y2="' + (floor + 8) + '"/>' +
        '<text class="sm-shelf__cliffl" x="' + cx.toFixed(1) + '" y="11" text-anchor="middle">' + fill(t.cliff, { n: num(d.rule_days) }) + "</text>");
    }
    parts.push("</svg>");
    var pic = h("div", { class: "sm-shelf__pic", html: parts.join("") });
    var cap = h("p", { class: "sm-shelf__cap", "aria-live": "polite" });
    var toIndex = Math.max(0, lots.map(function (l) { return l.id; }).indexOf(d.to.id));
    var active = toIndex;
    var box = h("div", { class: "sm-shelf", role: "group", tabindex: "0",
      "aria-label": fill(t.label, { n: num(lots.length), from: d.from.id, fromDays: num(d.from.days_left), to: d.to.id, toDays: num(d.to.days_left) }) }, [pic, cap]);
    var pals = pic.querySelectorAll(".sm-pal");
    Array.prototype.forEach.call(pals, function (g, i) { g.style.setProperty("--rp-k", String(i)); });
    function show(i, mark) {
      active = Math.max(0, Math.min(lots.length - 1, i));
      cap.textContent = tip(lots[active]);
      Array.prototype.forEach.call(pals, function (g, k) { g.classList.toggle("is-active", mark && k === active); });
    }
    show(active, false);
    pic.addEventListener("mouseover", function (e) {
      var g = e.target.closest && e.target.closest(".sm-pal");
      if (g) show(Number(g.getAttribute("data-i")), true);
    });
    box.addEventListener("mouseleave", function () { if (document.activeElement !== box) show(toIndex, false); });
    box.addEventListener("focus", function () { show(active, true); });
    box.addEventListener("blur", function () { show(toIndex, false); });
    box.addEventListener("keydown", function (e) {
      var k = e.key, next = k === "ArrowRight" || k === "ArrowDown" ? active + 1 : k === "ArrowLeft" || k === "ArrowUp" ? active - 1 :
        k === "Home" ? 0 : k === "End" ? lots.length - 1 : null;
      if (next === null) return;
      e.preventDefault();
      show(next, true);
    });
    return box;
  }
  function buildCheck() {
    var d = data.check, t = T().check;
    /* A threshold held for the window, not one reading: shown as "≥80%". */
    var big = h("span", { class: "sm-big", text: "\u2265" + d.threshold_pct + "%" });
    var gauge = h("div", { class: "sm-gauge", role: "img", "aria-label": t.gauge + " \u2265" + d.threshold_pct + "%" }, [
      h("div", { html: '<svg viewBox="0 0 120 68" aria-hidden="true" focusable="false">' +
        '<path class="sm-gauge__track" d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke-width="12" stroke-linecap="round"/>' +
        '<path class="sm-gauge__fill" d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke-width="12" stroke-linecap="round" pathLength="100"/></svg>' }),
      h("div", { class: "sm-gauge__read", "aria-hidden": "true" }, [h("span", { class: "sm-drop", html: svg("drop", 1.8) }), big]),
      h("span", { class: "sm-gauge__label", "aria-hidden": "true", text: t.gauge })
    ]);
    gauge.style.setProperty("--rp-g-off", String(100 - d.threshold_pct));
    var c = simpleCard("check", 2, t.verb, t.title, fill(t.line, { minutes: d.window_minutes }), "drop", gauge);
    c.onIn.push(function () { countUp(big, d.threshold_pct, function (n) { return "\u2265" + n + "%"; }, 1100); });
  }

  /* Expected SCO resolution note for an option, from the facts the server decided on (live) or the build (replay). */
  function expectedNote(facts, option) {
    var f = facts && (option === 1 ? facts.plan : facts.fefo);
    return f ? "Option " + option + ": " + f.name + ". " + f.description : null;
  }
  /* What SCO holds for this issue, checked before anything is shown as a decision or a decision is offered.
     expectedUid: the issue these facts open (IS50-SHORTAGE- and the first 22 hex of their SHA-256). Any other issue,
     even with a valid-looking uid, is a mismatch (Sol 17/12 20h17). null: not closed, the issue is still open. */
  function judgeIssue(issue, facts, expectedUid) {
    var uidOk = !!issue && /^IS50-SHORTAGE-[0-9a-f]{22}$/.test(expectedUid || "") && issue.uid === expectedUid;
    if (uidOk && issue.status === "open") return null;
    if (!uidOk || issue.status !== "closed") return { mismatch: true, issue: issue };
    var m = /^Option ([12]):/.exec(issue.resolutionNote || "");
    var option = m ? Number(m[1]) : null;
    var ok = !!option && issue.resolutionUser === "Sam" && issue.resolutionNote === expectedNote(facts, option);
    return ok ? { option: option, issue: issue } : { mismatch: true, issue: issue };
  }
  /* The uid the server derives from the facts, recomputed here: canonical JSON (sorted keys, no spaces, ASCII escapes,
     as Python json.dumps) hashed with SHA-256. Without Web Crypto (plain http on a LAN address) the page falls back to
     the uid the server states, and says so in the console. */
  function canonJson(v) {
    var esc = function (str) { return JSON.stringify(str).replace(/[\u007f-\uffff]/g, function (c) { return "\\u" + ("000" + c.charCodeAt(0).toString(16)).slice(-4); }); };
    if (Array.isArray(v)) return "[" + v.map(canonJson).join(",") + "]";
    if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(function (k) { return esc(k) + ":" + canonJson(v[k]); }).join(",") + "}";
    return typeof v === "string" ? esc(v) : JSON.stringify(v);
  }
  function expectedUidFor(body) {
    var stated = body && body.expected_uid;
    var subtle = window.crypto && window.crypto.subtle;
    if (!subtle || !window.TextEncoder || !body || !body.facts) {
      if (window.console) console.warn("Sam's Monday: issue identity taken from the server (no Web Crypto here)");
      return Promise.resolve(stated || null);
    }
    return subtle.digest("SHA-256", new TextEncoder().encode(canonJson(body.facts))).then(function (buf) {
      var hex = Array.prototype.map.call(new Uint8Array(buf), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
      var uid = "IS50-SHORTAGE-" + hex.slice(0, 22);
      return stated && stated !== uid ? null : uid;
    });
  }

  function buildDecide() {
    var d = data.decide, t = T().decide;
    var c = shell("decide", 3, t.verb, t.title, "scale", "sm-card--hero");
    var plan = d.options[0], fefo = d.options[1], selected = null, pending = false;
    var opts = [
      { id: 1, verb: t.pack, value: plan.orders, sub: fill(t.subPlan, { gain: plan.gain, end: d.horizon ? day(d.horizon.end) : "" }),
        badge: t.badge, week: d.week && d.week.plan },
      { id: 2, verb: t.keep, value: fefo.orders, sub: t.subFefo, week: d.week && d.week.fefo }
    ];

    /* Mode and assumption, read before choosing: replay or live SCO, the unconfirmed label date, the strict rule. */
    var a = d.assumption;
    var modeText = LIVE ? t.modeLive : t.modeReplay;
    c.inner.appendChild(h("div", { class: "sm-context" }, [
      h("span", { class: "sm-mode" + (LIVE ? " is-live" : ""), text: modeText }),
      a ? h("p", { class: "sm-assume", text: fill(t.assume, { units: num(a.units), sku: a.sku, date: day(a.expires_on), rule: num(a.rule_days) }) }) : null
    ]));

    var tiles = opts.map(function (o) {
      return h("button", { type: "button", class: "sm-tile", "aria-pressed": "false", "data-opt": o.id }, [
        h("span", { class: "sm-tile__radio", html: svg("check", 3.2) }), h("span", { class: "sm-tile__verb", text: o.verb }),
        h("span", { class: "sm-tile__num", text: num(o.value) }),
        h("span", { class: "sm-tile__of", text: fill(t.of, { n: num(d.open_orders) }) }),
        h("span", { class: "sm-tile__sub", text: o.sub }),
        d.week ? h("span", { class: "sm-tile__week" + (o.week < Math.max(d.week.plan, d.week.fefo) ? " is-less" : "") },
          [fill(t.week, { day: day(d.week.end), n: num(o.week), total: num(d.week.orders) })]) : null,
        o.badge ? h("span", { class: "sm-tile__badge", text: o.badge }) : null
      ]);
    });
    c.inner.appendChild(h("div", { class: "sm-tiles", role: "group", "aria-label": t.group }, tiles));
    c.inner.appendChild(h("div", { class: "sm-wait" }, [
      h("p", { class: "sm-wait__label", id: "sm-wait-l", text: fill(t.wait, { n: num(plan.orders) }) }),
      h("ul", { class: "sm-pills", "aria-labelledby": "sm-wait-l" }, d.waiting.map(function (w) {
        return h("li", { class: "sm-pill" }, [h("span", { text: w.store }), h("span", { "aria-hidden": "true", text: "·" }), h("b", { text: day(w.ship_by) })]);
      }))
    ]));
    var note = aiNote();
    if (note) c.inner.appendChild(note);

    var gate = h("p", { class: "sm-gate", role: "status", hidden: true });
    var retry = h("button", { type: "button", class: "sm-link sm-link--small", hidden: true, text: t.retry });
    c.inner.appendChild(h("div", { class: "sm-gatewrap" }, [gate, retry]));
    var btn = h("button", { type: "button", class: "sm-btn", text: LIVE ? t.button : t.buttonReplay });
    var err = h("p", { class: "sm-error", hidden: true });
    var action = h("div", { class: "sm-action", hidden: true }, [btn, err]);
    c.inner.appendChild(action);

    /* Closed: the SCO record shown in full, compact, no extra click. */
    var closedTitle = h("p", { class: "sm-closed__title" }), closedMeta = h("p", { class: "sm-closed__meta" });
    var record = h("dl", { class: "sm-record" });
    var closed = h("div", { class: "sm-closedwrap", hidden: true }, [
      h("div", { class: "sm-closed" }, [h("span", { class: "sm-check", html: svg("check", 2.6) }), h("div", { class: "sm-closed__body" }, [closedTitle, closedMeta])]),
      record
    ]);
    var after = h("div", { class: "sm-after" });
    var status = h("p", { class: "sm-sr", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    c.sec.appendChild(closed);
    c.sec.appendChild(after);
    c.sec.appendChild(status);
    chip(c, "decide");

    function select(id) {
      selected = id;
      tiles.forEach(function (x) { x.setAttribute("aria-pressed", String(Number(x.getAttribute("data-opt")) === id)); });
      err.hidden = true;
      action.hidden = !canDecide();
    }
    function canDecide() { return !LIVE || live.kind === "open"; }
    tiles.forEach(function (x) { x.addEventListener("click", function () { if (!pending) select(Number(x.getAttribute("data-opt"))); }); });
    function setPending(on) {
      pending = on;
      btn.setAttribute("aria-disabled", on ? "true" : "false");
      tiles.forEach(function (x) { x.setAttribute("aria-disabled", on ? "true" : "false"); });
      btn.replaceChildren();
      if (on) {
        btn.appendChild(h("span", { class: "sm-dots", "aria-hidden": "true" }, [h("i"), h("i"), h("i")]));
        btn.appendChild(h("span", { class: "sm-sr", text: t.pending }));
      } else btn.textContent = LIVE ? t.button : t.buttonReplay;
    }
    function showGate() {
      if (!LIVE) return;
      var k = live.kind;
      gate.hidden = k === "open";
      gate.className = "sm-gate" + (k === "opening" ? " is-wait" : " is-warn");
      gate.replaceChildren();
      if (k === "opening") { gate.appendChild(h("span", { class: "sm-dots", "aria-hidden": "true" }, [h("i"), h("i"), h("i")])); gate.appendChild(document.createTextNode(" " + t.opening)); }
      else if (k === "failed") gate.textContent = fill(t.failed, { reason: live.reason || "unknown" });
      else if (k === "mismatch") gate.textContent = fill(t.mismatch, { note: (live.issue && live.issue.resolutionNote) || "?" });
      retry.hidden = k !== "failed";
      if (!canDecide()) action.hidden = true;
      else if (selected != null) action.hidden = false;
    }
    retry.addEventListener("click", function () { retry.hidden = true; syncLive().then(function () { showGate(); }); });
    function showClosed(r, instant) {
      var o = opts.filter(function (x) { return x.id === r.option; })[0];
      closedTitle.textContent = fill(t.closed, { by: r.issue.resolutionUser, option: r.option });
      closedMeta.textContent = o.verb + " " + num(o.value) + " · " + (r.when === "now" ? t.live : r.when === "before" ? t.before : t.replay);
      record.replaceChildren(
        h("dt", { text: t.rIssue }), h("dd", null, [h("code", { text: r.issue.uid })]),
        h("dt", { text: t.rNote }), h("dd", { lang: "en", text: r.issue.resolutionNote }),
        h("dt", { text: t.rScen }), h("dd", { text: fill(t.rScenVal, { process: r.issue.processName }) })
      );
      after.replaceChildren();
      if (r.option === 1) { var msg = aiBlock("notice", T().ai.stores, "stores"); if (msg) after.appendChild(msg); }
      closed.hidden = false;
      collapseBody(c, instant);
    }
    if (state.decided) showClosed(state.decided, true);
    else showGate();
    c.refresh = function () { if (!state.decided) showGate(); };

    btn.addEventListener("click", function () {
      if (pending || selected == null || !canDecide()) return;
      var option = selected;
      err.hidden = true;
      setPending(true);
      status.textContent = t.pending;
      decide(option).then(function (r) {
        state.decided = r;
        state.decide = true;
        setPending(false);
        showClosed(r);
        status.textContent = closedTitle.textContent;
        update(true);
        emit("rushproof:sam-decided", { option: r.option, live: LIVE, issue: r.issue.uid });
      }).catch(function (e) {
        setPending(false);
        err.textContent = fill(t.error, { reason: (e && e.message) || "unknown" });
        err.hidden = false;
        status.textContent = err.textContent;
        btn.focus({ preventScroll: true });
      });
    });
  }

  /* Live: the local RushProof server records the choice in SCO, and the page shows it only after checking what SCO
     kept (closed, by Sam, this option's exact note). Replay: the run recorded on a clean SCO install. */
  function decide(option) {
    if (LIVE) {
      return fetch("/api/sam/shortage/decide", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ option: option }) })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (body) {
            if (!res.ok || body.status !== "ok") throw new Error(body.reason || ("HTTP " + res.status));
            return expectedUidFor(body).then(function (uid) {
              if (!uid || uid !== live.uid) throw new Error("SCO answered for another issue");
              var j = judgeIssue(body.issue, body.facts, uid);
              if (!j || j.mismatch || j.option !== option) throw new Error("SCO kept " + ((body.issue && body.issue.resolutionNote) || "no decision"));
              return { option: option, when: "now", issue: body.issue };
            });
          });
        });
    }
    var rec = (data.decide.recorded || []).filter(function (r) { return r.option === option; })[0];
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (!rec) reject(new Error("no recorded run for option " + option));
        else resolve({ option: option, when: "replay", issue: rec.issue });
      }, reduced ? 0 : 900);
    });
  }

  /* Live mode: read what SCO holds before offering a decision. opening (202): wait and read again; failed (503):
     say why, offer a retry; closed by Sam with this issue's note: show it; anything else closed: warn, no decision. */
  var live = { kind: "unknown" }, livePoll = null;
  function syncLive() {
    return fetch("/api/sam/shortage", { cache: "no-store" })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (b) { return [res.status, b]; }); })
      .then(function (pair) {
        var code = pair[0], body = pair[1] || {};
        if (code === 202) { live = { kind: "opening" }; return; }
        if (code !== 200 || body.status !== "ok") { live = { kind: "failed", reason: body.reason || body.status || ("HTTP " + code) }; return; }
        return expectedUidFor(body).then(function (uid) {
          if (!uid) { live = { kind: "failed", reason: "the issue identity does not match its facts" }; return; }
          var j = judgeIssue(body.issue, body.facts, uid);
          if (!j) live = { kind: "open", uid: uid };
          else if (j.mismatch) live = { kind: "mismatch", issue: body.issue };
          else { live = { kind: "closed", uid: uid }; state.decided = { option: j.option, when: "before", issue: j.issue }; state.decide = true; }
        });
      })
      .catch(function (e) { live = { kind: "failed", reason: (e && e.message) || "network" }; })
      .then(function () {
        clearTimeout(livePoll);
        if (live.kind === "opening") livePoll = setTimeout(function () {
          syncLive().then(function () {
            if (state.decided && cards.decide) { render(); return; }
            if (cards.decide && cards.decide.refresh) cards.decide.refresh();
          });
        }, 5000);
      });
  }

  /* ---------- mount, re-render on language change ---------- */
  function render() {
    cards = {};
    if (ONLY && ({ call: 1, pack: 1, check: 1 })[ONLY]) {
      ({ call: buildCall, pack: buildPack, check: buildCheck })[ONLY]();
      var solo = cards[ONLY];
      solo.sec.classList.add("sm-card--solo");
      var pageBack = document.querySelector(".ld-back");  // the page header already links back
      root.replaceChildren(h("div", { class: "sm-wrap sm-wrap--solo" }, [
        pageBack ? null : h("a", { class: "sm-back", href: "/monday.html#sams-monday" }, [h("span", { class: "sm-back__i", "aria-hidden": "true", html: svg("arrow", 2) }), T().back]),
        solo.sec]));
      reveal(solo);
      return;
    }
    var header = buildHeader();
    var grid = h("div", { class: "sm-grid" });
    buildCall(); buildPack(); buildCheck(); buildDecide();
    ORDER.forEach(function (k) { grid.appendChild(cards[k].sec); });
    root.replaceChildren(h("div", { class: "sm-wrap" }, [header, grid, h("footer", { class: "sm-foot" }, [h("p", { text: T().footer })])]));
    update(false);
    ORDER.forEach(function (k) { if (state[k] && k !== "decide") cards[k].sec.classList.add("is-in"); });
    if (reduced || !("IntersectionObserver" in window)) { ORDER.forEach(function (k) { reveal(cards[k]); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        reveal(cards[e.target.getAttribute("data-card")]);
        io.unobserve(e.target);
      });
    }, { threshold: 0.35 });
    ORDER.forEach(function (k) { io.observe(cards[k].sec); });
  }
  function reveal(c) {
    if (!c || c.revealed) return;
    c.revealed = true;
    c.sec.classList.add("is-in");
    c.onIn.forEach(function (fn) { fn(); });
  }
  function langSelect() { return document.getElementById("lang-select") || document.getElementById("operator-language") || document.getElementById("ld-language"); }
  function pickLocale() {
    var sel = langSelect();
    var v = (sel && sel.value) || document.documentElement.lang || "en";
    return COPY[v] ? v : (COPY[v.split("-")[0]] ? v.split("-")[0] : "en");
  }

  root.setAttribute("lang", "en");
  root.replaceChildren(h("p", { class: "sm-state", role: "status", text: COPY.en.loading }));
  fetch(SOURCE, { cache: "no-cache" })
    .then(function (res) { if (!res.ok) throw new Error("HTTP " + res.status); return res.json(); })
    .then(function (json) {
      if (json.format !== "rushproof_sam_monday_v1") throw new Error("unexpected format " + json.format);
      data = json;
      var aiLoad = fetch(AI_SOURCE, { cache: "no-cache" }).then(function (res) {
        if (res.status === 404) return null;
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      }).then(function (j) {
        if (j && j.format !== "rushproof_sam_ai_v1") throw new Error("unexpected format " + j.format);
        ai = j;
      }).catch(function (e) { ai = null; if (window.console) console.warn("Sam's Monday: AI layer off: " + ((e && e.message) || "unknown")); });
      return Promise.all([aiLoad, LIVE ? syncLive() : null]);
    })
    .then(function () {
      locale = pickLocale();
      root.setAttribute("lang", locale);
      render();
      var sel = langSelect();
      if (sel) sel.addEventListener("change", function () {
        var next = pickLocale();
        if (next === locale) return;
        locale = next;
        root.setAttribute("lang", locale);
        render();
      });
    })
    .catch(function (e) {
      root.replaceChildren(h("p", { class: "sm-state", role: "alert", text: fill(COPY.en.failed, { reason: (e && e.message) || "unknown" }) }));
    });
})();
