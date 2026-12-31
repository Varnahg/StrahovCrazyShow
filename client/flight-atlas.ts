import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import {
  CAMPUS_COURTS,
  courtPoint,
  NORTH_COURT_STYLE,
} from "../shared/campus-exterior";
import {
  GROUND_DIRT_SEGMENTS,
  groundCoverHash,
  groundCoverNoise,
} from "../shared/ground-cover";
import { buildRoadDetailPlan } from "../shared/road-details";
import { CROSSING_MARKINGS, STREET_SURFACES } from "../shared/streets";
import { REALITY_GROUND } from "../shared/terrain";
import {
  LANDCOVER,
  surfaceColor,
  surfaceElevation,
  type LandcoverArea,
} from "../shared/vegetation";
import { TREES } from "../shared/world";
import {
  FLIGHT_HEIGHT as height,
  MAP_WIDTH as width,
  GROUND_END,
  MAP_PAD,
  mapX,
  mapZ,
  type FlightPoint as Point,
} from "./flight-surfaces";

type Ring = readonly (readonly number[])[];
type Span = (start: number, end: number) => void;
const originX = mapX(0),
  originZ = mapZ(0);

/** Same half-open polygon rule for the original R8 and flight colour.
 * The spans are offsets in texels, not bytes. Holes use even/odd parity. */
export function groundSpans(
  rings: readonly Ring[],
  write: Span,
  limit = GROUND_END - MAP_PAD,
) {
  const rows = new Map<number, number[]>();
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i],
        b = ring[(i + 1) % ring.length];
      const y0 = mapZ(a[1]),
        y1 = mapZ(b[1]);
      const first = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5));
      const last = Math.min(limit, Math.ceil(Math.max(y0, y1) - 0.5));
      for (let y = first; y < last; y++) {
        const x = mapX(a[0] + (b[0] - a[0]) * ((y + 0.5 - y0) / (y1 - y0)));
        let row = rows.get(y);
        if (!row) rows.set(y, (row = []));
        row.push(x);
      }
    }
  for (const [y, xs] of rows) {
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const start = Math.max(0, Math.ceil(xs[i] - 0.5));
      const end = Math.min(width, Math.ceil(xs[i + 1] - 0.5));
      if (end > start) write(y * width + start, y * width + end);
    }
  }
}

// Colours are material tints relative to the shared atmospheric light, not
// aerial RGB samples. Keep surveyed boundaries; never paint in parked cars.
const turf = 0x4c6750;
const stadium = new Set([
  "4815564",
  "478134282",
  "478134283",
  "478134284",
  "478134285",
  "478134286",
  "478134287",
  "478134288",
]);
const courtColors: Partial<Record<typeof CAMPUS_COURTS[number]["visualSurface"],number>> = {
  turf,
  ochre: 0xa2a168,
  red: 0xaa5b55,
  sand: 0xd2c7a1,
  courtGreen: 0x74836a,
};
const paths: Record<string, number> = {
  paving: 0xb3b1a7,
  sett: 0x92918b,
  gravel: 0xa29b86,
  soil: 0x887c64,
};

function coverTint(area: LandcoverArea) {
  if (area.kind === "forest" || area.kind === "wood" || area.kind === "scrub")
    return 0x455b36;
  if (area.kind === "garden") return 0x597341;
  if (area.kind === "grassland") return 0x728448;
  if (area.kind === "grass") return 0x628044;
  return parseInt(surfaceColor(area).slice(1), 16);
}

type Frame = (u: number, v: number) => Point;
function rect(p: Frame, x: number, y: number, w: number, h: number) {
  return [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)];
}

/** One four-byte working store. A palette code in each word is replaced
 * in-place by RGB material colour and the independent weathering channel. */
export function flightPixels(
  roads: Uint8Array,
  roofs: readonly (readonly Point[])[] = [],
) {
  if (roads.length !== width * width)
    throw Error("Flight surfaces need the campus R8 mask");
  const data = new Uint8ClampedArray(width * height * 4);
  const zones = new Uint32Array(data.buffer);
  const fill = (points: Ring, tint: number, holes: readonly Ring[] = []) =>
    groundSpans(
      [points, ...holes],
      (start, end) => zones.fill(tint, start, end),
      height,
    );
  const pitches: { point: Frame; w: number; l: number; short: boolean }[] = [];

  // The mapped quadrilaterals agree with the 3+2+3 training grounds on the
  // 2024-06-08 IPR ortho. Adopt their individual orientations and lengths.
  function playingField(area: LandcoverArea) {
    const [a, b, , c] = area.points;
    const dx = b[0] - a[0],
      dz = b[1] - a[1],
      sx = c[0] - a[0],
      sz = c[1] - a[1];
    const w = Math.hypot(dx, dz),
      l = Math.hypot(sx, sz);
    const short = area.osmId === "4815564";
    const point: Frame = (x, z) => [
      a[0] + dx * (0.5 + x / w) + sx * (0.5 + z / l),
      a[1] + dz * (0.5 + x / w) + sz * (0.5 + z / l),
    ];
    pitches.push({ point, w, l, short });
    const artificial = area.surface === "artificial_turf";
    const base = artificial ? 0x405e4e : 0x546f43;
    // Narrow, transverse courses on the small artificial pitch, cut in
    // lengthwise bands on grass. Do not copy the shadows in the reference.
    const across = artificial ? sx / l : dx / w,
      along = artificial ? sz / l : dz / w;
    const period = artificial ? 4.7 : 5.9;
    groundSpans(
      [area.points],
      (start, end) => {
        const z = (Math.floor(start / width) + 0.5 - originZ) / 2 - a[1];
        for (let k = start; k < end; k++) {
          const x = ((k % width) + 0.5 - originX) / 2 - a[0];
          const light = Math.floor((x * across + z * along) / period) % 2 === 0;
          const stripe = artificial && !short ? 0x020302 : 0x060905;
          zones[k] = light ? base + stripe : base - stripe;
        }
      },
      height,
    );
  }

  for (const area of LANDCOVER.areas
    .slice()
    .sort((a, b) => surfaceElevation(a) - surfaceElevation(b))) {
    if (stadium.has(area.osmId)) playingField(area);
    else fill(area.points, coverTint(area));
  }
  for (const c of CAMPUS_COURTS) {
    const p: Frame = (x, z) => courtPoint(c, x, z);
    fill(c.points, courtColors[c.visualSurface] ?? turf);
    if (c.blueInset) fill(rect(p, -5.8, -12.4, 11.6, 24.8), 0x397c9d);
    if (c.osmId === NORTH_COURT_STYLE.osmId)
      fill(NORTH_COURT_STYLE.redPolygon, 0xa16050);
  }
  for (const { material, polygons } of STREET_SURFACES) {
    if (material === "asphalt") continue;
    for (const part of polygons) fill(part.outer, paths[material], part.holes);
  }

  // Match the near grass's 8 m and 1.7 m scales. The fractional variation,
  // grain and edge darkening are artistic; no tiled screen-space noise.
  for (let row = 0; row < height; row++) {
    const z = (row + 0.5 - originZ) / 2;
    for (let col = 0; col < width; col++) {
      const k = row * width + col,
        x = (col + 0.5 - originX) / 2;
      const large = groundCoverNoise(x / 8, z / 8) - 0.5;
      const small = groundCoverNoise(x / 1.7, z / 1.7) - 0.5;
      const grain = groundCoverHash(col, row) - 0.5;
      const mottling = large * 0.65 + small * 0.35;
      const street = roads[k],
        asphalt = street === 255;
      const edge =
        street &&
        (!roads[k - 1] ||
          !roads[k + 1] ||
          !roads[k - width] ||
          !roads[k + width]);
      const tone = asphalt ? 0x5e6161 : zones[k] || 0x657944;
      // Broad, slanted moisture bands break up the grass at flight height.
      // The short turf of marked fields is deliberately quieter.
      const patch = groundCoverNoise((x + z * .38) / 39, (z - x * .26) / 24) - .5;
      const green = (tone >> 8 & 255) > (tone >> 16) + 10;
      const mown = green && zones[k] !== 0 && (tone >> 16) < 98;
      const scale = street
        ? 1 + 0.19 * mottling + 0.07 * grain - (edge ? 0.115 : 0)
        : 1 + (mown ? .55 : 1) * (.34 * mottling + .10 * small + .08 * grain + .26 * patch);
      const warm = green && !street ? large * 9 + patch * 21 : 0;
      const i = k * 4;
      data[i] = (tone >> 16) * scale + warm;
      data[i + 1] = ((tone >> 8) & 255) * scale;
      data[i + 2] = (tone & 255) * scale - warm * 0.5;
      data[i + 3] = 128 + large * 83 + small * 154 + grain * 66;
    }
  }

  // Work in texel units. For paint narrower than one cell, integrate the
  // line over the cell footprint rather than snapping it to alternating rows.
  function stroke(
    a: Point,
    b: Point,
    metres: number,
    amount = 1,
    ink = 0xe0dfd5,
    roadOnly = false,
  ) {
    const x0 = mapX(a[0]),
      z0 = mapZ(a[1]),
      dx = mapX(b[0]) - x0,
      dz = mapZ(b[1]) - z0;
    const inv = 1 / (dx * dx + dz * dz || 1),
      radius = Math.max(0.22, metres);
    const left = Math.max(0, Math.floor(x0 + Math.min(0, dx) - radius - 1));
    const right = Math.min(width, Math.ceil(x0 + Math.max(0, dx) + radius + 1));
    const top = Math.max(0, Math.floor(z0 + Math.min(0, dz) - radius - 1));
    const bottom = Math.min(
      height,
      Math.ceil(z0 + Math.max(0, dz) + radius + 1),
    );
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const k = y * width + x;
        if (roadOnly && roads[k] !== 255) continue;
        const u = x + 0.5 - x0,
          v = y + 0.5 - z0,
          t = Math.min(1, Math.max(0, (u * dx + v * dz) * inv));
        const distance = Math.sqrt((u - t * dx) ** 2 + (v - t * dz) ** 2);
        const blend = Math.min(1, 2 * radius, radius + 0.5 - distance) * amount;
        if (blend <= 0) continue;
        const i = 4 * k;
        if (ink === -1) {
          // Flashing following the exact loop, not a guessed rectangular roof.
          data[i + 3] *= 1 - blend;
        } else {
          data[i] += blend * ((ink >> 16) - data[i]);
          data[i + 1] += blend * (((ink >> 8) & 255) - data[i + 1]);
          data[i + 2] += blend * ((ink & 255) - data[i + 2]);
        }
      }
  }
  function outline(
    points: readonly Point[],
    metres = 0.22,
    amount = 1,
    ink = 0xe0dfd5,
  ) {
    for (let i = 0; i < points.length; i++)
      stroke(points[i], points[(i + 1) % points.length], metres, amount, ink);
  }
  function circle(
    p: Frame,
    radius: number,
    centre = 0,
    from = 0,
    to = Math.PI * 2,
  ) {
    const steps = Math.ceil((to - from) * Math.max(radius, 4) * 2);
    let last = p(Math.cos(from) * radius, centre + Math.sin(from) * radius);
    for (let i = 1; i <= steps; i++) {
      const a = from + ((to - from) * i) / steps;
      const next = p(Math.cos(a) * radius, centre + Math.sin(a) * radius);
      stroke(last, next, 0.21, 0.76);
      last = next;
    }
  }
  // Interior lines follow the photographed proportions (game estimates).
  for (const { point: p, w, l, short } of pitches) {
    outline(rect(p, -w / 2, -l / 2, w, l), 0.25);
    stroke(p(-w / 2, 0), p(w / 2, 0), 0.24);
    const radius = short ? 6 : 9.15;
    circle(p, radius);
    for (const side of [-1, 1]) {
      const end = (side * l) / 2,
        box = short ? 14.4 : 20.16,
        depth = short ? 12 : 16.5;
      const penalty = end - side * (short ? 8 : 11);
      const boxLine = (half: number, d: number) => {
        const a = p(-half, end - side * d),
          b = p(half, end - side * d);
        stroke(p(-half, end), a, 0.23);
        stroke(a, b, 0.23);
        stroke(b, p(half, end), 0.23);
      };
      boxLine(box, depth);
      if (!short) boxLine(9.16, 5.5);
      const spread = Math.acos((depth - (short ? 8 : 11)) / radius);
      circle(
        p,
        radius,
        penalty,
        (-side * Math.PI) / 2 - spread,
        (-side * Math.PI) / 2 + spread,
      );
    }
  }
  for (const c of CAMPUS_COURTS) {
    const p: Frame = (x, z) => courtPoint(c, x, z);
    if (c.osmId === NORTH_COURT_STYLE.osmId) {
      for (const shape of NORTH_COURT_STYLE.paintPolygons) {
        for (const loop of [shape.outer, ...shape.holes])
          outline(
            loop.map(([x, z]) => [x, z]),
            0.16,
            0.62,
          );
      }
      continue;
    }
    if (c.sourceSport === "soccer") {
      const w = c.width - 2.6,
        l = c.length - 3.2;
      outline(rect(p, -w / 2, -l / 2, w, l));
      stroke(p(-w / 2, 0), p(w / 2, 0), 0.2);
      circle(p, 3);
    }
    if (c.blueInset || c.sourceSport === "tennis") {
      outline(rect(p, -5.485, -11.885, 10.97, 23.77));
      for (const side of [-1, 1]) {
        stroke(p(side * 4.115, -11.885), p(side * 4.115, 11.885), 0.16);
        stroke(p(-4.115, side * 6.4), p(4.115, side * 6.4), 0.16);
      }
      stroke(p(0, -6.4), p(0, 6.4), 0.16);
    }
    if (c.sourceSport === "beachvolleyball") outline(rect(p, -4, -8, 8, 16));
  }
  for (const s of GROUND_DIRT_SEGMENTS)
    stroke(s.a, s.b, s.radius * 2, 0.68, 0x927c61);
  for (const { points, width: w } of REALITY_GROUND.paintLines)
    stroke(
      [points[0][0], points[0][1]],
      [points[1][0], points[1][1]],
      w,
      0.88,
      0xbfbeb0,
      true,
    );
  // The mapped central inscription occupies only 67x16 texels. Keep the
  // orientation and margins of terrain-renderer, with a small authored face.
  const letters: Record<string, number[]> = {
    S:[15,8,8,15,1,1,15], i:[2,0,2,2,2,2,2], l:[4,4,4,4,4,4,4],
    c:[0,0,7,8,8,8,7], o:[0,0,6,9,9,9,6], n:[0,0,14,9,9,9,9],
    H:[9,9,9,15,9,9,9],
  };
  for (const entry of REALITY_GROUND.paint) {
    if (entry.id !== "central-silicon-hill-ground-paint") continue;
    const left = Math.round(mapX(Math.min(...entry.points.map(p=>p[0]))));
    const top = Math.round(mapZ(Math.min(...entry.points.map(p=>p[1]))));
    const tone = parseInt(entry.color.slice(1),16);
    for (const [j,letter] of Array.from(entry.text).entries()) {
      const rows = letters[letter];
      if (!rows) continue;
      for (let r=0;r<7;r++) for (let c=0;c<4;c++) if (rows[r] & (8 >> c)) {
        const k=(top+6+r)*width+left+13+Math.floor(j*4.4)+c;
        if (roads[k]!==255) continue;
        data[4*k]=tone>>16;data[4*k+1]=(tone>>8)&255;data[4*k+2]=tone&255;
      }
    }
  }
  for (const { points, kind } of buildRoadDetailPlan().paint) {
    const [a, b, c, d] = points;
    const first: Point = [(a[0] + d[0]) / 2, (a[1] + d[1]) / 2];
    const last: Point = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
    if (kind === "bus") outline(points, 0.16, 0.9);
    else if (kind === "line")
      stroke(
        first,
        last,
        Math.hypot(a[0] - d[0], a[1] - d[1]),
        1,
        0xe0dfd5,
        true,
      );
    else stroke(first, last, 0.31, 0.72, 0xe0dfd5, true);
  }
  for (const { x, z, roadWidth, dx, dz } of CROSSING_MARKINGS) {
    for (
      let offset = -roadWidth / 2 + 0.6;
      offset < roadWidth / 2 - 0.2;
      offset += 1
    ) {
      const cx = x - dz * offset,
        cz = z + dx * offset;
      stroke(
        [cx - dx * 1.35, cz - dz * 1.35],
        [cx + dx * 1.35, cz + dz * 1.35],
        0.46,
        1,
        0xd8d6cb,
        true,
      );
    }
  }

  // Local occlusion beneath the actual mapped crowns; no fixed solar shadows.
  for (const tree of TREES) {
    const ref = tree.reconstruction;
    if (!ref || ref.appearance === "bare") continue;
    const x = mapX(tree.x + ref.crownOffset[0]),
      y = mapZ(tree.z + ref.crownOffset[1]);
    const radius = ref.crownDiameter,
      cos = Math.cos(ref.crownAzimuth),
      sin = Math.sin(ref.crownAzimuth);
    for (
      let v = Math.max(0, Math.floor(y - radius));
      v < Math.min(height, y + radius);
      v++
    )
      for (
        let u = Math.max(0, Math.floor(x - radius));
        u < Math.min(width, x + radius);
        u++
      ) {
        const a = u + 0.5 - x,
          b = v + 0.5 - y;
        const d =
          ((a * cos + b * sin) ** 2 +
            ((b * cos - a * sin) / ref.crownMinorRatio) ** 2) /
          (radius * radius);
        if (d >= 1) continue;
        const i = 4 * (v * width + u),
          shade = 0.77 + 0.23 * d;
        data[i] *= shade;
        data[i + 1] *= shade;
        data[i + 2] *= shade;
      }
  }
  for (const loop of roofs) outline(loop, 0.4, 0.96, -1);
  return new Uint8Array(data.buffer);
}

export function createFlightTexture(
  scene: Scene,
  roads: Uint8Array,
  roofs: readonly (readonly Point[])[],
) {
  const texture = RawTexture.CreateRGBATexture(
    flightPixels(roads, roofs),
    width,
    height,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = "Strahov:flight-surfaces";
  texture.gammaSpace = false;
  texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  texture.anisotropicFilteringLevel = 4;
  return texture;
}
