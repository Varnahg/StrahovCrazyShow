import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { planTreeInstances, treeSeasonSeed } from "../client/tree-instance-plan";
import treeCatalog from "../shared/data/assets/tree-quarter-rollout-20261113.json";
import { parseTreePilotManifest } from "../shared/tree-asset-types";
import { getTreeSeasonState, phenologyForTree } from "../shared/tree-season";
import { treeTrunkCollision } from "../shared/vegetation";
import { TREES } from "../shared/world";

const manifest = parseTreePilotManifest(JSON.parse(readFileSync("public" + treeCatalog.url, "utf8")));
const sources = new Map(Object.values(manifest.prototypes).map(prototype => [prototype.sourceTreeId, prototype]));
const prototypeFor = (id: string) => sources.get(id)!;

test("the pinned catalogue assigns every original root to an existing, season-compatible prototype", () => {
  const plan = planTreeInstances(TREES, prototypeFor, 30);
  assert.deepEqual(planTreeInstances(TREES, prototypeFor, 30), plan);
  assert.equal(plan.size, 30);
  assert.equal(TREES.length, 110);
  const ids = [...plan.values()].flat().map(fit => fit.id);
  assert.deepEqual(ids.sort(), TREES.map(tree => tree.osmId).sort());
  const seasons = [0, 3, 6, 9].map(month => getTreeSeasonState(Date.UTC(2026, month, 17)));
  for (const [sourceId, members] of plan) {
    const source = prototypeFor(sourceId);
    assert.ok(members.some(fit => fit.id === sourceId));
    for (const fit of members) {
      const location = TREES.find(t => t.osmId === fit.id)!;
      const shape = location.reconstruction!;
      assert.equal(source.family, prototypeFor(fit.id).family);
      assert.ok(Math.abs(fit.radial * source.trunkRadius - treeTrunkCollision(location).radius) < 1e-10);
      assert.ok(Math.abs(fit.vertical * source.nominalHeight - shape.height) < 1e-10);
      // The reference rounds radii to millimetres. Keep the exact collider and
      // check nominal crown diameter independently of that rounding.
      assert.ok(Math.abs(fit.radial * source.nominalCrownDiameter - shape.crownDiameter) < .035);
      for (const season of seasons)
        assert.equal(phenologyForTree(season, source.family, treeSeasonSeed(fit.id)),
          phenologyForTree(season, source.family, treeSeasonSeed(sourceId)));
    }
  }
});

test("a smaller ceiling cannot silently change seasons, ingest invalid dimensions or miss a tree", () => {
  const plan = planTreeInstances(TREES, prototypeFor, 20);
  assert.equal(plan.size, 20);
  assert.equal([...plan.values()].flat().length, TREES.length);
  for (const limit of [-1, 0, 19, 20.1, 31, NaN, Infinity])
    assert.throws(() => planTreeInstances(TREES, prototypeFor, limit), RangeError);
  assert.throws(() => planTreeInstances(TREES, id => ({ ...prototypeFor(id), trunkRadius: .9 }), 30), /dimensions/);
  assert.throws(() => planTreeInstances(TREES, id => ({ ...prototypeFor(id), family: "reference-bare" }), 30), /family/);
});
