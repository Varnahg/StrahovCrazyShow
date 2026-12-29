import { test } from "node:test";
import assert from "node:assert/strict";
import { Minigames, type Activity } from "../server/minigames";
import { atRaceEntry, RACE_ENTRY } from "../shared/race/entry";
import type { Player } from "../shared/types";
import type { ActorState } from "../shared/netcode";

test("the pedestrian gate is circular and rejects other heights and invalid coordinates", () => {
  const { x, z, radius } = RACE_ENTRY;
  const p = { x, z, y: -3.2 };
  assert.ok(atRaceEntry({ ...p, x: x + radius }, -4));
  assert.ok(!atRaceEntry({ ...p, x: x + radius, z: z + .01 }, -4));
  assert.ok(!atRaceEntry({ ...p, y: p.y + 3 }, -4));
  assert.ok(!atRaceEntry({ ...p, z: NaN }, -4));
});

test("memberships route by connection and run each occupied world only once per tick", () => {
  const games = new Minigames<object>();
  const alice = {}, bob = {};
  const log: string[] = [];
  const activity: Activity = {
    join: id => id !== "full", drop: id => { log.push("drop:" + id); },
    step: () => { log.push("step"); }, dispose: () => { log.push("dispose"); },
    handle: id => { log.push("handle:" + id); },
  };
  const entry = (client: object, id: string, vehicle = false) => games.enter(client, activity,
    { id, nickname: id } as Player, { vehicle } as ActorState);
  games.step();
  assert.ok(!entry(alice, "full"));
  assert.ok(!entry(alice, "A", true));
  assert.ok(entry(alice, "A"));
  assert.ok(!entry(bob, "A"));
  assert.ok(entry(bob, "B"));
  assert.deepEqual(games.absent, [alice, bob]);
  games.step();
  games.handle("A", bob, {});
  games.handle("A", alice, {});
  assert.equal(games.take("A", bob), undefined);
  assert.equal(games.take("A", alice)?.player.id, "A");
  assert.equal(games.take("A", alice), undefined);
  games.step();
  games.take("B", bob, true);
  games.step();
  assert.equal(games.size, 0);
  assert.deepEqual(games.absent, []);
  entry(alice, "A");
  games.dispose();
  games.step();
  assert.deepEqual(log, ["step", "handle:A", "step", "drop:B", "dispose"]);
});
