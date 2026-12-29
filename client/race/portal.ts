import type { Scene } from "@babylonjs/core/scene";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { RACE_ENTRY } from "../../shared/race/entry";
import { groundHeight } from "../../shared/terrain";

// A holographic checkpoint open on all sides. One scene-owned static draw,
// no light, shadow pass, timer, collision shape or additional texture.
export function racePortal(scene: Scene) {
  const mesh = new Mesh("race-entry", scene);
  const { x, z, radius } = RACE_ENTRY;
  mesh.position.set(x, groundHeight(x, z) + .11, z);
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const yellow = [1, .73, .02], white = [1, 1, 1], black = [.015, .02, .032];
  function quad(p: number[], color: number[]) {
    const i = positions.length / 3;
    positions.push(...p);
    for (let n = 0; n < 4; n++) colors.push(...color, 1);
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  for (let i = 0; i < 80; i++) {
    const a = i * Math.PI / 40, b = (i + 1) * Math.PI / 40;
    const edge = (v: number, r: number) => [Math.cos(v) * r, 0, Math.sin(v) * r];
    quad([...edge(a, radius), ...edge(b, radius), ...edge(b, radius - .17), ...edge(a, radius - .17)], i % 4 < 3 ? yellow : black);
  }
  function panel(t: number, y: number, w: number, h: number, color: number[]) {
    quad([0,y,t, 0,y+h,t, 0,y+h,t+w, 0,y,t+w], color);
  }
  for (const sign of [-1, 1]) {
    panel(sign * 3.64 - .12, .6, .24, 3.8, yellow);
    panel(sign * 3.64 - .36, -.3, .72, .9, black);
  }
  panel(-3.76, 4.4, 7.52, .2, yellow);
  for (let j = 0; j < 3; j++) for (let i = 0; i < 22; i++)
    panel(-3.52 + i * .32, 3.44 + j * .32, .32, .32, (i + j) % 2 ? white : black);
  const data = new VertexData();
  data.positions = positions;
  data.colors = colors;
  data.indices = indices;
  data.normals = new Array(positions.length).fill(0);
  VertexData.ComputeNormals(positions, indices, data.normals);
  data.applyToMesh(mesh);
  const material = new StandardMaterial("entry-flags", scene);
  material.backFaceCulling = false;
  material.disableLighting = true;
  material.emissiveColor = Color3.White();
  material.freeze();
  mesh.material = material;
  mesh.isPickable = false;
  mesh.freezeWorldMatrix();
  return mesh;
}
