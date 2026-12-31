import assert from "node:assert/strict";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { AvatarPrimitivePool, createAvatarRig } from "../client/avatar-renderer";
import { applyAvatarPreset, AVATAR_PRESETS } from "../client/avatar-presets";
import { createGarmentShapes, fitGarmentShape } from "../client/join-stability";
import garments from "../client/data/student-garments.json";
import { DEFAULT_AVATAR } from "../shared/types";

test("all 24 garment parts retain every original position and normal before GPU conversion", () => {
  let vertices = 0;
  for (const [index, preset] of AVATAR_PRESETS.entries()) {
    const source = index === 2 || index === 4 ? garments.femaleFamilies : garments.families;
    const family = preset.outfit === "jacket" || preset.outfit === "tee" ? preset.outfit : "sweatshirt";
    for (const level of ["near", "medium"] as const) for (const part of ["upper", "trousers"] as const) {
      const { positions, normals } = source[family][level][part];
      const expectedPositions = positions.map((v, i) => i % 3 === 0 ? v * preset.build : v);
      const expectedNormals = normals.map((v, i) => {
        const start = i - i % 3;
        const x = normals[start] / preset.build;
        return (i % 3 === 0 ? x : v) / Math.hypot(x, normals[start + 1], normals[start + 2]);
      });
      const fitted = fitGarmentShape({ positions, normals }, preset.build);
      assert.deepEqual(fitted.positions, expectedPositions);
      assert.deepEqual(fitted.normals, expectedNormals);
      assert.notEqual(fitted.positions, positions);
      assert.notEqual(fitted.normals, normals);
      vertices += fitted.positions.length / 3;
    }
  }
  assert.equal(vertices, 54_042);
});

test("a new colour after the last jacket leaves reuses only its pristine shape in the same scene", () => {
  const engine = new NullEngine();
  Object.defineProperty(engine, "webGLVersion", { value: 2 });
  assert.ok(createGarmentShapes(engine) instanceof Map);
  const config = applyAvatarPreset(2, DEFAULT_AVATAR);
  const [a,b,c] = garments.femaleFamilies.jacket.near.upper.normals;
  const sampleX = a / AVATAR_PRESETS[2].build;
  const original = Math.hypot;
  let recomputations = 0;
  try {
    Math.hypot = (...args) => {
      if (args[0] === sampleX && args[1] === b && args[2] === c) recomputations++;
      return original(...args);
    };
    for (let generation = 0; generation < 2; generation++) {
      const scene = new Scene(engine);
      const pool = new AvatarPrimitivePool(scene);
      try {
        const previous = recomputations;
        const first = createAvatarRig(scene, config, pool, "one");
        const second = createAvatarRig(scene, config, pool, "two");
        const initial = recomputations;
        assert.ok(initial > previous);
        const meshes = (rig: typeof first) => [...rig.skinnedBody!.near, ...rig.skinnedBody!.medium]
          .filter(m => m.metadata.studentGarment);
        const owned = meshes(first);
        const data = owned.map(m => ({
          geometry:m.geometry!, material:m.material!,
          positions:m.getVerticesData("position")!.slice(), normals:m.getVerticesData("normal")!.slice(),
        }));
        assert.equal(data.length, 4);
        meshes(second).forEach((m, i) => assert.equal(m.geometry, data[i].geometry));
        first.root.dispose();
        assert.ok(data.every(d => !d.geometry.isDisposed()));
        for (const m of meshes(second)) {
          m.getVerticesData("position")![0] += 19;
          m.getVerticesData("normal")![0] -= 20;
        }
        second.root.dispose();
        pool.pruneUnused();
        assert.ok(data.every(d => d.geometry.isDisposed() && !scene.materials.includes(d.material)));
        assert.equal(scene.skeletons.length, 0);
        const changed = {...config, shirt:"#245872", trousers:"#854233"};
        const last = createAvatarRig(scene, changed, pool, "three");
        assert.equal(recomputations, initial);
        meshes(last).forEach((m,i)=>{
          assert.notEqual(m.geometry, data[i].geometry);
          assert.notEqual(m.material, data[i].material);
          assert.deepEqual(m.getVerticesData("position"), data[i].positions);
          assert.deepEqual(m.getVerticesData("normal"), data[i].normals);
          assert.equal(m.material!.metadata.paletteColor, m.metadata.garmentPart==="upper"?changed.shirt:changed.trousers);
          assert.equal(m.skeleton, last.skinnedBody!.skeleton);
        });
        last.root.dispose();
      } finally {
        pool.dispose();
        scene.dispose();
      }
    }
    assert.equal(engine.scenes.length,0);
  } finally {
    Math.hypot = original;
    engine.dispose();
  }
});

test("WebGPU and non-WebGL2 engines allocate no shape cache and recompute the original three components", () => {
  const config = applyAvatarPreset(2, DEFAULT_AVATAR);
  const [a,b,c] = garments.femaleFamilies.jacket.near.upper.normals;
  const original = Math.hypot;
  for (const [gpu, version] of [[true, 2], [true, undefined], [false, 1], [false, undefined]] as const) {
    const engine = new NullEngine();
    Object.defineProperty(engine, "isWebGPU", { value: gpu });
    Object.defineProperty(engine, "webGLVersion", { value: version });
    const scene = new Scene(engine);
    const pool = new AvatarPrimitivePool(scene);
    let matches = 0;
    try {
      assert.equal(createGarmentShapes(engine), undefined);
      Math.hypot = (...args) => {
        if (args[0] === a / AVATAR_PRESETS[2].build && args[1] === b && args[2] === c) matches++;
        return original(...args);
      };
      function visit() {
        const before = matches;
        const model = createAvatarRig(scene, config, pool, "visitor");
        model.root.dispose();
        pool.pruneUnused();
        assert.equal(scene.skeletons.length, 0);
        return matches - before;
      }
      const first = visit();
      assert.ok(first > 0);
      assert.equal(first % 3, 0);
      assert.equal(visit(), first);
    } finally {
      Math.hypot = original;
      pool.dispose();
      scene.dispose();
      engine.dispose();
    }
  }
});
