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
const straightGrade = (olympijskaEast.z - olympijskaWest.z) / (olympijskaEast.x - olympijskaWest.x);

// The two temporary corridors follow the owner's sketch of 2026-12-29.
// They use the existing ground, including unpaved sections. No change to public roads, legal
// access or normal campus traffic is implied by using a service-road axis.
export const COURSE_CORNERS: readonly Corner[] = [
  // Start 40% along the northern straight, clear of the final turn and grid.
  {
    x: olympijskaWest.x * .6 + olympijskaEast.x * .4,
    z: olympijskaWest.z * .6 + olympijskaEast.z * .4,
    trim: 0,
  },
  // Extend the same straight tangent through the bend at the east end.
  { x: 127, z: olympijskaEast.z + (127 - olympijskaEast.x) * straightGrade, trim: 13 },
  road(8111286, 4, 11),
  road(8111286, 0, 20),
  // Service ways 754129157/754129155. Pass north of tree 13630372586
  // and between the CAD corner of B10 and OSM buildings 53921163/53921168.
  { x: 197, z: 26, trim: 16 },
  { x: 228, z: 27, trim: 9 },
  { x: 246, z: 24, trim: 8 },
  { x: 277, z: 39, trim: 16 },
  { x: 304, z: 77, trim: 15 },
  road(1258394352, 0, 24),
  road(8111288, 18, 16),
  road(8111288, 14, 16),
  road(8111288, 12, 13),
  road(8111288, 5, 17),
  // Temporary cut between B1 and B2. Way 25920429 is a footpath, and
  // 1194949910 stops in the western car park. No through road is claimed.
  // Pass east of ipr-crown-059/051 and west of lamp 12012581920.
  { x: -44, z: 127.6, trim: 21 },
  { x: -45.3, z: 65, trim: 13 },
  { x: -53.6, z: 18, trim: 25 },
  // Cross Vaníčkova on the normal between the two posts of zebra 54283786.
  { x: -127.2, z: 14, trim: 19.2 },
  { x: -126, z: 37, trim: 3.6 },
  { x: -122.3, z: 48, trim: 6 },
  road(8111218, 19, 14),
  road(8111218, 23, 23),
  road(124071290, 5, 10),
  // Stay north of the stop pole U699Z3P and south of the grandstand.
  { x: -166, z: 235.5, trim: 10 },
  { x: -189, z: 235.6, trim: 10 },
  road(1561361284, 2, 18),
  road(32843662, 12, 24),
  { ...road(32843662, 11, 16), z: 229.1 },
  // Zátopkova between the closed gates 3271307274 and 11091253704,
  // below the first occupied level of 49379059 at covered way 1194949915.
  { x: -450, z: 214, trim: 22 },
  { x: -449, z: 172, trim: 14 },
  road(320586078, 5, 8),
  road(320586078, 8, 15),
  road(320586078, 10, 22),
  // Temporary northern stadium link. The sketch continues north beyond
  // the end of 320586078; 8111262 bends south to a different entrance.
  { x: -473, z: -225, trim: 20 },
  road(8111262, 5, 6),
  road(8111262, 4, 23),
  road(8111218, 0, 25),
  { x: -150, z: -231, trim: 15 },
  { x: -130, z: -211, trim: 12 },
  olympijskaWest,
];
