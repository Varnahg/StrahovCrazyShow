import { STREET_FEATURES } from "../streets";

// Metric source: the project's 2026-10-10 OpenStreetMap extract, © OSM
// contributors (ODbL). Indices are in source order, not always travel order.
// Trim distances in metres are race design, not surveyed corner radii.
type Corner = { x: number; z: number; trim: number };

function road(way: number, index: number, trim: number): Corner {
  const feature = STREET_FEATURES.find(f => f.id === String(way));
  const point = feature?.points[index];
  if (feature?.kind !== "road" || !point) throw Error(`Missing course anchor ${way}[${index}]`);
  return { x: point[0], z: point[1], trim };
}

const olympijskaWest = road(8111286, 22, 23);
const olympijskaEast = road(8111286, 8, 14);

// The two temporary corridors follow the owner's sketch of 2026-12-29.
// They exist only on the race ribbon. No change to public roads, legal
// access or normal campus traffic is implied by using a service-road axis.
export const COURSE_CORNERS: readonly Corner[] = [
  // Start 40% along the northern straight, clear of the final turn and grid.
  {
    x: olympijskaWest.x * .6 + olympijskaEast.x * .4,
    z: olympijskaWest.z * .6 + olympijskaEast.z * .4,
    trim: 0,
  },
  olympijskaEast,
  road(8111286, 4, 14),
  road(8111286, 0, 20),
  // Eastern service passage and Chaloupeckého, then back on Jezdecká.
  road(754129157, 3, 17),
  road(754129155, 2, 16),
  // Adapt the 4.2 m service lane to the race width. The original chord
  // clips the corners of B10 and B12 (OSM 53929067, 53921168).
  { ...road(1258394352, 3, 16), z: 39 },
  { x: 304, z: 78, trim: 16 },
  road(1258394352, 0, 24),
  road(8111288, 18, 16),
  road(8111288, 14, 16),
  road(8111288, 12, 13),
  road(8111288, 5, 17),
  // Temporary cut between B1 and B2. Way 25920429 is a footpath, and
  // 1194949910 stops in the western car park. No through road is claimed.
  { x: -48, z: 127.6, trim: 23 },
  { x: -53, z: 14, trim: 27 },
  road(155743949, 0, 21),
  // Vaníčkova, Atletická and Zátopkova. Smooth through the stadium bends.
  road(8111218, 23, 23),
  road(124071290, 5, 10),
  road(124071290, 8, 11),
  road(1561361284, 2, 18),
  road(32843662, 12, 24),
  road(32843662, 9, 23),
  road(320586078, 0, 17),
  road(320586078, 6, 20),
  road(320586078, 10, 22),
  // Temporary northern stadium link. The sketch continues north beyond
  // the end of 320586078; 8111262 bends south to a different entrance.
  { x: -473, z: -225, trim: 32 },
  road(8111262, 4, 23),
  road(8111218, 0, 25),
  road(8111218, 4, 20),
  road(8111218, 8, 13),
  olympijskaWest,
];
