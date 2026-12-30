import assert from "node:assert/strict";
import test from "node:test";
import { Ray } from "@babylonjs/core/Culling/ray";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Material } from "@babylonjs/core/Materials/material";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { architectureEdges } from "../client/architecture-reality";
import { buildSignalCampus } from "../client/signal/campus";
import { SIGNAL_MAPS, signalToWorld } from "../shared/signal/maps";
import { LAMP_PLACEMENTS, STREET_COLLISIONS, streetSurfaceAt } from "../shared/streets";
import { buildingBaseHeight, groundHeight } from "../shared/terrain";
import { blockNumber, BUILDINGS, TREES } from "../shared/world";

for (const map of SIGNAL_MAPS) {
  test("night campus in world metres, closed blocks and continuous DMR: " + map.name, t => {
    const engine = new NullEngine(), scene = new Scene(engine);
    t.after(() => { scene.dispose(); engine.dispose(); });
    scene.useRightHandedSystem = true;
    const sentinel = new Mesh("existing scene object",scene);
    const mat = new StandardMaterial("outside campus",scene);
    sentinel.material = mat;
    const camera = scene.activeCamera;
    buildSignalCampus(scene,map);
    assert.equal(scene.lights.length,0);
    assert.equal(scene.activeCamera,camera);
    assert.equal(scene.cameras.length,0);
    assert.equal(sentinel.receiveShadows,false);
    assert.equal(mat.emissiveColor.r,0);
    assert.ok(scene.meshes.slice(1).every(m => m.isEnabled() && m.material && m.getTotalIndices()>0));

    // Test actual rendered triangles, including the former CAD basement and
    // the local access grades. No camera movement or player simulation.
    const soil = scene.getMeshByName("signal:soil")!;
    assert.ok(soil.receiveShadows && soil.metadata.shadowCaster === false);
    const vertices = soil.getVerticesData("position")!, indices = soil.getIndices()!;
    let area = 0;
    for (let i=0;i<indices.length;i+=3) {
      const a = indices[i]*3, b = indices[i+1]*3, c = indices[i+2]*3;
      area += ((vertices[b]-vertices[a])*(vertices[c+2]-vertices[a+2]) -
        (vertices[b+2]-vertices[a+2])*(vertices[c]-vertices[a]))/2;
    }
    const extents = soil.getBoundingInfo().boundingBox.extendSizeWorld;
    assert.ok(extents.x > map.halfSize && extents.z > map.halfSize);
    assert.ok(Math.abs(area-4*extents.x*extents.z)<.01, "continuous terrain area "+area);
    const probe = (x:number,z:number) => new Ray(new Vector3(x,40,z),Vector3.Down(),80);
    for (const local of [map.collector,...map.spawns,...map.notes,{x:0,z:0}]) {
      const {x,z} = signalToWorld(map,local);
      const hit = probe(x,z).intersectsMesh(soil);
      assert.ok(hit.pickedPoint && Math.abs(hit.pickedPoint.y-groundHeight(x,z)) < .001,
        "DMR at "+x+","+z);
    }
    const pavement = scene.meshes.filter(m=>m.metadata?.kind==="joined-pavement");
    assert.ok(pavement.length>0);
    assert.ok(pavement.every(m=>m.metadata.shadowCaster===false && m.receiveShadows));
    const asphalt = pavement.find(m=>m.metadata.material==="asphalt")!;
    let streetHits = 0, streetSamples = 0;
    for (let x=map.origin.x-42;x<=map.origin.x+42;x+=7) {
      for (let z=map.origin.z-42;z<=map.origin.z+42;z+=7) {
        if (streetSurfaceAt(x,z)!=="asphalt") continue;
        streetSamples++;
        if (probe(x,z).intersectsMesh(asphalt).hit) streetHits++;
      }
    }
    assert.ok(streetSamples>0,"mapped road surface within the playable yard");
    assert.equal(streetHits,streetSamples,"asphalt coverage at mapped sample points");

    const numbers: number[] = [];
    for (const footprint of map.buildings) {
      const building = BUILDINGS.find(b=>b.id===footprint.id)!;
      const pieces = scene.meshes.filter(m=>m.metadata?.sourceId===footprint.id);
      const foundation = pieces.find(m=>m.metadata.buildingFoundation)!;
      const positions = foundation.getVerticesData("position")!;
      for (const p of footprint.points) {
        const {x,z} = signalToWorld(map,p);
        assert.ok(positions.some((px,i)=>i%3===0 && Math.hypot(x-px,z-positions[i+2])<.001),
          "foundation corner "+footprint.id);
      }
      const block = blockNumber(building.name);
      if (!block) continue;
      const walls = pieces.filter(m=>m.metadata.sourcePack==="architecture-reality" ||
        m.metadata.sourcePack==="signal-b6-exterior");
      assert.ok(walls.some(m=>m.receiveShadows && m.metadata.shadowCaster));
      assert.ok(walls.some(m=>m.material instanceof StandardMaterial &&
        m.material.metadata?.simulatedOccupancy && m.material.emissiveColor.r>.3),"lit rooms B"+block);
      const sign = pieces.find(m=>m.metadata.wallNumber===block)!;
      assert.ok(sign && pieces.some(m=>m.metadata.entrance), "number and entrance B"+block);
      assert.ok(sign.getBoundingInfo().boundingBox.extendSizeWorld.y>.7);
      numbers.push(block);
      const base = buildingBaseHeight(building.points);
      for (const edge of architectureEdges(building.points).filter(e=>e.length>10)) {
        const wall = new Vector3((edge.a[0]+edge.b[0])/2,base+6.23,(edge.a[1]+edge.b[1])/2);
        const n = new Vector3(edge.nx,0,edge.nz);
        const ray = new Ray(wall.add(n),n.negate(),1.3);
        assert.ok(walls.some(m=>ray.intersectsMesh(m).hit),"facade B"+block+" at "+wall);
      }
    }
    assert.deepEqual(numbers.sort((a,b)=>a-b), [2,3,4].map(n=>n+3*map.id));
    for (const solid of map.solids) {
      const {x,z} = signalToWorld(map,solid);
      if (solid.kind==="tree") {
        const trunk = scene.getMeshByName("signal:trunk "+solid.sourceId)!;
        assert.equal(trunk.metadata.trunkRadius,solid.w/2);
        const p = trunk.getVerticesData("position")!;
        assert.ok(Math.abs(Math.hypot(p[0]-x,p[2]-z)-solid.w/2)<.0001);
        assert.ok(Math.abs(p[1]+.17-groundHeight(x,z))<.0001);
      } else if (solid.kind==="artifact") {
        assert.ok(scene.meshes.some(m=>m.metadata?.artifactId===solid.sourceId));
      } else {
        const lamps = scene.getMeshByName("signal:mapped lamps")!;
        assert.ok(LAMP_PLACEMENTS.some(lamp=>lamps.metadata.lampIds.includes(lamp.id) &&
          solid.sourceId.startsWith("lamp:"+lamp.id+":") && Math.hypot(lamp.x-x,lamp.z-z)<.001));
        const box = STREET_COLLISIONS.find(c=>c.id===solid.sourceId)!;
        const p = lamps.getVerticesData("position")!;
        assert.equal(box.yaw,0);
        for (const dx of [-box.w/2,box.w/2]) for (const dy of [-box.h/2,box.h/2])
          for (const dz of [-box.d/2,box.d/2]) {
            assert.ok(p.some((px,i)=>i%3===0 && Math.hypot(
              px-box.x-dx,p[i+1]-box.y-dy,p[i+2]-box.z-dz)<.0001),
              "mapped lamp corner "+solid.sourceId);
          }
      }
    }
    for (const m of scene.meshes.filter(m=>m.metadata?.sourcePack==="signal-tree")) {
      assert.ok(TREES.some(tree=>tree.osmId===m.metadata.sourceId));
      if (m.name.startsWith("signal:leaves ")) {
        assert.ok(m.material instanceof StandardMaterial);
        assert.equal(m.material.transparencyMode,Material.MATERIAL_ALPHATEST);
        assert.equal(m.material.useAlphaFromDiffuseTexture,true);
      }
    }
    scene.dispose();
    assert.equal(engine.scenes.length,0);
    assert.ok(soil.isDisposed());
  });
}
