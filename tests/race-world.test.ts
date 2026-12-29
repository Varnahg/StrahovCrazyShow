import { test } from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { WorldVisit } from "../client/race/world-visit";
import { createDistantBuildings } from "../client/distant-buildings";

test("race visibility restores only previously active nodes and the exact original camera",t=>{
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(()=>engine.dispose());
  const camera = new UniversalCamera("follow",new Vector3(3,4,8),scene);
  const bridge = new TransformNode("world-asset:building:osm:way:49379059",scene);
  const others = [new Mesh("race-entry",scene),new Mesh("simulated-priority-signs",scene),bridge];
  const original = new Mesh("untouched",scene);
  const car = new TransformNode("parked",scene), player = new TransformNode("visitor",scene);
  const inactive = new TransformNode("hidden",scene);
  inactive.setEnabled(false);
  for(let i=0;i<3;i++){
    const session = new WorldVisit({ camera,canLook:()=>true,prepare(){},draw(){},
      isolate(hide){hide(car);hide(inactive);hide(player);hide(car);}
    });
    camera.position.set(-451,1,175);
    camera.fov = 1.1;
    player.dispose();
    assert.ok(!car.isEnabled() && others.every(o=>!o.isEnabled()));
    assert.ok(original.isEnabled());
    session.dispose();
    assert.ok(car.isEnabled() && others.every(o=>o.isEnabled()));
    assert.ok(!inactive.isEnabled() && player.isDisposed());
    assert.deepEqual(camera.position.asArray(),[3,4,8]);
    assert.equal(camera.fov,.8);
  }
});

test("the near covered road and its distant proxy open and close on the same visit",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>engine.dispose());
  const camera=new UniversalCamera("follow",new Vector3(-465,16,81),scene);
  const bridge=new TransformNode("world-asset:building:osm:way:49379059",scene);
  const far=createDistantBuildings(scene,camera);
  const original=far.subMeshes[0],count=original.indexCount;
  for(let round=0;round<2;round++){
    const visit=new WorldVisit({camera,isolate(){},canLook:()=>true,prepare(){},draw(){}});
    assert.ok(!bridge.isEnabled());
    assert.equal(far.subMeshes[0],original);
    assert.ok(original.indexStart>0 && original.indexCount>0);
    assert.equal(original.indexStart+original.indexCount,count);
    visit.dispose();
    assert.ok(bridge.isEnabled());
    assert.equal(original.indexStart,0);
    assert.equal(original.indexCount,count);
  }
});
