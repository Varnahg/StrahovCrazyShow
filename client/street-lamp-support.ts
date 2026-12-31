import { Material } from "@babylonjs/core/Materials/material";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import { partitionStaticPalette } from "./static-opaque-ranges";
import { STATIC_CHUNK_METRES } from "./static-submesh-chunks";
import type { GlowSource } from "./street-glow";

type Surface = { positions:number[]; indices:number[]; ranges:number[] };
type Point = [number,number,number];
const sides=5;
const ring=Array.from({ length:sides },(_,i)=>[Math.cos(i*2*Math.PI/sides),Math.sin(i*2*Math.PI/sides)]);
const cell=2*STATIC_CHUNK_METRES;

/** Municipal coordinates are shared with the scatter planes. Mast diameter,
 * bend and optical shape are an interpretation, not a surveyed fixture. */
function append(body:Surface, lens:Surface, lamp:GlowSource) {
  const { x,z,groundY,lampX,lampY,lampZ }=lamp;
  const length=Math.hypot(lampX-x,lampZ-z);
  const dx=(lampX-x)/length,dz=(lampZ-z)/length;
  const point=(across:number,y:number,along:number):Point=>
    [x+dz*across+dx*along,y,z-dx*across+dz*along];
  const base=body.positions.length/3, arm=lampY+.095;
  // Four connected rings. The mitred elbow shares its edge with the
  // upright, the buried end and the end inside the hood need no cap.
  for(let layer=0;layer<4;layer++){
    for (const [a,b] of ring) {
      if (layer===0) body.positions.push(...point(.139*a,groundY-.30,.139*b));
      if (layer===1) body.positions.push(...point(.097*a,groundY+.24,.097*b));
      if (layer===2) body.positions.push(...point(.062*a,arm-.062*b,.062*b));
      if (layer===3) body.positions.push(...point(.044*a,arm-.044*b,length));
    }
    if (!layer) continue;
    for(let i=0;i<sides;i++){
      const start=base+(layer-1)*sides;
      const a=start+i,b=start+(i+1)%sides;
      body.indices.push(a,a+sides,b+sides,a,b+sides,b);
    }
  }
  // A continuous octagonal lip. Its shallow pitched roof is opaque from
  // above. The underside is lit by the existing astronomical lamp material.
  const hood=body.positions.length/3, glass=lens.positions.length/3;
  const head=(a:number,y:number,b:number):Point=>[lampX+dz*a+dx*b,lampY+y,lampZ-dx*a+dz*b];
  for(const [a,b] of [[.19,-.17],[.19,.17],[.105,.37],[-.105,.37],
    [-.19,.17],[-.19,-.17],[-.105,-.37],[.105,-.37]]) {
    const vertex=head(a,.028,b);
    body.positions.push(...vertex);
    lens.positions.push(...vertex);
  }
  body.positions.push(...head(0,.188,-.17),...head(0,.188,.17));
  lens.positions.push(lampX,lampY-.042,lampZ);
  const back=hood+8,front=hood+9;
  for(let i=0;i<8;i++){
    const next=(i+1)%8;
    const apex=i<4?front:back;
    body.indices.push(hood+i,apex,hood+next);
    lens.indices.push(glass+i,glass+next,glass+8);
  }
  body.indices.push(hood,back,front,hood+4,front,back);
}

/** Sort whole lamps by the same cells as the light pools. Every submesh
 * includes a complete mast and hood or all corresponding lenses. */
export function municipalLampGeometry(sources:readonly GlowSource[]) {
  const groups=new Map<number,GlowSource[]>();
  for (const lamp of sources) {
    if (!lamp.id.startsWith("mhmp:")) continue;
    const key=Math.floor(lamp.z/cell)*65536+Math.floor(lamp.x/cell);
    let group=groups.get(key);
    if (!group) groups.set(key,group=[]);
    group.push(lamp);
  }
  const make=():Surface=>({ positions:[],indices:[],ranges:[] });
  const body=make(),lens=make(),lamps:GlowSource[]=[];
  for (const [,group] of [...groups].sort(([a],[b])=>a-b)) {
    const a=body.indices.length,b=lens.indices.length;
    for(const lamp of group) {
      append(body,lens,lamp);
      lamps.push(lamp);
    }
    body.ranges.push(body.indices.length-a);
    lens.ranges.push(lens.indices.length-b);
  }
  return { body,lens,lamps };
}

export function municipalLampMeshes(scene:Scene,sources:readonly GlowSource[],metal:Material,glow:Material) {
  const {body,lens,lamps}=municipalLampGeometry(sources);
  if (!lamps.length) return [];
  function build(name:string,surface:Surface,material:Material) {
    const mesh=new Mesh(name,scene);
    const data=new VertexData(),normals:number[]=[];
    VertexData.ComputeNormals(surface.positions,surface.indices,normals,{useRightHandedSystem:true});
    data.positions=surface.positions;
    data.normals=normals;
    data.indices=surface.indices;
    data.applyToMesh(mesh);
    mesh.sideOrientation=scene.useRightHandedSystem?Material.CounterClockWiseSideOrientation:Material.ClockWiseSideOrientation;
    mesh.material=material;
    mesh.isPickable=false;
    mesh.metadata={
      terrainAnchored:true, shadowCaster:false, depthCaster:false, municipalFixtures:lamps.length,
      source:"Magistrát hl. m. Prahy / THMP 2026-06-30",
      modelProvenance:"generic-fixture-not-a-surveyed-luminaire",
    };
    partitionStaticPalette(mesh,surface.ranges);
    return mesh;
  }
  return [build("municipal-lamp-fixtures",body,metal),build("municipal-lamp-lenses",lens,glow)];
}
