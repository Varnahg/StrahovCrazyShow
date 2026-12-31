import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script, createContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import { currentRoomCallbacks } from "../client/room-callbacks";
import { AutoReconnect, disableSdkReconnect, terminalRoomError } from "../client/auto-reconnect";
import { DoorConnection } from "../client/door-connection";
import { placeCadDoorDefinition } from "../shared/cad-doors";
import { MotionDecoder, MotionEncoder } from "../shared/motion-codec";
import { PROTOCOL_VERSION, FIXED_DT, canonicalInput, ownerAuthorityProgress } from "../shared/netcode";
import { movementFromKeys } from "../shared/controls";
import { textEntryTarget, worldKeyboardAllowed } from "../client/interaction";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { FrameInputBuffer } from "../client/network-input-buffer";
import {
  AuthorityBuffer,
  authorityDeliveryTiming,
  type ReceivedAuthority,
} from "../client/authority-buffer";
import { NetworkProbe } from "../client/network-probe";
import { NetworkTimeline } from "../client/network-timeline";
import { ProductionPlayback } from "../client/production-playback";
import { PLAYBACK_INTERVAL_MS } from "../shared/production-playback";
import { readWebGpuMainPassTiming } from "../client/gpu-diagnostics";
import { snapshotAcceptedAuthorityDiagnostics } from "../client/game-diagnostics";
import { selectSeasonPreview } from "../client/season-preview";
import { requestWebGlFallback } from "../client/render-fallback";
import type { LightingPreviewSelection } from "../client/lighting-preview";

const fixtureDoor = placeCadDoorDefinition({id:"fixture-door",buildingId:"b06",floor:"N01",sourceDoorId:"fixture-source",
  renderPartIds:["fixture-leaf"],collisionPartIds:[],hingeModel:{x:0,y:1,z:0},
  closedPose:{position:{x:.5,y:1,z:0},rotationY:0},collider:{halfExtents:{x:.5,y:1,z:.02}},
  openAngle:Math.PI/2,handleModel:{x:.9,y:1,z:0},defaultOpen:false},
  {translation:{x:0,y:0,z:0},yaw:0});
const doorIdentity={worldEpoch:"fixture-room",definitionHash:"a".repeat(64)};

// Execute the actual UI subscriptions, without booting React/WebGL. This catches
// a missing guard on any handler, not only the helper's isolated behavior.
const ui = ts.createSourceFile(
  "ui.tsx",
  readFileSync(new URL("../client/ui.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const app = ui.statements.find(
  (node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === "App",
)!;
const declarations = app.body!.statements.flatMap((node) =>
  ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [],
);
const callbackNames = [
  "playbackInView",
  "resetConnectionDiagnostics",
  "clearRoomState",
  "disconnectRoom",
  "applyReceivedAuthority",
  "drainAuthorities",
  "syncNetworkStage",
  "bind",
  "canReconnect",
  "connect",
  "reconnect",
  "enter",
  "leave",
  "changeChatMode",
  "openChat",
  "openHumanChat",
  "expireAccount",
  "recovery",
];
const callbackSource = callbackNames.map((name) => {
  const declaration = declarations.find(
    (node) => ts.isIdentifier(node.name) && node.name.text === name,
  );
  assert.ok(declaration?.initializer, `App must define ${name}`);
  return `const ${name} = ${declaration.initializer.getText(ui)};`;
});
const startupEffects = app.body!.statements.filter(
  (node): node is ts.ExpressionStatement =>
    ts.isExpressionStatement(node) &&
    ts.isCallExpression(node.expression) &&
    node.expression.expression.getText(ui) === "useEffect" &&
    Boolean(
      node.expression.arguments[0]?.getText(ui).includes("await g.start()"),
    ),
);
assert.equal(startupEffects.length, 1, "one actual Game lifecycle effect");
const startupEffect = (startupEffects[0].expression as ts.CallExpression)
  .arguments[0];
const hookNames = ["onInput", "onInputFrame", "onBeforeInputFrame", "onNetworkDiagnostics", "onAction"];
const hookAssignments: ts.ExpressionStatement[] = [];
function findHookAssignments(node: ts.Node) {
  if (
    ts.isExpressionStatement(node) &&
    ts.isBinaryExpression(node.expression) &&
    node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.expression.left) &&
    node.expression.left.expression.getText(ui) === "g" &&
    hookNames.includes(node.expression.left.name.text)
  )
    hookAssignments.push(node);
  ts.forEachChild(node, findHookAssignments);
}
findHookAssignments(startupEffect);
assert.deepEqual(
  hookAssignments
    .map(
      (node) =>
        (
          (node.expression as ts.BinaryExpression)
            .left as ts.PropertyAccessExpression
        ).name.text,
    )
    .sort(),
  [...hookNames].sort(),
  "each tested hook must be assigned exactly once by the real lifecycle",
);
function compileScript(source: string) {
  return new Script(
    ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
      transformers: {
        before: [
          (context) => (source) => {
            const visit: ts.Visitor = (node) => {
              if (
                ts.isCallExpression(node) &&
                node.expression.kind === ts.SyntaxKind.ImportKeyword &&
                node.arguments[0] &&
                ts.isStringLiteral(node.arguments[0])
              ) {
                const loader =
                  node.arguments[0].text === "./game"
                    ? "testLoadGame"
                    : node.arguments[0].text === "./render-engine"
                      ? "testLoadRenderEngine"
                      : undefined;
                if (loader)
                  return ts.factory.createCallExpression(
                    ts.factory.createIdentifier(loader),
                    undefined,
                    [],
                  );
              }
              return ts.isMetaProperty(node) &&
                node.keywordToken === ts.SyntaxKind.ImportKeyword
                ? ts.factory.createIdentifier("testImportMeta")
                : ts.visitEachChild(node, visit, context);
            };
            return ts.visitNode(source, visit) as ts.SourceFile;
          },
        ],
      },
    }).outputText,
  );
}
const callbacksScript = compileScript(
  [
    ...callbackSource,
    `const installFrameHooks = (g) => { ${hookAssignments.map((node) => node.getText(ui)).join("\n")} };`,
    `({ ${callbackNames.join(",")}, installFrameHooks });`,
  ].join("\n"),
);
const startupScript = compileScript(`(${startupEffect.getText(ui)})()`);
const inputBufferInitialization = app.body!.statements.find(n =>
  ts.isIfStatement(n) && n.expression.getText(ui) === "!inputBuffer.current")!;
assert.ok(inputBufferInitialization);
const inputBufferScript = compileScript(inputBufferInitialization.getText(ui));
const timingEffect = app.body!.statements.find(
  (node): node is ts.ExpressionStatement => ts.isExpressionStatement(node) &&
    ts.isCallExpression(node.expression) && node.expression.expression.getText(ui) === "useEffect" &&
    Boolean(node.expression.arguments[0]?.getText(ui).includes("const probeTimer")),
)!;
const timingScript = compileScript(`(${(timingEffect.expression as ts.CallExpression).arguments[0].getText(ui)})()`);
const wakeEffect = app.body!.statements.find(n => ts.isExpressionStatement(n) &&
  ts.isCallExpression(n.expression) && n.expression.expression.getText(ui) === "useEffect" &&
  n.expression.arguments[0]?.getText(ui).includes('addEventListener("online", refresh)')) as ts.ExpressionStatement;
const wakeScript = compileScript(`(${(wakeEffect.expression as ts.CallExpression).arguments[0].getText(ui)})()`);

const gameSource = ts.createSourceFile(
  "game.ts",
  readFileSync(new URL("../client/game.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const gameClass = gameSource.statements.find(
  (node): node is ts.ClassDeclaration =>
    ts.isClassDeclaration(node) && node.name?.text === "Game",
)!;
function gameMethod(name: string) {
  const method = gameClass.members.find(
    (node): node is ts.MethodDeclaration =>
      ts.isMethodDeclaration(node) && node.name.getText(gameSource) === name,
  );
  assert.ok(method?.body, `Game must define ${name}`);
  return method;
}
const gamePrinter = ts.createPrinter();
function executableGameMethod(name: string) {
  const method = gameMethod(name);
  // Object-literal harnesses have no TypeScript access modifiers. Preserve the
  // actual parameters/body; only remove private syntax from the source AST.
  return gamePrinter.printNode(
    ts.EmitHint.Unspecified,
    ts.factory.updateMethodDeclaration(
      method,
      method.modifiers?.filter(
        (modifier) => modifier.kind !== ts.SyntaxKind.PrivateKeyword,
      ),
      method.asteriskToken,
      method.name,
      method.questionToken,
      method.typeParameters,
      method.parameters,
      method.type,
      method.body,
    ),
    gameSource,
  );
}
const frame = gameMethod("frame");
const simulationIndex = frame.body!.statements.findIndex(
  (statement) =>
    ts.isExpressionStatement(statement) &&
    ts.isCallExpression(statement.expression) &&
    statement.expression.expression.getText(gameSource) ===
      "this.advanceSimulation",
);
assert.ok(simulationIndex >= 0);
// Retain the actual contiguous frame prefix and whole simulation method. Only
// the unrelated render tail is omitted; callback ordering is not reconstructed.
const gameMethodsScript = compileScript(`({
  ${executableGameMethod("capturePreviousCarPose")},
  ${executableGameMethod("updateNetworkPresentation")},
  ${executableGameMethod("advanceSimulation")},
  frame() { ${frame
    .body!.statements.slice(0, simulationIndex + 1)
    .map((node) => node.getText(gameSource))
    .join("\n")} }
})`);

const poseMethodsScript = compileScript(`({
  ${executableGameMethod("capturePreviousCarPose")},
  ${executableGameMethod("pruneDoorPrediction")},
  ${executableGameMethod("reconcile")},
  ${executableGameMethod("advanceSimulation")}
})`);
const doorRecoveryMethodsScript = compileScript(`({
  ${executableGameMethod("requestDoorResync")},
  ${executableGameMethod("reconcile")}
})`);

for (const path of ["simulation", "reconcile"] as const) {
  test(`actual Game ${path} captures one detached fresh car pose at the original boundary`, () => {
    const events: string[] = [];
    const rawPose = {
      position: { x: 1, y: 2, z: 3 },
      rotation: { x: 0.1, y: 0.2, z: 0.3, w: 0.9 },
    };
    const context = createContext({
      Vector3, Quaternion, FIXED_DT, canonicalInput, movementFromKeys,
      snapshotAcceptedAuthorityDiagnostics,
      sessionDiagnostics: { event() {} },
      performance: { now: () => 1000 },
    });
    const game: any = {
      ...poseMethodsScript.runInContext(context),
      ready: true, disposed: false, network: false, respawnPending: false,
      accumulator: 0, seq: 0, yaw: 0, keys: new Set(),
      localId: "self", lastAuthorityTick: -1,
      previousPosition: new Vector3(90, 80, 70),
      visualOffset: Vector3.Zero(), carSnapshots: [],
      diagnosticNetwork: { authorityPackets: 0, corrections: 0, resyncs: 0 },
      prediction: { states: new Map(), inputs: [], acknowledge() {} },
      predictionDoorRevisions: new Map(),
      snapshots: { remove() {} },
      networkTimeline: { acceptAuthority: () => ({ accepted: true, replay: [], rebase: false }) },
      resetPredictionHistory() {},
      trafficInstant: () => 1234,
      onInputFrame: () => events.push("input-frame"),
    };
    const assertPose = () => {
      const captured = game.previousCarPose;
      assert.ok(captured.position instanceof Vector3);
      assert.ok(captured.rotation instanceof Quaternion);
      assert.notEqual(captured, rawPose);
      assert.notEqual(captured.position, rawPose.position);
      assert.notEqual(captured.rotation, rawPose.rotation);
      assert.deepEqual(captured.position.asArray(), Object.values(rawPose.position));
      assert.deepEqual(captured.rotation.asArray(), Object.values(rawPose.rotation));
    };
    game.actor = {
      position: { x: 10, y: 20, z: 30 }, vehicle: true,
      step() {
        events.push("step");
        assertPose();
        rawPose.position.x += 50;
        rawPose.rotation.w += 0.1;
      },
      restore(state: { position: { x: number; y: number; z: number } }) {
        events.push("restore");
        this.position = { ...state.position };
        rawPose.position.x = state.position.x + 1;
        rawPose.rotation.w = state.position.y + 2;
      },
    };
    game.sim = {
      car: { getVisualPose() {
        events.push("pose");
        assert.deepEqual(game.previousPosition.asArray(), Object.values(game.actor.position));
        return rawPose;
      } },
      tick: () => events.push("tick"),
    };
    let previous: any;
    for (const tick of [1, 2]) {
      events.length = 0;
      if (path === "simulation") game.advanceSimulation(FIXED_DT, 1000);
      else {
        assert.equal(game.reconcile({
          tick, ack: tick, time: 1000, resync: true,
          state: { position: { x: tick * 10, y: 20, z: 30 }, vehicle: true },
        }, 1000), true);
        assertPose();
      }
      assert.deepEqual(events, path === "simulation"
        ? ["pose", "step", "tick", "input-frame"] : ["restore", "pose"]);
      const captured = game.previousCarPose;
      if (previous) {
        assert.notEqual(captured, previous);
        assert.notEqual(captured.position, previous.position);
        assert.notEqual(captured.rotation, previous.rotation);
      }
      const position = captured.position.asArray(), rotation = captured.rotation.asArray();
      rawPose.position.y += 100;
      rawPose.rotation.z += 0.25;
      assert.deepEqual(captured.position.asArray(), position);
      assert.deepEqual(captured.rotation.asArray(), rotation);
      previous = captured;
    }
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function pendingFetch(url: string, init: RequestInit) {
  const response = deferred<any>(),
    body = deferred<any>();
  return {
    url, init,
    response,
    body,
    jsonCalls: 0,
    respond(ok = true, status = ok ? 200 : 403) {
      response.resolve({
        ok, status,
        json: () => {
          this.jsonCalls++;
          return body.promise;
        },
      });
    },
  };
}

class FakeRoom {
  reconnection = { enabled: true };
  connection = { isOpen: true };
  dropCallbacks: ((code: number) => void)[] = [];
  reconnectCallbacks: (() => void)[] = [];
  onDrop(cb: (code: number) => void) { this.dropCallbacks.push(cb); }
  onReconnect(cb: () => void) { this.reconnectCallbacks.push(cb); }
  messages = new Map<string, (data: any) => void>();
  leaveListeners: ((code: number) => void)[] = [];
  errorListeners: ((code: number, message?: string) => void)[] = [];
  sent: [string, unknown][] = [];
  leaveRequests: boolean[] = [];
  leaveError?: Error;
  duringLeave?: () => void;
  resolveLeave?: (code: number) => void;

  onMessage(type: string, callback: (data: any) => void) {
    assert.equal(this.messages.has(type), false, `duplicate ${type} listener`);
    this.messages.set(type, callback);
  }
  onLeave(callback: (code: number) => void) {
    this.leaveListeners.push(callback);
  }
  onError(callback: (code: number, message?: string) => void) {
    this.errorListeners.push(callback);
  }
  send(type: string, data?: unknown) {
    this.sent.push([type, data]);
  }
  message(type: string, data: unknown) {
    assert.ok(this.messages.has(type), `missing ${type} listener`);
    this.messages.get(type)!(data);
  }
  error() {
    this.errorListeners.forEach((callback) => callback(4000, "socket error"));
  }
  leave(consented = true) {
    this.leaveRequests.push(consented);
    // Like SDK LEAVE_ROOM: sending does not remove the retained listeners.
    this.duringLeave?.();
    if (this.leaveError) return Promise.reject(this.leaveError);
    return new Promise<number>((resolve) => (this.resolveLeave = resolve));
  }
  close(code = 1000) {
    this.leaveListeners.forEach((callback) => callback(code));
    this.resolveLeave?.(code);
  }
}

function fixture() {
  let clockNow = 2000;
  const effects: string[] = [];
  const diagnostics: { kind: string; data: unknown }[] = [];
  const state: Record<string, any> = { messages: [] };
  const lightingPreviewRef = { current: { mode: "real", instant: null } as LightingPreviewSelection };
  const refs = {
    lightingPreviewRef,
    seasonPreviewRef: { current: selectSeasonPreview("real", lightingPreviewRef.current, Date.UTC(2026, 9, 25, 12)) },
    room: { current: null as FakeRoom | null },
    connectionAttempt: { current: 0 },
    connectedRef: { current: false },
    networkProbeRef: {
      current: new NetworkProbe({
        now: () => clockNow,
        send: () => {},
        longTasks: () => null,
      }),
    },
    inputBuffer: {
      current: new FrameInputBuffer({
        now: () => 2000,
        canSend: () => true,
        send: () => {},
      }),
    },
    authorityBufferRef: { current: new AuthorityBuffer() },
    socketReceipts: { current: null },
    bootstrapAuthorityRef: { current: null as ReceivedAuthority | null },
    wireTraceRef: { current: null },
    doorConnectionRef: { current: null as DoorConnection | null },
    playersRef: { current: [] },
    playersById: { current: new Map<string, any>() },
    carState: { current: null },
    idRef: { current: "guest" },
    modeRef: { current: "multi" },
    profileRef: { current: {} },
    accountRef: { current: { mode: "local", account: null as { id: string } | null } },
    loggingOut: { current: false },
    dirtyAccountProfile: { current: false },
    accountDraft: { current: null },
    renderPreferencesRef: { current: { version: 2, mode: "medium", targetFps: 60 } },
  };
  const fetches: ReturnType<typeof pendingFetch>[] = [];
  const joins: {
    worldId: string;
    options: unknown;
    signal?: AbortSignal | null;
    result: ReturnType<typeof deferred<FakeRoom>>;
  }[] = [];
  const storage = new Map<string, string>([
    ["strahov.session", "prior-session-token"],
  ]);
  const game: Record<string, any> = {
    ready: true,
    network: true,
    canvas: { dataset: {} },
    localPlayer: { id: "self" },
    signal: {
      isActive: () => false,
      receive(event: unknown) {
        effects.push("signal.receive");
        state.signalEvent = event;
      },
      close() {},
    },
    race: {
      isActive: () => false,
      receive(event: unknown) {
        effects.push("race.receive");
        state.raceEvent = event;
      },
      close() {},
    },
    networkTimeline: {
      setRtt: (value: number, measuredAt?: number) => {
        state.rttMs = value;
        state.rttMeasuredAt = measuredAt;
      },
      resetRttSelection: () => { state.rttSelectionResets = (state.rttSelectionResets ?? 0) + 1; },
    },
    setWeatherPreview() {},
  };
  for (const method of [
    "setLocalId",
    "resetRoomPrediction",
    "resetRoomCars",
    "setUiModal",
    "resetDiagnosticContext",
    "updatePlayers",
    "receiveTraffic",
    "syncMotion",
    "reconcile",
    "setFound",
    "setCar",
    "setEmote",
    "cancelRespawn",
    "selectTarget",
    "attachDoorTimeline",
  ])
    game[method] = (...args: unknown[]) => {
      if (method === "setLocalId") game.localId = args[0];
      effects.push(`game.${method}`);
      state[`game.${method}`] = args;
      return true;
    };
  const environment: Record<string, any> = {
    signalGame: game.signal,
    idleGraphicsState: { applying: false, phase: null, error: null, restartRequired: false },
    exports: {},
    ...refs,
    game: { current: game },
    chat: {
      reset: () => { state.messages = []; effects.push("chat.reset"); },
      receive: (message: unknown) => { state.messages.push(message); effects.push("chat.receive"); },
      result: (result: unknown) => { state.chatResult = result; effects.push("chat.result"); },
      fail: (reason: string) => { state.chatFailure = reason; effects.push("chat.fail"); },
    },
    chatModeRef: { current: "idle" },
    chatBeforeExpand: { current: "idle" },
    chatOtherUiOpen: { current: false },
    chatReturnPointer: { current: null },
    chatReturnClick: { current: false },
    canvas: { current: { focus() {} } },
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    navigator: { onLine: true },
    AutoReconnect,
    disableSdkReconnect,
    terminalRoomError,
    Error,
    document: { activeElement: null, hidden: false },
    HTMLElement: class {},
    currentRoomCallbacks,
    requestWebGlFallback,
    window: { location: { hostname: "localhost", search: "" } },
    rendererGeneration: 0,
    observeStartupProgress: () => () => {},
    paintStartupStage: async () => {},
    DoorConnection,
    CAD_DOOR_DEFINITIONS: [fixtureDoor],
    CAD_DOOR_DEFINITION_HASH: doorIdentity.definitionHash,
    sessionDiagnostics: {
      event: (kind: string, data: unknown = {}) =>
        diagnostics.push({ kind, data: structuredClone(data) }),
    },
    MotionDecoder,
    PROTOCOL_VERSION,
    ownerAuthorityProgress,
    testImportMeta: { env: {} },
    location: { origin: "http://test.invalid" },
    localizeNotice: (text: string) => text,
    authMessage: (text: string) => text,
    localizeText: (text: string) => text,
    observeBrowserWire: () => null,
    makeDemoEvents: () => [{ id: "guest-demo" }],
    initialActivity: { hunt: [] },
    sessionStorage: {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => {
        effects.push("sessionStorage.setItem");
        storage.set(key, value);
      },
    },
    fetch: (url: string, init: RequestInit) => {
      const request = pendingFetch(url, init);
      fetches.push(request);
      return request.response.promise;
    },
    Client: class {
      http = { options: {} as RequestInit };
      joinById(worldId: string, options: unknown) {
        const result = deferred<FakeRoom>();
        joins.push({ worldId, options, signal: this.http.options.signal, result });
        return result.promise;
      }
    },
    performance: { now: () => clockNow },
    t: (text: string) => text,
    notice: (message: string) => {
      effects.push("notice");
      state.notice = message;
    },
    reward: (name: string) => {
      effects.push("reward");
      state.reward = name;
    },
  };
  for (const name of [
    "Connected",
    "PlayerChatSupported",
    "ChatMode",
    "ChatFocusRequest",
    "SelfId",
    "Players",
    "Events",
    "Activity",
    "Social",
    "WorldSelection",
    "Mode",
    "Ready",
    "JournalOpen",
    "EmotesOpen",
    "Busy",
    "Error",
    "RendererCompatibility",
    "RendererGeneration",
    "StartupStage",
    "GraphicsState",
    "AiChatActive",
    "Channel",
    "Panel",
    "EditAccount",
    "AccountProfile",
    "AccountStatus",
    "AccountRewards",
  ]) {
    const key = name[0].toLowerCase() + name.slice(1);
    environment[`set${name}`] = (value: any) => {
      effects.push(`set${name}`);
      state[key] = typeof value === "function" ? value(state[key]) : value;
    };
  }
  environment.RecoveryClient = environment.Client;
  const context = createContext(environment);
  const callbacks = callbacksScript.runInContext(context) as {
    resetConnectionDiagnostics: () => void;
    installFrameHooks: (game: Record<string, any>) => void;
    syncNetworkStage: (game: {
      network: boolean;
      canvas: { dataset: Record<string, string> };
    }) => void;
    bind: (room: FakeRoom) => void;
    drainAuthorities: () => void;
    leave: () => void;
    connect: () => Promise<boolean>;
    recovery: AutoReconnect;
    enter: (mode: "guest" | "multi") => Promise<void>;
    openHumanChat: (channel: string) => void;
  };
  return {
    ...callbacks,
    reconnect: () => callbacks.recovery.manual(),
    ...refs,
    game,
    context,
    environment,
    setClock: (now: number) => {
      clockNow = now;
    },
    beginProbe: () => {
      clockNow = 1970;
      refs.networkProbeRef.current.poll({ enabled: true, ready: true });
      clockNow = 2000;
    },
    state,
    effects,
    diagnostics,
    fetches,
    joins,
    storage,
    snapshot: () =>
      JSON.stringify({
        state,
        effects,
        diagnostics,
        refs: { ...refs, room: undefined },
        players: [...refs.playersById.current],
        canvas: game.canvas,
        stored: [...storage],
      }),
  };
}

test("explicit human chat navigation selects the requested conversation after using AI", () => {
  for (const channel of ["dm:target-player", "event:campus-event", "dm:list-player"]) {
    const f = fixture();
    f.state.aiChatActive = true;
    f.state.channel = "global";
    f.state.panel = "people";
    f.openHumanChat(channel);
    assert.equal(f.state.aiChatActive, false);
    assert.equal(f.state.channel, channel);
    assert.equal(f.state.panel, "");
    assert.equal(f.state.chatMode, "composing");
    assert.deepEqual(f.state["game.setUiModal"], [true]);
    assert.equal(f.fetches.length, 0, "changing chat view must not contact AI or create a session");
  }
});

test("actual canvas return gesture is consumed once and clears typing before the next gesture", () => {
  const f = fixture();
  const handlers = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(ui) === "canvas") {
      for (const attribute of node.attributes.properties) {
        if (ts.isJsxAttribute(attribute) && attribute.initializer && ts.isJsxExpression(attribute.initializer) &&
            attribute.initializer.expression && /^on(?:Pointer|Click)/.test(attribute.name.getText(ui)))
          handlers.set(attribute.name.getText(ui), attribute.initializer.expression.getText(ui));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(app);
  const functions = compileScript("({" + [...handlers].map(([name, body]) => name + ": " + body).join(",") + "})")
    .runInContext(f.context) as Record<string, (event: unknown) => void>;
  f.openHumanChat("global");
  let prevented = 0, stopped = 0;
  const event = { pointerId: 4, preventDefault() { prevented++; }, stopPropagation() { stopped++; } };
  functions.onPointerDownCapture(event);
  assert.equal(f.state.chatMode, "idle");
  assert.equal(f.environment.chatReturnPointer.current, 4);
  functions.onPointerUpCapture(event);
  functions.onClickCapture(event);
  assert.equal(prevented, 3);
  assert.equal(stopped, 3);
  functions.onPointerDownCapture(event);
  functions.onPointerUpCapture(event);
  functions.onClickCapture(event);
  assert.equal(stopped, 3, "the next world gesture remains usable");
});

test("actual Game key handler blocks shortcuts on active chat buttons and accepts W after returning", () => {
  const f = fixture();
  const keyDown = gameClass.members.find(node => ts.isPropertyDeclaration(node) && node.name.getText(gameSource) === "keyDown");
  assert.ok(keyDown && ts.isPropertyDeclaration(keyDown) && keyDown.initializer);
  const events: string[] = [];
  Object.assign(f.environment, {
    textEntryTarget, worldKeyboardAllowed,
    CustomEvent: class { constructor(public type: string) {} },
    window: { dispatchEvent: (event: { type: string }) => events.push(event.type) },
  });
  const game = { ready: true, uiModal: true, keys: new Set<string>(), blur() { this.keys.clear(); } };
  const run = compileScript("(function(){return " + keyDown.initializer.getText(gameSource) + ";})").runInContext(f.context).call(game);
  const target = { closest: (selector: string) => selector === "[data-player-chat]" ? {} : null };
  for (const code of ["KeyM", "KeyJ", "KeyG", "KeyW", "Escape"]) {
    run({ code, target, repeat: false, preventDefault() {} });
  }
  assert.deepEqual(events, []);
  assert.equal(game.keys.size, 0);
  game.uiModal = false;
  run({ code: "KeyW", target: null, repeat: false, preventDefault() {} });
  assert.ok(game.keys.has("KeyW"));
});

function payloads(id = "self") {
  const player = { id, x: 1, y: 2, z: 3, emote: "" };
  return {
    doorSnapshot: {...doorIdentity,revision:0,tick:0,states:[{id:fixtureDoor.id,open:false,revision:0,changedAtTick:0}]},
    doorDelta: {...doorIdentity,revision:1,tick:1,door:{id:fixtureDoor.id,open:true,revision:1,changedAtTick:1}},
    doorResult: {...doorIdentity,status:"rejected",reason:"occupied",requestId:1,revision:1},
    welcome: { id, players: [player], events: [], activity: { hunt: [] }, playerChatVersion: 1 },
    presence: [player],
    race: { type: "error", reason: "fixture" },
    signal: { type: "error", reason: "fixture" },
    traffic: { tick: 23, vehicles: [] },
    motion: new MotionEncoder().encode({
      time: 1000,
      tick: 1,
      rows: [[id, 5, 2, 3, 0.1, 1, 0, 0, "outside", true]],
    }),
    authoritative: {
      ack: 1,
      tick: 1,
      inputEpoch: 1,
      inputTickBase: 0,
      receivedSeq: 1,
      time: 1000,
      state: { position: { x: 5, y: 2, z: 3 } },
    },
    events: [{ id: "private-event" }],
    social: { contacts: ["friend"], requests: [], blocked: [], attendance: [] },
    activity: { hunt: ["found-marker"] },
    "respawn-unavailable": {},
    notice: "multiplayer notice",
    reward: "multiplayer reward",
    car: { id: "campus-car" },
    chat: { id: "message", text: "multiplayer chat" },
    "chat-result": { requestId: "fixture", ok: true },
    emote: { id, emote: "wave" },
    networkProbe: { nonce: 1, serverTick: 120, serverTimeMs: 1000 },
  };
}

function dispatchMessages(room: FakeRoom) {
  const messages = payloads();
  messages.motion.s = 100;
  assert.deepEqual(
    [...room.messages.keys()].sort(),
    Object.keys(messages).sort(),
  );
  for (const [type, data] of Object.entries(messages)) room.message(type, data);
  // A sequence gap must not request recovery through an obsolete socket.
  room.message("motion", { v: 1, s: 102, t: 1100, n: 3, p: 1, r: [] });
}

test("every current room UI subscription still applies its message", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  ui.beginProbe();
  for (const [type, data] of Object.entries(payloads())) {
    ui.effects.length = 0;
    room.message(type, data);
    if (type === "signal") {
      assert.deepEqual(ui.effects, ["signal.receive"]);
      assert.equal(ui.state.signalEvent, data);
    }
    if (type === "race") {
      assert.deepEqual(ui.effects, ["race.receive"]);
      assert.equal(ui.state.raceEvent, data);
    }
    if (type === "traffic") {
      assert.deepEqual(ui.effects, ["game.receiveTraffic"]);
      assert.equal(ui.state["game.receiveTraffic"][0], data);
    }
    if (type === "networkProbe")
      assert.equal(
        ui.networkProbeRef.current.snapshot().predictionRoundTripMs,
        30,
      );
    else
      assert.ok(
        ui.effects.length > 0,
        `${type} must reach the current UI/Game`,
      );
  }
  assert.equal(ui.playersById.current.get("self").x, 5);
  assert.equal(ui.playersById.current.get("self").emote, "wave");
  assert.equal(ui.state.playerChatSupported, true);
  assert.deepEqual(ui.state.chatResult, { requestId: "fixture", ok: true });
  room.error();
  assert.equal(ui.state.notice, "socket error");
  room.message("motion", { v: 1, s: 3, t: 1100, n: 3, p: 1, r: [] });
  assert.deepEqual(room.sent, [["motionResync", undefined]]);
  assert.deepEqual(
    ui.diagnostics,
    [
      { kind: "network-connected", data: {} },
      {
        kind: "network-round-trip",
        data: {
          nonce: 1,
          roundTripMs: 30,
          rawRoundTripMs: 30,
          measuredAt: 2000,
          contaminated: false,
          blockedOverlapMs: 0,
          overlappingLongTasks: 0,
          longTaskCoverage: "unavailable",
          acceptedForPrediction: true,
          predictionRoundTripMs: 30,
          serverTick: 120,
          serverTimeMs: 1000,
          scope:
            "raw includes scheduling; only uncontaminated samples feed prediction",
        },
      },
      { kind: "network-error", data: { code: 4000, message: "socket error" } },
      { kind: "network-keyframe-request", data: {} },
    ],
    "diagnostics contain technical events without message or presence payloads",
  );
});

test("a game installed after welcome inherits the live connection and a guest stays offline", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  room.message("welcome", payloads().welcome);
  const laterGame = {
    network: true,
    canvas: { dataset: {} as Record<string, string> },
  };
  ui.syncNetworkStage(laterGame);
  assert.equal(laterGame.canvas.dataset.networkStage, "connected");
  const guest = {
    network: false,
    canvas: { dataset: {} as Record<string, string> },
  };
  ui.syncNetworkStage(guest);
  assert.equal(guest.canvas.dataset.networkStage, "offline");
  ui.connectedRef.current = false;
  ui.syncNetworkStage(laterGame);
  assert.equal(laterGame.canvas.dataset.networkStage, "connecting");
});

test("a full parking area releases only the current pending respawn", () => {
  const ui=fixture(), room=new FakeRoom();
  ui.bind(room);
  room.message("respawn-unavailable",{});
  assert.ok(ui.effects.includes("game.cancelRespawn"));
  assert.match(ui.state.notice,/volné místo/);
  ui.bind(new FakeRoom());
  const previous=ui.snapshot();
  room.message("respawn-unavailable",{});
  assert.equal(ui.snapshot(),previous);
});

test("leave invalidates before the handshake and all retained callbacks remain inert in menu/guest", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  room.message("welcome", payloads().welcome);
  room.duringLeave = () => {
    assert.equal(ui.room.current, null);
    assert.equal(ui.connectedRef.current, false);
    const before = ui.snapshot();
    dispatchMessages(room);
    room.error();
    room.close();
    assert.equal(
      ui.snapshot(),
      before,
      "even synchronous leave callbacks must be ignored",
    );
  };
  ui.leave();
  assert.equal(ui.state.mode, "menu");
  assert.equal(ui.state.messages.length, 0);
  assert.equal(ui.state.social.contacts.length, 0);
  assert.equal(room.messages.size, Object.keys(payloads()).length, "transport still retains all room listeners");
  for (const mode of ["menu", "guest"]) {
    ui.modeRef.current = mode;
    const before = ui.snapshot();
    dispatchMessages(room);
    room.error();
    room.close();
    assert.equal(
      ui.snapshot(),
      before,
      `late callbacks must not affect ${mode}`,
    );
    assert.equal(ui.room.current, null);
  }
  assert.equal(room.sent.length, 0);
});

test("replaced room cannot alter the current session, emit notices/rewards, or request motion recovery", () => {
  const ui = fixture(),
    oldRoom = new FakeRoom(),
    newRoom = new FakeRoom();
  ui.bind(oldRoom);
  dispatchMessages(oldRoom);
  ui.bind(newRoom);
  newRoom.message("welcome", payloads("new-self").welcome);
  const before = ui.snapshot(),
    oldSent = oldRoom.sent.length;
  dispatchMessages(oldRoom);
  oldRoom.error();
  oldRoom.close();
  assert.equal(ui.snapshot(), before);
  assert.equal(ui.room.current, newRoom);
  assert.equal(ui.connectedRef.current, true);
  assert.equal(oldRoom.sent.length, oldSent);
  // A new socket accepts sequence 1 even after the old one reached sequence 100.
  newRoom.message("motion", payloads("new-self").motion);
  assert.equal(ui.playersById.current.get("new-self").x, 5);
  newRoom.message("chat", { text: "new session" });
  assert.equal(ui.state.messages.at(-1).text, "new session");
  newRoom.error();
  assert.equal(ui.state.notice, "socket error");
});

test("only a current drop or leave suspends driving before room state is cleared", () => {
  const ui = fixture(), old = new FakeRoom(), current = new FakeRoom();
  const suspended: boolean[] = [];
  ui.game.suspendDrivePresentation = () => {
    assert.equal(ui.room.current, current);
    suspended.push(ui.connectedRef.current);
  };
  ui.bind(old);
  ui.bind(current);
  old.dropCallbacks.forEach(cb => cb(1006));
  old.close();
  assert.deepEqual(suspended, []);
  current.dropCallbacks.forEach(cb => cb(1006));
  assert.deepEqual(suspended, [true]);
  current.reconnectCallbacks.forEach(cb => cb());
  assert.deepEqual(suspended, [true]);
  current.message("authoritative", payloads().authoritative);
  current.close();
  current.close();
  assert.deepEqual(suspended, [true], "a dropped SDK room cannot restore its old owner");
});

test("current onLeave disconnects once and ignores subsequent retained messages and errors", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  dispatchMessages(room);
  room.close();
  assert.equal(ui.room.current, null);
  assert.equal(ui.connectedRef.current, false);
  assert.equal(ui.inputBuffer.current.snapshot().queued, 0);
  assert.equal(ui.playersRef.current.length, 0);
  assert.equal(ui.playersById.current.size, 0);
  assert.equal(ui.bootstrapAuthorityRef.current, null);
  assert.equal(ui.authorityBufferRef.current.snapshot().pending, false);
  assert.ok(ui.effects.includes("game.cancelRespawn"));
  const before = ui.snapshot();
  dispatchMessages(room);
  room.error();
  room.close();
  assert.equal(ui.snapshot(), before);
});

test("hidden 1006 wakes once and replaces the local room, doors, prediction and sender before new input", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = fixture(), old = new FakeRoom(), fresh = new FakeRoom();
  const document = Object.assign(new EventTarget(), { hidden: true }), window = new EventTarget();
  Object.assign(ui.environment, { document, window, FrameInputBuffer });
  const cleanup = wakeScript.runInContext(ui.context) as () => void;
  ui.inputBuffer.current = null as unknown as FrameInputBuffer;
  inputBufferScript.runInContext(ui.context);
  ui.installFrameHooks(ui.game);
  const input = (seq: number) => ({ seq, x: 1, z: 0, yaw: 0, jump: false, vehicle: false });
  const messages = payloads();
  ui.bind(old);
  assert.equal(old.reconnection.enabled, false);
  old.message("welcome", messages.welcome);
  old.message("doorSnapshot", messages.doorSnapshot);
  const oldDoors = ui.doorConnectionRef.current!.timeline;
  assert.ok(oldDoors);
  old.message("authoritative", { ...messages.authoritative, inputEpoch: 18 });
  old.message("car", messages.car);
  ui.game.onInput(input(91));
  assert.equal(ui.inputBuffer.current.snapshot().queued, 1);
  ui.effects.length = 0;
  let races = 0, signals = 0;
  ui.game.race.close = () => races++;
  ui.game.signal.close = () => signals++;
  old.dropCallbacks.forEach(fn => fn(1006));
  old.close(1006);
  old.close(4003);
  assert.equal(races, 1);
  assert.equal(signals, 1);
  assert.equal(ui.room.current, null);
  assert.equal(ui.carState.current, null);
  assert.equal(ui.doorConnectionRef.current, null);
  assert.equal(ui.inputBuffer.current.snapshot().queued, 0);
  assert.equal(ui.authorityBufferRef.current.inputEpoch, null);
  assert.equal(ui.state.connected, null);
  assert.equal(ui.game.canvas.dataset.networkStage, "connecting");
  assert.equal(ui.effects.includes("game.resetRoomPrediction"), false);
  t.mock.timers.tick(450_000);
  assert.equal(ui.fetches.length, 0);
  window.dispatchEvent(new Event("online"));
  assert.equal(ui.fetches.length, 0);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("online"));
  assert.equal(await ui.reconnect(), false);
  assert.equal(ui.fetches.length, 1);
  const request = ui.fetches[0];
  assert.equal(request.url, "/api/session");
  assert.equal(request.init.method, "POST");
  assert.deepEqual(JSON.parse(String(request.init.body)), {
    mode: "multiplayer", profile: {}, resumeToken: "prior-session-token",
  });
  request.respond();
  request.body.resolve({ id: "self", token: "prior-session-token", worldId: "world" });
  await setImmediate();
  assert.equal(ui.joins[0].signal, request.init.signal);
  assert.deepEqual({ ...ui.joins[0].options as object }, {
    token: "prior-session-token", protocol: PROTOCOL_VERSION, authorityFlow: 1,
  });
  ui.joins[0].result.resolve(fresh);
  await setImmediate();
  assert.equal(fresh.reconnection.enabled, false);
  assert.equal(ui.room.current, fresh);
  assert.deepEqual(ui.effects.filter(name => /game\.resetRoom/.test(name)), ["game.resetRoomPrediction", "game.resetRoomCars"]);
  const before = ui.snapshot();
  dispatchMessages(old);
  old.close(1006);
  assert.equal(ui.snapshot(), before);
  fresh.message("doorSnapshot", messages.doorSnapshot);
  const enabled = [true, true];
  ui.game.huntMeshes = enabled.map((_, i) => ({ setEnabled(value: boolean) { enabled[i] = value; } }));
  Object.assign(ui.game, compileScript(`({${executableGameMethod("setFound")}})`).runInContext(ui.context));
  fresh.message("welcome", { ...messages.welcome, activity: { hunt: ["1"] } });
  assert.deepEqual(ui.state.activity.hunt, ["1"]);
  assert.deepEqual(enabled, [true, false], "a marker found during the outage disappears without another activity broadcast");
  assert.notEqual(ui.doorConnectionRef.current!.timeline, oldDoors);
  assert.equal(ui.connectedRef.current, false);
  assert.equal(ui.state.connected, null);
  ui.game.onInput(input(92));
  fresh.message("authoritative", { ...messages.authoritative, tick: -1 });
  assert.equal(ui.inputBuffer.current.snapshot().queued, 0);
  assert.equal(ui.connectedRef.current, false);
  fresh.message("authoritative", { ...messages.authoritative, inputEpoch: 2, ack: 0, tick: 0, receivedSeq: 0 });
  await setImmediate();
  assert.equal(ui.connectedRef.current, true);
  assert.equal(ui.state.connected, true);
  assert.equal(ui.game.canvas.dataset.networkStage, "connected");
  assert.equal(ui.state["game.reconcile"][0].inputEpoch, 2);
  ui.game.onInput(input(1));
  assert.equal(ui.inputBuffer.current.flush(), 1);
  assert.deepEqual(fresh.sent.filter(([name]) => name === "inputs"), [["inputs", [input(1)]]]);
  assert.equal(old.sent.length, 0);
  fresh.close(1006);
  cleanup();
  window.dispatchEvent(new Event("online"));
  t.mock.timers.tick(60_000);
  assert.equal(ui.fetches.length, 1, "unmount cancels the scheduled next recovery");
});

for (const end of ["timeout", "wrong-id", "invalid-hunt", "leave", "pagehide"] as const) {
  test(`recovery after welcome removes stale avatars and protects the replacement on ${end}`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ui = fixture(), old = new FakeRoom(), pending = new FakeRoom(), next = new FakeRoom();
    const window = new EventTarget();
    Object.assign(ui.environment, { document: Object.assign(new EventTarget(), { hidden: false }), window });
    const cleanup = wakeScript.runInContext(ui.context) as () => void;
    const removed: string[] = [];
    Object.assign(ui.game, compileScript(`({${executableGameMethod("updatePlayers")}})`).runInContext(ui.context), {
      avatars: new Map(), avatarPool: { pruneUnused() {} },
      snapshots: { remove() {} }, contactShadows: { remove() {} },
      labels: { remove: (id: string) => removed.push(id) },
      makeAvatar: () => ({ root: { position: { set() {} }, dispose() {} } }),
    });
    const welcome = payloads().welcome;
    ui.bind(old);
    old.message("welcome", welcome);
    old.close(1006);
    t.mock.timers.tick(500);
    await advanceToJoin(ui, 0, "self");
    ui.joins[0].result.resolve(pending);
    await setImmediate();
    pending.message("welcome", { ...welcome, players: [...welcome.players, { id: "peer" }] });
    assert.deepEqual([...ui.game.avatars.keys()], ["self", "peer"]);
    if (end === "timeout") t.mock.timers.tick(12_000);
    if (end === "wrong-id") pending.message("welcome", payloads("other").welcome);
    if (end === "invalid-hunt") pending.message("welcome", { ...welcome, activity: {} });
    if (end === "leave") ui.leave();
    if (end === "pagehide") window.dispatchEvent(new Event("pagehide"));
    await setImmediate();
    assert.equal(ui.room.current, null);
    assert.deepEqual([...ui.game.avatars.keys()], ["self"]);
    assert.deepEqual(removed, ["player:peer"]);
    ui.modeRef.current = "multi";
    ui.bind(next);
    next.message("welcome", { ...welcome, players: [...welcome.players, { id: "next" }], activity: { hunt: ["2"] } });
    pending.message("welcome", welcome);
    pending.close(1006);
    t.mock.timers.tick(60_000);
    assert.equal(ui.room.current, next);
    assert.deepEqual([...ui.game.avatars.keys()], ["self", "next"]);
    assert.deepEqual(ui.state.activity.hunt, ["2"]);
    assert.equal(ui.fetches.length, 1);
    cleanup();
  });
}

test("pagehide cancels an outstanding recovery and future wake events cannot revive it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = fixture(), old = new FakeRoom();
  const document = Object.assign(new EventTarget(), { hidden: false }), window = new EventTarget();
  Object.assign(ui.environment, { document, window });
  const cleanup = wakeScript.runInContext(ui.context) as () => void;
  ui.bind(old);
  old.close(1006);
  t.mock.timers.tick(500);
  const request = ui.fetches[0];
  window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: false }));
  assert.equal(request.init.signal?.aborted, true);
  request.respond();
  await setImmediate();
  window.dispatchEvent(new Event("online"));
  t.mock.timers.tick(60_000);
  assert.equal(request.jsonCalls, 0);
  assert.equal(ui.fetches.length, 1);
  assert.equal(ui.joins.length, 0);
  cleanup();
});

for (const stage of ["session", "body", "join", "authority"] as const) {
  test(`an unresponsive recovery at ${stage} cannot trap the player or replace a manual return`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ui = fixture(), old = new FakeRoom(), late = new FakeRoom(), manual = new FakeRoom();
    ui.bind(old);
    old.message("welcome", payloads().welcome);
    old.close(1006);
    t.mock.timers.tick(500);
    const request = ui.fetches[0];
    if (stage === "body") request.respond();
    if (stage === "join" || stage === "authority") {
      await advanceToJoin(ui, 0, "self");
      if (stage === "authority") ui.joins[0].result.resolve(late);
    }
    await setImmediate();
    assert.equal(ui.state.connected, null);
    t.mock.timers.tick(12_000);
    await setImmediate();
    assert.equal(request.init.signal?.aborted, true);
    assert.equal(ui.room.current, null);
    assert.equal(ui.state.connected, false);
    assert.equal(ui.state.notice, "Spojení přerušeno. Použij Obnovit spojení.");
    const retry = ui.reconnect();
    assert.equal(await ui.reconnect(), false);
    ui.fetches[1].respond();
    ui.fetches[1].body.resolve({ id: "self", token: "same", worldId: "world" });
    await setImmediate();
    ui.joins.at(-1)!.result.resolve(manual);
    await setImmediate();
    manual.message("doorSnapshot", payloads().doorSnapshot);
    manual.message("welcome", payloads().welcome);
    manual.message("authoritative", payloads().authoritative);
    assert.equal(await retry, true);
    const before = ui.snapshot();
    if (stage === "session") request.respond();
    if (stage === "body") request.body.resolve({ id: "self", token: "old", worldId: "world" });
    if (stage === "join") ui.joins[0].result.resolve(late);
    if (stage === "authority") dispatchMessages(late);
    await setImmediate();
    assert.equal(ui.snapshot(), before);
    assert.equal(ui.room.current, manual);
    if (stage === "join") assert.deepEqual(late.leaveRequests, [false]);
    ui.leave();
  });
}

test("4003 retries an occupied Google identity with a new ticket, never a local token or parallel join", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = fixture(), old = new FakeRoom(), fresh = new FakeRoom();
  ui.accountRef.current = { mode: "google", account: { id: "self" } };
  ui.bind(old);
  old.message("welcome", payloads().welcome);
  old.close(4003);
  for (const [index, delay] of [500, 1000].entries()) {
    t.mock.timers.tick(delay);
    const request = ui.fetches[index];
    assert.deepEqual({ ...request.init.headers }, { "X-Strahov-Account": "self" });
    assert.equal(request.init.body, undefined);
    request.respond();
    request.body.resolve({ id: "self", ticket: "ticket-" + index, worldId: "world" });
    await setImmediate();
    assert.equal(await ui.reconnect(), false);
    assert.equal(ui.joins.length, index + 1);
    assert.deepEqual({ ...ui.joins[index].options as object }, {
      ticket: "ticket-" + index, protocol: PROTOCOL_VERSION, authorityFlow: 1,
    });
    if (index === 0) ui.joins[index].result.reject(Object.assign(new Error("account-already-playing"), { code: 525 }));
    else ui.joins[index].result.resolve(fresh);
    await setImmediate();
  }
  fresh.message("welcome", payloads().welcome);
  fresh.message("authoritative", payloads().authoritative);
  assert.equal(ui.connectedRef.current, false, "missing doors must not unlock an unverified authority");
  assert.equal(fresh.sent[0][0], "doorResync");
  fresh.message("doorSnapshot", payloads().doorSnapshot);
  fresh.message("authoritative", { ...payloads().authoritative, tick: 2, ack: 2, receivedSeq: 2 });
  await setImmediate();
  t.mock.timers.tick(60_000);
  assert.equal(ui.fetches.length, 2);
  assert.equal(ui.room.current, fresh);
  assert.equal(ui.state.connected, true);
  assert.equal(ui.state.notice, undefined);
});

test("consented leave, denied account, guest and policy close never schedule even on visibility change", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const scenario of [4000, 1008, 4401, "closed", "guest", "denied", "signed-out", "logout", "different-account"]) {
    const ui = fixture(), room = new FakeRoom();
    ui.bind(room);
    room.message("welcome", payloads().welcome);
    if (scenario === "closed") ui.accountRef.current.mode = "closed";
    if (scenario === "logout") ui.loggingOut.current = true;
    if (scenario === "signed-out") ui.accountRef.current.mode = "google";
    if (scenario === "different-account") ui.accountRef.current = { mode: "google", account: { id: "other" } };
    if (scenario === "guest") ui.modeRef.current = "guest";
    if (scenario === "denied") room.errorListeners.forEach(fn => fn(525, "login-required"));
    room.close(typeof scenario === "number" ? scenario : 1006);
    ui.recovery.refresh();
    t.mock.timers.tick(60_000);
    assert.equal(ui.fetches.length, 0, String(scenario));
    if (scenario === 4401) {
      assert.equal(ui.state.mode, "menu");
      assert.equal(ui.state.error, "expired");
    }
  }
});

test("Google expiry or switch cannot rejoin, and a pending join after leaving gets closed unbound", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const status of [401, 409, 200]) {
    const ui = fixture(), old = new FakeRoom();
    ui.bind(old);
    old.message("welcome", payloads().welcome);
    ui.accountRef.current = { mode: "google", account: { id: "self" } };
    old.close(1006);
    t.mock.timers.tick(500);
    const request = ui.fetches[0];
    request.respond(status === 200, status);
    request.body.resolve(status === 200 ? { id: "self", ticket: "valid", worldId: "world" }
      : { error: status === 401 ? "login-required" : "account-changed" });
    await setImmediate();
    if (status === 200) {
      ui.leave();
      const late = new FakeRoom();
      ui.joins[0].result.resolve(late);
      await setImmediate();
      assert.equal(late.reconnection.enabled, false);
      assert.deepEqual(late.leaveRequests, [false]);
      assert.equal(late.messages.size, 0);
    } else {
      assert.equal(ui.joins.length, 0);
      assert.equal(ui.state.error, "expired");
    }
    assert.equal(request.init.signal?.aborted, true);
    ui.recovery.refresh();
    t.mock.timers.tick(60_000);
    assert.equal(ui.fetches.length, 1);
    assert.equal(ui.room.current, null);
    assert.equal(ui.state.mode, "menu");
  }
});

test("a replacement local identity needs explicit user action before consuming a new seat", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = fixture(), old = new FakeRoom();
  ui.bind(old);
  old.message("welcome", payloads().welcome);
  old.close(1006);
  t.mock.timers.tick(500);
  const request = ui.fetches[0];
  request.respond();
  request.body.resolve({ id: "replacement", token: "new", worldId: "world" });
  await setImmediate();
  t.mock.timers.tick(60_000);
  assert.equal(ui.fetches.length, 1);
  assert.equal(ui.joins.length, 0);
  assert.equal(ui.idRef.current, "self");
  assert.equal(ui.storage.get("strahov.session"), "prior-session-token");
  assert.equal(ui.state.connected, false);
  assert.equal(ui.recovery.signal, undefined);
});

test("repeated pre-authority drops retain the same retry limit, then restore manual control", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ui = fixture(), old = new FakeRoom();
  ui.bind(old);
  old.message("welcome", payloads().welcome);
  old.close(1006);
  for (const [index, delay] of [500, 1000, 2000, 4000, 6000, 10000].entries()) {
    t.mock.timers.tick(delay);
    await advanceToJoin(ui, index, "self");
    const pending = new FakeRoom();
    ui.joins[index].result.resolve(pending);
    await setImmediate();
    assert.equal(ui.state.connected, null);
    pending.close(1006);
    await setImmediate();
    assert.equal(ui.connectedRef.current, false);
  }
  t.mock.timers.tick(60_000);
  assert.equal(ui.fetches.length, 6);
  assert.equal(ui.diagnostics.filter(event => event.kind === "network-connected").length, 1);
  assert.equal(ui.state.connected, false);
  assert.equal(ui.recovery.signal, undefined);
});

async function advanceToJoin(
  ui: ReturnType<typeof fixture>,
  request = 0,
  id = "joined-self",
) {
  ui.fetches[request].respond();
  ui.fetches[request].body.resolve({
    id,
    token: `token-${id}`,
    worldId: "shared-world",
  });
  await setImmediate();
  assert.equal(ui.joins.length, request + 1);
}

test("a current multiplayer entry commits identity and token only after its join succeeds", async () => {
  const ui = fixture(),
    room = new FakeRoom();
  const entering = ui.enter("multi");
  await advanceToJoin(ui);
  assert.equal(ui.idRef.current, "guest");
  assert.equal(ui.storage.get("strahov.session"), "prior-session-token");
  assert.equal(ui.effects.includes("game.setLocalId"), false);
  ui.joins[0].result.resolve(room);
  await entering;
  assert.equal(ui.room.current, room);
  assert.equal(ui.idRef.current, "joined-self");
  assert.equal(ui.storage.get("strahov.session"), "token-joined-self");
  assert.equal(ui.state.mode, "multi");
  assert.equal(ui.state.busy, false);
  assert.equal(room.messages.size, Object.keys(payloads()).length);
});

test("leave then guest cancels a pending session fetch without reading its body or joining", async () => {
  const ui = fixture();
  const pending = ui.reconnect();
  ui.leave();
  await ui.enter("guest");
  const before = ui.snapshot();
  ui.fetches[0].respond();
  await pending;
  assert.equal(ui.snapshot(), before);
  assert.equal(ui.fetches[0].jsonCalls, 0);
  assert.equal(ui.joins.length, 0);
  assert.equal(ui.room.current, null);
  assert.equal(ui.state.mode, "guest");
});

test("direct guest entry cancels an in-flight session body before identity or join mutation", async () => {
  const ui = fixture();
  const pending = ui.enter("multi");
  ui.fetches[0].respond();
  await setImmediate();
  assert.equal(ui.fetches[0].jsonCalls, 1);
  await ui.enter("guest");
  const before = ui.snapshot();
  ui.fetches[0].body.resolve({
    id: "late",
    token: "late-token",
    worldId: "shared-world",
  });
  await pending;
  assert.equal(ui.snapshot(), before);
  assert.equal(ui.joins.length, 0);
  assert.equal(ui.state.mode, "guest");
});

test("a join resolving after leave and guest entry closes its room without rebinding or effects", async () => {
  const ui = fixture(),
    lateRoom = new FakeRoom();
  const pending = ui.enter("multi");
  await advanceToJoin(ui);
  ui.leave();
  await ui.enter("guest");
  const before = ui.snapshot();
  ui.joins[0].result.resolve(lateRoom);
  await pending;
  assert.equal(ui.snapshot(), before);
  assert.deepEqual(lateRoom.leaveRequests, [false]);
  assert.equal(lateRoom.messages.size, 0);
  assert.equal(ui.room.current, null);
  assert.equal(ui.state.mode, "guest");
});

test("the newest overlapping connection wins and a late older join cannot replace it", async () => {
  const ui = fixture(),
    oldRoom = new FakeRoom(),
    newRoom = new FakeRoom();
  const first = ui.connect();
  await advanceToJoin(ui, 0, "old-self");
  const second = ui.connect();
  await advanceToJoin(ui, 1, "new-self");
  ui.joins[1].result.resolve(newRoom);
  assert.equal(await second, true);
  const before = ui.snapshot();
  ui.joins[0].result.resolve(oldRoom);
  assert.equal(await first, false);
  assert.equal(ui.snapshot(), before);
  assert.equal(ui.room.current, newRoom);
  assert.equal(ui.idRef.current, "new-self");
  assert.equal(ui.storage.get("strahov.session"), "token-new-self");
  assert.deepEqual(oldRoom.leaveRequests, [false]);
  assert.equal(oldRoom.messages.size, 0);
  newRoom.message("notice", "current session still works");
  assert.equal(ui.state.notice, "current session still works");
});

test("an accepted replacement invalidates old callbacks before closing the previous live room", async () => {
  const ui = fixture(),
    oldRoom = new FakeRoom(),
    newRoom = new FakeRoom();
  ui.bind(oldRoom);
  dispatchMessages(oldRoom);
  oldRoom.duringLeave = () => {
    assert.equal(ui.room.current, newRoom);
    const before = ui.snapshot();
    dispatchMessages(oldRoom);
    oldRoom.error();
    oldRoom.close();
    assert.equal(ui.snapshot(), before);
  };
  assert.equal(await ui.reconnect(), false, "a stale manual click must not compete with the live room");
  assert.equal(ui.fetches.length, 0);
  const pending = ui.connect();
  await advanceToJoin(ui, 0, "replacement");
  ui.joins[0].result.resolve(newRoom);
  await pending;
  assert.equal(ui.room.current, newRoom);
  assert.equal(ui.connectedRef.current, true);
  assert.deepEqual(oldRoom.leaveRequests, [false]);
  assert.deepEqual(newRoom.leaveRequests, []);
});

test("enter cannot restore multiplayer when leave/guest runs between connect and enter continuations", async () => {
  const ui = fixture(),
    room = new FakeRoom();
  let afterGuest = "",
    scheduled = false;
  const subscribe = room.onMessage.bind(room);
  room.onMessage = (type, callback) => {
    subscribe(type, callback);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      ui.leave();
      void ui.enter("guest");
      afterGuest = ui.snapshot();
    });
  };
  const entering = ui.enter("multi");
  await advanceToJoin(ui);
  ui.joins[0].result.resolve(room);
  await entering;
  assert.notEqual(afterGuest, "");
  assert.equal(ui.snapshot(), afterGuest);
  assert.equal(ui.state.mode, "guest");
  assert.equal(ui.room.current, null);
});

test("a rejected close remains harmless after explicit leave or a cancelled join", async () => {
  const ui = fixture(),
    current = new FakeRoom(),
    stale = new FakeRoom();
  current.leaveError = new Error("already closed");
  stale.leaveError = new Error("already closed stale join");
  ui.bind(current);
  ui.leave();
  const pending = ui.connect();
  await advanceToJoin(ui);
  ui.leave();
  const before = ui.snapshot();
  ui.joins[0].result.resolve(stale);
  assert.equal(await pending, false);
  await setImmediate();
  assert.equal(ui.snapshot(), before);
  assert.equal(ui.room.current, null);
});

test("cancelled fetch/json/join rejections cannot display an entry error or reconnect notice", async () => {
  for (const action of ["enter", "reconnect"] as const) {
    for (const stage of ["fetch", "json", "join"] as const) {
      const ui = fixture();
      const pending = action === "enter" ? ui.enter("multi") : ui.reconnect();
      if (stage === "json") {
        ui.fetches[0].respond();
        await setImmediate();
      } else if (stage === "join") await advanceToJoin(ui);
      ui.leave();
      await ui.enter("guest");
      const before = ui.snapshot();
      const rejected =
        stage === "fetch"
          ? ui.fetches[0].response
          : stage === "json"
            ? ui.fetches[0].body
            : ui.joins[0].result;
      rejected.reject(new Error(`cancelled ${stage}`));
      await pending;
      assert.equal(ui.snapshot(), before, `${action}/${stage} must be inert`);
    }
  }
});

test("current connection failures still reach entry and reconnect feedback", async () => {
  const entry = fixture();
  const entering = entry.enter("multi");
  entry.fetches[0].response.reject(new Error("current entry failure"));
  await entering;
  assert.ok(entry.state.error.includes("Multiplayer se nepřipojil"));
  assert.equal(entry.state.busy, false);
  const reconnect = fixture();
  const connecting = reconnect.reconnect();
  reconnect.fetches[0].response.reject(new Error("current reconnect failure"));
  await connecting;
  assert.equal(reconnect.state.notice, "Spojení přerušeno. Použij Obnovit spojení.");
});

test("SDK callback timing stays independent of receipt age across barriers and coalescing", () => {
  const ui = fixture(), room = new FakeRoom();
  const ws = { workerRelay: true, receiptMs: 1100, serviceInput() {} };
  Object.assign(room.connection, { transport: { ws } });
  ui.bind(room);
  for (let tick = 1; tick <= 3; tick++) {
    ui.setClock(2000 + tick);
    ws.receiptMs = 1100 + tick;
    room.message("authoritative", { ...payloads().authoritative, tick, ack: tick });
    if (tick === 2) continue;
    ui.drainAuthorities();
    const [, ageAt, delivery] = ui.state["game.reconcile"];
    assert.equal(ageAt, 1100 + tick);
    const timing = authorityDeliveryTiming(delivery, 2000 + tick);
    assert.equal(timing.callbackReceivedAtMs, 2000 + tick);
    assert.equal(timing.callbackToReconcileMs, 0);
    if (tick === 3) assert.equal(timing.previousAcceptedCallbackGapMs, 1);
  }
});

test("a dropped transport cannot enqueue or replay inputs and needs fresh authority after rejoin", () => {
  const ui = fixture(), room = new FakeRoom();
  ui.bind(room);
  ui.environment.FrameInputBuffer = FrameInputBuffer;
  ui.inputBuffer.current = null as unknown as FrameInputBuffer;
  inputBufferScript.runInContext(ui.context);
  const enqueue = (seq: number) => ui.inputBuffer.current.enqueue({ seq, x:1, z:0, yaw:0, jump:false, vehicle:false });
  assert.ok(enqueue(1));
  ui.networkProbeRef.current.poll({ enabled: true, ready: true });
  assert.notEqual(ui.networkProbeRef.current.snapshot().pendingNonce, null);
  room.connection.isOpen = false;
  assert.equal(enqueue(2), false);
  assert.equal(ui.inputBuffer.current.flush(), 0);
  room.dropCallbacks.forEach(cb => cb(1006));
  assert.equal(ui.inputBuffer.current.snapshot().queued, 0);
  room.connection.isOpen = true;
  room.reconnectCallbacks.forEach(cb => cb());
  assert.equal(enqueue(3), false);
  room.message("authoritative", payloads().authoritative);
  assert.equal(enqueue(4), false, "a late packet on the old room cannot reopen its sender");
  room.close();
  assert.equal(ui.networkProbeRef.current.snapshot().pendingNonce, null);
  const replacement = new FakeRoom();
  ui.bind(replacement);
  replacement.message("authoritative", payloads().authoritative);
  assert.ok(enqueue(4));
  assert.equal(ui.inputBuffer.current.flush(), 1);
  assert.equal(room.sent.length, 0);
  assert.deepEqual(replacement.sent.filter(([name]) => name === "inputs").map(([,data]) => (data as {seq:number}[])[0].seq), [4]);
  room.dropCallbacks.forEach(cb => cb(1006));
  assert.ok(ui.connectedRef.current);
});

test("authority callback rejects stale epoch before acknowledging queued inputs and retains arrival time", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  const data = {
    ...payloads().authoritative,
    inputEpoch: 2,
    inputTickBase: 40,
    tick: 50,
    ack: 10,
  };
  room.message("authoritative", data);
  assert.equal(ui.state["game.reconcile"][1], 2000);
  assert.equal(ui.state["game.reconcile"][2].path, "barrier");
  assert.equal(ui.state["game.reconcile"][2].receivedAt, 2000);
  assert.equal(ui.inputBuffer.current.snapshot().lastAck, 10);
  const before = JSON.stringify(ui.state["game.reconcile"]);
  room.message("authoritative", { ...data, inputEpoch: 1, tick: 60, ack: 20 });
  room.message("authoritative", { ...data, inputTickBase: 41 });
  room.message("authoritative", data);
  assert.equal(
    JSON.stringify(ui.state["game.reconcile"]),
    before,
    "old epoch, invalid frontier and duplicate authority are inert before transport acknowledgement",
  );
  assert.equal(ui.inputBuffer.current.snapshot().lastAck, 10);
  assert.equal(ui.authorityBufferRef.current.snapshot().rejected, 3);
});

test("owner progress is emitted once on game consumption, independently of acknowledgement of predicted inputs", () => {
  const ui = fixture(), room = new FakeRoom();
  ui.bind(room);
  const first = { ...payloads().authoritative, tick: 100, inputTickBase: 100, ack: 0 };
  room.message("authoritative", first);
  const previousInputAck = ui.inputBuffer.current.snapshot().lastAck;
  ui.game.reconcile = () => false; // e.g. history for replay is unavailable
  for (let ack = 1; ack <= 70; ack++) {
    room.message("authoritative", { ...first, ack, tick: 100 + ack, ownerProgressTick: 100 + ack });
  }
  assert.equal(room.sent.length, 0);
  ui.drainAuthorities();
  ui.drainAuthorities();
  assert.deepEqual(JSON.parse(JSON.stringify(room.sent)), [["authorityProgress", { inputEpoch: first.inputEpoch, tick: 170 }]]);
  assert.equal(ui.inputBuffer.current.snapshot().lastAck, previousInputAck);
});

test("ordinary authority backlog is applied once per frame using original arrival time, while barriers stay immediate", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  const first = {
    ...payloads().authoritative,
    tick: 100,
    inputTickBase: 100,
    ack: 0,
  };
  room.message("authoritative", first);
  for (let ack = 1; ack <= 80; ack++) {
    ui.setClock(2000 + ack * 50);
    room.message("authoritative", { ...first, tick: 100 + ack, ack });
  }
  assert.equal(
    ui.effects.filter((effect) => effect === "game.reconcile").length,
    1,
  );
  ui.setClock(6500);
  ui.drainAuthorities();
  assert.equal(
    ui.effects.filter((effect) => effect === "game.reconcile").length,
    2,
  );
  assert.equal(ui.state["game.reconcile"][0].ack, 80);
  assert.equal(ui.state["game.reconcile"][2].path, "latest");
  assert.equal(ui.state["game.reconcile"][2].supersededOrdinary, 79);
  assert.equal(
    ui.state["game.reconcile"][1],
    6000,
    "frame execution cannot refresh a packet's arrival timestamp",
  );
  assert.equal(ui.inputBuffer.current.snapshot().lastAck, 80);
  assert.equal(ui.authorityBufferRef.current.snapshot().superseded, 79);
  room.message("authoritative", { ...first, tick: 181, ack: 81 });
  room.message("authoritative", {
    ...first,
    inputEpoch: 2,
    inputTickBase: 181,
    tick: 181,
    ack: 0,
    resync: true,
    respawn: true,
  });
  assert.equal(ui.state["game.reconcile"][0].respawn, true);
  const applied = ui.effects.filter(
    (effect) => effect === "game.reconcile",
  ).length;
  ui.drainAuthorities();
  assert.equal(
    ui.effects.filter((effect) => effect === "game.reconcile").length,
    applied,
    "superseded ordinary state cannot follow a forced barrier",
  );
});

test("door bootstrap defers unsent recovery until the first valid authority, before Game readiness", () => {
  const ui = fixture(), room = new FakeRoom();
  ui.bind(room);
  ui.game.ready = false;
  room.message("doorSnapshot", null);
  room.message("doorSnapshot", {});
  assert.equal(room.sent.length, 0);
  room.message("authoritative", { ...payloads().authoritative, inputEpoch: NaN });
  assert.equal(room.sent.length, 0, "invalid authority cannot release the deferred request");
  const first = { ...payloads().authoritative, inputEpoch: 7 };
  room.message("authoritative", first);
  assert.deepEqual(JSON.parse(JSON.stringify(room.sent)), [["doorResync", { inputEpoch: 7 }]]);
  room.message("authoritative", first);
  room.message("authoritative", { ...first, tick: 2, ack: 2 });
  assert.equal(room.sent.length, 1, "one bootstrap request, no repeat on later authority");
  assert.equal(ui.effects.includes("game.reconcile"), false);
});

for (const reason of ["disposed", "terminal-identity"] as const)
  test(`deferred door recovery remains inert after ${reason} before first authority`, () => {
    const ui = fixture(), room = new FakeRoom();
    ui.bind(room);
    ui.game.ready = false;
    const doors = ui.doorConnectionRef.current!;
    if (reason === "disposed") {
      room.message("doorSnapshot", null);
      doors.dispose();
    } else {
      room.message("doorSnapshot", { ...payloads().doorSnapshot, definitionHash: "b".repeat(64) });
      assert.equal(doors.failed, true);
    }
    room.message("authoritative", payloads().authoritative);
    room.message("doorSnapshot", payloads().doorSnapshot);
    assert.equal(room.sent.length, 0);
    assert.equal(doors.requestResync(), false);
    assert.equal(doors.timeline, null);
  });

test("a replaced room cannot release its deferred request or lend its epoch to the new room", () => {
  const ui = fixture(), oldRoom = new FakeRoom(), nextRoom = new FakeRoom();
  ui.bind(oldRoom);
  ui.game.ready = false;
  oldRoom.message("doorSnapshot", null);
  const oldDoors = ui.doorConnectionRef.current!;
  ui.bind(nextRoom);
  nextRoom.message("doorSnapshot", null);
  oldRoom.message("authoritative", { ...payloads().authoritative, inputEpoch: 7 });
  assert.equal(oldDoors.requestResync(), false);
  assert.equal(ui.authorityBufferRef.current.inputEpoch, null);
  assert.equal(oldRoom.sent.length, 0);
  assert.equal(nextRoom.sent.length, 0);
  nextRoom.message("authoritative", { ...payloads().authoritative, inputEpoch: 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(nextRoom.sent)), [["doorResync", { inputEpoch: 2 }]]);
  ui.leave();
  assert.equal(ui.authorityBufferRef.current.inputEpoch, null);
});

test("actual Game door-history rejection recovers with the newly accepted room epoch before its planner accepts it", () => {
  const ui = fixture(), room = new FakeRoom();
  ui.bind(room);
  ui.installFrameHooks(ui.game);
  Object.assign(ui.game, doorRecoveryMethodsScript.runInContext(ui.context), {
    lastAuthorityTick: -1, lastDoorResync: -Infinity, networkTimeline: new NetworkTimeline(),
  });
  room.message("authoritative", { ...payloads().authoritative, inputEpoch: 9, resync: true });
  assert.equal(ui.authorityBufferRef.current.inputEpoch, 9);
  assert.equal(ui.game.networkTimeline.snapshot().inputEpoch, null, "actual Game rejects missing door history before accepting the planner epoch");
  assert.deepEqual(JSON.parse(JSON.stringify(room.sent)), [["doorResync", { inputEpoch: 9 }]]);
  const request = { inputEpoch: 9 };
  assert.equal(ui.game.onAction("resync", request), true);
  assert.equal(room.sent.at(-1)![1], request, "actual UI onAction forwards the Game recovery token unchanged");
});

test("actual UI overflow producer sends the accepted epoch and never sends an unversioned request", () => {
  const ui = fixture(), room = new FakeRoom();
  ui.bind(room);
  ui.environment.FrameInputBuffer = FrameInputBuffer;
  ui.inputBuffer.current = null as unknown as FrameInputBuffer;
  inputBufferScript.runInContext(ui.context);
  const overflow = (start: number, count: number) => {
    for (let seq = start; seq < start + count; seq++)
      ui.inputBuffer.current.enqueue({ seq, x: 1, z: 0, yaw: 0, jump: false, vehicle: false });
  };
  // Exhaust the real 60-packet/s budget before exceeding the 64-input queue.
  overflow(1, 560);
  assert.ok(ui.inputBuffer.current.snapshot().overflows > 0);
  assert.equal(room.sent.filter(([type]) => type === "resync").length, 0);
  room.message("authoritative", { ...payloads().authoritative, inputEpoch: 7 });
  overflow(1000, 80);
  const recoveries = room.sent.filter(([type]) => type === "resync");
  assert.deepEqual(JSON.parse(JSON.stringify(recoveries)), [["resync", { inputEpoch: 7 }]]);
});

test("bootstrap authority is retained until physics is ready and multiplayer state never drains into a guest", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  ui.game.ready = false;
  const first = { ...payloads().authoritative, resync: true };
  room.message("authoritative", first);
  room.message("authoritative", { ...first, resync: false, tick: 2, ack: 2 });
  ui.drainAuthorities();
  assert.equal(ui.effects.filter((e) => e === "game.reconcile").length, 0);
  assert.ok(ui.bootstrapAuthorityRef.current);
  assert.equal(ui.bootstrapAuthorityRef.current.path, "bootstrap-barrier");
  ui.game.ready = true;
  ui.drainAuthorities();
  assert.equal(ui.effects.filter((e) => e === "game.reconcile").length, 2);
  room.message("authoritative", { ...first, resync: false, tick: 3, ack: 3 });
  ui.leave();
  ui.modeRef.current = "guest";
  ui.game.network = false;
  const before = JSON.stringify(ui.state["game.reconcile"]);
  ui.drainAuthorities();
  assert.equal(JSON.stringify(ui.state["game.reconcile"]), before);
  assert.equal(ui.bootstrapAuthorityRef.current, null);
  assert.equal(ui.authorityBufferRef.current.snapshot().pending, false);
});

test("the actual probe callback logs main-thread contamination without feeding it into prediction", () => {
  const ui = fixture(),
    room = new FakeRoom();
  ui.bind(room);
  const playback = new ProductionPlayback("fixture", () => true);
  ui.game.productionPlayback = playback;
  const frameStart = 1900;
  playback.frame(frameStart, true);
  let now = 1970;
  const tasks: { startTime: number; duration: number }[] = [];
  ui.networkProbeRef.current = new NetworkProbe({
    now: () => now,
    send: () => {},
    longTasks: () => ({ takeRecords: () => tasks.splice(0), disconnect() {} }),
  });
  ui.networkProbeRef.current.poll({ enabled: true, ready: true });
  now = 2000;
  room.message("networkProbe", payloads().networkProbe);
  assert.equal(ui.state.rttMs, 30);
  assert.equal(ui.state.rttMeasuredAt, 2000);
  now = 4000;
  ui.networkProbeRef.current.poll({ enabled: true, ready: true });
  tasks.push({ startTime: 4010, duration: 990 });
  now = 5000;
  room.message("networkProbe", { ...payloads().networkProbe, nonce: 2 });
  assert.equal(ui.state.rttMs, 30);
  assert.equal(ui.state.rttMeasuredAt, 2000, "contamination cannot refresh planner confidence");
  const event = ui.diagnostics
    .filter((e) => e.kind === "network-round-trip")
    .at(-1)!.data as any;
  assert.equal(event.roundTripMs, 1000);
  assert.equal(event.blockedOverlapMs, 990);
  assert.equal(event.acceptedForPrediction, false);

  // A probe can arrive before Game has processed the visibility change event.
  ui.environment.document.hidden = true;
  now = 6200;
  ui.networkProbeRef.current.poll({ enabled: true, ready: true });
  now = 7600;
  room.message("networkProbe", { ...payloads().networkProbe, nonce: 3 });
  assert.equal(ui.state.rttMeasuredAt, 7600, "the ordinary callback still consumes the hidden reply");
  ui.environment.document.hidden = false;
  const windowEnd = frameStart + PLAYBACK_INTERVAL_MS;
  playback.frame(windowEnd, true);
  const summary = playback.take(windowEnd);
  assert.ok(summary);
  assert.equal(summary.rttSamples, 2, "production coverage counts only visible replies");
  assert.equal(summary.maxRttMs, 1000);
  assert.equal(summary.overlapSamples, 1);
});

test("same-identity rebind replaces the planner before accepting a new room clock and ignores old RTT", () => {
  const ui = fixture(), old = new FakeRoom(), fresh = new FakeRoom();
  ui.game.resetRoomPrediction = () => { ui.game.networkTimeline = new NetworkTimeline(); };
  ui.bind(old);
  const timeline = ui.game.networkTimeline as NetworkTimeline;
  timeline.acceptAuthority({ inputEpoch: 18, inputTickBase: 0, tick: 20, ack: 20, receivedSeq: 20, time: 1000 },
    2000, { vehicle: false, yaw: 0 });
  assert.equal(timeline.snapshot().inputEpoch, 18);
  ui.beginProbe();
  ui.bind(fresh);
  const next = ui.game.networkTimeline as NetworkTimeline;
  assert.notEqual(next, timeline);
  assert.equal(next.snapshot().inputEpoch, null);
  const before = next.snapshot();
  old.message("networkProbe", payloads().networkProbe);
  assert.deepEqual(next.snapshot(), before);
  assert.ok(next.acceptAuthority({ inputEpoch: 1, inputTickBase: 0, tick: 0, ack: 0, time: 0 },
    2100, { vehicle: false, yaw: 0 }).accepted);
});

for (const transition of ["close", "leave"] as const) {
  test(`actual UI ${transition} discards same-identity timing confidence without replacing the timeline`, () => {
    const ui = fixture(), room = new FakeRoom(), timeline = new NetworkTimeline();
    ui.game.networkTimeline = timeline;
    ui.bind(room);
    ui.beginProbe();
    room.message("networkProbe", payloads().networkProbe);
    assert.equal(timeline.snapshot().rttMeasuredAtMs, 2000);
    timeline.acceptAuthority({ inputEpoch: 1, inputTickBase: 0, tick: 0, ack: 0, time: 0 }, 2000, { vehicle: false, yaw: 0 });
    ui.setClock(3050);
    ui.networkProbeRef.current.poll({ enabled: true, ready: true });
    ui.setClock(3550);
    room.message("networkProbe", { ...payloads().networkProbe, nonce: 2 });
    assert.equal(timeline.snapshot().rttMs, 30);
    assert.equal(timeline.snapshot().pendingRttMs, 500);
    const before = timeline.snapshot();
    const diagnosticResets = ui.effects.filter((effect) => effect === "game.resetDiagnosticContext").length;
    if (transition === "close") room.close();
    else ui.leave();
    assert.equal(ui.effects.filter((effect) => effect === "game.resetDiagnosticContext").length, diagnosticResets + 1);
    assert.equal(ui.game.networkTimeline, timeline);
    assert.equal(timeline.snapshot().inputEpoch, before.inputEpoch);
    assert.equal(timeline.snapshot().clockSeqAtAnchor, before.clockSeqAtAnchor);
    assert.equal(timeline.snapshot().rttMs, 500);
    assert.equal(timeline.snapshot().pendingRttMs, null);
    assert.equal(timeline.snapshot().supportedRttMeasuredAtMs, null);
    const after = timeline.snapshot();
    room.message("networkProbe", { ...payloads().networkProbe, nonce: 2 });
    assert.equal(ui.effects.filter((effect) => effect === "game.resetDiagnosticContext").length, diagnosticResets + 1, "stale room cannot mutate diagnostic lifecycle");
    assert.deepEqual(timeline.snapshot(), after, "obsolete room callback cannot restore confidence");
    assert.equal(timeline.setRtt(500, 3600), true);
    assert.equal(timeline.snapshot().pendingRttMs, null, "new connection starts conservatively");
  });
}

test("actual UI transport diagnostics require the current connected multiplayer room", () => {
  const ui = fixture();
  ui.installFrameHooks(ui.game);
  assert.equal(ui.game.onNetworkDiagnostics(), null);
  const room = new FakeRoom();
  ui.bind(room);
  assert.ok(ui.game.onNetworkDiagnostics().sender);
  ui.modeRef.current = "guest";
  assert.equal(ui.game.onNetworkDiagnostics(), null);
  ui.modeRef.current = "multi";
  ui.connectedRef.current = false;
  assert.equal(ui.game.onNetworkDiagnostics(), null);
  ui.connectedRef.current = true;
  ui.leave();
  assert.equal(ui.game.onNetworkDiagnostics(), null);
  assert.equal(ui.diagnostics.at(-1)?.kind, "network-left");
});

test("the existing sender timer services only the active ready multiplayer Game before its single transport flush", () => {
  const ui=fixture(), room=new FakeRoom(), calls:string[]=[], timers: { callback:()=>void; ms:number }[]=[];
  ui.bind(room);
  Object.assign(ui.environment, { connected:true, setInterval:(callback:()=>void,ms:number)=>timers.push({callback,ms}),clearInterval:()=>{} });
  ui.game.serviceNetworkDuringFrameGap=() => calls.push("service");
  ui.inputBuffer.current.flush=(source = "frame") => { calls.push(source); return 0; };
  const cleanup=timingScript.runInContext(ui.context) as ()=>void;
  assert.deepEqual(timers.map(t=>t.ms),[1000/30,1000]);
  const timer=timers[0].callback;
  timer();
  assert.deepEqual(calls,["service","timer"]);
  calls.length=0;ui.modeRef.current="guest";timer();ui.modeRef.current="multi";
  ui.game.ready=false;timer();ui.game.ready=true;
  ui.game.respawnPending=true;timer();ui.game.respawnPending=false;
  ui.connectedRef.current=false;timer();ui.connectedRef.current=true;
  assert.deepEqual(calls,["timer","timer"]);
  cleanup();calls.length=0;
  ui.bind(new FakeRoom());timer();
  assert.deepEqual(calls,[]);
});

test("actual UI connection timer cleanup resets diagnostic context without replacing prediction", () => {
  const ui = fixture();
  const timeline = ui.game.networkTimeline;
  let nextTimer = 0;
  const cleared: number[] = [];
  Object.assign(ui.environment, { connected: true, setInterval: () => ++nextTimer, clearInterval: (id: number) => cleared.push(id) });
  const cleanup = timingScript.runInContext(ui.context) as () => void;
  cleanup();
  assert.deepEqual(cleared, [1, 2]);
  assert.equal(ui.game.networkTimeline, timeline);
  assert.equal(ui.effects.filter((effect) => effect === "game.resetDiagnosticContext").length, 1);
});

for (const boundary of ["bind", "room-close", "leave", "identity-change", "timer-cleanup"] as const) {
  test(`actual UI ${boundary} resets probe, timing confidence and frame context in order`, async () => {
    const ui = fixture(), room = new FakeRoom();
    ui.bind(room);
    const order: string[] = [];
    const probe = ui.networkProbeRef.current;
    const resetProbe = probe.reset;
    probe.reset = function () { order.push("probe"); resetProbe.call(this); };
    ui.game.networkTimeline.resetRttSelection = () => order.push("timeline");
    ui.game.resetDiagnosticContext = () => order.push("context");
    if (boundary === "bind") ui.bind(new FakeRoom());
    else if (boundary === "room-close") room.close();
    else if (boundary === "leave") ui.leave();
    else if (boundary === "timer-cleanup") {
      Object.assign(ui.environment, { connected: true, setInterval: () => 1, clearInterval() {} });
      const cleanup = timingScript.runInContext(ui.context) as () => void;
      cleanup();
    } else {
      const connecting = ui.connect();
      await advanceToJoin(ui);
      ui.joins[0].result.resolve(new FakeRoom());
      assert.equal(await connecting, true);
    }
    const expected = ["probe", "timeline", "context"];
    assert.deepEqual(order, boundary === "identity-change" ? [...expected, ...expected] : expected);
  });
}

test("actual UI diagnostic reset resolves each current owner without retaining previous refs", () => {
  const ui = fixture();
  const order: string[] = [];
  const finalOwner = {
    resetDiagnosticContext: () => order.push("current context"),
  };
  const nextOwner = {
    networkTimeline: { resetRttSelection() {
      order.push("current timeline");
      ui.environment.game.current = finalOwner;
    } },
  };
  ui.environment.game.current = {
    networkTimeline: { resetRttSelection: () => assert.fail("stale timeline") },
    resetDiagnosticContext: () => assert.fail("stale context"),
  };
  ui.networkProbeRef.current = { reset() {
    order.push("current probe");
    ui.environment.game.current = nextOwner;
  } } as NetworkProbe;
  ui.resetConnectionDiagnostics();
  assert.deepEqual(order, ["current probe", "current timeline", "current context"]);
  ui.networkProbeRef.current = null as unknown as NetworkProbe;
  ui.environment.game.current = null;
  assert.doesNotThrow(() => ui.resetConnectionDiagnostics());
  assert.equal(order.length, 3);
});

test("actual UI hook assignments drain authority before Game simulation and flush its generated input afterward", (t) => {
  const f = fixture();
  const room = new FakeRoom();
  f.bind(room);
  const authority = payloads().authoritative;
  room.message("authoritative", {
    ...authority,
    ack: 0,
    tick: 0,
    receivedSeq: 0,
  });
  room.message("authoritative", { ...authority, time: 1000 + FIXED_DT * 1000 });
  assert.equal(f.authorityBufferRef.current.snapshot().pending, true);
  Object.assign(f.environment, {
    // This legacy frame-order fixture has no CAD colliders; actual populated
    // door prediction is exercised separately in cad-game-doors.test.ts.
    CAD_DOOR_DEFINITIONS: [],
    Vector3,
    Quaternion,
    FIXED_DT,
    canonicalInput,
    movementFromKeys,
    document: { hidden: false },
    vehicleCameraCanFollow: () => false,
    readWebGpuMainPassTiming,
  });
  Object.assign(f.game, gameMethodsScript.runInContext(f.context), {
    ready: true,
    disposed: false,
    respawnPending: false,
    accumulator: 0,
    keys: new Set(["KeyW"]),
    yaw: 0,
    seq: 1,
    previousPosition: Vector3.Zero(),
    engine: { getDeltaTime: () => FIXED_DT * 1000 },
    engineInstrumentation: { captureGPUFrameTime: false },
    adaptive: { update: () => ({}) },
    applyAdaptiveQuality() {},
    actor: {
      position: { x: 0, y: 0, z: 0 },
      vehicle: false,
      speed: 0,
      step: () => f.effects.push("actor.step"),
      capture: () => ({}),
    },
    sim: {
      car: {
        getVisualPose: () => ({
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        }),
      },
      tick: () => f.effects.push("sim.tick"),
    },
    prediction: { push() {} },
    networkTimeline: {
      advance(
        _now: number,
        make: (seq: number) => object,
        apply: (step: object) => void,
      ) {
        apply({
          input: { ...make(2), inputEpoch: 1 },
          source: "input",
          time: 1000,
        });
        return {
          status: "advanced",
          steps: 1,
          targetSeq: 2,
          remaining: 0,
          presentation: { inputEpoch: 1, currentSeq: 2, alpha: 0 },
        };
      },
    },
  });
  f.installFrameHooks(f.game);
  const sender = f.inputBuffer.current;
  const flush = sender.flush.bind(sender);
  t.mock.method(
    sender,
    "flush",
    (source: Parameters<FrameInputBuffer["flush"]>[0]) => {
      f.effects.push(`sender.flush:${source}`);
      return flush(source);
    },
  );
  f.effects.length = 0;
  f.game.frame();
  assert.deepEqual(f.effects, [
    "game.reconcile",
    "actor.step",
    "sim.tick",
    "sender.flush:frame",
  ]);
  assert.equal(f.state["game.reconcile"][0].ack, 1);
  assert.equal(sender.snapshot().sentInputs, 1);
  assert.equal(sender.snapshot().queued, 0);
});

for (const outcome of [
  "success",
  "failure",
  "cancel-success",
  "cancel-failure",
] as const) {
  test(`actual Game lifecycle emits game-ready only after successful uncancelled start: ${outcome}`, async () => {
    const f = fixture();
    if (outcome === "success") {
      f.seasonPreviewRef.current = selectSeasonPreview("winter", f.lightingPreviewRef.current, Date.UTC(2026, 9, 25, 12));
      assert.notEqual(f.seasonPreviewRef.current.instant, f.lightingPreviewRef.current.instant,
        "season selection must distinguish the new startup binding from the old lighting-only ref");
    }
    const starting = deferred<void>();
    const game = f.game;
    let starts = 0;
    let engineDisposals = 0;
    let initializationSignal: AbortSignal | undefined;
    const engine = {
      isWebGPU: false,
      dispose() {
        engineDisposals++;
      },
    };
    Object.assign(game, {
      ready: false,
      renderHealth: { snapshot: () => ({ valid: game.ready, firstErrors: [] }) },
      // Game constructs its Scene before start; UI may inspect its inventory.
      scene: { meshes: [], materials: [] },
      setQuality() {},
      setTargetFps() {},
      start: async () => {
        starts++;
        await starting.promise;
        game.ready = true;
      },
      dispose: () => {
        if (game.disposed) return;
        game.disposed = true;
        engine.dispose();
      },
    });
    Object.assign(f.environment, {
      AbortController,
      testLoadGame: async () => ({
        Game: class {
          constructor(canvas: unknown, _profile: unknown, prepared: unknown) {
            assert.equal(canvas, game.canvas);
            assert.equal(prepared, engine);
            return game;
          }
        },
      }),
      testLoadRenderEngine: async () => ({
        getRenderEngineSelection: () => undefined,
        createGameEngine: async (
          canvas: unknown,
          { signal }: { signal: AbortSignal },
        ) => {
          assert.equal(canvas, game.canvas);
          assert.equal(signal.aborted, false);
          initializationSignal = signal;
          return engine;
        },
      }),
      getRendererInfo: (candidate: unknown) => {
        assert.equal(candidate, engine);
        return { renderer: "fixture", vendor: "fixture", version: "fixture" };
      },
      mode: "multi",
      canvas: { current: game.canvas },
      weatherRef: { current: null },
      weatherPreviewRef: { current: null },
      userBenchmark: { current: false },
      quality: "medium",
      targetFps: 60,
      activity: { hunt: [] },
      setStats() {},
    });
    const cleanup = startupScript.runInContext(f.context) as () => void;
    const readyEvents = () =>
      f.diagnostics.filter((event) => event.kind === "game-ready");
    await setImmediate();
    assert.equal(starts, 1, "actual lifecycle must reach the pending start");
    assert.equal(game.timeOverride, f.seasonPreviewRef.current.instant, "actual UI startup uses the composed seasonal instant");
    assert.ok(initializationSignal);
    assert.equal(engineDisposals, 0, "Game owns the initialized engine while starting");
    assert.equal(readyEvents().length, 0);
    assert.notEqual(f.state.ready, true);
    if (outcome.startsWith("cancel-")) cleanup();
    if (outcome.endsWith("failure")) starting.reject(new Error("start failed"));
    else starting.resolve();
    await setImmediate();
    const successful = outcome === "success";
    assert.equal(readyEvents().length, successful ? 1 : 0);
    assert.equal(f.state.ready === true, successful);
    if (!outcome.startsWith("cancel-")) cleanup();
    assert.equal(game.disposed, true);
    assert.equal(initializationSignal.aborted, true);
    assert.equal(engineDisposals, 1, "startup failure or cleanup releases the engine once");
  });
}

function startOwnedGame(ui: ReturnType<typeof fixture>, options: { mode?: "multi" | "guest"; factoryError?: Error; pendingFactory?: Promise<void> } = {}) {
  const starting = deferred<void>(), game = ui.game;
  let starts = 0, gameDisposals = 0, engineDisposals = 0;
  const engine = { isWebGPU: false, dispose() { engineDisposals++; } };
  Object.assign(game, {
    ready: false, disposed: false, scene: { meshes: [], materials: [] },
    renderHealth: { snapshot: () => ({ valid: game.ready, firstErrors: [] }) },
    setQuality() {}, setTargetFps() {},
    async start() { starts++; await starting.promise; game.ready = true; },
    dispose() { if (game.disposed) return; game.disposed = true; gameDisposals++; engine.dispose(); },
  });
  ui.environment.game.current = null;
  Object.assign(ui.environment, {
    AbortController,
    testLoadGame: async () => ({ Game: class {
      constructor(canvas: unknown, _profile: unknown, prepared: unknown) {
        assert.equal(canvas, game.canvas); assert.equal(prepared, engine); return game;
      }
    } }),
    testLoadRenderEngine: async () => ({ getRenderEngineSelection: () => undefined, createGameEngine: async () => {
      await options.pendingFactory;
      if (options.factoryError) throw options.factoryError;
      return engine;
    } }),
    getRendererInfo: () => ({ renderer: "fixture", vendor: "fixture", version: "fixture" }),
    mode: options.mode ?? "multi", canvas: { current: game.canvas },
    weatherRef: { current: null }, weatherPreviewRef: { current: null },
    userBenchmark: { current: false }, quality: "medium", targetFps: 60, activity: { hunt: [] }, setStats() {},
    t: (text: string, values?: Record<string, unknown>) => text.replace(/\{(\w+)\}/g, (match, key) => String(values?.[key] ?? match)),
  });
  const cleanup = startupScript.runInContext(ui.context) as () => void;
  return { starting, cleanup, game, counts: () => ({ starts, gameDisposals, engineDisposals }) };
}

for (const stage of ["factory", "start"] as const)
  test(`terminal startup ${stage} failure releases its joined Room without replacing the original error`, async () => {
    const ui = fixture(), room = new FakeRoom(), failure = new Error(`original ${stage} failure`);
    ui.bind(room);
    const startup = startOwnedGame(ui, stage === "factory" ? { factoryError: failure } : {});
    await setImmediate();
    if (stage === "start") { startup.starting.reject(failure); await setImmediate(); }
    assert.deepEqual(room.leaveRequests, [true]);
    assert.equal(ui.room.current, null);
    assert.equal(ui.connectedRef.current, false);
    assert.equal(ui.state.connected, false);
    assert.match(ui.state.error, new RegExp(failure.message));
    assert.equal(ui.modeRef.current, "multi", "the original startup error screen stays in place");
    assert.equal(ui.state.mode, undefined, "network retirement must not navigate to menu");
    startup.cleanup();
    assert.deepEqual(room.leaveRequests, [true], "effect cleanup cannot close the Room twice");
    room.close();
  });

test("terminal startup clears owned buffers and send gates before synchronous or retained Room callbacks", async () => {
  const ui = fixture(), room = new FakeRoom();
  ui.bind(room);
  const startup = startOwnedGame(ui);
  ui.inputBuffer.current.enqueue({ seq: 1, x: 1, z: 0, yaw: 0, jump: false, run: false, vehicle: false });
  room.message("authoritative", { ...payloads().authoritative, resync: true });
  room.message("authoritative", { ...payloads().authoritative, resync: false, ack: 2, tick: 2 });
  room.message("presence", payloads().presence);
  room.message("car", payloads().car);
  assert.equal(ui.inputBuffer.current.snapshot().queued, 1);
  assert.ok(ui.bootstrapAuthorityRef.current);
  assert.equal(ui.authorityBufferRef.current.snapshot().pending, true);
  room.duringLeave = () => {
    assert.equal(ui.room.current, null);
    assert.equal(ui.connectedRef.current, false);
    assert.equal(ui.inputBuffer.current.snapshot().queued, 0);
    const before = ui.snapshot();
    dispatchMessages(room); room.error(); room.close();
    assert.equal(ui.snapshot(), before, "no callback runs while sending consented leave");
  };
  await setImmediate();
  const oldInput = startup.game.onInput, oldAction = startup.game.onAction;
  startup.starting.reject(new Error("owned startup failed"));
  await setImmediate();
  assert.equal(ui.inputBuffer.current.snapshot().queued, 0);
  assert.equal(ui.bootstrapAuthorityRef.current, null);
  assert.equal(ui.authorityBufferRef.current.snapshot().pending, false);
  assert.equal(ui.playersRef.current.length, 0);
  assert.equal(ui.playersById.current.size, 0);
  assert.equal(ui.carState.current, null);
  assert.equal(ui.state.players.length, 0);
  assert.equal(ui.state.messages.length, 0);
  assert.equal(ui.state.social.contacts.length, 0);
  oldInput({ seq: 2, x: 1, z: 0, yaw: 0, jump: false, run: false, vehicle: false });
  assert.equal(oldAction("vehicle"), false);
  assert.equal(ui.inputBuffer.current.flush("timer"), 0);
  assert.equal(room.sent.length, 0);
  startup.cleanup();
  assert.deepEqual(room.leaveRequests, [true]);
});

test("deferred consented leave from a failed startup cannot disconnect or send through the rejoined Room", async () => {
  const ui = fixture(), oldRoom = new FakeRoom(), nextRoom = new FakeRoom();
  ui.bind(oldRoom);
  const startup = startOwnedGame(ui);
  await setImmediate();
  const oldAction = startup.game.onAction;
  startup.starting.reject(new Error("first start failed"));
  await setImmediate();
  assert.deepEqual(oldRoom.leaveRequests, [true]);
  assert.ok(oldRoom.resolveLeave, "handshake is still pending");
  const connecting = ui.connect();
  await advanceToJoin(ui);
  ui.joins[0].result.resolve(nextRoom);
  assert.equal(await connecting, true);
  const nextGame = { ...startup.game, ready: true, disposed: false };
  ui.environment.game.current = nextGame;
  const before = ui.snapshot();
  oldRoom.close(); oldRoom.error(); dispatchMessages(oldRoom);
  await setImmediate();
  assert.equal(ui.snapshot(), before);
  assert.equal(ui.room.current, nextRoom);
  assert.equal(ui.connectedRef.current, true);
  assert.equal(oldAction("vehicle"), false);
  assert.equal(nextRoom.sent.length, 0);
  startup.cleanup();
  assert.equal(ui.environment.game.current, nextGame);
  assert.deepEqual(nextRoom.leaveRequests, []);
  ui.leave(); nextRoom.close();
});

test("a stale Game failure and cleanup cannot dispose the replacement Game or retire its Room", async () => {
  const ui = fixture(), oldRoom = new FakeRoom(), nextRoom = new FakeRoom();
  ui.bind(oldRoom);
  const startup = startOwnedGame(ui);
  await setImmediate();
  const connecting = ui.connect();
  await advanceToJoin(ui);
  ui.joins[0].result.resolve(nextRoom);
  assert.equal(await connecting, true);
  let replacementDisposals = 0;
  const replacement = { ...startup.game, ready: true, disposed: false, dispose() { replacementDisposals++; } };
  ui.environment.game.current = replacement;
  const before = ui.snapshot();
  startup.starting.reject(new Error("stale Game failed"));
  await setImmediate();
  assert.equal(ui.snapshot(), before);
  assert.equal(startup.counts().gameDisposals, 1, "only the obsolete Game is released");
  assert.equal(ui.environment.game.current, replacement);
  assert.equal(replacementDisposals, 0);
  assert.equal(ui.room.current, nextRoom);
  assert.deepEqual(oldRoom.leaveRequests, [false], "connect already retired the previous transport");
  assert.deepEqual(nextRoom.leaveRequests, []);
  startup.cleanup();
  assert.equal(replacementDisposals, 0);
  ui.leave(); oldRoom.close(); nextRoom.close();
});

test("startup failure retires its old Room while a newer pending join keeps its own generation", async () => {
  const ui = fixture(), oldRoom = new FakeRoom(), nextRoom = new FakeRoom();
  ui.bind(oldRoom);
  const startup = startOwnedGame(ui);
  await setImmediate();
  const connecting = ui.connect(), nextAttempt = ui.connectionAttempt.current;
  startup.starting.reject(new Error("old startup failed during replacement join"));
  await setImmediate();
  assert.equal(ui.connectionAttempt.current, nextAttempt);
  assert.equal(ui.room.current, null);
  assert.deepEqual(oldRoom.leaveRequests, [true]);
  await advanceToJoin(ui);
  ui.joins[0].result.resolve(nextRoom);
  assert.equal(await connecting, true);
  oldRoom.close(); await setImmediate();
  assert.equal(ui.room.current, nextRoom);
  assert.equal(ui.connectedRef.current, true);
  assert.deepEqual(nextRoom.leaveRequests, []);
  startup.cleanup(); ui.leave(); nextRoom.close();
});

for (const failureMode of ["reject", "throw"] as const)
  test(`Room leave ${failureMode} cannot replace a terminal startup error`, async () => {
    const ui = fixture(), room = new FakeRoom();
    ui.bind(room);
    if (failureMode === "reject") room.leaveError = new Error("leave rejected");
    else room.leave = (consented = true) => { room.leaveRequests.push(consented); throw new Error("leave threw"); };
    const startup = startOwnedGame(ui);
    await setImmediate();
    startup.starting.reject(new Error("original startup reason"));
    await setImmediate();
    assert.match(ui.state.error, /original startup reason/);
    assert.equal(ui.room.current, null);
    assert.equal(ui.connectedRef.current, false);
    assert.equal(startup.counts().gameDisposals, 1);
    assert.deepEqual(room.leaveRequests, [true]);
    startup.cleanup(); room.close();
  });

test("a Guest startup failure cannot retire an unrelated multiplayer Room", async () => {
  const ui = fixture(), room = new FakeRoom();
  ui.bind(room);
  const attempt = ui.connectionAttempt.current;
  const startup = startOwnedGame(ui, { mode: "guest" });
  await setImmediate();
  startup.starting.reject(new Error("Guest renderer failed"));
  await setImmediate();
  assert.equal(ui.room.current, room);
  assert.equal(ui.connectedRef.current, true);
  assert.equal(ui.connectionAttempt.current, attempt);
  assert.deepEqual(room.leaveRequests, []);
  assert.match(ui.state.error, /Guest renderer failed/);
  startup.cleanup(); ui.leave(); room.close();
});

test("a late factory rejection cannot publish an error into a replacement Game or disconnect its Room", async () => {
  const ui = fixture(), oldRoom = new FakeRoom(), nextRoom = new FakeRoom(), factory = deferred<void>();
  ui.bind(oldRoom);
  const startup = startOwnedGame(ui, { factoryError: new Error("retired factory rejected"), pendingFactory: factory.promise });
  await setImmediate();
  assert.equal(startup.counts().starts, 0);
  const connecting = ui.connect();
  await advanceToJoin(ui);
  ui.joins[0].result.resolve(nextRoom);
  assert.equal(await connecting, true);
  let replacementDisposals = 0;
  const replacement = { ...startup.game, ready: true, disposed: false, dispose() { replacementDisposals++; } };
  ui.environment.game.current = replacement;
  const before = ui.snapshot();
  factory.resolve(); await setImmediate();
  assert.equal(ui.snapshot(), before);
  assert.equal(ui.environment.game.current, replacement);
  assert.equal(ui.room.current, nextRoom);
  assert.equal(ui.connectedRef.current, true);
  assert.deepEqual(nextRoom.leaveRequests, []);
  startup.cleanup();
  assert.equal(replacementDisposals, 0);
  assert.equal(startup.counts().gameDisposals, 0);
  ui.leave(); oldRoom.close(); nextRoom.close();
});
