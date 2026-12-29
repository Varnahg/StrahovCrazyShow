import { NetworkTimeline, type AuthorityAcceptance, type PredictedTimelineStep, type TimelineAdvance } from "./network-timeline";
import type { TimelineAuthority, TimelineMode } from "../shared/input-timeline";

export type PlannerSample =
  | { kind: "seed"; state: ReturnType<NetworkTimeline["plannerState"]> }
  | { kind: "reset" }
  | { kind: "forget"; seq:number }
  | { kind: "rtt"; value:number; at?:number }
  | { kind: "authority"; authority: TimelineAuthority; at:number; mode:TimelineMode; result:AuthorityAcceptance }
  | { kind: "advance"; at:number; result:TimelineAdvance; steps:PredictedTimelineStep[] };

function identical(a: PredictedTimelineStep[], b: PredictedTimelineStep[]) {
  return a.length === b.length && a.every((s,i)=>{
    const x=s.input,y=b[i].input;
    return s.source===b[i].source && s.time===b[i].time && x.inputEpoch===y.inputEpoch &&
      x.seq===y.seq && x.x===y.x && x.z===y.z && x.yaw===y.yaw &&
      x.vehicle===y.vehicle && x.run===y.run && x.jump===y.jump && x.roll===y.roll;
  });
}

// Independent command-clock check; never owns a room, a physics object or a send().
export class WorkerInputPlanner {
  private timeline?: NetworkTimeline;
  private authorities=0;
  matches=0;
  failed=false;
  get ready() { return !this.failed && this.matches>=30 && this.authorities>=3; }

  sample(event: PlannerSample) {
    if (event.kind==="seed") {
      this.timeline=Object.assign(new NetworkTimeline(),event.state);
      this.failed=false;
      this.matches=this.authorities=0;
      return;
    }
    const plan=this.timeline;
    if (!plan || this.failed) return;
    switch(event.kind) {
      case "reset": plan.resetRttSelection();return;
      case "forget": plan.forgetInput(event.seq);return;
      case "rtt": this.failed=!plan.setRtt(event.value,event.at);return;
      case "authority": {
        const a=plan.acceptAuthority(event.authority,event.at,event.mode), b=event.result;
        if(!a.accepted || !b.accepted || a.epochChanged!==b.epochChanged || a.rebase!==b.rebase ||
            !identical(a.replay,b.replay)) this.failed=true;
        else this.authorities++;
        return;
      }
      case "advance": {
        const steps:PredictedTimelineStep[]=[];
        const a=plan.advance(event.at,seq=>{
          const expected=event.steps[steps.length];
          if (!expected || expected.source!=="input" || expected.input.seq!==seq)
            throw Error("Input step differs from prediction");
          return expected.input;
        },s=>steps.push(s));
        const b=event.result;
        if(!identical(steps,event.steps) || (a.status==="waiting" ?
          b.status!=="waiting" || a.reason!==b.reason :
          b.status!=="advanced" || a.steps!==b.steps || a.targetSeq!==b.targetSeq || a.remaining!==b.remaining ||
          a.presentation.alpha!==b.presentation.alpha ||
          a.presentation.currentSeq!==b.presentation.currentSeq || a.presentation.inputEpoch!==b.presentation.inputEpoch))
          this.failed=true;
        else this.matches+=steps.filter(s=>s.source==="input").length;
      }
    }
  }
}
