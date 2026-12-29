import type { Scene } from "@babylonjs/core/scene";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import "@babylonjs/core/Meshes/instancedMesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Panel, type Point } from "../vehicle-shell-panel";
import { TRAFFIC_SIGNS } from "../../shared/traffic/routes";
import { STREET_SURFACE_Y, type StreetPoint } from "../../shared/streets";
import { drapeTriangles, groundHeight } from "../../shared/terrain";
import type { TransitCar } from "../../shared/transit";

type Sign = (typeof TRAFFIC_SIGNS)[number];
const steel = "#939da3", white = "#fffdf1", red = "#e21c29", black = "#242c32";

// One opaque batch for all simulated signs and stop lines. Solid vector
// lettering avoids canvas uploads, external textures and a material per sign.
function batch(scene: Scene, name: string, panels: Map<string, Panel>, material: StandardMaterial) {
  const mesh = new Mesh(name, scene), data = new VertexData();
  const positions: number[] = [], indices: number[] = [], normals: number[] = [], colors: number[] = [];
  for (const [hex, panel] of panels) {
    const part = panel.geometry(), offset = positions.length / 3;
    const c = Color3.FromHexString(hex);
    for (const index of part.indices!) indices.push(offset + index);
    positions.push(...part.positions!);
    normals.push(...part.normals!);
    for (let i = 0; i < part.positions!.length; i += 3) colors.push(c.r, c.g, c.b, 1);
  }
  Object.assign(data, { positions, indices, normals, colors });
  data.applyToMesh(mesh);
  mesh.material = material;
  mesh.isPickable = false;
  mesh.metadata = { simulatedTraffic: true, depthCaster: false };
  return mesh;
}

function stopWord(rect: (x: number, y: number, w: number, h: number) => void) {
  // Each cell is a 3 × 5 stroke grid, ordered left to right as seen by a driver.
  const letters = [
    ["111", "100", "111", "001", "111"],
    ["111", "010", "010", "010", "010"],
    ["111", "101", "101", "101", "111"],
    ["111", "101", "111", "100", "100"],
  ];
  for (const [i, rows] of letters.entries()) {
    for (const [row, bits] of rows.entries()) {
      for (const run of bits.matchAll(/1+/g)) {
        const col = i * 4 + run.index!;
        rect((col - 7.5) * 0.038, (1.5 - row) * 0.043, run[0].length * 0.038, 0.043);
      }
    }
  }
}

function addSign(sign: Sign, panel: (hex: string) => Panel) {
  const { signX: x, signZ: z, dx, dz, priority } = sign;
  const y = groundHeight(x, z), front: Point = [-dx, 0, -dz];
  const point = (right: number, up: number, depth: number): Point => [
    x - dz * right - dx * depth, y + 2.35 + up, z + dx * right - dz * depth,
  ];
  panel(steel).box([x - 0.034, y - 0.04, z - 0.034], [x + 0.034, y + 2.44, z + 0.034]);
  const count = priority === "main" ? 4 : priority === "yield" ? 3 : 8;
  const initial = priority === "stop" ? Math.PI / 8 : priority === "yield" ? -Math.PI / 2 : 0;
  const radius = priority === "yield" ? 0.56 : 0.47;
  const ring = (scale: number, depth: number) => Array.from({ length: count }, (_, i) => {
    const angle = initial + 2 * Math.PI * i / count;
    return point(Math.cos(angle) * radius * scale, Math.sin(angle) * radius * scale, depth);
  });
  const face = (hex: string, scale: number, depth: number, back = false) => {
    const rim = ring(scale, depth), normal: Point = back ? [dx, 0, dz] : front;
    for (let i = 2; i < count; i++) panel(hex).face(normal, rim[0], rim[i - 1], rim[i]);
    return rim;
  };
  const rear = face(steel, 1, 0.04, true), rim = face(black, 1, 0.066);
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const mid = (initial + (i + 0.5) * 2 * Math.PI / count);
    panel(steel).face([-dz * Math.cos(mid), Math.sin(mid), dx * Math.cos(mid)],
      rear[i], rim[i], rim[j], rear[j]);
  }
  face(white, 0.975, 0.069);
  if (priority === "main") {
    face(black, 0.78, 0.072);
    face("#ffcc24", 0.735, 0.075);
    return;
  }
  face(red, priority === "stop" ? 0.91 : 0.97, 0.072);
  if (priority === "yield") face(white, 0.675, 0.075);
  else stopWord((u, v, w, h) => {
    panel(white).face(front, point(u, v, 0.076), point(u + w, v, 0.076),
      point(u + w, v + h, 0.076), point(u, v + h, 0.076));
  });

  // Match the decision point in shared/traffic/routes. Drape the line over
  // the actual paved slope; do not generate or widen any road surface.
  const ground = (side: number, along: number): StreetPoint => [
    sign.x + (along - sign.setback) * dx - side * dz,
    sign.z + (along - sign.setback) * dz + side * dx,
  ];
  const paint = (points: StreetPoint[]) => {
    const data = drapeTriangles(points, points.length === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3],
      STREET_SURFACE_Y + 0.009);
    const vertex = (i: number) => data.positions.slice(i * 3, i * 3 + 3) as Point;
    for (let i = 0; i < data.indices.length; i += 3) {
      panel(white).face([0, 1, 0], vertex(data.indices[i]), vertex(data.indices[i + 1]), vertex(data.indices[i + 2]));
    }
  };
  const lo = sign.width < 5 ? -0.75 : 0.15, hi = sign.width / 2 - 0.18;
  if (priority === "stop") paint([ground(lo, -0.15), ground(hi, -0.15), ground(hi, 0.15), ground(lo, 0.15)]);
  else {
    const width = (hi - lo) / 5;
    for (let i = 0; i < 5; i++) {
      const centre = lo + (i + 0.5) * width;
      paint([ground(centre, -0.46), ground(centre - 0.4 * width, 0.1), ground(centre + 0.4 * width, 0.1)]);
    }
  }
}

export function createTrafficSignals(scene: Scene) {
  const material = new StandardMaterial("simulated traffic reflectors", scene);
  material.disableLighting = true;
  material.emissiveColor = Color3.White();
  material.specularColor = Color3.Black();
  const panels = new Map<string, Panel>();
  const panel = (hex: string) => {
    if (!panels.has(hex)) panels.set(hex, new Panel());
    return panels.get(hex)!;
  };
  for (const sign of TRAFFIC_SIGNS) addSign(sign, panel);
  const signs = batch(scene, "simulated-priority-signs", panels, material);
  signs.metadata.placement = "game-rule-not-surveyed";
  signs.metadata.roadSources = [...new Set(TRAFFIC_SIGNS.map(s => s.source))];
  signs.freezeWorldMatrix();

  // Match the existing budget hatchback lenses (parked-car-shell.ts).
  // Only small instanced faces light up, never another Babylon light.
  const brake = new Panel(), indicator = new Panel();
  for (const x of [-0.605, 0.605]) brake.face([0, 0, -1],
    [x - 0.12, 0.73, -1.771], [x + 0.12, 0.73, -1.771],
    [x + 0.12, 0.81, -1.771], [x - 0.12, 0.81, -1.771]);
  brake.face([0, 0, -1], [-0.26, 1.33, -1.101], [0.26, 1.33, -1.101],
    [0.26, 1.357, -1.07], [-0.26, 1.357, -1.07]);
  for (const [z, y] of [[-1.773, 0.653], [1.78, 0.778]]) {
    indicator.face([0, 0, z], [-0.07, y, z], [0.07, y, z], [0.07, y + 0.067, z], [-0.07, y + 0.067, z]);
  }
  const brakeSource = batch(scene, "traffic brake lamps", new Map([["#ff1407", brake]]), material);
  const turnSource = batch(scene, "traffic indicators", new Map([["#ffb20a", indicator]]), material);
  brakeSource.isVisible = turnSource.isVisible = false;
  return {
    signs,
    attach(root: TransformNode) {
      const rear = brakeSource.createInstance(root.name + ":brake");
      const blink = turnSource.createInstance(root.name + ":turn");
      rear.parent = blink.parent = root;
      rear.isPickable = blink.isPickable = false;
      rear.isVisible = blink.isVisible = false;
      return (car: TransitCar, now: number) => {
        rear.isVisible = !!car.braking;
        blink.isVisible = !!car.turn && now % 720 < 360;
        blink.position.x = -0.66 * (car.turn ?? 0);
      };
    },
    dispose() {
      signs.dispose();
      brakeSource.dispose();
      turnSource.dispose();
      material.dispose();
    },
  };
}
