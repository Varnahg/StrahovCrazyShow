import type { Scene } from "@babylonjs/core/scene";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import { VEHICLES } from "../../shared/vehicle-models";
import { RACE_COLORS, type RaceDriver, type RaceStyle } from "../../shared/race/contract";
import { sampleTrack, TRACK_LENGTH } from "../../shared/race/track";
import { coachwork, paintMaterial, Panels, shell, tyre } from "../vehicle-body";
import { Batch, type Point, writeSign } from "./track-visual";

const model=VEHICLES.octavia,shape=coachwork(model);
const pale=0xfff8ec,ink=0x101825;
const l=model.length/2,half=model.width/2;
const zero={x:0,y:0,z:0,yaw:0};
const delta=(a:number,b:number)=>Math.atan2(Math.sin(b-a),Math.cos(b-a));

function decals(scene:Scene,slot:number,style:RaceStyle,color:number,material:CarTemplates["enamel"]) {
  const b=new Batch();
  const contrast=color===5||color===2?ink:pale;
  const roof=(x:number,t:number):Point=>[
    -x,model.height+.006-shape.camber*(2*t-1)**2-.031*(x/(half*shape.roofWidth))**4,
    (shape.roof+(shape.brow-shape.roof)*t)*l,
  ];
  const stripe=(left:number,right:number,from:number,to:number,color:number)=>{
    b.quad(roof(left,from),roof(right,from),roof(right,to),roof(left,to),color);
  };
  // Follow the same bonnet crown and nose as vehicle-body.shell.
  const hood=(u:number,t:number):Point=>{
    const x=u/(half*.923),curve=.226*.923**4;
    const start=shape.screen*l,end=l-.032-curve;
    const y=model.height*shape.belt+shape.slope*shape.screen-shape.nose*t**1.5;
    return [-u,y+.006+.035*Math.sin(Math.PI*t)*(1-x**4),
      start+(end-start+curve*(1-x**4))*t];
  };
  if(style==="stripe"){
    for(let i=0;i<10;i++)for(const s of [-1,1]){
      stripe(s*.034,s*.216,i/10,(i+1)/10,contrast);
      stripe(s*.238,s*.266,i/10,(i+1)/10,contrast);
    }
    for(const s of [-1,1]){
      for(let i=0;i<12;i++){
        const t=i/12,T=(i+1)/12;
        const ribbon=(x:number,X:number)=>b.quad(hood(s*x,t),hood(s*X,t),hood(s*X,T),hood(s*x,T),contrast);
        ribbon(.034,.216);ribbon(.238,.266);
      }
      b.box(zero,s*.145,.748,-l+.018,.162,.188,.014,contrast);
      b.box(zero,s*.146,.37,-l+.018,.162,.156,.014,contrast);
    }
  } else if(style==="club") {
    for(let i=0;i<6;i++)for(let j=0;j<6;j++){
      stripe((i-3)*.204,(i-2)*.204,j/6,(j+1)/6,(i+j)%2?ink:pale);
    }
    // Riveted club wing, entirely within the Octavia's width and length.
    for(const s of [-1,1]){
      b.box(zero,s*.51,.925,-2.16,.045,.244,.134,ink);
      b.box(zero,s*.832,1.076,-2.16,.026,.18,.32,contrast);
    }
    b.box(zero,0,1.139,-2.16,1.68,.04,.274,ink);
    b.box(zero,0,1.145,-2.301,1.67,.022,.012,contrast);
    for(let i=0;i<6;i++)for(let j=0;j<4;j++){
      const x=(i-3)*.153,X=x+.153,t=j*.17+.06,T=t+.17;
      b.quad(hood(x,t),hood(X,t),hood(X,T),hood(x,T),(i+j)%2?ink:pale);
    }
  }
  for(const sign of [-1,1]) {
    const panel=(z:number,h:number):Point=>[sign*(.850+.04*(h-.32)),h,z];
    for(let j=0;j<9;j++){
      const z=-.87+j*.194;
      const rise=style==="sport"?0.115*(1-j/9):0;
      b.quad(panel(z,.29),panel(z+.194,.29),panel(z+.194,.364+rise),panel(z,.364+rise),
        style==="club"&&j%2?pale:ink);
    }
    if(style!=="sport") {
      b.quad(panel(.14,.462),panel(.58,.462),panel(.61,.804),panel(.17,.804),pale);
      for(let i=0;i<3;i++){
        const z=.2+i*.097;
        b.quad(panel(z,.49),panel(z+.05,.49),panel(z+.13,.765),panel(z+.08,.765),ink);
      }
    }
  }
  // The number is painted on the rear screen, following its actual rake.
  const glass=(u:number,t:number):Point=>{
    const belt=model.height*shape.belt+shape.slope*shape.rear;
    return [-u,belt+(model.height-shape.camber-belt)*t+.049*Math.sin(Math.PI*t),
      l*(shape.rear+(shape.roof-shape.rear)*t)-.032*Math.sin(Math.PI*t)-.022];
  };
  const bars=[[-.105,.76,.105,.815],[-.103,.54,-.068,.78],[-.103,.28,-.068,.54],
    [-.105,.236,.105,.291],[.068,.28,.103,.54],[.068,.54,.103,.78],[-.1,.5,.1,.555]];
  // Bits follow the perimeter counter-clockwise from the top, then the middle.
  const mask=[48,109,121,114,91,95,49,127][slot];
  bars.forEach(([u,t,U,T],i)=>{
    if(mask&(1<<i))b.quad(glass(u,t),glass(U,t),glass(U,T),glass(u,T),pale);
  });
  b.box(zero,0,.543,-l+.002,.52,.148,.018,ink);
  writeSign(b,zero,"S"+(slot+1),0,.614,-l-.009,.017,pale);
  return b.mesh(scene,"livery-"+slot,material,true);
}

/** Recolour only enamel tints of the immutable Octavia geometry. Glass, tyres,
 * lamps, badges and trim keep their authored colour and specular response. */
export class CarTemplates {
  readonly enamel;
  readonly wheel:Mesh;
  private readonly body:Mesh;
  private readonly original:Float32Array;
  private readonly factors:Float32Array;

  constructor(readonly scene:Scene) {
    this.enamel=paintMaterial(scene,"race:enamel");
    this.enamel.specularColor.set(.47,.51,.55);
    this.enamel.specularPower=75;
    this.body=shell(model,false).mesh(scene,"race:shell-template",this.enamel);
    this.body.isVisible=false;
    const p=new Panels();
    tyre(p,model);
    this.wheel=p.mesh(scene,"race:tyre-template",this.enamel);
    this.wheel.isVisible=false;
    this.original=Float32Array.from(this.body.getVerticesData("color")!);
    this.factors=new Float32Array(this.original.length/4);
    const r=(shape.paint>>16)/255,g=((shape.paint>>8)&255)/255,b=(shape.paint&255)/255;
    for(let i=0;i<this.factors.length;i++){
      const k=this.original[i*4+1]/g;
      if(k>.2 && Math.abs(this.original[i*4]-k*r)<.009 && Math.abs(this.original[i*4+2]-k*b)<.009)
        this.factors[i]=k;
    }
  }
  chassis(slot:number) {
    const mesh=this.body.clone("race:car-"+slot,null,true);
    mesh.makeGeometryUnique();
    mesh.isVisible=true;
    return mesh;
  }
  paint(mesh:Mesh,index:number) {
    const color=parseInt(RACE_COLORS[index].slice(1),16);
    const data=this.original.slice();
    for(let i=0;i<this.factors.length;i++){
      const k=this.factors[i]/255;
      if(!k)continue;
      data[i*4]=Math.min(1,(color>>16)*k);
      data[i*4+1]=Math.min(1,((color>>8)&255)*k);
      data[i*4+2]=Math.min(1,(color&255)*k);
    }
    mesh.setVerticesData("color",data);
  }
}

/** The server drives the pose. Smooth successive samples for one transmission
 * period, never extrapolate through the guardrail after a missing packet. */
export class RaceCar {
  readonly root:TransformNode;
  readonly body:Mesh;
  readonly wheels:InstancedMesh[];
  private livery?:Mesh;
  private style?:RaceStyle;
  private color=-1;
  private spin=0;
  private fromX=0;
  private fromZ=0;
  private fromYaw=0;
  private fromProgress=0;
  private fromSteer=0;
  private age=0;
  private duration=0;
  private tick=-1;
  yaw=0;
  progress=0;
  steering=0;
  speed=0;

  constructor(private readonly templates:CarTemplates,readonly slot:number) {
    this.root=new TransformNode("race:driver-"+slot,templates.scene);
    this.root.rotationQuaternion=Quaternion.Identity();
    this.body=templates.chassis(slot);
    this.body.parent=this.root;
    this.wheels=model.wheels.map(({x,z},i)=>{
      const wheel=templates.wheel.createInstance("race:wheel-"+slot+"-"+i);
      wheel.parent=this.root;
      wheel.position.set(x,model.wheelRadius,z);
      wheel.rotationQuaternion=Quaternion.Identity();
      wheel.isPickable=false;
      wheel.isVisible=true;
      return wheel;
    });
  }

  update(driver:RaceDriver,tick:number,dt:number,reset:boolean) {
    const position=this.root.position;
    if(driver.color!==this.color||driver.style!==this.style){
      this.livery?.dispose();
      this.templates.paint(this.body,driver.color);
      this.color=driver.color;
      this.style=driver.style;
      this.livery=decals(this.templates.scene,this.slot,driver.style,driver.color,this.templates.enamel);
      this.livery.parent=this.root;
    }
    const snap=reset||this.tick<0||tick<this.tick||Math.hypot(driver.x-position.x,driver.z-position.z)>14;
    if(this.tick!==tick||snap){
      this.fromX=position.x; this.fromZ=position.z;
      this.fromYaw=this.yaw; this.fromProgress=this.progress; this.fromSteer=this.steering;
      this.duration=snap?0:Math.min(.1,(tick-this.tick)/60);
      this.tick=tick;
      this.age=0;
    }
    this.age+=dt;
    const f=this.age<this.duration?this.age/this.duration:1;
    let ds=driver.progress-this.fromProgress;
    if(ds>TRACK_LENGTH/2)ds-=TRACK_LENGTH;
    if(ds<-TRACK_LENGTH/2)ds+=TRACK_LENGTH;
    this.progress=f===1?driver.progress:this.fromProgress+ds*f;
    this.yaw=f===1?driver.yaw:this.fromYaw+delta(this.fromYaw,driver.yaw)*f;
    this.steering=this.fromSteer+(driver.steer-this.fromSteer)*f;
    const p=sampleTrack(this.progress);
    position.set(this.fromX+(driver.x-this.fromX)*f,p.y+.012,this.fromZ+(driver.z-this.fromZ)*f);
    const grade=Math.atan((sampleTrack(this.progress+1.5).y-sampleTrack(this.progress-1.5).y)/3);
    const angle=this.yaw-p.yaw;
    Quaternion.RotationYawPitchRollToRef(this.yaw,-grade*Math.cos(angle),-grade*Math.sin(angle),this.root.rotationQuaternion!);
    this.speed=driver.speed;
    this.spin=(this.spin+driver.speed*dt/model.wheelRadius)%(Math.PI*2);
    for(let i=0;i<this.wheels.length;i++)
      Quaternion.RotationYawPitchRollToRef(i<2?this.steering:0,this.spin,0,this.wheels[i].rotationQuaternion!);
    return snap;
  }

  dispose() {
    this.root.dispose();
  }
}
