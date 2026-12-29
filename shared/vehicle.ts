import RAPIER from "@dimforge/rapier3d-compat";
import { VEHICLES, vehicleModel, type VehicleModel } from "./vehicle-models";
import { RoadsterJets, validJetSnapshot, type JetSnapshot } from "./vehicle-flight";
import { FIXED_DT } from "./netcode";
import type { Vec3 } from "./types";
import {
  multiplyQuaternions as multiply,
  rotateQuaternionVector,
} from "./quaternion";

export type VehicleRotation = { x: number; y: number; z: number; w: number };
export type VehicleInput = {
  /** Signed accelerator: +1 forward, -1 reverse (brakes first if moving forward). */
  throttle: number;
  /** +1 turns toward local +X, -1 toward local -X. */
  steer: number;
  brake?: number;
  handbrake?: boolean;
  lift?: boolean;
  roll?: -1 | 1;
};
export type VehiclePose = { position: Vec3; rotation: VehicleRotation };
export type VehicleState = VehiclePose & JetSnapshot & {
  id: string;
  driverId: string | null;
  parked: boolean;
  parking: VehiclePose;
  linvel: Vec3;
  angvel: Vec3;
  steering: number;
  wheelSpin: number[];
  wheelSuspension: number[];
  wheelContact: boolean[];
  force: Vec3;
  torque: Vec3;
  sleeping: boolean;
};
export type WheelPose = VehiclePose & {
  index: number;
  steering: number;
  spin: number;
  suspensionLength: number;
  grounded: boolean;
};

export const VEHICLE_TUNING = Object.freeze({
  maxForwardSpeed: VEHICLES.octavia.maxForwardSpeed,
  maxReverseSpeed: 6,
  wheelRadius: 0.34, // archived GLB rig only
  suspensionRest: 0.4,
  suspensionTravel: 0.22,
  suspensionStiffness: 30,
  suspensionCompression: 4.4,
  suspensionRelaxation: 5,
  minSteering: 0.012,
  directionChangeSpeed: 0.2,
});
// Original GLB sockets, retained for loading the archived pack.
export const VEHICLE_WHEELS = Object.freeze([
  { x: -0.85, y: 0.68, z: 1.05 },
  { x: 0.85, y: 0.68, z: 1.05 },
  { x: -0.85, y: 0.68, z: -1.05 },
  { x: 0.85, y: 0.68, z: -1.05 },
]);
export const VEHICLE_EXIT_MAX_SPEED = 1;
const IDLE_INPUT: VehicleInput = { throttle: 0, steer: 0 };

export const vehicleExitAllowed = (speed: number) =>
  Number.isFinite(speed) && Math.abs(speed) <= VEHICLE_EXIT_MAX_SPEED;
const IDENTITY: VehicleRotation = { x: 0, y: 0, z: 0, w: 1 };
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const finitePhysicsNumber = (value: number) =>
  Number.isFinite(value) && Number.isFinite(Math.fround(value));
export const finiteVehiclePosition = (value: Vec3) =>
  !!value && [value.x, value.y, value.z].every(finitePhysicsNumber);
const validRotation = (value: VehicleRotation) =>
  !!value &&
  [value.x, value.y, value.z, value.w].every(finitePhysicsNumber) &&
  Math.abs(Math.hypot(value.x, value.y, value.z, value.w) - 1) < 0.001;
const samePosition = (a: Vec3, b: Vec3) =>
  Object.is(a.x,b.x) && Object.is(a.y,b.y) && Object.is(a.z,b.z);
const sameRotation = (a: VehicleRotation, b: VehicleRotation) =>
  samePosition(a,b) && Object.is(a.w,b.w);
const validPose = (pose: VehiclePose) =>
  !!pose &&
  finiteVehiclePosition(pose.position) &&
  validRotation(pose.rotation);
export function validVehicleState(state: VehicleState): boolean {
  return (
    !!state &&
    validPose(state) &&
    validPose(state.parking) &&
    finiteVehiclePosition(state.linvel) &&
    finiteVehiclePosition(state.angvel) &&
    finiteVehiclePosition(state.force) &&
    finiteVehiclePosition(state.torque) &&
    finitePhysicsNumber(state.steering) &&
    Array.isArray(state.wheelSpin) &&
    state.wheelSpin.length === 4 &&
    state.wheelSpin.every(finitePhysicsNumber) &&
    Array.isArray(state.wheelSuspension) &&
    state.wheelSuspension.length === 4 &&
    state.wheelSuspension.every(finitePhysicsNumber) &&
    Array.isArray(state.wheelContact) &&
    state.wheelContact.length === 4 &&
    state.wheelContact.every((b) => typeof b === "boolean") &&
    typeof state.parked === "boolean" &&
    validJetSnapshot(state.id, state.parked, state) &&
    (!state.unavailable || state.driverId===null) &&
    typeof state.sleeping === "boolean" &&
    (state.driverId === null || typeof state.driverId === "string")
  );
}
const clamp = (n: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : 0));
const approach = (n: number, target: number, delta: number) =>
  n + clamp(target - n, -delta, delta);
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const plus = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x + b.x,
  y: a.y + b.y,
  z: a.z + b.z,
});
/** Stateless pedal mapping: opposite pedal brakes until nearly stopped, then drives.
 * Testing speed sign separately avoids weak analog reverse engaging at high speed.
 * No body transform, velocity overwrite or unsynchronised gear timer is involved. */
export function arcadeDriveCommand(speed: number, input: VehicleInput, model = VEHICLES.octavia) {
  const throttle = clamp(input.throttle, -1, 1),
    requestedBrake = clamp(input.brake ?? 0, 0, 1);
  const opposing =
    Math.abs(throttle) > 0.01 &&
    throttle * Math.sign(speed) < 0 &&
    Math.abs(speed) > VEHICLE_TUNING.directionChangeSpeed;
  const brake = Math.max(requestedBrake, opposing ? Math.abs(throttle) : 0);
  const speedLimit =
    throttle < 0
      ? VEHICLE_TUNING.maxReverseSpeed
      : model.maxForwardSpeed;
  const governor = clamp((speedLimit - Math.abs(speed)) / 2, 0, 1);
  const engine =
    opposing || brake > 0.01
      ? 0
      : throttle * model.engineForce * governor;
  const maxSteer = clamp(
    Math.atan(
      (model.maxLateralAcceleration * model.wheelbase) / (speed * speed + 1),
    ),
    VEHICLE_TUNING.minSteering,
    model.maxSteering,
  );
  return {
    engine,
    brake,
    speedLimit,
    desiredSteer: clamp(input.steer, -1, 1) * maxSteer,
    mode:
      brake > 0.01
        ? "brake"
        : Math.abs(throttle) < 0.01
          ? "coast"
          : throttle > 0
            ? "forward"
            : "reverse",
  } as const;
}
export function rotateVehicleVector(q: VehicleRotation, v: Vec3): Vec3 {
  return rotateQuaternionVector(q, v);
}
export function vehicleColliderPosition(pose: VehiclePose, model: VehicleModel): Vec3 {
  return plus(pose.position, rotateVehicleVector(pose.rotation, {
    x: 0, y: (model.height + model.clearance) / 2, z: 0,
  }));
}
function copyPose(pose: VehiclePose): VehiclePose {
  return { position: { ...pose.position }, rotation: { ...pose.rotation } };
}

/**
 * One persistent chassis with four raycast wheels; world.step is owned by Simulation.
 * position/rotation use the GLB origin (bottom centre), forward +Z, up +Y.
 * Call step exactly once BEFORE each 60Hz world.step, then sample poses afterwards.
 * Driving never writes the body transform; collisions resolve translation AND rotation.
 */
export class VehicleEntity {
  readonly id: string;
  readonly model: VehicleModel;
  body!: RAPIER.RigidBody;
  collider!: RAPIER.Collider;
  private wheelController?: RAPIER.DynamicRayCastVehicleController;
  private readonly deferController: boolean;
  private stepped = false;
  driverId: string | null = null;
  parked = false;
  unavailable = false;
  private readonly jets?: RoadsterJets;
  private replicated = false;
  get flying() { return this.jets?.flying ?? false; }
  get jetCharge() { return this.jets?.charge ?? 0; }
  get jetThrust() { return this.jets?.thrust ?? 0; }
  get jetDrive() { return this.jets?.drive ?? 0; }
  rechargeParked() {
    if(this.parked && !this.unavailable && !this.replicated)this.jets?.recharge(this.wheelContact);
  }
  applyReplicaCharge(charge:number) {
    if(!this.jets || !this.parked || !this.replicated || this.unavailable ||
      !Number.isFinite(charge) || charge<0 || charge>1)return false;
    this.jets.setCharge(charge);
    return true;
  }
  private get gravityScale() {
    return 9.81 / Math.max(0.01, Math.abs(this.world.gravity.y));
  }
  parking: VehiclePose;
  steering = 0;
  private disposed = false;
  private wheelSpin = [0, 0, 0, 0];
  private suspension = [0.25, 0.25, 0.25, 0.25];
  private wheelContact = [false, false, false, false];
  private readonly home: VehiclePose;

  constructor(
    readonly world: RAPIER.World,
    position: Vec3,
    options: {
      id?: string;
      yaw?: number;
      rotation?: VehicleRotation;
      parked?: boolean;
      deferController?: boolean;
    } = {},
  ) {
    this.id = options.id ?? "campus-car";
    this.model = vehicleModel(this.id);
    if(this.model===VEHICLES.roadster)this.jets=new RoadsterJets();
    this.deferController = options.deferController ?? false;
    const yaw = options.yaw ?? 0,
      rotation = options.rotation ?? { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    if (!validPose({ position, rotation }))
      throw new TypeError("Invalid vehicle initial pose");
    this.home = copyPose({ position, rotation });
    this.parking = copyPose(this.home);
    this.createPhysics(position, rotation);
    if (options.parked) this.park();
    else this.attachController();
  }

  private createPhysics(position: Vec3, rotation: VehicleRotation) {
    const world = this.world;
    const { mass, height, length, width, clearance } = this.model;
    // Box inertia with extra roll resistance for keyboard driving.
    const inertia = mass / 12;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(position.x, position.y, position.z)
        .setRotation(rotation)
        .setAdditionalMassProperties(
          mass,
          { x: 0, y: height * 0.31, z: 0 },
          {
            x: inertia * (height ** 2 + length ** 2),
            y: inertia * (length ** 2 + width ** 2),
            z: 2 * inertia * (width ** 2 + height ** 2),
          },
          IDENTITY,
        )
        .setGravityScale(this.gravityScale)
        .setLinearDamping(0.082)
        .setAngularDamping(1.5)
        // Raycast suspension writes impulses outside world.step. Auto-sleep can
        // otherwise leave a sleeping chassis with a non-zero suspension velocity.
        .setCanSleep(false)
        .setCcdEnabled(true)
        .setSoftCcdPrediction(0.3)
        .setAdditionalSolverIterations(4),
    );
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(width / 2, (height - clearance) / 2, length / 2)
        .setTranslation(0, (height + clearance) / 2, 0)
        .setDensity(0)
        .setFriction(0.35)
        .setRestitution(0),
      this.body,
    );
    // A wheel may touch the ground before the world's first solver pass.
    this.body.recomputeMassPropertiesFromColliders();
  }

  get controller() {
    if (!this.wheelController)
      throw new Error("Parked vehicle has no active wheel controller");
    return this.wheelController;
  }

  private attachController() {
    if (this.wheelController) return;
    const controller = this.world.createVehicleController(this.body);
    this.wheelController = controller;
    controller.indexUpAxis = 1;
    // The Rapier 0.21 setter really is named setIndexForwardAxis (not a typo here).
    controller.setIndexForwardAxis = 2;
    for (const connection of this.model.wheels) {
      controller.addWheel(
        connection,
        { x: 0, y: -1, z: 0 },
        { x: -1, y: 0, z: 0 },
        VEHICLE_TUNING.suspensionRest,
        this.model.wheelRadius,
      );
      const i = controller.numWheels() - 1;
      controller.setWheelMaxSuspensionTravel(
        i,
        VEHICLE_TUNING.suspensionTravel,
      );
      controller.setWheelSuspensionStiffness(
        i,
        VEHICLE_TUNING.suspensionStiffness,
      );
      controller.setWheelSuspensionCompression(
        i,
        VEHICLE_TUNING.suspensionCompression,
      );
      controller.setWheelSuspensionRelaxation(
        i,
        VEHICLE_TUNING.suspensionRelaxation,
      );
      controller.setWheelMaxSuspensionForce(i, this.model.mass * 11);
      controller.setWheelFrictionSlip(i, 2.3);
      controller.setWheelSideFrictionStiffness(i, 0.8);
    }
  }

  private detachController() {
    if (!this.wheelController) return;
    this.world.removeVehicleController(this.wheelController);
    this.wheelController = undefined;
  }

  get grounded() {
    return this.wheelContact.some(Boolean);
  }

  getHomePose() {
    return copyPose(this.home);
  }

  get position(): Vec3 {
    return this.body.translation();
  }
  get rotation(): VehicleRotation {
    return this.body.rotation();
  }
  get yaw(): number {
    const forward = rotateVehicleVector(this.rotation, { x: 0, y: 0, z: 1 });
    return Math.atan2(forward.x, forward.z);
  }
  get exitSpeed(): number {
    if (this.flying) return Infinity;
    const v = this.body.linvel();
    return Math.hypot(v.x, v.y, v.z);
  }
  get speed(): number {
    return dot(
      this.body.linvel(),
      rotateVehicleVector(this.rotation, { x: 0, y: 0, z: 1 }),
    );
  }

  /** GLB is authored around bottom centre: no unexplained render Y offset. */
  getVisualPose(): VehiclePose {
    return copyPose({ position: this.position, rotation: this.rotation });
  }

  step(input: VehicleInput, dt = FIXED_DT) {
    if (this.disposed) return;
    if (Math.abs(dt - FIXED_DT) > 1e-8)
      throw new RangeError(
        "VehicleEntity requires the shared fixed 1/60s physics step",
      );
    if (this.parked) return;
    this.stepped = true;
    const controller = this.controller, model = this.model;
    if (this.jets?.step(this.world,this.body,input,dt)) {
      this.steering = approach(this.steering, clamp(input.steer,-1,1)*0.27, dt*2);
      this.wheelContact.fill(false);
      this.suspension.fill(VEHICLE_TUNING.suspensionRest);
      return;
    }
    const q = this.rotation, v = this.body.linvel();
    const forward = rotateVehicleVector(q, { x: 0, y: 0, z: 1 });
    const speed = dot(v, forward);
    const side = dot(v, rotateVehicleVector(q, { x: 1, y: 0, z: 0 }));
    const throttle = clamp(input.throttle, -1, 1);
    const { brake, speedLimit, engine, desiredSteer } = arcadeDriveCommand(speed, input, model);
    const pace = clamp((speed - 3) / 7, 0, 1);
    // Slip is already part of the predicted velocity. An opposing lock catches
    // a slide, while a driven rear axle can keep it going under power.
    const slip = clamp(side / Math.max(5, Math.abs(speed)), -1, 1);
    const counter = clamp(input.steer * slip * 5, 0, 1);
    const power = Math.max(0, throttle) * (1 - model.frontShare);
    const slide = pace * (input.handbrake ? 1 :
      clamp((Math.abs(slip) * 2.4 + Math.abs(input.steer) * 0.25) * power, 0, 0.88));
    const lock = desiredSteer * (1 + slide * 1.4) + counter * slip * 0.38;
    this.steering = approach(
      this.steering, clamp(lock, -model.maxSteering, model.maxSteering),
      (Math.abs(lock) < Math.abs(this.steering) || counter ? 3.2 : 1.9) * dt,
    );
    const neutralBrake =
      Math.abs(throttle) < 0.01 ? (Math.abs(speed) < 0.35 ? 1 : 0.04) : 0;
    // Approximate longitudinal load transfer in addition to the actual spring
    // loads used by Rapier's friction limit. Brake torques are impulses per tick.
    const transfer = (Math.max(0, engine) / model.mass - brake * 10) *
      (model.height * 0.31) / (9.81 * model.wheelbase);
    const rearGrip = clamp(1 - slide * 0.95 + counter * 0.42, 0.05, 1);
    for (let i = 0; i < 4; i++) {
      const front = i < 2, locked = !front && input.handbrake;
      const load = front ? 1 - transfer : 1 + transfer;
      controller.setWheelSteering(i, front ? this.steering : 0);
      controller.setWheelEngineForce(i, locked ? 0 :
        engine * (front ? model.frontShare : 1 - model.frontShare) * 0.5);
      controller.setWheelBrake(i, model.brakeForce * dt *
        Math.max(Math.max(brake, neutralBrake) * (front ? 0.29 : 0.21), locked ? 0.32 : 0));
      controller.setWheelFrictionSlip(i, load * (front ? 2.1 : 0.65 + 1.55 * rearGrip));
      controller.setWheelSideFrictionStiffness(i, load * (front ? 0.85 : 0.9 * rearGrip));
    }
    if (
      Math.abs(throttle) > 0.01 ||
      Math.abs(input.steer) > 0.01 ||
      brake > 0.01 || input.handbrake
    )
      this.body.wakeUp();
    controller.updateVehicle(
      dt,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      (collider) => collider.parent()?.handle !== this.body.handle,
    );
    for (let i = 0; i < 4; i++) {
      this.suspension[i] =
        controller.wheelSuspensionLength(i) ?? this.suspension[i];
      this.wheelContact[i] = controller.wheelIsInContact(i);
      if (!(input.handbrake && i >= 2)) this.wheelSpin[i] =
        (this.wheelSpin[i] + (speed * dt) / this.model.wheelRadius) %
        (Math.PI * 2);
    }
    if (this.jets && !input.lift) this.jets.recharge(this.wheelContact);
    // A bounded aerodynamic governor cannot teleport through scenery or change heading.
    if (Math.abs(speed) > speedLimit && throttle * speed > 0) {
      const drag =
          -Math.sign(speed) *
          model.mass * Math.min(5, (Math.abs(speed) - speedLimit) * 2) *
          dt;
      this.body.applyImpulse(
        { x: forward.x * drag, y: forward.y * drag, z: forward.z * drag },
        true,
      );
    }
  }

  /** One fallback per active chassis when its driver had no input this tick. */
  finishInputStep() {
    if (!this.stepped) this.step(IDLE_INPUT);
    this.stepped = false;
  }

  unpark(driverId: string): boolean {
    if (
      this.disposed || this.unavailable ||
      !driverId ||
      (this.driverId !== null && this.driverId !== driverId)
    )
      return false;
    this.driverId = driverId;
    this.replicated = false;
    this.parked = false;
    this.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    this.attachController();
    return true;
  }

  /** Reuse only an applied, unoccupied fixed primary. The decoder returns
   * fresh copies, and direct Rapier writes can bypass game-owned flags. */
  matchesParkedReplica(state:VehicleState):boolean {
    if(!this.replicated || !this.parked || this.driverId!==null || this.jets ||
       this.disposed || this.stepped || this.unavailable || !this.wheelController ||
       state.id!==this.id || state.driverId!==null || state.parked!==true ||
       !validVehicleState(state) || !Object.is(state.steering,0) ||
       !Object.is(this.steering,0) || state.sleeping ||
       !samePosition(this.parking.position,state.position) ||
       !sameRotation(this.parking.rotation,state.rotation) ||
       !samePosition(state.parking.position,state.position) ||
       !sameRotation(state.parking.rotation,state.rotation) ||
       !samePosition(state.linvel,ZERO) || !samePosition(state.angvel,ZERO) ||
       !samePosition(state.force,ZERO) || !samePosition(state.torque,ZERO))return false;
    for(let i=0;i<4;i++){
      if(!Object.is(this.wheelSpin[i],state.wheelSpin[i]) ||
         !Object.is(this.suspension[i],state.wheelSuspension[i]) ||
         this.wheelContact[i]!==state.wheelContact[i])return false;
    }
    const body=this.body;
    if(!body.isFixed() || !body.isEnabled() || body.isSleeping() ||
       !samePosition(body.translation(),state.position) ||
       !sameRotation(body.rotation(),state.rotation) ||
       !samePosition(body.linvel(),ZERO) || !samePosition(body.angvel(),ZERO) ||
       !samePosition(body.userForce(),ZERO) || !samePosition(body.userTorque(),ZERO))return false;
    for(let i=0;i<4;i++)
      if(!Object.is(this.wheelController.wheelSteering(i),0))return false;
    return true;
  }

  /** Freeze in the CURRENT physical pose, retaining the collider and entity identity. */
  park() {
    this.parking = copyPose({
      position: this.position,
      rotation: this.rotation,
    });
    this.driverId = null;
    this.replicated = false;
    this.parked = true;
    this.jets?.stop();
    this.stepped = false;
    if (this.deferController) this.detachController();
    else this.attachController();
    this.steering = 0;
    this.body.setLinvel(ZERO, false);
    this.body.setAngvel(ZERO, false);
    this.body.resetForces(false);
    this.body.resetTorques(false);
    this.body.setBodyType(RAPIER.RigidBodyType.Fixed, false);
  }

  /** No physical bay is free at disconnect. Retain the identity and the last
   * pose solely for replication, with an inactive body and no visible proxy. */
  withdrawForRecovery() {
    if(!this.flying) throw new Error("Only an airborne Roadster can be withdrawn");
    this.body.setEnabled(false);
    this.park();
    this.unavailable=true;
  }

  /** Explicit recovery/admin operation; caller must first validate a safe empty pose. */
  reset(position?: Vec3, yaw?: number) {
    const parking = validPose(this.parking) ? this.parking : this.home;
    const target = position ?? parking.position;
    this.restore({
      id: this.id,
      ...(this.jets ? {jetCharge:this.jetCharge,jetThrust:0,jetDrive:0} : {}),
      driverId: this.driverId,
      parked: this.parked,
      parking: copyPose(parking),
      position: { ...target },
      rotation:
        yaw === undefined
          ? { ...parking.rotation }
          : { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) },
      linvel: { ...ZERO },
      angvel: { ...ZERO },
      steering: 0,
      force: { ...ZERO },
      torque: { ...ZERO },
      wheelSpin: [0, 0, 0, 0],
      wheelSuspension: [0.25, 0.25, 0.25, 0.25],
      wheelContact: [false, false, false, false],
      sleeping: false,
    });
    if (this.parked)
      this.parking = copyPose({
        position: this.position,
        rotation: this.rotation,
      });
  }

  /** Emergency recovery never samples a potentially corrupt body/controller.
   * Keep the vehicle entity identity, recreate its native dynamics and clear
   * contact/suspension caches. The caller supplies an independently safe pose. */
  recover(position = this.home.position, rotation = this.home.rotation) {
    if (this.disposed) throw new Error("Cannot recover a disposed vehicle");
    const pose = { position, rotation };
    if (!validPose(pose)) throw new TypeError("Invalid vehicle recovery pose");
    this.detachController();
    this.world.removeRigidBody(this.body);
    this.createPhysics(position, rotation);
    this.unavailable=false;
    this.replicated=false;
    this.jets?.reset();
    this.driverId = null;
    this.parked = false;
    this.steering = 0;
    this.wheelSpin.fill(0);
    this.suspension.fill(0.25);
    this.wheelContact.fill(false);
    this.park();
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  capture(): VehicleState {
    return {
      id: this.id,
      driverId: this.driverId,
      parked: this.parked,
      ...this.jets?.capture(),
      ...(this.unavailable ? {unavailable:true} : {}),
      parking: copyPose(this.parking),
      position: { ...this.position },
      rotation: { ...this.rotation },
      linvel: { ...this.body.linvel() },
      angvel: { ...this.body.angvel() },
      steering: this.steering,
      wheelSpin: [...this.wheelSpin],
      wheelSuspension: [...this.suspension],
      wheelContact: [...this.wheelContact],
      force: { ...this.body.userForce() },
      torque: { ...this.body.userTorque() },
      sleeping: this.body.isSleeping(),
    };
  }

  /**
   * Restore all game-owned dynamics. Rapier contact warm-start caches belong to the
   * world: use world.takeSnapshot/restoreSnapshot for exact whole-world rollback.
   * Wheel contacts/springs are recomputed on the next updateVehicle, never serialized
   * as collider handles; internal Rapier wheel spin is visual-only, so we own it here.
   */
  restore(state: VehicleState, replicated=false) {
    if (state.id !== this.id)
      throw new Error("Cannot restore another vehicle identity");
    if (!validVehicleState(state))
      throw new TypeError("Invalid vehicle physical state");
    this.driverId = state.driverId;
    this.replicated = replicated;
    this.parked = state.parked;
    this.jets?.restore(state);
    const wakeReplica=this.unavailable && !state.unavailable;
    this.unavailable=!!state.unavailable;
    if(this.unavailable)this.body.setEnabled(false);
    this.stepped = false;
    // A fixed remote replica is parked at the replicated position, not at
    // the last bay used by its driver. Keep proximity checks allocation-free.
    this.parking = copyPose(state.parked ? state : state.parking);
    this.steering = state.steering;
    this.wheelSpin = [...state.wheelSpin];
    this.suspension = [...state.wheelSuspension];
    this.wheelContact = [...state.wheelContact];
    this.body.setBodyType(
      state.parked ? RAPIER.RigidBodyType.Fixed : RAPIER.RigidBodyType.Dynamic,
      false,
    );
    this.body.setTranslation(state.position, false);
    this.body.setRotation(state.rotation, false);
    this.body.setLinvel(state.linvel, false);
    this.body.setAngvel(state.angvel, false);
    this.body.resetForces(false);
    this.body.resetTorques(false);
    this.body.addForce(state.force, false);
    this.body.addTorque(state.torque, false);
    if (state.parked && this.deferController) this.detachController();
    else {
      this.attachController();
      for (let i = 0; i < 4; i++)
        this.controller.setWheelSteering(i, i < 2 ? state.steering : 0);
    }
    if(wakeReplica)this.body.setEnabled(true);
    if (state.sleeping) this.body.sleep();
    else this.body.wakeUp();
    this.world.propagateModifiedBodyPositionsToColliders();
  }

  wheelPoses(): WheelPose[] {
    const position = this.position,
      rotation = this.rotation;
    return this.model.wheels.map((connection, i) => {
      const steering = i < 2 ? this.steering : 0,
        spin = this.wheelSpin[i],
        local = {
          x: connection.x,
          y: connection.y - this.suspension[i],
          z: connection.z,
        },
        turn = {
          x: 0,
          y: Math.sin(steering / 2),
          z: 0,
          w: Math.cos(steering / 2),
        },
        roll = { x: Math.sin(spin / 2), y: 0, z: 0, w: Math.cos(spin / 2) };
      return {
        index: i,
        position: plus(position, rotateVehicleVector(rotation, local)),
        rotation: multiply(multiply(rotation, turn), roll),
        steering,
        spin,
        suspensionLength: this.suspension[i],
        grounded: this.wheelContact[i],
      };
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.detachController();
    this.world.removeRigidBody(this.body);
  }
}
