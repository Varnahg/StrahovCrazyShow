import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("client identity hashes public inputs and ignores credentials, timestamps and server runtime", async () => {
  const root = await mkdtemp(join(tmpdir(), "feedback-build-"));
  const script = fileURLToPath(
    new URL("../scripts/build-identity.mjs", import.meta.url),
  );
  const identity = ({ copies = "", plinth = "", band = "0", surface = "0", reuse = "0", ready = "0", release = "0",
    selection = "0", cars = "0", draw = "0", order = "0", world = "0",
    tree = "0", words = "0", vertex = "0", worker = "0" } = {}) =>
    execFileSync(process.execPath, [script, "--root", root], {
      encoding: "utf8",
      windowsHide: true,
      stdio: "pipe",
      env: {
        ...process.env,
        VITE_DORM_COPIES: copies || undefined,
        VITE_STOH_PLINTH: plinth || undefined,
        STRAHOV_FAR_BAND: band,
        STRAHOV_PBR_SURFACE: surface,
        STRAHOV_PBR_READY: ready,
        STRAHOV_PIPE_TREE: tree,
        STRAHOV_UBO_WORDS: words,
        STRAHOV_RELEASE_WEBGPU: release,
        STRAHOV_FAST_SELECTION: selection,
        STRAHOV_FAST_CARS: cars,
        STRAHOV_FAST_DRAW: draw,
        STRAHOV_FAST_ORDER: order,
        STRAHOV_FAST_WORLD: world,
        STRAHOV_VERTEX_STATE: vertex,
        STRAHOV_INPUT_WORKER: worker,
        STRAHOV_PBR_REUSE: reuse,
      },
    });
  try {
    for (const name of ["client", "shared", "server", ".cache"])
      await mkdir(join(root, name));
    const source = join(root, "client/a.ts");
    await writeFile(source, "export const visible = 1;");
    await writeFile(join(root, "shared/world.ts"), "export const x = 1;");
    const original = identity();
    // Historical digest of just these two source files, without a mode marker.
    assert.equal(original, "sha256-38f9f1966a61c9ebb2fc5a4f7a49d2d142593b01d154b0fa3054c3fca4f3ec5c");
    assert.equal(identity({ copies: "0" }), original);
    assert.equal(identity({ copies: "true" }), original);
    const copies = identity({ copies: "1" });
    assert.notEqual(copies, original);
    assert.equal(identity({ plinth: "0" }), original);
    assert.equal(identity({ plinth: "true" }), original);
    assert.notEqual(identity({ plinth: "1" }), original);
    assert.notEqual(identity({ copies: "1", plinth: "1" }), copies);
    const config = new URL("../vite.config.ts", import.meta.url).href;
    const viaVite = (mode: string, plinth?: string) =>
      JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
        import configure from ${JSON.stringify(config)};
        process.chdir(${JSON.stringify(root)});
        const { define } = await configure({ command: "build", mode: ${JSON.stringify(mode)} });
        process.stdout.write(define["import.meta.env.VITE_CLIENT_BUILD_ID"]);
      `], {
        encoding: "utf8", windowsHide: true, stdio: "pipe",
        env: {
          ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("STRAHOV_"))),
          VITE_DORM_COPIES: undefined, VITE_STOH_PLINTH: plinth,
        },
      }));
    await writeFile(join(root, ".env.production"), "VITE_STOH_PLINTH=0\nVITE_DORM_COPIES=1\n");
    await writeFile(join(root, ".env.production.local"), "VITE_STOH_PLINTH=1\nPRIVATE_TEST_VALUE=ignore\n");
    assert.equal(viaVite("development"), original);
    assert.equal(viaVite("production"), identity({ copies: "1", plinth: "1" }));
    assert.equal(viaVite("production", "0"), copies);
    const plugins = join(root, "scripts/performance");
    await mkdir(plugins, { recursive: true });
    await writeFile(join(plugins, "pbr-surface-plugin.mjs"), "export const version = 1;");
    const surface = identity({ surface: "1" });
    await writeFile(join(plugins, "pbr-reuse-plugin.mjs"), "export const version = 1;");
    assert.notEqual(identity({ surface: "1", reuse: "1" }), surface);
    assert.notEqual(surface, original);
    assert.throws(() => identity({ ready: "1", surface: "1" }), /Cannot combine STRAHOV_PBR_READY and STRAHOV_PBR_SURFACE/);
    await writeFile(join(plugins, "pbr-ready-plugin.mjs"), "export const version = 1;");
    const ready = identity({ ready: "1" });
    const reused = identity({ ready: "1", reuse: "1" });
    await writeFile(join(plugins, "scene-fast-plugin.mjs"), "export const version = 1;");
    await writeFile(join(plugins, "scene-command-plugin.mjs"), "export const version = 1;");
    const released = identity({ ready: "1", release: "1" });
    const treePlugin = join(plugins, "pipeline-tree-plugin.mjs");
    await writeFile(treePlugin, "export const version = 1;");
    await writeFile(join(plugins, "vertex-state-plugin.mjs"), "export const version = 1;");
    await writeFile(join(plugins, "input-worker-plugin.mjs"), "export const version = 1;");
    const tree = identity({ tree: "1" });
    const treeRelease = identity({ tree: "1", release: "1" });
    const wordsPlugin = join(plugins, "ubo-words-plugin.mjs");
    await writeFile(wordsPlugin, "export const version = 1;");
    const words = identity({ words: "1" });
    const wordsRelease = identity({ words: "1", release: "1" });
    const combined = { tree: "1", ready: "1", release: "1" };
    const renderer = identity(combined);
    const rendererWithWords = identity({ ...combined, words: "1" });
    const copiedRelease = identity({ copies: "1", release: "1" });
    assert.notEqual(copiedRelease, identity({ release: "1" }));
    assert.equal(identity({ ...combined, words: "1", copies: "0" }), rendererWithWords);
    const variants = [
      original, surface, ready, reused, released, tree, treeRelease,
      copies, copiedRelease, identity({ ...combined, copies: "1" }),
      identity({ ...combined, words: "1", copies: "1" }),
      identity({ tree: "1", reuse: "1" }), identity({ tree: "1", ready: "1" }),
      identity({ tree: "1", surface: "1" }), identity({ tree: "1", vertex: "1" }),
      identity({ tree: "1", worker: "1" }), words, wordsRelease, renderer, rendererWithWords,
      identity({ words: "1", reuse: "1" }), identity({ words: "1", ready: "1" }),
      identity({ words: "1", surface: "1" }), identity({ words: "1", tree: "1" }),
      identity({ words: "1", vertex: "1" }), identity({ words: "1", worker: "1" }),
    ];
    assert.equal(new Set(variants).size, variants.length);
    for (const [flags, base, full] of [
      [{ copies: "1" }, copies, copiedRelease],
      [{ ready: "1" }, ready, released],
      [{ tree: "1" }, tree, treeRelease],
      [{ words: "1" }, words, wordsRelease],
    ] as const) {
      const select = identity({ ...flags, selection: "1" });
      assert.notEqual(select, base);
      assert.notEqual(identity({ ...flags, selection: "1", cars: "1" }), select);
      const draw = identity({ ...flags, draw: "1" });
      assert.notEqual(identity({ ...flags, draw: "1", order: "1" }), draw);
      assert.notEqual(identity({ ...flags, draw: "1", world: "1" }), draw);
      assert.equal(identity({ ...flags, cars: "1", order: "1", world: "1" }), base);
      assert.equal(identity({ ...flags, selection: "1", reuse: "1", draw: "1",
        cars: "1", world: "1", order: "1" }), full);
    }
    await writeFile(wordsPlugin, "export const version = 2;");
    assert.notEqual(identity({ ...combined, words: "1" }), rendererWithWords);
    assert.equal(identity(combined), renderer);
    await writeFile(treePlugin, "export const version = 2;");
    assert.notEqual(identity({ tree: "1", release: "1" }), treeRelease);
    assert.equal(identity({ ready: "1", release: "1" }), released);
    assert.equal(identity({ ready: "1", release: "1", reuse: "1" }), released);
    await writeFile(join(plugins, "scene-fast-plugin.mjs"), "export const version = 2;");
    assert.notEqual(identity({ ready: "1", release: "1" }), released);
    assert.equal(identity({ ready: "1", reuse: "1" }), reused);
    await writeFile(join(plugins, "pbr-reuse-plugin.mjs"), "export const version = 2;");
    assert.notEqual(identity({ ready: "1", reuse: "1" }), reused);
    assert.equal(identity({ ready: "1" }), ready);
    await writeFile(join(plugins, "pbr-ready-plugin.mjs"), "export const version = 2;");
    assert.notEqual(identity({ ready: "1" }), ready);
    assert.equal(identity({ surface: "1" }), surface);
    await writeFile(join(plugins, "pbr-surface-plugin.mjs"), "export const version = 2;");
    assert.notEqual(identity({ surface: "1" }), surface);
    await writeFile(join(plugins, "far-band.mjs"), "export const version = 1;");
    const variant = identity({ band: "1" });
    assert.notEqual(variant, original);
    await writeFile(join(plugins, "far-band.mjs"), "export const version = 2;");
    assert.notEqual(identity({ band: "1" }), variant);
    assert.equal(identity(), original);
    assert.match(original, /^sha256-[a-f0-9]{64}$/);
    assert.equal(identity(), original);
    await writeFile(
      join(root, ".cache/private.env"),
      "LINEAR_API_KEY=private-test-value",
    );
    await writeFile(join(root, "server/runtime.ts"), "private-server-input");
    await utimes(source, 10, 20);
    assert.equal(identity(), original);
    await writeFile(source, "export const visible = 2;");
    assert.notEqual(identity(), original);
    const second = identity();
    await writeFile(join(root, "client/a.css"), "canvas { color: red; }");
    assert.notEqual(identity(), second);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
