import { CAD_BUILDINGS } from "../shared/cad-buildings";
import type { RealityEdge } from "./architecture-reality";

// CAD 2005, B6 N01–N06. B6's local +X points west, +Z north. These are the
// slab corners of N02 (metres), in the order of the outward OSM wall runs.
// The two returns belong to the projecting staircase heads. No door, floor
// mesh, collision or interior is copied out of the original building.
const spans = {
  westHead: [22.671, 35.006],
  northHead: [8.011, 1.511],
  northReturn: [35.006, 32.781],
  north: [1.511, -8.724],
  east: [32.906, -34.914],
  southReturn: [-34.914, -32.688],
  south: [-2.159, 8.061],
  west: [-32.814, 15.021],
  reception: [15.98, 21.68],
  rear: [8.061, 14.266],
} as const;

export type Elevation = keyof typeof spans;
export type Pane = { left: number; right: number; sill: number; head: number };
export type Panel = { width: number; panes: Pane[] };
export type BlockSixTemplate = Record<Elevation, Panel>;

/** Match the planes of the CAD glazing, including the oblique rear window
 * above the reception. The CAD exporter uses one eight-corner solid per pane. */
export function blockSixTemplate(): BlockSixTemplate {
  const b6 = CAD_BUILDINGS.find(asset => asset.id === "b06")!;
  const panels = Object.fromEntries(Object.entries(spans).map(([name, [a, b]]) =>
    [name, { width: Math.abs(b - a), panes: [] as Pane[] }])) as BlockSixTemplate;
  for (const part of b6.model.parts) {
    if (part.role !== "window-glass" || !/^n0[1-6]$/.test(part.floor)) continue;
    const p = part.positions;
    if (p.length % 24) throw new Error("Neznámý formát oken B6.");
    for (let first = 0; first < p.length; first += 24) {
      let x0 = Infinity, z0 = Infinity, sill = Infinity;
      let x1 = -Infinity, z1 = -Infinity, head = -Infinity;
      for (let i = first; i < first + 24; i += 3) {
        x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
        z0 = Math.min(z0, p[i + 2]); z1 = Math.max(z1, p[i + 2]);
        sill = Math.min(sill, p[i + 1]); head = Math.max(head, p[i + 1]);
      }
      const alongZ = x1 - x0 < 0.01;
      let face: Elevation;
      if (alongZ) {
        if (x0 < -8) face = "east";
        else if (x0 < 0) face = "southReturn";
        else if (x0 < 2) face = "northReturn";
        else if (x0 > 13) face = "reception";
        else face = z0 > 22 ? "westHead" : "west";
      } else if (z1 - z0 > 0.01) face = "rear";
      else face = z0 > 34 ? "northHead" : z0 > 0 ? "north" : "south";
      const [a, b] = spans[face], [low, high] = alongZ ? [z0, z1] : [x0, x1];
      const left = a < b ? low - a : a - high, right = a < b ? high - a : a - low;
      if (!(left >= 0 && right <= panels[face].width && right > left && head > sill))
        throw new Error("Okno B6 leží mimo fasádu " + face);
      // Drape of the shared northern heads peaks at +1.170 m on B8.
      // Keep at least 0.18 m above grade without moving the CAD lintels.
      if (sill < 1 && (face === "westHead" || face === "northHead" ||
          face === "northReturn")) sill = 1.35;
      panels[face].panes.push({ left, right, sill, head });
    }
  }
  for (const panel of Object.values(panels))
    panel.panes.sort((a, b) => a.sill - b.sill || a.left - b.left);
  return panels;
}

export type WallSpan = {
  edge: RealityEdge;
  face?: Elevation;
  /** Distance on the real wall, followed by the corresponding CAD interval. */
  start: number;
  end: number;
  from: number;
  to: number;
  shared: boolean;
};

/** Walk clockwise from the north-facing entrance of the western reception.
 * The long walls vary in the number and positions of their OSM vertices.
 * A common uninterrupted section is instanced, the remainder is clipped to
 * each actual edge, including the small offsets at the end of B2/B3/B5. */
export function dormitoryWalls(template: BlockSixTemplate, edges: RealityEdge[], entrance: number) {
  if (entrance < 0) return;
  const ordered = edges.slice(entrance).concat(edges.slice(0, entrance));
  const east = ordered.findIndex(e => e.nx > 0.9 && e.length > 35);
  const south = ordered.findIndex(e => e.nz > 0.9 && e.length > 6);
  const back = ordered.findIndex((e, i) => i > south + 2 && e.nz > 0.9 && e.length > 5);
  const side = ordered.findIndex((e, i) => i > back && e.nx < -0.9 && e.length > 5);
  if (east < 5 || south <= east || back <= south + 3 || side < 0 ||
      ordered[1].nx > -0.9 || ordered[2].nz > -0.9 || ordered[4].nz > -0.9 ||
      ordered[south + 2].nz < 0.9 || ordered.some(e => e.tx * e.nz - e.tz * e.nx > 0)) return;
  const walls: WallSpan[] = [];
  const assigned = new Set<RealityEdge>();
  const assign = (face: Elevation, run: RealityEdge[], sharedFrom = 0, sharedTo = template[face].width) => {
    const scale = run.reduce((sum, e) => sum + e.length, 0) / template[face].width;
    let distance = 0;
    for (const edge of run) {
      assigned.add(edge);
      const low = distance / scale, high = (distance + edge.length) / scale;
      const cuts = [low, ...[sharedFrom, sharedTo].filter(u => u > low + 1e-6 && u < high - 1e-6), high];
      for (let i = 1; i < cuts.length; i++) {
        const from = cuts[i - 1], to = cuts[i];
        walls.push({ edge, face, from, to,
          start: i === 1 ? 0 : from * scale - distance,
          end: i === cuts.length - 1 ? edge.length : to * scale - distance,
          // Small returns share the atlas but stay in the building's one
          // residual batch. An extra source per return costs another draw.
          shared: template[face].width >= 10 &&
            Math.abs(from - sharedFrom) < 1e-6 && Math.abs(to - sharedTo) < 1e-6 });
      }
      distance += edge.length;
    }
  };
  assign("westHead", [ordered[1]]);
  assign("northHead", [ordered[2]]);
  assign("northReturn", [ordered[3]]);
  assign("north", [ordered[4]]);
  // Split in the solid piers between the CAD window groups.
  assign("east", ordered.slice(east, south).filter(e => e.nx > 0.9), 0, 40.45);
  assign("southReturn", [ordered[south + 1]]);
  assign("south", [ordered[south + 2]]);
  assign("west", ordered.slice(south + 3, back).filter(e => e.nx < -0.9 && e.length > 1), 10.36);
  assign("rear", [ordered[back]]);
  assign("reception", [ordered[side]]);
  for (const edge of ordered) if (!assigned.has(edge))
    walls.push({ edge, start: 0, end: edge.length, from: 0, to: edge.length, shared: false });
  return { walls, entry: ordered[0], numberWall: ordered[4] };
}
