// Offline comparison of the actual R6 opacity mask on budget crown geometry.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { budgetTreeGeometry } from "../client/tree-budget-geometry.ts";
import {
  decodeTreePrototype,
  treePrototypeFoliageRanks,
} from "../client/tree-asset-decode.ts";
import { decodeTreeClusterGeometry } from "../client/tree-cluster-geometry.ts";
import { parseTreeClusterBank } from "../shared/tree-cluster-types.ts";

const require = createRequire(import.meta.url);
const { PNG } = createRequire(require.resolve("playwright"))(
  "playwright-core/lib/utilsBundle",
);
export const sha = (data) => createHash("sha256").update(data).digest("hex");
const asset = (ref) => {
  const data = readFileSync("public" + ref.url);
  assert.equal(sha(data), ref.sha256, ref.url);
  return data;
};
const bytes = (ref) => Uint8Array.from(asset(ref)).buffer;
export const path = "client/tree-budget-geometry.ts";
export const revision = "8be315f32ebf42a4de91fe9827b91c47606e3a56";
const baseline =
  "349a322fb286b301f7f6ed097e822f83487f726017a1e8a27ff16d5465806814";
export function originalSource() {
  const base = execFileSync("git", ["show", revision + ":" + path], {
    windowsHide: true,
  });
  assert.equal(sha(base), baseline);
  return base.toString();
}
const catalogue = JSON.parse(
  asset(
    JSON.parse(
      readFileSync("shared/data/assets/tree-quarter-rollout-20261113.json"),
    ),
  ),
);
const file = catalogue.banks["r6-leaf-bank"];
const bank = parseTreeClusterBank(JSON.parse(asset(file)));
const opacity = PNG.sync.read(asset(bank.textures.opacity));
const color = PNG.sync.read(asset(bank.textures.color));
assert.deepEqual(
  [opacity.width, opacity.height, bank.alphaCutoff],
  [1024, 1024, 0.2],
);
export const bankKey = file.url + ":" + file.bytes + ":" + file.sha256;
export const ids = ["049", "054", "040"];
export function source(id) {
  const key = "catalog-ipr-crown-" + id,
    p = catalogue.prototypes[key];
  assert.equal(p.farCluster.bankId, "r6-leaf-bank");
  const parts = decodeTreePrototype(bytes(p.lods[2]), key, p, 2);
  const cluster = decodeTreeClusterGeometry(
    bytes(p.farCluster.placements),
    bank,
    {
      groupCount: p.farCluster.groupCount,
      exactRanks: treePrototypeFoliageRanks(parts),
    },
  );
  return {
    name: key + "__lod2__cluster-foliage",
    lod: 2,
    role: "foliage",
    materialKey: "LeafSet024",
    clusterKey: bankKey,
    positions: cluster.positions,
    indices: cluster.indices,
    normals: cluster.normals,
    uvs: cluster.uvs,
    colors: cluster.colors,
  };
}

const ink = (x, y) =>
  opacity.data[4 * (y * 1024 + x)] >= 255 * bank.alphaCutoff;

// Keep the full cell if even one covered texel centre falls outside the
// tightest single-card rectangle. A 0.92 factor leaves 4% on each side.
export function protectedCells() {
  const cells = [];
  for (const card of bank.prototypes.flatMap((p) => p.cards)) {
    const [x0, y1, x1, , , y0] = card.uvs.map((v) => v * 1024);
    const dx = (x1 - x0) * 0.04,
      dy = (y1 - y0) * 0.04;
    let clipped = false;
    for (let x = Math.floor(x0); x < x1 && !clipped; x++)
      for (let y = Math.floor(y0); y < y1; y++) {
        if (
          ink(x, y) &&
          (x + 0.5 < x0 + dx ||
            x + 0.5 > x1 - dx ||
            y + 0.5 < y0 + dy ||
            y + 0.5 > y1 - dy)
        ) {
          clipped = true;
          break;
        }
      }
    if (clipped) cells.push(Math.floor(y0 / 32) * 32 + Math.floor(x0 / 32));
  }
  return cells.sort((a, b) => a - b);
}

// 32px cells in the pinned 1024px atlas. Pick connected rectangles of four
// whole samples with a transparent outside rim, without resampling the assets.
export function windows() {
  const list = [];
  for (let row = 10; row < 31; row++)
    for (let col = 0; col < 31; col++) {
      const left = col * 32 + 4,
        top = row * 32 + 4;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity,
        count = 0;
      for (let y = top; y < top + 56; y++)
        for (let x = left; x < left + 56; x++)
          if (ink(x, y)) {
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
            count++;
          }
      if (minX <= left || minY <= top || maxX >= left + 55 || maxY >= top + 55)
        continue;
      const width = Math.max(50, maxX - minX + 3),
        height = Math.max(50, maxY - minY + 3);
      list.push({
        rect: [
          Math.min(minX - 1, left + 56 - width),
          Math.min(minY - 1, top + 56 - height),
          width,
          height,
        ],
        mass: count / (width * height),
      });
    }
  return list
    .sort((a, b) => b.mass - a.mass)
    .slice(0, 16)
    .map((s) => s.rect);
}

const size = 320;
function camera(part) {
  const p = part.positions,
    lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], p[i]);
    hi[i % 3] = Math.max(hi[i % 3], p[i]);
  }
  return {
    center: lo.map((x, i) => (x + hi[i]) / 2),
    extent: Math.hypot(hi[0] - lo[0], hi[2] - lo[2], hi[1] - lo[1]),
  };
}

// Perspective pinhole projections onto a common grid. This diagnostic uses
// the source alpha before mip filtering, not Babylon lighting or occlusion.
function project(part, view, angle, range, amount, zoom) {
  const cos = Math.cos(angle),
    sin = Math.sin(angle),
    p = part.positions;
  const depth = new Float32Array(size * size).fill(Infinity);
  const image = new Uint8Array(size * size * 4);
  const xy = new Float32Array(p.length),
    uv = part.uvs;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i] - view.center[0],
      y = p[i + 1] - view.center[1],
      z = p[i + 2] - view.center[2];
    const near = range + sin * x + cos * z;
    const factor = (zoom * range) / near;
    xy[i] = size / 2 + factor * (cos * x - sin * z);
    xy[i + 1] = size / 2 - y * factor;
    xy[i + 2] = 1 / near;
  }
  for (let j = 0; j < part.indices.length; j += 3) {
    const a = part.indices[j],
      b = part.indices[j + 1],
      c = part.indices[j + 2];
    if (part.colors[a * 4 + 3] > amount) continue;
    const ax = xy[a * 3],
      ay = xy[a * 3 + 1],
      bx = xy[b * 3],
      by = xy[b * 3 + 1],
      cx = xy[c * 3],
      cy = xy[c * 3 + 1];
    const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(det) < 1e-8) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
      x1 = Math.min(size, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))),
      y1 = Math.min(size, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const rx = x + 0.5 - ax,
          ry = y + 0.5 - ay;
        const r = (rx * (cy - ay) - ry * (cx - ax)) / det,
          s = (ry * (bx - ax) - rx * (by - ay)) / det;
        if (r < 0 || s < 0 || r + s > 1) continue;
        const w = (1 - r - s) * xy[a * 3 + 2],
          h = r * xy[b * 3 + 2],
          t = s * xy[c * 3 + 2];
        const z = 1 / (w + h + t),
          i = x + y * size;
        if (z >= depth[i]) continue;
        const u = Math.floor(
          (uv[a * 2] * w + uv[b * 2] * h + uv[c * 2] * t) * 1024 * z,
        );
        const v = Math.floor(
          (uv[a * 2 + 1] * w + uv[b * 2 + 1] * h + uv[c * 2 + 1] * t) *
            1024 *
            z,
        );
        const k = (u + v * 1024) * 4;
        if (opacity.data[k] < 255 * bank.alphaCutoff) continue;
        depth[i] = z;
        for (let channel = 0; channel < 3; channel++)
          image[4 * i + channel] = color.data[k + channel];
        image[4 * i + 3] = 255;
      }
  }
  return image;
}

function compare(a, b) {
  let union = 0,
    delta = 0,
    edge = 0,
    area = 0;
  for (let i = 3; i < a.length; i += 4) {
    if (a[i] || b[i]) union++;
    if (a[i] !== b[i]) delta++;
    if (a[i]) area++;
    if (i > 4 && a[i] !== a[i - 4]) edge++;
    if (i > size * 4 && a[i] !== a[i - size * 4]) edge++;
  }
  return { area, edge, union, delta };
}
const empty = () => ({ area: 0, edge: 0, union: 0, delta: 0 });
function tally(row, item) {
  for (const k of Object.keys(row)) row[k] += item[k];
}
export function inspect(transform = budgetTreeGeometry) {
  const old = Function(
    stripTypeScriptTypes(
      originalSource().replace("export function", "function"),
    ) + ";return budgetTreeGeometry",
  )();
  const rows = [];
  const panel = new PNG({ width: 4 * size, height: ids.length * size });
  for (const [row, id] of ids.entries()) {
    const model = source(id),
      a = old([model]),
      b = transform([model]);
    const view = camera(model);
    for (let k = 0; k < 3; k++) {
      for (const field of ["positions", "normals", "indices", "colors"])
        assert.deepEqual(a[k][field], b[k][field], field);
    }
    for (const amount of [1, 0.5]) {
      for (const [k, range] of [
        [2, 32],
        [1, 102],
        [0, 102],
      ]) {
        const before = empty(),
          after = empty();
        const angles = [];
        for (let turn = 0; turn < 6; turn++) {
          const angle = (turn * Math.PI) / 3,
            scale = Math.min((0.92 * size) / view.extent, 700 / range);
          const pair = [a, b].map((parts) => {
            const pic = project(parts[k], view, angle, range, amount, scale);
            const other = k
              ? project(parts[k - 1], view, angle, range, amount, scale)
              : pic;
            return { pic, metric: compare(pic, other) };
          });
          tally(before, pair[0].metric);
          tally(after, pair[1].metric);
          assert(pair.every((p) => p.metric.union > 0));
          angles.push(pair.map((p) => p.metric.delta / p.metric.union));
          if (amount === 1 && turn === 1 && k > 0)
            for (const [arm, p] of pair.entries()) {
              const image =
                k === 2
                  ? p.pic
                  : project(
                      [a, b][arm][k],
                      view,
                      angle,
                      32,
                      1,
                      Math.min((0.92 * size) / view.extent, 700 / 32),
                    );
              const column = (2 - k) * 2 + arm;
              for (let y = 0; y < size; y++)
                for (let x = 0; x < size; x++) {
                  const from = (y * size + x) * 4,
                    to =
                      ((row * size + y) * panel.width + column * size + x) * 4;
                  for (let c = 0; c < 3; c++)
                    panel.data[to + c] = image[from + 3]
                      ? image[from + c]
                      : [194, 217, 235][c];
                  panel.data[to + 3] = 255;
                }
            }
        }
        rows.push({
          id,
          lod: b[k].lod,
          amount,
          range,
          cards: b[k].indices.length / 6,
          before,
          after,
          angles,
        });
      }
    }
  }
  const totals = [];
  for (const amount of [1, 0.5])
    for (const lod of [0, 1, 2]) {
      const a = empty(),
        b = empty();
      for (const r of rows.filter(
        (r) => r.amount === amount && r.lod === lod,
      )) {
        tally(a, r.before);
        tally(b, r.after);
      }
      totals.push({
        amount,
        lod,
        area: b.area / a.area,
        edge: b.edge / a.edge,
        before: a.delta / a.union,
        after: b.delta / b.union,
        difference: b.delta / b.union - a.delta / a.union,
      });
    }
  for (const row of totals) {
    assert(Math.abs(row.area - 1) <= 0.05, "leaf area outside tolerance");
    assert(row.difference <= 0.02, "LOD change outside tolerance");
    if (row.lod < 2) assert(row.edge > 1, "no additional foliage detail");
    else assert.equal(row.edge, 1);
  }
  return { rows, totals, panel };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  if (process.argv.includes("--windows"))
    console.log(windows(), protectedCells());
  else {
    const { rows, totals, panel } = inspect();
    console.table(totals);
    const dir = new URL(
      "../docs/performance/evidence/ink-leaves-20261230/",
      import.meta.url,
    );
    const result = {
      revision,
      source: baseline,
      candidate: sha(readFileSync(path)),
      bankKey,
      protectedCells: protectedCells(),
      totals,
      rows,
    };
    if (process.argv.includes("--write")) mkdirSync(dir, { recursive: true });
    for (const [name, data] of [
      [
        "coverage.json",
        JSON.stringify(
          result,
          (_, v) => (typeof v === "number" ? +v.toFixed(6) : v),
          2,
        ) + "\n",
      ],
      ["masks.png", PNG.sync.write(panel)],
    ]) {
      if (process.argv.includes("--write"))
        writeFileSync(new URL(name, dir), data);
      else assert.equal(sha(readFileSync(new URL(name, dir))), sha(data));
    }
  }
}
