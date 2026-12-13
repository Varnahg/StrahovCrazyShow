import assert from "node:assert/strict";
import test from "node:test";
import { DriveWireSocket } from "../client/drive-wire-socket";
import { NetworkInbox } from "../client/network-planner-bridge";

test("loss of the native connection stops sending before the close task runs", () => {
  const posted: {kind:string; inbox?:SharedArrayBuffer}[] = [];
  const worker = { onmessage: null as null | ((event:{data:object})=>void),
    postMessage(data:typeof posted[number]) { posted.push(data); }, terminate() {} };
  const socket = new DriveWireSocket("ws://127.0.0.1/test",undefined,()=>worker as unknown as Worker,"active");
  const peer = new NetworkInbox(posted[0].inbox);
  worker.onmessage!({data:{kind:"open"}});
  assert.equal(socket.readyState, 1);
  peer.close();
  assert.equal(socket.readyState, 2);
  socket.send(new Uint8Array([42]));
  assert.equal(posted.length, 1);
  worker.onmessage!({data:{kind:"close",code:1006,wasClean:false}});
  assert.equal(socket.readyState, 3);
});

test("worker relay preserves message order, byte ranges, timestamps and close lifecycle", () => {
  const posted: object[] = [];
  let terminated = 0;
  const worker = { onmessage: null as null | ((event: { data: object }) => void),
    postMessage(data: object) { posted.push(data); }, terminate() { terminated++; } };
  const socket = new DriveWireSocket("ws://127.0.0.1:4179/realtime", undefined, () => worker as unknown as Worker);
  const order: (string | number)[] = [];
  socket.onopen = () => order.push("open");
  socket.onmessage = event => {
    order.push(new Uint8Array(event.data)[0]);
    assert.equal((event as MessageEvent & { workerReceivedAtMs: number }).workerReceivedAtMs, 123);
  };
  socket.addEventListener("close", () => order.push("close"));
  worker.onmessage!({ data: { kind: "open" } });
  const payload = Uint8Array.from([99, 42, 13]);
  socket.send(payload.subarray(1, 2));
  payload[1] = 0;
  assert.deepEqual(new Uint8Array((posted[1] as { data: ArrayBuffer }).data), Uint8Array.from([42]));
  assert.equal(socket.bufferedAmount, 1);
  worker.onmessage!({ data: { kind: "sent", bytes: 1 } });
  for (const byte of [7, 8]) worker.onmessage!({ data: { kind: "message", data: Uint8Array.of(byte).buffer, receivedAtMs: 123 } });
  socket.close();
  worker.onmessage!({ data: { kind: "close", code: 1000, wasClean: true } });
  assert.deepEqual(order, ["open", 7, 8, "close"]);
  assert.equal(socket.bufferedAmount, 0);
  assert.equal(terminated, 1);
  assert.deepEqual(posted.slice(2).map(row => (row as { kind: string }).kind), ["consumed", "consumed", "close"]);
});
