import type { SignalFrame, SignalPlayer } from "../../shared/signal/contract";
import { getAudioSettings } from "../audio/settings";
import { contact, noiseBuffer } from "../audio/timbre";

/** A per-player warning, including danger behind us and in the dark. */
export function signalInterference(frame: SignalFrame, me: SignalPlayer) {
  if (frame.phase !== "running" || !me.alive || frame.collector.hidden || !Number.isFinite(me.noise)) return 0;
  return Math.min(1, Math.max(0, me.noise));
}

/** Original wind, rustle, breath and impacts. All voices share one output.
 * Server snapshots drive the sounds, including the distance of each step. */
class CourtyardSounds {
  private readonly master: GainNode;
  private readonly noise: AudioBuffer;
  private readonly wind: AudioBufferSourceNode;
  private readonly draught: GainNode;
  private readonly pursuit: GainNode;
  private hidden = false;
  private readonly breaths: AudioBufferSourceNode[] = [];
  private fadeEnd = 0;
  private readonly soles: AudioBuffer[] = [];
  private lastNoise = -1;
  private lastVolume = 0;
  private nextBreath = 0;
  private nextKnock = 0;
  private watching = false;
  private lastMs = -Infinity;
  private x = 0;
  private z = 0;
  private stride = 0;
  private foot = 0;

  constructor(private readonly context: AudioContext) {
    this.master = context.createGain();
    this.master.gain.value = 0;
    this.master.connect(context.destination);
    this.pursuit = context.createGain();
    this.pursuit.gain.value = 1;
    this.pursuit.connect(this.master);
    this.noise = noiseBuffer(context);
    this.wind = context.createBufferSource();
    this.wind.buffer = this.noise;
    this.wind.loop = true;
    this.band(this.wind, 150, 1.4).gain.value = .36;
    this.draught = this.band(this.wind, 490, 2.3);
    this.draught.gain.value = 0;
    this.wind.start();
  }

  private route(source: AudioNode, pan: number, output = this.master) {
    const gain = this.context.createGain();
    source.connect(gain);
    if (pan && this.context.createStereoPanner) {
      const ears = this.context.createStereoPanner();
      ears.pan.value = pan;
      gain.connect(ears).connect(output);
    } else gain.connect(output);
    return gain;
  }

  private band(source: AudioBufferSourceNode, hz: number, q: number, pan = 0, output = this.master) {
    const filter = this.context.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = hz;
    filter.Q.value = q;
    source.connect(filter);
    return this.route(filter, pan, output);
  }

  private gust(output: GainNode, hz: number, level: number, duration: number, pan = 0, delay = 0, attack = .008) {
    const at = this.context.currentTime + delay;
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    const envelope = this.band(source, hz, hz < 180 ? 3.5 : 1.2, pan, output).gain;
    envelope.setValueAtTime(0, at);
    envelope.linearRampToValueAtTime(level, at + attack);
    envelope.exponentialRampToValueAtTime(.0001, at + duration);
    source.start(at, .1, duration);
    return source;
  }

  private walk(ms: number, me: SignalPlayer) {
    const dt = ms - this.lastMs;
    const distance = Math.hypot(me.x - this.x, me.z - this.z);
    this.x = me.x;
    this.z = me.z;
    this.lastMs = ms;
    // Forget a discontinuity instead of playing missed steps in a burst.
    if (dt <= 0 || dt > 300 || distance > dt * .007 + .05) {
      this.stride = 0;
      return;
    }
    const running = distance > dt * .0045;
    this.stride += distance / (running ? 1.65 : 1.34);
    if (this.stride < 1) return;
    this.stride %= 1;
    this.foot = 1 - this.foot;
    const source = this.context.createBufferSource();
    source.buffer = this.soles[this.foot] ??= contact(this.context, "paving", !!this.foot);
    this.route(source, this.foot ? .14 : -.14).gain.value = running ? .33 : .23;
    source.start();
  }

  hidePursuit() {
    if (this.hidden) return;
    this.hidden = true;
    this.watching = false;
    const now = this.context.currentTime;
    this.fadeEnd = now + .04;
    this.pursuit.gain.cancelScheduledValues(now);
    this.pursuit.gain.setTargetAtTime(0, now, .008);
    // Both layers may still be playing or scheduled when the hunter vanishes.
    // Never let reopening the shared gain bring the old bearing back.
    for (const source of this.breaths) source.stop(this.fadeEnd);
    this.breaths.length = 0;
    this.nextBreath = this.fadeEnd;
  }

  update(volume: number, frame: SignalFrame, me: SignalPlayer, paper: boolean, inSight: boolean) {
    if (frame.collector.hidden) this.hidePursuit();
    if (!volume) return this.silence();
    const now = this.context.currentTime;
    if (volume !== this.lastVolume) {
      this.master.gain.setTargetAtTime(volume, now, .025);
      this.lastVolume = volume;
    }
    this.walk(frame.elapsedMs, me);
    const noise = signalInterference(frame, me);
    if (noise !== this.lastNoise) {
      this.draught.gain.setTargetAtTime(.055 + .19 * noise * noise, now, .12);
      this.lastNoise = noise;
    }
    if (paper) {
      this.gust(this.master, 4100, .14, .3);
      this.gust(this.master, 2100, .2, .37, 0, .1);
    }
    if (frame.collector.hidden) return;
    if (this.hidden) {
      this.hidden = false;
      this.pursuit.gain.setTargetAtTime(1, Math.max(now, this.fadeEnd), .025);
    }
    // A hollow double knock only on first eye contact, never on every frame.
    if (inSight && !this.watching && now >= this.nextKnock) {
      this.gust(this.pursuit, 113, .48 + .36 * noise, .52);
      this.gust(this.pursuit, 90, .32 + .3 * noise, .64, 0, .19);
      this.nextKnock = now + 3;
    }
    this.watching = inSight;
    if (!frame.collector.frozen && noise > .1 && now >= this.nextBreath) {
      const dx = frame.collector.x - me.x, dz = frame.collector.z - me.z;
      const right = (dz * Math.sin(me.yaw) - dx * Math.cos(me.yaw)) / Math.max(1, Math.hypot(dx, dz));
      // The shortest interval is 1.25 s, longer than both layers.
      this.breaths[0] = this.gust(this.pursuit, 870, .24 * noise, 1.1, right * .8, 0, .32);
      this.breaths[1] = this.gust(this.pursuit, 2250, .1 * noise, .85, right * .6, .18, .16);
      this.nextBreath = now + 2.8 - 1.55 * noise;
    }
  }

  silence() {
    if (this.lastVolume) this.master.gain.setTargetAtTime(0, this.context.currentTime, .02);
    this.lastVolume = 0;
    this.lastMs = -Infinity;
    this.watching = false;
  }

  stop() {
    this.wind.stop();
    this.master.disconnect();
  }
}

export class SignalAmbience {
  private context?: AudioContext;
  private sounds?: CourtyardSounds;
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

  update(frame: SignalFrame, me: SignalPlayer, paper: boolean, inSight: boolean) {
    if (this.context?.state !== "running") return;
    try {
      const sounds = this.sounds ??= new CourtyardSounds(this.context);
      sounds.update(this.volume(), frame, me, paper, inSight);
    } catch { this.close(); }
  }

  silence() {
    this.sounds?.silence();
  }

  hidePursuit() {
    this.sounds?.hidePursuit();
  }

  close() {
    this.sounds?.stop();
    this.sounds = undefined;
    if (this.context) void this.context.close().catch(() => {});
    this.context = undefined;
  }
}
