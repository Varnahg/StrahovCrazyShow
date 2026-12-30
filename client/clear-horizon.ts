import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import type { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { cadWorldToLocal } from "../shared/cad-building-geometry";
import type { ALL_CAD_BUILDINGS } from "../shared/cad-buildings";
import { STREET_SURFACES } from "../shared/streets";
import { groundHeight, REALITY_GROUND, TERRAIN, TERRAIN_REFERENCE_BPV } from "../shared/terrain";
import { TERRAIN_COVERAGE, TREES } from "../shared/world";
import relief from "../shared/data/clearview-relief.json";
import {
  appendRoofUV, flightDeclarations, flightLookup, flightTint, type FlightPoint,
  MAP_PAD as PAD, MAP_WIDTH as SIZE, GROUND_END as groundEnd, mapX as texelX, mapZ as texelZ,
} from "./flight-surfaces";
import { createFlightTexture, groundSpans } from "./flight-atlas";
import type { Elevation, Panel } from "./block-six-template";

type CampusBlock = (typeof ALL_CAD_BUILDINGS)[number];
type Point = [number, number];
type Polygon = { outer: number[][]; holes: number[][][] };
const { minX, maxX, minZ, maxZ } = TERRAIN.grid;
// A scale for the very distant sky tint, never a camera or geometry cutoff.
export const WORLD_EXTENT = Math.ceil(Math.hypot(maxX - minX, maxZ - minZ, 250));
export const CLEAR_BLEND = { start: 68, end: 87 } as const;

const DETAIL = 7;
const DORM_TOP = 18, BASE_ROOM = 10;
const dormRow = SIZE - (DORM_TOP + BASE_ROOM) * DETAIL - 2 * PAD;

// One immutable R8 atlas for road coverage and real CAD panes. The two
// layers never overlap. No per-frame path queries or coplanar road draws.
export class HorizonAtlas {
  readonly pixels = new Uint8Array(SIZE * SIZE);
  readonly uvs: number[] = [];
  readonly stats = { roads: 0, panels: 0, windows: 0, trees: 0, reliefTriangles: 0 };
  private readonly panels = new Map<string, Point>();
  private readonly dormTiles = new Map<Elevation, Point>();
  private dormX = PAD;
  readonly dormStats = { panels: 0, windows: 0 };
  private readonly roofs: (readonly FlightPoint[])[] = [];
  private x = PAD;
  private y = groundEnd;
  private row = 0;

  constructor() {
    for (const { material, polygons } of STREET_SURFACES) {
      for (const polygon of polygons) this.paint(polygon, material === "asphalt" ? 255 : 158);
    }
    for (const surface of REALITY_GROUND.surfaces)
      for (const fill of surface.fills) this.paint(fill,255);
  }

  private paint({ outer, holes }: Polygon, value: number) {
    groundSpans([outer, ...holes], (start, end) => this.pixels.fill(value, start, end));
    this.stats.roads++;
  }

  ground(x: number,z: number) {
    this.uvs.push(texelX(x)/SIZE,texelZ(z)/SIZE);
  }

  roof(points: readonly FlightPoint[]) {
    appendRoofUV(this.uvs, points);
    this.roofs.push(points);
  }

  flightTexture(scene: Scene) {
    return createFlightTexture(scene, this.pixels, this.roofs);
  }

  private pane(tile: Point, left: number, bottom: number, right: number, top: number) {
    const x0 = Math.round(tile[0] + DETAIL * left), x1 = Math.round(tile[0] + DETAIL * right);
    const y1 = Math.round(tile[1] + DETAIL * top);
    for (let y = Math.round(tile[1] + DETAIL * bottom); y < y1; y++)
      this.pixels.fill(255, y * SIZE + x0, y * SIZE + x1);
  }

  private wallUV(tile: Point, from: number, to: number, lowA: number, lowB: number, top: number) {
    const x0 = (tile[0] + from * DETAIL) / SIZE, x1 = (tile[0] + to * DETAIL) / SIZE;
    const height = (h: number) => (tile[1] + DETAIL * h) / SIZE;
    this.uvs.push(x0, height(lowA), x1, height(lowB), x1, height(top), x0, height(top));
  }

  // B2–5 and B7–10 reference the same B6 panel in metres, including when
  // one OSM wall consists of several edges. Never move an existing CAD tile.
  dormWall(face: Elevation, panel: Panel, from: number, to: number, lowA: number, lowB: number): void {
    let tile = this.dormTiles.get(face);
    if (!tile) {
      const width = Math.ceil(panel.width * DETAIL) + 2 * PAD;
      if (this.y + this.row > dormRow || this.dormX + width > SIZE)
        throw Error("Distant dormitory atlas overflow");
      tile = [this.dormX + PAD, dormRow + PAD + BASE_ROOM * DETAIL];
      for (const {left, right, sill, head} of panel.panes) {
        if (left < 0 || right > panel.width || sill < -BASE_ROOM || head > DORM_TOP)
          throw Error("Distant dormitory pane outside panel");
        this.pane(tile, left, sill, right, head);
      }
      this.dormTiles.set(face, tile);
      this.dormX += width;
      this.dormStats.panels++;
      this.dormStats.windows += panel.panes.length;
    }
    this.wallUV(tile, from, to, lowA, lowB, DORM_TOP);
  }

  // UVs in the measured local wall frame. Only panes parallel to and just
  // inside this specific face may mark it. All B6 copies reuse the mapping.
  wall(block: CampusBlock, a: Point, b: Point, top: number, loA: number, loB: number) {
    const {placement, model} = block;
    const local=([x,z]:Point)=>cadWorldToLocal({x,y:top,z},placement);
    const p=local(a), q=local(b);
    const length=Math.hypot(q.x-p.x,q.z-p.z);
    const dx=(q.x-p.x)/length, dz=(q.z-p.z)/length;
    const key=[block.id==="b01"?1:6,p.x,p.z,q.x,q.z,p.y].map(n=>n.toFixed(3)).join("/");
    let tile=this.panels.get(key);
    if(!tile){
      const windows: number[][]=[];
      for(const part of model.parts){
        if(part.role!=="window-glass")continue;
        // The pinned exporter gives a glass box eight vertices, lower face first.
        for(let i=0; i+23<part.positions.length;i+=24) {
          let u=Infinity,v=-Infinity,near=Infinity,far=-Infinity;
          let bottom=Infinity,upper=-Infinity;
          for(let j=i;j<i+24;j+=3) {
            const x=part.positions[j]-p.x,z=part.positions[j+2]-p.z;
            const along=x*dx+z*dz,normal=x*dz-z*dx;
            u=Math.min(u,along);v=Math.max(v,along);
            near=Math.min(near,normal); far=Math.max(far,normal);
            bottom=Math.min(bottom,part.positions[j+1]);upper=Math.max(upper,part.positions[j+1]);
          }
          if(far-near>.05 || near<-.8 || far>.8 || u<-.01 || v>length+.01 ||
             upper>p.y || upper<0 || bottom< -3 || v-u<.1)continue;
          windows.push([u,bottom,v,upper]);
        }
      }
      if(!windows.length) {
        this.uvs.push(0,0,0,0,0,0,0,0);
        return;
      }
      const w=Math.ceil(length*DETAIL)+PAD*2,h=Math.ceil((p.y+BASE_ROOM)*DETAIL)+PAD*2;
      if(this.x+w>SIZE){this.x=PAD; this.y+=this.row; this.row=0;}
      if(this.y+h>(this.dormTiles.size ? dormRow : SIZE) || this.x+w>SIZE)throw Error("Distant CAD atlas overflow");
      tile=[this.x+PAD,this.y+PAD+BASE_ROOM*DETAIL];
      this.panels.set(key,tile);
      this.stats.panels++;
      this.x+=w;
      this.row=Math.max(this.row,h);
      for (const [u,bottom,v,upper] of windows){
        this.pane(tile,u,bottom,v,upper);
        this.stats.windows++;
      }
    }
    const y = placement.translation.y;
    this.wallUV(tile,0,length,loA-y,loB-y,top-y);
  }

  texture(scene:Scene) {
    const mask=RawTexture.CreateRTexture(this.pixels,SIZE,SIZE,scene,true,false,
      Texture.TRILINEAR_SAMPLINGMODE,Constants.TEXTURETYPE_UNSIGNED_BYTE);
    mask.name="mapped streets and CAD windows";
    mask.wrapU=mask.wrapV=Texture.CLAMP_ADDRESSMODE;
    return mask;
  }

  // The actual 4 m terrain ends 12 m short of each edge of its source DMR.
  // Use that edge verbatim before the handoff. Beyond it the regular 8 m
  // grid already covers this strip, so the two never draw over each other.
  // Further rings are independent ČÚZK DMR 5G samples, no physical terrain.
  relief(data:VertexData) {
    const pos=data.positions as number[],uv=data.uvs as number[],indices=data.indices as number[];
    const before=indices.length;
    function connect(a: number[],b: number[]) {
      let i=0,j=0;
      while(i+1<a.length || j+1<b.length){
        const outer=(j+1)*(a.length-1)<(i+1)*(b.length-1);
        indices.push(a[i],b[j],outer ? b[++j] : a[++i]);
      }
    }
    const ring=(distance:number,kind:number,bytes?:string,near=false)=>{
      const box=near?TERRAIN_COVERAGE:TERRAIN.grid;
      const stride=near?4:8;
      const w=box.maxX-box.minX,h=box.maxZ-box.minZ;
      const nx=Math.ceil(w/stride),nz=Math.ceil(h/stride);
      const size=2*(nx+nz),offset=pos.length/3;
      if(bytes && bytes.length!==2*size)throw Error("Invalid ČÚZK elevation ring");
      const sides:number[][]=[];
      let n=0;
      for(let side=0;side<4;side++){
        const ids:number[]=[];
        const length=side%2?nz:nx;
        for(let i=0;i<length;i++){
          const a=side===0?i:side===1?nx:side===2?nx-i:0;
          const b=side===1?i:side===2?nz:side===3?nz-i:0;
          const x=box.minX-distance+Math.min(w,a*stride)*(w+2*distance)/w;
          const z=box.minZ-distance+Math.min(h,b*stride)*(h+2*distance)/h;
          const y=bytes ? (bytes.charCodeAt(2*n)+256*bytes.charCodeAt(2*n+1))*.1-TERRAIN_REFERENCE_BPV
            : groundHeight(x,z);
          ids.push(pos.length/3);
          pos.push(x,y,z);
          this.uvs.push(0,0);
          uv.push(kind,Math.min(1.05,Math.max(.7,.94+y*.0012)));
          n++;
        }
        ids.push(offset+n%size);
        sides.push(ids);
      }
      return sides;
    };
    const inner=ring(0,-7,undefined,true);
    const edge=ring(0,-7);
    inner.forEach((s,i)=>connect(s,edge[i]));
    let last=ring(0,-6);
    relief.distances.forEach((d,k)=>{
      const next=ring(d,-6,atob(relief.packed[k]));
      last.forEach((s,i)=>connect(s,next[i]));
      last=next;
    });
    this.stats.reliefTriangles=(indices.length-before)/3;
  }

  // A rooted tapered stem and two crown rings, never independent scene nodes.
  // uv.x codes the surface, uv.y is the baked local irradiance factor.
  trees(data:VertexData) {
    const pos=data.positions as number[],uv=data.uvs as number[],indices=data.indices as number[];
    for(const tree of TREES) {
      const ref=tree.reconstruction;
      if(!ref)continue;
      const base=groundHeight(tree.x,tree.z),h=ref.height;
      const c=Math.cos(ref.crownAzimuth),s=Math.sin(ref.crownAzimuth);
      const add=(x:number,y:number,z:number,kind:number,light:number)=>{
        this.uvs.push(0,0); uv.push(kind,light); pos.push(x,y,z);
        return pos.length/3-1;
      };
      const bare=ref.appearance==="bare",pine=ref.appearance==="conifer";
      const ring=(n:number,y:number,r:number,kind:number,light:number)=>{
        const id=pos.length/3;
        for(let j=0;j<n;j++){
          const a=j*2*Math.PI/n;
          const radius=kind===-2?r:r*(.65+.35*ref.radialOutline[Math.floor(j*ref.radialOutline.length/n)]);
          const u=Math.cos(a)*radius,v=Math.sin(a)*radius*(kind===-2?1:ref.crownMinorRatio);
          const lean=kind===-2?0:1;
          add(tree.x+u*c-v*s+ref.crownOffset[0]*lean,base+y,
              tree.z+u*s+v*c+ref.crownOffset[1]*lean,kind,light+.1*Math.cos(a));
        }
        return id;
      };
      const join=(a:number,b:number,n:number)=>{
        for(let i=0;i<n;i++){
          const j=(i+1)%n;
          indices.push(a+i,b+i,b+j,a+i,b+j,a+j);
        }
      };
      const stem=ring(4,-.7,ref.trunkRadius,-2,.78);
      join(stem,ring(4,h*.58,ref.trunkRadius*.58,-2,.88),4);
      const kind=bare?-5:pine?-4:-3;
      const radius=ref.crownDiameter*.5;
      const start=ring(8,h*(pine ? .26 : .48),radius*(pine ? 1 : .86),kind,.68);
      const above=ring(8,h*.78,radius*(pine ? .38 : .93),kind,.9);
      join(start,above,8);
      const tip=add(tree.x+ref.crownOffset[0],base+h,tree.z+ref.crownOffset[1],kind,1);
      const foot=add(tree.x,base+h*(pine ? .24 : .31),tree.z,kind,.62);
      for(let i=0;i<8;i++){
        const j=(i+1)%8;
        indices.push(start+j,start+i,foot,above+i,above+j,tip);
      }
      this.stats.trees++;
    }
  }
}

// Each pixel has one stationary takeover distance for ALL far surfaces.
// A near surface in front of that point always passes first. Behind it,
// a monotonic depth curve keeps the terrain, trees and facades ordered.
// No per-object fades, camera buckets or frame-to-frame random seeds.
function horizonSource(lightHaze: boolean, flight: boolean) {
  // Keep the whole handoff at the same optical distance as the near pass.
  // Only reduce additional haze in clear air. A model range of 5 km or less
  // already has density >= 0.00055 and keeps the original EXP response.
  const fog = lightHaze ? `let clearAir = 1. - smoothstep(0.00030, 0.00055, uniforms.vFogInfos.w);
  let opticalDistance = d - max(0., d - uniforms.farPlane) * (0.45 * clearAir);
  let haze = 1. - exp(-opticalDistance * uniforms.vFogInfos.w);` :
    "let haze = 1. - exp(-d * uniforms.vFogInfos.w);";
  return `
varying eyePoint: vec3f;
varying surface: vec2f;
varying mapUV: vec2f;
uniform projection: mat4x4f;
uniform horizon: vec3f;
uniform fogEnd: f32;
uniform farPlane: f32;
uniform extent: f32;
#ifdef FOG
uniform vFogInfos: vec4f;
#endif
var campusMapSampler: sampler;
var campusMap: texture_2d<f32>;${flight ? flightDeclarations : ""}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let eye = fragmentInputs.eyePoint;
  let d = length(eye);
  let pixel = floor(fragmentInputs.position.xy);
  let threshold = fract(52.982 * fract(dot(pixel,vec2f(0.06711056,0.00583715))));
  let handoff = mix(uniforms.fogEnd, ${CLEAR_BLEND.end}.0, threshold);
  let coverage = textureSample(campusMap,campusMapSampler,fragmentInputs.mapUV).r;
  let u = fragmentInputs.surface.x;${flight ? flightLookup : ""}
  if ((d <= handoff && u > -5.5) || (d > handoff && u < -6.5)) { discard; }
  let r = max(0., d - handoff);
  let radius = min(d, handoff + (uniforms.farPlane - 0.25 - handoff) * r / (r + 92.0));
  let clip = uniforms.projection * vec4f(eye * (radius / d),1.0);
  fragmentOutputs.fragDepth = clip.z / clip.w;
  let sky = uniforms.horizon;
  let v = fragmentInputs.surface.y;
  var tint: vec3f;
${flight ? flightTint : `  if (u < -5.5) {
    tint = vec3f(.36,.44,.32) * v;
  } else if (u < -1.5) {
    let hole = fract(34.918 * fract(dot(pixel,vec2f(.23341,.13423))));
    if (u < -4.5 && hole > .18) { discard; }
    if (u > -3.5 && u < -2.5 && hole > .85) { discard; }
    tint = select(vec3f(.21,.32,.20),vec3f(.29,.215,.16),u > -2.5 || u < -4.5) * v;
  } else if (u < 0.0) {
    let road = mix(vec3f(.56,.53,.47),vec3f(.37,.37,.35),smoothstep(.62,1.,coverage));
    tint = mix(vec3f(.36,.44,.27),road,smoothstep(.04,.60,coverage)) * v;
  } else {
    let shade = (.61 + .55 * u) * mix(.65,1.,smoothstep(.02,.42,v));
    let wall = vec3f(1.05,.95,.82) * shade;
    tint = mix(wall,vec3f(.27,.34,.39),coverage);
  }`}
#ifdef FOG
  // Babylon EXP uses radial metres. The compressed depth is only for occlusion.
  ${fog}
#else
  let haze = .095 * smoothstep(410.,uniforms.extent,d);
#endif
  fragmentOutputs.color = vec4f(mix(sky*tint,sky,haze),1.);
}`;
}

export function horizonFragment(lightHaze: boolean) {
  return horizonSource(lightHaze, false);
}

export function flightFragment(lightHaze: boolean) {
  return horizonSource(lightHaze, true);
}

export const clearFragment = horizonFragment(false);
