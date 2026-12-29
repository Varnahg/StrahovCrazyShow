type State = Readonly<{
  vehicle?: string;
  blocked: boolean;
  muted: boolean;
  files: readonly File[];
  index: number;
  volume: number;
  status: "off" | "starting" | "playing" | "paused" | "error";
}>;
const initial: State = {
  files: [], index: 0, volume: 0.35, blocked: true, muted: false, status: "off",
};

// The only media sources are individual files selected by the player. No URL
// input, streaming manifests, upload, persistent file list or background scan.
export const audioTypes = ".mp3,.ogg,.opus,.m4a,.wav,.flac,.aac";
const formats = new Set(audioTypes.split(","));

/** UI-independent so closing Settings doesn't stop a playing track. The
 * latest Game owns the session. Late callbacks from old elements are ignored. */
export class CarRadio {
  private state = initial;
  private owner?: object;
  private readonly listeners = new Set<() => void>();
  private audio?: HTMLAudioElement;
  private source?: string;
  private request = 0;

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  attach(owner: object) {
    if (this.owner) this.detach(this.owner);
    this.owner = owner;
  }

  detach(owner: object) {
    if (owner !== this.owner) return;
    this.owner = undefined;
    this.release();
    this.publish({ ...initial, vehicle: undefined, volume: this.state.volume });
  }

  setVehicle(owner: object, vehicle?: string) {
    if (owner !== this.owner || vehicle === this.state.vehicle) return;
    this.release();
    this.publish({ vehicle, files: [], index: 0, status: "off" });
  }

  setBlocked(owner: object, blocked: boolean, muted: boolean) {
    if (owner !== this.owner || (blocked === this.state.blocked && muted === this.state.muted)) return;
    if (blocked || muted) this.pause();
    this.publish({ blocked, muted });
  }

  choose(files: FileList | readonly File[]) {
    if (!this.state.vehicle || !files.length) return;
    const valid = Array.from(files).filter(file => file instanceof File && file.size > 0 &&
      formats.has(file.name.slice(file.name.lastIndexOf(".")).toLowerCase()) &&
      (!file.type || file.type.startsWith("audio/")) && !/mpegurl|playlist/i.test(file.type));
    this.release();
    this.publish({ files: valid, index: 0, status: valid.length ? "off" : "error" });
  }

  setVolume(volume: number) {
    if (!Number.isFinite(volume)) return;
    volume = Math.min(1, Math.max(0, volume));
    if (this.audio) this.audio.volume = volume;
    this.publish({ volume });
  }

  select(index: number) {
    if (!this.state.files[index] || index === this.state.index) return;
    const playing = this.state.status === "playing" || this.state.status === "starting";
    this.release();
    this.publish({ index, status: "off" });
    if (playing) this.play();
  }

  play() {
    const { vehicle, blocked, muted, status, files, index, volume } = this.state;
    const file = files[index];
    if (!vehicle || blocked || muted || !file || status === "playing" || status === "starting") return;
    const request = ++this.request;
    this.publish({ status: "starting" });
    try {
      if (!this.audio) {
        const element = this.audio = new Audio();
        element.preload = "none";
        element.volume = volume;
        this.source = URL.createObjectURL(file);
        element.src = this.source;
        element.onended = () => {
          if (element !== this.audio) return;
          const next = this.state.index + 1;
          if (next < this.state.files.length) this.select(next);
          else this.stop();
        };
        element.onerror = () => {
          if (element === this.audio) this.fail();
        };
      }
      void this.audio.play().then(() => {
        if (request === this.request) this.publish({ status: "playing" });
      }, () => {
        if (request === this.request) this.fail();
      });
    } catch {
      this.fail();
    }
  }

  pause() {
    if (!this.audio || this.state.status === "paused") return;
    this.request++;
    this.audio.pause();
    this.publish({ status: "paused" });
  }

  stop() {
    this.release();
    this.publish({ status: "off" });
  }

  private fail() {
    this.release();
    this.publish({ status: "error" });
  }

  private release() {
    this.request++;
    const audio = this.audio;
    if (audio) {
      this.audio = undefined;
      audio.onerror = audio.onended = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    if (this.source) URL.revokeObjectURL(this.source);
    this.source = undefined;
  }
}

export const carRadio = new CarRadio();
