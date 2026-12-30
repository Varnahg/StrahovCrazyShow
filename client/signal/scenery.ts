import type { Scene } from "@babylonjs/core/scene";
import { signalToWorld, type SignalMap, type SignalNote, type SignalObstacle } from "../../shared/signal/maps";
import { Parts, add, random, rectUV, tau, tint, unit, up, type P, type Palette } from "./materials";

import { signalFits, signalGround, signalPlacement } from "../../shared/signal/geometry";
import { createSignalPage } from "./handwriting";
import { buildSignalCampus } from "./campus";

const ink=0x171b21,iron=0x556061,alloy=0x9ca4a0,glass=0x29414a;
const steelBlue=0x424d53,chrome=0x878e8e;
const rust=0x9e4c28, concrete=0x8c8980, ivory=0xdedbc3, amber=0xff9525,red=0xe93819;
type Random=()=>number;

function tyre(b:Parts,x:number,z:number,r:number,s:number) {
  const hub=(d:number):P=>[s*(x+d),r,z];
  b.tube(hub(-.228),hub(-.022),r,0x1e2224,r*.99,14);
  b.tube(hub(-.034),hub(-.004),r*.62,iron,r*.56,12);
  b.tube(hub(-.006),hub(0),r*.443,0x303636,r*.446,10);
  b.tube(hub(-.005),hub(.005),r*.191,rust,r*.164);
  for(let i=0;i<6;i++) {
    const a=tau*i/6;
    b.tube(add(hub(0),[0,Math.cos(a),Math.sin(a)],r*.201),
      add(hub(0),[0,Math.cos(a),Math.sin(a)],r*.453),r*.049,alloy,r*.07,4,false);
  }
}

function wreck(b:Parts,o:SignalObstacle,rnd:Random){
  const half=o.w/2,l=o.d/2,c=o.color,h=o.h;
  // Irregular roof and buckled bonnet. Shared stations close the glass at the pillars.
  const frontDamage=.08+rnd()*.12;
  const rows=[[-l,.69,.74,0],[-l+.26,.824,.902,0],[-1.47,.828,.908,0],[-.868,h,.712,1],
    [-.064,h-.05,.73,1],[.42,h-.141,.743,1],[1.138,.777,.898,0],[1.805,.749,.91,0],
    [l-.146,.76-frontDamage,.87,0],[l,.623,.795,0]];
  const pt=(i:number,s:number):P=>[rows[i][2]*s,rows[i][1],rows[i][0]];
  const waist=(i:number,s:number):P=>[s*Math.min(.921,rows[i][2]+.26),Math.min(.803,rows[i][1]-.02),rows[i][0]];
  for(let i=0;i<rows.length-1;i++){
    const isGlass=i===2||i===5;
    const roofNormal=unit([0,rows[i+1][0]-rows[i][0],rows[i][1]-rows[i+1][1]]);
    b.face([pt(i,-1),pt(i,1),pt(i+1,1),pt(i+1,-1)],isGlass?ink:c,roofNormal,
      isGlass?glass:tint(c,i>5?.67:1.04));
    for(const s of [-1,1]){
      const normal:P=[s,0,0];
      const sideWindow=i>=2&&i<=5;
      b.face([waist(i,s),waist(i+1,s),pt(i+1,s),pt(i,s)],sideWindow?ink:c,normal,sideWindow?glass:c);
      if(sideWindow&&i!==3)b.tube(waist(i,s),pt(i,s),.035,tint(c,.73),.037,4,false);
      if(sideWindow){
        b.tube(pt(i,s),pt(i+1,s),.026,tint(c,.81),.027,5,false);
        b.tube(waist(i,s),waist(i+1,s),.018,iron,.018,4,false);
      }
      const base=(j:number):P=>[s*(Math.abs(waist(j,s)[0])-.018),.242,rows[j][0]];
      b.face([base(i),base(i+1),waist(i+1,s),waist(i,s)],tint(c,.372),normal,c);
    }
  }
  for(const s of [-1,1]) {
    const z=l*s;
    b.box(0,.428,z-s*.042,1.695,.437,.069,tint(c,.71));
    b.box(0,.273,z-s*.033,1.8,.136,.065,steelBlue);
    b.box(s*.566,.564,l-.02,.41,.13,.035,s>0?0x978e66:ink);
    b.box(s*.573,.593,-l+.02,.457,.164,.032,0x661e16);
    b.box(s*.58,.517,-l+.02,.39,.033,.036,amber);
    for(const axle of [-1.52,1.49]) {
      tyre(b,half-.006,axle,.334,s);
      for(let i=0;i<8;i++){
        const edge=(a:number):P=>[s*(half-.046),.331+.371*Math.sin(a),axle+.371*Math.cos(a)];
        b.tube(edge(i*Math.PI/8),edge((i+1)*Math.PI/8),.032,tint(c,.56),.031,4,false);
      }
    }
    for(const z of [-1.025,.018,.92]){
      b.tube([s*.909,.264,z],[s*.925,.77,z-.047],.009,ink,.011,4,false);
    }
    b.box(s*.923,.71,-.809,.015,.031,.173,chrome);
    b.box(s*.923,.71,.13,.015,.031,.173,chrome);
    b.box(s*.925,.288,0,.045,.099,2.18,ink);
    for(let i=0;i<6;i++) {
      const z=-.87+1.79*rnd();
      b.tube([s*.927,.638,z],[s*.929,.52-rnd()*.19,z+.026],.016,rust,0,3,false);
    }
    b.tube(pt(5,s),pt(6,s),.035,tint(c,.62),.041,5,false);
    b.tube(pt(2,s),pt(3,s),.041,tint(c,.67),.038,5,false);
  }
  // Star fracture, broken glass and a buckled seam on the rear hatch.
  const glassPoint=(x:number,t:number):P=>[x,rows[2][1]+(h-rows[2][1])*t+.004,
    rows[2][0]+(rows[3][0]-rows[2][0])*t-.007];
  for(let i=0;i<8;i++){
    const a=i*tau/8;
    b.tube(glassPoint(.311,.468),glassPoint(.311+.245*Math.cos(a),.468+.4*Math.sin(a)),
      .008,0x82959a,0,3,false);
  }
  b.tube([-.76,.77,-l+.159],[.753,.704,-l+.06],.025,tint(c,.83),.043,5,false);
  for(let i=-3;i<=3;i++)b.box(i*.073,.501,l-.022,.049,.156,.041,ink);
  b.box(0,.467,-l+.025,.418,.109,.047,ivory);
}

function truck(b:Parts,lit:Parts,o:SignalObstacle) {
  const a=o.w/2,l=o.d/2,h=o.h,c=o.color;
  b.box(0,.625,0,2.12,.326,o.d-.19,ink);
  // Long corrugated box with rear roller shutter, tracks and locking bars.
  const end=l-2.46,centre=(end-l)/2,len=l+end;
  b.box(0,2.132,centre,o.w-.112,2.417,len-.1,tint(c,.71));
  for(const s of [-1,1]){
    for(let i=0;i<21;i++)b.box(s*(a-.047),2.1,-l+.16+i*(len-.32)/20,.077,2.33,.034,tint(c,.95));
    for(const y of [.891,h-.064])b.box(s*(a-.069),y,centre,.138,.128,len,alloy);
    for(const z of [-l+.058,end-.058])b.box(s*(a-.067),2.12,z,.13,2.486,.115,iron);
    b.box(s*.583,2.077,-l+.04,1.127,2.35,.052,tint(c,.964));
    b.box(s*.204,2.073,-l+.023,.037,2.31,.036,iron);
    b.box(s*.406,1.171,-l+.013,.437,.048,.025,iron);
    b.box(s*.649,2.805,-l+.017,.773,.085,.023,0xb64c25);
    b.box(s*.898,2.073,-l+.02,.042,2.336,.04,steelBlue);
    for(let j=0;j<4;j++)b.box(s*1.094,1.113+.624*j,-l+.016,.216,.083,.031,iron);
    lit.box(s*1.068,.684,-l+.028,.272,.084,.052,0x963119);
    b.box(s*.958,.596,-l+.034,.493,.198,.064,ink);
    for(const z of [-3.23,-2.059,3.291])tyre(b,a-.023,z,.512,s);
  }
  b.box(0,.287,-l+.124,o.w-.2,.16,.223,iron);
  b.box(0,1.057,l-1.144,2.23,1.108,2.235,c);
  b.box(0,1.692,l-1.21,2.31,.284,2.207,tint(c,.674));
  b.box(0,2.243,l-1.408,2.236,.923,1.751,0x1d282c);
  b.face([[-1.11,1.805,l-.127],[1.11,1.805,l-.127],[1.11,2.733,l-.459],[-1.11,2.733,l-.459]],ink,[0,.43,.915],glass);
  b.box(0,2.805,l-1.369,2.3,.238,1.918,tint(c,1.13));
  b.box(0,2.7,l-.383,2.339,.077,.152,steelBlue);
  b.box(0,2.959,l-1.483,2.041,.079,1.601,tint(c,.83));
  b.box(0,1.848,l-.131,2.23,.061,.099,ink);
  b.box(0,2.152,l-2.271,2.321,1.189,.183,c);
  b.box(0,.661,l-.13,2.34,.392,.215,iron);
  b.box(0,.7,l-.023,1.542,.137,.038,ink);
  b.box(0,.669,l-.019,.485,.128,.037,ivory);
  b.box(0,1.299,l-.048,1.43,.681,.094,steelBlue);
  for(let i=0;i<6;i++)b.box(0,.963+i*.102,l-.039,1.416,.064,.066,ink);
  for(const s of [-1,1]) {
    b.face([[s*1.112,1.802,l-.124],[s*1.112,1.802,l-1.844],
      [s*1.112,2.711,l-1.844],[s*1.112,2.711,l-.458]],ink,[s,0,0],glass);
    b.tube([s*1.108,1.792,l-.127],[s*1.108,2.704,l-.446],.061,c,.049);
    b.box(s*1.116,2.255,l-1.859,.085,.888,.123,c);
    b.box(s*1.113,1.232,l-1.371,.077,.971,1.313,c);
    b.box(s*1.117,1.426,l-1.38,.096,.09,1.37,0xaba39a);
    b.box(s*1.141,.51,l-1.976,.247,.101,.529,steelBlue);
    b.box(s*.946,.638,l-.048,.397,.073,.081,ink);
    b.box(s*.924,.966,l-.04,.377,.179,.063,ivory);
    b.box(s*.934,1.115,l-.032,.326,.065,.044,amber);
    b.box(s*.919,2.74,l-.323,.178,.057,.057,0xc7822d);
    b.box(s*1.184,2.157,l-.644,.146,.414,.178,ink);
    b.box(s*1.138,1.48,l-1.83,.083,.076,.26,alloy);
    lit.box(s*1.095,3.221,-l+.043,.108,.07,.07,0xdf7628);
    b.tube([s*.089,1.879,l-.141],[s*.957,1.986,l-.176],.022,ink);
  }
}

function freight(b:Parts,o:SignalObstacle) {
  const a=o.w/2,f=o.d/2,h=o.h,c=o.color,rail=tint(c,.568);
  b.box(0,h/2,0,o.w-.14,h-.113,o.d-.138,c);
  for(const s of [-1,1]){
    for(const y of [.08,h-.08]) {
      b.box(s*(a-.05),y,0,.098,.153,o.d,rail);
      b.box(0,y,s*(f-.05),o.w,.149,.095,rail);
    }
    for(let z=-f+.28;z<f-.18;z+=.29){
      const X=s*(a-.006),x=s*(a-.081);
      const section=(z:number,x:number):P[]=>[[x,.152,z],[x,h-.152,z]];
      const ribs=[section(z-.12,x),section(z-.074,X),section(z+.07,X),section(z+.12,x)];
      for(let i=0;i<3;i++){
        const shade=i===0?.621:i===2?.782:1;
        b.face([ribs[i][0],ribs[i+1][0],ribs[i+1][1],ribs[i][1]],tint(c,shade*.72),
          unit([s,.05,i===0?-.51:i===2?.51:0]),tint(c,shade));
      }
    }
    for(const e of [-1,1]){
      b.box(s*(a-.078),h/2,e*(f-.081),.155,h,.162,rail);
      b.box(s*.548,h/2,e*(f-.064),1.079,h-.37,.078,tint(c,.884));
      for(const x of [.209,.91])b.box(s*x,h/2,e*(f-.021),.041,h-.219,.041,iron);
      for(const y of [.39,.889,h-.671,h-.399])b.box(s*1.061,y,e*(f-.018),.231,.112,.036,alloy);
      for(const y of [.15,h-.15])b.box(s*(a-.126),y,e*(f-.014),.129,.071,.028,ivory);
      // Stencilled corner chevrons and a small loading stencil, all on the
      // exterior side of the ribs but inside the note's two-centimetre offset.
      const z=e*(f-.31);
      for(let i=0;i<4;i++) {
        const u=z-e*i*.275;
        b.face([[s*a,.189,u],[s*a,.189,u-e*.136],[s*a,.389,u-e*.244],[s*a,.389,u-e*.099]],
          i%2?ink:0xd08b2c,[s,0,0]);
      }
      const stripe=(u:number,v:number,w:number,t:number,c:number)=>{
        b.face([[s*a,v,u],[s*a,v,u+w],[s*a,v+t,u+w],[s*a,v+t,u]],c,[s,0,0]);
      };
      stripe(z-.098,h-.574,.19,.37,ivory);
      for(let j=0;j<5;j++)stripe(z-e*.294-.145,h-.26-j*.061,.238+j%2*.119,.032,tint(ivory,.78));
    }
  }
}

function stack(b:Parts,o:SignalObstacle){
  const a=o.w/2,d=o.d/2,h=o.h;
  b.box(0,h/2,0,o.w-.21,h-.13,o.d-.21,0x413526);
  for(const s of [-1,1]) {
    const n:P=[s,0,0],out:P=[0,0,s];
    if(o.kind==="crate"){
      for(let i=0;i<8;i++){
        const pos=-.87+i*.249,c=tint(o.color,.81+.18*Math.sin(i*42));
        b.box(pos,1,s*(d-.09),.244,1.9,.063,c);
        b.box(s*(a-.09),1,pos,.063,1.9,.244,c);
      }
      for(const j of [-1,1]) {
        b.box(s*.922,1,j*.922,.153,2,.153,o.color);
        b.box(s*.947,1+j*.871,0,.104,.148,2,o.color);
        b.box(0,1+j*.871,s*.947,1.94,.148,.104,o.color);
      }
      b.face([[-.84,.186,s*d],[-.673,.186,s*d],[.856,1.811,s*d],[.695,1.811,s*d]],0x947145,out);
      b.face([[s*a,.186,-.84],[s*a,.186,-.673],[s*a,1.811,.856],[s*a,1.811,.695]],0x947145,n);
    }else{
      const flank=(y:number,x:number):P[]=>[[s*x,y,-d],[s*x,y,d]];
      const ribs=[flank(.015,a),flank(.26,a),flank(.441,.137),flank(h,.129)];
      for(let i=0;i<3;i++)b.face([ribs[i][0],ribs[i][1],ribs[i+1][1],ribs[i+1][0]],iron,n,concrete);
      for(let z=-d+.166;z<d-.32;z+=.476)
        b.face([[s*.136,.566,z],[s*.136,.566,z+.192],[s*.134,.85,z+.319],[s*.134,.85,z+.131]],0xd29b39,n);
    }
  }
}

function weeds(b:Parts,x:number,z:number,rnd:Random,scale:number){
  for(let i=0;i<9;i++){
    const angle=rnd()*tau;
    const u=x+Math.sin(angle)*.127,v=z+Math.cos(angle)*.127;
    const w=scale*(.01+.016*rnd()),h=scale*(.094+.241*rnd());
    const dx=Math.cos(angle)*w,dz=Math.sin(angle)*w;
    const tip:P=[u-.6*h*Math.sin(angle),h,v+.6*h*Math.cos(angle)];
    const color=i%3?0x776a42:0x948759;
    b.face([[u-dx,.013,v-dz],[u+dx,.013,v+dz],tip],0x292c1e,up,color);
    if(i===2)b.tube(tip,add(tip,[dx,.084,dz]),w*.55,tint(color,1.31),0,3,false);
  }
}

function paper(scene:Scene,map:SignalMap,note:SignalNote) {
  const centre=signalToWorld(map,note);
  const b=new Parts().at(centre.x,centre.z,note.yaw,signalGround(map,note)),y=note.y;
  const white=0xffffff, size=.297, half=.418;
  const sheet=createSignalPage(scene,note);
  b.face([[-size,y-half,0],[size,y-half,0],[size,y+half,0],[-size,y+half,0]],white,[0,0,1],white,
    [[0,1],[1,1],[1,0],[0,0]]);
  for(const s of [-1,1]){
    b.face([[s*.153,y+.391,.002],[s*.303,y+.338,.002],[s*.331,y+.427,.002],[s*.188,y+.477,.002]],
      0xb69267,[0,0,1],0xdccba6,[[0,1],[0,1],[0,1],[0,1]]);
  }
  const mesh=b.mesh(scene,"note-"+note.id,sheet);
  mesh.receiveShadows=false;mesh.applyFog=false;
  return mesh;
}

/** Tape follows each surveyed slope. Keep sight lines across the neighbouring courtyards. */
function perimeter(scene:Scene,map:SignalMap,p:Palette) {
  const tape=new Parts(), stakes=new Parts();
  const limit=map.halfSize;
  for(let side=0;side<4;side++) {
    const yaw=side*Math.PI/2, c=Math.cos(yaw), s=Math.sin(yaw);
    const point=(u:number,d=limit)=>({x:u*c+d*s,z:d*c-u*s});
    for(let i=0;i<32;i++) {
      const centre=-limit+(i+.5)*limit/16, half=limit/32;
      if(!signalFits(map,point(centre,limit-.45),.06))continue;
      const a=signalGround(map,point(centre-half)), b=signalGround(map,point(centre+half));
      const q=signalToWorld(map,point(centre));
      const slope=(b-a)/(2*half);
      stakes.at(q.x,q.z,yaw,(a+b)*.5,slope);
      tape.at(q.x,q.z,yaw,(a+b)*.5,slope);
      stakes.box(-half,.57,0,.045,1.36,.045,0x423e38);
      stakes.box(-half,1.206,0,.054,.074,.054,0xf5c776);
      for(let j=0;j<12;j++) {
        const x=-half+2*half*j/12, end=x+2*half/12;
        const height=(u:number)=>1.08-.14*(1-(u/half)**2);
        tape.face([[x,height(x),0],[end,height(end),0],[end+.05,height(end)+.09,0],[x+.05,height(x)+.09,0]],
          j%2?0xa82d1f:0xd9ccb5,[0,0,-1]);
      }
    }
  }
  stakes.mesh(scene,"closure posts",p.iron);
  tape.mesh(scene,"closure tape",p.iron);
}


/** Real fixed campus, with only the night activity's temporary objects on top. */
export function scenery(scene:Scene,map:SignalMap,p:Palette) {
  buildSignalCampus(scene,map);
  perimeter(scene,map,p);
  const rnd=random(742+map.id);
  const lit=new Parts(),litter=new Parts(),groups=new Map<string,Parts>();
  const fog=new Parts();
  for(const o of map.obstacles) {
    const key=Math.floor(o.x/23)+","+Math.floor(o.z/23);
    let b=groups.get(key);
    if(!b)groups.set(key,b=new Parts());
    const pose=signalPlacement(map,o);
    b.at(...pose);
    lit.at(...pose);
    switch(o.kind){
      case "wreck":wreck(b,o,rnd);break;
      case "truck":truck(b,lit,o);break;
      case "container":freight(b,o);break;
      case "crate":case "barrier":stack(b,o);break;
    }
    litter.at(...pose);
    for(let i=0;i<8;i++){
      const sign=rnd()<.5?1:-1;
      const x=sign*(o.w/2+.24*rnd()),z=(rnd()-.5)*(o.d+.54);
      weeds(litter,x,z,rnd,.58+rnd()*.52);
    }
  }
  for(const [key,b] of groups)b.mesh(scene,"yard:"+key,p.iron);
  if(lit.count)lit.mesh(scene,"work lights",p.lamp);
  for(let i=0;i<34;i++){
    const q={x:(rnd()*2-1)*map.halfSize,z:(rnd()*2-1)*map.halfSize};
    if(!signalFits(map,q,.1))continue;
    const w=4+rnd()*7,h=1.1+rnd()*1.35;
    fog.at(q.x+map.origin.x,q.z+map.origin.z,tau*rnd(),signalGround(map,q));
    fog.face([[-w,-h*.5,0],[w,-h*.5,0],[w,h,0],[-w,h,0]],0x586579,[0,0,1],0x384f62,rectUV);
  }
  if(fog.count)fog.mesh(scene,"low vapour",p.mist);
  const litterMesh=litter.mesh(scene,"scattered debris",p.iron);
  litterMesh.receiveShadows=false;
  return map.notes.map(note=>paper(scene,map,note));
}
