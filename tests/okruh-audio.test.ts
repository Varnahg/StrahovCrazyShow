import test from "node:test";
import assert from "node:assert/strict";
import { VEHICLES } from "../shared/vehicle-models";
import { Motion } from "../client/audio/motion";
import { driverDistance } from "../client/audio/vehicles";
import { boostTarget, DriveEffects, raceGear, TyreSurface } from "../client/audio/drive-effects";

const race = { throttle: 1, drifting: false, boosting: false };
const boost = { ...race, boosting: true };
const rs = VEHICLES.octavia;

function frame() {
  const player = { x: 0, y: 0, z: 0, speed: 55, yaw: 0, vehicle: true, zone: "Strahov" };
  const keys = new Set<string>();
  const car = { id: "circuit:1", model: rs, flying: false, body: { linvel: () => ({ x: 0, y: 0, z: player.speed }) } };
  const camera = { position: player, getViewMatrix: () => ({ m: [-1,0,0,0,0,1,0,0,0] }) };
  return { player, keys, car, camera, grounded: true, cockpit: false, traffic: [], velocities: new Map() };
}

test("race throttle bypasses campus governor, still brakes before reversing", () => {
  const motion = new Motion(), f = frame();
  f.keys.add("KeyW");
  motion.observe(.05, f);
  assert.equal(motion.load, 0);
  motion.observe(.05, { ...f, race });
  assert.equal(motion.load, 1);
  motion.observe(.05, { ...f, race: { ...race, throttle: .47 } });
  assert.equal(motion.load, .47);
  motion.observe(.05, { ...f, race: { ...race, throttle: -1 } });
  assert.equal(motion.load, 0);
  f.player.speed = -5;
  motion.observe(.05, { ...f, race: { ...race, throttle: -1 } });
  assert.equal(motion.load, 1);
});

test("an XZ-only car keeps its distance and bearing up a hill until a full render pose is available", () => {
  const f = frame(), motion = new Motion();
  const camera = { position: { x: 3, y: 0, z: 4 }, getViewMatrix: () => ({ m: [-.8,0,0,0,.6,0,0,0,0] }) };
  const view = { ...f, camera, race };
  const pan = () => motion.pan(camera, f.player, driverDistance(view), true);
  assert.equal(driverDistance(view), 5);
  const before = pan();
  camera.position.y = 12;
  assert.equal(driverDistance(view), 5);
  assert.equal(pan(), before);
  assert.equal(driverDistance({ ...f, camera }), 13);
  assert.equal(driverDistance({ ...view, renderPosition: f.player }), 13);
  camera.position.x = -3;
  assert.equal(pan(), -before);
});

test("circuit uses all seven audible bands through 300 km/h, with shift hysteresis", () => {
  let gear = 0;
  const gears = new Set<number>(), effects = new DriveEffects(rs);
  for (let kmh = 0; kmh <= 300; kmh++) {
    gear = raceGear(kmh / 3.6, gear);
    gears.add(gear);
    effects.update(kmh / 30, kmh / 3.6, 1, race);
    assert.equal(effects.gear, gear);
    assert.ok(effects.rpm >= 810 && effects.rpm <= 6550);
  }
  assert.equal(gears.size, 7);
  assert.equal(raceGear(49.3 / 3.6, 1), 1);
  assert.equal(raceGear(48.8 / 3.6, 2), 2);
  assert.equal(raceGear(-4, 7), 1);
  assert.equal(raceGear(250 / 3.6, 6), 7);
  assert.equal(effects.rpm, 6550);
  effects.update(11, 71, 1, race);
  const base = effects.rpm;
  effects.update(11.05, 80, 1, boost);
  assert.ok(effects.rpm > base + 500);
});

test("shift unloads then re-engages, lifting vents once on circuit and campus", () => {
  for (const mode of [race, undefined]) {
    const d = new DriveEffects(rs);
    const change = mode ? 49 / 3.6 : rs.maxForwardSpeed / 5;
    d.update(0, change - 1, 1, mode);
    assert.equal(d.vent, 0);
    assert.equal(d.pulling, 1);
    d.update(.05, change + 1, 1, mode);
    assert.equal(d.pulling, 0);
    assert.ok(d.vent > 0);
    d.update(.12, change + 1, 1, mode);
    assert.ok(d.pulling > 0 && d.pulling < 1);
    d.update(.19, change + 1, 1, mode);
    assert.equal(d.pulling, 1);
    d.update(.24, change + 1, 0, mode);
    const released = d.vent;
    assert.ok(released > 0.4);
    d.update(.34, change + 1, 0, mode);
    assert.ok(d.vent > 0 && d.vent < released);
    d.update(1, change + 1, 0, mode);
    assert.equal(d.vent, 0);
  }
});

test("nitro follows only authoritative output, ramps and clears on a stale run", () => {
  assert.equal(boostTarget(undefined), 0);
  assert.equal(boostTarget({ ...race, boostPower: 1 }), 0);
  assert.equal(boostTarget({ ...boost, boostPower: NaN }), 0);
  assert.equal(boostTarget({ ...boost, boostPower: 2 }), 1);
  const d = new DriveEffects(rs);
  d.update(0, 22, 0, race);
  assert.equal(d.pressure, 0);
  d.update(.05, 22, 0, { ...boost, boostPower: .2 });
  const fraction = d.pressure;
  assert.ok(fraction > 0 && fraction < .2);
  d.update(.1, 22, 0, boost);
  assert.ok(d.pressure > fraction && d.pressure < 1);
  const full = d.pressure;
  d.update(.15, 22, 0, race);
  assert.ok(d.pressure > 0 && d.pressure < full);
  d.update(.55, 22, 0, race);
  assert.equal(d.pressure, 0);
  assert.equal(d.vent, 0);
  d.update(.6, -4, 0, boost);
  assert.equal(d.pressure, 0);
});

test("confirmed drift alone is audible only on contact and moving, stale velocity cannot cause an impact", () => {
  const f = frame(), motion = new Motion();
  const drifting = { ...race, drifting: true };
  motion.observe(.05, { ...f, race: drifting });
  assert.equal(motion.skid, 1);
  motion.observe(.05, { ...f, race: drifting, grounded: false });
  assert.equal(motion.skid, 0);
  f.player.speed = 0;
  f.car.id = "circuit:2";
  motion.observe(.05, { ...f, race: drifting });
  assert.equal(motion.skid + motion.impact, 0);
  f.player.speed = 40;
  motion.observe(.05, f);
  assert.equal(motion.impact, 0);
});

test("surface lookup is distance limited except when sliding begins, with no lookup in flight", () => {
  const f = frame(), tyre = new TyreSurface();
  let count = 0;
  const lookup = (x: number) => { count++; return x > 0 ? "gravel" : "asphalt"; };
  for (let i = 0; i < 60; i++) tyre.at(f, lookup, 0, 0, i / 60);
  assert.equal(count, 0);
  const asphalt = tyre.at(f, lookup, 0, .4, 1);
  for (let i = 0; i < 60; i++) tyre.at(f, lookup, 0, .4, 1 + i / 60);
  assert.equal(count, 1);
  f.player.x = 0.5;
  const gravel = tyre.at(f, lookup, 1, .4, 2);
  assert.ok(gravel.squeal < asphalt.squeal && gravel.scrape > asphalt.scrape);
  assert.equal(count, 2);
  f.player.x += 1.1;
  tyre.at(f, lookup, 1, .4, 2.05);
  assert.equal(count, 2);
  tyre.at(f, lookup, 1, .4, 2.1);
  assert.equal(count, 3);
  f.player.x += 9;
  tyre.at(f, lookup, 0, 0, 3);
  assert.equal(count, 3);
});
