import assert from "node:assert/strict";
import test from "node:test";
import { HitchEventLoop } from "../client/hitch-event-loop";

test("counts only timer tasks inside the gap after the game callback", () => {
  const loop = new HitchEventLoop();
  loop.reset(0);
  for (const ms of [3, 32, 63, 101, 135, 160, 192]) loop.tick(ms);
  assert.deepEqual(loop.interval(32, 160), {
    fromMs: 32, toMs: 160, complete: true, deliveries: 3, maxSilenceMs: 38,
  });
  assert.deepEqual(loop.interval(200, 515), {
    fromMs: 200, toMs: 515, complete: true, deliveries: 0, maxSilenceMs: 315,
  });
});

test("reset, late start and bounded history preserve actual coverage", () => {
  const loop = new HitchEventLoop();
  assert.equal(loop.interval(0, 40), null);
  for (let ms = 32; ms <= 32 * 140; ms += 32) loop.tick(ms);
  assert.equal(loop.interval(0, 100), null);
  assert.deepEqual(loop.interval(0, 480), {
    fromMs: 384, toMs: 480, complete: false, deliveries: 2, maxSilenceMs: 32,
  });
  loop.reset(5000);
  assert.equal(loop.interval(4800, 5000), null);
  assert.equal(loop.interval(5020, 5010), null);
  assert.deepEqual(loop.interval(4990, 5010), {
    fromMs: 5000, toMs: 5010, complete: false, deliveries: 0, maxSilenceMs: 10,
  });
});
