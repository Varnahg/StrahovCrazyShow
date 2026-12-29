import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import { FIXED_DT } from "../shared/netcode";
import { PARKING_SLOTS } from "../shared/terrain";
import { FLEET_MODELS, VEHICLES, type VehicleModel } from "../shared/vehicle-models";
import { VehicleEntity, rotateVehicleVector, vehicleExitAllowed } from "../shared/vehicle";

await RAPIER.init();

function rig(t: TestContext, model: VehicleModel) {
  const id = [...FLEET_MODELS].find(([, m]) => m === model)![0];
  const world = new RAPIER.World({x:0, y:-18, z:0});
  world.timestep = FIXED_DT;
  world.integrationParameters.numSolverIterations = 8;
  world.createCollider(RAPIER.ColliderDesc.cuboid(2000,1,2000).setTranslation(0,-1,0));
  world.step();
  const car = new VehicleEntity(world, {x:0, y:0.1, z:0}, {id});
  t.after(() => world.free());
  car.unpark("driver");
  const tick = (steps: number, throttle = 0, steer = 0, handbrake = false) => {
    for(let i=0; i<steps; i++) {
      car.step({throttle, steer, handbrake});
      world.step();
      assert.ok(rotateVehicleVector(car.rotation,{x:0,y:1,z:0}).y > 0.8, model.name + " roll");
    }
  };
  tick(120);
  const slip = () => {
    const a=rotateVehicleVector(car.rotation,{x:1,y:0,z:0}), v=car.body.linvel();
    return Math.atan2(a.x*v.x + a.y*v.y + a.z*v.z, car.speed);
  };
  return {world, car, tick, slip};
}

test("every persistent identity has an explicit model, with common cars outnumbering special variants", () => {
  const ids = ["campus-car", ...PARKING_SLOTS.map(s=>s.id)];
  assert.deepEqual([...FLEET_MODELS.keys()].sort(), ids.sort());
  const counts = Object.values(VEHICLES).map(m => ids.filter(id=>FLEET_MODELS.get(id)===m).length);
  assert.deepEqual(counts, [4,1,2,3,7,5,2,1]);
  assert.equal(new Set(Object.values(VEHICLES).map(m => m.wheelbase / Math.tan(m.maxSteering))).size,8);
});

for (const model of Object.values(VEHICLES)) {
  test(model.name + " · axle forces, governor, full-speed CCD against a 5 cm wall", t => {
    const {world, car, tick} = rig(t,model);
    tick(1,1);
    const front = car.controller.wheelEngineForce(0)!, rear = car.controller.wheelEngineForce(2)!;
    assert.ok(Math.abs(front / (front+rear) - model.frontShare) < 1e-5);
    tick(800,1);
    assert.ok(car.speed > model.maxForwardSpeed-1 && car.speed <= model.maxForwardSpeed, String(car.speed));
    const wall = car.position.z + 8;
    world.createCollider(RAPIER.ColliderDesc.cuboid(20,5,0.025).setTranslation(0,4,wall));
    let deepest = -Infinity;
    for (let i=0; i<95; i++) {
      tick(1, i < 32 ? 1 : 0, 0, i >= 32);
      const center = car.collider.translation();
      const half = (car.collider.shape as RAPIER.Cuboid).halfExtents;
      for (const x of [-half.x, half.x])
        for (const y of [-half.y, half.y])
          for (const z of [-half.z, half.z]) {
            const corner = rotateVehicleVector(car.rotation,{x,y,z});
            deepest = Math.max(deepest, center.z + corner.z - wall + 0.025);
          }
    }
    assert.ok(deepest > -0.05 && deepest < 0.035, String(deepest));
    assert.ok(car.exitSpeed < 0.4, String(car.exitSpeed));
  });

  test(model.name + " · rear lock, slip, countersteer, recovery and replay", t => {
    const {car,tick,slip} = rig(t,model);
    car.body.setLinvel({x:5,y:0,z:0},true);
    assert.ok(!vehicleExitAllowed(car.exitSpeed));
    car.body.setLinvel({x:0,y:0,z:17},true);
    const start = car.capture();
    tick(40,1,1);
    assert.ok(Math.abs(slip()) < 0.08);
    car.restore(start);
    tick(40,1,1,true);
    const drift = car.capture();
    assert.ok(slip() < -0.18 && slip() > -0.85, String(slip()));
    assert.equal(drift.wheelSpin[2],start.wheelSpin[2]);
    assert.ok(car.controller.wheelSuspensionForce(0)! > car.controller.wheelSuspensionForce(2)!);
    tick(18,0.6,-1);
    assert.ok(Math.abs(car.body.angvel().y) < drift.angvel.y * 0.65);
    tick(90,0.6);
    assert.ok(Math.abs(slip()) < 0.02);
    const position = car.position;
    car.restore(drift);
    tick(18,0.6,-1);
    tick(90,0.6);
    assert.ok(Math.hypot(car.position.x-position.x,car.position.z-position.z)<0.01);
  });
}
