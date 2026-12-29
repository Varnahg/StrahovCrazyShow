// Parameter fields, not source pixels. Annotated photo regions, dates and limits:
// docs/agents/handoffs/surface62-20261229.md. © IPR Praha, CC BY, 2024-06-08.
// R = albedo gain, G = roughness response, BA = world X/Z normal offsets.
// Neutral is exactly 128 in every channel. Neither profile modifies geometry.
export const WEAR_SIZE = 1024;
export const WEAR_SITES = [
  { x: -144, z: 4, span: 48 }, // Vaníčkova and the parking apron
  { x: 92, z: -30, span: 80 }, // central court
] as const;

type Point = [number, number];
type Finish = readonly [light: number, roughness: number, relief: number];
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const size = WEAR_SIZE;
const width = 2 * size;

// Spatial grain only disturbs the inside and edges of authored strokes.
// No random distribution of features or repetition in neighbouring streets.
function grain(x: number, z: number) {
  let n = Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 13)) & 65535) / 32768 - 1;
}

function brush(site: 0 | 1, pixels: Uint8Array, relief: Int8Array) {
  const box = WEAR_SITES[site],
    scale = size / box.span;
  // Analytic finite segment. Width is in metres. A soft fringe integrates
  // narrow fissures over one texel instead of rounding them up to a pixel.
  function stroke(
    a: Point,
    b: Point,
    metres: number,
    finish: Finish,
    broken = 0,
    feather = 0,
    opacity = 1,
  ) {
    const x0 = (a[0] - box.x) * scale,
      z0 = (a[1] - box.z) * scale;
    const dx = (b[0] - a[0]) * scale,
      dz = (b[1] - a[1]) * scale;
    const inv = 1 / (dx * dx + dz * dz || 1);
    const radius = (metres * scale) / 2,
      blur = 1 + feather * scale;
    const padding = radius + blur + broken * 4;
    const left = Math.max(2, Math.floor(x0 + Math.min(0, dx) - padding));
    const right = Math.min(size - 3, Math.ceil(x0 + Math.max(0, dx) + padding));
    const top = Math.max(2, Math.floor(z0 + Math.min(0, dz) - padding));
    const bottom = Math.min(
      size - 3,
      Math.ceil(z0 + Math.max(0, dz) + padding),
    );
    for (let z = top; z <= bottom; z++)
      for (let x = left; x <= right; x++) {
        const px = x + 0.5 - x0,
          pz = z + 0.5 - z0,
          t = clamp((px * dx + pz * dz) * inv);
        const u = px - t * dx,
          v = pz - t * dz;
        const fine = grain(x, z),
          coarse = grain(x >> 2, z >> 2);
        const d = Math.sqrt(u * u + v * v);
        const edge =
          broken * (1.4 * coarse + 1.6 * fine + grain(x >> 4, z >> 4));
        const coverage =
          clamp(0.5 + (radius - d + edge) / blur) * Math.min(1, 2 * radius);
        if (coverage <= 0) continue;
        const k = coverage * opacity,
          i = z * width + site * size + x,
          p = 4 * i;
        const value = finish[0] * (1 + broken * (0.38 * fine + 0.21 * coarse));
        pixels[p] = byte(pixels[p] + k * (128 + value - pixels[p]));
        pixels[p + 1] = byte(
          pixels[p + 1] + k * (128 + finish[1] - pixels[p + 1]),
        );
        relief[i] = Math.round(
          relief[i] + k * (finish[2] * (1 + 0.23 * fine) - relief[i]),
        );
      }
  }

  function line(points: Point[], metres: number, finish: Finish, damage = 0) {
    for (let i = 1; i < points.length; i++)
      stroke(points[i - 1], points[i], metres, finish, damage);
  }

  // Connected, narrowing fractures. Fine offsets are artistic, not a survey.
  function seam(points: Point[], metres = 0.045, sealed = false) {
    const edge: Point[] = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const [x, z] = points[i - 1],
        dx = points[i][0] - x,
        dz = points[i][1] - z;
      const len = Math.hypot(dx, dz),
        count = Math.ceil(len / (sealed ? 0.36 : 0.145));
      for (let j = 1; j < count; j++) {
        const s =
          ((sealed ? 0.014 : 0.055) *
            grain(Math.round(x * 34) + j, Math.round(z * 34))) /
          len;
        edge.push([
          x + (dx * j) / count + dz * s,
          z + (dz * j) / count - dx * s,
        ]);
      }
      edge.push(points[i]);
    }
    line(edge, metres * 2.7, sealed ? [-24, -12, -1] : [14, 36, -4], 0.085);
    line(edge, metres, sealed ? [-88, -58, 4] : [-116, 46, -27], 0.045);
  }

  // Each concavity retains a coarse rim, broken shoulder and a darker floor.
  // Its normal relief is bounded independently of physical wheel contact.
  function spall(a: Point, b: Point, w: number) {
    stroke(a, b, w * 1.67, [47, 58, -4], 0.94, 0.04);
    stroke(a, b, w * 1.24, [-44, 61, -14], 0.75, 0.02);
    stroke(a, b, w, [-92, 42, -42], 0.66, 0.02);
    stroke(a, b, w * 0.53, [-63, -32, -50], 0.4, 0.03);
  }
  return { stroke, line, seam, spall };
}

function vanickova(b: ReturnType<typeof brush>) {
  const { stroke, seam, spall } = b;
  // The straight driving lane is smoother. The lateral offset of its seams
  // follows the mapped alignment and the cycle lane, not the panorama labels.
  stroke([-125.24, 12], [-124.43, 44], 5.3, [-10, -18, 0], 0.06, 0.7);
  for (const x of [-127.02, -125.43, -124.46, -122.88])
    stroke([x, 17.7], [x + 0.54, 39.2], 0.54, [-21, -42, 0], 0.19, 0.28, 0.62);
  seam(
    [
      [-123.2, 12.7],
      [-123, 21.8],
      [-122.87, 26.8],
      [-122.68, 33.7],
      [-122.63, 36.1],
    ],
    0.073,
    true,
  );
  seam(
    [
      [-125.37, 16.3],
      [-125.1, 22.4],
      [-125.04, 25],
      [-124.94, 27.8],
      [-124.82, 32.2],
    ],
    0.053,
    true,
  );
  // Smooth resurfacing and the old saw cut at the entrance.
  stroke([-122.36, 20.3], [-121.99, 34.4], 2.65, [14, -22, 1], 0.12, 0.16);
  seam(
    [
      [-123.13, 18.55],
      [-122.05, 18.49],
      [-120.06, 18.39],
    ],
    0.071,
    true,
  );
  seam(
    [
      [-122.85, 29.3],
      [-122.28, 29.23],
      [-121.49, 29.24],
      [-119.78, 29.17],
    ],
    0.055,
    true,
  );
  seam(
    [
      [-128.2, 38.2],
      [-127.35, 37.9],
      [-126.25, 37.32],
      [-125.38, 36.8],
    ],
    0.044,
  );
  // Stadium-side drainage edge and the irregular margin of the old bay.
  for (const x of [-130.22, -120.19]) {
    stroke([x, 18.6], [x + 0.4, 36.1], 0.84, [18, 33, -2], 0.68, 0.22);
    stroke([x, 19.5], [x + 0.36, 35.8], 0.23, [-38, 50, -8], 0.38, 0.05);
    seam(
      [
        [x, 19.8],
        [x + 0.13, 26.1],
        [x + 0.26, 31.2],
        [x + 0.35, 35.4],
      ],
      0.062,
      true,
    );
  }
  spall([-120.63, 30.18], [-120.48, 30.94], 0.42);
  spall([-120.51, 32.26], [-120.47, 32.49], 0.24);
  // Short branched cracks into the degraded shoulder, not the smooth lane.
  seam([
    [-120.54, 30.48],
    [-121.05, 30.27],
    [-121.36, 29.73],
    [-121.57, 29.68],
    [-122.03, 29.36],
  ]);
  seam([
    [-121.05, 30.27],
    [-121.49, 30.53],
    [-121.42, 30.94],
    [-120.72, 31.21],
    [-120.47, 30.94],
  ]);
  seam(
    [
      [-121.49, 30.53],
      [-121.89, 30.22],
      [-122.42, 30.33],
    ],
    0.031,
  );
  seam([
    [-121.42, 30.94],
    [-121.61, 31.6],
    [-121.39, 32.36],
    [-120.55, 32.44],
  ]);
  seam(
    [
      [-121.61, 31.6],
      [-121.15, 31.62],
      [-120.72, 31.21],
    ],
    0.033,
  );
  seam(
    [
      [-121.39, 32.36],
      [-121.14, 32.89],
      [-120.26, 33.68],
    ],
    0.036,
  );
  // Visible changes of course in the eastern apron, IPR crossing reference.
  stroke([-110.2, 18.6], [-109.84, 30.9], 4.6, [38, 32, -1], 0.8, 0.12);
  for (const z of [19.9, 24.3, 29.5, 31.96])
    stroke([-111.37, z], [-107.63, z - 0.18], 0.65, [49, 30, -12], 0.93);
  seam(
    [
      [-112.09, 16.9],
      [-111.6, 22],
      [-111.34, 26.7],
      [-111.39, 30.2],
      [-111.1, 32.2],
    ],
    0.067,
  );
  seam([
    [-112.88, 26.92],
    [-111.34, 26.7],
    [-110.08, 26.27],
    [-108.96, 26.54],
    [-107, 26.28],
  ]);
  spall([-110.87, 29.49], [-110.1, 29.42], 0.53);
  spall([-111.69, 23.9], [-111.41, 23.99], 0.34);
  // White parking dividers seen immediately west of the apron (IPR, 2024).
  for (const z of [19.3, 24.35, 29.24])
    stroke(
      [-117.9, z],
      [-112.47, z - 0.1],
      0.11,
      [104, 18, 0],
      0.13,
      0.01,
      0.79,
    );
}

function central(b: ReturnType<typeof brush>) {
  const { stroke, seam, spall } = b;
  // Southern court cross seams. Fade and break them around the newer band.
  for (const x of [
    98, 101.8, 105.6, 109.5, 113.1, 117, 120.8, 124.4, 128.2, 132,
  ]) {
    const split = 9.8 + ((x - 103) * 13.4) / 33;
    if (split > 9)
      stroke([x, 6.6], [x + 0.17, split - 2.1], 0.105, [31, 19, -3], 0.24);
    if (split < 19)
      stroke(
        [x + 0.2, split + 2.18],
        [x + 0.28, 21.62],
        0.115,
        [32, 21, -4],
        0.25,
      );
  }
  stroke([103.3, 17.15], [114.72, 16.9], 0.135, [35, 25, -5], 0.29);
  stroke([120.35, 11.44], [136.25, 11.05], 0.14, [31, 21, -5], 0.31);
  stroke([139.02, -8.7], [139.26, 1.56], 1.22, [56, 20, -2], 0.36);
  // Ladder-like worn strips and wider eroded forecourt, IPR u=1080..1310.
  for (const z of [-8.28, -7.07, -5.88, -4.66, -3.47])
    stroke([151.32, z], [167.5, z - 0.27], 0.77, [49, 39, -6], 0.71, 0.12);
  stroke([151.55, 4.35], [166.78, 4.08], 3.64, [59, 21, -4], 0.91, 0.3);
  stroke([150.96, 6.51], [151.32, 23.6], 1.22, [52, 37, -9], 0.87);
  stroke([149.92, 1.55], [149.95, 21.2], 0.15, [-33, 23, -7], 0.13);
  stroke([143.56, -8.15], [144.28, 23.87], 0.92, [20, 31, -4], 0.63, 0.19);
  seam([
    [150.38, 9.11],
    [150.63, 10.05],
    [151.18, 10.68],
    [151.21, 11.4],
    [151.8, 12.2],
  ]);
  seam(
    [
      [151.18, 10.68],
      [151.49, 10.27],
      [152.16, 10.5],
      [152.84, 10.2],
    ],
    0.061,
  );
  spall([151.37, 10.62], [151.92, 10.71], 0.57);
  spall([151.04, 18.38], [151.24, 18.79], 0.48);
}

export function streetWearPixels() {
  const pixels = new Uint8Array(width * size * 4).fill(128);
  const relief = new Int8Array(width * size);
  vanickova(brush(0, pixels, relief));
  central(brush(1, pixels, relief));
  for (let i = width; i < relief.length - width; i++) {
    pixels[4 * i + 2] = byte(128 + 2 * (relief[i - 1] - relief[i + 1]));
    pixels[4 * i + 3] = byte(128 + 2 * (relief[i - width] - relief[i + width]));
  }
  return pixels;
}
