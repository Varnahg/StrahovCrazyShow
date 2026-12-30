import assert from "node:assert/strict";
import test from "node:test";
import { COURSE_CORNERS } from "../shared/race/route-data";
import { buildTrack, GATES, sampleTrack, TRACK, TRACK_LENGTH } from "../shared/race/track";

test("the legacy exports still describe the original circuit", () => {
  const course = buildTrack(COURSE_CORNERS);
  assert.deepEqual(course.track, TRACK);
  assert.deepEqual(course.gates, GATES);
  assert.equal(course.length, TRACK_LENGTH);
  assert.equal(course.gates.length, 43);
  assert.equal(course.track.length, 1260);
  assert.ok(Math.abs(course.length - 2519.433765) < 1e-6);
});

test("separately built tracks keep independent gates, start lines and unbound samplers", () => {
  const input = COURSE_CORNERS.map(p => ({ ...p, x: p.x + 1 }));
  const shifted = buildTrack(input);
  const { sampleTrack: other } = shifted;
  assert.ok(Object.isFrozen(shifted) && Object.isFrozen(shifted.track) && Object.isFrozen(shifted.gates));
  assert.equal(shifted.gates[0], shifted.track[0]);
  assert.notEqual(shifted.gates[0], GATES[0]);
  input[0].x += 10;
  for (const s of [-29, 0, 29, TRACK_LENGTH - 1, TRACK_LENGTH, TRACK_LENGTH + 1]) {
    const p = sampleTrack(s);
    const q = other(s);
    assert.ok(Math.abs(q.x - p.x - 1) < 1e-8 && Math.abs(q.z - p.z) < 1e-8);
    assert.deepEqual(sampleTrack(s), p);
  }
  assert.deepEqual(other(-shifted.length), other(0));
  assert.throws(() => other(Infinity), RangeError);
});

test("bad corner data fails before a course can be selected", () => {
  assert.throws(() => buildTrack([]), RangeError);
  for (const trim of [0, -1, NaN, Infinity, 1000]) {
    const corners = COURSE_CORNERS.slice();
    corners[1] = { ...corners[1], trim };
    assert.throws(() => buildTrack(corners), /trim/);
  }
});
