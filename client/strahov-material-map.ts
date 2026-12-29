import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";

export type TextureQuality = "high" | "ultra";
export type DetailField = "mineral" | "turf" | "bark";

export function fieldSize(kind: DetailField, quality: TextureQuality) {
  return (quality === "ultra" ? 512 : 256) * (kind === "mineral" ? 2 : 1);
}

// Periodická mřížka. Všechny počty buněk jsou mocniny dvou, hodnota i sklon
// proto na protilehlých stranách navazují i pro záporné posuny.
function hash(x: number, y: number) {
  let n = Math.imul(x, 0x632be5ab) ^ Math.imul(y, 0x85157af5);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) & 65535) / 32768 - 1;
}

function noise(u: number, v: number, cols: number, rows = cols) {
  const px = u * cols,
    py = v * rows,
    ix = Math.floor(px),
    iy = Math.floor(py);
  const x = ix & (cols - 1),
    y = iy & (rows - 1),
    a = (ix + 1) & (cols - 1),
    b = (iy + 1) & (rows - 1);
  const dx = px - ix,
    dy = py - iy,
    s = dx * dx * (3 - 2 * dx),
    t = dy * dy * (3 - 2 * dy);
  return (
    ((1 - s) * hash(x, y) + s * hash(a, y)) * (1 - t) +
    ((1 - s) * hash(x, b) + s * hash(a, b)) * t
  );
}

const byte = (n: number) =>
  Math.max(0, Math.min(255, Math.round(128 + 127 * n)));
const positive = (n: number) => Math.max(n, 0);

// Jediná mapa má čtyři nezávislé lineární kanály. R je odchylka jasu,
// G lokální charakter materiálu a BA sklon reliéfu ve směru jeho os.
// Nejsou zde fotografie, stíny ani rozložení objektů.
export function detailPixels(kind: DetailField, quality: TextureQuality) {
  const n = fieldSize(kind, quality),
    mask = n - 1;
  const data = new Uint8Array(n * n * 4),
    height = new Float32Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x,
        u = (x + 0.5) / n,
        v = (y + 0.5) / n;
      const broad = noise(u + 0.18, v + 0.12, 4),
        patch = noise(u, v, 16);
      const grit = hash(x + 412, y + 17),
        fine = noise(u, v, 128);
      let value: number, response: number, h: number;
      if (kind === "mineral") {
        // Vápenný nátěr a drsná minerální zrna. Úzké stopy po vodě se
        // mění ve svislém směru pomaleji než napříč.
        const drip =
          positive(noise(u + 0.008 * patch, v, 64, 4) - 0.15) *
          positive(0.6 - broad);
        const pit = positive(0.44 * fine + 0.56 * grit - 0.63) * 2.65;
        value =
          0.24 * broad +
          0.19 * patch +
          0.16 * fine +
          0.21 * grit -
          0.51 * drip -
          0.54 * pit;
        response = 0.64 * drip + 0.38 * pit - 0.32 * patch + 0.18 * fine;
        h = 0.44 * grit + 0.29 * fine - 0.68 * pit - 0.18 * drip;
      } else if (kind === "turf") {
        // Husté trsy, suché špičky a zem prosvítající mezi listy. Zůstává
        // zachován původní přechod Grass001 a brown_mud.
        const blades = noise(u + 0.012 * patch, v + 0.015 * broad, 128, 64);
        const leaf = noise(u - v * 2, v, 64, 128);
        const straw =
          positive(blades + 0.22 * fine - 0.54) * positive(1.0 - broad);
        value =
          0.25 * broad +
          0.33 * patch +
          0.22 * grit +
          0.35 * blades +
          0.31 * leaf +
          0.68 * straw;
        response =
          0.56 * broad +
          0.39 * patch +
          0.33 * blades +
          0.24 * fine -
          0.52 * straw;
        h = 0.31 * grit + 0.49 * blades + 0.37 * leaf + 0.19 * fine;
      } else {
        // Podélné rýhy okolo kmene, drobné šupiny a světlejší hřebeny.
        // Fázi drží původní UV každé větve, nikoliv poloha v obrazu.
        const warped = u + 0.022 * broad + 0.007 * patch + 0.002 * fine;
        const ridges = noise(warped, v, 32, 8);
        const cut = positive(0.29 - Math.abs(ridges + 0.18 * fine)) * 3.35;
        const flake = positive(noise(warped, v, 64, 32) + 0.25 * grit - 0.42);
        value =
          0.15 * broad +
          0.27 * patch +
          0.15 * grit +
          0.43 * flake -
          0.86 * cut +
          0.17;
        response = 0.39 * patch + 0.62 * flake - 0.46 * cut + 0.11 * grit;
        h = 0.18 * grit + 0.34 * ridges - 0.94 * cut + 0.26 * flake;
      }
      data[4 * i] = byte(value);
      data[4 * i + 1] = byte(response);
      height[i] = h;
    }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x,
        iy = y * n;
      data[4 * i + 2] = byte(
        (height[iy + ((x - 1) & mask)] - height[iy + ((x + 1) & mask)]) * 0.83,
      );
      data[4 * i + 3] = byte(
        (height[((y - 1) & mask) * n + x] - height[((y + 1) & mask) * n + x]) *
          0.83,
      );
    }
  return data;
}

export function createDetailField(
  scene: Scene,
  kind: DetailField,
  quality: TextureQuality,
) {
  const size = fieldSize(kind, quality);
  const texture = RawTexture.CreateRGBATexture(
    detailPixels(kind, quality),
    size,
    size,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = "Strahov:detail/" + kind + "/" + quality;
  texture.wrapU = texture.wrapV = Texture.WRAP_ADDRESSMODE;
  texture.anisotropicFilteringLevel = 4;
  texture.gammaSpace = false;
  return texture;
}
