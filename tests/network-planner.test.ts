import test from "node:test";
import assert from "node:assert/strict";
import { NetworkTimeline } from "../client/network-timeline";
import { NetworkProbe } from "../client/network-probe";
import { WorkerInputPlanner, type PlannerSample } from "../client/network-planner";
import { NetworkInbox } from "../client/network-planner-bridge";
import { TimelineInputQueue } from "../shared/input-timeline";
import { OwnerAuthorityWindow } from "../server/authority-flow";

const mode={vehicle:true,yaw:.4};
const command=(seq:number)=>({seq,x:1,z:0,yaw:.4,jump:seq===23,vehicle:true,run:false});

test("shared wire inbox delivers private packets once, with monotone cutoff, wrap and no reentrancy",()=>{
  const producer=new NetworkInbox(), page=new NetworkInbox(producer.buffer);
  const bytes=new Uint8Array(8*1024*1024-2);
  bytes[0]=23;bytes[bytes.length-1]=32;
  assert.equal(producer.publish(bytes.buffer,17),"notify");
  assert.equal(producer.publish("abc",18),"full");
  bytes[0]=0;
  let received=0;
  page.drain(()=>assert.fail(),16);
  page.drain(data=>{
    assert.ok(data instanceof ArrayBuffer);
    assert.equal(new Uint8Array(data)[0],23);
    assert.equal(new Uint8Array(data).at(-1),32);
    assert.equal(producer.publish("Příjem",18),"notify");
    page.drain(()=>assert.fail());
    received++;
  },17);
  assert.equal(received,1);
  assert.equal(producer.publish(new Uint8Array([34]).buffer,20),"queued");
  page.drain((data,stamp)=>{assert.equal(data,"Příjem");assert.equal(stamp,18);received++;},19);
  page.drain(data=>{assert.ok(data instanceof ArrayBuffer);assert.equal(new Uint8Array(data)[0],34);received++;});
  page.drain(()=>assert.fail());
  assert.equal(received,3);
  assert.equal(page.snapshot().pending,0);
  for(let n=0;n<512;n++)assert.equal(producer.publish(String(n),n),n?"queued":"notify");
  assert.equal(producer.publish("",512),"full");
  let next=0;
  page.drain(data=>assert.equal(data,String(next++)));
  assert.equal(next,512);
});

test("re-arm the consumer before its first cursor change, including in shadow mode",()=>{
  const producer = new NetworkInbox(), page = new NetworkInbox(producer.buffer);
  assert.equal(producer.publish("A",1),"notify");
  assert.equal(producer.publish("B",2),"queued");
  const rows:string[]=[];
  page.drain(data=>{
    rows.push(String(data));
    if(data==="A")assert.equal(producer.publish("C",3),"notify");
  });
  assert.deepEqual(rows,["A","B"]);
  page.drain(data=>rows.push(String(data)));
  assert.deepEqual(rows,["A","B","C"]);
});

test("only matched plans can enable receipt timing; reset does not revive a former generation",()=>{
  const timeline=new NetworkTimeline(), planner=new WorkerInputPlanner(), queue=new NetworkInbox();
  const generation=queue.reset();
  timeline.setRtt(25,1);
  planner.sample({kind:"seed",state:structuredClone(timeline.plannerState())});
  let advances=0;
  const samples:PlannerSample[]=[];
  timeline.observePlan=sample=>{
    samples.push(structuredClone(sample));
    planner.sample(structuredClone(sample));
    queue.observe(generation,planner.matches,planner.failed,planner.ready);
  };
  for(let tick=0;tick<60;tick++){
    const t=100+tick*1000/60;
    if(tick%3===0)timeline.acceptAuthority({inputEpoch:1,tick,ack:tick,inputTickBase:0,time:t},t,mode);
    if(tick===7)timeline.forgetInput(10);
    if(tick===14)timeline.setRtt(30,t);
    if(tick===20)timeline.resetRttSelection();
    timeline.advance(t,command,s=>{if(s.source==="input")advances++;});
    if(tick===4)assert.equal(queue.active,false);
  }
  assert.equal(planner.matches,advances);
  assert.ok(queue.active);
  assert.ok(!planner.failed);
  const bad=new WorkerInputPlanner();
  bad.sample({kind:"seed",state:new NetworkTimeline().plannerState()});
  const first=samples.find(r=>r.kind==="authority")!;
  bad.sample({...first,result:{accepted:false,reason:"stale"}});
  assert.equal(bad.failed,true);
  queue.reset();
  queue.observe(generation,100,false,true);
  assert.equal(queue.active,false);
});

test("a delayed handoff never disguises a genuinely slow response or invents a reply",()=>{
  let t=100;
  const probe=new NetworkProbe({now:()=>t, send:()=>{},longTasks:()=>null});
  probe.poll({enabled:true,ready:true});
  t=425.7;
  const measurement=probe.receive({nonce:1,serverTimeMs:1000,serverTick:1},127.2)!;
  assert.ok(Math.abs(measurement.rawRoundTripMs-325.7)<1e-6);
  assert.ok(Math.abs(measurement.socketRoundTripMs!-27.2)<1e-6);
  assert.equal(measurement.predictionRoundTripMs,measurement.socketRoundTripMs);
  assert.equal(measurement.measuredAt,425.7);
  assert.equal(measurement.socketReceivedAtMs,127.2);
  assert.ok(Math.abs(measurement.pageDeliveryMs!-298.5)<1e-6);
  for(const [n,receipt] of [NaN,-1,Infinity,0,350].entries()){
    const start=t+=1100;
    probe.poll({enabled:true,ready:true});
    t+=300;
    const m=probe.receive({nonce:n+2,serverTimeMs:1200,serverTick:n+2},start+receipt)!;
    if(receipt===0)assert.equal(m.predictionRoundTripMs,0);
    else assert.equal(m.predictionRoundTripMs,300);
  }
  probe.dispose();
});

test("the observer separates blocking before socket receipt from a late notification afterwards",()=>{
  let t=100;
  const tasks:{startTime:number;duration:number}[]=[];
  const probe=new NetworkProbe({now:()=>t, send:()=>{},longTasks:()=>({takeRecords:()=>tasks.splice(0),disconnect(){}})});
  probe.poll({enabled:true,ready:true});
  t=1050;
  tasks.push({startTime:135,duration:900});
  const first=probe.receive({nonce:1,serverTimeMs:1000,serverTick:1},120)!;
  assert.equal(first.acceptedForPrediction,true);
  assert.equal(first.predictionRoundTripMs,20);
  assert.equal(first.rawRoundTripMs,950);
  t=2400;
  probe.poll({enabled:true,ready:true});
  t=2750;
  tasks.push({startTime:2450,duration:200});
  const second=probe.receive({nonce:2,serverTimeMs:2400,serverTick:2},2600)!;
  assert.equal(second.acceptedForPrediction,false);
  assert.equal(second.blockedOverlapMs,150);
  assert.equal(second.predictionRoundTripMs,20);
  probe.dispose();
});

// Both arms include the server's real six-message credit window. A native
// authority is acknowledged only after the actual local application step.
function heldRelay(active:boolean,link=false){
  const q=new TimelineInputQueue(1,0),owner=new OwnerAuthorityWindow(),clock=new NetworkTimeline();
  const inbox=new NetworkInbox();
  const sender=new NetworkInbox(inbox.buffer);
  let usable=0,skips=0,stale=0,progress=0,largestAge=0;
  const gap=(tick:number)=>tick>=90&&tick<144;
  for(let i=0;i<180;i++){
    const t=i*1000/60;
    if(i && q.consume(i,mode).source==="input" && gap(i))usable++;
    if(i%3===0 && !(link&&gap(i))){
      const f=q.frontier(),kind=owner.classify(1,i,"test",0,false);
      if(kind==="skip")skips++;
      else{
        const receipt=owner.receipt(kind,1,i);
        owner.sent(kind,1,i,"test",0);
        sender.publish(JSON.stringify({...f,time:t,receipt}),t);
      }
    }
    if(!gap(i)||active)inbox.drain((data,stamp)=>{
      const a=JSON.parse(String(data));
      largestAge=Math.max(largestAge,t-stamp);
      if(clock.acceptAuthority(a,stamp,mode).accepted&&a.receipt!=null){
        owner.acknowledge({inputEpoch:1,tick:a.receipt});
        progress++;
      }
    },t);
    const r=clock.advance(t,command,s=>{if(s.source==="input")assert.equal(q.push(s.input,t),"accepted");});
    if(r.status==="waiting"&&r.reason==="stale-authority")stale++;
  }
  return {usable,skips,stale,progress,largestAge,diagnostics:q.diagnostics()};
}
test("a 900ms delayed notification preserves owner progress through frame drains without a second input producer",()=>{
  const old=heldRelay(false),active=heldRelay(true),noLink=heldRelay(true,true);
  assert.ok(old.skips>0 && old.stale>0 && old.usable<54);
  assert.equal(active.skips,0);
  assert.equal(active.usable,54);
  assert.equal(active.largestAge,0);
  assert.equal(active.progress,59);
  assert.ok(noLink.stale>0 && noLink.usable<54);
  assert.equal(active.diagnostics.rejected.duplicate,0);
  assert.equal(active.diagnostics.rejected.late,0);
});
