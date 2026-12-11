type RelayEvent =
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
  readyState = 0;
  bufferedAmount = 0;
  onopen?: ((event: Event) => void) | null;
  onmessage?: ((event: MessageEvent) => void) | null;
  onerror?: ((event: Event) => void) | null;
  onclose?: ((event: CloseEvent) => void) | null;
  private readonly worker: Worker;

  constructor(url: string | URL, protocols?: string | string[], makeWorker = () =>
    new Worker(new URL("./drive-wire-socket.worker.ts", import.meta.url), { type: "module" })) {
    super();
    // The SDK first tries its Node constructor overload, then the browser overload.
    if (protocols !== undefined && typeof protocols !== "string" && !Array.isArray(protocols))
      throw new TypeError("Expected WebSocket subprotocols");
    this.url = String(url);
    this.worker = makeWorker();
    this.worker.onmessage = (event: MessageEvent<RelayEvent>) => {
      const row = event.data;
      switch (row.kind) {
        case "open":
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.emit(new Event("open"), this.onopen);
          break;
        case "message":
          try {
            if (this.readyState === 1) {
              const message = Object.assign(new MessageEvent("message", { data: row.data }),
                { workerReceivedAtMs: row.receivedAtMs });
              this.emit(message, this.onmessage);
            }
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
    this.worker.postMessage({ kind: "connect", url: this.url, protocols });
  }

  private emit<T extends Event>(event: T, listener?: ((event: T) => void) | null) {
    this.dispatchEvent(event);
    listener?.call(this, event);
  }

  private finish(init: CloseEventInit) {
    if (this.readyState === 3) return;
    this.readyState = 3;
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
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.worker.postMessage({ kind: "close", code, reason });
  }
}

export const DriveWebSocket = typeof Worker !== "undefined" && typeof location !== "undefined" &&
  new URLSearchParams(location.search).get("driveWireWorker") === "1" ? DriveWireSocket : globalThis.WebSocket;
