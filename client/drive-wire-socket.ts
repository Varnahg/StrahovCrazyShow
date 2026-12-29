import { NetworkInbox } from "./network-planner-bridge";
import type { NetworkTimeline } from "./network-timeline";
import type { PlannerSample } from "./network-planner";

type RelayEvent =
  | { kind: "inbox" }
  | { kind: "open" }
  | { kind: "message"; data: string | ArrayBuffer; receivedAtMs: number }
  | { kind: "sent"; bytes: number }
  | { kind: "error" }
  | { kind: "close"; code: number; reason: string; wasClean: boolean };

/** QA transport for one SDK connection. The SDK still owns decoding,
 * reconnection, ordering and application messages. */
export class DriveWireSocket extends EventTarget {
  static readonly OPEN = 1;
  readonly workerRelay = true;
  readonly url: string;
  binaryType: BinaryType = "arraybuffer";
  private state = 0;
  // The SDK tests isOpen synchronously. Do not wait for a queued close event
  // to stop the input sender when the worker already lost the transport.
  get readyState() { return this.state === 1 && this.inbox?.closed ? 2 : this.state; }
  bufferedAmount = 0;
  onopen?: ((event: Event) => void) | null;
  onmessage?: ((event: MessageEvent) => void) | null;
  onerror?: ((event: Event) => void) | null;
  onclose?: ((event: CloseEvent) => void) | null;
  private readonly worker: Worker;
  private readonly inbox?: NetworkInbox;
  private observed?: NetworkTimeline;
  private currentReceipt?: number;
  private unbind?: ()=>void;
  private rescued=0;
  private maxDelay=0;
  private readonly receiveBeforeInput = (data: string | ArrayBuffer, stamp: number) => {
    this.rescued++;
    this.deliver(data,stamp);
  };

  get receiptMs() {return this.inbox?.active ? this.currentReceipt : undefined;}
  get scheduler() {
    return this.inbox && {...this.inbox.snapshot(),rescued:this.rescued,maxDelay:this.maxDelay};
  }

  serviceInput(timeline: NetworkTimeline, until: number) {
    const inbox=this.inbox;
    if(!inbox || this.readyState!==1) return;
    if (this.observed!==timeline) {
      this.unbind?.();
      const generation=inbox.reset();
      const post=(sample:PlannerSample)=>{
        try {this.worker.postMessage({kind:"planner",generation,sample});}
        catch {this.unbind?.();}
      };
      this.observed=timeline;
      this.unbind=()=>{
        if(timeline.observePlan===post)timeline.observePlan=undefined;
        this.observed=undefined;
        this.unbind=undefined;
        inbox.reset();
      };
      timeline.observePlan=post;
      post({kind:"seed",state:timeline.plannerState()});
    }
    if (inbox.active) inbox.beforeInput(this.receiveBeforeInput,performance.timeOrigin+until);
  }

  private deliver(data:string|ArrayBuffer,receivedAtMs:number) {
    // The peer's atomic closed flag stops sends immediately. Its ordered
    // close event still follows the inbox tasks for already received bytes.
    // A local close, in contrast, changes state synchronously.
    if(this.state!==1)return;
    const received=receivedAtMs-performance.timeOrigin;
    const now=performance.now();
    this.currentReceipt=received>=0 && received<=now ? received : undefined;
    if(this.currentReceipt!==undefined)this.maxDelay=Math.max(this.maxDelay,now-this.currentReceipt);
    try {
      const message=Object.assign(new MessageEvent("message",{data}),{workerReceivedAtMs:receivedAtMs});
      this.emit(message,this.onmessage);
    } finally { this.currentReceipt=undefined; }
  }

  constructor(url: string | URL, protocols?: string | string[], makeWorker = () =>
    new Worker(new URL("./drive-wire-socket.worker.ts", import.meta.url), { type: "module" }),
    mode?: "active" | "shadow") {
    super();
    // The SDK first tries its Node constructor overload, then the browser overload.
    if (protocols !== undefined && typeof protocols !== "string" && !Array.isArray(protocols))
      throw new TypeError("Expected WebSocket subprotocols");
    this.url = String(url);
    if(mode)this.inbox=new NetworkInbox();
    this.worker = makeWorker();
    this.worker.onmessage = (event: MessageEvent<RelayEvent>) => {
      const row = event.data;
      switch (row.kind) {
        case "open":
          if (this.readyState !== 0) return;
          this.state = 1;
          this.emit(new Event("open"), this.onopen);
          break;
        case "inbox":
          this.inbox?.drain((data,stamp)=>this.deliver(data,stamp));
          break;
        case "message":
          try {
            this.deliver(row.data,row.receivedAtMs);
          } finally {
            this.worker.postMessage({ kind: "consumed", bytes: typeof row.data === "string" ? row.data.length : row.data.byteLength });
          }
          break;
        case "sent":
          this.bufferedAmount = Math.max(0, this.bufferedAmount - row.bytes);
          break;
        case "error":
          this.emit(new Event("error"), this.onerror);
          break;
        case "close":
          this.finish(row);
          break;
      }
    };
    const failed = () => {
      this.emit(new Event("error"), this.onerror);
      this.finish({ code: 1006, reason: "", wasClean: false });
    };
    this.worker.onerror = failed;
    this.worker.onmessageerror = failed;
    this.worker.postMessage({ kind: "connect", url: this.url, protocols,
      ...(this.inbox ? {inbox:this.inbox.buffer,activate:mode==="active"} : {}) });
  }

  private emit<T extends Event>(event: T, listener?: ((event: T) => void) | null) {
    this.dispatchEvent(event);
    listener?.call(this, event);
  }

  private finish(init: CloseEventInit) {
    if (this.readyState === 3) return;
    this.unbind?.();
    this.state = 3;
    this.bufferedAmount = 0;
    this.worker.terminate();
    this.emit(new CloseEvent("close", init), this.onclose);
  }

  send(data: ArrayBuffer | ArrayBufferView) {
    if (this.readyState === 0) throw new DOMException("WebSocket is connecting", "InvalidStateError");
    if (this.readyState !== 1) return;
    const view = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    // SDK reuses its encoding buffer after send. Transfer a private copy.
    const copy = Uint8Array.from(view);
    this.worker.postMessage({ kind: "send", data: copy.buffer }, [copy.buffer]);
    this.bufferedAmount += view.byteLength;
  }

  close(code?: number, reason?: string) {
    if (this.state >= 2) return;
    this.unbind?.();
    this.state = 2;
    if (!this.inbox?.closed) this.worker.postMessage({ kind: "close", code, reason });
  }
}

export const DriveWebSocket = typeof Worker !== "undefined" && typeof location !== "undefined" &&
  new URLSearchParams(location.search).get("driveWireWorker") === "1" ? DriveWireSocket : globalThis.WebSocket;

// Only the explicitly built, isolated loopback preview imports this constructor.
// The SDK still owns every message, reconnect, codec and outbound sequence.
export function selectInputSocket(mode: string | null) {
  if ((mode!=="active" && mode!=="shadow") || typeof Worker==="undefined" ||
      typeof SharedArrayBuffer==="undefined" || !globalThis.crossOriginIsolated ||
      !["127.0.0.1","localhost","[::1]"].includes(location.hostname))return globalThis.WebSocket;
  return class extends DriveWireSocket {
    constructor(url:string|URL, protocols?:string|string[]) {
      super(url,protocols,undefined,mode as "active"|"shadow");
    }
  };
}
export const InputWebSocket=selectInputSocket(typeof location==="undefined"?null:new URLSearchParams(location.search).get("inputPlanner"));
