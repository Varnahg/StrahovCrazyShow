import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";
export type TreeWindState = { time: number; x: number; z: number };

const WGSL_VERTEX = Object.freeze({
  CUSTOM_VERTEX_UPDATE_POSITION: `
    #if defined(INSTANCES) && !defined(THIN_INSTANCES)
    let treeRoot = vertexInputs.world3.xz;
    let treeX = vertexInputs.world0.xz;
    let treeZ = vertexInputs.world2.xz;
    let treeScaleY = length(vertexInputs.world1.xyz);
    let treeWind = vec2f(dot(treeX,uniforms.cleanTreeWind.yz)/dot(treeX,treeX),dot(treeZ,uniforms.cleanTreeWind.yz)/dot(treeZ,treeZ));
    #else
    #ifdef WORLD_UBO
    let treeRoot = mesh.world[3].xz;
    #else
    let treeRoot = uniforms.world[3].xz;
    #endif
    let treeScaleY = 1.0;
    let treeWind = uniforms.cleanTreeWind.yz;
    #endif
    let treeGust = sin(uniforms.cleanTreeWind.x*.85+treeRoot.x*.07+treeRoot.y*.11)*.55+sin(uniforms.cleanTreeWind.x*1.9+treeRoot.x*.21)*.22;
    let treeY = positionUpdated.y*treeScaleY;
    let treeT = clamp((treeY-1.5)/8.5,0.0,1.0);
    let treeWeight = smoothstep(1.5,10.0,treeY);
    let treeOffset = treeWind*treeGust*.008;
    let treeShear = treeOffset*(6.0*treeT*(1.0-treeT)/8.5*treeScaleY);
    let treeDisplacement = treeOffset*treeWeight;
    positionUpdated = vec3f(positionUpdated.x+treeDisplacement.x,positionUpdated.y,positionUpdated.z+treeDisplacement.y);
    #ifdef NORMAL
    normalUpdated = normalize(vec3f(normalUpdated.x,normalUpdated.y-dot(treeShear,normalUpdated.xz),normalUpdated.z));
    #endif
    #ifdef TANGENT
    tangentUpdated = vec4f(normalize(vec3f(tangentUpdated.x+treeShear.x*tangentUpdated.y,tangentUpdated.y,tangentUpdated.z+treeShear.y*tangentUpdated.y)),tangentUpdated.w);
    #endif
  `,
});

/** This hook runs before instancesVertex. For upright, positively scaled
 * instances project world wind onto local X/Z and measure height in metres.
 * The derivative includes Y scale for the local normal and tangent shear. */
export class TreeWindPlugin extends MaterialPluginBase {
  constructor(
    material: PBRMaterial,
    private state: TreeWindState,
  ) {
    super(material, "StrahovCleanTreeWind", 220, { STRAHOV_TREE_WIND: true }, true, false);
    this.doNotSerialize = true;
    this.registerForExtraEvents = true;
    this._enable(true);
  }
  override getClassName() { return "TreeWindPlugin"; }
  override isCompatible(language: ShaderLanguage) {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }
  override getUniforms(language = ShaderLanguage.GLSL) {
    return {
      ubo: [{ name: "cleanTreeWind", size: 3, type: "vec3" }],
      vertex:
        language === ShaderLanguage.GLSL
          ? "uniform vec3 cleanTreeWind;"
          : undefined,
    };
  }
  override hardBindForSubMesh(
    buffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    _subMesh: SubMesh,
  ) {
    buffer.updateFloat3(
      "cleanTreeWind",
      this.state.time,
      this.state.x,
      this.state.z,
    );
  }
  override getCustomCode(type: string, language = ShaderLanguage.GLSL) {
    if (language === ShaderLanguage.WGSL)
      return type === "vertex" ? WGSL_VERTEX : null;
    if (type !== "vertex" || language !== ShaderLanguage.GLSL) return null;
    return {
      CUSTOM_VERTEX_UPDATE_POSITION: `
      #if defined(INSTANCES) && !defined(THIN_INSTANCES)
      vec2 treeRoot=world3.xz;
      float treeScaleY=length(world1.xyz);
      vec2 treeWind=vec2(dot(world0.xz,cleanTreeWind.yz)/dot(world0.xz,world0.xz),dot(world2.xz,cleanTreeWind.yz)/dot(world2.xz,world2.xz));
      #else
      vec2 treeRoot=world[3].xz;
      float treeScaleY=1.0;
      vec2 treeWind=cleanTreeWind.yz;
      #endif
      float treeGust=sin(cleanTreeWind.x*.85+treeRoot.x*.07+treeRoot.y*.11)*.55+sin(cleanTreeWind.x*1.9+treeRoot.x*.21)*.22;
      float treeY=positionUpdated.y*treeScaleY;
      float treeT=clamp((treeY-1.5)/8.5,0.0,1.0);
      float treeWeight=smoothstep(1.5,10.0,treeY);
      vec2 treeOffset=treeWind*treeGust*.008;
      vec2 treeShear=treeOffset*(6.0*treeT*(1.0-treeT)/8.5*treeScaleY);
      positionUpdated.xz+=treeOffset*treeWeight;
      #ifdef NORMAL
      normalUpdated=normalize(vec3(normalUpdated.x,normalUpdated.y-dot(treeShear,normalUpdated.xz),normalUpdated.z));
      #endif
      #ifdef TANGENT
      tangentUpdated.xyz=normalize(vec3(tangentUpdated.x+treeShear.x*tangentUpdated.y,tangentUpdated.y,tangentUpdated.z+treeShear.y*tangentUpdated.y));
      #endif
    `,
    };
  }
}
