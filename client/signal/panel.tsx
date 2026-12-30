import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { SIGNAL_LIMIT, SIGNAL_PAGES } from "../../shared/signal/contract";
import { SIGNAL_MAPS, signalMap } from "../../shared/signal/maps";
import type { SignalSession, SignalView } from "./session";
import "./panel.css";

type Props = { session: SignalSession; view: SignalView };
const two = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => two(Math.floor(ms / 60000)) + ":" + two(Math.floor(ms / 1000) % 60);
function count(mask: number) {
  let total = 0;
  for (; mask; mask &= mask - 1) total++;
  return total;
}

function Dialog({ title, channel, onCancel, children }: {
  title: string; channel: number; onCancel: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("h2")?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  return <dialog className="sf-console" ref={ref} aria-labelledby={titleId} aria-modal="true"
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <header>
      <div className="sf-call">
        <svg width="32" height="18" viewBox="0 0 32 18" fill="none" stroke="currentColor"
          strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
          <path d="M0 9h6l2-5 4 11 4-14 3 16 3-12 3 7 2-3h5" />
        </svg>
        <span>Noční dispečink</span><b>Kanál {two(channel + 1)}</b>
      </div>
      <h2 tabIndex={-1} id={titleId}>{title}</h2>
    </header>
    {children}
  </dialog>;
}

function MapSymbol({ id }: { id: number }) {
  return <svg viewBox="0 0 64 36" width="64" height="36" fill="none" stroke="currentColor"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.65" aria-hidden="true">
    {id === 0 ? <>
      <path d="M8 24V8h30v16H8Zm30-12h9l7 8v7h-3m-10 0H25M8 27h6m29-14v7h10M13 12v8m5-8v8m5-8v8m5-8v8" />
      <circle cx="19.5" cy="27.5" r="3.5" /><circle cx="46" cy="27.5" r="3.5" />
    </> : id === 1 ? <>
      <path d="M23 32l9-21 9 21m-15-6h12m-13 4 10-10h-6l10 10M24 7q-6 5 0 10m16-10q6 5 0 10M19 3q-10 9 0 18M45 3q10 9 0 18"/>
      <circle cx="32" cy="10" r="2" fill="currentColor" />
    </> : <path d="M14 31v-5H6l6-8H8l7-10 6 9m11 14v-5H20l8-10h-5l9-13 9 13h-5l8 10H32m17 5v-6h9l-6-8h4L49 7l-6 9M6 31h52" />}
  </svg>;
}

function Channels({ session, view }: Props) {
  const { frame, you } = view;
  return <div className="sf-receiver" role="group" aria-label="Mapa pátrání">
    {SIGNAL_MAPS.map(map => <button key={map.id} type="button" disabled={frame.host !== you}
      aria-pressed={map.id === frame.mapIndex} onClick={() => session.hostAction("map", frame, map.id)}>
      <MapSymbol id={map.id} />{map.name}
    </button>)}
    <div className="sf-scale" aria-hidden="true">
      <i style={{ left: (frame.mapIndex + .5) * 100 / SIGNAL_MAPS.length + "%" }} />
    </div>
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
  </div>;
}

function Archive({ view }: { view: SignalView }) {
  const { frame } = view;
  if (!frame.collected) return null;
  return <details className="sf-archive">
    <summary>Přečíst nalezené vzkazy ({count(frame.collected)})</summary>
    {signalMap(frame.mapIndex).notes.map(note => frame.collected & (1 << note.id)
      ? <p key={note.id}><b>{two(note.id + 1)}</b> {note.text}</p> : null)}
  </details>;
}

function Dispatch({ session, view }: Props) {
  const { frame, you, menu } = view;
  const host = frame.host === you;
  const lobby = frame.phase === "lobby";
  const won = frame.phase === "won";
  const title = lobby ? "Mrtvá frekvence" : menu ? "Pátrání pokračuje" :
    won ? "Všech osm vzkazů je doma" : "Spojení ztraceno";
  const leave = () => session.leave();
  return <Dialog title={title} channel={frame.mapIndex} onCancel={menu ? () => session.toggleMenu() : leave}>
    {lobby ? <>
      <p>Najdi osm vzkazů studentů. Když se podíváš přímo na Sběrače, zastaví se.
        Za překážkou tě ale může dál pronásledovat.</p>
      <Channels session={session} view={view} />
    </> : <>
      <div className="sf-summary">
        <strong>{signalMap(frame.mapIndex).name}</strong>
        <span>Vzkazy {count(frame.collected)} / {SIGNAL_PAGES}</span>
        <time>{clock(frame.elapsedMs)}</time>
      </div>
      <p>{menu ? "Hra běží i při otevřené nabídce. Sběrač se může přiblížit." :
        won ? "Dispečink přijal poslední zprávu. Pátrání skončilo úspěšně." :
          "Sběrač dostihl i posledního člena týmu. Příště ho drž v přímém pohledu."}</p>
      <Archive view={view} />
    </>}
    <Roster view={view} />
    {(lobby || menu) && <Instructions />}
    {view.error && <p role="alert">{view.error}</p>}
    {!menu && <p role="status">{!view.loaded ? "Připravuji noční mapu…" :
      !host ? (lobby ? "Mapu vybere a pátrání spustí pořadatel." : "Nové kolo může otevřít pořadatel.") :
        lobby && frame.players.length === 1 ? "Začni sám nebo počkej na další hráče." : null}</p>}
    <footer>
      <button type="button" onClick={leave}>Na Strahov</button>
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
  return <>
    {me.alive && <div aria-hidden="true" className="sf-interference" data-idle={me.noise <= 0}
      style={{ opacity: Math.min(1, Math.max(0, me.noise)) }}><i /></div>}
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
        : <button type="button" onClick={() => session.leave()}>Na Strahov</button>}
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
    <div className="sf-reports">
      {view.error && <p role="alert">{view.error}</p>}
      {!me.alive ? <p role="status">Sběrač tě chytil.{view.watching && <> Sleduješ hráče {view.watching.name}.</>}</p> :
        frame.collector.frozen ? <p className="sf-frozen">Sběrač stojí</p> :
          !view.locked && frame.elapsedMs < 12000 && !found && !view.error &&
            <p>Kliknutím uzamkneš myš. Rozhlížet se můžeš i tažením.</p>}
      {found && <div className="sf-note" role="status"><b>Vzkaz {two(found.id + 1)}</b>
        <p>{found.text}</p></div>}
    </div>
  </>;
}

export function SignalPanel({ session }: { session: SignalSession }) {
  const view = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  if (!view) return null;
  return <div className="sf-host" lang="cs">
    {view.leaving ? <p className="sf-wait" role="status">{view.error || "Návrat na Strahov…"}</p> :
      view.frame.phase !== "running" || view.menu
        ? <Dispatch key={view.frame.phase} session={session} view={view} />
        : view.loaded ? <Hud session={session} view={view} /> :
          <p className="sf-wait" role="status">Připravuji noční mapu…</p>}
  </div>;
}
