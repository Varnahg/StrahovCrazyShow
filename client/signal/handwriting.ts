import type { Scene } from "@babylonjs/core/scene";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { isSignalThreat } from "../../shared/signal/messages";
import { paint, random } from "./materials";

// Original pen centrelines in notebook units. Baseline 0, x-height 8,
// ascenders about 15. Most lower-case letters enter and leave at height 2.
// Subsequent paths are pen lifts (crossbars, dots and separate stems).
type Glyph = readonly [advance: number, ...paths: number[][]];
const letters: Record<string,Glyph> = {
  a:[9,[0,2,1.9,6.1,4.4,8.2,6.4,7.3,5.3,8.1,2.7,7.2,1.4,4.2,1.5,1.4,2.7,.1,4.6,.8,6.1,4.1,6.6,8.1,6.3,3.8,6.5,.9,7.5,.3,9,2]],
  b:[9,[0,2,2.8,7.6,4.9,13.2,4.1,15.2,2.8,14,1.8,8.9,1.3,1,.9,.1,2.5,5.4,5,7.9,7,6.4,6.9,3.1,5.6,.8,3.5,0,2.2,1.4,3.6,.8,6.7,.9,9,2]],
  c:[7.7,[0,2,1.4,5.4,4.1,8.1,6,7.4,5.5,6.3,5.8,7.7,3.6,7.9,1.4,5.6,1.1,2.6,2.4,.4,5.1,.2,7.7,2]],
  d:[9.6,[0,2,2.2,6.7,4.7,8.2,6.6,7.2,4.8,8,2.4,6.9,1.3,3.7,1.9,.7,3.6,0,5.4,2.2,6.7,6.8,7.7,14.7,6.8,9,6.3,3.4,6.9,.4,8.2,.3,9.6,2]],
  e:[7.7,[0,2,4.5,4.4,5.9,6.8,4.6,8.1,2.3,6.9,1.2,4.4,1.8,1.5,3.5,.2,5.7,.5,7.7,2]],
  f:[7.6,[0,2,2.6,6.5,4.1,12.7,3.7,15.1,2.2,13.2,1.8,7.1,2.1,-2.5,3.4,-5.7,5,-4.5,4.9,-1.7,2.4,.8,4.1,.2,6.3,.8,7.6,2],[.4,6.1,3.2,6.7,6.6,6.6]],
  g:[9,[0,2,2,6.2,4.3,8.1,6.4,7.2,4.3,8.2,2.1,6.5,1.3,3.3,1.9,.7,3.8,.4,5.9,3.7,6.6,8.1,6.2,2.4,5.8,-3.6,4.1,-6,2.1,-5.3,3,-3,6.3,-.6,9,2]],
  h:[10,[0,2,3.1,8.8,4.6,13.2,3.9,15.1,2.5,13.1,1.8,8.5,1.25,2.2,1.3,.1,2.8,5.1,5,7.9,6.9,7,6.9,3,7.1,.4,8.5,.2,10,2]],
  i:[4.8,[0,2,1.9,5.9,2.2,7.9,1.9,3.8,2.1,.8,3.2,.27,4.8,2],[2.5,11.3,2.7,11.95]],
  j:[5.2,[0,2,2.2,5.9,2.8,8,2.6,2.8,2.3,-3.6,.6,-6,-1.2,-5.4,-.8,-3.3,2,-1,5.2,2],[3,11.4,3.3,12]],
  k:[9,[0,2,3.4,9.6,4.6,13.8,3.6,15,2.2,12.7,1.7,6.6,1.1,.1,2,4.1,4.5,7.4,6.1,8,6.5,6.7,5.4,5.2,2.8,4.2,4.7,3.9,6.7,.61,7.9,.3,9,2]],
  l:[5.8,[0,2,2.4,6.5,4.2,12,4,14.8,2.6,14.7,1.4,10.6,1.1,4.2,1.7,1.3,3.1,.1,4.6,.6,5.8,2]],
  m:[14.1,[0,2,1.7,6.1,2.3,7.8,2.1,3.6,1.9,.2,3.5,5.5,5.3,7.9,6.8,7.1,6.7,3.6,6.4,.1,7.9,5.5,9.7,7.8,11.1,6.8,11.1,3.3,11.3,.7,12.6,.35,14.1,2]],
  n:[9.9,[0,2,1.8,6.5,2.1,7.8,2,3.5,1.8,.2,3.4,5.1,5.6,8,7.1,6.7,6.8,2.3,7.6,.22,8.5,.3,9.9,2]],
  o:[8.9,[0,2,1.6,6,3.7,8.2,6.3,7.6,7.3,4.3,6.3,1.1,4.1,.03,2,1,1.3,3.6,2.1,6.9,4.2,8.2,6.3,7.4,7.3,5.3,7.8,3.3,8.9,2]],
  p:[9.7,[0,2,2.3,6.9,2.6,8.1,2.1,2.7,1.4,-5.6,1.8,-1.2,2.5,4.1,4.8,7.7,6.9,7.5,7.6,5,6.5,1.6,4.3,.59,3.2,1.8,4.7,.45,7.2,.32,9.7,2]],
  q:[9.7,[0,2,2.4,6.9,4.9,8,6.5,6.4,4.8,7.8,2.6,7,1.3,3.6,2,.8,4,.3,5.9,3.7,6.7,8.1,6.3,1.6,6,-5.5,7.6,-1.8,9.7,2]],
  r:[7.6,[0,2,1.8,5.9,2.2,8.4,1.3,8.4,1.9,7.4,4,7,5.9,7.6,5,5.1,4.6,1.7,5.1,.4,6.2,.3,7.6,2]],
  s:[7.6,[0,2,2.7,5.9,4.8,8.5,4.7,7,5.2,5.2,6.3,2.7,5.2,.48,2.9,.08,1.8,1.4,3.3,.5,5.6,.57,7.6,2]],
  t:[6.5,[0,2,2.6,7.3,3.6,12.3,3.1,7.6,2.6,3.8,2.9,.76,4.2,.2,6.5,2],[.32,7.8,3.5,8.5,6.1,8.5]],
  u:[9.8,[0,2,1.8,6.2,2.4,7.9,1.9,3.1,2.25,.78,3.6,.15,5.6,2.1,7.3,7.7,6.8,4.2,6.9,1,8,.27,9.8,2]],
  v:[8.6,[0,2,1.3,5.3,1.7,7.6,2.2,6.1,2.9,1.3,4.2,.37,6.4,3.44,7.4,7.8,6.9,5.1,7.1,3.3,8.6,2]],
  w:[13.6,[0,2,2,7.7,2.5,1.6,4.1,.25,6.1,3.5,6.9,7.1,7.4,1.7,9.1,.27,11.3,3.5,12,7.8,11.9,4,13.6,2]],
  x:[8.8,[0,2,1.4,6.4,2.1,7.8,4.4,4.5,6.4,.3,8.8,2],[7.8,7.9,4.4,4,1,.2]],
  y:[9.3,[0,2,2.1,6,2.3,7.7,1.8,3.5,2.3,.7,4.1,.33,6.2,3.6,7.4,8,7,2,6.6,-3.1,5,-5.9,2.9,-5.65,3.34,-3.5,6.8,-.52,9.3,2]],
  z:[8.5,[0,2,1.6,6.2,2.4,7.5,4.6,7.4,6.9,7.9,4.2,4.2,1.5,.4,3.7,1,6.8,.31,8.5,2]],
  A:[13,[.4,0,3.1,7.8,6.4,15,8.6,10.9,10.6,2.4,11.8,.6,13,2],[1,5.8,6.7,6.4,11,6.6]],
  B:[12,[2,.1,2.7,8,3,14],[-.3,12.9,4.3,14.4,8.4,14,10.1,12,8.7,9,4.1,7.3,8.4,7.7,10.6,5.3,9.4,1.9,5.8,.3,1,.4]],
  C:[12,[10.7,10.9,10.9,13.4,8.1,14.5,4.2,12.8,1.5,7.7,1.9,2.6,4.9,.3,9,1,11.1,3.75]],
  D:[13,[1.7,.15,2,6.7,2.7,14.2],[0,13.3,5,14.6,9.7,13.6,11.7,9.3,10.6,4.55,7.2,1.1,2.9,.3,-.2,1.2]],
  E:[11,[10,13,7.4,14.8,3.8,13.6,2.5,10.6,3.5,8.5,6.8,7.6,3.5,7.31,1,4.65,1.86,1.38,5.3,.13,10.1,1.91]],
  F:[11,[1,.12,2,7.2,3.4,14.1],[.6,13.6,4.8,14.5,10.8,14.9],[.3,7,4.7,7.6,8.4,7.65]],
  G:[13,[11,10.3,10.3,13.6,7.7,14.4,3.6,12.1,1.4,6.3,2.4,1.5,6,.1,9.6,1.6,10.2,6.9,6.1,6.4]],
  H:[14,[1,.2,2.4,8,2.9,14],[.75,6,6.5,6.8,12.3,7.4],[11.3,14.3,10.4,6.7,10.2,.4,13,2]],
  I:[6,[3.84,14.9,2,7,1.7,0],[.5,14,5.5,14.5],[-.2,0,4,.39]],
  J:[9,[.6,13.8,8.8,14.7],[6.8,14.8,6.4,6.1,5.3,.6,2.84,-1.7,-.19,-.66,-.49,1.49]],
  K:[13,[1,.09,2.3,8.2,2.5,14.3],[11.8,14.6,7.33,10.4,2.8,6.7,5.14,6.4,9.6,.73,11.71,.38,13,2]],
  L:[11,[2.1,13.6,3.2,14.4,3.7,12.3,1.5,2.1,1.4,.09,4.5,.47,8.5,.02,11.3,1.3]],
  M:[16,[1,.1,2,8.4,3.6,14.7,5.7,10.5,7.2,4.6,10.9,11.5,13.4,14.6,13.4,8,13.8,.67,16,2]],
  N:[14,[.7,.1,1.8,7.6,3.1,14.5,6.3,10.1,10.9,.32,11.9,5.8,12.5,14.72]],
  O:[13,[6.7,14.3,3.1,12.1,1.4,6.5,2.7,1.6,6.3,.1,10.4,2.4,11.8,8.8,10.3,13.4,6.5,14.3]],
  P:[12,[1.3,.2,2.3,8.5,3.4,14.1],[0,13.25,5.2,14.61,9.5,13.98,10.8,11.9,9.4,8.8,5.8,7.27,2.6,7.62]],
  R:[13,[1,.05,2,8,2.75,14.11],[0,13.3,4,14.4,9.8,14,11,11.7,8.51,8.31,3,7.04,5.77,6.84,10.4,.52,12.8,1.03]],
  S:[12,[10.2,11.4,10.3,13.48,7.3,14.58,3.9,13.22,2.2,10.89,3.6,8.39,8.2,6.66,9.5,4.23,7.78,1.03,4.34,.04,1.15,1.38,.74,3.65]],
  T:[12,[.4,13.84,6,14.54,12,14.88],[6.75,14.4,5.41,6.1,5,1,6.36,.2,7.85,1.38]],
  U:[13,[2,14.3,1.2,6.3,1.32,2.41,3.2,.18,6.8,.51,9.8,5.1,11.5,14.4,10.3,7.82,10.54,1.3,12.95,2]],
  V:[13,[.49,14.28,1.6,11.5,4.6,.17,8,5.2,12.8,14.57]],
  Y:[13,[.4,14.1,4.9,7.5,7.3,7,12,14.8],[5.9,7.6,5.7,4.4,4.4,-.8]],
  Z:[12,[.8,13.5,5.96,14.4,11.73,14.4,5.6,7.21,.38,.48,6.22,.84,11.73,.32]],
  ".":[3.8,[1.1,.2,1.44,.83]],
  ",":[3.8,[1.47,.72,1.25,-.39,.14,-2.6]],
  "!":[4.9,[3.3,14.25,1.8,5.5,1.81,3.9],[1.39,.25,1.69,.84]],
  "?":[8.9,[.21,11.2,1.63,13.63,4.88,14.19,7.14,12.1,6.54,9.31,3.1,6.47,2.7,4.17],[2.34,.3,2.69,.89]],
  "-":[6.7,[.45,5.4,3.56,5.86,6.33,5.9]],
  "0":[10,[5,14.4,2.2,12.7,1,6.91,2.15,1.3,5.12,.04,8,2.1,8.7,9.25,7.3,13.5,4.8,14.35]],
  "1":[8,[.34,10.49,5.5,14.22,4.64,6.21,4.59,.07]],
  "2":[10,[.36,10.27,1.86,13.29,5.3,14.28,8.22,12.2,6.9,8.71,.39,.45,5.78,.76,9.2,1.21]],
  "3":[10,[1,12.9,5.7,14.35,8.25,12.53,7.79,9.73,4,7.63,6.82,7.66,8.27,5.19,7.16,1.71,3.4,.18,.6,1.54]],
  "4":[11,[5.7,14.35,.3,4.8,4.6,4.98,10,5.61],[7.73,10.1,7.34,4.46,7,0]],
  "5":[10,[8.36,14.42,2.02,13.94,1.71,7.84,5.47,8.27,8.49,6.12,8.1,2.42,4.91,.37,.31,1.53]],
  "6":[10,[8.78,14.54,4.7,12.52,1.16,7.27,1.37,2.21,4.73,.31,8,2.13,8.24,5.83,5.18,7.66,1.45,5.96]],
  "7":[10,[.1,13.57,5,14.36,9.5,14.35,5.26,7.17,2.63,.02],[1.92,7.13,7.95,7.32]],
  "8":[10,[2.11,9.4,1.84,12.68,5.43,14.06,8.23,12.4,7.29,9.68,1.74,5.2,1.47,2.26,4.67,.31,7.97,1.87,8.36,4.06,5.77,6.79,2.11,9.4]],
};

type Note={id:number;text:string};
type Handpoint={x:number;y:number;radius:number};
type Entrance={x:number;y:number};
type Pen={ink:string;slant:number;squeeze:number;weight:number;shake:number;seed:number};
const hands=[
  {ink:"#1c3559",slant:.163,squeeze:.95,weight:1,shake:.106},
  {ink:"#222331",slant:.061,squeeze:.86,weight:1.04,shake:.133},
  {ink:"#163d41",slant:.224,squeeze:.912,weight:.962,shake:.111},
  {ink:"#223151",slant:.127,squeeze:.89,weight:.967,shake:.143},
];
const blood={ink:"#741b1e",slant:.075,squeeze:.923,weight:1.37,shake:.193};

function glyph(ch:string):Glyph {
  const [base,mark]=ch.normalize("NFD");
  const source=letters[base];
  if(!source)throw new RangeError("Chybí tahy pro znak "+ch);
  if(!mark)return source;
  const [width,...paths]=source;
  const x=base==="i"?2.56:width*.46;
  if(mark==="\u0301"){
    if(base==="i")paths.pop();
    const h=base===base.toUpperCase()?17:10.45;
    paths.push([x-.6,h,x+1,h+1.6,x+2.25,h+3.26]);
  }else if(mark==="\u030a"){
    paths.push([x-.62,10.63,x-1.54,11.8,x-1,13.43,x+.49,13.87,x+1.66,12.76,
      x+1.28,11.17,x+.12,10.58,x-.74,10.68]);
  }else if(mark==="\u030c"){
    if(base==="d"||base==="t"){
      const X=base==="d"?10.4:6.43;
      paths.push([X,15.77,X-.11,14.4,X-1.2,12.39]);
    }else{
      const h=base===base.toUpperCase()?16.57:10.4;
      paths.push([x-2.32,h+2.35,x,h,x+2.62,h+2.71]);
    }
  }
  return [width,...paths];
}

function style(note:Note):Pen {
  let seed=137+note.id;
  for(let i=0;i<note.text.length;i++)seed=Math.imul(seed^note.text.charCodeAt(i),16777619)>>>0;
  const hand=isSignalThreat(note.text)?blood:hands[seed%hands.length];
  return {...hand,seed};
}

const space=6.9;
function lineWidth(text:string){
  let width=0;
  for(const letter of text)width+=letter===" "?space:glyph(letter)[0];
  return width;
}

// Balance word widths without breaking after a single Czech preposition.
// A sentence boundary gets a slight preference over an even right edge.
function wrap(text:string,width:number){
  const words=text.split(" "),lengths=words.map(lineWidth),n=words.length;
  const cost:number[]=[...Array(n).fill(Infinity),0], next=Array<number>(n);
  for(let i=n-1;i>=0;i--){
    let used=0;
    for(let j=i;j<n;j++){
      used+=lengths[j]+(j===i?0:space);
      if(used>width)break;
      const end=j===n-1;
      const alone=words[j].length===1&&!end;
      const score=cost[j+1]+(.068+(1-used/width)**2*(end?.38:1))+(alone?1:0)-
        (/[.!?]$/.test(words[j])?.074:0);
      if(score<cost[i]){cost[i]=score;next[i]=j+1;}
    }
  }
  if(!Number.isFinite(cost[0]))return [];
  const lines:string[]=[];
  for(let i=0;i<n;i=next[i])lines.push(words.slice(i,next[i]).join(" "));
  return lines;
}

/** Cubic Hermite curve through successive turning points of one pen movement.
 * Its tangent and an individual pressure envelope control the inked width. */
function interpolate(path:Entrance[],scale:number,pen:Pen,rnd:()=>number) {
  const samples:Handpoint[]=[];
  const phase=rnd()*Math.PI*2;
  for(let i=0;i<path.length-1;i++){
    const a=path[Math.max(0,i-1)],b=path[i],c=path[i+1],d=path[Math.min(path.length-1,i+2)];
    const count=Math.max(2,Math.ceil(Math.hypot(c.x-b.x,c.y-b.y)/3));
    const fall=(c.y-b.y)/Math.max(1,Math.hypot(c.x-b.x,c.y-b.y));
    for(let j=i?1:0;j<=count;j++){
      const t=j/count,k=t*t*(3-2*t);
      const left=.435*t*(1-t)*(1-t),right=.435*t*t*(t-1);
      const at=(key:"x"|"y")=>b[key]+(c[key]-b[key])*k+(c[key]-a[key])*left+(d[key]-b[key])*right;
      const pressure=.406+.11*fall+.058*Math.sin(phase+.764*(i+t))+.048*rnd();
      const taper=path.length>2?.69+.31*Math.min(1,(i+t)*1.65,(path.length-1-i-t)*1.48):1.23;
      const radius=pressure*taper*scale*pen.weight;
      const shake=pen.shake*scale*.41;
      samples.push({x:at("x")+shake*(rnd()-.5),y:at("y")+shake*(rnd()-.5),radius});
    }
  }
  return samples;
}

function penLine(line:string,x:number,baseline:number,size:number,pen:Pen,rnd:()=>number){
  const tilt=(rnd()-.5)*.081,phase=rnd()*5;
  const paths:Entrance[][]=[];
  let previous:Entrance[]|undefined;
  const left=x;
  for(const ch of line){
    if(ch===" "){x+=space*size*pen.squeeze;previous=undefined;continue;}
    const [advance,...strokes]=glyph(ch);
    const stretch=size*pen.squeeze*(.964+.072*rnd());
    const height=size*(.944+.112*rnd());
    const lean=pen.slant+.053*(rnd()-.5);
    for(const [index,stroke] of strokes.entries()){
      const path:Entrance[]=[];
      for(let j=0;j<stroke.length;j+=2){
        const y=stroke[j+1]-2;
        const jitter=Math.abs(y)<.01?0:pen.shake*size;
        const xx=x+stretch*stroke[j]+lean*y*height+(rnd()-.5)*jitter;
        const dx=xx-left;
        const yy=baseline-2*size-y*height+tilt*dx+Math.sin(phase+dx*.032)*1.72+
          Math.sin(phase+dx*.078)*.69+(rnd()-.5)*jitter;
        path.push({x:xx,y:yy});
      }
      const joins=index===0&&stroke[0]===0&&stroke[1]===2;
      if(joins&&previous)previous.push(...path.slice(1));
      else paths.push(path);
      if(index===0) {
        const exits=stroke.at(-2)===advance&&stroke.at(-1)===2;
        previous=exits?(joins&&previous?previous:path):undefined;
      }
    }
    x+=advance*stretch;
  }
  return paths.map(path=>interpolate(path,size,pen,rnd));
}

/** The layout is generated once per sheet and not during scene rendering. */
export function handwriting(note:Note) {
  const pen=style(note),rnd=random(pen.seed);
  let size=3.55,lines:string[]=[];
  for(;size>=2.44;size-=.065){
    lines=wrap(note.text,391/(size*pen.squeeze));
    if(lines.length&&lines.length<=6)break;
  }
  if(!lines.length||lines.length>6)throw new RangeError("Vzkaz se nevejde na list");
  const step=Math.min(91,Math.floor(435/Math.max(1,lines.length-1)));
  const top=167+Math.max(0,(6-lines.length)*17);
  const rows=lines.map((text,i)=>{
    const y=top+step*i;
    const x=58+(rnd()-.5)*13+(i===0?7:0);
    return {text,y,paths:penLine(text,x,y,size,pen,rnd)};
  });
  const digits=String(note.id+1).padStart(2,"0");
  const number=penLine(digits,386,89,2.51,pen,rnd);
  return {pen,rows,number,size,threat:isSignalThreat(note.text)};
}

function trace(g:CanvasRenderingContext2D,paths:Handpoint[][],color:string) {
  g.fillStyle=g.strokeStyle=color;
  g.lineJoin=g.lineCap="round";
  for(const stroke of paths){
    // Round, pressure-sensitive nib. A narrow central line closes cusps
    // where the pen reverses direction (notably the Czech acute accent).
    const x:number[]=[],y:number[]=[];
    g.beginPath();
    for(let i=0;i<stroke.length;i++) {
      const a=stroke[Math.max(i-1,0)],b=stroke[Math.min(i+1,stroke.length-1)];
      const p=stroke[i];
      const k=p.radius/Math.max(.0001,Math.hypot(b.x-a.x,b.y-a.y));
      const nx=(b.y-a.y)*k,ny=(a.x-b.x)*k;
      g.lineTo(p.x+nx,p.y+ny);
      x.push(p.x-nx);y.push(p.y-ny);
    }
    for(let i=stroke.length-1;i>=0;i--)g.lineTo(x[i],y[i]);
    g.closePath();
    g.fill();
    g.beginPath();
    for(const p of stroke)g.lineTo(p.x,p.y);
    g.lineWidth=1.18;
    g.stroke();
  }
}

type Random=()=>number;
const width=512,height=720;
function stationery(g:CanvasRenderingContext2D,rnd:Random,step:number,top:number){
  // Fibres, faded ruling, a worn left edge and a three-way pocket fold.
  const pixels=g.createImageData(width,height);
  const a=pixels.data;
  const phase=rnd()*6.2;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=4*(y*width+x);
    const edge=Math.min(x,y,width-x,height-y);
    const pulp=8*Math.sin(x*.038+y*.014+phase)+4*Math.cos(x*.075-y*.15);
    const wear=32*Math.exp(-edge/15)*(1+.3*Math.sin(x*.08-y*.077));
    const value=220+pulp+17*(rnd()-.5)+9*rnd()-wear;
    a[i]=value+13;a[i+1]=value+6;a[i+2]=value-13-wear*.52;a[i+3]=255;
  }
  g.putImageData(pixels,0,0);
  g.lineWidth=.9;
  for(let y=top-step*1.5;y<height;y+=step/2){
    g.strokeStyle="rgba(68,111,124,.28)";
    g.beginPath();g.moveTo(0,y);g.lineTo(width,y-1.6);g.stroke();
  }
  g.strokeStyle="rgba(48,88,102,.4)";
  g.beginPath();g.moveTo(42,0);g.lineTo(39,height);g.stroke();
  for(let i=0;i<3;i++){
    const y=114+241*i;
    g.fillStyle="#ab9d7d";
    g.beginPath();g.ellipse(17,y+2,9,10,0,0,Math.PI*2);g.fill();
    g.fillStyle="#514b43";
    g.beginPath();g.ellipse(17,y,7.3,8.5,0,0,Math.PI*2);g.fill();
  }
  for(const [x,y,angle] of [[253,0,.026],[0,241,Math.PI/2+.011],[0,488,Math.PI/2-.022]]){
    g.save();g.translate(x,y);g.rotate(angle);
    const fold=g.createLinearGradient(-14,0,13,0);
    fold.addColorStop(0,"rgba(51,36,19,0)");
    fold.addColorStop(.46,"rgba(51,36,19,.095)");
    fold.addColorStop(.54,"rgba(255,255,255,.32)");
    fold.addColorStop(1,"rgba(255,255,255,0)");
    g.fillStyle=fold;g.fillRect(-14,-height,27,2*height);g.restore();
  }
}

function stain(g:CanvasRenderingContext2D,rnd:Random,x:number,y:number,r:number) {
  g.save();
  g.translate(x,y);
  g.rotate(rnd());
  g.scale(1,.72);
  for(let layer=0;layer<5;layer++){
    g.fillStyle=layer<3?"rgba(96,15,12,.29)":"rgba(82,12,16,.22)";
    g.beginPath();
    for(let i=0;i<67;i++){
      const angle=Math.PI*2*i/67;
      const grain=1+.22*Math.sin(7*angle)+.118*Math.sin(16*angle);
      const size=r*grain*(1-layer*.097)*(.82+rnd()*.41);
      g.lineTo(size*Math.cos(angle),size*Math.sin(angle));
    }
    g.closePath();g.fill();
  }
  for(let j=0;j<21;j++){
    const a=rnd()*Math.PI*2,d=(1+rnd()*1.14)*r;
    const size=.41+rnd()**3*r*.112;
    g.fillStyle="rgba(108,20,19,"+(.18+rnd()*.66)+")";
    g.beginPath();g.ellipse(d*Math.cos(a),d*Math.sin(a),size,size*1.35,rnd(),0,Math.PI*2);g.fill();
  }
  g.restore();
}

function mark(g:CanvasRenderingContext2D,pen:Pen,rnd:Random,threat:boolean){
  const stroke=(points:number[][],width=1.77)=>{
    g.strokeStyle=pen.ink;
    g.lineWidth=width;g.beginPath();
    for(const [x,y] of points)g.lineTo(x+(rnd()-.5)*1.46,y+(rnd()-.5)*1.66);
    g.stroke();
  };
  const oval=(x:number,y:number,w:number,h:number,amount=1)=>{
    const pts=Array.from({length:Math.ceil(48*amount)+1},(_,i)=>{
      const a=i/48*2*Math.PI;
      return [x+w*Math.cos(a)+1.62*Math.sin(2*a),y+h*Math.sin(a)-.094*w*Math.cos(a)];
    });
    stroke(pts);
  };
  oval(409,72,48,31,1.127);
  // Marginal ballpoint drawings: a latch key, a staring eye or a lit
  // window among empty ones. No printed masthead or system typefaces.
  g.save();g.translate(375,655);g.rotate((rnd()-.44)*.22);
  if(threat||pen.seed%3===0) {
    stroke([[-61,5],[-42,-6],[-21,-17],[1,-19],[21,-16],[49,-2],[67,7]],2.63);
    stroke([[-56,4],[-28,14],[-7,21],[14,20],[41,14],[63,6]]);
    oval(1,.4,20,19);oval(2,0,17,18);
    for(let i=-9;i<=9;i++){
      const r=Math.sqrt(104-i*i);
      stroke([[i,-r],[i+rnd(),r]],2.21);
    }
    for(let i=-3;i<=3;i++){
      const x=i*12;
      stroke([[x,-20+i*i],[x+i*4,-29+i*i+2*rnd()]]);
    }
    if(threat)for(let i=0;i<3;i++)stroke([[-59,24-i],[8,1-i],[62,-25+i*2]],2.21);
  } else if(pen.seed%3===1) {
    oval(-44,-6,25,19);oval(-53,-8,6,6);
    stroke([[-21,-8],[56,-5],[56,12],[44,12],[44,4],[32,5],[32,13],[25,12],[25,5],[-22,3]],2.09);
    stroke([[-14,-3],[31,-1],[51,-1]]);
  } else {
    stroke([[-63,23],[-65,-28],[56,-23],[62,29],[-57,21]]);
    for(let y=-17;y<20;y+=16)for(let x=-52;x<54;x+=22){
      stroke([[x,y],[x,y+8],[x+10,y+8],[x+10,y],[x,y]],1.25);
      if(y===-1&&x===14)for(let n=0;n<10;n++)stroke([[x+n,y],[x+n,y+8]],1.23);
    }
  }
  g.restore();
}

export function paintMessage(g:CanvasRenderingContext2D,note:Note) {
  const {pen,rows,number,threat}=handwriting(note);
  const rnd=random(pen.seed+317);
  const first=rows[0].y;
  const step=rows.length>1?rows[1].y-first:88;
  g.save();
  stationery(g,rnd,step,first);
  if(threat){
    stain(g,rnd,32+rnd()*57,30,41);
    stain(g,rnd,25,665,57);
    stain(g,rnd,506,424+rnd()*89,23);
    stain(g,rnd,128,632,9);
  }
  trace(g,number,pen.ink);
  for(const row of rows)trace(g,row.paths,pen.ink);
  mark(g,pen,rnd,threat);
  const end=rows.at(-1)!;
  const lastX=Math.max(...end.paths.flat().map(p=>p.x));
  if(threat||pen.seed%2===0) {
    const y=end.y+31;
    const x=Math.min(lastX,276);
    g.strokeStyle=pen.ink;
    g.lineWidth=1.62;
    g.beginPath();g.moveTo(57,y);g.quadraticCurveTo(x*.56,y-7,x,y-3);
    g.lineTo(x*.53,y+1);g.stroke();
  }
  // Old pinpricks and specks of ink over the fibres.
  for(let i=0;i<410;i++){
    g.fillStyle="rgba(56,44,32,"+(.05+rnd()*.34)+")";
    g.fillRect(rnd()*width,rnd()*height,1+rnd()*1.65,1+rnd()*2.2);
  }
  g.restore();
}

/** One material per physical page. Babylon disposes the raw texture with the
 * isolated scene. No font downloads, callbacks or per-frame texture writes. */
export function createSignalPage(scene:Scene,note:Note) {
  const page=paint(scene,"page "+note.id,.72);
  if(typeof document!=="undefined"){
    const canvas=document.createElement("canvas");
    canvas.width=width;canvas.height=height;
    const g=canvas.getContext("2d");
    if(!g)throw new Error("Nelze vykreslit vzkaz na papír");
    paintMessage(g,note);
    const pixels=g.getImageData(0,0,width,height);
    page.diffuseTexture=RawTexture.CreateRGBATexture(new Uint8Array(pixels.data.buffer),
      width,height,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
  }
  return page;
}
