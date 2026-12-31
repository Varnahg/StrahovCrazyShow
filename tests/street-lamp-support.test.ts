import assert from "node:assert/strict";
import test from "node:test";
import { municipalLampGeometry } from "../client/street-lamp-support";
import { streetGlowSources } from "../client/street-glow";
import { CAD_TERRAIN_CUTOUTS } from "../shared/cad-buildings";
import { compileStreetFootprintMask, LAMP_PLACEMENTS, STREET_COLLISIONS } from "../shared/streets";
import { groundHeight, type GroundPoint } from "../shared/terrain";
import rawMap from "../shared/data/map.json";

const footprints = rawMap.buildings.map(b => b.points as GroundPoint[]);
const source = streetGlowSources(compileStreetFootprintMask(footprints));
const shape = municipalLampGeometry(source);
const close = (a:number,b:number) => assert.ok(Math.abs(a-b)<1e-8,`${a} vs ${b}`);

test("the 275 supplementary locations own exactly one body and lens in the same spatial cell",()=>{
  const {lamps,body,lens}=shape;
  assert.equal(lamps.length,275);
  assert.equal(LAMP_PLACEMENTS.length,38);
  assert.equal(STREET_COLLISIONS.length,76);
  const all=[...lamps,...LAMP_PLACEMENTS].map(l=>l.id);
  assert.deepEqual(all.sort(),source.map(l=>l.id).sort());
  assert.equal(new Set(all).size,313);
  assert.equal(body.ranges.length,22);
  assert.deepEqual(body.ranges.map(n=>n/120),lens.ranges.map(n=>n/24));
  assert.equal(body.positions.length,lamps.length*3*30);
  assert.equal(lens.positions.length,lamps.length*3*9);
  assert.equal(body.indices.length+lens.indices.length,lamps.length*48*3);
  for (const [k,p] of lamps.entries()) {
    const b=k*90,g=k*27;
    for (let ring=0;ring<4;ring++) {
      const start=b+15*ring;
      const average=(axis:number)=>[0,1,2,3,4].reduce((s,i)=>s+body.positions[start+i*3+axis],0)/5;
      close(average(0),ring===3?p.lampX:p.x);
      close(average(2),ring===3?p.lampZ:p.z);
      if (ring>=2) close(average(1),p.lampY+.095);
    }
    // At every edge of the foot the buried portion reaches below the real
    // sloped ground and the upper collar is clear of the surface.
    for(let i=0;i<5;i++){
      const a=b+i*3, end=a+15;
      assert.ok(body.positions[a+1]<groundHeight(body.positions[a],body.positions[a+2]));
      assert.ok(body.positions[end+1]>groundHeight(body.positions[end],body.positions[end+2]));
    }
    assert.deepEqual(body.positions.slice(b+60,b+84),lens.positions.slice(g,g+24));
    close(lens.positions[g+24],p.lampX);
    close(lens.positions[g+26],p.lampZ);
    assert.ok(lens.positions[g+25]<p.lampY&&lens.positions[g+1]>p.lampY);
    assert.ok(Math.hypot(p.lampX-p.x,p.lampZ-p.z)>.48);
  }
});

test("lamp triangles are finite, connected within a single fixture, oriented and outside all buildings",()=>{
  const rings=[...footprints,...CAD_TERRAIN_CUTOUTS.flatMap(b=>b.loops)];
  const inside=compileStreetFootprintMask(rings);
  for (const surface of [shape.body,shape.lens]) {
    const {indices,positions:p}=surface;
    const points=surface===shape.body?30:9, faces=surface===shape.body?40:8;
    assert.ok(p.every(Number.isFinite));
    for(let i=0;i<p.length;i+=3) assert.ok(!inside(p[i],p[i+2]));
    for(let i=0;i<indices.length;i+=3){
      const model=Math.floor(i/(3*faces));
      const [a,b,c]=indices.slice(i,i+3);
      for (const v of [a,b,c])assert.equal(Math.floor(v/points),model);
      const u=(k:number)=>p[3*b+k]-p[3*a+k],v=(k:number)=>p[3*c+k]-p[3*a+k];
      const normal=[u(1)*v(2)-v(1)*u(2),u(2)*v(0)-v(2)*u(0),u(0)*v(1)-v(0)*u(1)];
      assert.ok(Math.hypot(...normal)>1e-6);
      if(surface===shape.lens)assert.ok(normal[1]<0);
      else if(i/3%faces>=30)assert.ok(normal[1]>0);
    }
  }
  // Prove clearance of the complete swept footprint, not just vertices.
  // Every XZ point is within 0.39 m of the segment from base to lens.
  const walls=rings.flatMap(ring=>ring.map(([x,z],i)=>{
    const [ex,ez]=ring[(i+1)%ring.length],dx=ex-x,dz=ez-z;
    return {x,z,dx,dz,length:dx*dx+dz*dz};
  }));
  for (const p of shape.lamps) {
    for(let i=0;i<=4;i++) {
      const x=p.x+(p.lampX-p.x)*i/4,z=p.z+(p.lampZ-p.z)*i/4;
      assert.ok(!inside(x,z));
      for(const w of walls) {
        const u=Math.max(0,Math.min(1,((x-w.x)*w.dx+(z-w.z)*w.dz)/(w.length||1)));
        // Adjacent samples at most 0.20 m apart. Include a further 0.10 m
        // in the radius so the discs cover every point between them.
        assert.ok((x-w.x-u*w.dx)**2+(z-w.z-u*w.dz)**2>.49**2,p.id);
      }
    }
  }
});
