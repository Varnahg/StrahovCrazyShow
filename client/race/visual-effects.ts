import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { RaceCar } from "./car-visual";
import { Batch, finish } from "./track-visual";

function softMaterial(scene:Scene) {
  const m=finish(scene,"contact");
  const size=64,pixels=new Uint8Array(size*size*4);
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const u=i/31.5-1,v=j/31.5-1,k=(j*size+i)*4;
    pixels[k]=pixels[k+1]=pixels[k+2]=255;
    pixels[k+3]=255*Math.max(0,1-(u*u+v*v)**2);
  }
  const texture=m.diffuseTexture=RawTexture.CreateRGBATexture(pixels,size,size,scene,true,false,Texture.BILINEAR_SAMPLINGMODE);
  texture.hasAlpha=true;
  m.useAlphaFromDiffuseTexture=true;
  m.disableLighting=true;
  m.emissiveColor.set(1,1,1);
  return m;
}

function streamingQuads(scene:Scene,name:string,count:number,material:ReturnType<typeof finish>) {
  const mesh=new Mesh("race:"+name,scene),data=new VertexData();
  const pos=new Float32Array(count*12),color=new Float32Array(count*16);
  const indices:number[]=[],uvs:number[]=[];
  for(let i=0;i<count*4;i+=4) {
    indices.push(i,i+1,i+2,i,i+2,i+3);
    uvs.push(0,0,1,0,1,1,0,1);
  }
  data.positions=pos;data.indices=indices;data.colors=color;data.uvs=uvs;
  data.applyToMesh(mesh,true);
  mesh.hasVertexAlpha=true;mesh.isPickable=false;
  mesh.material=material;mesh.alwaysSelectAsActiveMesh=true;
  mesh.setEnabled(false);
  return {mesh,pos,color};
}

function quadColor(color:Float32Array,index:number,r:number,g:number,b:number,a:number){
  for(let j=index*16;j<index*16+16;j+=4){
    color[j]=r;color[j+1]=g;color[j+2]=b;color[j+3]=a;
  }
}

/** Reuse world-space smoke slots. A departing car leaves a short dissipating
 * wake instead of carrying the smoke with it. All puffs share one draw. */
export class RaceEffects {
  private readonly soft;
  private readonly jets;
  private readonly smoke;
  private readonly particles=Array.from({length:144},()=>({x:0,y:0,z:0,life:0}));
  private cursor=0;
  private alive=0;
  constructor(private readonly scene:Scene){
    this.soft=softMaterial(scene);
    this.jets=finish(scene,"boost");
    this.jets.disableLighting=true;
    this.jets.emissiveColor.set(1,1,1);
    this.smoke=streamingQuads(scene,"drift",this.particles.length,this.soft);
  }

  reset(){
    this.alive=0;
    for(const p of this.particles)p.life=0;
    this.smoke.color.fill(0);
    this.smoke.mesh.setEnabled(false);
  }

  dispose(){
    this.smoke.mesh.dispose();
    this.soft.dispose(false,true);
    this.jets.dispose();
  }

  attach(car:RaceCar){
    const shadow=streamingQuads(this.scene,"shadow-"+car.slot,1,this.soft);
    shadow.pos.set([-1.67,.022,-3.04,1.67,.022,-3.04,1.67,.022,3.04,-1.67,.022,3.04]);
    quadColor(shadow.color,0,.026,.038,.057,.84);
    shadow.mesh.updateVerticesData("position",shadow.pos,true);
    shadow.mesh.updateVerticesData("color",shadow.color);
    shadow.mesh.alwaysSelectAsActiveMesh=false;
    shadow.mesh.parent=car.root;
    shadow.mesh.setEnabled(true);
    const b=new Batch();
    for(const s of [-1,1]) {
      for(let j=0;j<10;j++){
        const x=s*.651;
        const nozzle=(i:number):[number,number,number]=>[x+.121*Math.cos(i*Math.PI/5),.294+.079*Math.sin(i*Math.PI/5),0];
        b.tri(nozzle(j),nozzle(j+1),[x,.326,-1.48],0xb8fdff,[0,1,0],0x1789ff);
      }
    }
    const flame=b.mesh(this.scene,"turbo-"+car.slot,this.jets,true);
    flame.parent=car.root;flame.position.z=-2.32;
    flame.setEnabled(false);
    let emission=0,phase=0;
    return (drifting:boolean,boosting:boolean,dt:number)=>{
      if(flame.isEnabled()!==boosting)flame.setEnabled(boosting);
      if(boosting)flame.scaling.z=1+Math.sin(phase+=dt*41)*.21;
      if(!drifting){ emission=0;return; }
      emission-=dt;
      if(emission>0)return;
      emission=.065;
      const {x,y,z}=car.root.position,c=Math.cos(car.yaw),s=Math.sin(car.yaw);
      for(const side of [-.78,.78]){
        const puff=this.particles[this.cursor++%this.particles.length];
        if(puff.life<=0)this.alive++;
        puff.x=x+side*c-1.42*s;
        puff.y=y+.22;
        puff.z=z-side*s-1.42*c;
        puff.life=.57;
      }
    };
  }

  update(dt:number,yaw:number) {
    const {mesh,pos,color}=this.smoke;
    if(mesh.isEnabled()!==(this.alive>0))mesh.setEnabled(this.alive>0);
    if(!this.alive)return;
    const c=Math.cos(yaw),s=Math.sin(yaw);
    for(let i=0;i<this.particles.length;i++){
      const p=this.particles[i];
      if(p.life<=0)continue;
      p.life-=dt;
      if(p.life<=0){this.alive--;quadColor(color,i,0,0,0,0);continue;}
      const r=.18+(.57-p.life)*.97;
      p.y+=dt*.78;
      for(let j=0;j<4;j++){
        const offset=i*12+j*3,side=(j===0||j===3)?-r:r;
        pos[offset]=p.x+c*side;
        pos[offset+1]=p.y+(j<2?-r:r);
        pos[offset+2]=p.z-s*side;
      }
      quadColor(color,i,.86,.89,.92,.6*p.life);
    }
    mesh.updateVerticesData("position",pos);
    mesh.updateVerticesData("color",color);
  }
}
