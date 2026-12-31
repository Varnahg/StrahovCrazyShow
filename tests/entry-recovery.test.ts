import test from "node:test";
import assert from "node:assert/strict";
import { findEntryUpdate } from "../client/entry-recovery";

const origin = "https://strahov.reomnik.com";
const old = "/assets/index-ABab5632.js";
const fresh = "/assets/index-d39-8hsi.js";
const chunk = "/assets/game-BRwXDyHb.js";
const chromium = (url = origin + chunk) => new TypeError("Failed to fetch dynamically imported module: " + url);
const safari = new TypeError("Importing a module script failed.");
const html = (path: string) => `<script type="module" crossorigin src="${path}"></script>`;

function fixture(options: {
  active?: string[]; next?: string[]; status?: number; index?: number; mime?: string; htmlType?: string;
} = {}) {
  const owner = new AbortController();
  const calls: string[] = [];
  const modules = (text?: string) => {
    if (text === undefined) return options.active ?? [old];
    assert.equal(text, html(fresh));
    return options.next ?? [fresh];
  };
  const request: typeof fetch = async (input, config) => {
    const url = new URL(String(input));
    assert.equal(config?.cache,"no-store");
    assert.equal(config?.mode,"same-origin");
    assert.equal(config?.redirect,"error");
    assert.equal(config?.credentials,"omit");
    assert.equal(config?.referrerPolicy,"no-referrer");
    assert.equal(url.origin,origin);
    calls.push(config.method+" "+url.pathname);
    if (url.pathname === chunk)
      return new Response(null,{status:options.status??404});
    if (url.pathname === "/") {
      assert.deepEqual([...url.searchParams.keys()],["entryCheck"]);
      return new Response(html(fresh),{headers:{"Content-Type":options.htmlType??"text/html; charset=UTF-8"}});
    }
    assert.equal(url.pathname,fresh);
    return new Response(null,{status:options.index??200,headers:{"Content-Type":options.mime??"text/javascript; charset=utf-8"}});
  };
  const probe = {href:origin+"/?renderBackend=webgpu&panorama=1&revive=old#campus", modules,request};
  return { owner, calls, probe, run:(error:unknown)=>findEntryUpdate(error,owner.signal,probe) };
}

test("a missing hashed Vite chunk and verified new entry offer a cache-busted URL without changing the backend",async()=>{
  for(const [status,error] of [[404,chromium()],[410,new TypeError("error loading dynamically imported module: "+origin+chunk)]] as const) {
    const f=fixture({status});
    const update=await f.run(error);
    assert.equal(update?.href,origin+"/?renderBackend=webgpu&panorama=1&revive=d39-8hsi#campus");
    assert.deepEqual(f.calls,["HEAD "+chunk,"GET /","HEAD "+fresh]);
  }
});

test("Safari without the URL requires a different verified Vite index",async()=>{
  const f=fixture();
  f.probe.href=origin+"/?renderBackend=webgl2";
  assert.equal((await f.run(safari))?.href,origin+"/?renderBackend=webgl2&revive=d39-8hsi");
  assert.deepEqual(f.calls,["GET /","HEAD "+fresh]);
  for (const options of [{next:[old]},{next:[]},{next:[fresh,old]},{index:503},{mime:"text/html"}])
    assert.equal(await fixture(options).run(safari),undefined);
});

test("ordinary failures, malformed and third-party URLs never trigger requests",async()=>{
  for(const error of [new Error("Importing a module script failed."),new TypeError("Failed to fetch"),
    new Error("GPU unavailable"),null,chromium("https://elsewhere.test"+chunk),
    chromium(origin+"/api/session"),chromium(origin+chunk+"?ticket=other"),chromium(origin+"/assets/game.js")]) {
    const f=fixture();
    assert.equal(await f.run(error),undefined);
    assert.deepEqual(f.calls,[]);
  }
  for (const active of [[],[old,fresh],["/client/main.tsx"]]) {
    const f=fixture({active});
    assert.equal(await f.run(chromium()),undefined);
    assert.deepEqual(f.calls,[]);
  }
});

test("an existing original chunk, invalid HTML, dead replacement and network error stay ordinary failures",async()=>{
  for (const options of [{status:200},{status:403},{status:502},{htmlType:"text/plain"},
    {next:["https://elsewhere.test"+fresh]},{next:[old]},{index:404},{mime:"text/html"}])
    assert.equal(await fixture(options).run(chromium()),undefined);
  const f=fixture();
  f.probe.request=async()=>{throw new TypeError("offline");};
  assert.equal(await f.run(chromium()),undefined);
});

test("cancellation and timeout stop outstanding probes, including a late body",async t=>{
  const f=fixture();
  f.owner.abort();
  assert.equal(await f.run(chromium()),undefined);
  assert.deepEqual(f.calls,[]);
  const later=fixture();
  later.probe.request=async()=>{later.owner.abort();return new Response(null,{status:404});};
  assert.equal(await later.run(chromium()),undefined);
  t.mock.timers.enable({apis:["setTimeout"]});
  const slow=fixture();
  let aborted=false;
  slow.probe.request=async(_input,options)=>new Promise((_,reject)=>{
    options!.signal!.addEventListener("abort",()=>{aborted=true;reject(Error("abort"));});
  });
  const waiting=slow.run(safari);
  t.mock.timers.tick(3500);
  assert.equal(await waiting,undefined);
  assert.ok(aborted);
});
