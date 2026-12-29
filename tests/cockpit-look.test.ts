import assert from "node:assert/strict";
import test from "node:test";
import { getEventListeners } from "node:events";
import { Script } from "node:vm";
import ts from "typescript";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Game } from "../client/game";
import { FirstPersonLook, nextCameraPitch, YAW_RADIANS_PER_UNIT } from "../client/camera-look";
import { MouseLookLock } from "../client/cockpit-look";
import { pointerOrbits, POINTER_CLICK_SLOP, textEntryTarget, worldKeyboardAllowed } from "../client/interaction";
import { readGameSource } from "./helpers/game-source";

// Keep the real Game methods, including its event-handler field initializers,
// without opening a browser, constructing a renderer or replacing the global DOM.
const { source, selectMembers } = readGameSource();
const handlers = selectMembers([
  "lock", "pointerDown", "pointerMove", "pointerUp", "pointerCancel", "mouse", "mouseUp",
  "moveCamera", "cockpitMouseDown", "keyDown", "blur", "focusChanged", "visibility",
]);
const initialize = new Script(ts.transpileModule(
  "(function() {" + handlers.map(m => "this." + m.getText(source)).join("\n") + "})",
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText);

function fixture() {
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    pointerLockElement: null as HTMLCanvasElement | null,
    exitPointerLock() {
      document.pointerLockElement = null;
      document.dispatchEvent(new Event("pointerlockchange"));
    },
  });
  let requests = 0, notices = 0;
  const captures = new Set<number>();
  const grant = () => {
    document.pointerLockElement = canvas;
    document.dispatchEvent(new Event("pointerlockchange"));
  };
  const canvas = {
    ownerDocument: document, dataset: {}, style: {}, focus() {},
    hasPointerCapture: (id: number) => captures.has(id),
    setPointerCapture: (id: number) => captures.add(id),
    releasePointerCapture: (id: number) => captures.delete(id),
    requestPointerLock() { requests++; grant(); },
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement;
  const picks: number[][] = [], looks: number[][] = [];
  const car = { id: "local", exitSpeed: 0 };
  const actor = {
    vehicle: true, position: Vector3.Zero(), speed: 0, yaw: 0.4, car,
    setVehicle(value: boolean) { this.vehicle = value; },
    setPosition(p: Vector3) { this.position.copyFrom(p); },
  };
  const root = {};
  const game = Object.assign(Object.create(Game.prototype), {
    canvas, ready: true, uiModal: false, actor, car: root, driverView: true, carSnapshots: [],
    glanceYaw: 0, glancePitch: 0, yaw: 0.4, pitch: 0.28, distance: 8,
    keys: new Set<string>(), lastCameraInput: 0,
    onNotice: () => notices++,
    sim: { exitPosition: () => new Vector3(1, 2, 3) },
    cockpit: { vehicle: root, update(_c: unknown, _v: unknown, x: number, y: number) { looks.push([x, y]); } },
    previousPosition: Vector3.Zero(), visualOffset: Vector3.Zero(),
    pickAt(x: number, y: number) { picks.push([x, y]); },
  }) as Game;
  initialize.runInNewContext({
    document, performance, nextCameraPitch, FirstPersonLook, YAW_RADIANS_PER_UNIT,
    MouseLookLock, pointerOrbits, POINTER_CLICK_SLOP, textEntryTarget, worldKeyboardAllowed,
  }).call(game);
  const pointer = (button = 0, pointerType = "mouse", pointerId = 1, x = 70, y = 40) =>
    Object.assign(new Event("pointerdown", { cancelable: true }), {
      button, pointerType, pointerId, isPrimary: true, clientX: x, clientY: y,
    }) as PointerEvent;
  const down = (e = pointer()) => {
    game.pointerDown(e);
    if (!e.defaultPrevented) game.cockpitMouseDown(e);
  };
  const click = () => {
    down();
    game.pointerUp(pointer());
    game.mouseUp(pointer());
  };
  const move = () => game.mouse({ movementX: 100, movementY: 50 } as MouseEvent);
  const idleFrame = () => {
    game.lastCameraInput = -Infinity;
    game["updateCameraFollow"](actor.position, 1.63, 1);
    return looks.at(-1);
  };
  const released = () => {
    assert.equal(document.pointerLockElement, null);
    assert.equal(getEventListeners(document, "pointerlockchange").length, 0);
    assert.equal(getEventListeners(document, "pointerlockerror").length, 0);
    assert.equal(captures.size, 0);
  };
  return { game, document, canvas, captures, picks, pointer, down, click, move, grant, idleFrame, released,
    counts: () => [requests, notices] };
}

test("driver toggles a sustained look on and off without selecting or releasing the throttle", () => {
  const { game, click, move, idleFrame, picks, counts, released } = fixture();
  game.keys.add("KeyW");
  click();
  move();
  assert.deepEqual(idleFrame(), [-0.3, 0.1]);
  assert.deepEqual(idleFrame(), [-0.3, 0.1]);
  assert.equal(game.yaw, 0.4);
  assert.equal(game.pitch, 0.28);
  click();
  move();
  assert.deepEqual(idleFrame(), [0, 0]);
  assert.equal(game.keys.has("KeyW"), true);
  assert.deepEqual(counts(), [1, 0]);
  assert.deepEqual(picks, []);
  released();
});

const mouseDown = () => Object.assign(new Event("mousedown", { cancelable: true }), { button: 0 }) as MouseEvent;

test("the compatibility mousedown after an unlock cannot toggle the cockpit back on", () => {
  const f = fixture();
  f.click();
  f.down();
  f.game.cockpitMouseDown(mouseDown());
  f.released();
  assert.deepEqual(f.counts(), [1, 0]);
  f.click();
  f.move();
  assert.deepEqual(f.idleFrame(), [-0.3, 0.1]);
  f.click();
  f.released();
  assert.deepEqual(f.counts(), [2, 0]);
});

test("Babylon-cancelled pointerdown starts the lock and a mouse-only click under lock releases it", () => {
  const f = fixture();
  const event = f.pointer();
  event.preventDefault();
  f.down(event);
  f.game.pointerUp(event);
  f.move();
  assert.deepEqual(f.idleFrame(), [-0.3, 0.1]);
  f.game.cockpitMouseDown(mouseDown());
  f.released();
  assert.deepEqual(f.picks, []);
});

test("Escape, native unlock, focus, visibility, modal, V and exit retire the cabin look", () => {
  for (const action of ["escape", "native", "blur", "focus", "hidden", "modal", "V", "exit", "room"]) {
    const f = fixture();
    f.click();
    f.move();
    const { game, document } = f;
    switch (action) {
      case "escape":
        game.keyDown({ code: "Escape", target: null, preventDefault() {} } as unknown as KeyboardEvent);
        break;
      case "native": document.exitPointerLock(); break;
      case "blur": game.blur(); break;
      case "focus": game.focusChanged({ target: { closest: () => true } } as unknown as FocusEvent); break;
      case "hidden": document.hidden = true; game.visibility(); break;
      case "modal": game.setUiModal(true); f.click(); game.setUiModal(false); break;
      case "V": game.toggleCarView(); game.toggleCarView(); break;
      case "exit": game.interact(); assert.equal(game.footFirstPerson, true); break;
      case "room": game.resetRoomCars(); assert.equal(game.footFirstPerson, true); break;
    }
    f.released();
    f.move();
    assert.deepEqual([game["glanceYaw"], game["glancePitch"]], [0, 0], action);
    assert.deepEqual(f.counts(), [1, 0]);
    assert.deepEqual(f.picks, []);
  }
});

test("a late grant cannot steal the pointer after a second click, UI, V, exit or cleanup", () => {
  for (const action of ["click", "modal", "V", "exit", "dispose"]) {
    const f = fixture();
    f.canvas.requestPointerLock = (() => undefined) as unknown as HTMLCanvasElement["requestPointerLock"];
    f.click();
    if (action === "click") f.click();
    if (action === "modal") f.game.setUiModal(true);
    if (action === "V") f.game.toggleCarView();
    if (action === "exit") f.game.interact();
    if (action === "dispose") {
      f.game.ready = false;
      f.game.blur();
    }
    f.grant();
    f.released();
    assert.deepEqual(f.counts(), [0, 0]);
  }
});

test("refusing an airborne exit retains the pilot's look, landing exits upright even after a near-vertical view", () => {
  const f = fixture();
  f.click();
  f.move();
  Object.assign(f.game.actor.car, { flying: true });
  f.game.interact();
  assert.equal(f.game.actor.vehicle, true);
  assert.equal(f.document.pointerLockElement, f.canvas);
  assert.deepEqual(f.idleFrame(), [-0.3, 0.1]);
  Object.assign(f.game, { camera: { getForwardRay: () => ({ direction: new Vector3(-1e-8, -1, 0) }) } });
  Object.assign(f.game.actor.car, { flying: false, speed: -0.02 });
  f.game.interact();
  assert.equal(f.game.footFirstPerson, true);
  assert.equal(f.game.yaw, 0.4);
  assert.ok(Math.abs(f.game.pitch) < 0.1);
  f.released();
});

test("denied, unsupported and legacy lock failures preserve right drag, picking outside and a fresh retry", async () => {
  for (const failure of ["promise", "legacy", "unsupported"]) {
    const f = fixture();
    const original = f.canvas.requestPointerLock;
    f.canvas.requestPointerLock = failure === "promise"
      ? () => Promise.reject(new Error("denied"))
      : failure === "legacy"
        ? () => { f.document.dispatchEvent(new Event("pointerlockerror")); return Promise.resolve(); }
        : () => { throw new Error("unsupported"); };
    f.click();
    await Promise.resolve();
    f.document.dispatchEvent(new Event("pointerlockerror"));
    f.released();
    assert.equal(f.canvas.dataset.pointerMode, "drag-fallback");
    assert.deepEqual(f.counts(), [0, 1]);
    const right = f.pointer(2);
    f.down(right);
    f.game.pointerMove(f.pointer(2, "mouse", 1, 170, 90));
    assert.deepEqual(f.idleFrame(), [-0.3, 0.1]);
    f.game.pointerUp(right);
    f.released();
    f.canvas.requestPointerLock = original;
    f.click();
    assert.equal(f.document.pointerLockElement, f.canvas);
    f.game.toggleCarView();
    f.released();
    f.click();
    assert.deepEqual(f.picks, [[70, 40]]);
  }
});

test("touch drag does not lock or pick, another finger cannot hijack it, walking lock still picks the centre", () => {
  const f = fixture();
  const touch = f.pointer(0, "touch", 3);
  f.down(touch);
  assert.equal(touch.defaultPrevented, true);
  f.game.pointerMove(f.pointer(0, "touch", 3, 170, 90));
  assert.ok(f.captures.has(3));
  f.game.pointerMove(f.pointer(0, "touch", 4, 500, 300));
  f.game.pointerUp(f.pointer(0, "touch", 4));
  assert.ok(f.captures.has(3));
  assert.deepEqual(f.idleFrame(), [-0.3, 0.1]);
  f.game.pointerCancel(touch);
  f.released();
  assert.deepEqual(f.picks, []);
  assert.deepEqual(f.counts(), [0, 0]);
  f.game.interact();
  f.click();
  assert.deepEqual(f.picks, [[410, 320]]);
  f.move();
  assert.ok(Math.abs(f.game.yaw - 0.1) < 1e-10);
  f.game.blur();
  f.released();
});
