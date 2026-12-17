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

const REAL_ORDER_ID = "50e1fd5c-cc22-4c90-be89-cb95d2ae6820";

const FIXTURE_ORDER_CASE = Object.freeze({
  id: REAL_ORDER_ID,
  title: "Stock already assigned",
  focus: "Choose a safe next action for this blocked order.",
  description: `Review the stock and allocation evidence for order ${REAL_ORDER_ID}, due 2026-12-22.`,
  plain_reason: "Eligible stock was available before the plan. Other orders now hold some of the required units.",
  supplier_available: true,
  lot_query: { sku: "PART001", warehouse: "WH01", as_of: "2026-12-22" },
  certificate: {
    order_id: REAL_ORDER_ID,
    classification: "allocation_competition",
    evidence_type: "allocation_competition",
    depends_on_plan: true,
    ship_by: "2026-12-22",
    expiry_cutoff_exclusive: "2027-01-12",
    min_shelf_life_days: 21,
    minimum_shortfall_by_sku: { PART001: 1 },
    status: "unlock_not_proven",
    components: [
      {
        sku: "PART001",
        required: 1,
        eligible_at_origin: 70,
        eligible_after_allocation: 0,
        held_by_other_orders: 70,
        short_at_origin: 0,
        short_after_allocation: 1,
        excluded_late_arrival: 0,
        excluded_by_expiry: 0,
        next_eligible_lot: null,
        blocks_at: "allocation",
      },
    ],
    unlock_conditions: ["PART001: 1 unit must be covered."],
    verified_steps: [],
    still_to_verify: ["Confirm arriving lot and expiry."],
    invariants: {
      remaining_never_exceeds_origin: true,
      classification_matches_counts: true,
      cutoff_not_before_ship_date: true,
      next_lot_expires_after_cutoff: true,
      shortfall_is_minimum: true,
      held_units_cover_allocation_shortfall: true,
    },
  },
  evidence: [
    { id: "demand", label: "Order requirement", detail: "1 × PART001 by 2026-12-22." },
    { id: "validity", label: "Shelf-life boundary", detail: "Expires after 2027-01-12." },
    { id: "allocation", label: "Before and after the pick plan", detail: "70 before; 0 after." },
    { id: "release_certificate", label: "Eligible stock still short", detail: "1 × PART001." },
  ],
  candidates: [
    {
      id: "review_allocation",
      label: "Review the allocations for this basket and protect orders already assigned stock.",
      priority: 1,
      evidence_ids: ["demand", "validity", "allocation", "release_certificate"],
    },
    {
      id: "hold_for_manual_review",
      label: "Keep the basket on hold for manual review",
      priority: 2,
      evidence_ids: ["demand", "release_certificate"],
    },
  ],
  sha256: "b".repeat(64),
});

const FIXTURE_MONDAY = Object.freeze({
  as_of: "2026-12-11",
  assumed_life_days: 60,
  waterfall: { total: 40, served_today: 12, lost_expiry: 18, lost_competition: 10, recoverable_inbound: 22, net_on_time: 34 },
  actions: [
    {
      kind: "confirm_lot",
      target: "Prairie Crunch Snacks · PART001",
      baskets_saved: 22,
      case: `/?case=${REAL_ORDER_ID}#guided-receiving`,
    },
  ],
});

const FIXTURE_COVERAGE = Object.freeze({
  simulation_available: true,
  simulation_lead: {
    shipment_id: "a91f55ee-528e-43a5-9dfc-97b445ea05e6",
    purchase_order_id: "9c2e279b-358d-4d10-88ce-0f309e8a6ee4",
    supplier_id: "SUP-0005",
    supplier_name: "Prairie Crunch Snacks",
    eta: "2026-12-11",
    quantity: 117,
    shelf_life_verified: false,
  },
  shipments: [
    {
      shipment_id: "a91f55ee-528e-43a5-9dfc-97b445ea05e6",
      purchase_order_id: "9c2e279b-358d-4d10-88ce-0f309e8a6ee4",
      supplier_id: "SUP-0005",
      supplier_name: "Prairie Crunch Snacks",
      eta: "2026-12-11",
      quantity: 117,
      shelf_life_verified: false,
    },
  ],
  case: {
    order_id: REAL_ORDER_ID,
    sku: "PART001",
    required_units: 1,
    ship_by: "2026-12-22",
    expiry_cutoff_exclusive: "2027-01-12",
    min_shelf_life_days: 21,
    release_allowed: false,
    action: "Keep the basket on hold. Ask the supplier to confirm the arriving lot and its expiry.",
  },
});

function contentTypeFor(file) {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function startServer() {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/api/monday") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(FIXTURE_MONDAY));
      return;
    }
    if (pathname === "/api/scenarios") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ snapshot: { as_of: "2026-12-11", sha256: "c".repeat(64) }, scenarios: [FIXTURE_ORDER_CASE] }));
      return;
    }
    if (pathname === "/api/order-case") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(FIXTURE_ORDER_CASE));
      return;
    }
    if (pathname === "/api/supplier-coverage") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(FIXTURE_COVERAGE));
      return;
    }
    if (pathname === "/api/triage/priority") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ mode: "rules", action_id: "review_allocation", evidence_ids: ["demand", "validity", "allocation", "release_certificate"] }));
      return;
    }
    if (pathname.startsWith("/api/")) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "not_found" }));
      return;
    }
    const rel = pathname === "/" ? "triage.html" : pathname.replace(/^\/+/, "");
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
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "is50-monday-ret-"));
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
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited (${code})`)); });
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
    if (res.exceptionDetails) throw new Error(`Eval error: ${res.exceptionDetails.text}`);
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
  await send("Page.setLifecycleEventsEnabled", { enabled: true });

  // The old page can also have rpShell=ready. Arm before the action and
  // wait for the new main document, including the exact query and fragment.
  async function navigate(url, action = () => send("Page.navigate", { url })) {
    const { frameTree: { frame: before } } = await send("Page.getFrameTree");
    let timer, onMessage;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Navigation timeout for ${url}`)), 10000);
    });
    const loaded = new Promise((resolve, reject) => {
      let loaderId;
      onMessage = ({ data }) => {
        const { method, params } = JSON.parse(String(data));
        if (method === "Page.frameNavigated" && !params.frame.parentId) {
          const frame = params.frame;
          const actual = frame.url + (frame.urlFragment || "");
          if (actual !== url || frame.id !== before.id || !frame.loaderId || frame.loaderId === before.loaderId) {
            reject(new Error(`Expected a new main document at ${url}, got ${actual}`));
            return;
          }
          loaderId = frame.loaderId;
        }
        if (method === "Page.lifecycleEvent" && loaderId && params.name === "DOMContentLoaded" &&
            params.frameId === before.id && params.loaderId === loaderId) resolve(loaderId);
      };
      ws.addEventListener("message", onMessage);
    });
    try {
      const triggered = action().then((result) => {
        if (result?.errorText) throw new Error(`Navigation to ${url} failed: ${result.errorText}`);
        return result;
      });
      const [loader, result] = await Promise.race([Promise.all([loaded, triggered]), timeout]);
      if (result?.loaderId) assert.equal(result.loaderId, loader);
    } finally {
      clearTimeout(timer);
      ws.removeEventListener("message", onMessage);
    }
  }

  async function close() {
    try { ws.close(); } catch {}
    try { proc.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 120));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
  return { send, evaluate, waitFor, navigate, close };
}

test("monday -> guided case -> keyboard return roundtrip at 320px in 4 locales with strict fixed /monday.html href", async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip("Google Chrome binary not found");
    return;
  }

  const server = await startServer();
  const chrome = await launchChrome();

  try {
    await chrome.send("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 700,
      deviceScaleFactor: 2,
      mobile: true,
    });

    const expectedLabels = {
      en: "Back to Monday panel",
      "pt-BR": "Voltar ao painel da segunda-feira",
      es: "Volver al panel del lunes",
      "zh-Hans": "返回周一面板",
    };
    for (const [loc, expected] of Object.entries(expectedLabels)) {
      // 1. Open the panel through the mobile menu, then follow the primary action.
      await chrome.navigate(`${server.baseUrl}/`);
      await chrome.waitFor(`() => document.querySelector('.rp-tabbar a[href="/monday.html"]')`, 10000, "panel menu ready");
      const currentLanguage = () => chrome.evaluate(`document.querySelector('.rp-language-choice[aria-current="true"]')?.value`);
      await chrome.evaluate(`(() => {
        document.querySelector('.rp-language-menu summary').click();
        document.querySelector('.rp-language-choice[value="${loc}"]').click();
      })()`);
      assert.equal(await currentLanguage(), loc);
      assert.equal(await chrome.evaluate(`(() => {
        const link = document.querySelector('.rp-tabbar a[href="/monday.html"]');
        link.closest('details').querySelector('summary').click();
        return link.getClientRects().length;
      })()`), 1);
      await chrome.navigate(`${server.baseUrl}/monday.html`, () =>
        chrome.evaluate(`document.querySelector('.rp-tabbar a[href="/monday.html"]').click()`));
      await chrome.waitFor(`() => document.getElementById('monday-content')?.hidden === false`, 10000, "monday ready");
      assert.equal(await currentLanguage(), loc);
      assert.equal(await chrome.evaluate(`document.querySelector('[data-rp-return="monday"]')`), null);

      await chrome.navigate(`${server.baseUrl}/?case=${REAL_ORDER_ID}&from=monday#guided-receiving`, () =>
        chrome.evaluate(`document.querySelector('#monday-primary-action a').click()`));
      await chrome.waitFor(
        `() => window.location.pathname === '/' && Boolean(document.querySelector('[data-rp-return="monday"]'))`,
        10000,
        "guided case opened with return link"
      );

      // 2. Reproduce the deep-link scroll and check that the return stays clear of the sticky header.
      await chrome.waitFor(`() => document.getElementById('guided-receiving')?.hidden === false`, 10000,
        "receiving step ready");
      await chrome.evaluate(`document.getElementById('guided-receiving').scrollIntoView({block: 'start', behavior: 'instant'})`);
      const state = await chrome.evaluate(`(() => {
        const link = document.querySelector('[data-rp-return="monday"]');
        const header = document.querySelector('header.topbar');
        const linkRect = link.getBoundingClientRect();
        const headRect = header.getBoundingClientRect();
        return {
          href: link.getAttribute('href'),
          target: link.getAttribute('target'),
          height: Math.round(linkRect.height),
          below_header: linkRect.top >= headRect.bottom - 1 && linkRect.bottom <= window.innerHeight,
          placement: { linkTop: linkRect.top, headerBottom: headRect.bottom, scrollY: window.scrollY, hash: location.hash },
          within_320: linkRect.left >= 0 && linkRect.right <= 320 && document.documentElement.scrollWidth <= 320,
          sections_count: document.querySelectorAll('.rp-nav-top .rp-nav-link').length,
        };
      })()`);

      assert.equal(state.href, "/monday.html");
      assert.equal(state.target, null);
      assert.ok(state.height >= 44, `Return link touch target too small: ${state.height}`);
      assert.equal(state.below_header, true, `Return link obscured or outside viewport: ${JSON.stringify(state.placement)}`);
      assert.equal(state.within_320, true, "Horizontal overflow at 320px");
      assert.equal(state.sections_count, 5, "Default shell navigation must remain unchanged (4 sections + More)");

      // 3. Check the persisted locale, then change the label in place and restore it.
      assert.equal(await currentLanguage(), loc);
      const returnLabel = () => chrome.evaluate(`document.querySelector('[data-rp-return="monday"] .rp-back-label').textContent.trim()`);
      assert.equal(await returnLabel(), expected);
      const other = loc === "en" ? "es" : "en";
      for (const language of [other, loc]) {
        await chrome.evaluate(`globalThis.HolidayRushLanguage.setLanguage(${JSON.stringify(language)})`);
        assert.equal(await returnLabel(), expectedLabels[language]);
      }

      // 4. Keyboard focus & Enter returns to /monday.html in same tab
      await chrome.evaluate(`document.querySelector('[data-rp-return="monday"]').focus()`);
      const focused = await chrome.evaluate(`document.activeElement === document.querySelector('[data-rp-return="monday"]')`);
      assert.equal(focused, true);

      await chrome.navigate(`${server.baseUrl}/monday.html`, async () => {
        await chrome.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
        await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      });

      await chrome.waitFor(
        `() => window.location.pathname === '/monday.html' && document.getElementById('monday-content')?.hidden === false`,
        10000,
        "returned to monday.html via Enter"
      );
      assert.equal(await currentLanguage(), loc);
    }

    // 5. The context requires a guided case and the fixed panel origin.
    for (const negUrl of [
      `${server.baseUrl}/?case=${REAL_ORDER_ID}`,
      `${server.baseUrl}/?case=${REAL_ORDER_ID}&from=https://evil.example/phish`,
      `${server.baseUrl}/?from=monday`,
      `${server.baseUrl}/?case=unknown&from=monday`,
      `${server.baseUrl}/queue.html?case=${REAL_ORDER_ID}&from=monday`,
      `${server.baseUrl}/monday.html?from=monday`,
    ]) {
      await chrome.navigate(negUrl);
      await chrome.waitFor(`() => document.body?.dataset?.rpShell === 'ready'`, 10000, `shell ready on ${negUrl}`);
      const hasReturn = await chrome.evaluate(`Boolean(document.querySelector('[data-rp-return="monday"]'))`);
      assert.equal(hasReturn, false, `Return link must not appear on ${negUrl}`);
    }
  } finally {
    await chrome.close();
    await server.close();
  }
});
