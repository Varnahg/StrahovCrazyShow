import assert from "node:assert/strict";
import test from "node:test";
import { CAD_TERRAIN_CUTOUTS, hasCadBuilding } from "../shared/cad-buildings";
import { buildLandmarkPlan } from "../shared/landmark-reality";
import { buildOutdoorWorldPlan } from "../shared/outdoor-world";
import { RACE_LIMIT, type TrackPoint } from "../shared/race/contract";
import { roadHeight } from "../shared/race/road";
import { isTrackId, raceTrack, RACE_TRACKS } from "../shared/race/route-catalog";
import { GATES, HALF_WIDTH, TRACK, TRACK_LENGTH, sampleTrack } from "../shared/race/track";
import { buildRoadDetailPlan } from "../shared/road-details";
import { STREET_COLLISIONS, STREET_FEATURES, streetSurfaceAt } from "../shared/streets";
import { buildingBaseHeight, groundHeight } from "../shared/terrain";
import { VEHICLES } from "../shared/vehicle-models";
import { treeTrunkCollision } from "../shared/vegetation";
import { BOUNDS, BUILDINGS, MAP, TREES } from "../shared/world";

const courses = RACE_TRACKS.slice(1);
const side = (p: TrackPoint, d: number) => ({
  x: p.x - d * Math.cos(p.yaw), z: p.z + d * Math.sin(p.yaw),
});

test("the original circuit keeps its identity and every route has a unique layout", () => {
  assert.equal(raceTrack().track, TRACK);
  assert.equal(raceTrack(0).gates, GATES);
  assert.equal(raceTrack().length, TRACK_LENGTH);
  assert.equal(raceTrack().sampleTrack, sampleTrack);
  assert.deepEqual(RACE_TRACKS.map(c => c.id), [0, 1, 2, 3, 4]);
  assert.equal(new Set(RACE_TRACKS.map(c => c.name)).size, 5);
  assert.equal(new Set(RACE_TRACKS.map(c => c.nameEn)).size, 5);
  assert.ok(Object.isFrozen(RACE_TRACKS));
  for (const id of [-1, 5, NaN, Infinity, 1.5, "1", false, {}, null]) {
    assert.equal(isTrackId(id), false);
    if (typeof id === "number") assert.throws(() => raceTrack(id), RangeError);
  }
  for (const a of courses) {
    assert.equal(raceTrack(a.id), a);
    assert.ok(Object.isFrozen(a));
    for (const b of RACE_TRACKS.slice(0, a.id)) {
      // Independent of the starting line and the direction of travel.
      assert.ok(Math.abs(a.length - b.length) > 100);
      assert.ok(b.track.some(p => a.track.every(q => Math.hypot(p.x - q.x, p.z - q.z) > 40)));
    }
  }
});

type Leg = [way: number, first: number, last: number];
const east: Leg[] = [
  [754129155, 4, 0], [41833870, 2, 0], [1258394352, 3, 0], [1417010195, 1, 0],
];
const court: Leg[] = [[754129156, 0, 1], [754129158, 0, 1]];
// Ordered source topology, checked independently of the trimmed race corners.
const roads: Leg[][] = [
  [[8111288, 18, 0], [8111218, 20, 13], [8111286, 22, 0], [754129157, 1, 3], ...east],
  [[8111218, 13, 20], [8111288, 0, 12], [25920428, 0, 7], ...court, [754129157, 0, 1], [8111286, 0, 22]],
  [[8111288, 12, 18], ...east.slice().reverse().map(([id, a, b]): Leg => [id, b, a]),
    [754129157, 3, 0], [754129158, 1, 0], [754129156, 1, 0], [25920428, 7, 0]],
  [[754129157, 0, 5], ...court],
];

function distanceToLine(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - ax - t * dx, z - az - t * dz);
}

for (const { id, name, track, length, gates, sampleTrack: at } of courses) {
  test(name + " · a closed sequence of real road nodes, on the existing paved surface", () => {
    const legs = roads[id - 1].map(([way, first, last]) => {
      const road = STREET_FEATURES.find(f => f.id === String(way));
      assert.ok(road?.kind === "road");
      assert.ok(road.nodeIds[first] && road.nodeIds[last]);
      return { road, first, last };
    });
    const segments = [];
    for (const [i, { road, first, last }] of legs.entries()) {
      const prev = legs.at(i - 1)!;
      assert.equal(road.nodeIds[first], prev.road.nodeIds[prev.last]);
      const step = Math.sign(last - first);
      for (let j = first; j !== last; j += step) {
        const [ax, az] = road.points[j], [bx, bz] = road.points[j + step];
        segments.push({ ax, az, bx, bz });
        assert.ok(track.some(p => Math.hypot(p.x - ax, p.z - az) < 8), road.id + "[" + j + "]");
      }
    }
    for (const p of track) {
      assert.equal(p.y, roadHeight(p.x, p.z));
      assert.ok(segments.some(s => distanceToLine(p.x, p.z, s.ax, s.az, s.bx, s.bz) < 5));
    }
    for (let i = 0; i < length * 10; i++) {
      const p = at(i / 10);
      const material = streetSurfaceAt(p.x, p.z);
      assert.ok(material === "asphalt" || material === "paving", "surface at " + p.s);
    }
  });

  test(name + " · both rails remain continuous and all gates can be crossed in order", () => {
    assert.deepEqual(at(-length), track[0]);
    assert.equal(gates[0], track[0]);
    let turns = 0;
    for (const [i, p] of track.entries()) {
      const q = track[(i + 1) % track.length];
      assert.ok(Math.abs(q.y - p.y) < .09 * Math.hypot(q.x - p.x, q.z - p.z));
      const delta = Math.atan2(Math.sin(q.yaw - p.yaw), Math.cos(q.yaw - p.yaw));
      turns += delta;
      assert.ok(Math.abs(delta) < .31);
      for (const d of [-HALF_WIDTH, HALF_WIDTH]) {
        const a = side(p, d), b = side(q, d);
        assert.ok(a.x > BOUNDS.minX && a.x < BOUNDS.maxX && a.z > BOUNDS.minZ && a.z < BOUNDS.maxZ);
        assert.ok((b.x - a.x) * (q.x - p.x) + (b.z - a.z) * (q.z - p.z) > 0);
      }
      for (let j = i + 15; j < Math.min(track.length, track.length + i - 14); j++) {
        const r = track[j];
        assert.ok((p.x - r.x) ** 2 + (p.z - r.z) ** 2 > (2 * HALF_WIDTH + 4) ** 2);
      }
    }
    assert.ok(Math.abs(Math.abs(turns) - 2 * Math.PI) < 1e-8);
    for (const [i, gate] of gates.entries()) {
      const gap = (gates[i + 1]?.s ?? length) - gate.s;
      assert.ok(gap >= 22 && gap <= 74);
      const along = (p: TrackPoint) => (p.x - gate.x) * Math.sin(gate.yaw) + (p.z - gate.z) * Math.cos(gate.yaw);
      assert.ok(along(at(gate.s - 2)) < -1.9 && along(at(gate.s + 2)) > 1.9);
    }
  });

  test(name + " · all four wheels of every starter are on the pavement", () => {
    for (let i = -32; i <= 10; i++) assert.ok(Math.abs(at(i).yaw - track[0].yaw) < 1e-8);
    for (let slot = 0; slot < RACE_LIMIT; slot++) {
      const row = at(-5 - 8 * Math.floor(slot / 2));
      const center = side(row, slot % 2 ? 2.25 : -2.25);
      for (const wheel of VEHICLES.octavia.wheels) {
        const c = Math.cos(row.yaw), s = Math.sin(row.yaw);
        assert.equal(streetSurfaceAt(center.x + c * wheel.x + s * wheel.z,
          center.z - s * wheel.x + c * wheel.z), "asphalt");
      }
    }
  });
}

test("the full barrier strip clears OSM and CAD walls, trees, gates, lights and signs", () => {
  const world = buildOutdoorWorldPlan();
  const bollard = "node/4002100657";
  assert.equal(world.artifacts.find(a => a.id === bollard)?.tags.bollard, "foldable");
  const solids = [
    ...STREET_COLLISIONS,
    ...world.colliders,
    ...buildLandmarkPlan({
      buildings: BUILDINGS.filter(b => !hasCadBuilding(b.id)),
      baseElevation: b => buildingBaseHeight(b.points),
    }).boxes,
    ...buildRoadDetailPlan().signs.map(p => ({
      ...p, y: groundHeight(p.x, p.z) + 1.375, h: 2.75, w: .14, d: .14,
    })),
  ];
  const walls = [...MAP.buildings, ...CAD_TERRAIN_CUTOUTS.flatMap(({ id, loops }) =>
    loops.map(points => ({ id, points })))];
  // The concrete skirt reaches 22 cm outside the racing line and the gate
  // supports reach 25 cm. Include the half-chord error between samples.
  const width = HALF_WIDTH + .25;
  for (const { id, name, track, length, sampleTrack } of courses) {
    const points = track.flatMap(p => [p, sampleTrack(p.s + length / track.length / 2)]);
    const halfStep = length / points.length / 2;
    const radius = Math.hypot(width, halfStep);
    for (const { id: wall, points: ring } of walls) {
      for (let i = 0; i < ring.length; i++) {
        const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
        const left = Math.min(ax, bx) - 5, right = Math.max(ax, bx) + 5;
        const top = Math.min(az, bz) - 5, bottom = Math.max(az, bz) + 5;
        for (const p of points) {
          if (p.x < left || p.x > right || p.z < top || p.z > bottom) continue;
          assert.ok(distanceToLine(p.x, p.z, ax, az, bx, bz) >= 4.5, name + " wall " + wall);
        }
      }
    }
    let folded = false;
    for (const box of solids) {
      const { x, y, z, w, h, d, yaw = 0 } = box;
      const c = Math.cos(yaw), s = Math.sin(yaw), range = radius + Math.hypot(w, d) / 2;
      for (const p of points) {
        const dx = p.x - x, dz = p.z - z;
        if (Math.abs(dx) > range || Math.abs(dz) > range) continue;
        if (y - h / 2 > p.y + 2 || y + h / 2 < p.y - .4) continue;
        const u = Math.max(0, Math.abs(c * dx - s * dz) - w / 2);
        const v = Math.max(0, Math.abs(s * dx + c * dz) - d / 2);
        if (Math.hypot(u, v) >= radius) continue;
        assert.ok("artifactId" in box && box.artifactId === bollard, name + " obstacle " + x + "/" + z);
        folded = true;
      }
    }
    assert.equal(folded, id === 2 || id === 3);
    for (const tree of TREES) {
      const { x, z, radius: trunk } = treeTrunkCollision(tree);
      const clearance = Math.hypot(width + trunk, halfStep);
      for (const p of points) {
        if (Math.abs(p.x - x) > clearance || Math.abs(p.z - z) > clearance) continue;
        assert.ok(Math.hypot(p.x - x, p.z - z) >= clearance, name + " tree " + tree.osmId);
      }
    }
  }
});
