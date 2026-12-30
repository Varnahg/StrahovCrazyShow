import type { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Constants } from "@babylonjs/core/Engines/constants";

export type P = [number,number,number];
export type UV = [number,number];
export const up:P=[0,1,0];
export const tau=Math.PI*2;
export const tint=(c:number,k:number)=>{
  const v=(shift:number)=>Math.min(255,Math.round(((c>>shift)&255)*k));
  return v(16)*65536+v(8)*256+v(0);
};
export function random(seed:number) {
  return ()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
}
export const add=(a:P,b:P,t=1):P=>[a[0]+t*b[0],a[1]+t*b[1],a[2]+t*b[2]];
const cross=(a:P,b:P):P=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export const unit=(p:P):P=>{
  const n=Math.hypot(...p)||1;
  return [p[0]/n,p[1]/n,p[2]/n];
};
export const rectUV:UV[]=[[0,0],[1,0],[1,1],[0,1]];

/** Geometry in local +Z forward space. Bake poses, face colours and planar
 * UVs into static batches. Only articulated parts get their own transforms. */
export class Parts {
  private positions:number[]=[];
  private normals:number[]=[];
  private indices:number[]=[];
  private colors:number[]=[];
  private uvs:number[]=[];
  private x=0;
  private z=0;
  private y=0;
  private slopeX=0;
  private slopeZ=0;
  private c=1;
  private s=0;
  get count(){return this.indices.length/3;}
  at(x:number,z:number,yaw=0,y=0,slopeX=0,slopeZ=0) {
    this.x=x;this.z=z;this.c=Math.cos(yaw);this.s=Math.sin(yaw);
    this.y=y;this.slopeX=slopeX;this.slopeZ=slopeZ;
    return this;
  }
  face(points:P[],color:number,normal?:P,top=color,uv?:UV[]) {
    const [a,b,c]=points;
    const n=normal??unit(cross(add(b,a,-1),add(c,a,-1)));
    const side=Math.abs(n[0])>.68, horizontal=Math.abs(n[1])>.68;
    // Inverse transpose of the local terrain shear, before rotating in XZ.
    const [nx,ny,nz]=this.slopeX||this.slopeZ
      ? unit([n[0]-n[1]*this.slopeX,n[1],n[2]-n[1]*this.slopeZ]) : n;
    const first=this.positions.length/3;
    for(let i=0;i<points.length;i++){
      const [x,y,z]=points[i],rgb=i<2?color:top;
      this.positions.push(this.x+x*this.c+z*this.s,this.y+y+x*this.slopeX+z*this.slopeZ,this.z+z*this.c-x*this.s);
      this.normals.push(nx*this.c+nz*this.s,ny,nz*this.c-nx*this.s);
      this.colors.push((rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,1);
      if(uv)this.uvs.push(...uv[i]);
      else this.uvs.push((side?z:x)*.41,(horizontal?z:y)*.41);
      if(i>=2)this.indices.push(first,first+i-1,first+i);
    }
  }
  box(x:number,y:number,z:number,w:number,h:number,d:number,color:number) {
    const l=x-w/2,r=x+w/2,b=y-h/2,t=y+h/2,f=z+d/2,k=z-d/2;
    const shade=tint(color,.73);
    for(const s of [-1,1]){
      const X=s<0?l:r,Y=s<0?b:t,Z=s<0?k:f;
      this.face([[X,b,k],[X,b,f],[X,t,f],[X,t,k]],shade,[s,0,0],color);
      this.face([[l,Y,k],[r,Y,k],[r,Y,f],[l,Y,f]],s<0?shade:color,[0,s,0]);
      this.face([[l,b,Z],[r,b,Z],[r,t,Z],[l,t,Z]],shade,[0,0,s],color);
    }
  }
  /** Tapered pole, conduit, branch or piston along an arbitrary segment. */
  tube(a:P,b:P,r:number,color:number,end=r,steps=6,cap=true) {
    const axis=unit(add(b,a,-1));
    const u=unit(cross(axis,Math.abs(axis[1])<.98?up:[1,0,0]));
    const v=cross(axis,u);
    let A=add(a,u,r),B=add(b,u,end);
    for(let i=1;i<=steps;i++){
      const angle=i*tau/steps,s=Math.sin(angle),c=Math.cos(angle);
      const dir:P=[u[0]*c+v[0]*s,u[1]*c+v[1]*s,u[2]*c+v[2]*s];
      const C=add(a,dir,r),D=add(b,dir,end);
      const n=unit(add(add(A,a,-1),add(C,a,-1)));
      if(end>0)this.face([A,C,D,B],color,n);
      else this.face([A,C,b],color,n);
      if(cap){
        this.face([A,C,a],color,[-axis[0],-axis[1],-axis[2]]);
        if(end>0)this.face([B,D,b],color,axis);
      }
      A=C;B=D;
    }
  }
  wire(a:P,b:P,drop:number,r:number,color:number,segments=8) {
    let last=a;
    for(let i=1;i<=segments;i++){
      const t=i/segments,next=add(a,add(b,a,-1),t);
      next[1]-=4*drop*t*(1-t);
      this.tube(last,next,r,color,r,4,false);
      last=next;
    }
  }
  mesh(scene:Scene,name:string,material:StandardMaterial,parent?:TransformNode) {
    const mesh=new Mesh("signal:"+name,scene),data=new VertexData();
    data.positions=this.positions;data.indices=this.indices;data.normals=this.normals;
    data.colors=this.colors;data.uvs=this.uvs;data.applyToMesh(mesh);
    mesh.material=material;mesh.isPickable=false;
    mesh.receiveShadows=!material.disableLighting;
    if(parent)mesh.parent=parent;
    else mesh.freezeWorldMatrix();
    return mesh;
  }
}

export function paint(scene:Scene,name:string,emission=0) {
  const mat=new StandardMaterial("signal:"+name,scene);
  mat.backFaceCulling=false;
  mat.specularColor.set(.085,.096,.11);
  mat.specularPower=38;
  mat.emissiveColor.set(emission,emission,emission);
  if(emission>=1) mat.disableLighting=true;
  return mat;
}

export function bitmap(scene:Scene,w:number,h:number,pixel:(x:number,y:number)=>number[]) {
  const data=new Uint8ClampedArray(w*h*4);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const [r,g,b,a=255]=pixel((i+.5)/w,(j+.5)/h),k=4*(i+j*w);
    data[k]=r;data[k+1]=g;data[k+2]=b;data[k+3]=a;
  }
  return RawTexture.CreateRGBATexture(new Uint8Array(data.buffer),w,h,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
}

/** Tileable value noise. Octaves wrap exactly on the sky seam and trim tiles. */
export function noise(x:number,y:number,w:number,h:number) {
  x*=w;y*=h;
  const i=Math.floor(x),j=Math.floor(y);
  const hash=(a:number,b:number)=>{
    const m=Math.imul((a%w)+1,374761393)+Math.imul((b%h)+1,668265263);
    const p=Math.imul(m^(m>>>13),1274126177);
    return ((p^(p>>>16))>>>0)/4294967296;
  };
  const smooth=(t:number)=>t*t*(3-2*t);
  const u=smooth(x-i),v=smooth(y-j);
  return (hash(i,j)*(1-u)+hash(i+1,j)*u)*(1-v)+(hash(i,j+1)*(1-u)+hash(i+1,j+1)*u)*v;
}

function atmosphere(scene:Scene,name:string,alpha:number,smoke:boolean) {
  const m=paint(scene,name,1);
  m.alpha=alpha;
  m.alphaMode=Constants.ALPHA_ADD;
  m.disableDepthWrite=true;
  m.useAlphaFromDiffuseTexture=true;
  m.diffuseTexture=bitmap(scene,256,smoke?128:256,(x,y)=>{
    const d=Math.hypot(2*x-1,2*y-1);
    const strength=smoke ? (1+.85*noise(x,y,6,6)+.52*noise(x,y,16,16)+.27*noise(x,y,42,42)) :
      .22+2*Math.exp(-d*6);
    return [255,255,255,Math.max(0,1-d)**2*strength*255];
  });
  m.diffuseTexture.hasAlpha=true;
  return m;
}

export function palette(scene:Scene) {
  const iron=paint(scene,"oxidised");
  const rnd=random(2910);
  iron.diffuseTexture=bitmap(scene,384,384,(x,y)=>{
    const streak=noise(x,y,128,4),grain=rnd();
    const patches=noise(x,y,5,4)*.31+noise(x,y,18,14)*.21+noise(x,y,65,56)*.19+
      noise(x,y,123,128)*.15+streak*.09+grain*.05;
    const rust=Math.max(0,Math.min(1,(.402-patches)*12));
    const v=122+127*patches+41*streak+48*grain-(streak<.14?64:0);
    return [v-rust*57,v-rust*138,v-rust*161];
  });
  // RawTexture defaults to clamp. Projected metre coordinates deliberately
  // extend outside [0,1] even on the first shipping container.
  iron.diffuseTexture.wrapU=iron.diffuseTexture.wrapV=Texture.WRAP_ADDRESSMODE;
  const lamp=paint(scene,"filaments",1);
  const halo=atmosphere(scene,"glow",.85,false);
  const mist=atmosphere(scene,"smoke",.33,true);
  const contact=paint(scene,"contact",1);
  contact.diffuseTexture=bitmap(scene,96,96,(x,y)=>{
    const d=Math.hypot(x-.5,y-.5);
    return [0,0,0,213*Math.max(0,1-4*d*d)**3];
  });
  contact.diffuseTexture.hasAlpha=true;
  contact.useAlphaFromDiffuseTexture=true;
  contact.alpha=.89;
  contact.disableDepthWrite=true;
  contact.fogEnabled=false;
  return {iron,lamp,halo,mist,contact};
}
export type Palette=ReturnType<typeof palette>;
