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

type Point = [number, number, number];
const dark = 0x141923, rubber = 0x20232b, chrome = 0xbcc6cd;
const red = 0xc4222a, white = 0xe7f4ff;

/** Flat-shaded panels baked into a single indexed vertex-colour mesh. The
 * winding hint is a direction out of the panel, including for concave parts. */
export class Panels {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];

  face(points: Point[], color: number, out: Point, top = color) {
    const [a,b,c] = points;
    const ab = Vector3.FromArray(b).subtractInPlace(Vector3.FromArray(a));
    const ac = Vector3.FromArray(c).subtractInPlace(Vector3.FromArray(a));
    const n = Vector3.Cross(ab,ac).normalize();
    const reverse = Vector3.Dot(n,Vector3.FromArray(out)) < 0;
    if (reverse) n.negateInPlace();
    const first = this.positions.length / 3;
    for (let i=0; i<points.length; i++) {
      this.positions.push(...points[i]);
      this.normals.push(n.x,n.y,n.z);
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
    data.applyToMesh(mesh,updatable);
    mesh.material=material;
    mesh.isPickable=false;
    return mesh;
  }
}

export function paintMaterial(scene:Scene, name:string) {
  const mat = new StandardMaterial(name,scene);
  mat.specularColor.set(0.23,0.24,0.26);
  mat.specularPower=48;
  mat.ambientColor.set(0.32,0.32,0.32);
  mat.backFaceCulling=false;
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
  const n=family?36:pickup||ev?32:classic||rally?24:28;
  const radius=m.wheelRadius;
  const rim=pickup?0.586:classic?0.562:ev?0.765:rally?0.721:bmw?0.734:family?0.632:0.688;
  const alloy=classic?0xa9adb2:bmw?0xe0e7eb:rally?0x66737e:pickup?0xd4dce1:ev?0x9ca8b7:0xc2cbd5;
  const point=(angle:number,r:number,x:number):Point=>[x,r*radius*Math.cos(angle),r*radius*Math.sin(angle)];
  for(let i=0;i<n;i++){
    const a=2*Math.PI*i/n,b=2*Math.PI*(i+1)/n;
    const radial:Point=[0,Math.cos((a+b)/2),Math.sin((a+b)/2)];
    p.face([point(a,1,-0.066),point(b,1,-0.066),point(b,1,0.066),point(a,1,0.066)],0x191c20,radial);
    for(const s of [-1,1]){
      const normal:Point=[s,radial[1],radial[2]];
      const ring=(r:number,x:number,R:number,X:number,inner:number,outer:number)=>{
        p.face([point(a,r,s*x),point(b,r,s*x),point(b,R,s*X),point(a,R,s*X)],inner,normal,outer);
      };
      ring(1,0.066,0.982,0.095,0x15181c,0x2d3034);
      ring(0.982,0.095,0.918,0.111,0x303339,0x24272b);
      ring(0.918,0.111,rim,0.104,0x2b2d33,0x101419);
      ring(rim,0.104,rim-0.053,0.097,alloy,0x47535d);
      // Recessed rotor face. Spoke relief casts its own edge highlights.
      p.face([point(a,rim-0.053,s*0.097),point(b,rim-0.053,s*0.097),[s*0.069,0,0]],
        classic?0x57616a:0x11151c,[s,0,0],classic?0xbcc5c7:0x475361);
    }
  }
  for(const s of [-1,1]){
    const normal:Point=[s,0,0];
    const split=pickup||m===VEHICLES.octavia||family;
    for(let i=0;i<spokes;i++){
      const delta=Math.PI*2/spokes,angle=i*delta;
      const turn=ev?0.23:bmw?0.046:m===VEHICLES.golf?0.21:classic?0:0.11;
      const root=delta*(classic?0.31:ev?0.086:0.17), tip=delta*(classic?0.27:ev?0.061:split?0.21:0.12);
      const at=(u:number,v:number,depth:number)=>point(angle+u,v,s*depth);
      const A=at(-root,0.152,0.116),B=at(root,0.152,0.116);
      const C=at(turn+tip,rim-0.018,0.106),D=at(turn-tip,rim-0.018,0.106);
      const E=at(turn,rim-0.018,0.114),F=at(0,0.152,0.119);
      if(split){
        const mid=at(turn*0.47,rim*0.62,0.11);
        p.face([A,B,mid],tint(alloy,0.76),normal,alloy);
        p.face([A,mid,at(turn-tip*0.57,rim-0.02,0.104),D],alloy,normal,tint(alloy,0.77));
        p.face([mid,B,C,at(turn+tip*0.57,rim-0.02,0.103)],tint(alloy,0.68),normal,alloy);
      } else {
        p.face([A,F,E,D],alloy,normal,tint(alloy,0.85));
        p.face([F,B,C,E],tint(alloy,0.68),normal,tint(alloy,0.51));
      }
      p.face([B,at(root,0.152,0.088),at(turn+tip,rim-0.018,0.096),C],0x38414a,normal);
      if(!classic&&!rally)p.face([A,D,at(turn-tip,rim-0.018,0.096),at(-root,0.152,0.088)],0x4a535c,normal);
    }
    const cap=(j:number,r:number,depth:number)=>point(j*Math.PI/6,r,s*depth);
    for(let i=0;i<12;i++){
      p.face([cap(i,0.197,0.114),cap(i+1,0.197,0.114),cap(i+1,0.126,0.124),cap(i,0.126,0.124)],alloy,normal,0x727d89);
      p.face([cap(i,0.126,0.124),cap(i+1,0.126,0.124),[0.125*s,0,0]],classic?alloy:ink,normal,0x54606b);
    }
  }
}

function waist(m:VehicleModel,fraction:number) {
  const k=coachwork(m);
  return m.height*k.belt+k.slope*fraction;
}
const headlampHeight=(m:VehicleModel)=>{
  const k=coachwork(m);
  return waist(m,k.screen)-k.nose-(m===VEHICLES.ranger?0.108:0.054);
};

/** The greenhouse is a shared boundary for the metal, pillars and glass.
 * Windshield and rear screen interpolate the very same end ribs as the roof. */
function cabin(p:Panels,m:VehicleModel,far:boolean) {
  const k=coachwork(m), l=m.length/2, a=m.width/2;
  const pickup=m===VEHICLES.ranger, ev=m===VEHICLES.roadster, hot=m===VEHICLES.yaris;
  const pillar=m===VEHICLES.octavia||ev||hot?ink:k.paint;
  const trim=m===VEHICLES.m5||m===VEHICLES.scenic?chrome:dark;
  const tintLow=ev?0x704128:0x172636, tintHigh=ev?0xd6a259:0x668294;
  const shoulder=(sign:number,t:number):Point=>{
    const f=mix(k.rear,k.screen,t);
    return [sign*a*0.923,waist(m,f),f*l];
  };
  const top=(sign:number,t:number):Point=>{
    const sag=(2*t-1)**2*k.camber;
    return [sign*a*k.roofWidth*(1-0.055*(2*t-1)**2),
      m.height-0.031-sag-(hot?0.071*(1-t):0),mix(k.roof,k.brow,t)*l];
  };
  const bow=(x:number,t:number):Point=>{
    const v=top(x,t);
    v[1]+=0.031*(1-(far?x*x:x**4));
    if(hot) v[1]+=0.071*(1-t)*(1-x*x)*4*t*(1-t);
    return v;
  };
  const post=(k.post-k.rear)/(k.screen-k.rear);
  const cWidth=hot?0.217:m===VEHICLES.golf?0.161:pickup?0.046:m===VEHICLES.m5?0.069:0.081;
  const cTop=cWidth*(m===VEHICLES.golf ? 0.62:1);
  // One ribbon between successive pairs of stations, never a plate floating
  // over the glass. Include all upper corners in the roof tessellation.
  const stations:[number,number,number][]=[[0,0,k.paint],[cWidth,cTop,tintLow]];
  if(!ev)stations.push([post-0.023,post-0.009,ink],[post+0.023,post+0.054,tintLow]);
  if(m===VEHICLES.scenic)stations.push([0.837,0.89,dark],[0.853,0.909,tintLow]);
  stations.push([0.964,0.958,pillar],[1,1,pillar]);
  const ts=Array.from(new Set([...stations.map(s=>s[1]),...(far?[0.5]:[0.039,0.184,0.318,0.5,0.674,0.826,0.981])])).sort((a,b)=>a-b);
  const xs=far?[-1,0,1]:[-1,-0.95,-0.81,-0.56,0,0.56,0.81,0.95,1];
  for(let i=1;i<ts.length;i++)for(let j=1;j<xs.length;j++){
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
    const bands=far?[0,1]:[0,0.059,0.54,0.936,1];
    const tone=far?[tintLow,tintHigh]:ev?[ink,0x765040,0xa67649,0xdeb876,0x312c29]:
      [0x142232,0x243b4d,0x405e78,0x6889a0,0x172535];
    for(let i=1;i<xs.length;i++)for(let j=1;j<bands.length;j++) {
      const x=xs[i-1],X=xs[i],v=bands[j-1],V=bands[j];
      p.face([screen(x,v),screen(X,v),screen(X,V),screen(x,V)],tone[j-1],[0,1,sign],tone[j]);
    }
    const outer:Point=[sign,0,0];
    const pane=(u:number,v:number,extra=0):Point=>{
      const pt=blend(shoulder(sign,u),top(sign,u),v);
      pt[0]+=sign*(extra+(far?0:0.025*Math.sin(Math.PI*v)*Math.sin(Math.PI*u)));
      return pt;
    };
    for(let i=1;i<ts.length;i++){
      const u=ts[i-1],v=ts[i];
      const index=stations.findIndex(([,upper])=>upper>=v);
      const [x,t,color]=stations[index-1], [X,T]=stations[index];
      const bottom=(s:number)=>mix(x,X,(s-t)/(T-t));
      if(far)p.face([pane(bottom(u),0),pane(bottom(v),0),pane(v,1),pane(u,1)],color,outer,color===tintLow?tintHigh:color);
      else {
        const L=pane(mix(bottom(u),u,0.57),0.57),R=pane(mix(bottom(v),v,0.57),0.57);
        const mid=color===tintLow?(ev?0x95663e:0x314858):color;
        p.face([pane(bottom(u),0),pane(bottom(v),0),R,L],color,outer,mid);
        p.face([L,R,pane(v,1),pane(u,1)],mid,outer,color===tintLow?tintHigh:color);
      }
    }
    if(m===VEHICLES.m5) {
      // Return the base of the rear window towards the front door.
      p.face([pane(0.042,0,0.019),pane(0.158,0,0.019),pane(0.044,0.245,0.019)],k.paint,outer);
    }
    for(const dir of [-1,1]){
      const e=dir===1 ? 1:0;
      const rim=(s:number,v:number):Point=>{
        const pt=blend(shoulder(sign*s,e),bow(sign*s,e),v);
        pt[2]+=dir*0.004;
        return pt;
      };
      p.face([rim(0.942,0),rim(1,0),rim(1,1),rim(0.944,1)],dir===1?pillar:k.paint,[0,0,dir]);
    }
    if(!far) {
      p.face([pane(cWidth,0,0.01),pane(0.98,0,0.01),pane(0.98,0.032,0.01),pane(cWidth,0.032,0.01)],trim,outer);
      for(let j=1;j<ts.length;j++){
        const u=ts[j-1],v=ts[j];
        p.face([pane(u,0.936,0.009),pane(v,0.936,0.009),pane(v,1,0.009),pane(u,1,0.009)],pillar,outer);
      }
      const z=l*k.screen-(pickup?0.325:0.24),y=waist(m,k.screen)+0.056;
      p.box(sign*(a-0.11),y,z,0.15,0.042,0.082,ink);
      // Rounded mirror housing with an inset glass face, tapered towards the nose.
      const housing=pickup||m===VEHICLES.octavia?dark:k.paint;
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
      p.face(glass,0x597487,[0,0,-1],0x293f4c);
    }
    if(pickup){
      const A=top(sign,0),B=shoulder(sign,0);
      p.face([A,B,[B[0],B[1],B[2]-0.468],[A[0],A[1]-0.01,A[2]-0.196]],chrome,outer,0x697580);
      if(!far)p.box(sign*a*0.723,m.height-0.027,0.5*l*(k.roof+k.brow),0.047,0.054,l*(k.brow-k.roof),chrome);
    }
  }
  if(pickup) {
    const roof=top(1,0);
    p.box(0,roof[1]-0.024,roof[2]-0.096,2*roof[0],0.045,0.19,chrome);
  }
  if(hot||m===VEHICLES.golf) {
    const back=top(1,0);
    p.box(0,back[1]+0.013,back[2]-0.079,back[0]*2+0.068,0.043,hot?0.265:0.175,hot?ink:k.paint);
    p.box(0,back[1]-0.013,back[2]-0.16,0.41,0.016,0.029,red);
  }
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
function endPanel(p:Panels,m:VehicleModel,sign:number,far:boolean){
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
  const panel=(color:number,path:UV[],offset=0.012,upper=color)=>{
    // Wide trims need intermediate stations to follow the bumper undulation.
    // Avoid a single chord cutting through the more convex metal surface.
    if(offset>0 && path.length===4) {
      const [a,b,c,d]=path;
      const span=Math.max(Math.abs(a[0]-b[0]),Math.abs(c[0]-d[0]));
      const n=far?(span>0.9?4:1):span>1.1?6:span>0.58?4:span>0.27?2:1;
      const at=(u:UV,v:UV,j:number)=>point(mix(u[0],v[0],j/n),mix(u[1],v[1],j/n),offset);
      for(let i=0;i<n;i++)p.face([at(a,b,i),at(a,b,i+1),at(d,c,i+1),at(d,c,i)],color,out,upper);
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
          p.face([prev,next,centre],color,out,upper);
          prev=next;
        }
      }
    } else p.face(path.map(([x,y])=>point(x,y,offset)),color,out,upper);
  };
  const rect=(color:number,x:number,y:number,w:number,h:number,offset?:number)=>{
    panel(color,[[x-w/2,y-h/2],[x+w/2,y-h/2],[x+w/2,y+h/2],[x-w/2,y+h/2]],offset);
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
  const surround=(path:UV[],color:number,lip:number,recess:number)=>{
    const cx=path.reduce((sum,v)=>sum+v[0],0)/path.length;
    const cy=path.reduce((sum,v)=>sum+v[1],0)/path.length;
    const inside=([x,y]:UV)=>point(mix(x,cx,0.079),mix(y,cy,0.13),recess);
    for(let i=0;i<path.length;i++){
      const a=path[i],b=path[(i+1)%path.length];
      p.face([point(...a,lip),point(...b,lip),inside(b),inside(a)],color,out,tint(color,0.45));
    }
  };
  const projector=(x:number,y:number,r:number)=>{
    const position=(i:number,scale:number,depth:number)=>{
      const theta=i*Math.PI/5;
      return point(x+Math.cos(theta)*scale*r,y+Math.sin(theta)*scale*r*half/height,depth);
    };
    for(let j=0;j<10;j++){
      const a=position(j,1,0.027),b=position(j+1,1,0.027);
      const c=position(j+1,0.74,0.041),d=position(j,0.74,0.041);
      p.face([a,b,c,d],j<5?0x657180:0xa7c3d6,out,white);
      p.face([c,d,point(x,y,0.049)],0x273b4d,out,0xd1edff);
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
      panel(tint(color,j===1?0.57:j===2?0.76:0.91),[[x,y],[X,y],[X,Y],[x,Y]],0,tint(color,1.04));
    }
  }
  // Body-width registration plate, neutral and unnumbered.
  const plate=(v:number)=>{
    rect(0xd9dfe1,0,v,0.488/half,0.104/height,0.031);
    if(!far) {
      rect(0x304b86,0.22/half,v,0.042/half,0.104/height,0.0316);
      rect(0x3e4655,0,v,0.27/half,0.019/height,0.032);
    }
  };
  // Endpoints at the exact collision length, even when trim is simplified.
  const lip=front ? 0.076 : 0.083;
  const edge=classic?0.905:0.863;
  const segments=far?2:4;
  for(let i=-segments;i<segments;i++){
    const a=edge*i/segments,b=edge*(i+1)/segments;
    const top=lip+0.066;
    const bumper=(x:number,v:number):Point=>[half*x,base+v*height,sign*(z-(far?0.148:bend)*x**4)];
    p.face([bumper(a,0),bumper(b,0),bumper(b,top),bumper(a,top)],ink,out,rubber);
    p.face([bumper(a,top),bumper(b,top),point(b,top),point(a,top)],rubber,[0,1,0]);
    if(i===-segments||i===segments-1) {
      const x=i<0?a:b;
      p.face([bumper(x,0),point(x,0),point(x,top),bumper(x,top)],rubber,[Math.sign(x),0,0]);
    }
  }
  if(!front) {
    plate(pickup?0.25:0.53);
    if(!far)rect(tint(paint,0.56),0,pickup?0.414:0.356,1.719,0.015,0.012);
    if(pickup&&!far)rect(dark,0,0.843,0.281,0.112,0.017);
    const blade=rs||bmw||ev;
    if(blade) p.box(0,high+0.015,-z+0.099,half*1.65,0.032,0.12,rs||ev?ink:k.paint);
    if(hot||ev) rect(ink,0,0.791,1.53,0.167);
    if(ev) rect(0xe42d38,0,0.813,1.64,0.042,0.02);
    for(const s of [-1,1]){
      const side=(c:number,pts:UV[],d=0.019)=>panel(c,pts.map(([x,y])=>[s*x,y]),d);
      if(pickup||classic||scenic){
        const y=scenic?0.71:0.64;
        rect(red,s*0.785,y,0.199,0.526,0.021);
        rect(0xf38949,s*0.785,y+0.132,0.175,0.118,0.024);
        rect(white,s*0.785,y-0.067,0.175,0.072,0.025);
      } else {
        const inner=hot?0.43:bmw?0.338:golf?0.414:0.294;
        side(0xa21722,[[inner,0.737],[0.871,0.633],[0.897,0.898],[inner+0.086,0.916]]);
        side(0xff3d3a,[[inner+0.06,0.826],[0.823,0.768],[0.879,0.852],[inner+0.09,0.885]],0.024);
        if(!far) {
          rect(0xffcab6,s*0.711,0.733,0.183,0.033,0.029);
          if(golf)rect(ink,s*0.598,0.795,0.018,0.222,0.029);
        }
      }
      if(!far) {
        const upright=pickup||classic||scenic;
        const mid=upright?(scenic?0.71:0.64):0.77;
        const width=upright?0.21:0.426, h=upright?0.538:0.193;
        const cx=upright?0.793:0.672;
        surround([[s*(cx-width/2),mid-h/2],[s*(cx+width/2),mid-h/2],
          [s*(cx+width/2),mid+h/2],[s*(cx-width/2),mid+h/2]],0x65121f,0.026,0.014);
        // Wrap the stop lamp over the shoulder of the body.
        const q=point(0.919*s,mid);
        const outerX=half*0.962*s;
        const y0=q[1]-0.037,y1=q[1]+0.042;
        const inner=q[2]+(pickup?0.083:0.212);
        p.face([[q[0],y0,q[2]-0.012],[outerX,y0+0.019,inner],
          [outerX,y1-0.005,inner],[q[0],y1,q[2]-0.012]],0xa01e2c,[s,0,-1],0xef4437);
        rect(red,s*0.691,0.256,0.21,0.035,0.022);
        if(bmw||hot)for(const x of bmw?[0.456,0.572]:[0.622]){
          disk(chrome,s*x,0.18,0.059,0.057);
          disk(ink,s*x,0.18,0.044,0.061);
        }
        else if(rs) {
          rect(chrome,s*0.549,0.141,0.257,0.095,0.054);
          rect(ink,s*0.549,0.141,0.228,0.061,0.055);
        }
      }
    }
    if(!far)rect(chrome,0,pickup?0.727:0.688,0.157,0.038,0.023);
    return;
  }
  if(rs||hot||ev) {
    const width=hot?0.69:ev?0.797:0.52;
    panel(ink,[[-width,0.118],[width,0.118],[width-0.054,hot?0.628:0.401],[-width+0.054,hot?0.628:0.401]],0.016);
    if(!far)for(let i=1;i<5;i++)rect(0x303c44,0,0.115+i*(hot?0.094:0.052),width*1.78,0.012,0.022);
  } else rect(ink,0,0.275,pickup?1.13:1.03,0.216,0.013);
  if(rs){
    panel(ink,[[-0.408,0.612],[0.408,0.612],[0.533,0.882],[0.382,0.983],[-0.382,0.983],[-0.533,0.882]]);
    if(!far) {
      surround([[-0.408,0.612],[0.408,0.612],[0.533,0.882],[0.382,0.983],[-0.382,0.983],[-0.533,0.882]],0x51616d,0.025,0.013);
      for(let i=-7;i<=7;i++) {
        const x=i*0.057;
        rect(0x44525e,x,0.794,0.014,0.276,0.018);
        p.face([point(x,0.654,0.019),point(x,0.932,0.019),point(x+0.008,0.925,0.011),point(x+0.008,0.651,0.011)],
          0x24333c,out);
      }
    }
  } else if(pickup) {
    panel(0x222930,[[-0.383,0.422],[0.383,0.422],[0.586,0.761],[0.45,0.984],[-0.45,0.984],[-0.586,0.761]]);
    for(const t of [0.552,0.722,0.89])rect(0x4e5357,0,t,0.92,0.044,0.02);
    if(!far)surround([[-0.383,0.422],[0.383,0.422],[0.586,0.761],[0.45,0.984],[-0.45,0.984],[-0.586,0.761]],0x657482,0.027,0.012);
    rect(0x1e3755,0,0.717,0.23,0.107,0.026);
  } else if(golf||classic) {
    rect(ink,0,0.807,1.557,classic?0.325:0.26);
    for(const y of classic?[0.748,0.82,0.89]:[0.736,0.925])
      rect(classic?0x46525a:chrome,0,y,1.088,0.02,0.019);
    if(golf)disk(chrome,0,0.809,0.068,0.024);
  } else if(scenic) {
    panel(chrome,[[-0.079,0.79],[0,0.62],[0.079,0.79],[0,0.966]],0.014);
    panel(ink,[[-0.036,0.79],[0,0.695],[0.036,0.79],[0,0.894]],0.019);
  }
  for(const s of [-1,1]){
    const side=(color:number,pts:UV[],offset=0.022,upper=color)=>
      panel(color,pts.map(([x,y])=>[x*s,y]),offset,upper);
    if(bmw) {
      const kidney=(w:number,y:number):UV[]=>[[0.038,0.651+y],[w-0.038,0.632+y],[w,0.693+y],[w,0.878-y],[w-0.037,0.93-y],[0.051,0.929-y],[0.023,0.858-y]];
      side(chrome,kidney(0.318,0),0.012);
      if(!far)surround(kidney(0.319,0).map(([x,y])=>[s*x,y]),chrome,0.027,0.016);
      side(ink,kidney(0.298,0.026),0.017);
      if(!far) for(let j=0;j<5;j++)rect(0x4c5d6e,s*(0.084+0.041*j),0.782,0.01,0.228,0.021);
      side(dark,[[0.346,0.675],[0.795,0.656],[0.918,0.966],[0.478,0.927],[0.337,0.861]],0.016);
      if(far)rect(white,s*0.572,0.79,0.285,0.139,0.024);
      else for(const x of [0.482,0.684]){
        disk(0xfff0cf,s*x,0.788,0.075,0.025);
        disk(0x414f62,s*x,0.788,0.054,0.028);
        disk(0x99b3ce,s*x,0.795,0.027,0.03);
      }
    } else if(scenic) {
      side(ink,[[0.139,0.637],[0.493,0.637],[0.56,0.892],[0.09,0.908]],0.014);
      if(!far)for(const row of [0.703,0.774,0.847])rect(0x47505a,s*0.317,row,0.359,0.021,0.019);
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
      side(white,[[inside+0.049,base+0.029],[0.762,base+0.022],[0.871,0.907],[inside+0.096,0.859]],0.021,0x899da8);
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
      const y=ev?0.887:classic?0.805:0.838;
      const edge=point(s*0.872,y,0.02);
      const outer:Point=[s*half*0.961,edge[1]+0.018,edge[2]-(classic?0.095:0.153)];
      const size=ev?0.014:0.041;
      p.face([[edge[0],edge[1]-size,edge[2]],[outer[0],outer[1]-0.013,outer[2]],outer,
        [edge[0],edge[1]+size,edge[2]]],ev?ink:0x9eaeb7,[s,0,1],white);
      if(!ev) {
        for(let j=0;j<3;j++){
          const h=0.204+j*0.053;
          p.face([point(s*0.623,h,0.032),point(s*0.828,h,0.032),
            point(s*0.828,h+0.024,0.023),point(s*0.623,h+0.024,0.023)],0x1b2532,out,0x56636a);
        }
      }
    }
    if(rs||hot||bmw||pickup) {
      const inner=hot?0.712:0.563;
      side(rubber,[[inner,0.139],[0.873,0.14],[0.849,0.49],[inner+0.032,0.386]],0.02);
      if(!far) rect(pickup?white:0x758594,s*(pickup?0.718:0.785),0.214,pickup?0.198:0.105,pickup?0.073:0.032,0.034);
    } else if(!ev) {
      rect(ink,s*0.68,0.266,0.25,0.141,0.019);
      if(!far)disk(white,s*0.685,0.266,0.039,0.028);
    }
  }
  plate(hot?0.42:pickup?0.306:ev?0.265:0.477);
}

export function shell(m:VehicleModel,far:boolean) {
  const p=new Panels(), a=m.width/2,l=m.length/2,axle=m.wheelbase/2;
  const k=coachwork(m),paint=k.paint;
  const pickup=m===VEHICLES.ranger, hot=m===VEHICLES.yaris,ev=m===VEHICLES.roadster;
  const classic=m===VEHICLES.felicia, bmw=m===VEHICLES.m5;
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
  const steps=far?4:classic?14:pickup||m===VEHICLES.scenic?22:bmw?16:18;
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
    const offsets=classic?[0.29]:[0.17,0.54];
    for(const f of offsets){
      stations.splice(1,0,[-end+overhang*f,e]);
      stations.splice(stations.length-1,0,[end-overhang*f,e]);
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
    const flare=Math.max(0,1-Math.abs(f-axle)/(arch*1.6));
    const max=far?a*(0.953-0.03*corner**2+flare*(hot||bmw||pickup?0.045:0.029)):
      a*(0.948-0.025*corner**6+flare*(hot||bmw||pickup?0.050:0.04));
    const crease=Math.max(y+0.013,belt-0.076);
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
        p.face([previous[0],current[0],current[1],previous[1]],tint(paint,0.59),normal,tint(paint,0.935));
        p.face([previous[1],current[1],current[2],previous[2]],tint(paint,0.84),normal,paint);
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
    if(!far)p.box(sign*(a-0.091),e+0.035,0,0.104,0.07,sill,classic||pickup||ev?rubber:tint(paint,0.64));
    if(!far) {
      // Door grooves follow the skin instead of floating above the sill.
      const doors=[l*k.post];
      if(!hot&&!ev) doors.push(pickup?l*k.rear:-axle+arch+0.042);
      for(const edge of doors) {
        const z=edge+0.124,y=deck(z)-0.125;
        const x=sign*Math.min(a-0.013,shoulder(z,e).max+0.008);
        p.box(x,y,z,0.026,0.037,0.147,classic||pickup?dark:chrome);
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
        p.box(x,y,z,0.032,pickup?0.131:0.057,0.213,dark);
        p.box(x+sign*0.015,y,z,0.005,0.019,0.184,chrome);
      }
      if(pickup)p.box(sign*(a-0.07),e+0.052,0,0.14,0.029,sill,chrome);
      if(classic||m===VEHICLES.scenic) p.box(sign*(a*0.95-0.013),e+0.208,0,0.033,0.061,sill,rubber);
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
      const dome=front?0.035:0.017;
      const ridge=front&&!far?(pickup?0.034:ev?0.009:0.018)*Math.exp(-((Math.abs(x)-0.66)**2)/0.012):0;
      const swell=(dome+ridge)*Math.sin(Math.PI*v)*(1-Math.pow(x,4));
      return [a*0.923*x,deck(z)+swell,z+sign*lip*v];
    };
    const xs=far?[-1,-0.68,0,0.68,1]:[-1,-0.944,-0.82,-0.70,-0.65,-0.54,0,0.54,0.65,0.70,0.82,0.944,1];
    const rows=far?[0,1]:front?[0,0.25,0.51,0.79,0.924,1]:[0,0.42,0.81,1];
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
    } else for(let j=1;j<rows.length;j++)for(let i=1;i<xs.length;i++) {
      const x=xs[i-1],X=xs[i],v=rows[j-1],V=rows[j];
      if(i===1||i===xs.length-1)continue;
      const color=front && !far && Math.abs(x+X)>1.24 && Math.abs(x+X)<1.53?tint(paint,0.93):paint;
      p.face([at(x,v),at(X,v),at(X,V),at(x,V)],color,[0,1,sign*0.16]);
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
    endPanel(p,m,sign,far);
  }
  cabin(p,m,far);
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
  metallic.specularColor.set(0.68,0.71,0.76);
  metallic.specularPower=90;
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
  };
  function templates(model:VehicleModel) {
    const cached=sources.get(model);
    if(cached) return cached;
    const enamel=model===VEHICLES.scenic ? metallic : material;
    const body=shell(model,false).mesh(scene,model.name+" · body",enamel);
    const far=shell(model,true).mesh(scene,model.name+" · distant",enamel);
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
      updateLighting(night) {
        // A single shared fill keeps silhouettes visible. VehicleLighting
        // owns the actual moving beam and its shadow map.
        const level=0.018+Math.min(1,Math.max(0,night))*0.065;
        if(!disposed && material.emissiveColor.r!==level) {
          material.emissiveColor.set(level,level,level);
          metallic.emissiveColor.copyFrom(material.emissiveColor);
        }
      },
    };
  } catch(error) {
    dispose();
    throw error;
  }
}
