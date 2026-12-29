import RAPIER from "@dimforge/rapier3d-compat";
import { stepRigidWorld } from "./physics-step";
import {
  B6_BOXES,
  BUILDINGS,
  BOUNDS,
  SPAWN,
  CAR_SPAWN,
  GROUND_RECTS,
  TREES,
  TERRAIN_COVERAGE,
} from "./world";
import {
  groundHeight,
  buildingBaseHeight,
  createTerrainTiles,
  terrainCollisionData,
  PARKING_SLOTS,
  REALITY_GROUND,
} from "./terrain";
import { groundRotation } from "./terrain-entities";
import type { Vec3, Input } from "./types";
import { FIXED_DT, type ActorState } from "./netcode";
import { B6_PROP_COLLISIONS } from "./b6-props";
import { B6_LAYOUT, B6_STAIR_MESHES } from "./b6-interior";
import { buildLandmarkPlan } from "./landmark-reality";
import {
  VehicleEntity,
  finiteVehiclePosition,
  vehicleExitAllowed,
  vehicleColliderPosition,
  validVehicleState,
  type VehiclePose,
  type VehicleRotation,
  type VehicleState,
} from "./vehicle";
import { VEHICLES, vehicleModel } from "./vehicle-models";
import { RoadTraffic } from "./traffic/controller";
import { sampleTransitVehicles, transitObstacles } from "./transit";
import { STREET_COLLISIONS } from "./streets";
import { buildCampusExteriorPlan } from "./campus-exterior";
import { buildOutdoorWorldPlan } from "./outdoor-world";
import { treeTrunkCollision } from "./vegetation";
import type { PhotogrammetryCollision } from "./photogrammetry-gameplay";
import { photogrammetryEntranceRepair } from "./photogrammetry-repairs";
import { getPhotogrammetryGroundPatchGeometry } from "./photogrammetry-ground";
import { buildingRoofGeometry } from "./building-roofs";
import { cadCollisionParts, hasCadBuilding, CAD_DOOR_DEFINITIONS, DORM_COPIES } from "./cad-buildings";
import { installDormCollisions } from "./dorm-collisions";
import { CadDoorPhysics, type CadDoorCapsuleProbe, type CadDoorObstacleProbe } from "./cad-door-physics";
import { cadDoorCollisionPartIds } from "./cad-doors";
import { multiplyQuaternions, rotateQuaternionVector } from "./quaternion";
export const CHARACTER_RADIUS = 0.25,
  CHARACTER_HALF_HEIGHT = 0.55;
const UPRIGHT: VehicleRotation = { x: 0, y: 0, z: 0, w: 1 };
let initialized: Promise<void> | undefined;
export const initPhysics = () => (initialized ??= RAPIER.init());
export class Simulation {
  world: RAPIER.World;
  actors = new Map<string, Actor>();
  readonly car: VehicleEntity;
  private readonly roadster?: VehicleEntity;
  private recoveryDelay=0;
  private trafficDuringRecovery?: {actors:Simulation["actors"];cars:Map<string,VehicleEntity>};
  readonly cars: ReadonlyMap<string, VehicleEntity>;
  readonly roadTraffic = new RoadTraffic();
  trafficBodies = new Map<string, RAPIER.RigidBody>();
  trafficAt = -Infinity;
  trafficCache: ReturnType<typeof transitObstacles> = [];
  trafficVelocities = new Map<string, { x: number; z: number }>();
  get parkedCar() {
    return this.car.parked ? this.car.collider : null;
  }
  walkingColliders = new Set<number>();
  groundColliders = new Set<number>();
  readonly buildingRoofColliders = new Map<string, RAPIER.Collider>();
  readonly doorPhysics: CadDoorPhysics;
  constructor(public readonly photogrammetry?: PhotogrammetryCollision) {
    this.world = new RAPIER.World({ x: 0, y: -18, z: 0 });
    this.world.timestep = FIXED_DT;
    if (photogrammetry) {
      const ground = this.world.createCollider(
        RAPIER.ColliderDesc.trimesh(
          photogrammetry.positions,
          photogrammetry.indices,
          RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
        ),
      );
      this.groundColliders.add(ground.handle);
      const patches = getPhotogrammetryGroundPatchGeometry();
      if (patches.indices.length) {
        const patch = this.world.createCollider(
          RAPIER.ColliderDesc.trimesh(
            new Float32Array(patches.positions),
            new Uint32Array(patches.indices),
            RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
          ),
        );
        this.groundColliders.add(patch.handle);
      }
      const approach = photogrammetryEntranceRepair();
      this.world.createCollider(
        RAPIER.ColliderDesc.trimesh(
          approach.positions,
          approach.indices,
          RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
        ),
      );
    } else {
      const terrain = terrainCollisionData(
        createTerrainTiles(GROUND_RECTS, TERRAIN_COVERAGE),
      );
      const ground = this.world.createCollider(
        RAPIER.ColliderDesc.trimesh(
          terrain.vertices,
          terrain.indices,
          RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
        ),
      );
      this.groundColliders.add(ground.handle);
      for (const plan of [
        buildLandmarkPlan({
          buildings: BUILDINGS.filter((building) => !hasCadBuilding(building.id)),
          baseElevation: (b) => buildingBaseHeight(b.points),
        }),
        buildCampusExteriorPlan(),
      ]) {
        const solid = plan.collision;
        if (solid.indices.length)
          this.world.createCollider(
            RAPIER.ColliderDesc.trimesh(
              new Float32Array(solid.positions),
              new Uint32Array(solid.indices),
              RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
            ),
          );
        if (plan.twoSidedRoofCollision.indices.length)
          this.createTwoSidedSurfaceCollider(plan.twoSidedRoofCollision);
        if (
          "twoSidedExteriorCollision" in plan &&
          plan.twoSidedExteriorCollision.indices.length
        )
          this.createTwoSidedSurfaceCollider(plan.twoSidedExteriorCollision);
      }
      for (const b of BUILDINGS) {
        if (b.name.endsWith("blok 6") || hasCadBuilding(b.id)) continue;
        const baseY = buildingBaseHeight(b.points);
        for (let i = 1; i < b.points.length; i++) {
          const [x, z] = b.points[i - 1],
            [nx, nz] = b.points[i];
          const length = Math.hypot(nx - x, nz - z);
          if (length < 0.2) continue;
          const bottom =
              Math.min(baseY, groundHeight(x, z), groundHeight(nx, nz)) - 0.15,
            height = b.height + baseY - bottom;
          this.solid(
            (x + nx) / 2,
            bottom + height / 2,
            (z + nz) / 2,
            0.5,
            height,
            length,
            Math.atan2(nx - x, nz - z),
          );
        }
        const roof = buildingRoofGeometry(b, baseY);
        if (roof?.indices.length)
          this.buildingRoofColliders.set(
            b.id,
            this.createTwoSidedSurfaceCollider(roof),
          );
      }
      const movingDoorParts = cadDoorCollisionPartIds(CAD_DOOR_DEFINITIONS);
      for (const part of cadCollisionParts().filter(part => !movingDoorParts.has(part.id)))
        this.world.createCollider(
          RAPIER.ColliderDesc.trimesh(
            part.positions,
            part.indices,
            RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
          ),
        );
      installDormCollisions(this.world, DORM_COPIES, movingDoorParts);
    }
    this.doorPhysics = new CadDoorPhysics(this.world, photogrammetry ? [] : CAD_DOOR_DEFINITIONS,
      { ignoredColliders: this.walkingColliders });
    for (const b of !photogrammetry && hasCadBuilding("53929071") ? [] : B6_BOXES)
      this.solid(
        b.x,
        b.y + B6_LAYOUT.foundationOffset,
        b.z,
        b.w,
        b.h,
        b.d,
        b.yaw,
      );
    for (const stair of !photogrammetry && hasCadBuilding("53929071") ? [] : B6_STAIR_MESHES)
      if (stair.collides && stair.indices.length)
        this.world.createCollider(
          RAPIER.ColliderDesc.trimesh(
            Float32Array.from(stair.positions),
            Uint32Array.from(stair.indices),
            RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
          ).setTranslation(0, B6_LAYOUT.foundationOffset, 0),
        );
    if (!photogrammetry) {
      for (const p of TREES) {
        const trunk = treeTrunkCollision(p);
        this.world.createCollider(
          RAPIER.ColliderDesc.cylinder(
            trunk.height / 2,
            trunk.radius,
          ).setTranslation(
            trunk.x,
            groundHeight(trunk.x, trunk.z) + trunk.height / 2,
            trunk.z,
          ),
        );
      }
      for (const b of STREET_COLLISIONS)
        this.solid(b.x, b.y, b.z, b.w, b.h, b.d, b.yaw);
      for (const b of buildOutdoorWorldPlan().colliders)
        this.solid(b.x, b.y, b.z, b.w, b.h, b.d, b.yaw);
    }
    for (const b of !photogrammetry && hasCadBuilding("53929071") ? [] : B6_PROP_COLLISIONS)
      this.solid(
        b.x,
        b.y + B6_LAYOUT.foundationOffset,
        b.z,
        b.w,
        b.h,
        b.d,
        b.yaw,
      );
    stepRigidWorld(this.world);
    this.car = this.createParkedCar(CAR_SPAWN);
    const cars = new Map([[this.car.id, this.car]]);
    for (const slot of photogrammetry ? [] : PARKING_SLOTS) {
      if (cars.has(slot.id)) throw new Error("Duplicate vehicle ID " + slot.id);
      const parked = this.createParkedCar(slot, slot.id);
      cars.set(slot.id, parked);
      if (parked.model === VEHICLES.roadster) this.roadster = parked;
    }
    this.cars = cars;
    const rail = (x: number, z: number, nx: number, nz: number) => {
      const lo = Math.min(groundHeight(x, z), groundHeight(nx, nz)),
        hi = Math.max(groundHeight(x, z), groundHeight(nx, nz));
      this.solid(
        (x + nx) / 2,
        (lo + hi) / 2 + 2.5,
        (z + nz) / 2,
        1,
        hi - lo + 6,
        Math.hypot(nx - x, nz - z) + 0.05,
        Math.atan2(nx - x, nz - z),
      );
    };
    for (let z = BOUNDS.minZ - 1; z < BOUNDS.maxZ + 1; z += 10)
      for (const x of [BOUNDS.minX - 1, BOUNDS.maxX + 1])
        rail(x, z, x, Math.min(BOUNDS.maxZ + 1, z + 10));
    for (let x = BOUNDS.minX - 1; x < BOUNDS.maxX + 1; x += 10)
      for (const z of [BOUNDS.minZ - 1, BOUNDS.maxZ + 1])
        rail(x, z, Math.min(BOUNDS.maxX + 1, x + 10), z);
    stepRigidWorld(this.world);
  }
  private createTwoSidedSurfaceCollider(data: {
    positions: number[];
    indices: number[];
  }) {
    // Roofs and visible closure panels are surfaces, not closed solids:
    // retain contacts from both sides without inventing duplicate faces.
    return this.world.createCollider(
      RAPIER.ColliderDesc.trimesh(
        new Float32Array(data.positions),
        new Uint32Array(data.indices),
        RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED,
      ),
    );
  }
  solid(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    yaw = 0,
  ) {
    return this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2)
        .setTranslation(x, y, z)
        .setRotation({
          x: 0,
          y: Math.sin(yaw / 2),
          z: 0,
          w: Math.cos(yaw / 2),
        }),
    );
  }
  surfaceHeight(x: number, z: number) {
    const nominal = groundHeight(x, z);
    if (!this.photogrammetry) return nominal;
    // Start close to the known ground, never at a canopy/roof height. This is
    // only a spawn/exit helper; movement uses the actual source trimesh.
    const ray = new RAPIER.Ray(
      { x, y: nominal + 0.6, z },
      { x: 0, y: -1, z: 0 },
    );
    const hit = this.world.castRayAndGetNormal(
      ray,
      3,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      (c) => this.groundColliders.has(c.handle),
    );
    return hit && hit.normal.y > 0.35
      ? ray.origin.y - hit.timeOfImpact
      : nominal;
  }
  setParkedCar(p: Vec3 | null, yaw = 0) {
    if (p && this.car.driverId === null) {
      this.car.park();
      this.car.reset({ x: p.x, y: p.y - 0.8, z: p.z }, yaw);
    }
  }
  restorePublicCar(state: VehicleState) {
    // A remote vehicle is a replicated obstacle, never a second local driver.
    const car = this.cars.get(state.id);
    if (car?.driverId !== null) return;
    if (car === this.car && car.matchesParkedReplica(state)) {
      // Pending writes on other bodies must still reach their colliders.
      this.world.propagateModifiedBodyPositionsToColliders();
      return;
    }
    const fixedReplica = car !== this.car || (state.parked && state.driverId === null);
    car.restore({ ...state, parked: true, driverId: null,
      ...(state.jetCharge!==undefined ? {flying:false,jetThrust:0,jetDrive:0}:{}),
    },fixedReplica);
  }
  /** Occupancy is checked after selection, so a busy car never selects its neighbour. */
  nearestCar(p: { x: number; z: number }, maxDistance = 5) {
    if (!(maxDistance >= 0)) return;
    let nearest: VehicleEntity | undefined;
    let best = maxDistance * maxDistance;
    for (const car of this.cars.values()) {
      if (car.unavailable) continue;
      const position = car.parked ? car.parking.position : car.position;
      const dx = p.x - position.x, dz = p.z - position.z;
      const distance = dx * dx + dz * dz;
      if (distance < best || (!nearest && distance === best)) {
        nearest = car;
        best = distance;
      }
    }
    return nearest;
  }
  /** Exits and respawns can move cars and pedestrians between world steps.
   * Check their current colliders even when the spatial index still lags. */
  private placementBlocked(
    collider: RAPIER.Collider,
    position: Vec3,
    rotation = UPRIGHT,
    relocating?: VehicleEntity,
  ) {
    const shape = collider.shape;
    if (this.world.intersectionWithShape(
      position, rotation, shape, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined, collider, relocating?.body ?? collider.parent() ?? undefined,
    )) return true;
    for (const car of this.cars.values())
      if (!car.unavailable && car !== relocating && car.collider !== collider &&
          car.collider.intersectsShape(shape, position, rotation))
        return true;
    for (const actor of this.actors.values())
      if (!actor.vehicle && actor.collider !== collider &&
          actor.collider.intersectsShape(shape, position, rotation))
        return true;
    return false;
  }
  exitPosition(actor: Actor): Vec3 | null {
    if (actor.vehicle && !vehicleExitAllowed(actor.car.exitSpeed)) return null;
    const p = actor.position, yaw = actor.yaw;
    for (const angle of [yaw + Math.PI / 2, yaw - Math.PI / 2, yaw + Math.PI, yaw]) {
      const candidate = {
        x: p.x + Math.sin(angle) * 2.7,
        y: 0,
        z: p.z + Math.cos(angle) * 2.7,
      };
      candidate.y =
        this.surfaceHeight(candidate.x, candidate.z) +
        CHARACTER_HALF_HEIGHT +
        CHARACTER_RADIUS +
        0.12;
      if (
        candidate.x < BOUNDS.minX + 1 ||
        candidate.x > BOUNDS.maxX - 1 ||
        candidate.z < BOUNDS.minZ + 1 ||
        candidate.z > BOUNDS.maxZ - 1
      )
        continue;
      if (actor.vehicle && Math.abs(candidate.y - p.y) > 1.2) continue;
      if (!this.placementBlocked(actor.collider, candidate)) return candidate;
    }
    return null;
  }
  cameraDistance(from: Vec3, to: Vec3, actor: Actor) {
    const dx = to.x - from.x,
      dy = to.y - from.y,
      dz = to.z - from.z,
      length = Math.hypot(dx, dy, dz);
    if (length < 0.01) return length;
    const velocity = {
      x: dx / length,
      y: dy / length,
      z: dz / length,
    };
    const hit = this.world.castShape(
      from,
      { x: 0, y: 0, z: 0, w: 1 },
      velocity,
      new RAPIER.Ball(0.22),
      0.01,
      length,
      true,
      undefined,
      undefined,
      actor.collider,
      actor.vehicle ? actor.car.body : actor.body,
      (c) => !this.walkingColliders.has(c.handle),
    );
    return hit ? Math.max(0.2, hit.time_of_impact - 0.03) : length;
  }
  hasLineOfSight(from: Vec3, to: Vec3, actor: Actor) {
    const dx = to.x - from.x,
      dy = to.y - from.y,
      dz = to.z - from.z,
      length = Math.hypot(dx, dy, dz);
    if (length < 0.1) return true;
    const hit = this.world.castRay(
      new RAPIER.Ray(from, { x: dx / length, y: dy / length, z: dz / length }),
      length,
      true,
      undefined,
      undefined,
      actor.collider,
      actor.vehicle ? actor.car.body : actor.body,
      (c) => !this.walkingColliders.has(c.handle),
    );
    return !hit || hit.timeOfImpact >= length - 0.3;
  }
  floorHeight(x: number, z: number, footY: number, actor: Actor) {
    const ray = new RAPIER.Ray(
      { x, y: footY + 0.45, z },
      { x: 0, y: -1, z: 0 },
    );
    const hit = this.world.castRayAndGetNormal(
      ray,
      1.2,
      true,
      undefined,
      undefined,
      actor.collider,
      actor.body,
      (c) => !this.walkingColliders.has(c.handle),
    );
    return hit && hit.normal.y > 0.45
      ? ray.origin.y - hit.timeOfImpact
      : undefined;
  }
  safeWalkingPosition(actor: Actor, position: Vec3): Vec3 | undefined {
    const { x, y, z } = position;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
      x < BOUNDS.minX || x > BOUNDS.maxX || z < BOUNDS.minZ || z > BOUNDS.maxZ) return;
    const foot = y - CHARACTER_HALF_HEIGHT - CHARACTER_RADIUS;
    const floor = this.floorHeight(x, z, foot, actor);
    if (floor === undefined || Math.abs(floor - foot) > 0.28) return;
    const pose = { x, y: floor + CHARACTER_HALF_HEIGHT + CHARACTER_RADIUS + 0.04, z };
    if (!this.placementBlocked(actor.collider, pose)) return pose;
  }
  add(id: string, p: Vec3 = SPAWN) {
    if (p === SPAWN && this.photogrammetry)
      p = { ...SPAWN, y: this.surfaceHeight(SPAWN.x, SPAWN.z) + 1 };
    const actor = new Actor(this, id, p);
    this.actors.set(id, actor);
    return actor;
  }
  /** Explicit user recovery is independent of the broken pose and exit-speed
   * rule. Never teleport another driver's shared car. */
  respawnActor(id: string): boolean {
    const actor = this.actors.get(id);
    if (!actor) return false;
    const car = actor.ownsCar ? actor.car : undefined;
    const destination = car && this.recoveryPose(car);
    if (car && !destination) return false;
    const foot = this.recoveryFoot(actor, destination);
    if (!foot) return false;
    // Both destinations are valid before replacing either native body.
    if (car && destination) car.recover(destination.position, destination.rotation);
    actor.resetOnFoot(foot);
    return true;
  }
  private recoveryFoot(actor: Actor, destination?: VehiclePose) {
    const car = destination && actor.car;
    const center = destination && vehicleColliderPosition(destination, actor.car.model);
    const capsule = actor.collider.shape;
    // Prefer the exact original spawn, then test eight directions in rings
    // spaced by one capsule diameter plus 10 cm, up to 3 m from spawn.
    for (let ring = 0; ring <= 5; ring++) {
      const radius = ring * (2 * CHARACTER_RADIUS + 0.1);
      for (let i = 0; i < (ring ? 8 : 1); i++) {
        const angle = i * Math.PI / 4;
        const x = SPAWN.x + Math.cos(angle) * radius;
        const z = SPAWN.z + Math.sin(angle) * radius;
        const ground = this.surfaceHeight(x, z);
        const position = { x, y: ground + 1, z };
        if (this.placementBlocked(actor.collider, position, UPRIGHT, car)) continue;
        if (car && destination && center && car.collider.shape.intersectsShape(
          center, destination.rotation, capsule, position, UPRIGHT,
        )) continue;
        if (ring) {
          const floor = this.floorHeight(x, z, ground, actor);
          if (floor === undefined || Math.abs(floor - ground) > 0.1) continue;
        }
        return position;
      }
    }
  }
  private parkingPose(x: number, z: number, yaw: number, id?: string): VehiclePose {
    const model = vehicleModel(id);
    return {
      position: { x, y: this.surfaceHeight(x, z) - 0.0112, z },
      rotation: groundRotation(x, z, yaw, model.length, model.width, (x, z) => this.surfaceHeight(x, z)),
    };
  }
  private createParkedCar(
    { x, z, yaw }: { x: number; z: number; yaw: number },
    id?: string,
  ) {
    const { position, rotation } = this.parkingPose(x, z, yaw, id);
    return new VehicleEntity(this.world, position, {
      id,
      rotation,
      parked: true,
      deferController: id !== undefined,
    });
  }
  private *recoveryPoses(car: VehicleEntity) {
    yield car.getHomePose();
    for (const other of this.cars.values())
      if (other !== car) yield other.getHomePose();
    if (this.photogrammetry) return;
    // One sideways car can block two home bays. Try the centres between
    // adjacent painted lines in the same north/south parking row.
    const lines = REALITY_GROUND.paintLines;
    for (let i = 1; i < lines.length; i++) {
      const [[x, z], [, end]] = lines[i - 1].points;
      const [[nx, nz], [, nextEnd]] = lines[i].points;
      if (z === nz && end === nextEnd)
        yield this.parkingPose((x + nx) / 2, (z + end) / 2, Math.PI, car.id);
    }
  }
  private recoveryPose(car: VehicleEntity) {
    for (const pose of this.recoveryPoses(car))
      if (!this.placementBlocked(car.collider, vehicleColliderPosition(pose, car.model), pose.rotation))
        return pose;
  }
  recoverOwnedCar(actor: Actor, authority?: VehicleState) {
    if (!actor.ownsCar) return true;
    const car = actor.car;
    const pose = authority?.id === car.id && authority.parked && validVehicleState(authority)
      ? authority : this.recoveryPose(car);
    if (!pose) return false;
    car.recover(pose.position, pose.rotation);
    return true;
  }
  /** Disconnect cannot leave a fixed obstacle overhead. A failed manual R
   * still leaves the original driver and input epoch completely untouched. */
  disconnectVehicle(actor:Actor): VehicleEntity | undefined {
    const car=actor.car;
    if(car.driverId!==actor.id)return;
    if(car.flying && !this.recoverOwnedCar(actor)) {
      car.withdrawForRecovery();
      this.recoveryDelay=60;
      const cars=new Map(this.cars);
      cars.delete(car.id);
      this.trafficDuringRecovery={actors:this.actors,cars};
    }
    if(actor.vehicle)actor.setVehicle(false);
    else if(car.driverId===actor.id)car.park();
    return car;
  }
  private retryRecovery() {
    if(--this.recoveryDelay>0)return;
    const car=this.roadster;
    if(car?.unavailable){
      const target=this.recoveryPose(car);
      if(!target){this.recoveryDelay=60;return}
      car.recover(target.position,target.rotation);
    }
    this.trafficDuringRecovery=undefined;
  }

  remove(id: string) {
    const a = this.actors.get(id);
    if (a) {
      this.disconnectVehicle(a);
      this.walkingColliders.delete(a.collider.handle);
      this.world.removeRigidBody(a.body);
      this.world.removeCharacterController(a.controller);
      this.actors.delete(id);
    }
  }
  tick(now = Date.now()) {
    if(this.recoveryDelay)this.retryRecovery();
    if (now - this.trafficAt >= 33 || now < this.trafficAt) {
      const frame = sampleTransitVehicles(now, this.roadTraffic, this.trafficDuringRecovery ?? this);
      this.trafficCache = transitObstacles(frame);
      this.trafficAt = now;
      this.trafficVelocities = new Map(
        [...frame.buses, ...frame.traffic].map((v) => [
          v.id,
          { x: Math.sin(v.yaw) * v.speed, z: Math.cos(v.yaw) * v.speed },
        ]),
      );
    }
    const obstacles = this.trafficCache,
      ids = new Set(obstacles.map((o) => o.id));
    for (const [id, body] of this.trafficBodies)
      if (!ids.has(id)) {
        this.world.removeRigidBody(body);
        this.trafficBodies.delete(id);
      }
    for (const obstacle of obstacles) {
      const q = this.photogrammetry
        ? groundRotation(
            obstacle.position.x,
            obstacle.position.z,
            obstacle.yaw,
            obstacle.dimensions.z,
            obstacle.dimensions.x,
            (x, z) => this.surfaceHeight(x, z),
          )
        : obstacle.rotation;
      let body = this.trafficBodies.get(obstacle.id);
      if (!body) {
        body = this.world.createRigidBody(
          RAPIER.RigidBodyDesc.kinematicPositionBased()
            .setTranslation(
              obstacle.position.x,
              obstacle.position.y +
                this.surfaceHeight(obstacle.position.x, obstacle.position.z) -
                groundHeight(obstacle.position.x, obstacle.position.z),
              obstacle.position.z,
            )
            .setRotation(q),
        );
        this.world.createCollider(
          RAPIER.ColliderDesc.cuboid(
            obstacle.dimensions.x / 2,
            obstacle.dimensions.y / 2,
            obstacle.dimensions.z / 2,
          ),
          body,
        );
        this.trafficBodies.set(obstacle.id, body);
      }
      const velocity = this.trafficVelocities.get(obstacle.id)!,
        ahead = Math.max(0, now - this.trafficAt) / 1000;
      body.setNextKinematicTranslation({
        x: obstacle.position.x + velocity.x * ahead,
        y:
          obstacle.position.y +
          this.surfaceHeight(
            obstacle.position.x + velocity.x * ahead,
            obstacle.position.z + velocity.z * ahead,
          ) -
          groundHeight(obstacle.position.x, obstacle.position.z),
        z: obstacle.position.z + velocity.z * ahead,
      });
      body.setNextKinematicRotation(q);
    }
    if (this.roadster?.parked) this.roadster.rechargeParked();
    for (const car of this.cars.values())
      if (!car.parked) car.finishInputStep();
    stepRigidWorld(this.world);
  }
  doorCapsules(): CadDoorCapsuleProbe[] {
    return [...this.actors.values()].filter(actor => !actor.vehicle).map(actor => ({
      id: actor.id, current: actor.position, next: actor.body.nextTranslation(),
      radius: CHARACTER_RADIUS, halfHeight: CHARACTER_HALF_HEIGHT, skin: .02,
    }));
  }
  /** Only interaction events allocate these probes. The parked car remains a
   * movable gameplay obstacle even when Rapier freezes its body as Fixed. */
  doorObstacles(): CadDoorObstacleProbe[] {
    const result: CadDoorObstacleProbe[] = [];
    const add = (id: string, collider: RAPIER.Collider, body: RAPIER.RigidBody,
      velocity: Vec3, angular: Vec3, skin: number) => {
      const p=collider.translation(), rotation=collider.rotation(), origin=body.translation();
      const speed=Math.hypot(angular.x,angular.y,angular.z), half=speed*FIXED_DT/2;
      const scale=speed>1e-12?Math.sin(half)/speed:0;
      const delta={x:angular.x*scale,y:angular.y*scale,z:angular.z*scale,w:Math.cos(half)};
      const offset=rotateQuaternionVector(delta,{x:p.x-origin.x,y:p.y-origin.y,z:p.z-origin.z});
      result.push({id,collider,skin,next:{
        position:{x:origin.x+velocity.x*FIXED_DT+offset.x,y:origin.y+velocity.y*FIXED_DT+offset.y,z:origin.z+velocity.z*FIXED_DT+offset.z},
        rotation:multiplyQuaternions(delta,rotation),
      }});
    };
    const zero={x:0,y:0,z:0};
    for (const car of this.cars.values())
      if(!car.unavailable) add(car.id, car.collider, car.body, car.parked ? zero : car.body.linvel(),
        car.parked ? zero : car.body.angvel(), .03);
    for (const [id,body] of this.trafficBodies) {
      const velocity=this.trafficVelocities.get(id);
      // Timetable traffic updates its next pose inside tick(). Cover its last
      // known velocity and a conservative local margin during this event.
      for (let i=0;i<body.numColliders();i++) add(id,body.collider(i),body,
        {x:velocity?.x??0,y:0,z:velocity?.z??0},zero,.25);
    }
    return result;
  }
  dispose() {
    this.doorPhysics.dispose();
    this.world.free();
  }
}
export class Actor {
  body!: RAPIER.RigidBody;
  collider!: RAPIER.Collider;
  controller!: RAPIER.KinematicCharacterController;
  private footYaw = 0;
  private footSpeed = 0;
  private drivenCar?: VehicleEntity;
  get car() {
    return this.drivenCar ?? this.sim.car;
  }
  get ownsCar() {
    return this.car.driverId === this.id ||
      (this.drivenCar !== undefined && this.drivenCar.driverId === null);
  }
  get yaw() {
    return this.vehicle ? this.car.yaw : this.footYaw;
  }
  set yaw(value: number) {
    this.footYaw = value;
  }
  get speed() {
    return this.vehicle ? this.car.speed : this.footSpeed;
  }
  set speed(value: number) {
    this.footSpeed = value;
  }
  vertical = 0;
  vehicle = false;
  grounded = false;
  constructor(
    public sim: Simulation,
    public id: string,
    p: Vec3,
  ) {
    this.createPhysics(p);
  }
  private createPhysics(p: Vec3) {
    const sim = this.sim;
    this.body = sim.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
        p.x,
        p.y,
        p.z,
      ),
    );
    this.collider = sim.world.createCollider(
      RAPIER.ColliderDesc.capsule(CHARACTER_HALF_HEIGHT, CHARACTER_RADIUS),
      this.body,
    );
    sim.walkingColliders.add(this.collider.handle);
    this.controller = sim.world.createCharacterController(0.02);
    this.controller.enableAutostep(0.22, 0.1, false);
    this.controller.enableSnapToGround(0.25);
    this.controller.setSlideEnabled(true);
  }
  /** Replace native kinematic/controller state without reading old translation,
   * rotation, velocity, next target or the vehicle's potentially invalid pose. */
  resetOnFoot(position: Vec3, yaw = 0) {
    if (!finiteVehiclePosition(position) || !Number.isFinite(yaw))
      throw new TypeError("Invalid actor recovery pose");
    this.sim.walkingColliders.delete(this.collider.handle);
    this.sim.world.removeCharacterController(this.controller);
    this.sim.world.removeRigidBody(this.body);
    this.assignCar(undefined);
    this.footYaw = yaw;
    this.footSpeed = 0;
    this.vertical = 0;
    this.grounded = false;
    this.createPhysics(position);
    this.body.setNextKinematicTranslation(position);
    this.sim.world.propagateModifiedBodyPositionsToColliders();
  }
  get position() {
    if (this.vehicle) {
      const p = this.car.position;
      return { x: p.x, y: p.y + 0.8, z: p.z };
    }
    return this.body.translation();
  }
  setPosition(p: Vec3) {
    if (this.vehicle) {
      this.car.reset({ x: p.x, y: p.y - 0.8, z: p.z }, this.yaw);
      return;
    }
    this.body.setTranslation(p, true);
    this.body.setNextKinematicTranslation(p);
    this.sim.world.propagateModifiedBodyPositionsToColliders();
    this.vertical = 0;
    this.grounded = false;
  }
  private availableCar(carId: string) {
    const car = this.sim.cars.get(carId);
    if (!car) throw new Error("Neznámé auto.");
    if (car.driverId !== null && car.driverId !== this.id)
      throw new Error("Auto právě používá jiný hráč.");
    return car;
  }
  private assignCar(car: VehicleEntity | undefined) {
    if (this.drivenCar !== car && this.drivenCar?.driverId === this.id)
      this.drivenCar.park();
    this.drivenCar = car;
    this.vehicle = !!car;
  }
  setVehicle(enabled: boolean, carId?: string) {
    if (enabled === this.vehicle) {
      if (enabled && carId !== undefined && carId !== this.car.id)
        throw new Error("Nejdřív vystup z auta.");
      return;
    }
    if (enabled) {
      const car = this.availableCar(carId ?? this.sim.car.id);
      if (!car.unpark(this.id)) throw new Error("Auto právě používá jiný hráč.");
      this.assignCar(car);
      this.body.setEnabled(false);
      return;
    }
    const p = this.position;
    this.footYaw = this.yaw;
    this.assignCar(undefined);
    this.body.setEnabled(true);
    this.footSpeed = 0;
    this.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    this.setPosition(p);
  }
  capture(): ActorState {
    return {
      position: { ...this.position },
      yaw: this.yaw,
      speed: this.speed,
      vertical: this.vertical,
      grounded: this.grounded,
      vehicle: this.vehicle,
      vehicleState: this.vehicle ? this.car.capture() : undefined,
    };
  }
  restore(state: ActorState, hard = false) {
    if (hard && !state.vehicle) {
      if (!this.sim.recoverOwnedCar(this, state.vehicleState)) return;
      this.resetOnFoot(state.position, state.yaw);
      this.footSpeed = Number.isFinite(state.speed) ? state.speed : 0;
      this.vertical = Number.isFinite(state.vertical) ? state.vertical : 0;
      this.grounded = state.grounded;
      return;
    }
    if (state.vehicle && state.vehicleState) {
      // Prediction uses the local actor ID, even when the authoritative peer
      // has a different session ID. Validate the new car before releasing the old one.
      const car = this.availableCar(state.vehicleState.id);
      car.restore({ ...state.vehicleState, driverId: this.id, parked: false });
      this.assignCar(car);
      this.body.setEnabled(false);
      this.vertical = state.vertical;
      this.grounded = state.grounded;
      return;
    }
    if (this.vehicle !== state.vehicle) this.setVehicle(state.vehicle);
    this.setPosition(state.position);
    this.yaw = state.yaw;
    this.speed = state.speed;
    this.vertical = state.vertical;
    this.grounded = state.grounded;
    this.body.setRotation(
      state.vehicle
        ? { x: 0, y: Math.sin(this.yaw / 2), z: 0, w: Math.cos(this.yaw / 2) }
        : { x: 0, y: 0, z: 0, w: 1 },
      true,
    );
    this.sim.world.propagateModifiedBodyPositionsToColliders();
  }
  step(input: Input, dt = FIXED_DT) {
    if (this.vehicle) {
      const car = this.car;
      car.step(
        { throttle: input.z, steer: input.x, handbrake: input.jump, lift: input.run, roll: input.roll },
        dt,
      );
      this.grounded = car.grounded;
      this.vertical = car.body.linvel().y;
      return;
    }
    const n = Math.max(1, Math.hypot(input.x, input.z)),
      speed = input.run ? 7 : 4.6;
    const dx = (input.x / n) * speed * dt,
      dz = (input.z / n) * speed * dt;
    this.speed = Math.hypot(dx, dz) / dt;
    if (this.speed > 0.1) this.yaw = Math.atan2(dx, dz);
    if (this.grounded) {
      this.vertical = -0.3;
      if (input.jump) this.vertical = 6;
    }
    this.vertical = Math.max(-20, this.vertical - 18 * dt);
    this.controller.computeColliderMovement(
      this.collider,
      { x: dx, y: this.vertical * dt, z: dz },
      undefined,
      undefined,
      (c) =>
        c.handle !== this.collider.handle &&
        !this.sim.walkingColliders.has(c.handle),
    );
    const delta = this.controller.computedMovement(),
      p = this.position;
    this.speed = Math.hypot(delta.x, delta.z) / dt;
    this.grounded = this.controller.computedGrounded();
    // Rapier's convex sweep can produce millimetre-scale rises on a perfectly
    // flat heightfield at large X. Resolve the flat contact against its actual
    // ray surface; preserve jumps, stairs, ramps and any prop above the ground.
    if (this.vertical <= 0 && !input.jump) {
      const ray = new RAPIER.Ray(
        { x: p.x + delta.x, y: p.y + 0.1, z: p.z + delta.z },
        { x: 0, y: -1, z: 0 },
      );
      const support = this.sim.world.castRayAndGetNormal(
        ray,
        1.1,
        true,
        undefined,
        undefined,
        this.collider,
        this.body,
        (c) => !this.sim.walkingColliders.has(c.handle),
      );
      if (
        support &&
        this.sim.groundColliders.has(support.collider.handle) &&
        support.normal.y > 0.999
      ) {
        const expected =
          ray.origin.y -
          support.timeOfImpact +
          CHARACTER_HALF_HEIGHT +
          CHARACTER_RADIUS +
          0.0201;
        // Stay within one 20mm skin plus the 5mm grounded downward step.
        // The nearest support must still be actual near-flat terrain.
        if (Math.abs(p.y + delta.y - expected) < 0.025) {
          delta.y = expected - p.y;
          this.grounded = true;
        }
      }
    }
    if (this.grounded && this.vertical < 0) this.vertical = 0;
    this.body.setNextKinematicTranslation({
      x: p.x + delta.x,
      y: p.y + delta.y,
      z: p.z + delta.z,
    });
    if (p.y < groundHeight(p.x, p.z) - 8) this.setPosition(SPAWN);
  }
}
