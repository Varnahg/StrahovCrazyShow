import assert from "node:assert/strict";
import test from "node:test";
import {runInNewContext} from "node:vm";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {publicRenderer,renderOption} from "../client/render-options.mjs";
import {renderGate} from "../scripts/performance/scene-fast-plugin.mjs";
import {requested} from "../client/pbr-reuse.mjs";

test("public startup preserves saved quality and handles blocked storage, profiling stays local",()=>{
  const location=new URL("https://strahov.reomnik.com/?profileSceneTriangles=1");
  const ui=readFileSync(new URL("../client/ui.tsx",import.meta.url),"utf8");
  const prefs=ui.slice(ui.indexOf("const readRenderPreferences ="),ui.indexOf("function authMessage("));
  const js=ts.transpileModule(prefs+"\nreadRenderPreferences();",{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const get=getItem=>runInNewContext(js,{location,publicRenderer,localStorage:{getItem},
    createRenderPreferences:(mode="auto")=>mode,parseRenderPreferences:v=>v.mode});
  assert.equal(get(()=>null),"medium");
  assert.equal(get(()=>{throw Error("blocked");}),"medium");
  assert.equal(get(()=>"{"),"medium");
  assert.equal(get(()=>'{"mode":"high"}'),"high");
  const text=readFileSync(new URL("../client/game.ts",import.meta.url),"utf8");
  const ast=ts.createSourceFile("game.ts",text,ts.ScriptTarget.Latest,true);
  const ctor=ast.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text==="Game").members.find(ts.isConstructorDeclaration);
  const guard=ctor.body.statements.find(s=>ts.isIfStatement(s)&&s.expression.getText(ast).includes('"drawBatches"'));
  let installs=0;
  const block=ts.transpileModule("function apply(){"+guard.getText(ast)+"}apply.call(current);",
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  runInNewContext(block,{location,publicRenderer,current:{engine:{isWebGPU:true}},loopback:false,
    meshDrawParams:location.searchParams,installStaticDrawBatches:()=>{installs++;},sessionDiagnostics:{event(){}}});
  assert.equal(installs,1);
});

test("the public game activates the rendering adapters without enabling debug options on other hosts",()=>{
  for (const address of ["https://strahov.reomnik.com/","https://strahov.reomnik.com/?speed60=0"]) {
    const location=new URL(address);
    assert(publicRenderer(location));
    assert(requested(location));
    assert.equal(renderOption(location,"speed60"),!location.search);
  }
  for(const name of ["fastDraw","fastSelection","fastWorld","fastOrder","fastCars"]) {
    const gate=renderGate(name);
    assert.equal(runInNewContext(gate,{}),false);
    for(const [url,enabled] of [
      ["https://strahov.reomnik.com/",true],["https://strahov.reomnik.com/?speed60=0",true],
      ["https://strahov.reomnik.com.example.org/?"+name+"=1",false],
      ["http://strahov.reomnik.com/?"+name+"=1",false],["https://strahov.reomnik.com:444/",false],
      ["http://127.0.0.1:4337/?"+name+"=1",true],["http://localhost/",false],
      ["http://localhost/?"+name+"=1&"+name+"=1",false],
    ])assert.equal(runInNewContext(gate,{location:new URL(url),URLSearchParams}),enabled,name+" "+url);
  }
});
