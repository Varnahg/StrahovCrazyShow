import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Hash only explicit public build inputs, never private runtime state. */
export async function clientBuildIdentity(root = process.cwd()) {
  const dormCopies = process.env.VITE_DORM_COPIES === "1";
  const words = process.env.STRAHOV_UBO_WORDS === "1";
  const tree = process.env.STRAHOV_PIPE_TREE === "1";
  const ready = process.env.STRAHOV_PBR_READY === "1";
  const surface = process.env.STRAHOV_PBR_SURFACE === "1";
  if (ready && surface)
    throw new Error("Cannot combine STRAHOV_PBR_READY and STRAHOV_PBR_SURFACE");
  const names = [];
  async function walk(folder) {
    for (const entry of await readdir(join(root, folder), {
      withFileTypes: true,
    }).catch(() => [])) {
      const name = folder + "/" + entry.name;
      if (entry.isDirectory() && !entry.name.startsWith(".")) await walk(name);
      else if (
        entry.isFile() &&
        /\.(?:[cm]?[jt]sx?|css|json)$/.test(entry.name)
      )
        names.push(name);
    }
  }
  await walk("client");
  await walk("shared");
  if (process.env.STRAHOV_FAR_BAND === "1") names.push("scripts/performance/far-band.mjs");
  const digest = createHash("sha256");
  // Match shared/dorm-mode.ts without changing the existing off-mode digest.
  if (dormCopies) digest.update("VITE_DORM_COPIES=1\0");
  if (process.env.VITE_STOH_PLINTH === "1") digest.update("VITE_STOH_PLINTH=1\0");
  const includeRenderer = dormCopies || ready || tree || words;
  if (includeRenderer || surface) {
    const release = process.env.STRAHOV_RELEASE_WEBGPU === "1";
    if (words) names.push("scripts/performance/ubo-words-plugin.mjs");
    if (tree) names.push("scripts/performance/pipeline-tree-plugin.mjs");
    if (ready) names.push("scripts/performance/pbr-ready-plugin.mjs");
    if (surface) names.push("scripts/performance/pbr-surface-plugin.mjs");
    if (release || process.env.STRAHOV_PBR_REUSE === "1")
      names.push("scripts/performance/pbr-reuse-plugin.mjs");
    if (includeRenderer) {
      // Include the effective options passed to each Vite transform.
      const on = key => process.env["STRAHOV_" + key] === "1";
      const selection = release || on("FAST_SELECTION");
      const draw = release || on("FAST_DRAW");
      if (selection) names.push("scripts/performance/scene-fast-plugin.mjs");
      if (draw) names.push("scripts/performance/scene-command-plugin.mjs");
      if (on("VERTEX_STATE")) names.push("scripts/performance/vertex-state-plugin.mjs");
      if (on("INPUT_WORKER")) names.push("scripts/performance/input-worker-plugin.mjs");
      digest.update(JSON.stringify({
        cars: (selection || draw) && (release || on("FAST_CARS")),
        order: draw && (release || on("FAST_ORDER")),
        world: draw && (release || on("FAST_WORLD")),
      }));
    }
  }
  for (const name of [
    "index.html",
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.json",
    "vite.config.ts",
    "scripts/build-identity.mjs",
  ])
    if (
      await readFile(join(root, name)).then(
        () => true,
        () => false,
      )
    )
      names.push(name);
  for (const name of names.sort()) {
    const bytes = await readFile(join(root, name));
    digest
      .update(name + "\0" + bytes.length + "\0")
      .update(bytes)
      .update("\0");
  }
  return "sha256-" + digest.digest("hex");
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--root"))
    throw new Error("Usage: build-identity.mjs [--root PATH]");
  process.stdout.write(
    await clientBuildIdentity(args[1] ? resolve(args[1]) : process.cwd()),
  );
}
