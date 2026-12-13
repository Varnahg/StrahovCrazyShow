// Opt-in production-build adapter only. The unmodified Colyseus SDK owns the
// socket API and the wire format, including handshakes and reconnects.
export function inputWorkerPlugin() {
  let transformed=false;
  return {
    name:"strahov-input-worker",
    apply:"build",
    enforce:"pre",
    transform(source,id) {
      if (!id.replaceAll("\\","/").endsWith("/@colyseus/sdk/build/transport/WebSocketTransport.mjs")) return;
      const native="const WebSocket = globalThis.WebSocket || NodeWebSocket;";
      if (source.split(native).length!==2 || !source.includes("colyseus.js@0.18.5"))
        throw Error("Unexpected Colyseus WebSocket transport, check the installed SDK");
      transformed=true;
      return source.replace(native,'import { InputWebSocket as WebSocket } from "/client/drive-wire-socket.ts";');
    },
    buildEnd(error) {
      if (!error && !transformed)throw Error("Input worker requested but the browser SDK was not found");
    },
  };
}
