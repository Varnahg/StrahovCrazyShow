import { NetworkInbox } from "./network-planner-bridge";
import { WorkerInputPlanner, type PlannerSample } from "./network-planner";

type Command =
  | { kind: "connect"; url: string; protocols?: string | string[]; inbox?:SharedArrayBuffer; activate?:boolean }
  | { kind: "planner"; generation:number; sample:PlannerSample }
  | { kind: "send"; data: ArrayBuffer }
  | { kind: "consumed"; bytes: number }
  | { kind: "close"; code?: number; reason?: string };

const owner = self as unknown as {
  onmessage: ((event: MessageEvent<Command>) => void) | null;
  postMessage(message: object, transfer?: Transferable[]): void;
};
let socket: WebSocket | undefined;
let inbox: NetworkInbox | undefined, planner: WorkerInputPlanner | undefined, activate=false;
let unconsumed = 0, queuedBytes = 0, closing = false;
owner.onmessage = ({ data: command }) => {
  switch (command.kind) {
    case "connect": {
      if (socket) return;
      if(command.inbox) {
        inbox=new NetworkInbox(command.inbox);
        planner=new WorkerInputPlanner();
        activate=command.activate===true;
      }
      try { socket = new WebSocket(command.url, command.protocols); }
      catch {
        inbox?.close();
        owner.postMessage({ kind: "error" });
        owner.postMessage({ kind: "close", code: 1006, reason: "", wasClean: false });
        return;
      }
      socket.binaryType = "arraybuffer";
      socket.onopen = () => owner.postMessage({ kind: "open" });
      socket.onerror = () => owner.postMessage({ kind: "error" });
      socket.onclose = ({ code, reason, wasClean }) => {
        closing = true;
        inbox?.close();
        owner.postMessage({ kind: "close", code, reason, wasClean });
      };
      socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
        if (closing) return;
        const receivedAtMs = performance.timeOrigin + performance.now();
        if(inbox) {
          const result=inbox.publish(data,receivedAtMs);
          if(result==="notify")owner.postMessage({kind:"inbox"});
          if(result!=="full")return;
          closing=true;
          inbox.close();
          owner.postMessage({kind:"error"});
          owner.postMessage({kind:"close",code:1006,reason:"Worker inbox full",wasClean:false});
          socket?.close();
          return;
        }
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
    case "planner": {
      if(!inbox || !planner || closing || command.generation!==inbox.generation) return;
      const failed=planner.failed;
      try {planner.sample(command.sample);}
      catch {planner.failed=true;}
      inbox.observe(command.generation,planner.matches,planner.failed && !failed,activate && planner.ready);
      return;
    }
    case "send": {
      if (closing || socket?.readyState !== WebSocket.OPEN) {
        inbox?.close();
        return;
      }
      socket.send(command.data);
      owner.postMessage({ kind: "sent", bytes: command.data.byteLength });
      break;
    }
    case "consumed":
      unconsumed--;
      queuedBytes -= command.bytes;
      break;
    case "close":
      closing = true;
      inbox?.close();
      try { socket?.close(command.code, command.reason); }
      catch {
        // The SDK has already handled its synchronous reconnect close code.
        socket?.close();
      }
      break;
  }
};

export {};
