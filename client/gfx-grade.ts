import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";

// Explicit local preview only. A grade follows the existing bloom chain,
// including when its owner temporarily disables post-processing or resizes.
export function previewGradeRequested(location?: Pick<Location, "hostname" | "search">) {
  if (!location || !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) return false;
  const query = new URLSearchParams(location.search);
  return ["gfxGrade", "speed60", "longSight", "horizonLod", "clearHorizon"].every(key => {
    const values = query.getAll(key);
    return values.length === 1 && values[0] === "1";
  });
}

const define = "CAMPUS_MIDTONE_V1";
let owner = 0;

// The input is already in display space. Keep the sky and custom materials in
// the same space. Do not apply a second gamma conversion, re-expose lights,
// modify alpha, or clamp HDR values. t*(1-t) vanishes outside [0.12,0.96].
export function gradeBloomMerge(type: string, code: string) {
  if (type !== "fragment") return code;
  const merge = "fragmentOutputs.color=vec4f(fragmentOutputs.color.rgb+(blurred.rgb*uniforms.bloomWeight),fragmentOutputs.color.a);";
  const at = code.indexOf(merge);
  // A changed producer must still render the original, ungraded image.
  if (at < 0 || code.lastIndexOf(merge) !== at) return code;
  return code.replace(merge, merge + `
    let campusTone = clamp((fragmentOutputs.color.rgb - vec3f(0.12)) / 0.84, vec3f(0.0), vec3f(1.0));
    let campusDelta = 0.72 * campusTone * (vec3f(1.0) - campusTone) * (campusTone - vec3f(0.375));
    fragmentOutputs.color = vec4f(fragmentOutputs.color.rgb + campusDelta, fragmentOutputs.color.a);
  `);
}

export function installPreviewGrade(post: PostProcess) {
  const name = `campus midtones ${++owner}`;
  post.name = name;
  PostProcess.RegisterShaderCodeProcessing(name, {
    defineCustomBindings: (_name, defines) => defines?.includes(define) ? defines
      : `${defines ?? ""}\n#define ${define}`,
    processCodeAfterIncludes: (_name, type, code) => gradeBloomMerge(type, code),
  });
  post.onDisposeObservable.addOnce(() => PostProcess.RegisterShaderCodeProcessing(name));
}
