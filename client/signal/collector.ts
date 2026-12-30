import type { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { PointLight } from "@babylonjs/core/Lights/pointLight";
import type { SignalFrame, SignalPlayer } from "../../shared/signal/contract";
import { SIGNAL_TARGET_Y } from "../../shared/signal/geometry";
import { Parts, add, tau, tint, rectUV, type P, type Palette } from "./materials";

const soot=0x181a1d,steel=0x46525b,cloth=0x384546,edge=0x786e57,wine=0x592734;
const brass=0xd6a356,skin=0x928571,enamel=0xd7c9a6,voidColor=0x09080d;
type Grounded<T> = T & {y?:number};
type Section = [y:number,widthRadius:number,depthRadius:number,z:number,x?:number];

/** Rings run from hem to crown. The pleats continue through the seams and
 * the torn lower edge, so the outline survives side views and shadows. */
function shell(b:Parts,sections:Section[],color:number,steps:number,ragged=false) {
  let prev:P[]=[];
  for(let j=0;j<sections.length;j++){
    const [y,w,d,z,x=0]=sections[j];
    const ring:P[]=[];
    for(let i=0;i<steps;i++){
      const a=i*tau/steps;
      const fold=ragged?1+(.075*Math.sin(7*a+j*.24)+.045*Math.sin(11*a))/(1+j*.31):1;
      const tear=ragged&&!j? .066*Math.sin(a*4)+.036*Math.sin(a*13)+(i%7===1? .147:0):0;
      ring.push([x+w*fold*Math.sin(a),y+tear,z+d*fold*Math.cos(a)]);
    }
    for(let i=0;i<steps;i++){
      const k=(i+1)%steps;
      if(j){
        const dye=ragged&&((i===4&&j===2)||(i===steps-4&&j===1)||(i===17&&j===3))?wine:color;
        const shade=ragged? .88+.12*Math.cos(i*1.67):1;
        b.face([prev[i],prev[k],ring[k],ring[i]],tint(dye,shade*(j===1? .58:.89)),undefined,tint(dye,shade));
      }
      if(!j||j===sections.length-1)
        b.face([ring[i],ring[k],[x,y,z]],soot,[0,j?1:-1,0],j?color:soot);
    }
    prev=ring;
  }
}

function coat(b:Parts) {
  // Heavy waxed folds trail from the raised, off-centre back to a broken hem.
  shell(b,[
    [.30,.254,.211,-.034],[.64,.224,.19,-.026],[.98,.202,.152,-.019],
    [1.19,.174,.144,-.027],[1.435,.227,.169,-.05],[1.662,.279,.204,-.064],
    [1.795,.222,.181,-.091,-.042],[1.907,.126,.112,-.083,-.048],
    [1.929,.055,.064,-.048,-.043],
  ],cloth,36,true);
  // Overlapping placket with worn brass fasteners.
  const seam:P[]=[[.06,.267,.189],[.018,.63,.183],[-.016,.972,.154],
    [-.038,1.187,.129],[-.046,1.435,.139]];
  for(let i=1;i<seam.length;i++){
    const a=seam[i-1],z=seam[i];
    b.face([a,add(a,[.082,.021,-.006]),add(z,[.085,0,-.004]),z],0x293535,undefined,cloth);
    b.tube(a,z,.006,edge,.005,4,false);
  }
  for(let i=0;i<5;i++){
    const y=.795+i*.136,z=.146+Math.abs(1.19-y)*.092;
    b.tube([.034,y,z-.022],[.034,y,z],.017,brass,.014,8);
  }
  for(const s of [-1,1]){
    const lapel:P=[s*.117,1.264,.132];
    const notch:P=[s*.251,1.617,.079];
    const collar:P=[s*.218,1.798,.105];
    const inside:P=[s*.108,1.458,.165];
    b.face([lapel,notch,collar,inside],0x515856,[s*.6,0,.8],0x827965);
    b.tube(lapel,notch,.007,edge,.012,5,false);
    b.tube(notch,collar,.012,edge,.006,5,false);
    b.tube(collar,inside,.008,soot,.014,5,false);
    // Stitches bridging a tear in the patch pocket.
    b.face([[s*.081,.731,.166],[s*.18,.77,.089],[s*.178,.962,.084],[s*.091,.923,.148]],
      0x262b2c,[s*.6,0,.8],s<0?wine:cloth);
    for(let i=0;i<5;i++){
      const a:P=[s*(.09+i*.018),.924+i*.007,.153-i*.012];
      b.tube(a,add(a,[s*.007,-.021,.001]),.0028,edge,.002,4,false);
    }
  }
  // Crooked leather keeper strap and a tarnished buckle across the waist.
  const point=(a:number,h:number):P=>[.201*Math.sin(a),1.103+h-.053*Math.sin(a),.161*Math.cos(a)-.02];
  for(let i=0;i<24;i++){
    const a=i*tau/24,A=(i+1)*tau/24;
    b.face([point(a,0),point(A,0),point(A,.063),point(a,.063)],0x281e17,undefined,0x684935);
  }
  b.box(.017,1.13,.15,.108,.073,.018,brass);
  b.box(.017,1.13,.159,.087,.048,.009,0x4a3728);
  b.box(.039,1.13,.165,.058,.009,.008,brass);
}

/** The black cutout between the two shards has the outline of a keyhole.
 * Each eye sits inside an actual recessed rim in the enamel. Local y=0 is
 * the sight plane, even while the head counter-turns with the gait. */
function mask(b:Parts,eyes:Parts,haze:Parts) {
  shell(b,[
    [-.254,.064,.071,.084],[-.16,.145,.116,.06],[.01,.188,.139,.032],
    [.156,.169,.145,.009],[.241,.106,.094,-.028,-.02],[.265,.046,.039,-.042,-.023],
  ],0x202728,20);
  // Backing in the sockets and behind the broken chin.
  shell(b,[[-.227,.061,.055,.119],[-.086,.126,.072,.134],
    [.026,.148,.073,.132],[.149,.093,.05,.116]],voidColor,16);
  const offset=.077;
  for(const s of [-1,1]){
    const x=s*offset;
    const rim:P[]=[
      [0,-.018,.274],[0,-.046,.28],[.033,-.074,.268],[.018,-.111,.25],
      [.046,-.216,.198],[.076,s>0?-.193:-.149,.181],[.127,-.112,.161],
      [.156,-.036,.143],[.166,.021,.132],[.137,.11,.158],
      [.084,s>0? .168:.142,.189],[.042,s>0? .15:.188,.203],[0,.174,.214],[0,.054,.25],
    ];
    const socket:P[]=[
      [.027,-.004,.243],[.033,-.019,.244],[.047,-.034,.239],[.062,-.042,.231],
      [.084,-.044,.224],[.102,-.039,.213],[.117,-.026,.206],
      [.129,-.006,.195],[.133,.029,.185],[.116,.046,.207],
      [.095,.054,.226],[.069,.046,.24],[.048,.033,.247],[.033,.021,.25],
    ];
    const mirror=([x,y,z]:P):P=>[s*x,y,z];
    const inset=([u,y,z]:P):P=>[x+s*(u-offset)*.90,y*.81,z-.024];
    for(let i=0;i<rim.length;i++){
      const k=(i+1)%rim.length;
      const plate=[mirror(socket[i]),mirror(rim[i]),mirror(rim[k]),mirror(socket[k])];
      const shadow=[mirror(socket[i]),mirror(socket[k]),inset(socket[k]),inset(socket[i])];
      if(s<0){plate.reverse();shadow.reverse();}
      const glaze=i===5&&s<0?0x8e744e:i===9&&s>0?0xb7aa86:enamel;
      b.face(plate,tint(glaze,i<7? .78:.95),undefined,glaze);
      b.face(shadow,0x44332a,undefined,voidColor);
      b.face([inset(socket[i]),inset(socket[k]),[x,0,.208]],voidColor,[0,0,1]);
    }
    // Raised edge over the socket, fractures and curled strips of lining.
    const brow:P=[s*.105,.059,.236];
    b.tube([s*.025,.026,.255],brow,.009,edge,.015,5,false);
    b.tube(brow,[s*.153,.062,.157],.015,edge,.003,5,false);
    for(let i=0;i<4;i++){
      const p:P=[s*(.136+i*.011),-.049,.115-i*.028];
      const tip:P=[s*(.119+i*.018),-.251-.041*Math.sin(i*2+s),.17-i*.042];
      b.face([p,add(p,[s*.023,.016,-.025]),tip],soot,[s*.6,0,.8],0x362b26);
    }
    eyes.tube([x,0,.208],[x,0,.224],.027,0xe64209,.024,16);
    eyes.tube([x,0,.224],[x,0,.23],.021,0xffac2a,.016,16);
    eyes.tube([x,0,.23],[x,0,.232],.016,0xfff7c0,.014,12);
    eyes.face([[x-.004,0,.233],[x,-.015,.233],[x+.004,0,.233],[x,.015,.233]],voidColor,[0,0,1]);
    haze.face([[x-.126,-.106,.247],[x+.126,-.106,.247],[x+.126,.106,.247],[x-.126,.106,.247]],
      0x652406,[0,0,1],0x652406,rectUV);
  }
  const cracks:P[][]=[
    [[-.103,.041,.225],[-.077,.091,.224],[-.096,.103,.207],[-.062,.17,.205]],
    [[-.078,.09,.224],[-.06,.099,.228],[-.04,.121,.226]],
    [[.097,-.036,.222],[.083,-.064,.226],[.1,-.078,.208],[.074,-.109,.222],[.08,-.184,.187]],
    [[.101,-.078,.208],[.119,-.084,.19],[.128,-.107,.172]],
  ];
  for(const line of cracks)for(let i=1;i<line.length;i++)
    b.tube(line[i-1],line[i],.0035,voidColor,.002,4,false);
}

/** A single batch for the split ring, bows, warded bits and old room fobs.
 * The loop pivots at the fingers so the heavy keys lag behind the arm. */
function keyring(b:Parts) {
  function loop(x:number,y:number,z:number,r:number,wire:number,steps:number,color:number) {
    let a:P=[x,y+r,z];
    for(let i=1;i<=steps;i++){
      const angle=i*tau/steps;
      const next:P=[x+r*Math.sin(angle),y+r*Math.cos(angle),z];
      b.tube(a,next,wire,i%4===0?tint(color,1.25):color,wire,5,false);
      a=next;
    }
  }
  loop(0,-.093,0,.097,.012,28,brass);
  const metals=[0xe6bc72,0x927341,0xabb7af,0xc17b35];
  for(let i=0;i<9;i++){
    const angle=(i-4)*.337;
    const x=.104*Math.sin(angle),y=-.093-.104*Math.cos(angle),z=(i%3-1)*.025;
    const color=metals[i%metals.length];
    const spread=.178*Math.sin(angle);
    const h=.143+.033*((i*3)%5);
    loop(x,y,z,.026,.008,10,color);
    const shaft=(down:number,across=0):P=>[x+spread*down+across,y-.021-down,z+down*.044*(i%3-1)];
    b.tube(shaft(0),shaft(h),.011,color,.009,7);
    b.tube(shaft(h-.088),shaft(h-.072),.015,color,.014,7);
    for(let j=0;j<3;j++){
      const d=h-.012-j*.017;
      b.tube(shaft(d),shaft(d,(j===1? .021:.039)*(i%2?1:-1)),.009,color,.009,4);
    }
  }
  b.box(-.055,-.249,.048,.075,.122,.014,wine);
  b.tube([-.055,-.208,.054],[-.055,-.208,.059],.011,brass,.009,8);
  // Worn number 6 stamped into the block tag.
  loop(-.055,-.271,.056,.017,.004,12,brass);
  b.tube([-.072,-.272,.056],[-.045,-.229,.056],.004,brass,.004,5);
}

function arm(b:Parts,s:number) {
  const grip=s>0;
  // The key hand hooks in front of the hip. The other reaches past the knee.
  const elbow:P=[s*.018,-.453,-.019];
  const cuff:P=[grip?-.013:-.015,grip?-.59:-.692,grip? .081:.054];
  const wrist:P=[grip?-.102:-.024,grip?-.727:-.943,grip? .198:.058];
  shell(b,[
    [elbow[1],.086,.092,elbow[2],elbow[0]],[-.387,.093,.093,-.035,s*.019],
    [-.345,.083,.086,-.035,s*.013],[-.213,.094,.104,-.027,s*.022],
    [-.089,.099,.108,-.009,s*.017],[.038,.11,.122,0],
    [.106,.096,.092,-.008,-s*.038],[.142,.052,.054,-.032,-s*.069],
  ],cloth,12);
  b.tube(add(elbow,[0,.038,0]),cuff,.092,0x414746,.076,11);
  b.tube(add(cuff,[0,.062,-.031]),cuff,.088,grip?0x5d5648:wine,.094,11);
  for(let i=0;i<9;i++){
    const a=i*tau/9;
    const p=add(cuff,[.085*Math.cos(a),0,.072*Math.sin(a)]);
    b.tube(p,add(p,[-.008*s,-.044-.056*Math.sin(1+i)**2,.032]),.017,edge,.001,4,false);
  }
  b.tube(cuff,wrist,.058,0x695a4c,.031,9);
  for(let i=-1;i<=1;i++)
    b.tube(add(cuff,[i*.026,0,.043]),add(wrist,[i*.018,0,.027]),.01,skin,.005,5,false);

  const knuckle=add(wrist,grip?[-.022,-.067,.048]:[.017,-.114,.061]);
  b.tube(wrist,knuckle,.031,skin,.054,8);
  for(let i=0;i<4;i++){
    const shift=i-1.5;
    const base=add(knuckle,[.026*shift,0,0]);
    const joint=add(base,[.012*shift,grip?-.033:-.097+.014*Math.abs(shift),grip? .04:.037]);
    const end=add(joint,[.006,grip?-.044:-.078,grip?-.041:.018]);
    b.tube(base,joint,.016,skin,.013,6);
    b.tube(joint,end,.014,0x7d6c55,.01,5);
    b.tube(end,add(end,[.013,grip? .01:-.048,-.041]),.011,0x43332a,0,5);
  }
  const thumb=add(wrist,[-s*.075,-.056,.057]);
  b.tube(wrist,thumb,.024,skin,.018,6);
  b.tube(thumb,add(thumb,[s*.027,-.058,.024]),.019,skin,.011,5);
  return knuckle;
}

function boot(b:Parts) {
  shell(b,[
    [0,.087,.148,.037],[.035,.089,.151,.037],[.093,.082,.14,.036],
    [.15,.066,.081,-.018],[.254,.075,.079,-.027],[.443,.055,.064,.022],
    [.651,.074,.073,-.034],
  ],0x372c25,12);
  b.tube([0,.179,-.027],[0,.269,-.027],.083,soot,.091,10);
  b.tube([0,.206,-.027],[0,.228,-.027],.089,edge,.09,10);
  b.box(0,.217,.063,.034,.029,.01,brass);
}

function contact(scene:Scene,p:Palette,parent:TransformNode,r=.67) {
  const b=new Parts();
  b.face([[-r,.015,-r],[r,.015,-r],[r,.015,r],[-r,.015,r]],0xffffff,[0,1,0],0xffffff,rectUV);
  b.mesh(scene,"foot contact",p.contact,parent);
}

function joint(scene:Scene,parent:TransformNode,name:string,x:number,y:number,z:number) {
  const node=new TransformNode("signal:"+name,scene);
  node.parent=parent;
  node.position.set(x,y,z);
  return node;
}

/** Klíčník. Only distance in the server's horizontal plane drives the
 * pose. A new ground height must still place a motionless actor correctly. */
export class Collector {
  readonly root:TransformNode;
  private readonly head:TransformNode;
  private readonly torso:TransformNode;
  private readonly reach:TransformNode;
  private readonly grip:TransformNode;
  private readonly keys:TransformNode;
  private readonly left:TransformNode;
  private readonly right:TransformNode;
  private travelled=0;
  private first=true;
  private readonly visibleIntensity:number;

  constructor(scene:Scene,p:Palette,private readonly light:PointLight) {
    this.visibleIntensity=light.intensity;
    this.root=new TransformNode("signal:collector",scene);
    this.head=joint(scene,this.root,"receiver",0,SIGNAL_TARGET_Y,0);
    this.torso=joint(scene,this.root,"porter coat",0,0,0);
    this.reach=joint(scene,this.torso,"reach",-.217,1.637,-.019);
    this.grip=joint(scene,this.torso,"grip",.217,1.576,-.019);
    this.left=joint(scene,this.root,"left stride",-.109,0,0);
    this.right=joint(scene,this.root,"right stride",.109,0,0);

    const face=new Parts(),eyes=new Parts(),haze=new Parts();
    mask(face,eyes,haze);
    face.mesh(scene,"broken mask",p.iron,this.head);
    eyes.mesh(scene,"porter eyes",p.lamp,this.head);
    haze.mesh(scene,"eye glow",p.halo,this.head);
    const reach=new Parts(),grip=new Parts();
    arm(reach,-1);
    const knuckle=arm(grip,1);
    this.keys=joint(scene,this.grip,"keyring",...add(knuckle,[0,-.044,0]));
    this.keys.rotation.y=.39;
    reach.mesh(scene,"sleeve",p.iron,this.reach);
    grip.mesh(scene,"sleeve",p.iron,this.grip);
    const fabric=new Parts(),keys=new Parts(),boots=new Parts();
    coat(fabric);
    keyring(keys);
    boot(boots);
    fabric.mesh(scene,"ragged coat",p.iron,this.torso);
    keys.mesh(scene,"room keys",p.iron,this.keys);
    boots.mesh(scene,"porter boot",p.iron,this.left);
    boots.mesh(scene,"porter boot",p.iron,this.right);
    contact(scene,p,this.root,.86);
  }

  update(state:Grounded<SignalFrame["collector"]>, newHeat=false) {
    if(state.hidden){
      // The lamp is a scene light, not a child of the silhouette. Leave it
      // in the material's light list but extinguish it along with the mesh.
      if(this.root.isEnabled()){
        this.root.setEnabled(false);
        this.light.intensity=0;
      }
      this.first=true;
      return;
    }
    if(newHeat)this.first=true;
    if(this.first&&!this.root.isEnabled()){
      this.root.setEnabled(true);
      this.light.intensity=this.visibleIntensity;
    }
    const {x,y=0,z,yaw,frozen}=state;
    const pos=this.root.position;
    if(!this.first&&x===pos.x&&z===pos.z&&(frozen||yaw===this.root.rotation.y)){
      if(y!==pos.y){
        pos.y=y;
        this.light.position.y=y+SIGNAL_TARGET_Y;
      }
      return;
    }
    const d=this.first?0:Math.hypot(x-pos.x,z-pos.z);
    const reset=this.first||d>3;
    this.first=false;
    pos.set(x,y,z);
    this.root.rotation.y=yaw;
    if(reset||(!frozen&&d>0)){
      this.travelled=reset?0:this.travelled+d;
      this.stride();
    }

    const facing=yaw+this.head.rotation.y;
    this.light.position.set(x+Math.sin(facing)*.315,y+SIGNAL_TARGET_Y,z+Math.cos(facing)*.315);
  }

  private stride() {
    // Uneven weight transfer: one boot drags and the other clears the ground.
    // The mask stays level while the shoulders twist and the ring swings late.
    const phase=this.travelled*4.7;
    const sway=Math.sin(phase),lift=Math.cos(phase)*Math.min(1,this.travelled*6);
    const drag=Math.sin(phase+.31*sway);
    this.left.position.z=.145*drag;
    this.right.position.z=-.145*drag;
    this.left.position.y=.069*Math.max(0,lift);
    this.right.position.y=.029*Math.max(0,-lift);
    this.torso.rotation.y=-.117*drag;
    this.torso.position.set(.012*sway,-.018*sway*sway,0);
    this.head.rotation.y=.082*Math.sin(phase*.5)-.039*drag;
    this.reach.rotation.x=.045*drag+.02;
    this.grip.rotation.x=-.034*sway;
    this.keys.rotation.x=.034*sway+.091*Math.sin(phase-.73);
    this.keys.rotation.z=-.021+.075*drag;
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
    const node=joint(scene,root,"stride",s*.109,.798,0);
    const pants=new Parts();
    pants.tube([0,0,0],[0,-.689,0],.108,0x35444f,.073,8);
    pants.box(0,-.74,.046,.169,.116,.27,soot);
    pants.mesh(scene,"boots",p.iron,node);
    return node;
  });
  let step=0;
  root.setEnabled(false);
  return (player?:Grounded<SignalPlayer>)=>{
    if(!player?.alive){if(root.isEnabled())root.setEnabled(false);return;}
    const pos=root.position;
    const moved=root.isEnabled()?Math.hypot(pos.x-player.x,pos.z-player.z):0;
    if(!root.isEnabled())root.setEnabled(true);
    step+=Math.min(.4,moved)*4.8;
    legs[0].rotation.x=Math.sin(step)*.42;
    legs[1].rotation.x=-legs[0].rotation.x;
    lens.isVisible=player.light;
    root.rotation.y=player.yaw;
    pos.set(player.x,player.y??0,player.z);
  };
}
