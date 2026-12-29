import { VEHICLES, type VehicleModel } from "../../shared/vehicle-models";
import { contact, exhaust, noiseBuffer, type Strike } from "./timbre";
import { profileFor } from "./motion";

// Below -4 dB the transfer is linear. Above it the curve smoothly tends
// towards a ceiling below full scale, even when several impacts coincide.
function limiter(context: BaseAudioContext) {
  const shape = context.createWaveShaper();
  const curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const x = i / 1024 - 1;
    curve[i] = Math.abs(x) <= 0.63 ? x : Math.sign(x) * (0.63 + 0.28 * Math.tanh((Math.abs(x) - 0.63) / 0.28));
  }
  shape.curve = curve;
  return shape;
}

export const MAX_CONTACTS = 6;

// Keep some sound in the opposite ear even for a source exactly at the
// listener's side. The camera projection itself stays in the full [-1, 1].
const earPan = (pan: number) => pan * 0.76;

/** The live and offline contexts use the exact same signal path. */
export class Bus {
  readonly noise: AudioBuffer;
  readonly input: BiquadFilterNode;
  private readonly master: GainNode;
  private readonly waves = new Map<VehicleModel, PeriodicWave>();
  private readonly buffers = new Map<Strike, AudioBuffer>();
  private readonly otherShoe = new Map<Strike, AudioBuffer>();
  private readonly playing = new Set<AudioBufferSourceNode>();
  private sequence = 0;

  constructor(readonly context: BaseAudioContext) {
    this.noise = noiseBuffer(context);
    this.input = context.createBiquadFilter();
    this.input.type = "highpass";
    this.input.frequency.value = 25;
    this.master = context.createGain();
    this.master.gain.value = 0;
    this.input.connect(limiter(context)).connect(this.master).connect(context.destination);
  }

  level(volume: number) {
    const now = this.context.currentTime;
    this.master.gain.setTargetAtTime(volume, now, volume === 0 ? 0.006 : 0.018);
  }

  wave(model: VehicleModel) {
    let wave = this.waves.get(model);
    if (!wave) {
      wave = exhaust(this.context, profileFor(model));
      this.waves.set(model, wave);
    }
    return wave;
  }

  // Distinct start phases prevent correlated engines and tyres from
  // cancelling one another. Deterministic for repeatable offline checks.
  offset() {
    this.sequence = (this.sequence + 0.381966) % 1;
    return this.sequence;
  }

  get contacts() { return this.playing.size; }

  strike(kind: Strike, level: number, pan: number, alternateFoot = false) {
    if (level <= 0 || this.playing.size >= MAX_CONTACTS) return;
    const bank = alternateFoot ? this.otherShoe : this.buffers;
    let buffer = bank.get(kind);
    if (!buffer) {
      buffer = contact(this.context, kind, alternateFoot);
      bank.set(kind, buffer);
    }
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.91 + 0.18 * this.offset();
    const gain = this.context.createGain(), panner = this.context.createStereoPanner();
    gain.gain.value = level;
    panner.pan.value = earPan(pan);
    source.connect(gain).connect(panner).connect(this.input);
    this.playing.add(source);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      panner.disconnect();
      this.playing.delete(source);
      source.onended = null;
    };
    source.start();
  }

  dispose() {
    for (const source of this.playing) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.playing.clear();
    this.input.disconnect();
    this.master.disconnect();
  }
}

/** Cache the last *target*, not the instantaneous value during a glide. */
class Control {
  private target: number;
  constructor(private readonly param: AudioParam, initial: number) {
    param.value = this.target = initial;
  }
  set(value: number, now: number, seconds: number) {
    if (this.target === value) return;
    this.param.setTargetAtTime(value, now, seconds);
    this.target = value;
  }
}

export class Layer {
  private readonly level: Control;
  private readonly pitch: Control;
  constructor(source: AudioNode, pitch: AudioParam, output: AudioNode, modulation?: AudioNode) {
    const gain = source.context.createGain();
    this.level = new Control(gain.gain, 0);
    this.pitch = new Control(pitch, pitch.value);
    if (modulation) {
      // The cylinder pulses also gate the air noise. At idle this gives
      // uneven, breathy firings instead of a static hiss behind the tone.
      const airflow = source.context.createGain();
      modulation.connect(airflow.gain);
      source.connect(airflow).connect(gain);
    } else source.connect(gain);
    gain.connect(output);
  }
  set(now: number, hz: number, level: number, response = 0.035) {
    if (level > 0) this.pitch.set(hz, now, response);
    this.level.set(level, now, response);
  }
}

/** One emitter owns its continuously running layers and one stereo path.
 * Fading to silence before stopping avoids discontinuities on reassignment. */
export class Emitter {
  private readonly sources: AudioScheduledSourceNode[] = [];
  private readonly mix: GainNode;
  private readonly level: Control;
  private readonly pan: Control;
  private readonly cutoff: Control;
  private crank?: OscillatorNode;

  constructor(readonly bus: Bus) {
    const c = bus.context;
    this.mix = c.createGain();
    const filter = c.createBiquadFilter(), panner = c.createStereoPanner();
    this.level = new Control(this.mix.gain, 0);
    this.pan = new Control(panner.pan, 0);
    this.cutoff = new Control(filter.frequency, 12000);
    this.mix.connect(filter).connect(panner).connect(bus.input);
  }

  place(now: number, pan: number, level: number, cutoff = 12000) {
    this.pan.set(earPan(pan), now, 0.024);
    this.level.set(level, now, 0.029);
    this.cutoff.set(cutoff, now, 0.05);
  }

  motor(model = VEHICLES.octavia) {
    const osc = this.crank = this.bus.context.createOscillator();
    osc.setPeriodicWave(this.bus.wave(model));
    osc.frequency.value = profileFor(model).idle / 120;
    const voice = new Layer(osc, osc.frequency, this.mix);
    osc.start(this.bus.context.currentTime + 0.011 * this.bus.offset());
    this.sources.push(osc);
    return voice;
  }

  private band(source: AudioNode, hz: number, q: number, modulation?: AudioNode) {
    const band = this.bus.context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = hz;
    band.Q.value = q;
    source.connect(band);
    return new Layer(band, band.frequency, this.mix, modulation);
  }

  // Two parallel bands, phase-locked to existing sources. No extra
  // oscillators or looping samples for a driven combustion engine.
  protected combustionBands() {
    if (!this.crank) throw new Error("Engine source must precede its filters");
    const air = this.noiseSource();
    return {
      intake: this.band(air, 330, 0.9, this.crank),
      body: this.band(this.crank, 150, 1.15),
      air: this.band(air, 1750, 1.65),
    };
  }

  private noiseSource() {
    const source = this.bus.context.createBufferSource();
    source.buffer = this.bus.noise;
    source.loop = true;
    source.start(0, source.buffer.duration * this.bus.offset());
    this.sources.push(source);
    return source;
  }

  noise(hz: number, q: number) {
    return this.band(this.noiseSource(), hz, q);
  }

  stop(immediate = false) {
    const now = this.bus.context.currentTime;
    const end = immediate ? now : now + 0.105;
    if (immediate) this.mix.disconnect();
    else this.level.set(0, now, 0.012);
    for (const source of this.sources) source.stop(end);
    this.sources.length = 0;
    return end;
  }
}
