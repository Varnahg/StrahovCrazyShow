import { memo, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Game } from "./game";
import { watchGameFullscreen, type FullscreenState } from "./fullscreen/controller";
import { t, useLocale } from "./i18n";

interface Props {
  canvas: RefObject<HTMLCanvasElement | null>;
  game: RefObject<Game | null>;
  visible: boolean;
}

export const GameFullscreen = memo(function GameFullscreen({ canvas, game, visible }: Props) {
  const control = useRef<ReturnType<typeof watchGameFullscreen> | null>(null);
  const [state, setState] = useState<FullscreenState>(null);
  useLocale();
  useLayoutEffect(() => {
    const shell = canvas.current?.parentElement;
    if (!shell) return;
    const owner = control.current = watchGameFullscreen(shell, game, setState);
    return () => {
      control.current = null;
      owner.dispose();
    };
  }, [canvas, game]);
  if (!visible || !state) return null;
  const active = state === "fullscreen";
  const label = active ? t("Ukončit celou obrazovku") : t("Celá obrazovka");
  return (
    <button type="button" className="game-fullscreen" aria-pressed={active} aria-label={label}
      title={label} onClick={event => void control.current?.toggle(event.nativeEvent)}>
      <svg className="hud-icon" width="22" height="22" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
        aria-hidden="true" focusable="false">
        <path d={active ? "M3 8h5V3M16 3v5h5M3 16h5v5M16 21v-5h5"
          : "M3 8V3h5M16 3h5v5M3 16v5h5M16 21h5v-5"} />
      </svg>
    </button>
  );
});
