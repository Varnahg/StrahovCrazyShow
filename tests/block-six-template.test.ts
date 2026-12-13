import assert from "node:assert/strict";
import test from "node:test";
import { architectureEdges } from "../client/architecture-reality";
import { blockSixTemplate, dormitoryWalls } from "../client/block-six-template";
import { CAD_BUILDINGS } from "../shared/cad-buildings";
import { COMMON_DORM_ENTRANCES, entryForFacade } from "../shared/landmark-reality";
import { buildingBaseHeight, drapeTriangles, type GroundPoint } from "../shared/terrain";
import { BUILDINGS } from "../shared/world";

test("the B6 template accounts for the native six-storey glass, without its basement, roof or interiors", () => {
  const b6 = CAD_BUILDINGS.find(asset => asset.id === "b06")!;
  const glass = b6.model.parts.filter(p => p.role === "window-glass" && /^n0[1-6]$/.test(p.floor));
  const panels = blockSixTemplate(), panes = Object.values(panels).flatMap(panel => panel.panes);
  assert.equal(panes.length, 371);
  assert.equal(panes.length, glass.reduce((sum, p) => sum + p.indices.length / 36, 0));
  assert.equal(panels.east.panes.length, 153);
  assert.equal(panels.west.panes.length, 114);
  for (const { width, panes } of Object.values(panels)) {
    for (const pane of panes) {
      assert.ok(pane.left >= 0 && pane.right <= width && pane.right > pane.left);
      assert.ok(pane.sill > 0 && pane.head < 18 && pane.head > pane.sill);
      for (const other of panes) if (pane !== other && pane.sill < other.head && pane.head > other.sill) {
        assert.equal(other.sill, pane.sill);
        assert.equal(other.head, pane.head);
        assert.ok(other.left >= pane.right || other.right <= pane.left);
      }
    }
  }
});

test("each mapped porch keeps its own wall, every bend is covered once and sills clear sloping ground", t => {
  const panels = blockSixTemplate();
  let minimum = Infinity;
  assert.deepEqual(COMMON_DORM_ENTRANCES.map(e => e.block).sort((a,b) => a-b), [2,3,4,5,7,8,9,10]);
  for (const entry of COMMON_DORM_ENTRANCES) {
    const b = BUILDINGS.find(b => b.id === entry.buildingId)!;
    const edges = architectureEdges(b.points), base = buildingBaseHeight(b.points);
    const plan = dormitoryWalls(panels, edges, edges.findIndex(e => entryForFacade(b.id, e.a, e.b)));
    assert.ok(plan);
    assert.deepEqual(plan.entry.a, entry.edgeA);
    assert.deepEqual(plan.entry.b, entry.edgeB);
    assert.equal(plan.walls.filter(w => w.shared).length, 5);
    for (const edge of edges) {
      const spans = plan.walls.filter(w => w.edge === edge);
      let end = 0;
      for (const wall of spans) {
        assert.ok(Math.abs(wall.start - end) < 1e-8 && wall.end > wall.start);
        end = wall.end;
        if (!wall.face) continue;
        const point = (u: number, d: number): GroundPoint => {
          const x = wall.start + (u - wall.from) * (wall.end - wall.start) / (wall.to - wall.from);
          return [edge.a[0] + edge.tx * x + d * edge.nx, edge.a[1] + edge.tz * x + d * edge.nz];
        };
        for (const pane of panels[wall.face].panes) {
          if (pane.sill > 1.5 || pane.right <= wall.from || pane.left >= wall.to) continue;
          const l = Math.max(pane.left, wall.from), r = Math.min(pane.right, wall.to);
          const ground = drapeTriangles([point(l,-0.16), point(r,-0.16), point(r,0.08), point(l,0.08)],
            [0,1,2,0,2,3]).positions;
          assert.ok(ground.length > 0);
          for (let i = 1; i < ground.length; i += 3)
            minimum = Math.min(minimum, base + pane.sill - ground[i]);
        }
      }
      assert.equal(end, edge.length);
    }
  }
  assert.ok(Number.isFinite(minimum) && minimum >= 0.092);
  t.diagnostic("Minimum sill clearance in metres " + minimum.toFixed(3));
});
