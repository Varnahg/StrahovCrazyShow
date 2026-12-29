import type { StreetMaterial } from "../../shared/streets";
import type { profileFor } from "./motion";

// All waveforms originate here. No recorded samples or external audio files.
export type Footing = StreetMaterial | "grass" | "hall";
export type Strike = Footing | "open" | "close" | "car" | "crash";
const rate = 24000;

function randomSequence(seed: number) {
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2147483648 - 1;
  };
}

export function noiseBuffer(context: BaseAudioContext) {
  const noise = context.createBuffer(1, 65536, rate);
  const channel = noise.getChannelData(0), random = randomSequence(41793);
  for (let i = 0; i < channel.length; i++) channel[i] = random();
  return noise;
}

/** Pressure pulses over one 720-degree cycle. Unequal banks, a weaker
 * reflected pulse and cylinder variation break up a pure sawtooth buzz.
 * Web Audio bandlimits the periodic wave as engine speed changes. */
export function exhaust(context: BaseAudioContext, profile: ReturnType<typeof profileFor>) {
  const { cylinders, roughness, brightness } = profile;
  const real = new Float32Array(129), imag = new Float32Array(129);
  if (!cylinders) {
    // Electric reduction gear and inverter sidebands.
    imag.set([0, 0.77, 0.18, 0.07, 0, 0, 0.08, 0.04]);
  } else {
    const random = randomSequence(7953 + cylinders);
    for (let cylinder = 0; cylinder < cylinders; cylinder++) {
      const bank = cylinder % 2 ? 1 : -1;
      const phase = (cylinder + roughness * (0.055 * random() + 0.08 * bank)) / cylinders;
      const force = (1 + roughness * (0.65 * random() + 0.42 * bank)) / cylinders;
      for (let h = 1; h < real.length; h++) {
        const order = h / cylinders;
        const level = force * Math.exp(-order / (3.4 * brightness)) / Math.sqrt(0.7 + order);
        const angle = 2 * Math.PI * phase * h + 0.17 * order;
        const reflection = angle + order * 1.65;
        real[h] += level * (Math.cos(angle) - 0.52 * Math.cos(reflection));
        imag[h] += level * (Math.sin(angle) - 0.52 * Math.sin(reflection));
      }
    }
  }
  return context.createPeriodicWave(real, imag);
}

// Heel resonance, second sole contact, grit density and high-frequency scrape.
const shoe: Record<Footing, [number, number, number, number]> = {
  asphalt: [124, 0.46, 13, 0.29], paving: [163, 0.58, 6, 0.43],
  sett: [192, 0.61, 11, 0.35], gravel: [105, 0.27, 76, 0.44],
  grass: [85, 0.23, 52, 0.215], hall: [139, 0.57, 2, 0.4],
};

/** A short contact consists of damped body modes, friction and secondary
 * contacts. Generate once per kind per context. Playback varies per event. */
export function contact(context: BaseAudioContext, kind: Strike, alternateFoot = false) {
  const buffer = context.createBuffer(1, Math.ceil(rate * (kind === "crash" ? 0.82 : 0.44)), rate);
  const out = buffer.getChannelData(0);
  const random = randomSequence((alternateFoot ? 33429 : 87651) + kind.charCodeAt(0));
  function ring(at: number, hz: number, decay: number, level: number) {
    const start = Math.round(at * rate), end = Math.min(out.length, start + Math.ceil(decay * rate * 7));
    const damp = Math.exp(-1 / (rate * decay));
    const phase = 2 * Math.PI * hz / rate, a = 2 * damp * Math.cos(phase), b = damp * damp;
    let u = 0, v = -level * Math.sin(phase);
    for (let i = start; i < end; i++) {
      out[i] += u;
      const next = a * u - b * v;
      v = u; u = next;
    }
  }
  function friction(at: number, decay: number, level: number, brightness: number) {
    const start = Math.round(at * rate), end = Math.min(out.length, start + Math.ceil(decay * rate * 6));
    const damp = Math.exp(-1 / (rate * decay));
    let low = 0, body = 0;
    for (let i = start; i < end; i++) {
      low += brightness * (random() - low);
      body += 0.055 * (low - body);
      out[i] += (low - body) * level * Math.min(1, (i - start) / 18);
      level *= damp;
    }
  }
  if (kind === "crash") {
    ring(0, 56, 0.093, 0.71);
    ring(0.006, 123, 0.065, 0.38);
    ring(0.024, 247, 0.082, 0.19);
    friction(0.001, 0.076, 0.98, 0.55);
    friction(0.06, 0.145, 0.72, 0.3);
    for (let i = 0; i < 19; i++) {
      const at = 0.036 + i * i * 0.0016;
      ring(at, 1280 + random() * 1090, 0.012, 0.12 * (1 - i / 20));
      friction(at, 0.008, 0.38 * (1 - i / 20), 0.71);
    }
  } else if (kind === "open" || kind === "close" || kind === "car") {
    const open = kind === "open", car = kind === "car";
    const latch = open ? 0.004 : 0.093;
    for (const at of [latch, latch + 0.035]) {
      ring(at, 871, 0.011, 0.17);
      ring(at, 1970, 0.006, 0.07);
      friction(at, 0.01, 0.38, 0.66);
    }
    const hit = open ? 0.074 : 0.061;
    ring(hit, car ? 67 : 99, 0.056, open ? 0.18 : 0.71);
    ring(hit, car ? 143 : 205, 0.031, open ? 0.12 : 0.32);
    friction(hit, 0.049, open ? 0.28 : 0.64, 0.19);
    if (open) {
      // Short rubbing hinge after the latch releases.
      for (let i = 0; i < 13; i++) ring(0.102 + i * 0.01, 365 + i * 8, 0.009, 0.023);
    }
  } else {
    const [hz, level, grains, brightness] = shoe[kind];
    const soft = kind === "grass" || kind === "gravel";
    ring(0, hz, 0.023, level);
    ring(0.004, hz * 2.17, 0.012, level * 0.37);
    friction(0, 0.035, 0.52, brightness);
    const toe = alternateFoot ? 0.08 : 0.063;
    friction(toe, 0.051, soft ? 0.72 : 0.34, brightness * 0.7);
    ring(toe + 0.005, hz * 0.81, 0.019, level * (alternateFoot ? 0.44 : 0.52));
    for (let i = 0; i < grains; i++) {
      friction(0.095 + 0.09 * random(), 0.003, soft ? 0.27 : 0.15, brightness + 0.23);
    }
    if (kind === "hall") {
      // Two short, quiet early reflections from opposite corridor walls.
      for (let i = out.length - 1; i >= 723; i--)
        out[i] += 0.29 * out[i - 723] + (i >= 1404 ? 0.17 * out[i - 1404] : 0);
    }
  }
  for (let i = 0; i < 96; i++) out[out.length - 1 - i] *= i / 96;
  return buffer;
}
