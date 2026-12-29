import RAPIER from "@dimforge/rapier3d-compat";
import coverage from "./data/campus-coverage.json";
import { rotateQuaternionVector } from "./quaternion";
import type { VehicleInput } from "./vehicle";
import { VEHICLES, vehicleModel } from "./vehicle-models";

const bounds = coverage.walkBounds;
export const FLIGHT_CEILING = 96;
// A fixed charge quantum lasts 1/60 s on the ground, full power consumes
// three per tick. No wall clock, cooldown timer or input edge to replay.
export const JET_CAPACITY = 720;
export const JET_BURN = 3;
export const JET_LIFT = 22;
export const JET_FORWARD = 19;
export const JET_REVERSE = 13;
export type JetSnapshot = {
  flying?: boolean;
  unavailable?: boolean;
  jetCharge?: number;
  jetThrust?: number;
  jetDrive?: number;
};

const limit = (value:number,max:number) => Number.isFinite(value)
  ? Math.max(-max,Math.min(max,value)) : 0;
const normalized = (n:unknown):n is number =>
  typeof n==="number" && Number.isFinite(n) && n>=0 && n<=1;

export function validJetSnapshot(id:string, parked:boolean, jets:JetSnapshot) {
  const {flying,jetCharge,jetThrust,jetDrive}=jets;
  if(jets.unavailable!==undefined && (typeof jets.unavailable!=="boolean" ||
      (jets.unavailable && (!parked || flying || vehicleModel(id)!==VEHICLES.roadster))))return false;
  if(flying!==undefined && typeof flying!=="boolean") return false;
  if(vehicleModel(id)!==VEHICLES.roadster)
    return !flying && jetCharge===undefined && jetThrust===undefined && jetDrive===undefined;
  return normalized(jetCharge) && normalized(jetThrust) &&
    Math.abs(jetCharge*JET_CAPACITY-Math.round(jetCharge*JET_CAPACITY))<0.00005 &&
    typeof jetDrive==="number" && Number.isFinite(jetDrive) && Math.abs(jetDrive)<=jetThrust &&
    (flying ? !parked : jetThrust===0);
}

/** Arrest only the outward velocity while approaching the perimeter. The
 * margin includes chassis length and one fixed step of stopping distance. */
function boundary(x:number,speed:number,thrust:number,min:number,max:number,dt:number) {
  const stopping = speed*speed / (2*30) + Math.abs(speed)*dt + 3.8;
  if(x < min+stopping && speed<=0) return Math.max(0,thrust,Math.min(34,-speed/dt));
  if(x > max-stopping && speed>=0) return Math.min(0,thrust,Math.max(-34,-speed/dt));
  return thrust;
}

export class RoadsterJets {
  private units = JET_CAPACITY;
  flying = false;
  thrust = 0;
  drive = 0;
  get charge() { return this.units / JET_CAPACITY; }

  capture():JetSnapshot {
    return {
      ...(this.flying ? {flying:true} : {}),
      jetCharge:this.charge, jetThrust:this.thrust, jetDrive:this.drive,
    };
  }
  setCharge(charge:number) {
    this.units=Math.round(charge*JET_CAPACITY);
  }
  restore(state:JetSnapshot) {
    this.setCharge(state.jetCharge!);
    this.flying=!!state.flying;
    this.thrust=state.jetThrust!;
    this.drive=state.jetDrive!;
  }
  stop() {
    this.thrust=this.drive=0;
    this.flying=false;
  }
  reset() {
    this.stop();
    this.units=JET_CAPACITY;
  }
  recharge(contact:readonly boolean[]) {
    if(this.flying || this.units>=JET_CAPACITY) return;
    if(Number(contact[0])+Number(contact[1])+Number(contact[2])+Number(contact[3])>=3)
      this.units++;
  }

  /** Gimballed jets push the chassis at its centre of mass. Normal gravity,
   * inertia, drag and CCD stay active through takeoff, coast and touchdown. */
  step(world:RAPIER.World,body:RAPIER.RigidBody,input:VehicleInput,dt:number) {
    const braking=!!input.handbrake;
    const firing=input.lift && !braking && this.units>0;
    if(!this.flying && !firing) return false;

    const pos=body.translation(), q=body.rotation(), v=body.linvel(), omega=body.angvel();
    const up=rotateQuaternionVector(q,{x:0,y:1,z:0});
    const nose=rotateQuaternionVector(q,{x:0,y:0,z:1});
    const side=rotateQuaternionVector(q,{x:1,y:0,z:0});
    const yaw=Math.atan2(nose.x,nose.z), sin=Math.sin(yaw),cos=Math.cos(yaw);
    const height=world.castRay(
      new RAPIER.Ray({x:pos.x,y:pos.y+0.65,z:pos.z},{x:0,y:-1,z:0}),
      17,true,RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,undefined,undefined,body,
    );
    const clearance=height ? height.timeOfImpact-0.65 : Infinity;
    if(!firing && clearance<0.155 && up.y>0.88 && v.y<0.55) {
      this.stop();
      return false;
    }

    this.flying=true;
    const steer=limit(input.steer,1), throttle=limit(input.throttle,1);
    // Allow room for the unpowered ballistic arc. The limiter never
    // provides lift. It only closes the valve near the map ceiling.
    const headroom=FLIGHT_CEILING-pos.y-1.6-Math.max(0,v.y)**2/(2*9.81);
    const burn=firing && headroom>0 ? Math.min(JET_BURN,this.units) : 0;
    this.units-=burn;
    this.thrust=burn/JET_BURN*Math.min(1,Math.max(0,headroom/14));
    this.drive=this.thrust*throttle;
    const lift=this.thrust*JET_LIFT*(1-0.18*Math.abs(throttle));
    const power=this.drive*(this.drive>0?JET_FORWARD:JET_REVERSE);

    // Air brakes and lateral fin drag only dissipate motion. Releasing Shift
    // cannot generate speed from W/S, even during a roll or a missing tick.
    const lateral=(v.x*cos-v.z*sin)*(braking?1.4:0.72);
    const drag=(braking?1.28:0.0045*Math.hypot(v.x,v.z));
    const ax=power*sin-lateral*cos-drag*v.x;
    const az=power*cos+lateral*sin-drag*v.z;
    // Passive landing damper dissipates descent near the surface. It cannot
    // hold the vehicle in the air or provide positive velocity on its own.
    const down=Math.max(0,-v.y);
    const safeFall=Math.sqrt(3.2**2+2*27*Math.max(0,clearance-0.4));
    const flare=down>safeFall ? Math.min(43,(down-safeFall)/dt) : 0;
    const airDrag=limit(-v.y*Math.abs(v.y)*(braking?0.046:0.009),Math.abs(v.y)/dt);
    const factor=VEHICLES.roadster.mass*dt;
    body.applyImpulse({
      x:factor*boundary(pos.x,v.x,ax,bounds.minX,bounds.maxX,dt),
      y:factor*(lift+(down>0 ? Math.max(airDrag,flare) : airDrag)),
      z:factor*boundary(pos.z,v.z,az,bounds.minZ,bounds.maxZ,dt),
    },true);

    const bank=Math.atan2(side.y,up.y);
    const canRoll=clearance>5+down*0.68 && !braking;
    const roll=input.roll && canRoll ? limit(input.roll,1)*5.35 :
      limit((-bank-steer*(clearance>3?0.29:0.04))*6,5.5);
    const pitch=limit((nose.y+this.drive*0.12)*5,3);
    const dRoll=limit((roll-omega.x*sin-omega.z*cos)*14,45);
    const dPitch=limit((pitch-omega.x*cos+omega.z*sin)*12,35);
    body.applyTorqueImpulse({
      x:factor*(dRoll*sin+dPitch*cos*1.8),
      y:factor*2*limit((steer*1.6-omega.y)*10,20),
      z:factor*(dRoll*cos-dPitch*sin*1.8),
    },true);
    return true;
  }
}
