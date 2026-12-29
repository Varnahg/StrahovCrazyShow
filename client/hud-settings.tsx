import { memo, useCallback, useState, useSyncExternalStore, type CSSProperties } from "react";
import { getAudioSettings, setAudioSettings, subscribeAudioSettings } from "./audio/settings";
import { CarRadioControls } from "./audio/radio-controls";
import { t, useLocale } from "./i18n";

export type HudSettings = Readonly<{
  opacity: number;
  details: boolean;
  minimap: boolean;
}>;

const storageKey = "strahov.hud.v1";
export const defaultHud: HudSettings = { opacity: 70, details: true, minimap: true };

export function readHudSettings(): HudSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (!saved || typeof saved !== "object") return defaultHud;
    return {
      opacity: Number.isInteger(saved.opacity) && saved.opacity >= 0 && saved.opacity <= 100
        ? saved.opacity : defaultHud.opacity,
      details: typeof saved.details === "boolean" ? saved.details : defaultHud.details,
      minimap: typeof saved.minimap === "boolean" ? saved.minimap : defaultHud.minimap,
    };
  } catch {
    return defaultHud;
  }
}

export function useHudSettings() {
  const [settings, setSettings] = useState(readHudSettings);
  const update = useCallback((next: HudSettings) => {
    setSettings(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch { /* The preference still applies to this session. */ }
  }, []);
  return [settings, update] as const;
}

export function hudAttributes(settings: HudSettings) {
  return {
    style: { "--hud-opacity": settings.opacity / 100 } as CSSProperties,
    "data-hud-background": settings.opacity === 100 ? "solid" : settings.opacity < 65 ? "light" : "glass",
    "data-hud-details": settings.details ? "all" : "essential",
    "data-hud-map": settings.minimap ? "show" : "hide",
  };
}

const SoundControls = memo(function SoundControls() {
  useLocale();
  const { volume, muted } = useSyncExternalStore(subscribeAudioSettings, getAudioSettings, getAudioSettings);
  const percent = Math.round(volume * 100);
  return (
    <fieldset className="hud-preferences">
      <legend>{t("Zvuk hry")}</legend>
      <label className="hud-level">
        <span>{t("Hlasitost")}</span>
        <span aria-hidden="true">{percent} %</span>
        <input type="range" min={0} max={100} value={percent}
          aria-valuetext={percent + " %"}
          onChange={event => setAudioSettings({ volume: event.currentTarget.valueAsNumber / 100 })} />
      </label>
      <label className="hud-switch">
        <input type="checkbox" checked={muted}
          onChange={event => setAudioSettings({ muted: event.currentTarget.checked })} />
        {t("Ztlumit zvuk hry")}
      </label>
    </fieldset>
  );
});

export const HudSettingsPanel = memo(function HudSettingsPanel({
  settings, onChange,
}: {
  settings: HudSettings;
  onChange: (value: HudSettings) => void;
}) {
  useLocale();
  return (
    <div className="hud-settings">
      <fieldset className="hud-preferences">
        <legend>{t("Herní rozhraní")}</legend>
        <label className="hud-level">
          <span>{t("Krytí pozadí HUD")}</span>
          <span aria-hidden="true">{settings.opacity} %</span>
          <input type="range" min={0} max={100} value={settings.opacity}
            aria-valuetext={settings.opacity + " %"}
            onChange={event => onChange({ ...settings, opacity: event.currentTarget.valueAsNumber })} />
        </label>
        <div className="hud-presets">
          {([[0, "Průhledné"], [defaultHud.opacity, "Jemné"], [100, "Neprůhledné"]] as const).map(([opacity, label]) => (
            <button type="button" key={opacity} aria-pressed={settings.opacity === opacity}
              onClick={() => onChange({ ...settings, opacity })}>{t(label)}</button>
          ))}
        </div>
        <label className="hud-switch">
          <input type="checkbox" checked={settings.minimap}
            onChange={event => onChange({ ...settings, minimap: event.currentTarget.checked })} />
          {t("Minimapa")}
        </label>
        <label className="hud-switch">
          <input type="checkbox" checked={settings.details}
            onChange={event => onChange({ ...settings, details: event.currentTarget.checked })} />
          {t("Čas, počasí, FPS a doplňující údaje")}
        </label>
      </fieldset>
      <SoundControls />
      <CarRadioControls />
    </div>
  );
});
