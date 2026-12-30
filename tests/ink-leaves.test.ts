import test from "node:test";
import assert from "node:assert/strict";
import { budgetTreeGeometry } from "../client/tree-budget-geometry";
import {
  createTreeSeasonGeometryPlan,
  treeSeasonIndexCount,
} from "../client/tree-season-geometry";

type Part = Parameters<typeof budgetTreeGeometry>[0][number];
const { source, windows, bankKey, protectedCells } = await import(
  new URL("../scripts/ink-leaves.mjs", import.meta.url).href
);
const samples = ["049", "054", "040", "046"].map((id) => source(id) as Part);
const approved = new Set<string>(
  windows().map((rect: number[]) => rect.join(",")),
);

function reference(part: Part) {
  // The exact same bank without the R6 authorisation uses the original UVs.
  return budgetTreeGeometry([{ ...part, clusterKey: undefined }]);
}

test("R6 changes only the UVs of oversize groups at near and middle detail", () => {
  assert.equal(approved.size, 16);
  const keep = protectedCells();
  assert.deepEqual(keep, [297, 626, 689, 723, 729, 868, 890]);
  const seen = new Set<string>();
  for (const part of samples) {
    const savedUV = part.uvs.slice();
    const a = reference(part),
      b = budgetTreeGeometry([part]);
    assert.deepEqual(part.uvs, savedUV);
    for (const [k, after] of b.entries()) {
      const before = a[k];
      assert.equal(after.clusterKey, bankKey);
      assert.equal(after.name, before.name);
      assert.equal(after.materialKey, before.materialKey);
      for (const key of ["positions", "normals", "colors", "indices"] as const)
        assert.deepEqual(after[key], before[key], key);
      if (after.lod === 2) {
        assert.deepEqual(after.uvs, before.uvs);
        continue;
      }
      let refined = 0;
      for (let i = 0; i < after.uvs.length; i += 8) {
        const [u0, v1, u1, bottom, right, v0, left, top] = after.uvs.subarray(
          i,
          i + 8,
        );
        assert(u0 >= 0 && u1 <= 1 && v0 >= 0 && v1 <= 1 && u0 < u1 && v0 < v1);
        assert.deepEqual([bottom, right, left, top], [v1, u1, u0, v0]);
        if (u1 - u0 > 1 / 32) {
          const rect = [u0, v0, u1 - u0, v1 - v0]
            .map((x) => x * 1024)
            .join(",");
          assert(approved.has(rect), rect);
          seen.add(rect);
          refined++;
        } else {
          const cell = Math.floor(u0 * 32) + 32 * Math.floor(v0 * 32);
          if (keep.includes(cell))
            assert.deepEqual(
              after.uvs.subarray(i, i + 8),
              before.uvs.subarray(i, i + 8),
            );
          // A single tile may shrink its margin but cannot shift to a neighbour.
          for (let axis = 0; axis < 2; axis++)
            assert(
              Math.abs(
                after.uvs[i + axis] +
                  after.uvs[i + axis + 4] -
                  before.uvs[i + axis] -
                  before.uvs[i + axis + 4],
              ) < 1e-6,
            );
        }
      }
      assert(refined > 0);
    }
  }
  assert.equal(seen.size, approved.size);
});

test("leaf drop, winter and every seasonal draw prefix keep the same costs", () => {
  for (const part of samples) {
    const a = reference(part),
      b = budgetTreeGeometry([part]);
    for (const [k, p] of b.entries()) {
      const plan = createTreeSeasonGeometryPlan(p.indices, p.colors!);
      const old = createTreeSeasonGeometryPlan(a[k].indices, a[k].colors!);
      assert.deepEqual(plan, old);
      assert.equal(treeSeasonIndexCount(plan, 0), 0);
      assert.equal(treeSeasonIndexCount(plan, 1), p.indices.length);
      for (const amount of [0.05, 0.25, 0.5, 0.75, 0.95])
        assert.equal(
          treeSeasonIndexCount(plan, amount),
          treeSeasonIndexCount(old, amount),
        );
    }
  }
});

test("other bank revisions, needles, small unaggregated cards and empty input stay out", () => {
  const part = samples[0];
  const a = reference(part);
  for (const other of [
    { ...part, clusterKey: bankKey + "2" },
    { ...part, materialKey: "fir_tree_01" as const },
  ]) {
    const output = budgetTreeGeometry([other]);
    for (const [k, p] of output.entries()) assert.deepEqual(p.uvs, a[k].uvs);
  }
  const small = {
    ...part,
    indices: part.indices.slice(0, 6),
    positions: part.positions.slice(0, 12),
    normals: part.normals.slice(0, 12),
    colors: part.colors!.slice(0, 16),
    uvs: part.uvs.slice(0, 8),
  };
  for (const p of budgetTreeGeometry([small]))
    assert.deepEqual(p.uvs, small.uvs);
  assert.deepEqual(budgetTreeGeometry([]), []);
});
