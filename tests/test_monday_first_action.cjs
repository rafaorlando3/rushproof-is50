"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");
const { test } = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const OPERATOR_DIR = path.join(ROOT, "operator");
const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const MIME = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
});

function buildFixture(actionOverrides = {}) {
  return {
    as_of: "2026-12-11",
    snapshot_sha256: "b".repeat(64),
    assumed_life_days: 60,
    waterfall: {
      total: 389,
      served_today: 95,
      lost_expiry: 192,
      lost_competition: 102,
      recoverable_inbound: 271,
      net_on_time: 366,
    },
    actions: [
      {
        kind: "confirm_lot",
        target: "a91f55ee-528e-43a5-9dfc-97b445ea05e6",
        shipment_ids: ["a91f55ee-528e-43a5-9dfc-97b445ea05e6"],
        supplier_id: "SUP-0005",
        supplier_name: "Prairie Crunch Snacks",
        eta: "2026-12-11",
        skus: ["PART001"],
        case: "/?case=5dd8951b-60b0-4d25-847c-741a3a5fadbe",
        simulated_baskets_using_shipment: 12,
        ...actionOverrides,
      },
      {
        kind: "confirm_lot",
        target: "a91f55ee-528e-43a5-9dfc-97b445ea05e6",
        shipment_ids: ["a91f55ee-528e-43a5-9dfc-97b445ea05e6"],
        supplier_id: "SUP-0005",
        supplier_name: "Prairie Crunch Snacks",
        eta: "2026-12-11",
        skus: ["PART001"],
        case: "/?case=99a1cc00-1111-4444-8888-000000000002",
      },
    ],
    inbound: [
      {
        shipment_id: "a91f55ee-528e-43a5-9dfc-97b445ea05e6",
        supplier_id: "SUP-0005",
        supplier_name: "Prairie Crunch Snacks",
        sku: "PART001",
        quantity: 117,
        baskets_waiting: 99,
        eta: "2026-12-11",
        eta_p50: "2026-12-11",
        eta_p90: "2026-12-14",
        ship_by: "2026-12-22",
        p_on_time: 0.99,
        on_time: 153,
        eligible: 267,
        rate_low: 0.51,
        rate_high: 0.63,
        shelf_life_verified: false,
      },
    ],
    critical_parts: [],
    expiry_cliff: [],
    already_ineligible: 0,
    shelf_life_sensitivity: [],
    sensitivity: [],
    customers_at_risk: [],
  };
}

function startServer(getFixture) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/api/monday") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(getFixture()));
        return;
      }
      if (url.pathname === "/api/monday/groups") {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ status: "not_configured" }));
        return;
      }
      const rel = url.pathname === "/" ? "monday.html" : url.pathname.replace(/^\/+/, "");
      const filePath = path.join(OPERATOR_DIR, rel);
      if (filePath.startsWith(OPERATOR_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        res.end(fs.readFileSync(filePath));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function withCdp(fn) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rp-monday-brief-"));
  const chrome = spawn(CHROME_PATH, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  const closed = new Promise((resolve) => chrome.once("close", resolve));
  let wsUrl;
  try {
    wsUrl = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("Timed out waiting for Chrome DevTools")), 10000);
      chrome.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      chrome.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited early (${code}): ${buf}`));
      });
    });

    const pages = await fetch(wsUrl.replace("ws://", "http://").replace(/\/devtools\/browser\/.*/, "/json/list")).then((r) => r.json());
    const pageWsUrl = pages.find((p) => p.type === "page").webSocketDebuggerUrl;
    const ws = new WebSocket(pageWsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (ev) => {
      const data = JSON.parse(ev.data);
      if (data.id && pending.has(data.id)) {
        const { resolve, reject } = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) reject(new Error(data.error.message));
        else resolve(data.result);
      }
    });

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

    const evalJs = async (expression) => {
      const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      }
      return res.result.value;
    };

    try {
      await send("Page.enable");
      await send("Runtime.enable");
      await fn({ send, evalJs });
    } finally {
      ws.close();
    }
  } finally {
    // Wait for the isolated browser to exit before removing its profile. A cache writer can finish last.
    chrome.kill("SIGKILL");
    await closed;
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("first-action Monday brief renders supplier/shipment, simulated order uses, unverified expiry guidance, 4 locales, and clean 320/390px layout", {
  skip: !fs.existsSync(CHROME_PATH) ? "Headless Chrome not installed" : false,
}, async () => {
  let currentFixture = buildFixture();
  const { server, baseUrl } = await startServer(() => currentFixture);
  try {
    await withCdp(async ({ send, evalJs }) => {
      for (const width of [320, 390]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 2, mobile: true });
        await send("Page.navigate", { url: `${baseUrl}/monday.html` });
        await evalJs(`new Promise((resolve, reject) => {
          const deadline = Date.now() + 5000;
          (function poll() {
            // The draft and the four cards load independently. Focus only after
            // both have mounted so a later card cannot move the focused CTA.
            if (document.querySelector(".mp-brief-list") && document.querySelector("#rp-sam .sm-card--hero")) {
              document.fonts.ready.then(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
              return;
            }
            if (Date.now() > deadline) return reject(new Error("Timed out waiting for .mp-brief-list"));
            setTimeout(poll, 30);
          })();
        })`);

        const snap = await evalJs(`(async () => {
          const card = document.getElementById("monday-actions-card");
          const ctas = card.querySelectorAll(".mp-primary-cta-row .btn-primary");
          const cta = ctas[0];
          const externalLinks = [...card.querySelectorAll("a[href]")].filter((a) => /^https?:\\/\\//i.test(a.getAttribute("href") || ""));
          const rows = [...card.querySelectorAll(".mp-brief-row")].map((r) => ({
            label: r.querySelector(".mp-brief-label")?.textContent || "",
            value: r.querySelector(".mp-brief-value")?.textContent || "",
          }));
          cta.focus();
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const rect = cta.getBoundingClientRect();
          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            ctaCount: ctas.length,
            ctaHref: cta.getAttribute("href"),
            ctaHeight: rect.height,
            ctaTop: rect.top,
            ctaFocused: document.activeElement === cta,
            externalCount: externalLinks.length,
            rows,
          };
        })()`);

        assert.ok(snap.scrollWidth <= snap.innerWidth, `Horizontal overflow at ${width}px: ${snap.scrollWidth} > ${snap.innerWidth}`);
        assert.equal(snap.ctaCount, 1, "Must keep exactly one primary CTA");
        assert.equal(snap.externalCount, 0, "Must not add external links");
        assert.equal(snap.ctaHref, "/?case=5dd8951b-60b0-4d25-847c-741a3a5fadbe&from=monday");
        assert.ok(snap.ctaHeight >= 44, `Primary CTA height < 44px at ${width}px: ${snap.ctaHeight}`);
        assert.ok(snap.ctaTop < 640, `Focused primary CTA below the visible area at ${width}px: ${snap.ctaTop}`);
        assert.equal(snap.ctaFocused, true, "Primary CTA must be keyboard focusable");
        assert.equal(snap.rows.length, 2);
        const orderDetail = await evalJs(`(() => {
          const details = document.querySelector(".mp-linked");
          const summary = details.querySelector("summary");
          const node = details.querySelector(".mp-brief-value");
          const initialHeight = details.offsetHeight;
          const initiallyClosed = !details.open && !node.checkVisibility();
          summary.click();
          const afterOpen = details.open && node.checkVisibility() && details.offsetHeight > initialHeight;
          const value = node.textContent;
          summary.click();
          return { initiallyClosed, afterOpen, value, closedAgain: !details.open && details.offsetHeight === initialHeight };
        })()`);
        assert.ok(orderDetail.initiallyClosed && orderDetail.afterOpen && orderDetail.closedAgain, JSON.stringify(orderDetail));
        assert.match(snap.rows[0].value, /Prairie Crunch Snacks.*a91f55ee.*PART001/);
        assert.match(orderDetail.value, /5dd8951b.*12.*simulation/i);
        assert.doesNotMatch(orderDetail.value, /99 baskets/);
        assert.match(snap.rows[1].value, /Not in shipment record/i);
        assert.doesNotMatch(snap.rows[1].value, /202[6-9]-\d{2}-\d{2}/, "Must never infer an expiry date");
      }

      // Check all 4 locales preserve localized labels and simulation framing
      const localeExpectations = [
        ["en", /Supplier & shipment/, /simulation/i, /Not in shipment record/],
        ["pt-BR", /Fornecedor e remessa/, /simula/i, /Não consta na remessa/],
        ["es", /Proveedor y envío/, /simulaci/i, /No consta en el envío/],
        ["zh-Hans", /供应商与货单/, /模拟/, /货单未提供保质期/],
      ];
      for (const [locale, labelRe, simRe, expiryRe] of localeExpectations) {
        const res = await evalJs(`(() => {
          window.HolidayRushLanguage.setLanguage(${JSON.stringify(locale)});
          const rows = [...document.querySelectorAll(".mp-brief-row")].map((r) => ({
            label: r.querySelector(".mp-brief-label")?.textContent || "",
            value: r.querySelector(".mp-brief-value")?.textContent || "",
          }));
          return { rows, linked: document.querySelector(".mp-linked .mp-brief-value").textContent, href: document.querySelector(".mp-primary-cta-row .btn-primary")?.getAttribute("href") };
        })()`);
        assert.match(res.rows[0].label, labelRe, `Locale ${locale} shipment label`);
        assert.match(res.linked, simRe, `Locale ${locale} simulation framing`);
        assert.match(res.rows[1].value, expiryRe, `Locale ${locale} unverified expiry guidance`);
        assert.equal(res.href, "/?case=5dd8951b-60b0-4d25-847c-741a3a5fadbe&from=monday");
      }

      // Verify explicit verified expiry renders ONLY when shelf_life_verified === true
      currentFixture = buildFixture({ shelf_life_verified: true, lot_expiry: "2027-02-09" });
      await send("Page.navigate", { url: `${baseUrl}/monday.html` });
      await evalJs(`new Promise((resolve) => setTimeout(resolve, 250))`);
      const verifiedExpiry = await evalJs(`(() => {
        window.HolidayRushLanguage.setLanguage("en");
        return document.querySelectorAll(".mp-brief-row .mp-brief-value")[1]?.textContent || "";
      })()`);
      assert.match(verifiedExpiry, /Verified lot expiry:/);

      // Verify unverified flag refuses to treat lot_expiry as verified
      currentFixture = buildFixture({ shelf_life_verified: false, lot_expiry: "2027-02-09" });
      await send("Page.navigate", { url: `${baseUrl}/monday.html` });
      await evalJs(`new Promise((resolve) => setTimeout(resolve, 250))`);
      const unverifiedExpiry = await evalJs(`(() => {
        window.HolidayRushLanguage.setLanguage("en");
        return document.querySelectorAll(".mp-brief-row .mp-brief-value")[1]?.textContent || "";
      })()`);
      assert.match(unverifiedExpiry, /Not in shipment record/);

      currentFixture = buildFixture({ required_expiry_after: "2027-01-05" });
      await send("Page.navigate", { url: `${baseUrl}/monday.html` });
      await evalJs(`new Promise((resolve) => setTimeout(resolve, 250))`);
      const requiredExpiry = await evalJs(`(() => {
        window.HolidayRushLanguage.setLanguage("en");
        return document.querySelectorAll(".mp-brief-row .mp-brief-value")[1]?.textContent || "";
      })()`);
      assert.match(requiredExpiry, /This order requires expiry after Jan 5\. Verify on arrival\./);
      assert.doesNotMatch(requiredExpiry, /Verified lot expiry/);
    });
  } finally {
    server.close();
  }
});

test("IS50-REMESSA-2131: primary/sibling action copy distinguishes guided examples from simulation uses, scopes expiry to example order, and marks inboundBrief as shown (4 locales)", async () => {
  const messagesSrc = fs.readFileSync(path.join(OPERATOR_DIR, "messages.js"), "utf8");
  const langSrc = fs.readFileSync(path.join(OPERATOR_DIR, "language.js"), "utf8");
  const chartsSrc = fs.readFileSync(path.join(OPERATOR_DIR, "monday-charts.js"), "utf8");
  const mondaySrc = fs.readFileSync(path.join(OPERATOR_DIR, "monday.js"), "utf8");

  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.className = "";
      this.id = "";
      this.hidden = false;
      this.value = "";
      this.open = false;
      this.href = "";
      this.listeners = new Map();
      this._text = "";
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => set.add(c));
          this.className = [...set].join(" ");
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => set.delete(c));
          this.className = [...set].join(" ");
        },
        toggle: (c, force) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const next = force === undefined ? !set.has(c) : Boolean(force);
          if (next) set.add(c);
          else set.delete(c);
          this.className = [...set].join(" ");
          return next;
        },
        contains: (c) => this.className.split(/\s+/).includes(c),
      };
    }
    get textContent() {
      if (!this.children.length) return this._text;
      return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
    }
    set textContent(v) {
      this.children = [];
      this._text = v === null || v === undefined ? "" : String(v);
    }
    append(...items) {
      for (const item of items) if (item !== null && item !== undefined) this.children.push(item);
    }
    replaceChildren(...items) {
      this.children = [];
      this._text = "";
      this.append(...items);
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === "id") this.id = String(v);
      if (k === "class") this.className = String(v);
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      for (const fn of this.listeners.get(ev.type) || []) fn(ev);
      return true;
    }
    querySelectorAll(sel) {
      const out = [];
      const match = (n) => (sel.startsWith(".") ? n.classList.contains(sel.slice(1)) : sel.startsWith("#") ? n.id === sel.slice(1) : n.tagName === sel.toUpperCase());
      const walk = (n) => {
        for (const c of n.children) {
          if (typeof c === "string") continue;
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  async function boot(lang, payload) {
    const byId = new Map();
    const ids = [
      "monday-skip-link", "monday-page-title", "monday-meta", "monday-simulation-note",
      "monday-status", "monday-status-title", "monday-status-detail", "monday-status-actions",
      "monday-retry-btn", "monday-fallback-queue", "monday-content",
      "monday-actions-heading", "monday-readonly-badge", "monday-primary-action",
      "monday-more-actions-wrap", "monday-more-actions-summary", "monday-secondary-actions",
      "monday-provenance", "monday-provenance-summary", "monday-provenance-note",
      "monday-prov-coverage-term", "monday-prov-coverage-desc",
      "monday-prov-inbound-term", "monday-prov-inbound-desc",
      "monday-prov-sim-term", "monday-prov-sim-desc",
      "monday-prov-native-term", "monday-prov-native-desc",
      "monday-kpis", "monday-fold-waterfall", "monday-waterfall-heading",
      "monday-waterfall-brief", "monday-waterfall",
      "monday-inbound-card", "monday-fold-inbound", "monday-inbound-heading",
      "monday-inbound-brief", "monday-inbound",
      "monday-parts-card", "monday-fold-parts", "monday-parts-heading",
      "monday-parts-brief", "monday-parts-tabs", "monday-curve",
      "monday-cliff-card", "monday-fold-cliff", "monday-cliff-heading",
      "monday-cliff-brief", "monday-cliff",
      "monday-whatif-card", "monday-fold-whatif", "monday-whatif-heading",
      "monday-whatif-brief", "monday-whatif-disclaimer", "monday-whatif-shelf", "monday-whatif-delay",
      "monday-drafts-card", "monday-fold-drafts", "monday-drafts-heading", "monday-drafts-brief",
      "monday-drafts-empty", "monday-drafts-body", "monday-draft-supplier", "monday-draft-supplier-label",
      "monday-draft-origin", "monday-draft-facts", "monday-draft-text", "monday-draft-text-label",
      "monday-draft-copy", "monday-draft-copy-status",
      "monday-customers-card", "monday-fold-customers", "monday-customers-heading",
      "monday-customers-brief", "monday-customers-pages", "monday-customers-list",
      "operator-language",
    ];
    for (const id of ids) {
      const n = new FakeNode(id.startsWith("monday-fold-") ? "details" : "div");
      n.id = id;
      byId.set(id, n);
    }
    const listeners = new Map();
    const doc = {
      readyState: "complete",
      title: "",
      documentElement: { lang },
      body: new FakeNode("body"),
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (_, tag) => new FakeNode(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent: (ev) => {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
        return true;
      },
    };
    const ctx = {
      document: doc,
      window: { innerWidth: 1280, addEventListener() {}, matchMedia: () => ({ matches: false }) },
      location: { search: "", pathname: "/monday.html", href: "http://localhost/monday.html" },
      console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, Boolean, Set, Map,
      Error, URLSearchParams, AbortController, setTimeout, clearTimeout,
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
      fetch: async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(payload)) }),
    };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(messagesSrc, ctx, { filename: "messages.js" });
    vm.runInContext(langSrc, ctx, { filename: "language.js" });
    ctx.HolidayRushLanguage.setLanguage(lang);
    vm.runInContext(chartsSrc, ctx, { filename: "monday-charts.js" });
    vm.runInContext(mondaySrc, ctx, { filename: "monday.js" });
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    return { el: (id) => byId.get(id) };
  }

  const specs = {
    en: {
      forbidden: /\b(basket|baskets|tracked)\b/i,
      linkedLabel: "Linked orders",
      provenanceRe: /One order can use several shipments\. Reallocate/,
      linkedRe: /^Example order 5dd8951b · 57 orders use this shipment in simulation$/i,
      expiryRe: /^This order requires expiry after Jan 5\. Verify on arrival\.$/i,
      moreOne: "1 more guided example on this delivery",
      moreTwo: "2 more guided examples on this delivery",
      siblingTitle: "Example order 60061e07",
      inboundOne: "1 shipment shown",
      inboundTwo: "2 shipments shown",
    },
    "pt-BR": {
      forbidden: /\b(cesta|cestas|acompanhadas)\b/i,
      linkedLabel: "Pedidos vinculados",
      provenanceRe: /Um pedido pode usar várias remessas\. Recalcule/,
      linkedRe: /^Pedido de exemplo 5dd8951b · 57 pedidos usam esta remessa na simulação$/i,
      expiryRe: /^Para este pedido, o lote deve vencer após .*jan.*Confirme na chegada\.$/i,
      moreOne: "Mais 1 exemplo guiado desta remessa",
      moreTwo: "Mais 2 exemplos guiados desta remessa",
      siblingTitle: "Pedido de exemplo 60061e07",
      inboundOne: "1 remessa exibida",
      inboundTwo: "2 remessas exibidas",
    },
    es: {
      forbidden: /\b(cesta|cestas|seguidos)\b/i,
      linkedLabel: "Pedidos vinculados",
      provenanceRe: /Un pedido puede usar varios envíos\. Recalcula/,
      linkedRe: /^Pedido de ejemplo 5dd8951b · 57 pedidos usan este envío en la simulación$/i,
      expiryRe: /^Para este pedido, el lote debe vencer después del .*ene.*Verifica al recibirlo\.$/i,
      moreOne: "1 ejemplo guiado más de este envío",
      moreTwo: "2 ejemplos guiados más de este envío",
      siblingTitle: "Pedido de ejemplo 60061e07",
      inboundOne: "1 envío mostrado",
      inboundTwo: "2 envíos mostrados",
    },
    "zh-Hans": {
      forbidden: /礼篮|跟踪/,
      linkedLabel: "关联订单",
      provenanceRe: /一个订单可能使用多批货物。请先重新分配/,
      linkedRe: /^示例订单 5dd8951b · 模拟中有 57 个订单使用这批货物$/i,
      expiryRe: /^此订单要求批次在 .* 之后到期。收货时请核实。$/i,
      moreOne: "此到货的另外 1 个引导示例",
      moreTwo: "此到货的另外 2 个引导示例",
      siblingTitle: "示例订单 60061e07",
      inboundOne: "已展示 1 票来货",
      inboundTwo: "已展示 2 票来货",
    },
  };

  for (const [lang, sp] of Object.entries(specs)) {
    const p1 = buildFixture({
      simulated_baskets_using_shipment: 57,
      required_expiry_after: "2027-01-05",
    });
    p1.actions[1].case = "/?case=60061e07-1111-4444-8888-000000000002";
    const ui1 = await boot(lang, p1);
    const rows = ui1.el("monday-primary-action").querySelectorAll(".mp-brief-row");
    assert.equal(rows.length, 2, `${lang}: two visible facts plus linked orders`);
    const linked = ui1.el("monday-primary-action").querySelector(".mp-linked");
    assert.equal(linked.tagName,"DETAILS");
    assert.equal(linked.querySelector("summary").textContent, sp.linkedLabel, `${lang}: linked label`);
    assert.match(linked.querySelector(".mp-brief-value").textContent, sp.linkedRe, `${lang}: linked value`);
    assert.match(rows[1].querySelector(".mp-brief-value").textContent, sp.expiryRe, `${lang}: expiry value`);
    assert.equal(ui1.el("monday-more-actions-summary").textContent, sp.moreOne, `${lang}: singular sibling summary`);
    assert.equal(ui1.el("monday-secondary-actions").querySelector(".mp-action-item-title").textContent, sp.siblingTitle, `${lang}: sibling example title`);
    assert.equal(ui1.el("monday-inbound-brief").textContent, sp.inboundOne, `${lang}: singular inbound shown`);

    assert.match(ui1.el("monday-prov-inbound-desc").textContent, sp.provenanceRe, lang + " overlapping shipment use");
    const primaryText = ui1.el("monday-primary-action").textContent + " " + ui1.el("monday-more-actions-summary").textContent + " " + ui1.el("monday-secondary-actions").textContent + " " + ui1.el("monday-inbound-brief").textContent;
    assert.doesNotMatch(primaryText, sp.forbidden, `${lang}: no basket/cesta/tracked terms`);
    assert.doesNotMatch(primaryText, /\u2014/, `${lang}: no em-dash`);

    // Dynamic plural sibling count (2 more examples) + 2 shipments shown
    const p2 = buildFixture({ simulated_baskets_using_shipment: 57 });
    p2.actions.push({ ...p2.actions[1], case: "/?case=70072f08-1111-4444-8888-000000000003" });
    p2.inbound.push({ ...p2.inbound[0], shipment_id: "313fe7b5-528e-43a5-9dfc-97b445ea05e6" });
    const ui2 = await boot(lang, p2);
    assert.equal(ui2.el("monday-more-actions-summary").textContent, sp.moreTwo, `${lang}: plural sibling summary`);
    assert.equal(ui2.el("monday-inbound-brief").textContent, sp.inboundTwo, `${lang}: plural inbound shown`);
  }
});
