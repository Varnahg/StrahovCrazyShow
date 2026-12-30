import type { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { VehicleEntity } from "../shared/vehicle";
import { VEHICLES, type VehicleModel } from "../shared/vehicle-models";
import { noteDriverCamera } from "./vehicle-jets";
import { coachwork, paintMaterial, Panels } from "./vehicle-body";
import { Finish } from "./vehicle-finish";
import { DriveEffects } from "./audio/drive-effects";

const black=0x101419, vinyl=0x282e36, edge=0x525e6b, metal=0xabb7c0;
const ivory=0xeef9ff, amber=0xff9944, red=0xff4b35;
const sweep=Math.PI*1.48;
const circuitCoast={throttle:0,boosting:false,drifting:false};
const spoke=(angle:number,r:number):[number,number] => [Math.sin(angle)*r,Math.cos(angle)*r];

function band(p:Panels,x:number,y:number,z:number,r:number,width:number,color:number,n=48) {
  for(let i=0;i<n;i++) {
    const pt=(j:number,d:number):[number,number,number]=>{
      const [u,v]=spoke(j*2*Math.PI/n,d);
      return [x+u,y+v,z];
    };
    p.face([pt(i,r),pt(i+1,r),pt(i+1,r-width),pt(i,r-width)],color,[0,0,-1]);
  }
}

// The faces are composed in the car's local space, with +X to the driver's left.
// Only the wheel, two needles, three digits and reverse telltale can move.
type Pair = [number, number];
type Point = [number, number, number];
const charcoal=0x171d24, alu=0x99a6b0;
const shade=(color:number,factor:number)=>{
  const r=Math.min(255,Math.round((color>>16)*factor));
  const g=Math.min(255,Math.round(((color>>8)&255)*factor));
  const b=Math.min(255,Math.round((color&255)*factor));
  return (r<<16)|(g<<8)|b;
};

// Sweep a coloured cross section around a closed contour. The slight
// overhead highlight also works on the unlit, night-readable gauges.
type Rail = [inset:number, depth:number, color:number];
function relief(p:Panels,steps:number,point:(i:number,inset:number,z:number)=>Point,rails:Rail[]) {
  const edgeAt=(i:number)=>rails.map(([u,z])=>point(i,u,z));
  let a=edgeAt(0);
  for(let i=1;i<=steps;i++){
    const b=edgeAt(i%steps);
    const light=0.76+0.29*Math.cos((i-0.5)*Math.PI*2/steps);
    for(let j=1;j<rails.length;j++) {
      p.face([a[j-1],b[j-1],b[j],a[j]],shade(rails[j-1][2],light),[0,0,-1],shade(rails[j][2],light));
    }
    a=b;
  }
}

// Dimensions describe the outside of the moulding. Even a shallow bezel
// has a dark return, a polished bevel and a lip in front of the inset.
function moulding(p:Panels,x:number,y:number,z:number,w:number,h:number,r:number,
  width:number,depth:number,finish:number,segments=2) {
  const radius=Math.min(Math.min(w,h)*0.49,Math.max(r,width+0.0005));
  relief(p,4*(segments+1),(i,u,t)=>{
    const side=Math.floor(i/(segments+1));
    const angle=(side+(i%(segments+1))/segments)*Math.PI/2;
    return [x+(side<2?1:-1)*(w/2-radius)+Math.sin(angle)*(radius-u),
      y+(side===0||side===3?1:-1)*(h/2-radius)+Math.cos(angle)*(radius-u),z+t];
  },[[0,depth,black],[width*0.36,0,finish],[width*0.71,-0.001,shade(finish,0.82)],[width,depth*0.57,charcoal]]);
}
function bezel(p:Panels,x:number,y:number,z:number,w:number,h:number,r:number,c:number,top=c){
  const u=w/2,v=h/2;
  const corners:Pair[]=[[-u+r,-v],[u-r,-v],[u,-v+r],[u,v-r],[u-r,v],[-u+r,v],[-u,v-r],[-u,-v+r]];
  p.face(corners.map(([a,b])=>[x+a,y+b,z]),c,[0,0,-1],top);
}
function lens(p:Panels,x:number,y:number,z:number,r:number,c:number,n=20) {
  const rim:[number,number,number][]=[];
  for(let i=0;i<n;i++) {
    const [u,v]=spoke(i*2*Math.PI/n,r);
    rim.push([x+u,y+v,z]);
  }
  p.face(rim,c,[0,0,-1]);
}
function strip(p:Panels,x1:number,y1:number,x2:number,y2:number,z:number,w:number,color:number) {
  const length=Math.hypot(x1-x2,y1-y2), dx=(y2-y1)*w/(length*2),dy=(x1-x2)*w/(length*2);
  p.face([[x1-dx,y1-dy,z],[x2-dx,y2-dy,z],[x2+dx,y2+dy,z],[x1+dx,y1+dy,z]],color,[0,0,-1]);
}

function steeringWheel(m:VehicleModel,accent:number) {
  const p=new Panels();
  const ev=m===VEHICLES.roadster, rs=m===VEHICLES.octavia, hot=m===VEHICLES.yaris;
  const pickup=m===VEHICLES.ranger, old=m===VEHICLES.felicia, sedan=m===VEHICLES.m5;
  const soft=m===VEHICLES.scenic, flat=rs||m===VEHICLES.golf;
  const radius=pickup?0.192:hot?0.167:old?0.181:0.177;
  const rim=old?0.013:hot||pickup?0.021:0.018;
  const steps=ev?72:64;
  const point=(i:number,j:number):Point=>{
    const angle=i*2*Math.PI/steps,a=2*Math.PI*j/10;
    // Padded thumb rests grow into the ring, never across its outer silhouette.
    const grip=old?0:Math.exp(-Math.pow((Math.cos(angle)-0.36)*5,2))*0.009;
    const thickness=rim+grip*0.5;
    const [x,y]=spoke(angle,radius-grip*0.5+thickness*Math.cos(a));
    return [x,flat?Math.max(-0.15-rim*Math.cos(a),y):y,thickness*Math.sin(a)];
  };
  const leather=[0x171a20,0x191d21,0x262b34,0x181e23,0x10141b,0x14181d,0x20262c,0x323a44,0x424a55,0x272e36];
  const arc=(i:number)=>!ev || (i>=12&&i<24) || (i>=48&&i<60);
  const section=(i:number)=>leather.map((_,j)=>point(i,j));
  let a=section(0);
  for(let i=0;i<steps;i++){
    if(!arc(i))continue;
    if(i>0&&!arc(i-1))a=section(i);
    const b=section(i+1);
    const angle=(i+0.5)*2*Math.PI/steps;
    const [nx,ny]=spoke(angle,1);
    const mark=(hot||rs)&&(i===0||i===steps-1);
    const grip=Math.abs(nx)>0.755;
    for(let j=0;j<10;j++){
      const t=2*Math.PI*(j+0.5)/10;
      const color=mark ? accent : shade(leather[j],grip?(soft?1.57:0.72):old?1.23:1);
      const next=(j+1)%leather.length;
      const u=(i%4)/4,v=j/10;
      p.face([a[j],b[j],b[next],a[next]],color,
        [nx*Math.cos(t),ny*Math.cos(t),Math.sin(t)],shade(color,0.82),
        mark?Finish.Trim:Finish.Leather,[[u,v],[u+.25,v],[u+.25,v+.1],[u,v+.1]]);
    }
    a=b;
    if(!old&&!mark) {
      const color=rs||hot||pickup?accent:ev?ivory:sedan?0x979490:0x848994;
      const seam=(k:number,j:number):Point=>{
        const [x,y,z]=point(i+k,j);
        return [x,y,z-0.0012];
      };
      p.face([seam(.12,6.12),seam(.72,6.28),seam(.76,6.48),seam(.16,6.32)],color,[0,0,-1]);
    }
  }
  if(ev)for(const i of [12,24,48,60]){
    const [x,y]=spoke(i*2*Math.PI/steps,radius);
    p.face(Array.from({length:10},(_,j)=>point(i,j)),alu,[y,-x,0]);
  }
  const hub=soft?0x393e47:old?0x333638:vinyl;
  for(const s of [-1,1]) {
    const y=pickup?0.041:old?-0.012:ev?0.005:0.021;
    p.face([[s*0.036,0.042,0],[s*radius,y,0],[s*radius,y-0.054,0],[s*0.043,-0.062,0]],hub,[0,0,-1],charcoal);
    if (!old) {
      strip(p,s*0.052,0.039,s*0.145,y-0.008,-0.013,0.008,ev?ivory:metal);
      bezel(p,s*0.112,y-0.027,-0.016,0.073,0.033,0.009,black);
      for(let i=0;i<3;i++){
        const x=s*(0.088+0.023*i),v=y-0.026;
        const cap=i===1 ? (ev?ivory:pickup?0x69717d:0x545e68) : 0x333941;
        p.box(x,v,-0.019,0.019,0.018,0.006,cap);
        strip(p,x-0.004,v,x+0.004,v,-0.0225,0.0018,i===1&&ev?charcoal:ivory);
        if(i===2)strip(p,x,v-0.004,x,v+0.004,-0.0226,0.0018,ivory);
        if(i===1)for(const k of [-1,1])strip(p,x-0.006,v+k*0.004,x+0.006,v+k*0.004,-0.0225,0.0015,alu);
      }
      if(rs||sedan||hot) {
        // Concave paddle face and brushed leading edge behind the spokes.
        const grip=(j:number,u:number):Point=>{
          const t=j/6;
          return [s*(.107+.009*t+.027*u),-.015+.102*t,.034-.014*t*t+.004*u];
        };
        for(let j=0;j<6;j++){
          p.face([grip(j,0),grip(j,1),grip(j+1,1),grip(j+1,0)],alu,[0,0,-1],metal,
            Finish.Alloy,[[0,j/6],[1,j/6],[1,(j+1)/6],[0,(j+1)/6]]);
          p.face([grip(j,0),grip(j,-.12),grip(j+1,-.12),grip(j+1,0)],vinyl,[0,0,-1],edge);
        }
        const tx=s*.128;
        strip(p,tx-.007,.072,tx+.007,.072,.022,.003,black);
        if(s<0)strip(p,tx,.065,tx,.079,.022,.003,black);
      }
    }
    if(pickup||soft)strip(p,s*0.049,-0.037,s*0.131,-0.127,0,0.031,alu);
  }
  if(ev) {
    p.box(0,-0.089,0,0.325,0.036,0.03,ivory);
    bezel(p,0,0,-0.02,0.185,0.102,0.031,ivory);
    strip(p,-0.044,0,0.044,0,-0.022,0.004,edge);
    moulding(p,0,0,-0.029,0.19,0.107,0.037,0.012,0.028,ivory,5);
  } else if(old||pickup||soft) {
    bezel(p,0,0,-0.02,old?0.24:0.174,old?0.078:0.123,old?0.012:0.04,hub,edge);
    bezel(p,0,0,-0.022,old?0.22:0.145,old?0.064:0.10,old?0.006:0.034,vinyl,hub);
    moulding(p,0,0,-0.028,old?0.244:0.177,old?0.082:0.128,
      old?0.013:pickup?0.028:0.056,old?0.009:0.016,0.026,old?edge:pickup?alu:0x76828b,4);
    // Embossed horn on the pad, without a manufacturer badge.
    bezel(p,0,0,-0.024,0.067,0.031,0.009,pickup?0x355783:black);
    p.face([[0.013,0.004,-0.025],[-0.005,0.010,-0.025],[-0.005,-0.010,-0.025],[0.013,-0.004,-0.025]],alu,[0,0,-1]);
    for(const k of [-1,0,1])strip(p,-0.011,k*0.005,-0.019,k*0.009,-0.025,0.002,alu);
  } else {
    strip(p,0,-0.026,0,-0.158,0,0.05,alu);
    strip(p,0,-0.026,0,-0.157,-0.011,0.026,black);
    lens(p,0,0,-0.022,0.079,hub,32);
    relief(p,32,(i,u,z)=>{
      const [x,y]=spoke(i*Math.PI/16,0.081-u);
      return [x,y,z];
    },[[0,0,black],[0.004,-0.021,edge],[0.012,-0.028,0x3e454f],[0.022,-0.022,vinyl]]);
    lens(p,0,0,-0.025,0.032,black);
    band(p,0,0,-0.027,0.033,0.003,metal,24);
    strip(p,-0.016,0,0.016,0,-0.028,0.004,accent);
  }
  return p;
}

// Each segment has four vertices. Only the colour buffer changes at a new
// integer speed, with one shared table including the leading blank.
const segmentMasks=[63,6,91,79,102,109,125,7,127,111];
const segmentColors=[...segmentMasks,0].map(mask=>{
  const colors=new Float32Array(7*4*4);
  for(let i=0;i<7;i++)for(let v=0;v<4;v++) {
    const on=!!(mask & (1<<i));
    colors.set(on ? [0.91,0.98,1,1] : [0.063,0.078,0.098,1],(i*4+v)*4);
  }
  return colors;
});
function digit(p:Panels,number:number,x:number,y:number,z:number,size:number,color:number) {
  const segments=[[0,1],[0.5,0.5],[0.5,-0.5],[0,-1],[-0.5,-0.5],[-0.5,0.5],[0,0]];
  segments.forEach(([u,v],i)=>{
    if(!(segmentMasks[number] & (1<<i)))return;
    const w=size*(u===0 ? 0.94 : 0.17),h=size*(u===0 ? 0.17 : 0.89);
    const a=x-size*u,b=y+size*v;
    p.face([[a-w/2,b-h/2,z],[a+w/2,b-h/2,z],[a+w/2,b+h/2,z],[a-w/2,b+h/2,z]],color,[0,0,-1]);
  });
}

type Cluster = {
  x:number; y:number; z:number; radius:number; offset:number;
  accent:number; numeral:number; casing:number; face:number; pointer:number;
};

function layout(m:VehicleModel,eye:Vector3):Cluster {
  const x=eye.x,y=eye.y;
  if(m===VEHICLES.scenic)return {x:0.036,y:y-0.18,z:0.851,radius:0.058,offset:0.162,
    accent:0x78ded0,numeral:0x8bf5d5,casing:0x48515a,face:0x0b282b,pointer:0xb8fff8};
  if(m===VEHICLES.ranger)return {x,y:y-0.201,z:0.776,radius:0.083,offset:0.138,
    accent:0xf18437,numeral:0xbfeaff,casing:0x415064,face:0x162e40,pointer:0x83deff};
  if(m===VEHICLES.m5)return {x,y:y-0.201,z:0.732,radius:0.101,offset:0.146,
    accent:0xc06730,numeral:0xffbc84,casing:0x272d37,face:0x13181d,pointer:0xff6042};
  if(m===VEHICLES.yaris)return {x,y:y-0.191,z:0.704,radius:0.09,offset:0.137,
    accent:0xe52433,numeral:ivory,casing:0x242631,face:0x101219,pointer:red};
  // The yoke grip crosses the lower battery and thrust bars at a quarter
  // turn. Raise the cluster independently of the driver's eye and controls.
  if(m===VEHICLES.roadster)return {x,y:y-0.166,z:0.784,radius:0.066,offset:0.161,
    accent:0x5bc9f0,numeral:0x8ad8ff,casing:ivory,face:0x162635,pointer:0x65e3fb};
  if(m===VEHICLES.felicia)return {x,y:y-0.195,z:0.723,radius:0.079,offset:0.132,
    accent:0x8ec381,numeral:0xc2eab6,casing:0x343834,face:0x141b17,pointer:amber};
  if(m===VEHICLES.golf)return {x,y:y-0.206,z:0.761,radius:0.09,offset:0.137,
    accent:0x76b8eb,numeral:ivory,casing:0x252b34,face:0x141d2e,pointer:red};
  return {x,y:y-0.194,z:0.747,radius:0.083,offset:0.143,
    accent:0xf33842,numeral:ivory,casing:0x252a30,face:0x161b23,pointer:0xf64940};
}

function instruments(p:Panels,m:VehicleModel,d:Cluster,speedScale:number){
  const {x,y,z,offset,radius:r,accent,numeral,casing,face}=d;
  const ev=m===VEHICLES.roadster, rs=m===VEHICLES.octavia, classic=m===VEHICLES.felicia;
  const centre=m===VEHICLES.scenic, ranger=m===VEHICLES.ranger;
  const hood=m===VEHICLES.m5||m===VEHICLES.yaris;
  const radius=classic?0.008:centre?0.024:0.037;
  const w=2*(offset+r)+0.05,h=r*2+0.036;
  const hoodColor=ev?ivory:classic?edge:charcoal;
  p.box(x,y,z+0.074,w-0.068,h-0.016,0.065,hoodColor);
  if(hood) {
    for(const s of [-1,1]){
      lens(p,x+s*offset,y,z+0.022,r+0.025,casing,32);
      lens(p,x+s*offset,y,z+0.017,r+0.016,black,32);
    }
    bezel(p,x,y-0.014,z+0.024,offset*2,r*1.98,0.016,black);
  } else {
    bezel(p,x,y,z+0.028,w+0.038,h+0.032,radius,casing,ev?ivory:edge);
    bezel(p,x,y,z+0.022,w+0.021,h+0.015,radius,hoodColor);
    bezel(p,x,y,z+0.017,w,h,radius,face);
  }
  if(rs||ranger||centre||ev){
    const stroke=centre?0.002:0.004;
    for(const s of [-1,1]) {
      strip(p,x+s*0.055,y+r-0.001,x+s*(offset+r-0.022),y+r-0.001,z+0.009,stroke,accent);
      strip(p,x+s*0.056,y-r*0.71,x+s*(offset+r-0.012),y-r*0.71,z+0.009,stroke,accent);
    }
  }
  // Masks and needle pivots share the same coordinates and angular range.
  for(const s of [1,-1]){
    const center=x+s*offset;
    if(rs) {
      // Angular, red-edged virtual dials for the liftback.
      bezel(p,center,y,z+0.013,r*2.08,r*1.94,r*0.49,accent);
      bezel(p,center,y,z+0.012,r*2.02,r*1.86,r*0.47,black,0x2d1f25);
    } else if(ranger) {
      bezel(p,center,y,z+0.013,r*2.18,r*1.98,0.014,0x426585);
      bezel(p,center,y,z+0.012,r*2.04,r*1.86,0.013,0x12202a,0x244662);
      strip(p,center-r*0.68,y-0.066,center+r*0.68,y-0.066,z+0.01,0.005,accent);
    } else if(!centre&&!ev) {
      lens(p,center,y,z+0.012,r+0.002,face,32);
      if(!classic)band(p,center,y,z+0.011,r,0.005,metal,32);
      if(m===VEHICLES.golf)
        band(p,center,y,z+0.009,r*0.685,0.0021,accent,32);
      if(m===VEHICLES.m5) {
        bezel(p,center,y-0.045,z+0.009,0.067,0.012,0.003,0x733727);
        for(let j=-2;j<3;j++)
          strip(p,center+j*0.009,y-0.047,center+j*0.009,y-0.042,z+0.008,0.004,amber);
      }
    }
    for(let i=0;i<=32;i++) {
      const angle=(0.5-i/32)*sweep;
      const [x1,y1]=spoke(angle,r*0.884);
      const [x2,y2]=spoke(angle,r*(i%4?0.832:0.735));
      const [dx,dy]=spoke(angle,r*0.567);
      const mark=s===-1&&i>=27&&!ev?red:i%4&&ev?accent:numeral;
      strip(p,center+x1,y+y1,center+x2,y+y2,z+0.007,i%4?0.0016:0.0031,mark);
      if(i%8===0){
        const value=String(i/32*(s===1?speedScale:ev?100:8));
        const size=Math.max(0.005,r*0.082);
        [...value].forEach((ch,j)=>digit(p,Number(ch),
          center+dx+size*1.4*((value.length-1)/2-j),y+dy,z+0.006,size,numeral));
      }
    }
  }
  const screenWidth=centre||ev?0.144:0.089;
  bezel(p,x,y+0.014,z+0.005,screenWidth,0.084,0.007,black);
  if(!centre&&!ev)strip(p,x-0.032,y-0.032,x+0.032,y-0.032,z+0.004,0.002,accent);
  if(classic){
    for(const s of [-1,1]) for(let i=0;i<5;i++){
      const u=x+s*(0.059+0.029*i);
      strip(p,u-0.011,y-0.092,u+0.011,y-0.092,z+0.006,0.005,accent);
    }
  }
}

// Keep the cast surrounds on the static trim, especially on the Roadster
// whose instrument vertex colours are changed by the two energy bars.
function dialSurrounds(p:Panels,m:VehicleModel,d:Cluster) {
  const {x,y,z,offset,radius:r,accent}=d;
  const old=m===VEHICLES.felicia, hot=m===VEHICLES.yaris, sport=m===VEHICLES.octavia;
  const ev=m===VEHICLES.roadster, mpv=m===VEHICLES.scenic, pickup=m===VEHICLES.ranger;
  const sedan=m===VEHICLES.m5;
  for(const s of [-1,1]) {
    const cx=x+s*offset;
    if(sport||pickup) {
      // Square binnacles in the utility vehicle, chamfered apertures in the RS.
      moulding(p,cx,y,z+0.002,r*2.24,r*2.055,sport?r*0.52:0.019,
        sport?0.008:0.011,0.022,sport?accent:0x829bad,sport?1:3);
      if(pickup)for(const k of [-1,1]){
        const tx=cx+s*r*0.98,ty=y+k*r*0.87;
        lens(p,tx,ty,z,0.005,alu,8);
        strip(p,tx-0.002,ty,tx+0.002,ty,z-0.001,0.0015,black);
      }
      if(sport)for(let k=0;k<8;k++){
        const tx=cx+s*(0.01+k*0.005);
        strip(p,tx,y+r*0.795,tx+s*0.004,y+r*0.87,z+0.004,0.002,k>4?accent:metal);
      }
    } else {
      const finish=old?0x67776d:ev?0x7dbad1:mpv?0x5ca7a3:sedan?0xc1b8ae:alu;
      const radius=r*(ev||mpv?1.012:1.101);
      const size=radius-r*0.913;
      const face=hot?0x8c2930:old?0x2d3f37:0x253343;
      const n=ev||mpv?28:36;
      relief(p,n,(i,u,t)=>{
        const [a,b]=spoke(i*2*Math.PI/n,radius-u);
        return [cx+a,y+b,z+t];
      },[[0,0.019,black],[size*0.33,0.003,face],[size*.53,0.001,finish],
        [size*.69,0.002,metal],[size,0.010,charcoal]]);
      if(old||sedan||hot) {
        // A deep upper half-shroud around each mechanical gauge.
        const sample=(i:number,dz:number,dr:number):Point=>{
          const theta=(i/18-0.5)*Math.PI*0.66;
          const [a,b]=spoke(theta,radius+dr);
          return [cx+a,y+b,z+dz-Math.cos(theta)*(old?0.011:0.025)];
        };
        for(let i=0;i<18;i++) {
          p.face([sample(i,0,0),sample(i+1,0,0),sample(i+1,0,0.009),sample(i,0,0.009)],charcoal,[0,0,-1],hot?0x683339:edge);
          p.face([sample(i,0,0),sample(i+1,0,0),sample(i+1,0.032,0),sample(i,0.032,0)],vinyl,[0,-1,0],black);
        }
      }
    }
  }
  if(mpv||ev) {
    moulding(p,x,y,z+0.004,2*(r+offset)+0.062,2*r+0.048,mpv?0.043:0.026,0.012,0.023,ev?ivory:0x76848c,5);
  } else {
    moulding(p,x,y+0.014,z+0.001,0.094,0.088,0.011,0.005,0.009,old?edge:0x69757c);
  }
}

function vent(p:Panels,x:number,y:number,z:number,w:number,h:number,frame:number,vertical=false){
  const radius=Math.min(w,h)*0.16;
  bezel(p,x,y,z,w,h,radius,black);
  moulding(p,x,y,z-0.012,w,h,radius,0.009,0.013,frame);
  for(let i=-2;i<=2;i++){
    const a=vertical?w:h,b=vertical?h:w;
    const point=(s:number,u:number,dz:number):Point=>{
      const v=s*(b*0.5-0.008),f=i*a*0.133+u;
      return vertical?[x+f,y+v,z+dz]:[x+v,y+f,z+dz];
    };
    const row=(u:number,t:number)=>[point(-1,u,t),point(1,u,t)];
    p.face([...row(-0.003,-0.009),...row(0.003,-0.002).reverse()],0x48555f,[0,0,-1],black);
    p.face([...row(-0.003,-0.009),...row(-0.001,-0.010).reverse()],edge,[0,0,-1],alu);
  }
  p.box(x,y,z-0.013,vertical?0.026:0.032,0.011,0.009,vinyl);
  strip(p,x-0.013,y,x+0.013,y,z-0.018,0.004,alu);
  for(let i=-1;i<=1;i++)strip(p,x+i*0.004,y-0.003,x+i*0.004,y+0.003,z-0.0185,0.0015,edge);
}

function hazard(p:Panels,x:number,y:number,z:number,size:number,color:number) {
  for(const s of [-1,1])strip(p,x,y+size,x+s*size,y-size*0.77,z,0.0025,color);
  strip(p,x-size,y-size*0.77,x+size,y-size*0.77,z,0.0025,color);
}

function stack(p:Panels,trim:Panels,m:VehicleModel,y:number,accent:number) {
  const classic=m===VEHICLES.felicia, sedan=m===VEHICLES.m5, pickup=m===VEHICLES.ranger;
  const hot=m===VEHICLES.yaris, sport=m===VEHICLES.octavia;
  const ev=m===VEHICLES.roadster, mpv=m===VEHICLES.scenic;
  if (classic) {
    bezel(p,0,y-0.33,0.559,0.344,0.205,0.015,0x353934);
    moulding(trim,0,y-0.33,0.548,0.351,0.217,0.023,0.009,0.021,0x535e56);
    for(const x of [-0.078,0.078]) vent(p,x,y-0.276,0.548,0.147,0.086,charcoal);
    for(let i=-2;i<=2;i++){
      const tx=i*0.05,ty=y-0.352;
      p.box(tx,ty,0.549,0.044,0.039,0.018,charcoal);
      bezel(p,tx,ty,0.539,0.042,0.035,0.004,i===0?0xba372b:0x242828);
      if(i===0)hazard(p,tx,ty,0.537,0.0105,ivory);
      else {
        strip(p,tx-0.009,ty-0.007,tx+0.009,ty-0.007,0.537,0.002,ivory);
        for(let k=-1;k<=1;k++)strip(p,tx+k*0.006,ty-0.004,tx+k*0.006+i*0.0015,ty+0.006,0.537,0.002,metal);
      }
    }
    return;
  }
  if (mpv) {
    moulding(trim,0,y-0.287,0.543,0.361,0.118,0.048,0.011,0.042,0x839295,4);
    for(const x of [-0.087,0.087])vent(p,x,y-0.286,0.552,0.154,0.094,alu);
    for(const s of [-1,1]){
      lens(p,s*0.075,y-0.386,0.555,0.042,alu);
      lens(p,s*0.075,y-0.386,0.553,0.035,charcoal);
      strip(p,s*0.075,y-0.368,s*0.075,y-0.355,0.55,0.005,accent);
    }
    return;
  }
  const x=pickup?-0.045:sedan?-0.032:0;
  const top=sedan?-0.12:hot?-0.082:ev?-0.079:pickup?-0.189:sport?-0.135:-0.277;
  const w=sedan?0.324:pickup?0.235:hot?0.246:sport?0.302:ev?0.339:0.274;
  const h=ev?0.325:sedan?0.122:hot?0.189:0.165;
  const z=sedan?0.807:hot?0.671:ev?0.52:pickup?0.56:sport?0.645:0.51;
  const mid=y+top-h/2;
  moulding(trim,x,mid,z-0.007,w+0.023,h+0.023,hot?0.027:0.017,
    0.012,ev?0.024:0.047,hot?0x393e47:pickup?0x7d91a4:alu,3);
  if(sedan) {
    bezel(p,x,mid,z+0.027,w+0.082,h+0.06,0.048,vinyl,0x383c45);
    p.box(x,mid-0.041,z+0.061,w,0.113,0.049,vinyl);
  }
  if(hot||sport)p.box(x,mid-h/2,z+0.023,w*0.61,0.089,0.051,charcoal);
  if(pickup){
    for(const sign of [-1,1])vent(p,x+sign*0.165,mid,z-0.03,0.072,0.222,metal,true);
    bezel(p,x,mid,z+0.006,w+0.052,h+0.078,0.032,edge,alu);
  }
  if(m===VEHICLES.golf) {
    bezel(p,x,mid+0.058,z+0.022,w+0.046,h+0.222,0.019,alu);
    bezel(p,x,mid+0.058,z+0.019,w+0.036,h+0.209,0.016,charcoal);
    for(const s of [-1,1])vent(p,s*0.074,mid+0.136,z+0.012,0.14,0.084,edge);
    // Narrow switch bank above the pair of vents.
    for(let i=-2;i<=2;i++){
      const tx=i*0.052,ty=mid+0.219;
      p.box(tx,ty,z+0.013,0.048,0.037,0.019,0x31383e);
      if(!i)hazard(p,tx,ty,z+0.002,0.012,red);
      else strip(p,tx-0.014,ty+0.002,tx+0.014,ty+0.002,z+0.002,0.0025,i%2?edge:alu);
    }
  }
  if(sport||pickup) {
    // A row of raised physical shortcut keys below the RS tablet or
    // above the pickup display, visible between the dashboard and vents.
    const ty=pickup?mid+h/2+0.033:mid-h/2+0.011;
    const tz=pickup?z-0.014:z-0.085;
    const spacing=pickup?0.034:0.044;
    const width=spacing*5.4;
    bezel(trim,x,ty,tz+0.002,width,0.051,0.009,vinyl);
    moulding(trim,x,ty,tz-0.003,width+0.008,0.054,0.012,0.006,0.044,edge);
    for(let i=-2;i<=2;i++){
      const tx=x+i*spacing;
      moulding(trim,tx,ty,tz-.006,spacing-.002,.037,.006,.003,.008,edge,1);
      trim.box(tx,ty,tz-.003,spacing-.007,.031,.009,charcoal);
      if(i===0)hazard(p,tx,ty,tz-.009,.009,red);
      else {
        strip(p,tx-.008,ty+.006,tx+.008,ty+.006,tz-.009,.0023,i%2?edge:accent);
        const k=i>0?1:-1;
        for(const slope of [-1,1])strip(p,tx+k*.005,ty-.004,tx-k*.003,ty-.004+slope*.004,tz-.009,.0018,alu);
      }
    }
  }
  bezel(p,x,mid,z+0.006,w+0.017,h+0.016,0.015,ev?alu:edge);
  bezel(p,x,mid,z,w,h,0.011,black);
  // Static centre-stack artwork, separate from the live instrument cluster.
  const background=ev?0xe0edf3:sedan?0x2a2330:hot?0x26181f:0x132331;
  bezel(p,x,mid,z-0.005,w-0.031,h-0.025,0.004,background);
  const primary=ev?0x375369:hot?red:sedan?amber:pickup?0x7dcbfa:ivory;
  if (ev) {
    // Side elevation with a glazed canopy on the pale Roadster screen.
    const cx=x+w*0.111, cy=mid+0.041;
    bezel(p,cx,cy,z-0.009,0.157,0.026,0.009,0x8299b2);
    p.face([[cx-0.066,cy+0.009,z-0.011],[cx-0.008,cy+0.04,z-0.011],
      [cx+0.025,cy+0.04,z-0.011],[cx+0.062,cy+0.009,z-0.011]],primary,[0,0,-1]);
    for(const dir of [-1,1]) {
      lens(p,cx+dir*0.05,cy-0.009,z-0.013,0.018,charcoal);
      lens(p,cx+dir*0.05,cy-0.009,z-0.016,0.011,alu);
      const tx=cx+dir*.05,ty=cy-.009;
      for(let j=0;j<5;j++) {
        const [u,v]=spoke(j*Math.PI*.4,0.010);
        strip(trim,tx,ty,tx+u,ty+v,z-0.018,0.003,charcoal);
      }
    }
    strip(trim,cx+0.012,cy+0.035,cx+0.016,cy+0.009,z-0.012,0.004,ivory);
    strip(trim,cx-0.058,cy+0.004,cx-0.073,cy+0.004,z-0.014,0.004,red);
    // Static vehicle illustration, not a second live battery indicator.
    for(let j=-1;j<2;j++) {
      const tx=cx+j*0.063;
      moulding(trim,tx,cy-0.075,z-0.016,0.055,0.029,0.010,0.004,0.008,0x8bacbc);
      for(let k=-1;k<=1;k++)strip(trim,tx+k*.008,cy-.080,tx+k*.008,cy-.070,z-.016,.003,ivory);
    }
    for(let i=0;i<5;i++){
      const tx=cx+(i-2)*.041;
      bezel(trim,tx,cy+.075,z-.012,.032,.011,.003,i===3?accent:0xb0c3ce);
    }
    for(let i=-1;i<=1;i++)bezel(p,cx+i*0.063,cy-0.075,z-0.012,0.049,0.023,0.005,i===0?primary:accent);
  } else if (pickup) {
    for(let i=0;i<4;i++){
      const tx=x+0.045*(i%2?1:-1),ty=mid+0.031*(i<2?1:-1);
      bezel(p,tx,ty,z-0.008,0.084,0.056,0.005,[0x224566,0x385b79,0x334453,0xad5729][i]);
      lens(p,tx+0.019,ty,z-0.010,0.011,primary,9);
      strip(p,tx-0.005,ty,tx-0.029,ty,z-0.010,0.004,ivory);
    }
  } else if(sedan) {
    band(p,x+0.074,mid,z-0.01,0.031,0.004,amber,24);
    for(let i=0;i<12;i++){
      const [u,v]=spoke(i*Math.PI/6,0.025);
      strip(p,x+.074+u,mid+v,x+.074+u*.82,mid+v*.82,z-.011,.0016,ivory);
    }
    strip(p,x+.074,mid,x+.088,mid+.008,z-.011,.003,ivory);
    strip(p,x+.074,mid,x+.058,mid+.014,z-.011,.0024,amber);
    for(let i=-1;i<=1;i++) {
      const row=mid+i*0.02;
      strip(p,x+0.012,row,x-0.094+i*0.011,row,z-0.009,0.006,i===0?amber:metal);
    }
  } else if(hot) {
    bezel(p,x,mid+0.033,z-0.008,0.165,0.051,0.006,black);
    for(let i=-4;i<=4;i++) {
      const tx=x+i*0.016;
      strip(p,tx,mid+0.021,tx,mid+0.041+Math.cos(i)*0.008,z-0.011,0.009,i<-2?red:ivory);
    }
    for(let i=-1;i<=1;i++)band(p,x+i*0.051,mid-0.026,z-0.009,0.02,0.003,i===0?ivory:red,16);
  } else {
    for(let i=0;i<5;i++){
      const u=x+w*(0.30-0.15*i);
      strip(p,u-w*0.054,mid+h*0.302,u+w*0.054,mid+h*0.302,z-0.007,0.006,i===0?accent:primary);
    }
    for(let i=-8;i<=8;i++) {
      const center=x+i*w/49, extent=(0.022+0.128*Math.abs(Math.cos(i*0.72)))*h;
      strip(p,center,mid-extent,center,mid+extent,z-0.007,w*0.012,primary);
    }
    strip(p,x-0.34*w,mid-0.26*h,x+0.34*w,mid-0.26*h,z-0.007,0.003,edge);
    strip(p,x-0.038*w,mid-0.26*h,x+0.34*w,mid-0.26*h,z-0.008,0.004,accent);
  }
  if(!pickup&&!ev&&m!==VEHICLES.golf) {
    for(const s of [-1,1])vent(p,s*0.082,y-(sedan?0.301:0.346),0.555,0.153,0.066,edge);
  }
}

function windshieldPost(p:Panels,s:number,lo:Point,hi:Point,width:number,liner:number,pickup:boolean) {
  const point=(t:number,u:number,depth:number):Point=>[
    lo[0]+(hi[0]-lo[0])*t+s*u*(width+(0.107-width)*t),
    lo[1]+(hi[1]-lo[1])*t,lo[2]+(hi[2]-lo[2])*t-depth,
  ];
  const rails:Rail[]=[[-.19,0,black],[-.045,.007,0x15191e],[0,0,black],[.045,.012,charcoal],
    [.16,.022,shade(liner,1.21)],[.6,.026,shade(liner,1.5)],[.83,.019,liner],[.95,.009,charcoal],[1,0,black]];
  for(let i=1;i<rails.length;i++) {
    const [u,z,color]=rails[i-1],[v,t,other]=rails[i];
    p.face([point(0,u,z),point(1,u,z),point(1,v,t),point(0,v,t)],color,[-s,0,-1],other);
  }
  if(pickup) {
    // Moulded grab handle, inset into the broad truck pillar.
    const handle:Pair[]=[[.17,.019],[.23,.078],[.27,.086],[.71,.086],[.75,.078],[.81,.019]];
    for(let i=1;i<handle.length;i++) {
      const [a,z]=handle[i-1],[b,q]=handle[i];
      for(const k of [-1,0,1]){
        const x=.4+k*.105,dz=k===-1?0:.009,next=k===1?0:.009;
        p.face([point(a,x,z+dz),point(b,x,q+dz),point(b,x+.105,q+next),point(a,x+.105,z+next)],
          k===0?0x71808d:vinyl,[s*k,0,-1]);
      }
    }
  }
}

// Shallow speaker and demister insert in the wedge at the foot of the A-pillar.
// The recess follows the passenger shelf slope instead of floating above it.
function cornerGrille(p:Panels,m:VehicleModel,x:number,y:number,accent:number) {
  const sport=m===VEHICLES.octavia,pickup=m===VEHICLES.ranger;
  const hot=m===VEHICLES.yaris;
  const point=(u:number,z:number,rise:number):Point=>[
    x+u,y-0.016*(0.984-z)/0.372+rise,z,
  ];
  const border:Pair[]=[[-.071,.682],[.071,.682],[.088,.702],[.088,.832],[.066,.855],[-.066,.855],[-.088,.832],[-.088,.702]];
  const ring=(scale:number,h:number)=>border.map(([u,z])=>point(u*scale,.77+(z-.77)*scale,h));
  const base=ring(1,.001),lip=ring(.94,.009),inset=ring(.86,.006);
  for(let i=0;i<8;i++){
    const j=(i+1)%8;
    p.face([base[i],base[j],lip[j],lip[i]],charcoal,[0,1,0],edge);
    p.face([lip[i],lip[j],inset[j],inset[i]],hot&&i===0?accent:edge,[0,1,0],charcoal);
  }
  p.face(inset,black,[0,1,0]);
  if(sport) {
    for(let row=0;row<5;row++)for(let i=0;i<6;i++) {
      const cx=(i-2.5)*.021+(row%2?0.005:-0.005),cz=.72+row*.024;
      const hex=Array.from({length:6},(_,j)=>{
        const [u,v]=spoke(j*Math.PI/3,.0105);
        return point(cx+u,cz+v,.007);
      });
      p.face(hex,0x29303a,[0,1,0],0x141920);
    }
  } else {
    for(let i=0;i<7;i++){
      const z=.716+i*.017;
      p.face([point(-.061,z,.007),point(.061,z,.007),point(.061,z+.009,.012),point(-.061,z+.009,.012)],
        charcoal,[0,1,0],pickup?0x647180:edge);
    }
    if(pickup)for(const u of [-.04,0,.04])
      p.face([point(u-.003,.704,.013),point(u+.003,.704,.013),point(u+.003,.836,.013),point(u-.003,.836,.013)],vinyl,[0,1,0]);
  }
}

function panel(m:VehicleModel,eye:Vector3,d:Cluster) {
  const p=new Panels(), a=m.width/2,h=m.height,l=m.length/2;
  const {paint,brow,screen,roofWidth}=coachwork(m);
  const c=eye.x,y=eye.y;
  const ev=m===VEHICLES.roadster, classic=m===VEHICLES.felicia, mpv=m===VEHICLES.scenic;
  const pickup=m===VEHICLES.ranger, sedan=m===VEHICLES.m5, hot=m===VEHICLES.yaris;
  const base=mpv?0x67777d:ev?0xd4e1e9:classic?0x404641:pickup?0x394150:sedan?0x303540:0x262b35;
  const top=mpv?0x475159:ev?0x39434b:classic?0x282e2a:charcoal;
  const stitch=sedan?0x824e39:ev?ivory:classic?0x252722:mpv?0xb7c4c5:m===VEHICLES.golf?alu:d.accent;
  const dash=y-(mpv?0.229:ev?0.287:0.264);
  // Sculpted cowl. Leave the cluster cut-out open back to its hood.
  p.box(0,dash-0.321,0.826,2*a,0.291,0.57,base);
  p.box(0,dash-0.086,1.08,2*a,0.175,0.301,top);
  const shape=(x:number)=>{
    const instrument=Math.abs(x-d.x)<d.offset+d.radius+0.045;
    return instrument ? d.z+0.04 : 0.612;
  };
  const lip=d.offset+d.radius+0.03;
  const columns=[-a,d.x-lip-0.005,d.x-lip,d.x+lip,d.x+lip+0.005,a];
  for(let i=1;i<columns.length;i++){
    const u=columns[i-1],v=columns[i],z=shape((u+v)/2);
    const topY=dash+(mpv?-0.012:0);
    p.face([[u,topY,0.984],[v,topY,0.984],[v,topY-0.016,z],[u,topY-0.016,z]],top,[0,1,0],edge,Finish.Rubber);
    // A rolled leather brow with a thin aluminium return spanning the dash.
    const rail:Rail[]=[[.016,0,edge],[.023,-.014,base],[.038,-.021,base],
      [.084,-.031,base],[.089,-.034,metal],[.093,-.034,alu],[.113,-.038,top]];
    for(let j=1;j<rail.length;j++){
      const [h,d,color]=rail[j-1],[H,D,next]=rail[j];
      p.face([[u,topY-h,z+d],[v,topY-h,z+d],[v,topY-H,z+D],[u,topY-H,z+D]],
        color,[0,0,-1],next,j===5?Finish.Alloy:Finish.Leather,
        [[0,h*8],[1,h*8],[1,H*8],[0,H*8]]);
    }
    p.face([[u,topY-0.113,z-0.038],[v,topY-0.113,z-0.038],[v,topY-0.21,0.559],[u,topY-0.21,0.559]],base,[0,0,-1],vinyl);
  }
  for(const s of [-1,1]){
    const x=d.x+s*lip;
    p.face([[x,dash-0.016,0.612],[x,dash-0.016,d.z+0.04],[x,dash-0.151,d.z+0.04],[x,dash-0.151,0.576]],base,[-s,0,0]);
  }
  // Passenger sweep, brushed trim and a contrasting seam on the sport trims.
  const beltY=dash-(mpv?0.075:0.104);
  strip(p,-a,beltY+0.047,a,beltY,0.570,sedan?0.044:ev?0.037:pickup?0.016:0.01,stitch);
  if(!classic)strip(p,-a,beltY+0.026,a,beltY-0.021,0.568,0.004,metal);
  if(m===VEHICLES.octavia||hot||pickup)for(let i=0;i<58;i++){
    const x=a*(i/29-1),v=beltY+0.047*(1-i/58);
    strip(p,x,v+0.013,x+0.017,v+0.012,0.567,0.0025,stitch);
  }
  p.box(0,dash-0.13,l*0.70,1.795*a,0.061,l*0.58,paint);
  for(const sign of [-1,1]){
    const x=sign*a;
    p.face([[0.89*x,dash-0.096,l*0.45],[0.68*x,dash-0.091,l*0.45],
      [0.49*x,dash-0.092,l*0.982],[0.89*x,dash-0.096,l*0.982]],edge,[0,1,0]);
    const bottom=x*(pickup?0.898:0.858);
    const upper=x*(roofWidth-0.072);
    const z=screen*l, t=brow*l;
    p.face([[bottom,dash,z],[x*0.992,dash,z],
      [x*0.992,dash-0.09,z],[bottom,dash-0.09,z]],base,[0,0,-1]);
    windshieldPost(p,sign,[bottom,dash,z],[upper,h-0.052,t],Math.abs(x*0.992-bottom),
      classic?0x676860:mpv?0x848887:ev?0xd4e1e9:pickup?0x434d5b:sedan?0x555662:0x363e48,pickup);
    p.box(x*0.954,dash-0.205,0,0.081,0.436,l*1.14,base);
    p.face([[x*0.894,dash-0.032,0.185],[x*0.894,dash-0.032,z],
      [x*0.894,dash-0.433,z],[x*0.894,dash-0.433,0.185]],base,[-sign,0,0],vinyl,
      Finish.Leather,[[0,0],[1,0],[1,1],[0,1]]);
    p.face([[x*0.894,dash-0.032,0.185],[x*0.894,dash-0.032,z],
      [x*0.99,dash,z],[x*0.99,dash,0.185]],top,[0,1,0],edge);
    p.box(x*0.906,dash-0.047,0.101,0.035,0.019,1.08,stitch);
    p.box(x*0.91,dash-0.142,0.2,0.055,0.061,0.33,black);
    p.box(x*0.898,dash-0.122,0.25,0.066,0.023,0.224,metal);
    if (!ev) {
      const vx=x*0.787;
      if(!mpv&&!classic)cornerGrille(p,m,x*.848,dash,d.accent);
      if(hot) {
        lens(p,vx,dash-0.068,0.53,0.061,black);
        const cy=dash-0.068;
        relief(p,24,(i,u,dz)=>{
          const [a,b]=spoke(i*Math.PI/12,.065-u);
          return [vx+a,cy+b,.53+dz];
        },[[0,.013,black],[.004,-.009,red],[.008,-.011,red],[.014,-.006,edge],[.017,-.001,black]]);
        for(let i=0;i<8;i++){
          const a=i*Math.PI/4;
          const blade=(r:number,t:number,dz:number):Point=>{
            const [dx,dy]=spoke(a+t,r);
            return [vx+dx,cy+dy,.53+dz];
          };
          p.face([blade(.01,0,-.005),blade(.05,.18,-.004),blade(.05,.44,-.009),blade(.01,.5,-.011)],
            charcoal,[0,0,-1],alu);
        }
        lens(p,vx,cy,.516,.013,metal,12);
        lens(p,vx,cy,.515,.008,vinyl,12);
      } else vent(p,vx,dash-0.066,0.552,pickup?0.099:0.145,pickup?0.154:0.072,classic?charcoal:metal,pickup);
    }
  }
  const ceiling=mpv||classic?0x939594:ev?0xe1e7eb:pickup?0x5a5a58:vinyl;
  p.box(0,h-0.031,0,2*a,0.062,2*l*brow+0.052,ceiling);
  p.box(0,h-0.057,l*brow,1.83*a,0.021,0.043,top);
  if(mpv){
    // With the instruments in the centre there is room for the driver's cubby.
    bezel(p,c,dash-0.052,0.58,0.376,0.092,0.016,edge,0x59656e);
    moulding(p,c,dash-0.052,0.569,0.38,0.096,0.024,0.009,0.018,0x606d77,4);
    bezel(p,c,dash-0.029,0.566,0.134,0.027,0.012,black);
    p.box(c,dash-0.025,0.559,0.111,0.012,0.014,alu);
  }
  if(ev) {
    strip(p,-a,dash-0.051,a,dash-0.051,0.557,0.014,charcoal);
    for(const s of [-1,1]){
      const x=s*a*.742;
      bezel(p,x,dash-0.039,.559,.273,.041,.013,black);
      moulding(p,x,dash-0.039,.547,.279,.046,.017,.007,.017,ivory);
      strip(p,x-.122,dash-.036,x+.122,dash-.036,.553,.004,d.accent);
    }
  }
  p.box(0,dash-0.42,0.20,0.318,0.24,0.72,base);
  if(!ev) {
    p.box(0,dash-0.314,0.27,0.062,0.148,0.073,black);
    p.box(0,dash-0.235,0.27,0.082,0.044,0.087,metal);
  }
  cabinTrim(p,m,eye,d,dash);
  dialSurrounds(p,m,d);
  return p;
}

// Individual seating envelopes, relative to the local tyre plane. Eye-to-roof
// allowance includes the header, headroom and the driver's eye-to-crown height.
const headroom=new Map([
  [VEHICLES.octavia,0.248],[VEHICLES.m5,0.263],[VEHICLES.ranger,0.247],
  [VEHICLES.yaris,0.266],[VEHICLES.golf,0.239],[VEHICLES.felicia,0.226],
  [VEHICLES.scenic,0.282],[VEHICLES.roadster,0.259],
]);

function cabinTrim(p:Panels,m:VehicleModel,eye:Vector3,d:Cluster,dash:number){
  const half=m.width/2;
  const old=m===VEHICLES.felicia, ev=m===VEHICLES.roadster;
  const pickup=m===VEHICLES.ranger, hot=m===VEHICLES.yaris, mpv=m===VEHICLES.scenic;
  const accent=old?edge:ev?ivory:mpv?0xa9b8bf:d.accent;
  const liner=old?0x393e39:ev?0xd4e1e9:mpv?0x586673:0x262b34;
  const screen=coachwork(m).screen*m.length/2;

  // Deep cowl over the gauge panel with a curved edge and two return cheeks.
  const sedan=m===VEHICLES.m5, sport=m===VEHICLES.octavia;
  const extent=d.offset+d.radius+0.055;
  const slices=old?16:hot||sedan?32:24;
  const section=(i:number):Point[]=>{
    const u=i*2/slices-1,t=Math.abs(u),x=d.x+u*extent;
    const hump=sedan||hot?Math.sin(Math.PI*t)*(hot?0.017:0.021)
      :pickup||old?0:sport?0.009*Math.min(1,(1-t)*3):mpv?0.014*(1-u*u):0.008*(1-u*u);
    const y=d.y+d.radius+0.044+hump-Math.pow(t,old?18:12)*0.034;
    const z=d.z-(old?0.021:pickup?0.033:ev?0.024:0.049)+t*t*0.026;
    // Crown, rolled edge, inset piping, then the shadowed underside.
    return [[x,dash+0.018,1.015],[x,y-0.004,z+0.068],[x,y,z+0.014],
      [x,y-0.005,z+0.002],[x,y-0.01,z],[x,y-0.013,z+0.0005],[x,y-0.017,z+0.008],
      [x,y-0.018,d.z+0.022]];
  };
  const rim=pickup||hot||sport?accent:ev?alu:old?0x485045:sedan?0x876049:0x758391;
  const palette=[charcoal,liner,shade(liner,1.4),edge,rim,rim,charcoal,black];
  let a=section(0);
  for(let i=0;i<slices;i++){
    const b=section(i+1);
    for(let j=1;j<b.length;j++)
      p.face([a[j-1],b[j-1],b[j],a[j]],palette[j-1],j<=2?[0,1,0]:j===7?[0,-1,0]:[0,0,-1],palette[j]);
    a=b;
  }
  for(const s of [-1,1]){
    const side=section(s<0?0:slices),front=side[4],back=side[0];
    const base:Point=[front[0],dash-0.095,front[2]];
    for(let i=1;i<=4;i++)p.face([side[i-1],side[i],base],liner,[s,0,0],black);
    p.face([base,back,[back[0],base[1],back[2]]],liner,[s,0,0],black);
    const w=front[0]-s*0.015;
    p.face([front,base,[w,base[1],d.z+0.02],[w,front[1]-0.012,d.z+0.02]],liner,[0,0,-1],black);
    // Recessed door pull and switch strip, visible when glancing across the car.
    const x=s*half;
    p.box(x*0.865,dash-0.164,0.189,0.062,0.06,0.455,liner);
    p.box(x*0.847,dash-0.137,0.193,0.021,0.015,0.373,edge);
    p.box(x*0.864,dash-0.111,0.34,0.036,0.073,0.161,black);
    p.box(x*0.834,dash-0.091,0.345,0.023,0.018,0.13,alu);
    for(let i=0;i<3;i++)p.box(x*0.822,dash-0.154,0.24-i*0.047,
      0.021,0.019,0.035,i===0?accent:black);

    // Recessed windshield seal and defroster slots. Keep the centre clear.
    p.face([[x*0.844,dash,screen],[x*0.97,dash,screen],
      [x*0.94,dash-0.018,0.865],[x*0.777,dash-0.017,0.847]],charcoal,[0,1,0],edge);
    for(let j=0;j<4;j++){
      const tx=s*(half*0.65+j*0.045);
      p.box(tx,dash-0.003,0.905,0.028,0.005,0.01,black);
    }
    // Threaded edge at the window sill.
    if(!old)for(let i=0;i<12;i++)
      p.box(x*0.88,dash-0.044,0.27+i*0.03,0.002,0.003,0.019,accent);
  }
  // Real column and stalks behind the steering wheel. Nothing is attached
  // to the moving ring except its own controls.
  const c=eye.x;
  p.box(c,eye.y-0.37,0.681,0.148,0.121,0.228,vinyl);
  for(const s of [-1,1]){
    p.box(c+s*0.129,eye.y-0.335,0.617,0.167,0.02,0.024,black);
    const x=c+s*.219,y=eye.y-.332;
    p.box(x,y,0.617,0.074,0.029,0.032,vinyl);
    if(!old&&!ev){
      moulding(p,x,y,.593,.081,.037,.014,.006,.017,0x464e59);
      p.box(x+s*.018,y,.596,.018,.03,.017,black);
      for(let i=-2;i<=2;i++)strip(p,x+s*.011,y+i*.005,x+s*.025,y+i*.005,.587,.0018,edge);
      for(const k of [-1,1])strip(p,x-s*.021,y+k*.005,x-s*.01,y,.595,.0021,ivory);
      strip(p,x-s*.023,y,x-s*.01,y,.595,.0021,ivory);
    }else for(let i=0;i<3;i++)
      p.box(c+s*(0.206+i*0.012),eye.y-0.327,0.60,0.004,0.009,0.002,alu);
  }
  if(!ev){
    const y=dash-(pickup?0.185:0.224);
    const count=mpv?2:3;
    for(let j=0;j<count;j++){
      const x=(j-(count-1)/2)*0.091;
      lens(p,x,y,0.474,0.033,black);
      band(p,x,y,0.47,0.029,0.004,old?edge:alu,16);
      strip(p,x,y+0.011,x+0.007,y+0.023,0.465,0.003,j===0?0x6ab5df:j===1?ivory:red);
    }
  }
}

const cellCount=12;
function roadsterMeter(p:Panels,d:Cluster) {
  // Fixed prefix of quads. Changing a level only recolours these cells.
  for(let row=0;row<2;row++)for(let i=0;i<cellCount;i++){
    const x=d.x+(5.5-i)*0.0105;
    const y=d.y-0.027-row*0.013;
    strip(p,x-0.004,y,x+0.004,y,d.z-0.006,0.008,black);
  }
  // Battery outline to the left, thrust chevrons to the right.
  const x=d.x+0.076,y=d.y-0.027,z=d.z-0.005;
  strip(p,x-0.006,y,x+0.006,y,z,0.008,ivory);
  strip(p,x-0.009,y,x-0.006,y,z,0.003,ivory);
  for(const s of [-1,1]) {
    const u=d.x-0.075;
    strip(p,u,y-0.008,u+s*0.005,y-0.016,z,0.002,d.accent);
  }
}

function jetMeterUpdater(mesh:import("@babylonjs/core/Meshes/mesh").Mesh) {
  const colors=Float32Array.from(mesh.getVerticesData("color")!);
  let previous=-1;
  return (charge:number,thrust:number)=>{
    const fuel=Math.ceil(charge*cellCount);
    const power=Math.ceil(thrust*cellCount);
    const key=fuel*16+power;
    if(previous===key)return;
    previous=key;
    for(let j=0;j<cellCount*2;j++){
      const rgb=j<cellCount
        ? j>=fuel ? 0x344656 : fuel<=3 ? amber : 0x64e7b5
        : j-cellCount<power ? 0x68dfff : 0x223847;
      for(let v=j*16;v<(j+1)*16;v+=4) {
        colors[v]=(rgb>>16)/255;
        colors[v+1]=((rgb>>8)&255)/255;
        colors[v+2]=(rgb&255)/255;
      }
    }
    mesh.updateVerticesData("color",colors);
  };
}

export class DriverCockpit {
  readonly root:TransformNode;
  readonly eye:Vector3;
  private readonly wheel;
  private readonly needles;
  private readonly digits;
  private readonly reverse;
  private readonly material;
  private readonly upholstery;
  private readonly meter?:ReturnType<typeof jetMeterUpdater>;
  private readonly speedScale:number;
  private readonly circuitEngine?:DriveEffects;
  private readonly view=Quaternion.Identity();
  private previousSpeed=-1;
  private suspended=false;
  private readonly exterior;
  private visible=false;
  constructor(readonly vehicle:TransformNode, readonly model:VehicleModel,race=false) {
    this.speedScale=race?320:160;
    if(race)this.circuitEngine=new DriveEffects(model);
    const scene=vehicle.getScene();
    this.exterior=vehicle.getChildMeshes().filter(mesh=>mesh.isVisible);
    const root=this.root=new TransformNode("driver:"+vehicle.name,scene);
    root.parent=vehicle;
    const eye=this.eye=new Vector3(model.width*0.218,model.height-headroom.get(model)!,0);
    const d=layout(model,eye);
    const displayY=d.y+(model===VEHICLES.scenic || model===VEHICLES.roadster?0.011:0.023);
    const mat=this.material=paintMaterial(scene,"instrument lighting",false);
    mat.disableLighting=true;
    mat.emissiveColor.set(0.94,0.94,0.94);
    const trim=this.upholstery=paintMaterial(scene,"cockpit:brushed-trim");
    trim.specularColor.set(0.081,0.091,0.107);
    trim.specularPower=36;
    // Keep StandardMaterial's four slots. Even a hidden cabin remains a
    // registered receiver in the fixed solar and driving light layouts.
    trim.emissiveColor.set(0.39,0.4,0.42);
    const part=(panels:Panels,name:string,material=mat)=>{
      const mutable=name==="display" || (name==="instruments" && model===VEHICLES.roadster);
      const mesh=panels.mesh(scene,"cockpit:"+name,material,mutable);
      mesh.parent=root;
      mesh.metadata={kind:"cockpit",depthCaster:false,shadowCaster:false};
      return mesh;
    };
    const dashboard=panel(model,eye,d),lit=new Panels();
    if(model===VEHICLES.roadster)roadsterMeter(lit,d);
    stack(lit,dashboard,model,eye.y,d.accent);
    instruments(lit,model,d,this.speedScale);
    part(dashboard,"dash",trim);
    const display=part(lit,"instruments");
    if(model===VEHICLES.roadster)this.meter=jetMeterUpdater(display);
    this.wheel=part(steeringWheel(model,d.accent),"steering",trim);
    this.wheel.position.set(eye.x,eye.y-(model===VEHICLES.ranger?0.373:0.35),0.551);
    this.wheel.rotation.x=0.10;
    this.needles=[1,-1].map(side=>{
      const p=new Panels();
      p.box(0,d.radius*0.322,0,0.004,d.radius*0.91,0.004,d.pointer);
      lens(p,0,0,-0.005,0.011,black,16);
      band(p,0,0,-0.006,0.010,0.0025,metal,16);
      lens(p,0,0,-0.007,0.006,edge,12);
      const tip=d.radius*0.78;
      p.face([[-0.003,0,-0.0025],[0.003,0,-0.0025],[0.001,tip,-0.0025],[-0.001,tip,-0.0025]],d.pointer,[0,0,-1],ivory);
      const needle=part(p,side>0 ? "kmh" : "rpm");
      needle.position.set(d.x+side*d.offset,d.y,d.z-0.003);
      return needle;
    });
    this.digits=[0,1,2].map(col=>{
      const p=new Panels();
      const size=model===VEHICLES.scenic||model===VEHICLES.roadster?0.026:0.019;
      digit(p,8,0,0,0,size,ivory);
      const mesh=part(p,"display");
      mesh.position.set(d.x+(1-col)*size*1.415,displayY,d.z);
      return mesh;
    });
    const gear=new Panels();
    for(const x of [-0.008,0.008])gear.box(x,0.006,0,0.004,0.015,0.004,amber);
    for(const y of [0,0.013])gear.box(0,y,0,0.018,0.003,0.004,amber);
    gear.box(0.008,-0.007,0,0.004,0.014,0.004,amber);
    strip(gear,0.003,0,-0.009,-0.015,-0.001,0.004,amber);
    this.reverse=part(gear,"reverse");
    this.reverse.position.set(d.x,displayY+0.043,d.z-0.005);
    root.setEnabled(false);
  }

  update(camera:UniversalCamera,car:Pick<VehicleEntity,"speed"|"steering"> &
    Partial<Pick<VehicleEntity,"jetCharge"|"jetThrust">>,yaw=0,pitch=0,suspended=false) {
    if(!this.visible) {
      this.visible=true;
      noteDriverCamera(this.vehicle,true);
      for(const mesh of this.exterior) mesh.isVisible=false;
      this.root.setEnabled(true);
    }
    if(this.suspended!==suspended){
      this.suspended=suspended;
      for(const mesh of this.digits)mesh.setEnabled(!suspended);
      for(const mesh of this.needles)mesh.setEnabled(!suspended);
      if(suspended){
        this.reverse.setEnabled(false);
        this.meter?.(0,0);
      }
    }
    if(!suspended)this.updateInstruments(car);
    Vector3.TransformCoordinatesToRef(this.eye,this.vehicle.computeWorldMatrix(true),camera.position);
    camera.fov=1.13;
    Quaternion.RotationYawPitchRollToRef(Math.PI+yaw,-0.065-pitch,0,this.view);
    this.vehicle.rotationQuaternion!.multiplyToRef(this.view,camera.rotationQuaternion??=Quaternion.Identity());
    camera.rotationQuaternion.toEulerAnglesToRef(camera.rotation);
  }

  private updateInstruments(car:Pick<VehicleEntity,"speed"|"steering"> &
    Partial<Pick<VehicleEntity,"jetCharge"|"jetThrust">>) {
    const speed=car.speed, kmh=Math.abs(speed)<=0.2 ? 0 : Math.min(999,Math.round(Math.abs(speed)*3.6));
    if(kmh!==this.previousSpeed) {
      const old=String(this.previousSpeed).padStart(3," "),next=String(kmh).padStart(3," ");
      for(let i=0;i<3;i++) if(old[i]!==next[i] || this.previousSpeed<0) {
        this.digits[i].updateVerticesData("color",segmentColors[next[i]===" "?10:Number(next[i])]);
      }
      this.previousSpeed=kmh;
    }
    this.reverse.setEnabled(speed < -0.2);
    this.meter?.(car.jetCharge??0,car.jetThrust??0);
    this.wheel.rotation.z=-car.steering*5.2;
    this.needles[0].rotation.z=(Math.min(1,kmh/this.speedScale)-0.5)*sweep;
    if(this.circuitEngine){
      // The car pose only carries speed. Follow the same seven automatic
      // bands as the audio, without assuming driver load or a boost event.
      this.circuitEngine.update(performance.now()/1000,speed,0,circuitCoast);
      this.needles[1].rotation.z=(this.circuitEngine.rpm/8000-.5)*sweep;
      return;
    }
    // Simulated automatic ratios. No engine state feeds back into prediction.
    const ratio=Math.min(1,Math.abs(speed)/this.model.maxForwardSpeed);
    const gear=1+Math.min(4,Math.floor(ratio*5));
    const output=this.model===VEHICLES.roadster ? ratio : 0.11+0.78*ratio*5/gear;
    this.needles[1].rotation.z=(output-0.5)*sweep;
  }

  hide(camera:UniversalCamera) {
    if(!this.visible)return;
    this.visible=false;
    noteDriverCamera(this.vehicle,false);
    for(const mesh of this.exterior)mesh.isVisible=true;
    this.root.setEnabled(false);
    camera.rotationQuaternion=null;
    camera.rotation.z=0;
    camera.upVector.set(0,1,0);
    camera.fov=0.85;
  }

  dispose(camera:UniversalCamera) {
    this.hide(camera);
    this.root.dispose();
    this.material.dispose();
    this.upholstery.dispose();
  }
}
