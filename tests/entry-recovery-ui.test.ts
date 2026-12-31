import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { LoadingScreen } from "../client/loading-screen";
import type { EntryUpdate } from "../client/entry-recovery";

// Execute exactly the application's entry effect and its loading screen.
// Only the two imports, update check and renderer are replaced.
const input = readFileSync(new URL("../client/ui.tsx",import.meta.url),"utf8");
const source = ts.createSourceFile("ui.tsx",input,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let effect="", screen="";
function visit(node:ts.Node) {
  if (ts.isCallExpression(node) && node.expression.getText(source)==="useEffect" &&
      node.arguments[0]?.getText(source).includes('"mode-change"'))
    effect=node.arguments[0].getText(source);
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source)==="LoadingScreen")
    screen=node.getText(source);
  ts.forEachChild(node,visit);
}
visit(source);
assert.ok(effect && screen);
function compile(code:string) {
  return new Script(ts.transpileModule(code,{fileName:"entry.tsx",compilerOptions:{
    module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,
  }}).outputText);
}
const call=compile("("+effect.replaceAll("import(","load(").replaceAll("import.meta.env","flags")+")()");
const render=compile("("+screen+")");

test("reconnect is unreachable during module failure and cannot invalidate the update probe",async()=>{
  assert.match(input,/\{ready && mode === "multi" && !connected && \(\s*<button className="reconnect primary"/);
  const start=input.indexOf("const reconnect = async () =>");
  const end=input.indexOf("const enter = async",start);
  assert.ok(start>0 && end>start);
  const js=compile("(()=>{"+input.slice(start,end)+"return reconnect;})()");
  const connectionAttempt={current:7};
  const calls:number[]=[];
  for (const current of [null,{ready:false},{ready:true}]) {
    const ready=!!current?.ready;
    const execute=js.runInNewContext({game:{current},connectionAttempt,connect:async(n:number)=>calls.push(n)});
    await execute();
    assert.equal(connectionAttempt.current,ready?8:7);
    assert.deepEqual(calls,ready?[8]:[]);
  }
});
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
const failure=new TypeError("Failed to fetch dynamically imported module: https://strahov.reomnik.com/assets/game-BRwXDyHb.js");
const update={href:"https://strahov.reomnik.com/?renderBackend=webgpu&revive=d39-8hsi"};
function fixture(mode:"guest"|"multi",stage="import") {
  const canvas={current:{dataset:{}}}, game={current:null as object|null};
  const room={current:mode==="multi"?{}:null},connectionAttempt={current:7};
  const errors:(EntryUpdate|string)[]=[], actions:string[]=[];
  let release!:(update?:EntryUpdate)=>void;
  const pending=new Promise<EntryUpdate|undefined>(resolve=>{release=resolve;});
  let owner:AbortSignal|undefined;
  const run=call.runInNewContext({
    mode,modeRef:{current:mode},canvas,game,room,connectionAttempt,AbortController,performance,
    sessionDiagnostics:{event(){}},setStartupStage(){},observeStartupProgress:()=>()=>{},
    flags:{DEV:false,PROD:true},userBenchmark:{current:false},
    load:async(name:string)=>{
      actions.push(name);
      if(name==="./game" && stage==="import") throw failure;
      return {createGameEngine:async()=>{throw failure;}};
    },
    disconnectRoom(reason:string,expected:{room:object|null;attempt:number}) {
      assert.equal(reason,"startup-failure");
      assert.equal(expected.room,room.current);
      assert.equal(expected.attempt,connectionAttempt.current);
      actions.push("disconnect");room.current=null;connectionAttempt.current++;
    },
    findEntryUpdate(error:unknown,signal:AbortSignal) {
      assert.equal(error,failure);
      actions.push("check");owner=signal;return pending;
    },
    requestWebGlFallback:()=>{actions.push("renderer");return null;},
    window:{location:{}},t:()=> "ordinary failure",setError:(v:EntryUpdate|string)=>errors.push(v),
  }) as ()=>void;
  return {canvas,game,room,connectionAttempt,errors,actions,release,cleanup:run,signal:()=>owner};
}

test("the actual guest and multiplayer startup effects only offer a confirmed update on import failure",async()=>{
  for (const mode of ["guest","multi"] as const) {
    const f=fixture(mode);
    await tick();
    assert.deepEqual(f.actions,["./game","./render-engine",...(mode==="multi"?["disconnect"]:[]),"check"]);
    assert.deepEqual(f.errors,[]);
    f.release(update);
    await tick();
    assert.deepEqual(f.errors,[update]);
    f.cleanup();
  }
  const f=fixture("guest");
  await tick();f.release();await tick();
  assert.deepEqual(f.errors,["ordinary failure"]);
  f.cleanup();
});

test("a stale handler cannot change a newly owned canvas, room, game or network attempt",async()=>{
  for (const kind of ["canvas","room","game","attempt","abort"]) {
    const f=fixture("multi");
    await tick();
    if(kind==="canvas")f.canvas.current={dataset:{}};
    if(kind==="room")f.room.current={};
    if(kind==="game")f.game.current={};
    if(kind==="attempt")f.connectionAttempt.current++;
    if(kind==="abort"){ f.cleanup();assert.ok(f.signal()?.aborted); }
    f.release(update);
    await tick();
    assert.deepEqual(f.errors,[]);
    assert.equal(f.actions.filter(s=>s==="disconnect").length,1);
    if(kind!=="abort")f.cleanup();
  }
});

test("a renderer error with the same message cannot be reported as a failed entry import",async()=>{
  const f=fixture("guest","renderer");
  await tick();
  assert.deepEqual(f.actions,["./game","./render-engine","renderer"]);
  assert.deepEqual(f.errors,["ordinary failure"]);
  f.cleanup();
});

test("the real UI keeps drafts in the original tab and offers WebGL2 on other failures",()=>{
  const view=(error:EntryUpdate|string,feedbackLocale:string)=>renderToStaticMarkup(render.runInNewContext({
    React,LoadingScreen,error,feedbackLocale,rendererGeneration:0,rendererCompatibility:false,
    startupStage:"import",localizeNotice:(text:string)=>text,leave(){},openFeedback(){},t:(text:string)=>text,
  }));
  for(const locale of ["cs","en"]) {
    const current=view(update,locale);
    assert.match(current,/data-entry-update/);
    assert.match(current,/target="_blank" rel="noopener noreferrer"/);
    assert.match(current,/renderBackend=webgpu&amp;revive=d39-8hsi/);
    assert.match(current,locale==="cs"?/Otevřít aktuální hru/:/Open the updated game/);
    assert.doesNotMatch(current,/data-renderer-fallback/);
    const renderer=view("Device lost",locale);
    assert.match(renderer,/data-renderer-fallback="webgl2"/);
    assert.doesNotMatch(renderer,/data-entry-update/);
  }
});
