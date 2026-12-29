import test from "node:test";
import assert from "node:assert/strict";
import { TRANSIT_FEED, TRANSIT_NAVIGATION, sampleWalkingPath } from "../shared/transit";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode";
import { CAD_B6_ENTRY, DORM_COPIES, cadDoorPosition } from "../shared/cad-buildings";
import { cadLocalToWorld, cadWorldToLocal } from "../shared/cad-building-geometry";
import { STREET_FEATURES } from "../shared/streets";
import {
  auditNorthPassengerNavigation,
  northEntries,
  walkNorthEntranceApproaches,
  type NavigationAuditInput,
} from "./helpers/transit-route-audit";

test("passenger paths include every actual north-facing B2–10 destination and avoid source buildings and current fixed props", async () => {
  assert.equal(TRANSIT_NAVIGATION.schemaVersion, 2);
  assert.equal(TRANSIT_NAVIGATION.destinations.length, 9);
  assert.equal(TRANSIT_NAVIGATION.journeys.length, 18);
  for (const entry of northEntries())
    assert.deepEqual(
      TRANSIT_NAVIGATION.journeys
        .filter((j) => j.buildingId === entry.buildingId)
        .map((j) => j.stopId)
        .sort(),
      ["U981Z1P", "U981Z2P"],
    );
  for (const journey of (TRANSIT_NAVIGATION as NavigationAuditInput).journeys) {
    const stop = TRANSIT_FEED.stops[journey.stopId];
    assert(stop && stop.name === "Koleje Strahov");
    assert.deepEqual(journey.points[0], [stop.x, stop.z]);
    assert(
      Number.isFinite(journey.startConnector) && journey.startConnector! <= 10,
    );
    assert(
      Number.isFinite(journey.endConnector) && journey.endConnector! <= 10,
    );
    assert(journey.sourceWayIds && journey.sourceWayIds.length > 0);
    for (const id of journey.sourceWayIds) {
      const feature = STREET_FEATURES.find((f) => f.id === id);
      assert(feature, `Unknown passenger way ${id}`);
      assert.notEqual(feature.kind, "road");
    }
  }
  const result = await auditNorthPassengerNavigation(TRANSIT_NAVIGATION);
  assert.deepEqual(result.issues, []);
  assert(result.samples > 12000);
  console.log("North passenger route audit", result);
});

test("all nine north-facing passenger approaches climb actual shared stair colliders continuously and match NPC tread heights", async () => {
  const results = await walkNorthEntranceApproaches(TRANSIT_NAVIGATION);
  assert.equal(results.length, 9);
  console.log("North entrance KCC walks", results);
});

test("the selected route set follows every native flight from foot to upper landing", () => {
  const entries = northEntries();
  assert.equal(entries.filter(e=>e.treads).length, DORM_COPIES_ENABLED ? 9 : 1);
  for (const e of entries) {
    const copy = DORM_COPIES.find(c=>c.osmId===e.buildingId);
    for (const path of TRANSIT_NAVIGATION.journeys.filter(p=>p.buildingId===e.buildingId)) {
      const points = path.points as [number,number][];
      const end = sampleWalkingPath(points,path.length+1);
      assert.equal(end.atEntrance,true);
      assert(Math.abs(end.position.y-e.baseY-e.rise)<1e-6,`B${e.block} landing`);
      if (e.treads) {
        const upper = points.slice(-3);
        const landing = e.baseY + e.rise;
        // CAD has a sub-millimetre gap between the last step and the
        // upper landing. A sample there must never fall to the terrain.
        for (const mm of [0.03,0.10,0.29,0.32,0.35,0.50,1,2,10,20]) {
          const p = sampleWalkingPath(upper, mm/1000).position;
          assert(Math.abs(p.y-landing)<1e-6,`B${e.block} ${mm} mm past the riser: ${p.y} vs ${landing}`);
        }
        const flight = points.slice(-4);
        const length = Math.hypot(flight[1][0]-flight[0][0],flight[1][1]-flight[0][1]);
        const last = sampleWalkingPath(flight,length-0.001).position;
        assert(Math.abs(last.y-e.treads.at(-1)!.y)<1e-6);
        let previous = sampleWalkingPath(flight,0).position.y;
        const riser = e.rise / e.steps;
        for (let cm=1; cm<=Math.ceil((length+0.1)*100); cm++) {
          const current = sampleWalkingPath(flight,cm/100).position.y;
          assert(current>=previous-1e-6 && current-previous<=riser+1e-6,
            `B${e.block} discontinuity at ${cm} cm: ${previous} → ${current}`);
          previous = current;
        }
        assert(Math.abs(previous-landing)<1e-6);
      }
      if (!copy) continue;
      const door=cadDoorPosition(copy.id,CAD_B6_ENTRY.doorId)!;
      assert(Math.abs(Math.hypot(end.position.x-door.x,end.position.z-door.z)-e.inset)<0.001);
      const [foot,head]=[CAD_B6_ENTRY.start,CAD_B6_ENTRY.end].map(p=>
        cadLocalToWorld(cadWorldToLocal(p,CAD_B6_ENTRY.building.placement),copy.placement));
      assert.deepEqual(points.at(-4),[foot.x,foot.z]);
      assert.deepEqual(points.at(-3),[head.x,head.z]);
      const approach=points.at(-5)!;
      assert(Math.abs(Math.hypot(approach[0]-foot.x,approach[1]-foot.z)-1.10)<1e-6);
      assert(Math.abs((foot.x-approach[0])*(head.z-foot.z)-(foot.z-approach[1])*(head.x-foot.x))<1e-6);
    }
  }
});
