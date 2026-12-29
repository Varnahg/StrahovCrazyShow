import { createHash } from "node:crypto";

const target = "/@babylonjs/core/Engines/WebGPU/webgpuCacheRenderPipeline.js";
const digest = "b4e84987f574f8f8f6fe273d03611533051b2b3d2ae62315606675bb0b3bbb9e";
const resize = "this.vertexBuffers.length = numVertexBuffers;";

export function vertexStateSource(source) {
  if (createHash("sha256").update(source).digest("hex") !== digest ||
      source.split(resize).length !== 2) {
    throw new Error("Unexpected Babylon 9.40.0 vertex state source");
  }
  // Indexované zápisy pole samy prodlouží. Kratší sada musí odstranit staré sloty.
  return source.replace(resize, "if (this.vertexBuffers.length !== numVertexBuffers) " + resize);
}

export function vertexStatePlugin() {
  let transformed = false;
  return {
    name: "strahov-vertex-state",
    apply: "build",
    enforce: "pre",
    transform(source, id) {
      if (!id.replaceAll("\\", "/").endsWith(target)) return;
      const code = vertexStateSource(source);
      transformed = true;
      return code;
    },
    buildEnd(error) {
      if (!error && !transformed) throw new Error("Missing Babylon vertex state module");
    },
  };
}
