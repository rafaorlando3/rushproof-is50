"use strict";

// Setup page core: the status contract is validated field by field, the log becomes plain text,
// and every locale has every message the page can show.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const {test} = require("node:test");

const core = require(path.join(__dirname, "../installer/installer.js"));
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");
const base = {v: 1, run: "1733250000123", seq: 3, now: 1733250100, started: 1733250000, result: "running",
  step: "image", phase: "", error: "", interactive: 1, opened: 0, last_output: 1733250098, log_lines: 2,
  log: b64("one\ntwo\n"), reason: ""};

test("a valid status is accepted with decoded text", () => {
  const status = core.validate(base);
  assert.equal(status.step, "image");
  assert.equal(status.interactive, true);
  assert.equal(status.log, "one\ntwo\n");
  assert.deepEqual(core.stepStates(status), ["done", "current", "pending", "pending", "pending"]);
});

test("anything outside the contract is rejected or dropped", () => {
  assert.equal(core.validate({...base, v: 2}), null);
  assert.equal(core.validate({...base, run: "12<script>"}), null);
  assert.equal(core.validate({...base, step: "install"}), null);
  assert.equal(core.validate({...base, result: "done"}), null);
  assert.equal(core.validate({...base, seq: -1}), null);
  assert.equal(core.validate({...base, now: 1.5}), null);
  assert.equal(core.validate({...base, error: "<img onerror>"}).error, "");
  assert.equal(core.validate({...base, phase: "x"}).phase, "");
  assert.equal(core.validate({...base, log: "not base64!"}).log, "");
});

test("opening the panel from the progress tab is an explicit launcher opt-in", () => {
  assert.equal(core.validate(base).autoAdvance, false);
  assert.equal(core.validate({...base, auto_advance: "1"}).autoAdvance, false);
  assert.equal(core.validate({...base, auto_advance: 1}).autoAdvance, true);
});

test("the setup tab opens the verified panel once for the Linux run it followed", () => {
  const callbacks = [];
  const opened = [];
  const node = () => ({dataset: {}, addEventListener() {}, focus() {}});
  const nodes = new Map();
  const window = {
    document: {
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, node());
        return nodes.get(id);
      },
      documentElement: {}, querySelectorAll: () => [], createElement: node, head: {append() {}},
    },
    location: {replace: (url) => opened.push(url)},
    setInterval() {}, setTimeout: (callback) => callbacks.push(callback),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../installer/installer.js"), "utf8"), {window});
  const ready = {...base, result: "ready", step: "panel", auto_advance: 1};
  window.rushproofInstall(ready);
  assert.equal(callbacks.length, 0, "opening an old setup page cannot open the panel");
  window.rushproofInstall({...base, auto_advance: 1});
  window.rushproofInstall({...ready, run: "99"});
  assert.equal(callbacks.length, 0, "another install cannot trigger the handoff");
  window.rushproofInstall(ready);
  window.rushproofInstall(ready);
  assert.equal(callbacks.length, 1);
  callbacks[0]();
  assert.deepEqual(opened, [core.PANEL_URL]);
});

test("terminal escapes, redraws, control and bidi characters never reach the page", () => {
  const raw = "\u001b[1mbold\u001b[0m\nprogress 10%\rprogress 90%\r\n\u001b]0;title\u0007ok\u0000‮evil⁦x\n<b>tag</b>";
  const clean = core.cleanText(raw);
  assert.equal(clean, "bold\nprogress 90%\nokevilx\n<b>tag</b>");
  assert.equal(core.cleanText(core.decodeBase64(b64("café 中文"))), "café 中文");
});

test("ready marks every step done; a failure marks the step where it stopped", () => {
  assert.deepEqual(core.stepStates(core.validate({...base, result: "ready", step: "panel"})), Array(5).fill("done"));
  assert.deepEqual(core.stepStates(core.validate({...base, result: "failed", step: "data", error: "setup_failed"})),
    ["done", "done", "done", "failed", "pending"]);
  assert.deepEqual(core.stepStates(core.validate({...base, result: "stopped", step: "check"})),
    ["failed", "pending", "pending", "pending", "pending"]);
});

test("every locale carries every message, with the same placeholders and no em dash", () => {
  const english = core.MESSAGES.en;
  for (const code of core.ERRORS) {
    assert.ok(english["err." + code], code);
    assert.ok(Array.isArray(english["err." + code + ".do"]) && english["err." + code + ".do"].length, code);
  }
  for (const [lang, messages] of Object.entries(core.MESSAGES)) {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(english).sort(), lang);
    for (const [key, value] of Object.entries(messages)) {
      const text = Array.isArray(value) ? value.join(" ") : value;
      assert.ok(!text.includes("—"), `${lang} ${key} has an em dash`);
      if (!Array.isArray(value)) {
        const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
        assert.equal(holes(value), holes(english[key]), `${lang} ${key}`);
      }
    }
  }
});

test("durations read naturally without inventing precision", () => {
  assert.equal(core.duration(42.9, "en"), "42\u00a0s");
  assert.equal(core.duration(294, "en"), "4\u00a0min 54\u00a0s");
  assert.equal(core.duration(61, "zh"), "1 分 1 秒");
});
