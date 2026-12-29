import assert from "node:assert/strict";
import test from "node:test";
import { RACE_LIMIT, type TrackPoint } from "../shared/race/contract";
import { GATES, HALF_WIDTH, TRACK, TRACK_LENGTH, sampleTrack } from "../shared/race/track";
import { BOUNDS, BUILDINGS, MAP, TREES } from "../shared/world";
import { VEHICLES } from "../shared/vehicle-models";
import { buildingBaseHeight, groundHeight, isRealityGroundSurface, PARKING_SLOTS } from "../shared/terrain";
import { STREET_COLLISIONS, STREET_FEATURES, STREET_SURFACE_Y, streetSurfaceAt } from "../shared/streets";
import { treeTrunkCollision } from "../shared/vegetation";
import { CAD_TERRAIN_CUTOUTS, hasCadBuilding } from "../shared/cad-buildings";
import { buildLandmarkPlan } from "../shared/landmark-reality";
import { buildOutdoorWorldPlan } from "../shared/outdoor-world";
import { buildRoadDetailPlan } from "../shared/road-details";
import { initPhysics, Simulation } from "../shared/simulation";

const step = TRACK_LENGTH / TRACK.length;
const near = (a: number, b: number, tolerance = 1e-8) =>
  assert(Math.abs(a - b) <= tolerance, `${a} vs ${b}`);
const turn = (p: TrackPoint, q: TrackPoint) =>
  Math.atan2(Math.sin(q.yaw - p.yaw), Math.cos(q.yaw - p.yaw));
const edge = (p: TrackPoint, d: number) => ({
  x: p.x - Math.cos(p.yaw) * d, z: p.z + Math.sin(p.yaw) * d,
});

test("one clockwise loop, equal arc spacing, finite tangent and measured road height", () => {
  assert.equal(2 * HALF_WIDTH, 8);
  assert(TRACK_LENGTH > 2500 && TRACK_LENGTH < 2530);
  assert(step > 1.99 && step <= 2);
  assert.equal(TRACK[0].s, 0);
  assert(Object.isFrozen(TRACK) && Object.isFrozen(GATES));
  let length = 0, angle = 0, paved = 0;
  for (const [i,p] of TRACK.entries()) {
    const q = TRACK[(i + 1) % TRACK.length];
    assert(Object.isFrozen(p));
    assert(Object.values(p).every(Number.isFinite));
    near(p.s, i * step);
    const surface = streetSurfaceAt(p.x, p.z);
    if (surface) paved++;
    const offset = surface ? STREET_SURFACE_Y : isRealityGroundSurface(p.x, p.z) ? .011 : 0;
    near(p.y, groundHeight(p.x, p.z) + offset);
    const chord = Math.hypot(q.x - p.x, q.z - p.z);
    assert(chord > step * .999 && chord <= step + 1e-9);
    length += chord;
    angle += turn(p, q);
    assert(Math.abs(turn(p, q)) < .12);
    assert(Math.abs(q.y - p.y) < .09 * chord);
    for (const d of [-HALF_WIDTH, HALF_WIDTH]) {
      const a = edge(p, d), b = edge(q, d);
      assert(a.x > BOUNDS.minX && a.x < BOUNDS.maxX && a.z > BOUNDS.minZ && a.z < BOUNDS.maxZ);
      // A folded ribbon has an inner edge running backwards.
      assert((b.x - a.x) * (q.x - p.x) + (b.z - a.z) * (q.z - p.z) > 0);
    }
  }
  near(angle, -2 * Math.PI);
  near(length, TRACK_LENGTH, .25);
  assert(paved >= TRACK.length * .9 && paved < TRACK.length);
});

test("metres wrap across both sides of the seam and interpolate the short heading arc", () => {
  for (const [i,p] of TRACK.entries()) {
    const q = TRACK[(i + 1) % TRACK.length];
    for (const loops of [-3, 0, 10]) {
      const m = sampleTrack(p.s + step / 2 + loops * TRACK_LENGTH);
      near(m.s, p.s + step / 2);
      near(m.x, (p.x + q.x) / 2);
      near(m.y, (p.y + q.y) / 2);
      near(m.z, (p.z + q.z) / 2);
      near(turn(p, m), turn(p, q) / 2);
      assert(m.yaw >= -Math.PI && m.yaw <= Math.PI);
    }
  }
  for (const s of [0, TRACK_LENGTH, -TRACK_LENGTH]) assert.deepEqual(sampleTrack(s), TRACK[0]);
  for (const s of [NaN, Infinity, -Infinity]) assert.throws(() => sampleTrack(s), RangeError);
});

test("straight approach fits eight equal Octavias in four pairs", () => {
  const car = VEHICLES.octavia, start = TRACK[0];
  const fx = Math.sin(start.yaw), fz = Math.cos(start.yaw);
  assert(fx > .99);
  const grid = [];
  for (let s = -55; s <= 100; s++) {
    const p = sampleTrack(s);
    near(p.x - start.x, s * fx);
    near(p.z - start.z, s * fz);
    near(turn(p, start), 0);
  }
  for (let slot = 0; slot < RACE_LIMIT; slot++) {
    const s = -5 - 8 * Math.floor(slot / 2), side = slot % 2 ? 2.25 : -2.25;
    const p = edge(sampleTrack(s), side);
    const dx = p.x - start.x, dz = p.z - start.z;
    near(dx * fx + dz * fz, s);
    near(-dx * fz + dz * fx, side);
    assert(Math.abs(side) + car.width / 2 < HALF_WIDTH && s + car.length / 2 < 0);
    for (const q of grid)
      assert(Math.abs(s - q.s) > car.length || Math.abs(side - q.side) > car.width);
    grid.push({ s, side });
  }
  assert.equal(grid.length, 8);
});

test("gates cover both loops and both temporary connectors, with no diagonal bypass", () => {
  assert.equal(GATES[0], TRACK[0]);
  for (const [i,p] of GATES.entries()) {
    assert.equal(TRACK[Math.round(p.s / step)], p);
    const gap = (GATES[i + 1]?.s ?? TRACK_LENGTH) - p.s;
    assert(gap >= 22 && gap <= 74);
    const before = sampleTrack(p.s - 2), after = sampleTrack(p.s + 2);
    const signed = (q: TrackPoint) => (q.x - p.x) * Math.sin(p.yaw) + (q.z - p.z) * Math.cos(p.yaw);
    assert(signed(before) < -1.9 && signed(after) > 1.9);
  }
  for (const [x, z] of [[325, 108], [-50, 95], [-125, 50], [-465, -175], [-445, -227]]) {
    assert(GATES.some(p => Math.hypot(p.x - x, p.z - z) < 15), `missing gate at ${x}/${z}`);
  }
  // Distinct stretches at least 15 samples apart must have room for both
  // half widths and two complete sample chords, including across the seam.
  const clearance = (2 * HALF_WIDTH + 2 * step) ** 2;
  for (let i = 0; i < TRACK.length; i++) {
    const a = TRACK[i];
    for (let j = i + 15; j < Math.min(TRACK.length, TRACK.length + i - 14); j++) {
      const b = TRACK[j];
      assert((a.x - b.x) ** 2 + (a.z - b.z) ** 2 > clearance);
    }
  }
});

test("the full road width clears mapped walls; Zátopkova uses the covered entrance", () => {
  const underpass = STREET_FEATURES.find(f => f.id === "1194949915")!;
  assert.equal(underpass.tags.covered,"yes");
  assert.equal(underpass.tags.maxheight,"3");
  const overhead = new Set<string>();
  const walls = [...MAP.buildings,
    ...CAD_TERRAIN_CUTOUTS.flatMap(({id,loops}) => loops.map(points => ({id,points})))];
  for (const wall of walls) {
    for (let i = 0; i < wall.points.length; i++) {
      const [x,z] = wall.points[i], [u,v] = wall.points[(i + 1) % wall.points.length];
      const dx = u - x, dz = v - z;
      const lo = Math.min(x, u) - 7, hi = Math.max(x, u) + 7;
      const top = Math.min(z, v) - 7, bottom = Math.max(z, v) + 7;
      for (const p of TRACK) {
        if (p.x < lo || p.x > hi || p.z < top || p.z > bottom) continue;
        const t = Math.max(0, Math.min(1, ((p.x - x) * dx + (p.z - z) * dz) / (dx * dx + dz * dz || 1)));
        // Covers half the wall thickness plus the chord between adjacent samples.
        if (Math.hypot(p.x - x - dx * t, p.z - z - dz * t) >= HALF_WIDTH + .5) continue;
        overhead.add(wall.id);
      }
    }
  }
  assert.deepEqual([...overhead], ["49379059"]);
  const gate = MAP.buildings.find(b => b.id === "49379059")!;
  assert.equal((gate as typeof gate & { tags: Record<string,string> }).tags["building:min_level"], "1");
  const passage = TRACK.filter(p => p.z >= 172 && p.z <= 178 && p.x < -420);
  assert(passage.length >= 3 && passage.every(p => Math.abs(p.x + 450) < 1));
});

test("the entire corridor clears trees, lights, the grandstand, sign posts and closed gates", () => {
  // For a point whose nearest projection lies between two samples, at least
  // one endpoint is within half the chord along the segment. A clearance
  // check against this enlarged radius therefore also covers the entire chord.
  const radius = Math.hypot(HALF_WIDTH, step / 2);
  const solids = [
    ...STREET_COLLISIONS,
    ...buildOutdoorWorldPlan().colliders,
    ...buildLandmarkPlan({
      buildings: BUILDINGS.filter(b => !hasCadBuilding(b.id)),
      baseElevation: b => buildingBaseHeight(b.points),
    }).boxes,
    ...buildRoadDetailPlan().signs.map(p => ({
      ...p, y: groundHeight(p.x, p.z) + 1.375, h: 2.75,
      // Include the rear offset of the 55 mm pole behind the sign plate.
      w: .14, d: .14,
    })),
  ];
  for (const solid of solids) {
    const { x, z, y, w, h, d, yaw = 0 } = solid;
    const c = Math.cos(yaw), s = Math.sin(yaw), range = radius + Math.hypot(w, d) / 2;
    for (const p of TRACK) {
      const dx = p.x - x, dz = p.z - z;
      if (Math.abs(dx) > range || Math.abs(dz) > range) continue;
      if (y - h / 2 > p.y + 2 || y + h / 2 < p.y - .4) continue;
      const du = Math.max(0, Math.abs(c * dx - s * dz) - w / 2);
      const dv = Math.max(0, Math.abs(s * dx + c * dz) - d / 2);
      assert(Math.hypot(du, dv) >= radius, `obstacle ${x}/${z} at ${p.s} m`);
    }
  }
  for (const tree of TREES) {
    const { x, z, radius: trunk } = treeTrunkCollision(tree);
    const clearance = Math.hypot(HALF_WIDTH + trunk, step / 2);
    for (const p of TRACK) {
      if (Math.abs(p.x - x) > clearance || Math.abs(p.z - z) > clearance) continue;
      assert(Math.hypot(p.x - x, p.z - z) >= clearance, `tree ${tree.osmId} at ${p.s} m`);
    }
  }
});

test("the central court entry and a 2 m ring fit a pedestrian in the baseline world", async t => {
  await initPhysics();
  const sim = new Simulation();
  t.after(() => sim.dispose());
  const actor = sim.add("race-entry-check");
  assert(PARKING_SLOTS.every(p => Math.hypot(p.x - 134,p.z - 8) > 20));
  for (let i = 0; i <= 16; i++) {
    const radius = i === 16 ? 0 : 2;
    const x = 134 + radius * Math.cos(i * Math.PI / 8), z = 8 + radius * Math.sin(i * Math.PI / 8);
    assert.equal(streetSurfaceAt(x,z), "asphalt");
    const pose = sim.safeWalkingPosition(actor,{x,z,y:groundHeight(x,z) + .84});
    assert(pose, "unobstructed entrance at "+i);
    near(pose.y, groundHeight(x,z) + .84, .01);
  }
});
