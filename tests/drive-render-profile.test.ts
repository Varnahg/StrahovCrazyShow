import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { DriveRenderProfile } from "../client/drive-render-profile";

test("profile attributes slow GL to the scene phase and restores the context", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  let now = 0;
  const gl = { drawElements() { now += 230; return 1; } };
  const original = gl.drawElements;
  const profile = new DriveRenderProfile(scene, gl, () => now);
  try {
    const sample = profile.run(() => { now += 7; }, () => { now += 2; }, () => {
      assert.equal(gl.drawElements(), 1);
    });
    assert.deepEqual([sample.lightsMs, sample.stableLightsMs, sample.sceneMs], [7, 2, 230]);
    assert.deepEqual(sample.slowGl, [{ call: "drawElements", phase: "scene", ms: 230 }]);
    assert.equal(sample.glHooks, 1);
  } finally {
    scene.dispose();
    engine.dispose();
  }
  assert.equal(gl.drawElements, original);
});

test("shader link samples identify the requested variant and count omitted calls", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  let now = 0;
  const gl = { linkProgram() { now++; } };
  const host = engine as unknown as { createEffect(): unknown };
  let call = 0;
  host.createEffect = () => {
    const index = call++;
    gl.linkProgram();
    if (index === 13) gl.linkProgram();
    now += index;
    return { key: "vertex+fragment@\n#define POINTLIGHT1", defines: "#define DIRLIGHT1" };
  };
  const profile = new DriveRenderProfile(scene, gl, () => now, true, true);
  try {
    const sample = profile.run(() => {}, () => {}, () => {
      scene.onBeforeDrawPhaseObservable.notifyObservers(scene);
      for (let index = 0; index < 14; index++) host.createEffect();
      scene.onAfterDrawPhaseObservable.notifyObservers(scene);
    });
    assert.equal(sample.linkedPrograms, 15);
    assert.equal(sample.linkedEffects?.length, 12);
    assert.equal(sample.linkedEffectCallsOmitted, 2);
    assert.deepEqual(sample.linkedEffects?.[0].requestedLightDefines, ["#define POINTLIGHT1"]);
    assert.equal(sample.linkedEffects?.[0].linksDuringCall, 2);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
