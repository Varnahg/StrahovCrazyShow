import assert from "node:assert/strict";
import test from "node:test";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { AvatarAnimator } from "../client/animation";
import { AVATAR_BUDGET_TRIANGLES } from "../client/avatar-budget-geometry";
import { AvatarLodController, enableAvatarTriangleBudget } from "../client/avatar-lod";
import { applyAvatarPreset } from "../client/avatar-presets";
import { AvatarPrimitivePool, createAvatarRig } from "../client/avatar-renderer";
import { DEFAULT_AVATAR } from "../shared/types";

class TriangleEngine extends NullEngine {
  drawn = 0;
  constructor() {
    super();
    this.getCaps().maxVertexUniformVectors = 256;
  }
  override drawElementsType(...args: Parameters<NullEngine["drawElementsType"]>) {
    this.drawn += args[2] * (args[3] ?? 1) / 3;
    return super.drawElementsType(...args);
  }
}

const active = (scene: Scene) => scene.meshes
  .filter(mesh => mesh.isVisible && mesh.isEnabled())
  .reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0);

function person(scene: Scene, pool: AvatarPrimitivePool, preset: number, name: string) {
  const config = applyAvatarPreset(preset, DEFAULT_AVATAR);
  const rig = createAvatarRig(scene, config, pool, name);
  const lod = new AvatarLodController(scene, pool, rig, config);
  return { rig, lod, config };
}

test("the cheap avatar is a closed layered volume with the real profile colors and linked pose", () => {
  const engine = new NullEngine(), scene = new Scene(engine), pool = new AvatarPrimitivePool(scene);
  scene.useRightHandedSystem = true;
  enableAvatarTriangleBudget(scene, AVATAR_BUDGET_TRIANGLES * 2);
  const { config, rig, lod } = person(scene, pool, 2, "avatar test");
  const another = person(scene, pool, 2, "avatar copy");
  try {
    assert.equal(active(scene), 0);
    const position = { x: 14, y: 1.5, z: -11 };
    const options = { position, distance: 4, yaw: 0.8, quality: "high", forceNear: true };
    // Both rigs can be animated before the lazy geometry is built. Their
    // shared geometry must still use the same authored skeleton bind pose.
    rig.hips.position.y -= 0.2;
    assert.equal(lod.update(options).level, "budget");
    another.lod.update({ ...options, distance: 12, forceNear: false });
    const budget = rig.root.getChildMeshes().find(mesh => mesh.metadata?.avatarBodyLod === "budget")!;
    const copy = another.rig.root.getChildMeshes().find(mesh => mesh.metadata?.avatarBodyLod === "budget")!;
    assert.ok(budget && copy);
    assert.equal(scene.meshes.filter(mesh => mesh.isDescendantOf(rig.root)).length, 1);
    assert.equal(budget.geometry, copy.geometry);
    assert.equal(budget.getTotalIndices() / 3, AVATAR_BUDGET_TRIANGLES);
    assert.equal(active(scene), AVATAR_BUDGET_TRIANGLES * 2);
    assert.deepEqual(rig.root.position.asArray(), [position.x, position.y, position.z]);
    assert.equal(rig.root.rotation.y, options.yaw);
    const positions = budget.getVerticesData(VertexBuffer.PositionKind)!;
    const colors = budget.getVerticesData(VertexBuffer.ColorKind)!;
    const indices = budget.getIndices()!;
    for (const list of [positions, colors, budget.getVerticesData(VertexBuffer.NormalKind)!])
      assert.ok(Array.from(list).every(Number.isFinite));
    const maxY = Math.max(...Array.from(positions).filter((_, i) => i % 3 === 1));
    assert.ok(Math.abs(maxY * rig.root.scaling.y - rig.bodyHeight) < 1e-6);
    for (const hex of [config.skin, config.hair, config.shirt, config.trousers]) {
      const rgb = hex.slice(1).match(/../g)!.map(value => Number.parseInt(value, 16) / 255);
      assert.ok(Array.from(colors).some((_, i) =>
        i % 4 === 0 && rgb.every((value, j) => Math.abs(colors[i + j] - value) < 1e-6)));
    }
    for (let part = 0; part < indices.length; part += 24) {
      const edges = new Map<string, number>();
      for (let i = part; i < part + 24; i += 3) {
        const [a, b, c] = Array.from(indices.slice(i, i + 3));
        for (const [from, to] of [[a, b], [b, c], [c, a]]) {
          const key = Math.min(from, to) + ":" + Math.max(from, to);
          edges.set(key, (edges.get(key) ?? 0) + (from < to ? 1 : -1));
        }
      }
      assert.ok([...edges.values()].every(value => value === 0));
    }
    const arm = rig.skinnedBody!.skeleton.bones.findIndex(bone => bone.name === "arm");
    const weights = budget.getVerticesData(VertexBuffer.MatricesIndicesKind)!;
    const pointIndex = Array.from(weights).findIndex((bone, i) => i % 4 === 0 && bone === arm) / 4;
    assert(Number.isInteger(pointIndex) && pointIndex >= 0);
    const bind = Vector3.FromArray(positions, pointIndex * 3);
    const skeleton = rig.skinnedBody!.skeleton;
    const posedVertex = () => {
      skeleton.prepare(true);
      return Vector3.TransformCoordinates(bind, Matrix.FromArray(skeleton.getTransformMatrices(budget), arm * 16));
    };
    const prior = posedVertex();
    const animator = new AvatarAnimator(rig);
    const dt = lod.animationDelta(1 / 20);
    assert(dt > 0);
    animator.update({ position, yaw: options.yaw, grounded: true }, dt);
    rig.arm.rotation.z += 0.45;
    assert(Vector3.Distance(prior, posedVertex()) > 0.01);
    const shared = copy.geometry!;
    rig.root.dispose();
    assert(!shared.isDisposed());
    another.rig.root.dispose();
    assert(shared.isDisposed());
  } finally {
    pool.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test("one 30k triangle budget composes 100 players and 40 passengers across two pools", async () => {
  const engine = new TriangleEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("camera", new Vector3(0, 2.5, -12), scene);
  camera.setTarget(new Vector3(0, 1, 4));
  scene.activeCamera = camera;
  new HemisphericLight("day", Vector3.Up(), scene);
  const players = new AvatarPrimitivePool(scene), passengers = new AvatarPrimitivePool(scene);
  const separate = new Scene(engine), unaffected = new AvatarPrimitivePool(separate);
  enableAvatarTriangleBudget(scene, 30_000);
  try {
    const crowd = Array.from({ length: 140 }, (_, i) =>
      person(scene, i < 100 ? players : passengers, i % 6, i < 100 ? "avatar player " + i : "transit passenger " + i));
    const leftAlone = person(separate, unaffected, 2, "other scene player");
    leftAlone.lod.update({ distance: 0, quality: "high", position: { x: 0, y: 0, z: 0 }, yaw: 0 });
    assert.equal(active(separate), 33_462);
    assert.equal(active(scene), 0);
    const options = (index: number) => ({
      distance: 12 + index / 25,
      quality: "high",
      position: { x: (index % 14 - 6.5) * 0.75, y: 0, z: Math.floor(index / 14) * 0.7 },
      yaw: 0,
      forceNear: index === 0,
    });
    // Update the separate passenger pool first, like an already visible group
    // the local player subsequently joins.
    for (const i of [...crowd.keys()].reverse()) {
      crowd[i].lod.update(options(i));
      assert(active(scene) <= 30_000, "joining cannot transiently overspend");
    }
    assert.equal(crowd[0].lod.level, "medium");
    assert(crowd.every(person => person.rig.root.isEnabled() && person.rig.root.getChildMeshes()
      .some(mesh => scene.meshes.includes(mesh) && mesh.isEnabled() && mesh.isVisible)));
    assert(crowd.filter(person => person.lod.level === "budget").length >= 100);
    const allocated = active(scene);
    assert(allocated <= 30_000 && allocated > 140 * AVATAR_BUDGET_TRIANGLES);
    for (let i = 0; i < 4; i++) {
      engine.drawn = 0;
      scene.render();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert(engine.drawn > 0 && engine.drawn <= allocated);
    const drawWitness = engine.drawn;
    for (let i = 1; i < crowd.length; i++) crowd[i].rig.root.dispose();
    assert.equal(crowd[0].lod.update(options(0)).level, "near");
    assert.equal(active(scene), crowd[0].lod.counts.nearTriangles);
    crowd[0].lod.update({ ...options(0), visible: false });
    assert.equal(active(scene), 0);
    crowd[0].lod.update({ ...options(0), visible: true });
    assert.equal(active(scene), crowd[0].lod.counts.nearTriangles);
    enableAvatarTriangleBudget(scene, 127);
    assert.equal(active(scene), 0);
    assert(crowd[0].rig.root.isEnabled(), "the geometry cap does not remove the actor");
    enableAvatarTriangleBudget(scene, 30_000);
    assert.equal(active(scene), crowd[0].lod.counts.nearTriangles);
    console.info(JSON.stringify({ renderedProfiles: crowd.length, allocated, drawWitness }));
    crowd[0].lod.dispose();
    assert.equal(active(scene), 0);
    assert(crowd[0].rig.root.isEnabled(), "disposing presentation keeps the actor root");
    crowd[0].rig.root.dispose();
    leftAlone.rig.root.dispose();
  } finally {
    players.dispose();
    passengers.dispose();
    unaffected.dispose();
    separate.dispose();
    scene.dispose();
    engine.dispose();
  }
});
