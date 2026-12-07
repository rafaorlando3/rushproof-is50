"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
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
    chrome.kill("SIGKILL");
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

test("first-action Monday brief renders supplier/shipment, simulated linked baskets, unverified expiry guidance, 4 locales, and clean 320/390px layout", {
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
            if (document.querySelector(".mp-brief-list")) return resolve(true);
            if (Date.now() > deadline) return reject(new Error("Timed out waiting for .mp-brief-list"));
            setTimeout(poll, 30);
          })();
        })`);

        const snap = await evalJs(`(() => {
          const card = document.getElementById("monday-actions-card");
          const ctas = card.querySelectorAll(".mp-primary-cta-row .btn-primary");
          const cta = ctas[0];
          const externalLinks = [...card.querySelectorAll("a[href]")].filter((a) => /^https?:\\/\\//i.test(a.getAttribute("href") || ""));
          const rows = [...card.querySelectorAll(".mp-brief-row")].map((r) => ({
            label: r.querySelector(".mp-brief-label")?.textContent || "",
            value: r.querySelector(".mp-brief-value")?.textContent || "",
          }));
          cta.focus();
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
        assert.ok(snap.ctaTop < 640, `Primary CTA below first viewport at ${width}px: ${snap.ctaTop}`);
        assert.equal(snap.ctaFocused, true, "Primary CTA must be keyboard focusable");
        assert.equal(snap.rows.length, 3);
        assert.match(snap.rows[0].value, /Prairie Crunch Snacks.*a91f55ee.*PART001/);
        assert.match(snap.rows[1].value, /5dd8951b.*12.*simulation/i);
        assert.doesNotMatch(snap.rows[1].value, /99 baskets/);
        assert.match(snap.rows[2].value, /Not in shipment record/i);
        assert.doesNotMatch(snap.rows[2].value, /202[6-9]-\d{2}-\d{2}/, "Must never infer an expiry date");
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
          return { rows, href: document.querySelector(".mp-primary-cta-row .btn-primary")?.getAttribute("href") };
        })()`);
        assert.match(res.rows[0].label, labelRe, `Locale ${locale} shipment label`);
        assert.match(res.rows[1].value, simRe, `Locale ${locale} simulation framing`);
        assert.match(res.rows[2].value, expiryRe, `Locale ${locale} unverified expiry guidance`);
        assert.equal(res.href, "/?case=5dd8951b-60b0-4d25-847c-741a3a5fadbe&from=monday");
      }

      // Verify explicit verified expiry renders ONLY when shelf_life_verified === true
      currentFixture = buildFixture({ shelf_life_verified: true, lot_expiry: "2027-02-09" });
      await send("Page.navigate", { url: `${baseUrl}/monday.html` });
      await evalJs(`new Promise((resolve) => setTimeout(resolve, 250))`);
      const verifiedExpiry = await evalJs(`(() => {
        window.HolidayRushLanguage.setLanguage("en");
        return document.querySelectorAll(".mp-brief-value")[2]?.textContent || "";
      })()`);
      assert.match(verifiedExpiry, /Verified lot expiry:/);

      // Verify unverified flag refuses to treat lot_expiry as verified
      currentFixture = buildFixture({ shelf_life_verified: false, lot_expiry: "2027-02-09" });
      await send("Page.navigate", { url: `${baseUrl}/monday.html` });
      await evalJs(`new Promise((resolve) => setTimeout(resolve, 250))`);
      const unverifiedExpiry = await evalJs(`(() => {
        window.HolidayRushLanguage.setLanguage("en");
        return document.querySelectorAll(".mp-brief-value")[2]?.textContent || "";
      })()`);
      assert.match(unverifiedExpiry, /Not in shipment record/);

      currentFixture = buildFixture({ required_expiry_after: "2027-01-05" });
      await send("Page.navigate", { url: `${baseUrl}/monday.html` });
      await evalJs(`new Promise((resolve) => setTimeout(resolve, 250))`);
      const requiredExpiry = await evalJs(`(() => {
        window.HolidayRushLanguage.setLanguage("en");
        return document.querySelectorAll(".mp-brief-value")[2]?.textContent || "";
      })()`);
      assert.match(requiredExpiry, /Require expiry after Jan 5\. Confirm the lot at receiving/);
      assert.doesNotMatch(requiredExpiry, /Verified lot expiry/);
    });
  } finally {
    server.close();
  }
});
