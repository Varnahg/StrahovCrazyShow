import assert from "node:assert/strict";
import test from "node:test";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { Game } from "../client/game";
import { TouchInput, stickDirection } from "../client/touch/input";
import { touchMode } from "../client/touch/controls";
import { FIXED_DT } from "../shared/netcode";
import type { Input } from "../shared/types";
import { VEHICLES } from "../shared/vehicle-models";

function sample(vehicle = false) {
  const commands: Input[] = [];
  const input = new TouchInput();
  const game = Object.assign(Object.create(Game.prototype), {
    ready: true, network: false, accumulator: 0, seq: 0, yaw: 0, previousPosition: Vector3.Zero(),
    keys: new Set(["KeyA", "KeyS", "KeyQ"]), touch: { input, keys: input.keys },
    trafficInstant: () => 1, capturePreviousCarPose() {}, sim: { tick() {} },
    actor: { vehicle, position: Vector3.Zero(), car: vehicle ? { model: VEHICLES.roadster } : undefined,
      step: (command: Input) => commands.push(command) },
  }) as Game;
  const step = () => {
    game.advanceSimulation(FIXED_DT, 0);
    return commands.at(-1)!;
  };
  return { game, step, input };
}

test("eight sectors, dead zone and steering without disturbing the pedals", () => {
  for (const right of [-1, 0, 1]) for (const forward of [-1, 0, 1]) {
    assert.deepEqual(stickDirection(.7 * right, -.7 * forward, false), { right, forward });
  }
  assert.deepEqual(stickDirection(.11, .11, false), { right: 0, forward: 0 });
  assert.deepEqual(stickDirection(.08, -1.5, false), { right: 0, forward: 1 });
  assert.deepEqual(stickDirection(-.7, -.7, true), { right: -1, forward: 0 });
});

test("actual fixed input uses screen-right at each heading, sprint and a short jump exactly once", () => {
  const { game, step, input } = sample();
  input.direction(1, 0);
  input.hold("run", true);
  input.hold("jump", true);
  input.hold("jump", false);
  const viewport = new Viewport(0, 0, 844, 390);
  const projection = Matrix.PerspectiveFovRH(.85, viewport.width / viewport.height, .08, 1100);
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2, .75]) {
    game.yaw = yaw;
    input.direction(1, 0);
    const c = step();
    assert.ok(c.z * Math.sin(yaw) - c.x * Math.cos(yaw) > .999);
    assert.ok(c.run);
    assert.equal(c.jump, yaw === 0);
    input.direction(-1, 0);
    const left = step();
    const target = new Vector3(Math.sin(yaw) * 5, 0, Math.cos(yaw) * 5);
    const transform = Matrix.LookAtRH(Vector3.Zero(), target, Vector3.Up()).multiply(projection);
    const screen = (command: Input) => Vector3.Project(target.add(new Vector3(command.x, 0, command.z)),
      Matrix.Identity(), transform, viewport).x;
    assert.ok(screen(left) < viewport.width / 2 && screen(c) > viewport.width / 2);
  }
  input.hold("jump", true);
  assert.ok(step().jump);
  assert.ok(!step().jump);
  input.clear();
  assert.ok(!step().run);
  const stopped = step();
  assert.equal(Math.hypot(stopped.x, stopped.z), 0);
  assert.deepEqual([...game.keys], ["KeyA", "KeyS", "KeyQ"]);
});

test("roadster throttle, steering, roll, lift and handbrake reach canonical inputs", () => {
  const { game, step, input } = sample(true);
  assert.equal(touchMode(game), "roadster");
  input.hold("throttle", true);
  input.direction(1);
  input.hold("jets", true);
  input.hold("rollRight", true);
  const c = step();
  // canonicalInput scales the diagonal before rounding to the wire grid.
  const diagonal = Math.round(Math.SQRT1_2 * 32767) / 32767;
  assert.deepEqual([c.x, c.z, c.run, c.roll, c.jump], [-diagonal, diagonal, true, 1, false]);
  input.direction(0);
  assert.equal(step().z, 1);
  input.hold("throttle", false);
  input.hold("brake", true);
  input.hold("rollRight", false);
  input.hold("rollLeft", true);
  input.hold("drift", true);
  assert.equal(step().z, -1);
  assert.equal(step().roll, -1);
  assert.ok(step().jump && step().jump);
  input.clear();
  assert.ok(!step().jump && !step().run && !step().roll);
  for (const field of ["respawnPending", "uiModal", "graphicsApplying"] as const) {
    game[field] = true;
    assert.equal(touchMode(game), null);
    game[field] = false;
  }
});
