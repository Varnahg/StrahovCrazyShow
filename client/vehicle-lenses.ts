import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { VehicleModel } from "../shared/vehicle-models";
import { lampPatches, Panels, type LampPatch } from "./vehicle-body";
import { driverHasCockpit } from "./vehicle-jets";

type Role = LampPatch["role"];
const NIGHT=1, BRAKE=2, REVERSE=4;
const mask:Record<Role,number>={
  day:0,beam:NIGHT,tail:NIGHT|BRAKE,brake:BRAKE,stop:BRAKE,reverse:REVERSE,
  plate:NIGHT,band:NIGHT,ink:NIGHT,number:NIGHT,
};
const tint:Record<Role,number>={
  day:0xe6f5ff,beam:0xfffdf4,tail:0xc30915,brake:0xff2511,stop:0xff1709,reverse:0xfffef7,
  plate:0xb1b5b4,band:0x26458a,ink:0x28323b,number:0xfff6df,
};

const materials=new WeakMap<Scene,{material:StandardMaterial;users:number}>();
function acquire(scene:Scene) {
  let entry=materials.get(scene);
  if(!entry) {
    const material=new StandardMaterial("vehicle:lit-lenses",scene);
    material.disableLighting=true;
    material.emissiveColor.set(1,1,1);
    material.backFaceCulling=false;
    entry={material,users:0};
    materials.set(scene,entry);
  }
  entry.users++;
  return entry;
}

// Game.makeCar has a 3.5 m box and two flat 1.30 × .16 m lens strips. Never
// put a 4–5 m detailed model's lamps on this emergency representation.
function fallback() {
  const patches:LampPatch[]=[];
  const rect=(role:Role,x:number,y:number,z:number,w:number,h:number)=>{
    patches.push({role,points:[[x-w,y-h,z],[x+w,y-h,z],[x+w,y+h,z],[x-w,y+h,z]]});
  };
  for(const s of [-1,1]) {
    rect("day",s*.47,.86,1.78,.16,.012);
    rect("beam",s*.47,.785,1.78,.15,.045);
    rect("tail",s*.47,.85,-1.78,.15,.018);
    rect("brake",s*.47,.789,-1.78,.15,.031);
    rect("reverse",s*.23,.79,-1.78,.055,.024);
  }
  rect("stop",0,1.42,-1.05,.2,.016);
  rect("plate",0,.58,-1.75,.244,.052);
  return patches;
}

/** One opaque draw per nearby occupied vehicle. The active areas share the
 * original optical faces and sit just outside their glass. Off triangles are
 * collapsed, exposing the actual unlit lens instead of painting black over it. */
export class VehicleLenses {
  readonly mesh:Mesh;
  private readonly original:Float32Array;
  private readonly positions:Float32Array;
  private readonly sections:{start:number;end:number;mask:number}[]=[];
  private state=-1;

  constructor(private readonly root:TransformNode,model:VehicleModel,numberPlate?:readonly LampPatch[]) {
    const scene=root.getScene(),panels=new Panels();
    const source=numberPlate || root.metadata?.simulatedVehicle ? lampPatches(model) : undefined;
    let start=0;
    const add=({role,points}:LampPatch)=>{
      const direction=Math.sign(points[0][2]);
      // The clear reversing inserts sit under the curved red guides. Bring
      // their lit face past the guide ribs and out of the bumper's chord.
      const gap=role==="reverse"?.011:role==="stop"?.005:role==="band"||role==="ink"?.0035:.0025;
      panels.face(points.map(([x,y,z])=>[x,y,z+direction*gap]),tint[role],[0,0,direction]);
      const end=start+points.length*3;
      const previous=this.sections.at(-1);
      if(previous?.mask===mask[role])previous.end=end;
      else this.sections.push({start,end,mask:mask[role]});
      start=end;
    };
    for(const patch of source??fallback()) {
      if(numberPlate && (patch.role==="plate"||patch.role==="band"||patch.role==="ink"))continue;
      add(patch);
    }
    if(numberPlate)for(const patch of numberPlate)add(patch);
    const entry=acquire(scene);
    const mesh=this.mesh=panels.mesh(scene,root.name+":lamps",entry.material,true);
    mesh.onDisposeObservable.addOnce(()=>{
      if(--entry.users===0) {
        materials.delete(scene);
        entry.material.dispose();
      }
    });
    mesh.metadata={kind:"vehicle-lenses",assetId:model.name,depthCaster:false,shadowCaster:false};
    mesh.parent=root;
    this.original=Float32Array.from(mesh.getVerticesData("position")!);
    this.positions=this.original.slice();
    mesh.isVisible=false;
  }

  hide() { this.mesh.isVisible=false; }

  update(night:number,speed:number,braking:boolean) {
    if(driverHasCockpit(this.root))return this.hide();
    this.mesh.isVisible=true;
    const next=(Number.isFinite(night)&&night>.1?NIGHT:0)|(braking?BRAKE:0)|(speed<-.2?REVERSE:0);
    if(next===this.state)return;
    for(const {start,end,mask} of this.sections) {
      if(!mask)continue;
      if(next&mask) {
        for(let i=start;i<end;i++)this.positions[i]=this.original[i];
      } else this.positions.fill(0,start,end);
    }
    // Keep the conservative full-lamp bounds. No mesh/light membership
    // changes, position uploads or material writes on steady frames.
    this.mesh.updateVerticesData("position",this.positions,false);
    this.state=next;
  }

  dispose() {
    if(!this.mesh.isDisposed())this.mesh.dispose();
  }
}
