import type { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { PointLight } from "@babylonjs/core/Lights/pointLight";
import type { SignalFrame, SignalPlayer } from "../../shared/signal/contract";
import { SIGNAL_TARGET_Y } from "../../shared/signal/geometry";
import { Parts, add, tau, tint, rectUV, type P, type Palette } from "./materials";

const rust=0xad4825,steel=0x46525b,soot=0x181a1d,brass=0xc07832,ivory=0xc9be98;
const chrome=0x98a4a8;

function lens(b:Parts,light:Parts) {
  // Ribbed cast housing, a real concave reflector and a stopped-down iris.
  b.tube([0,0,-.34],[0,0,.29],.354,steel,.379,24);
  b.tube([0,0,.14],[0,0,.295],.409,rust,.397,32);
  const circle=(a:number,r:number,z:number):P=>[r*Math.cos(a),r*Math.sin(a),z];
  const annulus=(p:Parts,r:number,z:number,R:number,Z:number,c:number,C:number)=>{
    for(let i=0;i<36;i++){
      const a=i*tau/36,A=(i+1)*tau/36;
      p.face([circle(a,r,z),circle(A,r,z),circle(A,R,Z),circle(a,R,Z)],c,undefined,C);
    }
  };
  annulus(b,.401,.284,.365,.36,rust,brass);
  annulus(b,.365,.36,.326,.36,steel,chrome);
  annulus(b,.326,.36,.308,.32,soot,steel);
  annulus(light,.309,.32,.271,.33,0x5d1d05,0xca4304);
  annulus(light,.271,.33,.238,.374,0xff5400,0xffbd3d);
  annulus(light,.238,.374,.194,.393,0xffb120,0xd95607);
  annulus(light,.194,.393,.176,.392,0x723111,0x943c08);
  annulus(light,.176,.392,.143,.399,0xe68815,0xffe083);
  b.tube([0,0,.31],[0,0,.403],.142,0x08070b,.142,26);
  light.tube([.057,.039,.408],[.057,.039,.415],.026,0xffb544,.027,12);
  // Sharp iris vanes surround a dark optical cavity, with fine range marks.
  for(let i=0;i<24;i++) {
    const a=i*tau/24;
    light.face([circle(a,.31,.351),circle(a+.023,.31,.351),circle(a+.026,i%3?.282:.258,.354)],
      0xffc15d,[0,0,1]);
  }
  for(let i=0;i<12;i++){
    const a=i*tau/12;
    b.tube(circle(a,.347,.35),circle(a,.347,.38),.017,soot,.015);
    b.tube(circle(a,.39,.19),circle(a,.379,.32),.025,i%3===0?ivory:rust);
  }
  for(const s of [-1,1]){
    b.box(s*.36,-.09,-.09,.135,.42,.49,rust);
    b.box(s*.448,-.084,-.082,.054,.299,.36,steel);
    b.tube([s*.418,0,0],[s*.499,0,0],.101,brass,.086,10);
    for(let i=0;i<7;i++)b.box(s*.445,-.228+i*.044,.119,.078,.018,.118,soot);
    b.wire([s*.38,.025,-.03],[s*.26,-.321,.14],.45,.029,soot);
    b.wire([s*.39,.068,-.1],[s*.25,.198,-.23],.81,.018,brass);
    // Paired catching hooks with exposed actuator and a drooping cable loom.
    b.tube([s*.372,-.206,-.184],[s*.599,-.468,.116],.061,steel,.033);
    b.tube([s*.599,-.468,.116],[s*.477,-.81,.331],.037,rust,.014);
    b.tube([s*.477,-.81,.331],[s*.398,-.729,.374],.021,chrome,0);
    b.wire([s*.351,-.128,-.268],[s*.571,-.492,.135],.475,.014,soot);
    for(let i=0;i<4;i++){
      const start:P=[s*(.062+i*.055),-.255,.117];
      b.tube(start,add(start,[s*.035,-.165,.133]),.026,steel,.032,5);
      b.tube(add(start,[s*.035,-.165,.133]),add(start,[s*.024,-.371-i*.041,.091]),.032,rust,0,5);
    }
  }
  // Trailing cooling fins and the ballast keep the silhouette asymmetric.
  b.box(.124,-.031,-.378,.51,.547,.194,soot);
  for(let i=0;i<6;i++)b.box(.118,-.205+i*.08,-.492,.49,.038,.115,steel);
  b.tube([-.217,-.367,-.353],[-.217,.334,-.353],.146,rust,.128,14);
  for(const y of [-.3,.215])b.tube([-.217,y,-.353],[-.217,y+.054,-.353],.152,steel,.152,14);
  light.box(.23,.193,-.483,.158,.044,.023,0xff4808);
}

function aerial(b:Parts,light:Parts) {
  // Off-axis torn parabolic receiver. Missing leaves expose the ribs and feed.
  const dish=(a:number,r:number):P=>{
    const u=Math.cos(a)*r,v=Math.sin(a)*r;
    const d=.29*r*r;
    return [-.441+.851*u-.285*v+.25*d,1.396+.295*u+.75*v-.33*d,
      -.222-.234*u+.22*v+.903*d];
  };
  const centre=dish(0,0);
  b.tube([0,.16,0],centre,.103,steel,.07,10);
  b.tube([-.261,.18,-.25],centre,.046,rust);
  b.tube([.19,.17,-.18],centre,.034,chrome);
  for(let i=0;i<20;i++){
    const a=i*tau/20,A=(i+1)*tau/20;
    b.tube(centre,dish(a,1),.015,brass,.011,4);
    if(i!==6&&i!==15)b.tube(dish(a,1),dish(A,1),.023,steel,.023,5);
    if(i===2||i===6||i===14||i===15)continue;
    const end=i===5?.58:i===13?.78:1;
    const color=i%4===0?0xc0ad83:i%3===0?0x5c5244:i%2?0x763e27:0x9a5630;
    for(const [r,R] of [[.11,.48],[.48,end]]){
      const offset=.012;
      b.face([dish(a+offset,r),dish(a+offset,R),dish(A-offset,R),dish(A-offset,r)],
        tint(color,.52),undefined,tint(color,.82));
    }
    if(end===1&&i%3===0)b.tube(dish(a,.99),dish(a,1.19+i*.008),.022,steel,.006,5);
  }
  for(let i=0;i<12;i++){
    const a=(i+.28)*tau/12;
    b.tube(dish(a,.44),dish(a,.736),.012,steel,.009,4,false);
  }
  const feed:P=[-.25,1.146,.53];
  for(let i=0;i<3;i++)b.tube(dish((i+.25)*tau/3,.88),feed,.016,steel);
  b.tube(centre,feed,.037,steel,.047);
  light.tube(feed,add(feed,[.01,-.015,.082]),.055,0xff8a15,.049,8);
  const spine:P=[.69,1.611,-.36];
  b.tube([.157,.112,-.21],spine,.044,rust,.018);
  for(let i=0;i<7;i++){
    const h=.724+i*.139,x=.375+i*.049;
    b.tube([x-.132,h+.043,-.302],[x+.436-.038*i,h-.07,-.329],.013,chrome,.009,5);
  }
  b.wire(spine,[.334,-.021,-.08],.95,.016,soot);
  b.wire([-.394,.042,-.13],dish(3.19,.986),.59,.019,soot);
  b.wire([-.41,.12,0],dish(3.23,.997),.701,.011,brass);
  b.wire(dish(2.965,.996),[-.473,-.463,.074],.724,.012,steel);
  b.wire(dish(.565,1),[.573,-.713,-.264],.899,.013,soot);
}

function tripod(scene:Scene,parent:TransformNode,materials:Palette,index:number) {
  const turn=new TransformNode("signal:hip"+index,scene);
  turn.parent=parent;
  turn.rotation.y=index*tau/3+Math.PI;
  turn.position.set(0,1.394,0);
  const upper=new Parts();
  upper.tube([0,0,.111],[0,.32,.56],.09,rust,.073,9);
  upper.tube([.04,-.071,.135],[.04,.214,.486],.043,steel,.042);
  upper.tube([-.121,.316,.56],[.121,.316,.56],.098,steel,.095,9);
  upper.tube([-.143,.316,.56],[.145,.316,.56],.059,brass,.059,10);
  upper.wire([-.074,.1,.132],[-.056,.291,.567],.263,.02,soot);
  upper.mesh(scene,"leg hinge",materials.iron,turn);

  const knee=new TransformNode("signal:knee"+index,scene);
  knee.parent=turn;knee.position.set(0,.316,.56);
  const b=new Parts();
  b.tube([0,0,0],[0,-.82,.121],.089,rust,.06,8);
  b.tube([0,-.734,.11],[0,-1.558,-.018],.062,steel,.032,8);
  b.tube([-.083,-.18,-.041],[-.083,-.775,.04],.046,steel);
  b.tube([-.083,-.74,.04],[-.039,-1.323,-.032],.022,chrome);
  b.tube([-.093,-.758,.107],[.093,-.758,.107],.102,steel,.102,10);
  b.tube([-.109,-.758,.107],[.109,-.758,.107],.055,brass,.055,9);
  b.wire([.04,-.02,0],[.056,-1.198,.099],.33,.019,soot);
  for(let i=0;i<3;i++){
    const h=.248+i*.1;
    b.tube([0,-h,.146*h],[0,-h-.044,.146*h+.007],.094,i===1?soot:ivory,.093,8);
  }
  b.tube([0,-1.505,-.014],[0,-1.643,-.016],.061,steel,.103,8);
  b.tube([-.127,-1.603,-.016],[.127,-1.603,-.016],.057,rust,.058,8);
  for(const s of [-1,1]) {
    b.tube([s*.042,-1.563,.004],[s*.129,-1.707,.178],.057,steel,.013,6);
    b.tube([s*.042,-1.563,-.05],[s*.11,-1.707,-.179],.052,steel,.014,6);
  }
  b.mesh(scene,"claw",materials.iron,knee);
  return {knee,turn};
}

function contact(scene:Scene,p:Palette,parent:TransformNode,collector=false) {
  const b=new Parts();
  const stamp=(x:number,z:number,r:number)=>{
    b.face([[x-r,.015,z-r],[x+r,.015,z-r],[x+r,.015,z+r],[x-r,.015,z+r]],
      0xffffff,[0,1,0],0xffffff,rectUV);
  };
  stamp(0,0,collector?1.28:.67);
  if(collector)for(let i=0;i<3;i++){
    const a=i*tau/3+Math.PI;
    stamp(Math.sin(a)*.56,Math.cos(a)*.56,.354);
  }
  b.mesh(scene,"foot contact",p.contact,parent);
}

/** Locomotion is driven by observed metres, not wall time. Hold the chassis,
 * legs, dish and eye absolutely still on the server's frozen sample. */
export class Collector {
  readonly root:TransformNode;
  private readonly head:TransformNode;
  private readonly knees:ReturnType<typeof tripod>[];
  private travelled=0;
  private first=true;
  constructor(scene:Scene,p:Palette,private readonly light:PointLight) {
    this.root=new TransformNode("signal:collector",scene);
    this.head=new TransformNode("signal:receiver",scene);
    this.head.parent=this.root;
    this.head.position.y=SIGNAL_TARGET_Y;
    const iron=new Parts(),fire=new Parts();
    lens(iron,fire);aerial(iron,fire);
    iron.mesh(scene,"receiver shell",p.iron,this.head);
    fire.mesh(scene,"fresnel",p.lamp,this.head);
    const bloom=new Parts();
    bloom.face([[-.975,-.975,.438],[.975,-.975,.438],[.975,.975,.438],[-.975,.975,.438]],
      0x4d2207,[0,0,1],0x4d2207,rectUV);
    bloom.mesh(scene,"lens haze",p.halo,this.head);
    this.knees=[0,1,2].map(n=>tripod(scene,this.root,p,n));
    contact(scene,p,this.root,true);
  }

  update(state:SignalFrame["collector"]) {
    const {x,z,yaw,frozen}=state;
    const pos=this.root.position;
    const d=this.first?0:Math.hypot(x-pos.x,z-pos.z);
    const reset=d>3||this.first;
    if(!reset&&frozen&&d===0)return;
    this.first=false;
    pos.set(x,0,z);
    this.root.rotation.y=yaw;
    if(reset)this.travelled=0;
    else if(!frozen)this.travelled+=d;
    const phase=this.travelled*5.7;
    this.head.rotation.z=Math.sin(phase)*.046;
    this.head.position.y=SIGNAL_TARGET_Y+Math.sin(phase*3)*.022;
    for(let i=0;i<3;i++) {
      const {knee,turn}=this.knees[i];
      const step=phase+i*tau/3;
      const lift=this.travelled?Math.max(0,Math.sin(step)-.27):0;
      turn.rotation.x=-.267*lift;
      knee.rotation.x=.343*lift;
      knee.rotation.z=.125*Math.cos(step)*lift;
    }
    this.light.position.set(x+Math.sin(yaw)*.68,this.head.position.y,z+Math.cos(yaw)*.68);
  }
}

export function companion(scene:Scene,p:Palette,slot:number) {
  const root=new TransformNode("signal:student"+slot,scene);
  contact(scene,p,root);
  const jacket=[0xba4b2e,0x467c79,0xc4a244][slot];
  const b=new Parts(),strips=new Parts(),torch=new Parts();
  b.tube([0,.74,0],[0,1.354,0],.177,jacket,.233,9);
  b.tube([0,1.289,0],[0,1.634,-.028],.186,tint(jacket,.81),.14,10);
  b.tube([0,1.623,-.028],[0,1.717,-.03],.148,tint(jacket,.87),.049,10);
  b.tube([0,1.523,.026],[0,1.51,.158],.134,soot,.106,10);
  b.box(0,1.194,-.204,.351,.472,.175,0x333632);
  b.box(0,1.129,-.309,.27,.198,.064,soot);
  strips.box(0,1.244,-.31,.298,.03,.021,0xb7c891);
  for(const s of [-1,1]){
    b.tube([s*.198,1.337,0],[s*.256,1.109,.117],.088,jacket,.079,8);
    b.tube([s*.256,1.109,.117],[s*.202,1.272,.348],.076,jacket,.06,8);
    b.tube([s*.202,1.272,.348],[s*.196,1.293,.411],.069,soot,.055,8);
    strips.tube([s*.234,1.205,.068],[s*.24,1.18,.081],.089,0xb7c891,.089,8,false);
  }
  b.tube([-.2,1.318,.291],[-.2,1.318,.486],.048,steel,.064);
  torch.tube([-.2,1.318,.485],[-.2,1.318,.493],.053,0xffe6af,.05,12);
  b.mesh(scene,"student coat",p.iron,root);
  strips.mesh(scene,"student tape",p.lamp,root);
  const lens=torch.mesh(scene,"student lamp",p.lamp,root);
  const legs=[-1,1].map(s=>{
    const node=new TransformNode("signal:stride",scene);
    node.parent=root;node.position.set(s*.109,.798,0);
    const pants=new Parts();
    pants.tube([0,0,0],[0,-.689,0],.108,0x35444f,.073,8);
    pants.box(0,-.74,.046,.169,.116,.27,soot);
    pants.mesh(scene,"boots",p.iron,node);
    return node;
  });
  let step=0;
  root.setEnabled(false);
  return (player?:SignalPlayer)=>{
    if(!player?.alive){if(root.isEnabled())root.setEnabled(false);return;}
    const pos=root.position;
    const moved=root.isEnabled()?Math.hypot(pos.x-player.x,pos.z-player.z):0;
    if(!root.isEnabled())root.setEnabled(true);
    step+=Math.min(.4,moved)*4.8;
    legs[0].rotation.x=Math.sin(step)*.42;
    legs[1].rotation.x=-legs[0].rotation.x;
    lens.isVisible=player.light;
    root.rotation.y=player.yaw;
    pos.set(player.x,0,player.z);
  };
}
