import assert from "node:assert/strict";
import test from "node:test";
import { readdir } from "node:fs/promises";
import { planSuites } from "../scripts/test-suites.mjs";

test("all keeps every existing test exactly once including mjs and new files", async () => {
  const files = await readdir(new URL("./", import.meta.url));
  const all = planSuites([...files, "future-game.test.ts", "autodev-future.test.ts"], "all");
  const expected = [...files, "future-game.test.ts", "autodev-future.test.ts"].filter(name => /\.test\.(ts|mjs)$/.test(name)).sort();
  assert.deepEqual(all.flatMap(suite => suite.files).sort(), expected);
  assert.ok(all[0].files.includes("wire-proxy-trace.test.mjs"));
  assert.ok(all[1].files.includes("autodev-external-acceptance.test.ts"));
  assert.equal(all[1].concurrency, 1);
});

test("performance has runtime coverage and no tooling fixtures", async () => {
  const files = await readdir(new URL("./", import.meta.url));
  const [suite] = planSuites(files, "performance");
  for (const required of ["tree-asset-loader.test.ts", "network-timeline.test.ts", "drive-render-profile.test.ts"])
    assert.ok(suite.files.includes(required));
  assert.ok(suite.files.every(name => !name.startsWith("autodev-") && name !== "agent-tasks.test.ts"));
  assert.throws(() => planSuites(files.filter(name => name !== "tree-asset-loader.test.ts"), "performance"), /Missing/);
  assert.throws(() => planSuites(files, "unknown"), /Expected/);
});
