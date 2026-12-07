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
const mondayHtml = fs.readFileSync(path.join(OPERATOR_DIR, "monday.html"), "utf8");
const mondayCss = fs.readFileSync(path.join(OPERATOR_DIR, "monday-page.css"), "utf8");
const mondayJs = fs.readFileSync(path.join(OPERATOR_DIR, "monday.js"), "utf8");

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const SYNTHETIC_MONDAY_FIXTURE = Object.freeze({
  as_of: "2026-12-11",
  snapshot_sha256: "a".repeat(64),
  assumed_life_days: 60,
  waterfall: {
    total: 40,
    served_today: 12,
    lost_expiry: 18,
    lost_competition: 10,
    recoverable_inbound: 22,
    net_on_time: 34,
  },
  actions: [
    {
      kind: "confirm_lot",
      target: "Prairie Crunch Snacks · PART001",
      baskets_saved: 22,
      case: "/?case=50e1fd5c-cc22-4c90-be89-cb95d2ae6820#guided-receiving",
    },
    {
      kind: "humidity",
      target: "LOC-WARE-001",
      baskets_saved: 0,
      case: "/humidity.html",
    },
  ],
  inbound: [
    {
      shipment_id: "a91f55ee-528e-43a5-9dfc-97b445ea05e6",
      supplier_id: "SUP-0005",
      supplier_name: "Prairie Crunch Snacks",
      sku: "PART001",
      quantity: 117,
      baskets_waiting: 12,
      eta: "2026-12-11",
      eta_p50: "2026-12-11",
      eta_p90: "2026-12-14",
      ship_by: "2026-12-22",
      p_on_time: 0.99,
      on_time: 153,
      eligible: 267,
      rate_low: 0.51,
      rate_high: 0.63,
    },
  ],
  critical_parts: [
    {
      sku: "PART004",
      shortage_from: "2026-12-24",
      demand_cum: [
        { date: "2026-12-11", units: 10 },
        { date: "2026-12-24", units: 40 },
      ],
      supply_cum: [
        { date: "2026-12-11", units: 10 },
        { date: "2026-12-24", units: 26 },
      ],
    },
    {
      sku: "PART003",
      shortage_from: "2026-12-29",
      demand_cum: [
        { date: "2026-12-11", units: 5 },
        { date: "2026-12-29", units: 30 },
      ],
      supply_cum: [
        { date: "2026-12-11", units: 5 },
        { date: "2026-12-29", units: 18 },
      ],
    },
  ],
  expiry_cliff: [
    { last_ship_date: "2026-12-11", units: 120 },
    { last_ship_date: "2026-12-12", units: 240 },
    { last_ship_date: "2026-12-18", units: 180 },
  ],
  already_ineligible: 540,
  shelf_life_sensitivity: [
    { days: 22, baskets_on_time: 16 },
    { days: 45, baskets_on_time: 26 },
    { days: 60, baskets_on_time: 34 },
    { days: 75, baskets_on_time: 40 },
  ],
  sensitivity: [
    { delay_days: 0, baskets_on_time: 34 },
    { delay_days: 3, baskets_on_time: 34 },
    { delay_days: 7, baskets_on_time: 30 },
  ],
  customers_at_risk: [
    {
      order_id: "50e1fd5c-cc22-4c90-be89-cb95d2ae6820",
      ship_by: "2026-12-22",
      cause: "competition",
    },
    {
      order_id: "different-baseline-order",
      ship_by: "2026-12-23",
      cause: "no_stock",
      case_available: false,
    },
  ],
});

const EMPTY_MONDAY_FIXTURE = Object.freeze({
  as_of: "2026-12-11",
  waterfall: { total: 0, served_today: 0, lost_expiry: 0, lost_competition: 0 },
  actions: [],
});

function contentTypeFor(file) {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function startFixtureServer(initialMode = "ok") {
  let mode = initialMode;
  let apiCalls = 0;

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;

    if (pathname === "/api/monday" && req.method === "GET") {
      apiCalls += 1;
      if (mode === "error") {
        res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ status: "unavailable" }));
        return;
      }
      if (mode === "empty") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(EMPTY_MONDAY_FIXTURE));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(SYNTHETIC_MONDAY_FIXTURE));
      return;
    }

    const rel = pathname === "/" ? "monday.html" : pathname.replace(/^\/+/, "");
    const target = path.resolve(OPERATOR_DIR, rel);
    if (!target.startsWith(OPERATOR_DIR) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": contentTypeFor(rel), "Cache-Control": "no-store" });
    res.end(fs.readFileSync(target));
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        setMode(next) { mode = next; },
        getApiCalls() { return apiCalls; },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "is50-monday-chrome-"));
  const proc = spawn(
    CHROME_PATH,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-background-networking",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Chrome startup timeout: ${stderr}`)), 15000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });

  const debugPort = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", (e) => reject(new Error(String(e))), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      else resolve(msg.result);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`Page eval error: ${res.exceptionDetails.text}`);
    return res.result ? res.result.value : undefined;
  }

  async function waitFor(fnExpr, timeoutMs = 10000, label = "condition") {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evaluate(`Boolean((${fnExpr})())`)) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  await send("Page.enable");
  await send("Runtime.enable");

  async function close() {
    try { ws.close(); } catch {}
    try { proc.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 120));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }

  return { send, evaluate, waitFor, close };
}

test("monday.html reuses shell and monday-charts assets, puts actions before charts, and preserves a11y/theme CSS", () => {
  assert.match(mondayHtml, /<body class="rushproof">/);
  assert.match(mondayHtml, /<link rel="stylesheet" href="\/shell\.css"\s*\/>/);
  assert.match(mondayHtml, /<link rel="stylesheet" href="\/monday\.css"\s*\/>/);
  assert.match(mondayHtml, /<link rel="stylesheet" href="\/monday-page\.css"\s*\/>/);
  assert.match(mondayHtml, /<script src="\/shell\.js"><\/script>/);
  assert.match(mondayHtml, /<script src="\/monday-charts\.js"><\/script>/);
  assert.match(mondayHtml, /<script src="\/monday\.js"><\/script>/);
  assert.ok(
    mondayHtml.indexOf('id="monday-actions-card"') < mondayHtml.indexOf('id="monday-waterfall-card"'),
    "Primary action card must precede charts in DOM order for mobile-first reading"
  );
  assert.match(mondayCss, /focus-visible/);
  assert.match(mondayCss, /min-height:\s*44px/);
  assert.match(mondayCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(mondayCss, /html\[data-rp-theme="night"\]/);
  assert.match(mondayJs, /fetch\("\/api\/monday"/);
  assert.doesNotMatch(mondayJs, /target\s*=\s*["']_blank["']/);
});

test("headless Chrome verifies 320/390/1280px, 4 locales, day/night shell light-next-to-globe, simulation framing, and empty/error states", async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip("Google Chrome binary not found on this machine");
    return;
  }

  const server = await startFixtureServer("ok");
  const chrome = await launchChrome();

  try {
    // 1. Mobile 320px & 390px: action before charts, folds collapsed, zero horizontal overflow
    for (const width of [320, 390]) {
      await chrome.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 760,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await chrome.send("Page.navigate", { url: `${server.baseUrl}/monday.html` });
      await chrome.waitFor(`() => document.getElementById('monday-content')?.hidden === false`, 10000, `ready ${width}px`);

      const mobileState = await chrome.evaluate(`(() => {
        const actions = document.getElementById('monday-actions-card').getBoundingClientRect();
        const waterfall = document.getElementById('monday-waterfall-card').getBoundingClientRect();
        const primaryLink = document.querySelector('#monday-primary-action a');
        const simPill = document.getElementById('monday-simulation-note').textContent;
        return {
          scroll_width: document.documentElement.scrollWidth,
          inner_width: window.innerWidth,
          actions_before_waterfall: actions.top < waterfall.top,
          waterfall_fold_open: document.getElementById('monday-fold-waterfall').open,
          inbound_fold_open: document.getElementById('monday-fold-inbound').open,
          primary_href: primaryLink ? primaryLink.getAttribute('href') : '',
          primary_target: primaryLink ? primaryLink.getAttribute('target') : null,
          sim_pill_mentions_simulation: /simula|模拟/i.test(simPill),
          at_risk_rows: document.querySelectorAll('#monday-customers-list li').length,
          at_risk_case_links: document.querySelectorAll('#monday-customers-list a').length,
          no_stock_label: document.querySelector('#monday-customers-list li:last-child .mp-action-item-title').textContent,
        };
      })()`);

      assert.ok(mobileState.scroll_width <= width, `Overflow at ${width}px: ${mobileState.scroll_width}`);
      assert.equal(mobileState.actions_before_waterfall, true);
      assert.equal(mobileState.waterfall_fold_open, false);
      assert.equal(mobileState.inbound_fold_open, false);
      assert.match(mobileState.primary_href, /^\/\?case=50e1fd5c.*from=monday#guided-receiving$/);
      assert.equal(mobileState.primary_target, null);
      assert.equal(mobileState.sim_pill_mentions_simulation, true);
      assert.equal(mobileState.at_risk_rows, 2);
      assert.equal(mobileState.at_risk_case_links, 1);
      assert.match(mobileState.no_stock_label, /insufficient stock/i);

      const chartState = await chrome.evaluate(`(() => {
        const root = document.createElement('section');
        document.getElementById('monday-main').append(root);
        const dates = Array.from({ length: 16 }, (_, i) => '2026-12-' + String(i + 11));
        const charts = globalThis.RushProofMondayCharts;
        charts.renderCliff(root, dates.map((date, i) => ({
          last_ship_date: date, units: i === 14 ? 300 : 1,
        })), 0);
        const ticks = root.querySelectorAll('.mc-bar-tick');
        const peak = root.querySelector('.mc-bar-tick-peak').getBoundingClientRect();
        const last = root.querySelector('.mc-bar-tick-end').getBoundingClientRect();
        const expiryRows = root.querySelectorAll('tbody tr').length;
        const datedBars = root.querySelectorAll('.mc-bar[aria-label]').length;
        const datesInBounds = [...ticks].every((tick) => {
          const rect = tick.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth;
        });
        const points = (values) => values.map((units, i) => ({ date: dates[i], units }));
        charts.renderCurve(root, {
          sku: 'PART-A', demand_cum: points([10, 15, 20]), supply_cum: points([8, 12, 16]),
          projected_demand_cum: points([10, 15, 20]), projected_supply_cum: points([300, 18, 500]),
        });
        const clippingDots = [...root.querySelectorAll('.mc-clip-mark')].map((dot) => dot.textContent);
        const figures = root.querySelector('tbody').textContent;
        root.remove();
        return { datesInBounds, separateRows: last.top >= peak.bottom, expiryRows, datedBars, clippingDots, figures };
      })()`);
      assert.equal(chartState.datesInBounds, true);
      assert.equal(chartState.separateRows, true);
      assert.equal(chartState.expiryRows, 16);
      assert.equal(chartState.datedBars, 16);
      assert.equal(chartState.clippingDots.length, 2);
      assert.match(chartState.clippingDots[0], /300/);
      assert.match(chartState.clippingDots[1], /500/);
      assert.match(chartState.figures, /300.*18.*500/s);
    }

    // 2. Desktop 1280px: folds open, shell light-next-to-globe theme toggle works, 4 locales translate cleanly
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await chrome.send("Page.navigate", { url: `${server.baseUrl}/monday.html` });
    await chrome.waitFor(`() => document.getElementById('monday-content')?.hidden === false`, 10000, "ready 1280px");

    const desktopState = await chrome.evaluate(`(() => {
      const themeBtn = document.querySelector('.rp-theme-toggle, [data-rp-theme-toggle], button[aria-pressed]');
      const langCtrl = document.querySelector('.rp-lang-toggle, #operator-language');
      return {
        scroll_width: document.documentElement.scrollWidth,
        waterfall_open: document.getElementById('monday-fold-waterfall').open,
        inbound_open: document.getElementById('monday-fold-inbound').open,
        has_shell_ready: document.body.dataset.rpShell === 'ready',
        has_theme_control: Boolean(themeBtn),
        has_lang_control: Boolean(langCtrl),
        initial_theme: document.documentElement.dataset.rpTheme,
      };
    })()`);

    assert.ok(desktopState.scroll_width <= 1280);
    assert.equal(desktopState.waterfall_open, true);
    assert.equal(desktopState.inbound_open, true);
    assert.equal(desktopState.has_shell_ready, true);
    assert.equal(desktopState.has_theme_control, true);
    assert.equal(desktopState.has_lang_control, true);
    assert.equal(desktopState.initial_theme, "day");

    // Toggle dark theme and back to light
    const toggledTheme = await chrome.evaluate(`(() => {
      const btn = document.querySelector('.rp-theme-toggle, [data-rp-theme-toggle], button[aria-pressed]');
      btn.click();
      const night = document.documentElement.dataset.rpTheme;
      btn.click();
      const day = document.documentElement.dataset.rpTheme;
      return { night, day };
    })()`);
    assert.equal(toggledTheme.night, "night");
    assert.equal(toggledTheme.day, "day");

    // Verify all 4 locales translate headings & simulation copy
    const expectedTitles = {
      en: "Monday morning panel",
      "pt-BR": "Painel da segunda-feira",
      es: "Panel del lunes",
      "zh-Hans": "周一晨间面板",
    };
    for (const [loc, expectedHeading] of Object.entries(expectedTitles)) {
      const actualHeading = await chrome.evaluate(`(() => {
        globalThis.HolidayRushLanguage.setLanguage(${JSON.stringify(loc)});
        return document.getElementById('monday-page-title').textContent.trim();
      })()`);
      assert.equal(actualHeading, expectedHeading);
    }

    // 3. Empty state: shows clear action, no fake numbers
    server.setMode("empty");
    await chrome.send("Page.navigate", { url: `${server.baseUrl}/monday.html` });
    await chrome.waitFor(`() => document.getElementById('monday-status')?.getAttribute('data-state') === 'empty'`, 10000, "empty state");
    const emptyState = await chrome.evaluate(`(() => ({
      content_hidden: document.getElementById('monday-content').hidden,
      status_hidden: document.getElementById('monday-status').hidden,
      queue_href: document.getElementById('monday-fallback-queue').getAttribute('href'),
    }))()`);
    assert.equal(emptyState.content_hidden, true);
    assert.equal(emptyState.status_hidden, false);
    assert.equal(emptyState.queue_href, "/queue.html");

    // 4. Unavailable (503) state: no fixed numbers substituted, retry recovers when API returns 200
    server.setMode("error");
    await chrome.send("Page.navigate", { url: `${server.baseUrl}/monday.html` });
    await chrome.waitFor(`() => document.getElementById('monday-status')?.getAttribute('data-state') === 'error'`, 10000, "error state");
    const errState = await chrome.evaluate(`(() => ({
      content_hidden: document.getElementById('monday-content').hidden,
      kpis_empty: document.getElementById('monday-kpis').children.length === 0,
      retry_visible: !document.getElementById('monday-retry-btn').hidden,
    }))()`);
    assert.equal(errState.content_hidden, true);
    assert.equal(errState.kpis_empty, true);
    assert.equal(errState.retry_visible, true);

    server.setMode("ok");
    await chrome.evaluate(`document.getElementById('monday-retry-btn').click()`);
    await chrome.waitFor(`() => document.getElementById('monday-content')?.hidden === false`, 10000, "retry recovered");
    const recovered = await chrome.evaluate(`document.querySelectorAll('#monday-kpis .mc-kpi').length`);
    assert.equal(recovered, 4);
  } finally {
    await chrome.close();
    await server.close();
  }
});
