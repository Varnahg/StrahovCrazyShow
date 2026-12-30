import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { watchGameFullscreen, type FullscreenState } from "../client/fullscreen/controller";
import { setLocale } from "../client/i18n";

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void;
  const promise = new Promise<void>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

function fixture() {
  const states: FullscreenState[] = [], notices: string[] = [];
  let entries = 0, exits = 0, focuses = 0, resets = 0, resizes = 0;
  const doc = Object.assign(new EventTarget(), {
    defaultView: new EventTarget(),
    fullscreenEnabled: true,
    fullscreenElement: null as Element | null,
    async exitFullscreen() { exits++; change(null); },
  });
  const shell = {
    ownerDocument: doc,
    async requestFullscreen(options?: FullscreenOptions) {
      assert.equal(options?.navigationUI, "hide");
      entries++;
      change(shell);
    },
  } as unknown as HTMLElement;
  const change = (element: Element | null) => {
    doc.fullscreenElement = element;
    doc.dispatchEvent(new Event("fullscreenchange"));
  };
  const host = {
    ready: true, uiModal: false, graphicsApplying: false, respawnPending: false, terrainReview: null,
    canvas: { parentElement: shell, focus() { focuses++; } } as unknown as HTMLCanvasElement,
    blur() { resets++; }, resize() { resizes++; }, onNotice(message: string) { notices.push(message); },
  };
  const game = { current: host };
  const mount = () => {
    const control = watchGameFullscreen(shell, game, state => states.push(state));
    return { ...control, click: () => control.toggle({ isTrusted: true }) };
  };
  return { doc, shell, change, game, host, mount, states, notices,
    calls: () => ({ entries, exits, focuses, resets, resizes }) };
}

test("only trusted gestures on the live game shell can toggle, including after a native exit", async () => {
  const f = fixture();
  const control = f.mount();
  await control.toggle({ isTrusted: false });
  for (const key of ["uiModal", "graphicsApplying", "respawnPending"] as const) {
    f.host[key] = true;
    await control.click();
    f.host[key] = false;
  }
  f.host.ready = false;
  await control.click();
  f.host.ready = true;
  assert.deepEqual(f.calls(), { entries: 0, exits: 0, focuses: 0, resets: 0, resizes: 0 });
  const first = control.click();
  assert.equal(f.doc.fullscreenElement, f.shell, "request runs in the gesture");
  await first;
  f.change(null);
  f.change(null);
  await control.click();
  await control.click();
  assert.deepEqual(f.states, ["window", "fullscreen", "window", "fullscreen", "window"]);
  assert.deepEqual(f.calls(), { entries: 2, exits: 1, focuses: 3, resets: 5, resizes: 4 });
  control.dispose();
});

test("missing APIs, permissions policy and foreign fullscreen cannot be taken over", async () => {
  for (const missing of ["enabled", "request", "exit", "foreign"]) {
    const f = fixture();
    if (missing === "enabled") f.doc.fullscreenEnabled = false;
    if (missing === "request") Reflect.deleteProperty(f.shell, "requestFullscreen");
    if (missing === "exit") Reflect.deleteProperty(f.doc, "exitFullscreen");
    if (missing === "foreign") f.change({} as Element);
    const control = f.mount();
    await control.click();
    assert.deepEqual(f.states, [null]);
    control.dispose();
    assert.equal(f.calls().entries + f.calls().exits, 0);
  }
  const f = fixture();
  const control = f.mount();
  await control.click();
  const other = {} as Element;
  f.change(other);
  await control.click();
  control.dispose();
  assert.equal(f.doc.fullscreenElement, other);
  assert.equal(f.calls().exits, 0);
});

test("failed, cancelled and duplicate requests keep the game usable and allow a fresh attempt", async () => {
  const f = fixture();
  setLocale("cs");
  const control = f.mount();
  const request = f.shell.requestFullscreen;
  const gate = deferred();
  let requests = 0;
  f.shell.requestFullscreen = () => { requests++; return gate.promise; };
  const pending = control.click();
  await control.click();
  assert.equal(requests, 1);
  assert.ok(f.calls().focuses > 0, "input returns before the promise settles");
  gate.reject(new DOMException("cancel", "AbortError"));
  await pending;
  assert.deepEqual(f.notices, ["Celá obrazovka není dostupná."]);
  setLocale("en");
  f.shell.requestFullscreen = () => { throw new TypeError(); };
  await control.click();
  assert.equal(f.notices.at(-1), "Fullscreen is unavailable.");
  f.shell.requestFullscreen = async () => {};
  await control.click();
  f.shell.requestFullscreen = request;
  await control.click();
  const exit = f.doc.exitFullscreen;
  f.doc.exitFullscreen = async () => { throw new TypeError(); };
  await control.click();
  assert.equal(f.states.at(-1), "fullscreen");
  f.doc.exitFullscreen = exit;
  await control.click();
  assert.deepEqual(f.states, ["window", "fullscreen", "window"]);
  control.dispose();
});

test("a shell fullscreenerror permits retry before the original rejection, without duplicate notices", async () => {
  const f = fixture();
  const control = f.mount();
  const request = f.shell.requestFullscreen;
  const gate = deferred();
  f.shell.requestFullscreen = () => gate.promise;
  const pending = control.click();
  f.doc.dispatchEvent(new Event("fullscreenerror"));
  assert.equal(f.notices.length, 0, "ignore a different target");
  const event = new Event("fullscreenerror");
  Object.defineProperty(event, "target", { value: f.shell });
  f.doc.dispatchEvent(event);
  assert.equal(f.notices.length, 1);
  f.shell.requestFullscreen = request;
  await control.click();
  gate.reject(new TypeError());
  await pending;
  assert.equal(f.notices.length, 1);
  assert.equal(f.states.at(-1), "fullscreen");
  control.dispose();
});

test("stale promises cannot steal chat focus, resize a retired renderer or undo a newer transition", async () => {
  const f = fixture();
  const control = f.mount();
  const gate = deferred();
  f.shell.requestFullscreen = () => gate.promise;
  const pending = control.click();
  let resized = 0;
  f.game.current = { ...f.host, uiModal: true, resize() { resized++; } };
  f.change(f.shell);
  f.change(null);
  gate.reject(new TypeError());
  await pending;
  assert.deepEqual(f.notices, []);
  assert.equal(f.calls().focuses, 1);
  assert.equal(f.calls().resizes, 0);
  assert.equal(resized, 2);
  control.dispose();
});

test("teardown drops listeners, exits only the game and retires a late grant", async () => {
  for (const late of [false, true]) {
    const f = fixture();
    const control = f.mount();
    const gate = deferred();
    if (late) f.shell.requestFullscreen = () => gate.promise;
    const pending = control.click();
    control.dispose();
    if (late) f.change(f.shell);
    gate.resolve();
    await pending;
    assert.equal(f.calls().exits, 1);
    assert.equal(f.doc.fullscreenElement, null);
    assert.equal(getEventListeners(f.doc, "fullscreenchange").length, 0);
    assert.equal(getEventListeners(f.doc, "fullscreenerror").length, 0);
    assert.equal(getEventListeners(f.doc.defaultView, "keydown").length, 0);
    assert.equal(getEventListeners(f.doc.defaultView, "keyup").length, 0);
    assert.deepEqual(f.states, late ? ["window"] : ["window", "fullscreen"]);
    assert.deepEqual(f.notices, []);
  }
});

test("native Escape takes precedence over later game capture listeners only while our shell owns fullscreen", async () => {
  const f = fixture();
  const control = f.mount();
  const win = f.doc.defaultView;
  const received: string[] = [];
  for (const type of ["keydown", "keyup"]) win.addEventListener(type, event => {
    const code = (event as KeyboardEvent).code;
    received.push(code);
    if (code === "Escape") event.preventDefault();
  }, true);
  const press = (code: string, type = "keydown") => win.dispatchEvent(
    Object.assign(new Event(type, { cancelable: true }), { code }));
  await control.click();
  assert.ok(press("Escape") && press("Escape", "keyup"));
  assert.ok(press("F11") && press("KeyW"));
  assert.deepEqual(received, ["F11", "KeyW"]);
  f.change(null);
  assert.equal(press("Escape"), false);
  f.change({} as Element);
  assert.equal(press("Escape"), false);
  assert.deepEqual(received, ["F11", "KeyW", "Escape", "Escape"]);
  control.dispose();
});
