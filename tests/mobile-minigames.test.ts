import assert from "node:assert/strict";
import test from "node:test";
import { TouchInput } from "../client/touch/input";
import { RaceControls } from "../client/race/controls";
import { SignalControls, SignalPointer } from "../client/signal/controls";

test("race has exclusive input sources, stable 30 Hz, no deferred boost or stuck brake", () => {
  const race = new RaceControls(), pad = new TouchInput();
  race.hold("KeyA", true);
  race.touch = pad.keys;
  pad.direction(1);
  pad.hold("throttle", true);
  pad.hold("boost", true);
  race.hold("ShiftLeft", false);
  assert.deepEqual(race.read(0), { throttle: 1, steer: 1, brake: false, boost: true });
  pad.hold("boost", false);
  pad.hold("drift", true);
  assert.equal(race.read(1 / 60), undefined);
  assert.deepEqual(race.read(1 / 60), { throttle: 1, steer: 1, brake: true, boost: false });
  race.clear();
  assert.deepEqual(race.read(0), { throttle: 0, steer: 0, brake: false, boost: false });
  race.touch = undefined;
  race.hold("KeyA", true);
  assert.equal(race.read(.04)?.steer, -1);
});

test("night search accepts the second finger without any pointer lock and sends a neutral sprint stop", () => {
  const c = new SignalControls(), pad = new TouchInput();
  let id = 0;
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: new EventTarget(), focus() {},
    setPointerCapture(n: number) { id = n; },
    hasPointerCapture(n: number) { return id === n; },
    releasePointerCapture() { id = 0; },
    requestPointerLock() { assert.fail("touch must never lock"); },
  });
  const pointer = new SignalPointer(canvas as unknown as HTMLCanvasElement, c, () => true,
    () => {}, () => {}, () => assert.fail());
  const fire = (type: string, pointerId: number, x: number) => canvas.dispatchEvent(
    Object.assign(new Event(type), { pointerId, isPrimary: false, pointerType: "touch", button: 0, clientX: x, clientY: 0 }));
  c.hold("KeyA", true);
  pad.direction(0, 1);
  pad.hold("run", true);
  c.setTouch(pad.keys);
  fire("pointerdown", 7, 0);
  fire("pointermove", 8, 24);
  assert.equal(c.yaw, 0);
  fire("pointermove", 7, 48);
  const move = c.read(0)!;
  assert.ok(move.yaw < 0 && move.sprint && move.forward === 1 && move.right === 0);
  fire("pointercancel", 7, 48);
  assert.equal(id, 0);
  c.clear();
  assert.equal(c.read(40)?.forward, 0);
  assert.equal(c.read(41, true)?.sprint, false);
  pointer.dispose();
});
