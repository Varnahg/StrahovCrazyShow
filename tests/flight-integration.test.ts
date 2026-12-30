import assert from "node:assert/strict";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { architectureEdges } from "../client/architecture-reality";
import { blockSixTemplate, dormitoryWalls } from "../client/block-six-template";
import { HorizonAtlas } from "../client/clear-horizon";
import { createDistantBuildings, hideRacePassage } from "../client/distant-buildings";
import { BUILDINGS, buildingArchitecture } from "../shared/world";
import { entryForFacade } from "../shared/landmark-reality";
import { buildingBaseHeight } from "../shared/terrain";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode";

test("let zachová terén i okraj cesty, přidá střechy a naváže na stejné výplně B6", t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,"location");
  const engine = new NullEngine();
  Object.defineProperty(engine,"isWebGPU",{value:true,configurable:true});
  const scene = new Scene(engine);
  const camera = new FreeCamera("follow",new Vector3(-90,75,61),scene);
  scene.activeCamera=camera;
  t.after(() => {
    scene.dispose();
    engine.dispose();
    if (descriptor) Object.defineProperty(globalThis,"location",descriptor);
    else Reflect.deleteProperty(globalThis,"location");
  });
  const layer = (url: string) => {
    Object.defineProperty(globalThis,"location",{value:new URL(url),configurable:true});
    scene.fogEnd=50;
    camera.maxZ=54;
    return createDistantBuildings(scene,camera);
  };
  const old=layer("http://localhost/?longSight=1&horizonLod=1&clearHorizon=1&speed60=1&horizonClip=1");
  let pixels: Uint8Array | undefined;
  const original=HorizonAtlas.prototype.texture;
  t.mock.method(HorizonAtlas.prototype,"texture",function(this:HorizonAtlas,scene:Scene) {
    pixels=this.pixels;
    return original.call(this,scene);
  });
  // Public views do not accept local scene comparison options.
  const mesh=layer("https://strahov.reomnik.com/?sceneInstances=trees");
  assert(pixels);
  assert(!old.metadata.flightSurfaces);
  assert(mesh.metadata.flightSurfaces);
  assert.equal(mesh.subMeshes.length,1);
  assert.equal(camera.maxZ,92);
  assert.deepEqual(mesh.getIndices(),old.getIndices());
  for (const kind of [VertexBuffer.PositionKind,VertexBuffer.UVKind,"shellBound"])
    assert.deepEqual(mesh.getVerticesData(kind),old.getVerticesData(kind));
  const map=mesh.getVerticesData(VertexBuffer.UV2Kind)!;
  const reference=old.getVerticesData(VertexBuffer.UV2Kind)!;
  const tags=mesh.getVerticesData(VertexBuffer.UVKind)!;
  const pos=mesh.getVerticesData(VertexBuffer.PositionKind)!;
  assert.equal(map.length,2*mesh.getTotalVertices());
  let roofs=0;
  const walls=new Map<string,number>();
  // B7 and an adjacent roof share two horizontal edges at different heights.
  const point=(x:number,z:number) => x.toFixed(3)+","+z.toFixed(3);
  const side=(a: string,b: string,top: number) => a+"/"+b+"/"+top.toFixed(3);
  for(let i=0;i<mesh.getTotalVertices();i++) {
    const [u,v]=[map[i*2],map[i*2+1]];
    assert(u>=0&&u<=1&&v>=0&&v<=1);
    if(tags[i*2]<0) {
      assert.equal(u,reference[2*i]);
      assert.equal(v,reference[2*i+1]);
    } else if (v>0 && v<.625) {
      assert.equal(tags[2*i+1],1);
      assert(Math.abs(tags[2*i]-.26)<1e-6);
      roofs++;
    } else if(i+3<mesh.getTotalVertices() && tags[2*i+1]===0 && tags[2*i+3]===0 &&
        tags[2*i+5]===1 && tags[2*i+7]===1) {
      walls.set(side(point(pos[3*i],pos[3*i+2]),point(pos[3*i+3],pos[3*i+5]),pos[3*i+10]),i);
    }
  }
  assert(roofs>100);
  if (!DORM_COPIES_ENABLED) {
    const template=blockSixTemplate();
    let blocks=0;
    for(const building of BUILDINGS) {
      const n=buildingArchitecture(building)?.block;
      if(!n || n<2 || n>10 || n===6) continue;
      const edges=architectureEdges(building.points);
      const elevation=buildingBaseHeight(building.points)+building.height;
      const plan=dormitoryWalls(template,edges,edges.findIndex(e=>entryForFacade(building.id,e.a,e.b)));
      assert(plan);
      let matched=0;
      for(const {edge,face,from,to,start,end} of plan.walls) {
        if (!face) continue;
        const i=walls.get(side(point(...edge.a),point(...edge.b),elevation));
        assert(i!==undefined,building.id+"/"+face);
        const j=i*2;
        const top=map[j+7], floor=map[j+1];
        const high=pos[3*i+10], low=pos[3*i+1];
        assert(top>.625 && floor>.625 && top>floor,
          JSON.stringify({block:n,face,from,to,i,uv:Array.from(map.slice(j,j+8)),low,high}));
        for(const pane of template[face].panes) {
          const center=(pane.left+pane.right)/2;
          if(center<from || center>=to)continue;
          const part=(start+(center-from)*(end-start)/(to-from))/edge.length;
          const column=map[j]+(map[j+2]-map[j])*part;
          const row=top-((18-(pane.head+pane.sill)/2)/(high-low))*(top-floor);
          assert.equal(pixels[Math.floor(row*2048)*2048+Math.floor(column*2048)],255,
            "chybí okno B"+n+"/"+face);
          matched++;
        }
      }
      assert(matched>100);
      blocks++;
    }
    assert.equal(blocks,8);
    assert.equal(mesh.metadata.dormPanels,10);
    for (const mode of ["trees","off"]) {
      const separate=layer("http://127.0.0.1/?sceneInstances="+mode);
      assert(separate.metadata.flightSurfaces);
      assert.equal(separate.metadata.dormPanels,undefined);
      assert.deepEqual(separate.getIndices(),mesh.getIndices());
      separate.dispose();
    }
  } else {
    // In the full geometry mode CAD itself supplies the window locations.
    assert.equal(mesh.metadata.dormPanels,undefined);
  }
  const total=mesh.getTotalIndices();
  const restore=hideRacePassage(scene);
  assert(mesh.subMeshes[0].indexCount<total);
  restore();
  assert.equal(mesh.subMeshes[0].indexCount,total);
});
