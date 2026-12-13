import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const performanceFiles = [
  "authority-buffer", "authority-trace", "client-recovery", "input-backlog", "input-timeline",
  "network-diagnostics", "network-input-buffer", "network-latency-recovery", "network-probe",
  "network-timeline", "network-transient-latency", "game-interpolation", "game-diagnostics",
  "game-diagnostics-projection", "render-health", "render-engine", "render-preferences",
  "render-maintenance", "render-quality-preparation", "stable-light-state", "gltf-light-budget",
  "drive-render-profile", "drive-street-light-slot", "drive-wire-socket", "scene-frame-metrics",
  "cad-interior-visibility", "webgpu-asphalt-ranges",
  "tree-asset-loader", "tree-season-geometry", "tree-season-material", "tree-streaming",
  "tree-cluster-streaming", "tree-effect-identity", "tree-bundle-parity",
  "session-diagnostics", "session-diagnostics-server",
].map(name => name + ".test.ts").concat(["wire-proxy-trace.test.mjs", "test-suites.test.mjs", "playtest-readiness.test.mjs"]);

export function planSuites(files, requested) {
  if (!["all", "game", "tooling", "performance"].includes(requested))
    throw new Error("Expected all, game, tooling or performance");
  const tests = files.filter(name => /\.test\.(?:ts|mjs)$/.test(name)).sort();
  const tooling = tests.filter(name => name === "agent-tasks.test.ts" || /^autodev-.*\.test\.(?:ts|mjs)$/.test(name));
  const toolingSet = new Set(tooling);
  const game = tests.filter(name => !toolingSet.has(name));
  if (requested === "performance") {
    const missing = performanceFiles.filter(name => !tests.includes(name));
    if (missing.length) throw new Error("Missing performance tests: " + missing.join(", "));
    return [{ name: requested, concurrency: 2, files: performanceFiles }];
  }
  const suites = [{ name: "game", concurrency: 2, files: game }, { name: "tooling", concurrency: 1, files: tooling }];
  return requested === "all" ? suites : suites.filter(suite => suite.name === requested);
}

export async function runSuites(requested, list = false) {
  const suites = planSuites(await readdir(resolve(projectRoot, "tests")), requested);
  if (list) {
    console.log(JSON.stringify(suites, null, 2));
    return 0;
  }
  let exitCode = 0;
  for (const suite of suites) {
    if (!suite.files.length) throw new Error("Empty suite: " + suite.name);
    const started = performance.now();
    console.log(`Running ${suite.name}: ${suite.files.length} files, concurrency ${suite.concurrency}`);
    const child = spawn(process.execPath, [
      "--import", "tsx", "--test", "--test-concurrency=" + suite.concurrency,
      ...suite.files.map(file => "tests/" + file),
    ], { cwd: projectRoot, stdio: "inherit", windowsHide: true });
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", code => resolve(code ?? 1));
    });
    console.log(`Finished ${suite.name} in ${((performance.now() - started) / 1000).toFixed(1)}s, exit ${code}`);
    if (code !== 0) exitCode = 1;
  }
  return exitCode;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [suite = "all", flag, ...extra] = process.argv.slice(2);
  if (extra.length || flag && flag !== "--list")
    throw new Error("Usage: node scripts/test-suites.mjs [all|game|performance|tooling] [--list]");
  process.exitCode = await runSuites(suite, flag === "--list");
}
