import test from "node:test";
import assert from "node:assert/strict";
import { createCar, stepCar, stopCar } from "../shared/race/dynamics";
import { RaceManager } from "../server/race/manager";
import { driverBrakeLight } from "../client/game";
import type { RaceControl, RaceFrame } from "../shared/race/contract";

const gas: RaceControl = { throttle: 1, steer: 0, boost: false, brake: false };
const back: RaceControl = { ...gas, throttle: -1 };

test("the pedal brakes on the ground but only the handbrake brakes an airborne Roadster", () => {
  for (const sign of [-1,1]) {
    assert.ok(driverBrakeLight(12*sign, -sign, false, false));
    assert.ok(!driverBrakeLight(12*sign, -sign, false, true));
    assert.ok(driverBrakeLight(12*sign, -sign, true, true));
    assert.ok(!driverBrakeLight(.1*sign, -sign, false, false));
  }
});

test("brake lamps follow deceleration from the controls, not coasting or steady reverse", () => {
  const car = createCar(0,0,0);
  assert.equal(car.braking,false);
  for (let i=0;i<60;i++) stepCar(car,gas);
  stepCar(car,{...gas,throttle:0});
  assert.equal(car.braking,false);
  stepCar(car,back);
  assert.equal(car.braking,true);
  for (let i=0;i<90;i++) stepCar(car,back);
  assert.ok(car.vz<0);
  assert.equal(car.braking,false);
  stepCar(car,gas);
  assert.equal(car.braking,true);
  stepCar(car,back);
  stepCar(car,null);
  assert.equal(car.braking,true);
  stopCar(car);
  assert.equal(car.braking,false);
  stepCar(car,{...gas,brake:true});
  assert.equal(car.braking,true);
});

test("observers see the same server brake transition as the racing driver", () => {
  const views=new Map<string,RaceFrame>();
  const manager=new RaceManager((id,event)=>{
    if (event.type==="frame") views.set(id,event.frame);
  },()=>{});
  for (const id of ["one","two"]) assert.ok(manager.join(id,id));
  const {heat,lapRevision}=views.get("one")!;
  for(const id of ["one","two"])manager.handle(id,{type:"ready",heat,lapRevision,ready:true});
  manager.handle("one",{type:"start",heat,lapRevision});
  for(let i=0;i<183;i++) manager.step();
  for(const brake of [true,false]){
    manager.handle("one",{type:"drive",heat,seq:brake?1:2,...gas,brake});
    for(let i=0;i<3;i++)manager.step();
    for(const id of ["one","two"]){
      const view=views.get(id)!;
      assert.equal(view.phase,"running");
      assert.equal(view.drivers.find(d=>d.slot===0)?.braking,brake);
      assert.equal(view.drivers.find(d=>d.slot===1)?.braking,false);
    }
  }
  manager.dispose();
});
