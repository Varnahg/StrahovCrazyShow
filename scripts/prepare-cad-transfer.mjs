// Build-time only. Source GLBs are mounted read-only and remain the identity
// representation. Only this stage's four alternatives and manifest are copied.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const catalog = name => JSON.parse(readFileSync(new URL("../shared/data/assets/" + name, import.meta.url), "utf8"));

export function transferPins(
  repairs = catalog("cad-surface-repair-20261114.json"),
  exteriors = catalog("cad-budget-exteriors-20261213.json"),
) {
  const pins = [];
  for (const id of ["b01", "b06"]) {
    const repair = repairs[id];
    assert.match(repair.url, new RegExp("^/models/cad-buildings/key79/" + id + "-[a-z0-9-]+\\.glb$"));
    for (const [url, pin] of [[repair.url, repair], ["/cad-budget/v1/" + id + ".glb", exteriors[id]]]) {
      assert.match(pin.sha256, /^[a-f0-9]{64}$/, url);
      assert(Number.isSafeInteger(pin.bytes) && pin.bytes >= 12, "Invalid CAD length: " + url);
      pins.push({ url, sha256: pin.sha256, bytes: pin.bytes });
    }
  }
  assert.equal(new Set(pins.map(pin => pin.sha256)).size, 4, "Duplicate CAD source");
  return pins;
}

function pack(source, output, pin) {
  const file = join(source, pin.url.slice(1));
  const info = lstatSync(file);
  assert(info.isFile() && info.size === pin.bytes, "Invalid CAD file or length: " + pin.url);
  const raw = readFileSync(file);
  assert.equal(raw.length, pin.bytes, pin.url);
  assert.equal(raw.toString("latin1", 0, 4), "glTF", pin.url);
  assert.equal(raw.readUInt32LE(4), 2, pin.url);
  assert.equal(raw.readUInt32LE(8), pin.bytes, pin.url);
  assert.equal(sha256(raw), pin.sha256, pin.url);

  const encoded = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
  const path = join(output, pin.sha256 + ".glb.br");
  writeFileSync(path, encoded, { flag: "wx" });
  const stored = readFileSync(path);
  assert(stored.equals(encoded), "Changed Brotli output: " + pin.url);
  assert(brotliDecompressSync(stored, { maxOutputLength: pin.bytes }).equals(raw),
    "Brotli round trip failed: " + pin.url);
  return { ...pin, brSha256: sha256(stored), brBytes: stored.length };
}

export function prepareCadTransfer(source, output, repairs, exteriors) {
  const pins = transferPins(repairs, exteriors);
  // A fresh directory prevents stale entries or partial replacement. A failed
  // build never publishes a manifest. Process one model at a time.
  mkdirSync(output);
  const files = pins.map(pin => pack(source, output, pin));
  const manifest = { version: 1, files };
  writeFileSync(join(output, "manifest.json"), JSON.stringify(manifest) + "\n", { flag: "wx" });
  return manifest;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.equal(process.argv.length, 4, "Usage: node scripts/prepare-cad-transfer.mjs PUBLIC NEW_DIRECTORY");
  const { files } = prepareCadTransfer(process.argv[2], process.argv[3]);
  const sum = key => files.reduce((total, file) => total + file[key], 0);
  console.log("CAD Brotli 4: %d files verified, %d -> %d bytes", files.length, sum("bytes"), sum("brBytes"));
}
