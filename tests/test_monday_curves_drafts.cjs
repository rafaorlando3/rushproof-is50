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

const FULL_FIXTURE = Object.freeze({
  as_of: "2026-12-11",
  risk_through: "2026-12-26",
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
      target: "Prairie Crunch Snacks · PART004",
      baskets_saved: 22,
      case: "/?case=50e1fd5c-cc22-4c90-be89-cb95d2ae6820#guided-receiving",
    },
  ],
  critical_parts: [
    {
      sku: "PART004",
      shortage_from: "2026-12-24",
      demand_cum: [
        { date: "2026-12-11", units: 10 },
        { date: "2026-12-24", units: 40 },
        { date: "2026-12-26", units: 55 },
      ],
      supply_cum: [
        { date: "2026-12-11", units: 10 },
        { date: "2026-12-24", units: 26 },
        { date: "2026-12-26", units: 26 },
      ],
      // Daily grid including surplus on 12-18, drop due to expiry loss on 12-24, and projected deficit on 12-26
      projected_demand_cum: [
        { date: "2026-12-11", units: 10 },
        { date: "2026-12-18", units: 20 },
        { date: "2026-12-24", units: 40 },
        { date: "2026-12-26", units: 55 },
      ],
      projected_supply_cum: [
        { date: "2026-12-11", units: 30 },
        { date: "2026-12-18", units: 65 }, // surplus > demand
        { date: "2026-12-24", units: 48 }, // drops as stock loses eligibility
        { date: "2026-12-26", units: 48 }, // deficit vs 55
      ],
      projected_stock_covered_cum: [
        { date: "2026-12-11", units: 10 },
        { date: "2026-12-18", units: 20 },
        { date: "2026-12-24", units: 26 },
        { date: "2026-12-26", units: 26 },
      ],
      projected_inbound_covered_cum: [
        { date: "2026-12-11", units: 0 },
        { date: "2026-12-18", units: 0 },
        { date: "2026-12-24", units: 14 },
        { date: "2026-12-26", units: 22 },
      ],
      projected_shortage_from: "2026-12-26",
    },
    {
      sku: "PART003",
      shortage_from: "2026-12-29",
      demand_cum: [
        { date: "2026-12-11", units: 5 },
        { date: "2026-12-26", units: 30 },
      ],
      supply_cum: [
        { date: "2026-12-11", units: 5 },
        { date: "2026-12-26", units: 20 },
      ],
      projected_demand_cum: [
        { date: "2026-12-11", units: 5 },
        { date: "2026-12-26", units: 30 },
      ],
      projected_supply_cum: [
        { date: "2026-12-11", units: 20 },
        { date: "2026-12-26", units: 45 },
      ],
      projected_shortage_from: null,
    },
  ],
  supplier_drafts: [
    {
      supplier_id: "SUP-0005",
      supplier_name: "Prairie Crunch Snacks",
      scenario: "projection",
      origin: "accepted_announced_lines",
      items: [
        {
          sku: "PART004",
          quantity: 14,
          needed_by: "2026-12-24",
          affected_order_ids: [
            "50e1fd5c-cc22-4c90-be89-cb95d2ae6820",
            "02a33955-8781-483d-83d5-e79a3517c07c",
          ],
          alternative_supplier_ids: ["SUP-0003"],
        },
        {
          sku: "PART009",
          quantity: 4,
          needed_by: "2026-12-25",
          // One order needs two ingredients. The two other IDs share a display prefix only.
          affected_order_ids: [
            " 50e1fd5c-cc22-4c90-be89-cb95d2ae6820 ",
            "02a33955-8781-483d-83d5-e79a3517c07d",
            "02a33955-8781-483d-83d5-e79a3517c07d",
          ],
          alternative_supplier_ids: [],
        },
      ],
    },
    {
      supplier_id: "SUP-0003",
      supplier_name: "Golden Oven Bakery",
      scenario: "projection",
      origin: "accepted_announced_lines",
      items: [
        {
          sku: "PART003",
          quantity: 10,
          needed_by: "2026-12-26",
          affected_order_ids: ["75fdec50-87ee-4cff-9d7b-d7efd3f06b49"],
          alternative_supplier_ids: [],
        },
      ],
    },
  ],
});

const LEGACY_FIXTURE = Object.freeze({
  as_of: "2026-12-11",
  waterfall: { total: 40, served_today: 12, lost_expiry: 18, lost_competition: 10 },
  actions: [],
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
  ],
});

function contentTypeFor(file) {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function startServer(initialMode = "full") {
  let mode = initialMode;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/api/monday" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(typeof mode === "object" ? mode : mode === "legacy" ? LEGACY_FIXTURE : FULL_FIXTURE));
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
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        setMode(next) { mode = next; },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "is50-curves-drafts-"));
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
    const timer = setTimeout(() => reject(new Error(`Chrome timeout: ${stderr}`)), 15000);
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
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      (() => {
        window.__copiedTexts = [];
        const stub = {
          writeText: async (text) => { window.__copiedTexts.push(String(text)); },
        };
        try {
          Object.defineProperty(navigator, 'clipboard', { value: stub, configurable: true });
        } catch {}
      })();
    `,
  });
  async function close() {
    try { ws.close(); } catch {}
    try { proc.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 120));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
  return { send, evaluate, waitFor, close };
}

test("projected curves, deficit marker, supplier drafts filter & exact copy in 4 locales, 320/1280px, day/night, and legacy payload compatibility", async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip("Google Chrome binary not found");
    return;
  }

  const server = await startServer("full");
  const chrome = await launchChrome();

  try {
    // 1. Desktop 1280px: full payload with projected curves + deficit marker + supplier drafts
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await chrome.send("Page.navigate", { url: `${server.baseUrl}/monday.html` });
    await chrome.waitFor(`() => document.getElementById('monday-content')?.hidden === false`, 10000, "monday full ready");

    const curveCheck = await chrome.evaluate(`(() => {
      const svg = document.querySelector('#monday-curve svg.mc-curve');
      const tableCols = document.querySelectorAll('#monday-curve .mc-table thead th').length;
      const tableRows = document.querySelectorAll('#monday-curve .mc-table tbody tr').length;
      return {
        has_proj_demand: Boolean(svg.querySelector('[data-series="projected_demand_cum"]')),
        has_proj_supply: Boolean(svg.querySelector('[data-series="projected_supply_cum"]')),
        has_stock_marker: Boolean(svg.querySelector('[data-marker="shortage_from"]')),
        has_proj_marker: Boolean(svg.querySelector('[data-marker="projected_shortage_from"]')),
        table_cols: tableCols,
        table_rows: tableRows,
        scroll_width: document.documentElement.scrollWidth,
        has_mailto: Boolean(document.querySelector('a[href^="mailto:"]')),
      };
    })()`);

    assert.equal(curveCheck.has_proj_demand, true);
    assert.equal(curveCheck.has_proj_supply, true);
    assert.equal(curveCheck.has_stock_marker, true);
    assert.equal(curveCheck.has_proj_marker, true);
    assert.equal(curveCheck.table_cols, 5); // Date, Projected demand, Projected supply, Projected stock, Projected inbound
    assert.equal(curveCheck.table_rows, 4);
    assert.ok(curveCheck.scroll_width <= 1280);
    assert.equal(curveCheck.has_mailto, false);

    // Switch to PART003 (projected_shortage_from === null -> no projected deficit marker)
    await chrome.evaluate(`document.querySelectorAll('#monday-parts-tabs button')[1].click()`);
    const part2Marker = await chrome.evaluate(`Boolean(document.querySelector('#monday-curve [data-marker="projected_shortage_from"]'))`);
    assert.equal(part2Marker, false);

    // 2. Supplier drafts: filter by supplier, alternatives ONLY in internal facts (NOT in copied text),
    // and localized controlled labels for scenario="projection" and origin="accepted_announced_lines" in 4 locales
    assert.equal(await chrome.evaluate("document.getElementById('monday-fold-drafts').open"), false);
    await chrome.evaluate("document.querySelector('#monday-fold-drafts > summary').click()");
    assert.equal(await chrome.evaluate("document.getElementById('monday-fold-drafts').open"), true);
    const locales = {
      en: {
        greeting: "Hello Prairie Crunch Snacks,",
        status: "Copied for Prairie Crunch Snacks. Nothing sent.",
        scenario: "projection",
        origin: "accepted announced shipment lines",
      },
      "pt-BR": {
        greeting: "Olá, Prairie Crunch Snacks,",
        status: "Rascunho de Prairie Crunch Snacks copiado. Nada enviado.",
        scenario: "projeção",
        origin: "linhas aceitas de remessas anunciadas",
      },
      es: {
        greeting: "Hola, Prairie Crunch Snacks,",
        status: "Borrador de Prairie Crunch Snacks copiado. Nada enviado.",
        scenario: "proyección",
        origin: "líneas aceptadas de envíos anunciados",
      },
      "zh-Hans": {
        greeting: "Prairie Crunch Snacks 您好：",
        status: "已复制 Prairie Crunch Snacks 的草稿，未发送。",
        scenario: "预测",
        origin: "已接受的在途来货行",
      },
    };

    for (const [loc, expectCopy] of Object.entries(locales)) {
      const res = await chrome.evaluate(`(async () => {
        globalThis.HolidayRushLanguage.setLanguage(${JSON.stringify(loc)});
        const first = document.getElementById('monday-draft-supplier');
        first.value = 'SUP-0005';
        first.dispatchEvent(new Event('change', { bubbles: true }));
        window.__copiedTexts = [];
        document.getElementById('monday-draft-copy').click();
        await new Promise((r) => setTimeout(r, 30));
        return {
          textarea: document.getElementById('monday-draft-text').value,
          copied: window.__copiedTexts[0] || '',
          facts: [...document.querySelectorAll(".mp-draft-fact-row .mp-action-item-title")].map(e => e.textContent),
          review: document.getElementById('monday-draft-review')?.open,
          reviewLabel: document.getElementById('monday-draft-review-label')?.textContent,
          origin_line: document.getElementById('monday-draft-origin').textContent.trim(),
          status: document.getElementById('monday-draft-copy-status').textContent.trim(),
          alt_note: (document.querySelector('.mp-draft-alt-note')?.textContent || '').trim(),
          group_rows: document.querySelectorAll("#monday-groups-card .rpg-row").length,
        };
      })()`);

      assert.equal(res.copied, res.textarea, `Copied text must match textarea exactly in ${loc}`);
      assert.ok(res.copied.startsWith(expectCopy.greeting), `Unexpected greeting in ${loc}: ${res.copied.slice(0, 40)}`);
      assert.equal(res.status, expectCopy.status);
      // Controlled scenario & origin labels translated in both internal origin line and copied text
      assert.ok(res.origin_line.includes(expectCopy.scenario), `Scenario label missing in origin line (${loc})`);
      assert.ok(res.origin_line.includes(expectCopy.origin), `Origin label missing in origin line (${loc})`);
      assert.ok(res.copied.includes(expectCopy.scenario), `Scenario label missing in copied text (${loc})`);
      assert.ok(res.copied.includes(expectCopy.origin), `Origin label missing in copied text (${loc})`);
      assert.equal(res.origin_line.includes("accepted_announced_lines"), false, `Raw enum leaked in origin line (${loc})`);
      assert.equal(res.copied.includes("accepted_announced_lines"), false, `Raw enum leaked in copied text (${loc})`);
      const [summary, line] = {
        en: ["Distinct orders: ", "Orders: "],
        "pt-BR": ["Pedidos distintos: ", "Pedidos: "],
        es: ["Pedidos distintos: ", "Pedidos: "],
        "zh-Hans": ["去重订单数：", "订单数："],
      }[loc];
      assert.ok(res.origin_line.includes(summary + "3"), `${loc}: count full IDs once per supplier`);
      assert.equal(res.copied.includes(summary), false);
      assert.equal(res.facts.length, 2);
      assert.ok(res.facts.every(f => f.includes(line + "2")));
      assert.equal(res.copied.split(line + "2").length - 1, 2);
      assert.ok(res.copied.includes("50e1fd5c") && res.copied.includes("02a33955"));
      // Alternative supplier visible in internal fact review, ABSENT from copied supplier message
      assert.ok(res.alt_note.includes("SUP-0003"), `Alternative supplier ID missing in internal review (${loc})`);
      assert.equal(res.copied.includes("SUP-0003"), false, `Alternative supplier ID leaked into copied message (${loc})`);
      assert.equal(res.copied.includes("Golden Oven Bakery"), false, `Alternative supplier name leaked into copied message (${loc})`);
      assert.equal(res.copied.includes("—"), false, `Em-dash must not appear in draft text (${loc})`);
      assert.equal(res.group_rows, 0, "The draft fixture supplies no group data");

      assert.equal(res.review, true, "Show the facts with the draft before copying");
      assert.ok(res.reviewLabel.includes("2"), "Show the number of demand lines");
      assert.ok(!res.copied.includes(res.reviewLabel));
      await chrome.evaluate(`document.getElementById('monday-draft-review-label').click()`);
      assert.equal(await chrome.evaluate(`document.getElementById('monday-draft-review').open`), false, "The operator can collapse the facts");

      // Filter to second supplier (SUP-0003) and confirm facts & text update
      const secondSupplier = await chrome.evaluate(`(async () => {
        const sel = document.getElementById('monday-draft-supplier');
        sel.value = 'SUP-0003';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const preview = document.getElementById('monday-draft-text');
        preview.focus();
        const firstCharacter = preview.selectionStart;
        const previewTop = preview.scrollTop;
        window.__copiedTexts = [];
        document.getElementById('monday-draft-copy').click();
        await new Promise((r) => setTimeout(r, 30));
        return {
          copied: window.__copiedTexts[0],
          text: document.getElementById('monday-draft-text').value,
          origin: document.getElementById("monday-draft-origin").textContent,
          review: document.getElementById('monday-draft-review').open,
          status: document.getElementById('monday-draft-copy-status').textContent,
          firstCharacter, previewTop,
          label: document.getElementById('monday-draft-review-label').textContent,
          has_alt: Boolean(document.querySelector('.mp-draft-alt-note')),
        };
      })()`);
      assert.equal(secondSupplier.firstCharacter, 0, "Tab starts the draft at the recipient");
      assert.equal(secondSupplier.previewTop, 0);
      assert.equal(secondSupplier.copied, secondSupplier.text);
      assert.equal(secondSupplier.status, expectCopy.status.replace("Prairie Crunch Snacks", "Golden Oven Bakery"));
      assert.ok(secondSupplier.text.includes("Golden Oven Bakery"));
      assert.ok(secondSupplier.text.includes("PART003"));
      assert.equal(secondSupplier.has_alt, false);
      assert.equal(secondSupplier.review, true, "Reopen the updated facts for the next supplier");
      assert.ok(secondSupplier.label.includes("1"));
      assert.ok(secondSupplier.origin.includes(summary + "1"), "Recalculate after switching supplier");
      assert.ok(secondSupplier.text.includes(line + "1"));
    }

    // A delayed copy of supplier A cannot confirm copying supplier B.
    const clipboardChecks = await chrome.evaluate(`(async () => {
      const sel = document.getElementById('monday-draft-supplier');
      const copy = document.getElementById('monday-draft-copy');
      const status = document.getElementById('monday-draft-copy-status');
      globalThis.HolidayRushLanguage.setLanguage("en");
      let finish;
      navigator.clipboard.writeText = () => new Promise(resolve => { finish = resolve; });
      copy.click();
      sel.value = 'SUP-0005';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      finish();
      await new Promise(resolve => setTimeout(resolve, 0));
      const late = status.textContent;
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
      document.execCommand = () => false;
      copy.click();
      const rejected = status.textContent;
      document.execCommand = command => {
        const field = document.getElementById('monday-draft-text');
        return command === "copy" && field.selectionStart === 0 && field.selectionEnd === field.value.length;
      };
      copy.click();
      return { late, rejected, accepted: status.textContent };
    })()`);
    assert.equal(clipboardChecks.late, "");
    assert.ok(clipboardChecks.rejected.includes("manually"));
    assert.equal(clipboardChecks.accepted, locales.en.status);

    // 3. Mobile 320px + dark mode: zero horizontal overflow
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 760, deviceScaleFactor: 2, mobile: true });
    await chrome.send("Page.navigate", { url: `${server.baseUrl}/monday.html` });
    await chrome.waitFor(`() => document.getElementById('monday-content')?.hidden === false`, 10000, "320px ready");
    const mobileCheck = await chrome.evaluate(`(() => {
      document.getElementById('monday-fold-parts').open = true;
      document.getElementById('monday-fold-drafts').open = true;
      document.querySelector('.rp-theme-toggle')?.click();
      return {
        theme: document.documentElement.dataset.rpTheme,
        scroll_width: document.documentElement.scrollWidth,
      };
    })()`);
    assert.equal(mobileCheck.theme, "night");
    assert.ok(mobileCheck.scroll_width <= 320, `320px overflow: ${mobileCheck.scroll_width}`);

    // Only the complete supplier draft for two exact cases on one line is a safe shortcut.
    const linked = structuredClone(FULL_FIXTURE);
    linked.supplier_drafts.reverse();
    const line = linked.supplier_drafts[1].items[0];
    linked.actions = line.affected_order_ids.map(id => ({
      kind: "confirm_lot", target: "shipment-one", shipment_ids: ["shipment-one"],
      skus: [line.sku], supplier_id: "SUP-0005", case: "/?case=" + id,
    }));
    async function loadCases(payload) {
      server.setMode(payload);
      await chrome.send("Page.navigate", { url: server.baseUrl + "/monday.html" });
      await chrome.waitFor("() => document.getElementById('monday-content')?.hidden === false");
    }
    await loadCases(linked);
    assert.equal(await chrome.evaluate("document.querySelectorAll('#monday-linked-draft').length"), 1);
    const jump = await chrome.evaluate(`(() => {
      const select = document.querySelector('#monday-draft-supplier');
      const before = select.value;
      document.querySelector('#monday-more-actions-summary').click();
      document.querySelector('#monday-linked-draft').click();
      return [before, select.value, document.activeElement === select,
        document.querySelector('#monday-fold-drafts').open, window.__copiedTexts.length];
    })()`);
    assert.deepEqual(jump, ["SUP-0003", "SUP-0005", true, true, 0]);
    const stale = await chrome.evaluate(`(async () => {
      const select = document.querySelector('#monday-draft-supplier');
      const copy = document.querySelector('#monday-draft-copy');
      const status = document.querySelector('#monday-draft-copy-status');
      const jump = document.querySelector('#monday-linked-draft');
      const other = () => {
        select.value = 'SUP-0003';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      };
      other();
      copy.click();
      await Promise.resolve();
      const prior = status.textContent;
      jump.click();
      const cleared = status.textContent;
      other();
      let finish;
      navigator.clipboard.writeText = () => new Promise(resolve => { finish = resolve; });
      copy.click();
      jump.click();
      finish();
      await Promise.resolve();
      return [Boolean(prior), cleared, status.textContent, select.value];
    })()`);
    assert.deepEqual(stale, [true, "", "", "SUP-0005"]);
    for (const mutate of [
      p => p.actions[1].skus.push("PART009"),
      p => p.actions[1].shipment_ids.push("shipment-two"),
      p => p.actions[1].supplier_id = "SUP-0003",
      p => p.actions[1].case = "/?case=02a33955",
      p => p.supplier_drafts[1].items.push(line),
      p => p.actions[1].case = p.actions[0].case,
      p => p.supplier_drafts.push(p.supplier_drafts[1]),
      p => p.supplier_drafts[1].items.push({
        ...line, needed_by: "2026-12-25", affected_order_ids: [line.affected_order_ids[0]],
      }),
    ]) {
      const payload = structuredClone(linked);
      mutate(payload);
      await loadCases(payload);
      assert.equal(await chrome.evaluate("document.querySelectorAll('#monday-linked-draft').length"), 0);
    }

    // 4. Legacy payload compatibility: no projected series, true empty state for drafts
    server.setMode("legacy");
    await chrome.send("Page.navigate", { url: `${server.baseUrl}/monday.html` });
    await chrome.waitFor(`() => document.getElementById('monday-content')?.hidden === false`, 10000, "legacy ready");
    const legacyCheck = await chrome.evaluate(`(() => ({
      has_supply: Boolean(document.querySelector('#monday-curve .mc-supply')),
      has_proj_supply: Boolean(document.querySelector('#monday-curve [data-series="projected_supply_cum"]')),
      drafts_empty_visible: !document.getElementById('monday-drafts-empty').hidden,
      drafts_body_hidden: document.getElementById('monday-drafts-body').hidden,
      draft_textarea_empty: document.getElementById('monday-draft-text').value === '',
    }))()`);
    assert.equal(legacyCheck.has_supply, true);
    assert.equal(legacyCheck.has_proj_supply, false);
    assert.equal(legacyCheck.drafts_empty_visible, true);
    assert.equal(legacyCheck.drafts_body_hidden, true);
    assert.equal(legacyCheck.draft_textarea_empty, true);
  } finally {
    await chrome.close();
    await server.close();
  }
});
