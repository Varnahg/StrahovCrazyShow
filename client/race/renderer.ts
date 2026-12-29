import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { RACE_LIMIT, type RaceDriver, type RaceFrame, type RacePhase } from "../../shared/race/contract";
import { HALF_WIDTH, sampleTrack } from "../../shared/race/track";
import { VEHICLES } from "../../shared/vehicle-models";
import { DriverCockpit } from "../vehicle-cockpit";
import { CarTemplates, RaceCar } from "./car-visual";
import { createScenery } from "./scenery";
import { createCircuit } from "./track-visual";
import { RaceEffects } from "./visual-effects";

type Entrant={car:RaceCar; emit:ReturnType<RaceEffects["attach"]>};

/** Participant-only scene. Game owns the engine, animation loop, input and HUD. */
export class RaceRenderer {
  private readonly scene:Scene;
  readonly camera:UniversalCamera;
  private readonly templates:CarTemplates;
  private readonly circuit:ReturnType<typeof createCircuit>;
  private readonly effects:RaceEffects;
  private readonly entrants:Array<Entrant|undefined>=new Array(RACE_LIMIT);
  private readonly target=new Vector3();
  private cabin?:DriverCockpit;
  private heat=-1;
  private phase?:RacePhase;
  private focused=-1;
  private wasInside=false;
  private yaw=0;
  private preview=0;
  private disposed=false;

  constructor(engine:AbstractEngine){
    const scene=this.scene=new Scene(engine);
    try {
      scene.detachControl();
      scene.useRightHandedSystem=true;
      scene.skipPointerMovePicking=true;
      scene.skipPointerDownPicking=true;
      scene.skipPointerUpPicking=true;
      const camera=this.camera=new UniversalCamera("race:camera",new Vector3(0,4,0),scene);
      camera.minZ=.08;
      camera.maxZ=1000;
      camera.fov=.88;
      scene.activeCamera=camera;
      createScenery(scene);
      this.circuit=createCircuit(scene);
      this.templates=new CarTemplates(scene);
      this.effects=new RaceEffects(scene);
    }catch(error){
      scene.dispose();
      throw error;
    }
  }

  private remove(slot:number) {
    const entrant=this.entrants[slot];
    if(!entrant)return;
    if(this.cabin?.vehicle===entrant.car.root){
      this.cabin.dispose(this.camera);
      this.cabin=undefined;
    }
    entrant.car.dispose();
    this.entrants[slot]=undefined;
  }

  private cameraView(car:RaceCar,driver:RaceDriver,dt:number,inside:boolean,reset:boolean){
    const camera=this.camera,position=car.root.position;
    if(inside){
      if(this.cabin?.vehicle!==car.root){
        this.cabin?.dispose(camera);
        this.cabin=new DriverCockpit(car.root,VEHICLES.octavia);
      }
      this.cabin.update(camera,car);
      this.yaw=car.yaw;
      return;
    }
    this.cabin?.hide(camera);
    camera.upVector.set(0,1,0);
    if(this.phase==="lobby"){
      // Outboard front three-quarter view. Leave room for the choice panel on
      // the left and never put the adjacent starting slot between car and eye.
      this.preview+=dt;
      const side=car.slot%2?1:-1;
      const angle=car.yaw-side*(.58+.065*Math.sin(this.preview*.52));
      const s=Math.sin(angle),c=Math.cos(angle);
      camera.position.set(position.x+s*5.38,position.y+1.98,position.z+c*5.38);
      this.target.set(position.x-c*.48,position.y+.84,position.z+s*.48);
      this.yaw=angle+Math.PI;
      camera.fov=.90;
    } else {
      const vx=driver.vx,vz=driver.vz;
      const slip=driver.speed>2?Math.atan2(vx*Math.cos(car.yaw)-vz*Math.sin(car.yaw),
        vx*Math.sin(car.yaw)+vz*Math.cos(car.yaw)):0;
      const targetYaw=car.yaw+.4*Math.max(-.8,Math.min(.8,slip));
      const diff=targetYaw-this.yaw;
      this.yaw=reset?targetYaw:this.yaw+Math.atan2(Math.sin(diff),Math.cos(diff))*(1-Math.exp(-dt*12));
      const s=Math.sin(this.yaw),c=Math.cos(this.yaw);
      const path=sampleTrack(car.progress);
      const along=Math.cos(this.yaw-path.yaw);
      const rear=sampleTrack(car.progress-7.45*along);
      const ahead=sampleTrack(car.progress+5*along);
      const rx=-Math.cos(rear.yaw),rz=Math.sin(rear.yaw);
      let x=position.x-7.45*s,z=position.z-7.45*c;
      const lateral=(x-rear.x)*rx+(z-rear.z)*rz;
      const limit=HALF_WIDTH-.38;
      const trim=lateral-Math.max(-limit,Math.min(limit,lateral));
      x-=trim*rx; z-=trim*rz;
      camera.position.set(x,rear.y+3.13,z);
      this.target.set(position.x+5*s,ahead.y+.64,position.z+5*c);
      const fov=driver.boosting?0.992:0.888;
      camera.fov=reset?fov:camera.fov+(fov-camera.fov)*(1-Math.exp(-dt*7));
    }
    if(this.target.z===camera.position.z)this.target.z+=1e-9;
    camera.setTarget(this.target);
  }

  render(frame:RaceFrame,you:number,dt:number,cockpit:boolean):void {
    if(this.disposed)return;
    const elapsed=Number.isFinite(dt)?Math.min(.1,Math.max(0,dt)):0;
    const newHeat=this.heat!==frame.heat;
    const transition=newHeat||this.phase!==frame.phase;
    const inside=cockpit&&frame.phase!=="lobby";
    if(newHeat){
      for(let i=0;i<RACE_LIMIT;i++)this.remove(i);
      this.effects.reset();
      this.heat=frame.heat;
      this.preview=0;
    }
    this.phase=frame.phase;
    let active=0,local:RaceDriver|undefined,resetCamera=false;
    for(const d of frame.drivers) {
      if(!Number.isInteger(d.slot)||d.slot<0||d.slot>=RACE_LIMIT)continue;
      active|=1<<d.slot;
      let entry=this.entrants[d.slot];
      if(!entry) {
        const car=new RaceCar(this.templates,d.slot);
        this.entrants[d.slot]=entry={car,emit:this.effects.attach(car)};
      }
      const snap=entry.car.update(d,frame.tick,elapsed,transition);
      const show=frame.phase==="running"&&d.finishMs===null;
      entry.emit(show&&d.drifting,show&&d.boosting&&(!inside||d.slot!==you),elapsed);
      if(d.slot===you) {local=d;resetCamera=snap;}
    }
    for(let i=0;i<RACE_LIMIT;i++)if(!(active&(1<<i)))this.remove(i);
    if(!local)return;
    this.cameraView(this.entrants[you]!.car,local,elapsed,inside,resetCamera||this.wasInside!==inside||this.focused!==you);
    this.focused=you;
    this.wasInside=inside;
    this.circuit(frame,local.finishMs===null?local.nextGate:-1);
    this.effects.update(elapsed,this.yaw);
    this.scene.render();
  }

  dispose():void {
    if(this.disposed)return;
    this.disposed=true;
    for(let i=0;i<RACE_LIMIT;i++)this.remove(i);
    this.scene.dispose();
  }
}
