import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Game } from "../client/game";
import { HUNT_POINTS } from "../shared/world";
import { vehicleCameraCanFollow } from "../shared/controls";
import { getLocale, setLocale } from "../client/i18n";
import { initPhysics } from "../shared/simulation";
import { createReplayFixture, REPLAY_AT } from "./helpers/prediction-replay-fixture";

function withInputFixture(
  run: (
    game: Game,
    counts: { locks: number; unlocks: number },
    documentStub: any,
  ) => void,
) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "document");
  const counts = { locks: 0, unlocks: 0 };
  const documentStub: any = {
    pointerLockElement: null,
    exitPointerLock() {
      counts.unlocks++;
      this.pointerLockElement = null;
    },
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: documentStub,
  });
  const canvas: any = {
    style: {},
    focus() {},
    closest() {
      return null;
    },
    hasPointerCapture() {
      return false;
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    requestPointerLock() {
      counts.locks++;
      documentStub.pointerLockElement = canvas;
    },
  };
  const game = Object.assign(Object.create(Game.prototype), {
    canvas,
    ready: true,
    uiModal: false,
    orbiting: false,
    yaw: Math.PI,
    pitch: 0.28,
    distance: 8,
    keys: new Set(),
    lastCameraInput: 0,
    actor: {
      vehicle: true,
      speed: 4,
      yaw: 0.4,
      position: { ...HUNT_POINTS[0], y: 1 },
    },
  }) as Game;
  try {
    run(game, counts, documentStub);
  } finally {
    if (prior) Object.defineProperty(globalThis, "document", prior);
    else Reflect.deleteProperty(globalThis, "document");
  }
}
test("V is exclusive to vehicles and always returns to an on-foot eye view", () =>
  withInputFixture((game) => {
    game.toggleCarView();
    assert.equal(game["driverView"], true);
    game.toggleCarView();
    assert.equal(game["driverView"], false);
    assert.equal(game.footFirstPerson, false);
    game.actor.vehicle = false;
    game.toggleCarView();
    assert.equal(game["driverView"], false);
    assert.equal(game.footFirstPerson, true);
    game.actor.vehicle = true;
    assert.equal(game.footFirstPerson, false);
    assert.equal(
      vehicleCameraCanFollow({
        driving: true,
        speed: 4,
        nowMs: 10000,
        lastLookMs: 0,
        orbiting: true,
        uiModal: false,
      }),
      false,
    );
  }));
test("entry releases existing walking mouse lock while preserving the walking view preference", () =>
  withInputFixture((game, counts, documentStub) => {
    documentStub.pointerLockElement = game.canvas;
    game.alignVehicleCamera();
    assert.equal(counts.unlocks, 1);
    assert.equal(documentStub.pointerLockElement, null);
    assert.equal(game.yaw, 0.4);
  }));
test("E prioritises safe vehicle exit over a collectible at the identical position", (t) => {
  const previousLocale = getLocale();
  setLocale("cs");
  t.after(() => setLocale(previousLocale));
  withInputFixture((game) => {
    const actions: string[] = [],
      notices: string[] = [];
    game.network = true;
    game.onAction = (action) => {
      actions.push(action);
    };
    game.onNotice = (notice) => notices.push(notice);
    game.found = new Set();
    Object.defineProperty(game.actor, "speed", {
      configurable: true,
      value: 0,
    });
    game.interact();
    assert.deepEqual(actions, ["vehicle"]);
    actions.length = 0;
    Object.defineProperty(game.actor, "speed", {
      configurable: true,
      value: 5,
    });
    game.interact();
    assert.deepEqual(actions, []);
    assert.match(notices.at(-1)!, /zastav/);
  });
});

test("solo exit never interpolates the first walking eye through the cabin", () =>
  withInputFixture(game=>{
    const exit={x:7,y:2,z:5};
    Object.assign(game,{
      network:false,previousPosition:Vector3.Zero(),visualOffset:new Vector3(0.1,0,0.2),
      sim:{exitPosition:()=>exit},accumulator:0,
    });
    Object.assign(game.actor,{
      speed:0,
      setVehicle:(vehicle:boolean)=>{ game.actor.vehicle=vehicle; },
      setPosition:(p:typeof exit)=>{ Object.assign(game.actor.position,p); },
    });
    game.interact();
    assert.equal(game.footFirstPerson,true);
    assert.deepEqual(game.interpolateLocalPosition(exit).asArray(),[7,2,5]);
  }));

test("accepted mode changes use the displayed cabin heading once, including forced entry and exit", async t => {
  await initPhysics();
  const { game, sim, actor, doors } = createReplayFixture("vehicle");
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new UniversalCamera("local", Vector3.Zero(), scene);
  const root = new TransformNode("car", scene);
  root.rotationQuaternion = Quaternion.RotationYawPitchRoll(1.7, 0.1, 0.4);
  t.after(() => { game["cockpit"]?.dispose(camera); scene.dispose(); engine.dispose(); sim.dispose(); });
  Object.assign(game, { camera, car: root, distance: 8, yaw: -2.5, pitch: 1.1 });
  const driving = actor.capture();
  const foot = {
    ...driving, vehicle: false, vehicleState: undefined,
    yaw: -1.3, position: { ...driving.position, x: driving.position.x + 2.7 },
  };
  const apply = (epoch: number, state: typeof driving, resync: boolean) => {
    const tick = 20 + epoch;
    return game.reconcile(doors.withAuthority({
      tick, inputTickBase: tick, ack: 0, receivedSeq: 0,
      inputEpoch: epoch, time: REPLAY_AT + tick * 1000 / 60, state, resync,
    }), tick * 1000 / 60);
  };
  for (const [epoch, forced] of [[2, true], [6, false]] as const) {
    game.toggleCarView();
    game["glanceYaw"] = 0.48;
    game["glancePitch"] = -0.07;
    game.lastCameraInput = performance.now();
    game["updateCameraFollow"](Vector3.Zero(), 1.63, 1 / 60);
    const before = camera.getForwardRay().direction;
    const heading = Math.atan2(before.x, before.z);
    assert.ok(apply(epoch, driving, true));
    assert.equal(game["driverView"], true);
    assert.equal(game["glanceYaw"], 0.48);
    assert.ok(apply(epoch + 1, foot, forced));
    assert.ok(game.footFirstPerson);
    assert.equal(game["driverView"], false);
    assert.equal(game["glanceYaw"], 0);
    assert.ok(Math.abs(game.yaw - heading) < 1e-6);
    const eyes = game.interpolateLocalPosition(actor.position);
    game["updateCameraFollow"](eyes, 1.63, 1 / 60);
    assert.ok(Vector3.Distance(camera.position, eyes.add(new Vector3(0, 0.83, 0))) < 1e-6);
    assert.equal(camera.rotationQuaternion, null);
    const after = camera.getForwardRay().direction;
    assert.ok(Math.abs(Math.atan2(after.x, after.z) - heading) < 1e-5);
    assert.equal(apply(epoch, driving, true), false, "late old mode");
    game.yaw = 0.5;
    game.pitch = -1.6;
    assert.ok(apply(epoch + 2, foot, true));
    assert.deepEqual([game.yaw, game.pitch], [0.5, -1.6]);
    assert.ok(apply(epoch + 3, driving, forced));
    assert.ok(actor.vehicle && game.vehicleCameraSnap);
    assert.equal(game.yaw, actor.yaw);
    assert.equal(game.pitch, 0.28);
    assert.equal(game["driverView"], false);
  }
});
