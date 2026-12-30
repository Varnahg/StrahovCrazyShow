import type { Game } from "../game";
import { t } from "../i18n";

type Host = Pick<Game, "canvas" | "ready" | "uiModal" | "terrainReview" | "graphicsApplying" |
  "respawnPending" | "blur" | "resize" | "onNotice">;
export type FullscreenState = "window" | "fullscreen" | null;

/** The shell survives canvas replacement, source changes and visits to minigames. */
export function watchGameFullscreen(
  shell: HTMLElement,
  game: { readonly current: Host | null },
  publish: (state: FullscreenState) => void,
) {
  const doc = shell.ownerDocument;
  const read = (): FullscreenState => {
    if (typeof doc.exitFullscreen !== "function" || !("fullscreenElement" in doc)) return null;
    if (doc.fullscreenElement === shell) return "fullscreen";
    if (doc.fullscreenElement || !doc.fullscreenEnabled || typeof shell.requestFullscreen !== "function")
      return null;
    return "window";
  };
  const current = () => {
    const g = game.current;
    return g?.ready && g.canvas.parentElement === shell ? g : null;
  };
  let state = read();
  const events = new AbortController();
  const { signal } = events;
  let pending: { entering: boolean; owner: Host } | undefined;
  const sync = () => {
    const next = read();
    if (state === next) return;
    const wasActive = state === "fullscreen";
    state = next;
    pending = undefined;
    publish(next);
    if (wasActive || next === "fullscreen") {
      const g = current();
      if (wasActive && g && !g.uiModal) g.blur();
      g?.resize();
    }
  };
  const failed = () => {
    const owner = pending?.owner;
    pending = undefined;
    sync();
    if (owner && owner === current() && !owner.uiModal)
      owner.onNotice?.(t("Celá obrazovka není dostupná."));
  };
  const error = (event: Event) => {
    if (event.target === shell && pending?.entering) failed();
  };
  const leave = async () => {
    if (doc.fullscreenElement !== shell) return;
    try { await doc.exitFullscreen(); } catch { /* Removing the shell also ends fullscreen. */ }
  };
  // Mounted before either minigame binds its own window capture listeners.
  // If Escape reaches the page, use the native exit. An open dialog also
  // has its own default cancel action, which would leave the race lobby.
  const escape = (event: KeyboardEvent) => {
    if ((event.code !== "Escape" && event.key !== "Escape") || doc.fullscreenElement !== shell) return;
    event.stopImmediatePropagation();
    if (event.type !== "keydown" || !event.isTrusted || event.repeat || event.isComposing) return;
    if ((event.target as Element | null)?.closest?.("dialog[open]")) event.preventDefault();
    if (doc.pointerLockElement && doc.pointerLockElement === current()?.canvas) doc.exitPointerLock();
    void leave();
  };
  const toggle = async (event: Pick<MouseEvent, "isTrusted">) => {
    const g = current();
    if (signal.aborted || !event.isTrusted || !g || g.uiModal || g.terrainReview ||
        g.graphicsApplying || g.respawnPending) return;
    sync();
    if (!state) return;
    // Return keyboard control now, including when a prompt is cancelled. Never
    // focus again from an async continuation (a chat may have opened by then).
    g.blur();
    g.canvas.focus({ preventScroll: true });
    if (pending) return;
    const request = pending = { entering: state === "window", owner: g };
    try {
      if (request.entering) await shell.requestFullscreen({ navigationUI: "hide" });
      else await doc.exitFullscreen();
    } catch {
      if (!signal.aborted && pending === request) failed();
      return;
    }
    if (signal.aborted) {
      if (request.entering) await leave();
    } else if (pending === request) {
      sync();
      // A cancelled transition can finish without a change event.
      pending = undefined;
    }
  };
  doc.addEventListener("fullscreenchange", sync, { signal });
  doc.addEventListener("fullscreenerror", error, { signal });
  doc.defaultView?.addEventListener("keydown", escape, { signal, capture: true });
  doc.defaultView?.addEventListener("keyup", escape, { signal, capture: true });
  publish(state);
  return {
    toggle,
    dispose() {
      events.abort();
      if (!pending || pending.entering) void leave();
      pending = undefined;
    },
  };
}
