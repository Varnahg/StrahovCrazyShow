import { strict as assert } from "node:assert";
import test from "node:test";
import { createHash } from "node:crypto";
import { isVersionedCad, readCadAsset, readCadExterior } from "../client/cad-asset-cache";
import repairs from "../shared/data/assets/cad-surface-repair-20261114.json";
import exteriors from "../shared/data/assets/cad-budget-exteriors-20261213.json";

const model = new Uint8Array([0x67,0x6c,0x54,0x46,7,9,2,1]);
const sha256 = createHash("sha256").update(model).digest("hex");
const pin = {bytes:model.byteLength,sha256};
const url = "/cad-budget/v1/b06.glb?v=" + sha256;

test("only the four exact same-origin immutable CAD requests can reuse stale HTTP cache",()=>{
  for (const id of ["b01","b06"] as const) {
    const source=repairs[id], far=exteriors[id];
    assert.ok(isVersionedCad(source.url+"?v="+source.sha256,source));
    assert.ok(isVersionedCad("/cad-budget/v1/"+id+".glb?v="+far.sha256,far));
  }
  for(const path of ["https://example.invalid"+url,"/"+url,url+"&v="+sha256,url+"#x",url+"\n",
    url.split("?")[0],"/api/presence?v="+sha256,url.replace("b06","b04"),url.replace(sha256,"a".repeat(64))]){
    assert.equal(isVersionedCad(path,pin),false,path);
  }
});

test("accept decoded bytes after Brotli and verify every hit",async t=>{
  const fetch=t.mock.method(globalThis,"fetch",async()=>new Response(model,{headers:{"Content-Length":"5","Content-Encoding":"br"}}));
  const result=await readCadAsset(url,pin);
  assert.deepEqual(new Uint8Array(result),model);
  assert.equal(fetch.mock.callCount(),1);
  const options=fetch.mock.calls[0].arguments[1]!;
  assert.equal(options.cache,"force-cache");
  assert.equal(options.mode,"same-origin");
  assert.equal(options.redirect,"error");
});

test("repair exactly once after wrong length, wrong content or corrupt encoded data",async t=>{
  for (const bad of [new Response(model.slice(1)),new Response(model.slice().reverse()),
     {ok:true,arrayBuffer(){throw new TypeError("decode");}}]) {
    const order:unknown[]=[];
    const request=t.mock.method(globalThis,"fetch",async (_:string,options:RequestInit)=>{
      order.push(options.cache);
      return order.length===1 ? bad : new Response(model);
    });
    try {
      assert.deepEqual(new Uint8Array(await readCadAsset(url,pin)),model);
      assert.deepEqual(order,["force-cache","reload"]);
    } finally {request.mock.restore();}
  }
});

test("a second bad response never reaches a decoder and network errors do not loop",async t=>{
  const request=t.mock.method(globalThis,"fetch",async()=>new Response(model.slice().reverse()));
  await assert.rejects(readCadAsset(url,pin),/neodpovídá/);
  assert.equal(request.mock.callCount(),2);
  request.mock.restore();
  const missing=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  await assert.rejects(readCadAsset(url,pin),/404/);
  assert.equal(missing.mock.callCount(),1);
  missing.mock.restore();
  const offline=t.mock.method(globalThis,"fetch",async()=>{throw new TypeError("offline");});
  const result=await readCadExterior(url,pin,new AbortController().signal);
  assert.equal(result.ok,false);
  assert.equal(offline.mock.callCount(),1);
});

test("aborting an overlapping exterior stops reads without scheduling another request",async t=>{
  const controller=new AbortController();
  const fetch=t.mock.method(globalThis,"fetch",async()=>{
    controller.abort();
    return new Response(model.slice(1));
  });
  const result=await readCadExterior(url,pin,controller.signal);
  assert.equal(result.ok,false);
  if(!result.ok)assert.equal((result.error as Error).name,"AbortError");
  await assert.rejects(readCadAsset(url,pin,controller.signal),{name:"AbortError"});
  assert.equal(fetch.mock.callCount(),1);
});
