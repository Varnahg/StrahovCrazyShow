import assert from "node:assert/strict";
import test from "node:test";
import { sampleArtLighting } from "../client/art-lighting";
import { CLEAR_BLEND,clearFragment,flightFragment,horizonFragment } from "../client/clear-horizon";
import { sunState } from "../shared/weather";

test("the twilight building response stays outside the day palette in every weather",()=>{
  let minimum=1;
  for(let degree=9;degree<=90;degree++)for(let i=0;i<=100;i++){
    const sample=sampleArtLighting(degree*Math.PI/180,i/100,8);
    minimum=Math.min(minimum,sample.horizon.g);
    assert.equal(sample.day,1);
  }
  for(let i=0;i<=100;i++)minimum=Math.min(minimum,sampleArtLighting(.15,i/100,0).horizon.g);
  assert(minimum>.74);
  const dusk=sunState(Date.UTC(2026,11,31,15,52));
  const near=sampleArtLighting(dusk.altitude,.55,0);
  assert(near.horizon.g>.46 && near.horizon.g<.51);
  assert.equal(near.sunlight,0);
  assert(near.ambient.g*near.ambientIntensity<.085);
  assert(sampleArtLighting(-1,1,0).horizon.g<.10);
});

test("only the building path is attenuated before the original haze, never fog or the photographic relief",()=>{
  assert.deepEqual(CLEAR_BLEND,{start:68,end:87});
  for(const haze of [false,true]){
    const code=flightFragment(haze);
    const first=code.indexOf("if (u >= 0. && sky.g < .74)");
    assert(first>code.indexOf("tint = mix(wall,glass,coverage);"));
    assert(first<code.lastIndexOf("#ifdef FOG"));
    assert(code.includes("tint *= mix(ambient,1.,smoothstep(.575,.74,sky.g))"));
    assert(code.includes("tint = vec3f(.36,.44,.32) * v;"));
    assert(code.includes("let site = fragmentInputs.sitePoint;"));
    assert(code.includes("var flightMap: texture_2d<f32>;"));
    assert.equal(code.slice(code.lastIndexOf("#ifdef FOG")),horizonFragment(haze).slice(horizonFragment(haze).lastIndexOf("#ifdef FOG")));
    assert.equal(code.match(/textureSample\(/g)?.length,2);
    assert.equal(code.match(/fragmentOutputs\.fragDepth =/g)?.length,1);
    assert(!horizonFragment(haze).includes("sky.g < .74"));
  }
  assert(!clearFragment.includes("sky.g < .74"));
});
