import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import {
  CLEAR_BLEND,
  HorizonAtlas,
  clearFragment,
  flightFragment,
} from "../client/clear-horizon";
import { flightPixels, groundSpans } from "../client/flight-atlas";
import {
  FLIGHT_HEIGHT,
  MAP_WIDTH,
  mapX,
  mapZ,
} from "../client/flight-surfaces";
import { CROSSING_MARKINGS } from "../shared/streets";
import { REALITY_GROUND, TERRAIN } from "../shared/terrain";
import { LANDCOVER } from "../shared/vegetation";

const hash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const atlas = new HorizonAtlas();
const original = hash(atlas.pixels);
const pixels = flightPixels(atlas.pixels);
const index = (x: number, z: number) =>
  Math.floor(mapZ(z)) * MAP_WIDTH + Math.floor(mapX(x));
const rgb = (x: number, z: number) =>
  pixels.slice(4 * index(x, z), 4 * index(x, z) + 3);
function bright(x: number, z: number, range = 1) {
  let high = 0;
  for (let ix = -range; ix <= range; ix++)
    for (let iz = -range; iz <= range; iz++) {
      const [r, g, b] = rgb(x + ix / 2, z + iz / 2);
      high = Math.max(high, Math.min(r, g, b));
    }
  return high;
}

test("the complete DMR has half-metre detail with no empty border or repeating lawn tile", () => {
  assert.equal(hash(atlas.pixels), original);
  assert.equal(pixels.byteLength, 11010048);
  assert.throws(() => flightPixels(new Uint8Array(8)));
  const { minX, maxX, minZ, maxZ } = TERRAIN.grid;
  const distinct = new Set<number>();
  for (let x = minX; x <= maxX; x += 10)
    for (let z = minZ; z <= maxZ; z += 9) {
      const k = 4 * index(x, z);
      assert(pixels[k] && pixels[k + 1] && pixels[k + 2]);
      distinct.add(pixels[k] * 65536 + pixels[k + 1] * 256 + pixels[k + 2]);
    }
  assert(distinct.size > 500);
  const square = (x: number, z: number) => {
    const k = 4 * index(x, z);
    return hash(pixels.slice(k, k + 128));
  };
  assert.equal(
    new Set([0, 16, 32, 48, 64].map((offset) => square(248 + offset, 225)))
      .size,
    5,
  );
  assert.equal(CLEAR_BLEND.start, 68);
  assert.equal(CLEAR_BLEND.end, 87);
});

test("half-open spans preserve polygon holes and clip outside the atlas", () => {
  const offsets = new Set<number>();
  groundSpans(
    [
      [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
      [
        [1, 1],
        [1, 3],
        [3, 3],
        [3, 1],
      ],
    ],
    (start, end) => {
      for (let k = start; k < end; k++) offsets.add(k);
    },
  );
  assert.equal(offsets.size, 48);
  assert(offsets.has(index(0.25, 0.25)));
  assert(!offsets.has(index(2, 2)));
  groundSpans(
    [
      [
        [-600, -500],
        [-600, 20],
        [-555, 20],
      ],
    ],
    () => assert.fail("out of range"),
  );
});

test("stadium markings follow the eight individual mapped pitch axes", () => {
  // At 2 texels/m the same line can straddle two rows. Integrate across
  // its expected location against the turf on both sides, rather than
  // requiring a single saturated texel even on the darker artificial pitch.
  function stripe(x: number, z: number) {
    const sample = (row: number) => Math.min(...rgb(x, z + row * 0.5));
    const background = (sample(-4) + sample(-3) + sample(3) + sample(4)) / 4;
    return sample(-1) + sample(0) + sample(1) - 3 * background;
  }
  const rows = LANDCOVER.areas.filter(
    (a) => a.osmId === "4815564" || /^47813428[2-8]$/.test(a.osmId),
  );
  assert.equal(rows.length, 8);
  for (const area of rows) {
    const [a, b, , c] = area.points;
    const x = (b[0] + c[0]) / 2,
      z = (b[1] + c[1]) / 2;
    const radius = area.osmId === "4815564" ? 6 : 9.15;
    const length = Math.hypot(c[0] - a[0], c[1] - a[1]);
    assert(stripe(x, z) > 52, area.osmId + " halfway");
    assert(
      stripe(
        x + (radius * (c[0] - a[0])) / length,
        z + (radius * (c[1] - a[1])) / length,
      ) > 52,
      area.osmId + " circle",
    );
    const [r, g] = rgb(x + 3, z + 4);
    assert(g > r, area.osmId + " turf");
  }
  const [r, g, b] = rgb(0, 0);
  assert(b > g && g > r, "blue court insert");
});

test("crossings, central parking rows and lettering use the actual paved positions", () => {
  for (const c of CROSSING_MARKINGS) assert(bright(c.x, c.z, 3) > 130, c.id);
  let marked = 0;
  for (const {
    points: [a, b],
  } of REALITY_GROUND.paintLines) {
    const x = (a[0] + b[0]) / 2,
      z = (a[1] + b[1]) / 2;
    if (bright(x, z) > 110) marked++;
  }
  assert.equal(REALITY_GROUND.paintLines.length, 73);
  assert(marked >= 70);
  assert(bright(96, 0, 4) > 190);
  assert(bright(101, 12, 2) < 130);
});

test("roof coordinates preserve physical lengths, outline and the linear texture lifecycle", (t) => {
  const layer = new HorizonAtlas();
  const loop: [
    [number, number],
    [number, number],
    [number, number],
    [number, number],
  ] = [
    [0, 0],
    [12, 16],
    [8, 19],
    [-4, 3],
  ];
  layer.roof(loop);
  const uv = layer.uvs;
  assert.equal(uv.length, 8);
  assert(uv.every((x) => x > 0 && x < 0.625));
  assert(Math.abs(uv[1] - uv[3]) < 1e-8);
  assert(Math.abs((uv[2] - uv[0]) * 2048 - 20) < 1e-8);
  assert(Math.abs((uv[5] - uv[3]) * 2048 - 5) < 1e-8);
  const engine = new NullEngine(),
    scene = new Scene(engine);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });
  const detail = layer.flightTexture(scene);
  const internal = detail.getInternalTexture()!;
  assert.equal(internal.width, MAP_WIDTH);
  assert.equal(internal.height, FLIGHT_HEIGHT);
  assert.equal(detail.noMipmap, false);
  assert.equal(detail.samplingMode, Texture.TRILINEAR_SAMPLINGMODE);
  assert.equal(detail.anisotropicFilteringLevel, 4);
  assert.equal(detail.gammaSpace, false);
  assert.equal(detail.wrapU, Texture.CLAMP_ADDRESSMODE);
  assert.equal(detail.wrapV, Texture.CLAMP_ADDRESSMODE);
  const raw = internal._bufferView;
  assert(raw instanceof Uint8Array);
  const rim = 4 * index(6, 8),
    centre = 4 * index(4, 9.5);
  assert(raw[rim + 3] < pixels[rim + 3]);
  assert.equal(raw[centre + 3], pixels[centre + 3]);
  assert.deepEqual(raw.slice(rim, rim + 3), pixels.slice(rim, rim + 3));
  assert.equal(hash(layer.pixels), original);
  detail.dispose();
  assert(!scene.textures.includes(detail));
});

test("flight WGSL keeps the historical mask, fixed depth and fog, gradients before discard", () => {
  assert.equal(
    hash(clearFragment),
    "3f4cc921058a6c28c2b02002737ffdbcf20934f2d9c763a632a02885ac63547f",
  );
  // Keep the entire old projection, handoff, terrain and building shader
  // pinned even though bare trees now draw actual wood instead of holes.
  const previous = clearFragment.replace(/    let wood = u > -2\.5[\s\S]*?,wood\) \* v;/,
    `    if (u < -4.5 && hole > .18) { discard; }
    if (u > -3.5 && u < -2.5 && hole > .85) { discard; }
    tint = select(vec3f(.21,.32,.20),vec3f(.29,.215,.16),u > -2.5 || u < -4.5) * v;`);
  assert.equal(
    hash(previous),
    "32a2af17879ca39480199998aff5ef93d336d744a68242613e6d275094bce0b9",
  );
  for (const haze of [false, true]) {
    const source = flightFragment(haze);
    assert.equal(source.match(/textureSample\(/g)?.length, 2);
    assert(
      source.includes(
        "textureSample(campusMap,campusMapSampler,fragmentInputs.mapUV)",
      ),
    );
    assert(
      source.includes("textureSample(flightMap,flightMapSampler,fieldUV)"),
    );
    assert(source.indexOf("fwidth(roofMetres)") < source.indexOf("discard;"));
    assert.equal(source.includes("opticalDistance"), haze);
    assert.equal(
      source.match(
        /if \(\(d <= handoff[\s\S]*?fragDepth = clip.z \/ clip.w;/,
      )?.[0],
      clearFragment.match(
        /if \(\(d <= handoff[\s\S]*?fragDepth = clip.z \/ clip.w;/,
      )?.[0],
    );
  }
});
