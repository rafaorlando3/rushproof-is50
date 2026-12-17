"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const source = readFileSync(join(__dirname, "../judge-demo/review.js"), "utf8");

function open(hash = "#native-proof", type = "navigate", retry = false) {
  const start = source.indexOf("function prepareNativeProofArrival(");
  const end = source.indexOf("  prepareNativeProofArrival();", start);
  assert.ok(start > 0 && end > start);
  const listeners = new Map(), scrolls = [];
  let resize, timer, top = 760;
  const section = {
    focus: opts => { assert.equal(opts.preventScroll, true); document.activeElement = section; },
    getBoundingClientRect: () => ({ top }),
    scrollIntoView: opts => { scrolls.push(opts.behavior); top = 0; window.scrollY = 720; }
  };
  const button = {getBoundingClientRect: () => ({height:44,top:top+130,bottom:top+174})};
  const window = {
    scrollY: 0, innerHeight: 640,
    performance: {getEntriesByType: () => [{type}]},
    addEventListener(name, cb) {listeners.set(name, cb);},
    removeEventListener(name, cb) {if(listeners.get(name)===cb) listeners.delete(name);},
    ResizeObserver: class {
      constructor(cb) {resize = cb;}
      observe(node) {assert.ok(node);}
      disconnect() {resize = null;}
    }
  };
  const document = {body:{},activeElement:section};
  const location = {hash};
  vm.runInNewContext(source.slice(start,end)+"\nprepareNativeProofArrival(retry);", {
    retry,
    window, document, location, setTimeout(cb){timer=cb;return 1;},clearTimeout(){timer=null;},
    $: id => ({"native-proof":section,"sco-read":button,"demo-app":{}})[id]
  });
  return {window, document, location, section, listeners, scrolls, expire:()=>timer?.(),
    send:(type,target = document)=>listeners.get(type)?.({type,target}),
    layout:y=>{top=y;resize?.();}};
}
test("SCO direct entry compensates late layout without forcing focus or motion", () => {
  const c=open();
  c.layout(18);assert.deepEqual(c.scrolls,[]);
  c.layout(750);c.send("scroll");c.layout(640);
  assert.deepEqual(c.scrolls,["instant","instant"]);
  assert.equal(c.document.activeElement,c.section);
  c.expire();c.layout(700);assert.equal(c.listeners.size,0);assert.equal(c.scrolls.length,2);
});
test("SCO direct entry respects other destinations and restored navigation", () => {
  for(const pair of [["#paired-plan"],["#expiry-compare"],[""],["#native-proof","reload"],["#native-proof","back_forward"]]){
    const c=open(...pair);c.layout(700);assert.equal(c.listeners.size,0);assert.deepEqual(c.scrolls,[]);
  }
});
test("SCO late content yields to user input, manual scroll, focus and navigation",()=>{
  for(const event of ["pointerdown","keydown","wheel","touchstart","hashchange","popstate","pagehide","focusin","scroll"]){
    const c=open();c.send("focusin",c.section);
    if(event==="scroll")c.window.scrollY=160;
    c.send(event);c.layout(900);
    assert.deepEqual(c.scrolls,[],event);assert.equal(c.listeners.size,0,event);
  }
});

test("SCO retry restores the labelled section unless the visitor moved on", () => {
  for (const input of [null, "pointerdown", "keydown", "hashchange", "focusin"]) {
    const c = open("#native-proof", "navigate", true);
    c.document.activeElement = c.document.body;
    if (input) c.send(input);
    c.layout(820);
    assert.equal(c.document.activeElement, input ? c.document.body : c.section);
    assert.deepEqual(c.scrolls, input ? [] : ["instant"]);
  }
});
