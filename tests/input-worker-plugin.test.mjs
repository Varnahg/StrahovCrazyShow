import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inputWorkerPlugin } from "../scripts/performance/input-worker-plugin.mjs";

test("the opt-in transform is scoped to the pinned Colyseus transport and fails on drift",()=>{
  const sdk=new URL("./transport/WebSocketTransport.mjs",import.meta.resolve("@colyseus/sdk"));
  const text=readFileSync(sdk,"utf8");
  const plugin=inputWorkerPlugin();
  assert.equal(plugin.apply,"build");
  assert.equal(plugin.transform(text,"/other/WebSocketTransport.mjs"),undefined);
  assert.throws(()=>plugin.buildEnd(),/not found/);
  assert.throws(()=>plugin.transform(text.replace("0.18.5","other"),sdk.pathname),/Unexpected/);
  const a=plugin.transform(text,sdk.pathname);
  assert.match(a,/InputWebSocket as WebSocket/);
  assert.doesNotMatch(a,/const WebSocket = globalThis.WebSocket/);
  plugin.buildEnd();
});
