import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import earcut from "earcut";
import { buildOutdoorWorldPlan } from "../../shared/outdoor-world";
import type { SignalMap } from "../../shared/signal/maps";
import { LAMP_PLACEMENTS, type StreetPolygon } from "../../shared/streets";
import {
  buildingBaseHeight, createTerrainTiles, groundNormal, REALITY_GROUND,
  type GroundBounds, type GroundPoint, type TerrainMeshData,
} from "../../shared/terrain";
import { BUILDINGS, blockNumber } from "../../shared/world";
import { buildArchitectureReality } from "../architecture-reality";
import { createOutdoorArtifacts } from "../outdoor-artifacts";
import { buildMappedStreetSurface, sourceStreetSurfaceGroups } from "../streets-renderer";
import { surfaceTexturePlan } from "../surface-pack";
import { applyTerrainData, buildingFoundationData } from "../terrain-renderer";
import { closedSix, entrances, nightFacades } from "./campus-materials";
import { campusTrees } from "./campus-trees";
import { paint, Parts } from "./materials";

/** Reuse the original DMR tiles and exact local breaklines. The main game's
 * terrainMeshData cuts open CAD basements here, but this scene has closed
 * OSM perimeters and no basement geometry to cover those openings. */
function ground(scene: Scene, bounds: GroundBounds) {
  const {minX,maxX,minZ,maxZ} = bounds;
  const tiles = createTerrainTiles([{
    x:(minX+maxX)/2, z:(minZ+maxZ)/2, w:maxX-minX, d:maxZ-minZ,
  }],bounds);
  const data: TerrainMeshData = {positions:[], indices:[], normals:[], uvs:[]};
  for (const tile of tiles) {
    const start = data.positions.length / 3;
    if (tile.mesh) {
      data.positions.push(...tile.mesh.positions);
      data.normals.push(...tile.mesh.normals);
      data.uvs.push(...tile.mesh.uvs);
      for (const i of tile.mesh.indices) data.indices.push(start+i);
      continue;
    }
    const {nrows,ncols,scale,translation,heights} = tile;
    for (let row=0; row<=nrows; row++) for (let col=0; col<=ncols; col++) {
      const x = translation.x + (col/ncols-.5)*scale.x;
      const z = translation.z + (row/nrows-.5)*scale.z;
      const normal = groundNormal(x,z);
      data.positions.push(x,heights[col*(nrows+1)+row],z);
      data.normals.push(normal.x,normal.y,normal.z);
      data.uvs.push(x/4,z/4);
      if (row<nrows && col<ncols) {
        const i = start + row*(ncols+1) + col, j = i+ncols+1;
        data.indices.push(i,i+1,j,j,i+1,j+1);
      }
    }
  }
  const mesh = new Mesh("signal:soil",scene);
  applyTerrainData(mesh,data);
  const mat = new StandardMaterial("signal:DMR grass",scene);
  mat.diffuseColor.set(.46,.51,.39);
  mat.specularColor.setAll(.014);
  mat.metadata = {surfaceKind:"grass",uvMetresPerRepeat:4};
  const plan = surfaceTexturePlan(mat.metadata);
  if (plan && typeof document !== "undefined") {
    const texture = new Texture(plan.family.channels.color.url,scene,false,false);
    texture.uScale = plan.uScale;
    texture.vScale = plan.vScale;
    texture.anisotropicFilteringLevel = 4;
    mat.diffuseTexture = texture;
    mat.diffuseColor.setAll(1);
  }
  mesh.material = mat;
  mesh.metadata = {source:"ČÚZK DMR 5G",shadowCaster:false};
}

/** Clip triangles, not whole concave street rings. This preserves holes and
 * disconnected paths when a single source polygon spans most of Strahov. */
function pavement(polygons: StreetPolygon[], bounds: GroundBounds) {
  const planes = [
    [0,bounds.minX,1], [0,bounds.maxX,-1], [1,bounds.minZ,1], [1,bounds.maxZ,-1],
  ];
  const result: StreetPolygon[] = [];
  for (const polygon of polygons) {
    if (planes.some(([k,v,s]) => polygon.outer.every(p => (p[k]-v)*s <= 0))) continue;
    if (planes.every(([k,v,s]) => polygon.outer.every(p => (p[k]-v)*s >= 0))) {
      result.push(polygon);
      continue;
    }
    const points = polygon.outer.slice(), holes: number[] = [];
    for (const ring of polygon.holes) {
      holes.push(points.length);
      points.push(...ring);
    }
    const indices = earcut(points.flat(),holes);
    for (let i=0; i<indices.length; i+=3) {
      let outer = [points[indices[i]],points[indices[i+1]],points[indices[i+2]]];
      for (const [k,v,s] of planes) {
        const input = outer;
        outer = [];
        for (let j=0; j<input.length; j++) {
          const a = input[j], b = input[(j+1)%input.length];
          const da = (a[k]-v)*s, db = (b[k]-v)*s;
          if (da>=0) outer.push(a);
          if (da*db<0) {
            const t = da/(da-db);
            outer.push([a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]);
          }
        }
        if (outer.length<3) break;
      }
      if (outer.length<3) continue;
      const area = Math.abs(outer.reduce((sum,p,j) => {
        const q = outer[(j+1)%outer.length];
        return sum + p[0]*q[1] - p[1]*q[0];
      },0))/2;
      if (area>1e-6) result.push({outer,holes:[],area});
    }
  }
  return result;
}

function streets(scene: Scene, bounds: GroundBounds) {
  for (const surface of sourceStreetSurfaceGroups()) {
    const polygons = pavement(surface.polygons,bounds);
    if (surface.material === "asphalt") {
      // IPR central court fills only. No synthetic parking grid or cars.
      for (const court of REALITY_GROUND.surfaces) {
        const fills = court.fills.map(fill => ({
          outer:fill.outer as GroundPoint[], holes:fill.holes as GroundPoint[][], area:0,
        }));
        polygons.push(...pavement(fills,bounds));
      }
    }
    if (!polygons.length) continue;
    const mesh = buildMappedStreetSurface({scene,lights:[]}, {material:surface.material,polygons});
    if (!mesh.getTotalIndices()) mesh.dispose();
  }
}

function buildings(scene: Scene, map: SignalMap) {
  const ids = new Set(map.buildings.map(b => b.id));
  const selected = BUILDINGS.filter(b => ids.has(b.id));
  const firstMaterial = scene.materials.length;
  const six = selected.find(b => blockNumber(b.name) === 6);
  // Authoring selection keeps OSM facades even if the primary game replaces
  // them with CAD copies. Resolve detail once for this small, fixed extent.
  const architecture = buildArchitectureReality({
    scene, buildings:selected.filter(b => b!==six), authoredDetail:"near",
    baseElevation:(_x,_z,b) => buildingBaseHeight(b.points),
  });
  architecture.update(map.origin,"high");
  for (const root of architecture.assetRoots) for (const mesh of root.getChildMeshes()) {
    if (!mesh.isEnabled()) {
      mesh.dispose();
      continue;
    }
    const name = mesh.material?.name ?? "";
    mesh.metadata.shadowCaster = !/frames|sill|wall sign/.test(name);
  }
  nightFacades(scene,firstMaterial);
  if (six) closedSix(scene,six);
  const foundation = new StandardMaterial("signal:foundation",scene);
  foundation.diffuseColor.set(.47,.49,.46);
  foundation.specularColor.setAll(.012);
  for (const b of selected) {
    const mesh = new Mesh("signal:foundation "+b.id,scene);
    applyTerrainData(mesh,buildingFoundationData(b.points,buildingBaseHeight(b.points)));
    mesh.material = foundation;
    mesh.metadata = {sourceId:b.id,buildingFoundation:true};
  }
  entrances(scene,selected);
}

function furniture(scene: Scene, map: SignalMap) {
  const ids = new Set(map.solids.filter(s => s.kind==="artifact").map(s => s.sourceId));
  if (ids.size) {
    const plan = buildOutdoorWorldPlan();
    const selected = createOutdoorArtifacts(scene,{
      ...plan,
      parts:plan.parts.filter(p => ids.has(p.artifactId)),
      artifacts:plan.artifacts.filter(a => ids.has(a.id)),
    });
    selected.update(map.origin.x,map.origin.z,"high");
  }
  // The lens is emissive only. Adding every municipal point light would
  // displace the torch from the four light slots on StandardMaterial.
  const poles = new Parts(), bulbs = new Parts(), lampIds: string[] = [];
  for (const lamp of LAMP_PLACEMENTS) {
    const {x,z,groundY:y,height:h,yaw} = lamp;
    if (Math.max(Math.abs(x-map.origin.x),Math.abs(z-map.origin.z)) > map.halfSize+25) continue;
    const color = lamp.modelStyle==="white-parking-pole" ? 0xd1d5cf : 0x555f5f;
    // STREET_COLLISIONS keeps the square pole and base on the world axes.
    poles.at(x,z);
    poles.box(0,y+h/2,0,.16,h,.16,color);
    poles.box(0,y+.09,0,.28,.18,.28,color);
    poles.at(x,z,yaw);
    poles.box(0,y+h-.08,.4,.1,.1,.8,color);
    poles.box(0,y+h-.08,.8,.35,.17,.72,color);
    bulbs.at(x,z,yaw).box(0,y+h-.175,.8,.29,.025,.63,0xffd692);
    lampIds.push(lamp.id);
  }
  if (poles.count) {
    poles.mesh(scene,"mapped lamps",paint(scene,"lamp poles",.055)).metadata = {lampIds};
    bulbs.mesh(scene,"mapped lamps glow",paint(scene,"lamp lenses",1));
  }
}

/** Static world-space exterior. The owner disposes the complete scene when
 * changing maps. Do not retain a camera, controller or a per-frame callback. */
export function buildSignalCampus(scene: Scene, map: SignalMap): void {
  const first = scene.meshes.length;
  const r = map.halfSize + 64, {x,z} = map.origin;
  const bounds = {minX:x-r,maxX:x+r,minZ:z-r,maxZ:z+r};
  ground(scene,bounds);
  streets(scene,bounds);
  buildings(scene,map);
  furniture(scene,map);
  campusTrees(scene,map);
  for (const mesh of scene.meshes.slice(first)) {
    mesh.isPickable = false;
    mesh.receiveShadows = !(mesh.material instanceof StandardMaterial && mesh.material.disableLighting);
    mesh.freezeWorldMatrix();
  }
}
