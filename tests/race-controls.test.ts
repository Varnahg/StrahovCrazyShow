import assert from "node:assert/strict";
import { test } from "node:test";
import { RaceControls } from "../client/race/controls";

test("either Shift holds boost across packets until both are up or focus is lost", () => {
  const controls = new RaceControls();
  const read = () => controls.read(1 / 60)?.boost;
  controls.hold("ShiftLeft", true);
  assert.equal(read(), true);
  for (let frame = 0; frame < 60; frame++) {
    if (frame === 10) controls.hold("ShiftRight", true);
    if (frame === 20) controls.hold("ShiftLeft", false);
    assert.equal(read(), frame % 2 === 0 ? undefined : true);
  }
  controls.hold("ShiftRight", false);
  assert.equal(read(), undefined);
  assert.equal(read(), false);
  controls.hold("ShiftRight", true);
  controls.hold("ShiftLeft", true);
  controls.clear();
  assert.equal(controls.read(0)?.boost, false);
  assert.equal(controls.keys.size, 0);
});
