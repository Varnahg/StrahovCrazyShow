import { createHash } from "node:crypto";

const target = "/@babylonjs/core/Materials/PBR/pbrBaseMaterial.pure.js";
// Nativní 9.40.0 a tentýž modul za původním adaptérem světel a mlhy.
const allowed = new Set([
  "dd2eb06afb9e16767fa752d4dcd667c90dd7f6f1342dc7ee68e97c4a06ebb453",
  "222e27f4c4e24cc9028904d8470a90b8d899b066770b97738601f871de11d2e1",
]);

export function readySource(source, diagnostic = false) {
  if (!allowed.has(createHash("sha256").update(source).digest("hex")))
    throw Error("Neznámá implementace PBRBaseMaterial");
  const effect = source.indexOf("    _prepareEffect(mesh, renderingMesh, defines,");
  const changed = source.indexOf("                defines.markAsProcessed();", effect);
  const prepare = source.indexOf("    _prepareDefines(mesh, renderingMesh, defines,", changed);
  const lights = source.indexOf("PrepareDefinesForLights(scene, mesh, defines,", prepare);
  const prepass = source.indexOf("                PrepareDefinesForPrePass(scene, defines,", lights);
  const geometry = source.indexOf("MaterialHelperGeometryRendering.PrepareDefines(", prepass);
  const textures = source.indexOf("                if (defines._areTexturesDirty)",geometry);
  const live = source.indexOf("                // Values that need to be evaluated on every frame", textures);
  if (!(0 < effect && effect < changed && changed < prepare && prepare < lights &&
        lights < prepass && prepass < geometry && geometry < textures && textures < live))
    throw Error("Chybí očekávaná příprava efektu PBR");

  // Všechny virtuální metody zůstávají na původním místě. I samotný
  // isMetallicWorkflow může změnit příznaky. Kontrolovat je až po něm.
  const hot = `
                ${diagnostic ? "const probe=globalThis.scsReady; if (probe) probe.calls++;" : ""}
                if (engine.isWebGPU && !defines._areTexturesDirty &&
                    !defines._areMiscDirty && !defines._areImageProcessingDirty) {
                    ${diagnostic ? "if (probe) probe.hits++;" : ""}
                    defines.FORCENORMALFORWARD = this._forceNormalForward;
                    defines.RADIANCEOCCLUSION = this._useRadianceOcclusion;
                    defines.HORIZONOCCLUSION = this._useHorizonOcclusion;
                } else {
                    this._scsRefreshPbrSettings(mesh, renderingMesh, defines, scene, engine);
                }
`;
  // Tvorbu efektu vyvolá původní kontrola isDirty až PO živých callbackách.
  // Při změně se všechny argumenty předávají bez dalších dočasných objektů.
  const split = `                return this._scsCreatePbrEffect(mesh, renderingMesh, defines, onCompiled, onError);
            }
            _scsCreatePbrEffect(mesh, renderingMesh, defines, onCompiled, onError) {
`;
  const cold = `    _scsRefreshPbrSettings(mesh, renderingMesh, defines, scene, engine) {
${source.slice(textures, live)}            }
            `;
  return source.slice(0,changed) + split + source.slice(changed,prepare) + cold +
    source.slice(prepare,lights) + "if (defines._areLightsDirty) " +
    source.slice(lights,geometry) + "if (defines._arePrePassDirty) " +
    source.slice(geometry,textures) + hot + source.slice(live);
}

export function pbrReadyPlugin() {
  let found = false;
  return {
    name: "strahov-pbr-ready", apply: "build", enforce: "pre",
    buildStart() { found = false; },
    transform(source,id) {
      if (!id.replaceAll("\\","/").endsWith(target)) return;
      const code = readySource(source);
      found = true;
      return code;
    },
    buildEnd(error) {
      if (!error && !found) throw Error("Chybí modul Babylon PBRBaseMaterial");
    },
  };
}
