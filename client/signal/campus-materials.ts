import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import type { Scene } from "@babylonjs/core/scene";
import earcut from "earcut";
import { COMMON_DORM_ENTRANCES } from "../../shared/landmark-reality";
import { buildingBaseHeight, groundHeight } from "../../shared/terrain";
import type { Building } from "../../shared/types";
import { blockNumber } from "../../shared/world";
import { architectureEdges, Batch, planFacadeOpenings } from "../architecture-reality";
import { Parts, paint, rectUV, type P } from "./materials";

/** Reuse the authored room masks. Occupancy is simulated, fixed for the round. */
export function nightFacades(scene: Scene, firstMaterial: number) {
  for (const mat of scene.materials.slice(firstMaterial)) {
    if (!(mat instanceof StandardMaterial)) continue;
    if (mat.metadata?.nightWindows) {
      if (mat.emissiveTexture) mat.emissiveTexture.level = 0.79;
      else mat.emissiveColor.set(.64, .48, .26);
    } else if (mat.name.startsWith("reality wall sign ")) {
      mat.emissiveColor.set(.19, .23, .26);
    } else {
      // A restrained sky tint on the unlit faces. Keep the four existing
      // light slots free for the moon, sky, collector and shadowed torch.
      mat.emissiveColor.set(.038, .064, .084);
    }
  }
}

/** The normal B6 generator reserves its ground floor for the interior and
 * replaces the rotated OSM outline by an axis-aligned shell. Here the sealed
 * perimeter must coincide with the actual polygon used by signalClear. */
export function closedSix(scene: Scene, building: Building) {
  const y = buildingBaseHeight(building.points);
  const batch = (name: string) => new Batch("signal:B6 " + name,
    scene.getMaterialByName("reality " + name)!, true, false);
  const plaster = batch("aged pale plaster"), concrete = batch("board concrete");
  const frames = batch("brown timber frames"), sill = batch("pale aluminum sill");
  const glass = [batch("glass 0 0"), batch("glass 0 1"), batch("glass 1 0")];
  const roof = batch("flat weathered roof");
  for (const edge of architectureEdges(building.points)) {
    const { a, tx, tz, nx, nz, length } = edge;
    const point = (u: number, v: number, depth: number): P =>
      [a[0] + tx*u + nx*depth, y + v, a[1] + tz*u + nz*depth];
    function panel(target: Batch, u: number, v: number, w: number, h: number, d: number,
      uv = [1, 0, 0, 1]) {
      target.quad(point(u,v,d), point(u+w,v,d), point(u+w,v+h,d), point(u,v+h,d), [nx,0,nz], uv);
    }
    panel(edge.long ? plaster : concrete, 0, 0, length, building.height, 0,
      [0, 0, length / 3, building.height / 3]);
    panel(sill, 0, building.height - .12, length, .12, .035);
    for (const w of planFacadeOpenings(edge, building.height, "standard", 6)) {
      const {u, v, h, panes} = w;
      const seed = Math.floor((u * 73 + v * 41 + length * 13) % 101);
      const pane = glass[w.style === "room" && seed < 30 ? 1 : seed % 2 ? 0 : 2];
      panel(frames, u, v, w.w, h, .023);
      const width = (w.w - .08) / panes;
      for (let i = 0; i < panes; i++) {
        panel(pane, u + .06 + width*i, v + .055, width - .04, h - .11, .039,
          [1 - i/panes, 0, 1 - (i+1)/panes, 1]);
      }
      panel(sill, u - .04, v - .055, w.w + .08, .055, .075);
    }
  }
  const indices = earcut(building.points.flat());
  const vertex = (i: number): P => [building.points[i][0], y + building.height, building.points[i][1]];
  for (let i = 0; i < indices.length; i += 3) {
    const [a,b,c] = indices.slice(i,i+3).map(vertex);
    roof.triangle(a,b,c, [0,1,0], [a[0]/4,a[2]/4,b[0]/4,b[2]/4,c[0]/4,c[2]/4]);
  }
  for (const part of [plaster, concrete, roof, frames, sill, ...glass]) {
    const mesh = part.mesh(scene);
    if (mesh) mesh.metadata = { sourceId: building.id, sourcePack: "signal-b6-exterior",
      shadowCaster: part === plaster || part === concrete || part === roof };
  }
}

/** One high-contrast numeral per mapped reception. The coloured reveals
 * and larger type are game wayfinding, not a survey of the current paint. */
export function entrances(scene: Scene, buildings: Building[]) {
  const trim = paint(scene, "entry frames", .085);
  const signs = paint(scene, "block numerals", .38);
  if (typeof document !== "undefined") {
    const atlas = new DynamicTexture("signal:block atlas", {width: 768, height: 768}, scene, true);
    const ctx = atlas.getContext() as unknown as CanvasRenderingContext2D;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < 9; i++) {
      const x = (i % 3) * 256, y = Math.floor(i / 3) * 256;
      ctx.fillStyle = i === 6 ? "#902e26" : "#135581";
      ctx.fillRect(x, y, 256, 256);
      ctx.lineWidth = 6;
      ctx.strokeStyle = ctx.fillStyle = "#fff8de";
      ctx.strokeRect(x+12, y+12, 232, 232);
      ctx.font = "bold " + (i === 8 ? 184 : 218) + "px Arial";
      ctx.fillText(String(i + 2), x + 128, y + 139);
    }
    atlas.update(true);
    signs.diffuseTexture = atlas;
  }
  for (const b of buildings) {
    const n = blockNumber(b.name);
    if (!n || n < 2 || n > 10) continue;
    const entry = COMMON_DORM_ENTRANCES.find(e => e.buildingId === b.id);
    const north = architectureEdges(b.points).find(e =>
      e.nz < -.8 && e.length > 5 && e.length < 6.4);
    const portal = entry ?? (north && {
      x: (north.a[0] + north.b[0])/2, z: (north.a[1] + north.b[1])/2,
      nx: north.nx, nz: north.nz,
    });
    if (!portal) continue;
    const { x, z, nx, nz } = portal;
    const yaw = Math.atan2(nx, nz), base = groundHeight(x,z);
    const door = new Parts().at(x,z,yaw);
    const color = n === 8 ? 0xa73932 : n === 4 || n === 7 ? 0x226495 : 0x39716e;
    // Keep the passage sealed and the jambs inside the 25 cm collision margin.
    door.box(0,base+1.25,.074,2.38,2.72,.1,0x26373d);
    for (const side of [-1,1]) {
      door.box(side*1.25,base+1.26,.105,.18,2.8,.18,color);
      door.box(side*.565,base+1.43,.134,1.05,1.85,.018,0x849b98);
      door.box(side*.14,base+1.16,.166,.038,.51,.054,0xf2e5bf);
    }
    door.box(0,base+2.68,.112,2.75,.24,.21,color);
    door.box(0,base+2.91,.54,3.54,.15,1.2,0xa6a99d);
    const panel = new Parts().at(x,z,yaw);
    const col = (n-2) % 3, row = Math.floor((n-2)/3);
    const uv = rectUV.map(([u,v]): [number, number] => [(col+.01+u*.98)/3,(2-row+.01+v*.98)/3]);
    panel.face([[-.85,base+3.1,.19],[.85,base+3.1,.19],[.85,base+4.8,.19],[-.85,base+4.8,.19]],
      0xffffff,[0,0,1],0xffffff,uv);
    const frame = door.mesh(scene, "entrance B"+n, trim);
    frame.metadata = {sourceId:b.id, block:n, entrance:true};
    const sign = panel.mesh(scene, "number B"+n, signs);
    sign.metadata = {sourceId:b.id, wallNumber:n, shadowCaster:false};
  }
}
