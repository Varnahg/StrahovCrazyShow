import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { SIGNAL_LIMIT, type SignalFrame } from "../../shared/signal/contract";
import { SIGNAL_EYE, signalClear } from "../../shared/signal/geometry";
import { signalMap } from "../../shared/signal/maps";
import { Collector, companion } from "./collector";
import { lighting } from "./lights";
import { palette } from "./materials";
import { scenery } from "./scenery";

function yard(engine:AbstractEngine,index:number) {
  const map=signalMap(index),scene=new Scene(engine);
  try {
    scene.detachControl();
    scene.useRightHandedSystem=true;
    scene.skipPointerMovePicking=scene.skipPointerDownPicking=scene.skipPointerUpPicking=true;
    const camera=new UniversalCamera("signal:eyes",new Vector3(0,SIGNAL_EYE,0),scene);
    camera.minZ=.053;
    camera.maxZ=240;
    scene.activeCamera=camera;
    const lights=lighting(scene,index),p=palette(scene);
    const notes=scenery(scene,map,p);
    const collector=new Collector(scene,p,lights.lens);
    const team=Array.from({length:SIGNAL_LIMIT},(_,i)=>companion(scene,p,i));
    lights.selectCasters();
    return {scene,camera,lights,notes,collector,team,index,collected:-1,heat:-1,viewpoint:-1};
  } catch(error) {
    scene.dispose();
    throw error;
  }
}

/** Participant-only, one scene per selected map. The game owns the engine,
 * loop, input, server clock, transitions and overlay. */
export class SignalRenderer {
  private yard?:ReturnType<typeof yard>;
  private disposed=false;
  private readonly dir=Vector3.Zero();
  private readonly target=Vector3.Zero();
  constructor(private readonly engine:AbstractEngine) {}

  render(frame:SignalFrame,you:number,dt:number,yaw:number,pitch:number,light:boolean) {
    if(this.disposed)return;
    const local=frame.players.find(p=>p.slot===you);
    if(!local)return;
    if(this.yard?.index!==frame.mapIndex) {
      this.yard?.scene.dispose();
      this.yard=undefined;
      this.yard=yard(this.engine,frame.mapIndex);
    }
    const current=this.yard;
    const {camera,notes,team,collector,lights,scene}=current;
    const pos=camera.position;
    const delta=Number.isFinite(dt)?Math.max(0,Math.min(.1,dt)):0;
    // Interpolate ordinary updates, never the chord through a solid after
    // a dropped burst of packets or a round change.
    const distance=Math.hypot(pos.x-local.x,pos.z-local.z);
    const snap=frame.heat!==current.heat||you!==current.viewpoint||distance>1.5||
      (distance>.8&&!signalClear(signalMap(frame.mapIndex),pos,local,.08));
    const k=snap?1:1-Math.exp(-delta*32);
    pos.set(pos.x+(local.x-pos.x)*k,SIGNAL_EYE,pos.z+(local.z-pos.z)*k);
    current.heat=frame.heat;
    current.viewpoint=you;
    const cp=Math.cos(pitch);
    this.dir.set(Math.sin(yaw)*cp,Math.sin(pitch),Math.cos(yaw)*cp);
    pos.addToRef(this.dir,this.target);
    if(this.target.z===pos.z)this.target.z+=1e-8;
    camera.setTarget(this.target);
    // Keep the entire .35 rad direct-gaze cone inside narrow viewports.
    const aspect=this.engine.getAspectRatio(camera);
    camera.fov=Math.max(1.08,2*Math.atan(Math.tan(.46)/Math.max(.15,aspect)));
    if(frame.collected!==current.collected) {
      for(let i=0;i<notes.length;i++)notes[i].setEnabled(!(frame.collected&(1<<i)));
      current.collected=frame.collected;
    }
    for(let i=0;i<team.length;i++)team[i](i===you?undefined:frame.players.find(p=>p.slot===i));
    lights.aim(pos,this.dir,light&&local.alive);
    collector.update(frame.collector);
    scene.render();
  }

  dispose() {
    this.disposed=true;
    this.yard?.scene.dispose();
    this.yard=undefined;
  }
}
