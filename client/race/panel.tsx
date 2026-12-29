import { useEffect, useSyncExternalStore } from "react";
import { RACE_COLORS, RACE_LIMIT, RACE_MAX_LAPS, type RaceFrame, type RaceStyle } from "../../shared/race/contract";
import { RACE_ENTRY } from "../../shared/race/entry";
import { TRACK, TRACK_LENGTH, GATES } from "../../shared/race/track";
import type { RaceSession } from "./session";

const styles: RaceStyle[] = ["sport", "stripe", "club"];
const colors = [
  ["Červená", "Modrá", "Žlutá", "Zelená", "Fialová", "Bílá", "Antracit", "Růžová"],
  ["Red", "Blue", "Yellow", "Green", "Purple", "White", "Anthracite", "Pink"],
];

export function raceTime(ms: number | null) {
  if (ms === null) return "–:––.–––";
  const n = Math.round(ms);
  return Math.floor(n / 60000) + ":" + String(Math.floor(n / 1000) % 60).padStart(2, "0") + "." + String(n % 1000).padStart(3, "0");
}

const route = TRACK.filter((_, i) => i % 4 === 0);
const xs = route.map(p => p.x), zs = route.map(p => p.z);
const left = Math.min(...xs) - 32, top = Math.min(...zs) - 32;
const bounds = [left, top, Math.max(...xs) - left + 32, Math.max(...zs) - top + 32].join(" ");
const outline = "M" + route.map(p => p.x.toFixed(1) + "," + p.z.toFixed(1)).join(" ") + "Z";
function CircuitMap({ frame, you }: { frame: RaceFrame; you: number }) {
  const me = frame.drivers.find(d => d.slot === you)!;
  const gate = GATES[me.nextGate];
  return <svg className="rc-plan" viewBox={bounds} aria-hidden="true">
    <path d={outline} fill="none" stroke="#101822" strokeWidth="26" />
    <path d={outline} fill="none" stroke="#f1f3eb" strokeWidth="11" />
    <circle cx={gate.x} cy={gate.z} r="23" stroke="#ffdc39" strokeWidth="6" fill="none" />
    {frame.drivers.map(d => d !== me && <circle key={d.slot} cx={d.x} cy={d.z} r="13"
      stroke="#091017" strokeWidth="5" fill={RACE_COLORS[d.color]} />)}
    <path d="M0 26L-18 -16 0 -9 18 -16Z" transform={`translate(${me.x} ${me.z}) rotate(${-me.yaw * 180 / Math.PI})`}
      fill="#ffdc39" stroke="#101822" strokeWidth="5" />
  </svg>;
}

const driving = new Set(["KeyW","KeyS","KeyD","KeyA","ArrowUp","ArrowLeft","ArrowRight","ArrowDown","Space","ShiftLeft","ShiftRight"]);
function useKeys(session: RaceSession, active: boolean) {
  useEffect(() => {
    if (!active) return;
    function keyboard(e: KeyboardEvent) {
      const v = session.snapshot();
      const down = e.type === "keydown";
      if (!v || (down && (e.metaKey || e.ctrlKey || e.altKey))) return;
      if (!down && driving.has(e.code)) session.controls.hold(e.code, false);
      const inCar = !v.confirmExit && (v.frame.phase === "running" || v.frame.phase === "countdown");
      if (e.code === "Escape") {
        if (down && !e.repeat) session.toggleExit();
      } else if (inCar && driving.has(e.code)) {
        session.controls.hold(e.code, down);
      } else if (inCar && (e.code === "KeyV" || e.code === "KeyR")) {
        if (down && !e.repeat) {
          if (e.code === "KeyV") session.toggleCamera();
          else session.action({ type: "reset" });
        }
      } else if (!["KeyT","KeyE","KeyM","KeyG","KeyJ","KeyF"].includes(e.code)) return;
      e.stopPropagation();
      e.preventDefault();
    }
    window.addEventListener("keydown", keyboard, true);
    window.addEventListener("keyup", keyboard, true);
    window.addEventListener("blur", session.neutral);
    document.addEventListener("visibilitychange", session.neutral);
    return () => {
      window.removeEventListener("keydown", keyboard, true);
      window.removeEventListener("keyup", keyboard, true);
      window.removeEventListener("blur", session.neutral);
      document.removeEventListener("visibilitychange", session.neutral);
    };
  }, [session, active]);
}

type Props = {
  session: RaceSession;
  stats: { x: number; z: number; yaw: number; vehicle: boolean } | null;
  showEntry: boolean;
  join: () => void;
  english: boolean;
};

export function RacePanel({ session, stats, showEntry, join, english }: Props) {
  const v = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  useKeys(session, !!v);
  const t = (cs: string, en: string) => english ? en : cs;
  const title = t("Strahovský okruh", "Strahov Circuit");
  if (!v) {
    if (!showEntry || !stats || stats.vehicle) return null;
    const dx = RACE_ENTRY.x - stats.x, dz = RACE_ENTRY.z - stats.z;
    const distance = Math.hypot(dx, dz);
    if (distance > 55) return null;
    const near = distance <= RACE_ENTRY.radius;
    const direction = stats.yaw - Math.atan2(dx, dz);
    return <div className="race-host rc-entry">
      <button type="button" disabled={!near} onClick={join}>
        <i className="rc-flag"/>{title}
        {near ? <><kbd>E</kbd>{t("Přidat se", "Join")}</> :
          <><b style={{ transform: "rotate(" + direction + "rad)" }}>↑</b>{Math.round(distance)} m</>}
      </button>
    </div>;
  }
  const { frame, you, loaded } = v;
  const { phase, laps, drivers } = frame;
  const me = drivers.find(d => d.slot === you)!;
  const host = frame.host === you;
  const lobby = phase === "lobby";
  const finish = phase === "results";
  const entrants = frame.entrants ?? drivers.length;
  const standings = finish && frame.finishers
    ? [...frame.finishers.map(d => ({ ...d, lap: laps, ready: true })),
        ...drivers.filter(d => d.finishMs === null)]
    : drivers;
  const choose = (color: number, style: RaceStyle) => session.action({ type: "choose", color, style });
  const exit = () => session.action({ type: "leave" });
  const hold = (code: string, label: string) => <button type="button"
    onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); session.controls.hold(code, true); }}
    onLostPointerCapture={() => session.controls.hold(code, false)}
    onPointerCancel={() => session.controls.hold(code, false)}
    onPointerUp={() => session.controls.hold(code, false)}>{label}</button>;
  const roster = <ol className="rc-roster">
    {standings.map(d => <li key={d.slot} aria-current={d.slot === you}>
      <strong>{lobby ? String(d.slot + 1).padStart(2,"0") : d.rank + "."}</strong>
      <i style={{ backgroundColor: RACE_COLORS[d.color] }} />
      <span>{d.name}{d.slot === you && t(" · Ty", " · You")}</span>
      {lobby && d.slot === frame.host && <small>{t("Pořadatel", "Host")}</small>}
      {lobby ? <b className={d.ready ? "rc-good" : ""}>{d.ready ? "✓" : "…"}</b> :
        <b>{d.finishMs !== null ? raceTime(d.finishMs) : finish ? "DNF" : d.lap + "/" + laps}</b>}
    </li>)}
  </ol>;
  return <section className={"race-host rc-" + phase} aria-label={title}>
    {(lobby || finish) && <div className="rc-brand"><i className="rc-flag"/><h1>{title}</h1></div>}
    {!finish && <button className="rc-close" type="button" onClick={() => session.toggleExit()}>
      {t("Odejít", "Exit")} <kbd>Esc</kbd>
    </button>}
    {lobby ? <>
      <div className="rc-card rc-garage">
        <small>{t("Garáž", "Garage")}　/　{(TRACK_LENGTH / 1000).toFixed(2)} km</small>
        <h2>Octavia RS <em>2.0</em></h2>
        <p>{t("Všechny vozy mají stejný výkon. Vyber si vzhled.", "Equal performance for everyone. Pick your look.")}</p>
        <div className="rc-styles">{styles.map((style, i) => <button key={style} type="button"
          aria-pressed={style === me.style} onClick={() => choose(me.color, style)}>
          {["Sport", t("Pruhy", "Stripes"), "Club"][i]}
        </button>)}</div>
        <small>{t("Lak", "Paint")}　/　{colors[+english][me.color]}</small>
        <div className="rc-paint">{RACE_COLORS.map((color, i) => <button key={color} type="button"
          aria-label={colors[+english][i]} aria-pressed={i === me.color} style={{ backgroundColor: color }}
          onClick={() => choose(i, me.style)}/>)}</div>
        <div className="rc-laps"><span>{t("Počet kol", "Laps")}</span>
          <button type="button" disabled={!host || laps <= 1} aria-label={t("Méně kol", "Fewer laps")}
            onClick={() => session.action({ type: "laps", laps: laps - 1 })}>−</button>
          <b>{laps}</b>
          <button type="button" disabled={!host || laps >= RACE_MAX_LAPS} aria-label={t("Více kol", "More laps")}
            onClick={() => session.action({ type: "laps", laps: laps + 1 })}>+</button>
        </div>
        <button type="button" className={me.ready ? "" : "rc-primary"} disabled={!loaded}
          onClick={() => session.action({ type: "ready", ready: !me.ready })}>
          {me.ready ? t("Zrušit připravenost", "Cancel ready") : t("Jsem připraven", "Ready")}
        </button>
        {host && <button type="button" className="rc-primary" disabled={!loaded || !drivers.every(d => d.ready)}
          onClick={() => session.action({ type: "start" })}>
          {drivers.length === 1 ? t("Spustit časovku", "Start time trial") : t("Odstartovat závod", "Start race")}　↗
        </button>}
        {v.error && <p role="alert">{v.error}</p>}
      </div>
      <div className="rc-card rc-grid">
        <small>{t("Startovní rošt", "Starting grid")}　{drivers.length} / {RACE_LIMIT}</small>
        {roster}
        <CircuitMap frame={frame} you={you}/>
        <p>{t("Přátelé se připojí u stejné brány před startem.", "Friends can join at the same gate before the start.")}</p>
      </div>
      <div className="rc-tips"><kbd>WASD</kbd> {t("řízení", "drive")}　<kbd>Space</kbd> drift　<kbd>Shift</kbd> turbo　<kbd>R</kbd> reset　<kbd>V</kbd> {t("kamera", "camera")}</div>
    </> : finish ? <div className="rc-card rc-results">
      <small>{t("Výsledky", "Results")}　/　{laps} × {(TRACK_LENGTH / 1000).toFixed(2)} km</small>
      <h2>{me.finishMs === null ? t("Čas vypršel", "Time up") : entrants > 1 ?
        t(me.rank + ". místo", "P" + me.rank) : raceTime(me.finishMs)}</h2>
      {roster}
      <p>{t("Tvé nejlepší kolo", "Your best lap")}　{raceTime(me.bestMs)}</p>
      <button className="rc-primary" type="button" onClick={exit}>
        {t("Zpět na Strahov", "Return to Strahov")}　{Math.ceil(frame.remainingMs / 1000)} s
      </button>
    </div> : <>
      <div className="rc-card rc-standing">
        <small>{t("Pořadí", "Position")}　{me.rank} / {entrants}</small>
        {roster}
      </div>
      <div className="rc-timing">
        <small>{t("Kolo", "Lap")}　{me.lap} / {laps}</small>
        <strong>{raceTime(me.finishMs ?? frame.elapsedMs)}</strong>
        <span>{t("Nejlepší", "Best")}　{raceTime(me.bestMs)}</span>
      </div>
      {phase === "countdown" ? <div className="rc-callout">{frame.countdown || 1}</div> :
        me.finishMs !== null ? <div className="rc-callout">{t("V cíli", "Finished")} · {me.rank}.</div> :
        me.wrongWay ? <div className="rc-callout">{t("Opačný směr", "Wrong way")}</div> :
        frame.elapsedMs < 900 ? <div className="rc-callout">{t("Jeď!", "Go!")}</div> : null}
      <div className="rc-map"><CircuitMap frame={frame} you={you}/>
        <span>{t("Brána", "Gate")} {me.nextGate || GATES.length} / {GATES.length}</span></div>
      <div className="rc-dash">
        <div><strong>{Math.round(Math.abs(me.speed) * 3.6)}</strong> km/h</div>
        <div className="rc-charge">{[0,1,2].map(n => <i key={n}>
          <b style={{ width: Math.min(100, Math.max(0, (me.charge - n) * 100)) + "%" }}/></i>)}</div>
        <small>{me.boosting ? "Turbo!" : me.drifting ? "Drift +" : me.charge >= 1 ? "Shift · Turbo" : "Space · Drift"}</small>
      </div>
      <div className="rc-tools">
        <button type="button" onClick={() => session.action({ type: "reset" })}>R · Reset</button>
        <button type="button" onClick={() => session.toggleCamera()}>V · {v.cockpit ? t("Za autem", "Chase") : t("Kokpit", "Cockpit")}</button>
      </div>
      <div className="rc-touch">
        {hold("ArrowLeft","◀")}{hold("ArrowRight","▶")}{hold("Space","Drift")}
        {hold("ShiftLeft","Turbo")}{hold("ArrowDown","▼")}{hold("ArrowUp","▲")}
      </div>
    </>}
    {v.confirmExit && <div className="rc-overlay"><div className="rc-card" role="dialog" aria-modal="true">
      <h2>{t("Opustit závod?", "Leave the race?")}</h2>
      <p>{t("Závod dál běží. Vrátíš se na parkoviště.", "The race continues. You will return to the car park.")}</p>
      <button type="button" onClick={exit}>{t("Odejít", "Leave")}</button>
      <button type="button" className="rc-primary" onClick={() => session.toggleExit()}>{t("Zpět za volant", "Resume")}</button>
    </div></div>}
    {(!loaded || v.leaving) && <div className="rc-overlay" role="status">
      <i className="rc-flag"/>{v.leaving ? t("Zpět na Strahov…", "Returning…") : t("Připravuji okruh…", "Preparing track…")}
      {!v.leaving && <button type="button" onClick={exit}>{t("Odejít", "Leave")}</button>}
    </div>}
  </section>;
}
