import { getAudioSettings } from "../audio/settings";
import { noiseBuffer } from "../audio/timbre";

/** One wind bed and a radio receiver fed from the same procedural noise.
 * Mechanical contacts and paper rustle are short filtered impulses. */
class Receiver {
  private readonly master: GainNode;
  private readonly noise: AudioBuffer;
  private readonly source: AudioBufferSourceNode;
  private readonly hiss: GainNode;
  private lastNoise = -1;
  private lastVolume = -1;
  private nextContact = 0;

  constructor(private readonly context: AudioContext) {
    this.master = context.createGain();
    this.master.gain.value = 0;
    this.master.connect(context.destination);
    this.noise = noiseBuffer(context);
    this.source = context.createBufferSource();
    this.source.buffer = this.noise;
    this.source.loop = true;
    const wind = this.band(175, 1.8);
    wind.gain.value = .4;
    this.hiss = this.band(2700, 1.2);
    this.hiss.gain.value = 0;
    this.source.start();
  }

  private band(hz: number, q: number, source = this.source) {
    const filter = this.context.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = hz;
    filter.Q.value = q;
    const gain = this.context.createGain();
    source.connect(filter).connect(gain).connect(this.master);
    return gain;
  }

  private burst(hz: number, q: number, level: number, duration: number, delay = 0) {
    const at = this.context.currentTime + delay;
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    const envelope = this.band(hz, q, source).gain;
    envelope.setValueAtTime(0, at);
    envelope.linearRampToValueAtTime(level, at + .008);
    envelope.exponentialRampToValueAtTime(.0001, at + duration);
    source.start(at, .1, duration);
  }

  update(volume: number, noise: number, moving: boolean, paper: boolean) {
    const now = this.context.currentTime;
    if (volume !== this.lastVolume) {
      this.master.gain.setTargetAtTime(volume, now, .025);
      this.lastVolume = volume;
    }
    if (!volume) return;
    if (noise !== this.lastNoise) {
      this.hiss.gain.setTargetAtTime(.11 * noise * noise, now, .09);
      this.lastNoise = noise;
    }
    if (paper) {
      this.burst(4100, .8, .14, .3);
      this.burst(2100, 1.1, .2, .37, .1);
    }
    if (moving && noise > .08 && now >= this.nextContact) {
      this.burst(116, 5, 1.8 * noise, .46);
      this.burst(1200, 12, .48 * noise, .27, .076);
      this.nextContact = now + .93 - .49 * noise;
    }
  }

  stop() {
    this.source.stop();
    this.master.disconnect();
  }
}

export class SignalAmbience {
  private context?: AudioContext;
  private receiver?: Receiver;
  muted = false;

  private volume() {
    const settings = getAudioSettings();
    return this.muted || settings.muted ? 0 : settings.volume;
  }

  /** Called from a gesture during a visit. No output device is also playable. */
  unlock = () => {
    if (!this.volume() || typeof AudioContext === "undefined") return;
    try {
      const context = this.context ??= new AudioContext({ latencyHint: "interactive" });
      if (context.state === "suspended") void context.resume().catch(() => {});
    } catch { this.close(); }
  };

  update(noise: number, moving: boolean, paper: boolean) {
    if (this.context?.state !== "running") return;
    try {
      const receiver = this.receiver ??= new Receiver(this.context);
      receiver.update(this.volume(), noise, moving, paper);
    } catch { this.close(); }
  }

  silence() {
    this.receiver?.update(0, 0, false, false);
  }

  close() {
    this.receiver?.stop();
    this.receiver = undefined;
    if (this.context) void this.context.close().catch(() => {});
    this.context = undefined;
  }
}
