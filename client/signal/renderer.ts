import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { SIGNAL_LIMIT, type SignalFrame, type SignalPlayer } from "../../shared/signal/contract";
import { SIGNAL_EYE, signalClear, signalGround } from "../../shared/signal/geometry";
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
    const spawn=map.spawns[0];
    const camera=new UniversalCamera("signal:eyes",new Vector3(
      map.origin.x+spawn.x,signalGround(map,spawn)+SIGNAL_EYE,map.origin.z+spawn.z),scene);
    camera.minZ=.053;
    camera.maxZ=240;
    scene.activeCamera=camera;
    const lights=lighting(scene,index),p=palette(scene);
    const notes=scenery(scene,map,p);
    const collector=new Collector(scene,p,lights.lens);
    const team=Array.from({length:SIGNAL_LIMIT},(_,i)=>companion(scene,p,i));
    lights.selectCasters();
    return {scene,camera,lights,notes,collector,team,index,map,collected:-1,heat:-1,viewpoint:-1};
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
  private readonly localEye={x:0,z:0};
  private readonly avatars: Array<SignalPlayer & {y:number}> = [];
  private readonly pursuer={x:0,y:0,z:0,yaw:0,frozen:false,hidden:false};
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
    const {camera,notes,team,collector,lights,scene,map}=current;
    const {origin}=map;
    const pos=camera.position;
    const delta=Number.isFinite(dt)?Math.max(0,Math.min(.1,dt)):0;
    // Interpolate ordinary updates, never the chord through a solid after
    // a dropped burst of packets or a round change.
    const eye=this.localEye;
    const distance=Math.hypot(eye.x-local.x,eye.z-local.z);
    const newHeat=frame.heat!==current.heat;
    const snap=newHeat||you!==current.viewpoint||distance>.8||
      (distance>.36&&!signalClear(map,eye,local,.08));
    const k=snap?1:1-Math.exp(-delta*32);
    eye.x=snap?local.x:eye.x+(local.x-eye.x)*k;
    eye.z=snap?local.z:eye.z+(local.z-eye.z)*k;
    pos.set(origin.x+eye.x,signalGround(map,eye)+SIGNAL_EYE,origin.z+eye.z);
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
    for(let i=0;i<team.length;i++) {
      const peer=i===you?undefined:frame.players.find(p=>p.slot===i);
      if(!peer) {team[i](undefined);continue;}
      const avatar=this.avatars[i]??={...peer,y:0};
      Object.assign(avatar,peer);
      avatar.x+=origin.x;avatar.z+=origin.z;avatar.y=signalGround(map,peer);
      team[i](avatar);
    }
    lights.aim(pos,this.dir,light&&local.alive);
    const source=frame.collector, projected=this.pursuer;
    // Hidden coordinates still refer to the old location. Only project a
    // visible pose, always directly into the current map (no travel chord).
    projected.hidden=source.hidden===true;
    if(!projected.hidden){
      projected.x=origin.x+source.x;
      projected.z=origin.z+source.z;
      projected.y=signalGround(map,source);
      projected.yaw=source.yaw;
      projected.frozen=source.frozen;
    }
    collector.update(projected,newHeat);
    scene.render();
  }

  dispose() {
    this.disposed=true;
    this.yard?.scene.dispose();
    this.yard=undefined;
  }
}
