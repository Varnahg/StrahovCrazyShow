import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Scene } from "@babylonjs/core/scene";
import earcut from "earcut";
import { buildingArchitecture, BUILDINGS, TREES } from "../../shared/world";
import { buildLandmarkPlan, landmarkEdges } from "../../shared/landmark-reality";
import { TERRAIN, groundHeight, buildingBaseHeight } from "../../shared/terrain";
import { LAMP_PLACEMENTS } from "../../shared/streets";
import { sampleHash } from "../../shared/vegetation";
import { HALF_WIDTH, TRACK } from "../../shared/race/track";
import type { TrackPoint } from "../../shared/race/contract";
import { Batch, finish, tint, type Point } from "./track-visual";

/** Spatial lookup used only while assembling the static verges. */
function corridor() {
  const cells=new Map<number,TrackPoint[]>();
  const key=(x:number,z:number)=>Math.floor(x/32)*1024+Math.floor(z/32);
  for(const p of TRACK) {
    const k=key(p.x,p.z);
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      const id=k+1024*i+j;
      let bucket=cells.get(id);
      if(!bucket)cells.set(id,bucket=[]);
      bucket.push(p);
    }
  }
  return (x:number,z:number)=>{
    let d2=32*32,nearest:TrackPoint|undefined;
    for(const p of cells.get(key(x,z))??[]){
      const d=(p.x-x)**2+(p.z-z)**2;
      if(d<d2){ d2=d; nearest=p; }
    }
    return {distance:Math.sqrt(d2),y:nearest?.y};
  };
}
type Corridor=ReturnType<typeof corridor>;

/** Static cloud bands on a direction-only dome. Local time and weather remain
 * owned by the main scene, all race participants use the same clear daylight. */
function sky(scene:Scene) {
  const w=768,h=192,data=new Uint8Array(w*h*4);
  const noise=(x:number,y:number,n:number)=>{
    const u=x*n,v=y*n*.27,i=Math.floor(u),j=Math.floor(v);
    const value=(a:number,b:number)=>sampleHash((a%n)+b*1921);
    const mix=(a:number,b:number,t:number)=>a+(b-a)*t*t*(3-2*t);
    return mix(mix(value(i,j),value(i+1,j),u-i),mix(value(i,j+1),value(i+1,j+1),u-i),v-j);
  };
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const x=i/w,y=j/h,k=(j*w+i)*4;
    const t=Math.sqrt(Math.max(0,Math.min(1,(y-.125)*1.8)));
    const n=noise(x,y*2.7,16)*.46+noise(x,y*2.7,32)*.25+noise(x,y*2.7,64)*.14+
      noise(x,y*2.7,128)*.09+noise(x,y*2.7,256)*.06;
    const opacity=Math.max(0,Math.min(.94,(n-.537)*7.3))*Math.min(1,t*3);
    data[k]=Math.round((199-171*t)*(1-opacity)+255*opacity);
    data[k+1]=Math.round((226-114*t)*(1-opacity)+249*opacity);
    data[k+2]=Math.round((239-52*t)*(1-opacity)+241*opacity);
    data[k+3]=255;
  }
  const mat=finish(scene,"summer-sky");
  mat.disableLighting=true;
  mat.emissiveColor.set(1,1,1);
  const texture=mat.diffuseTexture=RawTexture.CreateRGBATexture(data,w,h,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
  texture.wrapV=Texture.CLAMP_ADDRESSMODE;
  const mesh=new Mesh("race:sky",scene);
  const v=new VertexData(),positions:number[]=[],indices:number[]=[],uvs:number[]=[];
  for(let j=0;j<=16;j++)for(let i=0;i<=80;i++){
    const u=i/80,v=j/16,t=(v-.125)*.58+Math.max(0,v-.5)**2*(2*Math.PI-2.03),yaw=u*Math.PI*2;
    const radius=700*Math.cos(t);
    positions.push(Math.sin(yaw)*radius,700*Math.sin(t),Math.cos(yaw)*radius);
    uvs.push(u,v);
    if(i&&j){const k=j*81+i;indices.push(k-82,k-81,k,k-82,k,k-1);}
  }
  v.positions=positions; v.indices=indices; v.uvs=uvs;
  v.applyToMesh(mesh);
  mesh.material=mat; mesh.applyFog=false; mesh.isPickable=false;
  mesh.infiniteDistance=true;
}

function terrain(scene:Scene,near:Corridor) {
  const {minX,minZ,maxX,maxZ}=TERRAIN.grid;
  const step=8,cols=Math.ceil((maxX-minX)/step)+1,rows=Math.ceil((maxZ-minZ)/step)+1;
  const positions:number[]=[],indices:number[]=[],uvs:number[]=[],normals:number[]=[];
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
    const x=minX+i*step,z=minZ+j*step;
    const {distance,y}=near(x,z);
    // The full diagonal of an eight-metre cell, plus half the interval
    // between centre samples, is kept below the racing surface.
    const raw=groundHeight(x,z);
    const level=y!==undefined&&distance<HALF_WIDTH+13?Math.min(raw,y-1.6):raw;
    positions.push(x,level,z);
    normals.push(0,1,0);uvs.push(x/8,z/8);
    if(j&&i){const k=j*cols+i;indices.push(k-cols-1,k-cols,k,k-cols-1,k,k-1);}
  }
  const mesh=new Mesh("race:terrain",scene),v=new VertexData();
  v.positions=positions;v.normals=normals;v.uvs=uvs;v.indices=indices;
  v.applyToMesh(mesh);
  const m=finish(scene,"turf","/textures/surfaces/Grass001_1K-JPG_Color.jpg");
  m.diffuseColor.set(.77,.89,.73);
  mesh.material=m;mesh.isPickable=false;mesh.freezeWorldMatrix();
}

function stadium(scene:Scene,near:Corridor) {
  // The authoritative bowl has an open centre, its own concrete piers,
  // grandstands, east pavilion, glazed frontage and a separate tower datum.
  const colors:Record<string,number>={
    concrete:0xbbb5a7,seat:0xb39c88,roof:0x748588,brick:0xa1745c,
    "stadium-frame":0xb3bab6,"stadium-glass":0x4d7185,"stadium-rail":0x577484,
    "stadium-soffit":0x817d76,"stadium-cladding":0xbac8cb,
  };
  const b=new Batch();
  for(const part of buildLandmarkPlan({buildings:[]}).parts){
    if(part.lod==="far")continue;
    const {positions:p,normals:n,indices:t}=part;
    // At the SW tip the actual southern overhang and its two concrete piers
    // reach into the temporary course. Set just that end back from Atletická.
    // The full observed stadium and the physics path remain untouched.
    const vertex=Array.from({length:p.length/3},(_,k):Point=>{
      const x=p[k*3],z=p[k*3+2];
      const inset=z>200&&x< -320?Math.max(0,14-near(x,z).distance)*.45:0;
      return [x,p[k*3+1],z-inset];
    });
    for(let i=0;i<t.length;i+=3){
      const j=t[i]*3;
      b.tri(vertex[t[i]],vertex[t[i+1]],vertex[t[i+2]],colors[part.material]??0xc8bcac,[n[j],n[j+1],n[j+2]]);
    }
  }
  b.mesh(scene,"strahov-stadium",finish(scene,"terraces"));
}

function campus(scene:Scene) {
  const b=new Batch();
  for(const building of BUILDINGS){
    // A mapped gatehouse above Zátopkova allows 3 m on the public street.
    // The temporary course needs clearance for the higher chase camera.
    if(building.id==="49379059")continue;
    const profile=buildingArchitecture(building);
    const points=building.points;
    const base=buildingBaseHeight(points),roof=base+building.height;
    const dorm=profile?.kind==="dormitory";
    const wall=dorm?0xe2daca:profile?.kind==="commercial"?0xbc9972:0xbdb7ac;
    const roofIndices=earcut(points.flat());
    const top=(i:number):Point=>[points[i][0],roof,points[i][1]];
    for(let i=0;i<roofIndices.length;i+=3)
      b.tri(top(roofIndices[i]),top(roofIndices[i+1]),top(roofIndices[i+2]),0x889298);
    for(const {a,length,tx,tz,nx,nz} of landmarkEdges(points)){
      const normal:Point=[nx,0,nz];
      const point=(d:number,h:number,out:number):Point=>[a[0]+tx*d+nx*out,base+h,a[1]+tz*d+nz*out];
      const rect=(x:number,w:number,y:number,h:number,out:number,color:number,top=color)=>{
        b.quad(point(x,y,out),point(x+w,y,out),point(x+w,y+h,out),point(x,y+h,out),color,top,normal);
      };
      rect(0,length,-8,building.height+8,0,tint(wall,.66),wall);
      rect(0,length,building.height-.34,.34,.06,0x6a7074,0xc0c6c3);
      if(!dorm||length<4)continue;
      rect(0,length,-2,2.7,.04,0x757983);
      const rows=Math.max(1,Math.round(building.height/3));
      const n=Math.floor(length/3.3),dx=length/n;
      const stripe=profile?.facade==="dormitory-cell"?0xb2b6af:0xcbc1ac;
      for(let j=0;j<rows;j++){
        const h=building.height/rows;
        const y=j*h+.91;
        rect(0,length,y-.17,.13,.06,stripe,0x9b9384);
        for(let i=0;i<n;i++){
          const x=(i+.5)*dx;
          const glass=(i+2*j)%5===0?0x80939a:0x59748b;
          rect(x-1.07,2.14,y,1.56,.082,0x273945,glass);
          rect(x-.24,.087,y,1.56,.1,0xc3bcae);
          rect(x-1.12,2.24,y-.056,.1,.115,0xf2eee3);
        }
      }
    }
  }
  b.mesh(scene,"campus",finish(scene,"facades"));
}

function roadside(scene:Scene,near:Corridor) {
  const batch=new Batch();
  for(const lamp of LAMP_PLACEMENTS){
    if(near(lamp.x,lamp.z).distance<HALF_WIDTH+3.1)continue;
    const p={x:lamp.x,z:lamp.z,y:lamp.groundY,yaw:lamp.yaw};
    batch.box(p,0,-2,0,.135,9.3,.135,0x63737a);
    batch.box(p,0,7.23,.7,.13,.09,1.5,0xaab4bc);
    batch.box(p,0,7.12,1.72,.45,.18,.99,0x555f68);
    batch.box(p,0,7.10,1.72,.4,.04,.89,0xe6eaef);
  }
  for(const tree of TREES){
    const {x,z,size,yaw}=tree;
    const radius=(tree.crownDiameter??size*.81)*.5;
    if(near(x,z).distance<HALF_WIDTH+radius+2)continue;
    const y=groundHeight(x,z);
    const green=[0x668d42,0x618846,0x638d53,0x88a551,0x558961][Math.abs(Math.floor(x+3*z))%5];
    batch.box({x,y,z,yaw},0,-2,0,.31,2+size*.7,.31,0x694e37);
    for(let i=0;i<6;i++) {
      const angle=yaw+i*2.4;
      const r=radius*(i===0?0.71:0.48);
      const ox=x+(i?radius*.46*Math.cos(angle):0),oz=z+(i?radius*.46*Math.sin(angle):0);
      const mid=y+size*(i===0?0.76:0.53+.18*sampleHash(i+Math.round(z)));
      const ring=(j:number,dy:number,w:number):Point=>{
        const a=angle+j*Math.PI/3;
        return [ox+Math.cos(a)*r*w,mid+dy*r,oz+Math.sin(a)*r*w];
      };
      for(let j=0;j<6;j++){
        const a=angle+(j+.5)*Math.PI/3;
        const color=tint(green,.79+.23*sampleHash(j*19+i));
        const normal:Point=[Math.cos(a)*.8,.6,Math.sin(a)*.8];
        const low=ring(j,-.52,.83),low2=ring(j+1,-.52,.83);
        const high=ring(j,.39,1),high2=ring(j+1,.39,1);
        const cap=ring(j,.84,.59),cap2=ring(j+1,.84,.59);
        batch.tri(cap,cap2,[ox,mid+r,oz],tint(color,1.15),normal,tint(color,1.37));
        batch.quad(high,high2,cap2,cap,color,tint(color,1.15),normal);
        batch.quad(low,low2,high2,high,tint(color,.6),color,normal);
        batch.tri(low,low2,[ox,mid-r,oz],tint(color,.6),normal,tint(color,.39));
      }
    }
  }
  batch.mesh(scene,"mapped-trees-and-lamps",finish(scene,"verges"));
}

export function createScenery(scene:Scene) {
  scene.clearColor=new Color4(.79,.89,.94,1);
  scene.fogMode=Scene.FOGMODE_LINEAR;
  scene.fogStart=100;
  scene.fogEnd=360;
  scene.fogColor=new Color3(.78,.87,.93);
  const fill=new HemisphericLight("race:sky-light",new Vector3(0,1,0),scene);
  fill.intensity=.78;
  fill.groundColor.set(.49,.54,.66);
  fill.diffuse.set(.89,.95,1);
  const sun=new DirectionalLight("race:sun",new Vector3(.38,-.88,.34).normalize(),scene);
  sun.intensity=.64;
  sun.diffuse.set(1,.93,.8);
  sun.specular.set(.53,.57,.62);
  const near=corridor();
  sky(scene);
  terrain(scene,near);
  stadium(scene,near);
  campus(scene);
  roadside(scene,near);
}
