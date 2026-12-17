"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const vm=require("node:vm");
const script=readFileSync(join(__dirname,"../judge-demo/review.js"),"utf8");
const html=readFileSync(join(__dirname,"../judge-demo/index.html"),"utf8");
test("the order shortcut follows the four saved checks and precedes Docker",()=>{
  const a=html.indexOf('id="saved-to-orders"');
  assert.ok(a>html.indexOf('id="sco-results"')&&a<html.indexOf('id="native-guide"'));
  assert.match(html,/<a id="saved-to-orders" [^>]*hidden><\/a>/);
  assert.equal((script.match(/savedOrders: "/g)||[]).length,4);
});
test("the saved run offers the browser route only with both receipts and strict policy",()=>{
  const start=script.indexOf("function renderSavedOrders()");
  const end=script.indexOf("function renderSavedChecks()",start);
  assert.ok(start>0&&end>start);
  let link={setAttribute(k,v){this[k]=v},removeAttribute(k){delete this[k]}};
  const panel={hidden:false};
  const ctx={$:id=>id==="paired-plan"?panel:link,t:(key,args)=>key+args.count,
    pairedPlan:{fefo_orders:126,alternative:{kept_fefo:123}},activePolicyId:"strict",scoState:"ready"};
  vm.runInNewContext(script.slice(start,end),ctx);
  ctx.renderSavedOrders();assert.equal(link.href,"#paired-plan");assert.equal(link.textContent,"savedOrders3");
  for(const state of ["idle","pending","mismatch","error"]){
    ctx.scoState=state;ctx.renderSavedOrders();assert.ok(link.hidden);assert.equal(link.href,undefined);
  }
  ctx.scoState="ready";ctx.activePolicyId="inclusive";ctx.renderSavedOrders();assert.ok(link.hidden);
  ctx.activePolicyId="strict";panel.hidden=true;ctx.renderSavedOrders();assert.ok(link.hidden);
  panel.hidden=false;ctx.pairedPlan=null;ctx.renderSavedOrders();assert.ok(link.hidden);
});
