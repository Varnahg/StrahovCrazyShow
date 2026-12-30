import test from "node:test";
import assert from "node:assert/strict";
import { Script } from "node:vm";
import ts from "typescript";
import { readGameSource } from "./helpers/game-source";
import { doorLifecycleFixture } from "./helpers/weather-door-render-fixture";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import {
  StandardMaterial,
  StandardMaterialDefines,
} from "@babylonjs/core/Materials/standardMaterial";
import { PrepareDefinesForLights } from "@babylonjs/core/Materials/materialHelper.functions";
import { StableLightState } from "../client/stable-light-state";
import { GltfLightBudget } from "../client/gltf-light-budget";
import { ProductionMeshTrace } from "../client/production-mesh-trace";
import { enableAvatarTriangleBudget } from "../client/avatar-lod";

// Extract the production lifecycle code instead of restating its hook calls.
// Only browser/render IO is replaced: real Babylon scene, materials, lights and
// both controllers still execute. This is a wiring/ownership test, not GPU QA.
const { source, gameClass, member } = readGameSource(process.env.GAME_LIGHT_SOURCE);
function findNodes<T extends ts.Node>(
  node: ts.Node,
  predicate: (node: ts.Node) => node is T,
) {
  const result: T[] = [];
  function visit(node: ts.Node) {
    if (predicate(node)) result.push(node);
    node.forEachChild(visit);
  }
  visit(node);
  return result;
}
function compile(body: string, environment: Record<string, unknown> = {}) {
  const compiled = ts.transpileModule(`function run() { ${body} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Script(`(function(environment) {
    const { Scene, StableLightState, GltfLightBudget, ProductionMeshTrace, enableAvatarTriangleBudget, window, document, sessionDiagnostics } = environment;
    ${compiled}
    return run;
  })`).runInThisContext()({
    Scene,
    StableLightState,
    GltfLightBudget,
    ProductionMeshTrace,
    enableAvatarTriangleBudget,
    ...environment,
  });
}
function fixture(t: import("node:test").TestContext) {
  const engine = new NullEngine();
  const game = { engine } as {
    engine: NullEngine;
    scene: Scene;
    stableLights: StableLightState;
    gltfLightBudget: GltfLightBudget;
    disposed: boolean;
  };
  t.after(() => {
    game.stableLights?.dispose();
    game.gltfLightBudget?.dispose();
    game.scene?.dispose();
    engine.dispose();
  });
  const constructor = gameClass.members.find(ts.isConstructorDeclaration)!;
  const statements = [...constructor.body!.statements];
  const sceneAt = statements.findIndex((node) =>
    node.getText(source).startsWith("this.scene = new Scene("),
  );
  const stableAt = statements.findIndex((node) =>
    node
      .getText(source)
      .startsWith("this.stableLights = new StableLightState("),
  );
  const budgetAt = statements.findIndex((node) =>
    node
      .getText(source)
      .startsWith("this.gltfLightBudget = new GltfLightBudget("),
  );
  assert.ok(sceneAt >= 0 && budgetAt > sceneAt);
  assert.deepEqual(
    statements.slice(sceneAt + 1, budgetAt).map(node=>node.getText(source)),
    ["enableAvatarTriangleBudget(this.scene, 30_000);",
      "this.productionMeshTrace = ProductionMeshTrace.create(this.scene);"],
    "only avatar budget and optional trace may precede the light budget",
  );
  assert.equal(
    stableAt,
    budgetAt + 1,
    "one order controller belongs to this scene",
  );
  compile(
    statements
      .slice(sceneAt, stableAt + 1)
      .map((node) => node.getText(source))
      .join("\n"),
  ).call(game);
  assert.ok(game.stableLights instanceof StableLightState);
  assert.ok(game.gltfLightBudget instanceof GltfLightBudget);
  return game;
}

test("Game installs one scene-owned budget/order pair before world creation", (t) => {
  const game = fixture(t);
  const material = new StandardMaterial("later world material", game.scene);
  game.gltfLightBudget.update();
  assert.equal(material.maxSimultaneousLights, 4);
  assert.equal(game.gltfLightBudget.stats.trackedMaterials, 1);
  assert.throws(() => new GltfLightBudget(game.scene), /already owns/);
});

test("all production render callsites canonicalize actual light slots before drawing", (t) => {
  const game = fixture(t);
  const ambient = new HemisphericLight("ambient", Vector3.Up(), game.scene);
  const lamp = new PointLight("lamp", Vector3.Zero(), game.scene);
  const mesh = MeshBuilder.CreateBox("receiver", {}, game.scene);
  mesh.material = new StandardMaterial("receiver", game.scene);
  const defines = () => {
    const result = new StandardMaterialDefines();
    PrepareDefinesForLights(game.scene, mesh, result, true, 4);
    return result.toString();
  };
  game.stableLights.update();
  const canonical = defines();
  const contributors = mesh.lightSources.map((light) => light.uniqueId).sort();
  const loopback = gameClass.members.find((node) => node.name?.getText(source) === "renderWithMeshDrawSample");
  const calls = findNodes(
    gameClass,
    (node): node is ts.CallExpression =>
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "this.scene.render",
  );
  const callers = calls.filter((call) => !loopback || call.pos < loopback.pos || call.end > loopback.end);
  assert.equal(
    callers.length,
    loopback ? 5 : 4,
    "cover preload, live graphics preparation, the circuit and gameplay; new render sites need explicit review",
  );
  const race = member("attachRace");
  assert.equal(callers.filter(call => call.pos >= race.pos && call.end <= race.end).length, 1);
  assert.equal(calls.length - callers.length, loopback ? 2 : 0);
  const checkDraw = (draw: () => void) => {
    // Toggle the first canonical light off/on: Babylon appends it to the end.
    const first = mesh.lightSources[0];
    first.setEnabled(false);
    first.setEnabled(true);
    assert.notEqual(
      defines(),
      canonical,
      "baseline really contains history-dependent slots",
    );
    let draws = 0;
    game.scene.render = () => {
      draws++;
      assert.equal(defines(), canonical, "draw receives canonical defines");
      assert.deepEqual(
        mesh.lightSources.map((light) => light.uniqueId).sort(),
        contributors,
      );
    };
    draw();
    assert.equal(draws, 1);
  };
  for (const call of callers) {
    if (ts.isArrowFunction(call.parent)) {
      const wrapper = call.parent.parent;
      assert.ok(ts.isCallExpression(wrapper));
      assert.equal(wrapper.expression.getText(source), "profile.run");
      assert.deepEqual(wrapper.arguments.map((arg) => arg.getText(source)), [
        "() => this.gltfLightBudget.prepareFrame()",
        "() => this.stableLights.update()",
        "() => this.scene.render()",
      ]);
      const run = compile(`const profile = arguments[0]; ${wrapper.getText(source)};`);
      checkDraw(() => run.call(game, {
        run: (prepare: () => void, stabilize: () => void, draw: () => void) => {
          prepare();
          stabilize();
          draw();
        },
      }));
      continue;
    }
    let statement: ts.Statement = call.parent as ts.ExpressionStatement;
    assert.ok(ts.isExpressionStatement(statement));
    while (ts.isIfStatement(statement.parent)) statement = statement.parent;
    assert.ok(ts.isBlock(statement.parent));
    const siblings = [...statement.parent.statements];
    const before = siblings[siblings.indexOf(statement) - 1];
    const budget = siblings[siblings.indexOf(statement) - 2];
    assert.equal(before?.getText(source), "this.stableLights.update();");
    assert.equal(budget?.getText(source), "this.gltfLightBudget.prepareFrame();");
    const run = compile(`const frameStarted = 10, rawFrameMs = 20, pos = null, visible = true;
      ${budget.getText(source)}\n${before.getText(source)}\n${statement.getText(source)}`);
    checkDraw(() => run.call(game));
    if (ts.isIfStatement(statement)) {
      const routes = ["production", ...(loopback ? ["loopback"] : [])];
      for (const route of routes) {
        let delegateCalls = 0;
        const draw = () => { delegateCalls++; game.scene.render(); };
        const profiledGame = Object.create(game);
        Object.assign(profiledGame, route === "production" ? { productionMeshTrace: { render: draw } }
          : { meshDrawMode: "stationary", renderWithMeshDrawSample: draw });
        checkDraw(() => run.call(profiledGame));
        assert.equal(delegateCalls, 1);
      }
    }
  }
  assert.equal(ambient.intensity, 1);
  assert.equal(lamp.intensity, 1);
  const frame = member("frame");
  const frameCalls = findNodes(frame, (node): node is ts.CallExpression =>
    ts.isCallExpression(node),
  );
  const stabilize = frameCalls.find(
    (call) => call.expression.getText(source) === "this.stableLights.update",
  )!;
  const environment = frameCalls.find(
    (call) =>
      call.expression.getText(source) === "this.updateRenderEnvironment",
  );
  assert.ok(environment && environment.end < stabilize.pos);
  const environmentCalls = findNodes(
    member("updateRenderEnvironment"),
    (node): node is ts.CallExpression => ts.isCallExpression(node),
  );
  for (const update of [
    "applyArtLighting",
    "this.vehicleLighting?.update",
    "this.flashlight?.update",
    "this.cinematic?.update",
  ]) {
    const call = environmentCalls.find(
      (node) => node.expression.getText(source) === update,
    );
    assert.ok(call, `${update} must finish before canonicalization`);
  }
});

test("actual preload callback does no controller work or render after cancellation", (t) => {
  const game = fixture(t);
  const preload = findNodes(
    member("start"),
    (node): node is ts.VariableDeclaration =>
      ts.isVariableDeclaration(node) &&
      node.name.getText(source) === "preloadRender",
  )[0];
  assert.ok(preload?.initializer);
  const drawScene = findNodes(
    member("start"),
    (node): node is ts.VariableDeclaration =>
      ts.isVariableDeclaration(node) && node.name.getText(source) === "renderPreloadScene",
  )[0];
  assert.ok(drawScene?.initializer);
  let draws = 0;
  game.scene.render = () => {
    draws++;
  };
  const probe = { material: 0, shader: 0, targets: 0 };
  Object.assign(game, { compilationProfile: { get shaderPreparationCompletions() { probe.shader++; return 1; } } });
  const render = compile(`let pipelinePreparation, renderedShaderCompletions = 0;
    const probe = arguments[0];
    const materialPreparation = { prepareFrame: () => probe.material++ };
    const shaderPreparation = { snapshot: () => { probe.shader++; return { completed: 1 }; } };
    const retryPreparationTargets = () => probe.targets++;
    const renderPreloadScene = ${drawScene.initializer.getText(source)};
    return ${preload.initializer.getText(source)};`).call(
    game, probe,
  );
  render();
  const stats = { ...game.stableLights.stats };
  assert.deepEqual(probe, { material: 1, shader: 1, targets: 1 });
  game.disposed = true;
  render();
  assert.equal(draws, 1);
  assert.deepEqual(game.stableLights.stats, stats);
  assert.deepEqual(probe, { material: 1, shader: 1, targets: 1 });
});

test("actual Game disposal detaches controllers before scene teardown and is idempotent", (t) => {
  const game = fixture(t);
  const ambient = new HemisphericLight("ambient", Vector3.Up(), game.scene);
  game.stableLights.update();
  const disposeMethod = member("dispose") as ts.MethodDeclaration;
  const order: string[] = [];
  for (const [name, controller] of [
    ["stable", game.stableLights],
    ["budget", game.gltfLightBudget],
    ["scene", game.scene],
  ] as const) {
    const original = controller.dispose.bind(controller);
    controller.dispose = () => {
      order.push(name);
      original();
    };
  }
  const noop = Object.assign(() => {}, {
    dispose() {},
    removeEventListener() {},
  });
  let fleetClears = 0;
  const context = new Proxy(
    Object.assign(game, {
      ...doorLifecycleFixture(),
      carFleet: { clear: () => fleetClears++ },
      raceTelemetry: { close: () => order.push("telemetry") },
      race: { close: () => order.push("race") },
      signal: { close: () => order.push("signal") },
      disposed: false,
      startupAbort: new AbortController(),
      frameLifecycleProfile: undefined,
      syntaxCache: { dispose: () => order.push("syntax-cache") },
      renderHealth: { dispose: () => order.push("health") },
      benchmark: undefined,
      canvas: noop,
      resetDiagnosticContext: noop,
      engine: { stopRenderLoop: () => order.push("stop"), dispose() {} },
    }),
    {
      get: (object, key) =>
        Reflect.has(object, key) ? Reflect.get(object, key) : noop,
    },
  );
  const dispose = compile(
    disposeMethod
      .body!.statements.map((node) => node.getText(source))
      .join("\n"),
    {
      window: noop,
      document: noop,
      sessionDiagnostics: { event() {} },
    },
  );
  let panelRemovals = 0;
  context.skyDiagnosticPanel = { remove() { panelRemovals++; } };
  const door = context.guestDoors.snapshot().states[0];
  assert.ok(door);
  context.doorStates.set(door.id, door);
  context.predictionDoorRevisions.set(1, 0);
  dispose.call(context);
  dispose.call(context);
  assert.equal(context.startupAbort.signal.aborted, true);
  assert.deepEqual(order, ["telemetry", "race", "signal", "health", "stop", "syntax-cache", "stable", "budget", "scene"]);
  assert.equal(context.raceTelemetry, undefined);
  assert.equal(context.race, undefined);
  assert.equal(context.signal, undefined);
  assert.equal(panelRemovals, 1);
  assert.equal(fleetClears, 1);
  assert.equal(context.skyDiagnosticPanel, undefined);
  assert.equal(context.doorStates.size, 0);
  assert.equal(context.predictionDoorRevisions.size, 0);
  assert.throws(() => context.guestDoors.snapshot(), /lifecycle/);
  assert.equal(
    ambient.onEffectiveEnabledStateChangedObservable.observers.filter(
      (observer) => !observer._willBeUnregistered,
    ).length,
    0,
  );
  const stats = { ...game.stableLights.stats };
  game.stableLights.update();
  game.gltfLightBudget.update();
  assert.deepEqual(game.stableLights.stats, stats);
  assert.equal(game.gltfLightBudget.stats.trackedMaterials, 0);
});
