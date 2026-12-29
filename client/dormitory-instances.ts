import "@babylonjs/core/Meshes/instancedMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import { CAD_B6_ENTRY, DORM_COPIES } from "../shared/cad-buildings";
import { cadLocalToWorld, type CadPlacement } from "../shared/cad-building-geometry";
import { entryForFacade } from "../shared/landmark-reality";
import type { Building } from "../shared/types";
import type { Batch, RealityEdge } from "./architecture-reality";
import { blockSixTemplate, dormitoryWalls, type Elevation, type WallSpan } from "./block-six-template";
import { attachWorldAssetNode, disposeEmptyWorldAssetRoots, getWorldAssetRoot } from "./world-asset-identity";

type MakeTexture = (scene: Scene, name: string, width: number, height: number,
  paint: (ctx: CanvasRenderingContext2D) => void) => Texture | null;
type Point = [number, number, number];
type MakeBatch = (name: string, material: StandardMaterial) => Batch;
type NumberedBuilding = { osmId: string; placement: CadPlacement };
const width = 2048, height = 1024, pixels = 22, storeysHeight = 18;
const blocks = [2, 3, 4, 5, 6, 7, 8, 9, 10];
const signX = (block: number) => 12 + blocks.indexOf(block) * 112;
const facadeSigns = { width, height, top: 852 };
const cadSigns = { width: 1024, height: 256, top: 56 };
const uv = (x0: number, y0: number, x1: number, y1: number) =>
  [x0 / width, 1 - y0 / height, x1 / width, 1 - y1 / height];

function paintNumbers(ctx: CanvasRenderingContext2D, top: number) {
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const block of blocks) {
    const x = signX(block);
    ctx.fillStyle = block === 4 || block === 7 ? "#175992" : "#70766e";
    ctx.fillRect(x - 6, top, 108, 144);
    ctx.fillStyle = "#f1f2e9";
    ctx.font = block === 10 ? "bold 78px Arial" : "bold 104px Arial";
    ctx.fillText(String(block), x + 48, top + 75);
  }
}

/** One scene-owned pair of maps. Both levels use the same CAD coordinates,
 * bronze frames, muted service heads and illustrative night mask. */
function createAtlas(scene: Scene, texture: MakeTexture) {
  const panels = blockSixTemplate();
  const origins = {} as Record<Elevation, [number, number]>;
  const rows: Elevation[][] = [
    ["east", "northHead", "northReturn", "southReturn", "rear"],
    ["west", "westHead", "north", "south", "reception"],
  ];
  rows.forEach((row, i) => {
    let x = 12;
    for (const face of row) {
      origins[face] = [x, 408 + 420 * i];
      x += Math.ceil(panels[face].width * pixels) + 20;
    }
  });
  const paint = (night: boolean) => (ctx: CanvasRenderingContext2D) => {
    // The daylight swatches and interpreted service panel joints come
    // from scripts/cad-buildings/b6_finishes.py, not sampled photo pixels.
    ctx.fillStyle = night ? "#000000" : "#9fa199";
    ctx.fillRect(0, 0, width, height);
    for (const row of rows) for (const face of row) {
      const [x, y] = origins[face], panel = panels[face];
      const w = panel.width * pixels, h = storeysHeight * pixels;
      if (!night) {
        const long = face === "east" || face === "west";
        ctx.fillStyle = long ? "#dcd9c8" : "#9da291";
        ctx.fillRect(x - 6, y - h - 6, w + 12, h + 12);
        if (!long) {
          ctx.fillStyle = "#b1b3a5";
          for (let u = 3 * pixels; u < w; u += 3 * pixels)
            ctx.fillRect(x + u, y - h, 0.012 * pixels, h);
          for (let v = 3 * pixels; v < h; v += 3 * pixels)
            ctx.fillRect(x, y - v, w, 0.012 * pixels);
        }
        ctx.fillStyle = "#747e74";
        ctx.fillRect(x - 6, y - 0.36 * pixels, w + 12, 0.36 * pixels + 6);
        ctx.fillStyle = "#b1b4a9";
        ctx.fillRect(x - 6, y - h, w + 12, 0.11 * pixels);
      }
      panel.panes.forEach((pane, i) => {
        const left = x + pane.left * pixels, top = y - pane.head * pixels;
        const w = (pane.right - pane.left) * pixels, h = (pane.head - pane.sill) * pixels;
        const room = pane.right - pane.left > 1.8;
        const lit = room && (i * 43 + x) % 101 < 30;
        if (night && !lit) return;
        if (!night) {
          ctx.fillStyle = "#5c4731";
          ctx.fillRect(left, top, w, h);
          ctx.fillStyle = "#bcc0b5";
          ctx.fillRect(left - 1, top + h, w + 2, 1.5);
        }
        const panes = room ? 4 : w > 26 ? 3 : 1;
        const pitch = (w - 1.5) / panes;
        ctx.fillStyle = night ? "#d9b782" : ["#627b82", "#8c9996", "#748784"][i % 3];
        for (let j = 0; j < panes; j++)
          ctx.fillRect(left + 1.5 + j * pitch, top + 1.5, pitch - 1.5, h - 3);
        if (!night && room && i % 3 === 1) {
          ctx.fillStyle = "rgba(214,211,183,0.5)";
          for (let line = 2; line < h * 0.6; line += 2)
            ctx.fillRect(left + 1.5, top + line, w - 3, 1);
        }
      });
    }
    if (!night) paintNumbers(ctx, facadeSigns.top);
  };
  const material = new StandardMaterial("reality B6 exterior atlas", scene);
  material.diffuseTexture = texture(scene, "B6 shared facades", width, height, paint(false));
  material.emissiveTexture = texture(scene, "B6 simulated windows", width, height, paint(true));
  if (material.emissiveTexture) material.emissiveTexture.level = 0;
  material.useEmissiveAsIllumination = true;
  material.metadata = { nightWindows: true, simulatedOccupancy: true, templateBlock: 6 };
  const windows = Object.values(panels).reduce((sum, p) => sum + p.panes.length, 0);
  return { material, panels, origins, windows };
}

type Atlas = ReturnType<typeof createAtlas>;
const neutral = uv(1800, 970, 1840, 900);

function drawWall(target: Batch, wall: WallSpan, atlas: Atlas, base: number, near: boolean) {
  const { edge, face, from, to, start, end, shared } = wall;
  const scale = (end - start) / (to - from);
  const [x, y] = face ? atlas.origins[face] : [0, 0];
  const point = (u: number, v: number, inset = 0): Point => {
    if (shared) return [u - from, v, inset];
    const distance = start + (u - from) * scale;
    return [edge.a[0] + edge.tx * distance - edge.nx * inset, base + v,
      edge.a[1] + edge.tz * distance - edge.nz * inset];
  };
  const normal: Point = shared ? [0, 0, -1] : [edge.nx, 0, edge.nz];
  const rect = (a: number, b: number, low: number, high: number, depth = 0) => {
    if (b - a < 1e-6 || high - low < 1e-6) return;
    target.quad(point(a, low, depth), point(b, low, depth), point(b, high, depth), point(a, high, depth),
      normal, face ? uv(x + a * pixels, y - low * pixels, x + b * pixels, y - high * pixels) : neutral);
  };
  if (!near || !face) {
    rect(from, to, 0, storeysHeight);
    return;
  }
  // Keep the original painted pane flush where it straddles an OSM bend.
  // Everywhere else the reveal replaces the wall, with no second backing.
  const panes = atlas.panels[face].panes.filter(p => p.left >= from && p.right <= to);
  const depth = 0.16, tx = shared ? 1 : edge.tx, tz = shared ? 0 : edge.tz;
  let bottom = 0;
  for (let i = 0; i < panes.length;) {
    const { sill, head } = panes[i];
    rect(from, to, bottom, sill);
    let cursor = from;
    while (i < panes.length && panes[i].sill === sill) {
      const { left, right } = panes[i++];
      rect(cursor, left, sill, head);
      rect(left, right, sill, head, depth);
      for (const u of [left, right]) {
        const sign = u === left ? 1 : -1;
        target.quad(point(u, sill), point(u, head), point(u, head, depth), point(u, sill, depth),
          [sign * tx, 0, sign * tz], neutral);
      }
      for (const v of [sill, head])
        target.quad(point(left, v), point(right, v), point(right, v, depth), point(left, v, depth),
          [0, v === sill ? 1 : -1, 0], neutral);
      cursor = right;
    }
    rect(cursor, to, sill, head);
    bottom = head;
  }
  rect(from, to, bottom, storeysHeight);
}

function addNumber(target: Batch, edge: Pick<RealityEdge, "a" | "tx" | "tz" | "nx" | "nz">,
  block: number, u: number, y: number, signs = facadeSigns) {
  const point = (d: number, h: number): Point =>
    [edge.a[0] + edge.tx * d + edge.nx * 0.025, h, edge.a[1] + edge.tz * d + edge.nz * 0.025];
  const x = signX(block), { width, height, top } = signs;
  // Looking at the building, the OSM tangent points to the viewer's left.
  target.quad(point(u - 0.6, y), point(u + 0.6, y), point(u + 0.6, y + 1.6), point(u - 0.6, y + 1.6),
    [edge.nx, 0, edge.nz], [(x + 96) / width, 1 - (top + 136) / height, x / width, 1 - (top + 8) / height]);
}

// b06:n04:wall:plaster, directly above the main entrance. Attach to the
// building's world root, outside the swappable near/far CAD containers.
function cadNumber(scene: Scene, root: TransformNode, asset: NumberedBuilding, block: number,
  createBatch: MakeBatch, material: StandardMaterial, signs: typeof facadeSigns) {
  const sign = createBatch("reality " + asset.osmId + " wall number " + block, material);
  const a = cadLocalToWorld({ x: 13.77, y: 0, z: 21.943 }, asset.placement);
  const b = cadLocalToWorld({ x: 8.243, y: 0, z: 22.621 }, asset.placement);
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  const tx = (b.x - a.x) / length, tz = (b.z - a.z) / length;
  addNumber(sign, { a: [a.x, a.z], tx, tz, nx: tz, nz: -tx }, block, length / 2, a.y + 9.8, signs);
  const mesh = sign.mesh(scene)!;
  mesh.metadata = { sourcePack: "architecture-reality", templateBlock: 6, block, wallNumber: block, lod: "both" };
  return attachWorldAssetNode(mesh, root);
}

export function createCadDormNumbers(scene: Scene, originalRoot: TransformNode, texture: MakeTexture,
  createBatch: MakeBatch) {
  const material = new StandardMaterial("reality CAD dormitory numbers", scene);
  material.diffuseTexture = texture(scene, "CAD dormitory numbers", cadSigns.width, cadSigns.height, ctx => {
    ctx.fillStyle = "#9fa199";
    ctx.fillRect(0, 0, cadSigns.width, cadSigns.height);
    paintNumbers(ctx, cadSigns.top);
  });
  const roots: TransformNode[] = [];
  const meshes = [cadNumber(scene, originalRoot, CAD_B6_ENTRY.building, 6, createBatch, material, cadSigns)];
  for (const asset of DORM_COPIES) {
    const root = getWorldAssetRoot(scene, asset.identity, asset.placement.translation);
    roots.push(root);
    meshes.push(cadNumber(scene, root, asset, asset.block, createBatch, material, cadSigns));
  }
  return {
    triangles: meshes.reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0),
    dispose() {
      for (const mesh of meshes) mesh.dispose();
      material.dispose(false, true);
      disposeEmptyWorldAssetRoots(roots);
    },
  };
}

export function createDormitoryInstances(scene: Scene, texture: MakeTexture,
  createBatch: MakeBatch) {
  let atlas: Atlas | undefined;
  const sources = new Map<string, Mesh>();
  const metrics = { templateBlock: 6, source: "shared/data/cad-buildings/b06.json",
    buildings: 0, sources: 0, instances: 0 };
  return {
    metrics,
    numberOriginal(root: TransformNode) {
      const b6 = CAD_B6_ENTRY.building;
      const maps = atlas ??= createAtlas(scene, texture);
      return cadNumber(scene, root, b6, 6, createBatch, maps.material, facadeSigns);
    },
    build(block: number | null | undefined, building: Building, edges: RealityEdge[], base: number, root: TransformNode,
      batch: (material: StandardMaterial, far: boolean) => Batch) {
      if (!block || block === 6 || !blocks.includes(block) || building.height !== storeysHeight) return;
      const { id } = building;
      const entry = edges.findIndex(e => entryForFacade(id, e.a, e.b));
      if (entry < 0) return;
      const maps = atlas ??= createAtlas(scene, texture);
      const plan = dormitoryWalls(maps.panels, edges, entry);
      if (!plan) return;
      const level = (lod: "near" | "far") => {
        const residual = batch(maps.material, lod === "far");
        const instances = [];
        for (const wall of plan.walls) {
          if (!wall.shared) {
            drawWall(residual, wall, maps, base, lod === "near");
            continue;
          }
          const key = lod + " " + wall.face;
          let source = sources.get(key);
          if (!source) {
            const part = createBatch("reality B6 template " + key, maps.material);
            drawWall(part, wall, maps, 0, lod === "near");
            source = part.mesh(scene)!;
            source.isVisible = false;
            source.metadata = { sourcePack: "architecture-reality", templateBlock: 6, lod, face: wall.face };
            sources.set(key, source);
            metrics.sources++;
          }
          const instance = source.createInstance("reality " + id + " " + key);
          const { edge, start } = wall;
          instance.position.set(edge.a[0] + start * edge.tx, base, edge.a[1] + start * edge.tz);
          instance.rotation.y = -Math.atan2(edge.tz, edge.tx);
          instance.scaling.x = (wall.end - start) / (wall.to - wall.from);
          instance.isPickable = false;
          instance.metadata = { ...source.metadata, block, sourceMeasured: false };
          instances.push(attachWorldAssetNode(instance, root));
          metrics.instances++;
        }
        addNumber(residual, plan.numberWall, block, plan.numberWall.length * 0.7, base + 8.5);
        addNumber(residual, plan.entry, block, plan.entry.length * 0.5, base + 6.1);
        return instances;
      };
      metrics.buildings++;
      return { near: level("near"), far: level("far"), windows: maps.windows, material: maps.material };
    },
    dispose() {
      for (const source of sources.values()) source.dispose();
      sources.clear();
      atlas?.material.dispose(false, true);
      atlas = undefined;
    },
  };
}
