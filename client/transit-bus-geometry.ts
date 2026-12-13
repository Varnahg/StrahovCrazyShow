import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Material } from "@babylonjs/core/Materials/material";
import type { Scene } from "@babylonjs/core/scene";
import bus from "../shared/data/assets/transit-manifest.json";
import { Panel, type Point } from "./vehicle-shell-panel";

// Linear base colour, metallic, roughness from the 23-part CC0 bus (bb20d01a).
// Its windows are opaque and its ten source materials have no texture maps.
const paint = {
  black: [0.018, 0.023, 0.029, 0, 0.32],
  "Demo cream": [0.77, 0.79, 0.76, 0, 0.5],
  "Demo Prague red": [0.53, 0.035, 0.035, 0, 0.4],
  glass: [0.018, 0.065, 0.09, 0.35, 0.11],
  lamp: [0.9, 0.95, 1, 0, 0.32],
  tail: [0.58, 0.015, 0.008, 0, 0.32],
  white: [0.8, 0.82, 0.8, 0, 0.32],
  chrome: [0.65, 0.7, 0.76, 0.8, 0.32],
  rubber: [0.022, 0.027, 0.032, 0, 0.65],
  steel: [0.27, 0.31, 0.35, 0.8, 0.32],
} as const;
type Finish = keyof typeof paint;
type BusPart = { group: string; finish: Finish; panel: Panel };

// Both source arches run through the full body width. Preserve their openings
// and the thin cream stripe at the measured heights above the road.
function body(red: Panel, cream: Panel) {
  const [width, roof, length] = bus.bodyDimensions;
  const x = width / 2, z = length / 2;
  const arch = (centre: number) => [
    [-0.576, 0.54], [-0.5, 0.669], [-0.4, 0.834], [-0.32, 0.908],
    [-0.16, 0.99], [0, 1.015], [0.16, 0.99], [0.32, 0.908],
    [0.4, 0.834], [0.5, 0.669], [0.576, 0.54],
  ].map(([offset, y]) => [centre + offset, y]);
  const stations = [
    [-z, 0.54], [-5.77, 0.54],
    ...arch(bus.wheelCentres.WheelRearLeft[2]),
    ...arch(bus.wheelCentres.WheelFrontLeft[2]),
    [5.77, 0.54], [z, 0.54],
  ];
  for (let i = 1; i < stations.length; i++) {
    const [a, h] = stations[i - 1], [b, k] = stations[i];
    red.face([0, -1, 0], [-x, h, a], [x, h, a], [x, k, b], [-x, k, b]);
    for (const sign of [-1, 1]) {
      const side: Point = [sign, 0, 0], edge = sign * x, trim = sign * 1.258;
      red.face(side, [edge, h, a], [edge, k, b], [edge, roof, b], [edge, roof, a]);
      if (a >= -5.77 && b <= 5.77)
        cream.face(side, [trim, Math.max(h + 0.008, 0.815), a],
          [trim, Math.max(k + 0.008, 0.815), b], [trim, 1.038, b], [trim, 1.038, a]);
    }
  }
  red.face([0, 1, 0], [-x, roof, -z], [x, roof, -z], [x, roof, z], [-x, roof, z]);
  for (const end of [-z, z])
    red.face([0, 0, end], [-x, 0.54, end], [x, 0.54, end], [x, roof, end], [-x, roof, end]);
}

function wheel(centre: number[], rubber: Panel, chrome: Panel, steel: Panel) {
  const [x, radius, z] = centre, sign = Math.sign(x);
  const outside: Point = [sign, 0, 0], inside: Point = [-sign, 0, 0];
  const segments = 16;
  const point = (index: number, offset: number, r: number): Point => {
    const angle = (index % segments) * 2 * Math.PI / segments;
    return [x + sign * offset, radius + r * Math.cos(angle), z + r * Math.sin(angle)];
  };
  for (let i = 0; i < segments; i++) {
    const a = point(i, 0.15, radius), b = point(i + 1, 0.15, radius);
    const c = point(i + 1, -0.15, radius), d = point(i, -0.15, radius);
    const rimA = point(i, 0.15, 0.322), rimB = point(i + 1, 0.15, 0.322);
    const hubA = point(i, 0.114, 0.274), hubB = point(i + 1, 0.114, 0.274);
    rubber.face([0, a[1] - radius, a[2] - z], a, b, c, d);
    rubber.face(outside, a, b, rimB, rimA);
    rubber.face(inside, d, c, [x - sign * 0.15, radius, z]);
    chrome.face(outside, rimA, rimB, hubB, hubA);
    steel.face(outside, point(i, 0.104, 0.274), point(i + 1, 0.104, 0.274),
      [x + sign * 0.099, radius, z]);
    if (i % 2)
      chrome.face(outside, hubA, hubB, [x + sign * 0.167, radius, z]);
  }
}

function busParts() {
  const parts: BusPart[] = [];
  function part(finish: Finish, group = "Body") {
    const panel = new Panel();
    parts.push({ group, finish, panel });
    return panel;
  }
  body(part("Demo Prague red"), part("Demo cream"));
  const glass = part("glass"), black = part("black"), lamp = part("lamp"), tail = part("tail");
  part("white").box([-0.725, 2.89, -2.2], [0.725, 3.11, 0.6]);
  glass.box([-1.11, 1.48, 5.893], [1.11, 2.6, 5.918]);
  glass.box([-1.015, 1.75, -5.918], [1.015, 2.59, -5.893]);
  black.box([-1.17, 0.54, 5.89], [1.17, 0.7, 6.01]);
  black.box([-0.71, 2.595, 5.919], [0.71, 2.825, 5.931]);
  for (const sign of [-1, 1]) {
    for (let bay = 0; bay < 8; bay++) {
      // The right side in the +Z-forward bus has doors in these two bays.
      if (sign < 0 && (bay === 0 || bay === 3)) continue;
      const z = 4.05 - bay * 1.3;
      glass.box([sign * 1.248, 1.67, z], [sign * 1.268, 2.63, z + 1.2]);
    }
    lamp.box([sign * 0.68, 0.78, 5.945], [sign * 1.06, 0.94, 5.975]);
    tail.box([sign * 0.68, 0.78, -5.965], [sign * 1.06, 0.94, -5.935]);
    black.box([sign * 1.48, 2.04, 5.9], [sign * 1.6, 2.38, 6.02]);
    black.box([sign * 1.51, 2.25, 5.918], [sign * 1.55, 2.65, 5.958]);
    black.face([0, 0, 1], [sign * 1.12, 2.605, 5.618], [sign * 1.54, 2.605, 5.94],
      [sign * 1.54, 2.655, 5.94], [sign * 1.12, 2.655, 5.618]);
  }
  for (const [group, z] of [["DoorFront", 4], ["DoorMiddle", 0.1]] as const) {
    part("black", group).box([-1.29, 0.65, z], [-1.25, 2.65, z + 1.1]);
    const panes = part("glass", group);
    for (const offset of [0.045, 0.575])
      panes.box([-1.301, 1.235, z + offset], [-1.291, 2.605, z + offset + 0.48]);
  }
  for (const [group, centre] of Object.entries(bus.wheelCentres))
    wheel(centre, part("rubber", group), part("chrome", group), part("steel", group));
  return parts;
}

/** Reuse the production wheel and door naming contract for all vehicle instances. */
export function createBudgetBus(scene: Scene) {
  const meshes: Mesh[] = [];
  const materials = new Map<Finish, PBRMaterial>();
  const dispose = () => {
    for (const mesh of meshes) mesh.dispose(false, false);
    for (const material of materials.values()) material.dispose();
    meshes.length = 0;
    materials.clear();
  };
  try {
    for (const { group, finish, panel } of busParts()) {
      let material = materials.get(finish);
      if (!material) {
        material = new PBRMaterial(finish, scene);
        materials.set(finish, material);
        const [red, green, blue, metallic, roughness] = paint[finish];
        material.albedoColor.set(red, green, blue);
        material.metallic = metallic;
        material.roughness = roughness;
        material.transparencyMode = PBRMaterial.PBRMATERIAL_OPAQUE;
        material.twoSidedLighting = true;
        material.backFaceCulling = false;
      }
      const mesh = new Mesh(group + ":" + material.uniqueId, scene);
      meshes.push(mesh);
      mesh.sideOrientation = Material.CounterClockWiseSideOrientation;
      mesh.material = material;
      panel.geometry().applyToMesh(mesh);
    }
    return { meshes, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
