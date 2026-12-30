import { test } from "node:test";
import assert from "node:assert/strict";
import { SIGNAL_HZ, SIGNAL_LIMIT, SIGNAL_PAGES } from "../shared/signal/contract";
import { SIGNAL_MAPS } from "../shared/signal/maps";

test("the night game has one unique bit per student note and a separate start per seeker", () => {
  assert.equal(SIGNAL_HZ, 60);
  assert.equal(SIGNAL_LIMIT, 3);
  assert.equal(SIGNAL_PAGES, 8);
  assert.equal(SIGNAL_MAPS.length, 3);
  for (const [index, map] of SIGNAL_MAPS.entries()) {
    assert.equal(map.id, index);
    assert.equal(new Set(map.spawns.map(p => [p.x,p.z].join("/"))).size, SIGNAL_LIMIT);
    assert.equal(map.notes.length, SIGNAL_PAGES);
    assert.equal(map.notes.reduce((mask, note) => mask | (1 << note.id), 0), 255);
    assert.equal(new Set(map.notes.map(n => n.text)).size, SIGNAL_PAGES);
  }
});
