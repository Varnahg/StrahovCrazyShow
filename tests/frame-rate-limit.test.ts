import { test } from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { limitGameplay } from "../client/frame-rate-limit";
import { AdaptiveQualityController } from "../client/adaptive-quality";

test("the Babylon gate caps fast RAF and leaves slower displays alone", () => {
  for (const hz of [60, 75, 100, 120, 144, 240]) {
    const engine = new NullEngine();
    try {
      limitGameplay(engine);
      const gate = engine as unknown as { _isOverFrameTime(t: number): boolean };
      let draws = 0;
      for (let i=1; i<=hz*10; i++) if (!gate._isOverFrameTime(i*1000/hz)) draws++;
      assert(Math.abs(draws - 10*Math.min(hz,100)) <= 1, String(hz)+" Hz yielded "+draws);
      engine.maxFPS = 60;
      limitGameplay(engine);
      assert.equal(engine.maxFPS, 60);
    } finally { engine.dispose(); }
  }
});

test("deliberately skipping refreshes does not trigger a false downgrade", () => {
  for (const hz of [120,144]) {
    const engine = new NullEngine();
    try {
      limitGameplay(engine);
      const gate = engine as unknown as { _isOverFrameTime(t: number): boolean };
      const controller = new AdaptiveQualityController({
        mode: "auto", initialQuality: "high", targetFps: hz===120?120:144,
        maxRenderFps: engine.maxFPS, presentationHz: hz,
      });
      let prev = 0;
      for (let i=1;i<=hz*30;i++) {
        const nowMs=i*1000/hz;
        if (gate._isOverFrameTime(nowMs)) continue;
        controller.update({ nowMs, frameMs: nowMs-prev, visible: true });
        prev=nowMs;
      }
      assert.equal(controller.state.quality,"high");
      assert.equal(controller.state.hardwareScaling,1);
      assert.equal(controller.state.statistics?.slowFrameFraction,0);
      for (let i=0;i<400;i++)controller.update({nowMs:prev+=25,frameMs:25,visible:true});
      assert(controller.state.quality!=="high" || controller.state.hardwareScaling>1);
    } finally { engine.dispose(); }
  }
});
