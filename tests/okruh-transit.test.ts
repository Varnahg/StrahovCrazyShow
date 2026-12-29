import { test } from "node:test";
import assert from "node:assert/strict";
import { TransitRenderer } from "../client/transit-renderer";
import { ContactShadows } from "../client/contact-shadows";

test("race isolation includes moving buses, traffic, waiting passengers and contact shadows",()=>{
  const seen: unknown[]=[];
  const visual=(root:string)=>new Map([[1,{root}]]);
  TransitRenderer.prototype.hideForRace.call({
    buses:visual("bus"), cars:visual("traffic"), passengers:new Map([[1,{rig:{root:"passenger"}}]]),
  } as unknown as TransitRenderer,node=>seen.push(node));
  ContactShadows.prototype.hideForRace.call({
    instances:new Map([[1,{mesh:"contact"}]]),
  } as unknown as ContactShadows,node=>seen.push(node));
  assert.deepEqual(seen,["bus","traffic","passenger","contact"]);
});
