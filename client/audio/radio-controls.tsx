import { useRef, useState, useSyncExternalStore } from "react";
import { useLocale } from "../i18n";
import { audioTypes, carRadio } from "./car-radio";

// Public station home pages only. The game never requests a station's media.
const stations = [
  ["Radiožurnál", "https://radiozurnal.rozhlas.cz/"],
  ["Rádio Praha", "https://praha.rozhlas.cz/"],
  ["Radio Wave", "https://wave.rozhlas.cz/"],
  ["Český rozhlas Plus", "https://plus.rozhlas.cz/"],
  ["Dvojka", "https://dvojka.rozhlas.cz/"],
  ["Radiožurnál Sport", "https://sport.rozhlas.cz/"],
] as const;

export function CarRadioControls() {
  const cs = useLocale() === "cs";
  const { vehicle, blocked, muted, status, files, index, volume } =
    useSyncExternalStore(carRadio.subscribe, carRadio.snapshot, carRadio.snapshot);
  const input = useRef<HTMLInputElement>(null);
  const [station, setStation] = useState(0);
  if (!vehicle) return null;
  const playing = status === "playing" || status === "starting";
  const percent = Math.round(volume * 100);
  const message = muted ? (cs ? "Zvuk hry je ztlumený." : "Game audio is muted.")
    : blocked ? (cs ? "Přehrávání pozastaveno." : "Playback suspended.")
    : status === "error" ? (cs ? "Soubor nelze přehrát. Zkus jinou nahrávku." : "Cannot play this file. Try another recording.")
    : cs ? "Pouze z tohoto zařízení. Vystoupením se výběr smaže." : "Local files only. Leaving the car clears the selection.";
  return (
    <fieldset className="hud-preferences" data-car-radio="">
      <legend>{cs ? "Autorádio" : "Car radio"}</legend>
      <input type="file" ref={input} hidden multiple accept={audioTypes}
        aria-label={cs ? "Místní nahrávky" : "Local recordings"}
        onChange={event => {
          const field = event.currentTarget;
          if (field.files) carRadio.choose(field.files);
          field.value = "";
        }} />
      <div className="hud-presets">
        <button type="button" onClick={() => input.current?.click()}>
          {cs ? "Vybrat nahrávky" : "Choose recordings"}
        </button>
        {files.length > 0 && <>
          <button type="button" disabled={muted || blocked} onClick={() => playing ? carRadio.pause() : carRadio.play()}>
            {playing ? (cs ? "Pauza" : "Pause") : (cs ? "Přehrát" : "Play")}
          </button>
          <button type="button" disabled={status === "off"} onClick={() => carRadio.stop()}>
            {cs ? "Vypnout" : "Stop"}
          </button>
        </>}
      </div>
      {files.length > 0 && (
        <select aria-label={cs ? "Vybraná nahrávka" : "Selected recording"} value={index}
          style={{ minWidth: 0, width: "100%" }} onChange={event => carRadio.select(Number(event.currentTarget.value))}>
          {files.map((file, i) => <option key={i} value={i}>{file.name}</option>)}
        </select>
      )}
      <small role="status">{message}</small>
      <label className="hud-level">
        <span>{cs ? "Hlasitost autorádia" : "Car radio volume"}</span>
        <span aria-hidden="true">{percent} %</span>
        <input type="range" min={0} max={100} value={percent}
          aria-valuetext={percent + " %"}
          onChange={event => carRadio.setVolume(event.currentTarget.valueAsNumber / 100)} />
      </label>
      <label className="hud-level">
        <span>{cs ? "Český rozhlas mimo hru" : "Czech Radio outside the game"}</span>
        <select value={station} onChange={event => setStation(Number(event.currentTarget.value))}
          style={{ gridColumn: "1 / -1", minWidth: 0, width: "100%" }}>
          {stations.map(([name], i) => <option key={name} value={i}>{name}</option>)}
        </select>
      </label>
      <a href={stations[station][1]} target="_blank" rel="noopener noreferrer"
        style={{ color: "var(--jantar-accent)", fontSize: "var(--ui-control)" }}>
        {cs ? "Otevřít stanici na nové kartě" : "Open station in a new tab"} ↗
      </a>
      <small>{cs ? "Hlasitost i vypnutí živého vysílání ovládá web stanice."
        : "Use the station website to adjust volume and stop live radio."}</small>
    </fieldset>
  );
}
