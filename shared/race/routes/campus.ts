import { STREET_FEATURES } from "../../streets";
import type { TrackCorner } from "../track";

// Project OSM extract, 2026-10-10, © OpenStreetMap contributors (ODbL).
// Indices follow the way, regardless of race direction. Lateral adjustments
// and tangent lengths are race design in metres, not surveyed road geometry.
function road(way: number, index: number, trim: number, dx = 0, dz = 0): TrackCorner {
  const feature = STREET_FEATURES.find(f => f.id === String(way));
  const point = feature?.points[index];
  if (!point || feature?.kind !== "road") throw Error(`Missing course anchor ${way}[${index}]`);
  return { x: point[0] + dx, z: point[1] + dz, trim };
}

function grid(a: TrackCorner, b: TrackCorner, fraction: number): TrackCorner {
  return { x: a.x + (b.x - a.x) * fraction, z: a.z + (b.z - a.z) * fraction, trim: 0 };
}

// Vaníčkova via the marked crossing, between its two posts.
const northWest = road(8111218, 13, 10);
const westStraight = road(8111218, 14, 8);
const westApproach = road(8111218, 18, 4.5, -2.5, -6);
const westExit = road(8111218, 18, 4.5, 2.5, 6);
const west = [westApproach, westExit, road(8111218, 19, 9)];
const southWest = road(8111218, 20, 9, -.6, -2.2);
const olympijska = [
  road(8111286, 8, 12),
  road(8111286, 5, 7),
  road(8111286, 4, 6),
  road(8111286, 0, 15),
];
const jezdecka = road(8111288, 5, 16);
const junction = road(8111288, 12, 12);
// The race visit folds bollard 4002100657 only on the two routes using
// this service road. Keep left of the waste container at its northern end.
const central = road(25920428, 5, 9);
const courtJunction = road(754129156, 0, 12, -.7);
const courtNW = road(754129158, 1, 13, 2);
const courtSW = road(754129158, 0, 13, 1);
const courtNE = road(754129157, 2, 13);
const courtSE = road(754129157, 3, 13);
const eastEntry = { ...courtSE, trim: 6 };
const eastStraight = road(8111288, 18, 14);
const eastBend = road(8111288, 14, 14);
const eastSide = [
  eastEntry,
  road(754129155, 3, 2.5, 0, -.7), // clear the bench at node 13630372585
  // Place both tangents across the dogleg so the inside rail stays
  // continuous on the bend north of tree 13630372586.
  road(754129155, 2, 4.2, -2.6, 1.5),
  road(41833870, 2, 7.8, 1.97, .42),
  road(41833870, 1, 9),
  road(1258394352, 3, 10),
  road(1258394352, 0, 10.5, 1.5, .3),
  eastStraight,
];

export const PERIMETER = [
  grid(junction, jezdecka, .5),
  jezdecka, southWest, ...west.slice().reverse(), westStraight, northWest,
  ...olympijska, courtNE, ...eastSide, eastBend, junction,
];

export const WEST = [
  grid(northWest, westStraight, .6), westStraight,
  ...west, southWest, jezdecka, { ...junction, trim: 11 }, central,
  courtJunction, courtSW, courtNW, ...olympijska.slice().reverse(), northWest,
];

export const EAST = [
  grid(eastBend, eastStraight, .45),
  ...eastSide.slice().reverse(), courtNE, courtNW, courtSW,
  courtJunction, central, junction, eastBend,
];

export const COURT = [
  grid(courtNW, courtNE, .5), courtNE, courtSE, courtSW, courtNW,
];
