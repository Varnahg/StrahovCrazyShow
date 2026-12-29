import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { signedKmh } from "../client/hud-driving";
import { DriverCockpit } from "../client/vehicle-cockpit";
import { VehicleEntity, type VehicleInput } from "../shared/vehicle";
import { FLEET_MODELS, VEHICLES } from "../shared/vehicle-models";
import { canonicalInput, FIXED_DT, PROTOCOL_VERSION } from "../shared/netcode";
import { stepRigidWorld } from "../shared/physics-step";

const round=(x:number)=>Number(x.toFixed(3));
const masks=[63,6,91,79,102,109,125,7,127,111];
const neutral={throttle:0,steer:0};
const forward={throttle:1,steer:0};

export async function vehicleReadings(){
  await RAPIER.init();
  // Verify the live HUD linkage before evaluating its sample-time formula.
  const source=(file:string)=>readFileSync(new URL("../"+file,import.meta.url),"utf8");
  assert.match(source("client/ui.tsx"),/kmh=\{signedKmh\(stats\.speed\)\}/);
  assert.match(source("client/game.ts"),/performance\.now\(\) - this\.lastStats > 200[\s\S]*?this\.onStats\?\.\(\{[\s\S]*?speed: this\.actor\.speed,/);
  assert.match(source("shared/simulation.ts"),/return this\.vehicle \? this\.car\.speed : this\.footSpeed/);
  const engine=new NullEngine(),scene=new Scene(engine);
  const camera=new UniversalCamera("instruments",Vector3.Zero(),scene);
  const results=[];
  try {
    for(const model of Object.values(VEHICLES)){
      const id=[...FLEET_MODELS].find(([,v])=>v===model)![0];
      const world=new RAPIER.World({x:0,y:-18,z:0});
      world.timestep=FIXED_DT;
      world.createCollider(RAPIER.ColliderDesc.cuboid(1000,1,1000).setTranslation(0,-1,0));
      stepRigidWorld(world);
      const car=new VehicleEntity(world,{x:0,y:0.01,z:0},{id});
      car.unpark("probe");
      const root=new TransformNode(id,scene);
      root.rotationQuaternion=Quaternion.Identity();
      const cockpit=new DriverCockpit(root,model);
      const parts=cockpit.root.getChildMeshes();
      const display=parts.filter(p=>p.name==="cockpit:display");
      const needle=parts.find(p=>p.name==="cockpit:rpm")!;
      const dial=parts.find(p=>p.name==="cockpit:kmh")!;
      const read=()=>{
        cockpit.update(camera,car);
        const digits=display.map(mesh=>{
          const colors=mesh.getVerticesData("color")!;
          let mask=0;
          for(let s=0;s<7;s++) if(colors[s*16]>0.5) mask|=1<<s;
          if(!mask)return "";
          const n=masks.indexOf(mask);
          assert.notEqual(n,-1);
          return String(n);
        }).join("");
        const reading=signedKmh(car.speed);
        assert.notEqual(reading,null);
        const hud=Math.abs(reading!);
        assert.equal(Number(digits),hud);
        assert.ok(Math.abs((dial.rotation.z/(Math.PI*1.48)+0.5)*160-hud)<0.001);
        const v=car.body.linvel();
        return {hudAtRefresh:hud,digital:Number(digits),signed:round(car.speed*3.6),
          horizontal:round(Math.hypot(v.x,v.z)*3.6),total:round(Math.hypot(v.x,v.y,v.z)*3.6)};
      };
      const tick=(input:VehicleInput)=>{car.step(input);stepRigidWorld(world)};
      try{
        for(let i=0;i<120;i++)tick(neutral);
        assert.ok(car.grounded && Math.abs(car.speed)<0.01);
        const start=car.capture();
        assert.equal(read().digital,0);
        const speeds:number[]=[],thresholds=[30,50,80,100],times=thresholds.map(()=>null as number|null);
        const changes:{atKmh:number;beforeMps2:number;afterMps2:number}[]=[];
        let lastSpeed=0,lastAngle=-Infinity,lastAcceleration=0,lastPosition=car.position.z;
        let lowest=Infinity,highest=-Infinity,peak=0,frontForce=0,rearForce=0;
        for(let i=1;i<=1200;i++){
          tick(forward);
          if(i===1){
            frontForce=2*car.controller.wheelEngineForce(0)!;
            rearForce=2*car.controller.wheelEngineForce(2)!;
          }
          const kmh=car.speed*3.6;
          peak=Math.max(peak,kmh);
          if(i%60===0)speeds.push(round(kmh));
          thresholds.forEach((v,k)=>{if(times[k]===null&&kmh>=v)times[k]=round(i/60)});
          if(i>1080) {lowest=Math.min(lowest,kmh);highest=Math.max(highest,kmh)}
          if(i===1080)lastPosition=car.position.z;
          const acceleration=(car.speed-lastSpeed)/FIXED_DT;
          cockpit.update(camera,car);
          if(needle.rotation.z<lastAngle-0.1) changes.push({
            atKmh:round(kmh),beforeMps2:round(lastAcceleration),afterMps2:round(acceleration),
          });
          lastSpeed=car.speed;lastAngle=needle.rotation.z;lastAcceleration=acceleration;
        }
        const cruise=read(), distanceSpeed=round((car.position.z-lastPosition)*1.8);
        // World translation integrates the impulse before linear damping.
        // Compare like phases and retain both unadjusted readings in the report.
        const beforeDamping=cruise.horizontal*(1+car.body.linearDamping()*FIXED_DT);
        assert.ok(highest-lowest<0.03 && Math.abs(beforeDamping-distanceSpeed)<0.05,
          JSON.stringify({name:model.name,cruise,lowest,highest,distanceSpeed,beforeDamping}));
        car.restore(start);
        const equal={throttle:4*model.mass/model.engineForce,steer:0};
        for(let i=0;i<120;i++)tick(equal);
        const equalForceKmh=round(car.speed*3.6);
        car.restore(start);
        car.body.setLinvel({x:0,y:0,z:17},true);
        const diagonal=canonicalInput({seq:1,vehicle:true,x:1,z:1,yaw:0,jump:true})!;
        for(let i=0;i<40;i++)tick({throttle:diagonal.z,steer:diagonal.x,handbrake:diagonal.jump});
        const drift=read();
        car.restore(start);
        for(let i=0;i<120;i++)tick({throttle:-1,steer:0});
        const reverse=read();
        assert.ok(parts.find(p=>p.name==="cockpit:reverse")!.isEnabled());
        results.push({name:model.name,drive:model.drive,limit:round(model.maxForwardSpeed*3.6),
          frontForce,rearForce,speeds,times,peak:round(peak),cruise,distanceSpeed,equalForceKmh,changes,drift,reverse});
      }finally{cockpit.dispose(camera);root.dispose();world.free()}
    }
  }finally{scene.dispose();engine.dispose()}
  return {protocol:PROTOCOL_VERSION,hz:1/FIXED_DT,thresholdsKmh:[30,50,80,100],results};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await vehicleReadings(),null,2));
