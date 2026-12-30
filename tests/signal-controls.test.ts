import test from "node:test";
import assert from "node:assert/strict";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { movementFromKeys } from "../shared/controls";
import { SignalControls, SignalPointer } from "../client/signal/controls";
import { SignalAmbience } from "../client/signal/ambience";
import { getAudioSettings, setAudioSettings } from "../client/audio/settings";
import { SignalSession } from "../client/signal/session";
import type { SignalCommand, SignalFrame } from "../shared/signal/contract";

test("right-handed view projects A left and D right during a full turn", () => {
  const c = new SignalControls();
  const viewport = new Viewport(0, 0, 1280, 720);
  const projection = Matrix.PerspectiveFovRH(1.08, 16 / 9, .053, 240);
  for (let i = 0; i < 32; i++) {
    c.look(2 * Math.PI / (32 * .0028), 0);
    const target = new Vector3(Math.sin(c.yaw) * 5, 0, Math.cos(c.yaw) * 5);
    const view = Matrix.LookAtRH(Vector3.Zero(), target, Vector3.Up()).multiply(projection);
    for (const [code, sign] of [["KeyA", -1], ["KeyD", 1]] as const) {
      c.hold(code, true);
      const cmd = c.read(0, true)!;
      const { x, z } = movementFromKeys(cmd.forward, cmd.right, cmd.yaw);
      const screen = Vector3.Project(target.add(new Vector3(x, 0, z)), Matrix.Identity(), view, viewport);
      assert.ok((screen.x - 640) * sign > 10);
      c.hold(code, false);
    }
  }
  c.look(10, -20);
  assert.ok(c.yaw < 0 && c.pitch > 0);
  c.look(0, 100000);
  assert.ok(c.pitch < 0 && c.pitch > -Math.PI / 2);
});

test("input cadence follows held axes, changes and idle gaze without render-frequency sends", () => {
  for (const fps of [50, 60, 75, 90, 120, 144, 240]) {
    const c = new SignalControls();
    c.hold("KeyW", true);
    c.hold("ShiftRight", true);
    let moves = 0;
    for (let i = 0; i < fps; i++) {
      const input = c.read(i * 1000 / fps);
      if (input) {
        assert.equal(input.forward, 1);
        assert.equal(input.sprint, true);
        moves++;
      }
    }
    assert.ok(moves >= 20 && moves <= 25, fps + " FPS produced " + moves);
    c.hold("KeyS", true);
    c.hold("KeyD", true);
    c.hold("ArrowLeft", true);
    c.toggleLight();
    assert.deepEqual(c.read(1000, true), {
      forward: 0, right: 0, sprint: true, yaw: 0, pitch: 0, light: false,
    });
    c.clear();
    assert.equal(c.read(1010), undefined);
    assert.equal(c.read(1040)?.sprint, false);
    assert.equal(c.read(1189), undefined);
    assert.equal(c.read(1190)?.forward, 0);
    c.look(5, 2);
    assert.equal(c.read(1230)?.yaw, c.yaw);
  }
});

function surface() {
  const win = new EventTarget();
  let requests = 0, exits = 0, captured: number | null = null, focus = true;
  const doc = Object.assign(new EventTarget(), {
    defaultView: win, hidden: false, hasFocus: () => focus,
    pointerLockElement: null as EventTarget | null,
    exitPointerLock() { exits++; doc.pointerLockElement = null; doc.dispatchEvent(new Event("pointerlockchange")); },
  });
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: doc, dataset: {}, focus() {},
    setPointerCapture(id: number) { captured = id; },
    hasPointerCapture(id: number) { return captured === id; },
    releasePointerCapture() { captured = null; },
    requestPointerLock() { requests++; },
  });
  const mouse = (type: string, attrs = {}) => !canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }),
    { pointerId: 1, pointerType: "mouse", clientX: 100, clientY: 100, button: 0, ...attrs }));
  const key = (code: string, repeat = false, type = "keydown") => !win.dispatchEvent(
    Object.assign(new Event(type, { cancelable: true }), { code, repeat }));
  const lock = () => { doc.pointerLockElement = canvas; doc.dispatchEvent(new Event("pointerlockchange")); };
  const blur = () => { focus = false; win.dispatchEvent(new Event("blur")); };
  const show = () => { focus = true; win.dispatchEvent(new Event("focus")); };
  return { canvas: canvas as unknown as HTMLCanvasElement, doc, mouse, key, lock, blur, show,
    totals: () => [requests, exits, captured] };
}

test("drag and click lock are distinct, and a late browser lock is released after disposal", () => {
  const f = surface(), c = new SignalControls();
  let unavailable = 0;
  const pointer = new SignalPointer(f.canvas, c, () => true, () => {}, () => {}, () => unavailable++);
  assert.ok(f.mouse("pointerdown"));
  f.mouse("pointermove", { pointerId: 2, clientX: 300 });
  assert.equal(c.yaw, 0);
  f.mouse("pointermove", { clientX: 120, clientY: 80 });
  f.mouse("pointerup");
  assert.ok(c.yaw < 0 && c.pitch > 0);
  assert.deepEqual(f.totals(), [0, 0, null]);
  const click = () => { f.mouse("pointerdown"); f.mouse("pointerup"); };
  click();
  f.doc.dispatchEvent(new Event("pointerlockerror"));
  assert.equal(unavailable, 1);
  click();
  f.lock();
  const before = c.yaw;
  f.doc.dispatchEvent(Object.assign(new Event("mousemove"), { movementX: 15, movementY: -10 }));
  assert.ok(c.yaw < before);
  pointer.cancel();
  assert.deepEqual(f.totals(), [2, 1, null]);
  click();
  pointer.dispose();
  f.lock();
  assert.deepEqual(f.totals(), [3, 2, null]);
  assert.ok(!f.mouse("pointerdown"));
});

test("keyboard and pointer are scoped to a running, focused, living player", async () => {
  const f = surface(), sent: SignalCommand[] = [];
  let eye: unknown[] = [];
  const session = new SignalSession(cmd => { sent.push(cmd); return true; }, () => {}, () => {},
    async () => () => ({
      render(_frame, slot, _dt, yaw, pitch, light) { eye = [slot, yaw, pitch, light]; },
      dispose() {},
    }));
  const me = { slot: 0, name: "Já", x: 0, z: 0, yaw: 0, pitch: 0, alive: true, light: true, stamina: 1, noise: 0 };
  const frame: SignalFrame = {
    heat: 3, tick: 0, phase: "lobby", host: 0, mapIndex: 0, elapsedMs: 0, collected: 0,
    players: [me, { ...me, slot: 1 }], collector: { x: 0, z: 9, yaw: 0, frozen: false },
  };
  const publish = (changes: Partial<SignalFrame>) =>
    session.receive({ type: "frame", frame: { ...frame, ...changes }, you: 0 });
  const render = () => session.render({} as Parameters<SignalSession["render"]>[0], f.canvas, .016);
  session.join();
  publish({});
  render();
  await new Promise(resolve => setImmediate(resolve));
  render();
  assert.ok(!f.key("KeyW"));
  publish({ phase: "running" });
  assert.ok(f.key("KeyW") && f.key("ShiftLeft") && f.key("KeyF") && f.key("KeyF", true));
  render();
  assert.deepEqual(sent.at(-1), { type: "move", heat: 3, seq: 1, forward: 1, right: 0,
    yaw: 0, pitch: 0, sprint: true, light: false });
  f.mouse("pointerdown");
  f.mouse("pointerup");
  f.lock();
  f.blur();
  assert.deepEqual(f.totals(), [1, 1, null]);
  const neutral = sent.at(-1);
  assert.ok(neutral?.type === "move" && !neutral.forward && !neutral.sprint);
  assert.ok(!f.key("KeyD"));
  f.show();
  assert.ok(f.key("Escape"));
  assert.ok(session.snapshot()?.menu);
  assert.ok(!f.key("KeyW"));
  session.toggleMenu();
  f.mouse("pointerdown");
  f.mouse("pointerup");
  f.lock();
  publish({ phase: "running", players: [{ ...me, alive: false }, { ...frame.players[1], yaw: -.7, pitch: .3 }] });
  assert.deepEqual(f.totals(), [2, 2, null]);
  assert.ok(!f.key("KeyE") && !f.key("KeyW"));
  const stopped = sent.length;
  render();
  assert.deepEqual(eye, [1, -.7, .3, true]);
  assert.equal(session.snapshot()?.you, 0);
  session.close();
  assert.ok(!f.key("KeyF") && !f.mouse("pointerdown"));
  assert.equal(sent.length, stopped);
});

test("courtyard footsteps, breathing and knocks respect movement, gaze, mute and disposal", () => {
  const saved = getAudioSettings();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  let contexts = 0, loops = 0, bursts = 0, steps = 0, stops = 0, closes = 0;
  const pans: { value: number }[] = [];
  const parameter = { value: 0, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {} };
  const node = { connect: (to: unknown) => to, disconnect() {} };
  class Context {
    currentTime = 0;
    state = "running";
    constructor() { contexts++; }
    createGain() { return { ...node, gain: { ...parameter } }; }
    createBiquadFilter() { return { ...node, frequency: { ...parameter }, Q: { ...parameter } }; }
    createStereoPanner() {
      const pan = { value: 0 };
      pans.push(pan);
      return { ...node, pan };
    }
    createBuffer() { return { getChannelData: () => new Float32Array(65536) }; }
    createBufferSource() { return { ...node, loop: false,
      start(at?: number) {
        if (this.loop) loops++;
        else if (at === undefined) steps++;
        else bursts++;
      }, stop() { stops++; } }; }
    async close() { closes++; }
  }
  const audio = new SignalAmbience();
  const me = { slot: 0, name: "Já", x: 0, z: 0, yaw: 0, pitch: 0, alive: true, light: true, stamina: 1, noise: .8 };
  const frame: SignalFrame = {
    heat: 2, tick: 0, phase: "running", host: 0, mapIndex: 0, elapsedMs: 0, collected: 0,
    players: [me], collector: { x: -3, z: 1, yaw: 0, frozen: false },
  };
  const update = (distance = 0, paper = false) => {
    me.z += distance;
    frame.elapsedMs += 50;
    audio.update(frame, me, paper, frame.collector.frozen);
  };
  try {
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: Context });
    setAudioSettings({ muted: true });
    audio.unlock();
    assert.equal(contexts, 0);
    setAudioSettings({ muted: false, volume: .5 });
    update();
    assert.equal(contexts, 0);
    audio.unlock();
    audio.unlock();
    update();
    assert.equal(bursts, 2, "one two-layer breath");
    assert.ok(pans[0].value > 0, "source at negative X sounds to the right at zero yaw");
    for (let i = 0; i < 50; i++) update();
    assert.equal(steps, 0, "standing still or blocked against a wall");
    for (let i = 0; i < 16; i++) update(.17);
    assert.equal(steps, 2);
    assert.ok(pans[2].value * pans[3].value < 0, "alternating feet");
    update(8);
    update(0, true);
    assert.equal(steps, 2, "a position correction does not create footsteps");
    assert.equal(bursts, 4, "paper rustle");
    frame.collector.frozen = true;
    update();
    update();
    assert.equal(bursts, 6, "a single double knock on first sight");
    audio.muted = true;
    for (let i = 0; i < 10; i++) update(.29, true);
    audio.silence();
    audio.close();
    audio.close();
    assert.deepEqual([contexts, loops, bursts, steps, stops, closes], [1, 1, 6, 2, 1, 1]);
  } finally {
    setAudioSettings(saved);
    if (descriptor) Object.defineProperty(globalThis, "AudioContext", descriptor);
    else Reflect.deleteProperty(globalThis, "AudioContext");
  }
});
