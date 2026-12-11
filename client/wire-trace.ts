import { wireNow, wireTraceIds } from "../shared/authority-trace";

type Emit = (kind: string, data: object) => void;
type WireRow = { kind: string; atMs: number; seq: number };
const socketBuffer = (socket?: WebSocket) => (socket as (WebSocket & { workerRelay?: boolean }) | undefined)?.workerRelay
  ? { workerRelayBufferedBytes: socket?.bufferedAmount }
  : { wsBufferedBytes: socket?.bufferedAmount };

/** Trace the existing SDK socket. Batch observations away from the generic
 * 100-events/s limit. Keep only timing and identifiers, never payloads. */
export function observeBrowserWire(source: WebSocket | undefined | (() => WebSocket | undefined), emit: Emit, queues: () => object = () => ({})) {
  const run = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2, "0")).join("");
  let nextInput = 0, seq = 0, lastHeartbeat = wireNow(), disposed = false;
  let batch: WireRow[] = [];
  const flush = () => {
    if (!batch.length) return;
    const rows = batch;
    batch = [];
    emit("wire-trace-batch", { run, firstSeq: rows[0].seq, lastSeq: rows.at(-1)!.seq, rows });
  };
  const record = (kind: string, data: object = {}, atMs = wireNow()) => {
    if (disposed) return;
    batch.push({ ...data, kind, atMs, seq: seq++ });
    if (batch.length >= 64) flush();
  };
  const getSocket = typeof source === "function" ? source : () => source;
  let socket: WebSocket | undefined, originalMessage: WebSocket["onmessage"] | undefined, originalSend: WebSocket["send"] | undefined;
  const onMessage: WebSocket["onmessage"] = function (this: WebSocket, event) {
    const at = wireNow(), traceIds = wireTraceIds(event.data);
    const workerReceivedAtMs = (event as MessageEvent & { workerReceivedAtMs?: number }).workerReceivedAtMs;
    if (traceIds.length) record("browser-ws-received", {
      traceIds, ...socketBuffer(this),
      eventAtMs: performance.timeOrigin + event.timeStamp,
      workerReceivedAtMs,
    }, at);
    return originalMessage?.call(this, event);
  };
  const send: WebSocket["send"] = function (this: WebSocket, data) {
    const traceIds = wireTraceIds(data);
    if (traceIds.length) record("browser-ws-send", { traceIds, ...socketBuffer(this) });
    originalSend!.call(this, data);
    if (traceIds.length) record("browser-ws-send-returned", { traceIds, ...socketBuffer(this) });
  };
  const close = (event: CloseEvent) => record("browser-ws-close", { code: event.code, clean: event.wasClean });
  const error = () => record("browser-ws-error");
  const detach = () => {
    if (!socket) return;
    if (socket.onmessage === onMessage) socket.onmessage = originalMessage ?? null;
    if (socket.send === send && originalSend) socket.send = originalSend;
    socket.removeEventListener("close", close);
    socket.removeEventListener("error", error);
  };
  const refresh = (initial = false) => {
    const next = getSocket();
    if (disposed || (!initial && next === socket)) return;
    detach();
    if (!initial) record("wire-observer-gap", { reason: "browser-socket-replaced-before-rebind" });
    socket = next;
    originalMessage = socket?.onmessage;
    originalSend = socket?.send;
    if (socket && typeof originalSend === "function") {
      socket.onmessage = onMessage;
      socket.send = send;
      socket.addEventListener("close", close);
      socket.addEventListener("error", error);
      record("browser-ws-observed", { wsState: socket.readyState, binaryType: socket.binaryType });
    } else record("wire-observer-unavailable");
  };
  refresh(true);
  const timer = setInterval(() => {
    refresh();
    const now = wireNow();
    record("browser-wire-heartbeat", {
      intervalMs: now - lastHeartbeat, wsState: socket?.readyState, ...socketBuffer(socket),
      visibility: typeof document === "undefined" ? undefined : document.visibilityState, ...queues(),
    }, now);
    lastHeartbeat = now;
    flush();
  }, 250);
  const pagehide = () => { record("browser-wire-pagehide"); flush(); };
  if (typeof window !== "undefined") window.addEventListener("pagehide", pagehide, true);
  return {
    record,
    refresh,
    inputId: () => "stx-i-" + run + "-" + ++nextInput + "~",
    dispose() {
      if (disposed) return;
      clearInterval(timer);
      if (typeof window !== "undefined") window.removeEventListener("pagehide", pagehide, true);
      detach();
      record("browser-wire-end");
      flush();
      disposed = true;
    },
  };
}
