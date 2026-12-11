// Only terminal GPU I/O is simulated. Commands take effect strictly in
// queue.submit order, like the real device timeline.
export function fakeGpu({ whole = false } = {}) {
  const order = [], waiting = [], buffers = [], queries = [], computeTimed = [];
  let lose, timestamp = 1000n, failSubmit = false;
  const lost = new Promise(done => { lose = done; });
  const manager = { releaseBuffer(buffer) { buffer.destroy(); },
    createRawBuffer(bytes, usage, _mapped, label) { return device.createBuffer({ size: bytes, usage, label }); } };
  const device = {
    lost,
    createQuerySet({ count }) {
      const q = { data: new BigUint64Array(count), destroyed: false, destroy() { this.destroyed = true; } };
      queries.push(q); return q;
    },
    createBuffer({ size, label, usage }) {
      const buf = { label, size, usage, data: new BigUint64Array(size / 8), mapState: "unmapped", destroyed: false,
        mapAsync() {
          if (this.destroyed || this.mapState !== "unmapped") throw Error("map state");
          order.push("map"); this.mapState = "pending";
          return new Promise((ok, no) => waiting.push({ buf, ok, no }));
        },
        getMappedRange() { if (this.mapState !== "mapped") throw Error("not mapped"); return this.data.buffer; },
        unmap() { this.mapState = "unmapped"; },
        destroy() { this.destroyed = true; this.mapState = "unmapped"; },
      };
      buffers.push(buf); return buf;
    },
    createCommandEncoder(descriptor = {}) {
      const commands = [];
      const result = {
        finish() { return { label: descriptor.label ?? "standalone", execute() { for (const command of commands) command(); } }; },
        pass(writes, ns) {
          commands.push(() => {
            if (!writes) { timestamp += BigInt(ns); return; }
            if (writes.querySet.destroyed) throw Error("destroyed query");
            writes.querySet.data[writes.beginningOfPassWriteIndex] = timestamp;
            timestamp += BigInt(ns);
            writes.querySet.data[writes.endOfPassWriteIndex] = timestamp;
          });
        },
        beginComputePass(descriptor) {
          computeTimed.push(!!descriptor.timestampWrites);
          this.pass(descriptor.timestampWrites, 7000);
          return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
        },
        resolveQuerySet(q, first, count, buffer, offset) {
          if (offset % 256 || first + count > q.data.length) throw Error("invalid resolve");
          commands.push(() => {
            if (q.destroyed || buffer.destroyed) throw Error("destroyed resolve target");
            order.push("resolve"); buffer.data.set(q.data.subarray(first, first + count), offset / 8);
          });
        },
        copyBufferToBuffer(source, from, dest, to, size) {
          commands.push(() => {
            if (dest.destroyed || dest.mapState !== "unmapped") throw Error("copy into unavailable buffer");
            dest.data.set(source.data.subarray(from / 8, (from + size) / 8), to / 8);
          });
        },
      };
      if (whole) result.writeTimestamp = (q, index) => commands.push(() => { q.data[index] = timestamp; });
      return result;
    },
    queue: { submit(items) {
      if (failSubmit) { failSubmit = false; throw Error("native submit failed"); }
      order.push("submit " + items.map(item => item.label).join("+"));
      for (const item of items) item.execute();
    } },
  };
  async function settle(index = 0, reject = false) {
    const [entry] = waiting.splice(index, 1);
    if (!entry) throw Error("no pending mapping");
    if (reject || entry.buf.destroyed) { entry.buf.mapState = "unmapped"; entry.no(Error("map rejected")); }
    else { entry.buf.mapState = "mapped"; entry.ok(); }
    await new Promise(done => setImmediate(done));
  }
  return { device, manager, order, waiting, buffers, queries, computeTimed, settle, lose, failNextSubmit() { failSubmit = true; } };
}
