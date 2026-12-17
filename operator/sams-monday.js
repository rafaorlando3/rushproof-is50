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
      call: { verb: "Call", title: "Call {supplier}", line: "Ask for the label date on the {units} candy canes.",
              of: "of {total} deliveries on time", scope: "All suppliers {pct}%",
              control: "No slump in 14 days", controlSlump: "Slump on {day}", controlLabel: "Daily on-time share by committed day, with the normal range", backup: "Backup: {supplier} {pct}%" },
      pack: { verb: "Pack", title: "Switch gingerbread lot on {day}", line: "Lots with {rule} days or less never ship.",
              daysLeft: "days left", from: "Current lot", to: "Switch to" },
      check: { verb: "Check", title: "Read the indoor sensor", line: "Damp air outside for {minutes} min. Stock not moved.",
               gauge: "Humidity outside" },
      decide: { verb: "Decide", title: "Short stock this week", group: "Choose a plan",
                pack: "Pack", keep: "Keep", subPlan: "RushProof plan · +{gain} orders", subFefo: "FEFO · every earlier promise holds",
                badge: "Recommended if dates can move", wait: "Would wait if you pack {n}",
                button: "Decide in SCO", pending: "Sending to SCO", closed: "Closed in SCO by {by} · Option {option}",
                replay: "Recorded on a clean SCO install", live: "Saved in SCO just now", see: "See it in SCO", hide: "Hide",
                error: "SCO did not record it: {reason}", rIssue: "Issue", rStatus: "Status", rBy: "Closed by",
                rNote: "Resolution note", rScen: "Action scenarios", rScenVal: "2, written by {process}",
                rReplay: "Replay of a recorded run. Install with Docker to decide live." }
    },
    "pt-BR": {
      eyebrow: "Segunda · {day} · {warehouse}", title: "A segunda do Sam", doneTitle: "Segunda resolvida às {time}",
      progressCount: "{n} / {total}", progressLabel: "feitas", doneButton: "Feito", doneAt: "Feito às {time}", undo: "Desfazer",
      footer: "Simulação sobre o snapshot oficial da CrunchCo. Nada é expedido.",
      loading: "Carregando a segunda do Sam…", failed: "A segunda do Sam não carregou: {reason}",
      chips: { call: "SCO · KPI de negócio", pack: "SCO · API de lote", check: "SCO · Issue de clima", decide: "SCO · Análise da issue" },
      call: { verb: "Ligar", title: "Ligar para {supplier}", line: "Pergunte a validade das {units} bengalas de doce.",
              of: "de {total} entregas no prazo", scope: "Todos os fornecedores {pct}%",
              control: "Sem queda em 14 dias", controlSlump: "Queda em {day}", controlLabel: "Entregas no prazo por dia prometido, com a faixa normal", backup: "Reserva: {supplier} {pct}%" },
      pack: { verb: "Separar", title: "Trocar o lote de gengibre em {day}", line: "Lotes com {rule} dias ou menos nunca saem.",
              daysLeft: "dias restantes", from: "Lote atual", to: "Trocar para" },
      check: { verb: "Conferir", title: "Ler o sensor interno", line: "Ar úmido lá fora por {minutes} min. Estoque não mexido.",
               gauge: "Umidade lá fora" },
      decide: { verb: "Decidir", title: "Estoque curto nesta semana", group: "Escolha um plano",
                pack: "Separar", keep: "Manter", subPlan: "Plano RushProof · +{gain} pedidos", subFefo: "FEFO · toda promessa anterior se mantém",
                badge: "Recomendado se as datas puderem mudar", wait: "Esperariam se você separar {n}",
                button: "Decidir no SCO", pending: "Enviando ao SCO", closed: "Fechada no SCO por {by} · Opção {option}",
                replay: "Gravado numa instalação limpa do SCO", live: "Gravado no SCO agora", see: "Ver no SCO", hide: "Ocultar",
                error: "O SCO não gravou: {reason}", rIssue: "Issue", rStatus: "Status", rBy: "Fechada por",
                rNote: "Nota de resolução", rScen: "Cenários de ação", rScenVal: "2, gravados por {process}",
                rReplay: "Reprodução de uma execução gravada. Instale com Docker para decidir ao vivo." }
    },
    es: {
      eyebrow: "Lunes · {day} · {warehouse}", title: "El lunes de Sam", doneTitle: "Lunes resuelto a las {time}",
      progressCount: "{n} / {total}", progressLabel: "hechas", doneButton: "Hecho", doneAt: "Hecho a las {time}", undo: "Deshacer",
      footer: "Simulación sobre el snapshot oficial de CrunchCo. No se envía nada.",
      loading: "Cargando el lunes de Sam…", failed: "El lunes de Sam no cargó: {reason}",
      chips: { call: "SCO · KPI de negocio", pack: "SCO · API de lotes", check: "SCO · Issue de clima", decide: "SCO · Análisis del issue" },
      call: { verb: "Llamar", title: "Llamar a {supplier}", line: "Pregunte la fecha de vencimiento de los {units} bastones de caramelo.",
              of: "de {total} entregas a tiempo", scope: "Todos los proveedores {pct}%",
              control: "Sin caída en 14 días", controlSlump: "Caída el {day}", controlLabel: "Entregas a tiempo por día comprometido, con el rango normal", backup: "Respaldo: {supplier} {pct}%" },
      pack: { verb: "Preparar", title: "Cambiar el lote de jengibre el {day}", line: "Los lotes con {rule} días o menos nunca salen.",
              daysLeft: "días restantes", from: "Lote actual", to: "Cambiar a" },
      check: { verb: "Revisar", title: "Leer el sensor interior", line: "Aire húmedo afuera durante {minutes} min. Stock sin mover.",
               gauge: "Humedad exterior" },
      decide: { verb: "Decidir", title: "Stock corto esta semana", group: "Elija un plan",
                pack: "Preparar", keep: "Mantener", subPlan: "Plan RushProof · +{gain} pedidos", subFefo: "FEFO · toda promesa anterior se mantiene",
                badge: "Recomendado si las fechas pueden moverse", wait: "Esperarían si prepara {n}",
                button: "Decidir en SCO", pending: "Enviando a SCO", closed: "Cerrado en SCO por {by} · Opción {option}",
                replay: "Grabado en una instalación limpia de SCO", live: "Guardado en SCO ahora", see: "Verlo en SCO", hide: "Ocultar",
                error: "SCO no lo guardó: {reason}", rIssue: "Issue", rStatus: "Estado", rBy: "Cerrado por",
                rNote: "Nota de resolución", rScen: "Escenarios de acción", rScenVal: "2, escritos por {process}",
                rReplay: "Repetición de una ejecución grabada. Instale con Docker para decidir en vivo." }
    },
    "zh-Hans": {
      eyebrow: "周一 · {day} · {warehouse}", title: "Sam 的周一", doneTitle: "周一事项于 {time} 完成",
      progressCount: "{n} / {total}", progressLabel: "已完成", doneButton: "完成", doneAt: "{time} 完成", undo: "撤销",
      footer: "基于 CrunchCo 官方快照的模拟，不会发货。",
      loading: "正在加载 Sam 的周一…", failed: "Sam 的周一未能加载：{reason}",
      chips: { call: "SCO · 业务 KPI", pack: "SCO · 批次 API", check: "SCO · 天气问题单", decide: "SCO · 问题分析" },
      call: { verb: "致电", title: "致电 {supplier}", line: "询问这 {units} 支拐杖糖的到期日期。",
              of: "/ {total} 次按时交付", scope: "全部供应商 {pct}%",
              control: "14 天内无下滑", controlSlump: "{day} 出现下滑", controlLabel: "按承诺日期的每日准时率及正常范围", backup: "备选：{supplier} {pct}%" },
      pack: { verb: "拣货", title: "{day} 更换姜饼批次", line: "剩余 {rule} 天或更少的批次一律不发。",
              daysLeft: "天剩余", from: "当前批次", to: "更换为" },
      check: { verb: "检查", title: "读取室内传感器", line: "室外潮湿持续 {minutes} 分钟。库存未移动。",
               gauge: "室外湿度" },
      decide: { verb: "决策", title: "本周库存不足", group: "选择方案",
                pack: "打包", keep: "保持", subPlan: "RushProof 方案 · 多 {gain} 单", subFefo: "FEFO · 所有更早的承诺不变",
                badge: "如日期可调整则推荐", wait: "打包 {n} 单时需等待", button: "在 SCO 中决策", pending: "正在发送到 SCO",
                closed: "{by} 已在 SCO 中关闭 · 选项 {option}", replay: "记录自一次全新的 SCO 安装", live: "刚刚已保存到 SCO",
                see: "在 SCO 中查看", hide: "隐藏", error: "SCO 未记录：{reason}", rIssue: "问题单", rStatus: "状态",
                rBy: "关闭人", rNote: "处理说明", rScen: "行动方案", rScenVal: "2 个，由 {process} 写入",
                rReplay: "这是已记录运行的回放。使用 Docker 安装即可实时决策。" }
    }
  };

  window.RushProofSamCopy = COPY;
  if (!root) return;
  var SOURCE = root.getAttribute("data-source") || "./receipts/sam-monday.json";
  var LIVE = root.getAttribute("data-live") === "true";

  var state = { call: false, pack: false, check: false, decide: false, decided: null };
  var ORDER = ["call", "pack", "check", "decide"];
  var data = null, locale = "en", cards = {}, title, ring, progN, progL, progSr;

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
    return h("header", { class: "sm-head" }, [
      h("div", null, [h("p", { class: "sm-eyebrow", text: eyebrow }), title]),
      h("div", { class: "sm-progress" }, [h("p", { class: "sm-progress__text", "aria-live": "polite", "aria-atomic": "true" }, [progN, progL, progSr]), ring])
    ]);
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
  function chip(c, key) {
    c.sec.appendChild(h("span", { class: "sm-chip" }, [h("span", { html: svg("sco") }), T().chips[key]]));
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
    c.inner.appendChild(btn);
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
    simpleCard("pack", 1, t.verb, fill(t.title, { day: day(d.day) }), fill(t.line, { rule: d.rule_days }), "box",
      h("div", { class: "sm-lots" }, [lot(d.from, "is-old", t.from), h("span", { class: "sm-lots__arrow", html: svg("arrow") }), lot(d.to, "is-new", t.to)]));
  }
  function buildCheck() {
    var d = data.check, t = T().check;
    var big = h("span", { class: "sm-big", text: d.threshold_pct + "%" });
    var gauge = h("div", { class: "sm-gauge", role: "img", "aria-label": t.gauge + " " + d.threshold_pct + "%" }, [
      h("div", { html: '<svg viewBox="0 0 120 68" aria-hidden="true" focusable="false">' +
        '<path class="sm-gauge__track" d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke-width="12" stroke-linecap="round"/>' +
        '<path class="sm-gauge__fill" d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke-width="12" stroke-linecap="round" pathLength="100"/></svg>' }),
      h("div", { class: "sm-gauge__read", "aria-hidden": "true" }, [h("span", { class: "sm-drop", html: svg("drop", 1.8) }), big]),
      h("span", { class: "sm-gauge__label", "aria-hidden": "true", text: t.gauge })
    ]);
    gauge.style.setProperty("--rp-g-off", String(100 - d.threshold_pct));
    var c = simpleCard("check", 2, t.verb, t.title, fill(t.line, { minutes: d.window_minutes }), "drop", gauge);
    c.onIn.push(function () { countUp(big, d.threshold_pct, function (n) { return n + "%"; }, 1100); });
  }

  function buildDecide() {
    var d = data.decide, t = T().decide;
    var c = shell("decide", 3, t.verb, t.title, "scale", "sm-card--hero");
    var plan = d.options[0], fefo = d.options[1], selected = null, pending = false;
    var opts = [
      { id: 1, verb: t.pack, value: plan.orders, sub: fill(t.subPlan, { gain: plan.gain }), badge: t.badge },
      { id: 2, verb: t.keep, value: fefo.orders, sub: t.subFefo }
    ];
    var tiles = opts.map(function (o) {
      return h("button", { type: "button", class: "sm-tile", "aria-pressed": "false", "data-opt": o.id }, [
        h("span", { class: "sm-tile__radio", html: svg("check", 3.2) }), h("span", { class: "sm-tile__verb", text: o.verb }),
        h("span", { class: "sm-tile__num", text: num(o.value) }), h("span", { class: "sm-tile__sub", text: o.sub }),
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
    var btn = h("button", { type: "button", class: "sm-btn", text: t.button });
    var err = h("p", { class: "sm-error", hidden: true });
    var action = h("div", { class: "sm-action", hidden: true }, [btn, err]);
    c.inner.appendChild(action);

    var closedTitle = h("p", { class: "sm-closed__title" }), closedMeta = h("p", { class: "sm-closed__meta" });
    var see = h("button", { type: "button", class: "sm-link", "aria-expanded": "false", text: t.see });
    var closed = h("div", { class: "sm-closed", hidden: true }, [
      h("span", { class: "sm-check", html: svg("check", 2.6) }), h("div", { class: "sm-closed__body" }, [closedTitle, closedMeta]), see
    ]);
    var record = h("div", { class: "sm-record", hidden: true, id: "rp-sam-record" });
    see.setAttribute("aria-controls", "rp-sam-record");
    var status = h("p", { class: "sm-sr", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    c.sec.appendChild(closed);
    c.sec.appendChild(record);
    c.sec.appendChild(status);
    chip(c, "decide");

    function select(id) {
      selected = id;
      tiles.forEach(function (x) { x.setAttribute("aria-pressed", String(Number(x.getAttribute("data-opt")) === id)); });
      err.hidden = true;
      action.hidden = false;
    }
    tiles.forEach(function (x) { x.addEventListener("click", function () { if (!pending) select(Number(x.getAttribute("data-opt"))); }); });
    function setPending(on) {
      pending = on;
      btn.setAttribute("aria-disabled", on ? "true" : "false");
      tiles.forEach(function (x) { x.setAttribute("aria-disabled", on ? "true" : "false"); });
      btn.replaceChildren();
      if (on) {
        btn.appendChild(h("span", { class: "sm-dots", "aria-hidden": "true" }, [h("i"), h("i"), h("i")]));
        btn.appendChild(h("span", { class: "sm-sr", text: t.pending }));
      } else btn.textContent = t.button;
    }
    function showClosed(r, instant) {
      var o = opts.filter(function (x) { return x.id === r.option; })[0];
      closedTitle.textContent = fill(t.closed, { by: r.issue.resolutionUser, option: r.option });
      closedMeta.textContent = o.verb + " " + num(o.value) + " · " + (r.live ? t.live : t.replay);
      record.replaceChildren(h("dl", null, [
        h("dt", { text: t.rIssue }), h("dd", null, [h("code", { text: r.issue.uid })]),
        h("dt", { text: t.rStatus }), h("dd", { text: r.issue.status }),
        h("dt", { text: t.rBy }), h("dd", { text: r.issue.resolutionUser }),
        h("dt", { text: t.rNote }), h("dd", { text: r.issue.resolutionNote }),
        h("dt", { text: t.rScen }), h("dd", { text: fill(t.rScenVal, { process: r.issue.processName }) })
      ]));
      if (!r.live) record.appendChild(h("p", { class: "sm-record__note", text: t.rReplay }));
      closed.hidden = false;
      collapseBody(c, instant);
    }
    if (state.decided) showClosed(state.decided, true);

    btn.addEventListener("click", function () {
      if (pending || selected == null) return;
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
        see.focus({ preventScroll: true });
        emit("rushproof:sam-decided", { option: r.option, live: r.live, issue: r.issue.uid });
      }).catch(function (e) {
        setPending(false);
        err.textContent = fill(t.error, { reason: (e && e.message) || "unknown" });
        err.hidden = false;
        status.textContent = err.textContent;
        btn.focus({ preventScroll: true });
      });
    });
    see.addEventListener("click", function () {
      var open = record.hidden;
      record.hidden = !open;
      see.setAttribute("aria-expanded", String(open));
      see.textContent = open ? t.hide : t.see;
    });
  }

  /* Live: the local RushProof server records the choice in SCO. Replay: the run recorded on a clean SCO install. */
  function decide(option) {
    if (LIVE) {
      return fetch("/api/sam/shortage/decide", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ option: option }) })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (body) {
            if (!res.ok || body.status !== "ok") throw new Error(body.reason || ("HTTP " + res.status));
            return { option: option, live: true, issue: body.issue };
          });
        });
    }
    var rec = (data.decide.recorded || []).filter(function (r) { return r.option === option; })[0];
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (!rec) reject(new Error("no recorded run for option " + option));
        else resolve({ option: option, live: false, issue: rec.issue });
      }, reduced ? 0 : 900);
    });
  }

  /* Live mode: start from what SCO holds now (a reload after deciding shows the closed issue). */
  function syncLive() {
    return fetch("/api/sam/shortage", { cache: "no-store" })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (b) { return [res.status, b]; }); })
      .then(function (pair) {
        var code = pair[0], body = pair[1], issue = body && body.issue;
        if (code === 200 && issue && issue.status === "closed") {
          var m = /^Option (\d):/.exec(issue.resolutionNote || "");
          if (m) { state.decided = { option: Number(m[1]), live: true, issue: issue }; state.decide = true; }
        }
      })
      .catch(function () { /* the decision call reports SCO problems with their reason */ });
  }

  /* ---------- mount, re-render on language change ---------- */
  function render() {
    cards = {};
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
  function langSelect() { return document.getElementById("lang-select") || document.getElementById("operator-language"); }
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
      return LIVE ? syncLive() : null;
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
