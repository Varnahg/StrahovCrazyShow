import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { readTreeAssetBytes } from "../client/tree-asset-bytes";
import { TreeAssetLoader } from "../client/tree-asset-loader";
import type { TreeDetailReply, TreeDetailRequest } from "../client/tree-detail-worker";
import { planTreeInstances } from "../client/tree-instance-plan";
import { parseTreePilotManifest, type TreeAssetFile } from "../shared/tree-asset-types";
import { TREES } from "../shared/world";
import catalog from "../shared/data/assets/tree-quarter-rollout-20261113.json";

const bytes = Uint8Array.of(1, 2, 3, 4);
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const pin = { url: "/models/vegetation/seasonal-r6-far/bank.json", bytes: bytes.length, sha256: hash(bytes) };
const read = (file: TreeAssetFile, signal = new AbortController().signal) =>
  readTreeAssetBytes(file.url, file.bytes, file, signal, () => {});

function install(t: TestContext, key: "location" | "self", value: unknown) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, key);
  t.after(() => prior ? void Object.defineProperty(globalThis, key, prior) : void Reflect.deleteProperty(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, value });
}

test("all 59 verified bootstrap resources are reusable across scene owners in a complete HTTP cache model", async t => {
  install(t, "location", { protocol: "https:" });
  const cache = new Map<string, Uint8Array<ArrayBuffer>>();
  let misses = 0, hits = 0, requested = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    assert.equal(init.mode, "same-origin");
    assert.equal(init.cache, "force-cache");
    const [path, version] = url.split("?v=");
    assert.match(path, /^\/models\/vegetation\//);
    const found = cache.get(url);
    if (found) {
      hits++;
      return new Response(found);
    }
    const raw = Uint8Array.from(readFileSync("public" + path));
    assert.equal(version, hash(raw));
    cache.set(url, raw);
    misses++;
    requested += raw.length;
    return new Response(raw);
  });
  async function load() {
    const loader = new TreeAssetLoader();
    try {
      const manifest = parseTreePilotManifest(await loader.jsonAsset(catalog));
      const ids = new Map(manifest.placements.map(p => [p.sourceTreeId, p.prototypeCandidates[0]]));
      const get = (id: string) => manifest.prototypes[ids.get(id)!];
      const selected = [...planTreeInstances(TREES, get, 30).keys()].map(get);
      const banks = new Set(selected.flatMap(p => p.farCluster ? [p.farCluster.bankId] : []));
      for (const id of banks) await loader.jsonAsset(manifest.banks![id]);
      for (const prototype of selected) {
        await loader.asset(prototype.lods[2]);
        if (prototype.farCluster) await loader.asset(prototype.farCluster.placements);
      }
      assert.deepEqual(loader.stats, { requests: 59, bytesFetched: 14657019, pending: 0 });
    } finally { loader.dispose(); }
  }
  await load();
  assert.deepEqual([misses, hits, requested], [59, 0, 14657019]);
  await load();
  assert.deepEqual([misses, hits, requested], [59, 59, 14657019]);
});

test("one stale body triggers one shared repair and preserves the original digest across awaits", async t => {
  install(t, "location", { protocol: "http:" });
  const calls: RequestInit[] = [];
  const file = { ...pin };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, pin.url + "?v=" + pin.sha256);
    calls.push(init);
    return new Response(calls.length === 1 ? Uint8Array.of(9, 8, 7, 6) : bytes);
  });
  const loader = new TreeAssetLoader();
  t.after(() => loader.dispose());
  const first = loader.asset(file);
  assert.equal(first, loader.asset(file));
  file.sha256 = "f".repeat(64);
  assert.deepEqual(new Uint8Array(await first), bytes);
  assert.deepEqual(calls.map(c => c.cache), ["force-cache", "reload"]);
  assert(calls.every(c => c.signal === loader.signal));
  assert.deepEqual(loader.stats, { requests: 1, pending: 0, bytesFetched: 8 });
});

test("a truncated hit and corrupt repair do not retry indefinitely", async t => {
  install(t, "location", { protocol: "https:" });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response(calls === 1 ? bytes.slice(1) : new Uint8Array(4));
  });
  await assert.rejects(read(pin), /SHA-256 mismatch/);
  assert.equal(calls, 2);
});

test("cancellation, HTTP and transport failures and both budget guards never cause a new large transfer", async t => {
  install(t, "location", { protocol: "https:" });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    switch (++calls) {
      case 1: throw new TypeError("network failure");
      case 2: return new Response(null, { status: 503 });
      case 3: return new Response(bytes, { headers: { "content-length": "5" } });
      case 4: return new Response(new Uint8Array(5));
      case 5: return new Response(new Uint8Array(3));
      default: throw Error("unexpected retry");
    }
  });
  await assert.rejects(read(pin), /network failure/);
  await assert.rejects(read(pin), /HTTP 503/);
  await assert.rejects(read(pin), /budget/);
  await assert.rejects(read(pin), /budget/);
  const controller = new AbortController();
  await assert.rejects(readTreeAssetBytes(pin.url, 4, pin, controller.signal, () => controller.abort()), { name: "AbortError" });
  await assert.rejects(read(pin, controller.signal), { name: "AbortError" });
  assert.equal(calls, 5);
});

test("offline adapters, unpinned and other paths retain their original request contract", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.deepEqual(Object.keys(init), ["signal"]);
    calls.push(url);
    return new Response(bytes);
  });
  await read(pin);
  install(t, "location", { protocol: "https:" });
  const paths = ["/models/vegetation/runtime/far.glb", "/textures/trees/leaf.png",
    "https://example.com" + pin.url, pin.url + "?v=1", pin.url + "/../bank.json",
    "/models/vegetation/seasonal-geometry-20261111/quarter-20261113/catalog-packed-0000000000000000.json"];
  for (const url of paths) await read({ ...pin, url });
  const signal = new AbortController().signal;
  await readTreeAssetBytes(pin.url, 8, pin, signal, () => {});
  await readTreeAssetBytes(pin.url, 4, undefined, signal, () => {});
  await readTreeAssetBytes(pin.url, 4, { ...pin, url: paths[0] }, signal, () => {});
  assert.deepEqual(calls, [pin.url, ...paths, pin.url, pin.url, pin.url]);
});

test("detail worker uses the same pinned version and repairs a corrupt cache entry before transferring", async t => {
  install(t, "location", { protocol: "https:" });
  const file = { ...pin, url: "/models/vegetation/seasonal-geometry-20261111/quarter-20261113/catalog-x-lod0-" +
    pin.sha256.slice(0, 8) + ".glb" };
  const attempts: (RequestCache | undefined)[] = [];
  t.mock.method(globalThis, "fetch", async (target: string, init: RequestInit) => {
    assert.equal(target, file.url + "?v=" + file.sha256);
    attempts.push(init.cache);
    return new Response(attempts.length === 1 ? new Uint8Array(2) : bytes);
  });
  const replies: TreeDetailReply[] = [];
  const scope = {
    onmessage: undefined as ((event: { data: TreeDetailRequest }) => Promise<void>) | undefined,
    postMessage(data: TreeDetailReply, transfer: Transferable[]) { replies.push(structuredClone(data, { transfer })); },
  };
  install(t, "self", scope);
  await import("../client/tree-detail-worker");
  await scope.onmessage!({ data: { id: 8, file } });
  assert.deepEqual(attempts, ["force-cache", "reload"]);
  assert.deepEqual(replies, [{ id: 8, bytesFetched: 6, buffer: bytes.buffer }]);
});
