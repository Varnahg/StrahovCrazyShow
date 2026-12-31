import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Scene } from "@babylonjs/core/scene";
import earcut from "earcut";
import { buildingRoofGeometry } from "../shared/building-roofs";
import { ALL_CAD_BUILDINGS, hasCadBuilding } from "../shared/cad-buildings";
import { cadLocalToWorld } from "../shared/cad-building-geometry";
import { entryForFacade, landmarkEdges, STADIUM_EAST_PAVILION, STADIUM_PLAN } from "../shared/landmark-reality";
import { buildingBaseHeight, groundHeight, TERRAIN } from "../shared/terrain";
import { BUILDINGS, buildingArchitecture } from "../shared/world";
import { architectureEdges } from "./architecture-reality";
import { blockSixTemplate, dormitoryWalls, type BlockSixTemplate, type Elevation } from "./block-six-template";
import { CLEAR_BLEND, HorizonAtlas, WORLD_EXTENT, clearFragment, flightFragment } from "./clear-horizon";
import { sightProfile } from "./render-options.mjs";
import { invalidateTreeDrawRange } from "./tree-draw-cache";
import { pragueRequested, preparePraguePreview } from "./prague-preview";

type Point = [number, number];
export const DISTANT_RANGE = 260;
const EXTENDED_RANGE = 340;
const LONG_FOG_END = 88;
// Keep the blend into the distant shell the same width in world metres.
const HORIZON_RISE = 0.04 * (DISTANT_RANGE - LONG_FOG_END) / (EXTENDED_RANGE - LONG_FOG_END);

/** One indexed surface in world metres. UV holds baked orientation shading
 * and relative wall height. The horizon tint follows the actual sky. */
export function distantGeometry(atlas?: HorizonAtlas) {
  return buildDistantGeometry(atlas).data;
}

// In the ordinary 475-door world B2–B5 and B7–B10 use B6 glazing on
// their own OSM footprint. Instancing splits long sides at solid piers.
// Those splits share one linear mapping, so keep one quad per real edge.
function dormPanels(template: BlockSixTemplate, points: Point[], id: string) {
  const edges = architectureEdges(points);
  const entry = edges.findIndex(e => entryForFacade(id, e.a, e.b));
  const plan = dormitoryWalls(template, edges, entry);
  if (!plan) return;
  const panels = new Map<Point, { face: Elevation; from: number; to: number }>();
  for (const {edge, face, from, to} of plan.walls) {
    if (!face) continue;
    const span = panels.get(edge.a);
    if (span) span.to = to;
    else panels.set(edge.a, { face, from, to });
  }
  return panels;
}

function buildDistantGeometry(atlas?: HorizonAtlas, textured = false, sharedDorms = false) {
  const positions: number[] = [], indices: number[] = [], uvs: number[] = [];
  let template: BlockSixTemplate | undefined;
  function vertex([x,z]: Point, y: number, shade: number, height: number) {
    positions.push(x,y,z);
    uvs.push(shade,height);
  }
  function shell(points: Point[], y: number, base: number, roof: number[] | null = earcut(points.flat()),
    block?: (typeof ALL_CAD_BUILDINGS)[number], dormId?: string) {
    const panels = dormId ? dormPanels(template ??= blockSixTemplate(), points, dormId) : undefined;
    if (roof) {
      const start = positions.length / 3;
      for (const point of points) vertex(point,y,.26,1);
      if (atlas) {
        if (textured) atlas.roof(points);
        else for (let i=0; i<points.length; i++) atlas.uvs.push(0,0);
      }
      for (const index of roof) indices.push(start + index);
    }
    for (const {a,b,nx,nz} of landmarkEdges(points)) {
      const i = positions.length / 3;
      const shade = .5 + .21 * nx - .14 * nz;
      // Extend the foundation into the coarse terrain. The upper outline
      // remains at the surveyed location, including on the stadium slope.
      const loA=Math.min(base,groundHeight(...a))-3, loB=Math.min(base,groundHeight(...b))-3;
      vertex(a,loA,shade,0);
      vertex(b,loB,shade,0);
      vertex(b,y,shade,1);
      vertex(a,y,shade,1);
      const span = panels?.get(a);
      if (atlas && span && template)
        atlas.dormWall(span.face,template[span.face],span.from,span.to,loA-base,loB-base);
      else if (atlas && block) atlas.wall(block,a,b,y,loA,loB);
      else atlas?.uvs.push(0,0,0,0,0,0,0,0);
      indices.push(i,i+1,i+2,i,i+2,i+3);
    }
  }
  let market: (typeof BUILDINGS)[number] | undefined;
  let passageCount = 0;
  for (const building of BUILDINGS) {
    if (hasCadBuilding(building.id)) continue;
    if (building.id === "7645350") {
      market = building;
      continue;
    }
    const base = buildingBaseHeight(building.points);
    const roof = buildingRoofGeometry(building,base);
    if (!roof) continue;
    const start = indices.length;
    const number = sharedDorms && building.height === 18 ? buildingArchitecture(building)?.block : undefined;
    const dormId = number && number >= 2 && number <= 10 && number !== 6 ? building.id : undefined;
    shell(roof.points,roof.y,base,roof.indices,undefined,dormId);
    if (building.id === "49379059") {
      // Above covered way 1194949915. Keep the vertex/atlas layout and all
      // other triangle order intact. A race skips just this short prefix.
      passageCount = indices.length - start;
      indices.unshift(...indices.splice(start));
    }
  }
  // Use the placed structural roof slabs, including stepped wings and
  // rooftop structures. The low B01 entrance covers aren't full buildings.
  for (const block of ALL_CAD_BUILDINGS) {
    const {site,placement}=block;
    for (const {partId,plane,loops} of site.supportSurfaces) {
      if (!partId.endsWith(":slab:roof") || plane.c < 2) continue;
      const points = loops[0].map(([x,z]): Point => {
        const p = cadLocalToWorld({x,y:plane.c,z},placement);
        return [p.x,p.z];
      });
      shell(points,placement.translation.y + plane.c,placement.translation.y,undefined,block);
    }
  }
  // The stadium bowl stays open. The pavilion and tower have their own
  // terrain datums, unlike the two stands on the common bowl foundation.
  const stadiumBase = buildingBaseHeight(STADIUM_PLAN.outer);
  shell(STADIUM_PLAN.outer,stadiumBase + STADIUM_PLAN.upperHeight,stadiumBase,null);
  const east = STADIUM_EAST_PAVILION;
  const eastBase = buildingBaseHeight(east.footprint);
  shell(east.footprint,eastBase + east.height,eastBase);
  for (const part of STADIUM_PLAN.parts) {
    if (!["480849464","480849466","456174850"].includes(part.osmId)) continue;
    const points = part.points as Point[];
    const base = part.osmId === "456174850" ? buildingBaseHeight(points) : stadiumBase;
    shell(points,base + part.height,base);
  }
  // Both profiles use only existing DMR samples. Clear views need the
  // smaller spacing for roads and slope changes. One draw for the layer.
  const {minX,maxX,minZ,maxZ,step}=TERRAIN.grid;
  const stride=step*(atlas ? 2 : 6);
  const columns=Math.ceil((maxX-minX)/stride)+1;
  const rows=Math.ceil((maxZ-minZ)/stride)+1;
  for(let row=0; row<rows; row++) {
    const z=Math.min(maxZ,minZ+row*stride);
    for(let col=0; col<columns; col++) {
      const x=Math.min(maxX,minX+col*stride);
      const i=positions.length/3;
      const h=groundHeight(x,z);
      const slope=atlas ? (groundHeight(x-stride,z)-h)/stride : 0;
      vertex([x,z],h,-1,atlas ? Math.min(1.09,Math.max(.82,.96+slope*.4)) : 0);
      atlas?.ground(x,z);
      if(row && col)indices.push(i-columns-1,i-1,i,i-columns-1,i,i-columns);
    }
  }
  // Campus exterior owns the shop roof in the near view. Its terrain
  // median includes the closing OSM point, but triangulation omits it.
  if (market) {
    const base = buildingBaseHeight(market.points);
    const points = market.points.slice();
    const first = points[0], last = points.at(-1)!;
    if (Math.hypot(first[0]-last[0],first[1]-last[1])<1e-6) points.pop();
    shell(points,base+market.height,base);
  }
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  if(atlas) {
    atlas.relief(data);
    atlas.trees(data);
    data.uvs2=atlas.uvs;
  }
  return {data, passageCount};
}

const passages = new WeakMap<Scene, {layers: Map<Mesh, number>; visits: number}>();

function drawFrom(mesh: Mesh, start: number) {
  const sub = mesh.subMeshes[0];
  const count = mesh.getTotalIndices() - start;
  invalidateTreeDrawRange(mesh, sub, start, count);
  // A partial submesh no longer inherits the global bounds from its mesh.
  if (sub.IsGlobal) sub.setBoundingInfo(mesh.getBoundingInfo());
  sub.indexStart = start;
  sub.indexCount = count;
}

/** Match the lifetime of the hidden near building without touching the
 * shared index buffer or adding a draw or a per-frame camera check. */
export function hideRacePassage(scene: Scene): () => void {
  const state = passages.get(scene);
  if (!state?.layers.size) return () => {};
  if (!state.visits) {
    for (const [mesh, count] of state.layers) drawFrom(mesh, count);
  }
  state.visits++;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (--state.visits === 0) {
      for (const mesh of state.layers.keys()) drawFrom(mesh, 0);
    }
  };
}

// Avoid clipping through any triangle that can contribute to the image.
// A vertex can affect *all* its incident triangles. Store a sphere containing
// their corners, and the squared distance at which the whole sphere lies
// four metres inside the fragment discard range. No per-camera CPU update.
function shellBounds(data: VertexData) {
  const p = Float32Array.from(data.positions!), uv = data.uvs!, indices = data.indices!;
  const lo = p.slice(), hi = p.slice();
  const bounds = new Float32Array(p.length / 3 * 4);
  function corners(visit: (owner: number, corner: number) => void) {
    for (let i = 0; i < indices.length; i += 3) {
      if (uv[indices[i] * 2] < 0) continue;
      for (let j = 0; j < 3; j++)
        for (let k = 0; k < 3; k++) visit(indices[i + j], indices[i + k]);
    }
  }
  corners((i, j) => {
    for (let k = 0; k < 3; k++) {
      const a = i * 3 + k, b = j * 3 + k;
      lo[a] = Math.min(lo[a], p[b]);
      hi[a] = Math.max(hi[a], p[b]);
    }
  });
  for (let i = 0; i < bounds.length / 4; i++) {
    if (uv[2 * i] < 0) continue;
    for (let k = 0; k < 3; k++)
      bounds[4 * i + k] = (lo[3 * i + k] + hi[3 * i + k]) * .5;
  }
  corners((i, j) => {
    const b = 4 * i, a = 3 * j;
    const r = Math.hypot(p[a] - bounds[b], p[a + 1] - bounds[b + 1], p[a + 2] - bounds[b + 2]);
    bounds[b + 3] = Math.max(bounds[b + 3], r);
  });
  for (let i = 0; i < bounds.length / 4; i++) {
    if (uv[2 * i] < 0) continue;
    bounds[4 * i + 3] = Math.max(0, CLEAR_BLEND.start - 4 - bounds[4 * i + 3]) ** 2;
  }
  return bounds;
}

const shellClip = `
  if (vertexInputs.uv.x >= 0.0) {
    let nearShell = (uniforms.worldView * vec4f(vertexInputs.shellBound.xyz, 1.0)).xyz;
    if (dot(nearShell, nearShell) < vertexInputs.shellBound.w) {
      vertexOutputs.position.z = -64.0;
    }
  }`;

// Keep x,y,w untouched for true perspective and interpolation across long
// walls. Only this layer bypasses clipping by the main camera's far plane.
const vertexSource = (clear:boolean, clip:boolean, textured:boolean) => `
attribute position: vec3f;
attribute uv: vec2f;${clear ? "\nattribute uv2: vec2f;\nvarying mapUV: vec2f;" : ""}
uniform worldView: mat4x4f;
uniform worldViewProjection: mat4x4f;${clip ? "\nattribute shellBound: vec4f;" : ""}
varying eyePoint: vec3f;${textured ? "\nvarying sitePoint: vec3f;" : ""}
varying surface: vec2f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  let worldPoint = vec4f(vertexInputs.position,1.0);
  vertexOutputs.eyePoint = (uniforms.worldView * worldPoint).xyz;${textured ? "\n  vertexOutputs.sitePoint = vertexInputs.position;" : ""}
  vertexOutputs.surface = vertexInputs.uv;${clear ? "\n  vertexOutputs.mapUV = vertexInputs.uv2;" : ""}
  vertexOutputs.position = uniforms.worldViewProjection * worldPoint;
  vertexOutputs.position.z = 0.99 * vertexOutputs.position.w;${clip ? shellClip : ""}
}`;

// Babylon fog measures radial distance, even at the edge of a wide view.
// Project the far layer into the last opaque metres along that same ray.
// The mapping is monotone and never places a surface ahead of nearby detail.
const fragmentSource = (rise: number) => `
varying eyePoint: vec3f;
varying surface: vec2f;
uniform projection: mat4x4f;
uniform horizon: vec3f;
uniform fogEnd: f32;
uniform farPlane: f32;
uniform extent: f32;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let eye = fragmentInputs.eyePoint;
  let d = length(eye);
  if (d <= uniforms.fogEnd || d >= uniforms.extent) { discard; }
  let t = (d - uniforms.fogEnd) / (uniforms.extent - uniforms.fogEnd);
  let radius = mix(uniforms.fogEnd, uniforms.farPlane - 0.1, t);
  let clip = uniforms.projection * vec4f(eye * (radius / d),1.0);
  fragmentOutputs.fragDepth = clip.z / clip.w;
  let fade = smoothstep(0.0, ${rise}, t) * (1.0 - smoothstep(0.42, 1.0, t));
  let ground = uniforms.horizon * vec3f(0.86,0.9,0.87);
  let shade = 0.39 + 0.55 * fragmentInputs.surface.x;
  let wall = uniforms.horizon * vec3f(1.05,1.0,0.96) * shade;
  let tint = mix(ground, wall, smoothstep(0.0,0.42,fragmentInputs.surface.y));
  fragmentOutputs.color = vec4f(mix(uniforms.horizon, tint, fade), 1.0);
}`;

function localOptions(location: Pick<Location, "hostname" | "search">) {
  if (["localhost", "127.0.0.1", "[::1]", "::1"].includes(location.hostname.toLowerCase()))
    return new URLSearchParams(location.search);
}

export function createDistantBuildings(scene: Scene, camera: Camera) {
  // NearView creates this layer for the WebGPU follow camera only. Move both
  // limits together before the shader captures them, keeping the car margin.
  const profile = sightProfile(globalThis.location);
  const horizon = profile === "horizon";
  const weather = profile === "campus";
  const textured = weather && scene.getEngine().isWebGPU && scene.activeCamera === camera && camera.name === "follow";
  const options = textured ? localOptions(globalThis.location) : undefined;
  const hazeTrial = options?.getAll("inkSky");
  const lightHaze = hazeTrial?.length === 1 && hazeTrial[0] === "1";
  // Match Game.instanceDormBlocks even when only the trees are instanced.
  const instances = options?.get("sceneInstances");
  const sharedDorms = textured && instances !== "off" && instances !== "trees";
  const clip = weather || profile === "clear-clip";
  const clear = clip || profile === "clear";
  if (profile !== "standard") {
    const margin = camera.maxZ - scene.fogEnd;
    camera.maxZ = LONG_FOG_END + margin;
    scene.fogStart = clear ? WORLD_EXTENT : horizon ? 64 : 52;
    scene.fogEnd = clear ? WORLD_EXTENT + 1 : LONG_FOG_END;
    // Like WebGL2, the regular game follows the interpolated weather.
    // Historical comparisons keep their fixed linear fog ranges.
    if (weather) scene.fogMode = Scene.FOGMODE_EXP;
  }
  const atlas=clear ? new HorizonAtlas() : undefined;
  const {data, passageCount}=buildDistantGeometry(atlas, textured, sharedDorms);
  const mesh = new Mesh("distant campus",scene);
  data.applyToMesh(mesh, !!atlas);
  if (clip) mesh.setVerticesData("shellBound", shellBounds(data), false, 4);
  const fragment = textured ? flightFragment(lightHaze)
    : clear ? clearFragment : fragmentSource(horizon ? HORIZON_RISE : 0.04);
  const material = new ShaderMaterial("distant campus tint",scene,{
    vertexSource:vertexSource(clear,clip,textured),fragmentSource:fragment,
  },{
    shaderLanguage:ShaderLanguage.WGSL,
    attributes:clip ? ["position","uv","uv2","shellBound"] : clear ? ["position","uv","uv2"] : ["position","uv"],
    ...(clear ? {samplers:textured ? ["campusMap","flightMap"] : ["campusMap"]} : {}),
    uniforms:["worldView","worldViewProjection","projection","horizon","fogEnd","farPlane","extent"],
  });
  material.backFaceCulling = false;
  // ShaderMaterial keeps this Color3 reference. ArtLighting updates it in place.
  material.setColor3("horizon",scene.fogColor).setFloat("fogEnd",clear ? CLEAR_BLEND.start : scene.fogEnd)
    .setFloat("farPlane",camera.maxZ).setFloat("extent",clear ? WORLD_EXTENT : horizon ? EXTENDED_RANGE : DISTANT_RANGE);
  const map=atlas?.texture(scene);
  if (map) material.setTexture("campusMap",map);
  const detail = textured ? atlas?.flightTexture(scene) : undefined;
  if (detail) material.setTexture("flightMap",detail);
  mesh.material = material;
  mesh.applyFog = weather;
  mesh.isPickable = false;
  mesh.metadata = { shadowCaster:false, depthCaster:false };
  if (atlas) {
    mesh.metadata.clearHorizon=atlas.stats;
    atlas.crowns.bind(mesh);
  }
  if (detail) mesh.metadata.flightSurfaces = true;
  if (detail && pragueRequested(globalThis.location))
    preparePraguePreview(mesh, material);
  if (atlas?.dormStats.panels) mesh.metadata.dormPanels = atlas.dormStats.panels;
  if (clip) mesh.metadata.horizonClip = true;
  if (lightHaze) mesh.metadata.inkSky = true;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.freezeWorldMatrix();
  const state = passages.get(scene) ?? {layers: new Map<Mesh, number>(), visits: 0};
  if (passageCount) {
    if (state.visits) drawFrom(mesh, passageCount);
    state.layers.set(mesh, passageCount);
    passages.set(scene, state);
  }
  const before = scene.onBeforeCameraRenderObservable.add(active => {
    mesh.isVisible = active === camera && !active.outputRenderTarget && !scene._isInIntermediateRendering();
  });
  mesh.onDisposeObservable.addOnce(() => {
    state.layers.delete(mesh);
    scene.onBeforeCameraRenderObservable.remove(before);
    material.dispose();
    map?.dispose();
    detail?.dispose();
  });
  return mesh;
}
