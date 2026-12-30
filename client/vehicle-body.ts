import type { BoundingSphere } from "@babylonjs/core/Culling/boundingSphere";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import "@babylonjs/core/Meshes/instancedMesh";
import type { Scene } from "@babylonjs/core/scene";
import { VEHICLES, vehicleModel, type VehicleModel } from "../shared/vehicle-models";
import { PARKING_SLOTS, groundHeight } from "../shared/terrain";
import { groundRotation } from "../shared/terrain-entities";
import { CAR_SPAWN } from "../shared/world";
import type { CarModelController } from "./assets";
import { writeQuaternion } from "./transform-updates";
import { nozzleRims } from "./vehicle-jets";
import { addFinishUV, coat, Finish } from "./vehicle-finish";
import { apron, deckLip, rocker, sail } from "./vehicle-profiles";
import { compactFascia, compactRails, compactSill, compactStyle, compactWindows, compactWing } from "./vehicle-compact";

type Point = [number, number, number];
export type LampPatch = {
  role: "day" | "beam" | "tail" | "brake" | "stop" | "reverse" | "plate" | "band" | "ink" | "number";
  points: Point[];
};
// Retain the actual near-shell faces once per immutable model. No references
// to scenes, materials, instances or occupants live in these local coordinates.
const lampLayouts = new WeakMap<VehicleModel, LampPatch[]>();
export const lampPatches = (model: VehicleModel): readonly LampPatch[] | undefined => lampLayouts.get(model);
const dark = 0x141923, rubber = 0x20232b, chrome = 0xbcc6cd;
const red = 0xc4222a, white = 0xe7f4ff;
const insetPull = [[.99,.53],[.83,1],[-.83,1],[-.99,.53],[-.99,-.61],[-.8,-1],[.8,-1],[.99,-.61]];

/** Panels baked into a single indexed vertex-colour mesh. The
 * winding hint is a direction out of the panel, including for concave parts. */
export class Panels {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];
  private uvs: number[] = [];

  constructor(private readonly finish=Finish.Trim) {}

  face(points: Point[], color: number, out: Point, top = color,
    surface=this.finish, texels?:UV[], smooth?:Point[]) {
    const [a,b,c] = points;
    const ab = Vector3.FromArray(b).subtractInPlace(Vector3.FromArray(a));
    const ac = Vector3.FromArray(c).subtractInPlace(Vector3.FromArray(a));
    const n = Vector3.Cross(ab,ac).normalize();
    const reverse = Vector3.Dot(n,Vector3.FromArray(out)) < 0;
    if (reverse) n.negateInPlace();
    const first = this.positions.length / 3;
    for (let i=0; i<points.length; i++) {
      this.positions.push(...points[i]);
      if(smooth)this.normals.push(...smooth[i]);
      else this.normals.push(n.x,n.y,n.z);
      if(texels)addFinishUV(this.uvs,surface,...texels[i]);
      else {
        // A continuous projection over adjacent panels, including narrow
        // creases. These envelopes also cover the longest pickup and cockpit.
        const [x,y,z]=points[i];
        const side=Math.abs(n.x)>.65;
        const horizontal=Math.abs(n.y)>.65;
        addFinishUV(this.uvs,surface,side?.5+z/5.4:.5+x/2.1,horizontal?.5+z/5.4:.5+y/4);
      }
      const rgb = i < 2 ? color : top;
      this.colors.push((rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, 1);
      if (i >= 2) this.indices.push(first, first + (reverse ? i : i-1), first + (reverse ? i-1 : i));
    }
  }

  box(x:number,y:number,z:number,w:number,h:number,d:number,color:number) {
    const a=w/2, b=h/2, c=d/2;
    for (const sign of [-1,1]) {
      const X=x+a*sign, Y=y+b*sign, Z=z+c*sign;
      this.face([[X,y-b,z-c],[X,y-b,z+c],[X,y+b,z+c],[X,y+b,z-c]],color,[sign,0,0]);
      this.face([[x-a,Y,z-c],[x+a,Y,z-c],[x+a,Y,z+c],[x-a,Y,z+c]],color,[0,sign,0]);
      this.face([[x-a,y-b,Z],[x+a,y-b,Z],[x+a,y+b,Z],[x-a,y+b,Z]],color,[0,0,sign]);
    }
  }

  mesh(scene:Scene, name:string, material:StandardMaterial, updatable=false) {
    const mesh = new Mesh(name,scene), data = new VertexData();
    data.positions=this.positions;
    data.indices=this.indices;
    data.colors=this.colors;
    data.normals=this.normals;
    if(material.diffuseTexture)data.uvs=this.uvs;
    data.applyToMesh(mesh,updatable);
    mesh.material=material;
    mesh.isPickable=false;
    return mesh;
  }
}

export function paintMaterial(scene:Scene, name:string, textured=true) {
  const mat = new StandardMaterial(name,scene);
  mat.specularColor.set(0.23,0.24,0.26);
  mat.specularPower=48;
  mat.ambientColor.set(0.32,0.32,0.32);
  mat.backFaceCulling=false;
  if(textured)coat(mat);
  return mat;
}

// Longitudinal stations as fractions of half length. The two lower glass
// stations and the ends of the crown are also used by the local cockpit.
function profile(paint:number,rear:number,roof:number,brow:number,screen:number,
  belt:number,slope:number,camber:number,roofWidth:number,nose:number,tail:number,post:number) {
  return {paint,rear,roof,brow,screen,belt,slope,camber,roofWidth,nose,tail,post};
}
const profiles = new Map([
  [VEHICLES.octavia, profile(0x91af3e,-0.868,-0.446,0.154,0.558,0.644,-0.043,0.046,0.767,0.159,0.018,-0.096)],
  [VEHICLES.m5,      profile(0x375d94,-0.642,-0.374,0.099,0.404,0.604,-0.038,0.072,0.764,0.120,0.038,-0.141)],
  [VEHICLES.ranger,  profile(0xcc672c,-0.344,-0.302,0.166,0.482,0.604,-0.062,0.028,0.834,0.085,0.012,0.014)],
  [VEHICLES.yaris,   profile(0xdc3935,-0.921,-0.637,0.145,0.601,0.636,-0.077,0.066,0.711,0.181,0.012,-0.256)],
  [VEHICLES.golf,    profile(0x909da9,-0.928,-0.728,0.238,0.555,0.598,-0.038,0.041,0.807,0.111,0.049,-0.081)],
  [VEHICLES.felicia, profile(0x458983,-0.921,-0.716,0.164,0.496,0.578,-0.008,0.025,0.801,0.098,0.038,-0.074)],
  [VEHICLES.scenic,  profile(0x626c79,-0.912,-0.730,0.281,0.714,0.565,-0.061,0.060,0.790,0.115,0.030,-0.062)],
  [VEHICLES.roadster,profile(0xf4f5f8,-0.783,-0.317,0.119,0.690,0.674,-0.083,0.071,0.692,0.198,0.062,-0.203)],
]);
export const coachwork=(m:VehicleModel)=>profiles.get(m)!;
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const blend=(a:Point,b:Point,t:number):Point=>[mix(a[0],b[0],t),mix(a[1],b[1],t),mix(a[2],b[2],t)];
const tint=(c:number,k:number)=>{
  const channel=(s:number)=>Math.min(255,Math.round(((c>>s)&255)*k));
  return channel(16)*65536+channel(8)*256+channel(0);
};
const ink=0x0b1118;

// Smooth one continuous sheet. Keep separate normals on either side of trim,
// pillar and fender seams. Use the same boundary coordinates as the body.
function sheet(p:Panels,xs:number[],rows:number[],at:(x:number,t:number)=>Point,
  out:Point,surface:Finish,tone:(x:number,X:number,t:number)=>number) {
  const vertices=rows.map(t=>xs.map(x=>at(x,t)));
  const normals=vertices.map((row,j)=>row.map((_,i):Point=>{
    const across=Vector3.FromArray(row[Math.min(i+1,xs.length-1)]).subtractInPlace(Vector3.FromArray(row[Math.max(i-1,0)]));
    const up=Vector3.FromArray(vertices[Math.min(j+1,rows.length-1)][i]).subtractInPlace(Vector3.FromArray(vertices[Math.max(j-1,0)][i]));
    const normal=Vector3.Cross(across,up).normalize();
    if(Vector3.Dot(normal,Vector3.FromArray(out))<0)normal.negateInPlace();
    return [normal.x,normal.y,normal.z];
  }));
  for(let j=1;j<rows.length;j++)for(let i=1;i<xs.length;i++){
    const quad=(source:Point[][])=>[source[j-1][i-1],source[j-1][i],source[j][i],source[j][i-1]];
    const x=xs[i-1],X=xs[i],u=(x+1)/2,U=(X+1)/2,v=rows[j-1],V=rows[j];
    p.face(quad(vertices),tone(x,X,v),out,tone(x,X,V),surface,[[u,v],[U,v],[U,V],[u,V]],quad(normals));
  }
}

// The long-range wheels stay welded to the shell, exactly as in 4359.
function distantTyre(p:Panels,m:VehicleModel,x:number,z:number){
  const n=8,w=0.105,r=m.wheelRadius,s=Math.sign(x);
  const rim=m===VEHICLES.ranger?0.585:m===VEHICLES.felicia?0.59:m===VEHICLES.roadster?0.76:0.694;
  const pt=(side:number,i:number,d:number):Point=>[
    x+side,r+Math.cos(i*2*Math.PI/n)*d,z+Math.sin(i*2*Math.PI/n)*d,
  ];
  for(let i=0;i<n;i++){
    p.face([pt(-w,i,r),pt(w,i,r),pt(w,i+1,r),pt(-w,i+1,r)],dark,[0,Math.cos(i*2*Math.PI/n),Math.sin(i*2*Math.PI/n)]);
    const at=(j:number,t:number)=>pt(s*w,j,t*r);
    p.face([at(i,1),at(i+1,1),at(i+1,rim),at(i,rim)],rubber,[s,0,0]);
    p.face([at(i,rim),at(i+1,rim),at(i,0)],0x87929b,[s,0,0]);
  }
}

// Rings are in the axle plane. Offset is axial depth in metres; radius is a
// fraction of the rolling radius. Both sides share the same rotating source.
export function tyre(p:Panels,m:VehicleModel) {
  const pickup=m===VEHICLES.ranger, bmw=m===VEHICLES.m5, classic=m===VEHICLES.felicia;
  const ev=m===VEHICLES.roadster, rally=m===VEHICLES.yaris, family=m===VEHICLES.scenic;
  const spokes=pickup?6:bmw?10:classic?8:ev?12:rally?9:family?7:5;
  const n=family?44:pickup||ev?40:classic||rally?32:36;
  const radius=m.wheelRadius;
  const rim=pickup?0.586:classic?0.562:ev?0.765:rally?0.721:bmw?0.734:family?0.632:0.688;
  const alloy=classic?0xa9adb2:bmw?0xe0e7eb:rally?0x66737e:pickup?0x848f9b:ev?0x9ca8b7:
    m===VEHICLES.octavia?0x343e4c:0xc2cbd5;
  const point=(angle:number,r:number,x:number):Point=>[x,r*radius*Math.cos(angle),r*radius*Math.sin(angle)];
  const tread:UV[]=[[0,0],[1,0],[1,1],[0,1]];
  const radialAt=(a:number):Point=>[0,Math.cos(a),Math.sin(a)];
  for(let i=0;i<n;i++){
    const a=2*Math.PI*i/n,b=2*Math.PI*(i+1)/n;
    const radial:Point=[0,Math.cos((a+b)/2),Math.sin((a+b)/2)];
    const A=radialAt(a),B=radialAt(b);
    p.face([point(a,1,-0.066),point(b,1,-0.066),point(b,1,0.066),point(a,1,0.066)],
      0x282b31,radial,0x282b31,Finish.Tread,tread,[A,B,B,A]);
    for(const s of [-1,1]){
      const normal:Point=[s,radial[1],radial[2]];
      const ring=(r:number,x:number,R:number,X:number,inner:number,outer:number,finish=Finish.Rubber)=>{
        p.face([point(a,r,s*x),point(b,r,s*x),point(b,R,s*X),point(a,R,s*X)],inner,normal,outer,finish,tread);
      };
      ring(1,0.066,0.982,0.095,0x15181c,0x2d3034);
      ring(0.982,0.095,0.918,0.111,0x303339,0x24272b);
      const bead=rim+.058;
      ring(.918,.111,bead,.117,0x32353a,0x1b2026);
      ring(bead,.117,rim,.104,0x353940,0x101419);
      ring(rim,.104,rim-.016,.112,0x707c8b,alloy,Finish.Alloy);
      ring(rim-.016,.112,rim-.053,.097,alloy,0x47535d,Finish.Alloy);
      const rotor=rim-.113;
      ring(rim-.053,.097,rotor,.071,0x192028,0x090c12);
      ring(rotor,.071,rotor*.64,.074,classic?0x56626b:0x707c87,0x434c55,Finish.Alloy);
      p.face([point(a,rotor*.64,s*.074),point(b,rotor*.64,s*.074),[s*.069,0,0]],ink,[s,0,0],0x475361);
    }
  }
  for(const s of [-1,1]){
    const normal:Point=[s,0,0];
    const split=pickup||m===VEHICLES.octavia||family;
    for(let i=0;i<spokes;i++){
      const delta=Math.PI*2/spokes;
      const angle=i*delta+(bmw?(i%2?-.15:.15):0);
      const turn=ev?0.23:bmw?(i%2?.032:-.032):m===VEHICLES.golf?0.21:classic||pickup?0:0.11;
      const root=delta*(classic?0.31:ev?0.086:pickup?.24:0.17);
      const tip=delta*(classic?0.27:ev?0.061:pickup?.285:split?0.21:0.12);
      const at=(u:number,v:number,depth:number)=>point(angle+u,v,s*depth);
      const A=at(-root,0.152,0.116),B=at(root,0.152,0.116);
      const C=at(turn+tip,rim-0.018,0.106),D=at(turn-tip,rim-0.018,0.106);
      const E=at(turn,rim-0.018,0.114),F=at(0,0.152,0.119);
      if(split){
        const mid=at(turn*0.47,rim*0.62,0.11);
        p.face([A,B,mid],tint(alloy,0.76),normal,alloy);
        p.face([A,mid,at(turn-tip*0.57,rim-0.02,0.104),D],alloy,normal,tint(alloy,0.77),Finish.Alloy);
        p.face([mid,B,C,at(turn+tip*0.57,rim-0.02,0.103)],tint(alloy,0.68),normal,alloy,Finish.Alloy);
      } else {
        p.face([A,F,E,D],alloy,normal,tint(alloy,0.85),Finish.Alloy);
        p.face([F,B,C,E],tint(alloy,0.68),normal,tint(alloy,0.51),Finish.Alloy);
      }
      p.face([B,at(root,0.152,0.088),at(turn+tip,rim-0.018,0.096),C],0x38414a,normal);
      if(!classic&&!rally)p.face([A,D,at(turn-tip,rim-0.018,0.096),at(-root,0.152,0.088)],0x4a535c,normal);
    }
    const cap=(j:number,r:number,depth:number)=>point(j*Math.PI/6,r,s*depth);
    for(let i=0;i<12;i++){
      p.face([cap(i,0.197,0.114),cap(i+1,0.197,0.114),cap(i+1,0.126,0.124),cap(i,0.126,0.124)],alloy,normal,0x727d89);
      p.face([cap(i,0.126,0.124),cap(i+1,0.126,0.124),[0.125*s,0,0]],classic?alloy:ink,normal,0x54606b);
    }
    // Hex bolt heads sit in dark, recessed sockets on the hub flange.
    const studs=classic?4:pickup?6:5;
    for(let i=0;i<studs;i++){
      const centre=point((i+.5)*Math.PI*2/studs,.166,0);
      const hex=(r:number,x:number)=>Array.from({length:6},(_,j):Point=>[
        s*x,centre[1]+r*Math.cos(j*Math.PI/3),centre[2]+r*Math.sin(j*Math.PI/3),
      ]);
      p.face(hex(.012,.123),ink,normal);
      p.face(hex(.008,.126),0x6a717a,normal,alloy,Finish.Alloy);
    }
  }
}

function waist(m:VehicleModel,fraction:number) {
  const k=coachwork(m);
  return m.height*k.belt+k.slope*fraction;
}
export const headlampHeight=(m:VehicleModel)=>{
  const k=coachwork(m);
  return waist(m,k.screen)-k.nose-(m===VEHICLES.ranger?0.108:0.054);
};

/** The greenhouse is a shared boundary for the metal, pillars and glass.
 * Windshield and rear screen interpolate the very same end ribs as the roof. */
function cabin(p:Panels,m:VehicleModel,far:boolean,lamps?:LampPatch[]) {
  const k=coachwork(m), l=m.length/2, a=m.width/2;
  const compact=far?undefined:compactStyle(m);
  const pickup=m===VEHICLES.ranger, ev=m===VEHICLES.roadster, hot=m===VEHICLES.yaris;
  const rs=m===VEHICLES.octavia, sedan=m===VEHICLES.m5;
  const pillar=rs||ev||hot?ink:k.paint;
  const trim=sedan||m===VEHICLES.scenic?chrome:dark;
  const tintLow=ev?0x704128:0x172636, tintHigh=ev?0xd6a259:0x668294;
  const shoulder=(sign:number,t:number):Point=>{
    const f=mix(k.rear,k.screen,t);
    return [sign*a*0.923,waist(m,f),f*l];
  };
  const top=(sign:number,t:number):Point=>{
    const sag=(2*t-1)**2*k.camber;
    // Keep both windscreen junctions, the highest point and the racing
    // decal surface fixed. The pickup roof stays broad and nearly level.
    const flatten=far||!pickup?0:sag*4*t*(1-t)*.77;
    return [sign*a*k.roofWidth*(1-0.055*(2*t-1)**2),
      m.height-0.031-sag+flatten-(hot?0.071*(1-t):0),mix(k.roof,k.brow,t)*l];
  };
  const bow=(x:number,t:number):Point=>{
    const v=top(x,t);
    v[1]+=0.031*(1-(far?x*x:x**4));
    if(hot) v[1]+=0.071*(1-t)*(1-x*x)*4*t*(1-t);
    return v;
  };
  const post=(k.post-k.rear)/(k.screen-k.rear);
  const rails=compact&&compactRails(compact,post,(k.post-k.roof)/(k.brow-k.roof));
  const cWidth=hot?0.217:m===VEHICLES.golf?0.161:pickup?0.046:sedan?0.069:0.081;
  const cTop=cWidth*(m===VEHICLES.golf ? 0.62:!far&&rs?1.92:1);
  // One ribbon between successive pairs of stations, never a plate floating
  // over the glass. Include all upper corners in the roof tessellation.
  const stations:[number,number,number][]=[];
  if(!rails){
    stations.push([0,0,k.paint],[cWidth,cTop,tintLow]);
    if(!far&&rs)stations.push([.211,.256,ink],[.223,.281,tintLow]);
    if(!far&&pickup) {
      // The top edge of the double cab is substantially shorter than the sill.
      // Project the centre post back to the door seam to keep it near vertical.
      const atRoof=(k.post-k.roof)/(k.brow-k.roof);
      stations.push([post-.029,atRoof-.042,ink],[post+.029,atRoof+.042,tintLow]);
    } else if(!ev)stations.push([post-0.023,post-0.009,ink],[post+0.023,post+0.054,tintLow]);
    if(m===VEHICLES.scenic)stations.push([0.837,0.89,dark],[0.853,0.909,tintLow]);
    stations.push([0.964,0.958,pillar],[1,1,pillar]);
  }
  const ts=rails ? rails.map(r=>r[1]) : Array.from(new Set([
    ...stations.map(s=>s[1]),...(far?[0.5]:[0.039,0.184,0.318,0.5,0.674,0.826,0.981]),
  ])).sort((a,b)=>a-b);
  const xs=far?[-1,0,1]:[-1,-.958,-.898,-.77,-.596,-.38,0,.38,.596,.77,.898,.958,1];
  if(!far)sheet(p,xs,ts,bow,[0,1,0],Finish.Enamel,()=>hot||ev?0x1e2936:k.paint);
  else for(let i=1;i<ts.length;i++)for(let j=1;j<xs.length;j++){
    const u=ts[i-1],v=ts[i],x=xs[j-1],X=xs[j];
    p.face([bow(x,u),bow(X,u),bow(X,v),bow(x,v)],hot||ev ? 0x1e2936:k.paint,[0,1,0]);
  }
  for(const sign of [-1,1]) {
    const end=sign>0 ? 1:0;
    const screen=(x:number,v:number)=>{
      const pt=blend(shoulder(x,end),bow(x,end),v);
      if(!far){
        const curve=Math.sin(Math.PI*v)*(1-x*x);
        pt[1]+=curve*(pickup?0.014:0.049);
        pt[2]+=sign*curve*(ev?0.059:0.032);
      }
      return pt;
    };
    if(lamps && sign<0 && !pickup && !hot && m!==VEHICLES.golf){
      // The centre stop strip follows the rake above the race number.
      for(const x of [-.25,0])lamps.push({role:"stop",points:[
        screen(x,.88),screen(x+.25,.88),screen(x+.25,.939),screen(x,.939),
      ]});
    }
    if(far)for(let i=1;i<xs.length;i++) {
      const x=xs[i-1],X=xs[i];
      p.face([screen(x,0),screen(X,0),screen(X,1),screen(x,1)],tintLow,[0,1,sign],tintHigh);
    } else {
      const bands=[0,.059,.19,.36,.54,.72,.868,.936,1];
      const tone=ev?[ink,0x765040,0x8e6034,0x9a6838,0xa67649,0xbb915a,0xdeb876,0xb39869,0x312c29]:
        [0x142232,0x243b4d,0x2b435a,0x344c69,0x405e78,0x577792,0x7798b1,0x6889a0,0x172535];
      sheet(p,xs,bands,screen,[0,1,sign],Finish.Glass,(_x,_X,v)=>tone[bands.indexOf(v)]);
      // Resting wipers follow the compound curvature of the windscreen.
      if(sign>0)for(const s of [-1,1])for(let i=0;i<7;i++){
        const wiper=(n:number,h:number)=>{
          const pt=screen(.445*s+(n/7-.5)*.764,.083+.057*n/7+h);
          pt[1]+=.01; pt[2]+=.008;
          return pt;
        };
        p.face([wiper(i,0),wiper(i+1,0),wiper(i+1,.013),wiper(i,.013)],ink,[0,1,1],0x38444f,Finish.Rubber);
      }
      if(sign<0&&compact&&!ev) {
        const blade=(n:number,v:number)=>{
          const pt=screen(-.16+n*.132,.105+.009*n+v);
          pt[1]+=.006;pt[2]-=.011;
          return pt;
        };
        for(let i=0;i<6;i++)
          p.face([blade(i,0),blade(i+1,0),blade(i+1,.023),blade(i,.023)],ink,[0,0,-1],0x38414f,Finish.Rubber);
        const [x,y,z]=blade(0,.01);
        p.box(x,y,z+.008,.043,.027,.037,dark);
      }
    }
    const outer:Point=[sign,0,0];
    const pane=(u:number,v:number,extra=0):Point=>{
      const pt=blend(shoulder(sign,u),top(sign,u),v);
      pt[0]+=sign*(extra+(far?0:0.025*Math.sin(Math.PI*v)*Math.sin(Math.PI*u)));
      return pt;
    };
    if(rails&&compact)compactWindows(p,rails,sign,compact,k.paint,shoulder,top);
    else for(let i=1;i<ts.length;i++){
      const u=ts[i-1],v=ts[i];
      const index=stations.findIndex(([,upper])=>upper>=v);
      const [x,t,color]=stations[index-1], [X,T]=stations[index];
      const bottom=(s:number)=>mix(x,X,(s-t)/(T-t));
      if(far)p.face([pane(bottom(u),0),pane(bottom(v),0),pane(v,1),pane(u,1)],color,outer,color===tintLow?tintHigh:color);
      else {
        const glass=color===tintLow;
        // The pane and both adjacent pillars must share all their edge
        // points. Otherwise a raked post can leave narrow daylight gaps.
        const row=glass||rs||sedan||pickup?[0,.155,.4,.65,.856,1]:[0,.4,1];
        const L=(u-t)/(T-t),R=(v-t)/(T-t);
        const edge=(x:number,h:number)=>pane(mix(bottom(x),x,h),h);
        const inkAt=(h:number)=>{
          if(!glass)return color;
          const tone=h===1?tintHigh:h>.58?ev?0xb0874d:0x526f85:h>.2?ev?0x95663e:0x314858:tintLow;
          return X<=post&&(rs||pickup)?tint(tone,.54):tone;
        };
        for(let j=1;j<row.length;j++){
          const h=row[j-1],H=row[j];
          p.face([edge(u,h),edge(v,h),edge(v,H),edge(u,H)],inkAt(h),outer,inkAt(H),
            glass?Finish.Glass:Finish.Enamel,[[L,h],[R,h],[R,H],[L,H]]);
        }
      }
    }
    if(sedan) {
      // Return the base of the rear window towards the front door.
      p.face([pane(0.042,0,0.019),pane(0.158,0,0.019),pane(0.044,0.245,0.019)],k.paint,outer);
      if(!far) {
        p.face([pane(.134,0,.023),pane(.168,0,.023),pane(.071,.23,.023),pane(.062,.21,.023)],chrome,outer);
        p.face([pane(.065,.21,.021),pane(.077,.23,.021),pane(.074,.95,.021),pane(.063,.95,.021)],chrome,outer);
      }
    }
    for(const dir of [-1,1]){
      const e=dir===1 ? 1:0;
      const rim=(s:number,v:number):Point=>{
        const pt=blend(shoulder(sign*s,e),bow(sign*s,e),v);
        pt[2]+=dir*0.004;
        return pt;
      };
      const backing=dir===1||compact==="electric"?pillar:k.paint;
      p.face([rim(0.942,0),rim(1,0),rim(1,1),rim(0.944,1)],backing,[0,0,dir]);
    }
    if(!far&&!compact) {
      const start=sedan?.151:cWidth;
      p.face([pane(start,0,0.01),pane(0.98,0,0.01),pane(0.98,0.032,0.01),pane(start,0.032,0.01)],trim,outer);
      for(let j=1;j<ts.length;j++){
        const u=ts[j-1],v=ts[j];
        const surround=sedan&&u>=cTop&&v<=.958?chrome:pillar;
        p.face([pane(u,0.936,0.009),pane(v,0.936,0.009),pane(v,1,0.009),pane(u,1,0.009)],surround,outer);
      }
    }
    if(!far) {
      const z=l*k.screen-(pickup?0.325:0.24),y=waist(m,k.screen)+0.056;
      p.box(sign*(a-0.11),y,z,0.15,0.042,0.082,ink);
      // Rounded mirror housing with an inset glass face, tapered towards the nose.
      const housing=pickup||rs||compact==="rally"||compact==="classic"?dark:k.paint;
      const ring=(scale:number,depth:number):Point[]=>Array.from({length:10},(_,i)=>{
        const angle=i*Math.PI/5;
        return [sign*(a-0.085+scale*0.085*Math.cos(angle)),y+0.049+
          scale*0.05*Math.sin(angle),z+depth];
      });
      const cap=ring(0.52,0.079),shoulder=ring(1,0.011);
      const lip=ring(0.96,-0.062),glass=ring(0.84,-0.068);
      for(let j=0;j<10;j++){
        const next=(j+1)%10;
        const outward:Point=[sign*Math.cos((j+0.5)*Math.PI/5),Math.sin((j+0.5)*Math.PI/5),0];
        p.face([cap[j],shoulder[j],shoulder[next],cap[next]],housing,outward);
        p.face([shoulder[j],lip[j],lip[next],shoulder[next]],j<5?housing:rubber,outward);
        p.face([lip[j],glass[j],glass[next],lip[next]],ink,[0,0,-1]);
      }
      p.face(cap,housing,[0,0,1]);
      p.face(glass,0x90b8cf,[0,0,-1],0x456573,Finish.Glass,
        glass.map((_,i)=>[.5+.5*Math.cos(i*Math.PI/5),.5+.5*Math.sin(i*Math.PI/5)]));
    }
    if(pickup){
      const A=top(sign,0),B=shoulder(sign,0);
      if(far)p.face([A,B,[B[0],B[1],B[2]-0.468],[A[0],A[1]-0.01,A[2]-0.196]],chrome,outer,0x697580);
      else {
        sail(p,sign,A,B);
        p.box(sign*a*0.723,m.height-0.027,0.5*l*(k.roof+k.brow),0.047,0.054,l*(k.brow-k.roof),0x526171);
      }
    }
  }
  if(pickup) {
    const roof=top(1,0);
    p.box(0,roof[1]-0.024,roof[2]-0.096,2*roof[0],0.045,0.19,chrome);
    if(lamps)stopStrip(lamps,roof,.191,.024,.026);
  }
  if(hot||m===VEHICLES.golf) {
    const back=top(1,0);
    if(!far)compactWing(p,back,hot?"rally":"golf",k.paint);
    else p.box(0,back[1]+0.013,back[2]-0.079,back[0]*2+0.068,0.043,hot?0.265:0.175,hot?ink:k.paint);
    p.box(0,back[1]-0.013,back[2]-0.16,0.41,0.016,0.029,red);
    // The Yaris wing overhangs its brake housing. Route the illuminated
    // strip to the trailing edge so it stays visible from the chase view.
    if(lamps)stopStrip(lamps,back,hot?.2115:.1745,hot?-.007:.013,.016);
  }
}

function stopStrip(lamps:LampPatch[],roof:Point,offset:number,drop:number,height:number) {
  const y=roof[1]-drop,z=roof[2]-offset;
  lamps.push({role:"stop",points:[[-.205,y-height/2,z],[.205,y-height/2,z],
    [.205,y+height/2,z],[-.205,y+height/2,z]]});
}

// Map cut-outs to the same curved nose/tail as the underlying metal.
// Values on the drawing are fractions of half-width and of bumper height.
type UV = [number,number];
// The last body station must remain behind the glass/deck join even
// on the two short hatchbacks. Round the corners inside the fixed envelope.
function bumperRadius(m:VehicleModel,far:boolean){
  if(far)return 0.119;
  const room=(1+coachwork(m).rear)*m.length/2-0.045;
  return Math.min(m===VEHICLES.felicia?0.13:m===VEHICLES.ranger?0.164:0.226,room/0.923**4);
}
function endPanel(p:Panels,m:VehicleModel,sign:number,far:boolean,lamps?:LampPatch[]){
  const k=coachwork(m),half=m.width/2, z=m.length/2, front=sign>0;
  const pickup=m===VEHICLES.ranger, classic=m===VEHICLES.felicia, hot=m===VEHICLES.yaris;
  const ev=m===VEHICLES.roadster, rs=m===VEHICLES.octavia, bmw=m===VEHICLES.m5;
  const scenic=m===VEHICLES.scenic, golf=m===VEHICLES.golf;
  const paint=k.paint,base=m.clearance;
  const high=front?waist(m,k.screen)-k.nose:waist(m,k.rear)-k.tail;
  const height=high-base,bend=bumperRadius(m,far);
  const point=(x:number,y:number,offset=0):Point=>[
    x*half,base+y*height,
    sign*Math.min(z,z-0.032-bend*x**4-0.044*(1-y)**3+offset+
      (far?0:0.003*Math.sin(Math.PI*y)*Math.max(0,1-(x/0.923)**2))),
  ];
  const out:Point=[0,0,sign];
  const compact=far?undefined:compactStyle(m);
  const panel=(color:number,path:UV[],offset=0.012,upper=color,
    finish=color===chrome?Finish.Alloy:color===white||color===red?Finish.Lens:Finish.Trim,role?:LampPatch["role"])=>{
    const patch=(pts:Point[])=>{
      p.face(pts,color,out,upper,finish);
      if(role)lamps?.push({role,points:pts});
    };
    // Wide trims need intermediate stations to follow the bumper undulation.
    // Avoid a single chord cutting through the more convex metal surface.
    if(offset>0 && path.length===4) {
      const [a,b,c,d]=path;
      const span=Math.max(Math.abs(a[0]-b[0]),Math.abs(c[0]-d[0]));
      const n=far?(span>0.9?4:1):span>1.1?6:span>0.58?4:span>0.27?2:1;
      const at=(u:UV,v:UV,j:number)=>point(mix(u[0],v[0],j/n),mix(u[1],v[1],j/n),offset);
      for(let i=0;i<n;i++)patch([at(a,b,i),at(a,b,i+1),at(d,c,i+1),at(d,c,i)]);
    } else if(!far && path.length>4 && path.length<=7) {
      // The deep polygonal grille follows the convex nose. A single flat
      // fan anchored at the side could disappear behind the centre bumper.
      const centre=point(path.reduce((n,a)=>n+a[0],0)/path.length,
        path.reduce((n,a)=>n+a[1],0)/path.length,offset);
      for(let i=0;i<path.length;i++){
        const a=path[i],b=path[(i+1)%path.length];
        const steps=Math.max(1,Math.ceil(Math.abs(a[0]-b[0])/0.25));
        let prev=point(...a,offset);
        for(let j=1;j<=steps;j++) {
          const next=point(mix(a[0],b[0],j/steps),mix(a[1],b[1],j/steps),offset);
          patch([prev,next,centre]);
          prev=next;
        }
      }
    } else patch(path.map(([x,y])=>point(x,y,offset)));
  };
  const rect=(color:number,x:number,y:number,w:number,h:number,offset?:number,role?:LampPatch["role"])=>{
    panel(color,[[x-w/2,y-h/2],[x+w/2,y-h/2],[x+w/2,y+h/2],[x-w/2,y+h/2]],offset,undefined,undefined,role);
  };
  const disk=(color:number,x:number,y:number,r:number,offset:number)=>{
    const pts:UV[]=[];
    const count=far?6:12;
    for(let i=0;i<count;i++){
      const angle=2*Math.PI*i/count;
      pts.push([x+r*Math.cos(angle),y+r*half/height*Math.sin(angle)]);
    }
    panel(color,pts,offset);
  };
  // A machined surround, with a reveal bridging metal and the inner
  // grille. Work directly in the curved fascia coordinates.
  const surround=(path:UV[],color:number,lip:number,recess:number,finish=Finish.Alloy)=>{
    const cx=path.reduce((sum,v)=>sum+v[0],0)/path.length;
    const cy=path.reduce((sum,v)=>sum+v[1],0)/path.length;
    const inside=([x,y]:UV)=>point(mix(x,cx,0.079),mix(y,cy,0.13),recess);
    for(let i=0;i<path.length;i++){
      const a=path[i],b=path[(i+1)%path.length];
      const steps=Math.ceil(Math.abs(a[0]-b[0])/.111)||1;
      let left=a;
      for(let j=1;j<=steps;j++){
        const right:UV=[mix(a[0],b[0],j/steps),mix(a[1],b[1],j/steps)];
        p.face([point(...left,lip),point(...right,lip),inside(right),inside(left)],
          color,out,tint(color,.45),finish);
        left=right;
      }
    }
  };
  const projector=(x:number,y:number,r:number)=>{
    // Recessed dark sleeve, polished or illuminated bezel and a convex lens.
    // Keep the lens inside the bumper envelope even on the inner M5 lights.
    const n=16;
    const polar=(i:number,scale:number):UV=>[Math.cos(i*2*Math.PI/n)*scale,Math.sin(i*2*Math.PI/n)*scale];
    const position=(i:number,scale:number,depth:number)=>{
      const [u,v]=polar(i,scale);
      return point(x+u*r,y+v*r*half/height,depth);
    };
    const lensUV=(i:number,t:number):UV=>{
      const [u,v]=polar(i,t);
      return [.5+u*.5,.5+v*.5];
    };
    for(let j=0;j<n;j++){
      const ring=(i:number)=>[position(i,1.14,.024),position(i,1,.031),position(i,.78,.036),
        position(i,.66,.033),position(i,.43,.039)];
      const a=ring(j),b=ring(j+1);
      const rim=bmw?0xffecc0:j<8?0x74899a:0xd8e9fa;
      p.face([a[0],b[0],b[1],a[1]],ink,out,0x718496,Finish.Trim);
      p.face([a[1],b[1],b[2],a[2]],rim,out,white,Finish.Alloy);
      p.face([a[2],b[2],b[3],a[3]],0x527086,out,ink,Finish.Trim);
      p.face([a[3],b[3],b[4],a[4]],0x253f57,out,0x567997,Finish.Lens,
        [lensUV(j,1),lensUV(j+1,1),lensUV(j+1,.65),lensUV(j,.65)]);
      p.face([a[4],b[4],point(x,y,.042)],j<6?white:0x5784a9,out,0xcfeaff,Finish.Lens,
        [lensUV(j,.65),lensUV(j+1,.65),[.5,.5]]);
      if(lamps) {
        lamps.push({role:"day",points:[a[1],b[1],b[2],a[2]]});
        lamps.push({role:"beam",points:[a[3],b[3],b[4],a[4]]});
        lamps.push({role:"beam",points:[a[4],b[4],point(x,y,.042)]});
      }
    }
  };
  // Light guides and grille vanes are lofted along the fascia. Follow its
  // fourth-power bend on every rib, including the outer corners.
  const blade=(s:number,u:number,U:number,v:number,V:number,h:number,light:number,shade:number,depth:number)=>{
    const n=Math.ceil(Math.abs(U-u)*14);
    const at=(i:number,t:number,d:number)=>point(s*mix(u,U,i/n),mix(v,V,i/n)+h*t,d);
    const surface=front&&light!==white?Finish.Alloy:Finish.Lens;
    for(let i=0;i<n;i++){
      const a=at(i,0,depth),b=at(i+1,0,depth);
      const c=at(i+1,1,depth-.003),d=at(i,1,depth-.003);
      p.face([a,b,c,d],light,out,shade,surface,[[0,0],[1,0],[1,1],[0,1]]);
      if(surface===Finish.Lens)lamps?.push({role:front?"day":"tail",points:[a,b,c,d]});
      p.face([a,b,at(i+1,-.4,depth-.008),at(i,-.4,depth-.008)],shade,[0,-1,sign],ink,Finish.Trim);
    }
  };
  const cols=far?[-0.923,-0.65,0,0.65,0.923]:[-0.923,-0.83,-0.72,-0.6,-0.43,0,0.43,0.6,0.72,0.83,0.923];
  const rows=far?[0,0.19,1]:[0,0.115,0.214,0.42,0.51,0.58,0.72,0.93,1];
  for(let i=1;i<cols.length;i++) {
    const x=cols[i-1],X=cols[i];
    for(let j=1;j<rows.length;j++){
      const y=rows[j-1],Y=rows[j];
      const plastic=classic && Y<=0.51 || pickup && front && Y<=0.51 || Y<=0.115;
      const color=plastic ? rubber:paint;
      const light=(v:number)=>.68+.36*Math.sin(v*1.74);
      const low=far?(j===1?.57:j===2?.76:.91):light(y);
      panel(tint(color,low),[[x,y],[X,y],[X,Y],[x,Y]],0,tint(color,far?1.04:light(Y)),
        plastic?Finish.Rubber:Finish.Enamel);
    }
  }
  // Body-width registration plate, neutral and unnumbered.
  const plate=(v:number)=>{
    rect(0xd9dfe1,0,v,0.488/half,0.104/height,0.031,front?undefined:"plate");
    if(!far) {
      rect(0x304b86,0.22/half,v,0.042/half,0.104/height,0.0316,front?undefined:"band");
      rect(0x3e4655,0,v,0.27/half,0.019/height,0.032,front?undefined:"ink");
    }
  };
  // Endpoints at the exact collision length, even when trim is simplified.
  const lip=front ? 0.076 : 0.083;
  const edge=classic?0.905:0.863;
  const segments=far?2:4;
  for(let i=-segments;i<segments;i++){
    const a=edge*i/segments,b=edge*(i+1)/segments;
    // Leave room for the bottom of the stamped inlet and skid plate.
    const top=!far&&front?.04:lip+0.066;
    const bumper=(x:number,v:number):Point=>[half*x,base+v*height,sign*(z-(far?0.148:bend)*x**4)];
    p.face([bumper(a,0),bumper(b,0),bumper(b,top),bumper(a,top)],ink,out,rubber);
    p.face([bumper(a,top),bumper(b,top),point(b,top),point(a,top)],rubber,[0,1,0]);
    if(i===-segments||i===segments-1) {
      const x=i<0?a:b;
      p.face([bumper(x,0),point(x,0),point(x,top),bumper(x,top)],rubber,[Math.sign(x),0,0]);
    }
  }
  if(compact)compactFascia(p,compact,front,point,paint);
  else if(!far)apron(p,m,front,point,paint);
  if(!front) {
    plate(pickup?0.25:0.53);
    if(!far){
      const v=pickup?.414:.356,c=tint(paint,.56);
      panel(c,[[-.8595,v-.0075],[.8595,v-.0075],[.8595,v+.0075],[-.8595,v+.0075]],.012,c,Finish.Enamel);
    }
    if(pickup&&!far)rect(dark,0,0.843,0.281,0.112,0.017);
    if(far&&(rs||bmw||ev))p.box(0,high+0.015,-z+0.099,half*1.65,0.032,0.12,rs||ev?ink:k.paint);
    if((hot&&!compact)||ev) rect(ink,0,0.791,1.53,0.167);
    if(ev) rect(0xe42d38,0,0.813,1.64,0.042,0.02,"tail");
    for(const s of [-1,1]){
      const side=(c:number,pts:UV[],d=0.019,role?:LampPatch["role"])=>panel(c,pts.map(([x,y])=>[s*x,y]),d,undefined,undefined,role);
      const upright=pickup||classic||scenic;
      const mid=upright?(scenic?.71:.64):.77;
      if(upright){
        const y=scenic?0.71:0.64;
        rect(red,s*0.785,y,0.199,0.526,0.021);
        rect(0xf38949,s*0.785,y+0.132,0.175,0.118,0.024);
        rect(white,s*0.785,y-0.067,0.175,0.072,0.025,"reverse");
        lamps?.push({role:"brake",points:[point(s*.707,y-.215,.038),point(s*.866,y-.215,.038),
          point(s*.866,y-.128,.038),point(s*.707,y-.128,.038)]});
        if(!far)surround([[s*.68,mid-.27],[s*.89,mid-.27],[s*.89,mid+.27],[s*.68,mid+.27]],0x65121f,.026,.014,Finish.Lens);
      } else {
        const inner=hot?0.43:bmw?0.338:golf?0.414:0.294;
        const shape:UV[]=!far&&rs?[[.279,.8],[.654,.677],[.868,.656],[.901,.911],[.414,.932]]:
          !far&&bmw?[[.328,.688],[.487,.609],[.87,.579],[.904,.925],[.395,.93]]:
          [[inner,0.737],[0.871,0.633],[0.897,0.898],[inner+0.086,0.916]];
        side(0xa21722,shape);
        side(0xff3d3a,[[inner+0.06,0.826],[0.823,0.768],[0.879,0.852],[inner+0.09,0.885]],0.024,"brake");
        if(!far) {
          surround(shape.map(([x,y])=>[x*s,y]),0x65121f,.026,.014,Finish.Lens);
          rect(0xffcab6,s*0.711,0.733,0.183,0.033,0.029,"reverse");
          if(golf)rect(ink,s*.598,.8,.014,.193,.029);
        }
      }
      if(!far) {
        if(upright){
          for(const yy of [-.19,-.146,.01,.053,.209])
            blade(s,.707,.866,mid+yy,mid+yy,.023,0xff5948,0xa91221,.034);
        } else {
          const start=rs?.38:bmw?.427:hot?.538:.483;
          blade(s,start,.847,.883,.845,.022,0xff8871,0xe81c25,.031);
          blade(s,.851,.819,.855,.704,.02,0xff5747,0xe71e2b,.032);
          blade(s,.821,start+.048,.71,rs?.782:.748,.019,0xff463f,0xb40e22,.031);
          if(rs||golf||bmw)for(let j=0;j<5;j++){
            const u=.573+j*.043,y=.823-.009*j;
            blade(s,u,u+.023,y,y-.003,.021,0xffbd9b,0xea432e,.034);
          }
        }
        // Wrap the stop lamp over the shoulder of the body.
        const q=point(0.919*s,mid);
        const outerX=half*0.962*s;
        const y0=q[1]-0.037,y1=q[1]+0.042;
        const inner=q[2]+(pickup?0.083:0.212);
        const shoulder:Point[]=[[q[0],y0,q[2]-0.012],[outerX,y0+0.019,inner],
          [outerX,y1-0.005,inner],[q[0],y1,q[2]-0.012]];
        p.face(shoulder,0xa01e2c,[s,0,-1],0xef4437);
        lamps?.push({role:"tail",points:shoulder});
        if(!rs)rect(red,s*0.691,.256,0.21,0.035,0.022);
        if(bmw||hot)for(const x of bmw?[0.456,0.572]:[0.622]){
          disk(chrome,s*x,0.18,0.059,0.057);
          disk(ink,s*x,0.18,0.044,0.061);
        }
        else if(rs) {
          const mouth:UV[]=[[.452,.164],[.666,.164],[.685,.177],[.685,.235],[.663,.248],[.42,.248]];
          side(ink,mouth,.047);
          surround(mouth.map(([x,y])=>[s*x,y]),chrome,.053,.047);
        }
      }
    }
    if(!far&&compact!=="classic"&&compact!=="rally")
      rect(chrome,0,pickup?0.727:0.688,0.157,0.038,bmw?.027:.023);
    return;
  }
  if(far){
    if(rs||hot||ev) {
      const width=hot?0.69:ev?0.797:0.52;
      panel(ink,[[-width,0.118],[width,0.118],[width-0.054,hot?0.628:0.401],[-width+0.054,hot?0.628:0.401]],0.016);
    } else rect(ink,0,0.275,pickup?1.13:1.03,0.216,0.013);
  }
  if(rs){
    panel(ink,[[-0.408,0.612],[0.408,0.612],[0.533,0.882],[0.382,0.983],[-0.382,0.983],[-0.533,0.882]]);
    if(!far) {
      surround([[-0.408,0.612],[0.408,0.612],[0.533,0.882],[0.382,0.983],[-0.382,0.983],[-0.533,0.882]],0x51616d,0.025,0.013);
      for(let i=-7;i<=7;i++) {
        const x=i*0.057;
        rect(0x44525e,x,0.794,0.014,0.276,0.018);
        p.face([point(x,0.654,0.019),point(x,0.932,0.019),point(x+0.008,0.925,0.011),point(x+0.008,0.651,0.011)],
          0x24333c,out,0x24333c,Finish.Trim);
      }
    }
  } else if(pickup) {
    panel(0x222930,[[-0.383,0.422],[0.383,0.422],[0.586,0.761],[0.45,0.984],[-0.45,0.984],[-0.586,0.761]]);
    for(const t of [0.552,0.722,0.89]){
      const width=far?.92:t===.552?.888:1.013;
      rect(far?0x4e5357:0x76808a,0,t,width,far?.044:.084,0.02);
    }
    if(!far)surround([[-0.383,0.422],[0.383,0.422],[0.586,0.761],[0.45,0.984],[-0.45,0.984],[-0.586,0.761]],0x657482,0.027,0.012);
    rect(0x1e3755,0,0.717,0.23,0.107,0.026);
  } else if(!compact&&(golf||classic)) {
    rect(ink,0,0.807,1.557,classic?0.325:0.26);
    for(const y of classic?[0.748,0.82,0.89]:[0.736,0.925])
      rect(classic?0x46525a:chrome,0,y,1.088,0.02,0.019);
    if(golf)disk(chrome,0,0.809,0.068,0.024);
  } else if(far&&scenic) {
    panel(chrome,[[-0.079,0.79],[0,0.62],[0.079,0.79],[0,0.966]],0.014);
    panel(ink,[[-0.036,0.79],[0,0.695],[0.036,0.79],[0,0.894]],0.019);
  }
  for(const s of [-1,1]){
    const side=(color:number,pts:UV[],offset=0.022,upper=color,role?:LampPatch["role"])=>
      panel(color,pts.map(([x,y])=>[x*s,y]),offset,upper,undefined,role);
    if(bmw) {
      const kidney=(w:number,y:number):UV[]=>[[0.038,0.651+y],[w-0.038,0.632+y],[w,0.693+y],[w,0.878-y],[w-0.037,0.93-y],[0.051,0.929-y],[0.023,0.858-y]];
      side(chrome,kidney(0.318,0),0.012);
      if(!far)surround(kidney(0.319,0).map(([x,y])=>[s*x,y]),chrome,0.027,0.016);
      side(ink,kidney(0.298,0.026),0.017);
      if(!far) for(let j=0;j<5;j++)rect(0x4c5d6e,s*(0.084+0.041*j),0.782,0.01,0.228,0.021);
      side(dark,[[0.346,0.675],[0.795,0.656],[0.918,0.966],[0.478,0.927],[0.337,0.861]],0.016);
      if(far)rect(white,s*0.572,0.79,0.285,0.139,0.024);
      else for(const x of [.482,.684])projector(s*x,.788,.067);
    } else if(scenic) {
      if(far)side(ink,[[0.139,0.637],[0.493,0.637],[0.56,0.892],[0.09,0.908]],0.014);
      side(chrome,[[0.487,0.596],[0.872,0.651],[0.902,0.966],[0.642,0.886]],0.021,white);
      if(!far)for(const x of [0.652,0.781])disk(0xecf5fd,s*x,0.728,0.049,0.025);
    } else if(classic||pickup) {
      rect(0x26323b,s*0.714,0.802,0.378,0.29,0.019);
      rect(white,s*0.713,0.8,0.338,0.204,0.023);
      rect(classic?0xf0a33b:chrome,s*0.828,0.8,0.065,0.19,0.026);
    } else {
      const inside=hot?0.308:ev?0.423:0.5;
      const base=hot?0.69:ev?0.842:0.706;
      side(ink,[[inside,base],[0.789,base-0.017],[0.915,0.971],[inside+0.069,0.91]],0.015);
      side(white,[[inside+0.049,base+0.029],[0.762,base+0.022],[0.871,0.907],[inside+0.096,0.859]],0.021,0x899da8,ev?"beam":undefined);
      if(!far && !ev){
        rect(0x3f5366,s*0.65,0.798,0.082,0.084,0.026);
        if(rs)rect(ink,s*0.728,0.805,0.018,0.154,0.027);
      }
    }
    if(!far) {
      if(scenic) {
        projector(s*0.652,0.728,0.06);
        projector(s*0.781,0.748,0.061);
      } else if(!bmw&&!ev) {
        projector(s*(hot?0.581:0.654),0.794,classic?0.055:0.053);
        if(pickup||classic)projector(s*0.766,0.804,0.043);
      }
      if(ev){
        blade(s,.493,.858,.872,.921,.018,white,0xa9d2ef,.029);
      } else if(classic||pickup) {
        for(let j=0;j<4;j++)blade(s,.804,.86,.72+.046*j,.72+.046*j,.017,
          classic?0xffb448:0xf9f6e0,0xe77d23,.031);
      } else if(!bmw){
        const start=hot?.379:scenic?.565:.557;
        blade(s,start,.843,hot?.864:.883,.911,.019,white,0x9bc3dc,.033);
        blade(s,.842,.781,.91,.78,.018,white,0x829db2,.034);
        if(rs||golf)for(let i=0;i<4;i++){
          const u=.746+i*.018;
          blade(s,u,u+.011,.833+i*.011,.834+i*.011,.02,white,0x9dc6da,.032);
        }
      }
      const y=ev?0.887:classic?0.805:0.838;
      const edge=point(s*0.872,y,0.02);
      const outer:Point=[s*half*0.961,edge[1]+0.018,edge[2]-(classic?0.095:0.153)];
      const size=ev?0.014:0.041;
      p.face([[edge[0],edge[1]-size,edge[2]],[outer[0],outer[1]-0.013,outer[2]],outer,
        [edge[0],edge[1]+size,edge[2]]],ev?ink:0x9eaeb7,[s,0,1],white);
    }
    if(compact==="rally"||compact==="golf"||compact==="mpv") {
      const x=s*(hot?.793:scenic?.759:.732),y=hot?.296:.315,r=hot?.057:.048;
      disk(dark,x,y,r*1.19,.027);
      disk(chrome,x,y,r,.033);
      disk(white,x,y,r*.68,.037);
    }
    if(!far)continue;
    if(rs||hot||bmw||pickup) {
      const inner=hot?0.712:0.563;
      side(rubber,[[inner,0.139],[0.873,0.14],[0.849,0.49],[inner+0.032,0.386]],0.02);
    } else if(!ev) {
      rect(ink,s*0.68,0.266,0.25,0.141,0.019);
    }
  }
  plate(hot?0.42:pickup?0.306:ev?0.265:0.477);
}

export function shell(m:VehicleModel,far:boolean) {
  const lamps:LampPatch[]|undefined=!far&&!lampLayouts.has(m)?[]:undefined;
  const p=new Panels(far?Finish.Trim:Finish.Enamel), a=m.width/2,l=m.length/2,axle=m.wheelbase/2;
  const k=coachwork(m),paint=k.paint;
  const pickup=m===VEHICLES.ranger, hot=m===VEHICLES.yaris,ev=m===VEHICLES.roadster;
  const classic=m===VEHICLES.felicia, bmw=m===VEHICLES.m5;
  const compact=far?undefined:compactStyle(m);
  const e=m.clearance,r=m.wheelRadius;
  const arch=r+(pickup?0.071:0.038);
  const bend=bumperRadius(m,far),end=l-0.032-bend*0.923**4;
  const deck=(z:number)=>{
    const f=z/l;
    if(f>k.screen) return waist(m,k.screen)-k.nose*((z-k.screen*l)/(end-k.screen*l))**1.5;
    if(f<k.rear) return waist(m,k.rear)-k.tail*((-z+k.rear*l)/(end+k.rear*l))**1.2;
    return waist(m,f);
  };
  // Body curvature is baked once per template. The same side sections
  // terminate at the lower edge of the windows and the wheel openings.
  const stations:[number,number][]=[[-end,e]];
  const rs=m===VEHICLES.octavia;
  const steps=far?4:classic?16:pickup||m===VEHICLES.scenic?24:20;
  for(const z of [-axle,axle]){
    const span=Math.acos((e-r)/arch);
    for(let i=0;i<=steps;i++){
      const angle=span*(2*i/steps-1);
      stations.push([z+Math.sin(angle)*arch,Math.max(e,r+Math.cos(angle)*arch)]);
    }
  }
  stations.push([end,e]);
  if(!far){
    // Roll the quarter panel continuously between the last wheel arch and
    // the bumper. The hood edge below uses this same set of points.
    const overhang=end-axle-arch;
    const offsets=classic?[.84,.49,.17]:[.77,.55,.32,.18,.095];
    for(const f of offsets){
      stations.splice(1,0,[-end+overhang*f,e]);
      stations.splice(stations.length-1,0,[end-overhang*f,e]);
    }
    if(!rs) {
      const gap=stations.findIndex(([z])=>z>0);
      const start=stations[gap-1][0],stop=stations[gap][0];
      // Draw the waist in between the axles. The racing liftback retains
      // the two original planar door patches used by its number panels.
      for(const t of [.045,.16,.33,.5,.67,.84,.955])
        stations.splice(gap,0,[mix(stop,start,t),e]);
    }
  }
  // Split the metal right under each glass corner to seal the boot and cowl.
  for(const z of [k.rear*l,k.screen*l]){
    const i=stations.findIndex(([u])=>u>z);
    if(i>0){
      const [u,y]=stations[i-1],[v,Y]=stations[i];
      if(Math.min(z-u,v-z)>0.001)stations.splice(i,0,[z,mix(y,Y,(z-u)/(v-u))]);
    }
  }
  const shoulder=(z:number,y:number)=>{
    const belt=deck(z),f=Math.abs(z);
    const corner=Math.max(0,(f-axle)/(end-axle));
    const flare=Math.max(0,1-Math.abs(f-axle)/(arch*(compact==="rally"&&z<0?2:1.6)));
    const pinch=(hot?.027:ev?.031:bmw?.018:classic?.006:.011)*Math.max(0,1-(f/axle)**2)**2;
    const max=far?a*(0.953-0.03*corner**2+flare*(hot||bmw||pickup?0.045:0.029)):
      a*(.948-.025*corner**6+flare*(hot||bmw||pickup?.050:.04)-(rs?0:pinch));
    const crease=Math.max(y+0.013,belt-(compact==="rally"&&z<0?.102:compact==="golf"?.054:compact==="mpv"?.093:.076));
    return {belt,crease,max,flare};
  };
  for (const sign of [-1,1]) {
    const normal:Point=[sign,0,0];
    const section=(z:number,y:number):Point[]=>{
      const {belt,crease,max,flare}=shoulder(z,y);
      const corner=Math.max(0,Math.abs(z)-axle)/(end-axle);
      const toe=far?0.043:0.042-0.034*corner**3;
      const lower=mix(max-toe,max,Math.min(1,(y-e)/0.28));
      const d=Math.min(1,Math.max(0,(Math.abs(z)-axle)/(end-axle)))**4;
      const z0=z-Math.sign(z)*d*0.044;
      const profile:Point[]=[
        [sign*lower,y,z0],[sign*(max-0.019+0.013*flare+(far?0:0.014*corner**3)),mix(y,crease,0.42),mix(z0,z,0.76)],
        [sign*max,crease,z],
      ];
      if(!far)profile.push([sign*mix(max,a*0.923,0.225),mix(crease,belt,0.653),z]);
      profile.push([sign*a*0.923,belt,z]);
      return profile;
    };
    let previous=section(...stations[0]);
    for(let i=1;i<stations.length;i++) {
      const current=section(...stations[i]);
      const [x,y,z]=current[0],[X,Y,Z]=previous[0];
      if(far)p.face([previous[0],current[0],current[2],previous[2]],tint(paint,0.68),normal,paint);
      else {
        const cornerTrim=compact==="classic"&&Math.min(Math.abs(z),Math.abs(Z))>axle+arch*.94;
        if(cornerTrim)p.face([previous[0],current[0],current[1],previous[1]],ink,normal,0x32383e,Finish.Rubber);
        else p.face([previous[0],current[0],current[1],previous[1]],tint(paint,0.59),normal,tint(paint,0.935));
        // Model-specific ridge between the sill and shoulder. Fade out before
        // reaching a wheel arch, where the stamped lip takes over.
        const crease=(a:Point[],h:number,relief:number)=>{
          // Keep the crease parallel to the waist across rising wheel arches.
          const inset=hot?.215:classic?.154:ev?.176:.129;
          const station=compact?Math.min(.846,Math.max(.06,
            (a[4][1]-inset-a[1][1])/(a[2][1]-a[1][1])))+h:h;
          const pt=blend(a[1],a[2],station);
          const gain=Math.max(0,1-(Math.abs(pt[2])/axle)**4);
          pt[0]+=sign*relief*gain*(hot||ev?1.38:classic?.48:1);
          return pt;
        };
        if(!rs&&Math.min(Math.abs(z),Math.abs(Z))<axle) {
          const h=compact?0:pickup?.36:bmw?.8:.67;
          const A=crease(previous,h,-.013),B=crease(current,h,-.013);
          const upper=h+(compact?.061:.09);
          const C=crease(previous,upper,.004),D=crease(current,upper,.004);
          p.face([previous[1],current[1],B,A],tint(paint,.84),normal,tint(paint,.92));
          p.face([A,B,D,C],tint(paint,compact?.82:.69),normal,tint(paint,compact?.97:.85));
          p.face([C,D,current[2],previous[2]],tint(paint,1.13),normal,paint);
        } else p.face([previous[1],current[1],current[2],previous[2]],tint(paint,0.84),normal,paint);
        p.face([[X,Y,Z],[x,y,z],[x*0.68,y,z],[X*0.68,Y,Z]],rubber,[0,-1,0]);
        if(y>e+0.001||Y>e+0.001){
          const c=z<0?-axle:axle;
          // Back the opening with an inner liner, so daylight cannot be
          // seen through the engine bay with the suspension extended.
          p.face([[X*0.68,Y,Z],[x*0.68,y,z],[sign*a*0.644,r,c]],ink,normal);
          const bead=(v:number,u:number,factor:number,width:number):Point=>[
            sign*width,Math.max(e,r+(v-r)*factor),c+(u-c)*factor,
          ];
          const lipA=bead(Y,Z,1.034,a),lipB=bead(y,z,1.034,a);
          const skirt=pickup?rubber:tint(paint,0.85);
          const flare=pickup?1.132:classic?1.067:1.101;
          p.face([[X,Y,Z],[x,y,z],lipB,lipA],tint(skirt,0.56),normal,skirt);
          p.face([lipA,lipB,bead(y,z,flare,a-0.018),bead(Y,Z,flare,a-0.018)],
            pickup?0x363f4b:tint(paint,1.16),normal,pickup?dark:tint(paint,0.9));
        }
      }
      p.face([previous[2],current[2],current[3],previous[3]],tint(paint,far?1.12:1.11),[sign,1,0],paint);
      if(!far)p.face([previous[3],current[3],current[4],previous[4]],paint,[sign,1,0],tint(paint,0.94));
      previous=current;
    }
    const sill=m.wheelbase-2*arch;
    if(!far) {
      if(compact)compactSill(p,m,compact,sign,sill,paint);
      else rocker(p,m,sign,sill,paint);
      // Door grooves follow the skin instead of floating above the sill.
      const doors=[l*k.post];
      if(!hot&&!ev) doors.push(pickup?l*k.rear:-axle+arch+0.042);
      for(const edge of doors) {
        const z=edge+0.124,y=deck(z)-0.125;
        const x=Math.min(a-.026,shoulder(z,e).max+.002+(rs?.011:0));
        const handle=classic||pickup?dark:ev?ink:rs?k.paint:chrome;
        const loop=(scale:number,d:number)=>Array.from({length:classic?insetPull.length:12},(_,i):Point=>{
          if(classic) {
            const [u,v]=insetPull[i];
            return [sign*(x+d),y+v*.026*scale,z+u*.077*scale];
          }
          const angle=i*Math.PI/6;
          return [sign*(x+d),y+Math.sin(angle)*.025*scale,z+Math.cos(angle)*.092*scale];
        });
        const bezel=loop(1,.003),cap=loop(.76,ev?.006:.021);
        const surface=rs?Finish.Enamel:ev||classic||pickup?Finish.Trim:Finish.Alloy;
        p.face(cap,handle,normal,tint(handle,.69),surface);
        for(let j=0;j<cap.length;j++){
          const next=(j+1)%cap.length, above=j<cap.length/2;
          p.face([bezel[j],bezel[next],cap[next],cap[j]],ink,normal,above?handle:dark,above?surface:Finish.Trim);
        }
      }
      // A joint is a narrow strip between actual stations, not a separately
      // evaluated (curved) surface which can disappear inside a flat panel.
      const boundaries=[...doors,axle-arch-(pickup||bmw?0.27:0.065)];
      for(const z of boundaries){
        const i=stations.findIndex(([u])=>u>z);
        const [u]=stations[i-1],[v]=stations[i];
        const A=section(...stations[i-1]),B=section(...stations[i]);
        const groove=(j:number,offset:number):Point=>{
          const point=blend(A[j],B[j],(z+offset-u)/(v-u));
          point[0]+=sign*0.003;
          return point;
        };
        for(let j=0;j<A.length-1;j++)p.face([groove(j,-0.005),groove(j,0.005),groove(j+1,0.005),groove(j+1,-0.005)],tint(paint,0.48),normal);
      }
      if(pickup||bmw) {
        const z=axle-arch-0.126,y=deck(z)-0.179,x=sign*(shoulder(z,e).max-0.008);
        const vent=(v:number,h:number,lift=0):Point=>[
          x+sign*(.019+lift-.004*v),y+h+(bmw?.019:0)*v,z+v*.112,
        ];
        const height=pickup?.071:.041;
        p.face([vent(-1,-height),vent(.69,-height),vent(1,height),vent(-1,height)],
          ink,normal,dark,Finish.Trim);
        for(const h of pickup?[-.03,.026]:[-.019,.008]) {
          p.face([vent(-.88,h,.003),vent(.67,h,.003),vent(.704,h+.014,.008),vent(-.88,h+.014,.008)],
            0x687685,normal,chrome,Finish.Alloy);
        }
      }
    }
    // Close the transition from the side to the curved end fascia.
    for(const dir of [-1,1]){
      const points=section(dir*end,e);
      const rim=(y:number):Point=>[sign*a*0.923,y,dir*(end-0.044*(1-(y-e)/(deck(dir*end)-e))**3)];
      for(let j=0;j<points.length-2;j++) {
        const A=points[j],B=points[j+1];
        p.face([A,B,rim(B[1]),rim(A[1])],tint(paint,0.83),normal);
      }
      const corner=points[points.length-2];
      p.face([corner,rim(corner[1]),points[points.length-1]],paint,normal);
    }
  }
  p.box(0,e+0.116,0,2*a-0.52,0.224,2*l-0.26,dark);
  for(const sign of [-1,1]) {
    const front=sign>0;
    const start=(front?k.screen:k.rear)*l;
    const at=(x:number,v:number):Point=>{
      const z=mix(start,sign*end,v);
      const lip=bend*(0.923**4-(x*0.923)**4);
      const dome=front?(!far&&pickup?.072:compact==="rally"?.055:compact==="classic"?.024:
        compact==="electric"?.019:compact==="mpv"?.047:.035):.017;
      const distance=Math.abs(x)-(bmw?.54+.153*(1-v):compact==="golf"?.48+.26*(1-v):.66);
      const ridge=front&&!far?(pickup?.061:bmw||compact==="rally"?.032:ev||classic?.009:.018)*Math.exp(-(distance**2)/.012):0;
      const swell=(dome+ridge)*Math.sin(Math.PI*v)*(1-Math.pow(x,4));
      return [a*0.923*x,deck(z)+swell,z+sign*lip*v];
    };
    const xs=far?[-1,-.68,0,.68,1]:[-1,-.944,-.82,-.74,-.69,-.65,-.61,-.54,-.31,0,.31,.54,.61,.65,.69,.74,.82,.944,1];
    const rows=far?[0,1]:front?[0,.119,.25,.38,.51,.675,.79,.924,1]:[0,.21,.42,.62,.81,1];
    // Loft each edge between the hood's own stations and the fender
    // stations. Each edge vertex is shared exactly with the adjoining face.
    const sideRows=stations.map(([z])=>(z-start)/(sign*end-start))
      .filter(v=>v>0.0001 && v<0.9999).sort((a,b)=>a-b);
    sideRows.push(1);
    if(!front && pickup) {
      const boxDepth=start+end, z=(start-end)/2;
      p.box(0,deck(start)-0.22,z,1.68*a,0.056,boxDepth,rubber);
      for(const s of [-1,1])p.box(s*a*0.828,deck(start)-0.11,z+0.009,0.134,0.228,boxDepth-0.018,dark);
      p.box(0,deck(start)-0.102,start-0.024,a*1.85,0.205,0.05,paint);
      if(!far)for(let i=-4;i<=4;i++)p.box(i*0.139,deck(start)-0.187,z,0.065,0.026,boxDepth,0x444956);
    } else if(!far) {
      sheet(p,xs.slice(1,-1),rows,at,[0,1,sign*.16],Finish.Enamel,(x,X)=>
        front&&Math.abs(x+X)>1.24&&Math.abs(x+X)<1.53?tint(paint,.93):paint);
    } else for(let j=1;j<rows.length;j++)for(let i=1;i<xs.length;i++) {
      const x=xs[i-1],X=xs[i],v=rows[j-1],V=rows[j];
      if(i===1||i===xs.length-1)continue;
      p.face([at(x,v),at(X,v),at(X,V),at(x,V)],paint,[0,1,sign*0.16]);
    }
    if(front||!pickup)for(const edge of [-1,1]){
      const inset=edge*xs[xs.length-2];
      let outer=0,inner=0,i=0,j=1;
      while(i<sideRows.length||j<rows.length){
        const nextSide=(sideRows[i]??Infinity)<(rows[j]??Infinity);
        const point=nextSide?at(edge,sideRows[i]):at(inset,rows[j]);
        p.face([at(edge,outer),at(inset,inner),point],paint,[0,1,sign*0.16]);
        if(nextSide)outer=sideRows[i++];
        else inner=rows[j++];
      }
    }
    if(!front&&!far&&(rs||bmw||ev))deckLip(p,at,rs||ev,paint);
    endPanel(p,m,sign,far,lamps);
  }
  cabin(p,m,far,lamps);
  if(lamps)lampLayouts.set(m,lamps);
  if(ev&&!far)nozzleRims(p);
  if(far) for(const w of m.wheels) distantTyre(p,m,w.x,w.z);
  return p;
}

type WheelUpdater = CarModelController["updateWheels"];
type Rig = {root:TransformNode; wheels:TransformNode[]};

/** One source per model and LOD, shared across every bay. Far wheels are
 * baked into the shell so the four separate wheel instances can drop out. */
export function createVehicleFleet(
  scene:Scene,
  wheelUpdater:(wheels:TransformNode[],parked:TransformNode[],disposed:()=>boolean,connections:VehicleModel["wheels"])=>WheelUpdater,
  sourceParking=true,
): CarModelController {
  const sources=new Map<VehicleModel,{body:Mesh; far:Mesh; wheel:Mesh}>();
  // Babylon passes each instance sphere to its source's getLOD. Only replace
  // the distance reference, never the wheel's actual culling/shadow bounds.
  const wheelOwners=new WeakMap<BoundingSphere,AbstractMesh>();
  const rigs:Rig[]=[];
  const wheels=new Map<string,WheelUpdater>();
  const material=paintMaterial(scene,"fleet enamel");
  const metallic=paintMaterial(scene,"Scénic · graphite metallic");
  const plain=paintMaterial(scene,"distant enamel",false);
  const graphite=paintMaterial(scene,"distant graphite",false);
  metallic.specularColor.set(0.68,0.71,0.76);
  metallic.specularPower=90;
  graphite.specularColor.copyFrom(metallic.specularColor);
  graphite.specularPower=metallic.specularPower;
  let disposed=false;
  const dispose=()=>{
    if(disposed) return;
    disposed=true;
    wheels.clear();
    for(const rig of rigs) rig.root.dispose();
    rigs.length=0;
    for(const {body,far,wheel} of sources.values()) {
      body.dispose();
      far.dispose();
      wheel.dispose();
    }
    sources.clear();
    material.dispose();
    metallic.dispose();
    plain.dispose();
    graphite.dispose();
  };
  function templates(model:VehicleModel) {
    const cached=sources.get(model);
    if(cached) return cached;
    const enamel=model===VEHICLES.scenic ? metallic : material;
    const body=shell(model,false).mesh(scene,model.name+" · body",enamel);
    const far=shell(model,true).mesh(scene,model.name+" · distant",model===VEHICLES.scenic?graphite:plain);
    const rim=new Panels();
    tyre(rim,model);
    const wheel=rim.mesh(scene,model.name+" · alloy",material);
    const chooseWheel=wheel.getLOD.bind(wheel);
    wheel.getLOD=(camera,sphere)=>{
      const owner=sphere && wheelOwners.get(sphere);
      return chooseWheel(camera,owner ? owner.getBoundingInfo().boundingSphere : sphere);
    };
    for(const mesh of [body,far,wheel]) {
      mesh.isVisible=false;
      mesh.receiveShadows=true;
      mesh.metadata={kind:"asset-templates",depthCaster:false};
    }
    const result={body,far,wheel};
    sources.set(model,result);
    return result;
  }
  function rig(id:string,representation:string,slot:typeof CAR_SPAWN | typeof PARKING_SLOTS[number]) {
    const model=vehicleModel(id), profile=coachwork(model);
    const root=new TransformNode("vehicle:"+id+":"+representation,scene);
    const result:Rig={root,wheels:[]};
    rigs.push(result);
    const {x,z,yaw}=slot;
    root.position.set(x,groundHeight(x,z)-0.0112,z);
    writeQuaternion(root,groundRotation(x,z,yaw,model.length,model.width));
    root.metadata={
      kind:"vehicle",entityId:id,representation,assetId:model.name,simulatedVehicle:true,
      source:"source" in slot ? slot.source : "gameplay placement",
      simulatedOccupancy:true,drive:model.drive,paint:profile.paint,
      beamOrigin:new Vector3(0,headlampHeight(model),model.length/2+0.025),
    };
    const {body,wheel}=templates(model);
    const part=(source:Mesh,index?:number)=>{
      const mesh=source.createInstance(root.name+":"+(index??"body"));
      mesh.parent=root;
      mesh.isVisible=true;
      mesh.isPickable=false;
      mesh.metadata={kind:"vehicle-part",entityId:id,assetId:model.name,wheelIndex:index,depthCaster:"opaque"};
      return mesh;
    };
    const chassis=part(body);
    result.wheels=model.wheels.map(({x,z},i)=>{
      const pivot=part(wheel,i);
      pivot.position.set(x,model.wheelRadius,z);
      wheelOwners.set(pivot.getBoundingInfo().boundingSphere,chassis);
      return pivot;
    });
    return result;
  }
  let distance=0;
  function setQuality(quality:string) {
    const next=quality==="low" ? 22 : quality==="medium" ? 38 : 62;
    if(disposed || next===distance)return;
    for(const {body,far,wheel} of sources.values()) {
      if(distance) {
        body.removeLODLevel(far);
        wheel.removeLODLevel(null);
      }
      body.addLODLevel(next,far);
      wheel.addLODLevel(next,null);
    }
    distance=next;
    for(const rig of rigs)rig.root.metadata.lensRange=next;
  }
  try {
    const driving=rig("campus-car","driving",CAR_SPAWN);
    const parked=rig("campus-car","parked",CAR_SPAWN);
    driving.root.setEnabled(false);
    const parkingRoots=new Map<string,TransformNode>();
    for(const slot of sourceParking ? PARKING_SLOTS : []) {
      const bay=rig(slot.id,"parking-bay",slot);
      parkingRoots.set(slot.id,bay.root);
      wheels.set(slot.id,wheelUpdater(bay.wheels,[],()=>disposed,vehicleModel(slot.id).wheels));
    }
    setQuality("medium");
    return {
      car:driving.root,parked:parked.root,parkingRoots,dispose,setQuality,
      updateWheels:wheelUpdater(driving.wheels,parked.wheels,()=>disposed,vehicleModel().wheels),
      updateParkingWheels:(id,state)=>wheels.get(id)?.(state),
      // CarFleet lights the occupied bodies. Only the archived GLB needs
      // the controller-wide hook. Enamel and parked cars stay non-emissive.
      updateLighting() {},
    };
  } catch(error) {
    dispose();
    throw error;
  }
}
