// Ordered, single-writer / single-reader WebSocket mailbox for an isolated local build.
// The SDK receives private ArrayBuffers, never views into reusable shared storage.
const slots = 512, stride = 16, header = 40, start = header + slots * stride;
const byteLimit = 8 * 1024 * 1024;
type Receiver = (data: string | ArrayBuffer, stamp: number) => void;
const enum Cell { Published, Read, WrittenBytes, ReadBytes, Active, Matches, Disagreements, Generation, Wake, Closed }
export class NetworkInbox {
  readonly buffer: SharedArrayBuffer;
  private readonly counters: Uint32Array;
  private readonly headers: DataView;
  private readonly payload: Uint8Array;
  private draining = false;

  constructor(buffer = new SharedArrayBuffer(start + byteLimit)) {
    if (buffer.byteLength !== start + byteLimit) throw new RangeError("Invalid inbox");
    this.buffer = buffer;
    this.counters = new Uint32Array(buffer,0,header/4);
    this.headers = new DataView(buffer,header,slots*stride);
    this.payload = new Uint8Array(buffer,start);
  }

  get active() {
    const active=Atomics.load(this.counters,Cell.Active);
    return active!==0 && active===this.generation && !this.closed;
  }
  get closed() { return Atomics.load(this.counters, Cell.Closed) !== 0; }
  close() { Atomics.store(this.counters, Cell.Closed, 1); }
  get generation() { return Atomics.load(this.counters, Cell.Generation); }
  reset() {
    Atomics.store(this.counters, Cell.Active, 0);
    return (Atomics.add(this.counters, Cell.Generation, 1)+1) >>> 0;
  }
  observe(generation: number, matches: number, failed: boolean, activate: boolean) {
    if (generation !== this.generation) return;
    Atomics.store(this.counters, Cell.Matches, matches);
    if (failed) Atomics.add(this.counters, Cell.Disagreements, 1);
    Atomics.store(this.counters, Cell.Active, !failed && activate ? generation : 0);
  }
  snapshot() {
    return {active:this.active, generation:this.generation,
      matches:Atomics.load(this.counters,Cell.Matches), mismatches:Atomics.load(this.counters,Cell.Disagreements),
      pending:(Atomics.load(this.counters,Cell.Published)-Atomics.load(this.counters,Cell.Read))>>>0};
  }

  publish(data: string | ArrayBuffer, receivedAtMs: number): "notify" | "queued" | "full" {
    const bytes=typeof data==="string"?new TextEncoder().encode(data):new Uint8Array(data);
    const head=Atomics.load(this.counters,Cell.Published);
    const written=Atomics.load(this.counters,Cell.WrittenBytes);
    const backlog=(written-Atomics.load(this.counters,Cell.ReadBytes))>>>0;
    if (!Number.isFinite(receivedAtMs) || receivedAtMs < 0 ||
        ((head-Atomics.load(this.counters,Cell.Read))>>>0)>=slots || bytes.length+backlog>byteLimit)
      return "full";
    const offset=written%byteLimit, first=Math.min(bytes.length,byteLimit-offset);
    this.payload.set(bytes.subarray(0,first),offset);
    if(first<bytes.length)this.payload.set(bytes.subarray(first));
    const pos=(head%slots)*stride;
    this.headers.setFloat64(pos,receivedAtMs);
    this.headers.setUint32(pos+8,bytes.length);
    this.headers.setUint32(pos+12,typeof data==="string"?1:0);
    Atomics.store(this.counters,Cell.WrittenBytes,written+bytes.length);
    Atomics.store(this.counters,Cell.Published,head+1);
    return Atomics.exchange(this.counters,Cell.Wake,1)===0?"notify":"queued";
  }

  drain(receive: Receiver, until=Infinity) {
    this.consume(receive, until, true);
  }

  /** @internal A frame can consume bytes but cannot cancel the worker's
   * outstanding notification. Leave it armed even after an empty poll. */
  beforeInput(receive: Receiver, until: number) {
    this.consume(receive, until, false);
  }

  private consume(receive: Receiver, until: number, notified: boolean) {
    if (this.draining) return;
    // Only the notification task owns Wake. Release it before reading the end
    // so a concurrent publish beyond the snapshot can schedule another task.
    if (notified) Atomics.store(this.counters,Cell.Wake,0);
    const stop=Atomics.load(this.counters,Cell.Published);
    let cursor=Atomics.load(this.counters,Cell.Read);
    if (cursor===stop) return;
    this.draining=true;
    try {
      while(cursor!==stop) {
        const pos=(cursor%slots)*stride;
        const stamp=this.headers.getFloat64(pos);
        if(stamp>until)break;
        const length=this.headers.getUint32(pos+8), text=this.headers.getUint32(pos+12);
        const read=Atomics.load(this.counters,Cell.ReadBytes);
        const offset=read%byteLimit, first=Math.min(length,byteLimit-offset);
        const copy=new Uint8Array(length);
        copy.set(this.payload.subarray(offset,offset+first));
        if(first<length)copy.set(this.payload.subarray(0,length-first),first);
        cursor=(cursor+1)>>>0;
        Atomics.store(this.counters,Cell.ReadBytes,read+length);
        Atomics.store(this.counters,Cell.Read,cursor);
        receive(text?new TextDecoder().decode(copy):copy.buffer,stamp);
      }
    } finally { this.draining=false; }
  }
}
