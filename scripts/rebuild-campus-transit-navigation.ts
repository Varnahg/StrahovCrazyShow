/** Rebuild public demo passenger approaches from the current walking graph and
 * the same north-facing entrances used by rendering and physics. */
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { CAD_B6_ENTRY } from "../shared/cad-buildings";
import { COMMON_DORM_ENTRANCES } from "../shared/landmark-reality";
import { findCampusWalkRoute } from "../shared/campus-routes";
import TRANSIT_FEED from "../shared/data/transit.json";
import { copyPassengerEntrances } from "../shared/transit-entrances";
import { BUILDINGS } from "../shared/world";
import {B6_ENTRY_PAVING,type StreetPoint} from "../shared/streets";

const outputArg = process.argv.indexOf("--output");
const output =
  outputArg >= 0
    ? process.argv[outputArg + 1]
    : "shared/data/transit-navigation.json";
if (!output) throw new Error("Missing --output filename");
const files = [
  "shared/data/map.json",
  "shared/world.ts",
  "shared/data/building-catalog.json",
  "shared/data/streets.json",
  "shared/streets.ts",
  "shared/data/b6-entry-paving.json",
  "shared/campus-routes.ts",
  "shared/data/terrain-grid.json",
  "shared/data/reality-ground.json",
  "shared/terrain.ts",
  "shared/cad-buildings.ts",
  "shared/cad-building-geometry.ts",
  "shared/terrain-cutouts.ts",
  "shared/data/cad-buildings/b01.json",
  "shared/data/cad-buildings/b01-site.json",
  "shared/data/cad-buildings/b06.json",
  "shared/data/cad-buildings/b06-site.json",
  "shared/data/cad-buildings/b01-entry-grade.json",
  "shared/data/cad-buildings/b06-entry-grade.json",
  "shared/data/cad-buildings/photo-alignment.json",
  "shared/terrain-patches.ts",
  "shared/data/north-court-terrain-patch.json",
  "shared/data/north-court-style.json",
  "shared/campus-exterior.ts",
  "shared/b6-interior.ts",
  "shared/b6-stairs.ts",
  "shared/b6-entry.ts",
  "shared/b6-facade-plan.ts",
  "shared/landmark-reality.ts",
  "shared/stadium-exterior.ts",
  "shared/transit.ts",
  "shared/terrain-entities.ts",
  "shared/quaternion.ts",
  "shared/data/transit.json",
  "shared/dorm-placements.ts",
  "shared/dorm-mode.ts",
  "shared/dorm-access.ts",
  "shared/data/campus-coverage.json",
  "shared/cad-doors.ts",
  "shared/transit-entrances.ts",
  "scripts/rebuild-campus-transit-navigation.ts",
];
const hashes = Object.fromEntries(
  await Promise.all(
    files.map(async (f) => [
      f,
      createHash("sha256")
        .update(await readFile(f))
        .digest("hex"),
    ]),
  ),
);

function bake(copies: boolean) {
  const placed = copies ? copyPassengerEntrances() : [];
  const entries = [
    // Keep destination order stable: the passenger's seeded choice indexes this array.
    ...COMMON_DORM_ENTRANCES.map(mapped => {
      const copy = placed.find(p => p.buildingId === mapped.buildingId);
      if (copies && !copy) throw Error("Missing CAD entrance for " + mapped.buildingId);
      return copy ? {...copy, native:copy} : {...mapped, native:undefined};
    }),
    {block:6, buildingId:"53929071", x:CAD_B6_ENTRY.x, z:CAD_B6_ENTRY.z,
      nx:CAD_B6_ENTRY.nx, nz:CAD_B6_ENTRY.nz, native:CAD_B6_ENTRY},
  ];
  if (new Set(entries.map(e=>e.buildingId)).size !== 9) throw Error("Expected nine distinct destinations");
  const destinations = entries.map(e => {
    // At 0.52 m from the copied B5 door the passenger would already be
    // inside the OSM footprint. 0.90 m remains on the upper landing.
    const inset = copies && e.block !== 6 ? 0.90 : 0.52;
    return {
      buildingId:e.buildingId,
      name:BUILDINGS.find(b=>b.id===e.buildingId)?.name ?? `Blok ${e.block}`,
      threshold:[e.x+e.nx*inset,e.z+e.nz*inset].map(n=>Math.round(n*1000)/1000),
      entranceConfidence:e.block===6 ? "CAD2005-native-entry-IPR2023-rigid-placement"
        : copies ? "CAD2005-B6-replica-OSM-rigid-placement" : "north-OSM-projection-official-photo-typology",
      source:"https://www.openstreetmap.org/way/" + e.buildingId,
    };
  });
  const journeys = [];
  for (const [stopId,stop] of Object.entries(TRANSIT_FEED.stops)) {
    if (stop.name !== "Koleje Strahov") continue;
    for (const [i,e] of entries.entries()) {
      // Only B6 has this photo-informed connector. Copies approach their own
      // lower landing via the public pedestrian graph.
      const paving = e.block===6 ? B6_ENTRY_PAVING.points.map(p=>[p[0],p[1]] as StreetPoint) : undefined;
      const approach: StreetPoint = paving?.[0] ?? ("approach" in e ? e.approach
        : [e.x+e.nx*4.45,e.z+e.nz*4.45]);
      const route = findCampusWalkRoute([stop.x,stop.z],approach,10);
      if (!route) throw Error(`No public pedestrian approach for ${stopId} / B${e.block} in copies=${copies}`);
      const points: StreetPoint[] = route.points.map(p=>[...p]);
      const append = (point: StreetPoint) => {
        const last = points.at(-1)!;
        if (Math.hypot(last[0]-point[0],last[1]-point[1])>0.001) points.push(point);
      };
      for (const point of paving?.slice(1) ?? []) append(point);
      if (e.native) {
        append([e.native.start.x,e.native.start.z]);
        append([e.native.end.x,e.native.end.z]);
        append([e.x+e.nx*1.1,e.z+e.nz*1.1]);
      }
      append(destinations[i].threshold as StreetPoint);
      const length = points.slice(1).reduce((sum,p,j)=>
        sum+Math.hypot(p[0]-points[j][0],p[1]-points[j][1]),0);
      journeys.push({
        stopId,buildingId:e.buildingId,points,length,
        sourceWayIds:[...new Set(route.segments.flatMap(s=>s.featureId ? [s.featureId] : []))],
        startConnector:route.startConnector,endConnector:route.endConnector,
        ...(paving ? {interpretedConnectorId:B6_ENTRY_PAVING.id} : {}),
      });
    }
  }
  if (journeys.length !== 18) throw Error("Expected both stop approaches to every destination");
  return {destinations,journeys};
}

const legacy = bake(false), replicas = bake(true);
const data = {
  schemaVersion: 2,
  source: "OpenStreetMap walking way topology, source-informed native B6 entry paving, official B6 plan/panorama and ELSA entry typology",
  license: "ODbL-1.0",
  referenceAttribution:"© OpenStreetMap contributors · ODbL; datový podklad © IPR Praha · CC BY; © ČÚZK, upraveno · CC BY4.0. Metric native-entry adaptation is an interpretation, not a survey.",
  mapSha256: hashes["shared/data/map.json"],
  sourceHashes: hashes,
  sourceHashesScope:
    "Current pedestrian graph, destination entrances, terrain and court-height support, and passenger height sampling; not a complete game snapshot or proof of every transient obstruction.",
  clearance: 0.5,
  ...legacy,
  limitations:
    "North-facing doors; B6 follows native CAD stair fronts and measured model placement. Metric entrance dimensions are interpreted, not surveyed. Passengers stop on the landing; no full interior navigation.",
  skipped: [],
  dormCopies: {
    ...replicas,
    limitations:"B2–B5 and B7–B10 use rigid copies of B6 on their own mapped sites. Passengers stop on the upper landing. These are game placements, not surveyed entrances.",
  },
};
await writeFile(output, JSON.stringify(data) + "\n");
console.log(JSON.stringify({output, original:legacy.journeys.length, copies:replicas.journeys.length}));
