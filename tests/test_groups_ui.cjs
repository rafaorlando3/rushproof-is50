"use strict";
// Resolver em grupo (Claude, IS50 item 7): contract helpers, copy rules and a headless Chrome run.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { test } = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const OPERATOR_DIR = path.join(ROOT, "operator");
const groupsJs = fs.readFileSync(path.join(OPERATOR_DIR, "groups.js"), "utf8");
const groupsCss = fs.readFileSync(path.join(OPERATOR_DIR, "groups.css"), "utf8");
require(path.join(OPERATOR_DIR, "messages.js"));
const groups = require(path.join(OPERATOR_DIR, "groups.js"));

const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find((p) => fs.existsSync(p));
const SHA = "b".repeat(64);

function lane(ids, ships, extra, onTime) {
  return { extra_skus: extra, order_ids: ids, ship_by: ships, baskets: ids.length, earliest_ship_by: ships[0],
    joint_on_time: { "45": Math.max(0, onTime - 1), "60": onTime } };
}

// Totals by basket count (P1 5, P2 3, competition 2, P9 1) differ from the order by on-time count at 60 days.
const LIST = Object.freeze({
  snapshot_sha256: SHA, mode: "simulation", release_allowed: false, lives: ["45", "60"], protected: 3, held: 11,
  groups: [
    { key: "P1", main_sku: "P1", baskets: 5, earliest_ship_by: "2026-12-20", joint_on_time: { "45": 0, "60": 1 },
      reason: { kind: "main_part", only_this_sku: 2, with_other_skus: 3 },
      same_solution: lane(["p1a", "p1b"], ["2026-12-20", "2026-12-21"], [], 1),
      similar: [lane(["p1c"], ["2026-12-22"], ["P7"], 0), lane(["p1d"], ["2026-12-23"], ["P8"], 0),
        lane(["p1e"], ["2026-12-24"], ["P8", "P9"], 0)] },
    { key: "P2", main_sku: "P2", baskets: 3, earliest_ship_by: "2026-12-24", joint_on_time: { "45": 2, "60": 3 },
      reason: { kind: "main_part", only_this_sku: 3, with_other_skus: 0 },
      same_solution: lane(["p2a", "p2b", "p2c"], ["2026-12-24", "2026-12-25", "2026-12-26"], [], 3), similar: [] },
    { key: "competition", main_sku: null, baskets: 2, earliest_ship_by: "2026-12-18", joint_on_time: { "45": 2, "60": 2 },
      reason: { kind: "competition", baskets: 2 },
      same_solution: lane(["c1", "c2"], ["2026-12-18", "2026-12-19"], [], 2), similar: [] },
    { key: "P9", main_sku: "P9", baskets: 1, earliest_ship_by: "2026-12-30", joint_on_time: { "45": 1, "60": 1 },
      reason: { kind: "main_part", only_this_sku: 1, with_other_skus: 0 },
      same_solution: lane(["p9a"], ["2026-12-30"], [], 1), similar: [] },
  ],
});

test("copy and styles follow the project rules", () => {
  for (const source of [groupsJs, groupsCss]) {
    assert.doesNotMatch(source, /—/, "no em dash");
    assert.doesNotMatch(source, /liberad|\blote\b/i, "never released, never lote");
  }
  assert.doesNotMatch(groupsJs, /target\s*=\s*["']_blank/);
  assert.match(groupsJs, /"\/api\/monday\/groups"/);
  assert.match(groupsJs, /"\/api\/monday\/groups\/preview"/);
  assert.match(groupsCss, /focus-visible/);
  assert.match(groupsCss, /min-height:\s*44px/);
  assert.match(groupsCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(groupsCss, /html\[data-rp-theme="night"\]/);
  const keys = [...groupsJs.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
  const messages = globalThis.HolidayRushMessages;
  for (const key of new Set(keys)) {
    const entry = messages[key];
    assert.ok(Array.isArray(entry) && entry.length === 3 && entry.every((s) => s && !s.includes("—")), `translations for "${key}"`);
  }
});

test("queue order: on time at the chosen life, then the earliest ship date, then the key", () => {
  assert.deepEqual(groups.sortGroups(LIST.groups, "60").map((g) => g.key), ["P2", "competition", "P1", "P9"]);
  assert.deepEqual(groups.sortGroups(LIST.groups, "45").map((g) => g.key), ["competition", "P2", "P9", "P1"]);
  const tie = [{ key: "B", earliest_ship_by: "2026-12-20", joint_on_time: { "60": 1 } },
    { key: "A", earliest_ship_by: "2026-12-20", joint_on_time: { "60": 1 } },
    { key: "C", earliest_ship_by: "2026-12-19", joint_on_time: { "60": 1 } }];
  assert.deepEqual(groups.sortGroups(tie, "60").map((g) => g.key), ["C", "A", "B"]);
  assert.deepEqual(groups.splitSmall(groups.sortGroups(LIST.groups, "60")).small.map((g) => g.key), ["P2", "competition", "P9"]);
});

test("recommendation, most urgent basket and preview validation", () => {
  const p1 = LIST.groups[0];
  assert.equal(groups.recommendLane(p1, "60"), p1.same_solution);
  assert.deepEqual(groups.mostUrgent(p1), { id: "p1a", ship: "2026-12-20" });
  const request = { life_days: 60, selected_order_ids: ["p1a", "p1b", "p1c"], excluded_order_ids: ["p1a"] };
  const ok = { mode: "simulation", release_allowed: false, snapshot_sha256: SHA, life_days: 60, checked: 2, joint_on_time: 1, on_time_order_ids: ["p1b"], excluded_order_ids: ["p1a"] };
  assert.equal(groups.previewProblem(ok, request, SHA), null);
  assert.equal(groups.previewProblem({ ...ok, snapshot_sha256: "c".repeat(64) }, request, SHA), "snapshot");
  assert.equal(groups.previewProblem({ ...ok, life_days: 45 }, request, SHA), "life");
  assert.equal(groups.previewProblem({ ...ok, on_time_order_ids: ["p1a"] }, request, SHA), "baskets outside the selection");
  assert.equal(groups.previewProblem({ ...ok, joint_on_time: 2 }, request, SHA), "counts do not match the baskets");
  assert.equal(groups.previewProblem({ ...ok, release_allowed: true }, request, SHA), "not a simulation answer");
  assert.ok(groups.validList(LIST));
  assert.ok(!groups.validList({ ...LIST, release_allowed: true }));
});

// ---- Headless Chrome ----------------------------------------------------------------------------------

function startServer() {
  const calls = [];
  let mode = "ok";
  let summaryResponse = { code: 503, body: { status: "monday_group_summary_unavailable" }, delayMs: 0 };
  let delayFirst = 0;
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<script src="/messages.js"></script><script src="/language.js"></script><link rel="stylesheet" href="/shell.css"><link rel="stylesheet" href="/groups.css"></head>
<body class="rushproof"><main><section data-rushproof-groups></section></main><script src="/groups.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const json = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/") { res.writeHead(200, { "Content-Type": "text/html" }); res.end(page); return; }
    if (url.pathname === "/api/monday/groups") { calls.push({ path: url.pathname }); json(200, LIST); return; }
    if (url.pathname.startsWith("/api/monday/groups/")) {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        calls.push({ path: url.pathname, body });
        if (url.pathname.endsWith("/summary")) {
          const snap = { ...summaryResponse };
          setTimeout(() => json(snap.code, snap.body), snap.delayMs || 0);
          return;
        }
        if (mode === "stale-snapshot") { json(409, { error: "snapshot changed" }); return; }
        const kept = body.selected_order_ids.filter((id) => !body.excluded_order_ids.includes(id));
        // Fake joint pass: one unit per main part; the earliest kept basket of P1 gets it, P2, competition and P9 all fit.
        const p1 = kept.filter((id) => id.startsWith("p1")).sort()[0];
        const onTime = kept.filter((id) => !id.startsWith("p1") || id === p1);
        const answer = { mode: "simulation", release_allowed: false, snapshot_sha256: SHA, life_days: body.life_days, protected: 3,
          checked: kept.length, joint_on_time: onTime.length, on_time_order_ids: onTime, excluded_order_ids: body.excluded_order_ids };
        const wait = delayFirst ? delayFirst : 0;
        delayFirst = 0;
        setTimeout(() => json(200, answer), wait);
      });
      return;
    }
    const target = path.resolve(OPERATOR_DIR, url.pathname.replace(/^\/+/, ""));
    if (!target.startsWith(OPERATOR_DIR) || !fs.existsSync(target)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": target.endsWith(".css") ? "text/css" : "text/javascript" });
    res.end(fs.readFileSync(target));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    base: `http://127.0.0.1:${server.address().port}/`, calls,
    setMode(next) { mode = next; },
    setSummary(next) { summaryResponse = next; },
    delayNext(ms) { delayFirst = ms; },
    close: () => new Promise((r) => server.close(r)),
  })));
}

async function chrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "is50-groups-"));
  const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--disable-gpu", "about:blank"];
  if (process.getuid && process.getuid() === 0) args.unshift("--no-sandbox");
  const proc = spawn(CHROME, args, { stdio: ["ignore", "pipe", "pipe"] });
  const ws = await new Promise((resolve, reject) => {
    let err = "";
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout: " + err)), 15000);
    proc.stderr.on("data", (c) => { err += c; const m = err.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const port = new URL(ws).port;
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => socket.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); socket.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expression, label, ms = 8000) => {
    const start = Date.now();
    while (Date.now() - start < ms) { if (await evaluate(`Boolean(${expression})`)) return; await new Promise((r) => setTimeout(r, 40)); }
    throw new Error("timed out waiting for " + label);
  };
  await send("Page.enable");
  await send("Runtime.enable");
  return { send, evaluate, waitFor, close: async () => { socket.close(); proc.kill("SIGTERM"); await new Promise((r) => setTimeout(r, 150)); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("headless Chrome: select all, real recompute per exception, stale answers, snapshot change, undo, 320px", async (t) => {
  if (!CHROME) { t.skip("Google Chrome binary not found on this machine"); return; }
  const server = await startServer();
  const browser = await chrome();
  try {
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await browser.send("Page.navigate", { url: server.base });
    await browser.waitFor("document.querySelectorAll('.rpg-row').length === 4", "group rows");
    assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.rpg-row')].map(n => n.dataset.key)"), ["P1", "P2", "competition", "P9"]);
    assert.equal(await browser.evaluate("document.querySelector('.rpg-small-title')?.textContent"), "Others");
    assert.equal(server.calls.filter((c) => c.path.endsWith("/summary")).length, 0, "no AI call before a click");

    await browser.evaluate("document.getElementById('rpg-mark-all').click()");
    await browser.waitFor("!document.querySelector('.rpg-bar').hidden", "selection bar");
    assert.equal(await browser.evaluate("document.querySelector('.rpg-bar-count').textContent"), "4 groups marked · 11 orders");
    await browser.evaluate("document.querySelector('.rpg-bar .btn-primary').click()");
    await browser.waitFor("document.querySelector('.rpg-big')", "preview count");
    assert.equal(await browser.evaluate("document.querySelector('.rpg-big').textContent"), "Joint simulation: orders on time · 7 of 11");
    const first = server.calls.filter((c) => c.path.endsWith("/preview"))[0].body;
    assert.equal(first.snapshot_sha256, SHA);
    assert.equal(first.life_days, 60);
    assert.equal(first.selected_order_ids.length, 11);
    assert.ok(!("lots" in first) && !("stock" in first), "the page sends no stock data");

    // Exception: leaving p1a out gives its unit to p1b in the server's new joint pass.
    server.delayNext(700);
    await browser.evaluate("document.getElementById('rpg-b-p1c').click()");
    await browser.evaluate("document.getElementById('rpg-b-p1a').click()");
    await browser.waitFor("document.querySelector('.rpg-big') && !document.querySelector('.rpg-busy')", "latest preview");
    assert.equal(await browser.evaluate("document.querySelector('.rpg-big').textContent"), "Joint simulation: orders on time · 7 of 9");
    await new Promise((r) => setTimeout(r, 900)); // the delayed, older answer arrives now and must be ignored
    assert.equal(await browser.evaluate("document.querySelector('.rpg-big').textContent"), "Joint simulation: orders on time · 7 of 9");
    assert.equal(await browser.evaluate("document.querySelector('label[for=rpg-b-p1b] .rpg-tag').textContent"), "Order on time");
    assert.equal(await browser.evaluate("document.querySelector('label[for=rpg-b-p1a] .rpg-tag').textContent"), "Order left out");

    await browser.evaluate("document.querySelector('.rpg-sheet-foot .btn-primary').click()");
    await browser.waitFor("document.querySelector('.rpg-toast')", "toast");
    assert.match(await browser.evaluate("document.querySelector('.rpg-toast p').textContent"), /orders on time · 7 of 9\. Nothing changed in the warehouse\./);
    assert.equal(await browser.evaluate("document.querySelectorAll('.rpg-recorded').length"), 4);
    await browser.evaluate("document.querySelector('.rpg-toast .btn').click()");
    assert.equal(await browser.evaluate("document.querySelectorAll('.rpg-recorded').length"), 0, "undo reverts only the page state");

    await browser.evaluate("document.querySelector('.rpg-bar .btn-secondary').click()");
    await browser.waitFor("document.querySelector('.rpg-ai-error')", "AI error");
    assert.match(await browser.evaluate("document.querySelector('.rpg-ai-error').textContent"), /the AI is not turned on in this server\. The calculated facts above still hold\./);

    server.setMode("stale-snapshot");
    await browser.evaluate("document.querySelector('.rpg-bar .btn-primary').click()");
    await browser.waitFor("document.querySelector('.rpg-sheet .rpg-error')", "snapshot message");
    assert.match(await browser.evaluate("document.querySelector('.rpg-sheet .rpg-error').textContent"), /Reload the list/);
    server.setMode("ok");

    await browser.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
    await browser.send("Page.navigate", { url: server.base });
    await browser.waitFor("document.querySelectorAll('.rpg-row').length === 4", "rows at 320px");
    assert.equal(await browser.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), true, "no sideways scroll at 320px");
  } finally {
    await browser.close();
    await server.close();
  }
});

test("summary contract helpers validate focus/sku/counts and classify quota, busy, and failure", () => {
  assert.deepEqual(
    groups.parseSummaryAnswer({ checked: 11, joint_on_time: 7, focus: "main_part", sku: "PART004" }),
    { checked: 11, joint_on_time: 7, focus: "main_part", sku: "PART004" }
  );
  assert.deepEqual(
    groups.parseSummaryAnswer({ checked: 11, joint_on_time: 7, focus: "timing", sku: "IGNORED" }),
    { checked: 11, joint_on_time: 7, focus: "timing", sku: null }
  );
  assert.deepEqual(
    groups.parseSummaryAnswer({ checked: 11, joint_on_time: 7, focus: "competition" }),
    { checked: 11, joint_on_time: 7, focus: "competition", sku: null }
  );
  assert.equal(groups.parseSummaryAnswer({ checked: 11, joint_on_time: 7, focus: "main_part" }), null);
  assert.equal(groups.parseSummaryAnswer({ checked: 5, joint_on_time: 6, focus: "timing" }), null);
  assert.equal(groups.parseSummaryAnswer({ checked: "5", joint_on_time: 2, focus: "timing" }), null);
  assert.equal(groups.parseSummaryAnswer({ checked: 5, joint_on_time: 2, focus: "unknown" }), null);

  assert.equal(groups.summaryErrorKey({ status: 429 }, { status: "quota" }), "the AI summary quota was reached");
  assert.equal(groups.summaryErrorKey({ status: 503 }, { status: "monday_group_summary_busy" }), "the AI summary service is busy right now");
  assert.equal(groups.summaryErrorKey({ status: 503 }, { status: "monday_group_summary_unavailable" }), "the AI is not turned on in this server");
  assert.equal(groups.summaryErrorKey({ status: 503 }, { status: "monday_group_summary_failed" }), "the summary request could not be completed");
  assert.equal(groups.summaryErrorKey({ status: 500 }, { error: "boom" }), "the summary request could not be completed");
});

test("headless Chrome: AI summary 200 in 4 locales without auto-refetch, quota/503 errors, stale guards, and juror path to basket", async (t) => {
  if (!CHROME) { t.skip("Google Chrome binary not found on this machine"); return; }
  const server = await startServer();
  const browser = await chrome();
  try {
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await browser.send("Page.navigate", { url: server.base });
    await browser.waitFor("document.querySelectorAll('.rpg-row').length === 4", "group rows");

    // Item 8 check: juror can reach a concrete held basket link in the same tab from the group detail
    const basketLink = await browser.evaluate(`(() => {
      const a = document.querySelector('a[href^="/?case="]');
      return a ? { href: a.getAttribute('href'), target: a.getAttribute('target') } : null;
    })()`);
    assert.ok(basketLink && basketLink.href.startsWith("/?case="), "juror path to held basket present");
    assert.equal(basketLink.target, null, "opens basket in same tab");

    await browser.evaluate("document.getElementById('rpg-mark-all').click()");
    await browser.waitFor("!document.querySelector('.rpg-bar').hidden", "selection bar");

    // 1. 200 OK with focus="main_part" and sku="PART004": verify local short copy in all 4 locales with ZERO extra requests
    server.setSummary({ code: 200, body: { checked: 11, joint_on_time: 7, focus: "main_part", sku: "PART004" }, delayMs: 450 });
    await browser.evaluate("document.querySelector('.rpg-bar .btn-secondary').click()");
    assert.deepEqual(await browser.evaluate(`(() => {
      globalThis.HolidayRushLanguage.setLanguage('pt-BR');
      return [document.querySelector('#rpg-ai-button').disabled, Boolean(document.querySelector('.rpg-ai-wait'))];
    })()`), [true, true], "changing language keeps the pending request visible and the button disabled");
    await browser.waitFor("document.querySelector('.rpg-ai-card .rpg-ai-text')", "AI summary 200 card");
    assert.equal(await browser.evaluate("document.querySelector('#rpg-ai-button').disabled"), false);
    const callsAfterFirst = server.calls.filter((c) => c.path.endsWith("/summary")).length;
    assert.equal(callsAfterFirst, 1);

    const localeExpectations = {
      en: { button: "Suggest a point of attention (AI)", label: "AI suggestion, check the facts", text: "Simulation: orders on time · 7 of 11. Main watchpoint: missing part PART004." },
      "pt-BR": { button: "Sugerir ponto de atenção (IA)", label: "Sugestão da IA, confira os fatos", text: "Simulação: pedidos no prazo · 7 de 11. Ponto principal: falta da peça PART004." },
      es: { button: "Sugerir un punto de atención (IA)", label: "Sugerencia de la IA, verifica los datos", text: "Simulación: pedidos a tiempo · 7 de 11. Punto principal: falta de la pieza PART004." },
      "zh-Hans": { button: "建议关注点（AI）", label: "AI 建议，请核对事实", text: "模拟：11 个订单中 7 个按时。重点关注：缺少零件 PART004。" },
    };
    for (const [loc, exp] of Object.entries(localeExpectations)) {
      const rendered = await browser.evaluate(`(() => {
        globalThis.HolidayRushLanguage.setLanguage(${JSON.stringify(loc)});
        return {
          button: document.getElementById('rpg-ai-button')?.textContent || '',
          label: document.querySelector('.rpg-ai-card .rpg-ai-label')?.textContent || '',
          text: document.querySelector('.rpg-ai-card .rpg-ai-text')?.textContent || '',
        };
      })()`);
      assert.equal(rendered.button, exp.button);
      assert.equal(rendered.label, exp.label);
      assert.equal(rendered.text, exp.text);
      assert.equal(rendered.text.includes("—"), false);
    }
    assert.equal(
      server.calls.filter((c) => c.path.endsWith("/summary")).length,
      callsAfterFirst,
      "changing language must not trigger automatic summary requests"
    );

    // 2. 200 OK with focus="timing" (must NOT show any SKU)
    await browser.evaluate("globalThis.HolidayRushLanguage.setLanguage('en')");
    server.setSummary({ code: 200, body: { checked: 11, joint_on_time: 9, focus: "timing", sku: "SHOULD_NOT_SHOW" }, delayMs: 0 });
    await browser.evaluate("document.querySelector('.rpg-bar .btn-secondary').click()");
    await browser.waitFor("document.querySelector('.rpg-ai-card .rpg-ai-text')?.textContent.includes('timing')", "timing focus");
    const timingText = await browser.evaluate("document.querySelector('.rpg-ai-card .rpg-ai-text').textContent");
    assert.equal(timingText, "Simulation: orders on time · 9 of 11. Check the projected timing before recording a plan.");
    assert.equal(timingText.includes("SHOULD_NOT_SHOW"), false);

    // 3. Translated quota (429) and busy (503) errors while keeping facts intact
    server.setSummary({ code: 429, body: { status: "quota_exceeded" }, delayMs: 0 });
    await browser.evaluate("document.querySelector('.rpg-bar .btn-secondary').click()");
    await browser.waitFor("document.querySelector('.rpg-ai-error')?.textContent.includes('quota')", "quota error");
    assert.equal(await browser.evaluate("document.querySelectorAll('.rpg-row').length"), 4, "facts kept on quota error");

    server.setSummary({ code: 503, body: { status: "busy" }, delayMs: 0 });
    await browser.evaluate("document.querySelector('.rpg-bar .btn-secondary').click()");
    await browser.waitFor("document.querySelector('.rpg-ai-error')?.textContent.includes('busy')", "busy 503 error");
    assert.equal(await browser.evaluate("document.querySelectorAll('.rpg-row').length"), 4, "facts kept on 503 busy error");

    // 4. Stale 200 response ignored when life_days changes mid-flight
    server.setSummary({ code: 200, body: { checked: 11, joint_on_time: 7, focus: "competition" }, delayMs: 400 });
    await browser.evaluate("document.querySelector('.rpg-bar .btn-secondary').click()");
    await browser.evaluate("document.getElementById('rpg-life-45').click()");
    await new Promise((r) => setTimeout(r, 550));
    assert.equal(await browser.evaluate("document.querySelector('.rpg-ai-card')"), null, "stale 200 after life change must be ignored");

    // 5. Stale 503 error ignored when selection changes mid-flight
    server.setSummary({ code: 503, body: { status: "busy" }, delayMs: 400 });
    await browser.evaluate("document.querySelector('.rpg-bar .btn-secondary').click()");
    await browser.evaluate("document.querySelector('.rpg-row[data-key=\"P9\"] .rpg-mark').click()");
    await new Promise((r) => setTimeout(r, 550));
    assert.equal(await browser.evaluate("document.querySelector('.rpg-ai-error')"), null, "stale 503 after selection change must be ignored");
  } finally {
    await browser.close();
    await server.close();
  }
});

// ---- IS50-RETOMADA-0649: busy preview (HTTP 503 monday_group_simulation_busy), retry and stale answers ----
// No browser: a small fake DOM runs the real messages.js, language.js and groups.js in a vm context. The fake
// fetch hands every preview back to the test, which answers it explicitly, so no timer or sleep is involved.
// Run only these: node --test --test-name-pattern="busy preview" tests/test_groups_ui.cjs
const vm = require("node:vm");

class FakeNode {
  constructor(doc, tag) {
    Object.assign(this, { ownerDocument: doc, tagName: String(tag).toUpperCase(), children: [], parentNode: null,
      attributes: new Map(), dataset: {}, listeners: new Map(), hidden: false, disabled: false, checked: false,
      type: "", value: "", open: false, htmlFor: "", tabIndex: 0, style: {}, _text: "", className: "" });
  }
  get id() { return this.attributes.get("id") || ""; }
  set id(v) { this.attributes.set("id", String(v)); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this._text = String(v); }
  get classList() {
    const node = this;
    const list = () => String(node.className || "").split(/\s+/).filter(Boolean);
    const set = (items) => { node.className = [...new Set(items)].join(" "); };
    return { add: (...c) => set([...list(), ...c]), remove: (...c) => set(list().filter((x) => !c.includes(x))),
      contains: (c) => list().includes(c),
      toggle: (c, force) => { const on = force === undefined ? !list().includes(c) : Boolean(force); set(on ? [...list(), c] : list().filter((x) => x !== c)); return on; } };
  }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument.body; }
  setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === "open") this.open = true; }
  getAttribute(k) {
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    if (k === "tabindex" && !this.attributes.has(k)) return null;
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  hasAttribute(k) { return this.getAttribute(k) !== null; }
  removeAttribute(k) { this.attributes.delete(k); }
  _adopt(child) { if (child.parentNode) child.remove(); child.parentNode = this; return child; }
  append(...kids) { for (const k of kids) { if (k === null || k === undefined) continue; this.children.push(this._adopt(typeof k === "string" ? fakeText(this.ownerDocument, k) : k)); } }
  prepend(...kids) { const old = this.children; this.children = []; this.append(...kids); this.children.push(...old); }
  replaceChildren(...kids) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this._text = ""; this.append(...kids); }
  insertBefore(node, ref) { this._adopt(node); const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, node); return node; }
  remove() { if (this.parentNode) { const p = this.parentNode; p.children.splice(p.children.indexOf(this), 1); this.parentNode = null; } }
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  removeEventListener() {}
  dispatchEvent(event) {
    const ev = { target: this, currentTarget: this, preventDefault() { this.defaultPrevented = true; }, ...event };
    for (const fn of this.listeners.get(ev.type) || []) fn({ ...ev, currentTarget: this });
    return true;
  }
  click() {
    if (this.disabled) return;
    const box = this.tagName === "INPUT" && this.type === "checkbox";
    if (box) this.checked = !this.checked; // a real click on a checkbox toggles it and fires change
    this.dispatchEvent({ type: "click" });
    if (box) this.dispatchEvent({ type: "change" });
  }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  showModal() { this.open = true; this._returnTo = this.ownerDocument.activeElement; }
  close() {
    if (!this.open && !this.attributes.has("open")) return;
    this.open = false;
    this.attributes.delete("open");
    // Browser order when doc.closeQueue is set: focus goes back to the opener at once, the close event comes later.
    const queue = this.ownerDocument.closeQueue;
    if (!queue) return void this.dispatchEvent({ type: "close" });
    if (this._returnTo?.isConnected) this._returnTo.focus();
    queue.push(this);
  }
  matches(selector) { return selector.split(",").some((s) => matchChain(this, s.trim().split(/\s+/))); }
  closest(selector) { for (let n = this; n && n.tagName; n = n.parentNode) if (n.matches && n.matches(selector)) return n; return null; }
  querySelectorAll(selector) { const out = []; const walk = (n) => n.children.forEach((c) => { if (c.tagName !== "#TEXT") { if (c.matches(selector)) out.push(c); walk(c); } }); walk(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
function fakeText(doc, value) { const n = new FakeNode(doc, "#text"); n._text = String(value); return n; }

function matchCompound(node, compound) {
  if (!node || node.tagName === "#TEXT" || !node.tagName) return false;
  const parts = compound.match(/(^[a-zA-Z][\w-]*)|(#[\w-]+)|(\.[\w-]+)|(\[[^\]]+\])/g) || [];
  if (parts.join("") !== compound) throw new Error("selector not supported by the fake DOM: " + compound);
  return parts.every((part) => {
    if (part[0] === "#") return node.id === part.slice(1);
    if (part[0] === ".") return node.classList.contains(part.slice(1));
    if (part[0] === "[") {
      const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
      const value = node.getAttribute(m[1]);
      return m[2] === undefined ? value !== null : value === m[2];
    }
    return node.tagName === part.toUpperCase();
  });
}
function matchChain(node, chain) {
  if (!matchCompound(node, chain[chain.length - 1])) return false;
  let rest = chain.slice(0, -1);
  for (let n = node.parentNode; rest.length && n; n = n.parentNode) if (matchCompound(n, rest[rest.length - 1])) rest = rest.slice(0, -1);
  return rest.length === 0;
}

function fakeDocument() {
  const doc = { readyState: "complete", documentElement: { lang: "en" }, listeners: new Map(), title: "" };
  doc.body = new FakeNode(doc, "body");
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new FakeNode(doc, tag);
  doc.createElementNS = (_, tag) => new FakeNode(doc, tag);
  doc.getElementById = (id) => doc.body.querySelector("#" + id);
  doc.querySelectorAll = (s) => doc.body.querySelectorAll(s);
  doc.querySelector = (s) => doc.body.querySelector(s);
  doc.addEventListener = (type, fn) => { if (!doc.listeners.has(type)) doc.listeners.set(type, []); doc.listeners.get(type).push(fn); };
  doc.removeEventListener = () => {};
  doc.dispatchEvent = (ev) => { (doc.listeners.get(ev.type) || []).forEach((fn) => fn(ev)); return true; };
  return doc;
}

// One page with the real scripts and a fetch whose previews wait for the test.
function bootPanel(lang, list = LIST) {
  const doc = fakeDocument();
  const ctx = { document: doc, console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, Boolean, Set, Map,
    Error, setTimeout, clearTimeout, AbortController,
    CSS: { escape: (v) => String(v).replace(/["\\]/g, "\\$&") },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const file of ["messages.js", "language.js", "groups.js"]) {
    vm.runInContext(fs.readFileSync(path.join(OPERATOR_DIR, file), "utf8"), ctx, { filename: file });
  }
  ctx.HolidayRushLanguage.setLanguage(lang);
  const calls = [];
  const fetch = (url, options = {}) => {
    if (!String(url).endsWith("/preview") && !String(url).endsWith("/summary")) {
      calls.push({ url, body: null });
      return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(list)) });
    }
    return new Promise((resolve) => {
      calls.push({ url, body: JSON.parse(options.body), answer(status, body) {
        resolve({ ok: status >= 200 && status < 300, status, json: async () => (body === undefined ? Promise.reject(new Error("no json")) : body) });
      } });
    });
  };
  const root = doc.createElement("div");
  root.id = "monday-groups";
  doc.body.append(root);
  const panel = ctx.RushProofGroups.mount(root, { fetch });
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  const q = (s) => doc.querySelector(s);
  const previews = () => calls.filter((c) => String(c.url).endsWith("/preview"));
  return { doc, ctx, calls, previews, flush, q, panel, groups: ctx.RushProofGroups,
    async open() {
      await flush();
      q("#rpg-mark-all").click();
      q(".rpg-bar .btn-primary").click();
      await flush();
    },
    status: () => q(".rpg-sheet .rpg-sheet-status"),
    record: () => [...q(".rpg-sheet").querySelectorAll("button")].find((b) => b.dataset.focusKey === "record"),
    box: (id) => q("#rpg-b-" + id),
    toggle(id) { const box = q("#rpg-b-" + id); box.focus(); box.checked = !box.checked; box.dispatchEvent({ type: "change" }); },
  };
}

// The server's answer for a request: a valid joint simulation where the first `on` kept baskets are on time.
function okAnswer(body, on) {
  const kept = body.selected_order_ids.filter((id) => !body.excluded_order_ids.includes(id));
  const onTime = kept.slice(0, on);
  return { snapshot_sha256: body.snapshot_sha256 ?? SHA, life_days: body.life_days, protected: 3, checked: kept.length, joint_on_time: onTime.length,
    on_time_order_ids: onTime, excluded_order_ids: [...body.excluded_order_ids], mode: "simulation", release_allowed: false };
}
const BUSY = Object.freeze({ status: "monday_group_simulation_busy" });
const BUSY_TEXT = {
  "en": "Simulations are busy. Your selection is still here. Try again shortly.",
  "pt-BR": "As simulações estão ocupadas. Sua seleção foi mantida. Tente novamente em breve.",
  "es": "Las simulaciones están ocupadas. Tu selección sigue aquí. Vuelve a intentarlo en breve.",
  "zh-Hans": "模拟服务繁忙，已保留你的选择。请稍后重试。"
};

test("busy preview: only HTTP 503 with monday_group_simulation_busy is the busy case", () => {
  assert.equal(groups.isSimulationBusy(503, BUSY), true);
  for (const [status, body] of [[503, { status: "monday_group_simulation_unavailable" }], [503, null], [503, undefined],
    [503, "monday_group_simulation_busy"], [503, [BUSY]], [409, BUSY], [429, BUSY], [500, BUSY], [200, BUSY],
    ["503", BUSY], [503, { status: "monday_group_summary_busy" }]]) {
    assert.equal(groups.isSimulationBusy(status, body), false, JSON.stringify([status, body]));
  }
  assert.equal(groups.BUSY_KEY, BUSY_TEXT.en);
  assert.doesNotMatch(Object.values(BUSY_TEXT).join(" "), /[—;]/);
});

test("busy preview: message, kept selection, one click per retry, focus in the dialog, fresh result (4 languages)", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = bootPanel(lang);
    await ui.open();
    assert.equal(ui.previews().length, 1);
    ui.previews()[0].answer(200, okAnswer(ui.previews()[0].body, 7));
    await ui.flush();
    assert.ok(ui.q(".rpg-big"), lang + ": first result shown");

    // An exception starts a new simulation. While it runs, nothing of the older answer is shown or recordable.
    ui.toggle("p1a");
    assert.equal(ui.previews().length, 2);
    assert.ok(ui.q(".rpg-busy"), lang + ": waiting");
    assert.equal(ui.q(".rpg-big"), null, lang + ": no older result while waiting");
    assert.equal(ui.record().disabled, true);
    for (const tag of ui.q(".rpg-sheet").querySelectorAll(".rpg-tag")) {
      assert.ok(["", ui.ctx.HolidayRushLanguage.text("Order left out")].includes(tag.textContent), lang + ": no older basket status");
    }

    // The third simultaneous preview is refused by the server.
    ui.previews()[1].answer(503, BUSY);
    await ui.flush();
    const status = ui.status();
    const error = status.querySelector(".rpg-error");
    assert.equal(error.textContent, BUSY_TEXT[lang]);
    const retry = status.querySelector(".rpg-retry");
    assert.equal(retry.tagName, "BUTTON");
    assert.equal(retry.textContent, ui.ctx.HolidayRushLanguage.text("Try again"));
    assert.equal(ui.q(".rpg-big"), null);
    assert.equal(ui.record().disabled, true, lang + ": nothing to record after the error");
    ui.record().click();
    assert.equal(ui.box("p1a").checked, false, lang + ": selection kept");
    assert.equal(ui.box("p1b").checked, true);
    assert.equal(ui.doc.activeElement, ui.box("p1a"), lang + ": focus stays where the person was");
    await ui.flush();
    assert.equal(ui.previews().length, 2, lang + ": no automatic retry");

    // Keyboard: the person reaches Try again and presses Enter (a click). Two presses, one attempt.
    retry.focus();
    retry.click();
    retry.click();
    assert.equal(ui.previews().length, 3, lang + ": one click, one attempt");
    assert.deepEqual(ui.previews()[2].body.excluded_order_ids, ["p1a"], lang + ": same selection sent again");
    assert.ok(ui.q(".rpg-busy"));
    assert.ok(ui.q(".rpg-sheet").contains(ui.doc.activeElement), lang + ": focus stays in the dialog while waiting");
    assert.notEqual(ui.doc.activeElement, ui.doc.body);

    // Busy again: focus goes back to the new Try again.
    ui.previews()[2].answer(503, BUSY);
    await ui.flush();
    assert.equal(ui.doc.activeElement, ui.q(".rpg-retry"), lang + ": focus on the new retry");
    ui.q(".rpg-retry").click();
    ui.previews()[3].answer(200, okAnswer(ui.previews()[3].body, 6));
    await ui.flush();
    assert.ok(ui.q(".rpg-big").textContent.includes("6"), lang + ": updated result");
    assert.equal(ui.q(".rpg-retry"), null);
    assert.equal(ui.q(".rpg-sheet .rpg-error"), null);
    assert.ok(ui.q(".rpg-sheet").contains(ui.doc.activeElement), lang + ": focus still in the dialog");
    assert.equal(ui.record().disabled, false);
    assert.equal(ui.previews().length, 4);
    assert.equal(ui.calls.filter((c) => String(c.url).includes("summary")).length, 0, "no AI call");
  }
});

test("busy preview: answers that were overtaken, closed sheets and other errors keep their own handling", async () => {
  // A busy answer to an older request is ignored once a newer one was sent.
  let ui = bootPanel("en");
  await ui.open();
  ui.previews()[0].answer(200, okAnswer(ui.previews()[0].body, 7));
  await ui.flush();
  ui.toggle("p1a");
  ui.toggle("p1b");
  ui.previews()[1].answer(503, BUSY);
  await ui.flush();
  assert.equal(ui.q(".rpg-sheet .rpg-error"), null, "overtaken busy answer ignored");
  assert.ok(ui.q(".rpg-busy"));
  ui.previews()[2].answer(200, okAnswer(ui.previews()[2].body, 5));
  await ui.flush();
  assert.ok(ui.q(".rpg-big").textContent.includes("5"));

  // An older success arriving after a busy answer to the newest request does not bring the old result back.
  ui.toggle("p1c");
  ui.toggle("p1d");
  ui.previews()[4].answer(503, BUSY);
  await ui.flush();
  ui.previews()[3].answer(200, okAnswer(ui.previews()[3].body, 9));
  await ui.flush();
  assert.equal(ui.q(".rpg-big"), null, "overtaken success ignored");
  assert.ok(ui.q(".rpg-retry"), "busy state kept");
  assert.equal(ui.record().disabled, true, "the overtaken result cannot be recorded");
  const onTimeLabel = ui.ctx.HolidayRushLanguage.text("Order on time");
  assert.ok(ui.q(".rpg-sheet").querySelectorAll(".rpg-tag").every((tag) => tag.textContent !== onTimeLabel), "no basket status from the overtaken answer");

  // Closing the sheet (cancel) while waiting: a late busy answer changes nothing.
  ui.q(".rpg-retry").click();
  ui.q(".rpg-sheet").close();
  ui.previews()[5].answer(503, BUSY);
  await ui.flush();
  assert.equal(ui.q(".rpg-sheet"), null);
  assert.equal(ui.q(".rpg-error"), null);

  // Other 503 answers, a 503 without a body and a 429 with the busy status keep the generic error.
  for (const [status, body] of [[503, { status: "monday_group_simulation_unavailable" }], [503, undefined], [429, BUSY], [500, BUSY]]) {
    ui = bootPanel("pt-BR");
    await ui.open();
    ui.previews()[0].answer(status, body);
    await ui.flush();
    const error = ui.q(".rpg-sheet .rpg-error");
    assert.ok(error, JSON.stringify([status, body]));
    assert.notEqual(error.textContent, BUSY_TEXT["pt-BR"]);
    assert.equal(ui.q(".rpg-retry"), null, "generic error has its own retry");
    assert.equal(ui.record().disabled, true);
  }

  // 409 keeps its snapshot message and Reload.
  ui = bootPanel("en");
  await ui.open();
  ui.previews()[0].answer(409, { status: "monday_group_snapshot_changed", snapshot_sha256: SHA });
  await ui.flush();
  assert.equal(ui.q(".rpg-sheet .rpg-error").textContent, "The data changed since this list was loaded. Reload the list.");
  assert.equal(ui.q(".rpg-retry"), null);
});

test("busy preview: the busy message is translated for every panel language", () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = bootPanel(lang);
    assert.equal(ui.groups.busyText(), BUSY_TEXT[lang]);
  }
});

// Shared 8-character code (IS50-GRUPOS-1740). Synthetic canonical IDs: A1/A2 share "abcd1234" across two groups on
// the same date, V1 shares "5555aaaa" with H1 in a group that is not marked, so H1 never shows in the sheet.
const ID = (head, tail) => head + "-0000-4000-8000-" + tail;
const A1 = ID("abcd1234", "000000000001"), A2 = ID("abcd1234", "000000000002"), U1 = ID("11112222", "000000000003");
const V1 = ID("5555aaaa", "000000000004"), H1 = ID("5555aaaa", "000000000005"), U2 = ID("99990000", "000000000006");
const SHARED = Object.freeze({
  snapshot_sha256: SHA, mode: "simulation", release_allowed: false, lives: ["45", "60"], protected: 0, held: 6,
  groups: [
    { key: "G1", main_sku: "P1", baskets: 2, earliest_ship_by: "2026-12-20", joint_on_time: { "45": 1, "60": 2 },
      reason: { kind: "main_part", only_this_sku: 2, with_other_skus: 0 },
      same_solution: lane([A1, U1], ["2026-12-20", "2026-12-22"], [], 2), similar: [] },
    { key: "G2", main_sku: "P2", baskets: 2, earliest_ship_by: "2026-12-20", joint_on_time: { "45": 1, "60": 2 },
      reason: { kind: "main_part", only_this_sku: 2, with_other_skus: 0 },
      same_solution: lane([A2, V1], ["2026-12-20", "2026-12-21"], [], 2), similar: [] },
    { key: "G3", main_sku: "P3", baskets: 2, earliest_ship_by: "2026-12-23", joint_on_time: { "45": 1, "60": 2 },
      reason: { kind: "main_part", only_this_sku: 2, with_other_skus: 0 },
      same_solution: lane([H1, U2], ["2026-12-23", "2026-12-24"], [], 2), similar: [] },
  ],
});

test("shared code: the 8-character code stays only when it names one loaded order", () => {
  const owners = groups.codeOwners(SHARED.groups);
  assert.equal(groups.orderLabel(U1, owners), "11112222");
  assert.equal(groups.orderLabel(U2, owners), "99990000");
  for (const id of [A1, A2, V1, H1]) assert.equal(groups.orderLabel(id, owners), id, id);
  // Case-insensitive, an order listed twice counts once, a code found inside another ID counts, non-UUID stays whole.
  const upper = groups.codeOwners([{ same_solution: lane([A1.toUpperCase(), A2], ["2026-12-20", "2026-12-20"], [], 0), similar: [] }]);
  assert.equal(groups.orderLabel(A1.toUpperCase(), upper), A1.toUpperCase());
  // Distinct keys in the selection set must not turn into a single owner after folding case.
  const mixed = ID("55550001", "ffff00000000");
  const variants = groups.codeOwners([{ same_solution: lane([mixed, mixed.toUpperCase()], ["2026-12-20", "2026-12-20"], [], 0), similar: [] }]);
  assert.equal(groups.orderLabel(mixed, variants), mixed);
  assert.equal(groups.orderLabel(mixed.toUpperCase(), variants), mixed.toUpperCase());
  const twice = groups.codeOwners([{ same_solution: lane([U1], ["2026-12-20"], [], 0), similar: [lane([U1], ["2026-12-20"], ["P9"], 0)] }]);
  assert.equal(groups.orderLabel(U1, twice), "11112222");
  const inner = groups.codeOwners([{ same_solution: lane([U1, ID("00000000", "111122220000")], ["2026-12-20", "2026-12-20"], [], 0), similar: [] }]);
  assert.equal(groups.orderLabel(U1, inner), U1);
  assert.equal(groups.orderLabel("p1a", groups.codeOwners(LIST.groups)), "p1a");
  assert.equal(groups.orderLabel(U1, undefined), U1);
});

test("shared code: sheet names, link and exception use the full ID, hidden group counts (4 languages)", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = bootPanel(lang, SHARED);
    await ui.flush();
    for (const row of ui.doc.querySelectorAll(".rpg-row")) {
      if (row.dataset.key === "G3") continue;
      const mark = row.querySelector(".rpg-mark");
      mark.checked = true;
      mark.dispatchEvent({ type: "change" });
    }
    ui.q(".rpg-bar .btn-primary").click();
    await ui.flush();
    const first = ui.previews()[0].body;
    assert.deepEqual([...first.selected_order_ids].sort(), [A1, A2, U1, V1].sort(), lang);
    assert.equal(ui.box(H1), null, lang + ": the other owner is hidden");
    const name = (id) => ui.box(id).parentNode.querySelector("label code");
    for (const id of [A1, A2, V1]) {
      assert.equal(name(id).textContent, id, lang + ": full ID " + id);
    }
    assert.equal(name(U1).textContent, "11112222", lang + ": safe case stays short");
    assert.equal(name(U1).title, U1);
    const names = [A1, A2, U1, V1].map((id) => name(id).textContent);
    assert.equal(new Set(names).size, names.length, lang + ": no two baskets read alike");
    const links = ui.q(".rpg-sheet").querySelectorAll("a.rpg-link");
    assert.deepEqual(links.map((a) => a.getAttribute("href") ?? a.href).sort(), ["/?case=" + A1, "/?case=" + A2].sort());
    const check = ui.ctx.HolidayRushLanguage.text("Check");
    assert.deepEqual(links.map((a) => a.textContent).sort(), [check + " " + A1, check + " " + A2].sort(), lang);
    const list = ui.q(".rpg-sheet-list");
    list.scrollTop = 0;
    list.getBoundingClientRect = () => ({ top: 100, bottom: 330 });
    links[0].getBoundingClientRect = () => ({ top: 220 - list.scrollTop, bottom: 400 - list.scrollTop });
    links[0].dispatchEvent({ type: "focus" });
    const rect = links[0].getBoundingClientRect();
    assert.ok(rect.top >= 100 && rect.bottom <= 330, "entire shared ID visible when focused");
    const settled = list.scrollTop;
    links[0].dispatchEvent({ type: "focus" });
    assert.equal(list.scrollTop, settled, "a visible link does not move again");
    ui.previews()[0].answer(200, okAnswer(first, 4));
    await ui.flush();

    // Exception and restore on the colliding basket travel by the full ID and keep the full name.
    ui.toggle(A2);
    assert.deepEqual(ui.previews()[1].body.excluded_order_ids, [A2], lang);
    assert.equal(name(A2).textContent, A2);
    assert.equal(ui.box(A2).checked, false);
    assert.equal(ui.box(A1).checked, true, lang + ": the sibling with the same code is untouched");
    ui.previews()[1].answer(200, okAnswer(ui.previews()[1].body, 3));
    await ui.flush();
    ui.toggle(A2);
    assert.deepEqual(ui.previews()[2].body.excluded_order_ids, [], lang);
    assert.equal(ui.box(A2).checked, true);
    assert.equal(name(A2).textContent, A2);
  }
});

test("shared code: a full ID wraps inside the row and the group heading", () => {
  assert.match(groupsCss, /\.rpg-baskets code, \.rpg-sheet-group-head \.rpg-link \{[^}]*overflow-wrap: anywhere/);
});

// IS50-RETORNO-1755. Escape then Enter before the old dialog's close event: the late event belongs to the old
// session and must not remove the new sheet, clear its state or move focus. Event order is driven by hand.
test("rapid reopen: a late close event of the old sheet leaves the new one whole (4 languages)", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = bootPanel(lang);
    ui.doc.closeQueue = [];
    await ui.flush();
    ui.q("#rpg-mark-all").click();
    const opener = ui.q(".rpg-bar .btn-primary");
    opener.focus(); // a key press or a real click focuses the opener
    opener.click();
    await ui.flush();
    const sheets = () => ui.doc.querySelectorAll(".rpg-sheet");
    const fireLate = () => ui.doc.closeQueue.splice(0).forEach((d) => d.dispatchEvent({ type: "close" }));
    const escapeThenEnter = () => {
      const old = ui.q(".rpg-sheet");
      old.dispatchEvent({ type: "cancel" });
      assert.ok(ui.doc.activeElement === opener, lang + ": the browser returns focus to the opener");
      ui.doc.activeElement.click(); // Enter on the opener, before the close event
      assert.equal(sheets().length, 1, lang + ": no old sheet left while its close event is pending");
      return old;
    };
    const whole = (old, step) => {
      assert.equal(sheets().length, 1, lang + " " + step + ": one sheet");
      const sheet = sheets()[0];
      assert.ok(sheet !== old, lang + " " + step + ": the new sheet stays");
      assert.equal(sheet.open, true, lang + " " + step + ": open");
      assert.ok(sheet.querySelector("#rpg-sheet-title"), lang + " " + step + ": not empty");
      assert.ok(sheet.contains(ui.doc.activeElement), lang + " " + step + ": focus stays in the new sheet");
      return sheet;
    };
    ui.previews()[0].answer(200, okAnswer(ui.previews()[0].body, 7));
    await ui.flush();

    // 1. The late event arrives while the new simulation runs.
    let old = escapeThenEnter();
    fireLate();
    whole(old, "1");
    ui.previews()[1].answer(200, okAnswer(ui.previews()[1].body, 6));
    await ui.flush();
    let sheet = whole(old, "1 answered");
    assert.ok(sheet.querySelector(".rpg-big").textContent.includes("6"), lang);
    assert.equal(ui.record().disabled, false);

    // 2. The late event arrives after the new answer was drawn.
    old = escapeThenEnter();
    ui.previews()[2].answer(200, okAnswer(ui.previews()[2].body, 5));
    await ui.flush();
    fireLate();
    sheet = whole(old, "2");
    assert.ok(sheet.querySelector(".rpg-big").textContent.includes("5"), lang);

    // 3. Reopen before the old answer: the old answer, arriving last, never replaces the current one.
    old = escapeThenEnter();
    old = escapeThenEnter();
    fireLate();
    ui.previews()[4].answer(200, okAnswer(ui.previews()[4].body, 4));
    await ui.flush();
    ui.previews()[3].answer(200, okAnswer(ui.previews()[3].body, 9));
    await ui.flush();
    sheet = whole(old, "3");
    assert.ok(sheet.querySelector(".rpg-big").textContent.includes("4"), lang + ": obsolete answer ignored");

    // 4. A 409 on the reopened sheet keeps its message and Reload, in that one sheet.
    old = escapeThenEnter();
    fireLate();
    ui.previews()[5].answer(409, { status: "monday_group_snapshot_changed", snapshot_sha256: SHA });
    await ui.flush();
    sheet = whole(old, "4");
    assert.ok(sheet.querySelector(".rpg-error"), lang + ": snapshot message");
    assert.equal(ui.record().disabled, true);

    // 5. Record on a reopened sheet: the plan and Undo stay, the sheet's own late close does not move focus.
    old = escapeThenEnter();
    fireLate();
    ui.previews()[6].answer(200, okAnswer(ui.previews()[6].body, 3));
    await ui.flush();
    ui.record().click();
    fireLate();
    assert.equal(sheets().length, 0, lang + ": recorded sheet closed");
    assert.ok(ui.q(".rpg-recorded"), lang + ": plan recorded");
    assert.ok(ui.doc.activeElement === ui.q(".rpg-toast .btn"), lang + ": focus on Undo");

    // 6. Plain Cancel still returns focus to the opener once its own close event arrives.
    const reopen = ui.q(".rpg-bar .btn-primary");
    reopen.focus();
    reopen.click();
    const last = ui.q(".rpg-sheet");
    last.dispatchEvent({ type: "cancel" });
    fireLate();
    assert.equal(sheets().length, 0, lang + ": cancel closes");
    assert.ok(ui.doc.activeElement === reopen, lang + ": focus back on the opener");

    // Native close can restore focus before dispatching the close event.
    // A user who tabs ahead during that gap must stay at their new control.
    reopen.click();
    ui.q(".rpg-sheet").dispatchEvent({ type: "cancel" });
    const next = ui.q(".rpg-row-open");
    next.focus();
    fireLate();
    assert.ok(ui.doc.activeElement === next, lang + ": do not steal focus after Tab");
  }
});

// IS50-VALIDADE-1810. After a shelf-life round trip the recorded plan must read differently from the projection
// with every basket, and Apply must say it starts a new simulation. Scope: a plan recorded for several groups
// carries the joint total, never as if it were each group's own.
test("recorded plan: own figures after a life round trip, new simulation stated, joint scope kept (4 languages)", async () => {
  const lifeTo = (ui, life) => { const input = ui.q("#rpg-life-" + life); input.checked = true; input.dispatchEvent({ type: "change" }); };
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const tr = (key, values) => {
      const text = String(ui.ctx.HolidayRushLanguage.text(key, values));
      return text.replace(/\{(\w+)\}/g, (token, k) => (values && k in values ? String(values[k]) : token));
    };
    let ui = bootPanel(lang);
    await ui.flush();
    ui.q('.rpg-row[data-key="P2"] .rpg-row-open').click();
    ui.q(".rpg-detail-head .btn-primary").click();
    await ui.flush();
    ui.previews()[0].answer(200, okAnswer(ui.previews()[0].body, 3));
    await ui.flush();
    ui.toggle("p2a");
    ui.previews()[1].answer(200, okAnswer(ui.previews()[1].body, 2));
    await ui.flush();
    ui.record().click();
    const badge = () => ui.q('.rpg-row[data-key="P2"] .rpg-recorded');
    const note = () => ui.q(".rpg-detail .rpg-plan-note");
    const recorded = tr("Plan recorded (simulation): orders on time · {on} of {total}", { on: 2, total: 2 });
    const fresh = tr("Simulating the group again starts with all orders selected.");
    assert.equal(badge().textContent, recorded, lang + ": badge carries the recorded figures");
    assert.ok(note().textContent.includes(recorded) && note().textContent.includes(fresh), lang + ": detail note");

    lifeTo(ui, "45");
    assert.equal(badge(), null, lang + ": no badge at another life");
    assert.equal(note(), null, lang + ": no note at another life");
    assert.equal(ui.q(".rpg-toast"), null, lang + ": no notice or Undo");
    lifeTo(ui, "60");
    assert.equal(badge().textContent, recorded, lang + ": back at 60, the recorded 2 of 2, not the projection");
    const projection = tr("{count} on time", { count: 3 });
    assert.ok(ui.q(".rpg-detail .rpg-stats").textContent.includes(projection), lang + ": projection with every basket unchanged");
    assert.ok(!badge().textContent.includes(projection) && note().textContent.includes(fresh), lang);
    assert.equal(ui.q(".rpg-toast"), null, lang + ": Undo stays gone");

    // Apply again is a new simulation with every basket. Nothing left out comes back by itself.
    ui.q(".rpg-detail-head .btn-primary").click();
    await ui.flush();
    assert.deepEqual([...ui.previews()[2].body.selected_order_ids].sort(), ["p2a", "p2b", "p2c"]);
    assert.deepEqual(ui.previews()[2].body.excluded_order_ids, [], lang + ": no implicit exception");
    ui.q(".rpg-sheet").close();
    assert.equal(badge().textContent, recorded, lang + ": cancel keeps the recorded plan");

    // Scope counterproof: four groups recorded together show the joint total with the group count.
    ui = bootPanel(lang);
    await ui.open();
    ui.previews()[0].answer(200, okAnswer(ui.previews()[0].body, 7));
    await ui.flush();
    ui.record().click();
    const joint = tr("Plan recorded for {count} groups together (simulation): orders on time · {on} of {total}", { count: 4, on: 7, total: 11 });
    const badges = ui.doc.querySelectorAll(".rpg-recorded");
    assert.equal(badges.length, 4, lang);
    assert.ok(badges.every((b) => b.textContent === joint), lang + ": joint total named as joint in every row");
    assert.ok(!badges.some((b) => b.textContent === tr("Plan recorded (simulation): orders on time · {on} of {total}", { on: 7, total: 11 })), lang);
    for (const text of [recorded, fresh, joint]) assert.doesNotMatch(text, /[—;]|p2a|[0-9a-f]{8}-/, lang + ": no em dash, no raw ID");
  }
});

test("recorded scope: wholly excluded groups get no new plan, zero kept baskets cannot overwrite a plan", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = bootPanel(lang);
    const answer = async (on) => {
      await ui.flush();
      const last = ui.previews().at(-1);
      last.answer(200, okAnswer(last.body, on));
      await ui.flush();
    };
    await ui.open();
    await answer(7);
    ui.toggle("p9a");
    await answer(6);
    ui.record().click();
    assert.equal(!!ui.q('.rpg-row[data-key="P9"] .rpg-recorded'), false, lang + ": no plan for an excluded group");
    assert.equal(ui.doc.querySelectorAll(".rpg-recorded").length, 3);
    const first = ui.q('.rpg-row[data-key="P1"] .rpg-recorded').textContent;
    assert.match(first, /3/);
    ui.q('.rpg-row[data-key="P9"] .rpg-row-open').click();
    ui.q(".rpg-detail-head .btn-primary").click();
    await answer(0);
    assert.equal(ui.record().disabled, false, "zero on time with one checked is valid");
    ui.toggle("p9a");
    await answer(0);
    assert.equal(ui.record().disabled, true, lang + ": no new record for zero selected");
    ui.record().click();
    assert.ok(ui.q(".rpg-sheet"));
    assert.equal(ui.q('.rpg-row[data-key="P1"] .rpg-recorded').textContent, first);
  }
});

// IS50-LEITURA-1825. The card's region is named by #rpg-title in every state (loading, error, empty, list), with one
// title only and no name on the generic .rpg div. Try again puts focus on that title while waiting and after, empty
// or not. Never on the first load, never away from someone who moved on during the wait. Each list answer is released
// by hand.
function bootLoads(lang) {
  const doc = fakeDocument();
  const ctx = { document: doc, console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, Boolean, Set, Map,
    Error, setTimeout, clearTimeout, AbortController,
    CSS: { escape: (v) => String(v).replace(/["\\]/g, "\\$&") },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const file of ["messages.js", "language.js", "groups.js"]) {
    vm.runInContext(fs.readFileSync(path.join(OPERATOR_DIR, file), "utf8"), ctx, { filename: file });
  }
  ctx.HolidayRushLanguage.setLanguage(lang);
  const pending = [];
  const fetch = () => new Promise((resolve) => pending.push((status, body) =>
    resolve({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(JSON.stringify(body)) })));
  const card = doc.createElement("section");
  card.id = "monday-groups-card";
  card.setAttribute("aria-labelledby", "rpg-title");
  const root = doc.createElement("div");
  card.append(root);
  const elsewhere = doc.createElement("button");
  doc.body.append(card, elsewhere);
  ctx.RushProofGroups.mount(root, { fetch });
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  return { doc, ctx, card, root, elsewhere, flush, answer: (status, body) => pending.shift()(status, body), pending };
}

test("region name: one translated title in every state, focus after Try again, nothing stolen (4 languages)", async () => {
  const EMPTY = { ...LIST, held: 0, groups: [] };
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const name = String(globalThis.HolidayRushMessages["Solve by group"][["en", "pt-BR", "es", "zh-Hans"].indexOf(lang) - 1] || "Solve by group");
    for (const [mode, list] of [["empty", EMPTY], ["stock", LIST]]) {
      const ui = bootLoads(lang);
      const named = (step) => {
        const titles = ui.doc.querySelectorAll("#rpg-title");
        assert.equal(titles.length, 1, lang + " " + mode + " " + step + ": one title");
        assert.equal(titles[0].textContent, name, lang + " " + mode + " " + step + ": translated name");
        assert.ok(ui.card.contains(titles[0]), lang + " " + mode + " " + step + ": the card label target exists");
        assert.equal(ui.root.getAttribute("aria-labelledby"), null, lang + " " + mode + " " + step + ": generic div unnamed");
        return titles[0];
      };
      const focused = (node, step) => assert.ok(ui.doc.activeElement === node, lang + " " + mode + " " + step + ": focus");

      named("first load");
      focused(ui.doc.body, "first load does not move");
      ui.answer(503, { error: "503" });
      await ui.flush();
      named("error");
      assert.ok(ui.root.querySelector(".rpg-error"));
      focused(ui.doc.body, "first error does not move");

      // Try again: focus waits on the title, then stays on the title of the result, empty or not.
      const retry = ui.root.querySelector(".rpg-error button");
      retry.focus();
      retry.click();
      focused(named("retry loading"), "while waiting");
      ui.answer(200, list);
      await ui.flush();
      focused(named("retry result"), "after the answer");
      assert.ok(ui.root.querySelector(mode === "empty" ? ".rpg-state" : ".rpg-row"), lang + " " + mode);

      // Someone who moved on during the wait keeps their place.
      const ui2 = bootLoads(lang);
      ui2.answer(503, { error: "503" });
      await ui2.flush();
      const retry2 = ui2.root.querySelector(".rpg-error button");
      retry2.focus();
      retry2.click();
      ui2.elsewhere.focus();
      ui2.answer(200, list);
      await ui2.flush();
      assert.ok(ui2.doc.activeElement === ui2.elsewhere, lang + " " + mode + ": focus not stolen");
      assert.equal(ui2.doc.querySelectorAll("#rpg-title").length, 1);

      // A second failure after Try again moves focus to the new Try again, as before.
      const ui3 = bootLoads(lang);
      ui3.answer(503, { error: "503" });
      await ui3.flush();
      ui3.root.querySelector(".rpg-error button").focus();
      ui3.root.querySelector(".rpg-error button").click();
      ui3.answer(503, { error: "503" });
      await ui3.flush();
      assert.equal(ui3.doc.querySelectorAll("#rpg-title").length, 1);
      assert.ok(ui3.doc.activeElement === ui3.root.querySelector(".rpg-error button"), lang + ": focus on the new Try again");

      // A second failure does not pull back someone who moved on during the wait either.
      const ui4 = bootLoads(lang);
      ui4.answer(503, { error: "503" });
      await ui4.flush();
      ui4.root.querySelector(".rpg-error button").focus();
      ui4.root.querySelector(".rpg-error button").click();
      ui4.elsewhere.focus();
      ui4.answer(503, { error: "503" });
      await ui4.flush();
      assert.ok(ui4.doc.activeElement === ui4.elsewhere, lang + ": error does not steal focus");
    }
  }
  // 404 not configured still hides the card.
  const ui = bootLoads("en");
  ui.answer(404, { status: "monday_groups_not_configured" });
  await ui.flush();
  assert.equal(ui.card.hidden, true);
});

test("an empty answer describes the title and a disappearing optional panel preserves the keyboard route", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const ui = bootLoads(lang);
    ui.answer(503, { error: "503" });
    await ui.flush();
    ui.root.querySelector("button").click();
    ui.answer(200, { ...LIST, held: 0, groups: [] });
    await ui.flush();
    const title = ui.doc.getElementById("rpg-title");
    const empty = ui.root.querySelector(".rpg-state");
    assert.ok(empty.id && title.getAttribute("aria-describedby") === empty.id, lang + ": focused title describes why the list is empty");
    assert.ok(ui.doc.activeElement === title);
    for (const action of ["initial", "wait", "move"]) {
      const ctx = bootLoads(lang);
      const main = ctx.doc.createElement("main");
      main.id = "monday-main";
      main.tabIndex = -1;
      ctx.doc.body.append(main);
      main.append(ctx.card);
      if (action !== "initial") {
        ctx.answer(503, { error: "503" });
        await ctx.flush();
        ctx.root.querySelector("button").click();
        if (action === "move") ctx.elsewhere.focus();
      }
      ctx.answer(404, { status: "monday_groups_not_configured" });
      await ctx.flush();
      assert.equal(ctx.card.hidden, true);
      assert.ok(ctx.doc.activeElement === (action === "initial" ? ctx.doc.body : action === "move" ? ctx.elsewhere : main),
        lang + ": no focus in a hidden group, no focus stolen on " + action);
    }
  }
});

// IS50-CONJUNTO-1840. A record made by one simulation is one set. A real replacement of any member drops the whole
// set it belonged to, never another set, whatever the totals. Undo restores the earlier records exactly.
function recorder(lang, list = LIST) {
  const ui = bootPanel(lang, list);
  const badge = (key) => ui.q('.rpg-row[data-key="' + key + '"] .rpg-recorded')?.textContent ?? null;
  const badges = () => Object.fromEntries(["P1", "P2", "competition", "P9"].map((k) => [k, badge(k)]));
  const select = (keys) => {
    for (const key of ["P1", "P2", "competition", "P9"]) {
      const mark = ui.q('.rpg-row[data-key="' + key + '"] .rpg-mark');
      if (mark.checked === keys.includes(key)) continue;
      mark.checked = keys.includes(key);
      mark.dispatchEvent({ type: "change" });
    }
  };
  // Simulate the selection (or one group from its detail), leave `out` aside, put `on` on time, record.
  const record = async (keys, on, out = []) => {
    await ui.flush();
    if (keys.length === 1) {
      select([]);
      ui.q('.rpg-row[data-key="' + keys[0] + '"] .rpg-row-open').click();
      ui.q(".rpg-detail-head .btn-primary").click();
    } else {
      select(keys);
      ui.q(".rpg-bar .btn-primary").click();
    }
    await ui.flush();
    for (const id of out) ui.toggle(id);
    const last = ui.previews().at(-1);
    last.answer(200, okAnswer(last.body, on));
    await ui.flush();
    ui.record().click();
    await ui.flush();
  };
  const undo = async () => { ui.q(".rpg-toast .btn").click(); await ui.flush(); };
  return { ui, badges, record, undo };
}

test("recorded sets: partial replacement drops the whole set, Undo restores it exactly (4 languages)", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const { badges, record, undo } = recorder(lang);
    await record(["P1", "P2"], 6);
    const joint = badges();
    assert.ok(joint.P1 && joint.P1 === joint.P2 && joint.P1.includes("6") && joint.P1.includes("8"), lang + ": joint record on both");
    await record(["P1"], 3, ["p1a"]);
    const after = badges();
    assert.ok(after.P1 && after.P1 !== joint.P1 && after.P1.includes("3") && after.P1.includes("4"), lang + ": P1 own record");
    assert.equal(after.P2, null, lang + ": the other half of the replaced set is gone");
    await undo();
    assert.deepEqual(badges(), joint, lang + ": Undo restores the joint record exactly");
  }
});

test("recorded sets: disjoint records stay, cross replacement leaves no orphan, identity is not the totals", async () => {
  // Disjoint.
  let r = recorder("en");
  await r.record(["P9"], 1);
  const alone = r.badges().P9;
  await r.record(["P1", "P2"], 6);
  await r.record(["P1"], 4);
  assert.equal(r.badges().P9, alone, "a disjoint record is untouched");
  assert.equal(r.badges().P2, null);

  // Cross replacement over two sets, then Undo.
  r = recorder("pt-BR");
  await r.record(["P1", "P2"], 6);
  await r.record(["competition", "P9"], 2);
  const two = r.badges();
  await r.record(["P2", "P9"], 3);
  const cross = r.badges();
  assert.equal(cross.P1, null, "no orphan left from the first set");
  assert.equal(cross.competition, null, "no orphan left from the second set");
  assert.ok(cross.P2 && cross.P2 === cross.P9 && cross.P2.includes("2"), "the new joint record names 2 groups");
  await r.undo();
  assert.deepEqual(r.badges(), two, "Undo brings both earlier sets back");

  // Identity: two sets with the same text and totals are still two simulations.
  r = recorder("es");
  await r.record(["P2", "P9"], 2);
  await r.record(["P1", "competition"], 2, ["p1a", "p1b", "p1c"]);
  const same = r.badges();
  assert.equal(same.P2, same.P1, "same totals and wording on both sets");
  await r.record(["P2"], 1);
  const now = r.badges();
  assert.equal(now.P9, null, "P9 shared its set with P2");
  assert.equal(now.P1, same.P1, "equal totals do not join another set");
  assert.equal(now.competition, same.competition);

  // Exclusions that leave a whole group out do not replace that group's earlier record.
  r = recorder("zh-Hans");
  await r.record(["P9"], 1);
  const kept = r.badges().P9;
  await r.record(["P2", "P9"], 2, ["p9a"]);
  assert.equal(r.badges().P9, kept, "a group with every basket left out is not a participant");
  assert.ok(r.badges().P2);
});

test("recorded sets: a shelf-life round trip keeps sets, a replacement at another life drops the whole set", async () => {
  const r = recorder("en");
  const lifeTo = (life) => { const input = r.ui.q("#rpg-life-" + life); input.checked = true; input.dispatchEvent({ type: "change" }); };
  await r.record(["P1", "P2"], 6);
  const joint = r.badges();
  lifeTo("45");
  assert.equal(r.badges().P1, null);
  lifeTo("60");
  assert.deepEqual(r.badges(), joint, "the set comes back whole at its life");
  lifeTo("45");
  await r.record(["P1"], 4);
  lifeTo("60");
  assert.equal(r.badges().P1, null, "P1 now holds a 45-day record");
  assert.equal(r.badges().P2, null, "its old partner is gone at 60 too");
});

test("recorded sets: dropSets removes every member of the named sets and nothing else", () => {
  const plans = new Map([["A", { set: 1 }], ["B", { set: 1 }], ["C", { set: 2 }], ["D", { set: 3 }]]);
  assert.equal(groups.dropSets(plans, new Set([1, 3])), true);
  assert.deepEqual([...plans.keys()], ["C"]);
  assert.equal(groups.dropSets(plans, new Set([9])), false);
  assert.deepEqual([...plans.keys()], ["C"]);
});

test("a 409 clears stale plan details as well as badges and Undo, a busy preview leaves them intact", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    const { record, ui } = recorder(lang);
    await record(["P1", "P2"], 6);
    ui.q('.rpg-row[data-key="P2"] .rpg-row-open').click();
    const saved = () => ui.doc.querySelectorAll(".rpg-recorded, .rpg-plan-note, .rpg-toast").length;
    assert.equal(saved(), 4);
    ui.q(".rpg-detail-head .btn-primary").click();
    await ui.flush();
    ui.previews().at(-1).answer(503, BUSY);
    await ui.flush();
    assert.equal(saved(), 4);
    ui.q(".rpg-retry").click();
    await ui.flush();
    ui.previews().at(-1).answer(409, { status: "monday_group_snapshot_changed" });
    await ui.flush();
    assert.equal(ui.record().disabled, true);
    ui.q(".rpg-sheet").close();
    assert.equal(saved(), 0, lang + ": no residual saved count in the detail");
  }
});

test("a reload with changed membership invalidates the entire affected plan only, even after Undo", async () => {
  for (const replace of [false, true]) {
    const list = JSON.parse(JSON.stringify(LIST));
    const r = recorder("en", list);
    await r.record(["P9"], 1);
    const independent = r.badges();
    await r.record(["P1", "P2"], 6);
    const before = r.badges();
    await r.ui.panel.reload();
    assert.deepEqual(r.badges(), before, "same membership keeps the plan");
    if (replace) await r.record(["P1"], 3);
    list.groups.find((g) => g.key === "P2").same_solution.order_ids[1] = "p2-new";
    await r.ui.panel.reload();
    if (replace) await r.undo();
    assert.deepEqual(r.badges(), independent, "one ID changed, no part of the old pair survives");
  }
});

test("IS50-GRUPO-2101: visible Resolver em grupo copy names orders (pedidos / 订单) in all 4 languages without basket/cesta/礼篮", async () => {
  const expected = {
    en: {
      unitOne: "order",
      unitMany: "orders",
      heldStat: "Held orders",
      simBig: "Joint simulation: orders on time · 1 of 1",
      barCount: "1 group marked · 1 order",
      recorded: "Plan recorded (simulation): orders on time · 1 of 1",
      forbidden: /\b(basket|baskets)\b/i,
    },
    "pt-BR": {
      unitOne: "pedido",
      unitMany: "pedidos",
      heldStat: "Pedidos retidos",
      simBig: "Simulação conjunta: pedidos no prazo · 1 de 1",
      barCount: "1 grupo marcado · 1 pedido",
      recorded: "Plano registrado (simulação): pedidos no prazo · 1 de 1",
      forbidden: /\b(cesta|cestas)\b/i,
    },
    es: {
      unitOne: "pedido",
      unitMany: "pedidos",
      heldStat: "Pedidos retenidos",
      simBig: "Simulación conjunta: pedidos a tiempo · 1 de 1",
      barCount: "1 grupo marcado · 1 pedido",
      recorded: "Plan registrado (simulación): pedidos a tiempo · 1 de 1",
      forbidden: /\b(cesta|cestas)\b/i,
    },
    "zh-Hans": {
      unitOne: "个订单",
      unitMany: "个订单",
      heldStat: "暂缓订单",
      simBig: "联合模拟：1 个订单中 1 个按时",
      barCount: "已勾选 1 组 · 1 个订单",
      recorded: "已记录方案（模拟）：1 个订单中 1 个按时",
      forbidden: /礼篮/,
    },
  };

  for (const [lang, exp] of Object.entries(expected)) {
    const r = recorder(lang);
    const { ui } = r;
    await ui.flush();
    assert.equal(ui.q('.rpg-row[data-key="P9"] .rpg-count').children[1].textContent, exp.unitOne, `${lang} singular unit`);
    assert.equal(ui.q('.rpg-row[data-key="P1"] .rpg-count').children[1].textContent, exp.unitMany, `${lang} plural unit`);
    assert.ok(ui.q(".rpg-detail .rpg-stats").textContent.includes(exp.heldStat), `${lang} held stat`);

    // Mark single-order group P9 to check selection bar singular order count
    const mark = ui.q('.rpg-row[data-key="P9"] .rpg-mark');
    mark.checked = true;
    mark.dispatchEvent({ type: "change" });
    assert.equal(ui.q(".rpg-bar-count").textContent, exp.barCount, `${lang} selection bar`);

    // Open preview sheet and verify joint simulation headline names orders on time
    ui.q(".rpg-bar .btn-primary").click();
    await ui.flush();
    ui.previews().at(-1).answer(200, {
      snapshot_sha256: SHA,
      life_days: 60,
      protected: 95,
      checked: 1,
      joint_on_time: 1,
      on_time_order_ids: ["p9a"],
      excluded_order_ids: [],
      mode: "simulation",
      release_allowed: false,
    });
    await ui.flush();
    assert.equal(ui.q(".rpg-big").textContent, exp.simBig, `${lang} simulation headline`);
    assert.doesNotMatch(ui.q(".rpg-sheet").textContent, exp.forbidden, `${lang} sheet has no basket/cesta/礼篮`);

    // Record plan and verify recorded badge names orders on time
    ui.record().click();
    await ui.flush();
    assert.equal(r.badges().P9, exp.recorded, `${lang} recorded badge`);
    assert.doesNotMatch(ui.q("#monday-groups").textContent, exp.forbidden, `${lang} panel has no basket/cesta/礼篮`);
  }
});

test("joint preview checks each identity once and matches the exclusions irrespective of order", () => {
  const body = { life_days: 60, selected_order_ids: ["a", "b", "c", "d"], excluded_order_ids: ["b", "a"] };
  const ok = { ...okAnswer(body, 2), excluded_order_ids: ["a", "b"] };
  assert.equal(groups.previewProblem(ok, body, SHA), null);
  for (const change of [
    { on_time_order_ids: ["c", "c"] }, { excluded_order_ids: ["a", "a"] },
    { excluded_order_ids: ["a", "d"] }, { excluded_order_ids: ["b"] },
    { excluded_order_ids: null }, { life_days: "60" }, { life_days: [60] }, { life_days: true }, { life_days: 60.5 },
  ]) assert.ok(groups.previewProblem({ ...ok, ...change }, body, SHA), JSON.stringify(change));
  const empty = { ...body, excluded_order_ids: body.selected_order_ids };
  assert.equal(groups.previewProblem(okAnswer(empty, 0), empty, SHA), null);
});

test("an inconsistent preview cannot be recorded and a retry preserves the exception in every locale", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    for (const change of ["duplicate", "exclusions", "life"]) {
      const ui = bootPanel(lang);
      await ui.open();
      const first = ui.previews()[0];
      first.answer(200, okAnswer(first.body, 2));
      await ui.flush();
      ui.toggle("p1a");
      const next = ui.previews()[1];
      assert.equal(typeof next.body.life_days, "number");
      const bad = okAnswer(next.body, 2);
      if (change === "duplicate") bad.on_time_order_ids[1] = bad.on_time_order_ids[0];
      if (change === "exclusions") bad.excluded_order_ids = [];
      if (change === "life") bad.life_days = true;
      next.answer(200, bad);
      await ui.flush();
      assert.equal(ui.record().disabled, true, lang + " " + change);
      assert.equal(ui.q(".rpg-big"), null);
      const key = {
        duplicate: "The result counts an order twice. Nothing was recorded.",
        exclusions: "The excluded orders do not match your selection.",
        life: "The shelf life does not match your selection.",
      }[change];
      assert.equal(ui.status().dataset.reason, change);
      const error = ui.status().querySelector(".rpg-error").textContent;
      assert.equal(error, ui.ctx.HolidayRushLanguage.text(key));
      if (lang !== "en") assert.notEqual(error, key);
      assert.equal(ui.box("p1a").checked, false);
      const retryButton = ui.status().querySelector("button");
      retryButton.focus();
      retryButton.click();
      retryButton.click();
      assert.equal(ui.previews().length, 3);
      assert.equal(ui.doc.activeElement, ui.status());
      const retry = ui.previews()[2];
      assert.deepEqual(retry.body, next.body);
      retry.answer(200, okAnswer(retry.body, 2));
      await ui.flush();
      assert.equal(ui.record().disabled, false);
      assert.equal(ui.doc.activeElement, ui.status());
      assert.ok(ui.q(".rpg-big"));
    }
  }
});

test("DESFAZER: summary conflict voids every record of this list, even across a same-hash reload, preserving plans on busy", async () => {
  for (const lang of ["en", "pt-BR", "es", "zh-Hans"]) {
    for (const mode of ["current", "selection", "preview", "finished", "reload", "busy", "quota"]) {
      const r = recorder(lang);
      const { ui } = r;
      await r.record(["P1", "P2"], 6);
      const pair = r.badges();
      await r.record(["P1"], 3);
      const single = r.badges();
      const undo = ui.panel.state.notice.undo;
      ui.q("#rpg-mark-all").click();
      ui.q("#rpg-ai-button").click();
      await ui.flush();
      const call = ui.calls.at(-1);
      assert.match(call.url, /\/summary$/);
      if (mode === "selection") ui.q("#rpg-mark-all").click();
      if (mode === "reload") await ui.panel.reload();
      if (mode === "preview" || mode === "finished") {
        ui.q(".rpg-bar .btn-primary").click();
        await ui.flush();
        const pre = ui.previews().at(-1);
        if (mode === "finished") {
          pre.answer(200, okAnswer(pre.body, 7));
          await ui.flush();
          assert.equal(ui.record().disabled, false);
        }
      }
      if (mode === "busy") call.answer(503, BUSY);
      else if (mode === "quota") call.answer(429, {});
      else call.answer(409, { status: "monday_group_snapshot_changed" });
      await ui.flush();
      if (["busy", "quota"].includes(mode)) {
        assert.deepEqual(r.badges(), single);
        await r.undo();
        assert.deepEqual(r.badges(), pair);
        continue;
      }
      assert.equal(ui.panel.state.plans.size, 0, lang + " " + mode);
      assert.equal(ui.q(".rpg-toast"), null);
      undo();
      assert.equal(ui.panel.state.plans.size, 0);
      if (mode === "preview" || mode === "finished") {
        const pre = ui.previews().at(-1);
        if (mode === "preview") pre.answer(200, okAnswer(pre.body, 7));
        await ui.flush();
        assert.equal(ui.record().disabled, true);
        assert.ok(ui.q(".rpg-sheet .rpg-error"));
        ui.q(".rpg-sheet").close();
        await ui.flush();
      }
      assert.equal(ui.q(".rpg-ai-error"), null);
      const reload = ui.q(".rpg-state.rpg-error .btn");
      assert.ok(reload, lang + " " + mode);
      reload.click();
      await ui.flush();
      assert.ok(ui.q("#rpg-mark-all"));
      assert.equal(ui.q(".rpg-recorded"), null);
    }
  }
});

test("DESFAZER: only the request hash scopes a late conflict, even with an empty preview body", async () => {
  for (const route of ["preview", "summary"]) {
    for (const changed of [false, true]) {
      const list = JSON.parse(JSON.stringify(LIST));
      const r = recorder("en", list);
      await r.record(["P1"], 3);
      r.ui.q("#rpg-mark-all").click();
      r.ui.q(route === "preview" ? ".rpg-bar .btn-primary" : "#rpg-ai-button").click();
      await r.ui.flush();
      const request = r.ui.calls.at(-1);
      assert.ok(request.url.endsWith("/" + route));
      if (changed) list.snapshot_sha256 = "c".repeat(64);
      await r.ui.panel.reload();
      await r.record(["P2"], 2);
      const before = r.badges();
      request.answer(409, route === "preview" ? undefined : { status: "monday_group_snapshot_changed" });
      await r.ui.flush();
      if (changed) {
        assert.deepEqual(r.badges(), before);
        assert.ok(r.ui.q(".rpg-toast .btn"));
      } else {
        assert.equal(r.ui.panel.state.plans.size, 0, route);
        assert.equal(r.ui.q(".rpg-toast"), null);
      }
    }
  }
});
