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
  const ok = { mode: "simulation", release_allowed: false, snapshot_sha256: SHA, life_days: 60, checked: 2, joint_on_time: 1, on_time_order_ids: ["p1b"] };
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
    assert.equal(await browser.evaluate("document.querySelector('.rpg-bar-count').textContent"), "4 groups marked · 11 baskets");
    await browser.evaluate("document.querySelector('.rpg-bar .btn-primary').click()");
    await browser.waitFor("document.querySelector('.rpg-big')", "preview count");
    assert.equal(await browser.evaluate("document.querySelector('.rpg-big').textContent"), "Joint simulation: 7 of 11 on time");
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
    assert.equal(await browser.evaluate("document.querySelector('.rpg-big').textContent"), "Joint simulation: 7 of 9 on time");
    await new Promise((r) => setTimeout(r, 900)); // the delayed, older answer arrives now and must be ignored
    assert.equal(await browser.evaluate("document.querySelector('.rpg-big').textContent"), "Joint simulation: 7 of 9 on time");
    assert.equal(await browser.evaluate("document.querySelector('label[for=rpg-b-p1b] .rpg-tag').textContent"), "Basket on time");
    assert.equal(await browser.evaluate("document.querySelector('label[for=rpg-b-p1a] .rpg-tag').textContent"), "Left out");

    await browser.evaluate("document.querySelector('.rpg-sheet-foot .btn-primary').click()");
    await browser.waitFor("document.querySelector('.rpg-toast')", "toast");
    assert.match(await browser.evaluate("document.querySelector('.rpg-toast p').textContent"), /7 of 9 on time\. Nothing changed in the warehouse\./);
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
      en: { button: "Suggest a point of attention (AI)", label: "AI suggestion, check the facts", text: "Simulation: 7 of 11 baskets on time. Main watchpoint: missing part PART004." },
      "pt-BR": { button: "Sugerir ponto de atenção (IA)", label: "Sugestão da IA, confira os fatos", text: "Simulação: 7 de 11 cestas no prazo. Ponto principal: falta da peça PART004." },
      es: { button: "Sugerir un punto de atención (IA)", label: "Sugerencia de la IA, verifica los datos", text: "Simulación: 7 de 11 cestas a tiempo. Punto principal: falta de la pieza PART004." },
      "zh-Hans": { button: "建议关注点（AI）", label: "AI 建议，请核对事实", text: "模拟：11 个礼篮中 7 个按时。重点关注：缺少零件 PART004。" },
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
    assert.equal(timingText, "Simulation: 9 of 11 baskets on time. Check the projected timing before recording a plan.");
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
  showModal() { this.open = true; }
  close() { if (!this.open && !this.attributes.has("open")) return; this.open = false; this.attributes.delete("open"); this.dispatchEvent({ type: "close" }); }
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
function bootPanel(lang) {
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
    if (!String(url).endsWith("/preview")) {
      calls.push({ url, body: null });
      return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(LIST)) });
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
  ctx.RushProofGroups.mount(root, { fetch });
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
  const q = (s) => doc.querySelector(s);
  const previews = () => calls.filter((c) => String(c.url).endsWith("/preview"));
  return { doc, ctx, calls, previews, flush, q, groups: ctx.RushProofGroups,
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
  return { snapshot_sha256: SHA, life_days: body.life_days, protected: 3, checked: kept.length, joint_on_time: onTime.length,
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
      assert.ok(["", ui.ctx.HolidayRushLanguage.text("Left out")].includes(tag.textContent), lang + ": no older basket status");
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
  const onTimeLabel = ui.ctx.HolidayRushLanguage.text("Basket on time");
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
