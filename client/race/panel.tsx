import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { RACE_COLORS, RACE_LIMIT, RACE_MAX_LAPS, type RaceDriver, type RaceFrame, type RaceStyle } from "../../shared/race/contract";
import { RACE_ENTRY } from "../../shared/race/entry";
import { RACE_TRACKS, raceTrack, type RaceTrack } from "../../shared/race/route-catalog";
import { HALF_WIDTH } from "../../shared/race/track";
import { canSelectTrack, type RaceSession } from "./session";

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

// The courtyard is a fraction of the full circuit. Keep symbols the same
// size on screen while drawing markers in the same XZ space as the track.
const plans = RACE_TRACKS.map(({ track }) => {
  const xs = track.map(p => p.x), zs = track.map(p => p.z);
  const left = Math.min(...xs), top = Math.min(...zs);
  const width = Math.max(...xs) - left, height = Math.max(...zs) - top;
  const scale = Math.max(width, height) / 800;
  const pad = HALF_WIDTH + 32 * scale;
  const bounds = [left - pad, top - pad, width + 2 * pad, height + 2 * pad].join(" ");
  const outline = "M" + track.map(p => p.x.toFixed(1) + "," + p.z.toFixed(1)).join(" ") + "Z";
  return { bounds, outline, scale };
});

function CircuitMap({ course, frame, me }: { course: RaceTrack; frame: RaceFrame; me: RaceDriver }) {
  const { bounds, outline, scale } = plans[course.id];
  const gate = course.gates[me.nextGate];
  return <svg className="rc-plan" viewBox={bounds} aria-hidden="true">
    <path d={outline} fill="none" stroke="var(--jantar-recess)" strokeWidth={26 * scale} />
    <path d={outline} fill="none" stroke="var(--jantar-ink)" strokeWidth={11 * scale} />
    {gate && <circle cx={gate.x} cy={gate.z} r={23 * scale} stroke="var(--jantar-accent)" strokeWidth={6 * scale} fill="none" />}
    {frame.drivers.map(d => d !== me && <circle key={d.slot} cx={d.x} cy={d.z} r={13 * scale}
      stroke="var(--jantar-recess)" strokeWidth={5 * scale} fill={RACE_COLORS[d.color]} />)}
    <path d="M0 26L-18 -16 0 -9 18 -16Z" transform={`translate(${me.x} ${me.z}) rotate(${-me.yaw * 180 / Math.PI}) scale(${scale})`}
      fill="var(--jantar-accent)" stroke="var(--jantar-recess)" strokeWidth="5" />
  </svg>;
}

const driving = new Set(["KeyW","KeyS","KeyD","KeyA","ArrowUp","ArrowLeft","ArrowRight","ArrowDown","Space","ShiftLeft","ShiftRight"]);
function useKeys(session: RaceSession, active: boolean) {
  useEffect(() => {
    if (!active) return;
    function keyboard(e: KeyboardEvent) {
      const v = session.snapshot();
      const down = e.type === "keydown";
      if (!v || v.leaving || (down && (e.metaKey || e.ctrlKey || e.altKey))) return;
      if (!down && driving.has(e.code)) session.controls.hold(e.code, false);
      const inCar = v.loaded && !v.confirmExit && (v.frame.phase === "running" || v.frame.phase === "countdown");
      if (e.code === "Escape") {
        if (down && !e.repeat) session.toggleExit();
      } else if (inCar && driving.has(e.code)) {
        if (down) session.controls.hold(e.code, true);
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

type Translate = (cs: string, en: string) => string;
type View = NonNullable<ReturnType<RaceSession["snapshot"]>>;
type PanelProps = { session: RaceSession; view: View; me: RaceDriver; t: Translate };

function Popup({ title, children, onCancel, closeLabel }: {
  title: string; children: ReactNode; onCancel: () => void; closeLabel: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Never let an unintentional Enter activate the leave button.
    dialog.querySelector("h2")?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  return <dialog className="rc-card home-dialog home-glass" ref={ref} aria-labelledby={titleId}
    onCancel={e => { e.preventDefault(); onCancel(); }}>
    <header>
      <h2 id={titleId} tabIndex={-1}>{title}</h2>
      <button type="button" className="rc-dismiss" onClick={onCancel} title={closeLabel} aria-label={closeLabel}>
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M4 4L16 16M4 16L16 4"/></svg>
      </button>
    </header>
    {children}
  </dialog>;
}

// A light top view of the selected paint and roof decal, not a second preview scene.
function PaintPreview({ color, style }: Pick<RaceDriver,"color"|"style">) {
  const checks = useId();
  const paint = RACE_COLORS[color];
  return <svg className="rc-preview" viewBox="0 0 138 60" aria-hidden="true">
    <g fill={paint} stroke="rgba(255,255,255,.32)">
      <path d="M9 10Q12 6 22 6H103Q123 6 131 15Q136 30 131 45Q123 54 103 54H22Q12 54 9 50Q3 30 9 10Z"/>
      <path d="M95 9L86 2H83L85 9ZM95 51L86 58H83L85 51Z"/>
    </g>
    <path d="M19 11L43 9H93Q108 30 93 51H43L19 49Q13 30 19 11Z" fill="#12191e"/>
    <path d="M19 12L37 16V44L19 48M84 16L93 10Q106 30 93 50L84 44Z" fill="#3c484f"/>
    <path d="M38 16H82Q88 30 82 44H38Z" fill={paint}/>
    {style === "stripe" && <path d="M37 27H86M37 33H86M102 27H132M102 33H132"
      stroke={color===5 || color===2 ? "#101825" : "#fff8ec"} strokeWidth="4"/>}
    {style === "club" && <>
      <defs><pattern id={checks} patternUnits="userSpaceOnUse" width="10" height="10">
        <path fill="#fff8ec" d="M0 0h10v10H0z"/><path fill="#101825" d="M0 0h5v5H0zM5 5h5v5H5z"/>
      </pattern></defs>
      <path fill={"url(#" + checks + ")"} d="M45 15h30v30H45zM106 20h20v20h-20z"/>
      <path fill="#101825" d="M5 8h6v44H5z"/>
    </>}
    <path d="M12 12H114M12 48H114" stroke="#fff" opacity=".28"/>
    <path d="M119 10L128 14L132 21L126 19ZM119 50L128 46L132 39L126 41Z" fill="#fff8ec"/>
    <path d="M10 12L14 10L11 21H8ZM10 48L14 50L11 39H8Z" fill="#f35140"/>
  </svg>;
}

function Standings({ frame, you, t }: { frame: RaceFrame; you: number; t: Translate }) {
  const results = frame.phase === "results";
  const standings = results && frame.finishers
    ? [...frame.finishers.map(d => ({ ...d, lap: frame.laps })),
        ...frame.drivers.filter(d => d.finishMs === null)]
    : frame.drivers;
  return <ol className="rc-roster">
    {standings.map(d => <li key={d.slot} aria-current={d.slot === you}>
      <strong>{d.rank}.</strong>
      <i style={{ backgroundColor: RACE_COLORS[d.color] }} />
      <span>{d.name}{d.slot === you && t(" · Ty", " · You")}</span>
      <b>{d.finishMs !== null ? raceTime(d.finishMs) : results ? "DNF" : d.lap + "/" + frame.laps}</b>
    </li>)}
  </ol>;
}

function othersReady({ frame, you }: View) {
  return frame.drivers.every(driver => driver.slot === you || driver.ready);
}

/** The host confirms their own participation by pressing Start.
 * The ordered socket delivers that consent first. Only the server starts the heat. */
export function confirmRace(session: RaceSession, shown?: RaceFrame) {
  const view = session.snapshot();
  if (!view?.loaded || view.leaving || view.frame.phase !== "lobby") return;
  const { heat, host, lapRevision } = view.frame;
  // Never reinterpret a click on an old Ready button as Start or consent to a new course.
  if (lapRevision === undefined || (shown &&
      (shown.heat !== heat || shown.host !== host || shown.lapRevision !== lapRevision ||
       (shown.trackId ?? 0) !== (view.frame.trackId ?? 0)))) return;
  const me = view.frame.drivers.find(d => d.slot === view.you);
  if (!me) return;
  if (shown && (shown.drivers.find(d => d.slot === view.you)?.ready !== me.ready ||
      (shown.drivers.length === 1) !== (view.frame.drivers.length === 1))) return;
  if (host !== me.slot) {
    session.action({ type: "ready", lapRevision, ready: !me.ready });
    return;
  }
  if (!othersReady(view)) return;
  if (!me.ready) session.action({ type: "ready", lapRevision, ready: true });
  session.action({ type: "start", lapRevision });
}

function TrackPicker({ course, session, editable, t }: {
  course: RaceTrack; session: RaceSession; editable: boolean; t: Translate;
}) {
  const { bounds, outline, scale } = plans[course.id];
  const start = course.track[0];
  return <div className="rc-track">
    <svg viewBox={bounds} aria-hidden="true">
      <path d={outline} fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth={21 * scale} />
      <circle cx={start.x} cy={start.z} r={31 * scale} fill="var(--jantar-ink)"
        stroke="var(--jantar-recess)" strokeWidth={10 * scale} />
    </svg>
    <div>
      <small>{t("Trať", "Track")} · {Math.round(course.length)} {t("m na kolo", "m per lap")}</small>
      {editable ? <select aria-label={t("Trať", "Track")} value={course.id}
        onChange={e => session.action({ type: "track", trackId: Number(e.currentTarget.value) })}>
        {RACE_TRACKS.map(route => <option key={route.id} value={route.id}>{t(route.name, route.nameEn)}</option>)}
      </select> : <strong>{t(course.name, course.nameEn)}</strong>}
    </div>
  </div>;
}

function Grid({ session, view, me, t, english }: PanelProps & { english: boolean }) {
  const { frame, you, loaded } = view;
  const { drivers, laps } = frame;
  const course = raceTrack(frame.trackId);
  const host = frame.host === you;
  const solo = drivers.length === 1;
  const ready = othersReady(view);
  const choose = (color: number, style: RaceStyle) => session.action({ type: "choose", color, style });
  const action = host
    ? solo ? t("Spustit časovku", "Start time trial") : t("Spustit závod", "Start race")
    : me.ready ? t("Zrušit připravenost", "Cancel ready") : t("Jsem připraven", "Ready");
  const hint = !loaded ? t("Připravuji okruh…", "Preparing track…")
    : solo ? t("Další hráči se připojí u stejné brány.", "Other drivers can join at this gate.")
    : host ? (ready ? t("Všichni jsou připraveni.", "Everyone is ready.")
      : t("Čekáme na potvrzení ostatních.", "Waiting for everyone to confirm."))
    : me.ready ? t("Pořadatel spustí závod pro všechny.", "The host starts everyone together.")
      : t("Vyber si vzhled vozu a potvrď účast.", "Choose your look and confirm your entry.");
  const palette = colors[english ? 1 : 0];
  return <Popup title={t("Strahovský okruh", "Strahov Circuit")} closeLabel={t("Odejít ze závodu", "Leave race")}
    onCancel={() => session.action({ type: "leave" })}>
    <div className="rc-options">
      <div className="rc-car">
        <PaintPreview color={me.color} style={me.style} />
        <div><strong>Škoda Octavia RS 2.0</strong>
          <p>{t("Stejný výkon pro všechny", "Equal performance for everyone")}</p>
        </div>
      </div>
      <div className="rc-styles" role="group" aria-label={t("Polep", "Livery")}>
        {styles.map((style, i) => <button key={style} type="button" aria-pressed={style === me.style}
          onClick={() => choose(me.color, style)}>{["Sport", t("Pruhy", "Stripes"), "Club"][i]}</button>)}
      </div>
      <div className="rc-paint" role="group" aria-label={t("Barva karoserie", "Body colour")}>
        {RACE_COLORS.map((color, i) => <button key={color} type="button" title={palette[i]}
          aria-label={palette[i]} aria-pressed={i === me.color} onClick={() => choose(i, me.style)}>
          <i style={{ backgroundColor: color }}/>
        </button>)}
      </div>
      <TrackPicker course={course} session={session} editable={canSelectTrack(view)} t={t}/>
      <div className="rc-laps">
        <div><strong>{t("Počet kol", "Laps")}</strong>
          <small>{(course.length * laps / 1000).toFixed(2).replace(".", t(",", "."))} km</small></div>
        {host && <button type="button" disabled={laps <= 1} aria-label={t("Méně kol", "Fewer laps")}
          onClick={() => session.action({ type: "laps", laps: laps - 1 })}>−</button>}
        <b>{laps}</b>
        {host && <button type="button" disabled={laps >= RACE_MAX_LAPS} aria-label={t("Více kol", "More laps")}
          onClick={() => session.action({ type: "laps", laps: laps + 1 })}>+</button>}
      </div>
      <div className="rc-drivers">
        <strong>{t("Hráči", "Drivers")} <small>{drivers.length} / {RACE_LIMIT}</small></strong>
        <ol className="rc-roster">
          {drivers.map(d => <li key={d.slot} aria-current={d.slot === you}>
            <i style={{ backgroundColor: RACE_COLORS[d.color] }}/>
            <span title={d.name}>{d.name}{d.slot === you && t(" · Ty", " · You")}</span>
            {d.slot === frame.host ? <small>{t("Pořadatel", "Host")}</small> :
              <b className={d.ready ? "rc-good" : ""} title={d.ready ? t("Připraven", "Ready") : t("Čeká", "Waiting")}>
                {d.ready ? "✓" : "…"}
              </b>}
          </li>)}
        </ol>
      </div>
      <p className="rc-help">
        <span className="rc-keys">{t("Driftem nabiješ nitro. Pro drift přidrž mezerník, pro nitro Shift. Tažením otočíš pohled, kolečkem měníš odstup.",
          "Drift with Space to charge nitro. Hold Shift to use it. Drag to look around and scroll to zoom.")}</span>
        <span className="rc-fingers">{t("Driftem nabiješ nitro. Přidrž tlačítko Nitro pro zrychlení. Tažením otočíš pohled.",
          "Drift to charge nitro. Hold Nitro to accelerate. Drag to look around.")}</span>
      </p>
    </div>
    <footer>
      {view.error && <p role="alert">{view.error}</p>}
      <p role="status">{hint}</p>
      {/* Retire a held button if its meaning changes before pointer/key up. */}
      <button key={[frame.heat, frame.host, course.id, frame.lapRevision, me.ready, solo, ready].join("-")}
        type="button" className={host || !me.ready ? "rc-primary" : ""}
        disabled={!loaded || frame.lapRevision === undefined || (host && !ready)}
        onClick={() => confirmRace(session, frame)}>{action}</button>
    </footer>
  </Popup>;
}

function Dashboard({ session, view, me, t }: PanelProps) {
  const { frame, you } = view;
  const { drivers, laps, phase } = frame;
  const course = raceTrack(frame.trackId);
  const charge = Math.min(1, Math.max(0, me.charge / 3));
  const hold = (code: string, label: string, description = label) => <button type="button" aria-label={description}
    onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); session.controls.hold(code, true); }}
    onLostPointerCapture={() => session.controls.hold(code, false)}
    onPointerCancel={() => session.controls.hold(code, false)}
    onPointerUp={() => session.controls.hold(code, false)}>{label}</button>;
  return <>
    <div className="rc-standing rc-glass">
      <small>{t("Pořadí", "Position")}　{me.rank} / {frame.entrants ?? drivers.length}</small>
      <Standings frame={frame} you={you} t={t}/>
    </div>
    <div className="rc-timing rc-glass">
      <small>{t("Kolo", "Lap")}　{me.lap} / {laps}</small>
      <strong>{raceTime(me.finishMs ?? frame.elapsedMs)}</strong>
      <span>{t("Nejlepší", "Best")}　{raceTime(me.bestMs)}</span>
    </div>
    {phase === "countdown" ? <div className="rc-callout">{frame.countdown || 1}</div> :
      me.finishMs !== null ? <div className="rc-callout">{t("V cíli", "Finished")} · {me.rank}.</div> :
      me.wrongWay ? <div className="rc-callout">{t("Opačný směr", "Wrong way")}</div> :
      frame.elapsedMs < 900 ? <div className="rc-callout">{t("Jeď!", "Go!")}</div> : null}
    <div className="rc-map rc-glass"><CircuitMap course={course} frame={frame} me={me}/>
      <span>{me.nextGate === 0 ? t("Start / cíl", "Start / finish")
        : t("Brána", "Gate") + " " + me.nextGate + " / " + (course.gates.length - 1)}</span></div>
    <div className="rc-dash rc-glass">
      <div className="drive-speed">
        <strong>{Math.round(Math.abs(me.speed) * 3.6)}</strong><span>km/h</span>
      </div>
      <div className="rc-charge" role="meter" aria-label="Nitro" aria-valuemin={0} aria-valuemax={3}
        aria-valuenow={me.charge} aria-valuetext={Math.round(100 * charge) + "%"}>
        <i style={{ transform: "scaleX(" + charge + ")" }}/>
      </div>
      <small>{me.boosting ? t("Nitro aktivní", "Nitro on") : me.drifting ? "Drift +" : <>
        <span className="rc-keys">{charge > 0 ? t("Přidrž Shift · Nitro", "Hold Shift · Nitro") : t("Mezerník · Drift", "Space · Drift")}</span>
        <span className="rc-fingers">{charge > 0 ? t("Přidrž Nitro", "Hold Nitro") : t("Přidrž Drift", "Hold Drift")}</span>
      </>}</small>
    </div>
    <div className="rc-tools">
      <button type="button" onClick={() => session.toggleExit()}>{t("Odejít", "Exit")} <kbd>Esc</kbd></button>
      <button type="button" onClick={() => session.action({ type: "reset" })}>R · Reset</button>
      <button type="button" onClick={() => session.toggleCamera()}>V · {view.cockpit ? t("Za autem", "Chase") : t("Kokpit", "Cockpit")}</button>
    </div>
    <div className="rc-touch">
      {hold("ArrowLeft","◀",t("Doleva","Left"))}{hold("ArrowRight","▶",t("Doprava","Right"))}{hold("Space","Drift")}
      {hold("ShiftLeft","Nitro")}{hold("ArrowDown","▼",t("Brzda a zpátečka","Brake and reverse"))}
      {hold("ArrowUp","▲",t("Plyn","Accelerate"))}
    </div>
  </>;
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
  const t: Translate = (cs, en) => english ? en : cs;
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
        <i className="rc-flag" aria-hidden="true"/>{title}
        {near ? <><kbd>E</kbd>{t("Přidat se", "Join")}</> :
          <><b style={{ transform: "rotate(" + direction + "rad)" }}>↑</b>{Math.round(distance)} m</>}
      </button>
    </div>;
  }
  const { frame, you, loaded } = v;
  const { phase, drivers } = frame;
  const me = drivers.find(d => d.slot === you)!;
  const exit = () => session.action({ type: "leave" });
  return <section className={"race-host rc-" + phase} aria-label={title}>
    {v.leaving ? <div className="rc-overlay" role="status">{t("Zpět na Strahov…", "Returning to Strahov…")}</div>
    : phase === "lobby" ? <Grid session={session} view={v} me={me} t={t} english={english}/>
    : phase === "results" ? <Popup
        title={t("Výsledky", "Results") + " · " + (me.finishMs === null ? t("Čas vypršel", "Time up")
          : (frame.entrants ?? drivers.length) > 1 ? t(me.rank + ". místo", "P" + me.rank) : raceTime(me.finishMs))}
        closeLabel={t("Zavřít", "Close")} onCancel={exit}>
        <Standings frame={frame} you={you} t={t}/>
        <footer>
          <p>{t("Tvé nejlepší kolo", "Your best lap")}　{raceTime(me.bestMs)}</p>
          <button className="rc-primary" type="button" onClick={exit}>
            {t("Zpět na Strahov", "Return to Strahov")}　{Math.ceil(frame.remainingMs / 1000)} s
          </button>
        </footer>
      </Popup>
    : <>
      <Dashboard session={session} view={v} me={me} t={t}/>
      {v.confirmExit
        ? <Popup title={t("Opustit závod?", "Leave the race?")} onCancel={() => session.toggleExit()}
            closeLabel={t("Zavřít", "Close")}>
            <p>{t("Závod dál běží. Vrátíš se na parkoviště.", "The race continues. You will return to the car park.")}</p>
            <footer className="rc-confirm">
              <button type="button" onClick={exit}>{t("Odejít", "Leave")}</button>
              <button type="button" className="rc-primary" onClick={() => session.toggleExit()}>{t("Zpět za volant", "Resume")}</button>
            </footer>
          </Popup>
        : !loaded && <div className="rc-overlay" role="status">
            {t("Připravuji okruh…", "Preparing track…")}
            <button type="button" onClick={exit}>{t("Odejít", "Leave")}</button>
          </div>}
    </>}
  </section>;
}
