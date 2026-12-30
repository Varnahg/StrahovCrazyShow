import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { SIGNAL_LIMIT, SIGNAL_PAGES } from "../../shared/signal/contract";
import { SIGNAL_MAPS, signalMap } from "../../shared/signal/maps";
import { isSignalThreat } from "../../shared/signal/messages";
import { signalInterference } from "./ambience";
import type { SignalSession, SignalView } from "./session";
import "./panel.css";

type Props = { session: SignalSession; view: SignalView };
const two = (n: number) => String(n).padStart(2, "0");
const moveAdvice = "Popojdi aspoň o 3 m, ať můžeš Klíčníka znovu zahnat.";
const repelAdvice = "Dívej se přímo na Klíčníka, dokud nezmizí. Vrátí se odjinud. " +
  "Kdo Klíčníka zahnal, musí před dalším zahnáním popojít aspoň o 3 m.";
const clock = (ms: number) => two(Math.floor(ms / 60000)) + ":" + two(Math.floor(ms / 1000) % 60);
function count(mask: number) {
  let total = 0;
  for (; mask; mask &= mask - 1) total++;
  return total;
}

function Dialog({ title, lobby, onCancel, children }: {
  title: string; lobby: boolean; onCancel: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("h2")?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  return <dialog className="sf-book" ref={ref} aria-labelledby={titleId} aria-modal="true"
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <header>
      <svg className="sf-key" width="72" height="72" viewBox="0 0 72 72" fill="none"
        stroke="currentColor" aria-hidden="true">
        <circle cx="36" cy="36" r="32" strokeDasharray="77 4 47 2 44 6 14 8" opacity=".58"/>
        <g transform="rotate(32 36 36)" strokeWidth="1.9" strokeLinejoin="round">
          <path d="M33 31a11 11 0 1 1 6 0v13h7v5h-3v4h3v5h-7v3h-6Z"/>
          <circle cx="36" cy="17" r="3.5"/>
          <path d="M36 32v26" strokeWidth="1"/>
        </g>
        <path d="m44 57 16-33m-8 32 9-22m-25 26 5-11" stroke="#ba5849" strokeWidth="1.5"/>
      </svg>
      <div className="sf-label">{lobby ? "Kniha návštěv" : "Strahov po půlnoci"}</div>
      <h2 tabIndex={-1} id={titleId}>{title}</h2>
    </header>
    {children}
  </dialog>;
}

/** Six-storey dormitories, west to east, facing the two gaps on each map. */
function Courtyard({ id }: { id: number }) {
  const centre = 3 + id * 3;
  return <svg viewBox="0 0 120 54" width="120" height="54" fill="currentColor" aria-hidden="true">
    <circle cx={[35, 83, 67][id]} cy="12" r="8" fill="#ffe1ab" opacity=".78"/>
    <path d="M1 43H119M3 47H43M59 47H116M34 51H82" stroke="currentColor" opacity=".32"/>
    {[-1, 0, 1].map(offset => {
      const n = centre + offset;
      return <g key={n} transform={"translate(" + (42 + offset * 40) + " " + (offset ? 11 : 6) + ")"}>
        <path d="M1 32V7L17 2 36 9V32Z" fill="#181718" stroke="currentColor" strokeWidth="1.1"/>
        <path d="M1 32V7L17 2V32Z" opacity=".3"/>
        <text x="9" y="21" fontSize="11" fontWeight="800" textAnchor="middle">{n}</text>
        <path d="M6 32V25H12V32M16 32V2" fill="#100f10" stroke="currentColor" strokeWidth=".7"/>
        <g transform="translate(20 7) skewY(16)">
          <path d="M0 0H15M0 4H15M0 8H15M0 12H15M0 16H15M0 20H15"
            stroke="currentColor" strokeWidth="2" strokeDasharray="2 2" opacity=".42"/>
          <rect x={(n % 3) * 4} y={((n * 3 + id) % 5) * 4 - 1} width="2.5" height="2.5" fill="#ffc985"/>
        </g>
      </g>;
    })}
    <path d="M0 43H120V47L100 44 85 46 72 44 12 46Z" fill="#100f10"/>
  </svg>;
}

function Places({ session, view }: Props) {
  const { frame, you } = view;
  return <div className="sf-places" role="group" aria-label="Místo pátrání">
    {SIGNAL_MAPS.map(map => <button key={map.id} type="button" disabled={frame.host !== you}
      aria-pressed={map.id === frame.mapIndex} onClick={() => session.hostAction("map", frame, map.id)}>
      <Courtyard id={map.id} />{map.name}
    </button>)}
  </div>;
}

function Roster({ view }: { view: SignalView }) {
  const { players, host, phase } = view.frame;
  return <div>
    <div className="sf-label">Tým · {players.length} / {SIGNAL_LIMIT}</div>
    <ul className="sf-roster">
      {players.map(p => <li key={p.slot} aria-current={p.slot === view.you}>
        <span>{p.name}{p.slot === view.you && " (ty)"}</span>
        {host === p.slot && <small>Pořadatel</small>}
        {phase !== "lobby" && <small className={p.alive ? "" : "sf-alert"}>{p.alive ? "Ve hře" : "Mimo hru"}</small>}
      </li>)}
    </ul>
  </div>;
}

function Instructions() {
  return <div className="sf-keys">
    <span><kbd>WASD</kbd> Chůze</span><span><kbd>Shift</kbd> Běh</span>
    <span><kbd>F</kbd> Svítilna</span><span><kbd>E</kbd> Sebrat</span>
    <span><kbd>Esc</kbd> Nabídka</span>
    <p>Rozhlížej se tažením myši. Kliknutím do hry myš uzamkneš, klávesou Esc ji uvolníš.</p>
    <p className="sf-touch">Levým palcem se pohybuj, pravým táhni po obraze. Pro sprint drž Běh. Na vzkaz se podívej a stiskni Sebrat.</p>
  </div>;
}

function Archive({ view }: { view: SignalView }) {
  const { frame } = view;
  if (!frame.collected) return null;
  return <details className="sf-archive">
    <summary>Přečíst nalezené vzkazy ({count(frame.collected)})</summary>
    {signalMap(frame.mapIndex).notes.map(note => frame.collected & (1 << note.id)
      ? <p key={note.id} data-threat={isSignalThreat(note.text)}><b>{two(note.id + 1)}</b> {note.text}</p> : null)}
  </details>;
}

function GuestBook({ session, view }: Props) {
  const { frame, you, menu } = view;
  const host = frame.host === you;
  const lobby = frame.phase === "lobby";
  const won = frame.phase === "won";
  const solo = frame.players.length === 1;
  const title = lobby ? "Strahov po půlnoci" : menu ? "Pátrání pokračuje" :
    won ? "Všech osm vzkazů" : "Už si tě zapsal";
  const leave = () => session.leave();
  return <Dialog title={title} lobby={lobby} onCancel={menu ? () => session.toggleMenu() : leave}>
    {lobby ? <>
      <div className="sf-prologue">
        <p>V knize návštěv je tvoje jméno. Písmo ti ale nepatří.</p>
        <p>Najdi mezi bloky <strong>osm vzkazů</strong>. Čím víc obraz zrní, tím blíž je Klíčník.
          Může být i za tebou. {repelAdvice}</p>
      </div>
      <Places session={session} view={view} />
    </> : <>
      <div className="sf-summary">
        <strong>{signalMap(frame.mapIndex).name}</strong>
        <span>Vzkazy {count(frame.collected)} / {SIGNAL_PAGES}</span>
        <time>{clock(frame.elapsedMs)}</time>
      </div>
      <p>{menu ? "Hra běží i při otevřené nabídce. " + (view.me.mustMove ? moveAdvice : repelAdvice) :
        won ? (solo ? "Vyhráváš. Z pokoje ti někdo mává. Klíč máš přitom v kapse." :
          "Vyhráli jste. V knize návštěv přibylo pod vašimi jmény ještě jedno.") :
          (solo ? "Klíčník tě dostihl. Na vrátnici už visí tvůj klíč." :
            "Klíčník dostihl i posledního z vás. Všechna světla na koleji zhasla.")}</p>
      <Archive view={view} />
    </>}
    <Roster view={view} />
    {(lobby || menu) && <Instructions />}
    {view.error && <p role="alert">{view.error}</p>}
    {!menu && <p role="status">{!view.loaded ? "Připravuji dvory kolejí…" :
      !host ? (lobby ? "Místo vybere a pátrání spustí pořadatel." : "Nové kolo může otevřít pořadatel.") :
        lobby && frame.players.length === 1 ? "Začni sám nebo počkej na další hráče." : null}</p>}
    <footer>
      <button type="button" onClick={leave}>Do hlavní hry</button>
      {(menu || lobby) && <button type="button" aria-pressed={!view.muted}
        onClick={() => session.toggleSound()}>{view.muted ? "Zapnout zvuk" : "Ztlumit"}</button>}
      {menu ? <button type="button" className="sf-primary" onClick={() => session.toggleMenu()}>Pokračovat</button> :
        host && <button type="button" className="sf-primary" disabled={!view.loaded}
          onClick={() => session.hostAction(lobby ? "start" : "restart", frame)}>
          {lobby ? frame.players.length === 1 ? "Začít sám" : "Spustit pátrání" : "Znovu do čekárny"}
        </button>}
    </footer>
  </Dialog>;
}

function Hud({ session, view }: Props) {
  const { frame, me, target, found, light } = view;
  const collected = count(frame.collected);
  const live = frame.players.reduce((n, p) => n + Number(p.alive), 0);
  const noise = signalInterference(frame, me);
  return <>
    {me.alive && <div aria-hidden="true" className="sf-interference" data-idle={noise === 0}
      style={{ opacity: noise }}><i /></div>}
    <div className="sf-top">
      <div className="sf-meter">
        <time>{clock(frame.elapsedMs)}</time>
        <div><span>Vzkazy <b>{collected} / {SIGNAL_PAGES}</b></span>
          <div className="sf-ticks" aria-hidden="true">{signalMap(frame.mapIndex).notes.map(n =>
            <i key={n.id} data-found={!!(frame.collected & (1 << n.id))} />)}</div>
        </div>
      </div>
      {frame.players.length > 1 && <span className="sf-team">V týmu zbývá {live} / {frame.players.length}</span>}
      {me.alive ? <button type="button" onClick={() => session.toggleMenu()}>Nabídka <kbd>Esc</kbd></button>
        : <button type="button" onClick={() => session.leave()}>Do hlavní hry</button>}
    </div>
    {me.alive && <>
      <i className="sf-reticle" aria-hidden="true" />
      {target && <button type="button" className="sf-pickup" onClick={() => session.pickup()}>
        <kbd>E</kbd> Sebrat vzkaz</button>}
      <div className="sf-bottom">
        <button type="button" onClick={() => session.toggleLight()} aria-pressed={light}>
          <kbd>F</kbd> {light ? "Svítím" : "Rozsvítit"}
        </button>
        <div className="sf-stamina">
          <span><kbd>Shift</kbd> Výdrž</span>
          <div role="meter" aria-label="Výdrž" aria-valuemin={0} aria-valuemax={1} aria-valuenow={me.stamina}>
            <i style={{ transform: "scaleX(" + me.stamina + ")" }} />
          </div>
        </div>
      </div>
    </>}
    {me.alive && (me.mustMove ? <p className="sf-cue" role="status">{moveAdvice}</p> :
      !frame.collector.hidden && frame.collector.frozen &&
      <p className="sf-cue sf-frozen" role="status">
        {view.inSight ? "Neuhýbej pohledem, dokud nezmizí."
          : live > 1 ? "Spoluhráč zahání Klíčníka." : "Klíčník se zastavil."}
      </p>)}
    <div className="sf-reports">
      {view.error && <p role="alert">{view.error}</p>}
      {!me.alive ? <p role="status">Klíčník tě dostihl.{view.watching && <> Sleduješ hráče {view.watching.name}.</>}</p> :
          !view.locked && frame.elapsedMs < 12000 && !found && !view.error &&
            !frame.collector.frozen && !me.mustMove &&
            <p className="sf-mouse">Kliknutím uzamkneš myš. Rozhlížet se můžeš i tažením.</p>}
      {found && <div className="sf-note" data-threat={isSignalThreat(found.text)} role="status"><b>Vzkaz {two(found.id + 1)}</b>
        <p>{found.text}</p></div>}
    </div>
  </>;
}

export function SignalPanel({ session }: { session: SignalSession }) {
  const view = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  if (!view) return null;
  return <div className="sf-host" lang="cs">
    {view.leaving ? <p className="sf-wait" role="status">{view.error || "Návrat do hlavní hry…"}</p> :
      view.frame.phase !== "running" || view.menu
        ? <GuestBook key={view.frame.phase} session={session} view={view} />
        : view.loaded ? <Hud session={session} view={view} /> :
          <p className="sf-wait" role="status">Připravuji dvory kolejí…</p>}
  </div>;
}
