import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { TERRAIN, groundHeight, REALITY_GROUND } from "../shared/terrain";
import { STREET_SURFACES } from "../shared/streets";
import { TREES, TERRAIN_COVERAGE } from "../shared/world";
import relief from "../shared/data/clearview-relief.json";
import { createDistantBuildings, distantGeometry } from "../client/distant-buildings";
import { CLEAR_BLEND, HorizonAtlas, WORLD_EXTENT } from "../client/clear-horizon";
import { blockSixTemplate, type Elevation } from "../client/block-six-template";

test("dormitory spans share all ten B6 panels without moving original CAD panes", () => {
  const atlas = new HorizonAtlas(), template = blockSixTemplate();
  distantGeometry(atlas);
  const original = atlas.pixels.slice(), stats = {...atlas.stats};
  const faces = Object.keys(template) as Elevation[];
  function draw(face: Elevation, from: number, to: number) {
    const start = atlas.uvs.length;
    atlas.dormWall(face, template[face], from, to, -3, -4.25);
    const uv = atlas.uvs.slice(start);
    assert.equal(uv.length, 8);
    assert(uv.every(n => n >= 0 && n <= 1));
    assert.equal(uv[0],uv[6]);
    assert.equal(uv[2],uv[4]);
    assert.equal(uv[5],uv[7]);
    assert(Math.abs((uv[2]-uv[0])*2048 - (to-from)*7) < 1e-8);
    assert.equal((uv[7]-uv[1])*2048,21*7);
    assert.equal((uv[5]-uv[3])*2048,22.25*7);
    return uv;
  }
  for (const face of faces) {
    const {width,panes} = template[face];
    const left = draw(face,0,width/3), right = draw(face,width/3,width);
    assert.equal(left[2],right[0]);
    for (const pane of panes) {
      const x=Math.floor(left[0]*2048 + 7*(pane.left+pane.right)/2);
      const y=Math.floor(left[7]*2048 + 7*((pane.sill+pane.head)/2-18));
      assert.equal(atlas.pixels[y*2048+x],255,face);
    }
    assert.equal(atlas.pixels[Math.floor(left[1]*2048)*2048+Math.floor(left[0]*2048)],0);
    assert.deepEqual(draw(face,0,width/3),left);
  }
  assert.deepEqual(atlas.dormStats,{panels:10,windows:371});
  assert.deepEqual(atlas.stats,stats);
  const stop = original.lastIndexOf(255);
  assert.deepEqual(atlas.pixels.subarray(0,stop+1),original.subarray(0,stop+1));
  assert(atlas.pixels.subarray(stop+1).some(n=>n===255));
  const reverse = new HorizonAtlas();
  for (const face of faces) reverse.dormWall(face,template[face],0,template[face].width,-3,-4.25);
  reverse.uvs.length=0;
  distantGeometry(reverse);
  assert.deepEqual(reverse.pixels,atlas.pixels);
});

test("the one clear-view layer follows DMR to the boundary, reuses CAD, includes real streets and tree roots",()=>{
  const atlas=new HorizonAtlas();
  const data=distantGeometry(atlas);
  const {positions:p,uvs:uv,uvs2:map,indices}=data;
  assert(p && uv && map && indices);
  assert.equal(p.length/3,uv.length/2);
  assert.equal(map.length,uv.length);
  assert([...p,...uv,...map].every(Number.isFinite));
  assert(map.every(n=>n>=0&&n<=1));
  assert(indices.every(i=>i>=0 && i<p.length/3 && Number.isInteger(i)));
  assert.equal(indices.length%3,0);
  assert(indices.length/3-atlas.stats.reliefTriangles<35000);
  assert(indices.length/3+412437-7652<500000,"preserve the scene budget at the heaviest B5 view");
  assert.equal(atlas.stats.roads,STREET_SURFACES.reduce((n,x)=>n+x.polygons.length,0)+
    REALITY_GROUND.surfaces.reduce((n,s)=>n+s.fills.length,0));
  assert(atlas.stats.panels>10 && atlas.stats.windows>500);
  assert(atlas.pixels.subarray(0,1360*2048).some(t=>t===255));
  assert(atlas.pixels.subarray(1360*2048).some(t=>t===255));
  assert.equal(atlas.stats.trees,TREES.length);
  let ground=0,stems=0;
  const {minX,maxX,minZ,maxZ}=TERRAIN.grid;
  for(let i=0;i<uv.length/2;i++) {
    if(uv[i*2]===-1){
      ground++;
      const x:number=p[i*3],z:number=p[i*3+2];
      assert(x>=minX&&x<=maxX&&z>=minZ&&z<=maxZ);
      assert.equal(p[i*3+1],groundHeight(x,z));
      assert.equal(map[2*i]*2048,8+2*(x-minX));
      assert.equal(map[2*i+1]*2048,8+2*(z-minZ));
    }else if(uv[i*2]===-2){
      if(stems%8===0){
        const tree=TREES[stems/8];
        const pts=[i,i+1,i+2,i+3];
        const avg=(j:number)=>pts.reduce((n,k)=>n+p[k*3+j],0)/4;
        assert(Math.abs(avg(0)-tree.x)<1e-6&&Math.abs(avg(2)-tree.z)<1e-6);
        assert(Math.abs(avg(1)-groundHeight(tree.x,tree.z)+.7)<1e-6);
      }
      stems++;
    }
  }
  assert.equal(stems,TREES.length*8);
  assert.equal(ground,(Math.ceil((maxX-minX)/8)+1)*(Math.ceil((maxZ-minZ)/8)+1));
  assert(WORLD_EXTENT>Math.hypot(maxX-minX,maxZ-minZ));
});

test("explicit legacy clear profiles remain local and preserve near camera and shadow state",t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"location");
  t.after(()=>saved?Object.defineProperty(globalThis,"location",saved):Reflect.deleteProperty(globalThis,"location"));
  for(const [url,active] of [
    ["http://localhost/?speed60=1&longSight=1&horizonLod=1&clearHorizon=1",true],
    ["http://127.0.0.1/?speed60=1&longSight=1&horizonLod=1&clearHorizon=1&clearHorizon=1",false],
    ["http://127.0.0.1/?longSight=1&horizonLod=1&clearHorizon=1",false],
    ["https://strahov.reomnik.com/?speed60=1&longSight=1&horizonLod=1&clearHorizon=1",false]
  ] as const){
    const engine=new NullEngine(),scene=new Scene(engine);
    try {
      Object.defineProperty(globalThis,"location",{configurable:true,value:new URL(url)});
      scene.fogStart=28;scene.fogEnd=50;
      const eye=new FreeCamera("follow",new Vector3(3,5,7),scene);
      eye.maxZ=54;eye.minZ=.08;
      const mesh=createDistantBuildings(scene,eye);
      assert.equal(mesh.metadata.clearHorizon!==undefined,active);
      assert.equal(mesh.isVerticesDataPresent(VertexBuffer.UV2Kind),active);
      assert.equal(mesh.isPickable,false);
      assert.equal(mesh.subMeshes.length,1);
      assert.equal(mesh.metadata.shadowCaster,false);
      assert.equal(mesh.metadata.depthCaster,false);
      if(!active)continue;
      assert.deepEqual(eye.position.asArray(),[3,5,7]);
      assert.equal(eye.minZ,.08);assert.equal(eye.maxZ,92);
      assert(scene.fogStart>eye.maxZ*2 && scene.fogEnd>scene.fogStart);
      const mat=mesh.material;
      assert(mat instanceof ShaderMaterial);
      const maps=mat.getActiveTextures().filter(t=>t.name==="mapped streets and CAD windows");
      assert.equal(maps.length,1);
      assert.equal(maps[0].getInternalTexture()?.type,Constants.TEXTURETYPE_UNSIGNED_BYTE);
      let disposed=0;
      maps[0].onDisposeObservable.add(()=>disposed++);
      mesh.dispose();
      assert.equal(disposed,1);
    } finally {scene.dispose();engine.dispose();}
  }
});

test("the playable boundary is copied exactly, with no synthetic height in any outer ring",()=>{
  assert.equal(relief.sha256,"4f788659d9b9a11f42d8d51ec26575ab8868edd940df44b12d534c60556cd814");
  assert(Math.abs(relief.reference-TERRAIN.reference.absoluteHeight)<.3);
  const atlas=new HorizonAtlas();
  const {positions:p,uvs:uv}=distantGeometry(atlas);
  assert(p&&uv);
  const edge=TERRAIN_COVERAGE;
  const count=2*((edge.maxX-edge.minX)+(edge.maxZ-edge.minZ))/4;
  const first=uv.findIndex(n=>n===-7)/2;
  assert(first>0);
  for(let i=0;i<count;i++){
    const k=3*(first+i);
    const x:number=p[k],z:number=p[k+2];
    assert(x===edge.minX || x===edge.maxX || z===edge.minZ || z===edge.maxZ);
    assert.equal(p[k+1],groundHeight(x,z));
  }
  const rim=uv.findIndex(n=>n===-6)/2;
  assert.equal(rim,first+count+408);
  const sampled=relief.packed.map(x=>Buffer.from(x,"base64"));
  for(let j=0;j<408;j++){
    const a=3*(rim+j);
    assert.equal(p[a+1],groundHeight(p[a],p[a+2]));
    for(let i=0;i<sampled.length;i++){
      const k=a+(i+1)*408*3;
      assert.equal(p[k+1],sampled[i].readUInt16LE(2*j)*.1-TERRAIN.reference.absoluteHeight);
      assert(p[k] < TERRAIN.grid.minX || p[k]>TERRAIN.grid.maxX ||
        p[k+2]<TERRAIN.grid.minZ || p[k+2]>TERRAIN.grid.maxZ);
    }
  }
  assert.equal(atlas.stats.reliefTriangles,count+408+2*408*relief.distances.length);
});

test("every handoff preserves depth order from foreground to the last DMR corner",()=>{
  for(let u=0;u<=1;u+=.05){
    const start=CLEAR_BLEND.start+u*(CLEAR_BLEND.end-CLEAR_BLEND.start);
    let last=start;
    for(let d=start+.125;d<WORLD_EXTENT+10;d+=.125){
      const radius=start+(92-.25-start)*(d-start)/(d-start+92);
      assert(radius>last&&radius<d&&radius<92);
      last=radius;
    }
  }
});
