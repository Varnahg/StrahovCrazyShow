import assert from "node:assert/strict";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { compactGroundIndices } from "../client/ground-budget-geometry";
import { buildStreets } from "../client/streets-renderer";
import { buildTerrain } from "../client/terrain-renderer";
import { GROUND_RECTS, TERRAIN_COVERAGE } from "../shared/world";

test("adjoining edits share one height and normal tolerance across every round", () => {
  const input = [0,2,3, 0,3,1, 0,1,4, 0,4,5, 0,5,2, 1,3,4];
  const normals = Array.from({length:6}, () => [0,1,0]).flat();
  const positions = (a: number, b: number) => [100,a,100, 101,b,100, 99,0,99, 102,0,99, 102,0,101, 99,0,101];
  for (const surface of ["terrain","pavement"] as const) {
    const flat = compactGroundIndices(positions(0,0), normals, input, surface);
    assert.equal(flat.length, 6);
    assert.deepEqual(new Set(flat), new Set([2,3,4,5]));
    const ridge = surface === "terrain" ? positions(.034,.026) : positions(.009,.006);
    for (const [heights, directions] of [
      [ridge, normals],
      [positions(-.0000025,-.0000015), normals],
      [positions(0,0), [.03,1,0, .023,1,0, ...normals.slice(6)]],
    ]) {
      const result = compactGroundIndices(heights, directions, input, surface);
      // Each change separately would fit. Combining them would flatten
      // the entire strip and exceed the allowed error at vertex zero.
      assert.equal(result.length, 12);
      assert(!result.includes(0) && result.includes(1));
    }
  }
});

test("clipped corners only merge if all coordinates and normals match", () => {
  const input = [0,1,2, 0,2,3, 5,3,4, 5,4,1];
  const positions = [100,0,100, 99,0,99, 101,0,99, 101,0,101, 99,0,101, 100,-0,100];
  const normals = Array.from({length:6}, () => [0,1,0]).flat();
  const run = () => compactGroundIndices(positions, normals, input, "pavement");
  assert.equal(run().length,6);
  normals[15] = .00001;
  assert.equal(run(),input);
  normals[15] = 0;
  positions[16] = .00001;
  assert.equal(run(),input);
});

test("ground compaction keeps open boundaries and refuses lifted floors or excessive deviation", () => {
  const positions = [100, 0.02, 100, 99, 0, 99, 101, 0, 99, 101, 0, 101, 99, 0, 101];
  const normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
  const ring = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1];
  const candidate = compactGroundIndices(positions, normals, ring, "terrain");
  assert.equal(candidate.length, 6);
  assert.deepEqual([...new Set(candidate)].sort(), [1, 2, 3, 4]);
  assert.equal(compactGroundIndices(positions, normals, ring, "pavement"), ring);
  positions[1] = -0.001;
  assert.equal(compactGroundIndices(positions, normals, ring, "terrain"), ring);
  positions[1] = 0.005;
  const open = ring.slice(0, -3);
  assert.equal(compactGroundIndices(positions, normals, open, "terrain"), open);
  const acrossChunk = positions.map((coordinate, i) => i % 3 === 0 ? coordinate - 4 : coordinate);
  assert.equal(compactGroundIndices(acrossChunk, normals, ring, "terrain"), ring);
  normals[0] = 0.03;
  assert.equal(compactGroundIndices(positions, normals, ring, "terrain"), ring);
});

type SurfaceData = { indices: ArrayLike<number>; positions: Float32Array };
const triangle = (data: SurfaceData, start: number) =>
  [data.indices[start], data.indices[start + 1], data.indices[start + 2]];
const key = (positions: Float32Array, index: number) =>
  positions.subarray(index * 3, index * 3 + 3).join("/");

function boundary(data: SurfaceData) {
  const directed = new Map<string, number>();
  for (let i = 0; i < data.indices.length; i += 3) {
    const corners = triangle(data, i).map(index => key(data.positions, index));
    for (let c = 0; c < 3; c++) {
      const a = corners[c], b = corners[(c + 1) % 3];
      if (a === b) continue;
      const edge = a < b ? a + ":" + b : b + ":" + a;
      const remaining = (directed.get(edge) ?? 0) + (a < b ? 1 : -1);
      if (remaining === 0) directed.delete(edge);
      else directed.set(edge, remaining);
    }
  }
  return directed;
}

function measureHeights(reference: SurfaceData, candidate: SurfaceData) {
  const cells = new Map<string, number[]>();
  const cellSize = 8;
  const names = new Set<string>();
  const x = (v: number) => reference.positions[v * 3],
    y = (v: number) => reference.positions[v * 3 + 1],
    z = (v: number) => reference.positions[v * 3 + 2];
  for (let i = 0; i < reference.indices.length; i += 3) {
    const points = triangle(reference, i);
    names.add(points.join(","));
    const xs = points.map(x), zs = points.map(z);
    for (let c = Math.floor(Math.min(...xs) / cellSize); c <= Math.floor(Math.max(...xs) / cellSize); c++)
      for (let r = Math.floor(Math.min(...zs) / cellSize); r <= Math.floor(Math.max(...zs) / cellSize); r++) {
        const key = c + "/" + r;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key)!.push(i);
      }
  }

  let samples = 0, rise = 0, drop = 0;
  for (let i = 0; i < candidate.indices.length; i += 3) {
    const corners = triangle(candidate, i);
    if (names.has(corners.join(","))) continue;
    for (const [ua, ub, uc] of [
      [1 / 3, 1 / 3, 1 / 3], [0.49, 0.49, 0.02], [0.49, 0.02, 0.49], [0.02, 0.49, 0.49],
    ]) {
      const [a, b, c] = corners;
      const px = ua * x(a) + ub * x(b) + uc * x(c);
      const pz = ua * z(a) + ub * z(b) + uc * z(c);
      const py = ua * y(a) + ub * y(b) + uc * y(c);
      let before: number | undefined;
      for (const offset of cells.get(Math.floor(px / cellSize) + "/" + Math.floor(pz / cellSize)) ?? []) {
        const [i, j, k] = triangle(reference, offset);
        const ux = x(j) - x(i), uz = z(j) - z(i), vx = x(k) - x(i), vz = z(k) - z(i);
        const determinant = ux * vz - uz * vx;
        if (determinant <= 1e-10) continue;
        const srcU = ((px - x(i)) * vz - (pz - z(i)) * vx) / determinant;
        const srcV = (ux * (pz - z(i)) - uz * (px - x(i))) / determinant;
        if (Math.min(srcU, srcV, 1 - srcU - srcV) < -1e-6) continue;
        before = y(i) + srcU * (y(j) - y(i)) + srcV * (y(k) - y(i));
        break;
      }
      assert.notEqual(before, undefined, "candidate covers the original ground");
      samples++;
      rise = Math.max(rise, py - before!);
      drop = Math.max(drop, before! - py);
    }
  }
  return { samples, rise, drop };
}

test("runtime terrain and mapped roads retain physical inputs and rendered borders in compact mode", (t) => {
  const engine = new NullEngine(), scenes: Scene[] = [];
  function make(compactGround?: boolean) {
    const scene = new Scene(engine);
    scenes.push(scene);
    scene.useRightHandedSystem = true;
    const terrain = buildTerrain({ scene, rects: GROUND_RECTS, bounds: TERRAIN_COVERAGE, compactGround });
    const { meshes } = buildStreets({ scene, lights: [], compactGround });
    return {
      terrain, geometry: new Map<string, Mesh>([
        [terrain.mesh.name, terrain.mesh],
        ...meshes.filter(mesh => mesh.name.startsWith("mapped-surfaces:")).map(mesh => [mesh.name, mesh] as const),
      ]),
    };
  }
  try {
    const original = make(), budget = make(true);
    assert.deepEqual(budget.terrain.tiles, original.terrain.tiles);
    assert.deepEqual([...budget.geometry.keys()], [...original.geometry.keys()]);
    for (const [name, before] of original.geometry) {
      const after = budget.geometry.get(name)!;
      assert(after.getTotalIndices() < before.getTotalIndices(), name);
      assert.deepEqual(after.material!.metadata, before.material!.metadata, name);
      assert.equal(after.subMeshes.length, before.subMeshes.length, name);
      for (const [i, submesh] of after.subMeshes.entries()) {
        const source = before.subMeshes[i];
        const originalBounds = source.getBoundingInfo().boundingBox;
        const compactBounds = submesh.getBoundingInfo().boundingBox;
        assert(submesh.indexCount <= source.indexCount, name);
        for (const axis of ["x", "y", "z"] as const) {
          assert(compactBounds.minimum[axis] >= originalBounds.minimum[axis] - 1e-6, name);
          assert(compactBounds.maximum[axis] <= originalBounds.maximum[axis] + 1e-6, name);
        }
      }
      for (const kind of ["position", "normal", "uv"])
        assert.deepEqual(after.getVerticesData(kind), before.getVerticesData(kind), name + " " + kind);
      const vertices = Float32Array.from(before.getVerticesData("position")!);
      const reference = { positions: vertices, indices: before.getIndices()! };
      const candidate = { positions: vertices, indices: after.getIndices()! };
      assert.deepEqual(boundary(candidate), boundary(reference), name);
      const { samples, rise, drop } = measureHeights(reference, candidate);
      assert(samples > 0, name);
      assert(rise <= 0.0000021, name + " does not bury aligned marks");
      assert(drop <= (name === budget.terrain.mesh.name ? 0.0300001 : 0.0080001), name);
      t.diagnostic(`${name}: ${samples} height samples, maximum rise ${rise} m, maximum drop ${drop} m`);
    }
  } finally {
    for (const scene of scenes) scene.dispose();
    engine.dispose();
  }
});
