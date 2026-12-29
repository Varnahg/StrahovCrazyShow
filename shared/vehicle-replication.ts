import parking from "./data/reality-ground.json";
import type { VehicleState } from "./vehicle";
import { VEHICLES, vehicleModel } from "./vehicle-models";
import { JET_CAPACITY, validJetSnapshot, type JetSnapshot } from "./vehicle-flight";

// V19 adds a four-number tail only to the Roadster. The exact state for prediction still travels only with the driver's
// authority. Public poses are for remote rendering and collision obstacles.
export type PublicVehicle = Pick<VehicleState,
  "id" | "driverId" | "parked" | "position" | "rotation" |
  "steering" | "wheelSpin" | "wheelSuspension" | "wheelContact"> & JetSnapshot;
export type VehicleWire = (number | string | null)[];

const slots = parking.parkingSlots.map(slot => slot.id);
const jetRows = slots.map(id=>vehicleModel(id)===VEHICLES.roadster);
const handles = new Map(slots.map((id,i)=>[id,i]));
const finite = (n: unknown): n is number =>
  typeof n==="number" && Number.isFinite(n) && Number.isFinite(Math.fround(n));

function validRow(row: unknown): row is VehicleWire {
  if (!Array.isArray(row)) return false;
  const [handle,driverId,x,y,z,qx,qy,qz,qw,steering,mask]=row;
  if (!Number.isInteger(handle) || handle<0 || handle>=slots.length ||
      !(driverId===null || (typeof driverId==="string" && driverId.length>0)) ||
      !Number.isInteger(mask) || mask<0 || mask>15) return false;
  if(row.length!==(jetRows[handle]?23:19))return false;
  for(let i=2;i<row.length;i++) if (!finite(row[i])) return false;
  if(jetRows[handle] && ((row[19]!==0 && row[19]!==1 && row[19]!==2) || !Number.isInteger(row[20]) ||
      !validJetSnapshot(slots[handle],driverId===null,jetTail(row))))return false;
  return Math.abs(Math.hypot(qx,qy,qz,qw)-1)<=.001;
}

function jetTail(row:VehicleWire):JetSnapshot {
  return {...(row[19]===1?{flying:true}:row[19]===2?{unavailable:true}:{}),jetCharge:(row[20] as number)/JET_CAPACITY,
    jetThrust:row[21] as number,jetDrive:row[22] as number};
}

function unpack(row: unknown, previous: ReadonlyMap<string,PublicVehicle>): PublicVehicle | null {
  if (!validRow(row)) return null;
  const [handle,driverId,x,y,z,qx,qy,qz,qw,steering,mask]=row as
    [number,string|null,number,number,number,number,number,number,number,number,number,...number[]];
  // Full snapshots repeat stopped cars every two seconds. Avoid reapplying
  // 24 identical Rapier poses and propagating all world colliders in a burst.
  const prior=previous.get(slots[handle]);
  if(prior && prior.driverId===driverId && prior.steering===steering &&
     prior.position.x===x && prior.position.y===y && prior.position.z===z &&
     prior.rotation.x===qx && prior.rotation.y===qy && prior.rotation.z===qz && prior.rotation.w===qw) {
    let unchanged=true;
    for(let i=0;i<4;i++) {
      if(prior.wheelSpin[i]!==row[11+i] || prior.wheelSuspension[i]!==row[15+i] ||
         prior.wheelContact[i]!==!!(mask&(1<<i))) { unchanged=false;break; }
    }
    if(unchanged) {
      if(!jetRows[handle])return prior;
      const charge=(row[20] as number)/JET_CAPACITY;
      if(!!prior.flying===(row[19]===1) && !!prior.unavailable===(row[19]===2) &&
         prior.jetThrust===row[21] && prior.jetDrive===row[22]) {
        if(prior.jetCharge===charge)return prior;
        // Exact geometry identity certifies a charge-only update to CarFleet.
        if(prior.parked)return Object.freeze({...prior,jetCharge:charge});
      }
    }
  }
  // Keep the entire validated baseline read-only so unchanged bays can share
  // one snapshot between ticks, even when another car is moving.
  const car: PublicVehicle={id:slots[handle],driverId,parked:driverId===null,
    ...(jetRows[handle]?jetTail(row):{}),
    position:Object.freeze({x,y,z}), rotation:Object.freeze({x:qx,y:qy,z:qz,w:qw}),steering,
    wheelContact:[!!(mask&1),!!(mask&2),!!(mask&4),!!(mask&8)],
    wheelSpin:row.slice(11,15) as number[],wheelSuspension:row.slice(15,19) as number[]};
  Object.freeze(car.wheelContact);
  Object.freeze(car.wheelSpin);
  Object.freeze(car.wheelSuspension);
  return Object.freeze(car);
}

export function packFleet(states: readonly PublicVehicle[],mainDriver?: string|null) {
  const rows=new Map<number,VehicleWire>();
  const drivers=new Set<string>();
  if (mainDriver) drivers.add(mainDriver);
  for (const car of states) {
    const handle=handles.get(car.id);
    if(handle===undefined || rows.has(handle) || car.parked!==(car.driverId===null) ||
       (car.driverId!==null && drivers.has(car.driverId)) ||
       car.wheelContact.length!==4 || !car.wheelContact.every(b=>typeof b==="boolean") ||
       car.wheelSuspension.length!==4 || car.wheelSpin.length!==4)
      throw new TypeError("Invalid vehicle identity or wheels");
    if(car.driverId!==null) drivers.add(car.driverId);
    const p=car.position,q=car.rotation;
    const mask=car.wheelContact.reduce((bits,b,i)=>bits | (+b<<i),0);
    const row=[handle,car.driverId,p.x,p.y,p.z,q.x,q.y,q.z,q.w,car.steering,mask,
      ...car.wheelSpin,...car.wheelSuspension];
    if(jetRows[handle]){
      if(!validJetSnapshot(car.id,car.parked,car))throw new TypeError("Invalid Roadster jet state");
      row.push(car.unavailable?2:Number(!!car.flying),Math.round(car.jetCharge!*JET_CAPACITY),car.jetThrust!,car.jetDrive!);
    } else if(car.jetCharge!==undefined || car.jetThrust!==undefined || car.jetDrive!==undefined || car.flying || car.unavailable)
      throw new TypeError("Unexpected jet state");
    if(!validRow(row))throw new TypeError("Invalid vehicle pose");
    rows.set(handle,row);
  }
  return rows;
}

// Entries persist in a world: a car that returns to its bay still exists.
// Never mutate the decoder baseline while validating a partial delta.
export function readFleet(raw: unknown, previous: ReadonlyMap<string,PublicVehicle>, full: boolean,
  mainDriver?: string | null): ReadonlyMap<string,PublicVehicle> | null {
  if (raw!==undefined && (!Array.isArray(raw) || raw.length>slots.length)) return null;
  if (raw===undefined && !full && previous.size===0) return previous;
  const changed=full ? new Map<string,PublicVehicle>() : raw===undefined ? undefined : new Map(previous);
  const entries=changed ?? previous;
  if (raw!==undefined) {
    const seen=new Set<string>();
    for (const value of raw) {
      const pose=unpack(value,previous);
      if (!pose || seen.has(pose.id)) return null;
      seen.add(pose.id);
      changed!.set(pose.id,pose);
    }
  }
  const drivers=new Set<string>();
  if (mainDriver)drivers.add(mainDriver);
  for (const car of entries.values()) if(car.driverId!==null) {
    if(drivers.has(car.driverId))return null;
    drivers.add(car.driverId);
  }
  return entries;
}

export function remoteObstacle(car: PublicVehicle): VehicleState {
  // Remote transformations are authoritative samples. A local replay must
  // never integrate the remote driver's forces, velocities or commands.
  const zero={x:0,y:0,z:0};
  return {...car,...(car.jetCharge!==undefined ? {flying:false,jetThrust:0,jetDrive:0}:{}),
    driverId:null,parked:true,parking:{position:car.position,rotation:car.rotation},
    linvel:zero,angvel:zero,force:zero,torque:zero,sleeping:false};
}
