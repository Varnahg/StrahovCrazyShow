import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { JoinTiming } from "../client/join-timing";
import { ProductionPlayback } from "../client/production-playback";
import { PLAYBACK_MAX_ADDITIONS, readPlaybackJoinTiming } from "../shared/production-playback";

test("the nearest arrivals bracket the first unrounded maximum after a replacement", () => {
  const joins = new JoinTiming();
  joins.record(0, 100, 1);
  joins.close(1, 0, 300.1, true);
  joins.record(300.1, 304, 3);
  joins.close(2, 300.1, 316, false);
  joins.close(3, 316, 332, false);
  joins.record(332, 332.99, 2);
  joins.record(332, 580, 5);
  joins.close(4, 332, 632.2, true);
  joins.close(5, 632.2, 648, false);
  joins.record(648, 649, 2);
  joins.close(6, 648, 664, false);
  joins.record(664, 665, 7);
  joins.close(7, 664, 680, false);
  assert.deepEqual(joins.take(7, 300), {
    additions: 20, maxIndex: 4, atMax: 7, firstMs: 0, beforeFrames: 2, afterFrames: 2,
  });
});

test("invalid arrivals cannot leave a partial count or seed the next predecessor", () => {
  for (const [at, count] of [[99, 2], [601, 2], [NaN, 2], [Infinity, 2], [149, 2],
    [170, -1], [170, 1.2], [170, NaN], [170, PLAYBACK_MAX_ADDITIONS]]) {
    const joins = new JoinTiming();
    joins.record(100, 150, 1);
    joins.record(100, at, count);
    joins.close(1, 100, 600, true);
    assert.equal(joins.take(1, 500), undefined);
    joins.close(1, 600, 800, true);
    assert.deepEqual(joins.take(1, 200), {
      additions: 0, maxIndex: 1, atMax: 0, firstMs: null, beforeFrames: null, afterFrames: null,
    });
  }
});

test("window totals, including a full burst, agree with a per-interval reference", () => {
  // A fixed small exhaustive model exercises the choice of maximum and both neighbours.
  for (let mask = 0; mask < 64; mask++) for (let peak = 0; peak < 6; peak++) {
    const joins = new JoinTiming();
    const added = Array.from({ length: 6 }, (_, index) => mask & (1 << index) ? 20 : 0);
    let start = 10;
    for (let index = 0; index < added.length; index++) {
      const end = start + (index === peak ? 14_920 : 16);
      if (added[index]) joins.record(start, start + 3, added[index]);
      joins.close(index + 1, start, end, index === 0 || index === peak);
      start = end;
    }
    const nearest = (values: number[]) => values.findIndex(Boolean) + 1 || null;
    const value = joins.take(6, 14_920);
    assert.deepEqual(value, {
      additions: added.reduce<number>((a, b) => a + b, 0), maxIndex: peak + 1, atMax: added[peak],
      firstMs: added[peak] ? 3 : null, beforeFrames: nearest(added.slice(0, peak).reverse()),
      afterFrames: nearest(added.slice(peak + 1)),
    });
    assert.deepEqual(readPlaybackJoinTiming(value, {
      v: 1, windowMs: 15_000, frames: 6, hitch100: 1, hitch500: 1, maxFrameMs: 14_920,
      rttSamples: 0, maxRttMs: 0, overlapSamples: 0, incompleteCoverageSamples: 0,
      timeouts: 0, lastServerTick: null, buildId: null,
    }), value);
  }
});

test("the actual UI subscriptions count replacements without leaking profiles or sending an extra probe", () => {
  // Use only the two actual subscription bodies, without a browser, a renderer or a socket.
  const ui = readFileSync(new URL("../client/ui.tsx", import.meta.url), "utf8");
  function section(start: string, end: string) {
    const from = ui.indexOf(start), to = ui.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return ui.slice(from, to);
  }
  const source = section("const playbackInView =", "useDialogFocus(") +
    section('callbacks.onMessage("presence"', 'callbacks.onMessage("race"');
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const kind of ["replacement", "profile", "duplicate", "bad-id", "missing-self", "guest", "hidden"]) {
    const p = new ProductionPlayback("demo", () => true);
    let now = 0;
    const sent: any[] = [];
    const original = [{id: "private-self"}, {id: "private-old"}];
    let receive!: (players: unknown[]) => void, send!: (request: object) => void;
    runInNewContext(compiled, {
      NetworkProbe: class {
        constructor(options: { send: typeof send }) { send = options.send; }
      },
      networkProbeRef: {}, performance: { now: () => now },
      modeRef: { current: kind === "guest" ? "guest" : "multi" },
      connectedRef: {current: true}, room: {current: {send(type: string, payload: unknown) {
        assert.equal(type, "networkProbe");
        sent.push(payload);
      }}},
      game: {current: {ready: true, productionPlayback: p, updatePlayers() {}}},
      document: {hidden: kind === "hidden"},
      callbacks: {onMessage(type: string, fn: typeof receive) { assert.equal(type, "presence"); receive = fn; }},
      playersById: {current: new Map(original.map(player => [player.id, player]))},
      playersRef: {current: original}, idRef: {current: original[0].id}, setPlayers() {},
    });
    p.frame(0, true);
    now = 130;
    const newcomer = { id: "private-new", nickname: "private-name" };
    if (kind === "profile") receive([original[0], {...original[1], nickname: "private-name"}]);
    else if (kind === "duplicate") receive([original[0], newcomer, newcomer]);
    else if (kind === "bad-id") receive([original[0], {id: ""}]);
    else if (kind === "missing-self") receive([newcomer]);
    else receive([original[0], newcomer]);
    p.frame(600, true);
    for (now = 616; now < 15_000; now += 16) p.frame(now, true);
    now = 15_000;
    p.frame(now, true);
    assert.equal(sent.length, 0);
    send({nonce: 4});
    assert.equal(sent.length, 1);
    assert.equal(sent[0].nonce, 4);
    assert.doesNotMatch(JSON.stringify(sent), /private/);
    if (kind === "guest" || kind === "hidden") {
      assert.deepEqual(Object.keys(sent[0]), ["nonce"]);
      continue;
    }
    assert.equal(sent[0].playback.maxFrameMs, 600);
    if (kind === "replacement") {
      assert.equal(sent[0].joinTiming.atMax, 1);
      assert.equal(sent[0].joinTiming.firstMs, 130);
    } else if (kind === "profile") assert.equal(sent[0].joinTiming.additions, 0);
    else assert.equal(sent[0].joinTiming, undefined, kind);
  }
});
