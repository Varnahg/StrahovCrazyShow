import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

// SDK 0.18 captures WebSocket at import time. Supply only an in-memory wire
// so the real Room.connect, onDrop, handleReconnection and onLeave run here.
const sockets: { onclose?: (event: { code: number }) => void; closed: boolean }[] = [];
const original = globalThis.WebSocket;
const sdk = await (async () => {
  try {
    globalThis.WebSocket = class {
      onclose?: (event: { code: number }) => void;
      closed = false;
      constructor() { sockets.push(this); }
      close() { this.closed = true; this.onclose?.({ code: 1006 }); }
    } as unknown as typeof WebSocket;
    return await import("@colyseus/sdk");
  } finally {
    globalThis.WebSocket = original;
  }
})();
const { AutoReconnect, disableSdkReconnect, RecoveryClient } = await import("../client/auto-reconnect");

function pendingJoin() {
  let resolve!: (value: boolean) => void, reject!: (error: Error) => void;
  const promise = new Promise<boolean>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("the installed SDK emits a final leave without retrying the released seat", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  class JoinedRoom extends sdk.Room {
    protected joinedAtTime = Date.now() - 60_000;
  }
  for (const code of [1006, 4010, 4003, 4000, 1008, 4401]) {
    const calls: string[] = [];
    const room = new JoinedRoom("test");
    room.connect("in-memory", {});
    assert.ok(room.reconnection.enabled);
    disableSdkReconnect(room);
    room.onDrop(n => calls.push("drop:" + n));
    room.onLeave(n => calls.push("leave:" + n));
    const count = sockets.length;
    sockets.at(-1)!.onclose!({ code });
    t.mock.timers.tick(60_000);
    assert.equal(sockets.length, count);
    assert.equal(room.reconnection.isReconnecting, false);
    assert.deepEqual(calls, code === 1006 || code === 4010
      ? ["drop:" + code, "leave:" + code] : ["leave:" + code]);
  }
});

test("one owner covers 1006, 4003, the manual button, wake events and a still occupied account", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending: boolean[] = [], failures: unknown[] = [];
  const first = pendingJoin();
  let attempts = 0;
  const recovery = new AutoReconnect({
    connect: async () => ++attempts === 1 ? first.promise : true,
    onPending: active => pending.push(active), onFailure: error => failures.push(error),
  });
  assert.ok(recovery.onLeave(1006));
  assert.ok(recovery.onLeave(4003));
  assert.equal(await recovery.manual(), false);
  t.mock.timers.tick(499);
  assert.equal(attempts, 0);
  t.mock.timers.tick(1);
  recovery.refresh();
  t.mock.timers.tick(11_900);
  assert.equal(attempts, 1);
  first.reject(new sdk.MatchMakeError("account-already-playing", sdk.ErrorCode.AUTH_FAILED));
  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(attempts, 2);
  assert.equal(recovery.signal, undefined);
  assert.deepEqual(pending, [true, false]);
  assert.deepEqual(failures, []);
});

test("the installed SDK cancels a real pending join between reservation and WebSocket handshake", async () => {
  const owner = new AbortController();
  const client = new RecoveryClient("http://127.0.0.1", {
    fetchFn: async (_url, init) => {
      assert.equal(init?.signal, owner.signal);
      return Response.json({ name: "test", roomId: "world", sessionId: "pending", processId: "test" });
    },
  });
  client.http.options.signal = owner.signal;
  const initial = sockets.length;
  const joining = client.joinById("world", {});
  await setImmediate();
  assert.equal(sockets.length, initial + 1);
  assert.equal(sockets.at(-1)!.closed, false);
  owner.abort();
  await assert.rejects(joining);
  assert.equal(sockets.at(-1)!.closed, true);
});

test("a hung attempt that went offline retains a single chance on wake", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const signals: AbortSignal[] = [];
  let paused = false;
  const recovery = new AutoReconnect({
    paused: () => paused,
    connect: async signal => signals.push(signal) === 1 ? pendingJoin().promise : true,
  });
  recovery.onLeave(1006);
  t.mock.timers.tick(500);
  paused = true;
  t.mock.timers.tick(12_000);
  await setImmediate();
  assert.equal(signals[0].aborted, true);
  t.mock.timers.tick(600_000);
  assert.equal(signals.length, 1);
  paused = false;
  recovery.refresh();
  recovery.refresh();
  await setImmediate();
  assert.equal(signals.length, 2);
  assert.equal(recovery.signal, undefined);
});

test("cancel aborts a pending join and cannot let a late failure change the next owner", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = pendingJoin(), next = pendingJoin();
  const signals: AbortSignal[] = [];
  const recovery = new AutoReconnect({
    connect: signal => (signals.push(signal) === 1 ? first : next).promise,
    onFailure: () => assert.fail("cancelled failure"),
  });
  recovery.onLeave(1006);
  recovery.cancel();
  t.mock.timers.tick(60_000);
  assert.equal(signals.length, 0);
  const cancelled = recovery.manual();
  recovery.cancel();
  assert.equal(signals[0].aborted, true);
  const current = recovery.manual();
  first.reject(new Error("late"));
  assert.equal(await cancelled, false);
  assert.equal(recovery.signal, signals[1]);
  next.resolve(true);
  assert.equal(await current, true);
});

test("normal, consented, policy and unknown closes stay stopped even after a wake", () => {
  const recovery = new AutoReconnect({ connect: async () => assert.fail("unexpected join") });
  for (const code of [1000, 4000, 1008, 4401, 4002, 403, 4403, 4999]) {
    assert.ok(recovery.onLeave(1006));
    assert.equal(recovery.onLeave(code), false);
    recovery.refresh();
    assert.equal(recovery.signal, undefined);
  }
});

test("auth rejection, account change and rate limiting are terminal", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const error of [
    new sdk.MatchMakeError("login-required", sdk.ErrorCode.AUTH_FAILED),
    new sdk.MatchMakeError("denied", 1008),
    new sdk.MatchMakeError("expired", 4401),
    new sdk.MatchMakeError("account-changed", 409),
    new sdk.MatchMakeError("auth-busy", 429),
    new Error("account-disabled"),
  ]) {
    let attempts = 0;
    const failures: unknown[] = [];
    const recovery = new AutoReconnect({
      connect: async () => { attempts++; throw error; },
      onFailure: value => failures.push(value),
    });
    recovery.onLeave(4003);
    t.mock.timers.tick(500);
    await setImmediate();
    recovery.refresh();
    t.mock.timers.tick(60_000);
    assert.equal(attempts, 1);
    assert.deepEqual(failures, [error]);
    assert.equal(recovery.signal, undefined);
  }
});

test("offline and occupied-seat failures exhaust a finite series and allow one manual retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const errors = [
    new TypeError("fetch failed"),
    new sdk.MatchMakeError("unavailable", 503),
    new sdk.MatchMakeError("Platná multiplayerová relace je vyžadována.", sdk.ErrorCode.APPLICATION_ERROR),
  ];
  let attempts = 0, failed = 0;
  const recovery = new AutoReconnect({
    connect: async () => { throw errors[attempts++ % errors.length]; },
    onFailure: () => failed++,
  });
  recovery.onLeave(4010);
  for (const delay of [500, 1000, 2000, 4000, 6000, 10000, 60000]) {
    t.mock.timers.tick(delay);
    await setImmediate();
  }
  assert.equal(attempts, 6);
  assert.equal(failed, 1);
  assert.equal(await recovery.manual(), false);
  t.mock.timers.tick(60_000);
  assert.equal(attempts, 7);
  assert.equal(failed, 2);
});
