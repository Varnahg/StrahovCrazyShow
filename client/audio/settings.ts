export type AudioSettings = Readonly<{ volume: number; muted: boolean }>;

const key = "strahov.audio.v1";
const defaults: AudioSettings = Object.freeze({ volume: 0.75, muted: false });
const listeners = new Set<() => void>();
let settings: AudioSettings | undefined;

function normalized(value: Partial<AudioSettings>, fallback: AudioSettings): AudioSettings {
  const volume = typeof value?.volume === "number" && Number.isFinite(value.volume)
    ? Math.max(0, Math.min(1, value.volume)) : fallback.volume;
  const muted = typeof value?.muted === "boolean" ? value.muted : fallback.muted;
  return volume === fallback.volume && muted === fallback.muted
    ? fallback : Object.freeze({ volume, muted });
}

// The HUD and the current Game share the same immutable snapshot, even if
// storage is disabled. Neither rendering nor playback polls localStorage.
export function getAudioSettings(): AudioSettings {
  if (!settings) {
    try {
      settings = normalized(JSON.parse(localStorage.getItem(key) ?? "{}"), defaults);
    } catch {
      settings = defaults;
    }
  }
  return settings;
}

export function setAudioSettings(patch: Partial<AudioSettings>): AudioSettings {
  const next = normalized(patch, getAudioSettings());
  if (next !== settings) {
    settings = next;
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Keep session settings in restricted browsing contexts.
    }
    for (const listener of listeners) listener();
  }
  return next;
}

export function subscribeAudioSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
