// Sample the shipped triangle UVs, not an ideal ellipse or a list of light positions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { streetGlowMesh, streetGlowPixels, streetGlowSources } from "../client/street-glow.ts";
import { compileStreetFootprintMask, STREET_FEATURES, STREET_SURFACE_Y, STREETS } from "../shared/streets.ts";
import { groundHeight } from "../shared/terrain.ts";
import { CAD_TERRAIN_CUTOUTS } from "../shared/cad-buildings.ts";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode.ts";
import { compileTerrainCutouts, subtractTerrainTriangle } from "../shared/terrain-cutouts.ts";

const json = name => JSON.parse(readFileSync(new URL("../shared/data/" + name + ".json", import.meta.url)));
const map = json("map"), navigation = json("transit-navigation");
export const inside = compileStreetFootprintMask(map.buildings.map(b => b.points));
const sha = data => createHash("sha256").update(data).digest("hex");
const pixel = streetGlowPixels();
const bucket = (x, z) => x + 65536 * z;
const threshold = .025;
const alpha = (x, y) => pixel[4 * (Math.max(0, Math.min(127, y)) * 256 + Math.max(0, Math.min(255, x))) + 3] / 255;
function sample(u, v) {
  const x = u * 256 - .5, y = v * 128 - .5, i = Math.floor(x), j = Math.floor(y);
  const a = x - i, b = y - j;
  return .72 * ((1 - b) * ((1 - a) * alpha(i, j) + a * alpha(i + 1, j)) +
    b * ((1 - a) * alpha(i, j + 1) + a * alpha(i + 1, j + 1)));
}

function index(mesh) {
  const first = mesh.metadata.directVertices;
  const points = mesh.getVerticesData("position"), uv = mesh.getVerticesData("uv"), ids = mesh.getIndices();
  const cells = new Map(), pos = v => [points[3*v], points[3*v+1], points[3*v+2]];
  const cut = compileTerrainCutouts([...map.buildings.filter(b => b.points.some(([x,z]) =>
    x >= -190 && x <= 400 && z >= -170 && z <= 200)).map(b => ({ loops: [b.points] })), ...CAD_TERRAIN_CUTOUTS]);
  const area = t => Math.abs((t[1][0]-t[0][0])*(t[2][2]-t[0][2])-(t[2][0]-t[0][0])*(t[1][2]-t[0][2])) / 2;
  let reflected = 0, direct = 0, footprintOverlap = 0, surface = 0, maxError = 0, peak = 0;
  let directCount = 0;
  for (let k = 0; k < ids.length; k += 3) {
    const a = ids[k], b = ids[k+1], c = ids[k+2], spill = a >= first;
    assert.equal(b >= first, spill);
    assert.equal(c >= first, spill);
    if (!spill) directCount += 3;
    if (uv[a*2] + uv[b*2] + uv[c*2] > 1.5) continue;
    const tri = [pos(a), pos(b), pos(c)];
    if (spill) {
      reflected++;
      for (const [x, y, z] of tri) maxError = Math.max(maxError, Math.abs(y - groundHeight(x, z) - STREET_SURFACE_Y - .014));
      const size = area(tri);
      surface += size;
      footprintOverlap += Math.max(0, size - subtractTerrainTriangle(tri, cut).reduce((s, t) => s + area(t), 0));
      for (const v of [a,b,c]) peak = Math.max(peak, sample(uv[v*2], uv[v*2+1]));
    } else direct++;
    const [[x0,,z0],[x1,,z1],[x2,,z2]] = tri;
    const den = (z1-z2)*(x0-x2)+(x2-x1)*(z0-z2);
    if (Math.abs(den) < 1e-10) continue;
    const data = { a,b,c,x0,z0,x1,z1,x2,z2,den,spill };
    for (let x = Math.floor(Math.min(x0,x1,x2)/8); x <= Math.floor(Math.max(x0,x1,x2)/8); x++)
      for (let z = Math.floor(Math.min(z0,z1,z2)/8); z <= Math.floor(Math.max(z0,z1,z2)/8); z++) {
        const key = bucket(x,z);
        let list = cells.get(key);
        if (!list) cells.set(key, list = []);
        list.push(data);
      }
  }
  function at(x, z) {
    let transmission = 1, spill = 0;
    for (const t of cells.get(bucket(Math.floor(x/8),Math.floor(z/8))) ?? []) {
      const {a,b,c,x0,z0,x1,z1,x2,z2,den} = t;
      const s = ((z1-z2)*(x-x2)+(x2-x1)*(z-z2))/den;
      const r = ((z2-z0)*(x-x2)+(x0-x2)*(z-z2))/den;
      const q = 1 - s - r;
      if (s < -1e-8 || r < -1e-8 || q < -1e-8) continue;
      const value = sample(uv[2*a]*s+uv[2*b]*r+uv[2*c]*q, uv[2*a+1]*s+uv[2*b+1]*r+uv[2*c+1]*q);
      // The new field is a single surface including at shared edges.
      if (t.spill) spill = Math.max(spill, value);
      else transmission *= 1 - value;
    }
    return { before: 1 - transmission, after: 1 - (1 - spill) * transmission, spill };
  }
  const bytes = (data, Type) => Buffer.from(Type.from(data).buffer);
  const directDigest = sha(Buffer.concat([bytes(points.slice(0, first*3), Float32Array),
    bytes(uv.slice(0, first*2), Float32Array), bytes(ids.slice(0, directCount), Uint32Array)]));
  return { at, mesh: { directDigest, direct, reflected, directVertices: first, addedVertices: points.length/3 - first,
    surface, footprintOverlap, maxError, peak, atlas: sha(pixel) } };
}

function group() {
  return { samples: 0, before: 0, after: 0, below05Before: 0, below05After: 0, indirectOnly: 0,
    worsened: 0, worstBeforeMetres: 0, worstAfterMetres: 0 };
}
function add(r, light, gaps, metres) {
  r.samples++;
  r.below05Before += Number(light.before < .05);
  r.below05After += Number(light.after < .05);
  r.indirectOnly += Number(light.before === 0 && light.after >= threshold);
  r.worsened += Number(light.after < light.before - 1e-8);
  for (const k of ["before", "after"]) {
    const dim = light[k] < threshold;
    r[k] += Number(dim);
    gaps[k] = dim ? (gaps[k] ?? 0) + metres : 0;
  }
  r.worstBeforeMetres = Math.max(r.worstBeforeMetres, gaps.before);
  r.worstAfterMetres = Math.max(r.worstAfterMetres, gaps.after);
}

export function survey() {
  const engine = new NullEngine(), scene = new Scene(engine);
  try {
    const mesh = streetGlowMesh(scene, inside);
    const lights = index(mesh), sources = streetGlowSources(inside);
    const summary = {}, details = {};
    function trace(id, points, tags, passenger = false) {
      const gaps = {};
      for (let i=1; i<points.length; i++) {
        const [ax,az] = points[i-1], [bx,bz] = points[i];
        const distance = Math.hypot(ax-bx,az-bz), n = Math.ceil(distance);
        for (let j=0; j<n; j++) {
          const x = ax+(bx-ax)*(j+.5)/n, z = az+(bz-az)*(j+.5)/n;
          const { minX, minZ, maxX, maxZ } = STREETS.bounds;
          if (inside(x,z) || x<minX || x>maxX || z<minZ || z>maxZ) {
            for (const key of Object.keys(gaps)) delete gaps[key];
            continue;
          }
          const light = lights.at(x,z);
          const names = passenger ? ["passenger"] : ["all", "lit:" + (tags.lit ?? "unknown")];
          if (!passenger && x>=-117 && x<=327 && z>=-105 && z<=135) names.push("dorms");
          if (!passenger) for (const [name, cx, cz] of [["B3",33,77],["B6",5,-55],["B9",215,87]])
            if (Math.abs(x-cx)<=48 && Math.abs(z-cz)<=48) names.push(name);
          for (const k of Object.keys(gaps)) if (k !== "way" && !names.includes(k)) delete gaps[k];
          for (const name of names) add(summary[name] ??= group(), light, gaps[name] ??= {}, distance/n);
          if (!passenger && names.includes("dorms")) add(details[id] ??= group(), light, gaps.way ??= {}, distance/n);
          else delete gaps.way;
        }
      }
    }
    for (const f of STREET_FEATURES) if (f.kind !== "road" && !f.isArea) trace(f.id, f.points, f.tags);
    for (const f of (DORM_COPIES_ENABLED ? navigation.dormCopies : navigation).journeys) trace(f.buildingId, f.points, {}, true);
    const dark = Object.entries(details).sort((a,b) => b[1].worstAfterMetres - a[1].worstAfterMetres).slice(0, 10);
    return { copies: DORM_COPIES_ENABLED, sources: sources.length, municipal: sources.filter(s => s.id.startsWith("mhmp:")).length,
      threshold, mesh: lights.mesh, summary, dark };
  } finally { scene.dispose(); engine.dispose(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = survey(), name = result.copies ? "copies" : "native";
  const file = new URL("../docs/performance/evidence/ink-light-20261230/" + name + ".json", import.meta.url);
  const bytes = JSON.stringify(result, (k,v) => typeof v === "number" ? +v.toFixed(7) : v, 2) + "\n";
  if (process.argv.includes("--write")) writeFileSync(file, bytes, { flag: "wx" });
  if (!process.argv.includes("--preview")) assert.equal(sha(readFileSync(file)), sha(bytes));
  console.log(result.mesh, result.summary, result.dark.map(([k,t]) => [k,t.after,t.worstAfterMetres]));
}
