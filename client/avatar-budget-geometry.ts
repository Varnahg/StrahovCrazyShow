import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import type { Bone } from "@babylonjs/core/Bones/bone";
import { Material } from "@babylonjs/core/Materials/material";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Geometry } from "@babylonjs/core/Meshes/geometry";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { AvatarConfig } from "../shared/types";
import { avatarFaceWidth } from "./avatar-eyes";
import { avatarPreset } from "./avatar-presets";
import type { AvatarRig } from "./avatar-renderer";

type Joint = "hips" | "torso" | "head" | "left" | "right" | "leftKnee" | "rightKnee" |
  "leftFoot" | "rightFoot" | "arm" | "rightArm" | "leftElbow" | "rightElbow";
type Part = { bone: number; x: number; y: number; z: number; w: number; h: number; d: number; color: string };
const corners = [
  [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0, -0.5, 0.5],
  [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], [0, 0.5, 0.5],
] as const;
const triangles = [0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0];
export const AVATAR_BUDGET_TRIANGLES = 16 * triangles.length / 3;

const cache = new WeakMap<Scene, {
  material: StandardMaterial;
  geometries: Map<string, Geometry>;
  users: number;
}>();

function bindPosition(bone: Bone) {
  const position = Vector3.Zero();
  for (let joint: Bone | null = bone; joint; joint = joint.getParent())
    position.addInPlace(joint.getBindMatrix().getTranslation());
  return position;
}

function bodyParts(rig: AvatarRig, config: AvatarConfig): Part[] {
  const skeleton = rig.skinnedBody!.skeleton;
  const width = rig.measurements.legSpacing / 0.105;
  const face = avatarFaceWidth(config);
  const top = rig.bodyHeight / rig.root.scaling.y - bindPosition(skeleton.bones.find(b => b.name === "head")!).y;
  const hairStart = 0.067;
  const shortSleeve = avatarPreset(config.preset).outfit === "tee";
  const parts: Part[] = [];
  function add(joint: Joint, cy: number, cz: number, w: number, h: number, d: number, color: string) {
    const bone = skeleton.bones.findIndex(b => b.name === joint);
    if (bone < 0) throw new Error("Missing avatar budget joint " + joint);
    const bind = bindPosition(skeleton.bones[bone]);
    parts.push({ bone, x: bind.x, y: bind.y + cy, z: bind.z + cz, w, h, d, color });
  }
  add("hips", 0.016, 0, 0.34 * width, 0.23, 0.225, config.trousers);
  add("torso", 0.175, 0, 0.4 * width, 0.46, 0.25, config.shirt);
  add("head", (hairStart - 0.117) / 2, 0.005, face, hairStart + 0.117, 0.195, config.skin);
  add("head", (hairStart + top) / 2, -0.006, face * 1.05, top - hairStart, 0.202, config.hair);
  for (const [thigh, knee, foot] of [
    ["left", "leftKnee", "leftFoot"], ["right", "rightKnee", "rightFoot"],
  ] as const) {
    add(thigh, -rig.measurements.thigh / 2, 0, 0.168 * width, rig.measurements.thigh + 0.035, 0.182, config.trousers);
    add(knee, -rig.measurements.shin / 2, 0, 0.127 * width, rig.measurements.shin + 0.026, 0.145, config.trousers);
    add(foot, -0.025, 0.052, 0.128 * width, 0.11, 0.273, "#343a36");
  }
  for (const [shoulder, elbow] of [["arm", "leftElbow"], ["rightArm", "rightElbow"]] as const) {
    add(shoulder, -0.12, 0, 0.125 * width, 0.282, 0.132, config.shirt);
    add(elbow, -0.116, 0, 0.101 * width, 0.252, 0.107, shortSleeve ? config.skin : config.shirt);
    add(elbow, -0.268, 0.011, 0.082 * width, 0.119, 0.078, config.skin);
  }
  return parts;
}

function buildVertexData(parts: readonly Part[]) {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [], colors: number[] = [];
  const matricesIndices: number[] = [], matricesWeights: number[] = [];
  for (const part of parts) {
    const start = positions.length / 3;
    const color = Color3.FromHexString(part.color);
    for (const [x, y, z] of corners) {
      positions.push(part.x + x * part.w, part.y + y * part.h, part.z + z * part.d);
      colors.push(color.r, color.g, color.b, 1);
      matricesIndices.push(part.bone, 0, 0, 0);
      matricesWeights.push(1, 0, 0, 0);
    }
    for (const index of triangles) indices.push(index + start);
  }
  VertexData.ComputeNormals(positions, indices, normals, { useRightHandedSystem: true });
  const data = new VertexData();
  Object.assign(data, { positions, normals, indices, colors, matricesIndices, matricesWeights });
  return data;
}

/** Closed articulated prism pieces share the existing rig pose and use one draw. */
export function createAvatarBudgetMesh(scene: Scene, rig: AvatarRig, config: AvatarConfig) {
  if (!rig.skinnedBody) return undefined;
  let shared = cache.get(scene);
  if (!shared) {
    const material = new StandardMaterial("avatar budget vertex colours", scene);
    material.diffuseColor = Color3.White();
    material.specularColor.setAll(0.08);
    shared = { material, geometries: new Map(), users: 0 };
    cache.set(scene, shared);
  }
  const parts = bodyParts(rig, config);
  const key = JSON.stringify(parts);
  const mesh = new Mesh(rig.root.name + " budget silhouette", scene);
  const geometry = shared.geometries.get(key);
  if (geometry && !geometry.isDisposed()) geometry.applyToMesh(mesh);
  else {
    buildVertexData(parts).applyToMesh(mesh);
    shared.geometries.set(key, mesh.geometry!);
  }
  ++shared.users;
  const used = shared;
  mesh.onDisposeObservable.addOnce(() => {
    // Babylon releases this shared geometry from the mesh before disposal.
    if (used.geometries.get(key)?.isDisposed()) used.geometries.delete(key);
    if (--used.users === 0) {
      used.geometries.clear();
      used.material.dispose(false, false);
      cache.delete(scene);
    }
  });
  mesh.parent = rig.root;
  mesh.skeleton = rig.skinnedBody.skeleton;
  mesh.numBoneInfluencers = 1;
  mesh.material = used.material;
  mesh.sideOrientation = Material.CounterClockWiseSideOrientation;
  mesh.isPickable = false;
  mesh.useVertexColors = true;
  mesh.hasVertexAlpha = false;
  mesh.metadata = { avatarBodyLod: "budget", avatarDetail: "silhouette", skinnedAnatomy: true };
  mesh.setBoundingInfo(new BoundingInfo(new Vector3(-0.9, -0.15, -0.9), new Vector3(0.9, 2.2, 0.9)));
  return mesh;
}
