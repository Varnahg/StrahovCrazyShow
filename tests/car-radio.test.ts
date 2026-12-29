import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setLocale } from "../client/i18n";
import { carRadio, CarRadio } from "../client/audio/car-radio";
import { CarRadioControls } from "../client/audio/radio-controls";

const sample = (name = "solo.wav") => new File(["test"], name, { type: "audio/wav" });

function setup(t: test.TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Audio");
  const elements: Output[] = [];
  class Output {
    volume = 1;
    src = "";
    paused = false;
    loads = 0;
    onended?: () => void;
    onerror?: () => void;
    pending = {} as { resolve(): void; reject(error: Error): void };
    result = new Promise<void>((resolve, reject) => {
      this.pending.resolve = resolve;
      this.pending.reject = reject;
    });
    constructor() { elements.push(this); }
    play() { this.paused = false; return this.result; }
    pause() { this.paused = true; }
    removeAttribute(key: string) { assert.equal(key, "src"); this.src = ""; }
    load() { this.loads++; }
  }
  Object.defineProperty(globalThis, "Audio", { value: Output, configurable: true });
  const revoked: string[] = [];
  const original = URL.revokeObjectURL;
  t.mock.method(URL, "revokeObjectURL", (url: string) => { revoked.push(url); original(url); });
  const radio = new CarRadio(), owner = {};
  radio.attach(owner);
  radio.setBlocked(owner, false, false);
  t.after(() => {
    radio.detach(owner);
    if (descriptor) Object.defineProperty(globalThis, "Audio", descriptor);
    else Reflect.deleteProperty(globalThis, "Audio");
  });
  return { radio, owner, elements, revoked };
}

test("no player on foot, on entry, on stable frames or on selection alone", t => {
  const { radio, owner, elements } = setup(t);
  let updates = 0;
  const unsubscribe = radio.subscribe(() => updates++);
  radio.choose([sample()]);
  radio.play();
  assert.equal(updates, 0);
  for (let i = 0; i < 600; i++) radio.setVehicle(owner, "first");
  assert.equal(updates, 1);
  radio.choose([sample()]);
  assert.equal(elements.length, 0);
  radio.choose([sample("not-a-track.m3u8"), new File([], "empty.mp3")]);
  assert.equal(radio.snapshot().status, "error");
  radio.play();
  assert.equal(elements.length, 0);
  unsubscribe();
});

test("exit or changing cars revokes a pending local source and ignores late completion", async t => {
  const { radio, owner, elements, revoked } = setup(t);
  for (const next of [undefined, "second"]) {
    radio.setVehicle(owner, "first");
    radio.choose([sample()]);
    radio.play();
    const audio = elements.at(-1)!;
    const source = audio.src;
    assert.match(source, /^blob:/);
    radio.setVehicle(owner, next);
    assert.equal(audio.paused, true);
    assert.equal(audio.loads, 1);
    assert.equal(audio.src, "");
    assert.equal(revoked.at(-1), source);
    audio.pending.resolve();
    await Promise.resolve();
    assert.equal(radio.snapshot().files.length, 0);
    assert.equal(radio.snapshot().status, "off");
  }
  assert.equal(revoked.length, 2);
});

test("one track at a time, clamps independent gain, preserves it on pause and releases at the end", async t => {
  const { radio, owner, elements, revoked } = setup(t);
  radio.setVehicle(owner, "first");
  radio.choose([sample("1.wav"), sample("2.wav")]);
  radio.setVolume(9);
  radio.play();
  radio.play();
  const first = elements[0];
  assert.equal(elements.length, 1);
  assert.equal(first.volume, 1);
  radio.setVolume(.21);
  radio.setVolume(NaN);
  assert.equal(first.volume, .21);
  first.pending.resolve();
  await Promise.resolve();
  assert.equal(radio.snapshot().status, "playing");
  radio.setBlocked(owner, true, false);
  assert.equal(first.paused, true);
  radio.setBlocked(owner, false, true);
  radio.play();
  assert.equal(first.paused, true);
  radio.setBlocked(owner, false, false);
  assert.equal(radio.snapshot().status, "paused");
  radio.play();
  await Promise.resolve();
  first.onended!();
  assert.equal(first.src, "");
  const second = elements[1];
  assert.equal(second.volume, .21);
  assert.equal(radio.snapshot().index, 1);
  second.pending.resolve();
  await Promise.resolve();
  second.onended!();
  assert.equal(radio.snapshot().status, "off");
  assert.equal(revoked.length, 2);
});

test("late failures cannot affect a replacement, a real error cleans up and lets the user retry", async t => {
  const { radio, owner, elements, revoked } = setup(t);
  radio.setVehicle(owner, "first");
  radio.choose([sample(), sample("second.wav")]);
  radio.play();
  const stale = elements[0].onerror!;
  radio.select(1);
  elements[0].pending.reject(new Error("cancelled"));
  stale();
  await Promise.resolve();
  assert.equal(radio.snapshot().status, "starting");
  elements[1].pending.reject(new Error("invalid file"));
  await Promise.resolve();
  assert.equal(radio.snapshot().status, "error");
  assert.equal(revoked.length, 2);
  radio.play();
  const replacement = {};
  radio.attach(replacement);
  radio.setVehicle(replacement, "third");
  radio.detach(owner);
  assert.equal(radio.snapshot().vehicle, "third");
  assert.equal(revoked.length, 3);
  radio.detach(replacement);
});

test("CZ and EN controls appear only in the car, with six off-site links and no embedded player", () => {
  const owner = {};
  carRadio.attach(owner);
  const html = () => renderToStaticMarkup(createElement(CarRadioControls));
  try {
    assert.equal(html(), "");
    carRadio.setVehicle(owner, "car");
    carRadio.setBlocked(owner, false, false);
    for (const locale of ["cs", "en"] as const) {
      setLocale(locale);
      const markup = html();
      assert.match(markup, locale === "cs" ? /Hlasitost autorádia/ : /Car radio volume/);
      assert.match(markup, /type="file"/);
      assert.equal(markup.match(/<option /g)?.length, 6);
      assert.match(markup, /href="https:\/\/radiozurnal\.rozhlas\.cz\/"/);
      assert.match(markup, /target="_blank" rel="noopener noreferrer"/);
      assert.doesNotMatch(markup, /<iframe|<audio|<source|autoplay|\.stream\//i);
    }
    carRadio.choose([sample()]);
    assert.match(html(), /solo\.wav/);
    carRadio.setVehicle(owner, undefined);
    assert.equal(html(), "");
  } finally { carRadio.detach(owner); }
});
