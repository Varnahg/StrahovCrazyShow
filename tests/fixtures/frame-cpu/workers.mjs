// An optimistic lower-cost transfer experiment. Positions are already in each
// dedicated worker. Only the current planes or light and the result travel.
export function classify(xyzr,query,flags) {
  for (let i=0,k=0;i<xyzr.length;i+=4,k++) {
    const x=xyzr[i],y=xyzr[i+1],z=xyzr[i+2],r=xyzr[i+3];
    if (query.length===4) {
      const dx=x-query[0],dy=y-query[1],dz=z-query[2],reach=query[3]+r;
      flags[k]=dx*dx+dy*dy+dz*dz<reach*reach ? 1 : 0;
    } else {
      let inside=1;
      for(let j=0;j<24;j+=4) {
        if (x*query[j]+y*query[j+1]+z*query[j+2]+query[j+3]<=-r) {inside=0; break;}
      }
      flags[k]=inside;
    }
  }
}

export function workerProgram() {
  let xyzr;
  self.onmessage=({data})=>{
    if (data.init) {
      xyzr=data.init;
      self.postMessage(true);
      return;
    }
    const {query,flags}=data;
    classify(xyzr,query,flags);
    self.postMessage(flags,[flags.buffer]);
  };
}

export async function workerStudy(scene) {
  const view=scene.getActiveMeshCandidates();
  const camera=view.data.slice(0,view.length);
  const lamp=scene.lights.find(l=>l.name==="shared car · simulated low beam");
  const casters=scene.meshes.filter(m=>!m.isDisposed() && m.getTotalVertices() && m.metadata?.depthCaster!==false &&
    m.metadata?.shadowCaster!==false && !m.infiniteDistance);
  const position=lamp.position, reach=lamp.range+4;
  const queries={
    frustum:scene.frustumPlanes.flatMap(p=>[p.normal.x,p.normal.y,p.normal.z,p.d]),
    light:[position.x,position.y,position.z,reach],
  };
  if (!crossOriginIsolated || queries.frustum.length!==24) throw Error("Unexpected worker fixture");
  const url=URL.createObjectURL(new Blob([classify.toString(),"\n(",workerProgram.toString(),")()"],{type:"text/javascript"}));
  const results=[];
  try {
    for (const [kind,list] of [["frustum",camera],["light",casters]]) {
      const query=queries[kind];
      const input=new Float64Array(list.length*4);
      const pack=()=>{
        let i=0;
        for (const m of list) {
          const s=m.getBoundingInfo().boundingSphere;
          input[i++]=s.centerWorld.x;
          input[i++]=s.centerWorld.y;
          input[i++]=s.centerWorld.z;
          input[i++]=s.radiusWorld;
        }
      };
      const packing=[];
      for(let i=-16;i<64;i++) {
        const start=performance.now();
        pack();
        if(i>=0) packing.push(performance.now()-start);
      }
      if (!input.every(Number.isFinite)) throw Error("Nonfinite sphere");
      const expected=Uint8Array.from(list,m=>{
        const s=m.getBoundingInfo().boundingSphere;
        if(kind==="frustum") return Number(s.isInFrustum(scene.frustumPlanes));
        const radius=reach+s.radiusWorld;
        return Number(s.centerWorld.subtract(position).lengthSquared()<radius*radius);
      });
      const chunks=[];
      for (const count of [0,1,2,4,4,2,1,0]) {
        const pool=[];
        const local=new Uint8Array(list.length);
        const send=(w,msg,buffer)=>new Promise((resolve,reject)=>{
          w.onmessage=e=>resolve(e.data);
          w.onerror=e=>reject(Error(e.message));
          w.onmessageerror=()=>reject(Error("Worker decode failed"));
          w.postMessage(msg,[buffer]);
        });
        const started=performance.now();
        try {
          const init=[];
          for (let j=0;j<count;j++) {
            const start=Math.floor(j*list.length/count),end=Math.floor((j+1)*list.length/count);
            const worker=new Worker(url);
            pool.push({worker,flags:new Uint8Array(end-start)});
            const part=input.slice(4*start,4*end);
            init.push(send(worker,{init:part},part.buffer));
          }
          await Promise.all(init);
          const startup=performance.now()-started;
          const values=[];
          for(let i=-32;i<128;i++) {
            const start=performance.now();
            if(count===0) classify(input,query,local);
            else await Promise.all(pool.map(async p=>{
              p.flags=await send(p.worker,{flags:p.flags,query},p.flags.buffer);
            }));
            const duration=performance.now()-start;
            if(i>=0) values.push(duration);
            let k=0;
            for (const data of count ? pool.map(p=>p.flags) : [local]) {
              for (const v of data) if (v!==expected[k++]) throw Error("Worker result mismatch");
            }
            if(k!==list.length) throw Error("Missing worker result");
          }
          chunks.push({count,startup,values});
        } finally { for (const p of pool) p.worker.terminate(); }
      }
      results.push({kind,count:list.length,bytes:input.byteLength,selected:expected.reduce((a,b)=>a+b,0),packing,chunks});
    }
  } finally { URL.revokeObjectURL(url); }
  return results;
}
