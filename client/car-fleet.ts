import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import "@babylonjs/core/Meshes/instancedMesh";
import type { CarModelController } from "./assets";
import type { Actor, Simulation } from "../shared/simulation";
import type { PublicVehicle } from "../shared/vehicle-replication";
import { remoteObstacle } from "../shared/vehicle-replication";
import { JetExhaust, driverHasCockpit } from "./vehicle-jets";
import { writeQuaternion, writeVector3 } from "./transform-updates";

type Sample = { at: number; state: PublicVehicle };
type Track = { samples: Sample[]; presented: boolean; applied: boolean };
type Models = Pick<CarModelController, "parkingRoots" | "updateParkingWheels">;

/** Each parking bay is an entity, not a second copy beside a moving car.
 * Parked roots stay on the original instance buffers without per-frame work. */
export class CarFleet {
  private models?: Models;
  private tracks = new Map<string, Track>();
  private position = Vector3.Zero();
  private rotation = Quaternion.Identity();
  private end = Quaternion.Identity();
  private localId?: string;
  private exhaust?: JetExhaust;
  private exhaustExpiry = 0;
  private suspended = false;

  /** A loss of authority silences presentation, never Rapier or packet history. */
  setSuspended(value:boolean) {
    if(this.suspended===value)return;
    this.suspended=value;
    if(value){
      this.exhaust?.hide();
      this.exhaustExpiry=0;
    } else {
      for(const track of this.tracks.values()){
        if(track.samples.at(-1)?.state.jetThrust)track.presented=false;
      }
    }
  }

  attach(models: Models) {
    this.exhaust?.dispose();
    this.exhaust=undefined;
    this.models = models;
    for (const track of this.tracks.values()) track.presented=false;
  }

  // The GLB is optional, the physical parking bays are not. Reuse the
  // procedural fallback's primitives, with a separate root at every bay.
  attachFallback(template: TransformNode, sim: Simulation) {
    const parkingRoots = new Map<string,TransformNode>();
    const parts = template.getChildMeshes(true).filter((m): m is Mesh => m instanceof Mesh);
    for (const [id,vehicle] of sim.cars) {
      if (vehicle===sim.car) continue;
      const root = new TransformNode("fallback:"+id,template.getScene());
      root.metadata={kind:"vehicle",entityId:id,representation:"parking-bay"};
      root.position.copyFromFloats(vehicle.position.x,vehicle.position.y,vehicle.position.z);
      writeQuaternion(root,vehicle.rotation);
      for (const part of parts) {
        const instance = part.createInstance(id+":"+part.name);
        instance.parent=root;
        instance.isPickable=false;
        instance.metadata={...part.metadata,entityId:id,kind:"vehicle-part"};
      }
      parkingRoots.set(id,root);
    }
    this.attach({parkingRoots});
  }

  rootFor(id: string) { return this.models?.parkingRoots.get(id); }

  receive(states: readonly PublicVehicle[], at: number, sim?: Simulation) {
    for (const state of states) {
      let track=this.tracks.get(state.id);
      if (!track) {
        track={samples:[],presented:false,applied:false};
        this.tracks.set(state.id,track);
      }
      const last=track.samples.at(-1);
      if (last && (last.at>at || last.state===state)) continue;
      // Only a validated, frozen charge-only delta shares all of these
      // objects. Never skip first presentation, ownership or pose changes.
      if (state.parked && state.jetCharge!==undefined && last?.state.parked &&
          track.applied && track.presented && this.localId!==state.id &&
          state.position===last.state.position && state.rotation===last.state.rotation &&
          state.wheelSpin===last.state.wheelSpin && state.wheelContact===last.state.wheelContact &&
          state.wheelSuspension===last.state.wheelSuspension && state.steering===last.state.steering &&
          state.unavailable===last.state.unavailable && Object.isFrozen(state) &&
          sim?.cars.get(state.id)?.applyReplicaCharge(state.jetCharge)) {
        track.samples[0]={at,state};
        continue;
      }
      if (last?.state.driverId!==state.driverId || state.parked || last?.at===at)
        track.samples.length=0;
      track.samples.push({at,state});
      if (track.samples.length>8) track.samples.shift();
      track.presented=false;
      track.applied=false;
      if (sim) this.applyObstacle(sim,track);
    }
  }

  /** Never replay another driver's physics on the predicting client. */
  private applyObstacle(sim:Simulation,track:Track) {
    const current=track.samples.at(-1)!.state;
    const entity=sim.cars.get(current.id);
    if (!entity || entity.driverId!==null) return;
    sim.restorePublicCar(remoteObstacle(current));
    track.applied=true;
  }

  // Only the Roadster owns a nozzle batch. Its timing follows the displayed
  // pose (including a remote sample's interpolation), never replayed inputs.
  private presentJets(root:TransformNode, state:PublicVehicle, expires:number, previous?:PublicVehicle, t=1) {
    if(state.jetCharge===undefined || this.suspended)return;
    const thrust=(previous?.jetThrust??0)*(1-t)+(state.jetThrust??0)*t;
    if(state.parked || !thrust || driverHasCockpit(root)){
      this.exhaust?.hide();
      this.exhaustExpiry=0;
      return;
    }
    const drive=(previous?.jetDrive??0)*(1-t)+(state.jetDrive??0)*t;
    const charge=(previous?.jetCharge??0)*(1-t)+state.jetCharge*t;
    this.exhaustExpiry=expires;
    (this.exhaust??=new JetExhaust(root)).update(thrust,drive,charge);
  }

  private move(state: PublicVehicle, earlier?: PublicVehicle, t=1, expires=0) {
    const root=this.rootFor(state.id);
    if(!root) return;
    if(state.jetCharge!==undefined){
      if(state.unavailable){
        root.setEnabled(false);
        this.exhaust?.hide();
        this.exhaustExpiry=0;
        return;
      }
      if(!root.isEnabled(false))root.setEnabled(true);
    }
    const p=state.position, q=state.rotation;
    if (earlier && t<1) {
      const a=earlier.position, b=earlier.rotation;
      writeVector3(root.position,a.x+(p.x-a.x)*t,a.y+(p.y-a.y)*t,a.z+(p.z-a.z)*t);
      this.rotation.copyFromFloats(b.x,b.y,b.z,b.w);
      this.end.copyFromFloats(q.x,q.y,q.z,q.w);
      Quaternion.SlerpToRef(this.rotation,this.end,t,this.rotation);
      writeQuaternion(root,this.rotation);
    } else {
      writeVector3(root.position,p.x,p.y,p.z);
      writeQuaternion(root,q);
    }
    this.models?.updateParkingWheels?.(state.id,state);
    this.presentJets(root,state,expires,earlier,t);
  }

  render(sim: Simulation, actor: Actor, sampleAt: number, offset: Vector3,
    interpolate: (position: Vector3, rotation: Quaternion)=>void) {
    const local=actor.vehicle && actor.car!==sim.car ? actor.car : undefined;
    if(this.localId && this.localId!==local?.id) {
      const previous=sim.cars.get(this.localId);
      const old=this.tracks.get(this.localId);
      if(previous) this.move(previous.capture());
      if(old) { old.applied=false; old.presented=false; }
    }
    this.localId=local?.id;
    if(local) {
      const state=local.capture(),p=state.position,q=state.rotation;
      this.position.copyFromFloats(p.x,p.y,p.z);
      this.rotation.copyFromFloats(q.x,q.y,q.z,q.w);
      interpolate(this.position,this.rotation);
      this.position.addInPlace(offset);
      const root=this.rootFor(local.id);
      if(root) {
        if(state.jetCharge!==undefined && !root.isEnabled(false))root.setEnabled(true);
        writeVector3(root.position,this.position.x,this.position.y,this.position.z);
        writeQuaternion(root,this.rotation);
        this.models?.updateParkingWheels?.(local.id,state);
        this.presentJets(root,state,Infinity);
      }
    }
    for (const [id,track] of this.tracks) {
      if(id===this.localId || track.presented)continue;
      if(!track.applied)this.applyObstacle(sim,track);
      const list=track.samples, last=list.at(-1)!;
      if(last.state.parked || sampleAt>=last.at || list.length===1) {
        this.move(last.state,undefined,1,last.at+250);
        track.presented=track.applied;
        continue;
      }
      let i=1;
      while (i<list.length-1 && list[i].at<sampleAt) i++;
      const a=list[i-1], b=list[i];
      this.move(b.state,a.state,Math.max(0,Math.min(1,(sampleAt-a.at)/(b.at-a.at))),last.at+250);
    }
    if(this.exhaustExpiry && sampleAt>this.exhaustExpiry){
      this.exhaust?.hide();
      this.exhaustExpiry=0;
    }
  }

  clear(sim?: Simulation) {
    if (sim) {
      // A replacement world need not send any pose for untouched bays.
      // Restore only the objects moved by the former connection.
      const moved=new Set(this.tracks.keys());
      if(this.localId)moved.add(this.localId);
      for(const id of moved) {
        const car=sim.cars.get(id);
        if(!car || car===sim.car)continue;
        car.recover();
        this.move(car.capture());
      }
    }
    this.exhaust?.dispose();
    this.exhaust=undefined;
    this.exhaustExpiry=0;
    this.localId=undefined;
    this.tracks.clear();
  }
}
