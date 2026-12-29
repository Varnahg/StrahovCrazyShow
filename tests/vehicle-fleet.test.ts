import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { respawnServerPlayer } from "../server/respawn";
import { TimelineInputQueue } from "../shared/input-timeline";
import { initPhysics, Simulation } from "../shared/simulation";
import { groundHeight, PARKING_SLOTS } from "../shared/terrain";
import { groundRotation } from "../shared/terrain-entities";
import { DEFAULT_PROFILE, type Vec3 } from "../shared/types";
import { validVehicleState } from "../shared/vehicle";
import { CAR_SPAWN, SPAWN } from "../shared/world";

await initPhysics();
const [first, second, third] = PARKING_SLOTS;
const idle = { seq: 0, x: 0, z: 0, yaw: 0, jump: false };

function campus(t: TestContext) {
  const sim = new Simulation();
  t.after(() => sim.dispose());
  return sim;
}

function collidersAt(sim: Simulation, point: Vec3) {
  const handles: number[] = [];
  sim.world.intersectionsWithPoint(point, (collider) => {
    handles.push(collider.handle);
    return true;
  });
  return handles;
}

test("all 24 mapped bays keep one chassis each and reuse it across entry and exit", (t) => {
  const sim = campus(t);
  assert.equal(sim.cars.size, 25);
  assert.equal(sim.cars.get("campus-car"), sim.car);
  assert.equal(sim.nearestCar(SPAWN), sim.car);
  assert.equal(sim.nearestCar(SPAWN, 3.99), undefined);
  assert.equal(sim.nearestCar(CAR_SPAWN, 0), sim.car);
  assert.equal(sim.nearestCar(CAR_SPAWN, -1), undefined);
  assert.equal(sim.world.vehicleControllers.size, 1);
  const actor = sim.add("driver");
  for (const slot of PARKING_SLOTS) {
    const car = sim.cars.get(slot.id)!;
    const { body, collider } = car;
    assert.equal(sim.nearestCar(slot), car);
    assert.deepEqual(collidersAt(sim, collider.translation()), [collider.handle]);
    assert.equal(body.isFixed(), true);
    assert.equal(body.numColliders(), 1);
    assert.deepEqual({ ...car.position }, {
      x: Math.fround(slot.x),
      y: Math.fround(groundHeight(slot.x, slot.z) - 0.0112),
      z: Math.fround(slot.z),
    });
    const q = groundRotation(slot.x, slot.z, slot.yaw, car.model.length, car.model.width);
    assert.equal(sim.world.intersectionWithShape(
      collider.translation(), collider.rotation(), collider.shape, undefined, undefined, collider, body,
    ), null, "unobstructed full-size chassis " + slot.id);
    for (const k of ["x", "y", "z", "w"] as const)
      assert.ok(Math.abs(car.rotation[k] - q[k]) < 1e-6);
    actor.setVehicle(true, slot.id);
    assert.equal(actor.car, car);
    assert.ok(sim.exitPosition(actor), 'exit for ' + slot.id);
    assert.equal(body.isDynamic(), true);
    assert.equal(actor.body.isEnabled(), false);
    assert.equal(car.driverId, actor.id);
    assert.equal(car.controller.numWheels(), 4);
    assert.equal(sim.world.vehicleControllers.size, 2);
    actor.setVehicle(false);
    assert.equal(body.isFixed(), true);
    assert.equal(car.body, body);
    assert.equal(car.collider, collider);
    assert.equal(car.driverId, null);
    assert.equal(actor.car, sim.car);
    assert.equal(sim.world.vehicleControllers.size, 1);
  }
  actor.setVehicle(true);
  assert.equal(actor.car, sim.car);
  assert.equal(sim.car.driverId, actor.id);
  assert.equal(sim.parkedCar, null);
});

test("neighbouring drivers accelerate independently and vacate their actual bays", (t) => {
  const sim = campus(t), a = sim.add("a"), b = sim.add("b");
  const untouched = sim.car.capture();
  a.setVehicle(true, first.id);
  assert.equal(sim.nearestCar(first), a.car, "do not skip an occupied car");
  assert.throws(() => b.setVehicle(true, first.id), /jiný hráč/);
  assert.throws(() => b.setVehicle(true, "missing"), /Neznámé/);
  assert.equal(b.vehicle, false);
  assert.equal(b.body.isEnabled(), true);
  b.setVehicle(true, second.id);
  assert.throws(() => a.setVehicle(true, third.id), /vystup/);
  assert.throws(() => b.restore(a.capture()), /jiný hráč/);
  assert.equal(b.car.id, second.id);
  const carA = a.car, carB = b.car;
  const originA = carA.collider.translation(), originB = carB.collider.translation();
  const stepsA = t.mock.method(carA, "step"), stepsB = t.mock.method(carB, "step");
  const parkedSteps = t.mock.method(sim.car, "step");
  for (let i = 0; i < 56; i++) {
    a.step({ ...idle, z: -1 });
    b.step({ ...idle, z: 1 });
    sim.tick(0);
  }
  assert.equal(stepsA.mock.callCount(), 56);
  assert.equal(stepsB.mock.callCount(), 56);
  assert.ok(a.grounded && b.grounded);
  assert.ok(a.speed < -3 && b.speed > 3);
  assert.ok(a.position.z > first.z + 2 && b.position.z < second.z - 2);
  assert.deepEqual(collidersAt(sim, originA), []);
  assert.deepEqual(collidersAt(sim, originB), []);
  assert.equal(sim.exitPosition(a), null);
  assert.equal(sim.exitPosition(b), null);
  a.step({ ...idle, jump: true });
  sim.tick(0);
  assert.equal(stepsA.mock.callCount(), 57);
  assert.equal(stepsB.mock.callCount(), 57, "a missing driver step gets its own neutral input");
  assert.deepEqual(stepsB.mock.calls.at(-1)!.arguments[0], { throttle: 0, steer: 0 });
  for (let i = 0; i < 54; i++) {
    a.step({ ...idle, jump: true });
    b.step({ ...idle, z: 1 });
    sim.tick(0);
  }
  const exit = sim.exitPosition(a);
  assert.ok(exit);
  assert.equal(sim.exitPosition(b), null);
  const before = carB.capture();
  a.setVehicle(false, carB.id);
  a.setPosition(exit);
  assert.equal(carA.parked, true);
  assert.deepEqual(carB.capture(), before);
  assert.equal(parkedSteps.mock.callCount(), 0);
  const stopped = carA.capture();
  sim.remove(b.id);
  assert.equal(carB.driverId, null);
  assert.equal(carB.parked, true);
  assert.deepEqual(carB.parking.position, before.position);
  assert.deepEqual(carA.capture(), stopped);
  assert.deepEqual(sim.car.capture(), untouched);
});

test("camera and sight ignore only the driver's own car while other cars block exits and doors", (t) => {
  const sim = campus(t), driver = sim.add("a");
  driver.setVehicle(true, first.id);
  const other = sim.cars.get(second.id)!;
  const from = driver.position, nearby = { ...from, z: from.z + 2.7 };
  assert.ok(Math.abs(sim.cameraDistance(from, nearby, driver) - 2.7) < 1e-6);
  assert.equal(sim.hasLineOfSight(from, nearby, driver), true);
  assert.equal(sim.hasLineOfSight(from, other.collider.translation(), driver), false);
  assert.ok(sim.cameraDistance(from, other.collider.translation(), driver) < 4);
  const blocked = sim.exitPosition(driver)!;
  other.reset({ ...blocked, y: blocked.y - 0.8 }, 0);
  const immediate = sim.exitPosition(driver)!;
  assert.ok(Math.hypot(immediate.x - blocked.x, immediate.z - blocked.z) > 2,
    "a relocation before the next world step already blocks the exit");
  sim.tick(0);
  const exit = sim.exitPosition(driver)!;
  assert.ok(Math.hypot(exit.x - blocked.x, exit.z - blocked.z) > 2);
  assert.deepEqual(sim.doorCapsules(), []);
  const door = sim.doorPhysics.definitions.values().next().value!;
  const guard = () => sim.doorPhysics.guardChange(door.id, true, [], sim.doorObstacles());
  assert.equal(guard().allowed, true);
  other.reset({ ...door.closedPosition, y: door.closedPosition.y - 0.8 }, 0);
  assert.deepEqual(guard().blockedBy, [other.id]);
  sim.add("b").setVehicle(true, other.id);
  assert.deepEqual(guard().blockedBy, [other.id]);
});

test("prediction changes chassis by authority ID while a moving remote car stays a fixed obstacle", (t) => {
  const server = campus(t), client = campus(t);
  const owner = server.add("session-a"), remote = server.add("session-b");
  owner.setVehicle(true, first.id);
  remote.setVehicle(true, second.id);
  for (let i = 0; i < 40; i++) {
    owner.step({ ...idle, z: 1 });
    remote.step({ ...idle, z: -1 });
    server.tick(0);
  }
  const local = client.add("local");
  local.setVehicle(true);
  local.restore(owner.capture());
  assert.equal(local.car.id, first.id);
  assert.equal(local.car.driverId, local.id);
  assert.equal(local.vehicle, true);
  assert.equal(client.car.parked, true);
  assert.equal(client.car.driverId, null);
  const obstacle = client.cars.get(second.id)!;
  const predicted = local.capture();
  client.restorePublicCar(remote.car.capture());
  client.restorePublicCar({ ...remote.car.capture(), id: "missing" });
  client.restorePublicCar({ ...remote.car.capture(), id: local.car.id });
  assert.deepEqual(local.capture(), predicted);
  assert.equal(obstacle.driverId, null);
  assert.ok(obstacle.parked && obstacle.body.isFixed());
  assert.equal(client.nearestCar(remote.position, 0.1), obstacle);
  assert.equal(client.world.vehicleControllers.size, 2);
  const fixed = obstacle.capture();
  for (let i = 0; i < 15; i++) {
    for (const actor of [owner, local]) actor.step({ ...idle, z: 1 });
    server.tick(0);
    client.tick(0);
    assert.ok(Math.hypot(owner.position.x - local.position.x,
      owner.position.y - local.position.y, owner.position.z - local.position.z) < 0.01);
  }
  assert.deepEqual(obstacle.capture(), fixed);
  const before = local.capture();
  assert.throws(() => local.restore({
    ...before, vehicleState: { ...before.vehicleState!, id: third.id, steering: NaN },
  }), /Invalid vehicle/);
  assert.deepEqual(local.capture(), before, "invalid target must not release the current car");
  local.restore({ ...before, vehicle: false, vehicleState: undefined, position: SPAWN });
  assert.equal(local.car, client.car);
  assert.equal(client.cars.get(first.id)!.parked, true);
  assert.deepEqual(client.cars.get(first.id)!.parking.position, before.vehicleState!.position);
  assert.deepEqual(obstacle.capture(), fixed);
});

test("server respawn repairs only the damaged slot and reports its own state after dismount", (t) => {
  const sim = campus(t), driver = sim.add("driver"), other = sim.add("other");
  other.setVehicle(true, second.id);
  const otherState = other.capture(), campusState = sim.car.capture();
  const car = sim.cars.get(first.id)!, home = car.capture();
  const bodies = sim.world.bodies.len(), colliders = sim.world.colliders.len();
  const queue = new TimelineInputQueue(1, 0);
  for (let epoch = 2; epoch <= 4; epoch++) {
    driver.setVehicle(true, first.id);
    const player = {
      ...DEFAULT_PROFILE, ...driver.position, id: driver.id, ack: 0, zone: "outside",
      vehicle: true, speed: driver.speed, yaw: driver.yaw, emote: "",
    };
    car.body.setTranslation({ x: NaN, y: Infinity, z: 1e100 }, false);
    car.parking.position.z = NaN;
    const result = respawnServerPlayer(sim, player, queue, { inputEpoch: epoch, tick: epoch, time: 100 })!;
    assert.equal(result.carRecovered, true);
    assert.equal(result.authority.inputEpoch, epoch);
    assert.equal(player.vehicle, false);
    assert.equal(driver.car, sim.car);
    assert.equal(sim.cars.get(first.id), car);
    assert.ok(validVehicleState(car.capture()));
    assert.deepEqual(result.authority.state.vehicleState, car.capture());
    assert.deepEqual(car.parking.position, home.position);
    assert.deepEqual(car.parking.rotation, home.rotation);
    assert.equal(car.driverId, null);
    assert.deepEqual(other.capture(), otherState);
    assert.deepEqual(sim.car.capture(), campusState);
    assert.equal(sim.world.bodies.len(), bodies);
    assert.equal(sim.world.colliders.len(), colliders);
    assert.equal(sim.world.vehicleControllers.size, 2);
  }
});

test("a second driver's vehicle blocking the recovery bay is never relocated or overlapped", (t) => {
  const sim = campus(t), a = sim.add("driver"), b = sim.add("other");
  a.setVehicle(true, first.id);
  b.setVehicle(true, second.id);
  const car = a.car, home = car.getHomePose();
  car.reset({ ...home.position, z: home.position.z + 5 }, 0);
  b.car.reset(home.position, 0);
  const occupied = b.car.capture();
  assert.ok(sim.respawnActor(a.id));
  assert.deepEqual(b.car.capture(), occupied);
  assert.equal(car.collider.contactCollider(b.car.collider, 0), null);
  assert.ok(car.parked && b.vehicle);
  assert.equal(sim.nearestCar(second, 0.01), car);

  // Park across both home bays. No other original bay is free.
  a.setVehicle(true, car.id);
  b.car.reset({ ...home.position, x: (first.x + second.x) / 2 }, Math.PI / 2);
  const sideways = b.car.capture();
  assert.ok(sim.respawnActor(a.id));
  assert.deepEqual(b.car.capture(), sideways);
  for (const other of sim.cars.values()) {
    if (other !== car) assert.equal(car.collider.contactCollider(other.collider, 0), null);
  }
});

test("no free recovery location leaves the original driver and input epoch intact", (t) => {
  const sim = campus(t), driver = sim.add("driver");
  driver.setVehicle(true, first.id);
  driver.car.reset({ x: 45, y: groundHeight(45, 0), z: 0 }, 0);
  // Cover the full central parking area, including every painted alternate.
  sim.solid(135, 0, 10, 160, 40, 60);
  sim.tick(0);
  const queue = new TimelineInputQueue(1, 0);
  assert.equal(queue.push({ ...idle, seq: 1, inputEpoch: 1, vehicle: true }), "accepted");
  const before = driver.capture(), frontier = queue.frontier();
  const player = {
    ...DEFAULT_PROFILE, ...driver.position, id: driver.id, ack: 0, zone: "outside",
    vehicle: true, speed: driver.speed, yaw: driver.yaw, emote: "",
  };
  assert.equal(respawnServerPlayer(sim, player, queue, { inputEpoch: 2, tick: 1, time: 100 }), null);
  assert.deepEqual(driver.capture(), before);
  assert.deepEqual(queue.frontier(), frontier);
  assert.equal(queue.diagnostics().depth, 1);
});

test("a parked car at SPAWN gets a clear pedestrian neighbour, while an own relocating car frees SPAWN", (t) => {
  const sim = campus(t), a = sim.add("a"), b = sim.add("b");
  a.setVehicle(true, first.id);
  b.setVehicle(true, second.id);
  const parked = b.car, own = a.car;
  parked.reset({ ...SPAWN, y: SPAWN.y - 1 }, 0);
  b.setVehicle(false);
  b.setPosition({ x: 118, y: groundHeight(118, SPAWN.z) + 1, z: SPAWN.z });
  const before = parked.capture();
  assert.ok(sim.respawnActor(a.id));
  assert.equal(a.vehicle, false);
  assert.deepEqual(parked.capture(), before);
  assert.equal(parked.collider.contactCollider(a.collider, 0), null);
  assert.equal(own.collider.contactCollider(a.collider, 0), null);
  const p = a.position;
  assert.ok(Math.hypot(p.x - SPAWN.x, p.z - SPAWN.z) <= 1.801);
  assert.ok(Math.abs(p.y - groundHeight(p.x, p.z) - 1) < 1e-5);

  a.setVehicle(true, parked.id);
  sim.tick(0);
  assert.ok(sim.respawnActor(a.id));
  assert.deepEqual({ ...a.position }, { ...SPAWN, y: Math.fround(SPAWN.y) });
  assert.equal(parked.collider.contactCollider(a.collider, 0), null);
});

test("a driver exiting into another car's home bay blocks its recovery there before world.step", (t) => {
  const sim = campus(t), a = sim.add("a"), b = sim.add("b");
  a.setVehicle(true, first.id);
  b.setVehicle(true, second.id);
  const car = a.car;
  car.reset({ ...car.getHomePose().position, z: first.z + 6 }, 0);
  const x = first.x + 2.7, z = first.z;
  b.car.reset({ x, y: groundHeight(x, z), z }, Math.PI);
  sim.tick(0);
  const exit = sim.exitPosition(b)!;
  assert.ok(Math.hypot(exit.x - first.x, exit.z - first.z) < 0.1);
  b.setVehicle(false);
  b.setPosition(exit);
  const before = b.capture();
  assert.ok(sim.respawnActor(a.id));
  assert.deepEqual(b.capture(), before);
  assert.equal(car.collider.contactCollider(b.collider, 0), null);
  assert.equal(sim.nearestCar(second, 0.01), car);
});

test("a fully blocked pedestrian spawn rejects recovery before replacing either body", (t) => {
  const sim = campus(t), a = sim.add("a");
  a.setVehicle(true, first.id);
  a.car.reset({ ...a.car.getHomePose().position, z: first.z + 6 }, 0);
  sim.solid(SPAWN.x, SPAWN.y, SPAWN.z, 7, 4, 7);
  sim.tick(0);
  const before = a.capture(), body = a.body, chassis = a.car.body;
  assert.equal(sim.respawnActor(a.id), false);
  assert.deepEqual(a.capture(), before);
  assert.equal(a.body, body);
  assert.equal(a.car.body, chassis);
});
