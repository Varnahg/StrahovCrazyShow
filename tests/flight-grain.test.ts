import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SignalAmbience, signalInterference } from "../client/signal/ambience";
import type { SignalFrame, SignalPlayer } from "../shared/signal/contract";

function snapshot(): SignalFrame {
  const players = [0, .35, 1].map((noise, slot): SignalPlayer => ({
    slot, noise, x: 0, z: 0, light: true, alive: true, name: "Student", yaw: 0, pitch: 0, stamina: 1,
  }));
  return {
    heat: 27, tick: 200, phase: "running", elapsedMs: 2000, collected: 0, host: 0, mapIndex: 2,
    players, collector: { x: 0, z: -1, yaw: .3, frozen: false },
  };
}

test("danger follows each player even behind the camera, with no beam or direct sight", () => {
  const f = snapshot();
  for (const yaw of [0, Math.PI]) for (const light of [false, true]) for (const frozen of [false, true]) {
    f.collector.frozen = frozen;
    const values = f.players.map(me => signalInterference(f, { ...me, light, yaw }));
    assert.deepEqual(values, [0, .35, 1]);
  }
  const me = f.players[2];
  assert.equal(signalInterference(f, { ...me, alive: false }), 0);
  assert.equal(signalInterference(f, { ...me, noise: NaN }), 0);
  assert.equal(signalInterference(f, { ...me, noise: -1 }), 0);
  assert.equal(signalInterference(f, { ...me, noise: 2 }), 1);
  f.collector.hidden = true;
  assert.ok(f.players.every(p => signalInterference(f, p) === 0));
  delete f.collector.hidden;
  for (const phase of ["lobby", "lost", "won"] as const) {
    f.phase = phase;
    assert.equal(signalInterference(f, me), 0);
  }
});

test("grain transfer keeps the mid-grey floor black, limits bright specks and never captures input", () => {
  const css = readFileSync(new URL("../client/signal/panel.css", import.meta.url), "utf8");
  const tile = decodeURIComponent(css.match(/data:image\/svg\+xml,([^"]+)/)![1]);
  assert.match(tile, /color-interpolation-filters='sRGB'/);
  const matrix = tile.match(/feColorMatrix values='([^']+)'/)![1].split(" ").map(Number);
  assert.equal(matrix.length, 20);
  assert.deepEqual(matrix.slice(15, 19), [0, 0, 0, 0]);
  const alpha = matrix[19];
  assert.ok(alpha > 0 && alpha < .4);
  for (const row of [0, 5, 10]) {
    assert.deepEqual(matrix.slice(row + 1, row + 4), [0, 0, 0]);
    const value = (level: number) => Math.max(0, matrix[row] * level + matrix[row + 4]) * alpha;
    assert.equal(value(.5), 0);
    assert.ok(value(.8) > .12 && value(1) <= .3);
  }
  assert.match(css, /\.sf-interference\s*\{[^}]*pointer-events:\s*none/);
  assert.match(css, /prefers-reduced-motion: reduce[^{}]*\{\s*\.sf-interference i\s*\{\s*animation: none/);
  assert.match(css, /\[data-touch\] \.sf-interference i\s*\{\s*animation: none/);
  const drift = css.match(/@keyframes sf-drift\s*\{[^@]+/)![0];
  assert.doesNotMatch(drift, /brightness|opacity|background-color/);
});

test("vanishing fades the old positional audio only and cannot leak a new bearing", () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const gains: number[][] = [];
  const stops: [number, number | undefined][] = [];
  const reopened: number[] = [];
  let started = 0, closed = 0, now = 0;
  const node = { connect: (to: unknown) => to, disconnect() {} };
  class Context {
    get currentTime() { return now; }
    state = "running";
    createGain() {
      const levels: number[] = [];
      gains.push(levels);
      return { ...node, gain: { value: 0, cancelScheduledValues() {},
        setTargetAtTime(v: number, at: number) {
          if (levels === gains[1] && v === 1) reopened.push(at);
          levels.push(v);
        },
        setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } };
    }
    createBiquadFilter() { return { ...node, frequency: { value: 0 }, Q: { value: 0 } }; }
    createBuffer() { return { getChannelData: () => new Float32Array(65536) }; }
    createBufferSource() {
      const id = started;
      return { ...node, start() { started++; }, stop(at?: number) { stops.push([id, at]); } };
    }
    async close() { closed++; }
  }
  const audio = new SignalAmbience();
  try {
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: Context });
    const f = snapshot(), me = f.players[2];
    audio.unlock();
    audio.update(f, me, false, false);
    assert.equal(started, 3, "wind and a two-layer breath");
    now = .1;
    f.collector.hidden = true;
    audio.update(f, me, false, true);
    audio.update(f, me, false, false);
    assert.equal(started, 3);
    assert.deepEqual(stops.map(([id]) => id), [1, 2]);
    assert.ok(stops.every(([, at]) => at! > now && at! <= now + .05));
    assert.deepEqual(gains[1], [0]);
    assert.ok(gains[0][0] > 0 && !gains[0].includes(0));
    audio.update(f, me, true, false);
    assert.equal(started, 5, "confirmed paper can still be heard");
    now = .8; // Return after 700 ms, before the original 1.1 s breath would end.
    delete f.collector.hidden;
    f.collector.x = 2;
    audio.update(f, me, false, false);
    assert.deepEqual(gains[1], [0, 1]);
    assert.equal(started, 7);
    assert.ok(reopened[0] >= stops[1][1]!);
    now = .81;
    f.collector.hidden = true;
    audio.update(f, me, false, false);
    now = .815;
    delete f.collector.hidden;
    audio.update(f, me, false, false);
    assert.deepEqual(stops.map(([id]) => id), [1, 2, 5, 6], "paper and wind are independent");
    assert.ok(reopened[1] >= stops[3][1]!, "no reopening during the previous fade");
    assert.equal(started, 7, "do not stack sources while the old direction fades");
    now = .9;
    audio.update(f, me, false, false);
    assert.equal(started, 9);
    audio.close();
    assert.deepEqual(stops.at(-1), [0, undefined], "only closing stops wind");
    assert.equal(closed, 1);
  } finally {
    audio.close();
    if (descriptor) Object.defineProperty(globalThis, "AudioContext", descriptor);
    else Reflect.deleteProperty(globalThis, "AudioContext");
  }
});
