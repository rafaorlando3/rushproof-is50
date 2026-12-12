"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const WeatherAdvisory = require(path.join(ROOT, "operator/weather-advisory.js"));

const NO_ADVISORY_INPUT = Object.freeze({
  state: "no_advisory",
  scope: "regional_outdoor",
  station_id: "KMDT",
  warehouse_uid: "LOC-WARE-001",
  observed_at_utc: "2026-12-11T12:15:00+00:00",
});

const LOCALE_EXPECTATIONS = [
  {
    locale: "en",
    expectedLang: "en",
    mustInclude: [/no regional alert is active/i, /historical replay/i, /indoor sensor/i, /stock hold remains unchanged/i],
    mustNotInclude: [/below/i, /threshold/i, /\bnormal\b/i, /\u2014/],
  },
  {
    locale: "pt-BR",
    expectedLang: "pt",
    mustInclude: [/n[aã]o h[aá] alerta regional ativo/i, /reprodu[cç][aã]o hist[oó]rica/i, /sensor interno/i, /reten[cç][aã]o de estoque permanece inalterada/i],
    mustNotInclude: [/abaixo/i, /limiar/i, /\bnormal\b/i, /\u2014/],
  },
  {
    locale: "es",
    expectedLang: "es",
    mustInclude: [/no hay una alerta regional activa/i, /reproducci[oó]n hist[oó]rica/i, /sensor interno/i, /retenci[oó]n de stock permanece intacta/i],
    mustNotInclude: [/debajo/i, /umbral/i, /\bnormal\b/i, /\u2014/],
  },
  {
    locale: "zh-Hans",
    expectedLang: "zh",
    mustInclude: [/历史回放/, /无生效的区域提示/, /室内传感器/, /库存保留状态保持不变/],
    mustNotInclude: [/低于/, /阈值/, /正常/, /\u2014/],
  },
];

for (const spec of LOCALE_EXPECTATIONS) {
  test(`no_advisory summary in ${spec.locale} avoids below-threshold/normal claims and guides indoor check`, () => {
    const vm = WeatherAdvisory.buildViewModel(NO_ADVISORY_INPUT, spec.locale);
    assert.equal(vm.locale, spec.expectedLang);
    assert.equal(vm.state, "no_advisory");
    assert.equal(vm.readOnly, true);
    assert.equal(vm.preservesStockHold, true);
    for (const pattern of spec.mustInclude) {
      assert.match(vm.summaryText, pattern, `${spec.locale} summary missing ${pattern}: ${vm.summaryText}`);
    }
    for (const pattern of spec.mustNotInclude) {
      assert.doesNotMatch(vm.summaryText, pattern, `${spec.locale} summary matched forbidden ${pattern}: ${vm.summaryText}`);
    }
  });
}
