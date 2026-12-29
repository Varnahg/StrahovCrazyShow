import type { CadPlacement } from "./cad-building-geometry";

// Rigid copies of B6, not surveyed interiors of these buildings. Six slab
// anchors per OSM outline (2026-10-10), entry foot on the source DMR.
// Recompute off-line with scripts/cad-buildings/dorm-placements.ts.
export const DORM_PLACEMENTS = [
  { id: "b02", block: 2, osmId: "53929060",
    placement: { translation: { x: -16.832143237, y: 0.964755401, z: 77.909568589 }, yaw: -3.120932353 } },
  { id: "b03", block: 3, osmId: "53929069",
    placement: { translation: { x: 35.347859032, y: -0.295911538, z: 76.726249213 }, yaw: -3.120889469 } },
  { id: "b04", block: 4, osmId: "53929057",
    placement: { translation: { x: 87.304435224, y: -1.786100022, z: 75.450689686 }, yaw: -3.122608342 } },
  { id: "b05", block: 5, osmId: "53929066",
    placement: { translation: { x: -45.357182273, y: 1.818267249, z: -53.980672138 }, yaw: -3.121671923 } },
  { id: "b07", block: 7, osmId: "53929068",
    placement: { translation: { x: 58.581462223, y: -0.74590265, z: -56.358783534 }, yaw: -3.115867279 } },
  { id: "b08", block: 8, osmId: "53929065",
    placement: { translation: { x: 165.211235365, y: -3.751147341, z: 88.773179686 }, yaw: -3.120078889 } },
  { id: "b09", block: 9, osmId: "53929062",
    placement: { translation: { x: 217.082727713, y: -4.836255632, z: 87.492101739 }, yaw: -3.123390362 } },
  { id: "b10", block: 10, osmId: "53929067",
    placement: { translation: { x: 268.989164811, y: -5.987733749, z: 86.220646232 }, yaw: -3.127858931 } },
] as const satisfies readonly {
  id: string;
  block: number;
  osmId: string;
  placement: CadPlacement;
}[];
