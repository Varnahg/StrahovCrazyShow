import { test } from "node:test";
import assert from "node:assert/strict";
import { RaceLook } from "../client/race/camera-look";

test("mouse, touch, wheel, cancellation and modal all share one race-only camera", () => {
  let allowed = true;
  let captured: number | null = null;
  const canvas = Object.assign(new EventTarget(),{
    focus() {},
    setPointerCapture(id:number){ captured = id; },
    hasPointerCapture(id:number){ return captured===id; },
    releasePointerCapture(){ captured=null; },
  });
  function send(type:string, props: Record<string,number|string> = {}) {
    const event = Object.assign(new Event(type,{cancelable:true}),{
      pointerId:1,button:0,clientX:10,clientY:10,deltaMode:0,...props
    });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const look = new RaceLook(canvas as unknown as HTMLCanvasElement,()=>allowed);
  assert.equal(send("pointerdown"),true);
  send("pointermove",{pointerId:2,clientX:35});
  assert.equal(look.yaw,0);
  send("pointermove",{clientX:100,clientY:70});
  assert.ok(look.yaw<0 && look.pitch>0);
  const before = look.yaw;
  look.update(false,2,30);
  assert.equal(look.yaw,before);
  send("pointerup");
  assert.equal(captured,null);
  look.update(false,1.4,30);
  assert.ok(Math.abs(look.yaw)<.01);
  assert.ok(send("wheel",{deltaY:10000}));
  assert.equal(look.distance,14);
  look.update(true,0,10);
  assert.ok(!send("wheel",{deltaY:-100}));
  send("pointerdown",{pointerType:"touch"});
  send("pointermove",{clientX:801,clientY:512});
  assert.equal(look.yaw,-1.38);
  assert.equal(look.pitch,.55);
  allowed=false;
  look.update(true,0,0);
  assert.equal(captured,null);
  assert.ok(!send("pointerdown"));
  allowed=true;
  look.dispose();
  assert.ok(!send("pointerdown"));
  assert.ok(!send("wheel",{deltaY:500}));
});
