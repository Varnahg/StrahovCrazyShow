import type { Camera } from "@babylonjs/core/Cameras/camera";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Scene } from "@babylonjs/core/scene";
import { TERRAIN } from "../shared/terrain";
import { HorizonAtlas } from "./clear-horizon";
import { pragueRequested, preparePraguePreview } from "./prague-preview";
import { sightProfile } from "./render-options.mjs";

// The native full-range camera owns the campus. Include only the apron and
// the measured ground outside it, never a second set of buildings or roads.
export function pragueRelief() {
  const data = new VertexData();
  data.positions = [];
  data.uvs = [];
  data.indices = [];
  new HorizonAtlas().relief(data);
  return data;
}

const vertexSource = `
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldView;
uniform mat4 worldViewProjection;
varying vec3 eye;
varying vec2 worldXZ;
varying float light;
void main() {
  vec4 p = vec4(position,1.);
  eye = (worldView * p).xyz;
  worldXZ = position.xz;
  light = uv.y;
  gl_Position = worldViewProjection * p;
  gl_Position.z = .99 * gl_Position.w;
}`;

const {minX,minZ,maxX,maxZ} = TERRAIN.grid;
// Keep native depth through 80% of the frustum, then place the background
// monotonically in its remainder. Weather still uses real, uncompressed metres.
export const pragueFragment = `
uniform vec3 horizon;
uniform mat4 projection;
uniform float farPlane;
uniform sampler2D pragueMap;
#ifdef FOG
uniform vec4 vFogInfos;
#endif
varying vec3 eye;
varying vec2 worldXZ;
varying float light;
void main() {
  vec2 p = worldXZ;
  vec2 dx = dFdx(p), dy = dFdy(p);
  float r = max(abs(p.x),abs(p.y));
  vec2 outerScale = vec2(.25,.5) / 10240.;
  vec2 innerScale = vec2(.25,.5) / 2048.;
  vec3 aerial;
  if (r >= 1880.) {
    aerial = textureGrad(pragueMap, vec2(.75,.5)+p*outerScale,dx*outerScale,dy*outerScale).rgb;
  } else {
    aerial = textureGrad(pragueMap,vec2(.25,.5)+p*innerScale,dx*innerScale,dy*innerScale).rgb;
    if (r > 1600.) {
      vec3 outer = textureGrad(pragueMap,vec2(.75,.5)+p*outerScale,dx*outerScale,dy*outerScale).rgb;
      aerial = mix(aerial,outer,smoothstep(1600.,1880.,r));
    }
  }
  vec2 edge = max(vec2(${minX}.,${minZ}.) - p,p - vec2(${maxX}.,${maxZ}.));
  float weight = smoothstep(0.,18.,max(edge.x,edge.y));
  vec3 tint = mix(vec3(.36,.44,.32),aerial,weight)*light;
#ifdef FOG
  tint = mix(tint,vec3(1.),1. - exp(-length(eye)*vFogInfos.w));
#endif
  float z = -eye.z;
  // Keep the outermost ring in front of the celestial discs. Their NDC
  // depth .999999 corresponds to .9999995 in WebGL's window coordinates.
  float start = farPlane * .8;
  float span = farPlane * .18;
  float depth = z <= start ? z : start + span * ((z - start)/(z - start + span));
  vec4 clip = projection * vec4(0.,0.,-depth,1.);
  gl_FragDepth = clamp(.5 + .5 * clip.z / clip.w,0.,.999999);
  gl_FragColor = vec4(horizon*tint,1.);
}`;

export function createPragueWebGL(scene: Scene, camera: Camera) {
  const engine = scene.getEngine();
  if (engine.isWebGPU || !("webGLVersion" in engine) || engine.webGLVersion !== 2 ||
      !scene.useRightHandedSystem || camera !== scene.activeCamera || camera.name !== "follow" ||
      !pragueRequested(globalThis.location) || sightProfile(globalThis.location) !== "campus" ||
      !engine.getCaps().highPrecisionShaderSupported || engine.getCaps().maxTextureSize < 2048 ||
      scene.fogMode !== Scene.FOGMODE_EXP || engine.useReverseDepthBuffer) return;
  const mesh = new Mesh("Prague outer relief",scene);
  pragueRelief().applyToMesh(mesh);
  const material = new ShaderMaterial("Prague outer photo",scene,{
    vertexSource, fragmentSource: "void main() { discard; }",
  },{
    attributes:["position","uv"], samplers:[],
    uniforms:["worldView","worldViewProjection","projection","horizon","farPlane"],
  });
  mesh.metadata={shadowCaster:false,depthCaster:false};
  material.backFaceCulling=false;
  material.setColor3("horizon",scene.fogColor).setFloat("farPlane",camera.maxZ);
  mesh.material=material;
  mesh.isPickable=false;
  mesh.alwaysSelectAsActiveMesh=true;
  mesh.freezeWorldMatrix();
  const before=scene.onBeforeCameraRenderObservable.add(active=>{
    mesh.isVisible=active===camera && !active.outputRenderTarget && !scene._isInIntermediateRendering();
  });
  mesh.onDisposeObservable.addOnce(()=>{
    scene.onBeforeCameraRenderObservable.remove(before);
    material.dispose();
  });
  const result=preparePraguePreview(mesh,material,undefined,()=>pragueFragment);
  void Promise.resolve(result).then(()=>{
    if (!mesh.isDisposed() && mesh.metadata.praguePreview?.state!=="photo") mesh.dispose();
  });
  return mesh;
}
