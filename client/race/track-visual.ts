import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { RaceFrame, TrackPoint } from "../../shared/race/contract";
import { GATES, HALF_WIDTH, sampleTrack, TRACK, TRACK_LENGTH } from "../../shared/race/track";

type Frame = Pick<TrackPoint, "x" | "y" | "z" | "yaw">;
export type Point = [number, number, number];
const up: Point = [0,1,0];
const white=0xf5f2e8, navy=0x102338, black=0x101725, red=0xe42f43;
const yellow=0xffce36, aqua=0x18e8cd;
const H=HALF_WIDTH;
const origin: Frame={x:0,y:0,z:0,yaw:0};
export const tint=(c:number,k:number)=>{
  const channel=(part:number)=>Math.min(255,Math.round(((c>>part)&255)*k));
  return channel(16)*65536+channel(8)*256+channel(0);
};

/** +u is right in the driver's view. z is the forward distance from the cross section. */
export function at(p:Frame,u:number,h:number,z=0):Point {
  const c=Math.cos(p.yaw),s=Math.sin(p.yaw);
  return [p.x-u*c+z*s,p.y+h,p.z+u*s+z*c];
}

export function finish(scene:Scene,name:string,texture?:string) {
  const m=new StandardMaterial("race:"+name,scene);
  m.backFaceCulling=false;
  m.specularColor.set(.022,.026,.03);
  if(texture && typeof Image!=="undefined") {
    const t=m.diffuseTexture=new Texture(texture,scene,false,false,Texture.TRILINEAR_SAMPLINGMODE);
    t.anisotropicFilteringLevel=4;
  }
  return m;
}

/** One indexed vertex-colour stream per spatial batch, no helper meshes per prop. */
export class Batch {
  private readonly positions:number[]=[];
  private readonly normals:number[]=[];
  private readonly colors:number[]=[];
  private readonly indices:number[]=[];
  private readonly uvs:number[]=[];

  private vertex(p:Point,n:Point,c:number) {
    this.positions.push(p[0],p[1],p[2]);
    this.normals.push(n[0],n[1],n[2]);
    this.colors.push((c>>16)/255,((c>>8)&255)/255,(c&255)/255,1);
  }
  tri(a:Point,b:Point,c:Point,color:number,n:Point=up,tip=color) {
    const i=this.positions.length/3;
    this.vertex(a,n,color); this.vertex(b,n,color); this.vertex(c,n,tip);
    this.indices.push(i,i+1,i+2);
  }
  quad(a:Point,b:Point,c:Point,d:Point,color:number,top=color,n:Point=up) {
    const i=this.positions.length/3;
    this.vertex(a,n,color); this.vertex(b,n,color); this.vertex(c,n,top); this.vertex(d,n,top);
    this.indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  road(a:TrackPoint,b:TrackPoint,start:number,end:number) {
    const repeat=Math.round(TRACK_LENGTH/4)/TRACK_LENGTH;
    this.quad(at(a,-H,0),at(a,H,0),at(b,H,0),at(b,-H,0),0xb8c3d1);
    this.uvs.push(0,start*repeat,H*.5,start*repeat,H*.5,end*repeat,0,end*repeat);
  }
  box(p:Frame,u:number,h:number,z:number,w:number,height:number,depth:number,color:number) {
    const a=at(p,u-w/2,h,z-depth/2),b=at(p,u+w/2,h,z-depth/2);
    const c=at(p,u+w/2,h,z+depth/2),d=at(p,u-w/2,h,z+depth/2);
    const raised=([x,y,z]:Point):Point=>[x,y+height,z];
    const A=raised(a),B=raised(b),C=raised(c),D=raised(d);
    const dark=tint(color,.73);
    this.quad(a,b,B,A,dark,color);
    this.quad(c,d,D,C,dark,color);
    this.quad(a,d,D,A,dark,tint(color,.85));
    this.quad(b,c,C,B,dark,tint(color,.86));
    this.quad(A,B,C,D,tint(color,1.08));
    this.quad(a,b,c,d,tint(color,.54));
  }
  mesh(scene:Scene,name:string,material:StandardMaterial,moving=false) {
    const mesh=new Mesh("race:"+name,scene),data=new VertexData();
    data.positions=this.positions; data.normals=this.normals;
    data.colors=this.colors; data.indices=this.indices;
    if(this.uvs.length) data.uvs=this.uvs;
    data.applyToMesh(mesh);
    mesh.material=material;
    mesh.isPickable=false;
    if(!moving)mesh.freezeWorldMatrix();
    return mesh;
  }
}

const typeface:Record<string,string[]>={
  S:["11111","10000","10000","11111","00001","00001","11111"],
  T:["11111","00100","00100","00100","00100","00100","00100"],
  R:["11110","10001","10001","11110","10100","10010","10001"],
  A:["01110","10001","10001","11111","10001","10001","10001"],
  H:["10001","10001","10001","11111","10001","10001","10001"],
  O:["01110","10001","10001","10001","10001","10001","01110"],
  V:["10001","10001","10001","10001","10001","01010","00100"],
  "0":["01110","10001","10001","10001","10001","10001","01110"],
  "1":["00100","01100","00100","00100","00100","00100","01110"],
  "2":["11110","00001","00001","01110","10000","10000","11111"],
  "3":["11110","00001","00001","01110","00001","00001","11110"],
  "4":["10010","10010","10010","11111","00010","00010","00010"],
  "5":["11111","10000","10000","11110","00001","00001","11110"],
  "6":["01110","10000","10000","11110","10001","10001","01110"],
  "7":["11111","00001","00010","00100","00100","00100","00100"],
  "8":["01110","10001","10001","01110","10001","10001","01110"],
  "9":["01110","10001","10001","01111","00001","00001","01110"],
};

/** Geometric lettering remains crisp from either camera, independent of OS fonts. */
export function writeSign(batch:Batch,p:Frame,text:string,u:number,h:number,z:number,size:number,color:number) {
  for(let i=0;i<text.length;i++) {
    const glyph=typeface[text[i]];
    for(let j=0;j<7;j++){
      const line=glyph[j],y=h+(2.5-j)*size;
      for(let k=0;k<5;k++)if(line[k]==="1"){
        const x=u+(6*i+k-(text.length*6-1)/2)*size+(y-h)*.12;
        const begin=k;
        while(line[k+1]==="1")k++;
        const w=(k-begin+1)*size;
        batch.quad(at(p,x,y,z),at(p,x+w,y,z),at(p,x+w+.12*size,y+size,z),at(p,x+.12*size,y+size,z),color);
      }
    }
  }
}

function chevron(b:Batch,p:Frame,u:number,y:number,z:number,width:number,dir:number,color:number) {
  const f=(x:number,v:number)=>at(p,u+x*width*dir,y+v*width,z);
  for(const s of [-1,1])b.quad(f(-.25,0),f(.46,0),f(-.03,s*.66),f(-.74,s*.66),color);
}

function barrier(b:Batch,a:TrackPoint,c:TrackPoint,side:number,i:number) {
  const type=Math.floor((a.s+50)/126)%3;
  const rail=type===1&&a.s>50&&a.s<TRACK_LENGTH-38;
  const from=(x:number,h:number)=>at(a,(H+x)*side,h);
  const to=(x:number,h:number)=>at(c,(H+x)*side,h);
  const wall=(x:number,y:number,X:number,Y:number,color:number,top=color)=>
    b.quad(from(x,y),to(x,y),to(X,Y),from(X,Y),color,top);
  // The inside edge is exactly the physics boundary. The skirt seals sloping terrain.
  wall(0,-1.7,0,.19,0x353942,0x636977);
  wall(0,.19,.52,.19,0x969da4);
  wall(.52,.19,1.8,-.01,0x9e9fa0,0x696b6c);
  wall(1.8,-.01,1.8,-4,0x464e53);
  if(rail) {
    wall(.04,.2,.04,.86,0x495768,0xb7c4c9);
    for(const y of [.26,.54]){
      wall(.04,y,0,y+.075,0x455665,0x808d99);
      wall(0,y+.075,.04,y+.17,0xe5edef,0x9eacb4);
    }
    if(i%2===0)b.box(a,side*(H+.17),.16,0,.21,.76,.14,navy);
  } else {
    const color=type===2?(i%4<2?white:red):(i%8<4?navy:0x1b4255);
    wall(0,.19,.04,.34,0x808997,white);
    wall(.04,.34,.04,.86,tint(color,.7),color);
    wall(.04,.86,.48,.86,white);
    if(type!==2)wall(.028,.72,.028,.79,i%8<4?aqua:yellow);
    if(i%2===0)wall(.021,.4,.021,.55,white);
  }
  // Alternating concrete kerbs, enamel edge line and dark contact strip.
  wall(0,.021,-.51,.018,i%2?white:red);
  wall(-.53,.014,-.69,.014,white);
  wall(0,.026,-.09,.025,0x222936,0x454954);
  const next=TRACK[(i+7)%TRACK.length];
  const arc=Math.sin(next.yaw-a.yaw);
  if(i%3===0 && side*arc>.17) {
    const p={...a,yaw:sampleTrack(a.s-8).yaw};
    const [x,y,z]=from(.84,.9);
    Object.assign(p,{x,y,z});
    b.box(p,0,-.8,0,.085,1.94,.085,black);
    b.box(p,0,.09,0,1.33,1.1,.12,navy);
    chevron(b,p,0,.64,-.068,.78,-side,yellow);
  }
}

function startingGrid(b:Batch) {
  const p=TRACK[0];
  for(const s of [-1,1]){
    b.box(p,s*(H+.5),-.7,0,.9,7.8,1.12,navy);
    b.box(p,s*(H+.5),.91,-.57,.58,5.63,.045,red);
    for(let y=1;y<5;y++)chevron(b,p,s*(H+.5),y+.51,-.61,.45,-s,white);
  }
  b.box(p,0,5.28,0,2*H+2.35,1.96,1.16,navy);
  b.box(p,0,7.24,0,2*H+2.35,.105,1.16,aqua);
  b.box(p,0,5.27,-.6,2*H+2.35,.115,.08,red);
  writeSign(b,p,"STRAHOV",0,6.31,-.597,.192,white);
  for(const s of [-1,1])for(let i=0;i<4;i++)
    chevron(b,p,s*(4.44+i*.59),6.31,-.61,.73,-s,i%2?aqua:red);
  b.box(p,0,4.52,0,3.98,.8,.42,black);
  for(let i=0;i<3;i++)for(let j=0;j<22;j++){
    const u=-H+j*.5, z=i*.5-.75;
    b.quad(at(p,u,.033,z),at(p,u+.5,.033,z),at(p,u+.5,.033,z+.5),at(p,u,.033,z+.5),
      (j+i)%2?white:black);
  }
  for(let i=0;i<4;i++)for(const u of [-2.25,2.25]){
    const s=-5-8*i;
    const line=(u1:number,u2:number,v1:number,v2:number,color:number)=>{
      const a=sampleTrack(s+v1),c=sampleTrack(s+v2);
      b.quad(at(a,u+u1,.026),at(a,u+u2,.026),at(c,u+u2,.026),at(c,u+u1,.026),color);
    };
    line(-1.36,1.36,2.53,2.68,white);
    line(-1.36,1.36,-2.62,-2.53,yellow);
    for(const x of [-1.36,1.24]){
      line(x,x+.12,1.51,2.53,white);
      line(x,x+.12,-2.53,-1.52,white);
    }
  }
}

function nextGate(scene:Scene,material:StandardMaterial) {
  const b=new Batch();
  for(const s of [-1,1]) {
    const u=s*(H+.14);
    b.box(origin,u,.25,0,.22,4.23,.31,aqua);
    b.box(origin,u,.78,0,.4,3.49,.18,navy);
    for(let i=0;i<3;i++)chevron(b,origin,u,2.1+i*.82,-.22,.55,-s,white);
    b.box(origin,u-s*.62,4.31,0,1.52,.17,.3,aqua);
    b.quad(at(origin,0,5.48),at(origin,s*.82,5.98),
      at(origin,s*.82,6.24),at(origin,0,5.74),aqua);
  }
  return b.mesh(scene,"next-gate",material,true);
}

export function createCircuit(scene:Scene) {
  const asphalt=finish(scene,"asphalt","/textures/surfaces/Asphalt033_1K-JPG_Color.jpg");
  const paint=finish(scene,"track");
  const luminous=finish(scene,"marker");
  luminous.disableLighting=true;
  luminous.emissiveColor.set(1,1,1);
  const road=new Batch();
  const chunk=96;
  for(let start=0;start<TRACK.length;start+=chunk) {
    const b=new Batch();
    for(let i=start;i<Math.min(start+chunk,TRACK.length);i++){
      const a=TRACK[i],c=TRACK[(i+1)%TRACK.length];
      road.road(a,c,a.s,c.s||TRACK_LENGTH);
      for(const side of [-1,1])barrier(b,a,c,side,i);
      if(i%6===0&&a.s>5&&a.s<TRACK_LENGTH-38)
        b.quad(at(a,-.045,.014),at(a,.045,.014),at(c,.045,.014),at(c,-.045,.014),0xe3e2d5);
    }
    b.mesh(scene,"barrier-"+start,paint);
  }
  road.mesh(scene,"road",asphalt);
  const markers=new Batch();
  startingGrid(markers);
  for(let i=1;i<GATES.length;i++){
    const p=GATES[i];
    for(const s of [-1,1]){
      const u=s*(H+.24);
      markers.box(p,u,.1,0,.32,3.32,.37,navy);
      markers.box(p,u,2.99,0,.35,.61,.41,aqua);
      markers.box(p,u,1.87,-.24,.92,.75,.13,navy);
      writeSign(markers,p,String(i).padStart(2,"0"),u,2.24,-.32,.066,white);
    }
  }
  markers.mesh(scene,"grid",paint);
  const gate=nextGate(scene,luminous);
  const lights=Array.from({length:5},(_,i)=>{
    const b=new Batch();
    const p=TRACK[0],x=(i-2)*.74;
    for(let j=0;j<16;j++) {
      const lamp=(k:number)=>at(p,x+.26*Math.cos(k*Math.PI/8),4.94+.26*Math.sin(k*Math.PI/8),-.22);
      b.tri(at(p,x,4.94,-.22),lamp(j),lamp(j+1),white);
    }
    const m=finish(scene,"light-"+i);
    m.disableLighting=true;
    b.mesh(scene,"signal-"+i,m);
    return m;
  });
  let selected=-1,signal=-1;
  return (frame:RaceFrame,index:number)=>{
    // At gate zero the overhead truss and green signals already mark the line.
    const marker=frame.phase==="running"&&index>0&&GATES[index]?index:-1;
    if(selected!==marker){
      selected=marker;
      if(marker>=0){
        const p=GATES[marker];
        gate.position.copyFromFloats(p.x,p.y,p.z);
        gate.rotation.y=p.yaw;
      }
    }
    if(gate.isEnabled()!==(marker>=0))gate.setEnabled(marker>=0);
    const stage=frame.phase==="running"?6:frame.phase==="countdown"?Math.max(1,Math.min(5,Math.ceil((3-frame.countdown)*5/3))):0;
    if(signal===stage)return;
    signal=stage;
    lights.forEach((m,i)=>{
      if(frame.phase==="running")m.emissiveColor.set(.05,1,.54);
      else if(i<stage)m.emissiveColor.set(1,.08,.04);
      else m.emissiveColor.set(.17,.21,.25);
    });
  };
}
