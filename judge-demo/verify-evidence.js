/* RushProof Browser Integrity Check (Neon, IS50).
 * Verifies exact raw-byte SHA-256 of the fixed published JSON artifacts against
 * ./verify-manifest.json (schema: rushproof.judge-integrity.v1) on user click only.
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
  const HEX64_RE = /^[0-9a-f]{64}$/;
  const TIMEOUT_MS = 8000;

  const COPY = Object.freeze({
    en: Object.freeze({
      btnIdle: "Verify published evidence",
      btnBusy: "Checking {count} files…",
      pendingTitle: "Checking SHA-256 of all {count} published files…",
      verifiedTitle: "Integrity verified: {count} of {count} published files match this version's manifest.",
      mismatchTitle: "Verification failed (inconclusive): file digest mismatch.",
      inconclusiveTitle: "Verification inconclusive: could not confirm all {count} files.",
      scopeNote: "Local SHA-256 check against this version's manifest only. Not a signature, live SCO run, physical lot confirmation, or allocation recomputation. No operational effect.",
      detailsSummary: "Inspect checked files and SHA-256 digests",
      reasonTimeout: "Timed out waiting for a published file.",
      reasonCrypto: "Browser Web Crypto SHA-256 is unavailable in this context.",
      reasonManifest: "Manifest verify-manifest.json is missing, unreadable, or invalid.",
      reasonFetch: "One or more published files could not be fetched.",
      reasonMismatch: "At least one file's SHA-256 differs from the manifest; no partial pass is granted.",
      fileMatch: "Match · {short}",
      fileMismatch: "Mismatch · got {short}",
      fileMissing: "Unavailable ({reason})",
    }),
    "pt-BR": Object.freeze({
      btnIdle: "Verificar evidência publicada",
      btnBusy: "Verificando {count} arquivos…",
      pendingTitle: "Verificando SHA-256 dos {count} arquivos publicados…",
      verifiedTitle: "Integridade conferida: {count} de {count} arquivos publicados batem com o manifesto desta versão.",
      mismatchTitle: "Verificação falhou (inconclusiva): divergência de SHA-256.",
      inconclusiveTitle: "Verificação inconclusiva: não foi possível confirmar todos os {count} arquivos.",
      scopeNote: "Checagem local de SHA-256 apenas contra o manifesto desta versão. Não é assinatura, execução do SCO, confirmação física nem recálculo de alocação. Sem efeito operacional.",
      detailsSummary: "Inspecionar arquivos conferidos e digests SHA-256",
      reasonTimeout: "Tempo esgotado ao aguardar um arquivo publicado.",
      reasonCrypto: "Web Crypto SHA-256 indisponível neste contexto do navegador.",
      reasonManifest: "O manifesto verify-manifest.json está ausente, ilegível ou inválido.",
      reasonFetch: "Um ou mais arquivos publicados não puderam ser lidos.",
      reasonMismatch: "Pelo menos um arquivo diverge do manifesto; nenhum sucesso parcial é concedido.",
      fileMatch: "Confere · {short}",
      fileMismatch: "Diverge · obtido {short}",
      fileMissing: "Indisponível ({reason})",
    }),
    es: Object.freeze({
      btnIdle: "Verificar evidencia publicada",
      btnBusy: "Verificando {count} archivos…",
      pendingTitle: "Verificando SHA-256 de los {count} archivos publicados…",
      verifiedTitle: "Integridad verificada: {count} de {count} archivos publicados coinciden con el manifiesto de esta versión.",
      mismatchTitle: "Verificación fallida (no concluyente): divergencia de SHA-256.",
      inconclusiveTitle: "Verificación no concluyente: no se pudieron confirmar los {count} archivos.",
      scopeNote: "Comprobación local de SHA-256 solo frente al manifiesto de esta versión. No es firma, ejecución de SCO, confirmación física ni recálculo de asignación. Sin efecto operativo.",
      detailsSummary: "Inspeccionar archivos verificados y resúmenes SHA-256",
      reasonTimeout: "Tiempo agotado al esperar un archivo publicado.",
      reasonCrypto: "Web Crypto SHA-256 no está disponible en este contexto del navegador.",
      reasonManifest: "El manifiesto verify-manifest.json falta, no se puede leer o no es válido.",
      reasonFetch: "No se pudieron obtener uno o más archivos publicados.",
      reasonMismatch: "Al menos un archivo difiere del manifiesto; nunca se otorga éxito parcial.",
      fileMatch: "Coincide · {short}",
      fileMismatch: "Difiere · obtenido {short}",
      fileMissing: "No disponible ({reason})",
    }),
    "zh-Hans": Object.freeze({
      btnIdle: "核验已发布证据",
      btnBusy: "正在核验 {count} 个文件…",
      pendingTitle: "正在核验全部 {count} 个已发布文件的 SHA-256…",
      verifiedTitle: "完整性已核验：全部 {count} 个已发布文件均与本版本清单一致。",
      mismatchTitle: "核验未通过（结果不确定）：文件 SHA-256 不一致。",
      inconclusiveTitle: "核验结果不确定：无法确认全部 {count} 个文件。",
      scopeNote: "仅对照本版本清单做本地 SHA-256 核验，并非数字签名、SCO 实时运行、实物效期确认或分配重算，无任何业务变更。",
      detailsSummary: "查看已核验文件与 SHA-256 摘要",
      reasonTimeout: "等待已发布文件响应超时。",
      reasonCrypto: "当前浏览器环境不可用 Web Crypto SHA-256。",
      reasonManifest: "清单 verify-manifest.json 缺失、无法读取或格式无效。",
      reasonFetch: "一个或多个已发布文件无法读取。",
      reasonMismatch: "至少一个文件的 SHA-256 与清单不符；不给予部分通过。",
      fileMatch: "一致 · {short}",
      fileMismatch: "不符 · 实际 {short}",
      fileMissing: "不可用（{reason}）",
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
      if (!Object.hasOwn(data.files, rel) || typeof val !== "string" || !HEX64_RE.test(val)) return null;
      expected[rel] = val;
    }
    return expected;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function init() {
    const btn = document.getElementById("verify-evidence-btn");
    const panel = document.getElementById("verify-evidence-panel");
    if (!btn || !panel) return;

    let locale = readLocale();
    let running = false;
    let state = { kind: "idle", reasonKey: "", items: [] };

    function t(key, vars) {
      const dict = COPY[locale] || COPY.en;
      const tpl = dict[key] || COPY.en[key] || key;
      const values = { count: FIXED_PATHS.length, ...vars };
      return tpl.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
    }

    function render() {
      btn.textContent = running ? t("btnBusy") : t("btnIdle");
      // Native disabled drops keyboard focus. runCheck blocks duplicate activations.
      if (running) btn.setAttribute("aria-disabled", "true");
      else btn.removeAttribute("aria-disabled");
      btn.setAttribute("aria-busy", running ? "true" : "false");

      if (state.kind === "idle") {
        panel.hidden = true;
        panel.replaceChildren();
        return;
      }

      panel.hidden = false;
      panel.setAttribute("data-state", state.kind);
      panel.setAttribute("role", state.kind === "mismatch" || state.kind === "inconclusive" ? "alert" : "status");
      panel.replaceChildren();

      const titleKey = state.kind === "pending"
        ? "pendingTitle"
        : (state.kind === "verified" ? "verifiedTitle" : (state.kind === "mismatch" ? "mismatchTitle" : "inconclusiveTitle"));
      const head = el("div", "ve-head");
      head.append(el("p", "ve-status", t(titleKey)));
      panel.append(head);

      if (state.reasonKey) {
        panel.append(el("p", "ve-detail", t(state.reasonKey)));
      }
      panel.append(el("p", "ve-scope", t("scopeNote")));

      if (state.items.length > 0) {
        const details = el("details", "ve-details");
        if (state.kind === "mismatch" || state.kind === "inconclusive") details.open = true;
        details.append(el("summary", "ve-summary", t("detailsSummary")));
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
      running = true;
      state = { kind: "pending", reasonKey: "", items: [] };
      render();

      if (!globalThis.crypto || !globalThis.crypto.subtle || typeof globalThis.crypto.subtle.digest !== "function") {
        running = false;
        state = { kind: "inconclusive", reasonKey: "reasonCrypto", items: [] };
        render();
        return;
      }

      const controller = typeof AbortController === "function" ? new AbortController() : null;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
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
          state = { kind: "inconclusive", reasonKey: "reasonManifest", items: [] };
          return;
        }
        const manifestJson = await manifestResp.json().catch(() => null);
        const expectedMap = parseManifest(manifestJson);
        if (!expectedMap) {
          state = { kind: "inconclusive", reasonKey: "reasonManifest", items: [] };
          return;
        }

        // One request per fixed hardcoded path; never fetch URLs from the manifest.
        const items = await Promise.all(FIXED_PATHS.map(async (rel) => {
          try {
            const resp = await fetch(`./${rel}`, fetchOpts);
            if (!resp.ok) {
              return { path: rel, ok: false, computed: "", error: `HTTP ${resp.status}` };
            }
            const buf = await resp.arrayBuffer();
            const digestBuf = await globalThis.crypto.subtle.digest("SHA-256", buf);
            const computed = bytesToHex(digestBuf);
            return { path: rel, ok: computed === expectedMap[rel], computed, error: "" };
          } catch (err) {
            return { path: rel, ok: false, computed: "", error: err && err.name === "AbortError" ? "timeout" : "fetch" };
          }
        }));

        if (timedOut) {
          state = { kind: "inconclusive", reasonKey: "reasonTimeout", items };
        } else if (items.every((it) => it.ok) && items.length === FIXED_PATHS.length) {
          state = { kind: "verified", reasonKey: "", items };
        } else if (items.some((it) => !it.ok && it.computed)) {
          state = { kind: "mismatch", reasonKey: "reasonMismatch", items };
        } else {
          state = { kind: "inconclusive", reasonKey: "reasonFetch", items };
        }
      } catch (err) {
        state = {
          kind: "inconclusive",
          reasonKey: timedOut || (err && err.name === "AbortError") ? "reasonTimeout" : "reasonManifest",
          items: [],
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
})();
