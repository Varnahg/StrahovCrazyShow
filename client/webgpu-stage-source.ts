// Babylon 9.40.0 emits the same material defines into both WGSL stages.
// Only touch the final text, after includes, plugin code and #if selection.
// The actual buffer format, vertex layout, effect and pipeline stay native.
const candidate = /\b(?:VERTEX_PULLING_INDEX_BUFFER_32BITS|NONUNIFORMSCALING|INSTANCES|SPECULARAA|ALPHABLEND|ALPHAFROMDIFFUSE|ALPHAFROMALBEDO|ALPHATEST|ALPHATESTVALUE|ALPHATEST_AFTERALLALPHACOMPUTATIONS|GAMMAALBEDO|ALBEDO|ALBEDODIRECTUV|BUMP|BUMPDIRECTUV|CLEARCOAT|CLEARCOAT_DEFAULTIOR|CLEARCOAT_REMAP_F0|CLEARCOAT_USE_ROUGHNESS_FROM_MAINTEXTURE)\b/g;
const declaration = /^const ([A-Z][A-Z_0-9]*) = (true|[0-9]|0\.[0-9]{1,3});\n/gm;

export function stageReuseRequested(location?: Pick<Location, "hostname" | "search">) {
  if (!location || !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) return false;
  const query = new URLSearchParams(location.search);
  const values = query.getAll("stageReuse");
  // The inventory verifies the original define table and prefix byte-for-byte.
  return values.length === 1 && values[0] === "1" &&
    !query.has("profileEnvironment") && !query.has("profileStartupCpu");
}

export function compactStage(code: string, type: string, defines?: string) {
  if (!defines || (type !== "vertex" && type !== "fragment") ||
      !(code.startsWith("//#define SHADER_NAME " + type + ":pbr\n") ||
        code.startsWith("//#define SHADER_NAME " + type + ":default\n")) ||
      defines.includes("USE_VERTEX_PULLING") || code.includes("USE_VERTEX_PULLING")) return;

  // A second token anywhere (even a comment, a shadow or another declaration)
  // is a reason to keep the value. Never match fragments of longer identifiers.
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const name of code.match(candidate) ?? []) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  const lines = defines.split("\n"), removed = new Set<number>();
  const comment = code.indexOf("/*");
  const source = code.replace(declaration, (line, name, value, offset) => {
    if (!seen.has(name) || repeated.has(name) || (comment >= 0 && offset > comment)) return line;
    const row = "#define " + name + (value === "true" ? "" : " " + value);
    const index = lines.indexOf(row);
    if (index < 0 || lines.lastIndexOf(row) !== index) return line;
    removed.add(index);
    return "";
  });
  if (removed.size) return { source, defines: lines.filter((_, i) => !removed.has(i)).join("\n") };
}

type FormatStage = (code: string, type: string, defines?: string) => string;
type Host = {
  _getWGSLShader?: FormatStage;
  onDisposeObservable: { addOnce(cleanup: () => void): unknown };
};

export function installStageReuse(engine: object, version: string) {
  const host = engine as Host;
  const original = host._getWGSLShader;
  if (version !== "9.40.0" || typeof original !== "function" ||
      Object.hasOwn(host, "_getWGSLShader") || !Object.isExtensible(host)) return;
  let active = false;
  function format(this: Host, code: string, type: string, defines?: string) {
    const stage = compactStage(code, type, defines);
    if (stage && !active) {
      active = true;
      performance.mark("strahov-stage-reuse");
    }
    return original!.call(this, stage?.source ?? code, type, stage?.defines ?? defines);
  }
  host._getWGSLShader = format;
  host.onDisposeObservable.addOnce(() => {
    if (host._getWGSLShader === format) delete host._getWGSLShader;
  });
}
