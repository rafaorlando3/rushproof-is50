/* Lot lookup docs page. Reads /docs/openapi.json, sends only documented values to GET /docs/lot,
   validates every answer against the documented contract and never writes HTML strings. */
(function () {
  "use strict";

  const LANGUAGES = ["en", "pt-BR", "es", "zh-Hans"];
  const STORAGE_KEY = "holiday-rush-language";
  const SPEC_URL = "/docs/openapi.json";
  const LOT_PATH = "/docs/lot";
  const ORDER = ["sku", "warehouse", "as_of", "ship_by"];
  const TIMEOUT_MS = 15000;
  const STRICT_DAYS = 21;
  const DAY_MS = 86400000;

  const MESSAGES = {
    en: {
      inspect: "View API request",
      days: "{n} days",
      docTitle: "Lot lookup API · RushProof",
      skip: "Skip to main content",
      title: "Lot check",
      back: "Back to Sam's Monday",
      language: "Language",
      lead: "Test a ship date in SCO. Nothing is reserved or shipped.",
      request: "Request",
      source: "Parameters from",
      specLoading: "Reading the OpenAPI file…",
      specError: "The OpenAPI file does not match the documented contract. No request was sent.",
      param_sku: "Item",
      param_warehouse: "Warehouse",
      param_as_of: "Stock as of",
      param_ship_by: "Ship-by date",
      dateHint: "A lot needs more than 21 days left at dispatch.",
      response: "Response",
      loading: "Asking SCO…",
      replacement: "Replacement lot found",
      eligible: "Eligible lot found",
      noLot: "No eligible lot for this date",
      fieldShipBy: "Ship-by date",
      fieldCutoff: "Expiry must be after",
      fieldLot: "Lot ID",
      fieldExpires: "Expires on",
      fieldQuantity: "Quantity",
      fieldDaysLeft: "Shelf life at dispatch",
      previousSame: "Same lot as for {prev}: {after} days left after {date}.",
      previousFacts: "The first lot drops from {before} to {after} days of shelf life.",
      strictNeed: "It no longer qualifies.",
      noReserve: "Read only. No stock reserved, moved or shipped.",
      receipt: "JSON receipt, as received",
      digest: "SHA-256 of the response body: {hash}",
      digestUnavailable: "SHA-256 unavailable. Try opening the local app at 127.0.0.1.",
      err400: "SCO rejected the request (HTTP 400). The previous answer is hidden.",
      err503: "SCO is unavailable (HTTP 503). The previous answer is hidden.",
      errOther: "Unexpected HTTP {code}. The previous answer is hidden.",
      errContract: "The answer does not match the documented contract, so it is not shown.",
      errNetwork: "The request failed before SCO answered. The previous answer is hidden.",
      errTimeout: "SCO did not answer within 15 seconds. The previous answer is hidden.",
      serverSays: "Server message: {text}",
    },
    "pt-BR": {
      inspect: "Ver consulta à API",
      days: "{n} dias",
      docTitle: "API de consulta de lote · RushProof",
      skip: "Pular para o conteúdo",
      title: "Conferir lote",
      back: "Voltar para a segunda do Sam",
      language: "Idioma",
      lead: "Teste a data de envio no SCO. Sem reserva nem envio.",
      request: "Pedido",
      source: "Parâmetros de",
      specLoading: "Lendo o arquivo OpenAPI…",
      specError: "O arquivo OpenAPI não corresponde ao contrato documentado. Nenhum pedido foi enviado.",
      param_sku: "Item",
      param_warehouse: "Armazém",
      param_as_of: "Estoque em",
      param_ship_by: "Data de envio",
      dateHint: "O lote precisa ter mais de 21 dias de validade no envio.",
      response: "Resposta",
      loading: "Consultando o SCO…",
      replacement: "Lote substituto encontrado",
      eligible: "Lote elegível encontrado",
      noLot: "Nenhum lote elegível para esta data",
      fieldShipBy: "Data de envio",
      fieldCutoff: "A validade deve ser posterior a",
      fieldLot: "Código do lote",
      fieldExpires: "Vencimento",
      fieldQuantity: "Quantidade",
      fieldDaysLeft: "Validade no envio",
      previousSame: "Mesmo lote de {prev}: restam {after} dias após {date}.",
      previousFacts: "A validade do primeiro lote cai de {before} para {after} dias.",
      strictNeed: "Ele fica fora da seleção.",
      noReserve: "Só consulta. Sem reserva, movimentação ou envio.",
      receipt: "Recibo JSON, como recebido",
      digest: "SHA-256 do corpo da resposta: {hash}",
      digestUnavailable: "SHA-256 indisponível. Tente abrir o aplicativo local em 127.0.0.1.",
      err400: "O SCO recusou o pedido (HTTP 400). A resposta anterior foi ocultada.",
      err503: "O SCO está indisponível (HTTP 503). A resposta anterior foi ocultada.",
      errOther: "HTTP {code} inesperado. A resposta anterior foi ocultada.",
      errContract: "A resposta não corresponde ao contrato documentado e por isso não é exibida.",
      errNetwork: "O pedido falhou antes da resposta do SCO. A resposta anterior foi ocultada.",
      errTimeout: "O SCO não respondeu em 15 segundos. A resposta anterior foi ocultada.",
      serverSays: "Mensagem do servidor: {text}",
    },
    es: {
      inspect: "Ver consulta a la API",
      days: "{n} días",
      docTitle: "API de consulta de lote · RushProof",
      skip: "Saltar al contenido",
      title: "Verificar lote",
      back: "Volver al lunes de Sam",
      language: "Idioma",
      lead: "Pruebe la fecha de envío en SCO. Sin reservas ni envíos.",
      request: "Solicitud",
      source: "Parámetros de",
      specLoading: "Leyendo el archivo OpenAPI…",
      specError: "El archivo OpenAPI no coincide con el contrato documentado. No se envió ninguna solicitud.",
      param_sku: "Artículo",
      param_warehouse: "Almacén",
      param_as_of: "Inventario al",
      param_ship_by: "Fecha de envío",
      dateHint: "Al enviar, deben quedar más de 21 días de vigencia.",
      response: "Respuesta",
      loading: "Consultando SCO…",
      replacement: "Lote de reemplazo encontrado",
      eligible: "Lote elegible encontrado",
      noLot: "Ningún lote elegible para esta fecha",
      fieldShipBy: "Fecha de envío",
      fieldCutoff: "La caducidad debe ser posterior a",
      fieldLot: "Código del lote",
      fieldExpires: "Vencimiento",
      fieldQuantity: "Cantidad",
      fieldDaysLeft: "Vigencia al envío",
      previousSame: "Mismo lote que para {prev}: quedan {after} días tras {date}.",
      previousFacts: "La vigencia del primer lote baja de {before} a {after} días.",
      strictNeed: "Ya no cumple el requisito.",
      noReserve: "Solo consulta. Sin reservas, movimientos ni envíos.",
      receipt: "Recibo JSON, tal como se recibió",
      digest: "SHA-256 del cuerpo de la respuesta: {hash}",
      digestUnavailable: "SHA-256 no disponible. Pruebe la aplicación local en 127.0.0.1.",
      err400: "SCO rechazó la solicitud (HTTP 400). La respuesta anterior está oculta.",
      err503: "SCO no está disponible (HTTP 503). La respuesta anterior está oculta.",
      errOther: "HTTP {code} inesperado. La respuesta anterior está oculta.",
      errContract: "La respuesta no coincide con el contrato documentado, por eso no se muestra.",
      errNetwork: "La solicitud falló antes de que SCO respondiera. La respuesta anterior está oculta.",
      errTimeout: "SCO no respondió en 15 segundos. La respuesta anterior está oculta.",
      serverSays: "Mensaje del servidor: {text}",
    },
    "zh-Hans": {
      inspect: "查看 API 请求",
      days: "{n} 天",
      docTitle: "批次查询 API · RushProof",
      skip: "跳到主要内容",
      title: "批次检查",
      back: "返回 Sam 的周一",
      language: "语言",
      lead: "在 SCO 中试选发货日期。只读查询，不会预留或发货。",
      request: "请求",
      source: "参数来源",
      specLoading: "正在读取 OpenAPI 文件…",
      specError: "OpenAPI 文件与记录的契约不符。未发送任何请求。",
      param_sku: "物料",
      param_warehouse: "仓库",
      param_as_of: "库存日期",
      param_ship_by: "发货日期",
      dateHint: "发货时剩余保质期须超过 21 天。",
      response: "响应",
      loading: "正在查询 SCO…",
      replacement: "已找到替代批次",
      eligible: "找到合格批次",
      noLot: "该日期没有合格批次",
      fieldShipBy: "发货日期",
      fieldCutoff: "到期日须晚于",
      fieldLot: "批次编号",
      fieldExpires: "到期日",
      fieldQuantity: "数量",
      fieldDaysLeft: "发货时剩余天数",
      previousSame: "与 {prev} 相同的批次：{date} 之后还剩 {after} 天。",
      previousFacts: "首个批次的剩余保质期从 {before} 天降至 {after} 天。",
      strictNeed: "该批次已不符合要求。",
      noReserve: "只读查询。不会预留、移动或发出任何库存。",
      receipt: "JSON 回执（按收到的原样）",
      digest: "响应正文的 SHA-256：{hash}",
      digestUnavailable: "无法计算 SHA-256。请尝试通过 127.0.0.1 打开本地应用。",
      err400: "SCO 拒绝了该请求（HTTP 400）。上一个响应已隐藏。",
      err503: "SCO 不可用（HTTP 503）。上一个响应已隐藏。",
      errOther: "意外的 HTTP {code}。上一个响应已隐藏。",
      errContract: "响应与记录的契约不符，因此不显示。",
      errNetwork: "请求在 SCO 应答前失败。上一个响应已隐藏。",
      errTimeout: "SCO 在 15 秒内未应答。上一个响应已隐藏。",
      serverSays: "服务器消息：{text}",
    },
  };

  const page = globalThis.document;
  const els = {
    language: page.getElementById("ld-language"),
    specStatus: page.getElementById("ld-spec-status"),
    params: page.getElementById("ld-params"),
    url: page.getElementById("ld-url"),
    card: page.getElementById("ld-response-card"),
    live: page.getElementById("ld-live"),
    error: page.getElementById("ld-error"),
    result: page.getElementById("ld-result"),
    verdict: page.getElementById("ld-verdict"),
    fields: page.getElementById("ld-fields"),
    previous: page.getElementById("ld-previous"),
    json: page.getElementById("ld-json"),
    digest: page.getElementById("ld-digest"),
  };
  if (Object.values(els).some((element) => !element)) return;

  const state = {
    language: readLanguage(),
    specStatus: "loading",
    params: null,
    selection: {},
    view: { kind: "idle" },
    evidence: new Map(),
    inFlight: false,
  };

  function readLanguage() {
    try {
      const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
      if (LANGUAGES.includes(saved)) return saved;
    } catch {
      // Storage can be blocked by browser settings. English is always available.
    }
    return "en";
  }

  function saveLanguage(language) {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, language);
    } catch {
      // The choice still applies to this page when storage is blocked.
    }
  }

  function t(key, values) {
    const table = MESSAGES[state.language] || MESSAGES.en;
    const sentence = Object.hasOwn(table, key) ? table[key] : MESSAGES.en[key] || key;
    if (!values) return sentence;
    return sentence.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (token, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : token);
  }

  function civilDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
  }

  function addDays(value, days) {
    const date = civilDate(value);
    if (!date) return null;
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function daysBetween(from, to) {
    const start = civilDate(from);
    const end = civilDate(to);
    return start && end ? Math.round((end.getTime() - start.getTime()) / DAY_MS) : null;
  }

  function formatNumber(value) {
    try {
      return new Intl.NumberFormat(state.language).format(value);
    } catch {
      return String(value);
    }
  }

  function readSpec(doc) {
    const list = doc?.paths?.[LOT_PATH]?.get?.parameters;
    if (!Array.isArray(list) || list.length !== ORDER.length) return null;
    const found = new Map();
    for (const item of list) {
      if (!item || typeof item !== "object" || !ORDER.includes(item.name) || found.has(item.name)) return null;
      if (item.in !== "query") return null;
      const schema = item.schema;
      if (!schema || schema.type !== "string" || !Array.isArray(schema.enum) || schema.enum.length === 0) return null;
      const values = schema.enum;
      const clean = values.every((value) =>
        typeof value === "string" && value.length > 0 && value.length <= 80 && value.trim() === value);
      if (!clean || new Set(values).size !== values.length) return null;
      const example = item.example !== undefined ? item.example : schema.example;
      if (typeof example !== "string" || !values.includes(example)) return null;
      if ((item.name === "as_of" || item.name === "ship_by") && !values.every((value) => civilDate(value))) return null;
      found.set(item.name, { values: values.slice(), example });
    }
    return found.size === ORDER.length ? found : null;
  }

  function currentQuery() {
    if (!state.params) return null;
    const query = {};
    for (const name of ORDER) {
      const value = state.selection[name];
      if (!state.params.get(name).values.includes(value)) return null;
      query[name] = value;
    }
    return query;
  }

  function toSearch(query) {
    return new URLSearchParams(ORDER.map((name) => [name, query[name]])).toString();
  }

  function validAnswer(body, query) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    if (ORDER.some((name) => body[name] !== query[name])) return false;
    const cutoff = addDays(query.ship_by, STRICT_DAYS);
    if (!cutoff || body.cutoff_exclusive !== cutoff) return false;
    if (body.status === "no_eligible_lot") {
      return body.lot_id === null && body.expires_on === null && body.quantity === null;
    }
    return body.status === "eligible"
      && typeof body.lot_id === "string" && body.lot_id.trim() !== ""
      && civilDate(body.expires_on) !== null && body.expires_on > cutoff
      && typeof body.quantity === "number" && Number.isSafeInteger(body.quantity) && body.quantity > 0;
  }

  function identity(query) {
    return [query.sku, query.warehouse, query.as_of].join("\u0000");
  }

  function remember(query, body) {
    const key = identity(query);
    if (!state.evidence.has(key)) state.evidence.set(key, new Map());
    state.evidence.get(key).set(query.ship_by, {
      status: body.status, lot_id: body.lot_id, expires_on: body.expires_on,
    });
  }

  // The earlier ship-by date with a verified eligible lot. Shown only on a later date.
  function previousEvidence(query) {
    const byDate = state.evidence.get(identity(query));
    if (!byDate) return null;
    let best = null;
    for (const [shipBy, record] of byDate) {
      if (shipBy < query.ship_by && record.status === "eligible" && (!best || shipBy > best.ship_by)) {
        best = { ship_by: shipBy, lot_id: record.lot_id, expires_on: record.expires_on };
      }
    }
    return best;
  }

  function serverMessage(text) {
    try {
      const body = JSON.parse(text);
      const message = body && typeof body.error === "string" ? body.error.trim() : "";
      return message.slice(0, 200);
    } catch {
      return "";
    }
  }

  async function digestOf(text) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || typeof globalThis.TextEncoder !== "function") return null;
    try {
      const bytes = await subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    } catch {
      return null;
    }
  }

  function errorView(key, values, serverText) {
    return { kind: "error", key, values: values || {}, serverText: serverText || "" };
  }

  function applyTexts() {
    page.documentElement.lang = state.language;
    page.title = t("docTitle");
    for (const element of page.querySelectorAll("[data-t]")) {
      const value = t(element.getAttribute("data-t"));
      if (element.textContent !== value) element.textContent = value;
    }
    if (els.language.value !== state.language) els.language.value = state.language;
  }

  function renderSpecStatus() {
    const value = state.specStatus === "loading" ? t("specLoading")
      : state.specStatus === "error" ? t("specError") : "";
    if (els.specStatus.textContent !== value) els.specStatus.textContent = value;
  }

  function renderParams() {
    els.params.replaceChildren();
    if (!state.params) return;
    for (const name of ORDER) {
      const entry = state.params.get(name);
      const term = page.createElement("dt");
      term.id = "ld-param-" + name;
      const label = page.createElement("span");
      label.textContent = t("param_" + name);
      term.append(label);
      const detail = page.createElement("dd");
      if (entry.values.length === 1) {
        const value = page.createElement("span");
        value.className = "ld-value";
        value.textContent = entry.values[0];
        detail.append(value);
      } else {
        const group = page.createElement("div");
        group.className = "ld-toggle";
        group.setAttribute("role", "group");
        group.setAttribute("aria-labelledby", term.id);
        for (const option of entry.values) {
          const button = page.createElement("button");
          button.type = "button";
          button.className = "ld-choice";
          button.dataset.param = name;
          button.dataset.value = option;
          button.setAttribute("aria-pressed", String(state.selection[name] === option));
          button.textContent = option;
          group.append(button);
        }
        detail.append(group);
        if (name === "ship_by") {
          const hint = page.createElement("p");
          hint.className = "ld-hint";
          hint.textContent = t("dateHint");
          detail.append(hint);
        }
      }
      els.params.append(term, detail);
    }
  }

  function addField(labelKey, value, asCode) {
    const term = page.createElement("dt");
    term.textContent = t(labelKey);
    const detail = page.createElement("dd");
    const content = page.createElement(asCode ? "code" : "span");
    content.textContent = value;
    detail.append(content);
    els.fields.append(term, detail);
  }

  function renderResult(view) {
    const { query, body } = view;
    els.verdict.textContent = body.status === "eligible" ? t("eligible") : t("noLot");
    els.verdict.dataset.status = body.status;
    els.fields.replaceChildren();

    if (body.status === "eligible") {
      addField("fieldDaysLeft", t("days", {n: daysBetween(query.ship_by, body.expires_on)}), false);
      addField("fieldExpires", body.expires_on, false);
      addField("fieldQuantity", formatNumber(body.quantity), false);
      const shortId = body.lot_id.length > 12 ? body.lot_id.slice(0, 8) + "…" : body.lot_id;
      addField("fieldLot", shortId, true);
    }

    addField("fieldCutoff", body.cutoff_exclusive, false);
    const previous = previousEvidence(query);
    if (previous) {
      const before = daysBetween(previous.ship_by, previous.expires_on);
      const after = daysBetween(query.ship_by, previous.expires_on);
      let sentence;
      if (body.status === "eligible" && body.lot_id === previous.lot_id) {
        sentence = t("previousSame", { prev: previous.ship_by, date: query.ship_by, after });
      } else {
        if (body.status === "eligible") els.verdict.textContent = t("replacement");
        sentence = t("previousFacts", {
          lot: previous.lot_id, prev: previous.ship_by, date: query.ship_by, before, after,
        });
        if (after !== null && after <= STRICT_DAYS) sentence += " " + t("strictNeed");
      }
      els.previous.textContent = sentence;
      els.previous.hidden = false;
    } else {
      els.previous.textContent = "";
      els.previous.hidden = true;
    }

    if (els.json.textContent !== view.raw) els.json.textContent = view.raw;
    if (view.digest || view.digestUnavailable) {
      els.digest.textContent = view.digest ? t("digest", { hash: view.digest }) : t("digestUnavailable");
      els.digest.hidden = false;
    } else {
      els.digest.textContent = "";
      els.digest.hidden = true;
    }
  }

  function render() {
    const view = state.view;
    const query = currentQuery();
    els.url.textContent = query ? LOT_PATH + "?" + toSearch(query) : LOT_PATH;
    els.card.setAttribute("aria-busy", view.kind === "loading" ? "true" : "false");
    els.result.hidden = view.kind !== "result";
    els.error.hidden = view.kind !== "error";

    let live = "";
    if (view.kind === "loading") live = t("loading");
    if (view.kind === "error") {
      const suffix = view.serverText ? " " + t("serverSays", { text: view.serverText }) : "";
      els.error.textContent = t(view.key, view.values) + suffix;
    } else {
      els.error.textContent = "";
    }
    if (view.kind === "result") {
      renderResult(view);
      live = els.verdict.textContent + " · " + view.query.ship_by;
    }
    els.live.classList.toggle("ld-sr", view.kind === "result");
    if (view.kind === "result" && !els.previous.hidden) live += ". " + els.previous.textContent;
    if (els.live.textContent !== live) els.live.textContent = live;
  }

  function classify(status, text, query) {
    if (status === 200) {
      const body = JSON.parse(text);
      if (!validAnswer(body, query)) return errorView("errContract");
      remember(query, body);
      return { kind: "result", query, body, raw: text, digest: null };
    }
    const message = serverMessage(text);
    if (status === 400) return errorView("err400", null, message);
    if (status === 503) return errorView("err503", null, message);
    return errorView("errOther", { code: String(status) }, message);
  }

  async function lookup(query, key) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response, text;
    try {
      response = await fetch(LOT_PATH + "?" + key, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      text = await response.text();
    } catch {
      return errorView(controller.signal.aborted ? "errTimeout" : "errNetwork");
    } finally {
      clearTimeout(timer);
    }
    try {
      return classify(response.status, text, query);
    } catch {
      return errorView("errContract");
    }
  }

  async function send() {
    let query = currentQuery();
    state.view = query ? { kind: "loading", query } : { kind: "idle" };
    render();
    // Aborting fetch does not stop the SCO command. The current selection
    // is our only pending request, so an A → B → A switch reuses A.
    if (!query || state.inFlight) return;
    state.inFlight = true;
    try {
      while (query) {
        const key = toSearch(query);
        const outcome = await lookup(query, key);
        query = currentQuery();
        if (query && toSearch(query) !== key) continue;
        state.view = query ? outcome : { kind: "idle" };
        break;
      }
    } catch {
      state.view = errorView("errContract");
    } finally {
      state.inFlight = false;
    }
    const shown = state.view;
    render();
    if (shown.kind === "result") {
      const hash = await digestOf(shown.raw);
      // A subsequent selection may have finished while hashing this receipt.
      if (state.view === shown) {
        shown.digest = hash;
        shown.digestUnavailable = !hash;
        render();
      }
    }
  }

  function onChoice(event) {
    const button = event.target instanceof Element ? event.target.closest("button[data-param]") : null;
    if (!button || !state.params) return;
    const name = button.dataset.param;
    const value = button.dataset.value;
    if (!ORDER.includes(name) || !state.params.get(name).values.includes(value)) return;
    state.selection[name] = value;
    for (const other of els.params.querySelectorAll("button[data-param]")) {
      if (other.dataset.param === name) other.setAttribute("aria-pressed", String(other.dataset.value === value));
    }
    send();
  }

  function onLanguage() {
    const next = els.language.value;
    if (!LANGUAGES.includes(next)) return;
    state.language = next;
    saveLanguage(next);
    applyTexts();
    renderSpecStatus();
    renderParams();
    render();
  }

  async function init() {
    page.documentElement.dataset.rpTheme = matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "day";
    try {
      const theme = localStorage.getItem("rushproof-theme");
      if (theme === "night" || theme === "day") page.documentElement.dataset.rpTheme = theme;
    } catch {
      // Without storage, follow the system preference.
    }
    applyTexts();
    renderSpecStatus();
    render();
    els.language.addEventListener("change", onLanguage);
    els.params.addEventListener("click", onChoice);

    let spec = null;
    const specController = new AbortController();
    const timeout = setTimeout(() => specController.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(SPEC_URL, {
        signal: specController.signal,
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      spec = response.ok ? readSpec(JSON.parse(await response.text())) : null;
    } catch {
      spec = null;
    } finally {
      clearTimeout(timeout);
    }
    if (!spec) {
      state.specStatus = "error";
      renderSpecStatus();
      return;
    }
    state.params = spec;
    for (const name of ORDER) state.selection[name] = spec.get(name).example;
    state.specStatus = "ok";
    renderSpecStatus();
    renderParams();
    render();
    send();
  }

  init();
})();
