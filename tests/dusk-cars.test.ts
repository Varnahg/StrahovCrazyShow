import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Ray } from "@babylonjs/core/Culling/ray";
import { VEHICLES, type VehicleModel } from "../shared/vehicle-models";
import { coachwork, lampPatches, paintMaterial, shell } from "../client/vehicle-body";
import { Finish } from "../client/vehicle-finish";

// Roles and geometry of the original near lamps at 6b96c94a, in micrometres
// so last-bit differences in trig functions do not pin a particular CPU.
const originals = {
  octavia:"9f1d6bbe89c66c77893f69b3a21ca5b36db283692a1b5ad9d100e9f0b223887e",
  m5:"a89a787b16392c2576d7139730fc1213873882a97f6b907b2ad0dc158aa7cce5",
  ranger:"2bd76e41c14d2ef87dcb1800231be0c35c8186475958af5ab890a1b4133f9350",
};

function fixture(t:TestContext,m:VehicleModel) {
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>{scene.dispose();engine.dispose();});
  const body=shell(m,false).mesh(scene,"test shell",paintMaterial(scene,"test enamel"));
  body.computeWorldMatrix(true);
  const k=coachwork(m);
  function fascia(x:number,v:number,sign:number) {
    const height=m.height*k.belt+k.slope*(sign>0?k.screen:k.rear)-(sign>0?k.nose:k.tail);
    const y=m.clearance+(height-m.clearance)*v;
    const hit=new Ray(new Vector3(x*m.width/2,y,4*sign),new Vector3(0,0,-sign)).intersectsMesh(body);
    const uv=hit.getTextureCoordinates();
    assert.ok(uv,m.name+" missing fascia");
    return Math.floor(uv.x*4)+4*Math.floor(uv.y*2);
  }
  const side=(s:number,y:number,z:number)=>
    new Ray(new Vector3(3*s,y,z),new Vector3(-s,0,0)).intersectsMesh(body).pickedPoint;
  return {fascia,side};
}

for(const id of ["octavia","m5","ranger"] as const) {
  test(id+" exposes its own front, flanks and tail with unchanged lamp coordinates",t=>{
    const m=VEHICLES[id],{fascia,side}=fixture(t,m);
    const lamps=JSON.stringify(lampPatches(m),(_key,v)=>typeof v==="number"?Math.round(v*1e6):v);
    assert.equal(createHash("sha256").update(lamps).digest("hex"),originals[id]);
    for(const s of [-1,1]) {
      const sill=side(s,m.clearance+.036,0)!;
      assert.ok(s*sill.x>m.width/2-.032,"step or rocker missing");
      if(id==="octavia") {
        assert.equal(fascia(s*.727,.262,1),Finish.Lens,"RS fog strip");
        assert.equal(fascia(s*.19,.298,-1),Finish.Lens,"continuous rear reflector");
        for(const z of [-.87,-.25,0,.4,.87]){
          const skin=side(s,.29,z)!;
          assert.ok(skin.x*s<.872+(.29-.49)*.104,"outside trim obscures the race stripes");
        }
      } else if(id==="m5") {
        assert.equal(fascia(s*.52,.244,1),Finish.Enamel,"painted intake divider");
        assert.equal(fascia(s*.34,.51,-1),Finish.Trim,"plate recess");
        assert.ok(s*side(s,m.clearance+.11,0)!.x>m.width/2-.06,"high shoulder of sill");
      } else {
        assert.equal(fascia(s*.727,.262,1),Finish.Lens,"bumper driving lamp");
        assert.equal(fascia(s*.42,.97,-1),Finish.Trim,"tailgate cap");
        assert.equal(side(s,1.42,-1.13),null,"open sport bar");
        assert.ok(s*side(s,1.42,-1.32)!.x>.77,"outer support");
        assert.ok(s*side(s,1.66,-1.079)!.x>.71,"upper support");
      }
    }
  });
}

test("the upright Ranger B-post connects continuously to both side panes",t=>{
  const {side}=fixture(t,VEHICLES.ranger);
  for(const s of [-1,1])for(const h of [1.32,1.49,1.61,1.695]){
    for(let i=-16;i<=16;i++) {
      const z=.037+i*.009;
      const flank=side(s,h,z);
      assert.ok(flank&&flank.x*s>.66,"daylight gap at "+[s,h,z]);
    }
  }
});
