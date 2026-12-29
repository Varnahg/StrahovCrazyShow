import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inputWorkerPlugin } from "./scripts/performance/input-worker-plugin.mjs";
import { pbrReusePlugin } from "./scripts/performance/pbr-reuse-plugin.mjs";
import { pbrReadyPlugin } from "./scripts/performance/pbr-ready-plugin.mjs";
import { pbrSurfacePlugin } from "./scripts/performance/pbr-surface-plugin.mjs";
import { pipelineTreePlugin } from "./scripts/performance/pipeline-tree-plugin.mjs";
import { uboWordsPlugin } from "./scripts/performance/ubo-words-plugin.mjs";
import { sceneFastPlugin } from "./scripts/performance/scene-fast-plugin.mjs";
import { sceneCommandPlugin } from "./scripts/performance/scene-command-plugin.mjs";
import { vertexStatePlugin } from "./scripts/performance/vertex-state-plugin.mjs";
import { farBandPlugin } from "./scripts/performance/far-band.mjs";
const releaseRenderer = process.env.STRAHOV_RELEASE_WEBGPU === "1";
function clientBuildId(command: string, mode: string) {
  // Vite resolves mode-specific files after loading this config. Match the
  // two public geometry switches here without hashing the rest of the file.
  const geometry = loadEnv(mode, process.cwd(), ["VITE_DORM_COPIES", "VITE_STOH_PLINTH"]);
  const env = {
    ...process.env,
    VITE_DORM_COPIES: geometry.VITE_DORM_COPIES,
    VITE_STOH_PLINTH: geometry.VITE_STOH_PLINTH,
  };
  if (command !== "build") Object.assign(env, {
    STRAHOV_FAR_BAND: "0", STRAHOV_PBR_SURFACE: "0", STRAHOV_PBR_READY: "0",
    STRAHOV_PIPE_TREE: "0", STRAHOV_UBO_WORDS: "0",
  });
  return execFileSync(process.execPath, [fileURLToPath(new URL("./scripts/build-identity.mjs", import.meta.url))], {
    encoding: "utf8", windowsHide: true, env,
  }).trim();
}
export default defineConfig(({ command, mode }) => ({
  define: { "import.meta.env.VITE_CLIENT_BUILD_ID": JSON.stringify(clientBuildId(command, mode)) },
  plugins: [
    react(),
    ...(process.env.STRAHOV_FAR_BAND === "1" ? [farBandPlugin()] : []),
    ...(process.env.STRAHOV_VERTEX_STATE === "1" ? [vertexStatePlugin()] : []),
    ...(command === "build" && process.env.STRAHOV_PIPE_TREE === "1" ? [pipelineTreePlugin()] : []),
    ...(command === "build" && process.env.STRAHOV_UBO_WORDS === "1" ? [uboWordsPlugin()] : []),
    ...(process.env.STRAHOV_INPUT_WORKER === "1" ? [inputWorkerPlugin()] : []),
    ...(releaseRenderer || process.env.STRAHOV_PBR_REUSE === "1" ? [pbrReusePlugin()] : []),
    ...(command === "build" && process.env.STRAHOV_PBR_READY === "1" ? [pbrReadyPlugin()] : []),
    ...(process.env.STRAHOV_PBR_SURFACE === "1" ? [pbrSurfacePlugin()] : []),
    ...(releaseRenderer || process.env.STRAHOV_FAST_SELECTION === "1" ? [sceneFastPlugin(releaseRenderer || process.env.STRAHOV_FAST_CARS === "1")] : []),
    ...(releaseRenderer || process.env.STRAHOV_FAST_DRAW === "1" ? [sceneCommandPlugin(releaseRenderer || process.env.STRAHOV_FAST_ORDER === "1",
      releaseRenderer || process.env.STRAHOV_FAST_WORLD === "1", releaseRenderer || process.env.STRAHOV_FAST_CARS === "1")] : []),
  ],
  optimizeDeps: {
    entries: ["index.html", "client/**/*.ts", "client/**/*.tsx"],
  },
  server: {
    // Reference downloads and audit snapshots contain their own tsconfig/index
    // files. Watching them forces unrelated live-game reloads during research.
    watch: {
      ignored: [
        "**/.cache/**",
        "**/docs/**",
        "**/assets/blender/**",
        // Reference/asset exports are explicitly reloaded after review. They
        // must not repeatedly interrupt an unrelated active multiplayer visit.
        "**/public/models/**",
        "**/assets/reference/**",
        "**/assets/derivative/**",
      ],
    },
    proxy: {
      // Keep the browser's local origin visible to the diagnostic collector.
      "/api": { target: "http://127.0.0.1:2567", changeOrigin: false },
      "/realtime": {
        target: "http://127.0.0.1:2567",
        ws: true,
        rewrite: (path) => path.replace(/^\/realtime/, ""),
      },
    },
  },
  build: {
    copyPublicDir: process.env.STRAHOV_DOCKER_COPY_PUBLIC !== "0",
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{
            name: "babylon",
            test: /node_modules[\\/]@babylonjs[\\/]/,
            priority: 20,
            entriesAware: false,
            includeDependenciesRecursively: true,
          }],
        },
      },
    },
  },
}));
