type Command =
  | { kind: "connect"; url: string; protocols?: string | string[] }
  | { kind: "send"; data: ArrayBuffer }
  | { kind: "consumed"; bytes: number }
  | { kind: "close"; code?: number; reason?: string };

const owner = self as unknown as {
  onmessage: ((event: MessageEvent<Command>) => void) | null;
  postMessage(message: object, transfer?: Transferable[]): void;
};
let socket: WebSocket | undefined;
let unconsumed = 0, queuedBytes = 0, closing = false;
owner.onmessage = ({ data: command }) => {
  switch (command.kind) {
    case "connect": {
      if (socket) return;
      try { socket = new WebSocket(command.url, command.protocols); }
      catch {
        owner.postMessage({ kind: "error" });
        owner.postMessage({ kind: "close", code: 1006, reason: "", wasClean: false });
        return;
      }
      socket.binaryType = "arraybuffer";
      socket.onopen = () => owner.postMessage({ kind: "open" });
      socket.onerror = () => owner.postMessage({ kind: "error" });
      socket.onclose = ({ code, reason, wasClean }) => owner.postMessage({ kind: "close", code, reason, wasClean });
      socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
        if (closing) return;
        const receivedAtMs = performance.timeOrigin + performance.now();
        queuedBytes += typeof data === "string" ? data.length : data.byteLength;
        if (++unconsumed > 512 || queuedBytes > 8 * 1024 * 1024) {
          // The ordered SDK stream cannot skip frames. Fail closed and let it reconnect.
          closing = true;
          owner.postMessage({ kind: "error" });
          owner.postMessage({ kind: "close", code: 1006, reason: "Worker relay backlog", wasClean: false });
          socket?.close();
          return;
        }
        owner.postMessage({ kind: "message", data, receivedAtMs }, typeof data === "string" ? [] : [data]);
      };
      break;
    }
    case "send": {
      try { if (socket?.readyState === WebSocket.OPEN) socket.send(command.data); }
      finally { owner.postMessage({ kind: "sent", bytes: command.data.byteLength }); }
      break;
    }
    case "consumed":
      unconsumed--;
      queuedBytes -= command.bytes;
      break;
    case "close":
      closing = true;
      try { socket?.close(command.code, command.reason); }
      catch {
        // The SDK has already handled its synchronous reconnect close code.
        socket?.close();
      }
      break;
  }
};

export {};
