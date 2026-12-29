import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GameStats } from "../client/game";
import { DrivingHud, FootContext, chargingOnGround, hudFrame, signedKmh, jetState } from "../client/hud-driving";
import { HudSettingsPanel, defaultHud, hudAttributes, readHudSettings } from "../client/hud-settings";
import { setLocale } from "../client/i18n";
import { getAudioSettings, setAudioSettings } from "../client/audio/settings";
import { carRadio } from "../client/audio/car-radio";
import { driverIndicators } from "../client/game-signals";
import { VEHICLES } from "../shared/vehicle-models";

test("longitudinal speed stays signed until presentation and has no artificial vehicle cap", () => {
  for (const [speed, expected] of [[0, 0], [.2, 0], [-.2, 0], [-.21, -1], [10, 36],
    [-12.5, -45], [82.35, 296], [NaN, null], [Infinity, null]] as const)
    assert.equal(signedKmh(speed), expected);
});

test("walking shows only an identified floor or a nearby car", () => {
  setLocale("cs");
  const html = (zone: string, car?: string) => renderToStaticMarkup(createElement(FootContext, { zone, car }));
  assert.equal(html("outside"), "");
  assert.match(html("outside", "Golf"), /Golf/);
  assert.match(html("b10:p01"), /Blok 10 · 1\. podzemní podlaží/);
  assert.match(html("b06:n04"), /Blok 6 · 4\. nadzemní podlaží/);
  setLocale("en");
  assert.doesNotMatch(html("b05:n02"), /Blok|podlaží/);
});

test("jet thrust, coasting, recharge, depletion and incomplete or stale snapshots are distinct", () => {
  const car = { vehicle: true, flightAvailable: true, flying: false, jetCharge: .4, jetThrust: 0 };
  const climb = { ...car, jetThrust: .001, flying: true };
  const coast = { ...car, flying: true };
  assert.equal(jetState(climb, false), "thrust");
  assert.equal(jetState(coast, false), "coast");
  assert.equal(jetState({ ...coast, jetCharge: 0 }, false), "coast");
  assert.equal(jetState({ ...car, jetCharge: 0 }, false), "empty");
  assert.equal(jetState({ ...car, jetCharge: NaN }, false), "unknown");
  const recharge = { ...car, jetCharge: .5 };
  assert.equal(jetState(recharge, chargingOnGround(car, recharge)), "charging");
  assert.equal(jetState(car, chargingOnGround(recharge, car)), "ready");
  assert(!chargingOnGround(car, { ...recharge, flying: true }));
  assert(!chargingOnGround(car, { ...recharge, jetThrust: .5 }));
  assert(!chargingOnGround({ ...car, vehicle: false }, recharge));
  assert(!chargingOnGround({ ...car, flightAvailable: false }, recharge));
  assert(!chargingOnGround(car, { ...recharge, jetCharge: 1 }));
  const next = hudFrame(car as GameStats, recharge as GameStats);
  assert(next?.charging && !("charging" in recharge));
  const stale = { ...car, driveSuspended: true } as GameStats;
  assert.equal(hudFrame(car as GameStats, stale), stale);
  assert.equal(hudFrame(stale, recharge as GameStats), recharge);
  const foot = { vehicle: false, speed: 0 } as GameStats;
  assert.equal(hudFrame(next, foot), foot);
  assert.equal(hudFrame(next, null), null);
  assert.equal(hudFrame(null, recharge as GameStats), recharge);
});

test("the 4360 indicators gate the jet display by model and preserve the last unit of energy", () => {
  const car = { model: VEHICLES.roadster, jetCharge: 1 / 720, jetThrust: 0, flying: true };
  const state = driverIndicators(car, true);
  assert(state.flightAvailable && state.driverView);
  const render = (charge: number) => renderToStaticMarkup(createElement(DrivingHud, {
    kmh: 124, showDetails: false, jet: jetState({ ...state, vehicle: true }, false), charge,
  }));
  assert.match(render(state.jetCharge), />1 %</);
  assert.match(render(1 - state.jetCharge), />99 %</);
  assert.equal(driverIndicators({ ...car, model: VEHICLES.golf }, false).flightAvailable, false);
  assert.equal(driverIndicators(undefined, true).driverView, false);
});

test("readout keeps direction and jet energy in compact mode without narrating every sample", () => {
  for (const lang of ["cs", "en"] as const) {
    setLocale(lang);
    const driving = (kmh: number | null, full = false) => renderToStaticMarkup(createElement(DrivingHud, {
      kmh, name: "Tesla Roadster", showDetails: full, jet: "coast", charge: .365,
    }));
    const html = driving(-19);
    assert.match(html, /data-direction="reverse"/);
    assert.match(html, /<strong>19<\/strong>/);
    assert.match(html, /km\/h/);
    assert.match(html, lang === "cs" ? /Zpátečka/ : /Reverse/);
    assert.match(html, lang === "cs" ? /Let bez tahu/ : /Coasting/);
    assert.match(html, /37 %/);
    assert.doesNotMatch(html, /aria-live|role="status"|drive-model|drive-scale/);
    assert.match(driving(9), lang === "cs" ? /Vpřed/ : /Forward/);
    assert.match(driving(0), lang === "cs" ? /Stojí/ : /Stopped/);
    assert.match(driving(null), /—/);
    assert.match(driving(234, true), /Tesla Roadster/);
    const other = renderToStaticMarkup(createElement(DrivingHud, { kmh: 50, showDetails: true }));
    assert.doesNotMatch(other, /drive-jets/);
    const cockpit = renderToStaticMarkup(createElement(DrivingHud, {
      kmh: -32, cockpit: true, showDetails: true, jet: "charging", charge: .6,
    }));
    assert.doesNotMatch(cockpit, /drive-readout|drive-model|drive-scale/);
    assert.match(cockpit, /drive-sr/);
    assert.match(cockpit, /drive-jets/);
    assert.match(cockpit, /km\/h/);
    assert.doesNotMatch(renderToStaticMarkup(createElement(DrivingHud, {
      kmh: 30, cockpit: true, showDetails: true,
    })), /drive-hud/);
  }
});

test("HUD preferences reject corrupt storage, support zero opacity and keep a solid mode", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    let value = "not json";
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true, value: { getItem(key: string) { assert.equal(key, "strahov.hud.v1"); return value; } },
    });
    assert.deepEqual(readHudSettings(), defaultHud);
    value = '{"opacity":110,"details":0,"minimap":"false"}';
    assert.deepEqual(readHudSettings(), defaultHud);
    value = '{"opacity":0,"details":false,"minimap":false}';
    const minimal = readHudSettings();
    assert.deepEqual(minimal, { opacity: 0, details: false, minimap: false });
    assert.equal(hudAttributes(minimal)["data-hud-background"], "light");
    assert.equal(hudAttributes({ ...minimal, opacity: 100 })["data-hud-background"], "solid");
    assert.equal(hudAttributes(defaultHud)["data-hud-background"], "glass");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw Error("denied"); } });
    assert.deepEqual(readHudSettings(), defaultHud);
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("live panel shares the audio store, mute preserves gain, both languages stay accessible", () => {
  const old = getAudioSettings();
  try {
    setAudioSettings({ volume: .42, muted: true });
    for (const lang of ["cs", "en"] as const) {
      setLocale(lang);
      const html = renderToStaticMarkup(createElement(HudSettingsPanel, { settings: defaultHud, onChange() {} }));
      assert.match(html, lang === "cs" ? /Krytí pozadí HUD/ : /HUD background opacity/);
      assert.match(html, lang === "cs" ? /Ztlumit zvuk hry/ : /Mute game audio/);
      assert.match(html, /aria-valuetext="42 %"/);
      assert.equal((html.match(/type="range"/g) ?? []).length, 2);
      assert.equal((html.match(/checked=""/g) ?? []).length, 3);
      assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
    }
    assert.equal(setAudioSettings({ muted: false }).volume, .42);
  } finally {
    setAudioSettings(old);
  }
});

test("the vehicle-only radio follows game sound in the settings without autoplay", () => {
  const owner = {};
  const render = () => renderToStaticMarkup(createElement(HudSettingsPanel, {
    settings: defaultHud, onChange() {},
  }));
  const old = carRadio.snapshot().volume;
  carRadio.attach(owner);
  try {
    assert.doesNotMatch(render(), /data-car-radio/);
    carRadio.setVehicle(owner, "roadster");
    carRadio.setVolume(.24);
    for (const locale of ["cs", "en"] as const) {
      setLocale(locale);
      const html = render();
      assert(html.indexOf("data-car-radio") > html.indexOf(locale === "cs" ? "Zvuk hry" : "Game audio"));
      assert.match(html, locale === "cs" ? /Hlasitost autorádia/ : /Car radio volume/);
      assert.match(html, /aria-valuetext="24 %"/);
      assert.doesNotMatch(html, /<audio|<source|autoplay/i);
    }
    carRadio.setVehicle(owner, undefined);
    assert.doesNotMatch(render(), /data-car-radio/);
  } finally {
    carRadio.setVolume(old);
    carRadio.detach(owner);
  }
});
