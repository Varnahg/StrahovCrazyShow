import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { prepareCadTransfer, transferPins } from "../scripts/prepare-cad-transfer.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const sourceText = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");

function fixture(t) {
  const temp = tmpdir();
  const root = mkdtempSync(join(temp, "strahov-cad-test-"));
  t.after(() => {
    assert.match(relative(temp, root), /^strahov-cad-test-[a-zA-Z0-9]+$/);
    rmSync(root, { recursive: true, force: true });
  });
  const source = join(root, "public");
  const output = join(root, "cad-transfer");
  const repairs = {}, exteriors = {};
  const files = transferPins().map(({ url }, index) => {
    const id = index < 2 ? "b01" : "b06";
    const raw = Buffer.alloc(512, 32);
    raw.write("glTF");
    raw.writeUInt32LE(2, 4);
    raw.writeUInt32LE(raw.length, 8);
    raw.writeUInt32LE(raw.length - 20, 12);
    raw.write("JSON", 16);
    raw.write(JSON.stringify({ asset: { version: "2.0", generator: "test-" + index } }), 20);
    const file = join(source, url.slice(1));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, raw);
    const pin = { bytes: raw.length, sha256: sha256(raw) };
    if (index % 2 === 0) repairs[id] = { ...pin, url };
    else exteriors[id] = pin;
    return { file, raw, url };
  });
  return { output, repairs, exteriors, files, run: () => prepareCadTransfer(source, output, repairs, exteriors) };
}

test("the two shipped catalogs select the four ordered CAD responses without query strings", () => {
  const pins = transferPins();
  assert.deepEqual(pins.map(p => p.url), [
    "/models/cad-buildings/key79/b01-surface-repair-20261114.glb", "/cad-budget/v1/b01.glb",
    "/models/cad-buildings/key79/b06-surface-repair-20261114.glb", "/cad-budget/v1/b06.glb",
  ]);
  assert.equal(pins.reduce((sum, pin) => sum + pin.bytes, 0), 95340824);
  assert.equal(new Set(pins.map(pin => pin.sha256)).size, 4);
});

test("manifest describes only four Brotli 4 files and every byte survives decoding", t => {
  const { output, files, run } = fixture(t);
  const manifest = run();
  assert.deepEqual(JSON.parse(readFileSync(join(output, "manifest.json"), "utf8")), manifest);
  assert.deepEqual(manifest, { version: 1, files: files.map(({ file, raw, url }) => {
    assert(readFileSync(file).equals(raw));
    const br = readFileSync(join(output, sha256(raw) + ".glb.br"));
    assert(br.equals(brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })));
    assert(brotliDecompressSync(br).equals(raw));
    return { url, sha256: sha256(raw), bytes: raw.length, brSha256: sha256(br), brBytes: br.length };
  }) });
  assert.deepEqual(readdirSync(output).sort(), ["manifest.json", ...files.map(f => sha256(f.raw) + ".glb.br")].sort());
  assert.throws(run, { code: "EEXIST" });
  assert.deepEqual(JSON.parse(readFileSync(join(output, "manifest.json"), "utf8")), manifest);
});

test("unsafe paths, missing pins, duplicate identities and invalid lengths fail before writing", t => {
  const { repairs, exteriors, output, run } = fixture(t);
  for (const url of ["/other.glb", "/models/cad-buildings/key79/b01-x/../x.glb", repairs.b01.url + "?v=1", repairs.b06.url]) {
    assert.throws(() => transferPins({ ...repairs, b01: { ...repairs.b01, url } }, exteriors));
  }
  assert.throws(() => transferPins(repairs, { b01: exteriors.b01 }));
  assert.throws(() => transferPins(repairs, { b01: exteriors.b06, b06: exteriors.b06 }), /Duplicate/);
  assert.throws(() => transferPins(repairs, { ...exteriors, b01: { ...exteriors.b01, bytes: 42.5 } }));
  exteriors.b06.sha256 = "A".repeat(64);
  assert.throws(run);
  assert(!existsSync(output));
});

for (const fault of ["absent", "pointer", "changed", "version", "length", "signature"]) {
  test("no complete manifest for a defective final file: " + fault, t => {
    const { output, files, exteriors, run } = fixture(t);
    const { file, raw } = files[3];
    if (fault === "absent") rmSync(file);
    else if (fault === "pointer") writeFileSync(file, "version https://git-lfs.github.com/spec/v1\n");
    else {
      if (fault === "changed") raw[200] ^= 1;
      if (fault === "version") raw.writeUInt32LE(1, 4);
      if (fault === "length") raw.writeUInt32LE(raw.length - 4, 8);
      if (fault === "signature") raw[0] = 0xff;
      if (fault !== "changed") exteriors.b06.sha256 = sha256(raw);
      writeFileSync(file, raw);
    }
    assert.throws(run);
    assert.equal(readdirSync(output).length, 3);
    assert(!existsSync(join(output, "manifest.json")));
  });
}

test("both game images copy one private variant layer without copying the raw assets into the packing stage", () => {
  const docker = sourceText("Dockerfile");
  const pi = sourceText("scripts/pi-deploy/release/Dockerfile.pi");
  const stage = (recipe, name) => {
    const content = recipe.split(/^FROM /m).find(text => text.split(/\r?\n/, 1)[0].endsWith(" AS " + name));
    assert(content, name);
    return content;
  };
  const packing = stage(docker, "cad-transfer");
  assert.doesNotMatch(packing, /^COPY .*public|\brw\b/m);
  for (const path of ["models/cad-buildings/key79", "cad-budget/v1"]) {
    assert(packing.includes("type=bind,source=public/" + path + ",target=/input-public/" + path));
  }
  assert(packing.includes("node scripts/prepare-cad-transfer.mjs /input-public /app/cad-transfer"));
  assert(stage(docker, "build").includes("node scripts/check-runtime-assets.mjs"));
  assert(stage(pi, "pi-game").includes("node /compiled/scripts/pi-deploy/release/compact.mjs"));
  for (const game of [stage(docker, "runtime"), stage(pi, "pi-game")]) {
    assert.equal(game.match(/^COPY --link --from=cad-transfer \/app\/cad-transfer\/ \/app\/cad-transfer\/$/gm)?.length, 1);
    assert.match(game, /^ENV STRAHOV_CAD_TRANSFER_DIR=\/app\/cad-transfer$/m);
    assert.match(game, /^USER node$/m);
  }
  for (const tools of [stage(docker, "rag-tools"), stage(pi, "pi-tools")]) assert.doesNotMatch(tools, /cad-transfer|STRAHOV_CAD/);
});
