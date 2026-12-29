import { test } from "node:test";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import { CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH } from "../shared/cad-buildings";
import {
  CAD_DOOR_INTERACTION_RANGE,
  CadDoorStateStore,
  cadDoorPose,
  placeCadDoorDefinition,
  type CadDoorWorldDefinition,
} from "../shared/cad-doors";
import { CadDoorPhysics, CAD_DOOR_QUERY_GROUPS } from "../shared/cad-door-physics";
import { CadDoorTimeline } from "../shared/cad-door-timeline";
import { DORM_PLACEMENTS } from "../shared/dorm-placements";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode";
import { CHARACTER_HALF_HEIGHT, CHARACTER_RADIUS, initPhysics } from "../shared/simulation";
import type { Vec3 } from "../shared/types";

await initPhysics();

const template = CAD_DOOR_DEFINITIONS.find(d => d.id === "b06:p01-door-2552")!;
const identity = { worldEpoch: "dorm-physics", definitionHash: CAD_DOOR_DEFINITION_HASH };

function copy(buildingId: "b02" | "b10") {
  const { placement } = DORM_PLACEMENTS.find(p => p.id === buildingId)!;
  const id = buildingId + ":p01-door-2552";
  const expected = placeCadDoorDefinition({ ...template.definition, id, buildingId }, placement);
  const registered = CAD_DOOR_DEFINITIONS.find(d => d.id === id);
  assert.deepEqual(registered, DORM_COPIES_ENABLED ? expected : undefined);
  // Exercise the real placements even when the running game keeps its old registry.
  return registered ?? expected;
}

function besideHandle(door: CadDoorWorldDefinition, open: boolean, distance: number) {
  const { handle, rotationY } = cadDoorPose(door, open);
  return {
    x: handle.x + distance * Math.sin(rotationY),
    y: handle.y,
    z: handle.z + distance * Math.cos(rotationY),
  };
}

function capsule(id: string, current: Vec3, next = current) {
  return { id, current, next, radius: CHARACTER_RADIUS, halfHeight: CHARACTER_HALF_HEIGHT };
}

test("B2, B6 and B10 use isolated Rapier poses and guard the current handle even during rewind", () => {
  const b2 = copy("b02"), b10 = copy("b10");
  const leaves = [b2, template, b10];
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  const ignoredColliders = new Set<number>();
  const physics = new CadDoorPhysics(world, leaves, { ignoredColliders });
  const store = new CadDoorStateStore(leaves, identity);
  const timeline = new CadDoorTimeline(leaves, identity);
  assert.equal(timeline.acceptSnapshot(store.snapshot()).status, "accepted");
  let tick = 0;
  function request(door: CadDoorWorldDefinition, open: boolean, position: Vec3, blocked = false) {
    ++tick;
    const occupant = capsule("visitor", position, door.closedPosition);
    const result = store.request({
      ...identity, requestId: tick, doorId: door.id, open,
      expectedRevision: store.get(door.id)!.revision,
    }, {
      actor: { id: "resident", position, eye: { ...position, y: position.y + 0.6 }, vehicle: false },
      tick, nowMs: tick * 1100,
      canSee: (d, state, eye) => physics.lineOfSight(eye, d.id, state.open),
      canChange: (d, _, to) => physics.guardChange(d.id, to, [
        capsule("resident", position), ...(blocked ? [occupant] : []),
      ]).allowed,
      apply: (id, value) => physics.apply(id, value),
    });
    if (result.delta) assert.equal(timeline.acceptDelta(result.delta).status, "accepted");
    return result;
  }
  function check(open: readonly boolean[]) {
    assert.equal(world.colliders.len(), 6);
    assert.equal(ignoredColliders.size, 3);
    for (const [i, door] of leaves.entries()) {
      assert.equal(physics.isOpen(door.id), open[i]);
      for (const pose of [false, true]) {
        const { position, rotationY } = cadDoorPose(door, pose);
        const dx = Math.sin(rotationY), dz = Math.cos(rotationY);
        const ray = new RAPIER.Ray(
          { x: position.x + dx * 0.25, y: position.y, z: position.z + dz * 0.25 },
          { x: -dx, y: 0, z: -dz },
        );
        const hit = world.castRay(ray, 0.5, true, undefined, CAD_DOOR_QUERY_GROUPS);
        const collider = physics.collidersFor(door.id)[Number(pose)];
        assert.equal(hit?.collider.handle, pose === open[i] ? collider.handle : undefined);
        assert.equal(ignoredColliders.has(collider.handle), pose !== open[i]);
        assert.equal(collider.isSensor(), pose !== open[i]);
      }
    }
  }
  try {
    world.step();
    check([false, false, false]);
    const near = CAD_DOOR_INTERACTION_RANGE - 0.01;
    const formerlyNear = besideHandle(b2, false, near);
    assert.equal(request(b10, true, formerlyNear).reason, "out-of-range");
    assert.equal(request(b2, true, besideHandle(b2, false, near + 0.02)).reason, "out-of-range");
    const wall = besideHandle(b2, false, near / 2);
    const obstacle = world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.1, 0.3, 0.1).setTranslation(wall.x, wall.y + 0.3, wall.z),
    );
    world.step();
    assert.equal(request(b2, true, formerlyNear).reason, "occluded");
    world.removeCollider(obstacle, true);
    world.step();
    // All transitions and restores below are immediate, without advancing Rapier.
    assert.equal(request(b2, true, formerlyNear).status, "changed");
    const b2Only = tick;
    check([true, false, false]);
    assert.equal(request(b2, false, formerlyNear).reason, "out-of-range");
    assert.equal(request(b10, true, besideHandle(b10, false, near)).status, "changed");
    const both = tick;
    check([true, false, true]);
    const close = besideHandle(b2, true, near);
    assert.equal(request(b2, false, close, true).reason, "occupied");
    check([true, false, true]);
    assert.equal(request(b2, false, close).status, "changed");
    check([false, false, true]);
    assert.equal(request(b10, false, besideHandle(b10, true, near)).status, "changed");
    check([false, false, false]);
    assert.equal(store.get(template.id)!.revision, 0);
    physics.applyStates(timeline.snapshotAt(both, 2)!.states);
    check([true, false, true]);
    physics.applyStates(timeline.snapshotAt(b2Only, 1)!.states);
    check([true, false, false]);
    physics.applyStates(timeline.currentSnapshot()!.states);
    check([false, false, false]);
  } finally {
    timeline.dispose();
    store.dispose();
    physics.dispose();
    world.free();
  }
});

test("prediction reuses the full immutable catalogue between independently revised door states", () => {
  const store = new CadDoorStateStore(CAD_DOOR_DEFINITIONS, identity);
  const timeline = new CadDoorTimeline(CAD_DOOR_DEFINITIONS, identity);
  try {
    assert.equal(timeline.acceptSnapshot(store.snapshot()).status, "accepted");
    const initial = timeline.currentSnapshot()!;
    assert.equal(initial.states.length, DORM_COPIES_ENABLED ? 4275 : 475);
    const id = DORM_COPIES_ENABLED ? "b10:p01-door-2552" : template.id;
    assert.equal(timeline.acceptDelta({
      ...identity, tick: 20, revision: 1, door: { id, open: true, revision: 1, changedAtTick: 20 },
    }).status, "accepted");
    const next = timeline.currentSnapshot()!;
    assert.equal(timeline.snapshotAt(19, 0)!.states, initial.states);
    assert.equal(timeline.snapshotAt(21, 1)!.states, next.states);
    assert.deepEqual(next.states.filter(s => s.open).map(s => s.id), [id]);
    for (const [i, state] of initial.states.entries()) {
      if (state.id !== id) assert.equal(next.states[i], state);
    }
  } finally {
    timeline.dispose();
    store.dispose();
  }
});
