import test from "node:test";
import assert from "node:assert/strict";
import { Game } from "../client/game";
import { CadDoorDispatch } from "../client/dorm-renderer";
import { changedDoorStates } from "../client/door-snapshot";
import { CadDoorTimeline } from "../shared/cad-door-timeline";
import { CadDoorStateStore, type CadDoorSnapshot, type CadDoorState } from "../shared/cad-doors";
import { CAD_DOOR_DEFINITIONS as doors, CAD_DOOR_DEFINITION_HASH as definitionHash } from "../shared/cad-buildings";
import { DORM_COPIES_ENABLED as copies } from "../shared/dorm-mode";

const identity = { worldEpoch: "door-snapshot", definitionHash };
const size = doors.length;
const first = copies ? "b02:n01-door-12E1" : doors[0].id;
const second = copies ? "b10:n01-door-12E1" : doors[1].id;
const initial = () => new CadDoorStateStore(doors, identity).snapshot(0);

function fixture(t: { after(fn: () => void): void }) {
  const effects = new Map<string,boolean>(doors.map(d=>[d.id,false]));
  const dispatch = new CadDoorDispatch(), rendered = new Set<string>();
  const slices: number[] = [];
  let full=0,partial=0,fail=false,failOwner="";
  for (const owner of new Set(doors.map(d=>d.definition.buildingId))) {
    const group = doors.filter(d=>d.definition.buildingId===owner);
    dispatch.register(group.map(d=>d.definition), changes=>{
      if (failOwner === owner) throw Error("interrupted sink");
      for(const s of changes){
        const id=owner+s.id.slice(3);
        assert.equal(effects.get(id),s.open);
        if(s.open)rendered.add(id);
        else rendered.delete(id);
      }
    },owner!=="b06");
  }
  const timeline = new CadDoorTimeline(doors,identity);
  assert.equal(timeline.acceptSnapshot(initial()).status,"accepted");
  const game=Object.create(Game.prototype);
  Object.assign(game,{
    ready:true,network:true,disposed:false,doorSnapshot:null,doorTimeline:null,
    doorStates:new Map(),predictionDoorRevisions:new Map(),
    sim:{doorPhysics:{
      applyStates(list: readonly CadDoorState[]){
        assert.equal(list.length,size);
        assert.equal(new Set(list.map(s=>s.id)).size,size);
        for(const state of list)assert(effects.has(state.id) && typeof state.open==="boolean");
        full++;
        for(const state of list)effects.set(state.id,state.open);
      },
      apply(id:string,open:boolean){
        assert(effects.has(id));
        partial++;
        effects.set(id,open);
      },
    }},
    cadBuildings:{setDoorStates(list: readonly CadDoorState[]){
      if(fail)throw Error("interrupted");
      slices.push(list.length);
      dispatch.apply(list);
    }},
  });
  game.attachDoorTimeline(timeline);
  const verify=(snapshot:CadDoorSnapshot) => {
    assert.equal(game.doorSnapshot.revision,snapshot.revision);
    assert.equal(game.doorSnapshot.states.length,size);
    assert.equal(game.doorStates.size,size);
    for(const state of snapshot.states){
      assert.deepEqual(game.doorStates.get(state.id),state);
      assert.equal(effects.get(state.id),state.open);
      assert.equal(rendered.has(state.id),state.open);
    }
  };
  const change=(id:string,tick:number,apply=true)=>{
    const prior=timeline.currentSnapshot()!.states.find(s=>s.id===id)!;
    const door={id,revision:prior.revision+1,open:!prior.open,changedAtTick:tick};
    assert.equal(timeline.acceptDelta({...identity,door,tick,revision:timeline.revision+1}).status,"accepted");
    if(apply)game.attachDoorTimeline(timeline);
    return timeline.currentSnapshot()!;
  };
  t.after(()=>{timeline.dispose();dispatch.clear();});
  return {game,timeline,verify,change,slices,rendered,effects,interrupt:(value:boolean)=>{fail=value;},
    interruptAt:(owner:string)=>{failOwner=owner;},
    calls:()=>({full,partial})};
}

test("Vzdálená změna, dvě křídla v jednom ticku a rewind zachovají i stav neviditelné budovy",t=>{
  const f=fixture(t);
  const baseline=f.timeline.currentSnapshot()!;
  f.verify(baseline);
  const a=f.change(first,10);
  f.verify(a);
  const both=f.change(second,10);
  f.verify(both);
  assert(f.rendered.has(first) && f.rendered.has(second));
  assert.equal(f.game.restoreDoorTick(9),true);
  f.verify(baseline);
  assert.equal(f.game.restoreDoorTick(10),true);
  f.verify(both);
  assert.deepEqual(f.slices,copies?[size,1,1,2,2]:Array(5).fill(size));
  assert.deepEqual(f.calls(),copies?{full:1,partial:6}:{full:5,partial:0});
  assert.equal(f.game.restoreDoorTick(11),true);
  assert.equal(f.slices.length,5);
  assert.equal(a.states.find(s=>s.id===second)?.open,false);
});

if (copies) test("Selhání v B10 vynutí obnovení již vykreslené B2 z úplného snímku",t=>{
  const f=fixture(t);
  const closed=f.timeline.currentSnapshot()!;
  f.change(first,5,false);
  const open=f.change(second,5,false);
  f.interruptAt("b10");
  assert.throws(()=>f.game.applyDoorSnapshot(open),/interrupted sink/);
  assert(f.rendered.has(first));
  assert(!f.rendered.has(second));
  assert.equal(f.game.doorStates.size,0);
  assert.equal(f.game.doorSnapshot,null);
  f.interruptAt("");
  assert.equal(f.game.restoreDoorTick(0),true);
  f.verify(closed);
  assert.equal(f.slices.at(-1),size);
  assert.equal(f.game.restoreDoorTick(5),true);
  f.verify(open);
});

test("Dvojí změna se stejnou konečnou polohou musí posunout revizi",t=>{
  const f=fixture(t);
  f.change(first,3,false);
  const closed=f.change(first,3);
  f.verify(closed);
  assert.equal(f.game.doorStates.get(first).revision,2);
  assert.equal(f.rendered.size,0);
  assert.deepEqual(f.slices,[size,copies?1:size]);
});

test("Změna pořadí při resync, připojení nové relace a host potřebují úplný stav",t=>{
  const f=fixture(t);
  const a=f.change(first,10);
  const newer=f.change(second,20,false);
  const replacement=new CadDoorTimeline(doors,identity);
  const reversed={...newer,states:[...newer.states].reverse()};
  assert.equal(replacement.acceptSnapshot(reversed).status,"accepted");
  f.game.applyDoorSnapshot(replacement.currentSnapshot());
  f.verify(newer);
  assert.equal(f.slices.at(-1),size);
  f.game.attachDoorTimeline(null);
  assert.equal(f.game.doorStates.size,0);
  f.game.attachDoorTimeline(replacement);
  f.verify(newer);
  assert.equal(f.slices.at(-1),size);
  const remote=new CadDoorTimeline(doors,{...identity,worldEpoch:"different"});
  const empty={...initial(),worldEpoch:"different"};
  assert.equal(remote.acceptSnapshot(empty).status,"accepted");
  f.game.attachDoorTimeline(remote);
  f.verify(empty);
  assert.equal(f.slices.at(-1),size);
  f.game.network=false;
  f.game.applyDoorSnapshot(a);
  f.verify(a);
  assert.equal(f.slices.at(-1),size);
  remote.dispose();replacement.dispose();
});

test("Neplatný konec dávky nesmí předčasně změnit fyziku, po selhání se obnoví celý stav",t=>{
  const f=fixture(t);
  const original=f.timeline.currentSnapshot()!;
  const valid=f.change(first,5,false);
  const bad=[...valid.states];
  bad[bad.length-1]=Object.freeze({...bad.at(-1)!,id:"unknown-door"});
  const malformed={...valid,states:Object.freeze(bad)};
  assert.equal(changedDoorStates(original,malformed,f.game.doorStates),null);
  assert.equal(changedDoorStates(original,{...valid,definitionHash:"f".repeat(64)},f.game.doorStates),null);
  assert.equal(changedDoorStates(original,{...valid,states:[...valid.states]},f.game.doorStates),null);
  assert.throws(()=>f.game.applyDoorSnapshot(malformed));
  assert.equal(f.effects.get(first),false);
  assert.equal(f.rendered.size,0);
  f.game.applyDoorSnapshot(original);
  f.verify(original);
  f.interrupt(true);
  assert.throws(()=>f.game.applyDoorSnapshot(valid),/interrupted/);
  assert.equal(f.game.doorSnapshot,null);
  assert.equal(f.game.doorStates.size,0);
  f.interrupt(false);
  f.game.applyDoorSnapshot(original);
  f.verify(original);
  assert.equal(f.slices.at(-1),size);
});
