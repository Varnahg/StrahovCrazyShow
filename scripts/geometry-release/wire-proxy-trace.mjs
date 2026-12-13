import { isWireTraceId, wireNow, wireTraceIds } from "../../shared/authority-trace.ts";
import { socketQueueFields } from "../../server/wire-trace.ts";

const limit = 1024 * 1024;

function unmask(payload, mask) {
  const bytes = Buffer.from(payload);
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i & 3];
  return bytes;
}

/** Passive decoder for the uncompressed RFC 6455 stream. Reconstruct frame
 * boundaries across TCP chunks. The sink only sees IDs and lengths. */
export function createWebSocketTap({ masked, frame, gap }) {
  let pending = Buffer.alloc(0), fragments = [], fragmentBytes = 0, sequence = 0, failed = false;
  let pendingAt = 0, messageAt = 0;
  const stop = reason => { failed = true; pending = Buffer.alloc(0); fragments = []; gap(reason); };
  return {
    push(chunk, atMs = wireNow()) {
      if (failed || !chunk.length) return;
      if (pending.length + chunk.length > limit + 14) return stop("frame-buffer-limit");
      const carriedLength = pending.length;
      const firstAt = offset => offset < carriedLength ? pendingAt : atMs;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let offset = 0;
      while (pending.length - offset >= 2) {
        const first = pending[offset], second = pending[offset + 1], fin = (first & 128) !== 0;
        const opcode = first & 15, isMasked = (second & 128) !== 0;
        if ((first & 112) !== 0 || isMasked !== masked || ![0, 1, 2, 8, 9, 10].includes(opcode)) return stop("unexpected-frame-flags");
        let length = second & 127, header = 2;
        if (length === 126) {
          if (pending.length - offset < 4) break;
          length = pending.readUInt16BE(offset + 2); header = 4;
        } else if (length === 127) {
          if (pending.length - offset < 10) break;
          const extended = pending.readBigUInt64BE(offset + 2);
          if (extended > BigInt(limit)) return stop("frame-payload-limit");
          length = Number(extended); header = 10;
        }
        if (length > limit || (opcode >= 8 && (!fin || length > 125))) return stop("invalid-frame-length");
        const start = offset + header + (isMasked ? 4 : 0);
        const end = start + length;
        if (end > pending.length) break;
        const mask = pending.subarray(offset + header, start);
        if (opcode < 8) {
          if ((opcode === 0) !== !!fragments.length) return stop("unexpected-continuation");
          let payload = pending.subarray(start, end);
          if (isMasked) payload = unmask(payload, mask);
          if (fragments.length || !fin) {
            if (!fragments.length) messageAt = firstAt(offset);
            fragmentBytes += payload.length;
            if (fragmentBytes > limit || fragments.length >= 1024) return stop("fragment-buffer-limit");
            fragments.push(Buffer.from(payload));
            if (fin) {
              payload = Buffer.concat(fragments, fragmentBytes);
              fragments = [];
              fragmentBytes = 0;
            }
          }
          if (fin) frame({ frame: ++sequence, payloadBytes: payload.length, traceIds: wireTraceIds(payload),
            firstByteAtMs: opcode === 0 ? messageAt : firstAt(offset), lastByteAtMs: atMs });
        } else {
          let probeId;
          if ((opcode === 9 || opcode === 10) && length >= 25 && length <= 39) {
            const payload = pending.subarray(start, end);
            const id = (isMasked ? unmask(payload, mask) : payload).toString("latin1");
            if (isWireTraceId(id) && id.startsWith("stx-a-")) probeId = id;
          }
          frame({ frame: ++sequence, payloadBytes: length, controlOpcode: opcode, traceIds: [],
            ...(probeId ? { probeId } : {}), firstByteAtMs: firstAt(offset), lastByteAtMs: atMs });
        }
        offset = end;
      }
      pendingAt = firstAt(offset);
      pending = offset === pending.length ? Buffer.alloc(0) : Buffer.from(pending.subarray(offset));
    },
    end() {
      if (!failed && (pending.length || fragments.length)) stop("truncated-frame");
    },
  };
}

/** Observe the four edges of the existing Vite proxy without replacing it.
 * A write record means acceptance by Node's writable stream, not an ACK. */
export function configureWireProxy(proxy, sink, measureWriteCompletion = false) {
  let nextConnection = 0;
  proxy.on("proxyReqWs", (request, _req, browser) => {
    const connection = ++nextConnection;
    sink.record("proxy-upgrade-request", { connection });
    request.once("upgrade", (_response, upstream) => {
      sink.record("proxy-upgraded", { connection });
      const tap = (phase, masked, socket, extra = () => ({})) => createWebSocketTap({
        masked,
        frame: data => sink.record(phase, { connection, ...data, ...socketQueueFields(socket), ...extra() }),
        gap: reason => sink.record("wire-observer-gap", { connection, phase, reason }),
      });
      const observe = (socket, side, readMasked, writeMasked) => {
        const inbound = tap("proxy-" + side + "-read", readMasked, socket);
        let writeContext, writeSeq = 0;
        const outbound = createWebSocketTap({ masked: writeMasked,
          frame: data => {
            writeContext.hasTrace ||= !!(data.traceIds.length || data.probeId);
            const { hasTrace: _hasTrace, ...write } = writeContext;
            sink.record("proxy-" + side + "-write", { connection, ...data, ...socketQueueFields(socket), ...write });
          },
          gap: reason => sink.record("wire-observer-gap", { connection, phase: "proxy-" + side + "-write", reason }),
        });
        const original = socket.write;
        socket.on("data", data => inbound.push(data));
        socket.write = function (data, encoding, callback) {
          // The proxy sends the HTTP upgrade response as a string first.
          if (!Buffer.isBuffer(data)) return Reflect.apply(original, this, arguments);
          const writeStartedAtMs = wireNow(), writableBytesBefore = socket.writableLength;
          const id = ++writeSeq;
          let context;
          const done = typeof encoding === "function" ? encoding : callback;
          let result;
          try {
            result = measureWriteCompletion ? original.call(this, data, typeof encoding === "function" ? undefined : encoding, error => {
              if (context?.hasTrace) sink.record("proxy-" + side + "-write-complete", {
                connection, writeSeq: id, writeStartedAtMs, failed: !!error, ...socketQueueFields(socket),
              });
              done?.(error);
            }) : Reflect.apply(original, this, arguments);
          } catch (error) {
            sink.record("proxy-write-threw", { connection, side, ...socketQueueFields(socket) });
            throw error;
          }
          context = { writeSeq: id, writeStartedAtMs, writeReturnedAtMs: wireNow(), writableBytesBefore,
            acceptedWithoutBackpressure: result, hasTrace: false };
          writeContext = context;
          outbound.push(data);
          if (!result) sink.record("proxy-write-backpressure", { connection, side, ...socketQueueFields(socket) }, wireNow());
          return result;
        };
        socket.on("drain", () => sink.record("proxy-write-drain", { connection, side, ...socketQueueFields(socket) }));
        socket.once("close", hadError => {
          socket.write = original;
          inbound.end();
          outbound.end();
          sink.record("proxy-socket-close", { connection, side, hadError, ...socketQueueFields(socket) });
        });
      };
      observe(upstream, "server", false, true);
      observe(browser, "browser", true, false);
    });
  });
}
