import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import "@babylonjs/core/Meshes/instancedMesh";
import type { CarModelController } from "./assets";
import type { Actor, Simulation } from "../shared/simulation";
import type { PublicVehicle } from "../shared/vehicle-replication";
import { remoteObstacle } from "../shared/vehicle-replication";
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

  attach(models: Models) {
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

  private move(state: PublicVehicle, earlier?: PublicVehicle, t=1) {
    const root=this.rootFor(state.id);
    if(!root) return;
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
        writeVector3(root.position,this.position.x,this.position.y,this.position.z);
        writeQuaternion(root,this.rotation);
        this.models?.updateParkingWheels?.(local.id,state);
      }
    }
    for (const [id,track] of this.tracks) {
      if(id===this.localId || track.presented)continue;
      if(!track.applied)this.applyObstacle(sim,track);
      const list=track.samples, last=list.at(-1)!;
      if(last.state.parked || sampleAt>=last.at || list.length===1) {
        this.move(last.state);
        track.presented=track.applied;
        continue;
      }
      let i=1;
      while (i<list.length-1 && list[i].at<sampleAt) i++;
      const a=list[i-1], b=list[i];
      this.move(b.state,a.state,Math.max(0,Math.min(1,(sampleAt-a.at)/(b.at-a.at))));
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
    this.localId=undefined;
    this.tracks.clear();
  }
}
