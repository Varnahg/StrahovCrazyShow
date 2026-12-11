import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseTreePilotManifest, type TreeAssetFile } from "../shared/tree-asset-types";
import { parseTreeClusterBank } from "../shared/tree-cluster-types";
import production from "../shared/data/assets/tree-quarter-rollout-20261113.json";

const directory = "/models/vegetation/seasonal-geometry-20261111/quarter-20261113/";
const original: TreeAssetFile = {
  url: directory + "catalog-reference-cards.json",
  bytes: 232808,
  sha256: "aa027d80a4036984f7ae310529146d3199edab78b23394abfe2081843f4ed567",
};
function pinned(file: TreeAssetFile) {
  const data = readFileSync(new URL("../public" + file.url, import.meta.url));
  assert.equal(data.length, file.bytes, file.url);
  assert.equal(createHash("sha256").update(data).digest("hex"), file.sha256, file.url);
  return data;
}

test("the production tree catalog uses six lossless maps and preserves the 110 source prototypes", () => {
  assert.equal(production.sha256, "395811c40a8da5f2a78e5cbd25970d74cb65ad940e96d01a895cde89eae47f52");
  assert.equal(production.url, directory + "catalog-packed-395811c40a8da5f2.json");
  const oldCatalog = JSON.parse(pinned(original).toString("utf8"));
  const newCatalog = JSON.parse(pinned(production).toString("utf8"));
  parseTreePilotManifest(newCatalog);
  assert.deepEqual({ ...newCatalog, banks: oldCatalog.banks }, oldCatalog);
  assert.deepEqual(Object.keys(newCatalog.banks).sort(), Object.keys(oldCatalog.banks).sort());
  assert.equal(Object.keys(newCatalog.prototypes).length, 110);
  const sources = new Map<string, TreeAssetFile>();
  const candidates = new Map<string, TreeAssetFile>();
  for (const [id, pin] of Object.entries<TreeAssetFile>(oldCatalog.banks)) {
    const newPin: TreeAssetFile = newCatalog.banks[id];
    if (!id.startsWith("quarter-")) {
      assert.deepEqual(newPin, pin);
      continue;
    }
    assert.ok(newPin.url.endsWith(newPin.sha256.slice(0, 16) + ".json"));
    const oldBank = JSON.parse(pinned(pin).toString("utf8"));
    const newBank = JSON.parse(pinned(newPin).toString("utf8"));
    assert.equal(parseTreeClusterBank(newBank).roughnessInOpacityAlpha, true);
    const { roughnessInOpacityAlpha, ...otherSettings } = newBank;
    assert.equal(roughnessInOpacityAlpha, true);
    assert.deepEqual(newBank.textures.opacity, newBank.textures.roughness);
    assert.deepEqual({ ...otherSettings, textures: oldBank.textures }, oldBank);
    assert.deepEqual(Object.keys(newBank.textures).sort(), Object.keys(oldBank.textures).sort());
    for (const [channel, source] of Object.entries<TreeAssetFile>(oldBank.textures)) {
      const target: TreeAssetFile = newBank.textures[channel];
      if (sources.has(source.url)) {
        assert.deepEqual(sources.get(source.url), source);
        assert.deepEqual(candidates.get(source.url), target);
        continue;
      }
      assert.ok(target.url.endsWith(target.sha256.slice(0, 16) + ".webp"));
      const png = pinned(source);
      const webp = pinned(target);
      assert.equal(png.toString("ascii", 12, 16), "IHDR");
      assert.equal(webp.toString("ascii", 8, 16), "WEBPVP8L");
      assert.equal(webp[20], 0x2f, "VP8L signature");
      const dimensions = webp.readUInt32LE(21);
      assert.equal((dimensions & 0x3fff) + 1, png.readUInt32BE(16));
      assert.equal(((dimensions >>> 14) & 0x3fff) + 1, png.readUInt32BE(20));
      sources.set(source.url, source);
      candidates.set(source.url, target);
    }
  }
  assert.equal(sources.size, 8);
  const uniqueFiles = new Map([...candidates.values()].map(file => [file.url, file]));
  assert.equal(uniqueFiles.size, 6);
  const total = (files: Map<string, TreeAssetFile>) => [...files.values()].reduce((sum, file) => sum + file.bytes, 0);
  assert.equal(total(sources), 3922134);
  assert.equal(total(uniqueFiles), 2821290);
  assert.ok(total(uniqueFiles) <= total(sources) * .8);
});
