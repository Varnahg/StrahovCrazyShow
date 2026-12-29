import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VEHICLES } from "../shared/vehicle-models";
import type { Panels } from "./vehicle-body";

const cockpitViews=new WeakSet<TransformNode>();
export const driverHasCockpit=(root:TransformNode)=>cockpitViews.has(root);
export function noteDriverCamera(root:TransformNode,active:boolean){
  if(active)cockpitViews.add(root);
  else cockpitViews.delete(root);
}

const car=VEHICLES.roadster;
const length=car.length/2, bottom=car.clearance;
// Each mouth and its plume share an origin in the same chassis coordinates.
type Port = {x:number;y:number;z:number;direction:-1|0|1;radius:number};
const ports:Port[]=[];
for(const side of [-1,1]) {
  for(const end of [-1,1] as const) {
    ports.push({x:side*0.655,y:bottom,z:end*0.78,direction:0,radius:0.079});
    ports.push({x:side*0.552,y:0.435,z:end*length,direction:end,radius:0.085});
  }
}

export function nozzleRims(p:Panels) {
  for(const {x,y,z,direction,radius} of ports) {
    const n=direction?10:8;
    const out:[number,number,number]=[0,direction?0:-1,direction];
    const point=(i:number,r:number,depth:number):[number,number,number]=>{
      const a=i*2*Math.PI/n;
      const u=r*radius*Math.cos(a),v=r*radius*Math.sin(a);
      return direction?[x+u,y+v,z-direction*depth]:[x+u,y+depth,z+v];
    };
    for(let i=0;i<n;i++) {
      if(direction)p.face([point(i,1,0.065),point(i+1,1,0.065),point(i+1,1,0),point(i,1,0)],0x3c4956,out);
      p.face([point(i,1,0),point(i+1,1,0),point(i+1,0.78,0.004),point(i,0.78,0.004)],0xb1c3ce,out,0x44647a);
      p.face([point(i,0.78,0.004),point(i+1,0.78,0.004),point(0,0,0.006)],0x0d1523,out,0x244962);
    }
  }
}

const sides=8;
const cos=Array.from({length:sides},(_,i)=>Math.cos(i*Math.PI*2/sides));
const sin=Array.from({length:sides},(_,i)=>Math.sin(i*Math.PI*2/sides));
// Successive axial stations: distance, radius, RGB and opacity. Separate
// overlapping surfaces provide a white core and a translucent blue sheath.
const profiles=[
  [[0,0.75,0.91,1,1,1],[0.12,0.54,0.72,1,1,0.97],[0.22,0.74,0.39,0.94,1,0.87],
   [0.33,0.26,0.82,1,1,0.96],[0.53,0.65,0.22,0.75,1,0.58],[0.89,0.023,0.06,0.3,1,0]],
  [[0,0.83,0.26,0.78,1,0.64],[0.11,1.34,0.12,0.68,1,0.48],[0.27,1.08,0.18,0.36,1,0.39],
   [0.46,1.4,0.19,0.47,1,0.23],[0.68,1.06,0.16,0.32,1,0.21],[1,0.21,0.4,0.2,0.9,0]],
] as const;
const rings=profiles.reduce((sum,profile)=>sum+profile.length,0);
const vertexCount=ports.length*rings*sides;

/** One transient batch for the one Roadster. Never integrate simulation
 * or maintain a particle timer on the render path. */
export class JetExhaust {
  readonly mesh:Mesh;
  private readonly positions=new Float32Array(vertexCount*3);
  private readonly down=Vector3.Down();
  private readonly axis=Vector3.Zero();
  private readonly u=Vector3.Zero();
  private readonly v=Vector3.Zero();
  private readonly forward=new Vector3(0,0,1);
  private readonly right=new Vector3(1,0,0);

  constructor(readonly root:TransformNode) {
    const scene=root.getScene();
    const mesh=this.mesh=new Mesh("roadster:pressure-plumes",scene);
    const material=new StandardMaterial("roadster:ionised-gas",scene);
    material.disableLighting=true;
    material.emissiveColor.set(1,1,1);
    material.disableDepthWrite=true;
    material.backFaceCulling=false;
    material.alpha=0.98;
    const colors=new Float32Array(vertexCount*4);
    const normals=new Float32Array(vertexCount*3);
    const indices:number[]=[];
    let first=0;
    for(const port of ports)for(const profile of profiles) {
      for(let j=0;j<profile.length;j++){
        const [, , r,g,b,alpha]=profile[j];
        for(let i=0;i<sides;i++){
          const a=first+j*sides+i, bIndex=first+j*sides+(i+1)%sides;
          colors.set([r,g,b,alpha],a*4);
          normals[a*3+1]=1;
          if(j)indices.push(a-sides,bIndex-sides,bIndex,a-sides,bIndex,a);
        }
      }
      first+=profile.length*sides;
    }
    const data=new VertexData();
    data.positions=this.positions;
    data.indices=indices;
    data.colors=colors;
    data.normals=normals;
    data.applyToMesh(mesh,true);
    mesh.hasVertexAlpha=true;
    mesh.material=material;
    mesh.isPickable=false;
    mesh.metadata={kind:"vehicle-exhaust",entityId:root.metadata?.entityId,depthCaster:false,shadowCaster:false};
    mesh.parent=root;
    // Conservatively enclose the entire maximum vector excursion, including rolls.
    mesh.setBoundingInfo(new BoundingInfo(new Vector3(-3,-2,-5),new Vector3(3,3,5)));
    mesh.onDisposeObservable.addOnce(()=>material.dispose());
    mesh.setEnabled(false);
  }

  hide() {
    if(!this.mesh.isDisposed() && this.mesh.isEnabled(false))this.mesh.setEnabled(false);
  }

  update(thrust:number,drive:number,charge:number) {
    if(this.mesh.isDisposed())return;
    if(!(thrust>0)){this.hide();return}
    const q=this.root.rotationQuaternion;
    if(q){
      // Express world down in chassis space. Nozzle vectors remain vertical
      // when the car rotates around its longitudinal axis.
      this.down.set(-2*(q.x*q.y+q.w*q.z),2*(q.x*q.x+q.z*q.z)-1,-2*(q.y*q.z-q.w*q.x));
    } else this.down.set(0,-1,0);
    const {down,axis,u,v,positions}=this;
    const phase=charge*101;
    let at=0;
    for(const port of ports){
      const {x,y,z,direction}=port;
      const strength=direction ? Math.max(0,-direction*drive) : thrust-0.18*Math.abs(drive);
      if(!strength) {
        const end=at+3*rings*sides;
        while(at<end){positions[at++]=x;positions[at++]=y;positions[at++]=z}
        continue;
      }
      if(direction) {
        const vertical=down.z;
        axis.set(-down.x*vertical,-down.y*vertical,1-down.z*vertical);
        if(axis.lengthSquared()<0.0001)axis.copyFrom(this.forward);
        axis.normalize().scaleInPlace(direction);
      } else axis.copyFrom(down);
      Vector3.CrossToRef(axis,Math.abs(axis.x)<0.9?this.right:this.forward,u);
      u.normalize();
      Vector3.CrossToRef(axis,u,v);
      const pulse=0.95+0.05*Math.sin(phase+x*3+z);
      const extent=(direction ? direction<0?2.16:1.41 : 1.65)*strength*pulse;
      const width=port.radius*Math.sqrt(strength);
      for(const profile of profiles)for(const [fraction,radius] of profile){
        const t=fraction*extent,r=radius*width;
        const cx=x+t*axis.x,cy=y+t*axis.y,cz=z+t*axis.z;
        for(let i=0;i<sides;i++){
          const a=cos[i]*r,b=sin[i]*r;
          positions[at++]=cx+a*u.x+b*v.x;
          positions[at++]=cy+a*u.y+b*v.y;
          positions[at++]=cz+a*u.z+b*v.z;
        }
      }
    }
    this.mesh.updateVerticesData("position",positions,false);
    if(!this.mesh.isEnabled(false))this.mesh.setEnabled(true);
  }

  dispose() {
    if(!this.mesh.isDisposed())this.mesh.dispose();
  }
}
