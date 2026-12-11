import { createWriteStream } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { wireNow, wireTraceIds } from "../shared/authority-trace";

/** Bounded, asynchronous JSONL sink for an isolated diagnostic run. */
export function createWireTraceWriter(file: string, layer: string) {
  const stream = createWriteStream(file, { flags: "wx" });
  const delay = monitorEventLoopDelay({ resolution: 10 });
  let seq = 0, dropped = 0, fault = false, ready = false;
  delay.enable();
  stream.on("open", () => { ready = true; });
  stream.on("error", () => { fault = true; });
  const health = () => ({ layer, seq, dropped, fault, ready, pendingBytes: stream.writableLength });
  const record = (kind: string, data: object = {}, atMs = wireNow()) => {
    const sequence = seq++;
    if (fault || stream.destroyed || stream.writableEnded || stream.writableLength > 1024 * 1024) {
      dropped++;
      return;
    }
    stream.write(JSON.stringify({ layer, seq: sequence, kind, atMs, ...data }) + "\n");
  };
  const timer = setInterval(() => {
    record("wire-heartbeat", { ...health(), seq, eventLoopMaxMs: delay.max / 1e6,
      eventLoopP95Ms: delay.percentile(95) / 1e6 });
    delay.reset();
  }, 1000);
  timer.unref();
  record("wire-start");
  return { record, health, async close() {
    clearInterval(timer);
    delay.disable();
    record("wire-end", health());
    if (!stream.destroyed) await new Promise<void>(resolve => stream.end(resolve));
  } };
}

type Sink = Pick<ReturnType<typeof createWireTraceWriter>, "record">;
type CounterSocket = {
  bytesRead?: number; bytesWritten?: number; readableLength?: number; writableLength?: number; writableNeedDrain?: boolean;
};
export const socketQueueFields = (socket?: CounterSocket) => ({
  bytesRead: socket?.bytesRead, bytesWritten: socket?.bytesWritten,
  readableBytes: socket?.readableLength, writableBytes: socket?.writableLength, needDrain: socket?.writableNeedDrain,
});
type SenderSocket = {
  bufferedAmount: number; readyState: number; _socket?: CounterSocket;
  send: (data: unknown, options: unknown, done?: (error?: Error) => void) => void;
  ping?: (data: string, mask: boolean, done: (error?: Error) => void) => void;
  on: (event: "pong", listener: (data: Buffer) => void) => void;
  off: (event: "pong", listener: (data: Buffer) => void) => void;
  prependListener: (event: "message", listener: (data: unknown) => void) => void;
  once: (event: "close", listener: (code: number) => void) => void;
};
type TransportClient = {
  ref?: SenderSocket; state: number; _enqueuedMessages?: unknown[]; _pendingFrames?: unknown[];
  enqueueRaw: (data: unknown, options: unknown) => void;
};
const observedClients = new WeakSet<object>();

/** Keep the existing Colyseus transport and preserve callback/error behavior.
 * The ws callback confirms completion of the local write, not TCP delivery. */
export function observeServerWire(client: TransportClient, connection: number, sink: Sink) {
  const ws = client.ref;
  if (!ws || observedClients.has(client) || typeof ws.prependListener !== "function" || typeof client.enqueueRaw !== "function") {
    sink.record("wire-observer-unavailable", { connection });
    return;
  }
  observedClients.add(client);
  const queues = () => ({
    connection, wsBufferedBytes: ws.bufferedAmount, wsState: ws.readyState,
    joinQueue: client._enqueuedMessages?.length ?? 0, patchQueue: client._pendingFrames?.length ?? 0,
    ...socketQueueFields(ws._socket),
  });
  const originalQueue = client.enqueueRaw;
  const originalSend = ws.send;
  const probe = process.env.STRAHOV_WIRE_NATIVE_PROBE === "1" ? ws.ping : undefined;
  const pendingProbes = new Set<string>();
  let nextProbeAtMs = 0;
  const pong = (data: Buffer) => {
    const traceId = data.toString("latin1");
    if (pendingProbes.delete(traceId))
      sink.record("server-ws-native-pong", { traceId, ...queues() });
  };
  if (probe) ws.on("pong", pong);
  client.enqueueRaw = function (data, options) {
    const traceIds = wireTraceIds(data);
    if (traceIds.length) sink.record("server-colyseus-enqueue", { traceIds, ...queues(), clientState: client.state });
    const result = originalQueue.call(this, data, options);
    if (traceIds.length) sink.record("server-colyseus-enqueued", { traceIds, ...queues(), clientState: client.state });
    return result;
  };
  ws.send = function (data, options, done) {
    const traceIds = wireTraceIds(data);
    if (!traceIds.length) return originalSend.call(this, data, options, done);
    sink.record("server-ws-send", { traceIds, ...queues() });
    const result = originalSend.call(this, data, typeof options === "function" ? undefined : options, error => {
      sink.record("server-ws-write-complete", { traceIds, ...queues(), failed: !!error });
      if (typeof options === "function") options(error);
      else done?.(error);
    });
    const atMs = wireNow();
    const traceId = probe && ws.readyState === 1 && atMs >= nextProbeAtMs
      ? traceIds.find(id => id.startsWith("stx-a-")) : undefined;
    if (probe && traceId) {
      nextProbeAtMs = atMs + 200;
      if (pendingProbes.size >= 64) {
        const oldest = pendingProbes.values().next().value!;
        pendingProbes.delete(oldest);
        sink.record("server-ws-native-probe-expired", { traceId: oldest, connection });
      }
      pendingProbes.add(traceId);
      sink.record("server-ws-native-ping", { traceId, ...queues() }, atMs);
      // Same WS sender, so the control frame follows the sampled authority.
      probe.call(this, traceId, false, error => {
        if (error) pendingProbes.delete(traceId);
        sink.record("server-ws-native-ping-write-complete", { traceId, ...queues(), failed: !!error });
      });
    }
    return result;
  };
  ws.prependListener("message", data => {
    const traceIds = wireTraceIds(data);
    if (traceIds.length) sink.record("server-ws-received", { traceIds, ...queues() });
  });
  ws.once("close", code => {
    if (probe) ws.off("pong", pong);
    client.enqueueRaw = originalQueue;
    ws.send = originalSend;
    sink.record("server-ws-close", { code, ...queues() });
  });
  sink.record("server-ws-observed", queues());
}
