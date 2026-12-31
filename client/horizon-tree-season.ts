import type { Scene } from "@babylonjs/core/scene";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { phenologyForTree, treePhenologyBucket, type TreeFamily, type TreeSeasonState } from "../shared/tree-season";
import type { TreePlacement } from "../shared/vegetation";
import { treeFamilyForPlacement, treeSeasonSeed } from "./tree-instance-plan";

type Point = [x:number, y:number, z:number, shade:number];
type Form = { position: Float32Array; uv: Float32Array };
type Crown = { first:number; rotation:number; summer: Form; wood: Form };
type Group = { family:TreeFamily; seed:number; crowns:Crown[] };
type Listener = (season?:TreeSeasonState) => void;
const scenes = new WeakMap<Scene, {season?:TreeSeasonState; listeners:Set<Listener>}>();
function stateFor(scene: Scene) {
  let state = scenes.get(scene);
  if (!state) scenes.set(scene, state = { listeners: new Set() });
  return state;
}

/** May precede creation of the layer, e.g. on a change of graphics settings. */
export function setHorizonTreeSeason(scene: Scene, season?:TreeSeasonState) {
  const state = stateFor(scene);
  if (state.season === season) return;
  state.season = season;
  for (const apply of state.listeners) apply(season);
}

// Keep opposite pairs spread around the tree while new leaves open. A pair
// covers one quarter of the silhouette. Use a fractional last pair, never
// a dithered winter volume. Quantization also avoids minute-by-minute writes.
export function horizonCrownState(family:TreeFamily, seed:number, season?:TreeSeasonState) {
  const deciduous = family === "deciduous-broadleaf" || family === "deciduous-conifer";
  const profile = season && phenologyForTree(season, family, seed);
  const amount = family === "reference-bare" ? 0 : Math.round((profile?.leafAmount ?? 1) * 64);
  const autumn = deciduous && amount ? Math.round((profile?.senescence ?? 0)*64) : 0;
  return { amount, autumn };
}

const sectors = 8, count = 6;
const branchOrder = [0,2,1,3];

// Same 32 crown triangles in either state. Two narrow, tapered forks share a
// point for each pair of sectors. Their planes turn with the measured crown,
// so the branches also have a silhouette when seen from above.
function forms(tree:TreePlacement, base:number, seed:number, pine:boolean) {
  const ref = tree.reconstruction!;
  const h = ref.height, radius = ref.crownDiameter * .5;
  const c = Math.cos(ref.crownAzimuth), s = Math.sin(ref.crownAzimuth);
  const radial = (angle:number, width:number, level:number, lean:number, shade:number):Point => {
    const index = Math.floor(((angle / (2*Math.PI)) % 1 + 1) % 1 * ref.radialOutline.length);
    const r = width * (.65 + .35 * ref.radialOutline[index]);
    const u = Math.cos(angle)*r, v = Math.sin(angle)*r*ref.crownMinorRatio;
    return [tree.x+u*c-v*s+ref.crownOffset[0]*lean,base+level*h,
      tree.z+u*s+v*c+ref.crownOffset[1]*lean,shade];
  };
  const summer:Point[] = [], wood:Point[] = [];
  const ring = (j:number, upper:boolean) => {
    const a = j * 2 * Math.PI / sectors;
    const fraction = upper ? pine ? .38 : .93 : pine ? 1 : .86;
    return radial(a, radius*fraction, upper ? .78 : pine ? .26 : .48, 1, (upper?.9:.68)+.1*Math.cos(a));
  };
  const tip = radial(0,0,1,1,1);
  const foot = radial(0,0,pine ? .24 : .31,0,.62);
  function branch(origin:Point, knee:Point, elbow:Point, end:Point, angle:number, width:number) {
    // Alternate slants. The fork tapers at both ends where it meets wood.
    const dx = Math.cos(angle)*width, dz = Math.sin(angle)*width;
    const edge = ([x,y,z,shade]:Point, scale:number):Point =>
      [x+dx*scale,y+width*scale*.43,z+dz*scale,shade];
    wood.push(edge(knee,1),edge(knee,-1),edge(elbow,.56),edge(elbow,-.56),origin,end);
  }
  for (let i=0;i<sectors;i++) {
    const j = (i+1)%sectors;
    summer.push(ring(i,false),ring(j,false),ring(i,true),ring(j,true),foot,tip);
  }
  for (let i=0;i<4;i++) {
    const variation = ((seed >>> (i*6)) & 63) / 63;
    const a = (seed%997)/997*2*Math.PI + i*Math.PI*.5 + .21*variation;
    const direction = a+ref.crownAzimuth;
    const w = Math.max(.066,ref.trunkRadius*.64);
    const root = radial(a,0,.32+i*.055,0,.63);
    const bend = radial(a-.17,.25*radius,.52+i*.04,.32,.75);
    const elbow = radial(a+.14,(i===3?.24:.58)*radius,.67+i*.046,.67,.87);
    const end = i===3 ? tip : radial(a-.08,.77*radius,.8+.16*variation,1,.97);
    branch(root,bend,elbow,end,direction+1.57,w);
    const joint = radial(a+.57,.43*radius,.61+i*.035,.52,.79);
    const split = radial(a+.79,.68*radius,.7+.08*variation,.8,.89);
    const twig = radial(a+.69,.91*radius,.78+.14*variation,1,.98);
    branch(bend,joint,split,twig,direction+2.18,w*.69);
  }
  function pack(points:Point[], kind:number):Form {
    return { position: Float32Array.from(points.flatMap(([x,y,z])=>[x,y,z])),
      uv: Float32Array.from(points.flatMap(p=>[kind,p[3]])) };
  }
  return {summer:pack(summer,pine?-4:-3),wood:pack(wood,-5)};
}

/** The layer owns the final contiguous tree span. It never needs a second
 * mesh, an index-range change or an extra check in the camera callback. */
export class HorizonCrowns {
  private readonly groups = new Map<string,Group>();
  private first = Infinity;

  append(data:VertexData, map:number[], tree:TreePlacement, base:number) {
    const ref = tree.reconstruction!;
    const family = treeFamilyForPlacement(tree), seed = treeSeasonSeed(tree.osmId);
    const bucket = family + "/" + treePhenologyBucket(seed);
    let group = this.groups.get(bucket);
    if (!group) this.groups.set(bucket,group={family,seed,crowns:[]});
    const pos = data.positions as number[], uv = data.uvs as number[], indices = data.indices as number[];
    const first = pos.length/3, rotation = seed % 4;
    this.first = Math.min(this.first, first);
    const shape = forms(tree,base,seed,ref.appearance==="conifer");
    const bare = family==="reference-bare";
    const initial = bare ? shape.wood : shape.summer;
    pos.push(...initial.position);
    uv.push(...initial.uv);
    for (let i=0;i<sectors;i++) {
      const offset=first+count*i;
      for (let j=0;j<count;j++) map.push(0,1);
      for (const k of [0,2,3, 0,3,1, 1,0,4, 2,3,5]) indices.push(offset+k);
    }
    if (!bare && family!=="evergreen-conifer") group.crowns.push({first,rotation,...shape});
  }

  bind(mesh:Mesh) {
    const scene=mesh.getScene(), state=stateFor(scene);
    const status = { revision:undefined as number|undefined, writes:0 };
    mesh.metadata.horizonTreeSeason=status;
    const output = (kind:string, stride:number) => {
      const vb=mesh.getVertexBuffer(kind)!;
      const values=vb.getData();
      if (!(values instanceof Float32Array)) throw Error("Expected packed horizon stream "+kind);
      const suffix=values.subarray(this.first*stride);
      return { values, flush:()=>{
        // Keep the CPU mirror valid for context restoration. updateDirectly
        // with a non-zero offset would discard it in Babylon 9.40.0.
        const buffer=vb.getBuffer();
        if (buffer) scene.getEngine().updateDynamicVertexBuffer(buffer,suffix,this.first*stride*4);
      }};
    };
    const position=output("position",3), uv=output("uv",2), map=output("uv2",2);
    const groups=[...this.groups.values()].filter(g=>g.crowns.length).map(g=>({
      ...g, last:horizonCrownState(g.family,g.seed),
    }));
    const apply:Listener = season => {
      status.revision=season?.revision;
      let geometry=false, tint=false;
      for (const group of groups) {
        const next=horizonCrownState(group.family,group.seed,season);
        const last=group.last;
        if (next.amount===last.amount && next.autumn===last.autumn) continue;
        group.last=next;
        const autumn=next.autumn/64;
        for (const crown of group.crowns) {
          for(let pair=0;pair<4;pair++) {
            const threshold=branchOrder[(pair+crown.rotation)%4]*16;
            const leafy=next.amount>threshold;
            const start=pair*2*count, end=start+2*count;
            if (leafy!==(last.amount>threshold)) {
              const form=leafy?crown.summer:crown.wood;
              position.values.set(form.position.subarray(start*3,end*3),(crown.first+start)*3);
              uv.values.set(form.uv.subarray(start*2,end*2),(crown.first+start)*2);
              geometry=true;
            }
            const density=leafy ? Math.min(1,(next.amount-threshold)/16) : 1;
            for(let v=crown.first+start;v<crown.first+end;v++){
              map.values[v*2]=leafy?autumn:0;
              map.values[v*2+1]=density;
            }
          }
        }
        tint=true;
      }
      if (geometry) { position.flush(); uv.flush(); }
      if (tint) { map.flush(); status.writes++; }
    };
    apply(state.season);
    state.listeners.add(apply);
    mesh.onDisposeObservable.addOnce(()=>state.listeners.delete(apply));
  }
}
